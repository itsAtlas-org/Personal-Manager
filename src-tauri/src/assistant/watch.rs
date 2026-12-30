// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The documents and folders the person asked PM to watch (#1513): what is in them, entry by entry
//! ([`super::entries`]), and which entries were added since. The only code that touches `watches`,
//! `watched_documents` and `watched_entries`.
//!
//! PM keeps no text of a connected document otherwise. Asking it to watch one is the person's yes to keeping its
//! entries, in PM's encrypted store; stopping deletes them, and they go when the document leaves PM. They
//! are in no backup: the document still has them, and a restored PM reads it again.
//!
//! **What counts as new.** What is there when the watching begins is known, not new. After that an entry is new
//! when it wasn't there at the read before. In a folder a document that wasn't there is new too: its
//! entries when it is a list of them, and else the document itself, as one entry ([`WHOLE`]).
//!
//! **The words are outside text** (I-17), kept and drawn as plain text.

use std::collections::HashSet;

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row as SqlRow};
use serde::Serialize;

use super::entries::{self, plain, Entry, Known, Layout};
use super::entry_filing::{self, Sorting};
use super::source::{self, waited, waited_for_news, waited_long, Reading};
use crate::error::{Error, Result};

const DOCUMENT: &str = "document";
const FOLDER: &str = "folder";

/// The key of the entry that stands for a new document as a whole.
pub(super) const WHOLE: &str = "whole";
/// The most documents and folders watched at a time.
const WATCHES_MOST: i64 = 50;
/// How many of the documents a folder has at the beginning are read, the ones changed last. The others are
/// read once they change: what they say now is not new.
const FOLDER_READS_MOST: usize = 200;
const NAME_CHARS: usize = 200;
/// How long an entry counts as new in the list, in days.
const FRESH_DAYS: i64 = 7;

fn stamp(now: DateTime<Utc>) -> String {
    now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn instant(text: Option<String>) -> Option<DateTime<Utc>> {
    text.and_then(|t| t.parse().ok())
}

// --- what is watched ---

/// Watch a document from now on. One that is watched already, itself or with its folder, stays as it is.
pub fn watch_document(
    conn: &Connection,
    document: i64,
    sorting: Sorting,
    now: DateTime<Utc>,
) -> Result<()> {
    let row = source::key_of(conn, document)?
        .and_then(|key| Some((source::row(conn, &key).transpose()?, key)));
    let Some((row, key)) = row else {
        return Err(Error::Other("PM can't watch this kind of document.".into()));
    };
    let name = row?.title;
    let known: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM watched_documents WHERE key = ?1)",
        [&key],
        |r| r.get(0),
    )?;
    if known {
        return Ok(());
    }
    begin(conn, (DOCUMENT, &key), &name, sorting, now)
}

/// Watch a folder: the documents directly in it, now and later.
pub fn watch_folder(
    conn: &Connection,
    folder: &str,
    sorting: Sorting,
    now: DateTime<Utc>,
) -> Result<()> {
    let name: Option<Option<String>> = conn
        .query_row(
            "SELECT max(source_parent_folder_name) FROM document_locations \
              WHERE source_parent_folder_id = ?1 HAVING count(*) > 0",
            [folder],
            |r| r.get(0),
        )
        .optional()?;
    let Some(name) = name else {
        return Err(Error::Other("PM has no documents from that folder.".into()));
    };
    begin(
        conn,
        (FOLDER, folder),
        name.as_deref().unwrap_or("A folder"),
        sorting,
        now,
    )
}

fn begin(
    conn: &Connection,
    (kind, key): (&str, &str),
    name: &str,
    sorting: Sorting,
    now: DateTime<Utc>,
) -> Result<()> {
    let watched: i64 = conn.query_row("SELECT count(*) FROM watches", [], |r| r.get(0))?;
    if watched >= WATCHES_MOST {
        return Err(Error::Other(format!(
            "PM watches at most {WATCHES_MOST} documents and folders. Stop one first."
        )));
    }
    conn.execute(
        "INSERT OR IGNORE INTO watches(kind, key, name, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![kind, key, plain(name, NAME_CHARS), stamp(now)],
    )?;
    if conn.changes() == 1 {
        entry_filing::choose(conn, conn.last_insert_rowid(), sorting)?;
    }
    Ok(())
}

/// Stop watching, and delete what PM kept of it. A document whose folder is watched too stays with that.
pub fn stop(conn: &mut Connection, watch: i64) -> Result<()> {
    let tx = conn.transaction()?;
    let mut keep = Vec::new();
    for (folder, key) in folders(&tx)? {
        if folder != watch {
            keep.extend(
                documents_in(&tx, &key)?
                    .into_iter()
                    .map(|key| (folder, key)),
            );
        }
    }
    for (folder, key) in keep {
        tx.execute(
            "UPDATE watched_documents SET watch_id = ?1 WHERE watch_id = ?2 AND key = ?3",
            params![folder, watch, key],
        )?;
    }
    // By hand as well as by the cascade, so that it doesn't rest on a setting of the connection.
    tx.execute(
        "DELETE FROM watched_entries WHERE document_id IN \
             (SELECT id FROM watched_documents WHERE watch_id = ?1)",
        [watch],
    )?;
    entry_filing::tidy(&tx)?;
    tx.execute("DELETE FROM watched_documents WHERE watch_id = ?1", [watch])?;
    tx.execute("DELETE FROM watches WHERE id = ?1", [watch])?;
    Ok(tx.commit()?)
}

fn folders(conn: &Connection) -> Result<Vec<(i64, String)>> {
    let mut stmt = conn.prepare("SELECT id, key FROM watches WHERE kind = ?1 ORDER BY id")?;
    let rows = stmt.query_map([FOLDER], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// The keys of the documents directly in a folder, the one changed last first.
fn documents_in(conn: &Connection, folder: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT document_id FROM document_locations WHERE source_parent_folder_id = ?1 \
          GROUP BY document_id ORDER BY max(source_modified_at) DESC, document_id DESC",
    )?;
    let ids: Vec<i64> = stmt
        .query_map([folder], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    let mut keys = Vec::new();
    for id in ids {
        keys.extend(source::key_of(conn, id)?);
    }
    Ok(keys)
}

/// Bring what is watched up to date with what PM has: documents that came into a watched folder or left it,
/// and ones that left PM. `syncing`: a sync is running, so a folder may still be filling, and its
/// beginning waits.
pub fn follow(conn: &mut Connection, now: DateTime<Utc>, syncing: bool) -> Result<()> {
    let watched: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM watches)", [], |r| r.get(0))?;
    if !watched {
        return Ok(());
    }
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT OR IGNORE INTO watched_documents(watch_id, key, name) \
         SELECT id, key, name FROM watches WHERE kind = ?1",
        [DOCUMENT],
    )?;
    for (watch, folder) in folders(&tx)? {
        follow_folder(&tx, watch, &folder, now, syncing)?;
    }
    forget_the_gone(&tx)?;
    Ok(tx.commit()?)
}

fn follow_folder(
    conn: &Connection,
    watch: i64,
    folder: &str,
    now: DateTime<Utc>,
    syncing: bool,
) -> Result<()> {
    let begun: bool = conn.query_row(
        "SELECT began_at IS NOT NULL FROM watches WHERE id = ?1",
        [watch],
        |r| r.get(0),
    )?;
    if !begun && syncing {
        return Ok(());
    }
    let there = documents_in(conn, folder)?;
    // A folder with nothing in it any more is more likely an index being made again.
    if there.is_empty() {
        return Ok(());
    }
    for (at, key) in there.iter().enumerate() {
        let Some(row) = source::row(conn, key)? else {
            continue;
        };
        let as_read = (!begun && at >= FOLDER_READS_MOST).then(|| row.pointer.unwrap_or_default());
        conn.execute(
            "INSERT OR IGNORE INTO watched_documents(watch_id, key, name, came_later, pointer) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![watch, key, plain(&row.title, NAME_CHARS), begun, as_read],
        )?;
    }
    if !begun {
        conn.execute(
            "UPDATE watches SET began_at = ?2 WHERE id = ?1",
            params![watch, stamp(now)],
        )?;
        return Ok(());
    }
    let there: HashSet<String> = there.into_iter().collect();
    for (id, key) in watched_in(conn, watch)? {
        if !there.contains(&key) {
            forget_entries(conn, id)?;
            conn.execute("DELETE FROM watched_documents WHERE id = ?1", [id])?;
        }
    }
    Ok(())
}

fn watched_in(conn: &Connection, watch: i64) -> Result<Vec<(i64, String)>> {
    let mut stmt = conn.prepare("SELECT id, key FROM watched_documents WHERE watch_id = ?1")?;
    let rows = stmt.query_map([watch], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn forget_entries(conn: &Connection, watched: i64) -> Result<()> {
    conn.execute(
        "DELETE FROM watched_entries WHERE document_id = ?1",
        [watched],
    )?;
    entry_filing::tidy(conn)
}

/// A document that left PM takes what was read of it along. It is still watched, should it come back.
fn forget_the_gone(conn: &Connection) -> Result<()> {
    let mut stmt = conn.prepare(
        "SELECT d.id, d.key FROM watched_documents d JOIN watches w ON w.id = d.watch_id \
          WHERE w.kind = ?1 AND d.read_at IS NOT NULL",
    )?;
    let read: Vec<(i64, String)> = stmt
        .query_map([DOCUMENT], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    for (id, key) in read {
        if source::row(conn, &key)?.is_none() {
            forget_entries(conn, id)?;
            conn.execute(
                "UPDATE watched_documents SET read_at = NULL, pointer = NULL, layout = NULL WHERE id = ?1",
                [id],
            )?;
        }
    }
    Ok(())
}

// --- reading ---

/// A watched document to read now.
#[derive(Clone, Debug, PartialEq)]
pub struct Wanted {
    pub document: i64,
    /// PM has its text itself.
    pub stored: bool,
    /// The version read last, of one that is asked about at its source: its text isn't fetched while the
    /// source still has that one.
    pub seen: Option<String>,
    /// It is asked about at its source, so what was read is known by the source's word for it.
    at_source: bool,
    watched: i64,
    key: String,
    title: String,
    pointer: String,
}

/// Whether it is time to ask about a chosen document at its source. The syncs say when it changed: it is
/// asked about right after one that found it so. Otherwise once an hour while no sync looks after it, or none
/// has lately (PM was just opened), and seldom while one does.
///
/// What a sync says is news only when it ended after the last try. Before that it can be the older word of
/// the two, and for a file on this computer it is never the same word as the source's.
fn time_to_ask(
    seen: Option<&str>,
    current: &str,
    tried_at: Option<DateTime<Utc>>,
    failed: bool,
    synced_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> bool {
    // Never read, or the source has no word for what it has.
    let Some(seen) = seen.filter(|s| !s.is_empty()) else {
        return waited(tried_at, now);
    };
    let news = seen != current && synced_at > tried_at && !failed && waited_for_news(tried_at, now);
    let looked_after = synced_at.is_some_and(|at| !waited(Some(at), now)) && !failed;
    news || if looked_after {
        waited_long(tried_at, now)
    } else {
        waited(tried_at, now)
    }
}

/// What to read now, the one tried longest ago first. A document that was chosen itself is asked about at its
/// source ([`time_to_ask`]), and read when it changed; one in a folder, and one PM has the text of, is read
/// once PM knows that it changed. `of`: only what belongs to this one, without waiting, and a chosen document
/// in any case.
pub fn due(
    conn: &Connection,
    now: DateTime<Utc>,
    of: Option<i64>,
    most: usize,
) -> Result<Vec<Wanted>> {
    let mut stmt = conn.prepare(
        "SELECT d.id, d.key, w.kind, d.pointer, d.tried_at, d.error IS NOT NULL \
           FROM watched_documents d JOIN watches w ON w.id = d.watch_id \
          WHERE ?1 IS NULL OR d.watch_id = ?1 \
          ORDER BY d.tried_at IS NOT NULL, d.tried_at, d.id",
    )?;
    /// A watched document as it was left: its key, what kind of watch it is in, the version read, when it
    /// was last tried and whether that failed.
    struct Left {
        watched: i64,
        key: String,
        kind: String,
        pointer: Option<String>,
        tried_at: Option<String>,
        failed: bool,
    }
    let found: Vec<Left> = stmt
        .query_map([of], |r| {
            Ok(Left {
                watched: r.get(0)?,
                key: r.get(1)?,
                kind: r.get(2)?,
                pointer: r.get(3)?,
                tried_at: r.get(4)?,
                failed: r.get(5)?,
            })
        })?
        .collect::<std::result::Result<_, _>>()?;
    let mut wanted = Vec::new();
    for one in found {
        let Left {
            watched,
            key,
            kind,
            pointer,
            tried_at,
            failed,
        } = one;
        if wanted.len() == most {
            break;
        }
        let tried_at = instant(tried_at);
        let Some(row) = source::row(conn, &key)? else {
            continue;
        };
        let current = row.pointer.unwrap_or_default();
        let at_source = kind == DOCUMENT && !row.stored;
        let time = of.is_some()
            || if at_source {
                let synced = source::synced_at(conn, row.id)?;
                time_to_ask(pointer.as_deref(), &current, tried_at, failed, synced, now)
            } else {
                waited(tried_at, now) || (!failed && waited_for_news(tried_at, now))
            };
        if !time {
            continue;
        }
        if at_source || pointer.as_deref() != Some(&current) {
            wanted.push(Wanted {
                document: row.id,
                stored: row.stored,
                seen: pointer.filter(|p| at_source && of.is_none() && !p.is_empty()),
                at_source,
                watched,
                key,
                title: row.title,
                pointer: current,
            });
        }
    }
    Ok(wanted)
}

/// Note that `of` is being read, so that a read that never ends isn't begun again at once.
pub fn trying(conn: &Connection, of: &Wanted, now: DateTime<Utc>) -> Result<()> {
    conn.execute(
        "UPDATE watched_documents SET tried_at = ?2 WHERE id = ?1",
        params![of.watched, stamp(now)],
    )?;
    Ok(())
}

/// Keep what reading `of` came to. Nothing is kept once it is no longer watched; a failure leaves what was
/// read before. Answers whether something new was found.
pub fn keep_reading(
    conn: &mut Connection,
    of: &Wanted,
    read: std::result::Result<Reading, String>,
    now: DateTime<Utc>,
) -> Result<bool> {
    let tx = conn.transaction()?;
    let before: Option<(bool, Option<String>, bool)> = tx
        .query_row(
            "SELECT read_at IS NOT NULL, layout, came_later FROM watched_documents \
              WHERE id = ?1 AND key = ?2",
            params![of.watched, of.key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((was_read, layout, came_later)) = before else {
        return Ok(false);
    };
    let (text, version) = match read {
        Ok(Reading::Text { text, version }) => (text, version),
        Ok(Reading::Same) => {
            tx.execute(
                "UPDATE watched_documents SET read_at = ?2, error = NULL WHERE id = ?1",
                params![of.watched, stamp(now)],
            )?;
            tx.commit()?;
            return Ok(false);
        }
        Err(why) => {
            tx.execute(
                "UPDATE watched_documents SET error = ?2 WHERE id = ?1",
                params![of.watched, why],
            )?;
            tx.commit()?;
            return Ok(false);
        }
    };
    // Empty when the source has no word for it: then it has been read, and is read each time.
    let pointer = if of.at_source {
        version.unwrap_or_default()
    } else {
        of.pointer.clone()
    };
    let (now_layout, found) = entries::read(&text, source::is_google(&of.key));
    let same_layout = layout.as_deref() == Some(now_layout.as_str());
    let kept = kept(&tx, of.watched)?;
    let known: Vec<Known> = kept.iter().map(|k| k.known.clone()).collect();
    let is_list = now_layout == Layout::Entries;
    // The first read says what is there; so does the first after the document changed its layout.
    let counts = if was_read {
        same_layout
    } else {
        came_later && is_list
    };
    let mut rows: Vec<Kept> = entries::compare(&known, found)
        .into_iter()
        .zip(0..)
        .map(|(one, place)| {
            let was = one
                .was
                .and_then(|id| kept.iter().find(|k| k.known.id == id));
            Kept {
                place,
                found_at: match was {
                    Some(was) => was.found_at.clone(),
                    None => counts.then(|| stamp(now)),
                },
                known: Known {
                    id: one.was.unwrap_or(0),
                    key: one.key,
                    entry: one.entry,
                },
            }
        })
        .collect();
    let mut any = rows.iter().any(|r| r.known.id == 0 && r.found_at.is_some());
    if !was_read && came_later && !is_list {
        rows.push(whole(&tx, of, rows.first(), now)?);
        any = true;
    }
    if rows != kept {
        write(&tx, of.watched, &rows)?;
    }
    tx.execute(
        "UPDATE watched_documents SET name = ?2, layout = ?3, pointer = ?4, read_at = ?5, error = NULL \
          WHERE id = ?1",
        params![
            of.watched,
            plain(&of.title, NAME_CHARS),
            now_layout.as_str(),
            pointer,
            stamp(now)
        ],
    )?;
    tx.commit()?;
    Ok(any)
}

/// One row of `watched_entries`.
#[derive(Clone, Debug, PartialEq)]
struct Kept {
    known: Known,
    place: i64,
    found_at: Option<String>,
}

/// A new document that is no list of entries, as one entry: its title, how it begins, and where it is.
fn whole(conn: &Connection, of: &Wanted, first: Option<&Kept>, now: DateTime<Utc>) -> Result<Kept> {
    let link: Option<String> = conn.query_row(
        "SELECT external_ref FROM documents WHERE id = ?1",
        [of.document],
        |r| r.get(0),
    )?;
    let begins = first.map(|f| format!("{} {}", f.known.entry.title, f.known.entry.says));
    Ok(Kept {
        known: Known {
            id: 0,
            key: WHOLE.into(),
            entry: Entry {
                title: plain(&of.title, NAME_CHARS),
                link: link.as_deref().and_then(entries::web_link),
                says: plain(&begins.unwrap_or_default(), NAME_CHARS),
                ..Entry::default()
            },
        },
        place: -1,
        found_at: Some(stamp(now)),
    })
}

const COLUMNS: &str = "id, key, place, title, day, link, kind, says, why, checks, source, found_at";

fn entry_of(r: &SqlRow) -> rusqlite::Result<Entry> {
    Ok(Entry {
        title: r.get("title")?,
        day: r.get("day")?,
        link: r.get("link")?,
        kind: r.get("kind")?,
        says: r.get("says")?,
        why: r.get("why")?,
        check: r.get("checks")?,
        source: r.get("source")?,
    })
}

/// What is kept of a document, in its order, without the one that stands for the whole of it.
fn kept(conn: &Connection, watched: i64) -> Result<Vec<Kept>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM watched_entries WHERE document_id = ?1 AND key <> ?2 ORDER BY place, id"
    ))?;
    let rows = stmt.query_map(params![watched, WHOLE], |r| {
        Ok(Kept {
            known: Known {
                id: r.get("id")?,
                key: r.get("key")?,
                entry: entry_of(r)?,
            },
            place: r.get("place")?,
            found_at: r.get("found_at")?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Put `rows` in place of what is kept of a document. The one that stands for the whole of it stays: the
/// document can't take that back by being edited.
fn write(conn: &Connection, watched: i64, rows: &[Kept]) -> Result<()> {
    conn.execute(
        "DELETE FROM watched_entries WHERE document_id = ?1 AND key <> ?2",
        params![watched, WHOLE],
    )?;
    let mut insert = conn.prepare(
        "INSERT INTO watched_entries(id, document_id, key, place, title, day, link, kind, says, why, checks, \
                                     source, found_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
    )?;
    for row in rows {
        let e = &row.known.entry;
        insert.execute(params![
            (row.known.id > 0).then_some(row.known.id),
            watched,
            row.known.key,
            row.place,
            e.title,
            e.day,
            e.link,
            e.kind,
            e.says,
            e.why,
            e.check,
            e.source,
            row.found_at
        ])?;
    }
    entry_filing::tidy(conn)
}

// --- what the screen shows ---

#[derive(Debug, PartialEq, Serialize)]
pub struct Watch {
    pub id: i64,
    /// `document` or `folder`.
    pub kind: String,
    pub name: String,
    /// The watched document's row in PM, while it is there.
    pub document: Option<i64>,
    /// The watched folder's id at its source.
    pub folder: Option<String>,
    pub documents: i64,
    /// How many of them were never read.
    pub unread: i64,
    pub entries: i64,
    /// How many were added in the last days.
    pub fresh: i64,
    pub read_at: Option<String>,
    /// Why the last read of one of them failed.
    pub error: Option<String>,
    /// Whether its new entries are filed in projects.
    pub sorting: Sorting,
}

pub fn list(conn: &Connection, now: DateTime<Utc>) -> Result<Vec<Watch>> {
    let since = fresh_since(now);
    let mut stmt = conn.prepare(
        "SELECT w.id, w.kind, w.name, w.key, \
                (SELECT count(*) FROM watched_documents d WHERE d.watch_id = w.id), \
                (SELECT count(*) FROM watched_documents d WHERE d.watch_id = w.id AND d.pointer IS NULL), \
                count(e.id), coalesce(sum(e.found_at >= ?1), 0), \
                (SELECT max(read_at) FROM watched_documents d WHERE d.watch_id = w.id), \
                (SELECT max(error) FROM watched_documents d WHERE d.watch_id = w.id), w.sorting \
           FROM watches w LEFT JOIN watched_documents d ON d.watch_id = w.id \
                          LEFT JOIN watched_entries e ON e.document_id = d.id \
          GROUP BY w.id ORDER BY w.id DESC",
    )?;
    let rows: Vec<(Watch, String)> = stmt
        .query_map([since], |r| {
            Ok((
                Watch {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    name: r.get(2)?,
                    document: None,
                    folder: None,
                    documents: r.get(4)?,
                    unread: r.get(5)?,
                    entries: r.get(6)?,
                    fresh: r.get(7)?,
                    read_at: r.get(8)?,
                    error: r.get(9)?,
                    sorting: Sorting::from_word(&r.get::<_, String>(10)?),
                },
                r.get(3)?,
            ))
        })?
        .collect::<std::result::Result<_, _>>()?;
    rows.into_iter()
        .map(|(mut watch, key)| {
            if watch.kind == FOLDER {
                watch.folder = Some(key);
            } else if let Some(row) = source::row(conn, &key)? {
                watch.document = Some(row.id);
                watch.name = plain(&row.title, NAME_CHARS);
            }
            Ok(watch)
        })
        .collect()
}

/// An entry on the screen.
#[derive(Debug, PartialEq, Serialize)]
pub struct Shown {
    pub id: i64,
    #[serde(flatten)]
    pub entry: Entry,
    /// When it was found new; `None` for one that was there from the beginning.
    pub found_at: Option<String>,
    /// The document it is in.
    pub document: String,
}

/// The entries of one watch, the ones found last first and then as they stand in the document.
pub fn shown(conn: &Connection, watch: i64, most: usize) -> Result<Vec<Shown>> {
    let mut stmt = conn.prepare(
        "SELECT e.*, d.name AS document FROM watched_entries e \
           JOIN watched_documents d ON d.id = e.document_id \
          WHERE d.watch_id = ?1 \
          ORDER BY e.found_at IS NULL, e.found_at DESC, d.id, e.place LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![watch, most as i64], |r| {
        Ok(Shown {
            id: r.get("id")?,
            entry: entry_of(r)?,
            found_at: r.get("found_at")?,
            document: r.get("document")?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

// --- for the line of the day ([`super::pick`]) ---

/// An entry, with where it is.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub id: i64,
    pub entry: Entry,
    pub fresh: bool,
    /// The name of its document, and the document while PM has it.
    pub place: String,
    pub document: Option<i64>,
}

const FOUND: &str = "SELECT e.*, d.name AS stands_in, d.key AS document_key, \
                            coalesce(e.found_at >= ?1, 0) AS fresh \
                       FROM watched_entries e JOIN watched_documents d ON d.id = e.document_id";

fn found(conn: &Connection, r: &SqlRow) -> Result<Found> {
    let key: String = r.get("document_key")?;
    Ok(Found {
        id: r.get("id")?,
        entry: entry_of(r)?,
        fresh: r.get("fresh")?,
        place: r.get("stands_in")?,
        document: source::row(conn, &key)?.map(|row| row.id),
    })
}

fn fresh_since(now: DateTime<Utc>) -> String {
    stamp(now - chrono::TimeDelta::days(FRESH_DAYS))
}

/// One entry, while it is kept.
pub fn entry(conn: &Connection, id: i64, now: DateTime<Utc>) -> Result<Option<Found>> {
    let mut stmt = conn.prepare(&format!("{FOUND} WHERE e.id = ?2"))?;
    let mut rows = stmt.query(params![fresh_since(now), id])?;
    rows.next()?.map(|r| found(conn, r)).transpose()
}

/// An entry as a question in the Focus box looks through it ([`super::watch_lines`]).
#[derive(Clone, Debug, PartialEq)]
pub struct Held {
    pub entry: Entry,
    pub fresh: bool,
    /// When it was found new; `None` for one that was there from the beginning.
    pub found_at: Option<DateTime<Utc>>,
    /// The name of its document, and of the watched folder that one is in.
    pub place: String,
    pub folder: Option<String>,
    /// What [`document_of`] finds the document by.
    pub document: String,
    /// The project it was filed in ([`entry_filing`]).
    pub project: Option<String>,
}

/// At most `most` entries of everything that is watched, the last found first, then by the day they give.
pub fn last_found(conn: &Connection, now: DateTime<Utc>, most: usize) -> Result<Vec<Held>> {
    let mut stmt = conn.prepare(
        "SELECT e.*, d.name AS stands_in, d.key AS document_key, coalesce(e.found_at >= ?1, 0) AS fresh, \
                CASE w.kind WHEN 'folder' THEN w.name END AS folder, f.project AS filed_in \
           FROM watched_entries e JOIN watched_documents d ON d.id = e.document_id \
                                  JOIN watches w ON w.id = d.watch_id \
                                  LEFT JOIN entry_filings f ON f.entry_id = e.id AND f.state = 'filed' \
          ORDER BY e.found_at IS NULL, e.found_at DESC, e.day IS NULL, e.day DESC, d.id, e.place LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![fresh_since(now), most as i64], |r| {
        Ok(Held {
            entry: entry_of(r)?,
            fresh: r.get("fresh")?,
            found_at: instant(r.get("found_at")?),
            place: r.get("stands_in")?,
            folder: r.get("folder")?,
            document: r.get("document_key")?,
            project: r.get("filed_in")?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// The row of a watched document, while PM has it.
pub fn document_of(conn: &Connection, key: &str) -> Result<Option<i64>> {
    Ok(source::row(conn, key)?.map(|row| row.id))
}

/// Entries that `wanted` takes: at most `new` of those found in the last days, the last found first, and then
/// at most `old` others of documents that are lists of entries, in an order that `seed` decides. Other
/// documents have headings and paragraphs, and an old one of those says nothing by itself.
pub fn entries_for_a_day(
    conn: &Connection,
    now: DateTime<Utc>,
    seed: i64,
    (new, old): (usize, usize),
    mut wanted: impl FnMut(&Entry) -> Result<bool>,
) -> Result<Vec<Found>> {
    let since = fresh_since(now);
    let mut out = Vec::new();
    let mut take = |sql: &str, seed: i64, most: usize| -> Result<()> {
        let mut stmt = conn.prepare(&format!("{FOUND} {sql}"))?;
        let mut rows = stmt.query(params![since, seed])?;
        let most = out.len() + most;
        while out.len() < most {
            let Some(row) = rows.next()? else { break };
            if wanted(&entry_of(row)?)? {
                out.push(found(conn, row)?);
            }
        }
        Ok(())
    };
    take(
        "WHERE e.found_at >= ?1 AND ?2 = ?2 ORDER BY e.found_at DESC, e.document_id, e.place",
        seed,
        new,
    )?;
    take(
        "WHERE coalesce(e.found_at, '') < ?1 AND d.layout = 'entries' \
         ORDER BY (e.id * ?2) % 2147483647, e.id",
        seed,
        old,
    )?;
    Ok(out)
}

#[cfg(test)]
#[path = "watch_tests.rs"]
mod tests;
