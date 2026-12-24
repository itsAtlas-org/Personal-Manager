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
use super::{cursor, groups, pass_icloud};
use crate::calendar_editing::Choice;
use crate::contacts_accounts::{self, Acct, ListsChoice, ListsMode, SyncMode, SERVICE as CONTACTS};
use crate::error::{Error, Result};
use crate::ingest::iso_now;
use crate::people::fold::fold_key;
use crate::people::{self, outbox, PROVIDER_GOOGLE, STATE_LINKED};
use crate::people_google::map::Snap;
use crate::people_google::merge::{Conflict, LABEL_KIND};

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

/// Drop what says PM has seen each of the account's contacts and lists: the links' versions and the
/// feed's tokens. The next pass lists everything and merges everyone against what was last agreed.
fn read_everything_again(tx: &Connection, acct: Acct) -> Result<()> {
    tx.execute(
        "UPDATE person_sources SET etag = NULL \
          WHERE provider = ?1 AND account = ?2 AND state = ?3",
        params![acct.provider, acct.email, STATE_LINKED],
    )?;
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
    } else {
        pass_icloud::forget_tokens(tx, acct)
    }
}

/// Mark for sending the links whose person carries other labels than the two sides last agreed on.
/// Called by [`contacts_accounts::set_lists_for`] when an account's lists are kept in sync again.
pub fn mark_label_differences(conn: &Connection, acct: Acct) -> Result<()> {
    let differ: Vec<i64> = label_differences(conn, acct)?
        .into_iter()
        .map(|(source_id, _)| source_id)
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

/// The account's links (and their people) whose labels PM changed since the two sides last agreed:
/// what a send would put on or take off once the lists are kept in sync. Left out, because no send
/// comes of them: a label kept in PM only and one whose list the account deleted
/// ([`groups::LabelMap::held`]), a label with an open question, and an agreed label that has no list
/// here any more (deleted in PM: its list is owed a delete of its own, or comes back with everyone
/// in it).
fn label_differences(conn: &Connection, acct: Acct) -> Result<Vec<(i64, i64)>> {
    let map = groups::label_map(conn, acct)?;
    let listed: HashSet<String> = map.names.values().map(|n| fold_key(n)).collect();
    type Link = (i64, i64, Option<String>, Option<String>);
    let links: Vec<Link> = {
        let mut stmt = conn.prepare(
            "SELECT id, person_id, snapshot, conflicts FROM person_sources \
              WHERE provider = ?1 AND account = ?2 AND state = ?3 AND person_id IS NOT NULL",
        )?;
        let rows = stmt
            .query_map(params![acct.provider, acct.email, STATE_LINKED], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    let mut carried: HashMap<i64, HashSet<String>> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT pl.person_id, l.name_key FROM person_labels pl \
           JOIN contact_labels l ON l.id = pl.label_id",
    )?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
        let (person_id, key) = row?;
        carried.entry(person_id).or_default().insert(key);
    }
    let none = HashSet::new();
    let mut differ = Vec::new();
    for (source_id, person_id, snapshot, conflicts) in links {
        let agreed: HashSet<String> = snapshot
            .as_deref()
            .and_then(Snap::parse)
            .map(|s| s.card.labels.iter().map(|l| fold_key(l)).collect())
            .unwrap_or_default();
        let asked: HashSet<String> = conflicts
            .as_deref()
            .and_then(|t| serde_json::from_str::<Vec<Conflict>>(t).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|c| c.field == LABEL_KIND)
            .filter_map(|c| c.item_key)
            .collect();
        let now = carried.get(&person_id).unwrap_or(&none);
        let put_on = now.difference(&agreed);
        let taken_off = agreed.difference(now).filter(|k| listed.contains(*k));
        if put_on
            .chain(taken_off)
            .any(|k| !map.held.contains(k) && !asked.contains(k))
        {
            differ.push((source_id, person_id));
        }
    }
    Ok(differ)
}

/// What choosing Keep lists in sync would send at once, for the question asked before it is chosen:
/// the counts [`outbound::waiting_counts`] gives once it is, the label changes PM made meanwhile
/// among them. Nothing at all when the choice itself would send nothing, whatever else is on its way.
pub fn waiting_if_kept(conn: &Connection, acct: Acct) -> Result<Waiting> {
    let differ: BTreeSet<i64> = label_differences(conn, acct)?
        .into_iter()
        .map(|(_, person_id)| person_id)
        .collect();
    let ops = outbox::label_ops(conn, acct)?;
    if differ.is_empty() && ops.is_empty() {
        return Ok(Waiting::default());
    }
    outbound::counts(conn, acct, &ops, differ)
}

#[cfg(test)]
#[path = "choices_tests.rs"]
mod tests;
