// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM asks Notion, with the key the person made there.
//!
//! **PM only reads.** Everything it can ask is in [`Ask`], and none of it changes anything at Notion: two of
//! them are a `POST`, because that is how Notion wants to be searched. The person is told to give the key
//! the right to read and no other, so this is the second lock, not the only one. When PM learns to write
//! (issue #1515), that is a type of its own beside this one, with a key that is allowed to.
//!
//! **The key goes to Notion and nowhere else**: in one header of the questions here. It is in no error, no
//! address and no log, and a file is fetched without it ([`File`] says from where).
//!
//! **The speed is Notion's.** A connection may ask 180 times a minute, counted over whole minutes, and PM
//! stays under that by itself ([`Pace`]).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};

use super::id::PageId;
use crate::error::Error;
use crate::net_screen;
use crate::secret::Secret;
use crate::shared_http::Shared;

/// Notion's address. The tests have a server of their own.
pub const HOME: &str = "https://api.notion.com";
/// The version of Notion's interface this was written for, which Notion keeps answering in. 2026-12-01 gives
/// only the titles of pages in a list, and would need a question for each row of a database.
const VERSION: &str = "2026-03-11";
/// How many things come in one answer, Notion's most.
const PAGE: u32 = 100;
/// The largest answer PM reads. Notion's are a few hundred kilobytes.
const MOST: usize = 64 * 1024 * 1024;

/// Everything PM can ask. `from` is where the last answer said to go on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ask {
    /// Whose key this is.
    Me,
    /// The pages and databases the key can see.
    Search {
        from: Option<String>,
    },
    Page(PageId),
    /// One property of a page, whole. A page itself holds 25 entries of it.
    Property {
        page: PageId,
        property: String,
        from: Option<String>,
    },
    Inside {
        block: PageId,
        from: Option<String>,
    },
    Block(PageId),
    Database(PageId),
    DataSource(PageId),
    /// The rows of a data source, in the order they were made, from a moment on.
    Rows {
        source: PageId,
        since: Option<String>,
        from: Option<String>,
    },
}

/// The name of a property, which comes out of somebody's page, as one step of an address. Notion gives it
/// encoded already.
fn step(name: &str) -> String {
    let mut out = String::new();
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || b"-_~%".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

impl Ask {
    fn request(&self) -> (Method, String, Vec<(&'static str, String)>, Option<Value>) {
        let get = |path: String| (Method::GET, path, Vec::new(), None);
        let paged = |path: String, from: &Option<String>| {
            let mut query = vec![("page_size", PAGE.to_string())];
            query.extend(from.clone().map(|from| ("start_cursor", from)));
            (Method::GET, path, query, None)
        };
        let post = |path: String, mut body: Value, from: &Option<String>| {
            body["page_size"] = json!(PAGE);
            if let Some(from) = from {
                body["start_cursor"] = json!(from);
            }
            (Method::POST, path, Vec::new(), Some(body))
        };
        match self {
            Ask::Me => get("/v1/users/me".into()),
            Ask::Search { from } => post(
                "/v1/search".into(),
                json!({ "sort": { "timestamp": "last_edited_time", "direction": "descending" } }),
                from,
            ),
            Ask::Page(id) => get(format!("/v1/pages/{id}")),
            Ask::Property {
                page,
                property,
                from,
            } => paged(
                format!("/v1/pages/{page}/properties/{}", step(property)),
                from,
            ),
            Ask::Inside { block, from } => paged(format!("/v1/blocks/{block}/children"), from),
            Ask::Block(id) => get(format!("/v1/blocks/{id}")),
            Ask::Database(id) => get(format!("/v1/databases/{id}")),
            Ask::DataSource(id) => get(format!("/v1/data_sources/{id}")),
            Ask::Rows {
                source,
                since,
                from,
            } => {
                let mut body = json!({
                    "sorts": [{ "timestamp": "created_time", "direction": "ascending" }],
                });
                if let Some(since) = since {
                    body["filter"] = json!({
                        "timestamp": "created_time",
                        "created_time": { "on_or_after": since },
                    });
                }
                post(format!("/v1/data_sources/{source}/query"), body, from)
            }
        }
    }
}

/// Why there is no answer.
#[derive(Debug)]
pub enum Fault {
    /// Notion doesn't know the key: mistyped, taken back or run out.
    Key,
    /// The key may not do that: it has no right to read, or Notion's administrator said no.
    NotAllowed,
    /// Not there, or not shared with the key. Notion doesn't say which.
    NotFound,
    /// Notion is busy, and stayed so for as long as PM waited.
    Busy,
    /// Notion doesn't answer, or this computer isn't online.
    Unreachable,
    /// The person pressed Stop.
    Stopped,
    /// Anything else, by the number Notion answered with.
    Odd(u16),
}

impl Fault {
    /// Whether the next page would end the same way, so that there is no use in going on.
    pub fn ends_it(&self) -> bool {
        !matches!(self, Fault::NotAllowed | Fault::NotFound | Fault::Odd(_))
    }

    pub fn words(&self) -> String {
        match self {
            Fault::Key => "Notion doesn't accept this key. It may be mistyped, or switched off or run out at Notion.".into(),
            Fault::NotAllowed => "Notion says this key isn't allowed to read that. Give the connection the right to read content, then try again.".into(),
            Fault::NotFound => "Notion can't find that, or it isn't shared with PM's connection any more.".into(),
            Fault::Busy => "Notion is too busy to answer right now. Try again in a few minutes.".into(),
            Fault::Unreachable => "PM can't reach Notion. Check your internet connection, then try again.".into(),
            Fault::Stopped => "Stopped.".into(),
            Fault::Odd(status) => format!("Notion gave an answer PM can't use ({status})."),
        }
    }
}

impl From<Fault> for Error {
    fn from(fault: Fault) -> Error {
        Error::Other(fault.words())
    }
}

pub type Answer<T> = std::result::Result<T, Fault>;

/// What may be asked at once, and how much comes back in a second: together less than the 180 of any minute.
const AT_ONCE: f64 = 20.0;
const PER_SECOND: f64 = 2.6;
const _: () = assert!(AT_ONCE + 60.0 * PER_SECOND < 180.0);

/// How fast PM asks. One for all of PM, since Notion counts by the connection.
pub struct Pace(Mutex<(f64, Option<Instant>)>);

impl Pace {
    pub const fn new() -> Pace {
        Pace(Mutex::new((AT_ONCE, None)))
    }

    /// Take one question, or say how long until there is one.
    fn take(&self, now: Instant) -> Option<Duration> {
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let passed = kept
            .1
            .map_or(0.0, |at| now.saturating_duration_since(at).as_secs_f64());
        let left = (kept.0 + passed * PER_SECOND).min(AT_ONCE);
        *kept = (left, Some(now));
        if left >= 1.0 {
            kept.0 -= 1.0;
            return None;
        }
        Some(Duration::from_secs_f64((1.0 - left) / PER_SECOND).max(Duration::from_millis(1)))
    }

    /// Notion counted more than PM did (something else uses the same connection).
    fn empty(&self) {
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        *kept = (0.0, Some(Instant::now()));
    }
}

static PACE: Pace = Pace::new();
static SHARED: Shared = Shared::new();

/// How often one question is asked again, while Notion is busy and while it can't be reached.
const TRIES: u32 = 7;
/// The longest PM waits before it asks again, whatever Notion says.
const LONGEST: u64 = 90;

/// A flag somebody sets to end the work, and waiting that minds it.
#[derive(Clone, Default)]
pub struct Stop(Arc<AtomicBool>);

impl Stop {
    pub fn press(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn is_pressed(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    async fn wait(&self, long: Duration) -> Answer<()> {
        let until = Instant::now() + long;
        loop {
            if self.is_pressed() {
                return Err(Fault::Stopped);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            tokio::time::sleep(left.min(Duration::from_millis(200))).await;
        }
    }
}

pub struct Client {
    home: String,
    key: Secret,
    pub stop: Stop,
    pace: &'static Pace,
    /// A second of waiting, which the tests make shorter.
    second: Duration,
}

/// What one try came to.
enum Try {
    Done(Value),
    Again(Duration),
}

impl Client {
    pub fn new(key: Secret, stop: Stop) -> Client {
        Client {
            home: HOME.into(),
            key,
            stop,
            pace: &PACE,
            second: Duration::from_secs(1),
        }
    }

    #[cfg(test)]
    pub fn at(home: &str, key: &str) -> Client {
        Client {
            home: home.into(),
            key: key.into(),
            stop: Stop::default(),
            pace: Box::leak(Box::new(Pace::new())),
            second: Duration::from_millis(1),
        }
    }

    pub async fn ask(&self, ask: &Ask) -> Answer<Value> {
        let mut last = Fault::Busy;
        for tried in 0..TRIES {
            while let Some(wait) = self.pace.take(Instant::now()) {
                self.stop.wait(wait).await?;
            }
            if self.stop.is_pressed() {
                return Err(Fault::Stopped);
            }
            let wait = match self.once(ask, tried).await {
                Ok(Try::Done(answer)) => return Ok(answer),
                Ok(Try::Again(wait)) => {
                    last = Fault::Busy;
                    wait
                }
                Err(Fault::Unreachable) if tried < 3 => {
                    last = Fault::Unreachable;
                    self.second * (1 << tried)
                }
                Err(fault) => return Err(fault),
            };
            self.stop.wait(wait).await?;
        }
        Err(last)
    }

    async fn once(&self, ask: &Ask, tried: u32) -> Answer<Try> {
        let (method, path, query, body) = ask.request();
        let url = format!("{}{path}", self.home);
        let (status, after, body) = SHARED
            .read(|client| {
                let mut request = client
                    .request(method.clone(), &url)
                    .bearer_auth(self.key.expose())
                    .header("Notion-Version", VERSION)
                    .query(&query);
                if let Some(body) = &body {
                    request = request.json(body);
                }
                async move {
                    let reply = request.send().await?;
                    let status = reply.status();
                    let after = reply
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok()?.trim().parse::<u64>().ok());
                    let mut text = Vec::new();
                    let mut stream = reply.bytes_stream();
                    while let Some(piece) = stream.next().await {
                        text.extend_from_slice(&piece?);
                        if text.len() > MOST {
                            return Ok((status, after, None));
                        }
                    }
                    Ok((status, after, Some(text)))
                }
            })
            .await
            // What went wrong on the way names nothing but Notion, and there is nothing to do with it.
            .map_err(|_| Fault::Unreachable)?;
        let odd = || Fault::Odd(status.as_u16());
        let said: Value = match body {
            Some(text) => serde_json::from_slice(&text).unwrap_or(Value::Null),
            None => return Err(odd()),
        };
        if status.is_success() {
            return if said.is_object() {
                Ok(Try::Done(said))
            } else {
                Err(odd())
            };
        }
        let seconds = |n: u64| self.second * n.min(LONGEST) as u32;
        match (status, said["code"].as_str().unwrap_or_default()) {
            (_, "public_api_request_blocked") => Err(Fault::NotAllowed),
            (StatusCode::UNAUTHORIZED, _) => Err(Fault::Key),
            (StatusCode::FORBIDDEN, _) => Err(Fault::NotAllowed),
            (StatusCode::NOT_FOUND, _) => Err(Fault::NotFound),
            (StatusCode::TOO_MANY_REQUESTS, _) => {
                self.pace.empty();
                Ok(Try::Again(seconds(after.unwrap_or(1 << tried).max(1))))
            }
            (StatusCode::CONFLICT, _) => Ok(Try::Again(seconds(1))),
            (status, _) if status.is_server_error() => {
                Ok(Try::Again(seconds(after.unwrap_or(1 << tried).max(1))))
            }
            _ => Err(odd()),
        }
    }
}

// --- files --------------------------------------------------------------------------------------------

/// Where the bytes of a file go, a piece at a time. False ends it: there are more than wanted.
pub trait Sink: Send {
    fn take(&mut self, piece: &[u8]) -> crate::error::Result<bool>;
    /// The fetch broke off and begins again.
    fn again(&mut self) -> crate::error::Result<()>;
}

/// How long PM waits for the next piece of a file.
const QUIET: Duration = Duration::from_secs(60);
const HOPS: usize = 4;

/// Fetch a file Notion keeps. Its address carries the right to read it for an hour, so it gets no key, and
/// the address is in no error either. It comes out of an answer of Notion's, but an answer of anybody's may
/// not lead PM into the person's own network: only a public address is asked, over https.
///
/// False: the sink wanted no more.
pub async fn fetch_file(url: &str, sink: &mut dyn Sink, stop: &Stop) -> Answer<bool> {
    let mut tries = 0;
    loop {
        match fetch_once(url, sink, stop).await {
            Err(Fault::Unreachable) if tries < 2 => {
                tries += 1;
                sink.again().map_err(|_| Fault::Odd(0))?;
                stop.wait(Duration::from_secs(2 * tries)).await?;
            }
            other => return other,
        }
    }
}

async fn fetch_once(url: &str, sink: &mut dyn Sink, stop: &Stop) -> Answer<bool> {
    let mut url = reqwest::Url::parse(url).map_err(|_| Fault::NotFound)?;
    for _ in 0..HOPS {
        if url.scheme() != "https" {
            return Err(Fault::NotAllowed);
        }
        let host = url.host_str().ok_or(Fault::NotFound)?.to_string();
        let port = url.port_or_known_default().unwrap_or(443);
        let at =
            net_screen::resolve_and_screen(&host, port)
                .await
                .map_err(|refused| match refused {
                    net_screen::Refusal::NotPublic => Fault::NotAllowed,
                    net_screen::Refusal::Unresolved => Fault::Unreachable,
                })?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(QUIET)
            .resolve_to_addrs(&host, &at)
            .build()
            .map_err(|_| Fault::Unreachable)?;
        let reply = client
            .get(url.clone())
            .send()
            .await
            .map_err(|_| Fault::Unreachable)?;
        if reply.status().is_redirection() {
            let to = reply.headers().get("location");
            let to = to
                .and_then(|v| v.to_str().ok())
                .ok_or(Fault::NotFound)?
                .to_string();
            url = url.join(&to).map_err(|_| Fault::NotFound)?;
            continue;
        }
        if !reply.status().is_success() {
            return Err(match reply.status() {
                status if status.is_server_error() => Fault::Unreachable,
                _ => Fault::NotFound,
            });
        }
        let mut stream = reply.bytes_stream();
        while let Some(piece) = stream.next().await {
            if stop.is_pressed() {
                return Err(Fault::Stopped);
            }
            let piece = piece.map_err(|_| Fault::Unreachable)?;
            if !sink.take(&piece).map_err(|_| Fault::Odd(0))? {
                return Ok(false);
            }
        }
        return Ok(true);
    }
    Err(Fault::NotFound)
}

#[cfg(test)]
#[path = "api_tests.rs"]
mod tests;
