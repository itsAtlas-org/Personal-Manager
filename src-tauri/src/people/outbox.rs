// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM owes Google (spec 7.5, "Dirty"): marking a person's Google source for sending when PM
//! writes a Google-mapped field, and the small outboxes that have no table of their own (this PR
//! needs no migration): a label renamed or deleted in PM, and the fields Google would not keep.
//!
//! **What marks.** Any PM write to a Google-mapped field of a person with a `linked` Google source
//! sets that source's `dirty_at`, whatever the sending state: names, birthday, notes, mapped
//! details, star and labels. Never PM-only fields (where you met, where they are now), the timeline
//! or projects, and never the sync's own apply path, which writes its own SQL and calls nothing
//! here. A write that may or may not change a mapped field (a save, a merge) is [`Watch`]ed: the
//! person's mapped fields are digested before and after, and only a difference marks.
//!
//! **Over-marking is safe, under-marking is not.** Every send is diffed against a fresh read of
//! the contact (R1), so a source marked for nothing sends nothing; a change never marked would
//! never be sent.
//!
//! Not model-path code (E13; I-40). No value reaches a log or an error.

use std::collections::BTreeMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::card::Card;
use super::fold::fold_key;
use super::{get_person_core, require_transaction, PROVIDER_GOOGLE, PROVIDER_VCARD, STATE_LINKED};
use crate::contacts_accounts::{Acct, AcctKey};
use crate::db;
use crate::error::Result;
use crate::people_google::map::MAPPED_KINDS;

/// `settings` key holding the labels PM renamed or deleted that Google hasn't been told about.
pub const LABEL_OUTBOX_KEY: &str = "contacts_label_outbox";
/// `settings` key holding, per source row, the fields Google would not keep ("PM-only", spec 7.6).
pub const PM_ONLY_KEY: &str = "contacts_pm_only";

/// The mapped fields of a person as one text, for telling whether a write changed anything Google
/// holds. Holds contact values for the length of a comparison and is never stored or printed.
pub fn mapped_digest(conn: &Connection, person_id: i64) -> Result<String> {
    let p = get_person_core(conn, person_id)?;
    let card = Card::from_person(&p);
    let details: Vec<&super::card::CardDetail> = card
        .details
        .iter()
        .filter(|d| MAPPED_KINDS.contains(&d.kind.as_str()))
        .collect();
    let mut labels: Vec<String> = card.labels.iter().map(|l| fold_key(l)).collect();
    labels.sort();
    Ok(json!([
        card.display_name,
        card.given_name,
        card.middle_name,
        card.family_name,
        card.name_prefix,
        card.name_suffix,
        card.born_on,
        card.notes,
        p.starred,
        details,
        labels
    ])
    .to_string())
}

/// Whether a person has a `linked` account source, of any provider (the only kind a write marks: a
/// vCard file's card is never written back).
fn has_linked_source(conn: &Connection, person_id: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_sources \
          WHERE person_id = ?1 AND provider <> ?2 AND state = ?3)",
        params![person_id, PROVIDER_VCARD, STATE_LINKED],
        |r| r.get(0),
    )?)
}

/// Set `dirty_at` on the `linked` account sources of these people, to now: the time of PM's latest
/// change, so a send that read the contact earlier knows an edit landed while its request was out
/// and keeps the mark. Returns how many sources were marked.
pub fn mark_dirty(tx: &Connection, person_ids: &[i64]) -> Result<usize> {
    require_transaction(tx)?;
    if person_ids.is_empty() {
        return Ok(0);
    }
    let mut sources = Vec::new();
    let mut stmt = tx.prepare_cached(
        "SELECT id FROM person_sources WHERE person_id = ?1 AND provider <> ?2 AND state = ?3",
    )?;
    for id in person_ids {
        for source in stmt.query_map(params![id, PROVIDER_VCARD, STATE_LINKED], |r| r.get(0))? {
            sources.push(source?);
        }
    }
    drop(stmt);
    mark_sources(tx, &sources)
}

/// [`mark_dirty`] for these links alone.
pub fn mark_sources(tx: &Connection, source_ids: &[i64]) -> Result<usize> {
    let stamp = super::now(tx)?;
    let mut marked = 0;
    for id in source_ids {
        marked += tx.execute(
            // Strictly forward, like `updated_at`: a change made in the same millisecond as the
            // last mark still reads as later, which the send that settles the mark relies on.
            "UPDATE person_sources SET dirty_at = CASE WHEN dirty_at IS NULL OR ?2 > dirty_at \
                    THEN ?2 ELSE strftime('%Y-%m-%dT%H:%M:%fZ', dirty_at, '+0.001 seconds') END \
              WHERE id = ?1",
            params![id, stamp],
        )?;
    }
    Ok(marked)
}

/// People whose mapped fields are compared across a write that may not change them.
pub struct Watch {
    before: Vec<(i64, String)>,
}

impl Watch {
    /// Digest each person who has a `linked` account source; everyone else is nothing to watch.
    pub fn begin(conn: &Connection, ids: &[i64]) -> Result<Watch> {
        let mut before = Vec::new();
        for &id in ids {
            if has_linked_source(conn, id)? {
                before.push((id, mapped_digest(conn, id)?));
            }
        }
        Ok(Watch { before })
    }

    /// Mark everyone whose mapped fields differ now.
    pub fn finish(self, tx: &Connection) -> Result<()> {
        let mut changed = Vec::new();
        for (id, was) in &self.before {
            if mapped_digest(tx, *id)? != *was {
                changed.push(*id);
            }
        }
        mark_dirty(tx, &changed)?;
        Ok(())
    }
}

// --- what a merge will send ---------------------------------------------------------------------------

/// The accounts of a person's links that a send could reach: `linked`, with the provider's id (a
/// `local_only` link, a waiting create and a tombstone are none of them), on an account in
/// `sending`. One entry per link, so two links on one account are two.
fn sendable_accounts(
    conn: &Connection,
    person_id: i64,
    sending: &[AcctKey],
) -> Result<Vec<AcctKey>> {
    let mut stmt = conn.prepare_cached(
        "SELECT provider, account FROM person_sources \
          WHERE person_id = ?1 AND provider <> ?2 AND state = ?3 AND external_id IS NOT NULL",
    )?;
    let accts = stmt
        .query_map(params![person_id, PROVIDER_VCARD, STATE_LINKED], |r| {
            Ok(AcctKey {
                provider: r.get(0)?,
                email: r.get(1)?,
            })
        })?
        .collect::<std::result::Result<Vec<AcctKey>, _>>()?;
    Ok(accts.into_iter().filter(|a| sending.contains(a)).collect())
}

/// How many contacts a merge of these people would have updated: their links on accounts whose
/// sending is On right now (`sending` holds those accounts, by provider and lowercase address). Counts
/// links, not people, and each person once however often they are listed. The merge itself marks
/// every one of them (I-16: a send to Google is confirmed, so the screen says how many).
pub fn links_to_update(
    conn: &Connection,
    person_ids: &[i64],
    sending: &[AcctKey],
) -> Result<usize> {
    if sending.is_empty() {
        return Ok(0);
    }
    let mut ids = person_ids.to_vec();
    ids.sort_unstable();
    ids.dedup();
    let mut n = 0;
    for id in ids {
        n += sendable_accounts(conn, id, sending)?.len();
    }
    Ok(n)
}

/// [`links_to_update`] for everyone at once: each person's count, for the people who have any. The
/// duplicate finder reads this once with its other input, so its pairs are counted without a read
/// per pair.
pub fn sendable_links_by_person(
    conn: &Connection,
    sending: &[AcctKey],
) -> Result<std::collections::HashMap<i64, usize>> {
    let mut by_person = std::collections::HashMap::new();
    if sending.is_empty() {
        return Ok(by_person);
    }
    let mut stmt = conn.prepare(
        "SELECT person_id, provider, account FROM person_sources \
          WHERE person_id IS NOT NULL AND provider <> ?1 AND state = ?2 AND external_id IS NOT NULL",
    )?;
    let rows = stmt.query_map(params![PROVIDER_VCARD, STATE_LINKED], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            AcctKey {
                provider: r.get(1)?,
                email: r.get(2)?,
            },
        ))
    })?;
    for row in rows {
        let (person_id, acct) = row?;
        if sending.contains(&acct) {
            *by_person.entry(person_id).or_insert(0) += 1;
        }
    }
    Ok(by_person)
}

// --- labels ---------------------------------------------------------------------------------------

/// One label change Google hasn't been told about.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LabelOp {
    /// [`OP_RENAME`] or [`OP_DELETE`].
    pub kind: String,
    /// The label (for a rename; a deleted label has no row any more).
    #[serde(default)]
    pub label_id: Option<i64>,
    /// The Google group, `contactGroups/<id>`.
    pub external_id: String,
    /// For a rename: the name the group had in Google when PM queued it. A group listing that still
    /// carries this name changed only its etag, so PM's name and the rename stand; any other name is
    /// Google's own rename, which wins.
    #[serde(default)]
    pub from: Option<String>,
}

pub const OP_RENAME: &str = "rename";
pub const OP_DELETE: &str = "delete";

fn read_ops(conn: &Connection) -> Result<BTreeMap<String, Vec<LabelOp>>> {
    Ok(db::get_setting(conn, LABEL_OUTBOX_KEY)?
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default())
}

fn write_ops(conn: &Connection, all: &BTreeMap<String, Vec<LabelOp>>) -> Result<()> {
    let all: BTreeMap<&String, &Vec<LabelOp>> = all.iter().filter(|(_, v)| !v.is_empty()).collect();
    if all.is_empty() {
        db::delete_setting(conn, LABEL_OUTBOX_KEY)
    } else {
        db::set_setting(
            conn,
            LABEL_OUTBOX_KEY,
            &serde_json::to_string(&all).unwrap_or_default(),
        )
    }
}

/// The Google groups a label is linked to, per account (links with an id only). The label outbox is
/// Google's (it renames and deletes contact groups), so only Google's links are asked: another
/// provider's groups are read, never sent.
fn groups_of(conn: &Connection, label_id: i64) -> Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT account, external_id FROM label_sources \
          WHERE label_id = ?1 AND provider = ?2 AND external_id IS NOT NULL",
    )?;
    let rows = stmt
        .query_map(params![label_id, PROVIDER_GOOGLE], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// A label was renamed in PM from `from`: every account that has a group for it is owed a rename.
pub fn queue_label_rename(tx: &Connection, label_id: i64, from: &str) -> Result<()> {
    queue_label_rename_for(tx, label_id, None, from)
}

/// [`queue_label_rename`] for one account only (`Some`), as when the user keeps PM's name against a
/// rename that account's Google made (`from` is then Google's name). Only a Google account has
/// groups to rename, so another provider's account at the same address is none.
pub fn queue_label_rename_for(
    tx: &Connection,
    label_id: i64,
    only: Option<Acct>,
    from: &str,
) -> Result<()> {
    let groups: Vec<(String, String)> = groups_of(tx, label_id)?
        .into_iter()
        .filter(|(acct, _)| only.is_none_or(|o| o.provider == PROVIDER_GOOGLE && o.email == acct))
        .collect();
    if groups.is_empty() {
        return Ok(());
    }
    let mut all = read_ops(tx)?;
    for (acct, external_id) in groups {
        let ops = all.entry(acct).or_default();
        // A rename already owed keeps the name Google really had: the label's name at send time is
        // always its latest, so a second rename needs no second entry.
        let queued = ops.iter().any(|o| {
            o.kind == OP_RENAME && o.label_id == Some(label_id) && o.external_id == external_id
        });
        if !queued {
            ops.push(LabelOp {
                kind: OP_RENAME.into(),
                label_id: Some(label_id),
                external_id,
                from: Some(from.to_string()),
            });
        }
    }
    write_ops(tx, &all)
}

/// The name Google's group had when PM queued a rename for it, while that rename is still owed.
pub fn pending_rename_from(
    conn: &Connection,
    acct: Acct,
    external_id: &str,
) -> Result<Option<String>> {
    Ok(label_ops(conn, acct)?
        .into_iter()
        .find(|o| o.kind == OP_RENAME && o.external_id == external_id)
        .and_then(|o| o.from))
}

/// A label is about to be deleted in PM: every account that has a group for it is owed a delete
/// (`deleteContacts=false`: the people stay). Call before the label's row goes, which takes its
/// links with it.
pub fn queue_label_delete(tx: &Connection, label_id: i64) -> Result<()> {
    let groups = groups_of(tx, label_id)?;
    if groups.is_empty() {
        return Ok(());
    }
    let mut all = read_ops(tx)?;
    for (acct, external_id) in groups {
        // An account whose lists are left alone is owed no delete: keeping them in sync again brings
        // the group back as a label, where a queued delete would take it from Google long after.
        let owed = crate::contacts_accounts::sends_lists_for(tx, Acct::google(&acct))?;
        let ops = all.entry(acct).or_default();
        // A rename of a label that is going is moot.
        ops.retain(|o| o.label_id != Some(label_id));
        if !owed {
            continue;
        }
        let op = LabelOp {
            kind: OP_DELETE.into(),
            label_id: None,
            external_id,
            from: None,
        };
        if !ops.contains(&op) {
            ops.push(op);
        }
    }
    write_ops(tx, &all)
}

/// The address a Google account's owed changes sit under in [`LABEL_OUTBOX_KEY`], and `None` for any
/// other provider's account: the outbox is Google's, so an address another provider shares with a
/// Google account never reads, or clears, that account's changes.
fn ops_key<'a>(acct: Acct<'a>) -> Option<&'a str> {
    (acct.provider == PROVIDER_GOOGLE).then_some(acct.email)
}

/// The label changes an account is owed.
pub fn label_ops(conn: &Connection, acct: Acct) -> Result<Vec<LabelOp>> {
    let Some(key) = ops_key(acct) else {
        return Ok(Vec::new());
    };
    Ok(read_ops(conn)?.remove(key).unwrap_or_default())
}

/// Forget one change (it was sent, or is moot).
pub fn finish_label_op(conn: &Connection, acct: Acct, op: &LabelOp) -> Result<()> {
    let Some(key) = ops_key(acct) else {
        return Ok(());
    };
    let mut all = read_ops(conn)?;
    if let Some(ops) = all.get_mut(key) {
        ops.retain(|o| o != op);
    }
    write_ops(conn, &all)
}

/// Forget the changes owed for one group of an account (`kind` `None`: every kind). Used when the
/// group comes back from Google or is renamed there, which makes PM's pending change moot.
pub fn drop_label_ops(
    conn: &Connection,
    acct: Acct,
    external_id: &str,
    kind: Option<&str>,
) -> Result<()> {
    let Some(key) = ops_key(acct) else {
        return Ok(());
    };
    let mut all = read_ops(conn)?;
    if let Some(ops) = all.get_mut(key) {
        ops.retain(|o| !(o.external_id == external_id && kind.is_none_or(|k| o.kind == k)));
    }
    write_ops(conn, &all)
}

/// Forget every change an account is owed (its links were forgotten, so a group id in an owed rename
/// would otherwise be sent to a group PM no longer knows).
pub fn drop_account_ops(conn: &Connection, acct: Acct) -> Result<()> {
    let Some(key) = ops_key(acct) else {
        return Ok(());
    };
    let mut all = read_ops(conn)?;
    if all.remove(key).is_some() {
        write_ops(conn, &all)?;
    }
    Ok(())
}

// --- fields Google would not keep ---------------------------------------------------------------------

fn read_pm_only(conn: &Connection) -> Result<BTreeMap<i64, Vec<String>>> {
    Ok(db::get_setting(conn, PM_ONLY_KEY)?
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default())
}

/// The fields (words of `merge::Single` and detail kinds, `"label"` for labels) Google didn't keep
/// for a source: PM keeps its value and never sends them again.
pub fn pm_only_fields(conn: &Connection, source_id: i64) -> Result<Vec<String>> {
    Ok(read_pm_only(conn)?.remove(&source_id).unwrap_or_default())
}

/// Note fields Google didn't keep for a source.
pub fn add_pm_only(conn: &Connection, source_id: i64, fields: &[String]) -> Result<()> {
    let mut all = read_pm_only(conn)?;
    let held = all.entry(source_id).or_default();
    for f in fields {
        if !held.contains(f) {
            held.push(f.clone());
        }
    }
    held.sort();
    write_pm_only(conn, &all)
}

/// Forget a source's PM-only fields (its link ended, or the user switched it off).
pub fn clear_pm_only(conn: &Connection, source_id: i64) -> Result<()> {
    let mut all = read_pm_only(conn)?;
    if all.remove(&source_id).is_some() {
        write_pm_only(conn, &all)?;
    }
    Ok(())
}

fn write_pm_only(conn: &Connection, all: &BTreeMap<i64, Vec<String>>) -> Result<()> {
    if all.is_empty() {
        db::delete_setting(conn, PM_ONLY_KEY)
    } else {
        db::set_setting(
            conn,
            PM_ONLY_KEY,
            &serde_json::to_string(all).unwrap_or_default(),
        )
    }
}

// --- a person waiting to be sent -------------------------------------------------------------------------

/// Give a person a `pending_create` source on `acct`: `dirty_at` set means "not sent yet", and the
/// record reads "Waiting to send to Google." until the outbound pass sends it. Refuses (returns
/// `false`) a person who already has a live link or a waiting create on the account, one in
/// Trash, or one who doesn't exist.
pub fn add_pending_create(tx: &Connection, person_id: i64, acct: Acct) -> Result<bool> {
    require_transaction(tx)?;
    let person: Option<bool> = tx
        .query_row(
            "SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1",
            params![person_id],
            |r| r.get(0),
        )
        .optional()?;
    if person != Some(false) {
        return Ok(false);
    }
    let blocking: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_sources WHERE person_id = ?1 AND provider = ?2 \
            AND account = ?3 AND state IN ('linked', 'pending_create', 'local_only', 'gone', 'pending_delete'))",
        params![person_id, acct.provider, acct.email],
        |r| r.get(0),
    )?;
    if blocking {
        return Ok(false);
    }
    let stamp = super::now(tx)?;
    tx.execute(
        "INSERT INTO person_sources(person_id, provider, account, state, dirty_at) \
         VALUES (?1, ?2, ?3, 'pending_create', ?4)",
        params![person_id, acct.provider, acct.email, stamp],
    )?;
    Ok(true)
}
