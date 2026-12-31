// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Opening PM from anywhere (#1310): the Settings section, the page collecting what was asked for, and what
//! the small window shows.

use tauri::AppHandle;

use crate::error::Result;
use crate::open_anywhere::store::Saved;
use crate::open_anywhere::{self, OpenAnywhereStatus};

#[tauri::command]
pub async fn get_open_anywhere(app: AppHandle) -> Result<OpenAnywhereStatus> {
    Ok(open_anywhere::status(&app).await)
}

/// Keep a choice and put it into force. Refused, with nothing changed, for a key PM can't have.
#[tauri::command]
pub async fn set_open_anywhere(app: AppHandle, choice: Saved) -> Result<OpenAnywhereStatus> {
    open_anywhere::set(&app, choice).await
}

/// Open the desktop's own window for changing the key (Linux).
#[tauri::command]
pub fn change_open_anywhere_key(app: AppHandle) -> Result<()> {
    open_anywhere::change_key(&app)
}

/// Have KDE know the Copilot key, or no longer: two small files in the account's own keyboard settings, which
/// count from the next login. Refused where somebody else's files are in the way.
#[tauri::command]
pub async fn set_copilot_key(app: AppHandle, on: bool) -> Result<OpenAnywhereStatus> {
    open_anywhere::set_copilot_key(&app, on).await
}

/// What the page should open now, as a word (`open_anywhere::Target`), once: the page asks when it is past
/// every lock, and whenever it is told something is waiting after that.
///
/// **Async on purpose**, as `open_calendar_window` is: it may build that window.
#[tauri::command]
pub async fn take_open_request(app: AppHandle) -> Result<Option<String>> {
    Ok(open_anywhere::take_pending(&app).await)
}

/// The pieces the small window shows (`open_anywhere::panel`), for its own page.
#[tauri::command]
pub fn get_briefing_panel(app: AppHandle) -> String {
    open_anywhere::panel(&app).to_string()
}
