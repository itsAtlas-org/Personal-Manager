// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Developer tab's trial of [`crate::assistant::work_log`]: which documents tell the assistant what the
//! user's other AI apps are doing, and reading them. PM reads one at its source when the person asks, and by
//! itself when it changed, which it asks about once an hour ([`super::read_at_source`]).

use chrono::Utc;
use tauri::{AppHandle, Manager};

use crate::assistant::work_log::{self, State, Wanted};
use crate::error::{Error, Result};
use crate::AppState;

use super::assistant_bundle::require_main_window;
use super::read_at_source::read_document;

/// Read `wanted` at its source and keep what came of it. Holds nothing while it waits for the network.
async fn read(app: &AppHandle, wanted: Wanted) -> Result<()> {
    let read = read_document(app, wanted.document, false, wanted.seen.as_deref()).await;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    work_log::keep_reading(&conn, &wanted, read.map_err(|e| e.to_string()), Utc::now())
}

async fn read_chosen(app: &AppHandle, file: &str) -> Result<()> {
    let wanted = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        work_log::to_read(&conn, file)?
    };
    match wanted {
        Some(wanted) => read(app, wanted).await,
        None => Err(Error::Other("PM no longer has that document.".into())),
    }
}

fn state_of(app: &AppHandle) -> Result<Vec<State>> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    work_log::state(&conn, Utc::now())
}

/// The schedule's turn: each one whose last read was a while ago. One that can't be read doesn't keep the
/// others from it.
pub(super) async fn read_if_due(app: &AppHandle) -> Result<()> {
    let wanted = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        work_log::due(&conn, Utc::now())?
    };
    let mut all = Ok(());
    for wanted in wanted {
        let read = read(app, wanted).await;
        all = all.and(read);
    }
    all
}

/// The chosen documents and what PM read of them.
#[tauri::command]
pub async fn work_log_state(window: tauri::Window) -> Result<Vec<State>> {
    require_main_window(&window)?;
    state_of(window.app_handle())
}

/// Read the document at `link` from now on, beside the others.
#[tauri::command]
pub async fn choose_work_log(window: tauri::Window, link: String) -> Result<Vec<State>> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let run = async {
        let file = {
            let conn = state.conn()?;
            work_log::choose(&conn, &link)?
        };
        read_chosen(&app, &file).await?;
        state_of(&app)
    };
    state.in_one_vault(run).await
}

/// Read the one `file` names again now.
#[tauri::command]
pub async fn read_work_log(window: tauri::Window, file: String) -> Result<Vec<State>> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let run = async {
        read_chosen(&app, &file).await?;
        state_of(&app)
    };
    state.in_one_vault(run).await
}

/// Stop reading that one, and forget what was read of it. The document itself stays where it is.
#[tauri::command]
pub async fn stop_work_log(window: tauri::Window, file: String) -> Result<Vec<State>> {
    require_main_window(&window)?;
    let app = window.app_handle();
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        work_log::stop(&conn, &file)?;
    }
    state_of(app)
}
