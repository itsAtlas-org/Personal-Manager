// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A contact waiting to be deleted at its provider (`pending_delete`), and the one check that stands
//! before every such delete, for Google and iCloud alike.
//!
//! The user ticks "Also delete them from Google Contacts" (or iCloud) now; the delete goes out at the
//! next pass, or days later if the computer was off. In between, the contact can change on a phone,
//! and neither provider can be relied on to refuse a delete of a version that has moved (iCloud deletes
//! a contact whatever condition the request carries). So the pass reads the contact just before it
//! would delete it, and [`judge`] compares the version it read with the one PM last agreed with:
//!
//! - **the same**: the delete goes;
//! - **another**: nothing is sent, and the link gets a question for "Changes to check". It stays
//!   `pending_delete`, and no pass tries it again until the user has answered:
//!   - **Delete it anyway** ([`answer`]) allows that delete for the version the user was asked about. The
//!     next pass reads the contact afresh, and asks again if it has changed once more;
//!   - **Keep it there** leaves the link as switching it off without the tick does (`local_only`, with the
//!     contact's id): the contact stays at the provider, PM stops syncing it, and someone switched on
//!     again has that contact and not a second one. A person deleted for good leaves the tombstone.
//!
//! A contact PM can no longer read as anybody (its name is gone, or a list has its place) is never
//! deleted, whatever version it is at: the question then says so, and has no Delete anyway.
//!
//! The question is an entry of the link's `conflicts` (field [`FIELD`]), beside any question about a
//! field that was open when the person was deleted: those come back with the person. It holds the
//! version it is about and the answer, never a contact's value, so it can outlive the person.

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use super::{refuse, require_transaction, sources, STATE_LOCAL_ONLY, STATE_PENDING_DELETE};
use crate::dav::unread::same_etag;
use crate::error::Result;
use crate::people_google::map::Snap;
use crate::people_google::merge::Conflict;

/// The `field` of the entry that is a question about a delete.
pub const FIELD: &str = "delete";
/// Its `pm` once the user has said to delete the contact anyway.
const ANYWAY: &str = "anyway";

pub(super) fn entries(conflicts: Option<&str>) -> Vec<Conflict> {
    conflicts
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or_default()
}

pub(super) fn to_text(entries: &[Conflict]) -> Option<String> {
    (!entries.is_empty()).then(|| serde_json::to_string(entries).unwrap_or_default())
}

/// An open question about a delete.
pub struct Asked {
    /// When the user was first asked.
    pub at: String,
    /// PM can't read what the contact says now, so it won't delete it.
    pub unreadable: bool,
}

/// The question about deleting this contact, if there is one the user hasn't answered (`conflicts` of a
/// `pending_delete` link).
pub fn asked(conflicts: Option<&str>) -> Option<Asked> {
    let mut open = entries(conflicts).into_iter();
    let open = open.find(|c| c.field == FIELD && c.pm.is_null())?;
    Some(Asked {
        at: open.seen_at,
        unreadable: open.unwritable,
    })
}

/// What a link that outlives its person keeps of `conflicts`: the question about its delete alone, which
/// holds no value of theirs.
pub fn only_the_question(conflicts: Option<&str>) -> Option<String> {
    let mut kept = entries(conflicts);
    kept.retain(|c| c.field == FIELD);
    to_text(&kept)
}

/// The version of the contact PM last agreed with: the link's own, or (when that was dropped so the
/// contact is read again) the one its agreed copy was made from.
pub fn agreed_version(etag: Option<&str>, snapshot: Option<&str>) -> Option<String> {
    etag.map(str::to_string)
        .or_else(|| snapshot.and_then(Snap::parse)?.version)
}

/// What to do with a waiting delete.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// The contact is as PM last agreed, or as it was when the user said to delete it anyway.
    Go,
    /// It has changed since: nothing is sent, and the user is asked.
    Ask,
    /// The delete was called off while the contact was being read.
    CalledOff,
}

/// Judge the delete waiting on a link, the contact having just been read at `version` (`readable`: as a
/// person). Raises the question when it has to. Call it in the guard the delete is sent after.
pub fn judge(conn: &Connection, source_id: i64, version: &str, readable: bool) -> Result<Verdict> {
    type Row = (Option<String>, Option<String>, Option<String>);
    let row: Option<Row> = conn
        .query_row(
            "SELECT etag, snapshot, conflicts FROM person_sources WHERE id = ?1 AND state = ?2",
            params![source_id, STATE_PENDING_DELETE],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((etag, snapshot, conflicts)) = row else {
        return Ok(Verdict::CalledOff);
    };
    let is_it = |known: &str| same_etag(Some(known), Some(version));
    let agreed = agreed_version(etag.as_deref(), snapshot.as_deref());
    if readable && agreed.is_some_and(|v| is_it(&v)) {
        return Ok(Verdict::Go);
    }
    let mut open = entries(conflicts.as_deref());
    if let Some(at) = open.iter().position(|c| c.field == FIELD) {
        let asked = open.remove(at);
        let about_this = asked.google.as_str().is_some_and(is_it);
        match asked.pm.as_str() {
            Some(ANYWAY) if about_this && readable => return Ok(Verdict::Go),
            None if about_this && asked.unwritable != readable => return Ok(Verdict::Ask),
            _ => {}
        }
    }
    open.push(Conflict {
        field: FIELD.into(),
        item_key: None,
        attribute: None,
        pm: Value::Null,
        google: json!(version),
        seen_at: super::now(conn)?,
        unwritable: !readable,
    });
    conn.execute(
        "UPDATE person_sources SET conflicts = ?2 WHERE id = ?1",
        params![source_id, to_text(&open)],
    )?;
    Ok(Verdict::Ask)
}

/// Answer the question about a delete: `anyway` sends it (after a fresh read), otherwise the contact
/// stays at the provider and PM lets go of it.
pub fn answer(tx: &Connection, source_id: i64, anyway: bool) -> Result<()> {
    require_transaction(tx)?;
    let row: Option<(Option<i64>, Option<String>)> = tx
        .query_row(
            "SELECT person_id, conflicts FROM person_sources WHERE id = ?1 AND state = ?2",
            params![source_id, STATE_PENDING_DELETE],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (person, conflicts) = row.unwrap_or_default();
    let mut open = entries(conflicts.as_deref());
    let at = open
        .iter()
        .position(|c| c.field == FIELD && c.pm.is_null())
        .ok_or_else(|| refuse("That question has already been answered."))?;
    if anyway {
        if open[at].unwritable {
            return Err(refuse("PM can't read that contact, so it won't delete it."));
        }
        open[at].pm = json!(ANYWAY);
        tx.execute(
            "UPDATE person_sources SET conflicts = ?2 WHERE id = ?1",
            params![source_id, to_text(&open)],
        )?;
        return Ok(());
    }
    if person.is_none() {
        return sources::confirm_delete(tx, source_id, &super::now(tx)?);
    }
    open.remove(at);
    tx.execute(
        "UPDATE person_sources SET state = ?2, conflicts = ?3, dirty_at = NULL WHERE id = ?1",
        params![source_id, STATE_LOCAL_ONLY, to_text(&open)],
    )?;
    Ok(())
}

/// Call a waiting delete off (the person came back from Trash, or was switched on again): the link is
/// live once more ([`sources::live_again`]), and any question about the delete is gone with it.
pub fn call_off(tx: &Connection, source_id: i64) -> Result<()> {
    require_transaction(tx)?;
    let conflicts: Option<String> = tx.query_row(
        "SELECT conflicts FROM person_sources WHERE id = ?1",
        params![source_id],
        |r| r.get(0),
    )?;
    let mut open = entries(conflicts.as_deref());
    open.retain(|c| c.field != FIELD);
    tx.execute(
        "UPDATE person_sources SET conflicts = ?2 WHERE id = ?1",
        params![source_id, to_text(&open)],
    )?;
    sources::live_again(tx, source_id)
}
