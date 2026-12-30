// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An Outlook event's description. Outlook keeps every one as a whole HTML page, plain text too, with
//! fonts and sizes on each line; PM's editor reads plain lines, or the few tags Google's descriptions
//! use ([`description`](super::super::description)).
//!
//! [`read`] turns the page into that: the words as plain lines when nothing but fonts and paragraphs
//! dress them, PM's own tags when there is bold, a list or a link. It is an allow-list, so a page with
//! anything else in it (a table, a picture, a colour, a size that isn't body text) is handed on as it
//! is, inside a tag PM doesn't write: the editor then shows its words and offers only to replace them,
//! as it does for a Google description it can't write back. A font's name is the one thing dropped
//! without that.
//!
//! The page is someone else's text, read character by character in one pass and never run.

use serde_json::{json, Value};

use crate::calendar_write::description;

/// The tag a page PM can't write back is wrapped in: not one of the editor's, so
/// [`description::pm_can_edit`] says no.
const FOREIGN: &str = "section";

/// Outlook's `body` as the description the editor reads.
pub fn read(body: Option<&Value>) -> String {
    let text = |key: &str| {
        body.and_then(|b| b.get(key))
            .and_then(Value::as_str)
            .unwrap_or("")
    };
    let content = text("content");
    if !text("contentType").eq_ignore_ascii_case("html") {
        return as_lines(content.replace("\r\n", "\n").replace('\r', "\n"));
    }
    let mut reader = Reader::default();
    reader.read(content);
    if !reader.supported {
        return format!("<{FOREIGN}>{}</{FOREIGN}>", body_of(content));
    }
    reader.render()
}

/// A description from the editor as Graph's `body`.
pub fn write(text: &str) -> Value {
    if !description::is_html(text) {
        return json!({ "contentType": "text", "content": text });
    }
    // A line break in a formatted description draws as one, which a web page's doesn't.
    let content = text
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\n', "<br>");
    json!({ "contentType": "html", "content": content })
}

/// Plain lines, unless they'd read as formatting ("<b>" typed as words): those are escaped.
pub(crate) fn as_lines(text: String) -> String {
    let text = text.trim_end().to_string();
    if description::is_html(&text) {
        escape(&text).replace('\n', "<br>")
    } else {
        text
    }
}

/// What is between a page's `<body>` tags, or all of it.
fn body_of(page: &str) -> &str {
    let lower = page.to_ascii_lowercase();
    let start = lower
        .find("<body")
        .and_then(|at| lower[at..].find('>').map(|end| at + end + 1))
        .unwrap_or(0);
    let end = lower
        .rfind("</body")
        .filter(|end| *end >= start)
        .unwrap_or(page.len());
    page[start..end].trim()
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

// --- reading the characters ---

enum Token {
    Start {
        name: String,
        attrs: Vec<(String, String)>,
        closed: bool,
    },
    End(String),
    Text(String),
}

/// The names Outlook writes for characters; any other makes the page one PM doesn't write back.
const NAMED: &[(&str, &str)] = &[
    ("amp", "&"),
    ("lt", "<"),
    ("gt", ">"),
    ("quot", "\""),
    ("apos", "'"),
    ("nbsp", "\u{a0}"),
    ("copy", "\u{a9}"),
    ("reg", "\u{ae}"),
    ("trade", "\u{2122}"),
    ("hellip", "\u{2026}"),
    ("ndash", "\u{2013}"),
    ("mdash", "\u{2014}"),
    ("lsquo", "\u{2018}"),
    ("rsquo", "\u{2019}"),
    ("ldquo", "\u{201c}"),
    ("rdquo", "\u{201d}"),
    ("bull", "\u{2022}"),
    ("middot", "\u{b7}"),
    ("euro", "\u{20ac}"),
    ("pound", "\u{a3}"),
    ("deg", "\u{b0}"),
];

/// `s` with its character references read, and whether PM knew every one.
pub(crate) fn decode(s: &str) -> (String, bool) {
    let mut out = String::with_capacity(s.len());
    let mut known = true;
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let name_len = rest[1..]
            .bytes()
            .take(32)
            .take_while(|b| b.is_ascii_alphanumeric() || *b == b'#')
            .count();
        let name = &rest[1..=name_len];
        if name.is_empty() || rest.as_bytes().get(name_len + 1) != Some(&b';') {
            out.push('&');
            rest = &rest[1..];
            continue;
        }
        let read = match name.strip_prefix('#') {
            Some(number) => number
                .strip_prefix(['x', 'X'])
                .map_or_else(
                    || number.parse().ok(),
                    |hex| u32::from_str_radix(hex, 16).ok(),
                )
                .and_then(char::from_u32)
                .filter(|c| !c.is_control() || matches!(c, '\n' | '\t' | '\r'))
                .map(String::from),
            None => NAMED
                .iter()
                .find(|(n, _)| *n == name)
                .map(|(_, c)| (*c).to_string()),
        };
        match read {
            Some(c) => out.push_str(&c),
            None => {
                known = false;
                out.push_str(&rest[..name_len + 2]);
            }
        }
        rest = &rest[name_len + 2..];
    }
    out.push_str(rest);
    (out, known)
}

/// The elements whose content never shows.
const HIDDEN: &[&str] = &["head", "style", "script", "title"];

/// The page's tags and text, in order. Comments, declarations and hidden elements are left out.
struct Tokens<'a> {
    page: &'a str,
    at: usize,
    /// Every character reference so far was one PM knows.
    known: bool,
}

impl Tokens<'_> {
    fn next_of(&self, what: &str) -> Option<usize> {
        self.page[self.at..].find(what).map(|i| self.at + i)
    }

    /// Past the end tag of the hidden element `name`, or past the page.
    fn skip_hidden(&mut self, name: &str) {
        let bytes = self.page.as_bytes();
        let mut from = self.at;
        while let Some(at) = self.page[from..].find("</").map(|i| from + i) {
            let after = at + 2 + name.len();
            if bytes
                .get(at + 2..after)
                .is_some_and(|n| n.eq_ignore_ascii_case(name.as_bytes()))
            {
                self.at = self.page[at..]
                    .find('>')
                    .map_or(self.page.len(), |i| at + i + 1);
                return;
            }
            from = at + 2;
        }
        self.at = self.page.len();
    }

    fn attributes(&mut self) -> (Vec<(String, String)>, bool) {
        let b = self.page.as_bytes();
        let mut attrs = Vec::new();
        let mut closed = false;
        loop {
            while b
                .get(self.at)
                .is_some_and(|c| c.is_ascii_whitespace() || *c == b'/')
            {
                closed = b[self.at] == b'/';
                self.at += 1;
            }
            match b.get(self.at) {
                None => return (attrs, closed),
                Some(b'>') => {
                    self.at += 1;
                    return (attrs, closed);
                }
                Some(_) => closed = false,
            }
            let name = self.at;
            self.at += 1;
            while b
                .get(self.at)
                .is_some_and(|c| !c.is_ascii_whitespace() && !matches!(c, b'=' | b'>' | b'/'))
            {
                self.at += 1;
            }
            let name = self.page[name..self.at].to_ascii_lowercase();
            while b.get(self.at).is_some_and(u8::is_ascii_whitespace) {
                self.at += 1;
            }
            let mut value = "";
            if b.get(self.at) == Some(&b'=') {
                self.at += 1;
                while b.get(self.at).is_some_and(u8::is_ascii_whitespace) {
                    self.at += 1;
                }
                let start = self.at;
                match b.get(self.at) {
                    Some(q @ (b'"' | b'\'')) => {
                        let q = char::from(*q);
                        let end = self.page[start + 1..]
                            .find(q)
                            .map_or(self.page.len(), |i| start + 1 + i);
                        value = &self.page[start + 1..end];
                        self.at = (end + 1).min(self.page.len());
                    }
                    _ => {
                        while b
                            .get(self.at)
                            .is_some_and(|c| !c.is_ascii_whitespace() && *c != b'>')
                        {
                            self.at += 1;
                        }
                        value = &self.page[start..self.at];
                    }
                }
            }
            let (value, known) = decode(value);
            self.known &= known;
            attrs.push((name, value));
        }
    }
}

impl Iterator for Tokens<'_> {
    type Item = Token;

    fn next(&mut self) -> Option<Token> {
        loop {
            let b = self.page.as_bytes();
            if self.at >= b.len() {
                return None;
            }
            let next = b.get(self.at + 1).copied();
            let after = b.get(self.at + 2).copied();
            if b[self.at] == b'<' && matches!(next, Some(b'!' | b'?')) {
                let end = if self.page[self.at..].starts_with("<!--") {
                    self.next_of("-->").map(|i| i + 3)
                } else {
                    self.next_of(">").map(|i| i + 1)
                };
                self.at = end.unwrap_or(b.len());
                continue;
            }
            let end_tag = next == Some(b'/') && after.is_some_and(|c| c.is_ascii_alphabetic());
            let start_tag = next.is_some_and(|c| c.is_ascii_alphabetic());
            if b[self.at] == b'<' && (start_tag || end_tag) {
                self.at += if end_tag { 2 } else { 1 };
                let from = self.at;
                while b
                    .get(self.at)
                    .is_some_and(|c| !c.is_ascii_whitespace() && !matches!(c, b'>' | b'/'))
                {
                    self.at += 1;
                }
                let name = self.page[from..self.at].to_ascii_lowercase();
                let (attrs, closed) = self.attributes();
                if end_tag {
                    return Some(Token::End(name));
                }
                if HIDDEN.contains(&name.as_str()) {
                    if !closed {
                        self.skip_hidden(&name);
                    }
                    continue;
                }
                return Some(Token::Start {
                    name,
                    attrs,
                    closed,
                });
            }
            let from = self.at;
            // A `<` that opens nothing is text.
            self.at += self.page[self.at..]
                .chars()
                .next()
                .map_or(1, char::len_utf8);
            self.at = self.next_of("<").unwrap_or(b.len());
            let (text, known) = decode(&self.page[from..self.at]);
            self.known &= known;
            return Some(Token::Text(text));
        }
    }
}

// --- the page as PM's words ---

#[derive(Clone, Copy, PartialEq, Eq, Default)]
struct Style {
    bold: bool,
    italic: bool,
    underline: bool,
    /// Which of [`Reader::links`] the text is in.
    link: Option<usize>,
}

enum Item {
    Text(String, Style),
    /// Line breaks between what's before and after.
    Breaks(usize),
    OpenList(bool),
    CloseList(bool),
    OpenEntry,
    CloseEntry,
}

struct Open {
    name: String,
    outer: Style,
    /// A paragraph with the space browsers put after one.
    spaced: bool,
}

struct Reader {
    items: Vec<Item>,
    links: Vec<String>,
    stack: Vec<Open>,
    style: Style,
    /// Breaks owed before the next words.
    breaks: usize,
    /// Words are on the current line.
    line: bool,
    /// A space is owed before the next words on this line.
    space: bool,
    supported: bool,
}

impl Default for Reader {
    fn default() -> Self {
        Reader {
            items: Vec::new(),
            links: Vec::new(),
            stack: Vec::new(),
            style: Style::default(),
            breaks: 0,
            line: false,
            space: false,
            supported: true,
        }
    }
}

/// Deeper than this is no description someone wrote.
const MAX_DEPTH: usize = 200;

impl Reader {
    fn read(&mut self, page: &str) {
        let mut tokens = Tokens {
            page,
            at: 0,
            known: true,
        };
        while self.supported {
            let Some(token) = tokens.next() else { break };
            match token {
                Token::Text(text) => self.words(&text),
                Token::Start {
                    name,
                    attrs,
                    closed,
                } => self.start(name, &attrs, closed),
                Token::End(name) => self.end(&name),
            }
        }
        while !self.stack.is_empty() {
            self.close();
        }
        self.supported &= tokens.known;
    }

    fn words(&mut self, text: &str) {
        let mut out = String::new();
        for c in text.chars() {
            if c.is_ascii_whitespace() {
                self.space |= self.line;
                continue;
            }
            if self.breaks > 0 {
                self.items.push(Item::Breaks(self.breaks));
                self.breaks = 0;
            }
            if std::mem::take(&mut self.space) {
                out.push(' ');
            }
            self.line = true;
            out.push(c);
        }
        if out.is_empty() {
            return;
        }
        match self.items.last_mut() {
            Some(Item::Text(last, style)) if *style == self.style => last.push_str(&out),
            _ => self.items.push(Item::Text(out, self.style)),
        }
    }

    /// The end of a line that has words on it.
    fn end_line(&mut self) {
        if std::mem::take(&mut self.line) {
            self.breaks += 1;
        }
        self.space = false;
    }

    fn start(&mut self, name: String, attrs: &[(String, String)], closed: bool) {
        let attr = |key: &str| {
            attrs
                .iter()
                .find(|(n, _)| n == key)
                .map(|(_, v)| v.as_str())
        };
        let outer = self.style;
        let mut spaced = false;
        match name.as_str() {
            "br" => {
                self.breaks += 1;
                self.line = false;
                self.space = false;
                return;
            }
            "meta" | "link" | "base" | "wbr" => return,
            "html" | "body" | "span" | "font" | "o:p" | "b" | "strong" | "i" | "em" | "u" | "a" => {
            }
            "p" => {
                // A paragraph never holds another.
                while self.stack.iter().any(|o| o.name == "p") {
                    self.close();
                }
                self.end_line();
                spaced = !attr("class").is_some_and(|c| c.contains("Mso"));
            }
            "div" => self.end_line(),
            "ul" | "ol" => {
                self.end_line();
                self.boundary();
                self.items.push(Item::OpenList(name == "ol"));
            }
            "li" => {
                let list = self
                    .stack
                    .iter()
                    .rposition(|o| matches!(o.name.as_str(), "ul" | "ol"));
                let Some(list) = list else {
                    self.supported = false;
                    return;
                };
                while self.stack[list + 1..].iter().any(|o| o.name == "li") {
                    self.close();
                }
                self.end_line();
                self.boundary();
                self.items.push(Item::OpenEntry);
            }
            _ => {
                self.supported = false;
                return;
            }
        }
        match name.as_str() {
            "b" | "strong" => self.style.bold = true,
            "i" | "em" => self.style.italic = true,
            "u" => self.style.underline = true,
            "a" => {
                if let Some(href) = attr("href").map(str::trim).filter(|h| !h.is_empty()) {
                    if !kept_link(href) {
                        self.supported = false;
                    }
                    self.links.push(href.to_string());
                    self.style.link = Some(self.links.len() - 1);
                }
            }
            _ => {}
        }
        if let Some(css) = attr("style") {
            self.css(css, &mut spaced);
        }
        let in_link = self.style.link.is_some();
        let odd = attr("dir").is_some_and(|d| !d.eq_ignore_ascii_case("ltr"))
            || attr("align").is_some_and(|a| !a.eq_ignore_ascii_case("left"))
            || attr("color").is_some_and(|c| !in_link && !plain_ink(c))
            || (name == "font" && attr("size").is_some_and(|s| !matches!(s, "2" | "3")));
        self.supported &= !odd;
        if closed
            && !matches!(
                name.as_str(),
                "p" | "div" | "span" | "a" | "li" | "ul" | "ol"
            )
        {
            self.style = outer;
            return;
        }
        if self.stack.len() >= MAX_DEPTH {
            self.supported = false;
            return;
        }
        self.stack.push(Open {
            name,
            outer,
            spaced,
        });
    }

    /// One element's inline style: marks, or something that changes nothing PM shows. Anything else
    /// is a look PM would lose.
    fn css(&mut self, css: &str, spaced: &mut bool) {
        let in_link = self.style.link.is_some();
        for part in css.split(';') {
            let part = part.trim().to_ascii_lowercase();
            if part.is_empty() {
                continue;
            }
            let Some((property, value)) = part.split_once(':') else {
                self.supported = false;
                return;
            };
            let value = value.trim().trim_end_matches("!important").trim();
            let zero = |v: &str| {
                v.split_ascii_whitespace().all(|n| {
                    n == "auto" || n.trim_end_matches(char::is_alphabetic).parse() == Ok(0.0_f32)
                })
            };
            let fine = match property.trim() {
                "font-weight" => match value {
                    "bold" | "bolder" => {
                        self.style.bold = true;
                        true
                    }
                    "normal" | "inherit" | "initial" => {
                        self.style.bold &= value == "inherit";
                        true
                    }
                    n => n.parse::<u16>().is_ok_and(|n| {
                        self.style.bold = n >= 600;
                        true
                    }),
                },
                "font-style" => match value {
                    "italic" | "oblique" => {
                        self.style.italic = true;
                        true
                    }
                    "normal" | "initial" => {
                        self.style.italic = false;
                        true
                    }
                    v => v == "inherit",
                },
                "text-decoration" | "text-decoration-line" => match value {
                    "underline" => {
                        self.style.underline = true;
                        true
                    }
                    v => matches!(v, "none" | "inherit" | "initial"),
                },
                "color" => in_link || plain_ink(value),
                "background" | "background-color" => matches!(
                    value,
                    "white"
                        | "#fff"
                        | "#ffffff"
                        | "rgb(255, 255, 255)"
                        | "rgb(255,255,255)"
                        | "transparent"
                        | "inherit"
                        | "initial"
                        | "none"
                ),
                "font-size" => body_size(value),
                "margin" => {
                    let zeroes = zero(value);
                    *spaced &= !zeroes;
                    zeroes
                }
                "margin-top" | "margin-bottom" => {
                    *spaced &= !zero(value);
                    true
                }
                "margin-left" | "margin-right" | "padding" | "padding-left" | "text-indent"
                | "border" => value == "none" || zero(value),
                "text-align" => matches!(value, "left" | "start" | "initial" | "inherit"),
                "direction" => value == "ltr",
                "white-space" => matches!(value, "normal" | "inherit" | "initial"),
                "letter-spacing" | "word-spacing" | "text-transform" => {
                    matches!(value, "normal" | "none" | "inherit") || zero(value)
                }
                "font-family" | "line-height" | "word-wrap" | "overflow-wrap" | "word-break"
                | "box-sizing" | "orphans" | "widows" | "list-style-type" => true,
                "mso-list" => false,
                p => {
                    p.starts_with("mso-")
                        || p.starts_with("-webkit-")
                        || p.starts_with("-ms-")
                        || p.starts_with("font-variant")
                        || p.starts_with("font-feature")
                        || p.starts_with("font-stretch")
                }
            };
            if !fine {
                self.supported = false;
                return;
            }
        }
    }

    /// Where a list or one of its entries starts or ends: the line before it is over anyway, so only
    /// a blank line there is kept.
    fn boundary(&mut self) {
        let words_before = matches!(self.items.last(), Some(Item::Text(..) | Item::CloseList(_)));
        let owed = std::mem::take(&mut self.breaks);
        if words_before && owed > 1 {
            self.items.push(Item::Breaks(owed));
        }
    }

    fn end(&mut self, name: &str) {
        if !self.stack.iter().any(|o| o.name == name) {
            return;
        }
        loop {
            let last = self.stack.last().is_some_and(|o| o.name == name);
            self.close();
            if last {
                return;
            }
        }
    }

    fn close(&mut self) {
        let Some(open) = self.stack.pop() else {
            return;
        };
        match open.name.as_str() {
            "p" => {
                let words = self.line;
                self.end_line();
                self.breaks += usize::from(open.spaced && words);
            }
            "div" => self.end_line(),
            "li" => {
                self.end_line();
                self.breaks = 0;
                self.items.push(Item::CloseEntry);
            }
            "ul" | "ol" => {
                self.end_line();
                self.breaks = 0;
                self.items.push(Item::CloseList(open.name == "ol"));
            }
            _ => {}
        }
        self.style = open.outer;
    }

    /// Links whose words are their own address read as those words: Outlook makes one of every address
    /// typed in plain text.
    fn drop_typed_links(&mut self) {
        let mut words = vec![String::new(); self.links.len()];
        for item in &self.items {
            if let Item::Text(text, Style { link: Some(at), .. }) = item {
                words[*at].push_str(text);
            }
        }
        let typed: Vec<bool> = self
            .links
            .iter()
            .zip(&words)
            .map(|(href, words)| {
                let bare = |s: &str| {
                    let s = s.trim();
                    let s = s.strip_prefix("mailto:").unwrap_or(s);
                    s.trim_end_matches('/').to_string()
                };
                bare(href) == bare(words)
            })
            .collect();
        for item in &mut self.items {
            if let Item::Text(_, style) = item {
                if style.link.is_some_and(|at| typed[at]) {
                    style.link = None;
                    // Outlook underlines its own links.
                    style.underline = false;
                }
            }
        }
    }

    fn render(mut self) -> String {
        self.drop_typed_links();
        let formatted = self.items.iter().any(|item| match item {
            Item::Text(_, style) => *style != Style::default(),
            Item::Breaks(_) => false,
            _ => true,
        });
        let first = self
            .items
            .iter()
            .position(|i| !matches!(i, Item::Breaks(_)))
            .unwrap_or(self.items.len());
        let items = &self.items[first..];
        if !formatted {
            let mut text = String::new();
            for item in items {
                match item {
                    Item::Breaks(n) => text.push_str(&"\n".repeat(*n)),
                    Item::Text(words, _) => text.push_str(&words.replace('\u{a0}', " ")),
                    _ => {}
                }
            }
            let lines: Vec<&str> = text.split('\n').map(str::trim_end).collect();
            return as_lines(lines.join("\n"));
        }
        let mut out = String::new();
        let mut on = Style::default();
        let close = |out: &mut String, on: &mut Style| {
            for (is, tag) in [
                (on.underline, "</u>"),
                (on.italic, "</i>"),
                (on.bold, "</b>"),
                (on.link.is_some(), "</a>"),
            ] {
                if is {
                    out.push_str(tag);
                }
            }
            *on = Style::default();
        };
        for item in items {
            match item {
                Item::Text(words, style) => {
                    let mut style = *style;
                    // A link is underlined already.
                    style.underline &= style.link.is_none();
                    if style != on {
                        close(&mut out, &mut on);
                        if let Some(at) = style.link {
                            let href = escape(&self.links[at]).replace('"', "%22");
                            out.push_str(&format!("<a href=\"{href}\">"));
                        }
                        for (is, tag) in [
                            (style.bold, "<b>"),
                            (style.italic, "<i>"),
                            (style.underline, "<u>"),
                        ] {
                            if is {
                                out.push_str(tag);
                            }
                        }
                        on = style;
                    }
                    out.push_str(&escape(words));
                }
                Item::Breaks(n) => {
                    close(&mut out, &mut on);
                    out.push_str(&"<br>".repeat(*n));
                }
                Item::OpenList(ordered) | Item::CloseList(ordered) => {
                    close(&mut out, &mut on);
                    let slash = if matches!(item, Item::CloseList(_)) {
                        "/"
                    } else {
                        ""
                    };
                    let tag = if *ordered { "ol" } else { "ul" };
                    out.push_str(&format!("<{slash}{tag}>"));
                }
                Item::OpenEntry => {
                    close(&mut out, &mut on);
                    out.push_str("<li>");
                }
                Item::CloseEntry => {
                    close(&mut out, &mut on);
                    out.push_str("</li>");
                }
            }
        }
        close(&mut out, &mut on);
        out
    }
}

/// A link PM's editor writes back: a web, mail or phone address with nothing odd in it.
fn kept_link(href: &str) -> bool {
    let scheme = |s: &str| {
        href.get(..s.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(s))
    };
    (scheme("https://") || scheme("http://") || scheme("mailto:") || scheme("tel:"))
        && !href.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// The black, or nearly, that Outlook writes text in.
fn plain_ink(value: &str) -> bool {
    let value = value.trim().to_ascii_lowercase();
    if matches!(
        value.as_str(),
        "black" | "windowtext" | "inherit" | "initial" | "currentcolor"
    ) {
        return true;
    }
    let channels: Option<Vec<u8>> = if let Some(hex) = value.strip_prefix('#') {
        match hex.len() {
            _ if !hex.is_ascii() => None,
            3 => hex
                .chars()
                .map(|c| c.to_digit(16).map(|d| (d * 17) as u8))
                .collect(),
            6 => (0..3)
                .map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok())
                .collect(),
            _ => None,
        }
    } else {
        value
            .strip_prefix("rgb(")
            .and_then(|v| v.strip_suffix(')'))
            .map(|v| v.split(',').map(|n| n.trim().parse().ok()).collect())
            .unwrap_or(None)
    };
    channels.is_some_and(|c| c.len() == 3 && c.iter().all(|n| *n <= 0x36))
}

/// A size body text comes in: 10 to 12 points.
fn body_size(value: &str) -> bool {
    if matches!(
        value,
        "small" | "medium" | "inherit" | "initial" | "1em" | "100%"
    ) {
        return true;
    }
    let number = |unit: &str| value.strip_suffix(unit)?.trim().parse::<f32>().ok();
    let points = number("pt").or_else(|| number("px").map(|px| px * 0.75));
    points.is_some_and(|pt| (9.9..=12.1).contains(&pt))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn html(content: &str) -> String {
        read(Some(&json!({ "contentType": "html", "content": content })))
    }

    /// The pages Outlook makes of plain text, from each of its apps.
    #[test]
    fn plain_text_comes_out_of_its_page() {
        let rows = [
            (
                "<html><head>\r\n<meta http-equiv=\"Content-Type\" content=\"text/html; \
                 charset=utf-8\"><meta name=\"Generator\" content=\"Microsoft Exchange Server\">\
                 <!-- converted from text --><style><!-- .EmailQuote { margin-left: 1pt; } -->\
                 </style></head>\r\n<body>\r\n<font size=\"2\"><span style=\"font-size:11pt;\">\
                 <div class=\"PlainText\">Bring the notes<br>\r\n<br>\r\nAnd two &amp; a \
                 half&nbsp; cups</div></span></font>\r\n</body>\r\n</html>\r\n",
                "Bring the notes\n\nAnd two & a half  cups",
            ),
            (
                "<html><body><div style=\"font-family:Aptos,Arial; font-size:12pt; \
                 color:rgb(0,0,0)\">One</div><div style=\"font-size: 12pt;\"><br></div>\
                 <div>Two</div></body></html>",
                "One\n\nTwo",
            ),
            (
                "<div class=\"WordSection1\"><p class=\"MsoNormal\">One<o:p></o:p></p>\
                 <p class=\"MsoNormal\"><o:p>&nbsp;</o:p></p><p class=\"MsoNormal\">Two</p></div>",
                "One\n\nTwo",
            ),
            ("<p>One</p>\n<p>Two</p>", "One\n\nTwo"),
            (
                "<p style=\"margin:0\">One</p><p style=\"margin:0 0 0 0\">Two</p>",
                "One\nTwo",
            ),
            ("<html><body></body></html>", ""),
            ("One\n   two", "One two"),
            // An address typed as words comes back as those words.
            (
                "See <a href=\"https://example.com/\">https://example.com</a> or \
                 <a href=\"mailto:ann@example.com\">ann@example.com</a>",
                "See https://example.com or ann@example.com",
            ),
        ];
        for (page, want) in rows {
            assert_eq!(html(page), want, "{page}");
            assert!(description::pm_can_edit(want));
        }
        let text = json!({ "contentType": "text", "content": "One\r\nTwo\r\n" });
        assert_eq!(read(Some(&text)), "One\nTwo");
        assert_eq!(read(None), "");
    }

    #[test]
    fn formatting_pm_writes_is_kept_in_its_own_tags() {
        let rows = [
            (
                "<div><b>Agenda</b></div><ul><li>One</li><li><p>Two</p></li></ul><div>End</div>",
                "<b>Agenda</b><ul><li>One</li><li>Two</li></ul>End",
            ),
            (
                "<span style=\"font-weight:700; color:black\">Bold</span> and \
                 <span style=\"font-style:italic\">this</span>",
                "<b>Bold</b> and<i> this</i>",
            ),
            (
                "<a href=\"https://example.com/?a=1&amp;b=2\" style=\"color:#0563C1\"><u>site</u></a>",
                "<a href=\"https://example.com/?a=1&amp;b=2\">site</a>",
            ),
            (
                "One<br><br><ol><li>Two</ol><div><br></div>Three",
                "One<br><br><ol><li>Two</li></ol><br>Three",
            ),
            // Words that look like formatting stay words.
            ("a &lt;b&gt; c", "a &lt;b&gt; c"),
        ];
        for (page, want) in rows {
            assert_eq!(html(page), want, "{page}");
            assert!(description::is_html(want) && description::pm_can_edit(want));
            // Reading back what PM would send changes nothing.
            assert_eq!(read(Some(&write(want))), want);
        }
    }

    /// Anything PM can't write back leaves the page whole and closed to editing, its words still there.
    #[test]
    fn a_look_pm_would_lose_keeps_the_page() {
        for inner in [
            "<table><tr><td>One</td></tr></table>",
            "<img src=\"cid:1\">",
            "<h1>One</h1>",
            "<span style=\"color:red\">One</span>",
            "<span style=\"background-color:yellow\">One</span>",
            "<span style=\"font-size:24pt\">One</span>",
            "<font color=\"#ff0000\">One</font>",
            "<s>One</s>",
            "<p style=\"text-align:center\">One</p>",
            "<p style=\"margin-left:36pt\">One</p>",
            "<p class=\"MsoListParagraph\" style=\"mso-list:l0 level1 lfo1\">One</p>",
            "<a href=\"javascript:alert(1)\">One</a>",
            "<a href=\"file:///c:/x\">One</a>",
            "<div style=\"display:none\">One</div>",
            "<div dir=\"rtl\">One</div>",
            "One &alefsym;",
            "<li>One</li>",
            "<div style=\"odd\">One</div>",
        ] {
            let page = format!("<html><head><style>x</style></head><body>{inner}</body></html>");
            let out = html(&page);
            assert_eq!(out, format!("<section>{inner}</section>"));
            assert!(!description::pm_can_edit(&out), "{inner}");
        }
    }

    #[test]
    fn a_broken_or_hostile_page_is_still_read() {
        for page in [
            "<",
            "<b",
            "<a href=\"",
            "</",
            "<!--",
            "<style>never closed",
            "&",
            "&#;",
            "&#xffffffff;",
            "<b><i></b></i></p>",
            "<li><li><ul><li><ul></li>",
            "é<é>é</é>",
        ] {
            let _ = html(page);
        }
        let deep = "<div>".repeat(50_000);
        assert!(html(&deep).starts_with("<section>"));
        let many = "<b>x</b>\n".repeat(50_000);
        assert!(html(&many).starts_with("<b>x x"));
    }

    #[test]
    fn a_draft_goes_out_as_text_or_as_a_page() {
        assert_eq!(
            write("One\nTwo & three"),
            json!({ "contentType": "text", "content": "One\nTwo & three" })
        );
        assert_eq!(
            write("<b>One</b>\nTwo"),
            json!({ "contentType": "html", "content": "<b>One</b><br>Two" })
        );
    }
}
