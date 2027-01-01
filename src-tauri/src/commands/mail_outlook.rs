// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Microsoft accounts for the Mail tab: link one, let PM file its mail, send from it or make rules in it, and
//! take it out again. The reading is [`crate::mail::outlook`]'s.
//!
//! **Its own sign-in.** Mail asks Microsoft to read mail and nothing else until the person turns filing or
//! sending on or has a rule run in Outlook, which asks for that too, or turns everything on, and keeps that sign-in under a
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

use super::shared::{only_new, store_unchanged, NewSignIn};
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

/// The same for filing.
fn may_not_file() -> Error {
    Error::Other(
        "Microsoft didn't give PM permission to move your mail, so nothing changed. If this is a work or \
         school account, its admin may have to approve your Microsoft app for Mail.ReadWrite first."
            .into(),
    )
}

/// And for sending.
fn may_not_send() -> Error {
    Error::Other(
        "Microsoft didn't give PM permission to send, so nothing changed. If this is a work or school \
         account, its admin may have to approve your Microsoft app for Mail.Send first."
            .into(),
    )
}

/// And for rules that run in Outlook.
fn no_rules() -> Error {
    Error::Other(
        "Microsoft didn't give PM permission to make rules, so nothing changed. If this is a work or school \
         account, its admin may have to approve your Microsoft app for MailboxSettings.ReadWrite first."
            .into(),
    )
}

/// What the person lets PM do with an account, beside reading it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Lets {
    file: bool,
    send: bool,
    rules: bool,
}

/// What the sign-in page's own refusals come to in PM. The rest is said as it always was.
fn said_no(e: Error, lets: Lets) -> Error {
    let words = e.to_string();
    let refused = ["access_denied", "consent_required", "admin_consent"];
    if refused.iter().any(|r| words.contains(r)) {
        return match lets {
            Lets { rules: true, .. } => no_rules(),
            Lets { send: true, .. } => may_not_send(),
            Lets { file: true, .. } => may_not_file(),
            _ => not_allowed(),
        };
    }
    e
}

/// Whether Microsoft gave what the Mail tab needs. An answer that doesn't say is settled by asking for the
/// inbox ([`outlook::opens`]).
fn check(granted: Option<&str>, lets: Lets) -> Result<()> {
    match granted {
        Some(g) if lets.file && !microsoft::scope_set_has(g, microsoft::MAIL_FILES) => {
            Err(may_not_file())
        }
        // Who may change mail may read it, and Microsoft may name only the one that was asked for.
        Some(g)
            if !microsoft::scope_set_has(g, "Mail.Read")
                && !microsoft::scope_set_has(g, microsoft::MAIL_FILES) =>
        {
            Err(not_allowed())
        }
        Some(g) if lets.send && !microsoft::scope_set_has(g, "Mail.Send") => Err(may_not_send()),
        Some(g) if lets.rules && !microsoft::scope_set_has(g, "MailboxSettings.ReadWrite") => {
            Err(no_rules())
        }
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
/// again. `filing` lets PM move its mail, `sending` turns sending on for it, and `rules` lets rules run in
/// Outlook: Microsoft is asked for that too, as it is each time an account where it is on is reconnected. `adding` refuses an account that is linked already.
/// Answers with the address.
#[tauri::command]
pub async fn link_outlook_mail(
    window: tauri::Window,
    app: AppHandle,
    reconnect: Option<String>,
    filing: Option<bool>,
    sending: Option<bool>,
    rules: Option<bool>,
    adding: Option<bool>,
) -> Result<String> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let known = reconnect.map(|e| key_of(&e)).filter(|e| !e.is_empty());
    let more = Lets {
        file: filing == Some(true),
        send: sending == Some(true),
        rules: rules == Some(true),
    };
    link(&app, known, more, adding == Some(true), None).await
}

/// Link the mail of an account from Mail's part of a page that asked for everything
/// (`commands::everything`): nobody is asked again, and filing, sending and rules are on.
pub(super) async fn link_part(app: &AppHandle, part: microsoft::Token) -> Result<String> {
    let all = Lets {
        file: true,
        send: true,
        rules: true,
    };
    link(app, None, all, false, Some(part)).await
}

/// [`link_outlook_mail`] once the window and the owner are checked. `more` is what to turn on beside what is
/// on already.
async fn link(
    app: &AppHandle,
    known: Option<String>,
    more: Lets,
    adding: bool,
    part: Option<microsoft::Token>,
) -> Result<String> {
    let state = app.state::<AppState>();
    // The store the person linked from: Microsoft's page can stay open for minutes.
    let epoch = state.store_epoch();
    let mut lets = lets_already(&*state.conn()?, known.as_deref())?;
    lets.file |= more.file;
    lets.send |= more.send;
    lets.rules |= more.rules;
    let token = match part {
        Some(part) => part,
        None => {
            let scope = microsoft::mail_scope_for(lets.file, lets.send, lets.rules);
            microsoft::run_consent(app, &scope, LABEL)
                .await
                .map_err(|e| said_no(e, lets))?
        }
    };
    check(token.scope.as_deref(), lets)?;
    let (address, _) = microsoft::me(&token).await?;
    let email = key_of(&address);
    check_account(known.as_deref(), &email)?;
    outlook::opens(&token).await.map_err(|e| match e {
        mail::imap::MailError::SignedOut => not_allowed(),
        e => e.into(),
    })?;

    // Before the keychain write: nothing is kept for a store that is gone.
    store_unchanged(&state, epoch, "Microsoft")?;
    only_new(
        adding,
        || Ok(store::account(&*state.conn()?, &store::outlook_source_id(&email))?.is_some()),
        &email,
        "Microsoft",
    )?;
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
        store::link_outlook(&conn, &email, lets.file, lets.send)?;
        store::let_rules(&conn, &store::outlook_source_id(&email), lets.rules)
    }
    .await;
    sign_in.settle_locked(&state, written).await?;
    let source = store::outlook_source_id(&email);
    state.mail.forget(&source);
    mail::announce(app);
    mail::start(app, Some(source));
    Ok(email)
}

/// What is on for the account that is meant.
fn lets_already(conn: &rusqlite::Connection, known: Option<&str>) -> Result<Lets> {
    let Some(email) = known else {
        return Ok(Lets::default());
    };
    let account = store::account(conn, &store::outlook_source_id(email))?;
    Ok(account.map_or(Lets::default(), |a| Lets {
        file: a.sign_in.files,
        send: a.sign_in.sends,
        rules: a.sign_in.rules,
    }))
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

    const READS: Lets = Lets {
        file: false,
        send: false,
        rules: false,
    };
    const ALL: Lets = Lets {
        file: true,
        send: true,
        rules: true,
    };

    #[test]
    fn nothing_is_kept_without_the_permission_or_of_another_account() {
        assert!(check(
            Some("https://graph.microsoft.com/Mail.Read User.Read"),
            READS
        )
        .is_ok());
        assert!(check(None, ALL).is_ok());
        assert!(check(
            Some("mail.readwrite Mail.Send mailboxsettings.readwrite"),
            ALL
        )
        .is_ok());
        for (granted, says) in [
            (
                "Mail.Read Mail.Send MailboxSettings.ReadWrite",
                "permission to move your mail",
            ),
            (
                "Mail.ReadWrite MailboxSettings.ReadWrite",
                "permission to send",
            ),
            ("Mail.ReadWrite Mail.Send", "permission to make rules"),
            (
                "Mail.ReadWrite Mail.Send MailboxSettings.Read",
                "permission to make rules",
            ),
        ] {
            let said = check(Some(granted), ALL).unwrap_err().to_string();
            assert!(said.contains(says), "{said}");
        }
        for less in ["", "User.Read", "Mail.ReadBasic"] {
            let said = check(Some(less), READS).unwrap_err().to_string();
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
        let said = |words: &str| said_no(Error::Other(words.into()), READS).to_string();
        assert!(said("Microsoft sign-in was declined: access_denied").contains("admin"));
        assert_eq!(said("Timed out waiting."), "Timed out waiting.");
    }

    /// The sign-in may read, and nothing else until filing, sending or rules are turned on: until then no scope
    /// changes or deletes a mail.
    #[test]
    fn mail_asks_microsoft_for_reading_only_until_more_is_turned_on() {
        let end = "offline_access User.Read";
        for (file, send, rules, asks) in [
            (false, false, false, "Mail.Read"),
            (true, false, false, "Mail.ReadWrite"),
            (false, true, false, "Mail.Read Mail.Send"),
            (false, false, true, "Mail.Read MailboxSettings.ReadWrite"),
            (
                true,
                true,
                true,
                "Mail.ReadWrite Mail.Send MailboxSettings.ReadWrite",
            ),
        ] {
            let asked = microsoft::mail_scope_for(file, send, rules);
            assert_eq!(asked, format!("{asks} {end}"));
        }
        let (_dir, conn) = super::super::shared::temp_db();
        store::link_outlook(&conn, "mia@example.org", true, true).unwrap();
        store::link_outlook(&conn, "ann@example.org", false, false).unwrap();
        store::let_rules(&conn, "outlookmail:mia@example.org", true).unwrap();
        let on = |known| lets_already(&conn, known).unwrap();
        assert_eq!(on(Some("mia@example.org")), ALL);
        assert_eq!((on(Some("ann@example.org")), on(None)), (READS, READS));
        // Refused once, it isn't asked for again by a mere reconnect.
        store::stop_filing(&conn, "outlookmail:mia@example.org").unwrap();
        assert!(!on(Some("mia@example.org")).file && on(Some("mia@example.org")).send);
    }

    /// Taking the Microsoft client out takes the mailboxes with it, each sign-in first, and leaves other
    /// providers' mail and Microsoft's other services alone.
    #[test]
    fn without_the_client_no_mailbox_is_left() {
        let (_dir, conn) = super::super::shared::temp_db();
        store::link_outlook(&conn, "Mia@Example.org", false, false).unwrap();
        store::link_outlook(&conn, "ann@example.org", false, false).unwrap();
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
    fn it_asks_whether_the_account_is_new_before_it_saves() {
        crate::commands::shared::asks_before_it_saves(
            include_str!("mail_outlook.rs"),
            "async fn link(",
        );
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
