// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is taken for a flight, a train or a stay, over a real store. Every event here is invented.

use chrono_tz::Europe::London;
use rusqlite::params;

use super::*;

const MINE: &str = "gcal:me:mine";
const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// The columns a test sets; the rest stand still.
struct Event {
    id: &'static str,
    title: &'static str,
    gmail: bool,
    start: &'static str,
    end: &'static str,
    zones: (Option<&'static str>, Option<&'static str>),
    calendar: &'static str,
}

/// A flight that Gmail made, from London to Athens.
const FLIGHT_OUT: Event = Event {
    id: "out",
    title: "Flight to Athens (XY 304)",
    gmail: true,
    start: "2026-07-01T08:00:00Z",
    end: "2026-07-01T11:40:00Z",
    zones: (Some("Europe/London"), Some("Europe/Athens")),
    calendar: MINE,
};

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), DB_KEY).unwrap();
    crate::calendar::upsert_source(&conn, "gcal:me", "google", Some("me"), "me").unwrap();
    for (id, name) in [(MINE, "Mine"), ("gcal:me:ours", "Ours")] {
        conn.execute(
            "INSERT INTO calendars(id, source_id, provider, remote_id, name) \
             VALUES (?1, 'gcal:me', 'google', ?1, ?2)",
            [id, name],
        )
        .unwrap();
    }
    (dir, conn)
}

fn add(conn: &Connection, e: &Event) {
    conn.execute(
        "INSERT INTO calendar_events(id, calendar_id, summary, event_type, start, end, all_day, \
                                     start_zone, end_zone, uid, location) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?1 || '@example.com', 'London LHR')",
        params![
            e.id,
            e.calendar,
            e.title,
            if e.gmail { "fromGmail" } else { "default" },
            e.start,
            e.end,
            e.start.len() == 10,
            e.zones.0,
            e.zones.1,
        ],
    )
    .unwrap();
}

fn found(of: &[Event]) -> Vec<Booking> {
    let (_dir, conn) = store();
    for e in of {
        add(&conn, e);
    }
    bookings(&conn, London).unwrap()
}

/// What a title makes of an event of two hours, or of whole days.
fn kind_of(title: &'static str, whole_days: bool) -> Option<Kind> {
    let (start, end) = if whole_days {
        ("2026-07-01", "2026-07-04")
    } else {
        ("2026-07-01T08:00:00Z", "2026-07-01T10:00:00Z")
    };
    let made = found(&[Event {
        title,
        start,
        end,
        gmail: false,
        zones: (None, None),
        ..FLIGHT_OUT
    }]);
    made.first().map(|b| b.kind)
}

fn at(day: &str, time: &str) -> Moment {
    Moment {
        day: day.into(),
        time: Some(time.into()),
    }
}

#[test]
fn a_flight_has_each_end_by_the_clock_there() {
    assert_eq!(
        found(&[FLIGHT_OUT]),
        [Booking {
            id: "out".into(),
            kind: Kind::Flight,
            title: "Flight to Athens (XY 304)".into(),
            place: Some("London LHR".into()),
            from: at("2026-07-01", "09:00"),
            to: at("2026-07-01", "14:40"),
            gmail: true,
            calendar: "Mine".into(),
            uid: Some("out@example.com".into()),
        }]
    );
}

#[test]
fn an_event_without_a_zone_goes_by_the_persons_own() {
    let one = &found(&[Event {
        zones: (None, None),
        ..FLIGHT_OUT
    }])[0];
    assert_eq!(one.from, at("2026-07-01", "09:00"));
    assert_eq!(one.to, at("2026-07-01", "12:40"));
}

#[test]
fn a_title_says_what_it_is() {
    for (title, kind) in [
        ("Flight to Rome", Some(Kind::Flight)),
        ("LHR-FCO flight", Some(Kind::Flight)),
        ("Flug nach Rom", Some(Kind::Flight)),
        ("Vol pour Rome", Some(Kind::Flight)),
        ("Vuelo a Roma", Some(Kind::Flight)),
        ("Train to Leeds", Some(Kind::Train)),
        ("Zug nach Köln", Some(Kind::Train)),
        ("Flight lesson", None),
        ("Paint the flight of stairs", None),
        ("Train for the marathon", None),
        ("Read vol 2", None),
        ("Inflight wifi", None),
        ("Dentist", None),
        // An evening there isn't a stay.
        ("Drinks at the hotel bar", None),
    ] {
        assert_eq!(kind_of(title, false), kind, "{title}");
    }
    for (title, kind) in [
        ("Stay at The Old Mill", Some(Kind::Stay)),
        ("Hotel Aurora", Some(Kind::Stay)),
        ("Airbnb in Porto", Some(Kind::Stay)),
        ("Holiday", None),
        // Three days long, so it isn't one flight.
        ("Flight week", None),
    ] {
        assert_eq!(kind_of(title, true), kind, "{title}");
    }
}

#[test]
fn a_stay_ends_on_its_last_day() {
    let stay = &found(&[Event {
        title: "Stay at The Old Mill",
        start: "2026-07-01",
        end: "2026-07-05",
        zones: (None, None),
        ..FLIGHT_OUT
    }])[0];
    assert_eq!(
        (stay.from.day.as_str(), stay.to.day.as_str()),
        ("2026-07-01", "2026-07-04")
    );
    assert_eq!((&stay.from.time, &stay.to.time), (&None, &None));
}

#[test]
fn what_gmail_made_is_one_by_its_zones_alone() {
    let of = |title, zones| {
        found(&[Event {
            title,
            zones,
            ..FLIGHT_OUT
        }])
        .len()
    };
    let far = FLIGHT_OUT.zones;
    assert_eq!(of("Atēnas (XY 304)", far), 1);
    // A table or a concert has one zone.
    assert_eq!(of("Dinner at Luigi's", (far.0, far.0)), 0);
    assert_eq!(of("Dinner at Luigi's", (None, None)), 0);
}

#[test]
fn what_is_off_is_left_out_and_two_of_one_are_one() {
    let (_dir, conn) = store();
    let copy = |id, calendar, gmail| Event {
        id,
        calendar,
        gmail,
        ..FLIGHT_OUT
    };
    add(&conn, &copy("a", "gcal:me:ours", false));
    add(&conn, &copy("b", MINE, true));
    let ids = || -> Vec<String> {
        let all = bookings(&conn, London).unwrap();
        all.into_iter().map(|b| b.id).collect()
    };
    assert_eq!(ids(), ["b"]);
    for off in [
        "UPDATE calendar_events SET status = 'cancelled' WHERE id = 'b'",
        "UPDATE calendars SET selected = 0 WHERE name = 'Ours'",
    ] {
        conn.execute(off, []).unwrap();
        assert_ne!(ids(), ["b"]);
    }
    assert!(ids().is_empty());
    for on in [
        "UPDATE calendar_events SET status = 'confirmed'",
        "UPDATE calendar_events SET recurring = 1",
    ] {
        conn.execute(on, []).unwrap();
    }
    assert!(ids().is_empty());
}

#[test]
fn the_latest_comes_first() {
    let on = |id, start, end| Event {
        id,
        start,
        end,
        ..FLIGHT_OUT
    };
    let ids: Vec<String> = found(&[
        on("old", "2019-03-01T08:00:00Z", "2019-03-01T10:00:00Z"),
        on("next", "2027-03-01T08:00:00Z", "2027-03-01T10:00:00Z"),
        on("last", "2026-03-01T08:00:00Z", "2026-03-01T10:00:00Z"),
    ])
    .into_iter()
    .map(|b| b.id)
    .collect();
    assert_eq!(ids, ["next", "last", "old"]);
}
