// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Spoken words for a mod's own text box (#1268), end to end through the dispatcher over a real store: what
//! the calls answer, who hears the words and who doesn't, and when PM is told to stop listening.

use serde_json::{json, Value};

use super::call_fixtures::{call, code, first, page, second, unsigned};
use super::test_support::{insert_mod, live_session, serve, ModRow, TestHost};
use super::voice_calls::{tell_heard, voice_changed};
use super::*;
use crate::mods::outbox::testing::Recorder;
use crate::speech::dictation::Event;

const MOD: &str = "atlas.pinboard";
const MAY: &[&str] = &["storage", "voice.words"];

/// The Voice mod, which is the switch, in `state`.
fn voice_mod(host: &TestHost, state: &'static str) {
    host.sql(|c| {
        c.execute("DELETE FROM mods WHERE id = 'atlas.voice'", [])
            .unwrap();
        insert_mod(c, &ModRow::signed("atlas.voice", "first", &[]));
        c.execute(
            "UPDATE mods SET state = ?1, \
                 manifest = json_set(manifest, '$.contributions', json('{\"voice.input\": {}}')) \
             WHERE id = 'atlas.voice'",
            [state],
        )
        .unwrap();
    });
}

fn value(reply: Reply) -> Value {
    match reply {
        Reply::Value { value } => value,
        other => panic!("not a value: {other:?}"),
    }
}

fn words(text: &str) -> Event {
    Event::Words {
        done: vec!["Buy milk.".into()],
        text: text.into(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mod_learns_whether_voice_is_on_and_no_more() {
    let (host, session) = first(MOD, MAY);
    let asked = |args| call(&host, &session, "voice.status", args);
    assert_eq!(
        value(asked(json!({})).await),
        json!({"on": false, "others": true})
    );
    voice_mod(&host, "active");
    assert_eq!(
        value(asked(json!({})).await),
        json!({"on": true, "others": true})
    );
    voice_mod(&host, "paused");
    assert_eq!(
        value(asked(json!({})).await),
        json!({"on": false, "others": true})
    );
    assert_eq!(code(asked(json!({"model": 1})).await), Code::BadArgs);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starting_and_stopping_are_left_to_pms_page() {
    let (host, session) = first(MOD, MAY);
    let asked = |name, args| call(&host, &session, name, args);
    assert_eq!(
        page(asked("voice.start", json!({})).await),
        (
            PageAction::VoiceStart,
            json!({"again": null, "others": false})
        )
    );
    assert_eq!(
        page(asked("voice.start", json!({"again": 7, "others": true})).await),
        (PageAction::VoiceStart, json!({"again": 7, "others": true}))
    );
    assert_eq!(
        page(asked("voice.stop", json!({"id": 7})).await),
        (
            PageAction::VoiceStop,
            json!({"id": 7, "drop": false, "tidy": false})
        )
    );
    assert_eq!(
        page(asked("voice.stop", json!({"id": 7, "drop": true})).await),
        (
            PageAction::VoiceStop,
            json!({"id": 7, "drop": true, "tidy": false})
        )
    );
    assert_eq!(
        page(asked("voice.stop", json!({"id": 7, "tidy": true})).await),
        (
            PageAction::VoiceStop,
            json!({"id": 7, "drop": false, "tidy": true})
        )
    );
    for (name, args) in [
        ("voice.start", json!({"again": -1})),
        ("voice.start", json!({"quietly": true})),
        ("voice.start", json!([7])),
        ("voice.stop", json!({})),
        ("voice.stop", json!({"id": "7"})),
    ] {
        assert_eq!(
            code(asked(name, args.clone()).await),
            Code::BadArgs,
            "{args}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_but_an_atlas_mod_that_asked_for_it_has_any_of_it() {
    let worlds = [
        first(MOD, &["storage"]),
        second("acme.notes", MAY),
        unsigned("acme.notes", "first", MAY),
    ];
    for (host, session) in worlds {
        voice_mod(&host, "active");
        for (name, args) in [
            ("voice.status", json!({})),
            ("voice.start", json!({})),
            ("voice.stop", json!({"id": 1})),
        ] {
            let said = call(&host, &session, name, args).await;
            assert_eq!(code(said), Code::NotGranted, "{name}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_words_reach_the_frame_that_asked_and_no_other() {
    let (host, _) = first(MOD, MAY);
    let (mine, other) = (Recorder::default(), Recorder::default());
    let session = live_session(&host, MOD, mine.outbox());
    live_session(&host, MOD, other.outbox());
    assert!(tell_heard(&host, &session, 3, &Event::Open));
    assert!(tell_heard(&host, &session, 3, &words("and br")));
    let over = Event::Over {
        why: None,
        again: Some(3),
    };
    assert!(tell_heard(&host, &session, 3, &over));
    assert_eq!(
        mine.payloads("voice.heard"),
        [
            json!({"id": 3, "event": {"kind": "open"}}),
            json!({"id": 3, "event": {"kind": "words", "done": ["Buy milk."], "text": "and br"}}),
            json!({"id": 3, "event": {"kind": "over", "why": null, "again": 3}}),
        ]
    );
    assert!(other.all().is_empty());
}

/// `false` is what closes the microphone (`speech::dictation`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pm_stops_listening_for_a_frame_that_may_not_hear_it_any_more() {
    let (host, _) = first(MOD, MAY);
    let heard = Recorder::default();
    let session = live_session(&host, MOD, heard.outbox());
    assert!(!tell_heard(&host, "no such frame", 1, &Event::Open));
    host.sql(|c| {
        c.execute("UPDATE mods SET state = 'paused' WHERE id = ?1", [MOD])
            .unwrap();
    });
    assert!(!tell_heard(&host, &session, 1, &words("secret")));
    host.sql(|c| {
        c.execute("UPDATE mods SET state = 'active' WHERE id = ?1", [MOD])
            .unwrap();
    });
    assert!(tell_heard(&host, &session, 1, &Event::Open));
    host.runtime().close(&session);
    assert!(!tell_heard(&host, &session, 1, &words("secret")));
    assert!(heard.payloads("voice.heard") == [json!({"id": 1, "event": {"kind": "open"}})]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_of_the_switch_is_told_to_those_who_may_have_words() {
    let (host, _) = first(MOD, MAY);
    let (heard, without) = (Recorder::default(), Recorder::default());
    host.sql(|c| insert_mod(c, &ModRow::signed("atlas.quotes", "first", &["storage"])));
    serve(&host, "atlas.quotes");
    live_session(&host, MOD, heard.outbox());
    live_session(&host, "atlas.quotes", without.outbox());
    voice_changed(&host);
    assert_eq!(heard.payloads("voice.changed"), [json!({})]);
    assert!(without.all().is_empty());
}
