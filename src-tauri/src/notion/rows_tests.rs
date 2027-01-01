// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Every kind of column, with invented rows.

use serde_json::json;

use super::super::markdown::{FileRef, Placed, Target};
use super::*;

struct There;

impl Around for There {
    fn page(&mut self, id: &PageId, _: Option<&str>) -> Target {
        Target {
            title: id.as_str().ends_with('1').then(|| "Tent".to_string()),
            address: format!("./doc-{}.md", &id.as_str()[30..]),
        }
    }
    fn file(&mut self, file: &FileRef) -> Placed {
        if file.picture {
            Placed::Picture("0.png".into())
        } else {
            Placed::InFolder(format!("Row/{}", file.name))
        }
    }
}

fn value(property: Value, files: bool) -> String {
    let mut missed = Missed::default();
    let mut row = Row {
        around: &mut There,
        missed: &mut missed,
        zone: chrono_tz::Europe::Berlin,
        files,
    };
    let stands = Stands {
        cell: !files,
        ..Stands::default()
    };
    row.value(&property, None, stands)
}

#[test]
fn each_kind_reads_as_it_does_in_notion() {
    let text =
        |t: &str| json!([{ "type": "text", "plain_text": t, "annotations": { "bold": true } }]);
    for (property, said) in [
        (
            json!({ "type": "title", "title": text("Tent") }),
            "**Tent**",
        ),
        (
            json!({ "type": "rich_text", "rich_text": text("two\nlines|") }),
            "**two lines\\|**",
        ),
        (json!({ "type": "number", "number": 1234.5 }), "1234.5"),
        (json!({ "type": "number", "number": -0.0 }), "0"),
        (json!({ "type": "number", "number": null }), ""),
        (
            json!({ "type": "select", "select": { "name": "To buy" } }),
            "To buy",
        ),
        (json!({ "type": "select", "select": null }), ""),
        (
            json!({ "type": "status", "status": { "name": "Done" } }),
            "Done",
        ),
        (
            json!({ "type": "multi_select", "multi_select": [{ "name": "a" }, { "name": "b" }] }),
            "a, b",
        ),
        (
            json!({ "type": "people", "people": [{ "name": "Kim Example" }, { "id": "x" }] }),
            "Kim Example",
        ),
        (
            json!({ "type": "created_by", "created_by": { "name": "Kim" } }),
            "Kim",
        ),
        (json!({ "type": "checkbox", "checkbox": true }), "✓"),
        (json!({ "type": "checkbox", "checkbox": false }), "✗"),
        (
            json!({ "type": "url", "url": "https://example.com/a" }),
            "[https://example.com/a](https://example.com/a)",
        ),
        (
            json!({ "type": "url", "url": "javascript:x" }),
            "javascript:x",
        ),
        (
            json!({ "type": "email", "email": "a@example.com" }),
            "[a@example.com](mailto:a@example.com)",
        ),
        (
            json!({ "type": "phone_number", "phone_number": "+44 1" }),
            "+44 1",
        ),
        (
            json!({ "type": "date", "date": { "start": "2026-05-01", "end": "2026-05-03" } }),
            "01-05-2026 – 03-05-2026",
        ),
        (
            json!({ "type": "date", "date": { "start": "2026-05-01T09:30:00.000+09:00" } }),
            "01-05-2026 09:30",
        ),
        (
            json!({ "type": "created_time", "created_time": "2026-05-01T22:30:00.000Z" }),
            "02-05-2026 00:30",
        ),
        (
            json!({ "type": "unique_id", "unique_id": { "prefix": "GEAR", "number": 7 } }),
            "GEAR-7",
        ),
        (
            json!({ "type": "unique_id", "unique_id": { "prefix": null, "number": 7 } }),
            "7",
        ),
        (
            json!({ "type": "place", "place": { "lat": 1.5, "lon": 2.5, "name": "Lake" } }),
            "Lake",
        ),
        (
            json!({ "type": "place", "place": { "lat": 1.5, "lon": 2.5 } }),
            "1.5, 2.5",
        ),
        (
            json!({ "type": "formula", "formula": { "type": "string", "string": "x" } }),
            "x",
        ),
        (
            json!({ "type": "formula", "formula": { "type": "boolean", "boolean": null } }),
            "",
        ),
        (
            json!({ "type": "rollup", "rollup": { "type": "number", "number": 3 } }),
            "3",
        ),
        (
            json!({ "type": "rollup", "rollup": { "type": "array", "array": [
            { "type": "number", "number": 1 }, { "type": "select", "select": { "name": "b" } }] } }),
            "1, b",
        ),
        (json!({ "type": "button", "button": {} }), ""),
        (json!({ "type": "something_new", "something_new": {} }), ""),
    ] {
        assert_eq!(value(property.clone(), false), said, "{property}");
    }
}

#[test]
fn a_number_has_the_sign_its_column_gives_it() {
    for (format, n, said) in [
        ("percent", 0.07, "7%"),
        ("euro", 12.5, "€12.5"),
        ("dollar", 3.0, "$3"),
        ("number_with_commas", 1200.0, "1200"),
    ] {
        assert_eq!(number(&json!(n), format), said);
    }
}

#[test]
fn a_related_page_is_a_link() {
    let ids = json!([{ "id": format!("{:032x}", 1) }, { "id": format!("{:032x}", 2) }]);
    let said = value(json!({ "type": "relation", "relation": ids }), false);
    assert_eq!(said, "[Tent](./doc-01.md), [A page in Notion](./doc-02.md)");
}

#[test]
fn files_are_shown_in_the_rows_document_and_named_in_the_table() {
    let files = json!({ "type": "files", "files": [
        { "type": "file", "name": "map.pdf", "file": { "url": "https://files.example/x" } },
        { "type": "file", "name": "lake.PNG", "file": { "url": "https://files.example/y" } },
        { "type": "external", "name": "site", "external": { "url": "https://example.com/z" } },
    ] });
    assert_eq!(
        value(files.clone(), false),
        "map.pdf, lake.PNG, [site](https://example.com/z)"
    );
    assert_eq!(
        value(files, true),
        "📎 Row/map.pdf, ![lake.PNG](pictures/0.png), [site](https://example.com/z)"
    );
}

#[test]
fn the_title_comes_first_and_empty_columns_go() {
    let source = json!({ "properties": {
        "Weight": { "type": "number", "number": { "format": "number" } },
        "Buy": { "type": "button", "button": {} },
        "Name": { "type": "title", "title": {} },
        "colour": { "type": "select", "select": {} },
    } });
    let columns = columns(&source);
    let names: Vec<&str> = columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Name", "colour", "Weight"]);
    let rows = vec![
        vec!["Tent".into(), String::new(), "3".into()],
        vec![String::new(), String::new(), String::new()],
    ];
    let (head, rows) = without_empty(&columns, &rows);
    assert_eq!(head, ["Name", "Weight"]);
    assert_eq!(rows[0], ["Tent", "3"]);
}

#[test]
fn a_property_that_was_cut_short_is_noticed() {
    let many: Vec<Value> = (0..25).map(|_| json!({ "id": "x" })).collect();
    let page = json!({ "properties": {
        "More": { "id": "m", "type": "relation", "relation": [], "has_more": true },
        "Many": { "id": "%3A", "type": "people", "people": many },
        "Few": { "id": "f", "type": "relation", "relation": [], "has_more": false },
    } });
    let cut = cut_short(&page);
    assert_eq!(
        cut,
        [("Many".into(), "%3A".into()), ("More".into(), "m".into())]
    );
}
