// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::from_chat::look;
use super::tests::store as db;
use super::*;

fn person(conn: &Connection, name: &str, details: &[(&str, &str)]) -> i64 {
    let draft = PersonDraft {
        display_name: name.into(),
        details: details
            .iter()
            .map(|(kind, value)| DetailDraft {
                kind: (*kind).into(),
                value: (*value).into(),
                ..DetailDraft::default()
            })
            .collect(),
        ..PersonDraft::default()
    };
    create_person(conn, &draft).unwrap()
}

#[test]
fn a_name_or_a_number_is_offered_only_when_one_contact_has_it() {
    let (_dir, conn) = db();
    let ada = person(&conn, "Ada Example", &[("phone", "+44 (0)7700 900123")]);
    let ben = person(&conn, "Ben Example", &[("nickname", "Benny")]);
    let zoe = person(&conn, "Zoë", &[("web", "https://wa.me/447700900456")]);
    person(&conn, "Sam", &[("phone", "07700 900789")]);
    person(&conn, "Sam", &[("phone", "+44 7700 900789")]);
    let me = person(&conn, "Mine", &[]);
    super::me::set_me(&conn, Some(me)).unwrap();
    let gone = person(&conn, "Gone", &[]);
    trash_people(&conn, &[gone], &[]).unwrap();

    let names = [
        "+44 7700 900123",
        "benny",
        "ZOE",
        "+44 7700 900456",
        "Sam",
        "+44 7700 900789",
        "Mine",
        "Gone",
        "12",
        "Nobody",
    ]
    .map(String::from);
    let found: Vec<_> = look(&conn, &names)
        .unwrap()
        .into_iter()
        .map(|m| m.map(|m| m.id))
        .collect();
    let mut expected = vec![Some(ada), Some(ben), Some(zoe), Some(zoe)];
    expected.resize(10, None);
    assert_eq!(found, expected);
}
