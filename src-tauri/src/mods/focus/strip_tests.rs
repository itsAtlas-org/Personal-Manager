// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which line the strip shows on which day, over a real store (#1272).

use rusqlite::params;
use serde_json::json;

use super::super::panels;
use super::super::tests::install_as;
use super::*;
use crate::mods::api::test_support::{store, ModRow};

fn strip_mod(conn: &Connection, id: &'static str, lines: &[&str]) {
    install_as(
        conn,
        &ModRow::signed(id, "second", &["storage"]),
        json!({"focus.panel": {"label": "Quotes", "shape": "strip"}, "nav.tab": {"label": "Mine"}}),
    );
    send(conn, id, lines);
}

/// What `focus.panel.set` leaves behind. A line's text is its id.
fn send(conn: &Connection, id: &str, lines: &[&str]) {
    conn.execute("DELETE FROM mod_focus_lines WHERE mod_id = ?1", [id])
        .unwrap();
    for line in lines {
        conn.execute(
            "INSERT INTO mod_focus_lines(mod_id, id, text, detail, url, updated_at) \
             VALUES (?1, ?2, ?2, NULL, NULL, '2026-12-01T09:00:00Z')",
            params![id, line],
        )
        .unwrap();
    }
}

fn on(conn: &Connection, day: u32) -> Option<String> {
    let shown = today(conn, true, &format!("2026-12-{day:02}")).unwrap()?;
    Some(format!("{}:{}", shown.from.mod_id, shown.line.text))
}

fn days(conn: &Connection, days: std::ops::RangeInclusive<u32>) -> Vec<String> {
    days.map(|d| on(conn, d).unwrap()).collect()
}

#[test]
fn one_line_a_day_and_round_again_only_after_the_last() {
    let (_dir, conn) = store();
    assert_eq!(on(&conn, 1), None);
    strip_mod(&conn, "acme.quotes", &["one", "two", "three"]);
    assert_eq!(on(&conn, 1).as_deref(), Some("acme.quotes:one"));
    assert_eq!(on(&conn, 1).as_deref(), Some("acme.quotes:one"));
    // Days PM wasn't opened on cost no line.
    assert_eq!(on(&conn, 9).as_deref(), Some("acme.quotes:two"));
    assert_eq!(
        days(&conn, 10..=12),
        ["acme.quotes:three", "acme.quotes:one", "acme.quotes:two"]
    );
    let shown = today(&conn, true, "2026-12-12").unwrap().unwrap();
    assert_eq!(
        shown.from,
        From {
            mod_id: "acme.quotes".into(),
            label: "Quotes".into(),
            tab: Some("Mine".into())
        }
    );
    // It is the strip's and not a panel too.
    assert_eq!(panels(&conn, true).unwrap(), []);
}

#[test]
fn a_changed_list_keeps_todays_line_and_goes_on_from_there() {
    let (_dir, conn) = store();
    strip_mod(&conn, "acme.quotes", &["one", "two", "three"]);
    assert_eq!(on(&conn, 1).as_deref(), Some("acme.quotes:one"));
    send(&conn, "acme.quotes", &["zero", "one", "two", "three"]);
    assert_eq!(days(&conn, 1..=2), ["acme.quotes:one", "acme.quotes:two"]);
    // Today's was taken out: the one that followed it stands in its place, today already.
    send(&conn, "acme.quotes", &["zero", "one", "three"]);
    assert_eq!(
        days(&conn, 2..=3),
        ["acme.quotes:three", "acme.quotes:zero"]
    );
    send(&conn, "acme.quotes", &[]);
    assert_eq!(on(&conn, 3), None);
    send(&conn, "acme.quotes", &["new"]);
    assert_eq!(on(&conn, 3).as_deref(), Some("acme.quotes:new"));
}

#[test]
fn several_mods_take_turns_and_one_that_is_paused_is_passed_over() {
    let (_dir, conn) = store();
    strip_mod(&conn, "acme.a", &["1", "2"]);
    strip_mod(&conn, "acme.b", &["x", "y"]);
    strip_mod(&conn, "acme.empty", &[]);
    assert_eq!(
        days(&conn, 1..=4),
        ["acme.a:1", "acme.b:x", "acme.a:2", "acme.b:y"]
    );
    conn.execute("UPDATE mods SET state = 'paused' WHERE id = 'acme.b'", [])
        .unwrap();
    // The day's own line went with its mod, and doesn't take over the day again when it is back.
    assert_eq!(on(&conn, 4).as_deref(), Some("acme.a:1"));
    conn.execute("UPDATE mods SET state = 'active' WHERE id = 'acme.b'", [])
        .unwrap();
    assert_eq!(on(&conn, 4).as_deref(), Some("acme.a:1"));
}

#[test]
fn a_line_that_only_waits_keeps_its_turn() {
    let (_dir, conn) = store();
    strip_mod(&conn, "acme.quotes", &["one", "two"]);
    let waits = |day: &str| waiting(&conn, day).unwrap().unwrap().line.text;
    assert_eq!(on(&conn, 1).as_deref(), Some("acme.quotes:one"));
    assert_eq!([waits("2026-12-02"), waits("2026-12-03")], ["two", "two"]);
    assert_eq!(on(&conn, 4).as_deref(), Some("acme.quotes:two"));
}

#[test]
fn a_line_that_was_sent_away_makes_room_for_the_next() {
    use crate::focus_shown::{hide, unhide, Away};
    let (_dir, conn) = store();
    strip_mod(&conn, "acme.quotes", &["one", "two", "three"]);
    assert_eq!(days(&conn, 1..=2), ["acme.quotes:one", "acme.quotes:two"]);
    let key = today(&conn, true, "2026-12-02").unwrap().unwrap().key;
    hide(&conn, &key, Away::Until("2026-12-06".parse().unwrap())).unwrap();
    assert_eq!(
        days(&conn, 2..=4),
        ["acme.quotes:three", "acme.quotes:one", "acme.quotes:three"]
    );
    // Taken back, it is the line of the day again.
    unhide(&conn, &key).unwrap();
    put_back(&conn, "2026-12-04", &key).unwrap();
    assert_eq!(on(&conn, 4).as_deref(), Some("acme.quotes:two"));
    // With all of them gone there is no line.
    for text in ["one", "two", "three"] {
        let key = crate::focus_shown::key_of(None, text);
        hide(&conn, &key, Away::ForGood).unwrap();
    }
    assert_eq!(on(&conn, 5), None);
}

#[test]
fn a_row_nobody_can_read_starts_the_lists_again() {
    let (_dir, conn) = store();
    strip_mod(&conn, "acme.quotes", &["one", "two"]);
    for bad in [
        "",
        "[]",
        "{\"at\": 3}",
        "{\"day\":\"2026-12-01\",\"of\":\"acme.quotes\"}",
    ] {
        crate::db::set_setting(&conn, KEY, bad).unwrap();
        assert_eq!(on(&conn, 1).as_deref(), Some("acme.quotes:one"), "{bad}");
    }
}
