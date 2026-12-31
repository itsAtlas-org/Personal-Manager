// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Google accounts for Contacts (PR B, spec 7.1 and 7.2): link an account, ask for the sending
//! consent, pause sending, switch to Copy once, Stop syncing and Forget this account's links. Thin
//! commands over [`crate::contacts_accounts`], which owns the rules.
//!
//! **Writing to Google (spec 7.5, I-40).** This module is also the one home of what PM sends: the
//! user's answers, the "In Google Contacts" switch and the waiting counts are commands here (each
//! only queues work in the store, in [`crate::contacts_sync::answers`]), and `contacts_io`, private
//! to this file, is the only code that sends a change to Google Contacts (consent time also asks
//! Google's userinfo endpoint which account signed in, with a GET of its own, before a token is
//! saved), with the dev allow-list enforced there. `scripts/check-contacts-write-fence.mjs` keeps
//! every name of it out of the model paths.
//!
//! Every command belongs to the main window (the Undo strips and confirmations are there), and
//! every one that signs in, signs out or forgets is the vault owner's, like every connector change.
//! The DB guard is never held across an `.await`, and a token is only ever saved under its key's
//! refresh lock. No command starts with `set_`. Errors are fixed words: no token, address or contact
//! value, and no body Google sent, ever reaches one (the one address named is the user's own
//! account, as Calendar's "you chose X but signed in as Y" names it).

use rusqlite::OptionalExtension;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::calendar_editing::{Choice, ConsentVerdict};
use crate::contacts_accounts::{
    self, AccountsRead, Acct, AcctKey, ContactsAccount, ListsMode, SyncMode,
};
use crate::contacts_sync::{
    self,
    wire::{PeopleWire, WireError},
};
use crate::error::{Error, Result};
use crate::people::{self, sources::ForgottenLinks};
use crate::{google, oauth_loopback, secrets, AppState};

use super::shared::{
    forget_write_grants, google_grant_token_keys, google_grant_users, only_new, own_client,
    pin_existing_grants, release_plan, require_people_main_window, store_unchanged, wrong_account,
    GoogleDisconnect, GoogleUse, GrantRelease, NewSignIn,
};
use super::vaults::require_vault_owner;

/// The accounts Contacts knows, each with how it is used and whether PM may send for it: those with
/// a sign-in, those restored without one ("Reconnect") and those that are only kept links ("Not
/// syncing"). Reads the keychain for what each token holds and no network.
#[tauri::command]
pub async fn contacts_google_status(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<Vec<ContactsAccount>> {
    require_people_main_window(&window)?;
    // The store under a short guard, the keychain after it is released: a keychain can wait on an
    // unlock prompt, and the guard would hold the whole app behind it.
    let read = {
        let conn = state.conn()?;
        AccountsRead::read(&conn)?
    };
    Ok(read.all(contacts_accounts::stored_token_scope_for))
}

/// What a link did.
#[derive(Debug, Serialize)]
pub struct LinkedContacts {
    pub account: ContactsAccount,
    /// The account had sending on or paused before this link, which asked for reading only, so
    /// sending is off now and the page says so ("Connecting again gave PM reading only…").
    pub sending_turned_off: bool,
    /// Sending was allowed with everything else and is left paused, because changes wait to be sent.
    #[serde(skip)]
    pub held: bool,
}

/// What Forget this account's links did: the sign-in it let go of, and the links it deleted.
#[derive(Debug, Serialize)]
pub struct ForgotLinks {
    pub disconnect: GoogleDisconnect,
    pub forgotten: ForgottenLinks,
}

/// One account as the status list shows it, from the store half read under the guard (the caller
/// drops the guard first: this reads the keychain).
fn account_from(read: &AccountsRead, email: &str) -> Result<ContactsAccount> {
    read.one(
        Acct::google(email),
        contacts_accounts::stored_token_scope_for,
    )
    .ok_or_else(|| Error::Other("PM couldn't read the account back after saving it.".into()))
}

/// The store changed (another vault opened) while Google's page was open: nothing may be saved for
/// the store the user started in, so the sign-in is dropped in fixed words.
fn require_same_store(state: &AppState, epoch: u64) -> Result<()> {
    store_unchanged(state, epoch, "Google")
}

/// Link a Google account for Contacts, in the mode the user chose (Copy once or Keep in sync).
///
/// Asks Google for reading only (`contacts.readonly`, plus the address scope and `openid`), through
/// Google's own account chooser, and classifies the consent before anything is saved: the read box
/// unticked saves nothing, and another account than `email` (when the user is reconnecting a known
/// one) is refused. The account's address is read from Google's OpenID Connect userinfo endpoint,
/// which is also how a first link, which expects nobody, learns who signed
/// in. `client_id` and `client_secret` sign in through the account's own Cloud project (an
/// Advanced-Protection account), as Calendar's connect does.
///
/// A read-only link turns sending off even when the account had it: only the sending consent
/// ([`ask_contacts_sending_consent`]) turns it on. The people in PM and their links to Google are
/// never touched, so linking an account again matches by Google's id and creates nobody twice. `adding`
/// refuses an account that is linked already.
#[tauri::command]
pub async fn link_google_contacts(
    window: tauri::Window,
    app: AppHandle,
    email: Option<String>,
    mode: SyncMode,
    client_id: Option<String>,
    client_secret: Option<String>,
    adding: Option<bool>,
) -> Result<LinkedContacts> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let own = own_client(client_id, client_secret)?;
    let expected = email
        .map(|e| contacts_accounts::key_of(&e))
        .filter(|e| !e.is_empty());
    link_account(&app, own, expected, mode, adding == Some(true), None).await
}

/// [`link_google_contacts`] once the window and the owner are checked. `part` is this service's part of a
/// page that asked for everything (`commands::everything`): nobody is asked again, and sending is turned
/// on if it holds the permission. With changes waiting it is left paused, because turning it on sends them
/// and nobody was asked about that (I-16).
pub(super) async fn link_account(
    app: &AppHandle,
    own: Option<(String, String)>,
    expected: Option<String>,
    mode: SyncMode,
    adding: bool,
    part: Option<google::Token>,
) -> Result<LinkedContacts> {
    let state = app.state::<AppState>();
    // The store the user linked from: Google's page can stay open for minutes.
    let epoch = state.store_epoch();
    let scopes = google::contacts_link_scopes();
    let sends = part
        .as_ref()
        .and_then(|t| t.scope.as_deref())
        .is_some_and(|s| google::scope_set_has(s, google::CONTACTS_SCOPE));
    let token = match (part, &own, &expected) {
        (Some(part), ..) => part,
        (None, Some((id, secret)), _) => {
            google::run_consent_with_client(
                app,
                &scopes,
                "Google Contacts",
                id.clone(),
                secret.clone(),
            )
            .await?
        }
        // Reconnecting a known account: through the client that minted its token, starting Google's
        // chooser on it.
        (None, None, Some(known)) => {
            google::run_consent_for_key(
                app,
                &contacts_accounts::token_key(known),
                known,
                &scopes,
                "Google Contacts",
            )
            .await?
        }
        (None, None, None) => google::run_consent(app, &scopes, "Google Contacts").await?,
    };
    let granted = token.scope.clone().unwrap_or_default();
    // Which account signed in is asked only once the read box was ticked: without it nothing is
    // saved anyway, and the user hears about that box rather than the address.
    let signed_in_as = if google::scope_set_has(&granted, google::CONTACTS_READONLY_SCOPE) {
        Some(contacts_accounts::fetch_signed_in_address(&token).await?)
    } else {
        None
    };
    match contacts_accounts::classify_consent(
        expected.as_deref(),
        &granted,
        signed_in_as.as_deref(),
    ) {
        ConsentVerdict::ReadonlyMissing => return Err(read_unticked()),
        ConsentVerdict::WrongAccount { signed_in_as } => {
            return Err(wrong_account(
                expected.as_deref().unwrap_or_default(),
                &signed_in_as,
            ))
        }
        // Both mean the right account, and that PM may read there.
        ConsentVerdict::Enabled | ConsentVerdict::WriteDeclined => {}
    }
    let Some(email) = signed_in_as else {
        return Err(read_unticked());
    };
    // Before any keychain write: no token or client is kept for a store that is gone.
    require_same_store(&state, epoch)?;
    // One with no mode was let go of and only has its links left, so it can be linked anew.
    only_new(
        adding,
        || Ok(contacts_accounts::sync_mode(&*state.conn()?, &email)?.is_some()),
        &email,
        "Google",
    )?;
    if let Some((id, secret)) = &own {
        let keys = google_grant_token_keys(&*state.conn()?, &email)?;
        pin_existing_grants(&keys).await?;
        secrets::set_google_client_for_account(&email, id, secret)?;
    }
    let token_key = contacts_accounts::token_key(&email);
    let sign_in = NewSignIn::before_save(
        &*state.conn()?,
        &token_key,
        secrets::get_google_token_for,
        secrets::clear_google_token_for,
    )?;
    google::save_consented_token(&token_key, &token).await?;
    let written = async {
        let conn = state.conn()?;
        // Checked again under the guard: the save above awaited.
        require_same_store(&state, epoch)?;
        let had_sending = record_link(&conn, &email, mode)?;
        let held = sends && send_with_everything(&conn, &email)? == Choice::Paused;
        Ok::<_, Error>((AccountsRead::read(&conn)?, had_sending && !sends, held))
    }
    .await;
    let (read, sending_turned_off, held) = sign_in.settle_locked(&state, written).await?;
    let account = account_from(&read, &email)?;
    if sends {
        // As after the sending consent: the duplicates report counts who sends (I-16).
        people::announce_changed(app);
    }
    contacts_sync::start_first_sync(app, &email);
    Ok(LinkedContacts {
        account,
        sending_turned_off,
        held,
    })
}

/// What a link writes to the store, in the caller's one guard: the account's row and mode, its sending
/// choice gone (a read-only consent can't carry sending along; the grant on record stays) and, when
/// it could no longer describe the account, the last copy's note gone too, so the status reads the
/// new link's own state and not the date and skipped count of a copy made under an earlier link.
/// The note goes for an account with no row before this link (new, or let go of after a copy) and
/// for Copy once, whose pass is always a full one and writes it again; a Keep in sync link of an
/// account that still has its row (a reconnect) keeps it, because its next pass resumes from the
/// stored token and is not a full sync, so nothing would write the note back. Says whether sending
/// was on.
fn record_link(conn: &rusqlite::Connection, email: &str, mode: SyncMode) -> Result<bool> {
    let was_linked = contacts_accounts::is_linked(conn, email)?;
    contacts_accounts::upsert_source(conn, email)?;
    contacts_accounts::set_sync_mode(conn, email, Some(mode))?;
    let had_sending = contacts_accounts::writing_choice(conn, email)?.is_some();
    contacts_accounts::set_writing_choice(conn, email, None)?;
    // Signing in again asks for the account to work again, so a pause doesn't outlast it.
    contacts_accounts::set_paused_for(conn, Acct::google(email), None)?;
    if !was_linked || mode == SyncMode::Once {
        contacts_accounts::set_full_sync(conn, email, None)?;
    }
    Ok(had_sending)
}

/// Sending, allowed with everything else: on, or paused while changes from before wait to be sent.
fn send_with_everything(conn: &rusqlite::Connection, email: &str) -> Result<Choice> {
    let waiting = contacts_sync::outbound::waiting_counts(conn, Acct::google(email))?;
    let none = [
        waiting.changes,
        waiting.deletes,
        waiting.labels_renamed,
        waiting.labels_deleted,
    ] == [0; 4];
    let choice = if none { Choice::On } else { Choice::Paused };
    contacts_accounts::set_writing_choice(conn, email, Some(choice))?;
    contacts_accounts::mark_write_granted(conn, email)?;
    Ok(choice)
}

/// The read box was unticked on Google's screen.
fn read_unticked() -> Error {
    Error::Other(
        "Google didn't give PM permission to see your contacts, so nothing changed. Try again and \
         leave the box ticked: PM needs to see your contacts to copy them into People."
            .into(),
    )
}

/// Ask for the sending consent: a second sign-in for `contacts.readonly contacts`, stated in full,
/// through the client that minted the account's token, starting Google's chooser on that account.
/// Only Keep in sync accounts can send. Classified before anything is saved: another account, or the
/// read box unticked, changes nothing; the write box unticked keeps the fresh read-only token and
/// leaves sending off. Returns the account as it stands.
#[tauri::command]
pub async fn ask_contacts_sending_consent(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<ContactsAccount> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let email = contacts_accounts::key_of(&email);
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let live = |conn: &rusqlite::Connection| -> Result<bool> {
        Ok(contacts_accounts::is_linked(conn, &email)?
            && contacts_accounts::sync_mode(conn, &email)? == Some(SyncMode::Live))
    };
    if !live(&*state.conn()?)? {
        return Err(Error::Other(
            "Sending your changes to Google works with Keep in sync. Link this Google account \
             with Keep in sync first."
                .into(),
        ));
    }
    let token_key = contacts_accounts::token_key(&email);
    let token = google::run_consent_for_key(
        &app,
        &token_key,
        &email,
        &google::contacts_sending_scopes(),
        "Google Contacts sending",
    )
    .await?;
    let granted = token.scope.clone().unwrap_or_default();
    let signed_in_as = if google::scope_set_has(&granted, google::CONTACTS_READONLY_SCOPE) {
        Some(contacts_accounts::fetch_signed_in_address(&token).await?)
    } else {
        None
    };
    let verdict =
        contacts_accounts::classify_consent(Some(&email), &granted, signed_in_as.as_deref());
    match &verdict {
        ConsentVerdict::ReadonlyMissing => return Err(read_unticked()),
        ConsentVerdict::WrongAccount { signed_in_as } => {
            return Err(wrong_account(&email, signed_in_as))
        }
        ConsentVerdict::Enabled | ConsentVerdict::WriteDeclined => {}
    }
    // Check, save and record as one step: the key's refresh lock (so a refresh in flight can't save
    // the old token over this one), then the DB guard, which Stop syncing holds across its own
    // delete. Lock order matches `release_sign_in`: refresh lock, then DB.
    let _refresh = oauth_loopback::refresh_lock(&token_key).await;
    let read = {
        let conn = state.conn()?;
        // Another vault opened while Google's page was open: this store never linked the token.
        require_same_store(&state, epoch)?;
        // Stopped, or switched to Copy once, while Google's page was open: saving now would leave a
        // token (and a write grant) nobody asked to keep.
        if !live(&conn)? {
            return Err(Error::Other(
                "This account was stopped while Google was asking, so PM didn't keep the sign-in."
                    .into(),
            ));
        }
        google::save_token(&token_key, &token)?;
        if verdict == ConsentVerdict::Enabled {
            contacts_accounts::set_writing_choice(&conn, &email, Some(Choice::On))?;
            contacts_accounts::mark_write_granted(&conn, &email)?;
        } else {
            contacts_accounts::set_writing_choice(&conn, &email, None)?;
        }
        AccountsRead::read(&conn)?
    };
    // Sending may have just come on: the open duplicates report counts Google contacts against the
    // accounts that send, so it reads again (I-16: a merge that will reach Google says so).
    people::announce_changed(&app);
    // The read-back asks the keychain, so it waits for the guard to go.
    account_from(&read, &email)
}

/// Switch sending off (`paused`) or back on for an account that has it turned on, without asking
/// Google: the permission stays granted, PM just stops using it. Returns the account as it stands.
#[tauri::command]
pub async fn pause_contacts_sending(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    email: String,
    paused: bool,
) -> Result<ContactsAccount> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let choice = if paused { Choice::Paused } else { Choice::On };
    let read = {
        let conn = state.conn()?;
        if contacts_accounts::writing_choice(&conn, &email)?.is_none() {
            return Err(Error::Other(
                "Sending isn't turned on for this account.".into(),
            ));
        }
        contacts_accounts::set_writing_choice(&conn, &email, Some(choice))?;
        AccountsRead::read(&conn)?
    };
    // Resuming puts the account back in the sending set, pausing takes it out: the duplicates
    // report's Google sentence follows (I-16).
    people::announce_changed(&app);
    account_from(&read, &email)
}

/// Let go of an account's Contacts sign-in: revoke it at Google only when Contacts was the grant's
/// last user ([`release_plan`]), delete the token, forget the account's own Cloud project when
/// nothing else uses it, drop the Contacts row, and settle the settings
/// ([`contacts_accounts::settle_after_sign_out`]: the mode becomes `leave_mode`, sending reads Off).
/// The people and their links are never touched. Shared by Stop syncing, switching to Copy once,
/// Forget links and, in the read path, a Copy once that has finished copying
/// ([`release_finished_copy`], which only lets go if nothing changed meanwhile).
pub(crate) async fn release_sign_in(
    app: &AppHandle,
    email: &str,
    leave_mode: Option<SyncMode>,
) -> Result<GoogleDisconnect> {
    release_inner(app, email, leave_mode, None)
        .await?
        .ok_or_else(|| Error::Other("PM didn't let go of the sign-in.".into()))
}

/// Let go of the sign-in of a Copy once account whose copy has just finished, but only if it is still
/// that account in the store the copy was made in: linked, in Copy once mode, and `epoch` still the
/// open store's. The pass ran for a while with no lock, so the user may have chosen Keep in sync, or
/// Stop syncing, or opened another vault meanwhile; then this does nothing (`false`) and the account
/// is exactly as they left it. Checked under the refresh lock and the DB guard, the same ones every
/// sign-in change takes.
pub(crate) async fn release_finished_copy(
    app: &AppHandle,
    email: &str,
    epoch: u64,
) -> Result<bool> {
    Ok(release_inner(app, email, Some(SyncMode::Once), Some(epoch))
        .await?
        .is_some())
}

/// Whether a release is still owed, the whole decision in one pure fn so a test can pin every
/// half of it. Not a finished copy (`copied_in` is `None`: Stop syncing, Forget, a switch) it is
/// always owed. A finished copy lets go of the sign-in only in the store it ran in (`copied_in` is
/// still the open `now`: a vault opened meanwhile has its own account of this address, which a
/// release must not reach) and only while the account is still linked and still Copy once
/// (choosing Keep in sync, Stop syncing or Forget while the pass ran leaves it as it is).
fn copy_release_still_owed(
    copied_in: Option<u64>,
    now: u64,
    linked: bool,
    mode: Option<SyncMode>,
) -> bool {
    match copied_in {
        None => true,
        Some(epoch) => epoch == now && linked && mode == Some(SyncMode::Once),
    }
}

/// [`copy_release_still_owed`] for the account as the store holds it: the one question
/// [`release_inner`] asks, before the revoke and again after it.
fn release_still_owed(
    conn: &rusqlite::Connection,
    email: &str,
    copied_in: Option<u64>,
    now: u64,
) -> Result<bool> {
    Ok(copy_release_still_owed(
        copied_in,
        now,
        contacts_accounts::is_linked(conn, email)?,
        contacts_accounts::sync_mode(conn, email)?,
    ))
}

/// The one release: `copied_in` is `Some(epoch)` for a finished copy (see [`release_finished_copy`]),
/// which does nothing, and says so with `None`, when the account or the store is no longer what the
/// copy ran in.
async fn release_inner(
    app: &AppHandle,
    email: &str,
    leave_mode: Option<SyncMode>,
    copied_in: Option<u64>,
) -> Result<Option<GoogleDisconnect>> {
    let state = app.state::<AppState>();
    let email = contacts_accounts::key_of(email);
    let token_key = contacts_accounts::token_key(&email);
    // The key's refresh lock, taken before the DB guard and held through the delete (and the revoke),
    // so a refresh already in flight can't save its token back after it, and no link, switch or Stop
    // syncing can change the account between the check below and the delete.
    let _refresh = oauth_loopback::refresh_lock(&token_key).await;
    let still_owed = |conn: &rusqlite::Connection| -> Result<bool> {
        release_still_owed(conn, &email, copied_in, state.store_epoch())
    };
    // Read the account's users under a short lock, released before the revoke's await.
    let plan = {
        let conn = state.conn()?;
        if !still_owed(&conn)? {
            return Ok(None);
        }
        release_plan(&google_grant_users(&conn, &email)?, GoogleUse::Contacts)
    };
    // Sever the grant at Google's end BEFORE forgetting the local token (best-effort, like the other
    // disconnects), and only as the account's last user: a revoke ends the grant for every feature.
    if plan.revoke {
        if let Ok(Some(blob)) = secrets::get_google_token_for(&token_key) {
            let _ = google::revoke(blob.expose()).await;
        }
    }
    let conn = state.conn()?;
    // The revoke awaited: a vault opened meanwhile has its own account of this address, which the
    // delete below must not reach.
    if !still_owed(&conn)? {
        return Ok(None);
    }
    // The token first, and a real keychain failure stops here with the row still listed: dropping the
    // row over a token that wouldn't clear would orphan a live sign-in with nothing left to clear it.
    secrets::clear_google_token_for(&token_key)?;
    if plan.forget_account_client {
        secrets::clear_google_client_for_account(&email)?;
    }
    settle_store(&conn, &email, &plan, leave_mode)?;
    // A grant Google keeps still carries the permission to change contacts if sending was ever on
    // (it outlives the choice); a revoke ended it, and the note must not claim otherwise.
    let contacts_write = !plan.revoke && contacts_accounts::write_granted(&conn, &email)?;
    Ok(Some(GoogleDisconnect {
        kept_for: plan.kept_for,
        calendar_write: false,
        contacts_write,
    }))
}

/// The store half of [`release_sign_in`]: the row goes, the settings settle, and a revoke ends the
/// write grants with the rest. Pure over the store, so it is tested without a keychain.
fn settle_store(
    conn: &rusqlite::Connection,
    email: &str,
    plan: &GrantRelease,
    leave_mode: Option<SyncMode>,
) -> Result<()> {
    contacts_accounts::remove_source(conn, email)?;
    contacts_accounts::settle_after_sign_out(conn, email, leave_mode)?;
    if plan.revoke {
        forget_write_grants(conn, email)?;
    }
    Ok(())
}

/// Switch an account from Keep in sync to Copy once: the sign-in is let go (revoked only if Contacts
/// was the grant's last user), sending reads Off, and every link stays. Linking again, with Keep in
/// sync, signs in and matches everyone by Google's id.
#[tauri::command]
pub async fn switch_contacts_to_copy_once(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<GoogleDisconnect> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let live = contacts_accounts::sync_mode(&*state.conn()?, &email)? == Some(SyncMode::Live);
    if !live {
        return Err(Error::Other(
            "Only an account that is kept in sync can be switched to Copy once.".into(),
        ));
    }
    let left = release_sign_in(&app, &email, Some(SyncMode::Once)).await?;
    // Sending reads Off now: the duplicates report drops its Google sentence (I-16).
    people::announce_changed(&app);
    Ok(left)
}

/// Stop syncing an account: the sign-in is let go (revoked only if Contacts was the grant's last
/// user), sending reads Off, and every link is **kept**, shown "Not syncing", so linking again
/// matches by Google's id, tombstones included, and nobody comes back twice.
#[tauri::command]
pub async fn stop_contacts_syncing(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<GoogleDisconnect> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let left = release_sign_in(&app, &email, None).await?;
    // Same as switching to Copy once: sending reads Off, so the report re-reads (I-16).
    people::announce_changed(&app);
    Ok(left)
}

/// Forget this account's links. It stops syncing first (so the next pass can't list every contact
/// again and bring each one back as a new person), then deletes the account's `person_sources` and
/// `label_sources`, tombstones and waiting Google deletes included. People, labels and everything
/// else of theirs are never touched, and a waiting delete is dropped, not sent.
#[tauri::command]
pub async fn forget_contacts_links(
    window: tauri::Window,
    app: AppHandle,
    email: String,
) -> Result<ForgotLinks> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let email = contacts_accounts::key_of(&email);
    let disconnect = release_sign_in(&app, &email, None).await?;
    let forgotten = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        // What the last copy left out is about links that are gone now.
        contacts_accounts::set_full_sync(&conn, &email, None)?;
        people::sources::forget_account_links(&conn, Acct::google(&email))?
    };
    people::announce_changed(&app);
    Ok(ForgotLinks {
        disconnect,
        forgotten,
    })
}

/// Turn an account's Sync to Paused or back On, for any provider. Paused: nothing is read or sent,
/// and the sign-in, the links and everything waiting stay. On: it is read at once, from where it
/// stopped. `hold_sending` leaves sending Paused on the way back (changes waited, the user was asked
/// and said "Not now").
#[tauri::command]
pub async fn pause_contacts_syncing(
    window: tauri::Window,
    app: AppHandle,
    provider: String,
    email: String,
    paused: bool,
    hold_sending: bool,
) -> Result<ContactsAccount> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let email = contacts_accounts::key_of(&email);
    let acct = Acct::new(&provider, &email);
    let state = app.state::<AppState>();
    let (read, run) = {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        let run = contacts_sync::choices::set_paused(&tx, acct, paused, hold_sending)?;
        tx.commit()?;
        (AccountsRead::read(&conn)?, run)
    };
    if run {
        contacts_sync::start_first_sync_for(&app, acct);
    }
    // The duplicates report's Google sentence follows the sending switch (I-16).
    people::announce_changed(&app);
    read.one(acct, contacts_accounts::stored_token_scope_for)
        .ok_or_else(|| Error::Other("PM couldn't read the account back after saving it.".into()))
}

/// Choose what an account does with its lists, for any provider: keep them in sync, copy them once,
/// or leave them alone. A paused account takes the choice at its next pass. `hold_sending` leaves
/// sending Paused (keeping them in sync would send label changes PM made meanwhile, the user was
/// asked and said "Not now").
#[tauri::command]
pub async fn choose_contacts_lists(
    window: tauri::Window,
    app: AppHandle,
    provider: String,
    email: String,
    mode: ListsMode,
    hold_sending: bool,
) -> Result<ContactsAccount> {
    require_people_main_window(&window)?;
    require_vault_owner(&app)?;
    let email = contacts_accounts::key_of(&email);
    let acct = Acct::new(&provider, &email);
    let state = app.state::<AppState>();
    let (read, run) = {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        let run = contacts_sync::choices::set_lists(&tx, acct, mode, hold_sending)?;
        tx.commit()?;
        (AccountsRead::read(&conn)?, run)
    };
    if run {
        contacts_sync::start_first_sync_for(&app, acct);
    }
    // As after a pause: the duplicates report follows the sending switch.
    people::announce_changed(&app);
    read.one(acct, contacts_accounts::stored_token_scope_for)
        .ok_or_else(|| Error::Other("PM couldn't read the account back after saving it.".into()))
}

/// Every Contacts account's sync state: its mode, when it last synced, whether Google signed it out,
/// how many changes wait for the user, and whether it is offline or backing off. Reads the store and
/// what the sync remembers; no network, no keychain.
#[tauri::command]
pub async fn contacts_sync_status(
    window: tauri::Window,
    app: AppHandle,
) -> Result<Vec<contacts_sync::status::AccountStatus>> {
    require_people_main_window(&window)?;
    read_sync_status(&app)
}

/// Read what is due from Google now, for one account or every one, and answer with the state it left.
/// Waits its turn behind a pass that is already running.
#[tauri::command]
pub async fn sync_contacts_now(
    window: tauri::Window,
    app: AppHandle,
    email: Option<String>,
) -> Result<Vec<contacts_sync::status::AccountStatus>> {
    require_people_main_window(&window)?;
    let only = email.map(|e| contacts_accounts::key_of(&e));
    contacts_sync::read_now(&app, only.as_deref().map(Acct::google)).await;
    read_sync_status(&app)
}

/// The People tab opened or the window gained focus: read what is due, in the background, at most
/// once a minute. Answers at once.
#[tauri::command]
pub fn sync_contacts_if_due(window: tauri::Window, app: AppHandle) -> Result<()> {
    require_people_main_window(&window)?;
    contacts_sync::poke(&app);
    Ok(())
}

/// What waits for the user: fields both sides changed, people deleted in Google Contacts, and labels
/// deleted or renamed onto another label's name in Google. Nothing resolves silently; the answers are
/// separate commands.
#[tauri::command]
pub async fn list_contacts_changes_to_check(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<Vec<contacts_sync::status::ChangeItem>> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    contacts_sync::status::changes(&conn, None)
}

/// Which of PM, Google and iCloud each thing of a person is in, by what PM and each account last agreed
/// on; with no person, only the linked accounts and what each has no place for. Reads the store: no
/// network, and no contact value in the answer.
#[tauri::command]
pub async fn contacts_stored_where(
    window: tauri::Window,
    state: State<'_, AppState>,
    person_id: Option<i64>,
) -> Result<contacts_sync::stored_where::Stored> {
    require_people_main_window(&window)?;
    let sending = sending_accounts(&state)?;
    let conn = state.conn()?;
    contacts_sync::stored_where::stored_where(&conn, person_id, &sending)
}

/// The sync status of every account, read under one short guard.
pub(super) fn read_sync_status(
    app: &AppHandle,
) -> Result<Vec<contacts_sync::status::AccountStatus>> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let epoch = state.store_epoch();
    let now = chrono::Utc::now();
    contacts_sync::status::account_statuses(&conn, |acct| {
        state.contacts_sync.live_of(acct, epoch, now)
    })
}

// --- what PM sends, and what the user decides about it ----------------------------------------------------

/// Whether an account's sending is on now, checked before a command queues something for its
/// provider. The keychain is asked first and the guard taken after.
fn require_sending_for(state: &AppState, acct: Acct<'_>) -> Result<()> {
    let scope = contacts_accounts::stored_token_scope_for(acct).flatten();
    let conn = state.conn()?;
    sending_gate(&conn, acct, scope.as_deref())
}

/// The refusal itself, apart from the keychain and the guard so it can be tested on its own.
fn sending_gate(conn: &rusqlite::Connection, acct: Acct<'_>, scope: Option<&str>) -> Result<()> {
    if contacts_sync::outbound::sending_on(conn, acct, scope)? {
        return Ok(());
    }
    if !contacts_accounts::can_send(acct.provider) {
        return Err(Error::Other(
            "PM only reads Outlook, so nothing can be sent to that account.".into(),
        ));
    }
    let place = match acct.provider {
        people::PROVIDER_ICLOUD => "iCloud",
        _ => "Google",
    };
    Err(Error::Other(format!(
        "Turn on sending to {place} for that account first."
    )))
}

/// The accounts that hold these account sources (a vCard file's card has none), each once, in the
/// order met.
fn accounts_of_sources(conn: &rusqlite::Connection, source_ids: &[i64]) -> Result<Vec<AcctKey>> {
    let mut found = Vec::new();
    for id in source_ids {
        let acct: Option<AcctKey> = conn
            .query_row(
                "SELECT provider, account FROM person_sources WHERE id = ?1 AND provider <> ?2",
                rusqlite::params![id, people::PROVIDER_VCARD],
                |r| {
                    Ok(AcctKey {
                        provider: r.get(0)?,
                        email: r.get(1)?,
                    })
                },
            )
            .optional()?;
        if let Some(acct) = acct {
            if !found.contains(&acct) {
                found.push(acct);
            }
        }
    }
    Ok(found)
}

/// [`require_sending_for`] the account of each source a Trash asks to delete at its provider: the
/// tick is offered only where PM is sending, so the backend holds the same line as the screen.
pub(crate) fn require_sending_for_sources(state: &AppState, source_ids: &[i64]) -> Result<()> {
    let accts = {
        let conn = state.conn()?;
        accounts_of_sources(&conn, source_ids)?
    };
    for acct in &accts {
        require_sending_for(state, acct.as_acct())?;
    }
    Ok(())
}

/// The accounts PM is sending for right now, by provider and lowercase address: what a merge's
/// confirmation counts its contacts against (I-16). The store's half is read under a short guard and
/// the keychain's after it is released, so call this before taking the guard for the merge's own
/// read.
pub(crate) fn sending_accounts(state: &AppState) -> Result<Vec<AcctKey>> {
    let read = {
        let conn = state.conn()?;
        AccountsRead::read(&conn)?
    };
    Ok(sending_in(&read, contacts_accounts::stored_token_scope_for))
}

/// [`sending_accounts`] from what the store holds and what each token holds, so a test builds both.
fn sending_in(
    read: &AccountsRead,
    stored_scope: impl Fn(Acct<'_>) -> Option<Option<String>>,
) -> Vec<AcctKey> {
    read.all(stored_scope)
        .into_iter()
        // A paused account keeps its sending switch On but sends nothing until Sync is on again,
        // and turning it on asks first with the counts. Nor does an Apple account with no password
        // (a restored vault), whose switch is PM's own.
        .filter(|a| {
            a.sending == contacts_accounts::SendingStatus::On
                && a.paused_since.is_none()
                && a.signed_in
        })
        .map(|a| AcctKey {
            provider: a.provider,
            email: a.email,
        })
        .collect()
}

/// What waits to be sent for an account: the people with changes PM owes it, and the contacts
/// waiting to be deleted. Turning sending on with any waiting asks first (E21), and the confirm
/// counts both.
#[derive(Serialize)]
pub struct WaitingChanges {
    pub changes: usize,
    pub deletes: usize,
    /// Labels renamed or deleted in PM that the account hasn't been told about: counted apart, since
    /// they are not people or contacts.
    pub labels_renamed: usize,
    pub labels_deleted: usize,
    /// New lists that would be made at Apple ([`contacts_sync::choices::lists_to_make`]).
    pub lists_new: usize,
}

/// The people with changes, and the contacts waiting to be deleted, for an account of any provider.
/// `lists_kept` asks about the choice before it is made: what would wait if its lists were kept in sync
/// from now on.
#[tauri::command]
pub async fn contacts_waiting_changes(
    window: tauri::Window,
    state: State<'_, AppState>,
    provider: String,
    email: String,
    lists_kept: bool,
) -> Result<WaitingChanges> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let email = contacts_accounts::key_of(&email);
    let acct = Acct::new(&provider, &email);
    let waiting = if lists_kept {
        contacts_sync::choices::waiting_if_kept(&conn, acct)?
    } else {
        contacts_sync::outbound::waiting_counts(&conn, acct)?
    };
    Ok(WaitingChanges {
        changes: waiting.changes,
        deletes: waiting.deletes,
        labels_renamed: waiting.labels_renamed,
        labels_deleted: waiting.labels_deleted,
        lists_new: contacts_sync::choices::lists_to_make(&conn, acct, lists_kept)?,
    })
}

/// Answer one "same field changed" question: Keep PM's, Use Google's, or Keep both.
#[tauri::command]
pub async fn answer_contacts_conflict(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    source_id: i64,
    which: contacts_sync::answers::ConflictRef,
    answer: contacts_sync::answers::ConflictAnswer,
) -> Result<()> {
    require_people_main_window(&window)?;
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        contacts_sync::answers::answer_conflict(&tx, source_id, &which, answer)?;
        tx.commit()?;
    }
    people::announce_changed(&app);
    Ok(())
}

/// Answer "this contact was deleted in Google Contacts": Keep in PM only, Move to Trash, or Add back
/// to Google (only for an account that is sending).
#[tauri::command]
pub async fn answer_contacts_deleted(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    source_id: i64,
    answer: contacts_sync::answers::DeletedAnswer,
) -> Result<()> {
    require_people_main_window(&window)?;
    if answer == contacts_sync::answers::DeletedAnswer::AddBack {
        // The source's own provider: an Apple link at an address that sends to Google sends nothing.
        let (provider, acct): (String, String) = state.conn()?.query_row(
            "SELECT provider, account FROM person_sources WHERE id = ?1",
            rusqlite::params![source_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        require_sending_for(&state, Acct::new(&provider, &acct))?;
    }
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        contacts_sync::answers::answer_deleted(&tx, source_id, answer)?;
        tx.commit()?;
    }
    people::announce_changed(&app);
    Ok(())
}

/// Answer "this contact changed after you deleted them in PM", for either provider: delete it there
/// anyway (only for an account that is sending; PM reads it once more first), or keep it there and stop
/// syncing it.
#[tauri::command]
pub async fn answer_contacts_changed_delete(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    source_id: i64,
    answer: contacts_sync::answers::ChangedDeleteAnswer,
) -> Result<()> {
    require_people_main_window(&window)?;
    if answer == contacts_sync::answers::ChangedDeleteAnswer::DeleteAnyway {
        require_sending_for_sources(&state, &[source_id])?;
    }
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        contacts_sync::answers::answer_changed_delete(&tx, source_id, answer)?;
        tx.commit()?;
    }
    people::announce_changed(&app);
    Ok(())
}

/// Answer "this list changed after you deleted its label in PM", for an iCloud list (by the path the
/// question names it by): delete it there anyway (only for an account that is sending; PM reads it once
/// more first), or keep it, when it comes back as a label.
#[tauri::command]
pub async fn answer_contacts_changed_list_delete(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    provider: String,
    email: String,
    list: String,
    answer: contacts_sync::answers::ChangedDeleteAnswer,
) -> Result<()> {
    require_people_main_window(&window)?;
    let email = contacts_accounts::key_of(&email);
    let acct = Acct::new(&provider, &email);
    if answer == contacts_sync::answers::ChangedDeleteAnswer::DeleteAnyway {
        require_sending_for(&state, acct)?;
    }
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        contacts_sync::answers::answer_changed_list_delete(&tx, acct, &list, answer)?;
        tx.commit()?;
    }
    people::announce_changed(&app);
    Ok(())
}

/// The user has read that PM can't change the iCloud list of this label: what they change about it stays in
/// PM, and they aren't told again.
#[tauri::command]
pub async fn answer_contacts_unwritable_list(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    provider: String,
    email: String,
    label_id: i64,
) -> Result<()> {
    require_people_main_window(&window)?;
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        let email = contacts_accounts::key_of(&email);
        let acct = Acct::new(&provider, &email);
        contacts_sync::answers::answer_unwritable_list(&tx, acct, label_id)?;
        tx.commit()?;
    }
    people::announce_changed(&app);
    Ok(())
}

/// Answer "the label X was deleted in Google Contacts": delete it in PM, or keep it in PM only.
#[tauri::command]
pub async fn answer_contacts_label_deleted(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    provider: String,
    email: String,
    label_id: i64,
    answer: contacts_sync::answers::LabelDeletedAnswer,
) -> Result<()> {
    require_people_main_window(&window)?;
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        contacts_sync::answers::answer_label_deleted(
            &tx,
            Acct::new(&provider, &contacts_accounts::key_of(&email)),
            label_id,
            answer,
        )?;
        tx.commit()?;
    }
    people::announce_changed(&app);
    Ok(())
}

/// Answer "{google name} is already a label in PM": keep PM's name, or merge them.
#[tauri::command]
pub async fn answer_contacts_label_collision(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    provider: String,
    email: String,
    label_id: i64,
    answer: contacts_sync::answers::CollisionAnswer,
) -> Result<()> {
    require_people_main_window(&window)?;
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        contacts_sync::answers::answer_label_collision(
            &tx,
            Acct::new(&provider, &contacts_accounts::key_of(&email)),
            label_id,
            answer,
        )?;
        tx.commit()?;
    }
    people::announce_changed(&app);
    Ok(())
}

/// Switch "In Google Contacts" on or off for one person on one account. `source_id` is the link whose
/// row was used (they can have two contacts there), or none where they have no link. Switching on is
/// offered only for an account that is sending; off may carry the tick that deletes the contact at
/// Google too.
#[allow(clippy::too_many_arguments)] // a command's inputs, named on the wire
#[tauri::command]
pub async fn switch_person_in_google(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    person_id: i64,
    email: String,
    source_id: Option<i64>,
    on: bool,
    delete_in_google: bool,
) -> Result<()> {
    require_people_main_window(&window)?;
    let email = contacts_accounts::key_of(&email);
    let acct = Acct::google(&email);
    switch_at(
        &app,
        &state,
        (person_id, source_id),
        acct,
        on,
        delete_in_google,
    )
}

/// Switch "In iCloud Contacts" on or off for one person on one Apple account: Google's switch, for the
/// other provider.
#[allow(clippy::too_many_arguments)] // a command's inputs, named on the wire
#[tauri::command]
pub async fn switch_person_in_icloud(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    person_id: i64,
    email: String,
    source_id: Option<i64>,
    on: bool,
    delete_in_icloud: bool,
) -> Result<()> {
    require_people_main_window(&window)?;
    let email = contacts_accounts::key_of(&email);
    let acct = Acct::new(people::PROVIDER_ICLOUD, &email);
    switch_at(
        &app,
        &state,
        (person_id, source_id),
        acct,
        on,
        delete_in_icloud,
    )
}

/// The switch itself, for an account of either provider: a person's, and the link it is of. Switching
/// on, and the tick that also deletes the contact there, are offered only where PM is sending.
fn switch_at(
    app: &AppHandle,
    state: &AppState,
    (person_id, source_id): (i64, Option<i64>),
    acct: Acct<'_>,
    on: bool,
    delete_there: bool,
) -> Result<()> {
    if on || delete_there {
        require_sending_for(state, acct)?;
    }
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        contacts_sync::answers::switch_link(&tx, person_id, acct, source_id, on, delete_there)?;
        tx.commit()?;
    }
    people::announce_changed(app);
    Ok(())
}

/// Add people to Google Contacts ("Also add to Google"): each gets a waiting create that the next
/// pass sends once. For an account that is sending. Returns how many were added.
#[tauri::command]
pub async fn add_people_to_google(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    email: String,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let email = contacts_accounts::key_of(&email);
    add_at(&app, &state, &ids, Acct::google(&email))
}

/// Add people to iCloud Contacts ("Also add to iCloud"), as [`add_people_to_google`] does for Google.
#[tauri::command]
pub async fn add_people_to_icloud(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    email: String,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let email = contacts_accounts::key_of(&email);
    let acct = Acct::new(people::PROVIDER_ICLOUD, &email);
    add_at(&app, &state, &ids, acct)
}

/// A waiting create for each, on an account of either provider that is sending.
fn add_at(app: &AppHandle, state: &AppState, ids: &[i64], acct: Acct<'_>) -> Result<usize> {
    require_sending_for(state, acct)?;
    let added = {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        let added = contacts_sync::answers::add_people(&tx, ids, acct)?;
        tx.commit()?;
        added
    };
    people::announce_changed(app);
    Ok(added)
}

/// Send a create again after Google never showed it: offered only once a complete listing has
/// looked for it and not found it.
#[tauri::command]
pub async fn retry_google_create(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    source_id: i64,
) -> Result<()> {
    require_people_main_window(&window)?;
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        contacts_sync::answers::retry_create(&tx, source_id)?;
        tx.commit()?;
    }
    people::announce_changed(&app);
    Ok(())
}

/// The accounts a label is a group in, and whether each is sending: the label-delete confirm names an
/// account that isn't ("{label} stays in Google Contacts for {account}, and will come back as a label
/// on the next sync unless you turn sending on.").
#[tauri::command]
pub async fn google_accounts_of_label(
    window: tauri::Window,
    state: State<'_, AppState>,
    label_id: i64,
) -> Result<Vec<contacts_sync::answers::LabelAccount>> {
    require_people_main_window(&window)?;
    // What each account's token holds is read from the keychain before the guard is taken.
    let scopes: std::collections::HashMap<AcctKey, Option<String>> = {
        let accts: Vec<AcctKey> = {
            let conn = state.conn()?;
            contacts_sync::answers::label_accounts(&conn, label_id, |_| false)?
                .into_iter()
                .map(|a| AcctKey {
                    provider: a.provider,
                    email: a.acct,
                })
                .collect()
        };
        accts
            .into_iter()
            .map(|a| {
                let scope = contacts_accounts::stored_token_scope_for(a.as_acct()).flatten();
                (a, scope)
            })
            .collect()
    };
    let conn = state.conn()?;
    contacts_sync::answers::label_accounts(&conn, label_id, |acct| {
        contacts_sync::outbound::sending_on(
            &conn,
            acct,
            scopes.get(&acct.key()).and_then(|s| s.as_deref()),
        )
        .unwrap_or(false)
    })
}

// --- the one sender ---------------------------------------------------------------------------------------

/// The wire PM's sync sends through for `acct`: [`contacts_io::Sender`], the only code that sends a
/// change, and the one the sync reads through (I-40, `scripts/check-contacts-write-fence.mjs`). In a dev build
/// it first resolves `PM_CONTACTS_WRITE_ALLOW` against the account's labels, under a short guard
/// that is released before anything is sent.
pub(crate) fn contacts_wire(
    app: &AppHandle,
    acct: Acct<'_>,
) -> std::result::Result<impl PeopleWire, WireError> {
    // This sender speaks Google's API. An Apple account is read and written over CardDAV by its own
    // pass (`contacts_sync::pass_icloud`, whose one sender is `contacts_sync::icloud_io`), which never
    // asks for this wire; any other provider's turn has no wire and is skipped like an account that
    // can't be reached.
    if acct.provider != crate::people::PROVIDER_GOOGLE {
        return Err(WireError::Failed);
    }
    contacts_io::Sender::for_account(app, acct.email)
}

/// The private sender. Nothing outside this module names it: the sync takes [`contacts_wire`]'s
/// answer as a [`PeopleWire`], and the tests take a script.
mod contacts_io {
    use std::time::Duration;

    use tauri::AppHandle;
    #[cfg(debug_assertions)]
    use tauri::Manager;

    use super::PeopleWire;
    use crate::contacts_sync::wire::{Reply, WireError};
    use crate::error::Error;
    use crate::google;
    use crate::people_google::classify::{self, Verdict};
    use crate::people_google::plan::{RequestPlan, Verb};
    #[cfg(debug_assertions)]
    use crate::AppState;

    /// The most PM reads of one answer: a page of 1,000 contacts is a few megabytes.
    const MAX_REPLY_BYTES: usize = 32 * 1024 * 1024;

    /// Google under one account's sign-in. Sends one request at a time (the caller awaits each),
    /// retries once where [`classify::should_retry`] says that can't apply a change twice, and
    /// hands back a body only for a success and for the API-disabled 403, whose body is Google's
    /// enable link and holds no contact data (a 400 can echo contact fields, so no other failure's
    /// body leaves this function).
    pub(super) struct Sender {
        token_key: String,
        client: reqwest::Client,
        #[cfg(debug_assertions)]
        allow: dev_allow::Resolved,
        /// Contacts this sender has read that are in the allowed label (dev builds only).
        #[cfg(debug_assertions)]
        in_label: std::sync::Mutex<std::collections::HashSet<String>>,
    }

    impl Sender {
        pub(super) fn for_account(
            app: &AppHandle,
            acct: &str,
        ) -> std::result::Result<Sender, WireError> {
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(60))
                .build()
                .map_err(|_| WireError::Failed)?;
            #[cfg(not(debug_assertions))]
            let _ = app;
            #[cfg(debug_assertions)]
            let allow = {
                let state = app.state::<AppState>();
                let conn = state.conn().map_err(|_| WireError::Failed)?;
                dev_allow::resolve_for(&conn, acct).map_err(|_| WireError::Failed)?
            };
            Ok(Sender {
                token_key: crate::contacts_accounts::token_key(acct),
                client,
                #[cfg(debug_assertions)]
                allow,
                #[cfg(debug_assertions)]
                in_label: Default::default(),
            })
        }
    }

    /// `plan` as the request that goes out, under `bearer`. A POST, PUT or PATCH with no body says
    /// its length: without a body, hyper writes no length header at all and Google's front end
    /// answers such a request with 411.
    fn request(c: &reqwest::Client, plan: &RequestPlan, bearer: &str) -> reqwest::RequestBuilder {
        let rb = match plan.verb {
            Verb::Get => c.get(&plan.url),
            Verb::Post => c.post(&plan.url),
            Verb::Put => c.put(&plan.url),
            Verb::Patch => c.patch(&plan.url),
            Verb::Delete => c.delete(&plan.url),
        }
        .bearer_auth(bearer);
        match (&plan.body, plan.verb) {
            (Some(body), _) => rb.json(body),
            (None, Verb::Post | Verb::Put | Verb::Patch) => {
                rb.header(reqwest::header::CONTENT_LENGTH, "0")
            }
            (None, _) => rb,
        }
    }

    impl PeopleWire for Sender {
        async fn send(&self, plan: &RequestPlan) -> std::result::Result<Reply, WireError> {
            // Dev builds: never a change outside the label PM_CONTACTS_WRITE_ALLOW names, whichever
            // path built the request. Refused before anything is sent. A create first joins the
            // allowed label (spec 7.5: "creates add it"), so a new person needs no test label.
            #[cfg(debug_assertions)]
            let joined = dev_allow::joining_the_label(&self.allow, plan);
            #[cfg(debug_assertions)]
            let plan = joined.as_ref().unwrap_or(plan);
            #[cfg(debug_assertions)]
            if plan.verb != Verb::Get {
                let seen = self.in_label.lock().map_err(|_| WireError::Failed)?;
                if !dev_allow::permits(&self.allow, plan, &seen) {
                    return Err(WireError::Failed);
                }
            }
            let mut attempt = 1;
            // An earlier copy met a server error and may have been applied.
            let mut maybe_applied = false;
            loop {
                // A 429 is handed back at once (`CHECK` never waits): the sync backs off on its ladder.
                let sent = google::authorized_send_with(
                    &self.client,
                    &self.token_key,
                    google::SendPolicy::CHECK,
                    |c, bearer| request(c, plan, bearer),
                )
                .await;
                let resp = match sent {
                    Ok(resp) => resp,
                    Err(Error::Reauth(_)) => return Err(WireError::SignedOut),
                    // A connection that was never made sent nothing; any other failure of a write
                    // may have landed.
                    Err(Error::Http(e)) => {
                        return Err(
                            if plan.verb == Verb::Get || (e.is_connect() && !maybe_applied) {
                                WireError::Offline
                            } else {
                                WireError::Lost
                            },
                        )
                    }
                    Err(_) => return Err(WireError::Failed),
                };
                let status = resp.status().as_u16();
                let body = match read_capped(resp).await {
                    Ok(body) => body,
                    Err(_) if plan.verb == Verb::Get => return Err(WireError::Offline),
                    Err(_) => return Err(WireError::Lost),
                };
                let mut reply = Reply::new(plan.method, status, body);
                maybe_applied |= reply.verdict == Verdict::ServerError && plan.verb != Verb::Get;
                if status != 429 && classify::should_retry(plan.method, reply.verdict, attempt) {
                    attempt += 1;
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }
                #[cfg(debug_assertions)]
                if plan.verb == Verb::Get && reply.verdict == Verdict::Ok {
                    if let Ok(mut seen) = self.in_label.lock() {
                        dev_allow::note_read(&self.allow, &reply.body, &mut seen);
                    }
                }
                // An expired sync token is routine: everything is listed again.
                if !matches!(reply.verdict, Verdict::Ok | Verdict::ExpiredSyncToken) {
                    let line = classify::refusal_line(plan.method, status, &reply.body);
                    eprintln!("{line}");
                }
                // Nothing but a success and the enable link leaves with a body.
                if reply.verdict != Verdict::Ok && reply.verdict != Verdict::ApiDisabled {
                    reply.body = String::new();
                }
                return Ok(reply);
            }
        }
    }

    /// The answer's body as text, refusing one past [`MAX_REPLY_BYTES`] rather than buffering it.
    async fn read_capped(resp: reqwest::Response) -> std::result::Result<String, WireError> {
        use futures_util::StreamExt;
        let mut stream = resp.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| WireError::Offline)?;
            if buf.len() + chunk.len() > MAX_REPLY_BYTES {
                return Err(WireError::Failed);
            }
            buf.extend_from_slice(&chunk);
        }
        Ok(String::from_utf8_lossy(&buf).into_owned())
    }

    /// Dev builds only: which Google label a change may touch (`PM_CONTACTS_WRITE_ALLOW`, a label's
    /// name; the calendar's `dev_allow` shape). Unset, every change is refused; set, only contacts
    /// that are in the label may be changed or deleted, a contact PM creates is put in it, and a
    /// contact group is created, renamed or deleted only if it is that label. A name that matches no
    /// group, or two, refuses every change. Release builds have none of this.
    #[cfg(debug_assertions)]
    pub(super) mod dev_allow {
        use std::collections::HashSet;

        use rusqlite::{params, Connection};
        use serde_json::Value;

        use crate::error::Result;
        use crate::people::fold::fold_key;
        use crate::people_google::plan::{RequestPlan, Verb};

        const VAR: &str = "PM_CONTACTS_WRITE_ALLOW";

        /// What the variable resolved to for one account.
        pub(in crate::commands) enum Resolved {
            /// No variable: no change is sent.
            Unset,
            /// The name matched no group, or two: no change is sent.
            NoMatch,
            /// The one group named: its resource name.
            One { group: String, name: String },
        }

        /// Read the variable and resolve it against the account's groups.
        pub(in crate::commands) fn resolve_for(conn: &Connection, acct: &str) -> Result<Resolved> {
            let var = std::env::var(VAR).ok().filter(|v| !v.trim().is_empty());
            let Some(var) = var else {
                return Ok(Resolved::Unset);
            };
            let mut stmt = conn.prepare(
                "SELECT s.external_id, l.name FROM label_sources s \
                   JOIN contact_labels l ON l.id = s.label_id \
                  WHERE s.provider = 'google' AND s.account = ?1 AND s.external_id IS NOT NULL",
            )?;
            let groups = stmt
                .query_map(params![acct], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(resolve(&var, &groups))
        }

        /// The group a name means among `groups` (resource name, name): exactly one, or none.
        pub(in crate::commands) fn resolve(var: &str, groups: &[(String, String)]) -> Resolved {
            let key = fold_key(var.trim());
            let mut hits = groups.iter().filter(|(_, n)| fold_key(n) == key);
            match (hits.next(), hits.next()) {
                (Some((group, name)), None) => Resolved::One {
                    group: group.clone(),
                    name: name.clone(),
                },
                _ => Resolved::NoMatch,
            }
        }

        fn path_of(url: &str) -> Option<String> {
            let parsed = reqwest::Url::parse(url).ok()?;
            Some(parsed.path().trim_start_matches("/v1/").to_string())
        }

        /// Whether a contact read back is in the allowed label: remembered, so a later change to
        /// that contact is allowed.
        pub(in crate::commands) fn note_read(
            allow: &Resolved,
            body: &str,
            seen: &mut HashSet<String>,
        ) {
            let Resolved::One { group, .. } = allow else {
                return;
            };
            let Ok(person) = serde_json::from_str::<Value>(body) else {
                return;
            };
            let Some(name) = person.get("resourceName").and_then(Value::as_str) else {
                return;
            };
            if member_of(&person, group) {
                seen.insert(name.to_string());
            }
        }

        /// A createContact with the allowed group added to its memberships (a body already in it is
        /// left as it is): what a dev build really sends for a create. `None` for any other
        /// request, and when no one label is allowed (the rule then refuses the create anyway).
        pub(in crate::commands) fn joining_the_label(
            allow: &Resolved,
            plan: &RequestPlan,
        ) -> Option<RequestPlan> {
            let Resolved::One { group, .. } = allow else {
                return None;
            };
            if plan.verb != Verb::Post
                || path_of(&plan.url).as_deref() != Some("people:createContact")
            {
                return None;
            }
            let mut body = plan.body.clone()?;
            if member_of(&body, group) {
                return None;
            }
            let entry = serde_json::json!({
                "contactGroupMembership": { "contactGroupResourceName": group }
            });
            let object = body.as_object_mut()?;
            match object.get_mut("memberships").and_then(Value::as_array_mut) {
                Some(list) => list.push(entry),
                None => {
                    object.insert("memberships".to_string(), Value::Array(vec![entry]));
                }
            }
            let mut joined = plan.clone();
            joined.body = Some(body);
            Some(joined)
        }

        fn member_of(person: &Value, group: &str) -> bool {
            person
                .get("memberships")
                .and_then(Value::as_array)
                .is_some_and(|a| {
                    a.iter().any(|m| {
                        m.pointer("/contactGroupMembership/contactGroupResourceName")
                            .and_then(Value::as_str)
                            == Some(group)
                    })
                })
        }

        /// The rule, for one change: `seen` holds the contacts read in the allowed label.
        pub(in crate::commands) fn permits(
            allow: &Resolved,
            plan: &RequestPlan,
            seen: &HashSet<String>,
        ) -> bool {
            let Resolved::One { group, name } = allow else {
                return false;
            };
            let Some(path) = path_of(&plan.url) else {
                return false;
            };
            match (plan.verb, path.as_str()) {
                // A new group, only the allowed one.
                (Verb::Post, "contactGroups") => plan
                    .body
                    .as_ref()
                    .and_then(|b| b.pointer("/contactGroup/name"))
                    .and_then(Value::as_str)
                    .is_some_and(|n| fold_key(n) == fold_key(name)),
                // A new contact, only into the allowed label.
                (Verb::Post, "people:createContact") => {
                    plan.body.as_ref().is_some_and(|b| member_of(b, group))
                }
                (Verb::Put | Verb::Delete, p) if p.starts_with("contactGroups/") => p == group,
                (Verb::Patch, p) if p.ends_with(":updateContact") => {
                    seen.contains(p.trim_end_matches(":updateContact"))
                }
                (Verb::Delete, p) if p.ends_with(":deleteContact") => {
                    seen.contains(p.trim_end_matches(":deleteContact"))
                }
                _ => false,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar_editing;

    /// Every Contacts account command and its tier. Each is the main window's: the Undo strips and
    /// confirmations are there, and the briefing window and the pop-out Calendar have no reason to
    /// sign an account in or out. `true` means the vault owner's too.
    const TIERS: &[(&str, bool)] = &[
        ("contacts_google_status", false),
        ("link_google_contacts", true),
        ("ask_contacts_sending_consent", true),
        ("pause_contacts_sending", true),
        ("switch_contacts_to_copy_once", true),
        ("stop_contacts_syncing", true),
        ("forget_contacts_links", true),
        ("pause_contacts_syncing", true),
        ("choose_contacts_lists", true),
        // The read side: status, a pass, and what waits for the user. Nothing here signs anyone in
        // or out, so none is the owner's alone.
        ("contacts_sync_status", false),
        ("sync_contacts_now", false),
        ("sync_contacts_if_due", false),
        ("list_contacts_changes_to_check", false),
        ("contacts_stored_where", false),
        // The write side: what waits to be sent, the user's answers, and the switch. Each only
        // queues work in the store (the outbound pass sends it), so none is the owner's alone.
        ("contacts_waiting_changes", false),
        ("answer_contacts_conflict", false),
        ("answer_contacts_deleted", false),
        ("answer_contacts_changed_delete", false),
        ("answer_contacts_changed_list_delete", false),
        ("answer_contacts_unwritable_list", false),
        ("answer_contacts_label_deleted", false),
        ("answer_contacts_label_collision", false),
        ("switch_person_in_google", false),
        ("switch_person_in_icloud", false),
        ("add_people_to_google", false),
        ("add_people_to_icloud", false),
        ("retry_google_create", false),
        ("google_accounts_of_label", false),
    ];

    /// The shipped part of this file, and each command's body in it (name, body).
    fn commands() -> Vec<(String, String)> {
        let source = include_str!("contacts_google.rs");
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

    /// Each command opens with the main-window guard, before it touches the store, a token or the
    /// network; every one that signs in or out then checks the vault owner. A command with the wrong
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
                "google::run_consent",
                "release_sign_in(",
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

    /// The commands that wait on Google or its browser never hold the DB guard across the wait: a
    /// `conn` bound before an `.await` must be inside its own block. Checked as text: no command binds
    /// a `let conn` before a consent call in the same body.
    #[test]
    fn no_command_holds_the_store_across_google() {
        for (name, body) in commands() {
            let Some(waits) = body.find("google::run_consent") else {
                continue;
            };
            let held = body[..waits].contains("let conn = state.conn()?;");
            assert!(
                !held,
                "{name}: the store is held while Google's page is open"
            );
        }
    }

    /// Stop syncing and switching to Copy once let go of the sign-in and settle the settings; every
    /// link stays, and a revoke (the last user leaving) also ends the write grants.
    #[test]
    fn letting_go_of_a_sign_in_keeps_the_links_and_settles_the_settings() {
        use crate::calendar_editing::Choice;
        let (_dir, conn) = super::super::shared::temp_db();
        let person = people::create_person(
            &conn,
            &people::PersonDraft {
                given_name: "Sam".into(),
                family_name: "Example".into(),
                ..Default::default()
            },
        )
        .unwrap();
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id) \
             VALUES (?1, 'google', 'me@example.com', 'people/c1')",
            rusqlite::params![person],
        )
        .unwrap();
        let links = |conn: &rusqlite::Connection| -> i64 {
            conn.query_row("SELECT COUNT(*) FROM person_sources", [], |r| r.get(0))
                .unwrap()
        };
        let keep = GrantRelease {
            revoke: false,
            forget_account_client: false,
            keep_own_token: false,
            kept_for: vec![GoogleUse::Calendar],
        };
        let revoke = GrantRelease {
            revoke: true,
            forget_account_client: true,
            keep_own_token: false,
            kept_for: vec![],
        };
        for (plan, leave, grant_after) in [
            (&keep, None, true),
            (&keep, Some(SyncMode::Once), true),
            (&revoke, None, false),
        ] {
            contacts_accounts::upsert_source(&conn, "me@example.com").unwrap();
            contacts_accounts::set_sync_mode(&conn, "me@example.com", Some(SyncMode::Live))
                .unwrap();
            contacts_accounts::set_writing_choice(&conn, "me@example.com", Some(Choice::On))
                .unwrap();
            contacts_accounts::mark_write_granted(&conn, "me@example.com").unwrap();
            calendar_editing::mark_write_granted(&conn, "me@example.com").unwrap();

            settle_store(&conn, "me@example.com", plan, leave).unwrap();

            assert!(!contacts_accounts::is_linked(&conn, "me@example.com").unwrap());
            assert_eq!(
                contacts_accounts::sync_mode(&conn, "me@example.com").unwrap(),
                leave
            );
            assert_eq!(
                contacts_accounts::writing_choice(&conn, "me@example.com").unwrap(),
                None
            );
            // The grant stays on record unless a revoke ended it, Calendar's with it.
            assert_eq!(
                contacts_accounts::write_granted(&conn, "me@example.com").unwrap(),
                grant_after
            );
            assert_eq!(
                calendar_editing::write_granted(&conn, "me@example.com").unwrap(),
                grant_after
            );
            // Nobody and nothing of theirs is touched.
            assert_eq!(links(&conn), 1);
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM people", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                1
            );
        }
    }

    /// Linking an account again clears the earlier copy's date and skipped count only when it can no
    /// longer describe the account: no row before the link (new, or let go of after a copy), or Copy
    /// once, whose pass is a full one and writes the note again. A Keep in sync relink of an account
    /// that still has its row keeps it, since its next pass is not a full sync. Sending always goes
    /// off, and another account's note is never touched.
    #[test]
    fn linking_again_clears_the_earlier_copys_note_only_when_it_is_stale() {
        let (_dir, conn) = super::super::shared::temp_db();
        let me = "me@example.com";
        let note = |at: &str| contacts_accounts::FullSync {
            at: at.to_string(),
            skipped: 3,
            given_up: Default::default(),
        };
        let put = |who: &str, at: &str| {
            contacts_accounts::set_full_sync(&conn, who, Some(note(at))).unwrap()
        };
        let has_note = || {
            contacts_accounts::full_syncs_of(&conn, "google")
                .unwrap()
                .contains_key(me)
        };
        put("you@example.com", "2026-11-02T10:00:00Z");

        // 1. No row before the link (an earlier copy was let go of): the note goes, Live or Once.
        for mode in [SyncMode::Live, SyncMode::Once] {
            contacts_accounts::remove_source(&conn, me).unwrap();
            put(me, "2026-11-01T10:00:00Z");
            contacts_accounts::set_writing_choice(&conn, me, Some(Choice::On)).unwrap();
            let sending = record_link(&conn, me, mode).unwrap();
            assert!(
                !has_note(),
                "a new link of {mode:?} starts without the old note"
            );
            assert_eq!(contacts_accounts::sync_mode(&conn, me).unwrap(), Some(mode));
            assert_eq!(contacts_accounts::writing_choice(&conn, me).unwrap(), None);
            assert!(sending);
        }

        // 2. Still linked, Keep in sync again (a reconnect): the note stays, sending still goes off.
        record_link(&conn, me, SyncMode::Live).unwrap();
        put(me, "2026-11-03T10:00:00Z");
        contacts_accounts::set_writing_choice(&conn, me, Some(Choice::On)).unwrap();
        assert!(record_link(&conn, me, SyncMode::Live).unwrap());
        assert!(has_note(), "a Keep in sync relink keeps the skipped count");
        assert_eq!(contacts_accounts::writing_choice(&conn, me).unwrap(), None);
        // Also when it moves to Keep in sync from Copy once with its row still there.
        record_link(&conn, me, SyncMode::Once).unwrap();
        put(me, "2026-11-04T10:00:00Z");
        record_link(&conn, me, SyncMode::Live).unwrap();
        assert!(has_note());

        // 3. Still linked, Copy once: the forced full pass writes the note again, so it goes now.
        record_link(&conn, me, SyncMode::Once).unwrap();
        assert!(!has_note(), "a Copy once link starts its note over");

        // Another account's note is never touched.
        assert!(contacts_accounts::full_syncs_of(&conn, "google")
            .unwrap()
            .contains_key("you@example.com"));
    }

    /// The whole release decision, every combination: a release that is not for a finished copy is
    /// always owed; a finished copy's only in the store it ran in AND while the account is still
    /// linked and Copy once. A release that dropped either half fails a row here.
    #[test]
    fn a_release_is_owed_by_the_whole_decision_not_half_of_it() {
        let modes = [None, Some(SyncMode::Once), Some(SyncMode::Live)];
        for now in [7, 8] {
            for linked in [false, true] {
                for mode in modes {
                    // Not a finished copy: nothing to check.
                    assert!(copy_release_still_owed(None, now, linked, mode));
                    // A finished copy that ran in store 7.
                    let owed = copy_release_still_owed(Some(7), now, linked, mode);
                    let expected = now == 7 && linked && mode == Some(SyncMode::Once);
                    assert_eq!(owed, expected, "now {now}, linked {linked}, mode {mode:?}");
                }
            }
        }
    }

    /// The same decision read from the store, the way release_inner asks it.
    #[test]
    fn the_release_reads_the_account_as_the_store_holds_it() {
        let (_dir, conn) = super::super::shared::temp_db();
        let me = "me@example.com";
        let owed = |conn: &rusqlite::Connection, ran_in: u64, now: u64| {
            release_still_owed(conn, me, Some(ran_in), now).unwrap()
        };
        // Not linked at all.
        assert!(!owed(&conn, 1, 1));
        // Linked, Copy once, same store: the copy it made is let go.
        contacts_accounts::upsert_source(&conn, me).unwrap();
        contacts_accounts::set_sync_mode(&conn, me, Some(SyncMode::Once)).unwrap();
        assert!(owed(&conn, 1, 1));
        // Another vault opened meanwhile.
        assert!(!owed(&conn, 1, 2));
        // The user chose Keep in sync while the pass ran.
        contacts_accounts::set_sync_mode(&conn, me, Some(SyncMode::Live)).unwrap();
        assert!(!owed(&conn, 1, 1));
        // Or Stop syncing: no mode, no row.
        contacts_accounts::set_sync_mode(&conn, me, None).unwrap();
        assert!(!owed(&conn, 1, 1));
        contacts_accounts::set_sync_mode(&conn, me, Some(SyncMode::Once)).unwrap();
        contacts_accounts::remove_source(&conn, me).unwrap();
        assert!(!owed(&conn, 1, 1));
        // Not a finished copy: owed whatever the store holds.
        assert!(release_still_owed(&conn, me, None, 5).unwrap());
    }

    /// Dev builds change only the label `PM_CONTACTS_WRITE_ALLOW` names: contacts read to be in it,
    /// new contacts put in it, and that one group; every other change is refused at the sender, and
    /// a name that matches no group or two refuses all.
    #[cfg(debug_assertions)]
    #[test]
    fn dev_builds_refuse_group_writes_outside_the_allowed_label() {
        use super::contacts_io::dev_allow::{
            joining_the_label, note_read, permits, resolve, Resolved,
        };
        use crate::people_google::classify::Method;
        use crate::people_google::plan::{self, RequestPlan, Verb};
        use std::collections::HashSet;

        let groups = vec![
            ("contactGroups/77".to_string(), "Climbing".to_string()),
            ("contactGroups/88".to_string(), "Work".to_string()),
        ];
        let allow = resolve("climbing", &groups);
        assert!(matches!(allow, Resolved::One { .. }), "folded, by name");
        assert!(matches!(resolve("Nope", &groups), Resolved::NoMatch));
        let twice = vec![
            ("contactGroups/1".to_string(), "Climbing".to_string()),
            ("contactGroups/2".to_string(), "climbing".to_string()),
        ];
        assert!(matches!(resolve("Climbing", &twice), Resolved::NoMatch));

        // A contact is known to be in the label only once it has been read.
        let mut seen: HashSet<String> = HashSet::new();
        let inside = serde_json::json!({ "resourceName": "people/c1", "memberships": [
            { "contactGroupMembership": { "contactGroupResourceName": "contactGroups/77" } }] });
        let outside = serde_json::json!({ "resourceName": "people/c2", "memberships": [
            { "contactGroupMembership": { "contactGroupResourceName": "contactGroups/88" } }] });
        note_read(&allow, &inside.to_string(), &mut seen);
        note_read(&allow, &outside.to_string(), &mut seen);

        let update = |resource: &str| RequestPlan {
            verb: Verb::Patch,
            method: Method::Update,
            url: format!("https://people.googleapis.com/v1/{resource}:updateContact?a=b"),
            body: None,
        };
        assert!(permits(&allow, &update("people/c1"), &seen));
        assert!(
            !permits(&allow, &update("people/c2"), &seen),
            "not in the label"
        );
        assert!(!permits(&allow, &update("people/c3"), &seen), "never read");
        assert!(permits(
            &allow,
            &plan::delete_contact("people/c1").unwrap(),
            &seen
        ));
        assert!(!permits(
            &allow,
            &plan::delete_contact("people/c2").unwrap(),
            &seen
        ));

        // Groups: only the named one is made, renamed or deleted.
        assert!(permits(&allow, &plan::create_group("Climbing"), &seen));
        assert!(!permits(&allow, &plan::create_group("Work"), &seen));
        let rename = |group: &str| plan::rename_group(group, "etag", "Anything").unwrap();
        assert!(permits(&allow, &rename("contactGroups/77"), &seen));
        assert!(!permits(&allow, &rename("contactGroups/88"), &seen));
        assert!(permits(
            &allow,
            &plan::delete_group("contactGroups/77").unwrap(),
            &seen
        ));
        assert!(!permits(
            &allow,
            &plan::delete_group("contactGroups/88").unwrap(),
            &seen
        ));

        // A new contact must go into the label.
        let into = |group: &str| {
            plan::create_contact(serde_json::json!({ "memberships": [
                { "contactGroupMembership": { "contactGroupResourceName": group } }] }))
        };
        assert!(permits(&allow, &into("contactGroups/77"), &seen));
        assert!(!permits(&allow, &into("contactGroups/88"), &seen));

        // Creates add it: what the sender checks (and sends) has the allowed label whatever the
        // person's own labels were, and keeps the memberships it already had.
        let joined = |p: &RequestPlan| joining_the_label(&allow, p);
        let elsewhere = into("contactGroups/88");
        let sent = joined(&elsewhere).expect("a create outside the label is made to join it");
        assert!(permits(&allow, &sent, &seen));
        let groups: Vec<_> = sent.body.as_ref().unwrap()["memberships"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["contactGroupMembership"]["contactGroupResourceName"].clone())
            .collect();
        assert_eq!(
            groups,
            vec![
                serde_json::json!("contactGroups/88"),
                serde_json::json!("contactGroups/77")
            ]
        );
        let bare = plan::create_contact(serde_json::json!({ "names": [] }));
        assert!(permits(&allow, &joined(&bare).unwrap(), &seen));
        assert!(
            joined(&into("contactGroups/77")).is_none(),
            "already in the label: nothing to add"
        );
        // Nothing else is touched: an update stays refused until its contact was read in the label.
        assert!(joined(&update("people/c3")).is_none());
        assert!(joined(&plan::create_group("Work")).is_none());
        assert!(joining_the_label(&Resolved::Unset, &elsewhere).is_none());
        assert!(!permits(&Resolved::Unset, &elsewhere, &seen));

        // No variable, or a name that matches nothing: no change at all.
        for refused in [Resolved::Unset, Resolved::NoMatch] {
            assert!(!permits(&refused, &plan::create_group("Climbing"), &seen));
            assert!(!permits(
                &refused,
                &plan::delete_contact("people/c1").unwrap(),
                &seen
            ));
        }
    }

    /// Sending allowed with everything else is on at once, unless something would go with it.
    #[test]
    fn everything_turns_sending_on_unless_changes_wait() {
        let (_dir, conn) = super::super::shared::temp_db();
        let me = "me@example.com";
        record_link(&conn, me, SyncMode::Live).unwrap();
        assert_eq!(send_with_everything(&conn, me).unwrap(), Choice::On);
        assert!(contacts_accounts::write_granted(&conn, me).unwrap());
        conn.execute_batch(
            "INSERT INTO people(id, uid, display_name, sort_key) VALUES (1, 'u1', 'Ann', 'ann');
             INSERT INTO person_sources(person_id, provider, account, external_id, state, dirty_at)
             VALUES (1, 'google', 'me@example.com', 'c1', 'linked', '2026-12-30T10:00:00Z');",
        )
        .unwrap();
        assert_eq!(send_with_everything(&conn, me).unwrap(), Choice::Paused);
        let choice = contacts_accounts::writing_choice(&conn, me).unwrap();
        assert_eq!(choice, Some(Choice::Paused));
    }

    /// The words the page reads.
    #[test]
    fn a_link_and_a_forget_serialize_to_the_shapes_the_page_names() {
        let account = ContactsAccount {
            provider: "google".into(),
            email: "me@example.com".into(),
            mode: Some(SyncMode::Once),
            signed_in: true,
            needs_reconnect: false,
            sending: contacts_accounts::SendingStatus::Off,
            links: 3,
            label_links: 1,
            paused_since: None,
            lists: Default::default(),
        };
        let json = serde_json::to_value(LinkedContacts {
            account,
            sending_turned_off: true,
            held: false,
        })
        .unwrap();
        assert_eq!(json["sending_turned_off"], true);
        assert_eq!(json["account"]["email"], "me@example.com");
        assert_eq!(json["account"]["mode"], "once");
        assert_eq!(json["account"]["sending"], "off");
        assert_eq!(json["account"]["links"], 3);
        let forgot = serde_json::to_value(ForgotLinks {
            disconnect: GoogleDisconnect {
                kept_for: vec![GoogleUse::Calendar, GoogleUse::Contacts],
                calendar_write: false,
                contacts_write: false,
            },
            forgotten: ForgottenLinks {
                people: 4,
                labels: 1,
            },
        })
        .unwrap();
        assert_eq!(forgot["disconnect"]["kept_for"][1], "contacts");
        assert_eq!(forgot["forgotten"]["people"], 4);
        assert_eq!(forgot["forgotten"]["labels"], 1);
        // The mode arrives as a bare word, and only the two words.
        assert_eq!(
            serde_json::from_str::<SyncMode>("\"live\"").unwrap(),
            SyncMode::Live
        );
        assert!(serde_json::from_str::<SyncMode>("\"sometimes\"").is_err());
    }

    /// The tick that deletes at Google, and switching on, are refused for an account that is not
    /// sending (not live, paused, or without the write scope), and let through for one that is.
    #[test]
    fn the_sending_gate_refuses_an_account_that_is_not_sending() {
        let (_dir, conn) = super::super::shared::temp_db();
        let write = format!(
            "{} {}",
            google::CONTACTS_READONLY_SCOPE,
            google::CONTACTS_SCOPE
        );
        let gate = |scope: Option<&str>| sending_gate(&conn, Acct::google("me@example.com"), scope);
        assert!(gate(Some(&write)).is_err(), "no mode, no choice");

        contacts_accounts::upsert_source(&conn, "me@example.com").unwrap();
        contacts_accounts::set_sync_mode(&conn, "me@example.com", Some(SyncMode::Live)).unwrap();
        assert!(gate(Some(&write)).is_err(), "live, but no sending choice");

        contacts_accounts::set_writing_choice(&conn, "me@example.com", Some(Choice::On)).unwrap();
        assert!(gate(None).is_err(), "no write scope on the token");
        assert!(gate(Some(google::CONTACTS_READONLY_SCOPE)).is_err());
        assert!(gate(Some(&write)).is_ok());

        contacts_accounts::set_writing_choice(&conn, "me@example.com", Some(Choice::Paused))
            .unwrap();
        assert!(gate(Some(&write)).is_err(), "paused");

        contacts_accounts::set_writing_choice(&conn, "me@example.com", Some(Choice::On)).unwrap();
        contacts_accounts::set_sync_mode(&conn, "me@example.com", Some(SyncMode::Once)).unwrap();
        assert!(gate(Some(&write)).is_err(), "copy once never sends");
    }

    /// Apple's sending is PM's own switch, with no scope to hold: the mode and the choice decide it, and
    /// a refusal names the account's own provider, whatever a Google account at the address does.
    #[test]
    fn an_apple_accounts_gate_is_its_mode_and_its_switch() {
        let (_dir, conn) = super::super::shared::temp_db();
        let apple = Acct::new(people::PROVIDER_ICLOUD, "me@example.com");
        let google = Acct::google("me@example.com");
        for acct in [apple, google] {
            contacts_accounts::upsert_source_for(&conn, acct).unwrap();
            contacts_accounts::set_sync_mode_for(&conn, acct, Some(SyncMode::Live)).unwrap();
        }
        let refusal = |acct| sending_gate(&conn, acct, None).err().map(|e| e.to_string());
        let said = |place: &str| {
            Some(format!(
                "Turn on sending to {place} for that account first."
            ))
        };
        assert_eq!(refusal(apple), said("iCloud"), "off until it is turned on");
        contacts_accounts::set_writing_choice_for(&conn, apple, Some(Choice::On)).unwrap();
        assert_eq!((refusal(apple), refusal(google)), (None, said("Google")));
        contacts_accounts::set_writing_choice_for(&conn, apple, Some(Choice::Paused)).unwrap();
        assert_eq!(refusal(apple), said("iCloud"));
        contacts_accounts::set_writing_choice_for(&conn, apple, Some(Choice::On)).unwrap();
        contacts_accounts::set_sync_mode_for(&conn, apple, Some(SyncMode::Once)).unwrap();
        assert_eq!(refusal(apple), said("iCloud"), "copy once never sends");
    }

    /// A Trash that asks for deletes at Google is judged by the account of each source it names.
    #[test]
    fn a_google_delete_is_judged_by_the_account_of_each_source() {
        let (_dir, conn) = super::super::shared::temp_db();
        let person = people::create_person(
            &conn,
            &people::PersonDraft {
                given_name: "Sam".into(),
                family_name: "Example".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let mut ids = Vec::new();
        for (acct, resource) in [
            ("me@example.com", "people/c1"),
            ("me@example.com", "people/c2"),
            ("you@example.com", "people/c3"),
        ] {
            conn.execute(
                "INSERT INTO person_sources(person_id, provider, account, external_id) \
                 VALUES (?1, 'google', ?2, ?3)",
                rusqlite::params![person, acct, resource],
            )
            .unwrap();
            ids.push(conn.last_insert_rowid());
        }
        assert_eq!(
            accounts_of_sources(&conn, &ids).unwrap(),
            vec![
                Acct::google("me@example.com").key(),
                Acct::google("you@example.com").key()
            ]
        );
        assert!(accounts_of_sources(&conn, &[9999]).unwrap().is_empty());
    }

    /// A merge's confirmation counts only accounts that are sending now: of two accounts with
    /// links, the one that is live, chosen On and holds the write scope; not the paused one, the
    /// Copy-once one, or one whose token reads only.
    #[test]
    fn the_merge_confirmation_counts_only_the_accounts_that_are_sending() {
        let (_dir, conn) = super::super::shared::temp_db();
        let write = format!(
            "{} {}",
            google::CONTACTS_READONLY_SCOPE,
            google::CONTACTS_SCOPE
        );
        for (acct, mode, choice) in [
            ("a-sends@example.com", SyncMode::Live, Some(Choice::On)),
            ("b-paused@example.com", SyncMode::Live, Some(Choice::Paused)),
            ("c-once@example.com", SyncMode::Once, Some(Choice::On)),
            ("d-reads@example.com", SyncMode::Live, Some(Choice::On)),
            (
                "e-sync-paused@example.com",
                SyncMode::Live,
                Some(Choice::On),
            ),
        ] {
            contacts_accounts::upsert_source(&conn, acct).unwrap();
            contacts_accounts::set_sync_mode(&conn, acct, Some(mode)).unwrap();
            contacts_accounts::set_writing_choice(&conn, acct, choice).unwrap();
        }
        contacts_accounts::set_paused_for(
            &conn,
            Acct::google("e-sync-paused@example.com"),
            Some("2026-12-18T09:00:00Z".into()),
        )
        .unwrap();
        let read = AccountsRead::read(&conn).unwrap();
        let scope_of = |acct: Acct| -> Option<Option<String>> {
            Some(Some(if acct.email.starts_with('d') {
                google::CONTACTS_READONLY_SCOPE.to_string()
            } else {
                write.clone()
            }))
        };
        assert_eq!(
            sending_in(&read, scope_of),
            vec![Acct::google("a-sends@example.com").key()]
        );
        // No account at all: nothing is sending.
        let (_dir, bare) = super::super::shared::temp_db();
        assert!(sending_in(&AccountsRead::read(&bare).unwrap(), scope_of).is_empty());
    }

    /// The commands that carry the delete tick (and the switch on) ask the gate before they queue
    /// anything, each for its own provider's account; checked as text, since a command needs a window
    /// and the keychain to run.
    #[test]
    fn switching_and_the_delete_tick_ask_the_sending_gate_before_queueing() {
        let found = commands();
        let body = |name: &str| {
            found
                .iter()
                .find(|(n, _)| n == name)
                .unwrap_or_else(|| panic!("{name} is a command"))
                .1
                .clone()
        };
        for (name, built, asked) in [
            (
                "switch_person_in_google",
                "Acct::google(&email)",
                "(person_id, source_id),\n        acct,\n        on,\n        delete_in_google,",
            ),
            (
                "switch_person_in_icloud",
                "Acct::new(people::PROVIDER_ICLOUD, &email)",
                "(person_id, source_id),\n        acct,\n        on,\n        delete_in_icloud,",
            ),
            (
                "add_people_to_google",
                "Acct::google(&email)",
                "add_at(&app, &state, &ids, ",
            ),
            (
                "add_people_to_icloud",
                "Acct::new(people::PROVIDER_ICLOUD, &email)",
                "add_at(&app, &state, &ids, acct)",
            ),
        ] {
            let body = body(name);
            assert!(body.contains("contacts_accounts::key_of(&email)"), "{name}");
            assert!(body.contains(built), "{name}: {built}");
            assert!(body.contains(asked), "{name}: {asked}");
        }
        let source = include_str!("contacts_google.rs");
        let helper = |name: &str| {
            let from = source.split(&format!("\nfn {name}(")).nth(1).unwrap();
            from.split("\n}\n").next().unwrap().to_owned()
        };
        let switch = helper("switch_at");
        let gate = switch
            .find("require_sending_for(state, acct)?")
            .expect("gated");
        assert!(switch.contains("on || delete_there"));
        assert!(gate < switch.find("answers::switch_link").unwrap());
        let add = helper("add_at");
        assert!(
            add.find("require_sending_for(state, acct)?").unwrap()
                < add.find("answers::add_people").unwrap()
        );
    }
}
