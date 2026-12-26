// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The map as a mod sees it (#1269, API 1.2, first party only): `map.status`, `map.tile` and
//! `ui.openMapData`, over `map_data`. The shapes are promised in `src/kit/mapData.ts` and held to
//! `tests/map-data-fixtures.json` on both sides.
//!
//! A mod names a square by three whole numbers. It can't name a site, a path or a header, and it is told
//! nothing of where PM keeps the map or of who asked for a square before it.
//!
//! **`map.tile`, step by step:**
//! 1. What is kept on this computer answers first, streaming on or off.
//! 2. With streaming off the answer is `unavailable`, and nothing is asked of the network.
//! 3. Otherwise PM fetches it, for as long as the call is still the mod's (`until_over`): a lock, a pause
//!    or a closed tab drops the request, unless another frame waits for the same square.
//! 4. The call is checked again before the square is kept, and once more before it is answered, so
//!    nothing is kept or handed over for a session that ended while it was on its way.
//!
//! **A square is answered as bytes** ([`super::Reply::Binary`]), like the document vectors and told apart
//! from them by the first word: `2`, the square's length, `0`, `0` as little-endian `u32`s, then the
//! square, unpacked. The page (`modBridge.ts`) makes that `{status: "ok", data}` and moves it to the frame.
//! Every other answer is plain JSON.
//!
//! No sentence here repeats a number a mod sent: which square it was is where someone looked.

use serde::Deserialize;
use serde_json::{json, Value};

use super::handlers::{no_args, within_call_timeout};
use super::net_fetch::until_over;
use super::{
    blocking, events, recheck, still_current, Authorised, Host, ModError, PageAction, Reply,
};
use crate::map_data::cache;
use crate::map_data::source::{Square, MAX_ZOOM};
use crate::map_data::Fetched;
use crate::mods::netfetch::FetchError;

/// The first word of a square's bytes. The document vectors' is 1 (`embeddings::FORMAT_VERSION`).
pub const SQUARE_FORMAT: u32 = 2;
const HEADER_BYTES: usize = 16;

/// `map.status()`: what there is to draw the map from.
pub(super) fn status<H: Host>(host: &H, args: &Value) -> Result<Reply, ModError> {
    no_args(args)?;
    let map = host.map();
    Ok(Reply::value(json!({
        "streaming": map.streaming(),
        "streamMaxZoom": MAX_ZOOM,
        "minZoom": 0,
        "maxZoom": MAX_ZOOM,
        "schema": "openmaptiles",
        "attribution": map.credit(),
        "areas": [],
    })))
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
    let (kept, era) = {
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
            Ok((cache.and_then(|cache| map.look(&cache, at)), era))
        })
        .await?
    };
    still_current(host, auth)?;
    if let Some(data) = kept {
        return square(&data);
    }

    let fetched = until_over(host, auth, host.map().fetch(at)).await?;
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
            Ok(())
        })
        .await?;
    }
    still_current(host, auth)?;
    // The credit is a condition of showing the map, and the first square of a run is when PM reads it.
    if host.map().credit_news() {
        events::map_changed(host);
    }
    square(&arrived.data)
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

/// West, south, east, north, in degrees. `west` is the larger where the area crosses the 180th meridian.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AreaArgs {
    bounds: [f64; 4],
    /// Any text the mod calls the place by. Not used yet.
    #[serde(default, rename = "name")]
    _name: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenArgs {
    #[serde(default)]
    area: Option<AreaArgs>,
    #[serde(default)]
    country: Option<String>,
}

fn is_area([west, south, east, north]: [f64; 4]) -> bool {
    let within = |v: f64, most: f64| (-most..=most).contains(&v);
    within(west, 180.0)
        && within(east, 180.0)
        && within(south, 90.0)
        && within(north, 90.0)
        && west != east
        && south < north
}

fn is_country(code: &str) -> bool {
    code.len() == 2 && code.bytes().all(|b| b.is_ascii_uppercase())
}

/// `ui.openMapData({area?} | {country?})`: PM's own "Map data" window. What to open it on is checked and
/// not used yet: downloading an area and the postcode lists come later (#1269), and the page is told only
/// to open.
pub(super) fn open_map_data(args: &Value) -> Result<Reply, ModError> {
    let ok = match OpenArgs::deserialize(args) {
        _ if !args.is_object() => args.is_null(),
        Err(_) => false,
        Ok(OpenArgs { area, country }) => match (area, country) {
            (None, None) => true,
            (Some(AreaArgs { bounds, .. }), None) => is_area(bounds),
            (None, Some(country)) => is_country(&country),
            (Some(_), Some(_)) => false,
        },
    };
    if !ok {
        return Err(ModError::bad_args(
            "Name an area by its bounds, or a country by its two capital letters, or neither.",
        ));
    }
    Ok(Reply::Page {
        action: PageAction::UiOpenMapData,
        args: Value::Null,
    })
}
