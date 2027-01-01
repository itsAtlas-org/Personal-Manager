// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `places.read` and `places.done` through the real dispatcher over a real store: the World Map is told the
//! person's own places, nobody else is, and streets aren't streamed to a page that has read one. Every place here
//! is invented.

use serde_json::{json, Value};

use super::call_fixtures::{call, code, first, second, unsigned, value};
use super::grants::{set_decision, Decision};
use super::test_support::TestHost;
use super::{events, Code, Host, Reply};
use crate::map_data::testing::{gz, serve, square_of};
use crate::mods::ids::ModId;
use crate::your_places::{add, Exact, Kind, Whereabouts, BY_HAND};

const MAP: &str = "atlas.world-map";
const STREET: (u32, u32, u32) = (11, 1001, 700);

/// The map, with a home, an office and a town on the person's list.
fn world(may: &'static [&'static str]) -> (TestHost, String) {
    let (host, map) = first(MAP, may);
    serve(host.map().net(), gz(&square_of(100)));
    host.map().set_streaming(true).unwrap();
    host.sql(|conn| {
        for (name, kind, lat, lon, exact) in [
            ("Grandma's town", Kind::Other, 38.72, -9.13, Exact::Town),
            ("Home", Kind::Home, 48.02, -12.01, Exact::Spot),
            ("The office", Kind::Work, 48.0, -12.02, Exact::Postcode),
        ] {
            add(conn, name, kind, Whereabouts { lat, lon, exact }, BY_HAND).unwrap();
        }
    });
    (host, map)
}

async fn read(host: &TestHost, session: &str) -> Value {
    value(call(host, session, "places.read", json!({})).await)
}

/// Whether a square is held, the `n`th from the first: one that came once is kept, and never held again.
async fn is_held(host: &TestHost, session: &str, n: u32) -> bool {
    let (z, x, y) = (STREET.0, STREET.1 + n, STREET.2);
    let reply = call(host, session, "map.tile", json!({"z": z, "x": x, "y": y})).await;
    matches!(reply, Reply::Value { value } if value == json!({"status": "held"}))
}

fn marks(host: &TestHost) -> i64 {
    host.sql(|conn| {
        conn.query_row(
            "SELECT count(*) FROM mod_kv WHERE mod_id = ?1 AND key = 'pm:shows-people'",
            [MAP],
            |r| r.get(0),
        )
        .unwrap()
    })
}

fn decide(host: &TestHost, permission: &str, decision: Decision) {
    let id = ModId::parse(MAP).unwrap();
    host.sql(|c| set_decision(c, &id, permission, decision, true).unwrap());
}

/// PM's half of the contract, by the kit's own example, and no more than that: not who offered one, not when.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_map_is_told_the_places_as_the_kit_promises_them() {
    let fixtures: Value =
        serde_json::from_str(include_str!("../../../../tests/map-data-fixtures.json")).unwrap();
    let (host, map) = world(&["map.tiles", "places.read"]);
    let promised = &fixtures["calls"]["places.read"]["replies"]["accepted"][1];
    let mut told = read(&host, &map).await;
    for (place, like) in (told["places"].as_array_mut().unwrap().iter_mut())
        .zip(promised["places"].as_array().unwrap())
    {
        assert!(place["id"].as_str().is_some_and(|id| !id.is_empty()));
        place["id"] = like["id"].clone();
    }
    assert_eq!(&told, promised);
    for method in ["places.read", "places.done"] {
        let examples = &fixtures["calls"][method];
        assert_eq!(examples["permission"], "places.read");
        for args in examples["args"]["refused"].as_array().unwrap() {
            let said = code(call(&host, &map, method, args.clone()).await);
            assert_eq!(said, Code::BadArgs, "{method} {args}");
        }
    }
    // One the person hasn't said yes to isn't theirs yet.
    host.sql(|c| {
        c.execute(
            "UPDATE own_places SET confirmed = 0 WHERE kind <> 'home'",
            [],
        )
    })
    .unwrap();
    assert_eq!(
        read(&host, &map).await["places"].as_array().unwrap().len(),
        1
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_else_is_told_one() {
    for (host, session) in [
        second("acme.map", &["places.read"]),
        unsigned("acme.map", "first", &["places.read"]),
        first("atlas.other", &["map.tiles", "map.layers", "people.places"]),
        first("atlas.travel", &["storage", "map.share"]),
        // Whoever can send something anywhere loses it, as with the people's homes.
        first("atlas.leaky", &["places.read", "internet"]),
    ] {
        for method in ["places.read", "places.done"] {
            let said = code(call(&host, &session, method, json!({})).await);
            assert_eq!(said, Code::NotGranted, "{method}");
        }
    }
}

/// A page that read them is streamed towns only, until it says that it shows none any more, also once it is opened
/// again; and taking the permission away ends it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn streets_are_held_back_while_the_places_are_on_the_map() {
    let (host, map) = world(&["map.tiles", "places.read", "map.layers"]);
    assert!(!is_held(&host, &map, 0).await);
    read(&host, &map).await;
    assert!(is_held(&host, &map, 1).await);
    assert_eq!(marks(&host), 1);
    let done = value(call(&host, &map, "places.done", json!({})).await);
    assert_eq!(done, json!({"done": true}));
    assert!(!is_held(&host, &map, 1).await);
    assert_eq!(marks(&host), 0);

    read(&host, &map).await;
    // It may still show the layers, so the mark is the page's to take away.
    decide(&host, "places.read", Decision::Denied);
    assert_eq!(marks(&host), 1);
    decide(&host, "map.layers", Decision::Denied);
    assert_eq!(marks(&host), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_map_hears_that_the_list_changed_and_not_what() {
    let (host, _map) = world(&["map.tiles", "places.read"]);
    assert_eq!(events::flush_places_changed(&host).sent, 0);
    for _ in 0..3 {
        events::places_changed(&host);
    }
    assert_eq!(events::flush_places_changed(&host).sent, 1);
    decide(&host, "places.read", Decision::Denied);
    events::places_changed(&host);
    assert_eq!(events::flush_places_changed(&host).sent, 0);
}
