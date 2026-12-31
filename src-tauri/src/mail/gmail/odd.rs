// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An answer from Gmail that PM can't use, and what may be said of it: which question it was and what
//! was wrong, as a short code out of the words below. It is shown to the person, who can pass it on, so
//! nothing Gmail wrote is ever in it: no address, subject, id or piece of a mail.

use std::borrow::Cow;

/// Which question it was the answer to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked {
    Labels,
    List,
    Newest,
    History,
    Mail,
    Headers,
    /// Who, what and when of a whole conversation.
    Talk,
    /// Where answers to a mail go, and which conversation it is in.
    Answering,
    LongText,
    Picture,
    File,
    /// Changing the labels of one mail or several, and making a label.
    Change,
    NewLabel,
    /// Sending a mail of the person's.
    Send,
    /// Gmail's own filters.
    Filters,
}

/// What was wrong with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum How {
    /// Refused, with a status PM has no meaning for, and the reason if it is one of [`REASONS`].
    Status(u16, Option<&'static str>),
    /// Not the JSON PM expects, and in which way.
    Json(&'static str),
    /// It lacked what was asked for.
    Missing,
    /// An id that isn't made like one.
    Id,
    /// A list that didn't end.
    Endless,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Odd {
    pub asked: Asked,
    pub how: How,
}

impl Asked {
    /// For the log: the question in words, with the label where it is one of Gmail's own. The names and
    /// ids of the person's labels stay out of it.
    pub fn in_words(self, query: &[(&str, &str)]) -> String {
        let words = match self {
            Asked::Labels => "the labels",
            Asked::List => "a list of mails",
            Asked::Newest => "the newest mail",
            Asked::History => "the history",
            Asked::Mail => "a mail",
            Asked::Headers => "a mail's headers",
            Asked::Talk => "a conversation",
            Asked::Answering => "where answers go",
            Asked::LongText => "a long text",
            Asked::Picture => "a picture of a mail",
            Asked::File => "a file of a mail",
            Asked::Change => "a change of labels",
            Asked::NewLabel => "a new label",
            Asked::Send => "a mail to send",
            Asked::Filters => "the filters",
        };
        match query.iter().find(|(name, _)| *name == "labelIds") {
            Some((_, label)) if OWN.contains(label) => format!("{words} (label {label})"),
            Some(_) => format!("{words} (label of the person's own)"),
            None => words.into(),
        }
    }
}

/// Gmail's own labels, as far as PM asks for them.
const OWN: [&str; 7] = [
    "INBOX", "SENT", "DRAFT", "UNREAD", "STARRED", "SPAM", "TRASH",
];

/// The line PM's log gets of an answer that is no answer: which question, the status, and Google's reason
/// codes. Nothing else of what Gmail said.
pub fn log_line(asked: Asked, query: &[(&str, &str)], status: u16, body: &str) -> String {
    let codes = crate::google_refusal::reason_codes(body);
    let codes = match codes.is_empty() {
        true => "no reason code".into(),
        false => codes.join(", "),
    };
    format!(
        "mail: Gmail refused {}: status {status}, {codes}",
        asked.in_words(query)
    )
}

/// The reasons Google gives that say something here. Any other is left out rather than repeated.
const REASONS: [&str; 7] = [
    "failedPrecondition",
    "invalidArgument",
    "badRequest",
    "invalid",
    "required",
    "conditionNotMet",
    "responseTooLarge",
];

impl How {
    pub fn status(status: u16, body: &str) -> How {
        let reason = REASONS
            .into_iter()
            .find(|r| body.contains(&format!("\"{r}\"")));
        How::Status(status, reason)
    }

    /// serde_json's own message can quote the answer, so only the kind of fault is taken from it.
    pub fn json(e: &serde_json::Error) -> How {
        use serde_json::error::Category;
        How::Json(match e.classify() {
            Category::Eof => "cut",
            Category::Data => "shape",
            Category::Io => "io",
            Category::Syntax => {
                let said = e.to_string();
                if said.starts_with("recursion limit") {
                    "deep"
                } else if said.contains("hex escape") || said.contains("code point") {
                    "letters"
                } else {
                    "syntax"
                }
            }
        })
    }
}

impl Odd {
    /// Such as `mail-400-failedPrecondition`.
    pub fn code(self) -> String {
        let asked = match self.asked {
            Asked::Labels => "labels",
            Asked::List => "list",
            Asked::Newest => "newest",
            Asked::History => "history",
            Asked::Mail => "mail",
            Asked::Headers => "headers",
            Asked::Talk => "talk",
            Asked::Answering => "answering",
            Asked::LongText => "longtext",
            Asked::Picture => "picture",
            Asked::File => "file",
            Asked::Change => "change",
            Asked::NewLabel => "newlabel",
            Asked::Send => "send",
            Asked::Filters => "filters",
        };
        match self.how {
            How::Status(status, None) => format!("{asked}-{status}"),
            How::Status(status, Some(reason)) => format!("{asked}-{status}-{reason}"),
            How::Json(kind) => format!("{asked}-json-{kind}"),
            How::Missing => format!("{asked}-missing"),
            How::Id => format!("{asked}-id"),
            How::Endless => format!("{asked}-endless"),
        }
    }

    pub fn words(self) -> Cow<'static, str> {
        format!(
            "Gmail answered in a way PM didn't understand (code {}).",
            self.code()
        )
        .into()
    }
}

/// `body` with each half of a letter that lacks its other half (`\ud83d` alone) replaced, or `None` when
/// it has none. A mail cut in the middle of an emoji can hold one, and serde_json refuses the whole mail
/// for it.
pub fn with_whole_letters(body: &str) -> Option<String> {
    let unit = |at: usize| {
        let hex = body.get(at..at + 6)?.strip_prefix("\\u")?;
        u16::from_str_radix(hex, 16).ok()
    };
    let (mut out, mut from, mut at) = (String::new(), 0, 0);
    while let Some(found) = body.get(at..).and_then(|rest| rest.find('\\')) {
        at += found;
        at += match unit(at) {
            Some(0xD800..=0xDBFF) if matches!(unit(at + 6), Some(0xDC00..=0xDFFF)) => 12,
            Some(0xD800..=0xDFFF) => {
                out.push_str(&body[from..at]);
                out.push('\u{FFFD}');
                from = at + 6;
                6
            }
            // Any other escape is two signs at least, and the second may be a backslash.
            _ => 1 + body[at + 1..].chars().next().map_or(0, char::len_utf8),
        };
    }
    (from > 0).then(|| out + &body[from..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_says_what_went_wrong_and_nothing_of_what_gmail_said() {
        let body = r#"{"error":{"message":"mia@example.org: Boat","errors":[{"reason":"failedPrecondition"}]}}"#;
        let odd = |asked, how| Odd { asked, how }.code();
        assert_eq!(
            odd(Asked::Mail, How::status(400, body)),
            "mail-400-failedPrecondition"
        );
        assert_eq!(
            odd(Asked::List, How::status(400, r#"{"reason":"mia"}"#)),
            "list-400"
        );
        let json = |s: &str| How::json(&serde_json::from_str::<Vec<u8>>(s).unwrap_err());
        // serde_json quotes this one in its message.
        assert_eq!(
            odd(Asked::History, json(r#"["mia@example.org"]"#)),
            "history-json-shape"
        );
        assert_eq!(odd(Asked::Labels, json("[1")), "labels-json-cut");
        let deep = "[".repeat(200);
        let e = serde_json::from_str::<serde_json::Value>(&deep).unwrap_err();
        assert_eq!(How::json(&e), How::Json("deep"));
        let e = serde_json::from_str::<String>(r#""\ud83d""#).unwrap_err();
        assert_eq!(How::json(&e), How::Json("letters"));
    }

    #[test]
    fn the_log_says_the_question_the_status_and_googles_codes() {
        let body = r#"{"error":{"message":"mia@example.org: Boat","errors":[{"reason":"backendError"},{"reason":"mia@example.org"}]}}"#;
        let line = |asked, query: &[(&str, &str)]| log_line(asked, query, 500, body);
        assert_eq!(
            line(Asked::List, &[("labelIds", "DRAFT")]),
            "mail: Gmail refused a list of mails (label DRAFT): status 500, backendError"
        );
        assert_eq!(
            line(Asked::List, &[("labelIds", "Label_7")]),
            "mail: Gmail refused a list of mails (label of the person's own): status 500, backendError"
        );
        assert_eq!(
            log_line(Asked::Labels, &[], 402, "Boat"),
            "mail: Gmail refused the labels: status 402, no reason code"
        );
    }

    #[test]
    fn half_a_letter_doesnt_cost_the_mail() {
        let read = |s: &str| serde_json::from_str::<String>(s).unwrap();
        for (body, words) in [
            (r#""a\ud83d b""#, "a\u{FFFD} b"),
            (r#""\ude00\ud83d\ude00\ud83d""#, "\u{FFFD}😀\u{FFFD}"),
            (r#""\ud83d\n""#, "\u{FFFD}\n"),
            (r#""\ud83d\ud83d\ude00é""#, "\u{FFFD}😀é"),
        ] {
            assert_eq!(read(&with_whole_letters(body).unwrap()), words);
        }
        // A backslash that is written out isn't the beginning of a letter.
        for whole in [
            r#""\\ud83d""#,
            r#""\ud83d\ude00 é\\""#,
            "",
            "\\",
            "\\u",
            "\\é",
        ] {
            assert_eq!(with_whole_letters(whole), None, "{whole}");
        }
    }
}
