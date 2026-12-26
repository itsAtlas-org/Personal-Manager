// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The "Map data" window (#1269): whether PM streams the map, and what is kept of it on this computer.
//! Only PM's own window turns streaming on; a mod can ask for the window and no more. Clear takes every
//! vault's squares on this computer, since the size beside it counts them all.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::map_data::{cache, Map};
use crate::mods::api::events;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapDataInfo {
    streaming: bool,
    /// What the kept squares take up on this computer.
    kept_bytes: u64,
    /// The most they may take up, and for how long one is kept.
    kept_cap_bytes: u64,
    kept_days: i64,
    credit: String,
}

fn info(map: &Map) -> MapDataInfo {
    MapDataInfo {
        streaming: map.streaming(),
        kept_bytes: map.kept_bytes(),
        kept_cap_bytes: cache::CAP,
        kept_days: cache::KEEP_DAYS,
        credit: map.credit(),
    }
}

/// `work` on the map, off the async runtime: it reads and writes files.
async fn on_map<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&AppHandle, &Map) -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || work(&app, &app.state::<Map>()))
        .await
        .map_err(|_| Error::Other("PM couldn't look at the map's data.".into()))?
}

#[tauri::command]
pub async fn get_map_data(app: AppHandle) -> Result<MapDataInfo> {
    on_map(app, |_, map| Ok(info(map))).await
}

/// Turn streaming on or off, and tell the frames that draw the map. Off is off at once, also when that
/// couldn't be saved.
#[tauri::command]
pub async fn set_map_streaming(app: AppHandle, on: bool) -> Result<MapDataInfo> {
    on_map(app, move |app, map| {
        let saved = map.set_streaming(on);
        events::map_changed(app);
        saved.map_err(|_| {
            Error::Other(if on {
                "PM couldn't save that, so streaming stays off. Check that the disk isn't full and try again.".into()
            } else {
                "Streaming is off, but PM couldn't save that, so it will be on again the next time PM starts. Check that the disk isn't full and try again.".into()
            })
        })?;
        Ok(info(map))
    })
    .await
}

/// Delete the squares PM kept.
#[tauri::command]
pub async fn clear_map_data(app: AppHandle) -> Result<MapDataInfo> {
    on_map(app, |_, map| {
        map.clear().map_err(|_| {
            Error::Other("PM couldn't delete all of it. Try again in a moment.".into())
        })?;
        Ok(info(map))
    })
    .await
}
