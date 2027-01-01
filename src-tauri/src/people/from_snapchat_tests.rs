// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::from_snapchat::*;
use super::import::ImportOptions;
use super::tests::{count, store as db, text};
use super::*;
use crate::snapchat::Friend;

fn friend(username: &str, name: &str) -> Friend {
    Friend {
        username: username.into(),
        name: name.into(),
    }
}

fn person(conn: &Connection, name: &str, details: &[(&str, &str, &str)]) -> i64 {
    let draft = PersonDraft {
        display_name: name.into(),
        details: details
            .iter()
            .map(|(kind, label, value)| DetailDraft {
                kind: (*kind).into(),
                label: (*label).into(),
                value: (*value).into(),
                ..DetailDraft::default()
            })
            .collect(),
        ..PersonDraft::default()
    };
    create_person(conn, &draft).unwrap()
}

fn all(friends: &[Friend], known: &[Known]) -> Vec<Pick> {
    (0..friends.len())
        .map(|n| Pick {
            n,
            onto: match &known[n] {
                Known::SameName(who) => Some(who.id),
                _ => None,
            },
        })
        .collect()
}

#[test]
fn a_friend_is_known_by_the_username_and_only_suggested_by_the_name() {
    let (_dir, conn) = db();
    person(
        &conn,
        "Linked",
        &[(
            "web",
            "Snapchat",
            "https://www.snapchat.com/add/ada.example",
        )],
    );
    person(&conn, "Typed", &[("web", "Snapchat", "@Ben.Example")]);
    let zoe = person(&conn, "Zoë Example", &[]);
    person(&conn, "Two Alike", &[]);
    person(&conn, "two alike", &[]);
    let friends = [
        friend("ada.example", "Somebody"),
        friend("ben.example", "Ben"),
        friend("zoe99", "zoe example"),
        friend("alike1", "Two Alike"),
        friend("new.one", "New One"),
    ];
    let known = look(&conn, &friends).unwrap();
    assert!(known[0] == Known::Already);
    assert!(known[1] == Known::Already);
    assert!(matches!(&known[2], Known::SameName(who) if who.id == zoe));
    assert!(known[3] == Known::New);
    assert!(known[4] == Known::New);
    // Two friends of one name: PM can't say which of them the contact is.
    let twins = [
        friend("zoe99", "Zoë Example"),
        friend("zoe98", "Zoë Example"),
    ];
    assert!(look(&conn, &twins)
        .unwrap()
        .iter()
        .all(|k| *k == Known::New));
}

#[test]
fn a_ticked_friend_joins_the_contact_and_nothing_of_theirs_changes() {
    let (_dir, conn) = db();
    let zoe = person(
        &conn,
        "Zoë Example",
        &[("phone", "mobile", "+44 20 7946 0000")],
    );
    let friends = [friend("zoe99", "ZOE EXAMPLE"), friend("new.one", "New One")];
    let known = look(&conn, &friends).unwrap();
    let options = ImportOptions {
        label: Some("Snapchat".into()),
    };
    let done = add(&conn, &friends, &all(&friends, &known), &options).unwrap();
    assert_eq!((done.added, done.updated, done.kept.len()), (1, 1, 0));
    let now = get_person_core(&conn, zoe).unwrap();
    assert!(now.display_name == "Zoë Example");
    assert_eq!(now.details.len(), 2);
    assert!(now
        .details
        .iter()
        .any(|d| d.label == "Snapchat" && d.value == "https://www.snapchat.com/add/zoe99"));
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_labels"), 2);

    // The same export again: everybody is there, also under another name.
    let again = [friend("zoe99", "Zed"), friend("new.one", "New Two")];
    assert!(look(&conn, &again)
        .unwrap()
        .iter()
        .all(|k| *k == Known::Already));
    add(
        &conn,
        &again,
        &all(&again, &[Known::New, Known::New]),
        &ImportOptions::default(),
    )
    .unwrap();
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM people"), 2);
    assert_eq!(
        text(
            &conn,
            "SELECT display_name FROM people ORDER BY id DESC LIMIT 1"
        ),
        "New One"
    );
}

#[test]
fn an_old_username_is_kept_as_text() {
    assert_eq!(
        row_value("ada.example"),
        "https://www.snapchat.com/add/ada.example"
    );
    assert_eq!(row_value("ab"), "ab");
    assert_eq!(row_value("a/../b"), "a/../b");
}

#[test]
fn a_contact_that_went_to_trash_meanwhile_stops_the_whole_import() {
    let (_dir, conn) = db();
    let zoe = person(&conn, "Zoë Example", &[]);
    trash_people(&conn, &[zoe], &[]).unwrap();
    let friends = [friend("new.one", "New One"), friend("zoe99", "Zoë Example")];
    let picks = [
        Pick { n: 0, onto: None },
        Pick {
            n: 1,
            onto: Some(zoe),
        },
    ];
    assert!(add(&conn, &friends, &picks, &ImportOptions::default()).is_err());
    assert!(add(
        &conn,
        &friends,
        &[Pick { n: 9, onto: None }],
        &ImportOptions::default()
    )
    .is_err());
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM people"), 1);
}
