// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::from_network::*;
use super::import::ImportOptions;
use super::tests::{count, store as db};
use super::*;
use crate::network_export::{Export, Network, Profile};

fn linked(given: &str, family: &str, username: &str) -> Profile {
    Profile {
        username: username.into(),
        link: social::link("linkedin", username).unwrap(),
        given: given.into(),
        family: family.into(),
        ..Profile::default()
    }
}

fn account(username: &str) -> Profile {
    Profile {
        username: username.into(),
        link: social::link("instagram", username).unwrap(),
        ..Profile::default()
    }
}

fn export(network: Network, profiles: Vec<Profile>) -> Export {
    Export {
        network,
        profiles,
        unread: 0,
        own: false,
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

fn pick(n: usize, onto: Option<i64>) -> Pick {
    Pick { n, onto }
}

#[test]
fn a_connection_is_known_by_the_link_then_suggested_by_the_name() {
    let (_dir, conn) = db();
    let link = "https://uk.linkedin.com/in/Ada-Example-12/en?trk=x";
    person(&conn, "Linked", &[("web", "LinkedIn", link)]);
    person(
        &conn,
        "Unlabelled",
        &[("web", "Work page", "linkedin.com/in/ben-example")],
    );
    person(&conn, "Typed", &[("web", "linkedin", "cleo-example")]);
    let zoe = person(&conn, "Zoe Example", &[]);
    person(&conn, "Two Alike", &[]);
    person(&conn, "Two Alike", &[]);
    person(&conn, "One Only", &[]);
    let ming = person(&conn, "王小明", &[]);
    let export = export(
        Network::Linkedin,
        vec![
            linked("Somebody", "Else", "ada-example-12"),
            linked("Ben", "Example", "ben-example"),
            linked("Cleo", "Example", "cleo-example"),
            linked("Zoë", "Example, PhD", "zoe-9"),
            linked("Two", "Alike", "alike-1"),
            linked("One", "Only", "only-1"),
            linked("One", "Only", "only-2"),
            linked("小明", "王", "ming-1"),
            linked("New", "One", "new-1"),
        ],
    );
    let known = look_at(&conn, &export).unwrap();
    assert!(known[..3].iter().all(|k| *k == Known::Already));
    assert!(matches!(&known[3], Known::SameName(who) if who.id == zoe));
    // Two contacts of one name, and two connections of one: nobody guesses.
    assert!(known[4..7].iter().all(|k| *k == Known::Unsure));
    assert!(matches!(&known[7], Known::SameName(who) if who.id == ming));
    assert!(known[8] == Known::New);
}

#[test]
fn a_connection_fills_what_a_contact_lacks_and_changes_nothing() {
    let (_dir, conn) = db();
    let works = person(&conn, "Ada Example", &[("work", "", "Another Company")]);
    let blank = person(&conn, "Ben Example", &[]);
    let with_job = |given: &str, username: &str| Profile {
        email: format!("{username}@example.com"),
        company: "Example Widgets".into(),
        title: "Engineer".into(),
        ..linked(given, "Example", username)
    };
    let export = export(
        Network::Linkedin,
        vec![
            with_job("Ada", "ada"),
            with_job("Ben", "ben"),
            with_job("Cleo", "cleo"),
        ],
    );
    let picks = [pick(0, Some(works)), pick(1, Some(blank)), pick(2, None)];
    let done = add_from(&conn, &export, &picks, &ImportOptions::default()).unwrap();
    assert_eq!((done.added, done.updated, done.kept.len()), (1, 2, 0));

    let jobs = |id: i64| -> Vec<String> {
        let now = get_person_core(&conn, id).unwrap();
        assert!(now.details.iter().any(|d| d.label == "LinkedIn"));
        assert!(now.details.iter().any(|d| d.kind == "email"));
        let jobs = now.details.into_iter().filter(|d| d.kind == "work");
        jobs.map(|d| d.value).collect()
    };
    assert!(jobs(works) == ["Another Company"]);
    assert!(jobs(blank) == ["Example Widgets"]);
    let cleo = get_person_core(&conn, done.created[0]).unwrap();
    assert!(cleo.display_name == "Cleo Example");
    assert!(cleo.given_name == "Cleo" && cleo.family_name == "Example");
    assert!(jobs(cleo.id) == ["Example Widgets"]);

    // The same file again adds nobody, also when everybody is ticked as new.
    let again = look_at(&conn, &export).unwrap();
    assert!(again.iter().all(|k| *k == Known::Already));
    let all: Vec<Pick> = (0..3).map(|n| pick(n, None)).collect();
    add_from(&conn, &export, &all, &ImportOptions::default()).unwrap();
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM people"), 3);
}

#[test]
fn an_account_goes_only_with_somebody_the_person_chose() {
    let (_dir, conn) = db();
    person(&conn, "Has It", &[("web", "Instagram", "@Ada.Example")]);
    person(&conn, "ben_example", &[]);
    let cleo = person(&conn, "Cleo Example", &[]);
    let export = export(
        Network::Instagram,
        vec![
            account("ada.example"),
            account("ben_example"),
            account("cleo1"),
            account("cleo2"),
        ],
    );
    let known = look_at(&conn, &export).unwrap();
    assert!(known[0] == Known::Already);
    assert!(
        known[1..].iter().all(|k| *k == Known::New),
        "a username is no name"
    );

    assert!(add_from(&conn, &export, &[pick(1, None)], &ImportOptions::default()).is_err());
    // Somebody can have two accounts.
    let picks = [pick(2, Some(cleo)), pick(3, Some(cleo))];
    let done = add_from(&conn, &export, &picks, &ImportOptions::default()).unwrap();
    assert_eq!((done.added, done.updated), (0, 2));
    let now = get_person_core(&conn, cleo).unwrap();
    assert!(now.display_name == "Cleo Example" && now.details.len() == 2);
    assert!(now
        .details
        .iter()
        .any(|d| d.value == "https://www.instagram.com/cleo1/"));
}
