// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bringing in the pages of a Notion export (`crate::notion`). Only the main window may, and PM opens every
//! picker itself, so no path comes from the page.

use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use super::shared::require_people_main_window;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::notion::run;
use crate::AppState;

#[tauri::command]
pub async fn notion_status(window: tauri::Window, app: AppHandle) -> Result<run::Status> {
    require_people_main_window(&window)?;
    spawn_blocking_result("Notion", move || run::status(&app)).await
}

fn place(picked: tauri_plugin_dialog::FilePath) -> Result<PathBuf> {
    picked
        .into_path()
        .map_err(|_| Error::Other("PM couldn't read the chosen file's place.".into()))
}

/// Choose an export, as zips or as the folder a browser made of one, and begin to read what is in it. Nothing is
/// written. False when the picker was closed without a choice.
#[tauri::command]
pub async fn pick_notion_export(
    window: tauri::Window,
    app: AppHandle,
    folder: bool,
) -> Result<bool> {
    use tauri_plugin_dialog::DialogExt;
    require_people_main_window(&window)?;
    let app2 = app.clone();
    // Not `spawn_blocking_result`: the picker answers an `Option`, as Snapchat's does.
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let words = crate::app_language::say("Choose what you exported from Notion");
        let dialog = app2.dialog().file().set_title(words);
        if folder {
            return dialog.blocking_pick_folder().map(|one| vec![one]);
        }
        dialog.add_filter("Notion", &["zip"]).blocking_pick_files()
    })
    .await
    .map_err(|_| Error::Other("The file dialog didn't open.".into()))?;
    let Some(picked) = picked else {
        return Ok(false);
    };
    let chosen = picked.into_iter().map(place).collect::<Result<Vec<_>>>()?;
    run::start_read(&app, chosen)?;
    Ok(true)
}

/// Bring what is ticked. It goes on by itself; the status says how far it is.
#[tauri::command]
pub async fn bring_from_notion(
    window: tauri::Window,
    app: AppHandle,
    export: String,
    pages: Vec<usize>,
) -> Result<()> {
    require_people_main_window(&window)?;
    spawn_blocking_result("Notion", move || run::start_bring(&app, &export, pages)).await
}

#[tauri::command]
pub fn stop_notion(window: tauri::Window, state: tauri::State<'_, AppState>) -> Result<()> {
    require_people_main_window(&window)?;
    state.notion.stop();
    Ok(())
}

/// The window was closed.
#[tauri::command]
pub fn discard_notion_export(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> Result<()> {
    require_people_main_window(&window)?;
    state.notion.let_go();
    Ok(())
}

/// Choose where files go that aren't pictures. False when the picker was closed without a choice.
#[tauri::command]
pub async fn choose_notion_folder(window: tauri::Window, app: AppHandle) -> Result<bool> {
    use tauri_plugin_dialog::DialogExt;
    require_people_main_window(&window)?;
    let app2 = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .set_title(crate::app_language::say("Choose a folder for the files"))
            .blocking_pick_folder()
    })
    .await
    .map_err(|_| Error::Other("The file dialog didn't open.".into()))?;
    let Some(picked) = picked else {
        return Ok(false);
    };
    let at = place(picked)?;
    spawn_blocking_result("Notion", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        run::choose_folder(&conn, &at)
    })
    .await?;
    Ok(true)
}

/// The document a link in another document leads to (`./doc-….md`), by the name in the link. None: it isn't
/// there, or not any more.
#[tauri::command]
pub async fn document_by_link(app: AppHandle, name: String) -> Result<Option<i64>> {
    let Ok(name) = uuid::Uuid::parse_str(&name) else {
        return Ok(None);
    };
    spawn_blocking_result("link", move || {
        run::document(&*app.state::<AppState>().conn()?, &name)
    })
    .await
}
