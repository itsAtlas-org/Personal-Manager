// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Pinboard's cards, one by one, in the one value that its board is.
//!
//! The board is the mod's own. What PM doesn't know in it stays as it is: a card that has no id, a property of
//! a newer mod, the board's own properties.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

use super::say::{named, names};
use super::store::{uid_of, Fields};
use crate::error::Result;
use crate::marks::{BOARD, HELD_BY, HOLDS, PROJECT};

/// Properties that say where a card lies, how it looks or what was last done with it. Two devices that change
/// one of these lose nothing of what somebody wrote.
const WRITTEN: [&str; 5] = ["text", "title", "label", "date", "due"];

pub(super) fn is_light(field: &str) -> bool {
    !WRITTEN.contains(&field)
}

/// The property that holds a project's name.
const PROJECT_IN: &str = "project";

pub(crate) struct Board {
    root: Value,
    changed: bool,
}

/// Whether this store has a board to put cards on. Without the Pinboard there is none, and one that is still
/// on its way from PM's own old Pinboard isn't there yet.
pub(super) fn has_board(conn: &Connection) -> Result<bool> {
    if Board::load(conn)?.is_some() {
        return Ok(true);
    }
    let (mod_id, key) = BOARD;
    let (installed, kept): (bool, bool) = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM mods WHERE id = ?1), \
                EXISTS (SELECT 1 FROM mod_kv WHERE mod_id = ?1 AND key = ?2)",
        params![mod_id, key],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    // A board that is kept and can't be read is somebody's, and not ours to write over.
    Ok(installed
        && !kept
        && (crate::projects::pinboard_move_recorded(conn)?
            || crate::pinboard_legacy::legacy_text(conn)?.is_none()))
}

impl Board {
    pub fn load(conn: &Connection) -> Result<Option<Board>> {
        let (mod_id, key) = BOARD;
        let text: Option<Vec<u8>> = conn
            .query_row(
                "SELECT CAST(value AS BLOB) FROM mod_kv WHERE mod_id = ?1 AND key = ?2",
                params![mod_id, key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(text
            .and_then(|t| serde_json::from_slice::<Value>(&t).ok())
            .filter(|root| root.get("widgets").is_some_and(Value::is_array))
            .map(|root| Board {
                root,
                changed: false,
            }))
    }

    pub fn empty() -> Board {
        Board {
            root: json!({ "version": 1, "widgets": [] }),
            changed: false,
        }
    }

    /// Write it, if anything changed. A page that has the board open holds an older one: the higher revision
    /// makes it read this one before it saves (`mods/api/storage.rs`).
    pub fn save(&mut self, conn: &Connection) -> Result<bool> {
        if !std::mem::take(&mut self.changed) {
            return Ok(false);
        }
        let (mod_id, key) = BOARD;
        conn.execute(
            "INSERT INTO mod_kv(mod_id, key, class, value) VALUES (?1, ?2, 'content', ?3) \
             ON CONFLICT(mod_id, key) DO UPDATE SET value = excluded.value, revision = revision + 1, \
               updated_at = excluded.updated_at",
            params![mod_id, key, self.root.to_string()],
        )?;
        Ok(true)
    }

    fn lists<'a>(thing: &'a Value) -> impl Iterator<Item = &'a Value> + 'a {
        HOLDS
            .iter()
            .filter_map(move |list| thing.get(*list)?.as_array())
            .flatten()
    }

    fn find<'a>(
        list: &'a [Value],
        held_by: Option<&'a str>,
        id: &str,
    ) -> Option<(Option<&'a str>, &'a Map<String, Value>)> {
        for thing in list {
            let Some(this) = id_of(thing) else { continue };
            if this == id {
                return Some((held_by, thing.as_object()?));
            }
            for held in HOLDS {
                if let Some(inside) = thing.get(held).and_then(Value::as_array) {
                    if let Some(found) = Self::find(inside, Some(this), id) {
                        return Some(found);
                    }
                }
            }
        }
        None
    }

    fn get(&self, id: &str) -> Option<(Option<&str>, &Map<String, Value>)> {
        Self::find(self.root["widgets"].as_array()?, None, id)
    }

    fn find_mut<'a>(list: &'a mut Value, id: &str) -> Option<&'a mut Map<String, Value>> {
        for thing in list.as_array_mut()? {
            match id_of(thing) {
                None => continue,
                Some(this) if this == id => return thing.as_object_mut(),
                Some(_) => {}
            }
            let holds = |inside: &Value| {
                let inside = inside.as_array();
                inside.is_some_and(|inside| Self::find(inside, None, id).is_some())
            };
            let list = HOLDS
                .into_iter()
                .find(|list| thing.get(*list).is_some_and(holds));
            if let Some(list) = list {
                return Self::find_mut(thing.get_mut(list)?, id);
            }
        }
        None
    }

    fn take_out(list: &mut Value, id: &str) -> Option<Value> {
        let things = list.as_array_mut()?;
        if let Some(at) = things.iter().position(|t| id_of(t) == Some(id)) {
            return Some(things.remove(at));
        }
        for thing in things.iter_mut().filter(|t| id_of(t).is_some()) {
            for held in HOLDS {
                if let Some(inside) = thing.get_mut(held) {
                    if let Some(found) = Self::take_out(inside, id) {
                        return Some(found);
                    }
                }
            }
        }
        None
    }

    /// Put `thing` into what holds it, or on the board when that isn't there.
    fn put_in(&mut self, held_by: Option<&str>, thing: Value) {
        self.changed = true;
        // A date lies in its timeline's `items`, a card in its folder's `children`.
        let list = match thing.get("kind") {
            Some(_) => HOLDS[0],
            None => HOLDS[1],
        };
        let holder = held_by.and_then(|id| Self::find_mut(&mut self.root["widgets"], id));
        if let Some(holder) = holder {
            let inside = holder.entry(list).or_insert_with(|| json!([]));
            if let Some(inside) = inside.as_array_mut() {
                inside.push(thing);
                return;
            }
        }
        // A date without its timeline is no card.
        if thing.get("kind").is_some() {
            if let Some(board) = self.root["widgets"].as_array_mut() {
                board.push(thing);
            }
        }
    }

    /// Every card's properties, as they are sent.
    pub fn fields(&self, conn: &Connection, id: &str) -> Result<Option<Fields>> {
        let Some((held_by, it)) = self.get(id) else {
            return Ok(None);
        };
        let mut fields = Fields::new();
        for (name, value) in it.iter().filter(|(name, _)| *name != "id") {
            let value = match value {
                Value::Array(held) if HOLDS.contains(&name.as_str()) => {
                    json!(held.iter().filter_map(id_of).collect::<Vec<_>>())
                }
                Value::String(project) if name == PROJECT_IN => {
                    match uid_of(conn, PROJECT, project)? {
                        Some(uid) => names(&uid),
                        None => value.clone(),
                    }
                }
                _ => value.clone(),
            };
            fields.insert(name.clone(), Some(value));
        }
        fields.insert(HELD_BY.into(), held_by.map(|id| json!(id)));
        Ok(Some(fields))
    }

    pub fn held_by(&self, id: &str) -> Option<&str> {
        self.get(id)?.0
    }

    /// How deep a card lies: what holds others is sent before them.
    pub fn depth(&self, id: &str) -> usize {
        let mut deep = 0;
        let mut at = self.get(id).and_then(|(held_by, _)| held_by);
        while let Some(holder) = at {
            deep += 1;
            at = self.get(holder).and_then(|(held_by, _)| held_by);
        }
        deep
    }

    pub fn has(&self, id: &str) -> bool {
        self.get(id).is_some()
    }

    /// Make a card of its properties.
    pub fn make(&mut self, conn: &Connection, id: &str, fields: &Fields) -> Result<()> {
        Self::take_out(&mut self.root["widgets"], id);
        let mut it = Map::from_iter([("id".to_owned(), json!(id))]);
        for (name, value) in fields {
            match value {
                Some(_) if HOLDS.contains(&name.as_str()) => {
                    it.insert(name.clone(), json!([]));
                }
                Some(value) if name != HELD_BY => {
                    it.insert(name.clone(), local(conn, name, value)?);
                }
                _ => {}
            }
        }
        let held_by = fields.get(HELD_BY).cloned().flatten();
        self.put_in(held_by.as_ref().and_then(Value::as_str), Value::Object(it));
        Ok(())
    }

    pub fn change(&mut self, conn: &Connection, id: &str, changes: &Fields) -> Result<()> {
        for (name, value) in changes {
            if name == HELD_BY || HOLDS.contains(&name.as_str()) {
                continue;
            }
            let value = match value {
                Some(value) => Some(local(conn, name, value)?),
                None => None,
            };
            let Some(it) = Self::find_mut(&mut self.root["widgets"], id) else {
                return Ok(());
            };
            self.changed = true;
            match value {
                Some(value) => it.insert(name.clone(), value),
                None => it.remove(name),
            };
        }
        for list in HOLDS {
            // No list any more, if nothing is left in it.
            if let Some(None) = changes.get(list) {
                if let Some(it) = Self::find_mut(&mut self.root["widgets"], id) {
                    if it
                        .get(list)
                        .and_then(Value::as_array)
                        .is_some_and(Vec::is_empty)
                    {
                        it.remove(list);
                        self.changed = true;
                    }
                }
            }
        }
        if let Some(held_by) = changes.get(HELD_BY) {
            let held_by = held_by.as_ref().and_then(Value::as_str);
            self.move_to(id, held_by);
        }
        Ok(())
    }

    fn move_to(&mut self, id: &str, held_by: Option<&str>) {
        let now = self.get(id).and_then(|(now, _)| now.map(str::to_owned));
        if now.as_deref() == held_by {
            return;
        }
        let Some(thing) = Self::take_out(&mut self.root["widgets"], id) else {
            return;
        };
        // Taken out first: a folder can't be put into itself, as it isn't found there.
        self.put_in(held_by, thing);
    }

    /// Put what a card holds in the order of `ids`. What they don't name stays after its neighbour. Says
    /// whether they name everything in there.
    pub fn order(&mut self, id: &str, list: &str, ids: &[Value]) -> bool {
        let Some(it) = Self::find_mut(&mut self.root["widgets"], id) else {
            return true;
        };
        let held = it.entry(list).or_insert_with(|| json!([]));
        let Some(held) = held.as_array_mut() else {
            return true;
        };
        let place: BTreeMap<&str, usize> = ids
            .iter()
            .filter_map(Value::as_str)
            .enumerate()
            .map(|(at, id)| (id, at + 1))
            .collect();
        let (mut last, mut all_named) = (0, true);
        let mut placed: Vec<(usize, Value)> = std::mem::take(held)
            .into_iter()
            .map(|thing| {
                match id_of(&thing).map(|id| place.get(id)) {
                    Some(Some(at)) => last = *at,
                    Some(None) => all_named = false,
                    None => {}
                }
                (last, thing)
            })
            .collect();
        let moves = !placed.is_sorted_by_key(|(at, _)| *at);
        placed.sort_by_key(|(at, _)| *at);
        *held = placed.into_iter().map(|(_, thing)| thing).collect();
        self.changed |= moves;
        all_named
    }

    /// Take a card away. What it still holds and nobody deleted goes to where it lay.
    pub fn remove(&mut self, id: &str) {
        let held_by = self
            .get(id)
            .and_then(|(held_by, _)| held_by.map(str::to_owned));
        let Some(mut thing) = Self::take_out(&mut self.root["widgets"], id) else {
            return;
        };
        self.changed = true;
        if let Some(left) = thing.get_mut(HOLDS[0]).and_then(Value::as_array_mut) {
            for card in std::mem::take(left) {
                self.put_in(held_by.as_deref(), card);
            }
        }
    }

    /// Every card with what it lies in and its own properties, one that holds others before them. Cards in a
    /// card are not in its properties.
    #[cfg_attr(not(any(mobile, test)), allow(dead_code))]
    pub fn cards(&self) -> Vec<(Option<String>, String, Value)> {
        let mut found = Vec::new();
        let on_board = self.root["widgets"].as_array().into_iter().flatten();
        let mut look: Vec<(Option<String>, &Value)> = on_board.rev().map(|c| (None, c)).collect();
        while let Some((held_by, card)) = look.pop() {
            let (Some(id), Some(it)) = (id_of(card), card.as_object()) else {
                continue;
            };
            let mut own = it.clone();
            own.remove("id");
            own.remove(HOLDS[0]);
            found.push((held_by, id.to_owned(), Value::Object(own)));
            let inside = it.get(HOLDS[0]).and_then(Value::as_array);
            let inside = inside.into_iter().flatten().rev();
            look.extend(inside.map(|c| (Some(id.to_owned()), c)));
        }
        found
    }

    /// The ids of the cards that lie in this one, in their order.
    #[cfg_attr(not(any(mobile, test)), allow(dead_code))]
    pub fn cards_in(&self, id: &str) -> Vec<String> {
        let inside = self.get(id).and_then(|(_, it)| it.get(HOLDS[0]));
        let inside = inside.and_then(Value::as_array).into_iter().flatten();
        inside.filter_map(id_of).map(str::to_owned).collect()
    }

    /// A free place on the board for a card that lies in another one, as large as it was.
    #[cfg_attr(not(any(mobile, test)), allow(dead_code))]
    pub fn place_for(&self, id: &str) -> Value {
        let rect = self.get(id).and_then(|(_, it)| it.get("rect"));
        self.free(size(rect, "w"), size(rect, "h"))
    }

    /// The ids of everything in a card.
    pub fn inside(&self, id: &str) -> BTreeSet<String> {
        let mut found = BTreeSet::new();
        let mut look: Vec<&Value> = match self.get(id) {
            Some((_, it)) => HOLDS
                .iter()
                .filter_map(|l| it.get(*l)?.as_array())
                .flatten()
                .collect(),
            None => Vec::new(),
        };
        while let Some(thing) = look.pop() {
            found.extend(id_of(thing).map(str::to_owned));
            look.extend(Self::lists(thing));
        }
        found
    }

    /// Put a second note beside `id`, with the words that would have been lost.
    pub fn beside(&mut self, id: &str, new_id: &str, field: &str, words: &Value) {
        if self.has(new_id) {
            return;
        }
        let Some((held_by, it)) = self.get(id) else {
            return;
        };
        let held_by = held_by.map(str::to_owned);
        let mut copy = it.clone();
        for list in HOLDS {
            copy.remove(list);
        }
        // It was never saved as a document.
        copy.retain(|name, _| !name.starts_with("ingested"));
        copy.insert("id".into(), json!(new_id));
        copy.insert(field.into(), words.clone());
        if held_by.is_none() {
            let (w, h) = (size(copy.get("rect"), "w"), size(copy.get("rect"), "h"));
            copy.insert("rect".into(), self.free(w, h));
        }
        self.put_in(held_by.as_deref(), Value::Object(copy));
    }

    /// The first free place for a card of this size, from the top.
    pub fn free(&self, w: i64, h: i64) -> Value {
        /// The Pinboard's own, before it knows its window (`grid.ts`).
        const COLS: i64 = 44;
        let taken: Vec<[i64; 4]> = self.root["widgets"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|card| {
                let rect = card.get("rect")?;
                let of = |side: &str| rect.get(side)?.as_f64().map(|x| x.round() as i64);
                Some([of("x")?, of("y")?, of("w")?, of("h")?])
            })
            .collect();
        let under = taken
            .iter()
            .map(|[_, y, _, h]| y.saturating_add(*h))
            .max()
            .unwrap_or(0)
            .clamp(0, 10_000);
        let w = w.clamp(1, COLS);
        for y in 0..under {
            for x in 0..=COLS - w {
                let free = taken.iter().all(|[tx, ty, tw, th]| {
                    x >= tx.saturating_add(*tw)
                        || *tx >= x + w
                        || y >= ty.saturating_add(*th)
                        || *ty >= y + h
                });
                if free {
                    return json!({ "x": x, "y": y, "w": w, "h": h });
                }
            }
        }
        json!({ "x": 0, "y": under, "w": w, "h": h })
    }
}

fn size(rect: Option<&Value>, side: &str) -> i64 {
    let given = rect.and_then(|r| r.get(side)).and_then(Value::as_f64);
    given.map_or(8, |x| x.round() as i64).clamp(1, 200)
}

fn id_of(thing: &Value) -> Option<&str> {
    let id = thing.get("id")?.as_str()?;
    (!id.is_empty()).then_some(id)
}

/// A property as it is kept here: a project by its name.
fn local(conn: &Connection, name: &str, value: &Value) -> Result<Value> {
    Ok(match named(value) {
        Some(uid) if name == PROJECT_IN => match super::store::key_of(conn, PROJECT, uid)? {
            Some(project) => json!(project),
            None => Value::Null,
        },
        _ => value.clone(),
    })
}
