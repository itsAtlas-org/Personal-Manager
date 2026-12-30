// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What chats may see of PM (#1442): thin commands over [`crate::assistant::access`], for the card in a
//! chat, the button by its message box and the Assistant page in Settings. The main window's only, so that a mod or
//! another window can't say yes for the person.

use tauri::State;

use crate::assistant::access::{self, Answers, Area, AreaState, Rule};
use crate::error::{Error, Result};
use crate::AppState;

use super::shared::main_window_ok;

fn require_main_window(window: &tauri::Window) -> Result<()> {
    if main_window_ok(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "What chats may see can only be changed in PM's main window.".into(),
        ))
    }
}

/// What holds for a chat, or, without one, for every chat.
#[tauri::command]
pub fn chat_access(
    window: tauri::Window,
    state: State<'_, AppState>,
    conversation_id: Option<i64>,
) -> Result<Vec<AreaState>> {
    require_main_window(&window)?;
    let conn = state.conn()?;
    Ok(Answers::read(&conn, conversation_id)?.states())
}

/// This chat's own answer. `allowed` is `None` to go back to what holds for every chat.
#[tauri::command]
pub fn answer_chat_access(
    window: tauri::Window,
    state: State<'_, AppState>,
    conversation_id: i64,
    areas: Vec<Area>,
    allowed: Option<bool>,
) -> Result<Vec<AreaState>> {
    require_main_window(&window)?;
    let conn = state.conn()?;
    access::answer_here(&conn, conversation_id, &areas, allowed)?;
    Ok(Answers::read(&conn, Some(conversation_id))?.states())
}

/// The rule for every chat.
#[tauri::command]
pub fn set_chat_access_rule(
    window: tauri::Window,
    state: State<'_, AppState>,
    areas: Vec<Area>,
    rule: Rule,
) -> Result<Vec<AreaState>> {
    require_main_window(&window)?;
    let conn = state.conn()?;
    access::set_rule(&conn, &areas, rule)?;
    Ok(Answers::read(&conn, None)?.states())
}
