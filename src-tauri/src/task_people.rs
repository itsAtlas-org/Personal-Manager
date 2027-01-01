// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who a task is for, or about (#1506): the people the user linked to it, by their ids alone.
//!
//! This is beside the task, never in it. [`crate::tasks::Task`] has no field for a person, so neither of the
//! doors a task leaves PM through (the mods' API and the `tasks` tool of a connected app) can carry one, and
//! a linked phone gets none either (INVARIANTS.md I-40). Their names are joined on in `people/on_tasks.rs`,
//! which is the address book's and for the user's own screens: what uses this file learns nobody's name.
//!
//! A row goes with its task and with its person. A deleted task that the assistant's Undo brings back has its
//! people again ([`put_back_in`]), and a merge of two people moves the links (`people/on_tasks.rs`).

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::tasks::require_transaction;

/// Somebody on a task, and since when.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OnTask {
    pub person: i64,
    pub since: String,
}

/// Who is on `task`, in the order they were added. Somebody in Trash is among them.
pub fn on(conn: &Connection, task: i64) -> Result<Vec<OnTask>> {
    let rows = conn
        .prepare_cached(
            "SELECT person_id, created_at FROM task_people WHERE task_id = ?1 \
              ORDER BY created_at, person_id",
        )?
        .query_map(params![task], |r| {
            Ok(OnTask {
                person: r.get(0)?,
                since: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// Put `people` on `task`. Somebody who is on it already keeps their place, and somebody deleted in the
/// meantime is left out: a save isn't lost over them.
pub fn add_in(tx: &Connection, task: i64, people: &[i64]) -> Result<()> {
    require_transaction(tx)?;
    for person in people {
        tx.execute(
            "INSERT OR IGNORE INTO task_people(task_id, person_id) \
             SELECT t.id, p.id FROM tasks t, people p WHERE t.id = ?1 AND p.id = ?2",
            params![task, person],
        )?;
    }
    Ok(())
}

/// Put some on `task` and take some off, and leave everybody else. Never "these are all of them": somebody in
/// Trash isn't shown, and would be lost by a save that couldn't name them.
pub fn change(conn: &Connection, task: i64, add: &[i64], take_off: &[i64]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for person in take_off {
        tx.execute(
            "DELETE FROM task_people WHERE task_id = ?1 AND person_id = ?2",
            params![task, person],
        )?;
    }
    add_in(&tx, task, add)?;
    tx.commit()?;
    Ok(())
}

/// The people a task had when it was deleted, for one that came back. Whoever is gone since stays gone.
pub fn put_back_in(tx: &Connection, task: i64, people: &[OnTask]) -> Result<()> {
    require_transaction(tx)?;
    for OnTask { person, since } in people {
        tx.execute(
            "INSERT OR IGNORE INTO task_people(task_id, person_id, created_at) \
             SELECT ?1, id, ?3 FROM people WHERE id = ?2",
            params![task, person, since],
        )?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "task_people_tests.rs"]
mod tests;
