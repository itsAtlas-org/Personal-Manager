// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where on the clock a person is, as far as PM holds: the one row that says where they are, read
//! down to a zone name or to the words the page can turn into one. The page works the difference out
//! live, so nothing here holds an offset or a time (clocks change, and the computer travels).
//!
//! **Which row.** A current "where they are now" entry before an address; then the address labelled
//! home, else the first. The chosen row is the answer: if it is too wide to tell the time, PM says
//! so rather than fall back to a place the person has moved on from.
//!
//! **What comes out.** A zone from the row's pin, when the pin is a town or finer (offline, in
//! [`crate::location::zone`]). Otherwise a country code and the town and region as written; the
//! table of which states and towns settle a time is the page's (`src/lib/personTime.ts`). Never a
//! position, never a guess from a phone number or an email, and nothing is looked up online.
//!
//! A hint is contact data: it has no derived `Debug`, and it goes to the page and nowhere else.

use std::collections::HashMap;

use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;

use super::address_format;
use super::place::{self, PlacePin};
use super::{Result, KIND_ADDRESS, KIND_LOCATION};
use crate::map_data::address::{nation, without_numbers};

/// Which row the hint came from, for the record's "from their home address".
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HintSource {
    /// A current "where they are now" entry.
    Now,
    /// The address labelled home.
    Home,
    /// Their first address, none being labelled home.
    Address,
}

/// What the page needs to work out a person's time.
#[derive(Clone, PartialEq, Serialize)]
pub struct ZoneHint {
    pub source: HintSource,
    /// The row it was read from.
    pub detail_id: i64,
    /// The IANA zone at the pin, when the pin is a town or finer.
    pub zone: Option<&'static str>,
    /// ISO 3166-1 alpha-2, or empty when the row names no country PM knows.
    pub country: String,
    /// The town and then the region, as written, for a row the zone doesn't settle by itself.
    pub areas: Vec<String>,
}

/// By hand, without the places: they are where someone lives.
impl std::fmt::Debug for ZoneHint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ZoneHint")
            .field("source", &self.source)
            .field("detail_id", &self.detail_id)
            .finish_non_exhaustive()
    }
}

/// One row that might say where a person is. No `Debug`: it holds their address.
pub(super) struct Candidate {
    pub(super) detail_id: i64,
    pub(super) kind: String,
    pub(super) label: String,
    pub(super) value: String,
    pub(super) parts: Option<Value>,
    pub(super) from_date: Option<String>,
    pub(super) to_date: Option<String>,
    pub(super) pin: Option<PlacePin>,
}

/// Whether a "where they are now" entry holds today: it has started and has not ended. A partial
/// date (`YYYY`, `YYYY-MM`) is compared to the same length of today, so "until 2026" lasts the year.
pub(super) fn holds_today(c: &Candidate, today: &str) -> bool {
    let so_far = |date: &str| today.get(..date.len()).unwrap_or(today).to_string();
    let started = c.from_date.as_deref().is_none_or(|d| *d <= *so_far(d));
    let ended = c.to_date.as_deref().is_some_and(|d| *d < *so_far(d));
    started && !ended
}

pub(super) fn says_something(c: &Candidate) -> bool {
    c.pin.is_some() || !c.value.trim().is_empty()
}

/// The one "where they are now" entry that holds today, from a person's rows in display order.
pub(super) fn now_of<'a>(rows: &'a [Candidate], today: &str) -> Option<&'a Candidate> {
    // The newest "since" wins (a new entry is often added under the old one); with no dates, the
    // first in the person's own order.
    rows.iter()
        .filter(|c| c.kind == KIND_LOCATION && says_something(c) && holds_today(c, today))
        .reduce(|best, c| {
            if c.from_date > best.from_date {
                c
            } else {
                best
            }
        })
}

/// Which of a person's rows are places of theirs today: where they are now, and each address that says
/// something and holds today. Those are the ones a map shows (`people.places`) and the ones their record
/// offers to show on one.
pub(super) fn on_map<'a>(
    rows: &'a [Candidate],
    today: &'a str,
) -> impl Iterator<Item = &'a Candidate> {
    let now = now_of(rows, today).map(|c| c.detail_id);
    rows.iter().filter(move |c| {
        Some(c.detail_id) == now
            || (c.kind == KIND_ADDRESS && says_something(c) && holds_today(c, today))
    })
}

/// The one row that answers, from a person's addresses and places in display order.
fn choose<'a>(rows: &'a [Candidate], today: &str) -> Option<(&'a Candidate, HintSource)> {
    if let Some(c) = now_of(rows, today) {
        return Some((c, HintSource::Now));
    }
    let mut addresses = rows
        .iter()
        .filter(|c| c.kind == KIND_ADDRESS && says_something(c));
    let first = addresses.clone().next()?;
    Some(
        match addresses.find(|c| c.label.trim().eq_ignore_ascii_case("home")) {
            Some(home) => (home, HintSource::Home),
            None => (first, HintSource::Address),
        },
    )
}

/// The country a line of free text names. A bare two-letter code is left alone here (but for "UK"
/// and "US"): at the end of an address it is far more often a state ("CA", "DE", "IN") than a
/// country.
fn country_in_text(line: &str) -> Option<&'static str> {
    if line.chars().count() == 2 && line != "UK" && line != "US" {
        return None;
    }
    address_format::by_name(line).map(|r| r.code)
}

/// The towns that say a line of free text ending in "Georgia" means the country.
const GEORGIAN_TOWNS: [&str; 4] = ["Tbilisi", "Batumi", "Kutaisi", "Rustavi"];

/// The country and the lines before it, as they are, of a row written as one text. A part of the UK is the
/// country and the last of the lines.
pub(super) fn lines_of(value: &str) -> (&'static str, Vec<&str>) {
    let mut lines: Vec<&str> = value
        .split([',', '\n'])
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    // "Atlanta, Georgia" is the US state far more often than not: a last line reading "Georgia"
    // is the country only beside one of the country's own towns.
    let country = lines
        .last()
        .and_then(|l| country_in_text(l))
        .filter(|&code| {
            code != "GE"
                || lines
                    .iter()
                    .filter_map(|l| without_numbers(l))
                    .any(|l| GEORGIAN_TOWNS.iter().any(|t| l.eq_ignore_ascii_case(t)))
        });
    // "Wales" names the country and says which part of it as well, so it stays.
    if country.is_some() && lines.last().is_some_and(|l| nation(l).is_none()) {
        lines.pop();
    }
    (country.unwrap_or_default(), lines)
}

/// The country and the lines before it without their numbers, of a row written as one text.
fn from_text(value: &str) -> (&'static str, Vec<String>) {
    let (country, lines) = lines_of(value);
    (
        country,
        lines.into_iter().filter_map(without_numbers).collect(),
    )
}

/// The country and the town and region of a row: from its parts where it has them.
pub(super) fn written(value: &str, parts: Option<&Value>) -> (&'static str, Vec<String>) {
    let Some(parts) = parts.and_then(Value::as_object) else {
        return from_text(value);
    };
    let part = |key: &str| {
        parts
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    // "Wales" as the country says the region too.
    let part_of_uk = part("country").filter(|name| nation(name).is_some());
    let areas: Vec<String> = [part("city"), part("region"), part_of_uk]
        .into_iter()
        .flatten()
        .map(str::to_string)
        .collect();
    match part("country") {
        None => ("", areas),
        Some(name) => match address_format::by_name(name) {
            Some(row) => (row.code, areas),
            // A country PM can't read: a town of the same name elsewhere must not answer for it.
            None => ("", Vec::new()),
        },
    }
}

/// Whether a pin is exact enough to name a zone from: a region's or a country's pin is only the
/// middle of it.
fn pin_names_a_zone(pin: &PlacePin) -> bool {
    !matches!(pin.precision.as_str(), "region" | "country")
}

/// The country a row's pin is in, which goes before the one its text names.
pub(super) fn pinned_country(c: &Candidate) -> Option<&'static str> {
    let pin = c.pin.as_ref()?;
    address_format::by_code(&pin.country_code).map(|row| row.code)
}

fn hint_of(c: &Candidate, source: HintSource) -> ZoneHint {
    let zone = c
        .pin
        .as_ref()
        .filter(|p| pin_names_a_zone(p))
        .and_then(|p| crate::location::zone::zone_at(p.lat, p.lon));
    let (mut country, areas) = written(&c.value, c.parts.as_ref());
    if let Some(pinned) = pinned_country(c) {
        country = pinned;
    }
    ZoneHint {
        source,
        detail_id: c.detail_id,
        zone,
        country: country.to_string(),
        areas,
    }
}

/// The hint for each of `ids` who has an address or a place, `today` being `YYYY-MM-DD`. One query
/// whatever the number of people, and the map lookup only for a row chosen with a fine pin.
pub(crate) fn hints(conn: &Connection, ids: &[i64], today: &str) -> Result<HashMap<i64, ZoneHint>> {
    let mut out = HashMap::new();
    each_of(conn, ids, |id, rows| {
        if let Some((c, source)) = choose(rows, today) {
            out.insert(id, hint_of(c, source));
        }
    })?;
    Ok(out)
}

/// For one person's record: their hint, and the ids of the rows a map would show ([`on_map`]).
pub(super) fn for_record(
    conn: &Connection,
    id: i64,
    today: &str,
) -> Result<(Option<ZoneHint>, Vec<i64>)> {
    let mut out = (None, Vec::new());
    each_of(conn, &[id], |_, rows| {
        out.0 = choose(rows, today).map(|(c, source)| hint_of(c, source));
        out.1 = on_map(rows, today).map(|c| c.detail_id).collect();
    })?;
    Ok(out)
}

/// Hand each of `ids` who has an address or a place to `each`, with those rows in display order.
fn each_of(conn: &Connection, ids: &[i64], mut each: impl FnMut(i64, &[Candidate])) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let wanted = serde_json::to_string(ids).unwrap_or_default();
    let mut stmt = conn.prepare(
        "SELECT person_id, id, kind, label, value, parts, from_date, to_date, place \
           FROM person_details \
          WHERE person_id IN (SELECT value FROM json_each(?1)) AND kind IN (?2, ?3) \
          ORDER BY person_id, position, id",
    )?;
    let mut rows = stmt.query(params![wanted, KIND_ADDRESS, KIND_LOCATION])?;
    let mut person = None;
    let mut mine: Vec<Candidate> = Vec::new();
    let mut settle = |person: Option<i64>, mine: &mut Vec<Candidate>| {
        if let Some(id) = person {
            each(id, mine);
        }
        mine.clear();
    };
    while let Some(r) = rows.next()? {
        let id: i64 = r.get(0)?;
        if person != Some(id) {
            settle(person, &mut mine);
            person = Some(id);
        }
        let parts: Option<String> = r.get(5)?;
        let pin: Option<String> = r.get(8)?;
        mine.push(Candidate {
            detail_id: r.get(1)?,
            kind: r.get(2)?,
            label: r.get(3)?,
            value: r.get(4)?,
            parts: parts.and_then(|t| serde_json::from_str(&t).ok()),
            from_date: r.get(6)?,
            to_date: r.get(7)?,
            pin: place::from_text(pin.as_deref()),
        });
    }
    settle(person, &mut mine);
    Ok(())
}

/// Today in the zone PM is set to, as `YYYY-MM-DD`: what "has this entry ended" is judged against.
pub(crate) fn today(conn: &Connection) -> String {
    crate::clock::today_sql_in_at(crate::commands::resolve_zone(conn), chrono::Utc::now())
}
