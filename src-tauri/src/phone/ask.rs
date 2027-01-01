// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the page asks of Android itself (speaking, notifications, the fingerprint, opening a map) through
//! one command, [`phone`]. `PhonePlugin.kt` in `phone/` answers.

use serde_json::Value;
use tauri::ipc::{Channel, JavaScriptChannelId};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, Wry};

use std::sync::OnceLock;

use super::voice;
use crate::error::{Error, Result};
use crate::AppState;

struct Phone(PluginHandle<Wry>);

static APP: OnceLock<AppHandle> = OnceLock::new();

/// The app, once it has started.
pub(super) fn app() -> Option<&'static AppHandle> {
    APP.get()
}

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("phone")
        .setup(|app, api| {
            let _ = APP.set(app.clone());
            app.manage(Phone(
                api.register_android_plugin("org.itsatlas.pm", "PhonePlugin")?,
            ));
            Ok(())
        })
        .build()
}

/// What the page may ask for. Each is a method of `PhonePlugin.kt`, which has a few more for the
/// engine alone: `copying`, `health`, `sure`, and `keep`, `pick` and `front`, which name files: a path never comes
/// from the page.
const ASKS: [&str; 27] = [
    "bars",
    "buzz",
    "code",
    "enrol",
    "example",
    "forgot",
    "healthask",
    "hear",
    "home",
    "hush",
    "link",
    "notify",
    "open",
    "pin",
    "prove",
    "quiet",
    "read",
    "remind",
    "settings",
    "share",
    "show",
    "speak",
    "status",
    "tryout",
    "unlimited",
    "watch",
    "why",
];

#[tauri::command]
pub async fn phone(
    webview: tauri::Webview,
    ask: String,
    args: Option<Value>,
    channel: Option<JavaScriptChannelId>,
) -> Result<Value> {
    if !ASKS.contains(&ask.as_str()) {
        return Err(Error::Other("PM's phone side doesn't know that.".into()));
    }
    let mut args = args.unwrap_or_else(|| serde_json::json!({}));
    if let Some(channel) = channel {
        let channel: Channel<Value> = channel.channel_on(webview.clone());
        args["channel"] = serde_json::to_value(channel).map_err(|e| Error::Other(e.to_string()))?;
    }
    let app = webview.app_handle().clone();
    // Android answers on its own time, a person's included: not on an async worker.
    tauri::async_runtime::spawn_blocking(move || match ask.as_str() {
        "speak" | "read" => listen(&app, &ask, args),
        _ => tell(&app, &ask, args),
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

/// Have Android open the microphone. When PM is to tell whose voice it is, the recording gets a number (`voice.rs`),
/// which Android's side says with each piece of the sound, and the page with the words.
fn listen(app: &AppHandle, ask: &str, mut args: Value) -> Result<Value> {
    let shut = args["shut"].take() == true;
    let take = if ask == "read" {
        Some(voice::for_a_sentence(app)?)
    } else {
        voice::for_words(app, shut)?
    };
    args["take"] = serde_json::json!(take);
    let began = tell(app, ask, args);
    if let (Err(_), Some(take)) = (&began, take) {
        voice::ends(take, false);
    }
    began.map(|_| serde_json::json!({ "take": take }))
}

/// "Is it you?", asked by Android when PM has a lock on this phone: its own code, or the switch on the page.
pub async fn is_it_you(app: &AppHandle) -> Result<()> {
    let app = app.clone();
    crate::blocking::spawn_blocking_result("phone", move || {
        let page = crate::db::get_setting(&*app.state::<AppState>().conn()?, "phone.ui")?;
        let page: Option<Value> = page.and_then(|row| serde_json::from_str(&row).ok());
        let lock = page.and_then(|page| page["on"]["lock"].as_f64());
        let lock = lock.is_some_and(|on| on != 0.0);
        tell(&app, "sure", serde_json::json!({ "lock": lock })).map(drop)
    })
    .await
}

/// Ask Android from Rust.
pub fn tell(app: &AppHandle, ask: &str, args: Value) -> Result<Value> {
    app.state::<Phone>()
        .0
        .run_mobile_plugin(ask, args)
        .map_err(|e| Error::Other(e.to_string()))
}

/// The same from where there is no app at hand.
pub fn anywhere(ask: &str, args: Value) -> Result<Value> {
    let app = app().ok_or_else(|| Error::Other("PM hasn't started yet.".into()))?;
    tell(app, ask, args)
}
