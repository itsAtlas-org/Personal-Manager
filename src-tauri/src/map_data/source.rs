// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where the map comes from, and the only way map data reaches the network (INVARIANTS.md I-44): this
//! is the one file that knows an address. What asks for a square gives three whole numbers
//! ([`Square`]); the site, the path and the headers are written here.
//!
//! **The site** is OpenFreeMap: no key, no account, and its terms (19-12-2026) allow this use, with a
//! `User-Agent` that names the program and the credit always on screen. Its own description of the map
//! ([`SHEET`], a TileJSON) says which build is current, and the addresses are per build. PM takes that
//! one word out of it and nothing else: an address in it that isn't exactly the shape this file knows
//! is no answer, and the last good build stays in use.
//!
//! **A request** goes through the fetch core a mod's `net.fetch` uses (`mods::netfetch`): https to this
//! exact host, looked up and screened each time, pinned, no proxy, and here no redirect at all. At most
//! [`AT_ONCE`] squares that someone looks at are on the wire; the rest wait their turn, they are not
//! refused. The squares of an area ([`Source::square_of`]) don't share those turns: the download counts
//! its own (`download`).
//!
//! **A second site**, GeoNames ([`LISTS_HOST`]), has the lists that say where a postcode or a town is
//! ([`Source::list`], for `lists`). It goes by the same rules, and learns that the world's lists are asked for.
//!
//! **Nothing here is logged**, and a failure is one of [`FetchError`]'s bare words: which square failed
//! is where someone looked.

use std::io::Read;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use flate2::read::GzDecoder;
use reqwest::Url;
use serde::Deserialize;
use tokio::sync::Semaphore;
use tokio::time::Instant;

use crate::mods::netfetch::{self, Failure, FetchError, FetchRequest, HopFetcher, Method, Policy};

const HOST: &str = "tiles.openfreemap.org";
/// Where the lists of postcodes and towns come from (`lists`).
const LISTS_HOST: &str = "download.geonames.org";
/// The countries whose own file has only the first half of each code: the whole ones are in another.
pub(super) const WHOLE_ELSEWHERE: [&str; 3] = ["CA", "GB", "NL"];
/// A list as it arrives, zipped. The largest is the one of all countries, 20 MB.
pub const MAX_LIST: usize = 32 << 20;
/// How long one may take in all, on a slow line, and how long without another byte of it.
const LIST_TOTAL: Duration = Duration::from_secs(20 * 60);
const LIST_IDLE: Duration = Duration::from_secs(60);
/// The site's description of its map, a TileJSON.
const SHEET: &str = "/planet";
/// Who is asking, as the site's terms want it: the program and where to find its makers. No version and
/// nothing about the person.
const USER_AGENT: &str = "PM-map/1 (+https://github.com/itsAtlas-org/Personal-Manager)";

/// The credit until the site's own has been read, and whenever that can't be used: what its terms and
/// OpenStreetMap's ask for, in the site's words.
pub const CREDIT: &str = "OpenFreeMap © OpenMapTiles Data from OpenStreetMap";

/// The closest squares the site has.
pub const MAX_ZOOM: u32 = 14;
/// Town level: the closest PM streams for a page that shows people, unless the person said otherwise. A
/// square is about 24 km wide in the UK.
pub const TOWN_ZOOM: u32 = 10;

/// Requests on the wire at one time, over every mod and frame.
pub const AT_ONCE: usize = 6;
/// A square as it arrives, and unpacked.
pub const MAX_PACKED: usize = 2 << 20;
pub const MAX_UNPACKED: usize = 8 << 20;
const MAX_SHEET: usize = 256 << 10;
/// One request, its lookup and connection included. Waiting for a turn isn't counted.
const TOTAL: Duration = Duration::from_secs(15);
const CONNECT: Duration = Duration::from_secs(10);

/// How long the site's description is believed, how soon it is asked for again when that failed but an
/// earlier one still serves, and when none does. A build is made weekly.
const SHEET_LASTS: Duration = Duration::from_secs(24 * 60 * 60);
const SHEET_RETRY: Duration = Duration::from_secs(10 * 60);
const SHEET_RETRY_WITHOUT: Duration = Duration::from_secs(5);
/// How soon a missing square may have the description asked for again.
const SHEET_DOUBTED_AFTER: Duration = Duration::from_secs(60);

/// One square of the map, by the usual numbering. No `Debug`: where someone looked has no business in a
/// log line, a panic or an error.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Square {
    z: u32,
    x: u32,
    y: u32,
}

impl Square {
    /// The square, if there is one by those numbers: `z` to [`MAX_ZOOM`], and `x` and `y` below 2^z.
    pub fn new(z: u32, x: u32, y: u32) -> Option<Self> {
        (z <= MAX_ZOOM && x < 1 << z && y < 1 << z).then_some(Self { z, x, y })
    }

    pub fn numbers(self) -> (u32, u32, u32) {
        (self.z, self.x, self.y)
    }

    /// Whether it is nearer than town level.
    pub fn is_near(self) -> bool {
        self.z > TOWN_ZOOM
    }
}

/// A square as it arrived. Both are empty for bare land, where nothing is mapped.
pub struct Arrived {
    /// As it came, which is how it is kept.
    pub packed: Vec<u8>,
    /// Unpacked, which is how it is drawn.
    pub data: Vec<u8>,
}

/// Why nothing came: the site couldn't be reached, or it answered with something that is no use. A person
/// who waits for an area is told which; a mod that asks for a square is told the error in it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Fault {
    NoAnswer(FetchError),
    BadAnswer(FetchError),
}

impl Fault {
    /// The site has no such thing any more, or what it sent isn't one.
    const NO_USE: Self = Self::BadAnswer(FetchError::Unavailable);

    fn of(e: FetchError) -> Self {
        match e {
            FetchError::NotPublic
            | FetchError::Unresolved
            | FetchError::Unavailable
            | FetchError::Timeout => Self::NoAnswer(e),
            FetchError::BadUrl
            | FetchError::BadRequest
            | FetchError::TooManyRedirects
            | FetchError::BadRedirect
            | FetchError::TooLarge => Self::BadAnswer(e),
        }
    }

    fn error(self) -> FetchError {
        match self {
            Self::NoAnswer(e) | Self::BadAnswer(e) => e,
        }
    }
}

/// A square that didn't come.
#[derive(Clone, Copy)]
pub struct Missed {
    pub fault: Fault,
    /// How many bytes the try brought all the same: the site's terms count those too. The most a square may
    /// be, where that isn't known.
    pub brought: u64,
}

impl Missed {
    fn of(e: FetchError) -> Self {
        let brought = match e {
            // Nobody was asked.
            FetchError::NotPublic | FetchError::Unresolved | FetchError::BadUrl => 0,
            _ => MAX_PACKED as u64,
        };
        Self {
            fault: Fault::of(e),
            brought,
        }
    }
}

/// The site as this run knows it.
pub struct Source<F> {
    net: F,
    wire: Semaphore,
    /// Held while the description is being fetched, so many squares wait for one request.
    sheet: tokio::sync::Mutex<Sheet>,
    credit: Mutex<Credit>,
}

/// The current build's name, or why there is none.
struct Sheet {
    build: Result<String, Fault>,
    /// When the description was last asked for, whatever came of it.
    asked_at: Option<Instant>,
    /// When to ask again; `None` for now.
    next: Option<Instant>,
}

struct Credit {
    text: String,
    /// It changed since [`Source::credit_news`] was last asked.
    news: bool,
}

/// What PM reads of the site's description. Everything else in it is ignored.
#[derive(Deserialize)]
struct SheetJson {
    tiles: Vec<String>,
    #[serde(default)]
    scheme: Option<String>,
    #[serde(default)]
    attribution: Option<String>,
}

const fn policy(max_body: usize) -> Policy {
    Policy {
        max_redirects: 0,
        total: TOTAL,
        connect: CONNECT,
        idle: None,
        max_body,
        user_agent: Some(USER_AGENT),
        system_proxy: false,
    }
}

/// The rule for an address PM will dial for the map: https on its usual port, that exact host, and
/// nothing before it. The addresses are all made here, so this only says no when this file is wrong.
fn allowed(url: &Url, host: &str) -> Result<(), ()> {
    let ours = url.scheme() == "https"
        && url.port().is_none()
        && url.host_str() == Some(host)
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none();
    ours.then_some(()).ok_or(())
}

impl<F: HopFetcher> Source<F> {
    pub fn new(net: F) -> Self {
        Self {
            net,
            wire: Semaphore::new(AT_ONCE),
            sheet: tokio::sync::Mutex::new(Sheet {
                build: Err(Fault::NoAnswer(FetchError::Unavailable)),
                asked_at: None,
                next: None,
            }),
            credit: Mutex::new(Credit {
                text: CREDIT.to_owned(),
                news: false,
            }),
        }
    }

    /// The network edge, for a test to script and to count at.
    #[cfg(test)]
    pub fn net(&self) -> &F {
        &self.net
    }

    /// The credit to show with the map, as plain text.
    pub fn credit(&self) -> String {
        self.lock_credit().text.clone()
    }

    /// Whether the credit changed since this was last asked.
    pub fn credit_news(&self) -> bool {
        std::mem::take(&mut self.lock_credit().news)
    }

    fn lock_credit(&self) -> std::sync::MutexGuard<'_, Credit> {
        self.credit.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Fetch one square, once it is its turn. What comes back unpacks and looks like map data, or is
    /// empty. Dropping this stops the request.
    pub async fn square(&self, at: Square) -> Result<Arrived, FetchError> {
        let _turn = self
            .wire
            .acquire()
            .await
            .map_err(|_| FetchError::Unavailable)?;
        let build = self.build().await.map_err(Fault::error)?;
        let got = self.square_of(&build, at).await;
        got.map_err(|missed| missed.fault.error())
    }

    /// The build to download an area from, one for all the squares of a part so that they fit together. The
    /// site is asked for its word each time: a person pressed a button for this, and the last build may be
    /// gone.
    pub async fn build_for_a_part(&self) -> Result<String, Fault> {
        self.sheet.lock().await.next = None;
        self.build().await
    }

    /// Fetch one square of `build`, now. What comes back unpacks and looks like map data, or is empty.
    /// Dropping this stops the request.
    pub async fn square_of(&self, build: &str, at: Square) -> Result<Arrived, Missed> {
        let (z, x, y) = at.numbers();
        let path = format!("/planet/{build}/{z}/{x}/{y}.pbf");
        let (status, mut packed) = self.get(&path, MAX_PACKED).await.map_err(Missed::of)?;
        let brought = packed.len() as u64;
        let missed = |fault| Missed { fault, brought };
        match status {
            200 | 204 => {
                let data = unpack(&packed).map_err(|e| missed(Fault::BadAnswer(e)))?;
                if !is_map_data(&data) {
                    return Err(missed(Fault::NO_USE));
                }
                if data.is_empty() {
                    packed.clear();
                }
                Ok(Arrived { packed, data })
            }
            404 | 410 => {
                self.doubt(build).await;
                Err(missed(Fault::NO_USE))
            }
            _ => Err(missed(Fault::NO_USE)),
        }
    }

    /// Fetch the list by that name (`lists::is_name`), zipped as it comes. `None` when GeoNames has none.
    /// Dropping this stops the request.
    pub async fn list(&self, name: &str) -> Result<Option<Vec<u8>>, Fault> {
        let path = if name == super::lists::TOWNS {
            "/export/dump/cities500.zip".to_owned()
        } else if name == super::lists::WORLD {
            "/export/zip/allCountries.zip".to_owned()
        } else if WHOLE_ELSEWHERE.contains(&name) {
            ["/export/zip/", name, "_full.csv.zip"].concat()
        } else {
            ["/export/zip/", name, ".zip"].concat()
        };
        let policy = Policy {
            total: LIST_TOTAL,
            idle: Some(LIST_IDLE),
            ..policy(MAX_LIST)
        };
        let got = self.ask(LISTS_HOST, &path, &policy, Vec::new()).await;
        match got.map_err(Fault::of)? {
            (200, zipped) => Ok(Some(zipped)),
            (404 | 410, _) => Ok(None),
            _ => Err(Fault::NO_USE),
        }
    }

    /// One request to the map's site: its status and body.
    async fn get(&self, path: &str, max_body: usize) -> Result<(u16, Vec<u8>), FetchError> {
        let gzip = vec![("accept-encoding".into(), "gzip".into())];
        self.ask(HOST, path, &policy(max_body), gzip).await
    }

    async fn ask(
        &self,
        host: &str,
        path: &str,
        policy: &Policy,
        headers: Vec<(String, String)>,
    ) -> Result<(u16, Vec<u8>), FetchError> {
        let url = Url::parse(&format!("https://{host}{path}")).map_err(|_| FetchError::BadUrl)?;
        let request = FetchRequest {
            method: Method::Get,
            url,
            headers,
            first_hop_headers: Vec::new(),
            body: None,
        };
        match netfetch::fetch(&self.net, request, policy, |url| allowed(url, host)).await {
            Ok(reply) => Ok((reply.status, reply.body)),
            Err(Failure::Refused(())) => Err(FetchError::BadUrl),
            Err(Failure::Fetch(e)) => Err(e),
        }
    }

    /// The build the site serves now: the one known, or the site's word for it when that is due.
    async fn build(&self) -> Result<String, Fault> {
        let mut sheet = self.sheet.lock().await;
        if sheet.next.is_none_or(|next| next <= Instant::now()) {
            let read = self.read_sheet().await;
            let now = Instant::now();
            sheet.asked_at = Some(now);
            let wait = match (read, &sheet.build) {
                (Ok(build), _) => {
                    sheet.build = Ok(build);
                    SHEET_LASTS
                }
                // The last good one serves on.
                (Err(_), Ok(_)) => SHEET_RETRY,
                (Err(e), Err(_)) => {
                    sheet.build = Err(e);
                    SHEET_RETRY_WITHOUT
                }
            };
            sheet.next = Some(now + wait);
        }
        sheet.build.clone()
    }

    async fn read_sheet(&self) -> Result<String, Fault> {
        let (status, body) = self.get(SHEET, MAX_SHEET).await.map_err(Fault::of)?;
        if status != 200 {
            return Err(Fault::NO_USE);
        }
        let text = unpack(&body).map_err(Fault::BadAnswer)?;
        let sheet: SheetJson = serde_json::from_slice(&text).map_err(|_| Fault::NO_USE)?;
        if sheet.scheme.is_some_and(|s| s != "xyz") {
            return Err(Fault::NO_USE);
        }
        let build = sheet
            .tiles
            .iter()
            .find_map(|address| build_in(address))
            .ok_or(Fault::NO_USE)?
            .to_owned();
        let said = sheet.attribution.as_deref().and_then(credit_text);
        let text = said.unwrap_or_else(|| CREDIT.to_owned());
        let mut credit = self.lock_credit();
        if credit.text != text {
            *credit = Credit { text, news: true };
        }
        Ok(build)
    }

    /// A square of `build` wasn't there: the site may have taken that build away, so its description is
    /// asked for again before the next square, unless it was only just asked for. That counts an asking
    /// that failed, or a site that is half away would be asked once for every square it doesn't have.
    async fn doubt(&self, build: &str) {
        let mut sheet = self.sheet.lock().await;
        let settled = sheet
            .asked_at
            .is_none_or(|at| at.elapsed() >= SHEET_DOUBTED_AFTER);
        if settled && sheet.build.as_deref() == Ok(build) {
            sheet.next = None;
        }
    }
}

/// The build's name in one of the description's addresses, if the address is exactly
/// `https://<this host>/planet/<letters, digits, _>/{z}/{x}/{y}.pbf`.
fn build_in(address: &str) -> Option<&str> {
    let build = address
        .strip_prefix("https://")?
        .strip_prefix(HOST)?
        .strip_prefix("/planet/")?
        .strip_suffix("/{z}/{x}/{y}.pbf")?;
    let named = !build.is_empty()
        && build.len() <= 64
        && build
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_');
    named.then_some(build)
}

/// What `packed` holds: unpacked when it is gzip (by its first two bytes, which no square starts with),
/// as it is otherwise. Refused past [`MAX_UNPACKED`], however small it came, and when it is damaged.
pub fn unpack(packed: &[u8]) -> Result<Vec<u8>, FetchError> {
    if !packed.starts_with(&[0x1f, 0x8b]) {
        return Ok(packed.to_vec());
    }
    let mut data = Vec::new();
    GzDecoder::new(packed)
        .take(MAX_UNPACKED as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| FetchError::Unavailable)?;
    if data.len() > MAX_UNPACKED {
        return Err(FetchError::TooLarge);
    }
    Ok(data)
}

/// Whether `data` has the outline of a square: pieces one after the other, each with its length in
/// front, to the very end (a vector tile's layers). A page of words, or a square cut short, doesn't, and
/// would otherwise be kept for a month. Nothing at all does: that is bare land.
fn is_map_data(data: &[u8]) -> bool {
    /// The number at `*at`, protobuf's way, or `None` where it runs off the end.
    fn number(data: &[u8], at: &mut usize) -> Option<u64> {
        let mut value = 0u64;
        for shift in (0..64).step_by(7) {
            let byte = *data.get(*at)?;
            *at += 1;
            value |= u64::from(byte & 0x7f) << shift;
            if byte < 0x80 {
                return Some(value);
            }
        }
        None
    }
    let mut at = 0;
    while at < data.len() {
        let Some(tag) = number(data, &mut at) else {
            return false;
        };
        let next = number(data, &mut at)
            .and_then(|length| usize::try_from(length).ok())
            .and_then(|length| at.checked_add(length));
        match next {
            Some(next) if tag & 7 == 2 && next <= data.len() => at = next,
            _ => return false,
        }
    }
    true
}

/// The longest credit PM shows.
const MAX_CREDIT_CHARS: usize = 200;

/// The site's credit, which it writes as HTML links, as one line of plain text: the tags out, the few
/// characters HTML spells differently put right, and no angle bracket left whatever it held. `None` when
/// what is left doesn't name OpenStreetMap, whose data it is.
fn credit_text(html: &str) -> Option<String> {
    let mut text = String::new();
    let mut rest = html;
    while let Some(open) = rest.find('<') {
        text.push_str(&rest[..open]);
        rest = rest[open..]
            .find('>')
            .map_or("", |end| &rest[open + end + 1..]);
    }
    text.push_str(rest);
    for (name, character) in [
        ("&copy;", "©"),
        ("&#169;", "©"),
        ("&#xA9;", "©"),
        ("&nbsp;", " "),
        ("&quot;", "\""),
        ("&#39;", "'"),
        ("&lt;", " "),
        ("&gt;", " "),
        // Last, so that nothing it brings back is read again.
        ("&amp;", "&"),
    ] {
        text = text.replace(name, character);
    }
    let plain: String = text
        .chars()
        .map(|c| {
            if c.is_control() || c == '<' || c == '>' {
                ' '
            } else {
                c
            }
        })
        .collect();
    let line = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    (line.contains("OpenStreetMap") && line.chars().count() <= MAX_CREDIT_CHARS).then_some(line)
}

#[cfg(test)]
#[path = "source_tests.rs"]
mod tests;
