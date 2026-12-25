// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "This is me" (#1307).

use rusqlite::{params, Connection};

use super::me::{dismiss_prompt, me, prompt, set_me};
use super::merge::{merge_people, undo_steps, MergeChoices};
use super::tests::store;
use super::*;

fn add(conn: &Connection, name: &str, email: &str) -> i64 {
    create_person(
        conn,
        &PersonDraft {
            display_name: name.into(),
            details: vec![DetailDraft {
                kind: KIND_EMAIL.into(),
                value: email.into(),
                ..Default::default()
            }],
            ..Default::default()
        },
    )
    .expect("add")
}

fn account(conn: &Connection, email: &str) {
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
         VALUES ('contacts:' || ?1, 'google', 'contacts', ?1, ?1)",
        params![email],
    )
    .expect("account");
}

#[test]
fn one_person_at_a_time_and_only_a_live_one() {
    let (_dir, conn) = store();
    let a = add(&conn, "Ada", "ada@example.org");
    let b = add(&conn, "Ramit", "ramit@example.org");
    assert_eq!(me(&conn).unwrap(), None);
    set_me(&conn, Some(a)).unwrap();
    set_me(&conn, Some(b)).unwrap();
    assert_eq!(me(&conn).unwrap(), Some(b));
    let rows = list_people(&conn, ListFilter::All, None, ListSort::First).unwrap();
    assert_eq!(
        rows.iter().map(|r| (r.id, r.is_me)).collect::<Vec<_>>(),
        vec![(a, false), (b, true)]
    );
    assert!(get_person(&conn, b).unwrap().is_me);
    assert!(!get_person(&conn, a).unwrap().is_me);
    set_me(&conn, None).unwrap();
    assert_eq!(me(&conn).unwrap(), None);
    assert!(set_me(&conn, Some(9999)).is_err());
    // An id that no longer exists, and a value that was never one, read as nobody.
    for stored in ["9999", "Ada"] {
        crate::db::set_setting(&conn, "people_me", stored).unwrap();
        assert_eq!(me(&conn).unwrap(), None);
    }
}

#[test]
fn trash_suspends_it_and_deleting_for_good_clears_it() {
    let (_dir, conn) = store();
    let a = add(&conn, "Ada", "ada@example.org");
    set_me(&conn, Some(a)).unwrap();
    trash_people(&conn, &[a], &[]).unwrap();
    assert_eq!(me(&conn).unwrap(), None);
    assert!(set_me(&conn, Some(a)).is_err());
    restore_people(&conn, &[a]).unwrap();
    assert_eq!(me(&conn).unwrap(), Some(a));
    trash_people(&conn, &[a], &[]).unwrap();
    delete_people_now(&conn, &[a]).unwrap();
    assert_eq!(crate::db::get_setting(&conn, "people_me").unwrap(), None);
}

#[test]
fn a_merge_moves_it_to_the_survivor_and_undo_gives_it_back() {
    let (_dir, conn) = store();
    let a = add(&conn, "Ada", "ada@example.org");
    let b = add(&conn, "Ada", "ada@example.org");
    set_me(&conn, Some(b)).unwrap();
    let (_, step) = merge_people(&conn, a, b, &MergeChoices::default()).unwrap();
    assert_eq!(me(&conn).unwrap(), Some(a));
    undo_steps(&conn, &[step]).unwrap();
    assert_eq!(me(&conn).unwrap(), Some(b));
}

#[test]
fn the_line_suggests_the_one_contact_holding_a_linked_address_and_stays_dismissed() {
    let (_dir, conn) = store();
    let a = add(&conn, "Ada", "Ada@Example.org");
    assert!(prompt(&conn).unwrap().suggested.is_none());
    account(&conn, "ada@example.org");
    let asked = prompt(&conn).unwrap();
    assert!(asked.offer);
    assert_eq!(asked.suggested.map(|s| s.id), Some(a));
    // Two contacts holding it: PM doesn't guess.
    add(&conn, "Ada at work", "ada@example.org");
    assert!(prompt(&conn).unwrap().suggested.is_none());
    set_me(&conn, Some(a)).unwrap();
    assert!(!prompt(&conn).unwrap().offer);
    set_me(&conn, None).unwrap();
    dismiss_prompt(&conn).unwrap();
    assert!(!prompt(&conn).unwrap().offer);
}
