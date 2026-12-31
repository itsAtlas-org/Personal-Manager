// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Google accounts for the Mail tab: link one, let PM file its mail, send from it or make rules in it, and
//! take it out again. The reading is [`crate::mail::gmail`]'s, the filing [`crate::mail::filing`]'s, the
//! sending [`crate::mail::send`]'s and the rules [`crate::mail::provider_rules`]'s.
//!
//! **Its own sign-in.** Mail asks Google for two things only, to read mail and to read the names of the
//! labels. Turning filing on asks for two more, to change which labels a mail wears and to make a label,
//! turning sending on for one, to send, and a rule that runs in Gmail for one, to make and delete filters.
//! A person who turns everything on is asked for all of them at once.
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
    forget_write_grants, google_grant_token_keys, google_grant_users, only_new, own_client,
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

/// What the person lets PM do with an account, beside reading it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Lets {
    file: bool,
    send: bool,
    rules: bool,
}

impl Lets {
    /// All that a sign-in with these permissions may do.
    fn of(granted: &str) -> Self {
        let has = |scope| google::scope_set_has(granted, scope);
        Lets {
            file: has(google::GMAIL_MODIFY_SCOPE) && has(google::GMAIL_NEW_LABEL_SCOPE),
            send: has(google::GMAIL_SEND_SCOPE),
            rules: has(google::GMAIL_FILTERS_SCOPE),
        }
    }
}

/// Google's screen has a box for each permission, and one of them was left empty.
fn unticked(lets: Lets) -> Error {
    let more = [
        (lets.file, "change its labels"),
        (lets.send, "send"),
        (lets.rules, "make filters"),
    ];
    let more: Vec<&str> = more.iter().filter(|(on, _)| *on).map(|(_, w)| *w).collect();
    let (what, boxes) = match more.split_last() {
        None => ("read your mail and its labels".to_string(), "both boxes"),
        Some((last, [])) => (format!("read your mail and to {last}"), "all boxes"),
        Some((last, rest)) => (
            format!("read your mail, {} and {last}", rest.join(", ")),
            "all boxes",
        ),
    };
    Error::Other(format!(
        "Google didn't give PM permission to {what}, so nothing changed. Try again and leave {boxes} ticked."
    ))
}

/// Whether Google gave what the Mail tab needs, and what filing, sending and rules do (`lets`), and to the
/// account that was meant.
fn check(
    granted: &str,
    lets: Lets,
    expected: Option<&str>,
    signed_in_as: Option<&str>,
) -> Result<()> {
    let has = |scope: &&str| google::scope_set_has(granted, scope);
    let reads = [google::GMAIL_READ_SCOPE, google::GMAIL_LABELS_SCOPE];
    let files = [google::GMAIL_MODIFY_SCOPE, google::GMAIL_NEW_LABEL_SCOPE];
    let sends = [google::GMAIL_SEND_SCOPE];
    let rules = [google::GMAIL_FILTERS_SCOPE];
    if !reads.iter().all(has)
        || (lets.file && !files.iter().all(has))
        || (lets.send && !sends.iter().all(has))
        || (lets.rules && !rules.iter().all(has))
    {
        return Err(unticked(lets));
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
/// `filing` turns filing on for `reconnect`, `sending` sending, and `rules` lets rules run in Gmail: Google
/// is asked whether PM may change labels too, send, or make filters. An account where one is on is asked the
/// same when it is reconnected. `adding` refuses an account that is linked already.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn link_google_mail(
    window: tauri::Window,
    app: AppHandle,
    reconnect: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
    project_of: Option<String>,
    filing: Option<bool>,
    sending: Option<bool>,
    rules: Option<bool>,
    adding: Option<bool>,
) -> Result<String> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let own = own_client(client_id, client_secret)?;
    let saved = saved_project_account(project_of);
    let known = reconnect.map(|e| key_of(&e)).filter(|e| !e.is_empty());
    let more = Lets {
        file: filing == Some(true),
        send: sending == Some(true),
        rules: rules == Some(true),
    };
    link(&app, own, saved, known, more, adding == Some(true), None).await
}

/// [`link_google_mail`] once the window and the owner are checked. `more` is what to turn on beside what is
/// on already. `part` is Mail's part of a page that asked for everything (`commands::everything`): nobody is
/// asked again, and what it may do is on.
async fn link(
    app: &AppHandle,
    own: Option<(String, String)>,
    saved: Option<String>,
    known: Option<String>,
    more: Lets,
    adding: bool,
    part: Option<google::Token>,
) -> Result<String> {
    let state = app.state::<AppState>();
    // The store the person linked from: Google's page can stay open for minutes.
    let epoch = state.store_epoch();
    let lets = match &part {
        Some(part) => Lets::of(part.scope.as_deref().unwrap_or_default()),
        None => {
            let on = lets_already(&*state.conn()?, saved.as_deref(), &known)?;
            Lets {
                file: on.file || more.file,
                send: on.send || more.send,
                rules: on.rules || more.rules,
            }
        }
    };
    let scopes = google::mail_scopes_for(lets.file, lets.send, lets.rules);
    let token = match (part, &own, &saved, &known) {
        (Some(part), ..) => part,
        (None, Some((id, secret)), ..) => {
            google::run_consent_with_client(app, &scopes, LABEL, id.clone(), secret.clone()).await?
        }
        (None, None, Some(email), _) => {
            google::run_consent_with_saved_project(app, email, &scopes, LABEL).await?
        }
        (None, None, None, Some(email)) => {
            let key = gmail::token_key(email);
            google::run_consent_for_key(app, &key, email, &scopes, LABEL).await?
        }
        (None, None, None, None) => google::run_consent(app, &scopes, LABEL).await?,
    };
    let granted = token.scope.clone().unwrap_or_default();
    check(&granted, lets, None, None)?;
    let email = fetch_signed_in_address(&token).await?;
    let expected = saved.as_deref().map(key_of).or(known);
    check(&granted, lets, expected.as_deref(), Some(&email))?;

    // Before any keychain write: nothing is kept for a store that is gone.
    store_unchanged(&state, epoch, "Google")?;
    only_new(
        adding,
        || Ok(store::account(&*state.conn()?, &store::gmail_source_id(&email))?.is_some()),
        &email,
        "Google",
    )?;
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
        store::link_gmail(&conn, &email, lets.file, lets.send)?;
        store::let_rules(&conn, &store::gmail_source_id(&email), lets.rules)
    }
    .await;
    sign_in.settle_locked(&state, written).await?;
    let source = store::gmail_source_id(&email);
    state.mail.forget(&source);
    mail::announce(app);
    mail::start(app, Some(source));
    Ok(email)
}

/// Link the mail of an account from Mail's part of a page that asked for everything.
pub(super) async fn link_part(
    app: &AppHandle,
    own: Option<(String, String)>,
    part: google::Token,
) -> Result<String> {
    link(app, own, None, None, Lets::default(), false, Some(part)).await
}

/// What is on for the account that is meant.
fn lets_already(
    conn: &rusqlite::Connection,
    saved: Option<&str>,
    known: &Option<String>,
) -> Result<Lets> {
    let Some(email) = known.as_deref().or(saved) else {
        return Ok(Lets::default());
    };
    let account = store::account(conn, &store::gmail_source_id(email))?;
    Ok(account.map_or(Lets::default(), |a| Lets {
        file: a.sign_in.files,
        send: a.sign_in.sends,
        rules: a.sign_in.rules,
    }))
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

    const READS: Lets = Lets {
        file: false,
        send: false,
        rules: false,
    };
    const fn which(file: bool, send: bool, rules: bool) -> Lets {
        Lets { file, send, rules }
    }
    /// Everything a person can turn on, in every mixture.
    fn every() -> impl Iterator<Item = Lets> {
        (0..8).map(|n| which(n & 1 != 0, n & 2 != 0, n & 4 != 0))
    }

    #[test]
    fn nothing_is_kept_without_every_permission_or_of_another_account() {
        let both = google::mail_scopes();
        let (mia, ann) = (Some("mia@example.org"), Some("ann@example.org"));
        assert!(check(&both, READS, None, mia).is_ok());
        assert!(check(&both, READS, mia, mia).is_ok());
        for less in [google::GMAIL_READ_SCOPE, google::GMAIL_LABELS_SCOPE, ""] {
            let said = check(less, READS, None, None).unwrap_err().to_string();
            assert!(said.contains("both boxes"));
        }
        // Filing, sending and rules take all of their own.
        for lets in every() {
            let all = google::mail_scopes_for(lets.file, lets.send, lets.rules);
            // What a page for everything gave is what is on.
            assert_eq!(Lets::of(&all), lets);
            assert!(check(&all, lets, None, None).is_ok());
            assert!(check(&all, READS, None, None).is_ok());
            for one in all.split(' ').filter(|s| s.contains("/gmail.")) {
                let less: Vec<&str> = all.split(' ').filter(|s| *s != one).collect();
                let said = check(&less.join(" "), lets, None, None).unwrap_err();
                assert!(said.to_string().contains("nothing changed"));
            }
        }
        let said = check(&both, READS, mia, ann).unwrap_err().to_string();
        assert!(said.contains("You chose mia@example.org"));
    }

    /// The sign-in may read, and nothing else, until filing, sending or rules are turned on: then it may
    /// change labels and make them, send, or make and delete filters. No scope ever deletes a mail.
    #[test]
    fn mail_asks_google_for_reading_only_until_more_is_turned_on() {
        let reading = [
            "gmail.messages.readonly",
            "gmail.labels.readonly",
            "userinfo.email",
        ];
        for lets in every() {
            let asked = google::mail_scopes_for(lets.file, lets.send, lets.rules);
            let asked: Vec<&str> = asked
                .split(' ')
                .filter_map(|s| s.strip_prefix("https://www.googleapis.com/auth/"))
                .collect();
            let mut meant = reading.to_vec();
            if lets.file {
                meant.extend(["gmail.messages.modify", "gmail.labels.create"]);
            }
            if lets.send {
                meant.push("gmail.send");
            }
            if lets.rules {
                meant.push("gmail.settings.filters");
            }
            assert_eq!(asked, meant);
        }
    }

    /// Reconnecting an account asks for what it had, and a new one is only read.
    #[test]
    fn an_account_is_reconnected_for_what_it_did() {
        let dir = tempfile::tempdir().unwrap();
        let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), key).unwrap();
        store::link_gmail(&conn, "mia@example.org", true, true).unwrap();
        store::link_gmail(&conn, "ann@example.org", false, false).unwrap();
        store::let_rules(&conn, "gmail:mia@example.org", true).unwrap();
        let lets = |saved, known: Option<&str>| {
            lets_already(&conn, saved, &known.map(str::to_string)).unwrap()
        };
        assert_eq!(lets(None, Some("mia@example.org")), which(true, true, true));
        assert_eq!(lets(Some("mia@example.org"), None), which(true, true, true));
        assert_eq!(lets(None, Some("ann@example.org")), READS);
        assert_eq!(
            (lets(None, Some("new@example.org")), lets(None, None)),
            (READS, READS)
        );
        store::stop_filing(&conn, "gmail:mia@example.org").unwrap();
        assert_eq!(
            lets(None, Some("mia@example.org")),
            which(false, true, true)
        );
        store::let_send(&conn, "gmail:mia@example.org", false).unwrap();
        store::let_rules(&conn, "gmail:mia@example.org", false).unwrap();
        assert_eq!(lets(None, Some("mia@example.org")), READS);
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
    fn it_asks_whether_the_account_is_new_before_it_saves() {
        crate::commands::shared::asks_before_it_saves(
            include_str!("mail_google.rs"),
            "async fn link(",
        );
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
