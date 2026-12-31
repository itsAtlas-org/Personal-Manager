// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The key on Windows and macOS, registered by PM itself through `global-hotkey` (the crate behind Tauri's
//! own plugin, used directly: the plugin would add commands for the page to register keys with, and holds
//! an older version that can't tell on a Mac that another app has the key).
//!
//! The manager lives on the main thread, which both systems ask for, and everything here goes there.

use std::cell::RefCell;

use global_hotkey::hotkey::HotKey;
use global_hotkey::{Error as KeyError, GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use tauri::AppHandle;

use super::Target;
use crate::error::{Error, Result};

thread_local! {
    static KEYS: RefCell<Option<Keys>> = const { RefCell::new(None) };
}

struct Keys {
    manager: GlobalHotKeyManager,
    held: Option<HotKey>,
}

/// Hold `accelerator` (checked by [`super::accelerator::check`]) and let go of the one before, or of any
/// with `None`. The new one is taken first, so one that can't be had leaves the old one working.
pub async fn register(app: &AppHandle, accelerator: Option<String>) -> Result<()> {
    let (tell, told) = tokio::sync::oneshot::channel();
    let of = app.clone();
    app.run_on_main_thread(move || {
        let _ = tell.send(register_here(&of, accelerator.as_deref()));
    })
    .map_err(|e| Error::Other(e.to_string()))?;
    told.await
        .map_err(|_| Error::Other("PM is closing.".into()))?
        .map_err(Error::Other)
}

fn register_here(app: &AppHandle, accelerator: Option<&str>) -> std::result::Result<(), String> {
    let failed = |e: KeyError| {
        eprintln!("open from anywhere: {e}");
        match e {
            KeyError::AlreadyRegistered(_) => {
                "Another app, or the system, already uses that shortcut. Try another one."
                    .to_string()
            }
            _ => "The system didn't let PM have that shortcut. Try another one.".to_string(),
        }
    };
    KEYS.with_borrow_mut(|keys| {
        let wanted: Option<HotKey> = accelerator
            .map(|a| a.parse())
            .transpose()
            .map_err(|_| "PM can't use that shortcut. Try another one.".to_string())?;
        if keys.is_none() {
            if wanted.is_none() {
                return Ok(());
            }
            let app = app.clone();
            GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
                if event.state == HotKeyState::Pressed {
                    let target = Target::from_word(&super::saved(&app).target);
                    super::request(&app, target.unwrap_or(Target::Last));
                }
            }));
            *keys = Some(Keys {
                manager: GlobalHotKeyManager::new().map_err(failed)?,
                held: None,
            });
        }
        let Some(keys) = keys.as_mut() else {
            return Ok(());
        };
        if keys.held == wanted {
            return Ok(());
        }
        if let Some(wanted) = wanted {
            keys.manager.register(wanted).map_err(failed)?;
        }
        if let Some(old) = std::mem::replace(&mut keys.held, wanted) {
            let _ = keys.manager.unregister(old);
        }
        Ok(())
    })
}
