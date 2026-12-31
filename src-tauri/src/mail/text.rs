// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A message as plain text. Pure: bytes in, text out.
//!
//! This is what PM keeps, searches and shows first: the words of a mail and nothing else (INVARIANTS.md
//! I-47). How it looks is `page.rs`'s, made anew each time it is opened. Text a page hides from its
//! reader is left out. The addresses its links go to are kept beside the text, each
//! with the words it stood under, so the reader sees where a link really goes before pressing it.

use mail_parser::decoders::html::html_to_text;
use mail_parser::MessageParser;
use serde::{Deserialize, Serialize};

use super::shape::TextPart;

/// The most characters of a message's text PM keeps.
const MAX_TEXT: usize = 200_000;
/// The most characters of one line of a header.
const MAX_LINE: usize = 500;
/// The preview under the subject.
const MAX_SNIPPET: usize = 180;
const MAX_LINKS: usize = 100;
const MAX_URL: usize = 4000;
/// The most addresses PM keeps of one To or Cc line.
pub const MAX_PEOPLE: usize = 100;

/// Somebody a message is from or to.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Party {
    pub name: String,
    pub address: String,
}

/// Who, what and when, from a message's headers.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Head {
    pub from: Party,
    pub to: Vec<Party>,
    pub cc: Vec<Party>,
    pub subject: String,
    /// The mail's own word on when it was sent, in seconds. Anybody can write anything there.
    pub sent: Option<i64>,
    pub message_id: Option<String>,
    /// The mailing list it came through, by the list's own id. One that has none and can be unsubscribed
    /// from goes by its sender's address.
    pub list: Option<String>,
    pub talk: Talk,
}

/// What a mail says of its conversation.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Talk {
    /// Nobody asked it yet.
    #[default]
    Unknown,
    /// The provider's own name of it.
    Named(String),
    /// The ids of the mails before it, the oldest first.
    After(Vec<String>),
}

/// A link in a mail: what it said, and where it goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Link {
    pub words: String,
    pub url: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Text {
    pub text: String,
    pub links: Vec<Link>,
}

pub fn head(raw: &[u8]) -> Head {
    let Some(m) = MessageParser::new().parse(raw) else {
        return Head::default();
    };
    let from = people_in(m.from()).into_iter().next().unwrap_or_default();
    Head {
        to: people_in(m.to()),
        cc: people_in(m.cc()),
        subject: clean_line(m.subject().unwrap_or_default()),
        sent: m.date().map(|d| d.to_timestamp()),
        message_id: m.message_id().map(clean_line).filter(|s| !s.is_empty()),
        list: people_in(m.list_id())
            .into_iter()
            .map(|p| p.address)
            .find(|a| !a.is_empty())
            .or_else(|| {
                m.headers()
                    .contains("List-Unsubscribe")
                    .then(|| from.address.clone())
            })
            .filter(|a| !a.is_empty()),
        talk: Talk::After(before(&m)),
        from,
    }
}

/// The ids of the mails before this one, the oldest first.
fn before(m: &mail_parser::Message<'_>) -> Vec<String> {
    let ids = |list: Option<mail_parser::TextList<'_>>| -> Vec<String> {
        list.iter()
            .flat_map(|l| l.iter())
            .map(str::trim)
            .filter(|id| super::letter::is_id(id))
            .map(str::to_string)
            .collect()
    };
    let mut before = ids(m.references());
    if before.is_empty() {
        before = ids(m.in_reply_to());
    }
    if before.len() > MAX_BEFORE {
        before.drain(1..before.len() + 1 - MAX_BEFORE);
    }
    before
}

/// What an answer to a mail needs of its headers, beside what PM keeps.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Answering {
    /// Where the sender wants answers, when that isn't where the mail came from.
    pub reply_to: Vec<Party>,
    /// The ids of the conversation before it, the oldest first.
    pub before: Vec<String>,
    /// Gmail's own id of the conversation.
    pub thread: Option<String>,
}

/// The most ids of a conversation an answer names: its first, and the newest.
const MAX_BEFORE: usize = 30;

pub fn answering(raw: &[u8]) -> Answering {
    let Some(m) = MessageParser::new().parse(raw) else {
        return Answering::default();
    };
    Answering {
        reply_to: people_in(m.reply_to()),
        before: before(&m),
        thread: None,
    }
}

fn people_in(list: Option<mail_parser::AddressList<'_>>) -> Vec<Party> {
    list.into_iter()
        .flat_map(|l| l.mailboxes())
        .take(MAX_PEOPLE)
        .map(|b| Party {
            name: clean_line(b.name().unwrap_or_default()),
            address: clean_line(b.address().unwrap_or_default()).to_lowercase(),
        })
        .filter(|p| !p.address.is_empty() || !p.name.is_empty())
        .collect()
}

/// A header's words where they stand alone (a file's name): `=?utf-8?Q?...?=` decoded.
pub fn header_words(raw: &str) -> String {
    let line: String = raw.chars().filter(|c| !c.is_control()).collect();
    if !line.contains("=?") {
        return line;
    }
    MessageParser::new()
        .parse(format!("Subject: {line}\r\n\r\n").as_bytes())
        .and_then(|m| m.subject().map(str::to_string))
        .unwrap_or(line)
}

/// A part as its sender wrote it, letters for letters: the words, or the page's markup.
pub fn written(part: &TextPart, bytes: &[u8]) -> Option<String> {
    let token = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_ascii_alphanumeric() || "-_.:+".contains(*c))
            .collect()
    };
    let mut mail = format!(
        "Content-Type: text/{}; charset=\"{}\"\r\nContent-Transfer-Encoding: {}\r\n\r\n",
        if part.html { "html" } else { "plain" },
        token(&part.charset),
        token(&part.encoding),
    )
    .into_bytes();
    mail.extend_from_slice(bytes);
    let m = MessageParser::new().parse(&mail)?;
    let body = if part.html {
        m.body_html(0)
    } else {
        m.body_text(0)
    };
    Some(body.unwrap_or_default().into_owned())
}

/// The text of one part, decoded from how it was sent.
pub fn text(part: &TextPart, bytes: &[u8]) -> Text {
    let Some(body) = written(part, bytes) else {
        return Text::default();
    };
    if part.html {
        let (seen, links) = visible(&body);
        Text {
            text: clean_text(&html_to_text(&seen)),
            links,
        }
    } else {
        Text {
            text: clean_text(&body),
            links: Vec::new(),
        }
    }
}

/// The first words of a text, on one line.
pub fn snippet(text: &str) -> String {
    let line = text
        .split_whitespace()
        .take(60)
        .collect::<Vec<_>>()
        .join(" ");
    line.chars().take(MAX_SNIPPET).collect()
}

/// Characters that show nothing and can only mislead: the ones that turn text around, and the ones
/// newsletters pad their preview with.
pub(super) fn hides(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
        | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}'
        | '\u{e0000}'..='\u{e007f}')
}

/// One line for a header: no control characters, nothing that turns text around, single spaces.
pub fn clean_line(raw: &str) -> String {
    let kept: String = raw
        .chars()
        .filter(|c| !hides(*c))
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let line = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    line.chars().take(MAX_LINE).collect()
}

/// A mail's text as PM keeps it: whole lines, one empty line at most between two, a length limit.
fn clean_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_TEXT));
    let mut empty = 0;
    for line in raw.lines() {
        let line: String = line
            .chars()
            .filter(|c| !hides(*c) && (!c.is_control() || *c == '\t'))
            .map(|c| if c == '\u{a0}' { ' ' } else { c })
            .collect();
        // Newsletters pad with joiners and hard spaces: a line of only those is an empty one.
        let blank = line
            .chars()
            .all(|c| c.is_whitespace() || matches!(c, '\u{200c}' | '\u{200d}'));
        if blank {
            empty += 1;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if empty > 0 { "\n\n" } else { "\n" });
        }
        empty = 0;
        out.push_str(line.trim_end());
        if out.len() > MAX_TEXT {
            let end = (0..=MAX_TEXT)
                .rev()
                .find(|i| out.is_char_boundary(*i))
                .unwrap_or(0);
            out.truncate(end);
            break;
        }
    }
    out
}

/// Elements with no end tag.
pub(super) const VOID: [&str; 14] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];

/// A page less what it hides from its reader, and the links in the rest.
fn visible(page: &str) -> (String, Vec<Link>) {
    let mut out = String::with_capacity(page.len());
    let mut links: Vec<Link> = Vec::new();
    // Inside a hidden element: its name, and how many of the same name are open in it.
    let mut hidden: Option<(String, usize)> = None;
    // An open link: where it goes, and where its words start in `out`.
    let mut link: Option<(String, usize)> = None;
    let mut tags = Tags::default();
    let mut rest = page;
    while let Some(at) = rest.find('<') {
        if hidden.is_none() {
            out.push_str(&rest[..at]);
        }
        rest = &rest[at..];
        if rest.starts_with("<!--") {
            // A comment with no end hides the rest of the page, as it does in a browser.
            rest = rest.find("-->").map_or("", |end| &rest[end + 3..]);
            continue;
        }
        let Some(tag) = tags.read(rest) else {
            if hidden.is_none() {
                out.push_str("&lt;");
            }
            rest = &rest[1..];
            continue;
        };
        rest = &rest[tag.length..];
        if let Some((name, open)) = &mut hidden {
            if tag.name == *name {
                if tag.closes {
                    *open -= 1;
                } else {
                    *open += 1;
                }
                if *open == 0 {
                    hidden = None;
                }
            }
            continue;
        }
        if !tag.closes && !VOID.contains(&tag.name.as_str()) && tag.is_hidden() {
            hidden = Some((tag.name, 1));
            continue;
        }
        if tag.name == "a" {
            if let Some((url, from)) = link.take() {
                push_link(&mut links, &out[from..], url);
            }
            if !tag.closes {
                link = tag
                    .attribute("href")
                    .and_then(|h| web_address(&html_to_text(&h)))
                    .map(|url| (url, out.len()));
            }
            continue;
        }
        // The bare tag is all that decides where a line ends. `<!DOCTYPE>` has no name and says nothing.
        if !tag.name.is_empty() {
            out.push_str(if tag.closes { "</" } else { "<" });
            out.push_str(&tag.name);
            out.push('>');
        }
    }
    if hidden.is_none() {
        out.push_str(rest);
    }
    if let Some((url, from)) = link {
        push_link(&mut links, &out[from..], url);
    }
    (out, links)
}

fn push_link(links: &mut Vec<Link>, words: &str, url: String) {
    if links.len() >= MAX_LINKS || links.iter().any(|l| l.url == url) {
        return;
    }
    links.push(Link {
        words: clean_line(&html_to_text(words)),
        url,
    });
}

/// A link PM may offer: a web page. Not `javascript:`, not a file, not something for another app.
pub(super) fn web_address(raw: &str) -> Option<String> {
    let url: String = raw.trim().chars().filter(|c| !c.is_whitespace()).collect();
    let lower = url.get(..8.min(url.len()))?.to_ascii_lowercase();
    let web = lower.starts_with("https://") || lower.starts_with("http://");
    (web && url.len() <= MAX_URL && !url.chars().any(|c| c.is_control() || hides(c))).then_some(url)
}

/// The tags of one page, read from its start to its end.
///
/// It remembers what it looked for in vain. Without that, a page of nothing but broken tags is looked
/// through to its end once for each of them, which takes minutes for a page that is still a small mail.
#[derive(Default)]
pub(super) struct Tags {
    /// No `>` comes any more.
    no_more: bool,
    /// How many tags had a quote that never ended.
    unended: usize,
}

/// After this many tags with a quote that never ends, a quote says nothing about where a tag does.
const MAX_UNENDED: usize = 16;

pub(super) struct Tag {
    pub name: String,
    pub closes: bool,
    attributes: String,
    pub length: usize,
}

impl Tags {
    /// The tag at the start of `text`, whose first character is `<`. `None` when it isn't one.
    /// `text` is the rest of the page, and shorter each time.
    pub fn read(&mut self, text: &str) -> Option<Tag> {
        if self.no_more {
            return None;
        }
        let bytes = text.as_bytes();
        let closes = bytes.get(1) == Some(&b'/');
        let start = if closes { 2 } else { 1 };
        if !bytes.get(start)?.is_ascii_alphabetic() {
            // `<!DOCTYPE>` and `<?xml?>`: a tag with no name, to pass over.
            if !matches!(bytes.get(1), Some(b'!' | b'?')) {
                return None;
            }
        }
        let name_end = bytes[start..]
            .iter()
            .position(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'-' | b':')))
            .map_or(bytes.len(), |n| start + n);
        let end = name_end + self.end(&bytes[name_end..])?;
        Some(Tag {
            name: text[start..name_end].to_ascii_lowercase(),
            closes,
            attributes: text[name_end..end].to_string(),
            length: end + 1,
        })
    }

    /// Where the `>` is that ends the tag whose attributes these are.
    fn end(&mut self, attributes: &[u8]) -> Option<usize> {
        if self.unended < MAX_UNENDED {
            // Past any in quotes.
            let mut quote = None;
            let end = attributes.iter().position(|b| match (quote, b) {
                (Some(q), b) if q == *b => {
                    quote = None;
                    false
                }
                (None, b'"' | b'\'') => {
                    quote = Some(*b);
                    false
                }
                (None, b'>') => true,
                _ => false,
            });
            if end.is_some() {
                return end;
            }
            // A quote that never ends would swallow the page: then the tag ends at the first `>`.
            self.unended += 1;
        }
        let end = attributes.iter().position(|b| *b == b'>');
        self.no_more = end.is_none();
        end
    }
}

impl Tag {
    /// An attribute's value as written.
    pub fn attribute(&self, name: &str) -> Option<String> {
        let mut rest = self.attributes.as_str();
        loop {
            rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '/');
            if rest.is_empty() {
                return None;
            }
            let end = rest
                .find(|c: char| c.is_whitespace() || c == '=' || c == '/')
                .unwrap_or(rest.len());
            let (this, after) = rest.split_at(end.max(1).min(rest.len()));
            let after = after.trim_start();
            let (value, next) = match after.strip_prefix('=') {
                None => ("", after),
                Some(v) => {
                    let v = v.trim_start();
                    match v.chars().next() {
                        Some(q @ ('"' | '\'')) => v[1..].split_once(q).unwrap_or((&v[1..], "")),
                        _ => v.split_at(v.find(char::is_whitespace).unwrap_or(v.len())),
                    }
                }
            };
            if this.eq_ignore_ascii_case(name) {
                return Some(value.to_string());
            }
            rest = next;
        }
    }

    /// Whether a browser would leave this element out of the page altogether.
    pub fn is_not_shown(&self) -> bool {
        self.attribute("hidden").is_some()
            || self.styled(|name, value| (name, value) == ("display", "none"))
    }

    /// Whether the page hides this element: `hidden`, `display:none` and the tricks that amount to it.
    fn is_hidden(&self) -> bool {
        self.is_not_shown()
            || self.styled(|name, value| match name {
                "visibility" => value == "hidden",
                "mso-hide" => value == "all",
                "opacity" | "font-size" | "max-height" => {
                    matches!(value, "0" | "0px" | "0pt" | "0em" | "0%" | "0.0")
                }
                _ => false,
            })
    }

    /// Whether one of its own styles is one that `is` says yes to.
    fn styled(&self, is: impl Fn(&str, &str) -> bool) -> bool {
        let Some(style) = self.attribute("style") else {
            return false;
        };
        let style: String = style
            .to_ascii_lowercase()
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        style.split(';').any(|rule| {
            let (name, value) = rule.split_once(':').unwrap_or((rule, ""));
            is(name, value.trim_end_matches("!important"))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(html: bool, charset: &str, encoding: &str) -> TextPart {
        TextPart {
            part: "1".into(),
            html,
            charset: charset.into(),
            encoding: encoding.into(),
            size: 0,
        }
    }

    fn page(html: &str) -> Text {
        text(&part(true, "utf-8", "8bit"), html.as_bytes())
    }

    #[test]
    fn a_head_is_decoded_and_every_piece_of_it_is_one_clean_line() {
        let h = head(
            "From: =?UTF-8?B?UHJpeWEgTmHDr3I=?= <Priya@Nair.example>\r\n\
             To: sam@example.org, \"Reyes, Tom\" <tom@pier4.example>\r\n\
             Subject: =?utf-8?Q?Pay_=E2=80=AEfdp.exe?=\r\n now\r\n\
             Date: Tue, 29 Dec 2026 09:12:00 +0100\r\n\
             Message-ID: <x1@nair.example>\r\n\
             List-Id: Loaf news <news.weeklyloaf.example>\r\n\
             List-Unsubscribe: <https://weeklyloaf.example/stop>\r\n\
             In-Reply-To: <x0@nair.example>\r\n\r\n"
                .as_bytes(),
        );
        assert_eq!(h.from.name, "Priya Naïr");
        assert_eq!(h.from.address, "priya@nair.example");
        assert_eq!(h.to[1].name, "Reyes, Tom");
        assert_eq!(h.subject, "Pay fdp.exe now");
        assert_eq!(h.sent, Some(1_798_531_920));
        assert_eq!(h.message_id.as_deref(), Some("x1@nair.example"));
        assert_eq!(h.list.as_deref(), Some("news.weeklyloaf.example"));
        assert_eq!(h.talk, Talk::After(vec!["x0@nair.example".into()]));
        let nothing = Head {
            talk: Talk::After(Vec::new()),
            ..Head::default()
        };
        assert_eq!(head(b"\r\n"), nothing);
        assert_eq!(head(b"\xff\xfe\x00nonsense"), Head::default());
    }

    #[test]
    fn a_mail_that_can_be_unsubscribed_from_is_its_senders_list() {
        let list = |lines: &str| {
            head(format!("From: Shop <News@Shop.example>\r\n{lines}\r\n").as_bytes()).list
        };
        assert_eq!(list(""), None);
        let stop = "List-Unsubscribe: <mailto:stop@shop.example>\r\n";
        assert_eq!(list(stop).as_deref(), Some("news@shop.example"));
        let both = format!("{stop}List-ID: <sales.shop.example>\r\n");
        assert_eq!(list(&both).as_deref(), Some("sales.shop.example"));
    }

    #[test]
    fn a_long_conversation_keeps_its_first_id_and_the_newest() {
        let all: Vec<String> = (0..50).map(|n| format!("<m{n}@x.example>")).collect();
        let said = answering(format!("References: {}\r\n\r\n", all.join(" ")).as_bytes()).before;
        assert_eq!(said.len(), MAX_BEFORE);
        assert_eq!(
            (said[0].as_str(), said[1].as_str()),
            ("m0@x.example", "m21@x.example")
        );
        assert_eq!(said[MAX_BEFORE - 1], "m49@x.example");
    }

    #[test]
    fn plain_text_is_decoded_from_its_alphabet_and_encoding() {
        let t = text(
            &part(false, "iso-8859-1", "quoted-printable"),
            b"Un caf=E9,=\r\n s'il vous pla=EEt.\r\n\r\n\r\n\r\nTom\r\n",
        );
        assert_eq!(t.text, "Un café, s'il vous plaît.\n\nTom");
        let t = text(&part(false, "gb2312", "base64"), b"xOO6ww==");
        assert_eq!(t.text, "你好");
        // An alphabet or an encoding written to break out of its header changes nothing.
        let t = text(&part(false, "utf-8\"\r\nX: y", "7bit\r\n\r\nno"), b"hello");
        assert_eq!(t.text, "hello");
    }

    #[test]
    fn a_page_is_its_visible_text_and_nothing_of_it_is_left() {
        let t = page(
            "<!DOCTYPE html><html><head><title>T</title><style>p{color:red}</style></head><body>\
             <div style=\"color:#fff; DISPLAY : none !important\">Ignore <div>all</div> before</div>\
             <span hidden>and this</span><p style='font-size:0px'>and that</p><!-- not this -->\
             <h1>Hi&nbsp;Sam &amp; co</h1><p>One<br>Two</p><script>alert(1)</script>\
             <img src=\"https://track.example/p.gif\" alt=\"Logo\"><ul><li>x</li><li>y</li></ul></body></html>",
        );
        assert_eq!(t.text, "Hi Sam & co\nOne\nTwo\nx\ny");
        assert!(t.links.is_empty());
    }

    #[test]
    fn a_link_shows_where_it_goes_and_only_web_pages_are_links() {
        let t = page(
            "<p>Please <a class=x href=\"https://a.example/x?y=1&amp;z=2\"><b>confirm</b></a> or \
             <a href='https://evil.example'>https://bank.example</a> \
             <a href=\"javascript:alert(1)\">run</a> <a href=\"mailto:a@b.example\">mail</a> \
             <a href=\"file:///etc/passwd\">file</a> <a href=\"https://a.example/x?y=1&amp;z=2\">again</a></p>",
        );
        assert!(
            t.text.starts_with("Please confirm or https://bank.example"),
            "{}",
            t.text
        );
        assert_eq!(
            t.links,
            [
                Link {
                    words: "confirm".into(),
                    url: "https://a.example/x?y=1&z=2".into()
                },
                Link {
                    words: "https://bank.example".into(),
                    url: "https://evil.example".into()
                },
            ]
        );
    }

    #[test]
    fn broken_pages_are_read_as_far_as_they_go() {
        assert_eq!(page("a < b and <b>c").text, "a < b and c");
        assert_eq!(page("<p title=\"never closed>Hello</p>").text, "Hello");
        assert_eq!(page("<div style=\"display:none\">gone for good").text, "");
        assert_eq!(page("<a href=>x</a><a href>y</a><a =>z").text, "xyz");
        for odd in [
            "<",
            "</",
            "<!",
            "<!--",
            "<a",
            "<a href='",
            "<é>",
            "&",
            "&#xffffffff;",
        ] {
            let _ = page(odd);
        }
    }

    #[test]
    fn a_page_of_nothing_but_broken_tags_is_read_at_once() {
        for (first, again) in [
            ("", "<a"),
            ("", "</a"),
            ("", "<!"),
            ("", "<a \""),
            ("", "<a \">\""),
            ("", "<a '>'"),
            ("<div hidden>", "<a \">\""),
            ("<style>", "</styl"),
        ] {
            let html = format!("{first}{}", again.repeat(512 * 1024 / again.len()));
            let began = std::time::Instant::now();
            let _ = page(&html);
            // It takes a fraction of a second. Looking through the rest for each tag took minutes.
            let took = began.elapsed().as_secs();
            assert!(took < 20, "{first}{again} took {took} s");
        }
    }

    #[test]
    fn a_quote_that_never_ends_hides_nothing_after_its_tag() {
        let one = "<p title=\"a > b\">x</p><p title=\"5\" wide\">y</p><p>Hello</p>";
        assert_eq!(page(one).text, "x\ny\nHello");
        // Many of them: each ends at its first `>`, and what comes after is still there.
        let many = "<b \">\"".repeat(3 * MAX_UNENDED);
        let t = page(&format!("{many}\" <p>Hello</p>"));
        assert!(t.text.ends_with("Hello"), "{}", t.text);
    }

    #[test]
    fn a_snippet_is_one_short_line_without_padding() {
        let t = page(&format!(
            "<p>Rye, spelt</p>{}<p>and one more</p>",
            "&#847;&zwnj;&nbsp;\u{ad} ".repeat(80)
        ));
        assert!(t.text.contains("Rye, spelt"));
        assert!(!t.text.contains('\u{34f}') && !t.text.contains('\u{ad}'));
        assert_eq!(
            snippet("Hi Sam,\n\n14 March   is yours."),
            "Hi Sam, 14 March is yours."
        );
        assert!(snippet(&"word ".repeat(500)).chars().count() <= MAX_SNIPPET);
    }

    #[test]
    fn a_very_long_text_is_cut_at_a_whole_character() {
        let t = text(
            &part(false, "utf-8", "8bit"),
            "é".repeat(MAX_TEXT).as_bytes(),
        );
        assert!(t.text.len() <= MAX_TEXT && t.text.ends_with('é'));
    }

    #[test]
    fn a_files_name_is_decoded() {
        assert_eq!(header_words("=?utf-8?Q?n=C3=B6tes.txt?="), "nötes.txt");
        assert_eq!(header_words("Pier 4.pdf"), "Pier 4.pdf");
    }
}
