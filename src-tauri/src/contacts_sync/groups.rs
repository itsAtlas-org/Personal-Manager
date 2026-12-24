// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Contact groups and PM's labels (spec 7.5 "Labels", read side). Google's groups map to PM labels
//! through `label_sources`, per account:
//!
//! - **Only `USER_CONTACT_GROUP` groups are labels.** Starred is the star, `myContacts` is implicit,
//!   and every other system group (friends, family, coworkers and the rest) is ignored here and its
//!   memberships are never touched.
//! - A user group with no link is **adopted by its folded name** (a PM label of that name gets the
//!   link), else a PM label is created.
//! - A **rename in Google renames the PM label**, unless the new name is another PM label's, when it
//!   joins "Changes to check" instead of being forced.
//! - A group **deleted in Google** never deletes the PM label: it joins "Changes to check".
//!
//! Those two kinds of note have no table of their own (this PR needs no migration), so they are one
//! `settings` entry, [`NOTES_KEY`], `{ "<account>": [ { label_id, kind, name } ] }`. A note counts
//! only while its label still has a link with an id on that account, so forgetting an account's
//! links or answering "Keep it in PM only" retires it without anyone clearing the entry.
//!
//! Nothing here goes through the PM writes that will mark a person for sending (a label rename, a
//! label on a person): the sync's own apply path never marks anyone dirty.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contacts_accounts::Acct;
use crate::db;
use crate::error::Result;
use crate::people::fold::fold_key;
use crate::people::{self, outbox, touch_people};

/// `settings` key holding the group notes (see the module docs).
pub const NOTES_KEY: &str = "contacts_label_notes";

/// `groupType` of a group the user made.
const USER_GROUP: &str = "USER_CONTACT_GROUP";

/// What a note says.
pub const NOTE_DELETED: &str = "deleted";
pub const NOTE_COLLIDES: &str = "collides";

/// One thing about a label the user should look at.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LabelNote {
    pub label_id: i64,
    /// [`NOTE_DELETED`] or [`NOTE_COLLIDES`].
    pub kind: String,
    /// For a collision, the name Google gave the group.
    #[serde(default)]
    pub name: String,
}

/// One entry of a `contactGroups.list` page.
pub struct GroupEntry {
    pub resource_name: String,
    pub name: String,
    pub etag: Option<String>,
    pub user_group: bool,
    pub deleted: bool,
}

/// What a groups pass changed.
#[derive(Default)]
pub struct GroupStats {
    pub changed: bool,
}

/// A group of a listing page, or `None` for an entry PM can't read.
pub fn parse_group(v: &Value) -> Option<GroupEntry> {
    let resource_name = v.get("resourceName")?.as_str()?.to_string();
    if !crate::people_google::plan::is_group_resource(&resource_name) {
        return None;
    }
    let deleted = v
        .pointer("/metadata/deleted")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Some(GroupEntry {
        name: v
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        etag: v.get("etag").and_then(Value::as_str).map(str::to_string),
        user_group: v.get("groupType").and_then(Value::as_str) == Some(USER_GROUP),
        resource_name,
        deleted,
    })
}

// --- the notes ------------------------------------------------------------------------------------

/// The key an account's notes sit under in [`NOTES_KEY`]: a Google account's bare address (as they
/// have been stored since the notes began), any other provider's `provider:address`, so two
/// providers at one address keep two lists.
fn notes_key(acct: Acct) -> String {
    if acct.provider == crate::people::PROVIDER_GOOGLE {
        acct.email.to_string()
    } else {
        format!("{}:{}", acct.provider, acct.email)
    }
}

fn read_all_notes(conn: &Connection) -> Result<BTreeMap<String, Vec<LabelNote>>> {
    Ok(db::get_setting(conn, NOTES_KEY)?
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default())
}

fn write_all_notes(conn: &Connection, all: &BTreeMap<String, Vec<LabelNote>>) -> Result<()> {
    let all: BTreeMap<&String, &Vec<LabelNote>> =
        all.iter().filter(|(_, notes)| !notes.is_empty()).collect();
    if all.is_empty() {
        db::delete_setting(conn, NOTES_KEY)
    } else {
        db::set_setting(
            conn,
            NOTES_KEY,
            &serde_json::to_string(&all).unwrap_or_default(),
        )
    }
}

/// The account's notes that still mean something: their label has a link with an id here.
pub fn notes_of(conn: &Connection, acct: Acct) -> Result<Vec<LabelNote>> {
    let mut mine = read_all_notes(conn)?
        .remove(&notes_key(acct))
        .unwrap_or_default();
    let mut stmt = conn.prepare(
        "SELECT label_id FROM label_sources \
          WHERE provider = ?1 AND account = ?2 AND external_id IS NOT NULL",
    )?;
    let live = stmt
        .query_map(params![acct.provider, acct.email], |r| r.get::<_, i64>(0))?
        .collect::<std::result::Result<HashSet<_>, _>>()?;
    mine.retain(|n| live.contains(&n.label_id));
    Ok(mine)
}

fn put_note(conn: &Connection, acct: Acct, note: LabelNote) -> Result<bool> {
    let mut all = read_all_notes(conn)?;
    let mine = all.entry(notes_key(acct)).or_default();
    if let Some(at) = mine
        .iter()
        .position(|n| n.label_id == note.label_id && n.kind == note.kind)
    {
        if mine[at] == note {
            return Ok(false);
        }
        mine[at] = note;
    } else {
        mine.push(note);
    }
    write_all_notes(conn, &all)?;
    Ok(true)
}

pub(super) fn drop_notes(
    conn: &Connection,
    acct: Acct,
    label_id: i64,
    kind: Option<&str>,
) -> Result<bool> {
    let mut all = read_all_notes(conn)?;
    let Some(mine) = all.get_mut(&notes_key(acct)) else {
        return Ok(false);
    };
    let before = mine.len();
    mine.retain(|n| !(n.label_id == label_id && kind.is_none_or(|k| n.kind == k)));
    if mine.len() == before {
        return Ok(false);
    }
    write_all_notes(conn, &all)?;
    Ok(true)
}

// --- the map from a group to a label ----------------------------------------------------------------

/// How a person's memberships read as labels in one account.
#[derive(Clone, Default)]
pub struct LabelMap {
    /// This account's groups by resource name, to the name of the PM label each is.
    pub names: HashMap<String, String>,
    /// Folded names of the labels whose group Google deleted and the user hasn't answered for. A
    /// membership can't name a deleted group, so the merge keeps these labels as PM has them rather
    /// than reading their absence as Google taking them off everyone. Also the labels kept in PM
    /// only, which no group of this account holds.
    pub held: HashSet<String>,
}

/// The account's [`LabelMap`].
pub fn label_map(conn: &Connection, acct: Acct) -> Result<LabelMap> {
    let mut stmt = conn.prepare(
        "SELECT s.external_id, l.name FROM label_sources s JOIN contact_labels l ON l.id = s.label_id \
          WHERE s.provider = ?1 AND s.account = ?2 AND s.external_id IS NOT NULL",
    )?;
    let names = stmt
        .query_map(params![acct.provider, acct.email], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<std::result::Result<HashMap<String, String>, _>>()?;
    drop(stmt);
    let mut held = HashSet::new();
    for note in notes_of(conn, acct)? {
        if note.kind == NOTE_DELETED {
            let key: Option<String> = conn
                .query_row(
                    "SELECT name_key FROM contact_labels WHERE id = ?1",
                    params![note.label_id],
                    |r| r.get(0),
                )
                .optional()?;
            held.extend(key);
        }
    }
    // A label kept in PM only (its link has no id) has no group to be a member of: PM's labelling of
    // it is PM's, and a snapshot taken while its group still stood must not read as Google taking it
    // off everyone.
    let mut kept = conn.prepare(
        "SELECT l.name_key FROM label_sources s JOIN contact_labels l ON l.id = s.label_id \
          WHERE s.provider = ?1 AND s.account = ?2 AND s.external_id IS NULL",
    )?;
    let kept = kept
        .query_map(params![acct.provider, acct.email], |r| {
            r.get::<_, String>(0)
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    held.extend(kept);
    Ok(LabelMap { names, held })
}

/// A linked label: its id, its folded name, its name, and the etag of the group as last read.
type Linked = (i64, String, String, Option<String>);

fn linked_label(conn: &Connection, acct: Acct, external: &str) -> Result<Option<Linked>> {
    Ok(conn
        .query_row(
            "SELECT l.id, l.name_key, l.name, s.etag FROM label_sources s \
               JOIN contact_labels l ON l.id = s.label_id \
              WHERE s.provider = ?1 AND s.account = ?2 AND s.external_id = ?3",
            params![acct.provider, acct.email, external],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?)
}

pub(super) fn label_by_key(conn: &Connection, key: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM contact_labels WHERE name_key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()?)
}

/// The account's link row of a label: `Some(external id)` for a row, `None` for none; the inner
/// `None` is a row that means "keep this label in PM only".
pub(super) fn link_row(
    conn: &Connection,
    acct: Acct,
    label_id: i64,
) -> Result<Option<Option<String>>> {
    Ok(conn
        .query_row(
            "SELECT external_id FROM label_sources \
              WHERE provider = ?1 AND account = ?2 AND label_id = ?3",
            params![acct.provider, acct.email, label_id],
            |r| r.get(0),
        )
        .optional()?)
}

fn set_link(conn: &Connection, acct: Acct, label_id: i64, entry: &GroupEntry) -> Result<()> {
    conn.execute(
        "INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
         VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(label_id, provider, account) DO UPDATE SET \
             external_id = excluded.external_id, etag = excluded.etag",
        params![
            label_id,
            acct.provider,
            acct.email,
            entry.resource_name,
            entry.etag
        ],
    )?;
    // The group is here, so a delete PM owed it for this group no longer stands (a label PM deleted
    // while not sending comes back on the next sync, which the confirm said it would).
    outbox::drop_label_ops(conn, acct, &entry.resource_name, Some(outbox::OP_DELETE))?;
    Ok(())
}

/// Apply a page of groups, in the caller's transaction. Never deletes a label and never touches a
/// person's labels but through a rename, which only moves their `updated_at`.
pub fn apply_groups(tx: &Connection, acct: Acct, entries: &[GroupEntry]) -> Result<GroupStats> {
    people::require_transaction(tx)?;
    let mut stats = GroupStats::default();
    for entry in entries {
        // A system group, or one PM can't name: never a label. A deleted entry names only its
        // resource name, so it is judged by whether PM had it linked.
        if entry.deleted {
            if let Some((label_id, ..)) = linked_label(tx, acct, &entry.resource_name)? {
                stats.changed |= put_note(
                    tx,
                    acct,
                    LabelNote {
                        label_id,
                        kind: NOTE_DELETED.into(),
                        name: String::new(),
                    },
                )?;
            }
            continue;
        }
        if !entry.user_group || entry.name.trim().is_empty() {
            continue;
        }
        stats.changed |= apply_group(tx, acct, entry)?;
    }
    Ok(stats)
}

fn apply_group(tx: &Connection, acct: Acct, entry: &GroupEntry) -> Result<bool> {
    let name = crate::people::fold::clean_text(&entry.name);
    let key = fold_key(&name);
    if key.is_empty() {
        return Ok(false);
    }
    let mut changed = false;
    if let Some((label_id, current_key, current_name, stored_etag)) =
        linked_label(tx, acct, &entry.resource_name)?
    {
        // Known. A group that is back (or never was gone) clears its "deleted" note.
        changed |= drop_notes(tx, acct, label_id, Some(NOTE_DELETED))?;
        // Google's etag is unchanged: the group is what PM last read, so a name PM has given the
        // label since (which is PM's to send) is not Google's to undo.
        if entry.etag.is_some() && entry.etag == stored_etag {
            return Ok(changed);
        }
        tx.execute(
            "UPDATE label_sources SET etag = ?4 \
              WHERE provider = ?1 AND account = ?2 AND label_id = ?3",
            params![acct.provider, acct.email, label_id, entry.etag],
        )?;
        // A rename PM owes this group, and the group still has the name it had when PM queued it:
        // only its etag moved, so the next send (with the etag just read) carries PM's name.
        // Compared folded: a label adopted by folded name can differ from its group in case or
        // accents, and that must not read as Google having renamed the group.
        if outbox::pending_rename_from(tx, acct, &entry.resource_name)?
            .is_some_and(|from| fold_key(&from) == key)
        {
            return Ok(changed);
        }
        if key == current_key {
            // Only the case or the accents of the name changed: the same label, written as Google
            // writes it now.
            if name != current_name {
                rename_label(tx, label_id, &name, &key)?;
                // Google's name stands: a rename PM owed it is moot.
                outbox::drop_label_ops(tx, acct, &entry.resource_name, Some(outbox::OP_RENAME))?;
                changed = true;
            }
            changed |= drop_notes(tx, acct, label_id, Some(NOTE_COLLIDES))?;
            return Ok(changed);
        }
        return match label_by_key(tx, &key)? {
            Some(other) if other != label_id => Ok(changed
                | put_note(
                    tx,
                    acct,
                    LabelNote {
                        label_id,
                        kind: NOTE_COLLIDES.into(),
                        name,
                    },
                )?),
            _ => {
                rename_label(tx, label_id, &name, &key)?;
                outbox::drop_label_ops(tx, acct, &entry.resource_name, Some(outbox::OP_RENAME))?;
                drop_notes(tx, acct, label_id, Some(NOTE_COLLIDES))?;
                Ok(true)
            }
        };
    }
    // Not linked yet: adopt the PM label of that folded name, else make one.
    match label_by_key(tx, &key)? {
        Some(label_id) => match link_row(tx, acct, label_id)? {
            // "Keep it in PM only" stays what the user chose.
            Some(None) => Ok(false),
            // Linked to another group of the account: the old one was deleted and a new one has the
            // name, or two groups share a folded name. Re-point only a deleted link.
            Some(Some(_)) => {
                let was_deleted = notes_of(tx, acct)?
                    .iter()
                    .any(|n| n.label_id == label_id && n.kind == NOTE_DELETED);
                if was_deleted {
                    set_link(tx, acct, label_id, entry)?;
                    drop_notes(tx, acct, label_id, None)?;
                    Ok(true)
                } else {
                    Ok(false)
                }
            }
            None => {
                set_link(tx, acct, label_id, entry)?;
                Ok(true)
            }
        },
        None => {
            // A label PM refuses (a name it can't hold) is not a label here either.
            let Ok(label_id) = people::create_label_in(tx, &name) else {
                return Ok(false);
            };
            set_link(tx, acct, label_id, entry)?;
            Ok(true)
        }
    }
}

/// Rename a label in place and move the `updated_at` of everyone who carries it. Not
/// `people::rename_label_in`: that is PM's own write and will mark carriers for sending.
fn rename_label(tx: &Connection, label_id: i64, name: &str, key: &str) -> Result<()> {
    tx.execute(
        "UPDATE contact_labels SET name = ?2, name_key = ?3 WHERE id = ?1",
        params![label_id, name, key],
    )?;
    let mut stmt = tx.prepare("SELECT person_id FROM person_labels WHERE label_id = ?1")?;
    let carriers = stmt
        .query_map(params![label_id], |r| r.get::<_, i64>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);
    touch_people(tx, &carriers)
}

/// A complete listing of every group: a linked label whose group was not in it is deleted in Google
/// (a note, never a deletion).
pub fn mark_missing_groups(
    tx: &Connection,
    acct: Acct,
    listed: &HashSet<String>,
) -> Result<GroupStats> {
    people::require_transaction(tx)?;
    let mut stats = GroupStats::default();
    let mut stmt = tx.prepare(
        "SELECT label_id, external_id FROM label_sources \
          WHERE provider = ?1 AND account = ?2 AND external_id IS NOT NULL",
    )?;
    let linked = stmt
        .query_map(params![acct.provider, acct.email], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);
    for (label_id, external) in linked {
        if !listed.contains(&external) {
            stats.changed |= put_note(
                tx,
                acct,
                LabelNote {
                    label_id,
                    kind: NOTE_DELETED.into(),
                    name: String::new(),
                },
            )?;
        }
    }
    Ok(stats)
}
