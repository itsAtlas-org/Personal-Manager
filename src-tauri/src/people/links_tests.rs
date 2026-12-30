// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Relations linked to people (#1406). Everyone here is invented.

use rusqlite::{params, Connection};

use super::super::merge::{self, MergeChoices, Side};
use super::super::tests::{add_source, count, detail, draft, person, store};
use super::super::*;
use super::*;

fn relation(label: &str, name: &str, linked: Option<i64>) -> DetailDraft {
    DetailDraft {
        label: label.into(),
        linked,
        ..detail("relation", name)
    }
}

fn with(given: &str, family: &str, details: Vec<DetailDraft>) -> PersonDraft {
    PersonDraft {
        details,
        ..draft(given, family)
    }
}

/// The save an editor makes: the record as it reads now, with its details changed by `edit`.
fn save(conn: &Connection, id: i64, edit: impl FnOnce(&mut PersonDraft)) {
    let p = get_person(conn, id).unwrap();
    let mut d = PersonDraft {
        given_name: p.given_name.clone(),
        family_name: p.family_name.clone(),
        display_name: p.display_name.clone(),
        details: p
            .details
            .iter()
            .map(|d| DetailDraft {
                id: Some(d.id),
                kind: d.kind.clone(),
                label: d.label.clone(),
                value: d.value.clone(),
                linked: d.linked.map(|l| l.id),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    };
    edit(&mut d);
    update_person(conn, id, &d, &p.updated_at).unwrap();
}

/// `(label, name, linked to)` of each of a person's relations.
fn relations(conn: &Connection, id: i64) -> Vec<(String, String, Option<i64>)> {
    get_person(conn, id)
        .unwrap()
        .details
        .into_iter()
        .filter(|d| d.kind == "relation")
        .map(|d| (d.label, d.value, d.linked.map(|l| l.id)))
        .collect()
}

fn one(label: &str, name: &str, linked: Option<i64>) -> Vec<(String, String, Option<i64>)> {
    vec![(label.into(), name.into(), linked)]
}

/// `"Sister of Ben Reed"` for each record that names them.
fn said_of(conn: &Connection, id: i64) -> Vec<String> {
    let of = get_person(conn, id).unwrap().related_to;
    of.iter()
        .map(|r| format!("{} of {}", r.label, r.name))
        .collect()
}

/// Ann, and Ben whose sister she is.
fn siblings(conn: &Connection) -> (i64, i64) {
    let ann = person(conn, "Ann", "Reed");
    let ben = create_person(
        conn,
        &with("Ben", "Reed", vec![relation("Sister", "Ann", Some(ann))]),
    )
    .unwrap();
    (ann, ben)
}

#[test]
fn a_linked_relation_has_their_name_and_shows_on_their_record_with_nothing_written_there() {
    let (_d, conn) = store();
    let ann = person(&conn, "Ann", "Reed");
    let before = get_person(&conn, ann).unwrap();
    let ben = create_person(
        &conn,
        &with("Ben", "Reed", vec![relation("Sister", "Ann", Some(ann))]),
    )
    .unwrap();
    assert_eq!(relations(&conn, ben), one("Sister", "Ann Reed", Some(ann)));
    assert_eq!(said_of(&conn, ann), ["Sister of Ben Reed"]);
    let after = get_person(&conn, ann).unwrap();
    assert_eq!(after.updated_at, before.updated_at);
    assert!(after.details.is_empty());
}

#[test]
fn a_typed_name_is_linked_to_nobody_even_when_it_is_somebodys() {
    let (_d, conn) = store();
    let ann = person(&conn, "Ann", "Reed");
    let ben = create_person(
        &conn,
        &with("Ben", "Reed", vec![relation("Sister", "Ann Reed", None)]),
    )
    .unwrap();
    assert_eq!(relations(&conn, ben), one("Sister", "Ann Reed", None));
    assert!(said_of(&conn, ann).is_empty());
}

#[test]
fn a_link_to_nobody_to_themselves_or_on_another_kind_is_dropped_and_the_words_stay() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    save(&conn, ben, |d| {
        d.details[0].linked = Some(9_999);
        d.details.push(relation("Self", "Me", Some(ben)));
        d.details.push(DetailDraft {
            linked: Some(ann),
            ..detail("nickname", "Benny")
        });
    });
    let p = get_person(&conn, ben).unwrap();
    assert!(p.details.iter().all(|d| d.linked.is_none()));
    let mut values: Vec<&str> = p.details.iter().map(|d| d.value.as_str()).collect();
    values.sort_unstable();
    assert_eq!(values, ["Ann Reed", "Benny", "Me"]);
}

#[test]
fn a_rename_follows_by_itself_and_an_open_editor_still_saves() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    add_source(&conn, ben, "google", Some("people/1"), "linked", None);
    conn.execute("UPDATE person_sources SET dirty_at = NULL", [])
        .unwrap();
    let open = get_person(&conn, ben).unwrap().updated_at;
    save(&conn, ann, |d| {
        d.family_name = "Stone".into();
        d.display_name = String::new();
    });
    assert_eq!(relations(&conn, ben), one("Sister", "Ann Stone", Some(ann)));
    assert_eq!(get_person(&conn, ben).unwrap().updated_at, open);
    let keyed = "SELECT COUNT(*) FROM person_details WHERE value_key = 'ann stone'";
    assert_eq!(count(&conn, keyed), 1);
    let owed = "SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL";
    assert_eq!(count(&conn, owed), 1, "Ben's contact holds her name");
}

#[test]
fn a_name_changed_in_an_address_book_is_not_that_person_any_more() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    // What the sync writes when the contact's own item changed, and the rekey it ends with.
    conn.execute(
        "UPDATE person_details SET value = 'Cat Reed' WHERE person_id = ?1",
        params![ben],
    )
    .unwrap();
    rekey_person(&conn, ben).unwrap();
    assert_eq!(relations(&conn, ben), one("Sister", "Cat Reed", None));
    assert!(said_of(&conn, ann).is_empty());
    assert_eq!(get_person(&conn, ann).unwrap().display_name, "Ann Reed");
}

#[test]
fn trash_keeps_the_link_and_deleting_for_good_leaves_the_name() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    trash_people(&conn, &[ann], &[]).unwrap();
    let linked = get_person(&conn, ben).unwrap().details[0].linked;
    assert_eq!(
        linked,
        Some(Linked {
            id: ann,
            in_trash: true
        })
    );
    restore_people(&conn, &[ann]).unwrap();
    let linked = get_person(&conn, ben).unwrap().details[0].linked.unwrap();
    assert!(!linked.in_trash);

    trash_people(&conn, &[ben], &[]).unwrap();
    assert!(said_of(&conn, ann).is_empty(), "Ben is in Trash");
    restore_people(&conn, &[ben]).unwrap();
    assert_eq!(said_of(&conn, ann), ["Sister of Ben Reed"]);

    trash_people(&conn, &[ann], &[]).unwrap();
    delete_people_now(&conn, &[ann]).unwrap();
    assert_eq!(relations(&conn, ben), one("Sister", "Ann Reed", None));
}

fn keep_the_first() -> MergeChoices {
    MergeChoices {
        name: Some(Side::Survivor),
        ..Default::default()
    }
}

#[test]
fn a_merge_moves_the_link_with_the_name_and_undo_puts_both_back() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    let anna = person(&conn, "Anna", "Reed-Stone");
    let (_, step) = merge::merge_people(&conn, anna, ann, &keep_the_first()).unwrap();
    let now = one("Sister", "Anna Reed-Stone", Some(anna));
    assert_eq!(relations(&conn, ben), now);
    assert_eq!(said_of(&conn, anna), ["Sister of Ben Reed"]);

    merge::undo_steps(&conn, &[step]).unwrap();
    assert_eq!(relations(&conn, ben), one("Sister", "Ann Reed", Some(ann)));
    assert!(said_of(&conn, anna).is_empty());
}

#[test]
fn an_undo_leaves_a_relation_that_was_changed_since() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    let anna = person(&conn, "Anna", "Reed-Stone");
    let (_, step) = merge::merge_people(&conn, anna, ann, &keep_the_first()).unwrap();
    save(&conn, ben, |d| {
        d.details[0].linked = None;
        d.details[0].value = "Somebody else".into();
    });
    merge::undo_steps(&conn, &[step]).unwrap();
    assert_eq!(relations(&conn, ben), one("Sister", "Somebody else", None));
}

#[test]
fn two_people_who_were_related_and_become_one_are_not_related_to_themselves() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    let (_, step) = merge::merge_people(&conn, ben, ann, &keep_the_first()).unwrap();
    assert_eq!(relations(&conn, ben), one("Sister", "Ann Reed", None));
    assert!(said_of(&conn, ben).is_empty());
    merge::undo_steps(&conn, &[step]).unwrap();
    assert_eq!(relations(&conn, ben), one("Sister", "Ann Reed", Some(ann)));
}

#[test]
fn an_undo_after_the_linked_person_is_gone_brings_back_the_name() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    let copy = person(&conn, "Benjamin", "Reed");
    let (_, step) = merge::merge_people(&conn, ben, copy, &keep_the_first()).unwrap();
    trash_people(&conn, &[ann], &[]).unwrap();
    delete_people_now(&conn, &[ann]).unwrap();
    merge::undo_steps(&conn, &[step]).unwrap();
    assert_eq!(relations(&conn, ben), one("Sister", "Ann Reed", None));
}

#[test]
fn a_merge_keeps_one_of_two_same_relations_and_both_when_they_are_two_people() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    let typed = create_person(
        &conn,
        &with("Ben", "Reed", vec![relation("", "ann reed", None)]),
    )
    .unwrap();
    // The one that stays had only the name: it takes the link.
    merge::merge_people(&conn, typed, ben, &MergeChoices::default()).unwrap();
    assert_eq!(
        relations(&conn, typed),
        one("Sister", "Ann Reed", Some(ann))
    );

    let other = person(&conn, "Ann", "Reed");
    let copy = create_person(
        &conn,
        &with("Ben", "Reed", vec![relation("Sister", "", Some(other))]),
    );
    // A row with no words is dropped, as ever; the editor always sends the name.
    assert!(relations(&conn, copy.unwrap()).is_empty());
    let copy = create_person(
        &conn,
        &with("Ben", "Reed", vec![relation("Sister", "Ann", Some(other))]),
    )
    .unwrap();
    merge::merge_people(&conn, typed, copy, &MergeChoices::default()).unwrap();
    let links: Vec<Option<i64>> = relations(&conn, typed).into_iter().map(|r| r.2).collect();
    assert_eq!(links, [Some(ann), Some(other)]);
}

#[test]
fn whoever_names_them_is_listed_by_name_and_you_are_marked() {
    let (_d, conn) = store();
    let (ann, ben) = siblings(&conn);
    let amy = create_person(
        &conn,
        &with(
            "Amy",
            "Cole",
            vec![
                relation("Friend", "Ann", Some(ann)),
                relation("Friend", "Ann", Some(ann)),
            ],
        ),
    )
    .unwrap();
    me::set_me(&conn, Some(ben)).unwrap();
    let of = get_person(&conn, ann).unwrap().related_to;
    let got: Vec<(i64, bool)> = of.iter().map(|r| (r.id, r.is_me)).collect();
    assert_eq!(
        got,
        [(amy, false), (ben, true)],
        "one line for the same words"
    );
}
