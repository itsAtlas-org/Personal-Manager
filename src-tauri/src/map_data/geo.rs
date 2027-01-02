// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! From an address to a position, on this computer: the lists the person downloaded ([`super::lists`]) are
//! read here, and nobody is asked anything. What an address says is read in [`super::address`].
//!
//! **What answers, the first that can** ([`Lists::place`]):
//! 1. a pin the address already has, unless it is only the middle of a region or a country;
//! 2. its postcode, in the list of its country, or the first half of it where that is as much as the list
//!    has ([`first_half`]);
//! 3. its town, when it is clear which one is meant ([`clear`]);
//! 4. nothing, and which country's list would help, if one would.
//!
//! **No position is better than a wrong one.** So of a town:
//! - Everything the address says it is in has to be true of it ("Portland, Maine"). A region is read by where
//!   its postcodes are, in the words people have for it ("Miyagi" for "Miyagi Ken"); or it is a large town,
//!   and then the name before it one near that ("Kreuzberg, Berlin") or in its region ("Marbella, Málaga").
//! - It is the only one of that name, or ten times larger than the next.
//! - Where the address has something PM can't check, a postcode that placed nothing or a region by a name no
//!   list has ("Catalonia"), size says very little: that may be of the smaller one. And villages are only in
//!   their country's own list, so while that isn't here, only a large town or a capital is taken for the only
//!   one then.
//! - A name it once had, or has in another language, doesn't make it one of two towns, but keeps PM from
//!   choosing the smaller that is called so.
//! - Without a country it has to be a capital, of a country or of a region, or have over a million people.
//! - A state alone is no town of its name in another ("Indiana, USA").
//!
//! It is still wrong now and then: of addresses with a region and no postcode about one in a hundred and
//! fifty, nearly all of them villages taken for another of their name in the same region.
//!
//! **And from a position to a town** ([`Lists::towns_at`]), for a photo that says where it was taken.
//!
//! What comes in is where somebody lives, or was. Nothing here prints it, puts it in an error or keeps it, and no
//! type that holds it has a `Debug`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;

use super::address::{
    area_key, first_half, is_letters, key, letters, list_of, list_with_towns, nation, regions_of,
    state, Wanted,
};
use super::{lists, source};

/// How exactly a place is known, in the contract's words (`src/kit/mapData.ts`).
#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Precision {
    Building,
    Street,
    Postcode,
    Town,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
pub struct Position {
    lat: f64,
    lon: f64,
    precision: Precision,
}

impl Position {
    /// A position on Earth, or `None` for numbers that aren't one.
    pub fn new(lat: f64, lon: f64, precision: Precision) -> Option<Self> {
        ((-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon)).then_some(Self {
            lat,
            lon,
            precision,
        })
    }

    /// Its latitude, its longitude and how exactly it is known: for the person's own places, which are kept.
    pub fn parts(self) -> (f64, f64, Precision) {
        (self.lat, self.lon, self.precision)
    }
}

/// Where an address is, or whose list would say.
pub struct Found {
    pub position: Option<Position>,
    /// Only without a position.
    pub needs: Option<&'static str>,
}

/// Degrees as the lists keep them: whole hundred-thousandths, about a metre.
pub(super) const PER_DEGREE: f64 = 100_000.0;

/// Two places nearer to each other than this many degrees are one, for a map of towns.
const APART: f64 = 0.3;

/// How far a town may be from the middle of its municipality, in degrees. Altamira is three from its own.
const WIDEST: f64 = 4.0;

/// Which tenth of a degree a position is in, by number: the next one east is one more, and the next one
/// north [`ROW`] more. In hundred-thousandths of a degree.
pub(super) fn cell(lat: i64, lon: i64) -> i64 {
    (lat + 9_000_000) / 10_000 * ROW + (lon + 18_000_000) / 10_000
}
const ROW: i64 = 10_000;

#[derive(Clone, Copy)]
struct Spot {
    lat: f64,
    lon: f64,
}

impl Spot {
    fn is_apart(self, other: Self) -> bool {
        let lon = (self.lon - other.lon).abs() * self.lat.to_radians().cos();
        (self.lat - other.lat).abs() > APART || lon > APART
    }

    fn degrees_from(self, other: Self) -> f64 {
        (self.lat - other.lat).hypot(self.lon - other.lon)
    }

    /// Over the ground.
    fn km_from(self, other: Self) -> f64 {
        let (a, b) = (self.lat.to_radians(), other.lat.to_radians());
        let (up, along) = (b - a, (other.lon - self.lon).to_radians());
        let half = (up / 2.0).sin().powi(2) + a.cos() * b.cos() * (along / 2.0).sin().powi(2);
        2.0 * half.sqrt().min(1.0).asin().to_degrees() * KM_PER_DEGREE
    }

    fn known_by(self, precision: Precision) -> Option<Position> {
        Position::new(self.lat, self.lon, precision)
    }

    #[allow(clippy::cast_possible_truncation)] // it was a whole number
    fn cell(self) -> i64 {
        cell(
            (self.lat * PER_DEGREE).round() as i64,
            (self.lon * PER_DEGREE).round() as i64,
        )
    }
}

#[derive(Clone)]
struct Town {
    at: Spot,
    /// The short code of its region in the list of towns, or nothing.
    region: String,
    people: i64,
    /// Of a country, or of a region of one.
    capital: bool,
    /// The name asked for is its own, and not one it had or has in another language.
    own_name: bool,
    /// A county or a district, somewhere in it. It keeps a town of its name from being the only one.
    wide: bool,
}

impl Town {
    fn is_large(&self) -> bool {
        self.capital || self.people >= KNOWN_AT_HOME_FROM
    }
}

/// A town by how far off its middle is, and how far it reaches, in kilometres.
struct Around {
    far: f64,
    reach: f64,
    id: i64,
}

/// The people of a place that is only in its country's own list: fewer than the list of towns goes down to.
const UNLISTED: i64 = 500;

/// From this many people on, a town may be meant without its country being named.
const KNOWN_EVERYWHERE_FROM: i64 = 1_000_000;

/// From this many on, or as a capital, it may be taken for the only one of its name although the address says
/// something PM can't check, and the villages of its country aren't here. An Irish list has none either.
const KNOWN_AT_HOME_FROM: i64 = 100_000;

/// How much larger than the next of its name a town is when it is the one meant, and when it is that
/// whatever postcode PM can't read says.
const FAR_LARGER: i64 = 10;
const FAR_LARGER_THAN_A_VILLAGE: i64 = 500;
/// And how much larger when it only is or was called so elsewhere ("Bangalore"), and the next still is.
const FAR_BETTER_KNOWN: i64 = 1_000;

/// Countries that are one town, for a map.
const ONE_TOWN: [&str; 6] = ["GI", "HK", "MC", "MO", "SG", "VA"];

/// The furthest a spot is still said to be near a town, in kilometres. At sea it is near none. This and
/// [`reach`] are what the Travel mod goes by too (`mods/atlas.travel/src/places/towns.ts`).
const FURTHEST_KM: f64 = 80.0;
const KM_PER_DEGREE: f64 = 111.2;

/// How far from its middle a town of so many is still that town, in kilometres.
#[allow(clippy::cast_precision_loss)] // the world has fewer
fn reach(people: i64) -> f64 {
    (0.25 * (people as f64 / 1_000.0).sqrt()).max(1.5)
}

/// Which towns a position is at ([`Lists::towns_at`]).
pub enum TownsAt {
    /// The list of towns isn't here, or has no names yet.
    Unknown,
    /// None is near: at sea, or far from anywhere.
    Nowhere,
    /// In words, with their country: "Leith and Edinburgh, United Kingdom".
    Near(String),
}

/// What looking an address up by its postcode came to.
enum ByPostcode {
    Here(Position),
    /// The list has the postcode where the address doesn't say it is, so one of the two is wrong.
    Elsewhere,
    Unknown,
}

/// What looking an address up by its town came to.
#[derive(Default)]
struct ByTown {
    position: Option<Position>,
    /// The country's list may say more: it has the villages, and which region a town is in.
    unread: bool,
}

/// A state, a county or a district of a country's list.
struct Area {
    /// Below nought for a state.
    id: i64,
    name: String,
}

/// The lists that are on this computer, each opened when it is first asked. The caller holds the map's one
/// lock for as long as this lives (`MapData::with_lists`).
pub struct Lists {
    data_dir: PathBuf,
    open: HashMap<&'static str, Option<Connection>>,
    /// Of each country's list, once they are asked for.
    areas: HashMap<&'static str, Vec<Area>>,
    /// Called as the lists close.
    #[cfg(test)]
    pub(super) on_close: Option<Box<dyn FnOnce()>>,
}

#[cfg(test)]
impl Drop for Lists {
    fn drop(&mut self) {
        if let Some(on_close) = self.on_close.take() {
            on_close();
        }
    }
}

impl Lists {
    pub(super) fn new(data_dir: &Path) -> Self {
        Self {
            data_dir: data_dir.to_path_buf(),
            open: HashMap::new(),
            areas: HashMap::new(),
            #[cfg(test)]
            on_close: None,
        }
    }

    /// Whether there may be a list of that country to get. Once the world's is here, one it has nothing of has
    /// none.
    fn is_to_get(&self, country: &str) -> bool {
        source::WHOLE_ELSEWHERE.contains(&country)
            || !lists::path_of(&self.data_dir, lists::WORLD).exists()
    }

    fn list(&mut self, name: &'static str) -> Option<&Connection> {
        let path = lists::path_of(&self.data_dir, name);
        self.open
            .entry(name)
            .or_insert_with(|| look(&path, name))
            .as_ref()
    }

    /// Where an address is, by the rules above.
    pub fn place(&mut self, wanted: &Wanted) -> Found {
        let found = match wanted
            .pin
            .map_or_else(|| self.by_postcode(wanted), ByPostcode::Here)
        {
            ByPostcode::Here(position) => ByTown {
                position: Some(position),
                unread: false,
            },
            ByPostcode::Elsewhere => ByTown::default(),
            ByPostcode::Unknown => self.by_town(wanted),
        };
        let needs = match found.position {
            Some(_) => None,
            None => wanted
                .list()
                .or_else(|| list_with_towns(wanted.country).filter(|_| found.unread))
                .filter(|country| self.list(country).is_none() && self.is_to_get(country)),
        };
        Found {
            position: found.position,
            needs,
        }
    }

    fn by_postcode(&mut self, wanted: &Wanted) -> ByPostcode {
        let Some(list) = wanted.list() else {
            return ByPostcode::Unknown;
        };
        // One in the text that isn't in the list may be no postcode. But of an Irish one the list has no more
        // than half, and an American one's is a whole one with more behind it.
        let halves_are_sure = wanted.own_code || (wanted.sure && list == "IE");
        let whole = wanted.codes.iter().map(|code| (code.as_str(), wanted.sure));
        let halves = (wanted.codes.iter())
            .filter_map(|code| Some((first_half(list, code)?, halves_are_sure)));
        let mut found = ByPostcode::Unknown;
        for (code, sure) in whole.chain(halves) {
            let there = self.places_with(code, list).unwrap_or_default();
            let one = self.the_one_named(&there, wanted, sure, list);
            if let Some(here) = one.and_then(|at| at.known_by(Precision::Postcode)) {
                return ByPostcode::Here(here);
            }
            if !there.is_empty() {
                found = ByPostcode::Elsewhere;
            }
        }
        found
    }

    fn places_with(&mut self, code: &str, list: &'static str) -> Option<Vec<(String, Spot)>> {
        let mut rows = self
            .list(list)?
            .prepare_cached(
                "SELECT p.name, c.lat, c.lon FROM codes c JOIN places p ON p.id = c.place \
                 WHERE c.code = ?1 ORDER BY c.place",
            )
            .ok()?;
        let mut places = rows
            .query_map([code], |r| Ok((r.get(0)?, spot(r, 1)?)))
            .ok()?
            .collect::<Result<Vec<(String, Spot)>, _>>()
            .ok()?;
        drop(rows);
        for (name, at) in &mut places {
            *at = self.seat(name, *at, list);
        }
        Some(places)
    }

    /// Where the town of a municipality is, for a list that has the middle of each: Brazil's, some of which are
    /// as large as a country.
    fn seat(&mut self, name: &str, middle: Spot, list: &str) -> Spot {
        if list != "BR" {
            return middle;
        }
        let towns = self.large_towns_called(name, list).unwrap_or_default();
        let near = towns
            .iter()
            .map(|town| (town.at.degrees_from(middle), town.at));
        let nearest = near.min_by(|a, b| a.0.total_cmp(&b.0));
        nearest
            .filter(|(far, _)| *far < WIDEST)
            .map_or(middle, |(_, at)| at)
    }

    /// Which of the places with an address's postcode it is in: the one it names, or one where a town by the
    /// name beside it is. Where it names none of them, the first if they are all together and the postcode
    /// can't be anything else.
    fn the_one_named(
        &mut self,
        there: &[(String, Spot)],
        wanted: &Wanted,
        sure: bool,
        list: &'static str,
    ) -> Option<Spot> {
        let names = wanted
            .beside
            .iter()
            .chain(&wanted.town)
            .chain(&wanted.within);
        let names: Vec<String> = names.map(|name| key(name)).collect();
        let there: Vec<(String, Spot)> = (there.iter())
            .map(|(place, at)| (without_district(place), *at))
            .collect();
        let named = |same: &dyn Fn(&str, &str) -> bool| {
            let mut names = names.iter();
            names.find_map(|name| there.iter().find(|(place, _)| same(name, place)))
        };
        // "15230 Frankfurt" is the postcode of "Frankfurt (Oder)".
        let begins = |name: &str, place: &str| place.starts_with(&[name, " "].concat());
        let one = named(&|name, place| name == place)
            .or_else(|| named(&|name, place| begins(name, place)))
            .or_else(|| named(&|name, place| is_short_for(name, place)))
            .or_else(|| there.iter().find(|(place, _)| says(&wanted.text, place)));
        if let Some((_, at)) = one {
            return Some(*at);
        }
        // The list has the name of a quarter or a village, or the town's in another language, and the address
        // that of the town. Or it says no more than the region. A number in a text needs the name beside it.
        let telling = match wanted.sure {
            true => names.len(),
            false => 1,
        };
        for name in names.iter().take(telling) {
            let towns = self.towns_called(name, wanted.country);
            let is_there = |at: Spot| towns.iter().any(|town| !town.at.is_apart(at));
            let there = there.iter().map(|(_, at)| *at);
            if let Some(at) = there.clone().find(|at| is_there(*at)) {
                return Some(at);
            }
            let areas = self.areas_called(&area_key(name), list);
            if let Some(at) = there.clone().find(|at| self.has_near(&areas, *at, list)) {
                return Some(at);
            }
        }
        let (_, first) = there.first()?;
        let together = there.iter().all(|(_, at)| !first.is_apart(*at));
        (sure && together).then_some(*first)
    }

    fn by_town(&mut self, wanted: &Wanted) -> ByTown {
        let found = self.by_its_name(wanted).unwrap_or_default();
        match found.position {
            None if ONE_TOWN.contains(&wanted.country) => ByTown {
                position: self.largest_in(wanted.country),
                unread: false,
            },
            _ => found,
        }
    }

    fn by_its_name(&mut self, wanted: &Wanted) -> Option<ByTown> {
        let country = wanted.country;
        let mut name = key(wanted.town.as_ref()?);
        let mut within: Vec<String> = wanted.within.iter().map(|name| area_key(name)).collect();
        // Something in the address that PM can't check, which may say it is a smaller one.
        let mut in_doubt = !wanted.codes.is_empty();
        if let Some(street) = wanted.street.as_deref().map(key) {
            if !self.towns_called(&street, country).is_empty() {
                within.insert(0, std::mem::replace(&mut name, street));
                in_doubt = true;
            }
        }
        // What a part of the UK shares its name with is a village.
        if country == "GB" && nation(&name).is_some() {
            return None;
        }
        // "New York, New York" says nothing more than its first half.
        within.retain(|more| *more != name);
        if country.is_empty() && !within.is_empty() {
            return None;
        }
        // "Halle (Saale)" is all of it its name. So is "Reggio, Calabria", as a large town's: a small one's may
        // be a village called after both ("Reynosa Tamaulipas").
        let joined = within.first().map(|more| [&name, " ", more].concat());
        let whole = wanted.whole.as_deref().map(key);
        let whole = whole
            .filter(|whole| !self.towns_called(whole, country).is_empty())
            .or_else(|| {
                joined.filter(|joined| {
                    let towns = self.large_towns_called(joined, country);
                    towns.is_some_and(|towns| towns.iter().any(Town::is_large))
                })
            });
        if let Some(whole) = whole {
            within.retain(|more| !whole.ends_with(&[" ", more].concat()));
            name = whole;
        }
        let mut towns = self.towns_called(&name, country);
        let mut unread = false;
        for area in &within {
            if let Some(there) = self.those_in(&towns, area, country) {
                towns = there;
                continue;
            }
            // Not a region here, but it may be the town and what came before it a quarter of that. Or in
            // Ireland, whose counties no list has, the county, which most often has the name of a town in it.
            let mut around = self.large_towns_called(area, country).unwrap_or_default();
            let large = around.iter().any(Town::is_large);
            around.retain(|other| other.is_large() || (country == "IE" && !large));
            let near = |town: &Town| around.iter().any(|other| !other.at.is_apart(town.at));
            if towns.iter().any(near) && (large || !towns.iter().any(Town::is_large)) {
                towns.retain(near);
                continue;
            }
            unread = true;
            // Or a region that has the name of its town, and then that one is in it. England is no such region.
            if large {
                let in_one = |town: &Town| around.iter().any(|other| other.region == town.region);
                towns.retain(|town| country != "GB" && in_one(town));
            } else if !self.towns_called(area, country).is_empty() {
                // A quarter of a small town that isn't in the lists, so whatever has its name is elsewhere.
                towns.retain(Town::is_large);
            }
        }
        in_doubt |= unread;
        let villages = list_with_towns(country).is_some_and(|list| self.list(list).is_some());
        let mut town = clear(&towns, in_doubt).filter(|town| match country.is_empty() {
            true => town.capital || town.people >= KNOWN_EVERYWHERE_FROM,
            false => town.is_large() || !in_doubt || villages,
        });
        // Only a region, and the town of that name in another: "Indiana, USA".
        if within.is_empty()
            && town.is_some_and(|one| self.is_of_another_state(one, &name, country))
        {
            town = None;
        }
        Some(ByTown {
            position: town.and_then(|town| town.at.known_by(Precision::Town)),
            // The list of towns has no village.
            unread: unread || towns.is_empty(),
        })
    }

    /// The towns by that name, the largest first: in `country`, or anywhere when that is empty.
    fn towns_called(&mut self, name: &str, country: &'static str) -> Vec<Town> {
        let mut towns = self.large_towns_called(name, country).unwrap_or_default();
        for (at, wide) in self.places_called(name, country).unwrap_or_default() {
            match towns.iter_mut().find(|town| !town.at.is_apart(at)) {
                // The county around it may be called so without the town being.
                Some(town) => town.own_name |= !wide,
                None => towns.push(Town {
                    at,
                    region: String::new(),
                    people: UNLISTED,
                    capital: false,
                    own_name: true,
                    wide,
                }),
            }
        }
        towns
    }

    fn large_towns_called(&mut self, name: &str, country: &str) -> Option<Vec<Town>> {
        let mut rows = self
            .list(lists::TOWNS)?
            .prepare_cached(
                "SELECT t.lat, t.lon, t.region, t.people, t.capital, n.own \
                 FROM names n JOIN towns t ON t.id = n.town \
                 WHERE n.name = ?1 AND (?2 = '' OR t.country = ?2) ORDER BY t.people DESC, t.id",
            )
            .ok()?;
        let towns = rows
            .query_map([name, country], |r| {
                Ok(Town {
                    at: spot(r, 0)?,
                    region: r.get(2)?,
                    people: r.get(3)?,
                    capital: r.get(4)?,
                    own_name: r.get(5)?,
                    wide: false,
                })
            })
            .ok()?
            .collect::<Result<_, _>>()
            .ok();
        towns
    }

    /// Where the country's own list has places by that name, and then counties and districts.
    fn places_called(&mut self, name: &str, country: &'static str) -> Option<Vec<(Spot, bool)>> {
        // Not the islands of the Crown, which are in the UK's.
        let own = list_of(country).filter(|list| *list == country)?;
        let mut rows = self
            .list(own)?
            .prepare_cached(
                "SELECT s.lat, s.lon, s.wide FROM spots s JOIN places p ON p.id = s.place \
                 WHERE p.name = ?1 ORDER BY s.wide",
            )
            .ok()?;
        let mut places = rows
            .query_map([name], |r| Ok((spot(r, 0)?, r.get(2)?)))
            .ok()?
            .collect::<Result<Vec<(Spot, bool)>, _>>()
            .ok()?;
        drop(rows);
        for (at, _) in &mut places {
            *at = self.seat(name, *at, own);
        }
        Some(places)
    }

    /// The towns that are in the region by that name, as [`area_key`] has it. `None` when no list here has
    /// it: it may be the name in another language, or in the country's list, or no region at all.
    fn those_in(&mut self, towns: &[Town], area: &str, country: &'static str) -> Option<Vec<Town>> {
        let code = state_of(country, area)
            .map(str::to_owned)
            .or_else(|| Some(letters(area)).filter(|code| self.is_region(code, country)));
        // Of one PM knows, the list may have the letters, or the name in another language.
        let known = region_of(country, area).map_or("", |(.., number)| number);
        let same = regions_of(country)
            .iter()
            .filter(|(.., number)| *number == known);
        let names = same.flat_map(|(short, name, _)| [short.to_lowercase(), (*name).to_owned()]);
        let areas = list_of(country).map_or_else(Vec::new, |list| {
            let mut areas = names.map(|name| self.areas_called(&name, list));
            let there = areas.find(|areas| !areas.is_empty());
            there.unwrap_or_else(|| self.areas_called(area, list))
        });
        if code.is_none() && areas.is_empty() {
            return None;
        }
        // "mazowieckie" is a state its list has in English, and not the county of Wysokie Mazowieckie.
        let a_guess = code.is_none() && areas.iter().all(|area| *area > 0) && {
            let list = list_of(country).and_then(|list| self.areas.get(list));
            !list.is_some_and(|list| list.iter().any(|a| a.name == area))
        };
        let mut there = Vec::new();
        for town in towns {
            // A place that is only in the country's own list has no such letters there.
            let is_in = match &code {
                Some(code) if !town.region.is_empty() => town.region == *code,
                _ => list_of(country).is_some_and(|list| self.is_in(town, &areas, country, list)),
            };
            there.extend(is_in.then(|| town.clone()));
        }
        Some(there).filter(|there| !a_guess || !there.is_empty())
    }

    /// Whether a state of the country has the name of this town and the town is in another.
    fn is_of_another_state(&mut self, town: &Town, name: &str, country: &'static str) -> bool {
        if let Some(code) = state_of(country, name).filter(|_| !town.region.is_empty()) {
            return town.region != code;
        }
        let Some(list) = list_of(country) else {
            return false;
        };
        let name = area_key(name);
        let mut states = self.areas_called(&name, list);
        states.retain(|area| *area < 0);
        // León is a large town, and Nuevo León a state it isn't in.
        let all = self.areas.get(list).map_or(&[][..], Vec::as_slice);
        let called_so = all.iter().any(|a| a.id < 0 && a.name == name);
        (called_so || !town.is_large())
            && !states.is_empty()
            && !self.is_in(town, &states, country, list)
    }

    /// Whether a town is in one of the areas: one of their postcodes is near it. Or near more than a quarter of
    /// the large towns of its region, where the area is a state: some lists have one position for all of a wide
    /// municipality.
    fn is_in(&mut self, town: &Town, areas: &[i64], country: &str, list: &'static str) -> bool {
        if self.has_near(areas, town.at, list) {
            return true;
        }
        let states: Vec<i64> = areas.iter().copied().filter(|area| *area < 0).collect();
        if town.region.is_empty() || states.is_empty() {
            return false;
        }
        let others = self.largest_of(&town.region, country).unwrap_or_default();
        let near = (others.iter()).filter(|at| self.has_near(&states, **at, list));
        near.count() * 4 > others.len()
    }

    /// The states, counties and districts by that name in a country's list. A state's may have more to it
    /// there ("Coahuila de Zaragoza", "Miyagi Ken", "Kanton Zürich"), and only then may a county's.
    fn areas_called(&mut self, area: &str, list: &'static str) -> Vec<i64> {
        if !self.areas.contains_key(list) {
            let areas = self.all_areas(list).unwrap_or_default();
            self.areas.insert(list, areas);
        }
        let (begins, ends) = ([area, " "].concat(), [" ", area].concat());
        let long = area.chars().count() > 2;
        let more = |a: &&Area| long && (a.name.starts_with(&begins) || a.name.ends_with(&ends));
        let areas = self.areas.get(list).map_or(&[][..], Vec::as_slice);
        let called_so = || areas.iter().filter(|a| a.name == area);
        let ids = |areas: Vec<&Area>| areas.iter().map(|a| a.id).collect::<Vec<_>>();
        let states = ids(called_so().filter(|a| a.id < 0).collect());
        if !states.is_empty() {
            return states;
        }
        let of_states = areas.iter().filter(|a| a.id < 0).filter(more);
        let either = ids(called_so().chain(of_states).collect());
        if !either.is_empty() {
            return either;
        }
        ids(areas.iter().filter(more).collect())
    }

    fn all_areas(&mut self, list: &'static str) -> Option<Vec<Area>> {
        let mut rows = self
            .list(list)?
            .prepare(
                "SELECT a.area, p.name FROM (SELECT DISTINCT area FROM areas) a \
                 JOIN places p ON p.id = abs(a.area)",
            )
            .ok()?;
        let areas = rows
            .query_map([], |r| {
                Ok(Area {
                    id: r.get(0)?,
                    name: r.get(1)?,
                })
            })
            .ok()?
            .collect::<Result<_, _>>()
            .ok();
        areas
    }

    /// Where the largest towns of a region are.
    fn largest_of(&mut self, region: &str, country: &str) -> Option<Vec<Spot>> {
        let mut rows = self
            .list(lists::TOWNS)?
            .prepare_cached(
                "SELECT lat, lon FROM towns WHERE country = ?1 AND region = ?2 \
                 ORDER BY people DESC LIMIT 40",
            )
            .ok()?;
        let towns = rows
            .query_map([country, region], |r| spot(r, 0))
            .ok()?
            .collect::<Result<_, _>>()
            .ok();
        towns
    }

    /// Whether the list of towns has regions by these letters in the country.
    fn is_region(&mut self, code: &str, country: &str) -> bool {
        is_letters(code)
            && self.list(lists::TOWNS).is_some_and(|conn| {
                conn.prepare_cached(
                    "SELECT EXISTS(SELECT 1 FROM towns WHERE country = ?1 AND region = ?2)",
                )
                .and_then(|mut there| there.query_row([country, code], |r| r.get(0)))
                .unwrap_or(false)
            })
    }

    /// Whether a country's list has a postcode in one of its `areas` about here: in the same tenth of a
    /// degree or one beside it.
    fn has_near(&mut self, areas: &[i64], at: Spot, list: &'static str) -> bool {
        let here = at.cell();
        let near = |conn: &Connection, area: i64| {
            conn.prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM areas WHERE area = ?1 AND (cell BETWEEN ?2 - 1 AND ?2 + 1 \
                    OR cell BETWEEN ?3 - 1 AND ?3 + 1 OR cell BETWEEN ?4 - 1 AND ?4 + 1))",
            )
            .and_then(|mut near| {
                near.query_row(params![area, here - ROW, here, here + ROW], |r| r.get(0))
            })
            .unwrap_or(false)
        };
        self.list(list)
            .is_some_and(|conn| areas.iter().any(|area| near(conn, *area)))
    }

    /// Which towns somebody at this position would say they are at: the largest they are in, and before it the
    /// village or the quarter whose middle they are at, if it has one of its own. In none, the nearest.
    pub fn towns_at(&mut self, lat: f64, lon: f64) -> TownsAt {
        if !self.has_towns() {
            return TownsAt::Unknown;
        }
        let at = self.towns(lat, lon).unwrap_or_default();
        self.in_words(&at).map_or(TownsAt::Nowhere, TownsAt::Near)
    }

    /// The ones of [`towns_at`](Self::towns_at), the largest last.
    fn towns(&mut self, lat: f64, lon: f64) -> Option<Vec<i64>> {
        let here = Position::new(lat, lon, Precision::Town)?;
        let here = Spot {
            lat: here.lat,
            lon: here.lon,
        };
        let near = self.towns_around(here).unwrap_or_default();
        let inside = || near.iter().filter(|town| town.far <= town.reach);
        let largest = inside().max_by(|a, b| a.reach.total_cmp(&b.reach));
        let closest = inside().min_by(|a, b| a.far.total_cmp(&b.far));
        let mut at: Vec<i64> = match (closest, largest) {
            (Some(closest), Some(largest)) => vec![closest.id, largest.id],
            _ => (near.iter())
                .min_by(|a, b| (a.far - a.reach).total_cmp(&(b.far - b.reach)))
                .map(|town| town.id)
                .into_iter()
                .collect(),
        };
        at.dedup();
        Some(at)
    }

    /// Whether the list of towns is here, with their names.
    pub fn has_towns(&mut self) -> bool {
        self.list(lists::TOWNS).is_some_and(has_names)
    }

    /// The middle of the largest town a position is in, or of the nearest: for somebody who wants no more of it
    /// kept than that.
    pub fn town_of(&mut self, lat: f64, lon: f64) -> Option<Position> {
        let at = self.towns(lat, lon)?;
        let largest = *at.last()?;
        self.list(lists::TOWNS)?
            .query_row("SELECT lat, lon FROM towns WHERE id = ?1", [largest], |r| {
                spot(r, 0)
            })
            .ok()?
            .known_by(Precision::Town)
    }

    /// Every town that [`FURTHEST_KM`] may be from.
    fn towns_around(&mut self, here: Spot) -> Option<Vec<Around>> {
        let (least, most) = (
            here.lat - FURTHEST_KM / KM_PER_DEGREE,
            here.lat + FURTHEST_KM / KM_PER_DEGREE,
        );
        let mut rows = self
            .list(lists::TOWNS)?
            .prepare_cached("SELECT lat, lon, people, id FROM towns WHERE lat BETWEEN ?1 AND ?2")
            .ok()?;
        let all = rows
            .query_map([least * PER_DEGREE, most * PER_DEGREE], |r| {
                Ok(Around {
                    far: here.km_from(spot(r, 0)?),
                    reach: reach(r.get(2)?),
                    id: r.get(3)?,
                })
            })
            .ok()?;
        let near = all.filter_map(Result::ok);
        Some(
            near.filter(|town| town.far - town.reach <= FURTHEST_KM)
                .collect(),
        )
    }

    /// Towns by what they are called, and a country once where it is the same one.
    fn in_words(&mut self, towns: &[i64]) -> Option<String> {
        let conn = self.list(lists::TOWNS)?;
        let mut words = String::new();
        let mut of = String::new();
        for id in towns {
            let (called, country, region): (String, String, String) = conn
                .query_row(
                    "SELECT called, country, region FROM towns WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .ok()?;
            // There are many Portlands, and its letters are how the United States say which.
            let state = match is_letters(&region) && country == "US" {
                true => [", ", &region].concat(),
                false => String::new(),
            };
            let of_it = [&state, ", ", country_name(&country).unwrap_or(&country)].concat();
            if !words.is_empty() {
                if of != of_it {
                    words.push_str(&of);
                }
                words.push_str(" and ");
            }
            words.push_str(&called);
            of = of_it;
        }
        (!words.is_empty()).then(|| words + &of)
    }

    fn largest_in(&mut self, country: &str) -> Option<Position> {
        self.list(lists::TOWNS)?
            .query_row(
                "SELECT lat, lon FROM towns WHERE country = ?1 ORDER BY people DESC LIMIT 1",
                [country],
                |r| spot(r, 0),
            )
            .ok()?
            .known_by(Precision::Town)
    }
}

/// The one of `towns` an address means, the largest first and all of them fitting what it says: the only
/// one, or, where size says anything, one far larger than the next.
fn clear(towns: &[Town], in_doubt: bool) -> Option<&Town> {
    let called_so = towns.iter().find(|town| town.own_name);
    let mut one = called_so.or(towns.first())?;
    if one.own_name && one.people > 0 {
        let known_by_it =
            |town: &&Town| !town.own_name && town.people / FAR_BETTER_KNOWN > one.people;
        one = towns.iter().find(known_by_it).unwrap_or(one);
    }
    let far = match in_doubt {
        true => FAR_LARGER_THAN_A_VILLAGE,
        false => FAR_LARGER,
    };
    let far_larger = |than: &Town| one.people > 0 && one.people / far >= than.people;
    let clear = (towns.iter())
        .filter(|other| other.at.is_apart(one.at))
        .all(|other| match one.own_name && !other.own_name {
            true => other.people / FAR_LARGER < one.people.max(1),
            false => far_larger(other),
        });
    (clear && !one.wide).then_some(one)
}

/// A place of two columns of a row, from the `at`th on.
fn spot(row: &rusqlite::Row, at: usize) -> rusqlite::Result<Spot> {
    Ok(Spot {
        lat: row.get::<_, f64>(at)? / PER_DEGREE,
        lon: row.get::<_, f64>(at + 1)? / PER_DEGREE,
    })
}

/// A place's name without a district's number ("Paris 01"), as [`key`] has it.
fn without_district(place: &str) -> String {
    let words = place.split(' ');
    let name = words.filter(|word| !word.is_empty() && !word.bytes().all(|b| b.is_ascii_digit()));
    name.collect::<Vec<_>>().join(" ")
}

/// The region of a country by a name as [`area_key`] has it, or by its letters.
fn region_of(country: &str, area: &str) -> Option<(&'static str, &'static str, &'static str)> {
    let short = letters(area);
    let mut regions = regions_of(country).iter();
    regions
        .find(|(l, name, _)| *l == short || *name == area)
        .copied()
}

/// What the list of towns calls a region, of the countries where PM knows them without a list.
fn state_of(country: &str, area: &str) -> Option<&'static str> {
    match country {
        "GB" => nation(area),
        "US" => state(area),
        _ => region_of(country, area).map(|(.., number)| number),
    }
}

/// "frankfurt a m" for "frankfurt am main", "st denis" for "saint denis".
fn is_short_for(name: &str, place: &str) -> bool {
    let saint = |short: &str, word: &str| {
        matches!(short, "st" | "ste" | "s")
            && ["saint", "sankt", "sint", "san"]
                .iter()
                .any(|s| word.starts_with(s))
    };
    let mut words = place.split(' ');
    let same = name.split(' ').all(|short| {
        let is_it = |word: &str| {
            short == word || (short.len() <= 3 && word.starts_with(short)) || saint(short, word)
        };
        words.next().is_some_and(is_it)
    });
    same && words.next().is_none() && name.split(' ').any(|word| word.len() > 3)
}

/// Whether `text` has a name in it, whole words. Both as [`key`] has them.
fn says(text: &str, name: &str) -> bool {
    !name.is_empty()
        && [" ", text, " "]
            .concat()
            .contains(&[" ", name, " "].concat())
}

/// Whether a list of towns says what they are called: an older PM's doesn't.
fn has_names(towns: &Connection) -> bool {
    towns.prepare_cached("SELECT called FROM towns").is_ok()
}

/// A country's English name by its two letters: what a photo's text has, whatever language PM speaks.
fn country_name(code: &str) -> Option<&'static str> {
    crate::people::address_format::by_code(code).map(|row| row.name)
}

/// Open a list to look in it, never to make or change one. `None` when it isn't here or isn't one this PM
/// made.
fn look(path: &Path, name: &str) -> Option<Connection> {
    let only_look = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, only_look).ok()?;
    conn.busy_timeout(Duration::ZERO).ok()?;
    let format: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .ok()?;
    lists::is_readable(name, format).then_some(conn)
}

#[cfg(test)]
#[path = "geo_tests.rs"]
mod tests;
