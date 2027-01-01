// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Health: steps, sleep, workouts and a few body figures, in PM's encrypted store, wherever they came from.
//!
//! - Here: what one record is, whoever wrote it. A new source needs nothing but this.
//! - [`store`]: the tables, and the only code that touches them. A source hands over a [`Batch`]; the same
//!   one twice changes nothing.
//! - [`together`]: the same walk from a watch, a phone and Strava, shown once. Pure.
//! - [`google`]: Google Health's client and its pass, only through Google's API. It reads.
//! - [`files`]: the exports somebody downloaded from Strava, Whoop and Google, read on this computer.
//! - [`moods`]: what somebody logged about how they felt, from the export of their app for it.
//! - [`diary`]: the same, entered in PM, and what can be picked for a day.
//! - [`kept`]: those files themselves, when the person wants PM to keep them.
//! - [`reading`]: when a pass runs, and what PM remembers of an account between two.
//!
//! **What it never does** (INVARIANTS.md I-51). It writes nothing to any service. It keeps no route and no
//! place, no heart trace, nothing about a cycle and no symptom: there is no field for them. Only a mood has a
//! note, the person's own. Figures of two
//! sources are never added up. No figure reaches an error or a log.

pub mod by_month;
pub mod diary;
pub mod files;
pub mod google;
pub mod kept;
pub mod moods;
pub mod reading;
pub mod store;
pub mod together;

#[cfg(test)]
pub mod store_testing;

use chrono::{DateTime, FixedOffset, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};

/// A figure PM keeps one of for each day. The names are stored: one that is there never changes its name or
/// its unit.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Figure {
    Steps,
    /// Metres on foot and otherwise, over the whole day.
    Distance,
    /// Minutes at a walk's pace or faster.
    ActiveMinutes,
    /// Kilocalories, what the body needs at rest included.
    Energy,
    /// Beats a minute.
    RestingHeartRate,
    /// Milliseconds (RMSSD).
    HeartRateVariability,
    /// Kilograms.
    Weight,
    /// Whoop's own, 0 to 100.
    Recovery,
    /// Whoop's own, 0 to 21.
    Strain,
    /// Breaths a minute, asleep.
    BreathingRate,
    /// Per cent, asleep.
    BloodOxygen,
    /// Degrees Celsius of the skin, asleep.
    SkinTemperature,
    /// Per cent of the weight.
    BodyFat,
    /// Millilitres of oxygen a minute for each kilogram (VO2 max).
    Vo2Max,
}

impl Figure {
    pub const ALL: [Figure; 14] = [
        Figure::Steps,
        Figure::Distance,
        Figure::ActiveMinutes,
        Figure::Energy,
        Figure::RestingHeartRate,
        Figure::HeartRateVariability,
        Figure::Weight,
        Figure::Recovery,
        Figure::Strain,
        Figure::BreathingRate,
        Figure::BloodOxygen,
        Figure::SkinTemperature,
        Figure::BodyFat,
        Figure::Vo2Max,
    ];

    pub fn key(self) -> &'static str {
        match self {
            Figure::Steps => "steps",
            Figure::Distance => "distance",
            Figure::ActiveMinutes => "active_minutes",
            Figure::Energy => "energy",
            Figure::RestingHeartRate => "resting_heart_rate",
            Figure::HeartRateVariability => "heart_rate_variability",
            Figure::Weight => "weight",
            Figure::Recovery => "recovery",
            Figure::Strain => "strain",
            Figure::BreathingRate => "breathing_rate",
            Figure::BloodOxygen => "blood_oxygen",
            Figure::SkinTemperature => "skin_temperature",
            Figure::BodyFat => "body_fat",
            Figure::Vo2Max => "vo2_max",
        }
    }

    pub fn from_key(key: &str) -> Option<Figure> {
        Figure::ALL.into_iter().find(|f| f.key() == key)
    }

    /// Whether it grows over the day, so that a source that saw only part of the day has too little of it.
    pub fn grows(self) -> bool {
        matches!(
            self,
            Figure::Steps | Figure::Distance | Figure::ActiveMinutes
        )
    }

    /// Whether `value` can be one at all. A figure outside is a file read wrongly, not a person.
    pub fn is_possible(self, value: f64) -> bool {
        let most = match self {
            Figure::Steps => 300_000.0,
            Figure::Distance => 1_500_000.0,
            Figure::ActiveMinutes => 1_440.0,
            Figure::Energy => 30_000.0,
            Figure::RestingHeartRate => 250.0,
            Figure::HeartRateVariability => 1_000.0,
            Figure::Weight => 700.0,
            Figure::Recovery => 100.0,
            Figure::Strain => 21.0,
            Figure::SkinTemperature => 50.0,
            Figure::BreathingRate | Figure::BloodOxygen | Figure::BodyFat | Figure::Vo2Max => 100.0,
        };
        let least = match self {
            Figure::RestingHeartRate
            | Figure::Weight
            | Figure::BreathingRate
            | Figure::BodyFat
            | Figure::Vo2Max => 1.0,
            // Less is a sensor that lost its place.
            Figure::BloodOxygen => 50.0,
            Figure::SkinTemperature => 10.0,
            _ => 0.0,
        };
        value.is_finite() && (least..=most).contains(&value)
    }
}

/// One day's figure of one source, in the unit [`Figure`] names.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DayFigure {
    pub day: NaiveDate,
    pub figure: Figure,
    /// None takes the day's figure away.
    pub value: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Sleep,
    Workout,
}

impl Kind {
    pub fn key(self) -> &'static str {
        match self {
            Kind::Sleep => "sleep",
            Kind::Workout => "workout",
        }
    }
}

/// How somebody slept, in minutes. What a source doesn't say is None, never 0.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Sleep {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asleep: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub awake: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub light: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deep: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rem: Option<f64>,
    /// A sleep in the day, not the night's.
    pub nap: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Workout {
    /// What it was, in small letters with `_`: `running`, `biking` ([`activity`]).
    pub activity: String,
    /// What the person called it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Seconds without the pauses.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moving: Option<f64>,
    /// Metres.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distance: Option<f64>,
    /// Kilocalories.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub energy: Option<f64>,
    /// Metres up.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub climbed: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub average_heart_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub highest_heart_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub steps: Option<f64>,
    /// Whoop's own, 0 to 21.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strain: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum What {
    Sleep(Sleep),
    Workout(Workout),
}

impl What {
    pub fn kind(&self) -> Kind {
        match self {
            What::Sleep(_) => Kind::Sleep,
            What::Workout(_) => Kind::Workout,
        }
    }
}

/// One sleep or workout, as one source has it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Record {
    /// The source's own id for it. The same id is the same record, changed.
    pub id: String,
    /// Unix seconds.
    pub start: i64,
    pub end: i64,
    /// Minutes the person's clock was ahead of UTC, at the end that decides the [`Record::day`].
    pub offset: i32,
    /// The app that wrote it, where a source collects from several (`com.strava`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    /// When the source last changed it, in Unix seconds. An older one never replaces a newer one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed: Option<i64>,
    #[serde(flatten)]
    pub what: What,
}

impl Record {
    /// The person's own date it counts for: a sleep's is the morning it ended, a workout's the day it began.
    pub fn day(&self) -> Option<NaiveDate> {
        let at = match self.what.kind() {
            Kind::Sleep => self.end,
            Kind::Workout => self.start,
        };
        let zone = FixedOffset::east_opt(self.offset.checked_mul(60)?)?;
        let utc = DateTime::from_timestamp(at, 0)?;
        Some(zone.from_utc_datetime(&utc.naive_utc()).date_naive())
    }

    /// Whether it can be true: it ends after it begins and lasts no more than two days, within the years
    /// anybody has worn such a thing.
    pub fn is_possible(&self) -> bool {
        const FROM: i64 = 631_152_000; // 1990
        const TO: i64 = 4_102_444_800; // 2100
        !self.id.is_empty()
            && self.start < self.end
            && self.end - self.start <= 2 * 86_400
            && (FROM..TO).contains(&self.start)
            && self.offset.abs() <= 18 * 60
            && self.day().is_some()
    }
}

/// A stretch of the person's own days, the last one not in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Days {
    pub from: NaiveDate,
    pub to: NaiveDate,
}

/// What one source has to say. Handing the same one over again changes nothing.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Batch {
    pub records: Vec<Record>,
    pub days: Vec<DayFigure>,
    /// Ids of records the source has deleted.
    pub gone: Vec<String>,
    /// These days are complete for a kind of record: what PM has of this source in them and `records`
    /// doesn't name was deleted there.
    pub whole_kinds: Vec<(Kind, Days)>,
    /// The same for a figure and `days`.
    pub whole_figures: Vec<(Figure, Days)>,
}

/// PM's word for what somebody did, from a service's. Services call one thing by many names; what isn't
/// here keeps its own, in small letters.
pub fn activity(named: &str) -> String {
    let mut plain = String::with_capacity(named.len());
    for c in named.trim().chars() {
        match c {
            c if c.is_alphanumeric() => plain.extend(c.to_lowercase()),
            _ if plain.ends_with('_') || plain.is_empty() => {}
            _ => plain.push('_'),
        }
    }
    let plain = plain.trim_end_matches('_');
    let one = match plain {
        "run" | "track_run" | "incline_run" | "virtual_run" | "jogging" => "running",
        "trail_run" => "trail_running",
        "treadmill" | "treadmill_run" | "running_treadmill" => "treadmill",
        "walk" | "treadmill_walk" | "power_walking" | "incline_walk" => "walking",
        "hike" => "hiking",
        "ride" | "bike" | "cycling" | "outdoor_bike" | "road_biking" => "biking",
        "virtual_ride" | "stationary_bike" | "biking_stationary" | "spinning" | "spin" => {
            "indoor_biking"
        }
        "mountain_bike" | "mountain_bike_ride" | "mountain_biking" => "mountain_biking",
        "gravel_ride" => "gravel_biking",
        "e_bike_ride" | "electric_bike" | "e_mountain_bike_ride" => "electric_bike",
        "swim" | "swimming_pool" => "swimming",
        "open_water_swimming" | "swimming_open_water" => "open_water_swimming",
        "weight_training"
        | "weights"
        | "weightlifting"
        | "free_weights"
        | "weight_machines"
        | "powerlifting"
        | "functional_fitness"
        | "functional_strength_training" => "strength_training",
        "row" | "rowing_machine" | "virtual_row" => "rowing",
        "alpine_ski" | "downhill_ski" | "skiing_downhill" => "skiing",
        "nordic_ski" | "cross_country_ski" | "cross_country_skiing" => "cross_country_skiing",
        "snowboard" => "snowboarding",
        "ice_skate" => "ice_skating",
        "football" | "football_soccer" => "soccer",
        "high_intensity_interval_training" | "interval_workout" => "hiit",
        "stair_stepper" | "stairmaster" | "staircase" | "stairclimber" => "stair_climbing",
        "indoor_climbing" | "rock_climb" | "climbing" | "bouldering" => "rock_climbing",
        "meditate" => "meditation",
        ""
        | "workout"
        | "activity"
        | "exercise"
        | "other"
        | "sport"
        | "unknown"
        | "exercise_type_unspecified" => "other",
        same => same,
    };
    one.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_figure_keeps_its_stored_name() {
        for figure in Figure::ALL {
            assert_eq!(Figure::from_key(figure.key()), Some(figure));
            let json = serde_json::to_value(figure).unwrap();
            assert_eq!(json, figure.key(), "one name in the store and on the wire");
        }
        assert_eq!(Figure::from_key("mood"), None);
    }

    #[test]
    fn a_sleep_counts_for_the_morning_and_a_workout_for_its_start() {
        let at = |s: &str| s.parse::<DateTime<chrono::Utc>>().unwrap().timestamp();
        let mut r = Record {
            id: "a".into(),
            start: at("2026-03-01T22:30:00Z"),
            end: at("2026-03-02T06:00:00Z"),
            offset: 60,
            app: None,
            changed: None,
            what: What::Sleep(Sleep::default()),
        };
        assert_eq!(r.day(), NaiveDate::from_ymd_opt(2026, 3, 2));
        r.what = What::Workout(Workout::default());
        assert_eq!(r.day(), NaiveDate::from_ymd_opt(2026, 3, 1));
        // Half past eleven at night in UTC is the next day already an hour east.
        r.start = at("2026-03-01T23:30:00Z");
        assert_eq!(r.day(), NaiveDate::from_ymd_opt(2026, 3, 2));
        assert!(r.is_possible());
        assert!(!Record {
            end: r.start,
            ..r.clone()
        }
        .is_possible());
        assert!(!Record {
            offset: 9999,
            ..r.clone()
        }
        .is_possible());
        assert!(!Record {
            id: String::new(),
            ..r
        }
        .is_possible());
    }

    #[test]
    fn services_names_for_one_thing_become_one() {
        for (named, is) in [
            ("RUNNING", "running"),
            ("Run", "running"),
            ("Weight Training", "strength_training"),
            ("WEIGHTLIFTING", "strength_training"),
            ("Alpine Ski", "skiing"),
            ("E-Bike Ride", "electric_bike"),
            ("Box Fitness", "box_fitness"),
            (" - ", "other"),
            ("EXERCISE_TYPE_UNSPECIFIED", "other"),
            ("Laufen", "laufen"),
        ] {
            assert_eq!(activity(named), is, "{named}");
        }
    }

    /// No connected app reads health data. One file of the mod API does, for a mod of Atlas's own, and two of the
    /// assistant, for a question in Focus: one the figures, one the moods (I-51). Their tests may plant some.
    #[test]
    fn of_all_that_a_model_or_an_app_reads_from_three_files_know_health() {
        const CALL: &str = "mods/api/health_calls.rs";
        const FOUND: &str = "assistant/health_found.rs";
        const MOODS: &str = "assistant/mood_found.rs";
        const MAY: [&str; 7] = [
            CALL,
            "mods/api/health_tests.rs",
            FOUND,
            "assistant/health_found_tests.rs",
            MOODS,
            "assistant/mood_found_tests.rs",
            // The names of all of PM's tables, and who reads each. It reads none.
            "assistant/sources_tests.rs",
        ];
        fn all(dir: &std::path::Path, found: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                match path.is_dir() {
                    true => all(&path, found),
                    false => found.push(path),
                }
            }
        }
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = vec![src.join("chat.rs"), src.join("briefing.rs")];
        for folder in ["assistant", "llm_gateway", "mods", "mcp_shim"] {
            all(&src.join(folder), &mut files);
        }
        assert!(files.len() > 100, "the folders are where they were");
        let before = files.len();
        files.retain(|f| !MAY.iter().any(|may| f.ends_with(may)));
        assert_eq!(before - files.len(), MAY.len());
        let read = |file: &str| std::fs::read_to_string(src.join(file)).unwrap();
        for word in [
            "llm",
            "assistant",
            "reqwest",
            "http",
            "store::take",
            "store::forget",
            "moods::take_in",
            "moods::names",
            "diary::",
            "SELECT",
        ] {
            assert!(!read(CALL).contains(word), "the call for mods has {word}");
        }
        for word in [
            "llm",
            "reqwest",
            "http",
            "store::take",
            "store::forget",
            "moods",
            "SELECT",
        ] {
            assert!(
                !read(FOUND).contains(word),
                "the assistant's reader has {word}"
            );
        }
        for word in [
            "llm",
            "reqwest",
            "http",
            "store::",
            "moods::take_in",
            "diary::",
            ".note",
            ".title",
            "SELECT",
        ] {
            assert!(
                !read(MOODS).contains(word),
                "the assistant's reader of moods has {word}"
            );
        }
        for file in files
            .iter()
            .filter(|f| f.extension().is_some_and(|e| e == "rs"))
        {
            let text = std::fs::read_to_string(file).unwrap();
            for word in [
                "crate::health",
                "health_days",
                "health_records",
                "health_sources",
                "mood_entries",
                "mood_names",
                "mood_groups",
                "mood_activities",
                "mood_words",
            ] {
                assert!(!text.contains(word), "{} has {word}", file.display());
            }
        }
    }

    #[test]
    fn the_phone_can_hand_a_batch_over_as_json() {
        let batch: Batch = serde_json::from_str(
            r#"{"records":[{"id":"7f","start":1767250800,"end":1767254400,"offset":0,
                "app":"com.example.watch","changed":1767254500,
                "kind":"workout","activity":"running","distance":10000}],
               "days":[{"day":"2026-01-01","figure":"steps","value":8123}],
               "gone":["6e"]}"#,
        )
        .unwrap();
        assert_eq!(batch.records[0].what.kind(), Kind::Workout);
        assert_eq!(batch.days[0].value, Some(8123.0));
        assert_eq!(batch.gone, ["6e"]);
        let again: Batch = serde_json::from_str(&serde_json::to_string(&batch).unwrap()).unwrap();
        assert_eq!(again, batch);
    }
}
