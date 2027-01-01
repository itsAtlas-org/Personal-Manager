// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Google Takeout (takeout.google.com) gives of Google Fit, Google Health and, for the years before it,
//! Fitbit. Every table and list is known by what stands in it or by Fitbit's own file name, never by its
//! folder: Takeout names those in the account's language.
//!
//! Steps come by the minute, from a watch and a phone at once. Each device's minutes are added up over a day
//! of the person's, and the day gets the largest of them, never the sum of two.

use chrono::{DateTime, FixedOffset, NaiveDate, TimeZone};
use serde_json::Value;

use super::csv::{cell, number, Names};
use super::{when, Pile, Zone};
use crate::health::{activity, Figure, Record, Sleep, What, Workout};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Table {
    /// Google Fit's one line for each day.
    FitDays,
    /// Steps by the minute, by device.
    Steps,
    /// One figure for each day, and the column it is in.
    Daily(Figure, &'static str),
    Weight,
    Sleeps,
    Stages,
    Exercises,
}

/// The tables of one figure for each day: how their names begin, and the column. The same column stands in
/// others that go by the minute.
const DAILY: [(&str, Figure, &str); 5] = [
    (
        "daily_resting_heart_rate",
        Figure::RestingHeartRate,
        "beats per minute",
    ),
    (
        "daily_",
        Figure::HeartRateVariability,
        "average heart rate variability milliseconds",
    ),
    (
        "daily_respiratory_rate",
        Figure::BreathingRate,
        "breaths per minute",
    ),
    (
        "daily_oxygen_saturation",
        Figure::BloodOxygen,
        "average percentage",
    ),
    (
        "daily_sleep_temperature",
        Figure::SkinTemperature,
        "nightly temperature celsius",
    ),
];

pub fn table(name: &str, head: &[Vec<String>]) -> Option<Table> {
    let names = Names::of(head.first()?);
    if names.has("sleep_start") && names.has("sleep_end") {
        return Some(Table::Sleeps);
    }
    if names.has("sleep_id") && names.has("sleep_stage_type") {
        return Some(Table::Stages);
    }
    if names.has("exercise_start") && names.has("exercise_end") {
        return Some(Table::Exercises);
    }
    if names.has("date") && (names.has("step count") || names.has("move minutes count")) {
        return Some(Table::FitDays);
    }
    if !names.has("timestamp") {
        return None;
    }
    if names.has("steps") {
        return Some(Table::Steps);
    }
    DAILY
        .into_iter()
        .find(|(begins, _, column)| name.starts_with(begins) && names.has(column))
        .map(|(_, figure, column)| Table::Daily(figure, column))
        .or_else(|| names.has("weight grams").then_some(Table::Weight))
}

pub fn read_table(table: Table, lines: &[Vec<String>], zone: Zone, pile: &mut Pile) {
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
            Table::FitDays => fit_day(&row, pile),
            Table::Steps => steps(&row, zone, pile),
            Table::Daily(figure, column) => one_of_a_day(&row, figure, column, pile),
            Table::Weight => weight(&row, zone, pile),
            Table::Sleeps => pile.add(sleep(&row, zone)),
            Table::Stages => stage(&row, pile),
            Table::Exercises => pile.add(exercise(&row, zone)),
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

    fn some(&self, name: &str) -> Option<f64> {
        self.num(name).filter(|n| *n > 0.0)
    }
}

/// The person's own date at a moment.
fn day_at(at: i64, zone: Zone) -> Option<NaiveDate> {
    let east = FixedOffset::east_opt(zone(at).checked_mul(60)?)?;
    let utc = DateTime::from_timestamp(at, 0)?.naive_utc();
    Some(east.from_utc_datetime(&utc).date_naive())
}

fn fit_day(row: &Row, pile: &mut Pile) {
    let Some(day) = row.text("date").and_then(when::day) else {
        pile.unread += 1;
        return;
    };
    for (name, figure) in [
        ("step count", Figure::Steps),
        ("distance (m)", Figure::Distance),
        ("move minutes count", Figure::ActiveMinutes),
        ("calories (kcal)", Figure::Energy),
        ("average weight (kg)", Figure::Weight),
    ] {
        if let Some(value) = row.some(name) {
            pile.figure(figure, day, value);
        }
    }
}

fn steps(row: &Row, zone: Zone, pile: &mut Pile) {
    let day = row
        .text("timestamp")
        .and_then(when::utc)
        .and_then(|at| day_at(at, zone));
    match (day, row.num("steps")) {
        (Some(day), Some(steps)) => {
            let device = row.text("data source").unwrap_or("");
            pile.minute(Figure::Steps, day, &format!("health:{device}"), steps);
        }
        _ => pile.unread += 1,
    }
}

/// A figure there is one of for a day, whose time of day says nothing.
fn one_of_a_day(row: &Row, figure: Figure, name: &str, pile: &mut Pile) {
    let day = row
        .text("timestamp")
        .and_then(|said| when::day(said.get(..10)?));
    match (day, row.num(name)) {
        (Some(day), Some(value)) => pile.figure(figure, day, value),
        _ => pile.unread += 1,
    }
}

fn weight(row: &Row, zone: Zone, pile: &mut Pile) {
    let day = row
        .text("timestamp")
        .and_then(when::utc)
        .and_then(|at| day_at(at, zone));
    match (day, row.some("weight grams")) {
        (Some(day), Some(grams)) => pile.figure(Figure::Weight, day, grams / 1000.0),
        _ => pile.unread += 1,
    }
}

fn sleep(row: &Row, zone: Zone) -> Option<Record> {
    let start = when::utc(row.text("sleep_start")?)?;
    let end = when::utc(row.text("sleep_end")?)?;
    Some(Record {
        id: format!("health:sleep:{}", row.text("sleep_id")?),
        start,
        end,
        offset: row
            .text("end_utc_offset")
            .and_then(when::offset)
            .unwrap_or_else(|| zone(end)),
        app: Some("Google Health".into()),
        changed: None,
        what: What::Sleep(Sleep {
            asleep: row.num("minutes_asleep"),
            awake: row.num("minutes_awake"),
            ..Sleep::default()
        }),
    })
}

/// One stretch of light, deep or REM sleep, of a sleep in another file.
fn stage(row: &Row, pile: &mut Pile) {
    let one = || {
        let from = when::utc(row.text("sleep_stage_start")?)?;
        let to = when::utc(row.text("sleep_stage_end")?)?;
        let minutes = (to - from) as f64 / 60.0;
        let id = row.text("sleep_id")?;
        (0.0..=1_440.0).contains(&minutes).then_some((id, minutes))
    };
    let Some((id, minutes)) = one() else {
        pile.unread += 1;
        return;
    };
    let stages = pile.stages.entry(format!("health:sleep:{id}")).or_default();
    let which = match row
        .text("sleep_stage_type")
        .unwrap_or("")
        .to_uppercase()
        .as_str()
    {
        "LIGHT" => &mut stages.light,
        "DEEP" => &mut stages.deep,
        "REM" => &mut stages.rem,
        _ => return,
    };
    *which = Some(which.unwrap_or(0.0) + minutes);
}

fn exercise(row: &Row, zone: Zone) -> Option<Record> {
    let start = when::utc(row.text("exercise_start")?)?;
    let end = when::utc(row.text("exercise_end")?)?;
    Some(Record {
        id: format!("health:exercise:{}", row.text("exercise_id")?),
        start,
        end,
        offset: row
            .text("utc_offset")
            .and_then(when::offset)
            .unwrap_or_else(|| zone(start)),
        app: Some("Google Health".into()),
        changed: None,
        what: What::Workout(Workout {
            activity: activity(row.text("activity_name").unwrap_or("")),
            distance: row.some("tracker_total_distance_mm").map(|mm| mm / 1000.0),
            energy: row.some("tracker_total_calories"),
            climbed: row.some("tracker_total_altitude_mm").map(|mm| mm / 1000.0),
            average_heart_rate: row.some("tracker_avg_heart_rate"),
            highest_heart_rate: row.some("tracker_peak_heart_rate"),
            steps: row.some("tracker_total_steps"),
            ..Workout::default()
        }),
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum List {
    /// One session of Google Fit in a file.
    FitSession,
    FitbitSteps,
    FitbitSleeps,
    FitbitExercises,
    FitbitRestingHeartRate,
}

/// Fitbit's old lists are known by their names, which Takeout never translated (`steps-2024-01-05.json`).
pub fn list(name: &str, head: &str) -> Option<List> {
    if head.contains("\"fitnessActivity\"") && head.contains("\"startTime\"") {
        return Some(List::FitSession);
    }
    let (start, has) = (
        name.split_once('-').map(|(start, _)| start)?,
        |what: &str| head.contains(what),
    );
    match start {
        "steps" if has("\"dateTime\"") => Some(List::FitbitSteps),
        "sleep" if has("\"dateOfSleep\"") => Some(List::FitbitSleeps),
        "exercise" if has("\"activityName\"") || has("\"logId\"") => Some(List::FitbitExercises),
        "resting_heart_rate" if has("\"dateTime\"") => Some(List::FitbitRestingHeartRate),
        _ => None,
    }
}

pub fn read_list(list: List, said: &Value, zone: Zone, pile: &mut Pile) {
    if list == List::FitSession {
        return pile.add(fit_session(said, zone));
    }
    let Some(all) = said.as_array() else {
        pile.unread += 1;
        return;
    };
    for one in all {
        match list {
            List::FitSession => {}
            List::FitbitSteps => {
                let day = text(one, "dateTime")
                    .and_then(when::utc)
                    .and_then(|at| day_at(at, zone));
                match (day, num(&one["value"])) {
                    (Some(day), Some(steps)) => pile.minute(Figure::Steps, day, "fitbit", steps),
                    _ => pile.unread += 1,
                }
            }
            List::FitbitSleeps => pile.add(fitbit_sleep(one, zone)),
            List::FitbitExercises => pile.add(fitbit_exercise(one, zone)),
            List::FitbitRestingHeartRate => {
                // A day without one says 0 and no date.
                let day = text(&one["value"], "date").and_then(when::day);
                let beats = num(&one["value"]["value"]).filter(|b| *b > 0.0);
                if let (Some(day), Some(beats)) = (day, beats) {
                    pile.figure(Figure::RestingHeartRate, day, beats);
                }
            }
        }
    }
}

fn text<'a>(said: &'a Value, name: &str) -> Option<&'a str> {
    said[name].as_str().filter(|s| !s.trim().is_empty())
}

fn num(said: &Value) -> Option<f64> {
    said.as_f64()
        .or_else(|| said.as_str()?.trim().parse().ok())
        .filter(|n: &f64| n.is_finite())
}

fn some(said: &Value) -> Option<f64> {
    num(said).filter(|n| *n > 0.0)
}

fn fit_session(said: &Value, zone: Zone) -> Option<Record> {
    let start = when::utc(text(said, "startTime")?)?;
    let end = when::utc(text(said, "endTime")?)?;
    let named = activity(text(said, "fitnessActivity")?);
    let mut sums = Workout {
        activity: named.clone(),
        ..Workout::default()
    };
    for one in said["aggregate"].as_array().into_iter().flatten() {
        let value = some(&one["floatValue"]).or_else(|| some(&one["intValue"]));
        match text(one, "metricName").unwrap_or("") {
            "com.google.calories.expended" => sums.energy = value,
            "com.google.step_count.delta" => sums.steps = value,
            "com.google.distance.delta" => sums.distance = value,
            _ => {}
        }
    }
    let asleep = named == "sleep" || named.starts_with("sleep_");
    Some(Record {
        id: format!("fit:{start}:{named}"),
        start,
        end,
        offset: zone(if asleep { end } else { start }),
        app: Some("Google Fit".into()),
        changed: None,
        what: match asleep {
            true => What::Sleep(Sleep::default()),
            false => What::Workout(sums),
        },
    })
}

/// Fitbit writes a sleep's times as the person's own clock showed them.
fn fitbit_sleep(said: &Value, zone: Zone) -> Option<Record> {
    let local = |name: &str| when::naive(text(said, name)?).map(|at| at.and_utc().timestamp());
    let (from, to) = (local("startTime")?, local("endTime")?);
    let offset = zone(to - i64::from(zone(to)) * 60);
    let minutes = |stage: &str| num(&said["levels"]["summary"][stage]["minutes"]);
    Some(Record {
        id: format!("fitbit:sleep:{}", id(&said["logId"])?),
        start: from - i64::from(offset) * 60,
        end: to - i64::from(offset) * 60,
        offset,
        app: Some("Fitbit".into()),
        changed: None,
        what: What::Sleep(Sleep {
            asleep: num(&said["minutesAsleep"]),
            awake: num(&said["minutesAwake"]),
            light: minutes("light"),
            deep: minutes("deep"),
            rem: minutes("rem"),
            nap: said["mainSleep"] == Value::Bool(false),
        }),
    })
}

fn fitbit_exercise(said: &Value, zone: Zone) -> Option<Record> {
    let start = when::utc(text(said, "startTime")?)?;
    let took = some(&said["duration"])? / 1000.0;
    let metres = some(&said["distance"]).and_then(|d| match text(said, "distanceUnit")? {
        "Kilometer" => Some(d * 1000.0),
        "Mile" => Some(d * 1609.344),
        "Meter" => Some(d),
        _ => None,
    });
    Some(Record {
        id: format!("fitbit:exercise:{}", id(&said["logId"])?),
        start,
        end: start + took as i64,
        offset: zone(start),
        app: Some("Fitbit".into()),
        changed: None,
        what: What::Workout(Workout {
            activity: activity(text(said, "activityName").unwrap_or("")),
            moving: some(&said["activeDuration"])
                .map(|ms| ms / 1000.0)
                .filter(|m| *m <= took),
            distance: metres,
            energy: some(&said["calories"]),
            average_heart_rate: some(&said["averageHeartRate"]),
            steps: some(&said["steps"]),
            ..Workout::default()
        }),
    })
}

fn id(said: &Value) -> Option<String> {
    match said {
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}
