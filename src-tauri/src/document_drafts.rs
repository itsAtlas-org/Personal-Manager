// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What was typed in the document editor and not saved (#1137): on disk a moment after it is typed, so that
//! closing the document, another tab, a quit or a crash loses none of it.
//!
//! - **It is not the document.** The reader, search, chat and the assistant go on with what was saved. Only the
//!   editor reads a draft, and only its Save makes a document of it (INVARIANTS.md I-43).
//! - **One a document**, and any number that have none: a new document, or one whose document is gone. A
//!   document that goes leaves its draft behind.
//! - It goes when its text is saved, or when the person throws it away. Nothing else deletes one.
//!
//! `mark` names the version the text was typed on, as the editor got it with the document. If the document is
//! another by the time the draft is opened, the editor says so before anything is saved.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

/// A text the editor can't save for its length (2 MB) is kept all the same; this only stops a runaway.
const MOST_BYTES: usize = 64 * 1024 * 1024;

/// How `body` is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Form {
    /// Markdown, or the plain text of a text file.
    Text,
    /// A page of the editor's own, as JSON: a Word file or a Google Doc.
    Page,
}

impl Form {
    fn word(self) -> &'static str {
        match self {
            Form::Text => "text",
            Form::Page => "page",
        }
    }

    fn of(word: &str) -> Form {
        match word {
            "page" => Form::Page,
            _ => Form::Text,
        }
    }
}

/// A draft, whole. The editor names it (`id`, random), so that it stays one row from the first key on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Draft {
    pub id: String,
    pub document_id: Option<i64>,
    /// As its box has it. `renamed`: that isn't what the document is called.
    pub title: String,
    pub renamed: bool,
    /// `None`: where the document is filed, wherever that is by now.
    pub project: Option<String>,
    pub form: Form,
    pub mark: Option<String>,
    pub body: String,
}

/// A draft in a list.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DraftListed {
    pub id: String,
    pub document_id: Option<i64>,
    pub title: String,
    pub typed_at: String,
}

/// The document of a draft: by its number, or, when a Rebuild has given the documents new ones, by its place.
const DOCUMENT: &str = "COALESCE(d.document_id, \
     (SELECT n.id FROM documents n WHERE n.vault_path = d.vault_path \
         AND NOT EXISTS (SELECT 1 FROM document_drafts o WHERE o.document_id = n.id)))";

fn unpack(bytes: &[u8]) -> Result<String> {
    String::from_utf8(zstd::stream::decode_all(bytes)?)
        .map_err(|_| Error::Other("PM can't read the text it kept.".into()))
}

/// Write a draft down, over what it said before.
pub fn keep(conn: &Connection, draft: &Draft) -> Result<()> {
    if draft.id.is_empty() || draft.body.len() > MOST_BYTES {
        return Err(Error::Other("PM can't keep a text this long.".into()));
    }
    let body = zstd::stream::encode_all(draft.body.as_bytes(), 1)?;
    let tx = conn.unchecked_transaction()?;
    // Gone meanwhile, the document leaves the draft without one.
    let (document, place): (Option<i64>, Option<String>) = tx
        .query_row(
            "SELECT id, vault_path FROM documents WHERE id = ?1",
            [draft.document_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or_default();
    // There is one a document. Another is somebody's words too, so it stays, without the document.
    tx.execute(
        "UPDATE document_drafts SET document_id = NULL, vault_path = NULL \
          WHERE document_id = ?1 AND id <> ?2",
        params![document, draft.id],
    )?;
    tx.execute(
        "INSERT INTO document_drafts(id, document_id, vault_path, title, renamed, project, form, mark, body, \
             typed_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, strftime('%Y-%m-%dT%H:%M:%fZ','now')) \
         ON CONFLICT(id) DO UPDATE SET document_id = excluded.document_id, vault_path = excluded.vault_path, \
             title = excluded.title, renamed = excluded.renamed, project = excluded.project, form = excluded.form, \
             mark = excluded.mark, body = excluded.body, typed_at = excluded.typed_at",
        params![
            draft.id,
            document,
            place,
            draft.title,
            draft.renamed,
            draft.project,
            draft.form.word(),
            draft.mark,
            body
        ],
    )?;
    tx.commit()?;
    Ok(())
}

/// Saved, or thrown away by the person. The editor is the only one who asks.
pub fn forget(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM document_drafts WHERE id = ?1", [id])?;
    Ok(())
}

/// Every draft there is, the last typed first. A document that isn't there any more isn't named.
pub fn list(conn: &Connection) -> Result<Vec<DraftListed>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT d.id, {DOCUMENT}, d.title, d.typed_at FROM document_drafts d \
          ORDER BY d.typed_at DESC, d.id"
    ))?;
    let rows = stmt.query_map([], |r: &Row<'_>| {
        Ok(DraftListed {
            id: r.get(0)?,
            document_id: r.get(1)?,
            title: r.get(2)?,
            typed_at: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The text of every draft, for what has to know what they name (`pictures::tidy`).
pub(crate) fn texts(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT body FROM document_drafts")?;
    let bodies = stmt.query_map([], |r| r.get::<_, Vec<u8>>(0))?;
    bodies.map(|body| unpack(&body?)).collect()
}

/// One draft with its text.
pub fn read(conn: &Connection, id: &str) -> Result<Option<Draft>> {
    let found = conn
        .query_row(
            &format!(
                "SELECT d.id, {DOCUMENT}, d.title, d.renamed, d.project, d.form, d.mark, d.body \
                   FROM document_drafts d WHERE d.id = ?1"
            ),
            [id],
            |r| {
                Ok((
                    Draft {
                        id: r.get(0)?,
                        document_id: r.get(1)?,
                        title: r.get(2)?,
                        renamed: r.get(3)?,
                        project: r.get(4)?,
                        form: Form::of(&r.get::<_, String>(5)?),
                        mark: r.get(6)?,
                        body: String::new(),
                    },
                    r.get::<_, Vec<u8>>(7)?,
                ))
            },
        )
        .optional()?;
    found
        .map(|(draft, body)| {
            Ok(Draft {
                body: unpack(&body)?,
                ..draft
            })
        })
        .transpose()
}

#[cfg(test)]
#[path = "document_drafts_tests.rs"]
mod tests;
