// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A pick from the calendar (#1405), end to end through the dispatcher over a real store: what the call
//! says, that the mod is told of the ticked events and nothing else, and who isn't told at all. Every event
//! here is invented.

use std::sync::atomic::Ordering;

use rusqlite::params;
use serde_json::json;

use super::call_fixtures::{call, code, first, page, second, unsigned};
use super::pick_calls::{hand_events, PICK_MAX};
use super::test_support::{live_session, TestHost};
use super::*;
use crate::mods::outbox::testing::Recorder;

const MOD: &str = "atlas.finances";
const MAY: &[&str] = &["storage", "calendar.pick"];
const CALENDAR: &str = "gcal:me@example.com:bills";

/// Text that stands in every column a mod must not be told.
const MARKER: &str = "zz-marker";

/// Two monthly series and one event that doesn't repeat, all to come.
fn plant(host: &TestHost) {
    host.sql(|c| {
        crate::calendar::upsert_source(c, "gcal:me", "google", Some("me"), "me").unwrap();
        c.execute(
            "INSERT INTO calendars(id, source_id, provider, remote_id, name) \
             VALUES (?1, 'gcal:me', 'google', 'bills', ?2)",
            [CALENDAR, MARKER],
        )
        .unwrap();
        let add = |id: &str, title: &str, series: Option<&str>, days: &str| {
            c.execute(
                "INSERT INTO calendar_events(id, calendar_id, summary, start, uid, series_id, recurring, \
                     description, location, organizer, attendees, html_link, conference_url) \
                 VALUES (?1, ?2, ?3, date('now', 'start of month', '+2 months', ?4), ?5, ?6, ?7, \
                         ?8, ?8, ?8, '[]', ?8, ?8)",
                params![
                    id,
                    CALENDAR,
                    title,
                    days,
                    series.map(|s| format!("{s}@example.com")),
                    series,
                    series.is_some(),
                    MARKER
                ],
            )
            .unwrap();
        };
        add("film-1", "Film\n box", Some("film"), "+0 months");
        add("film-2", "Film\n box", Some("film"), "+1 months");
        add("gym-1", "Gym", Some("gym"), "+0 months");
        add("gym-2", "Gym", Some("gym"), "+1 months");
        add("once", "Dentist", None, "+0 months");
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
async fn asking_opens_pms_list_and_says_nothing_of_the_calendar() {
    let (host, session) = first(MOD, MAY);
    plant(&host);
    let said = call(&host, &session, "ui.pickCalendarEvents", json!({})).await;
    assert_eq!(page(said), (PageAction::UiPickCalendarEvents, json!({})));
    // It can't say which calendar or which events the list should open on.
    let said = call(
        &host,
        &session,
        "ui.pickCalendarEvents",
        json!({"calendar": CALENDAR}),
    )
    .await;
    assert_eq!(code(said), Code::BadArgs);
    let (host, session) = first(MOD, &["storage", "calendar.read"]);
    let said = call(&host, &session, "ui.pickCalendarEvents", json!({})).await;
    assert_eq!(code(said), Code::NotGranted);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mod_is_told_of_the_ticked_events_and_of_nothing_else() {
    let (host, heard, session) = world();
    // One that doesn't repeat isn't in the list, so it can't have been ticked.
    let ticked = ids(&["film-1", "once", "gone"]);
    assert_eq!(hand_events(&host, &session, CALENDAR, &ticked).sent, 1);
    let told = heard.all();
    assert_eq!(told.len(), 1);
    let said = serde_json::to_value(&told[0]).unwrap();
    assert_eq!(said["name"], json!("calendar.picked"));
    let events = said["payload"]["events"].as_array().unwrap();
    assert_eq!(events.len(), 1);
    let next = events[0]["next"].as_str().unwrap();
    assert_eq!(next.len(), 10);
    assert_eq!(
        events[0],
        json!({
            "uid": "film@example.com",
            "title": "Film box",
            "next": next,
            "repeat": {"every": 1, "unit": "month"},
        })
    );
    let text = said.to_string();
    for never in [MARKER, "Gym", "Dentist", CALENDAR, "film-1"] {
        assert!(!text.contains(never), "{never}");
    }
}

/// "Add to" in the Calendar names the occurrence that was pressed: its whole series is handed over, once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_later_occurrence_stands_for_its_series() {
    let (host, heard, session) = world();
    let pressed = |rows: &[&str]| {
        hand_events(&host, &session, CALENDAR, &ids(rows));
        serde_json::to_value(heard.all().last().unwrap()).unwrap()["payload"]["events"].clone()
    };
    let next = pressed(&["film-1"]);
    assert_eq!(next[0]["title"], json!("Film box"));
    assert_eq!(pressed(&["film-2"]), next);
    assert_eq!(pressed(&["film-1", "film-2"]), next);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn another_calendar_no_tick_and_too_many_tell_nothing() {
    let (host, heard, session) = world();
    let some = ids(&["film-1"]);
    assert_eq!(hand_events(&host, &session, "another", &some).sent, 0);
    assert_eq!(hand_events(&host, &session, CALENDAR, &[]).sent, 0);
    let many: Vec<String> = (0..=PICK_MAX).map(|i| i.to_string()).collect();
    assert_eq!(hand_events(&host, &session, CALENDAR, &many).sent, 0);
    assert!(heard.all().is_empty());
}

/// The longest titles and uids there can be still arrive, all of them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_full_pick_arrives_whole() {
    let (host, heard, session) = world();
    let long = "\u{1F600}".repeat(600);
    host.sql(|c| {
        for i in 0..PICK_MAX {
            c.execute(
                "INSERT INTO calendar_events(id, calendar_id, summary, start, uid, series_id, recurring) \
                 VALUES (?1, ?2, ?3, date('now', '+9 days'), ?4, ?1, 1)",
                params![format!("many-{i}"), CALENDAR, long, "\u{1F600}".repeat(512)],
            )
            .unwrap();
        }
    });
    let many: Vec<String> = (0..PICK_MAX).map(|i| format!("many-{i}")).collect();
    let told = hand_events(&host, &session, CALENDAR, &many);
    assert_eq!((told.sent, told.dropped), (10, 0));
    let events: usize = heard
        .all()
        .iter()
        .map(|e| {
            serde_json::to_value(e).unwrap()["payload"]["events"]
                .as_array()
                .unwrap()
                .len()
        })
        .sum();
    assert_eq!(events, PICK_MAX);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn who_may_not_pick_is_told_nothing_nor_is_anybody_behind_the_lock() {
    let some = ids(&["film-1"]);
    for (host, _) in [
        first("acme.money", &["storage", "calendar.read"]),
        second("acme.money", &["storage"]),
        // An unsigned mod reads nothing while the engine isn't sealed.
        unsigned("acme.money", "third", &["storage"]),
    ] {
        plant(&host);
        let heard = Recorder::default();
        let session = live_session(&host, "acme.money", heard.outbox());
        assert_eq!(hand_events(&host, &session, CALENDAR, &some).sent, 0);
        assert!(heard.all().is_empty());
    }
    let (host, heard, session) = world();
    host.0.locked.store(true, Ordering::SeqCst);
    assert_eq!(hand_events(&host, &session, CALENDAR, &some).refused, 1);
    host.0.locked.store(false, Ordering::SeqCst);
    host.sql(|c| c.execute("UPDATE mods SET state = 'paused'", []))
        .unwrap();
    assert_eq!(hand_events(&host, &session, CALENDAR, &some).refused, 1);
    assert!(heard.all().is_empty());
}

/// PM's page can't tick more than one press hands over.
#[test]
fn the_pages_limit_is_this_one() {
    let page = include_str!("../../../../src/components/mods/modPageHooks.ts");
    assert!(page.contains(&format!("export const PICK_MAX = {PICK_MAX};")));
}
