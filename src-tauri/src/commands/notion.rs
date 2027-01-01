// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Notion connection in Settings, Connectors. Only the main window may use it, and the key goes one way:
//! it comes in once, when it is typed, and nothing here gives it back.

use tauri::{AppHandle, Manager};

use super::shared::require_people_main_window;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::notion::{record, run};
use crate::AppState;

#[tauri::command]
pub async fn notion_status(window: tauri::Window, app: AppHandle) -> Result<run::Status> {
    require_people_main_window(&window)?;
    spawn_blocking_result("Notion", move || run::status(&app)).await
}

/// Check the key with Notion, and keep it in this computer's keychain if Notion knows it.
#[tauri::command]
pub async fn connect_notion(window: tauri::Window, app: AppHandle, key: String) -> Result<()> {
    require_people_main_window(&window)?;
    let key = zeroize::Zeroizing::new(key);
    spawn_blocking_result("Notion", move || run::connect(&app, &key)).await
}

#[tauri::command]
pub async fn disconnect_notion(window: tauri::Window, app: AppHandle) -> Result<()> {
    require_people_main_window(&window)?;
    spawn_blocking_result("Notion", move || run::disconnect(&app)).await
}

#[tauri::command]
pub async fn look_at_notion(window: tauri::Window, app: AppHandle) -> Result<()> {
    require_people_main_window(&window)?;
    spawn_blocking_result("Notion", move || run::start_look(&app)).await
}

#[tauri::command]
pub async fn notion_pages(window: tauri::Window, app: AppHandle) -> Result<Vec<run::RootRow>> {
    require_people_main_window(&window)?;
    spawn_blocking_result("Notion", move || run::rows(&app.state::<AppState>())).await
}

/// Bring what is ticked. It goes on by itself; the status says how far it is.
#[tauri::command]
pub async fn bring_from_notion(
    window: tauri::Window,
    app: AppHandle,
    roots: Vec<String>,
    again: bool,
) -> Result<()> {
    require_people_main_window(&window)?;
    spawn_blocking_result("Notion", move || run::start_bring(&app, &roots, again)).await
}

#[tauri::command]
pub fn stop_notion(window: tauri::Window, state: tauri::State<'_, AppState>) -> Result<()> {
    require_people_main_window(&window)?;
    state.notion.stop();
    Ok(())
}

/// Choose where files go that aren't pictures. PM opens the picker, so no path comes from the page. False when
/// it was closed without a choice.
#[tauri::command]
pub async fn choose_notion_folder(window: tauri::Window, app: AppHandle) -> Result<bool> {
    use tauri_plugin_dialog::DialogExt;
    require_people_main_window(&window)?;
    let app2 = app.clone();
    // Not `spawn_blocking_result`: the picker answers an `Option`, as Snapchat's does.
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
    let at = picked
        .into_path()
        .map_err(|_| Error::Other("PM couldn't read the chosen folder's place.".into()))?;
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
        record::document_behind(&*app.state::<AppState>().conn()?, &name)
    })
    .await
}
