// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Settings → Voice (#1268): what of the speech engine is on this computer, its download, and "Try it on
//! this computer". A command that begins something returns at once with how things stand, and the page
//! asks [`voice_status`] again until it has ended. Then speaking into a text box: [`start_dictation`] is
//! the one command that opens the microphone, and only while the Voice mod runs.

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Window};

use crate::error::{Error, Result};
use crate::mods::voice;
use crate::speech::dictation::{Dictation, Event};
use crate::speech::microphone::Microphone;
use crate::speech::{Speech, Status, Trouble};
use crate::AppState;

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

/// The same, for what there is only a use for while the Voice mod runs.
async fn while_on(
    app: AppHandle,
    what: impl FnOnce(&Speech) -> std::result::Result<(), Trouble> + Send + 'static,
) -> Result<Status> {
    let asked = app.clone();
    crate::blocking::spawn_blocking_result("voice", move || {
        voice::require_on(&asked.state::<AppState>())
    })
    .await?;
    then_status(app, what).await
}

#[tauri::command]
pub async fn voice_status(app: AppHandle) -> Result<Status> {
    then_status(app, |_| Ok(())).await
}

/// Download the speech engine and `model`, or what of them is missing.
#[tauri::command]
pub async fn install_voice(app: AppHandle, model: String) -> Result<Status> {
    while_on(app, move |speech| speech.install(&model)).await
}

/// Delete `model` from this computer, and the engine with the last one.
#[tauri::command]
pub async fn remove_voice(app: AppHandle, model: String) -> Result<Status> {
    then_status(app, move |speech| speech.remove(&model)).await
}

#[tauri::command]
pub async fn try_voice(app: AppHandle) -> Result<Status> {
    while_on(app, Speech::try_it).await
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

/// Whether PM's text boxes have a microphone: the Voice mod runs.
#[tauri::command]
pub async fn voice_input_on(app: AppHandle) -> Result<bool> {
    crate::blocking::spawn_blocking_result("voice", move || {
        voice::is_on(&*app.state::<AppState>().conn()?)
    })
    .await
}

/// Open the microphone and send the words to the window that asked, until [`stop_dictation`] or
/// [`drop_dictation`] with the number this returns.
#[tauri::command]
pub async fn start_dictation(window: Window, on_event: Channel<Event>) -> Result<u64> {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    crate::blocking::spawn_blocking_result("voice", move || {
        voice::require_on(&app.state::<AppState>())?;
        let speech = app.state::<Speech>().inner().clone();
        speech
            .require_here()
            .map_err(|trouble| Error::Other(trouble.to_string()))?;
        let dictation = app.state::<Dictation>().inner().clone();
        Ok(dictation.begin(
            Microphone::open,
            move || speech.listen(),
            move |event| {
                if matches!(event, Event::Words { .. }) {
                    // Somebody who speaks is at work, as somebody who types is.
                    app.state::<AppState>().mark_user_activity();
                }
                app.get_webview_window(&label).is_some() && on_event.send(event).is_ok()
            },
        ))
    })
    .await
}

/// Close the microphone. The last words still come.
#[tauri::command]
pub fn stop_dictation(app: AppHandle, id: u64) {
    app.state::<Dictation>().stop(id);
}

/// Close the microphone and forget what hasn't come yet: the user went on by hand.
#[tauri::command]
pub fn drop_dictation(app: AppHandle, id: u64) {
    app.state::<Dictation>().drop_it(id);
}
