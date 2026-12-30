// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Gmail says of a mail, as PM keeps one. Pure.
//!
//! Gmail has already taken the mail apart: headers with their words decoded, parts with their transfer
//! encoding undone. PM puts the headers back into lines and gives both to the same readers iCloud's mail
//! goes through ([`crate::mail::text`]), so one set of rules decides what a mail may show.

use base64::Engine;
use chrono::{DateTime, Utc};
use serde::Deserialize;

use crate::mail::imap::TEXT_LIMIT;
use crate::mail::shape::{
    choose, file as as_named, sent_name, MailFile, Shape, TextPart, MAX_DEPTH, MAX_FILES,
};
use crate::mail::text::{self, Answering, Head, Talk, Text};

/// The headers PM reads.
pub const HEADERS: [&str; 8] = [
    "From",
    "To",
    "Cc",
    "Subject",
    "Date",
    "Message-ID",
    "List-ID",
    "List-Unsubscribe",
];

/// And those an answer to it needs.
pub const ANSWERING: [&str; 3] = ["Reply-To", "References", "In-Reply-To"];

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RawMail {
    pub id: String,
    /// The conversation it is in.
    thread_id: Option<String>,
    pub label_ids: Vec<String>,
    /// When Gmail got it, in thousandths of a second.
    internal_date: String,
    payload: Part,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Part {
    part_id: String,
    mime_type: String,
    filename: String,
    headers: Vec<Header>,
    body: Body,
    parts: Vec<Part>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Header {
    name: String,
    value: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Body {
    data: Option<String>,
    attachment_id: Option<String>,
    size: u64,
}

impl Part {
    fn header(&self, name: &str) -> &str {
        self.headers
            .iter()
            .find(|h| h.name.eq_ignore_ascii_case(name))
            .map_or("", |h| h.value.as_str())
    }

    fn at(&self, id: &str) -> Option<&Part> {
        if self.part_id == id {
            return Some(self);
        }
        self.parts.iter().find_map(|p| p.at(id))
    }

    fn at_mut(&mut self, id: &str) -> Option<&mut Part> {
        if self.part_id == id {
            return Some(self);
        }
        self.parts.iter_mut().find_map(|p| p.at_mut(id))
    }
}

impl RawMail {
    pub fn received(&self) -> DateTime<Utc> {
        self.internal_date
            .parse()
            .ok()
            .and_then(DateTime::from_timestamp_millis)
            .unwrap_or(DateTime::UNIX_EPOCH)
    }

    pub fn has(&self, label: &str) -> bool {
        self.label_ids.iter().any(|l| l == label)
    }

    pub fn head(&self) -> Head {
        Head {
            talk: self.thread_id.clone().map_or(Talk::Unknown, Talk::Named),
            ..text::head(self.lines(&HEADERS).as_bytes())
        }
    }

    /// What an answer to it needs. Only what was asked for [`ANSWERING`] says.
    pub fn answering(&self) -> Answering {
        Answering {
            thread: self.thread_id.clone(),
            ..text::answering(self.lines(&ANSWERING).as_bytes())
        }
    }

    fn lines(&self, names: &[&str]) -> String {
        let mut lines = String::new();
        for name in names {
            let value = self.payload.header(name);
            if !value.is_empty() {
                // One line each, whatever is in it: a value can't begin a header of its own.
                let value: String = value
                    .chars()
                    .map(|c| if c.is_control() { ' ' } else { c })
                    .collect();
                lines.push_str(&format!("{name}: {value}\r\n"));
            }
        }
        lines.push_str("\r\n");
        lines
    }

    /// What the mail is made of. Only a whole mail says.
    pub fn shape(&self) -> Shape {
        let (mut plain, mut html, mut files) = (None, None, Vec::new());
        walk(&self.payload, 0, &mut plain, &mut html, &mut files);
        Shape {
            text: choose(plain, html),
            files: files.into_iter().map(|(file, _)| file).collect(),
        }
    }

    /// The same files as [`RawMail::shape`] names, in the same order, each with what is in it.
    pub fn files(&self) -> Vec<(MailFile, Option<Piece>)> {
        let mut files = Vec::new();
        walk(&self.payload, 0, &mut None, &mut None, &mut files);
        files
            .into_iter()
            .map(|(file, p)| (file, p.piece()))
            .collect()
    }

    /// The text as PM keeps it.
    pub fn text(&self) -> Text {
        let Some(mut part) = self.shape().text else {
            return Text::default();
        };
        let Some(data) = self
            .payload
            .at(&part.part)
            .and_then(|p| p.body.data.as_deref())
        else {
            return Text::default();
        };
        // A very long one has only its start read, as iCloud's has.
        let bytes = as_said(&mut part, data, TEXT_LIMIT);
        text::text(&part, &bytes)
    }

    /// The mail's page, if it has one.
    pub fn page(&self) -> Option<(TextPart, Piece)> {
        let mut html = None;
        walk(&self.payload, 0, &mut None, &mut html, &mut Vec::new());
        let part = html?;
        let piece = self.payload.at(&part.part)?.piece()?;
        Some((part, piece))
    }

    /// The pictures sent along for its page, by the name the page has for each.
    pub fn pictures(&self) -> Vec<(String, Piece)> {
        fn look(part: &Part, depth: usize, out: &mut Vec<(String, Piece)>) {
            if depth > MAX_DEPTH || out.len() >= MAX_FILES {
                return;
            }
            let name = part.header("Content-ID");
            if !name.is_empty() && part.mime_type.to_ascii_lowercase().starts_with("image/") {
                out.extend(part.piece().map(|p| (sent_name(name), p)));
            }
            for inside in &part.parts {
                look(inside, depth + 1, out);
            }
        }
        let mut out = Vec::new();
        look(&self.payload, 0, &mut out);
        out
    }

    /// The text's own id, when Gmail left it out of the mail.
    pub(super) fn text_apart(&self) -> Option<String> {
        let part = self.payload.at(&self.shape().text?.part)?;
        if part.body.data.is_some() {
            return None;
        }
        part.body.attachment_id.clone()
    }

    pub(super) fn put_text(&mut self, data: String) {
        let Some(at) = self.shape().text else { return };
        if let Some(part) = self.payload.at_mut(&at.part) {
            part.body.data = Some(data);
        }
    }
}

/// A piece of a mail: here, or kept apart under an id of its own. As Gmail writes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Piece {
    Here(String),
    Apart(String),
}

impl Part {
    fn piece(&self) -> Option<Piece> {
        let here = self.body.data.clone().map(Piece::Here);
        here.or_else(|| self.body.attachment_id.clone().map(Piece::Apart))
    }
}

/// The start of a text, up to `most` bytes, and in `part` how to read it.
pub fn as_said(part: &mut TextPart, data: &str, most: usize) -> Vec<u8> {
    let mut bytes = decoded(data);
    let cut = bytes.len() > most;
    bytes.truncate(most);
    // Gmail hands texts over as UTF-8 whatever they were written in. One that isn't is read as the mail
    // says. The old Japanese and Chinese ways of writing look like plain letters, but for the escapes in
    // them.
    let escapes = bytes.contains(&0x1b) || part.charset.to_ascii_lowercase().starts_with("hz");
    if !escapes && is_utf8(&bytes, cut) {
        part.charset = "utf-8".into();
    }
    bytes
}

/// Whether the bytes are UTF-8. Where PM `cut` them, the last letter may be a half one.
fn is_utf8(bytes: &[u8], cut: bool) -> bool {
    match std::str::from_utf8(bytes) {
        Ok(_) => true,
        Err(e) => cut && e.error_len().is_none(),
    }
}

/// Gmail's base64, with or without the padding. What can't be read is no text.
pub fn decoded(data: &str) -> Vec<u8> {
    file(data).unwrap_or_default()
}

/// The same for a file, where half of one is none.
pub fn file(data: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(data.trim_end_matches('='))
        .ok()
}

fn walk<'a>(
    part: &'a Part,
    depth: usize,
    plain: &mut Option<TextPart>,
    html: &mut Option<TextPart>,
    files: &mut Vec<(MailFile, &'a Part)>,
) {
    if depth > MAX_DEPTH {
        return;
    }
    let kind = part.mime_type.to_ascii_lowercase();
    let disposition = part.header("Content-Disposition").trim_start();
    let attached = disposition
        .get(..10)
        .is_some_and(|d| d.eq_ignore_ascii_case("attachment"));
    let named = !part.filename.is_empty();
    if matches!(kind.as_str(), "text/plain" | "text/html") && !attached && !named {
        let is_html = kind == "text/html";
        let slot = if is_html { html } else { plain };
        if slot.is_none() {
            *slot = Some(TextPart {
                part: part.part_id.clone(),
                html: is_html,
                charset: charset(part.header("Content-Type")),
                encoding: "8bit".into(),
                size: part.body.size,
            });
        }
        return;
    }
    if attached || named {
        if files.len() < MAX_FILES {
            files.push((as_named(Some(&part.filename), part.body.size), part));
        }
        // What a forwarded mail holds is that mail's, not this one's.
        return;
    }
    for inside in &part.parts {
        walk(inside, depth + 1, plain, html, files);
    }
}

/// `text/plain; charset="iso-8859-1"`: the last word. Utf-8 where nothing is said.
fn charset(content_type: &str) -> String {
    content_type
        .split(';')
        .skip(1)
        .filter_map(|p| p.split_once('='))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case("charset"))
        .map(|(_, value)| value.trim().trim_matches('"').to_string())
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| "utf-8".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn b64(text: &[u8]) -> String {
        base64::engine::general_purpose::URL_SAFE.encode(text)
    }

    fn mail(value: serde_json::Value) -> RawMail {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn headers_become_the_same_head_as_icloud_mail() {
        let m = mail(json!({
            "id": "a1", "internalDate": "1798560000000", "labelIds": ["INBOX", "UNREAD"],
            "payload": {"mimeType": "text/plain", "headers": [
                {"name": "from", "value": "\"Harbour, M\u{fc}ller\" <Office@Example.org>"},
                {"name": "To", "value": "mia@example.org, Ann <ann@example.org>"},
                {"name": "Subject", "value": "Pier 4\r\nBcc: someone@example.org"},
                {"name": "List-Id", "value": "News <news.example.org>"},
                {"name": "Message-Id", "value": "<m1@example.org>"}
            ]}
        }));
        let head = m.head();
        assert_eq!(head.from.name, "Harbour, M\u{fc}ller");
        assert_eq!(head.from.address, "office@example.org");
        assert_eq!(head.to.len(), 2);
        assert_eq!(head.subject, "Pier 4 Bcc: someone@example.org");
        assert_eq!(head.message_id.as_deref(), Some("m1@example.org"));
        assert_eq!(head.list.as_deref(), Some("news.example.org"));
        assert_eq!(m.received().timestamp(), 1_798_560_000);
        assert!(m.has("UNREAD") && !m.has("STARRED"));
    }

    #[test]
    fn the_text_and_the_files_are_told_apart() {
        let m = mail(
            json!({"id": "a1", "payload": {"mimeType": "multipart/mixed", "parts": [
                {"partId": "0", "mimeType": "multipart/alternative", "parts": [
                    {"partId": "0.0", "mimeType": "text/plain",
                     "headers": [{"name": "Content-Type", "value": "text/plain; charset=\"ISO-8859-1\""}],
                     "body": {"size": 12, "data": b64("Caf\u{e9} at nine".as_bytes())}},
                    {"partId": "0.1", "mimeType": "text/html", "body": {"size": 40, "data": b64(b"<p>Cafe</p>")}}
                ]},
                {"partId": "1", "mimeType": "application/pdf", "filename": "Pier.pdf",
                 "body": {"attachmentId": "x", "size": 900}},
                {"partId": "2", "mimeType": "message/rfc822", "filename": "old.eml", "body": {"size": 5},
                 "parts": [{"partId": "2.0", "mimeType": "text/plain", "body": {"data": b64(b"not this")}}]}
            ]}}),
        );
        let shape = m.shape();
        assert_eq!(shape.text.as_ref().unwrap().part, "0.0");
        let files: Vec<_> = shape
            .files
            .iter()
            .map(|f| (f.name.as_str(), f.size))
            .collect();
        assert_eq!(files, [("Pier.pdf", 900), ("old.eml", 5)]);
        // Said to be Latin, and handed over as UTF-8.
        assert_eq!(m.text().text, "Caf\u{e9} at nine");
    }

    #[test]
    fn a_text_that_is_not_utf8_is_read_as_the_mail_says() {
        let text = |charset: &str, bytes: &[u8]| {
            mail(json!({"id": "a1", "payload": {"mimeType": "text/plain",
                "headers": [{"name": "Content-Type", "value": format!("text/plain; charset={charset}")}],
                "body": {"data": b64(bytes)}}}))
            .text()
            .text
        };
        assert_eq!(text("iso-8859-1", b"Caf\xe9"), "Caf\u{e9}");
        assert_eq!(text("ISO-2022-JP", b"\x1b$B$3$s\x1b(B"), "\u{3053}\u{3093}");
        assert_eq!(text("us-ascii", b"plain"), "plain");
    }

    #[test]
    fn a_page_is_read_as_text_and_a_long_one_is_fetched_apart() {
        let mut m = mail(json!({"id": "a1", "payload": {"mimeType": "text/html",
            "body": {"attachmentId": "big", "size": 90_000}}}));
        assert_eq!(m.text_apart().as_deref(), Some("big"));
        assert_eq!(m.text().text, "");
        m.put_text(b64(
            b"<p>Hello <a href=\"https://example.org/x\">there</a></p><img src=\"https://example.org/p.gif\">",
        ));
        assert_eq!(m.text_apart(), None);
        let text = m.text();
        assert_eq!(text.text, "Hello there");
        assert_eq!(text.links[0].url, "https://example.org/x");
    }

    #[test]
    fn a_mail_with_nothing_in_it_is_an_empty_one() {
        let m = mail(json!({"id": "a1"}));
        assert_eq!(m.shape(), Shape::default());
        assert_eq!(m.text(), Text::default());
        assert_eq!(m.received(), DateTime::UNIX_EPOCH);
    }
}
