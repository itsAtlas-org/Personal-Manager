// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Microsoft (Entra ID) OAuth — the second connector provider (board card 4B, OneDrive). The
//! Microsoft sibling of [`crate::google`], and deliberately a near-mirror of it: the same loopback +
//! PKCE desktop flow, the same proactive-refresh / 401-retry token handling, tokens in the keychain
//! only. Two differences make it its own module rather than a shared one:
//!
//! 1. **Public client, no secret.** A Microsoft "Mobile & desktop" app registration is a PUBLIC
//!    client — the code exchange and refresh send only the client id, never a secret (there is none
//!    to ship, so rule #1 holds for free). The user pastes just a client id.
//! 2. **`/common` authority + `offline_access` scope.** PM signs in against the `/common` endpoint so
//!    BOTH personal Microsoft accounts and work/school accounts work, and asks for `offline_access`
//!    (rather than Google's `access_type=offline`) to get a refresh token.
//!
//! A connect of one service asks for **read-only** scopes (`Files.Read`, `Calendars.Read`, `Contacts.Read`,
//! `Mail.Read`). Each service keeps a token of its own, so allowing one never allows another; a person who
//! links everything at once ([`everything_scopes`]) allows them on one page, and each still gets only its part. The two scopes that do more,
//! [`CALENDAR_EDIT_SCOPE`] and [`mail_scope_for`], are asked for only when the user turns on editing for an
//! Outlook calendar account, or lets PM file mail, send or make rules in an Outlook mailbox. [`calendar_request`],
//! [`authorized_send_mail`], [`authorized_filing`] and [`authorized_rules`] are the only functions that can send
//! Graph anything but a GET (INVARIANTS.md I-22, I-47).

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::error::{Error, Result};
use crate::oauth_loopback;
use crate::one_sign_in::{self, Pass, Service};
use crate::secret::Secret;
use crate::secrets;
use crate::shared_http::{new_client, Shared};

/// `/common` so both personal Microsoft accounts (consumers) and work/school accounts (orgs) can
/// sign in; the user's app registration must allow both account types for this to resolve.
const AUTH_ENDPOINT: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const TOKEN_ENDPOINT: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
/// Microsoft Graph base for the OneDrive connector's API calls (drive items, delta, content, /me).
pub const GRAPH_API: &str = "https://graph.microsoft.com/v1.0";
/// The Graph service roots PM may hand an account bearer to. PM authorises against the GLOBAL
/// `/common` authority (see [`AUTH_ENDPOINT`]) and builds every URL from [`GRAPH_API`], and a
/// national-cloud token is not interchangeable with a global one, so `graph.microsoft.com` is the
/// only host that can legitimately serve one of PM's continuation links. The other documented
/// roots — `graph.microsoft.us` (US Gov L4/GCC High), `dod-graph.microsoft.us` (US Gov L5/DoD),
/// `microsoftgraph.chinacloudapi.cn` (China 21Vianet) — belong here only if `GRAPH_API` ever
/// becomes configurable. Source: Microsoft Learn, "Microsoft Graph national cloud deployments".
const GRAPH_HOSTS: &[&str] = &["graph.microsoft.com"];
/// Read-only OneDrive scope + `offline_access` (for the refresh token) + `User.Read` (to learn which
/// account the token grants, the Graph equivalent of Drive's `about`). Space-separated, as Graph
/// expects. `Files.Read` covers reading file metadata AND content (index-only needs each body to
/// embed it).
pub const ONEDRIVE_SCOPE: &str = "Files.Read offline_access User.Read";
/// What the first Edit of a file in a OneDrive account asks for instead of [`ONEDRIVE_SCOPE`]: reading and
/// changing the account's own files (`crate::connected_edit`).
pub const ONEDRIVE_EDIT_SCOPE: &str = "Files.ReadWrite offline_access User.Read";
/// The write permission's own name, as a token's granted scopes list it.
pub const ONEDRIVE_WRITE_PERMISSION: &str = "Files.ReadWrite";
/// Read-only Outlook/Microsoft 365 calendar scope (card 6A) + `offline_access` (refresh token) +
/// `User.Read` (to learn which account the token grants, via `/me`). `Calendars.Read` reads events
/// from every calendar the account owns or is shared on. A connect asks for nothing more.
pub const CALENDAR_SCOPE: &str = "Calendars.Read offline_access User.Read";
/// What "Turn on editing" asks for instead of [`CALENDAR_SCOPE`]: `Calendars.ReadWrite` reads and
/// changes the account's own calendars, and `MailboxSettings.Read` is the least that Microsoft takes for
/// the list of its categories, the one thing PM reads with it ([`crate::outlook_categories`]). Asked for
/// only then, per account.
pub const CALENDAR_EDIT_SCOPE: &str =
    "Calendars.ReadWrite MailboxSettings.Read offline_access User.Read";
/// The write permission's own name, as a token's granted scopes list it.
pub const CALENDAR_WRITE_PERMISSION: &str = "Calendars.ReadWrite";
/// What changing a calendar somebody shared with the account takes besides. Asked for on its own, once the
/// person wants that: Microsoft's pages don't say that a personal account can give it.
pub const CALENDAR_SHARED_PERMISSION: &str = "Calendars.ReadWrite.Shared";

/// What turning on editing asks for, with or without the calendars others share.
pub fn calendar_edit_scope(shared: bool) -> String {
    if shared {
        format!("{CALENDAR_SHARED_PERMISSION} {CALENDAR_EDIT_SCOPE}")
    } else {
        CALENDAR_EDIT_SCOPE.to_string()
    }
}
/// What the Mail tab asks for: to read mail, and nothing that changes, sends or deletes one, +
/// `offline_access` (refresh token) + `User.Read` (which account the token grants). Once the person lets PM do
/// more, for that account: `Mail.ReadWrite` stands in the place of `Mail.Read` and is what moving a mail or
/// marking it read takes ([`authorized_filing`]), `Mail.Send` sends a mail and does nothing else, and
/// `MailboxSettings.ReadWrite` is the least that Microsoft takes for rules that run in Outlook. That one opens
/// the mailbox's other settings too, so PM uses it in [`authorized_rules`] alone.
pub fn mail_scope_for(files: bool, sends: bool, rules: bool) -> String {
    let read = if files { MAIL_FILES } else { "Mail.Read" };
    let send = if sends { " Mail.Send" } else { "" };
    let settings = if rules {
        " MailboxSettings.ReadWrite"
    } else {
        ""
    };
    format!("{read}{send}{settings} offline_access User.Read")
}

/// The permission to move mail and to mark it read. Microsoft has none that does only that: this one also
/// allows deleting, which PM has no words for ([`FilingStep`]). It sends nothing.
pub const MAIL_FILES: &str = "Mail.ReadWrite";

/// Read-only Outlook/Microsoft 365 contacts scope + `offline_access` (refresh token) + `User.Read`
/// (to learn which account the token grants, via `/me`). It works for personal and for work or school
/// accounts, and carries no permission to change a contact.
pub const CONTACTS_SCOPE: &str = "Contacts.Read offline_access User.Read";

/// Everything PM can do with one service of an account. Contacts are only read (INVARIANTS.md I-40).
fn everything_of(service: Service) -> String {
    match service {
        Service::Calendar => CALENDAR_EDIT_SCOPE.into(),
        Service::Contacts => CONTACTS_SCOPE.into(),
        Service::Files => ONEDRIVE_EDIT_SCOPE.into(),
        Service::Mail => mail_scope_for(true, true, true),
    }
}

/// The scope set that links `services` with one page ("Link everything at once").
pub fn everything_scopes(services: &[Service]) -> String {
    one_sign_in::together(services.iter().map(|s| everything_of(*s)))
}

/// Whether a sign-in may do all of [`everything_scopes`] in `service`. Microsoft's page is a yes or a no to
/// the whole of it. An answer that doesn't say is taken at its word, as a link of one service takes it.
pub fn holds(granted: Option<&str>, service: Service) -> bool {
    granted.is_none_or(|g| {
        everything_of(service)
            .split_ascii_whitespace()
            // The calendar's `MailboxSettings.Read` only brings the names of its categories.
            .filter(|s| !matches!(*s, "offline_access" | "User.Read" | "MailboxSettings.Read"))
            .all(|s| scope_grants(g, s))
    })
}

/// The part of `whole` that `service` keeps, as [`crate::google::part_for`]. Microsoft lets one refresh
/// token renew a pass for any of the permissions it was given for.
pub fn part_for(whole: &Token, service: Service) -> Token {
    Token {
        scope: Some(everything_of(service)),
        expiry: 0,
        part: true,
        ..whole.clone()
    }
}

/// The stored OAuth token blob (one keychain entry, JSON). `expiry` is Unix seconds. The
/// bearer/refresh values are [`Secret`], so the derived `Debug` can never print them.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Token {
    pub access_token: Secret,
    #[serde(default)]
    pub refresh_token: Option<Secret>,
    pub expiry: i64,
    #[serde(default)]
    pub scope: Option<String>,
    /// One service's part of a sign-in that opens several ([`part_for`]): its refresh token is worth more
    /// than its `scope` says.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub part: bool,
}

/// Whether a token's granted scopes hold `permission` (`Calendars.ReadWrite`). Microsoft writes a
/// granted permission bare or with Graph's address in front, and doesn't promise its casing. Compared
/// whole, so `Calendars.ReadWrite.Shared` is never `Calendars.ReadWrite`.
pub fn scope_grants(scopes: &str, permission: &str) -> bool {
    scopes.split_ascii_whitespace().any(|s| {
        let bare = s
            .rsplit_once("://")
            .and_then(|(_, rest)| rest.split_once('/'))
            .map_or(s, |(_, name)| name);
        bare.eq_ignore_ascii_case(permission)
    })
}

/// The scopes the token saved under `token_key` was granted, or `None` when there is no token.
pub fn token_scope(token_key: &str) -> Result<Option<String>> {
    if secrets::get_microsoft_token_for(token_key)?.is_none() {
        return Ok(None);
    }
    Ok(load_token(token_key)?.scope)
}

/// True once the user has pasted a Microsoft client id (the public client — no secret).
pub fn has_client() -> Result<bool> {
    Ok(secrets::get_microsoft_client_id()?.is_some())
}

fn client_id() -> Result<String> {
    secrets::get_microsoft_client_id()?
        .ok_or_else(|| Error::Other("Add your Microsoft client ID in Settings first.".into()))
}

/// The client of everything PM only reads at Microsoft. What signs in or changes something takes
/// [`new_client`] instead.
static READS: Shared = Shared::new();

/// Send one read, built by `build`.
async fn read(
    build: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder,
) -> Result<reqwest::Response> {
    let build = &build;
    READS
        .read(|client| async move { Ok(build(&client).send().await?) })
        .await
}

/// Run the OAuth consent flow and RETURN the token without persisting it: open the browser to
/// Microsoft's consent screen for `scope`, catch the loopback redirect, and exchange the code. The
/// caller chooses which keychain key to store it under — for a OneDrive account that key is derived
/// from the account the token grants (known only after a follow-up `/me` call), so persisting is the
/// caller's job. `success_label` names the connected product on the browser success page. While it
/// waits, `app`'s window offers the page's link, for another browser ([`oauth_loopback::open_sign_in`]).
pub async fn run_consent(app: &AppHandle, scope: &str, success_label: &str) -> Result<Token> {
    let client_id = client_id()?;
    let (verifier, challenge) = oauth_loopback::pkce()?;
    let state = oauth_loopback::random_token(16)?;

    // Bind the loopback listener first so the port is known before we build the URL. Bind 127.0.0.1
    // (not "localhost") and use it verbatim as the redirect host, so there is no DNS/IPv6 ambiguity
    // about which address the browser connects back to (RFC 8252 §7.3). The user's app registration
    // must list `http://127.0.0.1` as a redirect URI (Entra ignores the dynamic port for native
    // loopback clients).
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| Error::Other(format!("Could not start the local sign-in server: {e}")))?;
    let port = listener.local_addr()?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}");

    let auth_url = build_auth_url(&client_id, &redirect_uri, &challenge, &state, scope)?;
    let shown = oauth_loopback::open_sign_in(app, "Microsoft", success_label, &auth_url);

    // Wait for Microsoft to redirect back with the code (blocking accept, off-runtime).
    let expected_state = state.clone();
    let label = success_label.to_string();
    let stopped = shown.stopped();
    let code = tokio::task::spawn_blocking(move || {
        oauth_loopback::wait_for_redirect(listener, &expected_state, "Microsoft", &label, &stopped)
    })
    .await
    .map_err(|e| Error::Other(format!("sign-in task panicked: {e}")))??;
    // The browser is back: its link has done its job.
    drop(shown);

    let token = exchange_code(&client_id, &code, &redirect_uri, &verifier).await?;
    if token.refresh_token.is_none() {
        // Without offline access we can't refresh; tell the user how to fix it.
        return Err(Error::Other(
            "Microsoft didn't grant offline access. Disconnect and reconnect, and make sure the \
             consent included staying signed in."
                .into(),
        ));
    }
    Ok(token)
}

/// GET a Microsoft Graph URL as JSON, authorised with the token under `token_key`. Refreshes the
/// access token first if it's near expiry, retries once after a refresh on 401, and honours one
/// `Retry-After` on a 429 throttle. Never touches the DB, so callers hold no lock across it (rule #4).
pub async fn authorized_get(token_key: &str, url: &str) -> Result<serde_json::Value> {
    let resp = authorized_send(token_key, url).await?;
    crate::google::note_the_clock(resp.headers());
    json_or_err(resp).await
}

/// The start of a download that may take hours, from the byte `from` on, or an error when Microsoft would
/// begin again at the first. `url` is one Graph named for it: it lets in whoever has it, so PM sends no
/// sign-in there. Whoever reads the answer notices when nothing comes any more.
pub async fn get_from(url: &str, from: u64) -> Result<reqwest::Response> {
    const LONGEST: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);
    let resp = read(|client| {
        let request = client.get(url).timeout(LONGEST);
        match from {
            0 => request,
            _ => request.header(reqwest::header::RANGE, format!("bytes={from}-")),
        }
    })
    .await?;
    let status = resp.status();
    if !status.is_success() {
        return Err(Error::Other(format!("OneDrive download failed ({status})")));
    }
    if from > 0 && status != reqwest::StatusCode::PARTIAL_CONTENT {
        return Err(Error::Other(
            "OneDrive can't go on with that download.".into(),
        ));
    }
    Ok(resp)
}

/// As [`authorized_get`], but returns the raw response BYTES — for OneDrive file content downloads,
/// whose bodies are not JSON. Caps the body at `max_bytes` so a huge file can't balloon memory. The
/// `/content` endpoint 302-redirects to a short-lived pre-authenticated download URL on another host;
/// reqwest follows the redirect and (correctly) drops the bearer for the cross-host hop.
pub async fn authorized_get_bytes(token_key: &str, url: &str, max_bytes: usize) -> Result<Vec<u8>> {
    let resp = authorized_send(token_key, url).await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = crate::error::truncate_detail(&resp.text().await.unwrap_or_default());
        return Err(Error::Other(format!(
            "Microsoft Graph request failed ({status}): {detail}"
        )));
    }
    read_capped_bytes(resp, max_bytes).await
}

/// The most bytes [`authorized_read`] takes of one answer.
const MOST_READ: usize = 24 * 1024 * 1024;
/// And [`authorized_read_file`], which gets a file as letters, a third larger than it is.
const MOST_FILE: usize = 72 * 1024 * 1024;
const READ_WAIT: std::time::Duration = std::time::Duration::from_secs(30);
const FILE_WAIT: std::time::Duration = std::time::Duration::from_secs(600);

/// What Graph answered to a read, whatever the status.
pub struct GraphReply {
    pub status: u16,
    /// Somebody's own words, a refusal's too: it never goes into an error or a log.
    pub body: String,
    /// How many seconds Graph asks to wait.
    pub retry_after: Option<u64>,
}

/// GET a Graph address with the token under `token_key` and `Prefer` headers, and hand back the status
/// and the body whatever the status: for answers that are somebody's own words, where the caller says a
/// refusal in fixed words of its own. An address that isn't Graph's is refused, not asked without the
/// sign-in. A 429 is handed back at once. Refreshes as [`authorized_get`] does.
pub async fn authorized_read(token_key: &str, url: &str, prefer: &[&str]) -> Result<GraphReply> {
    read_within(token_key, url, prefer, READ_WAIT, MOST_READ).await
}

/// [`authorized_read`] for a whole file, which is larger and may take minutes on a slow line.
pub async fn authorized_read_file(
    token_key: &str,
    url: &str,
    prefer: &[&str],
) -> Result<GraphReply> {
    read_within(token_key, url, prefer, FILE_WAIT, MOST_FILE).await
}

async fn read_within(
    token_key: &str,
    url: &str,
    prefer: &[&str],
    wait: std::time::Duration,
    most: usize,
) -> Result<GraphReply> {
    only_graph(url)?;
    let client_id = client_id()?;
    let mut token = load_token(token_key)?;
    if token.expiry <= oauth_loopback::now_unix() + 60 {
        token = do_refresh(&client_id, token_key, false).await?;
    }
    let reply = say_get(&token, url, prefer, wait, most).await?;
    if reply.status != 401 {
        return Ok(reply);
    }
    token = do_refresh(&client_id, token_key, true).await?;
    say_get(&token, url, prefer, wait, most).await
}

/// A picture Graph has, asked for as [`authorized_read`] asks: the status, and the file where there is one.
pub async fn authorized_read_picture(
    token_key: &str,
    url: &str,
    prefer: &[&str],
    most: usize,
) -> Result<(u16, Vec<u8>)> {
    only_graph(url)?;
    let client_id = client_id()?;
    let mut token = load_token(token_key)?;
    if token.expiry <= oauth_loopback::now_unix() + 60 {
        token = do_refresh(&client_id, token_key, false).await?;
    }
    let ask = |client: &reqwest::Client, token: &Token| {
        client
            .get(url)
            .timeout(READ_WAIT)
            .header("Prefer", prefer.join(", "))
            .bearer_auth(token.access_token.expose())
    };
    let mut resp = read(|client| ask(client, &token)).await?;
    if resp.status().as_u16() == 401 {
        token = do_refresh(&client_id, token_key, true).await?;
        resp = read(|client| ask(client, &token)).await?;
    }
    let status = resp.status().as_u16();
    let file = match status {
        200 => read_capped_bytes(resp, most).await?,
        _ => Vec::new(),
    };
    Ok((status, file))
}

/// [`authorized_read`] with a token in hand, right after a consent and before it is saved.
pub async fn read_with_token(token: &Token, url: &str, prefer: &[&str]) -> Result<GraphReply> {
    say_get(token, url, prefer, READ_WAIT, MOST_READ).await
}

/// The one way every read of [`GraphReply`] goes out.
async fn say_get(
    token: &Token,
    url: &str,
    prefer: &[&str],
    wait: std::time::Duration,
    most: usize,
) -> Result<GraphReply> {
    only_graph(url)?;
    let resp = read(|client| {
        let request = client
            .get(url)
            .timeout(wait)
            .bearer_auth(token.access_token.expose());
        match prefer.is_empty() {
            true => request,
            false => request.header("Prefer", prefer.join(", ")),
        }
    })
    .await?;
    let status = resp.status().as_u16();
    let retry_after = asked_to_wait(&resp);
    let body = read_capped_bytes(resp, most).await.map_err(|e| match e {
        Error::Http(e) => Error::Http(e),
        _ => Error::Other("Microsoft's answer was too large to read.".into()),
    })?;
    Ok(GraphReply {
        status,
        body: String::from_utf8_lossy(&body).into_owned(),
        retry_after,
    })
}

fn asked_to_wait(resp: &reqwest::Response) -> Option<u64> {
    let said = resp.headers().get(reqwest::header::RETRY_AFTER)?;
    said.to_str().ok()?.trim().parse().ok()
}

/// What filing can ask of an Outlook mailbox, and all it can ask. None of them deletes, and the sign-in they
/// need would allow that, so a caller gives no address and no method.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FilingStep<'a> {
    /// In which folder a mail lies.
    LiesIn {
        mail: &'a str,
    },
    Move {
        mail: &'a str,
        to: &'a str,
    },
    Mark {
        mail: &'a str,
        read: bool,
    },
    /// Make a folder, in another one or beside the inbox.
    NewFolder {
        inside: Option<&'a str>,
        name: &'a str,
    },
}

/// The most steps Graph takes in one go.
pub const STEPS_AT_ONCE: usize = 20;
const STEPS_WAIT: std::time::Duration = std::time::Duration::from_secs(90);
/// The ids that stay when a mail is moved.
const LASTING: &str = "IdType=\"ImmutableId\"";

impl FilingStep<'_> {
    /// How it is asked, where, and with what. `None` for a name that would make another question of it.
    fn asked(&self) -> Option<(reqwest::Method, String, Option<serde_json::Value>)> {
        use reqwest::Method;
        use serde_json::json;
        Some(match *self {
            FilingStep::LiesIn { mail } => (
                Method::GET,
                format!(
                    "{}?$select=id,parentFolderId",
                    me_address(&["messages", mail], &[])?
                ),
                None,
            ),
            FilingStep::Move { mail, to } => {
                // Where Exchange keeps what was deleted for good: the one folder a mail could be lost in.
                if to.is_empty() || to.to_ascii_lowercase().starts_with("recoverableitems") {
                    return None;
                }
                (
                    Method::POST,
                    me_address(&["messages", mail, "move"], &[])?,
                    Some(json!({ "destinationId": to })),
                )
            }
            FilingStep::Mark { mail, read } => (
                Method::PATCH,
                me_address(&["messages", mail], &[])?,
                Some(json!({ "isRead": read })),
            ),
            FilingStep::NewFolder { inside, name } => (
                Method::POST,
                match inside {
                    Some(id) => me_address(&["mailFolders", id, "childFolders"], &[])?,
                    None => me_address(&["mailFolders"], &[])?,
                },
                Some(json!({ "displayName": name })),
            ),
        })
    }
}

/// Several steps as one question. Each has to say for itself which ids it means.
fn steps_together(steps: &[FilingStep<'_>]) -> Option<serde_json::Value> {
    let asked: Option<Vec<serde_json::Value>> = steps
        .iter()
        .enumerate()
        .map(|(n, step)| {
            let (method, url, body) = step.asked()?;
            let mut one = serde_json::json!({
                "id": n.to_string(),
                "method": method.as_str(),
                "url": url.strip_prefix(GRAPH_API)?,
                "headers": { "Prefer": LASTING },
            });
            if let Some(body) = body {
                one["headers"]["Content-Type"] = "application/json".into();
                one["body"] = body;
            }
            Some(one)
        })
        .collect();
    Some(serde_json::json!({ "requests": asked? }))
}

/// What Graph answered to each of `count` steps, in their order: it answers in the order they are done. One
/// it says nothing of counts as not done, as when it is too busy.
fn answers_apart(body: &str, count: usize) -> Option<Vec<GraphReply>> {
    #[derive(Deserialize)]
    struct All {
        responses: Vec<One>,
    }
    #[derive(Deserialize)]
    struct One {
        id: String,
        status: u16,
        #[serde(default)]
        headers: std::collections::HashMap<String, serde_json::Value>,
        #[serde(default)]
        body: serde_json::Value,
    }
    let all: All = serde_json::from_str(body).ok()?;
    let mut out: Vec<GraphReply> = (0..count)
        .map(|_| GraphReply {
            status: 503,
            body: String::new(),
            retry_after: None,
        })
        .collect();
    for one in all.responses {
        let Some(at) = one.id.parse().ok().and_then(|n: usize| out.get_mut(n)) else {
            continue;
        };
        let wait = one
            .headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("retry-after"))
            .and_then(|(_, v)| match v {
                serde_json::Value::String(s) => s.trim().parse().ok(),
                v => v.as_u64(),
            });
        *at = GraphReply {
            status: one.status,
            body: match one.body {
                serde_json::Value::Null => String::new(),
                body => body.to_string(),
            },
            retry_after: wait,
        };
    }
    Some(out)
}

/// Do up to [`STEPS_AT_ONCE`] steps with the token under `token_key`, and say what Graph answered to each, in
/// their order. One may be done and the next refused. When Graph refuses them all with one answer, each has
/// that one. Said again only after a 401, or a 429 with a short wait, when Microsoft did nothing with it.
pub async fn authorized_filing(
    token_key: &str,
    steps: &[FilingStep<'_>],
) -> Result<Vec<GraphReply>> {
    let odd = || Error::Other("PM couldn't ask Outlook.".into());
    if steps.is_empty() || steps.len() > STEPS_AT_ONCE {
        return Err(odd());
    }
    let (method, url, body) = match steps {
        [one] => one.asked().ok_or_else(odd)?,
        many => (
            reqwest::Method::POST,
            format!("{GRAPH_API}/$batch"),
            Some(steps_together(many).ok_or_else(odd)?),
        ),
    };
    let policy = crate::google::SendPolicy::INTERACTIVE;
    let resp = changing_request(&new_client()?, token_key, policy, &url, |client, bearer| {
        let request = client
            .request(method.clone(), &url)
            .timeout(STEPS_WAIT)
            .bearer_auth(bearer)
            .header("Prefer", LASTING);
        match &body {
            Some(body) => request.json(body),
            None => request,
        }
    })
    .await?;
    let (status, retry_after) = (resp.status().as_u16(), asked_to_wait(&resp));
    // A mail that was moved comes back whole.
    let body = read_capped_bytes(resp, MOST_FILE).await?;
    let body = String::from_utf8_lossy(&body).into_owned();
    if steps.len() > 1 && status == 200 {
        return answers_apart(&body, steps.len()).ok_or_else(odd);
    }
    Ok(steps
        .iter()
        .map(|_| GraphReply {
            status,
            body: body.clone(),
            retry_after,
        })
        .collect())
}

/// Send a whole mail, in base64, with the token under `token_key`: the one thing PM ever asks Graph's
/// `sendMail`. Said again only after a 401, when Microsoft did nothing with it. A [`Error::Http`] whose
/// connection was made may have been sent.
pub async fn authorized_send_mail(token_key: &str, mail: String) -> Result<GraphReply> {
    let client_id = client_id()?;
    let mut token = load_token(token_key)?;
    if token.expiry <= oauth_loopback::now_unix() + 60 {
        token = do_refresh(&client_id, token_key, false).await?;
    }
    let say = |token: Token, mail: String| async move {
        let resp = new_client()?
            .post(format!("{GRAPH_API}/me/sendMail"))
            .timeout(FILE_WAIT)
            .bearer_auth(token.access_token.expose())
            .header(reqwest::header::CONTENT_TYPE, "text/plain")
            .body(mail)
            .send()
            .await?;
        let status = resp.status().as_u16();
        // The status says it all; words that don't come through change nothing about it.
        let body = read_capped_bytes(resp, MOST_READ).await.unwrap_or_default();
        Ok::<_, Error>(GraphReply {
            status,
            body: String::from_utf8_lossy(&body).into_owned(),
            retry_after: None,
        })
    };
    let reply = say(token, mail.clone()).await?;
    if reply.status != 401 {
        return Ok(reply);
    }
    token = do_refresh(&client_id, token_key, true).await?;
    say(token, mail).await
}

/// A change of the rules that run in the person's inbox at Outlook.
#[derive(Debug, Clone, Copy)]
pub enum RuleChange<'a> {
    Make(&'a serde_json::Value),
    /// By its id.
    Delete(&'a str),
}

/// Make or delete one of the inbox's rules, with the token under `token_key`. The address isn't the caller's
/// to choose: this sign-in opens the mailbox's other settings too. Said again only after a 401, when
/// Microsoft did nothing with it.
pub async fn authorized_rules(token_key: &str, change: RuleChange<'_>) -> Result<GraphReply> {
    let mut steps = vec!["mailFolders", "inbox", "messageRules"];
    if let RuleChange::Delete(id) = change {
        steps.push(id);
    }
    let url = me_address(&steps, &[])
        .ok_or_else(|| Error::Other("That isn't one of Outlook's rules.".into()))?;
    let client_id = client_id()?;
    let mut token = load_token(token_key)?;
    if token.expiry <= oauth_loopback::now_unix() + 60 {
        token = do_refresh(&client_id, token_key, false).await?;
    }
    let mut again = true;
    loop {
        let client = new_client()?;
        let request = match change {
            RuleChange::Make(rule) => client.post(&url).json(rule),
            RuleChange::Delete(_) => client.delete(&url),
        };
        let resp = request
            .timeout(READ_WAIT)
            .bearer_auth(token.access_token.expose())
            .send()
            .await?;
        let status = resp.status().as_u16();
        if status == 401 && again {
            again = false;
            token = do_refresh(&client_id, token_key, true).await?;
            continue;
        }
        let body = read_capped_bytes(resp, MOST_READ).await?;
        return Ok(GraphReply {
            status,
            body: String::from_utf8_lossy(&body).into_owned(),
            retry_after: None,
        });
    }
}

/// `<Graph>/me/<steps>?<query>`. Every id is one step, whatever is in it. `None` for a step that would be
/// passed over and so ask another question.
pub fn me_address(steps: &[&str], query: &[(&str, &str)]) -> Option<String> {
    if steps.iter().any(|s| matches!(*s, "" | "." | "..")) {
        return None;
    }
    let mut url = reqwest::Url::parse(GRAPH_API).ok()?;
    url.path_segments_mut().ok()?.push("me").extend(steps);
    if !query.is_empty() {
        url.query_pairs_mut().extend_pairs(query);
    }
    Some(url.into())
}

fn only_graph(url: &str) -> Result<()> {
    if is_graph_url(url) {
        return Ok(());
    }
    Err(Error::Other(
        "Microsoft named an address PM doesn't ask.".into(),
    ))
}

/// Whether the scopes Microsoft granted hold `wanted` (`Mail.Read`). It names them with or without
/// Graph's address in front, and in any case.
pub fn scope_set_has(granted: &str, wanted: &str) -> bool {
    granted.split_whitespace().any(|s| {
        s.rsplit('/')
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case(wanted))
    })
}

/// One-shot authorised JSON GET using an IN-HAND token (not yet persisted) — used right after consent
/// to learn which account a fresh token grants (`/me`), before it is saved under that account's key.
/// No refresh (the token is seconds old).
pub async fn get_json_with_token(token: &Token, url: &str) -> Result<serde_json::Value> {
    let resp = read(|client| client.get(url).bearer_auth(token.access_token.expose())).await?;
    json_or_err(resp).await
}

/// The account a fresh token grants (email + display name), via Graph `/me`. Personal accounts often
/// expose only `userPrincipalName`, so fall back to it when `mail` is absent; the email carries no
/// `:`, so it splits cleanly as the OneDrive source-id account segment.
pub async fn me(token: &Token) -> Result<(String, String)> {
    let v = get_json_with_token(
        token,
        &format!("{GRAPH_API}/me?$select=displayName,mail,userPrincipalName"),
    )
    .await?;
    let email = v
        .get("mail")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            v.get("userPrincipalName")
                .and_then(serde_json::Value::as_str)
        })
        .ok_or_else(|| Error::Other("Microsoft didn't return the account email.".into()))?
        .to_string();
    let name = v
        .get("displayName")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(&email)
        .to_string();
    Ok((email, name))
}

/// Whether `url` is one PM may attach an account bearer to: https, no userinfo, and an EXACT
/// (case-insensitive) match on an allow-listed Graph service root ([`GRAPH_HOSTS`]). Exact host
/// equality, never a `.microsoft.com` suffix test — a suffix rule admits every Microsoft-hosted
/// subdomain, including user-content ones like `*.sharepoint.com`'s siblings.
///
/// This exists because six call sites (OneDrive delta/children/picker, Outlook calendar list and
/// `calendarView`) follow an absolute `@odata.nextLink` / `@odata.deltaLink` that came out of a
/// provider response BODY, i.e. data, not configuration.
pub(crate) fn is_graph_url(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.username().is_empty()
            && u.password().is_none()
            && u.host_str()
                .is_some_and(|h| GRAPH_HOSTS.iter().any(|g| h.eq_ignore_ascii_case(g)))
    })
}

/// Shared authorised GET: proactive refresh a minute before expiry, a single 401-retry-after-refresh
/// (the backstop for a token revoked or expired early), and a single bounded `Retry-After` retry on a
/// 429 throttle (Graph throttles initial enumerations harder than Drive). Returns the raw response so
/// the caller can decode it as JSON or bytes.
///
/// The bearer is attached only for an allow-listed Graph host. An unexpected host is followed
/// WITHOUT it rather than refused outright, so a surprise Microsoft CDN degrades sync instead of
/// breaking it; the account then flags `error` on the inevitable 401 rather than silently shipping
/// a `Files.Read`-scoped token to whoever the response body named. Note the gate applies to the
/// INITIAL URL only — reqwest already strips `Authorization` across a cross-host redirect, which is
/// exactly what keeps the `/content` 302 to `*.sharepoint.com` / `*.files.1drv.com` both working
/// and safe, so redirect policy must not be touched here.
async fn authorized_send(token_key: &str, url: &str) -> Result<reqwest::Response> {
    if !is_graph_url(url) {
        // Skips `load_token`/`do_refresh` entirely: a poisoned link costs no keychain read and
        // can never trigger a refresh. Still DB-free, so rule #4 is unaffected.
        eprintln!("microsoft: following a non-Graph link unauthenticated");
        return read(|client| client.get(url)).await;
    }
    let client_id = client_id()?;
    let mut token = load_token(token_key)?;

    // Lock-free fast path; `do_refresh` re-checks expiry under the per-key lock before any network call.
    if token.expiry <= oauth_loopback::now_unix() + 60 {
        token = do_refresh(&client_id, token_key, false).await?;
    }

    let ask = |token: &Token| {
        let bearer = token.access_token.clone();
        read(move |client| client.get(url).bearer_auth(bearer.expose()))
    };
    let mut resp = ask(&token).await?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        token = do_refresh(&client_id, token_key, true).await?;
        resp = ask(&token).await?;
    }
    if resp.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        let wait = resp
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(2)
            .min(60);
        tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
        resp = ask(&token).await?;
    }
    Ok(resp)
}

/// Send one request of a calendar edit, built by `build` ([`changing_request`]). Only the calendar write
/// commands may name it (`scripts/check-calendar-write-fence.mjs`, I-22).
pub(crate) async fn calendar_request<F>(
    client: &reqwest::Client,
    token_key: &str,
    policy: crate::google::SendPolicy,
    url: &str,
    build: F,
) -> Result<reqwest::Response>
where
    F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
{
    changing_request(client, token_key, policy, url, build).await
}

/// Send one request of an edit of a file in OneDrive, built by `build` ([`changing_request`]). Only
/// `connected_edit::onedrive_io` may name it (`scripts/check-document-write-fence.mjs`, I-43).
pub(crate) async fn file_request<F>(
    client: &reqwest::Client,
    token_key: &str,
    policy: crate::google::SendPolicy,
    url: &str,
    build: F,
) -> Result<reqwest::Response>
where
    F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
{
    changing_request(client, token_key, policy, url, build).await
}

/// The Graph counterpart of `google::authorized_send_with`, with its promise about errors. Every error but
/// an [`Error::Http`] comes from getting or renewing the token, before the request was built or after Graph
/// answered it 401 or 429, so none of them went with a request Graph applied.
///
/// The one function here that can send anything but a GET to an address it is given, and private for that: each
/// use of it has a name of its own above, which a fence script or a test holds to one caller. `url` is what `build` will ask for: an
/// address that isn't Graph's own is refused rather than sent without the sign-in, since `url` may be a page
/// link out of an answer.
async fn changing_request<F>(
    client: &reqwest::Client,
    token_key: &str,
    policy: crate::google::SendPolicy,
    url: &str,
    build: F,
) -> Result<reqwest::Response>
where
    F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
{
    if !is_graph_url(url) {
        return Err(Error::Other(
            "Microsoft sent PM to an address that isn't its own, so PM stopped.".into(),
        ));
    }
    let client_id = client_id()?;
    let mut token = load_token(token_key)?;
    if token.expiry <= oauth_loopback::now_unix() + 60 {
        token = do_refresh(&client_id, token_key, false).await?;
    }
    let mut resp = build(client, token.access_token.expose()).send().await?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        token = do_refresh(&client_id, token_key, true).await?;
        resp = build(client, token.access_token.expose()).send().await?;
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(Error::Reauth(
                "Your Microsoft session has expired — reconnect the account in Settings → \
                 Connectors."
                    .into(),
            ));
        }
    }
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
        resp = build(client, token.access_token.expose()).send().await?;
    }
    Ok(resp)
}

/// The scopes recorded with the sign-in under `token_key`, with no network. The outer `None` is no
/// sign-in, or one PM can't read.
pub fn stored_scope(token_key: &str) -> Option<Option<String>> {
    load_token(token_key).ok().map(|token| token.scope)
}

/// Read a response body into bytes, but never buffer more than `max` — a huge OneDrive file must not
/// be able to balloon memory.
async fn read_capped_bytes(resp: reqwest::Response, max: usize) -> Result<Vec<u8>> {
    use futures_util::StreamExt;
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        if buf.len() + chunk.len() > max {
            return Err(Error::Other(
                "That OneDrive file is too large to index.".into(),
            ));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

async fn json_or_err(resp: reqwest::Response) -> Result<serde_json::Value> {
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = crate::error::truncate_detail(&resp.text().await.unwrap_or_default());
        return Err(Error::Other(format!(
            "Microsoft Graph request failed ({status}): {detail}"
        )));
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
    code: &str,
    redirect_uri: &str,
    verifier: &str,
) -> Result<Token> {
    // Public client: NO client_secret.
    let params = [
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("client_id", client_id),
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
/// Microsoft doesn't return a new one, and re-persists the blob. Public client — no secret.
///
/// Serialized per key by the shared [`oauth_loopback::refresh_lock`], reloading the blob *under* the
/// lock. This matters more for Microsoft than Google: Entra ROTATES the refresh token on every use, so
/// two concurrent refreshes racing would have the loser post an already-invalidated refresh token and
/// wedge the account. Reloading under the lock means the loser refreshes from the winner's freshly
/// persisted (rotated) token instead. `force = false` (proactive) returns early when the reloaded token
/// is already fresh; `force = true` (reactive 401) always refreshes (the token may be revoked).
async fn do_refresh(client_id: &str, token_key: &str, force: bool) -> Result<Token> {
    let _guard = oauth_loopback::refresh_lock(token_key).await;
    let current = load_token(token_key)?;
    if !force && current.expiry > oauth_loopback::now_unix() + 60 {
        return Ok(current);
    }
    let refresh = current.refresh_token.clone().ok_or_else(|| {
        Error::Reauth("Microsoft session expired — reconnect in Settings.".into())
    })?;
    let base = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh.expose()),
        ("client_id", client_id),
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
    // What was granted stands when Microsoft's answer doesn't repeat it: the scope says whether
    // editing is on (`calendar_editing`), and a refresh never takes a permission away.
    token.scope = one_sign_in::scope_after_renewal(current.part, current.scope, token.scope);
    token.part = current.part;
    if !replace_token(token_key, &token)? {
        // Disconnected while Microsoft was answering: the sign-in stays gone.
        return Err(not_connected());
    }
    Ok(token)
}

/// A refresh the token endpoint refused, as in `google.rs`: 400 and 401 can only be fixed by signing in
/// again, so they're [`Error::Reauth`]; anything else is a plain failure worth retrying later. The text is
/// the one every refresh failure has always shown.
fn refresh_failure(status: reqwest::StatusCode, detail: &str) -> Error {
    let message = format!("Microsoft sign-in failed ({status}): {detail}");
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
            "Microsoft sign-in failed ({status}): {detail}"
        )));
    }
    let t: TokenResponse = resp.json().await?;
    Ok(Token {
        access_token: Secret::from(t.access_token),
        refresh_token: t.refresh_token.map(Secret::from),
        expiry: oauth_loopback::now_unix() + t.expires_in.unwrap_or(3600),
        scope: t.scope,
        part: false,
    })
}

fn not_connected() -> Error {
    Error::Reauth("Not connected to Microsoft. Connect in Settings.".into())
}

/// The stored token. No token, or one PM can't read, is a sign-in to redo ([`Error::Reauth`]).
fn load_token(token_key: &str) -> Result<Token> {
    let raw = secrets::get_microsoft_token_for(token_key)?.ok_or_else(not_connected)?;
    serde_json::from_str(raw.expose())
        .map_err(|e| Error::Reauth(format!("stored Microsoft token unreadable: {e}")))
}

/// Fails as not connected once no sign-in is saved under `token_key`: what a connect asks before it
/// writes the row, when the network was waited on since the save.
pub(crate) fn require_sign_in(token_key: &str) -> Result<()> {
    load_token(token_key).map(drop)
}

/// Persist a token blob under its account keychain key. A consent's token is saved under the key's
/// refresh lock: through [`save_consented_token`], or by a caller that already holds the lock to make
/// the save and the account's row one step (the OneDrive connect).
pub(crate) fn save_token(token_key: &str, token: &Token) -> Result<()> {
    secrets::set_microsoft_token_for(token_key, &token_json(token)?)
}

/// [`save_token`] for a refreshed token: it writes only while one is still saved there, and says
/// `false` when it isn't. Not every disconnect takes the refresh lock, so a plain save could put
/// back a sign-in that was removed meanwhile.
fn replace_token(token_key: &str, token: &Token) -> Result<bool> {
    secrets::replace_microsoft_token_for(token_key, &token_json(token)?)
}

fn token_json(token: &Token) -> Result<String> {
    serde_json::to_string(token).map_err(|e| Error::Other(e.to_string()))
}

/// Save a token a consent just returned, under the key's refresh lock (as
/// `google::save_consented_token`). A refresh already running for the key loaded the OLD blob and
/// saves over it when its round-trip ends, so a consent saved outside the lock could be overwritten
/// by a refreshed copy of the sign-in it replaced. Public so a connect command can save the token
/// returned by [`run_consent`] once it knows which account it belongs to.
pub async fn save_consented_token(token_key: &str, token: &Token) -> Result<()> {
    let _guard = oauth_loopback::refresh_lock(token_key).await;
    save_token(token_key, token)
}

// --- auth URL (PKCE + loopback machinery live in `crate::oauth_loopback`) ---

/// Build Microsoft's consent URL. `offline_access` (carried in `scope`) yields the refresh token;
/// `prompt=select_account` lets the user pick which Microsoft account (so a second account can be
/// added). Pure, so it's unit-tested.
pub fn build_auth_url(
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    scope: &str,
) -> Result<String> {
    let url = reqwest::Url::parse_with_params(
        AUTH_ENDPOINT,
        &[
            ("client_id", client_id),
            ("redirect_uri", redirect_uri),
            ("response_type", "code"),
            ("scope", scope),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
            ("state", state),
            ("response_mode", "query"),
            ("prompt", "select_account"),
        ],
    )
    .map_err(|e| Error::Other(format!("could not build auth URL: {e}")))?;
    Ok(url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_download_goes_on_from_where_it_was_or_not_at_all() {
        use crate::direct_test_support::{serve, Reply};
        let (at, seen) = serve(vec![
            Reply::Http(200, "all".into()),
            Reply::Http(206, "l".into()),
            Reply::Http(200, "all".into()),
            Reply::Http(404, "{}".into()),
        ]);
        assert!(get_from(&at, 0).await.is_ok());
        assert!(get_from(&at, 2).await.is_ok());
        assert!(get_from(&at, 2).await.is_err(), "it began again");
        let gone = get_from(&at, 0).await.unwrap_err().to_string();
        assert!(gone.contains("(404"), "{gone}");
        let sent = seen.lock().unwrap().clone();
        assert_eq!(sent[0].header("range"), None);
        assert_eq!(sent[1].header("range"), Some("bytes=2-"));
        assert_eq!(sent[1].header("authorization"), None);
    }

    #[test]
    fn auth_url_carries_pkce_offline_scope_and_no_secret() {
        let url = build_auth_url(
            "client-123",
            "http://127.0.0.1:54321",
            "chal",
            "state-abc",
            ONEDRIVE_SCOPE,
        )
        .unwrap();
        assert!(url.starts_with(AUTH_ENDPOINT));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("response_type=code"));
        assert!(url.contains("prompt=select_account"));
        // Read-only Files scope + offline_access (URL-encoded space is `+`).
        assert!(url.contains("Files.Read"));
        assert!(url.contains("offline_access"));
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A54321"));
        assert!(url.contains("state=state-abc"));
        // Public client — a secret must never appear in the authorize URL.
        assert!(!url.contains("client_secret"));
    }

    #[test]
    fn everything_is_asked_once_and_kept_in_parts() {
        use Service::*;
        let services = [Calendar, Contacts, Files, Mail];
        let all = everything_scopes(&services);
        assert_eq!(
            all,
            "Calendars.ReadWrite MailboxSettings.Read offline_access User.Read Contacts.Read \
             Files.ReadWrite Mail.ReadWrite Mail.Send MailboxSettings.ReadWrite"
        );
        let whole = Token {
            access_token: Secret::from("pass".to_string()),
            refresh_token: Some(Secret::from("refresh".to_string())),
            expiry: i64::MAX,
            scope: Some(all.clone()),
            part: false,
        };
        for service in services {
            assert!(holds(Some(&all), service) && holds(None, service));
            assert!(!holds(Some("User.Read"), service));
            let part = part_for(&whole, service);
            assert!(part.part && part.expiry == 0);
            for other in services {
                assert_eq!(holds(part.scope.as_deref(), other), other == service);
            }
        }
        // PM never asks to change contacts.
        assert!(!all.contains("Contacts.ReadWrite"));
        // Editing works without the names of the categories.
        assert!(holds(Some("Calendars.ReadWrite"), Calendar));
        assert!(!holds(Some("Calendars.Read"), Calendar));
        // As Microsoft writes them.
        assert!(holds(
            Some("https://graph.microsoft.com/files.readwrite"),
            Files
        ));
    }

    /// A refused refresh reads as before, and is `Reauth` only when signing in again is the way out.
    #[test]
    fn a_refused_refresh_asks_for_a_new_sign_in_only_when_that_helps() {
        use reqwest::StatusCode;
        let bad = refresh_failure(StatusCode::BAD_REQUEST, "invalid_grant");
        assert!(matches!(bad, Error::Reauth(_)));
        assert_eq!(
            bad.to_string(),
            "Microsoft sign-in failed (400 Bad Request): invalid_grant"
        );
        assert!(matches!(
            refresh_failure(StatusCode::UNAUTHORIZED, ""),
            Error::Reauth(_)
        ));
        assert!(matches!(
            refresh_failure(StatusCode::SERVICE_UNAVAILABLE, "try later"),
            Error::Other(_)
        ));
        assert!(matches!(not_connected(), Error::Reauth(_)));
    }

    /// Connecting never asks for the write permission, and a token holding only the read one, or a
    /// longer name that starts the same, never counts as able to write.
    #[test]
    fn only_the_whole_write_permission_counts() {
        let holds = |scopes: &str| scope_grants(scopes, CALENDAR_WRITE_PERMISSION);
        assert!(!holds(CALENDAR_SCOPE));
        assert!(!holds(ONEDRIVE_SCOPE));
        assert!(holds(CALENDAR_EDIT_SCOPE));
        assert!(holds("User.Read calendars.readwrite"));
        assert!(holds(
            "https://graph.microsoft.com/Calendars.ReadWrite openid"
        ));
        assert!(!holds("Calendars.ReadWrite.Shared"));
        assert!(!holds(
            "https://graph.microsoft.com/Calendars.ReadWrite.Shared"
        ));
        assert!(!holds(""));
    }

    #[test]
    fn is_graph_url_accepts_only_the_allow_listed_service_root() {
        // The shapes PM actually follows: a delta/continuation link off the Graph root, and the
        // same host in any casing (a hostile body can vary case freely).
        assert!(is_graph_url(
            "https://graph.microsoft.com/v1.0/me/drive/root/delta?token=X"
        ));
        assert!(is_graph_url("https://GRAPH.MICROSOFT.COM/v1.0/me"));
    }

    #[test]
    fn is_graph_url_rejects_the_near_miss_set() {
        for bad in [
            // A suffix test would admit this one — hence exact host equality.
            "https://graph.microsoft.com.evil.example/v1.0/me",
            // The allow-listed host present only as data inside someone else's URL.
            "https://evil.example/v1.0/me/drive?u=https://graph.microsoft.com",
            "http://graph.microsoft.com/v1.0/me", // cleartext
            "https://user:pw@graph.microsoft.com/v1.0/me", // userinfo
            "https://graph.microsoft.us/v1.0/me", // a real Graph root PM is not configured for
            "not a url at all",
            "",
        ] {
            assert!(!is_graph_url(bad), "should have been rejected: {bad}");
        }
    }

    /// Contacts asks to read and no more: a wider scope here would be a wider consent screen, and a
    /// token that could change the user's address book.
    #[test]
    fn the_contacts_scope_only_reads() {
        assert_eq!(CONTACTS_SCOPE, "Contacts.Read offline_access User.Read");
    }

    /// A refused refresh reads exactly as before, and is `Reauth` only when signing in again is the fix.
    #[test]
    fn a_refused_refresh_says_whether_to_sign_in_again() {
        let said = |code: u16| refresh_failure(reqwest::StatusCode::from_u16(code).unwrap(), "why");
        for code in [400, 401] {
            assert!(matches!(said(code), Error::Reauth(_)), "{code}");
        }
        for code in [429, 500, 503] {
            assert!(matches!(said(code), Error::Other(_)), "{code}");
        }
        assert!(said(400)
            .to_string()
            .starts_with("Microsoft sign-in failed (400"));
        assert!(matches!(not_connected(), Error::Reauth(_)));
    }

    #[test]
    fn an_id_is_one_step_of_an_address() {
        let url = me_address(&["messages", "AAk/x?$select=body#a="], &[("$select", "id")]).unwrap();
        assert_eq!(
            url,
            "https://graph.microsoft.com/v1.0/me/messages/AAk%2Fx%3F$select=body%23a=?%24select=id"
        );
        assert!(is_graph_url(&url));
        for bad in ["", ".", ".."] {
            assert_eq!(me_address(&["messages", bad], &[]), None);
        }
    }

    #[test]
    fn filing_moves_marks_and_makes_folders_and_has_no_word_for_more() {
        let said = |step: FilingStep<'_>| {
            let (method, url, body) = step.asked()?;
            let url = url.strip_prefix(GRAPH_API).unwrap().to_string();
            Some((method.to_string(), url, body.unwrap_or_default()))
        };
        use serde_json::json;
        for (step, method, url, body) in [
            (
                FilingStep::LiesIn { mail: "AAk=" },
                "GET",
                "/me/messages/AAk=?$select=id,parentFolderId",
                json!(null),
            ),
            (
                FilingStep::Move {
                    mail: "AAk=",
                    to: "AQM",
                },
                "POST",
                "/me/messages/AAk=/move",
                json!({"destinationId": "AQM"}),
            ),
            (
                FilingStep::Mark {
                    mail: "AAk=",
                    read: false,
                },
                "PATCH",
                "/me/messages/AAk=",
                json!({"isRead": false}),
            ),
            (
                FilingStep::NewFolder {
                    inside: None,
                    name: "Trips",
                },
                "POST",
                "/me/mailFolders",
                json!({"displayName": "Trips"}),
            ),
            (
                FilingStep::NewFolder {
                    inside: Some("AQM"),
                    name: "Porto",
                },
                "POST",
                "/me/mailFolders/AQM/childFolders",
                json!({"displayName": "Porto"}),
            ),
        ] {
            let asked = (method.to_string(), url.to_string(), body);
            assert_eq!(said(step).unwrap(), asked);
        }
        // An id is one step of an address, whatever is in it.
        let odd = FilingStep::Move {
            mail: "a/../../users",
            to: "AQM",
        };
        assert!(said(odd).unwrap().1.contains("a%2F..%2F..%2Fusers/move"));
        for (mail, to) in [
            ("..", "AQM"),
            ("", "AQM"),
            ("AAk=", ""),
            ("AAk=", "RecoverableItemsDeletions"),
        ] {
            assert!(said(FilingStep::Move { mail, to }).is_none(), "{mail} {to}");
        }
        // Nor does the sign-in's other power have one.
        let source = include_str!("microsoft.rs");
        let filing = source
            .split("pub enum FilingStep")
            .nth(1)
            .and_then(|s| s.split("/// Send a whole mail").next())
            .unwrap();
        for no in [
            "DELETE",
            "permanentDelete",
            ".delete(",
            "sendMail",
            "forward",
        ] {
            assert!(!filing.contains(no), "{no}");
        }
    }

    #[test]
    fn several_steps_go_together_and_each_has_its_answer() {
        let steps = [
            FilingStep::Move {
                mail: "a=",
                to: "AQM",
            },
            FilingStep::LiesIn { mail: "b" },
        ];
        let asked = steps_together(&steps).unwrap();
        let first = &asked["requests"][0];
        assert_eq!(first["url"], "/me/messages/a=/move");
        assert_eq!(first["headers"]["Prefer"], LASTING);
        assert_eq!(first["headers"]["Content-Type"], "application/json");
        assert_eq!(asked["requests"][1]["method"], "GET");
        assert!(asked["requests"][1].get("body").is_none());
        // One that can't be asked stops them all before anything is done.
        let bad = [steps[0], FilingStep::LiesIn { mail: "" }];
        assert!(steps_together(&bad).is_none());

        let said = serde_json::json!({"responses": [
            {"id": "2", "status": 204},
            {"id": "1", "status": 429, "headers": {"retry-after": "7"}, "body": {"error": {"code": "x"}}},
            {"id": "0", "status": 201, "headers": {"Retry-After": 3}, "body": {"id": "a="}},
            {"id": "9", "status": 200}
        ]});
        let apart = answers_apart(&said.to_string(), 4).unwrap();
        let heads: Vec<_> = apart.iter().map(|r| (r.status, r.retry_after)).collect();
        assert_eq!(
            heads,
            [(201, Some(3)), (429, Some(7)), (204, None), (503, None)]
        );
        assert_eq!(
            (apart[0].body.as_str(), apart[2].body.as_str()),
            ("{\"id\":\"a=\"}", "")
        );
        assert!(answers_apart("<html>", 1).is_none());
    }

    #[test]
    fn a_granted_scope_is_found_however_microsoft_names_it() {
        for granted in [
            "Mail.Read User.Read",
            "https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/User.Read",
            "openid profile mail.read",
        ] {
            assert!(scope_set_has(granted, "Mail.Read"), "{granted}");
        }
        for granted in [
            "",
            "Mail.ReadBasic User.Read",
            "Files.Read",
            "Mail.Read.Shared",
        ] {
            assert!(!scope_set_has(granted, "Mail.Read"), "{granted}");
        }
    }

    /// Unlike the older reads, one for somebody's own words is never sent to an address that isn't Graph.
    #[tokio::test]
    async fn a_read_refuses_any_other_address() {
        let token = Token {
            access_token: Secret::from("a".to_string()),
            refresh_token: None,
            expiry: 0,
            scope: None,
            part: false,
        };
        let refused = read_with_token(&token, "https://evil.example/v1.0/me", &[]).await;
        assert!(refused.is_err_and(|e| e.to_string().contains("doesn't ask")));
    }

    /// Drift pin: changing `GRAPH_API` without updating `GRAPH_HOSTS` would silently
    /// un-authenticate every OneDrive and Outlook-calendar call rather than fail loudly.
    #[test]
    fn the_graph_base_url_is_itself_allow_listed() {
        assert!(is_graph_url(GRAPH_API));
    }
}
