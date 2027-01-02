// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM keeps of edits on this computer (INVARIANTS.md I-43).
//!
//! - **`document_edits`**: an edit that isn't where its document lives yet, whole, with what it was made on.
//!   One a document: saved again before it was sent, it is the same edit, longer. It is written down before
//!   anything is sent and goes when the source has it. A document that goes from PM meanwhile leaves its
//!   edit behind, which then becomes a document of PM's own.
//! - **`document_versions`**: whole versions that are nowhere else any more. One that lost a clash is
//!   somebody's words, so it is in the store itself, and with it in every backup, until the person deletes
//!   it. What a document said before PM saved over it is a file beside the copies (`file_copies`), for as
//!   long as the account's settings say.
//!
//! An id is random, so that it names the same version in every copy of the store.

use std::path::Path;

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::join::{Clash, Side};
use super::send::{Chosen, Edit, Version};
use super::{Change, Kind, Raw};
use crate::error::{Error, Result};
use crate::file_copies::{self as copies, stamp};

/// PM keeps what was there before once in this time, however often it saves.
const BEFORE_EVERY: TimeDelta = TimeDelta::minutes(10);
/// An edit that couldn't be sent for a reason of its own is tried again after this.
pub(super) const TRY_AGAIN: TimeDelta = TimeDelta::minutes(30);

/// How an edit that wasn't sent stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// PM sends it when it can.
    Waiting,
    /// The person has to choose between it and what is there now.
    Asks,
    /// The source doesn't take it: [`Why`].
    Stuck,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// The document isn't there any more.
    Gone,
    /// The person can only read it there, or PM isn't allowed to change files there any more.
    NotAllowed,
    /// The account wants a new sign-in.
    SignedOut,
    /// PM has no account any more that reaches it: the person disconnected it.
    Disconnected,
    /// The edit doesn't fit in what is there now, or the source refused it.
    Refused,
    /// Another app has the document open there and keeps others from saving it. It waits.
    InUse,
}

/// An edit PM kept.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct KeptEdit {
    pub id: String,
    /// Goes up each time the person saves. What was sent is only done with if it is still this.
    pub rev: i64,
    /// `None`: the document isn't in PM any more.
    pub document_id: Option<i64>,
    pub title: String,
    pub edit: Edit,
    pub state: State,
    pub why: Option<Why>,
    pub clashes: Vec<Clash>,
    pub chosen: Option<Chosen>,
}

/// An enum as the word it is stored by.
pub(super) fn word<T: Serialize>(of: &T) -> String {
    match serde_json::to_value(of) {
        Ok(Value::String(word)) => word,
        _ => String::new(),
    }
}

pub(super) fn from_word<T: for<'a> Deserialize<'a>>(word: String) -> Result<T> {
    serde_json::from_value(Value::String(word)).map_err(|_| odd())
}

fn odd() -> Error {
    Error::Other("PM can't read something it kept of an edit.".into())
}

pub(super) fn to_json<T: Serialize + ?Sized>(of: &T) -> Result<Vec<u8>> {
    serde_json::to_vec(of).map_err(|_| odd())
}

pub(super) fn to_text<T: Serialize + ?Sized>(of: &T) -> Result<String> {
    serde_json::to_string(of).map_err(|_| odd())
}

pub(super) fn from_json<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    serde_json::from_slice(bytes).map_err(|_| odd())
}

pub(super) fn pack(bytes: &[u8]) -> Result<Vec<u8>> {
    Ok(zstd::stream::encode_all(bytes, 3)?)
}

pub(super) fn unpack(bytes: &[u8]) -> Result<Vec<u8>> {
    Ok(zstd::stream::decode_all(bytes)?)
}

fn random_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

pub(super) fn time(at: &str) -> Result<DateTime<Utc>> {
    at.parse().map_err(|_| odd())
}

// --- edits that wait -----------------------------------------------------------------------------

/// Write an edit down. `Ok(rev)` is for [`done`].
pub(crate) fn keep(
    conn: &Connection,
    document_id: i64,
    title: &str,
    edit: &Edit,
) -> Result<(String, i64)> {
    let (form, base) = match &edit.base {
        Raw::File(bytes) => ("file", pack(bytes)?),
        Raw::Doc(doc) => ("doc", pack(&to_json(doc)?)?),
        Raw::Page(page) => ("page", pack(&to_json(page)?)?),
    };
    conn.execute(
        "INSERT INTO document_edits(id, document_id, title, kind, mark, base_form, base, base_at, change, \
             typed_at, ahead, rev, state) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12) \
         ON CONFLICT(document_id) DO UPDATE SET title = excluded.title, kind = excluded.kind, \
             mark = excluded.mark, base_form = excluded.base_form, base = excluded.base, \
             base_at = excluded.base_at, change = excluded.change, typed_at = excluded.typed_at, \
             ahead = excluded.ahead, rev = rev + 1, state = excluded.state, why = NULL, clashes = NULL, \
             chosen = NULL, tried_at = NULL",
        params![
            random_id(),
            document_id,
            title,
            word(&edit.kind),
            edit.mark,
            form,
            base,
            stamp(edit.base_at),
            pack(&to_json(&edit.change)?)?,
            stamp(edit.typed_at),
            edit.ahead,
            word(&State::Waiting),
        ],
    )?;
    Ok(conn.query_row(
        "SELECT id, rev FROM document_edits WHERE document_id = ?1",
        [document_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

const EDIT: &str =
    "SELECT id, rev, document_id, title, kind, mark, base_form, base, base_at, change, \
                    typed_at, ahead, state, why, clashes, chosen FROM document_edits";

fn edit_from(r: &Row<'_>) -> rusqlite::Result<Result<KeptEdit>> {
    let text = |n: &str| r.get::<_, String>(n);
    let maybe = |n: &str| r.get::<_, Option<String>>(n);
    let (kind, form, base_at, typed_at, state) = (
        text("kind")?,
        text("base_form")?,
        text("base_at")?,
        text("typed_at")?,
        text("state")?,
    );
    let (base, change): (Vec<u8>, Vec<u8>) = (r.get("base")?, r.get("change")?);
    let (why, clashes, chosen) = (maybe("why")?, maybe("clashes")?, maybe("chosen")?);
    let (id, rev, document_id, title) = (
        text("id")?,
        r.get("rev")?,
        r.get("document_id")?,
        text("title")?,
    );
    let (mark, ahead) = (text("mark")?, r.get("ahead")?);
    Ok((|| {
        let base = unpack(&base)?;
        Ok(KeptEdit {
            id,
            rev,
            document_id,
            title,
            edit: Edit {
                kind: from_word(kind)?,
                mark,
                base: match form.as_str() {
                    "doc" => Raw::Doc(from_json(&base)?),
                    "page" => Raw::Page(from_json(&base)?),
                    _ => Raw::File(base),
                },
                base_at: time(&base_at)?,
                change: from_json::<Change>(&unpack(&change)?)?,
                typed_at: time(&typed_at)?,
                ahead,
            },
            state: from_word(state)?,
            why: why.map(from_word).transpose()?,
            clashes: clashes
                .map(|c| from_json(c.as_bytes()))
                .transpose()?
                .unwrap_or_default(),
            chosen: chosen.map(|c| from_json(c.as_bytes())).transpose()?,
        })
    })())
}

fn one(conn: &Connection, which: &str, with: impl rusqlite::Params) -> Result<Option<KeptEdit>> {
    conn.query_row(&format!("{EDIT} WHERE {which}"), with, edit_from)
        .optional()?
        .transpose()
}

/// The edit of a document that isn't where it lives yet.
pub(crate) fn of(conn: &Connection, document_id: i64) -> Result<Option<KeptEdit>> {
    one(conn, "document_id = ?1", [document_id])
}

/// The next edit to send, longest waiting first. `leave`: the documents the editor sends itself.
pub(crate) fn next(
    conn: &Connection,
    now: DateTime<Utc>,
    leave: &[i64],
) -> Result<Option<KeptEdit>> {
    let leave = to_text(leave)?;
    one(
        conn,
        "document_id IS NOT NULL AND state <> 'asks' AND (tried_at IS NULL OR tried_at < ?1) \
         AND document_id NOT IN (SELECT value FROM json_each(?2)) ORDER BY COALESCE(tried_at, '') LIMIT 1",
        params![stamp(now - TRY_AGAIN), leave],
    )
}

/// An edit whose document isn't in PM any more. One of a linked document is in that document's own text
/// (`super::linked`), wherever a Rebuild has put it, and is worked out from it again.
pub(crate) fn left_behind(conn: &Connection) -> Result<Option<KeptEdit>> {
    conn.execute(
        "DELETE FROM document_edits WHERE document_id IS NULL AND base_form = 'page'",
        [],
    )?;
    one(conn, "document_id IS NULL LIMIT 1", [])
}

/// An edit is where it belongs, or the person threw it away. `rev`: unless it is longer by now. Whether it
/// went.
pub(crate) fn done(conn: &Connection, id: &str, rev: i64) -> Result<bool> {
    Ok(conn.execute(
        "DELETE FROM document_edits WHERE id = ?1 AND rev = ?2",
        params![id, rev],
    )? > 0)
}

/// How sending an edit came out, when it isn't there yet. `tried`: not again at once.
pub(crate) fn stands(
    conn: &Connection,
    id: &str,
    state: State,
    why: Option<Why>,
    clashes: &[Clash],
    tried: Option<DateTime<Utc>>,
) -> Result<()> {
    let clashes = (!clashes.is_empty())
        .then(|| to_text(clashes))
        .transpose()?;
    conn.execute(
        "UPDATE document_edits SET state = ?2, why = ?3, clashes = ?4, tried_at = ?5 WHERE id = ?1",
        params![
            id,
            word(&state),
            why.map(|why| word(&why)),
            clashes,
            tried.map(stamp)
        ],
    )?;
    Ok(())
}

/// The person's answer to the clashes of an edit, which can then be sent.
pub(crate) fn choose(conn: &Connection, document_id: i64, chosen: &Chosen) -> Result<()> {
    conn.execute(
        "UPDATE document_edits SET state = 'waiting', chosen = ?2, tried_at = NULL \
         WHERE document_id = ?1 AND state = 'asks'",
        params![document_id, to_text(chosen)?],
    )?;
    Ok(())
}

// --- versions ------------------------------------------------------------------------------------

/// Why PM has a version.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum What {
    /// Something in it was changed on the other side too, and the other one stands.
    Lost,
    /// The document before PM saved an edit over it.
    Before,
}

/// A version, as a list shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Listed {
    pub id: String,
    pub what: What,
    pub side: Side,
    pub made_at: String,
    pub clashes: Vec<Clash>,
}

/// One to write down.
pub(crate) struct Fresh<'a> {
    pub document_id: i64,
    pub kind: Kind,
    pub what: What,
    pub side: Side,
    /// The mark of the version it was made from.
    pub came_from: &'a str,
    pub clashes: &'a [Clash],
    pub version: &'a Version,
}

fn bytes_of(version: &Version) -> Result<(&'static str, Vec<u8>)> {
    Ok(match version {
        Version::File(bytes) => ("file", bytes.clone()),
        Version::Page(page) => ("page", to_json(page)?),
    })
}

const INSERT: &str = "INSERT INTO document_versions(id, document_id, came_from, kind, what, side, \
                      made_at, clashes, form, body, file, key, packed, size) \
                      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14 \
                      WHERE EXISTS(SELECT 1 FROM documents WHERE id = ?2)";

/// Keep a version that lost, in the store.
pub(crate) fn keep_lost(conn: &Connection, fresh: &Fresh<'_>, now: DateTime<Utc>) -> Result<()> {
    let (form, bytes) = bytes_of(fresh.version)?;
    conn.execute(
        INSERT,
        params![
            random_id(),
            fresh.document_id,
            fresh.came_from,
            word(&fresh.kind),
            word(&fresh.what),
            word(&fresh.side),
            stamp(now),
            to_text(fresh.clashes)?,
            form,
            pack(&bytes)?,
            None::<String>,
            None::<Vec<u8>>,
            true,
            i64::try_from(bytes.len()).unwrap_or(i64::MAX),
        ],
    )?;
    Ok(())
}

/// Keep what a document said before, beside the copies, unless PM did so a moment ago. `conn` is asked for
/// twice, and never while the file is written.
pub(crate) fn keep_before<G: std::ops::Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    fresh: &Fresh<'_>,
    now: DateTime<Utc>,
) -> Result<()> {
    let lately: bool = conn()?.query_row(
        "SELECT EXISTS(SELECT 1 FROM document_versions \
         WHERE document_id = ?1 AND what = 'before' AND made_at > ?2 AND made_at <= ?3)",
        params![fresh.document_id, stamp(now - BEFORE_EVERY), stamp(now)],
        |r| r.get(0),
    )?;
    if lately {
        return Ok(());
    }
    let (form, bytes) = bytes_of(fresh.version)?;
    copies::set_aside(&conn, data_dir, bytes.as_slice(), |conn, aside| {
        let written = conn.execute(
            INSERT,
            params![
                random_id(),
                fresh.document_id,
                fresh.came_from,
                word(&fresh.kind),
                word(&fresh.what),
                word(&fresh.side),
                stamp(now),
                "[]",
                form,
                None::<Vec<u8>>,
                aside.file,
                aside.key.as_slice(),
                aside.packed,
                aside.size,
            ],
        )?;
        Ok(written > 0)
    })
}

/// The versions of a document, the newest first.
pub(crate) fn list(conn: &Connection, document_id: i64) -> Result<Vec<Listed>> {
    let mut stmt = conn.prepare(
        "SELECT id, what, side, made_at, clashes FROM document_versions WHERE document_id = ?1 \
         ORDER BY made_at DESC, rowid DESC",
    )?;
    let rows = stmt.query_map([document_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
        ))
    })?;
    rows.map(|row| {
        let (id, what, side, made_at, clashes) = row?;
        Ok(Listed {
            id,
            what: from_word(what)?,
            side: from_word(side)?,
            made_at,
            clashes: from_json(clashes.as_bytes())?,
        })
    })
    .collect()
}

/// A version in full, with its document and when it was made. `None` when PM doesn't have it any more.
pub(crate) fn read<G: std::ops::Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    id: &str,
) -> Result<Option<(i64, Kind, Version, String)>> {
    type Found = (i64, String, String, Option<Vec<u8>>, String);
    let (found, aside) = {
        let conn = conn()?;
        let found: Option<(Found, Option<copies::Aside>)> = conn
            .query_row(
                "SELECT document_id, kind, form, body, made_at, file, key, packed, size \
                 FROM document_versions WHERE id = ?1",
                [id],
                |r| {
                    let aside = match r.get::<_, Option<String>>(5)? {
                        Some(file) => Some(copies::Aside {
                            file,
                            key: zeroize::Zeroizing::new(r.get(6)?),
                            packed: r.get(7)?,
                            size: r.get(8)?,
                            mark: String::new(),
                        }),
                        None => None,
                    };
                    Ok((
                        (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?),
                        aside,
                    ))
                },
            )
            .optional()?;
        let Some((found, aside)) = found else {
            return Ok(None);
        };
        let aside = match aside {
            Some(aside) => Some((copies::folder_of(&conn, data_dir)?, aside)),
            None => None,
        };
        (found, aside)
    };
    let (document_id, kind, form, body, made_at) = found;
    let bytes = match (body, aside) {
        (Some(body), _) => Some(unpack(&body)?),
        (None, Some((Some(folder), aside))) => aside.read(&folder),
        _ => None,
    };
    let Some(bytes) = bytes else {
        return Ok(None);
    };
    let version = if form == "page" {
        Version::Page(from_json(&bytes)?)
    } else {
        Version::File(bytes)
    };
    Ok(Some((document_id, from_word(kind)?, version, made_at)))
}

/// Forget a version. Its file, if it has one, is for the sweep of the copies.
pub(crate) fn delete(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM document_versions WHERE id = ?1", [id])?;
    Ok(())
}

/// Let go of what documents said before, once that is as old as their accounts' settings say.
pub(crate) fn tidy(conn: &Connection, now: DateTime<Utc>) -> Result<()> {
    let old: Vec<(String, String, Option<String>)> = {
        let mut stmt = conn.prepare(
            "SELECT v.id, v.made_at, d.source_id FROM document_versions v \
             JOIN documents d ON d.id = v.document_id WHERE v.what = 'before'",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    for (id, made_at, source_id) in old {
        let settings = copies::settings_for(conn, source_id.as_deref().unwrap_or_default())?;
        let over = settings
            .earlier
            .lasts()
            .is_some_and(|lasts| time(&made_at).is_ok_and(|made| now - made >= lasts));
        if over {
            delete(conn, &id)?;
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "kept_tests.rs"]
mod tests;
