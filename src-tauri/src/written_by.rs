// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who wrote a document (#1712): the person, an AI, somebody else, or nobody can say. An answer that was saved
//! from a chat is a document like any other and is found like any other, so without this mark PM's own AI text
//! comes back to a model as something the person wrote.
//!
//! **PM's code sets it, never a model and never the text itself.** It is a column of `documents` and, for a
//! vault file, a `written_by:` line of its header.
//!
//! **Not known is the answer to every doubt.** A missing, misspelt or unreadable mark is never read as the
//! person's own words. A vault file can be changed by any program, so its header can say that a document is
//! not the person's, and never that it is. Nothing sets [`WrittenBy::User`] yet: a note can be pasted, and a
//! document edited by many. Whoever sets it has to know that the person typed or spoke the words themselves.
//!
//! A mark stays when the text is edited, and a copy takes it along: what an AI began doesn't become the
//! person's own by a change of a few words.

use std::collections::HashMap;

use rusqlite::types::{FromSql, FromSqlResult, ValueRef};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::error::Result;

/// The header line of a vault file.
const FIELD: &str = "written_by";
/// What the note of a saved chat answer is filed under, before the answer's number (`chatNote.ts`).
const SAVED_ANSWER: &str = "note:chat-";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum WrittenBy {
    User,
    Ai,
    SomebodyElse,
    #[default]
    NotKnown,
}

impl WrittenBy {
    /// As the database has it, and everybody outside. Not known is no word at all.
    pub(crate) fn word(self) -> Option<&'static str> {
        match self {
            Self::User => Some("user"),
            Self::Ai => Some("ai"),
            Self::SomebodyElse => Some("other"),
            Self::NotKnown => None,
        }
    }

    pub(crate) fn read(word: Option<&str>) -> Self {
        match word {
            Some("user") => Self::User,
            Some("ai") => Self::Ai,
            Some("other") => Self::SomebodyElse,
            _ => Self::NotKnown,
        }
    }

    /// What the id of a note tells by itself: the notes of saved chat answers, those from before the mark too.
    pub fn of_source(source_id: &str) -> Self {
        let number = source_id.strip_prefix(SAVED_ANSWER).unwrap_or_default();
        if !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()) {
            Self::Ai
        } else {
            Self::NotKnown
        }
    }

    /// From a vault file's header.
    pub(crate) fn from_fields(fields: &HashMap<String, String>) -> Self {
        let id = fields.get("source_id").map(String::as_str);
        Self::read(fields.get(FIELD).map(String::as_str))
            .that_a_copy_keeps()
            .or(Self::of_source(id.unwrap_or_default()))
    }

    /// The header line, or nothing where there is nothing to say: most files never grow one.
    pub(crate) fn header_line(self) -> String {
        let word = self.that_a_copy_keeps().word();
        word.map(|w| format!("{FIELD}: {w}\n")).unwrap_or_default()
    }

    /// What holds for a text that was made from this one. That the person wrote the first doesn't say who
    /// wrote the rest.
    pub(crate) fn that_a_copy_keeps(self) -> Self {
        match self {
            Self::User => Self::NotKnown,
            other => other,
        }
    }

    pub(crate) fn or(self, other: Self) -> Self {
        match self {
            Self::NotKnown => other,
            known => known,
        }
    }

    pub(crate) fn of(conn: &Connection, doc_id: i64) -> Result<Self> {
        let sql = "SELECT written_by FROM documents WHERE id = ?1";
        let found = conn.query_row(sql, [doc_id], |r| r.get(0)).optional()?;
        Ok(found.unwrap_or_default())
    }

    pub(crate) fn write(self, conn: &Connection, doc_id: i64) -> Result<()> {
        conn.execute(
            "UPDATE documents SET written_by = ?2 WHERE id = ?1",
            params![doc_id, self.word()],
        )?;
        Ok(())
    }

    /// What a model is told beside the title, in PM's words. Nothing where PM doesn't know.
    pub fn says(self) -> Option<&'static str> {
        match self {
            Self::Ai => Some("written by an AI, not by the user"),
            Self::SomebodyElse => Some("written by somebody else, not by the user"),
            Self::User | Self::NotKnown => None,
        }
    }
}

impl Serialize for WrittenBy {
    /// Its word, or null: for the screen, for a mod and for another app.
    fn serialize<S: serde::Serializer>(&self, to: S) -> std::result::Result<S::Ok, S::Error> {
        self.word().serialize(to)
    }
}

impl FromSql for WrittenBy {
    /// Whatever stands there: what isn't one of PM's words is not known, and no error.
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(Self::read(value.as_str().ok()))
    }
}

/// Two rows are one text, and `doomed` is about to go: what is known of it holds for `kept`. Says whether that
/// changed `kept`, whose file then has to say so as well.
pub(crate) fn absorb(tx: &Connection, kept: i64, doomed: i64) -> Result<bool> {
    let gone = WrittenBy::of(tx, doomed)?.that_a_copy_keeps();
    let before = WrittenBy::of(tx, kept)?;
    // The same text can't be the person's own in one place and an AI's in the other.
    let after = before.that_a_copy_keeps().or(gone).or(before);
    if after != before {
        after.write(tx, kept)?;
    }
    Ok(after != before)
}

#[cfg(test)]
#[path = "written_by_tests.rs"]
mod tests;
