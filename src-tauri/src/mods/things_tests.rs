// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a mod lists, what it is asked, and what becomes of that, over a real store. Everything here is invented.

use serde_json::json;

use super::*;
use crate::mods::api::test_support::{install_as, store, ModRow};

const MOD: &str = "acme.cards";

fn world() -> (tempfile::TempDir, Connection) {
    let (dir, conn) = store();
    install(&conn, MOD);
    (dir, conn)
}

fn install(conn: &Connection, id: &'static str) {
    install_as(
        conn,
        &ModRow::signed(id, "second", &["storage"]),
        json!({"assistant.things": {"label": "Cards"}}),
    );
}

fn on(date: &str) -> Option<Day> {
    Some(Day {
        date: date.into(),
        next: false,
    })
}

fn next(date: &str) -> Option<Day> {
    on(date).map(|d| Day { next: true, ..d })
}

fn item(thing: &str, day: Option<Day>, paused: Option<bool>) -> Item {
    Item {
        thing: thing.into(),
        title: format!("About {thing}"),
        day,
        fixed: false,
        paused,
    }
}

fn id_of(conn: &Connection, thing: &str) -> i64 {
    conn.query_row("SELECT id FROM mod_things WHERE thing = ?1", [thing], |r| {
        r.get(0)
    })
    .unwrap()
}

/// What came of a list: the orders left, and what was settled by part.
fn list(conn: &Connection, items: &[Item]) -> (Vec<Order>, Vec<(Part, How)>) {
    let listed = put(conn, MOD, items).unwrap();
    let settled = listed.settled.iter().map(|s| (s.part, s.how)).collect();
    (listed.orders, settled)
}

#[test]
fn an_order_waits_until_the_mod_lists_what_it_was_asked_for() {
    let (_dir, conn) = world();
    let was = item("a", on("2027-01-10"), Some(false));
    assert_eq!(list(&conn, std::slice::from_ref(&was)), (vec![], vec![]));
    let id = id_of(&conn, "a");
    want_day(&conn, id, "2027-01-12").unwrap();
    want_paused(&conn, id, true).unwrap();
    assert!(is_asked(&conn, id, Part::Day).unwrap());
    assert_eq!(asked(&conn).unwrap().len(), 1);

    // The assistant reads it as it will be.
    let line = &groups(&conn).unwrap()[0].things[0];
    assert_eq!((&line.day, line.paused), (&on("2027-01-12"), Some(true)));
    let kept = stored(&conn, id).unwrap().unwrap();
    assert_eq!(
        (kept.day.as_deref(), kept.next, kept.paused),
        (Some("2027-01-12"), None, Some(true))
    );

    // The mod hears of it as often as it lists the old state.
    let order = Order {
        thing: "a".into(),
        day: on("2027-01-12"),
        paused: Some(true),
    };
    for _ in 0..2 {
        assert_eq!(
            list(&conn, std::slice::from_ref(&was)),
            (vec![order.clone()], vec![])
        );
    }
    // Each part is settled on its own.
    let half = item("a", on("2027-01-12"), Some(false));
    let (orders, settled) = list(&conn, &[half]);
    assert_eq!((&orders[0].day, orders[0].paused), (&None, Some(true)));
    assert_eq!(settled, [(Part::Day, How::Made)]);
    assert!(!is_asked(&conn, id, Part::Day).unwrap());
    let done = item("a", on("2027-01-12"), Some(true));
    assert_eq!(
        list(&conn, &[done]),
        (vec![], vec![(Part::Paused, How::Made)])
    );
    assert!(asked(&conn).unwrap().is_empty());
    assert_eq!(id_of(&conn, "a"), id);
}

#[test]
fn what_was_changed_in_the_mod_meanwhile_is_left_as_it_is() {
    for changed in [
        item("a", next("2027-01-20"), None),
        item("a", None, None),
        // The same date as another kind of day is another day.
        item("a", on("2027-01-12"), None),
        Item {
            fixed: true,
            ..item("a", next("2027-01-10"), None)
        },
    ] {
        let (_dir, conn) = world();
        list(&conn, &[item("a", next("2027-01-10"), None)]);
        let id = id_of(&conn, "a");
        want_day(&conn, id, "2027-01-12").unwrap();
        assert_eq!(
            list(&conn, std::slice::from_ref(&changed)),
            (vec![], vec![(Part::Day, How::Moved)]),
            "{changed:?}"
        );
        assert!(asked(&conn).unwrap().is_empty());
        assert_eq!(groups(&conn).unwrap()[0].things[0].day, changed.day);
    }
}

#[test]
fn a_thing_that_is_gone_takes_its_orders_along() {
    let (_dir, conn) = world();
    list(&conn, &[item("a", on("2027-01-10"), Some(false))]);
    let id = id_of(&conn, "a");
    want_day(&conn, id, "2027-01-12").unwrap();
    want_paused(&conn, id, true).unwrap();
    let gone = vec![(Part::Day, How::Gone), (Part::Paused, How::Gone)];
    assert_eq!(list(&conn, &[item("b", None, None)]), (vec![], gone));
    assert_eq!(stored(&conn, id).unwrap(), None);
    // One that comes back is another one.
    list(&conn, &[item("a", on("2027-01-10"), Some(false))]);
    assert_ne!(id_of(&conn, "a"), id);
}

#[test]
fn asking_for_what_is_there_already_takes_the_order_back() {
    let (_dir, conn) = world();
    list(
        &conn,
        &[
            item("a", on("2027-01-10"), Some(false)),
            item("b", None, None),
        ],
    );
    let (a, b) = (id_of(&conn, "a"), id_of(&conn, "b"));
    want_day(&conn, a, "2027-01-12").unwrap();
    want_day(&conn, a, "2027-01-10").unwrap();
    want_paused(&conn, a, true).unwrap();
    want_paused(&conn, a, false).unwrap();
    // And what a thing doesn't have can't be asked of it.
    want_day(&conn, b, "2027-01-12").unwrap();
    want_paused(&conn, b, true).unwrap();
    assert!(asked(&conn).unwrap().is_empty());
}

#[test]
fn a_mod_that_is_off_or_declares_nothing_is_not_read() {
    let (_dir, conn) = world();
    install_as(
        &conn,
        &ModRow::signed("acme.plain", "second", &["storage"]),
        json!({}),
    );
    put(&conn, "acme.plain", &[item("x", None, None)]).unwrap();
    list(&conn, &[item("a", on("2027-01-10"), None)]);
    want_day(&conn, id_of(&conn, "a"), "2027-01-12").unwrap();
    assert!(takes(&conn, MOD).unwrap() && !takes(&conn, "acme.plain").unwrap());
    assert_eq!(groups(&conn).unwrap().len(), 1);
    conn.execute("UPDATE mods SET state = 'paused' WHERE id = ?1", [MOD])
        .unwrap();
    assert!(!takes(&conn, MOD).unwrap());
    assert!(groups(&conn).unwrap().is_empty());
    assert!(asked(&conn).unwrap().is_empty());
    // The order is still there for when it is on again.
    assert!(is_asked(&conn, id_of(&conn, "a"), Part::Day).unwrap());
}

/// A member of a shared vault can write rows past the call.
#[test]
fn a_row_the_call_would_refuse_is_not_there() {
    let (_dir, conn) = world();
    for (thing, title, day) in [
        ("long", "'x'", "'2027-13-40'"),
        ("lines", "'a' || char(10) || 'b'", "NULL"),
        ("blob", "x'00ff'", "NULL"),
        ("huge", "printf('%.*c', 5000, 'x')", "NULL"),
        ("good", "'Fine'", "'2027-01-10'"),
    ] {
        conn.execute(
            &format!(
                "INSERT INTO mod_things(mod_id, thing, title, day) \
                 VALUES ('{MOD}', '{thing}', {title}, {day})"
            ),
            [],
        )
        .unwrap();
    }
    let read = groups(&conn).unwrap();
    assert_eq!(read[0].things.len(), 1);
    assert_eq!(read[0].things[0].title, "Fine");
    for thing in ["long", "lines", "blob", "huge"] {
        assert_eq!(stored(&conn, id_of(&conn, thing)).unwrap(), None, "{thing}");
    }
    // The mod's next list heals them.
    let all = ["long", "lines", "blob", "huge", "good"].map(|t| item(t, None, None));
    list(&conn, &all);
    assert_eq!(groups(&conn).unwrap()[0].things.len(), 5);
}
