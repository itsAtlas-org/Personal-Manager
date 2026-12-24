// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The address search: one request to a Photon server (komoot's free OpenStreetMap search, or one
//! the person runs), made only when they press Find in the People editor or on a saved address.
//!
//! **What leaves the computer.** The text of that one address field (its line breaks as commas), a
//! language code, the fixed `User-Agent` [`USER_AGENT`], and the IP address every request carries.
//! Never a name, another detail, a PM id, the computer's own location or an account. Nothing is
//! sent while typing or on save. The request goes from Rust, as the webview's CSP allows no outside
//! connections.
//!
//! **Rules of the request** (all in this file, pure and tested offline): https to a public host, or
//! plain http only to this computer or a private network (a self-hosted server); no redirect, ever;
//! 5 s for the whole thing; a reply read to 256 KB and no further; every string clipped; at most
//! [`MAX_MATCHES`] matches; at most one request a second for the whole app. It reuses the shared
//! fetch core ([`crate::mods::netfetch`]) so a public host is resolved, screened and pinned like a
//! calendar feed's. Errors are categories ([`SearchError`]), never the reply's body, the typed text
//! or an address: no log line carries any of them either.
//!
//! **Not here:** anything about people. This file names nothing from `people::`; the command that
//! turns a [`Place`] into an address's parts is `commands::search_places`, over
//! `people::address_format`. Consent is per computer AND per server ([`consent_subject`], in
//! `location::opt_in`'s `PLACES` record: a changed service address asks again) and the
//! service address and the off switch are one `settings` row, [`SETTING`]: neither is in the
//! webview's allow-list, so only the commands at the foot of this file touch them.

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::OnceLock;
use std::time::Duration;

use reqwest::Url;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Webview};
use tokio::time::Instant;

use crate::db;
use crate::error::{Error, Result};
use crate::location::opt_in;
use crate::mods::netfetch::{
    self, FetchError, FetchRequest, Headers, HopFetcher, HopReply, HopRequest, Method, Policy,
};
use crate::net_screen::{self, Refusal};
use crate::AppState;

/// The `settings` key: the service address and the off switch, one JSON record
/// `{"v":1,"on":true,"url":"https://..."}`. Absent, or not ours, reads as on with the default.
pub(crate) const SETTING: &str = "places_service";

/// komoot's public Photon server, "for very occasional searches" (its README).
pub const DEFAULT_SERVICE: &str = "https://photon.komoot.io";

/// The fixed `User-Agent`: no PM version, no machine, no person.
pub const USER_AGENT: &str = "PM-places/1";

/// Most matches one search shows.
pub const MAX_MATCHES: usize = 6;

/// The reply is read to this and no further.
const MAX_REPLY_BYTES: usize = 256 * 1024;

/// The whole request, lookup to last byte.
const TOTAL: Duration = Duration::from_secs(5);

/// The least time between two requests, start to start, across the whole app.
const MIN_GAP: Duration = Duration::from_secs(1);

/// The longest search text sent, in characters.
const QUERY_MAX: usize = 200;

/// The longest any reply string kept, in characters.
const CLIP: usize = 120;

const FORMAT: u32 = 1;

// --- one match ---------------------------------------------------------------------------------

/// One match from Photon: the fields of its GeoJSON feature PM reads, clipped. Public landmark and
/// place data from a reply, never a contact's.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Place {
    pub name: String,
    pub housenumber: String,
    pub street: String,
    pub postcode: String,
    pub city: String,
    pub district: String,
    pub locality: String,
    pub county: String,
    pub state: String,
    pub country: String,
    /// ISO 3166-1 alpha-2, as Photon gives it.
    pub countrycode: String,
    /// Photon's `type`: `house`, `street`, `locality`, `district`, `city`, `county`, `state`,
    /// `country` or `other`.
    pub kind: String,
    pub osm_key: String,
    pub osm_value: String,
    pub lat: f64,
    pub lon: f64,
}

/// How exact a match is, from the match itself: Photon's `type`, and for `other` (a feature that is
/// none of the address levels: a postcode area, a shop, a park) what it carries.
pub fn precision_of(p: &Place) -> &'static str {
    match p.kind.as_str() {
        "house" => "building",
        "street" => "street",
        "city" | "district" | "locality" => "city",
        "county" | "state" => "region",
        "country" => "country",
        _ if p.osm_value == "postcode" => "postcode",
        _ if !p.housenumber.is_empty() => "building",
        _ if !p.street.is_empty() => "street",
        _ if !(p.city.is_empty() && p.locality.is_empty() && p.district.is_empty()) => "city",
        _ if !p.state.is_empty() || !p.county.is_empty() => "region",
        _ => "country",
    }
}

/// The dropdown's first line: the place's name and its street on one line ("Adlon Kempinski, Unter
/// den Linden 77"), without saying the same words twice. `street` is the street with its number in
/// the order the country writes them (`people::address_format::street_line`, which this file may not
/// name), or empty.
pub fn title_of(p: &Place, street: &str) -> String {
    let (name, street) = (p.name.trim(), street.trim());
    let said_twice = !name.is_empty()
        && !street.is_empty()
        && (name.to_lowercase().contains(&street.to_lowercase())
            || street.to_lowercase().contains(&name.to_lowercase()));
    let shown = match (name.is_empty(), street.is_empty(), said_twice) {
        (false, false, false) => format!("{name}, {street}"),
        (false, _, _) => name.to_string(),
        (true, false, _) => street.to_string(),
        // A match with neither (a postcode area): what it is called by its town.
        (true, true, _) => first_of(&[
            &p.city,
            &p.locality,
            &p.district,
            &p.county,
            &p.state,
            &p.country,
        ])
        .to_string(),
    };
    // A name that holds the street (and more) stays whole; one the street holds gives way to it.
    if said_twice && street.to_lowercase().contains(&name.to_lowercase()) && !name.is_empty() {
        return street.to_string();
    }
    shown
}

fn first_of<'a>(options: &[&'a str]) -> &'a str {
    options
        .iter()
        .copied()
        .find(|s| !s.is_empty())
        .unwrap_or("")
}

/// The dropdown's second line: what kind of place it is when that is coarser than a street ("Town",
/// "Region", "Country": "Lisbon" is both a city and a county), then its town, region and country,
/// leaving out anything the first line (`title`) already says.
pub fn subtitle_of(p: &Place, title: &str) -> String {
    let title = title.to_lowercase();
    let mut parts: Vec<String> = Vec::new();
    let mut push = |s: &str| {
        let s = s.trim();
        if !s.is_empty()
            && s.to_lowercase() != title
            && !parts.iter().any(|x| x.eq_ignore_ascii_case(s))
        {
            parts.push(s.to_string());
        }
    };
    push(first_of(&[&p.city, &p.locality, &p.district]));
    push(&p.county);
    push(&p.state);
    push(&p.country);
    let place = parts.join(", ");
    let kind = match precision_of(p) {
        // Photon's "city" is any town or village. A district or a locality is as exact on the map, but
        // may be a garden or a square: its line says where it is instead.
        "city" if p.kind == "city" => "Town",
        "region" => "Region",
        "country" => "Country",
        "postcode" => "Postcode area",
        _ => "",
    };
    match (kind.is_empty(), place.is_empty()) {
        (true, _) => place,
        (false, true) => kind.to_string(),
        (false, false) => format!("{kind} · {place}"),
    }
}

// --- the request -------------------------------------------------------------------------------

/// Why a search gave no matches. The words never carry the typed text, an address or any of the
/// reply.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SearchError {
    /// No answer: offline, a refused connection, a timeout, a host that isn't allowed, a redirect.
    Unreachable,
    /// An answer that wasn't a result (a 4xx or 5xx, a busy server).
    Refused,
    /// An answer that wasn't Photon's GeoJSON.
    Unreadable,
}

impl SearchError {
    /// The word the page switches on.
    pub fn word(self) -> &'static str {
        match self {
            Self::Unreachable => "unreachable",
            Self::Refused => "refused",
            Self::Unreadable => "unreadable",
        }
    }
}

/// The text to send: line breaks become commas, spaces collapse, control characters go, and it is
/// cut at [`QUERY_MAX`] characters. `None` when nothing is left.
pub fn clean_query(text: &str) -> Option<String> {
    let lines: Vec<String> = text
        .lines()
        .map(|l| {
            l.chars()
                // A tab is a space; any other control character goes.
                .filter(|c| !c.is_control() || c.is_whitespace())
                .collect::<String>()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|l| !l.is_empty())
        .collect();
    let joined = lines.join(", ");
    let cut: String = joined.chars().take(QUERY_MAX).collect();
    let cut = cut.trim().trim_end_matches(',').trim().to_string();
    (!cut.is_empty()).then_some(cut)
}

/// The languages Photon answers for. Checked against komoot's public server (2026-12-18): any other
/// code, "nl" included, is a 400 ("Language is not supported. Supported are: default, de, en, fr"),
/// which would read as the search being down.
const LANGUAGES: [&str; 3] = ["de", "en", "fr"];

/// The language code to ask for: the primary subtag of the page's language when Photon supports it,
/// else "en".
pub fn clean_lang(lang: Option<&str>) -> String {
    let primary = lang
        .unwrap_or("")
        .split(['-', '_'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if LANGUAGES.contains(&primary.as_str()) {
        primary
    } else {
        "en".to_string()
    }
}

/// `<service>/api/?q=<text>&limit=6&lang=<code>`.
pub fn request_url(service: &str, text: &str, lang: &str) -> std::result::Result<Url, SearchError> {
    let mut url = Url::parse(service).map_err(|_| SearchError::Unreachable)?;
    let path = format!("{}/api/", url.path().trim_end_matches('/'));
    url.set_path(&path);
    url.set_query(None);
    url.query_pairs_mut()
        .append_pair("q", text)
        .append_pair("limit", &MAX_MATCHES.to_string())
        .append_pair("lang", lang);
    Ok(url)
}

/// The fetch's limits: no redirect, [`TOTAL`] seconds, the reply capped, the fixed agent. The
/// environment's proxy may carry a public https service, as it does a calendar feed (see
/// [`policy_for`] for the one that may not).
const POLICY: Policy = Policy {
    max_redirects: 0,
    total: TOTAL,
    connect: TOTAL,
    max_body: MAX_REPLY_BYTES,
    user_agent: Some(USER_AGENT),
    system_proxy: true,
};

/// The limits for a request to `url`. Plain http is only ever allowed to this computer or a private
/// network ([`service_allowed`]), and a proxy would send that text in the clear to somewhere else and
/// dial the host itself, past the address pinning, so the proxy is off for it.
pub fn policy_for(url: &Url) -> Policy {
    Policy {
        system_proxy: url.scheme() == "https",
        ..POLICY
    }
}

// --- the service address -----------------------------------------------------------------------

/// Whether a host is this computer: `localhost` or a loopback address.
fn is_this_computer(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || net_screen::literal_ip(host).is_some_and(|ip| ip.is_loopback())
}

/// Whether an address literal is on a private network: RFC 1918, link-local, or unique-local IPv6.
fn is_private_literal(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local() || v4.is_loopback(),
        IpAddr::V6(v6) => {
            let s = v6.segments();
            v6.is_loopback() || (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Whether PM may send a search to `url`: https to a public host, or http to this computer or a
/// private network address. A name other than `localhost` is public for this purpose, and the
/// public-internet screen refuses it at fetch time if it resolves somewhere private. No userinfo.
pub fn service_allowed(url: &Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let literal = net_screen::literal_ip(host);
    match url.scheme() {
        "https" => !literal.is_some_and(net_screen::ip_is_blocked) && !is_this_computer(host),
        "http" => is_this_computer(host) || literal.is_some_and(is_private_literal),
        _ => false,
    }
}

/// Why a typed service address was refused, in words for the field.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceRefusal {
    NotAnAddress,
    NotAllowed,
}

impl ServiceRefusal {
    pub fn words(self) -> &'static str {
        match self {
            Self::NotAnAddress => "That isn't a web address. Start it with https://",
            Self::NotAllowed => {
                "Use https:// for a public server, or http:// only for this computer or a \
                 private network address."
            }
        }
    }
}

/// A typed service address, checked and tidied (no trailing slash, no query or fragment). Blank
/// means the default.
pub fn validate_service(raw: &str) -> std::result::Result<String, ServiceRefusal> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(DEFAULT_SERVICE.to_string());
    }
    let mut url = Url::parse(raw).map_err(|_| ServiceRefusal::NotAnAddress)?;
    if url.host_str().is_none() || !matches!(url.scheme(), "http" | "https") {
        return Err(ServiceRefusal::NotAnAddress);
    }
    if !service_allowed(&url) {
        return Err(ServiceRefusal::NotAllowed);
    }
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.as_str().trim_end_matches('/').to_string())
}

/// What the `settings` row says.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Service {
    pub on: bool,
    pub url: String,
}

impl Default for Service {
    fn default() -> Self {
        Self {
            on: true,
            url: DEFAULT_SERVICE.to_string(),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    v: u32,
    on: bool,
    url: String,
}

/// The service a stored row names (pure). A row that isn't what PM writes, or whose address would
/// be refused now, reads as the default, on: the setting is a convenience, and a damaged one must
/// not point searches somewhere nobody chose.
pub fn service_of(stored: Option<&str>) -> Service {
    stored
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .filter(Value::is_object)
        .and_then(|v| serde_json::from_value::<Record>(v).ok())
        .filter(|r| r.v == FORMAT)
        .and_then(|r| {
            validate_service(&r.url)
                .ok()
                .map(|url| Service { on: r.on, url })
        })
        .unwrap_or_default()
}

/// The row to store for a service (pure).
pub fn record_of(service: &Service) -> String {
    serde_json::to_string(&Record {
        v: FORMAT,
        on: service.on,
        url: service.url.clone(),
    })
    .unwrap_or_default()
}

/// The service in the open store.
pub fn read_service(conn: &Connection) -> Result<Service> {
    Ok(service_of(db::get_setting(conn, SETTING)?.as_deref()))
}

// --- the network edge --------------------------------------------------------------------------

/// The real edge: a public host goes through the public-internet screen like a calendar feed; a
/// service on this computer or a private network, which the person named in Settings, is dialled
/// where it says, with no lookup (`localhost` is 127.0.0.1) and plain http allowed.
struct Hops {
    inner: netfetch::SystemHops,
}

impl Hops {
    fn new() -> Self {
        Self {
            inner: netfetch::SystemHops::allowing_plain_http(),
        }
    }
}

/// Where a service on this computer or a private network is dialled, or `None` for a host that
/// goes through the screen.
fn private_pin(host: &str, port: u16) -> Option<Vec<SocketAddr>> {
    if host.eq_ignore_ascii_case("localhost") {
        return Some(vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)]);
    }
    net_screen::literal_ip(host)
        .filter(|ip| is_private_literal(*ip))
        .map(|ip| vec![SocketAddr::new(ip, port)])
}

impl HopFetcher for Hops {
    fn resolve(
        &self,
        host: &str,
        port: u16,
    ) -> impl Future<Output = std::result::Result<Vec<SocketAddr>, Refusal>> + Send {
        let pinned = private_pin(host, port);
        let host = host.to_owned();
        async move {
            match pinned {
                Some(addrs) => Ok(addrs),
                None => net_screen::resolve_and_screen(&host, port).await,
            }
        }
    }

    fn send(
        &self,
        hop: &HopRequest<'_>,
        pinned: &[SocketAddr],
    ) -> impl Future<Output = std::result::Result<HopReply, FetchError>> + Send {
        self.inner.send(hop, pinned)
    }
}

// --- the search --------------------------------------------------------------------------------

/// Search `service` for `text` over `fetcher`. `text` is as the person typed it; an empty search
/// never reaches the network.
pub async fn search_via<F: HopFetcher>(
    fetcher: &F,
    service: &str,
    text: &str,
    lang: Option<&str>,
) -> std::result::Result<Vec<Place>, SearchError> {
    let Some(query) = clean_query(text) else {
        return Ok(Vec::new());
    };
    let url = request_url(service, &query, &clean_lang(lang))?;
    let request = FetchRequest {
        method: Method::Get,
        url,
        headers: vec![("accept".to_string(), "application/json".to_string())] as Headers,
        first_hop_headers: Vec::new(),
        body: None,
    };
    let policy = policy_for(&request.url);
    let reply = netfetch::fetch(fetcher, request, &policy, |u: &Url| {
        service_allowed(u).then_some(()).ok_or(())
    })
    .await
    .map_err(|_| SearchError::Unreachable)?;
    if !(200..300).contains(&reply.status) {
        return Err(SearchError::Refused);
    }
    parse(&reply.body)
}

/// Photon's reply as matches, at most [`MAX_MATCHES`] (pure). A feature with no usable position or
/// nothing to show is skipped; a reply that isn't a GeoJSON feature collection is `Unreadable`.
pub fn parse(body: &[u8]) -> std::result::Result<Vec<Place>, SearchError> {
    let value: Value = serde_json::from_slice(body).map_err(|_| SearchError::Unreadable)?;
    let features = value
        .get("features")
        .and_then(Value::as_array)
        .ok_or(SearchError::Unreadable)?;
    Ok(features
        .iter()
        .filter_map(place_of_feature)
        .take(MAX_MATCHES)
        .collect())
}

fn clip(v: Option<&Value>) -> String {
    let text = match v {
        Some(Value::String(s)) => s.clone(),
        // A house number can arrive as a bare number.
        Some(Value::Number(n)) => n.to_string(),
        _ => return String::new(),
    };
    text.chars()
        .filter(|c| !c.is_control())
        .take(CLIP)
        .collect::<String>()
        .trim()
        .to_string()
}

const KINDS: [&str; 9] = [
    "house", "street", "locality", "district", "city", "county", "state", "country", "other",
];

fn place_of_feature(feature: &Value) -> Option<Place> {
    let coords = feature
        .get("geometry")?
        .get("coordinates")?
        .as_array()
        .filter(|c| c.len() >= 2)?;
    let (lon, lat) = (coords[0].as_f64()?, coords[1].as_f64()?);
    if !(lat.is_finite()
        && lon.is_finite()
        && (-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon))
    {
        return None;
    }
    let props = feature.get("properties")?.as_object()?;
    let get = |k: &str| clip(props.get(k));
    let kind = get("type");
    let place = Place {
        name: get("name"),
        housenumber: get("housenumber"),
        street: get("street"),
        postcode: get("postcode"),
        city: get("city"),
        district: get("district"),
        locality: get("locality"),
        county: get("county"),
        state: get("state"),
        country: get("country"),
        countrycode: get("countrycode").to_ascii_uppercase(),
        kind: if KINDS.contains(&kind.as_str()) {
            kind
        } else {
            "other".to_string()
        },
        osm_key: get("osm_key"),
        osm_value: get("osm_value"),
        lat,
        lon,
    };
    // A code that isn't two letters is no country code.
    let place = Place {
        countrycode: if place.countrycode.len() == 2
            && place.countrycode.bytes().all(|b| b.is_ascii_uppercase())
        {
            place.countrycode
        } else {
            String::new()
        },
        ..place
    };
    let shown = [
        &place.name,
        &place.street,
        &place.city,
        &place.locality,
        &place.district,
        &place.county,
        &place.state,
        &place.country,
    ]
    .iter()
    .any(|s| !s.is_empty());
    shown.then_some(place)
}

// --- one request a second ----------------------------------------------------------------------

/// How long to wait before a request that follows one made at `last` (pure).
pub fn wait_needed(last: Option<Instant>, now: Instant) -> Duration {
    match last {
        Some(at) => MIN_GAP.saturating_sub(now.saturating_duration_since(at)),
        None => Duration::ZERO,
    }
}

/// The start of the latest request. The lock is held across the sleep on purpose: a second press
/// waits its turn behind the first, so two presses are never closer than [`MIN_GAP`]. (A tokio
/// mutex, never the database's.)
fn gate() -> &'static tokio::sync::Mutex<Option<Instant>> {
    static GATE: OnceLock<tokio::sync::Mutex<Option<Instant>>> = OnceLock::new();
    GATE.get_or_init(|| tokio::sync::Mutex::new(None))
}

async fn take_turn() {
    let mut last = gate().lock().await;
    let wait = wait_needed(*last, Instant::now());
    if !wait.is_zero() {
        tokio::time::sleep(wait).await;
    }
    *last = Some(Instant::now());
}

// --- the commands' core ------------------------------------------------------------------------

/// What a press of Find came to, before the people half turns matches into parts.
pub enum Lookup {
    /// The off switch in Settings is off.
    Off,
    /// This computer hasn't said yes yet. `host` is where the search would go.
    NeedsConsent {
        host: String,
    },
    /// Nothing typed.
    Empty,
    Failed(SearchError),
    Found(Vec<Place>),
}

/// Who the yes is recorded for: this computer AND the server it was given for (scheme, host, port),
/// so a yes to one server is no yes to another. The service row is a shared setting (a vault join or
/// a changed row reaches it without this computer's say), and a yes that outlived it would send the
/// next search to a server nobody here was asked about. `device` is the raw id; the record stores
/// only a hash of this (`location::opt_in`).
pub(crate) fn consent_subject(device: &str, service: &str) -> String {
    let origin = Url::parse(service)
        .map(|u| u.origin().ascii_serialization())
        .unwrap_or_default();
    format!("{device}\n{origin}")
}

/// The service and whether this computer has said yes to it, in one short look at the store.
fn settings_and_consent(app: &AppHandle) -> Result<(Service, bool)> {
    let device = crate::location::commands::this_device(app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let service = read_service(&conn)?;
    let agreed = opt_in::PLACES.is_on(&conn, &consent_subject(&device, &service.url))?;
    Ok((service, agreed))
}

fn host_of(service: &str) -> String {
    Url::parse(service)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default()
}

/// Press Find: the switch and the consent are read first (the guard dropped before the network),
/// then one request, after waiting out the one-a-second gap.
pub async fn lookup(app: &AppHandle, text: &str, lang: Option<&str>) -> Result<Lookup> {
    let handle = app.clone();
    let (service, agreed) = crate::blocking::spawn_blocking_result("address search", move || {
        settings_and_consent(&handle)
    })
    .await?;
    if !service.on {
        return Ok(Lookup::Off);
    }
    if !agreed {
        return Ok(Lookup::NeedsConsent {
            host: host_of(&service.url),
        });
    }
    if clean_query(text).is_none() {
        return Ok(Lookup::Empty);
    }
    take_turn().await;
    Ok(
        match search_via(&Hops::new(), &service.url, text, lang).await {
            Ok(found) => Lookup::Found(found),
            Err(e) => Lookup::Failed(e),
        },
    )
}

// --- commands (main window only) ---------------------------------------------------------------

/// What Settings and the editor read about the address search.
#[derive(Serialize)]
pub struct PlaceSearchState {
    /// The off switch: off hides every Find button.
    pub on: bool,
    pub service: String,
    pub default_service: &'static str,
    /// Whether the service is komoot's public server, whose retention terms nobody has published.
    pub is_default: bool,
    /// Whether this computer has said yes to sending a search there.
    pub agreed: bool,
}

fn state_of(service: Service, agreed: bool) -> PlaceSearchState {
    PlaceSearchState {
        is_default: service.url == DEFAULT_SERVICE,
        on: service.on,
        service: service.url,
        default_service: DEFAULT_SERVICE,
        agreed,
    }
}

fn require_main(webview: &Webview) -> Result<()> {
    if crate::location::commands::may_read_from(webview.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "The address search can only be set from PM's main window.".into(),
        ))
    }
}

/// The switch, the service address and this computer's yes.
#[tauri::command]
pub async fn get_place_search(app: AppHandle, webview: Webview) -> Result<PlaceSearchState> {
    require_main(&webview)?;
    crate::blocking::spawn_blocking_result("address search", move || {
        let (service, agreed) = settings_and_consent(&app)?;
        Ok(state_of(service, agreed))
    })
    .await
}

/// Save the switch and the service address (blank is the default). A refused address changes
/// nothing and says why in words for the field.
#[tauri::command]
pub async fn set_place_search(
    app: AppHandle,
    webview: Webview,
    on: bool,
    service: String,
) -> Result<PlaceSearchState> {
    require_main(&webview)?;
    let url = validate_service(&service).map_err(|e| Error::Other(e.words().into()))?;
    crate::blocking::spawn_blocking_result("address search", move || {
        {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            db::set_setting(&conn, SETTING, &record_of(&Service { on, url }))?;
        }
        let (service, agreed) = settings_and_consent(&app)?;
        Ok(state_of(service, agreed))
    })
    .await
}

/// Record this computer's yes (or take it back) to sending a search to the service now set (read
/// here, never taken from the page), and say what it is now, read back.
#[tauri::command]
pub async fn set_place_lookup(app: AppHandle, webview: Webview, on: bool) -> Result<bool> {
    require_main(&webview)?;
    crate::blocking::spawn_blocking_result("address search", move || {
        let device = crate::location::commands::this_device(&app)?;
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let service = read_service(&conn)?;
        opt_in::PLACES.switch(&conn, &consent_subject(&device, &service.url), on)
    })
    .await
}

#[cfg(test)]
#[path = "places_tests.rs"]
mod tests;
