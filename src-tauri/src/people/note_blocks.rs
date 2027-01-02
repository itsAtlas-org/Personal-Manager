// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The formatting of a person's notes (#1725). `people.notes` is the plain words and stays what everything
//! reads: the search, the assistant, and every account, which hold plain notes only. Beside it
//! `people.note_blocks` holds the same note in its blocks, as the page's editor left them: each one's
//! plain words, and its Markdown where it has any formatting. NULL is a note without any.
//!
//! An account, a file or a merge changes the words alone. [`fit`] then keeps the formatting of every block
//! whose words are still there, and what came new is plain. So the blocks never say anything the notes
//! don't, and words taken out of a note leave nothing of themselves behind. The Markdown comes from the
//! page, or from a file: the page shows it only where it reads as the words beside it
//! (`src/lib/personNotes.ts`).

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::fold::multiline_char;
use super::NOTES_MAX;
use crate::error::Result;

/// What is between two blocks of a note. A blank line is an empty one.
const GAP: &str = "\n";

/// The most the Markdown of one note may be, in bytes: links and tables are longer than their words.
const MARKS_MAX: usize = 4 * NOTES_MAX;

/// A part of a note. Holds the user's words, so no `Debug`.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteBlock {
    pub text: String,
    /// The same words as Markdown; none where they have no formatting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub md: Option<String>,
}

/// As a note is cleaned, with the spaces at its ends: in front of code they say that it is.
fn clean(text: &str) -> String {
    let unified = text.replace("\r\n", "\n").replace('\r', "\n");
    unified.chars().filter_map(multiline_char).collect()
}

/// Where `text` stands in `notes` from `from` on, as whole lines.
fn find(notes: &str, from: usize, text: &str) -> Option<usize> {
    let rest = &notes[from..];
    rest.match_indices(text)
        .map(|(at, _)| from + at)
        .find(|&at| {
            let after = at + text.len();
            (at == 0 || notes[..at].ends_with(GAP))
                && (after == notes.len() || notes[after..].starts_with(GAP))
        })
}

/// The blocks of `notes`: those of `blocks` whose words are still in it, in their order, and plain ones
/// for the rest. Empty when nothing of it has formatting.
pub(crate) fn fit(blocks: &[NoteBlock], notes: &str) -> Vec<NoteBlock> {
    let marks: usize = blocks
        .iter()
        .filter_map(|b| b.md.as_ref())
        .map(String::len)
        .sum();
    if marks > MARKS_MAX {
        return Vec::new();
    }
    let mut out: Vec<NoteBlock> = Vec::new();
    let mut done = 0;
    let plain = |out: &mut Vec<NoteBlock>, text: &str| {
        out.push(NoteBlock {
            text: text.to_string(),
            md: None,
        })
    };
    for block in blocks {
        let Some(md) = block.md.as_deref().map(clean) else {
            continue;
        };
        let text = clean(&block.text);
        if text.trim().is_empty() || md.trim().is_empty() || done > notes.len() {
            continue;
        }
        // Without the spaces round it where it is the first or the last: a stored note has none there.
        let found = [text.as_str(), text.trim()]
            .into_iter()
            .find_map(|text| Some((find(notes, done, text)?, text.to_string())));
        let Some((at, text)) = found else {
            continue;
        };
        if at > done {
            plain(&mut out, &notes[done..at - GAP.len()]);
        }
        done = at + text.len() + GAP.len();
        out.push(NoteBlock { text, md: Some(md) });
    }
    if !out.is_empty() && done < notes.len() {
        plain(&mut out, &notes[done..]);
    }
    out
}

/// As the column holds them.
pub(super) fn stored(blocks: &[NoteBlock], notes: &str) -> Option<String> {
    let fitted = fit(blocks, notes);
    (!fitted.is_empty())
        .then(|| serde_json::to_string(&fitted).ok())
        .flatten()
}

/// The blocks a column holds, for these notes.
pub(super) fn read(column: Option<&str>, notes: &str) -> Vec<NoteBlock> {
    let blocks: Vec<NoteBlock> = column
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_default();
    fit(&blocks, notes)
}

pub(super) fn of(conn: &Connection, person: i64) -> Result<Vec<NoteBlock>> {
    let (notes, column): (String, Option<String>) = conn.query_row(
        "SELECT notes, note_blocks FROM people WHERE id = ?1",
        params![person],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(read(column.as_deref(), &notes))
}

/// Give a person other words in their notes, which came from somewhere without formatting.
pub(crate) fn set_words(tx: &Connection, person: i64, notes: &str) -> Result<()> {
    let blocks = of(tx, person)?;
    tx.execute(
        "UPDATE people SET notes = ?2, note_blocks = ?3 WHERE id = ?1",
        params![person, notes, stored(&blocks, notes)],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "note_blocks_tests.rs"]
mod tests;
