// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM owes Google and iCloud (spec 7.5, "Dirty"): marking a person's links for sending when PM
//! writes a field a provider holds, and the small outboxes that have no table of their own (none
//! needed a migration): a label renamed or deleted in PM, and the fields Google would not keep.
//!
//! **What marks.** Any PM write to a Google-mapped field of a person with a `linked` account source
//! sets that source's `dirty_at`, whatever the sending state: names, birthday, notes, mapped
//! details, star and labels. Never PM-only fields (where you met, where they are now), the timeline
//! or projects, and never the link a sync is applying: that path writes its own SQL, and marks only the
//! person's other links ([`mark_elsewhere`]). A write that may or may not change a
//! mapped field (a save, a merge) is [`Watch`]ed: the person's mapped fields are digested before and
//! after, and only a difference marks.
//!
//! **Over-marking is safe, under-marking is not.** Every send is diffed against a fresh read of
//! the contact (R1), so a source marked for nothing sends nothing; a change never marked would
//! never be sent.
//!
//! Not model-path code (E13; I-40). No value reaches a log or an error.

use std::collections::{BTreeMap, HashSet};

use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::card::Card;
use super::fold::fold_key;
use super::{
    get_person_core, require_transaction, PROVIDER_GOOGLE, PROVIDER_ICLOUD, PROVIDER_VCARD,
    STATE_GONE, STATE_IGNORED, STATE_LINKED, STATE_LOCAL_ONLY, STATE_PENDING_CREATE,
    STATE_PENDING_DELETE,
};
use crate::contacts_accounts::{Acct, AcctKey};
use crate::contacts_sync::groups;
use crate::db;
use crate::error::Result;
use crate::people_google::map::MAPPED_KINDS;
use crate::people_google::merge::Conflict;

/// `settings` key holding the labels PM renamed or deleted that an account hasn't been told about.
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

/// Something of a person changed that came by one of their links (its contact changed, or the user took
/// its answer to a question): their other links are marked, so it goes on to the contacts PM sends to.
/// `link` is the one it came by, which has it (`None`: one that isn't made yet), on the account `from`.
/// Two people merged into one can have two contacts on one account, and each is a link of its own here.
/// Only another account of the same provider is left out: there a change that came from the first waits
/// for PM's next edit of the person, as it always has.
pub fn mark_elsewhere(
    tx: &Connection,
    person_id: i64,
    from: Acct,
    link: Option<i64>,
) -> Result<()> {
    require_transaction(tx)?;
    let mut stmt = tx.prepare_cached(
        "SELECT id FROM person_sources \
          WHERE person_id = ?1 AND state = ?2 AND provider <> ?3 \
            AND (provider <> ?4 OR account = ?5) AND id IS NOT ?6",
    )?;
    let others = stmt
        .query_map(
            params![
                person_id,
                STATE_LINKED,
                PROVIDER_VCARD,
                from.provider,
                from.email,
                link
            ],
            |r| r.get(0),
        )?
        .collect::<std::result::Result<Vec<i64>, _>>()?;
    drop(stmt);
    mark_sources(tx, &others)?;
    Ok(())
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

/// One provider's accounts among `accounts`.
pub fn of_provider(accounts: &[AcctKey], provider: &str) -> Vec<AcctKey> {
    let theirs = accounts.iter().filter(|a| a.provider == provider);
    theirs.cloned().collect()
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

/// One label change an account hasn't been told about.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LabelOp {
    /// [`OP_RENAME`], [`OP_DELETE`] or [`OP_MAKE`].
    pub kind: String,
    /// The label (for a rename). A deleted one has no row any more, so a delete has it only once the user has
    /// put the label back ([`keep_list`]).
    #[serde(default)]
    pub label_id: Option<i64>,
    /// The Google group, `contactGroups/<id>`, or the path of an iCloud list.
    pub external_id: String,
    /// For a rename: the name the group had in Google when PM queued it. A group listing that still
    /// carries this name changed only its etag, so PM's name and the rename stand; any other name is
    /// Google's own rename, which wins.
    #[serde(default)]
    pub from: Option<String>,
    /// For the delete of an iCloud list: what it is checked against before it goes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check: Option<ListCheck>,
    /// For a Google group PM asked for ([`OP_MAKE`]): when it last did, an instant. For a delete: when its
    /// request went out, until PM is told that nothing came of it. It may have arrived, so it can't be
    /// called off any more ([`crate::contacts_sync::label_undo`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    /// For the rename of a Google group: the names PM has asked for and had no answer about. A listing
    /// that says one of them is PM's own rename having arrived, and nobody's at Google.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sent: Vec<String>,
}

/// What stands between a label deleted in PM and the iCloud list it was. iCloud deletes a card whatever
/// condition the request carries, so the list is read first, and one that isn't as PM last read it is the
/// user's to decide about, like a contact ([`super::deletes`]). It outlives the label, so it holds the
/// name to ask by.
#[derive(Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ListCheck {
    pub name: String,
    /// The list's version when PM last read or wrote it.
    #[serde(default)]
    pub version: Option<String>,
    /// The version the user was asked about, and when.
    #[serde(default)]
    pub asked: Option<(String, String)>,
    /// What they said: delete it anyway (`true`), or keep it.
    #[serde(default)]
    pub anyway: Option<bool>,
}

impl LabelOp {
    pub fn is_delete_of(&self, external_id: &str) -> bool {
        self.kind == OP_DELETE && self.external_id == external_id
    }

    fn is_rename_of(&self, external_id: &str) -> bool {
        self.kind == OP_RENAME && self.external_id == external_id
    }

    fn is_make_for(&self, label_id: i64) -> bool {
        self.kind == OP_MAKE && self.label_id == Some(label_id)
    }

    /// Whether this is a delete the user has been asked about and hasn't answered.
    pub fn is_asked(&self) -> bool {
        let check = self.check.as_ref();
        check.is_some_and(|c| c.asked.is_some() && c.anyway.is_none())
    }

    /// Whether this is a delete the user called off when asked: the list stays, and is a label again the
    /// next time PM reads it.
    pub fn is_kept(&self) -> bool {
        self.check.as_ref().is_some_and(|c| c.anyway == Some(false))
    }
}

pub const OP_RENAME: &str = "rename";
pub const OP_DELETE: &str = "delete";
/// A Google group PM asked to be made for a label, and hasn't heard about: nothing that is owed, but how
/// the group is known for the label's when it turns up. Google takes no id with it, so all it can be
/// known by is the name it was asked for by (`from`), which the label may not have any more. Of an iCloud
/// list, which is known by its path: one that was asked for and not made ([`note_list_not_made`]).
pub const OP_MAKE: &str = "make";
/// How long after PM asked a group still unlisted is taken for one that never was: Google's changes can
/// take minutes to show.
const MADE_WITHIN_MINUTES: i64 = 15;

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

/// The Google groups and iCloud lists a label is, per account (links with an id only), each with its
/// version as stored.
fn groups_of(conn: &Connection, label_id: i64) -> Result<Vec<(AcctKey, String, Option<String>)>> {
    let mut stmt = conn.prepare(
        "SELECT provider, account, external_id, etag FROM label_sources \
          WHERE label_id = ?1 AND external_id IS NOT NULL",
    )?;
    let rows = stmt
        .query_map(params![label_id], |r| {
            let acct = AcctKey {
                provider: r.get(0)?,
                email: r.get(1)?,
            };
            Ok((acct, r.get(2)?, r.get(3)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// A label was renamed in PM from `from`: every account that has a group for it is owed a rename.
pub fn queue_label_rename(tx: &Connection, label_id: i64, from: &str) -> Result<()> {
    queue_renames(tx, label_id, from, false, |_| true)
}

/// [`queue_label_rename`] for one account only, as when the user keeps PM's name against a rename that
/// account's Google made (`from` is then Google's name).
pub fn queue_label_rename_for(
    tx: &Connection,
    label_id: i64,
    only: Acct,
    from: &str,
) -> Result<()> {
    queue_renames(tx, label_id, from, true, |acct| acct == only.key())
}

/// The group of a label called `merged` is the label's it was merged into now (`kept`), and is owed that
/// one's name. A rename it was owed already stays one from the name the group really has.
pub fn queue_merged_rename(
    tx: &Connection,
    kept: i64,
    only: Acct,
    external_id: &str,
    merged: &str,
) -> Result<()> {
    let mut owed = false;
    change_ops(tx, only, |ops| {
        for op in ops.iter_mut().filter(|o| o.is_rename_of(external_id)) {
            op.label_id = Some(kept);
            owed = true;
        }
    })?;
    if owed {
        return Ok(());
    }
    queue_label_rename_for(tx, kept, only, merged)
}

/// A group was renamed in one account, and its label with it: the person's other provider is owed the
/// name, like anything else that came from the first ([`mark_elsewhere`]).
pub fn queue_label_rename_elsewhere(
    tx: &Connection,
    label_id: i64,
    renamed_in: Acct,
    from: &str,
) -> Result<()> {
    let elsewhere = |acct: AcctKey| acct.provider != renamed_in.provider;
    queue_renames(tx, label_id, from, false, elsewhere)
}

/// A label follows its parent, whose group was renamed in one account: that account is owed the label's new
/// name, for nobody has given it there, and so are the other providers, which are owed the parent's
/// ([`queue_label_rename_elsewhere`]). Another account of the same provider is owed neither, so there the
/// two still go together.
pub fn queue_label_rename_after(
    tx: &Connection,
    label_id: i64,
    renamed_in: Acct,
    from: &str,
) -> Result<()> {
    let theirs = |acct: AcctKey| acct.provider != renamed_in.provider || acct == renamed_in.key();
    queue_renames(tx, label_id, from, false, theirs)
}

/// `known_now`: `from` is the name the group has this moment, whatever an owed rename was from.
fn queue_renames(
    tx: &Connection,
    label_id: i64,
    from: &str,
    known_now: bool,
    whose: impl Fn(AcctKey) -> bool,
) -> Result<()> {
    let mut groups = groups_of(tx, label_id)?;
    groups.retain(|(acct, ..)| whose(acct.clone()));
    if groups.is_empty() {
        return Ok(());
    }
    let mut all = read_ops(tx)?;
    for (acct, external_id, _) in groups {
        let ops = all.entry(ops_key(acct.as_acct())).or_default();
        // A rename already owed keeps the name Google really had: the label's name at send time is
        // always its latest, so a second rename needs no second entry.
        let queued = ops.iter_mut().find(|o| {
            o.kind == OP_RENAME && o.label_id == Some(label_id) && o.external_id == external_id
        });
        match queued {
            Some(op) if known_now => op.from = Some(from.to_string()),
            Some(_) => {}
            None => ops.push(LabelOp {
                kind: OP_RENAME.into(),
                label_id: Some(label_id),
                external_id,
                from: Some(from.to_string()),
                check: None,
                at: None,
                sent: Vec::new(),
            }),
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
    queue_deletes(tx, label_id, |_| true)
}

/// [`queue_label_delete`] for one account only: two labels are merged that each have a group there, and
/// this one's is left over. Left standing, it would come back as the label that went.
pub fn queue_label_delete_for(tx: &Connection, label_id: i64, only: Acct) -> Result<()> {
    queue_deletes(tx, label_id, |acct| acct == only.key())
}

fn queue_deletes(tx: &Connection, label_id: i64, whose: impl Fn(AcctKey) -> bool) -> Result<()> {
    let mut groups = groups_of(tx, label_id)?;
    groups.retain(|(acct, ..)| whose(acct.clone()));
    if groups.is_empty() {
        return Ok(());
    }
    let name: String = tx.query_row(
        "SELECT name FROM contact_labels WHERE id = ?1",
        params![label_id],
        |r| r.get(0),
    )?;
    let mut all = read_ops(tx)?;
    for (acct, external_id, stored) in groups {
        let acct = acct.as_acct();
        // An account whose lists are left alone is owed no delete: keeping them in sync again brings
        // the group back as a label, where a queued delete would take it from Google long after.
        let owed = crate::contacts_accounts::sends_lists_for(tx, acct)?;
        let ops = all.entry(ops_key(acct)).or_default();
        // A rename of a label that is going is moot.
        ops.retain(|o| o.label_id != Some(label_id));
        if !owed || ops.iter().any(|o| o.is_delete_of(&external_id)) {
            continue;
        }
        let check = (acct.provider == PROVIDER_ICLOUD).then(|| ListCheck {
            name: name.clone(),
            version: groups::read_version(acct, stored.as_deref()).0,
            ..ListCheck::default()
        });
        ops.push(LabelOp {
            kind: OP_DELETE.into(),
            label_id: None,
            external_id,
            from: None,
            check,
            at: None,
            sent: Vec::new(),
        });
    }
    write_ops(tx, &all)
}

// --- a Google group asked for ---

/// Whether PM may ask for a group named `name` for a label: not while one it asked for by another name may
/// still turn up, or the label would have two.
pub fn may_make_group(conn: &Connection, acct: Acct, label_id: i64, name: &str) -> Result<bool> {
    let ops = label_ops(conn, acct)?;
    let mut asked = ops.iter().filter(|o| o.is_make_for(label_id));
    Ok(asked.all(|o| o.from.as_deref() == Some(name)))
}

/// A group named `name` is about to be asked for, for a label.
pub fn note_group_asked(conn: &Connection, acct: Acct, label_id: i64, name: &str) -> Result<()> {
    let mut all = read_ops(conn)?;
    let ops = all.entry(ops_key(acct)).or_default();
    ops.retain(|o| !o.is_make_for(label_id));
    ops.push(LabelOp {
        kind: OP_MAKE.into(),
        label_id: Some(label_id),
        external_id: String::new(),
        from: Some(name.to_string()),
        check: None,
        at: Some(super::now(conn)?),
        sent: Vec::new(),
    });
    write_ops(conn, &all)
}

/// The label's group is known, or was never made.
pub fn forget_group_asked(conn: &Connection, acct: Acct, label_id: i64) -> Result<()> {
    change_ops(conn, acct, |ops| ops.retain(|o| !o.is_make_for(label_id)))
}

/// Google made a group for a label that was deleted while it was being asked for: the group is owed the
/// delete any other of the label's would be.
pub fn queue_group_delete(conn: &Connection, acct: Acct, external_id: &str) -> Result<()> {
    let mut all = read_ops(conn)?;
    all.entry(ops_key(acct)).or_default().push(LabelOp {
        kind: OP_DELETE.into(),
        label_id: None,
        external_id: external_id.to_string(),
        from: None,
        check: None,
        at: None,
        sent: Vec::new(),
    });
    write_ops(conn, &all)
}

/// An iCloud list sent to be made for a label wasn't there when PM looked: it is asked for by the same path
/// the next time ([`list_to_make_again`]), so that should the first turn up late there is still one.
pub fn note_list_not_made(conn: &Connection, acct: Acct, label_id: i64, path: &str) -> Result<()> {
    let mut all = read_ops(conn)?;
    let ops = all.entry(ops_key(acct)).or_default();
    ops.retain(|o| !o.is_make_for(label_id));
    ops.push(LabelOp {
        kind: OP_MAKE.into(),
        label_id: Some(label_id),
        external_id: path.to_string(),
        from: None,
        check: None,
        at: None,
        sent: Vec::new(),
    });
    write_ops(conn, &all)
}

/// The path of the list a label was sent to be given and never got ([`note_list_not_made`]).
pub fn list_to_make_again(conn: &Connection, acct: Acct, label_id: i64) -> Result<Option<String>> {
    let mut ops = label_ops(conn, acct)?.into_iter();
    Ok(ops.find(|o| o.is_make_for(label_id)).map(|o| o.external_id))
}

// --- a Google group renamed ---

/// A group is about to be asked to take `name`. Says whether that has been asked of it before, with no
/// answer.
pub fn note_rename_sent(
    conn: &Connection,
    acct: Acct,
    external_id: &str,
    name: &str,
) -> Result<bool> {
    let mut again = false;
    change_ops(conn, acct, |ops| {
        for op in ops.iter_mut().filter(|o| o.is_rename_of(external_id)) {
            again = op.sent.iter().any(|n| n == name);
            if !again {
                op.sent.push(name.to_string());
            }
        }
    })?;
    Ok(again)
}

/// Whether `name` is one PM asked the group to take without hearing that it did.
pub fn is_rename_sent(
    conn: &Connection,
    acct: Acct,
    external_id: &str,
    name: &str,
) -> Result<bool> {
    let ops = label_ops(conn, acct)?;
    let mut sent = ops.iter().filter(|o| o.is_rename_of(external_id));
    Ok(sent.any(|o| o.sent.iter().any(|n| n == name)))
}

/// The renames of the group that asked for these names never happened (`only` `None`: none of them did).
pub fn forget_rename_sent(
    conn: &Connection,
    acct: Acct,
    external_id: &str,
    only: Option<&str>,
) -> Result<()> {
    change_ops(conn, acct, |ops| {
        for op in ops.iter_mut().filter(|o| o.is_rename_of(external_id)) {
            op.sent.retain(|n| only.is_some_and(|only| n != only));
        }
    })
}

/// The label a group with this folded name was asked for, when PM hasn't heard what became of it.
pub fn group_asked_for(conn: &Connection, acct: Acct, key: &str) -> Result<Option<i64>> {
    let mut ops = label_ops(conn, acct)?.into_iter();
    let asked =
        ops.find(|o| o.kind == OP_MAKE && o.from.as_deref().map(fold_key).as_deref() == Some(key));
    Ok(asked.and_then(|o| o.label_id))
}

/// The groups have been listed at `now`: one asked for long enough before that, and not among them, never
/// was. A group of the name that comes later is somebody else's.
pub fn give_up_on_groups_asked(conn: &Connection, acct: Acct, now: DateTime<Utc>) -> Result<()> {
    let long_ago = |at: &Option<String>| {
        let at = at
            .as_deref()
            .and_then(|t| DateTime::parse_from_rfc3339(t).ok());
        at.is_none_or(|at| now - at.with_timezone(&Utc) >= Duration::minutes(MADE_WITHIN_MINUTES))
    };
    let ops = label_ops(conn, acct)?;
    if !ops.iter().any(|o| o.kind == OP_MAKE && long_ago(&o.at)) {
        return Ok(());
    }
    change_ops(conn, acct, |ops| {
        ops.retain(|o| o.kind != OP_MAKE || !long_ago(&o.at))
    })
}

/// The key an account's owed changes sit under in [`LABEL_OUTBOX_KEY`]: a Google account's bare address
/// (as they have been stored since the outbox began), any other provider's `provider:address`, so two
/// providers at one address never read, or clear, each other's.
fn ops_key(acct: Acct) -> String {
    if acct.provider == PROVIDER_GOOGLE {
        acct.email.to_string()
    } else {
        format!("{}:{}", acct.provider, acct.email)
    }
}

/// The label changes an account is owed.
pub fn label_ops(conn: &Connection, acct: Acct) -> Result<Vec<LabelOp>> {
    Ok(read_ops(conn)?.remove(&ops_key(acct)).unwrap_or_default())
}

/// The iCloud lists the user is being asked about, their labels deleted in PM and the lists changed
/// since, with the account each is on (`only`: that account's).
pub fn list_deletes_asked(
    conn: &Connection,
    only: Option<Acct>,
) -> Result<Vec<(AcctKey, LabelOp)>> {
    let mut out = Vec::new();
    for (key, ops) in read_ops(conn)? {
        let Some(email) = key.strip_prefix(&ops_key(Acct::new(PROVIDER_ICLOUD, ""))) else {
            continue;
        };
        let acct = Acct::new(PROVIDER_ICLOUD, email);
        if only.is_some_and(|o| o.key() != acct.key()) {
            continue;
        }
        let asked = ops.into_iter().filter(LabelOp::is_asked);
        out.extend(asked.map(|op| (acct.key(), op)));
    }
    Ok(out)
}

/// The names (folded) of the account's iCloud lists whose delete is still to come, or is being asked
/// about. A label made anew under one of them waits for that to be settled: it would get a second list
/// of the name beside the first.
pub fn lists_going(conn: &Connection, acct: Acct) -> Result<HashSet<String>> {
    let ops = label_ops(conn, acct)?.into_iter();
    let going = ops.filter(|o| o.kind == OP_DELETE);
    Ok(going
        .filter_map(|o| o.check)
        .map(|c| fold_key(&c.name))
        .collect())
}

/// Forget one change (it was sent, or is moot).
pub fn finish_label_op(conn: &Connection, acct: Acct, op: &LabelOp) -> Result<()> {
    change_ops(conn, acct, |ops| ops.retain(|o| o != op))
}

/// Change what an account is owed, in one write.
pub fn change_ops(conn: &Connection, acct: Acct, f: impl FnOnce(&mut Vec<LabelOp>)) -> Result<()> {
    let mut all = read_ops(conn)?;
    let Some(ops) = all.get_mut(&ops_key(acct)) else {
        return Ok(());
    };
    f(ops);
    write_ops(conn, &all)
}

/// Answer the question about an iCloud list that changed after its label was deleted in PM.
pub fn answer_list_delete(
    tx: &Connection,
    acct: Acct,
    external_id: &str,
    anyway: bool,
) -> Result<()> {
    require_transaction(tx)?;
    let mut open = false;
    change_ops(tx, acct, |ops| {
        let mut ops = ops.iter_mut();
        let asked = ops.find(|o| o.is_delete_of(external_id) && o.is_asked());
        if let Some(check) = asked.and_then(|o| o.check.as_mut()) {
            (open, check.anyway) = (true, Some(anyway));
        }
    })?;
    if open {
        Ok(())
    } else {
        Err(super::refuse("That question has already been answered."))
    }
}

/// The delete of a group is about to go out (`out`), or was turned away and changed nothing. Says whether
/// it is owed: called off meanwhile, it must not go.
pub fn note_delete_out(
    conn: &Connection,
    acct: Acct,
    external_id: &str,
    out: bool,
) -> Result<bool> {
    let at = out.then(|| super::now(conn)).transpose()?;
    let mut owed = false;
    change_ops(conn, acct, |ops| {
        for op in ops.iter_mut().filter(|o| o.is_delete_of(external_id)) {
            (op.at, owed) = (at.clone(), true);
        }
    })?;
    Ok(owed)
}

/// The user took back the deletion of `label`, whose list may have gone by now: nothing more is sent, and
/// the list is the label's again if it is found ([`LabelOp::is_kept`]).
pub fn keep_list(conn: &Connection, acct: Acct, label: i64, external_id: &str) -> Result<()> {
    change_ops(conn, acct, |ops| {
        for op in ops.iter_mut().filter(|o| o.is_delete_of(external_id)) {
            op.check.get_or_insert_with(ListCheck::default).anyway = Some(false);
            op.label_id = Some(label);
        }
    })
}

/// The label a list is kept for ([`keep_list`]).
pub fn list_kept_for(conn: &Connection, acct: Acct, external_id: &str) -> Result<Option<i64>> {
    let mut ops = label_ops(conn, acct)?.into_iter();
    let kept = ops.find(|o| o.is_delete_of(external_id) && o.is_kept());
    Ok(kept.and_then(|o| o.label_id))
}

/// Forget the changes owed for one group of an account (`kind` `None`: every kind). Used when the
/// group comes back from Google or is renamed there, which makes PM's pending change moot.
pub fn drop_label_ops(
    conn: &Connection,
    acct: Acct,
    external_id: &str,
    kind: Option<&str>,
) -> Result<()> {
    change_ops(conn, acct, |ops| {
        ops.retain(|o| !(o.external_id == external_id && kind.is_none_or(|k| o.kind == k)));
    })
}

/// Forget every change an account is owed (its links were forgotten, so a group id in an owed rename
/// would otherwise be sent to a group PM no longer knows).
pub fn drop_account_ops(conn: &Connection, acct: Acct) -> Result<()> {
    let mut all = read_ops(conn)?;
    if all.remove(&ops_key(acct)).is_some() {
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

/// Set once [`retry_dated_entries`] has run.
const DATED_RETRIED_KEY: &str = "contacts_dated_entries_retried";

/// Until 3.266.4 a job, a school or a date known by its month read as one Google hadn't kept, because Google
/// gives a month back as its first day, and PM stopped sending that kind for the contact. Which marks came of
/// that can't be told any more, so all of the three kinds go, once: what Google really doesn't keep is noted
/// again at the next send. But a date since cut to a year is no longer known for the one Google has, which
/// the next send would remove: with a year alone in PM and any date in Google, dates stay marked. The keys
/// kept for such a date are made anew as well, as `value_key` makes them now. Returns how many contacts.
pub(crate) fn retry_dated_entries(conn: &Connection) -> Result<usize> {
    if db::get_setting(conn, DATED_RETRIED_KEY)?.is_some() {
        return Ok(0);
    }
    super::in_tx(conn, |tx| {
        let mut all = read_pm_only(tx)?;
        let google: HashSet<i64> = tx
            .prepare("SELECT id FROM person_sources WHERE provider = ?1")?
            .query_map(params![PROVIDER_GOOGLE], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        let cut: HashSet<i64> = tx
            .prepare(
                "SELECT s.id FROM person_sources s JOIN person_details d ON d.person_id = s.person_id \
                  WHERE d.kind = 'date' AND d.value GLOB '[0-9][0-9][0-9][0-9]' \
                    AND instr(s.snapshot, '\"kind\":\"date\"') > 0",
            )?
            .query_map([], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        let mut again = Vec::new();
        for (source, fields) in &mut all {
            let before = fields.len();
            if google.contains(source) {
                fields.retain(|f| match f.as_str() {
                    "work" | "school" => false,
                    "date" => cut.contains(source),
                    _ => true,
                });
            }
            if fields.len() < before {
                again.push(*source);
            }
        }
        all.retain(|_, fields| !fields.is_empty());
        write_pm_only(tx, &all)?;
        mark_sources(tx, &again)?;
        tx.execute(
            "UPDATE person_details SET value_key = value || '-01', \
                    src_key = CASE WHEN src_key = value THEN value || '-01' \
                         ELSE replace(src_key, '\"' || value || '\"', '\"' || value || '-01\"') END \
              WHERE kind = 'date' AND value GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'",
            [],
        )?;
        db::set_setting(tx, DATED_RETRIED_KEY, "1")?;
        Ok(again.len())
    })
}

// --- what stays in PM, and what PM called someone -------------------------------------------------

/// Both are settings keyed by source id, holding contact values: the settings browser redacts them.
const KEPT_KEY: &str = "contacts_kept_in_pm";
const FORMER_KEY: &str = "contacts_former_names";
/// The most earlier names kept for one link.
const FORMER_MAX: usize = 8;

fn read_map<T: serde::de::DeserializeOwned>(
    conn: &Connection,
    key: &str,
) -> Result<BTreeMap<i64, Vec<T>>> {
    Ok(db::get_setting(conn, key)?
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default())
}

fn write_map<T: serde::Serialize>(
    conn: &Connection,
    key: &str,
    all: &BTreeMap<i64, Vec<T>>,
) -> Result<()> {
    if all.is_empty() {
        db::delete_setting(conn, key)
    } else {
        db::set_setting(conn, key, &serde_json::to_string(all).unwrap_or_default())
    }
}

/// The changes of PM's that couldn't be written to a source's contact and that the user chose to keep:
/// none is sent or asked about again while both sides say what they said then.
pub fn kept_in_pm(conn: &Connection, source_id: i64) -> Result<Vec<Conflict>> {
    Ok(read_map(conn, KEPT_KEY)?
        .remove(&source_id)
        .unwrap_or_default())
}

/// Note one, in place of an earlier one about the same thing.
pub fn keep_in_pm(conn: &Connection, source_id: i64, entry: &Conflict) -> Result<()> {
    let mut all: BTreeMap<i64, Vec<Conflict>> = read_map(conn, KEPT_KEY)?;
    let held = all.entry(source_id).or_default();
    held.retain(|c| {
        (&c.field, &c.item_key, &c.attribute) != (&entry.field, &entry.item_key, &entry.attribute)
    });
    held.push(entry.clone());
    write_map(conn, KEPT_KEY, &all)
}

/// The names PM has called someone before the user renamed them, for one of their links.
pub fn former_names(conn: &Connection, source_id: i64) -> Result<Vec<String>> {
    Ok(read_map(conn, FORMER_KEY)?
        .remove(&source_id)
        .unwrap_or_default())
}

/// Forget these of a link's: its contact has been given a later one.
pub fn forget_former_names(conn: &Connection, source_id: i64, names: &[String]) -> Result<()> {
    let mut all: BTreeMap<i64, Vec<String>> = read_map(conn, FORMER_KEY)?;
    let Some(held) = all.get_mut(&source_id) else {
        return Ok(());
    };
    held.retain(|name| !names.contains(name));
    all.retain(|_, held| !held.is_empty());
    write_map(conn, FORMER_KEY, &all)
}

/// Note a name PM no longer has for someone, on each of their account links but `by`, the one the new name
/// came by: a contact with no name parts that still says it can then be given the new one. A link that is
/// switched off for now, or whose create hasn't been answered, is told too.
pub fn add_former_name(
    conn: &Connection,
    person_id: i64,
    name: &str,
    by: Option<i64>,
) -> Result<()> {
    let mut stmt = conn.prepare(
        "SELECT id FROM person_sources \
          WHERE person_id = ?1 AND provider <> ?2 AND state <> ?3 AND id IS NOT ?4",
    )?;
    let links = stmt
        .query_map(params![person_id, PROVIDER_VCARD, STATE_IGNORED, by], |r| {
            r.get(0)
        })?
        .collect::<std::result::Result<Vec<i64>, _>>()?;
    if links.is_empty() {
        return Ok(());
    }
    let mut all: BTreeMap<i64, Vec<String>> = read_map(conn, FORMER_KEY)?;
    for source_id in links {
        let held = all.entry(source_id).or_default();
        held.retain(|n| n != name);
        held.push(name.to_string());
        let extra = held.len().saturating_sub(FORMER_MAX);
        held.drain(..extra);
    }
    write_map(conn, FORMER_KEY, &all)
}

/// Forget a source's PM-only fields, and what stays in PM for it (its link ended, or the user switched
/// it off).
pub fn clear_pm_only(conn: &Connection, source_id: i64) -> Result<()> {
    let mut kept: BTreeMap<i64, Vec<Conflict>> = read_map(conn, KEPT_KEY)?;
    if kept.remove(&source_id).is_some() {
        write_map(conn, KEPT_KEY, &kept)?;
    }
    let mut former: BTreeMap<i64, Vec<String>> = read_map(conn, FORMER_KEY)?;
    if former.remove(&source_id).is_some() {
        write_map(conn, FORMER_KEY, &former)?;
    }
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

/// Whether the person has a contact on `acct` already, or a create that is out, by any link but `except`:
/// a link that is live, switched off, gone or waiting to be deleted, or a create that was sent and not
/// answered. One more create would make them a second contact.
pub fn has_contact_on(
    conn: &Connection,
    person_id: i64,
    acct: Acct,
    except: Option<i64>,
) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_sources WHERE person_id = ?1 AND provider = ?2 \
            AND account = ?3 AND id IS NOT ?4 \
            AND (state IN (?5, ?6, ?7, ?8) OR (state = ?9 AND dirty_at IS NULL)))",
        params![
            person_id,
            acct.provider,
            acct.email,
            except,
            STATE_LINKED,
            STATE_LOCAL_ONLY,
            STATE_GONE,
            STATE_PENDING_DELETE,
            STATE_PENDING_CREATE
        ],
        |r| r.get(0),
    )?)
}

/// Drop a create that is about to be sent for someone who has a contact on the account by now
/// ([`has_contact_on`]): two people merged into one, one of them on their way. Says whether it did.
pub fn drop_covered_create(
    tx: &Connection,
    source_id: i64,
    person_id: i64,
    acct: Acct,
) -> Result<bool> {
    require_transaction(tx)?;
    if !has_contact_on(tx, person_id, acct, Some(source_id))? {
        return Ok(false);
    }
    clear_pm_only(tx, source_id)?;
    tx.execute(
        "DELETE FROM person_sources WHERE id = ?1 AND state = ?2",
        params![source_id, STATE_PENDING_CREATE],
    )?;
    Ok(true)
}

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
