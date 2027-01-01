// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The people on a task, by name, and the tasks on a person. Everyone here is invented.

use rusqlite::Connection;

use super::super::merge::{self, MergeChoices};
use super::super::tests::{person, store};
use super::super::{delete_people_now, restore_people, trash_people};
use super::*;
use crate::task_people;

const TODAY: &str = "2099-11-10";

fn task(conn: &Connection, title: &str, project: Option<&str>) -> i64 {
    conn.execute(
        "INSERT INTO tasks(title, project_name, ordinal) \
         VALUES (?1, ?2, (SELECT COALESCE(MAX(ordinal) + 1, 0) FROM tasks))",
        params![title, project],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn put_on(conn: &Connection, task: i64, people: &[i64]) {
    task_people::change(conn, task, people, &[]).unwrap();
}

fn names(conn: &Connection, task: i64) -> Vec<String> {
    by_task(conn, Some(task))
        .unwrap()
        .remove(&task)
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.name)
        .collect()
}

fn open(conn: &Connection, person: i64) -> Vec<String> {
    open_tasks(conn, person, TODAY)
        .unwrap()
        .into_iter()
        .map(|t| t.title)
        .collect()
}

#[test]
fn a_task_says_who_it_is_for_and_each_of_them_has_it() {
    let (_d, conn) = store();
    let (sam, noor) = (
        person(&conn, "Sam", "Okafor"),
        person(&conn, "Noor", "Haddad"),
    );
    let (hall, chairs, alone) = (
        task(&conn, "Book the hall", None),
        task(&conn, "Order chairs", None),
        task(&conn, "Water the plants", None),
    );
    put_on(&conn, hall, &[sam, noor]);
    put_on(&conn, chairs, &[noor]);

    assert_eq!(names(&conn, hall), ["Sam Okafor", "Noor Haddad"]);
    let all = by_task(&conn, None).unwrap();
    assert_eq!(all.keys().copied().collect::<Vec<_>>(), [hall, chairs]);
    assert!(!all.contains_key(&alone));
    assert_eq!(open(&conn, sam), ["Book the hall"]);
    assert_eq!(open(&conn, noor), ["Book the hall", "Order chairs"]);

    // Their name is the one they have now.
    conn.execute(
        "UPDATE people SET display_name = 'Sam Adeyemi' WHERE id = ?1",
        [sam],
    )
    .unwrap();
    assert_eq!(names(&conn, hall), ["Sam Adeyemi", "Noor Haddad"]);
    assert!(!format!("{:?}", by_task(&conn, None).unwrap()).contains("Adeyemi"));
}

#[test]
fn a_persons_open_tasks_leave_out_what_is_done_and_keep_what_is_parked() {
    let (_d, conn) = store();
    let sam = person(&conn, "Sam", "Okafor");
    conn.execute("INSERT INTO projects(name) VALUES ('Alpha')", [])
        .unwrap();
    let (done, parked, old) = (
        task(&conn, "Done", None),
        task(&conn, "Parked", None),
        task(&conn, "Of a project that was renamed", Some("Alpha")),
    );
    put_on(&conn, done, &[sam]);
    put_on(&conn, parked, &[sam]);
    put_on(&conn, old, &[sam]);
    conn.execute(
        "UPDATE tasks SET status = 'done', completed_at = datetime('now') WHERE id = ?1",
        [done],
    )
    .unwrap();
    conn.execute("UPDATE tasks SET parked = 1 WHERE id = ?1", [parked])
        .unwrap();
    crate::projects::rename_project_satellites(&conn, "Alpha", "Beta").unwrap();
    assert_eq!(
        open(&conn, sam),
        ["Parked", "Of a project that was renamed"]
    );
}

#[test]
fn nobody_in_trash_is_shown_and_they_are_there_again_when_they_come_back() {
    let (_d, conn) = store();
    let (sam, noor) = (
        person(&conn, "Sam", "Okafor"),
        person(&conn, "Noor", "Haddad"),
    );
    let hall = task(&conn, "Book the hall", None);
    put_on(&conn, hall, &[sam, noor]);

    trash_people(&conn, &[sam], &[]).unwrap();
    assert_eq!(names(&conn, hall), ["Noor Haddad"]);
    // A save that can't see them doesn't lose them.
    task_people::change(&conn, hall, &[], &[noor]).unwrap();
    assert!(names(&conn, hall).is_empty());
    restore_people(&conn, &[sam]).unwrap();
    assert_eq!(names(&conn, hall), ["Sam Okafor"]);

    trash_people(&conn, &[sam], &[]).unwrap();
    delete_people_now(&conn, &[sam]).unwrap();
    assert!(task_people::on(&conn, hall).unwrap().is_empty());
}

#[test]
fn a_merge_keeps_both_ones_tasks_and_its_undo_gives_them_back() {
    let (_d, conn) = store();
    let (sam, twin) = (
        person(&conn, "Sam", "Okafor"),
        person(&conn, "Sam", "Okafor"),
    );
    let (only_twin, both, gone) = (
        task(&conn, "Only the other's", None),
        task(&conn, "Both", None),
        task(&conn, "Deleted in between", None),
    );
    put_on(&conn, only_twin, &[twin]);
    put_on(&conn, both, &[sam, twin]);
    put_on(&conn, gone, &[twin]);
    let who = |task: i64| -> Vec<i64> {
        task_people::on(&conn, task)
            .unwrap()
            .iter()
            .map(|p| p.person)
            .collect()
    };

    let (_, step) = merge::merge_people(&conn, sam, twin, &MergeChoices::default()).unwrap();
    assert_eq!(who(only_twin), [sam]);
    assert_eq!(who(both), [sam]);
    assert_eq!(open(&conn, sam).len(), 3);

    conn.execute("DELETE FROM tasks WHERE id = ?1", [gone])
        .unwrap();
    merge::undo_steps(&conn, &[step]).unwrap();
    assert_eq!(who(only_twin), [twin]);
    assert_eq!(who(both), [sam, twin]);
    assert!(who(gone).is_empty());
}
