// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The store half of an account's Sync switch (On / Paused) and its Lists choice (Keep in sync,
//! Copy once, Leave alone), and what a pass has to do about them afterwards.
//!
//! A pause owes nothing when it ends: every pass reads the lists before it sends a contact
//! ([`super::pass`]), so one that begins after a long pause merges against the lists as they are now.
//!
//! Lists that are kept in sync again owe two things, and both are written with the choice, so a
//! restart loses neither:
//!
//! - **Everything is read again.** A contact whose memberships changed meanwhile may not appear in
//!   any later change list, so the feed's tokens and the links' versions are dropped and the next
//!   pass lists the whole address book. Nobody comes in twice: everyone is matched by the provider's
//!   id. (Whatever else makes an account read its lists again is safe too, because a contact read
//!   while they were left alone keeps no version: `apply::version_to_keep`.)
//! - **What PM changed meanwhile is marked for sending.** A send made while lists were left alone
//!   carried no labels and cleared the mark, so the people whose labels differ from what was last
//!   agreed are marked again, by whatever writes the choice
//!   ([`contacts_accounts::set_lists_for`]).

use std::collections::{BTreeSet, HashMap, HashSet};

use rusqlite::{params, Connection};

use super::outbound::{self, Waiting};
use super::{cursor, groups, pass_icloud, pass_microsoft};
use crate::calendar_editing::Choice;
use crate::contacts_accounts::{self, Acct, ListsChoice, ListsMode, SyncMode, SERVICE as CONTACTS};
use crate::dav::href;
use crate::error::{Error, Result};
use crate::ingest::iso_now;
use crate::people::fold::fold_key;
use crate::people::{
    self, outbox, PROVIDER_GOOGLE, PROVIDER_ICLOUD, PROVIDER_MICROSOFT, STATE_LINKED,
    STATE_PENDING_CREATE,
};
use crate::people_google::map::Snap;
use crate::people_google::merge::{Conflict, LABEL_KIND};
use crate::people_icloud::lists;

/// Whether a pass that began with the Lists choice `began` may still write what it has read, or send:
/// the account is still linked, not paused since, and its choice unchanged. Asked under the same
/// guard as each write, so a pause or a change made while the pass runs stops it there.
pub fn still_wanted(conn: &Connection, acct: Acct, began: &ListsChoice) -> Result<bool> {
    Ok(contacts_accounts::is_linked_for(conn, acct)?
        && contacts_accounts::paused_since_for(conn, acct)?.is_none()
        && contacts_accounts::lists_for(conn, acct)? == *began)
}

/// Note that the one copy of an account's lists has finished: called by a pass that read them and
/// completed a full listing. A Copy once contacts account keeps no date: it copies its lists with its
/// contacts every time.
pub fn note_lists_copied(conn: &Connection, acct: Acct, began: &ListsChoice) -> Result<()> {
    if !began.copy_owed()
        || !still_wanted(conn, acct, began)?
        || contacts_accounts::sync_mode_for(conn, acct)? != Some(SyncMode::Live)
    {
        return Ok(());
    }
    let zone = crate::commands::resolve_zone(conn);
    let copied = crate::clock::today_sql_in(zone);
    contacts_accounts::set_lists_for(
        conn,
        acct,
        Some(ListsChoice {
            mode: ListsMode::Once,
            copied: Some(copied),
        }),
    )
}

/// The user was asked about changes that waited and said "Not now": the sending switch goes to
/// Paused. An account that never had sending on gains no choice from it.
fn hold_sending_of(tx: &Connection, acct: Acct) -> Result<()> {
    if contacts_accounts::writing_choice_for(tx, acct)?.is_some() {
        contacts_accounts::set_writing_choice_for(tx, acct, Some(Choice::Paused))?;
    }
    Ok(())
}

/// Turn a Keep in sync account's Sync to Paused (`paused`) or On. Pausing writes the pause and
/// changes nothing else. On removes it; `hold_sending` then leaves the sending switch at Paused (the
/// user was asked about changes that waited and said "Not now"). Says whether the account should be
/// read at once.
pub fn set_paused(tx: &Connection, acct: Acct, paused: bool, hold_sending: bool) -> Result<bool> {
    people::require_transaction(tx)?;
    let was = contacts_accounts::paused_since_for(tx, acct)?;
    if paused {
        if !contacts_accounts::is_linked_for(tx, acct)?
            || contacts_accounts::sync_mode_for(tx, acct)? != Some(SyncMode::Live)
        {
            return Err(Error::Other(
                "Only an account that is kept in sync can be paused.".into(),
            ));
        }
        // Pausing twice keeps the day it was first paused.
        if was.is_none() {
            contacts_accounts::set_paused_for(tx, acct, Some(iso_now(tx)?))?;
        }
        return Ok(false);
    }
    if was.is_none() {
        return Ok(false);
    }
    contacts_accounts::set_paused_for(tx, acct, None)?;
    if hold_sending {
        hold_sending_of(tx, acct)?;
    }
    Ok(true)
}

/// Change what an account does with its lists. A Copy once contacts account takes Keep (copy the
/// lists with the contacts) or Off, applied by its next copy. `hold_sending` leaves the sending
/// switch at Paused: Keep would send what [`waiting_if_kept`] counted, and the user said "Not now".
/// Says whether the account should be read at once.
pub fn set_lists(tx: &Connection, acct: Acct, mode: ListsMode, hold_sending: bool) -> Result<bool> {
    people::require_transaction(tx)?;
    let contacts = contacts_accounts::sync_mode_for(tx, acct)?;
    let live = match contacts {
        Some(SyncMode::Live) => true,
        Some(SyncMode::Once) if mode != ListsMode::Once => false,
        Some(SyncMode::Once) => return Err(Error::Other(
            "An account that is copied once brings its lists with the contacts, or leaves them."
                .into(),
        )),
        None => {
            return Err(Error::Other(
                "That account isn't synced, so there are no lists to choose for.".into(),
            ))
        }
    };
    let was = contacts_accounts::lists_for(tx, acct)?.mode;
    if mode == was && mode != ListsMode::Once {
        return Ok(false);
    }
    let choice = (mode != ListsMode::Keep).then_some(ListsChoice { mode, copied: None });
    contacts_accounts::set_lists_for(tx, acct, choice)?;
    if hold_sending && mode == ListsMode::Keep {
        hold_sending_of(tx, acct)?;
    }
    if mode == ListsMode::Off {
        return Ok(false);
    }
    read_everything_again(tx, acct)?;
    Ok(live && contacts_accounts::is_linked_for(tx, acct)?)
}

/// Let go of the versions of the account's links, so each is merged again when it is next read.
pub fn forget_versions(tx: &Connection, acct: Acct) -> Result<()> {
    tx.execute(
        "UPDATE person_sources SET etag = NULL \
          WHERE provider = ?1 AND account = ?2 AND state = ?3",
        params![acct.provider, acct.email, STATE_LINKED],
    )?;
    Ok(())
}

/// Drop what says PM has seen each of the account's contacts and lists: the links' versions and the
/// feed's tokens. The next pass lists everything and merges everyone against what was last agreed.
fn read_everything_again(tx: &Connection, acct: Acct) -> Result<()> {
    forget_versions(tx, acct)?;
    let linked: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM connector_sources WHERE id = ?1 AND service = ?2)",
        params![contacts_accounts::source_id_for(acct), CONTACTS],
        |r| r.get(0),
    )?;
    if !linked {
        return Ok(());
    }
    if acct.provider == PROVIDER_GOOGLE {
        let mut cur = cursor::load(tx, acct)?;
        cur.token = None;
        cur.groups_token = None;
        cur.full_at = None;
        cursor::store(tx, acct, &cur)
    } else if acct.provider == PROVIDER_MICROSOFT {
        pass_microsoft::forget_place(tx, acct)
    } else {
        pass_icloud::forget_tokens(tx, acct)
    }
}

/// Mark for sending the links whose person carries other labels than the two sides last agreed on.
/// Called by [`contacts_accounts::set_lists_for`] when an account's lists are kept in sync again.
pub fn mark_label_differences(conn: &Connection, acct: Acct) -> Result<()> {
    let differ: Vec<i64> = label_differences(conn, acct)?
        .into_iter()
        .map(|d| d.link)
        .collect();
    if differ.is_empty() {
        return Ok(());
    }
    // One unit, whether or not the caller has a transaction open.
    conn.execute_batch("SAVEPOINT pm_label_marks")?;
    match outbox::mark_sources(conn, &differ) {
        Ok(_) => Ok(conn.execute_batch("RELEASE pm_label_marks")?),
        Err(e) => {
            conn.execute_batch("ROLLBACK TO pm_label_marks; RELEASE pm_label_marks")?;
            Err(e)
        }
    }
}

/// One link whose person carries other labels than the two sides last agreed on.
pub(super) struct LabelsDiffer {
    /// `person_sources.id`.
    pub(super) link: i64,
    pub(super) person: i64,
    /// The path or resource name of their contact.
    pub(super) contact: String,
    /// By folded name.
    pub(super) put_on: Vec<String>,
    pub(super) taken_off: Vec<String>,
}

/// Whether two iCloud cards are in one address book: a list can only name people of its own.
fn same_book(a: &str, b: &str) -> bool {
    let folder = |path: &str| {
        let path = href::comparable(path);
        path.rsplit_once('/').map(|(folder, _)| folder.to_string())
    };
    folder(a) == folder(b)
}

/// The account's links (and their people) whose labels PM changed since the two sides last agreed:
/// what a send would put on or take off once the lists are kept in sync. Left out, because no send
/// comes of them: a label kept in PM only and one whose list the account deleted
/// ([`groups::LabelMap::held`]), a label with an open question, and an agreed label that has no list
/// here any more (deleted in PM: its list is owed a delete of its own, or comes back with everyone
/// in it). Of an Apple account also a label whose list was renamed onto another's name, until the user
/// has said which it is, and one whose list PM can't change ([`groups::unwritable`]); and whoever a list
/// can't name, because their card has no `UID` to name it by or is in another address book than the
/// list.
pub(super) fn label_differences(conn: &Connection, acct: Acct) -> Result<Vec<LabelsDiffer>> {
    differences(conn, acct, &groups::unwritable(conn, acct)?)
}

/// [`label_differences`] of one link.
pub(super) fn label_difference_of(
    conn: &Connection,
    acct: Acct,
    link: i64,
) -> Result<Option<LabelsDiffer>> {
    let stuck = groups::unwritable(conn, acct)?;
    Ok(differences_in(conn, acct, &stuck, Some(link))?.pop())
}

/// [`label_differences`], with only the labels in `stuck` left out for the sake of a list PM can't change.
pub(super) fn differences(
    conn: &Connection,
    acct: Acct,
    stuck: &HashSet<i64>,
) -> Result<Vec<LabelsDiffer>> {
    differences_in(conn, acct, stuck, None)
}

/// [`differences`], of one link (`only`) or of all.
fn differences_in(
    conn: &Connection,
    acct: Acct,
    stuck: &HashSet<i64>,
    only: Option<i64>,
) -> Result<Vec<LabelsDiffer>> {
    let map = groups::label_map(conn, acct)?;
    let listed: HashMap<String, &String> =
        map.names.iter().map(|(at, n)| (fold_key(n), at)).collect();
    let apple = acct.provider == PROVIDER_ICLOUD;
    let mut held = map.held.clone();
    if apple {
        held.extend(groups::colliding(conn, acct)?);
    }
    for &label in stuck {
        held.extend(groups::label_name(conn, label)?.map(|name| fold_key(&name)));
    }
    type Link = (i64, i64, String, Option<String>, Option<String>);
    let links: Vec<Link> = {
        let mut stmt = conn.prepare(
            "SELECT id, person_id, external_id, snapshot, conflicts FROM person_sources \
              WHERE provider = ?1 AND account = ?2 AND state = ?3 AND person_id IS NOT NULL \
                AND external_id IS NOT NULL AND (?4 IS NULL OR id = ?4)",
        )?;
        let rows = stmt
            .query_map(
                params![acct.provider, acct.email, STATE_LINKED, only],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    let mut carried: HashMap<i64, HashSet<String>> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT pl.person_id, l.name_key FROM person_labels pl \
           JOIN contact_labels l ON l.id = pl.label_id \
          WHERE ?1 IS NULL OR pl.person_id = (SELECT person_id FROM person_sources WHERE id = ?1)",
    )?;
    for row in stmt.query_map(params![only], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })? {
        let (person_id, key) = row?;
        carried.entry(person_id).or_default().insert(key);
    }
    let none = HashSet::new();
    let mut differ = Vec::new();
    for (link, person, contact, snapshot, conflicts) in links {
        let snap = snapshot.as_deref().and_then(Snap::parse);
        let snap = snap.unwrap_or_default();
        if apple && lists::member(snap.card.ident.as_deref()).is_none() {
            continue;
        }
        let keys = |l: &[String]| -> HashSet<String> { l.iter().map(|l| fold_key(l)).collect() };
        let agreed = keys(&snap.card.labels);
        // Of a write with no answer nobody knows which of the two the contact says, so a label counts if it
        // is another than either: a send that finds nothing to change sends nothing.
        let sent = snap
            .sent_labels
            .map_or_else(|| agreed.clone(), |l| keys(&l));
        let (both, either) = (&agreed & &sent, &agreed | &sent);
        let asked: HashSet<String> = conflicts
            .as_deref()
            .and_then(|t| serde_json::from_str::<Vec<Conflict>>(t).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|c| c.field == LABEL_KIND)
            .filter_map(|c| c.item_key)
            .collect();
        let now = carried.get(&person).unwrap_or(&none);
        let goes = |key: &&String| {
            let elsewhere = |list: &&String| apple && !same_book(list, &contact);
            !held.contains(*key)
                && !asked.contains(*key)
                && !listed.get(*key).is_some_and(elsewhere)
        };
        let put_on: Vec<String> = now.difference(&both).filter(goes).cloned().collect();
        let taken_off = either.difference(now).filter(|k| listed.contains_key(*k));
        let taken_off: Vec<String> = taken_off.filter(goes).cloned().collect();
        if !put_on.is_empty() || !taken_off.is_empty() {
            differ.push(LabelsDiffer {
                link,
                person,
                contact,
                put_on,
                taken_off,
            });
        }
    }
    Ok(differ)
}

/// What choosing Keep lists in sync would send at once, for the question asked before it is chosen:
/// the counts [`outbound::waiting_counts`] gives once it is, the label changes PM made meanwhile
/// among them. Nothing at all when the choice itself would send nothing, whatever else is on its way.
pub fn waiting_if_kept(conn: &Connection, acct: Acct) -> Result<Waiting> {
    if !contacts_accounts::can_send(acct.provider) {
        return Ok(Waiting::default());
    }
    let differ = who_differs(conn, acct)?;
    let ops = outbound::to_be_sent(conn, acct, outbox::label_ops(conn, acct)?)?;
    if differ.is_empty() && ops.is_empty() {
        return Ok(Waiting::default());
    }
    outbound::counts(conn, acct, &ops, differ)
}

/// How many new lists PM will make in iCloud once it sends for the account, for the question asked
/// before sending: one for each label that has no list of the account and is carried by someone who has
/// a contact there, or is about to be given one. `lists_kept` counts as if the lists were kept in sync,
/// before that is chosen; otherwise none unless they are. None for Google, whose question doesn't say.
///
/// Left out, as the sender of lists leaves them: a label under the name of a deleted label's list that
/// the user is being asked about, or said to keep, or of another label's list that was given its name; and
/// one that will take over a list of its name that is no label's. A list merely waiting to be deleted goes
/// before the new one is made, so that counts.
pub fn lists_to_make(conn: &Connection, acct: Acct, lists_kept: bool) -> Result<usize> {
    if acct.provider != PROVIDER_ICLOUD
        || !(lists_kept || contacts_accounts::sends_lists_for(conn, acct)?)
    {
        return Ok(0);
    }
    let mut carried: BTreeSet<String> = BTreeSet::new();
    let mut in_trash = conn.prepare("SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1")?;
    for d in label_differences(conn, acct)? {
        if !in_trash.query_row(params![d.person], |r| r.get(0))? {
            carried.extend(d.put_on);
        }
    }
    // Somebody new has no contact to differ from yet: their labels' lists are made once they have.
    let mut stmt = conn.prepare(
        "SELECT l.name_key FROM person_sources s JOIN people p ON p.id = s.person_id \
           JOIN person_labels pl ON pl.person_id = p.id JOIN contact_labels l ON l.id = pl.label_id \
          WHERE s.provider = ?1 AND s.account = ?2 AND s.state = ?3 AND p.trashed_at IS NULL \
            AND (s.dirty_at IS NOT NULL OR (s.synced_at IS NOT NULL AND s.external_id IS NULL))",
    )?;
    let held = groups::label_map(conn, acct)?.held;
    for key in stmt.query_map(
        params![acct.provider, acct.email, STATE_PENDING_CREATE],
        |r| r.get::<_, String>(0),
    )? {
        let key = key?;
        if !held.contains(&key) {
            carried.insert(key);
        }
    }
    let waiting: HashSet<String> = outbox::label_ops(conn, acct)?
        .into_iter()
        .filter(|o| o.kind == outbox::OP_DELETE && (o.is_asked() || o.is_kept()))
        .filter_map(|o| o.check.map(|c| fold_key(&c.name)))
        .chain(groups::names_asked_about(conn, acct)?)
        .collect();
    let spare = groups::spare_names(conn, acct)?;
    let mut new = 0;
    for key in carried {
        let Some(label) = groups::label_by_key(conn, &key)? else {
            continue;
        };
        let listed = groups::link_row(conn, acct, label)?.is_some();
        if !listed && !waiting.contains(&key) && !spare.contains(&key) {
            new += 1;
        }
    }
    Ok(new)
}

/// The people of [`label_differences`].
pub(super) fn who_differs(conn: &Connection, acct: Acct) -> Result<BTreeSet<i64>> {
    let differ = label_differences(conn, acct)?.into_iter();
    Ok(differ.map(|d| d.person).collect())
}

#[cfg(test)]
#[path = "choices_tests.rs"]
mod tests;
