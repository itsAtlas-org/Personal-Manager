// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The phone was removed on the computer it was linked with. A phone gets lost more easily than a computer, so
//! it gives back what the two had in common: everything the computer is known to have is deleted here. What it
//! doesn't have yet was only ever written on this phone, and stays.
//!
//! Nothing of this is told to anybody as a deletion. Afterwards this store is a device that nobody knows.

use std::collections::BTreeMap;

use rusqlite::{params, Connection, OptionalExtension};

use super::say::Thing;
use super::take::{self, Changed};
use super::{keep, tell};
use crate::error::Result;
use crate::marks::{CARD, MILESTONE, PROJECT, STACK, TASK};

/// `names` as in [`super::talk::Talk::hear`].
pub(super) fn give_back(
    conn: &Connection,
    link: &str,
    names: &mut dyn FnMut(&Connection) -> Result<()>,
) -> Result<Changed> {
    let tx = conn.unchecked_transaction()?;
    let device: Option<String> = tx
        .query_row(
            "SELECT device FROM link_peers WHERE link = ?1",
            [link],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let others: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM link_peers WHERE link <> ?1)",
        [link],
        |r| r.get(0),
    )?;
    let mut changed = Changed::default();
    // Another computer of the person's that is still linked has the same, and may have it here.
    if let Some(device) = device.filter(|_| !others) {
        changed = all_it_has(&tx, &device)?;
        super::handed::give_back(&tx)?;
        changed.links = true;
        tx.execute_batch(
            "DELETE FROM sync_marks WHERE EXISTS (SELECT 1 FROM sync_ids i \
                 WHERE i.kind = sync_marks.kind AND i.uid = sync_marks.uid AND NOT i.there); \
             DELETE FROM sync_ids WHERE NOT there; \
             DELETE FROM sync_aliases; \
             DELETE FROM sync_clashes; \
             DELETE FROM link_me;",
        )?;
    }
    keep::forget(&tx, link)?;
    if changed.projects {
        names(&tx)?;
    }
    tx.commit()?;
    Ok(changed)
}

fn all_it_has(conn: &Connection, device: &str) -> Result<Changed> {
    let at: String = conn.query_row(
        // Later than anything, so that only what it never got outlives it.
        "SELECT MAX(strftime('%Y-%m-%dT%H:%M:%fZ','now'), COALESCE(MAX(at), '')) FROM sync_marks",
        [],
        |r| r.get(0),
    )?;
    let sent: BTreeMap<String, i64> = conn
        .prepare("SELECT kind, sent FROM link_kinds WHERE device = ?1")?
        .query_map([device], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let sent = |kind: &str| sent.get(kind).copied().unwrap_or(0);
    let mut things = Vec::new();
    // What holds others comes after them.
    for kind in [CARD, TASK, STACK, MILESTONE, PROJECT] {
        debug_assert!(tell::kinds().any(|k| k == kind));
        let uids: Vec<String> = conn
            .prepare(
                "SELECT uid FROM sync_ids i WHERE kind = ?1 AND there AND NOT EXISTS ( \
                     SELECT 1 FROM sync_marks m WHERE m.kind = i.kind AND m.uid = i.uid \
                        AND m.turn > ?2 AND (m.via IS NULL OR m.via <> ?3))",
            )?
            .query_map(params![kind, sent(kind), device], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        things.extend(uids.into_iter().map(|uid| Thing {
            kind: kind.to_owned(),
            uid,
            at: at.clone(),
            gone: true,
            whole: false,
            fields: BTreeMap::new(),
            also: Vec::new(),
            once: BTreeMap::new(),
        }));
    }
    let from = take::From {
        device,
        name: "",
        me: "",
        sent: &sent,
        first: &[],
    };
    let (_, changed) = take::take(conn, &from, &things, &mut take::Orders::new(), true)?;
    Ok(changed)
}
