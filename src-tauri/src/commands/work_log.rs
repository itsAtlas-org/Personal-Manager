// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Developer tab's trial of [`crate::assistant::work_log`]: which document tells the assistant what the
//! user's other AI apps are doing, and reading it. PM reads it at its source when the person asks, and by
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

async fn read_chosen(app: &AppHandle) -> Result<()> {
    let wanted = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        work_log::to_read(&conn)?
    };
    match wanted {
        Some(wanted) => read(app, wanted).await,
        None => Err(Error::Other("PM no longer has that document.".into())),
    }
}

fn state_of(app: &AppHandle) -> Result<Option<State>> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    work_log::state(&conn, Utc::now())
}

/// The schedule's turn: only when the last read was a while ago.
pub(super) async fn read_if_due(app: &AppHandle) -> Result<()> {
    let wanted = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        work_log::due(&conn, Utc::now())?
    };
    match wanted {
        Some(wanted) => read(app, wanted).await,
        None => Ok(()),
    }
}

/// The chosen document and what PM read of it; `null` while there is none.
#[tauri::command]
pub async fn work_log_state(window: tauri::Window) -> Result<Option<State>> {
    require_main_window(&window)?;
    state_of(window.app_handle())
}

/// Read the document at `link` from now on.
#[tauri::command]
pub async fn choose_work_log(window: tauri::Window, link: String) -> Result<Option<State>> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let run = async {
        {
            let conn = state.conn()?;
            work_log::choose(&conn, &link)?;
        }
        read_chosen(&app).await?;
        state_of(&app)
    };
    state.in_one_vault(run).await
}

/// Read it again now.
#[tauri::command]
pub async fn read_work_log(window: tauri::Window) -> Result<Option<State>> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let run = async {
        read_chosen(&app).await?;
        state_of(&app)
    };
    state.in_one_vault(run).await
}

/// Stop reading it, and forget what was read. The document itself stays where it is.
#[tauri::command]
pub async fn stop_work_log(window: tauri::Window) -> Result<Option<State>> {
    require_main_window(&window)?;
    let app = window.app_handle();
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        work_log::stop(&conn)?;
    }
    state_of(app)
}
