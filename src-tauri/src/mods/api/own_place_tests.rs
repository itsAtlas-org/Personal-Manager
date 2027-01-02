// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `places.read`, `places.done` and `places.offer` through the real dispatcher over a real store: the World Map is told the
//! person's own places, nobody else is, and streets aren't streamed to a page that has read one. Every place here
//! is invented.

use std::sync::atomic::Ordering;

use serde_json::{json, Value};

use super::call_fixtures::{call, code, first, page, second, unsigned, value};
use super::grants::{set_decision, Decision};
use super::test_support::TestHost;
use super::{events, who_offers, Code, Host, PageAction, Reply};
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

/// An offer opens PM's own window and keeps nothing: the list is as it was, and the mod learns that and no more.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_offer_opens_pms_window_and_keeps_nothing() {
    let fixtures: Value =
        serde_json::from_str(include_str!("../../../../tests/map-data-fixtures.json")).unwrap();
    let (host, map) = world(&["places.offer", "places.read"]);
    let before = read(&host, &map).await;
    let examples = &fixtures["calls"]["places.offer"];
    assert_eq!(examples["permission"], "places.offer");
    for args in examples["args"]["accepted"].as_array().unwrap() {
        let said = call(&host, &map, "places.offer", args.clone()).await;
        assert_eq!(page(said), (PageAction::PlacesOffer, args.clone()));
    }
    for args in examples["args"]["refused"].as_array().unwrap() {
        let Reply::Error { error } = call(&host, &map, "places.offer", args.clone()).await else {
            panic!("took {args}");
        };
        assert_eq!(error.code, Code::BadArgs, "{args}");
        for leak in ["Home", "office", "48", "12.0", "gym", "region"] {
            assert!(!error.message.contains(leak), "{}", error.message);
        }
    }
    let place = &examples["args"]["accepted"][0]["places"][0];
    let many = json!({ "places": vec![place.clone(); 501] });
    let said = code(call(&host, &map, "places.offer", many).await);
    assert_eq!(said, Code::BadArgs);
    assert_eq!(read(&host, &map).await, before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_mod_of_atlas_that_may_offers_any() {
    let args = json!({
        "places": [{ "name": "Home", "kind": "home", "at": [-12.01, 48.02], "exact": "spot" }]
    });
    for (host, session) in [
        second("acme.map", &["places.offer"]),
        unsigned("acme.map", "first", &["places.offer"]),
        first("atlas.other", &["storage", "places.read"]),
    ] {
        let said = code(call(&host, &session, "places.offer", args.clone()).await);
        assert_eq!(said, Code::NotGranted);
        assert!(who_offers(&host, &session).is_none());
    }
}

/// What was ticked is kept in the name of the mod whose frame asked, by PM's own record, and not once the person has
/// taken its permission away, or closed it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_kept_is_from_the_mod_whose_page_is_open() {
    let (host, map) = world(&["places.offer"]);
    assert_eq!(who_offers(&host, &map), ModId::parse(MAP).ok());
    assert!(who_offers(&host, "nobody").is_none());
    decide(&host, "places.offer", Decision::Denied);
    assert!(who_offers(&host, &map).is_none());
    decide(&host, "places.offer", Decision::Granted);
    assert!(who_offers(&host, &map).is_some());
    host.runtime().close(&map);
    assert!(who_offers(&host, &map).is_none());
}

/// In a vault somebody shares, the list is theirs: who joined it gets none of it on a map, and adds none.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn who_joined_a_shared_vault_is_told_none_and_adds_none() {
    let (host, map) = world(&["places.read", "places.offer"]);
    assert!(read(&host, &map).await["places"].as_array().unwrap().len() > 1);
    host.0.joined.store(true, Ordering::SeqCst);
    assert_eq!(read(&host, &map).await, json!({ "places": [] }));
    assert!(who_offers(&host, &map).is_none());
}
