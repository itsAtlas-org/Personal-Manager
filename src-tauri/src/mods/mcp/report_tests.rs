// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own report for a connected app, through the real dispatcher: each tick shows what it says and no more.

use serde_json::{json, Value};

use super::test_support::{open_vault, pair_app, App};
use crate::mods::api::test_support::TestHost;
use crate::mods::api::{Code, ModError, Reply};

/// A host with a failure, a thing done and a line to the assistant in its record, and an app with `scopes`.
fn world(scopes: &[&str]) -> (TestHost, App) {
    let host = TestHost::new();
    let here = open_vault(&host);
    let app = pair_app(&host, &here, scopes);
    let now = chrono::Utc::now().timestamp();
    // Nothing began a run in a test, so this installation has no name.
    host.sql(|c| {
        c.execute_batch(&format!(
            "INSERT INTO record_runs(id, install, token, began, version, system) \
               VALUES (1, '', 'a', {now} - 60, '3.0.0', 'linux'), (2, 'another', 'b', {now} - 60, '9.9.9', 'mac'); \
             INSERT INTO record_events(run, kind, what, place, screen, words, first_at, last_at, times, total_ms, worst_ms) \
               VALUES (1, 'failed', 'list_mail', '', 'mail', 'no file Letter to Ada', {now}, {now}, 1, 0, 0), \
                      (1, 'did', 'add_task', '', 'focus', '', {now}, {now}, 1, 0, 0); \
             INSERT INTO record_asked(install, at, version, line) VALUES ('', {now}, '3.0.0', 'call Grace');"
        ))
        .unwrap();
    });
    (host, app)
}

async fn report(host: &TestHost, app: &App, args: Value) -> Result<String, ModError> {
    let bound = app.bound;
    let args = args.to_string();
    let answer = super::dispatch(host, bound.client, bound.store_epoch, "pm_report", &args).await?;
    let Reply::Value { value } = answer else {
        panic!("an app got {answer:?}");
    };
    assert_eq!(value["truncated"], false);
    Ok(value["report"].as_str().unwrap().to_owned())
}

#[tokio::test(flavor = "multi_thread")]
async fn the_report_has_no_words_without_the_tick_for_them() {
    let (host, app) = world(&["record.read"]);
    let text = report(&host, &app, json!({})).await.unwrap();
    for there in ["list_mail", "add_task", "3.0.0"] {
        assert!(text.contains(there), "{there}\n{text}");
    }
    for word in ["Ada", "Grace", "9.9.9"] {
        assert!(!text.contains(word), "{word}\n{text}");
    }
    let refused = report(&host, &app, json!({ "words": true })).await;
    assert_eq!(refused.unwrap_err().code, Code::BadArgs);
    let refused = report(&host, &app, json!({ "days": 400 })).await;
    assert_eq!(refused.unwrap_err().code, Code::BadArgs);
}

#[tokio::test(flavor = "multi_thread")]
async fn with_both_ticks_the_words_come_when_they_are_asked_for() {
    let (host, app) = world(&["record.read", "record.words"]);
    let text = report(&host, &app, json!({ "days": 1 })).await.unwrap();
    assert!(!text.contains("Ada") && !text.contains("Grace"));
    let text = report(&host, &app, json!({ "words": true })).await.unwrap();
    assert!(text.contains("Letter to Ada") && text.contains("You typed: call Grace"));
    assert!(!text.contains("9.9.9"), "another computer's record");
}

#[tokio::test(flavor = "multi_thread")]
async fn no_other_tick_brings_the_report_along() {
    let others: Vec<&str> = super::SCOPES
        .into_iter()
        .filter(|s| !s.starts_with("record."))
        .collect();
    let (host, app) = world(&others);
    let refused = report(&host, &app, json!({})).await;
    assert_eq!(refused.unwrap_err().code, Code::UnknownMethod);
}
