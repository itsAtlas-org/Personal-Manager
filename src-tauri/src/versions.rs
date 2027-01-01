// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "This document replaces that one" (#1452): which documents are old versions, and of what.
//!
//! Only the user says so. The newer document is given a key, and the older one names that key. Both
//! are truth and live with the document: a vault file's `version_key:` / `replaced_by:` header lines,
//! or its item in the index-only manifest. A key and not a path or a source id, because those change
//! (a file is renamed, an account's ids move, a connected file is imported) and the key goes along
//! with the document through all of it.
//!
//! A document is an old version only while the one that replaced it is there. With that one gone it is
//! current again, by itself. Old versions stay findable (INVARIANTS.md I-01): search ranks them lower
//! and says what they are.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::ingest;

/// Settings key: the documents (a JSON list of ids) whose link changed in the database because the
/// document they named went, and whose file or manifest item doesn't say so yet. See `carry_owed_versions`.
const OWED_KEY: &str = "version_links_owed";

/// A document's two version fields, as its row, its vault file and the manifest all hold them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct VersionLinks {
    /// This document's own key, once another names it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// The key of the document that replaced this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replaced_by: Option<String>,
}

impl VersionLinks {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// From a vault file's header. A file is the user's to edit, so what isn't a key reads as none.
    pub(crate) fn from_fields(fields: &HashMap<String, String>) -> Self {
        let key = |name: &str| fields.get(name).filter(|k| is_key(k)).cloned();
        Self {
            key: key("version_key"),
            replaced_by: key("replaced_by"),
        }
    }

    /// The header lines, or nothing for a document with neither: most files never grow them.
    pub(crate) fn header_lines(&self) -> String {
        let line = |name: &str, key: &Option<String>| {
            key.as_ref()
                .map(|k| format!("{name}: {k}\n"))
                .unwrap_or_default()
        };
        line("version_key", &self.key) + &line("replaced_by", &self.replaced_by)
    }

    pub(crate) fn of(conn: &Connection, doc_id: i64) -> Result<Self> {
        Ok(conn
            .query_row(
                "SELECT version_key, replaced_by FROM documents WHERE id = ?1",
                params![doc_id],
                |r| {
                    Ok(Self {
                        key: r.get(0)?,
                        replaced_by: r.get(1)?,
                    })
                },
            )
            .optional()?
            .unwrap_or_default())
    }

    /// Give a row what its file or manifest item says, in the caller's transaction.
    pub(crate) fn write(&self, conn: &Connection, doc_id: i64) -> Result<()> {
        conn.execute(
            "UPDATE documents SET version_key = ?2, replaced_by = ?3 WHERE id = ?1",
            params![doc_id, self.key, self.replaced_by],
        )?;
        Ok(())
    }
}

/// Whether this could be a key PM made (a UUID): it is written bare into a header line.
fn is_key(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// The current version of an old one: the end of the chain, not the next link in it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Newer {
    pub id: i64,
    pub title: String,
}

/// Every old version there is, with the current version of each. THE answer to "is this an old
/// version": search, the lists and whatever gathers documents for the assistant all ask here.
pub(crate) fn replaced(conn: &Connection) -> Result<HashMap<i64, Newer>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id, title, version_key, replaced_by FROM documents \
         WHERE version_key IS NOT NULL OR replaced_by IS NOT NULL ORDER BY id",
    )?;
    type Row = (i64, String, Option<String>, Option<String>);
    let rows: Vec<Row> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<rusqlite::Result<_>>()?;
    // A vault file copied by hand carries the key of the first: the older row keeps it.
    let mut by_key: HashMap<&str, usize> = HashMap::new();
    for (at, row) in rows.iter().enumerate() {
        if let Some(key) = &row.2 {
            by_key.entry(key).or_insert(at);
        }
    }
    let next = |at: usize| rows[at].3.as_deref().and_then(|k| by_key.get(k)).copied();
    let mut out = HashMap::new();
    for start in 0..rows.len() {
        let mut seen = HashSet::from([start]);
        let mut at = start;
        let end = loop {
            match next(at) {
                None => break Some(at),
                // Links edited by hand into a ring: none of them is the current one, so none is old.
                Some(n) if !seen.insert(n) => break None,
                Some(n) => at = n,
            }
        };
        if let Some(end) = end.filter(|end| *end != start) {
            out.insert(
                rows[start].0,
                Newer {
                    id: rows[end].0,
                    title: rows[end].1.clone(),
                },
            );
        }
    }
    Ok(out)
}

/// Mark `old` as replaced by `new`, in the caller's transaction. Returns the documents whose file or
/// manifest item has to be written for it, which the caller does before it commits.
pub(crate) fn mark(tx: &Connection, old: i64, new: i64) -> Result<Vec<i64>> {
    if old == new {
        return Err(Error::Other("A document can't replace itself.".into()));
    }
    for id in [old, new] {
        let kind: Option<Option<String>> = tx
            .query_row(
                "SELECT source_type FROM documents WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        match kind {
            None => return Err(Error::Other("That document no longer exists.".into())),
            Some(Some(kind)) if kind == ingest::SOURCE_TYPE_CHAT => {
                return Err(Error::Other("A chat has no versions.".into()));
            }
            Some(_) => {}
        }
    }
    let mut touched = vec![old];
    let mut newer = VersionLinks::of(tx, new)?;
    let key = match newer.key.clone() {
        Some(key) => key,
        None => {
            let key = uuid::Uuid::new_v4().to_string();
            newer.key = Some(key.clone());
            newer.write(tx, new)?;
            touched.push(new);
            key
        }
    };
    let mut older = VersionLinks::of(tx, old)?;
    older.replaced_by = Some(key);
    older.write(tx, old)?;
    // Asked of the result, so a ring of any length is caught.
    if !replaced(tx)?.contains_key(&old) {
        return Err(Error::Other(
            "That document is already marked as an older version of this one. Take that mark off \
             first."
                .into(),
        ));
    }
    Ok(touched)
}

/// Take the mark off `old`, in the caller's transaction. Returns what is to be written, as [`mark`].
pub(crate) fn unmark(tx: &Connection, old: i64) -> Result<Vec<i64>> {
    let mut links = VersionLinks::of(tx, old)?;
    if links.replaced_by.take().is_none() {
        return Ok(Vec::new());
    }
    links.write(tx, old)?;
    Ok(vec![old])
}

/// A document is about to go: what it replaced is now replaced by what replaced it, or by nothing.
/// Called by [`ingest::delete_document`], so every way a document can go closes the gap. The files of
/// the documents this changes are owed (`carry_owed_versions`): a delete has no hand on them.
pub(crate) fn close_gap(tx: &Connection, gone: i64) -> Result<()> {
    let links = VersionLinks::of(tx, gone)?;
    let Some(key) = links.key else {
        return Ok(());
    };
    repoint(tx, &key, links.replaced_by.as_deref())
}

/// Two rows are one file, and `doomed` is about to go: `kept` takes over its place among the versions, and
/// what is known of who wrote it.
pub(crate) fn absorb(tx: &Connection, kept: i64, doomed: i64) -> Result<()> {
    if crate::written_by::absorb(tx, kept, doomed)? {
        owe(tx, &[kept])?;
    }
    let gone = VersionLinks::of(tx, doomed)?;
    if gone.is_empty() {
        return Ok(());
    }
    VersionLinks::default().write(tx, doomed)?;
    let mut links = VersionLinks::of(tx, kept)?;
    if let Some(old_key) = gone.key {
        match &links.key {
            Some(key) => repoint(tx, &old_key, Some(key))?,
            None => links.key = Some(old_key),
        }
    }
    // Read again: the line above may have moved this row's own link.
    links.replaced_by = VersionLinks::of(tx, kept)?
        .replaced_by
        .or(gone.replaced_by)
        .filter(|to| links.key.as_ref() != Some(to));
    links.write(tx, kept)?;
    owe(tx, &[kept])
}

fn repoint(tx: &Connection, from: &str, to: Option<&str>) -> Result<()> {
    let mut stmt = tx.prepare("SELECT id FROM documents WHERE replaced_by = ?1 ORDER BY id")?;
    let older: Vec<i64> = stmt
        .query_map(params![from], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if older.is_empty() {
        return Ok(());
    }
    tx.execute(
        "UPDATE documents SET replaced_by = ?2 WHERE replaced_by = ?1",
        params![from, to],
    )?;
    owe(tx, &older)
}

fn owe(tx: &Connection, ids: &[i64]) -> Result<()> {
    let mut all = owed(tx)?;
    all.extend(
        ids.iter()
            .filter(|id| !all.contains(id))
            .collect::<Vec<_>>(),
    );
    let json = serde_json::to_string(&all).map_err(|e| Error::Other(e.to_string()))?;
    crate::db::set_setting(tx, OWED_KEY, &json)
}

/// The documents whose file or manifest item is behind their row. An unreadable note is none: the
/// worst that follows is that a Rebuild shows an old version as current.
pub(crate) fn owed(conn: &Connection) -> Result<Vec<i64>> {
    Ok(crate::db::get_setting(conn, OWED_KEY)?
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default())
}

/// The owed files are written: forget the note, in the caller's transaction.
pub(crate) fn settle(tx: &Connection) -> Result<()> {
    tx.execute("DELETE FROM settings WHERE key = ?1", params![OWED_KEY])?;
    Ok(())
}
