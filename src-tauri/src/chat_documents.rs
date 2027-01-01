// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A chat from another app's export as a document: a heading for each day, and a paragraph for each message.
//! Snapchat's (`crate::snapchat`) and WhatsApp's (`crate::whatsapp`) are written by this one code, and kept by
//! `commands/chat_documents.rs`.
//!
//! The words are other people's: they are written so that they show as they were typed and never become
//! formatting, a link's text or a picture.

use chrono::{NaiveDate, NaiveDateTime};

/// One message, as the document shows it.
pub struct Said {
    /// In the person's own time.
    pub at: NaiveDateTime,
    pub who: String,
    pub words: String,
}

/// A name on one line.
pub fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Somebody's words as Markdown that shows them as they were typed. A new line stays one.
pub fn as_typed(text: &str) -> String {
    let mut lines = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let mut out = String::with_capacity(line.len());
        for c in line.chars() {
            if matches!(c, '\\' | '*' | '`' | '<' | '[' | '~') {
                out.push('\\');
            }
            out.push(c);
        }
        // What only means something at the start of a line. The first line stands behind a name.
        if !lines.is_empty() && out.starts_with(['#', '>', '-', '+', '=', '|', '_']) {
            out.insert(0, '\\');
        }
        lines.push(out);
    }
    lines.join("\\\n")
}

/// The messages in Markdown. `day` is the last one the document already has, whose heading isn't written again.
pub fn markdown(messages: impl IntoIterator<Item = Said>, mut day: Option<NaiveDate>) -> String {
    let mut out = String::new();
    for Said { at, who, words } in messages {
        if day != Some(at.date()) {
            day = Some(at.date());
            out.push_str(&format!("\n## {}\n", at.format("%d-%m-%Y")));
        }
        let (who, words) = (as_typed(&one_line(&who)), as_typed(&words));
        out.push_str(&format!("\n**{who}** ({}) {words}\n", at.format("%H:%M")));
    }
    out
}

/// The pieces a conversation is kept in when it is too long for one document: `most` bytes each, cut between
/// two messages.
pub fn pieces<M>(messages: &[M], size: impl Fn(&[M]) -> usize, most: usize) -> Vec<&[M]> {
    let mut all = Vec::new();
    let mut from = 0;
    let mut bytes = 0;
    for n in 0..messages.len() {
        let one = size(&messages[n..=n]);
        if n > from && bytes + one > most {
            all.push(&messages[from..n]);
            (from, bytes) = (n, 0);
        }
        bytes += one;
    }
    if from < messages.len() {
        all.push(&messages[from..]);
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_somebody_typed_never_becomes_formatting() {
        assert_eq!(
            as_typed("*a* `b` ![x](http://example.com/p.png)\n\n# not a heading\n- nor a list"),
            "\\*a\\* \\`b\\` !\\[x](http://example.com/p.png)\\\n\\# not a heading\\\n\\- nor a list"
        );
    }

    #[test]
    fn a_long_chat_is_cut_between_messages() {
        let sizes = |most| {
            pieces(&[(); 5], |part| part.len() * 10, most)
                .iter()
                .map(|p| p.len())
                .collect::<Vec<_>>()
        };
        assert_eq!(sizes(20), [2, 2, 1]);
        assert_eq!(sizes(1), [1; 5]);
        assert_eq!(sizes(500), [5]);
        assert!(pieces(&[(); 0], |_| 1, 10).is_empty());
    }
}
