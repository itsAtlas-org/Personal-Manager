// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Google OAuth — PM's first connector (spec §8.6). BYO credentials: the user
//! supplies a Google Cloud "Desktop app" OAuth client (id + secret), so no Google
//! secret ships in the repo (rule #1). The flow is the recommended desktop pattern:
//! a **loopback redirect with PKCE** — PM opens the system browser to Google's
//! consent screen with `redirect_uri=http://127.0.0.1:<ephemeral-port>`, runs a
//! one-shot local HTTP server to catch the redirect, and exchanges the code for
//! tokens. Scopes are read-only except three opt-ins: `drive.file` for encrypted backups,
//! `calendar.events` for calendar editing and `contacts` for sending People's changes to Google
//! Contacts, which the user turns on per account, or all together when they link everything at once
//! ([`everything_scopes`]). Access tokens are
//! refreshed transparently; the token blob lives only in the keychain, never on disk.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::error::{Error, Result};
use crate::google_live::Part;
use crate::google_refusal::GoogleRefusal;
use crate::oauth_loopback;
use crate::one_sign_in::{self, Pass, Service};
use crate::secret::Secret;
use crate::secrets;
use crate::shared_http::{new_client, Shared};

const AUTH_ENDPOINT: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT: &str = "https://oauth2.googleapis.com/token";
/// Read-only calendar scope: every calendar connect asks for it, and the mirror syncs through it.
pub const CALENDAR_SCOPE: &str = "https://www.googleapis.com/auth/calendar.readonly";
/// Calendar write scope: create, change and delete events on the calendars the account can edit.
/// Asked for by the per-account "Turn on editing" consent and by [`everything_scopes`], always together with
/// [`CALENDAR_SCOPE`] (see [`calendar_editing_scopes`]); it can't list calendars by itself. Holding it
/// is not enough to edit: `crate::calendar_editing` also requires the user's own switch.
pub const CALENDAR_EVENTS_SCOPE: &str = "https://www.googleapis.com/auth/calendar.events";
/// Read-only Drive scope — PM reads file metadata + content, never writes. The full-read
/// `drive.readonly` (not `drive.metadata.readonly`) because index-only ingestion needs each
/// file's body to embed it.
pub const DRIVE_SCOPE: &str = "https://www.googleapis.com/auth/drive.readonly";
/// Read-only Sheets scope — requested ALONGSIDE `drive.readonly` when connecting a Drive account, so
/// PM can read a Google Sheet's tab names + header row via the Sheets API for the metadata-only Sheets
/// index (never the full grid). Because a refresh token cannot broaden its grant, adding this scope
/// means every EXISTING Drive account must re-consent to gain it; PM detects who needs it — offline,
/// no network — with [`token_has_scope`] and surfaces a per-account "Reconnect for Sheets" prompt.
/// A Drive consent's `include_granted_scopes=true` ([`merges_granted_scopes`]) unions it onto the
/// account's existing Drive grant.
pub const SHEETS_SCOPE: &str = "https://www.googleapis.com/auth/spreadsheets.readonly";
/// Reading and changing the files in Drive, for the document editor (`crate::connected_edit`): Google has
/// no narrower scope that reaches a file PM didn't make, and the Docs API takes this one too. Asked for
/// on the first Edit of a file in an account ([`drive_editing_scopes`]) or when the person links everything
/// at once ([`everything_scopes`]), never by a connect of Drive alone. Holding
/// it is not enough to change anything: the person's own yes has to be there as well.
pub const DRIVE_EDIT_SCOPE: &str = "https://www.googleapis.com/auth/drive";
/// The Drive **write** scope, least-privilege, granted just for encrypted backup (PM's other Google
/// write scopes are [`DRIVE_EDIT_SCOPE`], [`CALENDAR_EVENTS_SCOPE`] and [`CONTACTS_SCOPE`]). `drive.file` can create and manage only
/// files/folders the app itself created (PM's "Personal Manager Backups" folder and its `.pmbackup`
/// archives); it can never touch the user's other Drive content. Requested via a dedicated
/// re-consent (the connector scopes are read-only), which UNIONS it with any existing
/// `drive.readonly` grant on the account because a Drive consent sets `include_granted_scopes=true`
/// ([`merges_granted_scopes`]).
pub const DRIVE_FILE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
/// Read-only Contacts scope: every Contacts link asks for it, and People copies from Google through
/// it (the People API's `connections.list` and `contactGroups.list`). It can't change anything.
pub const CONTACTS_READONLY_SCOPE: &str = "https://www.googleapis.com/auth/contacts.readonly";
/// The Contacts **write** scope, whose wording on Google's screen is "see, edit, download, and
/// permanently delete your contacts". Asked for only by the per-account "Send my PM changes to
/// Google" consent, always together with [`CONTACTS_READONLY_SCOPE`] (see [`contacts_sending_scopes`]).
/// Holding it is not enough to send: `crate::contacts_accounts` also requires the user's own switch.
pub const CONTACTS_SCOPE: &str = "https://www.googleapis.com/auth/contacts";
/// The signed-in address, a non-sensitive scope. A contacts-only token has no calendar or Drive
/// listing to learn its account from, so every Contacts consent asks for it, with [`OPENID_SCOPE`],
/// and PM reads the address from Google's OpenID Connect userinfo endpoint
/// (`crate::contacts_accounts`), then compares it with the account the user meant before anything is
/// saved. A token's `scope` may name it this way or by its short alias, `email`; both count.
pub const USERINFO_EMAIL_SCOPE: &str = "https://www.googleapis.com/auth/userinfo.email";
/// OpenID Connect's own scope. With [`USERINFO_EMAIL_SCOPE`] it is the pair Google documents for its
/// userinfo endpoint; both are sign-in scopes, not data permissions, so asking for `openid` adds no
/// new kind of access. The People API's `people/me` is not used for this: Google is widely reported
/// to refuse it to a token without the `profile` scope, which PM has no reason to ask for.
pub const OPENID_SCOPE: &str = "openid";
/// Reading mail, for the Mail tab: every mail's words and headers, and nothing that changes, sends or
/// deletes one. The narrowest scope Gmail has that holds a mail's text.
pub const GMAIL_READ_SCOPE: &str = "https://www.googleapis.com/auth/gmail.messages.readonly";
/// What a Google account's mail row is called among its services (`connector_sources.service`).
pub const MAIL_SERVICE: &str = "mail";
/// The names of the labels: [`GMAIL_READ_SCOPE`] gives only their ids.
pub const GMAIL_LABELS_SCOPE: &str = "https://www.googleapis.com/auth/gmail.labels.readonly";
/// Changing which labels a mail wears, for filing it: add one, take the inbox's off. It deletes nothing and
/// sends nothing, and doesn't read either. Asked for only when the person turns filing, or everything, on.
pub const GMAIL_MODIFY_SCOPE: &str = "https://www.googleapis.com/auth/gmail.messages.modify";
/// Making a new label. Changing or deleting one takes another permission, which PM doesn't ask for.
pub const GMAIL_NEW_LABEL_SCOPE: &str = "https://www.googleapis.com/auth/gmail.labels.create";
/// Sending a mail the person wrote. It reads nothing and changes nothing. Asked for only when the person
/// turns sending, or everything, on.
pub const GMAIL_SEND_SCOPE: &str = "https://www.googleapis.com/auth/gmail.send";
/// Rules that run in Gmail: "Read, create, and delete your filters", and none of Gmail's other settings.
pub const GMAIL_FILTERS_SCOPE: &str = "https://www.googleapis.com/auth/gmail.settings.filters";
/// Reading Google Health: steps, distance, energy and workouts.
pub const HEALTH_ACTIVITY_SCOPE: &str =
    "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly";
/// Reading Google Health: sleep.
pub const HEALTH_SLEEP_SCOPE: &str = "https://www.googleapis.com/auth/googlehealth.sleep.readonly";
/// Reading Google Health: weight, heart rate and the other body figures.
pub const HEALTH_BODY_SCOPE: &str =
    "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly";
/// What an account's Google Health row is called among its services (`connector_sources.service`).
pub const HEALTH_SERVICE: &str = "health";
/// The keychain key for the Calendar service's token — passed into the per-service token
/// helpers below (the connector-generic flow takes a key so Drive accounts get their own).
pub const CALENDAR_TOKEN_KEY: &str = secrets::GOOGLE_TOKEN_CALENDAR;

/// Reading mail through Google's MCP server for Gmail, which takes no narrower scope. It reads every mail
/// and the mail settings, and changes and sends nothing.
pub const GMAIL_LIVE_SCOPE: &str = "https://www.googleapis.com/auth/gmail.readonly";
/// Reading events and the list of calendars, which is what Google's MCP server for Calendar names.
pub const CALENDAR_EVENTS_READ_SCOPE: &str =
    "https://www.googleapis.com/auth/calendar.events.readonly";
pub const CALENDAR_LIST_READ_SCOPE: &str =
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly";

/// What searching `parts` of an account live asks for, and the address of the account.
pub fn live_scopes(parts: &[Part]) -> String {
    let each = Part::ALL.into_iter().filter(|p| parts.contains(p));
    each.flat_map(|p| p.scopes().iter().copied())
        .chain([USERINFO_EMAIL_SCOPE, OPENID_SCOPE])
        .collect::<Vec<_>>()
        .join(" ")
}

/// The scope set of the "Turn on editing" consent: read and write, stated in full. Calendar consents
/// never ask Google to fold in earlier grants ([`merges_granted_scopes`]), so the read scope the mirror
/// syncs through has to be asked for again by name.
pub fn calendar_editing_scopes() -> String {
    format!("{CALENDAR_SCOPE} {CALENDAR_EVENTS_SCOPE}")
}

/// What making, naming and colouring calendars and sharing them takes, each Google's narrowest for it: the
/// calendars themselves, the person's own list of them (a colour is the list's), and who sees which.
pub const CALENDAR_MANAGING_SCOPES: [&str; 3] = [
    "https://www.googleapis.com/auth/calendar.calendars",
    "https://www.googleapis.com/auth/calendar.calendarlist",
    "https://www.googleapis.com/auth/calendar.acls",
];

/// The scope set of the consent for an account's calendars themselves (#1724): what editing asks, and
/// [`CALENDAR_MANAGING_SCOPES`]. Asked when the person first uses it, and in "Link everything at once".
pub fn calendar_managing_scopes() -> String {
    format!(
        "{} {}",
        calendar_editing_scopes(),
        CALENDAR_MANAGING_SCOPES.join(" ")
    )
}

/// Whether a sign-in may do all of it. Google's page has a box for each.
pub fn manages_calendars(granted: &str) -> bool {
    scope_set_has(granted, CALENDAR_EVENTS_SCOPE)
        && CALENDAR_MANAGING_SCOPES
            .iter()
            .all(|s| scope_set_has(granted, s))
}

/// The scope set of the first Edit in a Drive account: what a connect asks, and to change files.
pub fn drive_editing_scopes() -> String {
    format!("{DRIVE_SCOPE} {SHEETS_SCOPE} {DRIVE_EDIT_SCOPE}")
}

/// The scope set of a Contacts link: read-only, plus the address and `openid` scopes that say which
/// account signed in. Contacts consents never ask Google to fold in earlier grants
/// ([`merges_granted_scopes`]), so each states everything it needs.
pub fn contacts_link_scopes() -> String {
    format!("{CONTACTS_READONLY_SCOPE} {USERINFO_EMAIL_SCOPE} {OPENID_SCOPE}")
}

/// The scope set of the "Send my PM changes to Google" consent: read and write, stated in full.
pub fn contacts_sending_scopes() -> String {
    format!("{CONTACTS_READONLY_SCOPE} {CONTACTS_SCOPE} {USERINFO_EMAIL_SCOPE} {OPENID_SCOPE}")
}

/// The scope set of the Mail tab's sign-in: read-only, plus the address and `openid` scopes that say
/// which account signed in. Mail consents never ask Google to fold in earlier grants
/// ([`merges_granted_scopes`]), so this token opens the mail and nothing else.
pub fn mail_scopes() -> String {
    format!("{GMAIL_READ_SCOPE} {GMAIL_LABELS_SCOPE} {USERINFO_EMAIL_SCOPE} {OPENID_SCOPE}")
}

/// The scope set once the person lets PM do more: what [`mail_scopes`] asks, and to put labels on mail and
/// make new ones (`files`), to send (`sends`), or to make rules in Gmail (`rules`), stated in full as every
/// mail consent is.
pub fn mail_scopes_for(files: bool, sends: bool, rules: bool) -> String {
    let mut scopes = mail_scopes();
    if files {
        scopes.push_str(&format!(" {GMAIL_MODIFY_SCOPE} {GMAIL_NEW_LABEL_SCOPE}"));
    }
    if sends {
        scopes.push_str(&format!(" {GMAIL_SEND_SCOPE}"));
    }
    if rules {
        scopes.push_str(&format!(" {GMAIL_FILTERS_SCOPE}"));
    }
    scopes
}

/// The scope set of a Google Health link: read-only, plus the address and `openid` scopes that say which
/// account signed in. It is no part of "Link everything at once": the person is asked for it alone, after PM
/// has said what it reads. Routes, heart traces and cycles have scopes of their own, which PM never asks for.
pub fn health_scopes() -> String {
    format!(
        "{HEALTH_ACTIVITY_SCOPE} {HEALTH_SLEEP_SCOPE} {HEALTH_BODY_SCOPE} {USERINFO_EMAIL_SCOPE} \
         {OPENID_SCOPE}"
    )
}

/// Everything PM can do with one service of an account: what linking it asks for, and what turning on
/// changes there does. The drive one names the backups' permission too, or an account that keeps PM's
/// backups would lose it to a sign-in without it.
fn everything_of(service: Service) -> String {
    match service {
        Service::Calendar => calendar_managing_scopes(),
        Service::Contacts => contacts_sending_scopes(),
        Service::Files => format!("{} {DRIVE_FILE_SCOPE}", drive_editing_scopes()),
        Service::Mail => mail_scopes_for(true, true, true),
    }
}

/// The scope set that links `services` with one page ("Link everything at once"), and says whose account
/// it is.
pub fn everything_scopes(services: &[Service]) -> String {
    let who = format!("{USERINFO_EMAIL_SCOPE} {OPENID_SCOPE}");
    one_sign_in::together(services.iter().map(|s| everything_of(*s)).chain([who]))
}

/// Whether a sign-in may read what linking `service` needs. Google's page has a box for each permission.
pub fn reads(granted: &str, service: Service) -> bool {
    let needs: &[&str] = match service {
        Service::Calendar => &[CALENDAR_SCOPE],
        Service::Contacts => &[CONTACTS_READONLY_SCOPE],
        Service::Files => &[DRIVE_SCOPE],
        Service::Mail => &[GMAIL_READ_SCOPE, GMAIL_LABELS_SCOPE],
    };
    needs.iter().all(|s| scope_set_has(granted, s))
}

/// Whether a sign-in may change what is in `service`.
pub fn changes(granted: &str, service: Service) -> bool {
    let needs: &[&str] = match service {
        Service::Calendar => &[CALENDAR_EVENTS_SCOPE],
        Service::Contacts => &[CONTACTS_SCOPE],
        Service::Files => &[DRIVE_EDIT_SCOPE],
        Service::Mail => &[
            GMAIL_MODIFY_SCOPE,
            GMAIL_NEW_LABEL_SCOPE,
            GMAIL_SEND_SCOPE,
            GMAIL_FILTERS_SCOPE,
        ],
    };
    needs.iter().all(|s| scope_set_has(granted, s))
}

/// The part of `whole` that `service` keeps (`crate::one_sign_in`): it names that service's permissions
/// alone, and is renewed before it is first used, so the pass that opens everything is never saved.
pub fn part_for(whole: &Token, service: Service) -> Token {
    let granted = whole.scope.as_deref().unwrap_or_default();
    let own = everything_of(service);
    let mut own: Vec<&str> = own.split_ascii_whitespace().collect();
    own.retain(|s| scope_set_has(granted, s));
    Token {
        scope: Some(own.join(" ")),
        expiry: 0,
        part: true,
        ..whole.clone()
    }
}

/// Whether the space-separated scope set `scopes` (a token's granted `scope`, or a consent request)
/// contains `wanted`, compared whole so `calendar` never matches `calendar.readonly`.
pub fn scope_set_has(scopes: &str, wanted: &str) -> bool {
    scopes.split_ascii_whitespace().any(|s| s == wanted)
}

/// The scopes whose consents ask Google to fold the account's earlier grants into the new token
/// (`include_granted_scopes=true`): Drive, Sheets, `drive.file` and Drive's editing. A backup's
/// `drive.file` and the editor's scope must land on the same token as the Drive connector's read scopes,
/// because all of them use one keychain key. So a Drive connect can come back holding the editing scope
/// from before, which is why the editor asks for the person's own yes too (`connected_edit::allowed`).
/// Anything not named here states its whole scope set instead.
const MERGING_SCOPES: [&str; 4] = [
    DRIVE_SCOPE,
    SHEETS_SCOPE,
    DRIVE_FILE_SCOPE,
    DRIVE_EDIT_SCOPE,
];

/// Whether a consent for `scope` asks Google to fold the account's earlier grants into the new token
/// (`include_granted_scopes=true`): only when every scope it asks for is on [`MERGING_SCOPES`]. Google
/// calls incremental authorisation unsupported for installed apps, so what a merge carries is
/// undefined. Calendar and Contacts tokens are what PM would edit with, so a read-only reconnect must
/// not come back holding a write scope nobody asked for this time; they state their whole scope set
/// ([`calendar_editing_scopes`], [`contacts_sending_scopes`]). An allow-list, so a scope added later
/// doesn't silently start asking Google to merge, and a set that mixes in one scope off the list
/// stops merging whole.
fn merges_granted_scopes(scope: &str) -> bool {
    let mut asked = scope.split_ascii_whitespace().peekable();
    asked.peek().is_some() && asked.all(|s| MERGING_SCOPES.contains(&s))
}

/// The stored OAuth token blob (one keychain entry, JSON). `expiry` is Unix seconds.
/// The bearer/refresh values are [`Secret`], so the derived `Debug` here can never
/// print them — and serde stays transparent, so the JSON blob round-trips unchanged.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Token {
    pub access_token: Secret,
    #[serde(default)]
    pub refresh_token: Option<Secret>,
    pub expiry: i64,
    #[serde(default)]
    pub scope: Option<String>,
    /// The OAuth client that minted this grant. A refresh token only works with the client that
    /// issued it, and one account can hold grants from both the shared client and its own
    /// (Advanced-Protection) client, so a refresh picks the client by this id rather than by which
    /// clients happen to be saved. Absent on tokens saved before 3.139.9; those resolve as before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    /// One service's part of a sign-in that opens several ([`part_for`]): its refresh token is worth more
    /// than its `scope` says.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub part: bool,
}

/// True once the user has pasted a client id + secret.
pub fn has_client() -> Result<bool> {
    Ok(
        secrets::get_google_client_id()?.is_some()
            && secrets::get_google_client_secret()?.is_some(),
    )
}

fn client_creds() -> Result<(String, Secret)> {
    let id = secrets::get_google_client_id()?.ok_or_else(|| {
        Error::Other("Add your Google client ID and secret in Settings first.".into())
    })?;
    let secret = secrets::get_google_client_secret()?.ok_or_else(|| {
        Error::Other("Add your Google client ID and secret in Settings first.".into())
    })?;
    Ok((id, secret))
}

/// Which saved client refreshes a token: the account's own (Advanced-Protection) client, or the
/// shared one.
#[derive(Debug, PartialEq, Eq)]
enum ClientChoice {
    Own,
    Shared,
    /// The token names a client that is no longer saved — refreshing with any other would fail.
    Gone,
}

/// Pick the client for a token from the id that minted it (`minted_by`) and the ids of the clients
/// saved now. A token saved before minting ids were recorded (`None`) keeps the old rule: the
/// account's own client when it has one, else the shared one. Pure, so every case is table-tested.
fn choose_client(
    minted_by: Option<&str>,
    own_id: Option<&str>,
    shared_id: Option<&str>,
) -> ClientChoice {
    match minted_by {
        Some(id) if own_id == Some(id) => ClientChoice::Own,
        Some(id) if shared_id == Some(id) => ClientChoice::Shared,
        Some(_) => ClientChoice::Gone,
        None if own_id.is_some() => ClientChoice::Own,
        None => ClientChoice::Shared,
    }
}

/// The OAuth client that refreshes `token` (stored under `token_key`). The account email is the
/// suffix after `::` in the key (`google_oauth_token_drive::<email>` etc.); the legacy fixed calendar
/// key has no suffix, so it has no own client.
fn client_creds_for_token(token_key: &str, token: &Token) -> Result<(String, Secret)> {
    if token_key.starts_with(secrets::GOOGLE_TOKEN_LIVE_PREFIX) {
        return secrets::get_google_live_client()?
            .filter(|(id, _)| token.client_id.as_deref() == Some(id))
            .ok_or_else(client_gone);
    }
    let own = match token_key.rsplit_once("::") {
        Some((_, email)) => secrets::get_google_client_for_account(email)?,
        None => None,
    };
    let shared_id = secrets::get_google_client_id()?;
    match choose_client(
        token.client_id.as_deref(),
        own.as_ref().map(|(id, _)| id.as_str()),
        shared_id.as_deref(),
    ) {
        ClientChoice::Own => Ok(own.expect("choose_client only picks Own when one is saved")),
        ClientChoice::Shared => client_creds(),
        ClientChoice::Gone => Err(client_gone()),
    }
}

fn client_gone() -> Error {
    Error::Reauth(
        "The Google Cloud project this account signed in with is no longer saved in PM — \
         reconnect the account in Settings."
            .into(),
    )
}

/// The Cloud project a client belongs to: the number its id begins with.
fn project_of(client_id: &str) -> Option<&str> {
    let (number, _) = client_id.split_once('-')?;
    let is_number = !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit());
    is_number.then_some(number)
}

/// Whether `email`'s sign-in for searching live is at Google one grant with PM's other sign-ins of that
/// account. Google keeps one for an account and a project, whichever client asked, so revoking either
/// ends both. Unless the two projects are known to differ, they count as one.
pub fn live_shares_grant(email: &str) -> bool {
    let id = |client: Result<Option<(String, Secret)>>| Some(client.ok()??.0);
    let live = id(secrets::get_google_live_client());
    let other = id(secrets::get_google_client_for_account(email))
        .or_else(|| secrets::get_google_client_id().ok().flatten());
    one_project(live.as_deref(), other.as_deref())
}

fn one_project(a: Option<&str>, b: Option<&str>) -> bool {
    match (a.and_then(project_of), b.and_then(project_of)) {
        (Some(a), Some(b)) => a == b,
        _ => true,
    }
}

/// The client for a sign-in whose token will be saved under `token_key` (an account's existing key):
/// the client that minted the token already there, so the new consent widens that same grant
/// (`include_granted_scopes` only unions scopes within one project) instead of replacing it with a
/// grant to another project — which would drop the old grant's scopes from the key and leave that
/// grant live at Google with no token left to revoke it. With no usable token there, the account's
/// own client when one is saved (an Advanced-Protection account can't use the shared project at
/// all), else the shared one.
fn client_creds_for_saving(token_key: &str, email: &str) -> Result<(String, Secret)> {
    if let Some(raw) = secrets::get_google_token_for(token_key)? {
        if let Ok(existing) = serde_json::from_str::<Token>(raw.expose()) {
            if let Ok(creds) = client_creds_for_token(token_key, &existing) {
                return Ok(creds);
            }
        }
    }
    match secrets::get_google_client_for_account(email)? {
        Some(own) => Ok(own),
        None => client_creds(),
    }
}

/// The client of everything PM only reads at Google. What signs in or changes something takes
/// [`new_client`] instead.
static READS: Shared = Shared::new();

/// [`authorized_send_with`] for a read.
async fn authorized_read<F>(
    token_key: &str,
    policy: SendPolicy,
    build: F,
) -> Result<reqwest::Response>
where
    F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
{
    let build = &build;
    READS
        .read(|client| async move {
            authorized_send_with(&client, token_key, policy, |c, bearer| build(c, bearer)).await
        })
        .await
}

/// A read with a token in hand.
async fn read_with(token: &Token, url: &str) -> Result<reqwest::Response> {
    let bearer = token.access_token.expose();
    READS
        .read(|client| async move { Ok(client.get(url).bearer_auth(bearer).send().await?) })
        .await
}

/// Google's OAuth token-revocation endpoint (RFC 7009). Revoking a token here severs the grant at
/// Google's end, not just locally.
const REVOKE_ENDPOINT: &str = "https://oauth2.googleapis.com/revoke";

/// Best-effort revoke of a stored Google token blob at Google's end, so "Remove PM data" actually
/// severs the grant instead of only forgetting the local copy. Revoking the **refresh** token
/// invalidates the entire grant (every access token minted from it), so PM disappears from the
/// account's "Connected apps"; we fall back to the access token when no refresh token was stored.
/// `token_json` is the raw keychain blob (a [`Token`] as JSON). The caller runs this before deleting
/// the keychain entry and treats any error as non-fatal — the local secret is removed regardless, so
/// a revoke that can't reach the network still leaves nothing on this device.
pub async fn revoke(token_json: &str) -> Result<()> {
    let token: Token = serde_json::from_str(token_json)
        .map_err(|e| Error::Other(format!("token blob is not valid JSON: {e}")))?;
    let to_revoke = token
        .refresh_token
        .as_ref()
        .map(|s| s.expose().to_string())
        .unwrap_or_else(|| token.access_token.expose().to_string());
    let resp = new_client()?
        .post(REVOKE_ENDPOINT)
        .form(&[("token", to_revoke.as_str())])
        .send()
        .await
        .map_err(Error::from)?;
    // 200 = revoked; 400 = the token was already invalid/expired. Both mean the grant is not live,
    // which is exactly the desired end state, so neither is an error worth surfacing.
    if resp.status().is_success() || resp.status() == reqwest::StatusCode::BAD_REQUEST {
        Ok(())
    } else {
        Err(Error::Other(format!(
            "Google token revocation returned HTTP {}",
            resp.status()
        )))
    }
}

/// Run the OAuth consent flow and RETURN the token without persisting it: open the browser to
/// Google's consent screen for `scope`, catch the loopback redirect, and exchange the code. The
/// caller chooses which keychain key to store it under — for a Drive account that key is derived
/// from the account the token grants (known only after a follow-up `about` call), so persisting is
/// the caller's job. `success_label` names the connected product on the browser success page. While
/// it waits, `app`'s window offers the page's link, for another browser ([`oauth_loopback::open_sign_in`]).
/// Errors (no client configured, cancelled, timeout) surface to the UI.
pub async fn run_consent(app: &AppHandle, scope: &str, success_label: &str) -> Result<Token> {
    run_consent_inner(app, scope, success_label, client_creds()?, None).await
}

/// As [`run_consent`], for a token PM will save under an account's existing key (`token_key`): signs
/// in through the client that minted the token already there, else the account's own client, else
/// the shared one ([`client_creds_for_saving`]), and starts Google's chooser on that account. The
/// caller still checks which account actually consented — the chooser lets the user pick another.
pub async fn run_consent_for_key(
    app: &AppHandle,
    token_key: &str,
    email: &str,
    scope: &str,
    success_label: &str,
) -> Result<Token> {
    run_consent_inner(
        app,
        scope,
        success_label,
        client_creds_for_saving(token_key, email)?,
        Some(email),
    )
    .await
}

/// As [`run_consent`], through the own Cloud project PM already holds for `email` — the one-click
/// "Use <email>'s project" path, so an Advanced-Protection account never needs its project pasted a
/// second time. Refuses when no project is saved for the account (it was forgotten since the list was
/// read): the button promised that project, and the shared one would be blocked or wrong.
pub async fn run_consent_with_saved_project(
    app: &AppHandle,
    email: &str,
    scope: &str,
    success_label: &str,
) -> Result<Token> {
    let own = secrets::get_google_client_for_account(email)?.ok_or_else(|| {
        Error::Other(format!(
            "PM no longer holds a Cloud project for {email}. Paste its Client ID and secret instead."
        ))
    })?;
    run_consent_inner(app, scope, success_label, own, Some(email)).await
}

/// As [`run_consent`], but using an account's OWN client (id + secret) supplied explicitly — the path
/// for connecting an Advanced-Protection account whose Cloud project isn't the shared one. The caller
/// persists the per-account client (keyed by the email it learns) so later refreshes reuse it.
pub async fn run_consent_with_client(
    app: &AppHandle,
    scope: &str,
    success_label: &str,
    client_id: String,
    client_secret: String,
) -> Result<Token> {
    run_consent_inner(
        app,
        scope,
        success_label,
        (client_id, Secret::from(client_secret)),
        None,
    )
    .await
}

/// As [`run_consent`], for searching an account through Google's MCP servers: with the client for that,
/// which is `client` or else the saved one. `email` is the account that is meant, where one is.
pub async fn run_consent_live(
    app: &AppHandle,
    client: Option<(String, String)>,
    parts: &[Part],
    email: Option<&str>,
    success_label: &str,
) -> Result<Token> {
    let client = match client {
        Some((id, secret)) => (id, Secret::from(secret)),
        None => secrets::get_google_live_client()?.ok_or_else(|| {
            Error::Other("Paste the Client ID and the Client secret of your project first.".into())
        })?,
    };
    run_consent_inner(app, &live_scopes(parts), success_label, client, email).await
}

async fn run_consent_inner(
    app: &AppHandle,
    scope: &str,
    success_label: &str,
    (client_id, client_secret): (String, Secret),
    login_hint: Option<&str>,
) -> Result<Token> {
    let (verifier, challenge) = oauth_loopback::pkce()?;
    let state = oauth_loopback::random_token(16)?;

    // Bind the loopback listener first so the port is known before we build the URL.
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| Error::Other(format!("Could not start the local sign-in server: {e}")))?;
    let port = listener.local_addr()?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}");

    let auth_url = build_auth_url(
        &client_id,
        &redirect_uri,
        &challenge,
        &state,
        scope,
        login_hint,
    )?;
    let shown = oauth_loopback::open_sign_in(app, "Google", success_label, &auth_url);

    // Wait for Google to redirect back with the code (blocking accept, off-runtime).
    let expected_state = state.clone();
    let label = success_label.to_string();
    let stopped = shown.stopped();
    let code = tokio::task::spawn_blocking(move || {
        oauth_loopback::wait_for_redirect(listener, &expected_state, "Google", &label, &stopped)
    })
    .await
    .map_err(|e| Error::Other(format!("sign-in task panicked: {e}")))??;
    // The browser is back: its link has done its job.
    drop(shown);

    let mut token = exchange_code(
        &client_id,
        client_secret.expose(),
        &code,
        &redirect_uri,
        &verifier,
    )
    .await?;
    // Remember which client minted the grant, so every refresh uses that same client.
    token.client_id = Some(client_id);
    if token.refresh_token.is_none() {
        // Without offline access we can't refresh; tell the user how to fix it.
        return Err(Error::Other(
            "Google didn't grant offline access. Remove PM at myaccount.google.com/permissions, \
             then reconnect."
                .into(),
        ));
    }
    Ok(token)
}

/// GET a Google API URL with the token under `token_key`, and hand back the status and the body whatever
/// the status. For a body that is somebody's mail: no error, and so no log line, is ever made of it (the
/// caller answers a refusal in fixed words of its own). `query` is written into the address escaped. A
/// body over `max_bytes` is an error. A 429 is handed back at once: the caller has a pace of its own.
pub async fn authorized_get_text(
    token_key: &str,
    url: &str,
    query: &[(&str, &str)],
    max_bytes: usize,
    wait: std::time::Duration,
) -> Result<(u16, String)> {
    let resp = authorized_read(token_key, SendPolicy::CHECK, |c, bearer| {
        c.get(url).query(query).timeout(wait).bearer_auth(bearer)
    })
    .await?;
    let status = resp.status().as_u16();
    let body = read_capped_bytes(resp, max_bytes).await?;
    Ok((status, String::from_utf8_lossy(&body).into_owned()))
}

/// [`authorized_get_text`] for a `POST` of `body`, for the parts of PM that change a Gmail mailbox or send
/// from it.
/// Sent again only after a 401, when Google did nothing with it.
pub async fn authorized_post_text(
    token_key: &str,
    url: &str,
    body: &serde_json::Value,
    max_bytes: usize,
    wait: std::time::Duration,
) -> Result<(u16, String)> {
    let resp = authorized_send_with(&new_client()?, token_key, SendPolicy::CHECK, |c, bearer| {
        c.post(url).json(body).timeout(wait).bearer_auth(bearer)
    })
    .await?;
    let status = resp.status().as_u16();
    let body = read_capped_bytes(resp, max_bytes).await?;
    Ok((status, String::from_utf8_lossy(&body).into_owned()))
}

/// The same for a `DELETE`: one of the filters PM made in Gmail.
pub async fn authorized_delete_text(
    token_key: &str,
    url: &str,
    max_bytes: usize,
    wait: std::time::Duration,
) -> Result<(u16, String)> {
    let resp = authorized_send_with(&new_client()?, token_key, SendPolicy::CHECK, |c, bearer| {
        c.delete(url).timeout(wait).bearer_auth(bearer)
    })
    .await?;
    let status = resp.status().as_u16();
    let body = read_capped_bytes(resp, max_bytes).await?;
    Ok((status, String::from_utf8_lossy(&body).into_owned()))
}

/// [`authorized_post_text`] for a body of the caller's own making, such as a mail with files.
pub async fn authorized_post_whole(
    token_key: &str,
    url: &str,
    (kind, body): (&str, Vec<u8>),
    max_bytes: usize,
    wait: std::time::Duration,
) -> Result<(u16, String)> {
    let resp = authorized_send_with(&new_client()?, token_key, SendPolicy::CHECK, |c, bearer| {
        c.post(url)
            .header(reqwest::header::CONTENT_TYPE, kind)
            .body(body.clone())
            .timeout(wait)
            .bearer_auth(bearer)
    })
    .await?;
    let status = resp.status().as_u16();
    let body = read_capped_bytes(resp, max_bytes).await?;
    Ok((status, String::from_utf8_lossy(&body).into_owned()))
}

/// GET a Google API URL as JSON, authorised with the token under `token_key`. Refreshes the
/// access token first if it's near expiry, and retries once after a refresh on 401. Never
/// touches the DB, so callers hold no lock across it (rule #4).
pub async fn authorized_get(token_key: &str, url: &str) -> Result<serde_json::Value> {
    authorized_get_with_keys(token_key, url, None).await
}

/// A reply to [`authorized_get_dated`].
#[derive(Debug)]
pub enum Dated {
    /// The body, and when Google says it answered (its `Date` header), by Google's own clock.
    Body {
        body: serde_json::Value,
        server_time: Option<chrono::DateTime<chrono::Utc>>,
    },
    /// 410 Gone: for a calendar change check, the asked-about time is too long ago to list changes
    /// since, and a full fetch is the answer (not a failure).
    Gone,
}

/// As [`authorized_get`], for a caller that needs Google's clock (the calendar's change check keeps
/// its "since" by it, never by this computer's, which can run hours off) or must tell a 410 apart
/// from a failure. `policy` sets how long a 429 is waited out.
pub async fn authorized_get_dated(token_key: &str, url: &str, policy: SendPolicy) -> Result<Dated> {
    let resp = authorized_read(token_key, policy, |c, bearer| {
        c.get(url).bearer_auth(bearer)
    })
    .await?;
    if resp.status() == reqwest::StatusCode::GONE {
        return Ok(Dated::Gone);
    }
    let server_time = server_time_of(resp.headers());
    let body = json_or_err(resp).await?;
    Ok(Dated::Body { body, server_time })
}

/// How far the providers' clock is ahead of this computer's, in milliseconds, at the last answer of Google's
/// or Microsoft's: both keep the right time. `i64::MIN`: none has answered since PM was started.
static AHEAD: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(i64::MIN);

/// How far Google's and Microsoft's clock is ahead of this computer's (behind: less than nothing), to about a
/// second.
pub(crate) fn clock_ahead_ms() -> Option<i64> {
    let ahead = AHEAD.load(std::sync::atomic::Ordering::Relaxed);
    (ahead != i64::MIN).then_some(ahead)
}

pub(crate) fn note_the_clock(headers: &reqwest::header::HeaderMap) {
    if let Some(there) = server_time_of(headers) {
        let ahead = (there - chrono::Utc::now()).num_milliseconds();
        AHEAD.store(ahead, std::sync::atomic::Ordering::Relaxed);
    }
}

/// When a reply says it was sent, from its HTTP `Date` header ("Sat, 10 Oct 2026 10:00:00 GMT").
pub(crate) fn server_time_of(
    headers: &reqwest::header::HeaderMap,
) -> Option<chrono::DateTime<chrono::Utc>> {
    let text = headers.get(reqwest::header::DATE)?.to_str().ok()?;
    chrono::DateTime::parse_from_rfc2822(text)
        .ok()
        .map(|t| t.with_timezone(&chrono::Utc))
}

/// As [`authorized_get`], plus the Drive `X-Goog-Drive-Resource-Keys` header when `resource_keys` is
/// `Some` — required to read some LINK-shared items (a "Shared with me" file the user reached via a
/// link and hasn't opened before). The header value is `fileId/resourceKey` (comma-separated for
/// several). `None` sends no header, so every existing caller is unchanged.
pub async fn authorized_get_with_keys(
    token_key: &str,
    url: &str,
    resource_keys: Option<&str>,
) -> Result<serde_json::Value> {
    let resp = authorized_read(token_key, SendPolicy::BACKGROUND, |c, bearer| {
        let rb = c.get(url).bearer_auth(bearer);
        match resource_keys {
            Some(k) => rb.header("X-Goog-Drive-Resource-Keys", k),
            None => rb,
        }
    })
    .await?;
    json_or_err(resp).await
}

/// As [`authorized_get`], but returns the raw response BYTES — for Drive file downloads/exports,
/// whose bodies are not JSON. Caps the body at `max_bytes` so a huge file can't balloon memory. With the
/// `X-Goog-Drive-Resource-Keys` header (see [`authorized_get_with_keys`]) for a link-shared item's body.
pub async fn authorized_get_bytes_with_keys(
    token_key: &str,
    url: &str,
    max_bytes: usize,
    resource_keys: Option<&str>,
) -> Result<Vec<u8>> {
    let resp = authorized_read(token_key, SendPolicy::BACKGROUND, |c, bearer| {
        let rb = c.get(url).bearer_auth(bearer);
        match resource_keys {
            Some(k) => rb.header("X-Goog-Drive-Resource-Keys", k),
            None => rb,
        }
    })
    .await?;
    if !resp.status().is_success() {
        return Err(refused(resp).await);
    }
    read_capped_bytes(resp, max_bytes).await
}

/// The start of a download that may take hours: whoever reads the answer notices when nothing comes any
/// more. From the byte `from` on, or an error when Google would begin again at the first.
pub async fn authorized_get_from(
    token_key: &str,
    url: &str,
    from: u64,
    resource_keys: Option<&str>,
) -> Result<reqwest::Response> {
    const LONGEST: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);
    let resp = authorized_read(token_key, SendPolicy::BACKGROUND, |c, bearer| {
        let mut rb = c.get(url).timeout(LONGEST).bearer_auth(bearer);
        if from > 0 {
            rb = rb.header(reqwest::header::RANGE, format!("bytes={from}-"));
        }
        match resource_keys {
            Some(k) => rb.header("X-Goog-Drive-Resource-Keys", k),
            None => rb,
        }
    })
    .await?;
    if !resp.status().is_success() {
        return Err(refused(resp).await);
    }
    if from > 0 && resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        return Err(Error::Other(
            "Google Drive can't go on with that download.".into(),
        ));
    }
    Ok(resp)
}

/// One-shot authorised JSON GET using an IN-HAND token (not yet persisted) — used right after
/// consent to learn which account a fresh Drive token grants, before it is saved under that
/// account's key. No refresh (the token is seconds old).
pub async fn get_json_with_token(token: &Token, url: &str) -> Result<serde_json::Value> {
    let resp = read_with(token, url).await?;
    json_or_err(resp).await
}

/// As [`get_json_with_token`], but hands back the status and the body text whatever the status, and
/// never builds an error from the body. For a caller whose body can hold a person's data (the
/// userinfo reply that names a Contacts account): it reads what it needs out of a success and
/// answers a failure in fixed words of its own, where [`json_or_err`] would keep the start of
/// Google's reply inside the error.
pub async fn get_raw_with_token(token: &Token, url: &str) -> Result<(u16, String)> {
    let resp = read_with(token, url).await?;
    let status = resp.status().as_u16();
    // A body that can't be read is an empty one: the status alone says what happened.
    let body = resp.text().await.unwrap_or_default();
    Ok((status, body))
}

/// Send an authorised Google request built by `build`: proactive refresh a minute before expiry,
/// plus a single 401-retry-after-refresh (the backstop for a token revoked or expired early). `build`
/// is re-invoked to construct a fresh request on retry, so it must be cheap/idempotent — only small
/// metadata calls take the retry path (the backup uploader streams its big body once, with a
/// pre-refreshed token). The `client` is caller-supplied so each caller keeps its own timeout policy:
/// the default 30s for GETs, the long-transfer client for backup metadata. This is the single home of
/// Google's authorised-send-with-refresh (promoted from the backup layer's private copy so Drive's
/// REST plumbing lives once). Never touches the DB, so callers hold no lock across it (rule #4).
/// Background callers (sync, backup) use this; [`authorized_send_with`] lets a caller someone is
/// waiting on cap how long it sits out a rate limit.
pub async fn authorized_send<F>(
    client: &reqwest::Client,
    token_key: &str,
    build: F,
) -> Result<reqwest::Response>
where
    F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
{
    authorized_send_with(client, token_key, SendPolicy::BACKGROUND, build).await
}

/// Whether `url` is an address of Google's own API: where an upload is told to go comes out of an answer.
pub(crate) fn is_google_api_url(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.username().is_empty()
            && u.password().is_none()
            && u.host_str().is_some_and(|h| {
                h.eq_ignore_ascii_case("www.googleapis.com")
                    || h.to_ascii_lowercase().ends_with(".googleapis.com")
            })
    })
}

/// How an authorised send waits out a 429.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SendPolicy {
    /// The longest `Retry-After` honoured before the one retry.
    pub max_wait_secs: u64,
    /// When Google asks for longer: wait the maximum anyway (background), or hand the 429 back at
    /// once so the caller can say "try again shortly" (someone is waiting on a save).
    pub give_up_beyond_max: bool,
}

impl SendPolicy {
    /// Sync and backup: wait out up to a minute, then retry once.
    pub const BACKGROUND: SendPolicy = SendPolicy {
        max_wait_secs: 60,
        give_up_beyond_max: false,
    };
    /// A save the user is watching: at most five seconds, else report the rate limit.
    pub const INTERACTIVE: SendPolicy = SendPolicy {
        max_wait_secs: 5,
        give_up_beyond_max: true,
    };
    /// The calendar's change check, every half minute: never wait, hand the 429 back, and let the
    /// check back off (the next one is never far away).
    pub const CHECK: SendPolicy = SendPolicy {
        max_wait_secs: 0,
        give_up_beyond_max: true,
    };

    /// How long to wait before the one retry when Google asks for `asked` seconds, or `None` to
    /// hand the 429 straight back.
    pub(crate) fn wait_for(self, asked: u64) -> Option<u64> {
        if asked > self.max_wait_secs && self.give_up_beyond_max {
            None
        } else {
            Some(asked.min(self.max_wait_secs))
        }
    }
}

/// [`authorized_send`] under an explicit [`SendPolicy`].
///
/// What a calendar write relies on when it reads an error from this (#884): every error but an
/// [`Error::Http`] comes from getting or renewing the token, before the request is built or after
/// Google answered it 401 or 429, so none of them went with a request Google applied. An
/// [`Error::Http`] whose connection was never made (`is_connect`) wasn't applied either; any other
/// may have been.
pub async fn authorized_send_with<F>(
    client: &reqwest::Client,
    token_key: &str,
    policy: SendPolicy,
    build: F,
) -> Result<reqwest::Response>
where
    F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
{
    let bearer = valid_access_token(token_key).await?;
    let mut resp = build(client, bearer.expose()).send().await?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        let bearer = refresh_now(token_key).await?;
        resp = build(client, bearer.expose()).send().await?;
        // A refresh that succeeds but whose new access token is still rejected (revoked grant /
        // scope downgrade) would otherwise surface a raw provider 401 body. Map it to a clear
        // "reconnect" message instead.
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(Error::Reauth(
                "Your Google session has expired — reconnect the account in Settings → Connectors."
                    .into(),
            ));
        }
    }
    // A transient 429 throttle (Drive throttles big first-syncs harder than steady state): honour one
    // bounded `Retry-After` and retry once, mirroring the OneDrive/Graph send path so both providers
    // handle throttling in one place. The bearer is still valid — a throttle isn't an auth problem, so
    // no refresh. A 403 *usage-limit* (Drive's other throttle shape) can't be told from an auth 403
    // without reading the body, so it isn't retried here; the sync classifies it as retryable via
    // [`crate::drive::is_rate_limited`] and simply re-checks the account next pass (F-26).
    if resp.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        let asked = resp
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(2);
        let Some(wait) = policy.wait_for(asked) else {
            return Ok(resp);
        };
        tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
        let bearer = valid_access_token(token_key).await?;
        resp = build(client, bearer.expose()).send().await?;
    }
    note_the_clock(resp.headers());
    Ok(resp)
}

/// Read a response body into bytes, but never buffer more than `max` — a huge Drive file must
/// not be able to balloon memory.
async fn read_capped_bytes(resp: reqwest::Response, max: usize) -> Result<Vec<u8>> {
    use futures_util::StreamExt;
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        if buf.len() + chunk.len() > max {
            return Err(Error::Other(
                "That Google Drive file is too large to index.".into(),
            ));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// A refusal as an error, noted in the log by its status and reason codes only.
async fn refused(resp: reqwest::Response) -> Error {
    let status = resp.status();
    let asked = resp.url().clone();
    let refusal =
        GoogleRefusal::new(status, &resp.text().await.unwrap_or_default()).asked_of(&asked);
    eprintln!("{}", refusal.log_line());
    Error::Google(refusal)
}

async fn json_or_err(resp: reqwest::Response) -> Result<serde_json::Value> {
    if !resp.status().is_success() {
        return Err(refused(resp).await);
    }
    resp.json().await.map_err(Error::from)
}

// --- token exchange / refresh ---

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
    #[serde(default)]
    scope: Option<String>,
}

async fn exchange_code(
    client_id: &str,
    client_secret: &str,
    code: &str,
    redirect_uri: &str,
    verifier: &str,
) -> Result<Token> {
    let params = [
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("client_id", client_id),
        ("client_secret", client_secret),
        ("code_verifier", verifier),
    ];
    let resp = new_client()?
        .post(TOKEN_ENDPOINT)
        .form(&params)
        .send()
        .await?;
    token_from_response(resp).await
}

/// Refresh the access token under `token_key`; carries the existing refresh token forward when
/// Google doesn't return a new one (it usually doesn't), and re-persists the blob.
///
/// Serialized per key by the shared [`oauth_loopback::refresh_lock`], and the token blob is reloaded
/// *under* that lock: if a concurrent refresh of the same key won the race while we waited, we use its
/// freshly-persisted blob rather than a stale in-hand copy (Google doesn't rotate refresh tokens, but
/// this keeps the two providers' refresh path identical and avoids a redundant network round-trip).
/// `force = false` (the proactive path) returns early when the reloaded token is already fresh;
/// `force = true` (the reactive 401 path) always refreshes, because the token may be revoked, not
/// merely expired. The client is chosen from that reloaded blob too, under the lock: a consent or
/// [`pin_legacy_token`] that re-saved the blob while we waited may have changed which client it
/// needs, and a refresh token only works with the client that minted it.
async fn do_refresh(token_key: &str, force: bool) -> Result<Token> {
    let _guard = oauth_loopback::refresh_lock(token_key).await;
    let current = load_token(token_key)?;
    if !force && current.expiry > oauth_loopback::now_unix() + 60 {
        return Ok(current);
    }
    let refresh = current
        .refresh_token
        .clone()
        .ok_or_else(|| Error::Reauth("Google session expired — reconnect in Settings.".into()))?;
    let (client_id, client_secret) = client_creds_for_token(token_key, &current)?;
    let base = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh.expose()),
        ("client_id", client_id.as_str()),
        ("client_secret", client_secret.expose()),
    ];
    let ask = |pass: Pass<'_>| {
        let form = pass.form(&base);
        new_client().map(|c| c.post(TOKEN_ENDPOINT).form(&form).send())
    };
    let pass = Pass::of(current.part, current.scope.as_deref());
    let mut resp = ask(pass)?.await?;
    if pass.ask_whole_after(resp.status().as_u16()) {
        resp = ask(Pass::Whole)?.await?;
    }
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = crate::error::truncate_detail(&resp.text().await.unwrap_or_default());
        return Err(refresh_failure(status, &detail));
    }
    let mut token = token_from_response(resp).await?;
    if token.refresh_token.is_none() {
        token.refresh_token = Some(refresh);
    }
    // Carry the granted scopes forward too, exactly as the refresh token is. Google normally echoes
    // `scope` on a refresh, but it is not obliged to — and if it ever omits it, the stored blob loses
    // the field, `token_has_scope` reads false, and an account that genuinely HOLDS the Sheets grant
    // starts being nagged to reconnect for it. A refresh can never narrow a grant, so inheriting the
    // previous value is always at least as accurate as dropping it.
    token.scope =
        one_sign_in::scope_after_renewal(current.part, current.scope.clone(), token.scope);
    token.part = current.part;
    // The minting client never changes across refreshes; a refresh response never carries it.
    if token.client_id.is_none() {
        token.client_id = current.client_id.clone();
    }
    if !replace_token(token_key, &token)? {
        // Disconnected while Google was answering: the sign-in stays gone.
        return Err(not_connected());
    }
    Ok(token)
}

/// A refresh the token endpoint refused. 400 (`invalid_grant`: revoked, expired, or minted by a
/// client PM no longer holds) and 401 can only be fixed by signing in again, so they're
/// [`Error::Reauth`]; anything else (a 5xx) is a plain failure worth retrying later. The text is the
/// one every refresh failure has always shown.
fn refresh_failure(status: reqwest::StatusCode, detail: &str) -> Error {
    let message = format!("Google sign-in failed ({status}): {detail}");
    match status.as_u16() {
        400 | 401 => Error::Reauth(message),
        _ => Error::Other(message),
    }
}

async fn token_from_response(resp: reqwest::Response) -> Result<Token> {
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = crate::error::truncate_detail(&resp.text().await.unwrap_or_default());
        return Err(Error::Other(format!(
            "Google sign-in failed ({status}): {detail}"
        )));
    }
    let t: TokenResponse = resp.json().await?;
    Ok(Token {
        access_token: Secret::from(t.access_token),
        refresh_token: t.refresh_token.map(Secret::from),
        expiry: oauth_loopback::now_unix() + t.expires_in.unwrap_or(3600),
        scope: t.scope,
        client_id: None,
        part: false,
    })
}

fn not_connected() -> Error {
    Error::Reauth("Not connected to Google. Connect in Settings.".into())
}

/// The stored token. No token, or one PM can't read, is a sign-in to redo (`Error::Reauth`).
fn load_token(token_key: &str) -> Result<Token> {
    let raw = secrets::get_google_token_for(token_key)?.ok_or_else(not_connected)?;
    serde_json::from_str(raw.expose())
        .map_err(|e| Error::Reauth(format!("stored Google token unreadable: {e}")))
}

/// Pin a token saved before minting clients were recorded to the client it is refreshing through
/// NOW — by the same legacy rule [`client_creds_for_token`] applies to its key — so that saving or
/// replacing an own client for the account next can't redirect it to a client that never minted it.
/// A token that already names its client, or no token at all, is left alone. Taken under the key's
/// refresh lock so it can't race a refresh that re-saves the blob. Call it BEFORE the client changes.
pub async fn pin_legacy_token(token_key: &str) -> Result<()> {
    let _guard = oauth_loopback::refresh_lock(token_key).await;
    let Some(raw) = secrets::get_google_token_for(token_key)? else {
        return Ok(());
    };
    let mut token: Token = serde_json::from_str(raw.expose())
        .map_err(|e| Error::Other(format!("stored Google token unreadable: {e}")))?;
    if token.client_id.is_some() {
        return Ok(());
    }
    // No client resolves (none saved at all): the token can't refresh either way, so leave it be.
    let Ok((client_id, _)) = client_creds_for_token(token_key, &token) else {
        return Ok(());
    };
    token.client_id = Some(client_id);
    // Removed since it was read: nothing left to pin.
    replace_token(token_key, &token)?;
    Ok(())
}

/// Fails as not connected once no sign-in is saved under `token_key`: what a connect asks before it
/// writes the row, when the network was waited on since the save.
pub(crate) fn require_sign_in(token_key: &str) -> Result<()> {
    load_token(token_key).map(drop)
}

/// Persist a token blob under its service/account keychain key. Public so a connector can save
/// the token returned by [`run_consent`] once it knows which account/key it belongs to.
pub fn save_token(token_key: &str, token: &Token) -> Result<()> {
    secrets::set_google_token_for(token_key, &token_json(token)?)
}

/// [`save_token`] for a token read from the keychain and changed: it writes only while one is still
/// saved there, and says `false` when it isn't. Not every disconnect takes the refresh lock, so a
/// plain save could put back a sign-in that was removed meanwhile.
fn replace_token(token_key: &str, token: &Token) -> Result<bool> {
    secrets::replace_google_token_for(token_key, &token_json(token)?)
}

fn token_json(token: &Token) -> Result<String> {
    serde_json::to_string(token).map_err(|e| Error::Other(e.to_string()))
}

/// Save a token a consent just returned, under the key's refresh lock. A refresh already running for
/// the key (a sync in flight while the browser was open) loaded the OLD blob and re-saves it when its
/// round-trip ends; saved outside the lock, the new token could land in between and be overwritten by
/// a refreshed copy of the old one — losing, say, the calendar write scope the user just granted.
/// Under the lock the save waits for that refresh, and the next one reloads the new blob.
pub async fn save_consented_token(token_key: &str, token: &Token) -> Result<()> {
    let _guard = oauth_loopback::refresh_lock(token_key).await;
    save_token(token_key, token)
}

/// A currently-valid bearer access token for `token_key`, refreshing proactively if it's within
/// 60s of expiry (and re-persisting the refreshed blob). The shared [`authorized_send`] uses this for
/// its proactive refresh; it's also public so callers that stream their OWN request — the backup
/// uploader's chunked Drive PUT, sent once outside the retry helper — can authorize it and handle a
/// reactive 401 via [`refresh_now`].
pub async fn valid_access_token(token_key: &str) -> Result<Secret> {
    let mut token = load_token(token_key)?;
    // Lock-free fast path; `do_refresh` re-checks expiry under the per-key lock before any network call.
    if token.expiry <= oauth_loopback::now_unix() + 60 {
        token = do_refresh(token_key, false).await?;
    }
    Ok(token.access_token.clone())
}

/// Force a token refresh for `token_key` and return the new bearer — the backstop for a token
/// revoked or expired early (a 401 on a request built with [`valid_access_token`]). Re-persists
/// the refreshed blob, exactly like the GET path's reactive refresh.
pub async fn refresh_now(token_key: &str) -> Result<Secret> {
    let refreshed = do_refresh(token_key, true).await?;
    Ok(refreshed.access_token.clone())
}

/// Whether the stored token for `token_key` already carries `scope` in its granted set. Lets the
/// backup layer tell — from the keychain, no network — whether an account has the `drive.file`
/// write grant yet (so the scheduler skips a Drive push whose grant was never given or was
/// revoked). A missing token or missing `scope` field reads as "no".
pub fn token_has_scope(token_key: &str, scope: &str) -> Result<bool> {
    Ok(token_scope(token_key)?.is_some_and(|granted| scope_set_has(&granted, scope)))
}

/// Dev builds only: what the stored token for `token_key` was granted, for the grant report a live
/// test reads (the `dev_google_grant_report` command). Scopes without Google's URL prefix, and
/// which kind of client minted it; never a token, a client id or a secret. `None` with no token.
#[cfg(debug_assertions)]
pub fn grant_summary(token_key: &str) -> Result<Option<(Vec<String>, &'static str)>> {
    let Some(raw) = secrets::get_google_token_for(token_key)? else {
        return Ok(None);
    };
    let token: Token = serde_json::from_str(raw.expose())
        .map_err(|e| Error::Other(format!("stored Google token unreadable: {e}")))?;
    let scopes = token
        .scope
        .as_deref()
        .unwrap_or_default()
        .split_ascii_whitespace()
        .map(|s| {
            s.trim_start_matches("https://www.googleapis.com/auth/")
                .to_string()
        })
        .collect();
    let own = match token_key.rsplit_once("::") {
        Some((_, email)) => secrets::get_google_client_for_account(email)?.map(|(id, _)| id),
        None => None,
    };
    let shared = secrets::get_google_client_id()?;
    let client = match (
        token.client_id.as_deref(),
        choose_client(
            token.client_id.as_deref(),
            own.as_deref(),
            shared.as_deref(),
        ),
    ) {
        (None, _) => "unrecorded",
        (Some(_), ClientChoice::Own) => "own",
        (Some(_), ClientChoice::Shared) => "shared",
        (Some(_), ClientChoice::Gone) => "gone",
    };
    Ok(Some((scopes, client)))
}

/// The granted scope set of the stored token for `token_key`, or `None` when there's no token or it
/// never recorded one. Read from the keychain, no network.
pub fn token_scope(token_key: &str) -> Result<Option<String>> {
    let Some(raw) = secrets::get_google_token_for(token_key)? else {
        return Ok(None);
    };
    let token: Token = serde_json::from_str(raw.expose())
        .map_err(|e| Error::Other(format!("stored Google token unreadable: {e}")))?;
    Ok(token.scope)
}

// --- auth URL (PKCE + loopback machinery live in `crate::oauth_loopback`) ---

/// Build Google's consent URL. `access_type=offline` + `prompt=consent` guarantee a
/// refresh token so PM can stay connected. `select_account` forces Google's account chooser every
/// time, so connecting a *second* account actually works — without it, Google silently reuses the
/// browser's signed-in session and re-grants the same account, which is why "Add another account"
/// could only ever re-link the first one. `login_hint` (an account PM already knows) starts the
/// chooser on that account; the user can still pick another. `include_granted_scopes` follows the
/// scope set ([`merges_granted_scopes`]), decided here so no consent can ask otherwise. Pure, so it's
/// unit-tested.
pub fn build_auth_url(
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    scope: &str,
    login_hint: Option<&str>,
) -> Result<String> {
    let include_granted = merges_granted_scopes(scope);
    let mut params = vec![
        ("client_id", client_id),
        ("redirect_uri", redirect_uri),
        ("response_type", "code"),
        ("scope", scope),
        ("code_challenge", challenge),
        ("code_challenge_method", "S256"),
        ("state", state),
        ("access_type", "offline"),
        ("prompt", "select_account consent"),
        (
            "include_granted_scopes",
            if include_granted { "true" } else { "false" },
        ),
    ];
    if let Some(hint) = login_hint {
        params.push(("login_hint", hint));
    }
    let url = reqwest::Url::parse_with_params(AUTH_ENDPOINT, &params)
        .map_err(|e| Error::Other(format!("could not build auth URL: {e}")))?;
    Ok(url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_url_carries_pkce_offline_and_readonly_scope() {
        let url = build_auth_url(
            "client-123",
            "http://127.0.0.1:54321",
            "chal",
            "state-abc",
            CALENDAR_SCOPE,
            None,
        )
        .unwrap();
        assert!(url.starts_with(AUTH_ENDPOINT));
        assert!(!url.contains("login_hint"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("access_type=offline"));
        // The account chooser is forced (space-joined prompt values url-encode the space as `+`),
        // so a second Google account can actually be connected instead of silently re-linking the
        // browser's current session.
        assert!(url.contains("prompt=select_account+consent"));
        assert!(url.contains("calendar.readonly"));
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A54321"));
        assert!(url.contains("state=state-abc"));
    }

    #[test]
    fn a_known_account_is_passed_as_the_login_hint() {
        let url = build_auth_url(
            "client-123",
            "http://127.0.0.1:54321",
            "chal",
            "state-abc",
            DRIVE_FILE_SCOPE,
            Some("ap@example.com"),
        )
        .unwrap();
        assert!(url.contains("login_hint=ap%40example.com"));
        // The chooser stays forced: the hint only picks where it starts.
        assert!(url.contains("prompt=select_account+consent"));
    }

    /// Only the scopes on the allow-list (Drive, Sheets, `drive.file`) ask Google to fold in earlier
    /// grants, which is how a backup's `drive.file` joins the Drive connector's read scopes on one
    /// token. Everything else states its whole scope set: a read-only calendar or contacts reconnect
    /// can't come back holding a write scope, and a scope nobody has thought about yet doesn't merge
    /// by default. One scope off the list stops a whole set merging.
    #[test]
    fn only_the_allow_listed_consents_merge_earlier_grants() {
        let editing = calendar_editing_scopes();
        let drive = format!("{DRIVE_SCOPE} {SHEETS_SCOPE}");
        let link = contacts_link_scopes();
        let sending = contacts_sending_scopes();
        let mixed = format!("{DRIVE_SCOPE} {CONTACTS_READONLY_SCOPE}");
        for (scope, merges) in [
            (CALENDAR_SCOPE, false),
            (editing.as_str(), false),
            (drive.as_str(), true),
            (DRIVE_SCOPE, true),
            (SHEETS_SCOPE, true),
            (DRIVE_FILE_SCOPE, true),
            // Every Contacts consent states its whole set and merges nothing.
            (CONTACTS_READONLY_SCOPE, false),
            (CONTACTS_SCOPE, false),
            (USERINFO_EMAIL_SCOPE, false),
            (OPENID_SCOPE, false),
            (link.as_str(), false),
            (sending.as_str(), false),
            // A scope nobody listed, an empty request and a mixed one never merge.
            ("https://www.googleapis.com/auth/gmail.readonly", false),
            ("", false),
            (mixed.as_str(), false),
        ] {
            assert_eq!(merges_granted_scopes(scope), merges, "{scope}");
            // The URL every consent opens carries it: the builder derives it from the scope.
            let url = build_auth_url("c", "http://127.0.0.1:1", "x", "s", scope, None).unwrap();
            assert!(
                url.contains(&format!("include_granted_scopes={merges}")),
                "{url}"
            );
        }
        // The editing consent asks for the read scope by name, since nothing merges it in.
        assert!(scope_set_has(&editing, CALENDAR_SCOPE));
        assert!(scope_set_has(&editing, CALENDAR_EVENTS_SCOPE));
    }

    /// The link asks to read and to learn the address (the address scope and `openid`, the pair
    /// Google's userinfo endpoint answers to); sending asks for all of them again and the write
    /// scope, stated in full.
    #[test]
    fn the_contacts_consents_state_their_whole_scope_sets() {
        assert_eq!(
            contacts_link_scopes(),
            "https://www.googleapis.com/auth/contacts.readonly \
             https://www.googleapis.com/auth/userinfo.email \
             openid"
        );
        assert_eq!(
            contacts_sending_scopes(),
            "https://www.googleapis.com/auth/contacts.readonly \
             https://www.googleapis.com/auth/contacts \
             https://www.googleapis.com/auth/userinfo.email \
             openid"
        );
        for scopes in [contacts_link_scopes(), contacts_sending_scopes()] {
            assert!(scope_set_has(&scopes, USERINFO_EMAIL_SCOPE), "{scopes}");
            assert!(scope_set_has(&scopes, OPENID_SCOPE), "{scopes}");
        }
        // The link never asks for the write scope; `contacts` is not a prefix match of the read one.
        assert!(!scope_set_has(&contacts_link_scopes(), CONTACTS_SCOPE));
        assert!(scope_set_has(&contacts_sending_scopes(), CONTACTS_SCOPE));
        assert!(!scope_set_has(CONTACTS_READONLY_SCOPE, CONTACTS_SCOPE));
    }

    fn whole(scope: String) -> Token {
        Token {
            access_token: Secret::from("pass".to_string()),
            refresh_token: Some(Secret::from("refresh".to_string())),
            expiry: i64::MAX,
            scope: Some(scope),
            client_id: Some("client".into()),
            part: false,
        }
    }

    /// One page for everything asks what each service's own pages ask, once each, and merges nothing in.
    /// Each service keeps a sign-in that names its own permissions only and is renewed before it is used.
    #[test]
    fn everything_is_asked_once_and_kept_in_parts() {
        use Service::*;
        let all = everything_scopes(&[Calendar, Contacts, Files, Mail]);
        let mut each: Vec<&str> = all.split(' ').collect();
        let asked = each.len();
        each.sort();
        each.dedup();
        assert_eq!(each.len(), asked);
        assert!(!merges_granted_scopes(&all));
        for one in [
            calendar_editing_scopes(),
            contacts_sending_scopes(),
            drive_editing_scopes(),
            mail_scopes_for(true, true, true),
        ] {
            assert!(one.split(' ').all(|s| scope_set_has(&all, s)), "{one}");
        }
        for service in [Calendar, Contacts, Files, Mail] {
            assert!(reads(&all, service) && changes(&all, service));
            let part = part_for(&whole(all.clone()), service);
            let own = part.scope.clone().unwrap();
            assert_eq!(own, everything_of(service));
            assert!(part.part && part.expiry == 0);
            assert_eq!(part.client_id.as_deref(), Some("client"));
            for other in [Calendar, Contacts, Files, Mail] {
                assert_eq!(reads(&own, other), other == service);
            }
            // Windows takes 1280 characters for a whole sign-in, the pass and the refresh token included.
            assert!(own.len() < 480, "{service:?}: {}", own.len());
        }
        // Files alone still says whose account it is, and asks for nothing of the others.
        let files = everything_scopes(&[Files]);
        assert!(scope_set_has(&files, USERINFO_EMAIL_SCOPE) && scope_set_has(&files, OPENID_SCOPE));
        assert!(!reads(&files, Mail) && !reads(&files, Calendar));
    }

    /// A box left empty on Google's page: the part doesn't claim it.
    #[test]
    fn a_part_claims_only_what_was_given() {
        let given = format!("{CALENDAR_SCOPE} {GMAIL_READ_SCOPE} {OPENID_SCOPE}");
        let part = part_for(&whole(given.clone()), Service::Calendar);
        assert_eq!(part.scope.as_deref(), Some(CALENDAR_SCOPE));
        assert!(reads(&given, Service::Calendar) && !changes(&given, Service::Calendar));
        assert!(!reads(&given, Service::Mail));
    }

    /// A sign-in saved before there were parts reads as a whole one, and is written as it was.
    #[test]
    fn a_sign_in_from_before_is_no_part() {
        let old = r#"{"access_token":"a","refresh_token":"r","expiry":1,"scope":"x"}"#;
        let token: Token = serde_json::from_str(old).unwrap();
        assert!(!token.part);
        assert!(!token_json(&token).unwrap().contains("part"));
        let part = Token {
            part: true,
            ..token
        };
        let back: Token = serde_json::from_str(&token_json(&part).unwrap()).unwrap();
        assert!(back.part);
    }

    #[test]
    fn a_scope_set_matches_whole_scopes_only() {
        let granted = format!("openid {CALENDAR_SCOPE}  {DRIVE_FILE_SCOPE}");
        assert!(scope_set_has(&granted, CALENDAR_SCOPE));
        assert!(scope_set_has(&granted, DRIVE_FILE_SCOPE));
        assert!(!scope_set_has(&granted, CALENDAR_EVENTS_SCOPE));
        // A prefix of a granted scope is not that scope.
        assert!(!scope_set_has(
            &granted,
            "https://www.googleapis.com/auth/calendar"
        ));
        assert!(!scope_set_has("", CALENDAR_SCOPE));
    }

    /// A refresh token only works with the client that minted it, so a token that records its client
    /// refreshes through exactly that one; a token saved before ids were recorded keeps the old rule.
    #[test]
    fn a_token_refreshes_through_the_client_that_minted_it() {
        use ClientChoice::{Gone, Own, Shared};
        let cases = [
            // (minted_by, own saved, shared saved, expected)
            (Some("own-1"), Some("own-1"), Some("shared-1"), Own),
            // The case the old rule got wrong: an account with its own client saved, whose token
            // was minted by the shared client (connected through the normal button).
            (Some("shared-1"), Some("own-1"), Some("shared-1"), Shared),
            (Some("shared-1"), None, Some("shared-1"), Shared),
            // The minting client was cleared or replaced: say so rather than refresh with another.
            (Some("old-own"), Some("own-2"), Some("shared-1"), Gone),
            (Some("shared-old"), None, Some("shared-new"), Gone),
            (Some("own-1"), None, None, Gone),
            // Tokens from before ids were recorded.
            (None, Some("own-1"), Some("shared-1"), Own),
            (None, None, Some("shared-1"), Shared),
            (None, None, None, Shared),
        ];
        for (minted_by, own, shared, want) in cases {
            assert_eq!(
                choose_client(minted_by, own, shared),
                want,
                "minted_by={minted_by:?} own={own:?} shared={shared:?}"
            );
        }
    }

    /// The keychain blob of a token saved before 3.139.9 has no `client_id`; it must still load, and a
    /// token without one must save byte-for-byte as before.
    #[test]
    fn the_token_blob_round_trips_with_and_without_a_minting_client() {
        let old = r#"{"access_token":"a","refresh_token":"r","expiry":1,"scope":"s"}"#;
        let token: Token = serde_json::from_str(old).unwrap();
        assert_eq!(token.client_id, None);
        assert_eq!(serde_json::to_string(&token).unwrap(), old);

        let mut minted = token.clone();
        minted.client_id = Some("own-1".into());
        let json = serde_json::to_string(&minted).unwrap();
        assert!(json.ends_with(r#","client_id":"own-1"}"#), "{json}");
        let back: Token = serde_json::from_str(&json).unwrap();
        assert_eq!(back.client_id.as_deref(), Some("own-1"));
    }

    /// A refused refresh reads exactly as before, and is `Reauth` only when signing in again is the
    /// fix; both serialise to the same bare string the webview always got.
    #[test]
    fn a_refused_refresh_keeps_its_text_and_says_whether_to_reconnect() {
        use reqwest::StatusCode;
        let detail = r#"{"error":"invalid_grant"}"#;
        let bad = refresh_failure(StatusCode::BAD_REQUEST, detail);
        assert!(matches!(bad, Error::Reauth(_)));
        assert_eq!(
            bad.to_string(),
            r#"Google sign-in failed (400 Bad Request): {"error":"invalid_grant"}"#
        );
        assert_eq!(
            serde_json::to_string(&bad).unwrap(),
            serde_json::to_string(&bad.to_string()).unwrap()
        );
        assert!(matches!(
            refresh_failure(StatusCode::UNAUTHORIZED, ""),
            Error::Reauth(_)
        ));
        let busy = refresh_failure(StatusCode::SERVICE_UNAVAILABLE, "try later");
        assert!(matches!(busy, Error::Other(_)));
        assert_eq!(
            busy.to_string(),
            "Google sign-in failed (503 Service Unavailable): try later"
        );
    }

    /// Two clients of one project are one grant, and so are two PM can't tell apart.
    #[test]
    fn live_search_is_a_grant_of_its_own_only_in_another_project() {
        let (one, two) = (
            "111-a.apps.googleusercontent.com",
            "222-a.apps.googleusercontent.com",
        );
        assert!(one_project(
            Some(one),
            Some("111-b.apps.googleusercontent.com")
        ));
        assert!(!one_project(Some(one), Some(two)));
        for odd in [None, Some(""), Some("-a"), Some("abc-a"), Some("111")] {
            assert!(one_project(Some(one), odd), "{odd:?}");
            assert!(one_project(odd, Some(one)), "{odd:?}");
        }
    }

    /// It reads what was ticked and says whose it is. Google folds no earlier grant into it.
    #[test]
    fn live_search_asks_for_reading_only() {
        assert_eq!(
            live_scopes(&[Part::Drive]),
            "https://www.googleapis.com/auth/drive.readonly \
             https://www.googleapis.com/auth/userinfo.email openid"
        );
        let all = live_scopes(&Part::ALL);
        for scope in all.split(' ') {
            let reads = scope.ends_with(".readonly") || scope.ends_with("userinfo.email");
            assert!(reads || scope == OPENID_SCOPE, "{scope}");
        }
        assert!(!merges_granted_scopes(&all));
    }

    #[test]
    fn a_save_someone_is_waiting_on_gives_up_on_a_long_rate_limit() {
        // Sync and backup wait out what Google asks, up to a minute.
        assert_eq!(SendPolicy::BACKGROUND.wait_for(2), Some(2));
        assert_eq!(SendPolicy::BACKGROUND.wait_for(600), Some(60));
        // A save waits five seconds at most, and otherwise says so at once.
        assert_eq!(SendPolicy::INTERACTIVE.wait_for(5), Some(5));
        assert_eq!(SendPolicy::INTERACTIVE.wait_for(6), None);
        // The calendar's change check never waits: the next one is half a minute away.
        assert_eq!(SendPolicy::CHECK.wait_for(1), None);
    }

    /// Google's clock comes from the reply's `Date` header, in the HTTP form; anything else is none.
    #[test]
    fn the_server_time_is_read_from_the_date_header() {
        let mut headers = reqwest::header::HeaderMap::new();
        assert_eq!(server_time_of(&headers), None);
        headers.insert(
            reqwest::header::DATE,
            "Sat, 10 Oct 2026 10:00:00 GMT".parse().unwrap(),
        );
        assert_eq!(
            server_time_of(&headers).map(|t| t.to_rfc3339()),
            Some("2026-10-10T10:00:00+00:00".to_string())
        );
        headers.insert(reqwest::header::DATE, "yesterday".parse().unwrap());
        assert_eq!(server_time_of(&headers), None);
    }
}
