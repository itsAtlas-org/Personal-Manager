// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a message is made of, from the server's description of it (`BODYSTRUCTURE`): which part holds
//! the text PM shows, and the names of the files with it. Pure. PM reads the description so that it
//! can fetch one small part instead of a whole message with its attachments.

use serde::{Deserialize, Serialize};

use super::imap::parse::Value;
use super::text::{clean_line, header_words};

/// Deeper than any real message nests.
pub(super) const MAX_DEPTH: usize = 20;
/// The most files PM names for one message.
pub(super) const MAX_FILES: usize = 50;
/// A plain part this small beside a page many times its size only says that the mail has a page.
const STUB: u64 = 200;

/// The part that holds a message's text, and how it is written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TextPart {
    /// Its number, as the server counts: `1`, `1.2`.
    pub part: String,
    pub html: bool,
    pub charset: String,
    pub encoding: String,
    pub size: u64,
}

impl TextPart {
    /// PM has only the mail's headers: what is in it is found out when somebody opens it.
    pub fn unknown() -> TextPart {
        TextPart {
            part: String::new(),
            html: false,
            charset: String::new(),
            encoding: String::new(),
            size: 0,
        }
    }
}

/// A file that came with a message. PM shows its name and size, and fetches it only when asked to
/// ([`super::files`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailFile {
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Shape {
    pub text: Option<TextPart>,
    pub files: Vec<MailFile>,
}

/// Read a body structure. One PM can't read has no text and no files.
pub fn shape(structure: &Value) -> Shape {
    let mut found = Found::default();
    if let Some(items) = structure.list() {
        walk(items, "", 0, &mut found);
    }
    Shape {
        text: choose(found.plain, found.html),
        files: found.files.into_iter().map(|f| f.file).collect(),
    }
}

/// A file and where in its message it is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placed {
    pub file: MailFile,
    pub part: String,
    pub encoding: String,
}

/// The same files as [`shape`] names, in the same order, with where each is.
pub fn files(structure: &Value) -> Vec<Placed> {
    let mut found = Found::default();
    if let Some(items) = structure.list() {
        walk(items, "", 0, &mut found);
    }
    found.files
}

/// Which of a mail's two texts to show.
pub(super) fn choose(plain: Option<TextPart>, html: Option<TextPart>) -> Option<TextPart> {
    match (plain, html) {
        (Some(plain), Some(html)) if plain.size < STUB && html.size > plain.size * 20 => Some(html),
        (Some(plain), _) => Some(plain),
        (None, html) => html,
    }
}

/// A file as PM names it.
pub(super) fn file(name: Option<&str>, size: u64) -> MailFile {
    MailFile {
        name: name
            .map(clean_line)
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "A file with no name".into()),
        size,
    }
}

/// A picture sent along for the mail's page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sent {
    /// What the page calls it.
    pub name: String,
    pub part: String,
    pub encoding: String,
    pub size: u64,
}

/// The mail's page and the pictures that came with it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Look {
    pub page: Option<TextPart>,
    pub pictures: Vec<Sent>,
}

/// How a mail looks, out of its body structure.
pub fn look(structure: &Value) -> Look {
    let mut found = Found::default();
    if let Some(items) = structure.list() {
        walk(items, "", 0, &mut found);
    }
    Look {
        page: found.html,
        pictures: found.pictures,
    }
}

#[derive(Default)]
struct Found {
    plain: Option<TextPart>,
    html: Option<TextPart>,
    files: Vec<Placed>,
    pictures: Vec<Sent>,
}

fn walk(items: &[Value], at: &str, depth: usize, found: &mut Found) {
    if depth > MAX_DEPTH {
        return;
    }
    let inside = |n: usize| {
        if at.is_empty() {
            n.to_string()
        } else {
            format!("{at}.{n}")
        }
    };
    // A message of several parts begins with them; one part begins with its type.
    if items.first().is_some_and(|v| v.list().is_some()) {
        for (n, part) in items.iter().map_while(Value::list).enumerate() {
            walk(part, &inside(n + 1), depth + 1, found);
        }
        return;
    }
    let word = |i: usize| {
        items
            .get(i)
            .and_then(Value::text)
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    let (kind, sub) = (word(0), word(1));
    let size = items.get(6).and_then(Value::number).unwrap_or(0);
    // Where the disposition stands depends on the type: a text part has its line count before it, and
    // a message within the message its envelope, its own structure and its line count.
    let disposition = items
        .get(match (kind.as_str(), sub.as_str()) {
            ("text", _) => 9,
            ("message", "rfc822" | "global") => 11,
            _ => 8,
        })
        .and_then(Value::list);
    let attached = disposition
        .and_then(<[Value]>::first)
        .is_some_and(|v| v.is("attachment"));
    let name = disposition
        .and_then(|d| d.get(1))
        .and_then(|p| param(p, "filename"))
        .or_else(|| items.get(2).and_then(|p| param(p, "name")));

    let is_text = kind == "text" && matches!(sub.as_str(), "plain" | "html");
    if is_text && !attached && name.is_none() {
        let slot = if sub == "html" {
            &mut found.html
        } else {
            &mut found.plain
        };
        if slot.is_none() {
            *slot = Some(TextPart {
                part: if at.is_empty() { "1".into() } else { at.into() },
                html: sub == "html",
                charset: items
                    .get(2)
                    .and_then(|p| param(p, "charset"))
                    .unwrap_or_else(|| "utf-8".into()),
                encoding: word(5),
                size,
            });
        }
        return;
    }
    let called = items.get(3).and_then(Value::text).unwrap_or_default();
    if kind == "image" && !called.is_empty() && found.pictures.len() < MAX_FILES {
        found.pictures.push(Sent {
            name: sent_name(&called),
            part: if at.is_empty() { "1".into() } else { at.into() },
            encoding: word(5),
            size,
        });
    }
    // A picture that belongs to the page, not to the reader, has no name and is not "attached".
    if (attached || name.is_some()) && found.files.len() < MAX_FILES {
        // Written as text, a file is a third larger than it is.
        let size = if word(5) == "base64" {
            size / 4 * 3
        } else {
            size
        };
        found.files.push(Placed {
            file: file(name.as_deref(), size),
            part: if at.is_empty() { "1".into() } else { at.into() },
            encoding: word(5),
        });
    }
}

/// A parameter by name, decoded: `("FILENAME" "Pier.pdf")`, or the forms for other alphabets.
fn param(params: &Value, name: &str) -> Option<String> {
    let pairs = params.list()?;
    let starred = format!("{name}*");
    pairs.as_chunks::<2>().0.iter().find_map(|pair| {
        if pair[0].is(name) {
            return Some(header_words(&pair[1].text()?));
        }
        // RFC 2231: utf-8''Pier%204.pdf
        pair[0].is(&starred).then(|| {
            let raw = pair[1].text().unwrap_or_default();
            percent_decoded(raw.splitn(3, '\'').last().unwrap_or_default())
        })
    })
}

/// The name a picture was sent under, however it is written: `<a1@example.org>`, `a1%40example.org`.
pub(super) fn sent_name(raw: &str) -> String {
    let raw = raw.trim().trim_start_matches('<').trim_end_matches('>');
    percent_decoded(raw).to_lowercase()
}

fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let byte = (bytes[i] == b'%')
            .then(|| bytes.get(i + 1..i + 3))
            .flatten()
            .and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok());
        match byte {
            Some(b) => {
                out.push(b);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::imap::parse::{response, Response};

    fn read(structure: &str) -> Shape {
        let Some(Response::Data(values)) = response(format!("* {structure}\r\n").as_bytes()) else {
            panic!("not data")
        };
        shape(&values[0])
    }

    #[test]
    fn one_part_is_part_one() {
        let s = read(
            r#"("TEXT" "PLAIN" ("CHARSET" "iso-8859-1") NIL NIL "QUOTED-PRINTABLE" 1152 23 NIL NIL NIL NIL)"#,
        );
        let text = s.text.unwrap();
        assert_eq!(
            (text.part.as_str(), text.html, text.size),
            ("1", false, 1152)
        );
        assert_eq!(
            (text.charset.as_str(), text.encoding.as_str()),
            ("iso-8859-1", "quoted-printable")
        );
        assert!(s.files.is_empty());
    }

    #[test]
    fn the_text_is_found_inside_and_the_files_are_named() {
        let s = read(
            r#"(((("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 900 20 NIL NIL NIL NIL)("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "7BIT" 9000 80 NIL NIL NIL NIL) "ALTERNATIVE" NIL NIL NIL NIL)("IMAGE" "PNG" NIL "<logo>" NIL "BASE64" 400 NIL ("INLINE" NIL) NIL NIL) "RELATED" NIL NIL NIL NIL)("APPLICATION" "PDF" ("NAME" "x.pdf") NIL NIL "BASE64" 4000 NIL ("ATTACHMENT" ("FILENAME*" "utf-8''Pier%204%20caf%C3%A9.pdf")) NIL NIL)("TEXT" "PLAIN" NIL NIL NIL "7BIT" 40 2 NIL ("ATTACHMENT" ("FILENAME" "=?utf-8?Q?n=C3=B6tes.txt?=")) NIL NIL) "MIXED" NIL NIL NIL NIL)"#,
        );
        assert_eq!(s.text.unwrap().part, "1.1.1");
        assert_eq!(
            s.files,
            [
                MailFile {
                    name: "Pier 4 café.pdf".into(),
                    size: 3000
                },
                MailFile {
                    name: "nötes.txt".into(),
                    size: 40
                },
            ]
        );
    }

    #[test]
    fn a_stub_gives_way_to_the_page_and_a_page_alone_is_read() {
        let both = |plain: u32| {
            read(&format!(
                r#"(("TEXT" "PLAIN" NIL NIL NIL "7BIT" {plain} 2)("TEXT" "HTML" NIL NIL NIL "BASE64" 9000 80) "ALTERNATIVE")"#
            ))
            .text
            .unwrap()
        };
        assert!(both(60).html);
        assert!(!both(700).html);
        let page = read(r#"("TEXT" "HTML" NIL NIL NIL "BASE64" 9000 80)"#)
            .text
            .unwrap();
        assert!(page.html && page.charset == "utf-8");
    }

    #[test]
    fn a_message_within_a_message_is_a_file_and_not_the_text() {
        let s = read(
            r#"(("TEXT" "PLAIN" NIL NIL NIL "7BIT" 300 2 NIL NIL NIL NIL)("MESSAGE" "RFC822" ("NAME" "Fwd.eml") NIL NIL "7BIT" 800 (NIL NIL NIL NIL NIL NIL NIL NIL NIL NIL) ("TEXT" "PLAIN" NIL NIL NIL "7BIT" 5 1) 20 NIL ("ATTACHMENT" NIL) NIL NIL) "MIXED")"#,
        );
        assert_eq!(s.text.unwrap().part, "1");
        assert_eq!(
            s.files,
            [MailFile {
                name: "Fwd.eml".into(),
                size: 800
            }]
        );
    }

    #[test]
    fn nonsense_has_no_text_and_no_files() {
        for odd in ["NIL", "()", "(NIL)", r#"("TEXT")"#, "((((()))))", "12"] {
            assert_eq!(read(odd), Shape::default(), "{odd}");
        }
    }
}
