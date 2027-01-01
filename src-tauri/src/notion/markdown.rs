// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A page of Notion as Markdown.
//!
//! Notion keeps a page as a tree of blocks. This turns the tree into one text that PM's reader shows and its
//! editor can change, without asking anybody anything: what another page is called in PM, and where a file
//! went, it is told ([`Around`]). Where Markdown has no such thing, the words stay and the shape goes:
//! columns come one after the other, a toggle is open, a callout is a quote.
//!
//! **Nothing is left out in silence.** A block whose content Notion doesn't give away leaves a line where it
//! stood, and is counted ([`Missed`]), so the person hears of it before they leave Notion.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::id::PageId;
use super::inline::{address, fence, inline, link, one_line, plain, words, Stands};
use crate::app_language::{say, say_with};

/// A block, and the blocks in it.
#[derive(Debug, Default)]
pub struct Node {
    pub block: Value,
    pub inside: Vec<Node>,
    /// Notion wouldn't give away what is in it.
    pub shut: bool,
}

/// Where a link to another page leads: to its document in PM, or still to Notion.
pub struct Target {
    /// Its title, where it is known.
    pub title: Option<String>,
    pub address: String,
}

/// What became of a file in a page.
pub enum Placed {
    /// PM shows it: the name it has among PM's pictures.
    Picture(String),
    /// It is in the folder the person chose, under this path.
    InFolder(String),
    /// It is still only at Notion, and will be gone when the page is.
    Nowhere,
}

/// A file somebody put into Notion.
pub struct FileRef<'a> {
    /// Where Notion has it, for an hour.
    pub url: &'a str,
    pub name: String,
    pub picture: bool,
}

/// What the text needs to know of the world round the page.
pub trait Around {
    /// `written` is the address the link had, for one that goes on leading to Notion.
    fn page(&mut self, id: &PageId, written: Option<&str>) -> Target;
    fn file(&mut self, file: &FileRef) -> Placed;
}

/// What didn't come over, and how often. The names are PM's, for the page to word (`lib/notion.ts`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Missed(pub BTreeMap<String, usize>);

impl Missed {
    pub fn add(&mut self, what: &str) {
        *self.0.entry(what.to_string()).or_default() += 1;
    }

    pub fn join(&mut self, other: &Missed) {
        for (what, n) in &other.0 {
            *self.0.entry(what.clone()).or_default() += n;
        }
    }
}

/// A button: it does something in Notion, and there is nothing to read.
pub const BUTTON: &str = "button";
/// A view of a database that lives on another page.
pub const VIEW: &str = "view";
/// A file that PM couldn't fetch, or had nowhere to put.
pub const FILE: &str = "file";
/// A part Notion doesn't give to other apps.
pub const SHUT: &str = "shut";
/// A kind of block this PM doesn't know.
pub const UNKNOWN: &str = "unknown";

/// The blocks of a page as Markdown, without a line end at the end.
#[cfg(test)]
fn page(nodes: &[Node], around: &mut dyn Around, missed: &mut Missed) -> String {
    Writer { around, missed }.all(nodes)
}

/// The blocks of a page as Markdown, in the pieces between which a text that is too long may be cut.
pub fn pieces(nodes: &[Node], around: &mut dyn Around, missed: &mut Missed) -> Vec<String> {
    let all = Writer { around, missed }.blocks(nodes);
    all.into_iter().map(|piece| piece.text).collect()
}

/// A list's items stand under each other, everything else with an empty line between.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Shape {
    Bullet,
    Number,
    Other,
}

struct Piece {
    shape: Shape,
    text: String,
}

struct Writer<'a> {
    around: &'a mut dyn Around,
    missed: &'a mut Missed,
}

fn indented(text: &str, by: usize) -> String {
    let pad = " ".repeat(by);
    text.split('\n')
        .map(|line| {
            if line.is_empty() {
                String::new()
            } else {
                format!("{pad}{line}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn quoted(text: &str) -> String {
    text.split('\n')
        .map(|line| format!("> {line}").trim_end().to_string())
        .collect::<Vec<_>>()
        .join("\n")
}

/// A note of PM's in the text: slanted, in brackets, so that nobody takes it for the page's own words.
fn note(text: &str) -> String {
    format!("*({})*", words(text, Stands::default()))
}

/// How deep blocks are followed. Notion's own limit for what can be made by hand is far below.
pub const DEEPEST: usize = 40;

impl Writer<'_> {
    fn all(&mut self, nodes: &[Node]) -> String {
        let mut out = String::new();
        for piece in self.blocks(nodes) {
            if !out.is_empty() {
                out.push_str("\n\n");
            }
            out.push_str(&piece.text);
        }
        out
    }

    /// The blocks as pieces, a list as one.
    fn blocks(&mut self, nodes: &[Node]) -> Vec<Piece> {
        let mut out: Vec<Piece> = Vec::new();
        let mut number = 0;
        for node in nodes {
            let counts = node.block["type"] == "numbered_list_item";
            number = match node.block["numbered_list_item"]["list_start_index"].as_u64() {
                Some(start) if counts => start,
                _ if counts => number + 1,
                _ => 0,
            };
            for piece in self.block(node, number) {
                if piece.text.is_empty() {
                    continue;
                }
                match out.last_mut() {
                    Some(last) if last.shape != Shape::Other && last.shape == piece.shape => {
                        // An item with an empty line in it needs one round it as well, or the list reads
                        // half tight and half loose.
                        let loose = [&last.text, &piece.text].iter().any(|t| t.contains("\n\n"));
                        last.text.push_str(if loose { "\n\n" } else { "\n" });
                        last.text.push_str(&piece.text);
                    }
                    _ => out.push(piece),
                }
            }
        }
        out
    }

    fn block(&mut self, node: &Node, number: u64) -> Vec<Piece> {
        let mut all = self.open_block(node, number);
        if node.shut && node.block["type"] != "child_database" {
            self.missed.add(SHUT);
            all.push(Piece {
                shape: Shape::Other,
                text: note(&say("Part of this is still only in Notion.")),
            });
        }
        all
    }

    fn open_block(&mut self, node: &Node, number: u64) -> Vec<Piece> {
        let kind = node.block["type"].as_str().unwrap_or_default();
        let own = &node.block[kind];
        let colour = own["color"].as_str();
        let stands = Stands {
            colour,
            ..Stands::default()
        };
        let other = |text: String| Piece {
            shape: Shape::Other,
            text,
        };
        match kind {
            "paragraph" => self.then_inside(own, stands, node),
            "heading_1" | "heading_2" | "heading_3" | "heading_4" => {
                let marks = "#".repeat(usize::from(kind.as_bytes()[8] - b'0'));
                let stands = Stands {
                    heading: true,
                    ..stands
                };
                let text = inline(&own["rich_text"], stands, self.around);
                let mut all = Vec::new();
                if !text.is_empty() {
                    all.push(other(format!("{marks} {text}")));
                }
                all.extend(self.blocks(&node.inside));
                all
            }
            "bulleted_list_item" | "toggle" => {
                let text = inline(&own["rich_text"], stands, self.around);
                vec![self.item("- ", Shape::Bullet, text, node)]
            }
            "numbered_list_item" => {
                let text = inline(&own["rich_text"], stands, self.around);
                vec![self.item(&format!("{number}. "), Shape::Number, text, node)]
            }
            "to_do" => {
                let text = inline(&own["rich_text"], stands, self.around);
                let done = own["checked"].as_bool().unwrap_or(false);
                // A box needs words beside it to be one.
                let text = match (text.is_empty(), node.inside.is_empty()) {
                    (true, true) => return Vec::new(),
                    (true, false) => "…".to_string(),
                    _ => text,
                };
                let text = format!("[{}] {text}", if done { "x" } else { " " });
                vec![self.item("- ", Shape::Bullet, text, node)]
            }
            "quote" | "callout" => {
                let icon = own["icon"]["emoji"].as_str().map(one_line);
                // A callout's own background is its frame, which the quote is already.
                let stands = Stands {
                    colour: colour.filter(|c| !c.ends_with("_background")),
                    ..stands
                };
                let said = inline(&own["rich_text"], stands, self.around);
                let said = match icon {
                    Some(icon) => format!("{icon} {said}").trim_end().to_string(),
                    None => said,
                };
                let inside = self.all(&node.inside);
                let text = match (said.is_empty(), inside.is_empty()) {
                    (_, true) => said,
                    (true, _) => inside,
                    _ => format!("{said}\n\n{inside}"),
                };
                if text.is_empty() {
                    return Vec::new();
                }
                vec![other(quoted(&text))]
            }
            "code" => {
                let code: String = own["rich_text"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|run| run["plain_text"].as_str())
                    .collect();
                let language = language(own["language"].as_str().unwrap_or_default());
                let mut all = vec![other(fenced(&code, &language))];
                all.extend(self.caption(own).map(other));
                all
            }
            "equation" => vec![other(fenced(
                own["expression"].as_str().unwrap_or_default(),
                "latex",
            ))],
            "divider" => vec![other("---".into())],
            "table" => vec![other(self.table(node))],
            "image" | "video" | "pdf" | "file" | "audio" => self
                .file(kind, own)
                .into_iter()
                .chain(self.caption(own))
                .map(other)
                .collect(),
            "bookmark" | "embed" | "link_preview" => {
                let to = own["url"].as_str().unwrap_or_default();
                vec![other(self.web_page(to, own))]
            }
            "child_page" => {
                let title = own["title"].as_str().unwrap_or_default();
                vec![self.page_link(node.block["id"].as_str(), title)]
            }
            "child_database" => {
                let title = own["title"].as_str().unwrap_or_default();
                if node.shut {
                    self.missed.add(VIEW);
                    let text = say("A view of a database on another page was here in Notion.");
                    return vec![other(note(&text))];
                }
                vec![self.page_link(node.block["id"].as_str(), title)]
            }
            "link_to_page" => {
                let id = ["page_id", "database_id", "data_source_id"]
                    .iter()
                    .find_map(|kind| own[kind].as_str());
                match id {
                    Some(id) => vec![self.page_link(Some(id), "")],
                    None => Vec::new(),
                }
            }
            "synced_block" | "column_list" | "column" => self.blocks(&node.inside),
            "tab" => {
                let mut all = Vec::new();
                for tab in &node.inside {
                    let runs = &tab.block["paragraph"]["rich_text"];
                    let name = words(
                        &plain(runs),
                        Stands {
                            bold: true,
                            ..Stands::default()
                        },
                    );
                    all.push(other(name));
                    all.extend(self.blocks(&tab.inside));
                }
                all
            }
            "meeting_notes" | "transcription" => {
                let title = words(
                    &plain(&own["title"]),
                    Stands {
                        heading: true,
                        ..Stands::default()
                    },
                );
                let mut all = Vec::new();
                if !title.is_empty() {
                    all.push(other(format!("## {title}")));
                }
                for part in &node.inside {
                    let inside = self.blocks(&part.inside);
                    if inside.is_empty() {
                        continue;
                    }
                    let name = match part.block["part"].as_str().unwrap_or_default() {
                        "summary" => say("Summary"),
                        "transcript" => say("Transcript"),
                        _ => say("Notes"),
                    };
                    all.push(other(format!("### {name}")));
                    all.extend(inside);
                }
                all
            }
            // They say nothing that isn't on the page already, or in its title.
            "table_of_contents" | "breadcrumb" => Vec::new(),
            "template" => self.button(),
            "unsupported" => match own["block_type"].as_str().unwrap_or_default() {
                "button" => self.button(),
                _ => self.unknown(),
            },
            // A new kind of block: whatever words it has are kept.
            _ => {
                let mut all = self.then_inside(own, stands, node);
                if all.iter().all(|piece| piece.text.is_empty()) {
                    return self.unknown();
                }
                self.missed.add(UNKNOWN);
                all.retain(|piece| !piece.text.is_empty());
                all
            }
        }
    }

    fn button(&mut self) -> Vec<Piece> {
        self.missed.add(BUTTON);
        Vec::new()
    }

    fn unknown(&mut self) -> Vec<Piece> {
        self.missed.add(UNKNOWN);
        let text = say("Something PM can't bring over was here in Notion.");
        vec![Piece {
            shape: Shape::Other,
            text: note(&text),
        }]
    }

    /// A paragraph and, after it, what is set in under it.
    fn then_inside(&mut self, own: &Value, stands: Stands, node: &Node) -> Vec<Piece> {
        let mut all = vec![Piece {
            shape: Shape::Other,
            text: inline(&own["rich_text"], stands, self.around),
        }];
        all.extend(self.blocks(&node.inside));
        all
    }

    fn item(&mut self, mark: &str, shape: Shape, text: String, node: &Node) -> Piece {
        let wide = mark.len();
        let mut out = format!("{mark}{}", indented(&text, wide).trim_start());
        let mut before = Shape::Bullet;
        for piece in self.blocks(&node.inside) {
            // A list goes straight under its item, other things need an empty line, which a second list
            // after them needs too.
            let tight = piece.shape != Shape::Other && before != Shape::Other;
            out = out.trim_end().to_string();
            out.push_str(if tight { "\n" } else { "\n\n" });
            out.push_str(&indented(&piece.text, wide));
            before = Shape::Other;
        }
        Piece {
            shape,
            text: out.trim_end().to_string(),
        }
    }

    fn caption(&mut self, own: &Value) -> Option<String> {
        let text = inline(&own["caption"], Stands::default(), self.around);
        (!text.is_empty()).then_some(text)
    }

    /// A page or a database inside this one, as an item of a list, so that several stand together.
    fn page_link(&mut self, id: Option<&str>, title: &str) -> Piece {
        let title = one_line(title);
        let text = match id.and_then(PageId::read) {
            Some(id) => {
                let to = self.around.page(&id, None);
                let title = Some(title).filter(|t| !t.is_empty()).or(to.title);
                let title = title.unwrap_or_else(|| say("A page in Notion"));
                link(&title, &to.address, Stands::default())
            }
            None => words(&title, Stands::default()),
        };
        Piece {
            shape: Shape::Bullet,
            text: if text.is_empty() {
                text
            } else {
                format!("- {text}")
            },
        }
    }

    fn web_page(&mut self, to: &str, own: &Value) -> String {
        let said = plain(&own["caption"]);
        match address(to) {
            Some(to_) => {
                let text = if said.is_empty() { to } else { &said };
                link(text, &to_, Stands::default())
            }
            None => words(&said, Stands::default()),
        }
    }

    fn file(&mut self, kind: &str, own: &Value) -> Option<String> {
        let (url, name) = file_of(own)?;
        let said = plain(&own["caption"]);
        if own["type"] == "external" {
            // It is on somebody else's site, and PM asks no site that a page names.
            let text = if said.is_empty() { name } else { said };
            return Some(link(&text, &address(url)?, Stands::default()));
        }
        let picture = kind == "image";
        Some(placed(
            &mut *self.around,
            self.missed,
            (url, &name, picture),
            &said,
        ))
    }

    fn table(&mut self, node: &Node) -> String {
        let own = &node.block["table"];
        let wide = own["table_width"].as_u64().unwrap_or(0) as usize;
        let titles = own["has_row_header"].as_bool().unwrap_or(false);
        let mut rows: Vec<Vec<String>> = Vec::new();
        for (n, row) in node.inside.iter().enumerate() {
            let cells = row.block["table_row"]["cells"].as_array();
            let head = n == 0 && own["has_column_header"].as_bool().unwrap_or(false);
            let cells = cells.into_iter().flatten().enumerate().map(|(i, runs)| {
                let stands = Stands {
                    cell: true,
                    bold: titles && i == 0 && !head,
                    colour: None,
                    heading: false,
                };
                inline(runs, stands, self.around)
            });
            rows.push(cells.collect());
        }
        let head = match own["has_column_header"].as_bool() {
            Some(true) if !rows.is_empty() => rows.remove(0),
            _ => Vec::new(),
        };
        grid(&head, &rows, wide)
    }
}

/// Fetch a file Notion has, and say where it is now. `file` is its address, its name, and whether it is a
/// picture.
pub(super) fn placed(
    around: &mut dyn Around,
    missed: &mut Missed,
    (url, name, picture): (&str, &str, bool),
    said: &str,
) -> String {
    let file = FileRef {
        url,
        name: name.to_string(),
        picture,
    };
    match around.file(&file) {
        Placed::Picture(at) => {
            let text = if said.is_empty() { name } else { said };
            format!("![{}](pictures/{at})", picture_words(text))
        }
        Placed::InFolder(path) => format!("📎 {}", words(&path, Stands::default())),
        Placed::Nowhere => {
            missed.add(FILE);
            note(&say_with(
                "The file {name} is still only in Notion.",
                &[("name", name)],
            ))
        }
    }
}

/// A table. Markdown wants a row of titles, so a table without one has an empty row there.
pub(super) fn grid(head: &[String], rows: &[Vec<String>], wide: usize) -> String {
    let wide = rows.iter().map(Vec::len).chain([head.len(), wide]).max();
    let wide = wide.unwrap_or(0).max(1);
    let line = |cells: &[String]| {
        let cell = |i: usize| cells.get(i).map(String::as_str).unwrap_or_default();
        let all: Vec<&str> = (0..wide).map(cell).collect();
        format!("| {} |", all.join(" | "))
    };
    let mut out = vec![line(head), format!("|{}", " --- |".repeat(wide))];
    out.extend(rows.iter().map(|row| line(row)));
    out.join("\n")
}

/// A file of Notion's or an address elsewhere, and what it is called.
pub(super) fn file_of(own: &Value) -> Option<(&str, String)> {
    let url = ["file", "external"]
        .iter()
        .find_map(|kind| own[kind]["url"].as_str())?;
    let given = own["name"].as_str().map(one_line).unwrap_or_default();
    let name = if given.is_empty() {
        name_in(url)
    } else {
        given
    };
    Some((url, name))
}

/// The name at the end of an address.
fn name_in(url: &str) -> String {
    let parsed = reqwest::Url::parse(url).ok();
    let last = parsed
        .as_ref()
        .and_then(|url| url.path_segments()?.next_back().map(str::to_string))
        .unwrap_or_default();
    let name = one_line(&decoded(&last));
    if name.is_empty() {
        say("File")
    } else {
        name
    }
}

/// A step of an address with its `%20`s read.
fn decoded(text: &str) -> String {
    let as_query = format!("https://x/?n={}", text.replace('+', "%2B"));
    let url = reqwest::Url::parse(&as_query).ok();
    let read = url.and_then(|url| Some(url.query_pairs().next()?.1.into_owned()));
    read.unwrap_or_else(|| text.to_string())
}

/// The words of a picture, as PM's editor takes them (`plainAlt` in src/lib/pictures.ts): none of the
/// characters that would end them, and no bar, behind which its width stands.
fn picture_words(text: &str) -> String {
    let kept: String = text
        .chars()
        .map(|c| match c {
            '[' | ']' | '\\' | '|' | '<' | '>' | '&' | '`' => ' ',
            c => c,
        })
        .collect();
    one_line(&kept).chars().take(300).collect()
}

fn fenced(code: &str, language: &str) -> String {
    let code = code.replace("\r\n", "\n");
    let fence = fence(&code);
    format!(
        "{fence}{language}\n{}\n{fence}",
        code.trim_end_matches('\n')
    )
}

/// Notion's name of a language as the word behind a fence.
fn language(name: &str) -> String {
    match name.to_lowercase().as_str() {
        "plain text" | "" => String::new(),
        "c++" => "cpp".into(),
        "c#" => "csharp".into(),
        "f#" => "fsharp".into(),
        "java/c/c++/c#" => "c".into(),
        "vb.net" | "visual basic" => "vb".into(),
        "objective-c" => "objectivec".into(),
        other => other
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect(),
    }
}

/// A day or a time of Notion's as PM writes one: `01-05-2026`, `01-05-2026 14:30`, and with both ends. The
/// time is the one written in Notion, whatever zone this computer is in.
pub(super) fn day_words(date: &Value) -> String {
    let one = |value: &Value| value.as_str().map(moment_words);
    match (one(&date["start"]), one(&date["end"])) {
        (Some(start), Some(end)) => format!("{start} – {end}"),
        (Some(one), None) | (None, Some(one)) => one,
        (None, None) => String::new(),
    }
}

pub(super) fn moment_words(text: &str) -> String {
    use chrono::{DateTime, NaiveDate};
    if let Ok(at) = DateTime::parse_from_rfc3339(text) {
        return at.format("%d-%m-%Y %H:%M").to_string();
    }
    match NaiveDate::parse_from_str(text, "%Y-%m-%d") {
        Ok(day) => day.format("%d-%m-%Y").to_string(),
        Err(_) => one_line(text),
    }
}

#[cfg(test)]
#[path = "markdown_tests.rs"]
mod tests;
