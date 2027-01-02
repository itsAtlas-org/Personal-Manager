// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The health figures that fit one question typed in Focus. Only [`super::for_chat`] asks here, once it knows
//! that the person lets the assistant see them, and no chat and no other app ever does (INVARIANTS.md I-51).
//!
//! The sums are made here and not left to a model, which counts badly: the average of the days asked about, the
//! same of as many days before them, each day or each month, and the workouts.

use std::collections::BTreeMap;

use chrono::{Datelike, Days as Ahead, FixedOffset, NaiveDate, TimeZone, Utc};
use rusqlite::Connection;

use super::bundle::Item;
use super::gather;
use super::question::Span;
use super::trip_days::Trip;
use crate::error::Result;
use crate::health::store::{self, Day};
use crate::health::together::Session;
use crate::health::{Days, Figure, Kind, Sleep, What, Workout};

/// How many days a question is about that names none: "how do I sleep?".
const USUAL_DAYS: u64 = 14;
/// Past this many days a line is a month, not a day.
const DAY_BY_DAY_MOST: i64 = 31;
const WORKOUTS_MOST: usize = 20;

/// PM's own words above the figures.
const NOTE: &str = "From the user's own watch, apps and files. PM has made the averages: take them as they are. \
Say what the figures are and how they changed. Give no diagnosis and no medical advice, and call no figure \
healthy or unhealthy. If the user is worried, say that a doctor can help";

pub struct Figures {
    pub items: Vec<Item>,
    pub others: usize,
    pub note: &'static str,
}

/// What PM has of the trips that are meant, the first one day by day and the others in a line each; without any, what
/// it has for `asked`, or for the last two weeks.
pub fn look(
    conn: &Connection,
    asked: Option<Span>,
    trips: &[Trip],
    today: NaiveDate,
) -> Result<Figures> {
    let mut trips = trips.iter();
    let mut none = None;
    // Of a trip before there was a watch there is nothing to say, while an older or later one may have figures.
    for trip in trips.by_ref() {
        let mut found = of_days(conn, Some(trip.days), Some(trip), today)?;
        if found.items.is_empty() {
            none = Some(found);
            continue;
        }
        for other in trips {
            let read = Read::new(conn, other.days, today)?.slept_away(other);
            if !read.is_nothing() {
                let (name, days) = (gather::title(&other.name), said(other.days));
                let line = format!("Another trip, {name}, {days}, average: {}", read.average());
                found.items.push(Item::new(0, line));
            }
        }
        return Ok(found);
    }
    match none {
        Some(none) => Ok(none),
        None => of_days(conn, asked, None, today),
    }
}

fn of_days(
    conn: &Connection,
    asked: Option<Span>,
    trip: Option<&Trip>,
    today: NaiveDate,
) -> Result<Figures> {
    let back = |day: NaiveDate, by: u64| day.checked_sub_days(Ahead::new(by)).unwrap_or(day);
    let span = match asked {
        // Nothing was measured yet of what is to come.
        Some(span) if span.from <= today => Span {
            from: span.from,
            to: span.to.min(today),
        },
        _ => Span {
            from: back(today, USUAL_DAYS - 1),
            to: today,
        },
    };
    let long = u64::try_from(span.days()).unwrap_or(1);
    let before = Span {
        from: back(span.from, long),
        to: back(span.from, 1),
    };
    let mut now = Read::new(conn, span, today)?;
    if let Some(trip) = trip {
        now = now.slept_away(trip);
    }
    if now.is_nothing() {
        return Ok(Figures {
            items: Vec::new(),
            others: 0,
            note: "PM has no health figures of these days",
        });
    }

    let mut items = vec![Item::new(
        0,
        match trip {
            Some(t) => format!(
                "The trip {}, {}, average: {}",
                gather::title(&t.name),
                said(span),
                now.average()
            ),
            None => format!("{}, average: {}", said(span), now.average()),
        },
    )];
    let then = Read::new(conn, before, today)?;
    if !then.is_nothing() {
        items.push(Item::new(
            0,
            format!("Before that, {}, average: {}", said(before), then.average()),
        ));
    }
    if span.days() > DAY_BY_DAY_MOST {
        for month in now.months() {
            items.push(Item::new(1, month));
        }
    } else if span.days() > 1 {
        for day in span.from.iter_days().take_while(|day| *day <= span.to) {
            if let Some(line) = now.day(day) {
                items.push(Item::new(1, line));
            }
        }
    }
    let workouts: Vec<String> = now.sessions.iter().filter_map(one_workout).collect();
    let others = workouts.len().saturating_sub(WORKOUTS_MOST);
    items.extend(
        workouts
            .into_iter()
            .take(WORKOUTS_MOST)
            .map(|line| Item::new(2, line)),
    );
    Ok(Figures {
        items,
        others,
        note: NOTE,
    })
}

pub(super) fn said(span: Span) -> String {
    match span.days() {
        1 => span.from.format("%Y-%m-%d %a").to_string(),
        _ => format!("{} to {}", span.from, span.to),
    }
}

struct Read {
    days: BTreeMap<NaiveDate, Day>,
    sessions: Vec<Session>,
    today: NaiveDate,
}

impl Read {
    fn new(conn: &Connection, span: Span, today: NaiveDate) -> Result<Self> {
        let days = Days {
            from: span.from,
            to: span.to.succ_opt().unwrap_or(span.to),
        };
        Ok(Self {
            days: store::days(conn, days)?
                .into_iter()
                .map(|d| (d.day, d))
                .collect(),
            sessions: store::sessions(conn, days, None)?,
            today,
        })
    }

    /// Without the night before a trip began, which was still at home.
    fn slept_away(mut self, trip: &Trip) -> Self {
        let at_home = |s: &Session| s.what.kind() == Kind::Sleep && Some(s.day) == trip.began;
        self.sessions.retain(|s| !at_home(s));
        self
    }

    fn is_nothing(&self) -> bool {
        self.days.is_empty() && self.sessions.is_empty()
    }

    fn average(&self) -> String {
        self.average_of(|_| true)
    }

    fn average_of(&self, among: impl Fn(NaiveDate) -> bool) -> String {
        let mut parts = Vec::new();
        for figure in Figure::ALL {
            let values: Vec<f64> = self
                .days
                .values()
                // A day that isn't over has too few steps.
                .filter(|d| among(d.day) && !(figure.grows() && d.day == self.today))
                .filter_map(|d| d.figures.get(&figure).copied())
                .collect();
            if let Some(mean) = mean(&values) {
                let n = values.len();
                let days = if n == 1 { "day" } else { "days" };
                parts.push(format!("{} ({n} {days})", in_words(figure, mean)));
            }
        }
        let nights: Vec<&Sleep> = self
            .nights()
            .filter(|(d, _)| among(*d))
            .map(|(_, s)| s)
            .collect();
        let asleep: Vec<f64> = nights.iter().filter_map(|s| s.asleep).collect();
        if let Some(mean) = mean(&asleep) {
            let n = asleep.len();
            let say = if n == 1 { "night" } else { "nights" };
            parts.push(format!("asleep {} a night ({n} {say})", time(mean)));
        }
        let done: Vec<&Workout> = self
            .sessions
            .iter()
            .filter(|s| among(s.day))
            .filter_map(|s| match &s.what {
                What::Workout(workout) => Some(workout),
                What::Sleep(_) => None,
            })
            .collect();
        if !done.is_empty() {
            let long: f64 = self
                .sessions
                .iter()
                .filter(|s| among(s.day) && s.what.kind() == Kind::Workout)
                .map(minutes)
                .sum();
            let far: f64 = done.iter().filter_map(|w| w.distance).sum();
            let n = done.len();
            let say = if n == 1 { "workout" } else { "workouts" };
            let mut all = format!("{n} {say} in all, {}", time(long));
            if far > 0.0 {
                all.push_str(&format!(", {}", kilometres(far)));
            }
            parts.push(all);
        }
        match parts.is_empty() {
            true => "nothing but today's figures so far".into(),
            false => parts.join("; "),
        }
    }

    /// The nights, without naps.
    fn nights(&self) -> impl Iterator<Item = (NaiveDate, &Sleep)> {
        self.sessions.iter().filter_map(|s| match &s.what {
            What::Sleep(sleep) if !sleep.nap => Some((s.day, sleep)),
            _ => None,
        })
    }

    fn day(&self, day: NaiveDate) -> Option<String> {
        let mut parts: Vec<String> = self
            .days
            .get(&day)
            .map(|d| d.figures.iter().map(|(f, v)| in_words(*f, *v)).collect())
            .unwrap_or_default();
        for (_, sleep) in self.nights().filter(|(d, _)| *d == day) {
            parts.extend(one_night(sleep));
        }
        for session in self.sessions.iter().filter(|s| s.day == day) {
            if let What::Sleep(Sleep {
                nap: true,
                asleep: Some(long),
                ..
            }) = session.what
            {
                parts.push(format!("nap {}", time(long)));
            }
        }
        let so_far = if day == self.today { ", so far" } else { "" };
        (!parts.is_empty()).then(|| {
            format!(
                "{}{so_far}: {}",
                day.format("%Y-%m-%d %a"),
                parts.join("; ")
            )
        })
    }

    fn months(&self) -> Vec<String> {
        let mut all: Vec<(i32, u32)> = self
            .days
            .keys()
            .copied()
            .chain(self.sessions.iter().map(|s| s.day))
            .map(|d| (d.year(), d.month()))
            .collect();
        all.sort_unstable();
        all.dedup();
        all.into_iter()
            .map(|(year, month)| {
                let of = self.average_of(|d| (d.year(), d.month()) == (year, month));
                format!("{year}-{month:02}, average: {of}")
            })
            .collect()
    }
}

fn mean(values: &[f64]) -> Option<f64> {
    (!values.is_empty()).then(|| values.iter().sum::<f64>() / values.len() as f64)
}

fn in_words(figure: Figure, value: f64) -> String {
    match figure {
        Figure::Steps => format!("{value:.0} steps"),
        Figure::Distance => format!("{} on the move", kilometres(value)),
        Figure::ActiveMinutes => format!("active {}", time(value)),
        Figure::Energy => format!("{value:.0} kcal used"),
        Figure::RestingHeartRate => format!("resting heart rate {value:.0} bpm"),
        Figure::HeartRateVariability => format!("heart rate variability {value:.0} ms"),
        Figure::Weight => format!("weight {value:.1} kg"),
        Figure::Recovery => format!("Whoop recovery {value:.0}%"),
        Figure::Strain => format!("Whoop strain {value:.1} of 21"),
        Figure::BreathingRate => format!("{value:.1} breaths a minute asleep"),
        Figure::BloodOxygen => format!("blood oxygen {value:.0}% asleep"),
        Figure::SkinTemperature => format!("skin temperature {value:.1} °C asleep"),
        Figure::BodyFat => format!("body fat {value:.1}%"),
        Figure::Vo2Max => format!("VO2 max {value:.1}"),
    }
}

fn kilometres(metres: f64) -> String {
    format!("{:.1} km", metres / 1_000.0)
}

/// Minutes as "7 h 5 min".
fn time(minutes: f64) -> String {
    let all = minutes.round().max(0.0) as i64;
    match (all / 60, all % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

fn one_night(sleep: &Sleep) -> Option<String> {
    let mut text = format!("asleep {}", time(sleep.asleep?));
    let parts: Vec<String> = [
        ("deep", sleep.deep),
        ("light", sleep.light),
        ("REM", sleep.rem),
        ("awake", sleep.awake),
    ]
    .into_iter()
    .filter_map(|(name, long)| Some(format!("{name} {}", time(long?))))
    .collect();
    if !parts.is_empty() {
        text.push_str(&format!(" ({})", parts.join(", ")));
    }
    Some(text)
}

/// How long a workout took, without its pauses where its source says so.
fn minutes(session: &Session) -> f64 {
    let moving = match &session.what {
        What::Workout(workout) => workout.moving,
        What::Sleep(_) => None,
    };
    moving.unwrap_or((session.end - session.start) as f64) / 60.0
}

/// "2026-12-28 Mon 17:00: running, After work, 31 min, 5.2 km, ...". What the person called it is theirs, so it is
/// cut and folded to one line like any title.
fn one_workout(session: &Session) -> Option<String> {
    let What::Workout(workout) = &session.what else {
        return None;
    };
    let at = FixedOffset::east_opt(session.offset.checked_mul(60)?)?
        .from_utc_datetime(&Utc.timestamp_opt(session.start, 0).single()?.naive_utc());
    let mut parts = vec![gather::title(&workout.activity.replace('_', " "))];
    parts.extend(workout.title.as_deref().map(gather::title));
    parts.push(time(minutes(session)));
    parts.extend(workout.distance.map(kilometres));
    parts.extend(workout.climbed.map(|m| format!("{m:.0} m up")));
    parts.extend(
        workout
            .average_heart_rate
            .map(|r| format!("{r:.0} bpm on average")),
    );
    parts.extend(workout.energy.map(|e| format!("{e:.0} kcal")));
    Some(format!(
        "{}: {}",
        at.format("%Y-%m-%d %a %H:%M"),
        parts.join(", ")
    ))
}

#[cfg(test)]
#[path = "health_found_tests.rs"]
mod tests;
