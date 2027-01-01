// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a link (`linked/`) has to be told on a phone, where nobody else says it: that nobody looks at PM, and
//! that the phone has another network. And the links from the web that go to the computer over it.

use tauri::{Manager, State};

use crate::error::{Error, Result};
use crate::linked::handed;
use crate::AppState;

/// Nobody looks at PM (`on`), and the person didn't ask to stay connected. Its links end their connection, and
/// take it up again when somebody does.
#[tauri::command]
pub fn phone_rest(state: State<'_, AppState>, on: bool) {
    state.links.rest(on);
}

/// Have the assistant ask the model on the linked computer (`linked/borrow.rs`), or no longer.
#[tauri::command(async)]
pub fn phone_borrow_model(app: tauri::AppHandle, on: bool) -> Result<()> {
    crate::linked::borrow::set(&app, on)
}

/// A link the person shared, as the page shows it.
#[derive(serde::Serialize)]
pub struct Shared {
    id: String,
    url: String,
    title: String,
    note: String,
    at: i64,
    saved: bool,
    trouble: Option<String>,
}

impl From<handed::Row> for Shared {
    fn from(row: handed::Row) -> Self {
        Shared {
            saved: row.is_saved(),
            trouble: row.filed.and_then(|f| f.trouble),
            id: row.link.id,
            url: row.link.url,
            title: row.link.title,
            note: row.link.note,
            at: row.link.at,
        }
    }
}

/// The links that were shared here, the newest first, and which of them the computer has.
#[tauri::command(async)]
pub fn phone_links(state: State<'_, AppState>) -> Result<Vec<Shared>> {
    let all = handed::all(&*state.conn()?)?;
    Ok(all.into_iter().map(Shared::from).collect())
}

/// Keep a link for the computer, which saves it as a document once the two meet.
#[tauri::command(async)]
pub fn phone_link_keep(
    state: State<'_, AppState>,
    url: String,
    title: String,
    note: String,
) -> Result<Shared> {
    let link = crate::saved_links::link::find(&url)
        .map_err(|_| Error::Other("There is no link to the web in that.".into()))?;
    let now = chrono::Utc::now().timestamp();
    Ok(handed::keep(&*state.conn()?, &link.url, &title, &note, now)?.into())
}

#[tauri::command(async)]
pub fn phone_link_forget(state: State<'_, AppState>, id: String) -> Result<()> {
    handed::forget(&*state.conn()?, &id)
}

/// Another network, or another address in it. Android doesn't let Rust see that: `Nets.kt` says it. Without
/// this a link waits half a minute for answers that can't come any more.
pub fn new_network() {
    if let Some(state) = super::ask::app().and_then(|app| app.try_state::<AppState>()) {
        state.links.new_network();
    }
}
