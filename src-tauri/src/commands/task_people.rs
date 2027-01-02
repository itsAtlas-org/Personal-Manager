// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who a task is for, or about: thin commands over `crate::task_people` (the links) and
//! `crate::people::on_tasks` (the names). Apart from `commands/tasks.rs`, whose answers name no person.
//!
//! For the main window and the pop-out Calendar, which shows and edits the same tasks. Not model-path code:
//! what they answer names the user's contacts.

use std::collections::BTreeMap;

use tauri::{AppHandle, State, Window};

use super::shared::{require_people_main_window, require_people_window, resolve_zone};
use crate::error::Result;
use crate::people::on_tasks::{self, TaskPerson};
use crate::tasks::{self, Task};
use crate::{clock, task_people, AppState};

/// Who is on each task that has somebody, by the task's id: of one task, or of every one.
#[tauri::command]
pub fn people_on_tasks(
    window: Window,
    state: State<'_, AppState>,
    task: Option<i64>,
) -> Result<BTreeMap<i64, Vec<TaskPerson>>> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    on_tasks::by_task(&conn, task)
}

/// Put people on a task and take others off.
#[tauri::command]
pub fn change_people_on_task(
    window: Window,
    app: AppHandle,
    state: State<'_, AppState>,
    task: i64,
    add: Vec<i64>,
    take_off: Vec<i64>,
) -> Result<()> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    task_people::change(&conn, task, &add, &take_off)?;
    drop(conn);
    tasks::announce_changed(&app);
    Ok(())
}

/// The open tasks somebody is on, for their record.
#[tauri::command]
pub fn open_tasks_of_person(
    window: Window,
    state: State<'_, AppState>,
    person: i64,
) -> Result<Vec<Task>> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let today = clock::today_sql_in(resolve_zone(&conn));
    on_tasks::open_tasks(&conn, person, &today)
}
