// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The flights, trains and stays that a mail itself says it books: many airlines, hotels and booking sites
//! put them in a mail's page a second time, for a machine to read, in the words of schema.org. Gmail and
//! Outlook make their trip cards out of the same. Pure: a page's markup in, bookings out.
//!
//! **Nothing is guessed.** No model reads a mail here, and no rule makes a booking out of its sentences. A
//! mail without such a part gives none. What is in one is a stranger's word all the same: it is cut to a
//! length, and the person sees each booking before it goes anywhere (`looking.rs`).
//!
//! It comes in two forms, and both are read into the same shape: as JSON in a `<script>` that no mail program
//! runs, or spread over the page's own elements (`itemscope`, `itemprop`).

use chrono::{Datelike, NaiveDate, NaiveDateTime};
use mail_parser::decoders::html::html_to_text;
use serde_json::{Map, Value};

use super::text::{clean_line, Tag, Tags, VOID};
use crate::calendar_bookings::{Kind, Moment};

/// The most bookings one mail can have.
const MOST: usize = 40;
/// The longest name of an airport, a station or a hotel.
const NAME_MOST: usize = 100;
/// The longest address.
const PLACE_MOST: usize = 200;
/// The longest flight number or booking reference.
const CODE_MOST: usize = 24;
/// The longest stay, in nights.
const STAY_MOST_NIGHTS: i64 = 370;
/// The most of an element's words that are looked at, in bytes.
const WORDS_MOST: usize = 2000;
/// How deep a page's elements, and what they say, may lie in each other.
const DEEPEST: usize = 256;

/// Where a flight or a train starts or ends.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Stop {
    pub name: String,
    /// An airport's three letters.
    pub code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reservation {
    pub kind: Kind,
    /// The mail says that it is off. It counts for the older mails on the same booking.
    pub cancelled: bool,
    /// "XY 304", or a train's number.
    pub number: Option<String>,
    /// The booking's reference.
    pub reference: Option<String>,
    /// By the clock of each place. A stay has days alone.
    pub from: Moment,
    pub to: Moment,
    pub start: Stop,
    pub end: Stop,
    /// A stay's hotel, its address in one line, its town and its country.
    pub hotel: String,
    pub address: Option<String>,
    pub town: Option<String>,
    pub country: Option<String>,
}

/// Every booking a page has, in its order. The same one for two travellers is there once.
pub fn read(markup: &str) -> Vec<Reservation> {
    let mut found: Vec<Reservation> = Vec::new();
    for said in said_in(markup) {
        walk(&said, 0, &mut found);
    }
    found
}

// ---- what the page says for machines ------------------------------------------------------------------

/// An element that is open.
struct Open {
    name: String,
    /// The names under which it belongs to the item around it.
    says: Vec<String>,
    item: Option<Map<String, Value>>,
    /// Its words, for one whose words are its value.
    words: Option<String>,
}

fn said_in(markup: &str) -> Vec<Value> {
    let mut found = Vec::new();
    let mut open: Vec<Open> = Vec::new();
    let mut tags = Tags::default();
    // After the last `>` there is no tag. To look for one from each `<` there would take for ever.
    let (mut rest, after) = markup.split_at(markup.rfind('>').map_or(0, |at| at + 1));
    while let Some(at) = rest.find('<') {
        write(&mut open, &rest[..at]);
        rest = &rest[at..];
        if rest.starts_with("<!--") {
            rest = rest.find("-->").map_or("", |end| &rest[end + 3..]);
            continue;
        }
        let Some(tag) = tags.read(rest) else {
            write(&mut open, "&lt;");
            rest = &rest[1..];
            continue;
        };
        rest = &rest[tag.length..];
        if tag.closes {
            // One that closes nothing says nothing, and what was left open inside ends with it.
            if let Some(from) = open.iter().rposition(|o| o.name == tag.name) {
                while open.len() > from {
                    close(&mut open, &mut found);
                }
            }
            continue;
        }
        if matches!(tag.name.as_str(), "script" | "style") {
            let end = end_of(rest, &tag.name);
            let is_json = tag.attribute("type").is_some_and(|t| {
                t.trim()
                    .to_ascii_lowercase()
                    .starts_with("application/ld+json")
            });
            if is_json {
                found.extend(json(&rest[..end]));
            }
            rest = &rest[end..];
            continue;
        }
        begin(&tag, &mut open, &mut found);
    }
    write(&mut open, rest);
    write(&mut open, after);
    while !open.is_empty() {
        close(&mut open, &mut found);
    }
    found
}

/// Where the text of a `<script>` or a `<style>` ends.
fn end_of(text: &str, name: &str) -> usize {
    let is_end = |at: &usize| {
        let after = text.as_bytes().get(at + 2..at + 2 + name.len());
        after.is_some_and(|n| n.eq_ignore_ascii_case(name.as_bytes()))
    };
    text.match_indices("</")
        .map(|(at, _)| at)
        .find(is_end)
        .unwrap_or(text.len())
}

fn json(text: &str) -> Option<Value> {
    let text = text.trim();
    let bare = text
        .strip_prefix("<![CDATA[")
        .and_then(|t| t.strip_suffix("]]>"))
        .unwrap_or(text);
    // Some senders break a line inside a text, which JSON doesn't allow.
    serde_json::from_str(bare)
        .or_else(|_| serde_json::from_str(&bare.replace(|c: char| c.is_control(), " ")))
        .ok()
}

fn begin(tag: &Tag, open: &mut Vec<Open>, found: &mut Vec<Value>) {
    if tag.name.is_empty() || open.len() >= DEEPEST {
        return;
    }
    let is_item = tag.attribute("itemscope").is_some();
    let says: Vec<String> = tag
        .attribute("itemprop")
        .map(|p| p.split_whitespace().map(str::to_string).collect())
        .unwrap_or_default();
    let item = is_item.then(|| {
        let mut item = Map::new();
        if let Some(kind) = tag.attribute("itemtype") {
            item.insert("@type".into(), Value::String(kind));
        }
        item
    });
    let given = match (says.is_empty() || is_item, tag.name.as_str()) {
        (true, _) => None,
        (_, name) => tag.attribute("content").or_else(|| match name {
            "a" | "link" | "area" => tag.attribute("href"),
            "time" => tag.attribute("datetime"),
            _ => None,
        }),
    };
    let words = (!says.is_empty() && !is_item && given.is_none()).then(String::new);
    let is_given = given.is_some();
    if let Some(given) = given {
        put(open, &says, Value::String(html_to_text(&given)));
    }
    open.push(Open {
        name: tag.name.clone(),
        says: if is_given { Vec::new() } else { says },
        item,
        words,
    });
    if VOID.contains(&tag.name.as_str()) {
        close(open, found);
    }
}

fn close(open: &mut Vec<Open>, found: &mut Vec<Value>) {
    let Some(done) = open.pop() else { return };
    if let Some(item) = done.item {
        if done.says.is_empty() || !open.iter().any(|o| o.item.is_some()) {
            found.push(Value::Object(item));
        } else {
            put(open, &done.says, Value::Object(item));
        }
    } else if let Some(words) = done.words {
        put(open, &done.says, Value::String(html_to_text(&words)));
    }
}

/// Words go to every open element whose words are its value.
fn write(open: &mut [Open], words: &str) {
    for said in open.iter_mut().filter_map(|o| o.words.as_mut()) {
        if said.len() + words.len() <= WORDS_MOST {
            said.push_str(words);
        }
    }
}

/// A value of the item that is open innermost. The first one said under a name stays, and more make a list.
fn put(open: &mut [Open], says: &[String], value: Value) {
    let Some(item) = open.iter_mut().rev().find_map(|o| o.item.as_mut()) else {
        return;
    };
    for name in says {
        match item.get_mut(name) {
            None => {
                item.insert(name.clone(), value.clone());
            }
            Some(Value::Array(all)) => all.push(value.clone()),
            Some(one) => *one = Value::Array(vec![one.take(), value.clone()]),
        }
    }
}

// ---- what it means --------------------------------------------------------------------------------------

fn walk(said: &Value, depth: usize, found: &mut Vec<Reservation>) {
    if depth > DEEPEST || found.len() >= MOST {
        return;
    }
    match said {
        Value::Array(all) => all.iter().for_each(|v| walk(v, depth + 1, found)),
        Value::Object(item) => {
            let kind = if is_a(said, "FlightReservation") {
                Kind::Flight
            } else if is_a(said, "TrainReservation") {
                Kind::Train
            } else if is_a(said, "LodgingReservation") {
                Kind::Stay
            } else {
                item.values().for_each(|v| walk(v, depth + 1, found));
                return;
            };
            for booked in each(&said["reservationFor"]) {
                let one = match kind {
                    Kind::Stay => stay(said, booked),
                    _ => way(kind, said, booked),
                };
                if let Some(one) = one.filter(|o| found.len() < MOST && !found.contains(o)) {
                    found.push(one);
                }
            }
        }
        _ => {}
    }
}

/// `"FlightReservation"`, `"http://schema.org/FlightReservation"`, or a list with one of them.
fn is_a(said: &Value, name: &str) -> bool {
    each(&said["@type"])
        .filter_map(Value::as_str)
        .flat_map(str::split_whitespace)
        .any(|t| t.rsplit(['/', '#', ':']).next() == Some(name))
}

/// A list's entries, or the one thing that is no list. Nothing for what isn't there.
fn each(said: &Value) -> impl Iterator<Item = &Value> {
    let (many, one) = match said {
        Value::Array(all) => (all.as_slice(), None),
        Value::Null => (&[][..], None),
        one => (&[][..], Some(one)),
    };
    many.iter().chain(one)
}

/// A text on one line, at most so long. A number counts as one.
fn line(said: &Value, most: usize) -> Option<String> {
    let text = match each(said).next()? {
        Value::String(s) => clean_line(s),
        Value::Number(n) => n.to_string(),
        _ => return None,
    };
    let cut: String = text.chars().take(most).collect();
    Some(cut.trim().to_string()).filter(|s| !s.is_empty())
}

/// What a thing is called, where it is a text itself or has a name.
fn name(said: &Value, most: usize) -> Option<String> {
    line(said, most).or_else(|| line(&each(said).next()?["name"], most))
}

/// A number or a reference, left out where it is no such thing.
fn code(said: &Value) -> Option<String> {
    let text = line(said, CODE_MOST + 1)?;
    let is_one = text.chars().count() <= CODE_MOST && text.chars().any(char::is_alphanumeric);
    is_one.then_some(text)
}

fn is_cancelled(said: &Value) -> bool {
    let status = [&said["reservationStatus"], &said["status"]];
    status
        .into_iter()
        .filter_map(|s| line(s, PLACE_MOST))
        .any(|s| s.to_ascii_lowercase().contains("cancel"))
}

fn reference(said: &Value) -> Option<String> {
    ["reservationNumber", "reservationId", "confirmationNumber"]
        .iter()
        .find_map(|n| code(&said[*n]))
}

/// The day and the time that stand there, which are those of the place. `2026-05-01T09:30:00+02:00` is half
/// past nine there. One that says it is in universal time names no clock of a place, so only its day is taken.
fn moment(said: &Value) -> Option<Moment> {
    let text = line(said, 40)?;
    let (day, rest) = text.split_at_checked(10)?;
    let day = NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()?;
    if !(1950..=2100).contains(&day.year()) {
        return None;
    }
    let clock = rest.trim_start_matches(['T', 't', ' ']);
    let is_universal = clock.ends_with(['Z', 'z']);
    let time = clock
        .get(..5)
        .filter(|_| !is_universal)
        .and_then(|c| NaiveDateTime::parse_from_str(&format!("{day} {c}"), "%Y-%m-%d %H:%M").ok());
    Some(Moment {
        day: day.to_string(),
        time: time.map(|t| t.format("%H:%M").to_string()),
    })
}

fn stop(said: &Value) -> Stop {
    let code = line(&each(said).next().unwrap_or(&Value::Null)["iataCode"], 4)
        .map(|c| c.to_ascii_uppercase())
        .filter(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()));
    Stop {
        name: name(said, NAME_MOST).unwrap_or_default(),
        code,
    }
}

/// "XY 304", from the flight's number and the airline's two letters, which some senders write in one.
fn flight_number(flight: &Value) -> Option<String> {
    let number = code(&flight["flightNumber"])?.to_ascii_uppercase();
    let bare: String = number
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let airline = ["airline", "provider", "carrier", "seller"]
        .iter()
        .find_map(|n| line(&each(&flight[*n]).next()?["iataCode"], 3))
        .map(|a| a.to_ascii_uppercase());
    let own = airline.as_deref().and_then(|a| bare.strip_prefix(a));
    let (letters, figures) = match (&airline, own) {
        (Some(a), Some(figures)) if !figures.is_empty() => (a.clone(), figures.to_string()),
        (Some(a), _) if bare.bytes().all(|b| b.is_ascii_digit()) => (a.clone(), bare),
        _ => {
            // Of an airline's two letters one can be a figure ("2B41").
            let (letters, figures) = bare.split_at_checked(2)?;
            let is_one = letters.bytes().any(|b| b.is_ascii_alphabetic())
                && !figures.is_empty()
                && figures.bytes().all(|b| b.is_ascii_digit());
            if !is_one {
                return Some(number);
            }
            (letters.to_string(), figures.to_string())
        }
    };
    let figures = match figures.trim_start_matches('0') {
        "" => &figures,
        short => short,
    };
    Some(format!("{letters} {figures}"))
}

fn way(kind: Kind, said: &Value, trip: &Value) -> Option<Reservation> {
    let (from, to, number) = match kind {
        Kind::Flight => ("departureAirport", "arrivalAirport", flight_number(trip)),
        _ => (
            "departureStation",
            "arrivalStation",
            code(&trip["trainNumber"]).or_else(|| code(&trip["trainName"])),
        ),
    };
    let (start, end) = (stop(&trip[from]), stop(&trip[to]));
    if start == Stop::default() && end == Stop::default() {
        return None;
    }
    let leaves = moment(&trip["departureTime"])?;
    let lands = moment(&trip["arrivalTime"]).filter(|to| {
        // Over the date line it can land the day before.
        let day = |m: &Moment| m.day.parse::<NaiveDate>().ok();
        let days = day(to).zip(day(&leaves)).map(|(b, a)| (b - a).num_days());
        days.is_some_and(|d| (-1..=3).contains(&d))
    });
    Some(Reservation {
        kind,
        cancelled: is_cancelled(said),
        number,
        reference: reference(said),
        to: lands.unwrap_or_else(|| leaves.clone()),
        from: leaves,
        start,
        end,
        hotel: String::new(),
        address: None,
        town: None,
        country: None,
    })
}

fn stay(said: &Value, hotel: &Value) -> Option<Reservation> {
    // Google writes the one, schema.org the other. Only the day is kept.
    let day = |names: [&str; 2]| {
        let day = names.iter().find_map(|n| moment(&said[*n]))?.day;
        Some(Moment { day, time: None })
    };
    let from = day(["checkinDate", "checkinTime"])?;
    let to = day(["checkoutDate", "checkoutTime"])?;
    let date = |m: &Moment| m.day.parse::<NaiveDate>().ok();
    let nights = (date(&to)? - date(&from)?).num_days();
    if !(1..=STAY_MOST_NIGHTS).contains(&nights) {
        return None;
    }
    let at = each(&hotel["address"]).next().unwrap_or(&Value::Null);
    let part = |n: &str| name(&at[n], NAME_MOST);
    let (town, country) = (part("addressLocality"), part("addressCountry"));
    let town_line = [part("postalCode"), town.clone()];
    let town_line = town_line
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ");
    let lines = [
        part("streetAddress"),
        Some(town_line).filter(|t| !t.is_empty()),
        part("addressRegion").filter(|r| Some(r) != town.as_ref()),
        country.clone(),
    ];
    let whole = lines.into_iter().flatten().collect::<Vec<_>>().join(", ");
    let address = line(at, PLACE_MOST).or_else(|| line(&Value::String(whole), PLACE_MOST));
    let hotel = name(hotel, NAME_MOST).unwrap_or_default();
    if hotel.is_empty() && address.is_none() {
        return None;
    }
    Some(Reservation {
        kind: Kind::Stay,
        cancelled: is_cancelled(said),
        number: None,
        reference: reference(said),
        from,
        to,
        start: Stop::default(),
        end: Stop::default(),
        hotel,
        address,
        town,
        country,
    })
}

#[cfg(test)]
#[path = "bookings_tests.rs"]
mod tests;
