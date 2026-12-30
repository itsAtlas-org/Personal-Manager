// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The documents and folders the user asked PM to watch ([`crate::assistant::watch`]): choosing them,
//! looking at what was found, and reading them, by the schedule ([`super::read_at_source`]) or at a press.

use chrono::Utc;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Window};

use crate::assistant::entry_filing::Sorting;
use crate::assistant::watch::{self, Shown, Wanted, Watch};
use crate::assistant::Switches;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::AppState;

use super::assistant_bundle::require_main_window;
use super::read_at_source::read_document;

/// Emitted (with `()`) after what is watched, or what was found, changed.
pub(super) const WATCH_CHANGED: &str = "watch://changed";

/// The most documents one turn of the schedule reads, and one press.
const A_TURN: usize = 5;
const A_PRESS: usize = 20;
/// The most entries the screen gets.
const SHOWN_MOST: usize = 100;

/// What is watched. `on`: the assistant is on, so PM reads it by itself.
#[derive(Serialize)]
pub struct Watching {
    pub on: bool,
    pub watches: Vec<Watch>,
}

/// Run `work` on the open store, off the UI's thread.
async fn on_the_store<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce(&mut rusqlite::Connection) -> Result<T> + Send + 'static,
) -> Result<T> {
    let app = app.clone();
    spawn_blocking_result("the watched documents", move || {
        let state = app.state::<AppState>();
        let mut conn = state.conn()?;
        work(&mut conn)
    })
    .await
}

async fn watching(app: &AppHandle) -> Result<Watching> {
    let device = crate::location::commands::this_device(app)?;
    on_the_store(app, move |conn| {
        Ok(Watching {
            on: Switches::read(conn, &device)?.on,
            watches: watch::list(conn, Utc::now())?,
        })
    })
    .await
}

/// Read each of `wanted`, one after another. One that fails keeps its error and doesn't stop the others.
async fn read(app: &AppHandle, wanted: Vec<Wanted>) -> Result<()> {
    let any = !wanted.is_empty();
    for one in wanted {
        let tried = one.clone();
        on_the_store(app, move |conn| watch::trying(conn, &tried, Utc::now())).await?;
        let read = read_document(app, one.document, one.stored, one.seen.as_deref()).await;
        on_the_store(app, move |conn| {
            watch::keep_reading(conn, &one, read.map_err(|e| e.to_string()), Utc::now())
        })
        .await?;
    }
    if any {
        let _ = app.emit(WATCH_CHANGED, ());
    }
    Ok(())
}

/// The schedule's turn.
pub(super) async fn read_what_is_due(app: &AppHandle) -> Result<()> {
    let wanted = on_the_store(app, |conn| {
        watch::follow(conn, Utc::now(), false)?;
        watch::due(conn, Utc::now(), None, A_TURN)
    })
    .await?;
    read(app, wanted).await
}

/// What is watched, and what PM read of it.
#[tauri::command]
pub async fn watch_list(window: Window) -> Result<Watching> {
    require_main_window(&window)?;
    watching(window.app_handle()).await
}

/// Watch one document from now on. PM reads it and keeps its entries.
#[tauri::command]
pub async fn watch_document(window: Window, document: i64, sorting: Sorting) -> Result<Watching> {
    begin(window, move |conn| {
        watch::watch_document(conn, document, sorting, Utc::now())
    })
    .await
}

/// Watch the documents directly in a connected folder, and those that come into it.
#[tauri::command]
pub async fn watch_folder(window: Window, folder: String, sorting: Sorting) -> Result<Watching> {
    begin(window, move |conn| {
        watch::watch_folder(conn, &folder, sorting, Utc::now())
    })
    .await
}

async fn begin(
    window: Window,
    work: impl FnOnce(&mut rusqlite::Connection) -> Result<()> + Send + 'static,
) -> Result<Watching> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let syncing = state.sync_active();
    let run = async {
        on_the_store(&app, move |conn| {
            work(conn)?;
            watch::follow(conn, Utc::now(), syncing)
        })
        .await?;
        let _ = app.emit(WATCH_CHANGED, ());
        watching(&app).await
    };
    state.in_one_vault(run).await
}

/// Stop, and delete what PM kept of it. The document or folder itself stays where it is.
#[tauri::command]
pub async fn stop_watching(window: Window, watch: i64) -> Result<Watching> {
    require_main_window(&window)?;
    let app = window.app_handle();
    on_the_store(app, move |conn| watch::stop(conn, watch)).await?;
    // The line on top of Focus may have been one of its entries.
    crate::mods::focus::announce_changed(app);
    let _ = app.emit(WATCH_CHANGED, ());
    watching(app).await
}

/// Read one of them again now.
#[tauri::command]
pub async fn read_watched(window: Window, watch: i64) -> Result<Watching> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    if state.rebuild_running() {
        return Err(Error::Other(
            "PM is working on your documents. Try again when it is done.".into(),
        ));
    }
    let syncing = state.sync_active();
    let run = async {
        let wanted = on_the_store(&app, move |conn| {
            watch::follow(conn, Utc::now(), syncing)?;
            watch::due(conn, Utc::now(), Some(watch), A_PRESS)
        })
        .await?;
        read(&app, wanted).await?;
        watching(&app).await
    };
    state.in_one_vault(run).await
}

/// What is in one of them, the entries found last first.
#[tauri::command]
pub async fn watched_entries(window: Window, watch: i64) -> Result<Vec<Shown>> {
    require_main_window(&window)?;
    on_the_store(window.app_handle(), move |conn| {
        watch::shown(conn, watch, SHOWN_MOST)
    })
    .await
}
