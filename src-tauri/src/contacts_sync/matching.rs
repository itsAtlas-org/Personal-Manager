// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Finding the person for a Google contact (spec 7.3, "Finding the person for a Google contact"),
//! in this order, on every pass (full, incremental, a re-link, after a restore):
//!
//! 1. the stored resource name;
//! 2. `metadata.previousResourceNames`;
//! 3. the CONTACT source id held in the stored snapshots (a map built here, no column);
//! 4. `clientData` `pm.uid`, resolved through the folded uids to a survivor, with the two exceptions
//!    of the spec: a person who already has a `linked` source on this account under another resource
//!    name does not link (that contact is a new person, left to the duplicate review) unless a create PM
//!    sent for them is still unanswered, and a `local_only` source with no external id only has its id
//!    filled;
//! 5. otherwise a new person.
//!
//! A tombstone (`ignored` or `pending_delete`) is found by 1 to 3 like any link, and by `pm.uid` when
//! it holds that uid in its `pm_uids`: a person deleted in PM stays deleted, and a found tombstone
//! never creates or re-links anyone. **A tombstone claims a `pm.uid` only when no person outside
//! Trash holds that uid**: once a person is restored after a confirmed delete, their uid is theirs
//! again.
//!
//! Only reads. Nothing here holds a contact value past the call, and no identifier of a person is
//! written anywhere.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::Value;

use crate::contacts_accounts::Acct;
use crate::error::Result;
use crate::people::sources::{self, is_tombstone};
use crate::people::{
    STATE_IGNORED, STATE_LINKED, STATE_LOCAL_ONLY, STATE_PENDING_CREATE, STATE_PENDING_DELETE,
};
use crate::people_google::map::Mapped;

/// One `person_sources` row of the account, as the sync reads it. Holds a snapshot (contact
/// values), so no `Debug`.
#[derive(Clone)]
pub struct SourceRow {
    pub id: i64,
    pub person_id: Option<i64>,
    pub external_id: Option<String>,
    pub etag: Option<String>,
    pub snapshot: Option<String>,
    pub conflicts: Option<String>,
    pub state: String,
}

const SOURCE_COLUMNS: &str = "id, person_id, external_id, etag, snapshot, conflicts, state";

fn read_source(r: &Row<'_>) -> rusqlite::Result<SourceRow> {
    Ok(SourceRow {
        id: r.get(0)?,
        person_id: r.get(1)?,
        external_id: r.get(2)?,
        etag: r.get(3)?,
        snapshot: r.get(4)?,
        conflicts: r.get(5)?,
        state: r.get(6)?,
    })
}

/// What a Google contact is, to PM.
pub enum Match {
    /// A link PM already holds (by name, previous name or source id), whatever its state.
    Source(SourceRow),
    /// A deleted-in-PM contact found by its `pm.uid`: nothing is created, linked or changed.
    Tombstone,
    /// A `local_only` source with no external id, found by `pm.uid`: only its id is filled.
    FillLocal(SourceRow),
    /// A `pending_create` source whose request went out and whose answer was lost: found by
    /// `pm.uid`, it links.
    LinkPending(SourceRow),
    /// A person PM already has (found by `pm.uid`), with no link to this contact yet.
    AddTo(i64),
    /// Nobody: a new person, unless the entry is a deletion, which creates nobody.
    New,
}

impl Match {
    /// The source row this contact was found on, for the sync's record of which links a listing
    /// reached.
    pub fn source_id(&self) -> Option<i64> {
        match self {
            Match::Source(s) | Match::FillLocal(s) | Match::LinkPending(s) => Some(s.id),
            _ => None,
        }
    }
}

/// The lazily built lookups of one page: each is read from the store at most once, the first time a
/// contact needs it.
#[derive(Default)]
pub struct Index {
    /// CONTACT source id (from a snapshot, or a tombstone's `source_id`) to the source row.
    by_contact: Option<HashMap<String, i64>>,
    /// A uid folded into a person by a merge, to the survivor.
    merged: Option<HashMap<String, i64>>,
    /// Every uid held by a stripped tombstone of this account.
    stripped: Option<HashSet<String>>,
}

impl Index {
    fn by_contact(&mut self, conn: &Connection, acct: Acct) -> Result<&HashMap<String, i64>> {
        if self.by_contact.is_none() {
            let mut stmt = conn.prepare(
                "SELECT id, snapshot FROM person_sources \
                  WHERE provider = ?1 AND account = ?2 AND snapshot IS NOT NULL",
            )?;
            let rows = stmt
                .query_map(params![acct.provider, acct.email], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            let mut map = HashMap::new();
            for (id, text) in rows {
                if let Some(contact) = contact_id_of(&text) {
                    map.entry(contact).or_insert(id);
                }
            }
            self.by_contact = Some(map);
        }
        Ok(self.by_contact.as_ref().expect("filled above"))
    }

    fn merged(&mut self, conn: &Connection) -> Result<&HashMap<String, i64>> {
        if self.merged.is_none() {
            self.merged = Some(sources::merged_ident_owners(conn)?);
        }
        Ok(self.merged.as_ref().expect("filled above"))
    }

    fn stripped(&mut self, conn: &Connection, acct: Acct) -> Result<&HashSet<String>> {
        if self.stripped.is_none() {
            let mut stmt = conn.prepare(
                "SELECT snapshot FROM person_sources \
                  WHERE provider = ?1 AND account = ?2 AND state IN (?3, ?4) \
                    AND snapshot IS NOT NULL",
            )?;
            let rows = stmt
                .query_map(
                    params![
                        acct.provider,
                        acct.email,
                        STATE_IGNORED,
                        STATE_PENDING_DELETE
                    ],
                    |r| r.get::<_, String>(0),
                )?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            let mut held = HashSet::new();
            for text in rows {
                let Ok(v) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                if !is_tombstone(&v) {
                    continue;
                }
                held.extend(
                    v["pm_uids"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|i| i.as_str().map(str::to_string)),
                );
            }
            self.stripped = Some(held);
        }
        Ok(self.stripped.as_ref().expect("filled above"))
    }
}

/// The CONTACT source id a stored snapshot holds: in a contact's snapshot, its `sources` list; in a
/// tombstone, `source_id`.
fn contact_id_of(snapshot: &str) -> Option<String> {
    let v: Value = serde_json::from_str(snapshot).ok()?;
    if is_tombstone(&v) {
        return v
            .get("source_id")
            .and_then(Value::as_str)
            .map(str::to_string);
    }
    v.get("sources")?
        .as_array()?
        .iter()
        .find(|s| s.get("type").and_then(Value::as_str) == Some("CONTACT"))?
        .get("id")?
        .as_str()
        .map(str::to_string)
}

pub(super) fn source_by_name(
    conn: &Connection,
    acct: Acct,
    name: &str,
) -> Result<Option<SourceRow>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT {SOURCE_COLUMNS} FROM person_sources \
                  WHERE provider = ?1 AND account = ?2 AND external_id = ?3"
            ),
            params![acct.provider, acct.email, name],
            read_source,
        )
        .optional()?)
}

pub(super) fn source_by_row(conn: &Connection, id: i64) -> Result<Option<SourceRow>> {
    Ok(conn
        .query_row(
            &format!("SELECT {SOURCE_COLUMNS} FROM person_sources WHERE id = ?1"),
            params![id],
            read_source,
        )
        .optional()?)
}

/// The person a uid belongs to (their own, or one a merge folded into them), and whether they are in
/// Trash.
fn holder_of(conn: &Connection, idx: &mut Index, ident: &str) -> Result<Option<(i64, bool)>> {
    if let Some(found) = sources::person_for_own_ident(conn, ident)? {
        return Ok(Some(found));
    }
    let Some(&survivor) = idx.merged(conn)?.get(ident) else {
        return Ok(None);
    };
    Ok(conn
        .query_row(
            "SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1",
            params![survivor],
            |r| r.get::<_, bool>(0),
        )
        .optional()?
        .map(|trashed| (survivor, trashed)))
}

/// The person an earlier vCard import made or matched by this UID, and whether they are in Trash:
/// the import keeps each card's UID as its source's external id.
fn earlier_import_of(conn: &Connection, ident: &str) -> Result<Option<(i64, bool)>> {
    let Some(id) = sources::person_for_source(conn, crate::people::PROVIDER_VCARD, "", ident)?
    else {
        return Ok(None);
    };
    Ok(conn
        .query_row(
            "SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1",
            params![id],
            |r| r.get::<_, bool>(0),
        )
        .optional()?
        .map(|trashed| (id, trashed)))
}

/// Whether a tombstone of this account holds `ident`: one still attached to its person goes by that
/// person's own uids, a stripped one by its `pm_uids`.
fn tombstone_holds(conn: &Connection, idx: &mut Index, acct: Acct, ident: &str) -> Result<bool> {
    let attached: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_sources s JOIN people p ON p.id = s.person_id \
          WHERE s.provider = ?1 AND s.account = ?2 AND s.state IN (?3, ?4) \
            AND (p.uid = ?5 OR EXISTS (SELECT 1 FROM json_each(p.merged_uids) WHERE value = ?5)))",
        params![
            acct.provider,
            acct.email,
            STATE_IGNORED,
            STATE_PENDING_DELETE,
            ident
        ],
        |r| r.get(0),
    )?;
    Ok(attached || idx.stripped(conn, acct)?.contains(ident))
}

/// The person's links on this account.
fn links_of(conn: &Connection, acct: Acct, person_id: i64) -> Result<Vec<SourceRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {SOURCE_COLUMNS} FROM person_sources \
          WHERE provider = ?1 AND account = ?2 AND person_id = ?3 ORDER BY id"
    ))?;
    let rows = stmt
        .query_map(params![acct.provider, acct.email, person_id], read_source)?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Find what a Google contact is to PM, in the spec's order.
pub fn find(conn: &Connection, acct: Acct, m: &Mapped, idx: &mut Index) -> Result<Match> {
    if let Some(row) = source_by_name(conn, acct, &m.resource_name)? {
        return Ok(Match::Source(row));
    }
    for previous in &m.previous_names {
        if let Some(row) = source_by_name(conn, acct, previous)? {
            return Ok(Match::Source(row));
        }
    }
    if let Some(contact) = &m.contact_id {
        let id = idx.by_contact(conn, acct)?.get(contact).copied();
        if let Some(row) = id.map(|id| source_by_row(conn, id)).transpose()?.flatten() {
            return Ok(Match::Source(row));
        }
    }
    // A deletion carries no `clientData`, so it can only have matched above.
    if m.deleted {
        return Ok(Match::New);
    }
    let Some(ident) = m.ident.as_deref() else {
        return Ok(Match::New);
    };
    let holder = match holder_of(conn, idx, ident)? {
        Some(found) => Some(found),
        // An Apple card's id is Apple's own unless PM wrote it, so an earlier vCard import is the one
        // other place its UID can have been seen (a file exported from icloud.com carries them).
        // Ids only, never a name or a number.
        None if acct.provider == crate::people::PROVIDER_ICLOUD => earlier_import_of(conn, ident)?,
        None => None,
    };
    let live_outside_trash = holder.is_some_and(|(_, trashed)| !trashed);
    if !live_outside_trash && tombstone_holds(conn, idx, acct, ident)? {
        return Ok(Match::Tombstone);
    }
    let Some((person, _)) = holder else {
        return Ok(Match::New);
    };
    let links = links_of(conn, acct, person)?;
    // First, a create PM sent and never heard about: this is what became of it, whatever other contact
    // the person has here by now (they were merged with someone who has one).
    if let Some(l) = links
        .iter()
        .find(|l| l.state == STATE_LOCAL_ONLY && l.external_id.is_none())
    {
        return Ok(Match::FillLocal(l.clone()));
    }
    if let Some(l) = links
        .iter()
        .find(|l| l.state == STATE_PENDING_CREATE && l.external_id.is_none())
    {
        return Ok(Match::LinkPending(l.clone()));
    }
    // A person already linked to another contact of this account: this one is a new person, a Google
    // duplicate for the duplicate review (the resource name matched above would have found it).
    if links.iter().any(|l| l.state == STATE_LINKED) {
        return Ok(Match::New);
    }
    Ok(Match::AddTo(person))
}
