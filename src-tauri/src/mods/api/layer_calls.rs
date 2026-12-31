// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What one mod of Atlas's puts on the map of another (API 1.12): `map.layer.set`, with which Travel leaves
//! where the person was and which way they flew, and `map.layers` and `map.layersDone`, with which the World
//! Map draws it. The shapes are promised in `src/kit/mapData.ts` and held to `tests/map-data-fixtures.json`
//! on both sides.
//!
//! **Two permissions, both first party's alone.** `map.share` leaves a layer, `map.layers` reads the layers
//! that are there, and neither gives the other: the mod that leaves one is told nothing of who reads it.
//! `map.layers` may stand beside `people.places`; `map.share` may not, since what a mod knows of people's
//! homes would reach another mod by it (`package::BESIDE_PEOPLE_PLACES`).
//!
//! **A layer can say where the person lives**, as exactly as an address does. So:
//! - whoever asks for the layers is marked as a page that shows people, before one is read, and PM streams it
//!   nothing nearer than a town until it says that it shows none any more (`place_calls`, INVARIANTS.md I-44);
//! - it is one row of the mod's own storage under a key no mod can name (`package::is_data_key` has no colon)
//!   and the assistant doesn't read (`assistant::mod_data`), it goes with the mod, and with the permission when
//!   the person takes that away (`grants::set_decision`);
//! - it is `cache`, so no backup has it: the mod leaves it again when it is next opened.
//!
//! **The caller's whole layer is replaced**, and a bad one is refused and never repaired, as in
//! `calendar.overlay.set`. The reader holds each stored one to the same rules and leaves out one that breaks
//! them, or whose mod is paused or may not share any more.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::calls::{self, quiet};
use super::handlers::within_call_timeout;
use super::place_calls::note;
use super::{
    blocking, grants, limits, people_mark, recheck, still_current, Authorised, Host, ModError,
    Reply,
};
use crate::mods::ids::ModId;
use crate::mods::package::{plain_text_fault, MAP_SHARE};
use crate::mods::refs::is_wrong_type;
use crate::mods::store;

const KEY: &str = "pm:map-layer";

/// A place by its name, and where it is: longitude, then latitude, in degrees.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Place {
    name: String,
    at: (f64, f64),
}

/// A way that was flown `count` times in `year`. `from` and `to` are numbers of `places`.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Route {
    from: usize,
    to: usize,
    year: i32,
    count: u32,
}

/// Longitude, latitude, the number of the place it is in, the year, and how much it stands for.
#[derive(Deserialize, Serialize)]
struct Spot(f64, f64, usize, i32, u32);

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Layer {
    places: Vec<Place>,
    routes: Vec<Route>,
    spots: Vec<Spot>,
}

impl Layer {
    fn is_empty(&self) -> bool {
        self.routes.is_empty() && self.spots.is_empty()
    }

    /// The first thing wrong with it. The sentences name the rule, never what was sent.
    fn fault(&self) -> Option<&'static str> {
        let on_earth =
            |lon: f64, lat: f64| (-180.0..=180.0).contains(&lon) && (-90.0..=90.0).contains(&lat);
        let known = |n: usize| n < self.places.len();
        let counted = |year: i32, count: u32| {
            limits::OVERLAY_YEARS.contains(&year) && (1..=limits::LAYER_MAX_COUNT).contains(&count)
        };
        if self.places.len() > limits::LAYER_MAX_PLACES
            || self.routes.len() > limits::LAYER_MAX_ROUTES
            || self.spots.len() > limits::LAYER_MAX_SPOTS
        {
            return Some("That is more than one layer of the map may have.");
        }
        let place = |p: &Place| {
            plain_text_fault(&p.name, limits::LAYER_NAME_MAX_CHARS, false, false).is_ok()
                && on_earth(p.at.0, p.at.1)
        };
        if !self.places.iter().all(place) {
            return Some("A place of a map layer has one line for a name, and is on Earth.");
        }
        let route =
            |r: &Route| known(r.from) && known(r.to) && r.from != r.to && counted(r.year, r.count);
        if !self.routes.iter().all(route) {
            return Some("A route goes from one place of its layer to another, in a year.");
        }
        let spot = |s: &Spot| on_earth(s.0, s.1) && known(s.2) && counted(s.3, s.4);
        if !self.spots.iter().all(spot) {
            return Some("A spot is on Earth, in a place of its layer, in a year.");
        }
        None
    }
}

/// `map.layer.set({places, routes, spots})` → `{count}`: how many routes and spots there are now. One without
/// either takes the layer away.
pub(super) async fn set<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    // Serde's own words could repeat what was sent.
    let layer = Some(args)
        .filter(|args| args.is_object())
        .and_then(|args| Layer::deserialize(args).ok())
        .ok_or_else(|| {
            ModError::bad_args("A map layer is its places, its routes and its spots.")
        })?;
    if let Some(fault) = layer.fault() {
        return Err(ModError::bad_args(fault));
    }
    let count = layer.routes.len() + layer.spots.len();
    let text = (!layer.is_empty())
        .then(|| serde_json::to_string(&layer))
        .transpose()
        .map_err(ModError::internal)?;
    let value = calls::write(host, auth, move |cx| {
        let id = &cx.auth.ticket.mod_id;
        match text {
            Some(text) => put(cx.conn, id, &text),
            None => drop_it(cx.conn, id),
        }
        .map_err(ModError::internal)?;
        Ok(quiet(json!({ "count": count })))
    })
    .await?;
    Ok(Reply::value(value))
}

/// Keep `text` as `id`'s layer. The one that is there already writes nothing.
fn put(conn: &Connection, id: &ModId, text: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO mod_kv(mod_id, key, class, value) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(mod_id, key) DO UPDATE SET class = excluded.class, value = excluded.value, \
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
          WHERE value IS NOT excluded.value OR class IS NOT excluded.class",
        params![id.as_str(), KEY, store::KV_CACHE, text],
    )?;
    Ok(())
}

pub(super) fn drop_it(conn: &Connection, id: &ModId) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM mod_kv WHERE mod_id = ?1 AND key = ?2",
        [id.as_str(), KEY],
    )?;
    Ok(())
}

/// The stored layer of `id`, if there is one that is as [`set`] would take it.
fn stored(conn: &Connection, id: &str) -> rusqlite::Result<Option<Layer>> {
    let text = conn
        .query_row(
            "SELECT value FROM mod_kv WHERE mod_id = ?1 AND key = ?2 \
                AND length(CAST(value AS BLOB)) <= ?3",
            params![id, KEY, limits::MAX_ARGS_BYTES as i64],
            |r| r.get::<_, String>(0),
        )
        .optional();
    let text = match text {
        Ok(text) => text.unwrap_or_default(),
        // A row written past the call.
        Err(e) if is_wrong_type(&e) => return Ok(None),
        Err(e) => return Err(e),
    };
    Ok(serde_json::from_str::<Layer>(&text)
        .ok()
        .filter(|layer| layer.fault().is_none() && !layer.is_empty()))
}

/// Every layer that may be shown: of a mod that runs now and may share one, by id.
fn layers(conn: &Connection, engine_sealed: bool) -> Result<Vec<Value>, ModError> {
    let running = {
        let mut stmt = conn
            .prepare(
                "SELECT m.id, substr(m.name, 1, 40) FROM mods m JOIN mod_kv kv ON kv.mod_id = m.id \
                  WHERE kv.key = ?1 AND m.state = ?2 AND m.consented_at IS NOT NULL ORDER BY m.id",
            )
            .map_err(ModError::internal)?;
        let rows = stmt
            .query_map(params![KEY, store::STATE_ACTIVE], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(ModError::internal)?;
        rows.filter_map(Result::ok).collect::<Vec<_>>()
    };
    let mut out = Vec::new();
    for (id, name) in running {
        let Ok(id) = ModId::parse(&id) else { continue };
        let facts = grants::read_mod(conn, &id).map_err(ModError::internal)?;
        if !facts.is_some_and(|facts| grants::check(conn, &facts, MAP_SHARE, engine_sealed).is_ok())
        {
            continue;
        }
        let Some(layer) = stored(conn, id.as_str()).map_err(ModError::internal)? else {
            continue;
        };
        out.push(json!({
            "mod": id.as_str(),
            "name": name,
            "places": layer.places,
            "routes": layer.routes,
            "spots": layer.spots,
        }));
        if out.len() == limits::LAYERS_MAX {
            break;
        }
    }
    Ok(out)
}

/// `map.layers()` → `{layers}`: what the person's other mods put on the map. The page is marked first, exactly
/// as by `people.places` and for the same reason; how is told there.
pub(super) async fn all<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    super::handlers::no_args(args)?;
    note(host, auth, true)?;
    let work = {
        let (host, auth) = (host.clone(), auth.clone());
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let conn = host.store().conn().map_err(|_| ModError::locked())?;
            recheck(&host, &conn, &auth)?;
            people_mark::keep(&conn, &auth.ticket.mod_id)
                .map_err(|_| ModError::internal("the mark couldn't be written"))?;
            // Again, under the guard: a "done" may have come in between.
            note(&host, &auth, true)?;
            Ok(json!({ "layers": layers(&conn, host.engine_sealed())? }))
        })
    };
    let found = within_call_timeout(work).await?;
    still_current(host, auth)?;
    Ok(Reply::value(found))
}
