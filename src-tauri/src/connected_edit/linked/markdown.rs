// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A document of PM's own as the blocks the document engine speaks, and blocks as Markdown, with the tags
//! of the document editor for what Markdown has no marks for (`src/lib/markdownTags.ts`).
//!
//! The blocks are the engine's (`sidecar/pm_edit.py`), with three things of PM's: a picture is a run
//! `{"at": 0, "what": "pictures/<name>"}`, a ticked or open box is the first character of its item, and a
//! code block is one paragraph a line.
//!
//! [`read`] says where each block stands in the text, line by line, so that [`written`] can change one and
//! leave every other letter as the person wrote it.

use std::ops::Range;

use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use serde_json::{json, Map, Value};

use crate::connected_edit::join::{list, same};

pub(crate) const OPEN_BOX: &str = "☐ ";
pub(crate) const TICKED: &str = "☑ ";
const PICTURES: &str = "pictures/";
/// A document has no deeper lists than this.
const DEEPEST: u64 = 8;

/// A block and its lines in the text.
#[derive(Debug, Clone)]
pub(crate) struct Placed {
    pub block: Value,
    pub at: Range<usize>,
}

// --- Markdown as blocks --------------------------------------------------------------------------

#[derive(Default, Clone)]
struct Marks(Vec<(&'static str, Value)>);

impl Marks {
    fn run(&self, text: &str) -> Value {
        let mut run = Map::new();
        run.insert("x".into(), text.into());
        for (name, value) in &self.0 {
            run.insert((*name).into(), value.clone());
        }
        Value::Object(run)
    }
    fn off(&mut self, name: &str) {
        if let Some(at) = self.0.iter().rposition(|(held, _)| *held == name) {
            self.0.remove(at);
        }
    }
}

/// The mark an opening tag of the editor's stands for, or the name of the one a closing tag ends.
enum TextTag {
    On(&'static str, Value),
    Off(&'static str),
}

fn text_tag(html: &str) -> Option<TextTag> {
    let low = html.trim().to_ascii_lowercase();
    let coloured = |before: &str| {
        let rest = low.strip_prefix(before)?;
        let colour = rest.strip_suffix("\">")?.trim_end_matches(';').trim();
        full_colour(colour)
    };
    Some(match low.as_str() {
        "<u>" => TextTag::On("u", true.into()),
        "<sub>" => TextTag::On("v", "sub".into()),
        "<sup>" => TextTag::On("v", "sup".into()),
        "<mark>" => TextTag::On("h", "#fff176".into()),
        "</u>" => TextTag::Off("u"),
        "</sub>" | "</sup>" => TextTag::Off("v"),
        "</mark>" => TextTag::Off("h"),
        "</span>" => TextTag::Off("c"),
        _ => {
            if let Some(colour) = coloured("<span style=\"color:") {
                TextTag::On("c", colour.into())
            } else {
                let colour = coloured("<mark style=\"background-color:")
                    .or_else(|| coloured("<mark style=\"background:"))?;
                TextTag::On("h", colour.into())
            }
        }
    })
}

/// `#rrggbb`, also out of `#rgb`.
fn full_colour(colour: &str) -> Option<String> {
    let digits = colour.strip_prefix('#')?;
    if !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    match digits.len() {
        6 => Some(colour.to_string()),
        3 => Some(format!(
            "#{}",
            digits.chars().flat_map(|c| [c, c]).collect::<String>()
        )),
        _ => None,
    }
}

fn side(html: &str) -> Option<&'static str> {
    match html.trim().to_ascii_lowercase().as_str() {
        "<div align=\"center\">" => Some("center"),
        "<div align=\"right\">" => Some("right"),
        "<div align=\"justify\">" => Some("justify"),
        _ => None,
    }
}

/// A block that is being read.
struct Open {
    style: Option<String>,
    runs: Vec<Value>,
    at: Range<usize>,
}

struct Reader<'a> {
    text: &'a str,
    out: Vec<Placed>,
    /// Whether each list round this place is numbered.
    lists: Vec<bool>,
    /// What the next paragraph of an item begins with. `None`: it isn't an item's first.
    item: Option<&'static str>,
    quotes: usize,
    open: Option<Open>,
    marks: Marks,
    /// The address of a picture whose description is being read, and the description.
    picture: Option<(String, String)>,
    table: Option<Vec<Value>>,
    /// A `<div align="…">`, and where its line begins.
    side: Option<(&'static str, usize)>,
}

fn options() -> Options {
    Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS
}

/// The blocks of a text, in order, with the lines each stands on. What Markdown draws nothing for has none.
pub(crate) fn read(text: &str) -> Vec<Placed> {
    let mut reader = Reader {
        text,
        out: Vec::new(),
        lists: Vec::new(),
        item: None,
        quotes: 0,
        open: None,
        marks: Marks::default(),
        picture: None,
        table: None,
        side: None,
    };
    let mut events = Parser::new_ext(text, options()).into_offset_iter();
    while let Some((event, at)) = events.next() {
        match event {
            Event::Start(Tag::CodeBlock(_)) => {
                reader.close();
                let mut lines = Vec::new();
                for (event, line) in events.by_ref() {
                    match event {
                        Event::Text(words) => lines.push((words.to_string(), line)),
                        Event::End(TagEnd::CodeBlock) => break,
                        _ => {}
                    }
                }
                reader.code(&lines, &at);
            }
            other => reader.take(other, at),
        }
    }
    reader.close();
    reader.out
}

impl Reader<'_> {
    /// From the beginning of the line `at` begins on to the end of the one it ends on.
    fn lines(&self, at: &Range<usize>) -> Range<usize> {
        let start = self.text[..at.start].rfind('\n').map_or(0, |n| n + 1);
        let inside = self.text[at.clone()].trim_end_matches(['\n', '\r', ' ', '>']);
        let end = (at.start + inside.len()).max(start);
        let to = self.text[end..]
            .find('\n')
            .map_or(self.text.len(), |n| end + n);
        start..to
    }

    fn begin(&mut self, style: Option<String>, at: Range<usize>) {
        self.close();
        let mut runs = Vec::new();
        if let Some(box_) = self.item.filter(|box_| !box_.is_empty()) {
            runs.push(json!({ "x": box_ }));
        }
        self.open = Some(Open { style, runs, at });
    }

    fn place(&mut self, block: &mut Value) {
        if self.item.take().is_some() {
            let deep = (self.lists.len() as u64).saturating_sub(1).min(DEEPEST);
            block["li"] = json!({ "o": self.lists.last() == Some(&true), "l": deep });
        } else if self.quotes > 0 && block["s"].is_null() {
            block["s"] = "quote".into();
        }
    }

    fn close(&mut self) {
        let Some(open) = self.open.take() else {
            return;
        };
        self.marks = Marks::default();
        let mut block = json!({ "t": "p", "r": joined(open.runs) });
        if let Some(style) = open.style {
            block["s"] = style.into();
        }
        self.place(&mut block);
        let mut at = self.lines(&open.at);
        if let Some((side, from)) = self.side.take() {
            // The side holds for the one block between the two tags.
            let rest = &self.text[at.end..];
            let gap = rest.len() - rest.trim_start().len();
            if rest[gap..].to_ascii_lowercase().starts_with("</div>") {
                block["a"] = side.into();
                at = from..at.end + gap + "</div>".len();
            }
        }
        self.out.push(Placed { block, at });
    }

    fn code(&mut self, lines: &[(String, Range<usize>)], at: &Range<usize>) {
        let whole = self.lines(at);
        let text: String = lines.iter().map(|(words, _)| words.as_str()).collect();
        let text = text.strip_suffix('\n').unwrap_or(&text);
        // Each line of it has the place of the whole: it is written again as one.
        for line in text.split('\n') {
            let runs = if line.is_empty() {
                json!([])
            } else {
                json!([{ "x": line }])
            };
            let mut block = json!({ "t": "p", "s": "code", "r": runs });
            self.place(&mut block);
            self.out.push(Placed {
                block,
                at: whole.clone(),
            });
        }
    }

    fn push(&mut self, run: Value, at: &Range<usize>) {
        if let Some((_, alt)) = &mut self.picture {
            alt.push_str(run["x"].as_str().unwrap_or_default());
            return;
        }
        if self.open.is_none() {
            // An item whose text has no paragraph of its own round it.
            self.begin(None, at.clone());
        }
        if let Some(open) = &mut self.open {
            open.at.end = open.at.end.max(at.end);
            open.runs.push(run);
        }
    }

    fn take(&mut self, event: Event<'_>, at: Range<usize>) {
        match event {
            Event::Start(tag) => self.start(tag, at),
            Event::End(tag) => self.end(tag),
            Event::Text(words) => self.push(self.marks.run(&words), &at),
            Event::Code(words) => {
                let mut run = self.marks.run(&words);
                run["code"] = true.into();
                self.push(run, &at);
            }
            Event::InlineHtml(html) => match text_tag(&html) {
                Some(TextTag::On(name, value)) => self.marks.0.push((name, value)),
                Some(TextTag::Off(name)) => self.marks.off(name),
                None => self.push(self.marks.run(&html), &at),
            },
            Event::SoftBreak => self.push(self.marks.run(" "), &at),
            Event::HardBreak => self.push(self.marks.run("\n"), &at),
            Event::Rule => {
                self.close();
                self.item = None;
                let at = self.lines(&at);
                self.out.push(Placed {
                    block: json!({ "t": "rule" }),
                    at,
                });
            }
            Event::TaskListMarker(ticked) => {
                let first = if ticked { TICKED } else { OPEN_BOX };
                match &mut self.open {
                    Some(open) => open.runs.push(json!({ "x": first })),
                    None => self.item = Some(first),
                }
            }
            Event::Html(html) => self.html(&html, &at),
            _ => {}
        }
    }

    /// A line of HTML between blocks. The tags of a side are the editor's; anything else isn't drawn.
    fn html(&mut self, html: &str, at: &Range<usize>) {
        if let Some(side) = side(html) {
            self.side = Some((side, self.lines(at).start));
        }
    }

    fn start(&mut self, tag: Tag<'_>, at: Range<usize>) {
        match tag {
            Tag::Paragraph => self.begin(None, at),
            Tag::Heading { level, .. } => {
                let n = match level {
                    HeadingLevel::H1 => 1,
                    HeadingLevel::H2 => 2,
                    HeadingLevel::H3 => 3,
                    HeadingLevel::H4 => 4,
                    HeadingLevel::H5 => 5,
                    HeadingLevel::H6 => 6,
                };
                self.begin(Some(format!("h{n}")), at);
            }
            Tag::BlockQuote(_) => {
                self.close();
                self.quotes += 1;
            }
            Tag::List(first) => {
                self.close();
                self.item = None;
                self.lists.push(first.is_some());
            }
            Tag::Item => {
                self.close();
                self.item = Some("");
            }
            Tag::Strong => self.marks.0.push(("b", true.into())),
            Tag::Emphasis => self.marks.0.push(("i", true.into())),
            Tag::Strikethrough => self.marks.0.push(("s", true.into())),
            Tag::Link { dest_url, .. } => {
                self.marks.0.push(("href", dest_url.to_string().into()));
            }
            Tag::Image { dest_url, .. } => {
                self.picture = Some((dest_url.to_string(), String::new()));
            }
            Tag::Table(_) => {
                self.close();
                self.item = None;
                self.table = Some(Vec::new());
                self.open = None;
                self.out.push(Placed {
                    block: Value::Null,
                    at: self.lines(&at),
                });
            }
            Tag::TableHead | Tag::TableRow => {
                if let Some(rows) = &mut self.table {
                    rows.push(json!({ "c": [] }));
                }
            }
            Tag::TableCell => {
                self.marks = Marks::default();
                self.open = Some(Open {
                    style: None,
                    runs: Vec::new(),
                    at,
                });
            }
            _ => {}
        }
    }

    fn end(&mut self, tag: TagEnd) {
        match tag {
            TagEnd::Paragraph | TagEnd::Heading(_) => self.close(),
            TagEnd::BlockQuote(_) => {
                self.close();
                self.quotes -= 1;
            }
            TagEnd::List(_) => {
                self.close();
                self.lists.pop();
            }
            TagEnd::Item => {
                self.close();
                self.item = None;
            }
            TagEnd::Strong => self.marks.off("b"),
            TagEnd::Emphasis => self.marks.off("i"),
            TagEnd::Strikethrough => self.marks.off("s"),
            TagEnd::Link => self.marks.off("href"),
            TagEnd::Image => {
                let Some((address, alt)) = self.picture.take() else {
                    return;
                };
                let run = match address.strip_prefix(PICTURES) {
                    Some(name) if crate::pictures::is_name(name) => {
                        let (alt, wide) = alt_and_width(&alt);
                        let mut run = json!({ "at": 0, "what": address, "alt": alt });
                        if let Some(wide) = wide {
                            run["w"] = wide.into();
                        }
                        run
                    }
                    // One from somewhere else is its words, as everywhere in PM.
                    _ => self.marks.run(alt_and_width(&alt).0),
                };
                let at = self.open.as_ref().map_or(0..0, |open| open.at.clone());
                self.push(run, &at);
            }
            TagEnd::TableCell => {
                let runs = self.open.take().map_or_else(Vec::new, |open| open.runs);
                self.marks = Marks::default();
                let cell = json!({ "b": [{ "t": "p", "r": joined(runs) }] });
                if let Some(rows) = &mut self.table {
                    if let Some(cells) = rows.last_mut().and_then(|row| row["c"].as_array_mut()) {
                        cells.push(cell);
                    }
                }
            }
            TagEnd::Table => {
                if let Some(rows) = self.table.take() {
                    if let Some(placed) = self.out.iter_mut().rev().find(|p| p.block.is_null()) {
                        placed.block = json!({ "t": "table", "rows": rows });
                    }
                }
            }
            _ => {}
        }
    }
}

/// A picture's words as the editor writes them: what it shows, and how wide (`a map|400`).
fn alt_and_width(words: &str) -> (&str, Option<u64>) {
    match words.rsplit_once('|') {
        Some((alt, wide)) if (2..=4).contains(&wide.len()) => match wide.parse() {
            Ok(wide) => (alt, Some(wide)),
            Err(_) => (words, None),
        },
        _ => (words, None),
    }
}

/// Runs with the same look as one, and none empty.
pub(super) fn joined(runs: Vec<Value>) -> Vec<Value> {
    let look = |run: &Value| {
        let mut look = run.clone();
        crate::connected_edit::join::remove(&mut look, "x");
        look
    };
    let mut out: Vec<Value> = Vec::new();
    for run in runs {
        let Some(text) = run["x"].as_str().filter(|_| run["at"].is_null()) else {
            out.push(run);
            continue;
        };
        if text.is_empty() {
            continue;
        }
        match out.last_mut() {
            Some(last) if last["at"].is_null() && look(last) == look(&run) => {
                last["x"] = format!("{}{text}", last["x"].as_str().unwrap_or_default()).into();
            }
            _ => out.push(run),
        }
    }
    out
}

// --- blocks as Markdown --------------------------------------------------------------------------

fn is_heading(block: &Value) -> Option<usize> {
    match block["s"].as_str()? {
        "title" => Some(1),
        "subtitle" => Some(2),
        s => s
            .strip_prefix('h')?
            .parse()
            .ok()
            .filter(|n| (1..=6).contains(n)),
    }
}

fn is_listed(block: &Value) -> bool {
    block["li"].is_object() && block["t"] == "p"
}

fn is_code(block: &Value) -> bool {
    block["t"] == "p" && block["s"] == "code"
}

/// The blocks as Markdown.
pub(crate) fn markdown(blocks: &[Value]) -> String {
    let pieces: Vec<Piece> = blocks.iter().cloned().map(Piece::New).collect();
    written("", &[], &pieces)
}

/// A block of a text that is written again.
pub(crate) enum Piece {
    /// The `n`th block of the text, as it stands.
    Kept(usize),
    New(Value),
}

/// `text`, whose blocks are `placed`, with `pieces` for its blocks. What stays next to what it stood next to
/// keeps every letter, and everything between the two.
pub(crate) fn written(text: &str, placed: &[Placed], pieces: &[Piece]) -> String {
    // Lines of code that share one block stay only together.
    let whole = |n: usize| {
        let group: Vec<usize> = (0..placed.len())
            .filter(|&m| placed[m].at == placed[n].at)
            .collect();
        let first = pieces
            .iter()
            .position(|piece| matches!(piece, Piece::Kept(m) if *m == group[0]));
        first.is_some_and(|first| {
            group
                .iter()
                .enumerate()
                .all(|(i, m)| matches!(pieces.get(first + i), Some(Piece::Kept(k)) if k == m))
        })
    };
    let mut units: Vec<Unit> = Vec::new();
    for piece in pieces {
        let (block, from) = match piece {
            Piece::Kept(n) if whole(*n) => (&placed[*n].block, Some(*n)),
            Piece::Kept(n) => (&placed[*n].block, None),
            Piece::New(block) => (block, None),
        };
        match (units.last_mut(), from) {
            // The other lines of a block of code that stays.
            (Some(Unit::Same { at, last, .. }), Some(n)) if *at == placed[n].at => *last = n,
            (_, Some(n)) => units.push(Unit::Same {
                at: placed[n].at.clone(),
                first: n,
                last: n,
                listed: is_listed(&placed[n].block),
            }),
            (Some(Unit::Code(lines)), None) if is_code(block) && !is_listed(block) => {
                lines.push(words_of(block));
            }
            (_, None) if is_code(block) && !is_listed(block) => {
                units.push(Unit::Code(vec![words_of(block)]));
            }
            (_, None) => {
                let said = said(block);
                if !said.is_empty() {
                    units.push(Unit::Said(said, is_listed(block)));
                }
            }
        }
    }

    let mut out = String::new();
    for (n, unit) in units.iter().enumerate() {
        let before = n.checked_sub(1).map(|n| &units[n]);
        match (before, unit) {
            (None, Unit::Same { at, first: 0, .. }) => out.push_str(&text[..at.start]),
            (None, _) => {}
            (Some(Unit::Same { at: a, last, .. }), Unit::Same { at, first, .. })
                if last + 1 == *first && a.end <= at.start =>
            {
                out.push_str(&text[a.end..at.start]);
            }
            (Some(before), _) => {
                let tight = before.listed() && unit.listed();
                out.push_str(if tight { "\n" } else { "\n\n" });
            }
        }
        match unit {
            Unit::Same { at, last, .. } => {
                out.push_str(&text[at.clone()]);
                if n + 1 == units.len() && last + 1 == placed.len() {
                    out.push_str(&text[at.end..]);
                }
            }
            Unit::Said(said, _) => out.push_str(said),
            Unit::Code(lines) => out.push_str(&fenced(&lines.join("\n"))),
        }
    }
    out
}

enum Unit {
    Same {
        at: Range<usize>,
        first: usize,
        last: usize,
        listed: bool,
    },
    Said(String, bool),
    Code(Vec<String>),
}

impl Unit {
    fn listed(&self) -> bool {
        matches!(self, Unit::Same { listed: true, .. } | Unit::Said(_, true))
    }
}

fn words_of(block: &Value) -> String {
    let runs = list(block, "r").iter();
    runs.filter_map(|run| run["x"].as_str()).collect()
}

/// A fence longer than any in the text.
fn fenced(text: &str) -> String {
    let mut most = 0;
    for line in text.lines() {
        let ticks = line.trim_start().bytes().take_while(|b| *b == b'`').count();
        most = most.max(ticks);
    }
    let fence = "`".repeat((most + 1).max(3));
    format!("{fence}\n{text}\n{fence}")
}

/// One block as Markdown, which reads as that block again, or as near to it as Markdown has words for.
/// Empty for one that says nothing.
fn said(block: &Value) -> String {
    match block["t"].as_str() {
        Some("p") => {}
        Some("table") => return table(block),
        Some("rule") => return "---".into(),
        _ => return String::new(),
    }
    if is_code(block) && !is_listed(block) {
        return fenced(&words_of(block));
    }
    let runs = list(block, "r");
    if line(runs, true).trim().is_empty() {
        return String::new();
    }
    let marked = paragraph(block, &line(runs, true));
    // Marks that can't be told from the letters round them ("**a.**b") would be read as letters.
    if reads_as(&marked, block) {
        return marked;
    }
    paragraph(block, &line(runs, false))
}

/// Whether a block's Markdown has the block's words.
fn reads_as(said: &str, block: &Value) -> bool {
    let flat = |block: &Value| -> String {
        let runs = list(block, "r").iter();
        let words: String = runs
            .map(|run| run["x"].as_str().or(run["what"].as_str()).unwrap_or(" "))
            .collect();
        words.split_whitespace().collect::<Vec<_>>().join(" ")
    };
    // Deep in a list, an item alone is a block of code.
    let again = read(said.trim_start());
    again.len() == 1 && flat(&again[0].block) == flat(block)
}

fn paragraph(block: &Value, text: &str) -> String {
    let heading = is_heading(block).map(|n| format!("{} ", "#".repeat(n)));
    let text = match &heading {
        // A heading is one line.
        Some(marks) => {
            let mut text = text.replace("\\\n", " ");
            // Signs at its end would only close it.
            if text.ends_with('#') {
                text.insert(text.len() - 1, '\\');
            }
            format!("{marks}{text}")
        }
        None => text.to_string(),
    };
    if block["li"].is_object() {
        let deep =
            usize::try_from(block["li"]["l"].as_u64().unwrap_or(0).min(DEEPEST)).unwrap_or(0);
        let mark = if block["li"]["o"] == true {
            "1. "
        } else {
            "- "
        };
        let (mark, text) = if let Some(rest) = text.strip_prefix(OPEN_BOX) {
            (format!("{mark}[ ] "), rest.to_string())
        } else if let Some(rest) = text.strip_prefix(TICKED) {
            (format!("{mark}[x] "), rest.to_string())
        } else {
            (mark.to_string(), text)
        };
        let before = " ".repeat(deep * 3);
        let inside = if mark.starts_with('1') { "   " } else { "  " };
        let text = text.replace('\n', &format!("\n{before}{inside}"));
        return format!("{before}{mark}{text}");
    }
    let text = match block["a"].as_str() {
        Some(side @ ("center" | "right" | "justify")) if block["s"] != "quote" => {
            format!("<div align=\"{side}\">\n\n{text}\n\n</div>")
        }
        _ => text,
    };
    if block["s"] == "quote" {
        return format!("> {}", text.replace('\n', "\n> "));
    }
    text
}

/// The words of a paragraph, with their marks or without.
fn line(runs: &[Value], marks: bool) -> String {
    let mut out = String::new();
    for run in runs {
        let Some(text) = run["x"].as_str().filter(|_| run["at"].is_null()) else {
            if let Some(name) = run["what"].as_str().and_then(|w| w.strip_prefix(PICTURES)) {
                out.push_str(&picture(run, name));
            }
            continue;
        };
        // Marks hold on to words, not to the spaces round them.
        let words = text.trim();
        if words.is_empty() {
            out.push_str(&text.replace('\n', "\\\n"));
            continue;
        }
        let at = text.len() - text.trim_start().len();
        out.push_str(&text[..at].replace('\n', "\\\n"));
        let first = out.trim().is_empty() || out.ends_with('\n');
        if marks {
            out.push_str(&marked(run, words, first));
        } else {
            out.push_str(&escaped(words, first).replace('\n', "\\\n"));
        }
        out.push_str(&text[at + words.len()..].replace('\n', "\\\n"));
    }
    // Neither spaces nor a line's end mean anything round a paragraph.
    let mut out = out.trim();
    while let Some(rest) = out
        .strip_suffix("\\\n")
        .or_else(|| out.strip_prefix("\\\n"))
    {
        out = rest.trim();
    }
    if ends_in_a_break(out) {
        out = out[..out.len() - 1].trim_end();
    }
    out.to_string()
}

/// Whether the last character is the half of a line break that `trim` left.
fn ends_in_a_break(text: &str) -> bool {
    text.bytes().rev().take_while(|b| *b == b'\\').count() % 2 == 1
}

fn picture(run: &Value, name: &str) -> String {
    let alt: String = run["alt"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .map(|c| match c {
            '[' | ']' | '\\' | '|' | '<' | '>' | '&' | '`' | '\n' | '\r' | '*' | '_' | '~' => ' ',
            c => c,
        })
        .collect();
    let alt = alt.split_whitespace().collect::<Vec<_>>().join(" ");
    let wide = run["w"]
        .as_f64()
        .map(f64::round)
        .filter(|w| (24.0..=9999.0).contains(w));
    let wide = wide.map_or_else(String::new, |w| format!("|{w}"));
    format!("![{alt}{wide}]({PICTURES}{name})")
}

fn marked(run: &Value, words: &str, first: bool) -> String {
    let on = |name: &str| run[name] == true;
    let mut inner = if on("code") {
        code(words)
    } else {
        escaped(words, first).replace('\n', "\\\n")
    };
    for (is, with) in [(on("s"), "~~"), (on("i"), "*"), (on("b"), "**")] {
        if is {
            inner = format!("{with}{inner}{with}");
        }
    }
    if on("u") && !run["href"].is_string() {
        inner = format!("<u>{inner}</u>");
    }
    if let Some(tag @ ("sup" | "sub")) = run["v"].as_str() {
        inner = format!("<{tag}>{inner}</{tag}>");
    }
    if let Some(colour) = colour(&run["c"]).filter(|_| !run["href"].is_string()) {
        inner = format!(r#"<span style="color:{colour}">{inner}</span>"#);
    }
    if let Some(colour) = colour(&run["h"]) {
        inner = format!(r#"<mark style="background-color:{colour}">{inner}</mark>"#);
    }
    if let Some(href) = run["href"].as_str() {
        let href = href.replace(['<', '>', '\n', '\\'], "");
        inner = format!("[{inner}](<{href}>)");
    }
    inner
}

fn code(words: &str) -> String {
    let words = words.replace('\n', " ");
    let mut most = 0;
    let mut now = 0;
    for c in words.chars() {
        now = if c == '`' { now + 1 } else { 0 };
        most = most.max(now);
    }
    let ticks = "`".repeat(most + 1);
    let gap = if words.starts_with('`') || words.ends_with('`') {
        " "
    } else {
        ""
    };
    format!("{ticks}{gap}{words}{gap}{ticks}")
}

fn colour(value: &Value) -> Option<String> {
    full_colour(&value.as_str()?.to_ascii_lowercase())
}

fn table(block: &Value) -> String {
    let rows: Vec<Vec<String>> = list(block, "rows")
        .iter()
        .map(|row| list(row, "c").iter().map(cell).collect())
        .collect();
    let wide = rows.iter().map(Vec::len).max().unwrap_or(0);
    if wide == 0 {
        return String::new();
    }
    let mut out: Vec<String> = Vec::new();
    for (n, row) in rows.iter().enumerate() {
        let cells = (0..wide).map(|c| row.get(c).map_or("", String::as_str));
        out.push(format!("| {} |", cells.collect::<Vec<_>>().join(" | ")));
        if n == 0 {
            out.push(format!("|{}", " --- |".repeat(wide)));
        }
    }
    out.join("\n")
}

fn cell(cell: &Value) -> String {
    let paragraphs = list(cell, "b").iter().map(|b| match b["t"].as_str() {
        Some("p") => {
            let marked = line(list(b, "r"), true);
            let alone = json!({ "t": "p", "r": b["r"] });
            let words = if marked.is_empty() || reads_as(&marked, &alone) {
                marked
            } else {
                line(list(b, "r"), false)
            };
            words.replace("\\\n", " ")
        }
        _ => escaped(&crate::connected_edit::join::words(b), true).replace('\n', " "),
    });
    let words: Vec<String> = paragraphs.filter(|p| !p.trim().is_empty()).collect();
    words.join(" ").replace('|', "\\|")
}

/// Text that stays text in Markdown. `first`: it may stand at the beginning of a line.
fn escaped(text: &str, first: bool) -> String {
    let mut out = String::with_capacity(text.len());
    for (n, line) in text.split('\n').enumerate() {
        if n > 0 {
            out.push('\n');
        }
        let begins = first || n > 0;
        let digits = line.bytes().take_while(u8::is_ascii_digit).count();
        for (at, c) in line.char_indices() {
            let mark = begins && at == 0 && matches!(c, '#' | '-' | '+' | '>' | '=' | '|');
            let numbered = begins && digits > 0 && at == digits && matches!(c, '.' | ')');
            let entity = c == '&'
                && line[at + 1..]
                    .find(';')
                    .is_some_and(|end| (1..=32).contains(&end));
            if mark
                || numbered
                || entity
                || matches!(c, '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '~')
            {
                out.push('\\');
            }
            out.push(c);
        }
    }
    out
}

/// A block as it reads once it is Markdown: with nothing Markdown has no words for. `None` when nothing of
/// it is left.
pub(crate) fn as_said(block: &Value) -> Option<Value> {
    let level = block["li"]["l"].clone();
    let mut alone = block.clone();
    if alone["li"].is_object() {
        alone["li"]["l"] = 0.into();
    }
    if is_code(block) && words_of(block).is_empty() {
        return Some(json!({ "t": "p", "s": "code", "r": [] }));
    }
    let text = said(&alone);
    let mut read = read(&text);
    if read.len() != 1 {
        return None;
    }
    let mut out = read.remove(0).block;
    if out["li"].is_object() && level.is_u64() {
        out["li"]["l"] = level.as_u64().unwrap_or(0).min(DEEPEST).into();
    }
    Some(out)
}

/// Whether a text reads as `blocks`.
pub(crate) fn says(text: &str, blocks: &[Value]) -> bool {
    let read: Vec<Value> = read(text).into_iter().map(|placed| placed.block).collect();
    same(&read, blocks)
}

#[cfg(test)]
#[path = "markdown_tests.rs"]
mod tests;
