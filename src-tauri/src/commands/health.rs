// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Health in Settings › Connectors: link a Google account's Google Health, read it now, take it out again.
//! The reading is [`crate::health::reading`]'s.
//!
//! **Its own sign-in.** Health asks Google for reading and nothing else, on a page of its own and never as a
//! part of "Link everything at once", after PM has said what it reads and where that stays. A person may
//! leave a box empty: PM then reads the rest. The token is kept under a key of its own; at Google it is the
//! same grant as the account's other services', so taking Health out revokes it only when Health was the
//! last to use it ([`release_plan`]).
//!
//! Every command is the main window's and the vault owner's. No store guard is held across an `.await`, and
//! errors are fixed words: the one address one can name is the person's own account.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::contacts_accounts::{fetch_signed_in_address, key_of};
use crate::error::{Error, Result};
use crate::health::google::{self as health_google, Google, Parts, Trouble};
use crate::health::{reading, store};
use crate::{google, oauth_loopback, secrets, AppState};

use super::shared::{
    forget_write_grants, google_grant_token_keys, google_grant_users, only_new, own_client,
    pin_existing_grants, release_plan, saved_project_account, store_unchanged, wrong_account,
    GoogleDisconnect, GoogleUse, NewSignIn,
};
use super::vaults::require_vault_owner;

const LABEL: &str = "Google Health";

pub(super) fn require_main_window(window: &tauri::Window) -> Result<()> {
    if super::shared::main_window_ok(window.label()) {
        return Ok(());
    }
    Err(Error::Other(
        "Health data can only be linked in PM's main window.".into(),
    ))
}

/// What Google gave, and to the account that was meant. One box is enough.
fn check(granted: &str, expected: Option<&str>, signed_in_as: Option<&str>) -> Result<Parts> {
    let parts = Parts::of(granted);
    if parts.is_nothing() {
        return Err(Error::Other(
            "Google didn't give PM permission to read any health data, so nothing changed. Try \
             again and leave the boxes ticked."
                .into(),
        ));
    }
    match (expected, signed_in_as) {
        (Some(meant), Some(is)) if meant != is => Err(wrong_account(meant, is)),
        _ => Ok(parts),
    }
}

/// Link a Google account's Google Health, and read it in the background. Signs in as
/// `link_google_mail` does: through a project pasted for this account, the one saved for `project_of`, the
/// one `reconnect` signed in through before, or the shared one. `adding` refuses an account that is linked.
#[tauri::command]
pub async fn link_google_health(
    window: tauri::Window,
    app: AppHandle,
    reconnect: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
    project_of: Option<String>,
    adding: Option<bool>,
) -> Result<String> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let own = own_client(client_id, client_secret)?;
    let saved = saved_project_account(project_of);
    let known = reconnect.map(|e| key_of(&e)).filter(|e| !e.is_empty());
    let state = app.state::<AppState>();
    // The store the person linked from: Google's page can stay open for minutes.
    let epoch = state.store_epoch();
    let scopes = google::health_scopes();
    let token = match (&own, &saved, &known) {
        (Some((id, secret)), ..) => {
            google::run_consent_with_client(&app, &scopes, LABEL, id.clone(), secret.clone())
                .await?
        }
        (None, Some(email), _) => {
            google::run_consent_with_saved_project(&app, email, &scopes, LABEL).await?
        }
        (None, None, Some(email)) => {
            let key = health_google::token_key(email);
            google::run_consent_for_key(&app, &key, email, &scopes, LABEL).await?
        }
        (None, None, None) => google::run_consent(&app, &scopes, LABEL).await?,
    };
    let granted = token.scope.clone().unwrap_or_default();
    check(&granted, None, None)?;
    let email = fetch_signed_in_address(&token).await?;
    let expected = saved.as_deref().map(key_of).or(known);
    let parts = check(&granted, expected.as_deref(), Some(&email))?;

    // Before any keychain write: nothing is kept for a store that is gone.
    store_unchanged(&state, epoch, "Google")?;
    only_new(
        adding == Some(true),
        || {
            Ok(reading::accounts(&*state.conn()?)?
                .iter()
                .any(|a| a.email == email))
        },
        &email,
        "Google",
    )?;
    if let Some((id, secret)) = &own {
        let keys = google_grant_token_keys(&*state.conn()?, &email)?;
        pin_existing_grants(&keys).await?;
        secrets::set_google_client_for_account(&email, id, secret)?;
    }
    let token_key = health_google::token_key(&email);
    let sign_in = NewSignIn::before_save(
        &*state.conn()?,
        &token_key,
        secrets::get_google_token_for,
        secrets::clear_google_token_for,
    )?;
    google::save_consented_token(&token_key, &token).await?;
    let written = async {
        // An account without Google Health, or an API that is off, is said now and not in a row that
        // never reads anything. Google being out of reach is no reason to refuse.
        let ask = Google {
            token_key: token_key.clone(),
        };
        if let Err(why @ (Trouble::NoProfile | Trouble::ApiOff)) =
            health_google::has_profile(&ask).await
        {
            return Err(Error::Other(why.words()));
        }
        // The key's refresh lock, then the store's: no Remove can land between the check that the
        // sign-in is still saved and the row.
        let _refresh = oauth_loopback::refresh_lock(&token_key).await;
        let conn = state.conn()?;
        store_unchanged(&state, epoch, "Google")?;
        google::require_sign_in(&token_key)?;
        reading::link(&conn, &email, parts)
    }
    .await;
    sign_in.settle_locked(&state, written).await?;
    state.health.forget(&email);
    reading::announce(&app);
    reading::start(&app, Some(email.clone()));
    Ok(email)
}

/// Take an account's Google Health out of PM: its sign-in, and everything PM read of it. What is at Google
/// stays, and so does what PM has from a file.
#[tauri::command]
pub async fn unlink_google_health(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<GoogleDisconnect> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let email = key_of(&email);
    let token_key = health_google::token_key(&email);
    let epoch = state.store_epoch();
    // Held to the end, so a refresh in flight can't save its sign-in back after it was deleted.
    let _refresh = oauth_loopback::refresh_lock(&token_key).await;
    let plan = {
        let conn = state.conn()?;
        release_plan(&google_grant_users(&conn, &email)?, GoogleUse::Health)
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
    if plan.forget_account_client {
        secrets::clear_google_client_for_account(&email)?;
    }
    reading::unlink(&conn, &email)?;
    if plan.revoke {
        forget_write_grants(&conn, &email)?;
    }
    let contacts_write = !plan.revoke && crate::contacts_accounts::write_granted(&conn, &email)?;
    drop(conn);
    state.health.forget(&email);
    reading::announce(&app);
    Ok(GoogleDisconnect {
        kept_for: plan.kept_for,
        calendar_write: false,
        contacts_write,
    })
}

/// Every Google Health account out of PM, when the person takes the Google client itself out.
pub(super) fn forget_all(conn: &rusqlite::Connection) -> Result<()> {
    for account in reading::accounts(conn)? {
        secrets::clear_google_token_for(&health_google::token_key(&account.email))?;
        secrets::clear_google_client_for_account(&account.email)?;
        reading::unlink(conn, &account.email)?;
    }
    Ok(())
}

/// One Google account, for Settings.
#[derive(Debug, Serialize)]
pub struct HealthAccount {
    pub email: String,
    pub parts: Parts,
    pub needs_reconnect: bool,
    pub reading: bool,
    /// PM hasn't read all the years yet, and how far back it is.
    pub back_to: Option<String>,
    pub whole: bool,
    pub error: Option<String>,
    pub last_synced_at: Option<String>,
    pub held: Option<store::Held>,
}

#[tauri::command]
pub fn google_health_accounts(app: AppHandle) -> Result<Vec<HealthAccount>> {
    let state = app.state::<AppState>();
    let (accounts, held) = {
        let conn = state.conn()?;
        (reading::accounts(&conn)?, store::held(&conn)?)
    };
    Ok(accounts
        .into_iter()
        .map(|a| {
            let source = store::Source::google(&a.email).id;
            let trouble = state.health.trouble(&a.email);
            HealthAccount {
                parts: a.progress.parts,
                needs_reconnect: a.refused,
                reading: state.health.is_reading(&a.email),
                back_to: a.progress.back_to.map(|d| d.to_string()),
                whole: a.progress.whole,
                error: trouble
                    .filter(|t| *t != Trouble::SignedOut)
                    .map(Trouble::words),
                last_synced_at: a.last_synced_at,
                held: held.iter().find(|h| h.source == source).cloned(),
                email: a.email,
            }
        })
        .collect())
}

/// Read an account now, and answer once it is read.
#[tauri::command]
pub async fn sync_google_health(app: AppHandle, email: Option<String>) -> Result<()> {
    reading::read(&app, email.as_deref()).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_box_is_enough_and_none_is_not() {
        let all = google::health_scopes();
        assert!(check(&all, None, None).is_ok());
        let sleep = check(google::HEALTH_SLEEP_SCOPE, None, None).unwrap();
        assert!(sleep.sleep && !sleep.activity && !sleep.body);
        assert!(check(
            "openid https://www.googleapis.com/auth/calendar.readonly",
            None,
            None
        )
        .is_err());
        let other = check(&all, Some("mia@example.org"), Some("sam@example.org"));
        assert!(other.unwrap_err().to_string().contains("sam@example.org"));
    }

    #[test]
    fn health_is_left_out_of_everything_at_once() {
        let everything = google::everything_scopes(&crate::one_sign_in::in_order(vec![
            crate::one_sign_in::Service::Calendar,
            crate::one_sign_in::Service::Contacts,
            crate::one_sign_in::Service::Files,
            crate::one_sign_in::Service::Mail,
        ]));
        assert!(!everything.contains("googlehealth"));
    }

    /// What `release_plan` goes by: a Health link alone keeps the grant, and the last one out ends it.
    #[test]
    fn health_counts_as_a_use_of_the_google_account() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(
            &dir.path().join("pm.sqlite"),
            "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        )
        .unwrap();
        let parts = Parts::of(&google::health_scopes());
        reading::link(&conn, "mia@example.org", parts).unwrap();
        let uses = google_grant_users(&conn, "mia@example.org").unwrap();
        assert!(release_plan(&uses, GoogleUse::Health).revoke);
        assert_eq!(
            release_plan(&uses, GoogleUse::Mail).kept_for,
            [GoogleUse::Health]
        );
        assert_eq!(
            google_grant_token_keys(&conn, "mia@example.org").unwrap(),
            ["google_oauth_token_health::mia@example.org"]
        );
    }
}
