// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own DAV client, for Apple (iCloud). It reads with PROPFIND, REPORT and GET ([`Client::read`])
//! and changes one card ([`Client::write_to_icloud`]) or one event file
//! ([`Client::save_to_icloud_calendar`]) with PUT or DELETE, and puts one event file on another of the
//! account's calendars with MOVE ([`Client::move_icloud_event`]). Of a calendar itself it changes the colour
//! and nothing else, with PROPPATCH ([`Client::colour_icloud_calendar`]). There is no MKCOL or POST.
//!
//! - **A write function for each kind, with one caller each.** They are named apart from the reads so
//!   the write fences can hold the first to the iCloud contacts sender (`contacts_sync/icloud_io.rs`,
//!   INVARIANTS.md I-40) and the others to the iCloud event sender
//!   (`commands/calendar_edit/icloud_events.rs`, I-22). Every write of an item carries a condition, and there are
//!   three ([`Write`]): a new item only where nothing is, and a change or a delete only of the version
//!   PM has just read. A move has both: only this version, and only where nothing is. No write can say "whatever is there" ([`Version`] can't hold `*`, which iCloud
//!   has backwards).
//! - **One transport, one hop loop.** Each account has its own `reqwest::Client` with redirects
//!   switched off, and [`Client::read`] follows at most [`MAX_REDIRECTS`] itself. reqwest's own
//!   redirect handling strips the credentials on a change of host, which is wrong for iCloud (it
//!   answers on one host and sends you to another); here a hop that leaves [`credentials_allowed`]
//!   hosts is refused instead of followed ([`DavError::HostRefused`]).
//! - **The password** is a [`Secret`] inside [`Auth`], read in exactly one place, the real
//!   transport's request builder, which is also the only file that names HTTP Basic (a source test
//!   keeps it so). It is never in a header PM logs, an error or a `Debug`.
//! - **Limits:** 30 s a request, one request at a time per Apple ID (a process-wide gate), and a cap
//!   on how much of a reply is read ([`LISTING_CAP`], [`ITEMS_CAP`]).
//! - **Statuses are answers.** [`Client::read`] returns every status as an [`Answer`] except the ones
//!   no caller can use: 401 is [`DavError::SignedOut`], a throttle is [`DavError::Busy`], and a
//!   request that never got an answer is [`DavError::Offline`]. The caller decides what a 403 or a 404
//!   means for its request (iCloud uses 403 for several things).
//! - **No reply body ever reaches an error or a log.** An [`Answer`] keeps a body only for a 2xx, a
//!   207 and a 404 (it holds contact values and has no `Debug`), and an error is a fixed word.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use reqwest::Url;

use super::{href, xml};
use crate::error::Error;
use crate::secret::Secret;

/// How long one request may take.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// The most redirects followed for one call.
pub const MAX_REDIRECTS: usize = 5;
/// The longest a server's Retry-After is honoured.
pub const RETRY_AFTER_CAP: Duration = Duration::from_secs(60);
/// The most PM reads of a listing, or of any reply that isn't a batch of cards.
pub const LISTING_CAP: usize = 8 * 1024 * 1024;
/// The most PM reads of one batch of items (a multiget answer).
pub const ITEMS_CAP: usize = 32 * 1024 * 1024;
/// What PM calls itself. iCloud may or may not need a User-Agent; the probes that worked sent one.
const USER_AGENT: &str = "PM-dav/1";
/// The most of an error reply PM looks at, for a precondition's name.
const ERROR_BODY_PEEK: usize = 64 * 1024;

/// How an account proves itself. The seam for Apple's own account authorisation, should it open to
/// apps like PM: sync code takes a [`Client`], never the password.
#[derive(Clone, Debug)]
pub enum Auth {
    /// The Apple ID's email and an app-specific password.
    AppPassword(Secret),
}

/// `Depth` of a PROPFIND or REPORT.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Depth {
    Zero,
    One,
}

impl Depth {
    fn word(self) -> &'static str {
        match self {
            Depth::Zero => "0",
            Depth::One => "1",
        }
    }
}

/// What a read asks for. These three are all PM sends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Read {
    Propfind(Depth),
    /// A REPORT. A multiget says `Depth: 0` (RFC 6352 section 8.7), a sync-collection none, and a
    /// batch of cards may be read up to [`ITEMS_CAP`].
    Report {
        depth: Option<Depth>,
        items: bool,
    },
    Get,
}

impl Read {
    fn method(self) -> &'static str {
        match self {
            Read::Propfind(_) => "PROPFIND",
            Read::Report { .. } => "REPORT",
            Read::Get => "GET",
        }
    }

    fn depth(self) -> Option<Depth> {
        match self {
            Read::Propfind(d) => Some(d),
            Read::Report { depth, .. } => depth,
            Read::Get => None,
        }
    }

    fn cap(self) -> usize {
        match self {
            Read::Report { items: true, .. } => ITEMS_CAP,
            _ => LISTING_CAP,
        }
    }
}

/// The version of a card a write is for: the ETag of the read it is based on, exactly as Apple sent it.
#[derive(Clone, PartialEq, Eq)]
pub struct Version(String);

impl Version {
    /// `None` for what can't name one version: nothing, a weak ETag (`If-Match` never matches one),
    /// `*` or a list (either would match a version PM didn't read), or text no header can hold.
    pub fn of(etag: &str) -> Option<Version> {
        let etag = etag.trim();
        let bare = match etag.strip_prefix('"') {
            Some(rest) => rest.strip_suffix('"')?,
            None => etag,
        };
        let one = !bare.is_empty()
            && !bare.contains('"')
            && bare.bytes().all(|b| (0x21..=0x7e).contains(&b))
            && (bare.len() != etag.len() || !(bare.contains([',', '*']) || bare.starts_with("W/")));
        one.then(|| Version(etag.to_string()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// The three changes PM makes to an address book or a calendar, each with the condition it goes out
/// under. A calendar's `card` is an event file.
#[derive(Clone, Copy)]
pub enum Write<'a> {
    /// A new card, only where nothing is (`If-None-Match: *`). iCloud answers 403 when a card is there.
    Create { card: &'a str },
    /// One card's text, only over this version (`If-Match`; 412 when it has moved).
    Change { over: &'a Version, card: &'a str },
    /// One card, only of this version. **iCloud ignores the condition on a contact** and deletes
    /// whatever is there, so the caller has just read the card and found it to be this version. On an
    /// event file it holds to it (412).
    Delete { version: &'a Version },
}

impl Write<'_> {
    fn method(self) -> &'static str {
        match self {
            Write::Create { .. } | Write::Change { .. } => "PUT",
            Write::Delete { .. } => "DELETE",
        }
    }

    fn condition(self) -> (&'static str, String) {
        match self {
            Write::Create { .. } => ("if-none-match", "*".to_string()),
            Write::Change { over: v, .. } | Write::Delete { version: v } => {
                ("if-match", v.0.clone())
            }
        }
    }
}

impl<'a> Write<'a> {
    fn card(self) -> Option<&'a str> {
        match self {
            Write::Create { card } | Write::Change { card, .. } => Some(card),
            Write::Delete { .. } => None,
        }
    }
}

/// What Apple answered a write: its status, and the new version when it named one. Never the body,
/// which nothing needs and which could hold a contact's values.
#[derive(Clone, PartialEq, Eq)]
pub struct Written {
    pub status: u16,
    pub version: Option<Version>,
}

impl Written {
    /// A 2xx: Apple has the change.
    pub fn accepted(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

/// Why a read has no answer to give. A fixed word: never the cause's text, a URL or a body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DavError {
    /// The request never got an answer (no network, a timeout): not a refusal, tried again later.
    Offline,
    /// 401: Apple doesn't accept the Apple ID and password (never typed right, revoked, or the Apple
    /// Account password was changed, which revokes every app-specific password).
    SignedOut,
    /// 429, 503 or 504: Apple is busy. Carries the server's Retry-After, capped at [`RETRY_AFTER_CAP`].
    Busy(Option<Duration>),
    /// A redirect left the hosts PM sends the password to, or the URL to read is not one.
    HostRefused,
    /// More than [`MAX_REDIRECTS`], or a redirect with no usable target.
    BadRedirect,
    /// A reply past its cap.
    TooLarge,
    /// An answer PM can't read.
    Unreadable,
    /// A status PM has no use for (discovery, the one place an unexpected status is an error). The
    /// number is all it carries.
    Status(u16),
}

impl DavError {
    /// The sentence a person is shown. Fixed words only.
    pub fn sentence(self) -> &'static str {
        match self {
            DavError::Offline => "PM couldn't reach Apple. Check the connection and try again.",
            DavError::SignedOut => {
                "Apple refused the Apple Account email or app-specific password."
            }
            DavError::Busy(_) => "Apple is busy right now. PM will try again in a little while.",
            DavError::HostRefused | DavError::BadRedirect => {
                "Apple's server sent PM somewhere it won't go, so PM stopped."
            }
            DavError::TooLarge => "Apple's answer was larger than PM will read, so PM stopped.",
            DavError::Unreadable => "PM couldn't read Apple's answer.",
            DavError::Status(_) => "Apple answered with an error PM didn't expect.",
        }
    }
}

impl std::fmt::Display for DavError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DavError::Status(status) => write!(f, "{} (HTTP {status})", self.sentence()),
            other => f.write_str(other.sentence()),
        }
    }
}

impl From<DavError> for Error {
    fn from(e: DavError) -> Self {
        match e {
            DavError::SignedOut => Error::Reauth(e.to_string()),
            other => Error::Other(other.to_string()),
        }
    }
}

/// What a read got back, for a status PM doesn't treat as an error. Holds contact values: no `Debug`.
pub struct Answer {
    pub status: u16,
    /// The `ETag` header of the reply (a GET's version of the card).
    pub etag: Option<String>,
    /// The reply's body, kept for a 2xx, a 207 and a 404 only (empty otherwise).
    pub body: Vec<u8>,
    /// An error reply named `valid-sync-token`: the token PM sent is no good (RFC 6578). The cards pass
    /// answers it with a full listing.
    pub stale_token: bool,
    /// The URL that answered, after any redirects: a relative href in the reply resolves against it.
    pub url: Url,
}

impl Answer {
    /// A 2xx.
    pub fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }

    /// A 207, a multistatus.
    pub fn is_multistatus(&self) -> bool {
        self.status == 207
    }
}

// --- the transport ----------------------------------------------------------------------------------------

/// One request, ready to go to exactly one URL.
pub struct Hop<'a> {
    pub method: &'static str,
    pub url: &'a Url,
    pub headers: &'a [(&'static str, String)],
    pub body: Option<&'a [u8]>,
    /// The account's name and password, sent with the request. Only ever for a URL
    /// [`href::credentials_allowed`] approved.
    pub credentials: Option<(&'a str, &'a Secret)>,
    /// How much of the reply to read.
    pub max_body: usize,
}

/// One answer, redirect not followed.
pub struct HopReply {
    pub status: u16,
    /// Lowercased names.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl HopReply {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }
}

/// The network edge. [`ReqwestTransport`] is the real one; tests script their own.
pub trait Transport: Send + Sync {
    /// Send `hop` and read its answer, redirect not followed. An error is [`DavError::Offline`] (no
    /// answer), [`DavError::TooLarge`] or [`DavError::Unreadable`]; never text from the cause.
    fn send(&self, hop: &Hop<'_>) -> impl Future<Output = Result<HopReply, DavError>> + Send;
}

/// The real transport: one `reqwest::Client` for one account, redirects off.
pub struct ReqwestTransport {
    http: reqwest::Client,
}

impl ReqwestTransport {
    fn new() -> Result<Self, DavError> {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|_| DavError::Unreadable)?;
        Ok(ReqwestTransport { http })
    }
}

impl Transport for ReqwestTransport {
    async fn send(&self, hop: &Hop<'_>) -> Result<HopReply, DavError> {
        use futures_util::StreamExt;

        let method =
            reqwest::Method::from_bytes(hop.method.as_bytes()).map_err(|_| DavError::Unreadable)?;
        let mut request = self.http.request(method, hop.url.clone());
        for (name, value) in hop.headers {
            request = request.header(*name, value);
        }
        if let Some(body) = hop.body {
            request = request.body(body.to_vec());
        }
        if let Some((user, password)) = hop.credentials {
            request = request.basic_auth(user, Some(password.expose()));
        }
        let response = request.send().await.map_err(|_| DavError::Offline)?;
        let status = response.status().as_u16();
        let headers = response
            .headers()
            .iter()
            .filter_map(|(n, v)| Some((n.as_str().to_string(), v.to_str().ok()?.to_string())))
            .collect();
        // A redirect's body is never read.
        let mut body = Vec::new();
        if !matches!(status, 301 | 302 | 307 | 308) {
            let mut stream = response.bytes_stream();
            while let Some(chunk) = stream.next().await {
                let chunk = chunk.map_err(|_| DavError::Offline)?;
                if body.len() + chunk.len() > hop.max_body {
                    return Err(DavError::TooLarge);
                }
                body.extend_from_slice(&chunk);
            }
        }
        Ok(HopReply {
            status,
            headers,
            body,
        })
    }
}

// --- the client -------------------------------------------------------------------------------------------

/// One request at a time per Apple ID, whoever asks and however many clients there are.
fn gate_for(user: &str) -> Arc<tokio::sync::Mutex<()>> {
    static GATES: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    let mut gates = GATES
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    gates.entry(user.to_string()).or_default().clone()
}

/// A DAV client for one Apple ID.
pub struct Client<T = ReqwestTransport> {
    user: String,
    auth: Auth,
    transport: T,
    gate: Arc<tokio::sync::Mutex<()>>,
    /// The Retry-After of the last throttle this client met, for the pass to hand to its runtime.
    waited: Mutex<Option<Duration>>,
}

impl Client<ReqwestTransport> {
    /// A client for `user` (the Apple ID, as it was typed and lowercased) using the real network.
    pub fn new(user: &str, auth: Auth) -> Result<Self, DavError> {
        Ok(Client::with_transport(user, auth, ReqwestTransport::new()?))
    }
}

impl<T: Transport> Client<T> {
    pub fn with_transport(user: &str, auth: Auth, transport: T) -> Self {
        Client {
            user: user.to_string(),
            gate: gate_for(user),
            auth,
            transport,
            waited: Mutex::new(None),
        }
    }

    /// How long the server last asked this client to wait (a throttle's Retry-After, capped at
    /// [`RETRY_AFTER_CAP`]), or `None` when it never said.
    pub fn asked_to_wait(&self) -> Option<Duration> {
        *self
            .waited
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// What the tests read the scripted network's log from.
    #[cfg(test)]
    pub(crate) fn transport(&self) -> &T {
        &self.transport
    }

    /// Read `url` with `read`, sending `body` (a PROPFIND or a REPORT has one), following up to
    /// [`MAX_REDIRECTS`] redirects on hosts the password may go to.
    pub async fn read(
        &self,
        read: Read,
        url: &Url,
        body: Option<&str>,
    ) -> Result<Answer, DavError> {
        self.ask(read, url, body, false).await
    }

    /// [`Self::read`] for one card by GET, where a 503 or 504 comes back as the answer: it can be that
    /// card's own trouble, which only the caller can tell from a throttle (`dav::items`). A 429 is
    /// always a throttle.
    pub async fn read_card(&self, url: &Url) -> Result<Answer, DavError> {
        self.ask(Read::Get, url, None, true).await
    }

    async fn ask(
        &self,
        read: Read,
        url: &Url,
        body: Option<&str>,
        one_card: bool,
    ) -> Result<Answer, DavError> {
        let mut headers: Vec<(&'static str, String)> = Vec::new();
        if body.is_some() {
            headers.push(("content-type", "application/xml; charset=utf-8".to_string()));
        }
        if let Some(depth) = read.depth() {
            headers.push(("depth", depth.word().to_string()));
        }
        let (reply, url) = self
            .go(
                Request {
                    method: read.method(),
                    headers,
                    body,
                    max_body: read.cap(),
                    redirects: &[301, 302, 307, 308],
                    one_card,
                },
                url,
            )
            .await?;
        Ok(answer_of(reply, url))
    }

    /// Change the one card at `url` (INVARIANTS.md I-40: only the iCloud contacts sender calls this).
    /// Answered as [`Self::put_or_delete`] says.
    pub async fn write_to_icloud(&self, write: Write<'_>, url: &Url) -> Result<Written, DavError> {
        self.put_or_delete(write, url, "text/vcard; charset=utf-8")
            .await
    }

    /// Change the one event file at `url` (INVARIANTS.md I-22: only the iCloud event sender,
    /// `commands/calendar_edit/icloud_events.rs`, calls this). Answered as [`Self::put_or_delete`]
    /// says.
    pub async fn save_to_icloud_calendar(
        &self,
        write: Write<'_>,
        url: &Url,
    ) -> Result<Written, DavError> {
        self.put_or_delete(write, url, "text/calendar; charset=utf-8")
            .await
    }

    /// Put the one event file at `from` at `to`, on another calendar of the account, with its name and
    /// all that is in it: only this version of it, and only where nothing is (412 for either).
    /// (INVARIANTS.md I-22: called as [`Self::save_to_icloud_calendar`] is.) Both are places the password
    /// may go to. Answered as [`Self::put_or_delete`] says, but no redirect is followed.
    pub async fn move_icloud_event(
        &self,
        from: &Url,
        to: &Url,
        over: &Version,
    ) -> Result<Written, DavError> {
        if !href::credentials_allowed(to) {
            return Err(DavError::HostRefused);
        }
        let (reply, _) = self
            .go(
                Request {
                    method: "MOVE",
                    headers: vec![
                        ("destination", to.to_string()),
                        ("overwrite", "F".to_string()),
                        ("if-match", over.0.clone()),
                    ],
                    body: None,
                    max_body: LISTING_CAP,
                    redirects: &[],
                    one_card: true,
                },
                from,
            )
            .await?;
        if matches!(reply.status, 300..=399) {
            return Err(DavError::BadRedirect);
        }
        Ok(Written {
            status: reply.status,
            version: reply.header("etag").and_then(Version::of),
        })
    }

    /// Give the calendar at `url` the colour `#rrggbb`. (INVARIANTS.md I-22: called as
    /// [`Self::save_to_icloud_calendar`] is.) Nothing else of it is named, so nothing else can change, and
    /// there is no version to hold it to. Accepted says iCloud answered, not that it took the colour: the
    /// caller reads it again. Answered as [`Self::put_or_delete`] says.
    pub async fn colour_icloud_calendar(
        &self,
        url: &Url,
        colour: &str,
    ) -> Result<Written, DavError> {
        let body = xml::colour_request(colour);
        let (reply, _) = self
            .go(
                Request {
                    method: "PROPPATCH",
                    headers: vec![("content-type", "application/xml; charset=utf-8".to_string())],
                    body: Some(&body),
                    max_body: LISTING_CAP,
                    redirects: &[307, 308],
                    one_card: true,
                },
                url,
            )
            .await?;
        if matches!(reply.status, 301 | 302) {
            return Err(DavError::BadRedirect);
        }
        Ok(Written {
            status: reply.status,
            version: None,
        })
    }

    /// Every status but a refused password and a 429 comes back as the answer, for the caller to judge
    /// by what it asked. [`DavError::Offline`] says no answer came, **not that nothing changed**: the
    /// caller reads the item again before it believes either. Only a redirect that says to repeat the
    /// request as it is (307, 308) is followed.
    async fn put_or_delete(
        &self,
        write: Write<'_>,
        url: &Url,
        content_type: &str,
    ) -> Result<Written, DavError> {
        let (name, value) = write.condition();
        let mut headers = vec![(name, value)];
        let card = write.card();
        if card.is_some() {
            headers.push(("content-type", content_type.to_string()));
        }
        let (reply, _) = self
            .go(
                Request {
                    method: write.method(),
                    headers,
                    body: card,
                    max_body: LISTING_CAP,
                    redirects: &[307, 308],
                    one_card: true,
                },
                url,
            )
            .await?;
        if matches!(reply.status, 301 | 302) {
            return Err(DavError::BadRedirect);
        }
        Ok(Written {
            status: reply.status,
            version: reply.header("etag").and_then(Version::of),
        })
    }

    /// Send `request`, following its redirects on the hosts the password may go to, and say who
    /// answered.
    async fn go(&self, request: Request<'_>, url: &Url) -> Result<(HopReply, Url), DavError> {
        let _one_at_a_time = self.gate.lock().await;
        let mut url = url.clone();
        let mut headers = vec![("user-agent", USER_AGENT.to_string())];
        headers.extend(request.headers);
        let Auth::AppPassword(password) = &self.auth;
        let mut redirects = 0;
        loop {
            // The one rule: the password goes only where `credentials_allowed` says, so a host
            // outside it never gets even a request.
            if !href::credentials_allowed(&url) {
                return Err(DavError::HostRefused);
            }
            let hop = Hop {
                method: request.method,
                url: &url,
                headers: &headers,
                body: request.body.map(str::as_bytes),
                credentials: Some((&self.user, password)),
                max_body: request.max_body,
            };
            let reply = tokio::time::timeout(REQUEST_TIMEOUT, self.transport.send(&hop))
                .await
                .map_err(|_| DavError::Offline)??;
            match reply.status {
                status if request.redirects.contains(&status) => {
                    redirects += 1;
                    if redirects > MAX_REDIRECTS {
                        return Err(DavError::BadRedirect);
                    }
                    let target = reply.header("location").ok_or(DavError::BadRedirect)?;
                    url = url.join(target).map_err(|_| DavError::BadRedirect)?;
                }
                401 => return Err(DavError::SignedOut),
                429 | 503 | 504 => {
                    let wait = retry_after(&reply);
                    *self
                        .waited
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner()) = wait;
                    if request.one_card && reply.status != 429 {
                        return Ok((reply, url));
                    }
                    return Err(DavError::Busy(wait));
                }
                _ => return Ok((reply, url)),
            }
        }
    }
}

/// What [`Client::go`] sends.
struct Request<'a> {
    method: &'static str,
    headers: Vec<(&'static str, String)>,
    body: Option<&'a str>,
    max_body: usize,
    /// The redirects this request may follow. Any other comes back as the reply.
    redirects: &'static [u16],
    /// A 503 or 504 may be this one card's own trouble: it comes back as the reply.
    one_card: bool,
}

/// A Retry-After in seconds, capped. A date form isn't read (the ladder's own back-off applies). The
/// contacts runtime waits at least this long before the account's next pass.
fn retry_after(reply: &HopReply) -> Option<Duration> {
    let seconds: u64 = reply.header("retry-after")?.trim().parse().ok()?;
    Some(Duration::from_secs(seconds).min(RETRY_AFTER_CAP))
}

fn answer_of(reply: HopReply, url: Url) -> Answer {
    let keeps_body = (200..300).contains(&reply.status) || reply.status == 404;
    let etag = reply.header("etag").map(str::to_string);
    let stale_token = !keeps_body
        && reply.body.len() <= ERROR_BODY_PEEK
        && xml::names_precondition(&reply.body, "valid-sync-token");
    Answer {
        status: reply.status,
        etag,
        body: if keeps_body { reply.body } else { Vec::new() },
        stale_token,
        url,
    }
}

// --- the scripted network the tests share -----------------------------------------------------------------

/// A scripted network edge in the style of `mods::netfetch::fake::ScriptedHops`: a handler answers each
/// request, and every request is logged as the transport saw it.
#[cfg(test)]
pub(crate) mod fake {
    use std::sync::Mutex;

    use super::*;

    /// One request as the fake saw it.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct Seen {
        pub method: &'static str,
        pub url: String,
        pub headers: Vec<(&'static str, String)>,
        pub body: Option<String>,
        /// Whether the request carried the account's credentials.
        pub credentials: bool,
    }

    impl Seen {
        pub fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(n, _)| *n == name)
                .map(|(_, v)| v.as_str())
        }

        pub fn path(&self) -> String {
            Url::parse(&self.url).unwrap().path().to_string()
        }
    }

    type Handler = Box<dyn Fn(&Seen) -> Result<HopReply, DavError> + Send + Sync>;

    #[derive(Default)]
    pub struct ScriptedHops {
        handler: Mutex<Option<Handler>>,
        seen: Mutex<Vec<Seen>>,
    }

    impl ScriptedHops {
        pub fn new(
            handler: impl Fn(&Seen) -> Result<HopReply, DavError> + Send + Sync + 'static,
        ) -> Self {
            ScriptedHops {
                handler: Mutex::new(Some(Box::new(handler))),
                seen: Mutex::default(),
            }
        }

        pub fn seen(&self) -> Vec<Seen> {
            self.seen.lock().unwrap().clone()
        }
    }

    impl Transport for ScriptedHops {
        fn send(&self, hop: &Hop<'_>) -> impl Future<Output = Result<HopReply, DavError>> + Send {
            let seen = Seen {
                method: hop.method,
                url: hop.url.to_string(),
                headers: hop.headers.to_vec(),
                body: hop.body.map(|b| String::from_utf8_lossy(b).into_owned()),
                credentials: hop.credentials.is_some(),
            };
            let max = hop.max_body;
            let answer = self
                .handler
                .lock()
                .unwrap()
                .as_ref()
                .map(|h| h(&seen))
                .unwrap_or(Err(DavError::Offline));
            self.seen.lock().unwrap().push(seen);
            async move {
                let reply = answer?;
                if reply.body.len() > max {
                    return Err(DavError::TooLarge);
                }
                Ok(reply)
            }
        }
    }

    /// A reply with a status, headers and a body.
    pub fn reply(status: u16, headers: &[(&str, &str)], body: &str) -> HopReply {
        HopReply {
            status,
            headers: headers
                .iter()
                .map(|(n, v)| (n.to_ascii_lowercase(), (*v).to_string()))
                .collect(),
            body: body.as_bytes().to_vec(),
        }
    }

    /// A client with a fixed fake Apple ID and password, over `net`.
    pub fn client(net: ScriptedHops) -> Client<ScriptedHops> {
        Client::with_transport(
            "ramit@example.org",
            Auth::AppPassword(Secret::from("fake-app-secret-0001")),
            net,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::fake::{client, reply, ScriptedHops};
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    const ROOT: &str = "https://contacts.icloud.com/";

    #[tokio::test]
    async fn a_read_carries_the_method_the_depth_and_the_credentials() {
        let c = client(ScriptedHops::new(|_| Ok(reply(207, &[], "<x/>"))));
        let answer = c
            .read(Read::Propfind(Depth::One), &url(ROOT), Some("<body/>"))
            .await
            .unwrap();
        assert!(answer.is_multistatus());
        assert_eq!(answer.body, b"<x/>");
        let seen = c.transport.seen();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].method, "PROPFIND");
        assert_eq!(seen[0].header("depth"), Some("1"));
        assert_eq!(seen[0].header("user-agent"), Some("PM-dav/1"));
        assert_eq!(
            seen[0].header("content-type"),
            Some("application/xml; charset=utf-8")
        );
        assert_eq!(seen[0].body.as_deref(), Some("<body/>"));
        assert!(seen[0].credentials);
        // A multiget is Depth 0, a sync-collection has no Depth, a GET has no body.
        c.read(
            Read::Report {
                depth: Some(Depth::Zero),
                items: true,
            },
            &url(ROOT),
            Some("<m/>"),
        )
        .await
        .unwrap();
        c.read(
            Read::Report {
                depth: None,
                items: false,
            },
            &url(ROOT),
            Some("<s/>"),
        )
        .await
        .unwrap();
        c.read(Read::Get, &url("https://contacts.icloud.com/1/a.vcf"), None)
            .await
            .unwrap();
        let seen = c.transport.seen();
        assert_eq!(
            (seen[1].method, seen[1].header("depth")),
            ("REPORT", Some("0"))
        );
        assert_eq!((seen[2].method, seen[2].header("depth")), ("REPORT", None));
        assert_eq!((seen[3].method, seen[3].header("depth")), ("GET", None));
        assert_eq!(seen[3].header("content-type"), None);
        assert!(seen[3].body.is_none());
    }

    #[tokio::test]
    async fn a_redirect_is_followed_on_icloud_hosts_with_the_method_and_body_kept() {
        let c = client(ScriptedHops::new(|seen| {
            Ok(match seen.url.as_str() {
                "https://contacts.icloud.com/" => reply(
                    301,
                    &[("Location", "https://p12-contacts.icloud.com:443/1/")],
                    "",
                ),
                "https://p12-contacts.icloud.com/1/" => reply(207, &[], "<ok/>"),
                other => panic!("unexpected {other}"),
            })
        }));
        let answer = c
            .read(Read::Propfind(Depth::Zero), &url(ROOT), Some("<b/>"))
            .await
            .unwrap();
        assert_eq!(answer.body, b"<ok/>");
        let seen = c.transport.seen();
        assert_eq!(seen.len(), 2);
        assert!(seen.iter().all(|s| s.credentials));
        assert_eq!(seen[1].method, "PROPFIND");
        assert_eq!(seen[1].body.as_deref(), Some("<b/>"));
        assert_eq!(seen[1].header("depth"), Some("0"));
    }

    #[tokio::test]
    async fn a_redirect_off_icloud_is_refused_before_anything_is_sent_there() {
        for target in [
            "https://example.org/1/",
            "http://contacts.icloud.com/1/",
            "https://icloud.com.example.org/",
            "https://contacts.icloud.com:8443/1/",
        ] {
            let c = client(ScriptedHops::new(move |_| {
                Ok(reply(302, &[("Location", target)], ""))
            }));
            let err = c
                .read(Read::Get, &url(ROOT), None)
                .await
                .err()
                .expect("refused");
            assert_eq!(err, DavError::HostRefused, "{target}");
            assert_eq!(c.transport.seen().len(), 1, "{target}: nothing went to it");
        }
        // Nor is a first URL off the hosts ever sent.
        let c = client(ScriptedHops::new(|_| Ok(reply(200, &[], ""))));
        assert_eq!(
            c.read(Read::Get, &url("https://example.org/"), None)
                .await
                .err(),
            Some(DavError::HostRefused)
        );
        assert!(c.transport.seen().is_empty());
    }

    #[tokio::test]
    async fn at_most_five_redirects_are_followed() {
        let hops = |n: usize| {
            ScriptedHops::new(move |seen| {
                let step: usize = seen.path().trim_matches('/').parse().unwrap_or(0);
                Ok(if step < n {
                    reply(307, &[("Location", &format!("/{}/", step + 1))], "")
                } else {
                    reply(200, &[], "done")
                })
            })
        };
        let five = client(hops(5));
        assert!(five.read(Read::Get, &url(ROOT), None).await.is_ok());
        assert_eq!(five.transport.seen().len(), 6);
        let six = client(hops(6));
        assert_eq!(
            six.read(Read::Get, &url(ROOT), None).await.err(),
            Some(DavError::BadRedirect)
        );
        // A redirect with no Location is no redirect PM can follow.
        let none = client(ScriptedHops::new(|_| Ok(reply(301, &[], ""))));
        assert_eq!(
            none.read(Read::Get, &url(ROOT), None).await.err(),
            Some(DavError::BadRedirect)
        );
    }

    fn version(etag: &str) -> Version {
        Version::of(etag).unwrap()
    }

    #[test]
    fn a_version_is_one_strong_etag_and_never_a_wildcard_or_a_list() {
        for good in ["\"abc\"", "abc", "\"C=12@U=34-56\"", " \"a,b\" ", "\"*\""] {
            assert_eq!(version(good).as_str(), good.trim(), "{good}");
        }
        for bad in [
            "",
            "  ",
            "\"\"",
            "*",
            "W/\"abc\"",
            "\"a\", \"b\"",
            "a,b",
            "\"a",
            "a\"b",
            "\"a b\"",
            "\"a\nb\"",
            "\"é\"",
        ] {
            assert!(Version::of(bad).is_none(), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn each_write_goes_out_under_its_own_condition() {
        let c = client(ScriptedHops::new(|seen| {
            Ok(match seen.method {
                "PUT" => reply(201, &[("ETag", "\"v2\"")], "whatever Apple says"),
                _ => reply(204, &[], ""),
            })
        }));
        let card = url("https://p12-contacts.icloud.com/1/carddavhome/card/a.vcf");
        let v1 = version("\"v1\"");
        let made = c
            .write_to_icloud(Write::Create { card: "NEW" }, &card)
            .await;
        let made = made.unwrap();
        assert!(made.accepted() && made.version == Some(version("\"v2\"")));
        let change = Write::Change {
            over: &v1,
            card: "CHANGED",
        };
        assert!(c.write_to_icloud(change, &card).await.unwrap().accepted());
        let gone = c
            .write_to_icloud(Write::Delete { version: &v1 }, &card)
            .await;
        assert!(gone.unwrap().accepted());

        let seen = c.transport.seen();
        let of = |i: usize| {
            let s = &seen[i];
            let conditions = (s.header("if-match"), s.header("if-none-match"));
            (s.method, conditions, s.body.as_deref())
        };
        assert_eq!(of(0), ("PUT", (None, Some("*")), Some("NEW")));
        assert_eq!(of(1), ("PUT", (Some("\"v1\""), None), Some("CHANGED")));
        assert_eq!(of(2), ("DELETE", (Some("\"v1\""), None), None));
        assert_eq!(
            seen[1].header("content-type"),
            Some("text/vcard; charset=utf-8")
        );
        assert_eq!(seen[2].header("content-type"), None);
        assert!(seen
            .iter()
            .all(|s| s.credentials && s.header("depth").is_none()));
    }

    /// An event's file goes out as a card does, named as what it is.
    #[tokio::test]
    async fn an_event_file_goes_out_as_a_calendar_under_the_same_conditions() {
        let c = client(ScriptedHops::new(|_| Ok(reply(204, &[], ""))));
        let file = url("https://p12-caldav.icloud.com/1/calendars/home/a.ics");
        let v1 = version("\"v1\"");
        let over = Write::Change {
            over: &v1,
            card: "EVENT",
        };
        for write in [over, Write::Delete { version: &v1 }] {
            let done = c.save_to_icloud_calendar(write, &file).await.unwrap();
            assert!(done.accepted() && done.version.is_none());
        }
        let seen = c.transport.seen();
        assert!(seen.iter().all(|s| s.header("if-match") == Some("\"v1\"")));
        assert_eq!(
            seen[0].header("content-type"),
            Some("text/calendar; charset=utf-8")
        );
        assert_eq!((seen[1].method, seen[1].body.as_deref()), ("DELETE", None));
        // And, as a card, never to a host that isn't Apple's.
        let elsewhere = url("https://caldav.example.com/a.ics");
        let sent = c.save_to_icloud_calendar(Write::Delete { version: &v1 }, &elsewhere);
        assert!(matches!(sent.await, Err(DavError::HostRefused)));
        assert_eq!(c.transport.seen().len(), 2);
    }

    /// One file goes to another calendar under its version and never over another file; a redirect isn't
    /// followed, since where it would go was named in a header.
    #[tokio::test]
    async fn an_event_file_goes_to_another_calendar_or_nowhere() {
        let from = url("https://p12-caldav.icloud.com/1/calendars/home/a.ics");
        let to = url("https://p12-caldav.icloud.com/1/calendars/work/a.ics");
        let v1 = version("\"v1\"");
        for status in [201, 204, 403, 412, 500] {
            let c = client(ScriptedHops::new(move |_| Ok(reply(status, &[], ""))));
            let done = c.move_icloud_event(&from, &to, &v1).await.unwrap();
            assert_eq!((done.status, done.accepted()), (status, status < 300));
            let seen = c.transport.seen();
            let [sent] = &seen[..] else {
                panic!("one request")
            };
            assert_eq!((sent.method, sent.body.as_deref()), ("MOVE", None));
            assert_eq!(sent.url, from.as_str());
            for (name, value) in [
                ("destination", to.as_str()),
                ("overwrite", "F"),
                ("if-match", "\"v1\""),
            ] {
                assert_eq!(sent.header(name), Some(value));
            }
        }
        let c = client(ScriptedHops::new(|_| {
            Ok(reply(
                307,
                &[("Location", "https://p9-caldav.icloud.com/a.ics")],
                "",
            ))
        }));
        assert!(c.move_icloud_event(&from, &to, &v1).await.is_err());
        assert_eq!(c.transport.seen().len(), 1);
        // Neither half may be anywhere but Apple's.
        let elsewhere = url("https://caldav.example.com/a.ics");
        for (from, to) in [(&from, &elsewhere), (&elsewhere, &to)] {
            let sent = c.move_icloud_event(from, to, &v1).await;
            assert!(matches!(sent, Err(DavError::HostRefused)));
        }
        assert_eq!(c.transport.seen().len(), 1);
    }

    #[tokio::test]
    async fn a_write_hands_every_status_back_and_only_repeats_itself_when_told_to() {
        let card = url("https://contacts.icloud.com/1/a.vcf");
        let v1 = version("v1");
        let delete = Write::Delete { version: &v1 };
        for status in [403, 404, 412, 500, 503, 504, 507] {
            let c = client(ScriptedHops::new(move |_| Ok(reply(status, &[], "words"))));
            let answer = c.write_to_icloud(delete, &card).await.unwrap();
            assert_eq!((answer.status, answer.accepted()), (status, false));
        }
        for (status, want) in [(401, DavError::SignedOut), (429, DavError::Busy(None))] {
            let c = client(ScriptedHops::new(move |_| Ok(reply(status, &[], ""))));
            assert_eq!(c.write_to_icloud(delete, &card).await.err(), Some(want));
        }
        // 307 and 308 repeat the request as it is; 301 and 302 don't promise to, so PM stops.
        for (status, hops) in [(307, 2), (308, 2), (301, 1), (302, 1)] {
            let c = client(ScriptedHops::new(move |seen| {
                Ok(if seen.url.contains("p9-") {
                    reply(204, &[], "")
                } else {
                    let there = "https://p9-contacts.icloud.com/1/a.vcf";
                    reply(status, &[("Location", there)], "")
                })
            }));
            let answer = c.write_to_icloud(delete, &card).await;
            assert_eq!(answer.is_ok(), hops == 2, "{status}");
            let seen = c.transport.seen();
            assert_eq!(seen.len(), hops);
            assert!(seen.iter().all(|s| s.header("if-match") == Some("v1")));
        }
        // Never to a host the password may not go to, whoever names it.
        let c = client(ScriptedHops::new(|_| {
            Ok(reply(307, &[("Location", "https://example.org/a.vcf")], ""))
        }));
        assert_eq!(
            c.write_to_icloud(delete, &card).await.err(),
            Some(DavError::HostRefused)
        );
        assert_eq!(c.transport.seen().len(), 1);
    }

    #[tokio::test]
    async fn a_401_is_signed_out_and_a_throttle_is_busy_with_a_capped_wait() {
        let c = client(ScriptedHops::new(|_| Ok(reply(401, &[], "secret words"))));
        assert_eq!(
            c.read(Read::Get, &url(ROOT), None).await.err(),
            Some(DavError::SignedOut)
        );
        for (status, header, want) in [
            (429, Some("30"), Some(Duration::from_secs(30))),
            (503, Some("3600"), Some(RETRY_AFTER_CAP)),
            (504, Some("later"), None),
            (503, None, None),
        ] {
            let headers: Vec<(&str, &str)> =
                header.map(|h| ("Retry-After", h)).into_iter().collect();
            let c = client(ScriptedHops::new(move |_| {
                Ok(reply(status, &headers, "body"))
            }));
            assert_eq!(
                c.read(Read::Get, &url(ROOT), None).await.err(),
                Some(DavError::Busy(want)),
                "{status} {header:?}"
            );
            // One card's GET hands a 503 or 504 back to be judged beside other cards; the wait Apple
            // asked for is remembered either way.
            let card = c.read_card(&url(ROOT)).await;
            if status == 429 {
                assert_eq!(card.err(), Some(DavError::Busy(want)));
            } else {
                assert_eq!(card.unwrap().status, status);
            }
            assert_eq!(c.asked_to_wait(), want, "{status} {header:?}");
        }
    }

    #[tokio::test]
    async fn other_statuses_are_answers_and_only_some_keep_their_body() {
        for (status, kept) in [
            (200, true),
            (207, true),
            (404, true),
            (400, false),
            (403, false),
            (412, false),
            (500, false),
        ] {
            let c = client(ScriptedHops::new(move |_| {
                Ok(reply(status, &[("ETag", "\"v1\"")], "reply words"))
            }));
            let answer = c.read(Read::Get, &url(ROOT), None).await.unwrap();
            assert_eq!(answer.status, status);
            assert_eq!(!answer.body.is_empty(), kept, "{status}");
            assert_eq!(answer.etag.as_deref(), Some("\"v1\""));
        }
    }

    #[tokio::test]
    async fn an_error_reply_that_names_a_bad_sync_token_says_so_and_keeps_no_body() {
        let c = client(ScriptedHops::new(|_| {
            Ok(reply(
                403,
                &[],
                r#"<D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>"#,
            ))
        }));
        let answer = c.read(Read::Get, &url(ROOT), None).await.unwrap();
        assert!(answer.stale_token);
        assert!(answer.body.is_empty());
        let c = client(ScriptedHops::new(|_| Ok(reply(403, &[], "nope"))));
        assert!(
            !c.read(Read::Get, &url(ROOT), None)
                .await
                .unwrap()
                .stale_token
        );
    }

    #[tokio::test]
    async fn a_reply_past_its_cap_is_refused() {
        let c = client(ScriptedHops::new(|_| {
            Ok(reply(207, &[], &"x".repeat(LISTING_CAP + 1)))
        }));
        assert_eq!(
            c.read(Read::Propfind(Depth::One), &url(ROOT), Some("<b/>"))
                .await
                .err(),
            Some(DavError::TooLarge)
        );
        // A batch of cards may be bigger than a listing may.
        let c = client(ScriptedHops::new(|_| {
            Ok(reply(207, &[], &"x".repeat(LISTING_CAP + 1)))
        }));
        assert!(c
            .read(
                Read::Report {
                    depth: Some(Depth::Zero),
                    items: true
                },
                &url(ROOT),
                Some("<m/>")
            )
            .await
            .is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_that_never_answers_is_offline_after_thirty_seconds() {
        struct Silent;
        impl Transport for Silent {
            fn send(
                &self,
                _hop: &Hop<'_>,
            ) -> impl Future<Output = Result<HopReply, DavError>> + Send {
                std::future::pending::<Result<HopReply, DavError>>()
            }
        }
        let c = Client::with_transport(
            "ramit@example.org",
            Auth::AppPassword(Secret::from("fake-app-secret-0001")),
            Silent,
        );
        let started = tokio::time::Instant::now();
        assert_eq!(
            c.read(Read::Get, &url(ROOT), None).await.err(),
            Some(DavError::Offline)
        );
        assert_eq!(started.elapsed(), REQUEST_TIMEOUT);
    }

    #[tokio::test]
    async fn one_apple_id_has_one_request_at_a_time() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        struct Slow {
            now: AtomicUsize,
            most: AtomicUsize,
        }
        impl Transport for &'static Slow {
            fn send(
                &self,
                _hop: &Hop<'_>,
            ) -> impl Future<Output = Result<HopReply, DavError>> + Send {
                let this: &'static Slow = self;
                async move {
                    let n = this.now.fetch_add(1, Ordering::SeqCst) + 1;
                    this.most.fetch_max(n, Ordering::SeqCst);
                    tokio::task::yield_now().await;
                    tokio::task::yield_now().await;
                    this.now.fetch_sub(1, Ordering::SeqCst);
                    Ok(reply(200, &[], ""))
                }
            }
        }
        let slow: &'static Slow = Box::leak(Box::new(Slow {
            now: AtomicUsize::new(0),
            most: AtomicUsize::new(0),
        }));
        let make = || {
            Client::with_transport(
                "one-at-a-time@example.org",
                Auth::AppPassword(Secret::from("fake-app-secret-0001")),
                slow,
            )
        };
        let (a, b, c) = (make(), make(), make());
        let target = url(ROOT);
        let (x, y, z) = tokio::join!(
            a.read(Read::Get, &target, None),
            b.read(Read::Get, &target, None),
            c.read(Read::Get, &target, None),
        );
        assert!(x.is_ok() && y.is_ok() && z.is_ok());
        assert_eq!(slow.most.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn errors_are_fixed_words() {
        for e in [
            DavError::Offline,
            DavError::SignedOut,
            DavError::Busy(Some(Duration::from_secs(3))),
            DavError::HostRefused,
            DavError::BadRedirect,
            DavError::TooLarge,
            DavError::Unreadable,
            DavError::Status(403),
        ] {
            let said = e.to_string();
            assert!(
                !said.contains("http") && !said.contains("icloud.com"),
                "{said}"
            );
            let as_error: Error = e.into();
            assert_eq!(as_error.to_string(), said);
        }
        assert!(matches!(Error::from(DavError::SignedOut), Error::Reauth(_)));
    }

    /// HTTP Basic is built in one place: the real transport in this file. Nothing else in the tree
    /// names it, so no other code can attach the password to a request.
    #[test]
    fn only_this_file_names_http_basic() {
        fn walk(dir: &std::path::Path, hits: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(&path, hits);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let text = std::fs::read_to_string(&path).unwrap_or_default();
                    // Built from pieces, so this line is not itself a mention.
                    if text.contains(&["basic", "auth"].join("_")) {
                        hits.push(path);
                    }
                }
            }
        }
        let mut hits = Vec::new();
        walk(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut hits,
        );
        assert_eq!(hits.len(), 1, "{hits:?}");
        // Compared by components, so Windows' `\` separators read the same.
        assert!(
            hits[0].ends_with(std::path::Path::new("dav").join("client.rs")),
            "{hits:?}"
        );
    }
}
