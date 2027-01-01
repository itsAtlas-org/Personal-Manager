// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use super::*;
use crate::tasks;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
/// A time no change in a test can have.
const LONG_AGO: &str = "2001-01-01T00:00:00.000Z";

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    (dir, conn)
}

fn fields(title: &str, project: Option<&str>) -> tasks::TaskFields {
    tasks::TaskFields {
        title: title.into(),
        why: None,
        project: project.map(Into::into),
        milestone_id: None,
        event_uid: None,
        do_start: None,
        do_end: None,
        deadline: None,
        deadline_kind: "hard".into(),
        deadline_from: tasks::FROM_DATE.into(),
        lane: "foreground".into(),
        stack_id: None,
        parked: false,
    }
}

fn uid(conn: &Connection, kind: &str, key: &str) -> Option<String> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT uid FROM sync_ids WHERE kind = ?1 AND key = ?2 AND there",
        params![kind, key],
        |r| r.get(0),
    )
    .optional()
    .unwrap()
}

/// Forget what was marked so far, so that [`marked`] sees only what comes now.
fn settle(conn: &Connection) {
    conn.execute("UPDATE sync_marks SET at = ?1", [LONG_AGO])
        .unwrap();
}

/// What was marked since [`settle`], for each thing of `kind` by its id.
fn marked(conn: &Connection, kind: &str) -> BTreeMap<String, BTreeSet<String>> {
    let mut rows = conn
        .prepare("SELECT uid, field FROM sync_marks WHERE kind = ?1 AND at <> ?2")
        .unwrap();
    let mut out: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for row in rows
        .query_map(params![kind, LONG_AGO], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
    {
        let (uid, field) = row.unwrap();
        out.entry(uid).or_default().insert(field);
    }
    out
}

fn these(uid: &str, fields: &[&str]) -> BTreeMap<String, BTreeSet<String>> {
    BTreeMap::from([(
        uid.to_owned(),
        fields.iter().map(|f| (*f).to_owned()).collect(),
    )])
}

/// A column nobody decided about would stay on one device without a word.
#[test]
fn every_column_is_carried_or_stays_for_a_reason() {
    let (_dir, conn) = store();
    for kind in &KINDS {
        let table: BTreeSet<String> = conn
            .prepare(&format!(
                "SELECT name FROM pragma_table_info('{}')",
                kind.table
            ))
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        let listed: Vec<&str> = kind
            .carried
            .iter()
            .chain(kind.once)
            .chain(kind.stays)
            .copied()
            .collect();
        let once: BTreeSet<String> = listed.iter().map(|c| (*c).to_owned()).collect();
        assert_eq!(
            once.len(),
            listed.len(),
            "{} lists a column twice",
            kind.table
        );
        assert_eq!(once, table, "{}", kind.table);
    }
}

#[test]
fn a_task_is_marked_when_it_is_made_changed_and_deleted_and_has_one_id_throughout() {
    let (_dir, conn) = store();
    let id = tasks::add(&conn, &fields("Water the ferns", None), tasks::SOURCE_USER).unwrap();
    let key = id.to_string();
    let it = uid(&conn, "task", &key).expect("an id");
    assert_eq!(it.len(), 32);
    assert_eq!(marked(&conn, "task"), these(&it, &[""]));

    settle(&conn);
    tasks::update(&conn, id, &fields("Water the ferns twice", None)).unwrap();
    assert_eq!(
        marked(&conn, "task"),
        these(&it, &["title"]),
        "only what changed"
    );

    settle(&conn);
    tasks::change_status(&conn, id, "done").unwrap();
    assert_eq!(
        marked(&conn, "task"),
        these(&it, &["status", "completed_at"])
    );

    settle(&conn);
    tasks::update(&conn, id, &fields("Water the ferns twice", None)).unwrap();
    assert!(marked(&conn, "task").is_empty(), "saved without a change");

    let was = tasks::stored(&conn, id).unwrap().unwrap();
    tasks::remove(&conn, id).unwrap();
    assert_eq!(uid(&conn, "task", &key), None);
    assert_eq!(marked(&conn, "task"), these(&it, &[""]));
    let left: i64 = conn
        .query_row(
            "SELECT count(*) FROM sync_marks WHERE kind = 'task'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(left, 1, "nothing but that it is gone");

    settle(&conn);
    let tx = conn.unchecked_transaction().unwrap();
    tasks::put_back_in(&tx, id, &was).unwrap();
    tx.commit().unwrap();
    assert_eq!(
        uid(&conn, "task", &key).as_deref(),
        Some(it.as_str()),
        "the same task"
    );
    assert_eq!(marked(&conn, "task"), these(&it, &[""]));
}

#[test]
fn a_change_that_is_taken_back_leaves_no_mark() {
    let (_dir, conn) = store();
    let id = tasks::add(&conn, &fields("Order seeds", None), tasks::SOURCE_USER).unwrap();
    settle(&conn);
    let tx = conn.unchecked_transaction().unwrap();
    tasks::update_in(&tx, id, &fields("Order bulbs", None)).unwrap();
    assert!(!marked(&tx, "task").is_empty());
    drop(tx);
    assert!(marked(&conn, "task").is_empty());
}

/// Whoever wrote last has the highest number, whatever the clock said and whatever was deleted.
#[test]
fn the_numbers_only_go_up() {
    let (_dir, conn) = store();
    let highest = || -> i64 {
        conn.query_row("SELECT COALESCE(MAX(turn), 0) FROM sync_marks", [], |r| {
            r.get(0)
        })
        .unwrap()
    };
    let mut before = highest();
    let mut further = |what: &str| {
        let now = highest();
        assert!(now > before, "{what}");
        before = now;
    };
    let id = tasks::add(&conn, &fields("One", None), tasks::SOURCE_USER).unwrap();
    further("made");
    tasks::update(&conn, id, &fields("Two", None)).unwrap();
    further("changed");
    tasks::remove(&conn, id).unwrap();
    further("gone");
    let other = tasks::add(&conn, &fields("Three", None), tasks::SOURCE_USER).unwrap();
    further("another");
    tasks::remove(&conn, other).unwrap();
    further("gone too");
}

/// SQLite takes the project off its tasks itself, in no code of PM's.
#[test]
fn a_deleted_project_marks_its_tasks_and_milestones_and_its_name_is_forgotten() {
    let (_dir, conn) = store();
    conn.execute("INSERT INTO projects(name) VALUES ('Garden')", [])
        .unwrap();
    let garden = uid(&conn, "project", "Garden").unwrap();
    let task = tasks::add(&conn, &fields("Dig", Some("Garden")), tasks::SOURCE_USER).unwrap();
    let task = uid(&conn, "task", &task.to_string()).unwrap();
    conn.execute(
        "INSERT INTO project_milestones(project_name, label) VALUES ('Garden', 'spring')",
        [],
    )
    .unwrap();
    let milestone = conn.last_insert_rowid().to_string();
    let milestone = uid(&conn, "milestone", &milestone).unwrap();
    settle(&conn);

    conn.execute("DELETE FROM projects WHERE name = 'Garden'", [])
        .unwrap();
    assert_eq!(marked(&conn, "project"), these(&garden, &[""]));
    assert_eq!(marked(&conn, "task"), these(&task, &["project_name"]));
    assert_eq!(marked(&conn, "milestone"), these(&milestone, &[""]));
    let named: bool = conn
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sync_ids WHERE key = 'Garden')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!named);

    conn.execute("INSERT INTO projects(name) VALUES ('Garden')", [])
        .unwrap();
    assert_ne!(
        uid(&conn, "project", "Garden").unwrap(),
        garden,
        "another one"
    );
}

#[test]
fn a_renamed_project_is_the_same_project_and_its_tasks_did_not_move() {
    let (_dir, conn) = store();
    conn.execute(
        "INSERT INTO projects(name, size) VALUES ('Garden', 'quick')",
        [],
    )
    .unwrap();
    let garden = uid(&conn, "project", "Garden").unwrap();
    let id = tasks::add(&conn, &fields("Dig", Some("Garden")), tasks::SOURCE_USER).unwrap();
    conn.execute(
        "INSERT INTO project_milestones(project_name, label) VALUES ('Garden', 'spring')",
        [],
    )
    .unwrap();
    settle(&conn);

    crate::projects::rename_project_satellites(&conn, "Garden", "Allotment").unwrap();
    assert_eq!(
        uid(&conn, "project", "Allotment").as_deref(),
        Some(garden.as_str())
    );
    assert_eq!(uid(&conn, "project", "Garden"), None);
    assert_eq!(marked(&conn, "project"), these(&garden, &["name"]));
    assert!(marked(&conn, "task").is_empty());
    assert!(marked(&conn, "milestone").is_empty());

    // Into one that exists is a move.
    conn.execute("INSERT INTO projects(name) VALUES ('House')", [])
        .unwrap();
    settle(&conn);
    crate::projects::rename_project_satellites(&conn, "Allotment", "House").unwrap();
    assert_eq!(marked(&conn, "project"), these(&garden, &[""]), "gone");
    let task = uid(&conn, "task", &id.to_string()).unwrap();
    assert_eq!(marked(&conn, "task"), these(&task, &["project_name"]));
}

#[test]
fn everything_there_has_an_id_and_everything_gone_has_none() {
    let (_dir, conn) = store();
    conn.execute_batch(
        "INSERT INTO projects(name) VALUES ('Garden'), ('House'), ('Boat');
         INSERT OR IGNORE INTO projects(name) VALUES ('Boat');
         INSERT INTO projects(name) VALUES ('Boat') ON CONFLICT(name) DO UPDATE SET size = 'quick';
         INSERT INTO task_stacks(title) VALUES ('first'), ('second');
         INSERT INTO tasks(title, project_name, stack_id) VALUES ('a', 'Garden', 1), ('b', 'House', 2), ('c', NULL, 2);
         INSERT INTO project_milestones(project_name) VALUES ('Garden'), ('House');
         DELETE FROM projects WHERE name = 'House';
         DELETE FROM task_stacks WHERE id = 2;
         DELETE FROM tasks WHERE title = 'c';",
    )
    .unwrap();
    for kind in &KINDS {
        let odd: i64 = conn
            .query_row(
                &format!(
                    "SELECT (SELECT count(*) FROM {t} x LEFT JOIN sync_ids i \
                               ON i.kind = ?1 AND i.key = CAST(x.{k} AS TEXT) AND i.there WHERE i.uid IS NULL) \
                          + (SELECT count(*) FROM sync_ids i WHERE i.kind = ?1 AND i.there \
                               AND NOT EXISTS (SELECT 1 FROM {t} x WHERE CAST(x.{k} AS TEXT) = i.key)) \
                          + (SELECT count(*) FROM sync_ids i WHERE i.kind = ?1 AND NOT EXISTS \
                               (SELECT 1 FROM sync_marks m WHERE m.kind = i.kind AND m.uid = i.uid AND m.field = ''))",
                    t = kind.table,
                    k = kind.key
                ),
                [kind.name],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(odd, 0, "{}", kind.table);
    }
}

/// A store from before gets its ids with the dates it knows, and keeps them.
#[test]
fn a_store_from_before_is_as_old_as_its_last_changes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pm.sqlite");
    {
        let conn = crate::db::open_at_version(&path, KEY, 99).unwrap();
        conn.execute_batch(
            "INSERT INTO projects(name, updated_at) VALUES ('Garden', '2026-02-03T04:05:06.000Z');
             INSERT INTO tasks(title, updated_at) VALUES ('Dig', '2026-03-04T05:06:07.000Z');",
        )
        .unwrap();
        crate::mods::api::test_support::insert_mod(&conn, &pinboard());
        conn.execute(
            "INSERT INTO mod_kv(mod_id, key, class, value, updated_at) \
             VALUES ('atlas.pinboard', 'board', 'content', ?1, '2026-04-05T06:07:08.000Z')",
            [board(json!([note("n1", "hello")]))],
        )
        .unwrap();
    }
    let look = |conn: &Connection| -> Vec<(String, String, String)> {
        conn.prepare(
            "SELECT i.kind, i.uid, m.at FROM sync_ids i JOIN sync_marks m USING (kind, uid) ORDER BY 1",
        )
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap()
    };
    let first = look(&crate::db::open(&path, KEY).unwrap());
    let dated: Vec<(&str, &str)> = first
        .iter()
        .map(|(kind, _, at)| (kind.as_str(), at.as_str()))
        .collect();
    assert_eq!(
        dated,
        [
            ("card", "2026-04-05T06:07:08.000Z"),
            ("project", "2026-02-03T04:05:06.000Z"),
            ("task", "2026-03-04T05:06:07.000Z"),
        ]
    );
    assert_eq!(first[0].1, "n1", "a card's id is the mod's own");
    assert_eq!(
        look(&crate::db::open(&path, KEY).unwrap()),
        first,
        "opened again"
    );
}

// --- the Pinboard ---------------------------------------------------------------------------

fn pinboard() -> crate::mods::api::test_support::ModRow {
    crate::mods::api::test_support::ModRow::signed("atlas.pinboard", "first", &["storage"])
}

/// Write the board as the mod's own save does.
fn save(conn: &Connection, value: &str) {
    conn.execute(
        "INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.pinboard', 'board', 'content', ?1) \
         ON CONFLICT(mod_id, key) DO UPDATE SET value = excluded.value, revision = revision + 1",
        [value],
    )
    .unwrap();
}

#[test]
fn a_saved_board_marks_its_cards() {
    let (_dir, conn) = store();
    crate::mods::api::test_support::insert_mod(&conn, &pinboard());
    save(&conn, &board(json!([])));
    save(&conn, &board(json!([note("a", "milk"), note("b", "eggs")])));
    assert_eq!(uid(&conn, "card", "a").as_deref(), Some("a"));

    settle(&conn);
    save(
        &conn,
        &board(json!([note("a", "oat milk"), note("b", "eggs")])),
    );
    assert_eq!(marked(&conn, "card"), these("a", &["text"]));

    settle(&conn);
    save(&conn, &board(json!([note("b", "eggs")])));
    assert_eq!(uid(&conn, "card", "a"), None);
    assert_eq!(
        marked(&conn, "card"),
        these("a", &[""]),
        "gone, and no word of what it was"
    );

    settle(&conn);
    save(&conn, &board(json!([note("a", "milk"), note("b", "eggs")])));
    assert_eq!(uid(&conn, "card", "a").as_deref(), Some("a"), "undone");
    assert_eq!(marked(&conn, "card"), these("a", &[""]));

    // The mod goes with its storage, and that deletes no card anywhere else.
    settle(&conn);
    conn.execute("DELETE FROM mods WHERE id = 'atlas.pinboard'", [])
        .unwrap();
    assert!(marked(&conn, "card").is_empty());
    crate::mods::api::test_support::insert_mod(&conn, &pinboard());
    save(
        &conn,
        &board(json!([note("a", "milk"), note("c", "bread")])),
    );
    assert_eq!(
        marked(&conn, "card"),
        these("c", &[""]),
        "only the one nobody knew"
    );
}

/// No other mod's storage, and nothing else of the Pinboard's, is read for cards.
#[test]
fn only_the_pinboard_s_board_has_cards() {
    let (_dir, conn) = store();
    crate::mods::api::test_support::insert_mod(&conn, &pinboard());
    crate::mods::api::test_support::insert_mod(
        &conn,
        &crate::mods::api::test_support::ModRow::signed("acme.board", "third", &["storage"]),
    );
    let cards = board(json!([note("a", "milk")]));
    conn.execute(
        "INSERT INTO mod_kv(mod_id, key, class, value) VALUES \
           ('acme.board', 'board', 'content', ?1), ('atlas.pinboard', 'board-before-move', 'content', ?1)",
        [&cards],
    )
    .unwrap();
    assert!(marked(&conn, "card").is_empty());
}

fn note(id: &str, text: &str) -> Value {
    json!({ "id": id, "kind": "note", "rect": { "x": 0, "y": 0, "w": 4, "h": 3 }, "text": text })
}

fn board(widgets: Value) -> String {
    json!({ "version": 1, "widgets": widgets }).to_string()
}

fn diff(old: Option<&str>, new: &str) -> BTreeSet<String> {
    let text = changes_text(old, new);
    let found: Vec<(String, String, i64)> = serde_json::from_str(&text).unwrap();
    let words = |(id, field, there): (String, String, i64)| match (field.as_str(), there) {
        ("", 0) => format!("{id} gone"),
        ("", _) => format!("{id} made"),
        _ => format!("{id}.{field}"),
    };
    let listed = found.len();
    let out: BTreeSet<String> = found.into_iter().map(words).collect();
    assert_eq!(out.len(), listed, "said twice: {text}");
    out
}

fn changes_text(old: Option<&str>, new: &str) -> String {
    board_changes(old.map(str::as_bytes), Some(new.as_bytes()))
}

fn said(words: &[&str]) -> BTreeSet<String> {
    words.iter().map(|w| (*w).to_owned()).collect()
}

#[test]
fn a_board_says_which_cards_changed_and_in_what() {
    let one = board(json!([note("a", "milk"), note("b", "eggs")]));
    assert_eq!(diff(None, &one), said(&["a made", "b made"]));
    assert_eq!(diff(Some(&one), &one), said(&[]));

    let mut moved = note("a", "milk");
    moved["rect"]["x"] = json!(7);
    moved["color"] = json!("st-quick");
    let two = board(json!([moved, note("c", "bread")]));
    assert_eq!(
        diff(Some(&one), &two),
        said(&["a.rect", "a.color", "b gone", "c made"])
    );
    // A property that is taken away changed too.
    assert!(diff(Some(&two), &one).contains("a.color"));
    // The order in which they are drawn is nobody's change.
    let turned = board(json!([note("b", "eggs"), note("a", "milk")]));
    assert_eq!(diff(Some(&one), &turned), said(&[]));
}

#[test]
fn a_card_that_is_filed_in_a_folder_is_the_same_card() {
    let folder = |children: Value| json!({ "id": "f", "kind": "folder", "children": children });
    let before = board(json!([
        folder(json!([note("b", "eggs")])),
        note("a", "milk")
    ]));
    let after = board(json!([folder(json!([
        note("b", "eggs"),
        note("a", "milk")
    ]))]));
    assert_eq!(diff(Some(&before), &after), said(&["a.in", "f.children"]));
    // A word changed in a card says nothing of its folder.
    let edited = board(json!([folder(json!([
        note("b", "eggs"),
        note("a", "oat milk")
    ]))]));
    assert_eq!(diff(Some(&after), &edited), said(&["a.text"]));
    assert_eq!(
        diff(Some(&edited), &board(json!([]))),
        said(&["a gone", "b gone", "f gone"])
    );
}

#[test]
fn the_dates_on_a_timeline_change_one_by_one() {
    let timeline = |items: Value| json!({ "id": "t", "kind": "timeline", "items": items });
    let day = |id: &str, label: &str| json!({ "id": id, "date": "2026-05-01", "label": label });
    let before = board(json!([timeline(json!([
        day("1", "book"),
        day("2", "pack")
    ]))]));
    let after = board(json!([timeline(json!([
        day("1", "book it"),
        day("2", "pack")
    ]))]));
    assert_eq!(diff(Some(&before), &after), said(&["1.label"]));
}

/// What can't be read must never look like a board whose cards were all deleted.
#[test]
fn a_board_that_cannot_be_read_says_nothing() {
    let one = board(json!([note("a", "milk")]));
    for odd in ["", "{", "null", "[]", "{}", r#"{"widgets":{}}"#] {
        assert_eq!(diff(Some(&one), odd), said(&[]), "{odd}");
        assert_eq!(diff(Some(odd), &one), said(&["a made"]), "{odd}");
    }
    let odd_cards = board(json!([1, null, {}, { "id": 3 }, { "id": "" }, note("a", "milk")]));
    assert_eq!(diff(None, &odd_cards), said(&["a made"]));
}
