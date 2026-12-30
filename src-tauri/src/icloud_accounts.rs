// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Apple (iCloud) accounts: which Apple IDs PM is linked to, the app-specific password that opens
//! them, and the Contacts service built on it.
//!
//! Apple has no sign-in a desktop app can use, so an account is the Apple Account email plus an
//! app-specific password the user makes at account.apple.com. **One password per Apple ID**, kept in
//! one keychain item (`icloud_app_password::<apple id>`, holding `{"v":1,"app_password":"…"}`) and
//! shared by every iCloud service of that account: any app-specific password opens Contacts and
//! Calendar alike, and Apple offers no narrower kind. It is deleted with the account's last service
//! (the reference count, [`others_use_password`]), and there is no revoke call, so PM says to delete it
//! at Apple too.
//!
//! The Contacts service is a `connector_sources` row `icloudcontacts:<apple id>` (provider `icloud`,
//! service `contacts`) and six settings keys in [`crate::contacts_accounts`]'s shape (a map by the
//! lowercased Apple ID): [`SYNC_KEY`], [`WRITING_KEY`], [`WRITE_GRANTED_KEY`], [`COPIED_KEY`],
//! [`PAUSED_KEY`] and [`LISTS_KEY`]. The
//! Apple ID is the key everywhere, so an Apple ID that is also a Google address never meets Google's
//! entry for it. Sending PM's changes is a switch of PM's own for Contacts, off until the user turns it
//! on ([`choose_sending`]): Apple has no permission to ask for, since the password opens all of it.
//! Calendars are only read.
//!
//! The Calendar service is a `connector_sources` row `icloudcal:<apple id>` (service `calendar`) with
//! its calendars in the same `calendars` table as every provider's, read-only, and its calendar home
//! in the row's cursor ([`crate::calendar_icloud`]). It has no settings keys of its own, and shares
//! the password.
//!
//! **Linking validates first.** Discovery runs against each service being linked before anything is
//! saved, with no lock held ([`check_credentials`], [`find_calendars`]); only a success saves the
//! password and the rows. A refused password saves nothing. **Status needs no network:** linked, signed out (the row is `unreachable`) or
//! needing a password again (a restored or joined vault has rows and no password).
//!
//! Mail is a row of the same Apple ID with service `mail`; everything else about it is Mail's own.
//!
//! Nothing here reads or writes a contact. The password never leaves the keychain, the DAV client and
//! Mail's client except as the link command's one argument, and no reply body reaches an error.

use std::collections::BTreeMap;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::calendar::{self, SERVICE as CALENDAR};
use crate::calendar_editing::Choice;
use crate::calendar_icloud;
use crate::contacts_accounts::{self, Acct, SyncMode, SERVICE as CONTACTS};
use crate::dav::{self, DavError};
use crate::error::{Error, Result};
use crate::icloud_editing;
use crate::secret::Secret;
use crate::secrets;

/// `connector_sources.provider` and `person_sources.provider` of an Apple (iCloud) account.
pub const PROVIDER: &str = crate::people::PROVIDER_ICLOUD;
/// The id prefix of a Contacts connector row: `icloudcontacts:<apple id>`. A one-way door, like the
/// keychain prefix in `secrets` (a table test pins both).
pub const CONTACTS_ID_PREFIX: &str = "icloudcontacts:";
/// The id prefix of a Calendar connector row: `icloudcal:<apple id>`, and so of its calendars' ids.
/// The same kind of one-way door.
pub const CALENDAR_ID_PREFIX: &str = "icloudcal:";
/// `connector_sources.service` of an Apple ID's mail, whose row and tables are Mail's own.
pub const MAIL: &str = "mail";

/// `settings` key: `{ "<apple id>": "once" | "live" }`. An account that isn't listed is not synced.
pub const SYNC_KEY: &str = "icloud_contacts_sync";
/// `settings` key: `{ "<apple id>": "on" | "paused" }`. An account that isn't listed has sending off.
pub const WRITING_KEY: &str = "icloud_contacts_writing";
/// `settings` key: the Apple IDs that ever allowed PM to change their contacts, as a JSON list.
pub const WRITE_GRANTED_KEY: &str = "icloud_contacts_write_granted";
/// `settings` key: `{ "<apple id>": { "at": ISO instant, "skipped": n } }`, when the account's last
/// complete full sync finished and how many cards it could not take.
pub const COPIED_KEY: &str = "icloud_contacts_copied";
/// Since when each paused account's Sync has been Paused ([`contacts_accounts::PAUSED_KEY`]'s shape).
pub const PAUSED_KEY: &str = "icloud_contacts_sync_paused";
/// Each account's Lists choice ([`contacts_accounts::LISTS_KEY`]'s shape).
pub const LISTS_KEY: &str = "icloud_contacts_lists";

/// The version of the blob in the keychain item.
const PASSWORD_BLOB_VERSION: u8 = 1;
/// The longest an Apple ID PM accepts: an email address's own limit.
const MAX_APPLE_ID: usize = 254;
/// The longest password PM accepts (Apple's are 19 characters).
const MAX_PASSWORD: usize = 128;

/// An Apple ID as an account of this provider.
pub fn acct(apple_id: &str) -> Acct<'_> {
    Acct::new(PROVIDER, apple_id)
}

// --- the Apple ID and the password, as typed -----------------------------------------------------------

/// The Apple ID PM stores an account under: trimmed and lowercased, and an email address in shape. Errors
/// say what to fix, never what was typed.
pub fn parse_apple_id(raw: &str) -> Result<String> {
    let id = contacts_accounts::key_of(raw);
    let bad = || {
        Error::Other(
            "That doesn't look like an Apple Account email. Type the address you sign in to Apple \
             with."
                .into(),
        )
    };
    if id.is_empty()
        || id.len() > MAX_APPLE_ID
        || id.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(bad());
    }
    match id.split_once('@') {
        Some((local, domain))
            if !local.is_empty()
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
                && !domain.contains('@') =>
        {
            Ok(id)
        }
        _ => Err(bad()),
    }
}

/// The app-specific password as PM keeps it. Apple shows one as four groups of four letters
/// (`abcd-efgh-ijkl-mnop`), and a paste may carry spaces or lose the dashes, so sixteen letters in
/// any spacing become that form; anything else is kept as typed (minus the spaces around it) and left
/// for Apple to judge.
pub fn parse_password(raw: &str) -> Result<Secret> {
    let trimmed = raw.trim();
    let letters: String = trimmed
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    let kept = if letters.len() == 16 && letters.chars().all(|c| c.is_ascii_alphabetic()) {
        letters
            .to_ascii_lowercase()
            .as_bytes()
            .chunks(4)
            .map(|g| String::from_utf8_lossy(g).into_owned())
            .collect::<Vec<_>>()
            .join("-")
    } else {
        trimmed.to_string()
    };
    if kept.is_empty() || kept.len() > MAX_PASSWORD || kept.chars().any(char::is_control) {
        return Err(Error::Other(
            "Type the app-specific password Apple made for PM, the one that looks like \
             abcd-efgh-ijkl-mnop."
                .into(),
        ));
    }
    Ok(Secret::from(kept))
}

// --- the keychain item ---------------------------------------------------------------------------------

/// What the keychain item holds. Never printed: a `Secret` redacts itself, and this has no `Debug`.
#[derive(Serialize, Deserialize)]
struct StoredPassword {
    v: u8,
    app_password: Secret,
}

/// The keychain key of an Apple ID's password, the same for every service.
pub fn password_key(apple_id: &str) -> String {
    secrets::token_key_for(PROVIDER, CONTACTS, &contacts_accounts::key_of(apple_id))
        .expect("icloud/contacts is a password-bearing pair")
}

/// Save an Apple ID's password. The caller holds the key's refresh lock, so a link, an unlink and a
/// release can't interleave.
pub fn store_password(apple_id: &str, password: &Secret) -> Result<()> {
    let blob = serde_json::to_string(&StoredPassword {
        v: PASSWORD_BLOB_VERSION,
        app_password: password.clone(),
    })
    .map_err(|_| Error::Other("PM couldn't prepare the password to save it.".into()))?;
    secrets::set_icloud_secret_for(&password_key(apple_id), &blob)
}

/// An Apple ID's password, or `None` when the keychain has none or PM can't read what it has (a
/// blob of a version PM doesn't know reads as none, which shows Reconnect). A keychain that fails
/// outright is an error.
pub fn read_password(apple_id: &str) -> Result<Option<Secret>> {
    let Some(raw) = secrets::get_icloud_secret_for(&password_key(apple_id))? else {
        return Ok(None);
    };
    Ok(serde_json::from_str::<StoredPassword>(raw.expose())
        .ok()
        .filter(|stored| stored.v == PASSWORD_BLOB_VERSION)
        .map(|stored| stored.app_password))
}

/// Whether the keychain may hold a password, with no network. One that can't say (locked, say) may be
/// holding it, so it counts: what Connectors shows must not ask for a new password then (a sync that
/// couldn't read it says so as an error), and a link that then fails must not delete one that may be
/// another vault's ([`password_left_unused`]).
pub fn may_have_password(apple_id: &str) -> bool {
    may_hold(&read_password(apple_id))
}

fn may_hold(read: &Result<Option<Secret>>) -> bool {
    !matches!(read, Ok(None))
}

/// Delete an Apple ID's password. Absent is success.
pub fn clear_password(apple_id: &str) -> Result<()> {
    secrets::clear_icloud_secret_for(&password_key(apple_id))
}

/// A DAV client for an Apple ID with the password the keychain holds, for a pass that reads its
/// contacts. `None` when there is no readable password (the account then needs reconnecting). Takes
/// no lock and touches no store: the caller holds no DB guard (a keychain can wait on an unlock
/// prompt).
pub fn client_for(apple_id: &str) -> Result<Option<dav::Client>> {
    let Some(password) = read_password(apple_id)? else {
        return Ok(None);
    };
    let client = dav::Client::new(
        &contacts_accounts::key_of(apple_id),
        dav::Auth::AppPassword(password),
    )?;
    Ok(Some(client))
}

// --- link validation ------------------------------------------------------------------------------------

/// What a refused password says: Apple's refusal, and the one thing that most often causes it.
fn refused() -> Error {
    Error::Other(
        "Apple refused the password. Check the Apple Account email, and use an app-specific \
         password, not your usual Apple Account password. If you changed your Apple Account \
         password since you made it, make a new one at account.apple.com: changing it revokes every \
         app-specific password."
            .into(),
    )
}

/// Ask Apple whether `apple_id` and `password` open Contacts, before anything is saved. Network, so no
/// lock may be held. A refusal saves nothing and says so in words; every other failure is one of
/// the DAV client's fixed sentences.
pub async fn check_credentials(apple_id: &str, password: &Secret) -> Result<()> {
    let client = dav::Client::new(apple_id, dav::Auth::AppPassword(password.clone()))?;
    check_with(&client).await
}

/// [`check_credentials`] for a password PM already holds, where a refusal is an answer (the user is
/// asked for a new one) and not an error: `false` when Apple refused it.
pub async fn opens_contacts(apple_id: &str, password: &Secret) -> Result<bool> {
    let client = dav::Client::new(apple_id, dav::Auth::AppPassword(password.clone()))?;
    accepted(&client).await
}

async fn accepted<T: dav::client::Transport>(client: &dav::Client<T>) -> Result<bool> {
    match dav::discover::contacts(client).await {
        Ok(_) => Ok(true),
        Err(DavError::SignedOut) => Ok(false),
        Err(e) => Err(e.into()),
    }
}

async fn check_with<T: dav::client::Transport>(client: &dav::Client<T>) -> Result<()> {
    if accepted(client).await? {
        Ok(())
    } else {
        Err(refused())
    }
}

/// The account's calendar home and calendars, found with `password` before anything is saved.
/// Network, so no lock may be held.
pub async fn find_calendars(
    apple_id: &str,
    password: &Secret,
) -> Result<(calendar_icloud::Account, calendar_icloud::Listing)> {
    opens_calendars(apple_id, password)
        .await?
        .ok_or_else(refused)
}

/// [`find_calendars`] for a password PM already holds: `None` when Apple refused it.
pub async fn opens_calendars(
    apple_id: &str,
    password: &Secret,
) -> Result<Option<(calendar_icloud::Account, calendar_icloud::Listing)>> {
    let client = dav::Client::new(apple_id, dav::Auth::AppPassword(password.clone()))?;
    match calendar_icloud::discover_calendars(&client, apple_id).await {
        Ok(found) => Ok(Some(found)),
        Err(DavError::SignedOut) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

// --- the Calendar row and its calendars -----------------------------------------------------------------

/// The `connector_sources.id` (and `calendars.source_id`) of an Apple ID's calendars.
pub fn calendar_source_id(apple_id: &str) -> String {
    format!(
        "{CALENDAR_ID_PREFIX}{}",
        contacts_accounts::key_of(apple_id)
    )
}

/// What turning Calendar on writes to the store, in the caller's one guard: the account's row (reset
/// to `ok`), its calendar home and its calendars, each new one ticked. Turning it on again keeps the
/// ticks, the quiet marks and the kinds.
pub fn record_calendar_link(
    conn: &Connection,
    apple_id: &str,
    account: &calendar_icloud::Account,
    listing: &calendar_icloud::Listing,
) -> Result<()> {
    let id = contacts_accounts::key_of(apple_id);
    let source = calendar_source_id(&id);
    calendar::upsert_source(conn, &source, PROVIDER, Some(&id), &id)?;
    calendar_icloud::save_account(conn, &source, account)?;
    register_calendar_list(conn, &source, listing)
}

/// Bring the account's `calendars` rows to what iCloud lists now. Only a complete listing removes
/// one.
pub fn register_calendar_list(
    conn: &Connection,
    source_id: &str,
    listing: &calendar_icloud::Listing,
) -> Result<()> {
    let items: Vec<_> = listing
        .calendars
        .iter()
        .map(|c| calendar::RawCalendarInput {
            remote_id: c.input.remote_id.clone(),
            name: c.input.name.clone(),
            color: c.input.color.clone(),
            is_primary: c.input.is_primary,
            facts: c.input.facts.clone(),
        })
        .collect();
    calendar::register_calendars(conn, source_id, PROVIDER, &items, listing.complete, |_| {
        true
    })?;
    Ok(())
}

/// Whether the Apple ID's calendars are linked.
pub fn has_calendar(conn: &Connection, apple_id: &str) -> Result<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM connector_sources \
          WHERE provider = ?1 AND account_email = ?2 AND service = ?3",
        params![PROVIDER, contacts_accounts::key_of(apple_id), CALENDAR],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

/// The store half of removing the Apple ID's calendars: the calendars, their events, PM's copy of
/// their files and the row, and the choice to edit them. Nothing changes in iCloud.
pub fn settle_calendar_removed(conn: &Connection, apple_id: &str) -> Result<()> {
    icloud_editing::set_choice(conn, apple_id, None)?;
    calendar::remove_source(conn, &calendar_source_id(apple_id))
}

// --- the Contacts row and its settings ------------------------------------------------------------------

/// What linking writes to the store, in the caller's one guard: the account's row (reset to `ok`) and
/// mode, its sending choice gone (a link asks for reading, as Google's does) and, when the last copy
/// could no longer describe the account, that note gone too: a new link's own state is what the status
/// should read, and not the date and skipped count of a copy made under an earlier one. Same rule as
/// Google's: an account with no row before this link (new, or let go of) or Copy once, whose pass is
/// always a full one and writes the note again.
pub fn record_link(conn: &Connection, apple_id: &str, mode: SyncMode) -> Result<()> {
    let this = acct(apple_id);
    let was_linked = contacts_accounts::is_linked_for(conn, this)?;
    contacts_accounts::upsert_source_for(conn, this)?;
    contacts_accounts::set_sync_mode_for(conn, this, Some(mode))?;
    contacts_accounts::set_writing_choice_for(conn, this, None)?;
    contacts_accounts::set_paused_for(conn, this, None)?;
    if !was_linked || mode == SyncMode::Once {
        contacts_accounts::set_full_sync_for(conn, this, None)?;
    }
    Ok(())
}

/// Turn sending PM's changes to the account on, or off again. Only a Keep in sync account sends. Off is
/// `paused`, not no choice, so the account still says that the user once turned it on.
pub fn choose_sending(conn: &Connection, apple_id: &str, on: bool) -> Result<()> {
    let this = acct(apple_id);
    if !contacts_accounts::is_linked_for(conn, this)?
        || contacts_accounts::sync_mode_for(conn, this)? != Some(SyncMode::Live)
    {
        return Err(Error::Other(
            "Sending your changes to iCloud works with Keep in sync. Link this Apple account with \
             Keep in sync first."
                .into(),
        ));
    }
    if on {
        contacts_accounts::set_writing_choice_for(conn, this, Some(Choice::On))?;
        contacts_accounts::mark_write_granted_for(conn, this)
    } else if contacts_accounts::writing_choice_for(conn, this)?.is_some() {
        contacts_accounts::set_writing_choice_for(conn, this, Some(Choice::Paused))
    } else {
        Ok(())
    }
}

/// Reconnect after a refused or lost password: the account's rows are `ok` again. Returns whether
/// the account has any row at all, which is what a reconnect needs (an account with no row is linked,
/// not reconnected). A paused Contacts stays paused: the password may have been typed for the
/// calendars, and only linking Contacts ([`record_link`]) asks for its sync again.
pub fn mark_reconnected(conn: &Connection, apple_id: &str) -> Result<bool> {
    let changed = conn.execute(
        "UPDATE connector_sources SET state = 'ok' \
          WHERE provider = ?1 AND account_email = ?2",
        params![PROVIDER, contacts_accounts::key_of(apple_id)],
    )?;
    Ok(changed > 0)
}

/// What a reconnect writes to the store, in the caller's one guard: the account's rows are `ok` again
/// and, when its calendars were asked for with the new password (`found`), their home, your addresses
/// and the calendar list are what Apple says now. An account can move to another host, and the old
/// one refuses the new password too, so going on with it would ask for a reconnect again at once.
/// Calendars removed while Apple answered stay removed. Returns whether there was a row to reconnect.
pub fn record_reconnect(
    conn: &Connection,
    apple_id: &str,
    found: Option<&(calendar_icloud::Account, calendar_icloud::Listing)>,
) -> Result<bool> {
    if !mark_reconnected(conn, apple_id)? {
        return Ok(false);
    }
    if let Some((account, listing)) = found {
        if has_calendar(conn, apple_id)? {
            let source = calendar_source_id(apple_id);
            calendar_icloud::save_account(conn, &source, account)?;
            register_calendar_list(conn, &source, listing)?;
        }
    }
    Ok(true)
}

/// Whether any iCloud service of this Apple ID other than `service` still has a row: the password
/// stays while one does. (Calendar's rows join the count when they exist.)
pub fn others_use_password(conn: &Connection, apple_id: &str, service: &str) -> Result<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM connector_sources \
          WHERE provider = ?1 AND account_email = ?2 AND service <> ?3",
        params![PROVIDER, contacts_accounts::key_of(apple_id), service],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

/// The store half of stopping the Contacts service: its row goes, its mode and sending choice are
/// cleared and every link stays ("Not syncing"). The last copy's note and the grant record stay, as
/// Google's Stop syncing leaves them.
pub fn settle_contacts_stopped(conn: &Connection, apple_id: &str) -> Result<()> {
    let this = acct(apple_id);
    contacts_accounts::remove_source_for(conn, this)?;
    contacts_accounts::set_sync_mode_for(conn, this, None)?;
    contacts_accounts::set_paused_for(conn, this, None)?;
    contacts_accounts::set_lists_for(conn, this, None)?;
    contacts_accounts::set_writing_choice_for(conn, this, None)
}

/// Whether the Apple ID has any iCloud row (any service's).
pub fn has_rows(conn: &Connection, apple_id: &str) -> Result<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM connector_sources WHERE provider = ?1 AND account_email = ?2",
        params![PROVIDER, contacts_accounts::key_of(apple_id)],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

/// After a link or reconnect that saved a password and then failed: whether that password is used by
/// nothing and must go again. Not when the keychain held one before (`had`: it was another link's,
/// and stays as it was), nor while a row of the open store names the Apple ID. With no store open
/// (locked, or taken for a move) nothing can name it, so it goes.
pub fn password_left_unused(conn: Option<&Connection>, apple_id: &str, had: bool) -> bool {
    if had {
        return false;
    }
    // A store that can't say is read as no row: the link that saved the password failed either way.
    !conn.is_some_and(|c| has_rows(c, apple_id).unwrap_or(false))
}

/// The store half of Forget this account's links, after the Contacts service was stopped (its row and
/// mode gone): the last copy's note (it was about links that are gone now), then every link of this
/// Apple ID's Contacts, tombstones and lists included. People, labels and every other account's
/// links, a Google account at the same address among them, stay.
pub fn settle_links_forgotten(
    conn: &Connection,
    apple_id: &str,
) -> Result<crate::people::sources::ForgottenLinks> {
    let this = acct(apple_id);
    contacts_accounts::set_full_sync_for(conn, this, None)?;
    crate::people::sources::forget_account_links(conn, this)
}

/// Whether the Apple ID's Contacts may be switched from Keep in sync to Copy once (an error says why
/// not), and whether the password stays for another iCloud service of the Apple ID.
pub fn may_switch_to_copy_once(conn: &Connection, apple_id: &str) -> Result<bool> {
    if contacts_accounts::sync_mode_for(conn, acct(apple_id))? != Some(SyncMode::Live) {
        return Err(Error::Other(
            "Only an account that is kept in sync can be switched to Copy once.".into(),
        ));
    }
    others_use_password(conn, apple_id, CONTACTS)
}

/// Whether a finished Copy once is still the account's to let go of: linked and in Copy once mode (the
/// user may have chosen Keep in sync or stopped it while the copy ran). `None` when it isn't;
/// otherwise whether the password stays for another iCloud service of the Apple ID.
pub fn finished_copy_release(conn: &Connection, apple_id: &str) -> Result<Option<bool>> {
    let this = acct(apple_id);
    if !contacts_accounts::is_linked_for(conn, this)?
        || contacts_accounts::sync_mode_for(conn, this)? != Some(SyncMode::Once)
    {
        return Ok(None);
    }
    Ok(Some(others_use_password(conn, apple_id, CONTACTS)?))
}

/// The store half of a Copy once account's copy finishing: its row goes with PM's copy of the password
/// and its mode stays Copy once, so the screen still says when it was copied. Every link stays. (Google's
/// finished copy settles the same way.)
pub fn settle_copy_finished(conn: &Connection, apple_id: &str) -> Result<()> {
    let this = acct(apple_id);
    contacts_accounts::remove_source_for(conn, this)?;
    contacts_accounts::set_sync_mode_for(conn, this, Some(SyncMode::Once))?;
    contacts_accounts::set_paused_for(conn, this, None)?;
    contacts_accounts::set_writing_choice_for(conn, this, None)
}

/// The store half of unlinking the Apple account: every iCloud row of the Apple ID goes (each
/// service's, the calendars and their events with Calendar's), and the Contacts settings settle as
/// in [`settle_contacts_stopped`]. People and links are never touched.
pub fn settle_unlinked(conn: &Connection, apple_id: &str) -> Result<()> {
    settle_calendar_removed(conn, apple_id)?;
    conn.execute(
        "DELETE FROM connector_sources WHERE provider = ?1 AND account_email = ?2",
        params![PROVIDER, contacts_accounts::key_of(apple_id)],
    )?;
    let this = acct(apple_id);
    contacts_accounts::set_sync_mode_for(conn, this, None)?;
    contacts_accounts::set_paused_for(conn, this, None)?;
    contacts_accounts::set_lists_for(conn, this, None)?;
    contacts_accounts::set_writing_choice_for(conn, this, None)
}

// --- what Connectors shows ------------------------------------------------------------------------------

/// One Apple ID as Connectors shows it: which services it has and whether PM can sign in with it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppleAccount {
    pub apple_id: String,
    /// The Apple ID has a Contacts row.
    pub contacts: bool,
    /// The Apple ID has a Calendar row.
    pub calendar: bool,
    /// The Apple ID has a Mail row (`service = 'mail'`, INVARIANTS.md I-47).
    pub mail: bool,
    /// The keychain holds a password, or wouldn't say ([`may_have_password`]).
    pub has_password: bool,
    /// A row is there and the password isn't (a restore, a joined vault, a keychain that lost it), or
    /// Apple refused it: type a new app-specific password for the same Apple ID.
    pub needs_reconnect: bool,
}

/// The store's half of the Apple accounts, read under the DB guard; the keychain's half is asked after
/// the guard is released ([`Self::all`]), because a keychain can wait on an unlock prompt.
pub struct AppleRead {
    rows: BTreeMap<String, AppleRow>,
}

/// What the store has of one Apple ID.
#[derive(Default)]
struct AppleRow {
    contacts: bool,
    calendar: bool,
    mail: bool,
    /// Some row is `unreachable`: Apple refused the password.
    refused: bool,
}

impl AppleRead {
    pub fn read(conn: &Connection) -> Result<Self> {
        let mut stmt = conn.prepare(
            "SELECT account_email, service, state FROM connector_sources \
              WHERE provider = ?1 AND account_email IS NOT NULL ORDER BY created_at",
        )?;
        let found = stmt
            .query_map(params![PROVIDER], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut rows: BTreeMap<String, AppleRow> = BTreeMap::new();
        for (apple_id, service, state) in found {
            let entry = rows.entry(apple_id).or_default();
            entry.contacts |= service == CONTACTS;
            entry.calendar |= service == CALENDAR;
            entry.mail |= service == MAIL;
            entry.refused |= state == "unreachable";
        }
        Ok(AppleRead { rows })
    }

    /// Every Apple ID with a row, in the order Rust sorts them. `has_password` says whether the
    /// keychain holds one for an Apple ID; passed in so a test builds the answer without a keychain.
    pub fn all(&self, has_password: impl Fn(&str) -> bool) -> Vec<AppleAccount> {
        self.rows
            .iter()
            .map(|(apple_id, row)| {
                let has = has_password(apple_id);
                AppleAccount {
                    apple_id: apple_id.clone(),
                    contacts: row.contacts,
                    calendar: row.calendar,
                    mail: row.mail,
                    has_password: has,
                    needs_reconnect: !has || row.refused,
                }
            })
            .collect()
    }

    /// One Apple ID, `None` when it has no row.
    pub fn one(&self, apple_id: &str, has_password: impl Fn(&str) -> bool) -> Option<AppleAccount> {
        let key = contacts_accounts::key_of(apple_id);
        self.all(has_password)
            .into_iter()
            .find(|a| a.apple_id == key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contacts_accounts::FullSync;
    use crate::dav::client::fake::{client, reply, ScriptedHops};

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const ID: &str = "ramit@example.org";

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        (dir, conn)
    }

    /// The strings that cannot change without orphaning something a user already holds. Pinned
    /// together so a rename fails here.
    #[test]
    fn the_one_way_door_strings_are_pinned() {
        assert_eq!(PROVIDER, "icloud");
        assert_eq!(CONTACTS_ID_PREFIX, "icloudcontacts:");
        assert_eq!(secrets::ICLOUD_APP_PASSWORD_PREFIX, "icloud_app_password::");
        assert_eq!(
            password_key(" Ramit@Example.org "),
            "icloud_app_password::ramit@example.org"
        );
        assert_eq!(
            contacts_accounts::source_id_for(acct(" Ramit@Example.org ")),
            "icloudcontacts:ramit@example.org"
        );
        assert_eq!(
            [SYNC_KEY, WRITING_KEY, WRITE_GRANTED_KEY, COPIED_KEY],
            [
                "icloud_contacts_sync",
                "icloud_contacts_writing",
                "icloud_contacts_write_granted",
                "icloud_contacts_copied"
            ]
        );
        // Google's are unchanged, and none of the two providers' keys is the other's.
        for key in [SYNC_KEY, WRITING_KEY, WRITE_GRANTED_KEY, COPIED_KEY] {
            assert!(key.starts_with("icloud_contacts_"), "{key}");
        }
        assert_eq!(
            [
                contacts_accounts::SYNC_KEY,
                contacts_accounts::WRITING_KEY,
                contacts_accounts::WRITE_GRANTED_KEY,
                contacts_accounts::COPIED_KEY
            ],
            [
                "contacts_sync",
                "contacts_writing",
                "contacts_write_granted",
                "contacts_copied"
            ]
        );
        assert_eq!(contacts_accounts::SOURCE_ID_PREFIX, "gcontacts:");
        assert_eq!(CONTACTS, "contacts");
    }

    #[test]
    fn an_apple_id_is_an_email_stored_lowercased() {
        assert_eq!(parse_apple_id("  Ramit@Example.ORG ").unwrap(), ID);
        for bad in [
            "",
            "   ",
            "ramit",
            "@example.org",
            "ramit@",
            "ramit@example",
            "ramit@.org",
            "ramit@example.",
            "ra mit@example.org",
            "ramit@@example.org",
            "ramit@exa@mple.org",
            "ramit@example.org x",
            &format!("{}@example.org", "a".repeat(260)),
        ] {
            let said = parse_apple_id(bad).expect_err("refused").to_string();
            assert!(said.contains("Apple Account email"), "{bad:?}: {said}");
            assert!(
                !said.contains("ramit"),
                "an error never repeats what was typed"
            );
        }
    }

    #[test]
    fn a_password_is_put_in_apples_own_shape_when_it_is_sixteen_letters() {
        for typed in [
            "abcd-efgh-ijkl-mnop",
            "  abcd-efgh-ijkl-mnop\n",
            "abcd efgh ijkl mnop",
            "abcdefghijklmnop",
            "ABCD-EFGH-IJKL-MNOP",
        ] {
            assert_eq!(
                parse_password(typed).unwrap().expose(),
                "abcd-efgh-ijkl-mnop",
                "{typed:?}"
            );
        }
        // Anything else is kept as typed, for Apple to judge.
        assert_eq!(parse_password(" abc-123 ").unwrap().expose(), "abc-123");
        assert_eq!(
            parse_password("abcd-efgh-ijkl-mnop-qrst").unwrap().expose(),
            "abcd-efgh-ijkl-mnop-qrst"
        );
        for bad in ["", "   ", "a\u{7}b", &"x".repeat(MAX_PASSWORD + 1)] {
            let said = parse_password(bad).expect_err("refused").to_string();
            assert!(said.contains("app-specific password"), "{said}");
        }
    }

    #[test]
    fn the_stored_blob_is_versioned_and_never_printed() {
        let blob = serde_json::to_string(&StoredPassword {
            v: 1,
            app_password: Secret::from("abcd-efgh-ijkl-mnop"),
        })
        .unwrap();
        assert_eq!(blob, r#"{"v":1,"app_password":"abcd-efgh-ijkl-mnop"}"#);
        let back: StoredPassword = serde_json::from_str(&blob).unwrap();
        assert_eq!(back.app_password.expose(), "abcd-efgh-ijkl-mnop");
        // A version PM doesn't know is not a password it can use.
        let future: StoredPassword =
            serde_json::from_str(r#"{"v":2,"app_password":"abcd-efgh-ijkl-mnop"}"#).unwrap();
        assert_ne!(future.v, PASSWORD_BLOB_VERSION);
        assert!(serde_json::from_str::<StoredPassword>(r#"{"v":1}"#).is_err());
        assert!(serde_json::from_str::<StoredPassword>("not json").is_err());
    }

    #[test]
    fn linking_writes_the_row_and_the_mode_and_a_second_provider_never_sees_them() {
        let (_dir, conn) = store();
        // The same address is also a linked Google account.
        contacts_accounts::upsert_source(&conn, ID).unwrap();
        contacts_accounts::set_sync_mode(&conn, ID, Some(SyncMode::Once)).unwrap();
        record_link(&conn, ID, SyncMode::Live).unwrap();
        let this = acct(ID);
        assert!(contacts_accounts::is_linked_for(&conn, this).unwrap());
        assert_eq!(
            contacts_accounts::sync_mode_for(&conn, this).unwrap(),
            Some(SyncMode::Live)
        );
        // Google's entry for the same address is untouched, and the two rows have their own ids.
        assert_eq!(
            contacts_accounts::sync_mode(&conn, ID).unwrap(),
            Some(SyncMode::Once)
        );
        assert_eq!(
            contacts_accounts::linked_emails_of(&conn, "icloud").unwrap(),
            vec![ID.to_string()]
        );
        assert_eq!(contacts_accounts::linked_emails(&conn).unwrap(), vec![ID]);
        let ids: Vec<String> = conn
            .prepare("SELECT id FROM connector_sources ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        assert_eq!(
            ids,
            [
                "gcontacts:ramit@example.org",
                "icloudcontacts:ramit@example.org"
            ]
        );
        // The settings are under iCloud's own keys.
        assert_eq!(
            crate::db::get_setting(&conn, SYNC_KEY).unwrap().as_deref(),
            Some(r#"{"ramit@example.org":"live"}"#)
        );
    }

    #[test]
    fn a_relink_keeps_the_last_copy_note_a_keep_in_sync_account_still_has() {
        let (_dir, conn) = store();
        let note = FullSync {
            at: "2026-12-18T10:00:00Z".into(),
            skipped: 2,
            given_up: Default::default(),
        };
        let this = acct(ID);
        record_link(&conn, ID, SyncMode::Live).unwrap();
        contacts_accounts::set_full_sync_for(&conn, this, Some(note.clone())).unwrap();
        // Keep in sync again, row still there: the note stays, nothing would write it back.
        record_link(&conn, ID, SyncMode::Live).unwrap();
        assert_eq!(
            contacts_accounts::full_syncs_of(&conn, PROVIDER)
                .unwrap()
                .get(ID),
            Some(&note)
        );
        // Copy once is always a full pass, which writes it again.
        record_link(&conn, ID, SyncMode::Once).unwrap();
        assert!(contacts_accounts::full_syncs_of(&conn, PROVIDER)
            .unwrap()
            .is_empty());
        // A link with no row before it starts clean.
        settle_contacts_stopped(&conn, ID).unwrap();
        contacts_accounts::set_full_sync_for(&conn, this, Some(note)).unwrap();
        record_link(&conn, ID, SyncMode::Live).unwrap();
        assert!(contacts_accounts::full_syncs_of(&conn, PROVIDER)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn sending_is_a_switch_of_pms_own_for_an_account_kept_in_sync() {
        let (_dir, conn) = store();
        let this = acct(ID);
        let choice = || contacts_accounts::writing_choice_for(&conn, this).unwrap();
        let refused = choose_sending(&conn, ID, true).unwrap_err().to_string();
        assert!(refused.contains("Keep in sync"), "{refused}");
        record_link(&conn, ID, SyncMode::Once).unwrap();
        assert!(choose_sending(&conn, ID, true).is_err());
        record_link(&conn, ID, SyncMode::Live).unwrap();
        // Off until it is turned on, and turning off what never was on chooses nothing.
        choose_sending(&conn, ID, false).unwrap();
        assert_eq!(choice(), None);
        choose_sending(&conn, " Ramit@Example.org ", true).unwrap();
        assert_eq!(choice(), Some(Choice::On));
        choose_sending(&conn, ID, false).unwrap();
        assert_eq!(choice(), Some(Choice::Paused));
        // A Google account at the same address is not switched with it.
        assert_eq!(contacts_accounts::writing_choice(&conn, ID).unwrap(), None);
    }

    #[test]
    fn linking_turns_off_a_sending_choice_a_read_only_link_cannot_carry() {
        let (_dir, conn) = store();
        let this = acct(ID);
        contacts_accounts::set_writing_choice_for(&conn, this, Some(Choice::On)).unwrap();
        record_link(&conn, ID, SyncMode::Live).unwrap();
        assert_eq!(
            contacts_accounts::writing_choice_for(&conn, this).unwrap(),
            None
        );
    }

    #[test]
    fn a_reconnect_resets_the_row_and_needs_one() {
        let (_dir, conn) = store();
        assert!(
            !mark_reconnected(&conn, ID).unwrap(),
            "no row, nothing to reconnect"
        );
        record_link(&conn, ID, SyncMode::Live).unwrap();
        conn.execute("UPDATE connector_sources SET state = 'unreachable'", [])
            .unwrap();
        assert!(mark_reconnected(&conn, " RAMIT@example.org ").unwrap());
        let state: String = conn
            .query_row("SELECT state FROM connector_sources", [], |r| r.get(0))
            .unwrap();
        assert_eq!(state, "ok");
    }

    /// Reconnecting for the calendars isn't asking for the contacts: paused ones stay paused. Linking
    /// Contacts is, and ends the pause.
    #[test]
    fn a_reconnect_leaves_paused_contacts_paused() {
        let (_dir, conn) = store();
        let this = acct(ID);
        record_link(&conn, ID, SyncMode::Live).unwrap();
        let since = Some("2026-12-01T09:00:00Z".to_string());
        contacts_accounts::set_paused_for(&conn, this, since).unwrap();
        assert!(record_reconnect(&conn, ID, None).unwrap());
        assert!(contacts_accounts::paused_since_for(&conn, this)
            .unwrap()
            .is_some());
        record_link(&conn, ID, SyncMode::Live).unwrap();
        assert!(contacts_accounts::paused_since_for(&conn, this)
            .unwrap()
            .is_none());
    }

    /// A keychain that won't answer may still hold the password, so PM asks for no new one; a
    /// refusal does, whatever the keychain says.
    #[test]
    fn a_keychain_that_wont_answer_asks_for_no_new_password() {
        let (_dir, conn) = store();
        record_link(&conn, ID, SyncMode::Live).unwrap();
        let locked = |_: &str| may_hold(&Err(Error::Other("locked".into())));
        let one = AppleRead::read(&conn).unwrap().one(ID, locked).unwrap();
        assert!(one.has_password && !one.needs_reconnect);
        conn.execute("UPDATE connector_sources SET state = 'unreachable'", [])
            .unwrap();
        let one = AppleRead::read(&conn).unwrap().one(ID, locked).unwrap();
        assert!(one.needs_reconnect);
    }

    #[test]
    fn the_password_stays_while_another_service_of_the_apple_id_uses_it() {
        let (_dir, conn) = store();
        record_link(&conn, ID, SyncMode::Live).unwrap();
        assert!(!others_use_password(&conn, ID, CONTACTS).unwrap());
        // A service that isn't Contacts (Calendar's rows, when they exist) keeps the password.
        conn.execute(
            "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('icloudcal:ramit@example.org', 'icloud', 'calendar', ?1, ?1)",
            params![ID],
        )
        .unwrap();
        assert!(others_use_password(&conn, ID, CONTACTS).unwrap());
        // And the other way round: Calendar leaving would find Contacts still there.
        assert!(others_use_password(&conn, ID, "calendar").unwrap());
        // Another Apple ID's rows, and Google's for the same address, don't count.
        assert!(!others_use_password(&conn, "other@example.org", CONTACTS).unwrap());
        contacts_accounts::upsert_source(&conn, ID).unwrap();
        conn.execute(
            "DELETE FROM connector_sources WHERE provider = 'icloud'",
            [],
        )
        .unwrap();
        assert!(!others_use_password(&conn, ID, CONTACTS).unwrap());
    }

    /// Stopping Contacts removes its row and choices and leaves every link; unlinking the Apple
    /// account also takes the other services' rows. Google's rows for the same address stay.
    #[test]
    fn stopping_and_unlinking_settle_the_store_and_keep_the_people() {
        let (_dir, conn) = store();
        let person = crate::people::create_person(
            &conn,
            &crate::people::PersonDraft {
                given_name: "Sam".into(),
                family_name: "Example".into(),
                ..Default::default()
            },
        )
        .unwrap();
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id) \
             VALUES (?1, 'icloud', ?2, '/1/card/a.vcf')",
            params![person, ID],
        )
        .unwrap();
        contacts_accounts::upsert_source(&conn, ID).unwrap();
        let calendar_row = "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('icloudcal:ramit@example.org', 'icloud', 'calendar', 'c', 'ramit@example.org')";
        for unlink in [false, true] {
            record_link(&conn, ID, SyncMode::Live).unwrap();
            conn.execute(calendar_row, []).unwrap();
            let this = acct(ID);
            contacts_accounts::set_writing_choice_for(&conn, this, Some(Choice::Paused)).unwrap();
            if unlink {
                settle_unlinked(&conn, ID).unwrap();
            } else {
                settle_contacts_stopped(&conn, ID).unwrap();
            }
            assert!(!contacts_accounts::is_linked_for(&conn, this).unwrap());
            assert_eq!(contacts_accounts::sync_mode_for(&conn, this).unwrap(), None);
            assert_eq!(
                contacts_accounts::writing_choice_for(&conn, this).unwrap(),
                None
            );
            let calendar_rows: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM connector_sources WHERE provider = 'icloud'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(calendar_rows, i64::from(!unlink), "unlink = {unlink}");
            conn.execute(
                "DELETE FROM connector_sources WHERE provider = 'icloud'",
                [],
            )
            .unwrap();
            // The link, the person and Google's row are all still there.
            let links: i64 = conn
                .query_row("SELECT COUNT(*) FROM person_sources", [], |r| r.get(0))
                .unwrap();
            assert_eq!(links, 1);
            assert!(contacts_accounts::is_linked(&conn, ID).unwrap());
        }
    }

    /// A finished Copy once lets go of the row and the password but stays Copy once, so the screen
    /// still says when it was copied; every link stays, and Google's row for the address is untouched.
    #[test]
    fn a_finished_copy_drops_the_row_and_stays_copy_once() {
        let (_dir, conn) = store();
        let this = acct(ID);
        contacts_accounts::upsert_source(&conn, ID).unwrap();
        record_link(&conn, ID, SyncMode::Once).unwrap();
        contacts_accounts::set_writing_choice_for(&conn, this, Some(Choice::On)).unwrap();
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id) \
             VALUES (NULL, 'icloud', ?1, '/1/card/a.vcf')",
            params![ID],
        )
        .unwrap();
        settle_copy_finished(&conn, ID).unwrap();
        assert!(!contacts_accounts::is_linked_for(&conn, this).unwrap());
        assert_eq!(
            contacts_accounts::sync_mode_for(&conn, this).unwrap(),
            Some(SyncMode::Once)
        );
        assert_eq!(
            contacts_accounts::writing_choice_for(&conn, this).unwrap(),
            None
        );
        assert!(contacts_accounts::is_linked(&conn, ID).unwrap());
        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM person_sources", [], |r| r.get(0))
            .unwrap();
        assert_eq!(links, 1);
    }

    #[test]
    fn status_reads_the_store_and_asks_the_keychain_after() {
        let (_dir, conn) = store();
        record_link(&conn, ID, SyncMode::Live).unwrap();
        record_link(&conn, "sam@example.org", SyncMode::Once).unwrap();
        // A Google account is not an Apple one.
        contacts_accounts::upsert_source(&conn, "google-person@example.org").unwrap();
        let read = AppleRead::read(&conn).unwrap();
        let signed_in = |id: &str| id == ID;
        let all = read.all(signed_in);
        assert_eq!(
            all,
            vec![
                AppleAccount {
                    apple_id: ID.into(),
                    contacts: true,
                    calendar: false,
                    mail: false,
                    has_password: true,
                    needs_reconnect: false
                },
                AppleAccount {
                    apple_id: "sam@example.org".into(),
                    contacts: true,
                    calendar: false,
                    mail: false,
                    has_password: false,
                    needs_reconnect: true
                },
            ]
        );
        // Apple refusing the password (the pass marked the row) is Reconnect even with one saved.
        conn.execute(
            "UPDATE connector_sources SET state = 'unreachable' WHERE account_email = ?1",
            params![ID],
        )
        .unwrap();
        let read = AppleRead::read(&conn).unwrap();
        let one = read.one(" RAMIT@example.org", |_| true).unwrap();
        assert!(one.has_password && one.needs_reconnect);
        assert!(read.one("nobody@example.org", |_| true).is_none());
    }

    #[test]
    fn contacts_accounts_sees_an_apple_account_and_reads_its_sending_from_the_switch() {
        use crate::calendar_editing::EditingStatus;
        let (_dir, conn) = store();
        record_link(&conn, ID, SyncMode::Live).unwrap();
        let read = || {
            let read = contacts_accounts::AccountsRead::read(&conn).unwrap();
            // The password holds no scope, and none is asked for.
            read.one(acct(ID), |_| Some(None)).unwrap()
        };
        let one = read();
        assert_eq!(one.provider, "icloud");
        assert_eq!(one.mode, Some(SyncMode::Live));
        assert!(one.signed_in && !one.needs_reconnect);
        assert_eq!(one.sending, EditingStatus::Off);
        choose_sending(&conn, ID, true).unwrap();
        assert_eq!(read().sending, EditingStatus::On);
        choose_sending(&conn, ID, false).unwrap();
        assert_eq!(read().sending, EditingStatus::Paused);
        // No password in the keychain is Reconnect, as for a restored vault.
        let read = contacts_accounts::AccountsRead::read(&conn).unwrap();
        let none = read.one(acct(ID), |_| None).unwrap();
        assert!(!none.signed_in && none.needs_reconnect);
    }

    #[test]
    fn clearing_a_providers_settings_leaves_the_other_providers() {
        let (_dir, conn) = store();
        let this = acct(ID);
        record_link(&conn, ID, SyncMode::Live).unwrap();
        contacts_accounts::mark_write_granted_for(&conn, this).unwrap();
        contacts_accounts::set_sync_mode(&conn, ID, Some(SyncMode::Live)).unwrap();
        contacts_accounts::clear_all(&conn).unwrap();
        assert_eq!(
            contacts_accounts::sync_mode_for(&conn, this).unwrap(),
            Some(SyncMode::Live),
            "Google's Clear credentials leaves Apple's settings"
        );
        contacts_accounts::clear_all_of(&conn, PROVIDER).unwrap();
        for key in [SYNC_KEY, WRITING_KEY, WRITE_GRANTED_KEY, COPIED_KEY] {
            assert_eq!(crate::db::get_setting(&conn, key).unwrap(), None, "{key}");
        }
    }

    const PRINCIPAL: &str = r#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>/</D:href><D:propstat><D:prop>
        <D:current-user-principal><D:href>/1/principal/</D:href></D:current-user-principal></D:prop>
        <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>"#;

    #[tokio::test]
    async fn a_refused_password_says_so_and_changes_nothing() {
        let c = client(ScriptedHops::new(|_| Ok(reply(401, &[], "secret words"))));
        let said = check_with(&c).await.expect_err("refused").to_string();
        assert!(said.starts_with("Apple refused the password"), "{said}");
        // The commonest slip: typing the password they sign in to Apple with.
        assert!(
            said.contains("use an app-specific password, not your usual Apple Account password"),
            "{said}"
        );
        assert!(said.contains("revokes every app-specific password"));
        assert!(!said.contains("secret words"));
        // For a password PM holds, the refusal is an answer; being offline still isn't one.
        assert!(!accepted(&c).await.unwrap());
        let gone = client(ScriptedHops::new(|_| Err(DavError::Offline)));
        assert!(accepted(&gone).await.is_err());
        // Offline and a throttle are not a refusal.
        let c = client(ScriptedHops::new(|_| Err(DavError::Offline)));
        let said = check_with(&c).await.err().unwrap().to_string();
        assert!(said.contains("couldn't reach Apple"), "{said}");
        let c = client(ScriptedHops::new(|_| Ok(reply(429, &[], ""))));
        assert!(check_with(&c)
            .await
            .err()
            .unwrap()
            .to_string()
            .contains("busy"));
        // A server that answers the first step and then breaks.
        let c = client(ScriptedHops::new(|seen| {
            Ok(if seen.path() == "/" {
                reply(207, &[], PRINCIPAL)
            } else {
                reply(403, &[], "no")
            })
        }));
        assert!(check_with(&c)
            .await
            .err()
            .unwrap()
            .to_string()
            .contains("HTTP 403"));
    }

    /// The one place the password sits with a `Debug` around it is the client's `Auth`, and it
    /// redacts. What Connectors reads about an account has a fixed set of fields, none of them the
    /// password: adding one fails here.
    #[test]
    fn the_password_is_never_in_a_debug_print_or_an_answer() {
        let auth = dav::Auth::AppPassword(Secret::from("abcd-efgh-ijkl-mnop"));
        assert!(!format!("{auth:?}").contains("abcd"));
        let account = serde_json::to_value(AppleAccount {
            apple_id: ID.into(),
            contacts: true,
            calendar: true,
            mail: false,
            has_password: true,
            needs_reconnect: false,
        })
        .unwrap();
        let mut fields: Vec<&str> = account
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        fields.sort_unstable();
        assert_eq!(
            fields,
            [
                "apple_id",
                "calendar",
                "contacts",
                "has_password",
                "mail",
                "needs_reconnect"
            ]
        );
    }

    /// The Calendar service: its row and calendars beside Contacts, one password between them, and
    /// unlinking takes the calendars' events too.
    #[tokio::test]
    async fn calendar_shares_the_password_and_unlinking_takes_its_events() {
        let server = crate::calendar_icloud::fake::Server::default();
        server.add_calendar("home", "Home", &["VEVENT"]);
        let (account, listing) =
            calendar_icloud::discover_calendars(&server.client(), " Ramit@Example.org ")
                .await
                .unwrap();
        let (_dir, conn) = store();
        record_link(&conn, ID, SyncMode::Live).unwrap();
        assert!(!has_calendar(&conn, ID).unwrap());
        record_calendar_link(&conn, ID, &account, &listing).unwrap();
        assert_eq!(
            calendar_source_id(" Ramit@Example.org "),
            format!("icloudcal:{ID}")
        );
        assert_eq!(
            calendar::account_email_of(&calendar_source_id(ID)).unwrap(),
            ID
        );
        assert!(has_calendar(&conn, ID).unwrap());
        assert!(others_use_password(&conn, ID, CONTACTS).unwrap());
        assert!(others_use_password(&conn, ID, CALENDAR).unwrap());
        let one = AppleRead::read(&conn).unwrap().one(ID, |_| true).unwrap();
        assert!(one.contacts && one.calendar && !one.needs_reconnect);
        // Turning it on again keeps the choices made on a calendar.
        let id = format!("icloudcal:{ID}:home");
        calendar::set_calendar_quiet(&conn, &id, true).unwrap();
        record_calendar_link(&conn, ID, &account, &listing).unwrap();
        assert!(calendar::calendar_by_id(&conn, &id).unwrap().unwrap().quiet);
        conn.execute(
            "INSERT INTO calendar_events(id, calendar_id, summary, start, all_day) \
             VALUES ('e', ?1, 'Dentist', '2026-12-01T10:00:00Z', 0)",
            params![id],
        )
        .unwrap();
        // Contacts stopped: the calendars still use the password.
        settle_contacts_stopped(&conn, ID).unwrap();
        assert!(!others_use_password(&conn, ID, CALENDAR).unwrap());
        assert!(!password_left_unused(Some(&conn), ID, false));
        settle_unlinked(&conn, ID).unwrap();
        for table in ["connector_sources", "calendars", "calendar_events"] {
            let n: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(n, 0, "{table}");
        }
    }

    /// A link that saved a password and then failed lets it go again, unless it was there before or a
    /// row of the open store still names the Apple ID.
    #[test]
    fn a_failed_link_lets_go_of_a_password_nothing_uses() {
        let (_dir, conn) = store();
        // Nothing names it: it goes, with a store open or none.
        assert!(password_left_unused(Some(&conn), ID, false));
        assert!(password_left_unused(None, ID, false));
        // It was there before the link: another link's, so it stays.
        assert!(!password_left_unused(Some(&conn), ID, true));
        assert!(!password_left_unused(None, ID, true));
        // A keychain that couldn't say before the link may have held one: that counts as one.
        assert!(may_hold(&Ok(Some(Secret::from("abcd-efgh-ijkl-mnop")))));
        assert!(may_hold(&Err(Error::Other("locked".into()))));
        assert!(!may_hold(&Ok(None)));
        // A Google account at the address names no Apple password.
        contacts_accounts::upsert_source(&conn, ID).unwrap();
        assert!(password_left_unused(Some(&conn), ID, false));
        // Any iCloud row of the Apple ID uses it (the link got as far as its row, or Calendar has one).
        record_link(&conn, ID, SyncMode::Live).unwrap();
        assert!(has_rows(&conn, " RAMIT@example.org ").unwrap());
        assert!(!password_left_unused(Some(&conn), ID, false));
        settle_contacts_stopped(&conn, ID).unwrap();
        conn.execute(
            "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('icloudcal:ramit@example.org', 'icloud', 'calendar', ?1, ?1)",
            params![ID],
        )
        .unwrap();
        assert!(!password_left_unused(Some(&conn), ID, false));
        assert!(!has_rows(&conn, "other@example.org").unwrap());
    }

    fn icloud_link(conn: &Connection, person: i64, path: &str) {
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, state) \
             VALUES (?1, 'icloud', ?2, ?3, 'linked')",
            params![person, ID, path],
        )
        .unwrap();
    }

    fn count(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    /// Forget this account's links: the Contacts row and mode go first (the stop), then the copy note
    /// and every link of this Apple ID's Contacts, tombstones and lists too. The people and labels
    /// stay, and a Google account at the same address keeps everything.
    #[test]
    fn forgetting_an_apple_accounts_links_touches_only_its_own() {
        let (_dir, conn) = store();
        let person = crate::people::create_person(
            &conn,
            &crate::people::PersonDraft {
                given_name: "Ramit".into(),
                family_name: "Example".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let label = crate::people::create_label(&conn, "Book Club").unwrap();
        record_link(&conn, ID, SyncMode::Live).unwrap();
        contacts_accounts::set_full_sync_for(
            &conn,
            acct(ID),
            Some(FullSync {
                at: "2026-12-18T10:00:00Z".into(),
                skipped: 1,
                given_up: Default::default(),
            }),
        )
        .unwrap();
        icloud_link(&conn, person, "/1/card/a.vcf");
        // A tombstone of this account (no person), and its list.
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, state) \
             VALUES (NULL, 'icloud', ?1, '/1/card/b.vcf', 'ignored')",
            params![ID],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO label_sources(label_id, provider, account, external_id) \
             VALUES (?1, 'icloud', ?2, '/1/card/list.vcf')",
            params![label, ID],
        )
        .unwrap();
        // Google at the same address: a link and a group.
        contacts_accounts::upsert_source(&conn, ID).unwrap();
        contacts_accounts::set_sync_mode(&conn, ID, Some(SyncMode::Live)).unwrap();
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, state) \
             VALUES (?1, 'google', ?2, 'people/c1', 'linked')",
            params![person, ID],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO label_sources(label_id, provider, account, external_id) \
             VALUES (?1, 'google', ?2, 'contactGroups/g1')",
            params![label, ID],
        )
        .unwrap();

        settle_contacts_stopped(&conn, ID).unwrap();
        let forgotten = settle_links_forgotten(&conn, ID).unwrap();
        assert_eq!((forgotten.people, forgotten.labels), (2, 1));
        assert!(!contacts_accounts::is_linked_for(&conn, acct(ID)).unwrap());
        assert_eq!(
            contacts_accounts::sync_mode_for(&conn, acct(ID)).unwrap(),
            None
        );
        assert!(contacts_accounts::full_syncs_of(&conn, PROVIDER)
            .unwrap()
            .is_empty());
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM person_sources WHERE provider = 'icloud'"
            ),
            0
        );
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM label_sources WHERE provider = 'icloud'"
            ),
            0
        );
        // Google's account, the person and the label are as they were.
        assert!(contacts_accounts::is_linked(&conn, ID).unwrap());
        assert_eq!(
            contacts_accounts::sync_mode(&conn, ID).unwrap(),
            Some(SyncMode::Live)
        );
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM person_sources WHERE provider = 'google'"
            ),
            1
        );
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM label_sources WHERE provider = 'google'"
            ),
            1
        );
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM people"), 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM contact_labels"), 1);
    }

    /// A finished copy lets go only of an account still linked in Copy once, and of the password only
    /// while no other iCloud service of the Apple ID uses it.
    #[test]
    fn a_finished_copy_is_released_only_for_the_account_it_ran_for() {
        let (_dir, conn) = store();
        assert_eq!(finished_copy_release(&conn, ID).unwrap(), None, "no row");
        record_link(&conn, ID, SyncMode::Live).unwrap();
        assert_eq!(
            finished_copy_release(&conn, ID).unwrap(),
            None,
            "switched to Keep in sync while the copy ran"
        );
        record_link(&conn, ID, SyncMode::Once).unwrap();
        // Google's Copy once at the same address is not this account's.
        contacts_accounts::upsert_source(&conn, ID).unwrap();
        contacts_accounts::set_sync_mode(&conn, ID, Some(SyncMode::Live)).unwrap();
        assert_eq!(finished_copy_release(&conn, ID).unwrap(), Some(false));
        conn.execute(
            "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('icloudcal:ramit@example.org', 'icloud', 'calendar', ?1, ?1)",
            params![ID],
        )
        .unwrap();
        assert_eq!(
            finished_copy_release(&conn, ID).unwrap(),
            Some(true),
            "Calendar keeps the password"
        );
        settle_contacts_stopped(&conn, ID).unwrap();
        assert_eq!(finished_copy_release(&conn, ID).unwrap(), None, "stopped");
    }

    /// Switch to Copy once: refused unless the account is kept in sync; the password stays while
    /// another iCloud service uses it; the row goes, the mode is Copy once, every link stays, and a
    /// Google account at the same address is untouched.
    #[test]
    fn switching_an_apple_account_to_copy_once() {
        let (_dir, conn) = store();
        let said = may_switch_to_copy_once(&conn, ID).expect_err("not linked");
        assert!(said.to_string().contains("kept in sync"));
        record_link(&conn, ID, SyncMode::Once).unwrap();
        assert!(may_switch_to_copy_once(&conn, ID).is_err());
        record_link(&conn, ID, SyncMode::Live).unwrap();
        assert!(!may_switch_to_copy_once(&conn, ID).unwrap());
        conn.execute(
            "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('icloudcal:ramit@example.org', 'icloud', 'calendar', ?1, ?1)",
            params![ID],
        )
        .unwrap();
        assert!(
            may_switch_to_copy_once(&conn, ID).unwrap(),
            "Calendar keeps it"
        );
        contacts_accounts::upsert_source(&conn, ID).unwrap();
        contacts_accounts::set_sync_mode(&conn, ID, Some(SyncMode::Live)).unwrap();
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, state) \
             VALUES (NULL, 'icloud', ?1, '/1/card/a.vcf', 'linked')",
            params![ID],
        )
        .unwrap();
        settle_copy_finished(&conn, ID).unwrap();
        assert!(!contacts_accounts::is_linked_for(&conn, acct(ID)).unwrap());
        assert_eq!(
            contacts_accounts::sync_mode_for(&conn, acct(ID)).unwrap(),
            Some(SyncMode::Once)
        );
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM person_sources WHERE provider = 'icloud'"
            ),
            1
        );
        assert!(contacts_accounts::is_linked(&conn, ID).unwrap());
        assert_eq!(
            contacts_accounts::sync_mode(&conn, ID).unwrap(),
            Some(SyncMode::Live)
        );
        // Calendar's row (and so the password) is still there.
        assert!(has_rows(&conn, ID).unwrap());
    }
}
