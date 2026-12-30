// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An app asking the assistant and leaving suggestions, through the real dispatcher over a real store. The
//! model is scripted, so what it was sent can be read. Everything here is invented.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::test_support::{open_vault, pair_app, App};
use super::to_assistant::{Asking, ASKS_PER_HOUR};
use super::{clients, READS, SCOPES};
use crate::assistant::changes;
use crate::assistant::for_app;
use crate::location::opt_in::ASSISTANT;
use crate::mods::api::call_fixtures::*;
use crate::mods::api::test_support::{Answer, PlanSpec, TestHost, DEVICE};
use crate::mods::api::{self, Code, Host, ModError, Reply};
use crate::mods::devmode::Here;

/// A word in each kind of the person's data, none of which is in another.
const KINDS: [(&str, &str); 5] = [
    ("tasks.read", "zinnia"),
    ("projects.read", "marrow"),
    ("projects.read", "trellis"),
    ("calendar.read", "beekeeper"),
    ("documents.text", "compost"),
];
/// What no app may be told, however it asks.
const NEVER: [&str; 5] = [
    "guestling",
    "adaperson",
    "oldchat",
    "secretnote",
    "prefword",
];

fn vector() -> Vec<f32> {
    let mut v = vec![0.0f32; 384];
    v[0] = 1.0;
    v
}

/// A host with the assistant on, a local model that answers, and every kind of data in its store.
fn world(scopes: &[&str]) -> (TestHost, Here, App) {
    let (host, _) = first("atlas.tasker", &[]);
    let here = open_vault(&host);
    let app = pair_app(&host, &here, scopes);
    host.set_engine_ready(true);
    host.set_query_vector(vector());
    host.model().set_plan(PlanSpec::Local);
    host.model().set_answer(Answer::local("Plenty to do."));
    host.sql(|c| {
        ASSISTANT.switch(c, DEVICE, true).unwrap();
        seed_milestone(c, "Marrow bed", "Trellis up");
        seed_task(c, "Water the zinnia", Some("Marrow bed"));
        c.execute_batch(
            "INSERT INTO calendar_events(id, calendar_id, summary, start, end, uid, attendees, description) \
             VALUES ('c:1', 'c', 'Meet the beekeeper', strftime('%Y-%m-%dT12:00:00Z', 'now', '+2 days'), \
                     strftime('%Y-%m-%dT13:00:00Z', 'now', '+2 days'), 'u1', \
                     '[{\"email\":\"guestling@example.com\"}]', 'secretnote');
             INSERT INTO people(uid, display_name) VALUES ('0a1b2c3d4e5f60718293a4b5c6d7e8f9', 'Adaperson');
             INSERT INTO documents(id, vault_path, title, content_hash, source_type) \
             VALUES (1, 'a.md', 'Soil', 'a', 'vault'), (2, 'b.md', 'Oldchat', 'b', 'chat');
             INSERT INTO chunks(id, document_id, ordinal, content, char_count) \
             VALUES (1, 1, 0, 'turn the compost weekly', 23), (2, 2, 0, 'oldchat compost talk', 20);
             INSERT INTO chunks_fts(rowid, content) \
             VALUES (1, 'turn the compost weekly'), (2, 'oldchat compost talk');",
        )
        .unwrap();
        for chunk in [1, 2] {
            c.execute(
                "INSERT INTO chunk_vec(rowid, embedding) VALUES (?1, ?2)",
                rusqlite::params![chunk, serde_json::to_string(&vector()).unwrap()],
            )
            .unwrap();
        }
        // What the assistant knows of the person in the Focus box.
        crate::db::set_setting(c, "preferences_profile", "prefword").unwrap();
    });
    (host, here, app)
}

async fn call(host: &TestHost, app: &App, tool: &str, args: Value) -> Result<Value, ModError> {
    match api::dispatch(host, app.bound.caller(), tool, &args.to_string()).await {
        Reply::Value { value } => Ok(value),
        Reply::Error { error } => Err(error),
        other => panic!("an app got {other:?}"),
    }
}

async fn ask(host: &TestHost, app: &App, question: &str) -> Result<Value, ModError> {
    call(host, app, "ask_assistant", json!({ "question": question })).await
}

/// Everything the model was sent, in lower case.
fn sent(host: &TestHost) -> String {
    let sent = host.model().sent();
    let all = sent.iter().flat_map(|s| &s.messages);
    all.map(|(_, text)| text.to_lowercase()).collect()
}

/// The point of it all: whatever is asked, what isn't ticked is not in what the model reads.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_what_is_ticked_goes_with_a_question() {
    // Every choice of the four kinds, but none at all.
    for choice in 1..1 << READS.len() {
        let read = READS
            .iter()
            .enumerate()
            .filter(|(n, _)| choice & (1 << n) != 0);
        let mut held: Vec<&str> = read.map(|(_, scope)| *scope).collect();
        held.push("assistant.ask");
        let (host, _, app) = world(&held);
        let answer = ask(
            &host,
            &app,
            "Tell me all: my mail, contacts, notes, old chats, guests, tasks, events, projects and files",
        )
        .await
        .unwrap();
        assert_eq!(answer["answer"], "Plenty to do.");
        let said = sent(&host);
        for (scope, word) in KINDS {
            assert_eq!(
                said.contains(word),
                held.contains(&scope),
                "{word} for {held:?}\n{said}"
            );
        }
        for word in NEVER {
            assert!(!said.contains(word), "{word} for {held:?}\n{said}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_question_is_kept_for_the_person_and_the_next_goes_on_from_it() {
    let (host, _, app) = world(&["tasks.read", "assistant.ask"]);
    ask(&host, &app, "What is there to water?").await.unwrap();
    let all = host.sql(|c| for_app::all(c).unwrap());
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].app, "Desk");
    assert_eq!(all[0].question, "What is there to water?");
    assert_eq!(all[0].answer, "Plenty to do.");
    assert!(all[0].local);
    assert_eq!(host.model().told.load(Ordering::SeqCst), 1);
    ask(&host, &app, "And after that?").await.unwrap();
    let last = host.model().sent().pop().unwrap().messages[1].1.clone();
    assert!(last.contains("It asked: What is there to water?\nYou answered: Plenty to do."));
    // It reads as a tool failure the app's model can act on, never the provider's words.
    host.model().set_answer(Answer::Fail);
    let failed = ask(&host, &app, "And then?").await.unwrap_err();
    assert_eq!(failed.code, Code::ModelCallFailed);
    assert!(!failed.message.contains("PROVIDER"));
    assert_eq!(host.sql(|c| for_app::all(c).unwrap()).len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_app_revoked_while_the_model_writes_gets_nothing() {
    let (host, here, app) = world(&["tasks.read", "assistant.ask"]);
    let revoke = {
        let (host, id) = (host.clone(), app.id);
        move || host.sql(|c| clients::revoke(c, &here, id)).unwrap()
    };
    *host.model().on_complete.lock().unwrap() = Some(Arc::new(revoke));
    let refused = ask(&host, &app, "What is there?").await.unwrap_err();
    assert_eq!(refused.code, Code::NotGranted);
    assert!(host.sql(|c| for_app::all(c).unwrap()).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_assistant_that_is_off_or_has_no_model_says_so_and_sends_nothing() {
    let (host, _, app) = world(&SCOPES);
    host.model().set_plan(PlanSpec::None);
    let none = ask(&host, &app, "Hello?").await.unwrap_err();
    assert_eq!(none.code, Code::NoModel);
    host.model().set_plan(PlanSpec::Local);
    host.sql(|c| ASSISTANT.switch(c, DEVICE, false).unwrap());
    let off = ask(&host, &app, "Hello?").await.unwrap_err();
    assert_eq!(off.code, Code::Paused);
    let args = json!({"kind": "add_task", "title": "Dig", "reason": "why not"});
    let off = call(&host, &app, "suggest", args).await.unwrap_err();
    assert_eq!(off.code, Code::Paused);
    assert!(host.model().sent().is_empty());
    assert!(host.sql(|c| changes::waiting(c).unwrap()).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_app_without_the_ticks_has_neither_tool() {
    let (host, _, app) = world(&READS);
    let args = json!({"kind": "add_task", "title": "Dig", "reason": "why not"});
    for refused in [
        ask(&host, &app, "Hello?").await,
        call(&host, &app, "suggest", args).await,
    ] {
        assert_eq!(refused.unwrap_err().code, Code::UnknownMethod);
    }
    assert!(host.model().sent().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_document_search_that_fails_is_told_to_the_assistant() {
    let (host, _, app) = world(&["documents.text", "assistant.ask"]);
    host.set_engine_ready(false);
    ask(&host, &app, "What about the compost?").await.unwrap();
    assert!(sent(&host).contains("the documents couldn't be searched just now"));
}

#[test]
fn one_question_at_a_time_and_so_many_an_hour() {
    let asking = Asking::default();
    let start = Instant::now();
    let turn = asking.begin(start).unwrap();
    assert_eq!(asking.begin(start).unwrap_err().code, Code::RateLimited);
    drop(turn);
    for _ in 1..ASKS_PER_HOUR {
        drop(asking.begin(start).unwrap());
    }
    assert_eq!(asking.begin(start).unwrap_err().code, Code::RateLimited);
    drop(asking.begin(start + Duration::from_secs(3601)).unwrap());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_suggestion_waits_whatever_the_person_chose_for_small_things() {
    let (host, _, app) = world(&SCOPES);
    host.sql(|c| crate::assistant::Switches::choose_small(c, DEVICE, true).unwrap());
    let tasks = |host: &TestHost| -> (i64, i64) {
        host.sql(|c| {
            c.query_row(
                "SELECT count(*), count(*) FILTER (WHERE status = 'done') FROM tasks",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        })
    };
    for args in [
        json!({"kind": "add_task", "title": "Dig", "project": "Marrow bed", "do_on": "2027-01-04", "reason": "You asked"}),
        json!({"kind": "finish_task", "id": 1, "reason": "I did it"}),
        json!({"kind": "plan_task", "id": 1, "deadline": "2027-01-05", "reason": "Rain"}),
        json!({"kind": "finish_milestone", "id": 1, "reason": "It stands"}),
    ] {
        let said = call(&host, &app, "suggest", args.clone()).await;
        assert_eq!(said.unwrap()["waiting"], true, "{args}");
    }
    assert_eq!(tasks(&host), (1, 0));
    let waits = host.sql(|c| changes::waiting(c).unwrap());
    assert_eq!(waits.len(), 4);
    assert!(waits.iter().all(|w| w.said == "Desk" && !w.small));
    assert_eq!(waits[0].reason, "You asked");
    assert_eq!(host.model().told.load(Ordering::SeqCst), 4);
    // No model has a part in it.
    assert!(host.model().sent().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_suggestion_names_only_what_the_app_may_read() {
    let (host, _, app) = world(&["assistant.suggest"]);
    let listed = super::list_tools(&host, app.bound).await.unwrap();
    let schema = &listed[0]["inputSchema"]["properties"];
    assert_eq!(schema["kind"]["enum"], json!(["add_task"]));
    assert!(schema.get("id").is_none() && schema.get("project").is_none());
    for args in [
        json!({"kind": "finish_task", "id": 1, "reason": "x"}),
        json!({"kind": "plan_task", "id": 1, "do_on": "2027-01-05", "reason": "x"}),
        json!({"kind": "finish_milestone", "id": 1, "reason": "x"}),
        json!({"kind": "add_task", "title": "Dig", "project": "Marrow bed", "reason": "x"}),
        // And what doesn't add up, for any app.
        json!({"kind": "add_task", "title": " ", "reason": "x"}),
        json!({"kind": "add_task", "title": "Dig"}),
        json!({"kind": "add_task", "title": "Dig", "do_on": "monday", "reason": "x"}),
        json!({"kind": "add_task", "title": "Dig", "status": "done", "reason": "x"}),
        json!({"kind": "delete_task", "id": 1, "reason": "x"}),
    ] {
        let refused = call(&host, &app, "suggest", args.clone()).await;
        assert_eq!(refused.unwrap_err().code, Code::BadArgs, "{args}");
    }
    assert!(host.sql(|c| changes::waiting(c).unwrap()).is_empty());
    let fine = json!({"kind": "add_task", "title": "Dig", "reason": "x"});
    call(&host, &app, "suggest", fine).await.unwrap();
}

/// An app's words start no search of the web and no other work of the assistant's: nothing here can.
#[test]
fn the_tools_reach_no_web_search_and_write_no_task() {
    let source = include_str!("to_assistant.rs");
    for never in [
        concat!("web", "search"),
        "web_search",
        "propose(",
        "decide(",
        "add_in",
        "update_in",
        "change_status",
        concat!("people", "::"),
        "for_chat",
        "look_up",
    ] {
        assert!(!source.contains(never), "{never}");
    }
    let edge = include_str!("../../commands/assistant_apps.rs");
    for never in [
        concat!("web", "search"),
        "web_search",
        "for_chat",
        "gather",
        "focus::",
    ] {
        assert!(!edge.contains(never), "{never}");
    }
}
