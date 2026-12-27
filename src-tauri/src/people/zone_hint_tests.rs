// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The hint behind a person's time difference: which row answers, what is read from it, and where
//! it goes. Every person is invented; the places are public landmarks.

use rusqlite::Connection;
use serde_json::{json, Value};

use super::pin_tests::{pin, set_pin};
use super::place::PlacePin;
use super::tests::{detail, draft, person, store};
use super::zone_hint::{hints, HintSource, ZoneHint};
use super::*;
use crate::calendar::Attendee;

const TODAY: &str = "2026-12-24";

fn address(label: &str, parts: Value) -> DetailDraft {
    DetailDraft {
        kind: "address".into(),
        label: label.into(),
        value: "composed by PM".into(),
        parts: Some(parts),
        ..Default::default()
    }
}

/// An address held only as text.
fn plain(label: &str, value: &str) -> DetailDraft {
    DetailDraft {
        label: label.into(),
        ..detail("address", value)
    }
}

fn now_at(value: &str, from: Option<&str>) -> DetailDraft {
    DetailDraft {
        from_date: from.map(str::to_string),
        ..detail("location", value)
    }
}

fn with(conn: &Connection, details: Vec<DetailDraft>) -> i64 {
    let d = PersonDraft {
        details,
        ..draft("Alex", "Example")
    };
    create_person(conn, &d).unwrap()
}

fn hint(conn: &Connection, id: i64) -> Option<ZoneHint> {
    hints(conn, &[id], TODAY).unwrap().remove(&id)
}

fn hint_for(details: Vec<DetailDraft>) -> Option<ZoneHint> {
    let (_d, conn) = store();
    let id = with(&conn, details);
    hint(&conn, id)
}

fn read(details: Vec<DetailDraft>) -> (Option<&'static str>, String, Vec<String>) {
    let h = hint_for(details).expect("a hint");
    (h.zone, h.country, h.areas)
}

/// [`read`] for one row that carries a stored pin.
fn read_pinned(row: DetailDraft, pin: PlacePin) -> (Option<&'static str>, String, Vec<String>) {
    let (_d, conn) = store();
    let id = with(&conn, vec![row]);
    set_pin(&conn, get_person(&conn, id).unwrap().details[0].id, &pin);
    let h = hint(&conn, id).expect("a hint");
    (h.zone, h.country, h.areas)
}

/// Each address that says something and holds today, and where they are now.
#[test]
fn a_record_says_which_of_its_places_a_map_shows() {
    let (_d, conn) = store();
    let dated = |kind: &str, value: &str, from: Option<&str>, to: Option<&str>| DetailDraft {
        from_date: from.map(str::to_string),
        to_date: to.map(str::to_string),
        ..detail(kind, value)
    };
    let id = with(
        &conn,
        vec![
            plain("home", "1 Example Road, Leeds, UK"),
            plain("work", "2 Example Road, Paris"),
            dated("address", "an address that ended", None, Some("2001")),
            dated("address", "an address to come", Some("2999"), None),
            detail("phone", "+44 1632 960 001"),
            dated("location", "Lisbon", Some("2024"), None),
            dated("location", "Porto", Some("2025"), None),
        ],
    );
    let shown = |id: i64| -> Vec<String> {
        let person = get_person(&conn, id).unwrap();
        let of = |d: &Detail| person.on_map.contains(&d.id).then(|| d.value.clone());
        person.details.iter().filter_map(of).collect()
    };
    let expected = [
        "1 Example Road, Leeds, UK",
        "2 Example Road, Paris",
        "Porto",
    ];
    assert_eq!(shown(id), expected);
    // Neither the export nor the sync reads it, and nobody in Trash is on the map.
    assert!(get_person_core(&conn, id).unwrap().on_map.is_empty());
    trash_people(&conn, &[id], &[]).unwrap();
    assert!(shown(id).is_empty());
    let nowhere = with(&conn, vec![detail("phone", "+44 1632 960 002")]);
    assert!(get_person(&conn, nowhere).unwrap().on_map.is_empty());
}

#[test]
fn a_pin_at_a_town_or_finer_names_the_zone_and_a_coarser_one_only_the_country() {
    let parts = json!({"city": "Los Angeles", "region": "California", "country": "United States"});
    for precision in ["building", "street", "postcode", "city"] {
        let d = address("home", parts.clone());
        let zone = read_pinned(d, pin(34.0537, -118.2428, precision, "US")).0;
        assert_eq!(zone, Some("America/Los_Angeles"), "{precision}");
    }
    for precision in ["region", "country"] {
        let d = address("home", parts.clone());
        assert_eq!(
            read_pinned(d, pin(37.0, -119.5, precision, "US")),
            (
                None,
                "US".into(),
                vec!["Los Angeles".into(), "California".into()]
            ),
            "{precision}"
        );
    }
    // A pin with no words to go on still says the country.
    let d = plain("", "Somewhere quiet");
    assert_eq!(read_pinned(d, pin(46.0, 2.0, "country", "FR")).1, "FR");
}

#[test]
fn parts_give_a_country_a_town_and_a_region() {
    let parts = json!({
        "street": "1 Example Street", "city": "Sydney", "region": "NSW", "postal_code": "2000",
        "country": "Australia"
    });
    assert_eq!(
        read(vec![address("home", parts)]),
        (None, "AU".into(), vec!["Sydney".into(), "NSW".into()])
    );
    // No country: the town is passed on alone, for the page to match or not.
    assert_eq!(
        read(vec![address("home", json!({"city": "Lisbon"}))]),
        (None, String::new(), vec!["Lisbon".into()])
    );
    // A country PM can't read must not leave a town to be matched somewhere else.
    assert_eq!(
        read(vec![address(
            "home",
            json!({"city": "Paris", "country": "Ruritania"})
        )]),
        (None, String::new(), vec![])
    );
}

#[test]
fn one_line_of_text_gives_its_last_part_as_the_country() {
    assert_eq!(
        read(vec![plain(
            "home",
            "1 Example Street\nSpringfield, Illinois 62701\nUnited States"
        )]),
        (
            None,
            "US".into(),
            vec![
                "Example Street".into(),
                "Springfield".into(),
                "Illinois".into()
            ]
        )
    );
    assert_eq!(
        read(vec![now_at("Tokyo, Japan", None)]),
        (None, "JP".into(), vec!["Tokyo".into()])
    );
    assert_eq!(
        read(vec![now_at("Japan", None)]),
        (None, "JP".into(), vec![])
    );
    // "CA" at the end of a line is California far more often than Canada.
    assert_eq!(
        read(vec![now_at("Los Angeles, CA", None)]),
        (None, String::new(), vec!["Los Angeles".into(), "CA".into()])
    );
    assert_eq!(read(vec![now_at("Leeds, UK", None)]).1, "GB");
}

#[test]
fn georgia_at_the_end_of_a_line_is_the_country_only_beside_its_own_towns() {
    // The US state: no country is claimed, so the page won't answer with Tbilisi's clock.
    assert_eq!(
        read(vec![now_at("Atlanta, Georgia", None)]),
        (
            None,
            String::new(),
            vec!["Atlanta".into(), "Georgia".into()]
        )
    );
    assert_eq!(read(vec![now_at("Georgia", None)]).1, "");
    assert_eq!(read(vec![now_at("Tbilisi, Georgia", None)]).1, "GE");
    assert_eq!(read(vec![now_at("Atlanta, Georgia, USA", None)]).1, "US");
    // A country field, or a pin, is no guess.
    let parts = json!({"city": "Gori", "country": "Georgia"});
    assert_eq!(read(vec![address("home", parts)]).1, "GE");
    let pinned = now_at("Gori, Georgia", None);
    assert_eq!(
        read_pinned(pinned, pin(41.98, 44.11, "region", "GE")).1,
        "GE"
    );
}

#[test]
fn a_current_place_comes_before_an_address_and_an_ended_one_does_not_count() {
    let home = || {
        address(
            "home",
            json!({"city": "London", "country": "United Kingdom"}),
        )
    };
    let h = hint_for(vec![home(), now_at("Tokyo, Japan", None)]).unwrap();
    assert_eq!((h.source, h.country.as_str()), (HintSource::Now, "JP"));

    let ended = |to: &str| DetailDraft {
        to_date: Some(to.into()),
        ..now_at("Tokyo, Japan", None)
    };
    for past in ["2026-12-23", "2026-11", "2025"] {
        let h = hint_for(vec![home(), ended(past)]).unwrap();
        assert_eq!(h.source, HintSource::Home, "{past}");
    }
    // Still going: it ends today, this month or this year, or later.
    for still in ["2026-12-24", "2026-12", "2026", "2027-01"] {
        let h = hint_for(vec![home(), ended(still)]).unwrap();
        assert_eq!(h.source, HintSource::Now, "{still}");
    }
    // Not there yet.
    let h = hint_for(vec![home(), now_at("Tokyo, Japan", Some("2027-03"))]).unwrap();
    assert_eq!(h.source, HintSource::Home);
}

#[test]
fn the_newest_since_wins_and_without_dates_the_first_does() {
    let country = |d: Vec<DetailDraft>| hint_for(d).unwrap().country;
    assert_eq!(
        country(vec![
            now_at("Tokyo, Japan", Some("2025-01")),
            now_at("Porto, Portugal", Some("2026-06")),
        ]),
        "PT"
    );
    assert_eq!(
        country(vec![
            now_at("Tokyo, Japan", None),
            now_at("Porto, Portugal", None),
        ]),
        "JP"
    );
}

#[test]
fn the_home_address_comes_before_the_first_one() {
    let work = || address("work", json!({"city": "Paris", "country": "France"}));
    let home = address("Home", json!({"city": "Tokyo", "country": "Japan"}));
    let h = hint_for(vec![work(), home]).unwrap();
    assert_eq!((h.source, h.country.as_str()), (HintSource::Home, "JP"));
    let other = address("other", json!({"city": "Tokyo", "country": "Japan"}));
    let h = hint_for(vec![work(), other]).unwrap();
    assert_eq!((h.source, h.country.as_str()), (HintSource::Address, "FR"));
}

#[test]
fn nobody_without_an_address_or_a_place_has_a_hint() {
    let (_d, conn) = store();
    let none = person(&conn, "Alex", "Example");
    // A phone's country code and an email's domain say nothing about where someone is.
    let other = with(
        &conn,
        vec![
            detail("phone", "+81 3 0000 0000"),
            detail("email", "alex@example.jp"),
        ],
    );
    let ids = [none, other];
    assert!(hints(&conn, &ids, TODAY).unwrap().is_empty());
    assert!(hints(&conn, &[], TODAY).unwrap().is_empty());
}

#[test]
fn the_list_the_record_and_the_meeting_card_carry_it_and_nothing_else_does() {
    let (_d, conn) = store();
    let home = address(
        "home",
        json!({"city": "London", "country": "United Kingdom"}),
    );
    let id = with(&conn, vec![home, detail("email", "alex@example.com")]);
    let home_id = get_person(&conn, id)
        .unwrap()
        .details
        .iter()
        .find(|d| d.kind == "address")
        .unwrap()
        .id;
    set_pin(&conn, home_id, &pin(51.503488, -0.127697, "building", "GB"));
    let bare = person(&conn, "Ramit", "Example");

    let rows = list_people(&conn, ListFilter::All, None, ListSort::First).unwrap();
    let row = rows.iter().find(|r| r.id == id).unwrap();
    assert_eq!(row.zone_hint.as_ref().unwrap().zone, Some("Europe/London"));
    assert!(rows
        .iter()
        .find(|r| r.id == bare)
        .unwrap()
        .zone_hint
        .is_none());
    // A zone's name, never a position.
    let json = serde_json::to_string(row).unwrap();
    assert!(!json.contains("51.50") && !json.contains("0.127"), "{json}");

    let record = get_person(&conn, id).unwrap();
    assert_eq!(record.zone_hint, row.zone_hint);
    assert_eq!(
        record.zone_hint.unwrap().detail_id,
        record
            .details
            .iter()
            .find(|d| d.kind == "address")
            .unwrap()
            .id
    );
    // What the sync and the export read has no use for it.
    assert!(get_person_core(&conn, id).unwrap().zone_hint.is_none());

    let guest = Attendee {
        email: Some("alex@example.com".into()),
        ..Default::default()
    };
    let guests = meet::event_guests(&conn, &[guest]).unwrap();
    assert_eq!(guests.known[0].zone_hint, row.zone_hint);
}
