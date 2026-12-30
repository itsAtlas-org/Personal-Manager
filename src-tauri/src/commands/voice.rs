// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Settings → Voice (#1268): what of the speech engine is on this computer, its download, and "Try it on
//! this computer". A command that begins something returns at once with how things stand, and the page
//! asks [`voice_status`] again until it has ended. Nothing here opens the microphone.

use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::speech::{Speech, Status, Trouble};

/// Do `what` off the async runtime, and say how things stand after it.
async fn then_status(
    app: AppHandle,
    what: impl FnOnce(&Speech) -> std::result::Result<(), Trouble> + Send + 'static,
) -> Result<Status> {
    tauri::async_runtime::spawn_blocking(move || {
        let speech = app.state::<Speech>();
        what(&speech).map_err(|trouble| Error::Other(trouble.to_string()))?;
        Ok(speech.status())
    })
    .await
    .map_err(|e| Error::Other(format!("speech task panicked: {e}")))?
}

#[tauri::command]
pub async fn voice_status(app: AppHandle) -> Result<Status> {
    then_status(app, |_| Ok(())).await
}

/// Download the speech engine and `model`, or what of them is missing.
#[tauri::command]
pub async fn install_voice(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.install(&model)).await
}

/// Delete `model` from this computer, and the engine with the last one.
#[tauri::command]
pub async fn remove_voice(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.remove(&model)).await
}

#[tauri::command]
pub async fn try_voice(app: AppHandle) -> Result<Status> {
    then_status(app, Speech::try_it).await
}

/// Stop the download or the try.
#[tauri::command]
pub async fn stop_voice(app: AppHandle) -> Result<Status> {
    then_status(app, |speech| {
        speech.stop();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn set_voice_model(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.choose_model(&model)).await
}

#[tauri::command]
pub async fn set_voice_language(app: AppHandle, language: String) -> Result<Status> {
    then_status(app, move |speech| speech.choose_language(&language)).await
}
