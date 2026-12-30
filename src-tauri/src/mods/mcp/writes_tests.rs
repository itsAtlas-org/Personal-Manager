// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a connected app may change, through the real dispatcher over a real store: which scopes it takes,
//! that a change is in the log and can be undone, that a refusal changes nothing, and how many it may make.

use std::collections::BTreeSet;

use serde_json::{json, Value};

use super::test_support::{open_vault, pair_app, App};
use super::{clients, tools, writes, SCOPES};
use crate::assistant::changes;
use crate::mods::api::call_fixtures::*;
use crate::mods::api::test_support::TestHost;
use crate::mods::api::{self, Code, ModError, Reply};
use crate::mods::devmode::Here;

fn app(scopes: &[&str]) -> (TestHost, Here, App) {
    let (host, _) = first("atlas.tasker", &[]);
    let here = open_vault(&host);
    let app = pair_app(&host, &here, scopes);
    host.sql(|c| {
        seed_milestone(c, "Alpha", "Launch");
        seed_task(c, "Order bulbs", Some("Alpha"));
        seed_task(c, "Call the bank", None);
    });
    (host, here, app)
}

async fn ask(host: &TestHost, app: &App, tool: &str, args: Value) -> Result<Value, ModError> {
    match api::dispatch(host, app.bound.caller(), tool, &args.to_string()).await {
        Reply::Value { value } => Ok(value),
        Reply::Error { error } => Err(error),
        other => panic!("an app got {other:?}"),
    }
}

/// What every task and milestone says.
fn lists(host: &TestHost) -> Vec<String> {
    host.sql(|c| {
        let mut all = Vec::new();
        for sql in [
            "SELECT json_array(id, title, why, project_name, do_start, do_end, deadline, status) \
               FROM tasks ORDER BY id",
            "SELECT json_array(id, project_name, label, due_date, state, status) \
               FROM project_milestones ORDER BY id",
        ] {
            let mut stmt = c.prepare(sql).unwrap();
            let rows = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
            all.extend(rows.map(|r| r.unwrap()));
        }
        all
    })
}

async fn listed(host: &TestHost, app: &App) -> BTreeSet<String> {
    let tools = super::list_tools(host, app.bound).await.unwrap();
    tools
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn each_change_is_made_logged_under_the_apps_name_and_undone() {
    let (host, _, app) = app(&SCOPES);
    let start = lists(&host);
    for (tool, args, changed) in [
        (
            "add_task",
            json!({"title": "Buy a rake", "project": "alpha", "do_start": "2027-01-02",
                   "deadline": "2027-01-04", "why": "the old one broke"}),
            "",
        ),
        (
            "change_task",
            json!({"id": 1, "title": "Order tulip bulbs", "clear": ["project"], "status": "doing"}),
            "status",
        ),
        ("change_task", json!({"id": 2, "status": "done"}), "status"),
        (
            "add_milestone",
            json!({"name": "Beds dug", "project": "Alpha", "date": "2027-02-01"}),
            "",
        ),
        (
            "change_milestone",
            json!({"id": 1, "name": "Go live", "date": "2027-03-01", "status": "in_progress"}),
            "due_date",
        ),
    ] {
        let told = ask(&host, &app, tool, args.clone())
            .await
            .unwrap_or_else(|e| panic!("{tool} {args}: {e:?}"));
        if changed.is_empty() {
            assert!(told["added"].is_i64(), "{told}");
        } else {
            assert_eq!(told["id"], args["id"]);
            let moved = told["changed"].as_array().unwrap();
            assert!(moved.contains(&json!(changed)), "{told}");
        }
        assert_ne!(lists(&host), start, "{tool}");
        host.sql(|c| {
            let log = changes::log(c, 0, 10).unwrap();
            let made: Vec<_> = log.iter().filter(|e| e.state == "applied").collect();
            assert!(!made.is_empty());
            assert!(made.iter().all(|e| e.said == "Desk"));
            let ids: Vec<i64> = made.iter().map(|e| e.id).collect();
            let (undone, _) = changes::undo(c, &ids, false).unwrap();
            assert_eq!(undone.len(), ids.len());
        });
        assert_eq!(lists(&host), start, "{tool} left something");
    }
    assert!(!host.settled().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_needs_its_own_scope_and_the_one_that_reads_what_it_names() {
    // Reading brings no writing along.
    let reads: Vec<&str> = SCOPES
        .into_iter()
        .filter(|s| !s.ends_with(".write"))
        .collect();
    for (scopes, may) in [
        (reads.as_slice(), &[][..]),
        (&["tasks.write"], &["add_task"]),
        (&["tasks.write", "tasks.read"], &["add_task", "change_task"]),
        (
            &["milestones.write", "projects.read"],
            &["add_milestone", "change_milestone"],
        ),
    ] {
        let (host, _, app) = app(scopes);
        let names = listed(&host, &app).await;
        let start = lists(&host);
        for (tool, args) in [
            ("add_task", json!({"title": "x"})),
            ("change_task", json!({"id": 1, "title": "x"})),
            ("add_milestone", json!({"name": "x", "project": "Alpha"})),
            ("change_milestone", json!({"id": 1, "name": "x"})),
        ] {
            assert_eq!(
                names.contains(tool),
                may.contains(&tool),
                "{scopes:?} {tool}"
            );
            if !may.contains(&tool) {
                let e = ask(&host, &app, tool, args).await.unwrap_err();
                assert_eq!(e.code, Code::UnknownMethod, "{scopes:?} {tool}");
            }
        }
        assert_eq!(lists(&host), start, "{scopes:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_project_is_named_only_by_an_app_that_may_see_projects() {
    let (host, _, app) = app(&["tasks.write", "tasks.read"]);
    let start = lists(&host);
    let mut told = Vec::new();
    for (tool, args) in [
        ("add_task", json!({"title": "x", "project": "Alpha"})),
        ("add_task", json!({"title": "x", "project": "No such"})),
        ("change_task", json!({"id": 1, "project": "Alpha"})),
        ("change_task", json!({"id": 1, "clear": ["project"]})),
    ] {
        told.push(ask(&host, &app, tool, args).await.unwrap_err().message);
    }
    // The same words whether or not there is one.
    assert_eq!(told.iter().collect::<BTreeSet<_>>().len(), 1);
    assert_eq!(lists(&host), start);
    let tools = super::list_tools(&host, app.bound).await.unwrap();
    assert!(!json!(tools).to_string().contains("project"), "{tools:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_call_changes_nothing_and_says_nothing_of_the_apps_words() {
    let (host, _, app) = app(&SCOPES);
    let start = lists(&host);
    for (tool, args) in [
        ("add_task", json!({})),
        ("add_task", json!({"title": "  "})),
        ("add_task", json!({"title": "x", "project": "zebra"})),
        ("add_task", json!({"title": "x", "deadline": "zebra"})),
        ("add_task", json!({"title": "x", "zebra": 1})),
        ("change_task", json!({"id": 1})),
        ("change_task", json!({"id": 99, "title": "x"})),
        (
            "change_task",
            json!({"id": 1, "title": "x", "status": "zebra"}),
        ),
        ("change_task", json!({"id": 1, "clear": ["title"]})),
        ("add_milestone", json!({"name": "x", "project": "zebra"})),
        (
            "change_milestone",
            json!({"id": 1, "name": "x", "status": "zebra"}),
        ),
        ("change_milestone", json!({"id": 1, "date": "2027-02-30"})),
    ] {
        // Past the pause between calls, which has a test of its own.
        let e = host.sql(|c| {
            let client = client(c, &app);
            writes::run(tools::find(tool).unwrap(), c, &client, &args).unwrap_err()
        });
        assert_eq!(e.code, Code::BadArgs, "{tool} {args}");
        assert!(!e.message.contains("zebra"), "{tool} {args}: {}", e.message);
        assert_eq!(lists(&host), start, "{tool} {args}");
    }
    host.sql(|c| assert!(changes::log(c, 0, 10).unwrap().is_empty()));
}

fn client(c: &rusqlite::Connection, app: &App) -> clients::VerifiedClient {
    let scopes: String = c
        .query_row(
            "SELECT scopes FROM mcp_clients WHERE id = ?1",
            [app.id],
            |r| r.get(0),
        )
        .unwrap();
    clients::VerifiedClient {
        id: app.id,
        scopes: serde_json::from_str(&scopes).unwrap(),
    }
}

/// There is no tool that deletes, and no argument that asks for it or reaches a calendar.
#[test]
fn nothing_deletes_and_nothing_reaches_a_calendar() {
    let names: Vec<&str> = writes::TOOLS.iter().map(|t| t.name).collect();
    assert_eq!(
        names,
        [
            "add_task",
            "change_task",
            "add_milestone",
            "change_milestone"
        ]
    );
    let all = clients::VerifiedClient {
        id: 1,
        scopes: SCOPES.iter().map(|s| (*s).to_owned()).collect(),
    };
    for tool in &writes::TOOLS {
        assert!(SCOPES.contains(&tool.scope));
        let schema = tools::input_schema(tool, &all);
        assert_eq!(schema["additionalProperties"], false);
        for (field, _) in schema["properties"].as_object().unwrap() {
            for word in ["delete", "remove", "event", "calendar", "trash", "archive"] {
                assert!(!field.contains(word), "{}.{field}", tool.name);
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_app_makes_ten_changes_at_once_and_two_hundred_a_day() {
    let (host, _, app) = app(&SCOPES);
    let mut made = 0;
    let slow = loop {
        match ask(
            &host,
            &app,
            "add_task",
            json!({"title": format!("Task {made}")}),
        )
        .await
        {
            Ok(_) => made += 1,
            Err(e) => break e,
        }
        assert!(made < 20, "no end to it");
    };
    assert_eq!(slow.code, Code::RateLimited);
    assert!(made >= 10, "{made}");

    host.sql(|c| {
        let client = client(c, &app);
        let tool = tools::find("add_task").unwrap();
        for n in made..writes::CHANGES_PER_DAY {
            let _ = writes::run(tool, c, &client, &json!({"title": format!("Task {n}")})).unwrap();
        }
        let e = writes::run(tool, c, &client, &json!({"title": "One more"})).unwrap_err();
        assert_eq!(e.code, Code::RateLimited);
        // Undoing them doesn't give the app more, and a day later it may again.
        c.execute("UPDATE assistant_changes SET state = 'undone'", [])
            .unwrap();
        assert!(writes::run(tool, c, &client, &json!({"title": "One more"})).is_err());
        c.execute(
            "UPDATE assistant_changes SET decided_at = '2020-01-01T00:00:00.000Z'",
            [],
        )
        .unwrap();
        assert!(writes::run(tool, c, &client, &json!({"title": "One more"})).is_ok());
    });
}

#[tokio::test(flavor = "multi_thread")]
async fn an_app_that_was_revoked_changes_nothing() {
    let (host, here, app) = app(&SCOPES);
    let start = lists(&host);
    host.sql(|c| clients::revoke(c, &here, app.id)).unwrap();
    assert!(ask(&host, &app, "add_task", json!({"title": "x"}))
        .await
        .is_err());
    assert_eq!(lists(&host), start);
}
