// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The health tables (`health_sources`, `health_days`, `health_records`), and the only code that touches them.
//!
//! [`take`] is the one way in, for Google Health, a file and the phone's Health Connect alike. It may be
//! handed the same batch any number of times.

use std::collections::{BTreeMap, HashSet};

use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::together::{self, Session};
use super::{Batch, Days, Figure, Kind, Record, What};
use crate::error::{Error, Result};

/// Where something came from. The order is the one [`together`] believes them in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    /// A Google account's Google Health.
    Google,
    /// Android's own collection, on the phone.
    HealthConnect,
    /// The files below, each of them the person's own export.
    Whoop,
    Strava,
    GoogleExport,
    /// Moods and nothing else ([`super::moods`]).
    Daylio,
    /// The moods somebody enters in PM itself ([`super::diary`]).
    Pm,
}

impl SourceKind {
    const ALL: [SourceKind; 7] = [
        SourceKind::Google,
        SourceKind::HealthConnect,
        SourceKind::Whoop,
        SourceKind::Strava,
        SourceKind::GoogleExport,
        SourceKind::Daylio,
        SourceKind::Pm,
    ];

    pub fn key(self) -> &'static str {
        match self {
            SourceKind::Google => "google",
            SourceKind::HealthConnect => "health_connect",
            SourceKind::Whoop => "whoop",
            SourceKind::Strava => "strava",
            SourceKind::GoogleExport => "google_export",
            SourceKind::Daylio => "daylio",
            SourceKind::Pm => "pm",
        }
    }

    pub fn from_key(key: &str) -> Option<SourceKind> {
        SourceKind::ALL.into_iter().find(|k| k.key() == key)
    }

    /// Whether it came from a file the person chose, and not from an account or the phone.
    pub fn is_file(self) -> bool {
        matches!(
            self,
            SourceKind::Whoop | SourceKind::Strava | SourceKind::GoogleExport | SourceKind::Daylio
        )
    }

    /// Whether what it gives are moods, which go their own way.
    pub fn is_moods(self) -> bool {
        matches!(self, SourceKind::Daylio | SourceKind::Pm)
    }
}

/// One source: a kind, and for Google the account.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Source {
    pub kind: SourceKind,
    pub id: String,
}

impl Source {
    pub fn google(email: &str) -> Source {
        Source {
            kind: SourceKind::Google,
            id: format!("google:{}", email.trim().to_lowercase()),
        }
    }

    /// A source there is one of.
    pub fn only(kind: SourceKind) -> Source {
        Source {
            kind,
            id: kind.key().to_string(),
        }
    }

    pub(super) fn from_row(id: String, kind: &str) -> Option<Source> {
        let kind = SourceKind::from_key(kind)?;
        Some(Source { kind, id })
    }
}

/// What a batch did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Taken {
    /// Sleeps, workouts and moods PM didn't have from this source, and those that were different.
    pub new: usize,
    pub changed: usize,
    pub gone: usize,
    /// Days with a figure that is new or different.
    pub days: usize,
    /// What couldn't be true and was left out.
    pub left_out: usize,
}

impl Taken {
    #[allow(dead_code)] // the phone's Health Connect asks, and the tests
    pub fn is_nothing(&self) -> bool {
        self.new + self.changed + self.gone + self.days == 0
    }
}

/// Keep what `source` says by itself. PM's own callers have more to write in the same step: [`take_in`].
#[cfg(test)]
pub fn take(conn: &Connection, source: &Source, batch: &Batch, now: i64) -> Result<Taken> {
    let tx = conn.unchecked_transaction()?;
    let taken = take_in(&tx, source, batch, now)?;
    tx.commit()?;
    Ok(taken)
}

/// Keep what `source` says, inside the caller's transaction: all of it or, when something fails, nothing.
pub fn take_in(
    tx: &rusqlite::Transaction<'_>,
    source: &Source,
    batch: &Batch,
    now: i64,
) -> Result<Taken> {
    met(tx, source, now)?;
    let mut taken = Taken::default();
    for (kind, days) in &batch.whole_kinds {
        let named: HashSet<&str> = batch.records.iter().map(|r| r.id.as_str()).collect();
        for held in refs_in(tx, source, *kind, *days)? {
            if !named.contains(held.as_str()) {
                taken.gone += remove(tx, source, &held)?;
            }
        }
    }
    for id in &batch.gone {
        taken.gone += remove(tx, source, id)?;
    }
    for record in &batch.records {
        match put(tx, source, record)? {
            Put::New => taken.new += 1,
            Put::Changed => taken.changed += 1,
            Put::Same => {}
            Put::Impossible => taken.left_out += 1,
        }
    }
    let mut days = HashSet::new();
    for (figure, whole) in &batch.whole_figures {
        let named: HashSet<NaiveDate> = batch
            .days
            .iter()
            .filter(|d| d.figure == *figure && d.value.is_some())
            .map(|d| d.day)
            .collect();
        for day in figure_days_in(tx, source, *figure, *whole)? {
            if !named.contains(&day) {
                forget_figure(tx, source, *figure, day)?;
                days.insert(day);
            }
        }
    }
    for d in &batch.days {
        match d.value {
            Some(value) if d.figure.is_possible(value) => {
                let rows = tx.execute(
                    "INSERT INTO health_days(source, figure, day, value) VALUES (?1, ?2, ?3, ?4) \
                     ON CONFLICT(source, figure, day) DO UPDATE SET value = excluded.value \
                     WHERE value <> excluded.value",
                    params![source.id, d.figure.key(), d.day.to_string(), value],
                )?;
                if rows > 0 {
                    days.insert(d.day);
                }
            }
            Some(_) => taken.left_out += 1,
            None => {
                if forget_figure(tx, source, d.figure, d.day)? > 0 {
                    days.insert(d.day);
                }
            }
        }
    }
    taken.days = days.len();
    Ok(taken)
}

/// Something was taken from `source` just now.
pub(super) fn met(conn: &Connection, source: &Source, now: i64) -> Result<()> {
    conn.execute(
        "INSERT INTO health_sources(id, kind, read_at) VALUES (?1, ?2, ?3) \
         ON CONFLICT(id) DO UPDATE SET read_at = excluded.read_at",
        params![source.id, source.kind.key(), now],
    )?;
    Ok(())
}

enum Put {
    New,
    Changed,
    Same,
    Impossible,
}

fn put(conn: &Connection, source: &Source, record: &Record) -> Result<Put> {
    let Some(day) = record.day().filter(|_| record.is_possible()) else {
        return Ok(Put::Impossible);
    };
    let there = conn
        .query_row(
            "SELECT changed, starts, ends, offset, app, what FROM health_records \
             WHERE source = ?1 AND ref = ?2",
            params![source.id, record.id],
            |r| {
                Ok((
                    r.get::<_, Option<i64>>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i32>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, String>(5)?,
                ))
            },
        )
        .optional()?;
    let what = serde_json::to_string(&record.what).map_err(|e| Error::Other(e.to_string()))?;
    if let Some((changed, start, end, offset, app, held)) = &there {
        let older = matches!((record.changed, changed), (Some(new), Some(old)) if new < *old);
        let same = (*start, *end, *offset) == (record.start, record.end, record.offset)
            && *app == record.app
            && *held == what;
        if older || same {
            return Ok(Put::Same);
        }
    }
    conn.execute(
        "INSERT INTO health_records(source, ref, kind, day, starts, ends, offset, app, changed, what) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) \
         ON CONFLICT(source, ref) DO UPDATE SET kind = excluded.kind, day = excluded.day, \
             starts = excluded.starts, ends = excluded.ends, offset = excluded.offset, \
             app = excluded.app, changed = excluded.changed, what = excluded.what",
        params![
            source.id,
            record.id,
            record.what.kind().key(),
            day.to_string(),
            record.start,
            record.end,
            record.offset,
            record.app,
            record.changed,
            what
        ],
    )?;
    Ok(match there {
        Some(_) => Put::Changed,
        None => Put::New,
    })
}

fn remove(conn: &Connection, source: &Source, id: &str) -> Result<usize> {
    Ok(conn.execute(
        "DELETE FROM health_records WHERE source = ?1 AND ref = ?2",
        params![source.id, id],
    )?)
}

fn refs_in(conn: &Connection, source: &Source, kind: Kind, days: Days) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT ref FROM health_records WHERE source = ?1 AND kind = ?2 AND day >= ?3 AND day < ?4",
    )?;
    let rows = stmt.query_map(
        params![
            source.id,
            kind.key(),
            days.from.to_string(),
            days.to.to_string()
        ],
        |r| r.get(0),
    )?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn figure_days_in(
    conn: &Connection,
    source: &Source,
    figure: Figure,
    days: Days,
) -> Result<Vec<NaiveDate>> {
    let mut stmt = conn.prepare(
        "SELECT day FROM health_days WHERE source = ?1 AND figure = ?2 AND day >= ?3 AND day < ?4",
    )?;
    let rows = stmt.query_map(
        params![
            source.id,
            figure.key(),
            days.from.to_string(),
            days.to.to_string()
        ],
        |r| r.get::<_, String>(0),
    )?;
    let mut all = Vec::new();
    for day in rows {
        all.extend(day?.parse::<NaiveDate>().ok());
    }
    Ok(all)
}

fn forget_figure(
    conn: &Connection,
    source: &Source,
    figure: Figure,
    day: NaiveDate,
) -> Result<usize> {
    Ok(conn.execute(
        "DELETE FROM health_days WHERE source = ?1 AND figure = ?2 AND day = ?3",
        params![source.id, figure.key(), day.to_string()],
    )?)
}

/// Everything a source gave PM, gone. What another source says of the same days stays.
pub fn forget(conn: &Connection, source: &Source) -> Result<()> {
    conn.execute("DELETE FROM health_sources WHERE id = ?1", [&source.id])?;
    Ok(())
}

// --- reading ---------------------------------------------------------------------------------------------

/// How much there is of a source, for Settings.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Held {
    pub kind: SourceKind,
    #[serde(skip)]
    pub source: String,
    /// Unix seconds.
    pub read_at: Option<i64>,
    pub sleeps: i64,
    pub workouts: i64,
    /// Days with a figure.
    pub days: i64,
    /// Entries of a mood.
    pub moods: i64,
    /// The first and the last day there is anything of.
    pub first: Option<String>,
    pub last: Option<String>,
}

pub fn held(conn: &Connection) -> Result<Vec<Held>> {
    let mut stmt = conn.prepare("SELECT id, kind, read_at FROM health_sources ORDER BY id")?;
    let sources = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<i64>>(2)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut all = Vec::new();
    for (id, kind, read_at) in sources {
        // A kind from a newer PM: nothing here can say what it is.
        let Some(source) = Source::from_row(id, &kind) else {
            continue;
        };
        let (sleeps, workouts, r_first, r_last) = conn.query_row(
            "SELECT count(*) FILTER (WHERE kind = 'sleep'), count(*) FILTER (WHERE kind = 'workout'), \
                    min(day), max(day) FROM health_records WHERE source = ?1",
            [&source.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        let (days, d_first, d_last) = conn.query_row(
            "SELECT count(DISTINCT day), min(day), max(day) FROM health_days WHERE source = ?1",
            [&source.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let (moods, m_first, m_last) = super::moods::count(conn, &source.id)?;
        let firsts: [Option<String>; 3] = [r_first, d_first, m_first];
        let lasts: [Option<String>; 3] = [r_last, d_last, m_last];
        all.push(Held {
            kind: source.kind,
            source: source.id,
            read_at,
            sleeps,
            workouts,
            days,
            moods,
            first: firsts.into_iter().flatten().min(),
            last: lasts.into_iter().flatten().max(),
        });
    }
    Ok(all)
}

/// Whether PM has any health data at all.
#[cfg(test)]
pub fn is_empty(conn: &Connection) -> Result<bool> {
    let any: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM health_days) OR EXISTS(SELECT 1 FROM health_records)",
        [],
        |r| r.get(0),
    )?;
    Ok(!any)
}

/// One day's figures, each from one source.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Day {
    pub day: NaiveDate,
    pub figures: BTreeMap<Figure, f64>,
}

/// The figures of `days`, oldest first. Days without one are left out.
pub fn days(conn: &Connection, days: Days) -> Result<Vec<Day>> {
    let mut stmt = conn.prepare(
        "SELECT d.day, d.figure, s.kind, d.source, d.value FROM health_days d \
           JOIN health_sources s ON s.id = d.source WHERE d.day >= ?1 AND d.day < ?2 ORDER BY d.day",
    )?;
    let rows = stmt.query_map(params![days.from.to_string(), days.to.to_string()], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, f64>(4)?,
        ))
    })?;
    let mut said: BTreeMap<NaiveDate, BTreeMap<Figure, Vec<(Source, f64)>>> = BTreeMap::new();
    for row in rows {
        let (day, figure, kind, source, value) = row?;
        let (Ok(day), Some(figure), Some(source)) = (
            day.parse(),
            Figure::from_key(&figure),
            Source::from_row(source, &kind),
        ) else {
            continue;
        };
        said.entry(day)
            .or_default()
            .entry(figure)
            .or_default()
            .push((source, value));
    }
    Ok(said
        .into_iter()
        .map(|(day, figures)| Day {
            day,
            figures: figures
                .into_iter()
                .filter_map(|(figure, said)| Some((figure, together::one_figure(figure, &said)?)))
                .collect(),
        })
        .collect())
}

/// The sleeps and workouts of `days`, newest first, each once however many sources have it.
pub fn sessions(conn: &Connection, days: Days, kind: Option<Kind>) -> Result<Vec<Session>> {
    // A day on either side: a night that one source counts for the day before still finds its other half.
    let wide = |day: NaiveDate, by: i64| {
        day.checked_add_signed(chrono::TimeDelta::days(by))
            .unwrap_or(day)
            .to_string()
    };
    let mut stmt = conn.prepare(
        "SELECT r.source, s.kind, r.ref, r.starts, r.ends, r.offset, r.app, r.changed, r.what \
           FROM health_records r JOIN health_sources s ON s.id = r.source \
          WHERE r.day >= ?1 AND r.day < ?2 AND (?3 IS NULL OR r.kind = ?3)",
    )?;
    let rows = stmt.query_map(
        params![wide(days.from, -1), wide(days.to, 1), kind.map(Kind::key)],
        |r| {
            Ok((
                (r.get::<_, String>(0)?, r.get::<_, String>(1)?),
                r.get::<_, String>(8)?,
                Record {
                    id: r.get(2)?,
                    start: r.get(3)?,
                    end: r.get(4)?,
                    offset: r.get(5)?,
                    app: r.get(6)?,
                    changed: r.get(7)?,
                    what: What::Sleep(super::Sleep::default()),
                },
            ))
        },
    )?;
    let mut all = Vec::new();
    for row in rows {
        let ((source, kind), what, record) = row?;
        let (Some(source), Ok(what)) =
            (Source::from_row(source, &kind), serde_json::from_str(&what))
        else {
            continue;
        };
        all.push((source, Record { what, ..record }));
    }
    let mut sessions = together::fold(all);
    sessions.retain(|s| (days.from..days.to).contains(&s.day));
    Ok(sessions)
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
