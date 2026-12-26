// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The one thing of the address book a mod may read (`people.places`, #1269): of each person their name,
//! their addresses, and where they are now. Only a mod of Atlas's own may ask, and one that does can hold
//! nothing that would take it any further (`mods::package::BESIDE_PEOPLE_PLACES`).
//!
//! **Every field is written out here, from one SELECT**, so that a column added to the tables later isn't
//! in it by itself. Nobody in Trash is, nor an address that has ended, nor a place somebody has moved on
//! from: of those the one that holds today, by the rule the time difference has
//! ([`super::zone_hint::now_of`]).
//!
//! `scripts/check-contacts-write-fence.mjs` holds this file to that (rule 9): it writes nothing, it names no
//! other kind of detail, and only `mods/api/place_calls.rs` may name it. What it hands over goes to a
//! sealed frame that asked, never to a model, a log or an app of the MCP server. It holds where people
//! live, so nothing here has a `Debug`.

use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;

use super::address_format::{by_code, Number, Shape};
use super::zone_hint::{
    holds_today, lines_of, now_of, pinned_country, says_something, today, written, Candidate,
};
use super::{named_by_a_way_to_reach_them, place, Result, KIND_ADDRESS, KIND_LOCATION};
use crate::map_data::address::{nation, Habits, Side, Wanted};
use crate::map_data::geo::{Position, Precision};

/// The most rows one page has, and the most characters of each text in it.
pub const PER_PAGE: usize = 500;
const NAME_MAX: usize = 200;
const LABEL_MAX: usize = 60;
const TEXT_MAX: usize = 300;
/// For somebody PM knows by nothing but a way to reach them, which isn't told.
const NO_NAME: &str = "No name";

/// An address, or where somebody is now.
pub struct Place {
    /// `people.uid`, which means nothing outside this vault.
    pub person: String,
    /// What PM calls them, or [`NO_NAME`].
    pub name: String,
    pub id: i64,
    pub now: bool,
    pub label: String,
    pub text: String,
    /// Of where they are now: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`.
    pub since: Option<String>,
    /// What it says of where that is, to look up on this computer.
    pub wanted: Wanted,
}

pub struct Page {
    pub places: Vec<Place>,
    /// Where the next page goes on, when there is one.
    pub next: Option<Cursor>,
}

/// The last row somebody had. The next page has what comes after it in the order, whatever went or came
/// meanwhile, so nobody who is gone is on it and nobody is passed over.
pub struct Cursor {
    person: String,
    id: i64,
}

impl Cursor {
    /// One that [`Cursor::text`] wrote.
    pub fn read(text: &str) -> Option<Self> {
        let (person, id) = text.split_once('.')?;
        let id = id.parse().ok().filter(|id: &i64| *id > 0)?;
        let cursor = Self {
            person: person.to_owned(),
            id,
        };
        // As it is written and no other way.
        (is_uid(person) && cursor.text() == text).then_some(cursor)
    }

    pub fn text(&self) -> String {
        format!("{}.{}", self.person, self.id)
    }
}

/// Whether this could be a person's: 32 hex characters.
fn is_uid(text: &str) -> bool {
    text.len() == 32
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn cut(text: &str, most: usize) -> String {
    text.trim().chars().take(most).collect()
}

/// Everybody's places, a page at a time: by person, then by row. What is answered is what the store says now.
pub fn places(conn: &Connection, after: Option<&Cursor>) -> Result<Page> {
    places_on(conn, after, &today(conn), PER_PAGE)
}

pub(super) fn places_on(
    conn: &Connection,
    after: Option<&Cursor>,
    today: &str,
    most: usize,
) -> Result<Page> {
    let mut page: Vec<Place> = Vec::new();
    let from = after.map(|c| c.person.as_str());
    each_person(conn, from, today, |who, rows| {
        let had = after.filter(|c| c.person == who.uid).map_or(0, |c| c.id);
        let mut rows: Vec<&Candidate> = rows.into_iter().filter(|c| c.detail_id > had).collect();
        if rows.is_empty() {
            return Ok(true);
        }
        rows.sort_by_key(|c| c.detail_id);
        let name = match named_by_a_way_to_reach_them(conn, &who.uid, &who.name)? {
            true => NO_NAME.to_owned(),
            false => cut(&who.name, NAME_MAX),
        };
        page.extend(rows.into_iter().map(|c| place_of(who, &name, c)));
        Ok(page.len() <= most)
    })?;
    let more = page.len() > most;
    page.truncate(most);
    let next = page.last().filter(|_| more).map(|last| Cursor {
        person: last.person.clone(),
        id: last.id,
    });
    Ok(Page { places: page, next })
}

/// How many people have an address or a place that a country's list could help put on the map: one with a
/// postcode, or with a region that says which town is meant.
#[derive(Serialize)]
pub struct InCountry {
    /// ISO 3166-1, two capitals.
    code: &'static str,
    people: u32,
}

/// The countries whose lists would place somebody, the most people first. For PM's own window, which is
/// where the person chooses to download one; a mod isn't told.
pub fn countries(conn: &Connection) -> Result<Vec<InCountry>> {
    let mut counts: Vec<InCountry> = Vec::new();
    each_person(conn, None, &today(conn), |_, rows| {
        let helps = |c: &&Candidate| wanted(c).list_that_may_help();
        let mut theirs: Vec<_> = rows.iter().filter_map(helps).collect();
        theirs.sort_unstable();
        theirs.dedup();
        for code in theirs {
            match counts.iter_mut().find(|c| c.code == code) {
                Some(count) => count.people += 1,
                None => counts.push(InCountry { code, people: 1 }),
            }
        }
        Ok(true)
    })?;
    counts.sort_by(|a, b| b.people.cmp(&a.people).then(a.code.cmp(b.code)));
    Ok(counts)
}

struct Who {
    uid: String,
    name: String,
}

/// Hand each person outside Trash to `each` with the rows of theirs that hold today, in the order of their
/// uids from `from` on, until it says that is enough.
fn each_person(
    conn: &Connection,
    from: Option<&str>,
    today: &str,
    mut each: impl FnMut(&Who, Vec<&Candidate>) -> Result<bool>,
) -> Result<()> {
    let mut statement = conn.prepare(
        "SELECT p.uid, p.display_name, d.id, d.kind, d.label, d.value, d.parts, d.from_date, d.to_date, \
                d.place \
           FROM people p JOIN person_details d ON d.person_id = p.id \
          WHERE p.trashed_at IS NULL AND d.kind IN (?1, ?2) AND p.uid >= ?3 \
          ORDER BY p.uid, d.position, d.id",
    )?;
    let mut rows = statement.query(params![
        KIND_ADDRESS,
        KIND_LOCATION,
        from.unwrap_or_default()
    ])?;
    let mut settle = |who: &Who, all: &[Candidate]| {
        let now = now_of(all, today).map(|c| c.detail_id);
        let current = all.iter().filter(|c| {
            Some(c.detail_id) == now
                || (c.kind == KIND_ADDRESS && says_something(c) && holds_today(c, today))
        });
        each(who, current.collect())
    };
    let mut who: Option<Who> = None;
    let mut theirs: Vec<Candidate> = Vec::new();
    while let Some(row) = rows.next()? {
        let uid: String = row.get(0)?;
        if who.as_ref().is_none_or(|who| who.uid != uid) {
            if let Some(who) = &who {
                if !settle(who, &theirs)? {
                    return Ok(());
                }
            }
            theirs.clear();
            who = Some(Who {
                uid,
                name: row.get(1)?,
            });
        }
        let parts: Option<String> = row.get(6)?;
        let pin: Option<String> = row.get(9)?;
        theirs.push(Candidate {
            detail_id: row.get(2)?,
            kind: row.get(3)?,
            label: row.get(4)?,
            value: row.get(5)?,
            parts: parts.and_then(|text| serde_json::from_str(&text).ok()),
            from_date: row.get(7)?,
            to_date: row.get(8)?,
            pin: place::from_text(pin.as_deref()),
        });
    }
    if let Some(who) = &who {
        settle(who, &theirs)?;
    }
    Ok(())
}

fn place_of(who: &Who, name: &str, c: &Candidate) -> Place {
    let now = c.kind == KIND_LOCATION;
    Place {
        person: who.uid.clone(),
        name: name.to_owned(),
        id: c.detail_id,
        now,
        label: cut(&c.label, LABEL_MAX),
        text: cut(&c.value, TEXT_MAX),
        since: c.from_date.clone().filter(|date| now && is_date(date)),
        wanted: wanted(c),
    }
}

/// Whether a date is as long as a year, a month or a day of one, and is one.
fn is_date(date: &str) -> bool {
    let day = match date.len() {
        4 => [date, "-01-01"].concat(),
        7 => [date, "-01"].concat(),
        10 => date.to_owned(),
        _ => return false,
    };
    day.bytes().next().is_some_and(|b| b.is_ascii_digit())
        && chrono::NaiveDate::parse_from_str(&day, "%Y-%m-%d").is_ok()
}

/// What a row says of where it is, read the way the time difference reads it ([`written`]).
fn wanted(c: &Candidate) -> Wanted {
    let pin = c.pin.as_ref().and_then(|pin| {
        let precision = match pin.precision.as_str() {
            "building" => Precision::Building,
            "street" => Precision::Street,
            "postcode" => Precision::Postcode,
            "city" => Precision::Town,
            // Only the middle of a region or a country, where nobody lives.
            _ => return None,
        };
        Position::new(pin.lat, pin.lon, precision)
    });
    let (named, mut areas) = written(&c.value, c.parts.as_ref());
    let country = pinned_country(c).unwrap_or(named);
    let mut wanted = if let Some(parts) = c.parts.as_ref().and_then(Value::as_object) {
        let part = |name: &str| {
            let text = parts.get(name).and_then(Value::as_str);
            text.filter(|text| !text.trim().is_empty())
        };
        // Without a town, a region isn't one.
        let has_town = part("city").is_some() && !areas.is_empty();
        let town = has_town.then(|| areas.remove(0));
        // Nor does its postcode say another country than the one PM can't read.
        let known = !country.is_empty() || part("country").is_none();
        let postcode = part("postal_code").filter(|_| known);
        Wanted::of_parts(country, postcode, town, areas)
    } else {
        let (_, mut lines) = lines_of(&c.value);
        let part_of_uk = lines.pop_if(|line| nation(line).is_some());
        let mut wanted = Wanted::of_lines(country, habits_of(country), &lines);
        wanted.within.extend(part_of_uk.map(str::to_owned));
        wanted
    };
    wanted.pin = pin;
    wanted
}

/// Where a country writes the numbers of an address, by the table of how each writes one.
fn habits_of(country: &str) -> Habits {
    let row = by_code(country);
    Habits {
        postcode: match row.map(|row| row.shape) {
            Some(Shape::PostcodeCity) => Side::Before,
            Some(Shape::CityPostcode | Shape::CityRegionPostcode | Shape::PostcodeOwnLine) => {
                Side::After
            }
            Some(Shape::LargestFirst) | None => Side::Either,
        },
        house: match row.map(|row| row.number) {
            Some(Number::Before | Number::BeforeComma) => Side::Before,
            Some(Number::After | Number::AfterComma) => Side::After,
            None => Side::Either,
        },
    }
}

#[cfg(test)]
#[path = "for_mods_tests.rs"]
mod tests;
