// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What another device changed, into this store. Taking the same twice changes nothing.
//!
//! - **The latest change wins**, for each field by itself. Two of the very same time are told apart by what
//!   they say, so that every device picks the same one.
//! - **What loses is kept** where both had changed something that somebody wrote and neither knew of the
//!   other's: a row in `sync_clashes`, and of a note's words a second note beside it.
//! - **A change outlives a deletion** that didn't know of it, so nothing disappears by accident.
//! - A project that holds documents is renamed or deleted only where the documents are: this store gives its
//!   own name back.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::cards::{self, Board};
use super::say::{is_time, named, names, Again, Thing};
use super::store::{self, Fields, Known, Mark};
use crate::error::{Error, Result};
use crate::marks::{self, Kind, CARD, CLASH, HELD_BY, HOLDS, MILESTONE, PROJECT, TASK};
use crate::mods::api::events::ProjectChange;
use crate::{entities, milestones, projects, tasks};

/// How long what lost is kept.
const KEEP_CLASHES: &str = "-90 days";
/// A card's field whose two versions are both kept on the board.
const WORDS: &str = "text";

/// Who the changes come from.
pub(super) struct From<'a> {
    pub device: &'a str,
    pub name: &'a str,
    /// What this device is called.
    pub me: &'a str,
    /// The last turn of ours it has, by kind.
    pub sent: &'a dyn Fn(&str) -> i64,
    /// Kinds of which it sends everything: nobody can say what was known, so the latest just wins.
    pub first: &'a [String],
}

/// What changed here, for the pages that show it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Changed {
    pub tasks: bool,
    pub projects: bool,
    pub board: bool,
    pub health: bool,
    /// Links from the web that the phone handed over, or what became of them.
    pub links: bool,
    /// What the mods are told of it.
    pub names: Vec<ProjectChange>,
    /// What both had changed.
    pub clashes: usize,
}

struct Clash {
    kind: String,
    uid: String,
    field: String,
    kept: Option<Value>,
    lost: Option<Value>,
    lost_by: String,
    at: String,
}

/// In what order cards lie in the card that holds them, from a round that is still coming in. The cards
/// themselves can come after it.
pub(super) type Orders = BTreeMap<(String, &'static str), Vec<Value>>;

struct Taking<'a> {
    conn: &'a Connection,
    from: &'a From<'a>,
    board: Option<Board>,
    orders: &'a mut Orders,
    /// The projects this part is about.
    projects: BTreeSet<&'a str>,
    again: BTreeSet<Again>,
    clashes: Vec<Clash>,
    changed: Changed,
}

/// Take a part of what another device changed, all of it or nothing, and with the last part close the round.
/// Inside the caller's transaction.
pub(super) fn take(
    conn: &Connection,
    from: &From<'_>,
    things: &[Thing],
    orders: &mut Orders,
    last: bool,
) -> Result<(Vec<Again>, Changed)> {
    let board = match !orders.is_empty() || things.iter().any(|t| t.kind == CARD) {
        true => Board::load(conn)?.or(match cards::has_board(conn)? {
            true => Some(Board::empty()),
            false => None,
        }),
        false => None,
    };
    let mut taking = Taking {
        conn,
        from,
        board,
        orders,
        projects: things
            .iter()
            .filter(|t| t.kind == PROJECT)
            .map(|t| t.uid.as_str())
            .collect(),
        again: BTreeSet::new(),
        clashes: Vec::new(),
        changed: Changed::default(),
    };
    marks::quietly(conn, || {
        for thing in things {
            taking.one(thing)?;
        }
        taking.put_in_order(last)?;
        if let Some(board) = &mut taking.board {
            taking.changed.board |= board.save(conn)?;
        }
        Ok(())
    })?;
    taking.keep_what_lost()?;
    for again in &taking.again {
        store::ask(conn, from.device, again)?;
    }
    Ok((taking.again.into_iter().collect(), taking.changed))
}

impl Taking<'_> {
    /// One thing. What this store can't keep of it is left out and the rest goes on: a device that gets stuck
    /// on one odd row would never tell of anything again.
    fn one(&mut self, thing: &Thing) -> Result<()> {
        self.conn.execute_batch("SAVEPOINT taking")?;
        match self.thing(thing).and_then(|()| self.other_id(thing)) {
            Ok(()) => self.conn.execute_batch("RELEASE taking")?,
            Err(e) => {
                self.conn
                    .execute_batch("ROLLBACK TO taking; RELEASE taking")?;
                eprintln!("[link] a {} was left out: {e}", thing.kind);
            }
        }
        Ok(())
    }

    /// A card that the other device doesn't know in there yet has no place in its order: that order is told
    /// back with it, so that both end up with the same one.
    fn put_in_order(&mut self, last: bool) -> Result<()> {
        let Some(board) = &mut self.board else {
            return Ok(());
        };
        for ((uid, list), order) in self.orders.iter() {
            let all_named = board.order(uid, list, order);
            if last && !all_named {
                marks::field_again(self.conn, CARD, uid, list, "")?;
            }
        }
        if last {
            self.orders.clear();
        }
        Ok(())
    }

    fn ordered(&mut self, uid: &str, fields: &Fields) {
        for list in HOLDS {
            if let Some(Some(Value::Array(order))) = fields.get(list) {
                self.orders.insert((uid.to_owned(), list), order.clone());
            }
        }
    }

    /// The other device still calls it by an id that means another one here: it has to hear of that.
    fn other_id(&self, thing: &Thing) -> Result<()> {
        let uid = store::meant(self.conn, &thing.kind, &thing.uid)?;
        match uid == thing.uid {
            true => Ok(()),
            false => store::told_again(self.conn, &thing.kind, &uid),
        }
    }

    fn thing(&mut self, thing: &Thing) -> Result<()> {
        let kind = match marks::KINDS
            .iter()
            .map(|k| k.name)
            .chain([CARD])
            .find(|k| *k == thing.kind)
        {
            Some(kind) if kind != CARD || self.board.is_some() => kind,
            _ => return Ok(()),
        };
        let times = thing.fields.values().map(|f| &f.at).chain([&thing.at]);
        if thing.uid.is_empty() || thing.uid.len() > 100 || !times.into_iter().all(|at| is_time(at))
        {
            return Err(Error::Other("no id or no time".into()));
        }
        for other in &thing.also {
            self.is_one(kind, &thing.uid, other)?;
        }
        let uid = store::meant(self.conn, kind, &thing.uid)?;
        if thing.whole || thing.gone {
            store::answered(self.conn, self.from.device, kind, &uid)?;
        }
        let known = store::known(self.conn, kind, &uid)?;
        if thing.gone {
            return self.gone(kind, &uid, known, &thing.at);
        }
        let fields = self.fields_here(kind, thing)?;
        match known {
            Some(known) if known.there && self.has(kind, &uid, &known.key)? => {
                self.merge(kind, &uid, known, thing, fields, false)
            }
            None if !thing.whole => {
                self.ask(kind, &uid, "");
                Ok(())
            }
            Some(known) if !known.there && !thing.whole => {
                if thing.fields.keys().any(|f| !is_light(kind, f)) {
                    self.ask(kind, &uid, &known.it.at);
                }
                Ok(())
            }
            // It was deleted here after that.
            Some(known) if !known.there && thing.latest() <= known.it.at.as_str() => Ok(()),
            _ if !thing.whole => {
                self.ask(kind, &uid, "");
                Ok(())
            }
            _ => self.make(kind, &uid, thing, fields),
        }
    }

    /// The other device found that two ids mean one thing.
    fn is_one(&mut self, kind: &str, uid: &str, other: &str) -> Result<()> {
        if store::meant(self.conn, kind, other)? == store::meant(self.conn, kind, uid)? {
            return Ok(());
        }
        let there = |uid: &str| -> Result<bool> {
            Ok(store::known(self.conn, kind, uid)?.is_some_and(|known| known.there))
        };
        if !(there(uid)? && there(other)?) {
            let here = if there(uid)? { uid } else { other };
            let that = if there(uid)? { other } else { uid };
            store::same_thing(self.conn, kind, here, that)?;
            return Ok(());
        }
        // Here they are two. All that is in the other one goes to the one that stays.
        let (stays, goes) = (uid.min(other), uid.max(other));
        let name = |uid| store::key_of(self.conn, kind, uid);
        let (Some(new), Some(old)) = (name(stays)?, name(goes)?) else {
            return Ok(());
        };
        if kind != PROJECT || projects::has_members(self.conn, &old)? {
            return Ok(());
        }
        let entity = entities::resolve_project(self.conn, &old, false)?;
        self.board_changes(|conn| projects::rename_project_satellites(conn, &old, &new))?;
        if let Some(entity) = entity {
            self.forget_entity(entity, &old)?;
        }
        store::forget(self.conn, kind, goes)?;
        store::same_thing(self.conn, kind, stays, goes)?;
        self.changed.names.push(ProjectChange::Merged {
            from: old,
            into: new,
        });
        self.changed.projects = true;
        self.changed.tasks = true;
        Ok(())
    }

    /// Forget a project's name, if it is this one's own.
    fn forget_entity(&self, entity: i64, name: &str) -> Result<()> {
        if entities::canonical_name(self.conn, entity)? == name {
            for (table, id) in [("entity_aliases", "entity_id"), ("entities", "id")] {
                self.conn
                    .execute(&format!("DELETE FROM {table} WHERE {id} = ?1"), [entity])?;
            }
        }
        Ok(())
    }

    fn ask(&mut self, kind: &str, uid: &str, than: &str) {
        self.again.insert(Again {
            kind: kind.to_owned(),
            uid: uid.to_owned(),
            than: than.to_owned(),
        });
    }

    fn has(&self, kind: &str, uid: &str, key: &str) -> Result<bool> {
        Ok(match marks::kind(kind) {
            Some(table) => store::columns(self.conn, table, &[table.key], key)?.is_some(),
            None => self.board.as_ref().is_some_and(|b| b.has(uid)),
        })
    }

    /// The fields this store knows, with the ids things have here.
    fn fields_here(&mut self, kind: &str, thing: &Thing) -> Result<Fields> {
        let table = marks::kind(kind);
        let mut fields = Fields::new();
        for (name, field) in &thing.fields {
            if table.is_some_and(|t| !t.carried.contains(&name.as_str())) {
                continue;
            }
            let mut value = field.value.clone();
            if let Some(other) = value.as_ref().and_then(named) {
                let of = match table {
                    Some(t) => t.names.iter().find(|(f, _)| f == name).map(|(_, k)| *k),
                    None => Some(PROJECT),
                };
                value = match of {
                    Some(of) => store::key_of(self.conn, of, other)?
                        .and(Some(store::meant(self.conn, of, other)?))
                        .map(|uid| names(&uid)),
                    None => None,
                };
                // What it names isn't here, so the field is empty. It was deleted here, and may come back.
                if value.is_none() {
                    self.ask(kind, &store::meant(self.conn, kind, &thing.uid)?, "");
                    value = Some(Value::Null);
                }
            }
            fields.insert(name.clone(), value);
        }
        Ok(fields)
    }

    /// Whether the other device doesn't know yet what this mark says, and it was changed here.
    fn unheard(&self, kind: &str, mark: &Mark) -> bool {
        mark.turn > (self.from.sent)(kind) && mark.via.as_deref() != Some(self.from.device)
    }

    fn is_first(&self, kind: &str) -> bool {
        self.from.first.iter().any(|k| k == kind) || (self.from.sent)(kind) == 0
    }

    fn mark(&self, kind: &str, uid: &str, field: &str, at: &str) -> Result<()> {
        store::mark(self.conn, kind, uid, field, at, self.from.device)
    }

    // --- there on both ----------------------------------------------------------------------------

    fn merge(
        &mut self,
        kind: &str,
        uid: &str,
        known: Known,
        thing: &Thing,
        fields: Fields,
        one_of_two: bool,
    ) -> Result<()> {
        let now = match marks::kind(kind) {
            Some(table) => store::row(self.conn, table, &known.key)?,
            None => match &self.board {
                Some(board) => board.fields(self.conn, uid)?,
                None => None,
            },
        }
        .unwrap_or_default();
        let met = !one_of_two && !self.is_first(kind);
        let mut changes = Fields::new();
        let mut times = Vec::new();
        for (name, value) in fields {
            let at = thing.fields[&name].at.as_str();
            let (mine, was) = (known.of(&name), now.get(&name).cloned().flatten());
            let same = was == value;
            if same && at <= mine.at.as_str() {
                continue;
            }
            // The same change once more, from a round that broke off: it is how the other device has it.
            let once_more = at == mine.at && mine.via.as_deref() == Some(self.from.device);
            let wins = once_more || (at, text(&value)) > (mine.at.as_str(), text(&was));
            if met && !same && !is_light(kind, &name) && self.unheard(kind, mine) {
                let (kept, lost, lost_by, lost_at) = match wins {
                    true => (&value, &was, self.from.me, mine.at.as_str()),
                    false => (&was, &value, self.from.name, at),
                };
                self.clashes.push(Clash {
                    kind: kind.to_owned(),
                    uid: uid.to_owned(),
                    field: name.clone(),
                    kept: kept.clone(),
                    lost: lost.clone(),
                    lost_by: lost_by.to_owned(),
                    at: lost_at.to_owned(),
                });
            }
            if wins {
                times.push((name.clone(), at.to_owned()));
                if !same {
                    changes.insert(name, value);
                }
            }
        }
        // It was made again there. What had no time of its own was as old as the thing, and stays so.
        if thing.at > known.it.at {
            let old: Vec<&str> = match marks::kind(kind) {
                Some(table) => table.carried.to_vec(),
                None => now.keys().map(String::as_str).collect(),
            };
            for name in old.iter().filter(|name| !known.fields.contains_key(**name)) {
                self.conn.execute(
                    "INSERT INTO sync_marks(kind, uid, field, at, turn, via) VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
                     ON CONFLICT(kind, uid, field) DO NOTHING",
                    params![kind, uid, name, known.it.at, known.it.turn, known.it.via],
                )?;
            }
            self.mark(kind, uid, "", &thing.at)?;
        }
        for (name, at) in &times {
            self.mark(kind, uid, name, at)?;
        }
        self.write(kind, uid, &known.key, changes, &times)
    }

    fn write(
        &mut self,
        kind: &str,
        uid: &str,
        key: &str,
        mut changes: Fields,
        times: &[(String, String)],
    ) -> Result<()> {
        let mut key = key.to_owned();
        if kind == PROJECT {
            if let Some(Some(Value::String(name))) = changes.remove("name") {
                let at = times.iter().find(|(f, _)| f == "name").map(|(_, at)| at);
                key = self.rename(uid, &key, name.trim(), at.map_or("", |a| a))?;
            }
        }
        if kind == MILESTONE
            && matches!(changes.get("project_name"), Some(None | Some(Value::Null)))
        {
            // A milestone is always in a project. Where it goes isn't here any more, so it stays.
            changes.remove("project_name");
            marks::field_again(self.conn, kind, uid, "project_name", "")?;
        }
        if changes.is_empty() {
            return Ok(());
        }
        match marks::kind(kind) {
            Some(table) => {
                store::update(self.conn, table, &key, &changes)?;
                self.touched(table, &key)
            }
            None => {
                self.ordered(uid, &changes);
                if let Some(board) = &mut self.board {
                    board.change(self.conn, uid, &changes)?;
                }
                self.is_held(uid, changes.get(HELD_BY))
            }
        }
    }

    fn touched(&mut self, kind: &Kind, key: &str) -> Result<()> {
        match kind.name {
            TASK => {
                // Done here and begun again there: when it was done is no longer so.
                self.conn.execute(
                    "UPDATE tasks SET completed_at = CASE WHEN status = ?2 \
                        THEN COALESCE(completed_at, updated_at) END WHERE id = ?1",
                    params![key, tasks::STATUS_DONE],
                )?;
                self.changed.tasks = true;
            }
            marks::STACK => self.changed.tasks = true,
            PROJECT | MILESTONE => {
                self.changed.projects = true;
                self.changed.tasks = true;
            }
            _ => {}
        }
        Ok(())
    }

    /// Give a project its new name, and say the name it has afterwards.
    fn rename(&mut self, uid: &str, old: &str, new: &str, at: &str) -> Result<String> {
        if new == old {
            return Ok(old.to_owned());
        }
        // Its documents say its name in their files.
        if new.is_empty() || projects::has_members(self.conn, old)? {
            marks::field_again(self.conn, PROJECT, uid, "name", at)?;
            return Ok(old.to_owned());
        }
        let name = self.name_for(uid, new, Some(old))?;
        // It has the next best name already. The other device was told so, and may not be able to follow.
        if name == old {
            return Ok(name);
        }
        let name = match self.set_name(old, &name) {
            Ok(()) => name,
            // A name that can't be changed, such as the inbox's.
            Err(Error::Other(_)) => old.to_owned(),
            Err(e) => return Err(e),
        };
        if name != new {
            marks::field_again(self.conn, PROJECT, uid, "name", at)?;
        }
        Ok(name)
    }

    fn set_name(&mut self, old: &str, new: &str) -> Result<()> {
        if let Some(entity) = entities::resolve_project(self.conn, old, false)? {
            entities::rename_entity(self.conn, entity, new)?;
        }
        self.board_changes(|conn| projects::rename_project_satellites(conn, old, new))?;
        self.changed.names.push(ProjectChange::Renamed {
            from: old.to_owned(),
            to: new.to_owned(),
        });
        self.changed.projects = true;
        self.changed.tasks = true;
        Ok(())
    }

    /// The name that the project `uid` can have here. Another one may have it: then the one with the lower id
    /// keeps it, on every device, and the other one gets a number behind it.
    fn name_for(&mut self, uid: &str, wanted: &str, own: Option<&str>) -> Result<String> {
        let taken_by = match self.goes_by(wanted)? {
            Some(name) if own != Some(name.as_str()) => name,
            _ => return Ok(wanted.to_owned()),
        };
        let other = store::uid_of(self.conn, PROJECT, &taken_by)?;
        if let Some(other) = other.filter(|other| uid < other.as_str()) {
            if !projects::has_members(self.conn, &taken_by)? {
                let free = self.free_name(wanted, Some(&taken_by))?;
                if free != taken_by && self.set_name(&taken_by, &free).is_ok() {
                    marks::field_again(self.conn, PROJECT, &other, "name", "")?;
                }
                if self.goes_by(wanted)?.is_none() {
                    return Ok(wanted.to_owned());
                }
            }
        }
        self.free_name(wanted, own)
    }

    /// The project of this name. One that only went by it before gives it up: on the other device that is
    /// another project's now.
    fn goes_by(&self, name: &str) -> Result<Option<String>> {
        let same = |known: &String| known.to_lowercase() == name.to_lowercase();
        let found = tasks::find_existing_project(self.conn, name)?;
        if found.as_ref().is_none_or(same) {
            return Ok(found);
        }
        self.conn
            .execute("DELETE FROM entity_aliases WHERE alias = ?1", [name])?;
        Ok(tasks::find_existing_project(self.conn, name)?.filter(same))
    }

    fn free_name(&self, wanted: &str, own: Option<&str>) -> Result<String> {
        for n in 2..1000 {
            let name = format!("{wanted} {n}");
            if own == Some(name.as_str()) || self.goes_by(&name)?.is_none() {
                return Ok(name);
            }
        }
        Err(Error::Other("no free name for a project".into()))
    }

    /// Do something that writes the board itself, because a project's name is in it.
    fn board_changes(&mut self, what: impl FnOnce(&Connection) -> Result<()>) -> Result<()> {
        if let Some(board) = &mut self.board {
            self.changed.board |= board.save(self.conn)?;
        }
        what(self.conn)?;
        if self.board.is_some() {
            self.board = Some(Board::load(self.conn)?.unwrap_or_else(Board::empty));
        }
        Ok(())
    }

    // --- new here ----------------------------------------------------------------------------------

    fn make(&mut self, kind: &str, uid: &str, thing: &Thing, mut fields: Fields) -> Result<()> {
        let mut uid = uid.to_owned();
        let mut other_name = false;
        let mut held_by = None;
        let key = match marks::kind(kind) {
            None => {
                self.ordered(&uid, &fields);
                let (conn, Some(board)) = (self.conn, &mut self.board) else {
                    return Ok(());
                };
                board.make(conn, &uid, &fields)?;
                held_by = Some(fields.get(HELD_BY).cloned().flatten());
                uid.clone()
            }
            Some(table) if kind == PROJECT => {
                let name = match fields.remove("name") {
                    Some(Some(Value::String(name))) if !name.trim().is_empty() => name,
                    _ => return Err(Error::Other("a project without a name".into())),
                };
                let wanted = name.trim();
                let taken_by = self.goes_by(wanted)?;
                let here = match &taken_by {
                    Some(name) => store::uid_of(self.conn, PROJECT, name)?,
                    None => None,
                };
                let name = match (here, taken_by) {
                    // The other device has both, so they are two.
                    (Some(here), _) if self.is_there_too(&here)? => {
                        self.name_for(&uid, wanted, None)?
                    }
                    (Some(here), _) => {
                        // Made on both, with one name: it is one project.
                        let uid = store::same_thing(self.conn, PROJECT, &here, &uid)?;
                        let Some(known) = store::known(self.conn, PROJECT, &uid)? else {
                            return Ok(());
                        };
                        self.merge(PROJECT, &uid, known, thing, fields, true)?;
                        // The other device hears of it even if all the rest came from there.
                        return store::told_again(self.conn, PROJECT, &uid);
                    }
                    // Only documents have it so far.
                    (None, Some(name)) => name,
                    (None, None) => wanted.to_owned(),
                };
                other_name = name != wanted;
                uid = store::meant(self.conn, PROJECT, &uid)?;
                projects::ensure_named(self.conn, &name)?;
                store::update(self.conn, table, &name, &fields)?;
                name
            }
            Some(table) => {
                let nowhere = matches!(
                    fields.get("project_name"),
                    None | Some(None | Some(Value::Null))
                );
                if kind == MILESTONE && nowhere {
                    // Its project was deleted here. If anybody wants the milestone, they want that too.
                    let of = thing.fields.get("project_name");
                    if let Some(project) = of.and_then(|f| f.value.as_ref()).and_then(named) {
                        let deleted = store::known(self.conn, PROJECT, project)?;
                        self.ask(
                            PROJECT,
                            project,
                            deleted.as_ref().map_or("", |d| d.latest()),
                        );
                        self.ask(kind, &uid, "");
                    }
                    return Ok(());
                }
                for (name, value) in &thing.once {
                    fields.insert(name.clone(), Some(value.clone()));
                }
                store::insert(self.conn, table, &uid, &fields)?
            }
        };
        store::set_id(self.conn, kind, &key, &uid, true)?;
        store::unmark_fields(self.conn, kind, &uid)?;
        self.mark(kind, &uid, "", &thing.at)?;
        for (name, field) in &thing.fields {
            let here = marks::kind(kind).is_none_or(|t| t.carried.contains(&name.as_str()));
            if here && field.at != thing.at {
                self.mark(kind, &uid, name, &field.at)?;
            }
        }
        if other_name {
            marks::field_again(self.conn, PROJECT, &uid, "name", thing.latest())?;
        }
        match marks::kind(kind) {
            Some(table) => self.touched(table, &key),
            None => self.is_held(&uid, held_by.as_ref()),
        }
    }

    /// Whether the other device has this project, as far as can be known here.
    fn is_there_too(&self, uid: &str) -> Result<bool> {
        if self.projects.contains(uid) {
            return Ok(true);
        }
        let known = store::known(self.conn, PROJECT, uid)?;
        Ok(!self.is_first(PROJECT) && known.is_some_and(|known| !self.unheard(PROJECT, &known.it)))
    }

    /// See that a card lies in what holds it there. That may have been deleted here, or lie in the card itself.
    fn is_held(&mut self, uid: &str, held_by: Option<&Option<Value>>) -> Result<()> {
        let (Some(held_by), Some(board)) = (held_by, &self.board) else {
            return Ok(());
        };
        let held_by = held_by.as_ref().and_then(Value::as_str);
        if board.held_by(uid) == held_by {
            return Ok(());
        }
        match held_by {
            Some(holder) if board.has(holder) => {
                marks::field_again(self.conn, CARD, uid, HELD_BY, "")
            }
            _ => {
                self.ask(CARD, uid, "");
                Ok(())
            }
        }
    }

    // --- gone there ----------------------------------------------------------------------------------

    fn gone(&mut self, kind: &str, uid: &str, known: Option<Known>, at: &str) -> Result<()> {
        let Some(known) = known else {
            return Ok(()); // never heard of
        };
        if !known.there {
            if at > known.it.at.as_str() {
                self.mark(kind, uid, "", at)?;
            }
            return Ok(());
        }
        let stays = match self.is_first(kind) {
            true => known.latest() > at,
            false => known.it.at.as_str() > at || self.changed_since(kind, uid, &known)?,
        };
        if stays {
            // Somebody still worked on it. It goes back whole.
            return marks::again(self.conn, kind, uid, at);
        }
        match kind {
            CARD => {
                if let Some(board) = &mut self.board {
                    board.remove(uid);
                }
            }
            PROJECT => {
                if projects::has_members(self.conn, &known.key)? {
                    return marks::again(self.conn, kind, uid, at);
                }
                self.milestones_gone(&known.key, at)?;
                self.board_changes(|conn| projects::delete_project_satellites(conn, &known.key))?;
                let entity = entities::resolve_project(self.conn, &known.key, false)?;
                if let Some(entity) = entity {
                    self.forget_entity(entity, &known.key)?;
                }
                self.changed.names.push(ProjectChange::Deleted {
                    name: known.key.clone(),
                });
                self.changed.projects = true;
                self.changed.tasks = true;
            }
            MILESTONE => {
                if let Ok(id) = known.key.parse() {
                    milestones::remove_in(self.conn, id)?;
                }
                self.changed.projects = true;
            }
            _ => {
                if let Some(table) = marks::kind(kind) {
                    self.conn.execute(
                        &format!(
                            "DELETE FROM {} WHERE CAST({} AS TEXT) = ?1",
                            table.table, table.key
                        ),
                        [&known.key],
                    )?;
                    self.touched(table, &known.key)?;
                }
            }
        }
        self.is_gone(kind, uid, &known.key, at)
    }

    fn is_gone(&self, kind: &str, uid: &str, key: &str, at: &str) -> Result<()> {
        // As the triggers do: a deleted project leaves no name behind.
        let key = match kind {
            PROJECT => uid,
            _ => key,
        };
        store::set_id(self.conn, kind, key, uid, false)?;
        store::unmark_fields(self.conn, kind, uid)?;
        self.mark(kind, uid, "", at)
    }

    /// Whether something that somebody wrote changed here and the other device didn't know of it.
    fn changed_since(&self, kind: &str, uid: &str, known: &Known) -> Result<bool> {
        let of = |kind: &str, known: &Known| {
            self.unheard(kind, &known.it)
                || known
                    .fields
                    .iter()
                    .any(|(f, mark)| !is_light(kind, f) && self.unheard(kind, mark))
        };
        if of(kind, known) {
            return Ok(true);
        }
        // What goes along with it counts as well.
        let inside: Vec<String> = match kind {
            CARD => self
                .board
                .iter()
                .flat_map(|board| board.inside(uid))
                .collect(),
            PROJECT => self.milestones_of(&known.key)?,
            _ => Vec::new(),
        };
        let kind = match kind {
            PROJECT => MILESTONE,
            kind => kind,
        };
        for uid in inside {
            if store::known(self.conn, kind, &uid)?.is_some_and(|known| of(kind, &known)) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn milestones_of(&self, project: &str) -> Result<Vec<String>> {
        Ok(self
            .conn
            .prepare(
                "SELECT i.uid FROM project_milestones m JOIN sync_ids i \
                    ON i.kind = ?1 AND i.key = CAST(m.id AS TEXT) WHERE m.project_name = ?2",
            )?
            .query_map(params![MILESTONE, project], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    }

    fn milestones_gone(&self, project: &str, at: &str) -> Result<()> {
        for uid in self.milestones_of(project)? {
            if let Some(known) = store::known(self.conn, MILESTONE, &uid)? {
                self.is_gone(MILESTONE, &uid, &known.key, at)?;
            }
        }
        Ok(())
    }

    // --- both changed it -------------------------------------------------------------------------------

    /// What lost becomes a thing of its own, marked like anything that was made here, so that the other
    /// device gets it too. Both may have noticed: the id is the same then.
    fn keep_what_lost(&mut self) -> Result<()> {
        if self.clashes.is_empty() {
            return Ok(());
        }
        let mut board = None;
        for clash in &self.clashes {
            let id = id_of(clash);
            if clash.kind == CARD && clash.field == WORDS {
                let Some(words) = clash.lost.as_ref().filter(|w| !is_blank(w)) else {
                    continue;
                };
                if board.is_none() {
                    board = Board::load(self.conn)?;
                }
                if let Some(board) = &mut board {
                    board.beside(&clash.uid, &id, WORDS, words);
                }
            }
            self.conn.execute(
                "INSERT OR IGNORE INTO sync_clashes(id, kind, uid, field, kept, lost, lost_by, at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    id,
                    clash.kind,
                    clash.uid,
                    clash.field,
                    clash.kept.as_ref().map(Value::to_string),
                    clash.lost.as_ref().map(Value::to_string),
                    clash.lost_by,
                    clash.at
                ],
            )?;
        }
        if let Some(board) = &mut board {
            self.changed.board |= board.save(self.conn)?;
        }
        self.changed.clashes = self.clashes.len();
        self.conn.execute(
            "DELETE FROM sync_clashes WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?1)",
            [KEEP_CLASHES],
        )?;
        Ok(())
    }
}

fn is_light(kind: &str, field: &str) -> bool {
    match marks::kind(kind) {
        _ if kind == CLASH => true,
        Some(table) => table.light.contains(&field),
        None => cards::is_light(field),
    }
}

fn is_blank(words: &Value) -> bool {
    words.as_str().is_none_or(|w| w.trim().is_empty())
}

fn text(value: &Option<Value>) -> String {
    value.as_ref().map(Value::to_string).unwrap_or_default()
}

fn id_of(clash: &Clash) -> String {
    let all = json!([clash.kind, clash.uid, clash.field, clash.lost, clash.at]);
    hex::encode(&Sha256::digest(all.to_string().as_bytes())[..16])
}
