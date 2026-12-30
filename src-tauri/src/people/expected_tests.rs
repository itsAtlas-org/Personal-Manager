// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tests for who a new meeting would have. Every person is invented, and the clock is pinned.

use chrono::{DateTime, Duration, SecondsFormat, TimeZone, Utc};
use rusqlite::{params, Connection};
use serde_json::json;

use super::expected::{expected, Expected, Meeting, Why, MOST};
use super::tests::{detail, draft, store};
use super::*;

const MAIN: &str = "gcal:me@example.com:main";
const QUIET: &str = "gcal:me@example.com:quiet";
const FEED: &str = "ical:0123456789abcdef";

const SAM: &str = "sam@example.org";
const NOOR: &str = "noor@example.org";
const LEE: &str = "lee@example.org";
const KIM: &str = "kim@example.org";

fn pinned() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 26, 12, 0, 0).unwrap()
}

fn calendar_store() -> (tempfile::TempDir, Connection) {
    let (dir, conn) = store();
    for (id, provider, email) in [
        ("gcal:me@example.com", "google", Some("me@example.com")),
        ("ical:0123456789abcdef", "other", None),
    ] {
        conn.execute(
            "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES (?1, ?2, 'calendar', 'cal', ?3)",
            params![id, provider, email],
        )
        .unwrap();
    }
    for (id, source, quiet) in [
        (MAIN, "gcal:me@example.com", 0),
        (QUIET, "gcal:me@example.com", 1),
        (FEED, "ical:0123456789abcdef", 0),
    ] {
        conn.execute(
            "INSERT INTO calendars(id, source_id, provider, name, quiet) VALUES (?1, ?2, 'p', 'c', ?3)",
            params![id, source, quiet],
        )
        .unwrap();
    }
    (dir, conn)
}

/// A meeting `days` ago with the user and these guests: "address" or "address no" for a decline.
fn met_in(conn: &Connection, calendar: &str, title: &str, days: i64, guests: &[&str], me: &str) {
    let mut list = vec![
        json!({ "name": "Me", "email": "me@example.com", "response": me,
                               "optional": false, "organizer": false, "self": true }),
    ];
    for g in guests {
        let (email, reply) = g.split_once(' ').unwrap_or((g, "accepted"));
        let reply = if reply == "no" { "declined" } else { reply };
        list.push(json!({ "name": null, "email": email, "response": reply,
                          "optional": false, "organizer": false, "self": false }));
    }
    let start = (pinned() - Duration::days(days)).to_rfc3339_opts(SecondsFormat::Secs, true);
    let uid = format!("{title}-{days}@example.com");
    conn.execute(
        "INSERT INTO calendar_events(id, calendar_id, summary, start, all_day, uid, attendees) \
         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6)",
        params![
            format!("{calendar}:{uid}"),
            calendar,
            title,
            start,
            uid,
            json!(list).to_string()
        ],
    )
    .unwrap();
}

fn met(conn: &Connection, title: &str, days: i64, guests: &[&str]) {
    met_in(conn, MAIN, title, days, guests, "accepted");
}

fn contact(conn: &Connection, given: &str, family: &str, emails: &[&str]) -> i64 {
    let who = PersonDraft {
        details: emails.iter().map(|e| detail(KIND_EMAIL, e)).collect(),
        ..draft(given, family)
    };
    create_person(conn, &who).unwrap()
}

fn ask(conn: &Connection, title: &str, guests: &[&str]) -> Vec<Expected> {
    let meeting = Meeting {
        title: title.into(),
        guests: guests.iter().map(|g| g.to_string()).collect(),
        people: Vec::new(),
    };
    expected(conn, &meeting, pinned()).unwrap()
}

fn word(why: &Why) -> String {
    match why {
        Why::Named => "named".into(),
        Why::Coming => "coming".into(),
        Why::Before { title } => format!("before {title}"),
        Why::Project { name } => format!("project {name}"),
        Why::With { name } => format!("with {name}"),
        Why::Met { times } => format!("met {times}"),
    }
}

fn said(list: &[Expected]) -> Vec<String> {
    list.iter()
        .map(|e| format!("{}: {}", e.email, word(&e.why)))
        .collect()
}

#[test]
fn an_empty_store_offers_nobody() {
    let (_dir, conn) = calendar_store();
    assert!(ask(&conn, "Design review", &[]).is_empty());
}

#[test]
fn the_people_of_earlier_ones_like_it_come_before_those_met_most() {
    let (_dir, conn) = calendar_store();
    for week in 1..=4 {
        met(
            &conn,
            &format!("Sprint {week} review"),
            week * 7,
            &[NOOR, LEE],
        );
        met(&conn, "Coffee", week * 7 + 1, &[SAM]);
        met(&conn, "Coffee", week * 7 + 2, &[SAM]);
    }
    met(&conn, "Sprint 9 review", 40, &[KIM]);
    let titles = said(&ask(&conn, "Sprint 5 review", &[]));
    assert_eq!(
        titles,
        [
            "lee@example.org: before Sprint 1 review",
            "noor@example.org: before Sprint 1 review",
            "sam@example.org: met 8",
        ],
        "Kim was at one of five, and once is no habit"
    );
    // One word in common is another meeting.
    assert!(!said(&ask(&conn, "Budget review", &[]))
        .iter()
        .any(|s| s.contains("before")));
}

#[test]
fn a_title_names_a_contact_by_first_name_nickname_or_whole_name() {
    let (_dir, conn) = calendar_store();
    contact(&conn, "Sam", "Okafor", &[SAM]);
    contact(&conn, "Sam", "Lindqvist", &["sam.l@example.org"]);
    contact(&conn, "Noor", "Haddad", &[]);
    met(&conn, "Coffee", 3, &["sam.l@example.org"]);
    assert_eq!(
        said(&ask(&conn, "Lunch with sam", &[])),
        ["sam.l@example.org: named", "sam@example.org: named"],
        "the one met comes first"
    );
    assert_eq!(
        said(&ask(&conn, "Sam Okafor's budget", &[])),
        ["sam@example.org: named"]
    );
    assert!(ask(&conn, "Noor", &[]).is_empty(), "nowhere to invite them");
    assert!(ask(&conn, "Samples", &[]).is_empty());
}

#[test]
fn somebody_put_on_it_with_at_is_offered() {
    let (_dir, conn) = calendar_store();
    let sam = contact(&conn, "Sam", "Okafor", &[SAM]);
    let meeting = Meeting {
        people: vec![sam],
        ..Default::default()
    };
    let offered = expected(&conn, &meeting, pinned()).unwrap();
    assert_eq!(said(&offered), ["sam@example.org: coming"]);
    assert_eq!(offered[0].name.as_deref(), Some("Sam Okafor"));
}

#[test]
fn a_project_s_people_are_expected_when_the_title_names_it() {
    let (_dir, conn) = calendar_store();
    conn.execute_batch(
        "INSERT INTO projects(name) VALUES ('Apollo'); \
         INSERT INTO tags(kind, name, norm) VALUES ('project', 'Apollo', 'apollo');",
    )
    .unwrap();
    let sam = contact(&conn, "Sam", "Okafor", &[SAM]);
    conn.execute(
        "INSERT INTO person_projects(person_id, project_name) VALUES (?1, 'Apollo')",
        [sam],
    )
    .unwrap();
    met(&conn, "Apollo budget", 5, &[NOOR]);
    met(&conn, "Apollo launch plan", 9, &[NOOR, LEE]);
    met(&conn, "Apollo hiring", 12, &[NOOR]);
    assert_eq!(
        said(&ask(&conn, "Apollo retrospective", &[])),
        [
            "noor@example.org: project Apollo",
            "sam@example.org: project Apollo",
        ]
    );
}

#[test]
fn whoever_is_usually_there_with_a_guest_is_offered_and_the_guest_is_not() {
    let (_dir, conn) = calendar_store();
    contact(&conn, "Sam", "Okafor", &[SAM, "sam@home.example.org"]);
    met(&conn, "One", 3, &[SAM, NOOR]);
    met(&conn, "Two", 6, &[SAM, NOOR]);
    met(&conn, "Three", 9, &[LEE]);
    met(&conn, "Four", 10, &[LEE]);
    for typed in [SAM, " SAM@home.example.org"] {
        assert_eq!(
            said(&ask(&conn, "", &[typed])),
            [
                "noor@example.org: with Sam Okafor",
                "lee@example.org: met 2"
            ]
        );
    }
}

#[test]
fn only_real_meetings_of_the_user_s_own_count() {
    let (_dir, conn) = calendar_store();
    for days in [2, 4, 6] {
        met_in(
            &conn,
            QUIET,
            "Quiet",
            days,
            &["quiet@example.org"],
            "accepted",
        );
        met_in(&conn, FEED, "Feed", days, &["feed@example.org"], "accepted");
        met_in(
            &conn,
            MAIN,
            "Not going",
            days,
            &["missed@example.org"],
            "declined",
        );
        met(&conn, "Old", 400 + days, &["old@example.org"]);
        met(&conn, "Later", -days, &["later@example.org"]);
        met(
            &conn,
            "Check-in",
            days,
            &[
                SAM,
                "lee@example.org no",
                "room@resource.calendar.google.com",
                "me@example.com",
            ],
        );
    }
    let crowd: Vec<String> = (0..40).map(|i| format!("c{i}@example.org")).collect();
    let crowd: Vec<&str> = crowd.iter().map(String::as_str).collect();
    met(&conn, "All hands", 3, &crowd);
    met(&conn, "All hands", 10, &crowd);
    assert_eq!(said(&ask(&conn, "", &[])), ["sam@example.org: met 3"]);
}

#[test]
fn a_meeting_on_two_calendars_is_one() {
    let (_dir, conn) = calendar_store();
    conn.execute(
        "INSERT INTO calendars(id, source_id, provider, name) \
         VALUES ('gcal:me@example.com:alt', 'gcal:me@example.com', 'p', 'c')",
        [],
    )
    .unwrap();
    for calendar in [MAIN, "gcal:me@example.com:alt"] {
        met_in(&conn, calendar, "Coffee", 3, &[SAM], "accepted");
    }
    assert!(ask(&conn, "", &[]).is_empty(), "met once");
}

#[test]
fn a_contact_is_offered_where_they_were_invited_last_and_nobody_from_trash() {
    let (_dir, conn) = calendar_store();
    contact(&conn, "Sam", "Okafor", &["old@example.org", SAM]);
    let gone = contact(&conn, "Noor", "Haddad", &[NOOR]);
    trash_people(&conn, &[gone], &[]).unwrap();
    met(&conn, "Coffee", 90, &["old@example.org", NOOR]);
    met(&conn, "Coffee", 3, &[SAM, NOOR]);
    let offered = ask(&conn, "", &[]);
    assert_eq!(said(&offered), ["sam@example.org: met 2"]);
    assert_eq!(offered[0].name.as_deref(), Some("Sam Okafor"));
}

#[test]
fn the_user_s_own_contact_is_never_offered() {
    let (_dir, conn) = calendar_store();
    let me = contact(&conn, "Alex", "Example", &["alex@example.org"]);
    super::me::set_me(&conn, Some(me)).unwrap();
    met(&conn, "Coffee", 3, &["alex@example.org", SAM]);
    met(&conn, "Coffee", 5, &["alex@example.org", SAM]);
    assert_eq!(said(&ask(&conn, "Alex", &[])), ["sam@example.org: met 2"]);
}

#[test]
fn an_answer_is_short_and_those_met_lately_lead() {
    let (_dir, conn) = calendar_store();
    for i in 0..10 {
        let who = format!("p{i}@example.org");
        met(&conn, "Coffee", 3 + i * 20, &[&who]);
        met(&conn, "Tea", 4 + i * 20, &[&who]);
    }
    let offered = ask(&conn, "", &[]);
    assert_eq!(offered.len(), MOST);
    assert_eq!(offered[0].email, "p0@example.org");
}
