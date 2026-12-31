// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The first copy of a mailbox goes on when PM is left. Android stops an app that nobody looks at within
//! minutes, unless it says what it does in a notification: `CopyService.kt` shows how far the copy is.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::json;
use tauri::AppHandle;

/// So few are copied before anybody could leave PM.
const WORTH_SAYING: usize = 150;
const EVERY: Duration = Duration::from_secs(5);

static TELLS: AtomicBool = AtomicBool::new(false);

/// A mailbox got further: `far` says how many mails are here, of how many. Tells Android every few seconds
/// from here on, until there is nothing to say.
pub fn goes_on(app: &AppHandle, far: fn(&AppHandle) -> Option<(usize, usize)>) {
    if far(app).is_none_or(|(have, of)| of - have < WORTH_SAYING)
        || TELLS.swap(true, Ordering::SeqCst)
    {
        return;
    }
    let app = app.clone();
    // Android answers on its own time: a thread, not an async worker.
    std::thread::spawn(move || {
        while let Some((have, of)) = far(&app) {
            // Without the notification the copy goes on for as long as PM is open.
            let _ = super::ask::tell(&app, "copying", json!({ "have": have, "of": of }));
            std::thread::sleep(EVERY);
        }
        let _ = super::ask::tell(&app, "copying", json!({}));
        TELLS.store(false, Ordering::SeqCst);
    });
}
