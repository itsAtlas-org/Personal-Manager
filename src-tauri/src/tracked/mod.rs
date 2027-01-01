// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Lists kept somewhere else whose rows PM follows as milestones (#1706): a Google Sheet of job applications, a
//! spreadsheet of deals, and later a Notion database. The only code that touches `tracked_sources` and
//! `tracked_rows`.
//!
//! **Nothing is followed unasked.** PM says that a sheet looks like such a list; the person says which column
//! is what and in which project the rows belong ([`begin`]).
//!
//! **One shape for every source.** What reads a source makes a [`List`] of it, plain text in plain cells, and
//! everything from there on is the same for all of them. A source with ids for its rows gives them
//! ([`ListRow::id`]); for the others PM finds each row again itself ([`same_row`]). The id is the milestone's
//! `external_id`, and nothing else ever says which milestone a row is.
//!
//! **The list and PM don't overwrite each other.** PM keeps what each row said at the last reading. A reading
//! changes only what the row itself changed since, so a date the person moves in PM stays until somebody
//! changes that date in the list. The same three values, then, now there and now here, are what writing back
//! will need; PM only reads for now (`sync_mode`).
//!
//! **Nothing of a row is kept but what its milestone shows**, and a mark for each cell that says whether it
//! changed. What a row says is somebody's text (I-17): one line, without control characters, and no model is
//! asked about it here.
//!
//! **Nothing is deleted because a list changed.** A row that is gone leaves its milestone, and the person says
//! what becomes of it ([`settle_gone`]). A milestone they removed in PM doesn't come back.

pub mod columns;
mod same_row;
pub mod sheets;
#[cfg(test)]
mod tests;

use std::collections::{BTreeSet, HashMap};

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::assistant::entries::plain;
use crate::assistant::source::{self, waited, waited_for_news, waited_long};
use crate::error::{Error, Result};
use crate::{event_projects, flags, milestones, project_activity, projects, tasks};

pub use columns::Mapping;
use same_row::{mark, same_rows, shared_columns};

/// A list as its source has it now.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct List {
    pub columns: Vec<String>,
    pub rows: Vec<ListRow>,
    /// Every row is here. Without it, a row that isn't here says nothing.
    pub complete: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ListRow {
    /// The source's own lasting id for the row, if it has one.
    pub id: Option<String>,
    /// By the list's columns. A day is YYYY-MM-DD where the source knows it is one.
    pub cells: Vec<String>,
}

impl ListRow {
    /// What a cell says; nothing in one the row doesn't reach.
    pub fn cell(&self, at: usize) -> &str {
        self.cells.get(at).map_or("", |c| c.trim())
    }
}

/// The kinds of source, as `tracked_sources.source_type` and a milestone's `source_type` name them. Notion's
/// databases are `notion` (#1728 reads them).
pub const SHEETS: &str = "sheets";

/// The most rows of one list PM follows at a time, without the ones that were done when it found them. Each
/// is a milestone with reminders of its own, and a longer list isn't one somebody goes through.
pub const ROWS_MOST: usize = 300;
const SOURCES_MOST: i64 = 50;
const NAME_CHARS: usize = 200;

/// Where a list is.
#[derive(Clone, Debug)]
pub struct Place<'a> {
    pub source_type: &'a str,
    /// Names it for as long as it exists: [`source::key_of`] for a document, the data source's id for Notion.
    pub source_id: &'a str,
    /// The sheet's tab; empty where there is only one list.
    pub part: &'a str,
    /// What to call it.
    pub name: &'a str,
}

/// What a reading came to.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Taken {
    pub made: usize,
    pub changed: usize,
    /// Rows that aren't there any more and whose milestone waits for an answer.
    pub gone: usize,
}

fn stamp(now: DateTime<Utc>) -> String {
    now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn instant(text: Option<String>) -> Option<DateTime<Utc>> {
    text.and_then(|t| t.parse().ok())
}

fn written<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value).map_err(|e| Error::Other(e.to_string()))
}

fn read_back<T: serde::de::DeserializeOwned>(text: &str) -> Result<T> {
    serde_json::from_str(text).map_err(|e| Error::Other(e.to_string()))
}

// --- beginning and ending ---

/// Follow a list from now on, or follow one PM follows already with other choices, and take in its rows.
/// Everything or nothing: a list that can't be followed leaves no trace.
pub fn begin(
    conn: &mut Connection,
    place: &Place,
    project: &str,
    mapping: &Mapping,
    list: &List,
    reading: &ReadingOf,
) -> Result<(i64, Taken)> {
    let project = project.trim();
    if project.is_empty() || event_projects::is_inbox(project) {
        return Err(Error::Other(
            "Choose the project the rows belong to.".into(),
        ));
    }
    let tx = conn.transaction()?;
    let project = known_project(&tx, project)?.unwrap_or_else(|| project.to_string());
    projects::ensure_named(&tx, &project)?;
    let known: Option<(i64, String)> = tx
        .query_row(
            "SELECT id, project FROM tracked_sources \
              WHERE source_type = ?1 AND source_id = ?2 AND part = ?3",
            params![place.source_type, place.source_id, place.part],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let chosen = written(mapping)?;
    let id = match known {
        Some((id, before)) => {
            tx.execute(
                "UPDATE tracked_sources SET project = ?2, mapping = ?3 WHERE id = ?1",
                params![id, project, chosen],
            )?;
            if before != project {
                move_rows(&tx, id, &before, &project)?;
            }
            id
        }
        None => {
            let followed: i64 =
                tx.query_row("SELECT count(*) FROM tracked_sources", [], |r| r.get(0))?;
            if followed >= SOURCES_MOST {
                return Err(Error::Other(format!(
                    "PM tracks at most {SOURCES_MOST} lists. Stop one first."
                )));
            }
            tx.execute(
                "INSERT INTO tracked_sources(source_type, source_id, part, name, project, mapping, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    place.source_type,
                    place.source_id,
                    place.part,
                    plain(place.name, NAME_CHARS),
                    project,
                    chosen,
                    stamp(reading.now)
                ],
            )?;
            tx.last_insert_rowid()
        }
    };
    let taken = take_in(&tx, id, list, reading)?;
    if let Some(over) = taken.left_out {
        return Err(Error::Other(format!(
            "{} rows of this list aren't done. PM tracks at most {ROWS_MOST} at a time.",
            ROWS_MOST + over
        )));
    }
    tx.commit()?;
    Ok((id, taken.taken))
}

/// The milestones of a list that are in `from`, moved to `to`. Those a row's own project column put somewhere
/// else stay there.
fn move_rows(tx: &Connection, id: i64, from: &str, to: &str) -> Result<()> {
    for row in milestones_of(tx, id, false)? {
        if milestones::project_of(tx, row.milestone)?.as_deref() == Some(from) {
            milestones::set_project(tx, row.milestone, to)?;
        }
    }
    Ok(())
}

/// Stop following a list. `keep`: its milestones stay as the person's own; otherwise they go.
pub fn stop(conn: &mut Connection, id: i64, keep: bool) -> Result<usize> {
    let tx = conn.transaction()?;
    let rows = milestones_of(&tx, id, false)?;
    for row in &rows {
        end_row(&tx, row.milestone, keep)?;
    }
    // By hand as well as by the cascade, so that it doesn't rest on a setting of the connection.
    tx.execute("DELETE FROM tracked_rows WHERE source_id = ?1", [id])?;
    tx.execute("DELETE FROM tracked_sources WHERE id = ?1", [id])?;
    tx.commit()?;
    Ok(rows.len())
}

/// The person's answer about the rows that aren't in the list any more: keep their milestones, which are then
/// their own, or remove them.
pub fn settle_gone(conn: &mut Connection, id: i64, keep: bool) -> Result<usize> {
    let tx = conn.transaction()?;
    let rows = milestones_of(&tx, id, true)?;
    for row in &rows {
        end_row(&tx, row.milestone, keep)?;
    }
    tx.execute(
        "DELETE FROM tracked_rows WHERE source_id = ?1 AND gone_at IS NOT NULL",
        [id],
    )?;
    tx.commit()?;
    Ok(rows.len())
}

fn end_row(tx: &Connection, milestone: i64, keep: bool) -> Result<()> {
    if keep {
        milestones::let_go_of_external(tx, milestone)
    } else {
        milestones::remove_in(tx, milestone)
    }
}

struct Followed {
    milestone: i64,
}

fn milestones_of(conn: &Connection, id: i64, only_gone: bool) -> Result<Vec<Followed>> {
    let mut stmt = conn.prepare(
        "SELECT m.id FROM tracked_rows r \
           JOIN tracked_sources s ON s.id = r.source_id \
           JOIN project_milestones m ON m.source_type = s.source_type AND m.external_id = r.external_id \
          WHERE s.id = ?1 AND (NOT ?2 OR r.gone_at IS NOT NULL) ORDER BY r.place",
    )?;
    let rows = stmt.query_map(params![id, only_gone], |r| {
        Ok(Followed {
            milestone: r.get(0)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// A project's rename or merge, for the lists whose rows go there. Before the old project's row goes, which
/// would take them along.
pub fn rename_project(conn: &Connection, old: &str, new: &str) -> Result<()> {
    conn.execute(
        "UPDATE tracked_sources SET project = ?2 WHERE project = ?1",
        params![old, new],
    )?;
    Ok(())
}

// --- taking in a reading ---

/// What is said of a reading beside the list itself.
#[derive(Clone, Debug)]
pub struct ReadingOf {
    /// The source's word for what was read, asked for before it was: a change made meanwhile is read again.
    pub version: Option<String>,
    /// The person's region writes the month first ([`columns::days`]).
    pub month_first: bool,
    pub now: DateTime<Utc>,
}

/// Bring a list's milestones up to date with what it says now.
pub fn take(conn: &mut Connection, id: i64, list: &List, reading: &ReadingOf) -> Result<Taken> {
    let tx = conn.transaction()?;
    let taken = take_in(&tx, id, list, reading)?;
    tx.commit()?;
    Ok(taken.taken)
}

/// Note that a list couldn't be read. What was read before stays.
pub fn failed(conn: &Connection, id: i64, why: &str) -> Result<()> {
    conn.execute(
        "UPDATE tracked_sources SET error = ?2 WHERE id = ?1",
        params![id, why],
    )?;
    Ok(())
}

/// What a row says of its milestone.
#[derive(Clone, Debug, Default, PartialEq)]
struct Says {
    title: String,
    /// One of `milestones::STATUSES`. `None` without a status column, as the next two without theirs.
    status: Option<String>,
    due: Option<String>,
    /// The cell, as it is there.
    project: Option<String>,
}

/// A row as the last reading left it.
struct Known {
    external_id: String,
    marks: Vec<String>,
    says: Says,
    /// It has had a milestone. Without one now, the person removed it.
    made: bool,
}

struct TakenIn {
    taken: Taken,
    /// How many rows had no more room.
    left_out: Option<usize>,
}

fn take_in(tx: &Connection, id: i64, list: &List, reading: &ReadingOf) -> Result<TakenIn> {
    let source: Option<(String, String, String, String)> = tx
        .query_row(
            "SELECT source_type, project, mapping, columns FROM tracked_sources WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    // Stopped while it was being read.
    let Some((source_type, project, mapping, columns)) = source else {
        return Ok(TakenIn {
            taken: Taken::default(),
            left_out: None,
        });
    };
    let mapping: Mapping = read_back(&mapping)?;
    let columns: Vec<String> = read_back(&columns)?;
    let (title, now) = said(list, &mapping, reading.month_first)?;
    let known = known(tx, id)?;
    let found = find(&known, &columns, &now, list, title);
    let mut named: HashMap<&str, Option<String>> = HashMap::new();
    for own in now.iter().filter_map(|r| r.says.project.as_deref()) {
        if !named.contains_key(own) {
            named.insert(own, known_project(tx, own)?);
        }
    }
    let goes_to = |says: &Says| {
        let own = says.project.as_deref().and_then(|p| named.get(p)?.clone());
        own.unwrap_or_else(|| project.clone())
    };

    let mut taken = Taken::default();
    let mut touched: HashMap<String, i64> = HashMap::new();
    let mut live = 0;
    let mut left_out = 0;
    let mut here = Vec::with_capacity(now.len());
    for (row, was) in now.iter().zip(&found) {
        let was = was.map(|i| &known[i]);
        let external_id = match (was, &row.id) {
            (Some(was), _) => was.external_id.clone(),
            (None, Some(own)) => own.clone(),
            (None, None) => uuid::Uuid::new_v4().simple().to_string(),
        };
        let has = milestones::external(tx, &source_type, &external_id)?;
        let mut made = was.is_some_and(|w| w.made);
        match (was, has) {
            (Some(was), Some(milestone)) => {
                live += 1;
                if update(tx, &source_type, was, row, milestone, goes_to(&row.says))? {
                    taken.changed += 1;
                    let at = milestones::project_of(tx, milestone)?;
                    touched.insert(at.unwrap_or_default(), milestone);
                }
            }
            // Removed in PM, or done since before PM first saw it: neither becomes a milestone.
            _ if made => {}
            _ if row.says.status.as_deref() == Some(milestones::STATUS_DONE) => {}
            _ if live + 1 > ROWS_MOST => left_out += 1,
            _ => {
                let to = goes_to(&row.says);
                let milestone = milestones::upsert_external(
                    tx,
                    &to,
                    &source_type,
                    &external_id,
                    &row.says.title,
                    row.says.due.clone(),
                    row.says.status.as_deref(),
                )?;
                touched.insert(to, milestone);
                taken.made += 1;
                live += 1;
                made = true;
            }
        }
        here.push((external_id, made));
    }

    let still: BTreeSet<usize> = found.iter().flatten().copied().collect();
    let gone = known.iter().enumerate().filter(|(i, _)| !still.contains(i));
    let mut kept = Vec::new();
    for (_, row) in gone {
        if !list.complete {
            kept.push(row);
            continue;
        }
        let Some(milestone) = milestones::external(tx, &source_type, &row.external_id)? else {
            continue;
        };
        // What is finished needs no answer: it stays in PM as it was.
        let done = milestones::stored(tx, milestone)?
            .is_some_and(|m| m.status.as_deref() == Some(milestones::STATUS_DONE));
        if done {
            milestones::let_go_of_external(tx, milestone)?;
        } else {
            kept.push(row);
        }
    }

    write(tx, id, list, &now, &here, &kept, reading.now)?;
    if list.complete {
        taken.gone = kept.len();
    }
    let left_out = (left_out > 0).then_some(left_out);
    tx.execute(
        "UPDATE tracked_sources SET columns = ?2, version = ?3, read_at = ?4, error = ?5 WHERE id = ?1",
        params![
            id,
            written(&list.columns)?,
            reading.version,
            stamp(reading.now),
            left_out.map(|_| format!(
                "PM tracks at most {ROWS_MOST} rows at a time, so some new rows aren't here."
            ))
        ],
    )?;
    for (project, milestone) in &touched {
        projects::touch(tx, project)?;
        let kind = project_activity::Kind::Milestone;
        project_activity::record(tx, project, kind, Some(*milestone));
    }
    Ok(TakenIn { taken, left_out })
}

/// Give a milestone what its row changed since the last reading, and nothing else. Whether it did.
fn update(
    tx: &Connection,
    source_type: &str,
    was: &Known,
    row: &Now,
    milestone: i64,
    goes_to: String,
) -> Result<bool> {
    let (before, now) = (&was.says, &row.says);
    if before == now {
        return Ok(false);
    }
    let Some(here) = milestones::stored(tx, milestone)? else {
        return Ok(false);
    };
    let status = now
        .status
        .as_deref()
        .filter(|_| now.status != before.status);
    let label = if now.title == before.title {
        &here.label
    } else {
        &now.title
    };
    let due = if now.due == before.due {
        here.due_date.clone()
    } else {
        now.due.clone()
    };
    let project = if now.project == before.project {
        here.project.clone()
    } else {
        goes_to
    };
    if *label == here.label
        && due == here.due_date
        && project == here.project
        && (status.is_none() || status == here.status.as_deref())
    {
        return Ok(false);
    }
    milestones::upsert_external(
        tx,
        &project,
        source_type,
        &was.external_id,
        label,
        due,
        status,
    )?;
    // As an edit of the person's does (`milestones::ops::set_status`): a finished thing that is open again
    // may remind again.
    if status.is_some_and(|s| s != milestones::STATUS_DONE) {
        flags::reopen_milestone(tx, milestone)?;
    }
    Ok(true)
}

/// A row of the list now.
struct Now {
    id: Option<String>,
    marks: Vec<String>,
    says: Says,
}

/// The rows that have a title, and the title's column.
fn said(list: &List, mapping: &Mapping, month_first: bool) -> Result<(usize, Vec<Now>)> {
    let place = |name: &String| {
        let at = list.columns.iter().position(|c| c.trim() == name.trim());
        at.ok_or_else(|| {
            Error::Other(format!(
                "The column “{name}” isn't in the list any more. Choose its columns again."
            ))
        })
    };
    let title = place(&mapping.title)?;
    let status = mapping.status.as_ref().map(place).transpose()?;
    let date = mapping.date.as_ref().map(place).transpose()?;
    let project = mapping.project.as_ref().map(place).transpose()?;
    let days = date.map(|at| columns::days(list.rows.iter().map(|r| r.cell(at)), month_first));
    let rows = list.rows.iter().enumerate().filter_map(|(i, row)| {
        let name = plain(row.cell(title), milestones::MOD_LABEL_MAX);
        (!name.is_empty()).then(|| Now {
            id: row.id.clone(),
            marks: (0..list.columns.len())
                .map(|at| mark(row.cell(at)))
                .collect(),
            says: Says {
                title: name,
                status: status.map(|at| mapping.progress_of(row.cell(at)).to_string()),
                due: days.as_ref().and_then(|d| d[i].clone()),
                project: project.map(|at| plain(row.cell(at), NAME_CHARS)),
            },
        })
    });
    Ok((title, rows.collect()))
}

/// Which of the rows PM knows each row now is.
fn find(
    known: &[Known],
    before: &[String],
    now: &[Now],
    list: &List,
    title: usize,
) -> Vec<Option<usize>> {
    if now.iter().any(|r| r.id.is_some()) {
        let by_id: HashMap<&str, usize> = known
            .iter()
            .enumerate()
            .map(|(i, k)| (k.external_id.as_str(), i))
            .collect();
        let of = |r: &Now| by_id.get(r.id.as_deref()?).copied();
        return now.iter().map(of).collect();
    }
    let shared = shared_columns(before, &list.columns);
    let Some(title) = shared.iter().position(|(_, now)| *now == title) else {
        return vec![None; now.len()];
    };
    let pick = |marks: &[String], at: usize| marks.get(at).cloned().unwrap_or_default();
    let then: Vec<Vec<String>> = known
        .iter()
        .map(|k| shared.iter().map(|(b, _)| pick(&k.marks, *b)).collect())
        .collect();
    let these: Vec<Vec<String>> = now
        .iter()
        .map(|r| shared.iter().map(|(_, n)| pick(&r.marks, *n)).collect())
        .collect();
    same_rows(&then, &these, title)
}

/// The project a list means by a name. PM makes none from what a list says, and the inbox isn't one.
fn known_project(conn: &Connection, name: &str) -> Result<Option<String>> {
    let found = tasks::find_existing_project(conn, name)?;
    Ok(found.filter(|p| !event_projects::is_inbox(p)))
}

/// The rows PM knows, in the list's order, and after them the ones that went.
fn known(conn: &Connection, id: i64) -> Result<Vec<Known>> {
    let mut stmt = conn.prepare(
        "SELECT external_id, marks, title, status, due, project, made FROM tracked_rows \
          WHERE source_id = ?1 ORDER BY gone_at IS NOT NULL, place, external_id",
    )?;
    let rows = stmt.query_map([id], |r| {
        let marks: String = r.get(1)?;
        Ok(Known {
            external_id: r.get(0)?,
            marks: marks.split(' ').map(str::to_string).collect(),
            says: Says {
                title: r.get(2)?,
                status: r.get(3)?,
                due: r.get(4)?,
                project: r.get(5)?,
            },
            made: r.get(6)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Keep the list as it is now: its rows, and the ones that went but still have a milestone (`kept`).
fn write(
    tx: &Connection,
    id: i64,
    list: &List,
    now: &[Now],
    here: &[(String, bool)],
    kept: &[&Known],
    at: DateTime<Utc>,
) -> Result<()> {
    let staying: BTreeSet<&str> = kept.iter().map(|k| k.external_id.as_str()).collect();
    let all: Vec<String> = known(tx, id)?.into_iter().map(|k| k.external_id).collect();
    let mut delete =
        tx.prepare("DELETE FROM tracked_rows WHERE source_id = ?1 AND external_id = ?2")?;
    for gone in all.iter().filter(|e| !staying.contains(e.as_str())) {
        delete.execute(params![id, gone])?;
    }
    if list.complete {
        tx.execute(
            "UPDATE tracked_rows SET gone_at = COALESCE(gone_at, ?2) WHERE source_id = ?1",
            params![id, stamp(at)],
        )?;
    }
    let mut insert = tx.prepare(
        "INSERT INTO tracked_rows(source_id, external_id, place, marks, title, status, due, project, made) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )?;
    for (place, (row, (external_id, made))) in now.iter().zip(here).enumerate() {
        let says = &row.says;
        insert.execute(params![
            id,
            external_id,
            i64::try_from(place).unwrap_or(i64::MAX),
            row.marks.join(" "),
            says.title,
            says.status,
            says.due,
            says.project,
            made
        ])?;
    }
    Ok(())
}

// --- when to read ---

/// A list to read now.
#[derive(Clone, Debug, PartialEq)]
pub struct Wanted {
    pub id: i64,
    pub document: i64,
    pub part: String,
    pub columns: Vec<String>,
    /// What PM's last sync said of the document.
    pub version: Option<String>,
}

/// The sheets to read: those a sync found changed since the last reading. Nobody is asked here, so this is no
/// second look at the source. A failed one is tried again later. `of`: this one, in any case.
pub fn due(conn: &Connection, now: DateTime<Utc>, of: Option<i64>) -> Result<Vec<Wanted>> {
    let mut stmt = conn.prepare(
        "SELECT id, source_id, part, columns, version, read_at, tried_at, error IS NOT NULL AND \
                COALESCE(tried_at > read_at, 1) \
           FROM tracked_sources WHERE source_type = ?1 AND (?2 IS NULL OR id = ?2) \
          ORDER BY tried_at IS NOT NULL, tried_at, id",
    )?;
    struct Left {
        id: i64,
        key: String,
        part: String,
        columns: String,
        version: Option<String>,
        read: bool,
        tried_at: Option<String>,
        failed: bool,
    }
    let left: Vec<Left> = stmt
        .query_map(params![SHEETS, of], |r| {
            Ok(Left {
                id: r.get(0)?,
                key: r.get(1)?,
                part: r.get(2)?,
                columns: r.get(3)?,
                version: r.get(4)?,
                read: r.get::<_, Option<String>>(5)?.is_some(),
                tried_at: r.get(6)?,
                failed: r.get(7)?,
            })
        })?
        .collect::<std::result::Result<_, _>>()?;
    let mut wanted = Vec::new();
    for one in left {
        // A document that left PM: its milestones stay as they are, and it is followed again once it is back.
        let Some(row) = source::row(conn, &one.key)? else {
            continue;
        };
        let tried_at = instant(one.tried_at);
        let time = of.is_some()
            || if one.failed {
                waited(tried_at, now)
            } else if row.pointer.is_none() {
                waited_long(tried_at, now)
            } else {
                (!one.read || one.version != row.pointer) && waited_for_news(tried_at, now)
            };
        if time {
            wanted.push(Wanted {
                id: one.id,
                document: row.id,
                part: one.part,
                columns: read_back(&one.columns)?,
                version: row.pointer,
            });
        }
    }
    Ok(wanted)
}

/// Note that a list is being read, so that a reading that never ends isn't begun again at once.
pub fn trying(conn: &Connection, id: i64, now: DateTime<Utc>) -> Result<()> {
    conn.execute(
        "UPDATE tracked_sources SET tried_at = ?2 WHERE id = ?1",
        params![id, stamp(now)],
    )?;
    Ok(())
}

// --- what the screen shows ---

/// A list PM follows, for the page of a project.
#[derive(Clone, Debug, Serialize)]
pub struct Shown {
    pub id: i64,
    pub name: String,
    pub part: String,
    pub project: String,
    /// The sheet as a document in PM, while it is there.
    pub document: Option<i64>,
    pub read_at: Option<String>,
    pub error: Option<String>,
    pub rows: Vec<ShownRow>,
}

/// One of its milestones in that project.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ShownRow {
    pub milestone: i64,
    pub gone: bool,
    /// What the row says, where the milestone says something else: the person changed it in PM.
    pub status: Option<String>,
    pub due: Option<String>,
}

/// The lists whose rows belong to `project`, or some of them.
pub fn shown(conn: &Connection, project: &str) -> Result<Vec<Shown>> {
    let mut rows_of = conn.prepare(
        "SELECT m.id, r.gone_at IS NOT NULL, \
                CASE WHEN r.status IS NOT m.status THEN r.status END, \
                CASE WHEN r.due IS NOT substr(m.due_date, 1, 10) THEN r.due END \
           FROM tracked_rows r JOIN tracked_sources s ON s.id = r.source_id \
           JOIN project_milestones m ON m.source_type = s.source_type AND m.external_id = r.external_id \
          WHERE s.id = ?1 AND m.project_name = ?2 ORDER BY r.place",
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, name, part, project, source_type, source_id, read_at, error \
           FROM tracked_sources ORDER BY name COLLATE NOCASE, part, id",
    )?;
    let sources: Vec<(Shown, String, String)> = stmt
        .query_map([], |r| {
            let shown = Shown {
                id: r.get(0)?,
                name: r.get(1)?,
                part: r.get(2)?,
                project: r.get(3)?,
                document: None,
                read_at: r.get(6)?,
                error: r.get(7)?,
                rows: Vec::new(),
            };
            Ok((shown, r.get(4)?, r.get(5)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    let mut all = Vec::new();
    for (mut one, source_type, key) in sources {
        one.rows = rows_of
            .query_map(params![one.id, project], |r| {
                Ok(ShownRow {
                    milestone: r.get(0)?,
                    gone: r.get(1)?,
                    status: r.get(2)?,
                    due: r.get(3)?,
                })
            })?
            .collect::<std::result::Result<_, _>>()?;
        if one.project != project && one.rows.is_empty() {
            continue;
        }
        if source_type == SHEETS {
            one.document = source::row(conn, &key)?.map(|r| r.id);
        }
        all.push(one);
    }
    Ok(all)
}

/// Whether PM follows a list of this source, in any of its parts.
pub fn follows(conn: &Connection, source_type: &str, source_id: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM tracked_sources WHERE source_type = ?1 AND source_id = ?2)",
        [source_type, source_id],
        |r| r.get(0),
    )?)
}

/// What was chosen for a list, if PM follows it.
pub fn chosen(conn: &Connection, place: &Place) -> Result<Option<sheets::Chosen>> {
    let found: Option<(i64, String, String)> = conn
        .query_row(
            "SELECT id, project, mapping FROM tracked_sources \
              WHERE source_type = ?1 AND source_id = ?2 AND part = ?3",
            params![place.source_type, place.source_id, place.part],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    found
        .map(|(id, project, mapping)| {
            Ok(sheets::Chosen {
                id,
                project,
                mapping: read_back(&mapping)?,
            })
        })
        .transpose()
}
