// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mail's page, made safe to show. Pure: HTML in, a tree of PM's own out.
//!
//! What a sender wrote is never handed to a browser as markup (INVARIANTS.md I-23, I-47). PM reads it
//! here, letter by letter, and makes a tree of its own from a short list of elements, attributes and
//! styles. Whatever isn't on a list isn't in the tree: no script, form, frame, sound or film, no event
//! handler, nothing that can place itself over PM, and no address but that of a link. The page draws the
//! tree one element at a time, and a word stays a word whatever is in it.
//!
//! A picture is named by its number in the mail. Where it is from stays here: PM fetches it, or doesn't.

use mail_parser::decoders::html::add_html_token;
use serde::Serialize;

use super::shape::sent_name;
use super::text::{hides, web_address, Tag, Tags, VOID};

/// The most of a page PM reads.
const MAX_PAGE: usize = 2 * 1024 * 1024;
/// The most elements and texts of one mail. The longest newsletters have a few thousand.
const MAX_NODES: usize = 20_000;
/// The deepest PM goes. What is deeper stands in the last one.
const MAX_DEPTH: usize = 120;
const MAX_PICTURES: usize = 200;
const MAX_SHEET: usize = 120 * 1024;
const MAX_VALUE: usize = 300;
/// A picture sent within the page itself, as letters.
const MAX_WRITTEN: usize = 3 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Node {
    Words(String),
    Element(Element),
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Element {
    pub tag: &'static str,
    /// Its attributes, each from the list and with a value that can only be one.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attrs: Vec<(&'static str, String)>,
    /// Its styles, by the names CSS has for them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub style: Vec<(&'static str, String)>,
    /// Which of the mail's pictures it shows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picture: Option<usize>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub inside: Vec<Node>,
}

/// Where a picture of the page is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Picture {
    /// Sent with the mail, under this name.
    Sent(String),
    /// Written in the page itself, in base64.
    Written(String),
    /// On the web: fetching it can tell the sender that the mail was opened.
    Web(String),
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Page {
    pub nodes: Vec<Node>,
    /// The page's own style sheet, as far as it is on the lists.
    pub sheet: String,
    pub pictures: Vec<Picture>,
}

impl Page {
    /// Whether there is anything to see in it.
    pub fn is_empty(&self) -> bool {
        fn seen(nodes: &[Node]) -> bool {
            nodes.iter().any(|n| match n {
                Node::Words(w) => !w.trim().is_empty(),
                Node::Element(e) => e.picture.is_some() || seen(&e.inside),
            })
        }
        !seen(&self.nodes)
    }
}

/// The elements PM draws.
const TAGS: [&str; 73] = [
    "a",
    "abbr",
    "address",
    "article",
    "aside",
    "b",
    "bdi",
    "bdo",
    "big",
    "blockquote",
    "br",
    "caption",
    "center",
    "cite",
    "code",
    "col",
    "colgroup",
    "dd",
    "del",
    "dfn",
    "div",
    "dl",
    "dt",
    "em",
    "figcaption",
    "figure",
    "font",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "i",
    "img",
    "ins",
    "kbd",
    "li",
    "main",
    "mark",
    "ol",
    "p",
    "pre",
    "q",
    "s",
    "samp",
    "section",
    "small",
    "span",
    "strike",
    "strong",
    "sub",
    "sup",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "time",
    "tr",
    "tt",
    "u",
    "ul",
    "var",
    "wbr",
    "nav",
    "details",
    "summary",
    "dir",
];

/// Elements that go with all that is in them.
const GONE: [&str; 9] = [
    "svg", "math", "object", "applet", "select", "datalist", "canvas", "audio", "map",
];

/// Elements a browser reads as letters up to their end tag: no tag in them is one.
const LETTERS: [&str; 10] = [
    "script", "style", "title", "textarea", "noscript", "iframe", "noembed", "noframes", "xmp",
    "template",
];

/// Elements that end a paragraph by beginning.
const BLOCKS: [&str; 27] = [
    "address",
    "article",
    "aside",
    "blockquote",
    "center",
    "details",
    "dir",
    "div",
    "dl",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "ul",
];

/// What the text of a table's own parts isn't shown in.
const FRAMES: [&str; 6] = ["table", "tbody", "thead", "tfoot", "tr", "colgroup"];

/// An attribute PM keeps, and what its value may be.
#[derive(Clone, Copy, PartialEq)]
enum Is {
    /// A number, or a share: `600`, `100%`.
    Size,
    Colour,
    /// One word of letters, digits and dashes.
    Word,
    /// Class names and the like: words, with spaces between.
    Words,
    /// Anything, shown as text.
    Text,
}

const ATTRS: [(&str, Is); 22] = [
    ("align", Is::Word),
    ("alt", Is::Text),
    ("bgcolor", Is::Colour),
    ("border", Is::Size),
    ("cellpadding", Is::Size),
    ("cellspacing", Is::Size),
    ("class", Is::Words),
    ("color", Is::Colour),
    ("colspan", Is::Size),
    ("dir", Is::Word),
    ("face", Is::Text),
    ("height", Is::Size),
    ("id", Is::Word),
    ("lang", Is::Word),
    ("nowrap", Is::Word),
    ("rowspan", Is::Size),
    ("size", Is::Word),
    ("start", Is::Size),
    ("title", Is::Text),
    ("type", Is::Word),
    ("valign", Is::Word),
    ("width", Is::Size),
];

/// The styles PM keeps. None of them moves an element out of its place, gives it a layer, or fetches.
const STYLES: [&str; 86] = [
    "align-items",
    "background-color",
    "border",
    "border-bottom",
    "border-bottom-color",
    "border-bottom-left-radius",
    "border-bottom-right-radius",
    "border-bottom-style",
    "border-bottom-width",
    "border-collapse",
    "border-color",
    "border-left",
    "border-left-color",
    "border-left-style",
    "border-left-width",
    "border-radius",
    "border-right",
    "border-right-color",
    "border-right-style",
    "border-right-width",
    "border-spacing",
    "border-style",
    "border-top",
    "border-top-color",
    "border-top-left-radius",
    "border-top-right-radius",
    "border-top-style",
    "border-top-width",
    "border-width",
    "box-shadow",
    "box-sizing",
    "clear",
    "color",
    "column-gap",
    "direction",
    "display",
    "empty-cells",
    "flex",
    "flex-basis",
    "flex-direction",
    "flex-grow",
    "flex-shrink",
    "flex-wrap",
    "float",
    "font",
    "font-family",
    "font-size",
    "font-style",
    "font-variant",
    "font-weight",
    "gap",
    "height",
    "justify-content",
    "letter-spacing",
    "line-height",
    "list-style",
    "list-style-type",
    "margin",
    "margin-bottom",
    "margin-left",
    "margin-right",
    "margin-top",
    "max-height",
    "max-width",
    "min-height",
    "min-width",
    "opacity",
    "overflow",
    "overflow-wrap",
    "padding",
    "padding-bottom",
    "padding-left",
    "padding-right",
    "padding-top",
    "row-gap",
    "table-layout",
    "text-align",
    "text-decoration",
    "text-indent",
    "text-overflow",
    "text-transform",
    "vertical-align",
    "white-space",
    "width",
    "word-break",
    "word-wrap",
];

/// Read a mail's page.
pub fn read(html: &str) -> Page {
    let mut end = html.len().min(MAX_PAGE);
    while !html.is_char_boundary(end) {
        end -= 1;
    }
    let mut made = Making::default();
    made.read(&html[..end]);
    made.page()
}

#[derive(Default)]
struct Making {
    /// The elements that are open, outermost first, each under the name it was written by.
    open: Vec<(String, Element)>,
    done: Vec<Node>,
    sheet: String,
    pictures: Vec<Picture>,
    nodes: usize,
}

impl Making {
    fn read(&mut self, html: &str) {
        let mut tags = Tags::default();
        let mut rest = html;
        while let Some(at) = rest.find('<') {
            self.words(&rest[..at]);
            rest = &rest[at..];
            if self.nodes >= MAX_NODES {
                return;
            }
            if rest.starts_with("<!--") {
                // `<!-->` is a whole one. One with no end hides the rest, as it does in a browser.
                rest = rest[2..].find("-->").map_or("", |end| &rest[end + 5..]);
                continue;
            }
            let Some(tag) = tags.read(rest) else {
                self.words("&lt;");
                rest = &rest[1..];
                continue;
            };
            rest = &rest[tag.length..];
            let name = tag.name.as_str();
            if tag.closes {
                self.close(name);
            } else if LETTERS.contains(&name) {
                let (inside, after) = to_its_end(rest, name);
                if name == "style" {
                    sheet(inside, &mut self.sheet);
                }
                rest = after;
            } else if GONE.contains(&name) || (tag.is_not_shown() && !VOID.contains(&name)) {
                rest = past(rest, name, &mut tags);
            } else if !tag.is_not_shown() {
                self.start(&tag);
            }
        }
        self.words(rest);
    }

    fn page(mut self) -> Page {
        while !self.open.is_empty() {
            self.pop();
        }
        Page {
            nodes: self.done,
            sheet: self.sheet,
            pictures: self.pictures,
        }
    }

    fn put(&mut self, node: Node) {
        self.nodes += 1;
        match self.open.last_mut() {
            Some((_, e)) => e.inside.push(node),
            None => self.done.push(node),
        }
    }

    fn words(&mut self, raw: &str) {
        if raw.is_empty() || self.nodes >= MAX_NODES {
            return;
        }
        let words: String = decoded(raw)
            .chars()
            .filter(|c| !hides(*c) && (!c.is_control() || matches!(c, '\n' | '\t' | '\r')))
            .collect();
        let between = self
            .open
            .last()
            .is_some_and(|(_, e)| FRAMES.contains(&e.tag));
        if words.is_empty() || (between && words.trim().is_empty()) {
            return;
        }
        self.put(Node::Words(words));
    }

    fn pop(&mut self) {
        if let Some((_, element)) = self.open.pop() {
            // Counted when it was opened.
            match self.open.last_mut() {
                Some((_, e)) => e.inside.push(Node::Element(element)),
                None => self.done.push(Node::Element(element)),
            }
        }
    }

    /// End the innermost open element that is one of `names`, and what is open in it. Not past one of
    /// `walls`.
    fn end(&mut self, names: &[&str], walls: &[&str]) {
        for at in (0..self.open.len()).rev() {
            let name = self.open[at].0.as_str();
            if names.contains(&name) {
                while self.open.len() > at {
                    self.pop();
                }
                return;
            }
            if walls.contains(&name) {
                return;
            }
        }
    }

    fn close(&mut self, name: &str) {
        match name {
            // What comes after them is still in the mail.
            "body" | "html" => {}
            "table" => self.end(&["table"], &[]),
            "tr" | "tbody" | "thead" | "tfoot" | "td" | "th" | "caption" | "colgroup" => {
                self.end(&[name], &["table"])
            }
            _ => self.end(&[name], &["td", "th", "caption", "table"]),
        }
    }

    fn start(&mut self, tag: &Tag) {
        let name = tag.name.as_str();
        let shown = match name {
            "body" => "div",
            // Its words stay, and it can't be pressed.
            "button" => "span",
            _ => match TAGS.iter().find(|t| **t == name) {
                Some(t) => t,
                None => return,
            },
        };
        // The ends that may be left out.
        match name {
            "li" => self.end(&["li"], &["ul", "ol", "dir", "table"]),
            "dt" | "dd" => self.end(&["dt", "dd"], &["dl", "table"]),
            "td" | "th" => self.end(&["td", "th", "caption", "colgroup"], &["tr", "table"]),
            "tr" => self.end(&["tr", "caption", "colgroup"], &["table"]),
            "tbody" | "thead" | "tfoot" => self.end(
                &["tbody", "thead", "tfoot", "caption", "colgroup"],
                &["table"],
            ),
            // A link is never in a link.
            "a" => self.end(&["a"], &["td", "th", "caption", "table"]),
            _ if BLOCKS.contains(&name) => self.end(&["p"], &["td", "th", "caption", "table"]),
            _ => {}
        }
        let mut element = Element {
            tag: shown,
            ..Element::default()
        };
        for (attr, is) in ATTRS {
            let value = tag.attribute(attr).and_then(|v| fits(is, &decoded(&v)));
            if let Some(value) = value {
                element.attrs.push((attr, value));
            }
        }
        if name == "body" {
            element.attrs.retain(|(a, _)| *a != "class");
            let class = tag
                .attribute("class")
                .and_then(|v| fits(Is::Words, &v))
                .unwrap_or_default();
            let class = format!("{BODY} {class}").trim_end().to_string();
            element.attrs.push(("class", class));
        }
        if let Some(style) = tag.attribute("style") {
            element.style = declarations(&decoded(&style))
                .into_iter()
                .map(|(name, value, _)| (name, value))
                .collect();
        }
        if name == "a" {
            if let Some(to) = tag.attribute("href").and_then(|h| link(&decoded(&h))) {
                element.attrs.push(("href", to));
            }
        }
        if name == "img" {
            let Some(picture) = tag.attribute("src").and_then(|s| picture(&decoded(&s))) else {
                return;
            };
            if matches!(picture, Picture::Web(_)) && watches(&element) {
                return;
            }
            element.picture = self.number(picture);
        }
        if VOID.contains(&name) || self.open.len() >= MAX_DEPTH {
            self.put(Node::Element(element));
        } else {
            self.nodes += 1;
            self.open.push((name.to_string(), element));
        }
    }

    fn number(&mut self, picture: Picture) -> Option<usize> {
        if let Some(at) = self.pictures.iter().position(|p| *p == picture) {
            return Some(at);
        }
        (self.pictures.len() < MAX_PICTURES).then(|| {
            self.pictures.push(picture);
            self.pictures.len() - 1
        })
    }
}

/// The class PM gives the page's `<body>`, which its style sheet may mean.
const BODY: &str = "pm-mail-body";

/// What stands before `</name`, and what comes after that tag.
fn to_its_end<'a>(rest: &'a str, name: &str) -> (&'a str, &'a str) {
    let mut from = 0;
    while let Some(at) = rest[from..].find("</").map(|n| from + n) {
        let after = &rest[at + 2..];
        let is_it = after
            .get(..name.len())
            .is_some_and(|n| n.eq_ignore_ascii_case(name))
            && !after[name.len()..].starts_with(|c: char| c.is_ascii_alphanumeric());
        if is_it {
            let end = after.find('>').map_or("", |n| &after[n + 1..]);
            return (&rest[..at], end);
        }
        from = at + 2;
    }
    (rest, "")
}

/// The page after the element called `name` that has just begun.
fn past<'a>(rest: &'a str, name: &str, tags: &mut Tags) -> &'a str {
    let mut rest = rest;
    let mut open = 1;
    while let Some(at) = rest.find('<') {
        rest = &rest[at..];
        if rest.starts_with("<!--") {
            rest = rest[2..].find("-->").map_or("", |end| &rest[end + 5..]);
            continue;
        }
        let Some(tag) = tags.read(rest) else {
            rest = &rest[1..];
            continue;
        };
        rest = &rest[tag.length..];
        if tag.name == name {
            if tag.closes {
                open -= 1;
            } else {
                open += 1;
            }
            if open == 0 {
                return rest;
            }
        } else if !tag.closes && LETTERS.contains(&tag.name.as_str()) {
            rest = to_its_end(rest, &tag.name).1;
        }
    }
    ""
}

/// `&amp;` and its like as the letters they stand for. Once: what comes out is words.
fn decoded(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest
            .bytes()
            .skip(1)
            .take(40)
            .position(|b| !(b.is_ascii_alphanumeric() || b == b'#'))
            .map(|n| n + 1);
        match end {
            Some(end) if end > 1 && rest.as_bytes()[end] == b';' => {
                add_html_token(&mut out, &rest.as_bytes()[..=end], false);
                rest = &rest[end + 1..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// An attribute's value, if it is what such a one may be.
fn fits(is: Is, value: &str) -> Option<String> {
    let value: String = value
        .trim()
        .chars()
        .filter(|c| !c.is_control() && !hides(*c))
        .take(MAX_VALUE)
        .collect();
    let of = |ok: fn(char) -> bool| value.chars().all(ok);
    let good = match is {
        Is::Size => {
            let number = value.trim_end_matches("px").trim_end_matches('%');
            !number.is_empty()
                && number.len() <= 6
                && number.chars().all(|c| c.is_ascii_digit() || c == '.')
                && number.parse::<f32>().is_ok_and(|n| n < MOST)
        }
        Is::Colour => is_colour(&value.to_ascii_lowercase()),
        Is::Word => of(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '+')),
        Is::Words => of(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ' ')),
        Is::Text => true,
    };
    good.then_some(value)
}

/// Where a link goes: a web page, or a new mail to somebody.
fn link(raw: &str) -> Option<String> {
    web_address(raw).or_else(|| {
        let raw = raw.trim();
        let to = raw.get(..7)?.eq_ignore_ascii_case("mailto:");
        let plain = |c: char| c.is_ascii_graphic() && !matches!(c, '<' | '>' | '"' | '\\');
        (to && raw.len() <= 1000 && raw.contains('@') && raw.chars().all(plain))
            .then(|| format!("mailto:{}", &raw[7..]))
    })
}

fn picture(raw: &str) -> Option<Picture> {
    let raw = raw.trim();
    let starts = |with: &str| {
        raw.get(..with.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(with))
    };
    if starts("cid:") {
        let name = sent_name(&raw[4..]);
        return (!name.is_empty()).then_some(Picture::Sent(name));
    }
    if starts("data:image/") {
        let (kind, letters) = raw.split_once(',')?;
        let letters: String = letters.chars().filter(|c| !c.is_whitespace()).collect();
        return (kind.to_ascii_lowercase().ends_with(";base64") && letters.len() <= MAX_WRITTEN)
            .then_some(Picture::Written(letters));
    }
    web_address(raw).map(Picture::Web)
}

/// A picture of a pixel or two is there to say that the mail was opened, not to be seen.
fn watches(img: &Element) -> bool {
    let tiny = |name: &str| {
        let is = |v: &str| {
            let v = v.trim_end_matches("px").trim();
            v.parse::<f32>().is_ok_and(|n| n <= 2.0)
        };
        let attr = img.attrs.iter().find(|(a, _)| *a == name).map(|(_, v)| v);
        let style = img.style.iter().find(|(s, _)| *s == name).map(|(_, v)| v);
        style.or(attr).map(|v| is(v))
    };
    match (tiny("width"), tiny("height")) {
        (Some(w), Some(h)) => w && h,
        _ => false,
    }
}

// --- styles -------------------------------------------------------------------------------------------

/// Longer or wider than this, nothing is there to be read.
const MOST: f32 = 6000.0;

/// The styles of one element or rule that are on the list: the name, the value, and whether it insists.
fn declarations(css: &str) -> Vec<(&'static str, String, bool)> {
    let mut out: Vec<(&'static str, String, bool)> = Vec::new();
    for rule in split(css, ';') {
        let Some((name, value)) = rule.split_once(':') else {
            continue;
        };
        let name = name.trim().to_ascii_lowercase();
        let value: String = value.split_whitespace().collect::<Vec<_>>().join(" ");
        let lower = value.to_ascii_lowercase();
        let (value, insists) = match lower.rfind('!') {
            Some(at) if lower[at + 1..].trim() == "important" => (value[..at].trim_end(), true),
            _ => (value.as_str(), false),
        };
        // Of a background, its colour: the rest of it is a picture and where that stands.
        let (name, value) = if name == "background" {
            let Some(colour) = colour_in(&value.to_ascii_lowercase()) else {
                continue;
            };
            ("background-color".to_string(), colour)
        } else {
            (name, value.to_string())
        };
        let Some(name) = STYLES.iter().find(|s| **s == name) else {
            continue;
        };
        if is_a_value(name, &value) {
            out.push((name, value, insists));
        }
    }
    out
}

/// `css` in parts, not where the mark stands in quotes or brackets.
fn split(css: &str, mark: char) -> Vec<&str> {
    let (mut parts, mut from, mut quote, mut deep) = (Vec::new(), 0, None, 0usize);
    for (at, c) in css.char_indices() {
        match (quote, c) {
            (Some(q), c) if q == c => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(c),
            (None, '(') => deep += 1,
            (None, ')') => deep = deep.saturating_sub(1),
            (None, c) if c == mark && deep == 0 => {
                parts.push(&css[from..at]);
                from = at + c.len_utf8();
            }
            _ => {}
        }
    }
    parts.push(&css[from..]);
    parts
}

/// Letters, numbers and the few signs a plain value has: nothing that names an address, escapes, or ends
/// the rule it stands in.
fn is_a_value(name: &str, value: &str) -> bool {
    if value.is_empty() || value.len() > MAX_VALUE {
        return false;
    }
    let plain = |c: char| {
        c.is_alphanumeric()
            || matches!(
                c,
                ' ' | '#' | '.' | ',' | '%' | '-' | '+' | '*' | '/' | '(' | ')' | '\'' | '"' | '_'
            )
    };
    if !value.chars().all(plain) || value.contains("/*") || value.contains("*/") {
        return false;
    }
    let lower = value.to_ascii_lowercase();
    for (at, _) in lower.match_indices('(') {
        let word = lower[..at]
            .rsplit(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
            .next()
            .unwrap_or_default();
        // An empty word is a bracket in a sum.
        if !matches!(word, "" | "rgb" | "rgba" | "hsl" | "hsla" | "calc") {
            return false;
        }
    }
    let quotes = |q: char| lower.matches(q).count().is_multiple_of(2);
    let brackets = lower.matches('(').count() == lower.matches(')').count();
    if !quotes('"') || !quotes('\'') || !brackets {
        return false;
    }
    let sizes = lower
        .split([' ', ',', '(', ')', '/', '*'])
        .filter(|w| !w.starts_with('#'))
        .all(|w| {
            let number: String = w
                .trim_start_matches(['-', '+'])
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.')
                .collect();
            number.is_empty() || number.parse::<f32>().is_ok_and(|n| n < MOST)
        });
    sizes
        && match name {
            // Words that would show it by its place on the screen, or not as part of the mail.
            "display" => !lower.contains("grid") && !lower.contains("contents"),
            _ => !matches!(lower.as_str(), "fixed" | "sticky" | "absolute"),
        }
}

fn is_colour(word: &str) -> bool {
    if let Some(hex) = word.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit());
    }
    if let Some((kind, rest)) = word.split_once('(') {
        return matches!(kind, "rgb" | "rgba" | "hsl" | "hsla")
            && rest.ends_with(')')
            && rest[..rest.len() - 1]
                .chars()
                .all(|c| c.is_ascii_digit() || matches!(c, ' ' | ',' | '.' | '%' | '/'));
    }
    // `bgcolor="FFFFFF"`, which browsers read too, and the colours that have names.
    let bare_hex = word.len() == 6 && word.bytes().all(|b| b.is_ascii_hexdigit());
    bare_hex
        || (word.len() >= 3
            && word.len() <= 20
            && word.bytes().all(|b| b.is_ascii_lowercase())
            && !NOT_COLOURS.contains(&word))
}

/// The words of a background that aren't its colour.
const NOT_COLOURS: [&str; 18] = [
    "none",
    "repeat",
    "no-repeat",
    "scroll",
    "fixed",
    "local",
    "center",
    "top",
    "left",
    "right",
    "bottom",
    "cover",
    "contain",
    "round",
    "space",
    "inherit",
    "initial",
    "unset",
];

/// The colour among the words of a background.
fn colour_in(value: &str) -> Option<String> {
    if value == "none" {
        return Some("transparent".into());
    }
    let last = split(value, ',').pop()?;
    split(last.trim(), ' ')
        .into_iter()
        .find(|w| is_colour(w))
        .map(str::to_string)
}

/// Add what may stay of a page's own style sheet: rules for plain selectors, with the styles above.
fn sheet(css: &str, out: &mut String) {
    let mut plain = String::with_capacity(css.len());
    let mut rest = css;
    while let Some(at) = rest.find("/*") {
        plain.push_str(&rest[..at]);
        rest = rest[at + 2..]
            .find("*/")
            .map_or("", |end| &rest[at + 2 + end + 2..]);
    }
    plain.push_str(rest);
    let plain = plain.replace("<!--", " ").replace("-->", " ");
    rules(&plain, 0, out);
}

fn rules(css: &str, depth: usize, out: &mut String) {
    let mut rest = css;
    while let Some(open) = rest.find('{') {
        // `@import …;` and its like stand before the next rule and are over at their `;`.
        let prelude = rest[..open].rsplit(';').next().unwrap_or_default().trim();
        let inside = &rest[open + 1..];
        let (block, after) = block(inside);
        rest = after;
        if prelude.starts_with('@') {
            let widths = (depth == 0).then(|| widths(prelude)).flatten();
            if let Some(widths) = widths {
                let mut inside = String::new();
                rules(block, 1, &mut inside);
                let rule = format!("@container {widths}{{{inside}}}\n");
                if !inside.is_empty() && out.len() + rule.len() <= MAX_SHEET {
                    out.push_str(&rule);
                }
            }
            continue;
        }
        let selectors: Vec<String> = prelude.split(',').filter_map(selector).collect();
        let mut body = String::new();
        for (name, value, insists) in declarations(block) {
            let insists = if insists { " !important" } else { "" };
            body.push_str(&format!("{name}:{value}{insists};"));
        }
        if selectors.is_empty() || body.is_empty() {
            continue;
        }
        let rule = format!("{}{{{body}}}\n", selectors.join(","));
        if out.len() + rule.len() > MAX_SHEET {
            return;
        }
        out.push_str(&rule);
    }
}

/// What stands before the `}` that ends this block, and what comes after it.
fn block(inside: &str) -> (&str, &str) {
    let mut deep = 1;
    for (at, c) in inside.char_indices() {
        match c {
            '{' => deep += 1,
            '}' => deep -= 1,
            _ => {}
        }
        if deep == 0 {
            return (&inside[..at], &inside[at + 1..]);
        }
    }
    (inside, "")
}

/// The widths `@media only screen and (max-width:480px)` is for, which is how senders lay a mail out for a
/// phone. In PM they are asked of the column the mail is in, not of the window. `None` for any other wish.
fn widths(prelude: &str) -> Option<String> {
    let asked = prelude.to_ascii_lowercase();
    asked.strip_prefix("@media")?.split(',').find_map(|one| {
        let mut out = Vec::new();
        for part in one.split(" and ").map(str::trim) {
            if matches!(part, "" | "screen" | "only screen" | "all") {
                continue;
            }
            let part = part
                .strip_prefix("and")
                .unwrap_or(part)
                .trim()
                .strip_prefix('(')?
                .strip_suffix(')')?;
            let (side, width) = part.split_once(':')?;
            let side = side.trim();
            let width: f64 = width.trim().strip_suffix("px")?.trim().parse().ok()?;
            if !matches!(side, "min-width" | "max-width") || !(0.0..10_000.0).contains(&width) {
                return None;
            }
            out.push(format!("({side}:{width}px)"));
        }
        (!out.is_empty()).then(|| out.join(" and "))
    })
}

/// A selector of tags, classes and ids. `body` is the element PM drew for it.
fn selector(raw: &str) -> Option<String> {
    let raw = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let plain = |c: char| {
        c.is_ascii_alphanumeric() || matches!(c, '.' | '#' | '-' | '_' | ' ' | '>' | '*' | '+')
    };
    if raw.is_empty() || raw.len() > MAX_VALUE || !raw.chars().all(plain) {
        return None;
    }
    let words: Vec<String> = raw
        .split(' ')
        .filter(|w| !w.eq_ignore_ascii_case("html"))
        .map(|w| match w.get(..4) {
            Some(b)
                if b.eq_ignore_ascii_case("body")
                    && !w[4..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '-') =>
            {
                format!(".{BODY}{}", &w[4..])
            }
            _ => w.to_string(),
        })
        .collect();
    (!words.is_empty()).then(|| words.join(" "))
}

#[cfg(test)]
#[path = "page_tests.rs"]
mod tests;
