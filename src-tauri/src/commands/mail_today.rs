// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mail under today's plan (#1709), wherever today's briefing shows: in the main window, and in the small one
//! that stays on top. Which mails it names is for `assistant/mail_today.rs` to say, with no model. The small
//! window gets these few lines and can say "Not waiting", and nothing else of the mail (INVARIANTS.md I-47).

use chrono::Utc;
use tauri::{AppHandle, Manager};

use crate::assistant::mail_today;
use crate::error::{Error, Result};
use crate::mail::store::{self, Today};
use crate::AppState;

use super::shared::main_window_ok;
use super::vaults::owns_vault;

/// The guard both commands open with.
fn require_todays_window(window: &tauri::Window, app: &AppHandle) -> Result<()> {
    let label = window.label();
    if !main_window_ok(label) && label != crate::tray::BRIEFING_LABEL {
        return Err(Error::Other(
            "Today's mail can't be read from this window.".into(),
        ));
    }
    if !owns_vault(app) {
        return Err(Error::Other(
            "Mail in a shared vault is only for the vault's owner.".into(),
        ));
    }
    Ok(())
}

/// How much is new, how much waits, and the two or three that have waited longest for the person. Nothing
/// where they switched it off, or let the assistant read no account. No model, no network.
#[tauri::command(async)]
pub fn mail_today(window: tauri::Window, app: AppHandle) -> Result<Option<Today>> {
    require_todays_window(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    mail_today::today(&conn, Utc::now())
}

/// The × beside one of them: nobody waits in its conversation, until a newer mail comes. `waiting` takes that
/// back. The mailbox isn't told.
#[tauri::command(async)]
pub fn settle_mail_today(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    waiting: bool,
) -> Result<()> {
    require_todays_window(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::settle(&conn, id, waiting)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn both_open_with_the_guard() {
        let source = include_str!("mail_today.rs");
        let shipped = source.split("#[cfg(test)]").next().unwrap();
        let commands: Vec<&str> = shipped.split("#[tauri::command").skip(1).collect();
        assert_eq!(commands.len(), 2);
        for command in commands {
            let body = command.split_once("{\n").unwrap().1;
            assert!(body
                .trim_start()
                .starts_with("require_todays_window(&window, &app)?;"));
        }
    }
}
