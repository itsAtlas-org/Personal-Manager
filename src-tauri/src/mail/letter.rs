// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mail of the person's own, as it goes out: its headers and its words, letter for letter. Pure.
//!
//! What stands in it is what the person was shown before they said yes ([`super::outbox`]), and nothing
//! else: no name of a program, no picture that reports back, no hidden word. It goes as plain words and as
//! the same words in a simple page, which most mail programs show better.
//!
//! Every line is ASCII and short, whatever was typed, so each server on the way takes it as it is. A name, a
//! subject or an address can't begin a header of its own.

use std::fmt::Write as _;

use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{DateTime, FixedOffset};
use serde::{Deserialize, Serialize};

use super::text::Party;

/// The longest line of a header or a body, without its end.
const LONGEST: usize = 76;

/// A mail somebody else wrote, as it stands under an answer or in a forwarded mail.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Quote {
    /// Who wrote it and when, in PM's words.
    pub head: String,
    pub text: String,
    /// It is handed on whole, not answered.
    #[serde(default)]
    pub forwarded: bool,
}

/// A file that goes with a mail.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Along {
    pub name: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Letter {
    pub from: Party,
    pub to: Vec<Party>,
    pub cc: Vec<Party>,
    pub bcc: Vec<Party>,
    pub subject: String,
    pub text: String,
    pub quote: Option<Quote>,
    pub files: Vec<Along>,
    /// The mail's own id, without its brackets.
    pub message_id: String,
    /// The id of the mail this answers, and those of the conversation before it.
    pub answers: Option<String>,
    pub before: Vec<String>,
    pub date: DateTime<FixedOffset>,
}

impl Letter {
    /// Everybody it goes to.
    pub fn everybody(&self) -> impl Iterator<Item = &Party> {
        self.to.iter().chain(&self.cc).chain(&self.bcc)
    }

    /// The whole mail. `blind`: with the line that names who gets a blind copy. Gmail and Outlook read
    /// from it whom to send to, and take it out; the person's own copy keeps it. What goes to an SMTP
    /// server has to be without.
    pub fn written(&self, blind: bool) -> String {
        let mut out = String::new();
        let mut line = |name: &str, value: String| {
            if !value.is_empty() {
                let _ = write!(out, "{name}: {value}\r\n");
            }
        };
        line("Date", self.date.to_rfc2822());
        line("From", people(std::slice::from_ref(&self.from)));
        line("To", people(&self.to));
        line("Cc", people(&self.cc));
        if blind {
            line("Bcc", people(&self.bcc));
        }
        line("Subject", unstructured(&self.subject));
        line("Message-ID", bracketed(&self.message_id));
        if let Some(id) = &self.answers {
            line("In-Reply-To", bracketed(id));
            let all: Vec<String> = self
                .before
                .iter()
                .filter(|b| *b != id)
                .chain([id])
                .map(|b| bracketed(b))
                .filter(|b| !b.is_empty())
                .collect();
            line("References", all.join("\r\n "));
        }
        line("MIME-Version", "1.0".into());
        // Of the mail's own id, which stands in no text: neither part can hold it.
        let edge = format!("pm-{}", plain_id(&self.message_id));
        let around = format!("{edge}-all");
        let kind = |kind: &str, edge: &str| format!("multipart/{kind};\r\n boundary=\"{edge}\"");
        if self.files.is_empty() {
            line("Content-Type", kind("alternative", &edge));
        } else {
            line("Content-Type", kind("mixed", &around));
            let _ = write!(
                out,
                "\r\n--{around}\r\nContent-Type: {}\r\n",
                kind("alternative", &edge)
            );
        }
        out.push_str("\r\n");
        for (kind, body) in [
            ("plain", words(&self.text, self.quote.as_ref())),
            ("html", page(&self.text, self.quote.as_ref())),
        ] {
            let _ = write!(
                out,
                "--{edge}\r\nContent-Type: text/{kind}; charset=\"utf-8\"\r\n\
                 Content-Transfer-Encoding: quoted-printable\r\n\r\n{}\r\n",
                quoted_printable(&body)
            );
        }
        let _ = write!(out, "--{edge}--\r\n");
        for file in &self.files {
            let _ = write!(out, "\r\n--{around}\r\n");
            attach(&mut out, file);
        }
        if !self.files.is_empty() {
            let _ = write!(out, "\r\n--{around}--\r\n");
        }
        out
    }
}

/// A file as a part of its own. A name that isn't in plain letters stands there twice: as it is, first, and
/// in plain letters for old programs.
fn attach(out: &mut String, file: &Along) {
    let plain: String = file
        .name
        .chars()
        .map(|c| match c {
            '"' | '\\' => '_',
            c if c.is_ascii_graphic() || c == ' ' => c,
            _ => '_',
        })
        .collect();
    let mut whole = String::new();
    if plain != file.name {
        whole.push_str(" filename*=utf-8''");
    }
    for b in file.name.bytes().filter(|_| plain != file.name) {
        if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_') {
            whole.push(b as char);
        } else {
            let _ = write!(whole, "%{b:02X}");
        }
    }
    if plain != file.name {
        whole.push_str(";\r\n");
    }
    let _ = write!(
        out,
        "Content-Type: {}\r\nContent-Transfer-Encoding: base64\r\n\
         Content-Disposition: attachment;\r\n{whole} filename=\"{plain}\"\r\n\r\n",
        kind_of(&file.name)
    );
    // Whole groups of three, so that only the last line can need filling up.
    for piece in file.bytes.chunks(LONGEST / 4 * 3) {
        STANDARD.encode_string(piece, out);
        out.push_str("\r\n");
    }
}

/// What a file is, by what its name ends in: so that a phone shows a picture as one. Anything PM doesn't
/// know is only a file.
fn kind_of(name: &str) -> &'static str {
    let end = name.rsplit_once('.').map_or("", |(_, end)| end);
    match end.to_ascii_lowercase().as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "txt" | "md" => "text/plain; charset=\"utf-8\"",
        "csv" => "text/csv; charset=\"utf-8\"",
        "ics" => "text/calendar; charset=\"utf-8\"",
        "zip" => "application/zip",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream",
    }
}

/// The words of a mail as they go out, with what is quoted under them: what the person is shown before they
/// say yes, and what the plain part holds.
pub fn words(text: &str, quote: Option<&Quote>) -> String {
    let mut out = one_kind_of_line_end(text).trim_end().to_string();
    let Some(quote) = quote else { return out };
    if !out.is_empty() {
        out.push_str("\n\n");
    }
    out.push_str(&quote.head);
    out.push('\n');
    let text = one_kind_of_line_end(&quote.text);
    if quote.forwarded {
        out.push('\n');
        out.push_str(text.trim_end());
    } else {
        let lines: Vec<String> = text
            .trim_end()
            .split('\n')
            .map(|l| match l {
                "" => ">".to_string(),
                l if l.starts_with('>') => format!(">{l}"),
                l => format!("> {l}"),
            })
            .collect();
        out.push_str(&lines.join("\n"));
    }
    out
}

/// The same as a page. Nothing in it is anything but text and line ends.
fn page(text: &str, quote: Option<&Quote>) -> String {
    let mut out = String::from("<html><body><div>");
    out.push_str(&as_html(text));
    out.push_str("</div>");
    if let Some(quote) = quote {
        let _ = write!(out, "<br><div>{}</div>", as_html(&quote.head));
        let text = as_html(&quote.text);
        if quote.forwarded {
            let _ = write!(out, "<br><div>{text}</div>");
        } else {
            let _ = write!(
                out,
                "<blockquote style=\"margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex\">\
                 {text}</blockquote>"
            );
        }
    }
    out.push_str("</body></html>");
    out
}

fn as_html(text: &str) -> String {
    let text = one_kind_of_line_end(text);
    let mut out = String::with_capacity(text.len() + 32);
    // A space at the start of a line or after another one is lost in a page, unless it is a hard one.
    let mut after_space = true;
    for c in text.trim_end().chars() {
        match c {
            '\n' => out.push_str("<br>\n"),
            ' ' if after_space => out.push_str("&nbsp;"),
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c => out.push(c),
        }
        after_space = matches!(c, '\n' | ' ');
    }
    out
}

/// Lines end in one way, and a character that is no text is left out.
fn one_kind_of_line_end(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect()
}

// --- headers ----------------------------------------------------------------------------------------------

/// Whether PM can send to an address: one name and one host in plain letters, and nothing that would mean
/// something else in a header or to a server.
pub fn is_address(address: &str) -> bool {
    let Some((name, host)) = address.rsplit_once('@') else {
        return false;
    };
    let plain = |c: char| c.is_ascii_alphanumeric() || "!#$%&'*+-/=?^_`{|}~.".contains(c);
    let labels: Vec<&str> = host.split('.').collect();
    !name.is_empty()
        && name.len() <= 64
        && host.len() <= 253
        && name.chars().all(plain)
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !name.contains("..")
        && labels.len() > 1
        && labels.iter().all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

/// Names with their addresses, one to a line.
fn people(list: &[Party]) -> String {
    let all: Vec<String> = list
        .iter()
        .filter(|p| is_address(&p.address))
        .map(|p| {
            let name = one_line(&p.name);
            if name.is_empty() || name.eq_ignore_ascii_case(&p.address) {
                return p.address.clone();
            }
            // A long name is on lines of its own.
            let name = phrase(&name);
            let gap = if name.contains("\r\n") { "\r\n " } else { " " };
            format!("{name}{gap}<{}>", p.address)
        })
        .collect();
    all.join(",\r\n ")
}

/// A name, in quotes or in the coding for letters outside ASCII.
fn phrase(name: &str) -> String {
    let plain = name.chars().all(|c| (' '..='~').contains(&c));
    if !plain || name.len() > LONGEST - 20 {
        return encoded(name);
    }
    let mut out = String::from("\"");
    for c in name.chars() {
        if matches!(c, '"' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

fn unstructured(text: &str) -> String {
    let text = one_line(text);
    let plain = text.chars().all(|c| (' '..='~').contains(&c));
    // What looks like coded words would be read as them.
    if plain && text.len() <= LONGEST - 10 && !text.contains("=?") {
        return text;
    }
    encoded(&text)
}

/// RFC 2047: each piece whole letters, short enough for its line.
fn encoded(text: &str) -> String {
    let mut pieces: Vec<String> = Vec::new();
    let mut piece = String::new();
    for c in text.chars() {
        if piece.len() + c.len_utf8() > 42 {
            pieces.push(std::mem::take(&mut piece));
        }
        piece.push(c);
    }
    pieces.push(piece);
    let coded: Vec<String> = pieces
        .iter()
        .map(|p| format!("=?utf-8?B?{}?=", STANDARD.encode(p)))
        .collect();
    coded.join("\r\n ")
}

fn one_line(text: &str) -> String {
    let text: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A mail's id in its brackets, or nothing where it isn't made like one.
fn bracketed(id: &str) -> String {
    if is_id(id) {
        format!("<{id}>")
    } else {
        String::new()
    }
}

/// Whether a mail's id can stand in a header.
pub fn is_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 900
        && id
            .chars()
            .all(|c| c.is_ascii_graphic() && !matches!(c, '<' | '>'))
}

fn plain_id(id: &str) -> String {
    id.chars()
        .filter(char::is_ascii_alphanumeric)
        .take(40)
        .collect()
}

/// RFC 2045: letters outside ASCII as `=C3=A9`, and no line longer than it may be.
fn quoted_printable(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + text.len() / 8);
    for (n, line) in text.split('\n').enumerate() {
        if n > 0 {
            out.push_str("\r\n");
        }
        let mut width = 0;
        let bytes = line.as_bytes();
        for (at, b) in bytes.iter().enumerate() {
            let last = at + 1 == bytes.len();
            let coded = |width: usize| match b {
                // A space at the end of a line gets lost on the way.
                b' ' | b'\t' => last,
                // A dot alone on a line ends a mail for some servers.
                b'.' => width == 0,
                b'=' => true,
                b => !(b'!'..=b'~').contains(b),
            };
            let takes = |width: usize| if coded(width) { 3 } else { 1 };
            if width + takes(width) > LONGEST - 1 {
                out.push_str("=\r\n");
                width = 0;
            }
            let (coded, takes) = (coded(width), takes(width));
            if coded {
                let _ = write!(out, "={b:02X}");
            } else {
                out.push(char::from(*b));
            }
            width += takes;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use mail_parser::MessageParser;

    fn party(name: &str, address: &str) -> Party {
        Party {
            name: name.into(),
            address: address.into(),
        }
    }

    pub(super) fn letter() -> Letter {
        Letter {
            from: party("Sam Hale", "sam@example.org"),
            to: vec![party("Mia", "mia@example.org")],
            cc: Vec::new(),
            bcc: vec![party("", "ann@example.org")],
            subject: "Saturday".into(),
            text: "Six is fine.".into(),
            quote: None,
            files: Vec::new(),
            message_id: "1f0c@example.org".into(),
            answers: None,
            before: Vec::new(),
            date: DateTime::parse_from_rfc3339("2026-12-30T16:00:00+01:00").unwrap(),
        }
    }

    /// What a mail program makes of it.
    fn read(l: &Letter) -> (Letter, String) {
        let raw = l.written(true);
        let m = MessageParser::new().parse(raw.as_bytes()).unwrap();
        let list = |a: Option<mail_parser::AddressList<'_>>| -> Vec<Party> {
            a.into_iter()
                .flat_map(|l| l.mailboxes())
                .map(|b| {
                    party(
                        b.name().unwrap_or_default(),
                        b.address().unwrap_or_default(),
                    )
                })
                .collect()
        };
        let read = Letter {
            from: list(m.from()).remove(0),
            to: list(m.to()),
            cc: list(m.cc()),
            bcc: list(m.bcc()),
            subject: m.subject().unwrap_or_default().to_string(),
            text: m.body_text(0).unwrap().replace("\r\n", "\n"),
            quote: None,
            files: Vec::new(),
            message_id: m.message_id().unwrap().to_string(),
            answers: None,
            before: Vec::new(),
            date: l.date,
        };
        let html = m.body_html(0).unwrap().replace("\r\n", "\n");
        (read, html)
    }

    #[test]
    fn files_go_with_it_whole_and_by_their_names() {
        let mut l = letter();
        let all: Vec<u8> = (0..=255).cycle().take(1_000).collect();
        l.files = [
            ("plan.pdf", &all[..]),
            ("Caf\u{e9} \"six\"; 100%.txt", b"four"),
            ("empty", b""),
        ]
        .map(|(name, bytes)| Along {
            name: name.into(),
            bytes: bytes.to_vec(),
        })
        .to_vec();
        let raw = l.written(true);
        assert!(raw.is_ascii() && raw.split("\r\n").all(|line| line.len() <= 200));
        let m = MessageParser::new().parse(raw.as_bytes()).unwrap();
        assert_eq!(m.body_text(0).unwrap(), "Six is fine.");
        let back: Vec<Along> = m
            .attachments()
            .map(|a| Along {
                name: a.attachment_name().unwrap().to_string(),
                bytes: a.decoded().into_owned(),
            })
            .collect();
        assert_eq!(back, l.files);
        assert!(raw.contains("Content-Type: application/pdf\r\n"));
    }

    #[test]
    fn a_mail_reads_back_as_it_was_written() {
        let mut l = letter();
        let (back, html) = read(&l);
        assert_eq!(back, l);
        assert_eq!(html, "<html><body><div>Six is fine.</div></body></html>");
        // Letters of every kind, long lines, and what means something in a page or a header.
        l.from.name = "S\u{e1}m \"the\" H\u{e5}le, Jr.".into();
        l.to = vec![
            party("Hale, \"Mia\" \\", "mia+trips@mail.example.org"),
            party(
                "\u{6771}\u{4eac}\u{306e}\u{53cb}\u{4eba} ".repeat(8).trim(),
                "tomo@example.org",
            ),
        ];
        l.cc = (0..40)
            .map(|n| party("", &format!("p{n}@example.org")))
            .collect();
        l.subject = "Caf\u{e9} at six? \u{2615} ".repeat(9).trim().into();
        l.text = format!(
            "  A <b>bold</b> & \"quoted\" line = 100%\n\n.\n{}\nends with a space \nlast",
            "long word ".repeat(60).trim_end()
        );
        let (back, html) = read(&l);
        assert_eq!(back, l);
        assert!(html.contains("&nbsp;&nbsp;A &lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot;"));
        for line in l.written(true).split("\r\n") {
            assert!(line.is_ascii() && line.len() <= 200, "{line}");
            assert!(line != "." && !line.contains(['\n', '\r']));
        }
        let body = l.written(true);
        let body = body.split_once("\r\n\r\n").unwrap().1;
        assert!(body.split("\r\n").all(|line| line.len() <= 76));
    }

    #[test]
    fn who_gets_a_blind_copy_stands_only_where_it_is_wanted() {
        let l = letter();
        assert!(l.written(true).contains("Bcc: ann@example.org\r\n"));
        assert!(!l.written(false).contains("ann@example.org"));
        assert_eq!(l.everybody().count(), 2);
    }

    #[test]
    fn nothing_typed_or_quoted_begins_a_header() {
        let mut l = letter();
        let evil = "x\r\nBcc: evil@example.net\r\n\r\nhello";
        l.subject = evil.into();
        l.from.name = evil.into();
        l.to = vec![
            party(evil, "mia@example.org"),
            party("", "a@example.org>\r\nBcc: <evil@example.net"),
        ];
        l.answers = Some(evil.into());
        l.before = vec![
            "a@example.org> <b@example.org".into(),
            "ok@example.org".into(),
        ];
        let raw = l.written(false);
        let head = raw.split("\r\n\r\n").next().unwrap();
        for line in head.split("\r\n") {
            assert!(!line.starts_with("Bcc"), "{head}");
        }
        assert!(!head.contains("In-Reply-To"));
        assert!(head.contains("References: <ok@example.org>\r\n"));
        assert_eq!(read(&l).0.to.len(), 1);
    }

    #[test]
    fn an_answer_says_what_it_answers() {
        let mut l = letter();
        l.answers = Some("9@example.org".into());
        l.before = vec!["7@example.org".into(), "9@example.org".into()];
        let raw = l.written(false);
        assert!(raw.contains("In-Reply-To: <9@example.org>\r\n"));
        assert!(raw.contains("References: <7@example.org>\r\n <9@example.org>\r\n"));
    }

    #[test]
    fn the_words_shown_are_the_words_sent() {
        let mut l = letter();
        l.quote = Some(Quote {
            head: "On 29 December 2026 at 14:00, Mia <mia@example.org> wrote:".into(),
            text: "Shall we say six?\r\n\r\n> Saturday?\n<script>x</script>\n".into(),
            forwarded: false,
        });
        let shown = words(&l.text, l.quote.as_ref());
        assert_eq!(
            shown,
            "Six is fine.\n\nOn 29 December 2026 at 14:00, Mia <mia@example.org> wrote:\n\
             > Shall we say six?\n>\n>> Saturday?\n> <script>x</script>"
        );
        let (back, html) = read(&l);
        assert_eq!(back.text, shown);
        assert!(html.contains("<blockquote") && !html.contains("<script"));
        l.quote.as_mut().unwrap().forwarded = true;
        l.text.clear();
        let shown = words(&l.text, l.quote.as_ref());
        assert!(shown.starts_with("On 29") && shown.contains("wrote:\n\nShall we say six?\n"));
        assert_eq!(read(&l).0.text, shown);
    }

    #[test]
    fn an_address_is_one_name_and_one_host() {
        for good in [
            "mia@example.org",
            "m.i-a+x@mail.example.co.uk",
            "o'hara@example.org",
        ] {
            assert!(is_address(good), "{good}");
        }
        for bad in [
            "",
            "mia",
            "mia@example",
            "@example.org",
            "mia@",
            "a b@example.org",
            "a@b@example.org",
            "mia@exa_mple.org",
            "mia@-example.org",
            ".mia@example.org",
            "mia@example..org",
            "m\u{ed}a@example.org",
            "mia@example.org\r\nRCPT TO:<x@example.org>",
            "<mia@example.org>",
            "a,b@example.org",
        ] {
            assert!(!is_address(bad), "{bad}");
        }
    }
}
