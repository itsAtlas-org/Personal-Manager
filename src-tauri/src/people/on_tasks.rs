// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The people the user linked to a task, by name: [`crate::task_people`] knows them by id alone, and this is
//! where the address book says who they are. For the user's own eyes: a task's row and its editor, and the open
//! tasks on a person's record. PM's assistant reads it
//! through [`super::for_assistant`], where it may read the tasks and the contacts. No mod, connected app or
//! linked phone is told (I-40).
//!
//! Somebody in Trash isn't shown, and is on the task again when they come back. Deleted for good, their rows
//! go with them (the foreign key). A merge puts whoever stays on the tasks of the one folded in.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::tasks::{self, Task};

/// Someone on a task.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct TaskPerson {
    pub id: i64,
    #[serde(rename = "uid")]
    pub ident: String,
    pub name: String,
}

impl std::fmt::Debug for TaskPerson {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TaskPerson")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

/// Who is on each task that has somebody, in the order they were added: of one task, or of all of them.
pub fn by_task(conn: &Connection, task: Option<i64>) -> Result<BTreeMap<i64, Vec<TaskPerson>>> {
    let mut stmt = conn.prepare(
        "SELECT tp.task_id, p.id, p.uid, p.display_name \
           FROM task_people tp JOIN people p ON p.id = tp.person_id \
          WHERE p.trashed_at IS NULL AND (?1 IS NULL OR tp.task_id = ?1) \
          ORDER BY tp.task_id, tp.created_at, p.id",
    )?;
    let rows = stmt.query_map(params![task], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            TaskPerson {
                id: r.get(1)?,
                ident: r.get(2)?,
                name: r.get(3)?,
            },
        ))
    })?;
    let mut out: BTreeMap<i64, Vec<TaskPerson>> = BTreeMap::new();
    for row in rows {
        let (task, person) = row?;
        out.entry(task).or_default().push(person);
    }
    Ok(out)
}

/// The tasks `person` is on that aren't done, in the one global order. Parked ones and those of an archived
/// project are among them, and say so: on somebody's record what is open with them is the question.
pub fn open_tasks(conn: &Connection, person: i64, today: &str) -> Result<Vec<Task>> {
    let theirs: HashSet<i64> = conn
        .prepare("SELECT task_id FROM task_people WHERE person_id = ?1")?
        .query_map(params![person], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if theirs.is_empty() {
        return Ok(Vec::new());
    }
    let mut tasks = tasks::list(conn, None, today)?;
    tasks.retain(|t| theirs.contains(&t.id) && t.status != tasks::STATUS_DONE);
    Ok(tasks)
}

// --- a merge ------------------------------------------------------------------------------------------

/// One row of `task_people`, less whose it is.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct TaskRow {
    task: i64,
    created_at: String,
}

/// Every task row of `person`.
pub(super) fn rows_of(tx: &Connection, person: i64) -> Result<Vec<TaskRow>> {
    let rows = tx
        .prepare(
            "SELECT task_id, created_at FROM task_people WHERE person_id = ?1 ORDER BY task_id",
        )?
        .query_map(params![person], |r| {
            Ok(TaskRow {
                task: r.get(0)?,
                created_at: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// A task deleted since can't come back: skip it, never fail an Undo.
fn put(tx: &Connection, person: i64, row: &TaskRow) -> Result<bool> {
    let n = tx.execute(
        "INSERT OR IGNORE INTO task_people(task_id, person_id, created_at) \
         SELECT id, ?2, ?3 FROM tasks WHERE id = ?1",
        params![row.task, person, row.created_at],
    )?;
    Ok(n > 0)
}

/// Whoever stays is on the tasks of the one folded in, `rows`. Returns the rows it added, for
/// [`unfollow_merge`].
pub(super) fn follow_merge(tx: &Connection, rows: &[TaskRow], into: i64) -> Result<Vec<TaskRow>> {
    let mut added = Vec::new();
    for row in rows {
        if put(tx, into, row)? {
            added.push(row.clone());
        }
    }
    Ok(added)
}

/// The merge is taken back: `added` leaves whoever stayed, and `rows` are the other's again.
pub(super) fn unfollow_merge(
    tx: &Connection,
    from: i64,
    into: i64,
    rows: &[TaskRow],
    added: &[TaskRow],
) -> Result<()> {
    for row in added {
        tx.execute(
            "DELETE FROM task_people WHERE task_id = ?1 AND person_id = ?2",
            params![row.task, into],
        )?;
    }
    for row in rows {
        put(tx, from, row)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "on_tasks_tests.rs"]
mod tests;
