// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    (dir, conn)
}

fn document(conn: &Connection, name: &str) -> i64 {
    conn.execute(
        "INSERT INTO documents(vault_path, title, content_hash, source_type, project) \
         VALUES (?1 || '.md', ?1, ?1, 'vault', 'Unsorted')",
        [name],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn draft(id: &str, document_id: Option<i64>, body: &str) -> Draft {
    Draft {
        id: id.into(),
        document_id,
        title: "Garden plan".into(),
        renamed: true,
        project: Some("Garden".into()),
        form: Form::Text,
        mark: Some("m1".into()),
        body: body.into(),
    }
}

fn documents_of(conn: &Connection) -> Vec<(String, Option<i64>)> {
    let mut all: Vec<_> = list(conn)
        .unwrap()
        .into_iter()
        .map(|d| (d.id, d.document_id))
        .collect();
    all.sort();
    all
}

#[test]
fn a_draft_comes_back_as_it_was_typed_and_is_one_however_often_it_is_kept() {
    let (_dir, conn) = store();
    let doc = document(&conn, "plan");
    keep(&conn, &draft("a", Some(doc), "Plant")).unwrap();
    let longer = Draft {
        form: Form::Page,
        ..draft("a", Some(doc), "Plant beans, größer 🌱\n")
    };
    keep(&conn, &longer).unwrap();
    assert_eq!(read(&conn, "a").unwrap(), Some(longer));
    assert_eq!(documents_of(&conn), [("a".into(), Some(doc))]);
    forget(&conn, "a").unwrap();
    assert_eq!(read(&conn, "a").unwrap(), None);
}

#[test]
fn a_document_that_goes_leaves_its_draft_behind() {
    let (_dir, conn) = store();
    let doc = document(&conn, "plan");
    keep(&conn, &draft("a", Some(doc), "Plant")).unwrap();
    conn.execute("DELETE FROM documents WHERE id = ?1", [doc])
        .unwrap();
    assert_eq!(documents_of(&conn), [("a".into(), None)]);
    // Typed on, with the editor still thinking of the old document.
    keep(&conn, &draft("a", Some(doc), "Plant beans")).unwrap();
    let left = read(&conn, "a").unwrap().unwrap();
    assert_eq!((left.document_id, &*left.body), (None, "Plant beans"));
}

#[test]
fn a_rebuild_that_gives_the_document_a_new_number_keeps_them_together() {
    let (_dir, conn) = store();
    let doc = document(&conn, "plan");
    keep(&conn, &draft("a", Some(doc), "Plant")).unwrap();
    conn.execute("DELETE FROM documents", []).unwrap();
    let again = document(&conn, "plan");
    assert_eq!(documents_of(&conn), [("a".into(), Some(again))]);
    assert_eq!(read(&conn, "a").unwrap().unwrap().document_id, Some(again));
}

#[test]
fn a_second_draft_of_a_document_takes_its_place_and_loses_nothing() {
    let (_dir, conn) = store();
    let doc = document(&conn, "plan");
    keep(&conn, &draft("a", Some(doc), "one")).unwrap();
    keep(&conn, &draft("b", Some(doc), "two")).unwrap();
    keep(&conn, &draft("c", None, "new")).unwrap();
    assert_eq!(
        documents_of(&conn),
        [
            ("a".into(), None),
            ("b".into(), Some(doc)),
            ("c".into(), None)
        ]
    );
    assert_eq!(read(&conn, "a").unwrap().unwrap().body, "one");
}
