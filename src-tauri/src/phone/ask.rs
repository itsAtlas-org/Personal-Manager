// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the page asks of Android itself (speaking, notifications, the fingerprint, opening a map) through
//! one command, [`phone`]. `PhonePlugin.kt` in `phone/` answers.

use serde_json::Value;
use tauri::ipc::{Channel, JavaScriptChannelId};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, Wry};

use std::sync::OnceLock;

use crate::error::{Error, Result};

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
/// engine alone: `copying`, `health`, and `keep`, `pick` and `front`, which name files: a path never comes from the page.
const ASKS: [&str; 28] = [
    "bars",
    "buzz",
    "chat",
    "chats",
    "chatsask",
    "code",
    "enrol",
    "example",
    "forgot",
    "healthask",
    "hear",
    "home",
    "link",
    "notify",
    "open",
    "pin",
    "prove",
    "quiet",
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
    tauri::async_runtime::spawn_blocking(move || tell(&app, &ask, args))
        .await
        .map_err(|e| Error::Other(e.to_string()))?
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
