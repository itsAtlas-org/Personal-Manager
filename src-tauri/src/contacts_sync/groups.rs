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
//!   joins "Changes to check" instead of being forced. A rename is a change of the name PM last read,
//!   kept beside the group's version ([`read_version`]), never a version that moved: an iCloud list's
//!   moves with its members, and a Google group's for reasons of Google's own.
//! - A group **deleted in Google** never deletes the PM label: it joins "Changes to check".
//! - A label under another is a group called by its whole path. Once every group of a reading has been
//!   applied, the labels below a renamed one follow it, and a new or renamed one goes under the label its
//!   name says ([`labels::settle_in`]). The groups of those that followed are owed their new names.
//!
//! Those two kinds of note have no table of their own (this PR needs no migration), so they are one
//! `settings` entry, [`NOTES_KEY`], `{ "<account>": [ { label_id, kind, name } ] }`. A note counts
//! only while its label still has a link with an id on that account, so forgetting an account's
//! links or answering "Keep it in PM only" retires it without anyone clearing the entry.
//!
//! Nothing here goes through the PM writes that will mark a person for sending (a label rename, a
//! label on a person). All it owes anybody is the other provider's list of a label a rename
//! came for from the first ([`outbox::queue_label_rename_elsewhere`]), and the names of the labels below it.
//!
//! What PM itself sends of an iCloud list is known here too, so its own write is never read back as
//! somebody's change ([`hear`], [`never_made`]); the sending is `outbound_icloud`'s.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contacts_accounts::Acct;
use crate::dav::unread::same_etag;
use crate::db;
use crate::error::Result;
use crate::people::fold::fold_key;
use crate::people::labels::{self, Came};
use crate::people::{self, outbox, touch_people};
use crate::people_google::map::Snap;
use crate::people_icloud::map::{self as card_map, Group};

/// `settings` key holding the group notes (see the module docs).
pub const NOTES_KEY: &str = "contacts_label_notes";

/// `groupType` of a group the user made.
const USER_GROUP: &str = "USER_CONTACT_GROUP";

/// What a note says.
pub const NOTE_DELETED: &str = "deleted";
pub const NOTE_COLLIDES: &str = "collides";
/// PM can't change the label's iCloud list without losing something of it (a card in a version of the
/// format PM doesn't write, or that isn't text): what PM owes it stays in PM.
pub const NOTE_UNWRITABLE: &str = "unwritable";

/// `settings` key holding, per Apple account, the lists that are no label's: a second one of a name that
/// is a label's list already. A label made under that name later becomes the one there is.
const SPARE_KEY: &str = "icloud_spare_lists";

/// One thing about a label the user should look at.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LabelNote {
    pub label_id: i64,
    /// [`NOTE_DELETED`], [`NOTE_COLLIDES`] or [`NOTE_UNWRITABLE`].
    pub kind: String,
    /// For a collision, the name Google gave the group; for a list PM can't change, the version it was
    /// found so at: another one is tried again.
    #[serde(default)]
    pub name: String,
    /// The user has seen it, and nothing is to be asked again. (Only a list PM can't change keeps its note
    /// once answered: it still says what not to try.)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub answered: bool,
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
    /// A group got its label just now, and PM holds contacts it hasn't read against every one of
    /// their groups (their links keep no version). One of them may be in this one, and no change list
    /// will name it: every contact has to be listed again.
    pub relist: bool,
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

pub(super) fn put_note(conn: &Connection, acct: Acct, note: LabelNote) -> Result<bool> {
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
    /// Those of `held` whose list is there and couldn't be read (an Apple list PM goes on without). It
    /// may read again, so a snapshot keeps what it last said of them ([`super::apply`]).
    pub unread: HashSet<String>,
    /// This account's lists aren't being read (left alone, or already copied once): a contact's
    /// memberships change no label, and the agreed copy of them stays as it was.
    pub off: bool,
}

/// The folded names of the labels whose group was renamed onto another label's name, while the user
/// hasn't said what to do.
pub(super) fn colliding(conn: &Connection, acct: Acct) -> Result<HashSet<String>> {
    let mut stmt = conn.prepare_cached("SELECT name_key FROM contact_labels WHERE id = ?1")?;
    let mut keys = HashSet::new();
    for note in notes_of(conn, acct)? {
        if note.kind == NOTE_COLLIDES {
            let key: Option<String> = stmt
                .query_row(params![note.label_id], |r| r.get(0))
                .optional()?;
            keys.extend(key);
        }
    }
    Ok(keys)
}

/// The names (folded) the account has given lists that are other labels' names, while the user hasn't said
/// what to do. The label of such a name gets no list of its own meanwhile: there would be two.
pub(super) fn names_asked_about(conn: &Connection, acct: Acct) -> Result<HashSet<String>> {
    let notes = notes_of(conn, acct)?.into_iter();
    let asked = notes.filter(|n| n.kind == NOTE_COLLIDES);
    Ok(asked.map(|n| fold_key(&n.name)).collect())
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
    Ok(LabelMap {
        names,
        held,
        unread: HashSet::new(),
        off: !crate::contacts_accounts::reads_lists_for(conn, acct)?,
    })
}

// --- a group's version, and the name it was last read with ------------------------------------------

/// Whether the name a group had when PM last read it is kept beside its version. A version that moved
/// doesn't say that the group was renamed: an iCloud list is a card whose members are lines on it, and a
/// Google group's etag moves without its name too. So only a change of that name renames the label; a name
/// PM gave the label since stays, and so does an answered collision. An Outlook category is its name, and
/// never has another.
fn names_by_last_seen(acct: Acct) -> bool {
    acct.provider != crate::people::PROVIDER_MICROSOFT
}

/// What `label_sources.etag` holds for a group whose name is kept beside its version.
#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct SeenVersion {
    /// `None` for a list PM has made and not read yet.
    #[serde(default)]
    pub(super) etag: Option<String>,
    /// The group's name (cleaned, not folded) when PM last read it.
    #[serde(default)]
    pub(super) seen: Option<String>,
    /// PM's last write of it, until PM knows whether it arrived.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) sent: Option<SentList>,
}

/// What a write of an iCloud list says, noted before it goes: without it, a write whose answer never
/// came would read as somebody's change at Apple, and undo what PM's user did since ([`hear`]).
#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct SentList {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) name: Option<String>,
    /// The links (`person_sources.id`) put on the list.
    #[serde(default)]
    pub(super) on: Vec<i64>,
    #[serde(default)]
    pub(super) off: Vec<i64>,
}

impl SeenVersion {
    pub(super) fn parse(stored: Option<&str>) -> Option<SeenVersion> {
        serde_json::from_str(stored?).ok()
    }

    /// PM sent this list to be made, and hasn't heard whether it was.
    pub(super) fn is_unheard(&self) -> bool {
        self.etag.is_none() && self.sent.is_some()
    }

    pub(super) fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
}

/// The value `label_sources.etag` stores for a group read as `etag` with the name `name`: both, and what
/// `was` there says PM sent ([`names_by_last_seen`]), or the version alone.
pub(super) fn stored_version(
    acct: Acct,
    etag: Option<&str>,
    name: &str,
    was: Option<SeenVersion>,
) -> Option<String> {
    if !names_by_last_seen(acct) {
        return etag.map(str::to_string);
    }
    let now = SeenVersion {
        etag: etag.map(str::to_string),
        seen: Some(name.to_string()),
        sent: was.and_then(|v| v.sent),
    };
    Some(now.to_json())
}

/// A stored `label_sources.etag` read back: the group's version and the name it was last read with. A
/// value that isn't in that shape is a bare version with no name, as Google's all were once
/// ([`names_to_learn`]).
pub fn read_version(acct: Acct, stored: Option<&str>) -> (Option<String>, Option<String>) {
    let Some(stored) = stored else {
        return (None, None);
    };
    if names_by_last_seen(acct) {
        if let Some(v) = SeenVersion::parse(Some(stored)) {
            return (v.etag, v.seen);
        }
    }
    (Some(stored.to_string()), None)
}

/// Whether a group of the account has no name kept beside its version: PM has to list them all once more, as
/// the changes alone wouldn't name it. Not one that was deleted there, which no listing has.
pub(super) fn names_to_learn(conn: &Connection, acct: Acct) -> Result<bool> {
    if !names_by_last_seen(acct) {
        return Ok(false);
    }
    let gone: HashSet<i64> = notes_of(conn, acct)?
        .into_iter()
        .filter(|n| n.kind == NOTE_DELETED)
        .map(|n| n.label_id)
        .collect();
    let mut stmt = conn.prepare(
        "SELECT label_id, etag FROM label_sources \
          WHERE provider = ?1 AND account = ?2 AND external_id IS NOT NULL",
    )?;
    let linked = stmt
        .query_map(params![acct.provider, acct.email], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(linked.iter().any(|(label, stored)| {
        !gone.contains(label) && SeenVersion::parse(stored.as_deref()).is_none()
    }))
}

/// A linked label: its id, its folded name, its name, and the version of the group as stored.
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

/// What a label is called now, or `None` once it is gone.
pub(super) fn label_name(conn: &Connection, label_id: i64) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT name FROM contact_labels WHERE id = ?1",
            params![label_id],
            |r| r.get(0),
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

/// The label's group on this account, when there is one: not for a label kept in PM only, nor for one whose
/// group the account deleted while the user is still to say what becomes of it.
pub(crate) fn live_group(conn: &Connection, acct: Acct, label_id: i64) -> Result<Option<String>> {
    let gone = notes_of(conn, acct)?
        .iter()
        .any(|n| n.label_id == label_id && n.kind == NOTE_DELETED);
    Ok(link_row(conn, acct, label_id)?.flatten().filter(|_| !gone))
}

fn set_link(conn: &Connection, acct: Acct, label_id: i64, entry: &GroupEntry) -> Result<()> {
    let name = crate::people::fold::clean_text(&entry.name);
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
            stored_version(acct, entry.etag.as_deref(), &name, None)
        ],
    )?;
    // The group is here, so a delete PM owed it for this group no longer stands (a label PM deleted
    // while not sending comes back on the next sync, which the confirm said it would).
    outbox::drop_label_ops(conn, acct, &entry.resource_name, Some(outbox::OP_DELETE))?;
    // Nor is it one to be made again: it has turned up.
    outbox::drop_label_ops(conn, acct, &entry.resource_name, Some(outbox::OP_MAKE))?;
    Ok(())
}

/// Apply a page of groups, in the caller's transaction. Never deletes a label and never touches a
/// person's labels but through a rename, which only moves their `updated_at`. While PM is `sending`
/// the account's list changes, a group whose label the user deleted isn't a label again: its delete is
/// tried at every pass, and Google has only refused it so far. With sending off it comes back, which
/// the user was told when they deleted it; so it does when the lists are copied once.
///
/// `arrived` collects the labels made or given another name here, over one pass of the account: its groups
/// may be read more than once, and a label may come before the one it goes under.
pub fn apply_groups(
    tx: &Connection,
    acct: Acct,
    entries: &[GroupEntry],
    sending: bool,
    arrived: &mut HashSet<i64>,
) -> Result<GroupStats> {
    people::require_transaction(tx)?;
    let mut stats = GroupStats::default();
    let mut came = Came::default();
    let going: HashSet<String> = if sending {
        outbox::label_ops(tx, acct)?
            .into_iter()
            .filter(|o| o.kind == outbox::OP_DELETE && !o.is_kept())
            .map(|o| o.external_id)
            .collect()
    } else {
        HashSet::new()
    };
    // The folded names of the labels given a group here.
    let mut given: HashSet<String> = HashSet::new();
    for entry in entries {
        // A system group, or one PM can't name: never a label. A deleted entry names only its
        // resource name, so it is judged by whether PM had it linked.
        if entry.deleted {
            if let Some((label_id, ..)) = linked_label(tx, acct, &entry.resource_name)? {
                stats.changed |= note_deleted(tx, acct, label_id)?;
            }
            continue;
        }
        if !entry.user_group || entry.name.trim().is_empty() || going.contains(&entry.resource_name)
        {
            continue;
        }
        stats.changed |= apply_group(tx, acct, entry, &mut given, &mut came)?;
        if acct.provider == crate::people::PROVIDER_ICLOUD {
            let is_labels = linked_label(tx, acct, &entry.resource_name)?.is_some();
            let key = fold_key(&crate::people::fold::clean_text(&entry.name));
            change_spares(tx, acct, |lists| {
                if is_labels {
                    lists.remove(&entry.resource_name);
                } else {
                    lists.insert(entry.resource_name.clone(), key);
                }
            })?;
        }
    }
    if !given.is_empty() {
        // What was agreed under one of these names was agreed of a group the label no longer had (or
        // of a label PM deleted, whose group is back). Kept, it would read as PM having taken
        // everyone out of this one.
        forget_agreed(tx, Some(acct), &given)?;
        stats.relist = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM person_sources WHERE provider = ?1 AND account = ?2 \
                AND state = ?3 AND external_id IS NOT NULL AND etag IS NULL)",
            params![acct.provider, acct.email, people::STATE_LINKED],
            |r| r.get(0),
        )?;
    }
    // After the names above, which are those the labels had as their groups were read.
    stats.changed |= labels::settle_in(tx, acct, &came, arrived)?;
    arrived.extend(came.new);
    Ok(stats)
}

/// Apply one group. `given` collects the label's name when the group is new to it, and `came` the label when
/// it is new, or has a new name.
fn apply_group(
    tx: &Connection,
    acct: Acct,
    entry: &GroupEntry,
    given: &mut HashSet<String>,
    came: &mut Came,
) -> Result<bool> {
    let name = crate::people::fold::clean_text(&entry.name);
    let key = fold_key(&name);
    if key.is_empty() {
        return Ok(false);
    }
    let mut changed = false;
    if let Some((label_id, current_key, current_name, stored)) =
        linked_label(tx, acct, &entry.resource_name)?
    {
        let (stored_etag, seen) = read_version(acct, stored.as_deref());
        let was = SeenVersion::parse(stored.as_deref()).filter(|_| names_by_last_seen(acct));
        // Known. A group that is back (or never was gone) clears its "deleted" note.
        changed |= drop_notes(tx, acct, label_id, Some(NOTE_DELETED))?;
        // The version is unchanged: the group is what PM last read, so a name PM has given the
        // label since (which is PM's to send) is not the provider's to undo. Only what it was read as may
        // still have to be noted.
        if entry.etag.is_some() && entry.etag == stored_etag {
            if names_by_last_seen(acct) && was.is_none() {
                let version = SeenVersion {
                    etag: stored_etag,
                    seen: Some(name),
                    sent: None,
                };
                store_version(tx, acct, &entry.resource_name, &version)?;
            }
            return Ok(changed);
        }
        // The name is one PM gave the list itself, by a write it never heard about: nobody renamed it
        // at the provider, and a name PM has given the label since is still to be sent.
        let ours = was.as_ref().and_then(|v| v.sent.as_ref()?.name.as_ref()) == Some(&name)
            || outbox::is_rename_sent(tx, acct, &entry.resource_name, &name)?;
        if ours {
            settle_rename(tx, acct, &entry.resource_name, &current_name, &name)?;
        }
        tx.execute(
            "UPDATE label_sources SET etag = ?4 \
              WHERE provider = ?1 AND account = ?2 AND label_id = ?3",
            params![
                acct.provider,
                acct.email,
                label_id,
                stored_version(acct, entry.etag.as_deref(), &name, was)
            ],
        )?;
        // A rename PM owes this group, and the group still has the name it had when PM queued it:
        // only its etag moved, so the next send (with the etag just read) carries PM's name.
        // Compared folded: a label adopted by folded name can differ from its group in case or
        // accents, and that must not read as Google having renamed the group.
        if outbox::pending_rename_from(tx, acct, &entry.resource_name)?
            .is_some_and(|from| fold_key(&from) == key)
        {
            // Nor did a rename PM never heard about arrive: one of those names later is somebody's own.
            outbox::forget_rename_sent(tx, acct, &entry.resource_name, None)?;
            return Ok(changed);
        }
        // It was renamed at the provider only when its name is not the one PM last read: whatever else
        // moved its version leaves a name PM gave the label, and a collision the user already answered,
        // as they are. A collision still waiting is asked again below, since the other label may have let
        // go of the name.
        let waiting = || -> Result<bool> {
            Ok(notes_of(tx, acct)?
                .iter()
                .any(|n| n.label_id == label_id && n.kind == NOTE_COLLIDES))
        };
        if (ours || seen.as_deref() == Some(name.as_str())) && !waiting()? {
            return Ok(changed);
        }
        if key == current_key {
            // Only the case or the accents of the name changed: the same label, written as Google
            // writes it now (but for the part that is its parent's name).
            let written = labels::as_written(tx, label_id, &name)?;
            if written != current_name {
                rename_label(tx, acct, label_id, &written, &key)?;
                came.renamed.entry(label_id).or_insert(current_name);
                changed = true;
            }
            // Google's name stands: a rename PM owed it is moot. So it is where both were given the same
            // name, as when a label and those below it are renamed there one by one.
            outbox::drop_label_ops(tx, acct, &entry.resource_name, Some(outbox::OP_RENAME))?;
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
                        ..LabelNote::default()
                    },
                )?),
            _ => {
                rename_label(tx, acct, label_id, &name, &key)?;
                came.renamed.entry(label_id).or_insert(current_name);
                came.new.insert(label_id);
                outbox::drop_label_ops(tx, acct, &entry.resource_name, Some(outbox::OP_RENAME))?;
                drop_notes(tx, acct, label_id, Some(NOTE_COLLIDES))?;
                Ok(true)
            }
        };
    }
    // Not linked yet. One PM asked for and never heard about is the label's it was asked for, by whatever
    // name that goes now; and owed that name. Deleted since, that label takes the group with it, as it does
    // when the answer comes; unless another has the name by now, which the group is then.
    if let Some(label_id) = outbox::group_asked_for(tx, acct, &key)? {
        outbox::forget_group_asked(tx, acct, label_id)?;
        let called = label_name(tx, label_id)?;
        if called.is_none()
            && label_by_key(tx, &key)?.is_none()
            && crate::contacts_accounts::sends_lists_for(tx, acct)?
        {
            outbox::queue_group_delete(tx, acct, &entry.resource_name)?;
            return Ok(true);
        }
        if let (Some(called), None) = (called, link_row(tx, acct, label_id)?) {
            set_link(tx, acct, label_id, entry)?;
            given.insert(fold_key(&called));
            if called != name {
                outbox::queue_label_rename_for(tx, label_id, acct, &name)?;
            }
            return Ok(true);
        }
    }
    // A list whose delete was taken back once it might have gone is the label's that was put back, whatever
    // name that goes by now (the label above it may have another since).
    if let Some(label_id) = outbox::list_kept_for(tx, acct, &entry.resource_name)? {
        if let (Some(called), None) = (label_name(tx, label_id)?, link_row(tx, acct, label_id)?) {
            set_link(tx, acct, label_id, entry)?;
            let called = fold_key(&called);
            if called != key {
                outbox::queue_label_rename_for(tx, label_id, acct, &name)?;
            }
            given.insert(called);
            return Ok(true);
        }
    }
    // Adopt the PM label of that folded name, else make one.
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
                    given.insert(key);
                    Ok(true)
                } else {
                    Ok(false)
                }
            }
            None => {
                set_link(tx, acct, label_id, entry)?;
                given.insert(key);
                Ok(true)
            }
        },
        None => {
            // A label PM refuses (a name it can't hold) is not a label here either.
            let Ok(label_id) = labels::create_alone_in(tx, &name) else {
                return Ok(false);
            };
            came.new.insert(label_id);
            set_link(tx, acct, label_id, entry)?;
            given.insert(key);
            Ok(true)
        }
    }
}

// --- what PM sent of a list ---------------------------------------------------------------------------

/// The list has the name `sent`, which PM gave it. A rename still owed is done with if that is the
/// label's name now, and otherwise is one from `sent`.
pub(super) fn settle_rename(
    tx: &Connection,
    acct: Acct,
    external: &str,
    label: &str,
    sent: &str,
) -> Result<()> {
    outbox::change_ops(tx, acct, |ops| {
        let is_it = |o: &outbox::LabelOp| o.kind == outbox::OP_RENAME && o.external_id == external;
        ops.retain(|o| !is_it(o) || label != sent);
        for op in ops.iter_mut().filter(|o| is_it(o)) {
            op.from = Some(sent.to_string());
            op.sent.clear();
        }
    })
}

/// Say on a link's agreed copy whether its contact is on the list of this label.
pub(super) fn agree_on(tx: &Connection, link: i64, label: &str, on: bool) -> Result<()> {
    let text: Option<Option<String>> = tx
        .query_row(
            "SELECT snapshot FROM person_sources WHERE id = ?1",
            params![link],
            |r| r.get(0),
        )
        .optional()?;
    let Some(mut snap) = text.flatten().as_deref().and_then(Snap::parse) else {
        return Ok(());
    };
    let key = fold_key(label);
    for labels in snap.label_names() {
        labels.retain(|l| fold_key(l) != key);
        if on {
            labels.push(label.to_string());
        }
    }
    tx.execute(
        "UPDATE person_sources SET snapshot = ?2 WHERE id = ?1",
        params![link, snap.to_json()],
    )?;
    Ok(())
}

/// The label's group isn't there any more: the user says what becomes of the label. Says whether that is
/// news. Nothing PM sent of it is on its way any more either: a list deleted before PM had heard that it
/// was made is one that was made, never one to make again ([`never_made`]).
pub(super) fn note_deleted(conn: &Connection, acct: Acct, label_id: i64) -> Result<bool> {
    if names_by_last_seen(acct) {
        let stored: Option<Option<String>> = conn
            .query_row(
                "SELECT etag FROM label_sources \
                  WHERE provider = ?1 AND account = ?2 AND label_id = ?3",
                params![acct.provider, acct.email, label_id],
                |r| r.get(0),
            )
            .optional()?;
        let version = SeenVersion::parse(stored.flatten().as_deref());
        if let Some(version) = version.filter(|v| v.sent.is_some()) {
            let version = SeenVersion {
                sent: None,
                ..version
            };
            conn.execute(
                "UPDATE label_sources SET etag = ?4 \
                  WHERE provider = ?1 AND account = ?2 AND label_id = ?3",
                params![acct.provider, acct.email, label_id, version.to_json()],
            )?;
        }
    }
    drop_notes(conn, acct, label_id, Some(NOTE_UNWRITABLE))?;
    let note = LabelNote {
        label_id,
        kind: NOTE_DELETED.into(),
        ..LabelNote::default()
    };
    put_note(conn, acct, note)
}

// --- a list PM can't change ----------------------------------------------------------------------------

/// PM can't change this label's list as it is at `version`. Asked about once: a later version that is no
/// better says nothing new to someone who has answered.
pub(super) fn note_unwritable(
    conn: &Connection,
    acct: Acct,
    label_id: i64,
    version: &str,
) -> Result<bool> {
    let was = unwritable_notes(conn, acct)?;
    let answered = was.iter().any(|n| n.label_id == label_id && n.answered);
    put_note(
        conn,
        acct,
        LabelNote {
            label_id,
            kind: NOTE_UNWRITABLE.into(),
            name: version.to_string(),
            answered,
        },
    )
}

pub(super) fn unwritable_notes(conn: &Connection, acct: Acct) -> Result<Vec<LabelNote>> {
    let mut notes = notes_of(conn, acct)?;
    notes.retain(|n| n.kind == NOTE_UNWRITABLE);
    Ok(notes)
}

/// The labels whose list is still at the version PM couldn't change: nothing is owed to those lists.
pub(crate) fn unwritable(conn: &Connection, acct: Acct) -> Result<HashSet<i64>> {
    let mut labels = HashSet::new();
    for note in unwritable_notes(conn, acct)? {
        let stored: Option<String> = conn.query_row(
            "SELECT etag FROM label_sources WHERE label_id = ?1 AND provider = ?2 AND account = ?3",
            params![note.label_id, acct.provider, acct.email],
            |r| r.get(0),
        )?;
        let (version, _) = read_version(acct, stored.as_deref());
        if same_etag(version.as_deref(), Some(&note.name)) {
            labels.insert(note.label_id);
        }
    }
    Ok(labels)
}

/// The user has seen that PM can't change the label's list: `false` when there was nothing to answer.
pub(super) fn answer_unwritable(conn: &Connection, acct: Acct, label_id: i64) -> Result<bool> {
    let mut notes = unwritable_notes(conn, acct)?.into_iter();
    let note = notes.find(|n| n.label_id == label_id && !n.answered);
    match note {
        Some(note) => put_note(
            conn,
            acct,
            LabelNote {
                answered: true,
                ..note
            },
        ),
        None => Ok(false),
    }
}

// --- the lists that are no label's ----------------------------------------------------------------------

/// A list by its path, and its folded name.
type Spares = BTreeMap<String, String>;

fn read_spares(conn: &Connection) -> Result<BTreeMap<String, Spares>> {
    Ok(db::get_setting(conn, SPARE_KEY)?
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default())
}

/// Change what is noted of the account's spare lists. Says whether anything did.
fn change_spares(conn: &Connection, acct: Acct, f: impl FnOnce(&mut Spares)) -> Result<()> {
    let mut all = read_spares(conn)?;
    let was = all.clone();
    f(all.entry(notes_key(acct)).or_default());
    all.retain(|_, lists| !lists.is_empty());
    if all == was {
        return Ok(());
    }
    if all.is_empty() {
        db::delete_setting(conn, SPARE_KEY)
    } else {
        db::set_setting(
            conn,
            SPARE_KEY,
            &serde_json::to_string(&all).unwrap_or_default(),
        )
    }
}

/// The folded names of the lists there that are no label's ([`adopt_spare`]).
pub(super) fn spare_names(conn: &Connection, acct: Acct) -> Result<HashSet<String>> {
    let spares = read_spares(conn)?
        .remove(&notes_key(acct))
        .unwrap_or_default();
    Ok(spares.into_values().collect())
}

/// Forget what is noted of an account whose links are forgotten: its spare lists, and the questions about
/// its labels. Linked again, a label would be asked about for a list it had before.
pub(crate) fn forget_account(conn: &Connection, acct: Acct) -> Result<()> {
    let mut notes = read_all_notes(conn)?;
    if notes.remove(&notes_key(acct)).is_some() {
        write_all_notes(conn, &notes)?;
    }
    change_spares(conn, acct, BTreeMap::clear)
}

/// Give a label with no list the spare one of its name, if there is one in the book `in_book` knows: the
/// label becomes it as it would have, had it been there when the list was first read. Its card is then
/// looked for at the next pass whatever the listing says, and says who is on it; should it have gone,
/// it is as if it had never been ([`never_made`]).
pub(super) fn adopt_spare(
    tx: &Connection,
    acct: Acct,
    label_id: i64,
    key: &str,
    in_book: impl Fn(&str) -> bool,
) -> Result<bool> {
    let spares = read_spares(tx)?
        .remove(&notes_key(acct))
        .unwrap_or_default();
    let mut found = spares
        .into_iter()
        .filter(|(path, name)| name == key && in_book(path));
    let Some((path, _)) = found.next() else {
        return Ok(false);
    };
    change_spares(tx, acct, |lists| {
        lists.remove(&path);
    })?;
    let version = SeenVersion {
        sent: Some(SentList::default()),
        ..SeenVersion::default()
    };
    tx.execute(
        "INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![label_id, acct.provider, acct.email, path, version.to_json()],
    )?;
    Ok(true)
}

/// PM has read this list: what it had sent of it, and never heard about, either arrived or didn't. Who
/// the list has on it (or off it) as PM sent them is agreed on, so an edit made in PM since is still an
/// edit; of the rest nothing arrived, and it is owed as before.
pub(super) fn hear(tx: &Connection, acct: Acct, list: &Group) -> Result<()> {
    let Some((_, _, label, stored)) = linked_label(tx, acct, &list.path)? else {
        return Ok(());
    };
    let Some(mut version) = SeenVersion::parse(stored.as_deref()) else {
        return Ok(());
    };
    let Some(sent) = version.sent.take() else {
        return Ok(());
    };
    let there = std::slice::from_ref(list);
    for (links, on) in [(&sent.on, true), (&sent.off, false)] {
        for &link in links {
            let ident = card_ident(tx, link)?;
            if !card_map::in_lists(ident.as_deref(), there).is_empty() == on {
                agree_on(tx, link, &label, on)?;
            }
        }
    }
    store_version(tx, acct, &list.path, &version)
}

/// The `UID` of the card a link is of, as its agreed copy has it.
pub(super) fn card_ident(conn: &Connection, link: i64) -> Result<Option<String>> {
    let text: Option<Option<String>> = conn
        .query_row(
            "SELECT snapshot FROM person_sources WHERE id = ?1",
            params![link],
            |r| r.get(0),
        )
        .optional()?;
    Ok(text
        .flatten()
        .and_then(|t| Snap::parse(&t))
        .and_then(|s| s.card.ident))
}

pub(super) fn store_version(
    tx: &Connection,
    acct: Acct,
    external: &str,
    version: &SeenVersion,
) -> Result<()> {
    tx.execute(
        "UPDATE label_sources SET etag = ?4 \
          WHERE provider = ?1 AND account = ?2 AND external_id = ?3",
        params![acct.provider, acct.email, external, version.to_json()],
    )?;
    Ok(())
}

/// A list PM sent to be made isn't there, so it never was: the label has no list on this account, and
/// is given one the next time it is owed one, by the same path if PM named this one itself (and it isn't a
/// spare one of somebody's that has gone).
pub(super) fn never_made(tx: &Connection, acct: Acct, external: &str) -> Result<()> {
    let Some((label_id, .., stored)) = linked_label(tx, acct, external)? else {
        return Ok(());
    };
    let version = SeenVersion::parse(stored.as_deref()).filter(|v| v.is_unheard());
    let Some(sent) = version.and_then(|v| v.sent) else {
        return Ok(());
    };
    tx.execute(
        "DELETE FROM label_sources WHERE provider = ?1 AND account = ?2 AND external_id = ?3",
        params![acct.provider, acct.email, external],
    )?;
    outbox::drop_label_ops(tx, acct, external, None)?;
    if sent.name.is_some() {
        outbox::note_list_not_made(tx, acct, label_id, external)?;
    }
    Ok(())
}

/// Rename a label in place, as `renamed_in` renamed its group, and move the `updated_at` of everyone who
/// carries it. Not `people::rename_label_in`: that is PM's own write, which every account hears of.
/// Another provider's list of the same label is owed the name.
fn rename_label(
    tx: &Connection,
    renamed_in: Acct,
    label_id: i64,
    name: &str,
    key: &str,
) -> Result<()> {
    let was: String = tx.query_row(
        "SELECT name FROM contact_labels WHERE id = ?1",
        params![label_id],
        |r| r.get(0),
    )?;
    tx.execute(
        "UPDATE contact_labels SET name = ?2, name_key = ?3 WHERE id = ?1",
        params![label_id, name, key],
    )?;
    outbox::queue_label_rename_elsewhere(tx, label_id, renamed_in, &was)?;
    rename_agreed(tx, None, &was, name)?;
    let mut stmt = tx.prepare("SELECT person_id FROM person_labels WHERE label_id = ?1")?;
    let carriers = stmt
        .query_map(params![label_id], |r| r.get::<_, i64>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);
    touch_people(tx, &carriers)
}

/// Carry a label's new name into the agreed copy of every contact's lists (on one account, or all).
/// That copy holds names, so an old one left there reads at the next merge as the label taken off and
/// another put on: someone taken out of the list at the provider since would be put back by PM, not
/// taken out in it.
pub(crate) fn rename_agreed(
    tx: &Connection,
    only: Option<Acct>,
    was: &str,
    name: &str,
) -> Result<()> {
    rename_all_agreed(tx, only, &[(fold_key(was), name.to_string())].into())
}

/// [`rename_agreed`] for labels renamed together: `names` is each one's new name by its old one, folded. All
/// at once, for one may have taken the name another had.
pub(crate) fn rename_all_agreed(
    tx: &Connection,
    only: Option<Acct>,
    names: &HashMap<String, String>,
) -> Result<()> {
    if names.is_empty() {
        return Ok(());
    }
    for (id, mut snap) in agreed_copies(tx, only)? {
        let is_old = |l: &String| names.get(&fold_key(l)).is_some_and(|name| name != l);
        if !snap.label_names().any(|labels| labels.iter().any(is_old)) {
            continue;
        }
        for labels in snap.label_names() {
            let mut seen = HashSet::new();
            *labels = std::mem::take(labels)
                .into_iter()
                .map(|l| names.get(&fold_key(&l)).cloned().unwrap_or(l))
                .filter(|l| seen.insert(fold_key(l)))
                .collect();
        }
        tx.execute(
            "UPDATE person_sources SET snapshot = ?2 WHERE id = ?1",
            params![id, snap.to_json()],
        )?;
    }
    Ok(())
}

/// Take labels (by folded name) out of the agreed copy of every contact's lists, on one account or
/// all: the label went from PM, or its group is another one now. An agreed name says "both sides had
/// this", so one left behind when the name comes back reads as one side having taken everyone out.
/// The links it was taken from keep no version either: their contact may still be in the group, and
/// has to be read again should that group be a label once more.
pub(crate) fn forget_agreed(
    tx: &Connection,
    only: Option<Acct>,
    keys: &HashSet<String>,
) -> Result<()> {
    for (id, mut snap) in agreed_copies(tx, only)? {
        let mut had = false;
        for labels in snap.label_names() {
            labels.retain(|l| {
                let going = keys.contains(&fold_key(l));
                had |= going;
                !going
            });
        }
        if had {
            tx.execute(
                "UPDATE person_sources SET snapshot = ?2, etag = NULL WHERE id = ?1",
                params![id, snap.to_json()],
            )?;
        }
    }
    Ok(())
}

/// Every link's agreed copy, on one account or all.
fn agreed_copies(conn: &Connection, only: Option<Acct>) -> Result<Vec<(i64, Snap)>> {
    let mut stmt = conn.prepare(
        "SELECT id, snapshot FROM person_sources WHERE snapshot IS NOT NULL \
            AND (?1 IS NULL OR (provider = ?1 AND account = ?2))",
    )?;
    let rows = stmt
        .query_map(
            params![only.map(|a| a.provider), only.map(|a| a.email)],
            |r| Ok((r.get(0)?, r.get::<_, String>(1)?)),
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, text)| Some((id, Snap::parse(&text)?)))
        .collect())
}

/// A complete listing of every group: a linked label whose group was not in it is deleted at the
/// provider (a note, never a deletion).
pub fn mark_missing_groups(
    tx: &Connection,
    acct: Acct,
    listed: &HashSet<String>,
) -> Result<GroupStats> {
    people::require_transaction(tx)?;
    let mut stats = GroupStats::default();
    let mut stmt = tx.prepare(
        "SELECT label_id, external_id, etag FROM label_sources \
          WHERE provider = ?1 AND account = ?2 AND external_id IS NOT NULL",
    )?;
    type Row = (i64, String, Option<String>);
    let linked = stmt
        .query_map(params![acct.provider, acct.email], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<std::result::Result<Vec<Row>, _>>()?;
    drop(stmt);
    // One PM has just sent to be made, and hasn't heard of, is not one somebody deleted.
    let unheard = |stored: &Option<String>| {
        SeenVersion::parse(stored.as_deref()).is_some_and(|v| v.is_unheard())
    };
    for (label_id, external, stored) in linked {
        if !listed.contains(&external) && !unheard(&stored) {
            stats.changed |= note_deleted(tx, acct, label_id)?;
        }
    }
    Ok(stats)
}
