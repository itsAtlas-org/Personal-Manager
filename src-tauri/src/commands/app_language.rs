// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The language PM is shown in (`crate::app_language`).

use tauri::{AppHandle, Emitter};

use crate::app_language::{self, AppLanguage};
use crate::error::Result;
use crate::paths;

/// The language a window starts in, asked before anything in it is drawn. `system` is
/// `navigator.languages`, which a PM nobody has used yet goes by.
#[tauri::command]
pub fn app_language(app: AppHandle, system: Vec<String>) -> Result<AppLanguage> {
    let dir = paths::data_dir(&app)?;
    let before = app_language::current();
    let language = app_language::decide(&dir, &system);
    if language != before {
        crate::tray::say_again(&app);
    }
    Ok(language)
}

/// Every window loads its page again, this one included, so the page asks first about text that isn't saved.
#[tauri::command]
pub fn set_app_language(app: AppHandle, language: AppLanguage) -> Result<()> {
    app_language::choose(&paths::data_dir(&app)?, language)?;
    crate::tray::say_again(&app);
    let _ = app.emit(app_language::CHANGED, ());
    Ok(())
}
