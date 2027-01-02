// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Relation to you" (#1308).

use super::card::CardDetail;
use super::export::{build, ExportScope};
use super::me::set_me;
use super::merge::{merge_people, MergeChoices};
use super::tests::{detail, draft, store};
use super::to_you::{in_use, set};
use super::*;

fn add(conn: &rusqlite::Connection, name: &str, relations: &[&str]) -> i64 {
    let details = relations.iter().map(|w| detail("to_you", w)).collect();
    create_person(
        conn,
        &PersonDraft {
            details,
            ..draft(name, "Example")
        },
    )
    .expect("add")
}

fn of(conn: &rusqlite::Connection, id: i64) -> Vec<String> {
    let rows = list_people(conn, ListFilter::All, None, ListSort::First).unwrap();
    rows.into_iter().find(|r| r.id == id).unwrap().relations
}

fn matching(conn: &rusqlite::Connection, words: &[&str]) -> Vec<i64> {
    let words = words.iter().map(|w| w.to_string()).collect();
    list_people(conn, ListFilter::Relations(words), None, ListSort::First)
        .unwrap()
        .iter()
        .map(|r| r.id)
        .collect()
}

fn found(conn: &rusqlite::Connection, query: &str) -> Vec<i64> {
    let rows = search_people(conn, query, 20).unwrap();
    rows.iter().map(|r| r.id).collect()
}

#[test]
fn saved_listed_searched_and_filtered() {
    let (_dir, conn) = store();
    let ada = add(&conn, "Ada", &["mum"]);
    let mut own = detail("to_you", "Godmother");
    own.label = "stray".into();
    let bea = create_person(
        &conn,
        &PersonDraft {
            details: vec![detail("to_you", "close friend"), own],
            ..draft("Bea", "Example")
        },
    )
    .unwrap();
    let person = get_person(&conn, bea).unwrap();
    assert!(person.details.iter().all(|d| d.label.is_empty()));
    assert_eq!(of(&conn, bea), ["close friend", "Godmother"]);
    assert_eq!(found(&conn, "mum"), [ada]);
    assert_eq!(found(&conn, "godmother"), [bea]);
    assert_eq!(matching(&conn, &["mum", "dad"]), [ada]);
    // The same word however it was typed.
    assert_eq!(matching(&conn, &["godMOTHER"]), [bea]);
    assert_eq!(matching(&conn, &["friend"]), Vec::<i64>::new());
    assert_eq!(
        in_use(&conn).unwrap(),
        vec![vec!["mum"], vec!["close friend", "Godmother"]]
    );
    trash_people(&conn, &[ada], &[]).unwrap();
    assert_eq!(in_use(&conn).unwrap().len(), 1);
    assert!(matching(&conn, &["mum"]).is_empty());
}

#[test]
fn yours_is_hidden_and_kept() {
    let (_dir, conn) = store();
    let ada = add(&conn, "Ada", &["partner"]);
    set_me(&conn, Some(ada)).unwrap();
    assert!(of(&conn, ada).is_empty());
    assert!(in_use(&conn).unwrap().is_empty());
    assert!(matching(&conn, &["partner"]).is_empty());
    assert_eq!(set(&conn, &[ada], "friend", true).unwrap(), 0);
    assert_eq!(get_person(&conn, ada).unwrap().details.len(), 1);
    set_me(&conn, None).unwrap();
    assert_eq!(of(&conn, ada), ["partner"]);
}

#[test]
fn several_people_at_once() {
    let (_dir, conn) = store();
    let ada = add(&conn, "Ada", &["friend"]);
    let bea = add(&conn, "Bea", &[]);
    let before = get_person(&conn, bea).unwrap().updated_at;
    assert_eq!(set(&conn, &[ada, bea, 9999], "Friend", true).unwrap(), 1);
    assert_eq!(of(&conn, bea), ["Friend"]);
    assert!(get_person(&conn, bea).unwrap().updated_at > before);
    assert_eq!(set(&conn, &[ada, bea], "colleague", true).unwrap(), 2);
    assert_eq!(of(&conn, ada), ["friend", "colleague"]);
    assert_eq!(found(&conn, "colleague"), [ada, bea]);
    assert_eq!(set(&conn, &[ada, bea], "friend", false).unwrap(), 2);
    assert_eq!(of(&conn, bea), ["colleague"]);
    assert!(set(&conn, &[ada], "  ", true).is_err());
}

#[test]
fn a_merge_keeps_both_and_each_once() {
    let (_dir, conn) = store();
    let ada = add(&conn, "Ada", &["friend"]);
    let other = add(&conn, "Ada", &["friend", "colleague"]);
    merge_people(&conn, ada, other, &MergeChoices::default()).unwrap();
    assert_eq!(of(&conn, ada), ["friend", "colleague"]);
}

#[test]
fn it_goes_to_no_account_and_no_file() {
    let (_dir, conn) = store();
    let ada = add(&conn, "Ada", &["flatmate"]);
    let file = build(&conn, &ExportScope::Ids(vec![ada]), false, true).unwrap();
    let text = String::from_utf8(file.vcf).unwrap();
    assert!(text.contains("Ada") && !text.to_lowercase().contains("flatmate"));
    let row = CardDetail {
        kind: "to_you".into(),
        label: String::new(),
        value: "flatmate".into(),
        parts: None,
        from_date: None,
        to_date: None,
        is_current: false,
    };
    assert!(crate::people_google::map::new_item(&row).is_none());
    assert!(!crate::people_icloud::patch::holds(&row));
}
