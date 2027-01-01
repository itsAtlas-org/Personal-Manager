// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A page of Notion as Markdown, for PM's reader to show and its editor to change.
//!
//! This asks nobody anything: what another page is called in PM, and where a file went, it is told
//! ([`Around`]). Where Markdown has no such thing, the words stay and the shape goes: columns come one after
//! the other, a toggle is open, a callout is a quote. A file that isn't in the export leaves a line where it
//! stood, and is counted ([`Missed`]).

use super::inline::{address, fence, inline, link, one_line, plain, words, Stands};
use super::page::{Block, Database, Mark, Property, Run, Runs};
use crate::app_language::{say, say_with};

/// Where a link to another page leads: to its document in PM.
pub struct Target {
    pub title: String,
    pub address: String,
}

/// What became of a file in a page.
pub enum Placed {
    /// PM shows it: the name it has among PM's pictures.
    Picture(String),
    /// It is in the folder the person chose, under this path.
    InFolder(String),
    /// It isn't in the export.
    Nowhere,
}

/// What a row of a database is, beside its line in the table.
pub enum RowIs {
    /// It has a document of its own, at this address.
    Document(String),
    /// Nothing but its properties, some of which the table may not show.
    Only(Vec<Property>),
    /// It isn't in the export.
    Elsewhere,
}

/// What the text needs to know of the world round the page. An address is the one the export has.
pub trait Around {
    /// None: that is no page of the export.
    fn page(&mut self, at: &str) -> Option<Target>;
    fn row(&mut self, at: &str) -> RowIs;
    /// What a row with a document of its own has in its properties.
    fn properties(&mut self, at: &str) -> Vec<Property>;
    fn file(&mut self, at: &str, picture: bool) -> Placed;
}

/// How many files a page names that aren't in the export.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Missed(pub usize);

/// The blocks of a page as Markdown, without a line end at the end.
#[cfg(test)]
fn page(blocks: &[Block], around: &mut dyn Around, missed: &mut Missed) -> String {
    Writer { around, missed }.all(blocks)
}

/// The blocks of a page as Markdown, in the pieces between which a text that is too long may be cut.
pub fn pieces(blocks: &[Block], around: &mut dyn Around, missed: &mut Missed) -> Vec<String> {
    let all = Writer { around, missed }.blocks(blocks);
    all.into_iter().map(|piece| piece.text).collect()
}

/// The properties of a page above its own text, each that isn't empty.
pub fn above(properties: &[Property], around: &mut dyn Around, missed: &mut Missed) -> String {
    let lines = properties.iter().filter_map(|property| {
        let text = inline(&property.value, Stands::default(), around, missed);
        let name = words(
            &property.name,
            Stands {
                bold: true,
                ..Stands::default()
            },
        );
        // A text of several lines stays inside its point.
        (!text.is_empty()).then(|| format!("- {name}: {}", text.replace('\n', "\n  ")))
    });
    lines.collect::<Vec<_>>().join("\n")
}

/// A table longer than this is written as several.
const TABLE_BYTES: usize = 512 * 1024;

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

impl Writer<'_> {
    fn all(&mut self, blocks: &[Block]) -> String {
        let all = self.blocks(blocks).into_iter().map(|piece| piece.text);
        all.collect::<Vec<_>>().join("\n\n")
    }

    /// The blocks as pieces, a list as one.
    fn blocks(&mut self, blocks: &[Block]) -> Vec<Piece> {
        let mut out: Vec<Piece> = Vec::new();
        for block in blocks {
            for piece in self.block(block) {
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

    fn said(&mut self, runs: &[Run], stands: Stands) -> String {
        inline(runs, stands, self.around, self.missed)
    }

    fn block(&mut self, block: &Block) -> Vec<Piece> {
        let other = |text: String| Piece {
            shape: Shape::Other,
            text,
        };
        match block {
            Block::Text { runs, colour } => {
                let stands = Stands {
                    colour: colour.as_deref(),
                    ..Stands::default()
                };
                vec![other(self.said(runs, stands))]
            }
            Block::Heading {
                level,
                runs,
                colour,
            } => {
                let stands = Stands {
                    heading: true,
                    colour: colour.as_deref(),
                    ..Stands::default()
                };
                let text = self.said(runs, stands);
                if text.is_empty() {
                    return Vec::new();
                }
                vec![other(format!(
                    "{} {text}",
                    "#".repeat((*level).clamp(1, 6))
                ))]
            }
            Block::Item {
                mark,
                runs,
                colour,
                inside,
            } => {
                let stands = Stands {
                    colour: colour.as_deref(),
                    ..Stands::default()
                };
                let text = self.said(runs, stands);
                let (sign, shape, text) = match mark {
                    Mark::Bullet => ("- ".to_string(), Shape::Bullet, text),
                    Mark::Number(n) => (format!("{n}. "), Shape::Number, text),
                    Mark::Box(done) => {
                        // A box needs words beside it to be one.
                        let text = match (text.is_empty(), inside.is_empty()) {
                            (true, true) => return Vec::new(),
                            (true, false) => "…".to_string(),
                            _ => text,
                        };
                        let sign = if *done { "x" } else { " " };
                        ("- ".to_string(), Shape::Bullet, format!("[{sign}] {text}"))
                    }
                };
                vec![self.item(&sign, shape, text, inside)]
            }
            Block::Quote { icon, inside } => {
                let inside = self.all(inside);
                let text = match icon {
                    Some(icon) => format!("{icon} {inside}").trim_end().to_string(),
                    None => inside,
                };
                if text.is_empty() {
                    return Vec::new();
                }
                vec![other(quoted(&text))]
            }
            Block::Code { text, language } => vec![other(fenced(text, &self::language(language)))],
            Block::Formula(text) => vec![other(fenced(text, "latex"))],
            Block::Line => vec![other("---".into())],
            Block::Table { head, rows, titles } => {
                vec![other(self.table(head.as_deref(), rows, *titles))]
            }
            Block::Database(database) => self.database(database).into_iter().map(other).collect(),
            Block::File { at, picture, said } => {
                let name = plain(said);
                let stands = Stands::default();
                let file = placed(self.around, self.missed, at, Some(*picture), &name, stands);
                vec![other(file), other(self.said(said, stands))]
            }
            Block::Web { at, said } => {
                if let Some(page) = self.around.page(at) {
                    return vec![page_link(said, page)];
                }
                let text = match address(at) {
                    Some(to) => {
                        let text = if said.is_empty() { at } else { said };
                        link(text, &to, Stands::default())
                    }
                    None => words(said, Stands::default()),
                };
                vec![other(text)]
            }
            Block::Page { at, title } => match self.around.page(at) {
                Some(page) => vec![page_link(title, page)],
                None => {
                    let text = match address(at) {
                        Some(to) if !title.is_empty() => link(title, &to, Stands::default()),
                        Some(to) => link(&say("A page in Notion"), &to, Stands::default()),
                        None => words(title, Stands::default()),
                    };
                    let text = match text.is_empty() {
                        true => text,
                        false => format!("- {text}"),
                    };
                    let shape = Shape::Bullet;
                    vec![Piece { shape, text }]
                }
            },
        }
    }

    fn item(&mut self, mark: &str, shape: Shape, text: String, inside: &[Block]) -> Piece {
        let wide = mark.len();
        let mut out = format!("{mark}{}", indented(&text, wide).trim_start());
        let mut before = Shape::Bullet;
        for piece in self.blocks(inside) {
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

    fn table(&mut self, head: Option<&[Runs]>, rows: &[Vec<Runs>], titles: bool) -> String {
        let cell = Stands {
            cell: true,
            ..Stands::default()
        };
        let head: Vec<String> = head
            .into_iter()
            .flatten()
            .map(|runs| self.said(runs, cell))
            .collect();
        let rows: Vec<Vec<String>> = rows
            .iter()
            .map(|row| {
                let cells = row.iter().enumerate().map(|(i, runs)| {
                    let bold = titles && i == 0;
                    self.said(runs, Stands { bold, ..cell })
                });
                cells.collect()
            })
            .collect();
        grid(&head, &rows)
    }

    /// The table of a database, or several where it is long. The title of a row leads to its document where it
    /// has one, and a row that is only a line of this table has everything in it that the export knows of it.
    fn database(&mut self, database: &Database) -> Vec<String> {
        let cell = Stands {
            cell: true,
            ..Stands::default()
        };
        let mut columns = database.columns.clone();
        let mut rows: Vec<Vec<String>> = Vec::new();
        for row in &database.rows {
            let is = match &row.page {
                Some(at) => self.around.row(at),
                None => RowIs::Elsewhere,
            };
            let mut line: Vec<String> = Vec::new();
            for (i, runs) in row.cells.iter().enumerate() {
                line.push(match &is {
                    RowIs::Document(to) if i == row.title => {
                        let title = plain(runs);
                        let title = match title.is_empty() {
                            true => say("Untitled"),
                            false => title,
                        };
                        link(&title, to, cell)
                    }
                    RowIs::Only(_) if i == row.title => words(&plain(runs), cell),
                    _ => self.said(&named_only(runs), cell),
                });
            }
            if let RowIs::Only(properties) = is {
                for property in properties {
                    let text = self.said(&property.value, cell);
                    if text.is_empty() || database.columns.contains(&property.name) {
                        continue;
                    }
                    let known = columns.iter().skip(database.columns.len());
                    let at = match known.clone().position(|name| *name == property.name) {
                        Some(at) => database.columns.len() + at,
                        None => {
                            columns.push(property.name);
                            columns.len() - 1
                        }
                    };
                    if line.len() <= at {
                        line.resize(at + 1, String::new());
                    }
                    line[at] = text;
                }
            }
            rows.push(line);
        }
        // A column added for the rows that are only a line here is filled for the others too: an empty field
        // would say that they have no such thing.
        let added = &columns[database.columns.len()..];
        for (row, line) in database.rows.iter().zip(&mut rows) {
            let Some(at) = row.page.as_deref().filter(|_| !added.is_empty()) else {
                continue;
            };
            if !matches!(self.around.row(at), RowIs::Document(_)) {
                continue;
            }
            let properties = self.around.properties(at);
            line.resize(columns.len().max(line.len()), String::new());
            for (i, name) in added.iter().enumerate() {
                if let Some(property) = properties.iter().find(|p| p.name == *name) {
                    line[database.columns.len() + i] =
                        self.said(&named_only(&property.value), cell);
                }
            }
        }
        let mut out = Vec::new();
        let title = self.said(
            &database.title,
            Stands {
                heading: true,
                ..Stands::default()
            },
        );
        if !title.is_empty() {
            out.push(format!("### {title}"));
        }
        let title = database.rows.first().map_or(0, |row| row.title);
        out.extend(tables(&columns, rows, title));
        out
    }
}

/// Somebody's words, which mean nothing else in Markdown, on one line.
pub(crate) fn plain_words(text: &str) -> String {
    words(&one_line(text), Stands::default())
}

/// A table of plain words, or several where it is long.
pub(crate) fn plain_tables(columns: &[String], rows: Vec<Vec<String>>) -> Vec<String> {
    let stands = Stands {
        cell: true,
        ..Stands::default()
    };
    let columns: Vec<String> = columns.iter().map(|name| one_line(name)).collect();
    let rows = rows.into_iter().map(|row| {
        row.iter()
            .map(|cell| words(&one_line(cell), stands))
            .collect()
    });
    tables(&columns, rows.collect(), 0)
}

/// The table without the columns that are empty in every row.
fn tables(columns: &[String], rows: Vec<Vec<String>>, title: usize) -> Vec<String> {
    let has = |i: usize| {
        rows.iter()
            .any(|row| row.get(i).is_some_and(|c| !c.is_empty()))
    };
    let used: Vec<usize> = (0..columns.len())
        .filter(|&i| i == title || has(i))
        .collect();
    if used.is_empty() {
        return Vec::new();
    }
    let stands = Stands {
        cell: true,
        ..Stands::default()
    };
    let head: Vec<String> = used.iter().map(|&i| words(&columns[i], stands)).collect();
    let mut out = Vec::new();
    let mut some: Vec<Vec<String>> = Vec::new();
    let mut size = 0;
    for mut row in rows {
        let row: Vec<String> = used
            .iter()
            .map(|&i| row.get_mut(i).map(std::mem::take).unwrap_or_default())
            .collect();
        let wide: usize = row.iter().map(|cell| cell.len() + 3).sum();
        if size + wide > TABLE_BYTES && !some.is_empty() {
            out.push(grid(&head, &some));
            some.clear();
            size = 0;
        }
        size += wide;
        some.push(row);
    }
    out.push(grid(&head, &some));
    out
}

/// Files by their names: the row has a document of its own, and they are there.
fn named_only(runs: &[Run]) -> Runs {
    let named = runs.iter().map(|run| match &run.link {
        Some(at) if run.file => Run::plain(name_in(at)),
        _ => run.clone(),
    });
    named.collect()
}

/// A page or a database inside this one, as an item of a list, so that several stand together.
fn page_link(title: &str, page: Target) -> Piece {
    let title = if title.is_empty() { &page.title } else { title };
    let text = link(title, &page.address, Stands::default());
    Piece {
        shape: Shape::Bullet,
        text: format!("- {text}"),
    }
}

/// Put a file of the export where it belongs, and say where it is now. `picture` is what Notion took it for,
/// and its name decides where that isn't known.
pub(super) fn placed(
    around: &mut dyn Around,
    missed: &mut Missed,
    at: &str,
    picture: Option<bool>,
    said: &str,
    stands: Stands,
) -> String {
    let name = name_in(at);
    if let Some(page) = around.page(at) {
        return link(
            if said.is_empty() { &name } else { said },
            &page.address,
            stands,
        );
    }
    match around.file(at, picture.unwrap_or_else(|| is_picture(&name))) {
        Placed::Picture(at) => {
            let text = if said.is_empty() { &name } else { said };
            format!("![{}](pictures/{at})", picture_words(text))
        }
        Placed::InFolder(path) => format!("📎 {}", words(&path, stands)),
        Placed::Nowhere => {
            missed.0 += 1;
            let text = say_with("The file {name} isn't in the export.", &[("name", &name)]);
            format!("*({})*", words(&text, stands))
        }
    }
}

fn is_picture(name: &str) -> bool {
    let end = name.rsplit('.').next().unwrap_or_default().to_lowercase();
    ["png", "jpg", "jpeg", "gif", "webp"].contains(&end.as_str())
}

/// A table. Markdown wants a row of titles, so a table without one has an empty row there.
fn grid(head: &[String], rows: &[Vec<String>]) -> String {
    let wide = rows.iter().map(Vec::len).chain([head.len()]).max();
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

/// The name of a file, by its place in the export.
pub(super) fn name_in(at: &str) -> String {
    let at = at.trim_end_matches('/');
    let name = one_line(&decoded(at.rsplit('/').next().unwrap_or_default()));
    if name.is_empty() {
        say("File")
    } else {
        name
    }
}

/// An address with its `%20`s read.
pub(super) fn decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let digits = bytes.get(i + 1..i + 3).filter(|_| bytes[i] == b'%');
        let byte = digits
            .and_then(|two| std::str::from_utf8(two).ok())
            .and_then(|two| u8::from_str_radix(two, 16).ok());
        out.push(byte.unwrap_or(bytes[i]));
        i += if byte.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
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
        "plain text" | "plain" | "" => String::new(),
        "c++" => "cpp".into(),
        "c#" => "csharp".into(),
        "f#" => "fsharp".into(),
        "java/c/c++/c#" => "c".into(),
        "vb.net" | "visual basic" | "visual" => "vb".into(),
        "objective-c" => "objectivec".into(),
        other => other
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect(),
    }
}

#[cfg(test)]
#[path = "markdown_tests.rs"]
mod tests;
