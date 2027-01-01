// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Google accounts that answers may search at Google itself ([`crate::google_live`]): link one, say what of
//! it may be searched, turn the searching on and off, see whether it works, and take it out again.
//!
//! **Its own client.** Google's MCP servers want a client that is marked as an AI agent's, so the person
//! makes one for this and pastes it once. All accounts here sign in with it. Made in another Cloud project
//! than PM's other Google connections it is a grant of its own; in the same one, the last to go revokes.
//!
//! Every command is the main window's and the vault owner's, and no store guard is held across an
//! `.await`.

use tauri::{AppHandle, Manager};

use crate::contacts_accounts::{fetch_signed_in_address, key_of};
use crate::error::{Error, Result};
use crate::google_live::{self as live, LiveAccount, Part};
use crate::{google, oauth_loopback, secrets, AppState};

use super::shared::{
    forget_write_grants, google_grant_users, only_new, own_client, release_plan, store_unchanged,
    wrong_account, GoogleDisconnect, GoogleUse, NewSignIn,
};
use super::vaults::require_vault_owner;

fn allowed(window: &tauri::Window, app: &AppHandle) -> Result<()> {
    if !super::shared::main_window_ok(window.label()) {
        return Err(Error::Other(
            "This can only be changed in PM's main window.".into(),
        ));
    }
    require_vault_owner(app)
}

/// What Settings shows of it.
#[derive(Debug, serde::Serialize)]
pub struct GoogleLiveStatus {
    pub on: bool,
    /// Whether the client is saved, so that another account needs no pasting.
    pub has_client: bool,
    pub accounts: Vec<LiveAccount>,
}

#[tauri::command]
pub async fn google_live_status(app: AppHandle) -> Result<GoogleLiveStatus> {
    let state = app.state::<AppState>();
    let has_client = secrets::get_google_live_client()?.is_some();
    let conn = state.conn()?;
    Ok(GoogleLiveStatus {
        on: live::is_on(&conn)?,
        has_client,
        accounts: live::accounts(&conn)?,
    })
}

#[tauri::command]
pub async fn set_google_live(window: tauri::Window, app: AppHandle, on: bool) -> Result<()> {
    allowed(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    live::turn(&conn, on)
}

/// Link an account, and turn the searching on with the first. `parts` is what may be searched: all that is
/// ticked, since a new sign-in takes the place of the last. `client_id` and `client_secret` are the client,
/// until one is saved. `reconnect` is the account to sign in again; without it, one that is linked already is
/// refused. Answers with the address.
#[tauri::command]
pub async fn link_google_live(
    window: tauri::Window,
    app: AppHandle,
    parts: Vec<Part>,
    client_id: Option<String>,
    client_secret: Option<String>,
    reconnect: Option<String>,
) -> Result<String> {
    allowed(&window, &app)?;
    if parts.is_empty() {
        return Err(Error::Other("Tick what PM may search first.".into()));
    }
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let client = own_client(client_id, client_secret)?;
    let known = reconnect.map(|e| key_of(&e)).filter(|e| !e.is_empty());

    let titles: Vec<&str> = parts.iter().map(|p| p.title()).collect();
    let titles = titles.join(", ");
    let token =
        google::run_consent_live(&app, client.clone(), &parts, known.as_deref(), &titles).await?;
    let granted = token.scope.as_deref().unwrap_or_default();
    let has = |part: &Part| {
        part.scopes()
            .iter()
            .all(|s| google::scope_set_has(granted, s))
    };
    let missing: Vec<&str> = parts
        .iter()
        .filter(|p| !has(p))
        .map(|p| p.title())
        .collect();
    if !missing.is_empty() {
        return Err(Error::Other(format!(
            "Google didn't give PM permission to read this: {}. So nothing changed. Try again and leave \
             every box ticked.",
            missing.join(", ")
        )));
    }
    let email = key_of(&fetch_signed_in_address(&token).await?);
    if let Some(meant) = known.as_deref().filter(|meant| *meant != email) {
        return Err(wrong_account(meant, &email));
    }

    // Before any keychain write: nothing is kept for a store that is gone.
    store_unchanged(&state, epoch, "Google")?;
    let accounts = live::accounts(&*state.conn()?)?;
    let linked = || Ok(accounts.iter().any(|a| a.email == email));
    only_new(known.is_none(), linked, &email, "Google")?;
    if let Some((id, secret)) = &client {
        secrets::set_google_live_client(id, secret)?;
    }
    let token_key = live::token_key(&email);
    let sign_in = NewSignIn::before_save(
        &*state.conn()?,
        &token_key,
        secrets::get_google_token_for,
        secrets::clear_google_token_for,
    )?;
    google::save_consented_token(&token_key, &token).await?;
    let written = async {
        // The key's refresh lock, then the store's: no disconnect can land between the check that the
        // sign-in is still saved and the row.
        let _refresh = oauth_loopback::refresh_lock(&token_key).await;
        let conn = state.conn()?;
        store_unchanged(&state, epoch, "Google")?;
        google::require_sign_in(&token_key)?;
        for part in Part::ALL {
            match parts.contains(&part) {
                true => live::link(&conn, part, &email)?,
                false => live::unlink(&conn, part, &email)?,
            }
        }
        match accounts.is_empty() {
            true => live::turn(&conn, true),
            false => Ok(()),
        }
    }
    .await;
    sign_in.settle_locked(&state, written).await?;
    Ok(email)
}

/// Search one part of the account once, so that a service that is still to be turned on at Google is named
/// here and not missed in an answer.
#[tauri::command]
pub async fn check_google_live(
    window: tauri::Window,
    app: AppHandle,
    email: String,
    part: Part,
) -> Result<()> {
    allowed(&window, &app)?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let email = key_of(&email);
    let outcome = live::check(part, &email).await;
    let conn = state.conn()?;
    store_unchanged(&state, epoch, "Google")?;
    live::note(&conn, part, &email, &outcome)?;
    outcome
}

/// Stop searching one part of an account. What Google lets PM read stays until the next sign-in or the
/// disconnect; PM asks for it no more. The last part goes by a disconnect.
#[tauri::command]
pub async fn leave_out_google_live(
    window: tauri::Window,
    app: AppHandle,
    email: String,
    part: Part,
) -> Result<()> {
    allowed(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let email = key_of(&email);
    let others = live::accounts(&conn)?
        .into_iter()
        .filter(|a| a.email == email)
        .flat_map(|a| a.parts)
        .any(|p| p.part != part);
    if !others {
        return Err(Error::Other(
            "This is the last one PM searches in this account. Disconnect the account instead."
                .into(),
        ));
    }
    live::unlink(&conn, part, &email)
}

/// Take an account out: its sign-in, and with the last one the client and the switch.
#[tauri::command]
pub async fn unlink_google_live(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<GoogleDisconnect> {
    allowed(&window, &app)?;
    let state = app.state::<AppState>();
    let email = key_of(&email);
    let token_key = live::token_key(&email);
    let epoch = state.store_epoch();
    // Held to the end, so a refresh in flight can't save its sign-in back after it was deleted.
    let _refresh = oauth_loopback::refresh_lock(&token_key).await;
    let shares = google::live_shares_grant(&email);
    let plan = match shares {
        true => release_plan(
            &google_grant_users(&*state.conn()?, &email)?,
            GoogleUse::Live,
        ),
        // A grant of its own, so no other use of the account says anything about it.
        false => release_plan(&[GoogleUse::Live].into(), GoogleUse::Live),
    };
    if plan.revoke {
        if let Ok(Some(blob)) = secrets::get_google_token_for(&token_key) {
            let _ = google::revoke(blob.expose()).await;
        }
    }
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    // The sign-in before the row: nothing but the row names it, so one that wouldn't go must keep it.
    secrets::clear_google_token_for(&token_key)?;
    if shares && plan.forget_account_client {
        secrets::clear_google_client_for_account(&email)?;
    }
    for part in Part::ALL {
        live::unlink(&conn, part, &email)?;
    }
    if live::accounts(&conn)?.is_empty() {
        live::turn(&conn, false)?;
        secrets::clear_google_live_client()?;
    }
    if shares && plan.revoke {
        forget_write_grants(&conn, &email)?;
    }
    let contacts_write =
        shares && !plan.revoke && crate::contacts_accounts::write_granted(&conn, &email)?;
    Ok(GoogleDisconnect {
        kept_for: plan.kept_for,
        calendar_write: false,
        contacts_write,
    })
}
