// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Blocks as Markdown. `fixtures/page.md` is what the invented page `fixtures/page.html` becomes, and the page's
//! own reader is tested with the same file (`src/lib/notionText.test.tsx`).

use super::super::html;
use super::super::page::{Leads, Row};
use super::*;

/// Every page is in PM and every file finds its place, but for those called "lost".
struct There;

impl Around for There {
    fn page(&mut self, at: &str) -> Option<Target> {
        (at.ends_with(".html") && !at.contains("lost")).then(|| Target {
            title: "Gear list".into(),
            address: "./doc-00000000-0000-0000-0000-000000000007.md".into(),
        })
    }
    fn row(&mut self, at: &str) -> RowIs {
        match at {
            "bare.html" => RowIs::Only(vec![
                property("Size", "small"),
                property("Hidden", "in the shed"),
                property("Empty", ""),
            ]),
            "lost.html" => RowIs::Elsewhere,
            _ => RowIs::Document("./doc-00000000-0000-0000-0000-000000000009.md".into()),
        }
    }
    fn properties(&mut self, _: &str) -> Vec<Property> {
        vec![
            property("Hidden", "in the car"),
            property("Only mine", "a tent's own"),
        ]
    }
    fn file(&mut self, at: &str, picture: bool) -> Placed {
        if at.contains("lost") {
            Placed::Nowhere
        } else if picture {
            Placed::Picture("0123456789abcdef0123456789abcdef.png".into())
        } else {
            Placed::InFolder(format!("Trip/{}", name_in(at)))
        }
    }
}

fn property(name: &str, value: &str) -> Property {
    Property {
        name: name.into(),
        value: vec![Run::plain(value)],
        ..Property::default()
    }
}

fn text(words: &str) -> Block {
    Block::Text {
        runs: vec![Run::plain(words)],
        colour: None,
    }
}

fn item(mark: Mark, words: &str, inside: Vec<Block>) -> Block {
    Block::Item {
        mark,
        runs: vec![Run::plain(words)],
        colour: None,
        inside,
    }
}

fn md(blocks: &[Block]) -> String {
    page(blocks, &mut There, &mut Missed::default())
}

#[test]
fn a_page_with_one_of_everything() {
    let page = html::read(html::tests::PAGE).unwrap();
    let text = md(&page.blocks);
    let at = concat!(env!("CARGO_MANIFEST_DIR"), "/src/notion/fixtures/page.md");
    // `PM_WRITE_FIXTURES=1` writes it anew: read the difference.
    if std::env::var("PM_WRITE_FIXTURES").is_ok() {
        std::fs::write(at, format!("{text}\n")).unwrap();
    }
    let want = std::fs::read_to_string(at).unwrap().replace("\r\n", "\n");
    assert_eq!(format!("{text}\n"), want);
}

#[test]
fn a_page_says_what_it_leads_to() {
    let Leads { pages, rows, files } = html::read(html::tests::PAGE).unwrap().leads();
    assert_eq!((pages.len(), rows.len()), (1, 1));
    assert_eq!(
        files,
        ["cover.jpg", "lake.png", "map.pdf"].map(|name| format!("Camping%20trip/{name}"))
    );
}

#[test]
fn lists_stand_together_and_end_when_something_else_comes() {
    let n = |n, words: &str| item(Mark::Number(n), words, vec![]);
    assert_eq!(
        md(&[n(1, "a"), n(2, "b"), text("x"), n(1, "c")]),
        "1. a\n2. b\n\nx\n\n1. c"
    );
    let inside = vec![item(Mark::Bullet, "in it", vec![])];
    assert_eq!(
        md(&[item(Mark::Number(10), "j", inside), n(11, "k")]),
        "10. j\n    - in it\n11. k"
    );
}

#[test]
fn what_is_empty_is_nothing() {
    let quote = Block::Quote {
        icon: None,
        inside: vec![],
    };
    let blocks = [
        text(""),
        item(Mark::Box(false), "", vec![]),
        quote,
        text("a"),
    ];
    assert_eq!(md(&blocks), "a");
}

#[test]
fn a_file_that_isnt_there_is_said_where_it_was() {
    let file = |at: &str, picture| Block::File {
        at: at.into(),
        picture,
        said: vec![Run::plain("The [lake]")],
    };
    let mut missed = Missed::default();
    let blocks = [file("a/lost%20one.pdf", false), file("a/b.png", true)];
    assert_eq!(
        page(&blocks, &mut There, &mut missed),
        "*(The file lost one.pdf isn't in the export.)*\n\nThe [lake]\n\n\
         ![The lake](pictures/0123456789abcdef0123456789abcdef.png)\n\nThe [lake]"
    );
    assert_eq!(missed, Missed(1));
}

#[test]
fn a_database_has_all_of_its_rows_in_it() {
    let row = |page: &str, title: &str, size: &str| Row {
        page: Some(page.into()),
        cells: [title, size, ""].map(|t| vec![Run::plain(t)]).to_vec(),
        title: 0,
    };
    let database = Database {
        title: vec![Run::plain("Things")],
        columns: ["Name", "Size", "Never used"].map(String::from).to_vec(),
        rows: vec![
            row("tent.html", "Tent | big", ""),
            row("bare.html", "Rope", "small"),
            row("lost.html", "Lamp", ""),
        ],
    };
    assert_eq!(
        md(&[Block::Database(database)]),
        "### Things\n\n\
         | Name | Size | Hidden |\n| --- | --- | --- |\n\
         | [Tent \\| big](./doc-00000000-0000-0000-0000-000000000009.md) |  | in the car |\n\
         | Rope | small | in the shed |\n\
         | Lamp |  |  |"
    );
}

#[test]
fn a_long_table_is_several() {
    let long = "x".repeat(TABLE_BYTES / 2);
    let rows = vec![vec!["a".to_string(), long]; 4];
    let all = tables(&["A".to_string(), "B".to_string()], rows, 0);
    assert_eq!(all.len(), 4);
    assert!(all.iter().all(|table| table.starts_with("| A | B |")));
}

#[test]
fn properties_stand_above_a_page() {
    let mut note = property("Note", "one\ntwo");
    note.value[0].bold = true;
    assert_eq!(
        above(
            &[note, property("None", "")],
            &mut There,
            &mut Missed::default()
        ),
        "- **Note**: **one\\\n  two**"
    );
}

#[test]
fn a_files_name_is_found() {
    assert_eq!(name_in("Trip%201/My%20map+1%zz.pdf"), "My map+1%zz.pdf");
    assert_eq!(name_in(""), "File");
}
