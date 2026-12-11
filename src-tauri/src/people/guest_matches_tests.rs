// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tests for the guest field's People lookup. Every person is invented: example.com addresses and
//! made-up names.

use rusqlite::Connection;

use super::guest_matches::{guest_matches, GuestMatch};
use super::tests::{detail, draft, store};
use super::*;

fn make(conn: &Connection, given: &str, family: &str, details: &[(&str, &str)]) -> i64 {
    let mut d = draft(given, family);
    d.details = details.iter().map(|(k, v)| detail(k, v)).collect();
    create_person(conn, &d).unwrap()
}

fn emails(rows: &[GuestMatch]) -> Vec<&str> {
    rows.iter().map(|r| r.email.as_str()).collect()
}

fn book() -> (tempfile::TempDir, Connection) {
    let (d, conn) = store();
    make(&conn, "Ann", "Able", &[("email", "ann@example.com")]);
    make(
        &conn,
        "Élodie",
        "Martin",
        &[
            ("email", "elodie@example.com"),
            ("nickname", "Lodie"),
            ("former_name", "Elodie Durand"),
        ],
    );
    make(
        &conn,
        "Ramit",
        "Rao",
        &[
            ("email", "ramit@work.example.com"),
            ("work", "Northwind Traders"),
        ],
    );
    (d, conn)
}

#[test]
fn a_person_is_found_by_every_name_they_go_by() {
    let (_d, conn) = book();
    for query in [
        "ann", "ABLE", "ann able", "Able Ann", "elodie", "Élodie", "ÉLODIE", "martin", "lodie",
        "durand",
    ] {
        let rows = guest_matches(&conn, query, 6).unwrap();
        assert_eq!(rows.len(), 1, "{query}");
    }
    assert_eq!(
        emails(&guest_matches(&conn, "ann", 6).unwrap()),
        ["ann@example.com"]
    );
    assert_eq!(
        guest_matches(&conn, "elodie", 6).unwrap()[0].name,
        "Élodie Martin"
    );
}

#[test]
fn an_email_fragment_and_a_company_find_people_too() {
    let (_d, conn) = book();
    assert_eq!(
        emails(&guest_matches(&conn, "work.example", 6).unwrap()),
        ["ramit@work.example.com"]
    );
    assert_eq!(
        emails(&guest_matches(&conn, "northwind", 6).unwrap()),
        ["ramit@work.example.com"]
    );
    assert_eq!(guest_matches(&conn, "example.com", 6).unwrap().len(), 3);
}

#[test]
fn a_short_or_blank_query_finds_nobody() {
    let (_d, conn) = book();
    for query in ["", " ", "a", "  e ", "é"] {
        assert!(
            guest_matches(&conn, query, 6).unwrap().is_empty(),
            "{query:?}"
        );
    }
    assert_eq!(guest_matches(&conn, "ab", 6).unwrap().len(), 1);
    assert!(guest_matches(&conn, "zzzz", 6).unwrap().is_empty());
}

#[test]
fn one_row_per_address_with_the_primary_first_and_the_label() {
    let (_d, conn) = store();
    let mut d = draft("Bea", "Baker");
    let mut work = detail("email", "bea@work.example.com");
    work.label = "work".into();
    d.details = vec![
        detail("email", "bea@example.com"),
        work,
        detail("email", "BEA@example.com"),
        detail("email", "bea.baker@home.example.com"),
    ];
    create_person(&conn, &d).unwrap();
    let rows = guest_matches(&conn, "bea", 6).unwrap();
    assert_eq!(
        emails(&rows),
        [
            "bea@example.com",
            "bea@work.example.com",
            "bea.baker@home.example.com"
        ]
    );
    assert_eq!(
        rows.iter().map(|r| r.primary).collect::<Vec<_>>(),
        [true, false, false]
    );
    assert_eq!(rows[1].label.as_deref(), Some("work"));
    assert_eq!(rows[0].label, None);
}

#[test]
fn an_address_fragment_that_hits_one_address_ranks_it_first() {
    let (_d, conn) = store();
    make(
        &conn,
        "Cy",
        "Cole",
        &[
            ("email", "cy@example.com"),
            ("email", "cole@work.example.com"),
        ],
    );
    let rows = guest_matches(&conn, "work.example", 6).unwrap();
    assert_eq!(emails(&rows), ["cole@work.example.com", "cy@example.com"]);
    assert!(!rows[0].primary && rows[1].primary);
    // A name typed hits both addresses of the person: the primary stays first.
    assert_eq!(
        emails(&guest_matches(&conn, "cole", 6).unwrap()),
        ["cole@work.example.com", "cy@example.com"]
    );
    assert_eq!(
        emails(&guest_matches(&conn, "cy cole", 6).unwrap()),
        ["cy@example.com", "cole@work.example.com"]
    );
}

#[test]
fn people_in_trash_and_people_without_an_email_are_left_out() {
    let (_d, conn) = store();
    let tess = make(&conn, "Tess", "Trashed", &[("email", "tess@example.com")]);
    make(&conn, "Tia", "Telephone", &[("phone", "+44 20 7946 0000")]);
    make(&conn, "Tom", "Tidy", &[("email", "tom@example.com")]);
    trash_people(&conn, &[tess], &[]).unwrap();
    assert!(guest_matches(&conn, "tess", 6).unwrap().is_empty());
    assert!(guest_matches(&conn, "telephone", 6).unwrap().is_empty());
    assert_eq!(guest_matches(&conn, "tom", 6).unwrap().len(), 1);
}

#[test]
fn a_detail_that_is_not_an_address_is_skipped() {
    let (_d, conn) = store();
    make(
        &conn,
        "Uma",
        "Under",
        &[("email", "not an address"), ("email", "uma@example.com")],
    );
    let rows = guest_matches(&conn, "uma", 6).unwrap();
    assert_eq!(emails(&rows), ["uma@example.com"]);
    assert!(rows[0].primary);
}

#[test]
fn the_limit_counts_people_not_addresses_and_is_clamped() {
    let (_d, conn) = store();
    for n in 0..30 {
        make(
            &conn,
            "Pat",
            &format!("Person{n:02}"),
            &[
                ("email", &format!("pat{n:02}@example.com")),
                ("email", &format!("pat{n:02}@work.example.com")),
            ],
        );
    }
    let two = guest_matches(&conn, "pat", 2).unwrap();
    assert_eq!(two.len(), 4);
    assert_eq!(
        two.iter()
            .map(|r| r.id)
            .collect::<std::collections::BTreeSet<_>>()
            .len(),
        2
    );
    // Zero is one person; a huge limit is the cap (twenty people, but forty address rows).
    assert_eq!(guest_matches(&conn, "pat", 0).unwrap().len(), 2);
    assert_eq!(guest_matches(&conn, "pat", 1000).unwrap().len(), 40);
}

#[test]
fn rows_come_in_the_address_books_name_order() {
    let (_d, conn) = store();
    make(&conn, "Zed", "Zimmer", &[("email", "zed@example.com")]);
    make(&conn, "Abe", "Zimmer", &[("email", "abe@example.com")]);
    let rows = guest_matches(&conn, "zimmer", 6).unwrap();
    assert_eq!(emails(&rows), ["abe@example.com", "zed@example.com"]);
}

#[test]
fn the_wire_shape_has_the_names_the_calendar_reads() {
    let (_d, conn) = book();
    let wire = serde_json::to_value(guest_matches(&conn, "ann", 6).unwrap()).unwrap();
    for key in ["id", "name", "email", "label", "primary"] {
        assert!(wire[0].get(key).is_some(), "missing {key}");
    }
}
