// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The one read of the address book a mod may have. Every person is invented.

use serde_json::json;

use super::super::pin_tests::{pin, set_pin};
use super::super::tests::{detail, draft, store};
use super::super::*;
use super::*;

const TODAY: &str = "2026-12-26";

fn all(conn: &Connection) -> Vec<Place> {
    let page = places_on(conn, None, TODAY, PER_PAGE).unwrap();
    assert!(page.next.is_none());
    page.places
}

fn texts(conn: &Connection) -> Vec<String> {
    let mut texts: Vec<_> = all(conn).into_iter().map(|p| p.text).collect();
    texts.sort();
    texts
}

fn add(conn: &Connection, name: &str, details: Vec<DetailDraft>) -> i64 {
    let person = PersonDraft {
        details,
        ..draft(name, "Example")
    };
    create_person(conn, &person).unwrap()
}

fn dated(kind: &str, value: &str, from: Option<&str>, to: Option<&str>) -> DetailDraft {
    DetailDraft {
        from_date: from.map(str::to_owned),
        to_date: to.map(str::to_owned),
        ..detail(kind, value)
    }
}

/// An address as one text, read the way a stored one is.
/// Its town, and what that is in.
fn names(wanted: &Wanted) -> Vec<&str> {
    let names = wanted.town.iter().chain(&wanted.within);
    names.map(String::as_str).collect()
}

fn read(value: &str) -> Wanted {
    let (_dir, conn) = store();
    add(&conn, "Ada", vec![detail(KIND_ADDRESS, value)]);
    all(&conn).remove(0).wanted
}

#[test]
fn a_row_is_these_fields_and_nothing_of_the_others() {
    let (_dir, conn) = store();
    let ada = PersonDraft {
        born_on: Some("1990-02-03".into()),
        met_where: "planted where".into(),
        details: vec![
            DetailDraft {
                label: "Home".into(),
                ..detail(KIND_ADDRESS, "1 Example Road, Leeds, UK")
            },
            detail(KIND_WORK, "planted company"),
            detail(KIND_NICKNAME, "planted name"),
            dated(KIND_LOCATION, "Lisbon", Some("2026-03"), None),
        ],
        ..draft("Ada", "Example")
    };
    create_person(&conn, &ada).unwrap();
    let places = all(&conn);
    assert_eq!(places.len(), 2);
    let (home, now) = (&places[0], &places[1]);
    assert_eq!(home.person, now.person);
    assert_eq!(home.person.len(), 32);
    assert_eq!(home.name, "Ada Example");
    assert_eq!((home.label.as_str(), home.now), ("Home", false));
    assert_eq!(home.text, "1 Example Road, Leeds, UK");
    assert!(home.since.is_none());
    assert!(now.now && now.text == "Lisbon" && now.since.as_deref() == Some("2026-03"));
}

/// Moved to Trash, somebody is on no page; and so is somebody deleted between two pages.
#[test]
fn nobody_in_trash_is_on_a_page() {
    let (_dir, conn) = store();
    let home = "1 Example Road, Leeds ZL6 1DR, UK";
    let ada = add(&conn, "Ada", vec![detail(KIND_ADDRESS, home)]);
    add(&conn, "Bea", vec![detail(KIND_ADDRESS, "Paris")]);
    assert_eq!(texts(&conn), [home, "Paris"]);
    assert_eq!(countries(&conn).unwrap().len(), 1);
    trash_people(&conn, &[ada], &[]).unwrap();
    assert_eq!(texts(&conn), ["Paris"]);
    assert!(countries(&conn).unwrap().is_empty());
    restore_people(&conn, &[ada]).unwrap();
    assert_eq!(texts(&conn), [home, "Paris"]);
}

/// "Show on map" is beside those of somebody's rows that a map is told of, and no other: it would open on
/// nothing.
#[test]
fn a_record_offers_to_show_what_a_map_is_told() {
    let (_dir, conn) = store();
    let ada = add(
        &conn,
        "Ada",
        vec![
            detail(KIND_ADDRESS, "1 Example Road, Leeds, UK"),
            dated(KIND_ADDRESS, "ended", None, Some("2001")),
            detail(KIND_PHONE, "+44 1632 960 001"),
            dated(KIND_LOCATION, "Lisbon", Some("2024"), None),
            dated(KIND_LOCATION, "Porto", Some("2025"), None),
        ],
    );
    let mut told: Vec<i64> = all(&conn).iter().map(|p| p.id).collect();
    let mut offered = get_person(&conn, ada).unwrap().on_map;
    told.sort_unstable();
    offered.sort_unstable();
    assert_eq!((told.len(), told), (2, offered));
}

/// Somebody nobody gave a name is called by the first thing PM knows of them, and that can be how to reach
/// them. A nickname and a company are what PM calls them, and stay.
#[test]
fn a_name_that_is_only_a_way_to_reach_them_isnt_told() {
    let (_dir, conn) = store();
    let named = |details: Vec<DetailDraft>, home: &str| {
        let person = PersonDraft {
            details: [details, vec![detail(KIND_ADDRESS, home)]].concat(),
            ..PersonDraft::default()
        };
        create_person(&conn, &person).unwrap()
    };
    let email = || detail(KIND_EMAIL, "planted@example.org");
    let phone = || detail(KIND_PHONE, "+44 1632 960 001");
    let typed = named(vec![phone()], "a phone alone");
    named(vec![email(), phone()], "an email");
    named(vec![detail(KIND_NICKNAME, "Addie"), email()], "a nickname");
    named(vec![detail(KIND_WORK, "Example Ltd"), phone()], "a company");
    add(&conn, "Ada", vec![email(), detail(KIND_ADDRESS, "a name")]);
    let told = |conn: &Connection| {
        let mut told: Vec<_> = all(conn).into_iter().map(|p| (p.text, p.name)).collect();
        told.sort();
        told
    };
    let expected = [
        ("a company", "Example Ltd"),
        ("a name", "Ada Example"),
        ("a nickname", "Addie"),
        ("a phone alone", "No name"),
        ("an email", "No name"),
    ]
    .map(|(text, name)| (text.to_owned(), name.to_owned()));
    assert_eq!(told(&conn), expected);
    // Spaced in another way since.
    conn.execute(
        "UPDATE person_details SET value = '+441632960001' WHERE person_id = ?1 AND kind = ?2",
        params![typed, KIND_PHONE],
    )
    .unwrap();
    assert_eq!(told(&conn), expected);
}

#[test]
fn only_what_holds_today_is_told() {
    let (_dir, conn) = store();
    add(
        &conn,
        "Ada",
        vec![
            dated(KIND_ADDRESS, "still", Some("2020"), Some("2026")),
            dated(KIND_ADDRESS, "ended", None, Some("2026-11")),
            dated(KIND_ADDRESS, "not yet", Some("2027-01"), None),
            dated(KIND_LOCATION, "was in Paris", Some("2025"), Some("2026-06")),
            dated(KIND_LOCATION, "Lisbon", Some("2026-07"), None),
            dated(KIND_LOCATION, "Leeds", Some("2026-01"), None),
            detail(KIND_ADDRESS, " "),
        ],
    );
    assert_eq!(texts(&conn), ["Lisbon", "still"]);
}

#[test]
fn pages_go_on_after_the_last_row_whatever_went_or_came() {
    let (_dir, conn) = store();
    let people: Vec<i64> = ["Ada", "Bea", "Cy", "Dee"]
        .into_iter()
        .map(|name| {
            let two = ["home", "work"].map(|at| detail(KIND_ADDRESS, &format!("{name} {at}")));
            add(&conn, name, two.into())
        })
        .collect();
    let whole: Vec<_> = all(&conn).into_iter().map(|p| (p.person, p.id)).collect();
    assert_eq!(whole.len(), 8);
    assert!(whole.is_sorted(), "by person, then by row");
    let mut paged = Vec::new();
    let mut after: Option<Cursor> = None;
    loop {
        // An odd number, so that somebody's rows are cut in two.
        let page = places_on(&conn, after.as_ref(), TODAY, 3).unwrap();
        paged.extend(page.places.into_iter().map(|p| (p.person, p.id)));
        after = page.next.and_then(|next| Cursor::read(&next.text()));
        if after.is_none() {
            break;
        }
    }
    assert_eq!(paged, whole);
    // Whoever the first page ended with goes, and somebody on the next: neither is on it, and the rest are.
    let first = places_on(&conn, None, TODAY, 3).unwrap();
    let uid = |id: i64| -> String {
        conn.query_row("SELECT uid FROM people WHERE id = ?1", [id], |r| r.get(0))
            .unwrap()
    };
    let gone: Vec<i64> = people
        .into_iter()
        .filter(|id| [&whole[2].0, &whole[4].0].contains(&&uid(*id)))
        .collect();
    trash_people(&conn, &gone, &[]).unwrap();
    delete_people_now(&conn, &gone[1..]).unwrap();
    let next = places_on(&conn, first.next.as_ref(), TODAY, 100).unwrap();
    let next: Vec<_> = next.places.into_iter().map(|p| (p.person, p.id)).collect();
    assert_eq!(next, whole[6..]);
}

#[test]
fn only_a_cursor_of_pms_is_one() {
    let person = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    let good = format!("{person}.12");
    assert_eq!(Cursor::read(&good).unwrap().text(), good);
    for bad in [
        "",
        person,
        &format!("{person}."),
        &format!("{person}.0"),
        &format!("{person}.-1"),
        &format!("{person}.+1"),
        &format!("{person}.012"),
        &format!("{}.1", person.to_uppercase()),
        "%.1",
        "not one PM gave",
    ] {
        assert!(Cursor::read(bad).is_none(), "{bad}");
    }
}

#[test]
fn long_texts_are_cut() {
    let (_dir, conn) = store();
    let long = DetailDraft {
        label: "é".repeat(100),
        ..detail(KIND_ADDRESS, &"é".repeat(500))
    };
    let person = PersonDraft {
        display_name: "é".repeat(400),
        details: vec![long],
        ..PersonDraft::default()
    };
    create_person(&conn, &person).unwrap();
    let place = all(&conn).remove(0);
    let lengths = [&place.name, &place.label, &place.text].map(|t| t.chars().count());
    assert_eq!(lengths, [200, 60, 300]);
}

/// The country and the town come from the reader the time difference has, so Georgia is one place in PM.
#[test]
fn an_address_is_read_as_the_time_difference_reads_it() {
    let georgia = read("Tbilisi, Georgia");
    assert_eq!((georgia.country, names(&georgia)), ("GE", vec!["Tbilisi"]));
    let state = read("Atlanta, Georgia");
    assert_eq!(
        (state.country, names(&state)),
        ("", vec!["Atlanta", "Georgia"])
    );
    let home = read("Flat 5\n12 Example Road\nLeeds\nZL6 1DR\nUnited Kingdom");
    assert_eq!(home.country, "GB");
    assert_eq!(names(&home), ["Leeds"]);
    assert_eq!(home.list_that_may_help(), Some("GB"));
    // Each country's postcode is looked for where that country writes it.
    for (text, town) in [
        ("Calle Ejemplo 5, 29601 Marbella, Málaga, Spain", "Marbella"),
        ("5 Example St, Buffalo 14201, New York, USA", "Buffalo"),
        ("5 Example St, Sydney NSW 2000, Australia", "Sydney"),
        ("York, 5 Example Road, Leeds, UK", "Leeds"),
    ] {
        assert_eq!(read(text).town.as_deref(), Some(town), "{text}");
    }
    assert_eq!(read("Lisbon").town.as_deref(), Some("Lisbon"));
}

/// "Wales" is the country and says which Bangor, wherever it stands.
#[test]
fn a_part_of_the_uk_is_the_country_and_the_region() {
    for text in [
        "1 Example Road, Bangor, Wales",
        "1 Example Road, Bangor ZL57 1DR, Wales",
        "1 Example Road, Bangor, ZL57 1DR, Wales",
        "1 Example Road, Bangor, Wales, ZL57 1DR, UK",
        "1 Example Road, Bangor, Wales, United Kingdom",
        "1 Example Road, Bangor, ZL57 1DR, Wales, UK",
    ] {
        let wanted = read(text);
        assert_eq!(wanted.country, "GB", "{text}");
        assert_eq!(names(&wanted), ["Bangor", "Wales"], "{text}");
    }
    assert_eq!(read("Bangor, northern ireland").country, "GB");
    let (_dir, conn) = store();
    let parts = DetailDraft {
        parts: Some(json!({"city": "Bangor", "country": "Wales"})),
        ..detail(KIND_ADDRESS, "Bangor, Wales")
    };
    add(&conn, "Ada", vec![parts]);
    let place = all(&conn).remove(0);
    assert_eq!(place.wanted.country, "GB");
    assert_eq!(names(&place.wanted), ["Bangor", "Wales"]);
}

#[test]
fn an_address_in_parts_gives_its_postcode_and_town() {
    let (_dir, conn) = store();
    let parts = |country: &str| DetailDraft {
        parts: Some(json!({
            "street": "1 Example Road", "city": "Leeds", "postal_code": "ZL6 1DR", "country": country,
        })),
        ..detail(
            KIND_ADDRESS,
            &format!("1 Example Road, Leeds, ZL6 1DR, {country}"),
        )
    };
    let id = add(
        &conn,
        "Ada",
        vec![parts("United Kingdom"), parts("Neverland")],
    );
    let places = all(&conn);
    let [home, nowhere] = [&places[0].wanted, &places[1].wanted];
    assert_eq!((home.country, names(home)), ("GB", vec!["Leeds"]));
    assert_eq!(home.list_that_may_help(), Some("GB"));
    assert!(home.pin.is_none());
    // A country PM can't read: a town of that name somewhere else must not answer for it.
    assert!(nowhere.country.is_empty() && names(nowhere).is_empty());

    let row: i64 = conn
        .query_row(
            "SELECT min(id) FROM person_details WHERE person_id = ?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    for (precision, there) in [
        ("building", true),
        ("city", true),
        ("region", false),
        ("country", false),
    ] {
        set_pin(&conn, row, &pin(53.8, -1.5, precision, "GB"));
        let place = all(&conn).remove(0);
        assert_eq!(place.wanted.pin.is_some(), there, "{precision}");
    }
}

/// "New York" is a state here, whatever town has its name.
#[test]
fn a_region_without_a_town_is_no_town() {
    let (_dir, conn) = store();
    let state = DetailDraft {
        parts: Some(json!({"region": "New York", "country": "USA"})),
        ..detail(KIND_ADDRESS, "New York, USA")
    };
    add(&conn, "Ada", vec![state]);
    let wanted = all(&conn).remove(0).wanted;
    assert!(wanted.town.is_none() && wanted.within == ["New York"]);
}

#[test]
fn people_are_counted_once_for_each_country_whose_list_would_help() {
    let (_dir, conn) = store();
    let uk = "1 Example Road, Leeds ZL6 1DR, UK";
    add(
        &conn,
        "Ada",
        vec![detail(KIND_ADDRESS, uk), detail(KIND_ADDRESS, uk)],
    );
    add(
        &conn,
        "Bea",
        vec![
            detail(KIND_ADDRESS, uk),
            DetailDraft {
                parts: Some(json!({
                    "city": "Berlin", "postal_code": "10115", "country": "Germany",
                })),
                ..detail(KIND_ADDRESS, "10115 Berlin, Germany")
            },
            // A house number is no postcode, so France's list isn't offered.
            detail(KIND_ADDRESS, "Unit 3, 123 Example Avenue, Paris, France"),
        ],
    );
    // No postcode, and no country: no list of postcodes would help.
    add(
        &conn,
        "Cy",
        vec![
            detail(KIND_ADDRESS, "Leeds, UK"),
            detail(KIND_ADDRESS, "Bangor, Wales"),
            detail(KIND_ADDRESS, "10115 Berlin"),
        ],
    );
    // The list says which Springfield is meant.
    let illinois = detail(KIND_ADDRESS, "Springfield, Illinois, USA");
    add(&conn, "Dee", vec![illinois]);
    let counts = serde_json::to_value(countries(&conn).unwrap()).unwrap();
    assert_eq!(
        counts,
        json!([
            {"code": "GB", "people": 2}, {"code": "DE", "people": 1}, {"code": "US", "people": 1},
        ])
    );
}
