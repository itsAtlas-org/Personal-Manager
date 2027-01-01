// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The flights, trains and stays in the person's calendars, for them to pick from: a line for each, past ones
//! too, since PM keeps every event ([`crate::calendar_history`]).
//!
//! **The person decides, so this looks wide.** Nothing here is acted on: PM lists what it found, and only what
//! is ticked goes anywhere. That is the opposite of [`crate::calendar_flights`], which warns by itself and so
//! believes only what it can be sure of. What Gmail put in the calendar comes with a mark, since it was read
//! out of a real booking.
//!
//! What makes one, going by the title's words in English, German, French, Spanish, Italian, Portuguese and
//! Dutch:
//! - **a flight**: the word for one, and not "flight lesson" or "flight of stairs"; or Gmail made it, with two
//!   zones that keep different clocks.
//! - **a train**: the word for one and the word for "to" or "from" after it ("Train for the marathon" isn't).
//! - **a stay**: the word for a hotel, or "stay at", and at least one night.
//!
//! What was cancelled or declined isn't there, nor is what repeats: nobody flies every Tuesday, and a series
//! would fill the list.
//!
//! Only reads the mirror. What a picked line tells a mod is `mods::api::booking_calls`' to say.

use chrono::{DateTime, Days, NaiveDate, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;
use serde::Serialize;

use crate::calendar::{own_declined, text_at};
use crate::calendar_flights::{clocks_differ, denied_phrase, MAX_LEG_HOURS};
use crate::calendar_recur::wire::parse_date;
use crate::error::Result;

const FLIGHT: &[&str] = &[
    "flight",
    "flights",
    "flug",
    "flüge",
    "hinflug",
    "rückflug",
    "vuelo",
    "volo",
    "voo",
    "vlucht",
];
/// Words that mean something else too, so they need a "to" or a "from" after them.
const FLIGHT_WITH_WAY: &[&str] = &["vol"];
const TRAIN_WITH_WAY: &[&str] = &[
    "train", "trains", "zug", "bahn", "tren", "treno", "trem", "comboio", "trein", "eurostar",
];
const WAY: &[&str] = &[
    "to", "from", "nach", "von", "pour", "vers", "à", "de", "a", "para", "per", "da", "naar", "van",
];
const HOTEL: &[&str] = &[
    "hotel",
    "hôtel",
    "hostel",
    "airbnb",
    "motel",
    "guesthouse",
    "albergo",
    "pension",
    "b&b",
];
/// The longest a flight or a train can be, in whole days. Longer is a trip, or a "flight week".
const WAY_MOST_DAYS: i64 = 2;
/// The longest stay in one place.
const STAY_MOST_DAYS: i64 = 370;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Flight,
    Train,
    Stay,
}

/// A day, and the time there where the event has one.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Moment {
    /// `YYYY-MM-DD`.
    pub day: String,
    /// `HH:MM`, or `None` for an event of whole days.
    pub time: Option<String>,
}

/// One flight, train or stay, as the calendar has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Booking {
    /// The mirror's row, which is how the page names the ones the person ticked.
    pub id: String,
    pub kind: Kind,
    pub title: String,
    /// The event's own place. For a flight that Gmail made that is where it leaves from.
    pub place: Option<String>,
    /// When it begins and ends, each by the clock of the place it is at, where the event says so.
    pub from: Moment,
    pub to: Moment,
    /// Gmail made the event out of a booking.
    pub gmail: bool,
    /// The calendar it is in.
    pub calendar: String,
    /// The provider's id for the event.
    #[serde(skip)]
    pub uid: Option<String>,
}

/// The words of a title, lowercased. "B&B" stays one.
fn words(title: &str) -> Vec<String> {
    title
        .split(|c: char| !(c.is_alphanumeric() || c == '&'))
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn has(words: &[String], of: &[&str]) -> bool {
    words.iter().any(|w| of.contains(&w.as_str()))
}

fn has_way(words: &[String], of: &[&str]) -> bool {
    words
        .windows(2)
        .any(|w| of.contains(&w[0].as_str()) && WAY.contains(&w[1].as_str()))
}

/// What the title alone says it is.
fn kind_said(title: &str) -> Option<Kind> {
    let said = words(title);
    if (has(&said, FLIGHT) || has_way(&said, FLIGHT_WITH_WAY)) && !denied_phrase(title) {
        return Some(Kind::Flight);
    }
    if has_way(&said, TRAIN_WITH_WAY) {
        return Some(Kind::Train);
    }
    let stay = said.windows(2).any(|w| w[0] == "stay" && w[1] == "at");
    (stay || has(&said, HOTEL)).then_some(Kind::Stay)
}

fn instant(s: &str) -> Option<DateTime<Utc>> {
    let at = DateTime::parse_from_rfc3339(s.trim()).ok()?;
    Some(at.with_timezone(&Utc))
}

fn moment(at: DateTime<Utc>, zone: Tz) -> Moment {
    let there = at.with_timezone(&zone);
    Moment {
        day: there.format("%Y-%m-%d").to_string(),
        time: Some(there.format("%H:%M").to_string()),
    }
}

/// An event's days, as the rules need them.
struct Span {
    from: Moment,
    to: Moment,
    nights: i64,
    /// Short enough for a flight or a train.
    is_way: bool,
    /// Its two zones keep different clocks.
    crosses: bool,
}

fn span(
    start: &str,
    end: Option<&str>,
    all_day: bool,
    zones: (Option<Tz>, Option<Tz>),
    own: Tz,
) -> Option<Span> {
    let nights = |a: &Moment, b: &Moment| -> Option<i64> {
        Some((parse_date(&b.day)? - parse_date(&a.day)?).num_days())
    };
    if all_day {
        let first = parse_date(start)?;
        // A whole-day event ends on the day after its last.
        let last = end
            .and_then(parse_date)
            .and_then(|e| e.checked_sub_days(Days::new(1)))
            .filter(|e| *e >= first)
            .unwrap_or(first);
        let day = |d: NaiveDate| Moment {
            day: d.to_string(),
            time: None,
        };
        let nights = (last - first).num_days();
        return Some(Span {
            from: day(first),
            to: day(last),
            nights,
            is_way: nights < WAY_MOST_DAYS,
            crosses: false,
        });
    }
    let starts = instant(start)?;
    let ends = end.and_then(instant).filter(|e| *e >= starts);
    let from = moment(starts, zones.0.unwrap_or(own));
    let to = ends.map_or_else(
        || from.clone(),
        |e| moment(e, zones.1.or(zones.0).unwrap_or(own)),
    );
    let hours = ends.map_or(0, |e| (e - starts).num_hours());
    Some(Span {
        nights: nights(&from, &to)?,
        from,
        to,
        is_way: hours <= MAX_LEG_HOURS,
        crosses: match (zones, ends) {
            ((Some(a), Some(b)), Some(e)) => clocks_differ(a, b, &[starts, e]),
            _ => false,
        },
    })
}

/// Every flight, train and stay in the calendars that PM shows, the latest first. The same one in two
/// calendars is there once, and it is Gmail's if one of the two is.
pub fn bookings(conn: &Connection, own: Tz) -> Result<Vec<Booking>> {
    let mut stmt = conn.prepare(
        "SELECT e.id, e.summary, e.event_type, e.start, e.end, e.all_day, e.start_zone, e.end_zone, \
                e.uid, c.name, c.remote_id, e.location, e.attendees \
         FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id \
         WHERE c.selected = 1 AND e.recurring = 0 AND COALESCE(e.status, '') <> 'cancelled'",
    )?;
    let mut rows = stmt.query([])?;
    let mut found: Vec<Booking> = Vec::new();
    while let Some(r) = rows.next()? {
        let title: String = r.get(1)?;
        let gmail = r.get::<_, Option<String>>(2)?.as_deref() == Some("fromGmail");
        let said = kind_said(&title);
        if said.is_none() && !gmail {
            continue;
        }
        let start: String = r.get(3)?;
        let end: Option<String> = r.get(4)?;
        let zone = |i: usize| -> Result<Option<Tz>> {
            let name: Option<String> = r.get(i)?;
            Ok(name.and_then(|n| n.trim().parse().ok()))
        };
        let zones = (zone(6)?, zone(7)?);
        let Some(span) = span(&start, end.as_deref(), r.get::<_, i64>(5)? != 0, zones, own) else {
            continue;
        };
        let kind = match said {
            Some(Kind::Stay) if (1..=STAY_MOST_DAYS).contains(&span.nights) => Kind::Stay,
            Some(Kind::Stay) => continue,
            Some(way) if span.is_way => way,
            None if span.is_way && span.crosses => Kind::Flight,
            _ => continue,
        };
        let remote: Option<String> = r.get(10)?;
        if own_declined(text_at(r, 12)?.as_deref(), remote.as_deref()) == Some(true) {
            continue;
        }
        found.push(Booking {
            id: r.get(0)?,
            kind,
            title,
            place: text_at(r, 11)?.filter(|p| !p.trim().is_empty()),
            from: span.from,
            to: span.to,
            gmail,
            calendar: r.get(9)?,
            uid: r.get::<_, Option<String>>(8)?.filter(|u| !u.is_empty()),
        });
    }
    found.sort_by(|a, b| {
        (&b.from, &a.to, &a.title, !a.gmail, &a.id)
            .cmp(&(&a.from, &b.to, &b.title, !b.gmail, &b.id))
    });
    found.dedup_by(|later, kept| {
        later.kind == kept.kind
            && later.title == kept.title
            && later.from == kept.from
            && later.to == kept.to
    });
    Ok(found)
}

#[cfg(test)]
#[path = "calendar_bookings_tests.rs"]
mod tests;
