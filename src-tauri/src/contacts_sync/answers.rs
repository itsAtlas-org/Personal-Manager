// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the user decides about Google Contacts (spec 7.3, 7.4 and 7.5), as plain store writes in the
//! caller's transaction. Nothing here sends anything: an answer or a switch only changes what the
//! outbound pass will do, and the pass does it when the account is sending.
//!
//! - **A "same field changed" question** (spec 7.4): Keep PM's (marks the link for sending; with
//!   sending off PM simply keeps its value and the mark waits), Use Google's (applies the snapshot's
//!   current Google value to PM), Keep both (a multi-value item: PM's row stays as an addition and
//!   Google's item is added). Any answer removes the question.
//! - **A contact deleted in Google** (spec 7.3): Keep in PM only (a stripped `ignored` tombstone),
//!   Move to Trash, Add back to Google (the tombstone plus a new `pending_create`).
//! - **A label deleted in Google, or renamed onto another label's name** (spec 7.5).
//! - **The "In Google Contacts" switch** (spec 7.5): `local_only`, the tick that deletes the contact
//!   too, a create that never left simply dropped, a switch back on that picks up where it was.
//!
//! Every error is fixed words. No value reaches one.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::apply;
use super::groups::{self, NOTE_COLLIDES, NOTE_DELETED};
use crate::contacts_accounts::{self, Acct};
use crate::error::{Error, Result};
use crate::ingest::iso_now;
use crate::people::card::CardDetail;
use crate::people::fold::fold_key;
use crate::people::{
    self, outbox, sources, LABELS_PER_PERSON_MAX, PROVIDER_VCARD, STATE_GONE, STATE_LINKED,
    STATE_LOCAL_ONLY, STATE_PENDING_CREATE, STATE_PENDING_DELETE,
};
use crate::people_google::map::Snap;
use crate::people_google::merge::{copy_attr, Conflict, Single, LABEL_KIND};

fn refuse(message: &str) -> Error {
    Error::Other(message.into())
}

const ALREADY_ANSWERED: &str = "That question has already been answered.";
const NOT_OFFERED: &str = "That answer isn't offered for this one.";

/// How the user answers a question about a field both sides changed.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictAnswer {
    KeepPm,
    UseGoogle,
    KeepBoth,
}

/// Which question: as stored (spec 7.4), so an answer finds its entry even after the list moved.
#[derive(Clone, Deserialize)]
pub struct ConflictRef {
    pub field: String,
    #[serde(default)]
    pub item_key: Option<String>,
    #[serde(default)]
    pub attribute: Option<String>,
}

impl std::fmt::Debug for ConflictRef {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConflictRef").finish_non_exhaustive()
    }
}

/// An account source row, as the answers read it.
struct Held {
    person_id: i64,
    provider: String,
    acct: String,
    state: String,
    snapshot: Option<String>,
    conflicts: Option<String>,
}

/// `(person_id, provider, account, state, snapshot, conflicts)` of a source row.
type HeldRow = (
    Option<i64>,
    String,
    String,
    String,
    Option<String>,
    Option<String>,
);

fn held(tx: &Connection, source_id: i64) -> Result<Held> {
    let row: Option<HeldRow> = tx
        .query_row(
            "SELECT person_id, provider, account, state, snapshot, conflicts FROM person_sources \
              WHERE id = ?1 AND provider <> ?2",
            params![source_id, PROVIDER_VCARD],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()?;
    match row {
        Some((Some(person_id), provider, acct, state, snapshot, conflicts)) => Ok(Held {
            person_id,
            provider,
            acct,
            state,
            snapshot,
            conflicts,
        }),
        // Any provider's link: the words name none.
        _ => Err(refuse("That link isn't in PM any more.")),
    }
}

fn mark_dirty(tx: &Connection, source_id: i64) -> Result<()> {
    tx.execute(
        "UPDATE person_sources SET dirty_at = ?2 WHERE id = ?1 AND state = ?3",
        params![source_id, iso_now(tx)?, STATE_LINKED],
    )?;
    Ok(())
}

/// The name, search and update stamps of a person whose rows an answer changed.
fn finish_person(tx: &Connection, person_id: i64, followed: bool) -> Result<()> {
    if followed {
        people::recompose_display_name(tx, person_id)?;
    }
    people::rekey_person(tx, person_id)?;
    people::touch_people(tx, &[person_id])
}

// --- a field both sides changed ---------------------------------------------------------------------

/// The PM row an item conflict is about: the one paired by `src_key`, else the one whose value key is
/// the item's.
fn pm_row(
    tx: &Connection,
    person_id: i64,
    kind: &str,
    key: &str,
) -> Result<Option<(i64, CardDetail)>> {
    let pm = apply::load_pm(tx, person_id)?;
    let by = |pair: bool| {
        pm.card
            .details
            .iter()
            .enumerate()
            .find(|(i, d)| {
                d.kind == kind
                    && if pair {
                        pm.src_keys.get(*i).is_some_and(|s| s == key)
                    } else {
                        crate::people::fold::value_key(&d.kind, &d.value, d.parts.as_ref()) == key
                    }
            })
            .map(|(i, d)| (pm.ids[i], d.clone()))
    };
    Ok(by(true).or_else(|| by(false)))
}

/// Google's item for a conflict: the snapshot's (what Google says now), else the one the question
/// carries.
fn google_item(snap: Option<&Snap>, entry: &Conflict, kind: &str, key: &str) -> Option<CardDetail> {
    snap.and_then(|s| {
        s.card
            .details
            .iter()
            .find(|d| {
                d.kind == kind
                    && crate::people::fold::value_key(&d.kind, &d.value, d.parts.as_ref()) == key
            })
            .cloned()
    })
    .or_else(|| serde_json::from_value(entry.google.clone()).ok())
}

fn set_src_key_to_value(tx: &Connection, row_id: i64) -> Result<()> {
    tx.execute(
        "UPDATE person_details SET src_key = value_key WHERE id = ?1",
        params![row_id],
    )?;
    Ok(())
}

/// Answer one "same field changed" question on a link. The entry is removed whatever the answer.
pub fn answer_conflict(
    tx: &Connection,
    source_id: i64,
    which: &ConflictRef,
    answer: ConflictAnswer,
) -> Result<()> {
    people::require_transaction(tx)?;
    let src = held(tx, source_id)?;
    let mut open: Vec<Conflict> = src
        .conflicts
        .as_deref()
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or_default();
    let Some(at) = open.iter().position(|c| {
        c.field == which.field && c.item_key == which.item_key && c.attribute == which.attribute
    }) else {
        return Err(refuse(ALREADY_ANSWERED));
    };
    let entry = open.remove(at);
    let snap = src.snapshot.as_deref().and_then(Snap::parse);
    match answer {
        ConflictAnswer::KeepPm => mark_dirty(tx, source_id)?,
        ConflictAnswer::UseGoogle => use_google(tx, src.person_id, &entry, snap.as_ref())?,
        ConflictAnswer::KeepBoth => {
            keep_both(tx, src.person_id, &entry, snap.as_ref())?;
            mark_dirty(tx, source_id)?;
        }
    }
    let text = (!open.is_empty()).then(|| serde_json::to_string(&open).unwrap_or_default());
    tx.execute(
        "UPDATE person_sources SET conflicts = ?2 WHERE id = ?1",
        params![source_id, text],
    )?;
    Ok(())
}

fn use_google(
    tx: &Connection,
    person_id: i64,
    entry: &Conflict,
    snap: Option<&Snap>,
) -> Result<()> {
    let followed = people::display_follows_parts(tx, person_id)?;
    let stamp = iso_now(tx)?;
    match (&entry.item_key, &entry.attribute) {
        // A single field: Google's value now.
        (None, None) => {
            let single = Single::from_word(&entry.field).ok_or_else(|| refuse(NOT_OFFERED))?;
            let value = match snap {
                Some(s) => single.get(&s.card, s.starred),
                None => entry.google.as_str().map(str::to_string),
            };
            apply::set_single(tx, person_id, single, value.as_deref())?;
        }
        // A label: present in Google, or not.
        (Some(key), None) if entry.field == LABEL_KIND => {
            if entry.google.is_null() {
                apply::remove_label(tx, person_id, key)?;
            } else {
                let name = entry
                    .google
                    .get("value")
                    .and_then(Value::as_str)
                    .unwrap_or(key);
                apply::add_label(tx, person_id, name)?;
            }
        }
        // A whole item: Google's, or gone.
        (Some(key), None) => {
            let google = google_item(snap, entry, &entry.field, key);
            let mine = pm_row(tx, person_id, &entry.field, key)?;
            match (google, mine) {
                (Some(g), Some((id, _))) => {
                    apply::edit_item(tx, person_id, id, &g, false, &stamp)?;
                    set_src_key_to_value(tx, id)?;
                }
                (Some(g), None) => {
                    apply::insert_item(tx, person_id, &g, false, &stamp)?;
                    reset_new_rows(tx, person_id)?;
                }
                (None, Some((id, _))) => {
                    tx.execute(
                        "DELETE FROM person_details WHERE id = ?1 AND person_id = ?2",
                        params![id, person_id],
                    )?;
                }
                (None, None) => {}
            }
        }
        // One attribute of an item.
        (Some(key), Some(attr)) => {
            let google = google_item(snap, entry, &entry.field, key);
            let mine = pm_row(tx, person_id, &entry.field, key)?;
            if let (Some(g), Some((id, mut to))) = (google, mine) {
                copy_attr(&mut to, &g, attr);
                apply::edit_item(tx, person_id, id, &to, false, &stamp)?;
                set_src_key_to_value(tx, id)?;
            }
        }
        (None, Some(_)) => return Err(refuse(NOT_OFFERED)),
    }
    finish_person(tx, person_id, followed)
}

/// Rows added by an answer take their own value as their pairing key.
fn reset_new_rows(tx: &Connection, person_id: i64) -> Result<()> {
    tx.execute(
        "UPDATE person_details SET src_key = value_key WHERE person_id = ?1 AND src_key IS NULL \
            AND kind NOT IN ('location')",
        params![person_id],
    )?;
    Ok(())
}

fn keep_both(tx: &Connection, person_id: i64, entry: &Conflict, snap: Option<&Snap>) -> Result<()> {
    let (Some(key), None) = (&entry.item_key, &entry.attribute) else {
        return Err(refuse(NOT_OFFERED));
    };
    if entry.field == LABEL_KIND {
        if !entry.google.is_null() {
            apply::add_label(tx, person_id, key)?;
        }
        return people::touch_people(tx, &[person_id]);
    }
    let stamp = iso_now(tx)?;
    // PM's row stays, but no longer pairs with Google's item: it is an addition to send.
    if let Some((id, _)) = pm_row(tx, person_id, &entry.field, key)? {
        tx.execute(
            "UPDATE person_details SET src_key = NULL WHERE id = ?1",
            params![id],
        )?;
    }
    if let Some(g) = google_item(snap, entry, &entry.field, key) {
        let have = pm_row_by_value(tx, person_id, &g)?;
        if !have {
            apply::insert_item(tx, person_id, &g, false, &stamp)?;
            reset_new_rows(tx, person_id)?;
        }
    }
    let followed = people::display_follows_parts(tx, person_id)?;
    finish_person(tx, person_id, followed)
}

fn pm_row_by_value(tx: &Connection, person_id: i64, d: &CardDetail) -> Result<bool> {
    let key = crate::people::fold::value_key(&d.kind, &d.value, d.parts.as_ref());
    Ok(tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_details WHERE person_id = ?1 AND kind = ?2 \
            AND value_key = ?3)",
        params![person_id, d.kind, key],
        |r| r.get(0),
    )?)
}

// --- a contact deleted in Google -----------------------------------------------------------------------

/// How the user answers "this contact was deleted in Google Contacts".
#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeletedAnswer {
    KeepInPmOnly,
    MoveToTrash,
    AddBack,
}

/// Answer a `gone` link. Keep in PM only: the link becomes a stripped `ignored` tombstone (an
/// undelete in Google never re-links), and switching it on creates a new contact. Move to Trash: the
/// person goes to Trash, the link stays `gone` and becomes the tombstone at purge. Add back to
/// Google: the tombstone plus a new waiting create, so one new contact is made.
pub fn answer_deleted(tx: &Connection, source_id: i64, answer: DeletedAnswer) -> Result<()> {
    people::require_transaction(tx)?;
    let src = held(tx, source_id)?;
    if src.state != STATE_GONE {
        return Err(refuse(ALREADY_ANSWERED));
    }
    match answer {
        DeletedAnswer::KeepInPmOnly => sources::confirm_delete(tx, source_id, &iso_now(tx)?),
        DeletedAnswer::MoveToTrash => {
            people::trash_people_in(tx, &[src.person_id], &[]).map(|_| ())
        }
        DeletedAnswer::AddBack => {
            sources::confirm_delete(tx, source_id, &iso_now(tx)?)?;
            if !outbox::add_pending_create(tx, src.person_id, Acct::new(&src.provider, &src.acct))?
            {
                return Err(refuse("Restore them from Trash before adding them back."));
            }
            Ok(())
        }
    }
}

// --- labels -----------------------------------------------------------------------------------------------

/// How the user answers "the label X was deleted in Google Contacts".
#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LabelDeletedAnswer {
    DeleteInPm,
    KeepInPmOnly,
}

fn has_note(tx: &Connection, acct: Acct, label_id: i64, kind: &str) -> Result<Option<String>> {
    Ok(groups::notes_of(tx, acct)?
        .into_iter()
        .find(|n| n.label_id == label_id && n.kind == kind)
        .map(|n| n.name))
}

/// Delete the label in PM (no Google delete: the group is already gone), or keep it in PM only (the
/// account's link keeps no id, so PM stops mapping it there).
pub fn answer_label_deleted(
    tx: &Connection,
    acct: Acct,
    label_id: i64,
    answer: LabelDeletedAnswer,
) -> Result<()> {
    people::require_transaction(tx)?;
    if has_note(tx, acct, label_id, NOTE_DELETED)?.is_none() {
        return Err(refuse(ALREADY_ANSWERED));
    }
    match answer {
        LabelDeletedAnswer::KeepInPmOnly => {
            tx.execute(
                "UPDATE label_sources SET external_id = NULL, etag = NULL \
                  WHERE label_id = ?1 AND provider = ?2 AND account = ?3",
                params![label_id, acct.provider, acct.email],
            )?;
            groups::drop_notes(tx, acct, label_id, None)?;
        }
        LabelDeletedAnswer::DeleteInPm => {
            // Another account's group for this label is alive, at this provider or another (a
            // Google group and an iPhone list can share one label): deleting the label here would
            // take it off that account's people and delete it there too, which isn't what this
            // question asked.
            let elsewhere: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM label_sources WHERE label_id = ?1 \
                    AND (provider <> ?2 OR account <> ?3) AND external_id IS NOT NULL)",
                params![label_id, acct.provider, acct.email],
                |r| r.get(0),
            )?;
            if elsewhere {
                return Err(refuse(
                    "That label is also a label in another linked account, so keep it in PM only, \
                     or delete it from your labels.",
                ));
            }
            let carriers: Vec<i64> = {
                let mut stmt =
                    tx.prepare("SELECT person_id FROM person_labels WHERE label_id = ?1")?;
                let rows = stmt
                    .query_map(params![label_id], |r| r.get(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                rows
            };
            groups::drop_notes(tx, acct, label_id, None)?;
            let key = fold_key(&label_name(tx, label_id)?);
            tx.execute(
                "DELETE FROM contact_labels WHERE id = ?1",
                params![label_id],
            )?;
            groups::forget_agreed(tx, None, &[key].into())?;
            people::touch_people(tx, &carriers)?;
        }
    }
    Ok(())
}

fn label_name(conn: &Connection, label_id: i64) -> Result<String> {
    Ok(conn.query_row(
        "SELECT name FROM contact_labels WHERE id = ?1",
        params![label_id],
        |r| r.get(0),
    )?)
}

/// How the user answers "{google name} is already a label in PM".
#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CollisionAnswer {
    KeepPmName,
    MergeThem,
}

/// Keep PM's name: the label stays as it is and the note goes; with sending on, the next pass
/// renames the Google group back to PM's name. Merge them: the linked label's people move onto the
/// label that already has that name, the now-empty linked label is deleted, and the account's link
/// moves onto the kept label (offered only when the kept label has no link on this account).
pub fn answer_label_collision(
    tx: &Connection,
    acct: Acct,
    label_id: i64,
    answer: CollisionAnswer,
) -> Result<()> {
    people::require_transaction(tx)?;
    let Some(google_name) = has_note(tx, acct, label_id, NOTE_COLLIDES)? else {
        return Err(refuse(ALREADY_ANSWERED));
    };
    match answer {
        CollisionAnswer::KeepPmName => {
            groups::drop_notes(tx, acct, label_id, None)?;
            // The group still has the name Google gave it: that is the name the rename is from.
            outbox::queue_label_rename_for(tx, label_id, Some(acct), &google_name)
        }
        CollisionAnswer::MergeThem => {
            let Some(kept) = groups::label_by_key(tx, &fold_key(&google_name))? else {
                return Err(refuse(ALREADY_ANSWERED));
            };
            if kept == label_id || groups::link_row(tx, acct, kept)?.is_some() {
                return Err(refuse(NOT_OFFERED));
            }
            let carriers: Vec<i64> = {
                let mut stmt =
                    tx.prepare("SELECT person_id FROM person_labels WHERE label_id = ?1")?;
                let rows = stmt
                    .query_map(params![label_id], |r| r.get(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                rows
            };
            for person in &carriers {
                let (held, has): (i64, bool) = tx.query_row(
                    "SELECT COUNT(*), COALESCE(SUM(label_id = ?2), 0) FROM person_labels \
                      WHERE person_id = ?1",
                    params![person, kept],
                    |r| Ok((r.get(0)?, r.get::<_, i64>(1)? > 0)),
                )?;
                if !has {
                    if held >= LABELS_PER_PERSON_MAX as i64 {
                        return Err(refuse("Someone has too many labels to merge these."));
                    }
                    tx.execute(
                        "INSERT INTO person_labels(person_id, label_id) VALUES (?1, ?2)",
                        params![person, kept],
                    )?;
                }
            }
            // Every account's link of the merged label moves to the kept one, or goes if the kept
            // one already has a link there. What was agreed under the merged name follows its link:
            // left as it was, someone taken out of the group at Google since would be put back.
            let (merged_name, kept_name) = (label_name(tx, label_id)?, label_name(tx, kept)?);
            let links: Vec<(String, String)> = {
                let mut stmt =
                    tx.prepare("SELECT provider, account FROM label_sources WHERE label_id = ?1")?;
                let rows = stmt
                    .query_map(params![label_id], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                rows
            };
            for (link_provider, link_acct) in links {
                let linked = Acct::new(&link_provider, &link_acct);
                if groups::link_row(tx, linked, kept)?.is_some() {
                    tx.execute(
                        "DELETE FROM label_sources WHERE label_id = ?1 AND provider = ?2 AND account = ?3",
                        params![label_id, link_provider, link_acct],
                    )?;
                    groups::forget_agreed(tx, Some(linked), &[fold_key(&merged_name)].into())?;
                } else {
                    groups::rename_agreed(tx, Some(linked), &merged_name, &kept_name)?;
                    tx.execute(
                        "UPDATE label_sources SET label_id = ?4 \
                          WHERE label_id = ?1 AND provider = ?2 AND account = ?3",
                        params![label_id, link_provider, link_acct, kept],
                    )?;
                }
            }
            groups::drop_notes(tx, acct, label_id, None)?;
            tx.execute(
                "DELETE FROM contact_labels WHERE id = ?1",
                params![label_id],
            )?;
            // The kept label now has Google's group, and everyone who carries it is owed a place in
            // it: those who carried it before the merge were never members. Over-marking is safe.
            let everyone: Vec<i64> = {
                let mut stmt =
                    tx.prepare("SELECT person_id FROM person_labels WHERE label_id = ?1")?;
                let rows = stmt
                    .query_map(params![kept], |r| r.get(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                rows
            };
            outbox::mark_dirty(tx, &everyone)?;
            people::touch_people(tx, &carriers)
        }
    }
}

/// An account a label is a group in, and whether PM is sending for it (so a delete there goes out
/// now, or waits and "comes back as a label on the next sync unless you turn sending on").
#[derive(Clone, Serialize)]
pub struct LabelAccount {
    pub provider: String,
    #[serde(rename = "account")]
    pub acct: String,
    pub sending: bool,
}

/// The accounts a label is linked in. `sending_of` says whether an account is sending now.
pub fn label_accounts(
    conn: &Connection,
    label_id: i64,
    sending_of: impl Fn(Acct<'_>) -> bool,
) -> Result<Vec<LabelAccount>> {
    let mut stmt = conn.prepare(
        "SELECT provider, account FROM label_sources WHERE label_id = ?1 \
            AND external_id IS NOT NULL ORDER BY provider, account",
    )?;
    let accts = stmt
        .query_map(params![label_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut out = Vec::new();
    for (provider, acct) in accts {
        // An account whose lists are left alone is not touched by what PM does to the label.
        if !contacts_accounts::sends_lists_for(conn, Acct::new(&provider, &acct))? {
            continue;
        }
        out.push(LabelAccount {
            sending: sending_of(Acct::new(&provider, &acct)),
            provider,
            acct,
        });
    }
    Ok(out)
}

// --- the switch and the waiting creates ---------------------------------------------------------------

struct Link {
    id: i64,
    state: String,
    external: bool,
    dirty: bool,
}

fn links_on(tx: &Connection, person_id: i64, acct: Acct) -> Result<Vec<Link>> {
    let mut stmt = tx.prepare(
        "SELECT id, state, external_id IS NOT NULL, dirty_at IS NOT NULL FROM person_sources \
          WHERE person_id = ?1 AND provider = ?2 AND account = ?3 ORDER BY id",
    )?;
    let rows = stmt
        .query_map(params![person_id, acct.provider, acct.email], |r| {
            Ok(Link {
                id: r.get(0)?,
                state: r.get(1)?,
                external: r.get(2)?,
                dirty: r.get(3)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Switch "In Google Contacts" for one person on one account (spec 7.5).
///
/// Off: a `linked` source becomes `local_only` (PM stops sending and receiving for the person;
/// Google's copy is left alone), or `pending_delete` with the tick; a `pending_create` that never
/// went is deleted, and one that did becomes `local_only` with no id (a contact that later shows up
/// with its `pm.uid` only has its id filled in).
///
/// On: a `local_only` source with an id goes back to `linked` marked for sending (so what changed
/// meanwhile is merged and sent); one with no id becomes a new waiting create; a `pending_delete`
/// goes back to `linked` and nothing is deleted; a person with none of those, and not in Trash, gets
/// a new waiting create beside any tombstone.
pub fn switch_person(
    tx: &Connection,
    person_id: i64,
    acct: Acct,
    on: bool,
    delete_in_google: bool,
) -> Result<()> {
    people::require_transaction(tx)?;
    let trashed: Option<bool> = tx
        .query_row(
            "SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1",
            params![person_id],
            |r| r.get(0),
        )
        .optional()?;
    let Some(trashed) = trashed else {
        return Err(refuse("That person isn't in PM any more."));
    };
    let links = links_on(tx, person_id, acct)?;
    let stamp = iso_now(tx)?;
    if !on {
        let Some(link) = links
            .iter()
            .find(|l| l.state == STATE_LINKED || l.state == STATE_PENDING_CREATE)
        else {
            return Err(refuse("There's nothing to switch off."));
        };
        if link.state == STATE_PENDING_CREATE {
            if link.dirty {
                // Nothing exists in Google: the waiting create is simply dropped.
                tx.execute("DELETE FROM person_sources WHERE id = ?1", params![link.id])?;
            } else {
                tx.execute(
                    "UPDATE person_sources SET state = ?2, dirty_at = NULL WHERE id = ?1",
                    params![link.id, STATE_LOCAL_ONLY],
                )?;
            }
        } else if delete_in_google && link.external {
            tx.execute(
                "UPDATE person_sources SET state = ?2, dirty_at = NULL WHERE id = ?1",
                params![link.id, STATE_PENDING_DELETE],
            )?;
        } else {
            tx.execute(
                "UPDATE person_sources SET state = ?2, dirty_at = NULL WHERE id = ?1",
                params![link.id, STATE_LOCAL_ONLY],
            )?;
        }
        return Ok(());
    }
    if trashed {
        return Err(refuse("Restore them from Trash before switching this on."));
    }
    if let Some(link) = links.iter().find(|l| l.state == STATE_LOCAL_ONLY) {
        if link.external {
            tx.execute(
                "UPDATE person_sources SET state = ?2, dirty_at = ?3 WHERE id = ?1",
                params![link.id, STATE_LINKED, stamp],
            )?;
        } else {
            tx.execute(
                "UPDATE person_sources SET state = ?2, dirty_at = ?3, synced_at = NULL WHERE id = ?1",
                params![link.id, STATE_PENDING_CREATE, stamp],
            )?;
        }
        return Ok(());
    }
    if let Some(link) = links.iter().find(|l| l.state == STATE_PENDING_DELETE) {
        tx.execute(
            "UPDATE person_sources SET state = ?2, dirty_at = ?3 WHERE id = ?1",
            params![link.id, STATE_LINKED, stamp],
        )?;
        return Ok(());
    }
    if links.iter().any(|l| {
        l.state == STATE_LINKED || l.state == STATE_PENDING_CREATE || l.state == STATE_GONE
    }) {
        return Ok(());
    }
    if outbox::add_pending_create(tx, person_id, acct)? {
        Ok(())
    } else {
        Err(refuse("PM couldn't add that person to Google Contacts."))
    }
}

/// Give people a waiting create on `acct` ("Also add to Google Contacts"). Returns how many were
/// added: a person already on the account, or in Trash, is left out.
pub fn add_people(tx: &Connection, ids: &[i64], acct: Acct) -> Result<usize> {
    people::require_transaction(tx)?;
    let mut added = 0;
    for &id in ids {
        if outbox::add_pending_create(tx, id, acct)? {
            added += 1;
        }
    }
    Ok(added)
}

/// A create PM sent was never found: Retry sends it again, once, as a new request (the record offers
/// it only after a complete listing that didn't have it).
pub fn retry_create(tx: &Connection, source_id: i64) -> Result<()> {
    people::require_transaction(tx)?;
    if !sources::retry_ready(tx, source_id)? {
        return Err(refuse("Retry isn't offered for that one."));
    }
    tx.execute(
        "UPDATE person_sources SET synced_at = NULL, dirty_at = ?2 WHERE id = ?1 AND state = ?3",
        params![source_id, iso_now(tx)?, STATE_PENDING_CREATE],
    )?;
    Ok(())
}
