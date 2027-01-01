// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A document of PM's own that came from a file in Google Drive or OneDrive, and stays in step with it
//! (INVARIANTS.md I-63).
//!
//! Each of the two is whole by itself, and neither is ever made from the other again after the first time:
//! what is carried from one to the other is the edit alone ([`carry`], [`crossing`]). What an edit is, on
//! either side, is the difference to what both said when they were last in step, which is what a [`Link`]
//! holds: the original's page, and the text PM had then. No clock has a say in it.
//!
//! An edit of PM's on its way to the original is an edit like any other ([`super::send`], [`super::kept`]):
//! written down first, joined there with what somebody else changed, by the account's own rule. What the
//! original says afterwards, or whenever it was changed there, is then an edit of PM's text.
//!
//! A link is known by the original's id and not by the document's number, so it outlives a Rebuild.

mod carry;
pub(crate) mod crossing;
pub(crate) mod markdown;

use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use self::crossing::{OnlyHere, Pictures, There};
use super::join;
use super::kept::{from_json, from_word, pack, time, to_json, to_text, unpack, word, Why};
use super::{refusal, Answer, Engine, Home, Kind, Opened, Raw};
use crate::error::{Error, Result};
use crate::file_copies::{source::reached_by, stamp};
use crate::index_only::pointer_content_hash;

/// How often PM looks whether an original was changed, when nobody has the document open.
const LOOK_EVERY: TimeDelta = TimeDelta::minutes(10);

/// The pictures of an original that PM has.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Album {
    /// By their number in the page: their name in the vault.
    pub at: BTreeMap<i64, String>,
    /// By what they are there: an object of a Google Doc, or what is in the file.
    pub known: BTreeMap<String, String>,
}

impl Album {
    fn places(&self) -> Pictures {
        let places = self.at.iter();
        places
            .map(|(at, name)| (*at, format!("pictures/{name}")))
            .collect()
    }
}

/// A document of PM's and its original, as they were when both said the same.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Link {
    /// The original, as `documents.source_id` names it.
    pub source_id: String,
    pub kind: Kind,
    /// Names that version of the original ([`Opened::mark`]).
    pub mark: String,
    /// Its page: `{blocks, notes}`.
    pub page: Value,
    /// When it was read, by this computer's clock.
    pub base_at: DateTime<Utc>,
    /// PM's text then, and the hash its document has with it.
    pub body: String,
    pub content_hash: String,
    pub album: Album,
    /// What the provider called the version that was looked at last.
    pub seen: Option<String>,
    pub looked_at: Option<DateTime<Utc>>,
    /// Why PM can't reach the original, if it can't.
    pub why: Option<Why>,
}

impl Link {
    pub(crate) fn blocks(&self) -> &[Value] {
        join::list(&self.page, "blocks")
    }

    fn google(&self) -> bool {
        self.kind == Kind::GoogleDoc
    }

    /// What the original was, for an edit that was made on it.
    pub(crate) fn raw(&self) -> Raw {
        Raw::Page(self.page.clone())
    }

    /// The original with what was written in PM since, or `None` when that is nothing it can have.
    pub(crate) fn unsent(&self, text: &str) -> Option<Vec<Value>> {
        if text == self.body {
            return None;
        }
        let pictures = self.album.places();
        let there = There {
            blocks: self.blocks(),
            pictures: &pictures,
            google: self.google(),
        };
        let now = crossing::edit_there(there, &self.body, text);
        (!same_page(self.blocks(), &now)).then_some(now)
    }

    /// Both are in step again with `text` here and nothing new there.
    pub(crate) fn in_step(&self, text: &str) -> Self {
        Self {
            body: text.to_string(),
            content_hash: pointer_content_hash(&self.source_id, text),
            ..self.clone()
        }
    }

    /// The link once the original is `opened`, and PM's text with what is new in it. `was`: the original
    /// with all that `text` has, when that isn't the one of the link. `now`: PM's text by now, which may be
    /// longer than `text`; what was written in between is still to be sent then.
    pub(crate) fn taken_over(
        &self,
        was: Option<&[Value]>,
        opened: &Opened,
        album: Album,
        text: &str,
        now: &str,
        read_at: DateTime<Utc>,
    ) -> Result<(Self, String)> {
        let page = page_of(opened)?;
        let (before, after) = (self.album.places(), album.places());
        let google = self.google();
        let old = There {
            blocks: was.unwrap_or(self.blocks()),
            pictures: &before,
            google,
        };
        let new = There {
            blocks: join::list(&page, "blocks"),
            pictures: &after,
            google,
        };
        let body = canonical(&crossing::edit_here(old, new, text));
        let written = if now == text {
            body.clone()
        } else {
            canonical(&crossing::edit_here(old, new, now))
        };
        let link = Self {
            mark: opened.mark.clone(),
            base_at: read_at,
            content_hash: pointer_content_hash(&self.source_id, &body),
            body,
            album,
            page,
            why: None,
            ..self.clone()
        };
        Ok((link, written))
    }

    /// What is only in PM's text.
    pub(crate) fn only_here(&self, text: &str) -> OnlyHere {
        let pictures = self.album.places();
        let there = There {
            blocks: self.blocks(),
            pictures: &pictures,
            google: self.google(),
        };
        crossing::only_here(there, text)
    }
}

fn canonical(text: &str) -> String {
    crate::ingest::edit::canonical_text(text)
}

fn page_of(opened: &Opened) -> Result<Value> {
    let page = opened.page.as_ref().ok_or_else(no_sense)?;
    Ok(json!({ "blocks": page["blocks"], "notes": page["notes"] }))
}

fn no_sense() -> Error {
    Error::Other("PM can't read this document's original.".into())
}

/// Whether both are the same page, to each letter and mark and with every kept thing where it is.
fn same_page(a: &[Value], b: &[Value]) -> bool {
    let keys = |of: &[Value]| -> Vec<Value> { of.iter().map(|block| block["k"].clone()).collect() };
    join::same(a, b) && keys(a) == keys(b)
}

/// A file as a document of PM's: its link, whose `body` is the text. `None` when nothing in it is text.
pub(crate) fn begun(
    source_id: &str,
    opened: &Opened,
    album: Album,
    read_at: DateTime<Utc>,
) -> Result<Link> {
    let page = page_of(opened)?;
    let pictures = album.places();
    let there = There {
        blocks: join::list(&page, "blocks"),
        pictures: &pictures,
        google: opened.kind == Kind::GoogleDoc,
    };
    let body = canonical(&crossing::as_text(there));
    Ok(Link {
        source_id: source_id.to_string(),
        kind: opened.kind,
        mark: opened.mark.clone(),
        content_hash: pointer_content_hash(source_id, &body),
        body,
        page,
        base_at: read_at,
        album,
        seen: None,
        looked_at: None,
        why: None,
    })
}

// --- which files become documents ----------------------------------------------------------------

/// `settings` key: the files the person wants to stay files, by their source ids.
const LEFT_KEY: &str = "documents_left_as_files";

/// Whether PM can make documents of files of this kind, there.
pub(crate) fn can_turn(home: Home, kind: Kind) -> bool {
    home != Home::Computer && matches!(kind, Kind::GoogleDoc | Kind::Word)
}

/// Whether the person wants this one to become a document when they edit it.
pub(crate) fn turns(conn: &Connection, source_id: &str, home: Home, kind: Kind) -> Result<bool> {
    Ok(can_turn(home, kind)
        && crate::file_copies::settings_for(conn, source_id)?.turn
        && !left_as_files(conn)?.contains(source_id))
}

fn left_as_files(conn: &Connection) -> Result<BTreeSet<String>> {
    let kept = crate::db::get_setting(conn, LEFT_KEY)?;
    Ok(kept
        .map(|kept| from_json(kept.as_bytes()))
        .transpose()?
        .unwrap_or_default())
}

/// The person looked at what would stay behind, and keeps this one the file it is.
pub(crate) fn stays_a_file(conn: &Connection, source_id: &str) -> Result<()> {
    let mut left = left_as_files(conn)?;
    left.insert(source_id.to_string());
    crate::db::set_setting(conn, LEFT_KEY, &to_text(&left)?)
}

// --- what a file holds ---------------------------------------------------------------------------

/// How many of each thing a file has that a document of PM's can't hold, by the engine's names for them
/// (`sidecar/pm_edit_holds.py`).
pub(crate) type Holds = BTreeMap<String, u64>;

/// A picture as it is got out of an original.
pub(crate) enum Found {
    Bytes(Vec<u8>),
    /// Where Google has it, for the next minutes.
    At(String),
}

/// Where the pictures go.
pub(crate) trait Vault: Sync {
    /// Keep one, and say its name. `None`: PM can't get it, or doesn't keep that kind.
    fn keep(&self, picture: Found) -> impl Future<Output = Result<Option<String>>> + Send;
    /// Whether it still has the one of this name. A picture no document shows any more goes after a while.
    fn has(&self, name: &str) -> impl Future<Output = Result<bool>> + Send;
}

/// What the engine says a file holds, without keeping anything.
pub(crate) async fn holds(opened: &Opened, engine: &impl Engine) -> Result<Answer<Holds>> {
    let said = ask(opened, false, engine).await?;
    if let Some(no) = refusal(&said) {
        return Ok(Err(no));
    }
    Ok(Ok(
        serde_json::from_value(said["holds"].clone()).map_err(|_| no_sense())?
    ))
}

async fn ask(opened: &Opened, pictures: bool, engine: &impl Engine) -> Result<Value> {
    match &opened.raw {
        Raw::File(bytes) => {
            let with = json!({ "pictures": pictures });
            engine.ask("edit_holds", with, Some(bytes.clone())).await
        }
        Raw::Doc(doc) => {
            engine
                .ask("edit_holds", json!({ "google": doc }), None)
                .await
        }
        Raw::Page(_) => Err(no_sense()),
    }
}

fn has_pictures(blocks: &[Value]) -> bool {
    blocks.iter().any(|block| {
        join::list(block, "r")
            .iter()
            .any(|run| run["what"] == "picture")
            || join::list(block, "rows").iter().any(|row| {
                let cells = join::list(row, "c").iter();
                cells
                    .into_iter()
                    .any(|cell| has_pictures(join::list(cell, "b")))
            })
    })
}

/// The pictures of a version of the original, each kept in the vault unless it is there already. One that
/// can't be got isn't in the album, and so stays in the original alone.
pub(crate) async fn pictures_of(
    opened: &Opened,
    known: &Album,
    engine: &impl Engine,
    vault: &impl Vault,
) -> Result<Album> {
    let mut album = Album::default();
    let page = opened.page.as_ref().ok_or_else(no_sense)?;
    if !has_pictures(join::list(page, "blocks")) {
        return Ok(album);
    }
    let said = ask(opened, true, engine).await?;
    for picture in join::list(&said, "pictures") {
        let Some(at) = picture["at"].as_i64() else {
            continue;
        };
        let (key, found) = match (picture["data"].as_str(), picture["from"].as_str()) {
            (Some(data), _) => {
                use base64::Engine;
                let bytes = base64::engine::general_purpose::STANDARD.decode(data);
                let Ok(bytes) = bytes else { continue };
                (crate::ingest::hex_digest(&bytes), Found::Bytes(bytes))
            }
            (None, Some(from)) => (
                picture["id"].as_str().unwrap_or_default().to_string(),
                Found::At(from.to_string()),
            ),
            _ => continue,
        };
        let had = album.known.get(&key).or_else(|| known.known.get(&key));
        let name = match had {
            Some(name) if vault.has(name).await? => name.clone(),
            _ => match vault.keep(found).await? {
                Some(name) => name,
                None => continue,
            },
        };
        album.at.insert(at, name.clone());
        album.known.insert(key, name);
    }
    Ok(album)
}

// --- the table -----------------------------------------------------------------------------------

const LINK: &str =
    "SELECT l.source_id, l.kind, l.mark, l.page, l.base_at, l.body, l.content_hash, \
                    l.pictures, l.seen, l.looked_at, l.why FROM document_links l";

fn link_from(r: &Row<'_>) -> rusqlite::Result<Result<Link>> {
    let text = |n: &str| r.get::<_, String>(n);
    let (source_id, kind, mark, base_at) = (
        text("source_id")?,
        text("kind")?,
        text("mark")?,
        text("base_at")?,
    );
    let (page, body): (Vec<u8>, Vec<u8>) = (r.get("page")?, r.get("body")?);
    let (content_hash, pictures) = (text("content_hash")?, text("pictures")?);
    let seen = r.get("seen")?;
    let (looked_at, why): (Option<String>, Option<String>) = (r.get("looked_at")?, r.get("why")?);
    Ok((|| {
        Ok(Link {
            source_id,
            kind: from_word(kind)?,
            mark,
            page: from_json(&unpack(&page)?)?,
            base_at: time(&base_at)?,
            body: String::from_utf8(unpack(&body)?).map_err(|_| no_sense())?,
            content_hash,
            album: from_json(pictures.as_bytes())?,
            seen,
            looked_at: looked_at.map(|at| time(&at)).transpose()?,
            why: why.map(from_word).transpose()?,
        })
    })())
}

/// The link of a document, by its number.
pub(crate) fn of(conn: &Connection, document_id: i64) -> Result<Option<Link>> {
    conn.query_row(
        &format!(
            "{LINK} JOIN documents d ON d.source_id = l.source_id AND d.source_type = 'vault' \
             WHERE d.id = ?1"
        ),
        [document_id],
        link_from,
    )
    .optional()?
    .transpose()
}

pub(crate) fn is_linked(conn: &Connection, document_id: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM document_links l JOIN documents d ON d.source_id = l.source_id \
             AND d.source_type = 'vault' WHERE d.id = ?1)",
        [document_id],
        |r| r.get(0),
    )?)
}

/// Whether what is saved in a document goes on to its original: it has one, and PM an account that reaches it.
pub(crate) fn goes_on(conn: &Connection, document_id: i64) -> Result<bool> {
    let source_id: Option<String> = conn
        .query_row(
            "SELECT source_id FROM documents WHERE id = ?1",
            [document_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    Ok(match source_id {
        Some(source_id) => {
            is_linked(conn, document_id)? && !reached_by(conn, &source_id)?.is_empty()
        }
        None => false,
    })
}

/// A document that stays in step with a file, and would have no way to it any more.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Parted {
    pub id: i64,
    pub title: String,
    /// Something in it isn't in the file yet.
    pub unsent: bool,
}

/// The linked documents whose originals only accounts reach that are `leaving`. One that another account
/// reaches too goes on as it is, and one that has lost its original before was asked about then.
pub(crate) fn parted_by(conn: &Connection, leaving: impl Fn(&str) -> bool) -> Result<Vec<Parted>> {
    parted(conn, |accounts| {
        !accounts.is_empty() && accounts.iter().all(|account| leaving(account))
    })
}

/// Those of `ids` that have lost their original by now.
pub(crate) fn parted_now(conn: &Connection, ids: &[i64]) -> Result<Vec<i64>> {
    let all = parted(conn, |accounts| accounts.is_empty())?;
    let found = all.into_iter().map(|doc| doc.id);
    Ok(found.filter(|id| ids.contains(id)).collect())
}

fn parted(conn: &Connection, when: impl Fn(&[String]) -> bool) -> Result<Vec<Parted>> {
    let mut find = conn.prepare(
        "SELECT l.source_id, d.id, d.title, d.content_hash <> l.content_hash \
         FROM document_links l JOIN documents d ON d.source_id = l.source_id AND d.source_type = 'vault' \
         ORDER BY d.title COLLATE NOCASE, d.id",
    )?;
    let rows = find.query_map([], |r| {
        let doc = Parted {
            id: r.get(1)?,
            title: r.get(2)?,
            unsent: r.get(3)?,
        };
        Ok((r.get::<_, String>(0)?, doc))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (source_id, doc) = row?;
        if when(&reached_by(conn, &source_id)?) {
            out.push(doc);
        }
    }
    Ok(out)
}

pub(crate) fn put(conn: &Connection, link: &Link) -> Result<()> {
    conn.execute(
        "INSERT INTO document_links(source_id, kind, mark, page, base_at, body, content_hash, pictures, \
             seen, looked_at, why, made_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12) \
         ON CONFLICT(source_id) DO UPDATE SET kind = excluded.kind, mark = excluded.mark, \
             page = excluded.page, base_at = excluded.base_at, body = excluded.body, \
             content_hash = excluded.content_hash, pictures = excluded.pictures, seen = excluded.seen, \
             looked_at = excluded.looked_at, why = excluded.why",
        params![
            link.source_id,
            word(&link.kind),
            link.mark,
            pack(&to_json(&link.page)?)?,
            stamp(link.base_at),
            pack(link.body.as_bytes())?,
            link.content_hash,
            to_text(&link.album)?,
            link.seen,
            link.looked_at.map(stamp),
            link.why.as_ref().map(word),
            stamp(Utc::now()),
        ],
    )?;
    Ok(())
}

/// PM looked at the original, and that is how it stands.
pub(crate) fn looked(
    conn: &Connection,
    source_id: &str,
    seen: Option<&str>,
    why: Option<Why>,
    now: DateTime<Utc>,
) -> Result<()> {
    conn.execute(
        "UPDATE document_links SET looked_at = ?2, why = ?3, seen = COALESCE(?4, seen) WHERE source_id = ?1",
        params![source_id, stamp(now), why.as_ref().map(word), seen],
    )?;
    Ok(())
}

/// The link of a document ends, and with it the edit that was on its way: PM's text has all of that.
pub(crate) fn forget(conn: &Connection, document_id: i64) -> Result<bool> {
    if !is_linked(conn, document_id)? {
        return Ok(false);
    }
    conn.execute(
        "DELETE FROM document_edits WHERE document_id = ?1",
        [document_id],
    )?;
    conn.execute(
        "DELETE FROM document_links WHERE source_id = (SELECT source_id FROM documents WHERE id = ?1)",
        [document_id],
    )?;
    Ok(true)
}

/// The documents whose turn it is: first those with something written in PM since, then those whose original
/// nobody has looked at for a while. At most `most` of each.
pub(crate) fn due(conn: &Connection, now: DateTime<Utc>, most: usize) -> Result<Vec<i64>> {
    let mut find = conn.prepare(
        "SELECT d.id FROM document_links l JOIN documents d ON d.source_id = l.source_id \
             AND d.source_type = 'vault' \
         WHERE d.content_hash <> l.content_hash \
             AND (l.why IS NULL OR l.looked_at IS NULL OR l.looked_at < ?1) \
             AND NOT EXISTS (SELECT 1 FROM document_edits e WHERE e.document_id = d.id AND (e.state = 'asks' \
                 OR e.tried_at > ?1)) \
         LIMIT ?2",
    )?;
    let lately = stamp(now - super::kept::TRY_AGAIN);
    let limit = i64::try_from(most).unwrap_or(i64::MAX);
    let mut out: Vec<i64> = find
        .query_map(params![lately, limit], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut old = conn.prepare(
        "SELECT d.id FROM document_links l JOIN documents d ON d.source_id = l.source_id \
             AND d.source_type = 'vault' \
         WHERE l.looked_at IS NULL OR l.looked_at < ?1 OR l.looked_at > ?2 ORDER BY l.looked_at LIMIT ?3",
    )?;
    let waiting = old.query_map(params![stamp(now - LOOK_EVERY), stamp(now), limit], |r| {
        r.get(0)
    })?;
    for id in waiting {
        let id = id?;
        if !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(out)
}

/// PM's text with what changed in it from `was` to `theirs`, for an editor that still has `was` with what was
/// typed since (`mine`).
pub(crate) fn joined(was: &str, theirs: &str, mine: &str) -> String {
    if mine == was {
        return theirs.to_string();
    }
    crossing::edit_within(was, theirs, mine)
}

#[cfg(test)]
#[path = "link_tests.rs"]
mod tests;
