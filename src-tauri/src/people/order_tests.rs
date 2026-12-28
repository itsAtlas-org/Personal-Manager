// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A person's own order of their record.

use rusqlite::{params, Connection};

use super::merge::{merge_people, undo_steps, MergeChoices};
use super::order::{create, update, PersonOrder};
use super::tests::{add_source, detail, draft, store};
use super::*;

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}

fn custom() -> PersonOrder {
    PersonOrder {
        sections: words(&["social", "contact"]),
        contact: words(&["phone", "email"]),
        work: words(&["school"]),
        ..Default::default()
    }
}

/// [`custom`] as it is kept: with the rest put after.
fn kept() -> PersonOrder {
    PersonOrder {
        sections: words(&[
            "social",
            "contact",
            "work",
            "dates",
            "met",
            "now",
            "relations",
            "custom",
            "notes",
        ]),
        name: words(&["nickname", "former_name"]),
        contact: words(&["phone", "email", "address", "web"]),
        work: words(&["school", "work"]),
    }
}

fn someone() -> PersonDraft {
    let mut d = draft("Ada", "Example");
    d.details = vec![
        detail("email", "ada@example.org"),
        detail("phone", "+44 20 7946 0000"),
    ];
    d
}

/// Save them as they are, with `order`.
fn save(conn: &Connection, id: i64, order: Option<&PersonOrder>) {
    let p = get_person(conn, id).unwrap();
    let mut d = someone();
    for (sent, stored) in d.details.iter_mut().zip(&p.details) {
        sent.id = Some(stored.id);
    }
    update(conn, id, &d, &p.updated_at, order).unwrap();
}

fn rows(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM settings WHERE key LIKE 'people_order:%'",
        [],
        |r| r.get(0),
    )
    .unwrap()
}

fn order_of(conn: &Connection, id: i64) -> Option<PersonOrder> {
    get_person(conn, id).unwrap().order
}

#[test]
fn an_order_comes_back_whole_and_the_usual_one_keeps_no_row() {
    let (_dir, conn) = store();
    let id = create(&conn, &someone(), Some(&custom())).unwrap();
    assert_eq!(order_of(&conn, id), Some(kept()));
    // A save that says nothing about it leaves it.
    save(&conn, id, None);
    assert_eq!(order_of(&conn, id), Some(kept()));
    // Unknown and repeated words are left out.
    let odd = PersonOrder {
        sections: words(&["notes", "nothing", "notes", "name"]),
        contact: words(&["web", "fax"]),
        name: words(&["former_name", "former_name"]),
        ..Default::default()
    };
    save(&conn, id, Some(&odd));
    let got = order_of(&conn, id).unwrap();
    assert_eq!(got.sections[..2], words(&["notes", "contact"])[..]);
    assert_eq!(got.sections.len(), 9);
    assert_eq!(got.contact, words(&["web", "email", "phone", "address"]));
    assert_eq!(got.name, words(&["former_name", "nickname"]));
    assert_eq!(got.work, words(&["work", "school"]));
    // Back to the usual order: the row goes.
    save(&conn, id, Some(&PersonOrder::default()));
    assert_eq!(order_of(&conn, id), None);
    assert_eq!(rows(&conn), 0);
    // A row that can't be read is the usual order.
    let uid = get_person(&conn, id).unwrap().ident;
    crate::db::set_setting(&conn, &format!("people_order:{uid}"), "{oops").unwrap();
    assert_eq!(order_of(&conn, id), None);
}

#[test]
fn a_refused_save_keeps_the_old_order() {
    let (_dir, conn) = store();
    let id = create(&conn, &someone(), None).unwrap();
    assert!(update(&conn, id, &someone(), "stale", Some(&custom())).is_err());
    assert_eq!(rows(&conn), 0);
}

#[test]
fn deleting_for_good_removes_it_with_that_of_anyone_merged_into_them() {
    let (_dir, conn) = store();
    let a = create(&conn, &someone(), Some(&custom())).unwrap();
    let b = create(&conn, &someone(), Some(&custom())).unwrap();
    let other = create(&conn, &someone(), Some(&custom())).unwrap();
    merge_people(&conn, a, b, &MergeChoices::default()).unwrap();
    trash_people(&conn, &[a], &[]).unwrap();
    assert_eq!(rows(&conn), 3, "Trash keeps it");
    delete_people_now(&conn, &[a]).unwrap();
    assert_eq!(rows(&conn), 1);
    assert_eq!(order_of(&conn, other), Some(kept()));
}

#[test]
fn a_merge_keeps_the_survivors_order_and_undo_gives_the_other_back() {
    let (_dir, conn) = store();
    let a = create(&conn, &someone(), None).unwrap();
    let b = create(&conn, &someone(), Some(&custom())).unwrap();
    let (_, step) = merge_people(&conn, a, b, &MergeChoices::default()).unwrap();
    assert_eq!(order_of(&conn, a), None);
    undo_steps(&conn, &[step]).unwrap();
    assert_eq!(order_of(&conn, a), None);
    assert_eq!(order_of(&conn, b), Some(kept()));
}

#[test]
fn a_reorder_marks_nothing_to_send() {
    let (_dir, conn) = store();
    let id = create(&conn, &someone(), None).unwrap();
    let links: Vec<i64> = [PROVIDER_GOOGLE, PROVIDER_ICLOUD]
        .iter()
        .map(|p| add_source(&conn, id, p, Some("x1"), STATE_LINKED, None))
        .collect();
    conn.execute("UPDATE person_sources SET dirty_at = NULL", [])
        .unwrap();
    save(&conn, id, Some(&custom()));
    assert_eq!(order_of(&conn, id), Some(kept()));
    for link in links {
        let dirty: Option<String> = conn
            .query_row(
                "SELECT dirty_at FROM person_sources WHERE id = ?1",
                params![link],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(dirty, None);
    }
}
