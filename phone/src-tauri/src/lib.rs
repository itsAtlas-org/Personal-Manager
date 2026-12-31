// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM on Android. The engine is PM's own (`src-tauri/`, the crate `pm`), the page is `ui/`, and Android's
//! side is `gen/android`. This crate only puts the three together.

#[cfg(target_os = "android")]
mod android;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    pm_lib::run_with(tauri::generate_context!());
}
