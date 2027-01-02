// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's health, end to end through the dispatcher over a real store: who may ask, what a mod is told, and
//! PM's half of the contract the mod kit is written against (`tests/health-data-fixtures.json`). Every figure is
//! invented. How figures of several sources become one is tested beside the store (`health/`).

use serde_json::{json, Value};

use super::call_fixtures::{add_mod, call, code, first, second, unsigned, value};
use super::test_support::TestHost;
use super::*;
use crate::health::moods::{self, Entry, Step};
use crate::health::store::{take, Source, SourceKind};
use crate::health::store_testing::{at, day};
use crate::health::{Batch, DayFigure, Figure, Record, Sleep, What, Workout};

fn fixtures() -> Value {
    serde_json::from_str(include_str!("../../../../tests/health-data-fixtures.json")).unwrap()
}

fn world() -> (TestHost, String) {
    first("atlas.health", &["storage", "health.read"])
}

fn record(id: &str, start: &str, end: &str, what: What) -> Record {
    Record {
        id: id.into(),
        start: at(start),
        end: at(end),
        offset: 60,
        app: None,
        changed: None,
        what,
    }
}

/// What the second answer of the examples is made of.
fn plant(host: &TestHost) {
    let figures = [
        ("2026-03-01", Figure::Steps, 8123.0),
        ("2026-03-01", Figure::Distance, 6010.5),
        ("2026-03-01", Figure::ActiveMinutes, 42.0),
        ("2026-03-01", Figure::Energy, 2210.0),
        ("2026-03-01", Figure::RestingHeartRate, 57.0),
        ("2026-03-01", Figure::HeartRateVariability, 48.5),
        ("2026-03-01", Figure::Weight, 70.4),
        ("2026-03-01", Figure::Recovery, 66.0),
        ("2026-03-01", Figure::Strain, 9.5),
        ("2026-03-01", Figure::BreathingRate, 14.2),
        ("2026-03-01", Figure::BloodOxygen, 96.0),
        ("2026-03-01", Figure::SkinTemperature, 33.8),
        ("2026-03-01", Figure::BodyFat, 21.5),
        ("2026-03-01", Figure::Vo2Max, 44.3),
        ("2026-03-02", Figure::Steps, 4011.0),
        ("2024-05-01", Figure::Steps, 1.0),
    ];
    let google = Batch {
        days: figures
            .map(|(on, figure, value)| DayFigure {
                day: day(on),
                figure,
                value: Some(value),
            })
            .to_vec(),
        records: vec![
            record(
                "the night",
                "2026-03-01T22:30:00Z",
                "2026-03-02T06:00:00Z",
                What::Sleep(Sleep {
                    asleep: Some(410.0),
                    awake: Some(40.0),
                    light: Some(230.0),
                    deep: Some(80.0),
                    rem: Some(100.0),
                    nap: false,
                }),
            ),
            record(
                "the run",
                "2026-03-01T09:00:00Z",
                "2026-03-01T10:00:00Z",
                What::Workout(Workout {
                    activity: "running".into(),
                    title: None,
                    moving: Some(3400.0),
                    distance: Some(10020.0),
                    energy: Some(640.0),
                    climbed: Some(55.0),
                    average_heart_rate: Some(151.0),
                    highest_heart_rate: Some(174.0),
                    steps: Some(9200.0),
                    strain: Some(11.2),
                }),
            ),
        ],
        ..Batch::default()
    };
    let named = |activity: &str, title: Option<&str>| {
        What::Workout(Workout {
            activity: activity.into(),
            title: title.map(str::to_owned),
            ..Workout::default()
        })
    };
    let strava = Batch {
        records: vec![
            record(
                "1",
                "2026-03-01T09:00:00Z",
                "2026-03-01T10:00:00Z",
                named("running", Some("Lunch run")),
            ),
            record(
                "2",
                "2026-03-01T06:00:00Z",
                "2026-03-01T06:20:00Z",
                named("box_fitness", None),
            ),
        ],
        ..Batch::default()
    };
    host.sql(|c| {
        take(c, &Source::google("ada@example.org"), &google, 1).unwrap();
        take(c, &Source::only(SourceKind::Strava), &strava, 1).unwrap();
        plant_moods(c);
    });
}

/// The moods of the same days.
fn plant_moods(c: &rusqlite::Connection) {
    let entry = |on: &str, time: Option<&str>, name: &str| Entry {
        day: day(on),
        time: time.map(str::to_owned),
        name: name.into(),
        activities: Vec::new(),
        title: None,
        note: None,
    };
    let entries = [
        Entry {
            activities: vec!["reading".into(), "garden".into()],
            title: Some("First warm day".into()),
            note: Some("Sat outside until late.".into()),
            ..entry("2026-03-02", Some("21:30"), "pretty good")
        },
        entry("2026-03-01", None, "meh"),
    ];
    let steps = [("pretty good", 4), ("meh", 3)].map(|(name, step)| Step {
        name: name.into(),
        step,
    });
    let tx = c.unchecked_transaction().unwrap();
    let daylio = Source::only(SourceKind::Daylio);
    moods::take_in(&tx, &daylio, &entries, &steps, 1).unwrap();
    tx.commit().unwrap();
}

/// PM writes 8123.0 where the examples have 8123: one number to a page.
fn plain(v: &Value) -> Value {
    match v {
        Value::Number(n) => json!(n.as_f64()),
        Value::Array(all) => all.iter().map(plain).collect(),
        Value::Object(all) => all.iter().map(|(k, v)| (k.clone(), plain(v))).collect(),
        other => other.clone(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_but_a_first_party_mod_with_the_permission_is_told() {
    let days = json!({"from": "2026-03-01", "to": "2026-03-03"});
    for (host, session) in [
        second("acme.health", &["health.read"]),
        unsigned("acme.health", "first", &["health.read"]),
        first("atlas.people-map", &["storage", "people.relations"]),
        // Ones that could take it further, whatever their row says they were granted.
        first("atlas.leaky", &["health.read", "internet"]),
        first("atlas.clever", &["health.read", "ai"]),
        first("atlas.both", &["health.read", "people.relations"]),
    ] {
        plant(&host);
        let said = code(call(&host, &session, "health.read", days.clone()).await);
        assert_eq!(said, Code::NotGranted);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mod_is_told_what_the_contract_shows_and_not_whose_account_it_is() {
    let (host, session) = world();
    let days = json!({"from": "2026-03-01", "to": "2026-03-03"});
    let promised = &fixtures()["calls"]["health.read"]["replies"]["accepted"];
    let said = value(call(&host, &session, "health.read", days.clone()).await);
    assert_eq!(said, promised[0], "before there is anything");
    plant(&host);
    let changes = host.sql(|c| c.total_changes());
    let said = value(call(&host, &session, "health.read", days).await);
    assert_eq!(plain(&said), plain(&promised[1]));
    assert!(!said.to_string().contains("example.org"));
    assert_eq!(
        host.sql(|c| c.total_changes()),
        changes,
        "nothing is written"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pm_takes_and_refuses_the_arguments_the_contract_shows_and_repeats_none() {
    let fixtures = fixtures();
    let examples = &fixtures["calls"]["health.read"];
    let row = table::ROWS
        .iter()
        .find(|r| r.name == "health.read")
        .unwrap();
    assert_eq!(json!(row.permission), examples["permission"]);
    let (host, session) = world();
    for args in examples["args"]["accepted"].as_array().unwrap() {
        let said = call(&host, &session, "health.read", args.clone()).await;
        assert!(!matches!(said, Reply::Error { .. }), "{args}");
    }
    for args in examples["args"]["refused"].as_array().unwrap() {
        match call(&host, &session, "health.read", args.clone()).await {
            Reply::Error { error } => {
                assert_eq!(error.code, Code::BadArgs, "{args}");
                assert!(!error.message.contains("March"), "{}", error.message);
            }
            _ => panic!("{args} was answered"),
        }
    }
}

/// Only the mod that may ask hears that something changed, once for a whole reading, and not what.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_is_told_to_who_may_know() {
    let (host, _session) = world();
    add_mod(&host, "atlas.atlas", true, "first", &["storage"], &[]);
    assert_eq!(events::flush_health_changed(&host).sent, 0);
    for _ in 0..3 {
        events::health_changed(&host);
    }
    assert_eq!(events::flush_health_changed(&host).sent, 1);
    let row = table::event_row(table::ROWS, "health.changed", MOD_API_VERSION).unwrap();
    let example = &fixtures()["events"]["health.changed"];
    assert_eq!(json!(row.permission), example["permission"]);
    assert_eq!(example["payload"], json!({}));
}
