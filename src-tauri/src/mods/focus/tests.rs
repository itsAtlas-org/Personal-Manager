// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Focus is answered for the installed mods, over a real store (#1309): who has a panel, what a row
//! written past the call can do, and which address a press opens.

use serde_json::{json, Value};

use super::*;
use crate::mods::api::test_support::{insert_mod, store, ModRow};

const AT: &str = "2026-12-01T09:00:00Z";

pub(super) fn install_as(conn: &Connection, row: &ModRow, contributions: Value) {
    insert_mod(conn, row);
    let manifest: String = conn
        .query_row("SELECT manifest FROM mods WHERE id = ?1", [row.id], |r| {
            r.get(0)
        })
        .unwrap();
    let mut manifest: Value = serde_json::from_str(&manifest).unwrap();
    manifest["contributions"] = contributions;
    conn.execute(
        "UPDATE mods SET manifest = ?2 WHERE id = ?1",
        params![row.id, manifest.to_string()],
    )
    .unwrap();
}

/// A mod with a panel and a tab, its permissions allowed.
fn install(conn: &Connection, id: &'static str, tier: &'static str, permissions: &[&'static str]) {
    install_as(
        conn,
        &ModRow::signed(id, tier, permissions),
        json!({"focus.panel": {"label": "Headlines"}, "nav.tab": {"label": "News"}}),
    );
    for p in permissions {
        conn.execute(
            "INSERT INTO mod_grants(mod_id, permission, decision) VALUES (?1, ?2, 'granted')",
            [id, p],
        )
        .unwrap();
    }
}

fn put(conn: &Connection, mod_id: &str, id: &str, text: &str, url: Option<&str>) {
    conn.execute(
        "INSERT INTO mod_focus_lines(mod_id, id, text, detail, url, updated_at) \
         VALUES (?1, ?2, ?3, 'small', ?4, ?5)",
        params![mod_id, id, text, url, AT],
    )
    .unwrap();
}

fn ids(conn: &Connection) -> Vec<String> {
    let all = panels(conn, true).unwrap();
    all.into_iter().map(|p| p.mod_id).collect()
}

fn of(mod_id: &str) -> ModId {
    ModId::parse(mod_id).unwrap()
}

#[test]
fn a_running_mod_that_declares_a_panel_has_one_with_or_without_lines() {
    let (_dir, conn) = store();
    install(&conn, "atlas.news", "first", &["storage", "links"]);
    install(&conn, "acme.quiet", "second", &["storage"]);
    install_as(
        &conn,
        &ModRow::signed("acme.none", "second", &["storage"]),
        json!({"nav.tab": {"label": "None"}}),
    );
    put(
        &conn,
        "atlas.news",
        "z",
        "First sent",
        Some("https://www.example.org/a?b"),
    );
    put(&conn, "atlas.news", "a", "Then this", None);
    put(
        &conn,
        "acme.none",
        "x",
        "Never said it draws on Focus",
        None,
    );
    let line = |id: &str, text: &str, site: Option<&str>| Line {
        id: id.into(),
        text: text.into(),
        detail: Some("small".into()),
        site: site.map(str::to_owned),
        from: None,
        until: None,
    };
    let panel = |mod_id: &str, updated_at: Option<&str>, lines| Panel {
        opens_here: false,
        mod_id: mod_id.into(),
        label: "Headlines".into(),
        tab: Some("News".into()),
        updated_at: updated_at.map(str::to_owned),
        lines,
    };
    assert_eq!(
        panels(&conn, true).unwrap(),
        [
            panel("acme.quiet", None, vec![]),
            panel(
                "atlas.news",
                Some(AT),
                vec![
                    line("z", "First sent", Some("www.example.org")),
                    line("a", "Then this", None)
                ]
            )
        ]
    );
}

#[test]
fn a_mod_that_is_not_running_has_no_panel_and_gets_it_back_with_its_lines() {
    let (_dir, conn) = store();
    install(&conn, "atlas.news", "first", &["storage", "links"]);
    put(
        &conn,
        "atlas.news",
        "a",
        "Kept",
        Some("https://example.org/"),
    );
    let state = |state: &str| {
        conn.execute("UPDATE mods SET state = ?1", [state]).unwrap();
    };
    for off in ["paused", "parked"] {
        state(off);
        assert!(ids(&conn).is_empty(), "{off}");
        assert_eq!(
            press(&conn, &of("atlas.news"), "a", None, true).unwrap(),
            Press::Nothing
        );
    }
    state("active");
    assert_eq!(panels(&conn, true).unwrap()[0].lines.len(), 1);
    // Installed by PM and not turned on yet.
    conn.execute("UPDATE mods SET consented_at = NULL", [])
        .unwrap();
    assert!(ids(&conn).is_empty());
}

#[test]
fn a_row_written_past_the_call_draws_nothing_and_never_fails_focus() {
    let (_dir, conn) = store();
    install(&conn, "atlas.news", "first", &["storage", "links"]);
    for (id, text) in [
        ("long", "x".repeat(FOCUS_TEXT_MAX_CHARS + 1)),
        ("lines", "a\nb".into()),
        ("hidden", "a\u{202e}b".into()),
        ("empty", String::new()),
    ] {
        put(&conn, "atlas.news", id, &text, None);
    }
    put(&conn, "atlas.news", &"i".repeat(300), "Long id", None);
    put(&conn, "atlas.news", "blob", "x", None);
    conn.execute(
        "UPDATE mod_focus_lines SET text = x'ff00' WHERE id = 'blob'",
        [],
    )
    .unwrap();
    for (id, url) in [
        ("file", "file:///etc/passwd"),
        ("home", "https://127.0.0.1/"),
    ] {
        put(&conn, "atlas.news", id, "Shown, opens nothing", Some(url));
        assert_eq!(
            press(&conn, &of("atlas.news"), id, None, true).unwrap(),
            Press::Nothing
        );
    }
    let lines = panels(&conn, true).unwrap().remove(0).lines;
    let shown: Vec<_> = lines.iter().map(|l| (l.id.as_str(), &l.site)).collect();
    assert_eq!(shown, [("file", &None), ("home", &None)]);
    // More than a mod may send: the first ten of them.
    conn.execute("DELETE FROM mod_focus_lines", []).unwrap();
    for i in 0..200 {
        put(&conn, "atlas.news", &format!("n{i}"), "x", None);
    }
    let lines = panels(&conn, true).unwrap().remove(0).lines;
    assert_eq!(lines.len(), FOCUS_MAX_LINES);
    assert_eq!(lines[0].id, "n0");
}

#[test]
fn a_press_opens_the_stored_address_and_only_while_links_is_on() {
    let (_dir, conn) = store();
    install(&conn, "atlas.news", "first", &["storage", "links"]);
    put(
        &conn,
        "atlas.news",
        "a",
        "Story",
        Some("https://example.org/a"),
    );
    put(&conn, "atlas.news", "b", "No address", None);
    let go = |line: &str| press(&conn, &of("atlas.news"), line, None, true).unwrap();
    assert_eq!(go("a"), Press::Open("https://example.org/a".into()));
    assert_eq!(go("b"), Press::Nothing);
    assert_eq!(go("gone"), Press::Nothing);
    conn.execute(
        "UPDATE mod_grants SET decision = 'denied' WHERE permission = 'links'",
        [],
    )
    .unwrap();
    assert_eq!(go("a"), Press::Nothing);
    assert_eq!(panels(&conn, true).unwrap()[0].lines[0].site, None);
}

/// `shell.openLink`'s rule for a mod that isn't first party: the person sees the whole address first, and
/// their yes is to that address and no other.
#[test]
fn another_makers_mod_asks_first_and_a_yes_is_to_the_address_that_was_shown() {
    let (_dir, conn) = store();
    install(&conn, "acme.feed", "second", &["storage", "links"]);
    put(
        &conn,
        "acme.feed",
        "a",
        "Story",
        Some("https://example.org/a"),
    );
    let go = |agreed| press(&conn, &of("acme.feed"), "a", agreed, true).unwrap();
    let shown = "https://example.org/a";
    assert_eq!(go(None), Press::Ask(shown.into()));
    assert_eq!(go(Some(shown)), Press::Open(shown.into()));
    conn.execute(
        "UPDATE mod_focus_lines SET url = 'https://example.org/b?what=they-read'",
        [],
    )
    .unwrap();
    assert_eq!(
        go(Some(shown)),
        Press::Ask("https://example.org/b?what=they-read".into())
    );
}

/// A line says from when until when it stands, and one whose times nobody can read isn't drawn at all: it might be
/// one that is over.
#[test]
fn a_line_says_how_long_it_stands() {
    let (_dir, conn) = store();
    install(&conn, "atlas.remember", "first", &["storage"]);
    for id in ["always", "a-while", "broken"] {
        put(&conn, "atlas.remember", id, "Get ready", None);
    }
    let until = |id: &str, at: &str| {
        conn.execute(
            "UPDATE mod_focus_lines SET shows_until = ?2 WHERE id = ?1",
            [id, at],
        )
        .unwrap();
    };
    until("a-while", AT);
    until("broken", "tomorrow");
    let lines = panels(&conn, true).unwrap().remove(0).lines;
    let said: Vec<_> = lines
        .iter()
        .map(|l| (l.id.as_str(), l.from.as_deref(), l.until.as_deref()))
        .collect();
    assert_eq!(said, [("always", None, None), ("a-while", None, Some(AT))]);
}

#[test]
fn a_panel_shaped_page_opens_its_mod_in_place_and_is_no_strip() {
    let (_dir, conn) = store();
    for (id, shape) in [("atlas.cards", "page"), ("atlas.lines", "panel")] {
        install_as(
            &conn,
            &ModRow::signed(id, "first", &["storage"]),
            json!({"focus.panel": {"label": "Lines", "shape": shape}}),
        );
    }
    let opens: Vec<(String, bool)> = panels(&conn, true)
        .unwrap()
        .into_iter()
        .map(|p| (p.mod_id, p.opens_here))
        .collect();
    assert_eq!(
        opens,
        [("atlas.cards".into(), true), ("atlas.lines".into(), false)]
    );
}
