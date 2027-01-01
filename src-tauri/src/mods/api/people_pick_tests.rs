// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A pick of people, end to end through the dispatcher over a real store: what the call says, what the mod is told,
//! and who isn't told at all. Every person here is invented.

use std::sync::atomic::Ordering;

use serde_json::{json, Value};

use super::call_fixtures::{call, code, first, page, second};
use super::limits::MAX_EVENT_BYTES;
use super::people_pick_calls::{hand_people, ToldFact, ToldPerson, PEOPLE_MAX};
use super::test_support::live_session;
use super::*;
use crate::mods::outbox::testing::Recorder;

const MOD: &str = "atlas.remember";
const MAY: &[&str] = &["storage", "people.pick"];

fn person(name: &str, facts: usize, long: &str) -> ToldPerson {
    ToldPerson {
        key: Some("0123456789abcdef0123456789abcdef".into()),
        name: name.into(),
        facts: (0..facts)
            .map(|_| ToldFact {
                kind: "work",
                label: String::new(),
                value: format!("Fennel Bikes{long}"),
                title: Some("Product lead".into()),
                on: None,
            })
            .collect(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn asking_opens_pms_list_and_says_nothing_of_who_is_on_it() {
    let (host, session) = first(MOD, MAY);
    let event = json!({"event": {"uid": "review@example.com", "start": "2026-12-03T10:00:00Z"}});
    let said = call(&host, &session, "ui.pickPeople", event.clone()).await;
    assert_eq!(page(said), (PageAction::UiPickPeople, event));
    let said = call(&host, &session, "ui.pickPeople", json!({})).await;
    assert_eq!(
        page(said),
        (PageAction::UiPickPeople, json!({"event": null}))
    );
    for bad in [
        json!({"name": "Ada"}),
        json!({"event": {"uid": "x"}}),
        json!({"event": {"uid": "", "start": "2026-12-03"}}),
        json!({"event": {"uid": "x".repeat(513), "start": "2026-12-03"}}),
    ] {
        let said = call(&host, &session, "ui.pickPeople", bad).await;
        assert_eq!(code(said), Code::BadArgs);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mod_is_told_what_was_ticked() {
    let (host, _) = first(MOD, MAY);
    let heard = Recorder::default();
    let session = live_session(&host, MOD, heard.outbox());
    let guest = ToldPerson {
        key: None,
        name: "Tom Reed".into(),
        facts: Vec::new(),
    };
    let all = [person("Ada Quist", 1, ""), guest];
    assert_eq!(hand_people(&host, &session, &all).sent, 1);
    let said = serde_json::to_value(&heard.all()[0]).unwrap();
    assert_eq!(said["name"], json!("people.picked"));
    assert_eq!(
        said["payload"],
        json!({"last": true, "people": [
            {"key": all[0].key, "name": "Ada Quist", "facts": [
                {"kind": "work", "label": "", "value": "Fennel Bikes", "title": "Product lead", "on": null}
            ]},
            {"key": null, "name": "Tom Reed", "facts": []}
        ]})
    );
    assert_eq!(hand_people(&host, &session, &[]).sent, 0);
}

/// As many as one press hands over, each with as much as PM ever tells of one, arrive whole.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_full_pick_arrives_in_parts_that_all_fit() {
    let (host, _) = first(MOD, MAY);
    let heard = Recorder::default();
    let session = live_session(&host, MOD, heard.outbox());
    let long = "\u{1F600}".repeat(500);
    let all: Vec<ToldPerson> = (0..PEOPLE_MAX)
        .map(|n| {
            // As much as a name, twenty things and a note come to (`for_remembering`, which a test there holds to it).
            person(&n.to_string(), 20, &long)
        })
        .collect();
    let told = hand_people(&host, &session, &all);
    assert_eq!(told.dropped, 0);
    let parts: Vec<Value> = heard
        .all()
        .iter()
        .map(|e| serde_json::to_value(e).unwrap()["payload"].clone())
        .collect();
    assert!(parts.iter().all(|p| p.to_string().len() < MAX_EVENT_BYTES));
    let names: Vec<String> = parts
        .iter()
        .flat_map(|p| p["people"].as_array().unwrap())
        .map(|p| p["name"].as_str().unwrap().to_owned())
        .collect();
    let want: Vec<String> = (0..PEOPLE_MAX).map(|n| n.to_string()).collect();
    assert_eq!(names, want);
    let lasts: Vec<bool> = parts.iter().map(|p| p["last"].as_bool().unwrap()).collect();
    assert_eq!(lasts.iter().filter(|last| **last).count(), 1);
    assert!(lasts.last().unwrap());
    let mut more = all;
    more.push(person("one too many", 0, ""));
    assert_eq!(hand_people(&host, &session, &more).sent, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn who_may_not_pick_is_told_nothing_nor_is_anybody_behind_the_lock() {
    for (id, (host, _)) in [
        (MOD, first(MOD, &["storage"])),
        // First party's alone.
        ("acme.cards", second("acme.cards", MAY)),
        // Beside something that could carry it away.
        (MOD, first(MOD, &["storage", "people.pick", "internet"])),
    ] {
        let heard = Recorder::default();
        let session = live_session(&host, id, heard.outbox());
        assert_eq!(
            hand_people(&host, &session, &[person("Ada", 1, "")]).sent,
            0
        );
        assert!(heard.all().is_empty());
    }
    let (host, _) = first(MOD, MAY);
    let heard = Recorder::default();
    let session = live_session(&host, MOD, heard.outbox());
    host.0.locked.store(true, Ordering::SeqCst);
    assert_eq!(
        hand_people(&host, &session, &[person("Ada", 1, "")]).sent,
        0
    );
    assert!(heard.all().is_empty());
}

/// PM's page can't tick more than one press hands over.
#[test]
fn the_pages_limit_is_this_one() {
    let page = include_str!("../../../../src/components/mods/modPageHooks.ts");
    assert!(page.contains(&format!("export const PEOPLE_MAX = {PEOPLE_MAX};")));
}
