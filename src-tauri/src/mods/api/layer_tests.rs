// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `map.layer.set`, `map.layers` and `map.layersDone` through the real dispatcher over a real store: what one
//! mod leaves is what the other is told, who may do neither, that a layer goes when its mod may share no more,
//! and that streets aren't streamed to a page that has read one. Every place here is invented or a town.

use rusqlite::params;
use serde_json::{json, Value};

use super::call_fixtures::{add_mod, call, code, first, second, unsigned, value};
use super::grants::{set_decision, Decision};
use super::test_support::{live_session, TestHost};
use super::{limits, Code, Host, Reply};
use crate::map_data::testing::{gz, serve, square_of};
use crate::mods::ids::ModId;
use crate::mods::outbox::testing::discarding;

const MAP: &str = "atlas.world-map";
const TRAVEL: &str = "atlas.travel";
const MAP_MAY: &[&str] = &["map.tiles", "map.layers", "people.places"];
const STREET: (u32, u32, u32) = (11, 1001, 700);

/// The map, and Travel beside it.
fn world() -> (TestHost, String, String) {
    let (host, map) = first(MAP, MAP_MAY);
    serve(host.map().net(), gz(&square_of(100)));
    host.map().set_streaming(true).unwrap();
    let travel = add_mod(&host, TRAVEL, true, "first", &["storage", "map.share"], &[]);
    (host, map, travel)
}

fn layer() -> Value {
    json!({
        "places": [
            {"name": "London Heathrow (LHR)", "at": [-0.45, 51.47]},
            {"name": "Lisbon, Portugal", "at": [-9.13, 38.77]}
        ],
        "routes": [{"from": 0, "to": 1, "year": 2026, "count": 2}],
        "spots": [[-9.14, 38.71, 1, 2026, 34]]
    })
}

async fn set(host: &TestHost, session: &str, layer: Value) -> Reply {
    call(host, session, "map.layer.set", layer).await
}

async fn layers(host: &TestHost, session: &str) -> Vec<Value> {
    let said = value(call(host, session, "map.layers", json!({})).await);
    said["layers"].as_array().unwrap().clone()
}

async fn street(host: &TestHost, session: &str) -> Reply {
    let (z, x, y) = STREET;
    call(host, session, "map.tile", json!({"z": z, "x": x, "y": y})).await
}

fn is_held(reply: Reply) -> bool {
    matches!(reply, Reply::Value { value } if value == json!({"status": "held"}))
}

fn decide(host: &TestHost, id: &str, permission: &str, decision: Decision) {
    let id = ModId::parse(id).unwrap();
    host.sql(|c| set_decision(c, &id, permission, decision, true).unwrap());
}

fn kept(host: &TestHost, id: &str) -> Vec<(String, String)> {
    host.sql(|c| {
        c.prepare("SELECT key, class FROM mod_kv WHERE mod_id = ?1 ORDER BY key")
            .unwrap()
            .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_one_mod_leaves_is_what_the_other_is_told_and_a_new_layer_replaces_it() {
    let (host, map, travel) = world();
    assert_eq!(layers(&host, &map).await, [] as [Value; 0]);
    assert_eq!(
        value(set(&host, &travel, layer()).await),
        json!({"count": 2})
    );
    let mut told = layer();
    told["mod"] = json!(TRAVEL);
    told["name"] = layers(&host, &map).await[0]["name"].clone();
    assert_eq!(layers(&host, &map).await, [told]);
    // No backup has it.
    assert_eq!(
        kept(&host, TRAVEL),
        [("pm:map-layer".into(), "cache".into())]
    );
    let mut fewer = layer();
    fewer["routes"] = json!([]);
    value(set(&host, &travel, fewer).await);
    assert_eq!(layers(&host, &map).await[0]["routes"], json!([]));
    let nothing = json!({"places": [], "routes": [], "spots": []});
    assert_eq!(
        value(set(&host, &travel, nothing).await),
        json!({"count": 0})
    );
    assert_eq!(layers(&host, &map).await, [] as [Value; 0]);
    assert_eq!(kept(&host, TRAVEL), []);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_else_may_leave_a_layer_or_read_one() {
    for (host, session) in [
        second("acme.map", &["map.layers", "map.share"]),
        unsigned("acme.map", "first", &["map.layers", "map.share"]),
        first("atlas.other", &["map.tiles", "storage"]),
    ] {
        for (method, args) in [
            ("map.layer.set", layer()),
            ("map.layers", json!({})),
            ("map.layersDone", json!({})),
        ] {
            let said = code(call(&host, &session, method, args).await);
            assert_eq!(said, Code::NotGranted, "{method}");
        }
    }
    // Neither permission gives the other, and none stands in for `people.places`.
    let (host, map, travel) = world();
    let said = code(call(&host, &travel, "map.layers", json!({})).await);
    assert_eq!(said, Code::NotGranted);
    assert_eq!(code(set(&host, &map, layer()).await), Code::NotGranted);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_layer_is_told_of_only_while_its_mod_runs_and_may_share() {
    let (host, map, travel) = world();
    value(set(&host, &travel, layer()).await);
    let state = |state: &str| {
        host.sql(|c| {
            c.execute(
                "UPDATE mods SET state = ?1 WHERE id = ?2",
                params![state, TRAVEL],
            )
            .unwrap();
        });
    };
    state("paused");
    assert_eq!(layers(&host, &map).await.len(), 0);
    state("active");
    assert_eq!(layers(&host, &map).await.len(), 1);
    decide(&host, TRAVEL, "map.share", Decision::Denied);
    assert_eq!(kept(&host, TRAVEL), [], "taken away, not only hidden");
    decide(&host, TRAVEL, "map.share", Decision::Granted);
    assert_eq!(layers(&host, &map).await.len(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_layer_is_refused_whole_and_one_written_past_the_call_is_left_out() {
    let (host, map, travel) = world();
    let bad = |path: &str, with: Value| {
        let mut l = layer();
        *l.pointer_mut(path).unwrap() = with;
        l
    };
    let many = |n: usize, one: Value| Value::Array(vec![one; n]);
    for wrong in [
        json!([]),
        json!({"places": [], "routes": []}),
        bad("/places/0/name", json!("two\nlines")),
        bad("/places/0/name", json!("")),
        bad("/places/0/name", json!("x".repeat(121))),
        bad("/places/0/at", json!([-181, 0])),
        bad("/places/0/at", json!([0, 90.5])),
        bad("/routes/0/to", json!(2)),
        bad("/routes/0/to", json!(0)),
        bad("/routes/0/year", json!(20260)),
        bad("/routes/0/count", json!(0)),
        bad("/spots/0", json!([0, 0, 0, 2026])),
        bad("/spots/0/0", json!("secret-word")),
        bad("/spots/0/2", json!(7)),
        bad(
            "/spots",
            many(limits::LAYER_MAX_SPOTS + 1, json!([0, 0, 0, 2026, 1])),
        ),
    ] {
        match set(&host, &travel, wrong).await {
            Reply::Error { error } => {
                assert_eq!(error.code, Code::BadArgs);
                assert!(!error.message.contains("secret-word"));
            }
            _ => panic!("a bad layer was taken"),
        }
    }
    assert_eq!(kept(&host, TRAVEL), []);
    for planted in [
        "nonsense",
        r#"{"places":[],"routes":[],"spots":[[0,0,9,2026,1]]}"#,
    ] {
        host.sql(|c| {
            c.execute(
                "INSERT OR REPLACE INTO mod_kv(mod_id, key, class, value) \
                 VALUES (?1, 'pm:map-layer', 'cache', ?2)",
                [TRAVEL, planted],
            )
            .unwrap();
        });
        assert_eq!(layers(&host, &map).await, [] as [Value; 0]);
    }
}

/// The fullest layer there may be fits the call that leaves it, and the most of them the answer.
#[test]
fn the_fullest_layer_fits() {
    let place =
        json!({"name": "Llanfairpwllgwyngyll, United Kingdom", "at": [-179.12345, -51.12345]});
    let full = json!({
        "places": vec![place; 3000],
        "routes": vec![json!({"from": 2999, "to": 2998, "year": 2026, "count": 12}); 1000],
        "spots": vec![json!([-179.1234, -51.1234, 2999, 2026, 999]); limits::LAYER_MAX_SPOTS],
    });
    assert!(full.to_string().len() < limits::MAX_ARGS_BYTES);
    const { assert!(limits::LAYERS_MAX * limits::MAX_ARGS_BYTES < limits::MAX_RESULT_BYTES) };
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn streets_are_held_back_from_the_moment_layers_are_asked_for_until_none_is_shown() {
    let (host, map, _) = world();
    assert!(!is_held(street(&host, &map).await));
    layers(&host, &map).await;
    let status = value(call(&host, &map, "map.status", json!({})).await);
    assert_eq!(status["streamMaxZoom"], json!(10));
    // Another square than the one that is kept by now. A page opened again is held from the start.
    let again = live_session(&host, MAP, discarding());
    let (z, x, y) = (STREET.0, STREET.1 + 1, STREET.2);
    let near = json!({"z": z, "x": x, "y": y});
    assert!(is_held(call(&host, &again, "map.tile", near.clone()).await));
    value(call(&host, &again, "map.layersDone", json!({})).await);
    assert!(!is_held(call(&host, &again, "map.tile", near).await));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn taking_one_of_the_two_away_leaves_the_mark_while_the_other_is_there() {
    let (host, map, _) = world();
    layers(&host, &map).await;
    decide(&host, MAP, "people.places", Decision::Denied);
    assert_eq!(kept(&host, MAP).len(), 1);
    decide(&host, MAP, "map.layers", Decision::Denied);
    assert_eq!(kept(&host, MAP), []);
}

/// PM's half of the contract: what the kit's examples send is taken or refused as they say, and what comes back
/// has the fields they show.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_kits_examples_are_pms_own() {
    let fixtures: Value =
        serde_json::from_str(include_str!("../../../../tests/map-data-fixtures.json")).unwrap();
    assert_eq!(
        fixtures["layerLimits"],
        json!({
            "places": limits::LAYER_MAX_PLACES,
            "routes": limits::LAYER_MAX_ROUTES,
            "spots": limits::LAYER_MAX_SPOTS,
            "nameChars": limits::LAYER_NAME_MAX_CHARS,
        })
    );
    let (host, map, travel) = world();
    for method in ["map.layers", "map.layersDone", "map.layer.set"] {
        let examples = &fixtures["calls"][method];
        let session = if method == "map.layer.set" {
            assert_eq!(examples["permission"], "map.share");
            &travel
        } else {
            assert_eq!(examples["permission"], "map.layers");
            &map
        };
        for args in examples["args"]["accepted"].as_array().unwrap() {
            value(call(&host, session, method, args.clone()).await);
        }
        for args in examples["args"]["refused"].as_array().unwrap() {
            let said = code(call(&host, session, method, args.clone()).await);
            assert_eq!(said, Code::BadArgs, "{method} {args}");
        }
    }
    // The second example leaves what the example answer has.
    let sent = &fixtures["calls"]["map.layer.set"]["args"]["accepted"][1];
    value(set(&host, &travel, sent.clone()).await);
    let mut told = layers(&host, &map).await;
    let promised = &fixtures["calls"]["map.layers"]["replies"]["accepted"][1]["layers"][0];
    told[0]["name"] = promised["name"].clone();
    assert_eq!(&told[0], promised);
}
