// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who a task is for, by id. Everyone here is invented.

use super::*;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// A store with the tasks 1 and 2 and the people 1, 2 and 3.
fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    conn.execute_batch(
        "INSERT INTO tasks(id, title, ordinal) VALUES (1, 'Book the hall', 0), (2, 'Order chairs', 1);
         INSERT INTO people(id, uid, display_name) VALUES
           (1, '00000000000000000000000000000001', 'Ada Example'),
           (2, '00000000000000000000000000000002', 'Ben Example'),
           (3, '00000000000000000000000000000003', 'Cleo Example');",
    )
    .unwrap();
    (dir, conn)
}

fn who(conn: &Connection, task: i64) -> Vec<i64> {
    on(conn, task).unwrap().iter().map(|p| p.person).collect()
}

#[test]
fn a_task_has_as_many_people_as_were_put_on_it() {
    let (_d, conn) = store();
    change(&conn, 1, &[1, 2, 2], &[]).unwrap();
    change(&conn, 2, &[2], &[]).unwrap();
    assert_eq!((who(&conn, 1), who(&conn, 2)), (vec![1, 2], vec![2]));

    // One comes, one goes, and who isn't named stays.
    change(&conn, 1, &[3], &[1]).unwrap();
    assert_eq!(who(&conn, 1), [2, 3]);
    // Somebody already there is no error, and neither is somebody who isn't.
    change(&conn, 1, &[3], &[1]).unwrap();
    assert_eq!(who(&conn, 1), [2, 3]);
}

#[test]
fn whoever_or_whatever_is_gone_is_left_out() {
    let (_d, conn) = store();
    change(&conn, 1, &[1, 99], &[]).unwrap();
    change(&conn, 99, &[1], &[]).unwrap();
    assert_eq!(who(&conn, 1), [1]);
    assert!(who(&conn, 99).is_empty());
}

#[test]
fn a_link_goes_with_its_task_and_with_its_person() {
    let (_d, conn) = store();
    change(&conn, 1, &[1, 2], &[]).unwrap();
    change(&conn, 2, &[1], &[]).unwrap();
    conn.execute("DELETE FROM people WHERE id = 1", []).unwrap();
    assert_eq!((who(&conn, 1), who(&conn, 2)), (vec![2], vec![]));
    conn.execute("DELETE FROM tasks WHERE id = 1", []).unwrap();
    assert!(who(&conn, 1).is_empty());
}

#[test]
fn a_task_brought_back_has_its_people_again_as_they_were() {
    let (_d, conn) = store();
    change(&conn, 1, &[1, 2, 3], &[]).unwrap();
    conn.execute(
        "UPDATE task_people SET created_at = '2026-01-0' || (4 - person_id)",
        [],
    )
    .unwrap();
    let was = on(&conn, 1).unwrap();
    assert_eq!(who(&conn, 1), [3, 2, 1], "the order they were added in");

    let tx = conn.unchecked_transaction().unwrap();
    tx.execute("DELETE FROM task_people", []).unwrap();
    tx.execute("DELETE FROM people WHERE id = 2", []).unwrap();
    put_back_in(&tx, 1, &was).unwrap();
    tx.commit().unwrap();
    let kept: Vec<OnTask> = was.into_iter().filter(|p| p.person != 2).collect();
    assert_eq!(on(&conn, 1).unwrap(), kept);
}
