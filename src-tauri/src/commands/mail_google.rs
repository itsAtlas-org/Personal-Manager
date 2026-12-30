// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Google accounts for the Mail tab: link one, let PM file its mail, and take it out again. The reading
//! is [`crate::mail::gmail`]'s and the filing [`crate::mail::filing`]'s.
//!
//! **Its own sign-in.** Mail asks Google for two things only, to read mail and to read the names of the
//! labels. Turning filing on asks for two more, to change which labels a mail wears and to make a label.
//! PM keeps that sign-in under a key of its own, apart from Calendar's, Contacts' and Drive's.
//! At Google they are all one grant of the person's own project, so taking Mail out revokes it only when
//! Mail was the last to use it ([`release_plan`]), as for every other Google service.
//!
//! Every command is the main window's and the vault owner's. No store guard is held across an `.await`,
//! and errors are fixed words: the one address one can name is the person's own account.

use tauri::{AppHandle, Manager};

use crate::contacts_accounts::{fetch_signed_in_address, key_of};
use crate::error::{Error, Result};
use crate::mail::{self, gmail, store};
use crate::{google, oauth_loopback, secrets, AppState};

use super::shared::{
    forget_write_grants, google_grant_token_keys, google_grant_users, own_client,
    pin_existing_grants, release_plan, saved_project_account, store_unchanged, wrong_account,
    GoogleDisconnect, GoogleUse, NewSignIn,
};
use super::vaults::require_vault_owner;

const LABEL: &str = "Gmail";

fn require_main_window(window: &tauri::Window) -> Result<()> {
    if super::shared::main_window_ok(window.label()) {
        return Ok(());
    }
    Err(Error::Other(
        "Mail accounts can only be changed in PM's main window.".into(),
    ))
}

/// Google's screen has a box for each permission, and one of them was left empty.
fn unticked(filing: bool) -> Error {
    Error::Other(
        if filing {
            "Google didn't give PM permission to read your mail and to change its labels, so nothing \
             changed. Try again and leave all boxes ticked."
        } else {
            "Google didn't give PM permission to read your mail and its labels, so nothing changed. Try \
             again and leave both boxes ticked."
        }
        .into(),
    )
}

/// Whether Google gave what the Mail tab needs (`filing`: and what filing does), and to the account that
/// was meant.
fn check(
    granted: &str,
    filing: bool,
    expected: Option<&str>,
    signed_in_as: Option<&str>,
) -> Result<()> {
    let has = |scope: &&str| google::scope_set_has(granted, scope);
    let reads = [google::GMAIL_READ_SCOPE, google::GMAIL_LABELS_SCOPE];
    let files = [google::GMAIL_MODIFY_SCOPE, google::GMAIL_NEW_LABEL_SCOPE];
    if !reads.iter().all(has) || (filing && !files.iter().all(has)) {
        return Err(unticked(filing));
    }
    match (expected, signed_in_as) {
        (Some(meant), Some(is)) if meant != is => Err(wrong_account(meant, is)),
        _ => Ok(()),
    }
}

/// Link a Google account's mail, and read it in the background. Signs in through a project pasted for
/// this account (`client_id`, `client_secret`), the one already saved for `project_of`, the one that
/// `reconnect` signed in through before, or else the shared one. Answers with the address.
///
/// `filing` turns filing on for `reconnect`: Google is asked whether PM may change labels too. An account
/// where it is on is asked the same when it is reconnected.
#[tauri::command]
pub async fn link_google_mail(
    window: tauri::Window,
    app: AppHandle,
    reconnect: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
    project_of: Option<String>,
    filing: Option<bool>,
) -> Result<String> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let own = own_client(client_id, client_secret)?;
    let saved = saved_project_account(project_of);
    let known = reconnect.map(|e| key_of(&e)).filter(|e| !e.is_empty());
    let state = app.state::<AppState>();
    // The store the person linked from: Google's page can stay open for minutes.
    let epoch = state.store_epoch();
    let filing = filing == Some(true) || files_already(&*state.conn()?, saved.as_deref(), &known)?;
    let scopes = if filing {
        google::mail_filing_scopes()
    } else {
        google::mail_scopes()
    };
    let token = match (&own, &saved, &known) {
        (Some((id, secret)), ..) => {
            google::run_consent_with_client(&app, &scopes, LABEL, id.clone(), secret.clone())
                .await?
        }
        (None, Some(email), _) => {
            google::run_consent_with_saved_project(&app, email, &scopes, LABEL).await?
        }
        (None, None, Some(email)) => {
            let key = gmail::token_key(email);
            google::run_consent_for_key(&app, &key, email, &scopes, LABEL).await?
        }
        (None, None, None) => google::run_consent(&app, &scopes, LABEL).await?,
    };
    let granted = token.scope.clone().unwrap_or_default();
    check(&granted, filing, None, None)?;
    let email = fetch_signed_in_address(&token).await?;
    let expected = saved.as_deref().map(key_of).or(known);
    check(&granted, filing, expected.as_deref(), Some(&email))?;

    // Before any keychain write: nothing is kept for a store that is gone.
    store_unchanged(&state, epoch, "Google")?;
    if let Some((id, secret)) = &own {
        let keys = google_grant_token_keys(&*state.conn()?, &email)?;
        pin_existing_grants(&keys).await?;
        secrets::set_google_client_for_account(&email, id, secret)?;
    }
    let token_key = gmail::token_key(&email);
    let sign_in = NewSignIn::before_save(
        &*state.conn()?,
        &token_key,
        secrets::get_google_token_for,
        secrets::clear_google_token_for,
    )?;
    google::save_consented_token(&token_key, &token).await?;
    let written = async {
        // The key's refresh lock, then the store's: no Remove can land between the check that the
        // sign-in is still saved and the row.
        let _refresh = oauth_loopback::refresh_lock(&token_key).await;
        let conn = state.conn()?;
        store_unchanged(&state, epoch, "Google")?;
        google::require_sign_in(&token_key)?;
        store::link_gmail(&conn, &email, filing)
    }
    .await;
    sign_in.settle_locked(&state, written).await?;
    let source = store::gmail_source_id(&email);
    state.mail.forget(&source);
    mail::announce(&app);
    mail::start(&app, Some(source));
    Ok(email)
}

/// Whether filing is on for the account that is meant.
fn files_already(
    conn: &rusqlite::Connection,
    saved: Option<&str>,
    known: &Option<String>,
) -> Result<bool> {
    let Some(email) = known.as_deref().or(saved) else {
        return Ok(false);
    };
    Ok(store::account(conn, &store::gmail_source_id(email))?.is_some_and(|a| a.sign_in.files))
}

/// Take an account's mail out of PM: its sign-in, and every mail PM has of it. The mailbox stays as it is.
#[tauri::command]
pub async fn unlink_google_mail(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<GoogleDisconnect> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let email = key_of(&email);
    let token_key = gmail::token_key(&email);
    let epoch = state.store_epoch();
    // Held to the end, so a refresh in flight can't save its sign-in back after it was deleted.
    let _refresh = oauth_loopback::refresh_lock(&token_key).await;
    let plan = {
        let conn = state.conn()?;
        release_plan(&google_grant_users(&conn, &email)?, GoogleUse::Mail)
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
    store::unlink_gmail(&conn, &email)?;
    if plan.revoke {
        forget_write_grants(&conn, &email)?;
    }
    let contacts_write = !plan.revoke && crate::contacts_accounts::write_granted(&conn, &email)?;
    drop(conn);
    state.mail.forget(&store::gmail_source_id(&email));
    mail::announce(&app);
    Ok(GoogleDisconnect {
        kept_for: plan.kept_for,
        calendar_write: false,
        contacts_write,
    })
}

/// Every Gmail account out of PM, when the person takes the Google client itself out: nothing of theirs
/// can sign in any more. Each sign-in goes before its row, and one that won't go keeps it.
pub(super) fn forget_all(conn: &rusqlite::Connection) -> Result<()> {
    for account in store::accounts(conn)? {
        if account.provider == store::Provider::Gmail {
            secrets::clear_google_token_for(&gmail::token_key(&account.owner))?;
            secrets::clear_google_client_for_account(&account.owner)?;
            store::unlink_gmail(conn, &account.owner)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_is_kept_without_both_permissions_or_of_another_account() {
        let both = google::mail_scopes();
        assert!(check(&both, false, None, Some("mia@example.org")).is_ok());
        assert!(check(
            &both,
            false,
            Some("mia@example.org"),
            Some("mia@example.org")
        )
        .is_ok());
        for less in [google::GMAIL_READ_SCOPE, google::GMAIL_LABELS_SCOPE, ""] {
            let said = check(less, false, None, None).unwrap_err().to_string();
            assert!(said.contains("both boxes"), "{said}");
        }
        // Filing takes all of its own.
        let all = google::mail_filing_scopes();
        assert!(check(&all, true, None, None).is_ok() && check(&all, false, None, None).is_ok());
        for one in all.split(' ').filter(|s| s.contains("/gmail.")) {
            let less = all.replace(one, "");
            let said = check(&less, true, None, None).unwrap_err().to_string();
            assert!(said.contains("all boxes"), "{one}: {said}");
        }
        let said = check(
            &both,
            false,
            Some("mia@example.org"),
            Some("ann@example.org"),
        )
        .unwrap_err()
        .to_string();
        assert!(said.contains("You chose mia@example.org"), "{said}");
    }

    /// The sign-in may read, and nothing else, until filing is turned on: then it may change labels and
    /// make them. No scope ever sends or deletes.
    #[test]
    fn mail_asks_google_for_reading_only_until_filing_is_on() {
        let mail = |asked: String| -> Vec<String> {
            asked
                .split(' ')
                .filter_map(|s| s.strip_prefix("https://www.googleapis.com/auth/"))
                .map(str::to_string)
                .collect()
        };
        let reading = [
            "gmail.messages.readonly",
            "gmail.labels.readonly",
            "userinfo.email",
        ];
        assert_eq!(mail(google::mail_scopes()), reading);
        assert_eq!(
            mail(google::mail_filing_scopes()),
            [
                &reading[..],
                &["gmail.messages.modify", "gmail.labels.create"]
            ]
            .concat()
        );
    }

    /// Reconnecting an account asks for what it had, and a new one is only read.
    #[test]
    fn an_account_that_files_is_reconnected_to_file() {
        let dir = tempfile::tempdir().unwrap();
        let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), key).unwrap();
        store::link_gmail(&conn, "mia@example.org", true).unwrap();
        store::link_gmail(&conn, "ann@example.org", false).unwrap();
        let files = |saved, known: Option<&str>| {
            files_already(&conn, saved, &known.map(str::to_string)).unwrap()
        };
        assert!(files(None, Some("mia@example.org")) && files(Some("mia@example.org"), None));
        assert!(!files(None, Some("ann@example.org")));
        assert!(!files(None, Some("new@example.org")) && !files(None, None));
        store::stop_filing(&conn, "gmail:mia@example.org").unwrap();
        assert!(!files(None, Some("mia@example.org")));
        // It is the same account still.
        let there = store::account(&conn, "gmail:mia@example.org")
            .unwrap()
            .unwrap();
        assert_eq!(there.sign_in.address, "mia@example.org");
    }

    /// `google_grant_users` finds the account by it, and must, or taking Mail out of an account that
    /// also has a calendar would cut that off.
    #[test]
    fn a_mail_row_is_known_as_a_use_of_the_account() {
        assert_eq!(google::MAIL_SERVICE, store::SERVICE);
    }

    #[test]
    fn both_commands_are_the_main_windows_and_the_owners() {
        let source = include_str!("mail_google.rs");
        let shipped = source.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let commands: Vec<&str> = shipped.split("#[tauri::command").skip(1).collect();
        assert_eq!(commands.len(), 2);
        for chunk in commands {
            let body = chunk.split_once("{\n").expect("a body").1;
            assert!(
                body.trim_start()
                    .starts_with("require_main_window(&window)?;\n    require_vault_owner(&app)?;"),
                "{chunk}"
            );
        }
    }
}
