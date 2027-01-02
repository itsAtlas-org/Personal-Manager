// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bringing in who somebody is connected with on LinkedIn or Instagram (`crate::network_export`): choose the
//! file, see who is in it, tick who PM may keep.
//!
//! Choosing it writes nothing, and nobody is added who wasn't ticked. What the export holds stays in memory
//! while the window is open.

use std::sync::Arc;
use std::time::Instant;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use super::shared::require_people_main_window;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::network_export::{self, Export, Follows, Network};
use crate::people::from_network::{self, Known, Pick};
use crate::people::import::{ImportOptions, ImportResult};
use crate::{people, AppState};

#[derive(Clone, Serialize)]
pub struct NetworkPerson {
    /// Their name, or the username where the export has none.
    pub name: String,
    pub username: String,
    /// Their job and company, for telling two of one name apart.
    pub about: String,
    pub follows: Option<Follows>,
    pub known: Known,
}

/// What the window shows. The rows keep the export's order: the page names one by its place.
#[derive(Clone, Serialize)]
pub struct NetworkPreview {
    pub preview_id: String,
    pub people: Vec<NetworkPerson>,
    /// Lines without a name or a link.
    pub unread: usize,
    /// The person's own jobs and schools are in the file too, and stay out.
    pub own: bool,
}

fn preview(conn: &Connection, export: &Export) -> Result<NetworkPreview> {
    let known = from_network::look_at(conn, export)?;
    Ok(NetworkPreview {
        preview_id: String::new(),
        people: export
            .profiles
            .iter()
            .zip(known)
            .map(|(p, known)| NetworkPerson {
                name: p.name(),
                username: p.username.clone(),
                about: [p.title.as_str(), p.company.as_str()]
                    .into_iter()
                    .filter(|part| !part.is_empty())
                    .collect::<Vec<_>>()
                    .join(", "),
                follows: p.follows,
                known,
            })
            .collect(),
        unread: export.unread,
        own: export.own,
    })
}

/// Choose the export's files and read what is in them, writing nothing. PM opens the picker, so no path passes
/// through the page. `None` when it was closed without a choice.
#[tauri::command]
pub async fn pick_network_export(
    window: tauri::Window,
    app: AppHandle,
    network: Network,
) -> Result<Option<NetworkPreview>> {
    use tauri_plugin_dialog::DialogExt;
    require_people_main_window(&window)?;
    let app2 = app.clone();
    // Not `spawn_blocking_result`: the picker answers an `Option`, as the vCard one does.
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let (title, name, endings): (_, _, &[&str]) = match network {
            Network::Linkedin => (
                crate::app_language::say("Choose the file from LinkedIn"),
                "LinkedIn",
                &["zip", "csv"],
            ),
            Network::Instagram => (
                crate::app_language::say("Choose the files from Instagram"),
                "Instagram",
                &["zip", "json", "html"],
            ),
        };
        app2.dialog()
            .file()
            .set_title(title)
            .add_filter(name, endings)
            .blocking_pick_files()
    })
    .await
    .map_err(|_| Error::Other("The file dialog didn't open.".into()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let paths = picked
        .into_iter()
        .map(|p| {
            p.into_path()
                .map_err(|_| Error::Other("PM couldn't read the chosen file's place.".into()))
        })
        .collect::<Result<Vec<_>>>()?;
    spawn_blocking_result("Network export", move || {
        let export = Arc::new(network_export::read(network, &paths)?);
        let state = app.state::<AppState>();
        // The epoch is read under the guard, so a store that changes afterwards makes the export stale.
        let conn = state.conn()?;
        let mut shown = preview(&conn, &export)?;
        shown.preview_id = state
            .network_export
            .lock()
            .map_err(|_| Error::Other("PM couldn't hold that file.".into()))?
            .put(state.store_epoch(), export, Instant::now());
        Ok(Some(shown))
    })
    .await
}

/// Bring in the ticked ones, as one step: new people, or the link put with a contact.
#[tauri::command]
pub async fn add_network_people(
    window: tauri::Window,
    app: AppHandle,
    preview_id: String,
    picks: Vec<Pick>,
    options: ImportOptions,
) -> Result<ImportResult> {
    require_people_main_window(&window)?;
    let app2 = app.clone();
    let done = spawn_blocking_result("Network people", move || {
        let state = app2.state::<AppState>();
        // The contacts sync leaves the store to an import while it is written.
        let _importing = state.contacts_sync.importing();
        let conn = state.conn()?;
        let export = state
            .network_export
            .lock()
            .map_err(|_| Error::Other(crate::held_export::STALE.into()))?
            .get(&preview_id, state.store_epoch(), Instant::now())?;
        let mut done = from_network::add_from(&conn, &export, &picks, &options)?;
        // A courtesy, as after a vCard import: failing to count it is no failure of the import.
        if let Ok(input) = people::dupes::load(&conn) {
            let (paired, _) = people::import::paired_split(&input);
            done.review = people::import::review_in(&paired, &done.touched);
        }
        Ok(done)
    })
    .await?;
    people::announce_changed(&app);
    Ok(done)
}

/// Forget the export: its window is closed. Nothing is written.
#[tauri::command]
pub fn discard_network_export(
    window: tauri::Window,
    state: State<'_, AppState>,
    preview_id: String,
) -> Result<()> {
    require_people_main_window(&window)?;
    if let Ok(mut held) = state.network_export.lock() {
        held.finish(&preview_id);
    }
    Ok(())
}
