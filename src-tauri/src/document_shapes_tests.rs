// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    conn.execute(
        "INSERT INTO documents(id, vault_path, title, content_hash) VALUES (1, 'a.md', 'A', 'h1')",
        [],
    )
    .unwrap();
    (dir, conn)
}

fn chunk(conn: &Connection, ordinal: i64, heading: Option<&str>, chars: i64) {
    conn.execute(
        "INSERT INTO chunks(document_id, ordinal, heading, content, char_count, start_offset, end_offset) \
         VALUES (1, ?1, ?2, 'x', ?3, 100, 100 + 2 * ?3)",
        params![ordinal, heading, chars],
    )
    .unwrap();
}

fn kept(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM document_shapes", [], |r| r.get(0))
        .unwrap()
}

fn age(conn: &Connection, until: &str) {
    conn.execute("UPDATE document_shapes SET until = ?1", [until])
        .unwrap();
}

#[test]
fn a_shape_is_the_headings_in_order_and_what_is_under_each() {
    let (_d, conn) = store();
    assert_eq!(now(&conn, 1).unwrap(), None);
    chunk(&conn, 0, None, 50);
    chunk(&conn, 1, Some("Zeal"), 104);
    chunk(&conn, 2, Some("Method"), 6);
    chunk(&conn, 3, Some("Zeal"), 100);
    let shape = now(&conn, 1).unwrap().unwrap();
    assert_eq!(shape.chars, 260);
    assert_eq!(
        shape.under,
        [("Zeal".to_owned(), 200), ("Method".to_owned(), 0)]
    );
}

#[test]
fn a_connected_file_is_measured_by_its_passages() {
    let (_d, conn) = store();
    chunk(&conn, 0, Some("Method"), 6);
    conn.execute("UPDATE documents SET source_type = 'index_only'", [])
        .unwrap();
    assert_eq!(now(&conn, 1).unwrap().unwrap().chars, 12);
    conn.execute("UPDATE chunks SET start_offset = NULL", [])
        .unwrap();
    assert_eq!(now(&conn, 1).unwrap(), None);
}

/// After a restore PM has only the stored beginning until it reads the file again. Taken for the whole
/// file, the next read would look like a leap from 80 words to thousands.
#[test]
fn a_restored_beginning_is_not_taken_for_the_file() {
    let (_d, conn) = store();
    chunk(&conn, 0, None, 250);
    let restored = |summary: &str| {
        conn.execute(
            "UPDATE documents SET source_type = 'index_only', source_id = 'gdrive:f1', \
                    stored_summary = ?1, content_hash = ?2",
            params![summary, pointer_content_hash("gdrive:f1", summary)],
        )
        .unwrap();
    };
    restored("The start of it…");
    assert_eq!(now(&conn, 1).unwrap(), None);
    keep(&conn, 1, "h2").unwrap();
    assert_eq!(kept(&conn), 0);
    // One that is stored whole is its own text.
    restored("All of it.");
    assert!(now(&conn, 1).unwrap().is_some());
}

#[test]
fn a_change_keeps_what_was_there_and_the_same_text_keeps_nothing() {
    let (_d, conn) = store();
    chunk(&conn, 0, Some("Method"), 6);
    keep(&conn, 1, "h1").unwrap();
    assert_eq!(kept(&conn), 0);
    keep(&conn, 1, "h2").unwrap();
    assert_eq!(kept(&conn), 1);
    let was = at(&conn, 1, "2020-01-01T00:00:00.000Z").unwrap().unwrap();
    assert_eq!(was, now(&conn, 1).unwrap().unwrap());
    // Asked about a moment after it, PM has nothing: the document is what it is now.
    assert_eq!(at(&conn, 1, "2999-01-01T00:00:00.000Z").unwrap(), None);
}

/// Saving every few minutes for an afternoon doesn't fill the store, and what was there before the sitting
/// is what is remembered.
#[test]
fn a_sitting_keeps_one_and_old_ones_go() {
    let (_d, conn) = store();
    chunk(&conn, 0, None, 10);
    keep(&conn, 1, "h2").unwrap();
    chunk(&conn, 1, None, 1000);
    keep(&conn, 1, "h3").unwrap();
    assert_eq!(kept(&conn), 1);
    let first = at(&conn, 1, "2020-01-01T00:00:00.000Z").unwrap().unwrap();
    assert_eq!(first.chars, 10);

    // Long past, it goes with the next change. One a clock put in the future stops nothing.
    age(&conn, "2020-01-01T00:00:00.000Z");
    keep(&conn, 1, "h3").unwrap();
    assert_eq!(kept(&conn), 1);
    let newer = at(&conn, 1, "2020-01-02T00:00:00.000Z").unwrap().unwrap();
    assert_eq!(newer.chars, 1010);
    age(&conn, "2999-01-01T00:00:00.000Z");
    keep(&conn, 1, "h4").unwrap();
    assert_eq!(kept(&conn), 2);
}

#[test]
fn the_earliest_change_after_the_moment_is_the_one_that_counts() {
    let (_d, conn) = store();
    for (until, chars) in [("2026-12-01", 10), ("2026-12-10", 20), ("2026-12-20", 30)] {
        conn.execute(
            "INSERT INTO document_shapes(document_id, until, shape) VALUES (1, ?1, ?2)",
            params![until, format!("{{\"chars\":{chars},\"under\":[]}}")],
        )
        .unwrap();
    }
    let at = |when: &str| at(&conn, 1, when).unwrap().map(|s| s.chars);
    assert_eq!(at("2026-11-01"), Some(10));
    assert_eq!(at("2026-12-05"), Some(20));
    assert_eq!(at("2026-12-20"), None);
    conn.execute("UPDATE document_shapes SET shape = 'broken'", [])
        .unwrap();
    assert_eq!(at("2026-12-05"), None);
}

#[test]
fn a_shape_goes_with_its_document() {
    let (_d, conn) = store();
    chunk(&conn, 0, None, 10);
    keep(&conn, 1, "h2").unwrap();
    crate::ingest::delete_document(&conn, 1).unwrap();
    assert_eq!(kept(&conn), 0);
}
