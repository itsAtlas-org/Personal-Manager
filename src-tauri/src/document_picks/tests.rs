// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which documents go with a trip, over a real store. Every document here is invented.

use rusqlite::params;

use super::*;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), DB_KEY).unwrap();
    (dir, conn)
}

/// A document in the vault with this title and text, changed on that day of March 2026.
fn add(conn: &Connection, id: i64, title: &str, text: &str, day: u32) {
    conn.execute(
        "INSERT INTO documents(id, vault_path, title, content_hash, created_at) \
         VALUES (?1, 'd' || ?1 || '.md', ?2, 'h' || ?1, ?3)",
        params![id, title, format!("2026-03-{day:02}T08:00:00Z")],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO chunks(id, document_id, ordinal, content, char_count) \
         VALUES (?1, ?1, 0, ?2, length(?2))",
        params![id, text],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
        params![id, text],
    )
    .unwrap();
}

fn wanted(sure: &[&str], words: &[&str]) -> Wanted {
    let own = |of: &[&str]| of.iter().map(|w| (*w).to_owned()).collect();
    Wanted {
        sure: own(sure),
        words: own(words),
    }
}

/// The titles as they are listed, each with the word it was found by.
fn listed(conn: &Connection, wanted: &Wanted) -> Vec<(String, Option<String>)> {
    to_pick(conn, wanted)
        .unwrap()
        .into_iter()
        .map(|d| (d.title, d.has))
        .collect()
}

fn on(title: &str, has: &str) -> (String, Option<String>) {
    (title.into(), Some(has.into()))
}
fn off(title: &str) -> (String, Option<String>) {
    (title.into(), None)
}

#[test]
fn a_booking_reference_comes_before_a_town_and_a_town_in_the_title_before_one_in_the_text() {
    let (_dir, conn) = store();
    add(
        &conn,
        1,
        "Scan 0231",
        "Passenger record QX7RTZ, seat 14A",
        1,
    );
    add(&conn, 2, "Málaga ideas", "Beaches", 2);
    add(&conn, 3, "Scan 0240", "Your booking: Hotel Sol, Malaga", 3);
    add(&conn, 4, "History of Spain", "Malaga is an old town", 4);
    add(&conn, 5, "Shopping", "Milk", 5);
    assert_eq!(
        listed(&conn, &wanted(&["QX7RTZ"], &["Malaga"])),
        [
            on("Scan 0231", "QX7RTZ"),
            on("Málaga ideas", "Malaga"),
            on("Scan 0240", "Malaga"),
            off("Shopping"),
            off("History of Spain"),
        ]
    );
    // With nothing to go by it is all of them, the newest first.
    let all = listed(&conn, &Wanted::default());
    assert_eq!((all.len(), &all[0]), (5, &off("Shopping")));
}

#[test]
fn a_flight_number_is_found_however_it_is_written() {
    let (_dir, conn) = store();
    add(&conn, 1, "One", "Flight XY 304 to Athens", 1);
    add(&conn, 2, "Two", "Flight XY304 to Athens", 2);
    add(&conn, 3, "Pass xy-304", "", 3);
    add(&conn, 4, "Four", "Flight XY 305, seat 304", 4);
    for word in ["XY304", "XY 304"] {
        let found: Vec<String> = listed(&conn, &wanted(&[word], &[]))
            .into_iter()
            .filter_map(|(title, has)| has.map(|_| title))
            .collect();
        assert_eq!(found, ["Pass xy-304", "Two", "One"], "{word}");
    }
}

#[test]
fn a_reference_that_could_stand_anywhere_is_not_looked_for() {
    let (_dir, conn) = store();
    add(&conn, 1, "Plan 2026", "In 2026, room 12, no. 7", 1);
    assert_eq!(
        listed(&conn, &wanted(&["2026", "12", "", "7"], &["", "\"*"])),
        [off("Plan 2026")]
    );
}

#[test]
fn chats_and_archived_documents_are_not_on_the_list() {
    let (_dir, conn) = store();
    for id in 1..=3 {
        add(&conn, id, "Ticket", "QX7RTZ", 1);
    }
    conn.execute("UPDATE documents SET source_type = 'chat' WHERE id = 1", [])
        .unwrap();
    conn.execute(
        "UPDATE documents SET importance = 'archive' WHERE id = 2",
        [],
    )
    .unwrap();
    assert_eq!(
        listed(&conn, &wanted(&["QX7RTZ"], &[])),
        [on("Ticket", "QX7RTZ")]
    );
}

#[test]
fn a_key_finds_its_document_after_a_rebuild_and_after_it_was_brought_into_the_vault() {
    let (_dir, conn) = store();
    add(&conn, 1, "Ticket", "", 1);
    conn.execute(
        "UPDATE documents SET vault_path = 'idx://gdrive:me@example.com:f1', \
                source_id = 'gdrive:me@example.com:f1'",
        [],
    )
    .unwrap();
    let key = to_pick(&conn, &Wanted::default()).unwrap().remove(0).key;
    assert_eq!(key.len(), 32);
    assert_eq!(find(&conn, &key).unwrap(), Some(1));
    // A Rebuild that starts over: the same document in another row.
    conn.execute_batch("DELETE FROM chunks; UPDATE documents SET id = 40;")
        .unwrap();
    assert_eq!(find(&conn, &key).unwrap(), Some(40));
    conn.execute("UPDATE documents SET vault_path = 'ticket.md'", [])
        .unwrap();
    assert_eq!(find(&conn, &key).unwrap(), Some(40));
    conn.execute("DELETE FROM documents", []).unwrap();
    assert_eq!(find(&conn, &key).unwrap(), None);
}
