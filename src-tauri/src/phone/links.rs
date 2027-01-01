// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a link (`linked/`) has to be told on a phone, where nobody else says it: that nobody looks at PM, and
//! that the phone has another network.

use tauri::{Manager, State};

use crate::AppState;

/// Nobody looks at PM (`on`), and the person didn't ask to stay connected. Its links end their connection, and
/// take it up again when somebody does.
#[tauri::command]
pub fn phone_rest(state: State<'_, AppState>, on: bool) {
    state.links.rest(on);
}

/// Have the assistant ask the model on the linked computer (`linked/borrow.rs`), or no longer.
#[tauri::command(async)]
pub fn phone_borrow_model(app: tauri::AppHandle, on: bool) -> crate::error::Result<()> {
    crate::linked::borrow::set(&app, on)
}

/// Another network, or another address in it. Android doesn't let Rust see that: `Nets.kt` says it. Without
/// this a link waits half a minute for answers that can't come any more.
pub fn new_network() {
    if let Some(state) = super::ask::app().and_then(|app| app.try_state::<AppState>()) {
        state.links.new_network();
    }
}
