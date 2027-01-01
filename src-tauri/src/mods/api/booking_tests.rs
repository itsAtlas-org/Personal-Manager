// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A pick of flights, trains and stays, end to end through the dispatcher over a real store: what the call says,
//! that the mod is told of the ticked ones and nothing else, and who isn't told at all. Every event here is
//! invented.

use std::sync::atomic::Ordering;

use rusqlite::params;
use serde_json::json;

use super::booking_calls::{hand_bookings, Booked, BookedAbout, BookedStop, BOOKINGS_MAX};
use super::call_fixtures::{call, code, first, page, second, unsigned};
use super::test_support::{live_session, TestHost};
use super::*;
use crate::calendar_bookings::{Kind, Moment};
use crate::mods::outbox::testing::Recorder;

const MOD: &str = "atlas.travel";
const MAY: &[&str] = &["storage", "bookings.pick"];

/// Text that stands in every column a mod must not be told.
const MARKER: &str = "zz-marker";

fn plant(host: &TestHost) {
    host.sql(|c| {
        crate::calendar::upsert_source(c, "gcal:me", "google", Some("me"), "me").unwrap();
        c.execute(
            "INSERT INTO calendars(id, source_id, provider, remote_id, name) \
             VALUES ('gcal:me:own', 'gcal:me', 'google', 'own', ?1)",
            [MARKER],
        )
        .unwrap();
        for (id, title) in [
            ("out", "Flight to\n Athens (XY 304)"),
            ("back", "Flight to London (XY 305)"),
            ("talk", "Dentist"),
        ] {
            c.execute(
                "INSERT INTO calendar_events(id, calendar_id, summary, start, end, start_zone, end_zone, uid, \
                     location, description, organizer, attendees, html_link, conference_url) \
                 VALUES (?1, 'gcal:me:own', ?2, '2026-07-01T08:00:00Z', '2026-07-01T11:40:00Z', \
                         'Europe/London', 'Europe/Athens', ?1 || '@example.com', 'London LHR', \
                         ?3, ?3, '[]', ?3, ?3)",
                params![id, title, MARKER],
            )
            .unwrap();
        }
    });
}

fn ids(of: &[&str]) -> Vec<String> {
    of.iter().map(|s| (*s).to_owned()).collect()
}

fn world() -> (TestHost, Recorder, String) {
    let (host, _) = first(MOD, MAY);
    plant(&host);
    let heard = Recorder::default();
    let session = live_session(&host, MOD, heard.outbox());
    (host, heard, session)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn asking_opens_pms_list_and_says_nothing_of_what_is_in_it() {
    let (host, session) = first(MOD, MAY);
    plant(&host);
    let said = call(&host, &session, "ui.pickBookings", json!({})).await;
    assert_eq!(
        page(said),
        (PageAction::UiPickBookings, json!({"have": []}))
    );
    let said = call(&host, &session, "ui.pickBookings", json!({"year": 2026})).await;
    assert_eq!(code(said), Code::BadArgs);
    // To pick repeating events is another thing.
    let (host, session) = first(MOD, &["storage", "calendar.pick"]);
    let said = call(&host, &session, "ui.pickBookings", json!({})).await;
    assert_eq!(code(said), Code::NotGranted);
}

/// What the mod has already goes to PM's page as it was said, within its limits, and the mod hears nothing of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_mod_has_already_goes_to_pms_page() {
    let (host, session) = first(MOD, MAY);
    let flight = json!({
        "kind": "flight", "from": "2026-07-01", "to": "2026-07-01", "time": "09:00", "number": "XY 304",
        "start": ["London", "LHR"], "end": ["Athens", "ATH"],
    });
    let stay = json!({"kind": "stay", "from": "2026-07-01", "to": "2026-07-05", "end": ["Athens"]});
    let said = call(
        &host,
        &session,
        "ui.pickBookings",
        json!({"have": [flight, stay]}),
    )
    .await;
    let mut whole = stay.clone();
    for (key, value) in [
        ("time", Value::Null),
        ("number", Value::Null),
        ("start", json!([])),
    ] {
        whole[key] = value;
    }
    assert_eq!(
        page(said),
        (PageAction::UiPickBookings, json!({"have": [flight, whole]}))
    );
    let with = |key: &str, value: Value| {
        let mut one = stay.clone();
        one[key] = value;
        json!([one])
    };
    for bad in [
        json!("all"),
        json!(vec![stay.clone(); 5_001]),
        with("kind", json!("boat")),
        with("from", Value::Null),
        with("end", json!(vec!["Athens"; 13])),
        with("number", json!("x".repeat(101))),
        with("price", json!(3)),
    ] {
        let said = call(&host, &session, "ui.pickBookings", json!({"have": bad})).await;
        assert_eq!(code(said), Code::BadArgs);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mod_is_told_of_the_ticked_ones_and_of_nothing_else() {
    let (host, heard, session) = world();
    // One that is no booking isn't in the list, so it can't have been ticked.
    let ticked = ids(&["out", "talk", "gone"]);
    assert_eq!(hand_bookings(&host, &session, &ticked, &[]).sent, 1);
    let told = heard.all();
    assert_eq!(told.len(), 1);
    let said = serde_json::to_value(&told[0]).unwrap();
    assert_eq!(said["name"], json!("bookings.picked"));
    assert_eq!(
        said["payload"],
        json!({
            "bookings": [{
                "uid": "out@example.com",
                "kind": "flight",
                "title": "Flight to Athens (XY 304)",
                "place": "London LHR",
                "from": {"day": "2026-07-01", "time": "09:00"},
                "to": {"day": "2026-07-01", "time": "14:40"},
                "booked": null,
            }],
            "last": true,
        })
    );
    let text = said.to_string();
    for never in [MARKER, "Dentist", "305", "gcal:me"] {
        assert!(!text.contains(never), "{never}");
    }
}

/// The longest there can be.
fn from_mail() -> Booked {
    let long = "\u{1F600}".repeat(100);
    let at = |time: &str| Moment {
        day: "2026-07-01".into(),
        time: Some(time.into()),
    };
    let stop = |code: &str| {
        Some(BookedStop {
            name: long.clone(),
            code: Some(code.into()),
        })
    };
    Booked {
        kind: Kind::Flight,
        title: long.repeat(3),
        place: Some(long.repeat(3)),
        from: at("09:00"),
        to: at("14:40"),
        about: BookedAbout {
            number: Some("\u{1F600}".repeat(24)),
            reference: Some("QX7RTZ".into()),
            start: stop("LHR"),
            end: stop("ATH"),
            hotel: Some(long.clone()),
            town: Some(long.clone()),
            country: Some(long.clone()),
        },
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_ticked_of_the_mail_comes_after_the_calendars_with_what_it_says() {
    let (host, heard, session) = world();
    let mut one = from_mail();
    one.title = "Flight XY 305 from Athens (ATH) to London (LHR)".into();
    one.place = None;
    one.about.start.as_mut().unwrap().name = "Athens".into();
    assert_eq!(
        hand_bookings(&host, &session, &ids(&["out"]), &[one]).sent,
        1
    );
    let said = serde_json::to_value(&heard.all()[0]).unwrap();
    let all = said["payload"]["bookings"].as_array().unwrap();
    assert_eq!((all.len(), &all[0]["booked"]), (2, &Value::Null));
    let (mailed, about) = (&all[1], &all[1]["booked"]);
    assert_eq!(
        mailed["title"],
        json!("Flight XY 305 from Athens (ATH) to London (LHR)")
    );
    assert_eq!(
        (&mailed["uid"], &mailed["place"]),
        (&Value::Null, &Value::Null)
    );
    assert_eq!(about["start"], json!({"name": "Athens", "code": "LHR"}));
    assert_eq!(about["reference"], json!("QX7RTZ"));
    // Out of the mail alone it is told as well, and the most is that of both together.
    assert_eq!(hand_bookings(&host, &session, &[], &[from_mail()]).sent, 1);
    let many = vec![from_mail(); BOOKINGS_MAX];
    assert_eq!(
        hand_bookings(&host, &session, &ids(&["out"]), &many).sent,
        0
    );
    let told = hand_bookings(&host, &session, &[], &many);
    assert_eq!((told.sent, told.dropped), (20, 0));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_tick_and_too_many_tell_nothing() {
    let (host, heard, session) = world();
    assert_eq!(hand_bookings(&host, &session, &[], &[]).sent, 0);
    let many: Vec<String> = (0..=BOOKINGS_MAX).map(|i| i.to_string()).collect();
    assert_eq!(hand_bookings(&host, &session, &many, &[]).sent, 0);
    assert!(heard.all().is_empty());
}

/// The longest there can be still arrive, all of them, and the page knows which message is the last.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_full_pick_arrives_whole() {
    let (host, heard, session) = world();
    let long = format!("Hotel {}", "\u{1F600}".repeat(600));
    host.sql(|c| {
        for i in 0..BOOKINGS_MAX {
            c.execute(
                "INSERT INTO calendar_events(id, calendar_id, summary, start, end, all_day, uid, location) \
                 VALUES (?1, 'gcal:me:own', ?1 || ' ' || ?2, '2026-05-01', '2026-05-04', 1, ?3, ?2)",
                params![format!("many-{i}"), long, "\u{1F600}".repeat(512)],
            )
            .unwrap();
        }
    });
    let many: Vec<String> = (0..BOOKINGS_MAX).map(|i| format!("many-{i}")).collect();
    let told = hand_bookings(&host, &session, &many, &[]);
    assert_eq!((told.sent, told.dropped), (20, 0));
    let said: Vec<Value> = heard
        .all()
        .iter()
        .map(|e| serde_json::to_value(e).unwrap()["payload"].clone())
        .collect();
    let bookings: usize = said
        .iter()
        .map(|p| p["bookings"].as_array().unwrap().len())
        .sum();
    assert_eq!(bookings, BOOKINGS_MAX);
    let last: Vec<bool> = said.iter().map(|p| p["last"].as_bool().unwrap()).collect();
    assert!(last[19] && !last[..19].contains(&true));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn who_may_not_pick_is_told_nothing_nor_is_anybody_behind_the_lock() {
    let some = ids(&["out"]);
    for (id, (host, _)) in [
        (
            "atlas.travel",
            first("atlas.travel", &["storage", "calendar.pick"]),
        ),
        // First party's alone.
        ("acme.trips", second("acme.trips", MAY)),
        ("acme.trips", unsigned("acme.trips", "third", &["storage"])),
    ] {
        plant(&host);
        let heard = Recorder::default();
        let session = live_session(&host, id, heard.outbox());
        assert_eq!(hand_bookings(&host, &session, &some, &[]).sent, 0);
        assert!(heard.all().is_empty());
    }
    let (host, heard, session) = world();
    host.0.locked.store(true, Ordering::SeqCst);
    assert_eq!(hand_bookings(&host, &session, &some, &[]).sent, 0);
    assert!(heard.all().is_empty());
}

/// PM's page can't tick more than one press hands over.
#[test]
fn the_pages_limit_is_this_one() {
    let page = include_str!("../../../../src/components/mods/modPageHooks.ts");
    assert!(page.contains(&format!("export const BOOKINGS_MAX = {BOOKINGS_MAX};")));
}
