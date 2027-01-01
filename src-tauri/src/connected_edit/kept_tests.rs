// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use serde_json::json;

use super::*;
use crate::file_copies::{save_settings, sweep, Earlier, Settings};

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const MIA: &str = "gdrive:mia@example.org";

fn at(hour: i64) -> DateTime<Utc> {
    "2027-01-01T00:00:00Z".parse::<DateTime<Utc>>().unwrap() + TimeDelta::hours(hour)
}

fn store() -> (tempfile::TempDir, Connection, i64) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
         VALUES (?1, 'google', 'drive', 'Mia', 'mia@example.org')",
        [MIA],
    )
    .unwrap();
    let id = document(&conn, "one");
    (dir, conn, id)
}

fn document(conn: &Connection, name: &str) -> i64 {
    conn.execute(
        "INSERT INTO documents(vault_path, title, content_hash, source_type, source_id, project) \
         VALUES ('idx://' || ?1, ?1, ?1, 'index_only', ?2, 'Unsorted')",
        params![name, format!("{MIA}:{name}")],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn edit(text: &str) -> Edit {
    Edit {
        kind: Kind::GoogleDoc,
        mark: "m1".into(),
        base: Raw::Doc(json!({ "title": "Plan" })),
        base_at: at(0),
        change: Change::Page {
            was: json!([]),
            now: json!([{ "t": "p", "r": [{ "x": text }] }]),
        },
        typed_at: at(1),
        ahead: Some(-40),
    }
}

#[test]
fn an_edit_comes_back_as_it_was_and_is_one_however_often_it_is_saved() {
    let (_dir, conn, id) = store();
    let (name, rev) = keep(&conn, id, "Plan", &edit("a")).unwrap();
    let kept = of(&conn, id).unwrap().unwrap();
    assert_eq!((&kept.edit, kept.state), (&edit("a"), State::Waiting));
    // Longer by now, so what was sent isn't all of it.
    let (again, longer) = keep(&conn, id, "Plan", &edit("ab")).unwrap();
    assert_eq!(again, name);
    assert!(!done(&conn, &name, rev).unwrap());
    assert_eq!(of(&conn, id).unwrap().unwrap().edit, edit("ab"));
    assert!(done(&conn, &name, longer).unwrap());
    assert_eq!(of(&conn, id).unwrap(), None);

    let file = Edit {
        kind: Kind::Text,
        base: Raw::File(b"old".to_vec()),
        change: Change::Text { text: "new".into() },
        ahead: None,
        ..edit("")
    };
    keep(&conn, id, "Plan", &file).unwrap();
    assert_eq!(of(&conn, id).unwrap().unwrap().edit, file);
}

#[test]
fn the_next_one_to_send_waits_when_it_was_tried_and_when_the_person_is_asked() {
    let (_dir, conn, one) = store();
    let two = document(&conn, "two");
    let (first, _) = keep(&conn, one, "One", &edit("a")).unwrap();
    keep(&conn, two, "Two", &edit("b")).unwrap();
    let next = |hour: i64, leave: &[i64]| {
        super::next(&conn, at(hour), leave)
            .unwrap()
            .and_then(|kept| kept.document_id)
    };
    assert_eq!(next(2, &[two]), Some(one));
    let why = Some(Why::Gone);
    stands(&conn, &first, State::Stuck, why, &[], Some(at(2))).unwrap();
    assert_eq!(next(2, &[two]), None);
    assert_eq!(next(3, &[two]), Some(one));
    assert_eq!(next(3, &[]), Some(two));

    let clash = Clash {
        base: "a".into(),
        here: "b".into(),
        there: "c".into(),
        taken: Side::There,
    };
    stands(
        &conn,
        &first,
        State::Asks,
        None,
        std::slice::from_ref(&clash),
        None,
    )
    .unwrap();
    assert_eq!(next(9, &[two]), None);
    let chosen = Chosen {
        clashes: vec![clash],
        sides: vec![Side::Here],
    };
    choose(&conn, one, &chosen).unwrap();
    assert_eq!(next(9, &[two]), Some(one));
    assert_eq!(of(&conn, one).unwrap().unwrap().chosen, Some(chosen));
}

#[test]
fn an_edit_outlives_its_document() {
    let (_dir, conn, id) = store();
    keep(&conn, id, "Plan", &edit("a")).unwrap();
    conn.execute("DELETE FROM documents WHERE id = ?1", [id])
        .unwrap();
    assert_eq!(next(&conn, at(9), &[]).unwrap(), None);
    let left = left_behind(&conn).unwrap().unwrap();
    assert_eq!((left.title.as_str(), left.edit), ("Plan", edit("a")));
}

#[test]
fn versions_are_kept_listed_read_and_let_go_of() {
    let (dir, conn, id) = store();
    let fresh = |what, version| Fresh {
        document_id: id,
        kind: Kind::Word,
        what,
        side: Side::There,
        came_from: "m1",
        clashes: &[],
        version,
    };
    let (lost, before) = (
        Version::Page(json!({ "blocks": [] })),
        Version::File(b"as it was before".repeat(50)),
    );
    keep_lost(&conn, &fresh(What::Lost, &lost), at(0)).unwrap();
    let keep = |hour| {
        keep_before(
            || Ok(&conn),
            dir.path(),
            &fresh(What::Before, &before),
            hour,
        )
        .unwrap();
    };
    keep(at(1));
    // One in ten minutes is enough.
    keep(at(1) + TimeDelta::minutes(9));
    let all = list(&conn, id).unwrap();
    assert_eq!(
        all.iter().map(|v| v.what).collect::<Vec<_>>(),
        [What::Before, What::Lost]
    );
    let read = |n: usize| {
        let found = super::read(|| Ok(&conn), dir.path(), &all[n].id).unwrap();
        found.map(|(_, _, version, _)| version)
    };
    sweep(&conn, dir.path(), at(2)).unwrap();
    assert_eq!((read(0), read(1)), (Some(before.clone()), Some(lost)));

    let days = |n: i64| at(24 * n);
    tidy(&conn, days(29)).unwrap();
    assert!(read(0).is_some());
    let settings = Settings {
        earlier: Earlier::ThreeMonths,
        ..Settings::default()
    };
    save_settings(&conn, MIA, &settings).unwrap();
    tidy(&conn, days(60)).unwrap();
    assert!(read(0).is_some());
    tidy(&conn, days(91)).unwrap();
    sweep(&conn, dir.path(), days(91)).unwrap();
    // The one that lost is the person's to delete.
    assert!(read(0).is_none() && read(1).is_some());
    assert_eq!(crate::file_copies::bytes(dir.path()), 0);
    delete(&conn, &all[1].id).unwrap();
    assert!(list(&conn, id).unwrap().is_empty());
}
