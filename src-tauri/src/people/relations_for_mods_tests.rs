// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a map of who knows whom is told. Every person is invented.

use super::super::tests::{detail, draft, store};
use super::super::*;
use super::Person;
use super::*;

fn add(conn: &Connection, name: &str, details: Vec<DetailDraft>) -> i64 {
    let person = PersonDraft {
        details,
        ..draft(name, "Example")
    };
    create_person(conn, &person).unwrap()
}

fn related(word: &str, name: &str, linked: Option<i64>) -> DetailDraft {
    DetailDraft {
        label: word.into(),
        linked,
        ..detail("relation", name)
    }
}

fn everybody(conn: &Connection) -> Vec<Person> {
    let page = relations(conn, None).unwrap();
    assert!(page.next.is_none());
    let mut people = page.people;
    people.sort_by(|a, b| a.name.cmp(&b.name));
    people
}

fn names_of(conn: &Connection) -> Vec<String> {
    everybody(conn).into_iter().map(|p| p.name).collect()
}

fn uid(conn: &Connection, id: i64) -> String {
    conn.query_row("SELECT uid FROM people WHERE id = ?1", [id], |r| r.get(0))
        .unwrap()
}

/// `(word, uid or name)` of each of somebody's relations.
fn told_of(person: &Person) -> Vec<(&str, &str)> {
    let told = person.relations.iter().map(|r| {
        let to = match &r.to {
            To::Person(uid) => uid,
            To::Name(name) => name,
        };
        (r.word.as_str(), to.as_str())
    });
    told.collect()
}

#[test]
fn a_person_is_these_fields_and_only_somebody_with_a_relation_is_there() {
    let (_dir, conn) = store();
    let bea = add(&conn, "Bea", vec![]);
    let ada = add(
        &conn,
        "Ada",
        vec![
            detail(KIND_TO_YOU, "friend"),
            detail(KIND_TO_YOU, "colleague"),
            related("Sister", "whatever", Some(bea)),
            related("", "Cy Typed", None),
            detail(KIND_WORK, "planted company"),
            detail(KIND_ADDRESS, "planted street"),
        ],
    );
    add(&conn, "Dee", vec![detail(KIND_WORK, "planted company")]);
    let people = everybody(&conn);
    // Bea is there because Ada is linked to her, and Dee is nobody's.
    assert_eq!(names_of(&conn), ["Ada Example", "Bea Example"]);
    assert_eq!(relations(&conn, None).unwrap().others, 1);
    assert_eq!(people[0].person, uid(&conn, ada));
    assert_eq!(people[0].to_you, ["friend", "colleague"]);
    assert_eq!(
        told_of(&people[0]),
        [("Sister", uid(&conn, bea).as_str()), ("", "Cy Typed")]
    );
    assert!(matches!(people[0].relations[0].to, To::Person(_)));
    assert!(matches!(people[0].relations[1].to, To::Name(_)));
    assert!(people[1].relations.is_empty() && people[1].to_you.is_empty());
    assert!(!people[0].is_me && !people[1].is_me);
}

#[test]
fn labels_come_by_their_whole_path() {
    let (_dir, conn) = store();
    let ada = add(&conn, "Ada", vec![detail(KIND_TO_YOU, "friend")]);
    for (id, name) in [(1, "Work"), (2, "Friends/Hiking")] {
        conn.execute(
            "INSERT INTO contact_labels(id, uid, name, name_key) VALUES (?1, ?2, ?2, lower(?2))",
            params![id, name],
        )
        .unwrap();
        conn.execute("INSERT INTO person_labels VALUES (?1, ?2)", [ada, id])
            .unwrap();
    }
    assert_eq!(everybody(&conn)[0].labels, ["Friends/Hiking", "Work"]);
}

/// The user is on the map as soon as PM knows who they are, and is nothing to themselves.
#[test]
fn the_users_own_record_is_marked() {
    let (_dir, conn) = store();
    let me = add(
        &conn,
        "Me",
        vec![
            detail(KIND_TO_YOU, "friend"),
            related("Mum", "Eve Typed", None),
        ],
    );
    let alone = add(&conn, "Alone", vec![]);
    me::set_me(&conn, Some(alone)).unwrap();
    let people = everybody(&conn);
    assert!(people[0].name.starts_with("Alone") && people[0].is_me && !people[1].is_me);
    me::set_me(&conn, Some(me)).unwrap();
    let people = everybody(&conn);
    assert_eq!(people.len(), 1);
    assert!(people[0].is_me && people[0].to_you.is_empty());
    assert_eq!(told_of(&people[0]), [("Mum", "Eve Typed")]);
}

/// In Trash somebody is on no page; whoever names them still does, as their record shows it, and whoever
/// was there only because of them isn't.
#[test]
fn somebody_in_trash_is_only_a_name() {
    let (_dir, conn) = store();
    let bea = add(&conn, "Bea", vec![]);
    let ada = add(&conn, "Ada", vec![related("Sister", "Bea", Some(bea))]);
    trash_people(&conn, &[bea], &[]).unwrap();
    let people = everybody(&conn);
    assert_eq!(people.len(), 1);
    assert!(matches!(&people[0].relations[0].to, To::Name(name) if name == "Bea Example"));
    restore_people(&conn, &[bea]).unwrap();
    trash_people(&conn, &[ada], &[]).unwrap();
    assert!(everybody(&conn).is_empty());
    assert_eq!(relations(&conn, None).unwrap().others, 1);
}

/// Somebody PM knows by an email address or a number alone has no name to tell, neither on their own row
/// nor where a relation names them.
#[test]
fn a_name_that_is_only_a_way_to_reach_them_isnt_told() {
    let (_dir, conn) = store();
    let nameless = PersonDraft {
        details: vec![detail(KIND_EMAIL, "planted@example.org")],
        ..PersonDraft::default()
    };
    let nameless = create_person(&conn, &nameless).unwrap();
    add(
        &conn,
        "Ada",
        vec![related("Friend", "Somebody", Some(nameless))],
    );
    assert_eq!(names_of(&conn), ["Ada Example", NO_NAME]);
    trash_people(&conn, &[nameless], &[]).unwrap();
    assert_eq!(told_of(&everybody(&conn)[0]), [("Friend", NO_NAME)]);
}

#[test]
fn pages_follow_each_other_and_end() {
    let (_dir, conn) = store();
    let mut all: Vec<String> = (0..7)
        .map(|n| {
            let id = add(
                &conn,
                &format!("P{n}"),
                vec![detail(KIND_TO_YOU, "friend"), detail(KIND_TO_YOU, "boss")],
            );
            uid(&conn, id)
        })
        .collect();
    all.sort();
    // By how many people, and by how many rows they have between them (three each).
    for (most, rows, pages) in [(3, 100, 3), (100, 4, 4), (7, 100, 1)] {
        let (mut seen, mut after, mut count) = (Vec::new(), None, 0);
        loop {
            let page = page_of(&conn, after.as_ref(), most, rows).unwrap();
            count += 1;
            seen.extend(page.people.into_iter().map(|p| p.person));
            let Some(next) = page.next else { break };
            after = Some(Cursor::read(next.text()).unwrap());
        }
        assert_eq!((&seen, count), (&all, pages), "{most} {rows}");
    }
    for bad in ["", "Ada", &"A".repeat(32), &"a".repeat(33)] {
        assert!(Cursor::read(bad).is_none(), "{bad}");
    }
}

#[test]
fn a_long_text_is_cut() {
    let (_dir, conn) = store();
    add(
        &conn,
        "Ada",
        vec![related(&"w".repeat(90), &"n".repeat(300), None)],
    );
    let people = everybody(&conn);
    let (word, name) = told_of(&people[0])[0];
    assert_eq!((word.len(), name.len()), (WORD_MAX, NAME_MAX));
}
