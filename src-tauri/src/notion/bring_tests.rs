// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whole runs, with an invented Notion and a desk that keeps the texts. That PM's own code writes such a
//! document with its dates is tested where it lives (`ingest/edit.rs`).

use std::cell::{Cell, RefCell};

use serde_json::json;

use super::super::api::{Answer, Sink};
use super::super::list::look;
use super::*;
use crate::ingest::edit::written_source_id;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const MADE: &str = "2026-01-02T10:00:00.000Z";

fn id(n: u32) -> PageId {
    PageId::read(&format!("{n:032x}")).unwrap()
}

fn rich(text: &str) -> Value {
    json!([{ "type": "text", "plain_text": text, "annotations": {}, "href": null }])
}

/// An invented Notion. What is asked for and isn't there is "not found".
#[derive(Default)]
struct Notion {
    pages: BTreeMap<PageId, Value>,
    /// Database, its data source, and the source's columns.
    databases: BTreeMap<PageId, Value>,
    sources: BTreeMap<PageId, Value>,
    rows: BTreeMap<PageId, Vec<PageId>>,
    inside: HashMap<PageId, Vec<Value>>,
    files: HashMap<String, Vec<u8>>,
    /// Pages that Notion's list leaves out.
    unlisted: HashSet<PageId>,
    /// The most rows one question gives, before "incomplete".
    window: Option<usize>,
    asked: RefCell<Vec<String>>,
    /// After how many questions Notion can't be reached any more, or Stop is pressed.
    dies_after: Cell<Option<usize>>,
    stop_after: Cell<Option<usize>>,
}

impl Notion {
    fn page(&mut self, n: u32, title: &str, parent: Value, blocks: Vec<Value>) {
        self.put(
            n,
            parent,
            json!({ "title": { "id": "title", "type": "title", "title": rich(title) } }),
            blocks,
        );
    }

    fn put(&mut self, n: u32, parent: Value, properties: Value, blocks: Vec<Value>) {
        let page = json!({ "object": "page", "id": id(n).as_str(), "parent": parent, "properties": properties,
            "created_time": MADE, "last_edited_time": "2026-02-01T10:00:00.000Z" });
        self.pages.insert(id(n), page);
        self.inside.insert(id(n), blocks);
    }

    fn edit(&mut self, n: u32, blocks: Vec<Value>, at: &str) {
        self.pages.get_mut(&id(n)).unwrap()["last_edited_time"] = json!(at);
        self.inside.insert(id(n), blocks);
    }

    /// A database `n` whose data source is `n + 1`.
    fn database(&mut self, n: u32, title: &str, parent: Value, columns: Value) {
        self.databases.insert(
            id(n),
            json!({ "object": "database", "id": id(n).as_str(), "title": rich(title), "parent": parent,
                "description": rich("What we have"), "created_time": MADE, "last_edited_time": MADE,
                "data_sources": [{ "id": id(n + 1).as_str(), "name": title }] }),
        );
        self.sources.insert(
            id(n + 1),
            json!({ "object": "data_source", "id": id(n + 1).as_str(), "title": rich(title),
                "parent": { "type": "database_id", "database_id": id(n).as_str() },
                "database_parent": parent, "properties": columns,
                "created_time": MADE, "last_edited_time": MADE }),
        );
    }

    fn row(&mut self, n: u32, database: u32, title: &str, more: Value, blocks: Vec<Value>) {
        let mut properties = more;
        properties["Name"] = json!({ "id": "title", "type": "title", "title": rich(title) });
        let parent = json!({ "type": "data_source_id", "data_source_id": id(database + 1).as_str(),
            "database_id": id(database).as_str() });
        self.put(n, parent, properties, blocks);
        let made = format!("2026-01-02T10:{:02}:00.000Z", n % 60);
        self.pages.get_mut(&id(n)).unwrap()["created_time"] = json!(made);
        self.rows.entry(id(database + 1)).or_default().push(id(n));
    }

    /// Two to an answer, so that every list has a second page.
    fn list(all: &[Value], from: &Option<String>) -> Value {
        let at: usize = from.as_ref().map_or(0, |from| from.parse().unwrap());
        let next = (at + 2 < all.len()).then(|| (at + 2).to_string());
        let some: Vec<&Value> = all.iter().skip(at).take(2).collect();
        json!({ "object": "list", "results": some, "next_cursor": next, "has_more": next.is_some() })
    }
}

impl Source for Notion {
    fn ask(&self, ask: &Ask) -> Answer<Value> {
        let mut asked = self.asked.borrow_mut();
        asked.push(format!("{ask:?}"));
        if self.dies_after.get().is_some_and(|n| asked.len() > n) {
            return Err(Fault::Unreachable);
        }
        let found = |value: Option<&Value>| value.cloned().ok_or(Fault::NotFound);
        match ask {
            Ask::Me => Ok(json!({ "object": "user" })),
            Ask::Search { from } => {
                let pages = self
                    .pages
                    .iter()
                    .filter(|(id, _)| !self.unlisted.contains(id));
                let all: Vec<Value> = pages
                    .map(|(_, p)| p.clone())
                    .chain(self.sources.values().cloned())
                    .collect();
                Ok(Notion::list(&all, from))
            }
            Ask::Page(id) => found(self.pages.get(id)),
            Ask::Inside { block, from } => match self.inside.get(block) {
                Some(all) => Ok(Notion::list(all, from)),
                None => Err(Fault::NotFound),
            },
            Ask::Database(id) => found(self.databases.get(id)),
            Ask::DataSource(id) => found(self.sources.get(id)),
            Ask::Rows {
                source,
                since,
                from,
            } => {
                let rows = self.rows.get(source).cloned().unwrap_or_default();
                let all = rows.iter().map(|id| self.pages[id].clone()).filter(|row| {
                    since
                        .as_ref()
                        .is_none_or(|since| row["created_time"].as_str().unwrap() >= since.as_str())
                });
                let all: Vec<Value> = all.collect();
                let most = self.window.unwrap_or(all.len()).min(all.len());
                let mut answer = Notion::list(&all[..most], from);
                let state = if most < all.len() {
                    "incomplete"
                } else {
                    "complete"
                };
                answer["request_status"] = json!({ "type": state });
                Ok(answer)
            }
            Ask::Property { .. } => {
                Ok(json!({ "results": (0..30).map(|n| json!({ "type": "people",
                "people": { "name": format!("tag{n}") } })).collect::<Vec<_>>(), "next_cursor": null }))
            }
            Ask::Block(_) => Err(Fault::NotFound),
        }
    }

    fn fetch(&self, url: &str, sink: &mut dyn Sink) -> Answer<bool> {
        let bytes = self.files.get(url).ok_or(Fault::Odd(403))?;
        sink.take(bytes).map_err(|_| Fault::Odd(0))
    }

    fn stopped(&self) -> bool {
        self.stop_after
            .get()
            .is_some_and(|n| self.asked.borrow().len() > n)
    }
}

/// PM's documents, as rows of the real table with their texts beside them.
struct Texts<'a> {
    state: &'a AppState,
    texts: HashMap<i64, String>,
    changed: usize,
    /// A title PM won't make a document of.
    refuses: &'static str,
}

impl Texts<'_> {
    fn row(&self, title: &str) -> i64 {
        let conn = self.state.conn().unwrap();
        conn.query_row("SELECT id FROM documents WHERE title = ?1", [title], |r| {
            r.get(0)
        })
        .unwrap_or_else(|_| panic!("no document {title}"))
    }
    fn text(&self, title: &str) -> &str {
        &self.texts[&self.row(title)]
    }
    fn titles(&self) -> Vec<String> {
        let conn = self.state.conn().unwrap();
        let mut all = conn
            .prepare("SELECT title FROM documents ORDER BY id")
            .unwrap();
        let all = all.query_map([], |r| r.get(0)).unwrap();
        all.map(std::result::Result::unwrap).collect()
    }
    fn delete(&mut self, title: &str) {
        let row = self.row(title);
        self.state
            .conn()
            .unwrap()
            .execute("DELETE FROM documents WHERE id = ?1", [row])
            .unwrap();
        self.texts.remove(&row);
    }
}

impl Desk for Texts<'_> {
    fn create(&mut self, a: &Arrival) -> Step<()> {
        if a.title == self.refuses {
            return Err(Stop::This("No.".into()));
        }
        let conn = self.state.conn().unwrap();
        let source = written_source_id(&a.uuid);
        conn.execute(
            "INSERT INTO documents(title, vault_path, content_hash, source_id) VALUES (?1, ?2, ?2, ?2)",
            [a.title, &source],
        )
        .unwrap();
        self.texts
            .insert(conn.last_insert_rowid(), a.text.to_string());
        Ok(())
    }
    fn change(&mut self, c: &Change) -> Step<()> {
        assert_eq!(
            c.base,
            hash_of(&self.texts[&c.id]),
            "a change is made on what is there"
        );
        if let Some(title) = c.title {
            let conn = self.state.conn().unwrap();
            conn.execute(
                "UPDATE documents SET title = ?2 WHERE id = ?1",
                rusqlite::params![c.id, title],
            )
            .unwrap();
        }
        self.texts.insert(c.id, c.text.to_string());
        self.changed += 1;
        Ok(())
    }
    fn read(&mut self, id: i64) -> Result<Option<String>> {
        Ok(self.texts.get(&id).cloned())
    }
    fn picture(&mut self, bytes: &[u8]) -> Result<Option<String>> {
        Ok(bytes.starts_with(b"PNG").then(|| "0a.png".to_string()))
    }
}

struct Place {
    dir: tempfile::TempDir,
    state: AppState,
}

impl Place {
    fn new() -> Place {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), KEY);
        Place { dir, state }
    }
    fn desk(&self) -> Texts<'_> {
        Texts {
            state: &self.state,
            texts: HashMap::new(),
            changed: 0,
            refuses: "none",
        }
    }
    fn files(&self) -> PathBuf {
        self.dir.path().join("files")
    }

    fn bring(
        &self,
        notion: &Notion,
        desk: &mut Texts,
        roots: &[u32],
        again: bool,
    ) -> (Step<()>, Progress) {
        notion.asked.borrow_mut().clear();
        let dies = notion.dies_after.take();
        let stops = notion.stop_after.take();
        let shared = look(notion, &mut |_| {}).unwrap();
        notion.asked.borrow_mut().clear();
        notion.dies_after.set(dies);
        notion.stop_after.set(stops);
        let wanted = Wanted {
            roots: roots.iter().map(|n| id(*n)).collect(),
            shared,
            folder: Some(self.files()),
            again,
        };
        let mut tell = |_: &Progress| {};
        let mut run = Run::new(&self.state, notion, desk, &mut tell, wanted).unwrap();
        let ended = run.go();
        (ended, run.progress)
    }

    fn all(&self, notion: &Notion, desk: &mut Texts, roots: &[u32]) -> Progress {
        let (ended, progress) = self.bring(notion, desk, roots, false);
        ended.unwrap();
        assert_eq!(
            progress.done, progress.known,
            "what was counted was looked at"
        );
        progress
    }

    fn link(&self, n: u32) -> String {
        let e = record::of(&self.state.conn().unwrap(), &id(n))
            .unwrap()
            .unwrap();
        link_to_written(&e.doc)
    }
}

fn top() -> Value {
    json!({ "type": "workspace", "workspace": true })
}

fn under(n: u32) -> Value {
    json!({ "type": "page_id", "page_id": id(n).as_str() })
}

fn says(text: &str) -> Value {
    json!({ "object": "block", "id": id(900).as_str(), "type": "paragraph", "has_children": false,
        "paragraph": { "rich_text": rich(text) } })
}

fn leads_to(n: u32, text: &str) -> Value {
    let mut block = says(text);
    block["paragraph"]["rich_text"][0]["href"] = json!(format!("/{}", id(n)));
    block["paragraph"]["rich_text"][0]["text"] =
        json!({ "link": { "url": format!("/{}", id(n)) } });
    block
}

fn holds(n: u32, kind: &str, title: &str, parent: Value) -> Value {
    json!({ "object": "block", "id": id(n).as_str(), "type": kind, "has_children": true, "parent": parent,
        kind: { "title": title } })
}

fn file(kind: &str, name: &str, url: &str) -> Value {
    json!({ "object": "block", "id": id(901).as_str(), "type": kind, "has_children": false,
        kind: { "type": "file", "name": name, "caption": [], "file": { "url": url } } })
}

/// A trip with a page in it, a list of gear beside that, and something else at the top.
fn a_trip() -> Notion {
    let mut n = Notion::default();
    n.page(
        1,
        "Trip",
        top(),
        vec![
            says("We go."),
            leads_to(2, "the map"),
            holds(2, "child_page", "Map", under(1)),
            holds(10, "child_database", "Gear", under(1)),
            leads_to(5, "the other one"),
        ],
    );
    n.page(
        2,
        "Map",
        under(1),
        vec![says("North is up."), leads_to(1, "back")],
    );
    n.page(
        5,
        "Other",
        top(),
        vec![says("Nothing to do with it."), leads_to(2, "a map")],
    );
    n.database(
        10,
        "Gear",
        under(1),
        json!({
            "Name": { "type": "title", "title": {} },
            "Weight": { "type": "number", "number": { "format": "number" } },
        }),
    );
    let weight = |n: f64| json!({ "Weight": { "id": "w", "type": "number", "number": n } });
    n.row(21, 10, "Tent", weight(2.5), vec![says("Smells of smoke.")]);
    n.row(22, 10, "Rope", weight(1.0), vec![]);
    n.row(23, 10, "Stove", weight(0.5), vec![]);
    n
}

#[test]
fn what_is_ticked_comes_with_all_in_it_and_nothing_else() {
    let place = Place::new();
    let (notion, mut desk) = (a_trip(), place.desk());
    let progress = place.all(&notion, &mut desk, &[1]);
    assert_eq!(desk.titles(), ["Trip", "Map", "Tent", "Gear"]);
    assert_eq!((progress.added, progress.inside), (4, 2));
    assert!(progress.failed.is_empty() && progress.missed.is_empty());

    let other = id(5).at_notion();
    assert_eq!(
        desk.text("Trip"),
        format!(
            "*From Notion. Made on 02-01-2026, last changed on 01-02-2026.*\n\nWe go.\n\n[the map]({map})\n\n\
             - [Map]({map})\n- [Gear]({gear})\n\n[the other one]({other})",
            map = place.link(2),
            gear = place.link(10),
        )
    );
    assert!(
        desk.text("Map").starts_with("*From Notion, in Trip."),
        "{}",
        desk.text("Map")
    );
    assert!(desk
        .text("Map")
        .ends_with(&format!("[back]({})", place.link(1))));
    assert_eq!(
        desk.text("Gear"),
        format!(
            "*From Notion, in Trip. Made on 02-01-2026, last changed on 02-01-2026.*\n\nWhat we have\n\n\
             | Name | Weight |\n| --- | --- |\n| [Tent]({}) | 2.5 |\n| Rope | 1 |\n| Stove | 0.5 |",
            place.link(21)
        )
    );
    assert_eq!(
        desk.text("Tent"),
        "*From Notion, in Trip › Gear. Made on 02-01-2026, last changed on 01-02-2026.*\n\n\
         - **Weight**: 2.5\n\nSmells of smoke."
    );
}

#[test]
fn a_second_run_reads_only_what_changed() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    place.all(&notion, &mut desk, &[1]);
    let progress = place.all(&notion, &mut desk, &[1]);
    assert_eq!((progress.added, progress.updated, progress.same), (0, 0, 4));
    assert_eq!(desk.changed, 0);
    let asked = notion.asked.borrow().join("\n");
    assert!(!asked.contains("Inside"), "no page is read again: {asked}");

    notion.edit(2, vec![says("South is up.")], "2026-03-01T10:00:00.000Z");
    let progress = place.all(&notion, &mut desk, &[1]);
    assert_eq!((progress.updated, progress.same), (1, 3));
    assert!(desk.text("Map").ends_with("South is up."));
}

#[test]
fn a_document_the_person_changed_is_left_and_named() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    place.all(&notion, &mut desk, &[1]);
    let map = desk.row("Map");
    desk.texts.insert(map, "Mine".into());
    notion.edit(2, vec![says("South is up.")], "2026-03-01T10:00:00.000Z");
    let progress = place.all(&notion, &mut desk, &[1]);
    assert_eq!(desk.text("Map"), "Mine");
    assert_eq!(progress.kept.len(), 1);
    assert_eq!(progress.kept[0].title, "Map");
}

#[test]
fn a_deleted_document_stays_deleted_unless_it_is_asked_for() {
    let place = Place::new();
    let (notion, mut desk) = (a_trip(), place.desk());
    place.all(&notion, &mut desk, &[1]);
    desk.delete("Map");
    let progress = place.all(&notion, &mut desk, &[1]);
    assert_eq!((progress.deleted, progress.added), (1, 0));
    let before = place.link(2);
    let (ended, progress) = place.bring(&notion, &mut desk, &[1], true);
    ended.unwrap();
    assert_eq!(progress.added, 1);
    assert_eq!(place.link(2), before, "links to it work again");
    assert!(desk.text("Map").contains("North is up."));
}

#[test]
fn a_run_that_was_cut_off_goes_on_where_it_was() {
    let whole = {
        let place = Place::new();
        let (notion, mut desk) = (a_trip(), place.desk());
        place.all(&notion, &mut desk, &[1]);
        let asked = notion.asked.borrow().len();
        (desk.titles().len(), asked)
    };
    for n in 0..whole.1 {
        for press in [false, true] {
            let place = Place::new();
            let (notion, mut desk) = (a_trip(), place.desk());
            if press {
                &notion.stop_after
            } else {
                &notion.dies_after
            }
            .set(Some(n));
            let (ended, _) = place.bring(&notion, &mut desk, &[1], false);
            match ended {
                Err(Stop::Pressed) => assert!(press),
                Err(Stop::All(_)) => assert!(!press),
                Ok(()) => assert!(press, "nothing was left to do"),
                Err(Stop::This(why)) => panic!("{why}"),
            }
            notion.dies_after.set(None);
            notion.stop_after.set(None);
            place.all(&notion, &mut desk, &[1]);
            let mut titles = desk.titles();
            titles.sort();
            assert_eq!(titles, ["Gear", "Map", "Tent", "Trip"], "after {n}");
            for title in titles {
                let text = desk.text(&title);
                let out = text.replace(&id(5).at_notion(), "");
                assert!(!out.contains("notion.so"), "after {n}: {text}");
            }
        }
    }
}

#[test]
fn links_to_what_comes_later_are_mended() {
    let place = Place::new();
    let (notion, mut desk) = (a_trip(), place.desk());
    place.all(&notion, &mut desk, &[1]);
    assert!(desk.text("Trip").contains(&id(5).at_notion()));
    place.all(&notion, &mut desk, &[5]);
    assert!(desk
        .text("Trip")
        .contains(&format!("[the other one]({})", place.link(5))));
    assert!(desk
        .text("Other")
        .contains(&format!("[a map]({})", place.link(2))));
    // PM's own mending isn't the person's change.
    let mut notion = notion;
    notion.edit(1, vec![says("Short")], "2026-03-01T10:00:00.000Z");
    let progress = place.all(&notion, &mut desk, &[1]);
    assert!(progress.kept.is_empty());
    assert!(desk.text("Trip").ends_with("Short"));
}

#[test]
fn pages_notions_list_leaves_out_come_all_the_same() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    notion.unlisted = HashSet::from([id(2), id(21), id(22)]);
    place.all(&notion, &mut desk, &[1]);
    let mut titles = desk.titles();
    titles.sort();
    assert_eq!(titles, ["Gear", "Map", "Tent", "Trip"]);
    assert!(desk.text("Map").contains("North is up."));
}

#[test]
fn a_long_database_is_read_to_its_end() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    for n in 24..50 {
        notion.row(n, 10, &format!("Thing {n}"), json!({}), vec![]);
    }
    notion.window = Some(5);
    let progress = place.all(&notion, &mut desk, &[10]);
    assert_eq!(progress.inside, 28);
    for n in 24..50 {
        assert!(desk.text("Gear").contains(&format!("| Thing {n} |")), "{n}");
    }
}

#[test]
fn files_go_where_they_can_be_opened() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    for (url, bytes) in [
        ("a", b"PNG1".to_vec()),
        ("b", b"HEIC".to_vec()),
        ("c", b"PDF".to_vec()),
    ] {
        notion
            .files
            .insert(format!("https://f.example/{url}"), bytes);
    }
    let all = vec![
        file("image", "lake.png", "https://f.example/a"),
        file("image", "lake.heic", "https://f.example/b"),
        file("pdf", "../tickets.pdf", "https://f.example/c"),
    ];
    notion.page(5, "Other", top(), all.clone());
    let progress = place.all(&notion, &mut desk, &[5]);
    assert_eq!((progress.pictures, progress.files), (1, 2));
    let text = desk.text("Other").to_string();
    assert!(text.contains("![lake.png](pictures/0a.png)"), "{text}");
    assert!(text.contains("📎 Other/lake.heic"), "{text}");
    assert_eq!(
        std::fs::read(place.files().join("Other/lake.heic")).unwrap(),
        b"HEIC"
    );
    let names: Vec<_> = std::fs::read_dir(place.files().join("Other"))
        .unwrap()
        .collect();
    assert_eq!(names.len(), 2);
    assert_eq!(
        std::fs::read_dir(place.files()).unwrap().count(),
        1,
        "nothing outside its folder"
    );

    // One that can't be fetched is said, and tried again although the page is the same.
    let mut more = all;
    more.push(file("file", "late.zip", "https://f.example/d"));
    notion.edit(5, more, "2026-03-01T10:00:00.000Z");
    let progress = place.all(&notion, &mut desk, &[5]);
    assert_eq!(progress.missed.get("file"), Some(&1));
    assert_eq!(progress.missed_in[0].title, "Other");
    notion
        .files
        .insert("https://f.example/d".into(), b"ZIP".to_vec());
    let progress = place.all(&notion, &mut desk, &[5]);
    assert!(progress.missed.is_empty());
    assert!(desk.text("Other").contains("📎 Other/late.zip"));
}

#[test]
fn a_page_that_cannot_be_kept_is_named_and_the_others_come() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    notion
        .files
        .insert("https://f.example/a".into(), b"PNG1".to_vec());
    notion.page(
        5,
        "Other",
        top(),
        vec![file("image", "lake.png", "https://f.example/a")],
    );
    desk.refuses = "Other";
    let progress = place.all(&notion, &mut desk, &[1, 5]);
    assert_eq!((progress.added, progress.failed_in_all), (4, 1));
    assert_eq!(progress.failed[0].title, "Other");
    assert_eq!(progress.failed[0].why.as_deref(), Some("No."));
    assert_eq!(progress.pictures, 0, "its picture is in no document");

    desk.refuses = "none";
    let progress = place.all(&notion, &mut desk, &[1, 5]);
    assert_eq!((progress.added, progress.pictures), (1, 1));
}

#[test]
fn a_view_of_a_database_elsewhere_is_said() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    notion.page(
        5,
        "Other",
        top(),
        vec![holds(77, "child_database", "Untitled", under(5))],
    );
    let progress = place.all(&notion, &mut desk, &[5]);
    assert_eq!(progress.missed.get("view"), Some(&1));
    assert!(desk
        .text("Other")
        .contains("A view of a database on another page"));
}

#[test]
fn a_property_that_was_cut_short_comes_whole() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    let some: Vec<Value> = (0..25)
        .map(|n| json!({ "name": format!("tag{n}") }))
        .collect();
    notion.sources.get_mut(&id(11)).unwrap()["properties"]["Tags"] = json!({ "type": "people" });
    notion.row(
        24,
        10,
        "Lamp",
        json!({ "Tags": { "id": "t", "type": "people", "people": some,
        "has_more": true } }),
        vec![says("Bright")],
    );
    place.all(&notion, &mut desk, &[10]);
    assert!(desk.text("Lamp").contains("tag29"), "{}", desk.text("Lamp"));
    assert!(desk.text("Gear").contains("tag29"));
}

#[test]
fn a_page_too_long_for_one_document_becomes_several() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    let long = "word ".repeat(60_000);
    let blocks = |last: &str| {
        let mut all = vec![says(&long); 8];
        all.push(says(last));
        all
    };
    notion.page(5, "Other", top(), blocks("end"));
    let progress = place.all(&notion, &mut desk, &[5]);
    assert_eq!(progress.added, 1);
    assert_eq!(desk.titles(), ["Other (1)", "Other (2)", "Other (3)"]);
    assert!(desk.texts.values().all(|text| text.len() <= DOCUMENT_BYTES));
    assert!(desk.text("Other (3)").ends_with("end"));
    notion.edit(5, blocks("new end"), "2026-03-01T10:00:00.000Z");
    let progress = place.all(&notion, &mut desk, &[5]);
    // The last part, and the first, whose line says when the page was changed.
    assert_eq!((progress.updated, desk.changed), (1, 2));
    assert!(desk.text("Other (3)").ends_with("new end"));
}

#[test]
fn what_is_kept_in_step_is_somebody_elses_work() {
    let place = Place::new();
    let (mut notion, mut desk) = (a_trip(), place.desk());
    place.all(&notion, &mut desk, &[1]);
    place
        .state
        .conn()
        .unwrap()
        .execute(
            "UPDATE notion_pages SET how = 'in_step' WHERE page = ?1",
            [id(2).as_str()],
        )
        .unwrap();
    notion.edit(2, vec![says("South is up.")], "2026-03-01T10:00:00.000Z");
    place.all(&notion, &mut desk, &[1]);
    assert!(desk.text("Map").contains("North is up."));
}

#[test]
fn a_closed_vault_ends_the_run() {
    let place = Place::new();
    let (notion, mut desk) = (a_trip(), place.desk());
    let shared = look(&notion, &mut |_| {}).unwrap();
    let wanted = Wanted {
        roots: vec![id(1)],
        shared,
        folder: None,
        again: false,
    };
    let mut tell = |_: &Progress| {};
    let mut run = Run::new(&place.state, &notion, &mut desk, &mut tell, wanted).unwrap();
    run.epoch += 1;
    assert!(matches!(run.go(), Err(Stop::All(_))));
    assert_eq!(run.progress.added, 0);
}
