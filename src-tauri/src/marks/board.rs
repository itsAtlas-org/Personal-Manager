// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which cards of the Pinboard changed between one saved board and the next.
//!
//! The board is the mod's own: JSON that PM keeps as it gets it. Of its shape this knows only that a thing is
//! an object with an `id`, and that things lie in `widgets`, in a folder's `children` and in a timeline's
//! `items`. Every other property is a field, whatever it is called, so that a board from a newer mod is
//! followed too. Where things lie on top of one another (the order in `widgets`) is not followed: cards have a
//! place of their own (`rect`).

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

/// The lists a thing can hold other things in. Each is a field of its holder too, as the ids in their order.
pub(crate) const HOLDS: [&str; 2] = ["children", "items"];
/// The field that says which thing holds this one: an id, or nothing for the board itself.
pub(crate) const HELD_BY: &str = "in";

type Cards<'a> = BTreeMap<&'a str, Card<'a>>;

struct Card<'a> {
    held_by: Option<&'a str>,
    it: &'a Map<String, Value>,
}

impl Card<'_> {
    /// The ids in one of its lists, or `None` where there is no list.
    fn order(&self, list: &str) -> Option<Vec<&str>> {
        let held = self.it.get(list)?.as_array()?;
        Some(held.iter().filter_map(id_of).collect())
    }
}

fn id_of(thing: &Value) -> Option<&str> {
    let id = thing.get("id")?.as_str()?;
    (!id.is_empty()).then_some(id)
}

fn collect<'a>(things: &'a Value, held_by: Option<&'a str>, into: &mut Cards<'a>) {
    for thing in things.as_array().into_iter().flatten() {
        let (Some(id), Some(it)) = (id_of(thing), thing.as_object()) else {
            continue;
        };
        if into.contains_key(id) {
            continue; // no board of PM's has an id twice; the first one is it
        }
        into.insert(id, Card { held_by, it });
        for list in HOLDS {
            if let Some(held) = it.get(list) {
                collect(held, Some(id), into);
            }
        }
    }
}

/// Whether `text` is a board. Nothing at all is not one, and neither is JSON of another shape.
fn read(text: Option<&[u8]>) -> Option<Value> {
    let board: Value = serde_json::from_slice(text?).ok()?;
    board.get("widgets")?.is_array().then_some(board)
}

fn cards(board: &Value) -> Cards<'_> {
    let mut found = Cards::new();
    collect(&board["widgets"], None, &mut found);
    found
}

/// The fields in which `new` differs from `old`.
fn fields<'a>(old: &Card<'a>, new: &Card<'a>) -> Vec<&'a str> {
    let mut changed: Vec<&str> = old
        .it
        .keys()
        .chain(new.it.keys().filter(|k| !old.it.contains_key(*k)))
        .map(String::as_str)
        .filter(|name| *name != "id")
        .filter(|name| match HOLDS.contains(name) {
            true => old.order(name) != new.order(name),
            false => old.it.get(*name) != new.it.get(*name),
        })
        .collect();
    if old.held_by != new.held_by {
        changed.push(HELD_BY);
    }
    changed
}

/// What changed from `old` to `new`, as JSON: `[id, field, there]` for each change. With no field the card
/// itself was made (`there` 1) or is gone (0).
///
/// A board that can't be read says nothing: what PM doesn't understand, it must not take for a board whose
/// cards were all deleted. With no `old`, every card of `new` is a new one.
pub(crate) fn changes(old: Option<&[u8]>, new: Option<&[u8]>) -> String {
    let Some(new) = read(new) else {
        return "[]".into();
    };
    let old = read(old).unwrap_or_else(|| json!({ "widgets": [] }));
    let (old, new) = (cards(&old), cards(&new));
    let mut out: Vec<Value> = Vec::new();
    for (id, card) in &new {
        match old.get(id) {
            None => out.push(json!([id, "", 1])),
            Some(was) => out.extend(fields(was, card).iter().map(|f| json!([id, f, 1]))),
        }
    }
    let gone = old.keys().filter(|id| !new.contains_key(*id));
    out.extend(gone.map(|id| json!([id, "", 0])));
    Value::Array(out).to_string()
}
