// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What another device has to be told: everything marked since its last answer, but for what came from it.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection};
use serde_json::Value;

use super::cards::Board;
use super::say::{Field, Thing};
use super::store::{self, Fields, Known};
use crate::error::Result;
use crate::marks::{self, CARD, KINDS, MEMORY};

/// All kinds, each after those it can name.
pub(super) fn kinds() -> impl DoubleEndedIterator<Item = &'static str> {
    let told = KINDS.iter().map(|k| k.name).filter(|k| *k != MEMORY);
    told.chain([CARD])
}

/// What `device` doesn't know of `kind` after turn `sent`.
fn changed(conn: &Connection, device: &str, kind: &str, sent: i64) -> Result<Changed> {
    let mut rows = conn.prepare_cached(
        "SELECT uid, field FROM sync_marks \
          WHERE kind = ?1 AND turn > ?2 AND (via IS NULL OR via <> ?3) ORDER BY turn, uid",
    )?;
    let mut all = Changed::default();
    for row in rows.query_map(params![kind, sent, device], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (uid, field) = row?;
        if !all.fields.contains_key(&uid) {
            all.order.push(uid.clone());
        }
        all.fields.entry(uid).or_default().insert(field);
    }
    Ok(all)
}

#[derive(Default)]
struct Changed {
    order: Vec<String>,
    fields: BTreeMap<String, BTreeSet<String>>,
}

/// Everything `device` has to be told of these kinds, in the order in which it can take it: what is there, each
/// after what it names, and then what is gone, the other way round.
pub(super) fn all(
    conn: &Connection,
    device: &str,
    wanted: &[(&'static str, i64, &[String])],
) -> Result<Vec<Thing>> {
    let (mut there, mut gone) = (Vec::new(), Vec::new());
    for (kind, sent, takes) in wanted {
        let Changed { mut order, fields } = changed(conn, device, kind, *sent)?;
        let board = match *kind == CARD && !order.is_empty() {
            true => Board::load(conn)?,
            false => None,
        };
        if let Some(board) = &board {
            order.sort_by_key(|id| board.depth(id));
        }
        let mut gone_now = Vec::new();
        for uid in order {
            let Some(known) = store::known(conn, kind, &uid)? else {
                continue;
            };
            if !known.there {
                gone_now.push(Thing {
                    kind: (*kind).to_owned(),
                    uid,
                    at: known.it.at,
                    gone: true,
                    whole: false,
                    fields: BTreeMap::new(),
                    also: Vec::new(),
                    once: BTreeMap::new(),
                });
                continue;
            }
            let changed = &fields[&uid];
            if let Some(thing) = thing(conn, kind, uid, known, changed, takes, board.as_ref())? {
                there.push(thing);
            }
        }
        gone.push(gone_now);
    }
    there.extend(gone.into_iter().rev().flatten());
    Ok(there)
}

fn thing(
    conn: &Connection,
    kind: &str,
    uid: String,
    known: Known,
    changed: &BTreeSet<String>,
    takes: &[String],
    board: Option<&Board>,
) -> Result<Option<Thing>> {
    let whole = changed.contains("");
    let (now, once) = match marks::kind(kind) {
        Some(table) => (
            store::row(conn, table, &known.key)?,
            match whole {
                true => store::columns(conn, table, table.once, &known.key)?,
                false => None,
            },
        ),
        None => match board {
            Some(board) => (board.fields(conn, &uid)?, None),
            None => (None, None),
        },
    };
    // A board that is gone with its mod deletes no card.
    let Some(mut now) = now else {
        return Ok(None);
    };
    // A card's properties aren't a list that anybody knows, so all of them go.
    now.retain(|name, _| kind == CARD || takes.iter().any(|t| t == name));
    let wanted: Vec<String> = match whole {
        // Those that were taken away have a mark and no value.
        true => now.keys().chain(known.fields.keys()).cloned().collect(),
        false => changed.iter().cloned().collect(),
    };
    let fields: BTreeMap<String, Field> = wanted
        .into_iter()
        .filter(|name| kind == CARD || now.contains_key(name))
        .map(|name| {
            let at = known.of(&name).at.clone();
            let value = now.get(&name).cloned().flatten();
            (name, Field { at, value })
        })
        .collect();
    if fields.is_empty() && !whole {
        return Ok(None);
    }
    let said_once = |all: Fields| -> BTreeMap<String, Value> {
        all.into_iter()
            .filter_map(|(name, value)| Some((name, value?)))
            .collect()
    };
    Ok(Some(Thing {
        kind: kind.to_owned(),
        also: store::other_ids(conn, kind, &uid)?,
        uid,
        at: known.it.at,
        gone: false,
        whole,
        fields,
        once: once.map(said_once).unwrap_or_default(),
    }))
}
