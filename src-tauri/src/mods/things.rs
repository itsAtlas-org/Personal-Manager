// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The things of a mod that PM's assistant knows and may suggest to move or to pause, and what the person said
//! yes to that the mod has yet to make. The one owner of `mod_things`.
//!
//! **PM reads no mod's own data**, whose format is the mod's business. So a mod that declares
//! `assistant.things` hands over a list (`assistant.things.set`), and a change is an **order**: PM keeps it
//! beside the thing (`want_day`, `want_paused`), the mod finds it in the answer to its next list, makes it in
//! its own data by its own rules, and lists again. That list is its confirmation ([`put`]).
//!
//! **Nothing of the person's is written over.** A mod that lists neither what PM knew nor what it was asked for
//! has moved on: the thing was changed in the mod meanwhile, so the order is dropped, and the assistant's log
//! says so.
//!
//! **Only `assistant::changes` leaves an order**, and only after the person's yes (INVARIANTS.md I-46).
//!
//! Titles are somebody's text, and a shared vault's member can write past the call: what is read is limited in
//! SQL, and a row that doesn't hold to the call's rules is not there for the assistant.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::api::limits::{THINGS_MAX, THING_TITLE_MAX_CHARS};
use super::api::real_overlay_date;
use super::ids::ModId;
use super::overlay::{declaring, Which};
use super::package::user_line_fault;
use super::refs::is_wrong_type;
use crate::error::Result;

/// What a mod declares to hand over its things.
pub const CONTRIBUTION: &str = "assistant.things";

/// One thing as the mod lists it, checked (`api::thing_calls`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    /// The mod's own id.
    pub thing: String,
    pub title: String,
    pub day: Option<Day>,
    /// Nobody but the mod moves its day.
    pub fixed: bool,
    /// `None` where it can't be paused.
    pub paused: Option<bool>,
}

/// A thing's day, and which kind of day that is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Day {
    pub date: String,
    /// It is when the thing comes up next, and not a day of its own.
    pub next: bool,
}

/// What a mod is asked to make of one of its things.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Order {
    pub thing: String,
    pub day: Option<Day>,
    pub paused: Option<bool>,
}

/// The two parts of a thing that can be changed, each on its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    Day,
    Paused,
}

/// What became of an order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum How {
    /// The mod made it, or it was taken back before the mod had.
    Made,
    /// The thing was changed in the mod meanwhile.
    Moved,
    /// The mod has it no more.
    Gone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settled {
    pub id: i64,
    pub part: Part,
    pub how: How,
}

/// What a list came to.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Listed {
    /// What the mod is still asked to make.
    pub orders: Vec<Order>,
    pub settled: Vec<Settled>,
}

/// One stored row.
struct Row {
    id: i64,
    item: Item,
    want_day: Option<String>,
    want_paused: Option<bool>,
}

const ROW: &str = "id, thing, title, day, is_next, fixed, paused, want_day, want_paused";

fn read_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Row> {
    let next = r.get(4)?;
    Ok(Row {
        id: r.get(0)?,
        item: Item {
            thing: r.get(1)?,
            title: r.get(2)?,
            day: r
                .get::<_, Option<String>>(3)?
                .map(|date| Day { date, next }),
            fixed: r.get(5)?,
            paused: r.get(6)?,
        },
        want_day: r.get(7)?,
        want_paused: r.get(8)?,
    })
}

impl Row {
    /// Whether the call would have let it in: one written past it is not.
    fn holds(&self) -> bool {
        let real = |day: &String| real_overlay_date(day);
        user_line_fault(&self.item.title, THING_TITLE_MAX_CHARS, false).is_ok()
            && self.item.day.iter().all(|d| real(&d.date))
            && self.want_day.iter().all(real)
    }

    /// The thing as it is once the mod has made what it is asked.
    fn effective(&self) -> (Option<Day>, Option<bool>) {
        let day = self.item.day.clone().map(|d| Day {
            date: self.want_day.clone().unwrap_or(d.date),
            next: d.next,
        });
        (day, self.item.paused.map(|p| self.want_paused.unwrap_or(p)))
    }
}

/// Keep `items` as the whole list of `mod_id`, in the caller's transaction, and settle what was asked of them
/// by what they say. The same list again writes nothing.
pub fn put(tx: &Connection, mod_id: &str, items: &[Item]) -> Result<Listed> {
    let mut old = Vec::new();
    {
        let mut stmt = tx.prepare(&format!("SELECT {ROW} FROM mod_things WHERE mod_id = ?1"))?;
        for row in stmt.query_map([mod_id], read_row)? {
            match row {
                Ok(row) => old.push(row),
                Err(e) if is_wrong_type(&e) => {}
                Err(e) => return Err(e.into()),
            }
        }
    }
    let mut listed = Listed::default();
    let known: std::collections::HashMap<&str, &Row> =
        old.iter().map(|r| (r.item.thing.as_str(), r)).collect();
    for item in items {
        let Some(row) = known.get(item.thing.as_str()) else {
            tx.execute(
                "INSERT INTO mod_things(mod_id, thing, title, day, is_next, fixed, paused) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
                 ON CONFLICT(mod_id, thing) DO UPDATE SET title = excluded.title, day = excluded.day, \
                     is_next = excluded.is_next, fixed = excluded.fixed, paused = excluded.paused, \
                     want_day = NULL, want_paused = NULL",
                params![
                    mod_id,
                    item.thing,
                    item.title,
                    item.day.as_ref().map(|d| &d.date),
                    item.day.as_ref().is_some_and(|d| d.next),
                    item.fixed,
                    item.paused
                ],
            )?;
            continue;
        };
        let mut settle = |part, how| {
            listed.settled.push(Settled {
                id: row.id,
                part,
                how,
            })
        };
        let want_day = row.want_day.clone().filter(|want| {
            let asked = row.item.day.clone().map(|d| Day {
                date: want.clone(),
                ..d
            });
            if item.day == asked {
                settle(Part::Day, How::Made);
            } else if item.fixed || item.day != row.item.day {
                settle(Part::Day, How::Moved);
            } else {
                return true;
            }
            false
        });
        let want_paused = row.want_paused.filter(|want| {
            if item.paused == Some(*want) {
                settle(Part::Paused, How::Made);
            } else if item.paused != row.item.paused {
                settle(Part::Paused, How::Moved);
            } else {
                return true;
            }
            false
        });
        if want_day.is_some() || want_paused.is_some() {
            listed.orders.push(Order {
                thing: item.thing.clone(),
                day: item
                    .day
                    .clone()
                    .zip(want_day.clone())
                    .map(|(d, date)| Day { date, ..d }),
                paused: want_paused,
            });
        }
        if row.item != *item || row.want_day != want_day || row.want_paused != want_paused {
            tx.execute(
                "UPDATE mod_things SET title = ?2, day = ?3, is_next = ?4, fixed = ?5, paused = ?6, \
                        want_day = ?7, want_paused = ?8 WHERE id = ?1",
                params![
                    row.id,
                    item.title,
                    item.day.as_ref().map(|d| &d.date),
                    item.day.as_ref().is_some_and(|d| d.next),
                    item.fixed,
                    item.paused,
                    want_day,
                    want_paused
                ],
            )?;
        }
    }
    let kept: std::collections::HashSet<&str> = items.iter().map(|i| i.thing.as_str()).collect();
    for row in old
        .iter()
        .filter(|r| !kept.contains(r.item.thing.as_str()))
    {
        tx.execute("DELETE FROM mod_things WHERE id = ?1", [row.id])?;
        let parts = [
            (Part::Day, row.want_day.is_some()),
            (Part::Paused, row.want_paused.is_some()),
        ];
        for (part, _) in parts.into_iter().filter(|(_, asked)| *asked) {
            listed.settled.push(Settled {
                id: row.id,
                part,
                how: How::Gone,
            });
        }
    }
    Ok(listed)
}

/// One thing as the assistant's record keeps it: as it is once the mod has made what it is asked. Its days
/// carry the names the page shows them by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Stored {
    pub title: String,
    pub day: Option<String>,
    pub next: Option<String>,
    pub paused: Option<bool>,
    /// The mod, by its id and its name.
    pub r#mod: String,
    pub mod_name: String,
    #[serde(skip)]
    pub fixed: bool,
}

fn one(conn: &Connection, id: i64) -> Result<Option<(Row, String)>> {
    let found = conn
        .query_row(
            &format!("SELECT {ROW}, mod_id FROM mod_things WHERE id = ?1"),
            [id],
            |r| Ok((read_row(r)?, r.get::<_, String>(9)?)),
        )
        .optional();
    match found {
        Ok(found) => Ok(found.filter(|(row, _)| row.holds())),
        Err(e) if is_wrong_type(&e) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn stored(conn: &Connection, id: i64) -> Result<Option<Stored>> {
    let Some((row, mod_id)) = one(conn, id)? else {
        return Ok(None);
    };
    let (day, paused) = row.effective();
    let (next, day) = match day {
        Some(d) if d.next => (Some(d.date), None),
        d => (None, d.map(|d| d.date)),
    };
    Ok(Some(Stored {
        title: row.item.title,
        day,
        next,
        paused,
        mod_name: name_of(conn, &mod_id)?,
        r#mod: mod_id,
        fixed: row.item.fixed,
    }))
}

fn name_of(conn: &Connection, mod_id: &str) -> Result<String> {
    Ok(conn.query_row(
        "SELECT substr(name, 1, 80) FROM mods WHERE id = ?1",
        [mod_id],
        |r| r.get(0),
    )?)
}

/// Whether `mod_id` runs and takes changes to its things.
pub fn takes(conn: &Connection, mod_id: &str) -> Result<bool> {
    Ok(declaring(conn, CONTRIBUTION, Which::Running)?
        .iter()
        .any(|m| m.id.as_str() == mod_id))
}

/// Ask the mod for another day for its thing. The day it has already takes the order back.
pub fn want_day(tx: &Connection, id: i64, day: &str) -> Result<()> {
    tx.execute(
        "UPDATE mod_things SET want_day = CASE WHEN day IS ?2 THEN NULL ELSE ?2 END \
          WHERE id = ?1 AND day IS NOT NULL",
        params![id, day],
    )?;
    Ok(())
}

/// Ask the mod to pause its thing or to go on with it. As it is already takes the order back.
pub fn want_paused(tx: &Connection, id: i64, paused: bool) -> Result<()> {
    tx.execute(
        "UPDATE mod_things SET want_paused = CASE WHEN paused = ?2 THEN NULL ELSE ?2 END \
          WHERE id = ?1 AND paused IS NOT NULL",
        params![id, paused],
    )?;
    Ok(())
}

/// Whether the mod has yet to make what it is asked of this part.
pub fn is_asked(conn: &Connection, id: i64, part: Part) -> Result<bool> {
    let column = match part {
        Part::Day => "want_day",
        Part::Paused => "want_paused",
    };
    Ok(conn
        .query_row(
            &format!("SELECT {column} IS NOT NULL FROM mod_things WHERE id = ?1"),
            [id],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(false))
}

/// The things of one mod, for the assistant to read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Group {
    pub mod_id: String,
    /// The mod's name.
    pub name: String,
    /// What the mod calls these things.
    pub label: String,
    pub things: Vec<Line>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub id: i64,
    pub title: String,
    pub day: Option<Day>,
    pub fixed: bool,
    pub paused: Option<bool>,
}

/// What the running mods handed over, in the order they listed it, each as it is once an order is made.
pub fn groups(conn: &Connection) -> Result<Vec<Group>> {
    let mut out = Vec::new();
    for m in declaring(conn, CONTRIBUTION, Which::Running)? {
        let mut stmt = conn.prepare(&format!(
            "SELECT {ROW} FROM mod_things \
              WHERE mod_id = ?1 AND length(title) <= ?2 ORDER BY id LIMIT ?3"
        ))?;
        let rows = stmt.query_map(
            params![
                m.id.as_str(),
                THING_TITLE_MAX_CHARS as i64,
                THINGS_MAX as i64
            ],
            read_row,
        )?;
        let mut things = Vec::new();
        for row in rows {
            let row = match row {
                Ok(row) if row.holds() => row,
                Ok(_) => continue,
                Err(e) if is_wrong_type(&e) => continue,
                Err(e) => return Err(e.into()),
            };
            let (day, paused) = row.effective();
            things.push(Line {
                id: row.id,
                title: row.item.title,
                day,
                fixed: row.item.fixed,
                paused,
            });
        }
        if !things.is_empty() {
            out.push(Group {
                name: name_of(conn, m.id.as_str())?,
                mod_id: m.id.as_str().to_owned(),
                label: m.label,
                things,
            });
        }
    }
    Ok(out)
}

/// The running mods that have something to make.
pub fn asked(conn: &Connection) -> Result<Vec<ModId>> {
    let mut out = Vec::new();
    for m in declaring(conn, CONTRIBUTION, Which::Running)? {
        let waits: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM mod_things \
                            WHERE mod_id = ?1 AND (want_day IS NOT NULL OR want_paused IS NOT NULL))",
            [m.id.as_str()],
            |r| r.get(0),
        )?;
        if waits {
            out.push(m.id);
        }
    }
    Ok(out)
}

/// Tell the mods that have something to make to ask for it, off the runtime and with no guard held. One whose
/// page isn't open finds it when it next lists its things.
pub fn announce_asked(app: &tauri::AppHandle) {
    use tauri::Manager;
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        let mods = {
            let state = app.state::<crate::AppState>();
            let Ok(conn) = state.conn() else { return };
            asked(&conn).unwrap_or_default()
        };
        for id in mods {
            let _ = super::api::assistant_asked(&app, id);
        }
    }));
}

#[cfg(test)]
#[path = "things_tests.rs"]
mod tests;
