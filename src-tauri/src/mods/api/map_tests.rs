// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The map's three calls end to end through the dispatcher, over a real store, a real cache file and a
//! scripted network counted at its edge: nothing asked of anyone before the person says so, nothing kept
//! or answered for a call that is over, and PM's half of the contract the mod kit is written against
//! (`tests/map-data-fixtures.json`; the kit's half is `mapDataContract.test.ts`). The squares are made up.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::call_fixtures::{
    add_mod, call, code, error, first, frame, page, second, unsigned, value,
};
use super::test_support::{live_session, TestHost};
use super::*;
use crate::map_data::grid::Bounds;
use crate::map_data::testing::{gz, serve, sheet, square_of, SHEET_URL, TOWN};
use crate::map_data::Place;
use crate::mods::netfetch::fake::reply as hop_reply;
use crate::mods::netfetch::FetchError;
use crate::mods::outbox::testing::discarding;

const MAP: &str = "atlas.world-map";
/// A square whose numbers are easy to look for in a sentence.
const SOMEWHERE: (u32, u32, u32) = (14, 8001, 5002);

fn tile((z, x, y): (u32, u32, u32)) -> Value {
    json!({"z": z, "x": x, "y": y})
}

/// World Map in a live session, with the made-up site answering, streaming off.
fn world() -> (TestHost, String) {
    let (host, session) = first(MAP, &["map.tiles"]);
    serve(host.map().net(), gz(&square_of(100)));
    (host, session)
}

fn streaming() -> (TestHost, String) {
    let (host, session) = world();
    host.map().set_streaming(true).unwrap();
    (host, session)
}

/// How many requests went out: for the site's description, and for squares.
fn sent(host: &TestHost) -> (usize, usize) {
    let seen = host.map().net().seen();
    let sheets = seen.iter().filter(|s| s.url == SHEET_URL).count();
    (sheets, seen.len() - sheets)
}

fn looked_up(host: &TestHost) -> usize {
    host.map().net().looked_up().len()
}

async fn ask(host: &TestHost, session: &str, square: (u32, u32, u32)) -> Reply {
    call(host, session, "map.tile", tile(square)).await
}

/// A square's bytes, its header checked the way the page checks it.
fn bytes(reply: Reply) -> Vec<u8> {
    let Reply::Binary { bytes } = reply else {
        panic!("not a square: {reply:?}");
    };
    let word = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap());
    assert_eq!(
        (word(0), word(4) as usize, word(8), word(12)),
        (2, bytes.len() - 16, 0, 0)
    );
    bytes[16..].to_vec()
}

// ---- nothing before the switch ----------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_is_asked_of_the_network_before_the_person_turns_streaming_on() {
    let (host, session) = world();
    let status = value(call(&host, &session, "map.status", json!({})).await);
    assert_eq!(status["streaming"], json!(false));
    page(call(&host, &session, "ui.openMapData", json!({})).await);
    for square in [(0, 0, 0), SOMEWHERE] {
        let said = value(ask(&host, &session, square).await);
        assert_eq!(said, json!({"status": "unavailable"}));
    }
    assert_eq!((sent(&host), looked_up(&host)), ((0, 0), 0));
    host.map().set_streaming(true).unwrap();
    let status = value(call(&host, &session, "map.status", json!({})).await);
    assert_eq!(status["streaming"], json!(true));
    assert_eq!(looked_up(&host), 0, "asking about it is not looking at it");
    assert_eq!(bytes(ask(&host, &session, SOMEWHERE).await), square_of(100));
    assert_eq!(sent(&host), (1, 1));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_but_a_first_party_mod_with_the_permission_reaches_the_map() {
    for (host, session) in [
        second("acme.map", &["map.tiles"]),
        unsigned("acme.map", "first", &["map.tiles"]),
        first("atlas.other", &["storage"]),
    ] {
        serve(host.map().net(), square_of(5));
        host.map().set_streaming(true).unwrap();
        for (method, args) in [
            ("map.status", json!({})),
            ("map.tile", tile((0, 0, 0))),
            ("ui.openMapData", json!({})),
        ] {
            let said = code(call(&host, &session, method, args).await);
            assert_eq!(said, Code::NotGranted, "{method}");
        }
        assert_eq!(looked_up(&host), 0);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_locked_pm_answers_nothing_and_asks_nothing() {
    let (host, session) = streaming();
    assert_eq!(bytes(ask(&host, &session, (3, 1, 1)).await), square_of(100));
    let before = looked_up(&host);
    host.0.locked.store(true, Ordering::SeqCst);
    for square in [(3, 1, 1), SOMEWHERE] {
        assert_eq!(code(ask(&host, &session, square).await), Code::Locked);
    }
    assert_eq!(looked_up(&host), before);
}

// ---- what is kept -----------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_square_is_fetched_once_and_answered_from_here_after_streaming_off_or_not() {
    let (host, session) = streaming();
    for _ in 0..3 {
        assert_eq!(bytes(ask(&host, &session, SOMEWHERE).await), square_of(100));
    }
    assert_eq!(sent(&host), (1, 1));
    host.map().set_streaming(false).unwrap();
    assert_eq!(bytes(ask(&host, &session, SOMEWHERE).await), square_of(100));
    let other = value(ask(&host, &session, (14, 8002, 5002)).await);
    assert_eq!(other, json!({"status": "unavailable"}));
    host.map().clear().unwrap();
    let gone = value(ask(&host, &session, SOMEWHERE).await);
    assert_eq!(gone, json!({"status": "unavailable"}));
    assert_eq!(sent(&host), (1, 1));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bare_land_is_empty_and_is_kept_as_that() {
    let (host, session) = streaming();
    serve(host.map().net(), Vec::new());
    for _ in 0..2 {
        let said = value(ask(&host, &session, SOMEWHERE).await);
        assert_eq!(said, json!({"status": "empty"}));
    }
    assert_eq!(sent(&host), (1, 1));
}

// ---- the areas the person downloaded ------------------------------------------------------------------

/// A square of the invented town, and one that isn't.
const IN_TOWN: (u32, u32, u32) = (14, 7645, 5694);

/// Download the invented town, as the person's press does, into `folder` or PM's own.
async fn download_the_town(host: &TestHost, folder: Option<std::path::PathBuf>) {
    let town = Bounds::new(TOWN).unwrap();
    let part = host.map().begin("Exampleton", town, 14, folder);
    host.map().run(part.ok().unwrap()).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_area_answers_first_streaming_or_not_then_what_was_kept_then_the_site() {
    let (host, session) = world();
    download_the_town(&host, None).await;
    let before = sent(&host);
    // The site has another map since, so that who answered can be told from the square.
    serve(host.map().net(), gz(&square_of(7)));
    assert_eq!(bytes(ask(&host, &session, IN_TOWN).await), square_of(100));
    let elsewhere = value(ask(&host, &session, SOMEWHERE).await);
    assert_eq!(elsewhere, json!({"status": "unavailable"}));
    host.map().set_streaming(true).unwrap();
    assert_eq!(bytes(ask(&host, &session, IN_TOWN).await), square_of(100));
    assert_eq!(sent(&host), before, "an area asks nobody");
    assert_eq!(bytes(ask(&host, &session, SOMEWHERE).await), square_of(7));
    let once = sent(&host);
    assert_eq!(bytes(ask(&host, &session, SOMEWHERE).await), square_of(7));
    assert_eq!(sent(&host), once, "kept since");
    // Without the area, the square is the site's again.
    let id = host.map().areas().remove(0).id;
    host.map().delete_area(&id, Place::Here);
    assert_eq!(bytes(ask(&host, &session, IN_TOWN).await), square_of(7));
}

/// A part of an area answers for the squares it has, and the rest is as it is without one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_partial_area_answers_for_what_is_here() {
    let (host, session) = world();
    let squares = Arc::new(AtomicUsize::new(0));
    host.map().net().answer(move |seen| {
        if seen.url == SHEET_URL {
            return Ok(hop_reply(200, &[], &sheet()));
        }
        // The far zooms come first; the nearest never do.
        match squares.fetch_add(1, Ordering::SeqCst) {
            0..15 => Ok(hop_reply(200, &[], &gz(&square_of(100)))),
            _ => Err(FetchError::Unavailable),
        }
    });
    download_the_town(&host, None).await;
    let status = value(call(&host, &session, "map.status", json!({})).await);
    assert_eq!(status["areas"][0]["state"], json!("partial"));
    assert_eq!(bytes(ask(&host, &session, (0, 0, 0)).await), square_of(100));
    let near = value(ask(&host, &session, IN_TOWN).await);
    assert_eq!(near, json!({"status": "unavailable"}));
}

/// The status is all a mod learns of an area, and the folder isn't in it: not by that name, and not in any
/// other field.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mod_is_told_of_an_area_as_the_contract_shows_and_never_where_it_is() {
    let (host, session) = world();
    let drive = tempfile::tempdir().unwrap();
    let folder = drive.path().join("where nobody looks");
    std::fs::create_dir(&folder).unwrap();
    download_the_town(&host, Some(folder.clone())).await;
    let shown = host.map().areas().remove(0);
    assert_eq!(shown.folder.as_deref(), folder.to_str(), "PM's window is");
    let status = value(call(&host, &session, "map.status", json!({})).await);
    assert_eq!(
        status["areas"],
        json!([{
            "id": shown.id,
            "name": "Exampleton",
            "bounds": TOWN,
            "maxZoom": 14,
            "state": "ready",
            "bytes": shown.bytes,
        }])
    );
    let text = status.to_string();
    for word in ["where nobody looks", "mbtiles", "folder"] {
        assert!(!text.contains(word), "{word}");
    }
    let example = &fixtures()["calls"]["map.status"]["replies"]["accepted"][1]["areas"][0];
    assert_eq!(shape(&status["areas"][0]), shape(example));
}

/// The contract has no word for an area that waits its turn, and the mod kit refuses a status with any other.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_area_that_waits_its_turn_is_told_as_one_that_is_on_its_way() {
    let (host, session) = world();
    let town = Bounds::new(TOWN).unwrap();
    let press = |name| host.map().begin(name, town, 14, None).ok().unwrap();
    let _parts = [press("Exampleton"), press("Larkhaven")];
    let states = |areas: &Value| {
        let all = areas.as_array().unwrap().iter();
        all.map(|area| area["state"].clone()).collect::<Vec<_>>()
    };
    // The newest first: PM's own window does say which one waits.
    let shown = serde_json::to_value(host.map().areas()).unwrap();
    assert_eq!(states(&shown), ["waiting", "downloading"]);
    let status = value(call(&host, &session, "map.status", json!({})).await);
    assert_eq!(states(&status["areas"]), ["downloading", "downloading"]);
}

/// The one way a mod names an area: PM's window opens on it, and that is all.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mod_that_names_an_area_opens_the_window_on_it_and_starts_nothing() {
    let (host, session) = streaming();
    let named = |name: Value| json!({"area": {"bounds": TOWN, "name": name}});
    let long = "x".repeat(200);
    for (name, shown) in [
        (json!("Exampleton"), json!("Exampleton")),
        (json!("  Ex\u{202e}ample\nton "), json!("Example ton")),
        (json!(long), json!("x".repeat(60))),
        (json!(" "), json!("Map area")),
        (Value::Null, Value::Null),
    ] {
        let (action, args) = page(call(&host, &session, "ui.openMapData", named(name)).await);
        assert_eq!((action, args), (PageAction::UiOpenMapData, named(shown)));
    }
    let unnamed = json!({"area": {"bounds": TOWN}});
    let (_, args) = page(call(&host, &session, "ui.openMapData", unnamed).await);
    assert_eq!(args, named(Value::Null));
    let (_, args) = page(call(&host, &session, "ui.openMapData", json!({"country": "GB"})).await);
    assert_eq!(args, json!({"country": "GB"}));
    assert!(host.map().lists().is_empty() && host.map().lists_on_their_way().is_empty());
    assert_eq!(host.map().area_count(), 0);
    assert_eq!((sent(&host), looked_up(&host)), ((0, 0), 0));
}

/// Drawing is how a frame finds an area's drive gone, and `map.changed` how the others hear of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_area_that_goes_missing_is_told_once() {
    let (host, session) = world();
    let drive = tempfile::tempdir().unwrap();
    download_the_town(&host, Some(drive.path().to_path_buf())).await;
    assert_eq!(bytes(ask(&host, &session, IN_TOWN).await), square_of(100));
    assert_eq!(events::flush_map_changed(&host).sent, 0);
    let file = std::fs::read_dir(drive.path()).unwrap().next().unwrap();
    std::fs::remove_file(file.unwrap().path()).unwrap();
    let gone = value(ask(&host, &session, IN_TOWN).await);
    assert_eq!(gone, json!({"status": "unavailable"}));
    assert_eq!(events::flush_map_changed(&host).sent, 1);
    let status = value(call(&host, &session, "map.status", json!({})).await);
    assert_eq!(status["areas"][0]["state"], json!("missing"));
    assert_eq!(events::flush_map_changed(&host).sent, 0, "known already");
}

// ---- a call that is over while its square is on its way ----------------------------------------------

/// The site answers a square's request with a good square, but does `then` first.
fn answers_after(host: &TestHost, then: impl Fn(&TestHost) + Send + Sync + 'static) {
    let h = host.clone();
    host.map().net().answer(move |seen| {
        if seen.url == SHEET_URL {
            return Ok(hop_reply(200, &[], &sheet()));
        }
        then(&h);
        Ok(hop_reply(200, &[], &square_of(100)))
    });
}

/// Whether anything was kept, asked by another tab of the same mod with streaming off.
async fn was_kept(host: &TestHost, square: (u32, u32, u32)) -> bool {
    host.0.locked.store(false, Ordering::SeqCst);
    host.sql(|c| c.execute("UPDATE mod_grants SET decision = 'granted'", []))
        .unwrap();
    host.map().set_streaming(false).unwrap();
    let session = live_session(host, MAP, discarding());
    match ask(host, &session, square).await {
        Reply::Binary { .. } => true,
        other => {
            assert_eq!(value(other), json!({"status": "unavailable"}));
            false
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tab_closed_while_its_square_was_on_its_way_gets_nothing_and_leaves_nothing() {
    let (host, session) = streaming();
    let s = session.clone();
    answers_after(&host, move |h| h.runtime().close(&s));
    let said = code(ask(&host, &session, SOMEWHERE).await);
    assert_eq!(said, Code::SessionEnded);
    assert_eq!(sent(&host), (1, 1), "the square did arrive");
    assert!(!was_kept(&host, SOMEWHERE).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pm_locked_while_a_square_was_on_its_way_hands_over_and_keeps_nothing() {
    let (host, session) = streaming();
    answers_after(&host, |h| {
        // What enabling the lock does: its flag, then every session to a new generation.
        h.0.locked.store(true, Ordering::SeqCst);
        h.runtime().bump_all();
    });
    let said = code(ask(&host, &session, SOMEWHERE).await);
    assert_eq!(said, Code::SessionEnded);
    assert_eq!(sent(&host), (1, 1));
    assert!(!was_kept(&host, SOMEWHERE).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_permission_taken_away_meanwhile_is_asked_about_again_before_the_square_is_kept() {
    let (host, session) = streaming();
    answers_after(&host, |h| {
        h.sql(|c| c.execute("UPDATE mod_grants SET decision = 'denied'", []))
            .unwrap();
    });
    let said = code(ask(&host, &session, SOMEWHERE).await);
    assert_eq!(said, Code::NotGranted);
    assert!(!was_kept(&host, SOMEWHERE).await);
}

/// The last moment before the square is written: the store was asked and the session was still live.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_that_ends_just_before_the_square_is_kept_keeps_nothing() {
    let (host, session) = streaming();
    let steps = Arc::new(AtomicUsize::new(0));
    let (count, s) = (Arc::clone(&steps), session.clone());
    host.hook(move |h, point| {
        // The first is the look at what is kept, the second the keeping.
        if point == Point::BeforeData && count.fetch_add(1, Ordering::SeqCst) == 1 {
            h.runtime().close(&s);
        }
    });
    let said = code(ask(&host, &session, SOMEWHERE).await);
    assert_eq!(said, Code::SessionEnded);
    assert_eq!(steps.load(Ordering::SeqCst), 2);
    host.hook(|_, _| {});
    assert!(!was_kept(&host, SOMEWHERE).await);
}

/// A wait is ended, not waited out, when the tab goes; and the request with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_closed_tab_stops_waiting_at_once() {
    let (host, session) = streaming();
    host.map().net().send_takes(Duration::from_secs(10));
    let (h, s) = (host.clone(), session.clone());
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        h.runtime().close(&s);
    });
    let began = std::time::Instant::now();
    let said = code(ask(&host, &session, SOMEWHERE).await);
    assert_eq!(said, Code::SessionEnded);
    assert!(began.elapsed() < Duration::from_secs(5));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turning_streaming_off_answers_who_waits_with_unavailable() {
    let (host, session) = streaming();
    host.map().net().send_takes(Duration::from_secs(10));
    let h = host.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        h.map().set_streaming(false).unwrap();
    });
    let began = std::time::Instant::now();
    let said = value(ask(&host, &session, SOMEWHERE).await);
    assert_eq!(said, json!({"status": "unavailable"}));
    assert!(began.elapsed() < Duration::from_secs(5));
}

// ---- two frames, one request --------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_frames_that_ask_for_one_square_share_one_request_and_one_leaving_costs_the_other_nothing(
) {
    let (host, first_tab) = streaming();
    let second_tab = live_session(&host, MAP, discarding());
    let other_mod = add_mod(&host, "atlas.atlas", true, "first", &["map.tiles"], &[]);
    // The site's description first, so that what is counted is the square.
    ask(&host, &first_tab, (0, 0, 0)).await;
    let before = sent(&host).1;
    host.map().net().send_takes(Duration::from_millis(800));
    let waiting = |session: &str| {
        let (host, session) = (host.clone(), session.to_owned());
        tokio::spawn(async move { ask(&host, &session, SOMEWHERE).await })
    };
    let (a, b, c) = (
        waiting(&first_tab),
        waiting(&second_tab),
        waiting(&other_mod),
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    host.runtime().close(&first_tab);
    assert_eq!(code(a.await.unwrap()), Code::SessionEnded);
    assert_eq!(bytes(b.await.unwrap()), square_of(100));
    assert_eq!(bytes(c.await.unwrap()), square_of(100));
    assert_eq!(sent(&host).1 - before, 1);
}

// ---- what is refused, and in whose words ----------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failure_is_one_of_the_contracts_codes_and_no_sentence_says_where() {
    let (host, session) = streaming();
    ask(&host, &session, (0, 0, 0)).await;
    let failing = [
        (FetchError::NotPublic, Code::HostNotPublic),
        (FetchError::Unresolved, Code::HostUnresolved),
        (FetchError::Unavailable, Code::NetworkUnavailable),
        (FetchError::Timeout, Code::NetworkUnavailable),
        (FetchError::TooLarge, Code::ResponseTooLarge),
    ];
    for (fault, want) in failing {
        host.map().net().answer(move |_| Err(fault));
        let said = error(ask(&host, &session, SOMEWHERE).await);
        assert_eq!(said.code, want, "{fault:?}");
        says_nowhere(&said);
    }
    // A redirect, and a page where a square should be.
    let answers = [
        hop_reply(302, &[("Location", "https://tiles.example.org/x")], b""),
        hop_reply(200, &[], b"<!doctype html>"),
        hop_reply(500, &[], b"14/8001/5002 failed"),
    ];
    for answer in answers {
        host.map().net().answer(move |_| Ok(answer.clone()));
        let said = error(ask(&host, &session, SOMEWHERE).await);
        assert_eq!(said.code, Code::NetworkUnavailable);
        says_nowhere(&said);
    }
    for args in [
        json!({"z": 14, "x": 8001.5, "y": 5002}),
        json!({"z": 14, "x": 8001, "y": -5002}),
        json!({"z": 14, "x": "8001", "y": 5002}),
        json!({"z": 12, "x": 8001, "y": 5002}),
        json!({"z": 14, "x": 8001, "y": 5002, "8001": 5002}),
        json!([14, 8001, 5002]),
    ] {
        let said = error(call(&host, &session, "map.tile", args).await);
        assert_eq!(said.code, Code::BadArgs);
        says_nowhere(&said);
    }
}

fn says_nowhere(said: &ModError) {
    let text = format!("{said:?} {said}");
    for number in ["8001", "5002", "14/", "openfreemap"] {
        assert!(!text.contains(number), "{number} in {text}");
    }
}

/// Twelve at once for one mod, and a thirteenth is told it is too fast; the six the site is asked for at
/// one time are PM's own affair, and nobody hears of them.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn twelve_squares_at_once_are_let_in_and_a_thirteenth_is_refused() {
    let (host, session) = streaming();
    ask(&host, &session, (0, 0, 0)).await;
    host.map().net().send_takes(Duration::from_millis(1500));
    let one = |x: u32| {
        let (host, session) = (host.clone(), session.clone());
        tokio::spawn(async move { ask(&host, &session, (14, x, 0)).await })
    };
    let twelve: Vec<_> = (0..12).map(one).collect();
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert_eq!(sent(&host).1, 1 + 6, "six on the wire");
    assert_eq!(code(one(12).await.unwrap()), Code::RateLimited);
    for square in twelve {
        assert_eq!(bytes(square.await.unwrap()), square_of(100));
    }
    assert_eq!(sent(&host).1, 1 + 12);
}

// ---- PM's half of the contract --------------------------------------------------------------------------

fn fixtures() -> Value {
    serde_json::from_str(include_str!("../../../../tests/map-data-fixtures.json")).unwrap()
}

const OURS: [&str; 3] = ["map.status", "map.tile", "ui.openMapData"];

#[test]
fn the_contracts_limits_are_pms() {
    assert_eq!(
        fixtures()["limits"],
        json!({
            "minZoom": 0,
            "maxZoom": crate::map_data::source::MAX_ZOOM,
            "townZoom": crate::map_data::source::TOWN_ZOOM,
            "tilesAtOnce": limits::MAP_MAX_IN_FLIGHT,
            "tilesPerSecond": limits::MAP_TILES_PER_SECOND,
            "tileBurst": limits::MAP_TILE_BURST,
            "placesPerPage": 500,
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pm_takes_and_refuses_the_arguments_the_contract_shows_from_the_permission_it_names() {
    let fixtures = fixtures();
    for method in OURS {
        let examples = &fixtures["calls"][method];
        let row = table::ROWS.iter().find(|r| r.name == method).unwrap();
        assert_eq!(json!(row.permission), examples["permission"], "{method}");
        let of = |which: &str| examples["args"][which].as_array().unwrap().clone();
        assert!(!of("accepted").is_empty() && !of("refused").is_empty());
        let (host, session) = streaming();
        for args in of("accepted") {
            let said = call(&host, &session, method, args.clone()).await;
            assert!(
                !matches!(said, Reply::Error { .. }),
                "{method} {args}: {said:?}"
            );
        }
        for args in of("refused") {
            let said = code(call(&host, &session, method, args.clone()).await);
            assert_eq!(said, Code::BadArgs, "{method} {args}");
        }
    }
    let event = &fixtures["events"]["map.changed"];
    let row = table::event_row(table::ROWS, "map.changed", MOD_API_VERSION).unwrap();
    assert_eq!(json!(row.permission), event["permission"]);
    assert_eq!(event["payload"], json!({}));
}

/// The shape of a value: its fields and what kind each is, so an example and an answer can be compared.
fn shape(v: &Value) -> Value {
    match v {
        Value::Object(fields) => fields.iter().map(|(k, v)| (k.clone(), shape(v))).collect(),
        Value::Array(_) => json!("list"),
        Value::String(_) => json!("text"),
        Value::Number(_) => json!("number"),
        Value::Bool(_) => json!("yes or no"),
        Value::Null => json!(null),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pms_answers_have_the_shapes_the_contract_shows() {
    let fixtures = fixtures();
    let accepted = |method: &str| {
        fixtures["calls"][method]["replies"]["accepted"]
            .as_array()
            .unwrap()
            .clone()
    };
    let (host, session) = world();
    let off = value(call(&host, &session, "map.status", Value::Null).await);
    assert_eq!(
        off,
        json!({
            "streaming": false,
            "streamMaxZoom": 14,
            "minZoom": 0,
            "maxZoom": 14,
            "schema": "openmaptiles",
            "attribution": "OpenFreeMap © OpenMapTiles Data from OpenStreetMap",
            "placesAttribution": null,
            "areas": [],
        })
    );
    // With a list here the one that is null is a text.
    crate::map_data::testing::serve_lists(host.map().net());
    host.map().fetch_list("GB").await.unwrap();
    let placed = value(call(&host, &session, "map.status", Value::Null).await);
    let credit = placed["placesAttribution"].as_str().unwrap();
    assert!(credit.contains("GeoNames") && credit.contains("Royal Mail"));
    serve(host.map().net(), gz(&square_of(100)));
    for (answer, example) in [&off, &placed].into_iter().zip(accepted("map.status")) {
        assert_eq!(shape(answer), shape(&example));
        assert_eq!(off["schema"], example["schema"]);
    }
    let tiles = accepted("map.tile");
    let unavailable = value(ask(&host, &session, SOMEWHERE).await);
    assert!(tiles.contains(&unavailable));
    host.map().set_streaming(true).unwrap();
    serve(host.map().net(), Vec::new());
    let empty = value(ask(&host, &session, SOMEWHERE).await);
    assert!(tiles.contains(&empty));
    // "ok" is bytes, which JSON can't show; `modBridge.test.ts` reads this very layout.
    assert!(tiles.iter().any(|t| t["status"] == "ok"));
    let (action, args) = page(call(&host, &session, "ui.openMapData", Value::Null).await);
    assert_eq!((action, args), (PageAction::UiOpenMapData, Value::Null));
}

/// What a square's bytes look like, pinned: the page reads exactly this (`modBridge.ts`'s `readSquare`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_square_crosses_as_its_header_and_its_bytes() {
    let (host, session) = streaming();
    serve(host.map().net(), square_of(2));
    let caller = frame(&session);
    let reply = dispatch(&host, caller, "map.tile", r#"{"z":0,"x":0,"y":0}"#).await;
    let InvokeResponseBody::Raw(raw) = reply.into_body() else {
        panic!("a square goes out raw");
    };
    assert_eq!(
        raw,
        [2, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x1a, 2, 0x5a, 0x5a]
    );
    assert_ne!(map_calls::SQUARE_FORMAT, embeddings::FORMAT_VERSION);
}
