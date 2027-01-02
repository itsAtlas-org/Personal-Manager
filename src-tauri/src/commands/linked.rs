// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Dev tab, "Linked phone": link the person's phone with this PM, see how the two are connected, and end it
//! again. The work is [`crate::linked`]'s, and INVARIANTS.md I-56 says what may go over a link.
//!
//! Every command is the main window's and the vault owner's: a link gives another device what this store
//! holds. Nothing connects to anything before the person asks for a code here.

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::db;
use crate::error::{Error, Result};
use crate::identity::{self, What};
use crate::linked::{differ, keep, record, run, LENDS, TAKES_HEALTH};
use crate::AppState;

use super::vaults::require_vault_owner;

/// The longest name a device may have, as the other device takes it.
const NAME: usize = 60;

fn allowed(window: &tauri::Window, app: &AppHandle) -> Result<()> {
    if !super::shared::main_window_ok(window.label()) {
        return Err(Error::Other(
            "Devices can only be linked in PM's main window.".into(),
        ));
    }
    require_vault_owner(app)
}

#[derive(Serialize)]
pub struct LinkedDevices {
    /// What this device calls itself.
    name: String,
    relay: bool,
    takes_health: bool,
    /// Whether this computer's model answers for a linked phone.
    lends_model: bool,
    /// What a device was called that ended the link itself.
    ended: Option<String>,
    /// Devices that another one of the person's was linked with.
    joined: Vec<keep::Joined>,
    links: Vec<run::View>,
    /// A VPN or a private network here, and how often a link dropped lately.
    here: record::Here,
}

#[tauri::command(async)]
pub fn linked_devices(state: State<'_, AppState>) -> Result<LinkedDevices> {
    let around = pm_link::around();
    let links = run::views(&state)?;
    let conn = state.conn()?;
    Ok(LinkedDevices {
        name: keep::my_name(&conn)?,
        relay: db::get_bool(&conn, keep::RELAY, false)?,
        takes_health: db::get_bool(&conn, TAKES_HEALTH, true)?,
        lends_model: db::get_bool(&conn, LENDS, true)?,
        ended: db::get_setting(&conn, keep::ENDED)?,
        joined: keep::joined_there(&conn)?,
        here: record::here(&conn, around)?,
        links,
    })
}

/// Make a code for the other device to scan. It is in [`linked_devices`] until it is used or taken back.
#[tauri::command]
pub async fn linked_invite(window: tauri::Window, app: AppHandle) -> Result<()> {
    allowed(&window, &app)?;
    identity::confirm(&app, What::ConnectApp).await?;
    run::invite(&app).await
}

/// Use a code that the other device shows.
#[tauri::command]
pub async fn linked_join(window: tauri::Window, app: AppHandle, code: String) -> Result<()> {
    allowed(&window, &app)?;
    identity::confirm(&app, What::ConnectApp).await?;
    run::join(&app, &code).await
}

/// Take the code back, or stop trying one.
#[tauri::command]
pub fn linked_cancel(window: tauri::Window, app: AppHandle) -> Result<()> {
    allowed(&window, &app)?;
    run::drop_waiting(&app);
    Ok(())
}

/// The person saw the same six digits on both devices.
#[tauri::command]
pub fn linked_agree(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    link: String,
) -> Result<()> {
    allowed(&window, &app)?;
    state.links.agreed(&link);
    Ok(())
}

/// End a link. What came over it stays here; a phone gives back what it has.
#[tauri::command(async)]
pub fn linked_remove(window: tauri::Window, app: AppHandle, link: String) -> Result<()> {
    allowed(&window, &app)?;
    run::remove(&app, &link)
}

/// Change what is given and leave the rest. An empty name is the computer's own again.
#[tauri::command]
pub fn linked_settings(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    name: Option<String>,
    relay: Option<bool>,
    takes_health: Option<bool>,
    lends_model: Option<bool>,
) -> Result<()> {
    allowed(&window, &app)?;
    {
        let conn = state.conn()?;
        if let Some(name) = name {
            let name: String = name.trim().chars().take(NAME).collect();
            db::set_setting(&conn, keep::NAME, &name)?;
        }
        if let Some(relay) = relay {
            db::set_bool(&conn, keep::RELAY, relay)?;
        }
        if let Some(takes) = takes_health {
            db::set_bool(&conn, TAKES_HEALTH, takes)?;
        }
        if let Some(lends) = lends_model {
            db::set_bool(&conn, LENDS, lends)?;
        }
    }
    if let Some(relay) = relay {
        state.links.allow_relay(relay);
    }
    let _ = app.emit(run::CHANGED, ());
    Ok(())
}

/// Look at the network here, and tell what the links did lately, as text to copy. It takes some seconds, asks
/// the public relays whether they answer, and sends nothing of the person's.
#[tauri::command]
pub async fn linked_report(app: AppHandle) -> Result<String> {
    run::report(&app).await
}

/// The person read that a device ended the link, or that another one joined.
#[tauri::command]
pub fn linked_ended_read(state: State<'_, AppState>, app: AppHandle) -> Result<()> {
    {
        let conn = state.conn()?;
        db::delete_setting(&conn, keep::ENDED)?;
        db::delete_setting(&conn, keep::JOINED)?;
    }
    let _ = app.emit(run::CHANGED, ());
    Ok(())
}

/// What was changed on both devices before they met, and which version stayed.
#[tauri::command(async)]
pub fn linked_differences(state: State<'_, AppState>) -> Result<Vec<differ::Difference>> {
    differ::all(&*state.conn()?)
}
