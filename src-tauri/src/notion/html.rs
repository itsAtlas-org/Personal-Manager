// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One page of Notion's HTML export, read into the blocks of [`super::page`].
//!
//! Notion has no description of what it writes, and changes it. So whatever this doesn't know is walked through
//! for the words in it, and no words of a page are lost because they stand in something new. Nothing in a page
//! is run, loaded or asked for: it is text that is read.

use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
use dom_query::{Document, NodeRef};

use super::inline::one_line;
use super::page::{Block, Database, Mark, Page, Property, Row, Run, Runs};

/// How deep a page is followed. What lies deeper comes as plain words.
const DEEPEST: usize = 150;

/// What a page says. None: it isn't a page of a Notion export.
pub fn read(html: &str) -> Option<Page> {
    let document = Document::from(html);
    let article = document.select("article").nodes().first().copied()?;
    let first = |selector: &str| document.select(selector).nodes().first().copied();
    let title = first("article .page-title");
    if title.is_none() && first("article .page-body").is_none() {
        return None;
    }
    let mut page = Page {
        title: title
            .map(|node| one_line(&words(&node)))
            .unwrap_or_default(),
        blocks: everything(&document, &article),
        ..Page::default()
    };
    if let Some(about) = first("article header .page-description") {
        page.about = runs(&about);
    }
    for look in document
        .select("article header img.page-cover-image, article header .page-header-icon img")
        .nodes()
    {
        page.looks
            .extend(address(look, "src").filter(|at| !is_web(at)));
    }
    for row in document
        .select("article header table.properties tr")
        .nodes()
    {
        let (Some(name), Some(value)) = (child(row, "th"), child(row, "td")) else {
            continue;
        };
        let kind = class_after(row, "property-row-").unwrap_or_default();
        let value = cell(&value);
        let moment = value.first().and_then(|run| moment(&run.text));
        match kind.as_str() {
            "created_time" => page.created = moment,
            "last_edited_time" => page.edited = moment,
            _ => {}
        }
        page.properties.push(Property {
            name: one_line(&words(&name)),
            kind,
            value,
        });
    }
    Some(page)
}

/// What PM reads by itself ([`read`]), or leaves out.
const HEAD: [&str; 5] = [
    "page-cover-image",
    "page-header-icon",
    "page-title",
    "page-description",
    "properties",
];

/// The blocks of a page, wherever they stand: Notion can put comments beside the page's body.
fn everything(document: &Document, article: &NodeRef) -> Vec<Block> {
    let mut out = Out::default();
    for part in article.element_children() {
        if !part.has_name("header") {
            out.take(&part, 0);
            continue;
        }
        for more in part.element_children() {
            if !HEAD.iter().any(|class| more.has_class(class)) {
                out.take(&more, 0);
            }
        }
    }
    for part in document.select("body > *").nodes() {
        if !part.has_name("article") && !is_inline(part) {
            out.take(part, 0);
        }
    }
    out.flush();
    out.untitled();
    out.blocks
}

/// A comment, or several. Notion doesn't say how it writes them, so this goes by what they are called.
fn is_comment(node: &NodeRef) -> bool {
    let classes = node.class().unwrap_or_default();
    let named = |class: &str| {
        ["comment", "page-comment", "block-comment", "discussion"]
            .iter()
            .any(|start| class.starts_with(start))
    };
    classes.split_whitespace().any(named)
}

// --- blocks --------------------------------------------------------------------------------------------

const SKIPPED: [&str; 8] = [
    "style", "script", "svg", "head", "template", "noscript", "nav", "title",
];
const INLINE: [&str; 21] = [
    "a", "abbr", "b", "br", "code", "del", "em", "font", "i", "input", "label", "mark", "s",
    "small", "span", "strike", "strong", "sub", "sup", "time", "u",
];

fn tag(node: &NodeRef) -> String {
    node.node_name()
        .map(|name| name.to_string())
        .unwrap_or_default()
}

fn child<'a>(node: &NodeRef<'a>, name: &str) -> Option<NodeRef<'a>> {
    node.element_children()
        .into_iter()
        .find(|c| c.has_name(name))
}

fn inside<'a>(node: &NodeRef<'a>, fits: impl Fn(&NodeRef) -> bool) -> Option<NodeRef<'a>> {
    node.descendants_it().find(|n| n.is_element() && fits(n))
}

/// What a class of this node says behind `start`.
fn class_after(node: &NodeRef, start: &str) -> Option<String> {
    let classes = node.class()?;
    let found = classes
        .split_whitespace()
        .find_map(|class| class.strip_prefix(start));
    found.map(str::to_string)
}

/// A colour as Notion calls it: of the words, or behind them.
fn colour(node: &NodeRef, start: &str) -> Option<String> {
    let name = class_after(node, start)?;
    (name != "default").then(|| name.replace("teal", "green"))
}

fn block_colour(node: &NodeRef) -> Option<String> {
    colour(node, "block-color-")
}

fn address(node: &NodeRef, attr: &str) -> Option<String> {
    let at = node.attr(attr)?.trim().to_string();
    match at.chars().next()? {
        // A place on the same page.
        '#' => None,
        // A page that isn't in the export.
        '/' => Some(format!("https://www.notion.so{at}")),
        _ => Some(at),
    }
}

/// Whether an address leads out of the export.
pub fn is_web(at: &str) -> bool {
    let Some((scheme, rest)) = at.split_once(':') else {
        return false;
    };
    let named = scheme
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c));
    let other = [
        "mailto",
        "tel",
        "sms",
        "data",
        "javascript",
        "blob",
        "about",
    ];
    named && (rest.starts_with("//") || other.contains(&scheme.to_ascii_lowercase().as_str()))
}

/// Whether an element stands in a line of text, as far as what is in it goes too.
fn is_inline(node: &NodeRef) -> bool {
    let known = |n: &NodeRef| {
        let name = tag(n);
        INLINE.contains(&name.as_str()) || SKIPPED.contains(&name.as_str()) || name == "img"
    };
    let formula = |n: &NodeRef| n.has_class("katex") || n.has_class("notion-text-equation-token");
    if formula(node) {
        return true;
    }
    known(node)
        && !node.has_class("bookmark")
        && (node.descendants_it().filter(|n| n.is_element()))
            .all(|n| known(&n) || n.ancestors_it(None).any(|up| formula(&up)))
}

fn blocks(node: &NodeRef, deep: usize) -> Vec<Block> {
    Out::default().filled(node, deep)
}

#[derive(Default)]
struct Out {
    blocks: Vec<Block>,
    /// Text that stands between blocks.
    runs: Runs,
    /// What a database that comes next is called.
    title: Runs,
    /// This is a comment, and the ones in it are its answers.
    comment: bool,
}

impl Out {
    /// What is in a node.
    fn filled(mut self, node: &NodeRef, deep: usize) -> Vec<Block> {
        if deep > DEEPEST {
            self.runs.push(Run::plain(words(node)));
        } else {
            for child in node.children() {
                self.take(&child, deep);
            }
        }
        self.flush();
        self.untitled();
        self.blocks
    }

    fn flush(&mut self) {
        let runs = std::mem::take(&mut self.runs);
        self.text(runs, None);
    }

    /// What looked like the name of a database has none behind it.
    fn untitled(&mut self) {
        let title = std::mem::take(&mut self.title);
        self.text(title, None);
    }

    fn text(&mut self, runs: Runs, colour: Option<String>) {
        if !is_empty(&runs) {
            self.blocks.push(Block::Text { runs, colour });
        }
    }

    fn take(&mut self, node: &NodeRef, deep: usize) {
        if node.is_text() || (node.is_element() && is_inline(node)) {
            collect(node, &Run::default(), false, &mut self.runs, deep);
            return;
        }
        if !node.is_element() {
            return;
        }
        self.flush();
        let name = tag(node);
        if name != "table" && name != "div" {
            self.untitled();
        }
        match name.as_str() {
            _ if SKIPPED.contains(&name.as_str()) => {}
            "p" => self.text(runs(node), block_colour(node)),
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let runs = runs(node);
                if node.has_class("collection-title") {
                    self.title = runs;
                } else if !is_empty(&runs) {
                    self.blocks.push(Block::Heading {
                        level: usize::from(name.as_bytes()[1] - b'0'),
                        runs,
                        colour: block_colour(node),
                    });
                }
            }
            "ul" | "ol" => self.list(node, deep),
            "li" => self.blocks.push(item(node, Mark::Bullet, None, deep)),
            "details" => self.toggle(node, deep),
            "blockquote" => {
                let inside = coloured(blocks(node, deep + 1), block_colour(node));
                self.blocks.push(Block::Quote { icon: None, inside });
            }
            "pre" => self.code(node),
            "hr" => self.blocks.push(Block::Line),
            "table" if node.has_class("collection-content") => {
                let database = database(node, std::mem::take(&mut self.title));
                self.blocks.push(Block::Database(database));
            }
            "table" => self.blocks.push(table(node)),
            "img" | "video" | "audio" | "source" | "iframe" | "embed" => {
                if let Some(at) = address(node, "src") {
                    let said = node.attr_or("alt", "").to_string();
                    self.file(at, name == "img", vec![Run::plain(said)]);
                }
            }
            "a" if node.has_class("bookmark") => self.bookmark(node),
            "figure" => self.figure(node, deep),
            _ if node.has_class("callout") => self.callout(node, deep),
            _ if node.has_class("checkbox") => {}
            _ if !self.comment && is_comment(node) => {
                let mut inner = Out {
                    comment: true,
                    ..Out::default()
                };
                inner.take(node, deep + 1);
                inner.flush();
                if !inner.blocks.is_empty() {
                    self.blocks.push(Block::Quote {
                        icon: Some("💬".into()),
                        inside: inner.blocks,
                    });
                }
            }
            _ => {
                // A column, something set in, or what this doesn't know.
                let title = std::mem::take(&mut self.title);
                let mut inner = Out {
                    title,
                    comment: self.comment,
                    ..Out::default()
                }
                .filled(node, deep + 1);
                if let Some(colour) = block_colour(node) {
                    inner = coloured(inner, Some(colour));
                }
                self.blocks.extend(inner);
            }
        }
    }

    fn list(&mut self, node: &NodeRef, deep: usize) {
        let mut number = node
            .attr("start")
            .and_then(|n| n.trim().parse().ok())
            .unwrap_or(1u64);
        for li in node.element_children() {
            if !li.has_name("li") {
                // A list that lies straight in a list, which HTML doesn't allow and some write.
                self.take(&li, deep + 1);
                continue;
            }
            let only = child(&li, "details").filter(|_| node.has_class("toggle"));
            let boxed = li
                .element_children()
                .into_iter()
                .find(|n| n.has_class("checkbox"));
            let mark = match (&boxed, node.has_name("ol")) {
                (Some(one), _) => Mark::Box(one.has_class("checkbox-on")),
                (None, true) => Mark::Number(number),
                (None, false) => Mark::Bullet,
            };
            number += 1;
            if let Some(details) = only {
                self.toggle(&details, deep);
                continue;
            }
            self.blocks.push(item(&li, mark, block_colour(node), deep));
        }
    }

    /// It is open in PM: a point of a list with its content, or a heading with what it holds under it.
    fn toggle(&mut self, node: &NodeRef, deep: usize) {
        let summary = child(node, "summary");
        let said = summary.map(|s| runs(&s)).unwrap_or_default();
        let colour = summary
            .as_ref()
            .and_then(block_colour)
            .or_else(|| block_colour(node));
        let style = summary.and_then(|s| s.attr("style")).unwrap_or_default();
        let size = |n: &str| style.replace(' ', "").contains(&format!("font-size:{n}em"));
        let level = match () {
            _ if size("1.875") => Some(1),
            _ if size("1.5") => Some(2),
            _ if size("1.25") => Some(3),
            _ => None,
        };
        let mut rest = Out::default();
        for child in node.children().iter().filter(|c| !c.has_name("summary")) {
            rest.take(child, deep + 1);
        }
        rest.flush();
        match level {
            Some(level) if !is_empty(&said) => {
                let runs = said;
                self.blocks.push(Block::Heading {
                    level,
                    runs,
                    colour,
                });
                self.blocks.extend(rest.blocks);
            }
            _ => self.blocks.push(Block::Item {
                mark: Mark::Bullet,
                runs: said,
                colour,
                inside: rest.blocks,
            }),
        }
    }

    fn code(&mut self, node: &NodeRef) {
        let code = child(node, "code").unwrap_or(*node);
        let language = class_after(&code, "language-").unwrap_or_default();
        self.blocks.push(Block::Code {
            text: words(&code),
            language,
        });
    }

    fn file(&mut self, at: String, picture: bool, said: Runs) {
        let block = match is_web(&at) {
            true => {
                let said = one_line(&said.iter().map(|run| run.text.as_str()).collect::<String>());
                Block::Web { at, said }
            }
            false => Block::File { at, picture, said },
        };
        self.blocks.push(block);
    }

    fn bookmark(&mut self, node: &NodeRef) {
        let title = inside(node, |n| n.has_class("bookmark-title"));
        let said = title.map(|n| one_line(&words(&n))).unwrap_or_default();
        if let Some(at) = address(node, "href") {
            self.blocks.push(Block::Web { at, said });
        }
    }

    fn figure(&mut self, node: &NodeRef, deep: usize) {
        if node.has_class("callout") {
            return self.callout(node, deep);
        }
        let caption = inside(node, |n| n.has_name("figcaption"));
        let said = caption.map(|n| runs(&n)).unwrap_or_default();
        if node.has_class("equation") {
            if let Some(formula) = formula(node) {
                self.blocks.push(Block::Formula(formula));
                return self.text(said, None);
            }
        }
        if node.has_class("link-to-page") {
            if let Some(link) = inside(node, |n| n.has_name("a") && n.has_attr("href")) {
                self.blocks.push(Block::Page {
                    at: address(&link, "href").unwrap_or_default(),
                    title: one_line(&words(&link)),
                });
                return;
            }
        }
        if let Some(bookmark) = inside(node, |n| n.has_class("bookmark")) {
            self.bookmark(&bookmark);
            return self.text(said, None);
        }
        if node.has_class("image") {
            let image = inside(node, |n| n.has_name("img") && n.has_attr("src"));
            let link = inside(node, |n| n.has_name("a") && n.has_attr("href"));
            // The link leads to the whole picture, where the two differ.
            let at = link
                .and_then(|n| address(&n, "href"))
                .filter(|at| !is_web(at))
                .or_else(|| image.and_then(|n| address(&n, "src")))
                .or_else(|| link.and_then(|n| address(&n, "href")));
            if let Some(at) = at {
                return self.file(at, true, said);
            }
        }
        if let Some(source) = inside(node, |n| n.has_class("source")) {
            let link = match source.has_name("a") {
                true => Some(source),
                false => inside(&source, |n| n.has_name("a") && n.has_attr("href")),
            };
            if let Some(at) = link.and_then(|n| address(&n, "href")) {
                return self.file(at, false, said);
            }
        }
        // Whatever else stands in one: a table, a new kind of thing.
        self.blocks.extend(blocks(node, deep + 1));
    }

    fn callout(&mut self, node: &NodeRef, deep: usize) {
        let icon = inside(node, |n| n.has_class("icon"));
        let icon = icon
            .map(|n| one_line(&every_word(&n)))
            .filter(|i| !i.is_empty());
        // Its own background is its frame, which the quote is already.
        let colour = block_colour(node).filter(|c| !c.ends_with("_background"));
        self.blocks.push(Block::Quote {
            icon,
            inside: coloured(blocks(node, deep + 1), colour),
        });
    }
}

/// The colour of a whole, for the texts in it that have none of their own.
fn coloured(mut blocks: Vec<Block>, with: Option<String>) -> Vec<Block> {
    if with.is_some() {
        for block in &mut blocks {
            match block {
                Block::Text { colour, .. }
                | Block::Heading { colour, .. }
                | Block::Item { colour, .. }
                    if colour.is_none() =>
                {
                    colour.clone_from(&with);
                }
                _ => {}
            }
        }
    }
    blocks
}

fn item(node: &NodeRef, mark: Mark, list: Option<String>, deep: usize) -> Block {
    let mut inside = blocks(node, deep + 1);
    let mut colour = block_colour(node).or(list);
    let mut runs = Runs::new();
    if let Some(Block::Text { .. }) = inside.first() {
        if let Block::Text {
            runs: said,
            colour: own,
        } = inside.remove(0)
        {
            runs = said;
            colour = own.or(colour);
        }
    }
    Block::Item {
        mark,
        runs,
        colour,
        inside,
    }
}

// --- tables --------------------------------------------------------------------------------------------

/// The rows of a table, without those of a table in a cell.
fn rows<'a>(table: &NodeRef<'a>, part: &str) -> Vec<NodeRef<'a>> {
    let parts = table.element_children();
    let parts = parts.iter().filter(|n| n.has_name(part));
    parts
        .flat_map(|n| n.element_children())
        .filter(|n| n.has_name("tr"))
        .collect()
}

fn cells<'a>(row: &NodeRef<'a>) -> Vec<NodeRef<'a>> {
    let all = row.element_children().into_iter();
    all.filter(|n| n.has_name("td") || n.has_name("th"))
        .collect()
}

fn table(node: &NodeRef) -> Block {
    let read = |row: &NodeRef| cells(row).iter().map(cell).collect::<Vec<Runs>>();
    let head = rows(node, "thead").first().map(read);
    let body = rows(node, "tbody");
    let titles = body
        .first()
        .and_then(|row| cells(row).first().copied())
        .is_some_and(|first| first.has_class("simple-table-header") || first.has_name("th"));
    Block::Table {
        head,
        rows: body.iter().map(read).collect(),
        titles,
    }
}

fn database(node: &NodeRef, title: Runs) -> Database {
    let head = rows(node, "thead").first().map(cells).unwrap_or_default();
    let columns = head.iter().map(|n| one_line(&words(n))).collect();
    let named = head
        .iter()
        .position(|n| inside(n, |n| n.has_class("typesTitle")).is_some());
    let read = |row: &NodeRef| {
        let cells = cells(row);
        let own = cells.iter().position(|n| n.has_class("cell-title"));
        let title = own.or(named).unwrap_or(0);
        let page = cells
            .get(title)
            .and_then(|n| inside(n, |n| n.has_name("a") && n.has_attr("href")))
            .and_then(|n| address(&n, "href"));
        Row {
            page,
            cells: cells.iter().map(cell).collect(),
            title,
        }
    };
    Database {
        title,
        columns,
        rows: rows(node, "tbody").iter().map(read).collect(),
    }
}

// --- text ----------------------------------------------------------------------------------------------

/// The words in something, as they stand there.
fn words(node: &NodeRef) -> String {
    let runs = gathered(node, false);
    runs.into_iter().map(|run| run.text).collect()
}

/// The same with its signs.
fn every_word(node: &NodeRef) -> String {
    let texts = node.descendants_it().filter(|n| n.is_text());
    texts.map(|n| n.text().to_string()).collect()
}

fn runs(node: &NodeRef) -> Runs {
    gathered(node, false)
}

/// The value of a property, or a cell. Notion puts several (labels, people, pages, files) side by side.
fn cell(node: &NodeRef) -> Runs {
    gathered(node, true)
}

fn gathered(node: &NodeRef, value: bool) -> Runs {
    let mut out = Runs::new();
    for child in node.children() {
        collect(&child, &Run::default(), value, &mut out, 0);
    }
    out
}

fn is_empty(runs: &[Run]) -> bool {
    runs.iter()
        .all(|run| run.text.trim().is_empty() && !run.file)
}

fn push(out: &mut Runs, run: Run) {
    if run.text.is_empty() {
        return;
    }
    if let Some(last) = out.last_mut().filter(|last| !last.file && !run.file) {
        let same = Run {
            text: last.text.clone(),
            ..run.clone()
        };
        if same == *last {
            last.text.push_str(&run.text);
            return;
        }
    }
    out.push(run);
}

/// One of several values: a page, a file, a day, a label, somebody.
fn is_value(node: &NodeRef) -> bool {
    let own = ["a", "time", "img"].iter().any(|name| node.has_name(name));
    own || node.has_class("user")
        || node.has_class("selected-value")
        || (["span", "div"].iter().any(|name| node.has_name(name))
            && node.last_child().is_some_and(|last| is_value(&last)))
}

/// A comma, where a value stands straight behind another.
fn part(node: &NodeRef, value: bool, out: &mut Runs) {
    let mut at = Some(*node);
    while let Some(here) = at.filter(|n| value && !n.has_name("td")) {
        if let Some(before) = here.prev_sibling() {
            if is_value(&before) && !is_empty(out) {
                out.push(Run::plain(", "));
            }
            return;
        }
        at = here.parent();
    }
}

fn formula(node: &NodeRef) -> Option<String> {
    let tex = inside(node, |n| n.has_name("annotation"));
    let tex = tex
        .map(|n| one_line(&every_word(&n)))
        .filter(|t| !t.is_empty());
    tex.or_else(|| {
        // Without the one that is only for the eye, or everything would be there twice.
        let plain = inside(node, |n| n.has_class("katex-html")).unwrap_or(*node);
        Some(one_line(&every_word(&plain))).filter(|t| !t.is_empty())
    })
}

fn collect(node: &NodeRef, style: &Run, value: bool, out: &mut Runs, deep: usize) {
    let said = |text: String| Run {
        text,
        ..style.clone()
    };
    if node.is_text() {
        return push(out, said(node.text().to_string()));
    }
    if !node.is_element() {
        return;
    }
    let name = tag(node);
    if SKIPPED.contains(&name.as_str()) || node.has_class("icon") {
        return;
    }
    if deep > DEEPEST {
        return push(out, said(every_word(node)));
    }
    if node.has_class("katex") || node.has_class("notion-text-equation-token") {
        if let Some(text) = formula(node) {
            let code = true;
            push(out, Run { code, ..said(text) });
        }
        return;
    }
    if node.has_class("checkbox") {
        // Beside the words of a list it is the list's own.
        if value {
            let on = node.has_class("checkbox-on");
            push(out, said(if on { "✓" } else { "✗" }.into()));
        }
        return;
    }
    let mut style = style.clone();
    match name.as_str() {
        "br" => return push(out, said("\n".into())),
        "strong" | "b" => style.bold = true,
        "em" | "i" => style.italic = true,
        "del" | "s" | "strike" => style.strike = true,
        "u" => style.under = true,
        "code" => style.code = true,
        "mark" => {
            style.colour = match node.class() {
                Some(_) => colour(node, "highlight-"),
                None => Some("yellow_background".into()),
            };
        }
        "time" => {
            part(node, value, out);
            return push(out, said(day_words(&words(node))));
        }
        "img" => {
            // One of Notion's own little signs, or a picture in a value.
            if let Some(at) = address(node, "src").filter(|at| !is_web(at)) {
                part(node, value, out);
                out.push(Run {
                    text: at.clone(),
                    link: Some(at),
                    file: true,
                    ..Run::default()
                });
            }
            return;
        }
        "a" => {
            part(node, value, out);
            style.link = address(node, "href");
            let local = style.link.as_deref().is_some_and(|at| !is_web(at));
            let page = |at: &str| {
                let at = at.split(['#', '?']).next().unwrap_or_default();
                at.to_ascii_lowercase().ends_with(".html")
            };
            if local && !style.link.as_deref().is_some_and(page) {
                let text = one_line(&words(node));
                let text = match (text.is_empty(), &style.link) {
                    (true, Some(at)) => at.clone(),
                    _ => text,
                };
                let file = true;
                out.push(Run {
                    file,
                    text,
                    ..style
                });
                return;
            }
        }
        "span" if node.has_class("user") || node.has_class("selected-value") => {
            part(node, value, out)
        }
        "span" => {
            let look = node.attr_or("style", "").replace(' ', "");
            style.under |= look.contains("border-bottom:") || look.contains("underline");
        }
        "p" | "div" | "li" | "blockquote" | "figure" | "h1" | "h2" | "h3" => {
            // A line of its own, in a cell.
            if out.last().is_some_and(|run| !run.text.ends_with('\n')) {
                push(out, said("\n".into()));
            }
        }
        _ => {}
    }
    for child in node.children() {
        collect(&child, &style, value, out, deep + 1);
    }
}

// --- days ----------------------------------------------------------------------------------------------

/// A day or a time of Notion's as PM writes one: `01-05-2026`, `01-05-2026 14:30`, and with both ends. The
/// time is the one written in Notion, whatever zone this computer is in. What PM can't read stays as it is.
fn day_words(text: &str) -> String {
    let ends = text
        .split('→')
        .map(|one| one.trim().trim_start_matches('@'));
    let ends = ends.map(|one| match when(one) {
        (Some(at), zone) => format!("{at}{zone}"),
        (None, _) => one_line(one),
    });
    ends.collect::<Vec<_>>().join(" – ")
}

fn when(text: &str) -> (Option<String>, String) {
    let text = one_line(text);
    let (text, zone) = match text.split_once(" (") {
        Some((text, zone)) => (text.to_string(), format!(" ({zone}")),
        None => (text, String::new()),
    };
    if let Some(at) = moment(&text) {
        return (Some(at.format("%d-%m-%Y %H:%M").to_string()), zone);
    }
    let day = ["%B %d, %Y", "%Y-%m-%d", "%Y/%m/%d"]
        .iter()
        .find_map(|how| NaiveDate::parse_from_str(&text, how).ok());
    if let Some(day) = day {
        return (Some(day.format("%d-%m-%Y").to_string()), zone);
    }
    // The end of something on the same day.
    let time = NaiveTime::parse_from_str(&text, "%I:%M %p").ok();
    (time.map(|time| time.format("%H:%M").to_string()), zone)
}

fn moment(text: &str) -> Option<NaiveDateTime> {
    let text = one_line(text.trim().trim_start_matches('@'));
    let text = text.split(" (").next()?;
    let hows = [
        "%B %d, %Y %I:%M %p",
        "%B %d, %Y %H:%M",
        "%Y-%m-%d %H:%M",
        "%Y/%m/%d %I:%M %p",
        "%Y/%m/%d %H:%M",
        // What `day_words` made of it.
        "%d-%m-%Y %H:%M",
    ];
    hows.iter()
        .find_map(|how| NaiveDateTime::parse_from_str(text, how).ok())
}

#[cfg(test)]
#[path = "html_tests.rs"]
pub(super) mod tests;
