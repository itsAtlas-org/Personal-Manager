// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The daily question how the day was: its time, set in the Moods tab, and its answer, from the small window
//! (`crate::mood_reminder`) or the line on Focus. Both only say which of the five moods it was; PM knows the day.

use chrono::{Local, NaiveDate};
use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::mood_diary::{require_main_window, write};
use super::vaults::require_vault_owner;
use crate::error::{Error, Result};
use crate::health::diary::{self, Draft};
use crate::mood_reminder::{self, LABEL};
use crate::AppState;

/// "HH:MM", or nothing while it is off.
#[tauri::command]
pub fn mood_reminder(app: AppHandle) -> Result<Option<String>> {
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let at = mood_reminder::at(&*state.conn()?)?;
    Ok(at.map(|at| at.format("%H:%M").to_string()))
}

#[tauri::command]
pub fn set_mood_reminder(window: tauri::Window, app: AppHandle, at: Option<String>) -> Result<()> {
    require_main_window(&window)?;
    write(&app, |tx| {
        mood_reminder::set(tx, at.as_deref(), Local::now().naive_local())
    })
}

/// A day that has no mood yet.
#[derive(Serialize)]
pub struct Question {
    pub day: NaiveDate,
    /// The words for the steps 1 to 5.
    pub words: Vec<String>,
}

/// What PM may ask now, or nothing.
#[tauri::command]
pub fn mood_question(app: AppHandle) -> Result<Option<Question>> {
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let Some(day) = mood_reminder::open(&conn, Local::now().naive_local())? else {
        return Ok(None);
    };
    Ok(Some(Question {
        day,
        words: diary::choices(&conn)?.words,
    }))
}

/// Answer for `day`, as long as nobody has: a window that was left open changes nothing.
#[tauri::command]
pub fn answer_mood_question(
    window: tauri::Window,
    app: AppHandle,
    day: NaiveDate,
    step: u8,
) -> Result<()> {
    if window.label() != LABEL {
        require_main_window(&window)?;
    }
    write(&app, |tx| {
        let now = Local::now();
        if mood_reminder::open(tx, now.naive_local())? != Some(day) {
            return Err(Error::Other("That day has a mood already.".into()));
        }
        let entry = Draft {
            id: None,
            day,
            time: (day == now.date_naive()).then(|| now.format("%H:%M").to_string()),
            step,
            activities: Vec::new(),
            note: String::new(),
        };
        diary::save(tx, &entry, now.date_naive(), now.timestamp()).map(|_| ())
    })
}

/// Take the window away: for today, or for an hour.
#[tauri::command]
pub fn close_mood_question(app: AppHandle, later: bool) {
    if later {
        mood_reminder::later(&app);
    } else {
        mood_reminder::close(&app);
    }
}
