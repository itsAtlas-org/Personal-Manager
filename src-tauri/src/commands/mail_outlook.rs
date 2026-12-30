// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Microsoft accounts for the Mail tab: link one, and take it out again. The reading is
//! [`crate::mail::outlook`]'s.
//!
//! **Its own sign-in.** Mail asks Microsoft to read mail and nothing else until the person turns sending on,
//! which asks for that too, and keeps that sign-in under a
//! key of its own, apart from OneDrive's and Calendar's. Microsoft has no way for PM to take a permission
//! back: taking Mail out deletes the sign-in here, and the person can remove PM's app at Microsoft.
//!
//! Every command is the main window's and the vault owner's. No store guard is held across an `.await`,
//! and errors are fixed words: the one address one can name is the person's own account.

use tauri::{AppHandle, Manager};

use crate::contacts_accounts::key_of;
use crate::error::{Error, Result};
use crate::mail::{self, outlook, store};
use crate::{microsoft, oauth_loopback, secrets, AppState};

use super::shared::{store_unchanged, NewSignIn};
use super::vaults::require_vault_owner;

const LABEL: &str = "Outlook mail";

fn require_main_window(window: &tauri::Window) -> Result<()> {
    if super::shared::main_window_ok(window.label()) {
        return Ok(());
    }
    Err(Error::Other(
        "Mail accounts can only be changed in PM's main window.".into(),
    ))
}

/// Microsoft sent the person back without a permission. For a work account that is most often because the
/// organisation lets only its admin allow an app that reads mail.
fn not_allowed() -> Error {
    Error::Other(
        "Microsoft didn't give PM permission to read your mail, so nothing changed. If this is a work or \
         school account, its admin may have to approve your Microsoft app for Mail.Read first."
            .into(),
    )
}

/// The same for sending.
fn may_not_send() -> Error {
    Error::Other(
        "Microsoft didn't give PM permission to send, so nothing changed. If this is a work or school \
         account, its admin may have to approve your Microsoft app for Mail.Send first."
            .into(),
    )
}

/// What the sign-in page's own refusals come to in PM. The rest is said as it always was.
fn said_no(e: Error, sending: bool) -> Error {
    let words = e.to_string();
    let refused = ["access_denied", "consent_required", "admin_consent"];
    if refused.iter().any(|r| words.contains(r)) {
        return if sending {
            may_not_send()
        } else {
            not_allowed()
        };
    }
    e
}

/// Whether Microsoft gave what the Mail tab needs. An answer that doesn't say is settled by asking for the
/// inbox ([`outlook::opens`]).
fn check(granted: Option<&str>, sending: bool) -> Result<()> {
    match granted {
        Some(g) if !microsoft::scope_set_has(g, "Mail.Read") => Err(not_allowed()),
        Some(g) if sending && !microsoft::scope_set_has(g, "Mail.Send") => Err(may_not_send()),
        _ => Ok(()),
    }
}

fn check_account(meant: Option<&str>, is: &str) -> Result<()> {
    match meant {
        Some(meant) if meant != is => Err(Error::Other(format!(
            "You chose {meant} but signed in as {is}. Pick the same account on Microsoft's page. PM didn't \
             keep the {is} sign-in."
        ))),
        _ => Ok(()),
    }
}

/// Link a Microsoft account's mail, and read it in the background. `reconnect` is the account to sign in
/// again. `sending` turns sending on for it: Microsoft is asked for that too, as it is each time an account
/// where it is on is reconnected. Answers with the address.
#[tauri::command]
pub async fn link_outlook_mail(
    window: tauri::Window,
    app: AppHandle,
    reconnect: Option<String>,
    sending: Option<bool>,
) -> Result<String> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let known = reconnect.map(|e| key_of(&e)).filter(|e| !e.is_empty());
    let state = app.state::<AppState>();
    // The store the person linked from: Microsoft's page can stay open for minutes.
    let epoch = state.store_epoch();
    let sending = sending == Some(true) || sends_already(&*state.conn()?, known.as_deref())?;
    let scope = if sending {
        microsoft::MAIL_SEND_SCOPE
    } else {
        microsoft::MAIL_SCOPE
    };
    let token = microsoft::run_consent(&app, scope, LABEL)
        .await
        .map_err(|e| said_no(e, sending))?;
    check(token.scope.as_deref(), sending)?;
    let (address, _) = microsoft::me(&token).await?;
    let email = key_of(&address);
    check_account(known.as_deref(), &email)?;
    outlook::opens(&token).await.map_err(|e| match e {
        mail::imap::MailError::SignedOut => not_allowed(),
        e => e.into(),
    })?;

    // Before the keychain write: nothing is kept for a store that is gone.
    store_unchanged(&state, epoch, "Microsoft")?;
    let token_key = outlook::token_key(&email);
    let sign_in = NewSignIn::before_save(
        &*state.conn()?,
        &token_key,
        secrets::get_microsoft_token_for,
        secrets::clear_microsoft_token_for,
    )?;
    microsoft::save_consented_token(&token_key, &token).await?;
    let written = async {
        // The key's refresh lock, then the store's: no Remove can land between the check that the
        // sign-in is still saved and the row.
        let _refresh = oauth_loopback::refresh_lock(&token_key).await;
        let conn = state.conn()?;
        store_unchanged(&state, epoch, "Microsoft")?;
        microsoft::require_sign_in(&token_key)?;
        store::link_outlook(&conn, &email, sending)
    }
    .await;
    sign_in.settle_locked(&state, written).await?;
    let source = store::outlook_source_id(&email);
    state.mail.forget(&source);
    mail::announce(&app);
    mail::start(&app, Some(source));
    Ok(email)
}

fn sends_already(conn: &rusqlite::Connection, known: Option<&str>) -> Result<bool> {
    let Some(email) = known else {
        return Ok(false);
    };
    let account = store::account(conn, &store::outlook_source_id(email))?;
    Ok(account.is_some_and(|a| a.sign_in.sends))
}

/// Take an account's mail out of PM: its sign-in, and every mail PM has of it. The mailbox stays as it is.
#[tauri::command]
pub async fn unlink_outlook_mail(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<()> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let email = key_of(&email);
    let token_key = outlook::token_key(&email);
    let epoch = state.store_epoch();
    // Held to the end, so a refresh in flight can't save its sign-in back after it was deleted.
    let _refresh = oauth_loopback::refresh_lock(&token_key).await;
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    // The sign-in before the row: nothing but the row names it, so one that wouldn't go must keep it.
    secrets::clear_microsoft_token_for(&token_key)?;
    store::unlink_outlook(&conn, &email)?;
    drop(conn);
    state.mail.forget(&store::outlook_source_id(&email));
    mail::announce(&app);
    Ok(())
}

/// Every Outlook mailbox out of PM, when the person takes the Microsoft client itself out: none of them
/// can sign in any more. Each sign-in goes before its row, and one that won't go keeps it.
pub(super) fn forget_all(
    conn: &rusqlite::Connection,
    mut forget_token: impl FnMut(&str) -> Result<()>,
) -> Result<()> {
    for account in store::accounts(conn)? {
        if account.provider == store::Provider::Outlook {
            forget_token(&outlook::token_key(&account.owner))?;
            store::unlink_outlook(conn, &account.owner)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_is_kept_without_the_permission_or_of_another_account() {
        assert!(check(
            Some("https://graph.microsoft.com/Mail.Read User.Read"),
            false
        )
        .is_ok());
        assert!(check(None, true).is_ok());
        assert!(check(Some("mail.read Mail.Send"), true).is_ok());
        let said = check(Some("Mail.Read User.Read"), true)
            .unwrap_err()
            .to_string();
        assert!(said.contains("permission to send"), "{said}");
        for less in ["", "User.Read", "Mail.ReadBasic"] {
            let said = check(Some(less), false).unwrap_err().to_string();
            assert!(said.contains("admin may have to approve"), "{said}");
        }
        assert!(check_account(None, "mia@example.org").is_ok());
        assert!(check_account(Some("mia@example.org"), "mia@example.org").is_ok());
        let said = check_account(Some("mia@example.org"), "ann@example.org")
            .unwrap_err()
            .to_string();
        assert!(said.contains("You chose mia@example.org"), "{said}");
    }

    #[test]
    fn a_no_on_microsofts_page_says_who_may_have_to_say_yes() {
        let said = |words: &str| said_no(Error::Other(words.into()), false).to_string();
        assert!(said("Microsoft sign-in was declined: access_denied").contains("admin"));
        assert_eq!(said("Timed out waiting."), "Timed out waiting.");
    }

    /// The sign-in may read, and nothing else until sending is turned on: no scope changes or deletes.
    #[test]
    fn mail_asks_microsoft_for_reading_only_until_sending_is_on() {
        assert_eq!(microsoft::MAIL_SCOPE, "Mail.Read offline_access User.Read");
        assert_eq!(
            microsoft::MAIL_SEND_SCOPE,
            "Mail.Read Mail.Send offline_access User.Read"
        );
        let (_dir, conn) = super::super::shared::temp_db();
        store::link_outlook(&conn, "mia@example.org", true).unwrap();
        store::link_outlook(&conn, "ann@example.org", false).unwrap();
        let on = |known| sends_already(&conn, known).unwrap();
        assert!(on(Some("mia@example.org")) && !on(Some("ann@example.org")) && !on(None));
    }

    /// Taking the Microsoft client out takes the mailboxes with it, each sign-in first, and leaves other
    /// providers' mail and Microsoft's other services alone.
    #[test]
    fn without_the_client_no_mailbox_is_left() {
        let (_dir, conn) = super::super::shared::temp_db();
        store::link_outlook(&conn, "Mia@Example.org", false).unwrap();
        store::link_outlook(&conn, "ann@example.org", false).unwrap();
        store::link_gmail(&conn, "mia@example.org", false, false).unwrap();
        crate::calendar::upsert_source(
            &conn,
            "outlook:mia@example.org",
            "microsoft",
            Some("mia@example.org"),
            "Mia",
        )
        .unwrap();
        // One that won't go keeps its row, and the ones after it.
        let stuck = forget_all(&conn, |_| Err(Error::Other("locked".into())));
        assert!(stuck.is_err());
        assert_eq!(store::accounts(&conn).unwrap().len(), 3);
        let mut gone = Vec::new();
        forget_all(&conn, |key| {
            gone.push(key.to_string());
            Ok(())
        })
        .unwrap();
        gone.sort();
        assert_eq!(
            gone,
            [
                "microsoft_oauth_token_mail::ann@example.org",
                "microsoft_oauth_token_mail::mia@example.org"
            ]
        );
        let left = store::accounts(&conn).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].provider, store::Provider::Gmail);
        assert_eq!(
            crate::calendar::list_sources(&conn, Some("microsoft"))
                .unwrap()
                .len(),
            1
        );
    }

    /// As every other connect (`commands::shared`): what a failed one saved can be taken back, and the row
    /// is written only while the sign-in is still there.
    #[test]
    fn a_link_that_fails_leaves_no_sign_in() {
        let mut rest = include_str!("mail_outlook.rs");
        for step in [
            "pub async fn link_outlook_mail(",
            "outlook::opens(&token)",
            "store_unchanged(&state, epoch",
            "NewSignIn::before_save(",
            "microsoft::save_consented_token(",
            "refresh_lock(&token_key).await;",
            "let conn = state.conn()?;",
            "microsoft::require_sign_in(&token_key)?;",
            "store::link_outlook(",
            "sign_in.settle_locked(&state, written)",
        ] {
            let at = rest.find(step).unwrap_or_else(|| panic!("{step}"));
            rest = &rest[at + step.len()..];
        }
    }

    #[test]
    fn both_commands_are_the_main_windows_and_the_owners() {
        let source = include_str!("mail_outlook.rs");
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
