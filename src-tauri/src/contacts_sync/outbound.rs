// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Sending PM's changes to Google (spec 7.5): the outbound half of each account's pass, in two steps
//! with the reading of the contact groups between them ([`super::pass`] says why).
//! [`run_group_deletes`] sends the labels PM deleted; [`run`] sends the rest, before the people are
//! listed: every waiting delete, every label PM renamed, then each person whose Google link is marked
//! for sending, a created person last of their own turn. One request at a time ("send mutate
//! requests for the same user sequentially").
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
//! deleted entry, and nothing is created.
//!
//! **Create.** `dirty_at` on a `pending_create` source means "not sent yet". The pass clears it and
//! stores the send time in `synced_at` **before** the request goes, so a lost answer is never sent
//! twice; a request refused before it applied (a 429, no connection) puts it back. A reply links
//! the source. A create is never retried: a source whose request was sent 15 minutes ago makes the
//! next pass a full listing (at most one an hour, see [`lost_create_due`]), which finds the contact
//! by its `pm.uid`; if it doesn't, the record offers Retry.
//!
//! **One stuck item never blocks the rest.** A contact Google refuses, or whose item or note PM
//! can't write back, is counted and left waiting; the other contacts are still sent, and the
//! account backs off its ladder.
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
use super::pass::{parse_json, stop_for, Ctl, Report, Stop, Store};
use super::wire::{PeopleWire, Reply, WireError};
use crate::calendar_editing::EditingStatus;
use crate::contacts_accounts::{self, Acct, ListsChoice};
use crate::error::Result;
use crate::ingest::iso_now;
use crate::people::card::Card;
use crate::people::fold::{fold_key, value_key};
use crate::people::outbox::{self, LabelOp, OP_DELETE, OP_RENAME};
use crate::people::{
    self, sources, STATE_GONE, STATE_LINKED, STATE_PENDING_CREATE, STATE_PENDING_DELETE,
};
use crate::people_google::classify::Verdict;
use crate::people_google::map::{person_for_create, read_person, Mapped};
use crate::people_google::merge::{Conflict, Send, Single};
use crate::people_google::plan::{self, PlanError, RequestPlan, UpdateInput};

/// Why a pass stops when Google says the sign-in may not change contacts.
const NOT_ALLOWED: &str = "Google didn't allow PM to change your contacts.";
/// A create goes unanswered this long before the next pass lists everything to find it.
const LOST_AFTER_MINUTES: i64 = 15;

type Res<T> = std::result::Result<T, Stop>;

/// How one item ended.
enum Item {
    /// Sent, or settled without needing to be.
    Done,
    /// Left waiting: Google refused it, or PM couldn't build it.
    Failed,
    /// Something was sent and something is still owed (a label Google would not make, an item that
    /// moved twice): counted as sent, and the account backs off its ladder for the rest.
    Partial,
}

// --- the gate and the work ------------------------------------------------------------------------

/// Whether PM may send for `acct` now: Keep in sync, the choice On, and a token that holds the write
/// scope.
pub fn sending_on(conn: &Connection, acct: Acct, scope: Option<&str>) -> Result<bool> {
    // The rule is Google's (its scope). Apple's sending is a switch of PM's own that doesn't exist
    // yet, so an Apple account never sends, whatever its settings hold.
    if acct.provider != crate::people::PROVIDER_GOOGLE {
        return Ok(false);
    }
    Ok(contacts_accounts::sending_status(
        contacts_accounts::sync_mode_for(conn, acct)?,
        contacts_accounts::writing_choice_for(conn, acct)?,
        scope,
    ) == EditingStatus::On)
}

/// One source the pass may have to send for.
struct Cand {
    id: i64,
    state: String,
    resource: Option<String>,
}

/// The sources an account is owed: waiting deletes first, then marked links, then creates. A person
/// in Trash is out (a waiting delete excepted), and so is one whose merge Undo strip is showing.
fn candidates(conn: &Connection, acct: Acct, held: &[i64]) -> Result<Vec<Cand>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.person_id, s.state, s.external_id \
           FROM person_sources s LEFT JOIN people p ON p.id = s.person_id \
          WHERE s.provider = ?1 AND s.account = ?2 AND ( \
                (s.state = ?3 AND s.external_id IS NOT NULL) \
             OR (s.state = ?4 AND s.dirty_at IS NOT NULL AND s.external_id IS NOT NULL \
                 AND p.trashed_at IS NULL) \
             OR (s.state = ?5 AND s.dirty_at IS NOT NULL AND p.trashed_at IS NULL)) \
          ORDER BY (s.state = ?3) DESC, s.id",
    )?;
    let rows = stmt
        .query_map(
            params![
                acct.provider,
                acct.email,
                STATE_PENDING_DELETE,
                STATE_LINKED,
                STATE_PENDING_CREATE
            ],
            |r| {
                Ok((
                    Cand {
                        id: r.get(0)?,
                        state: r.get(2)?,
                        resource: r.get(3)?,
                    },
                    r.get::<_, Option<i64>>(1)?,
                ))
            },
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .filter(|(c, person)| {
            c.state == STATE_PENDING_DELETE || !person.is_some_and(|p| held.contains(&p))
        })
        .map(|(c, _)| c)
        .collect())
}

/// Whether the account has anything to send and may send it: the scheduler runs a pass for it at
/// the next tick rather than at the next 15 minutes.
pub fn has_work(conn: &Connection, acct: Acct, scope: Option<&str>, held: &[i64]) -> Result<bool> {
    if !sending_now(conn, acct, scope)? {
        return Ok(false);
    }
    Ok(!candidates(conn, acct, held)?.is_empty() || !owed_ops(conn, acct)?.is_empty())
}

/// Whether a send may go out this moment: sending is On and the account's Sync isn't Paused.
fn sending_now(conn: &Connection, acct: Acct, scope: Option<&str>) -> Result<bool> {
    Ok(
        sending_on(conn, acct, scope)?
            && contacts_accounts::paused_since_for(conn, acct)?.is_none(),
    )
}

/// The group renames and deletes PM would send: none while the account's lists are left alone or
/// copied once (they stay queued, for when the lists are kept in sync again).
fn owed_ops(conn: &Connection, acct: Acct) -> Result<Vec<LabelOp>> {
    if !contacts_accounts::sends_lists_for(conn, acct)? {
        return Ok(Vec::new());
    }
    outbox::label_ops(conn, acct)
}

/// What waits to be sent for an account: what the confirm before turning sending on counts (E21).
/// Counts everything marked, whether or not sending is on, and counts people in Trash (their
/// changes wait for a restore).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Waiting {
    /// People with a marked link or an unsent create (spec 9.4): a person with two marked links on
    /// the account counts once, and a contact waiting to be deleted is counted in `deletes` only.
    pub changes: usize,
    /// Contacts the user asked PM to delete from Google, whether or not the person is still in PM.
    pub deletes: usize,
    /// Labels renamed in PM that Google hasn't been told about.
    pub labels_renamed: usize,
    /// Labels deleted in PM whose Google group still stands.
    pub labels_deleted: usize,
}

pub fn waiting_counts(conn: &Connection, acct: Acct) -> Result<Waiting> {
    counts(conn, acct, &owed_ops(conn, acct)?, BTreeSet::new())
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
        "SELECT DISTINCT person_id FROM person_sources WHERE provider = ?1 AND account = ?2 \
            AND state IN (?3, ?4) AND dirty_at IS NOT NULL AND person_id IS NOT NULL",
    )?;
    for id in stmt.query_map(
        params![
            acct.provider,
            acct.email,
            STATE_LINKED,
            STATE_PENDING_CREATE
        ],
        |r| r.get::<_, i64>(0),
    )? {
        people.insert(id?);
    }
    let deletes: i64 = conn.query_row(
        "SELECT COUNT(*) FROM person_sources WHERE provider = ?1 AND account = ?2 AND state = ?3",
        params![acct.provider, acct.email, STATE_PENDING_DELETE],
        |r| r.get(0),
    )?;
    let of_kind = |kind: &str| ops.iter().filter(|o| o.kind == kind).count();
    Ok(Waiting {
        changes: people.len(),
        deletes: deletes as usize,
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

fn tally(report: &mut Report, item: Item) {
    match item {
        Item::Done => {
            report.sent += 1;
            report.changed = true;
        }
        Item::Failed => report.send_failed += 1,
        Item::Partial => {
            report.sent += 1;
            report.changed = true;
            report.send_failed += 1;
        }
    }
}

/// Whether the pass may send its next item. A pause, a stop or another Lists choice made since it
/// began ends the pass ([`Stop::Stopped`]); sending switched off ends only its sends.
fn may_send<S: Store>(store: &S, acct: Acct<'_>, ctl: &Ctl, began: &ListsChoice) -> Res<bool> {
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

/// Delete the Google groups of the labels PM deleted: the first step of a pass, before the groups are
/// read. A listing that named one still standing would bring back the label the user deleted. One
/// Google refuses stays owed, and its group is not read back meanwhile ([`groups::apply_groups`]).
pub async fn run_group_deletes<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
    began: &ListsChoice,
    report: &mut Report,
) -> Res<()> {
    let ops = store.with(|c| owed_ops(c, acct))?;
    for op in ops.iter().filter(|o| o.kind == OP_DELETE) {
        if !may_send(store, acct, ctl, began)? {
            return Ok(());
        }
        tally(report, delete_group(store, wire, acct, op).await?);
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
    let (deletes, rest): (Vec<Cand>, Vec<Cand>) = work
        .into_iter()
        .partition(|w| w.state == STATE_PENDING_DELETE);
    for cand in deletes {
        if !may_send(store, acct, ctl, began)? {
            return Ok(());
        }
        tally(report, delete_one(store, wire, &cand).await?);
    }
    for op in ops.iter().filter(|o| o.kind == OP_RENAME) {
        if !may_send(store, acct, ctl, began)? {
            return Ok(());
        }
        tally(report, rename_group(store, wire, acct, op).await?);
    }
    for cand in rest {
        if !may_send(store, acct, ctl, began)? {
            return Ok(());
        }
        // A merge made since the list was read has its Undo strip showing: this one stays marked for
        // a later pass. Asked before each send, not once per turn.
        if is_held_now(store, &cand)? {
            continue;
        }
        let item = if cand.state == STATE_PENDING_CREATE {
            create_one(store, wire, acct, began, &cand).await?
        } else {
            update_one(store, wire, acct, began, &cand).await?
        };
        tally(report, item);
    }
    Ok(())
}

/// Whether the person a source belongs to has a merge Undo strip showing right now (spec 7.5).
fn is_held_now<S: Store>(store: &S, cand: &Cand) -> Res<bool> {
    let held = store.held_people();
    if held.is_empty() {
        return Ok(false);
    }
    let person = store.with(|c| {
        Ok(c.query_row(
            "SELECT person_id FROM person_sources WHERE id = ?1",
            params![cand.id],
            |r| r.get::<_, Option<i64>>(0),
        )
        .optional()?
        .flatten())
    })?;
    Ok(person.is_some_and(|p| held.contains(&p)))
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
        _ => Ok(Item::Failed),
    }
}

/// The field a send is about, as a word: a [`Single::word`], a detail kind, or `label`.
fn field_word(s: &Send) -> String {
    match s {
        Send::Set(f, _) => f.word().to_string(),
        Send::AddItem { detail, .. } => detail.kind.clone(),
        Send::EditItem { kind, .. } | Send::RemoveItem { kind, .. } => kind.clone(),
        Send::AddLabel(_) | Send::RemoveLabel(_) => crate::people_google::merge::LABEL_KIND.into(),
    }
}

// --- delete -----------------------------------------------------------------------------------------------

/// Send a waiting `deleteContact`: first a read (a contact Google no longer has needs no delete, and
/// the dev allow-list learns what the contact is in), then the delete. On 200 or 404 the source
/// becomes a stripped `ignored` tombstone; on anything else it stays `pending_delete`, tried again
/// on the ladder.
async fn delete_one<S: Store, W: PeopleWire>(store: &S, wire: &W, cand: &Cand) -> Res<Item> {
    let Some(resource) = cand.resource.as_deref() else {
        return Ok(Item::Failed);
    };
    let Ok(get) = plan::get_person(resource) else {
        return Ok(Item::Failed);
    };
    let Some(read) = send(wire, &get).await? else {
        return Ok(Item::Failed);
    };
    match read.verdict {
        Verdict::Ok => {
            // Restored (or switched back on) while the read was out: the delete is cancelled.
            if !store.with(|c| still(c, cand.id, STATE_PENDING_DELETE))? {
                return Ok(Item::Done);
            }
            let Ok(del) = plan::delete_contact(resource) else {
                return Ok(Item::Failed);
            };
            let Some(done) = send(wire, &del).await? else {
                return Ok(Item::Failed);
            };
            if !matches!(done.verdict, Verdict::Ok | Verdict::Gone) {
                return refusal(&done);
            }
        }
        Verdict::Gone => {}
        _ => return refusal(&read),
    }
    store.with(|c| {
        let tx = c.unchecked_transaction()?;
        // Cancelled while the delete was out: nothing to record (the contact is gone from Google
        // either way, and the next read leaves the source `linked` to find it so).
        if still(&tx, cand.id, STATE_PENDING_DELETE)? {
            sources::confirm_delete(&tx, cand.id, &iso_now(&tx)?)?;
        }
        tx.commit()?;
        Ok(())
    })?;
    Ok(Item::Done)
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
    if let Ok(del) = plan::delete_group(&op.external_id) {
        let Some(reply) = send(wire, &del).await? else {
            return Ok(Item::Failed);
        };
        if !matches!(reply.verdict, Verdict::Ok | Verdict::Gone) {
            return refusal(&reply);
        }
    }
    store.with(|c| outbox::finish_label_op(c, acct, op))?;
    Ok(Item::Done)
}

/// Rename the group of a label PM renamed (`contactGroups.update`, with the group's etag).
async fn rename_group<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    op: &LabelOp,
) -> Res<Item> {
    let finish = |store: &S| store.with(|c| outbox::finish_label_op(c, acct, op));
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
    let Some((name, etag)) = named else {
        finish(store)?;
        return Ok(Item::Done);
    };
    let Some(etag) = etag else {
        return Ok(Item::Failed);
    };
    let Ok(rename) = plan::rename_group(&op.external_id, &etag, &name) else {
        return Ok(Item::Failed);
    };
    let Some(reply) = send(wire, &rename).await? else {
        return Ok(Item::Failed);
    };
    match reply.verdict {
        Verdict::Ok => {
            let new_etag = serde_json::from_str::<Value>(&reply.body)
                .ok()
                .and_then(|g| g.get("etag").and_then(Value::as_str).map(str::to_string));
            store.with(|c| {
                c.execute(
                    "UPDATE label_sources SET etag = ?4 \
                      WHERE provider = ?1 AND account = ?2 AND external_id = ?3",
                    params![acct.provider, acct.email, op.external_id, new_etag],
                )?;
                outbox::finish_label_op(c, acct, op)
            })?;
            Ok(Item::Done)
        }
        // The group is gone in Google: the read notes it, and the user decides.
        Verdict::Gone => {
            finish(store)?;
            Ok(Item::Done)
        }
        // Google changed the group meanwhile: its version is read next, and PM's rename is moot.
        Verdict::Conflict => Ok(Item::Failed),
        _ => refusal(&reply),
    }
}

/// Make the Google groups for labels that have none yet (`contactGroups.create`), and record each
/// in `label_sources`. Returns the names whose group could not be made now: the send leaves them out
/// and the person stays marked.
async fn make_groups<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    began: &ListsChoice,
    names: &[String],
    groups: &mut BTreeMap<String, String>,
) -> Res<Vec<String>> {
    let mut failed = Vec::new();
    for name in names {
        still_wanted(store, acct, began)?;
        let Some(reply) = send(wire, &plan::create_group(name)).await? else {
            failed.push(name.clone());
            continue;
        };
        if reply.verdict != Verdict::Ok {
            // A name Google already has (the read adopts it next pass), or any other refusal.
            // (`refusal` stops the whole pass for what stops the account; the rest is this label's.)
            refusal(&reply)?;
            failed.push(name.clone());
            continue;
        }
        let made = serde_json::from_str::<Value>(&reply.body)
            .ok()
            .and_then(|g| {
                let resource = g.get("resourceName")?.as_str()?.to_string();
                let etag = g.get("etag").and_then(Value::as_str).map(str::to_string);
                plan::is_group_resource(&resource).then_some((resource, etag))
            });
        let Some((resource, etag)) = made else {
            failed.push(name.clone());
            continue;
        };
        let linked = store.with(|c| {
            let key = fold_key(name);
            let label: Option<i64> = c
                .query_row(
                    "SELECT id FROM contact_labels WHERE name_key = ?1",
                    params![key],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(label) = label else {
                return Ok(false);
            };
            c.execute(
                "INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
                 VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT(label_id, provider, account) DO UPDATE SET \
                     external_id = excluded.external_id, etag = excluded.etag",
                params![label, acct.provider, acct.email, resource, etag],
            )?;
            Ok(true)
        })?;
        if linked {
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

/// What the merge of a fresh contact left to send.
struct Stage {
    person_id: i64,
    merged: Merged,
    /// This account's groups, by folded label name.
    groups: BTreeMap<String, String>,
    /// Labels PM carries that have no group yet.
    need_groups: Vec<String>,
    /// What to send: the merge's sends, less PM-only fields and labels PM keeps to itself.
    sends: Vec<Send>,
    /// The mark's value when the merge ran: a mark later than this was made while the request was out.
    stamp: String,
    /// The merge left the labels out ([`groups::LabelMap::off`]), so the reply agrees nothing about them.
    lists_off: bool,
}

/// Merge a freshly read contact into PM, in one transaction, and say what is left to send. `None`:
/// the source is no longer one to send for (it changed state, or the person went to Trash).
fn merge_stage(conn: &Connection, acct: Acct, source_id: i64, m: &Mapped) -> Result<Option<Stage>> {
    let tx = conn.unchecked_transaction()?;
    let Some(row) = matching::source_by_row(&tx, source_id)? else {
        return Ok(None);
    };
    let Some(person_id) = row.person_id else {
        return Ok(None);
    };
    let live: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM people WHERE id = ?1 AND trashed_at IS NULL)",
        params![person_id],
        |r| r.get(0),
    )?;
    if row.state != STATE_LINKED || !live {
        return Ok(None);
    }
    // The moment this read of PM is taken, written onto the mark itself: a PM edit after it is
    // marked strictly later (`outbox::mark_dirty`), so the send that follows can tell an edit made
    // while its request was out from the one it is sending.
    let now = iso_now(&tx)?;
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
    let labels = groups::label_map(&tx, acct)?;
    let mut ctx = Ctx {
        acct,
        now: stamp.clone(),
        labels: labels.clone(),
        stats: Stats::default(),
        seen: HashSet::new(),
        seen_names: HashSet::new(),
    };
    let merged = apply::merge_for_send(&tx, &mut ctx, m, person_id, row)?;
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
    for s in &merged.send {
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
    tx.commit()?;
    Ok(Some(Stage {
        person_id,
        merged,
        groups,
        need_groups,
        sends,
        stamp,
        lists_off: labels.off,
    }))
}

/// After a contact was read and merged (and, when something was sent, written): clear the mark and
/// put each row's `src_key` back to its value, unless PM changed the person meanwhile (then the
/// mark and the pairing stay for the next pass) or something is still waiting (`leftover`). A send
/// that just became a conflict (`conflicted`) clears the mark but keeps its row's pairing, like a
/// send still waiting: the open conflict finds PM's row by it.
fn settle(
    conn: &Connection,
    source_id: i64,
    stage: &Stage,
    leftover: bool,
    conflicted: bool,
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    settle_in(&tx, source_id, stage, leftover, conflicted)?;
    tx.commit()?;
    Ok(())
}

/// [`settle`] in the caller's transaction. Returns whether PM changed the person since the merge
/// (the mark and the pairing were then left for the next pass).
fn settle_in(
    tx: &Connection,
    source_id: i64,
    stage: &Stage,
    leftover: bool,
    conflicted: bool,
) -> Result<bool> {
    let meanwhile: bool = tx.query_row(
        "SELECT COALESCE(dirty_at > ?2, 0) FROM person_sources WHERE id = ?1",
        params![source_id, stage.stamp],
        |r| r.get(0),
    )?;
    if !meanwhile && !leftover {
        tx.execute(
            "UPDATE person_sources SET dirty_at = NULL WHERE id = ?1",
            params![source_id],
        )?;
    }
    if !meanwhile {
        let keep = if leftover || conflicted {
            &stage.merged.keep_ids
        } else {
            &stage.merged.frozen_ids
        };
        apply::reset_src_keys_after_send(tx, stage.person_id, keep)?;
    }
    Ok(meanwhile)
}

/// The source's contact is not in Google (any more): `gone`, exactly as for a deleted entry. The
/// person keeps every edit and the record asks what to do.
fn mark_gone(conn: &Connection, source_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE person_sources SET state = ?2, dirty_at = NULL, synced_at = ?3 \
          WHERE id = ?1 AND state = ?4",
        params![source_id, STATE_GONE, iso_now(conn)?, STATE_LINKED],
    )?;
    Ok(())
}

/// Open a conflict for each change PM could not write (Google moved the contact under it twice, or
/// a note PM keeps cut short would have lost the tail of Google's): the user picks, nothing is
/// overwritten. Each is shown once: one already open for the same field or item is left alone.
fn raise_conflicts(
    conn: &Connection,
    source_id: i64,
    sends: &[Send],
    google: &Mapped,
    pm_notes: &str,
) -> Result<()> {
    let Some(card) = google.card.as_ref() else {
        return Ok(());
    };
    let now = iso_now(conn)?;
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
                    other => text(&other.get(card, google.starred)),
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
            seen_at: now.clone(),
        });
    }
    if fresh.is_empty() {
        return Ok(());
    }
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

/// Send what PM changed on one linked contact.
async fn update_one<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    began: &ListsChoice,
    cand: &Cand,
) -> Res<Item> {
    let Some(resource) = cand.resource.clone() else {
        return Ok(Item::Failed);
    };
    // Re-read once after a stale etag or an item that moved: a second time is a conflict.
    let mut reread = false;
    'again: loop {
        let Ok(get) = plan::get_person(&resource) else {
            return Ok(Item::Failed);
        };
        let Some(read) = send(wire, &get).await? else {
            return Ok(Item::Failed);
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
            return Ok(Item::Failed);
        };
        let Some(mapped) = read_person(&fresh) else {
            return Ok(Item::Failed);
        };
        if mapped.deleted {
            store.with(|c| mark_gone(c, cand.id))?;
            return Ok(Item::Done);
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
        let Some(mut stage) = stage.ok_or(Stop::Stopped)? else {
            return Ok(Item::Done);
        };

        // Groups for labels that have none yet, made before the contact is told about them.
        let need = std::mem::take(&mut stage.need_groups);
        let failed = make_groups(store, wire, acct, began, &need, &mut stage.groups).await?;
        let mut leftover = !failed.is_empty();
        stage
            .sends
            .retain(|s| !matches!(s, Send::AddLabel(n) if failed.contains(n)));

        let planned = loop {
            let input = UpdateInput {
                resource: &resource,
                fresh: &fresh,
                send: &stage.sends,
                groups: &stage.groups,
            };
            match plan::update_contact(&input) {
                Ok(planned) => break planned,
                // PM keeps a cut copy of a long note: writing it back would lose Google's tail.
                Err(PlanError::NotesTooLong { at }) => {
                    let dropped = stage.sends.remove(at);
                    let pm = store.with(|c| notes_of(c, stage.person_id))?;
                    store.with(|c| raise_conflicts(c, cand.id, &[dropped], &mapped, &pm))?;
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
                Err(_) => return Ok(Item::Failed),
            }
        };

        let Some(request) = planned else {
            store.with(|c| settle(c, cand.id, &stage, leftover, false))?;
            // Nothing could be sent and something is still owed: the account backs off its ladder
            // rather than reading the contact again every tick.
            return Ok(if leftover { Item::Failed } else { Item::Done });
        };
        let sent_fields: Vec<String> = stage.sends.iter().map(field_word).collect();
        let Some(reply) = send(wire, &request).await? else {
            return Ok(Item::Failed);
        };
        match reply.verdict {
            Verdict::Ok => {
                let Ok(body) = parse_json(&reply.body) else {
                    return Ok(Item::Failed);
                };
                let Some(after) = read_person(&body) else {
                    return Ok(Item::Failed);
                };
                store.with(|c| {
                    record_reply(c, acct, cand.id, &stage, &after, &sent_fields, leftover)
                })?;
                return Ok(if leftover { Item::Partial } else { Item::Done });
            }
            Verdict::Conflict => {
                if !reread {
                    reread = true;
                    continue 'again;
                }
                let pm = store.with(|c| notes_of(c, stage.person_id))?;
                store.with(|c| raise_conflicts(c, cand.id, &stage.sends, &mapped, &pm))?;
                store.with(|c| settle(c, cand.id, &stage, leftover, true))?;
                return Ok(if leftover { Item::Failed } else { Item::Done });
            }
            Verdict::Gone => {
                store.with(|c| mark_gone(c, cand.id))?;
                return Ok(Item::Done);
            }
            _ => return refusal(&reply),
        }
    }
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
    leftover: bool,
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
    let meanwhile = settle_in(&tx, source_id, stage, leftover, false)?;
    // "Google didn't keep it" is judged per kind of field, so it is only said when PM and the reply
    // can differ for no other reason: nothing was left unsent, PM didn't change meanwhile, and no
    // conflict holds another item of the same kind. Otherwise a kind would turn PM-only for good
    // over an item that was never sent.
    let open_conflicts: bool = tx.query_row(
        "SELECT conflicts IS NOT NULL FROM person_sources WHERE id = ?1",
        params![source_id],
        |r| r.get(0),
    )?;
    if !leftover && !meanwhile && !open_conflicts {
        let unkept: Vec<String> = apply::unkept_fields(&tx, stage.person_id, after, &labels, &now)?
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
    person_id: i64,
    card: Card,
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
    if person.trashed_at.is_some() {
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
    let mut need_groups = Vec::new();
    for name in &card.labels {
        let key = fold_key(name);
        if !groups.contains_key(&key) && !kept_in_pm_only(conn, acct, &key)? {
            need_groups.push(name.clone());
        }
    }
    Ok(Some(Prep {
        person_id,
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
) -> Res<Item> {
    let Some(mut prep) = store.with(|c| prepare_create(c, acct, cand.id))? else {
        return Ok(Item::Done);
    };
    let need = std::mem::take(&mut prep.need_groups);
    prep.left_out = !make_groups(store, wire, acct, began, &need, &mut prep.groups)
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
                WireError::Failed => Ok(Item::Failed),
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
        _ => return Ok(Item::Failed),
    }
    let Ok(body) = parse_json(&reply.body) else {
        return Ok(Item::Failed);
    };
    let Some(made) = read_person(&body) else {
        return Ok(Item::Failed);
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
    if linked == 0 {
        return Ok(());
    }
    apply::reset_src_keys_after_send(&tx, prep.person_id, &[])?;
    // Lists kept in sync again while the request was out: the labels it left out are owed now, and
    // the choice marked only the contacts that were linked by then.
    let owes_labels = prep.lists_out && contacts_accounts::sends_lists_for(&tx, acct)?;
    if prep.left_out || owes_labels || outbox::mapped_digest(&tx, prep.person_id)? != prep.digest {
        tx.execute(
            "UPDATE person_sources SET dirty_at = ?2 WHERE id = ?1",
            params![source_id, now],
        )?;
    } else {
        let unkept = apply::unkept_fields(&tx, prep.person_id, made, &labels, &now)?;
        if !unkept.is_empty() {
            outbox::add_pm_only(&tx, source_id, &unkept)?;
        }
    }
    tx.commit()?;
    Ok(())
}
