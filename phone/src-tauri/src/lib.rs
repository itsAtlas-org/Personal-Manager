// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM on Android, the one-week trial. The page (ui/) asks the phone for things through one command,
//! [`phone`]; `PhonePlugin.kt` answers. The open mail connection runs without a page at all: Android's
//! standing service calls into `android.rs` on a thread of its own.

pub mod watch;

#[cfg(target_os = "android")]
use tauri::Manager;

#[cfg(target_os = "android")]
mod android;

/// What the page may ask of the phone. Each is a method of `PhonePlugin.kt`.
const ASKS: [&str; 9] = [
    "status",
    "watch",
    "forget",
    "unlimited",
    "log",
    "clear",
    "share",
    "speak",
    "quiet",
];

#[tauri::command]
async fn phone(
    webview: tauri::Webview,
    ask: String,
    args: Option<serde_json::Value>,
    channel: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<serde_json::Value, String> {
    if !ASKS.contains(&ask.as_str()) {
        return Err("PM's trial doesn't know that.".into());
    }
    #[cfg(target_os = "android")]
    {
        let mut args = args.unwrap_or_else(|| serde_json::json!({}));
        if let Some(channel) = channel {
            let channel: tauri::ipc::Channel<serde_json::Value> =
                channel.channel_on(webview.clone());
            args["channel"] = serde_json::to_value(channel).map_err(|e| e.to_string())?;
        }
        android::ask(webview.app_handle(), ask, args)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (webview, args, channel);
        Err("This only works on a phone.".into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default().invoke_handler(tauri::generate_handler![phone]);
    #[cfg(target_os = "android")]
    let app = app.plugin(android::plugin());
    app.run(tauri::generate_context!())
        .expect("the trial app couldn't start");
}
