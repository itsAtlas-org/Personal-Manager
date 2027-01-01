// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Blocks as Markdown. `fixtures/page.md` is what an invented page with one of everything becomes, and the
//! page's own reader is tested with the same file (`src/lib/notionText.test.ts`).

use serde_json::json;

use super::*;

/// Every other page is in PM, and every file finds its place, but for those called "lost".
struct There;

impl Around for There {
    fn page(&mut self, id: &PageId, _: Option<&str>) -> Target {
        Target {
            title: Some("Gear list".into()),
            address: format!("./doc-{}.md", uuid::Uuid::parse_str(id.as_str()).unwrap()),
        }
    }
    fn file(&mut self, file: &FileRef) -> Placed {
        if file.name.contains("lost") {
            Placed::Nowhere
        } else if file.picture {
            Placed::Picture("0123456789abcdef0123456789abcdef.png".into())
        } else {
            Placed::InFolder(format!("Trip/{}", file.name))
        }
    }
}

fn rich(text: &str) -> Value {
    json!([{ "type": "text", "plain_text": text, "annotations": {}, "href": null }])
}

fn node(kind: &str, own: Value, inside: Vec<Node>) -> Node {
    Node {
        block: json!({ "type": kind, "id": format!("{:032x}", 7), kind: own }),
        inside,
        shut: false,
    }
}

fn says(kind: &str, text: &str, inside: Vec<Node>) -> Node {
    node(
        kind,
        json!({ "rich_text": rich(text), "color": "default" }),
        inside,
    )
}

fn made(nodes: &[Node]) -> (String, Missed) {
    let mut missed = Missed::default();
    let text = page(nodes, &mut There, &mut missed);
    (text, missed)
}

fn md(nodes: &[Node]) -> String {
    made(nodes).0
}

fn row(cells: &[&str]) -> Node {
    let cells: Vec<Value> = cells.iter().map(|c| rich(c)).collect();
    node("table_row", json!({ "cells": cells }), vec![])
}

/// One of everything, as somebody who plans a trip might have it.
fn one_of_everything() -> Vec<Node> {
    let hosted = |name: &str| json!({ "type": "file", "name": name, "caption": [], "file": { "url": "https://files.example/x" } });
    vec![
        says("heading_1", "Three days at the lake", vec![]),
        says(
            "paragraph",
            "We leave on Friday.\nBring #2 pencils & a map.",
            vec![says("paragraph", "This one was set in.", vec![])],
        ),
        says("heading_2", "To do", vec![]),
        node(
            "to_do",
            json!({ "rich_text": rich("Book the ferry"), "checked": true }),
            vec![],
        ),
        node(
            "to_do",
            json!({ "rich_text": rich("Pack"), "checked": false }),
            vec![node(
                "to_do",
                json!({ "rich_text": rich("Tent"), "checked": false }),
                vec![],
            )],
        ),
        says("heading_3", "Order of things", vec![]),
        says(
            "numbered_list_item",
            "Ferry",
            vec![
                says("bulleted_list_item", "at nine", vec![]),
                says("bulleted_list_item", "pier 2", vec![]),
            ],
        ),
        says(
            "numbered_list_item",
            "Walk",
            vec![says("paragraph", "Along the shore.", vec![])],
        ),
        says("numbered_list_item", "Camp", vec![]),
        says("heading_4", "Small print", vec![]),
        says(
            "toggle",
            "What if it rains",
            vec![says("paragraph", "Then we play cards.", vec![])],
        ),
        says("quote", "Not all who wander are lost", vec![]),
        node(
            "callout",
            json!({ "rich_text": rich("Mind the wasps"), "icon": { "type": "emoji", "emoji": "🐝" },
            "color": "yellow_background" }),
            vec![says("bulleted_list_item", "Take the cream", vec![])],
        ),
        node(
            "code",
            json!({ "rich_text": rich("let a = `b`;\n```\nend"), "language": "javascript",
            "caption": rich("A caption") }),
            vec![],
        ),
        node("equation", json!({ "expression": "a^2+b^2" }), vec![]),
        node("divider", json!({}), vec![]),
        node(
            "table",
            json!({ "table_width": 2, "has_column_header": true, "has_row_header": true }),
            vec![
                row(&["What", "Weight | kg"]),
                row(&["Tent", "2.5"]),
                row(&["Rope"]),
            ],
        ),
        node("image", hosted("lake.png"), vec![]),
        node(
            "image",
            json!({ "type": "external", "caption": rich("From the web"),
            "external": { "url": "https://example.com/a.png" } }),
            vec![],
        ),
        node("pdf", hosted("tickets.pdf"), vec![]),
        node("file", hosted("lost.zip"), vec![]),
        node(
            "bookmark",
            json!({ "url": "https://example.com/ferry", "caption": [] }),
            vec![],
        ),
        node("child_page", json!({ "title": "Gear [all]" }), vec![]),
        node("child_database", json!({ "title": "Food" }), vec![]),
        node(
            "link_to_page",
            json!({ "type": "page_id", "page_id": format!("{:032x}", 9) }),
            vec![],
        ),
        node(
            "column_list",
            json!({}),
            vec![
                node("column", json!({}), vec![says("paragraph", "Left", vec![])]),
                node(
                    "column",
                    json!({}),
                    vec![says("paragraph", "Right", vec![])],
                ),
            ],
        ),
        node(
            "synced_block",
            json!({ "synced_from": null }),
            vec![says("paragraph", "Said twice", vec![])],
        ),
        node("breadcrumb", json!({}), vec![]),
        node("unsupported", json!({ "block_type": "button" }), vec![]),
        node("unsupported", json!({ "block_type": "drawing" }), vec![]),
    ]
}

#[test]
fn a_page_with_one_of_everything() {
    let (text, missed) = made(&one_of_everything());
    let at = concat!(env!("CARGO_MANIFEST_DIR"), "/src/notion/fixtures/page.md");
    // `PM_WRITE_FIXTURES=1` writes it anew: read the difference.
    if std::env::var("PM_WRITE_FIXTURES").is_ok() {
        std::fs::write(at, format!("{text}\n")).unwrap();
    }
    let want = std::fs::read_to_string(at).unwrap().replace("\r\n", "\n");
    assert_eq!(format!("{text}\n"), want);
    let all: Vec<_> = missed
        .0
        .iter()
        .map(|(what, n)| (what.as_str(), *n))
        .collect();
    assert_eq!(all, [(BUTTON, 1), (FILE, 1), (UNKNOWN, 1)]);
}

#[test]
fn lists_stand_together_and_end_when_something_else_comes() {
    let item = |text: &str| says("numbered_list_item", text, vec![]);
    assert_eq!(
        md(&[
            item("a"),
            item("b"),
            says("paragraph", "x", vec![]),
            item("c")
        ]),
        "1. a\n2. b\n\nx\n\n1. c"
    );
    let ten = node(
        "numbered_list_item",
        json!({ "rich_text": rich("j"), "list_start_index": 10 }),
        vec![says("bulleted_list_item", "in it", vec![])],
    );
    assert_eq!(md(&[ten, item("k")]), "10. j\n    - in it\n11. k");
}

#[test]
fn an_empty_paragraph_is_nothing() {
    assert_eq!(
        md(&[
            says("paragraph", "", vec![]),
            says("paragraph", "a", vec![])
        ]),
        "a"
    );
    assert_eq!(md(&[says("heading_2", " ", vec![])]), "");
    assert_eq!(md(&[says("quote", "", vec![])]), "");
    assert_eq!(
        md(&[node(
            "to_do",
            json!({ "rich_text": [], "checked": false }),
            vec![]
        )]),
        ""
    );
}

#[test]
fn what_notion_keeps_to_itself_is_said_where_it_was() {
    let mut synced = node("synced_block", json!({}), vec![]);
    synced.shut = true;
    let mut view = node("child_database", json!({ "title": "Food" }), vec![]);
    view.shut = true;
    let (text, missed) = made(&[synced, view]);
    assert_eq!(
        text,
        "*(Part of this is still only in Notion.)*\n\n\
         *(A view of a database on another page was here in Notion.)*"
    );
    assert_eq!(missed.0[SHUT], 1);
    assert_eq!(missed.0[VIEW], 1);
}

#[test]
fn a_new_kind_of_block_keeps_its_words() {
    let (text, missed) = made(&[says(
        "poem",
        "Roses",
        vec![says("paragraph", "red", vec![])],
    )]);
    assert_eq!(text, "Roses\n\nred");
    assert_eq!(missed.0[UNKNOWN], 1);
}

#[test]
fn tabs_and_meeting_notes_keep_their_names() {
    let tab =
        |name: &str, text: &str| says("paragraph", name, vec![says("paragraph", text, vec![])]);
    assert_eq!(
        md(&[node(
            "tab",
            json!({}),
            vec![tab("One", "a"), tab("Two", "b")]
        )]),
        "**One**\n\na\n\n**Two**\n\nb"
    );
    let part = |name: &str, text: &str| Node {
        block: json!({ "part": name }),
        inside: if text.is_empty() {
            vec![]
        } else {
            vec![says("paragraph", text, vec![])]
        },
        shut: false,
    };
    let meeting = node(
        "meeting_notes",
        json!({ "title": rich("Monday") }),
        vec![
            part("summary", "Short"),
            part("notes", ""),
            part("transcript", "Long"),
        ],
    );
    assert_eq!(
        md(&[meeting]),
        "## Monday\n\n### Summary\n\nShort\n\n### Transcript\n\nLong"
    );
}

#[test]
fn days_read_as_pm_writes_them() {
    assert_eq!(moment_words("2026-05-01"), "01-05-2026");
    assert_eq!(
        moment_words("2026-05-01T14:30:00.000+02:00"),
        "01-05-2026 14:30"
    );
    assert_eq!(
        day_words(&json!({ "start": "2026-05-01", "end": null })),
        "01-05-2026"
    );
}

#[test]
fn a_files_name_is_found() {
    let hosted = |url: &str| json!({ "type": "file", "file": { "url": url } });
    let name = |own: Value| file_of(&own).unwrap().1;
    assert_eq!(
        name(hosted("https://f.example/a/My%20map+1.pdf?X=1")),
        "My map+1.pdf"
    );
    assert_eq!(name(hosted("https://f.example/")), "File");
    assert!(file_of(&json!({})).is_none());
}
