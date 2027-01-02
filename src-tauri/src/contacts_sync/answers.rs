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
//! - **A contact that changed at its provider after the user deleted it in PM** ([`people::deletes`]),
//!   Google's or iCloud's: Delete it anyway, or Keep it there. The same for an iCloud list whose label
//!   the user deleted.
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
use crate::people::fold::{fold_key, value_key};
use crate::people::{
    self, deletes, outbox, pairs, sources, unreadable, LABELS_PER_PERSON_MAX, PROVIDER_ICLOUD,
    PROVIDER_MICROSOFT, PROVIDER_VCARD, STATE_GONE, STATE_LINKED, STATE_LOCAL_ONLY,
    STATE_PENDING_CREATE, STATE_PENDING_DELETE,
};
use crate::people_google::map::Snap;
use crate::people_google::merge::{copy_attr, date_google_lacks, Conflict, Single, LABEL_KIND};

fn refuse(message: &str) -> Error {
    Error::Other(message.into())
}

const ALREADY_ANSWERED: &str = "That question has already been answered.";
/// Any provider's link: the words name none.
const NO_LINK: &str = "That link isn't in PM any more.";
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
    let held = held_any(tx, source_id)?;
    if held.provider == PROVIDER_VCARD {
        return Err(refuse(NO_LINK));
    }
    Ok(held)
}

/// [`held`], or a contact file's card ([`super::from_file`]), which can have a question too.
fn held_any(tx: &Connection, source_id: i64) -> Result<Held> {
    let row: Option<HeldRow> = tx
        .query_row(
            "SELECT person_id, provider, account, state, snapshot, conflicts FROM person_sources \
              WHERE id = ?1",
            params![source_id],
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
        _ => Err(refuse(NO_LINK)),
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
fn finish_person(tx: &Connection, about: Asked, followed: bool) -> Result<()> {
    let person_id = about.person;
    if followed {
        let was = people::get_person_core(tx, person_id)?.display_name;
        people::recompose_display_name(tx, person_id)?;
        people::note_former_name(tx, person_id, &was, Some(about.link))?;
    }
    people::rekey_person(tx, person_id)?;
    people::touch_people(tx, &[person_id])
}

// --- a field both sides changed ---------------------------------------------------------------------

/// The person a question is about, and the link it is on.
#[derive(Clone, Copy)]
struct Asked {
    person: i64,
    link: i64,
}

/// The PM row an item conflict is about: the one this link has paired with it ([`pairs`]), else the one
/// whose value key is the item's.
fn pm_row(
    tx: &Connection,
    about: Asked,
    kind: &str,
    key: &str,
) -> Result<Option<(i64, CardDetail)>> {
    let pm = apply::load_pm(tx, about.person, Some(about.link))?;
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
                        value_key(&d.kind, &d.value, d.parts.as_ref()) == key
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
            .find(|d| d.kind == kind && value_key(&d.kind, &d.value, d.parts.as_ref()) == key)
            .cloned()
    })
    .or_else(|| serde_json::from_value(entry.google.clone()).ok())
}

/// Pair a PM row with the provider's item `theirs`, by the key the merge finds that item by. (Not by
/// the row's stored `value_key`, which only catches up with its value in [`finish_person`].)
fn pair_with(tx: &Connection, about: Asked, row_id: i64, theirs: &CardDetail) -> Result<()> {
    let key = value_key(&theirs.kind, &theirs.value, theirs.parts.as_ref());
    pairs::set(tx, about.person, row_id, about.link, Some(&key))
}

/// Answer one "same field changed" question on a link. The entry is removed whatever the answer.
pub fn answer_conflict(
    tx: &Connection,
    source_id: i64,
    which: &ConflictRef,
    answer: ConflictAnswer,
) -> Result<()> {
    people::require_transaction(tx)?;
    if which.field == unreadable::FIELD {
        // Nothing to choose: PM's stays in PM until the contact can be read again.
        return match answer {
            ConflictAnswer::KeepPm => unreadable::seen(tx, source_id),
            _ => Err(refuse(NOT_OFFERED)),
        };
    }
    let src = held_any(tx, source_id)?;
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
    let file = src.provider == PROVIDER_VCARD;
    let snap = src.snapshot.as_deref().and_then(|text| {
        if !file {
            return Snap::parse(text);
        }
        // A file's card is kept as it is, and says nothing of the star.
        let card = serde_json::from_str(text).ok()?;
        Some(Snap {
            card,
            ..Snap::default()
        })
    });
    let about = Asked {
        person: src.person_id,
        link: source_id,
    };
    match answer {
        ConflictAnswer::KeepPm => {
            // Where it couldn't be written at all, keeping PM's is an answer for good: it stays in PM.
            if entry.unwritable {
                outbox::keep_in_pm(tx, source_id, &entry)?;
            }
            keep_pm(tx, about, &entry, snap.as_ref())?;
            if !file {
                mark_dirty(tx, source_id)?;
            }
        }
        ConflictAnswer::UseGoogle => use_google(tx, about, &entry, snap.as_ref())?,
        ConflictAnswer::KeepBoth => {
            keep_both(tx, about, &entry, snap.as_ref())?;
            if !file {
                mark_dirty(tx, source_id)?;
            }
        }
    }
    if answer != ConflictAnswer::KeepPm {
        // PM has this contact's value now: news to the person's other links, whose own questions about the
        // field (if they have one) stay open.
        let from = Acct::new(&src.provider, &src.acct);
        outbox::mark_elsewhere(tx, src.person_id, from, Some(source_id))?;
    }
    let text = (!open.is_empty()).then(|| serde_json::to_string(&open).unwrap_or_default());
    tx.execute(
        "UPDATE person_sources SET conflicts = ?2 WHERE id = ?1",
        params![source_id, text],
    )?;
    Ok(())
}

/// PM's item stands, in place of the provider's: from now on it pairs with that one, so what is sent is
/// one item edited. Left paired with the item both had before, it would go as a removal and an
/// addition, which drops what PM doesn't model of the provider's item, and which a further change there
/// would turn into two items without a question.
fn keep_pm(tx: &Connection, about: Asked, entry: &Conflict, snap: Option<&Snap>) -> Result<()> {
    let (Some(key), None) = (&entry.item_key, &entry.attribute) else {
        return Ok(());
    };
    if entry.field == LABEL_KIND {
        return Ok(());
    }
    let theirs = google_item(snap, entry, &entry.field, key);
    let mine = pm_row(tx, about, &entry.field, key)?;
    match (theirs, mine) {
        (Some(theirs), Some((id, _))) => pair_with(tx, about, id, &theirs),
        _ => Ok(()),
    }
}

fn use_google(tx: &Connection, about: Asked, entry: &Conflict, snap: Option<&Snap>) -> Result<()> {
    let person_id = about.person;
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
            let mine = pm_row(tx, about, &entry.field, key)?;
            match (google, mine) {
                (Some(g), Some((id, mine))) => {
                    let to = with_own_dates(tx, about, &mine, &g)?;
                    apply::edit_item(tx, person_id, id, &to, false, &stamp)?;
                    pair_with(tx, about, id, &g)?;
                }
                (Some(g), None) => take_item(tx, about, &g, &stamp)?,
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
            let mine = pm_row(tx, about, &entry.field, key)?;
            if let (Some(g), Some((id, mut to))) = (google, mine) {
                copy_attr(&mut to, &g, attr);
                apply::edit_item(tx, person_id, id, &to, false, &stamp)?;
                pair_with(tx, about, id, &g)?;
            }
        }
        (None, Some(_)) => return Err(refuse(NOT_OFFERED)),
    }
    finish_person(tx, about, followed)
}

/// The provider's item with the dates of PM's own row that the provider has no place for: it lacks them
/// whatever the user answers, so taking its item is no word on them.
fn with_own_dates(
    tx: &Connection,
    about: Asked,
    mine: &CardDetail,
    theirs: &CardDetail,
) -> Result<CardDetail> {
    let provider: String = tx.query_row(
        "SELECT provider FROM person_sources WHERE id = ?1",
        params![about.link],
        |r| r.get(0),
    )?;
    // iCloud and Outlook have no dates for a job at all, and a file may have left them out.
    let dateless = [PROVIDER_ICLOUD, PROVIDER_MICROSOFT, PROVIDER_VCARD].contains(&&*provider);
    let own = |attr: &str| dateless || date_google_lacks(mine, attr);
    let mut to = theirs.clone();
    // Nor have they a word for a job that has ended: each reads as a current one.
    if dateless {
        to.is_current = mine.is_current;
    }
    if to.from_date.is_none() && own("from") {
        to.from_date.clone_from(&mine.from_date);
    }
    if to.to_date.is_none() && own("to") {
        to.to_date.clone_from(&mine.to_date);
    }
    Ok(to)
}

/// PM gains the provider's item, as the item it is there.
fn take_item(tx: &Connection, about: Asked, theirs: &CardDetail, stamp: &str) -> Result<()> {
    let row = apply::insert_item(tx, about.person, theirs, false, stamp)?;
    pair_with(tx, about, row, theirs)
}

fn keep_both(tx: &Connection, about: Asked, entry: &Conflict, snap: Option<&Snap>) -> Result<()> {
    let person_id = about.person;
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
    if let Some((id, _)) = pm_row(tx, about, &entry.field, key)? {
        pairs::set(tx, person_id, id, about.link, None)?;
    }
    if let Some(g) = google_item(snap, entry, &entry.field, key) {
        if !pm_row_by_value(tx, person_id, &g)? {
            take_item(tx, about, &g, &stamp)?;
        }
    }
    let followed = people::display_follows_parts(tx, person_id)?;
    finish_person(tx, about, followed)
}

fn pm_row_by_value(tx: &Connection, person_id: i64, d: &CardDetail) -> Result<bool> {
    let key = value_key(&d.kind, &d.value, d.parts.as_ref());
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

// --- a contact that changed before PM deleted it --------------------------------------------------------

/// How the user answers "this contact changed after you deleted them in PM", at any provider.
#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangedDeleteAnswer {
    DeleteAnyway,
    KeepThere,
}

/// Delete it anyway (the next pass reads it once more first, and asks again if it has changed again), or
/// keep it at the provider and stop syncing it. The person stays where they are in PM either way.
pub fn answer_changed_delete(
    tx: &Connection,
    source_id: i64,
    answer: ChangedDeleteAnswer,
) -> Result<()> {
    deletes::answer(tx, source_id, answer == ChangedDeleteAnswer::DeleteAnyway)
}

/// The same for an iCloud list that changed after its label was deleted in PM: delete it anyway (read once
/// more first, and asked about again if it has changed again), or keep it, when it comes back as a
/// label at the next pass, as it is there.
pub fn answer_changed_list_delete(
    tx: &Connection,
    acct: Acct,
    list: &str,
    answer: ChangedDeleteAnswer,
) -> Result<()> {
    outbox::answer_list_delete(tx, acct, list, answer == ChangedDeleteAnswer::DeleteAnyway)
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
            // The labels below it stay, and go up to where it was, as when it is deleted in PM.
            let orphans = people::labels::orphans_of(tx, label_id)?;
            tx.execute(
                "DELETE FROM contact_labels WHERE id = ?1",
                params![label_id],
            )?;
            groups::forget_agreed(tx, None, &[key].into())?;
            people::touch_people(tx, &carriers)?;
            orphans.settle(tx)?;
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

/// The accounts where "Merge them" also deletes a list: those with one for each of the two labels, where
/// [`answer_label_collision`] queues the delete of the one that goes.
pub fn lists_a_merge_deletes(conn: &Connection, label_id: i64, kept: i64) -> Result<Vec<ListAt>> {
    let mut stmt = conn.prepare(
        "SELECT g.provider, g.account FROM label_sources g JOIN label_sources k \
             ON k.label_id = ?2 AND k.provider = g.provider AND k.account = g.account \
          WHERE g.label_id = ?1 ORDER BY g.provider, g.account",
    )?;
    let both = stmt
        .query_map(params![label_id, kept], |r| {
            Ok(ListAt {
                provider: r.get(0)?,
                acct: r.get(1)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut out = Vec::new();
    for at in both {
        let acct = Acct::new(&at.provider, &at.acct);
        let one_each = groups::live_group(conn, acct, label_id)?.is_some()
            && groups::live_group(conn, acct, kept)?.is_some();
        // An account whose lists are left alone is owed no delete.
        if one_each && contacts_accounts::sends_lists_for(conn, acct)? {
            out.push(at);
        }
    }
    Ok(out)
}

/// An account a list is in.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct ListAt {
    pub provider: String,
    #[serde(rename = "account")]
    pub acct: String,
}

/// Keep PM's name: the label stays as it is and the note goes; with sending on, the next pass
/// renames the Google group back to PM's name. Merge them: the linked label's people move onto the
/// label that already has that name, the now-empty linked label is deleted, and the account's link
/// moves onto the kept label (offered only when the kept label has no link on this account). Every other
/// account's list of the linked label becomes the kept one's too, and is renamed; where the kept label has
/// a list already, the other is deleted. The labels below the linked one go under the kept one.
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
            outbox::queue_label_rename_for(tx, label_id, acct, &google_name)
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
            // Every account's list of the merged label is the kept one's now, or goes where the kept one
            // has a list already. What was agreed under the merged name follows its list: left as it was,
            // someone taken out of the group at Google since would be put back.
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
                let list = groups::live_group(tx, linked, label_id)?;
                let has_own = groups::live_group(tx, linked, kept)?.is_some();
                // Another name the account has given the list, which the user hasn't answered for.
                let called = has_note(tx, linked, label_id, NOTE_COLLIDES)?;
                groups::drop_notes(tx, linked, label_id, None)?;
                let one_each = has_own && list.is_some();
                let Some(list) = list.filter(|_| !has_own) else {
                    // It has a list for each of the two: the merged one's goes, like that of any label
                    // deleted in PM, or it would come back as the label. Or it has none for the merged
                    // one, and only "keep it in PM only" is left to carry over, where the kept one has
                    // no answer of its own.
                    if one_each {
                        outbox::queue_label_delete_for(tx, label_id, linked)?;
                    }
                    tx.execute(
                        "UPDATE OR IGNORE label_sources SET label_id = ?4 WHERE label_id = ?1 \
                            AND provider = ?2 AND account = ?3 AND external_id IS NULL",
                        params![label_id, link_provider, link_acct, kept],
                    )?;
                    tx.execute(
                        "DELETE FROM label_sources WHERE label_id = ?1 AND provider = ?2 AND account = ?3",
                        params![label_id, link_provider, link_acct],
                    )?;
                    groups::forget_agreed(tx, Some(linked), &[fold_key(&merged_name)].into())?;
                    continue;
                };
                // The kept label may be in PM only there, or its list deleted: this one takes its place, and
                // nothing agreed of the one before is agreed of it.
                groups::forget_agreed(tx, Some(linked), &[fold_key(&kept_name)].into())?;
                groups::drop_notes(tx, linked, kept, None)?;
                tx.execute(
                    "DELETE FROM label_sources WHERE label_id = ?1 AND provider = ?2 AND account = ?3",
                    params![kept, link_provider, link_acct],
                )?;
                groups::rename_agreed(tx, Some(linked), &merged_name, &kept_name)?;
                tx.execute(
                    "UPDATE label_sources SET label_id = ?4 \
                      WHERE label_id = ?1 AND provider = ?2 AND account = ?3",
                    params![label_id, link_provider, link_acct, kept],
                )?;
                match called {
                    // The account that asked, and any other that gave it the same name.
                    Some(name) if fold_key(&name) == fold_key(&kept_name) => {
                        outbox::drop_label_ops(tx, linked, &list, Some(outbox::OP_RENAME))?;
                    }
                    // A third label's name is still a question, about the kept label now.
                    Some(name) => {
                        let note = groups::LabelNote {
                            label_id: kept,
                            kind: NOTE_COLLIDES.into(),
                            name,
                            ..Default::default()
                        };
                        groups::put_note(tx, linked, note)?;
                    }
                    // It still has the merged name. The merge is the user's own, so every account hears of
                    // it, another of the same provider too.
                    None => outbox::queue_merged_rename(tx, kept, linked, &list, &merged_name)?,
                }
            }
            // The labels below the merged one are the kept one's now, and take its name in their own.
            let orphans = people::labels::orphans_merged(tx, label_id, kept)?;
            tx.execute(
                "DELETE FROM contact_labels WHERE id = ?1",
                params![label_id],
            )?;
            orphans.settle(tx)?;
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

/// The user has read that PM can't change a label's iCloud list. What they do to the label stays in PM, and
/// they aren't told again, whatever becomes of the list; should it be one PM can change some day, PM does.
pub fn answer_unwritable_list(tx: &Connection, acct: Acct, label_id: i64) -> Result<()> {
    people::require_transaction(tx)?;
    if groups::answer_unwritable(tx, acct, label_id)? {
        Ok(())
    } else {
        Err(refuse(ALREADY_ANSWERED))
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
/// meanwhile is merged and sent); one with no id is awaited again ([`back_on`]); a `pending_delete`
/// goes back to `linked` and nothing is deleted; a person with none of those, and not in Trash, gets
/// a new waiting create beside any tombstone.
///
/// Two people merged into one can have two contacts on one account, each with a row and a switch of its
/// own: `source_id` is the link whose switch was used, and the only one that changes. It must be this
/// person's, on this account. `None` is the switch of an account they have no link on.
pub fn switch_link(
    tx: &Connection,
    person_id: i64,
    acct: Acct,
    source_id: Option<i64>,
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
    let mut links = links_on(tx, person_id, acct)?;
    if let Some(id) = source_id {
        links.retain(|l| l.id == id);
        if links.is_empty() {
            return Err(refuse("That contact isn't linked to them any more."));
        }
    }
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
        return back_on(tx, link.id);
    }
    if let Some(link) = links.iter().find(|l| l.state == STATE_PENDING_DELETE) {
        return deletes::call_off(tx, link.id);
    }
    if links.iter().any(|l| {
        l.state == STATE_LINKED || l.state == STATE_PENDING_CREATE || l.state == STATE_GONE
    }) {
        return Ok(());
    }
    if outbox::add_pending_create(tx, person_id, acct)? {
        Ok(())
    } else {
        Err(refuse("PM couldn't add that person to that account."))
    }
}

/// [`switch_link`] for someone with one link on the account at most. The app always says which row was
/// used, so only the tests call this.
#[cfg(test)]
pub fn switch_person(
    tx: &Connection,
    person_id: i64,
    acct: Acct,
    on: bool,
    delete_in_google: bool,
) -> Result<()> {
    switch_link(tx, person_id, acct, None, on, delete_in_google)
}

/// Switch a `local_only` link back on, with the contact it has. One with no id is a create that went out
/// before the user switched them off, and that nobody has heard about: it is what it was then, sent and
/// awaited, with what PM noted of it. A new create in its place would be a second contact, or would have
/// PM's edits since taken for what it had sent. Only where PM has looked and it isn't there is it sent
/// again ([`retry_create`]).
fn back_on(tx: &Connection, source_id: i64) -> Result<()> {
    let made: bool = tx.query_row(
        "SELECT external_id IS NOT NULL FROM person_sources WHERE id = ?1",
        params![source_id],
        |r| r.get(0),
    )?;
    if made {
        return sources::live_again(tx, source_id);
    }
    tx.execute(
        "UPDATE person_sources SET state = ?2, dirty_at = CASE WHEN synced_at IS NULL THEN ?3 END \
          WHERE id = ?1",
        params![source_id, STATE_PENDING_CREATE, iso_now(tx)?],
    )?;
    if sources::retry_ready(tx, source_id)? {
        retry_create(tx, source_id)?;
    }
    Ok(())
}

/// Give people a waiting create on `acct` ("Also add to Google Contacts"), and switch back on those who
/// were switched off or kept there: they have a contact, and need no second one. Returns how many were
/// added: a person already on the account, or in Trash, is left out.
pub fn add_people(tx: &Connection, ids: &[i64], acct: Acct) -> Result<usize> {
    people::require_transaction(tx)?;
    let mut added = 0;
    for &id in ids {
        let links = links_on(tx, id, acct)?;
        let live = |l: &Link| l.state == STATE_LINKED || l.state == STATE_PENDING_CREATE;
        let off = links.iter().find(|l| l.state == STATE_LOCAL_ONLY);
        let new = match off.filter(|_| !links.iter().any(live)) {
            Some(link) if people::get_person_core(tx, id)?.trashed_at.is_none() => {
                back_on(tx, link.id)?;
                true
            }
            _ => outbox::add_pending_create(tx, id, acct)?,
        };
        added += usize::from(new);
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
    let src = held(tx, source_id)?;
    // Merged since with someone who has a contact there: sent again, it would be their second.
    if outbox::drop_covered_create(
        tx,
        source_id,
        src.person_id,
        Acct::new(&src.provider, &src.acct),
    )? {
        return Ok(());
    }
    tx.execute(
        "UPDATE person_sources SET synced_at = NULL, dirty_at = ?2 WHERE id = ?1 AND state = ?3",
        params![source_id, iso_now(tx)?, STATE_PENDING_CREATE],
    )?;
    Ok(())
}
