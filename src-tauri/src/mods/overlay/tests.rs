// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the Calendar is answered for the installed mods, over a real store (#1274): who has a group,
//! under which name, and that what guards the Pinboard's rows guards every mod's.

use rusqlite::params;
use serde_json::{json, Value};

use super::*;
use crate::mods::api::test_support::{insert_mod, store, ModRow};

fn entry(id: &str, date: &str, label: &str) -> Entry {
    Entry {
        id: id.into(),
        date: date.into(),
        label: label.into(),
        twin: None,
    }
}

/// An installed mod whose manifest contributes `contributions`.
fn install(conn: &Connection, id: &'static str, contributions: Value) {
    insert_mod(conn, &ModRow::signed(id, "third", &["storage"]));
    let manifest: String = conn
        .query_row("SELECT manifest FROM mods WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .unwrap();
    let mut manifest: Value = serde_json::from_str(&manifest).unwrap();
    manifest["contributions"] = contributions;
    conn.execute(
        "UPDATE mods SET manifest = ?2 WHERE id = ?1",
        params![id, manifest.to_string()],
    )
    .unwrap();
}

fn drawing(label: &str) -> Value {
    json!({"calendar.overlay": {"label": label}})
}

fn publish(conn: &Connection, mod_id: &str, id: &str, date: &str, label: &str) {
    conn.execute(
        "INSERT INTO mod_overlay(mod_id, id, date, label) VALUES (?1, ?2, ?3, ?4)",
        params![mod_id, id, date, label],
    )
    .unwrap();
}

fn set_state(conn: &Connection, id: &str, state: &str) {
    conn.execute(
        "UPDATE mods SET state = ?2 WHERE id = ?1",
        params![id, state],
    )
    .unwrap();
}

fn sources(conn: &Connection) -> Vec<String> {
    overlays(conn)
        .unwrap()
        .into_iter()
        .map(|o| o.source)
        .collect()
}

fn mark_moved(conn: &Connection) {
    crate::db::set_setting(conn, "pinboard_moved_sha", &"a".repeat(64)).unwrap();
}

fn keep_board(conn: &Connection, items: Value) {
    let board =
        json!({"version": 1, "widgets": [{"id": "w1", "kind": "timeline", "items": items}]});
    crate::db::set_setting(conn, pinboard_legacy::BOARD_KEY, &board.to_string()).unwrap();
}

#[test]
fn the_pinboard_then_every_mod_that_declares_an_overlay_each_with_its_own_rows() {
    let (_dir, conn) = store();
    install(&conn, "acme.habits", drawing("Habits"));
    install(
        &conn,
        "acme.birthdays",
        json!({"calendar.overlay": {"label": "Birthdays"}, "nav.tab": {"label": "Party"}}),
    );
    // Installed and never said it draws: no group, though rows are planted under its name.
    install(
        &conn,
        "acme.silent",
        json!({"nav.tab": {"label": "Silent"}}),
    );
    install(&conn, PINBOARD_MOD_ID, drawing("Pinboard"));
    mark_moved(&conn);
    publish(&conn, "acme.habits", "h1", "2026-12-02", "Run");
    publish(&conn, "acme.birthdays", "h1", "2026-12-03", "Ramit");
    publish(&conn, "acme.silent", "s1", "2026-12-04", "never drawn");
    publish(&conn, PINBOARD_MOD_ID, "w1:i1", "2026-12-01", "ship");
    assert_eq!(
        overlays(&conn).unwrap(),
        [
            Overlay {
                source: "pm:pinboard".into(),
                label: "Pinboard".into(),
                tab: Some("Pinboard".into()),
                entries: vec![entry("w1:i1", "2026-12-01", "ship")],
                events: vec![],
            },
            Overlay {
                source: "mod:acme.birthdays".into(),
                label: "Birthdays".into(),
                tab: Some("Party".into()),
                entries: vec![entry("h1", "2026-12-03", "Ramit")],
                events: vec![],
            },
            Overlay {
                source: "mod:acme.habits".into(),
                label: "Habits".into(),
                tab: None,
                entries: vec![entry("h1", "2026-12-02", "Run")],
                events: vec![],
            },
        ]
    );
    // The wire shape the page reads.
    assert_eq!(
        serde_json::to_value(&overlays(&conn).unwrap()[2]).unwrap(),
        json!({"source": "mod:acme.habits", "label": "Habits", "tab": null,
               "entries": [{"id": "h1", "date": "2026-12-02", "label": "Run"}]})
    );
}

#[test]
fn a_mod_with_nothing_published_still_has_its_row() {
    let (_dir, conn) = store();
    install(&conn, "acme.habits", drawing("Habits"));
    let got = overlays(&conn).unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].source, "mod:acme.habits");
    assert_eq!(got[0].entries, vec![]);
}

#[test]
fn a_paused_mod_draws_nothing_and_its_rows_are_back_when_the_pause_ends() {
    let (_dir, conn) = store();
    install(&conn, "acme.habits", drawing("Habits"));
    install(&conn, "acme.other", drawing("Other"));
    install(&conn, PINBOARD_MOD_ID, drawing("Pinboard"));
    mark_moved(&conn);
    publish(&conn, "acme.habits", "h1", "2026-12-02", "Run");
    publish(&conn, PINBOARD_MOD_ID, "w1:i1", "2026-12-01", "ship");
    let before = overlays(&conn).unwrap();
    assert_eq!(before.len(), 3);

    set_state(&conn, "acme.habits", store::STATE_PAUSED);
    assert_eq!(sources(&conn), ["pm:pinboard", "mod:acme.other"]);
    set_state(&conn, PINBOARD_MOD_ID, store::STATE_PAUSED);
    assert_eq!(sources(&conn), ["mod:acme.other"]);

    set_state(&conn, "acme.habits", store::STATE_ACTIVE);
    set_state(&conn, PINBOARD_MOD_ID, store::STATE_ACTIVE);
    assert_eq!(overlays(&conn).unwrap(), before);
}

/// A paused Pinboard whose board never moved: the stored board is its dates too.
#[test]
fn a_paused_pinboard_does_not_fall_back_to_the_board_pm_still_holds() {
    let (_dir, conn) = store();
    install(&conn, PINBOARD_MOD_ID, drawing("Pinboard"));
    keep_board(
        &conn,
        json!([{"id": "i1", "date": "2026-12-01", "label": "ship"}]),
    );
    assert_eq!(sources(&conn), ["pm:pinboard"]);
    set_state(&conn, PINBOARD_MOD_ID, store::STATE_PAUSED);
    assert_eq!(sources(&conn), Vec::<String>::new());
}

/// A parked mod's dates stay (nobody switched it off), but it can't run, so nothing opens its tab.
#[test]
fn a_mod_that_is_not_running_keeps_its_dates_and_offers_no_tab() {
    let (_dir, conn) = store();
    install(
        &conn,
        "acme.habits",
        json!({"calendar.overlay": {"label": "Habits"}, "nav.tab": {"label": "Habits"}}),
    );
    publish(&conn, "acme.habits", "h1", "2026-12-02", "Run");
    assert_eq!(overlays(&conn).unwrap()[0].tab.as_deref(), Some("Habits"));
    set_state(&conn, "acme.habits", store::STATE_PARKED);
    let got = overlays(&conn).unwrap();
    assert_eq!(got[0].entries.len(), 1);
    assert_eq!(got[0].tab, None);
    // Not turned on yet.
    set_state(&conn, "acme.habits", store::STATE_ACTIVE);
    conn.execute("UPDATE mods SET consented_at = NULL", [])
        .unwrap();
    assert_eq!(overlays(&conn).unwrap()[0].tab, None);
}

#[test]
fn a_board_still_in_pm_draws_with_no_mod_and_only_while_it_has_dates() {
    let (_dir, conn) = store();
    assert_eq!(sources(&conn), Vec::<String>::new(), "no board, no row");
    keep_board(&conn, json!([{"id": "i1", "label": "no date"}]));
    assert_eq!(
        sources(&conn),
        Vec::<String>::new(),
        "no dates on it, no row"
    );
    keep_board(
        &conn,
        json!([{"id": "i1", "date": "2026-12-01", "label": "ship"}]),
    );
    let got = overlays(&conn).unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].source, "pm:pinboard");
    assert_eq!(got[0].entries, [entry("w1:i1", "2026-12-01", "ship")]);
    // Moved, and the mod uninstalled since: the snapshot is nobody's dates.
    mark_moved(&conn);
    assert_eq!(sources(&conn), Vec::<String>::new());
}

/// What a shared vault's member can write straight to the table, for a mod that is not the Pinboard.
#[test]
fn rows_planted_past_what_the_call_allows_never_reach_the_calendar() {
    let (_dir, conn) = store();
    install(&conn, "acme.habits", drawing("Habits"));
    publish(&conn, "acme.habits", "good", "2026-12-01", "kept");
    conn.execute_batch(
        "INSERT INTO mod_overlay(mod_id, id, date, label) VALUES
            ('acme.habits', 'month13', '2026-13-45', 'no such day'),
            ('acme.habits', '', '2026-12-02', 'empty id'),
            ('acme.habits', 'blob', '2026-12-05', X'FFFE');
         INSERT INTO mod_overlay(mod_id, id, date, label)
            SELECT 'acme.habits', 'huge', '2026-12-04', replace(hex(zeroblob(3000000)), '00', 'ab');
         WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12000)
         INSERT INTO mod_overlay(mod_id, id, date, label)
            SELECT 'acme.habits', 'bulk:' || i, '2027-01-01', 'row ' || i FROM n;",
    )
    .unwrap();
    let got = overlays(&conn).unwrap().remove(0).entries;
    assert_eq!(got.len(), OVERLAY_MAX_ENTRIES);
    assert_eq!(got[0], entry("good", "2026-12-01", "kept"));
    assert_eq!(
        got[1].id, "huge",
        "the three rows between them draw nothing"
    );
    assert_eq!(got[1].label.chars().count(), OVERLAY_LABEL_MAX_CHARS);
}

/// The names on the row are the mod's to choose, and a hand-edited manifest is past the install check.
#[test]
fn the_names_are_one_short_plain_line_and_fall_back_to_the_mods_own() {
    let (_dir, conn) = store();
    install(&conn, "acme.long", drawing(&"ab".repeat(500)));
    install(&conn, "acme.hidden", drawing("Due\u{202e}\ndates"));
    install(&conn, "acme.blank", drawing("\u{200b}\u{200b}"));
    let labels: Vec<String> = overlays(&conn)
        .unwrap()
        .into_iter()
        .map(|o| o.label)
        .collect();
    // By id: blank, hidden, long. `insert_mod` names every mod "Test".
    assert_eq!(labels, ["Test", "Due dates", &"ab".repeat(20)]);
}

/// One row nobody can read costs that mod its group and nobody else theirs.
#[test]
fn a_damaged_mod_row_draws_nothing_and_fails_nothing() {
    let (_dir, conn) = store();
    for id in ["acme.a", "acme.b", "acme.c", "acme.d", "acme.good"] {
        install(&conn, id, drawing("Fine"));
    }
    for (id, manifest) in [
        ("acme.a", "{not json"),
        ("acme.b", "{\"contributions\": {\"calendar.overlay\": 3}}"),
        (
            "acme.c",
            "{\"contributions\": {\"calendar.overlay\": {\"label\": 7}}}",
        ),
    ] {
        conn.execute(
            "UPDATE mods SET manifest = ?2 WHERE id = ?1",
            params![id, manifest],
        )
        .unwrap();
    }
    conn.execute(
        "UPDATE mods SET manifest = CAST(manifest AS BLOB) WHERE id = 'acme.d'",
        [],
    )
    .unwrap();
    assert_eq!(sources(&conn), ["mod:acme.good"]);
}

/// Both places a change comes from tell every window: whatever changes the installed mods, and a
/// mod's publish once it is committed. No test here has an app to hear it, so the calls are pinned.
#[test]
fn a_change_to_the_mods_and_a_publish_are_both_announced_to_every_window() {
    let body = |source: &'static str, opening: &str| {
        let from = source.find(opening).expect(opening);
        &source[from..from + source[from..].find("\n}").unwrap()]
    };
    let refresh = body(include_str!("../refresh.rs"), "pub fn emit_changed(");
    assert!(refresh.contains("super::overlay::announce_changed(app);"));
    let settle = body(
        include_str!("../../milestones/ops.rs"),
        "impl Aftermath {\n",
    );
    assert!(
        settle.contains("if self.overlays {\n            mods::overlay::announce_changed(app);")
    );
    // To all of them: `emit`, not the main window's `emit_to`.
    let announce = body(include_str!("../overlay.rs"), "pub fn announce_changed(");
    assert!(announce.contains("app.emit(OVERLAYS_CHANGED, ())"));
}

#[test]
fn no_more_than_a_bounded_number_of_mods_is_read() {
    let (_dir, conn) = store();
    install(&conn, "acme.first", drawing("First"));
    conn.execute(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60)
         INSERT INTO mods(id, name, version, tier, author, source_repo, source_commit, signed,
                          install_id, installed_from, package_sha256, manifest, files, state,
                          consented_at)
         SELECT 'bulk.m' || i, name, version, tier, author, source_repo, source_commit, signed,
                install_id, installed_from, package_sha256, manifest, files, state, consented_at
         FROM mods, n WHERE id = 'acme.first'",
        [],
    )
    .unwrap();
    let got = sources(&conn);
    assert_eq!(got.len(), MAX_MODS);
    assert_eq!(got[0], "mod:acme.first");
}

/// A day PM keeps in the person's Google Calendar for the mod is marked with that calendar, so it is drawn
/// once (#1405). Another day, another item and the last day to cancel aren't.
#[test]
fn a_day_the_synced_calendar_shows_is_marked_with_it() {
    use crate::mod_calendar_sync::{set_state as set_sync, Link, State};
    const CAL: &str = "gcal:me@example.com:bills";
    let (_dir, conn) = store();
    install(&conn, "atlas.finances", drawing("Finances"));
    for (id, date) in [
        ("a1:2027-01-15", "2027-01-15"),
        ("a1:2027-02-15", "2027-02-15"),
        ("a1:cancel:2027-01-15", "2027-01-15"),
        ("b2:2027-01-15", "2027-01-15"),
    ] {
        publish(&conn, "atlas.finances", id, date, "Example");
    }
    crate::calendar::upsert_source(&conn, "gcal:me", "google", Some("me"), "me").unwrap();
    conn.execute(
        "INSERT INTO calendars(id, source_id, provider, remote_id, name) \
         VALUES (?1, 'gcal:me', 'google', 'bills', 'Bills')",
        [CAL],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO calendar_events(id, calendar_id, summary, start, series_id, recurring) \
         VALUES ('e1_1', ?1, 'Example', '2027-01-15', 'e1', 1)",
        [CAL],
    )
    .unwrap();
    let twins = |conn: &Connection| -> Vec<bool> {
        let all = overlays(conn).unwrap();
        let mine = all
            .iter()
            .find(|o| o.source == "mod:atlas.finances")
            .unwrap();
        mine.entries
            .iter()
            .map(|e| e.twin.as_deref() == Some(CAL))
            .collect()
    };
    assert_eq!(twins(&conn), [false; 4]);
    let link = Link {
        event: "e1".into(),
        made: true,
        sending: false,
        item: None,
        seen: None,
        edit: None,
        keep: false,
    };
    let state = State {
        calendar: CAL.into(),
        links: [("a1".to_string(), link)].into(),
        ..State::default()
    };
    set_sync(&conn, "atlas.finances", &state).unwrap();
    assert_eq!(twins(&conn), [true, false, false, false]);
}

/// An event that an item was brought in from is the mod's too, on every day it falls on, and an entry on one
/// of those days is marked with its calendar (#1405). Google gives the part split off a series by "this and
/// following" a uid of its own.
#[test]
fn an_event_an_item_was_brought_in_from_is_the_mods() {
    use crate::calendar_repeats::{Rhythm, Unit};
    use crate::mod_calendar_sync::{set_items, Item};
    const CAL: &str = "gcal:me@example.com:bills";
    let (_dir, conn) = store();
    install(&conn, "atlas.finances", drawing("Finances"));
    crate::calendar::upsert_source(&conn, "gcal:me", "google", Some("me"), "me").unwrap();
    conn.execute(
        "INSERT INTO calendars(id, source_id, provider, remote_id, name) \
         VALUES (?1, 'gcal:me', 'google', 'bills', 'Bills')",
        [CAL],
    )
    .unwrap();
    for (id, uid, start, recurring) in [
        ("f1", "film@google.com", "2027-01-15", true),
        ("f2", "film@google.com", "2027-02-15", true),
        (
            "f3",
            "film_R20270315@google.com",
            "2027-03-15T09:00:00Z",
            true,
        ),
        ("x1", "filmed@google.com", "2027-01-15", true),
        ("x2", "gym@example.com", "2027-01-15", true),
        ("x3", "once@example.com", "2027-01-15", false),
    ] {
        conn.execute(
            "INSERT INTO calendar_events(id, calendar_id, summary, start, uid, series_id, recurring) \
             VALUES (?1, ?2, 'Example', ?3, ?4, ?1, ?5)",
            params![id, CAL, start, uid, recurring],
        )
        .unwrap();
    }
    let item = |key: &str, title: &str, uid: Option<&str>| Item {
        key: key.into(),
        title: title.into(),
        start: "2027-01-15".into(),
        repeat: Rhythm {
            every: 1,
            unit: Unit::Month,
        },
        lines: vec![],
        uid: uid.map(str::to_owned),
    };
    for day in ["2027-01-15", "2027-03-15", "2027-04-15"] {
        publish(&conn, "atlas.finances", &format!("a1:{day}"), day, "Film");
    }
    let read = |conn: &Connection| {
        let all = overlays(conn).unwrap();
        let mine = all.into_iter().find(|o| o.label == "Finances").unwrap();
        let twins: Vec<bool> = mine.entries.iter().map(|e| e.twin.is_some()).collect();
        let events: Vec<(String, String, String)> = mine
            .events
            .into_iter()
            .map(|e| (e.uid, e.key, e.title))
            .collect();
        (twins, events)
    };
    assert_eq!(read(&conn), (vec![false; 3], vec![]));
    let own = |uid: &str| (uid.to_owned(), "a1".to_owned(), "Film box".to_owned());
    let both = vec![own("film@google.com"), own("film_R20270315@google.com")];
    // Whichever part it was brought in from.
    for from in ["film@google.com", "film_R20270315@google.com"] {
        let items = [
            item("a1", "Film box", Some(from)),
            item("b2", "Typed", None),
            item("c3", "Gone", Some("gone@example.com")),
            item("d4", "Once", Some("once@example.com")),
        ];
        set_items(&conn, "atlas.finances", &items).unwrap();
        assert_eq!(read(&conn), (vec![true, true, false], both.clone()));
    }
    // Another provider's uid is itself and nothing more.
    set_items(
        &conn,
        "atlas.finances",
        &[item("a1", "Gym", Some("gym@example.com"))],
    )
    .unwrap();
    let gym = (
        "gym@example.com".to_owned(),
        "a1".to_owned(),
        "Gym".to_owned(),
    );
    assert_eq!(read(&conn), (vec![true, false, false], vec![gym]));
}
