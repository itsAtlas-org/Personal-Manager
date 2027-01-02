// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Sending PM's changes to Google (spec 7.5): the outbound half of each account's pass, in two steps
//! with the reading of the contact groups between them ([`super::pass`] says why).
//! [`run_deletes`] sends the contacts and the labels the user deleted; [`run`] sends the rest, before
//! the people are listed: every label PM renamed, then each person whose Google link is marked for
//! sending, a created person last of their own turn. One request at a time ("send mutate requests for
//! the same user sequentially").
//!
//! **The gate.** Nothing is sent unless the account's sending is On (its mode, its choice, and the
//! scope its token holds: [`contacts_accounts::sending_status`]), the link isn't `local_only`, no
//! merge Undo strip for the person is still showing, and the person isn't in Trash. A waiting delete
//! is the one thing sent for a person in Trash, and it goes before any update. `dirty_at` is a
//! column, so what waits survives a restart. A pause, a stop or another Lists choice made while the
//! pass runs ends it at its next send or merge ([`choices::still_wanted`]): what it read of the lists,
//! or left unread, was for the choice it began with.
//!
//! **Update** (R1, R2, R3). The contact is read fresh; the three-way merge runs against the stored
//! snapshot (a change Google made meanwhile merges in or becomes a conflict, never overwritten);
//! `updateContact` lists only what PM changed and isn't held by an open conflict, with each array
//! Google's own fresh one and PM's item changes applied in place (`people_google::plan`); and the
//! snapshot is written only from Google's reply. A stale etag (400 `failedPrecondition`) re-reads
//! once and redoes, then becomes a conflict. A 404 is Gone: the link becomes `gone` exactly as for a
//! deleted entry, and nothing is created. What the contact will say is noted before the request goes, so
//! when no answer comes the next read knows PM's own change for what it is ([`Snap::sent`]).
//!
//! **Create.** `dirty_at` on a `pending_create` source means "not sent yet". The pass clears it and
//! stores the send time in `synced_at` **before** the request goes, so a lost answer is never sent
//! twice; a request refused before it applied (a 429, no connection) puts it back. A reply links
//! the source. A create is never retried: a source whose request was sent 15 minutes ago makes the
//! next pass a full listing (at most one an hour, see [`lost_create_due`]), which finds the contact
//! by its `pm.uid`; if it doesn't, the record offers Retry.
//!
//! **One stuck item never blocks the rest.** A contact Google refuses, or whose item or note PM
//! can't write back, or that the database fails on while it still answers for others, is counted and
//! left waiting; the other contacts are still sent, and the account backs off its ladder. What was
//! tried and didn't go moves behind what hasn't been tried ([`tried`]).
//!
//! No contact value, token or response body reaches an error or a log: every [`Stop`] is fixed
//! words, and a reply's body is parsed here for the data it carries and dropped.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use super::apply::{self, Ctx, Merged, Stats};
use super::choices;
use super::cursor;
use super::groups;
use super::matching;
use super::outbound_icloud;
use super::pass::{parse_json, stop_for, Ctl, Report, Stop, Store, DB_FAILED};
use super::wire::{PeopleWire, Reply, WireError};
use crate::calendar_editing::EditingStatus;
use crate::contacts_accounts::{self, Acct, ListsChoice};
use crate::error::Result;
use crate::ingest::iso_now;
use crate::people::card::Card;
use crate::people::fold::{clean_text, fold_key, value_key};
use crate::people::outbox::{self, LabelOp, OP_DELETE, OP_RENAME};
use crate::people::{
    self, deletes, pairs, sources, unreadable, PROVIDER_ICLOUD, STATE_GONE, STATE_LINKED,
    STATE_PENDING_CREATE, STATE_PENDING_DELETE,
};
use crate::people_google::classify::Verdict;
use crate::people_google::map::{person_for_create, read_person, Mapped, Snap, MAPPED_KINDS};
use crate::people_google::merge::{Conflict, Send, Single};
use crate::people_google::plan::{self, OneName, PlanError, RequestPlan, UpdateInput};

/// Why a pass stops when Google says the sign-in may not change contacts.
const NOT_ALLOWED: &str = "Google didn't allow PM to change your contacts.";
/// Why PM couldn't send an item, as the log says it ([`held_back`]).
pub(super) const NOT_TAKEN: &str = "PM couldn't take in the contact";
const UNREAD: &str = "Google's reply couldn't be read";
const NO_VERSION: &str = "the contact has no version";
const UNBUILT: &str = "PM couldn't build the request";
const UNSENT: &str = "the request couldn't be made";
/// A create goes unanswered this long before the next pass lists everything to find it.
const LOST_AFTER_MINUTES: i64 = 15;

pub(super) type Res<T> = std::result::Result<T, Stop>;

/// How one item ended.
pub(super) enum Item {
    /// Sent, or settled without needing to be.
    Done,
    /// Left waiting: PM couldn't send it (an iCloud card: or Apple refused it).
    Failed,
    /// Left waiting: the provider refused it, with this HTTP number.
    Refused(u16),
    /// Something was sent and something is still owed (a label Google would not make, an item that
    /// moved twice): counted as sent, and the account backs off its ladder for the rest.
    Partial,
    /// Nothing was sent, and there is a new question for the user.
    Asked,
}

// --- the gate and the work ------------------------------------------------------------------------

/// Whether PM may send for `acct` now, by its provider's rule: Keep in sync, the choice On, and for
/// Google a token that holds the write scope ([`contacts_accounts::sending_status_for`]).
pub fn sending_on(conn: &Connection, acct: Acct, scope: Option<&str>) -> Result<bool> {
    Ok(contacts_accounts::sending_status_for(
        acct.provider,
        contacts_accounts::sync_mode_for(conn, acct)?,
        contacts_accounts::writing_choice_for(conn, acct)?,
        scope,
    ) == EditingStatus::On)
}

/// One source the pass may have to send for.
pub(super) struct Cand {
    pub(super) id: i64,
    pub(super) state: String,
    pub(super) resource: Option<String>,
    /// A create that went out with no answer yet. Only an iCloud pass has any (it can ask for the card
    /// by its name); Google's lost create is looked for in a listing ([`lost_create_due`]).
    pub(super) sent: bool,
    /// PM holds the contact's version: it has read it whole since the link was last live.
    pub(super) versioned: bool,
    /// Since when it has waited, as PM stores an instant: the link's mark, or for a delete when the
    /// person went to Trash.
    pub(super) since: Option<String>,
}

/// The sources an account is owed: waiting deletes first, then marked links and creates, the one whose
/// mark is oldest first (so what was tried and didn't go comes after what wasn't, [`tried`]). A person
/// in Trash is out (a waiting delete excepted), and so is one whose merge Undo strip is showing. A
/// delete the user has been asked about waits for their answer, and a change for a contact PM can't read
/// waits until it can ([`unreadable`]).
pub(super) fn candidates(conn: &Connection, acct: Acct, held: &[i64]) -> Result<Vec<Cand>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.person_id, s.state, s.external_id, s.dirty_at IS NULL, s.conflicts, \
                s.etag IS NOT NULL, \
                CASE WHEN s.state = ?3 THEN p.trashed_at ELSE s.dirty_at END \
           FROM person_sources s LEFT JOIN people p ON p.id = s.person_id \
          WHERE s.provider = ?1 AND s.account = ?2 AND ( \
                (s.state = ?3 AND s.external_id IS NOT NULL) \
             OR (s.state = ?4 AND s.dirty_at IS NOT NULL AND s.external_id IS NOT NULL \
                 AND p.trashed_at IS NULL) \
             OR (s.state = ?5 AND p.trashed_at IS NULL AND (s.dirty_at IS NOT NULL \
                 OR (s.provider = ?6 AND s.synced_at IS NOT NULL AND s.external_id IS NULL)))) \
          ORDER BY (s.state = ?3) DESC, s.dirty_at, s.id",
    )?;
    let rows = stmt
        .query_map(
            params![
                acct.provider,
                acct.email,
                STATE_PENDING_DELETE,
                STATE_LINKED,
                STATE_PENDING_CREATE,
                PROVIDER_ICLOUD
            ],
            |r| {
                let state: String = r.get(2)?;
                Ok((
                    Cand {
                        id: r.get(0)?,
                        resource: r.get(3)?,
                        sent: state == STATE_PENDING_CREATE && r.get(4)?,
                        versioned: r.get(6)?,
                        since: r.get(7)?,
                        state,
                    },
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            },
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .filter(|(c, person, conflicts)| {
            if c.state == STATE_PENDING_DELETE {
                deletes::asked(conflicts.as_deref()).is_none()
            } else {
                !person.is_some_and(|p| held.contains(&p))
                    && !unreadable::noted(conflicts.as_deref())
            }
        })
        .map(|(c, ..)| c)
        .collect())
}

/// Whether the account has anything to send and may send it: the scheduler runs a pass for it at
/// the next tick rather than at the next 15 minutes.
pub fn has_work(conn: &Connection, acct: Acct, scope: Option<&str>, held: &[i64]) -> Result<bool> {
    Ok(sending_now(conn, acct, scope)? && anything_waits(conn, acct, held)?)
}

/// Whether anything waits to be sent for the account, whether or not PM may send it.
pub(super) fn anything_waits(conn: &Connection, acct: Acct, held: &[i64]) -> Result<bool> {
    Ok(!candidates(conn, acct, held)?.is_empty() || !owed_ops(conn, acct)?.is_empty())
}

/// The latest instant one of the account's waiting contacts was marked (or, for a delete, moved to
/// Trash). Label changes carry no time.
pub(super) fn newest_mark(
    conn: &Connection,
    acct: Acct,
    held: &[i64],
) -> Result<Option<DateTime<Utc>>> {
    Ok(candidates(conn, acct, held)?
        .iter()
        .filter_map(|c| DateTime::parse_from_rfc3339(c.since.as_deref()?).ok())
        .map(|t| t.with_timezone(&Utc))
        .max())
}

/// An attempt that didn't send: the link's mark moves to now, so those not tried yet go first
/// ([`candidates`]). One with no mark keeps none.
pub(super) fn tried(conn: &Connection, source_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE person_sources SET dirty_at = ?2 \
          WHERE id = ?1 AND dirty_at IS NOT NULL AND dirty_at < ?2",
        params![source_id, iso_now(conn)?],
    )?;
    Ok(())
}

/// Put a link's mark behind every other of its account ([`candidates`]).
pub(super) fn goes_last(conn: &Connection, acct: Acct, source_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE person_sources SET dirty_at = \
            (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(dirty_at), '+0.001 seconds') \
               FROM person_sources WHERE provider = ?2 AND account = ?3) \
          WHERE id = ?1 AND dirty_at IS NOT NULL",
        params![source_id, acct.provider, acct.email],
    )?;
    Ok(())
}

/// The people moved to Trash so lately (within `for_secs`, either way of a clock that was corrected)
/// that the Undo is still offered.
pub(super) fn trashed_lately(conn: &Connection, for_secs: u64) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM people WHERE trashed_at IS NOT NULL \
            AND ABS(julianday('now') - julianday(trashed_at)) * 86400 < ?1",
    )?;
    let ids = stmt
        .query_map(params![for_secs as i64], |r| r.get(0))?
        .collect::<std::result::Result<Vec<i64>, _>>()?;
    Ok(ids)
}

/// Why PM itself couldn't send one item, said to the log in fixed words: nothing of the contact.
pub(super) fn held_back(why: &'static str) -> Item {
    eprintln!("contacts: PM couldn't send a change: {why}");
    Item::Failed
}

/// A database error on one item is that item's trouble while the store still answers: the pass goes on
/// to the others.
pub(super) fn one_item<S: Store>(store: &S, ended: Res<Item>) -> Res<Item> {
    match ended {
        Err(Stop::Failed(why)) if why == DB_FAILED => {
            store.with(|c| {
                c.query_row("SELECT COUNT(*) FROM person_sources", [], |_| Ok(()))?;
                Ok(())
            })?;
            Ok(held_back("the database failed on it"))
        }
        other => other,
    }
}

/// Whether a send may go out this moment: sending is On and the account's Sync isn't Paused.
pub(super) fn sending_now(conn: &Connection, acct: Acct, scope: Option<&str>) -> Result<bool> {
    Ok(
        sending_on(conn, acct, scope)?
            && contacts_accounts::paused_since_for(conn, acct)?.is_none(),
    )
}

/// The group renames and deletes PM would send: none while the account's lists are left alone or
/// copied once (they stay queued, for when the lists are kept in sync again).
pub(super) fn owed_ops(conn: &Connection, acct: Acct) -> Result<Vec<LabelOp>> {
    if !contacts_accounts::sends_lists_for(conn, acct)? {
        return Ok(Vec::new());
    }
    to_be_sent(conn, acct, outbox::label_ops(conn, acct)?)
}

/// `ops` without what isn't to be sent: a delete the user is being asked about, or said to keep the list
/// of; the rename of an iCloud list PM can't change ([`groups::unwritable`]); and a group asked for, which
/// is a note and nothing owed.
pub(super) fn to_be_sent(
    conn: &Connection,
    acct: Acct,
    mut ops: Vec<LabelOp>,
) -> Result<Vec<LabelOp>> {
    let stuck = groups::unwritable(conn, acct)?;
    let stuck = |o: &LabelOp| o.label_id.is_some_and(|id| stuck.contains(&id));
    ops.retain(|o| match o.kind.as_str() {
        OP_DELETE => !o.is_asked() && !o.is_kept(),
        OP_RENAME => !stuck(o),
        _ => false,
    });
    Ok(ops)
}

/// What waits to be sent for an account: what the confirm before turning sending on counts (E21).
/// Counts everything marked, whether or not sending is on, and counts people in Trash (their
/// changes wait for a restore).
///
/// An Apple link has been marked by every change to its person since it was made, whatever the change
/// was, because marking knows no provider and Apple's sending came later. So a marked Apple link counts
/// only when PM has something for iCloud on it ([`outbound_icloud::owes_something`]): a star or a school
/// changed since the last agreement is no contact that would be updated. Who is on which label counts by
/// what the lists were last agreed to say ([`choices::who_differs`]), marked or not, while the account's
/// lists are kept in sync.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Waiting {
    /// People with a marked link or an unsent create (spec 9.4): a person with two marked links on
    /// the account counts once, and a contact waiting to be deleted is counted in `deletes` only.
    pub changes: usize,
    /// Contacts the user asked PM to delete at the provider, whether or not the person is still in PM.
    /// One the user is being asked about isn't waiting to be sent.
    pub deletes: usize,
    /// Labels renamed in PM that the account hasn't been told about.
    pub labels_renamed: usize,
    /// Labels deleted in PM whose group (or iCloud list) still stands. One the user is being asked about
    /// isn't waiting to be sent.
    pub labels_deleted: usize,
}

pub fn waiting_counts(conn: &Connection, acct: Acct) -> Result<Waiting> {
    let lists = acct.provider == PROVIDER_ICLOUD && contacts_accounts::sends_lists_for(conn, acct)?;
    let people = if lists {
        choices::who_differs(conn, acct)?
    } else {
        BTreeSet::new()
    };
    counts(conn, acct, &owed_ops(conn, acct)?, people)
}

/// [`waiting_counts`] with these label changes owed, and `people` waiting beside those marked (each
/// person once).
pub(super) fn counts(
    conn: &Connection,
    acct: Acct,
    ops: &[LabelOp],
    mut people: BTreeSet<i64>,
) -> Result<Waiting> {
    let mut stmt = conn.prepare(
        "SELECT id, person_id, state, conflicts FROM person_sources \
          WHERE provider = ?1 AND account = ?2 AND state IN (?3, ?4) AND dirty_at IS NOT NULL \
            AND person_id IS NOT NULL",
    )?;
    let marked = stmt
        .query_map(
            params![
                acct.provider,
                acct.email,
                STATE_LINKED,
                STATE_PENDING_CREATE
            ],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?
        .collect::<std::result::Result<Vec<(i64, i64, String, Option<String>)>, _>>()?;
    for (source_id, person_id, state, conflicts) in marked {
        // What waits for PM to read the contact again isn't about to be sent.
        if unreadable::noted(conflicts.as_deref()) {
            continue;
        }
        let judged = acct.provider == PROVIDER_ICLOUD && state == STATE_LINKED;
        if !judged || outbound_icloud::owes_something(conn, source_id, person_id)? {
            people.insert(person_id);
        }
    }
    let mut stmt = conn.prepare(
        "SELECT conflicts FROM person_sources WHERE provider = ?1 AND account = ?2 AND state = ?3",
    )?;
    let deletes = stmt
        .query_map(
            params![acct.provider, acct.email, STATE_PENDING_DELETE],
            |r| r.get::<_, Option<String>>(0),
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let unasked = |c: &&Option<String>| deletes::asked(c.as_deref()).is_none();
    let deletes = deletes.iter().filter(unasked).count();
    let of_kind = |kind: &str| ops.iter().filter(|o| o.kind == kind).count();
    Ok(Waiting {
        changes: people.len(),
        deletes,
        labels_renamed: of_kind(OP_RENAME),
        labels_deleted: of_kind(OP_DELETE),
    })
}

/// Whether a create PM sent has gone unanswered for 15 minutes with no complete listing since: the
/// next pass lists everything once, to find it by its `pm.uid` (spec 7.5).
pub fn lost_create_due(conn: &Connection, acct: Acct, now: DateTime<Utc>) -> Result<bool> {
    let listed = cursor::load(conn, acct)?
        .full_at
        .as_deref()
        .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
        .map(|t| t.with_timezone(&Utc));
    let mut stmt = conn.prepare(
        "SELECT synced_at FROM person_sources \
          WHERE provider = ?1 AND account = ?2 AND state = ?3 AND external_id IS NULL \
            AND dirty_at IS NULL AND synced_at IS NOT NULL",
    )?;
    let sent = stmt
        .query_map(
            params![acct.provider, acct.email, STATE_PENDING_CREATE],
            |r| r.get::<_, String>(0),
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(sent
        .iter()
        .filter_map(|t| DateTime::parse_from_rfc3339(t).ok())
        .map(|t| t.with_timezone(&Utc))
        .any(|at| {
            // Only a listing taken a quarter of an hour after the send counts as having looked:
            // a write can take minutes to reach the feed.
            let lost_after = Duration::minutes(LOST_AFTER_MINUTES);
            now - at >= lost_after && listed.is_none_or(|l| l - at < lost_after)
        }))
}

// --- the pass ---------------------------------------------------------------------------------------------

pub(super) fn tally(report: &mut Report, item: Item) {
    match item {
        Item::Asked => report.changed = true,
        Item::Done => {
            report.sent += 1;
            report.changed = true;
        }
        Item::Failed => report.send_failed += 1,
        Item::Refused(code) => {
            report.send_failed += 1;
            report.refused = Some(code);
        }
        Item::Partial => {
            report.sent += 1;
            report.changed = true;
            report.send_failed += 1;
        }
    }
}

/// Whether the pass may send its next item. A pause, a stop or another Lists choice made since it
/// began ends the pass ([`Stop::Stopped`]); sending switched off ends only its sends.
pub(super) fn may_send<S: Store>(
    store: &S,
    acct: Acct<'_>,
    ctl: &Ctl,
    began: &ListsChoice,
) -> Res<bool> {
    still_wanted(store, acct, began)?;
    store.with(|c| sending_now(c, acct, ctl.scope.as_deref()))
}

/// Stop here if the account isn't what it was when the pass began ([`choices::still_wanted`]).
fn still_wanted<S: Store>(store: &S, acct: Acct<'_>, began: &ListsChoice) -> Res<()> {
    if store.with(|c| choices::still_wanted(c, acct, began))? {
        Ok(())
    } else {
        Err(Stop::Stopped)
    }
}

/// Send what the user deleted: the first step of a pass, before the groups are read. The contacts go
/// first, because a group that goes takes its members' versions with it, and a contact PM itself had
/// moved that way would be asked about as one that changed. Then the Google groups of the labels PM
/// deleted: a listing that named one still standing would bring back the label. One Google refuses
/// stays owed, and its group is not read back meanwhile ([`groups::apply_groups`]).
pub async fn run_deletes<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
    began: &ListsChoice,
    report: &mut Report,
) -> Res<()> {
    let (work, ops) = store.with(|c| Ok((candidates(c, acct, &ctl.held)?, owed_ops(c, acct)?)))?;
    for cand in work.iter().filter(|w| w.state == STATE_PENDING_DELETE) {
        if !may_send(store, acct, ctl, began)? {
            return Ok(());
        }
        // Just moved to Trash: the delete waits while the Undo is offered.
        if is_undo_open(store, cand)? {
            continue;
        }
        let item = delete_one(store, wire, acct, ctl, began, cand).await;
        tally(report, one_item(store, item)?);
    }
    for op in ops.iter().filter(|o| o.kind == OP_DELETE) {
        if !may_send(store, acct, ctl, began)? {
            return Ok(());
        }
        // So does the group of a label just deleted.
        if store.undo_open().groups.contains(&op.external_id) {
            continue;
        }
        let item = delete_group(store, wire, acct, op).await;
        tally(report, one_item(store, item)?);
    }
    Ok(())
}

/// Send everything else PM owes `acct`, once its groups have been read. `began` is the Lists choice
/// the pass read them (or left them) by. Stops (with a [`Stop`]) on what stops the whole account: no
/// network, a rate limit, a sign-in Google refused, the People API off. Anything that is wrong with
/// one item is counted in `report` and the pass goes on to the next.
pub async fn run<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
    began: &ListsChoice,
    report: &mut Report,
) -> Res<()> {
    if !may_send(store, acct, ctl, began)? {
        return Ok(());
    }
    let (work, ops) = store.with(|c| Ok((candidates(c, acct, &ctl.held)?, owed_ops(c, acct)?)))?;
    for op in ops.iter().filter(|o| o.kind == OP_RENAME) {
        if !may_send(store, acct, ctl, began)? {
            return Ok(());
        }
        let item = rename_group(store, wire, acct, op).await;
        tally(report, one_item(store, item)?);
    }
    let mut in_vain: Option<i64> = None;
    // One deleted since the deletes went waits for the next pass's.
    for cand in work.iter().filter(|w| w.state != STATE_PENDING_DELETE) {
        if !may_send(store, acct, ctl, began)? {
            return Ok(());
        }
        // A merge made since the list was read has its Undo strip showing: this one stays marked for
        // a later pass. Asked before each send, not once per turn.
        if is_held_now(store, cand)? {
            continue;
        }
        let failed_before = report.send_failed;
        let item = if cand.state == STATE_PENDING_CREATE {
            create_one(store, wire, acct, began, cand, report).await
        } else {
            update_one(store, wire, acct, ctl, began, cand, report).await
        };
        tally(report, one_item(store, item)?);
        if report.apart_in_vain && in_vain.is_none() {
            in_vain = Some(cand.id);
        }
        if report.send_failed > failed_before {
            // A store that can't take even this stops at the next item's own questions.
            let _ = store.with(|c| tried(c, cand.id));
        }
    }
    if let Some(id) = in_vain {
        // Those behind it weren't taken apart because of it: next time they go first.
        let _ = store.with(|c| goes_last(c, acct, id));
    }
    Ok(())
}

/// Whether the person a source belongs to has a merge Undo strip showing right now (spec 7.5).
pub(super) fn is_held_now<S: Store>(store: &S, cand: &Cand) -> Res<bool> {
    let held = store.held_people();
    if held.is_empty() {
        return Ok(false);
    }
    Ok(person_of(store, cand)?.is_some_and(|p| held.contains(&p)))
}

fn person_of<S: Store>(store: &S, cand: &Cand) -> Res<Option<i64>> {
    store.with(|c| {
        Ok(c.query_row(
            "SELECT person_id FROM person_sources WHERE id = ?1",
            params![cand.id],
            |r| r.get::<_, Option<i64>>(0),
        )
        .optional()?
        .flatten())
    })
}

/// Whether the person a source belongs to was moved to Trash so lately that the Undo is still offered.
pub(super) fn is_undo_open<S: Store>(store: &S, cand: &Cand) -> Res<bool> {
    let open = store.undo_open().people;
    Ok(person_of(store, cand)?.is_some_and(|p| open.contains(&p)))
}

/// Send a request. `None`: it was not sent (the sender refused it, or couldn't build it). A request
/// that may have been applied without an answer stops the pass like being offline.
async fn send<W: PeopleWire>(wire: &W, request: &RequestPlan) -> Res<Option<Reply>> {
    match wire.send(request).await {
        Ok(reply) => Ok(Some(reply)),
        Err(WireError::Failed) => Ok(None),
        Err(e) => Err(Stop::from(e)),
    }
}

/// What a reply that isn't a success means for the pass: what stops the whole account stops it; the
/// rest is this item's trouble. Never reads the body for anything.
fn refusal(reply: &Reply) -> Res<Item> {
    match reply.verdict {
        Verdict::RateLimited | Verdict::ApiDisabled | Verdict::Reauth => Err(stop_for(reply)),
        Verdict::InsufficientScope => Err(Stop::Failed(NOT_ALLOWED)),
        _ => Ok(Item::Refused(reply.status)),
    }
}

/// The field a send is about, as a word: a [`Single::word`], a detail kind, or `label`.
pub(super) fn field_word(s: &Send) -> String {
    match s {
        Send::Set(f, _) => f.word().to_string(),
        Send::AddItem { detail, .. } => detail.kind.clone(),
        Send::EditItem { kind, .. } | Send::RemoveItem { kind, .. } => kind.clone(),
        Send::AddLabel(_) | Send::RemoveLabel(_) => crate::people_google::merge::LABEL_KIND.into(),
    }
}

// --- delete -----------------------------------------------------------------------------------------------

/// Whether a delete of the contact as just read (at `version`, and `readable` as a person) may go out,
/// asked under one guard right before it does: the account still sends, and the contact is what PM last
/// agreed with ([`deletes::judge`]). `None`: PM stopped sending for the account while the contact was
/// being read.
#[allow(clippy::too_many_arguments)] // one pass's inputs; a struct would only rename them
pub(super) fn judge_delete<S: Store>(
    store: &S,
    acct: Acct<'_>,
    ctl: &Ctl,
    began: &ListsChoice,
    source_id: i64,
    version: &str,
    readable: bool,
) -> Res<Option<deletes::Verdict>> {
    let judged = store.with(|c| {
        if !choices::still_wanted(c, acct, began)? {
            return Ok(None);
        }
        if !sending_now(c, acct, ctl.scope.as_deref())? {
            return Ok(Some(None));
        }
        let tx = c.unchecked_transaction()?;
        let verdict = deletes::judge(&tx, source_id, version, readable)?;
        tx.commit()?;
        Ok(Some(Some(verdict)))
    })?;
    judged.ok_or(Stop::Stopped)
}

/// Send a waiting `deleteContact`: first a read (a contact Google no longer has needs no delete, and
/// the dev allow-list learns what the contact is in), which must show the contact PM last agreed with
/// or the user is asked instead ([`crate::people::deletes`]), then the delete. On 200 or 404 the source
/// becomes a stripped `ignored` tombstone; on anything else it stays `pending_delete`, tried again
/// on the ladder.
async fn delete_one<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
    began: &ListsChoice,
    cand: &Cand,
) -> Res<Item> {
    let Some(resource) = cand.resource.as_deref() else {
        return Ok(held_back(UNBUILT));
    };
    let Ok(get) = plan::get_person(resource) else {
        return Ok(held_back(UNBUILT));
    };
    let Some(read) = send(wire, &get).await? else {
        return Ok(held_back(UNSENT));
    };
    match read.verdict {
        Verdict::Ok => {
            let fresh = serde_json::from_str::<Value>(&read.body).ok();
            let Some(fresh) = fresh.as_ref().and_then(read_person) else {
                return Ok(held_back(UNREAD));
            };
            if !fresh.deleted {
                // A contact Google gives no version for can't be checked, so it isn't deleted.
                let Some(version) = fresh.etag.as_deref() else {
                    return Ok(held_back(NO_VERSION));
                };
                match judge_delete(store, acct, ctl, began, cand.id, version, true)? {
                    Some(deletes::Verdict::Go) => {}
                    Some(deletes::Verdict::Ask) => return Ok(Item::Asked),
                    // Restored (or switched back on) while the read was out: the delete is cancelled.
                    Some(deletes::Verdict::CalledOff) | None => return Ok(Item::Done),
                }
                let Ok(del) = plan::delete_contact(resource) else {
                    return Ok(held_back(UNBUILT));
                };
                let Some(done) = send(wire, &del).await? else {
                    return Ok(held_back(UNSENT));
                };
                if !matches!(done.verdict, Verdict::Ok | Verdict::Gone) {
                    return refusal(&done);
                }
            }
        }
        Verdict::Gone => {}
        _ => return refusal(&read),
    }
    store.with(|c| confirm_deleted(c, cand.id))?;
    Ok(Item::Done)
}

/// The contact is gone at the provider: its waiting delete is done.
pub(super) fn confirm_deleted(conn: &Connection, source_id: i64) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    // Cancelled while the delete was out: nothing to record (the contact is gone from the provider
    // either way, and the next read leaves the source `linked` to find it so).
    if still(&tx, source_id, STATE_PENDING_DELETE)? {
        sources::confirm_delete(&tx, source_id, &iso_now(&tx)?)?;
    }
    tx.commit()?;
    Ok(())
}

fn still(conn: &Connection, source_id: i64, state: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_sources WHERE id = ?1 AND state = ?2)",
        params![source_id, state],
        |r| r.get(0),
    )?)
}

// --- labels -------------------------------------------------------------------------------------------------

/// Delete the group of a label PM deleted (`contactGroups.delete` with `deleteContacts=false`,
/// always). One Google no longer has is as good as deleted; anything else leaves the delete owed.
async fn delete_group<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    op: &LabelOp,
) -> Res<Item> {
    let group = op.external_id.as_str();
    if let Ok(del) = plan::delete_group(group) {
        // The label came back (Undo) while this pass was on its way here: its group stays.
        if !store.with(|c| outbox::note_delete_out(c, acct, group, true))? {
            return Ok(Item::Done);
        }
        let answer = wire.send(&del).await;
        // Never sent, or turned away, it may be called off again. After a failure of Google's own, or no
        // answer at all, nobody knows.
        let may_be_gone = match &answer {
            Ok(r) => matches!(
                r.verdict,
                Verdict::Ok | Verdict::Gone | Verdict::ServerError
            ),
            Err(e) => *e == WireError::Lost,
        };
        if !may_be_gone {
            store.with(|c| outbox::note_delete_out(c, acct, group, false))?;
        }
        match answer {
            Ok(r) if matches!(r.verdict, Verdict::Ok | Verdict::Gone) => {}
            Ok(r) => return refusal(&r),
            Err(WireError::Failed) => return Ok(held_back(UNSENT)),
            Err(e) => return Err(Stop::from(e)),
        }
    }
    store.with(|c| outbox::drop_label_ops(c, acct, group, Some(OP_DELETE)))?;
    Ok(Item::Done)
}

/// Rename the group of a label PM renamed (`contactGroups.update`, with the group's etag). The name is
/// noted before it goes: should no answer come, a listing that says it is PM's own rename, and not one
/// made at Google that would undo what the user has called the label since.
async fn rename_group<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    op: &LabelOp,
) -> Res<Item> {
    let group = op.external_id.as_str();
    // The label's name now, and the etag of the group as PM last read it.
    let named = store.with(|c| {
        Ok(match op.label_id {
            Some(id) => c
                .query_row(
                    "SELECT l.name, s.etag FROM contact_labels l \
                       JOIN label_sources s ON s.label_id = l.id \
                      WHERE l.id = ?1 AND s.provider = ?2 AND s.account = ?3 \
                        AND s.external_id = ?4",
                    params![id, acct.provider, acct.email, op.external_id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
                )
                .optional()?,
            None => None,
        })
    })?;
    // The label (or its link) is gone: nothing to rename.
    let Some((name, stored)) = named else {
        store.with(|c| outbox::finish_label_op(c, acct, op))?;
        return Ok(Item::Done);
    };
    let (Some(etag), _) = groups::read_version(acct, stored.as_deref()) else {
        return Ok(held_back(UNBUILT));
    };
    let Ok(rename) = plan::rename_group(&op.external_id, &etag, &name) else {
        return Ok(held_back(UNBUILT));
    };
    let again = store.with(|c| outbox::note_rename_sent(c, acct, group, &name))?;
    let reply = send(wire, &rename).await?;
    // Turned away, this one never happened; an earlier one like it may have. After a failure of Google's
    // own nobody knows.
    let status = reply.as_ref().map(|r| r.verdict);
    if !again && !matches!(status, Some(Verdict::Ok | Verdict::ServerError)) {
        store.with(|c| outbox::forget_rename_sent(c, acct, group, Some(&name)))?;
    }
    let Some(reply) = reply else {
        return Ok(held_back(UNSENT));
    };
    match reply.verdict {
        Verdict::Ok => {
            let group = serde_json::from_str::<Value>(&reply.body).unwrap_or_default();
            let version = made_version(acct, &group, &name);
            store.with(|c| {
                let tx = c.unchecked_transaction()?;
                tx.execute(
                    "UPDATE label_sources SET etag = ?4 \
                      WHERE provider = ?1 AND account = ?2 AND external_id = ?3",
                    params![acct.provider, acct.email, op.external_id, version],
                )?;
                // Renamed once more while this was out, it is still owed the later name.
                match op
                    .label_id
                    .map(|id| groups::label_name(&tx, id))
                    .transpose()?
                {
                    Some(Some(now)) => {
                        groups::settle_rename(&tx, acct, &op.external_id, &now, &name)?;
                    }
                    _ => outbox::finish_label_op(&tx, acct, op)?,
                }
                Ok(tx.commit()?)
            })?;
            Ok(Item::Done)
        }
        // The group is gone in Google: the read notes it, and the user decides.
        Verdict::Gone => {
            store.with(|c| outbox::drop_label_ops(c, acct, group, Some(OP_RENAME)))?;
            Ok(Item::Done)
        }
        // Google changed the group meanwhile: its version is read next, and PM's rename is moot.
        Verdict::Conflict => Ok(Item::Refused(reply.status)),
        _ => refusal(&reply),
    }
}

/// Make the Google groups for labels that have none yet (`contactGroups.create`), and record each
/// in `label_sources`. Returns the names whose group could not be made now: the send leaves them out
/// and the person stays marked.
///
/// The label may be renamed or deleted while the request is out, and the answer may never come, so what was
/// asked for is noted before it goes, by the label ([`outbox::OP_MAKE`]): the group is that label's
/// whatever it is called by then, whether the answer says so or the next listing does
/// ([`groups::apply_groups`]).
async fn make_groups<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    began: &ListsChoice,
    names: &[String],
    groups: &mut BTreeMap<String, String>,
    report: &mut Report,
) -> Res<Vec<String>> {
    let mut failed = Vec::new();
    for name in names {
        still_wanted(store, acct, began)?;
        let asked = store.with(|c| {
            let Some(label) = groups::label_by_key(c, &fold_key(name))? else {
                return Ok(None);
            };
            if !outbox::may_make_group(c, acct, label, name)? {
                return Ok(None);
            }
            let again = outbox::group_asked_for(c, acct, &fold_key(name))?.is_some();
            outbox::note_group_asked(c, acct, label, name)?;
            Ok(Some((label, again)))
        })?;
        let Some((label, again)) = asked else {
            failed.push(name.clone());
            continue;
        };
        let reply = send(wire, &plan::create_group(name)).await?;
        if reply.as_ref().is_none_or(|r| r.verdict != Verdict::Ok) {
            failed.push(name.clone());
            // Turned away, nothing was made, unless it was asked for before: a name Google already has is
            // that one, and the read finds it. After a failure of Google's own nobody knows.
            let status = reply.as_ref().map(|r| r.verdict);
            if !again && status != Some(Verdict::ServerError) {
                store.with(|c| outbox::forget_group_asked(c, acct, label))?;
            }
            // (`refusal` stops the whole pass for what stops the account; the rest is this label's.)
            match reply {
                Some(reply) => {
                    if let Item::Refused(code) = refusal(&reply)? {
                        report.refused = Some(code);
                    }
                }
                None => {
                    held_back(UNSENT);
                }
            }
            continue;
        }
        let Some(reply) = reply else { continue };
        let made = serde_json::from_str::<Value>(&reply.body)
            .ok()
            .and_then(|g| {
                let resource = g.get("resourceName")?.as_str()?.to_string();
                let version = made_version(acct, &g, name);
                plan::is_group_resource(&resource).then_some((resource, version))
            });
        let Some((resource, version)) = made else {
            held_back(UNREAD);
            failed.push(name.clone());
            continue;
        };
        if store.with(|c| link_made_group(c, acct, label, name, &resource, version.as_deref()))? {
            groups.insert(fold_key(name), resource);
        } else {
            failed.push(name.clone());
        }
    }
    if !names.is_empty() {
        // The contact is sent next, and it names these groups.
        still_wanted(store, acct, began)?;
    }
    Ok(failed)
}

/// What is stored of a group Google has just made or renamed, as its answer has it: the version, and the
/// name (the one PM `sent`, if the answer leaves it out).
fn made_version(acct: Acct, group: &Value, sent: &str) -> Option<String> {
    let text = |key: &str| group.get(key).and_then(Value::as_str);
    let name = clean_text(text("name").unwrap_or(sent));
    groups::stored_version(acct, text("etag"), &name, None)
}

/// Google made the group a label was asked one for, as `name`. Renamed since, the label owes the group its
/// new name; deleted since, the group goes too, and it is `false`.
fn link_made_group(
    conn: &Connection,
    acct: Acct,
    label: i64,
    name: &str,
    resource: &str,
    version: Option<&str>,
) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    outbox::forget_group_asked(&tx, acct, label)?;
    let called = groups::label_name(&tx, label)?;
    if let Some(called) = &called {
        tx.execute(
            "INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
             VALUES (?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT(label_id, provider, account) DO UPDATE SET \
                 external_id = excluded.external_id, etag = excluded.etag",
            params![label, acct.provider, acct.email, resource, version],
        )?;
        if called != name {
            outbox::queue_label_rename_for(&tx, label, acct, name)?;
        }
    } else {
        outbox::queue_group_delete(&tx, acct, resource)?;
    }
    tx.commit()?;
    Ok(called.is_some())
}

/// Whether a label has a link on this account that means "keep it in PM only": never sent.
fn kept_in_pm_only(conn: &Connection, acct: Acct, key: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM label_sources s JOIN contact_labels l ON l.id = s.label_id \
          WHERE s.provider = ?1 AND s.account = ?2 AND s.external_id IS NULL AND l.name_key = ?3)",
        params![acct.provider, acct.email, key],
        |r| r.get(0),
    )?)
}

// --- update -------------------------------------------------------------------------------------------------

/// A freshly read contact, merged into PM.
pub(super) struct Taken {
    pub(super) person_id: i64,
    pub(super) merged: Merged,
    /// The mark's value when the merge ran: a mark later than this was made while the request was out.
    stamp: String,
}

/// What the merge of a fresh contact left to send.
struct Stage {
    taken: Taken,
    /// This account's groups, by folded label name.
    groups: BTreeMap<String, String>,
    /// Labels PM carries that have no group yet.
    need_groups: Vec<String>,
    /// What to send: the merge's sends, less PM-only fields and labels PM keeps to itself.
    sends: Vec<Send>,
    /// PM's name for them, when it is one text Google is owed: the merge doesn't compare those ([`one_name`]).
    name: Option<OneName>,
    /// The merge left the labels out ([`groups::LabelMap::off`]), so the reply agrees nothing about them.
    lists_off: bool,
}

/// What came of merging a fresh contact ([`take_in`]).
pub(super) enum Took<T> {
    /// It is merged, and this is left to send.
    In(T),
    /// The source is no longer one to send for: it changed state, or the person went to Trash.
    Nobody,
    /// PM can't take what the contact says now (the person has no room for more): nothing was changed, and
    /// nothing can be sent over what PM couldn't take in.
    NoRoom,
}

/// Merge a contact just read into PM on a savepoint of its own ([`apply::merge_for_send`]). `None`: PM
/// can't take it, which is this one person's trouble, as it is when a listing brings it.
pub(super) fn merge_or_leave(
    tx: &Connection,
    ctx: &mut Ctx<'_>,
    m: &Mapped,
    person_id: i64,
    row: matching::SourceRow,
) -> Result<Option<Merged>> {
    tx.execute_batch("SAVEPOINT pm_send")?;
    let merged = apply::merge_for_send(tx, ctx, m, person_id, row).ok();
    tx.execute_batch(if merged.is_some() {
        "RELEASE pm_send"
    } else {
        "ROLLBACK TO pm_send; RELEASE pm_send"
    })?;
    Ok(merged)
}

/// Merge a freshly read contact into PM, its lists read by `labels`, in the caller's transaction.
pub(super) fn take_in(
    tx: &Connection,
    acct: Acct,
    source_id: i64,
    m: &Mapped,
    labels: &groups::LabelMap,
) -> Result<Took<Taken>> {
    let Some(row) = matching::source_by_row(tx, source_id)? else {
        return Ok(Took::Nobody);
    };
    let Some(person_id) = row.person_id else {
        return Ok(Took::Nobody);
    };
    let live: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM people WHERE id = ?1 AND trashed_at IS NULL)",
        params![person_id],
        |r| r.get(0),
    )?;
    if row.state != STATE_LINKED || !live {
        return Ok(Took::Nobody);
    }
    // The moment this read of PM is taken, written onto the mark itself: a PM edit after it is
    // marked strictly later (`outbox::mark_dirty`), so the send that follows can tell an edit made
    // while its request was out from the one it is sending.
    let now = iso_now(tx)?;
    let prior: Option<String> = tx.query_row(
        "SELECT dirty_at FROM person_sources WHERE id = ?1",
        params![source_id],
        |r| r.get(0),
    )?;
    let stamp = match prior {
        Some(p) if p >= now => p,
        _ => now,
    };
    tx.execute(
        "UPDATE person_sources SET dirty_at = ?2 WHERE id = ?1 AND dirty_at IS NOT NULL",
        params![source_id, stamp],
    )?;
    let mut ctx = Ctx {
        acct,
        now: stamp.clone(),
        labels: labels.clone(),
        stats: Stats::default(),
        seen: HashSet::new(),
        seen_names: HashSet::new(),
    };
    Ok(match merge_or_leave(tx, &mut ctx, m, person_id, row)? {
        Some(merged) => Took::In(Taken {
            person_id,
            merged,
            stamp,
        }),
        None => Took::NoRoom,
    })
}

/// PM's name for someone who has no name parts and has been renamed since they were linked. `None` for
/// everybody else, for a name the user is being asked about, and for someone PM now has no name for and
/// shows by an email or a number: that is no name to give them at Google.
fn one_name(conn: &Connection, source_id: i64, person_id: i64) -> Result<Option<OneName>> {
    let former = outbox::former_names(conn, source_id)?;
    if former.is_empty() {
        return Ok(None);
    }
    let pm = apply::load_pm(conn, person_id, None)?.card;
    let typed = !people::display_follows_parts(conn, person_id)?;
    let mut details = pm.details.iter();
    let is_an_address =
        details.any(|d| matches!(d.kind.as_str(), "email" | "phone") && d.value == pm.display_name);
    let open: Option<String> = conn.query_row(
        "SELECT conflicts FROM person_sources WHERE id = ?1",
        params![source_id],
        |r| r.get(0),
    )?;
    let open: Vec<Conflict> = open
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let asked = open.iter().any(|c| {
        Single::from_word(&c.field)
            .is_some_and(|f| !matches!(f, Single::BornOn | Single::Notes | Single::Starred))
    });
    if !apply::no_parts(&pm) || asked || (!typed && is_an_address) {
        return Ok(None);
    }
    Ok(Some(OneName {
        now: pm.display_name,
        former,
        typed,
    }))
}

/// [`take_in`] for a Google contact, in one transaction, and what is left to send of it.
fn merge_stage(conn: &Connection, acct: Acct, source_id: i64, m: &Mapped) -> Result<Took<Stage>> {
    let tx = conn.unchecked_transaction()?;
    let labels = groups::label_map(&tx, acct)?;
    let taken = match take_in(&tx, acct, source_id, m, &labels)? {
        Took::In(taken) => taken,
        Took::Nobody => return Ok(Took::Nobody),
        Took::NoRoom => return Ok(Took::NoRoom),
    };
    let pm_only = outbox::pm_only_fields(&tx, source_id)?;
    let groups: BTreeMap<String, String> = labels
        .names
        .iter()
        .map(|(resource, name)| (fold_key(name), resource.clone()))
        .collect();
    let mut sends: Vec<Send> = Vec::new();
    let mut need_groups: Vec<String> = Vec::new();
    // Lists left alone, or only copied: PM changes no contact's memberships.
    let sends_lists = contacts_accounts::sends_lists_for(&tx, acct)?;
    // A note PM keeps cut short, once the user has said PM's copy stays in PM, isn't asked about again.
    let kept = match m.card.as_ref() {
        Some(card) => kept_in_pm(
            &tx,
            source_id,
            taken.person_id,
            &taken.merged.send,
            card,
            m.starred,
        )?,
        None => Vec::new(),
    };
    for (at, s) in taken.merged.send.iter().enumerate() {
        if kept.get(at) == Some(&true) {
            continue;
        }
        if !sends_lists && matches!(s, Send::AddLabel(_) | Send::RemoveLabel(_)) {
            continue;
        }
        if pm_only.contains(&field_word(s)) {
            continue;
        }
        match s {
            Send::AddLabel(name) => {
                let key = fold_key(name);
                if groups.contains_key(&key) {
                    sends.push(s.clone());
                } else if !kept_in_pm_only(&tx, acct, &key)? {
                    if !need_groups.contains(name) {
                        need_groups.push(name.clone());
                    }
                    sends.push(s.clone());
                }
            }
            // A label with no group in Google has nothing to take the contact out of.
            Send::RemoveLabel(name) => {
                if groups.contains_key(&fold_key(name)) {
                    sends.push(s.clone());
                }
            }
            _ => sends.push(s.clone()),
        }
    }
    let name = one_name(&tx, source_id, taken.person_id)?;
    tx.commit()?;
    Ok(Took::In(Stage {
        taken,
        groups,
        need_groups,
        sends,
        name,
        lists_off: labels.off,
    }))
}

/// After a contact was read and merged (and, when something was sent, written): clear the mark, unless
/// PM changed the person meanwhile or something is still waiting (`leftover`), when it stays for the next
/// pass; and pair the rows of the changes that went (`went`) with the items they are now ([`pairs`]).
///
/// Every row is paired for itself. One whose change went is the new item from here on, whatever else of
/// the person didn't go (some things never do: a second nickname has no place in iCloud) and whatever PM
/// has made of it since: left on the item it was, it would be taken for that one the day another detail
/// says the same, and PM would change or remove what nobody touched. One whose change didn't go keeps
/// the item it is an edit of: sent later, it is that edit, and an open conflict finds PM's row by it.
pub(super) fn settle(
    conn: &Connection,
    source_id: i64,
    taken: &Taken,
    leftover: bool,
    went: &[Send],
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    settle_in(&tx, source_id, taken, leftover, went)?;
    tx.commit()?;
    Ok(())
}

/// [`settle`] in the caller's transaction. Returns whether PM changed the person since the merge.
pub(super) fn settle_in(
    tx: &Connection,
    source_id: i64,
    taken: &Taken,
    leftover: bool,
    went: &[Send],
) -> Result<bool> {
    let meanwhile: bool = tx.query_row(
        "SELECT COALESCE(dirty_at > ?2, 0) FROM person_sources WHERE id = ?1",
        params![source_id, taken.stamp],
        |r| r.get(0),
    )?;
    if !meanwhile && !leftover {
        tx.execute(
            "UPDATE person_sources SET dirty_at = NULL WHERE id = ?1",
            params![source_id],
        )?;
    }
    let items = taken.merged.items_of(went);
    pairs::went(tx, taken.person_id, source_id, items)?;
    Ok(meanwhile)
}

/// The source's contact is not in Google (any more): `gone`, exactly as for a deleted entry. The
/// person keeps every edit and the record asks what to do.
pub(super) fn mark_gone(conn: &Connection, source_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE person_sources SET state = ?2, dirty_at = NULL, synced_at = ?3 \
          WHERE id = ?1 AND state = ?4",
        params![source_id, STATE_GONE, iso_now(conn)?, STATE_LINKED],
    )?;
    Ok(())
}

/// Which of `sends` the user has already said stay in PM, by place: each was asked about because it
/// couldn't be written, and both sides say what they said then.
pub(super) fn kept_in_pm(
    conn: &Connection,
    source_id: i64,
    person_id: i64,
    sends: &[Send],
    theirs: &Card,
    starred: bool,
) -> Result<Vec<bool>> {
    let kept = outbox::kept_in_pm(conn, source_id)?;
    if kept.is_empty() {
        return Ok(vec![false; sends.len()]);
    }
    let pm_notes = notes_of(conn, person_id)?;
    Ok(among_kept(&kept, sends, &pm_notes, theirs, starred))
}

/// [`kept_in_pm`], with what the user has said (`kept`) and PM's note read already.
pub(super) fn among_kept(
    kept: &[Conflict],
    sends: &[Send],
    pm_notes: &str,
    theirs: &Card,
    starred: bool,
) -> Vec<bool> {
    questions(sends, pm_notes, theirs, starred, "")
        .iter()
        .map(|q| kept.iter().any(|k| k.same_question(q)))
        .collect()
}

/// Open a conflict for each change PM could not write (Google moved the contact under it twice, or
/// a note PM keeps cut short would have lost the tail of Google's): the user picks, nothing is
/// overwritten. Each is shown once: one already open for the same field or item is left alone.
/// `unwritable` says the change can't be written at all, rather than that the contact kept moving.
pub(super) fn raise_conflicts(
    conn: &Connection,
    source_id: i64,
    person_id: i64,
    sends: &[Send],
    google: &Mapped,
    unwritable: bool,
) -> Result<()> {
    let Some(card) = google.card.as_ref() else {
        return Ok(());
    };
    let pm_notes = notes_of(conn, person_id)?;
    let now = iso_now(conn)?;
    let mut fresh = questions(sends, &pm_notes, card, google.starred, &now);
    for q in &mut fresh {
        q.unwritable = unwritable;
    }
    if fresh.is_empty() {
        return Ok(());
    }
    open_conflicts(conn, source_id, fresh)
}

/// The question each of `sends` would be, against what the provider's contact says.
fn questions(
    sends: &[Send],
    pm_notes: &str,
    card: &Card,
    starred: bool,
    now: &str,
) -> Vec<Conflict> {
    let text = |v: &Option<String>| v.as_ref().map_or(Value::Null, |s| json!(s));
    let item_of = |kind: &str, key: &str, nth: usize| -> Value {
        card.details
            .iter()
            .filter(|d| d.kind == kind && value_key(&d.kind, &d.value, d.parts.as_ref()) == key)
            .nth(nth)
            .and_then(|d| serde_json::to_value(d).ok())
            .unwrap_or(Value::Null)
    };
    let mut fresh: Vec<Conflict> = Vec::new();
    for s in sends {
        let (field, item_key, pm, theirs) = match s {
            Send::Set(single, v) => {
                let theirs = match single {
                    Single::Notes => json!(card.notes),
                    other => text(&other.get(card, starred)),
                };
                let mine = match single {
                    Single::Notes => json!(pm_notes),
                    _ => text(v),
                };
                (single.word().to_string(), None, mine, theirs)
            }
            Send::AddItem { detail, .. } => (
                detail.kind.clone(),
                Some(value_key(
                    &detail.kind,
                    &detail.value,
                    detail.parts.as_ref(),
                )),
                serde_json::to_value(detail).unwrap_or(Value::Null),
                Value::Null,
            ),
            Send::EditItem {
                kind,
                google_key,
                nth,
                to,
                ..
            } => (
                kind.clone(),
                Some(google_key.clone()),
                serde_json::to_value(to).unwrap_or(Value::Null),
                item_of(kind, google_key, *nth),
            ),
            Send::RemoveItem {
                kind,
                google_key,
                nth,
            } => (
                kind.clone(),
                Some(google_key.clone()),
                Value::Null,
                item_of(kind, google_key, *nth),
            ),
            Send::AddLabel(name) => (
                crate::people_google::merge::LABEL_KIND.to_string(),
                Some(fold_key(name)),
                json!({ "kind": "label", "value": name }),
                Value::Null,
            ),
            Send::RemoveLabel(name) => (
                crate::people_google::merge::LABEL_KIND.to_string(),
                Some(fold_key(name)),
                Value::Null,
                json!({ "kind": "label", "value": name }),
            ),
        };
        fresh.push(Conflict {
            field,
            item_key,
            attribute: None,
            pm,
            google: theirs,
            seen_at: now.to_string(),
            unwritable: false,
        });
    }
    fresh
}

/// Add `fresh` to a link's open conflicts.
fn open_conflicts(conn: &Connection, source_id: i64, fresh: Vec<Conflict>) -> Result<()> {
    let held: Option<String> = conn.query_row(
        "SELECT conflicts FROM person_sources WHERE id = ?1",
        params![source_id],
        |r| r.get(0),
    )?;
    let mut all: Vec<Conflict> = held
        .as_deref()
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or_default();
    for c in fresh {
        let open = all
            .iter()
            .any(|o| o.field == c.field && o.item_key == c.item_key && o.attribute == c.attribute);
        if !open {
            all.push(c);
        }
    }
    conn.execute(
        "UPDATE person_sources SET conflicts = ?2 WHERE id = ?1",
        params![source_id, serde_json::to_string(&all).unwrap_or_default()],
    )?;
    Ok(())
}

/// PM's note for a person (for a notes conflict).
fn notes_of(conn: &Connection, person_id: i64) -> Result<String> {
    Ok(conn
        .query_row(
            "SELECT notes FROM people WHERE id = ?1",
            params![person_id],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or_default())
}

/// An update taken apart: Google refused it whole, so its fields go one request each. One value Google
/// can't take then holds back its own field, not everything else PM changed on the contact.
struct Apart {
    /// The HTTP number the whole update was refused with.
    whole: u16,
    /// Google's fields that have been sent, taken or not.
    tried: Vec<&'static str>,
    went: bool,
    /// The fields Google refused on their own, and the number for each.
    refused: Vec<(&'static str, u16)>,
}

/// One field's turn ([`Apart::next`]).
struct Turn {
    /// The field to send now. `None`: every field owed has been tried.
    now: Option<&'static str>,
    /// Another field waits for its own turn.
    more: bool,
    /// The fields tried already that are owed all the same.
    owed: Vec<&'static str>,
    /// Something of the kinds sent now, or something that can't be built, stays behind.
    behind: bool,
}

impl Apart {
    /// Leave in `stage` only the first field not tried yet.
    fn next(&self, resource: &str, fresh: &Value, stage: &mut Stage) -> Turn {
        let mut behind = false;
        let mut fields: Vec<Option<&'static str>> = Vec::new();
        for s in &stage.sends {
            let alone = plan::update_contact_as(
                &UpdateInput {
                    resource,
                    fresh,
                    send: std::slice::from_ref(s),
                    groups: &stage.groups,
                },
                None,
            );
            // One that can't be built alone couldn't be built with the rest either: it waits.
            behind |= alone.is_err();
            let alone = alone.ok().flatten();
            fields.push(alone.and_then(|r| plan::fields_of(&r).first().copied()));
        }
        let name = stage.name.as_ref().map(|_| "names");
        let (owed, open): (Vec<_>, Vec<_>) = fields
            .iter()
            .copied()
            .flatten()
            .chain(name)
            .partition(|f| self.tried.contains(f));
        let now = open.first().copied();
        let mut kept: Vec<Send> = Vec::new();
        let mut left: Vec<String> = Vec::new();
        for (s, field) in std::mem::take(&mut stage.sends).into_iter().zip(&fields) {
            if now.is_some() && *field == now {
                kept.push(s);
            } else if field.is_some() {
                left.push(field_word(&s));
            }
        }
        behind |= kept.iter().any(|s| left.contains(&field_word(s)));
        stage.sends = kept;
        if now != name {
            stage.name = None;
        }
        Turn {
            now,
            more: open.iter().any(|f| Some(*f) != now),
            owed,
            behind,
        }
    }

    /// How the contact ended, with the fields in `owed` tried and still not at Google. One that is
    /// there after all, whatever Google answered, is not reported.
    fn end(&self, report: &mut Report, owed: &[&'static str], behind: bool) -> Item {
        let mut last = None;
        for (field, status) in self.refused.iter().filter(|(f, _)| owed.contains(f)) {
            note_refused(report, *status, &[*field]);
            last = Some(*status);
        }
        match last {
            Some(code) if !self.went => {
                report.apart_in_vain = true;
                Item::Refused(code)
            }
            Some(_) => Item::Partial,
            None if owed.is_empty() && !behind => Item::Done,
            None if self.went => Item::Partial,
            None => Item::Failed,
        }
    }

    /// The contact is left where it is: the user has stopped it since. What wasn't sent stays marked.
    fn stopped(&self) -> Item {
        if self.went {
            Item::Done
        } else {
            Item::Refused(self.whole)
        }
    }
}

/// Whether Google's refusal may be about one value in the update: a request it calls wrong, or an error
/// of its own over it (500). Any other 5xx is Google being unwell, whatever is sent.
fn may_be_one_value(reply: &Reply) -> bool {
    matches!(reply.verdict, Verdict::BadRequest) || reply.status == 500
}

/// Note what Google didn't take, for the log and for the account's sentence.
fn note_refused(report: &mut Report, status: u16, fields: &[&'static str]) {
    report.refused = Some(status);
    eprintln!("contacts: not taken ({status}): {}", fields.join(", "));
    for words in fields.iter().map(|f| plan::field_words(f)) {
        if !report.refused_fields.contains(&words) {
            report.refused_fields.push(words);
        }
    }
}

/// Send what PM changed on one linked contact.
async fn update_one<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
    began: &ListsChoice,
    cand: &Cand,
    report: &mut Report,
) -> Res<Item> {
    let Some(resource) = cand.resource.clone() else {
        return Ok(held_back(UNBUILT));
    };
    // Re-read once after a stale etag or an item that moved: a second time is a conflict.
    let mut reread = false;
    // Once Google has refused it whole, it goes a field at a time.
    let mut apart: Option<Apart> = None;
    // Google's reply to the field before: the contact as it is now, with its new version.
    let mut replied: Option<Reply> = None;
    // Labels whose group Google would not make: asked for once.
    let mut no_group: Vec<String> = Vec::new();
    'again: loop {
        if let Some(apart) = &apart {
            // The same questions [`run`] asks before each send.
            if !may_send(store, acct, ctl, began)? || is_held_now(store, cand)? {
                return Ok(apart.stopped());
            }
        }
        let read = match replied.take() {
            Some(reply) => reply,
            None => {
                let Ok(get) = plan::get_person(&resource) else {
                    return Ok(held_back(UNBUILT));
                };
                match send(wire, &get).await? {
                    Some(read) => read,
                    None => return Ok(held_back(UNSENT)),
                }
            }
        };
        match read.verdict {
            Verdict::Ok => {}
            Verdict::Gone => {
                store.with(|c| mark_gone(c, cand.id))?;
                return Ok(Item::Done);
            }
            _ => return refusal(&read),
        }
        let Ok(fresh) = serde_json::from_str::<Value>(&read.body) else {
            return Ok(held_back(UNREAD));
        };
        let Some(mapped) = read_person(&fresh) else {
            return Ok(held_back(UNREAD));
        };
        if mapped.deleted {
            store.with(|c| mark_gone(c, cand.id))?;
            return Ok(Item::Done);
        }
        if mapped.card.is_none() {
            // Nothing to call it by: PM's change would go over what PM can't take in.
            store.with(|c| unreadable::note(c, cand.id))?;
            return Ok(Item::Asked);
        }
        // Asked under the guard the merge runs in: merged by another Lists choice than the one its
        // groups were read (or left) by, a contact could lose a label to a list that only moved.
        let stage = store.with(|c| {
            Ok(if choices::still_wanted(c, acct, began)? {
                Some(merge_stage(c, acct, cand.id, &mapped)?)
            } else {
                None
            })
        })?;
        let mut stage = match stage.ok_or(Stop::Stopped)? {
            Took::In(stage) => stage,
            Took::Nobody => return Ok(Item::Done),
            Took::NoRoom => return Ok(held_back(NOT_TAKEN)),
        };

        stage.name = stage.name.filter(|name| name.is_owed(&fresh));

        // Groups for labels that have none yet, made before the contact is told about them.
        let mut need = std::mem::take(&mut stage.need_groups);
        let mut failed: Vec<String> = no_group.clone();
        failed.retain(|n| need.contains(n));
        need.retain(|n| !failed.contains(n));
        let refused =
            make_groups(store, wire, acct, began, &need, &mut stage.groups, report).await?;
        no_group.extend(refused.iter().cloned());
        failed.extend(refused);
        let mut leftover = !failed.is_empty();
        stage
            .sends
            .retain(|s| !matches!(s, Send::AddLabel(n) if failed.contains(n)));

        // Other fields of a contact taken apart: owed too, but nothing of what goes now.
        let (mut more, mut owed) = (false, Vec::new());
        if let Some(apart) = &apart {
            let turn = apart.next(&resource, &fresh, &mut stage);
            leftover |= turn.behind;
            (more, owed) = (turn.more, turn.owed);
            if turn.now.is_none() {
                let still = leftover || !owed.is_empty();
                store.with(|c| settle(c, cand.id, &stage.taken, still, &[]))?;
                return Ok(apart.end(report, &owed, leftover));
            }
        }
        let elsewhere = more || !owed.is_empty();

        let planned = loop {
            let input = UpdateInput {
                resource: &resource,
                fresh: &fresh,
                send: &stage.sends,
                groups: &stage.groups,
            };
            match plan::update_contact_as(&input, stage.name.as_ref()) {
                Ok(planned) => break planned,
                // PM keeps a cut copy of a long note: writing it back would lose Google's tail.
                Err(PlanError::NotesTooLong { at }) => {
                    let dropped = stage.sends.remove(at);
                    let person = stage.taken.person_id;
                    store
                        .with(|c| raise_conflicts(c, cand.id, person, &[dropped], &mapped, true))?;
                }
                Err(PlanError::ItemMissing { at }) => {
                    if !reread {
                        reread = true;
                        continue 'again;
                    }
                    stage.sends.remove(at);
                    leftover = true;
                }
                Err(PlanError::UnknownLabel) => {
                    stage.sends.retain(|s| !matches!(s, Send::AddLabel(_)));
                    leftover = true;
                }
                Err(PlanError::MissingEtag) => return Ok(held_back(NO_VERSION)),
                Err(_) => return Ok(held_back(UNBUILT)),
            }
        };

        let Some(request) = planned else {
            leftover |= elsewhere;
            store.with(|c| settle(c, cand.id, &stage.taken, leftover, &[]))?;
            // Nothing could be sent and something is still owed: the account backs off its ladder
            // rather than reading the contact again every tick.
            return Ok(if leftover { Item::Failed } else { Item::Done });
        };
        let sent_fields: Vec<String> = stage.sends.iter().map(field_word).collect();
        let fields = plan::fields_of(&request);
        let meant = read_person(&plan::once_updated(&fresh, &request));
        store.with(|c| note_sent(c, acct, cand.id, meant.as_ref(), stage.lists_off))?;
        let answer = wire.send(&request).await;
        // Never sent, or turned away, it never happened. After a failure of Google's own, or no answer at
        // all, nobody knows until the contact is read.
        let may_be_there = match &answer {
            Ok(r) => matches!(r.verdict, Verdict::Ok | Verdict::ServerError),
            Err(e) => *e == WireError::Lost,
        };
        if !may_be_there {
            store.with(|c| outbound_icloud::nothing_went(c, cand.id, stage.lists_off))?;
        }
        let reply = match answer {
            Ok(reply) => reply,
            Err(WireError::Failed) => return Ok(held_back(UNSENT)),
            Err(e) => return Err(Stop::from(e)),
        };
        match reply.verdict {
            Verdict::Ok => {
                let Ok(body) = parse_json(&reply.body) else {
                    return Ok(held_back(UNREAD));
                };
                let Some(after) = read_person(&body) else {
                    return Ok(held_back(UNREAD));
                };
                store.with(|c| {
                    let owes = Owes {
                        these: leftover,
                        others: elsewhere,
                    };
                    record_reply(c, acct, cand.id, &stage, &after, &sent_fields, owes)
                })?;
                if let Some(apart) = &mut apart {
                    apart.went = true;
                    apart.tried.extend(fields);
                    if more {
                        reread = false;
                        replied = Some(reply);
                        continue 'again;
                    }
                    return Ok(apart.end(report, &owed, leftover));
                }
                return Ok(if leftover { Item::Partial } else { Item::Done });
            }
            Verdict::Conflict => {
                if !reread {
                    reread = true;
                    continue 'again;
                }
                // Nothing to ask about a whole name: it waits for another pass.
                leftover |= stage.name.is_some() || elsewhere;
                let person = stage.taken.person_id;
                store
                    .with(|c| raise_conflicts(c, cand.id, person, &stage.sends, &mapped, false))?;
                store.with(|c| settle(c, cand.id, &stage.taken, leftover, &[]))?;
                return Ok(if leftover { Item::Failed } else { Item::Done });
            }
            Verdict::Gone => {
                store.with(|c| mark_gone(c, cand.id))?;
                return Ok(Item::Done);
            }
            _ if !may_be_one_value(&reply) => return refusal(&reply),
            _ => match &mut apart {
                None if fields.len() > 1 && !report.apart_in_vain => {
                    // Read again first: after an error of its own, Google may have taken it.
                    apart = Some(Apart {
                        whole: reply.status,
                        tried: Vec::new(),
                        went: false,
                        refused: Vec::new(),
                    });
                }
                None => {
                    note_refused(report, reply.status, &fields);
                    return refusal(&reply);
                }
                Some(apart) => {
                    apart
                        .refused
                        .extend(fields.iter().map(|f| (*f, reply.status)));
                    apart.tried.extend(&fields);
                    if !more {
                        owed.extend(fields);
                        return Ok(apart.end(report, &owed, leftover));
                    }
                }
            },
        }
        reread = false;
    }
}

/// Note what a contact says if the update about to go reaches it (`meant`), beside what was agreed before:
/// should no answer come, that tells PM's own change from one made at Google ([`Snap::sent`]). `lists_off`: it
/// says nothing of the labels.
fn note_sent(
    conn: &Connection,
    acct: Acct,
    source_id: i64,
    meant: Option<&Mapped>,
    lists_off: bool,
) -> Result<()> {
    let labels = groups::LabelMap {
        off: lists_off,
        ..groups::label_map(conn, acct)?
    };
    let prior = matching::source_by_row(conn, source_id)?.and_then(|r| r.snapshot);
    let prior = prior.as_deref();
    let put = meant.and_then(|m| apply::snapshot_of(&labels, m, prior));
    let (Some(agreed), Some(mut put)) = (prior.and_then(Snap::parse), put) else {
        return Ok(());
    };
    let names = std::mem::take(&mut put.card.labels);
    let noted = Snap {
        sent_labels: if lists_off {
            put.sent_labels
        } else {
            Some(names)
        },
        sent_starred: Some(put.starred),
        sent: Some(put.card),
        ..agreed
    };
    conn.execute(
        "UPDATE person_sources SET snapshot = ?2 WHERE id = ?1 AND state = ?3",
        params![source_id, noted.to_json(), STATE_LINKED],
    )?;
    Ok(())
}

/// What a contact still owes once an update has gone.
#[derive(Clone, Copy)]
struct Owes {
    /// Something of the kinds that were sent.
    these: bool,
    /// Other fields, which weren't in the request.
    others: bool,
}

/// Take Google's reply to an update in (R3: the snapshot comes only from Google's answer), settle the
/// mark and the pairing, and note any field Google did not keep.
fn record_reply(
    conn: &Connection,
    acct: Acct,
    source_id: i64,
    stage: &Stage,
    after: &Mapped,
    sent_fields: &[String],
    owes: Owes,
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let now = iso_now(&tx)?;
    let mut labels = groups::label_map(&tx, acct)?;
    // Lists kept in sync again while the request was out: this contact's weren't merged, so what the
    // reply says of them isn't agreed, and the full read that is owed compares them.
    labels.off |= stage.lists_off;
    let prior: Option<String> = tx
        .query_row(
            "SELECT snapshot FROM person_sources WHERE id = ?1",
            params![source_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let (version, snapshot) = apply::reply_kept(acct, &labels, after, prior.as_deref());
    tx.execute(
        "UPDATE person_sources SET external_id = ?2, etag = ?3, snapshot = ?4, synced_at = ?5 \
          WHERE id = ?1",
        params![source_id, after.resource_name, version, snapshot, now],
    )?;
    let meanwhile = settle_in(
        &tx,
        source_id,
        &stage.taken,
        owes.these || owes.others,
        &stage.sends,
    )?;
    if let Some(name) = &stage.name {
        // Google has PM's name for them: should it say one of the earlier ones again, somebody there chose it.
        outbox::forget_former_names(&tx, source_id, &name.former)?;
    }
    // "Google didn't keep it" is judged per kind of field, so it is only said when PM and the reply
    // can differ for no other reason: nothing of it was left unsent, PM didn't change meanwhile, and no
    // conflict holds another item of the same kind. Otherwise a kind would turn PM-only for good
    // over an item that was never sent.
    let open_conflicts: bool = tx.query_row(
        "SELECT conflicts IS NOT NULL FROM person_sources WHERE id = ?1",
        params![source_id],
        |r| r.get(0),
    )?;
    if !owes.these && !meanwhile && !open_conflicts {
        let person = stage.taken.person_id;
        let unkept: Vec<String> =
            apply::unkept_fields(&tx, person, source_id, after, &labels, &now)?
                .into_iter()
                .filter(|f| sent_fields.contains(f))
                .collect();
        if !unkept.is_empty() {
            outbox::add_pm_only(&tx, source_id, &unkept)?;
        }
    }
    tx.commit()?;
    Ok(())
}

// --- create -------------------------------------------------------------------------------------------------

/// What a create is built from.
struct Prep {
    card: Card,
    /// The person's details that go with it, and the item each is there.
    items: Vec<(i64, String)>,
    starred: bool,
    ident: String,
    /// PM's mapped fields as they were when the request was built.
    digest: String,
    groups: BTreeMap<String, String>,
    need_groups: Vec<String>,
    /// A label whose group could not be made was left out of the request: the source stays marked
    /// after the reply, so the next pass sends it as an update.
    left_out: bool,
    /// The person's labels were left out, because the account's lists aren't kept in sync.
    lists_out: bool,
}

fn prepare_create(conn: &Connection, acct: Acct, source_id: i64) -> Result<Option<Prep>> {
    let tx = conn.unchecked_transaction()?;
    let prep = prepare_create_in(&tx, acct, source_id)?;
    tx.commit()?;
    Ok(prep)
}

fn prepare_create_in(conn: &Connection, acct: Acct, source_id: i64) -> Result<Option<Prep>> {
    let row = matching::source_by_row(conn, source_id)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let waiting: bool = conn.query_row(
        "SELECT dirty_at IS NOT NULL FROM person_sources WHERE id = ?1",
        params![source_id],
        |r| r.get(0),
    )?;
    let Some(person_id) = row.person_id else {
        return Ok(None);
    };
    if row.state != STATE_PENDING_CREATE || !waiting || row.external_id.is_some() {
        return Ok(None);
    }
    let person = people::get_person_core(conn, person_id)?;
    if person.trashed_at.is_some() || outbox::drop_covered_create(conn, source_id, person_id, acct)?
    {
        return Ok(None);
    }
    let labels = groups::label_map(conn, acct)?;
    let groups: BTreeMap<String, String> = labels
        .names
        .iter()
        .map(|(resource, name)| (fold_key(name), resource.clone()))
        .collect();
    let mut card = Card::from_person(&person);
    // Lists left alone, or only copied: the new contact goes into none, and no group is made. (It
    // still names "My Contacts", where Google keeps every contact it shows, and the star.)
    let lists_out = !contacts_accounts::sends_lists_for(conn, acct)?;
    if lists_out {
        card.labels.clear();
    }
    // Nor into one Google has deleted while the user is still to say what becomes of its label: named, it
    // would have Google turn the contact away.
    card.labels
        .retain(|name| !labels.held.contains(&fold_key(name)));
    let mut need_groups = Vec::new();
    for name in &card.labels {
        let key = fold_key(name);
        if !groups.contains_key(&key) && !kept_in_pm_only(conn, acct, &key)? {
            need_groups.push(name.clone());
        }
    }
    let mapped = person.details.iter();
    let mapped = mapped.filter(|d| MAPPED_KINDS.contains(&d.kind.as_str()));
    let items = mapped.map(|d| (d.id, value_key(&d.kind, &d.value, d.parts.as_ref())));
    Ok(Some(Prep {
        items: items.collect(),
        starred: person.starred,
        ident: person.ident.clone(),
        digest: outbox::mapped_digest(conn, person_id)?,
        card,
        groups,
        need_groups,
        left_out: false,
        lists_out,
    }))
}

/// Mark a create as sent: `dirty_at` cleared and the time kept in `synced_at`, before the request
/// goes. Returns what `dirty_at` was, to put back if the request was refused unapplied; `None` when
/// the source is no longer waiting.
fn mark_sent(conn: &Connection, source_id: i64) -> Result<Option<String>> {
    let tx = conn.unchecked_transaction()?;
    let was: Option<String> = tx
        .query_row(
            "SELECT dirty_at FROM person_sources WHERE id = ?1 AND state = ?2",
            params![source_id, STATE_PENDING_CREATE],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    if was.is_some() {
        tx.execute(
            "UPDATE person_sources SET dirty_at = NULL, synced_at = ?2 WHERE id = ?1",
            params![source_id, iso_now(&tx)?],
        )?;
    }
    tx.commit()?;
    Ok(was)
}

/// The request was refused before Google applied it: the create is waiting again.
fn unsend(conn: &Connection, source_id: i64, was: &str) -> Result<()> {
    conn.execute(
        "UPDATE person_sources SET dirty_at = ?2, synced_at = NULL \
          WHERE id = ?1 AND state = ?3 AND dirty_at IS NULL",
        params![source_id, was, STATE_PENDING_CREATE],
    )?;
    Ok(())
}

/// Create a contact for a person with a waiting `pending_create` source. Never retried: a lost
/// answer is found by `pm.uid` in a later listing.
async fn create_one<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    began: &ListsChoice,
    cand: &Cand,
    report: &mut Report,
) -> Res<Item> {
    let Some(mut prep) = store.with(|c| prepare_create(c, acct, cand.id))? else {
        return Ok(Item::Done);
    };
    let need = std::mem::take(&mut prep.need_groups);
    prep.left_out = !make_groups(store, wire, acct, began, &need, &mut prep.groups, report)
        .await?
        .is_empty();
    let group_resources: Vec<String> = prep
        .card
        .labels
        .iter()
        .filter_map(|n| prep.groups.get(&fold_key(n)).cloned())
        .collect();
    let body = person_for_create(&prep.card, prep.starred, &group_resources, &prep.ident);
    let request = plan::create_contact(body);
    let Some(was) = store.with(|c| mark_sent(c, cand.id))? else {
        return Ok(Item::Done);
    };
    let reply = match wire.send(&request).await {
        Ok(reply) => reply,
        // Never left: waiting again.
        Err(e @ (WireError::Offline | WireError::SignedOut | WireError::Failed)) => {
            store.with(|c| unsend(c, cand.id, &was))?;
            return match e {
                WireError::Failed => Ok(held_back(UNSENT)),
                other => Err(Stop::from(other)),
            };
        }
        // It went and no answer came: it stays sent, and a later listing finds it by its `pm.uid`.
        Err(lost) => return Err(Stop::from(lost)),
    };
    match reply.verdict {
        Verdict::Ok => {}
        // Refused before Google applied anything: waiting again.
        Verdict::RateLimited
        | Verdict::ApiDisabled
        | Verdict::Reauth
        | Verdict::InsufficientScope => {
            store.with(|c| unsend(c, cand.id, &was))?;
            return refusal(&reply);
        }
        // Google answered with a refusal (or a failure that may have applied): never sent again.
        _ => return Ok(Item::Refused(reply.status)),
    }
    let Ok(body) = parse_json(&reply.body) else {
        return Ok(held_back(UNREAD));
    };
    let Some(made) = read_person(&body) else {
        return Ok(held_back(UNREAD));
    };
    store.with(|c| link_created(c, acct, cand.id, &prep, &made))?;
    Ok(Item::Done)
}

/// A created contact answered: the source links with the reply's name, etag and snapshot. Anything
/// PM changed while the request was out stays marked for the next pass; a field Google did not keep
/// becomes PM-only.
fn link_created(
    conn: &Connection,
    acct: Acct,
    source_id: i64,
    prep: &Prep,
    made: &Mapped,
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let now = iso_now(&tx)?;
    let mut labels = groups::label_map(&tx, acct)?;
    labels.off |= prep.lists_out;
    let (version, snapshot) = apply::reply_kept(acct, &labels, made, None);
    let linked = tx.execute(
        "UPDATE person_sources SET state = ?2, external_id = ?3, etag = ?4, snapshot = ?5, \
                synced_at = ?6, dirty_at = NULL, conflicts = NULL \
          WHERE id = ?1 AND state = ?7",
        params![
            source_id,
            STATE_LINKED,
            made.resource_name,
            version,
            snapshot,
            now,
            STATE_PENDING_CREATE
        ],
    )?;
    // Whoever they are by now: they may have been merged into someone else while the request was out.
    let person = matching::source_by_row(&tx, source_id)?.and_then(|r| r.person_id);
    let Some(person) = person.filter(|_| linked > 0) else {
        return Ok(());
    };
    // What went is what the contact has, whatever has become of the rows since.
    pairs::went(&tx, person, source_id, prep.items.clone())?;
    // Lists kept in sync again while the request was out: the labels it left out are owed now, and
    // the choice marked only the contacts that were linked by then.
    let owes_labels = prep.lists_out && contacts_accounts::sends_lists_for(&tx, acct)?;
    if prep.left_out || owes_labels || outbox::mapped_digest(&tx, person)? != prep.digest {
        tx.execute(
            "UPDATE person_sources SET dirty_at = ?2 WHERE id = ?1",
            params![source_id, now],
        )?;
    } else {
        let unkept = apply::unkept_fields(&tx, person, source_id, made, &labels, &now)?;
        if !unkept.is_empty() {
            outbox::add_pm_only(&tx, source_id, &unkept)?;
        }
    }
    tx.commit()?;
    Ok(())
}
