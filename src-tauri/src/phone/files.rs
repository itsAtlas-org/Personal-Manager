// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Files that come in and go out on a phone. Android hands no paths about: a file goes to the downloads
//! through a copy of PM's own, and one the person picks arrives as a copy, which is taken away again.

use std::path::{Path, PathBuf};

use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::mail::files;
use crate::mail::shape::MailFile;
use crate::mail::store::AtServer;

/// Put a mail's file into the phone's downloads. Answers with its address there, which is what the page
/// hands back to open it (`show` in `PhonePlugin.kt`).
pub async fn save(
    app: &AppHandle,
    at: &AtServer,
    known: &[MailFile],
    file: usize,
    name: String,
) -> Result<String> {
    let bytes = files::fetch(app, at, known, &[file])
        .await?
        .pop()
        .unwrap_or_default();
    let app = app.clone();
    spawn_blocking_result("mail file", move || {
        let full =
            |_| Error::Other("PM couldn't write the file. Check that the phone has room.".into());
        let into = app
            .path()
            .app_cache_dir()
            .map_err(|e| Error::Other(e.to_string()))?
            .join("saving");
        std::fs::create_dir_all(&into).map_err(full)?;
        let copy = into.join(uuid::Uuid::new_v4().to_string());
        let kept = std::fs::write(&copy, &bytes)
            .map_err(full)
            .and_then(|()| super::ask::tell(&app, "keep", json!({ "path": copy, "name": name })));
        let _ = std::fs::remove_file(&copy);
        Ok(kept?["at"].as_str().unwrap_or_default().to_owned())
    })
    .await
}

/// Let the person pick files. `None` when they changed their mind.
pub async fn ask_for_files(app: &AppHandle) -> Result<Option<Vec<PathBuf>>> {
    let app = app.clone();
    spawn_blocking_result("pick files", move || {
        let picked = super::ask::tell(&app, "pick", json!({}))?;
        let paths: Vec<PathBuf> = serde_json::from_value(picked["paths"].clone())
            .map_err(|e| Error::Other(e.to_string()))?;
        Ok(Some(paths).filter(|p| !p.is_empty()))
    })
    .await
}

/// Take the copies away, each with the folder it came in.
pub fn done_with(paths: &[PathBuf]) {
    for folder in paths.iter().filter_map(|p| p.parent()).map(Path::to_owned) {
        let _ = std::fs::remove_dir_all(folder);
    }
}
