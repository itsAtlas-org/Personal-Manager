// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whose birthday is whose. Everyone here is invented.

use rusqlite::Connection;

use super::super::tests::{add_source, draft, store};
use super::super::{create_person, PersonDraft, PROVIDER_GOOGLE, STATE_LINKED};
use super::*;
use crate::calendar::CalendarEvent;
use crate::event_kept;
use crate::event_projects::Reach;

fn born(conn: &Connection, given: &str, family: &str, on: Option<&str>) -> i64 {
    create_person(
        conn,
        &PersonDraft {
            born_on: on.map(str::to_string),
            ..draft(given, family)
        },
    )
    .unwrap()
}

fn calendar(conn: &Connection, id: &str, source: &str) {
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label) \
         VALUES (?1, 'google', 'calendar', ?1)",
        [source],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO calendars(id, source_id, provider, name) VALUES (?1, ?2, 'google', 'Me')",
        [id, source],
    )
    .unwrap();
}

/// A birthday on `calendar` in 2026 and 2027, as the mirror holds a yearly one.
fn event(conn: &Connection, calendar: &str, uid: &str, title: &str, date: &str) {
    for year in [2026, 2027] {
        conn.execute(
            "INSERT INTO calendar_events(id, calendar_id, summary, start, all_day, uid, event_type, \
                                         special_date, recurring) \
             VALUES (?1, ?2, ?3, ?4, 1, ?5, 'birthday', ?6, 1)",
            params![
                format!("{calendar}:{uid}:{year}"),
                calendar,
                title,
                format!("{year}-05-12"),
                uid,
                date
            ],
        )
        .unwrap();
    }
}

fn row(conn: &Connection, uid: &str) -> CalendarEvent {
    let id: String = conn
        .query_row(
            "SELECT id FROM calendar_events WHERE uid = ?1 ORDER BY id LIMIT 1",
            [uid],
            |r| r.get(0),
        )
        .unwrap();
    event_kept::mirrored(conn, &id).unwrap()
}

fn of(all: &Birthdays, id: i64) -> Option<&PersonBirthday> {
    all.people.iter().find(|p| p.id == id)
}

#[test]
fn a_contact_s_birthday_is_the_person_s_in_that_account_alone() {
    let (_d, conn) = store();
    calendar(&conn, "mine", "gcal:Me@example.com");
    calendar(&conn, "work", "gcal:work@example.com");
    let sam = born(&conn, "Sam", "Okafor", Some("1990-05-12"));
    let noor = born(&conn, "Noor", "Haddad", None);
    add_source(
        &conn,
        sam,
        PROVIDER_GOOGLE,
        Some("people/c1"),
        STATE_LINKED,
        None,
    );
    let contact = r#"{"kind":"birthday","contact":"people/c1"}"#;
    event(&conn, "mine", "u1", "A birthday", contact);
    // The same contact id in another account is somebody else's.
    event(&conn, "work", "u2", "A birthday", contact);
    event(
        &conn,
        "mine",
        "u3",
        "Anniversary",
        r#"{"kind":"anniversary","contact":"people/c1"}"#,
    );

    let all = birthdays(&conn).unwrap();
    let got = of(&all, sam).unwrap();
    assert_eq!(
        got.events.len(),
        1,
        "once, however many years of it there are"
    );
    assert_eq!(got.events[0].uid, "u1");
    assert_eq!(got.events[0].day, "05-12");
    assert!(got.events[0].from_contact);
    assert!(of(&all, noor).is_none(), "no birthday, nothing to draw");
    assert!(all.asks.is_empty());

    conn.execute(
        "UPDATE people SET trashed_at = '2026-01-01' WHERE id = ?1",
        [sam],
    )
    .unwrap();
    assert!(birthdays(&conn).unwrap().people.is_empty());
}

#[test]
fn your_own_birthday_is_yours() {
    let (_d, conn) = store();
    calendar(&conn, "mine", "gcal:me@example.com");
    let you = born(&conn, "Alex", "Example", None);
    me::set_me(&conn, Some(you)).unwrap();
    event(&conn, "mine", "u1", "Happy birthday!", r#"{"kind":"self"}"#);
    let all = birthdays(&conn).unwrap();
    let got = of(&all, you).unwrap();
    assert!(got.is_me && got.events.len() == 1 && !got.events[0].from_contact);
}

#[test]
fn a_birthday_of_nobody_asks_for_the_one_it_names() {
    let (_d, conn) = store();
    calendar(&conn, "mine", "gcal:me@example.com");
    let sam = born(&conn, "Sam", "", None);
    let okafor = born(&conn, "Sam", "Ökafor", Some("--05-12"));
    event(
        &conn,
        "mine",
        "u1",
        "sam okafor's birthday",
        r#"{"kind":"birthday"}"#,
    );
    event(
        &conn,
        "mine",
        "u2",
        "Samuel's birthday",
        r#"{"kind":"birthday"}"#,
    );

    let all = birthdays(&conn).unwrap();
    assert_eq!(all.asks.len(), 1, "a name inside a word is no name");
    assert_eq!(
        (all.asks[0].uid.as_str(), all.asks[0].person),
        ("u1", okafor)
    );
    assert!(of(&all, sam).is_none());

    // A "no" leaves the next that fits, and then nobody.
    event_kept::never_on(&conn, &row(&conn, "u1"), okafor).unwrap();
    assert_eq!(birthdays(&conn).unwrap().asks[0].person, sam);
    event_kept::never_on(&conn, &row(&conn, "u1"), sam).unwrap();
    assert!(birthdays(&conn).unwrap().asks.is_empty());

    // A "yes" after all.
    event_kept::set_person(&conn, &row(&conn, "u1"), okafor, true, Reach::Every).unwrap();
    let all = birthdays(&conn).unwrap();
    assert!(all.asks.is_empty());
    let got = of(&all, okafor).unwrap();
    assert!(got.events.len() == 1 && !got.events[0].from_contact);
}

#[test]
fn two_people_of_one_name_are_nobody() {
    let (_d, conn) = store();
    calendar(&conn, "mine", "gcal:me@example.com");
    born(&conn, "Sam", "Okafor", None);
    born(&conn, "Sam", "Okafor", None);
    event(
        &conn,
        "mine",
        "u1",
        "Sam Okafor's birthday",
        r#"{"kind":"birthday"}"#,
    );
    assert!(birthdays(&conn).unwrap().asks.is_empty());
}
