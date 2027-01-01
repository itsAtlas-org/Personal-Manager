// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Moods tab: entering how a day was, and what can be picked for it. The work is [`crate::health::diary`]'s.
//!
//! Every command is the vault owner's, as all of Health is, and those that change something are the main window's.
//! Nothing here is logged, and no error repeats what was written.

use chrono::NaiveDate;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::health::diary::{self, Change, Choices, Draft, Elsewhere, Written};
use crate::health::{reading, Days};
use crate::AppState;

use super::vaults::require_vault_owner;

/// The most days one look covers: a year and the weeks around it.
const DAYS_MOST: i64 = 400;

pub(super) fn require_main_window(window: &tauri::Window) -> Result<()> {
    if super::shared::main_window_ok(window.label()) {
        return Ok(());
    }
    Err(Error::Other(
        "Moods can only be changed in PM's main window.".into(),
    ))
}

/// Everything the page needs to enter a day.
#[derive(Serialize)]
pub struct Diary {
    pub choices: Choices,
    /// What the person had in another app and can't pick in PM yet.
    pub elsewhere: Elsewhere,
}

fn diary_now(conn: &rusqlite::Connection) -> Result<Diary> {
    Ok(Diary {
        choices: diary::choices(conn)?,
        elsewhere: diary::elsewhere(conn)?,
    })
}

#[tauri::command]
pub fn mood_diary(app: AppHandle) -> Result<Diary> {
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let now = diary_now(&*state.conn()?);
    now
}

/// The entries from the day `from` up to `to`, which isn't in them.
#[tauri::command]
pub fn mood_entries(app: AppHandle, from: NaiveDate, to: NaiveDate) -> Result<Vec<Written>> {
    require_vault_owner(&app)?;
    if !(1..=DAYS_MOST).contains(&(to - from).num_days()) {
        return Err(Error::Other("That's too many days at once.".into()));
    }
    let state = app.state::<AppState>();
    let entries = diary::read(&*state.conn()?, Days { from, to });
    entries
}

/// Keep an entry, a new one or a changed one, and say its id.
#[tauri::command]
pub fn save_mood(window: tauri::Window, app: AppHandle, entry: Draft) -> Result<String> {
    require_main_window(&window)?;
    write(&app, |tx| {
        let now = chrono::Utc::now();
        // The day is the one this computer shows, which a zone kept in PM may not have yet. Nowhere on earth is it
        // later than this.
        let latest = (now + chrono::Duration::hours(14)).date_naive();
        diary::save(tx, &entry, latest, now.timestamp())
    })
}

#[tauri::command]
pub fn delete_mood(window: tauri::Window, app: AppHandle, id: String) -> Result<()> {
    require_main_window(&window)?;
    write(&app, |tx| diary::delete(tx, &id))
}

/// Change what can be picked, and say how it stands then.
#[tauri::command]
pub fn change_mood_choices(window: tauri::Window, app: AppHandle, change: Change) -> Result<Diary> {
    require_main_window(&window)?;
    write(&app, |tx| {
        diary::change(tx, change)?;
        diary_now(tx)
    })
}

/// Make the activities and the words from another app the ones to pick in PM. With `only`, without those that PM
/// came with.
#[tauri::command]
pub fn take_over_moods(window: tauri::Window, app: AppHandle, only: bool) -> Result<Diary> {
    require_main_window(&window)?;
    write(&app, |tx| {
        diary::take_over(tx, only)?;
        diary_now(tx)
    })
}

/// All of `work` or, when something fails, nothing of it. Then the Calendar and the Health page are told.
pub(super) fn write<T>(
    app: &AppHandle,
    work: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<T>,
) -> Result<T> {
    require_vault_owner(app)?;
    let state = app.state::<AppState>();
    let done = {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        let done = work(&tx)?;
        tx.commit()?;
        done
    };
    reading::announce(app);
    Ok(done)
}
