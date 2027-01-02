// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whole runs, with an invented export and a desk that keeps the texts. That PM's own code writes such a document
//! with its dates is tested where it lives (`ingest/edit.rs`).

use std::cell::Cell;

use super::super::export::tests::*;
use super::super::export::Export;
use super::super::id::document_of;
use super::*;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// When a page was made and last changed.
type Dates = (Option<DateTime<Utc>>, Option<DateTime<Utc>>);

/// PM, as far as a run needs it.
struct World {
    dir: tempfile::TempDir,
    state: AppState,
    export: Export,
    texts: Vec<(Uuid, String, String)>,
    dates: Vec<Dates>,
    /// After how many pages Stop is pressed.
    stop_after: Option<usize>,
}

struct Keeps<'a> {
    state: &'a AppState,
    texts: &'a mut Vec<(Uuid, String, String)>,
    dates: &'a mut Vec<Dates>,
}

impl Desk for Keeps<'_> {
    fn create(&mut self, arrival: &Arrival) -> Step<()> {
        if arrival.title == "Refused" {
            return Err(Stop::This("No.".into()));
        }
        let conn = self.state.conn().unwrap();
        conn.execute(
            "INSERT INTO documents (vault_path, title, content_hash, ingested_at, source_id)
             VALUES (?1, ?2, ?1, '2026-01-01T00:00:00.000Z', ?3)",
            rusqlite::params![
                arrival.uuid.to_string(),
                arrival.title,
                written_source_id(&arrival.uuid)
            ],
        )
        .unwrap();
        let (title, text) = (arrival.title.to_string(), arrival.text.to_string());
        self.texts.push((arrival.uuid, title, text));
        self.dates.push((arrival.created_at, arrival.last_activity));
        Ok(())
    }
    fn picture(&mut self, bytes: &[u8]) -> Result<Option<String>> {
        let png = bytes.starts_with(b"\x89PNG");
        Ok(png.then(|| "0123456789abcdef0123456789abcdef.png".into()))
    }
}

impl World {
    fn new(files: &[(String, Vec<u8>)]) -> World {
        let dir = tempfile::tempdir().unwrap();
        World {
            state: AppState::for_tests(dir.path(), KEY),
            dir,
            export: read(files).unwrap(),
            texts: Vec::new(),
            dates: Vec::new(),
            stop_after: None,
        }
    }

    fn run(&mut self, titles: &[&str]) -> (Step<()>, Progress) {
        let roots = (0..self.export.sheets.len())
            .filter(|&n| titles.contains(&self.export.sheets[n].title.as_str()))
            .collect();
        let asked = Cell::new(0);
        let wanted = Wanted {
            export: &self.export,
            roots,
            folder: Some(self.dir.path().join("files")),
            stopped: &|| {
                asked.set(asked.get() + 1);
                self.stop_after.is_some_and(|n| asked.get() > n)
            },
        };
        let mut desk = Keeps {
            state: &self.state,
            texts: &mut self.texts,
            dates: &mut self.dates,
        };
        let mut tell = |_: &Progress| {};
        let mut run = Run::new(&self.state, &mut desk, &mut tell, wanted).unwrap();
        (run.go(), run.progress)
    }

    fn text(&self, title: &str) -> &str {
        let found = self.texts.iter().find(|(_, t, _)| t == title);
        &found.unwrap_or_else(|| panic!("no {title}")).2
    }
}

fn to(id: &str) -> String {
    link_to_written(&document_of(id, 1))
}

#[test]
fn what_is_ticked_comes_with_everything_in_it() {
    let mut world = World::new(&an_export());
    let (done, progress) = world.run(&["Trip"]);
    done.unwrap();
    let titles: Vec<&str> = world.texts.iter().map(|(_, t, _)| t.as_str()).collect();
    assert_eq!(
        titles,
        ["Trip", "Gear", "Tent"],
        "from the top down, and no recipes"
    );
    assert_eq!(
        world.text("Trip"),
        format!(
            "*From Notion.*\n\n\
             We leave on 01-05-2026. See [the gear]({gear}), [the rope]({trip}) and \
             [one far away](https://www.notion.so/Away-77777777777777777777777777777777).\n\n\
             - [Gear]({gear})\n\n\
             ![lake.png](pictures/0123456789abcdef0123456789abcdef.png)\n\n\
             📎 Trip/map.pdf\n\n\
             *(The file lost.pdf isn't in the export.)*\n\n\
             ### Things\n\n\
             | Name | Size | Hidden |\n| --- | --- | --- |\n\
             | [Tent]({tent}) | big |  |\n| Rope | small | in the shed |",
            gear = to(GEAR),
            trip = to(TRIP),
            tent = to(TENT),
        )
    );
    assert_eq!(
        world.text("Tent"),
        "*From Notion, in Trip.*\n\n- **Size**: big\n- **Made**: 04-03-2021 05:06\n\
         - **Bill**: 📎 Tent/bill.pdf\n\nMend the zip first."
    );
    assert_eq!(
        world.text("Gear"),
        "*From Notion, in Trip.*\n\nBack to the top"
    );
    assert!(world.dates[2].0.is_some() && world.dates[2].0 == world.dates[2].1);
    assert_eq!(world.dates[0], (None, None));
    let file = world.dir.path().join("files/Tent/bill.pdf");
    assert_eq!(std::fs::read(file).unwrap(), b"%PDF a bill");
    let counts = |p: &Progress| (p.known, p.done, p.added, p.inside, p.same);
    assert_eq!(counts(&progress), (4, 4, 3, 1, 0));
    assert_eq!(
        (progress.pictures, progress.files, progress.missed),
        (1, 2, 1)
    );
    assert_eq!(progress.missed_in[0].title, "Trip");

    // Once more: nothing comes twice, and what is there stays as it is.
    let (done, progress) = world.run(&["Trip"]);
    done.unwrap();
    assert_eq!(counts(&progress), (4, 4, 0, 1, 3));
    assert_eq!(world.texts.len(), 3);
}

#[test]
fn a_run_that_was_stopped_goes_on_where_it_was() {
    let mut world = World::new(&an_export());
    world.stop_after = Some(2);
    let (done, progress) = world.run(&["Trip", "Recipes"]);
    assert!(matches!(done, Err(Stop::Pressed)));
    assert_eq!((progress.added, world.texts.len()), (2, 2));
    world.stop_after = None;
    let (done, progress) = world.run(&["Trip", "Recipes"]);
    done.unwrap();
    assert_eq!(
        (progress.same, progress.added, world.texts.len()),
        (2, 2, 4)
    );
}

#[test]
fn one_that_cant_be_written_keeps_no_other_back() {
    let page = |title: &str| (format!("{title}.html"), sheet("x", title, "", "<p>a</p>"));
    let mut world = World::new(&[page("Refused"), page("Taken")]);
    let (done, progress) = world.run(&["Refused", "Taken"]);
    done.unwrap();
    assert_eq!((progress.added, progress.failed_in_all), (1, 1));
    assert_eq!(progress.failed[0].title, "Refused");
    assert_eq!(progress.failed[0].why.as_deref(), Some("No."));
}

#[test]
fn a_folder_that_cant_be_written_ends_the_run() {
    let mut world = World::new(&an_export());
    std::fs::write(world.dir.path().join("files"), "in the way").unwrap();
    let (done, _) = world.run(&["Trip"]);
    assert!(matches!(done, Err(Stop::All(_))));
    assert!(world.texts.is_empty(), "no page is half there");
}

#[test]
fn a_page_that_is_too_long_is_several() {
    let body = format!("<p>{}</p>", "word ".repeat(1000)).repeat(500);
    let title = "T".repeat(MAX_TITLE_CHARS + 50);
    let mut world = World::new(&[("Long.html".into(), sheet("x", &title, "", &body))]);
    let (done, progress) = world.run(&[&title]);
    done.unwrap();
    assert_eq!((progress.added, world.texts.len()), (1, 3));
    let last = world.texts.last().unwrap();
    assert_eq!(
        last.0,
        document_of("path:Long.html", 1),
        "the first is written last"
    );
    assert!(last.1.ends_with("… (1)"));
    assert!(
        last.2.starts_with(&title),
        "the whole title is above the text"
    );
    assert!(world
        .texts
        .iter()
        .all(|(_, _, text)| text.len() <= DOCUMENT_BYTES));
}
