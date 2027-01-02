// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Reading Notion's pages. `fixtures/page.html` is made up, and built the way Notion builds them.

use super::*;

pub const PAGE: &str = include_str!("fixtures/page.html");

/// A page with this in its body.
fn body(html: &str) -> Page {
    let page = format!(
        "<html><body><article id=\"x\"><header><h1 class=\"page-title\">T</h1></header>\
         <div class=\"page-body\">{html}</div></article></body></html>"
    );
    read(&page).unwrap()
}

fn said(runs: &[Run]) -> String {
    runs.iter().map(|run| run.text.as_str()).collect()
}

fn text(block: &Block) -> String {
    match block {
        Block::Text { runs, .. } => said(runs),
        other => panic!("{other:?}"),
    }
}

#[test]
fn every_kind_of_block_is_read() {
    let page = read(PAGE).unwrap();
    assert_eq!(page.title, "Camping trip");
    assert_eq!(page.looks, ["Camping%20trip/cover.jpg"]);
    let mut all = page.blocks.iter();
    let mut next = || all.next().unwrap();

    let Block::Heading { level: 1, runs, .. } = next() else {
        panic!()
    };
    assert!(runs[1].italic);
    let Block::Text { runs, .. } = next() else {
        panic!()
    };
    assert_eq!(
        said(runs),
        "Take the tent first, never the lamp. Sure?\nSecond line with a < b and a page."
    );
    let with = |text: &str| runs.iter().find(|run| run.text.contains(text)).unwrap();
    assert!(with("the tent").bold);
    assert_eq!(with("never").colour.as_deref(), Some("red"));
    assert_eq!(with("lamp").colour.as_deref(), Some("green_background"));
    assert!(with("Sure").under);
    assert!(with("a < b").code);
    assert_eq!(
        with("a page").link.as_deref(),
        Some("https://example.com/a")
    );
    let Block::Text { colour, .. } = next() else {
        panic!()
    };
    assert_eq!(colour.as_deref(), Some("blue"));

    let mut item = |mark: Mark, words: &str, inner: usize| {
        let found = next();
        let Block::Item {
            mark: m,
            runs,
            inside,
            ..
        } = found
        else {
            panic!("{found:?}")
        };
        assert_eq!(
            (*m, said(runs).as_str(), inside.len()),
            (mark, words, inner)
        );
    };
    item(Mark::Bullet, "Tent", 1);
    item(Mark::Bullet, "Rope", 0);
    item(Mark::Number(1), "One", 0);
    item(Mark::Number(2), "Two", 1);
    item(Mark::Box(true), "Book the site", 1);
    item(Mark::Box(false), "Buy gas", 0);
    item(Mark::Bullet, "More", 1);

    assert!(matches!(next(), Block::Heading { level: 3, .. }));
    assert_eq!(text(next()), "Under it");
    let Block::Quote { icon: None, inside } = next() else {
        panic!()
    };
    assert_eq!(inside.len(), 2);
    let Block::Quote { icon, inside } = next() else {
        panic!()
    };
    assert_eq!(icon.as_deref(), Some("💡"));
    assert_eq!(text(&inside[0]), "Water is far away");
    assert_eq!(inside.len(), 1);
    assert_eq!(next(), &Block::Line);
    assert_eq!(
        next(),
        &Block::Code {
            text: "let a = `b` < 2;\n```\nend".into(),
            language: "JavaScript".into()
        }
    );
    assert_eq!(next(), &Block::Formula("E=mc^2".into()));
    let Block::Text { runs, .. } = next() else {
        panic!()
    };
    assert_eq!(said(runs), "So x^2 it is, on 01-05-2026 14:30.");
    assert!(runs[1].code);
    let file = |at: &str, picture, said: &str| Block::File {
        at: at.into(),
        picture,
        said: match said {
            "" => Runs::new(),
            said => vec![Run::plain(said)],
        },
    };
    assert_eq!(next(), &file("Camping%20trip/lake.png", true, "The lake"));
    assert_eq!(next(), &file("Camping%20trip/map.pdf", false, ""));
    let web = |at: &str, said: &str| Block::Web {
        at: at.into(),
        said: said.into(),
    };
    assert_eq!(next(), &web("https://example.com/site", "The site"));
    assert_eq!(next(), &web("https://example.com/film", ""));
    assert_eq!(
        (text(next()), text(next())),
        ("Left".into(), "Right".into())
    );
    let Block::Page { at, title } = next() else {
        panic!()
    };
    assert_eq!(title, "Gear");
    assert!(at.ends_with("aaaa.html"));
    let Block::Table { head, rows, titles } = next() else {
        panic!()
    };
    assert_eq!(said(&head.as_ref().unwrap()[1]), "How many");
    assert_eq!((said(&rows[0][0]), *titles), ("Pegs".into(), true));
    let Block::Database(things) = next() else {
        panic!()
    };
    assert_eq!(said(&things.title), "Things");
    assert_eq!(things.columns, ["Name", "Kind", "Packed", "When"]);
    let row = &things.rows[0];
    assert!(row.page.as_ref().unwrap().ends_with("bbbb.html"));
    let cells: Vec<String> = row.cells.iter().map(|cell| said(cell)).collect();
    assert_eq!(cells, ["Tent", "Big, Old", "✓", "01-05-2026 – 03-05-2026"]);
    assert_eq!(text(next()), "Words in something new");
    assert_eq!(all.next(), None);
}

#[test]
fn a_page_of_a_database_has_its_properties() {
    let row = |kind: &str, name: &str, value: &str| {
        format!(
            "<tr class=\"property-row property-row-{kind}\"><th><span class=\"icon property-icon\">\
             <svg class=\"x\"></svg></span>{name}</th><td>{value}</td></tr>"
        )
    };
    let html = format!(
        "<article id=\"x\"><header><h1 class=\"page-title\">Tent</h1>\
         <table class=\"properties\"><tbody>{}{}{}{}{}</tbody></table></header>\
         <div class=\"page-body\"></div></article>",
        row("created_time", "Made", "<time>@March 4, 2021 5:06 AM</time>"),
        row("last_edited_time", "Changed", "<time>@August 9, 2022 10:11 PM</time>"),
        row("relation", "For", "<a href=\"a.html\"><span class=\"icon\">🏕️</span>A</a><a href=\"b.html\">B</a>"),
        row("rich_text", "Note", "see <a href=\"https://example.com/\">this</a>, <strong>now</strong>"),
        row("file", "Bill", "<span><a href=\"Tent/bill.pdf\">bill.pdf</a></span><span><a href=\"Tent/b.png\"><img src=\"Tent/b.png\"/></a></span>"),
    );
    let page = read(&html).unwrap();
    let at = |text: &str| NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").ok();
    assert_eq!(page.created, at("2021-03-04 05:06"));
    assert_eq!(page.edited, at("2022-08-09 22:11"));
    let values: Vec<String> = page.properties.iter().map(|p| said(&p.value)).collect();
    assert_eq!(
        values,
        [
            "04-03-2021 05:06",
            "09-08-2022 22:11",
            "A, B",
            "see this, now",
            "bill.pdf, Tent/b.png"
        ]
    );
    assert_eq!(page.properties[3].name, "Note");
    assert!(!page.is_bare(), "it has files");
}

#[test]
fn days_are_written_as_pm_does() {
    for (text, want) in [
        ("@January 1, 2024", "01-01-2024"),
        ("@January 1, 2024 3:52 PM", "01-01-2024 15:52"),
        (
            "@January 1, 2024 12:00 AM (GMT+1)",
            "01-01-2024 00:00 (GMT+1)",
        ),
        (
            "@January 1, 2024 3:00 PM → 4:30 PM",
            "01-01-2024 15:00 – 16:30",
        ),
        (
            "January 1, 2024 → January 3, 2024",
            "01-01-2024 – 03-01-2024",
        ),
        ("@1. Januar 2024", "1. Januar 2024"),
        ("@Today", "Today"),
    ] {
        assert_eq!(day_words(text), want);
    }
}

#[test]
fn nothing_but_an_exported_page_is_one() {
    assert!(read("<html><body><p>Hello</p></body></html>").is_none());
    assert!(read("<article><p>Hello</p></article>").is_none());
    assert!(read("").is_none());
}

/// A page comes from somebody's disk, and may have been made by anybody.
#[test]
fn a_page_that_is_odd_is_read_all_the_same() {
    let deep = format!("{}down here{}", "<div>".repeat(5000), "</div>".repeat(5000));
    assert_eq!(text(&body(&deep).blocks[0]), "down here");
    let deep = format!("{}down here", "<ul><li>a".repeat(3000));
    assert!(!body(&deep).blocks.is_empty());
    let deep = format!("<p>{}down here", "<span>".repeat(5000));
    assert_eq!(text(&body(&deep).blocks[0]), "down here");
    let page = body("<script>alert(1)</script><p onclick=\"x()\">a<style>b</style></p>");
    assert_eq!((page.blocks.len(), text(&page.blocks[0])), (1, "a".into()));
    // A name without a database, and two lists in one.
    let page = body("<h4 class=\"collection-title\">Lost</h4><p>a</p>");
    assert_eq!(text(&page.blocks[0]), "Lost");
    let page = body("<ol><li>a</li><li>b</li><ol><li>c</li></ol></ol>");
    assert_eq!(page.blocks.len(), 3);
}

/// Notion exports comments if it is told to. How they look there PM has never seen, so none may be lost wherever
/// they stand.
#[test]
fn comments_come_along_wherever_they_stand() {
    let html = "<html><body><article id=\"x\"><header><h1 class=\"page-title\">T</h1>\
        <div class=\"page-comments\"><div class=\"comment\"><span class=\"user\">Ada</span><p>In the head</p></div></div>\
        </header><div class=\"page-body\"><p>Text</p><div class=\"discussion\"><p>In the page</p></div></div>\
        <section><p>Behind it</p></section></article><div class=\"comments\"><p>At the end</p></div>\
        <span class=\"sans\"></span></body></html>";
    let page = read(html).unwrap();
    let said = |block: &Block| match block {
        Block::Quote { icon, inside } => {
            assert_eq!(icon.as_deref(), Some("💬"));
            inside.iter().map(text).collect::<Vec<_>>().join(" ")
        }
        other => text(other),
    };
    let all: Vec<String> = page.blocks.iter().map(said).collect();
    let want = [
        "Ada In the head",
        "Text",
        "In the page",
        "Behind it",
        "At the end",
    ];
    assert_eq!(all, want);
}
