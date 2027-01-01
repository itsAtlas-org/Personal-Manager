// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What an ordinary web page says: its title, whose site it is, and the words of its article. Pure: letters
//! in, plain text out. Nothing in the page is run or fetched, and none of its markup gets any further.
//!
//! It is somebody else's text (INVARIANTS.md I-17): it is shown to the person, and kept as a document that
//! says so.

use mail_parser::decoders::charsets::charset_decoder;
use mail_parser::decoders::html::html_to_text;

/// The most of an article PM keeps. A long one has 60,000.
const MOST_LETTERS: usize = 200_000;
/// A page whose paragraphs are shorter than this together says nothing worth keeping.
const FEWEST_LETTERS: usize = 200;
const LONGEST_LINE: usize = 300;
/// How far PM looks for a tag's end past what stands in quotes. Without it, a page of broken tags is read anew
/// for each of them.
const LONGEST_TAG: usize = 4096;

#[derive(Clone, Default, PartialEq, Eq, Debug)]
pub struct Page {
    pub title: Option<String>,
    /// The site's own name, where it says it.
    pub by: Option<String>,
    /// Its article, or else what it says of itself. Paragraphs, with an empty line between two.
    pub text: Option<String>,
}

/// The page's letters, in the alphabet the answer or the page names.
pub fn decode(bytes: &[u8], content_type: &str) -> String {
    let named = charset(content_type).or_else(|| {
        let start = &bytes[..bytes.len().min(2048)];
        charset(&String::from_utf8_lossy(start))
    });
    match named.and_then(|name| charset_decoder(name.as_bytes())) {
        Some(decode) if std::str::from_utf8(bytes).is_err() => decode(bytes),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

fn charset(text: &str) -> Option<String> {
    let text = text.to_ascii_lowercase();
    let (_, after) = text.split_once("charset=")?;
    let name: String = after
        .trim_start_matches(['"', '\''])
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || "-_:".contains(*c))
        .collect();
    (!name.is_empty()).then_some(name)
}

/// Elements that are no part of what a page has to say, with all that is in them.
const LEFT_OUT: [&str; 16] = [
    "script", "style", "noscript", "template", "svg", "iframe", "object", "form", "nav", "aside",
    "footer", "button", "select", "textarea", "dialog", "figure",
];
/// Elements that are left out only where they say they are no text: hidden, a menu, or what some sites
/// (Wikipedia first of all) put between the words.
const MAY_SAY_SO: [&str; 9] = [
    "div", "section", "header", "ul", "ol", "table", "span", "sup", "button",
];
const MENUS: [&str; 7] = [
    "navigation",
    "menu",
    "menubar",
    "search",
    "banner",
    "contentinfo",
    "dialog",
];
const NO_TEXT: [&str; 5] = [
    "mw-editsection",
    "reference",
    "navbox",
    "noprint",
    "visually-hidden",
];

/// Elements that stand on lines of their own.
const LINES: [&str; 14] = [
    "p",
    "li",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "pre",
    "dd",
    "dt",
    "div",
    "section",
];

struct Tag<'a> {
    name: String,
    closes: bool,
    attributes: &'a str,
    length: usize,
}

/// The tag at the start of `text`, whose first character is `<`.
fn tag(text: &str) -> Option<Tag<'_>> {
    let bytes = text.as_bytes();
    let closes = bytes.get(1) == Some(&b'/');
    let start = 1 + usize::from(closes);
    if !matches!(bytes.get(start), Some(b) if b.is_ascii_alphabetic() || *b == b'!' || *b == b'?') {
        return None;
    }
    let name = bytes[start..]
        .iter()
        .take_while(|b| b.is_ascii_alphanumeric() || **b == b'-')
        .count();
    let mut quote = None;
    let near = &bytes[start + name..bytes.len().min(start + name + LONGEST_TAG)];
    let end = near.iter().position(|b| match quote {
        Some(q) => {
            if *b == q {
                quote = None;
            }
            false
        }
        None => {
            if matches!(b, b'"' | b'\'') {
                quote = Some(*b);
            }
            *b == b'>'
        }
    });
    // A quote that never ends would swallow the page.
    let end = end.or_else(|| bytes[start + name..].iter().position(|b| *b == b'>'))?;
    Some(Tag {
        name: text[start..start + name].to_ascii_lowercase(),
        closes,
        attributes: &text[start + name..start + name + end],
        length: start + name + end + 1,
    })
}

impl Tag<'_> {
    /// Whether the element, with all that is in it, is no part of what the page has to say.
    fn is_left_out(&self) -> bool {
        if LEFT_OUT.contains(&self.name.as_str()) {
            return true;
        }
        if self.closes || !MAY_SAY_SO.contains(&self.name.as_str()) {
            return false;
        }
        let any = |name: &str, of: &[&str]| {
            self.attribute(name)
                .is_some_and(|said| said.split_whitespace().any(|word| of.contains(&word)))
        };
        any("role", &MENUS) || any("class", &NO_TEXT) || any("aria-hidden", &["true"])
    }

    fn attribute(&self, name: &str) -> Option<String> {
        let mut rest = self.attributes;
        loop {
            rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '/');
            let end = rest.find(|c: char| c.is_whitespace() || c == '=')?;
            let here = rest[..end].eq_ignore_ascii_case(name);
            rest = rest[end..].trim_start();
            let Some(value) = rest.strip_prefix('=') else {
                continue;
            };
            let value = value.trim_start();
            let (found, after) = match value.chars().next() {
                Some(q @ ('"' | '\'')) => value[1..].split_once(q).unwrap_or((&value[1..], "")),
                _ => value.split_at(value.find(char::is_whitespace).unwrap_or(value.len())),
            };
            if here {
                return Some(found.to_owned());
            }
            rest = after;
        }
    }
}

/// One line of readable words, or nothing.
fn line(raw: &str) -> Option<String> {
    let text: String = html_to_text(raw)
        .chars()
        .filter(|c| !misleads(*c))
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

/// Characters that show nothing, or turn the text around them.
fn misleads(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{61c}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
}

pub(super) fn short(text: &str) -> Option<String> {
    line(text).map(|text| text.chars().take(LONGEST_LINE).collect())
}

#[derive(Default)]
struct Reading {
    title: Option<String>,
    own_title: Option<String>,
    by: Option<String>,
    about: Option<String>,
    /// Each paragraph, and whether it is in the page's article (2), its main part (1) or anywhere (0).
    paragraphs: Vec<(u8, String)>,
    article: usize,
    main: usize,
    words: String,
    /// Whether the words are a paragraph's, and not a menu's or a button's.
    told: bool,
    heading: bool,
    /// In a link, and how many of the words' letters are in links.
    in_link: bool,
    linked: usize,
}

impl Reading {
    fn say(&mut self, words: &str) {
        if self.in_link {
            self.linked += letters(words);
        }
        self.words.push_str(words);
    }

    fn end_of_line(&mut self) {
        let words = std::mem::take(&mut self.words);
        let linked = std::mem::take(&mut self.linked);
        // A line that is one link and nothing else belongs to a menu, a list of languages or of other pages.
        let named = self.told || std::mem::take(&mut self.heading);
        if !named && linked > 0 && linked == letters(&words) {
            return;
        }
        let place = match (self.article, self.main) {
            (1.., _) => 2,
            (0, 1..) => 1,
            _ => 0,
        };
        if place > 0 || self.told {
            if let Some(words) = line(&words) {
                self.paragraphs.push((place, words));
            }
        }
        self.told = false;
    }

    fn meta(&mut self, tag: &Tag) {
        let Some(name) = tag.attribute("property").or_else(|| tag.attribute("name")) else {
            return;
        };
        let into = match name.to_ascii_lowercase().as_str() {
            "og:title" => &mut self.title,
            "og:site_name" => &mut self.by,
            "og:description" | "description" => &mut self.about,
            _ => return,
        };
        if into.is_none() {
            *into = tag.attribute("content").and_then(|words| line(&words));
        }
    }
}

pub fn read(html: &str) -> Page {
    let mut all = Reading::default();
    // After the last `>` there is no tag any more, only words.
    let (mut rest, words) = html.split_at(html.rfind('>').map_or(0, |end| end + 1));
    // Inside something that is left out: its name, and how many of that name are open.
    let mut out: Option<(String, usize)> = None;
    while let Some(at) = rest.find('<') {
        if out.is_none() {
            all.say(&rest[..at]);
        }
        rest = &rest[at..];
        if rest.starts_with("<!--") {
            rest = rest[4..].find("-->").map_or("", |end| &rest[end + 7..]);
            continue;
        }
        let Some(tag) = tag(rest) else {
            if out.is_none() {
                all.words.push_str("&lt;");
            }
            rest = &rest[1..];
            continue;
        };
        rest = &rest[tag.length..];
        let name = tag.name.as_str();
        if let Some((inside, open)) = &mut out {
            if name == inside {
                *open = if tag.closes { *open - 1 } else { *open + 1 };
                if *open == 0 {
                    out = None;
                }
            }
            continue;
        }
        if matches!(name, "script" | "style" | "title") && !tag.closes {
            // What is in them is letters, whatever it looks like.
            let end = find_end(rest, name);
            if name == "title" && all.own_title.is_none() {
                all.own_title = line(&rest[..end]);
            }
            rest = &rest[end..];
            continue;
        }
        if name == "meta" {
            all.meta(&tag);
        } else if name == "a" {
            all.in_link = !tag.closes;
        } else if tag.is_left_out() {
            all.words.push(' ');
            if !tag.closes && !tag.attributes.ends_with('/') {
                out = Some((tag.name, 1));
            }
        } else if name == "article" || name == "main" {
            all.end_of_line();
            let open = if name == "article" {
                &mut all.article
            } else {
                &mut all.main
            };
            *open = if tag.closes {
                open.saturating_sub(1)
            } else {
                *open + 1
            };
        } else if LINES.contains(&name) {
            all.end_of_line();
            all.told = !tag.closes && matches!(name, "p" | "blockquote" | "pre");
            all.heading = !tag.closes && name.len() == 2 && name.starts_with('h');
        } else if matches!(name, "br" | "td" | "th" | "tr") {
            all.words.push(' ');
        }
    }
    if out.is_none() {
        all.words.push_str(rest);
        all.words
            .push_str(words.split('<').next().unwrap_or_default());
    }
    all.end_of_line();

    let best = (0..=2u8).rev().find_map(|place| {
        let mut text = String::new();
        for (_, words) in all.paragraphs.iter().filter(|(p, _)| *p >= place) {
            if text.len() + words.len() > MOST_LETTERS {
                break;
            }
            if !text.is_empty() {
                text.push_str("\n\n");
            }
            text.push_str(words);
        }
        (text.len() >= FEWEST_LETTERS).then_some(text)
    });
    Page {
        title: all.title.or(all.own_title).as_deref().and_then(short),
        by: all.by.as_deref().and_then(short),
        text: best.or(all.about),
    }
}

fn letters(text: &str) -> usize {
    text.chars().filter(|c| c.is_alphanumeric()).count()
}

/// Where the element ends that only `</name` can end.
fn find_end(text: &str, name: &str) -> usize {
    let bytes = text.as_bytes();
    let end = (0..bytes.len()).find(|&at| {
        bytes[at] == b'<'
            && bytes.get(at + 1) == Some(&b'/')
            && bytes
                .get(at + 2..at + 2 + name.len())
                .is_some_and(|n| n.eq_ignore_ascii_case(name.as_bytes()))
    });
    end.unwrap_or(bytes.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG: &str = "This paragraph is long enough to be what the page has to say, and it goes on a little so that it is.";

    #[test]
    fn a_page_gives_its_title_its_site_and_its_article() {
        let page = read(&format!(
            "<!DOCTYPE html><html><head><title>Bread &amp; butter | Example</title>\
             <meta property=\"og:title\" content='Bread &amp; butter'><meta name=description content=\"How.\">\
             <meta property=og:site_name content=\"Example Kitchen\"><style>p > a {{ color: red }}</style></head>\
             <body><nav><ul><li>Home<li>Shop</ul></nav><p>Take our cookies.</p>\
             <article><header><h1>Bread</h1></header><p>{LONG}<p>Second<!-- <p>hidden --> &lt;one&gt;, a < b.\
             <script>if (a</b) document.write('<p>no</p>')</script><aside><p>Read also</p></aside>\
             <ul><li>Flour</li><li>Salt</li></ul><p>{LONG}</p></article><footer><p>© Example</p></footer>"
        ));
        assert_eq!(page.title.as_deref(), Some("Bread & butter"));
        assert_eq!(page.by.as_deref(), Some("Example Kitchen"));
        let text = page.text.unwrap();
        let said: Vec<&str> = text.split("\n\n").collect();
        assert_eq!(
            said,
            ["Bread", LONG, "Second <one>, a < b.", "Flour", "Salt", LONG]
        );
    }

    #[test]
    fn a_page_without_an_article_gives_its_paragraphs_else_what_it_says_of_itself() {
        let page = read(&format!(
            "<title>A</title><div>Menu</div><p>{LONG}</p><div>More</div><p>{LONG}</p>"
        ));
        assert_eq!(page.text, Some(format!("{LONG}\n\n{LONG}")));
        let page =
            read("<title>A</title><meta name='description' content='A shop.'><div>Loading…</div>");
        assert_eq!(page.text.as_deref(), Some("A shop."));
        assert_eq!(read(""), Page::default());
    }

    #[test]
    fn menus_in_the_page_and_what_sites_put_between_the_words_stay_out() {
        let page = read(&format!(
            "<title>A</title><main><h2><a href=a>A heading</a><span class=\"mw-editsection x\">[<a>edit</a>]</span></h2>\
             <div role=\"navigation\"><div>Inside</div>Menu</div><ul><li><a href=b>Deutsch</a><li><a>हिन्दी</a></ul>\
             <p>{LONG}<sup class='reference'><a>[1]</a></sup></p><p>{LONG} 5 m<sup>2</sup></p>\
             <ul><li>See <a href=c>this</a></ul><p><a href=d>A link of its own</a></p>"
        ));
        let text = page.text.unwrap();
        let said: Vec<&str> = text.split("\n\n").collect();
        let area = format!("{LONG} 5 m2");
        assert_eq!(
            said,
            ["A heading", LONG, &area, "See this", "A link of its own"]
        );
    }

    #[test]
    fn a_broken_page_ends() {
        for broken in [
            "<",
            "<a href=\"x",
            "<!-- x",
            "<script>",
            "</",
            "<title>ä",
            "<p <p <p",
            "<svg><p>x",
            "a\u{202e}b",
        ] {
            let _ = read(&broken.repeat(200));
        }
        assert_eq!(
            read("<title>a\u{202e}b\u{0}c</title>").title.as_deref(),
            Some("ab c")
        );
    }

    #[test]
    fn older_alphabets_are_read() {
        let bytes = b"<title>K\xe4se</title>";
        assert_eq!(
            decode(bytes, "text/html; charset=ISO-8859-1"),
            "<title>Käse</title>"
        );
        let named = [b"<meta charset=\"windows-1252\">".as_slice(), bytes].concat();
        assert!(decode(&named, "text/html").ends_with("<title>Käse</title>"));
        assert_eq!(
            decode("Käse".as_bytes(), "text/html; charset=latin1"),
            "Käse"
        );
    }
}
