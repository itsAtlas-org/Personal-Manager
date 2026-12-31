// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Mailboxes on a server the person names, for the Mail tab (#1500): find the server from an address, link
//! the mailbox with its password, and take it out again. The rules, and the network, are
//! [`crate::mail::server`]'s.
//!
//! Every command is the main window's and the vault owner's. The password crosses into Rust once, as the
//! argument of the link (`app_secret`, as Apple's is), and is never returned. No store guard is held across an
//! `.await`. An error names the server the person just typed, and nothing a server said.

use tauri::{AppHandle, Manager};

use crate::contacts_accounts::key_of;
use crate::error::{Error, Result};
use crate::mail::{self, server, store};
use crate::{oauth_loopback, secrets, AppState};

use super::shared::{store_unchanged, NewSignIn};
use super::vaults::require_vault_owner;

fn require_main_window(window: &tauri::Window) -> Result<()> {
    if super::shared::main_window_ok(window.label()) {
        return Ok(());
    }
    Err(Error::Other(
        "Mail accounts can only be changed in PM's main window.".into(),
    ))
}

/// The mail server behind an address, before any password: PM asks the address's own domain whether one is
/// there, and nobody else. A provider that can't be linked this way is an error that says what can be done.
#[tauri::command]
pub async fn find_mail_server(
    window: tauri::Window,
    app: AppHandle,
    address: String,
) -> Result<server::Found> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    server::find(&address).await
}

/// Link a mailbox, or sign in to it again, and read it in the background. The server is asked first, and
/// nothing is saved unless it takes the password and shows an inbox. `name` empty is the address itself.
/// Answers with the address.
#[tauri::command]
pub async fn link_server_mail(
    window: tauri::Window,
    app: AppHandle,
    address: String,
    server: String,
    name: String,
    app_secret: String,
) -> Result<String> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let wish = server::Wish::read(&address, &server, &name)?;
    let password = server::parse_password(&app_secret, &wish.place)?;
    let state = app.state::<AppState>();
    // The store the person linked from: a server can take a while to answer.
    let epoch = state.store_epoch();
    let moves = server::opens(&wish, &password).await?;
    store_unchanged(&state, epoch, "the mail server")?;
    let key = server::password_key(&wish.address);
    // Under the key's refresh lock to the end, so no Remove lands between the password and the row.
    let _refresh = oauth_loopback::refresh_lock(&key).await;
    let sign_in = NewSignIn::before_save(
        &*state.conn()?,
        &key,
        secrets::get_mail_server_secret_for,
        secrets::clear_mail_server_secret_for,
    )?;
    let sends_by = server::store_password(&wish, &password)?;
    let written = state.conn().and_then(|conn| {
        store_unchanged(&state, epoch, "the mail server")?;
        let (login, by) = (&wish.login, sends_by.as_ref());
        store::link_server(&conn, &wish.address, login, &wish.place, moves, by)
    });
    sign_in.settle(state.conn().ok().as_deref(), written)?;
    let source = store::server_source_id(&wish.address);
    state.mail.forget(&source);
    mail::announce(&app);
    mail::start(&app, Some(source));
    Ok(wish.address)
}

/// Take a mailbox out of PM: its password, and every mail PM has of it. The mailbox stays as it is.
#[tauri::command]
pub async fn unlink_server_mail(
    window: tauri::Window,
    app: AppHandle,
    address: String,
) -> Result<()> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let address = key_of(&address);
    let key = server::password_key(&address);
    let epoch = state.store_epoch();
    let _refresh = oauth_loopback::refresh_lock(&key).await;
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    // The password before the row: nothing but the row names it, so one that wouldn't go must keep it.
    secrets::clear_mail_server_secret_for(&key)?;
    store::unlink_server(&conn, &address)?;
    drop(conn);
    state.mail.forget(&store::server_source_id(&address));
    mail::announce(&app);
    Ok(())
}

/// The server for sending of a linked mailbox, as the person would type it. PM asks beside the server it reads
/// from and at the address's own domain, without the password. Nothing when none answers.
#[tauri::command]
pub async fn find_sending_server(
    window: tauri::Window,
    app: AppHandle,
    source_id: String,
) -> Result<Option<String>> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let account = store::account(&*app.state::<AppState>().conn()?, &source_id)?;
    let account =
        account.ok_or_else(|| Error::Other("This mail account isn't in PM any more.".into()))?;
    Ok(server::find_sending(&account).await)
}

/// Let PM send from a linked mailbox by `server`, which gets the mailbox's password. Asked first whether it
/// takes it, and nothing goes out. `let_mail_send` turns it off again.
#[tauri::command]
pub async fn let_server_send(
    window: tauri::Window,
    app: AppHandle,
    source_id: String,
    server: String,
) -> Result<()> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    mail::send::turn_on_for_server(&app, &source_id, &server).await?;
    mail::announce(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    /// Each command is the main window's and the vault owner's before anything else, and one takes the
    /// password, by the name that keeps it out of logs.
    #[test]
    fn every_command_is_the_owners_and_one_takes_the_password() {
        let source = include_str!("mail_server.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let commands: Vec<&str> = shipped.split("#[tauri::command]").skip(1).collect();
        assert_eq!(commands.len(), 5);
        for chunk in &commands {
            let body = chunk.split_once("{\n").expect("a body").1;
            assert!(
                body.trim_start()
                    .starts_with("require_main_window(&window)?;\n    require_vault_owner(&app)?;"),
                "{chunk}"
            );
        }
        let takes: Vec<_> = commands
            .iter()
            .filter(|c| c.contains("app_secret: String"))
            .collect();
        assert_eq!(takes.len(), 1);
        assert!(takes[0].contains("fn link_server_mail("));
        // Asked before anything is kept.
        let at = |what: &str| takes[0].find(what).unwrap();
        assert!(at("server::opens(") < at("server::store_password("));
        assert!(at("server::store_password(") < at("store::link_server("));
    }
}
