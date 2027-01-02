// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM's list shows of the people at an event, and what is left of it once it was ticked. Every person is
//! invented.

use rusqlite::params;
use serde_json::{json, Value};

use super::super::tests::{add_meeting, detail, draft, store};
use super::super::{create_person, trash_people, KIND_EMAIL, KIND_PHONE};
use super::*;
use crate::event_projects::Reach;

const START: &str = "2026-12-03T10:00:00Z";
const UID: &str = "review@example.com";

fn guest(name: &str, email: &str, reply: &str) -> Value {
    json!({ "name": name, "email": email, "response": reply, "self": email == "me@example.com" })
}

/// Two calendars that both show one meeting.
fn meeting(guests: &[Value]) -> (tempfile::TempDir, Connection) {
    let (dir, conn) = store();
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
         VALUES ('s', 'google', 'calendar', 'cal', 'me@example.com')",
        [],
    )
    .unwrap();
    for calendar in ["a", "b"] {
        conn.execute(
            "INSERT INTO calendars(id, source_id, provider, name) VALUES (?1, 's', 'p', 'c')",
            [calendar],
        )
        .unwrap();
        for (n, start) in [START, "2026-12-10T10:00:00Z"].iter().enumerate() {
            conn.execute(
                "INSERT INTO calendar_events(id, calendar_id, summary, start, end, all_day, uid, attendees) \
                 VALUES (?1, ?2, 'Design review', ?3, ?3, 0, ?4, ?5)",
                params![format!("{calendar}{n}"), calendar, start, UID, json!(guests).to_string()],
            )
            .unwrap();
        }
    }
    (dir, conn)
}

fn with_email(conn: &Connection, given: &str, family: &str, email: &str) -> i64 {
    let mut who = draft(given, family);
    who.details = vec![detail(KIND_EMAIL, email), detail(KIND_PHONE, "555-0142")];
    create_person(conn, &who).unwrap()
}

fn names(people: &[Someone]) -> Vec<&str> {
    people.iter().map(|p| p.name.as_str()).collect()
}

#[test]
fn whoever_is_at_the_event_is_on_the_list_and_nobody_twice() {
    let (_d, conn) = meeting(&[
        guest("", "me@example.com", "accepted"),
        guest("A. Quist", "ada@example.org", "accepted"),
        guest("", "tom.reed@example.org", "needsAction"),
        guest("Ines Falk", "ines@example.org", "declined"),
    ]);
    with_email(&conn, "Ada", "Quist", "ada@example.org");
    let bea = create_person(&conn, &draft("Bea", "Lind")).unwrap();
    let ev = list_events_between(&conn, None, None, Some(UID))
        .unwrap()
        .remove(0);
    event_kept::set_person(&conn, &ev, bea, true, Reach::Every).unwrap();

    let at = at_event(&conn, UID, START).unwrap().unwrap();
    assert_eq!(at.title, "Design review");
    assert_eq!(names(&at.people), ["Bea Lind", "Ada Quist"]);
    assert_eq!(at.others, ["Tom Reed"]);
    // The same instant, as another calendar would write it, and an event that isn't there.
    let as_local = at_event(&conn, UID, "2026-12-03T11:00:00+01:00").unwrap();
    assert_eq!(as_local.unwrap().people.len(), 2);
    assert!(at_event(&conn, UID, "2026-12-04T10:00:00Z")
        .unwrap()
        .is_none());
    assert!(at_event(&conn, "gone@example.com", START)
        .unwrap()
        .is_none());
}

#[test]
fn what_pm_knows_of_somebody_is_told_but_never_how_to_reach_them() {
    let (_d, conn) = store();
    let mut who = draft("Ada", "Quist");
    who.born_on = Some("--05-14".into());
    who.met_where = "A boat trip".into();
    who.met_on = Some("2024-07".into());
    who.notes = "Two daughters.\nAsk about the marathon.".into();
    let mut work = detail("work", "Fennel Bikes");
    work.parts = Some(json!({"title": "Product lead"}));
    let mut old = detail("work", "Old Mill Press");
    old.to_date = Some("2023-02".into());
    let mut sister = detail("relation", "Mara Quist");
    sister.label = "Sister".into();
    who.details = vec![
        detail(KIND_EMAIL, "ada@example.org"),
        detail(KIND_PHONE, "555-0142"),
        detail("address", "1 Example Street"),
        detail("web", "ada.example.org"),
        detail("to_you", "colleague"),
        sister,
        work,
        old,
        detail("location", "Lisbon"),
        detail("nickname", "Addie"),
        detail("school", "Northgate College"),
    ];
    let ada = create_person(&conn, &who).unwrap();
    add_meeting(&conn, "2026-10-02", "", &[ada]);
    let mut tom = draft("Tom", "Reed");
    let mut brother = detail("relation", "Ada Quist");
    brother.label = "Cousin".into();
    brother.linked = Some(ada);
    tom.details = vec![brother];
    create_person(&conn, &tom).unwrap();

    let found = find(&conn, "ada").unwrap();
    assert_eq!(names(&found), ["Ada Quist"]);
    let said: Vec<_> = found[0]
        .facts
        .iter()
        .map(|f| {
            (
                f.kind,
                f.label.as_str(),
                f.value.as_str(),
                f.title.as_deref(),
                f.on.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        said,
        [
            ("work", "", "Fennel Bikes", Some("Product lead"), None),
            ("toYou", "", "colleague", None, None),
            ("relation", "Sister", "Mara Quist", None, None),
            ("nickname", "", "Addie", None, None),
            ("location", "", "Lisbon", None, None),
            ("school", "", "Northgate College", None, None),
            ("relationOf", "Cousin", "Tom Reed", None, None),
            ("met", "", "A boat trip", None, Some("2024-07")),
            ("lastMet", "", "", None, Some("2026-10-02")),
            ("birthday", "", "", None, Some("--05-14")),
            (
                "notes",
                "",
                "Two daughters. Ask about the marathon.",
                None,
                None
            ),
        ]
    );
    let all = serde_json::to_string(&found).unwrap();
    for never in ["example.org", "555-0142", "Example Street", "Old Mill"] {
        assert!(!all.contains(never), "{never}");
    }
    // What is ticked goes, and nothing beside it.
    let key = found[0].key.clone();
    let ids: Vec<String> = found[0]
        .facts
        .iter()
        .filter(|f| f.kind == "met" || f.kind == "work")
        .map(|f| f.id.clone())
        .collect();
    let asked = [
        Ticked { key, facts: ids },
        Ticked {
            key: "0".repeat(32),
            facts: vec!["notes".into()],
        },
    ];
    let given = ticked(&conn, &asked).unwrap();
    assert_eq!(given.len(), 1);
    let kinds: Vec<&str> = given[0].facts.iter().map(|f| f.kind).collect();
    assert_eq!(kinds, ["work", "met"]);
}

#[test]
fn you_somebody_in_trash_and_a_record_without_a_name_are_not_on_it() {
    let (_d, conn) = store();
    let you = create_person(&conn, &draft("Kim", "Sand")).unwrap();
    me::set_me(&conn, Some(you)).unwrap();
    let gone = create_person(&conn, &draft("Ola", "Berg")).unwrap();
    let nameless = super::super::PersonDraft {
        details: vec![detail(KIND_EMAIL, "someone@example.org")],
        ..Default::default()
    };
    create_person(&conn, &nameless).unwrap();
    create_person(&conn, &draft("Ada", "Quist")).unwrap();
    assert_eq!(names(&find(&conn, "").unwrap()), ["Ada Quist", "Ola Berg"]);
    trash_people(&conn, &[gone], &[]).unwrap();
    assert_eq!(names(&find(&conn, "").unwrap()), ["Ada Quist"]);
}

/// However much PM knows of somebody, it stays what one message holds (`mods/api/people_pick_tests.rs`).
#[test]
fn a_long_record_is_cut_to_the_first_things_and_keeps_its_notes() {
    let (_d, conn) = store();
    let long = "\u{1F600}".repeat(1_000);
    let mut who = draft("Ada", "Quist");
    who.notes = long.clone();
    who.details = (0..40)
        .map(|n| {
            let mut one = detail("relation", &format!("{n} {long}"));
            one.label = "Friend of a friend of a friend of a friend of a friend of a friend".into();
            one
        })
        .collect();
    create_person(&conn, &who).unwrap();
    let ada = find(&conn, "ada").unwrap().remove(0);
    assert_eq!(ada.facts.len(), FACTS_MOST);
    assert_eq!(ada.facts.last().unwrap().kind, "notes");
    assert!(serde_json::to_string(&ada).unwrap().len() < 40 * 1024);
}
