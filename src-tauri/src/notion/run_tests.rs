// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the window is told of an export, and how long PM holds it.

use super::super::export::tests::{an_export, read, GEAR};
use super::super::id::document_of;
use super::*;
use crate::ingest::edit::written_source_id;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

#[test]
fn what_there_is_is_shown_by_its_pages_at_the_top() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
    let export = read(&an_export()).unwrap();
    let counted = |conn: &Connection| -> Vec<(String, usize, usize, usize)> {
        let rows = rows(conn, &export).unwrap().into_iter();
        rows.map(|r| (r.title, r.documents, r.there, r.rows))
            .collect()
    };
    let before = counted(&conn);
    assert_eq!(
        before,
        [("Recipes".into(), 1, 0, 0), ("Trip".into(), 3, 0, 1)]
    );
    conn.execute(
        "INSERT INTO documents (vault_path, title, content_hash, ingested_at, source_id)
         VALUES ('a', 'Gear', 'a', '2026-01-01T00:00:00.000Z', ?1)",
        [written_source_id(&document_of(GEAR, 1))],
    )
    .unwrap();
    assert_eq!(counted(&conn)[1], ("Trip".into(), 3, 1, 1));
}

fn holding(runtime: &Runtime) {
    runtime.job().chosen = Some(Chosen {
        id: "a".into(),
        epoch: 1,
        export: Arc::new(read(&an_export()).unwrap()),
    });
}

#[test]
fn an_export_is_let_go_with_its_window_and_its_vault() {
    let runtime = Runtime::default();
    holding(&runtime);
    assert!(runtime.chosen("a", 1).is_ok());
    assert!(runtime.chosen("a", 2).is_err());
    assert!(runtime.chosen("b", 1).is_err());
    runtime.let_go();
    assert!(runtime.chosen("a", 1).is_err());

    // One that is being brought over stays, for the window to show when it is opened again.
    holding(&runtime);
    let stop = runtime.begin(Doing::Bringing).unwrap();
    runtime.let_go();
    assert!(runtime.chosen("a", 1).is_ok());
    assert!(!stop.load(Ordering::Relaxed));
    assert!(
        runtime.begin(Doing::Reading).is_err(),
        "one thing at a time"
    );
    runtime.forget();
    assert!(stop.load(Ordering::Relaxed));
    assert!(runtime.chosen("a", 1).is_err());
}

#[test]
fn a_run_that_pm_was_closed_in_is_known_for_one() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
    assert!(kept(&conn).unwrap().is_none());
    let begun = Outcome {
        ended: Ended::Closed,
        at: "2026-01-01T00:00:00.000Z".into(),
        why: None,
        progress: Progress::default(),
    };
    keep(&conn, &begun).unwrap();
    assert_eq!(kept(&conn).unwrap().unwrap().ended, Ended::Closed);
    // One that a later PM wrote, with more in it.
    let text = r#"{"ended":"done","at":"x","why":null,"progress":{"added":2,"new":1}}"#;
    db::set_setting(&conn, LAST, text).unwrap();
    assert_eq!(kept(&conn).unwrap().unwrap().progress.added, 2);
}
