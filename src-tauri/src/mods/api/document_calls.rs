// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's own pick of documents (API 1.13): `ui.pickDocuments`, the event `documents.picked`, and
//! `ui.openPickedDocument` for one that was picked.
//!
//! **A mod reads no list of documents for this**, by the same rule as `ui.pickBookings` ([`super::booking_calls`]):
//! it asks PM for the list and learns only that the list opened. It may say what they are wanted for, a trip's
//! booking references and towns, and PM puts the documents that have those first
//! ([`crate::document_picks`]). Which had them, and whether any did, the person sees and the mod isn't told.
//!
//! **What a document tells**: `{key, title}`, and only once it is ticked. The key names it in PM and says nothing by
//! itself. No text, place, account, project or date.
//!
//! **Opening one** is PM's own reader, on the person's screen. A mod gets nothing of what is in it. A key that finds
//! nothing is `not found`, which is how a mod learns that a document it was given has gone.
//!
//! **The text of one document** is a pick and a permission of its own (`ui.pickDocumentText`, `document.text` and
//! `documents.words`, API 1.20): PM's list says that the mod gets to read what is in it, one document is chosen, and its
//! text goes to the one frame that asked. Nothing stays open: for the same document again the person is asked again.

use std::collections::HashSet;

use serde::Deserialize;
use serde_json::{json, Value};

use super::calendar_calls::TEXT_MAX_CHARS;
use super::events::{emit_with, Emitted, DOCUMENTS_PICKED, DOCUMENT_TEXT};
use super::handlers::parse_object;
use super::limits::MAX_EVENT_BYTES;
use super::{blocking, recheck, still_current, Authorised, Host, ModError, PageAction, Reply};
use crate::document_picks::{find, to_pick, Wanted};
use crate::mods::runtime::Audience;

/// The most one press hands over. PM's list holds to it too (`DOCUMENTS_MAX` in `modPageHooks.ts`; a test holds
/// them equal).
pub const DOCUMENTS_MAX: usize = 50;
/// The most words of each kind a mod may say, and how long one may be.
const WORDS_MAX: usize = 60;
const WORD_MAX_CHARS: usize = 100;
/// How much of a document's text one message carries, as it is written in JSON. The rest of a longer one is cut off,
/// and the mod is told so.
const TEXT_MAX_BYTES: usize = MAX_EVENT_BYTES - (8 << 10);

/// `ui.pickDocuments({sure?, words?})`: PM's own list of the person's documents.
pub(super) fn pick(args: &Value) -> Result<Reply, ModError> {
    Ok(Reply::Page {
        action: PageAction::UiPickDocuments,
        args: json!(wanted(args)?),
    })
}

/// `ui.pickDocumentText({sure?, words?})`: the same list, for one document whose text the mod gets.
pub(super) fn pick_text(args: &Value) -> Result<Reply, ModError> {
    Ok(Reply::Page {
        action: PageAction::UiPickDocumentText,
        args: json!(wanted(args)?),
    })
}

fn wanted(args: &Value) -> Result<Wanted, ModError> {
    let wanted: Wanted = parse_object(args)?;
    for words in [&wanted.sure, &wanted.words] {
        if words.len() > WORDS_MAX {
            return Err(ModError::bad_args(format!(
                "At most {WORDS_MAX} words of each kind."
            )));
        }
        if words
            .iter()
            .any(|w| w.chars().nth(WORD_MAX_CHARS).is_some())
        {
            return Err(ModError::bad_args(format!(
                "A word is at most {WORD_MAX_CHARS} characters."
            )));
        }
    }
    Ok(wanted)
}

/// The person pressed the button in PM's list: tell the frame of `session` the documents of these keys, if its mod
/// may still hear it. One that is gone since is left out.
pub fn hand_documents<H: Host>(host: &H, session: &str, keys: &[String]) -> Emitted {
    if !(1..=DOCUMENTS_MAX).contains(&keys.len()) {
        return Emitted::default();
    }
    let ticked: HashSet<&str> = keys.iter().map(String::as_str).collect();
    emit_with(
        host,
        DOCUMENTS_PICKED,
        &Audience::Session(session.to_owned()),
        |conn| {
            let found: Vec<Value> = to_pick(conn, &Wanted::default())
                .map_err(ModError::internal)?
                .into_iter()
                .filter(|d| ticked.contains(d.key.as_str()))
                .map(|d| json!({ "key": d.key, "title": title_line(&d.title) }))
                .collect();
            Ok(vec![json!({ "documents": found })])
        },
    )
}

/// One line: a title is a file's own name.
fn title_line(title: &str) -> String {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    title
        .chars()
        .filter(|c| !c.is_control())
        .take(TEXT_MAX_CHARS)
        .collect()
}

/// As much of `text` from its start as one message takes, and whether that is less than all of it.
fn fitting(text: &str) -> (&str, bool) {
    let mut bytes = 0;
    for (at, c) in text.char_indices() {
        bytes += match c {
            '"' | '\\' | '\n' | '\r' | '\t' => 2,
            c if c.is_control() => 6,
            c => c.len_utf8(),
        };
        if bytes > TEXT_MAX_BYTES {
            return (&text[..at], true);
        }
    }
    (text, false)
}

/// The person chose the document of `key` in PM's list and pressed the button: tell the frame of `session` its `text`,
/// if its mod may still hear it. The text comes from PM's reader (`commands/reader.rs`), which is off limits here.
pub fn hand_document_text<H: Host>(host: &H, session: &str, key: &str, text: &str) -> Emitted {
    emit_with(
        host,
        DOCUMENT_TEXT,
        &Audience::Session(session.to_owned()),
        |conn| {
            let found = to_pick(conn, &Wanted::default()).map_err(ModError::internal)?;
            let (text, cut) = fitting(text);
            Ok(found
                .into_iter()
                .filter(|d| d.key == key)
                .map(|d| {
                    json!({ "key": d.key, "title": title_line(&d.title), "text": text, "cut": cut })
                })
                .take(1)
                .collect())
        },
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenArgs {
    key: String,
}

/// `ui.openPickedDocument({key})`: PM's own reader on the document of that key.
pub(super) async fn open<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let OpenArgs { key } = parse_object(args)?;
    let found = {
        let host = host.clone();
        let auth = auth.clone();
        blocking(move || {
            #[cfg(test)]
            host.at(super::Point::BeforeData);
            let conn = host.store().conn().map_err(|_| ModError::locked())?;
            recheck(&host, &conn, &auth)?;
            find(&conn, &key).map_err(ModError::internal)
        })
        .await?
    };
    still_current(host, auth)?;
    let id = found.ok_or_else(super::documents::not_found)?;
    // The page opens it as it does for `ui.openDocument`. The row's id goes to PM's page and not to the frame.
    Ok(Reply::Page {
        action: PageAction::UiOpenDocument,
        args: json!({ "id": id }),
    })
}
