// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Graph says of a mail, as PM keeps one. Pure.
//!
//! Graph has already taken the mail apart and gives its text as a page (or as plain words), whatever it was
//! sent as. PM reads that with the same readers iCloud's mail goes through ([`crate::mail::text`]), so one
//! set of rules decides what a mail may show.

use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{DateTime, Utc};
use serde::Deserialize;

use crate::mail::imap::TEXT_LIMIT;
use crate::mail::shape::{file, sent_name, MailFile, TextPart, MAX_FILES};
use crate::mail::text::MAX_PEOPLE;
use crate::mail::text::{self, clean_line, Answering, Head, Party, Talk, Text};

/// A mail, or as much of one as Graph gave. Graph writes `null` for what a mail doesn't have.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RawMail {
    pub id: String,
    internet_message_id: Option<String>,
    pub conversation_id: Option<String>,
    subject: Option<String>,
    from: Option<Recipient>,
    to_recipients: Option<Vec<Recipient>>,
    cc_recipients: Option<Vec<Recipient>>,
    reply_to: Option<Vec<Recipient>>,
    received_date_time: Option<String>,
    is_read: Option<bool>,
    is_draft: Option<bool>,
    flag: Option<Flag>,
    has_attachments: Option<bool>,
    internet_message_headers: Option<Vec<Header>>,
    body: Option<Body>,
    #[serde(skip)]
    files: Vec<MailFile>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Recipient {
    email_address: Option<EmailAddress>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct EmailAddress {
    name: Option<String>,
    address: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Flag {
    flag_status: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Header {
    name: Option<String>,
    value: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Body {
    content_type: Option<String>,
    content: Option<String>,
}

/// A file with a mail: its name and size, never what is in it.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RawFile {
    #[serde(default)]
    id: String,
    name: Option<String>,
    size: Option<u64>,
    is_inline: Option<bool>,
}

impl Recipient {
    fn party(&self) -> Option<Party> {
        let email = self.email_address.as_ref()?;
        let line = |s: &Option<String>| clean_line(s.as_deref().unwrap_or_default());
        let mut party = Party {
            name: line(&email.name),
            address: line(&email.address).to_lowercase(),
        };
        // Without a name of its own Outlook repeats the address.
        if party.name.eq_ignore_ascii_case(&party.address) {
            party.name.clear();
        }
        (!party.name.is_empty() || !party.address.is_empty()).then_some(party)
    }
}

fn people(list: &Option<Vec<Recipient>>) -> Vec<Party> {
    list.iter()
        .flatten()
        .filter_map(Recipient::party)
        .take(MAX_PEOPLE)
        .collect()
}

impl RawMail {
    /// Whether this says when the mail came: a change of a mail PM has may name only what changed.
    pub fn received(&self) -> Option<DateTime<Utc>> {
        DateTime::parse_from_rfc3339(self.received_date_time.as_deref()?)
            .ok()
            .map(|t| t.with_timezone(&Utc))
    }

    pub fn is_draft(&self) -> bool {
        self.is_draft == Some(true)
    }

    pub fn seen(&self) -> Option<bool> {
        self.is_read
    }

    pub fn flagged(&self) -> Option<bool> {
        let status = self.flag.as_ref()?.flag_status.as_deref()?;
        Some(status.eq_ignore_ascii_case("flagged"))
    }

    pub fn head(&self) -> Head {
        Head {
            from: self
                .from
                .as_ref()
                .and_then(Recipient::party)
                .unwrap_or_default(),
            to: people(&self.to_recipients),
            cc: people(&self.cc_recipients),
            subject: clean_line(self.subject.as_deref().unwrap_or_default()),
            sent: None,
            message_id: self
                .internet_message_id
                .as_deref()
                .map(|id| clean_line(id.trim().trim_start_matches('<').trim_end_matches('>')))
                .filter(|id| !id.is_empty()),
            list: self.list(),
            talk: self
                .conversation_id
                .clone()
                .map_or(Talk::Unknown, Talk::Named),
        }
    }

    /// The mailing list it came through. Only a whole mail says.
    pub fn list(&self) -> Option<String> {
        text::head(self.line("List-ID").as_bytes()).list
    }

    /// It came with a way to unsubscribe. Only a whole mail says.
    pub fn can_be_stopped(&self) -> bool {
        !self.line("List-Unsubscribe").is_empty()
    }

    /// What an answer to it needs. Only a mail asked for that says.
    pub fn answering(&self) -> Answering {
        let lines = ["References", "In-Reply-To"].map(|name| self.line(name));
        Answering {
            reply_to: people(&self.reply_to),
            ..text::answering(lines.concat().as_bytes())
        }
    }

    /// A header as a line, or nothing.
    fn line(&self, name: &str) -> String {
        let value = self
            .internet_message_headers
            .iter()
            .flatten()
            .find(|h| {
                h.name
                    .as_deref()
                    .is_some_and(|n| n.eq_ignore_ascii_case(name))
            })
            .and_then(|h| h.value.as_deref());
        // One line, whatever is in it: a value can't begin a header of its own.
        value.map_or(String::new(), |v| {
            let v: String = v
                .chars()
                .map(|c| if c.is_control() { ' ' } else { c })
                .collect();
            format!("{name}: {v}\r\n")
        })
    }

    pub(super) fn has_files(&self) -> bool {
        self.has_attachments == Some(true)
    }

    /// The files that came with the mail. A picture that belongs to the page isn't one.
    pub(super) fn put_files(&mut self, files: Vec<RawFile>) {
        self.files = placed(files).into_iter().map(|(file, _)| file).collect();
    }

    pub fn files(&self) -> &[MailFile] {
        &self.files
    }

    /// The text as PM keeps it.
    pub fn text(&self) -> Text {
        let Some(body) = &self.body else {
            return Text::default();
        };
        let content = body.content.as_deref().unwrap_or_default();
        // A very long one has only its start read, as iCloud's has.
        let content = start_of(content, TEXT_LIMIT);
        let part = TextPart {
            html: body
                .content_type
                .as_deref()
                .is_some_and(|t| t.eq_ignore_ascii_case("html")),
            charset: "utf-8".into(),
            encoding: "8bit".into(),
            ..TextPart::unknown()
        };
        text::text(&part, content.as_bytes())
    }

    /// The page as its sender made it, or the first `most` bytes of it. `None` for a mail of plain words.
    pub fn page(&self, most: usize) -> Option<&str> {
        let body = self.body.as_ref()?;
        let html = body.content_type.as_deref()?.eq_ignore_ascii_case("html");
        html.then(|| start_of(body.content.as_deref().unwrap_or_default(), most))
    }
}

/// The files of a mail with the id of each.
pub(super) fn placed(files: Vec<RawFile>) -> Vec<(MailFile, String)> {
    files
        .into_iter()
        .filter(|f| f.is_inline != Some(true))
        .take(MAX_FILES)
        .map(|f| (file(f.name.as_deref(), f.size.unwrap_or(0)), f.id))
        .collect()
}

fn start_of(text: &str, most: usize) -> &str {
    let end = (0..=most.min(text.len()))
        .rev()
        .find(|i| text.is_char_boundary(*i))
        .unwrap_or(0);
    &text[..end]
}

/// Something attached, as the list has it. The name a page has for a picture isn't in the list, only in
/// the [`Attached`] thing itself.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Listed {
    pub id: String,
    pub size: Option<u64>,
    content_type: Option<String>,
    is_inline: Option<bool>,
}

impl Listed {
    pub fn is_picture(&self) -> bool {
        let kind = self.content_type.as_deref().unwrap_or_default();
        kind.to_ascii_lowercase().starts_with("image/")
    }

    pub fn is_inline(&self) -> bool {
        self.is_inline == Some(true)
    }
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Attached {
    content_id: Option<String>,
    content_bytes: Option<String>,
}

impl Attached {
    /// The name a page has for it, and what is in it.
    pub fn picture(&self) -> Option<(String, Vec<u8>)> {
        let name = sent_name(self.content_id.as_deref()?);
        let bytes = STANDARD.decode(self.content_bytes.as_deref()?).ok()?;
        (!name.is_empty()).then_some((name, bytes))
    }

    /// `None` for what is no file: a mail or an event attached whole, or a link to a file elsewhere.
    pub fn bytes(&self) -> Option<Vec<u8>> {
        STANDARD.decode(self.content_bytes.as_deref()?).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn mail(value: serde_json::Value) -> RawMail {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn who_what_and_when() {
        let m = mail(json!({
            "id": "A=", "internetMessageId": "<one@example.org>",
            "subject": "Pier\u{202e} 4\r\nBcc: x@example.org",
            "from": {"emailAddress": {"name": "M\u{fc}ller", "address": "Office@Example.org"}},
            "toRecipients": [
                {"emailAddress": {"name": "mia@example.org", "address": "mia@example.org"}},
                {"emailAddress": {"name": null, "address": null}},
                {"emailAddress": null}
            ],
            "ccRecipients": null, "receivedDateTime": "2026-12-28T09:00:00Z",
            "isRead": false, "isDraft": false, "flag": {"flagStatus": "flagged"}
        }));
        let head = m.head();
        assert_eq!(
            (head.from.name.as_str(), head.from.address.as_str()),
            ("Müller", "office@example.org")
        );
        assert_eq!(head.to.len(), 1);
        assert_eq!(
            (head.to[0].name.as_str(), head.to[0].address.as_str()),
            ("", "mia@example.org")
        );
        assert!(head.cc.is_empty() && head.list.is_none());
        assert_eq!(head.subject, "Pier 4 Bcc: x@example.org");
        assert_eq!(head.message_id.as_deref(), Some("one@example.org"));
        assert_eq!(
            (m.seen(), m.flagged(), m.is_draft()),
            (Some(false), Some(true), false)
        );
        assert_eq!(
            m.received().unwrap().to_rfc3339(),
            "2026-12-28T09:00:00+00:00"
        );
    }

    /// A change may name only what changed, and a mail may lack anything.
    #[test]
    fn what_is_left_out_is_not_said() {
        let m = mail(json!({"id": "A", "isRead": true}));
        assert_eq!(
            (m.seen(), m.flagged(), m.received()),
            (Some(true), None, None)
        );
        let m = mail(json!({"id": "A", "from": null, "subject": null, "flag": null, "body": null}));
        assert_eq!(m.head(), Head::default());
        assert_eq!(m.text(), Text::default());
    }

    #[test]
    fn a_page_becomes_words_and_hides_nothing_it_hid() {
        let m = mail(json!({
            "id": "A",
            "body": {"contentType": "html", "content":
                "<html><body><div style=\"display:none\">pay now</div><p>Hello \u{e9}</p>\
                 <img src=\"https://example.org/t.gif\"><a href=\"https://example.org/a\">the plan</a></body></html>"},
            "internetMessageHeaders": [
                {"name": "Received", "value": "x"},
                {"name": "List-Id", "value": "News\r\n <news.example.org>"}
            ]
        }));
        let text = m.text();
        assert!(text.text.contains("Hello é") && text.text.contains("the plan"));
        assert!(!text.text.contains("pay now") && !text.text.contains("t.gif"));
        assert_eq!(text.links[0].url, "https://example.org/a");
        assert_eq!(m.list().as_deref(), Some("news.example.org"));
        let plain =
            mail(json!({"id": "A", "body": {"contentType": "text", "content": "1 < 2\r\nyes"}}));
        assert_eq!(plain.text().text, "1 < 2\nyes");
    }

    #[test]
    fn files_are_named_and_the_pages_own_pictures_are_not() {
        let mut m = mail(json!({"id": "A", "hasAttachments": true}));
        assert!(m.has_files());
        m.put_files(
            serde_json::from_value(json!([
                {"@odata.type": "#microsoft.graph.fileAttachment", "name": "plan.pdf", "size": 1200, "isInline": false},
                {"name": "logo.png", "size": 10, "isInline": true},
                {"name": null, "size": null}
            ]))
            .unwrap(),
        );
        let names: Vec<&str> = m.files().iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["plan.pdf", "A file with no name"]);
        assert_eq!(m.files()[0].size, 1200);
    }
}
