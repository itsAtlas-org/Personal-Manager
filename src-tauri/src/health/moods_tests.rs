// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Made-up entries: what becomes of them when files come in one after the other.

use super::*;
use crate::health::store::{self, SourceKind};
use crate::health::store_testing::{day, empty_store};

fn daylio() -> Source {
    Source::only(SourceKind::Daylio)
}

fn entry(at: &str, name: &str, note: &str) -> Entry {
    let (on, time) = at.split_once(' ').unwrap();
    Entry {
        day: day(on),
        time: Some(time.into()),
        name: name.into(),
        activities: vec!["reading".into(), "garden".into()],
        title: None,
        note: (!note.is_empty()).then(|| note.into()),
    }
}

fn take(conn: &Connection, entries: &[Entry], now: i64) -> Taken {
    let tx = conn.unchecked_transaction().unwrap();
    let steps = steps(&tx, &daylio(), entries, &[]).unwrap().unwrap();
    let taken = take_in(&tx, &daylio(), entries, &steps, now).unwrap();
    tx.commit().unwrap();
    taken
}

/// `day time name note added`, oldest first.
fn there(conn: &Connection) -> Vec<String> {
    let mut stmt = conn
        .prepare(
            "SELECT day || ' ' || coalesce(time, '-') || ' ' || name || ' ' || step || ' ' || \
                    coalesce(note, '-') || ' ' || added_at FROM mood_entries ORDER BY day, time, rowid",
        )
        .unwrap();
    let rows = stmt.query_map([], |r| r.get(0)).unwrap();
    rows.collect::<std::result::Result<_, _>>().unwrap()
}

fn did(taken: Taken) -> [usize; 3] {
    [taken.new, taken.changed, taken.gone]
}

#[test]
fn the_same_file_again_changes_nothing_and_a_later_one_adds_what_is_new() {
    let (_dir, conn) = empty_store();
    // Newest first, as Daylio writes them, and two that are alike in one minute.
    let first = [
        entry("2026-05-02 21:00", "good", ""),
        entry("2026-05-01 22:00", "meh", "long day"),
        entry("2026-05-01 08:00", "rad", ""),
        entry("2026-05-01 08:00", "rad", ""),
    ];
    assert_eq!(did(take(&conn, &first, 1)), [4, 0, 0]);
    assert!(take(&conn, &first, 2).is_nothing());
    let mut later = vec![entry("2026-05-03 20:00", "bad", "")];
    later.extend(first);
    assert_eq!(did(take(&conn, &later, 3)), [1, 0, 0]);
    assert_eq!(
        there(&conn),
        [
            "2026-05-01 08:00 rad 5 - 1",
            "2026-05-01 08:00 rad 5 - 1",
            "2026-05-01 22:00 meh 3 long day 1",
            "2026-05-02 21:00 good 4 - 1",
            "2026-05-03 20:00 bad 2 - 3",
        ]
    );
}

#[test]
fn what_was_changed_or_deleted_in_the_app_is_so_here_too() {
    let (_dir, conn) = empty_store();
    take(
        &conn,
        &[
            entry("2026-05-01 08:00", "good", "a"),
            entry("2026-05-02 08:00", "good", "b"),
            entry("2026-05-03 08:00", "good", "c"),
        ],
        1,
    );
    let now = [
        entry("2026-05-01 08:00", "good", "a"),
        entry("2026-05-03 08:00", "meh", "c, and more"),
        entry("2026-05-04 08:00", "good", "d"),
    ];
    assert_eq!(did(take(&conn, &now, 9)), [1, 1, 1]);
    assert_eq!(
        there(&conn),
        [
            "2026-05-01 08:00 good 4 a 1",
            // When it was brought in is still the first time.
            "2026-05-03 08:00 meh 3 c, and more 1",
            "2026-05-04 08:00 good 4 d 9",
        ]
    );
}

#[test]
fn an_older_file_only_adds_what_lies_before() {
    let (_dir, conn) = empty_store();
    let newer = [
        entry("2026-05-02 08:00", "good", "right"),
        entry("2026-05-09 08:00", "good", ""),
    ];
    take(&conn, &newer, 1);
    let older = [
        entry("2026-04-01 08:00", "bad", "from the old phone"),
        entry("2026-05-02 08:00", "meh", "before it was put right"),
        entry("2026-05-03 08:00", "meh", "deleted since"),
    ];
    assert_eq!(did(take(&conn, &older, 2)), [1, 0, 0]);
    assert_eq!(
        there(&conn),
        [
            "2026-04-01 08:00 bad 2 from the old phone 2",
            "2026-05-02 08:00 good 4 right 1",
            "2026-05-09 08:00 good 4 - 1",
        ]
    );
}

#[test]
fn a_new_phone_takes_nothing_of_the_old_ones_away() {
    let (_dir, conn) = empty_store();
    take(&conn, &[entry("2026-04-01 08:00", "good", "")], 1);
    let new = [
        entry("2026-06-01 08:00", "good", ""),
        entry("2026-06-02 08:00", "good", ""),
    ];
    assert_eq!(did(take(&conn, &new, 2)), [2, 0, 0]);
    assert_eq!(there(&conn).len(), 3);
    assert!(
        take(&conn, &[], 3).is_nothing(),
        "an empty file is no word on anything"
    );
}

#[test]
fn a_mood_is_asked_about_once_and_can_be_put_right() {
    let (_dir, conn) = empty_store();
    let entries = [
        entry("2026-05-01 08:00", "Good", ""),
        entry("2026-05-02 08:00", "fizzy", ""),
        entry("2026-05-03 08:00", "fizzy", ""),
    ];
    let source = daylio();
    let asked = names(&conn, &source, &entries).unwrap();
    assert_eq!(
        asked
            .iter()
            .map(|n| (n.name.as_str(), n.entries, n.step, n.said))
            .collect::<Vec<_>>(),
        [("fizzy", 2, None, false), ("Good", 1, Some(4), false)]
    );
    assert_eq!(steps(&conn, &source, &entries, &[]).unwrap(), None);

    let fizzy = |step| {
        vec![Step {
            name: "fizzy".into(),
            step,
        }]
    };
    let keep = |entries: &[Entry], now: &[Step]| {
        let tx = conn.unchecked_transaction().unwrap();
        let steps = steps(&tx, &source, entries, now)?.unwrap();
        let taken = take_in(&tx, &source, entries, &steps, 1)?;
        tx.commit()?;
        Ok::<_, Error>(taken)
    };
    assert!(keep(&entries, &fizzy(6)).is_err());
    assert!(there(&conn).is_empty());
    assert_eq!(did(keep(&entries, &fizzy(5)).unwrap()), [3, 0, 0]);
    assert!(names(&conn, &source, &entries)
        .unwrap()
        .iter()
        .all(|n| n.said));
    assert!(keep(&entries, &[]).unwrap().is_nothing());
    // Also on the days that aren't in this file.
    let later = [entry("2026-05-04 08:00", "fizzy", "")];
    assert_eq!(did(keep(&later, &fizzy(4)).unwrap()), [1, 2, 0]);
    assert!(there(&conn)[1].contains("fizzy 4"));
    let called = called(&conn).unwrap();
    let called: Vec<_> = called.iter().map(|c| (c.step, c.name.as_str())).collect();
    assert_eq!(
        called,
        [(4, "fizzy"), (4, "Good")],
        "the one used most first"
    );
}

#[test]
fn they_go_with_their_source_and_count_as_no_figures() {
    let (_dir, conn) = empty_store();
    take(&conn, &[entry("2026-05-01 08:00", "good", "a")], 4);
    let held = store::held(&conn).unwrap().remove(0);
    assert_eq!((held.moods, held.days, held.read_at), (1, 0, Some(4)));
    assert_eq!(held.first.as_deref(), Some("2026-05-01"));
    assert!(store::is_empty(&conn).unwrap(), "no figure and no sleep");
    store::forget(&conn, &daylio()).unwrap();
    assert!(there(&conn).is_empty());
    assert!(!names(&conn, &daylio(), &[entry("2026-05-01 08:00", "good", "a")]).unwrap()[0].said);
}

#[test]
fn a_page_reads_the_days_it_asks_for_the_newest_first_and_the_oldest_notes_give_way() {
    let (_dir, conn) = empty_store();
    take(
        &conn,
        &[
            entry("2026-05-03 09:00", "good", "after the last day"),
            entry("2026-05-02 21:00", "meh", "twelve bytes"),
            entry("2026-05-02 08:00", "rad", "twelve bytes"),
            entry("2026-05-01 22:00", "bad", ""),
            entry("2026-04-30 22:00", "awful", "before the first"),
        ],
        1,
    );
    let days = Days {
        from: day("2026-05-01"),
        to: day("2026-05-03"),
    };
    let read = |words| -> Vec<_> {
        let all = read(&conn, days, words).unwrap();
        all.into_iter()
            .map(|f| (f.day, f.time.unwrap(), f.step, f.note.is_some()))
            .collect()
    };
    let at = |on: &str, time: &str, step, note| (on.into(), time.into(), step, note);
    assert_eq!(
        read(24),
        [
            at("2026-05-02", "21:00", 3, true),
            at("2026-05-02", "08:00", 5, true),
            at("2026-05-01", "22:00", 2, false),
        ]
    );
    // One byte less, and the older note isn't there. Its mood is.
    assert_eq!(
        read(23)[..2],
        [
            at("2026-05-02", "21:00", 3, true),
            at("2026-05-02", "08:00", 5, false),
        ]
    );
}

#[test]
fn the_calendar_gets_each_day_with_the_average_of_its_moods() {
    let (_dir, conn) = empty_store();
    assert_eq!(by_day(&conn).unwrap(), []);
    take(
        &conn,
        &[
            entry("2026-05-02 21:00", "meh", "a note"),
            entry("2026-05-02 08:00", "good", ""),
            entry("2026-04-30 22:00", "awful", ""),
        ],
        1,
    );
    let days = by_day(&conn).unwrap();
    let told = serde_json::to_value(&days).unwrap();
    assert_eq!(
        told,
        serde_json::json!([
            { "day": "2026-04-30", "average": 1.0 },
            { "day": "2026-05-02", "average": 3.5 },
        ])
    );
}
