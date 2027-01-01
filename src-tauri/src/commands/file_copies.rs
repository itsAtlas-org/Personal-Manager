// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM keeps of an account's cloud files on this computer, for Settings (`crate::file_copies`).

use std::path::Path;

use chrono::Utc;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::vaults::require_vault_owner;
use crate::blocking::spawn_blocking_result;
use crate::error::Result;
use crate::file_copies::{self as copies, Here, Settings, Sizes};
use crate::{drive, paths, AppState};

/// An account's settings, what they come to, and whether PM waits with the rest.
#[derive(Serialize)]
pub struct FileCopies {
    /// The ones that are saved.
    pub settings: Settings,
    /// Of the saved ones, or of `draft`.
    pub sizes: Sizes,
    /// The computer runs on its battery, so nothing is fetched but what the person opens.
    pub on_battery: bool,
}

fn read(state: &AppState, email: &str, draft: Option<Settings>) -> Result<FileCopies> {
    let conn = state.conn()?;
    let account = drive::account_id(email);
    let settings = copies::settings_of(&conn, &account)?;
    Ok(FileCopies {
        settings,
        sizes: copies::sizes(&conn, &account, &draft.unwrap_or(settings), Utc::now())?,
        on_battery: copies::fetch::on_battery(state),
    })
}

/// A Google Drive account's copies. With a `draft`, what those settings would come to: nothing is saved.
#[tauri::command]
pub async fn file_copies(
    app: AppHandle,
    email: String,
    draft: Option<Settings>,
) -> Result<FileCopies> {
    spawn_blocking_result("copies", move || {
        read(&app.state::<AppState>(), &email, draft)
    })
    .await
}

#[tauri::command]
pub async fn set_file_copies(
    app: AppHandle,
    email: String,
    settings: Settings,
) -> Result<FileCopies> {
    change(app, email, move |conn, account| {
        copies::save_settings(conn, account, &settings)
    })
    .await
}

/// Delete an account's copies. The settings stay, so what they ask for is fetched again.
#[tauri::command]
pub async fn delete_file_copies(app: AppHandle, email: String) -> Result<FileCopies> {
    change(app, email, copies::forget_copies).await
}

/// PM's copy of a document's file, when it has one.
#[tauri::command]
pub async fn document_copy(app: AppHandle, doc_id: i64) -> Result<Option<Here>> {
    spawn_blocking_result("copy", move || {
        copies::here(&*app.state::<AppState>().conn()?, doc_id)
    })
    .await
}

/// Save that copy as the file `path`, which the person chose.
#[tauri::command]
pub async fn save_document_copy(app: AppHandle, doc_id: i64, path: String) -> Result<()> {
    spawn_blocking_result("save copy", move || {
        let state = app.state::<AppState>();
        let data_dir = paths::data_dir(&app)?;
        copies::save_as(|| state.conn(), &data_dir, doc_id, Path::new(&path))
    })
    .await
}

async fn change(
    app: AppHandle,
    email: String,
    work: impl FnOnce(&rusqlite::Connection, &str) -> Result<()> + Send + 'static,
) -> Result<FileCopies> {
    require_vault_owner(&app)?;
    spawn_blocking_result("copies", move || {
        let state = app.state::<AppState>();
        {
            let conn = state.conn()?;
            work(&conn, &drive::account_id(&email))?;
            copies::sweep(&conn, &paths::data_dir(&app)?, Utc::now())?;
        }
        state.copies_wanted.notify_one();
        read(&state, &email, None)
    })
    .await
}
