// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `trips.set` and `trips.read` through the real dispatcher over a real store: what Travel leaves is what Health is
//! told, who may do neither, and that it goes when its mod may share no more. Every trip here is invented.

use rusqlite::params;
use serde_json::{json, Value};

use super::call_fixtures::{add_mod, call, code, first, second, unsigned, value};
use super::grants::{set_decision, Decision};
use super::test_support::TestHost;
use super::{limits, Code, Reply};
use crate::mods::ids::ModId;

const HEALTH: &str = "atlas.health";
const TRAVEL: &str = "atlas.travel";

fn fixtures() -> Value {
    serde_json::from_str(include_str!("../../../../tests/trip-data-fixtures.json")).unwrap()
}

/// What the second example of each call has.
fn example() -> Value {
    fixtures()["calls"]["trips.set"]["args"]["accepted"][1].clone()
}

/// Health, and Travel beside it.
fn world() -> (TestHost, String, String) {
    let (host, health) = first(HEALTH, &["storage", "health.read", "trips.read"]);
    let travel = add_mod(
        &host,
        TRAVEL,
        true,
        "first",
        &["storage", "trips.share"],
        &[],
    );
    (host, health, travel)
}

async fn set(host: &TestHost, session: &str, trips: Value) -> Reply {
    call(host, session, "trips.set", trips).await
}

async fn read(host: &TestHost, session: &str) -> Value {
    value(call(host, session, "trips.read", json!({})).await)
}

fn kept(host: &TestHost) -> Vec<(String, String)> {
    host.sql(|c| {
        c.prepare("SELECT key, class FROM mod_kv WHERE mod_id = ?1")
            .unwrap()
            .query_map([TRAVEL], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_travel_leaves_is_what_health_is_told_as_the_contract_shows() {
    let (host, health, travel) = world();
    let promised = &fixtures()["calls"]["trips.read"]["replies"]["accepted"];
    assert_eq!(read(&host, &health).await, promised[0]);
    assert_eq!(
        value(set(&host, &travel, example()).await),
        json!({"count": 2})
    );
    assert_eq!(read(&host, &health).await, promised[1]);
    // `cache`, so no backup has it, and under a key the assistant doesn't read.
    assert_eq!(kept(&host), [("pm:trips".into(), "cache".into())]);
    let fewer = json!({"trips": [], "towns": example()["towns"]});
    value(set(&host, &travel, fewer).await);
    let said = read(&host, &health).await;
    assert_eq!(said["left"][0]["trips"], json!([]));
    assert_eq!(said["left"][0]["towns"], example()["towns"]);
    let nothing = json!({"trips": [], "towns": []});
    assert_eq!(
        value(set(&host, &travel, nothing).await),
        json!({"count": 0})
    );
    assert_eq!(read(&host, &health).await, promised[0]);
    assert_eq!(kept(&host), []);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_else_may_leave_trips_or_read_them() {
    for (host, session) in [
        second("acme.trips", &["trips.share", "trips.read"]),
        unsigned("acme.trips", "first", &["trips.share", "trips.read"]),
        first("atlas.other", &["map.share", "storage"]),
    ] {
        for (method, args) in [("trips.set", example()), ("trips.read", json!({}))] {
            let said = code(call(&host, &session, method, args).await);
            assert_eq!(said, Code::NotGranted, "{method}");
        }
    }
    // Neither gives the other, and the mod with the figures can leave nothing.
    let (host, health, travel) = world();
    let said = code(call(&host, &travel, "trips.read", json!({})).await);
    assert_eq!(said, Code::NotGranted);
    assert_eq!(code(set(&host, &health, example()).await), Code::NotGranted);
    // A mod that may leave trips gets no figures, whatever a row says it was granted.
    let (host, both) = first("atlas.both", &["health.read", "trips.share"]);
    let days = json!({ "from": "2026-03-01", "to": "2026-03-02" });
    let said = code(call(&host, &both, "health.read", days).await);
    assert_eq!(said, Code::NotGranted);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn trips_are_told_of_only_while_their_mod_runs_and_may_share() {
    let (host, health, travel) = world();
    value(set(&host, &travel, example()).await);
    let many = |said: Value| said["left"].as_array().unwrap().len();
    for (state, there) in [("paused", 0), ("active", 1)] {
        host.sql(|c| {
            c.execute(
                "UPDATE mods SET state = ?1 WHERE id = ?2",
                params![state, TRAVEL],
            )
            .unwrap();
        });
        assert_eq!(many(read(&host, &health).await), there, "{state}");
    }
    let id = ModId::parse(TRAVEL).unwrap();
    let decide = |decision| {
        host.sql(|c| set_decision(c, &id, "trips.share", decision, true).unwrap());
    };
    decide(Decision::Denied);
    assert_eq!(kept(&host), [], "taken away, not only hidden");
    decide(Decision::Granted);
    assert_eq!(many(read(&host, &health).await), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pm_takes_and_refuses_what_the_contract_shows_and_repeats_none_of_it() {
    let fixtures = fixtures();
    assert_eq!(
        fixtures["limits"],
        json!({
            "trips": limits::TRIPS_MAX,
            "towns": limits::TRIP_TOWNS_MAX,
            "nameChars": limits::TRIP_NAME_MAX_CHARS,
        })
    );
    let (host, health, travel) = world();
    for (method, session, permission) in [
        ("trips.set", &travel, "trips.share"),
        ("trips.read", &health, "trips.read"),
    ] {
        let examples = &fixtures["calls"][method];
        assert_eq!(examples["permission"], permission);
        for args in examples["args"]["accepted"].as_array().unwrap() {
            value(call(&host, session, method, args.clone()).await);
        }
        for args in examples["args"]["refused"].as_array().unwrap() {
            match call(&host, session, method, args.clone()).await {
                Reply::Error { error } => {
                    assert_eq!(error.code, Code::BadArgs, "{method} {args}");
                    assert!(!error.message.contains("Lisbon"), "{}", error.message);
                }
                _ => panic!("{method} {args} was answered"),
            }
        }
    }
    let trip = json!({"name": "A trip", "from": "2026-03-01", "to": "2026-03-07"});
    let many = json!({"trips": vec![trip; limits::TRIPS_MAX + 1], "towns": []});
    assert_eq!(code(set(&host, &travel, many).await), Code::BadArgs);
}

/// One written past the call is left out, and the fullest there may be fits the call that leaves it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_planted_row_is_left_out_and_the_fullest_fits() {
    let (host, health, _) = world();
    for planted in [
        "nonsense",
        r#"{"trips":[{"name":"x","from":"soon","to":"later"}],"towns":[]}"#,
    ] {
        host.sql(|c| {
            c.execute(
                "INSERT OR REPLACE INTO mod_kv(mod_id, key, class, value) \
                 VALUES (?1, 'pm:trips', 'cache', ?2)",
                [TRAVEL, planted],
            )
            .unwrap();
        });
        assert_eq!(read(&host, &health).await, json!({"left": []}));
    }
    let days = json!({"from": "2026-03-01", "to": "2026-03-07"});
    let with = |more: Value| {
        let mut all = days.clone();
        all.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        all
    };
    let full = json!({
        "trips": vec![with(json!({"name": "x".repeat(120)})); limits::TRIPS_MAX],
        "towns": vec![with(json!({"town": "x".repeat(58), "country": "GB"})); limits::TRIP_TOWNS_MAX],
    });
    assert!(full.to_string().len() < limits::MAX_ARGS_BYTES);
}
