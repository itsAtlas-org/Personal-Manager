// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A document the assistant reads again and again, at its source: how it is named so that it stays the same one,
//! and when it is read again. The work of the other AI apps ([`super::work_log`]) and the documents the person
//! watches ([`super::watch`]) are read this way, by one schedule (`commands/read_at_source.rs`).

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{params, Connection, OptionalExtension};

use crate::error::Result;
use crate::index_only::SourceState;
use crate::{drive, ingest, localfolder, locations, onedrive};

/// What came of reading a document at its source.
#[derive(Clone, Debug, PartialEq)]
pub enum Reading {
    /// The source says that it is as it was at the last read, so its text wasn't fetched.
    Same,
    Text {
        text: String,
        /// The source's word for this text: it changes when the text does. `None` when it has none.
        version: Option<String>,
    },
}

/// How long the schedule waits after one look for the next. It looks at the source rather than waiting for
/// the sync, so a PM opened in the morning has the night's text before it plans the day. A look asks whether
/// the document changed, and fetches its text only then. No model has a part in it.
pub const AGAIN_MINUTES: i64 = 60;
/// The same for a document that the syncs look after ([`synced_at`]): they say when it changed, and this
/// look is for a change that one of them missed.
const LOOKED_AFTER_HOURS: i64 = 6;
/// The same once a sync has found a document changed: somebody may be writing in it, so not every minute.
const NEWS_MINUTES: i64 = 5;

/// Names a file by its place, where the source has no key of its own for it.
const PLACE: &str = "place:";
/// Names a document PM stores the text of.
const FILE: &str = "vault:";

/// A document's row in PM, while it is there.
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub id: i64,
    pub title: String,
    /// PM has its text; of any other document it reads the text at the source.
    pub stored: bool,
    /// Changes when the text does, as far as PM knows from its last sync.
    pub pointer: Option<String>,
}

/// The document's name for as long as it exists, whichever row stands for it: the file wherever it is reached
/// from ([`locations::provenance_key`]), else its place, else its file in the vault. `None` for what has no
/// text of its own to come back to, like a chat.
pub fn key_of(conn: &Connection, document: i64) -> Result<Option<String>> {
    let found: Option<(String, Option<String>, String)> = conn
        .query_row(
            "SELECT source_type, source_id, vault_path FROM documents WHERE id = ?1",
            [document],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    Ok(found.and_then(|(kind, source, path)| {
        if kind == ingest::SOURCE_TYPE_INDEX_ONLY {
            let source = source?;
            return locations::provenance_key(&source).or(Some(format!("{PLACE}{source}")));
        }
        (kind == ingest::SOURCE_TYPE_VAULT).then(|| format!("{FILE}{path}"))
    }))
}

/// The document a key names now, or `None` when it has left PM.
pub fn row(conn: &Connection, key: &str) -> Result<Option<Row>> {
    let id = if let Some(place) = key.strip_prefix(PLACE) {
        locations::document_of(conn, place)?
    } else if let Some(path) = key.strip_prefix(FILE) {
        conn.query_row(
            "SELECT id FROM documents WHERE vault_path = ?1",
            [path],
            |r| r.get(0),
        )
        .optional()?
    } else {
        locations::document_for_key(conn, key)?
    };
    let Some(id) = id else { return Ok(None) };
    let found = conn.query_row(
        "SELECT id, title, source_type <> ?2, \
                CASE source_type WHEN ?2 THEN COALESCE(source_content_hash, source_modified_at) \
                                 ELSE content_hash END \
           FROM documents WHERE id = ?1",
        params![id, ingest::SOURCE_TYPE_INDEX_ONLY],
        |r| {
            Ok(Row {
                id: r.get(0)?,
                title: r.get(1)?,
                stored: r.get(2)?,
                pointer: r.get(3)?,
            })
        },
    );
    Ok(found.optional()?)
}

/// Whether a key names a file in Google Drive.
pub fn is_google(key: &str) -> bool {
    key.starts_with(locations::GOOGLE_FILE)
}

fn since(tried_at: Option<DateTime<Utc>>, now: DateTime<Utc>, wait: TimeDelta) -> bool {
    tried_at.is_none_or(|at| now.signed_duration_since(at) >= wait)
}

/// Whether the last try was long enough ago for another.
pub fn waited(tried_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    since(tried_at, now, TimeDelta::minutes(AGAIN_MINUTES))
}

/// The same for a document that a sync has found changed.
pub fn waited_for_news(tried_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    since(tried_at, now, TimeDelta::minutes(NEWS_MINUTES))
}

/// The same for a document that the syncs look after.
pub fn waited_long(tried_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    since(tried_at, now, TimeDelta::hours(LOOKED_AFTER_HOURS))
}

/// When the sync that would notice a change to this document last ended well. `None` when there is none: the
/// document is read from another place than the one it is known by, its account or folder had trouble or is
/// gone, or it is in "Shared with me", which most syncs pass over.
pub fn synced_at(conn: &Connection, document: i64) -> Result<Option<DateTime<Utc>>> {
    let place = locations::fetchable(conn, document)?;
    let Some(place) = place.filter(|p| p.anchor && p.state == SourceState::Ok) else {
        return Ok(None);
    };
    let source = &place.source_id;
    let account = if let Some(rest) = source.strip_prefix("local:") {
        let folder = rest.split_once(':').map(|(folder, _)| folder);
        folder.map(localfolder::folder_source_id)
    } else if let Some(email) = onedrive::account_of(source) {
        Some(format!("onedrive:{email}"))
    } else if let Some(shared) = drive::shared_drive_of(source) {
        conn.query_row(
            "SELECT account_id FROM shared_drive_access WHERE drive_id = ?1 AND is_owner = 1",
            [shared],
            |r| r.get(0),
        )
        .optional()?
    } else if let Some(email) = drive::account_of(source) {
        let whole = drive::get_scope(conn, &email)?;
        whole.my_drive.then(|| format!("gdrive:{email}"))
    } else {
        None
    };
    let Some(account) = account else {
        return Ok(None);
    };
    let at: Option<Option<String>> = conn
        .query_row(
            "SELECT last_synced_at FROM connector_sources WHERE id = ?1 AND state = 'ok'",
            [account],
            |r| r.get(0),
        )
        .optional()?;
    Ok(at.flatten().and_then(|t| t.parse().ok()))
}
