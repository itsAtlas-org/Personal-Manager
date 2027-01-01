// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `assistant.things.set` and `assistant.asked` through the real dispatcher over a real store: the manifest as
//! the gate, every limit refused and not repaired, and the orders in the answer.

use std::sync::atomic::Ordering;

use serde_json::{json, Value};

use super::call_fixtures::*;
use super::test_support::{live_session, TestHost};
use super::{assistant_asked, limits, Code};
use crate::mods::ids::ModId;
use crate::mods::outbox::testing::Recorder;
use crate::mods::things;

const MOD: &str = "acme.cards";

fn cards() -> (TestHost, String) {
    world(MOD, true, "second", &["storage"], &["assistant.things"])
}

async fn set(host: &TestHost, s: &str, list: Value) -> super::Reply {
    call(host, s, "assistant.things.set", json!({ "things": list })).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_answer_says_what_to_make_in_the_mods_own_words() {
    let (host, s) = cards();
    let list = json!([
        {"id": "exam", "title": "Biology", "on": "2027-02-01"},
        {"id": "card", "title": "Capital of Peru", "next": "2027-01-10", "paused": false},
        {"id": "plain", "title": "No day", "on": null, "next": null, "paused": null, "fixed": true}
    ]);
    assert_eq!(
        value(set(&host, &s, list.clone()).await),
        json!({"orders": []})
    );
    host.sql(|c| {
        things::want_day(c, 1, "2027-02-08").unwrap();
        things::want_day(c, 2, "2027-01-12").unwrap();
        things::want_paused(c, 2, true).unwrap();
    });
    assert_eq!(
        value(set(&host, &s, list).await),
        json!({"orders": [
            {"id": "exam", "on": "2027-02-08"},
            {"id": "card", "next": "2027-01-12", "paused": true}
        ]})
    );
    assert!(host.settled().iter().all(|a| !a.log && !a.asks));
    // Once it is made, the assistant's log is another.
    let made = json!([{"id": "exam", "title": "Biology", "on": "2027-02-08"}]);
    assert_eq!(value(set(&host, &s, made).await), json!({"orders": []}));
    assert!(host.settled().last().unwrap().log);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_mod_that_declares_it_and_only_its_own() {
    let (host, s) = cards();
    let other = add_mod(
        &host,
        "acme.other",
        true,
        "second",
        &["storage"],
        &["focus.panel"],
    );
    let list = json!([{"id": "a", "title": "Mine"}]);
    assert_eq!(
        code(set(&host, &other, list.clone()).await),
        Code::NotGranted
    );
    let third = add_mod(
        &host,
        "acme.third",
        true,
        "second",
        &["storage"],
        &["assistant.things"],
    );
    value(set(&host, &s, list.clone()).await);
    value(set(&host, &third, list).await);
    value(set(&host, &third, json!([])).await);
    assert_eq!(count(&host, "SELECT COUNT(*) FROM mod_things"), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_bad_list_is_refused_whole() {
    let (host, s) = cards();
    let long = "x".repeat(limits::THING_TITLE_MAX_CHARS + 1);
    let many: Vec<Value> = (0..=limits::THINGS_MAX)
        .map(|i| json!({"id": i.to_string(), "title": "x"}))
        .collect();
    for bad in [
        json!([{"id": "", "title": "x"}]),
        json!([{"id": "a", "title": ""}]),
        json!([{"id": "a", "title": long}]),
        json!([{"id": "a", "title": "two\nlines"}]),
        json!([{"id": "a", "title": "x"}, {"id": "a", "title": "y"}]),
        json!([{"id": "a", "title": "x", "on": "2027-02-30"}]),
        json!([{"id": "a", "title": "x", "next": "tomorrow"}]),
        json!([{"id": "a", "title": "x", "on": "2027-02-01", "next": "2027-02-01"}]),
        json!([{"id": "a", "title": "x", "mod": "acme.other"}]),
        json!(many),
    ] {
        let mut whole = vec![json!({"id": "good", "title": "Good"})];
        whole.extend(bad.as_array().unwrap().iter().cloned());
        assert_eq!(
            code(set(&host, &s, json!(whole)).await),
            Code::BadArgs,
            "{:.200}",
            bad.to_string()
        );
    }
    assert_eq!(count(&host, "SELECT COUNT(*) FROM mod_things"), 0);
    value(set(&host, &s, json!(many[..limits::THINGS_MAX])).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_word_that_something_is_asked_says_nothing_else() {
    let (host, _) = cards();
    let heard = Recorder::default();
    live_session(&host, MOD, heard.outbox());
    assistant_asked(&host, ModId::parse(MOD).unwrap());
    let told = heard.all();
    assert_eq!(told.len(), 1);
    let said = serde_json::to_value(&told[0]).unwrap();
    assert_eq!(said["name"], json!("assistant.asked"));
    assert_eq!(said["payload"], json!({}));
    host.0.locked.store(true, Ordering::SeqCst);
    assistant_asked(&host, ModId::parse(MOD).unwrap());
    assert_eq!(heard.all().len(), 1);
}
