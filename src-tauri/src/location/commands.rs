// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The travel check's location commands (spec 4.4): `get_travel_location`, `set_travel_location`
//! and `location_zone`. Wrapped only in `src/lib/ipc.ts`. None of them takes or returns a position.
//!
//! **Threading** (spec 4.3). The opt-in is read on a blocking thread under the store's guard, which
//! is dropped before anything else happens; the read itself runs on another blocking thread with no
//! guard held, so however long it takes (about 80 seconds at the very worst, see
//! `os_location::read`) it never holds the database. The single-flight lock
//! (`cadence::Runtime`) lets one read run at a time across every window; a second caller gets what
//! is remembered at once and never waits.

use chrono::Utc;
use tauri::{AppHandle, Manager, Webview};

use super::cadence::{self, LocationState, Reason};
use super::opt_in;
use crate::error::{Error, Result};
use crate::mods::tab::device;
use crate::AppState;

/// Whether the webview labelled `label` may make PM read the location, or switch the opt-in: the
/// main window's own webview only (spec 4.3), the label the Mods' main-window check uses too. The
/// pop-out Calendar, the briefing window and any window added later get what is remembered. The
/// calling webview's label, not its window's, so a child webview of the main window could never
/// pass as it. Pure, so it's tested without a window.
pub(crate) fn may_read_from(label: &str) -> bool {
    label == crate::mods::MAIN_LABEL
}

/// This device's raw id (`data_dir/mods-device-id`, minted on first use). Blocking: a small file.
pub(crate) fn this_device(app: &AppHandle) -> Result<String> {
    let dir = crate::paths::data_dir(app)?;
    device::device_id(&dir)
        .map_err(|e| Error::Other(format!("PM couldn't read this device's record: {e}")))
}

/// Whether this device has opted in, in the open vault. Blocking. The store's guard is taken once
/// and dropped before this returns. A device whose id can't be read is not opted in (logged): it
/// fails toward off.
fn opted_in(app: &AppHandle) -> Result<bool> {
    let device = match this_device(app) {
        Ok(device) => device,
        Err(e) => {
            eprintln!("location: {e}; reading as not opted in");
            return Ok(false);
        }
    };
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    opt_in::is_on(&conn, &device)
}

/// Whether this computer has opted in to the location check, in this vault.
#[tauri::command]
pub async fn get_travel_location(app: AppHandle) -> Result<bool> {
    crate::blocking::spawn_blocking_result("travel location", move || opted_in(&app)).await
}

/// Opt this computer in or out (Settings, main window only), and say what it is now, read back.
/// Either way the memory starts afresh, in `cadence::switch`'s order: switching off forgets every
/// remembered reading before the row is written, and both directions forget again once the write
/// has returned, whatever its outcome, so a read that slipped into the gap is disowned.
#[tauri::command]
pub async fn set_travel_location(app: AppHandle, webview: Webview, on: bool) -> Result<bool> {
    if !may_read_from(webview.label()) {
        return Err(Error::Other(
            "The location setting can only be changed from PM's main window.".into(),
        ));
    }
    let state = app.state::<AppState>();
    cadence::switch(&state.travel_location, on, || {
        let handle = app.clone();
        crate::blocking::spawn_blocking_result("travel location", move || {
            let device = this_device(&handle)?;
            let state = handle.state::<AppState>();
            let conn = state.conn()?;
            opt_in::switch(&conn, &device, on)
        })
    })
    .await
}

/// Where this computer is, as zone names: the remembered readings, after a read when one is due
/// (`cadence::call`, then `cadence::answer`). A device that hasn't opted in gets `not_opted_in` and
/// nothing else, no read is made for it, and anything remembered is forgotten. Only the main window
/// can cause a read. An `Err` is only ever the store being unavailable (the opt-in can't be read).
#[tauri::command]
pub async fn location_zone(
    app: AppHandle,
    webview: Webview,
    reason: Reason,
) -> Result<LocationState> {
    let state = app.state::<AppState>();
    let read_opt_in = || {
        let handle = app.clone();
        crate::blocking::spawn_blocking_result("travel location", move || opted_in(&handle))
    };
    let read = |generation: u64| {
        let handle = app.clone();
        async move {
            tauri::async_runtime::spawn_blocking(move || {
                let cancelled = || {
                    !handle
                        .state::<AppState>()
                        .travel_location
                        .is_current(generation)
                };
                super::read_reading(&cancelled)
            })
            .await
            .map_err(|e| e.to_string())
        }
    };
    let may_read = may_read_from(webview.label());
    cadence::call(
        &state.travel_location,
        read_opt_in,
        may_read,
        reason,
        Utc::now,
        read,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_main_window_may_read() {
        assert!(may_read_from("main"));
        assert!(!may_read_from(crate::popout::CALENDAR_LABEL));
        for other in ["briefing", "", "Main", "main2"] {
            assert!(!may_read_from(other), "{other}");
        }
    }
}
