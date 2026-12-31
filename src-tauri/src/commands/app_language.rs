// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The language PM is shown in (`crate::app_language`).

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::app_language::{self, AppLanguage};
use crate::error::Result;
use crate::paths;

#[derive(Serialize)]
pub struct LanguageAtStart {
    language: AppLanguage,
    /// Whether the other languages can be chosen.
    testing: bool,
}

/// The language a window starts in, asked before anything in it is drawn.
#[tauri::command]
pub fn app_language() -> LanguageAtStart {
    LanguageAtStart {
        language: app_language::current(),
        testing: app_language::testing(),
    }
}

/// Every window loads its page again, this one included, so the page asks first about text that isn't saved.
#[tauri::command]
pub fn set_app_language(app: AppHandle, language: AppLanguage) -> Result<()> {
    app_language::choose(&paths::data_dir(&app)?, language)?;
    changed(&app);
    Ok(())
}

/// The switch "Test more languages". Off, PM is in English again, and every window loads its page again if it
/// was not.
#[tauri::command]
pub fn set_language_testing(app: AppHandle, on: bool) -> Result<()> {
    if app_language::set_testing(&paths::data_dir(&app)?, on)? {
        changed(&app);
    }
    Ok(())
}

fn changed(app: &AppHandle) {
    crate::tray::say_again(app);
    let _ = app.emit(app_language::CHANGED, ());
}
