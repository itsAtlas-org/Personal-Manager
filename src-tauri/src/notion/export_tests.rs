// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An invented export, and what lies in what. `bring_tests.rs` brings the same one over.

use super::super::archive::tests::zipped;
use super::*;

pub const TRIP: &str = "11111111111111111111111111111111";
pub const GEAR: &str = "22222222222222222222222222222222";
pub const THINGS: &str = "33333333333333333333333333333333";
pub const TENT: &str = "44444444444444444444444444444444";
pub const ROPE: &str = "55555555555555555555555555555555";
pub const RECIPES: &str = "66666666666666666666666666666666";

pub fn sheet(id: &str, title: &str, properties: &str, body: &str) -> Vec<u8> {
    format!(
        "<html><body><article id=\"{id}\" class=\"page sans\"><header>\
         <h1 class=\"page-title\">{title}</h1><p class=\"page-description\"></p>\
         <table class=\"properties\"><tbody>{properties}</tbody></table></header>\
         <div class=\"page-body\">{body}</div></article></body></html>"
    )
    .into_bytes()
}

pub fn property(kind: &str, name: &str, value: &str) -> String {
    format!("<tr class=\"property-row property-row-{kind}\"><th>{name}</th><td>{value}</td></tr>")
}

/// A trip with a page, a database with two rows, a picture and two files, and a page beside it.
pub fn an_export() -> Vec<(String, Vec<u8>)> {
    let trip = format!("Trip {TRIP}");
    let link = |id: &str, title: &str, at: &str| {
        format!("<figure class=\"link-to-page\" id=\"{id}\"><a href=\"{at}\">{title}</a></figure>")
    };
    let row = |title: &str, id: &str, size: &str| {
        format!(
            "<tr><td class=\"cell-title\"><a href=\"Trip%20{TRIP}/Things/{title}%20{id}.html\">{title}</a></td>\
             <td>{size}</td><td></td></tr>"
        )
    };
    let body = format!(
        "<p>We leave on <time>@May 1, 2026</time>. See <a href=\"Trip%20{TRIP}/Gear%20{GEAR}.html#x\">the gear</a>, \
         <a href=\"https://www.notion.so/Rope-{ROPE}?pvs=4\">the rope</a> and \
         <a href=\"https://www.notion.so/Away-{}\">one far away</a>.</p>{}\
         <figure class=\"image\"><a href=\"Trip%20{TRIP}/lake.png\"><img src=\"Trip%20{TRIP}/lake.png\"/></a></figure>\
         <figure><div class=\"source\"><a href=\"Trip%20{TRIP}/map.pdf\">map.pdf</a></div></figure>\
         <figure><div class=\"source\"><a href=\"Trip%20{TRIP}/lost.pdf\">lost.pdf</a></div></figure>\
         <div class=\"collection-content\"><h4 class=\"collection-title\">Things</h4>\
         <table class=\"collection-content\"><thead><tr><th><svg class=\"typesTitle\"></svg>Name</th><th>Size</th>\
         <th>Empty</th></tr></thead><tbody>{}{}</tbody></table></div>",
        "7".repeat(32),
        link("g", "Gear", &format!("Trip%20{TRIP}/Gear%20{GEAR}.html")),
        row("Tent", TENT, "big"),
        row("Rope", ROPE, "small"),
    );
    let file = |name: String, bytes: Vec<u8>| (name, bytes);
    vec![
        file(
            "index.html".into(),
            b"<html><body><ul><li>Trip</li></ul></body></html>".to_vec(),
        ),
        file(format!("{trip}.html"), sheet(TRIP, "Trip", "", &body)),
        file(format!("{trip}/lake.png"), crate::web_picture::a_png(2, 2)),
        file(format!("{trip}/map.pdf"), b"%PDF a map".to_vec()),
        file(format!("{trip}/nobody.txt"), b"not named".to_vec()),
        file(
            format!("{trip}/Gear {GEAR}.html"),
            sheet(
                GEAR,
                "Gear",
                "",
                "<p>Back to <a href=\"../index.html\">the top</a></p>",
            ),
        ),
        file(
            format!("{trip}/Things {THINGS}.csv"),
            b"Name,Size\nTent,big".to_vec(),
        ),
        file(
            format!("{trip}/Things/Tent {TENT}.html"),
            sheet(
                TENT,
                "Tent",
                &(property("text", "Size", "big")
                    + &property(
                        "created_time",
                        "Made",
                        "<time>@March 4, 2021 5:06 AM</time>",
                    )
                    + &property(
                        "file",
                        "Bill",
                        "<span><a href=\"Tent/bill.pdf\">bill.pdf</a></span>",
                    )),
                "<p>Mend the zip first.</p>",
            ),
        ),
        file(
            format!("{trip}/Things/Tent/bill.pdf"),
            b"%PDF a bill".to_vec(),
        ),
        file(
            format!("{trip}/Things/Rope {ROPE}.html"),
            sheet(
                ROPE,
                "Rope",
                &(property("text", "Size", "small") + &property("text", "Hidden", "in the shed")),
                "",
            ),
        ),
        file(
            format!("Recipes {RECIPES}.html"),
            sheet(RECIPES, "Recipes", "", "<p>Soup</p>"),
        ),
    ]
}

pub fn saved(dir: &std::path::Path, files: &[(String, Vec<u8>)]) -> PathBuf {
    let files: Vec<(&str, &[u8])> = files.iter().map(|(n, b)| (n.as_str(), &b[..])).collect();
    let at = dir.join("Export.zip");
    std::fs::write(&at, zipped(&files)).unwrap();
    at
}

pub fn read(files: &[(String, Vec<u8>)]) -> Result<Export> {
    let dir = tempfile::tempdir().unwrap();
    let at = saved(dir.path(), files);
    Export::read(&[at], &mut |_, _| true).map(|all| all.unwrap())
}

fn sheet_of<'a>(export: &'a Export, title: &str) -> (usize, &'a Sheet) {
    let mut all = export.sheets.iter().enumerate();
    all.find(|(_, s)| s.title == title).unwrap()
}

#[test]
fn pages_lie_in_each_other_as_at_notion() {
    let export = read(&an_export()).unwrap();
    let path = |title: &str| -> Vec<&str> {
        let path = export.path(sheet_of(&export, title).0).into_iter();
        path.map(|n| export.sheets[n].title.as_str()).collect()
    };
    assert_eq!(export.sheets.len(), 5);
    assert_eq!(path("Gear"), ["Gear", "Trip"]);
    assert_eq!(path("Tent"), ["Tent", "Trip"]);
    assert_eq!(path("Recipes"), ["Recipes"]);
    let (trip, _) = sheet_of(&export, "Trip");
    let (rope, only) = sheet_of(&export, "Rope");
    assert_eq!(only.only_in, Some(trip), "it has nothing but its line");
    assert_eq!(export.holder(rope), trip);
    assert_eq!(sheet_of(&export, "Tent").1.only_in, None);
    assert_eq!(export.unnamed, 1);
    assert_eq!(export.document(trip, 1), document_of(TRIP, 1));
}

/// "Create folders for subpages" can be off, and newer exports leave the ids out.
#[test]
fn an_export_without_folders_or_ids_is_read_too() {
    let a = sheet(
        "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        "A",
        "",
        "<figure class=\"link-to-page\"><a href=\"B.html\">B</a></figure>",
    );
    let b = sheet(
        "x",
        "B",
        "",
        "<figure class=\"link-to-page\"><a href=\"A.html\">A</a></figure>",
    );
    let export = read(&[("A.html".into(), a), ("B.html".into(), b)]).unwrap();
    assert_eq!(export.sheets[0].key, "a".repeat(32));
    assert_eq!(export.sheets[1].key, "path:B.html");
    assert_eq!((export.sheets[0].up, export.sheets[1].up), (None, Some(0)));
}

#[test]
fn what_is_no_html_export_says_what_to_do() {
    let words = |files: &[(&str, &str)]| {
        let files: Vec<(String, Vec<u8>)> = files
            .iter()
            .map(|(n, t)| (n.to_string(), t.as_bytes().to_vec()))
            .collect();
        read(&files).err().unwrap().to_string()
    };
    assert_eq!(words(&[(&format!("Trip {TRIP}.md"), "# Trip")]), MARKDOWN);
    assert_eq!(
        words(&[("a.txt", "hello"), ("b.html", "<p>x</p>")]),
        NOT_ONE
    );
}
