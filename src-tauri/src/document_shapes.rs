// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a document looked like before (#1441), so that the assistant can say how far it has moved on: a
//! list of bare headings last week and a written report today are different news.
//!
//! A shape is the headings and how much stands under each, never the text. It is kept at the moment new
//! text takes the old one's place ([`keep`]), with the instant it stopped being true. So a document that
//! never changes costs nothing, and any earlier moment can be asked about ([`at`]), whoever looks and
//! however often.
//!
//! It works for a connected file too: PM keeps none of its text, but it does keep where each passage
//! began and ended.
//!
//! The rows are derived and nothing else depends on them. They go with their document, and nothing can
//! make them again: the older text is gone.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::index_only::pointer_content_hash;
use crate::ingest::SOURCE_TYPE_INDEX_ONLY;

/// How long an older shape is kept, in days. The longest a look goes back to is the last one, and after
/// two months away "it grew" is no longer news.
const KEPT_DAYS: i64 = 60;
/// Within this many minutes of the last one kept, a change is the same sitting and adds none.
const SITTING_MINUTES: i64 = 60;
/// A document with more headings than this is no draft (an export, a log), and its shape isn't kept.
const HEADINGS_MOST: usize = 500;

/// How much a document holds, and where.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Shape {
    /// All of its text.
    pub chars: i64,
    /// Each heading, in the document's order, and the length of what is written under it.
    pub under: Vec<(String, i64)>,
}

/// The document's shape now. `None` when PM has none of its text to go by.
pub(crate) fn now(conn: &Connection, document: i64) -> Result<Option<Shape>> {
    if only_its_beginning(conn, document)? {
        return Ok(None);
    }
    // A connected file's chunks hold a placeholder in place of the text, so its lengths are the passages'.
    let mut stmt = conn.prepare_cached(
        "SELECT c.heading, SUM(CASE WHEN d.source_type = ?2 THEN c.end_offset - c.start_offset \
                                    ELSE c.char_count END) \
           FROM chunks c JOIN documents d ON d.id = c.document_id \
          WHERE c.document_id = ?1 AND c.kind = 'leaf' \
          GROUP BY c.heading ORDER BY MIN(c.ordinal)",
    )?;
    let rows: Vec<(Option<String>, Option<i64>)> = stmt
        .query_map(params![document, SOURCE_TYPE_INDEX_ONLY], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    let mut shape = Shape::default();
    for (heading, chars) in rows {
        // No passage lengths: indexed by a PM that didn't keep them.
        let Some(chars) = chars else {
            return Ok(None);
        };
        shape.chars += chars;
        if let Some(heading) = heading {
            // The heading's own words are in the length.
            let own = i64::try_from(heading.chars().count()).unwrap_or(0);
            shape.under.push((heading, (chars - own).max(0)));
        }
    }
    Ok((shape.chars > 0).then_some(shape))
}

/// Whether what PM indexed of a connected file is only the stored beginning of it, as after a restore and
/// until PM has read the file again (`index_only::restore_item`). Its length says nothing of the file's.
fn only_its_beginning(conn: &Connection, document: i64) -> Result<bool> {
    let row: Option<(Option<String>, Option<String>, String)> = conn
        .query_row(
            "SELECT source_id, stored_summary, content_hash FROM documents \
              WHERE id = ?1 AND source_type = ?2",
            params![document, SOURCE_TYPE_INDEX_ONLY],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    Ok(match row {
        Some((Some(source), Some(summary), hash)) => {
            let summary = summary.trim();
            summary.ends_with('…') && hash == pointer_content_hash(&source, summary)
        }
        _ => false,
    })
}

/// Keep the document's shape as it is, because text with the hash `new_hash` is about to replace it.
/// Called inside the write's transaction, before its chunks go. The same text again keeps nothing.
pub(crate) fn keep(tx: &Connection, document: i64, new_hash: &str) -> Result<()> {
    let same: Option<bool> = tx
        .query_row(
            "SELECT content_hash = ?2 FROM documents WHERE id = ?1",
            params![document, new_hash],
            |r| r.get(0),
        )
        .optional()?;
    if same != Some(false) {
        return Ok(());
    }
    let sitting: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM document_shapes WHERE document_id = ?1 \
                          AND until <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
                          AND until > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?2))",
        params![document, format!("-{SITTING_MINUTES} minutes")],
        |r| r.get(0),
    )?;
    if sitting {
        return Ok(());
    }
    let Some(shape) = now(tx, document)?.filter(|s| s.under.len() <= HEADINGS_MOST) else {
        return Ok(());
    };
    tx.execute(
        "DELETE FROM document_shapes WHERE until < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?1)",
        [format!("-{KEPT_DAYS} days")],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO document_shapes(document_id, until, shape) \
         VALUES (?1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?2)",
        params![
            document,
            serde_json::to_string(&shape).map_err(|e| Error::Other(e.to_string()))?
        ],
    )?;
    Ok(())
}

/// The shape the document had at `when`, written as PM's tables write an instant. `None` when nothing was
/// kept from then: it hasn't changed since, or PM doesn't know.
pub(crate) fn at(conn: &Connection, document: i64, when: &str) -> Result<Option<Shape>> {
    let kept: Option<String> = conn
        .prepare_cached(
            "SELECT shape FROM document_shapes WHERE document_id = ?1 AND until > ?2 \
              ORDER BY until LIMIT 1",
        )?
        .query_row(params![document, when], |r| r.get(0))
        .optional()?;
    // One that can't be read is one PM doesn't have.
    Ok(kept.and_then(|raw| serde_json::from_str(&raw).ok()))
}

#[cfg(test)]
#[path = "document_shapes_tests.rs"]
mod tests;
