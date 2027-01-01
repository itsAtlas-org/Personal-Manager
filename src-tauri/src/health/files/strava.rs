// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Strava's own export (Settings › My Account › Download or Delete Your Account), from its `activities.csv`
//! alone. The recordings beside it hold the routes, and PM opens none of them.
//!
//! The names over the columns are in the language of the account, and two of them come twice: first as the
//! page shows it (kilometres or miles), then in metres and seconds. Where a name isn't English, PM goes by the
//! place, which has been the same in every export described so far.

use super::csv::{cell, number, Names};
use super::{when, Pile, Zone};
use crate::health::{activity, Record, What, Workout};

/// Where the first columns stand.
const ID: usize = 0;
const DATE: usize = 1;
const NAME: usize = 2;
const TYPE: usize = 3;
const SHOWN_DISTANCE: usize = 6;
const LENGTH: usize = 15;
const MOVING: usize = 16;
const DISTANCE: usize = 17;
const CLIMBED: usize = 20;

pub fn is_one(name: &str, head: &[Vec<String>]) -> bool {
    let Some(top) = head.first() else {
        return false;
    };
    name == "activities.csv"
        && top.len() > DATE
        && (Names::of(top).has("activity id")
            || head
                .get(1)
                .is_some_and(|l| l[ID].trim().parse::<u64>().is_ok()))
}

pub fn read(lines: &[Vec<String>], zone: Zone, pile: &mut Pile) {
    let Some((top, lines)) = lines.split_first() else {
        return;
    };
    let names = Names::of(top);
    let english = names.has("activity id");
    let place = |named: &str, place: usize| match english {
        true => names.last(named),
        false => (top.len() > CLIMBED).then_some(place),
    };
    let length = place("elapsed time", LENGTH).or(Some(5));
    let moving = place("moving time", MOVING);
    // With one "Distance" only, its unit is anybody's guess.
    let distance = place("distance", DISTANCE).filter(|d| *d != SHOWN_DISTANCE);
    let climbed = place("elevation gain", CLIMBED);
    for line in lines {
        let one = || -> Option<Record> {
            let id = cell(line, Some(ID))?;
            let start = when::utc(cell(line, Some(DATE))?)?;
            let took = number(line, length)
                .or(number(line, Some(5)))
                .filter(|s| *s >= 1.0)?;
            Some(Record {
                id: id.to_string(),
                start,
                end: start + took as i64,
                offset: zone(start),
                app: None,
                changed: None,
                what: What::Workout(Workout {
                    activity: activity(english_type(cell(line, Some(TYPE)).unwrap_or(""))),
                    title: cell(line, Some(NAME)).map(str::to_string),
                    moving: number(line, moving).filter(|m| *m > 0.0 && *m <= took),
                    distance: number(line, distance).filter(|d| *d > 0.0),
                    energy: number(line, names.last("calories")).filter(|e| *e > 0.0),
                    climbed: number(line, climbed).filter(|c| *c > 0.0),
                    average_heart_rate: number(line, names.last("average heart rate"))
                        .filter(|b| *b > 0.0),
                    highest_heart_rate: number(line, names.last("max heart rate"))
                        .filter(|b| *b > 0.0),
                    steps: number(line, names.last("total steps")).filter(|s| *s > 0.0),
                    strain: None,
                }),
            })
        }();
        pile.add(one);
    }
}

/// The commonest kinds as Strava says them in German. Others keep the name they have.
fn english_type(said: &str) -> &str {
    match said {
        "Lauf" | "Laufen" => "run",
        "Traillauf" => "trail run",
        "Radfahrt" | "Fahrt" | "Radfahren" => "ride",
        "Virtuelle Radfahrt" => "virtual ride",
        "Spaziergang" | "Gehen" => "walk",
        "Wanderung" | "Wandern" => "hike",
        "Schwimmen" => "swim",
        "Krafttraining" | "Gewichtstraining" => "weight training",
        "Training" => "workout",
        same => same,
    }
}
