// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the document editor keeps of a text before it is saved. Thin over [`crate::document_drafts`].
//!
//! The page writes as somebody types, also a moment after the vault was locked or another was opened. So it
//! says which store its text belongs to, and a text that belongs to another isn't written into this one.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::blocking::spawn_blocking_result;
use crate::document_drafts::{self as drafts, Draft, DraftListed};
use crate::error::{Error, Result};
use crate::mods::ledger::{store_id_for, Mint};
use crate::AppState;

#[derive(Serialize)]
pub struct Drafts {
    /// Names the store these are in, to be given back with [`keep_document_draft`].
    store: String,
    drafts: Vec<DraftListed>,
}

/// Nothing but the editor has business with them, and that is in the main window.
fn require_the_main_window(window: &tauri::Window) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(Error::Other(
            "Documents can only be edited in PM's main window.".into(),
        ))
    }
}

fn store_of(conn: &rusqlite::Connection) -> Result<String> {
    store_id_for(conn, Mint::Always)
        .map_err(|e| Error::Other(e.to_string()))?
        .ok_or_else(|| Error::Other("this vault has no id".into()))
}

#[tauri::command]
pub async fn list_document_drafts(app: AppHandle) -> Result<Drafts> {
    spawn_blocking_result("drafts", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        Ok(Drafts {
            store: store_of(&conn)?,
            drafts: drafts::list(&conn)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn read_document_draft(
    window: tauri::Window,
    app: AppHandle,
    id: String,
) -> Result<Option<Draft>> {
    require_the_main_window(&window)?;
    spawn_blocking_result("draft", move || {
        drafts::read(&*app.state::<AppState>().conn()?, &id)
    })
    .await
}

#[tauri::command]
pub async fn keep_document_draft(
    window: tauri::Window,
    app: AppHandle,
    store: String,
    draft: Draft,
) -> Result<()> {
    require_the_main_window(&window)?;
    spawn_blocking_result("draft", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        if store_of(&conn)? != store {
            return Err(Error::Other(
                "This text belongs to another vault than the one that is open.".into(),
            ));
        }
        drafts::keep(&conn, &draft)
    })
    .await
}

#[tauri::command]
pub async fn forget_document_draft(
    window: tauri::Window,
    app: AppHandle,
    id: String,
) -> Result<()> {
    require_the_main_window(&window)?;
    spawn_blocking_result("draft", move || {
        drafts::forget(&*app.state::<AppState>().conn()?, &id)
    })
    .await
}
