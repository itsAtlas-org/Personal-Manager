// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The map as a mod sees it (#1269, API 1.2, first party only): `map.status`, `map.tile` and
//! `ui.openMapData`, over `map_data`. The shapes are promised in `src/kit/mapData.ts` and held to
//! `tests/map-data-fixtures.json` on both sides.
//!
//! A mod names a square by three whole numbers. It can't name a site, a path or a header, and it is told
//! nothing of where PM keeps the map or of who asked for a square before it. Of an area the person
//! downloaded it learns the name, the edges, how near it goes, how it stands and its size, never the
//! folder; and it can start no download: what it says of an area or a country to `ui.openMapData` only
//! fills in the form of PM's own window.
//!
//! **`map.tile`, step by step:**
//! 1. What is on this computer answers first, streaming on or off: the areas, then the kept squares.
//! 2. With streaming off the answer is `unavailable`, and nothing is asked of the network.
//! 3. For a page that shows people (it asked `people.places`, or its mod did when it was last open), a square nearer than town level is `held`,
//!    unless the person said that streets may be streamed too ([`held`]). That goes for one that is on its
//!    way when the page asks, and for one that waits for its turn.
//! 4. Otherwise PM fetches it, for as long as the call is still the mod's (`until_over`): a lock, a pause
//!    or a closed tab drops the request, unless another frame waits for the same square.
//! 5. The call is checked again before the square is kept, and once more before it is answered, so
//!    nothing is kept or handed over for a session that ended while it was on its way.
//!
//! **A square is answered as bytes** ([`super::Reply::Binary`]), like the document vectors and told apart
//! from them by the first word: `2`, the square's length, `0`, `0` as little-endian `u32`s, then the
//! square, unpacked. The page (`modBridge.ts`) makes that `{status: "ok", data}` and moves it to the frame.
//! Every other answer is plain JSON.
//!
//! No sentence here repeats a number a mod sent: which square it was is where someone looked.

use std::future::Future;

use serde::Deserialize;
use serde_json::{json, Value};

use super::handlers::{no_args, within_call_timeout};
use super::net_fetch::until_over;
use super::{
    blocking, events, people_mark, recheck, still_current, Authorised, Host, ModError, PageAction,
    Reply,
};
use crate::map_data::cache;
use crate::map_data::grid::Bounds;
use crate::map_data::source::{Square, MAX_ZOOM, TOWN_ZOOM};
use crate::map_data::{plain_name, AreaView, Fetched};
use crate::mods::netfetch::FetchError;

/// The first word of a square's bytes. The document vectors' is 1 (`embeddings::FORMAT_VERSION`).
pub const SQUARE_FORMAT: u32 = 2;
const HEADER_BYTES: usize = 16;

/// `map.status()`: what there is to draw the map from.
pub(super) async fn status<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    no_args(args)?;
    let shows_people = host
        .runtime()
        .shows_people(&auth.ticket)
        .map_err(|_| ModError::session_ended())?;
    let status = {
        let host = host.clone();
        // Whether an area's file is there is asked of the disk it is on.
        blocking(move || {
            let map = host.map();
            let areas: Vec<_> = map.areas().iter().map(area).collect();
            tell(&host);
            let town_level = *shows_people.borrow() && !*map.streets().borrow();
            Ok(json!({
                "streaming": map.streaming(),
                "streamMaxZoom": if town_level { TOWN_ZOOM } else { MAX_ZOOM },
                "minZoom": 0,
                "maxZoom": MAX_ZOOM,
                "schema": "openmaptiles",
                "attribution": map.credit(),
                "placesAttribution": map.places_credit(),
                "areas": areas,
            }))
        })
    };
    let status = within_call_timeout(status).await?;
    Ok(Reply::value(status))
}

/// An area as a mod may know it.
fn area(area: &AreaView) -> Value {
    json!({
        "id": area.id,
        "name": area.name,
        "bounds": area.bounds,
        "maxZoom": area.max_zoom,
        "state": area.state.for_a_mod(),
        "bytes": area.bytes,
    })
}

/// Tell the frames when something they were told of the map changed by itself: its credit, which is a
/// condition of showing it, or an area that has gone missing or is back. Blocking.
fn tell<H: Host>(host: &H) {
    if host.map().news() {
        events::map_changed(host);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TileArgs {
    z: u32,
    x: u32,
    y: u32,
}

/// The square the arguments name. Serde's own words would repeat a number, so they are left out.
fn read_square(args: &Value) -> Result<Square, ModError> {
    Some(args)
        .filter(|args| args.is_object())
        .and_then(|args| TileArgs::deserialize(args).ok())
        .and_then(|TileArgs { z, x, y }| Square::new(z, x, y))
        .ok_or_else(|| {
            ModError::bad_args(
                "A square of the map is three whole numbers: z, and an x and a y inside the world.",
            )
        })
}

/// `map.tile({z, x, y})`: one square of the map.
pub(super) async fn tile<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let at = read_square(args)?;
    within_call_timeout(answer(host, auth, at)).await
}

async fn answer<H: Host>(host: &H, auth: &Authorised, at: Square) -> Result<Reply, ModError> {
    let (here, era) = {
        let (host, auth) = (host.clone(), auth.clone());
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let map = host.map();
            let cache = {
                let conn = host.store().conn().map_err(|_| ModError::locked())?;
                recheck(&host, &conn, &auth)?;
                cache::existing(&conn, map.dir())
            };
            let era = map.era();
            let here = map
                .look_in_areas(at)
                .or_else(|| cache.and_then(|cache| map.look(&cache, at)));
            tell(&host);
            Ok((here, era))
        })
        .await?
    };
    still_current(host, auth)?;
    if let Some(data) = here {
        return square(&data);
    }

    if !host.map().streaming() {
        return Ok(plain("unavailable"));
    }
    let fetched = tokio::select! {
        // This first, each time round: a request that waits for its turn is let go of before it goes out,
        // and one that is on its way is dropped.
        biased;
        () = held(host, auth, at)? => {
            still_current(host, auth)?;
            return Ok(plain("held"));
        }
        fetched = until_over(host, auth, host.map().fetch(at)) => fetched?,
    };
    still_current(host, auth)?;
    let arrived = match fetched {
        Fetched::Here(arrived) => arrived,
        Fetched::Off => return Ok(plain("unavailable")),
        Fetched::Failed(e) => return Err(failure(e)),
    };
    {
        let (host, auth, arrived) = (host.clone(), auth.clone(), arrived.clone());
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let map = host.map();
            let cache = {
                let conn = host.store().conn().map_err(|_| ModError::locked())?;
                recheck(&host, &conn, &auth)?;
                cache::for_store(&conn, map.dir())
            };
            still_current(&host, &auth)?;
            if let Some(cache) = cache {
                map.keep(&cache, at, &arrived.packed, era);
            }
            // The first square of a run is when PM reads the credit.
            tell(&host);
            Ok(())
        })
        .await?;
    }
    still_current(host, auth)?;
    square(&arrived.data)
}

/// Done when this page may not have `at` streamed: it is nearer than town level, the page has asked where
/// people are (`place_calls`), and the person hasn't said that streets may be streamed beside them. Which
/// street is looked at then says where somebody lives. Never done for a square further off.
fn held<H: Host>(
    host: &H,
    auth: &Authorised,
    at: Square,
) -> Result<impl Future<Output = ()>, ModError> {
    let mut shows_people = host
        .runtime()
        .shows_people(&auth.ticket)
        .map_err(|_| ModError::session_ended())?;
    let mut streets = host.map().streets();
    Ok(async move {
        if !at.is_near() {
            return std::future::pending().await;
        }
        loop {
            if *shows_people.borrow_and_update() && !*streets.borrow_and_update() {
                return;
            }
            tokio::select! {
                changed = shows_people.changed() => if changed.is_err() {
                    // The session is over, which the call finds out for itself.
                    return std::future::pending().await;
                },
                changed = streets.changed() => if changed.is_err() {
                    return;
                },
            }
        }
    })
}

/// The answers that carry no square.
fn plain(status: &str) -> Reply {
    Reply::value(json!({ "status": status }))
}

/// A square as the page is sent it: the bytes behind their header, or `empty` for bare land.
fn square(data: &[u8]) -> Result<Reply, ModError> {
    if data.is_empty() {
        return Ok(plain("empty"));
    }
    let length = u32::try_from(data.len()).map_err(|_| ModError::response_too_large())?;
    let mut bytes = Vec::with_capacity(HEADER_BYTES + data.len());
    for word in [SQUARE_FORMAT, length, 0, 0] {
        bytes.extend_from_slice(&word.to_le_bytes());
    }
    bytes.extend_from_slice(data);
    Ok(Reply::Binary { bytes })
}

/// Why a square didn't come, in the network codes the contract names (`MAP_ERROR` in the kit).
fn failure(e: FetchError) -> ModError {
    match e {
        FetchError::NotPublic => ModError::host_not_public(),
        FetchError::Unresolved => ModError::host_unresolved(),
        FetchError::TooLarge => ModError::response_too_large(),
        FetchError::BadUrl
        | FetchError::BadRequest
        | FetchError::Unavailable
        | FetchError::Timeout
        | FetchError::TooManyRedirects
        | FetchError::BadRedirect => ModError::network_unavailable(),
    }
}

/// An area as a mod asks for it. Its edges are checked as they are read ([`Bounds`]).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AreaArgs {
    bounds: Bounds,
    /// Any text the mod calls the place by.
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenArgs {
    #[serde(default)]
    area: Option<AreaArgs>,
    #[serde(default)]
    country: Option<String>,
}

fn is_country(code: &str) -> bool {
    code.len() == 2 && code.bytes().all(|b| b.is_ascii_uppercase())
}

/// What the window opens on, for the page: an area with its name made plain and short, a country whose list
/// of postcodes it is about, or nothing.
fn opens_on(args: &Value) -> Option<Value> {
    if !args.is_object() {
        return args.is_null().then_some(Value::Null);
    }
    match OpenArgs::deserialize(args).ok()? {
        OpenArgs {
            area: Some(AreaArgs { bounds, name }),
            country: None,
        } => {
            let name = name.as_deref().map(plain_name);
            Some(json!({ "area": { "bounds": bounds, "name": name } }))
        }
        OpenArgs {
            area: None,
            country: Some(code),
        } => is_country(&code).then(|| json!({ "country": code })),
        OpenArgs {
            area: None,
            country: None,
        } => Some(Value::Null),
        _ => None,
    }
}

/// Whether the call's page shows people, or another of its mod's did and the mod hasn't said since that it
/// shows nobody (`people_mark`).
async fn shows_people<H: Host>(host: &H, auth: &Authorised) -> Result<bool, ModError> {
    let this_page = host
        .runtime()
        .shows_people(&auth.ticket)
        .map_err(|_| ModError::session_ended())?;
    let (host, auth) = (host.clone(), auth.clone());
    let marked = blocking(move || {
        let conn = host.store().conn().map_err(|_| ModError::locked())?;
        recheck(&host, &conn, &auth)?;
        people_mark::is_kept(&conn, &auth.ticket.mod_id).map_err(ModError::internal)
    });
    let marked = within_call_timeout(marked).await?;
    Ok(marked || *this_page.borrow())
}

/// `ui.openMapData({area?} | {country?})`: PM's own "Map data" window. An area fills in the form there, for
/// the person to look at and press Download or not. A country puts its list of postcodes first there, to be
/// downloaded by their press too.
///
/// For a mod that shows people the area comes without its name, which could be somebody's: an area's name is
/// kept in files that aren't encrypted. PM's window is told that, and says there what drawing one closely
/// round a home gives away.
pub(super) async fn open_map_data<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let mut args = opens_on(args).ok_or_else(|| {
        ModError::bad_args(
            "Name an area by its bounds, or a country by its two capital letters, or neither.",
        )
    })?;
    if let Some(area) = args.get_mut("area") {
        if shows_people(host, auth).await? {
            area["name"] = Value::Null;
            area["showsPeople"] = json!(true);
        }
    }
    Ok(Reply::Page {
        action: PageAction::UiOpenMapData,
        args,
    })
}
