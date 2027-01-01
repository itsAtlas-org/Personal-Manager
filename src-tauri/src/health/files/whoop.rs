// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whoop's own export (in its app: More › Data Export), three of its tables. The fourth, the journal, holds
//! what somebody drank or took, and PM doesn't open it.
//!
//! Times are the person's own clock, with its distance from UTC in a column beside them. Whoop says "cal" and
//! means kilocalories.

use chrono::TimeDelta;

use super::csv::{cell, number, plain, Names};
use super::{when, Pile};
use crate::health::{activity, Figure, Record, Sleep, What, Workout};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Table {
    Cycles,
    Sleeps,
    Workouts,
}

pub fn which(head: &[Vec<String>]) -> Option<Table> {
    let names = Names::of(head.first()?);
    if !names.has("cycle start time") {
        return None;
    }
    if names.has("workout start time") {
        Some(Table::Workouts)
    } else if names.has("recovery score %") {
        Some(Table::Cycles)
    } else {
        names.has("sleep onset").then_some(Table::Sleeps)
    }
}

pub fn read(table: Table, lines: &[Vec<String>], pile: &mut Pile) {
    let Some((top, lines)) = lines.split_first() else {
        return;
    };
    let names = Names::of(top);
    for line in lines {
        let row = Row {
            names: &names,
            line,
        };
        match table {
            Table::Cycles => cycle(&row, pile),
            Table::Sleeps => pile.add(row.sleep()),
            Table::Workouts => pile.add(row.workout()),
        }
    }
}

struct Row<'a> {
    names: &'a Names,
    line: &'a [String],
}

impl Row<'_> {
    fn text(&self, name: &str) -> Option<&str> {
        cell(self.line, self.names.first(name))
    }

    fn num(&self, name: &str) -> Option<f64> {
        number(self.line, self.names.first(name))
    }

    fn offset(&self) -> Option<i32> {
        when::offset(self.text("cycle timezone")?)
    }

    /// Unix seconds of a time on the person's clock.
    fn at(&self, name: &str) -> Option<i64> {
        let local = when::naive(self.text(name)?)?;
        Some(local.and_utc().timestamp() - i64::from(self.offset()?) * 60)
    }

    fn sleep(&self) -> Option<Record> {
        let start = self.at("sleep onset")?;
        Some(Record {
            id: format!("sleep:{start}"),
            start,
            end: self.at("wake onset")?,
            offset: self.offset()?,
            app: None,
            changed: None,
            what: What::Sleep(Sleep {
                asleep: self.num("asleep duration (min)"),
                awake: self.num("awake duration (min)"),
                light: self.num("light sleep duration (min)"),
                deep: self.num("deep (sws) duration (min)"),
                rem: self.num("rem duration (min)"),
                nap: self
                    .text("nap")
                    .is_some_and(|n| matches!(plain(n).as_str(), "true" | "yes" | "1")),
            }),
        })
    }

    fn workout(&self) -> Option<Record> {
        let start = self.at("workout start time")?;
        Some(Record {
            id: format!("workout:{start}"),
            start,
            end: self.at("workout end time")?,
            offset: self.offset()?,
            app: None,
            changed: None,
            what: What::Workout(Workout {
                activity: activity(self.text("activity name").unwrap_or("")),
                distance: self.num("distance (meters)").filter(|d| *d > 0.0),
                energy: self.num("energy burned (cal)").filter(|e| *e > 0.0),
                climbed: self.num("altitude gain (meters)").filter(|c| *c > 0.0),
                average_heart_rate: self.num("average hr (bpm)").filter(|b| *b > 0.0),
                highest_heart_rate: self.num("max hr (bpm)").filter(|b| *b > 0.0),
                strain: self.num("activity strain"),
                ..Workout::default()
            }),
        })
    }
}

/// One of Whoop's days, which runs from one night's sleep to the next: it counts for the morning it began.
fn cycle(row: &Row, pile: &mut Pile) {
    let woke = row.text("wake onset").and_then(when::naive);
    // A cycle with no sleep in it yet: one that begins in the evening is the next day's.
    let began = row
        .text("cycle start time")
        .and_then(when::naive)
        .map(|at| at + TimeDelta::hours(8));
    let Some(day) = woke.or(began).map(|at| at.date()) else {
        pile.unread += 1;
        return;
    };
    for (name, figure) in [
        ("recovery score %", Figure::Recovery),
        ("resting heart rate (bpm)", Figure::RestingHeartRate),
        ("heart rate variability (ms)", Figure::HeartRateVariability),
        ("respiratory rate (rpm)", Figure::BreathingRate),
        ("blood oxygen %", Figure::BloodOxygen),
        ("skin temp (celsius)", Figure::SkinTemperature),
        ("day strain", Figure::Strain),
        ("energy burned (cal)", Figure::Energy),
    ] {
        if let Some(value) = row.num(name) {
            pile.figure(figure, day, value);
        }
    }
    // The same sleep stands in the table of sleeps, where a nap is marked.
    if let Some(sleep) = row.sleep() {
        pile.records.entry(sleep.id.clone()).or_insert(sleep);
    }
}
