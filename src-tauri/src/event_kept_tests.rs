// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is kept beside an event. Everyone here is invented.

use chrono_tz::Tz::UTC;

use super::*;
use crate::calendar::{Band, Calendar, CalendarFacts};

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const CAL: &str = "google-home";

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    calendar::upsert_source(
        &conn,
        "google",
        "google",
        Some("a@example.org"),
        "a@example.org",
    )
    .unwrap();
    calendar::upsert_calendar(
        &conn,
        &Calendar {
            id: CAL.into(),
            source_id: "google".into(),
            provider: "google".into(),
            remote_id: None,
            name: "Home".into(),
            color: None,
            selected: true,
            is_primary: false,
            quiet: false,
            kind: None,
            facts: CalendarFacts::default(),
        },
    )
    .unwrap();
    (dir, conn)
}

/// Straight into the table: this file, like the one it tests, has nothing to do with the address book.
fn person(conn: &Connection, given: &str, family: &str) -> i64 {
    conn.execute(
        "INSERT INTO people(uid, given_name, family_name, display_name) VALUES (?1, ?1, ?2, ?1 || ' ' || ?2)",
        params![given, family],
    )
    .unwrap();
    conn.last_insert_rowid()
}

/// A one-off on `day` (`2099-11-10`), at eight in the evening.
fn concert(day: &str) -> CalendarEvent {
    CalendarEvent {
        id: format!("{CAL}:concert"),
        calendar_id: CAL.into(),
        summary: "Concert".into(),
        start: format!("{day}T20:00:00Z"),
        end: Some(format!("{day}T22:00:00Z")),
        uid: Some("concert@google.com".into()),
        ..Default::default()
    }
}

/// The occurrence of a series on `day`.
fn dinner(series: &str, uid: &str, day: &str) -> CalendarEvent {
    let at = format!("{day}T19:00:00Z");
    CalendarEvent {
        id: format!("{CAL}:{series}_{day}"),
        summary: "Dinner".into(),
        start: at.clone(),
        end: Some(format!("{day}T21:00:00Z")),
        uid: Some(uid.into()),
        recurring: true,
        series_id: Some(series.into()),
        original_start: Some(at),
        ..concert(day)
    }
}

fn weekly(day: &str) -> CalendarEvent {
    dinner("wk", "wk@google.com", day)
}

fn mirror(conn: &Connection, events: &[CalendarEvent]) {
    calendar::replace_band(conn, CAL, &Band::everything(), events, true).unwrap();
}

/// Who is on it, and whether for it alone.
fn on(conn: &Connection, ev: &CalendarEvent) -> Vec<(i64, bool)> {
    people_on(conn, ev)
        .unwrap()
        .into_iter()
        .map(|c| (c.person, c.only_this))
        .collect()
}

fn rows(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

/// `(title, days left)` of each reminder due on `today`.
fn due_on(conn: &Connection, today: &str) -> Vec<(String, i64)> {
    due(conn, today, UTC)
        .unwrap()
        .into_iter()
        .map(|d| (d.event.summary, d.days_left))
        .collect()
}

#[test]
fn somebody_is_put_on_an_event_and_taken_off_it() {
    let (_d, conn) = store();
    let (sam, noor) = (
        person(&conn, "Sam", "Okafor"),
        person(&conn, "Noor", "Haddad"),
    );
    let ev = concert("2099-11-10");
    set_person(&conn, &ev, sam, true, Reach::Every).unwrap();
    conn.execute(
        "UPDATE event_people SET created_at = '2026-01-01T10:00:00.000Z'",
        [],
    )
    .unwrap();
    set_person(&conn, &ev, noor, true, Reach::Every).unwrap();
    // Put on once more, Sam keeps the first place.
    set_person(&conn, &ev, sam, true, Reach::Every).unwrap();
    assert_eq!(on(&conn, &ev), [(sam, false), (noor, false)]);
    // A new title and a new day are the same event.
    let moved = CalendarEvent {
        summary: "Gig".into(),
        ..concert("2099-12-01")
    };
    assert_eq!(on(&conn, &moved).len(), 2);

    set_person(&conn, &ev, sam, false, Reach::Every).unwrap();
    assert_eq!(on(&conn, &ev), [(noor, false)]);
    assert_eq!(
        rows(&conn, "event_people"),
        1,
        "a no with nothing under it isn't kept"
    );

    // Deleted for good, they leave the event too.
    conn.execute("DELETE FROM people WHERE id = ?1", [noor])
        .unwrap();
    assert!(on(&conn, &ev).is_empty());
}

#[test]
fn one_occurrence_can_have_one_more_or_one_less() {
    let (_d, conn) = store();
    let (sam, noor) = (
        person(&conn, "Sam", "Okafor"),
        person(&conn, "Noor", "Haddad"),
    );
    let (first, second) = (weekly("2099-11-03"), weekly("2099-11-10"));
    set_person(&conn, &first, sam, true, Reach::Every).unwrap();
    set_person(&conn, &second, noor, true, Reach::OnlyThis).unwrap();
    assert_eq!(on(&conn, &first), [(sam, false)]);
    assert_eq!(on(&conn, &second), [(sam, false), (noor, true)]);

    // Not this once, and then this once after all.
    set_person(&conn, &second, sam, false, Reach::OnlyThis).unwrap();
    assert_eq!(on(&conn, &second), [(noor, true)]);
    assert_eq!(on(&conn, &first), [(sam, false)]);
    set_person(&conn, &second, sam, true, Reach::OnlyThis).unwrap();
    assert_eq!(on(&conn, &second), [(sam, false), (noor, true)]);

    // Asked for every time, this one's own "no" goes as well.
    set_person(&conn, &second, sam, false, Reach::OnlyThis).unwrap();
    set_person(&conn, &second, sam, true, Reach::Every).unwrap();
    assert_eq!(on(&conn, &second), [(sam, false), (noor, true)]);
    // And off every one of them.
    set_person(&conn, &second, sam, false, Reach::Every).unwrap();
    assert!(on(&conn, &first).is_empty());
}

#[test]
fn a_part_split_off_in_google_has_the_people_and_the_reminder_of_its_series() {
    let (_d, conn) = store();
    let sam = person(&conn, "Sam", "Okafor");
    set_person(&conn, &weekly("2099-11-03"), sam, true, Reach::Every).unwrap();
    set_remind(&conn, &weekly("2099-11-03"), Some(3), Reach::Every).unwrap();
    let part = dinner("wk_R20991201T190000", "other@google.com", "2099-12-01");
    assert_eq!(on(&conn, &part), [(sam, false)]);
    assert_eq!(remind_of(&conn, &part).unwrap().unwrap().days, 3);

    // Off the part alone: the series keeps them.
    set_person(&conn, &part, sam, false, Reach::Every).unwrap();
    set_remind(&conn, &part, None, Reach::Every).unwrap();
    assert!(on(&conn, &part).is_empty());
    assert_eq!(remind_of(&conn, &part).unwrap(), None);
    assert_eq!(on(&conn, &weekly("2099-11-03")), [(sam, false)]);
}

#[test]
fn an_event_without_a_permanent_id_keeps_nothing() {
    let (_d, conn) = store();
    let sam = person(&conn, "Sam", "Okafor");
    let ev = CalendarEvent {
        uid: None,
        ..concert("2099-11-10")
    };
    assert!(set_person(&conn, &ev, sam, true, Reach::Every).is_err());
    assert!(set_remind(&conn, &ev, Some(1), Reach::Every).is_err());
    assert!(keep_new(&conn, " ", &[sam], None).is_err());
    assert!(on(&conn, &ev).is_empty());
}

#[test]
fn a_new_event_has_what_it_was_made_with() {
    let (_d, conn) = store();
    let sam = person(&conn, "Sam", "Okafor");
    keep_new(&conn, "concert@google.com", &[sam, 999], Some(7)).unwrap();
    let ev = concert("2099-11-10");
    assert_eq!(
        on(&conn, &ev),
        [(sam, false)],
        "somebody deleted meanwhile is left out"
    );
    assert_eq!(remind_of(&conn, &ev).unwrap().unwrap().days, 7);
    assert!(keep_new(&conn, "x@google.com", &[], Some(DAYS_MOST + 1)).is_err());
    assert!(keep_new(&conn, "x@google.com", &[], Some(-1)).is_err());
}

#[test]
fn a_reminder_is_due_from_its_day_until_the_event_is_over() {
    let (_d, conn) = store();
    let ev = concert("2099-11-10");
    mirror(&conn, std::slice::from_ref(&ev));
    set_remind(&conn, &ev, Some(7), Reach::Every).unwrap();
    assert!(due_on(&conn, "2099-11-02").is_empty(), "eight days before");
    assert_eq!(due_on(&conn, "2099-11-03"), [("Concert".to_string(), 7)]);
    assert_eq!(due_on(&conn, "2099-11-10"), [("Concert".to_string(), 0)]);

    // "Got it": quiet, until it is put off to a later day or asked for anew.
    seen(&conn, &ev, UTC).unwrap();
    assert!(due_on(&conn, "2099-11-04").is_empty());
    mirror(&conn, &[concert("2099-11-17")]);
    assert_eq!(due_on(&conn, "2099-11-10"), [("Concert".to_string(), 7)]);
    mirror(&conn, std::slice::from_ref(&ev));
    set_remind(&conn, &ev, Some(1), Reach::Every).unwrap();
    assert!(due_on(&conn, "2099-11-08").is_empty());
    assert_eq!(due_on(&conn, "2099-11-09"), [("Concert".to_string(), 1)]);

    set_remind(&conn, &ev, None, Reach::Every).unwrap();
    assert!(due_on(&conn, "2099-11-10").is_empty());
    assert_eq!(rows(&conn, "event_reminders"), 0);
}

#[test]
fn a_series_is_reminded_of_one_time_after_the_other() {
    let (_d, conn) = store();
    let days = ["2099-11-03", "2099-11-10", "2099-11-17"];
    mirror(&conn, &days.map(weekly));
    set_remind(&conn, &weekly(days[0]), Some(10), Reach::Every).unwrap();
    assert_eq!(
        due_on(&conn, "2099-11-02"),
        [("Dinner".to_string(), 1)],
        "once, the next one"
    );
    seen(&conn, &weekly(days[0]), UTC).unwrap();
    assert_eq!(
        due_on(&conn, "2099-11-02"),
        [("Dinner".to_string(), 8)],
        "then the one after"
    );

    // Not of this one: the next is still reminded of.
    set_remind(&conn, &weekly(days[1]), None, Reach::OnlyThis).unwrap();
    assert!(due_on(&conn, "2099-11-02").is_empty());
    assert_eq!(due_on(&conn, "2099-11-08"), [("Dinner".to_string(), 9)]);
}

#[test]
fn an_event_that_is_gone_reminds_of_nothing_until_it_is_back() {
    let (_d, conn) = store();
    let ev = concert("2099-11-10");
    mirror(&conn, std::slice::from_ref(&ev));
    set_remind(&conn, &ev, Some(7), Reach::Every).unwrap();
    mirror(&conn, &[]);
    assert!(due_on(&conn, "2099-11-09").is_empty());
    mirror(&conn, std::slice::from_ref(&ev));
    assert_eq!(due_on(&conn, "2099-11-09").len(), 1, "back with its event");
}

#[test]
fn a_new_uid_takes_what_was_kept_along() {
    let (_d, conn) = store();
    let (sam, noor) = (
        person(&conn, "Sam", "Okafor"),
        person(&conn, "Noor", "Haddad"),
    );
    set_person(&conn, &weekly("2099-11-03"), sam, true, Reach::Every).unwrap();
    set_person(&conn, &weekly("2099-12-01"), noor, true, Reach::OnlyThis).unwrap();
    set_remind(&conn, &weekly("2099-11-03"), Some(2), Reach::Every).unwrap();
    assert!(any_on(&conn, "wk@google.com", Some("wk")).unwrap());
    assert!(!any_on(&conn, "new@google.com", None).unwrap());

    assert!(carry(&conn, "wk@google.com", Some("wk"), "new@google.com").unwrap());
    let part = dinner("new", "new@google.com", "2099-12-01");
    assert_eq!(on(&conn, &part), [(sam, false), (noor, true)]);
    assert_eq!(remind_of(&conn, &part).unwrap().unwrap().days, 2);
    assert_eq!(
        on(&conn, &weekly("2099-11-03")),
        [(sam, false)],
        "the earlier part keeps its own"
    );
    assert!(
        !carry(&conn, "wk@google.com", Some("wk"), "new@google.com").unwrap(),
        "once"
    );

    // A part of a part: what the first series says fills in.
    assert!(any_on(&conn, "x@google.com", Some("wk_R20991201T190000")).unwrap());
    assert!(carry(
        &conn,
        "x@google.com",
        Some("wk_R20991201T190000"),
        "y@google.com"
    )
    .unwrap());
    assert_eq!(
        on(&conn, &dinner("y", "y@google.com", "2099-12-01")),
        [(sam, false)]
    );
}
