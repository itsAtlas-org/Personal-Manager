// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Mail tab: what is in the linked mailboxes, one mail, and a look for new mail. Thin commands over
//! [`crate::mail`], which owns the rules. Linking an account is in `commands::icloud`, with the rest of
//! what an Apple account can do, and in `commands::mail_google` and `commands::mail_outlook`.
//!
//! **Every command belongs to the main window and the vault's owner.** A mailbox is one person's, also
//! where the vault is shared, so somebody who joined it gets no mail from any of these. Nothing here
//! changes a mailbox or sends: that is `commands::mail_filing` and `commands::mail_send` (INVARIANTS.md
//! I-47).

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::mail::store::{self, FolderRow, Lists, Mail, MailRow, Page, Provider, Tag, Wanted};
use crate::mail::{self, filed, read_marks, Live};
use crate::AppState;

use super::mail_filing::not_too_many;
use super::shared::main_window_ok;
use super::vaults::owns_vault;

/// The guard every mail command opens with.
pub(super) fn require_own_mail(window: &tauri::Window, app: &AppHandle) -> Result<()> {
    if !main_window_ok(window.label()) {
        return Err(Error::Other(
            "Mail can only be read in PM's main window.".into(),
        ));
    }
    if !owns_vault(app) {
        return Err(Error::Other(
            "Mail in a shared vault is only for the vault's owner.".into(),
        ));
    }
    Ok(())
}

/// A linked mailbox, as the Mail tab lists it.
#[derive(Debug, Serialize)]
pub struct MailAccount {
    pub source_id: String,
    pub provider: Provider,
    /// The Apple ID, or the address of any other account, whose sign-in opens it.
    pub owner: String,
    /// Where a mailbox at any other provider is, for signing in to it again.
    pub server: Option<ItsServer>,
    pub address: String,
    pub folders: Vec<FolderRow>,
    pub last_synced_at: Option<String>,
    /// PM has no sign-in for it, or the one it has was refused.
    pub needs_reconnect: bool,
    /// Mail in it can be moved to a folder from PM.
    pub can_file: bool,
    /// It can be told that a mail was read in PM, or marked unread.
    pub can_mark: bool,
    /// The person lets PM send from it.
    pub can_send: bool,
    /// They let PM make rules that run at its provider.
    pub can_rule: bool,
    /// Whether the assistant may read its mail. Nothing until they were asked.
    pub assistant: Option<bool>,
    pub live: Live,
}

#[derive(Debug, Serialize)]
pub struct ItsServer {
    /// As the person would type it.
    pub place: String,
    /// The user name.
    pub name: String,
}

/// The linked mailboxes with their folders and what PM is doing with each. No network.
#[tauri::command]
pub async fn mail_overview(window: tauri::Window, app: AppHandle) -> Result<Vec<MailAccount>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let (epoch, accounts, mut folders) = {
        let conn = state.conn()?;
        (
            state.store_epoch(),
            store::accounts(&conn)?,
            store::folder_rows(&conn)?,
        )
    };
    Ok(accounts
        .into_iter()
        .map(|a| MailAccount {
            folders: folders.remove(&a.source_id).unwrap_or_default(),
            // The keychain after the guard is released: it can wait on an unlock prompt.
            needs_reconnect: a.refused || !mail::may_sign_in(&a),
            live: state.mail.live(&a.source_id, epoch),
            can_file: filed::can_file(&a),
            can_mark: filed::can_mark(&a),
            can_send: a.sign_in.sends,
            can_rule: a.sign_in.rules,
            assistant: a.sign_in.assistant,
            server: a.sign_in.server.map(|place| ItsServer {
                place: place.shown(),
                name: a.sign_in.login,
            }),
            address: a.sign_in.address,
            source_id: a.source_id,
            provider: a.provider,
            owner: a.owner,
            last_synced_at: a.last_synced_at,
        })
        .collect())
}

/// A page of mail, newest first. From PM's copy: what is searched for goes nowhere.
#[tauri::command(async)]
pub fn list_mail(window: tauri::Window, app: AppHandle, wanted: Wanted) -> Result<Page> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::list(&conn, &wanted)
}

/// How much is in the lists that PM keeps itself: who waits for whom, newsletters, and the person's tags.
#[tauri::command(async)]
pub fn mail_lists(window: tauri::Window, app: AppHandle) -> Result<Lists> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::lists(&conn, chrono::Utc::now())
}

/// Say that nobody waits in a mail's conversation until a newer mail comes, or (`waiting`) take that back.
/// The mailbox isn't told.
#[tauri::command(async)]
pub fn put_mail_waiting(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    waiting: bool,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::settle(&conn, id, waiting)?;
    mail::announce(&app);
    Ok(())
}

/// Make a tag, or find the one of that name. Tags are PM's own: no mailbox is told of one.
#[tauri::command(async)]
pub fn make_mail_tag(window: tauri::Window, app: AppHandle, name: String) -> Result<Tag> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::make_tag(&conn, &name)
}

/// Put a tag on mails, or take it off.
#[tauri::command(async)]
pub fn put_mail_tag(
    window: tauri::Window,
    app: AppHandle,
    ids: Vec<i64>,
    tag: i64,
    on: bool,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    not_too_many(ids.len())?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let all = conn.unchecked_transaction()?;
    for id in ids {
        store::put_tag(&all, id, tag, on)?;
    }
    Ok(all.commit()?)
}

#[tauri::command(async)]
pub fn rename_mail_tag(
    window: tauri::Window,
    app: AppHandle,
    tag: i64,
    name: String,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::rename_tag(&conn, tag, &name)
}

/// Take a tag off every mail and forget it. The mail stays.
#[tauri::command(async)]
pub fn delete_mail_tag(window: tauri::Window, app: AppHandle, tag: i64) -> Result<()> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::delete_tag(&conn, tag)
}

/// One mail, and that it was opened. A text PM hasn't got (it is older than PM keeps) is asked of the
/// server; when that doesn't work, the rest of the mail is there all the same, with why.
#[derive(Serialize)]
pub struct OpenedMail {
    pub mail: Mail,
    /// Its whole conversation, the oldest first, with what the person sent. Empty when it is alone.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub talk: Vec<MailRow>,
    pub no_text: Option<String>,
}

#[tauri::command]
pub async fn open_mail(window: tauri::Window, app: AppHandle, id: i64) -> Result<OpenedMail> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let ((mut mail, at), talk) = {
        let conn = state.conn()?;
        store::put_opened(&conn, id, true)?;
        let mail = store::mail(&conn, id)?
            .ok_or_else(|| Error::Other("This mail isn't in PM any more.".into()))?;
        (mail, store::talk(&conn, id)?)
    };
    read_marks::pressed(&app, &[id]);
    let mut no_text = None;
    if let (None, Some(at)) = (&mail.text, at) {
        match mail::fetch_text(&app, &at, &mail.row.received_at).await {
            Ok(got) => {
                mail.text = Some(got.text.text);
                mail.links = got.text.links;
                if let Some(files) = got.files {
                    mail.row.files = files.len();
                    mail.files = files;
                }
            }
            Err(e) => no_text = Some(e.words().to_string()),
        }
    }
    Ok(OpenedMail {
        mail,
        talk,
        no_text,
    })
}

/// Say that the person read mails, or marked them unread. Here at once, and then in their mailbox, where PM may
/// tell it ([`read_marks`]).
#[tauri::command(async)]
pub fn mark_mail_opened(
    window: tauri::Window,
    app: AppHandle,
    ids: Vec<i64>,
    opened: bool,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    not_too_many(ids.len())?;
    let state = app.state::<AppState>();
    {
        let conn = state.conn()?;
        let all = conn.unchecked_transaction()?;
        for id in &ids {
            store::put_opened(&all, *id, opened)?;
        }
        all.commit()?;
    }
    read_marks::pressed(&app, &ids);
    Ok(())
}

/// Look for new mail now, in the background, in every mailbox. Answers at once.
#[tauri::command]
pub fn sync_mail_now(window: tauri::Window, app: AppHandle) -> Result<()> {
    require_own_mail(&window, &app)?;
    mail::start(&app, None);
    Ok(())
}

/// Look for new mail in one mailbox, and answer when that is done: old mail that is still being copied
/// isn't waited for. What came of it is in [`mail_overview`].
#[tauri::command]
pub async fn sync_mailbox(window: tauri::Window, app: AppHandle, source_id: String) -> Result<()> {
    require_own_mail(&window, &app)?;
    mail::look_now(&app, source_id).await;
    Ok(())
}

/// The Mail tab opened or the window came back: look for new mail, at most once a minute.
#[tauri::command]
pub fn sync_mail_if_due(window: tauri::Window, app: AppHandle) -> Result<()> {
    require_own_mail(&window, &app)?;
    mail::poke(&app);
    Ok(())
}

/// PM's number for the mail a notification on the phone was about (see [`store::numbered`]).
#[cfg(mobile)]
#[tauri::command]
pub fn phone_mail(
    window: tauri::Window,
    app: AppHandle,
    account: String,
    id: String,
) -> Result<Option<i64>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::numbered(&conn, &account, &id)
}

/// What a phone's Focus says of the mail: how much is new, how much waits, and what has waited longest. No
/// model, no network.
#[cfg(mobile)]
#[tauri::command(async)]
pub fn phone_mail_today(window: tauri::Window, app: AppHandle) -> Result<store::Today> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    store::today(&conn, &store::every(&conn)?, chrono::Utc::now())
}

#[cfg(test)]
mod tests {
    /// A mailbox is one person's: every command opens with the one guard, before it touches the store,
    /// the keychain or the network.
    #[test]
    fn every_mail_command_is_the_main_windows_and_the_owners() {
        let source = include_str!("mail.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let mut found = 0;
        for chunk in shipped.split("#[tauri::command").skip(1) {
            let body = chunk.split_once("{\n").expect("a body").1;
            assert!(
                body.trim_start()
                    .starts_with("require_own_mail(&window, &app)?;"),
                "{chunk}"
            );
            found += 1;
        }
        assert_eq!(found, 15);
        let guard = shipped.split("fn require_own_mail").nth(1).unwrap();
        let guard = guard.split("\n}\n").next().unwrap();
        assert!(
            guard.contains("!main_window_ok(window.label())") && guard.contains("!owns_vault(app)")
        );
    }
}
