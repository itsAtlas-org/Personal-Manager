// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mod's list for Google Calendar (#1405), end to end through the dispatcher over a real store: what is
//! taken and what refused, what a mod hears back, and who may ask. Nothing here can write to a calendar.

use std::sync::atomic::Ordering;

use serde_json::json;

use super::call_fixtures::{call, code, first, page, second, value};
use super::sync_calls::{calendar_sync_changed, may_sync_calendar};
use super::test_support::{live_session, TestHost};
use super::*;
use crate::mod_calendar_sync::{self as sync, Edit, Link, Repeats, State};
use crate::mods::ids::ModId;
use crate::mods::outbox::testing::Recorder;

const MOD: &str = "atlas.finances";
const MAY: &[&str] = &["storage", "calendar.sync"];

fn item(key: &str) -> Value {
    json!({
        "key": key,
        "title": "Example Music",
        "start": "2027-01-15",
        "repeat": {"every": 1, "unit": "month"},
        "lines": ["Amount: 10.99 GBP"],
        "uid": "own@example.com",
    })
}

fn stored(host: &TestHost) -> Option<Vec<sync::Item>> {
    host.sql(|c| sync::items(c, MOD).unwrap())
}

fn turn_on(host: &TestHost, edit: Option<Edit>) {
    let link = Link {
        event: "e1".into(),
        made: true,
        sending: false,
        item: None,
        seen: None,
        edit,
        keep: false,
    };
    let state = State {
        calendar: "gcal:me@example.com:zz-marker".into(),
        links: [("a".to_string(), link)].into(),
        ..State::default()
    };
    host.sql(|c| sync::set_state(c, MOD, &state).unwrap());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_list_is_kept_whole_and_replaced_whole() {
    let (host, session) = first(MOD, MAY);
    let two = json!({"items": [item("a"), item("b")]});
    let said = call(&host, &session, "calendar.sync.set", two).await;
    assert_eq!(value(said), json!({"count": 2}));
    let kept = stored(&host).unwrap();
    assert_eq!(kept.len(), 2);
    assert_eq!(kept[0].lines, ["Amount: 10.99 GBP"]);
    let one = json!({"items": [item("b")]});
    value(call(&host, &session, "calendar.sync.set", one).await);
    assert_eq!(stored(&host).unwrap().len(), 1);
    // Handing it over turns nothing on.
    host.sql(|c| assert!(sync::state(c, MOD).unwrap().is_none()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_item_is_refused_and_the_old_list_stays() {
    let (host, session) = first(MOD, MAY);
    value(
        call(
            &host,
            &session,
            "calendar.sync.set",
            json!({"items": [item("a")]}),
        )
        .await,
    );
    let with = |field: &str, value: Value| {
        let mut it = item("b");
        it[field] = value;
        json!({ "items": [it] })
    };
    let many: Vec<Value> = (0..=sync::ITEMS_MAX)
        .map(|i| item(&i.to_string()))
        .collect();
    for bad in [
        with("key", json!("")),
        with("key", json!("k".repeat(65))),
        with("title", json!("")),
        with("title", json!("two\nlines")),
        with("start", json!("2027-02-30")),
        with("repeat", json!({"every": 0, "unit": "month"})),
        with("repeat", json!({"every": 100, "unit": "month"})),
        with("repeat", json!({"every": 1, "unit": "day"})),
        with("lines", json!(["x", ""])),
        with("lines", json!(["[end of the part PM writes]"])),
        with("lines", json!(vec!["x"; 13])),
        with("uid", json!("")),
        with("calendar", json!("another")),
        json!({"items": [item("a"), item("a")]}),
        json!({ "items": many }),
    ] {
        let said = call(&host, &session, "calendar.sync.set", bad.clone()).await;
        assert_eq!(code(said), Code::BadArgs, "{bad}");
    }
    assert_eq!(stored(&host).unwrap()[0].key, "a");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mod_hears_what_changed_and_never_where() {
    let (host, session) = first(MOD, MAY);
    let get = || call(&host, &session, "calendar.sync.get", json!({}));
    assert_eq!(
        value(get().await),
        json!({"on": false, "problem": false, "changes": []})
    );
    turn_on(
        &host,
        Some(Edit {
            title: Some("Music\n for all".into()),
            repeats: Some(Repeats::Ends),
            ..Edit::default()
        }),
    );
    let said = value(get().await);
    assert_eq!(
        said,
        json!({"on": true, "problem": false, "changes": [{
            "key": "a", "gone": false, "title": "Music for all", "start": null,
            "repeat": "ends", "lines": null,
        }]})
    );
    assert!(!said.to_string().contains("zz-marker"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeping_answers_only_a_change_that_is_there() {
    let (host, session) = first(MOD, MAY);
    let keep = |key: &str| call(&host, &session, "calendar.sync.keep", json!({ "key": key }));
    assert_eq!(value(keep("a").await), json!({"kept": false}));
    turn_on(&host, None);
    assert_eq!(value(keep("a").await), json!({"kept": false}));
    turn_on(
        &host,
        Some(Edit {
            gone: true,
            ..Edit::default()
        }),
    );
    assert_eq!(value(keep("another").await), json!({"kept": false}));
    assert_eq!(value(keep("a").await), json!({"kept": true}));
    let state = host.sql(|c| sync::state(c, MOD).unwrap().unwrap());
    assert!(state.links["a"].keep && state.links["a"].edit.is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_mod_of_atlas_that_may_is_heard() {
    for (host, session) in [
        first(MOD, &["storage", "calendar.read"]),
        second("acme.money", MAY),
    ] {
        for (name, args) in [
            ("calendar.sync.set", json!({"items": []})),
            ("calendar.sync.get", json!({})),
            ("calendar.sync.keep", json!({"key": "a"})),
            ("ui.openCalendarSync", json!({})),
        ] {
            let said = call(&host, &session, name, args).await;
            assert_eq!(code(said), Code::NotGranted, "{name}");
        }
        for id in [MOD, "acme.money", "not an id"] {
            host.sql(|c| assert_eq!(may_sync_calendar(c, id, true).unwrap(), None));
        }
    }
    let (host, session) = first(MOD, MAY);
    let said = call(&host, &session, "ui.openCalendarSync", json!({})).await;
    assert_eq!(page(said), (PageAction::UiOpenCalendarSync, json!({})));
    host.sql(|c| assert!(may_sync_calendar(c, MOD, true).unwrap().is_some()));
    host.sql(|c| c.execute("UPDATE mods SET state = 'paused'", []))
        .unwrap();
    host.sql(|c| assert_eq!(may_sync_calendar(c, MOD, true).unwrap(), None));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_word_of_a_change_says_nothing_else() {
    let (host, _) = first(MOD, MAY);
    let heard = Recorder::default();
    live_session(&host, MOD, heard.outbox());
    calendar_sync_changed(&host, ModId::parse(MOD).unwrap());
    let told = heard.all();
    assert_eq!(told.len(), 1);
    let said = serde_json::to_value(&told[0]).unwrap();
    assert_eq!(said["name"], json!("calendar.syncChanged"));
    assert_eq!(said["payload"], json!({}));
    host.0.locked.store(true, Ordering::SeqCst);
    calendar_sync_changed(&host, ModId::parse(MOD).unwrap());
    assert_eq!(heard.all().len(), 1);
}
