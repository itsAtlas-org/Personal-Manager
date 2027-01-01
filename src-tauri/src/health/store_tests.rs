// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;
use crate::health::store_testing::{day, empty_store, run};
use crate::health::{DayFigure, Workout};

const PHONE: SourceKind = SourceKind::HealthConnect;

fn steps(on: &str, value: Option<f64>) -> DayFigure {
    DayFigure {
        day: day(on),
        figure: Figure::Steps,
        value,
    }
}
fn march() -> Days {
    Days {
        from: day("2026-03-01"),
        to: day("2026-04-01"),
    }
}
fn stepped(conn: &Connection) -> Vec<(String, f64)> {
    days(conn, march())
        .unwrap()
        .iter()
        .map(|d| (d.day.to_string(), d.figures[&Figure::Steps]))
        .collect()
}

#[test]
fn the_same_batch_twice_changes_nothing() {
    let (_dir, conn) = empty_store();
    let batch = Batch {
        records: vec![run("a", "2026-03-02T08:00:00Z", 30)],
        days: vec![steps("2026-03-02", Some(8_000.0))],
        ..Batch::default()
    };
    let phone = Source::only(PHONE);
    let first = take(&conn, &phone, &batch, 1).unwrap();
    assert_eq!((first.new, first.days, first.changed), (1, 1, 0));
    assert!(take(&conn, &phone, &batch, 2).unwrap().is_nothing());
    assert_eq!(sessions(&conn, march(), None).unwrap().len(), 1);
    assert_eq!(held(&conn).unwrap()[0].read_at, Some(2));
}

#[test]
fn a_days_total_is_replaced_and_can_be_taken_away() {
    let (_dir, conn) = empty_store();
    let phone = Source::only(PHONE);
    let say = |value| {
        let batch = Batch {
            days: vec![steps("2026-03-02", value)],
            ..Batch::default()
        };
        take(&conn, &phone, &batch, 1).unwrap()
    };
    say(Some(3_000.0));
    say(Some(9_500.0));
    assert_eq!(stepped(&conn), [("2026-03-02".to_string(), 9_500.0)]);
    assert_eq!(say(None).days, 1);
    assert!(stepped(&conn).is_empty());
    assert_eq!(say(Some(f64::NAN)).left_out, 1);
    assert_eq!(say(Some(9e9)).left_out, 1);
    assert!(is_empty(&conn).unwrap());
}

#[test]
fn a_record_is_changed_only_by_a_newer_one_and_goes_when_its_source_says_so() {
    let (_dir, conn) = empty_store();
    let phone = Source::only(PHONE);
    let with = |changed, minutes| Batch {
        records: vec![Record {
            changed: Some(changed),
            ..run("a", "2026-03-02T08:00:00Z", minutes)
        }],
        ..Batch::default()
    };
    take(&conn, &phone, &with(10, 30), 1).unwrap();
    assert_eq!(take(&conn, &phone, &with(20, 45), 1).unwrap().changed, 1);
    assert!(take(&conn, &phone, &with(15, 5), 1).unwrap().is_nothing());
    let now = &sessions(&conn, march(), None).unwrap()[0];
    assert_eq!(now.end - now.start, 45 * 60);
    let gone = Batch {
        gone: vec!["a".into(), "never there".into()],
        ..Batch::default()
    };
    assert_eq!(take(&conn, &phone, &gone, 1).unwrap().gone, 1);
    assert!(take(&conn, &phone, &gone, 1).unwrap().is_nothing());
}

#[test]
fn a_whole_stretch_takes_away_what_the_source_no_longer_has_and_nothing_else() {
    let (_dir, conn) = empty_store();
    let (google, phone) = (Source::google("mia@example.org"), Source::only(PHONE));
    let all = Batch {
        records: vec![
            run("1", "2026-03-02T08:00:00Z", 30),
            run("2", "2026-03-05T08:00:00Z", 30),
            run("3", "2026-03-20T08:00:00Z", 30),
        ],
        days: vec![
            steps("2026-03-02", Some(1.0)),
            steps("2026-03-05", Some(2.0)),
            steps("2026-03-20", Some(3.0)),
        ],
        ..Batch::default()
    };
    take(&conn, &google, &all, 1).unwrap();
    let other = Batch {
        records: vec![run("p", "2026-03-05T18:00:00Z", 30)],
        ..Batch::default()
    };
    take(&conn, &phone, &other, 1).unwrap();
    let week = Days {
        from: day("2026-03-01"),
        to: day("2026-03-08"),
    };
    let again = Batch {
        records: vec![run("1", "2026-03-02T08:00:00Z", 30)],
        days: vec![steps("2026-03-02", Some(1.0))],
        whole_kinds: vec![(Kind::Workout, week)],
        whole_figures: vec![(Figure::Steps, week)],
        ..Batch::default()
    };
    let taken = take(&conn, &google, &again, 2).unwrap();
    assert_eq!((taken.gone, taken.days, taken.new), (1, 1, 0));
    let left: Vec<String> = sessions(&conn, march(), None)
        .unwrap()
        .iter()
        .map(|s| s.day.to_string())
        .collect();
    assert_eq!(left, ["2026-03-20", "2026-03-05", "2026-03-02"]);
    assert_eq!(stepped(&conn).len(), 2);
}

#[test]
fn taking_one_source_out_leaves_what_the_other_said() {
    let (_dir, conn) = empty_store();
    let (google, strava) = (
        Source::google("mia@example.org"),
        Source::only(SourceKind::Strava),
    );
    let one = |id: &str, w: Workout| Batch {
        records: vec![Record {
            what: What::Workout(w),
            ..run(id, "2026-03-02T08:00:00Z", 30)
        }],
        ..Batch::default()
    };
    let walked = |distance| Workout {
        activity: "walking".into(),
        distance,
        ..Workout::default()
    };
    take(&conn, &google, &one("g", walked(Some(2_000.0))), 1).unwrap();
    take(&conn, &strava, &one("s", walked(None)), 1).unwrap();
    let both = sessions(&conn, march(), Some(Kind::Workout)).unwrap();
    assert_eq!(both.len(), 1);
    assert_eq!(both[0].from, [SourceKind::Google, SourceKind::Strava]);
    forget(&conn, &google).unwrap();
    let left = sessions(&conn, march(), Some(Kind::Workout)).unwrap();
    assert_eq!(left[0].from, [SourceKind::Strava]);
    assert!(sessions(&conn, march(), Some(Kind::Sleep))
        .unwrap()
        .is_empty());
}

/// Health data is the most private thing PM keeps: the schema has nowhere to put a place, and a source's
/// answer that brought one would lose it on the way in.
#[test]
fn there_is_no_field_for_a_place_or_a_heart_trace() {
    let said = r#"{"id":"7","start":1772438400,"end":1772440200,"offset":0,"kind":"workout",
        "activity":"running","route":[[51.5,-0.12]],"ecg":[1,2],"notes":"felt ill"}"#;
    let record: Record = serde_json::from_str(said).unwrap();
    let (_dir, conn) = empty_store();
    let batch = Batch {
        records: vec![record],
        ..Batch::default()
    };
    take(&conn, &Source::only(PHONE), &batch, 1).unwrap();
    let what: String = conn
        .query_row("SELECT what FROM health_records", [], |r| r.get(0))
        .unwrap();
    assert_eq!(what, r#"{"kind":"workout","activity":"running"}"#);
}
