// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The people on an event, by name. Everyone here is invented.

use rusqlite::Connection;

use super::super::merge::{self, MergeChoices};
use super::super::tests::{person, store};
use super::*;
use crate::event_projects::Reach;

fn event(uid: &str) -> CalendarEvent {
    CalendarEvent {
        id: format!("cal:{uid}"),
        calendar_id: "cal".into(),
        summary: "Dinner".into(),
        start: "2099-11-10T19:00:00Z".into(),
        uid: Some(uid.into()),
        ..Default::default()
    }
}

/// The occurrence of the series `uid` on `day` of November 2099.
fn occurrence(uid: &str, day: u32) -> CalendarEvent {
    let at = format!("2099-11-{day:02}T19:00:00Z");
    CalendarEvent {
        start: at.clone(),
        recurring: true,
        series_id: Some(uid.into()),
        original_start: Some(at),
        ..event(uid)
    }
}

fn put_on(conn: &Connection, ev: &CalendarEvent, who: i64, coming: bool, reach: Reach) {
    event_kept::set_person(conn, ev, who, coming, reach).unwrap();
}

fn names(conn: &Connection, ev: &CalendarEvent) -> Vec<String> {
    describe(conn, ev)
        .unwrap()
        .people
        .into_iter()
        .map(|p| p.name)
        .collect()
}

#[test]
fn an_event_says_who_is_coming_and_nobody_in_trash() {
    let (_d, conn) = store();
    let (sam, noor) = (
        person(&conn, "Sam", "Okafor"),
        person(&conn, "Noor", "Haddad"),
    );
    let ev = event("a");
    put_on(&conn, &ev, sam, true, Reach::Every);
    put_on(&conn, &ev, noor, true, Reach::Every);
    let kept = describe(&conn, &ev).unwrap();
    assert!(kept.linkable && !kept.repeats && kept.remind.is_none());
    assert_eq!(kept.people[0].given, "Sam");
    assert_eq!(names(&conn, &ev), ["Sam Okafor", "Noor Haddad"]);

    conn.execute(
        "UPDATE people SET trashed_at = '2099-01-01' WHERE id = ?1",
        [sam],
    )
    .unwrap();
    assert_eq!(names(&conn, &ev), ["Noor Haddad"]);
    conn.execute("UPDATE people SET trashed_at = NULL", [])
        .unwrap();
    assert_eq!(
        names(&conn, &ev).len(),
        2,
        "back from Trash, back on the event"
    );

    let bare = CalendarEvent { uid: None, ..ev };
    assert!(!describe(&conn, &bare).unwrap().linkable);
}

#[test]
fn a_merge_keeps_both_ones_events_and_its_undo_gives_them_back() {
    let (_d, conn) = store();
    let (sam, twin) = (
        person(&conn, "Sam", "Okafor"),
        person(&conn, "Sam", "Okafor"),
    );
    let (only_twin, both, weekly) = (event("a"), event("b"), occurrence("wk", 10));
    put_on(&conn, &only_twin, twin, true, Reach::Every);
    put_on(&conn, &both, sam, true, Reach::Every);
    put_on(&conn, &both, twin, true, Reach::Every);
    // The survivor comes every week; the other every week but this one.
    put_on(&conn, &weekly, sam, true, Reach::Every);
    put_on(&conn, &weekly, twin, true, Reach::Every);
    put_on(&conn, &weekly, twin, false, Reach::OnlyThis);

    let who = |ev: &CalendarEvent| -> Vec<i64> {
        describe(&conn, ev)
            .unwrap()
            .people
            .iter()
            .map(|p| p.id)
            .collect()
    };
    let (_, step) = merge::merge_people(&conn, sam, twin, &MergeChoices::default()).unwrap();
    assert_eq!(who(&only_twin), [sam]);
    assert_eq!(who(&both), [sam]);
    assert_eq!(who(&weekly), [sam], "what the one who stays had stands");

    merge::undo_steps(&conn, &[step]).unwrap();
    assert_eq!(who(&only_twin), [twin]);
    assert_eq!(who(&both), [sam, twin]);
    assert_eq!(who(&weekly), [sam]);
    assert_eq!(who(&occurrence("wk", 17)), [sam, twin]);
}
