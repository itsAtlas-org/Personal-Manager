// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who was at a recorded meeting. Every person is invented.

use rusqlite::params;
use serde_json::{json, Value};

use super::super::tests::{detail, draft, store};
use super::super::{create_person, me, KIND_EMAIL};
use super::*;
use crate::event_projects::Reach;

const MAIN: &str = "gcal:me@example.com:main";
const SHARED: &str = "gcal:me@example.com:shared";
const QUIET: &str = "gcal:me@example.com:quiet";

fn calendars() -> (tempfile::TempDir, Connection) {
    let (dir, conn) = store();
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
         VALUES ('gcal:me@example.com', 'google', 'calendar', 'cal', 'me@example.com')",
        [],
    )
    .unwrap();
    for (id, quiet) in [(MAIN, 0), (SHARED, 0), (QUIET, 1)] {
        conn.execute(
            "INSERT INTO calendars(id, source_id, provider, name, quiet) \
             VALUES (?1, 'gcal:me@example.com', 'p', 'c', ?2)",
            params![id, quiet],
        )
        .unwrap();
    }
    (dir, conn)
}

fn guest(name: &str, email: &str, reply: &str) -> Value {
    json!({ "name": name, "email": email, "response": reply, "self": email == "me@example.com" })
}

fn you(reply: &str) -> Value {
    guest("", "me@example.com", reply)
}

/// An event of 26 November 2026, its times as "10:00".
fn event(conn: &Connection, calendar: &str, title: &str, from: &str, to: &str, guests: &[Value]) {
    conn.execute(
        "INSERT INTO calendar_events(id, calendar_id, summary, start, end, all_day, uid, attendees) \
         VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7)",
        params![
            format!("{calendar}:{title}"),
            calendar,
            title,
            format!("2026-11-26T{from}:00Z"),
            format!("2026-11-26T{to}:00Z"),
            format!("{title}@example.com"),
            json!(guests).to_string()
        ],
    )
    .unwrap();
}

fn at(conn: &Connection, from: &str, to: &str) -> Option<AtMeeting> {
    let of = |t: &str| time(&format!("2026-11-26T{t}:00Z")).unwrap();
    of_recording(conn, of(from), of(to)).unwrap()
}

fn title(conn: &Connection, from: &str, to: &str) -> Option<String> {
    at(conn, from, to).map(|m| m.title)
}

fn names(conn: &Connection, from: &str, to: &str) -> Vec<String> {
    let people = at(conn, from, to).map(|m| m.people).unwrap_or_default();
    people.into_iter().map(|p| p.name).collect()
}

#[test]
fn the_event_is_the_one_the_recording_was_of() {
    let (_d, conn) = calendars();
    let sam = [
        you("accepted"),
        guest("Sam Okafor", "sam@example.org", "accepted"),
    ];
    event(&conn, MAIN, "Before", "09:00", "10:00", &sam);
    event(&conn, MAIN, "Weekly sync", "10:00", "11:00", &sam);
    event(&conn, MAIN, "Conference", "08:00", "18:00", &sam);
    let of = |from, to| title(&conn, from, to).unwrap();
    // Begun a little early, and begun late.
    assert_eq!(of("09:57", "10:50"), "Weekly sync");
    assert_eq!(of("10:40", "10:59"), "Weekly sync");
    // Stopped before it began: still the nearest.
    assert_eq!(of("07:50", "07:55"), "Conference");
    assert!(at(&conn, "19:00", "19:30").is_none());
}

#[test]
fn some_events_are_no_meeting_of_yours() {
    let (_d, conn) = calendars();
    let with = |me: &str| [you(me), guest("Sam Okafor", "sam@example.org", "accepted")];
    event(&conn, QUIET, "Quiet", "10:00", "11:00", &with("accepted"));
    event(&conn, MAIN, "Declined", "10:00", "11:00", &with("declined"));
    event(&conn, MAIN, "Alone", "10:00", "11:00", &[you("accepted")]);
    assert!(at(&conn, "10:00", "11:00").is_none());
    // Another's meeting on a shared calendar, until there is one with the user on it.
    let noor = [guest("Noor Haddad", "noor@example.org", "accepted")];
    event(&conn, SHARED, "Theirs", "10:00", "10:30", &noor);
    assert_eq!(title(&conn, "10:00", "10:30").unwrap(), "Theirs");
    event(&conn, MAIN, "Yours", "10:00", "11:00", &with("accepted"));
    assert_eq!(title(&conn, "10:00", "10:30").unwrap(), "Yours");
}

/// With somebody on it by "@" it is the user's, though it has no guests.
#[test]
fn an_event_of_your_own_needs_no_guests() {
    let (_d, conn) = calendars();
    let kim = create_person(&conn, &draft("Kim", "Lindqvist")).unwrap();
    event(&conn, MAIN, "Coffee", "10:00", "11:00", &[]);
    let coffee = event_kept::mirrored(&conn, &format!("{MAIN}:Coffee")).unwrap();
    event_kept::set_person(&conn, &coffee, kim, true, Reach::Every).unwrap();
    let sam = guest("Sam Okafor", "sam@example.org", "accepted");
    event(
        &conn,
        MAIN,
        "Workshop",
        "09:30",
        "12:30",
        &[you("needsAction"), sam],
    );
    assert_eq!(names(&conn, "10:00", "11:00"), ["Kim Lindqvist"]);
}

#[test]
fn guests_go_by_their_contact_then_their_invitation_then_their_address() {
    let (_d, conn) = calendars();
    let mut sam = draft("Samira", "Okafor");
    sam.details = vec![
        detail(KIND_EMAIL, "sam@example.org"),
        detail(KIND_NICKNAME, "Sam"),
    ];
    let sam = create_person(&conn, &sam).unwrap();
    let kim = create_person(&conn, &draft("Kim", "Lindqvist")).unwrap();
    let guests = [
        you("accepted"),
        guest("S. Okafor", "SAM@example.org", "accepted"),
        guest("Haddad, Noor", "noor@example.org", "needsAction"),
        guest(
            "lee.van-dam2@example.org",
            "lee.van-dam2@example.org",
            "tentative",
        ),
        guest("Ada Byron", "ada@example.org", "declined"),
        guest("Room 4", "r4@resource.calendar.google.com", "accepted"),
    ];
    event(&conn, MAIN, "Weekly sync", "10:00", "11:00", &guests);
    event(&conn, SHARED, "Weekly sync", "10:00", "11:00", &guests);
    let ev = event_kept::mirrored(&conn, &format!("{MAIN}:Weekly sync")).unwrap();
    // Sam is a guest and on it with "@": once.
    for who in [sam, kim] {
        event_kept::set_person(&conn, &ev, who, true, Reach::Every).unwrap();
    }
    let people = at(&conn, "10:00", "11:00").unwrap().people;
    let seen: Vec<(&str, Vec<&str>)> = people
        .iter()
        .map(|p| (&*p.name, p.called.iter().map(|c| &**c).collect()))
        .collect();
    assert_eq!(
        seen,
        [
            ("Noor Haddad", vec!["Noor"]),
            ("Lee Van Dam", vec!["Lee"]),
            ("Samira Okafor", vec!["Samira", "Sam"]),
            ("Kim Lindqvist", vec!["Kim"]),
        ]
    );
    assert!(people.iter().all(|p| !p.you));

    // Somebody in Trash goes by the invitation, and not at all when they were only on it with "@".
    conn.execute("UPDATE people SET trashed_at = '2026-11-01'", [])
        .unwrap();
    assert_eq!(
        names(&conn, "10:00", "11:00"),
        ["S. Okafor", "Noor Haddad", "Lee Van Dam"]
    );
}

#[test]
fn the_user_comes_first_when_pm_knows_what_they_are_called() {
    let (_d, conn) = calendars();
    let sam = guest("Sam Okafor", "sam@example.org", "accepted");
    let me_as = |name| guest(name, "me@example.com", "accepted");
    event(
        &conn,
        MAIN,
        "One",
        "10:00",
        "11:00",
        &[me_as("Robin Ash"), sam.clone()],
    );
    event(
        &conn,
        MAIN,
        "Two",
        "12:00",
        "13:00",
        &[me_as("me@example.com"), sam],
    );
    let people = at(&conn, "10:00", "11:00").unwrap().people;
    assert!(people[0].you && !people[1].you);
    assert_eq!(names(&conn, "10:00", "11:00"), ["Robin Ash", "Sam Okafor"]);
    assert_eq!(names(&conn, "12:00", "13:00"), ["Sam Okafor"]);
    let own = create_person(&conn, &draft("Robin", "Ashworth")).unwrap();
    me::set_me(&conn, Some(own)).unwrap();
    assert_eq!(
        names(&conn, "12:00", "13:00"),
        ["Robin Ashworth", "Sam Okafor"]
    );
}
