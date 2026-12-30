// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;
use crate::{db, locations};

const FOLDER_ID: &str = "folder-of-ideas";
const TWO: &str =
    "ENTRY 2026-12-01: One\nLink: https://example.org/1\n\nENTRY 2026-12-02: Two\nSays: b\n";

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    (dir, conn)
}

fn at(hour: u32) -> DateTime<Utc> {
    format!("2026-12-30T{hour:02}:00:00Z").parse().unwrap()
}

/// A connected Google document in [`FOLDER_ID`], as a sync leaves it.
fn connected(conn: &Connection, id: i64, title: &str) {
    let source = format!("gdrive:me@example.org:file{id}");
    conn.execute(
        "INSERT INTO documents(id, vault_path, title, content_hash, project, source_type, source_id, \
                               external_ref, source_modified_at) \
         VALUES (?1, 'idx://' || ?2, ?3, 'v1-' || ?1, 'Unsorted', 'index_only', ?2, \
                 'https://docs.example.org/' || ?1, 'm1')",
        params![id, source, title],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO document_locations(document_id, source_id, source_state, source_modified_at, \
                                        source_parent_folder_id, source_parent_folder_name) \
         VALUES (?1, ?2, 'ok', 'm1', ?3, 'Ideas')",
        params![id, source, FOLDER_ID],
    )
    .unwrap();
    locations::backfill_keys(conn).unwrap();
}

fn changed(conn: &Connection, id: i64, to: &str) {
    conn.execute(
        "UPDATE documents SET source_modified_at = ?2 WHERE id = ?1",
        params![id, to],
    )
    .unwrap();
}

/// What a source says: `text`, by its name for it.
fn said(text: &str, version: Option<&str>) -> Reading {
    Reading::Text {
        text: text.into(),
        version: version.map(Into::into),
    }
}

/// One turn of the schedule, in which every document says what `text` gives for it. The documents read.
fn turn(conn: &mut Connection, now: DateTime<Utc>, text: impl Fn(i64) -> String) -> Vec<i64> {
    follow(conn, now, false).unwrap();
    let wanted = due(conn, now, None, 10).unwrap();
    for one in &wanted {
        trying(conn, one, now).unwrap();
        keep_reading(conn, one, Ok(said(&text(one.document), None)), now).unwrap();
    }
    wanted.iter().map(|w| w.document).collect()
}

fn only(conn: &Connection) -> Watch {
    let mut all = list(conn, at(23)).unwrap();
    assert_eq!(all.len(), 1);
    all.remove(0)
}

/// The titles of what was found new, the last one first.
fn found(conn: &Connection) -> Vec<String> {
    shown(conn, only(conn).id, 100)
        .unwrap()
        .into_iter()
        .filter(|s| s.found_at.is_some())
        .map(|s| s.entry.title)
        .collect()
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

#[test]
fn what_was_there_is_known_and_what_comes_after_is_new() {
    let (_d, mut conn) = store();
    connected(&conn, 1, "List");
    watch_document(&conn, 1, Sorting::Off, at(1)).unwrap();
    watch_document(&conn, 1, Sorting::Off, at(1)).unwrap();
    assert_eq!(turn(&mut conn, at(1), |_| TWO.into()), [1]);
    let now = only(&conn);
    assert_eq!((now.entries, now.fresh, now.unread), (2, 0, 0));
    assert_eq!((now.document, now.name.as_str()), (Some(1), "List"));

    let more = format!("ENTRY 2026-12-30: Three\n\n{TWO}");
    assert!(
        turn(&mut conn, at(1), |_| more.clone()).is_empty(),
        "too soon"
    );
    assert_eq!(turn(&mut conn, at(2), |_| more.clone()), [1]);
    assert_eq!(found(&conn), ["Three"]);
    // Read again it is still the same one, with the time it was found.
    turn(&mut conn, at(3), |_| more.replace("Three", "Three!"));
    let first = &shown(&conn, only(&conn).id, 1).unwrap()[0];
    assert_eq!(first.entry.title, "Three!");
    assert_eq!(first.found_at.as_deref(), Some("2026-12-30T02:00:00.000Z"));
    // One that is taken out of the document goes.
    turn(&mut conn, at(4), |_| TWO.into());
    assert_eq!(only(&conn).entries, 2);
}

#[test]
fn a_failed_read_leaves_what_was_read() {
    let (_d, mut conn) = store();
    connected(&conn, 1, "List");
    watch_document(&conn, 1, Sorting::Off, at(1)).unwrap();
    turn(&mut conn, at(1), |_| TWO.into());
    let one = due(&conn, at(2), None, 1).unwrap().remove(0);
    keep_reading(&mut conn, &one, Err("no network".into()), at(2)).unwrap();
    let now = only(&conn);
    assert_eq!((now.entries, now.error.as_deref()), (2, Some("no network")));
    turn(&mut conn, at(3), |_| TWO.into());
    assert_eq!(only(&conn).error, None);
}

#[test]
fn a_document_that_did_not_change_is_not_fetched_again() {
    let (_d, mut conn) = store();
    connected(&conn, 1, "List");
    watch_document(&conn, 1, Sorting::Off, at(1)).unwrap();
    follow(&mut conn, at(1), false).unwrap();
    let ask = |conn: &Connection, hour| due(conn, at(hour), None, 1).unwrap().remove(0);
    let first = ask(&conn, 1);
    assert_eq!(first.seen, None, "nothing was read yet");
    keep_reading(&mut conn, &first, Ok(said(TWO, Some("v1"))), at(1)).unwrap();

    // The sync's own word for it plays no part.
    changed(&conn, 1, "m2");
    let again = ask(&conn, 2);
    assert_eq!(again.seen.as_deref(), Some("v1"));
    keep_reading(&mut conn, &again, Err("no network".into()), at(2)).unwrap();
    let want = ask(&conn, 3);
    assert!(!keep_reading(&mut conn, &want, Ok(Reading::Same), at(3)).unwrap());
    let now = only(&conn);
    assert_eq!((now.entries, now.error), (2, None));

    // A press reads it in any case, and keeps the source's new word.
    let pressed = due(&conn, at(3), Some(now.id), 1).unwrap().remove(0);
    assert_eq!(pressed.seen, None);
    let more = format!("ENTRY 2026-12-30: Three\n\n{TWO}");
    assert!(keep_reading(&mut conn, &pressed, Ok(said(&more, Some("v2"))), at(3)).unwrap());
    assert_eq!(ask(&conn, 4).seen.as_deref(), Some("v2"));
    // A source with no word for it is read each time.
    keep_reading(&mut conn, &pressed, Ok(said(&more, None)), at(3)).unwrap();
    assert_eq!((ask(&conn, 4).seen, only(&conn).unread), (None, 0));
    // One that comes back to PM is read from the beginning.
    conn.execute("UPDATE documents SET source_id = 'gdrive:me:other'", [])
        .unwrap();
    conn.execute("DELETE FROM document_locations", []).unwrap();
    follow(&mut conn, at(5), false).unwrap();
    let kept: Option<String> = conn
        .query_row("SELECT pointer FROM watched_documents", [], |r| r.get(0))
        .unwrap();
    assert_eq!(kept, None);
}

#[test]
fn another_layout_makes_nothing_new() {
    let (_d, mut conn) = store();
    connected(&conn, 1, "List");
    watch_document(&conn, 1, Sorting::Off, at(1)).unwrap();
    turn(&mut conn, at(1), |_| {
        "An old line\nAnother old line\n".into()
    });
    turn(&mut conn, at(2), |_| TWO.into());
    assert_eq!(only(&conn).entries, 2);
    assert!(found(&conn).is_empty());
}

#[test]
fn stopping_deletes_all_of_it() {
    let (_d, mut conn) = store();
    connected(&conn, 1, "List");
    watch_document(&conn, 1, Sorting::Off, at(1)).unwrap();
    turn(&mut conn, at(1), |_| TWO.into());
    let under_way = due(&conn, at(2), None, 1).unwrap().remove(0);
    let id = only(&conn).id;
    stop(&mut conn, id).unwrap();
    // A read that was under way finds nothing to write to.
    keep_reading(&mut conn, &under_way, Ok(said(TWO, None)), at(2)).unwrap();
    for table in ["watches", "watched_documents", "watched_entries"] {
        assert_eq!(count(&conn, table), 0, "{table}");
    }
    assert_eq!(count(&conn, "documents"), 1);
}

#[test]
fn a_new_document_in_a_watched_folder_is_new() {
    let (_d, mut conn) = store();
    connected(&conn, 1, "List");
    connected(&conn, 2, "Notes");
    watch_folder(&conn, FOLDER_ID, Sorting::Off, at(1)).unwrap();
    let text = |id| match id {
        3 => "A thought about boats.\nAnd one about sails.\n".to_owned(),
        _ => TWO.to_owned(),
    };
    // While a sync fills the folder nothing is noted.
    follow(&mut conn, at(1), true).unwrap();
    assert_eq!(only(&conn).documents, 0);
    assert_eq!(turn(&mut conn, at(1), text).len(), 2);
    assert_eq!((only(&conn).name.as_str(), only(&conn).fresh), ("Ideas", 0));

    connected(&conn, 3, "Boats");
    connected(&conn, 4, "Later list");
    // Only the new ones are read: the others didn't change.
    assert_eq!(turn(&mut conn, at(3), text), [4, 3]);
    assert_eq!(found(&conn), ["One", "Two", "Boats"]);
    let boats = &shown(&conn, only(&conn).id, 3).unwrap()[2];
    assert_eq!(boats.entry.says, "A thought about boats.");
    assert_eq!(
        boats.entry.link.as_deref(),
        Some("https://docs.example.org/3")
    );
    assert_eq!(boats.document, "Boats");

    // It stays when the document changes, beside what is added to it.
    changed(&conn, 3, "m2");
    let edited = |_| {
        "A new thought about something.\nA thought about boats.\nAnd one about sails.\n".to_owned()
    };
    assert_eq!(turn(&mut conn, at(5), edited), [3]);
    assert_eq!(
        found(&conn),
        ["A new thought about something.", "One", "Two", "Boats"]
    );

    // One that is moved out of the folder goes.
    conn.execute(
        "UPDATE document_locations SET source_parent_folder_id = 'x' WHERE document_id IN (3, 4)",
        [],
    )
    .unwrap();
    follow(&mut conn, at(6), false).unwrap();
    assert_eq!(only(&conn).documents, 2);
    assert!(found(&conn).is_empty());
}

#[test]
fn a_large_folder_is_not_read_from_end_to_end() {
    let (_d, mut conn) = store();
    let all = FOLDER_READS_MOST as i64 + 3;
    for id in 1..=all {
        connected(&conn, id, "Old");
    }
    watch_folder(&conn, FOLDER_ID, Sorting::Off, at(1)).unwrap();
    follow(&mut conn, at(1), false).unwrap();
    let now = only(&conn);
    assert_eq!((now.documents, now.unread), (all, FOLDER_READS_MOST as i64));
    // One of the rest is read once it changes, and what it says is what was there.
    changed(&conn, 1, "m2");
    let wanted = due(&conn, at(1), None, 500).unwrap();
    let one = wanted.iter().find(|w| w.document == 1).expect("it changed");
    keep_reading(&mut conn, one, Ok(said(TWO, None)), at(1)).unwrap();
    assert_eq!((only(&conn).entries, only(&conn).fresh), (2, 0));
}

#[test]
fn a_document_watched_by_itself_goes_on_with_its_folder() {
    let (_d, mut conn) = store();
    connected(&conn, 1, "List");
    watch_document(&conn, 1, Sorting::Off, at(1)).unwrap();
    turn(&mut conn, at(1), |_| TWO.into());
    let itself = only(&conn).id;
    watch_folder(&conn, FOLDER_ID, Sorting::Off, at(2)).unwrap();
    follow(&mut conn, at(2), false).unwrap();
    assert_eq!(count(&conn, "watched_documents"), 1);
    stop(&mut conn, itself).unwrap();
    assert_eq!(
        (only(&conn).kind.as_str(), only(&conn).entries),
        (FOLDER, 2)
    );
}

#[test]
fn what_left_pm_takes_its_entries_along() {
    let (_d, mut conn) = store();
    connected(&conn, 1, "List");
    watch_document(&conn, 1, Sorting::Off, at(1)).unwrap();
    turn(&mut conn, at(1), |_| TWO.into());
    conn.execute("DELETE FROM documents", []).unwrap();
    assert!(turn(&mut conn, at(2), |_| TWO.into()).is_empty());
    let now = only(&conn);
    assert_eq!((now.entries, now.document, now.read_at), (0, None, None));
    // It comes back as another row, and what it says is not new.
    connected(&conn, 1, "List");
    assert_eq!(turn(&mut conn, at(3), |_| TWO.into()), [1]);
    assert_eq!((only(&conn).entries, only(&conn).fresh), (2, 0));
}

#[test]
fn a_document_pm_stores_is_read_when_it_changed() {
    let (_d, mut conn) = store();
    conn.execute_batch(
        "INSERT INTO documents(id, vault_path, title, content_hash) VALUES (1, 'n.md', 'Notes', 'h1'); \
         INSERT INTO documents(id, vault_path, title, content_hash, source_type) \
             VALUES (2, 'chats/c.md', 'A chat', 'h2', 'chat');",
    )
    .unwrap();
    assert!(watch_document(&conn, 2, Sorting::Off, at(1)).is_err());
    assert!(watch_document(&conn, 9, Sorting::Off, at(1)).is_err());
    watch_document(&conn, 1, Sorting::Off, at(1)).unwrap();
    let text = |_| "# One\na\n# Two\nb\n".to_owned();
    assert_eq!(turn(&mut conn, at(1), text), [1]);
    assert!(turn(&mut conn, at(3), text).is_empty());
    conn.execute("UPDATE documents SET content_hash = 'h3' WHERE id = 1", [])
        .unwrap();
    assert_eq!(
        turn(&mut conn, at(4), |_| "# Three\nc\n# One\na\n# Two\nb\n"
            .into()),
        [1]
    );
    assert_eq!(found(&conn), ["Three"]);
}

#[test]
fn a_folder_pm_knows_nothing_of_is_refused() {
    let (_d, conn) = store();
    assert!(watch_folder(&conn, "nowhere", Sorting::Off, at(1)).is_err());
}
