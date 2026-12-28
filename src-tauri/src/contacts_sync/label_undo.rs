// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A label deleted in PM, and its Undo.
//!
//! Deleting a label owes each account that keeps its lists in sync a delete of the label's group there
//! ([`outbox::queue_label_delete`]). Undo has to call that off, and give the label back the very group it
//! had: a new one would hold only the people PM knows in that account, where the old one may name contacts
//! PM never linked and people who are switched off for the account. So what the label was is held in memory
//! while Undo is offered: its links to the groups, and which contacts were last agreed to be in them.
//!
//! **Once the delete has gone, it is gone.** The label then comes back with no group, and is given a new
//! one like any other label. One whose request has gone out and not been answered ([`LabelOp::at`]) may be
//! either: an iCloud list is looked for, and is the label's again if it is still there; a Google group's
//! delete stays owed, and the label waits for it to end.
//!
//! An account that was owed no delete (its lists are left alone or were copied once) has its link put back
//! as it was, and so has a label kept in PM only.
//!
//! **A label under another goes back under it,** whatever that one is called by now, and the labels that were
//! under it, which its going moved up, go back under it if they are still where that left them. Their groups
//! follow by ordinary renames, and so does its own if its name isn't the one it had.
//!
//! [`LabelOp::at`]: crate::people::outbox::LabelOp::at

use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OptionalExtension};

use super::groups::{self, SeenVersion};
use crate::contacts_accounts::{Acct, AcctKey};
use crate::error::{Error, Result};
use crate::people::fold::fold_key;
use crate::people::labels::{self, Spot, Sublabel};
use crate::people::outbox::{self, OP_DELETE, OP_RENAME};
use crate::people::{
    self, touch_people, LABELS_PER_PERSON_MAX, PROVIDER_ICLOUD, PROVIDER_VCARD, STATE_LINKED,
};
use crate::people_google::map::Snap;

/// How many deleted labels are held at once.
const SHELF_MAX: usize = 20;

fn refuse(words: &str) -> Error {
    Error::Other(words.into())
}

/// What a label was in one account.
struct Was {
    acct: AcctKey,
    /// Its group; `None` for a label kept in PM only.
    group: Option<String>,
    version: Option<String>,
    /// Deleting the label owed the account a delete of the group.
    owed: bool,
    /// The name the group had, for a label whose rename hadn't been sent yet.
    renamed_from: Option<String>,
}

/// A label as it was before it was deleted. Holds its name, so it derives no `Debug`.
pub struct DeletedLabel {
    id: i64,
    ident: String,
    name: String,
    key: String,
    created_at: String,
    /// Where it sat among the labels.
    spot: Spot,
    /// The labels directly under it, and where its going left each.
    sublabels: Vec<Sublabel>,
    /// Everyone who carried it, in Trash or not.
    carriers: Vec<i64>,
    groups: Vec<Was>,
    /// The links (`person_sources.id`) whose contact was last agreed to be in the label's group.
    agreed: Vec<(i64, AcctKey)>,
}

/// The links whose agreed copy names the label.
fn agreed_with(conn: &Connection, key: &str) -> Result<Vec<(i64, AcctKey)>> {
    let mut stmt = conn.prepare(
        "SELECT id, provider, account, snapshot FROM person_sources WHERE snapshot IS NOT NULL",
    )?;
    let rows = stmt
        .query_map([], |r| {
            let acct = AcctKey {
                provider: r.get(1)?,
                email: r.get(2)?,
            };
            Ok((r.get::<_, i64>(0)?, acct, r.get::<_, String>(3)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let has_it = |text: &str| {
        Snap::parse(text).is_some_and(|s| s.card.labels.iter().any(|l| fold_key(l) == key))
    };
    Ok(rows
        .into_iter()
        .filter(|(.., text)| has_it(text))
        .map(|(id, acct, _)| (id, acct))
        .collect())
}

/// Delete a label ([`people::delete_label_in`]) and say what it was, for [`undo`]. `None`: there was no
/// such label.
pub fn delete(tx: &Connection, label_id: i64) -> Result<Option<DeletedLabel>> {
    people::require_transaction(tx)?;
    let row: Option<(String, String, String, String)> = tx
        .query_row(
            "SELECT uid, name, name_key, created_at FROM contact_labels WHERE id = ?1",
            params![label_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((ident, name, key, created_at)) = row else {
        return Ok(None);
    };
    let carriers = {
        let mut stmt = tx.prepare("SELECT person_id FROM person_labels WHERE label_id = ?1")?;
        let rows = stmt
            .query_map(params![label_id], |r| r.get(0))?
            .collect::<std::result::Result<Vec<i64>, _>>()?;
        rows
    };
    let mut groups = {
        let mut stmt = tx.prepare(
            "SELECT provider, account, external_id, etag FROM label_sources WHERE label_id = ?1",
        )?;
        let rows = stmt
            .query_map(params![label_id], |r| {
                Ok(Was {
                    acct: AcctKey {
                        provider: r.get(0)?,
                        email: r.get(1)?,
                    },
                    group: r.get(2)?,
                    version: r.get(3)?,
                    owed: false,
                    renamed_from: None,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    for was in &mut groups {
        let ops = outbox::label_ops(tx, was.acct.as_acct())?.into_iter();
        let mut renames = ops.filter(|o| o.kind == OP_RENAME && o.label_id == Some(label_id));
        was.renamed_from = renames.next().and_then(|o| o.from);
    }
    let agreed = agreed_with(tx, &key)?;
    let spot = labels::spot_of(tx, label_id)?;
    let sublabels = people::delete_label_in(tx, label_id)?.sublabels;
    for was in &mut groups {
        let Some(group) = &was.group else { continue };
        let ops = outbox::label_ops(tx, was.acct.as_acct())?;
        was.owed = ops.iter().any(|o| o.is_delete_of(group));
    }
    Ok(Some(DeletedLabel {
        id: label_id,
        ident,
        name,
        key,
        created_at,
        spot,
        sublabels,
        carriers,
        groups,
        agreed,
    }))
}

/// Put a deleted label back: on the same people, and with the same groups wherever the delete they were
/// owed can still be called off. A label made anew under the name meanwhile (or brought back by a sync)
/// is the one it becomes.
pub fn undo(tx: &Connection, was: &DeletedLabel) -> Result<()> {
    people::require_transaction(tx)?;
    let (parent, name) = was.spot.now(tx)?;
    let key = fold_key(&name);
    // (A label that was under it may have moved up into the very name: "Tea/Tea" of a deleted "Tea".)
    let anew = |key: &str| -> Result<Option<i64>> {
        let there = groups::label_by_key(tx, key)?;
        Ok(there.filter(|id| was.sublabels.iter().all(|s| s.id != *id)))
    };
    let there = match anew(&was.key)? {
        Some(label) => Some(label),
        None => anew(&key)?,
    };
    let label = there.unwrap_or(was.id);
    if there.is_none() {
        // The same row, id and all: whatever else is noted of the label by its id is of this one. Its name
        // is its own again once the labels under it have made room.
        tx.execute(
            "INSERT INTO contact_labels(id, uid, name, name_key, created_at, parent_id, inherit) \
             VALUES (?1, ?2, ?3, char(31) || ?1, ?4, ?5, ?6)",
            params![
                was.id,
                was.ident,
                name,
                was.created_at,
                parent,
                was.spot.inherit
            ],
        )?;
    }
    labels::reunite_in(tx, label, (parent, name), &was.sublabels)?;
    if there.is_none() {
        if groups::label_by_key(tx, &key)?.is_some() {
            return Err(refuse("A label with that name already exists."));
        }
        tx.execute(
            "UPDATE contact_labels SET name_key = ?2 WHERE id = ?1",
            params![label, key],
        )?;
    }
    let name = groups::label_name(tx, label)?.unwrap_or_default();
    // The group still has the name the label had, which isn't the label's if the one above it was renamed.
    let renamed = (fold_key(&name) != was.key).then(|| was.name.clone());
    // The links that are agreed to be in the label's group again: they owe their account nothing.
    let mut settled = Vec::new();
    for group in &was.groups {
        let acct = group.acct.as_acct();
        if !link_again(tx, acct, label, group)? {
            continue;
        }
        for (link, _) in was.agreed.iter().filter(|(_, on)| *on == group.acct) {
            groups::agree_on(tx, *link, &name, true)?;
            settled.push(*link);
        }
        if let (Some(_), Some(from)) = (
            &group.group,
            group.renamed_from.as_ref().or(renamed.as_ref()),
        ) {
            outbox::queue_label_rename_for(tx, label, acct, from)?;
        }
    }
    label_again(tx, label, &was.carriers, &settled)
}

/// Give the label back what it was in one account. `false`: it is something else there by now, or the
/// group has gone (or may have), and it will be given a new one.
fn link_again(tx: &Connection, acct: Acct, label: i64, was: &Was) -> Result<bool> {
    let ops = outbox::label_ops(tx, acct)?;
    // (An account with nobody in it, and a delete still owed, is one PM knows all the same.)
    let known = !ops.is_empty() || is_known(tx, acct)?;
    if groups::link_row(tx, acct, label)?.is_some() || !known {
        return Ok(false);
    }
    if let Some(group) = &was.group {
        match ops.iter().find(|o| o.is_delete_of(group)) {
            // It is out, and may have arrived.
            Some(op) if op.at.is_some() => {
                if acct.provider == PROVIDER_ICLOUD {
                    outbox::keep_list(tx, acct, label, group)?;
                }
                return Ok(false);
            }
            Some(_) => outbox::drop_label_ops(tx, acct, group, Some(OP_DELETE))?,
            // It was owed and isn't any more: it went, or a sync has brought the group back.
            None if was.owed => return Ok(false),
            None => {}
        }
        let taken: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM label_sources \
              WHERE provider = ?1 AND account = ?2 AND external_id = ?3)",
            params![acct.provider, acct.email, group],
            |r| r.get(0),
        )?;
        if taken {
            return Ok(false);
        }
    }
    tx.execute(
        "INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            label,
            acct.provider,
            acct.email,
            was.group,
            version_to_keep(acct, was)
        ],
    )?;
    Ok(true)
}

/// The version an account's link is put back with. While the delete was owed, a pass took no notice of what
/// changed in the group, so an iCloud list is read at the next one whatever the change list says, as one
/// PM has sent something and heard nothing about is (`outbound_icloud::lists::to_look_for`).
fn version_to_keep(acct: Acct, was: &Was) -> Option<String> {
    let seen = SeenVersion::parse(was.version.as_deref());
    match seen.filter(|_| acct.provider == PROVIDER_ICLOUD && was.owed) {
        Some(mut version) => {
            version.sent.get_or_insert_with(Default::default);
            Some(version.to_json())
        }
        None => was.version.clone(),
    }
}

/// Whether PM still holds anything of the account: its links may have been forgotten meanwhile.
fn is_known(conn: &Connection, acct: Acct) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM person_sources WHERE provider = ?1 AND account = ?2)",
        params![acct.provider, acct.email],
        |r| r.get(0),
    )?)
}

/// Put the label on those of `people` who are still in PM, and mark their links for sending, but for the
/// `settled` ones.
fn label_again(tx: &Connection, label: i64, people: &[i64], settled: &[i64]) -> Result<()> {
    let mut gained = Vec::new();
    for &person in people {
        let added = tx.execute(
            "INSERT OR IGNORE INTO person_labels(person_id, label_id) \
             SELECT id, ?2 FROM people WHERE id = ?1",
            params![person, label],
        )?;
        if added == 0 {
            continue;
        }
        let held: i64 = tx.query_row(
            "SELECT COUNT(*) FROM person_labels WHERE person_id = ?1",
            params![person],
            |r| r.get(0),
        )?;
        if held > LABELS_PER_PERSON_MAX as i64 {
            return Err(refuse("Someone has too many labels to put this one back."));
        }
        gained.push(person);
    }
    touch_people(tx, &gained)?;
    let mut stmt = tx.prepare(
        "SELECT id FROM person_sources WHERE person_id = ?1 AND provider <> ?2 AND state = ?3",
    )?;
    let mut owed = Vec::new();
    for person in &gained {
        let links = stmt
            .query_map(params![person, PROVIDER_VCARD, STATE_LINKED], |r| r.get(0))?
            .collect::<std::result::Result<Vec<i64>, _>>()?;
        owed.extend(links.into_iter().filter(|link| !settled.contains(link)));
    }
    outbox::mark_sources(tx, &owed)?;
    Ok(())
}

/// The deleted labels whose Undo may still be pressed: in memory, in `AppState`, never written anywhere,
/// and let go when the store changes or 20 newer ones push them out.
#[derive(Default)]
pub struct LabelShelf {
    /// Token, store epoch, when it was put here, and the label.
    held: Vec<(String, u64, Instant, DeletedLabel)>,
}

impl LabelShelf {
    /// Hold a label for the store open now (`epoch`), under the token its Undo names it by.
    pub fn put(&mut self, epoch: u64, label: DeletedLabel) -> Result<String> {
        let token = people::new_ident()?;
        self.held
            .push((token.clone(), epoch, Instant::now(), label));
        if self.held.len() > SHELF_MAX {
            self.held.remove(0);
        }
        Ok(token)
    }

    /// Take a label off the shelf: once, and only for the store it was deleted in.
    pub fn take(&mut self, token: &str, epoch: u64) -> Result<DeletedLabel> {
        let at = self
            .held
            .iter()
            .position(|(t, e, ..)| t == token && *e == epoch)
            .ok_or_else(|| refuse("That label can't be put back any more."))?;
        Ok(self.held.remove(at).3)
    }

    /// The groups of the labels deleted less than `offered` before `at`, in the store open now: their
    /// Undo may still be showing, so none is deleted at a provider yet.
    pub fn held_groups(&self, epoch: u64, at: Instant, offered: Duration) -> Vec<String> {
        self.held
            .iter()
            .filter(|(_, e, put, _)| *e == epoch && at.saturating_duration_since(*put) < offered)
            .flat_map(|(.., label)| label.groups.iter().filter_map(|w| w.group.clone()))
            .collect()
    }

    /// Let go of everything: the store has closed.
    pub fn clear(&mut self) {
        self.held.clear();
    }
}
