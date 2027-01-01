// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the page is told of a list, and of a run that was cut off.

use std::collections::HashMap;

use super::super::list::Met;
use super::*;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn id(n: u32) -> PageId {
    PageId::read(&format!("{n:032x}")).unwrap()
}

/// Answers a search with what it was given, all at once.
struct Listed(Value);

impl Source for Listed {
    fn ask(&self, ask: &Ask) -> Answer<Value> {
        match ask {
            Ask::Search { .. } => Ok(self.0.clone()),
            _ => Err(Fault::NotFound),
        }
    }
    fn fetch(&self, _: &str, _: &mut dyn Sink) -> Answer<bool> {
        Err(Fault::NotFound)
    }
    fn stopped(&self) -> bool {
        false
    }
}

fn a_list() -> Shared {
    let page = |n: u32, title: &str, parent: Value| {
        serde_json::json!({ "object": "page", "id": id(n).as_str(), "parent": parent,
            "last_edited_time": "2026-02-01T10:00:00.000Z",
            "properties": { "title": { "type": "title", "title": [{ "plain_text": title }] } } })
    };
    let under = |n: u32| serde_json::json!({ "page_id": id(n).as_str() });
    let top = serde_json::json!({ "workspace": true });
    let all = vec![
        page(3, "Map", under(2)),
        page(2, "Places", under(1)),
        page(1, "Trip", top.clone()),
        page(4, "Recipes", top),
        // What it lies in isn't shared.
        page(5, "Left over", under(99)),
    ];
    let source = Listed(serde_json::json!({ "results": all, "next_cursor": null }));
    look(&source, &mut |_| {}).unwrap()
}

#[test]
fn what_is_shared_is_shown_by_what_it_lies_in() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
    let shared = a_list();
    let counted = |conn: &Connection| -> Vec<(String, usize, usize, usize, usize)> {
        let rows = compare(conn, &shared).unwrap();
        rows.into_iter()
            .map(|r| (r.title, r.pages, r.fresh, r.changed, r.deleted))
            .collect()
    };
    assert_eq!(
        counted(&conn),
        [
            ("Trip".into(), 3, 3, 0, 0),
            ("Recipes".into(), 1, 1, 0, 0),
            ("Left over".into(), 1, 1, 0, 0)
        ]
    );

    // One that came and is the same, one that changed, one the person deleted.
    for (n, edited, there) in [
        (1, "2026-02-01T10:00:00.000Z", true),
        (2, "2026-01-01T10:00:00.000Z", true),
        (3, "", false),
    ] {
        let doc = record::name_for(&conn, &id(n), Kind::Page, "x", None).unwrap();
        let mut entry = record::of(&conn, &id(n)).unwrap().unwrap();
        entry.how = How::Imported;
        entry.edited = Some(edited.into());
        record::put(&conn, &entry).unwrap();
        if there {
            conn.execute(
                "INSERT INTO documents(title, vault_path, content_hash, source_id) VALUES ('x', ?1, ?1, ?1)",
                [edit::written_source_id(&doc)],
            )
            .unwrap();
        }
    }
    assert_eq!(counted(&conn)[0], ("Trip".into(), 3, 0, 1, 1));
}

#[test]
fn pages_that_lie_in_each_other_end_somewhere() {
    let met = |up: u32| Met {
        kind: Kind::Page,
        title: "x".into(),
        parent: Some(id(up)),
        created: None,
        edited: None,
    };
    let mut shared = Shared::default();
    shared.met = HashMap::from([(id(1), met(2)), (id(2), met(1))]);
    shared.top(&id(1));
    assert_eq!(shared.path(&id(1)).len(), 1);
}

#[test]
fn one_thing_at_a_time() {
    let runtime = Runtime::default();
    let stop = runtime.begin(Doing::Looking).unwrap();
    assert!(runtime.begin(Doing::Bringing).is_err());
    runtime.stop();
    assert!(stop.is_pressed());
    runtime.job().doing = Doing::Nothing;
    assert!(
        !runtime.begin(Doing::Bringing).unwrap().is_pressed(),
        "an old Stop is no new one"
    );
}

#[test]
fn an_outcome_of_another_version_is_read_as_far_as_it_goes() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
    db::set_setting(
        &conn,
        LAST,
        r#"{"ended":"done","at":"2026-01-01T00:00:00Z","why":null,"progress":{"added":3,"new":1}}"#,
    )
    .unwrap();
    let last: Outcome = kept(&conn, LAST).unwrap().unwrap();
    assert_eq!((last.ended, last.progress.added), (Ended::Done, 3));
    db::set_setting(&conn, LAST, r#"{"ended":"exploded"}"#).unwrap();
    assert!(kept::<Outcome>(&conn, LAST).unwrap().is_none());
}
