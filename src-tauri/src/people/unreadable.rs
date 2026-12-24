// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A contact PM owes a change, and can't read as anybody any more: its name, emails and numbers are gone,
//! or (at Apple) a list has its place. PM never writes over what it can't read, so the change stays in PM,
//! and the user is told so once, in "Changes to check".
//!
//! It is an entry of the link's `conflicts` (field [`FIELD`]), beside any question about a field, like the
//! one about a delete ([`super::deletes`]), and holds no value of the contact's. The link stays marked, but
//! owes nothing for as long as the entry is there, answered or not: no pass asks for the contact on its own
//! account, and it isn't counted as waiting. The merge that next reads the contact as somebody drops the
//! entry (`contacts_sync::apply`), and what PM owes goes then.

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use super::deletes::{entries, to_text};
use super::{refuse, require_transaction, STATE_LINKED};
use crate::error::Result;
use crate::people_google::merge::Conflict;

/// The `field` of the entry.
pub const FIELD: &str = "contact";
/// Its `pm` once the user has read it.
const SEEN: &str = "seen";

/// Whether the entry is this one.
pub fn is_it(entry: &Conflict) -> bool {
    entry.field == FIELD
}

/// Whether the entry is this one, and the user has read it: nothing is left to say.
pub fn is_seen(entry: &Conflict) -> bool {
    is_it(entry) && entry.pm == SEEN
}

/// Whether a link's `conflicts` have one the user has read.
pub fn is_answered(conflicts: Option<&str>) -> bool {
    entries(conflicts).iter().any(is_seen)
}

/// Whether PM couldn't read the contact of the link with these `conflicts` when it last had something for it.
pub fn noted(conflicts: Option<&str>) -> bool {
    entries(conflicts).iter().any(is_it)
}

fn conflicts_of(conn: &Connection, source_id: i64) -> Result<Vec<Conflict>> {
    let text: Option<Option<String>> = conn
        .query_row(
            "SELECT conflicts FROM person_sources WHERE id = ?1",
            params![source_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(entries(text.flatten().as_deref()))
}

/// Whoever's link this is, it is to be tried afresh: it was switched off, and what became of the contact
/// meanwhile was passed over.
pub fn forget(conn: &Connection, source_id: i64) -> Result<()> {
    let mut open = conflicts_of(conn, source_id)?;
    if open.iter().any(is_it) {
        open.retain(|c| !is_it(c));
        conn.execute(
            "UPDATE person_sources SET conflicts = ?2 WHERE id = ?1",
            params![source_id, to_text(&open)],
        )?;
    }
    Ok(())
}

/// Note that PM can't read a live link's contact. Its version is let go of, so that it is read whenever PM
/// reads contacts, whatever version it has by the time it can be read again.
pub fn note(conn: &Connection, source_id: i64) -> Result<()> {
    let mut open = conflicts_of(conn, source_id)?;
    if !open.iter().any(is_it) {
        open.push(Conflict {
            field: FIELD.into(),
            item_key: None,
            attribute: None,
            pm: Value::Null,
            google: Value::Null,
            seen_at: super::now(conn)?,
            unwritable: true,
        });
    }
    conn.execute(
        "UPDATE person_sources SET conflicts = ?2, etag = NULL WHERE id = ?1 AND state = ?3",
        params![source_id, to_text(&open), STATE_LINKED],
    )?;
    Ok(())
}

/// The user has read it. It isn't said again while the contact stays so.
pub fn seen(tx: &Connection, source_id: i64) -> Result<()> {
    require_transaction(tx)?;
    let mut open = conflicts_of(tx, source_id)?;
    let entry = open.iter_mut().find(|c| is_it(c) && !is_seen(c));
    let entry = entry.ok_or_else(|| refuse("That question has already been answered."))?;
    entry.pm = json!(SEEN);
    tx.execute(
        "UPDATE person_sources SET conflicts = ?2 WHERE id = ?1",
        params![source_id, to_text(&open)],
    )?;
    Ok(())
}
