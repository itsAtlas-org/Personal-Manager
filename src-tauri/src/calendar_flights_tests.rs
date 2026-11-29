// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tests for [`super`]: the flight rules, the hint, the clocks comparison, the read and the probe.
//! Every instant is fixed (no system clock), so nothing here depends on the machine's zone.

use super::*;
use crate::calendar::{self, Calendar, CalendarFacts};

fn t(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
}

fn tz(name: &str) -> Tz {
    name.parse().unwrap()
}

/// A Gmail flight on the user's own main calendar: London to Paris, 1 h 20, as the card describes.
fn gmail_flight() -> LegRow {
    LegRow {
        id: "gcal:me@x.com:me@x.com:f1".into(),
        summary: "Flight to Paris (BA304)".into(),
        event_type: Some("fromGmail".into()),
        start: "2026-11-27T08:00:00Z".into(),
        end: Some("2026-11-27T09:20:00Z".into()),
        all_day: false,
        status: Some("confirmed".into()),
        start_zone: Some("Europe/London".into()),
        end_zone: Some("Europe/Paris".into()),
        organizer_self: false,
        own_primary: true,
        declined: false,
        google: true,
    }
}

/// A flight typed by hand in Google's editor, with a different end zone: London to New York.
fn keyword_flight() -> LegRow {
    LegRow {
        id: "gcal:me@x.com:me@x.com:k1".into(),
        summary: "Flight to New York".into(),
        event_type: Some("default".into()),
        start: "2026-11-27T10:00:00Z".into(),
        end: Some("2026-11-27T18:00:00Z".into()),
        start_zone: Some("Europe/London".into()),
        end_zone: Some("America/New_York".into()),
        organizer_self: true,
        ..gmail_flight()
    }
}

fn kind_of(row: &LegRow) -> Option<LegKind> {
    classify_leg(row).map(|leg| leg.kind)
}

// --- the Gmail rule ---

#[test]
fn a_gmail_flight_is_a_leg_with_its_zones_and_times() {
    let leg = classify_leg(&gmail_flight()).expect("a Gmail flight is a leg");
    assert_eq!(
        leg,
        FlightLeg {
            id: "gcal:me@x.com:me@x.com:f1".into(),
            from_zone: "Europe/London".into(),
            to_zone: "Europe/Paris".into(),
            depart: "2026-11-27T08:00:00Z".into(),
            arrive: "2026-11-27T09:20:00Z".into(),
            kind: LegKind::Gmail,
        }
    );
}

#[test]
fn a_gmail_flight_inside_one_zone_still_counts() {
    let mut row = gmail_flight();
    row.summary = "Flight to Edinburgh".into();
    row.end_zone = Some("Europe/London".into());
    assert_eq!(kind_of(&row), Some(LegKind::Gmail));
}

#[test]
fn a_gmail_flight_titled_flights_or_in_capitals_counts() {
    for summary in ["FLIGHTS home", "Your flight BA304", "flight: LHR-CDG"] {
        let row = LegRow {
            summary: summary.into(),
            ..gmail_flight()
        };
        assert_eq!(kind_of(&row), Some(LegKind::Gmail), "{summary}");
    }
}

#[test]
fn a_declined_or_cancelled_gmail_flight_is_not_a_leg() {
    let declined = LegRow {
        declined: true,
        ..gmail_flight()
    };
    assert_eq!(kind_of(&declined), None);
    let cancelled = LegRow {
        status: Some("cancelled".into()),
        ..gmail_flight()
    };
    assert_eq!(kind_of(&cancelled), None);
}

#[test]
fn a_gmail_flight_on_someone_elses_calendar_is_not_a_leg() {
    let shared = LegRow {
        own_primary: false,
        ..gmail_flight()
    };
    assert_eq!(
        kind_of(&shared),
        None,
        "their flight is about where THEY are"
    );
}

#[test]
fn a_gmail_flight_with_one_zone_or_an_unknown_zone_is_not_a_leg() {
    for (start, end) in [
        (Some("Europe/London"), None),
        (None, Some("Europe/Paris")),
        (Some("Europe/London"), Some("Mars/Olympus_Mons")),
        (Some(""), Some("Europe/Paris")),
    ] {
        let row = LegRow {
            start_zone: start.map(str::to_string),
            end_zone: end.map(str::to_string),
            ..gmail_flight()
        };
        assert_eq!(kind_of(&row), None, "{start:?} {end:?}");
    }
}

#[test]
fn an_all_day_event_is_never_a_leg() {
    // Timed values and two clock-different zones, so the all-day flag is the only thing wrong.
    let row = LegRow {
        all_day: true,
        ..gmail_flight()
    };
    assert_eq!(kind_of(&row), None);
    let keyword = LegRow {
        all_day: true,
        ..keyword_flight()
    };
    assert_eq!(
        kind_of(&keyword),
        None,
        "all-day with timed values is still all-day"
    );
}

// --- Gmail's two zones (question 3) ---

#[test]
fn a_gmail_train_with_two_clock_different_zones_is_a_leg_without_the_word() {
    let train = LegRow {
        summary: "Train to Paris (Eurostar 9014)".into(),
        start: "2026-11-27T07:01:00Z".into(),
        end: Some("2026-11-27T09:17:00Z".into()),
        ..gmail_flight()
    };
    assert_eq!(kind_of(&train), Some(LegKind::GmailZones));
    let french = LegRow {
        summary: "Vol pour Paris (AF1681)".into(),
        ..gmail_flight()
    };
    assert_eq!(kind_of(&french), Some(LegKind::GmailZones));
}

#[test]
fn a_gmail_event_with_two_same_clock_zones_and_no_word_is_not_a_leg() {
    // A train from Berlin to Paris keeps the same clocks: it says nothing the computer could get
    // wrong, and without the word it isn't a flight either.
    let train = LegRow {
        summary: "Train to Paris".into(),
        start_zone: Some("Europe/Berlin".into()),
        end_zone: Some("Europe/Paris".into()),
        ..gmail_flight()
    };
    assert_eq!(kind_of(&train), None);
}

#[test]
fn a_gmail_hotel_or_restaurant_is_not_a_leg() {
    // A hotel stay is all-day; a dinner booking has one zone (or the same one twice). The hotel
    // here has a timed start, a length a leg may have and two clock-different zones, so only its
    // all-day flag keeps it out.
    let hotel = LegRow {
        summary: "Stay at Hotel du Louvre".into(),
        all_day: true,
        start: "2026-11-27T14:00:00Z".into(),
        end: Some("2026-11-28T11:00:00Z".into()),
        start_zone: Some("Europe/London".into()),
        end_zone: Some("Europe/Paris".into()),
        ..gmail_flight()
    };
    assert_eq!(kind_of(&hotel), None);
    let dinner = LegRow {
        summary: "Dinner at Le Comptoir".into(),
        start: "2026-11-27T19:00:00Z".into(),
        end: Some("2026-11-27T21:00:00Z".into()),
        start_zone: Some("Europe/Paris".into()),
        end_zone: None,
        ..gmail_flight()
    };
    assert_eq!(kind_of(&dinner), None);
    let same = LegRow {
        end_zone: Some("Europe/Paris".into()),
        ..dinner
    };
    assert_eq!(kind_of(&same), None);
}

#[test]
fn a_three_day_gmail_event_with_two_zones_is_not_a_leg() {
    let long = LegRow {
        summary: "Car rental".into(),
        start: "2026-11-27T10:00:00Z".into(),
        end: Some("2026-11-30T10:00:00Z".into()),
        ..gmail_flight()
    };
    assert_eq!(kind_of(&long), None);
    let flight_word = LegRow {
        summary: "Flight week".into(),
        ..long
    };
    assert_eq!(kind_of(&flight_word), None);
}

// --- the keyword rule ---

#[test]
fn a_hand_typed_flight_with_two_clock_different_zones_is_a_leg() {
    let leg = classify_leg(&keyword_flight()).expect("a hand-typed two-zone flight is a leg");
    assert_eq!(leg.kind, LegKind::Keyword);
    assert_eq!(
        (leg.from_zone.as_str(), leg.to_zone.as_str()),
        ("Europe/London", "America/New_York")
    );
}

#[test]
fn a_keyword_event_with_one_zone_is_not_a_leg() {
    let row = LegRow {
        end_zone: None,
        ..keyword_flight()
    };
    assert_eq!(
        kind_of(&row),
        None,
        "a keyword alone can't say where you land"
    );
}

#[test]
fn a_keyword_event_with_two_same_clock_zones_is_not_a_leg() {
    for (a, b) in [
        ("Europe/London", "Europe/London"),
        ("Europe/Dublin", "Europe/London"),
        ("Europe/Berlin", "Europe/Paris"),
    ] {
        let row = LegRow {
            start_zone: Some(a.into()),
            end_zone: Some(b.into()),
            ..keyword_flight()
        };
        assert_eq!(kind_of(&row), None, "{a} and {b}");
    }
}

#[test]
fn flight_lessons_and_flights_of_stairs_are_not_legs_even_with_two_zones() {
    for summary in [
        "Flight lesson",
        "flight training with Sam",
        "Flight school open day",
        "Flight simulator",
        "flight test",
        "Flight club",
        "Run up the flight of stairs",
        "Flights of steps challenge",
    ] {
        let row = LegRow {
            summary: summary.into(),
            ..keyword_flight()
        };
        assert_eq!(kind_of(&row), None, "{summary}");
        assert!(denied_phrase(summary), "{summary}");
    }
    assert!(!denied_phrase("Flight to Paris"));
    assert!(!denied_phrase("Flight of the Conchords tickets"));
    assert!(!denied_phrase("Flight"));
}

#[test]
fn a_shared_calendars_flight_or_someone_elses_invite_is_not_a_keyword_leg() {
    let shared = LegRow {
        own_primary: false,
        ..keyword_flight()
    };
    assert_eq!(kind_of(&shared), None);
    let invited = LegRow {
        organizer_self: false,
        ..keyword_flight()
    };
    assert_eq!(
        kind_of(&invited),
        None,
        "organised elsewhere: not the user's own plan"
    );
}

#[test]
fn a_declined_or_cancelled_keyword_flight_is_not_a_leg() {
    assert_eq!(
        kind_of(&LegRow {
            declined: true,
            ..keyword_flight()
        }),
        None
    );
    assert_eq!(
        kind_of(&LegRow {
            status: Some("cancelled".into()),
            ..keyword_flight()
        }),
        None
    );
}

#[test]
fn a_three_day_flight_week_is_not_a_leg() {
    let week = LegRow {
        summary: "Flight week".into(),
        end: Some("2026-11-30T10:00:00Z".into()),
        ..keyword_flight()
    };
    assert_eq!(kind_of(&week), None);
}

#[test]
fn a_leg_lasts_twenty_minutes_to_twenty_four_hours() {
    let lasting = |end: &str| LegRow {
        start: "2026-11-27T10:00:00Z".into(),
        end: Some(end.into()),
        ..keyword_flight()
    };
    assert_eq!(kind_of(&lasting("2026-11-27T10:19:59Z")), None);
    assert!(kind_of(&lasting("2026-11-27T10:20:00Z")).is_some());
    assert!(kind_of(&lasting("2026-11-28T10:00:00Z")).is_some());
    assert_eq!(kind_of(&lasting("2026-11-28T10:00:01Z")), None);
    assert_eq!(
        kind_of(&lasting("2026-11-27T09:00:00Z")),
        None,
        "lands before it leaves"
    );
    let no_end = LegRow {
        end: None,
        ..keyword_flight()
    };
    assert_eq!(kind_of(&no_end), None);
}

#[test]
fn a_gmail_flight_is_named_by_the_word_rule_first() {
    let met = rules(&gmail_flight());
    assert_eq!(
        met,
        Rules {
            gmail: true,
            gmail_zones: true,
            keyword: false
        },
        "a Gmail event never takes the keyword rule"
    );
    assert_eq!(kind_of(&gmail_flight()), Some(LegKind::Gmail));
}

// --- the word ---

#[test]
fn the_flight_word_is_a_whole_word_in_any_case() {
    for yes in [
        "Flight to Paris",
        "FLIGHTS home",
        "BA304 flight",
        "flight#2",
        "(flight)",
    ] {
        assert!(mentions_flight(yes), "{yes}");
    }
    for no in [
        "Inflight wifi",
        "Flightless birds",
        "Vol pour Paris",
        "Flug nach Paris",
        "",
        "flight_plan",
    ] {
        assert!(!mentions_flight(no), "{no}");
    }
}

// --- clocks ---

#[test]
fn clocks_differ_compares_offsets_across_the_year() {
    let winter = [t("2026-01-10T12:00:00Z")];
    // Same offset in winter, but London changes its clocks and Reykjavik doesn't.
    assert!(clocks_differ(
        tz("Atlantic/Reykjavik"),
        tz("Europe/London"),
        &winter
    ));
    assert!(!clocks_differ(
        tz("Europe/Dublin"),
        tz("Europe/London"),
        &winter
    ));
    assert!(!clocks_differ(
        tz("Europe/Berlin"),
        tz("Europe/Paris"),
        &winter
    ));
    assert!(!clocks_differ(
        tz("Asia/Calcutta"),
        tz("Asia/Kolkata"),
        &winter
    ));
    assert!(!clocks_differ(
        tz("Australia/Sydney"),
        tz("Australia/Melbourne"),
        &winter
    ));
    // Arizona keeps standard time all year; Denver changes in summer.
    assert!(clocks_differ(
        tz("America/Phoenix"),
        tz("America/Denver"),
        &winter
    ));
    assert!(clocks_differ(
        tz("Europe/London"),
        tz("America/New_York"),
        &winter
    ));
    assert!(!clocks_differ(
        tz("Europe/London"),
        tz("Europe/London"),
        &winter
    ));
    // Kolkata's half hour counts like any other offset.
    assert!(clocks_differ(tz("Asia/Kolkata"), tz("Asia/Dhaka"), &winter));
    assert!(
        !clocks_differ(tz("Europe/London"), tz("America/New_York"), &[]),
        "no instant, nothing to compare at"
    );
}

// --- the window ---

#[test]
fn flight_legs_lists_the_legs_touching_the_window_soonest_first() {
    let now = t("2026-11-28T12:00:00Z");
    let at = |id: &str, depart: &str, arrive: &str| LegRow {
        id: id.into(),
        start: depart.into(),
        end: Some(arrive.into()),
        ..gmail_flight()
    };
    let rows = vec![
        at("late", "2026-11-29T08:00:00Z", "2026-11-29T09:20:00Z"),
        at("early", "2026-11-25T13:00:00Z", "2026-11-25T14:20:00Z"),
        // Lands before the window opens (now - 3 days).
        at("gone", "2026-11-24T08:00:00Z", "2026-11-24T09:20:00Z"),
        // Leaves before the window but lands inside it.
        at("across", "2026-11-25T02:00:00Z", "2026-11-25T14:00:00Z"),
        // Leaves at the window's end.
        at("after", "2026-11-30T12:00:00Z", "2026-11-30T13:20:00Z"),
        // Lands exactly as the window opens: not inside it.
        at("edge", "2026-11-25T10:40:00Z", "2026-11-25T12:00:00Z"),
    ];
    let legs = evidence(&rows, now).legs;
    let ids: Vec<&str> = legs.iter().map(|l| l.id.as_str()).collect();
    assert_eq!(ids, vec!["across", "early", "late"]);
}

#[test]
fn the_same_flight_on_two_calendars_is_one_leg_kept_the_same_way_every_time() {
    let a = LegRow {
        id: "gcal:b@x.com:b@x.com:f1".into(),
        ..gmail_flight()
    };
    let b = LegRow {
        id: "gcal:a@x.com:a@x.com:f1".into(),
        ..gmail_flight()
    };
    let from = t("2026-11-26T00:00:00Z");
    let to = t("2026-11-29T00:00:00Z");
    for rows in [vec![a.clone(), b.clone()], vec![b.clone(), a.clone()]] {
        let legs = flight_legs(&rows, from, to);
        assert_eq!(legs.len(), 1);
        assert_eq!(legs[0].id, "gcal:a@x.com:a@x.com:f1");
    }
    // A copy that meets an earlier rule wins over a smaller id.
    let typed = LegRow {
        id: "gcal:0@x.com:0@x.com:k".into(),
        event_type: None,
        organizer_self: true,
        ..gmail_flight()
    };
    let legs = flight_legs(&[typed, a.clone()], from, to);
    assert_eq!(legs.len(), 1);
    assert_eq!(
        (legs[0].kind, legs[0].id.as_str()),
        (LegKind::Gmail, "gcal:b@x.com:b@x.com:f1")
    );
}

// --- the hint (question 1) ---

fn hint_row(start: &str) -> LegRow {
    LegRow {
        summary: "Flight to Paris".into(),
        event_type: Some("default".into()),
        start: start.into(),
        end: Some("2026-12-31T00:00:00Z".into()),
        start_zone: None,
        end_zone: None,
        ..gmail_flight()
    }
}

#[test]
fn a_plain_flight_event_in_the_last_two_days_is_a_hint() {
    let now = t("2026-11-28T12:00:00Z");
    assert!(flight_hint(&[hint_row("2026-11-26T13:00:00Z")], now));
    assert!(
        flight_hint(&[hint_row("2026-11-26T12:00:00Z")], now),
        "48 h exactly"
    );
    assert!(
        flight_hint(&[hint_row("2026-11-28T12:00:00Z")], now),
        "starting now"
    );
    assert!(
        !flight_hint(&[hint_row("2026-11-26T11:59:59Z")], now),
        "older"
    );
    assert!(
        !flight_hint(&[hint_row("2026-11-28T12:00:01Z")], now),
        "not yet"
    );
}

/// Google rows only: an Outlook guest list never marks which guest is the user, so a declined
/// Outlook invitation can't be told from an accepted one, and an Outlook "Flight to Paris" on the
/// default calendar never hints, declined or not.
#[test]
fn an_outlook_row_never_hints() {
    let now = t("2026-11-28T12:00:00Z");
    let outlook = LegRow {
        id: "outlook:me@x.com:AAA:e1".into(),
        google: false,
        organizer_self: false,
        event_type: None,
        ..hint_row("2026-11-27T09:00:00Z")
    };
    assert!(!flight_hint(std::slice::from_ref(&outlook), now));
    // The same row on a Google calendar does hint: the provider is the only difference.
    let google = LegRow {
        google: true,
        ..outlook
    };
    assert!(flight_hint(&[google], now));
}

#[test]
fn the_hint_skips_what_isnt_the_users_own_flight() {
    let now = t("2026-11-28T12:00:00Z");
    let base = hint_row("2026-11-27T09:00:00Z");
    for (why, row) in [
        (
            "declined",
            LegRow {
                declined: true,
                ..base.clone()
            },
        ),
        (
            "cancelled",
            LegRow {
                status: Some("cancelled".into()),
                ..base.clone()
            },
        ),
        (
            "someone else's calendar",
            LegRow {
                own_primary: false,
                ..base.clone()
            },
        ),
        (
            "all-day",
            LegRow {
                // A timed start inside the 48 hours: only the all-day flag keeps it out.
                all_day: true,
                ..base.clone()
            },
        ),
        (
            "a flight lesson",
            LegRow {
                summary: "Flight lesson".into(),
                ..base.clone()
            },
        ),
        (
            "no word",
            LegRow {
                summary: "Trip to Paris".into(),
                ..base.clone()
            },
        ),
    ] {
        assert!(!flight_hint(&[row], now), "{why}");
    }
}

// --- the shapes the page reads ---

#[test]
fn the_evidence_serializes_with_snake_case_fields_and_kinds() {
    let now = t("2026-11-28T12:00:00Z");
    let train = LegRow {
        summary: "Train to Paris".into(),
        ..gmail_flight()
    };
    let json = serde_json::to_value(evidence(&[train], now)).unwrap();
    assert_eq!(
        json,
        serde_json::json!({
            "legs": [{
                "id": "gcal:me@x.com:me@x.com:f1",
                "from_zone": "Europe/London",
                "to_zone": "Europe/Paris",
                "depart": "2026-11-27T08:00:00Z",
                "arrive": "2026-11-27T09:20:00Z",
                "kind": "gmail_zones"
            }],
            "hint": false
        })
    );
    for (kind, name) in [
        (LegKind::Gmail, "gmail"),
        (LegKind::GmailZones, "gmail_zones"),
        (LegKind::Keyword, "keyword"),
    ] {
        assert_eq!(serde_json::to_value(kind).unwrap(), name);
    }
}

// --- the read ---

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn add_calendar(conn: &Connection, id: &str, remote: &str, primary: bool) {
    calendar::upsert_calendar(
        conn,
        &Calendar {
            id: id.into(),
            source_id: "gcal:me@x.com".into(),
            provider: "google".into(),
            remote_id: Some(remote.into()),
            name: remote.into(),
            color: None,
            selected: true,
            is_primary: primary,
            quiet: false,
            kind: None,
            facts: CalendarFacts::default(),
        },
    )
    .unwrap();
}

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    calendar::upsert_source(
        &conn,
        "gcal:me@x.com",
        "google",
        Some("me@x.com"),
        "me@x.com",
    )
    .unwrap();
    add_calendar(&conn, "gcal:me@x.com:me@x.com", "me@x.com", true);
    add_calendar(
        &conn,
        "gcal:me@x.com:team@group.calendar.google.com",
        "team@group.calendar.google.com",
        false,
    );
    (dir, conn)
}

fn google_event(calendar_id: &str, id: &str, extra: serde_json::Value) -> calendar::CalendarEvent {
    let mut it = serde_json::json!({
        "id": id,
        "status": "confirmed",
        "summary": "Flight to Paris (BA304)",
        "eventType": "fromGmail",
        "start": { "dateTime": "2026-11-27T08:00:00Z", "timeZone": "Europe/London" },
        "end": { "dateTime": "2026-11-27T10:20:00+01:00", "timeZone": "Europe/Paris" }
    });
    for (k, v) in extra.as_object().unwrap() {
        it[k] = v.clone();
    }
    calendar::parse_event(calendar_id, &it).unwrap()
}

#[test]
fn the_read_knows_whose_calendar_a_row_is_on_and_the_users_reply() {
    let (_d, conn) = store();
    let own = "gcal:me@x.com:me@x.com";
    let team = "gcal:me@x.com:team@group.calendar.google.com";
    calendar::replace_events(
        &conn,
        own,
        &[
            google_event(own, "f1", serde_json::json!({})),
            google_event(
                own,
                "f2",
                serde_json::json!({
                    "attendees": [{ "email": "me@x.com", "self": true, "responseStatus": "declined" }]
                }),
            ),
            // Outside the read.
            google_event(
                own,
                "old",
                serde_json::json!({
                    "start": { "dateTime": "2026-10-01T08:00:00Z", "timeZone": "Europe/London" },
                    "end": { "dateTime": "2026-10-01T09:20:00Z", "timeZone": "Europe/Paris" }
                }),
            ),
        ],
        true,
    )
    .unwrap();
    calendar::replace_events(
        &conn,
        team,
        &[google_event(team, "f3", serde_json::json!({}))],
        true,
    )
    .unwrap();

    let now = t("2026-11-28T12:00:00Z");
    let (from, to) = evidence_window(now);
    let rows = rows_starting_between(&conn, from, to).unwrap();
    let facts: Vec<(&str, bool, bool, bool)> = rows
        .iter()
        .map(|r| (r.id.as_str(), r.own_primary, r.declined, r.google))
        .collect();
    assert_eq!(
        facts,
        vec![
            ("gcal:me@x.com:me@x.com:f1", true, false, true),
            ("gcal:me@x.com:me@x.com:f2", true, true, true),
            (
                "gcal:me@x.com:team@group.calendar.google.com:f3",
                false,
                false,
                true
            ),
        ]
    );
    assert_eq!(rows[0].start_zone.as_deref(), Some("Europe/London"));
    assert_eq!(rows[0].end_zone.as_deref(), Some("Europe/Paris"));
    assert_eq!(rows[0].end.as_deref(), Some("2026-11-27T09:20:00Z"));

    // Only the user's own, undeclined flight is a leg.
    let found = evidence(&rows, now);
    let ids: Vec<&str> = found.legs.iter().map(|l| l.id.as_str()).collect();
    assert_eq!(ids, vec!["gcal:me@x.com:me@x.com:f1"]);
    assert!(found.hint, "the user's own flight started 28 hours ago");
    // Without it, the declined copy and the shared calendar's copy are no hint.
    let others: Vec<LegRow> = rows
        .iter()
        .filter(|r| r.id != "gcal:me@x.com:me@x.com:f1")
        .cloned()
        .collect();
    assert_eq!(others.len(), 2);
    assert!(!flight_hint(&others, now));
}

/// The read reaches a day further back than the legs' window, because a leg can leave up to 24
/// hours before it lands: a long flight that left before `now - 3 days` and landed after it is read
/// and listed, and a row starting just before that extra day is not read at all.
#[test]
fn the_read_reaches_back_far_enough_for_a_long_flight() {
    let (_d, conn) = store();
    let own = "gcal:me@x.com:me@x.com";
    let at = |id: &str, depart: &str, arrive: &str| {
        google_event(
            own,
            id,
            serde_json::json!({
                "start": { "dateTime": depart, "timeZone": "Europe/London" },
                "end": { "dateTime": arrive, "timeZone": "Asia/Singapore" }
            }),
        )
    };
    calendar::replace_events(
        &conn,
        own,
        &[
            // 23 h, leaving 22 h before the window (now - 3 days) opens, landing an hour inside it.
            at("long", "2026-11-24T14:00:00Z", "2026-11-25T13:00:00Z"),
            // Starts a second before the read (now - 3 days - 24 h).
            at("before", "2026-11-24T11:59:59Z", "2026-11-25T11:00:00Z"),
        ],
        true,
    )
    .unwrap();
    let now = t("2026-11-28T12:00:00Z");
    let (from, to) = evidence_window(now);
    assert_eq!(
        (from, to),
        (t("2026-11-24T12:00:00Z"), t("2026-11-30T12:00:00Z"))
    );
    let rows = rows_starting_between(&conn, from, to).unwrap();
    let read: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(read, vec!["gcal:me@x.com:me@x.com:long"]);
    let legs = evidence(&rows, now).legs;
    let ids: Vec<&str> = legs.iter().map(|l| l.id.as_str()).collect();
    assert_eq!(ids, vec!["gcal:me@x.com:me@x.com:long"]);
}

#[test]
fn the_read_goes_through_the_start_index() {
    let (_d, conn) = store();
    let plan: Vec<String> = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {LEG_ROWS_SQL}"))
        .unwrap()
        .query_map(
            params!["2026-11-24T12:00:00Z", "2026-11-30T12:00:00Z"],
            |r| r.get(3),
        )
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert!(
        plan.iter().any(|p| p.contains("idx_calendar_events_start")),
        "{plan:?}"
    );
}

// --- the Developer probe ---

#[test]
fn the_probe_counts_each_question_apart() {
    let train = LegRow {
        id: "t".into(),
        summary: "Train to Paris".into(),
        ..gmail_flight()
    };
    let unzoned = LegRow {
        id: "u".into(),
        start_zone: None,
        end_zone: None,
        ..gmail_flight()
    };
    let lesson = LegRow {
        id: "l".into(),
        summary: "Flight lesson".into(),
        ..keyword_flight()
    };
    let outlook = LegRow {
        id: "o".into(),
        google: false,
        ..gmail_flight()
    };
    let c = probe_counts(&[
        gmail_flight(),
        train,
        unzoned,
        keyword_flight(),
        lesson,
        outlook,
    ]);
    assert_eq!(
        c,
        ProbeCounts {
            google_rows: 5,
            google_with_a_zone: 4,
            gmail: 3,
            gmail_both_zones: 2,
            gmail_zones_differ: 2,
            gmail_flight_word: 2,
            gmail_flight_word_both_zones: 1,
            other_flight_word: 2,
            other_flight_word_zones_differ: 2,
            rule_gmail: 1,
            rule_gmail_zones: 2,
            rule_keyword: 1,
        }
    );
}

#[test]
fn the_probe_names_no_title_place_or_row() {
    let now = t("2026-11-28T12:00:00Z");
    let rows = vec![gmail_flight(), keyword_flight()];
    let report = probe(&rows, now, t("2026-10-01T00:00:00Z"), None);
    assert_eq!(report.legs.len(), 2);
    assert_eq!(report.past.rule_gmail, 1);
    assert_eq!(report.past_live.rule_keyword, 1);
    assert_eq!(report.upcoming, ProbeCounts::default());
    let text = serde_json::to_string(&report).unwrap();
    for leak in ["Paris (BA304)", "New York", "me@x.com", "\"id\"", "summary"] {
        assert!(!text.contains(leak), "{leak} in {text}");
    }
    let leg = serde_json::to_value(&report.legs[0]).unwrap();
    let mut keys: Vec<&str> = leg
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec!["arrive", "depart", "from_zone", "kind", "to_zone"]
    );
}

#[test]
fn the_probe_splits_the_live_band_from_older_rows() {
    let now = t("2026-11-28T12:00:00Z");
    let old = LegRow {
        id: "old".into(),
        start: "2026-06-01T08:00:00Z".into(),
        end: Some("2026-06-01T09:20:00Z".into()),
        ..gmail_flight()
    };
    let ahead = LegRow {
        id: "ahead".into(),
        start: "2027-02-01T08:00:00Z".into(),
        end: Some("2027-02-01T09:20:00Z".into()),
        ..gmail_flight()
    };
    let report = probe(
        &[old, gmail_flight(), ahead],
        now,
        t("2026-10-01T00:00:00Z"),
        Some("2026-11-28T11:45:00.000Z".into()),
    );
    assert_eq!(report.past.gmail, 2);
    assert_eq!(report.past_live.gmail, 1);
    assert_eq!(report.upcoming.gmail, 1);
    assert_eq!(report.legs.len(), 1, "legs only within 30 days");
    assert_eq!(report.live_from, "2026-10-01T00:00:00Z");
}
