// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Settings > Search's choices for what PM reads in files and keeps of the connected ones
//! (`kept_text::Choices`), with how well each is estimated to find things.

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::connector_sync::StartedBy;
use crate::error::Result;
use crate::kept_text::{self, Choices};
use crate::readers::Describing;
use crate::{connector_schedule, file_reading, AppState};

#[derive(Serialize)]
pub struct FileChoices {
    pub choices: Choices,
    pub unset: Choices,
    /// `[scans][sheet_rows][keep]`, in this order: `nothing`, `words`, `text`.
    pub found: [[[u8; 3]; 2]; 2],
    /// Scans and photos are read by the photo text recognition, which is downloaded by itself.
    pub can_read_scans: bool,
    /// The model that says what a photo shows is here.
    pub can_describe: bool,
    pub connected_files: i64,
    pub reading_again: file_reading::Progress,
}

#[tauri::command]
pub fn file_choices(state: State<'_, AppState>) -> Result<FileChoices> {
    let can_read_scans = state.sidecar.optional_ocr_ready();
    let can_describe = state.sidecar.describer_ready();
    let reading_again = file_reading::progress(&state);
    let conn = state.conn()?;
    Ok(FileChoices {
        choices: Choices::read(&conn)?,
        unset: Choices::default(),
        found: kept_text::estimates(),
        can_read_scans,
        can_describe,
        connected_files: conn.query_row(
            "SELECT count(*) FROM documents WHERE source_type = 'index_only'",
            [],
            |r| r.get(0),
        )?,
        reading_again,
    })
}

/// Store the choices. What is no longer to be kept goes at once; what has to be read again for them is
/// read in the background, and where scans or photos were switched on, or the older photos are to be
/// described, PM looks for them too.
#[tauri::command]
pub async fn set_file_choices(app: AppHandle, choices: Choices) -> Result<()> {
    let app2 = app.clone();
    let looks_for_pictures =
        crate::blocking::spawn_blocking_result("file choices", move || -> Result<bool> {
            let state = app2.state::<AppState>();
            let conn = state.conn()?;
            let before = Choices::read(&conn)?;
            choices.write(&conn)?;
            let older = |c: &Choices| c.describe == Describing::All;
            Ok((choices.scans && !before.scans)
                || (choices.photos && !before.photos)
                || (older(&choices) && !older(&before)))
        })
        .await?;
    file_reading::try_all_again(&app.state::<AppState>());
    tauri::async_runtime::spawn(async move {
        if looks_for_pictures {
            connector_schedule::read_files(app, true, StartedBy::Person).await;
        } else {
            file_reading::read_again(&app, StartedBy::Person).await;
        }
    });
    Ok(())
}
