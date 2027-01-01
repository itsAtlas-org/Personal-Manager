// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Google accounts for Contacts (spec 7.1 and 7.2): which accounts PM is linked to, how each is
//! used, the consent that lets PM send changes, and the call that learns which account signed in.
//!
//! Each linked account is a separate service, not a widened Calendar token: a `connector_sources`
//! row `gcontacts:<email>` (provider `google`, service `contacts`) and a keychain token
//! `google_oauth_token_contacts::<email>`. These `settings` keys hold the user's choices, copying
//! [`crate::calendar_editing`]'s shape (one JSON object per key, lowercased address as the key):
//! - [`SYNC_KEY`], `{ email: "once" | "live" }`: Copy once, or Keep in sync;
//! - [`WRITING_KEY`], `{ email: "on" | "paused" }`: whether PM sends the user's changes;
//! - [`WRITE_GRANTED_KEY`], `[email]`: the accounts that ever granted the write scope, which outlives
//!   the choice;
//! - [`COPIED_KEY`], `{ email: { at, skipped } }`: when the last complete full sync finished and how
//!   many contacts it could not take.
//!
//! Sending is **on** only while three things hold, as calendar editing's rule: the user turned it on
//! (the choice), the account's token carries Google's `contacts` scope, and the user hasn't paused it.
//! The choice is the gate, not the scope: a scope alone never turns sending on, and switching to Copy
//! once or stopping removes the choice.
//!
//! Nothing here reads or writes a contact. The one call it makes is to Google's OpenID Connect
//! userinfo endpoint, which names the account, and it answers in words of its own: a Google reply's
//! body never reaches an error (a body can hold a person's address), except for two things that
//! hold no contact data: the machine reason codes of a refusal, copied through a whitelist, and the
//! link a disabled People API's 403 names for turning it on (met by the sync's reads).

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::calendar_editing::{self, Choice, ConsentVerdict, EditingStatus};
use crate::error::{Error, Result};
use crate::google;
use crate::secrets;

/// `connector_sources.service` of a Contacts account (no CHECK on the column, so no migration).
pub const SERVICE: &str = "contacts";
/// The id prefix of a Contacts connector row: `gcontacts:<email>`. A one-way door, like the
/// keychain prefix in `secrets` and the `clientData` key below: a stored id or token that no longer
/// matches is an account PM can't find (a table test pins all of them).
pub const SOURCE_ID_PREFIX: &str = "gcontacts:";
/// The `clientData` key PM puts on a Google contact it creates, holding the person's random id, so a
/// create that was lost on the way can be found again. A one-way door: contacts already in a
/// Google account carry it.
// Named here so the one-way-door table pins it with the others; the request plans (the pure core
// and the write path) put it on a created contact.
pub const PM_UID_CLIENT_DATA_KEY: &str = "pm.uid";

/// `settings` key: `{ "<lowercased email>": "once" | "live" }`. An account that isn't listed is not
/// synced ("Not syncing"), whatever links it keeps.
pub const SYNC_KEY: &str = "contacts_sync";
/// `settings` key: `{ "<lowercased email>": "on" | "paused" }`. An account that isn't listed has
/// sending off.
pub const WRITING_KEY: &str = "contacts_writing";
/// `settings` key: the (lowercased) accounts that granted PM the Contacts write scope, as a JSON
/// list. Separate from the choice, because the grant outlives it: Stop syncing, Copy once and a
/// read-only reconnect leave Google's grant as it was, and only a revoke ends it.
pub const WRITE_GRANTED_KEY: &str = "contacts_write_granted";
/// `settings` key: `{ "<lowercased email>": { "at": ISO instant, "skipped": n } }`, when the account's
/// last complete full sync finished and how many contacts it could not take (no room on the person, a
/// value PM refuses). A date and a count, never a contact. It is what lets a Copy once account, whose
/// Contacts row goes with its sign-in at the end of the copy, still say when it was copied and that
/// the copy left some out. An Apple account's entry also has `"given_up": { "contacts", "lists" }` when
/// PM went on without cards Apple never gave ([`GivenUp`]).
pub const COPIED_KEY: &str = "contacts_copied";

/// `settings` key: `{ "<lowercased email>": "<ISO instant>" }`, the Keep in sync accounts whose Sync
/// is Paused, and since when. A key of its own, not a third value of [`SYNC_KEY`]: a map holding a
/// value an older PM doesn't know reads there as empty, which would show every account as Not syncing.
pub const PAUSED_KEY: &str = "contacts_sync_paused";
/// `settings` key: `{ "<lowercased email>": { "mode": "keep"|"once"|"off", "copied": date|null } }`,
/// what an account does with its lists. An account that isn't listed keeps them in sync.
pub const LISTS_KEY: &str = "contacts_lists";

/// What an account does with its lists (Google's contact groups, iCloud's group cards), which are
/// PM's labels.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ListsMode {
    /// Lists and labels stay in step, both ways where PM sends.
    #[default]
    Keep,
    /// The lists are brought in once, then left alone.
    Once,
    /// The account's lists and PM's labels stay apart.
    Off,
}

/// An account's Lists choice, as [`LISTS_KEY`] holds it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListsChoice {
    pub mode: ListsMode,
    /// The day (`YYYY-MM-DD`) a `once` copy of the lists finished; `None` while it is owed.
    #[serde(default)]
    pub copied: Option<String>,
}

impl ListsChoice {
    /// The lists were asked for once and that copy hasn't finished. Only a complete full listing
    /// finishes it, so every pass lists everything until one has.
    pub fn copy_owed(&self) -> bool {
        self.mode == ListsMode::Once && self.copied.is_none()
    }
}

/// The last complete full sync of an account, as [`COPIED_KEY`] holds it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FullSync {
    pub at: String,
    /// Contacts it could not take, those of `given_up` among them.
    #[serde(default)]
    pub skipped: i64,
    #[serde(default, skip_serializing_if = "GivenUp::is_none")]
    pub given_up: GivenUp,
}

/// How many cards PM went on without because Apple lists them and never gives them
/// (`contacts_sync::pass_icloud`): people's cards, and lists. Counts only.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct GivenUp {
    pub contacts: i64,
    pub lists: i64,
}

impl GivenUp {
    fn is_none(&self) -> bool {
        *self == GivenUp::default()
    }
}

/// How an account is used, as stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncMode {
    /// Copy once: sign in, copy, keep each person's link, then forget the sign-in.
    Once,
    /// Keep in sync: the sign-in stays and PM checks Google on a schedule.
    Live,
}

/// Whether PM may send changes to an account's Google Contacts. The same four answers as calendar
/// editing's status, so the one rule serves both.
pub type SendingStatus = EditingStatus;

/// The address every account is stored under: trimmed and lowercased, as Calendar's are.
pub fn key_of(email: &str) -> String {
    calendar_editing::account_key(email)
}

// --- an account of any provider ---

/// One account a contacts sync reads: the provider that owns it and the address it is stored under.
/// Two providers can hold the same address, so nothing about an account is looked up by the address
/// alone: its connector row, its settings, its links and its runtime state all carry the provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Acct<'a> {
    /// `people::PROVIDERS`, an account provider's word (never `vcard`).
    pub provider: &'a str,
    /// The lowercased address ([`key_of`]); the settings helpers fold it again, so a raw one is safe.
    pub email: &'a str,
}

impl<'a> Acct<'a> {
    pub fn new(provider: &'a str, email: &'a str) -> Self {
        Acct { provider, email }
    }

    /// A Google account, which is what the Google-only commands deal in.
    pub fn google(email: &'a str) -> Self {
        Acct::new(crate::people::PROVIDER_GOOGLE, email)
    }

    /// The owned form that a map or a due list keeps, the address folded.
    pub fn key(&self) -> AcctKey {
        AcctKey {
            provider: self.provider.to_string(),
            email: key_of(self.email),
        }
    }
}

/// An account as a map key: [`Acct`] owned. Its order is provider, then address.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct AcctKey {
    pub provider: String,
    pub email: String,
}

impl AcctKey {
    pub fn as_acct(&self) -> Acct<'_> {
        Acct::new(&self.provider, &self.email)
    }
}

impl From<Acct<'_>> for AcctKey {
    fn from(a: Acct<'_>) -> Self {
        a.key()
    }
}

/// What differs between providers' Contacts accounts: the connector row's id prefix and the six
/// `settings` keys (each a map by address, or for the grant a list). Google's are the constants
/// above and never change; a provider's keys are its own, so an address that two providers share
/// never meets itself in a map.
struct ProviderKeys {
    provider: &'static str,
    source_prefix: &'static str,
    sync: &'static str,
    writing: &'static str,
    write_granted: &'static str,
    copied: &'static str,
    paused: &'static str,
    lists: &'static str,
}

const GOOGLE_KEYS: ProviderKeys = ProviderKeys {
    provider: crate::people::PROVIDER_GOOGLE,
    source_prefix: SOURCE_ID_PREFIX,
    sync: SYNC_KEY,
    writing: WRITING_KEY,
    write_granted: WRITE_GRANTED_KEY,
    copied: COPIED_KEY,
    paused: PAUSED_KEY,
    lists: LISTS_KEY,
};

/// Apple (iCloud): the keys and the id prefix are [`crate::icloud_accounts`]'s, which owns the account.
const ICLOUD_KEYS: ProviderKeys = ProviderKeys {
    provider: crate::icloud_accounts::PROVIDER,
    source_prefix: crate::icloud_accounts::CONTACTS_ID_PREFIX,
    sync: crate::icloud_accounts::SYNC_KEY,
    writing: crate::icloud_accounts::WRITING_KEY,
    write_granted: crate::icloud_accounts::WRITE_GRANTED_KEY,
    copied: crate::icloud_accounts::COPIED_KEY,
    paused: crate::icloud_accounts::PAUSED_KEY,
    lists: crate::icloud_accounts::LISTS_KEY,
};

/// Microsoft (Outlook, Microsoft 365). One-way doors like the others: a stored id or key that no longer
/// matches is an account PM can't find. `writing` and `write_granted` stay empty while PM only reads
/// Outlook ([`can_send`]).
const MICROSOFT_KEYS: ProviderKeys = ProviderKeys {
    provider: crate::people::PROVIDER_MICROSOFT,
    source_prefix: "mscontacts:",
    sync: "microsoft_contacts_sync",
    writing: "microsoft_contacts_writing",
    write_granted: "microsoft_contacts_write_granted",
    copied: "microsoft_contacts_copied",
    paused: "microsoft_contacts_sync_paused",
    lists: "microsoft_contacts_lists",
};

/// A second provider, in tests only. It proves that nothing in the sync reads Google's keys or
/// Google's row for a provider that isn't Google.
#[cfg(test)]
pub const SECOND_PROVIDER: &str = "second";
#[cfg(test)]
const SECOND_KEYS: ProviderKeys = ProviderKeys {
    provider: SECOND_PROVIDER,
    source_prefix: "secondcontacts:",
    sync: "second_contacts_sync",
    writing: "second_contacts_writing",
    write_granted: "second_contacts_write_granted",
    copied: "second_contacts_copied",
    paused: "second_contacts_sync_paused",
    lists: "second_contacts_lists",
};

/// Every provider that has Contacts accounts, in the order they are listed.
const KNOWN: &[ProviderKeys] = &[
    GOOGLE_KEYS,
    ICLOUD_KEYS,
    MICROSOFT_KEYS,
    #[cfg(test)]
    SECOND_KEYS,
];

/// The providers that have Contacts accounts.
pub fn providers() -> impl Iterator<Item = &'static str> {
    KNOWN.iter().map(|k| k.provider)
}

/// Whether PM has a way to change this provider's contacts at all. Outlook is read and nothing more: its
/// sign-in doesn't allow a change, and no code in PM asks for one, so sending is never on for it,
/// whatever its settings hold (a hand-made or newer store's could say otherwise).
pub fn can_send(provider: &str) -> bool {
    provider != crate::people::PROVIDER_MICROSOFT
}

fn keys_of(provider: &str) -> Result<&'static ProviderKeys> {
    KNOWN
        .iter()
        .find(|k| k.provider == provider)
        .ok_or_else(|| Error::Other(format!("PM has no Contacts accounts from \"{provider}\".")))
}

// --- the connector row and the keychain token ---

/// The `connector_sources.id` of one account's Contacts row. A provider PM doesn't know gets an id no
/// row has, so it is an account PM can't find rather than a Google one.
pub fn source_id_for(acct: Acct) -> String {
    let key = key_of(acct.email);
    match keys_of(acct.provider) {
        Ok(k) => format!("{}{key}", k.source_prefix),
        Err(_) => format!("{}:contacts:{key}", acct.provider),
    }
}

/// The `connector_sources.id` of one Google account's Contacts row, as the tests spell it.
#[cfg(test)]
pub fn source_id(email: &str) -> String {
    source_id_for(Acct::google(email))
}

/// The keychain key of one Google account's Contacts token.
pub fn token_key(email: &str) -> String {
    secrets::token_key_for(crate::people::PROVIDER_GOOGLE, SERVICE, &key_of(email))
        .expect("google/contacts is a token-bearing pair")
}

/// The keychain key of one Microsoft account's Contacts token.
pub fn microsoft_token_key(email: &str) -> String {
    secrets::token_key_for(crate::people::PROVIDER_MICROSOFT, SERVICE, &key_of(email))
        .expect("microsoft/contacts is a token-bearing pair")
}

/// Register (or refresh) the Contacts row of an account of any provider; resets its state to `ok`.
pub fn upsert_source_for(conn: &Connection, acct: Acct) -> Result<()> {
    let email = key_of(acct.email);
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
         VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(id) DO UPDATE SET label = excluded.label, \
             account_email = excluded.account_email, state = 'ok'",
        params![source_id_for(acct), acct.provider, SERVICE, email, email],
    )?;
    Ok(())
}

/// Register (or refresh) the Contacts row of a Google account; resets its state to `ok`.
pub fn upsert_source(conn: &Connection, email: &str) -> Result<()> {
    upsert_source_for(conn, Acct::google(email))
}

/// The accounts of one provider with a Contacts row (signed in, or restored from a backup without
/// their sign-in), in the order they were linked.
pub fn linked_emails_of(conn: &Connection, provider: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT account_email FROM connector_sources \
          WHERE provider = ?1 AND service = ?2 AND account_email IS NOT NULL ORDER BY created_at",
    )?;
    let rows = stmt
        .query_map(params![provider, SERVICE], |r| r.get::<_, String>(0))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

/// The Google accounts with a Contacts row.
pub fn linked_emails(conn: &Connection) -> Result<Vec<String>> {
    linked_emails_of(conn, crate::people::PROVIDER_GOOGLE)
}

/// Remove an account's Contacts row. Its people and their links stay.
pub fn remove_source_for(conn: &Connection, acct: Acct) -> Result<()> {
    conn.execute(
        "DELETE FROM connector_sources WHERE id = ?1 AND service = ?2",
        params![source_id_for(acct), SERVICE],
    )?;
    Ok(())
}

/// Remove a Google account's Contacts row. Its people and their links stay.
pub fn remove_source(conn: &Connection, email: &str) -> Result<()> {
    remove_source_for(conn, Acct::google(email))
}

/// Whether an account has a Contacts row.
pub fn is_linked_for(conn: &Connection, acct: Acct) -> Result<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM connector_sources WHERE id = ?1 AND service = ?2",
        params![source_id_for(acct), SERVICE],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

/// Whether a Google account has a Contacts row.
pub fn is_linked(conn: &Connection, email: &str) -> Result<bool> {
    is_linked_for(conn, Acct::google(email))
}

/// What the keychain holds for an account's Contacts sign-in, with no network: `None` when there is
/// none (or PM can't read the one there), else the scopes it records. The outer `None` is what a
/// restored store shows as "Reconnect". Apple's app-specific password has no scopes, so one that is
/// there (or a keychain that wouldn't say, which is no reason to ask for another) reads as
/// `Some(None)`; a provider PM has no sign-in reader for reads as having none.
pub fn stored_token_scope_for(acct: Acct) -> Option<Option<String>> {
    match acct.provider {
        crate::people::PROVIDER_GOOGLE => stored_token_scope(acct.email),
        crate::people::PROVIDER_ICLOUD => {
            crate::icloud_accounts::may_have_password(acct.email).then_some(None)
        }
        crate::people::PROVIDER_MICROSOFT => {
            crate::microsoft::stored_scope(&microsoft_token_key(acct.email))
        }
        _ => None,
    }
}

/// What the keychain holds for a Google account's Contacts token ([`stored_token_scope_for`]).
pub fn stored_token_scope(email: &str) -> Option<Option<String>> {
    let raw = secrets::get_google_token_for(&token_key(email))
        .ok()
        .flatten()?;
    let token: google::Token = serde_json::from_str(raw.expose()).ok()?;
    Some(token.scope)
}

// --- the user's choices ---
//
// Each is a map by address under the provider's own key ([`ProviderKeys`]). The `_for` forms take the
// account; the forms without it are Google's, the provider the Google-only commands deal in.

/// Every stored mode of one provider's accounts. A value PM can't read reads as no mode for every
/// account.
pub fn sync_modes_of(conn: &Connection, provider: &str) -> Result<BTreeMap<String, SyncMode>> {
    calendar_editing::read_account_map(conn, keys_of(provider)?.sync)
}

/// One account's mode.
pub fn sync_mode_for(conn: &Connection, acct: Acct) -> Result<Option<SyncMode>> {
    Ok(sync_modes_of(conn, acct.provider)?
        .get(&key_of(acct.email))
        .copied())
}

/// One Google account's mode.
pub fn sync_mode(conn: &Connection, email: &str) -> Result<Option<SyncMode>> {
    sync_mode_for(conn, Acct::google(email))
}

/// Store (or with `None`, clear) one account's mode.
pub fn set_sync_mode_for(conn: &Connection, acct: Acct, mode: Option<SyncMode>) -> Result<()> {
    calendar_editing::write_account_entry(conn, keys_of(acct.provider)?.sync, acct.email, mode)
}

/// Store (or with `None`, clear) one Google account's mode.
pub fn set_sync_mode(conn: &Connection, email: &str, mode: Option<SyncMode>) -> Result<()> {
    set_sync_mode_for(conn, Acct::google(email), mode)
}

/// Every stored sending choice of one provider's accounts.
pub fn writing_choices_of(conn: &Connection, provider: &str) -> Result<BTreeMap<String, Choice>> {
    calendar_editing::read_account_map(conn, keys_of(provider)?.writing)
}

/// One account's sending choice.
pub fn writing_choice_for(conn: &Connection, acct: Acct) -> Result<Option<Choice>> {
    Ok(writing_choices_of(conn, acct.provider)?
        .get(&key_of(acct.email))
        .copied())
}

/// One Google account's sending choice.
pub fn writing_choice(conn: &Connection, email: &str) -> Result<Option<Choice>> {
    writing_choice_for(conn, Acct::google(email))
}

/// Store (or with `None`, clear) one account's sending choice. Any but Paused ends a pause of PM's own.
pub fn set_writing_choice_for(conn: &Connection, acct: Acct, choice: Option<Choice>) -> Result<()> {
    if choice != Some(Choice::Paused) {
        crate::contacts_sync::sending_stopped::forget(conn, acct)?;
    }
    calendar_editing::write_account_entry(conn, keys_of(acct.provider)?.writing, acct.email, choice)
}

/// Store (or with `None`, clear) one Google account's sending choice.
pub fn set_writing_choice(conn: &Connection, email: &str, choice: Option<Choice>) -> Result<()> {
    set_writing_choice_for(conn, Acct::google(email), choice)
}

/// Each of one provider's accounts' last complete full sync, by lowercased address. A value PM can't
/// read reads as none.
pub fn full_syncs_of(conn: &Connection, provider: &str) -> Result<BTreeMap<String, FullSync>> {
    calendar_editing::read_account_map(conn, keys_of(provider)?.copied)
}

/// Store (or with `None`, clear) one account's last complete full sync.
pub fn set_full_sync_for(conn: &Connection, acct: Acct, last: Option<FullSync>) -> Result<()> {
    calendar_editing::write_account_entry(conn, keys_of(acct.provider)?.copied, acct.email, last)
}

/// Store (or with `None`, clear) one Google account's last complete full sync.
pub fn set_full_sync(conn: &Connection, email: &str, last: Option<FullSync>) -> Result<()> {
    set_full_sync_for(conn, Acct::google(email), last)
}

/// Whether an account granted PM the Contacts write scope and PM hasn't revoked it since.
pub fn write_granted_for(conn: &Connection, acct: Acct) -> Result<bool> {
    Ok(
        calendar_editing::read_account_set(conn, keys_of(acct.provider)?.write_granted)?
            .contains(&key_of(acct.email)),
    )
}

/// Whether `email`'s Google account granted PM the Contacts write scope and PM hasn't revoked it
/// since.
pub fn write_granted(conn: &Connection, email: &str) -> Result<bool> {
    write_granted_for(conn, Acct::google(email))
}

/// Record that an account granted the Contacts write scope.
pub fn mark_write_granted_for(conn: &Connection, acct: Acct) -> Result<()> {
    let key = keys_of(acct.provider)?.write_granted;
    let mut all = calendar_editing::read_account_set(conn, key)?;
    all.insert(key_of(acct.email));
    calendar_editing::write_account_set(conn, key, &all)
}

/// Record that `email`'s Google account granted the Contacts write scope.
pub fn mark_write_granted(conn: &Connection, email: &str) -> Result<()> {
    mark_write_granted_for(conn, Acct::google(email))
}

/// An account's grant was revoked, which ends the write scope with everything else.
pub fn forget_write_grant_for(conn: &Connection, acct: Acct) -> Result<()> {
    let key = keys_of(acct.provider)?.write_granted;
    let mut all = calendar_editing::read_account_set(conn, key)?;
    all.remove(&key_of(acct.email));
    calendar_editing::write_account_set(conn, key, &all)
}

/// PM revoked `email`'s grant at Google, which ends the write scope with everything else.
pub fn forget_write_grant(conn: &Connection, email: &str) -> Result<()> {
    forget_write_grant_for(conn, Acct::google(email))
}

/// Since when the account's Sync is Paused; `None` when it isn't.
pub fn paused_since_for(conn: &Connection, acct: Acct) -> Result<Option<String>> {
    let all: BTreeMap<String, String> =
        calendar_editing::read_account_map(conn, keys_of(acct.provider)?.paused)?;
    Ok(all.get(&key_of(acct.email)).cloned())
}

/// Store (or with `None`, clear) the instant one account's Sync was paused.
pub fn set_paused_for(conn: &Connection, acct: Acct, since: Option<String>) -> Result<()> {
    calendar_editing::write_account_entry(conn, keys_of(acct.provider)?.paused, acct.email, since)
}

/// One account's Lists choice; no entry is Keep.
pub fn lists_for(conn: &Connection, acct: Acct) -> Result<ListsChoice> {
    let all: BTreeMap<String, ListsChoice> =
        calendar_editing::read_account_map(conn, keys_of(acct.provider)?.lists)?;
    Ok(all.get(&key_of(acct.email)).cloned().unwrap_or_default())
}

/// Store (or with `None`, clear: Keep) one account's Lists choice. The one writer of it, so nothing
/// can put an account's lists back in sync (the choice, Remove…, an unlink, a wipe) and leave out the
/// label changes PM made while they weren't: their people are marked for sending here.
pub fn set_lists_for(conn: &Connection, acct: Acct, choice: Option<ListsChoice>) -> Result<()> {
    let kept = sends_lists_for(conn, acct)?;
    calendar_editing::write_account_entry(conn, keys_of(acct.provider)?.lists, acct.email, choice)?;
    if !kept && sends_lists_for(conn, acct)? {
        crate::contacts_sync::choices::mark_label_differences(conn, acct)?;
    }
    Ok(())
}

/// Whether a pass reads the account's lists and applies them to PM's labels: always under Keep, and
/// under Copy the lists once until the copy has finished. A Copy once *contacts* account reads
/// everything each time it copies, so its lists come with the contacts unless left alone.
pub fn reads_lists_for(conn: &Connection, acct: Acct) -> Result<bool> {
    let lists = lists_for(conn, acct)?;
    Ok(match lists.mode {
        ListsMode::Keep => true,
        ListsMode::Off => false,
        ListsMode::Once => {
            lists.copied.is_none() || sync_mode_for(conn, acct)? == Some(SyncMode::Once)
        }
    })
}

/// Whether PM may change the account's lists and a contact's memberships of them: Keep only, and only
/// where PM can send at all.
pub fn sends_lists_for(conn: &Connection, acct: Acct) -> Result<bool> {
    Ok(can_send(acct.provider) && lists_for(conn, acct)?.mode == ListsMode::Keep)
}

/// The settings that follow an account's sign-in being forgotten: its mode becomes `leave_mode`
/// (Copy once keeps `Once`, Stop syncing passes `None`) and its sending choice is removed, so sending
/// reads Off. A pause goes with the sign-in; the Lists choice goes only on Stop syncing, because Copy
/// again still applies it to a Copy once account. The grant stays recorded in [`WRITE_GRANTED_KEY`]:
/// Google's side is unchanged until a revoke. People changed meanwhile keep their `dirty_at`, so
/// turning sending on later asks before sending.
pub fn settle_after_sign_out_for(
    conn: &Connection,
    acct: Acct,
    leave_mode: Option<SyncMode>,
) -> Result<()> {
    set_sync_mode_for(conn, acct, leave_mode)?;
    set_paused_for(conn, acct, None)?;
    if leave_mode.is_none() {
        set_lists_for(conn, acct, None)?;
    }
    set_writing_choice_for(conn, acct, None)
}

/// [`settle_after_sign_out_for`] a Google account.
pub fn settle_after_sign_out(
    conn: &Connection,
    email: &str,
    leave_mode: Option<SyncMode>,
) -> Result<()> {
    settle_after_sign_out_for(conn, Acct::google(email), leave_mode)
}

/// Forget every account's choices of one provider, the grant record with them.
pub fn clear_all_of(conn: &Connection, provider: &str) -> Result<()> {
    let keys = keys_of(provider)?;
    crate::db::delete_setting(conn, keys.sync)?;
    crate::db::delete_setting(conn, keys.writing)?;
    crate::db::delete_setting(conn, keys.copied)?;
    crate::db::delete_setting(conn, keys.paused)?;
    // One by one through the writer: the links outlive this, and so does what they owe.
    let lists: BTreeMap<String, ListsChoice> =
        calendar_editing::read_account_map(conn, keys.lists)?;
    for email in lists.keys() {
        set_lists_for(conn, Acct::new(provider, email), None)?;
    }
    crate::db::delete_setting(conn, keys.lists)?;
    crate::db::delete_setting(conn, keys.write_granted)
}

/// Forget every Google account's choices (the Google client was cleared, so every sign-in went), the
/// grant record with them. Another provider's accounts keep theirs: they have their own keys.
pub fn clear_all(conn: &Connection) -> Result<()> {
    clear_all_of(conn, crate::people::PROVIDER_GOOGLE)
}

/// Whether PM may send an account's changes, from its mode, its sending choice and the scopes its
/// token holds. Sending belongs to Keep in sync only, so any other mode reads Off.
pub fn sending_status(
    mode: Option<SyncMode>,
    choice: Option<Choice>,
    token_scope: Option<&str>,
) -> SendingStatus {
    if mode != Some(SyncMode::Live) {
        return SendingStatus::Off;
    }
    calendar_editing::status_with(choice, token_scope, google::CONTACTS_SCOPE)
}

/// [`sending_status`] by the account's own provider. Apple's password has no scopes to ask for: it
/// could always change contacts, so sending there is a switch of PM's own, and two things decide it,
/// the mode and the choice. Off until the user turns it on.
pub fn sending_status_for(
    provider: &str,
    mode: Option<SyncMode>,
    choice: Option<Choice>,
    token_scope: Option<&str>,
) -> SendingStatus {
    if provider == crate::people::PROVIDER_GOOGLE {
        return sending_status(mode, choice, token_scope);
    }
    if !can_send(provider) {
        return SendingStatus::Off;
    }
    match (mode, choice) {
        (Some(SyncMode::Live), Some(Choice::On)) => SendingStatus::On,
        (Some(SyncMode::Live), Some(Choice::Paused)) => SendingStatus::Paused,
        _ => SendingStatus::Off,
    }
}

/// Classify a finished consent from the scopes Google `granted` and the address it signed in as
/// (`None` when it couldn't be read, which only happens without the read scope): the calendar's rule
/// ([`calendar_editing::classify_consent`]) over Contacts' scopes. `expected` is the account the user
/// meant, or `None` on a first link, where whoever signs in is the account.
///
/// - the read box unticked: nothing is saved (`ReadonlyMissing`);
/// - the write box unticked on a sending consent: the read token is saved and sending stays off
///   (`WriteDeclined`);
/// - another account picked: refused (`WrongAccount`).
///
/// A link consent never asks for the write scope, so for it `Enabled` and `WriteDeclined` both mean
/// "the right account read-granted".
pub fn classify_consent(
    expected: Option<&str>,
    granted: &str,
    signed_in_as: Option<&str>,
) -> ConsentVerdict {
    calendar_editing::classify(
        expected,
        granted,
        signed_in_as,
        google::CONTACTS_READONLY_SCOPE,
        google::CONTACTS_SCOPE,
    )
}

// --- which account signed in ---

/// Google's OpenID Connect userinfo endpoint (the `userinfo_endpoint` of its discovery document),
/// which answers for the token's own account and nobody else. A GET with the bearer and nothing else.
pub const USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";

/// The short name Google also accepts, and may echo, for [`google::USERINFO_EMAIL_SCOPE`].
const EMAIL_SCOPE_ALIAS: &str = "email";

/// Whether the scopes Google granted let PM ask which account signed in: the address scope, by its
/// full name or its short alias `email`. `openid` is requested but not required here: Google may
/// leave it out of the scope string it echoes, and its granular consent offers no box for it, so a
/// token without it still reaches the endpoint, whose own 401 or 403 reports any refusal.
pub fn grants_identity(granted: &str) -> bool {
    google::scope_set_has(granted, google::USERINFO_EMAIL_SCOPE)
        || google::scope_set_has(granted, EMAIL_SCOPE_ALIAS)
}

fn identity_not_granted() -> Error {
    Error::Other(
        "PM needs to see which Google account you're linking, so nothing was saved. Link again \
         and allow it."
            .into(),
    )
}

/// The address of the account that signed in, from the userinfo endpoint's reply, lowercased. Only
/// an address Google calls verified counts (when it says either way): an unverified one could name
/// an inbox the account doesn't own, and every row, token and setting is keyed by it. A refusal is
/// answered in fixed words, never with the body: a 401 or 403 carries the HTTP status and Google's
/// reason codes, which pass only through [`reason_codes`], and a 429 says Google is busy.
pub fn parse_userinfo_reply(status: u16, body: &str) -> Result<String> {
    match status {
        200 => {}
        401 | 403 => {
            let mut said = vec![format!("HTTP {status}")];
            said.extend(reason_codes(body));
            return Err(Error::Other(format!(
                "Google refused to say which account signed in ({}), so nothing was saved. Try \
                 again in a minute; if it repeats, copy this line into a bug report.",
                said.join(", ")
            )));
        }
        429 => {
            return Err(Error::Other(
                "Google is busy right now. Wait a minute and try again.".into(),
            ))
        }
        other => {
            return Err(Error::Other(format!(
                "Google couldn't say which account signed in (HTTP {other}). Try again in a minute."
            )))
        }
    }
    let parsed: Value = serde_json::from_str(body).map_err(|_| unreadable_reply())?;
    match parsed.get("email_verified") {
        None | Some(Value::Bool(true)) => {}
        Some(Value::String(s)) if s == "true" => {}
        Some(_) => {
            return Err(Error::Other(
                "Google says this account's email address isn't verified, so PM can't tell \
                 which account signed in and nothing was saved. Verify it in your Google \
                 Account, then try again."
                    .into(),
            ))
        }
    }
    // The account's own primary address, the one Calendar keys the same account by (its primary
    // calendar's id), so the two services meet on one key and Calendar's disconnect sees this one.
    parsed
        .get("email")
        .and_then(Value::as_str)
        .map(key_of)
        .filter(|a| a.contains('@') && !a.contains(char::is_whitespace))
        .ok_or_else(unreadable_reply)
}

fn unreadable_reply() -> Error {
    Error::Other("Google's answer about the account couldn't be read, so nothing was saved.".into())
}

/// The machine reason codes in a Google error body, and nothing else from it: `error.status` and the
/// first `error.details[].reason` of Google's API errors, and `error` of an OAuth one (RFC 6750). A
/// code is copied only when it is made of `A-Z`, `0-9` and `_` and at most 40 long, or is one of the
/// three OAuth codes, so no address, name or sentence from the body can reach the error.
fn reason_codes(body: &str) -> Vec<String> {
    const OAUTH: [&str; 3] = ["invalid_request", "invalid_token", "insufficient_scope"];
    let Ok(parsed) = serde_json::from_str::<Value>(body) else {
        return Vec::new();
    };
    let error = parsed.get("error");
    let status = error.and_then(|e| e.get("status")).and_then(Value::as_str);
    let reason = error
        .and_then(|e| e.get("details"))
        .and_then(Value::as_array)
        .and_then(|d| {
            d.iter()
                .find_map(|x| x.get("reason").and_then(Value::as_str))
        });
    let oauth = error
        .and_then(Value::as_str)
        .filter(|code| OAUTH.contains(code));
    let mut codes: Vec<String> = Vec::new();
    for code in [
        status.filter(|c| is_enum_code(c)),
        reason.filter(|c| is_enum_code(c)),
        oauth,
    ]
    .into_iter()
    .flatten()
    {
        if !codes.iter().any(|c| c == code) {
            codes.push(code.to_string());
        }
    }
    codes
}

/// An enum-like Google code: `PERMISSION_DENIED`, `ACCESS_TOKEN_SCOPE_INSUFFICIENT`.
fn is_enum_code(code: &str) -> bool {
    (1..=40).contains(&code.len())
        && code
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

/// Ask Google which account a fresh token belongs to, before the token is saved anywhere. The token
/// is in hand, seconds old, so no refresh. A token without the address scope can't be answered for,
/// so that is said before any call.
pub async fn fetch_signed_in_address(token: &google::Token) -> Result<String> {
    if !grants_identity(token.scope.as_deref().unwrap_or_default()) {
        return Err(identity_not_granted());
    }
    let (status, body) = google::get_raw_with_token(token, USERINFO_URL).await?;
    parse_userinfo_reply(status, &body)
}

// --- the People API switched off ---

/// Where to turn the People API on when Google's own link isn't to hand.
pub const PEOPLE_API_ENABLE_URL: &str =
    "https://console.cloud.google.com/apis/library/people.googleapis.com";
/// The words every disabled-API error carries, which the page matches to show its link.
pub const API_DISABLED_MARKER: &str = "People API isn't turned on";

/// The error for a disabled People API, which a contact read meets (the sync's classifier tells it
/// from a refused grant), naming where to turn it on: Google's own link for the project when its
/// body carries one on a Google console host (it is the user's project number, and no contact data),
/// else [`PEOPLE_API_ENABLE_URL`]. The only thing taken from the body is that link.
pub fn api_disabled_error(body: &str) -> Error {
    let link = crate::google_refusal::enable_link(body)
        .unwrap_or_else(|| PEOPLE_API_ENABLE_URL.to_string());
    Error::Other(format!(
        "Google's {API_DISABLED_MARKER} for your Google Cloud project, so Contacts can't reach \
         Google yet. Turn it on at {link}, wait a minute, then try again."
    ))
}

// --- what Connectors shows ---

/// One linked account as Connectors shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ContactsAccount {
    /// The provider word (`people::PROVIDERS`): with the address, the account's identity.
    pub provider: String,
    pub email: String,
    /// `None` for an account that is only a set of kept links ("Not syncing").
    pub mode: Option<SyncMode>,
    /// There is a Contacts row and a token PM can read.
    pub signed_in: bool,
    /// There is a Contacts row but no token (a restore, or a keychain that lost it): "Reconnect".
    pub needs_reconnect: bool,
    /// Whether PM may send changes now.
    pub sending: SendingStatus,
    /// Rows of `person_sources` for the account: linked, copied, waiting and tombstoned alike.
    pub links: i64,
    /// Rows of `label_sources` for the account.
    pub label_links: i64,
    /// Since when Sync is Paused (an ISO instant); `None` when it is On.
    pub paused_since: Option<String>,
    /// What the account does with its lists.
    pub lists: ListsChoice,
}

/// The store's half of the accounts Contacts shows: those with a row, a mode, or links kept. Read
/// under the DB guard; the keychain's half (what each token holds, [`stored_token_scope_for`]) is read
/// after the guard is released, as Calendar's overview does, because a keychain can wait on an unlock
/// prompt and the guard would hold the whole app behind it. Every map is keyed by provider and
/// address, so two providers' accounts at one address stay two accounts.
pub struct AccountsRead {
    linked: BTreeSet<AcctKey>,
    modes: BTreeMap<AcctKey, SyncMode>,
    choices: BTreeMap<AcctKey, Choice>,
    person_links: BTreeMap<AcctKey, i64>,
    label_links: BTreeMap<AcctKey, i64>,
    paused: BTreeMap<AcctKey, String>,
    lists: BTreeMap<AcctKey, ListsChoice>,
}

/// One provider's settings map, re-keyed by (provider, address).
fn keyed<T>(provider: &str, by_email: BTreeMap<String, T>) -> impl Iterator<Item = (AcctKey, T)> {
    let provider = provider.to_string();
    by_email.into_iter().map(move |(email, v)| {
        (
            AcctKey {
                provider: provider.clone(),
                email,
            },
            v,
        )
    })
}

impl AccountsRead {
    /// Everything the store knows about the accounts; no keychain.
    pub fn read(conn: &Connection) -> Result<Self> {
        let mut read = Self {
            linked: BTreeSet::new(),
            modes: BTreeMap::new(),
            choices: BTreeMap::new(),
            person_links: link_counts(conn, PERSON_LINKS_SQL)?,
            label_links: link_counts(conn, LABEL_LINKS_SQL)?,
            paused: BTreeMap::new(),
            lists: BTreeMap::new(),
        };
        for provider in providers() {
            for email in linked_emails_of(conn, provider)? {
                read.linked.insert(Acct::new(provider, &email).key());
            }
            read.modes
                .extend(keyed(provider, sync_modes_of(conn, provider)?));
            read.choices
                .extend(keyed(provider, writing_choices_of(conn, provider)?));
            let keys = keys_of(provider)?;
            read.paused.extend(keyed(
                provider,
                calendar_editing::read_account_map(conn, keys.paused)?,
            ));
            read.lists.extend(keyed(
                provider,
                calendar_editing::read_account_map(conn, keys.lists)?,
            ));
        }
        Ok(read)
    }

    /// Every account, in provider then address order. `stored_scope` says what the keychain holds
    /// for an account's token ([`stored_token_scope_for`]); passed in so a test builds the answer
    /// without a keychain.
    pub fn all(
        &self,
        stored_scope: impl Fn(Acct) -> Option<Option<String>>,
    ) -> Vec<ContactsAccount> {
        let mut every: BTreeSet<&AcctKey> = self.linked.iter().collect();
        every.extend(self.modes.keys());
        every.extend(self.person_links.keys());
        every.extend(self.label_links.keys());
        every
            .into_iter()
            .map(|key| self.build(key, &stored_scope))
            .collect()
    }

    /// One account, the keychain asked about that account only; `None` when PM knows nothing of it.
    pub fn one(
        &self,
        acct: Acct,
        stored_scope: impl Fn(Acct) -> Option<Option<String>>,
    ) -> Option<ContactsAccount> {
        let key = acct.key();
        let known = self.linked.contains(&key)
            || self.modes.contains_key(&key)
            || self.person_links.contains_key(&key)
            || self.label_links.contains_key(&key);
        known.then(|| self.build(&key, &stored_scope))
    }

    fn build(
        &self,
        key: &AcctKey,
        stored_scope: &impl Fn(Acct) -> Option<Option<String>>,
    ) -> ContactsAccount {
        let token = self
            .linked
            .contains(key)
            .then(|| stored_scope(key.as_acct()));
        let mode = self.modes.get(key).copied();
        let scope = token.clone().flatten().flatten();
        ContactsAccount {
            sending: sending_status_for(
                &key.provider,
                mode,
                self.choices.get(key).copied(),
                scope.as_deref(),
            ),
            signed_in: matches!(token, Some(Some(_))),
            needs_reconnect: matches!(token, Some(None)),
            mode,
            links: self.person_links.get(key).copied().unwrap_or(0),
            label_links: self.label_links.get(key).copied().unwrap_or(0),
            paused_since: self.paused.get(key).cloned(),
            lists: self.lists.get(key).cloned().unwrap_or_default(),
            provider: key.provider.clone(),
            email: key.email.clone(),
        }
    }
}

/// The links per account, from one of the two counting queries below: every account provider's, the
/// vCard files' none.
fn link_counts(conn: &Connection, sql: &str) -> Result<BTreeMap<AcctKey, i64>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt
        .query_map(params![crate::people::PROVIDER_VCARD], |r| {
            Ok((
                AcctKey {
                    provider: r.get(0)?,
                    email: r.get(1)?,
                },
                r.get(2)?,
            ))
        })?
        .collect::<std::result::Result<BTreeMap<AcctKey, i64>, _>>()?;
    Ok(rows)
}

const PERSON_LINKS_SQL: &str = "SELECT provider, account, COUNT(*) FROM person_sources \
     WHERE provider <> ?1 AND account <> '' GROUP BY provider, account";
const LABEL_LINKS_SQL: &str = "SELECT provider, account, COUNT(*) FROM label_sources \
     WHERE provider <> ?1 AND account <> '' GROUP BY provider, account";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::google::{CONTACTS_READONLY_SCOPE as READ, CONTACTS_SCOPE as WRITE};

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        (dir, conn)
    }

    /// The strings that cannot change without orphaning something a user already holds: the keychain
    /// prefix, the connector id prefix, the `clientData` key a created contact carries, and the three
    /// vCard names a file PM exported carries. Pinned together so a rename fails here.
    #[test]
    fn the_one_way_door_strings_are_pinned() {
        assert_eq!(
            secrets::GOOGLE_TOKEN_CONTACTS_PREFIX,
            "google_oauth_token_contacts::"
        );
        assert_eq!(
            token_key("Me@Example.com"),
            "google_oauth_token_contacts::me@example.com"
        );
        assert_eq!(SOURCE_ID_PREFIX, "gcontacts:");
        assert_eq!(source_id(" Me@Example.com "), "gcontacts:me@example.com");
        assert_eq!(PM_UID_CLIENT_DATA_KEY, "pm.uid");
        assert_eq!(
            (crate::people::PROVIDER_GOOGLE, SERVICE),
            ("google", "contacts")
        );
        for key in [SYNC_KEY, WRITING_KEY, WRITE_GRANTED_KEY, COPIED_KEY] {
            assert!(key.starts_with("contacts_"), "{key}");
        }

        // The vCard names, read and written: a file PM wrote years ago must still read back.
        use crate::people::card::{Card, CardDetail};
        let mut card = Card {
            display_name: "Sam Example".into(),
            met_where: "The Lisbon meetup".into(),
            met_on: Some("2026-03-04".into()),
            ..Default::default()
        };
        card.details.push(CardDetail {
            kind: "location".into(),
            value: "Lisbon".into(),
            label: String::new(),
            parts: None,
            from_date: None,
            to_date: None,
            is_current: false,
        });
        let mut text = String::new();
        crate::people::export::write_card(&mut text, &card, None);
        for name in ["X-PM-MET-WHERE:", "X-PM-MET-ON:", "X-PM-LOCATION:"] {
            assert!(
                text.lines().any(|l| l.starts_with(name)),
                "the export writes {name}"
            );
        }
        let back = crate::people::vcard::parse_vcf(text.as_bytes());
        assert_eq!(back.cards.len(), 1);
        assert!(back.cards[0].met_where == card.met_where);
        assert!(back.cards[0].met_on == card.met_on);
        assert!(back.cards[0]
            .details
            .iter()
            .any(|d| d.kind == "location" && d.value == "Lisbon"));
    }

    /// The Contacts row is its own service: `service` has no CHECK, so it lands with no migration,
    /// and it is told apart from Calendar's and Drive's rows for the same address.
    #[test]
    fn a_contacts_row_is_its_own_service() {
        let (_dir, conn) = store();
        upsert_source(&conn, "Me@Example.com").unwrap();
        crate::calendar::upsert_source(
            &conn,
            &crate::calendar::google_account_id("me@example.com"),
            "google",
            Some("me@example.com"),
            "me@example.com",
        )
        .unwrap();
        crate::drive::upsert_account(&conn, "me@example.com", "Me").unwrap();
        assert_eq!(linked_emails(&conn).unwrap(), vec!["me@example.com"]);
        assert!(is_linked(&conn, " ME@example.com").unwrap());
        assert!(!is_linked(&conn, "other@example.com").unwrap());
        // Linking again is the same row.
        upsert_source(&conn, "me@example.com").unwrap();
        assert_eq!(linked_emails(&conn).unwrap().len(), 1);
        // Removing it leaves Calendar's and Drive's.
        remove_source(&conn, "me@example.com").unwrap();
        assert!(linked_emails(&conn).unwrap().is_empty());
        assert_eq!(
            crate::calendar::list_sources(&conn, Some("google"))
                .unwrap()
                .len(),
            1
        );
        assert_eq!(crate::drive::list_accounts(&conn).unwrap().len(), 1);
    }

    #[test]
    fn sending_is_on_only_when_kept_in_sync_chosen_and_granted() {
        use EditingStatus::*;
        let both = format!("{READ} {WRITE}");
        let live = Some(SyncMode::Live);
        type Case<'a> = (
            Option<SyncMode>,
            Option<Choice>,
            Option<&'a str>,
            SendingStatus,
        );
        let cases: [Case; 11] = [
            (live, Some(Choice::On), Some(&both), On),
            // The scope alone never turns sending on.
            (live, None, Some(&both), Off),
            (live, None, None, Off),
            // Chosen, but the token lost the write scope (or is gone): ask Google again.
            (live, Some(Choice::On), Some(READ), NeedsConsent),
            (live, Some(Choice::On), None, NeedsConsent),
            // The user's word, whatever the token holds.
            (live, Some(Choice::Paused), Some(&both), Paused),
            (live, Some(Choice::Paused), None, Paused),
            // Sending belongs to Keep in sync: any other mode reads Off, a stale choice or not.
            (Some(SyncMode::Once), Some(Choice::On), Some(&both), Off),
            (Some(SyncMode::Once), Some(Choice::Paused), Some(&both), Off),
            (None, Some(Choice::On), Some(&both), Off),
            (None, None, None, Off),
        ];
        for (mode, choice, scope, want) in cases {
            assert_eq!(
                sending_status(mode, choice, scope),
                want,
                "{mode:?} {choice:?} {scope:?}"
            );
        }
    }

    #[test]
    fn a_consent_is_classified_before_anything_is_saved() {
        use ConsentVerdict::*;
        let both = format!("{READ} {WRITE} {}", google::USERINFO_EMAIL_SCOPE);
        let read = format!("{READ} {}", google::USERINFO_EMAIL_SCOPE);
        let me = Some("me@example.com");
        let cases: [(Option<&str>, &str, Option<&str>, ConsentVerdict); 9] = [
            (me, both.as_str(), me, Enabled),
            // Google's casing of the address doesn't matter.
            (me, both.as_str(), Some("Me@Example.com"), Enabled),
            (me, read.as_str(), me, WriteDeclined),
            (
                me,
                both.as_str(),
                Some("other@example.com"),
                WrongAccount {
                    signed_in_as: "other@example.com".into(),
                },
            ),
            // Read scope unticked: the account couldn't even be identified.
            (me, WRITE, None, ReadonlyMissing),
            (me, WRITE, me, ReadonlyMissing),
            (me, "", None, ReadonlyMissing),
            // A first link expects nobody: whoever signs in is the account.
            (None, read.as_str(), Some("new@example.com"), WriteDeclined),
            (None, WRITE, Some("new@example.com"), ReadonlyMissing),
        ];
        for (expected, granted, signed_in_as, want) in cases {
            assert_eq!(
                classify_consent(expected, granted, signed_in_as),
                want,
                "{expected:?} {granted:?} {signed_in_as:?}"
            );
        }
    }

    /// The account is asked of Google's OpenID Connect userinfo endpoint, exactly: https, its own
    /// host, no query and nothing from the account in the request at all.
    #[test]
    fn the_account_is_asked_of_the_userinfo_endpoint() {
        let url = reqwest::Url::parse(USERINFO_URL).unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("openidconnect.googleapis.com"));
        assert_eq!(url.path(), "/v1/userinfo");
        assert_eq!(url.query(), None);
        assert_eq!(url.fragment(), None);
    }

    #[test]
    fn the_signed_in_address_is_read_from_the_userinfo_reply() {
        // Verified, and Google's casing and stray spaces don't matter.
        for body in [
            r#"{"sub":"1","email":"me@example.com","email_verified":true}"#,
            r#"{"sub":"1","email":" Me@Example.COM ","email_verified":true}"#,
            // An older shape spells the flag as a string.
            r#"{"sub":"1","email":"me@example.com","email_verified":"true"}"#,
            // A reply that doesn't say either way is taken at its word.
            r#"{"sub":"1","email":"ME@example.com"}"#,
        ] {
            assert_eq!(parse_userinfo_reply(200, body).unwrap(), "me@example.com");
        }
        // An address Google doesn't call verified is never the account's key.
        for body in [
            r#"{"email":"me@example.com","email_verified":false}"#,
            r#"{"email":"me@example.com","email_verified":"false"}"#,
            r#"{"email":"me@example.com","email_verified":null}"#,
        ] {
            let message = parse_userinfo_reply(200, body).unwrap_err().to_string();
            assert!(message.contains("isn't verified"), "{body}: {message}");
            assert!(!message.contains("me@example.com"), "{message}");
        }
        // Nothing usable: no address, not a string, not an address, whitespace inside one, empty, a
        // body that isn't JSON.
        for body in [
            r#"{"sub":"1","email_verified":true}"#,
            r#"{"email":42}"#,
            r#"{"email":"not an address"}"#,
            r#"{"email":"me @example.com"}"#,
            r#"{"email":"me@exa\tmple.com"}"#,
            r#"{"email":""}"#,
            r#"{"email":"   "}"#,
            "{}",
            "<html>",
            "",
        ] {
            let message = parse_userinfo_reply(200, body).unwrap_err().to_string();
            assert!(message.contains("couldn't be read"), "{body}: {message}");
        }
    }

    /// The address scope counts by its full name or its short alias, and `openid` is not required
    /// (Google may leave it out of the echo); scopes are matched whole.
    #[test]
    fn the_identity_scopes_are_found_by_either_name() {
        let email = google::USERINFO_EMAIL_SCOPE;
        for (granted, ok) in [
            (google::contacts_link_scopes(), true),
            (google::contacts_sending_scopes(), true),
            (format!("{READ} {email} openid"), true),
            (format!("openid {READ} email"), true),
            (format!("email  openid\t{READ}"), true),
            // `openid` may be missing from the echo: the endpoint's own refusal says if it matters.
            (format!("{READ} {email}"), true),
            (format!("{READ} email"), true),
            // The address scope missing.
            (format!("{READ} openid"), false),
            // Not whole scopes.
            (format!("{READ} emails openid"), false),
            (format!("{READ} openid.x"), false),
            (format!("{READ} emails"), false),
            (
                format!("{READ} https://www.googleapis.com/auth/userinfo openid"),
                false,
            ),
            (String::new(), false),
        ] {
            assert_eq!(grants_identity(&granted), ok, "{granted}");
        }
    }

    /// A token whose scopes lack the address scope is answered before any call, in words that say
    /// what to allow, not the refusal's.
    #[tokio::test]
    async fn a_token_without_the_identity_scopes_is_not_asked_about() {
        for scope in [None, Some(READ.to_string()), Some(format!("{READ} openid"))] {
            let token = google::Token {
                access_token: crate::secret::Secret::from("not-a-token".to_string()),
                refresh_token: None,
                expiry: 0,
                scope: scope.clone(),
                client_id: None,
                part: false,
            };
            let message = fetch_signed_in_address(&token)
                .await
                .unwrap_err()
                .to_string();
            assert!(
                message.contains("which Google account you're linking"),
                "{scope:?}: {message}"
            );
        }
    }

    /// A refusal is answered in fixed words: the body, which can hold an address, never reaches the
    /// error, whatever it says.
    #[test]
    fn a_refused_address_call_never_echoes_the_reply() {
        for body in [
            r#"{"error":{"code":403,"message":"Nobody at ghost@example.com may read this"}}"#,
            // Reason fields that aren't codes: an address, a sentence, lower case, too long.
            r#"{"error":{"status":"ghost@example.com","details":[{"reason":"Ask ghost@example.com"}]}}"#,
            r#"{"error":{"status":"ghost","details":[{"reason":"GHOST.EXAMPLE"}]}}"#,
            r#"{"error":{"status":"GHOST_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}"#,
            r#"{"error":"ghost","error_description":"ghost@example.com"}"#,
            r#"{"error":"invalid_token ghost"}"#,
        ] {
            for status in [400, 401, 403, 404, 429, 500, 503] {
                let message = parse_userinfo_reply(status, body).unwrap_err().to_string();
                assert!(
                    !message.to_lowercase().contains("ghost"),
                    "{status}: {message}"
                );
                assert!(!message.contains("example"), "{status}: {message}");
                assert!(!message.contains("box ticked"), "{status}: {message}");
            }
        }
        // A 200 that can't be read doesn't echo it either.
        let message = parse_userinfo_reply(200, "ghost@example.com not json")
            .unwrap_err()
            .to_string();
        assert!(!message.contains("ghost"));
    }

    /// A 401 or 403 names the HTTP status and Google's machine reason codes, each once, and only
    /// codes that pass the whitelist: so the line says why without holding anything personal.
    #[test]
    fn a_refused_address_call_names_google_s_reason_codes() {
        let said = |status: u16, body: &str| {
            let message = parse_userinfo_reply(status, body).unwrap_err().to_string();
            assert!(
                message.starts_with("Google refused to say which account signed in ("),
                "{message}"
            );
            assert!(
                message.ends_with("copy this line into a bug report."),
                "{message}"
            );
            let open = message.find('(').unwrap();
            let close = message.find(')').unwrap();
            message[open + 1..close].to_string()
        };
        assert_eq!(
            said(
                403,
                r#"{"error":{"code":403,"message":"Request had insufficient authentication scopes.","status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT","domain":"googleapis.com"}]}}"#
            ),
            "HTTP 403, PERMISSION_DENIED, ACCESS_TOKEN_SCOPE_INSUFFICIENT"
        );
        // The first detail that has a reason; a reason equal to the status is said once.
        assert_eq!(
            said(
                401,
                r#"{"error":{"status":"UNAUTHENTICATED","details":[{"@type":"x"},{"reason":"UNAUTHENTICATED"},{"reason":"LATER"}]}}"#
            ),
            "HTTP 401, UNAUTHENTICATED"
        );
        // An OAuth-shaped refusal (RFC 6750) names its code; its description never.
        assert_eq!(
            said(
                401,
                r#"{"error":"invalid_token","error_description":"Invalid Credentials"}"#
            ),
            "HTTP 401, invalid_token"
        );
        // Codes at the limit pass, one over doesn't; digits pass.
        let forty = "A".repeat(40);
        assert_eq!(
            said(403, &format!(r#"{{"error":{{"status":"{forty}"}}}}"#)),
            format!("HTTP 403, {forty}")
        );
        assert_eq!(
            said(403, &format!(r#"{{"error":{{"status":"{forty}B"}}}}"#)),
            "HTTP 403"
        );
        assert_eq!(
            said(403, r#"{"error":{"status":"ERROR_2"}}"#),
            "HTTP 403, ERROR_2"
        );
        // Nothing to name: the status alone.
        for body in [
            "",
            "<html>",
            "{}",
            r#"{"error":{}}"#,
            r#"{"error":{"status":""}}"#,
        ] {
            assert_eq!(said(403, body), "HTTP 403", "{body}");
        }
    }

    /// Google's documented body for a Cloud project with the API switched off.
    const DISABLED: &str = r#"{"error":{"code":403,"message":"People API has not been used in project 123456789 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/people.googleapis.com/overview?project=123456789 then retry.","status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"SERVICE_DISABLED","domain":"googleapis.com"}]}}"#;

    #[test]
    fn a_disabled_people_api_gets_the_actionable_error() {
        let message = api_disabled_error(DISABLED).to_string();
        assert!(message.contains(API_DISABLED_MARKER), "{message}");
        // Google's own link for the project, and nothing else of its body.
        assert!(
            message.contains(
                "at https://console.developers.google.com/apis/api/people.googleapis.com/overview?project=123456789, wait"
            ),
            "{message}"
        );
        assert!(!message.contains("ErrorInfo") && !message.contains("PERMISSION_DENIED"));

        // No link in the body, a link to anywhere but a Google console, or one that is nothing but a
        // host: the fallback is the library page.
        for body in [
            r#"{"error":{"details":[{"reason":"SERVICE_DISABLED"}]}}"#,
            r#"SERVICE_DISABLED see https://evil.example.com/apis/api/people.googleapis.com"#,
            "SERVICE_DISABLED https://console.cloud.google.com/",
            "SERVICE_DISABLED https://console.developers.google.com/",
        ] {
            let message = api_disabled_error(body).to_string();
            assert!(message.contains(PEOPLE_API_ENABLE_URL), "{body}: {message}");
            assert!(!message.contains("evil"), "{message}");
        }
        assert_eq!(
            PEOPLE_API_ENABLE_URL,
            "https://console.cloud.google.com/apis/library/people.googleapis.com"
        );
        // Asking who signed in never meets it (the userinfo endpoint is no Cloud API to switch on):
        // a 403 there is the refusal, with its codes, not the People API's switch.
        let other = parse_userinfo_reply(403, DISABLED).unwrap_err().to_string();
        assert!(!other.contains(API_DISABLED_MARKER), "{other}");
        assert!(
            other.contains("(HTTP 403, PERMISSION_DENIED, SERVICE_DISABLED)"),
            "{other}"
        );
    }

    #[test]
    fn choices_are_stored_per_account_and_cleared_cleanly() {
        let (_dir, conn) = store();
        assert_eq!(sync_mode(&conn, "a@example.com").unwrap(), None);
        set_sync_mode(&conn, "A@Example.com", Some(SyncMode::Live)).unwrap();
        set_sync_mode(&conn, "b@example.com", Some(SyncMode::Once)).unwrap();
        set_writing_choice(&conn, "a@example.com", Some(Choice::Paused)).unwrap();
        assert_eq!(
            sync_mode(&conn, " a@EXAMPLE.com").unwrap(),
            Some(SyncMode::Live)
        );
        assert_eq!(
            crate::db::get_setting(&conn, SYNC_KEY).unwrap().as_deref(),
            Some(r#"{"a@example.com":"live","b@example.com":"once"}"#)
        );
        assert_eq!(
            crate::db::get_setting(&conn, WRITING_KEY)
                .unwrap()
                .as_deref(),
            Some(r#"{"a@example.com":"paused"}"#)
        );
        set_writing_choice(&conn, "a@example.com", None).unwrap();
        // The last one out removes the key rather than leaving `{}` behind.
        assert_eq!(crate::db::get_setting(&conn, WRITING_KEY).unwrap(), None);

        // An unreadable value reads as no choice for anybody.
        crate::db::set_setting(&conn, SYNC_KEY, r#"{"a@example.com":"sometimes"}"#).unwrap();
        assert_eq!(sync_mode(&conn, "a@example.com").unwrap(), None);
        crate::db::set_setting(&conn, WRITING_KEY, "not json").unwrap();
        assert!(writing_choices_of(&conn, "google").unwrap().is_empty());
    }

    /// Stop syncing and switching to Copy once remove the account's sending entry, and keep the
    /// grant on record: Google's side hasn't changed.
    #[test]
    fn stopping_or_copying_once_removes_the_sending_choice_and_keeps_the_grant() {
        let (_dir, conn) = store();
        for (leave, want_mode) in [(None, None), (Some(SyncMode::Once), Some(SyncMode::Once))] {
            set_sync_mode(&conn, "a@example.com", Some(SyncMode::Live)).unwrap();
            set_writing_choice(&conn, "a@example.com", Some(Choice::On)).unwrap();
            set_writing_choice(&conn, "b@example.com", Some(Choice::On)).unwrap();
            mark_write_granted(&conn, "A@example.com").unwrap();

            settle_after_sign_out(&conn, "a@example.com", leave).unwrap();

            assert_eq!(sync_mode(&conn, "a@example.com").unwrap(), want_mode);
            assert_eq!(writing_choice(&conn, "a@example.com").unwrap(), None);
            // Another account is untouched.
            assert_eq!(
                writing_choice(&conn, "b@example.com").unwrap(),
                Some(Choice::On)
            );
            assert!(write_granted(&conn, "a@example.com").unwrap());
            assert_eq!(
                sending_status(
                    want_mode,
                    writing_choice(&conn, "a@example.com").unwrap(),
                    Some(WRITE)
                ),
                SendingStatus::Off
            );
        }
        forget_write_grant(&conn, " A@example.com ").unwrap();
        assert!(!write_granted(&conn, "a@example.com").unwrap());
        // Clear credentials takes every key.
        set_sync_mode(&conn, "a@example.com", Some(SyncMode::Live)).unwrap();
        mark_write_granted(&conn, "a@example.com").unwrap();
        set_full_sync(
            &conn,
            "a@example.com",
            Some(FullSync {
                at: "2026-11-28T10:00:00Z".into(),
                skipped: 2,
                given_up: GivenUp::default(),
            }),
        )
        .unwrap();
        clear_all(&conn).unwrap();
        for key in [SYNC_KEY, WRITING_KEY, WRITE_GRANTED_KEY, COPIED_KEY] {
            assert_eq!(crate::db::get_setting(&conn, key).unwrap(), None, "{key}");
        }
    }

    /// When the last full sync finished and what it left out is kept per account, so a Copy once
    /// account (whose row goes with its sign-in) still reads "Copied on", and clearing one leaves the rest.
    #[test]
    fn the_last_full_sync_is_kept_per_account() {
        let (_dir, conn) = store();
        assert!(full_syncs_of(&conn, "google").unwrap().is_empty());
        let at = |s: &str, skipped| FullSync {
            at: s.into(),
            skipped,
            given_up: GivenUp::default(),
        };
        set_full_sync(
            &conn,
            " A@example.com ",
            Some(at("2026-11-28T10:00:00Z", 3)),
        )
        .unwrap();
        set_full_sync(&conn, "b@example.com", Some(at("2026-11-27T09:00:00Z", 0))).unwrap();
        let all = full_syncs_of(&conn, "google").unwrap();
        assert_eq!(
            all.get("a@example.com"),
            Some(&at("2026-11-28T10:00:00Z", 3))
        );
        assert_eq!(
            all.get("b@example.com"),
            Some(&at("2026-11-27T09:00:00Z", 0))
        );
        set_full_sync(&conn, "a@example.com", None).unwrap();
        let all = full_syncs_of(&conn, "google").unwrap();
        assert_eq!(all.len(), 1);
        assert!(all.contains_key("b@example.com"));
    }

    /// Calendar's own choices and Contacts' are different keys: touching one never touches the other.
    #[test]
    fn contacts_settings_and_calendar_editing_do_not_share_keys() {
        let (_dir, conn) = store();
        calendar_editing::set_choice(&conn, "a@example.com", Some(Choice::On)).unwrap();
        calendar_editing::mark_write_granted(&conn, "a@example.com").unwrap();
        set_writing_choice(&conn, "a@example.com", Some(Choice::Paused)).unwrap();
        mark_write_granted(&conn, "a@example.com").unwrap();
        clear_all(&conn).unwrap();
        assert_eq!(
            calendar_editing::choice(&conn, "a@example.com").unwrap(),
            Some(Choice::On)
        );
        assert!(calendar_editing::write_granted(&conn, "a@example.com").unwrap());
        calendar_editing::clear_all(&conn).unwrap();
        set_writing_choice(&conn, "a@example.com", Some(Choice::On)).unwrap();
        assert_eq!(
            writing_choice(&conn, "a@example.com").unwrap(),
            Some(Choice::On)
        );
    }

    #[test]
    fn the_accounts_shown_are_the_rows_the_modes_and_the_kept_links() {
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
        // live: signed in and sending; once: copied, no row; stopped: links only; restored: a row
        // with no token.
        upsert_source(&conn, "live@example.com").unwrap();
        upsert_source(&conn, "restored@example.com").unwrap();
        set_sync_mode(&conn, "live@example.com", Some(SyncMode::Live)).unwrap();
        set_writing_choice(&conn, "live@example.com", Some(Choice::On)).unwrap();
        set_sync_mode(&conn, "once@example.com", Some(SyncMode::Once)).unwrap();
        set_sync_mode(&conn, "restored@example.com", Some(SyncMode::Live)).unwrap();
        set_writing_choice(&conn, "restored@example.com", Some(Choice::On)).unwrap();
        for (i, acct) in [
            "live@example.com",
            "stopped@example.com",
            "stopped@example.com",
        ]
        .iter()
        .enumerate()
        {
            conn.execute(
                "INSERT INTO person_sources(person_id, provider, account, external_id) \
                 VALUES (?1, 'google', ?2, ?3)",
                params![person, acct, format!("people/c{i}")],
            )
            .unwrap();
        }
        // A vCard link and an account-less one are not a Google account.
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id) \
             VALUES (?1, 'vcard', '', 'file-1')",
            params![person],
        )
        .unwrap();
        let held = format!("{READ} {WRITE}");
        let scope_of = |a: Acct| match a.email {
            "live@example.com" => Some(Some(held.clone())),
            _ => None,
        };
        let read = AccountsRead::read(&conn).unwrap();
        let shown = read.all(scope_of);
        // One account is the same answer as its row in the list, and an unknown one is none.
        assert_eq!(
            read.one(Acct::google(" LIVE@example.com"), scope_of)
                .as_ref(),
            shown.iter().find(|a| a.email == "live@example.com")
        );
        assert!(read
            .one(Acct::google("nobody@example.com"), scope_of)
            .is_none());
        let by = |email: &str| shown.iter().find(|a| a.email == email).unwrap().clone();
        assert_eq!(
            shown.iter().map(|a| a.email.as_str()).collect::<Vec<_>>(),
            vec![
                "live@example.com",
                "once@example.com",
                "restored@example.com",
                "stopped@example.com"
            ]
        );
        let live = by("live@example.com");
        assert_eq!(
            (
                live.mode,
                live.signed_in,
                live.needs_reconnect,
                live.sending,
                live.links
            ),
            (Some(SyncMode::Live), true, false, SendingStatus::On, 1)
        );
        let once = by("once@example.com");
        assert_eq!(
            (
                once.mode,
                once.signed_in,
                once.needs_reconnect,
                once.sending
            ),
            (Some(SyncMode::Once), false, false, SendingStatus::Off)
        );
        // A restore brings the row and the choices but not the sign-in: Reconnect, and sending
        // asks for Google's permission again.
        let restored = by("restored@example.com");
        assert_eq!(
            (
                restored.signed_in,
                restored.needs_reconnect,
                restored.sending
            ),
            (false, true, SendingStatus::NeedsConsent)
        );
        let stopped = by("stopped@example.com");
        assert_eq!(
            (
                stopped.mode,
                stopped.signed_in,
                stopped.needs_reconnect,
                stopped.links
            ),
            (None, false, false, 2)
        );
        // The wire words the page reads.
        let json = serde_json::to_value(&live).unwrap();
        assert_eq!(json["mode"], "live");
        assert_eq!(json["sending"], "on");
        assert_eq!(serde_json::to_value(&stopped).unwrap()["mode"], Value::Null);
    }

    /// Two providers can hold one address. Every per-account setting sits under the provider's own
    /// key, so the second provider's choices never read, overwrite or clear Google's, and Google's
    /// stored keys and values are exactly what they were before a second provider existed.
    #[test]
    fn two_providers_at_one_address_never_share_a_setting() {
        let (_dir, conn) = store();
        let g = Acct::google("me@example.com");
        let other = Acct::new(SECOND_PROVIDER, " Me@Example.com ");
        set_sync_mode_for(&conn, g, Some(SyncMode::Once)).unwrap();
        set_sync_mode_for(&conn, other, Some(SyncMode::Live)).unwrap();
        set_writing_choice_for(&conn, other, Some(Choice::On)).unwrap();
        mark_write_granted_for(&conn, other).unwrap();
        set_full_sync_for(
            &conn,
            other,
            Some(FullSync {
                at: "2026-12-01T10:00:00Z".into(),
                skipped: 2,
                given_up: GivenUp::default(),
            }),
        )
        .unwrap();
        // Google's own keys hold Google's entry alone, in the shape they always had.
        assert_eq!(
            crate::db::get_setting(&conn, SYNC_KEY).unwrap().as_deref(),
            Some(r#"{"me@example.com":"once"}"#)
        );
        assert_eq!(crate::db::get_setting(&conn, WRITING_KEY).unwrap(), None);
        assert_eq!(
            crate::db::get_setting(&conn, WRITE_GRANTED_KEY).unwrap(),
            None
        );
        assert_eq!(crate::db::get_setting(&conn, COPIED_KEY).unwrap(), None);
        assert!(!write_granted(&conn, "me@example.com").unwrap());
        assert!(write_granted_for(&conn, other).unwrap());
        assert_eq!(
            sync_mode(&conn, "me@example.com").unwrap(),
            Some(SyncMode::Once)
        );
        assert_eq!(sync_mode_for(&conn, other).unwrap(), Some(SyncMode::Live));
        assert_eq!(writing_choice(&conn, "me@example.com").unwrap(), None);
        assert_eq!(writing_choice_for(&conn, other).unwrap(), Some(Choice::On));
        // Clearing the second provider's account leaves Google's.
        settle_after_sign_out(&conn, "me@example.com", None).unwrap();
        assert_eq!(sync_mode_for(&conn, other).unwrap(), Some(SyncMode::Live));
        forget_write_grant_for(&conn, other).unwrap();
        assert!(!write_granted_for(&conn, other).unwrap());
        // A provider PM has no keys for is refused, never read as Google.
        let unknown = Acct::new("nobody", "me@example.com");
        assert!(sync_mode_for(&conn, unknown).is_err());
        assert!(set_sync_mode_for(&conn, unknown, Some(SyncMode::Live)).is_err());
    }

    /// The connector row of an account belongs to its provider: the same address has two ids, and an
    /// unknown provider's id is one no row has.
    #[test]
    fn a_connector_row_id_carries_its_provider() {
        let g = source_id_for(Acct::google("Me@Example.com"));
        let other = source_id_for(Acct::new(SECOND_PROVIDER, "Me@Example.com"));
        assert_eq!(g, "gcontacts:me@example.com");
        assert_eq!(other, "secondcontacts:me@example.com");
        let unknown = source_id_for(Acct::new("nobody", "me@example.com"));
        assert_ne!(unknown, g);
        assert!(!unknown.starts_with("gcontacts:"));
        assert_eq!(
            providers().collect::<Vec<_>>(),
            ["google", "icloud", "microsoft", SECOND_PROVIDER]
        );
        // Apple's id and keys are its own, and never Google's.
        let apple = source_id_for(Acct::new("icloud", "Me@Example.com"));
        assert_eq!(apple, "icloudcontacts:me@example.com");
        assert_ne!(apple, g);
        assert_eq!(
            keys_of("icloud")
                .map(|k| (k.sync, k.writing, k.write_granted, k.copied))
                .ok(),
            Some((
                "icloud_contacts_sync",
                "icloud_contacts_writing",
                "icloud_contacts_write_granted",
                "icloud_contacts_copied"
            ))
        );
        // Nor are Microsoft's.
        let outlook = source_id_for(Acct::new("microsoft", "Me@Example.com"));
        assert_eq!(outlook, "mscontacts:me@example.com");
        assert_eq!(
            keys_of("microsoft")
                .map(|k| [
                    k.sync,
                    k.writing,
                    k.write_granted,
                    k.copied,
                    k.paused,
                    k.lists
                ])
                .ok(),
            Some([
                "microsoft_contacts_sync",
                "microsoft_contacts_writing",
                "microsoft_contacts_write_granted",
                "microsoft_contacts_copied",
                "microsoft_contacts_sync_paused",
                "microsoft_contacts_lists",
            ])
        );
    }

    /// PM only reads Outlook: nothing a store holds turns sending on, for its contacts or its categories.
    #[test]
    fn an_outlook_account_never_sends() {
        let (_dir, conn) = store();
        let outlook = Acct::new("microsoft", "me@example.com");
        upsert_source_for(&conn, outlook).unwrap();
        set_sync_mode_for(&conn, outlook, Some(SyncMode::Live)).unwrap();
        set_writing_choice_for(&conn, outlook, Some(Choice::On)).unwrap();
        for scope in [None, Some("Contacts.Read"), Some("Contacts.ReadWrite")] {
            let status = sending_status_for(
                "microsoft",
                Some(SyncMode::Live),
                writing_choice_for(&conn, outlook).unwrap(),
                scope,
            );
            assert_eq!(status, SendingStatus::Off);
        }
        // Its categories are read, and never sent.
        assert!(reads_lists_for(&conn, outlook).unwrap());
        assert!(!sends_lists_for(&conn, outlook).unwrap());
        assert!(can_send("google") && can_send("icloud"));
    }

    /// What Connectors shows keeps a provider's accounts apart: two accounts at one address are two
    /// rows, each with its own mode, sending and link counts.
    #[test]
    fn the_accounts_list_keeps_two_providers_at_one_address_apart() {
        let (_dir, conn) = store();
        upsert_source(&conn, "me@example.com").unwrap();
        set_sync_mode(&conn, "me@example.com", Some(SyncMode::Live)).unwrap();
        // The second provider has no row but kept links and a mode of its own.
        set_sync_mode_for(
            &conn,
            Acct::new(SECOND_PROVIDER, "me@example.com"),
            Some(SyncMode::Once),
        )
        .unwrap();
        conn.execute("INSERT INTO people(uid, display_name, sort_key) VALUES ('u1', 'Ann Example', 'ann example')", [])
            .unwrap();
        let person = conn.last_insert_rowid();
        for (provider, n) in [("google", 1), (SECOND_PROVIDER, 3)] {
            for i in 0..n {
                conn.execute(
                    "INSERT INTO person_sources(person_id, provider, account, external_id) \
                     VALUES (?1, ?2, 'me@example.com', ?3)",
                    params![person, provider, format!("{provider}/{i}")],
                )
                .unwrap();
            }
        }
        let read = AccountsRead::read(&conn).unwrap();
        let shown = read.all(|_| None);
        let of = |provider: &str| {
            shown
                .iter()
                .find(|a| a.provider == provider && a.email == "me@example.com")
                .unwrap()
        };
        assert_eq!(shown.len(), 2);
        assert_eq!(
            (of("google").mode, of("google").links),
            (Some(SyncMode::Live), 1)
        );
        assert_eq!(
            (of(SECOND_PROVIDER).mode, of(SECOND_PROVIDER).links),
            (Some(SyncMode::Once), 3)
        );
        // Only Google's has a row, so only it asked the keychain.
        assert!(of("google").needs_reconnect);
        assert!(!of(SECOND_PROVIDER).needs_reconnect);
        assert_eq!(
            read.one(Acct::new(SECOND_PROVIDER, "ME@example.com"), |_| None)
                .map(|a| a.links),
            Some(3)
        );
        assert!(read
            .one(Acct::new("nobody", "me@example.com"), |_| None)
            .is_none());
        assert_eq!(
            serde_json::to_value(of("google")).unwrap()["provider"],
            "google"
        );
    }
}
