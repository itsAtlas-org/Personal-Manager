// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Saving people the person writes to. Everyone here is invented.

use super::*;
use crate::people::{create_person, get_person, me, trash_people, DetailDraft, PersonDraft};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn store() -> (Connection, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    (conn, dir)
}

fn person(conn: &Connection, name: &str, email: Option<&str>) -> i64 {
    let details = email.map(|value| DetailDraft {
        kind: "email".into(),
        value: value.into(),
        ..Default::default()
    });
    let draft = PersonDraft {
        display_name: name.into(),
        details: details.into_iter().collect(),
        ..Default::default()
    };
    create_person(conn, &draft).unwrap()
}

fn pick(name: &str, address: &str, onto: Option<i64>) -> Pick {
    Pick {
        name: name.into(),
        address: address.into(),
        onto,
    }
}

fn emails(conn: &Connection, id: i64) -> Vec<String> {
    let all = get_person(conn, id).unwrap().details;
    let emails = all.into_iter().filter(|d| d.kind == "email");
    emails.map(|d| d.value).collect()
}

fn how_many(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM people", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn whoever_is_in_people_isnt_shown_and_a_name_is_only_asked_about() {
    let (conn, _dir) = store();
    person(&conn, "Ada Lovelace", Some("Ada@Example.com"));
    let gone = person(&conn, "Tom Pier", Some("tom@pier4.example"));
    trash_people(&conn, &[gone], &[]).unwrap();
    let mia = person(&conn, "Mia", Some("mia@example.org"));
    me::set_me(&conn, Some(mia)).unwrap();
    let zoe = person(&conn, "Zoë Hall", None);
    person(&conn, "Sam Reed", None);
    person(&conn, "Sam Reed", None);
    let known = look(
        &conn,
        &[
            ("Somebody", "ada@example.com"),
            ("Tom Pier", "tom@pier4.example"),
            ("Mia", "mia@example.org"),
            ("zoe hall", "zoe@example.com"),
            ("Sam Reed", "sam@example.com"),
            ("Cara", "cara@example.com"),
            ("", "nobody@example.com"),
        ],
    )
    .unwrap();
    let same = Known::SameName(SameName {
        id: zoe,
        name: "Zoë Hall".into(),
    });
    let wanted = [
        None,
        None,
        None,
        Some(same),
        Some(Known::Unsure),
        Some(Known::New),
        Some(Known::New),
    ];
    assert!(known == wanted);
}

#[test]
fn a_ticked_one_becomes_a_contact_or_gives_one_their_address() {
    let (conn, _dir) = store();
    let zoe = person(&conn, "Zoe Hall", Some("zoe@home.example"));
    let picks = [
        pick("Cara Finch", "cara@example.com", None),
        pick("", "hall@example.com", None),
        pick("Z. Hall", "zoe@example.com", Some(zoe)),
    ];
    let done = add(&conn, &picks).unwrap();
    assert_eq!((done.added, done.updated, done.touched.len()), (2, 1, 3));
    assert_eq!(emails(&conn, zoe), ["zoe@home.example", "zoe@example.com"]);
    assert_eq!(get_person(&conn, zoe).unwrap().display_name, "Zoe Hall");
    let cara = get_person(&conn, done.touched[0]).unwrap();
    assert_eq!(cara.display_name, "Cara Finch");
    assert!(cara.sources.is_empty(), "typed in, as it were: no file's");
    // Someone without a name goes by their address.
    let hall = get_person(&conn, done.touched[1]).unwrap();
    assert_eq!(hall.display_name, "hall@example.com");
    // The same press twice makes nobody twice.
    let again = add(&conn, &picks).unwrap();
    assert_eq!((again.added, again.updated, again.unchanged), (0, 0, 3));
    assert_eq!(how_many(&conn), 3);
}

#[test]
fn a_contact_that_is_gone_stops_all_of_it() {
    let (conn, _dir) = store();
    let zoe = person(&conn, "Zoe Hall", None);
    trash_people(&conn, &[zoe], &[]).unwrap();
    for onto in [zoe, 99] {
        let picks = [
            pick("Cara", "cara@example.com", None),
            pick("Zoe Hall", "zoe@example.com", Some(onto)),
        ];
        assert!(add(&conn, &picks).is_err());
    }
    assert_eq!(how_many(&conn), 1);
}
