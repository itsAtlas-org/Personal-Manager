// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tidying up a large inbox (#1497): thin commands over [`crate::mail::store`] and [`crate::mail::tidy`]. PM
//! shows piles and proposes folders; a pile moves only when the person says yes to it, in PM's main window,
//! and only the vault's owner can (INVARIANTS.md I-47).

use chrono::Utc;
use tauri::{AppHandle, Manager};

use crate::error::Result;
use crate::mail::store::{self, Glimpse, Look, Move, Yes};
use crate::mail::{self, tidy};
use crate::AppState;

use super::mail::require_own_mail;

/// The piles of an account's inbox, of the mail older than so many days. No network, and nothing moves.
#[tauri::command(async)]
pub fn mail_tidy_piles(
    window: tauri::Window,
    app: AppHandle,
    source_id: String,
    days: i64,
) -> Result<Look> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::look(&conn, &source_id, days, Utc::now())
}

/// The mails of an open pile, a hundred at a time.
#[tauri::command(async)]
pub fn mail_tidy_mails(
    window: tauri::Window,
    app: AppHandle,
    ids: Vec<i64>,
) -> Result<Vec<Glimpse>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::glimpses(&conn, &ids)
}

/// Leave a pile alone, or show it again.
#[tauri::command(async)]
pub fn leave_mail_pile(
    window: tauri::Window,
    app: AppHandle,
    source_id: String,
    who: String,
    left: bool,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::leave(&conn, &source_id, &who, left)
}

/// The moves that go on, and those that were done lately.
#[tauri::command(async)]
pub fn mail_tidy_moves(window: tauri::Window, app: AppHandle) -> Result<Vec<Move>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::sweep_moves(&conn, Utc::now())?;
    store::moves(&conn)
}

/// The person says yes to a pile: its mails move, in parts, from now on.
#[tauri::command(async)]
pub fn move_mail_pile(window: tauri::Window, app: AppHandle, yes: Yes) -> Result<()> {
    require_own_mail(&window, &app)?;
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        store::begin(&conn, &yes, Utc::now())?;
    }
    tidy::go(&app);
    mail::announce(&app);
    Ok(())
}

/// What the person does with a move.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Say {
    Stop,
    GoOn,
    TakeBack,
    /// It is done, and needn't be shown.
    Close,
}

#[tauri::command(async)]
pub fn say_to_mail_move(window: tauri::Window, app: AppHandle, id: i64, say: Say) -> Result<()> {
    require_own_mail(&window, &app)?;
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        match say {
            Say::Stop => store::stop(&conn, id, true)?,
            Say::GoOn => store::stop(&conn, id, false)?,
            Say::TakeBack => store::take_back(&conn, id)?,
            Say::Close => store::close_move(&conn, id)?,
        }
    }
    tidy::go(&app);
    mail::announce(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn every_command_is_the_persons_own() {
        let source = include_str!("mail_tidy.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let commands: Vec<&str> = shipped.split("#[tauri::command").skip(1).collect();
        assert_eq!(commands.len(), 6);
        for chunk in commands {
            let body = chunk.split_once("{\n").expect("a body").1;
            assert!(
                body.trim_start()
                    .starts_with("require_own_mail(&window, &app)?;"),
                "{chunk}"
            );
        }
    }
}
