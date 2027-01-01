// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `tray.rs` on a phone: there is no tray and no floating briefing. The settings that belong to them stay
//! as they are in the store, for the computer that shares it, and do nothing here.

use tauri::{AppHandle, Manager, WindowEvent};

use crate::error::Result;

pub const BRIEFING_LABEL: &str = "briefing";
pub const TRAY_ENABLED_KEY: &str = "tray_icon_enabled";

pub fn tray_enabled(_app: &AppHandle) -> bool {
    false
}

pub(crate) fn on_store_opened(_app: &AppHandle) {}

pub fn build_briefing_window(_app: &AppHandle) -> Result<()> {
    Ok(())
}

pub fn set_briefing_window_visible(_app: &AppHandle, _visible: bool) -> Result<()> {
    Ok(())
}

pub fn close_briefing_window(_app: &AppHandle) -> Result<()> {
    Ok(())
}

pub fn destroy_briefing_window(_app: &AppHandle) -> Result<()> {
    Ok(())
}

pub fn set_tray_enabled(_app: &AppHandle, _enabled: bool) -> Result<()> {
    Ok(())
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_focus();
    }
}

pub fn init(_app: &AppHandle) {}

pub fn say_again(_app: &AppHandle) {}

/// Android decides when PM's window goes.
pub fn on_window_event(_window: &tauri::Window, _event: &WindowEvent) {}

pub fn say_recording(_app: &AppHandle, _on: bool) {}

pub fn recording() -> bool {
    false
}

pub fn offer_lock(_app: &AppHandle, _on: bool) {}
