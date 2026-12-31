// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Microsoft accounts for Contacts (Outlook, Microsoft 365): link one, ask for a read now, switch it to
//! Copy once, stop it, and forget its links. Thin commands over [`crate::contacts_accounts`], which owns
//! the rules; the reading is [`crate::contacts_sync::pass_microsoft`]'s. Pausing an account, choosing
//! what happens to its categories, its status and the answers in "Changes to check" are the commands
//! every provider shares (`contacts_google.rs`).
//!
//! **PM only reads Outlook.** The sign-in asks for `Contacts.Read`, so it couldn't change a contact, and
//! there is no command here that would send one (INVARIANTS.md I-40).
//!
//! **A sign-in of its own.** It is one keychain item per account, apart from the account's OneDrive and
//! Calendar ones, so each service is allowed and removed by itself. Microsoft has no call that takes a
//! permission back: PM deletes its copy, and the page says where the user can remove PM's access.
//!
//! Every command belongs to the main window, and every one that signs in or out is the vault owner's.
//! The DB guard is never held across an `.await`, and a token is saved and deleted under its key's
//! refresh lock. No command starts with `set_`. Errors are fixed words; the one address named is the
//! user's own account.

use rusqlite::Connection;
use tauri::{AppHandle, Manager};

use crate::contacts_accounts::{self, AccountsRead, Acct, ContactsAccount, SyncMode};
use crate::contacts_sync::{self, status::AccountStatus};
use crate::error::{Error, Result};
use crate::people::{self, sources::ForgottenLinks, PROVIDER_MICROSOFT};
use crate::{microsoft, oauth_loopback, secrets, AppState};

use super::contacts_google::read_sync_status;
use super::shared::{only_new, require_people_main_window, store_unchanged, NewSignIn};
use super::vaults::require_vault_owner;

fn outlook(email: &str) -> Acct<'_> {
    Acct::new(PROVIDER_MICROSOFT, email)
}

/// Whether the permissions Microsoft says it gave are enough to read contacts. It may write one with its
/// address in front. A reply that doesn't say is taken at its word: the first read finds out.
fn may_read(granted: Option<&str>) -> bool {
    granted.is_none_or(|all| {
        all.split_whitespace().any(|one| {
            let name = one.rsplit('/').next().unwrap_or(one);
            ["Contacts.Read", "Contacts.ReadWrite"]
                .iter()
                .any(|enough| name.eq_ignore_ascii_case(enough))
        })
    })
}

/// Link an account's contacts, or sign a known one (`email`) in again: Microsoft's page, then which
/// account signed in, and only then is anything saved. Another account than the one asked for is
/// refused. The people in PM and their links are never touched, so linking again matches by Microsoft's
/// id and creates nobody twice. `adding` refuses an account that is linked already.
#[tauri::command]
pub async fn link_outlook_contacts(
    window: tauri::Window,
    app: AppHandle,
    email: Option<String>,
    mode: SyncMode,
    adding: Option<bool>,
) -> Result<ContactsAccount> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let expected = email
        .map(|e| contacts_accounts::key_of(&e))
        .filter(|e| !e.is_empty());
    link_account(&app, expected, mode, adding == Some(true), None).await
}

/// [`link_outlook_contacts`] once the window and the owner are checked. `part` is this service's part of a
/// page that asked for everything (`commands::everything`), so nobody is asked again.
pub(super) async fn link_account(
    app: &AppHandle,
    expected: Option<String>,
    mode: SyncMode,
    adding: bool,
    part: Option<microsoft::Token>,
) -> Result<ContactsAccount> {
    let state = app.state::<AppState>();
    // The store the user linked from: Microsoft's page can stay open for minutes.
    let epoch = state.store_epoch();
    let token = match part {
        Some(part) => part,
        None => microsoft::run_consent(app, microsoft::CONTACTS_SCOPE, "Outlook Contacts").await?,
    };
    if !may_read(token.scope.as_deref()) {
        return Err(Error::Other(
            "Microsoft didn't give PM permission to read your contacts, so nothing was saved."
                .into(),
        ));
    }
    let (signed_in_as, _) = microsoft::me(&token).await?;
    let email = contacts_accounts::key_of(&signed_in_as);
    if let Some(expected) = expected.filter(|e| *e != email) {
        return Err(Error::Other(format!(
            "You chose {expected} but signed in as {email}. Pick the same account on Microsoft's \
             page. PM didn't keep the {email} sign-in."
        )));
    }
    // Before any keychain write: no token is kept for a store that is gone.
    store_unchanged(&state, epoch, "Microsoft")?;
    only_new(
        adding,
        || Ok(contacts_accounts::sync_mode_for(&*state.conn()?, outlook(&email))?.is_some()),
        &email,
        "Microsoft",
    )?;
    let token_key = contacts_accounts::microsoft_token_key(&email);
    let sign_in = NewSignIn::before_save(
        &*state.conn()?,
        &token_key,
        secrets::get_microsoft_token_for,
        secrets::clear_microsoft_token_for,
    )?;
    microsoft::save_consented_token(&token_key, &token).await?;
    let written = async {
        let conn = state.conn()?;
        // Checked again under the guard: the save above awaited.
        store_unchanged(&state, epoch, "Microsoft")?;
        record_link(&conn, &email, mode)?;
        AccountsRead::read(&conn)
    }
    .await;
    let read = sign_in.settle_locked(&state, written).await?;
    contacts_sync::start_first_sync_for(app, outlook(&email));
    people::announce_changed(app);
    account_from(&read, &email)
}

/// What a link writes, in the caller's one guard: the row and the mode, any pause gone (signing in asks
/// for the account to work again), and the last copy's note gone where it no longer describes the
/// account, as a Google link does. An account that had no row starts from nothing: every contact is
/// read, and against its categories too, which may have been left alone before.
fn record_link(conn: &Connection, email: &str, mode: SyncMode) -> Result<()> {
    let acct = outlook(email);
    let was_linked = contacts_accounts::is_linked_for(conn, acct)?;
    contacts_accounts::upsert_source_for(conn, acct)?;
    contacts_accounts::set_sync_mode_for(conn, acct, Some(mode))?;
    contacts_accounts::set_writing_choice_for(conn, acct, None)?;
    contacts_accounts::set_paused_for(conn, acct, None)?;
    if !was_linked {
        contacts_sync::choices::forget_versions(conn, acct)?;
    }
    if !was_linked || mode == SyncMode::Once {
        contacts_accounts::set_full_sync_for(conn, acct, None)?;
    }
    Ok(())
}

/// The account as the commands answer it. Reads the keychain, so no guard may be held.
fn account_from(read: &AccountsRead, email: &str) -> Result<ContactsAccount> {
    read.one(outlook(email), contacts_accounts::stored_token_scope_for)
        .ok_or_else(|| Error::Other("PM couldn't read the account back after saving it.".into()))
}

/// Let go of an account's Contacts sign-in, its row with it, and settle its settings: the mode becomes
/// `leave_mode`. The people and their links are never touched. `copied_in` is `Some(epoch)` for a Copy
/// once that has just finished, which lets go only if the account is still linked, still Copy once and in
/// the store the copy ran in; otherwise nothing happens and the answer is `false`.
async fn release(
    app: &AppHandle,
    email: &str,
    leave_mode: Option<SyncMode>,
    copied_in: Option<u64>,
) -> Result<bool> {
    let state = app.state::<AppState>();
    let token_key = contacts_accounts::microsoft_token_key(email);
    // The key's refresh lock, then the guard, as every sign-in change takes them: a refresh in flight
    // can't save its token back after the delete.
    let _refresh = oauth_loopback::refresh_lock(&token_key).await;
    let conn = state.conn()?;
    if let Some(epoch) = copied_in {
        if epoch != state.store_epoch() || !copy_is_done_with(&conn, email)? {
            return Ok(false);
        }
    }
    let clear = secrets::clear_microsoft_token_for;
    release_in(&conn, email, leave_mode, clear)?;
    Ok(true)
}

/// Whether an account whose copy has finished is still the one it was made for.
fn copy_is_done_with(conn: &Connection, email: &str) -> Result<bool> {
    let acct = outlook(email);
    Ok(contacts_accounts::is_linked_for(conn, acct)?
        && contacts_accounts::sync_mode_for(conn, acct)? == Some(SyncMode::Once))
}

/// The sign-in first: a keychain that fails stops here with the row still listed, or a live sign-in
/// would be left with nothing that names it.
fn release_in(
    conn: &Connection,
    email: &str,
    leave_mode: Option<SyncMode>,
    clear: impl Fn(&str) -> Result<()>,
) -> Result<()> {
    let acct = outlook(email);
    clear(&contacts_accounts::microsoft_token_key(email))?;
    contacts_accounts::remove_source_for(conn, acct)?;
    contacts_accounts::settle_after_sign_out_for(conn, acct, leave_mode)
}

/// Let go of the sign-in of a Copy once account whose copy has just finished (see [`release`]).
pub(crate) async fn release_finished_microsoft_copy(
    app: &AppHandle,
    email: &str,
    epoch: u64,
) -> Result<bool> {
    let email = contacts_accounts::key_of(email);
    release(app, &email, Some(SyncMode::Once), Some(epoch)).await
}

/// The Microsoft app registration is being cleared, which every sign-in needs: let go of every account's
/// contacts. The people and their links stay, as after Stop syncing.
pub(super) fn release_every_account(
    conn: &Connection,
    clear: impl Fn(&str) -> Result<()>,
) -> Result<()> {
    for email in contacts_accounts::linked_emails_of(conn, PROVIDER_MICROSOFT)? {
        release_in(conn, &email, None, &clear)?;
    }
    contacts_accounts::clear_all_of(conn, PROVIDER_MICROSOFT)
}

/// Switch an account from Keep in sync to Copy once: the sign-in goes and every link stays.
#[tauri::command]
pub async fn switch_outlook_contacts_to_copy_once(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<()> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let email = contacts_accounts::key_of(&email);
    let mode = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        contacts_accounts::sync_mode_for(&conn, outlook(&email))?
    };
    if mode != Some(SyncMode::Live) {
        return Err(Error::Other(
            "Only an account that is kept in sync can be switched to Copy once.".into(),
        ));
    }
    release(&app, &email, Some(SyncMode::Once), None).await?;
    people::announce_changed(&app);
    Ok(())
}

/// Stop syncing an account: the sign-in goes and every link is kept, so linking again matches by
/// Microsoft's id and nobody comes back twice.
#[tauri::command]
pub async fn stop_outlook_contacts(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<()> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    release(&app, &contacts_accounts::key_of(&email), None, None).await?;
    people::announce_changed(&app);
    Ok(())
}

/// Forget an account's links: it stops syncing first, or the next pass would bring everyone back as new
/// people. The people, their labels and everything else of theirs stay.
#[tauri::command]
pub async fn forget_outlook_contacts_links(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<ForgottenLinks> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let email = contacts_accounts::key_of(&email);
    release(&app, &email, None, None).await?;
    let forgotten = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        contacts_accounts::set_full_sync_for(&conn, outlook(&email), None)?;
        people::sources::forget_account_links(&conn, outlook(&email))?
    };
    people::announce_changed(&app);
    Ok(forgotten)
}

/// Read one account now, and answer with every account's state. Waits its turn behind a pass that is
/// already running.
#[tauri::command]
pub async fn sync_outlook_contacts_now(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<Vec<AccountStatus>> {
    require_people_main_window(&window)?;
    let email = contacts_accounts::key_of(&email);
    let only = Some(outlook(&email));
    contacts_sync::read_now(&app, only).await;
    read_sync_status(&app)
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;
    use crate::contacts_accounts::{ListsChoice, ListsMode};

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const ME: &str = "me@example.com";

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        (dir, conn)
    }

    fn link_a_person(conn: &Connection) {
        conn.execute(
            "INSERT INTO people(uid, display_name, sort_key) VALUES ('u1', 'Ann Example', 'ann')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, etag, state) \
             VALUES (?1, 'microsoft', ?2, 'a', 'v1', 'linked')",
            rusqlite::params![conn.last_insert_rowid(), ME],
        )
        .unwrap();
    }

    fn version(conn: &Connection) -> Option<String> {
        conn.query_row("SELECT etag FROM person_sources", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn a_permission_to_read_contacts_is_told_from_the_others() {
        for yes in [
            None,
            Some("openid Contacts.Read User.Read"),
            Some("https://graph.microsoft.com/contacts.read"),
        ] {
            assert!(may_read(yes), "{yes:?}");
        }
        for no in ["", "User.Read", "Contacts.Read.Shared", "Calendars.Read"] {
            assert!(!may_read(Some(no)), "{no}");
        }
    }

    #[test]
    fn a_new_link_reads_everyone_and_a_reconnect_goes_on_from_where_it_was() {
        let (_dir, conn) = store();
        link_a_person(&conn);
        record_link(&conn, ME, SyncMode::Live).unwrap();
        assert_eq!(version(&conn), None);
        conn.execute("UPDATE person_sources SET etag = 'v2'", [])
            .unwrap();
        contacts_accounts::set_paused_for(&conn, outlook(ME), Some("2026-12-29T10:00:00Z".into()))
            .unwrap();
        record_link(&conn, ME, SyncMode::Live).unwrap();
        assert_eq!(version(&conn).as_deref(), Some("v2"));
        let paused = contacts_accounts::paused_since_for(&conn, outlook(ME)).unwrap();
        assert_eq!(paused, None);
    }

    #[test]
    fn letting_go_takes_the_sign_in_first_and_leaves_the_links() {
        let (_dir, conn) = store();
        link_a_person(&conn);
        record_link(&conn, ME, SyncMode::Live).unwrap();
        // A keychain that fails leaves the account listed, so it can be tried again.
        let locked = |_: &str| -> Result<()> { Err(Error::Other("locked".into())) };
        assert!(release_in(&conn, ME, None, locked).is_err());
        assert!(contacts_accounts::is_linked_for(&conn, outlook(ME)).unwrap());

        let cleared = RefCell::new(Vec::new());
        let clear = |key: &str| {
            cleared.borrow_mut().push(key.to_string());
            Ok(())
        };
        release_in(&conn, ME, Some(SyncMode::Once), clear).unwrap();
        assert_eq!(
            *cleared.borrow(),
            ["microsoft_oauth_token_contacts::me@example.com"]
        );
        assert!(!contacts_accounts::is_linked_for(&conn, outlook(ME)).unwrap());
        assert_eq!(
            contacts_accounts::sync_mode_for(&conn, outlook(ME)).unwrap(),
            Some(SyncMode::Once)
        );
        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM person_sources", [], |r| r.get(0))
            .unwrap();
        assert_eq!(links, 1);
    }

    #[test]
    fn a_finished_copy_lets_go_only_of_the_account_it_was_made_for() {
        let (_dir, conn) = store();
        assert!(!copy_is_done_with(&conn, ME).unwrap());
        record_link(&conn, ME, SyncMode::Once).unwrap();
        assert!(copy_is_done_with(&conn, ME).unwrap());
        // The user chose Keep in sync while it was copying.
        record_link(&conn, ME, SyncMode::Live).unwrap();
        assert!(!copy_is_done_with(&conn, ME).unwrap());
    }

    #[test]
    fn clearing_the_app_registration_lets_go_of_every_outlook_account_and_no_other() {
        let (_dir, conn) = store();
        contacts_accounts::upsert_source(&conn, ME).unwrap();
        contacts_accounts::set_sync_mode(&conn, ME, Some(SyncMode::Live)).unwrap();
        for email in [ME, "two@example.com"] {
            record_link(&conn, email, SyncMode::Live).unwrap();
        }
        let off = ListsChoice {
            mode: ListsMode::Off,
            copied: None,
        };
        contacts_accounts::set_lists_for(&conn, outlook(ME), Some(off)).unwrap();
        release_every_account(&conn, |_| Ok(())).unwrap();
        for email in [ME, "two@example.com"] {
            assert!(!contacts_accounts::is_linked_for(&conn, outlook(email)).unwrap());
            let mode = contacts_accounts::sync_mode_for(&conn, outlook(email)).unwrap();
            assert_eq!(mode, None);
        }
        let lists = contacts_accounts::lists_for(&conn, outlook(ME)).unwrap();
        assert_eq!(lists, ListsChoice::default());
        assert!(contacts_accounts::is_linked(&conn, ME).unwrap());
    }
}
