// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Two stores that are linked, with a connection in between that breaks off whenever a test wants.

use std::collections::VecDeque;

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use super::talk::Talk;
use super::*;
use crate::marks::KINDS;
use crate::tasks::{self, TaskFields};

#[path = "stand_in.rs"]
mod stand_in;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

struct Side {
    _dir: tempfile::TempDir,
    conn: Connection,
    name: &'static str,
    /// It is the phone that reads Health Connect.
    reads_health: bool,
    talk: Option<Talk>,
    /// Which of several links it talks over.
    over: Option<&'static str>,
}

impl Side {
    fn new(name: &'static str) -> Side {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        crate::mods::api::test_support::insert_mod(
            &conn,
            &crate::mods::api::test_support::ModRow::signed(
                "atlas.pinboard",
                "first",
                &["storage"],
            ),
        );
        let side = Side {
            _dir: dir,
            conn,
            name,
            reads_health: false,
            talk: None,
            over: None,
        };
        side.pair("one");
        side
    }

    fn pair(&self, link: &str) {
        self.conn.execute("DELETE FROM link_peers", []).unwrap();
        self.conn
            .execute(
                "INSERT INTO link_peers(link, peer, name, paired_at) VALUES (?1, '{}', '', '')",
                [link],
            )
            .unwrap();
    }

    fn link(&self) -> String {
        match self.over {
            Some(link) => link.to_owned(),
            None => self.text("SELECT link FROM link_peers"),
        }
    }

    fn text(&self, sql: &str) -> String {
        self.conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    fn count(&self, sql: &str) -> i64 {
        self.conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    fn run(&self, sql: &str) {
        self.conn.execute_batch(sql).unwrap();
    }

    fn task(&self, title: &str, project: Option<&str>) -> i64 {
        tasks::add(&self.conn, &fields(title, project), tasks::SOURCE_USER).unwrap()
    }

    fn rename(&self, old: &str, new: &str) {
        let entity = crate::entities::resolve_project(&self.conn, old, false).unwrap();
        crate::entities::rename_entity(&self.conn, entity.unwrap(), new).unwrap();
        crate::projects::rename_project_satellites(&self.conn, old, new).unwrap();
    }

    fn titles(&self) -> Vec<String> {
        self.list("SELECT title FROM tasks ORDER BY title")
    }

    fn list(&self, sql: &str) -> Vec<String> {
        self.conn
            .prepare(sql)
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn board(&self) -> Value {
        serde_json::from_str(&self.text("SELECT value FROM mod_kv WHERE key = 'board'")).unwrap()
    }

    fn save(&self, widgets: Value) {
        self.conn
            .execute(
                "INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.pinboard', 'board', 'content', ?1) \
                 ON CONFLICT(mod_id, key) DO UPDATE SET value = excluded.value, revision = revision + 1",
                [json!({ "version": 1, "widgets": widgets }).to_string()],
            )
            .unwrap();
    }

    /// Everything that is the same on both, in words that mean the same on both.
    fn all(&self) -> Value {
        let mut out = serde_json::Map::new();
        for kind in &KINDS {
            for uid in self.list(&format!(
                "SELECT uid FROM sync_ids WHERE kind = '{}' AND there ORDER BY uid",
                kind.name
            )) {
                let known = store::known(&self.conn, kind.name, &uid).unwrap().unwrap();
                let row = store::row(&self.conn, kind, &known.key).unwrap();
                let row = row.unwrap_or_else(|| panic!("{} {uid} has no row", kind.name));
                out.insert(format!("{} {uid}", kind.name), json!(row));
            }
        }
        if let Some(board) = cards::Board::load(&self.conn).unwrap() {
            for id in
                self.list("SELECT uid FROM sync_ids WHERE kind = 'card' AND there ORDER BY uid")
            {
                let fields = board.fields(&self.conn, &id).unwrap();
                let fields = fields.unwrap_or_else(|| panic!("card {id} isn't on the board"));
                out.insert(format!("card {id}"), json!(fields));
            }
        }
        Value::Object(out)
    }
}

fn fields(title: &str, project: Option<&str>) -> TaskFields {
    TaskFields {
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

fn note(id: &str, text: &str) -> Value {
    json!({ "id": id, "kind": "note", "rect": { "x": 0, "y": 0, "w": 8, "h": 5 }, "text": text })
}

/// These stores have no file beside them.
fn no_names(_: &Connection) -> crate::error::Result<()> {
    Ok(())
}

/// Connect the two and let them talk, until nobody has anything to say or `cut` messages have arrived.
/// Returns how many did.
fn meet(a: &mut Side, b: &mut Side, cut: usize) -> usize {
    let mut ways: [VecDeque<Vec<u8>>; 2] = Default::default();
    for (side, way) in [&mut *a, &mut *b].into_iter().zip(&mut ways) {
        let (talk, hello) =
            Talk::start_as(&side.conn, &side.link(), side.name, side.reads_health).unwrap();
        side.talk = Some(talk);
        way.push_back(hello);
    }
    let mut arrived = 0;
    loop {
        let mut quiet = true;
        for from in 0..2 {
            let Some(message) = ways[from].pop_front() else {
                continue;
            };
            quiet = false;
            if arrived == cut {
                return arrived;
            }
            arrived += 1;
            let to = match from {
                0 => &mut *b,
                _ => &mut *a,
            };
            let heard = to
                .talk
                .as_mut()
                .unwrap()
                .hear(&to.conn, &message, &mut no_names)
                .unwrap();
            ways[1 - from].extend(heard.answers);
        }
        if quiet {
            for (side, way) in [&mut *a, &mut *b].into_iter().zip(&mut ways) {
                way.extend(side.talk.as_mut().unwrap().more(&side.conn).unwrap());
            }
            if ways.iter().all(VecDeque::is_empty) {
                assert!(a.talk.as_ref().unwrap().is_settled());
                assert!(b.talk.as_ref().unwrap().is_settled());
                return arrived;
            }
        }
        assert!(arrived < 1000, "they never stop talking");
    }
}

fn sync(a: &mut Side, b: &mut Side) {
    meet(a, b, usize::MAX);
    assert_eq!(a.all(), b.all());
}

fn two() -> (Side, Side) {
    (Side::new("Laptop"), Side::new("Phone"))
}

/// A little later on the clock, so that a test can say what came first.
fn later() {
    std::thread::sleep(std::time::Duration::from_millis(3));
}

#[test]
fn what_each_has_is_on_both_afterwards() {
    let (mut a, mut b) = two();
    a.task("Water the ferns", Some("Garden"));
    a.run(
        "INSERT INTO project_milestones(project_name, label, due_date) VALUES ('Garden', 'spring', '2027-03-20');
         INSERT INTO task_stacks(title, kind) VALUES ('Seeds', 'in_order');
         UPDATE tasks SET milestone_id = 1, stack_id = 1, why = 'they droop';
         UPDATE projects SET size = 'quick';",
    );
    b.task("Call the plumber", None);
    a.save(json!([{ "id": "t", "kind": "timeline", "project": "Garden", "rect": { "x": 0, "y": 0, "w": 9, "h": 4 } }]));
    b.save(json!([note("n", "eggs")]));
    sync(&mut a, &mut b);
    assert_eq!(a.titles(), ["Call the plumber", "Water the ferns"]);
    assert_eq!(b.titles(), ["Call the plumber", "Water the ferns"]);
    assert_eq!(
        b.text(
            "SELECT t.why || '|' || t.project_name || '|' || m.label || '|' || s.title || '|' || p.size \
               FROM tasks t JOIN project_milestones m ON m.id = t.milestone_id \
               JOIN task_stacks s ON s.id = t.stack_id JOIN projects p ON p.name = t.project_name"
        ),
        "they droop|Garden|spring|Seeds|quick"
    );
    let project = |s: &Side| {
        s.board()["widgets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w["id"] == "t")
            .unwrap()["project"]
            .clone()
    };
    assert_eq!(project(&b), "Garden");
    assert!(
        entities_has(&b, "Garden"),
        "a project that came is one that PM knows by name"
    );
}

fn entities_has(side: &Side, name: &str) -> bool {
    crate::entities::resolve_project(&side.conn, name, false)
        .unwrap()
        .is_some()
}

/// Nothing is sent twice, and what came from there doesn't go back.
#[test]
fn when_nothing_changed_nothing_is_said() {
    let (mut a, mut b) = two();
    a.task("Water the ferns", None);
    sync(&mut a, &mut b);
    assert_eq!(meet(&mut a, &mut b, usize::MAX), 2, "two hellos");
    b.run("UPDATE tasks SET title = 'Water the fern'");
    // Two hellos, the change and its answer.
    assert_eq!(meet(&mut a, &mut b, usize::MAX), 4);
    assert_eq!(a.titles(), ["Water the fern"]);
}

#[test]
fn two_changes_to_one_task_both_stay() {
    let (mut a, mut b) = two();
    a.task("Water the ferns", None);
    sync(&mut a, &mut b);
    a.run("UPDATE tasks SET title = 'Water the fern'");
    b.run("UPDATE tasks SET deadline = '2027-02-01'");
    sync(&mut a, &mut b);
    assert_eq!(
        a.text("SELECT title || deadline FROM tasks"),
        "Water the fern2027-02-01"
    );
    assert_eq!(a.count("SELECT count(*) FROM sync_clashes"), 0);
}

#[test]
fn the_latest_wins_and_what_lost_is_kept_on_both() {
    for first_is_later in [true, false] {
        let (mut a, mut b) = two();
        a.task("Water the ferns", None);
        sync(&mut a, &mut b);
        let (one, two) = (
            "UPDATE tasks SET title = 'A'",
            "UPDATE tasks SET title = 'B'",
        );
        match first_is_later {
            true => {
                b.run(two);
                later();
                a.run(one);
            }
            false => {
                a.run(one);
                later();
                b.run(two);
            }
        }
        sync(&mut a, &mut b);
        let (wins, lost, by) = match first_is_later {
            true => ("A", "B", "Phone"),
            false => ("B", "A", "Laptop"),
        };
        assert_eq!(a.titles(), [wins]);
        for side in [&a, &b] {
            assert_eq!(
                side.list("SELECT field || kept || lost || lost_by FROM sync_clashes"),
                [format!("title\"{wins}\"\"{lost}\"{by}")]
            );
        }
        // Known by now, and not said again.
        a.run("UPDATE tasks SET title = 'C'");
        sync(&mut a, &mut b);
        assert_eq!(b.titles(), ["C"]);
        assert_eq!(b.count("SELECT count(*) FROM sync_clashes"), 1);
    }
}

#[test]
fn a_deleted_thing_is_deleted_on_both_unless_it_was_worked_on() {
    let (mut a, mut b) = two();
    for title in ["one", "two", "three"] {
        a.task(title, None);
    }
    sync(&mut a, &mut b);
    a.run("DELETE FROM tasks WHERE title <> 'three'");
    later();
    b.run("UPDATE tasks SET why = 'it matters' WHERE title = 'two'; UPDATE tasks SET ordinal = 9 WHERE title = 'one'");
    sync(&mut a, &mut b);
    assert_eq!(a.titles(), ["three", "two"]);
    assert_eq!(
        a.text("SELECT why FROM tasks WHERE title = 'two'"),
        "it matters"
    );

    // The other way round in time: the change came first, and still nobody knew of it.
    b.run("UPDATE tasks SET why = 'still' WHERE title = 'two'");
    later();
    a.run("DELETE FROM tasks WHERE title = 'two'");
    sync(&mut a, &mut b);
    assert_eq!(a.titles(), ["three", "two"]);
    assert_eq!(a.text("SELECT why FROM tasks WHERE title = 'two'"), "still");

    // Once both know of everything, a deletion is one.
    b.run("DELETE FROM tasks WHERE title = 'two'");
    sync(&mut a, &mut b);
    assert_eq!(a.titles(), ["three"]);
}

/// A clock that was put back must not make what is done later lose.
#[test]
fn what_is_done_later_wins_whatever_the_clocks_say() {
    let (mut a, mut b) = two();
    a.task("Water the ferns", None);
    a.run("UPDATE sync_marks SET at = '2031-01-01T00:00:00.000Z'");
    sync(&mut a, &mut b);
    b.run("UPDATE tasks SET title = 'Water the fern'");
    sync(&mut a, &mut b);
    assert_eq!(a.titles(), ["Water the fern"]);
    b.run("DELETE FROM tasks");
    sync(&mut a, &mut b);
    assert!(a.titles().is_empty());
}

#[test]
fn one_name_on_both_is_one_project() {
    let (mut a, mut b) = two();
    a.task("Dig", Some("Garden"));
    b.task("Sow", Some("Garden"));
    b.run("UPDATE projects SET size = 'large'");
    sync(&mut a, &mut b);
    assert_eq!(a.list("SELECT name FROM projects"), ["Garden"]);
    assert_eq!(
        a.count("SELECT count(*) FROM tasks WHERE project_name = 'Garden'"),
        2
    );
    assert_eq!(a.text("SELECT size FROM projects"), "large");
    a.run("UPDATE projects SET size = 'quick'");
    b.task("Water", Some("Garden"));
    sync(&mut a, &mut b);
    assert_eq!(b.text("SELECT size FROM projects"), "quick");
}

#[test]
fn a_renamed_project_is_renamed_there() {
    let (mut a, mut b) = two();
    a.task("Dig", Some("Garden"));
    b.save(json!([]));
    sync(&mut a, &mut b);
    b.save(json!([{ "id": "t", "kind": "tasklist", "project": "Garden", "rect": { "x": 0, "y": 0, "w": 9, "h": 4 } }]));
    sync(&mut a, &mut b);
    crate::projects::rename_project_satellites(&a.conn, "Garden", "Allotment").unwrap();
    b.task("Sow", Some("Garden"));
    sync(&mut a, &mut b);
    for side in [&a, &b] {
        assert_eq!(side.list("SELECT name FROM projects"), ["Allotment"]);
        assert_eq!(
            side.count("SELECT count(*) FROM tasks WHERE project_name = 'Allotment'"),
            2
        );
    }
}

/// The phone has no documents and can't know that a project's are on the laptop.
#[test]
fn a_project_with_documents_is_neither_renamed_nor_deleted_from_afar() {
    let (mut a, mut b) = two();
    a.task("Dig", Some("Garden"));
    sync(&mut a, &mut b);
    let tag = a.count("SELECT id FROM tags WHERE kind = 'project' AND name = 'Garden'");
    a.run("INSERT INTO documents(title, source_type, vault_path, content_hash, project) VALUES ('Plan', 'vault', 'plan.md', 'x', 'Garden')");
    a.conn
        .execute(
            "INSERT OR IGNORE INTO document_tags(document_id, tag_id) VALUES (last_insert_rowid(), ?1)",
            [tag],
        )
        .unwrap();
    assert!(crate::projects::has_members(&a.conn, "Garden").unwrap());
    b.rename("Garden", "Allotment");
    sync(&mut a, &mut b);
    assert_eq!(b.list("SELECT name FROM projects"), ["Garden"]);
    b.run("DELETE FROM projects");
    sync(&mut a, &mut b);
    assert_eq!(b.list("SELECT name FROM projects"), ["Garden"]);
}

/// One is made there under the name that another one got here: they are two, and stay two.
#[test]
fn two_projects_of_one_name_stay_two() {
    for swapped in [false, true] {
        let (mut a, mut b) = two();
        a.task("Dig", Some("Garden"));
        a.task("Sweep", Some("Yard"));
        sync(&mut a, &mut b);
        let (one, other) = if swapped { (&b, &a) } else { (&a, &b) };
        one.rename("Garden", "Home");
        other.task("Paint", Some("Home"));
        sync(&mut a, &mut b);
        assert_eq!(
            a.list("SELECT name FROM projects ORDER BY name"),
            ["Home", "Home 2", "Yard"]
        );

        // Both renamed to one name.
        a.rename("Home", "Flat");
        b.rename("Yard", "Flat");
        sync(&mut a, &mut b);
        assert_eq!(
            a.list("SELECT name FROM projects ORDER BY name"),
            ["Flat", "Flat 2", "Home 2"]
        );
        assert_eq!(a.count("SELECT count(DISTINCT project_name) FROM tasks"), 3);
    }
}

/// A folder is put into another one here, and that one into the first there.
#[test]
fn folders_put_into_each_other_lie_on_the_board() {
    let (mut a, mut b) = two();
    let folder = |id: &str, children: Value| json!({ "id": id, "kind": "folder", "rect": { "x": 0, "y": 0, "w": 3, "h": 3 }, "children": children });
    a.save(json!([
        folder("f", json!([])),
        folder("g", json!([note("n", "x")]))
    ]));
    sync(&mut a, &mut b);
    a.save(json!([folder(
        "f",
        json!([folder("g", json!([note("n", "x")]))])
    )]));
    b.save(json!([folder(
        "g",
        json!([note("n", "x"), folder("f", json!([]))])
    )]));
    sync(&mut a, &mut b);
    assert!(a.board().to_string().contains("\"n\""));
}

#[test]
fn a_deleted_project_takes_its_milestones_and_leaves_the_tasks() {
    let (mut a, mut b) = two();
    a.task("Dig", Some("Garden"));
    a.run("INSERT INTO project_milestones(project_name, label) VALUES ('Garden', 'spring')");
    sync(&mut a, &mut b);
    crate::projects::delete_project_satellites(&a.conn, "Garden").unwrap();
    sync(&mut a, &mut b);
    assert_eq!(b.count("SELECT count(*) FROM projects"), 0);
    assert_eq!(b.count("SELECT count(*) FROM project_milestones"), 0);
    assert_eq!(
        b.count("SELECT count(*) FROM tasks WHERE project_name IS NULL"),
        1
    );

    // A milestone that was made in it meanwhile brings it back.
    a.task("Sow", Some("Meadow"));
    sync(&mut a, &mut b);
    crate::projects::delete_project_satellites(&a.conn, "Meadow").unwrap();
    b.run("INSERT INTO project_milestones(project_name, label) VALUES ('Meadow', 'mown')");
    sync(&mut a, &mut b);
    assert_eq!(
        a.list("SELECT project_name || label FROM project_milestones"),
        ["Meadowmown"]
    );
}

// --- cards ------------------------------------------------------------------------------------------

#[test]
fn cards_meet_one_by_one_and_what_pm_does_not_know_stays() {
    let (mut a, mut b) = two();
    a.save(json!([note("a", "milk"), note("b", "eggs"), { "odd": true }]));
    sync(&mut a, &mut b);
    let mut moved = note("a", "milk");
    moved["rect"]["x"] = json!(20);
    moved["glow"] = json!({ "from": "a newer mod" });
    a.save(json!([moved, note("b", "eggs"), { "odd": true }]));
    b.save(json!([
        note("a", "oat milk"),
        note("b", "eggs"),
        note("c", "bread")
    ]));
    sync(&mut a, &mut b);
    let of = |side: &Side, id: &str| -> Value {
        let board = side.board();
        let all = board["widgets"].as_array().unwrap();
        all.iter().find(|w| w["id"] == id).cloned().unwrap()
    };
    for side in [&a, &b] {
        assert_eq!(of(side, "a")["text"], "oat milk");
        assert_eq!(of(side, "a")["rect"]["x"], 20);
        assert_eq!(of(side, "a")["glow"]["from"], "a newer mod");
        assert_eq!(of(side, "c")["text"], "bread");
    }
    assert!(a.board()["widgets"]
        .as_array()
        .unwrap()
        .contains(&json!({ "odd": true })));
    let revision = a.count("SELECT revision FROM mod_kv WHERE key = 'board'");
    assert!(revision > 2, "a page with the old board can't save over it");
}

#[test]
fn a_note_rewritten_on_both_is_two_notes() {
    let (mut a, mut b) = two();
    a.save(json!([note("a", "milk")]));
    sync(&mut a, &mut b);
    a.save(json!([note("a", "milk and eggs")]));
    later();
    b.save(json!([note("a", "milk and bread")]));
    sync(&mut a, &mut b);
    let board = a.board();
    let mut words: Vec<&str> = board["widgets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["text"].as_str().unwrap())
        .collect();
    words.sort_unstable();
    assert_eq!(words, ["milk and bread", "milk and eggs"]);
    assert_eq!(board["widgets"][0]["text"], "milk and bread");
    let rects: Vec<&Value> = board["widgets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| &w["rect"])
        .collect();
    assert_ne!(rects[0], rects[1], "side by side");
    assert_eq!(meet(&mut a, &mut b, usize::MAX), 2);
}

#[test]
fn folders_and_dates_keep_their_place_and_order() {
    let (mut a, mut b) = two();
    let folder = |children: Value| json!({ "id": "f", "kind": "folder", "rect": { "x": 0, "y": 0, "w": 3, "h": 3 }, "children": children });
    a.save(json!([
        note("n", "loose"),
        folder(json!([note("x", "1"), note("y", "2")]))
    ]));
    sync(&mut a, &mut b);
    // Filed in the folder here, and the folder turned round there.
    a.save(json!([folder(json!([
        note("x", "1"),
        note("y", "2"),
        note("n", "loose")
    ]))]));
    b.save(json!([
        note("n", "loose"),
        folder(json!([note("y", "2"), note("x", "1")]))
    ]));
    sync(&mut a, &mut b);
    let inside = |s: &Side| {
        s.board()["widgets"][0]["children"]
            .as_array()
            .unwrap()
            .len()
    };
    assert_eq!((inside(&a), inside(&b)), (3, 3));

    // Deleted here with what is in it, while a note was put in there.
    a.save(json!([]));
    let children = {
        let board = b.board();
        let mut all = board["widgets"][0]["children"].as_array().unwrap().clone();
        all.push(note("new", "3"));
        all
    };
    b.save(json!([folder(json!(children))]));
    sync(&mut a, &mut b);
    assert!(
        a.board().to_string().contains("\"new\""),
        "the new one is kept"
    );

    let timeline = |items: Value| json!({ "id": "t", "kind": "timeline", "rect": { "x": 9, "y": 0, "w": 9, "h": 4 }, "items": items });
    a.save(json!([timeline(
        json!([{ "id": "1", "date": "2027-05-01", "label": "book" }])
    )]));
    sync(&mut a, &mut b);
    b.save(json!([timeline(json!([{ "id": "1", "date": "2027-05-01", "label": "book" }, { "id": "2", "date": "2027-05-02", "label": "pack" }]))]));
    a.save(json!([timeline(
        json!([{ "id": "1", "date": "2027-05-03", "label": "book" }])
    )]));
    sync(&mut a, &mut b);
    assert_eq!(
        a.board()["widgets"][0]["items"],
        json!([{ "id": "1", "date": "2027-05-03", "label": "book" }, { "id": "2", "date": "2027-05-02", "label": "pack" }])
    );
}

/// Without the Pinboard the cards wait on the other device, and come when there is one.
#[test]
fn cards_wait_until_there_is_a_pinboard() {
    let (mut a, mut b) = two();
    b.run("DELETE FROM mods");
    a.save(json!([note("a", "milk")]));
    a.task("Dig", None);
    meet(&mut a, &mut b, usize::MAX);
    assert_eq!(b.titles(), ["Dig"]);
    assert_eq!(
        b.count("SELECT count(*) FROM sync_ids WHERE kind = 'card'"),
        0
    );
    crate::mods::api::test_support::insert_mod(
        &b.conn,
        &crate::mods::api::test_support::ModRow::signed("atlas.pinboard", "first", &["storage"]),
    );
    sync(&mut a, &mut b);
    assert_eq!(b.board()["widgets"][0]["text"], "milk");
}

// --- devices -----------------------------------------------------------------------------------------

/// A laptop that was brought back from a backup is told what it forgot, and deletes nothing.
#[test]
fn a_store_from_a_backup_catches_up() {
    let (mut a, mut b) = two();
    a.task("one", None);
    a.task("two", None);
    a.save(json!([note("n", "milk")]));
    sync(&mut a, &mut b);
    let copy = tempfile::tempdir().unwrap();
    let path = copy.path().join("pm.sqlite");
    a.conn
        .execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    a.run("UPDATE tasks SET title = 'one more' WHERE title = 'one'; DELETE FROM tasks WHERE title = 'two'");
    a.save(json!([note("n", "oat milk")]));
    a.task("three", None);
    sync(&mut a, &mut b);

    let conn = crate::db::open(&path, KEY).unwrap();
    conn.execute_batch("DELETE FROM link_me; DELETE FROM link_peers; DELETE FROM link_kinds;")
        .unwrap();
    let mut back = Side {
        _dir: copy,
        conn,
        name: "Laptop",
        reads_health: false,
        talk: None,
        over: None,
    };
    back.pair("two");
    b.pair("two");
    sync(&mut back, &mut b);
    assert_eq!(back.titles(), ["one more", "three"]);
    assert_eq!(back.board()["widgets"][0]["text"], "oat milk");
    assert_eq!(back.count("SELECT count(*) FROM sync_clashes"), 0);
}

#[test]
fn a_third_device_hears_it_from_the_one_in_the_middle() {
    let (mut a, mut b) = two();
    let mut c = Side::new("Tablet");
    c.pair("two");
    b.task("Water the ferns", None);
    sync(&mut a, &mut b);
    a.pair("two");
    sync(&mut a, &mut c);
    assert_eq!(c.titles(), ["Water the ferns"]);
    c.run("UPDATE tasks SET title = 'Water the fern'");
    sync(&mut a, &mut c);
    a.pair("one");
    sync(&mut a, &mut b);
    assert_eq!(b.titles(), ["Water the fern"]);
}

#[test]
fn an_older_device_gets_the_rest_once_it_is_newer() {
    let (mut a, mut b) = two();
    a.task("Dig", None);
    a.run("UPDATE tasks SET why = 'because'");
    let older = |mut hello: Value| {
        for (_, takes) in hello["takes"].as_object_mut().unwrap() {
            takes.as_array_mut().unwrap().retain(|f| f != "why");
        }
        hello["takes"].as_object_mut().unwrap().remove("clash");
        hello["new"] = json!("a field nobody here knows");
        serde_json::to_vec(&hello).unwrap()
    };
    let (mut a_talk, _) = Talk::start(&a.conn, &a.link(), "Laptop").unwrap();
    let (mut b_talk, hello) = Talk::start(&b.conn, &b.link(), "Phone").unwrap();
    let (_, a_hello) = Talk::start(&a.conn, &a.link(), "Laptop").unwrap();
    b_talk.hear(&b.conn, &a_hello, &mut no_names).unwrap();
    let part = a_talk
        .hear(
            &a.conn,
            &older(serde_json::from_slice(&hello).unwrap()),
            &mut no_names,
        )
        .unwrap();
    assert!(!String::from_utf8_lossy(&part.answers[0]).contains("because"));
    for answer in &part.answers {
        for took in b_talk.hear(&b.conn, answer, &mut no_names).unwrap().answers {
            a_talk.hear(&a.conn, &took, &mut no_names).unwrap();
        }
    }
    assert_eq!(b.titles(), ["Dig"]);
    sync(&mut a, &mut b);
    assert_eq!(b.text("SELECT why FROM tasks"), "because");
    assert!(
        b_talk
            .hear(&b.conn, br#"{"say":"something_new"}"#, &mut no_names)
            .is_ok(),
        "what a newer one says is passed over"
    );
}

/// What Health Connect says on the phone, read at `now`.
fn walked(side: &Side, now: i64, days: &[(&str, f64)], nights: &[&str]) {
    use crate::health::{store, Batch, DayFigure, Days, Figure, Kind, Record};
    let ever = Days {
        from: "2026-01-01".parse().unwrap(),
        to: "2027-12-31".parse().unwrap(),
    };
    let batch = Batch {
        records: nights
            .iter()
            .map(|day| {
                let start: chrono::DateTime<chrono::Utc> =
                    format!("{day}T01:00:00Z").parse().unwrap();
                serde_json::from_value::<Record>(json!({
                    "id": format!("night-{day}"),
                    "start": start.timestamp(),
                    "end": start.timestamp() + 7 * 3600,
                    "offset": 0,
                    "app": "Watch",
                    "changed": null,
                    "kind": "sleep",
                    "stages": [],
                    "nap": false,
                }))
                .unwrap()
            })
            .collect(),
        days: days
            .iter()
            .map(|(day, steps)| DayFigure {
                day: day.parse().unwrap(),
                figure: Figure::Steps,
                value: Some(*steps),
            })
            .collect(),
        gone: Vec::new(),
        whole_kinds: vec![(Kind::Sleep, ever)],
        whole_figures: vec![(Figure::Steps, ever)],
    };
    let tx = side.conn.unchecked_transaction().unwrap();
    let source = store::Source::only(store::SourceKind::HealthConnect);
    store::take_in(&tx, &source, &batch, now).unwrap();
    tx.commit().unwrap();
}

const WALKED: &str = "SELECT day || ' ' || figure || ' ' || value FROM health_days ORDER BY 1";
const SLEPT: &str = "SELECT ref FROM health_records ORDER BY ref";

#[test]
fn health_goes_from_the_phone_to_the_laptop() {
    let (mut phone, mut laptop) = two();
    phone.reads_health = true;
    let days = [("2026-11-30", 900.0), ("2026-12-01", 7000.0)];
    walked(&phone, 10, &days, &["2026-12-01", "2026-12-24"]);
    sync(&mut phone, &mut laptop);
    assert_eq!(laptop.list(WALKED), phone.list(WALKED));
    assert_eq!(laptop.list(SLEPT), ["night-2026-12-01", "night-2026-12-24"]);

    // What was taken away there goes here too, a whole month of it as well.
    walked(&phone, 20, &[("2026-12-01", 7100.0)], &["2026-12-01"]);
    sync(&mut phone, &mut laptop);
    assert_eq!(laptop.list(WALKED), ["2026-12-01 steps 7100.0"]);
    assert_eq!(laptop.list(SLEPT), ["night-2026-12-01"]);
}

#[test]
fn only_months_that_differ_are_sent() {
    let (mut phone, mut laptop) = two();
    phone.reads_health = true;
    walked(
        &phone,
        10,
        &[("2026-11-30", 900.0), ("2026-12-01", 7000.0)],
        &[],
    );
    sync(&mut phone, &mut laptop);
    let quiet = meet(&mut phone, &mut laptop, usize::MAX);
    // Read again, and one day is new: what there is, what is wanted of it, and that month.
    let days = [("2026-11-30", 900.0), ("2026-12-01", 7200.0)];
    walked(&phone, 20, &days, &[]);
    assert_eq!(meet(&mut phone, &mut laptop, usize::MAX), quiet + 2);
    assert_eq!(laptop.list(WALKED), phone.list(WALKED));
}

#[test]
fn a_laptop_that_does_not_want_health_gets_none() {
    let (mut phone, mut laptop) = two();
    phone.reads_health = true;
    crate::db::set_setting(&laptop.conn, talk::TAKES_HEALTH, "false").unwrap();
    walked(&phone, 10, &[("2026-12-01", 7000.0)], &["2026-12-01"]);
    sync(&mut phone, &mut laptop);
    assert!(laptop.list(WALKED).is_empty() && laptop.list(SLEPT).is_empty());
}

/// What `from` says of the voice it knows, if it says anything, and whether `to` listens to that.
fn voice_goes(from: &mut Side, to: &mut Side, home: &std::path::Path) -> Option<bool> {
    let message = from.talk.as_mut().unwrap().voice(home).unwrap()?;
    let talk = to.talk.as_mut().unwrap();
    let heard = talk.hear(&to.conn, &message, &mut no_names).unwrap();
    Some(heard.voice.is_some_and(|(_, name)| name == from.name))
}

#[test]
fn a_voice_goes_over_only_where_both_want_it() {
    crate::secrets::pretend_keychain();
    let home = tempfile::tempdir().unwrap();
    crate::voice_profile::keep(home.path(), &voice::tests::read(0, 5)).unwrap();
    let (mut a, mut b) = two();
    let wants = |side: &Side, on| crate::db::set_bool(&side.conn, voice::SHARES, on).unwrap();
    meet(&mut a, &mut b, usize::MAX);
    assert_eq!(
        voice_goes(&mut a, &mut b, home.path()),
        None,
        "off at first"
    );
    wants(&a, true);
    meet(&mut a, &mut b, usize::MAX);
    assert_eq!(
        voice_goes(&mut a, &mut b, home.path()),
        None,
        "not on there"
    );
    wants(&b, true);
    meet(&mut a, &mut b, usize::MAX);
    assert_eq!(voice_goes(&mut a, &mut b, home.path()), Some(true));
    assert_eq!(
        voice_goes(&mut a, &mut b, home.path()),
        None,
        "once is enough"
    );

    // It was turned off there, and this side hasn't heard of that yet.
    meet(&mut a, &mut b, usize::MAX);
    wants(&b, false);
    assert!(!b.talk.as_mut().unwrap().more(&b.conn).unwrap().is_empty());
    assert_eq!(voice_goes(&mut a, &mut b, home.path()), Some(false));
}

/// The next phone is asked anew whether it's to know the voice.
#[test]
fn with_the_last_link_the_wish_for_one_voice_goes() {
    let side = Side::new("Laptop");
    side.run("INSERT INTO link_peers(link, peer, name, paired_at) VALUES ('two', '{}', '', '')");
    crate::db::set_bool(&side.conn, voice::SHARES, true).unwrap();
    let on = || crate::db::get_bool(&side.conn, voice::SHARES, false).unwrap();
    keep::forget(&side.conn, "two").unwrap();
    assert!(on());
    keep::forget(&side.conn, "one").unwrap();
    assert!(!on());
}

#[test]
fn what_makes_no_sense_changes_nothing_and_the_rest_arrives() {
    let (mut a, mut b) = two();
    sync(&mut a, &mut b);
    let (mut talk, _) = Talk::start(&b.conn, &b.link(), "Phone").unwrap();
    assert!(talk.hear(&b.conn, b"{", &mut no_names).is_err());
    let (_, hello) = Talk::start(&a.conn, &a.link(), "Laptop").unwrap();
    let thing = |uid: &str, title: Value, status: &str, at: &str| {
        json!({ "kind": "task", "uid": uid, "at": at, "whole": true, "fields": {
            "title": { "at": at, "value": title }, "status": { "at": at, "value": status },
            "no_such_column); DROP TABLE tasks; --": { "at": at, "value": 1 } } })
    };
    let now = "2027-01-01T10:00:00.000Z";
    let part = json!({ "say": "part", "round": 1, "first": [], "upto": { "turn": 3, "kinds": ["task"] }, "things": [
        thing("1", json!("an odd status"), "dancing", now),
        thing("2", json!({ "a": "list" }), "todo", now),
        thing("3", json!("an odd time"), "todo", "tomorrow"),
        { "kind": "spaceship", "uid": "4", "at": now, "whole": true },
        thing("5", json!("good"), "todo", now),
    ]});
    let part = serde_json::to_vec(&part).unwrap();
    assert!(
        talk.hear(&b.conn, &part, &mut no_names).is_err(),
        "before a hello"
    );
    talk.hear(&b.conn, &hello, &mut no_names).unwrap();
    assert_eq!(
        talk.hear(&b.conn, &part, &mut no_names)
            .unwrap()
            .answers
            .len(),
        1
    );
    assert_eq!(b.titles(), ["good"]);
}

// --- anything, in any order ---------------------------------------------------------------------------

/// Small and the same on every run.
struct Dice(u64);

impl Dice {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as usize % n.max(1)
    }
    fn pick(&mut self, all: &[String]) -> Option<String> {
        (!all.is_empty()).then(|| all[self.below(all.len())].clone())
    }
}

fn something(side: &Side, dice: &mut Dice, n: usize) {
    let c = &side.conn;
    let word = format!("{}{n}", side.name);
    let task = dice.pick(&side.list("SELECT CAST(id AS TEXT) FROM tasks"));
    let project = dice.pick(&side.list("SELECT name FROM projects"));
    let cards = |f: &dyn Fn(&mut Vec<Value>)| {
        let mut all = cards::Board::load(c)
            .unwrap()
            .map(|_| side.board()["widgets"].as_array().unwrap().clone())
            .unwrap_or_default();
        f(&mut all);
        side.save(json!(all));
    };
    let any = dice.below(1000);
    match dice.below(18) {
        0 | 1 => {
            side.task(&word, project.as_deref());
        }
        2 => {
            side.task(&word, Some(["Garden", "Boat", "House"][any % 3]));
        }
        3 | 4 => {
            if let Some(id) = task {
                c.execute(
                    "UPDATE tasks SET title = ?2 WHERE id = ?1",
                    params![id, word],
                )
                .unwrap();
            }
        }
        5 => {
            if let Some(id) = task {
                tasks::change_status(c, id.parse().unwrap(), ["todo", "doing", "done"][any % 3])
                    .unwrap();
            }
        }
        6 => {
            if let Some(id) = task {
                tasks::remove(c, id.parse().unwrap()).unwrap();
            }
        }
        7 => {
            c.execute("UPDATE tasks SET ordinal = id % ?1", [any as i64 % 7 + 1])
                .unwrap();
        }
        8 => {
            if let Some(name) = project {
                c.execute(
                    "INSERT INTO project_milestones(project_name, label) VALUES (?1, ?2)",
                    params![name, word],
                )
                .unwrap();
                c.execute(
                    "UPDATE tasks SET milestone_id = last_insert_rowid() WHERE id = ?1",
                    [task],
                )
                .unwrap();
            }
        }
        9 => {
            if let Some(name) = project.filter(|_| any.is_multiple_of(3)) {
                crate::projects::delete_project_satellites(c, &name).unwrap();
            }
        }
        10 => {
            if let Some(name) = project {
                let free = side
                    .list("SELECT name FROM projects")
                    .iter()
                    .all(|n| *n != word);
                if free {
                    if let Ok(Some(entity)) = crate::entities::resolve_project(c, &name, false) {
                        crate::entities::rename_entity(c, entity, &word).unwrap();
                    }
                    crate::projects::rename_project_satellites(c, &name, &word).unwrap();
                }
            }
        }
        11 => {
            c.execute("INSERT INTO task_stacks(title) VALUES (?1)", [&word])
                .unwrap();
            c.execute(
                "UPDATE tasks SET stack_id = last_insert_rowid() WHERE id % 2 = 0",
                [],
            )
            .unwrap();
        }
        12 => {
            c.execute(
                "DELETE FROM task_stacks WHERE id = (SELECT min(id) FROM task_stacks)",
                [],
            )
            .unwrap();
        }
        13 => cards(&|all| {
            let mut card = note(&word, &word);
            if any.is_multiple_of(3) {
                card = json!({ "id": word, "kind": "folder", "rect": { "x": 1, "y": 1, "w": 3, "h": 3 }, "children": [] });
            }
            match all.iter_mut().find(|w| w["kind"] == "folder") {
                Some(folder) if any.is_multiple_of(2) && card["kind"] == "note" => {
                    folder["children"].as_array_mut().unwrap().push(card)
                }
                _ => all.push(card),
            }
        }),
        14 => cards(&|all| {
            let len = all.len().max(1);
            if let Some(card) = all.get_mut(any % len) {
                match card["kind"] == "note" {
                    true => card["text"] = json!(word),
                    false => card["title"] = json!(word),
                }
                card["rect"]["x"] = json!(any % 30);
            }
        }),
        // To a name that another one may have, here or there.
        15 => {
            let new = ["Garden", "Boat", "House"][any % 3];
            let free = !side
                .list("SELECT name FROM projects UNION SELECT alias FROM entity_aliases")
                .contains(&new.to_owned());
            if let Some(name) = project.filter(|_| free) {
                side.rename(&name, new);
            }
        }
        // One folder into another.
        16 => cards(&|all| {
            let folder = |w: &Value| w["kind"] == "folder";
            if all.iter().filter(|w| folder(w)).count() > 1 {
                let one = all.remove(all.iter().position(folder).unwrap());
                let other = all.iter_mut().rfind(|w| folder(w)).unwrap();
                other["children"].as_array_mut().unwrap().push(one);
            }
        }),
        _ => cards(&|all| {
            if all.is_empty() {
                return;
            }
            let card = all.remove(any % all.len());
            // Deleted, or filed in a folder.
            if any.is_multiple_of(2) && card["kind"] == "note" {
                if let Some(folder) = all.iter_mut().find(|w| w["kind"] == "folder") {
                    folder["children"].as_array_mut().unwrap().push(card);
                }
            }
        }),
    }
}

/// Two devices on which anything happens, and a connection that is cut at any message: whenever they have
/// met in full, both have the same.
#[test]
fn whatever_happens_both_end_up_the_same() {
    // More with PM_LINK_SEEDS=from..to.
    let some = std::env::var("PM_LINK_SEEDS").ok();
    let some = some.as_deref().and_then(|s| s.split_once(".."));
    let (from, to) = some.unwrap_or(("1", "25"));
    for seed in from.parse::<u64>().unwrap()..=to.parse().unwrap() {
        let (mut a, mut b) = two();
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        for round in 0..12 {
            for n in 0..dice.below(8) {
                let side = if dice.below(2) == 0 { &a } else { &b };
                something(side, &mut dice, round * 100 + n);
            }
            let cut = dice.below(9);
            meet(&mut a, &mut b, cut);
        }
        meet(&mut a, &mut b, usize::MAX);
        let (left, right) = (a.all(), b.all());
        if left != right {
            let (left, right) = (left.as_object().unwrap(), right.as_object().unwrap());
            for (key, value) in left {
                if right.get(key) != Some(value) {
                    println!("{key}\n  a {value}\n  b {:?}", right.get(key));
                }
            }
            for key in right.keys().filter(|k| !left.contains_key(*k)) {
                println!("only in b: {key}");
            }
            panic!("seed {seed}");
        }
        for side in [&a, &b] {
            let broken = side.count("SELECT count(*) FROM pragma_foreign_key_check");
            assert_eq!(broken, 0, "seed {seed}");
        }
    }
}

fn no_link(side: &Side) -> bool {
    side.count(
        "SELECT (SELECT count(*) FROM link_peers) + (SELECT count(*) FROM link_me) \
              + (SELECT count(*) FROM link_kinds) + (SELECT count(*) FROM link_asks)",
    ) == 0
}

#[test]
fn a_removed_phone_gives_back_what_it_has_from_the_laptop() {
    let (mut a, mut b) = two();
    a.task("Water the ferns", Some("Garden"));
    b.task("Ring the bakery", None);
    a.save(json!([note("n", "milk")]));
    sync(&mut a, &mut b);
    // Written on the phone since, and nobody else has it.
    b.task("Only here", None);
    b.run("UPDATE tasks SET title = 'Ring the baker' WHERE title = 'Ring the bakery'");

    let changed = leave::give_back(&b.conn, "one", &mut no_names).unwrap();
    assert!(changed.tasks && changed.projects && changed.board);
    assert_eq!(b.titles(), ["Only here", "Ring the baker"]);
    assert_eq!(b.board()["widgets"], json!([]));
    assert!(!entities_has(&b, "Garden"));
    assert!(no_link(&b));
    assert_eq!(a.titles(), ["Ring the bakery", "Water the ferns"]);

    // Linked anew, the laptop loses nothing by it, and the phone has everything again.
    a.pair("two");
    b.pair("two");
    sync(&mut a, &mut b);
    assert_eq!(
        a.titles(),
        ["Only here", "Ring the baker", "Water the ferns"]
    );
    assert_eq!(a.board()["widgets"][0]["text"], "milk");
}

#[test]
fn a_phone_with_another_laptop_keeps_everything() {
    let (mut a, mut b) = two();
    a.task("Water the ferns", None);
    sync(&mut a, &mut b);
    b.run("INSERT INTO link_peers(link, peer, name, paired_at) VALUES ('two', '{}', '', '')");
    let changed = leave::give_back(&b.conn, "one", &mut no_names).unwrap();
    assert!(!changed.tasks);
    assert_eq!(b.titles(), ["Water the ferns"]);
    assert_eq!(b.link(), "two");
}

#[test]
fn a_new_device_is_named_to_those_that_were_there() {
    let (mut a, mut b) = two();
    let mut c = Side::new("Tablet");
    let peer = json!({
        "peer": {
            "link": vec![0u8; 16], "key": vec![0u8; 32], "host": true,
            "relay": null, "check_number": "104 812",
        },
        "agreed": true,
    });
    sync(&mut a, &mut b);
    a.conn
        .execute("UPDATE link_peers SET peer = ?1", [peer.to_string()])
        .unwrap();
    assert_eq!(
        keep::rows(&a.conn).unwrap().len(),
        1,
        "a peer as it is kept"
    );
    a.run("UPDATE link_peers SET link = 'kept'");
    a.conn
        .execute(
            "INSERT INTO link_peers(link, peer, name, paired_at) VALUES ('new', '{}', '', '')",
            [],
        )
        .unwrap();
    c.pair("new");
    a.over = Some("new");
    sync(&mut a, &mut c);
    assert_eq!(keep::news(&a.conn, "kept").unwrap(), ["Tablet"]);
    b.pair("kept");
    a.over = Some("kept");
    sync(&mut a, &mut b);
    assert!(keep::news(&a.conn, "kept").unwrap().is_empty());
    let told = keep::joined_there(&b.conn).unwrap();
    assert_eq!((&*told[0].name, &*told[0].with), ("Tablet", "Laptop"));
    assert!(keep::joined_there(&c.conn).unwrap().is_empty());
}
