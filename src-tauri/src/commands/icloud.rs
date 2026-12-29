// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Apple (iCloud) accounts: link one with an app-specific password, reconnect it, turn its Calendar
//! or its Mail on, remove either, turn sending its contacts on or off, stop its Contacts, unlink it, read
//! its state and ask for a read now. Thin commands over [`crate::icloud_accounts`], which owns the
//! rules, and [`crate::dav`], which talks to Apple. None of them sends a contact: the sync does, once
//! sending is on (INVARIANTS.md I-40).
//!
//! **The password crosses the webview once**, as the argument of the link and reconnect commands
//! (`app_secret`, so CodeQL's clear-text heuristics stay quiet), and is never returned: every answer
//! says whether a password is saved, never what it is. In Rust it is a `Secret`, and it goes only to
//! the keychain, to `https://*.icloud.com:443` through the DAV client and to Apple's mail server through
//! Mail's client (INVARIANTS.md I-42).
//!
//! **Every command belongs to the main window**, and every one that signs in or out is the vault owner's,
//! like every connector change. The DB guard is never held across an `.await` (Apple is asked first,
//! with no lock held, and nothing is saved unless it answers), and a password is only saved or deleted
//! under its key's refresh lock. No command starts with `set_`. Errors are fixed words: no password, no
//! reply body, and no address but the user's own Apple ID.
//!
//! **Order of an unlink** (Apple has no revoke call, so PM's copy goes and the user is asked to delete
//! the password at account.apple.com): the key's refresh lock, the keychain item first (a real keychain
//! failure stops there with the rows still listed), then the rows. The password goes only when no other
//! iCloud service of the Apple ID still has a row.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::contacts_accounts::{self, AccountsRead, ContactsAccount, SyncMode, SERVICE};
use crate::contacts_sync::{self, status::AccountStatus};
use crate::error::{Error, Result};
use crate::icloud_accounts::{self, AppleAccount, AppleRead};
use crate::mail::{self, store::SignIn};
use crate::people::sources::ForgottenLinks;
use crate::secret::Secret;
use crate::{briefing, calendar, oauth_loopback, AppState};

use super::calendars::{announce_synced, icloud_answers_again};
use super::contacts_google::read_sync_status;
use super::shared::{require_people_main_window, store_unchanged};
use super::vaults::require_vault_owner;

/// What a link did.
#[derive(Debug, Serialize)]
pub struct LinkedApple {
    pub apple: AppleAccount,
    /// The Contacts part of it, as the People tab's account block reads it. None when only the
    /// calendars are linked.
    pub contacts: Option<ContactsAccount>,
}

/// What stopping or unlinking did to the password: PM deletes its copy only when nothing else of the
/// Apple ID uses it, and Apple has no revoke call, so the page says to delete it at account.apple.com.
#[derive(Debug, Serialize)]
pub struct AppleRelease {
    /// PM's copy of the app-specific password is gone from the keychain.
    pub password_deleted: bool,
    /// It stays because another iCloud service of this Apple ID still uses it.
    pub kept_for_other_service: bool,
}

/// Mail, ticked on the link form.
#[derive(Debug, Deserialize)]
pub struct MailWish {
    /// The iCloud Mail address, when the Apple ID isn't one itself.
    pub address: Option<String>,
}

/// Apple has just taken the account's password: whatever wait the calendar sync kept for it is over,
/// so the sync the page asks for next runs.
fn calendars_may_ask_again(state: &AppState, apple_id: &str) {
    icloud_answers_again(
        &state.calendar_edit,
        &icloud_accounts::calendar_source_id(apple_id),
    );
}

/// The vault changed while Apple's servers were being asked.
fn same_store(state: &AppState, epoch: u64) -> Result<()> {
    store_unchanged(state, epoch, "Apple")
}

/// Whether the Apple ID has Contacts, and Calendar, and the address of its Mail when it has that. The
/// guard is gone when this returns.
fn services_of(state: &AppState, apple_id: &str) -> Result<(bool, bool, Option<String>)> {
    let conn = state.conn()?;
    let mail = mail::store::account(&conn, &mail::store::icloud_source_id(apple_id))?;
    Ok((
        contacts_accounts::is_linked_for(&conn, icloud_accounts::acct(apple_id))?,
        icloud_accounts::has_calendar(&conn, apple_id)?,
        mail.map(|m| m.sign_in.address),
    ))
}

/// The Apple accounts PM has a row for, each with whether PM holds a password for it and whether it
/// needs a new one. Reads the store and the keychain; no network.
#[tauri::command]
pub async fn icloud_accounts_status(
    window: tauri::Window,
    app: AppHandle,
) -> Result<Vec<AppleAccount>> {
    require_people_main_window(&window)?;
    let read = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        AppleRead::read(&conn)?
    };
    // The keychain after the guard is released: it can wait on an unlock prompt.
    Ok(read.all(icloud_accounts::may_have_password))
}

/// Link an Apple account for what is ticked: Contacts, in the chosen mode (Copy once or Keep in
/// sync), Calendar, Mail (with its address when the Apple ID isn't an iCloud Mail address itself), or several.
///
/// Apple is asked first, with the password and no lock held: discovery for each ticked service must
/// succeed before anything is saved, so a refused password saves nothing. Only then is the password
/// put in the keychain and the accounts' rows written, and the calendars listed. Linking an account
/// again is the same rows. The people in PM and their links to iCloud are never touched.
#[tauri::command]
pub async fn link_icloud_account(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
    app_secret: String,
    mode: Option<SyncMode>,
    calendar: Option<bool>,
    mail: Option<MailWish>,
) -> Result<LinkedApple> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let calendars = calendar.unwrap_or(false);
    if mode.is_none() && !calendars && mail.is_none() {
        return Err(Error::Other(
            "Choose at least one of Calendar, Contacts and Mail.".into(),
        ));
    }
    let apple_id = icloud_accounts::parse_apple_id(&apple_id)?;
    let address = mail
        .map(|m| mail::address_or_ask(&apple_id, m.address.as_deref()))
        .transpose()?;
    let password = icloud_accounts::parse_password(&app_secret)?;
    let state = app.state::<AppState>();
    // The store the user linked from: Apple can take a while to answer.
    let epoch = state.store_epoch();
    if mode.is_some() {
        icloud_accounts::check_credentials(&apple_id, &password).await?;
    }
    let found = if calendars {
        Some(icloud_accounts::find_calendars(&apple_id, &password).await?)
    } else {
        None
    };
    let mailbox = match &address {
        Some(address) => Some(find_mailbox(address, &password).await?),
        None => None,
    };
    same_store(&state, epoch)?;
    // Saving under the key's refresh lock, so a release in flight can't delete what this saves.
    let _lock = oauth_loopback::refresh_lock(&icloud_accounts::password_key(&apple_id)).await;
    let had = icloud_accounts::may_have_password(&apple_id);
    icloud_accounts::store_password(&apple_id, &password)?;
    let saved = (|| -> Result<(AppleRead, AccountsRead)> {
        let conn = state.conn()?;
        // Checked again under the guard: the lock above awaited.
        same_store(&state, epoch)?;
        if let Some(mode) = mode {
            icloud_accounts::record_link(&conn, &apple_id, mode)?;
        }
        if let Some((account, listing)) = &found {
            icloud_accounts::record_calendar_link(&conn, &apple_id, account, listing)?;
        }
        if let Some(sign_in) = &mailbox {
            mail::store::link(&conn, &apple_id, sign_in)?;
        }
        // Apple has just taken this password, so a service it had refused is well again.
        icloud_accounts::mark_reconnected(&conn, &apple_id)?;
        Ok((AppleRead::read(&conn)?, AccountsRead::read(&conn)?))
    })();
    let (rows, accounts) = saved.inspect_err(|_| drop_unused_password(&state, &apple_id, had))?;
    calendars_may_ask_again(&state, &apple_id);
    let linked = linked_from(&rows, &accounts, &apple_id)?;
    if mode.is_some() {
        contacts_sync::start_first_sync_for(&app, icloud_accounts::acct(&apple_id));
    }
    if linked.apple.mail {
        read_mail(&app, &apple_id);
    }
    Ok(linked)
}

/// The mailbox behind `address`, or in words what to look at when Apple refused it.
async fn find_mailbox(address: &str, password: &Secret) -> Result<SignIn> {
    mail::opens_mail(address, password)
        .await?
        .ok_or_else(mail::refused)
}

/// Read an account's mail now, whatever PM thought of it before.
fn read_mail(app: &AppHandle, apple_id: &str) {
    let source = mail::store::icloud_source_id(apple_id);
    app.state::<AppState>().mail.forget(&source);
    mail::announce(app);
    mail::start(app, Some(source));
}

/// What adding a service with the password PM already holds came to. Offline, a busy Apple and a
/// keychain that wouldn't answer are errors; having no password that opens the account is an answer,
/// which the page meets by asking for one.
#[derive(Debug, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum WithHeld<T> {
    On(T),
    /// `refused`: Apple refused the password PM has. Else PM has none.
    NeedsPassword {
        refused: bool,
    },
}

/// The account once its Calendar is on.
#[derive(Debug, Serialize)]
pub struct CalendarOn {
    pub apple: AppleAccount,
}

/// Turn Calendar on for an Apple account PM is already linked to, with the password it holds: no
/// second password is asked (one app-specific password opens both). The calendars are listed, each
/// ticked; their events arrive with the next calendar sync. A refusal here marks nothing: what
/// refused was the calendars, and the account's contacts may still open.
#[tauri::command]
pub async fn turn_on_icloud_calendar(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
) -> Result<WithHeld<CalendarOn>> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let apple_id = icloud_accounts::parse_apple_id(&apple_id)?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    if !icloud_accounts::has_rows(&*state.conn()?, &apple_id)? {
        return Err(Error::Other(
            "PM isn't linked to that Apple Account. Link it first.".into(),
        ));
    }
    let Some(password) = icloud_accounts::read_password(&apple_id)? else {
        return Ok(WithHeld::NeedsPassword { refused: false });
    };
    let Some((account, listing)) = icloud_accounts::opens_calendars(&apple_id, &password).await?
    else {
        return Ok(WithHeld::NeedsPassword { refused: true });
    };
    same_store(&state, epoch)?;
    // Under the key's refresh lock, so an unlink can't run between the check and the write.
    let _lock = oauth_loopback::refresh_lock(&icloud_accounts::password_key(&apple_id)).await;
    let rows = {
        let conn = state.conn()?;
        same_store(&state, epoch)?;
        // Unlinked while Apple answered: PM's password went with it, and no row may come back.
        if !icloud_accounts::has_rows(&conn, &apple_id)? {
            return Err(Error::Other(
                "This account was unlinked while Apple was answering, so PM didn't turn Calendar on."
                    .into(),
            ));
        }
        icloud_accounts::record_calendar_link(&conn, &apple_id, &account, &listing)?;
        AppleRead::read(&conn)?
    };
    calendars_may_ask_again(&state, &apple_id);
    let apple = rows
        .one(&apple_id, icloud_accounts::may_have_password)
        .ok_or_else(|| Error::Other("PM couldn't read the account back after saving it.".into()))?;
    Ok(WithHeld::On(CalendarOn { apple }))
}

/// The account once its Mail is on.
#[derive(Debug, Serialize)]
pub struct MailOn {
    pub apple: AppleAccount,
}

/// Turn Mail on for an Apple account PM is already linked to, with the password it holds. `address` is
/// the iCloud Mail address, when the Apple ID isn't one. Its mail is read in the background; nothing in
/// the mailbox changes. As with the calendars, a refusal here marks nothing.
#[tauri::command]
pub async fn turn_on_icloud_mail(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
    address: Option<String>,
) -> Result<WithHeld<MailOn>> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let apple_id = icloud_accounts::parse_apple_id(&apple_id)?;
    let address = mail::address_or_ask(&apple_id, address.as_deref())?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    if !icloud_accounts::has_rows(&*state.conn()?, &apple_id)? {
        return Err(Error::Other(
            "PM isn't linked to that Apple Account. Link it first.".into(),
        ));
    }
    let Some(password) = icloud_accounts::read_password(&apple_id)? else {
        return Ok(WithHeld::NeedsPassword { refused: false });
    };
    let Some(sign_in) = mail::opens_mail(&address, &password).await? else {
        return Ok(WithHeld::NeedsPassword { refused: true });
    };
    same_store(&state, epoch)?;
    // Under the key's refresh lock, so an unlink can't run between the check and the write.
    let _lock = oauth_loopback::refresh_lock(&icloud_accounts::password_key(&apple_id)).await;
    let rows = {
        let conn = state.conn()?;
        same_store(&state, epoch)?;
        // Unlinked while Apple answered: PM's password went with it, and no row may come back.
        if !icloud_accounts::has_rows(&conn, &apple_id)? {
            return Err(Error::Other(
                "This account was unlinked while Apple was answering, so PM didn't turn Mail on."
                    .into(),
            ));
        }
        mail::store::link(&conn, &apple_id, &sign_in)?;
        AppleRead::read(&conn)?
    };
    read_mail(&app, &apple_id);
    let apple = rows
        .one(&apple_id, icloud_accounts::may_have_password)
        .ok_or_else(|| Error::Other("PM couldn't read the account back after saving it.".into()))?;
    Ok(WithHeld::On(MailOn { apple }))
}

/// Add Contacts, in the chosen mode, to an Apple account PM already holds the password of: "Add
/// contacts" on an account with only its calendars, and Copy again or Keep in sync on a copied one
/// whose calendars kept the password. No second password is asked, and the held one is never saved
/// again.
#[tauri::command]
pub async fn add_icloud_contacts(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
    mode: SyncMode,
) -> Result<WithHeld<LinkedApple>> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let apple_id = icloud_accounts::parse_apple_id(&apple_id)?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    if !icloud_accounts::has_rows(&*state.conn()?, &apple_id)? {
        return Err(Error::Other(
            "PM isn't linked to that Apple Account. Link it first.".into(),
        ));
    }
    let Some(password) = icloud_accounts::read_password(&apple_id)? else {
        return Ok(WithHeld::NeedsPassword { refused: false });
    };
    if !icloud_accounts::opens_contacts(&apple_id, &password).await? {
        return Ok(WithHeld::NeedsPassword { refused: true });
    }
    same_store(&state, epoch)?;
    // Under the key's refresh lock, so an unlink can't run between the check and the write.
    let _lock = oauth_loopback::refresh_lock(&icloud_accounts::password_key(&apple_id)).await;
    let (rows, accounts) = {
        let conn = state.conn()?;
        same_store(&state, epoch)?;
        // Unlinked while Apple answered: PM's password went with it, and no row may come back.
        if !icloud_accounts::has_rows(&conn, &apple_id)? {
            return Err(Error::Other(
                "This account was unlinked while Apple was answering, so PM didn't add its contacts."
                    .into(),
            ));
        }
        icloud_accounts::record_link(&conn, &apple_id, mode)?;
        (AppleRead::read(&conn)?, AccountsRead::read(&conn)?)
    };
    let linked = linked_from(&rows, &accounts, &apple_id)?;
    contacts_sync::start_first_sync_for(&app, icloud_accounts::acct(&apple_id));
    Ok(WithHeld::On(linked))
}

/// Reconnect an Apple account whose password is gone or was refused (a restored or joined vault, a
/// revoked password): type a new app-specific password for the same Apple ID. Only an Apple ID PM has a
/// row for can be reconnected, so nothing is linked by it, and the account's mode, people, links and
/// calendar choices stay as they were.
#[tauri::command]
pub async fn relink_icloud_account(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
    app_secret: String,
) -> Result<LinkedApple> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let apple_id = icloud_accounts::parse_apple_id(&apple_id)?;
    let password = icloud_accounts::parse_password(&app_secret)?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    if !icloud_accounts::has_rows(&*state.conn()?, &apple_id)? {
        return Err(Error::Other(
            "PM isn't linked to that Apple Account, so there is nothing to reconnect. Link it \
             instead."
                .into(),
        ));
    }
    // The password is tried on what the account has.
    let (contacts, calendars, address) = services_of(&state, &apple_id)?;
    if contacts {
        icloud_accounts::check_credentials(&apple_id, &password).await?;
    }
    let found = if calendars {
        Some(icloud_accounts::find_calendars(&apple_id, &password).await?)
    } else {
        None
    };
    let mailbox = match &address {
        Some(address) => Some(find_mailbox(address, &password).await?),
        None => None,
    };
    same_store(&state, epoch)?;
    let _lock = oauth_loopback::refresh_lock(&icloud_accounts::password_key(&apple_id)).await;
    let stopped = || {
        Error::Other(
            "This account was stopped while Apple was answering, so PM didn't reconnect it.".into(),
        )
    };
    // Checked again under the lock, before anything is saved: a Stop or an Unlink that ran while
    // Apple answered has already let the password go, and saving one now would leave it with no row.
    {
        let conn = state.conn()?;
        same_store(&state, epoch)?;
        if !icloud_accounts::has_rows(&conn, &apple_id)? {
            return Err(stopped());
        }
    }
    let had = icloud_accounts::may_have_password(&apple_id);
    icloud_accounts::store_password(&apple_id, &password)?;
    let saved = (|| -> Result<(AppleRead, AccountsRead)> {
        let conn = state.conn()?;
        same_store(&state, epoch)?;
        // Unlinked or stopped since: there is no row to reconnect now.
        if !icloud_accounts::record_reconnect(&conn, &apple_id, found.as_ref())? {
            return Err(stopped());
        }
        if let Some(sign_in) = &mailbox {
            mail::store::put_sign_in(&conn, &apple_id, sign_in)?;
        }
        Ok((AppleRead::read(&conn)?, AccountsRead::read(&conn)?))
    })();
    let (rows, accounts) = saved.inspect_err(|_| drop_unused_password(&state, &apple_id, had))?;
    calendars_may_ask_again(&state, &apple_id);
    let linked = linked_from(&rows, &accounts, &apple_id)?;
    contacts_sync::start_first_sync_for(&app, icloud_accounts::acct(&apple_id));
    if linked.apple.mail {
        read_mail(&app, &apple_id);
    }
    Ok(linked)
}

/// A link or reconnect saved the password and then failed (the vault was switched or locked, the store
/// refused, the account was stopped meanwhile): the password goes again unless it was there before or
/// an iCloud row of the open store still uses it, so a failed link never leaves a live password that
/// no row names (and that Unlink and Remove PM data, which go by the rows, could never delete). Runs
/// under the key's refresh lock the caller holds. Best-effort: the error the user sees is the one that
/// stopped the link.
fn drop_unused_password(state: &AppState, apple_id: &str, had: bool) {
    let unused = {
        let conn = state.conn().ok();
        icloud_accounts::password_left_unused(conn.as_deref(), apple_id, had)
    };
    if unused {
        let _ = icloud_accounts::clear_password(apple_id);
    }
}

/// Both halves of an account's state after a change, read back (the keychain asked after the guard).
fn linked_from(rows: &AppleRead, accounts: &AccountsRead, apple_id: &str) -> Result<LinkedApple> {
    let readback = || Error::Other("PM couldn't read the account back after saving it.".into());
    Ok(LinkedApple {
        apple: rows
            .one(apple_id, icloud_accounts::may_have_password)
            .ok_or_else(readback)?,
        contacts: accounts.one(
            icloud_accounts::acct(apple_id),
            contacts_accounts::stored_token_scope_for,
        ),
    })
}

/// What to let go of.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Release {
    /// The Contacts service: its row and settings. The password stays while another service uses it.
    Contacts,
    /// The Calendar service: its calendars, their events and its row. The password likewise.
    Calendar,
    /// The Mail service: its row and PM's copy of the mail. The password likewise.
    Mail,
    /// The whole Apple account: every iCloud row of the Apple ID and the password.
    Account,
}

/// Let go of an Apple account's Contacts, its calendars or all of it, in the order that never strands
/// a live password: refresh lock, keychain item, then the rows. People and their links are never
/// touched, and nothing changes in iCloud.
async fn release(app: &AppHandle, apple_id: &str, what: Release) -> Result<AppleRelease> {
    let state = app.state::<AppState>();
    let apple_id = contacts_accounts::key_of(apple_id);
    // Held through the delete, so a link in flight can't save a password between the check and it.
    let _lock = oauth_loopback::refresh_lock(&icloud_accounts::password_key(&apple_id)).await;
    let conn = state.conn()?;
    let kept = match what {
        Release::Contacts => icloud_accounts::others_use_password(&conn, &apple_id, SERVICE)?,
        Release::Calendar => {
            icloud_accounts::others_use_password(&conn, &apple_id, calendar::SERVICE)?
        }
        Release::Mail => {
            icloud_accounts::others_use_password(&conn, &apple_id, icloud_accounts::MAIL)?
        }
        Release::Account => false,
    };
    if !kept {
        // The password first: a keychain that won't clear stops here with the rows still listed,
        // because dropping them over a live password would leave nothing to clear it with.
        icloud_accounts::clear_password(&apple_id)?;
    }
    let gone: Vec<String> = if matches!(what, Release::Contacts | Release::Mail) {
        Vec::new()
    } else {
        calendar::list_calendars_for_source(&conn, &icloud_accounts::calendar_source_id(&apple_id))?
            .into_iter()
            .map(|c| c.id)
            .collect()
    };
    match what {
        Release::Contacts => icloud_accounts::settle_contacts_stopped(&conn, &apple_id)?,
        Release::Calendar => icloud_accounts::settle_calendar_removed(&conn, &apple_id)?,
        Release::Mail => mail::store::unlink(&conn, &apple_id)?,
        Release::Account => icloud_accounts::settle_unlinked(&conn, &apple_id)?,
    }
    drop(conn);
    if matches!(what, Release::Mail | Release::Account) {
        let source = mail::store::icloud_source_id(&apple_id);
        state.mail.forget(&source);
        mail::announce(app);
    }
    if !gone.is_empty() {
        // Their events left the mirror: the open views re-read, and the briefing looks again.
        briefing::nudge(&state);
        announce_synced(app, gone);
    }
    Ok(AppleRelease {
        password_deleted: !kept,
        kept_for_other_service: kept,
    })
}

/// Let go of an Apple account whose Copy once has just finished, but only if it is still that account in
/// the store the copy was made in: linked, in Copy once mode, and `epoch` still the open store's. The pass
/// ran for a while with no lock, so the user may have chosen Keep in sync, stopped the account or opened
/// another vault meanwhile; then this does nothing (`false`). PM's copy of the password goes, unless
/// Calendar uses it too; Apple has no revoke call, so the page says to delete it at account.apple.com.
/// Checked under the key's refresh lock and the DB guard, the ones every password change takes.
pub(crate) async fn release_finished_icloud_copy(
    app: &AppHandle,
    apple_id: &str,
    epoch: u64,
) -> Result<bool> {
    let state = app.state::<AppState>();
    let apple_id = contacts_accounts::key_of(apple_id);
    let _lock = oauth_loopback::refresh_lock(&icloud_accounts::password_key(&apple_id)).await;
    let conn = state.conn()?;
    if state.store_epoch() != epoch {
        return Ok(false);
    }
    let Some(kept) = icloud_accounts::finished_copy_release(&conn, &apple_id)? else {
        return Ok(false);
    };
    if !kept {
        // The password first: a keychain that won't clear stops here with the row still listed.
        icloud_accounts::clear_password(&apple_id)?;
    }
    icloud_accounts::settle_copy_finished(&conn, &apple_id)?;
    Ok(true)
}

/// Stop an Apple account's Contacts: its row and choices go, every link stays ("Not syncing"), so
/// linking it again matches everyone by their ids and nobody comes back twice. PM's copy of the
/// password goes too unless another iCloud service of the Apple ID uses it.
#[tauri::command]
pub async fn stop_icloud_contacts(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
) -> Result<AppleRelease> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let left = release(&app, &apple_id, Release::Contacts).await?;
    // Sending reads Off for an account that isn't synced: the open duplicates report re-reads.
    crate::people::announce_changed(&app);
    Ok(left)
}

/// Remove an Apple account's calendars from PM: they, their events and PM's copy of their files go.
/// Nothing changes in iCloud. PM's copy of the password goes too unless Contacts uses it.
#[tauri::command]
pub async fn remove_icloud_calendars(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
) -> Result<AppleRelease> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    release(&app, &apple_id, Release::Calendar).await
}

/// Take an Apple account's mail out of PM: PM's copy of it goes, and nothing changes in iCloud. PM's
/// copy of the password goes too unless Contacts or Calendar uses it.
#[tauri::command]
pub async fn remove_icloud_mail(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
) -> Result<AppleRelease> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    release(&app, &apple_id, Release::Mail).await
}

/// What Forget this account's links did: what became of the password, and the links it deleted.
#[derive(Debug, Serialize)]
pub struct ForgotAppleLinks {
    pub release: AppleRelease,
    pub forgotten: ForgottenLinks,
}

/// Forget an Apple account's links. It stops the Contacts service first (so the next pass can't list
/// every card again and bring each one back as a new person), then deletes the account's links,
/// tombstones included. People, labels and everything else of theirs are never touched.
#[tauri::command]
pub async fn forget_icloud_contacts_links(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
) -> Result<ForgotAppleLinks> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let apple_id = contacts_accounts::key_of(&apple_id);
    let left = release(&app, &apple_id, Release::Contacts).await?;
    let forgotten = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        icloud_accounts::settle_links_forgotten(&conn, &apple_id)?
    };
    crate::people::announce_changed(&app);
    Ok(ForgotAppleLinks {
        release: left,
        forgotten,
    })
}

/// Switch an Apple account from Keep in sync to Copy once: PM's copy of the password goes (unless
/// Calendar uses it), and every link stays, as for Google.
#[tauri::command]
pub async fn switch_icloud_contacts_to_copy_once(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
) -> Result<AppleRelease> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let apple_id = contacts_accounts::key_of(&apple_id);
    let _lock = oauth_loopback::refresh_lock(&icloud_accounts::password_key(&apple_id)).await;
    let left = {
        let conn = state.conn()?;
        let kept = icloud_accounts::may_switch_to_copy_once(&conn, &apple_id)?;
        if !kept {
            // The password first, as everywhere: a keychain that won't clear stops here.
            icloud_accounts::clear_password(&apple_id)?;
        }
        icloud_accounts::settle_copy_finished(&conn, &apple_id)?;
        AppleRelease {
            password_deleted: !kept,
            kept_for_other_service: kept,
        }
    };
    crate::people::announce_changed(&app);
    Ok(left)
}

/// Unlink the Apple account: every iCloud service's row, its settings and PM's copy of the password.
/// People and links stay. Apple can't be told, so the page asks the user to delete the password at
/// account.apple.com.
#[tauri::command]
pub async fn unlink_icloud_account(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
) -> Result<AppleRelease> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let left = release(&app, &apple_id, Release::Account).await?;
    crate::people::announce_changed(&app);
    Ok(left)
}

/// Turn sending PM's changes to an account's iCloud contacts on, or off again (what waits then waits).
/// A switch of PM's own, off until it is turned on: Apple is asked nothing, since its password could
/// change contacts all along. The page asks first when changes are waiting (I-16). What is owed goes
/// with the account's next pass, within a minute or so. Returns the account as it stands.
#[tauri::command]
pub async fn switch_icloud_contacts_sending(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
    on: bool,
) -> Result<ContactsAccount> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let read = {
        let conn = state.conn()?;
        icloud_accounts::choose_sending(&conn, &apple_id, on)?;
        AccountsRead::read(&conn)?
    };
    // The duplicates report counts contacts against the accounts that send, so it reads again (I-16).
    crate::people::announce_changed(&app);
    read.one(
        icloud_accounts::acct(&apple_id),
        contacts_accounts::stored_token_scope_for,
    )
    .ok_or_else(|| Error::Other("PM couldn't read the account back after saving it.".into()))
}

/// Read one Apple account's contacts now, and answer with the sync state it left. A pass already
/// running is not started twice: the answer is the state as it stands.
#[tauri::command]
pub async fn sync_icloud_contacts_now(
    window: tauri::Window,
    app: AppHandle,
    apple_id: String,
) -> Result<Vec<AccountStatus>> {
    require_people_main_window(&window)?;
    let apple_id = contacts_accounts::key_of(&apple_id);
    contacts_sync::run_accounts(
        &app,
        Some(icloud_accounts::acct(&apple_id)),
        contacts_sync::Trigger::Manual,
    )
    .await;
    read_sync_status(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every Apple account command and its tier. Each is the main window's: the confirmations are
    /// there, and the briefing window and the pop-out Calendar have no reason to sign an account in or
    /// out. `true` means the vault owner's too.
    const TIERS: &[(&str, bool)] = &[
        ("icloud_accounts_status", false),
        ("link_icloud_account", true),
        ("relink_icloud_account", true),
        ("turn_on_icloud_calendar", true),
        ("turn_on_icloud_mail", true),
        ("remove_icloud_mail", true),
        ("add_icloud_contacts", true),
        ("remove_icloud_calendars", true),
        ("stop_icloud_contacts", true),
        ("unlink_icloud_account", true),
        ("forget_icloud_contacts_links", true),
        ("switch_icloud_contacts_to_copy_once", true),
        ("switch_icloud_contacts_sending", true),
        ("sync_icloud_contacts_now", false),
    ];

    /// The shipped part of this file, and each command's body in it (name, body).
    fn commands() -> Vec<(String, String)> {
        let source = include_str!("icloud.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        shipped
            .split("#[tauri::command]\n")
            .skip(1)
            .map(|chunk| {
                let name = chunk
                    .strip_prefix("pub async fn ")
                    .or_else(|| chunk.strip_prefix("pub fn "))
                    .and_then(|rest| rest.split('(').next())
                    .expect("a command is `pub fn name(` or `pub async fn name(`")
                    .to_owned();
                // Comment lines dropped, so a guard named only in a comment proves nothing.
                let body = chunk
                    .split("\n}\n")
                    .next()
                    .unwrap_or_default()
                    .lines()
                    .filter(|line| !line.trim_start().starts_with("//"))
                    .collect::<Vec<_>>()
                    .join("\n");
                (name, body)
            })
            .collect()
    }

    /// Each command opens with the main-window guard, before it touches the store, a keychain item or
    /// the network; every one that signs in or out then checks the vault owner. A command with the wrong
    /// guard, or none, is how the pop-out Calendar or the briefing window ends up linking an account.
    #[test]
    fn every_command_checks_the_main_window_first() {
        let found = commands();
        let mut names: Vec<&str> = found.iter().map(|(n, _)| n.as_str()).collect();
        let mut table: Vec<&str> = TIERS.iter().map(|(n, _)| *n).collect();
        names.sort_unstable();
        table.sort_unstable();
        assert_eq!(names, table, "the tier table and the commands disagree");
        for (name, body) in &found {
            let owner = TIERS.iter().find(|(n, _)| n == name).expect("listed").1;
            let guard = body
                .find("require_people_main_window(&window)?;")
                .unwrap_or(usize::MAX);
            for later in [
                "state.conn()?",
                "app.state::<AppState>()",
                "require_vault_owner",
                "icloud_accounts::check_credentials",
                "icloud_accounts::find_calendars",
                "icloud_accounts::opens_calendars",
                "icloud_accounts::opens_contacts",
                "mail::opens_mail",
                "find_mailbox(",
                "icloud_accounts::read_password",
                "icloud_accounts::store_password",
                "release(",
            ] {
                if let Some(at) = body.find(later) {
                    assert!(guard < at, "{name}: its window guard comes before {later}");
                }
            }
            assert!(guard != usize::MAX, "{name}: no window guard");
            assert_eq!(
                body.contains("require_vault_owner(&app)?;"),
                owner,
                "{name}: the owner check"
            );
            for wrong in [
                "require_people_window",
                "require_calendar_window",
                "caller_may_write",
            ] {
                assert!(!body.contains(wrong), "{name}: it names {wrong}");
            }
            assert!(
                !name.starts_with("set_"),
                "{name}: no command starts with `set_`"
            );
            // Nothing here reads or writes a contact.
            assert!(!body.contains("people::create_person") && !body.contains("update_person"));
        }
    }

    /// Apple is asked with no lock held: a command that checks the password does so before any guard on
    /// the store is bound in the same body, and the check comes before anything is saved.
    #[test]
    fn apple_is_asked_before_anything_is_saved_and_with_no_guard_held() {
        let mut checked = 0;
        for (name, body) in commands() {
            let Some(asks) = [
                "icloud_accounts::check_credentials",
                "icloud_accounts::find_calendars",
                "icloud_accounts::opens_calendars",
                "icloud_accounts::opens_contacts",
                "mail::opens_mail",
                "find_mailbox(",
            ]
            .iter()
            .filter_map(|ask| body.find(ask))
            .max() else {
                continue;
            };
            checked += 1;
            // A guard bound to a name lives to the end of its block; one used inline is dropped at
            // the end of its statement. Before Apple is asked, only the inline kind may appear.
            for line in body[..asks].lines() {
                let line = line.trim_start();
                assert!(
                    !(line.contains(".conn()") && line.starts_with("let ")),
                    "{name}: a store guard is held while Apple answers: {line}"
                );
                assert!(
                    !line.contains(".lock()") && !line.contains("refresh_lock"),
                    "{name}: a lock is held while Apple answers: {line}"
                );
            }
            // Adding a service to an account saves a row, not a password: it has one already.
            let saves_password = body.contains("icloud_accounts::store_password");
            let saves = [
                "icloud_accounts::store_password",
                "icloud_accounts::record_calendar_link",
                "icloud_accounts::record_link",
                "mail::store::link",
            ]
            .iter()
            .find_map(|save| body.find(save))
            .unwrap_or(usize::MAX);
            assert!(asks < saves, "{name}: saved before Apple accepted it");
            assert!(saves < usize::MAX, "{name}: it saves nothing");
            // The save is under the key's refresh lock.
            let lock = body.find("oauth_loopback::refresh_lock").expect("a lock");
            assert!(lock < saves, "{name}: saved outside the refresh lock");
            // Whatever fails after the save lets an unused password go again.
            if saves_password {
                let cleans = body.find("drop_unused_password").unwrap_or(0);
                assert!(
                    saves < cleans,
                    "{name}: a failure after the save leaves the password"
                );
            }
        }
        assert_eq!(
            checked, 5,
            "link, relink, and adding Calendar, Contacts or Mail"
        );
        // Adding a service never saves the password it used, and a refusal marks no row: what
        // refused may be only the new service.
        for (name, body) in commands() {
            if [
                "turn_on_icloud_calendar",
                "turn_on_icloud_mail",
                "add_icloud_contacts",
            ]
            .contains(&name.as_str())
            {
                assert!(!body.contains("store_password"), "{name}");
                assert!(!body.contains("set_source_state"), "{name}");
                assert!(body.contains("NeedsPassword { refused: true }"), "{name}");
            }
        }
        // A reconnect checks the account is still linked under the lock, before it saves: a Stop or an
        // Unlink that ran while Apple answered has already let the password go.
        let relink = commands()
            .into_iter()
            .find(|(n, _)| n == "relink_icloud_account")
            .unwrap()
            .1;
        let lock = relink.find("oauth_loopback::refresh_lock").unwrap();
        let saves = relink.find("icloud_accounts::store_password").unwrap();
        let checked = relink[lock..saves].find("has_rows");
        assert!(checked.is_some(), "relink re-checks the row before saving");
    }

    /// The JSON keys of a serialised value, sorted.
    fn keys(value: &serde_json::Value) -> Vec<String> {
        let mut out: Vec<String> = value.as_object().unwrap().keys().cloned().collect();
        out.sort_unstable();
        out
    }

    /// The password is an argument, never an answer: what a command returns has a fixed set of fields,
    /// none of which holds it (a field added to any of them fails here), and only the two commands
    /// that take it name `app_secret`.
    #[test]
    fn the_password_is_only_ever_an_argument() {
        for (name, body) in commands() {
            let takes = body.contains("app_secret: String");
            assert_eq!(
                takes,
                name == "link_icloud_account" || name == "relink_icloud_account",
                "{name}"
            );
        }
        let linked = serde_json::to_value(LinkedApple {
            apple: AppleAccount {
                apple_id: "ramit@example.org".into(),
                contacts: true,
                calendar: true,
                mail: false,
                has_password: true,
                needs_reconnect: false,
            },
            contacts: Some(ContactsAccount {
                provider: "icloud".into(),
                email: "ramit@example.org".into(),
                mode: Some(SyncMode::Live),
                signed_in: true,
                needs_reconnect: false,
                sending: crate::calendar_editing::EditingStatus::Off,
                links: 0,
                label_links: 0,
                paused_since: None,
                lists: Default::default(),
            }),
        })
        .unwrap();
        assert_eq!(keys(&linked), ["apple", "contacts"]);
        assert_eq!(
            keys(&linked["apple"]),
            [
                "apple_id",
                "calendar",
                "contacts",
                "has_password",
                "mail",
                "needs_reconnect"
            ]
        );
        assert_eq!(
            keys(&linked["contacts"]),
            [
                "email",
                "label_links",
                "links",
                "lists",
                "mode",
                "needs_reconnect",
                "paused_since",
                "provider",
                "sending",
                "signed_in"
            ]
        );
        // Adding a service answers with the account, or says a password is needed.
        let asks: WithHeld<CalendarOn> = WithHeld::NeedsPassword { refused: true };
        assert_eq!(
            serde_json::to_value(asks).unwrap(),
            serde_json::json!({ "outcome": "needs_password", "refused": true })
        );
        let on = serde_json::to_value(WithHeld::On(CalendarOn {
            apple: AppleAccount {
                apple_id: "ramit@example.org".into(),
                contacts: true,
                calendar: true,
                mail: false,
                has_password: true,
                needs_reconnect: false,
            },
        }))
        .unwrap();
        assert_eq!(keys(&on), ["apple", "outcome"]);
        assert_eq!(on["outcome"], "on");
        let released = serde_json::to_value(AppleRelease {
            password_deleted: true,
            kept_for_other_service: false,
        })
        .unwrap();
        assert_eq!(
            keys(&released),
            ["kept_for_other_service", "password_deleted"]
        );
        let forgot = serde_json::to_value(ForgotAppleLinks {
            release: AppleRelease {
                password_deleted: true,
                kept_for_other_service: false,
            },
            forgotten: ForgottenLinks {
                people: 1,
                labels: 0,
            },
        })
        .unwrap();
        assert_eq!(keys(&forgot), ["forgotten", "release"]);
        assert_eq!(keys(&forgot["forgotten"]), ["labels", "people"]);
    }
}
