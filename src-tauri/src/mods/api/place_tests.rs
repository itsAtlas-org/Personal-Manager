// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! People on a map (#1269), end to end through the dispatcher over a real store: what a mod is told of them
//! and what never leaves the address book, that streets aren't streamed to a page that has asked, and PM's
//! half of the contract the mod kit is written against (`tests/map-data-fixtures.json`). Everybody here is
//! invented and planted straight into the tables, since nothing under `mods/` may name the address book;
//! the map and the lists are made up, and the network is scripted.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rusqlite::params;
use serde_json::{json, Value};

use super::call_fixtures::{add_mod, call, code, count, first, page, second, unsigned, value};
use super::test_support::{live_session, TestHost};
use super::*;
use crate::map_data::testing::{gz, serve, serve_lists, square_of, SHEET_URL};
use crate::mods::outbox::testing::{discarding, Recorder};

const MAP: &str = "atlas.world-map";
const ADA: &str = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const BEA: &str = "1b2c3d4e5f60718293a4b5c6d7e8f90a";
const HOME: &str = "1 Example Road, Leeds ZL6 1DR, UK";
/// Nearer than town level, and as near as that goes.
const STREET: (u32, u32, u32) = (11, 1001, 700);
const TOWN: (u32, u32, u32) = (10, 500, 350);

fn world() -> (TestHost, String) {
    let (host, session) = first(MAP, &["map.tiles", "people.places"]);
    serve(host.map().net(), gz(&square_of(100)));
    (host, session)
}

fn person(host: &TestHost, uid: &str, name: &str) -> i64 {
    host.sql(|c| {
        c.execute(
            "INSERT INTO people(uid, display_name) VALUES (?1, ?2)",
            [uid, name],
        )
        .unwrap();
        c.last_insert_rowid()
    })
}

/// A detail of somebody's, whatever kind it is.
fn row(host: &TestHost, person: i64, kind: &str, label: &str, value: &str, since: Option<&str>) {
    host.sql(|c| {
        c.execute(
            "INSERT INTO person_details(person_id, kind, label, value, from_date) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![person, kind, label, value, since],
        )
        .unwrap();
    });
}

fn ada_at_home(host: &TestHost) -> i64 {
    let ada = person(host, ADA, "Ada Example");
    row(host, ada, "address", "Home", HOME, None);
    ada
}

async fn places(host: &TestHost, session: &str) -> Value {
    value(call(host, session, "people.places", json!({})).await)
}

async fn tile(host: &TestHost, session: &str, (z, x, y): (u32, u32, u32)) -> Reply {
    call(host, session, "map.tile", json!({"z": z, "x": x, "y": y})).await
}

/// The squares the site was asked for, by how near they are.
fn asked(host: &TestHost) -> Vec<String> {
    let seen = host.map().net().seen().into_iter().map(|s| s.url);
    seen.filter(|url| url != SHEET_URL)
        .map(|url| url.split('/').nth(5).unwrap().to_owned())
        .collect()
}

fn is_held(reply: Reply) -> bool {
    matches!(reply, Reply::Value { value } if value == json!({"status": "held"}))
}

// ---- who may ask, and what they are told -----------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_but_a_first_party_mod_with_the_permission_is_told_of_anybody() {
    for (host, session) in [
        second("acme.map", &["people.places"]),
        unsigned("acme.map", "first", &["people.places"]),
        first("atlas.other", &["map.tiles", "storage"]),
        // One that could take it further, whatever its row says it was granted.
        first("atlas.leaky", &["people.places", "internet"]),
        first("atlas.linker", &["people.places", "links"]),
    ] {
        ada_at_home(&host);
        for (method, args) in [
            ("people.places", json!({})),
            ("people.done", json!({})),
            ("ui.openPerson", json!({"person": ADA})),
        ] {
            let said = code(call(&host, &session, method, args).await);
            assert_eq!(said, Code::NotGranted, "{method}");
        }
    }
}

/// Everything PM holds of somebody that isn't an address or where they are now is planted, and looked for
/// in the whole of the answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_else_of_a_person_is_in_an_answer() {
    let (host, session) = world();
    let ada = ada_at_home(&host);
    row(
        &host,
        ada,
        "location",
        "Travelling",
        "Lisbon",
        Some("2026-03"),
    );
    for kind in [
        "email",
        "phone",
        "web",
        "work",
        "school",
        "nickname",
        "former_name",
        "date",
        "relation",
        "custom",
        "to_you",
        "a kind of a later PM",
    ] {
        row(
            &host,
            ada,
            kind,
            "planted label",
            "planted@example.org",
            None,
        );
    }
    host.sql(|c| {
        c.execute(
            "UPDATE people SET notes = 'planted note', birthday = '1990-02-03', met_where = 'planted', \
             given_name = 'planted', family_name = 'planted', search_key = 'planted', sort_key = 'planted', \
             merged_uids = '[\"planted\"]' WHERE id = ?1",
            [ada],
        )
        .unwrap();
        c.execute(
            "UPDATE person_details SET value_key = 'planted', to_date = NULL",
            [],
        )
        .unwrap();
    });
    let said = places(&host, &session).await;
    let text = said.to_string();
    for word in ["planted", "1990", "example.org", "birthday", "note"] {
        assert!(!text.contains(word), "{word} in the answer");
    }
    let fields =
        |v: &Value| -> BTreeSet<String> { v.as_object().unwrap().keys().cloned().collect() };
    let promised = &fixtures()["calls"]["people.places"]["replies"]["accepted"][1];
    assert_eq!(fields(&said), fields(promised));
    let rows = said["places"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    for row in rows {
        assert_eq!(fields(row), fields(&promised["places"][0]));
        assert_eq!(row["person"], json!(ADA));
        assert_eq!(row["name"], json!("Ada Example"));
    }
    assert_eq!(rows[0]["kind"], json!("address"));
    assert_eq!(rows[0]["label"], json!("Home"));
    assert_eq!(rows[0]["text"], json!(HOME));
    assert_eq!(rows[0]["since"], Value::Null);
    assert_eq!(rows[1]["kind"], json!("now"));
    assert_eq!(rows[1]["since"], json!("2026-03"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn somebody_in_trash_is_never_told_of_and_somebody_deleted_is_gone_from_the_next_answer() {
    let (host, session) = world();
    ada_at_home(&host);
    let bea = person(&host, BEA, "Bea Example");
    row(&host, bea, "address", "", "Paris", None);
    let people = |said: Value| -> Vec<Value> {
        let rows = said["places"].as_array().unwrap();
        rows.iter().map(|row| row["person"].clone()).collect()
    };
    assert_eq!(people(places(&host, &session).await), [ADA, BEA]);
    host.sql(|c| {
        c.execute(
            "UPDATE people SET trashed_at = '2026-12-26T10:00:00Z' WHERE uid = ?1",
            [ADA],
        )
        .unwrap()
    });
    assert_eq!(people(places(&host, &session).await), [BEA]);
    // By the cursor of a page they were on, too.
    let after = json!({"cursor": format!("{ADA}.1")});
    let next = value(call(&host, &session, "people.places", after).await);
    assert_eq!(people(next), [BEA]);
    host.sql(|c| {
        c.execute("DELETE FROM people WHERE uid = ?1", [BEA])
            .unwrap()
    });
    assert!(people(places(&host, &session).await).is_empty());
}

/// Where somebody is is worked out for each answer and written down nowhere.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_address_is_placed_by_the_lists_that_are_here_and_nothing_is_kept_of_it() {
    let (host, session) = world();
    ada_at_home(&host);
    let said = places(&host, &session).await;
    assert_eq!(said["places"][0]["position"], Value::Null);
    assert_eq!(said["places"][0]["needs"], json!("GB"));
    assert_eq!(host.map().net().looked_up().len(), 0, "nobody was asked");

    serve_lists(host.map().net());
    host.map().fetch_list("GB").await.unwrap();
    let before = host.map().net().looked_up().len();
    let everything = |c: &rusqlite::Connection| {
        c.query_row(
            "SELECT group_concat(quote(place) || quote(value) || quote(parts)) FROM person_details",
            [],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    let was = host.sql(everything);
    let changes = host.sql(|c| c.total_changes());
    let said = places(&host, &session).await;
    assert_eq!(
        said["places"][0]["position"],
        json!({"lat": 53.81, "lon": -1.57, "precision": "postcode"})
    );
    assert_eq!(said["places"][0]["needs"], Value::Null);
    assert_eq!(host.map().net().looked_up().len(), before);
    assert_eq!(host.sql(everything), was);
    assert_eq!(
        host.sql(|c| c.total_changes()),
        changes,
        "nothing was written"
    );
    // The address is edited, and the next answer is about the new one.
    host.sql(|c| {
        c.execute(
            "UPDATE person_details SET value = 'Newport ZN1 1AA, UK'",
            [],
        )
        .unwrap()
    });
    let said = places(&host, &session).await;
    assert_eq!(said["places"][0]["position"]["lat"], json!(51.58));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_full_page_says_where_the_next_begins() {
    let (host, session) = world();
    host.sql(|c| {
        for n in 0..501 {
            let uid = format!("{n:032x}");
            c.execute(
                "INSERT INTO people(uid, display_name) VALUES (?1, 'Somebody')",
                [&uid],
            )
            .unwrap();
            c.execute(
                "INSERT INTO person_details(person_id, kind, label, value) \
                 VALUES (?1, 'address', '', 'Leeds')",
                [c.last_insert_rowid()],
            )
            .unwrap();
        }
    });
    let page = places(&host, &session).await;
    assert_eq!(page["places"].as_array().unwrap().len(), 500);
    let after = json!({"cursor": page["next"]});
    let last = value(call(&host, &session, "people.places", after).await);
    assert_eq!(last["places"].as_array().unwrap().len(), 1);
    assert_eq!(last["next"], Value::Null);
    assert_eq!(last["places"][0]["person"], json!(format!("{:032x}", 500)));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_call_that_is_over_by_the_time_the_people_would_be_read_reads_none() {
    let (host, session) = world();
    ada_at_home(&host);
    let s = session.clone();
    host.hook(move |h, point| {
        if point == Point::BeforeData {
            h.runtime().close(&s);
        }
    });
    let said = code(call(&host, &session, "people.places", json!({})).await);
    assert_eq!(said, Code::SessionEnded);
    let (host, session) = world();
    ada_at_home(&host);
    host.0.locked.store(true, Ordering::SeqCst);
    let said = code(call(&host, &session, "people.places", json!({})).await);
    assert_eq!(said, Code::Locked);
}

/// No refusal says a word of what was sent: it could be an address as easily as a mistake.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_repeats_nothing() {
    let (host, session) = world();
    for (method, args) in [
        ("people.places", json!({"cursor": "1 Example Road"})),
        ("people.places", json!({"Example Road": 1})),
        ("people.places", json!(["Example"])),
        ("ui.openPerson", json!({"person": "Ada Example"})),
        ("ui.openPerson", json!({"person": ADA, "Example": 1})),
        ("ui.openPerson", json!([ADA])),
    ] {
        let said = super::call_fixtures::error(call(&host, &session, method, args.clone()).await);
        assert_eq!(said.code, Code::BadArgs, "{method} {args}");
        let text = format!("{said:?}");
        assert!(!text.contains("Example") && !text.contains(ADA), "{text}");
    }
}

// ---- how near PM streams to a page that shows people -----------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn once_a_page_asked_for_people_no_street_is_asked_of_the_site() {
    let (host, session) = world();
    host.map().set_streaming(true).unwrap();
    let near = |status: Value| status["streamMaxZoom"].clone();
    let status = || async { value(call(&host, &session, "map.status", json!({})).await) };
    assert!(matches!(
        tile(&host, &session, STREET).await,
        Reply::Binary { .. }
    ));
    assert_eq!(near(status().await), json!(14));
    assert_eq!(events::flush_map_changed(&host).sent, 0);
    places(&host, &session).await;
    assert_eq!(near(status().await), json!(10));
    assert_eq!(events::flush_map_changed(&host).sent, 1, "it is told so");
    places(&host, &session).await;
    assert_eq!(events::flush_map_changed(&host).sent, 0, "once");
    for z in 11..=14 {
        assert!(is_held(tile(&host, &session, (z, 3, 3)).await), "{z}");
    }
    assert!(matches!(
        tile(&host, &session, TOWN).await,
        Reply::Binary { .. }
    ));
    // What is on this computer already asks nobody, so it is answered.
    assert!(matches!(
        tile(&host, &session, STREET).await,
        Reply::Binary { .. }
    ));
    assert_eq!(asked(&host), ["11", "10"]);
    // A page opened again goes back to where it was, which can be somebody's street, before it has asked for
    // anyone.
    let again = live_session(&host, MAP, discarding());
    assert!(is_held(tile(&host, &again, (12, 3, 3)).await));
    let status = value(call(&host, &again, "map.status", json!({})).await);
    assert_eq!(near(status), json!(10));
    // Another mod's shows nobody.
    let other = add_mod(&host, "atlas.atlas", true, "first", &["map.tiles"], &[]);
    assert!(!is_held(tile(&host, &other, (12, 3, 3)).await));
}

fn kept_marks(host: &TestHost) -> i64 {
    count(
        host,
        "SELECT count(*) FROM mod_kv WHERE key = 'pm:shows-people'",
    )
}

/// The page says it shows nobody any more: streets again, for it and for the next one opened, until it asks
/// for people again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_that_shows_nobody_any_more_says_so_and_may_have_streets_again() {
    let (host, session) = world();
    host.map().set_streaming(true).unwrap();
    places(&host, &session).await;
    events::flush_map_changed(&host);
    assert_eq!(kept_marks(&host), 1);
    let done = || async { value(call(&host, &session, "people.done", json!({})).await) };
    assert_eq!(done().await, json!({"done": true}));
    assert_eq!(kept_marks(&host), 0);
    assert_eq!(events::flush_map_changed(&host).sent, 1, "it is told so");
    let status = value(call(&host, &session, "map.status", json!({})).await);
    assert_eq!(status["streamMaxZoom"], json!(14));
    assert!(!is_held(tile(&host, &session, STREET).await));
    let again = live_session(&host, MAP, discarding());
    assert!(!is_held(tile(&host, &again, (12, 1, 1)).await));
    // Said twice, it changes nothing.
    done().await;
    assert_eq!(events::flush_map_changed(&host).sent, 0);
    places(&host, &session).await;
    assert_eq!(kept_marks(&host), 1);
    assert!(is_held(tile(&host, &session, (12, 2, 2)).await));
}

/// One `people.done` that comes while people are being read doesn't leave the page unmarked with them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_done_in_the_middle_of_an_ask_leaves_the_page_marked() {
    let (host, session) = world();
    host.map().set_streaming(true).unwrap();
    ada_at_home(&host);
    let s = session.clone();
    host.hook(move |h, point| {
        if point == Point::BeforeData {
            let ticket = h.runtime().begin_call(&s).unwrap();
            h.runtime().note_shows_people(&ticket, false).unwrap();
        }
    });
    let said = places(&host, &session).await;
    assert_eq!(said["places"].as_array().unwrap().len(), 1);
    host.hook(|_, _| {});
    assert!(is_held(tile(&host, &session, STREET).await));
}

/// A mark that can't be written down is no mark for the next page, so nobody is told of.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_is_told_of_when_the_mark_cant_be_written() {
    let (host, session) = world();
    host.map().set_streaming(true).unwrap();
    ada_at_home(&host);
    host.sql(|c| {
        c.execute_batch(
            "CREATE TRIGGER full BEFORE INSERT ON mod_kv BEGIN SELECT RAISE(ABORT, 'full'); END;",
        )
        .unwrap();
    });
    let said = super::call_fixtures::error(call(&host, &session, "people.places", json!({})).await);
    assert_eq!(said.code, Code::Internal);
    assert!(is_held(tile(&host, &session, STREET).await), "this page is");
}

/// The mark is no mod's to read, to write or to clear, and it goes with the permission and with the mod.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_kept_mark_goes_with_the_permission_and_with_the_mod() {
    let (host, session) = first(MAP, &["storage", "map.tiles", "people.places"]);
    places(&host, &session).await;
    for (method, args) in [
        ("storage.get", json!({"key": "pm:shows-people"})),
        (
            "storage.set",
            json!({"key": "pm:shows-people", "value": null, "expectedRevision": 1}),
        ),
    ] {
        let said = code(call(&host, &session, method, args).await);
        assert_eq!(said, Code::BadArgs, "{method}");
    }
    let map = crate::mods::ids::ModId::parse(MAP).unwrap();
    let decide = |permission: &str| {
        host.sql(|c| grants::set_decision(c, &map, permission, grants::Decision::Denied, true))
            .unwrap();
    };
    decide("map.tiles");
    assert_eq!(kept_marks(&host), 1, "that one says nothing of people");
    decide("people.places");
    assert_eq!(kept_marks(&host), 0);
    // This page may still know where somebody lives, and stays as it is.
    let ticket = host.runtime().begin_call(&session).unwrap();
    assert!(*host.runtime().shows_people(&ticket).unwrap().borrow());
    host.sql(|c| {
        c.execute("UPDATE mod_grants SET decision = 'granted'", [])
            .unwrap()
    });
    places(&host, &session).await;
    assert_eq!(kept_marks(&host), 1);
    host.sql(|c| c.execute("DELETE FROM mods WHERE id = ?1", [MAP]).unwrap());
    assert_eq!(kept_marks(&host), 0);
}

/// An area's name goes to files anyone who can open them reads, so one a mod that shows people gives isn't
/// taken: it could be somebody's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_name_of_an_area_isnt_taken_from_a_mod_that_shows_people() {
    let (host, session) = world();
    let bounds = json!([-12.03, 47.98, -11.97, 48.02]);
    let ask = json!({"area": {"bounds": bounds, "name": "Ada's house"}});
    let open = |session: &str| {
        let (host, session, ask) = (host.clone(), session.to_owned(), ask.clone());
        async move { page(call(&host, &session, "ui.openMapData", ask).await).1 }
    };
    let other = live_session(&host, MAP, discarding());
    assert_eq!(open(&session).await, ask);
    places(&host, &session).await;
    let without = json!({"area": {"bounds": bounds, "name": null, "showsPeople": true}});
    assert_eq!(open(&session).await, without);
    assert_eq!(open(&other).await, without, "its mod's other page did");
    // Also where the person lets streets be streamed: the name is theirs to write.
    host.map().set_streets(true).unwrap();
    assert_eq!(open(&session).await, without);
    value(call(&host, &session, "people.done", json!({})).await);
    assert_eq!(open(&session).await, ask);
}

/// The mark stands however the call ends: by a lock, by a permission taken away, or with nobody to tell of.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mark_is_set_before_anybody_is_read_and_stays() {
    let (host, session) = world();
    host.map().set_streaming(true).unwrap();
    let seen = Arc::new(AtomicUsize::new(0));
    let (count, s) = (Arc::clone(&seen), session.clone());
    host.hook(move |h, point| {
        if point == Point::BeforeData {
            let ticket = h.runtime().begin_call(&s).unwrap();
            assert!(
                *h.runtime().shows_people(&ticket).unwrap().borrow(),
                "marked before the store is looked in"
            );
            count.fetch_add(1, Ordering::SeqCst);
            h.sql(|c| {
                c.execute(
                    "UPDATE mod_grants SET decision = 'denied' WHERE permission = 'people.places'",
                    [],
                )
            })
            .unwrap();
        }
    });
    let said = code(call(&host, &session, "people.places", json!({})).await);
    assert_eq!(said, Code::NotGranted);
    assert_eq!(seen.load(Ordering::SeqCst), 1);
    host.hook(|_, _| {});
    // The app's lock moves every session on, and forgets nothing of this.
    host.runtime().bump_all();
    assert!(is_held(tile(&host, &session, STREET).await));
    assert!(asked(&host).is_empty());
    // A call that is refused for its arguments was told of nobody, and marks nothing.
    let other = live_session(&host, MAP, discarding());
    host.sql(|c| c.execute("UPDATE mod_grants SET decision = 'granted'", []))
        .unwrap();
    let bad = json!({"cursor": "none of PM's"});
    assert_eq!(
        code(call(&host, &other, "people.places", bad).await),
        Code::BadArgs
    );
    assert!(!is_held(tile(&host, &other, STREET).await));
}

/// The race: squares asked for before the people were, still waiting for their turn or for the site when
/// the page is marked. None goes out after, and the page is handed none of them.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_street_on_its_way_when_the_page_asks_for_people_is_dropped() {
    let (host, session) = world();
    host.map().set_streaming(true).unwrap();
    tile(&host, &session, (0, 0, 0)).await;
    // Long enough that a busy machine is still far from it when the streets are dropped.
    host.map().net().send_takes(Duration::from_secs(3));
    let ask = |z: u32, x: u32| {
        let (host, session) = (host.clone(), session.clone());
        tokio::spawn(async move { tile(&host, &session, (z, x, 0)).await })
    };
    // Six on the wire, three in line behind them, and a town that may go on.
    let streets: Vec<_> = (0..9).map(|x| ask(14, x)).collect();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let town = ask(10, 1);
    let before = asked(&host).len();
    assert_eq!(before, 1 + 6);
    let began = std::time::Instant::now();
    places(&host, &session).await;
    for street in streets {
        assert!(is_held(street.await.unwrap()));
    }
    assert!(
        began.elapsed() < Duration::from_millis(1500),
        "not waited out"
    );
    assert!(matches!(town.await.unwrap(), Reply::Binary { .. }));
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(asked(&host)[before..], ["10"], "no street went out after");
}

/// Two pages wait for one street, and one of them asks for people: the other, which knows of nobody, still
/// gets it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn another_page_that_waits_for_the_same_street_still_gets_it() {
    let (host, session) = world();
    host.map().set_streaming(true).unwrap();
    let other = add_mod(&host, "atlas.atlas", true, "first", &["map.tiles"], &[]);
    tile(&host, &session, (0, 0, 0)).await;
    host.map().net().send_takes(Duration::from_millis(500));
    let ask = |session: &str| {
        let (host, session) = (host.clone(), session.to_owned());
        tokio::spawn(async move { tile(&host, &session, STREET).await })
    };
    let (mine, theirs) = (ask(&session), ask(&other));
    tokio::time::sleep(Duration::from_millis(200)).await;
    places(&host, &session).await;
    assert!(is_held(mine.await.unwrap()));
    assert!(matches!(theirs.await.unwrap(), Reply::Binary { .. }));
}

/// The person's own switch, in PM's window: streets too, and back to town level at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_person_may_let_streets_be_streamed_and_take_that_back() {
    let (host, session) = world();
    host.map().set_streaming(true).unwrap();
    places(&host, &session).await;
    host.map().set_streets(true).unwrap();
    let status = value(call(&host, &session, "map.status", json!({})).await);
    assert_eq!(status["streamMaxZoom"], json!(14));
    assert!(!is_held(tile(&host, &session, STREET).await));
    host.map().net().send_takes(Duration::from_millis(700));
    let waiting = {
        let (host, session) = (host.clone(), session.clone());
        tokio::spawn(async move { tile(&host, &session, (14, 7, 7)).await })
    };
    tokio::time::sleep(Duration::from_millis(200)).await;
    host.map().set_streets(false).unwrap();
    assert!(is_held(waiting.await.unwrap()));
    // With streaming off it is simply not here, whoever is shown.
    host.map().set_streaming(false).unwrap();
    let off = value(tile(&host, &session, (14, 8, 8)).await);
    assert_eq!(off, json!({"status": "unavailable"}));
}

// ---- people.changed ---------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_is_told_to_who_may_know_and_says_nothing_of_whose() {
    let (host, _session) = world();
    add_mod(&host, "atlas.atlas", true, "first", &["map.tiles"], &[]);
    assert_eq!(events::flush_people_changed(&host).sent, 0);
    events::people_changed(&host);
    assert_eq!(events::flush_people_changed(&host).sent, 1);
    let row = table::event_row(table::ROWS, "people.changed", MOD_API_VERSION).unwrap();
    let example = &fixtures()["events"]["people.changed"];
    assert_eq!(json!(row.permission), example["permission"]);
    assert_eq!(example["payload"], json!({}));
}

/// The one place the app says the address book changed is the one that tells the mods, and it can't tell
/// them more.
#[test]
fn the_address_books_one_announcement_tells_the_mods() {
    let people = include_str!("../../people/mod.rs");
    let from = people.find("pub fn announce_changed").unwrap();
    let body = &people[from..from + people[from..].find("\n}\n").unwrap()];
    assert!(body.contains("events::app_people_changed(app);"));
    let events = include_str!("events.rs");
    let from = events.find("fn flush_people_changed").unwrap();
    let body = &events[from..from + events[from..].find("\n}\n").unwrap()];
    assert!(body.contains("Ok(vec![json!({})])"));
}

// ---- PM's half of the contract ------------------------------------------------------------------------

fn fixtures() -> Value {
    serde_json::from_str(include_str!("../../../../tests/map-data-fixtures.json")).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pm_takes_and_refuses_the_arguments_the_contract_shows_from_the_permission_it_names() {
    let fixtures = fixtures();
    for method in ["people.places", "people.done", "ui.openPerson"] {
        let examples = &fixtures["calls"][method];
        let row = table::ROWS.iter().find(|r| r.name == method).unwrap();
        assert_eq!(json!(row.permission), examples["permission"], "{method}");
        let of = |which: &str| examples["args"][which].as_array().unwrap().clone();
        assert!(!of("accepted").is_empty() && !of("refused").is_empty());
        let (host, session) = world();
        for args in of("accepted") {
            let said = call(&host, &session, method, args.clone()).await;
            assert!(!matches!(said, Reply::Error { .. }), "{method} {args}");
            if method == "people.done" {
                assert_eq!(value(said), examples["replies"]["accepted"][0]);
            }
        }
        for args in of("refused") {
            let said = code(call(&host, &session, method, args.clone()).await);
            assert_eq!(said, Code::BadArgs, "{method} {args}");
        }
    }
    // As many as `a_full_page_says_where_the_next_begins` counts: this file may not name the constant.
    assert_eq!(fixtures["limits"]["placesPerPage"], json!(500));
}

/// What `map.showPlace` says is what the contract shows, whatever else the page sent, and it says it to the
/// one frame of the tab that opened.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_place_to_show_goes_to_one_frame_as_its_three_keys() {
    let example = &fixtures()["events"]["map.showPlace"];
    let row = table::event_row(table::ROWS, "map.showPlace", MOD_API_VERSION).unwrap();
    assert_eq!(json!(row.permission), example["permission"]);
    let (host, _session) = world();
    let (heard, other) = (Recorder::default(), Recorder::default());
    let session = live_session(&host, MAP, heard.outbox());
    live_session(&host, MAP, other.outbox());
    let accepted = example["accepted"].as_array().unwrap();
    for place in accepted {
        assert_eq!(show_place(&host, &session, place).sent, 1, "{place}");
    }
    assert_eq!(&heard.payloads("map.showPlace"), accepted);
    assert!(
        other.all().is_empty(),
        "another tab of the same mod isn't told"
    );
    // Nothing the page could post adds a word to it.
    let mut more: Vec<Value> = example["refused"].as_array().unwrap().clone();
    for (key, value) in [
        ("name", json!("Ada Example")),
        ("text", json!(HOME)),
        ("position", json!({"lat": 53.8, "lon": -1.5})),
    ] {
        let mut place = accepted[0].clone();
        place[key] = value;
        more.push(place);
    }
    for id in [
        "0",
        "-1",
        "+1",
        "01",
        "1.0",
        "1e3",
        " 1",
        "home-1",
        "9223372036854775808",
    ] {
        let mut place = accepted[0].clone();
        place["id"] = json!(id);
        more.push(place);
    }
    more.push(json!({"person": ADA.to_uppercase(), "kind": "address", "id": "1"}));
    for place in more {
        assert_eq!(
            show_place(&host, &session, &place),
            Default::default(),
            "{place}"
        );
    }
    assert_eq!(heard.all().len(), accepted.len());
    assert_eq!(show_place(&host, "nobody's", &accepted[0]).sent, 0);
}

/// Who may not know where people are isn't told that somebody's place was pressed either; nor is anybody
/// behind the app lock, or a mod that was paused meanwhile.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_place_to_show_is_told_only_to_a_mod_that_may_know_and_runs() {
    let place = json!({"person": ADA, "kind": "address", "id": "1"});
    for (host, _) in [
        second("acme.map", &["people.places"]),
        unsigned("acme.map", "first", &["people.places"]),
        first("acme.map", &["map.tiles", "storage"]),
        first("acme.map", &["people.places", "internet"]),
    ] {
        let heard = Recorder::default();
        let session = live_session(&host, "acme.map", heard.outbox());
        assert_eq!(show_place(&host, &session, &place).sent, 0);
        assert!(heard.all().is_empty());
    }
    let (host, _) = world();
    let heard = Recorder::default();
    let session = live_session(&host, MAP, heard.outbox());
    host.0.locked.store(true, Ordering::SeqCst);
    assert_eq!(show_place(&host, &session, &place).refused, 1);
    host.0.locked.store(false, Ordering::SeqCst);
    host.sql(|c| c.execute("UPDATE mods SET state = 'paused'", []))
        .unwrap();
    assert_eq!(show_place(&host, &session, &place).refused, 1);
    assert!(heard.all().is_empty());
}

/// The page opens PM's own tab, on a uid and on nothing else a mod could say.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn opening_somebody_hands_the_page_their_uid_whether_or_not_they_are_still_there() {
    let (host, session) = world();
    let said = call(&host, &session, "ui.openPerson", json!({"person": BEA})).await;
    assert_eq!(
        page(said),
        (PageAction::UiOpenPerson, json!({"person": BEA}))
    );
}
