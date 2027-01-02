// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's own places (#1707): home, work, and what else they gave a name. PM owns the list, in the vault's
//! database alone (`own_places`), and a backup has it. They are added, renamed, joined and deleted in Teach.
//!
//! **Where one is comes from the person**: an address, a postcode or a town, looked up in the lists they
//! downloaded ([`crate::map_data::geo`]), or a position they pasted. Nobody is asked anything over the network.
//! [`Exact`] says how much of it PM knows, and PM keeps the town and no more unless they want the exact spot
//! ([`look_up`]).
//!
//! **Who sees them (INVARIANTS.md I-60):** PM's main window, by name and town, and a map of Atlas's own that holds
//! `places.read`, with where they are. Nothing here is logged, put in an error, or given to a model, and no type
//! that holds a position has a `Debug`.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::map_data::address::Wanted;
use crate::map_data::geo::{Lists, Position, Precision, TownsAt};
use crate::mods::package::plain_text_fault;

/// More than anybody gives a name. It keeps a list a mod reads to one answer.
pub const MOST: usize = 500;
pub const NAME_MAX: usize = 80;
/// The most characters of what the person says of where it is.
const WHERE_MAX: usize = 300;
/// The `source` of one the person added themselves.
pub const BY_HAND: &str = "you";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Home,
    Work,
    Other,
}

impl Kind {
    fn key(self) -> &'static str {
        match self {
            Self::Home => "home",
            Self::Work => "work",
            Self::Other => "other",
        }
    }

    fn from_key(key: &str) -> Self {
        match key {
            "home" => Self::Home,
            "work" => Self::Work,
            _ => Self::Other,
        }
    }
}

/// How exactly PM knows where a place is, the finest first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Exact {
    Spot,
    Postcode,
    Town,
}

impl Exact {
    fn key(self) -> &'static str {
        match self {
            Self::Spot => "spot",
            Self::Postcode => "postcode",
            Self::Town => "town",
        }
    }

    fn from_key(key: &str) -> Self {
        match key {
            "spot" => Self::Spot,
            "postcode" => Self::Postcode,
            _ => Self::Town,
        }
    }
}

/// Where a place is.
#[derive(Clone, Copy, PartialEq)]
pub struct Whereabouts {
    pub lat: f64,
    pub lon: f64,
    pub exact: Exact,
}

impl From<Position> for Whereabouts {
    fn from(position: Position) -> Self {
        let (lat, lon, precision) = position.parts();
        let exact = match precision {
            Precision::Building | Precision::Street => Exact::Spot,
            Precision::Postcode => Exact::Postcode,
            Precision::Town => Exact::Town,
        };
        Self { lat, lon, exact }
    }
}

pub struct OwnPlace {
    pub id: i64,
    pub name: String,
    pub kind: Kind,
    pub at: Whereabouts,
    /// [`BY_HAND`], or the id of the mod that offered it.
    pub source: String,
    /// The person said that it is one of theirs. PM draws and hands on no other.
    pub confirmed: bool,
}

/// What looking something up came to.
pub enum LookedUp {
    Here(Whereabouts),
    /// A list PM hasn't got may say: of this country, or of the world's towns where that is empty.
    Needs(&'static str),
    /// The lists that are here have no such place, or several PM can't choose from.
    Unknown,
    /// It is a position, no town is near it, and the person didn't want the exact spot kept.
    NoTown,
}

/// Where `text` is: a position, or an address, a postcode or a town, which is read as `wanted`. With `spot` as
/// exactly as it says, and otherwise the town and no more.
pub fn look_up(lists: &mut Lists, text: &str, wanted: &Wanted, spot: bool) -> LookedUp {
    let found = if let Some((lat, lon)) = position_in(text) {
        Position::new(lat, lon, Precision::Building)
    } else {
        let found = lists.place(wanted);
        match found.position {
            Some(position) => Some(position),
            None if found.needs.is_some() || !lists.has_towns() => {
                return LookedUp::Needs(found.needs.unwrap_or_default());
            }
            None => None,
        }
    };
    match found {
        Some(found) => no_closer(lists, found.into(), spot),
        None => LookedUp::Unknown,
    }
}

/// `found` with `spot` as exactly as it says, and otherwise the town it is in and no more.
pub fn no_closer(lists: &mut Lists, found: Whereabouts, spot: bool) -> LookedUp {
    if spot || found.exact == Exact::Town {
        return LookedUp::Here(found);
    }
    if !lists.has_towns() {
        return LookedUp::Needs("");
    }
    lists
        .town_of(found.lat, found.lon)
        .map_or(LookedUp::NoTown, |town| LookedUp::Here(town.into()))
}

/// The town a place is in, in words: "Leith and Edinburgh, United Kingdom". `None` without the list of towns, or
/// far from any.
pub fn town_of(lists: &mut Lists, at: Whereabouts) -> Option<String> {
    match lists.towns_at(at.lat, at.lon) {
        TownsAt::Near(words) => Some(words),
        TownsAt::Unknown | TownsAt::Nowhere => None,
    }
}

/// Two that are no farther from each other are one place: a building, seen from its two doors.
const SAME_METRES: f64 = 200.0;
/// How long a degree from south to north is.
const DEGREE_METRES: f64 = 111_320.0;

/// Which of `places` somewhere a mod offers is already: the one that is there, or for a town any place in it, so that
/// nobody is offered the town they have their home in.
/// Each of them comes with the town it is in, as [`town_of`] says it, and so does `offered`.
pub fn known<'a>(
    places: &'a [(OwnPlace, Option<String>)],
    offered: Whereabouts,
    town: Option<&String>,
) -> Option<&'a OwnPlace> {
    let metres = |at: Whereabouts| {
        let east = (at.lon - offered.lon + 540.0).rem_euclid(360.0) - 180.0;
        let east = east * offered.lat.to_radians().cos();
        (at.lat - offered.lat).hypot(east) * DEGREE_METRES
    };
    let there = places
        .iter()
        .find(|(place, _)| metres(place.at) <= SAME_METRES);
    let town = town.filter(|_| offered.exact == Exact::Town);
    let (place, _) = there.or_else(|| {
        let town = town?;
        places.iter().find(|(_, of)| of.as_ref() == Some(town))
    })?;
    Some(place)
}

/// A position as maps on a phone or a computer copy one: "55.9533, -3.1883", "55.9533° N, 3.1883° W" or
/// "geo:55.9533,-3.1883". Both numbers need a decimal point, so that no house number is taken for one.
fn position_in(text: &str) -> Option<(f64, f64)> {
    let text = text.trim();
    let text = text.strip_prefix("geo:").unwrap_or(text);
    let text = text.trim_start_matches('(').trim_end_matches(')');
    let (lat, lon) = match text.split_once([',', ';']) {
        Some(halves) => halves,
        None => text.split_once(char::is_whitespace)?,
    };
    Some((
        degrees(lat, 'N', 'S', 90.0)?,
        degrees(lon, 'E', 'W', 180.0)?,
    ))
}

fn degrees(text: &str, plus: char, minus: char, most: f64) -> Option<f64> {
    let text = text.trim();
    let last = text.chars().last()?.to_ascii_uppercase();
    let side = [plus, minus].contains(&last).then_some(last);
    let number = match side {
        Some(_) => &text[..text.len() - 1],
        None => text,
    };
    let number = number.trim().trim_end_matches('°').trim_end();
    let of_a_number = |c: char| c.is_ascii_digit() || matches!(c, '.' | '-' | '+');
    if !number.contains('.') || !number.chars().all(of_a_number) {
        return None;
    }
    let value: f64 = number.parse().ok()?;
    let value = match side {
        // "-3.1883° W" says it twice.
        Some(_) if value < 0.0 => return None,
        Some(side) if side == minus => -value,
        _ => value,
    };
    (value.abs() <= most).then_some(value)
}

/// Whether that is a position at all.
pub fn on_earth(lat: f64, lon: f64) -> bool {
    (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon)
}

fn read(row: &rusqlite::Row) -> rusqlite::Result<OwnPlace> {
    Ok(OwnPlace {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: Kind::from_key(&row.get::<_, String>(2)?),
        at: Whereabouts {
            lat: row.get(3)?,
            lon: row.get(4)?,
            exact: Exact::from_key(&row.get::<_, String>(5)?),
        },
        source: row.get(6)?,
        confirmed: row.get(7)?,
    })
}

/// All of them: homes, then work, then the others, each by name.
pub fn all(conn: &Connection) -> Result<Vec<OwnPlace>> {
    let mut statement = conn.prepare(
        "SELECT id, name, kind, lat, lon, exact, source, confirmed FROM own_places \
          ORDER BY CASE kind WHEN 'home' THEN 0 WHEN 'work' THEN 1 ELSE 2 END, \
                   name COLLATE NOCASE, id LIMIT ?1",
    )?;
    let rows = statement.query_map([MOST as i64], read)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn one(conn: &Connection, id: i64) -> Result<OwnPlace> {
    conn.query_row(
        "SELECT id, name, kind, lat, lon, exact, source, confirmed FROM own_places WHERE id = ?1",
        [id],
        read,
    )
    .optional()?
    .ok_or_else(|| Error::Other("That place isn't on your list any more.".into()))
}

/// A name as it is kept, or what is wrong with it.
pub fn name_of(name: &str) -> Result<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(Error::Other("Give the place a name.".into()));
    }
    if plain_text_fault(&name, NAME_MAX, false, false).is_err() {
        return Err(Error::Other(
            "PM can't keep that name. Use a shorter one in plain letters.".into(),
        ));
    }
    Ok(name)
}

/// Whether the person's words of where it is are short enough to be one address.
pub fn where_of(text: &str) -> Result<&str> {
    let text = text.trim();
    if text.is_empty() {
        return Err(Error::Other("Say where the place is.".into()));
    }
    if text.chars().count() > WHERE_MAX {
        return Err(Error::Other(
            "That is too long for an address. Use the address, the postcode or the town.".into(),
        ));
    }
    Ok(text)
}

/// Add one the person said yes to.
pub fn add(
    conn: &Connection,
    name: &str,
    kind: Kind,
    at: Whereabouts,
    source: &str,
) -> Result<i64> {
    let name = name_of(name)?;
    let many: i64 = conn.query_row("SELECT count(*) FROM own_places", [], |r| r.get(0))?;
    if many >= MOST as i64 {
        return Err(Error::Other(format!(
            "PM keeps at most {MOST} places. Delete one you don't need any more first."
        )));
    }
    conn.execute(
        "INSERT INTO own_places(name, kind, lat, lon, exact, source, confirmed) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)",
        params![name, kind.key(), at.lat, at.lon, at.exact.key(), source],
    )?;
    Ok(conn.last_insert_rowid())
}

/// Add the ones of a mod's that the person ticked, each as they named it: all of them, or none.
pub fn add_offered(
    conn: &Connection,
    source: &str,
    ticked: &[(String, Kind, Whereabouts)],
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for (name, kind, at) in ticked {
        add(&tx, name, *kind, *at, source)?;
    }
    Ok(tx.commit()?)
}

/// Give one another name or kind, and with `at` another position, which is the person's word from then on.
pub fn change(
    conn: &Connection,
    id: i64,
    name: &str,
    kind: Kind,
    at: Option<Whereabouts>,
) -> Result<()> {
    let name = name_of(name)?;
    let was = one(conn, id)?;
    let (at, source) = match at {
        Some(at) => (at, BY_HAND),
        None => (was.at, was.source.as_str()),
    };
    put(conn, id, &name, kind, at, source)
}

fn put(
    conn: &Connection,
    id: i64,
    name: &str,
    kind: Kind,
    at: Whereabouts,
    source: &str,
) -> Result<()> {
    conn.execute(
        "UPDATE own_places SET name = ?2, kind = ?3, lat = ?4, lon = ?5, exact = ?6, source = ?7, \
                confirmed = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
          WHERE id = ?1",
        params![id, name, kind.key(), at.lat, at.lon, at.exact.key(), source],
    )?;
    Ok(())
}

/// Make two into one. `keep` keeps its name, is home or work if either was, and is where the one that is known
/// more exactly is.
pub fn join(conn: &Connection, keep: i64, gone: i64) -> Result<()> {
    if keep == gone {
        return Err(Error::Other("Choose two different places.".into()));
    }
    let tx = conn.unchecked_transaction()?;
    let (kept, other) = (one(&tx, keep)?, one(&tx, gone)?);
    let kind = match kept.kind {
        Kind::Other => other.kind,
        own => own,
    };
    let (at, source) = match other.at.exact < kept.at.exact {
        true => (other.at, other.source.as_str()),
        false => (kept.at, kept.source.as_str()),
    };
    put(&tx, keep, &kept.name, kind, at, source)?;
    delete(&tx, gone)?;
    Ok(tx.commit()?)
}

pub fn delete(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM own_places WHERE id = ?1", [id])?;
    Ok(())
}

#[cfg(test)]
#[path = "your_places_tests.rs"]
mod tests;
