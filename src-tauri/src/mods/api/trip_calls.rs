// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's trips, from one mod of Atlas's to another (API 1.22): `trips.set`, with which Travel leaves when they
//! were away and in which town, and `trips.read`, with which Health puts their days beside that. The shapes are
//! promised in `src/kit/tripData.ts` and held to `tests/trip-data-fixtures.json` on both sides. It is
//! `layer_calls` once more, for days instead of a map, and what is told there of a mod's row holds here too.
//!
//! **Two permissions, both first party's alone.** `trips.share` leaves the trips, `trips.read` reads the ones that are
//! there, and neither gives the other: the mod that leaves them is told nothing of who reads them. So the trips come
//! to the health figures and the figures never go to the trips (INVARIANTS.md I-51): `trips.read` may stand beside
//! `health.read`, `trips.share` may not (`package::BESIDE_HEALTH_READ`).
//!
//! **Towns and days, never a spot**, and only away from home: the mod leaves no day it takes for one at home. It is
//! one row of its storage under a key no mod can name, which the assistant doesn't read as a mod's own words
//! (`assistant::mod_data`; for a question about health it finds the days of a trip here, [`known`]), `cache`, so that
//! no backup has it, and it goes with the mod, and with the permission when the person takes that away
//! (`grants::set_decision`).

use chrono::{Datelike, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::calls::{self, quiet};
use super::handlers::within_call_timeout;
use super::{blocking, grants, limits, recheck, still_current, Authorised, Host, ModError, Reply};
use crate::mods::ids::ModId;
use crate::mods::package::{plain_text_fault, TRIPS_SHARE};
use crate::mods::refs::is_wrong_type;
use crate::mods::store;

const KEY: &str = "pm:trips";

/// A trip by what it is called, with its first and its last day.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Trip {
    name: String,
    from: String,
    to: String,
}

/// Days in a row whose main town was the same one, away from home: the first and the last of them.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Town {
    town: String,
    /// An ISO 3166 code of two letters.
    country: String,
    from: String,
    to: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Trips {
    trips: Vec<Trip>,
    /// In the order of their days, and never two for one day.
    towns: Vec<Town>,
}

/// The days from the first to the last, each written in the one way there is.
fn stretch(from: &str, to: &str) -> Option<(NaiveDate, NaiveDate)> {
    let day = |text: &str| {
        text.parse::<NaiveDate>()
            .ok()
            .filter(|day| day.to_string() == text && limits::OVERLAY_YEARS.contains(&day.year()))
    };
    let (from, to) = (day(from)?, day(to)?);
    (from <= to).then_some((from, to))
}

impl Trips {
    fn is_empty(&self) -> bool {
        self.trips.is_empty() && self.towns.is_empty()
    }

    /// The first thing wrong with it. The sentences name the rule, never what was sent.
    fn fault(&self) -> Option<&'static str> {
        let named =
            |name: &str| plain_text_fault(name, limits::TRIP_NAME_MAX_CHARS, false, false).is_ok();
        if self.trips.len() > limits::TRIPS_MAX || self.towns.len() > limits::TRIP_TOWNS_MAX {
            return Some("That is more trips than a mod may leave.");
        }
        let trip = |t: &Trip| named(&t.name) && stretch(&t.from, &t.to).is_some();
        if !self.trips.iter().all(trip) {
            return Some("A trip has one line for a name, a first day and a last one.");
        }
        let mut last = None;
        for town in &self.towns {
            let country =
                town.country.len() == 2 && town.country.bytes().all(|b| b.is_ascii_uppercase());
            let days = stretch(&town.from, &town.to);
            match days {
                Some((from, to)) if named(&town.town) && country && last < Some(from) => {
                    last = Some(to);
                }
                _ => {
                    return Some(
                        "A town has one line for a name, its country, a first day and a last one, after those of the town before.",
                    )
                }
            }
        }
        None
    }
}

/// `trips.set({trips, towns})` → `{count}`: how many trips there are now. Without a trip and a town it takes what
/// was left away.
pub(super) async fn set<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    // Serde's own words could repeat what was sent.
    let trips = Some(args)
        .filter(|args| args.is_object())
        .and_then(|args| Trips::deserialize(args).ok())
        .ok_or_else(|| ModError::bad_args("Trips are left with the towns they went to."))?;
    if let Some(fault) = trips.fault() {
        return Err(ModError::bad_args(fault));
    }
    let count = trips.trips.len();
    let text = (!trips.is_empty())
        .then(|| serde_json::to_string(&trips))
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

/// Keep `text` as what `id` left. The same once more writes nothing.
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

/// What `id` left, if there is something that is as [`set`] would take it.
fn stored(conn: &Connection, id: &str) -> rusqlite::Result<Option<Trips>> {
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
    Ok(serde_json::from_str::<Trips>(&text)
        .ok()
        .filter(|trips| trips.fault().is_none() && !trips.is_empty()))
}

/// What may be told: of each mod that runs now and may share its trips, by id.
fn left(conn: &Connection, engine_sealed: bool) -> Result<Vec<(ModId, Trips)>, ModError> {
    let running = {
        let mut stmt = conn
            .prepare(
                "SELECT m.id FROM mods m JOIN mod_kv kv ON kv.mod_id = m.id \
                  WHERE kv.key = ?1 AND m.state = ?2 AND m.consented_at IS NOT NULL ORDER BY m.id",
            )
            .map_err(ModError::internal)?;
        let rows = stmt
            .query_map(params![KEY, store::STATE_ACTIVE], |r| r.get::<_, String>(0))
            .map_err(ModError::internal)?;
        rows.filter_map(Result::ok).collect::<Vec<_>>()
    };
    let mut out = Vec::new();
    for id in running {
        let Ok(id) = ModId::parse(&id) else { continue };
        let facts = grants::read_mod(conn, &id).map_err(ModError::internal)?;
        let may =
            facts.is_some_and(|f| grants::check(conn, &f, TRIPS_SHARE, engine_sealed).is_ok());
        if !may {
            continue;
        }
        if let Some(trips) = stored(conn, id.as_str()).map_err(ModError::internal)? {
            out.push((id, trips));
        }
        if out.len() == limits::LAYERS_MAX {
            break;
        }
    }
    Ok(out)
}

/// A trip for PM's own assistant, which finds with it which days a question means (`assistant::trip_days`).
pub(crate) struct Known {
    pub name: String,
    pub from: NaiveDate,
    /// The last day.
    pub to: NaiveDate,
    /// The towns of its days.
    pub towns: Vec<String>,
}

/// The trips that [`read`] would tell of now.
pub(crate) fn known(conn: &Connection) -> crate::error::Result<Vec<Known>> {
    // Only mods of Atlas's can leave any, and for them the engine isn't asked after.
    let left = left(conn, false).map_err(|e| crate::error::Error::Other(e.message))?;
    Ok(left
        .into_iter()
        .flat_map(|(_, Trips { trips, towns })| {
            let towns: Vec<_> = towns
                .into_iter()
                .filter_map(|t| Some((stretch(&t.from, &t.to)?, t.town)))
                .collect();
            trips.into_iter().filter_map(move |trip| {
                let (from, to) = stretch(&trip.from, &trip.to)?;
                let of_it = towns.iter().filter(|(d, _)| d.0 <= to && d.1 >= from);
                Some(Known {
                    from,
                    to,
                    towns: of_it.map(|(_, town)| town.clone()).collect(),
                    name: trip.name,
                })
            })
        })
        .collect())
}

/// `trips.read()` → `{left}`: the trips the person's other mods know of.
pub(super) async fn read<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    super::handlers::no_args(args)?;
    let work = {
        let (host, auth) = (host.clone(), auth.clone());
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let conn = host.store().conn().map_err(|_| ModError::locked())?;
            recheck(&host, &conn, &auth)?;
            let left: Vec<Value> = left(&conn, host.engine_sealed())?
                .iter()
                .map(|(id, Trips { trips, towns })| {
                    json!({ "mod": id.as_str(), "trips": trips, "towns": towns })
                })
                .collect();
            Ok(json!({ "left": left }))
        })
    };
    let found = within_call_timeout(work).await?;
    still_current(host, auth)?;
    Ok(Reply::value(found))
}
