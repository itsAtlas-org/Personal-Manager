// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `focus.panel.set` through the real dispatcher over a real store (#1309): the whole panel replaced, never
//! another mod's rows, the manifest as the gate for the panel and for its addresses, and every limit
//! refused and not repaired.

use serde_json::{json, Value};

use super::call_fixtures::*;
use super::test_support::TestHost;
use super::{limits, Code};

const PANEL: &[&str] = &["focus.panel"];

fn news(perms: &[&'static str]) -> (TestHost, String) {
    world("atlas.news", true, "first", perms, PANEL)
}

async fn set(host: &TestHost, s: &str, items: Value) -> super::Reply {
    call(host, s, "focus.panel.set", json!({ "items": items })).await
}

type Row = (String, String, Option<String>, Option<String>);

fn rows(host: &TestHost, mod_id: &str) -> Vec<Row> {
    host.sql(|c| {
        c.prepare(
            "SELECT id, text, detail, url FROM mod_focus_lines WHERE mod_id = ?1 ORDER BY rowid",
        )
        .unwrap()
        .query_map([mod_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .unwrap()
        .map(Result::unwrap)
        .collect()
    })
}

fn told(host: &TestHost) -> usize {
    let settled = host.settled();
    assert!(settled
        .iter()
        .all(|a| !a.tasks && !a.briefing && !a.overlays));
    settled.iter().filter(|a| a.focus).count()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_whole_panel_is_replaced_in_order_and_another_mods_is_left_alone() {
    let (host, s) = news(&["storage", "links"]);
    let other = add_mod(&host, "acme.other", true, "second", &["storage"], PANEL);
    value(set(&host, &other, json!([{"id": "b", "text": "Theirs"}])).await);
    let v = value(
        set(
            &host,
            &s,
            json!([
                {"id": "b", "text": "Second story", "detail": "A paper, 09:00", "url": "HTTPS://Example.org:443/x"},
                {"id": "a", "text": "<b>First</b> **story**", "detail": null}
            ]),
        )
        .await,
    );
    assert_eq!(v, json!({"count": 2}));
    assert_eq!(told(&host), 2);
    // The address kept is the parsed one, and markup is only characters.
    assert_eq!(
        rows(&host, "atlas.news"),
        [
            (
                "b".into(),
                "Second story".into(),
                Some("A paper, 09:00".into()),
                Some("https://example.org/x".into())
            ),
            ("a".into(), "<b>First</b> **story**".into(), None, None)
        ]
    );
    value(set(&host, &s, json!([])).await);
    assert!(rows(&host, "atlas.news").is_empty());
    assert_eq!(rows(&host, "acme.other").len(), 1);
}

/// The time PM shows is when the mod last sent its lines, so the same ones move it, but a loop of them
/// writes nothing and tells nobody.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_same_lines_again_move_the_time_and_not_in_a_loop() {
    let (host, s) = news(&["storage"]);
    let lines = || json!([{"id": "a", "text": "One"}, {"id": "b", "text": "Two"}]);
    for _ in 0..3 {
        value(set(&host, &s, lines()).await);
        assert_eq!(told(&host), 1);
    }
    let at = |host: &TestHost| -> String {
        host.sql(|c| {
            c.query_row("SELECT min(updated_at) FROM mod_focus_lines", [], |r| {
                r.get(0)
            })
            .unwrap()
        })
    };
    for old in ["2026-01-01T00:00:00Z", "2999-01-01T00:00:00Z", "soon"] {
        host.sql(|c| {
            c.execute("UPDATE mod_focus_lines SET updated_at = ?1", [old])
                .unwrap()
        });
        let before = told(&host);
        value(set(&host, &s, lines()).await);
        assert_eq!(told(&host), before + 1, "{old}");
        assert_ne!(at(&host), old);
    }
    // Another order is another panel.
    let before = told(&host);
    value(
        set(
            &host,
            &s,
            json!([{"id": "b", "text": "Two"}, {"id": "a", "text": "One"}]),
        )
        .await,
    );
    assert_eq!(told(&host), before + 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_strip_may_hold_a_long_list_and_a_panel_only_a_screenful() {
    let (host, s) = news(&["storage"]);
    let lines = |n: usize| {
        let all: Vec<Value> = (0..n)
            .map(|i| json!({"id": i.to_string(), "text": "x"}))
            .collect();
        json!(all)
    };
    let refused = |r| code(r) == Code::BadArgs;
    assert!(refused(
        set(&host, &s, lines(limits::FOCUS_MAX_LINES + 1)).await
    ));
    let shape = |shape: Value| {
        host.sql(|c| {
            c.execute(
                "UPDATE mods SET manifest = json_set(manifest, \
                 '$.contributions.\"focus.panel\".shape', json(?1))",
                [shape.to_string()],
            )
            .unwrap()
        })
    };
    shape(json!("panel"));
    assert!(refused(
        set(&host, &s, lines(limits::FOCUS_MAX_LINES + 1)).await
    ));
    shape(json!("strip"));
    let most = limits::FOCUS_STRIP_MAX_LINES;
    value(set(&host, &s, lines(most)).await);
    assert!(refused(set(&host, &s, lines(most + 1)).await));
    assert_eq!(rows(&host, "atlas.news").len(), most);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mod_without_the_panel_is_refused_and_so_is_an_address_without_links() {
    for contributions in [&[][..], &["nav.tab"][..], &["calendar.overlay"][..]] {
        let (host, s) = world("atlas.news", true, "first", &["storage"], contributions);
        let e = error(set(&host, &s, json!([{"id": "a", "text": "x"}])).await);
        assert_eq!(e.code, Code::NotGranted, "{contributions:?}");
        assert!(rows(&host, "atlas.news").is_empty());
    }
    let (host, s) = news(&["storage"]);
    let link = json!([{"id": "a", "text": "x", "url": "https://example.org/"}]);
    let e = error(set(&host, &s, link.clone()).await);
    assert_eq!(e.code, Code::NotGranted);
    assert!(rows(&host, "atlas.news").is_empty());
    // Asked for and turned off since: the lines still come.
    let (host, s) = news(&["storage", "links"]);
    host.sql(|c| {
        c.execute(
            "UPDATE mod_grants SET decision = 'denied' WHERE permission = 'links'",
            [],
        )
        .unwrap()
    });
    value(set(&host, &s, link).await);
    assert_eq!(rows(&host, "atlas.news").len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bad_input_is_refused_whole_and_never_repaired() {
    let (host, s) = news(&["storage", "links"]);
    value(set(&host, &s, json!([{"id": "kept", "text": "Kept"}])).await);
    let line = |over: Value| {
        let mut v = json!({"id": "a", "text": "x"});
        v.as_object_mut()
            .unwrap()
            .extend(over.as_object().unwrap().clone());
        v
    };
    let long = |n: usize| "x".repeat(n);
    let many: Vec<Value> = (0..=limits::FOCUS_MAX_LINES)
        .map(|i| line(json!({"id": i.to_string()})))
        .collect();
    let bad = [
        json!(many),
        json!([line(json!({})), line(json!({}))]),
        json!([line(json!({"id": ""}))]),
        json!([line(json!({"id": long(limits::FOCUS_ID_MAX_CHARS + 1)}))]),
        json!([line(json!({"text": ""}))]),
        json!([line(json!({"text": " x"}))]),
        json!([line(json!({"text": "two\nlines"}))]),
        json!([line(json!({"text": "turned \u{202e}round"}))]),
        json!([line(
            json!({"text": long(limits::FOCUS_TEXT_MAX_CHARS + 1)})
        )]),
        json!([line(json!({"detail": ""}))]),
        json!([line(
            json!({"detail": long(limits::FOCUS_DETAIL_MAX_CHARS + 1)})
        )]),
        json!([line(json!({"url": "http://example.org/"}))]),
        json!([line(json!({"url": "https://localhost/"}))]),
        json!([line(json!({"url": "javascript:alert(1)"}))]),
        // Allowed as typed, too long once PM has written it out.
        json!([line(
            json!({"url": format!("https://example.org/{}", "\u{e9}".repeat(900))})
        )]),
        json!([line(json!({"html": "<b>x</b>"}))]),
    ];
    for items in bad {
        let e = error(set(&host, &s, items.clone()).await);
        assert_eq!(e.code, Code::BadArgs, "{items}");
    }
    assert_eq!(rows(&host, "atlas.news")[0].0, "kept");
    // And the largest there may be is taken.
    let most: Vec<Value> = (0..limits::FOCUS_MAX_LINES)
        .map(|i| {
            json!({"id": i.to_string(), "text": long(limits::FOCUS_TEXT_MAX_CHARS),
                   "detail": long(limits::FOCUS_DETAIL_MAX_CHARS)})
        })
        .collect();
    value(set(&host, &s, json!(most)).await);
    assert_eq!(rows(&host, "atlas.news").len(), limits::FOCUS_MAX_LINES);
}

/// A line can be there for a while only. The times are kept in UTC, the same ones again are no news, and what can't be
/// one is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_line_can_stand_for_a_while() {
    let (host, s) = news(&["storage"]);
    let line = |from: Value, until: Value| json!([{"id": "a", "text": "Get ready", "from": from, "until": until}]);
    let times = |host: &TestHost| -> (Option<String>, Option<String>) {
        host.sql(|c| {
            c.query_row(
                "SELECT shows_from, shows_until FROM mod_focus_lines",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        })
    };
    let (from, until) = ("2026-12-01T08:00:00+01:00", "2026-12-02T10:30:00.250Z");
    value(set(&host, &s, line(json!(from), json!(until))).await);
    let stored = (
        Some("2026-12-01T07:00:00Z".to_owned()),
        Some("2026-12-02T10:30:00Z".to_owned()),
    );
    assert_eq!(times(&host), stored);
    let before = told(&host);
    value(set(&host, &s, line(json!(from), json!(until))).await);
    assert_eq!(told(&host), before, "the same again");
    value(set(&host, &s, line(Value::Null, json!(until))).await);
    assert_eq!(times(&host), (None, stored.1.clone()));
    assert_eq!(told(&host), before + 1);
    for (from, until) in [
        (json!("2026-12-01"), Value::Null),
        (Value::Null, json!("soon")),
        (json!(until), json!(from)),
        (json!(from), json!(from)),
    ] {
        assert_eq!(code(set(&host, &s, line(from, until)).await), Code::BadArgs);
    }
    // Each line of a strip has a day of its own, which PM picks.
    host.sql(|c| {
        c.execute(
            "UPDATE mods SET manifest = json_set(manifest, '$.contributions.\"focus.panel\".shape', 'strip')",
            [],
        )
        .unwrap()
    });
    assert_eq!(
        code(set(&host, &s, line(Value::Null, json!(until))).await),
        Code::BadArgs
    );
}
