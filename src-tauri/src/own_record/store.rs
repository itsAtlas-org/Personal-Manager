// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own record in the store: `record_runs` and `record_events` (v96), and `record_days`, what is left of an
//! event after [`KEPT_DAYS`]. A store can be shared by several computers and accounts, so every row belongs to
//! one installation, and is only ever read and deleted by that one. None of it is in a backup or an export
//! (`backup::strip`).

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::{last_run, Entry, Kind};
use crate::error::Result;

/// How long events are kept one by one. After that only what each day came to.
pub(crate) const KEPT_DAYS: i64 = 90;
const DAY: i64 = 86_400;
/// The same thing again within this many seconds is the same row, counted.
const SAME_WITHIN: i64 = 600;
/// More than this many rows and the oldest are summed up early, whatever goes wrong in a loop.
const EVENTS_MOST: i64 = 50_000;

/// Write a run and what happened in it. `cut` is the run before, when it stopped without closing: it may never
/// have reached the store itself.
pub(crate) fn write(
    conn: &Connection,
    install: &str,
    run: &last_run::Run,
    ready_ms: Option<i64>,
    cut: Option<&last_run::Run>,
    entries: &[Entry],
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    if let Some(cut) = cut {
        let id = run_row(&tx, install, cut)?;
        for panic in &cut.panics {
            // In the store already, if there was time to write it down.
            let there: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM record_events WHERE run = ?1 AND kind = ?2 AND place = ?3)",
                params![id, Kind::Panic.as_str(), panic.place],
                |r| r.get(0),
            )?;
            if !there {
                let entry = Entry {
                    kind: Kind::Panic,
                    what: "panic".into(),
                    place: panic.place.clone(),
                    screen: String::new(),
                    words: String::new(),
                    at: panic.at,
                    ms: 0,
                };
                add(&tx, id, &entry)?;
            }
        }
    }
    let id = run_row(&tx, install, run)?;
    // One run of PM at a time for each installation, so any other that is still open was cut off.
    tx.execute(
        "UPDATE record_runs SET ending = 'cut' WHERE install = ?1 AND ending = 'open' AND id <> ?2",
        params![install, id],
    )?;
    if let Some(ms) = ready_ms {
        tx.execute(
            "UPDATE record_runs SET ready_ms = ?2 WHERE id = ?1 AND ready_ms IS NULL",
            params![id, ms],
        )?;
    }
    for entry in entries {
        add(&tx, id, entry)?;
    }
    tx.commit()?;
    Ok(())
}

fn run_row(conn: &Connection, install: &str, run: &last_run::Run) -> Result<i64> {
    conn.execute(
        "INSERT INTO record_runs(install, token, began, version, system) VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(token) DO NOTHING",
        params![install, run.token, run.began, run.version, run.system],
    )?;
    Ok(conn.query_row(
        "SELECT id FROM record_runs WHERE token = ?1",
        [&run.token],
        |r| r.get(0),
    )?)
}

fn add(conn: &Connection, run: i64, e: &Entry) -> Result<()> {
    let same: Option<i64> = conn
        .query_row(
            "SELECT id FROM record_events \
              WHERE run = ?1 AND kind = ?2 AND what = ?3 AND place = ?4 AND screen = ?5 AND last_at >= ?6 \
              ORDER BY id DESC LIMIT 1",
            params![run, e.kind.as_str(), e.what, e.place, e.screen, e.at - SAME_WITHIN],
            |r| r.get(0),
        )
        .optional()?;
    match same {
        Some(id) => conn.execute(
            "UPDATE record_events SET times = times + 1, last_at = MAX(last_at, ?2), words = ?3, \
                    total_ms = total_ms + ?4, worst_ms = MAX(worst_ms, ?4) WHERE id = ?1",
            params![id, e.at, e.words, e.ms],
        )?,
        None => conn.execute(
            "INSERT INTO record_events(run, kind, what, place, screen, words, first_at, last_at, times, total_ms, \
                                       worst_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, 1, ?8, ?8)",
            params![run, e.kind.as_str(), e.what, e.place, e.screen, e.words, e.at, e.ms],
        )?,
    };
    Ok(())
}

pub(super) fn ended(conn: &Connection, token: &str, at: i64) -> Result<()> {
    conn.execute(
        "UPDATE record_runs SET ending = 'closed', ended = ?2 WHERE token = ?1",
        params![token, at],
    )?;
    Ok(())
}

/// Sum up what is older than [`KEPT_DAYS`], by the day, and let its words go.
pub(super) fn tidy(conn: &Connection, now: i64) -> Result<()> {
    let before = now - KEPT_DAYS * DAY;
    let tx = conn.unchecked_transaction()?;
    let too_many: Option<i64> = tx
        .query_row(
            "SELECT id FROM record_events ORDER BY id DESC LIMIT 1 OFFSET ?1",
            [EVENTS_MOST],
            |r| r.get(0),
        )
        .optional()?;
    let old = params![before, too_many.unwrap_or(0)];
    tx.execute(
        "INSERT INTO record_days(install, day, kind, what, place, times, total_ms, worst_ms) \
         SELECT r.install, e.last_at / 86400, e.kind, e.what, e.place, SUM(e.times), SUM(e.total_ms), \
                MAX(e.worst_ms) \
           FROM record_events e JOIN record_runs r ON r.id = e.run \
          WHERE e.last_at < ?1 OR e.id <= ?2 GROUP BY 1, 2, 3, 4, 5 \
         ON CONFLICT(install, day, kind, what, place) DO UPDATE SET \
                times = times + excluded.times, total_ms = total_ms + excluded.total_ms, \
                worst_ms = MAX(worst_ms, excluded.worst_ms)",
        old,
    )?;
    tx.execute(
        "DELETE FROM record_events WHERE last_at < ?1 OR id <= ?2",
        old,
    )?;
    tx.execute(
        "DELETE FROM record_runs WHERE began < ?1 AND ending <> 'open' \
            AND NOT EXISTS (SELECT 1 FROM record_events e WHERE e.run = record_runs.id)",
        [before],
    )?;
    tx.commit()?;
    Ok(())
}

pub(super) fn delete(conn: &Connection, install: &str) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM record_events WHERE run IN (SELECT id FROM record_runs WHERE install = ?1)",
        [install],
    )?;
    tx.execute("DELETE FROM record_runs WHERE install = ?1", [install])?;
    tx.execute("DELETE FROM record_days WHERE install = ?1", [install])?;
    tx.commit()?;
    Ok(())
}

/// What the Settings page says about the record.
#[derive(Debug, Default, PartialEq, Serialize)]
pub(crate) struct Sums {
    /// When the oldest run in it began.
    pub since: Option<i64>,
    pub runs: i64,
    /// Runs that stopped without closing.
    pub cut: i64,
    pub failures: i64,
    pub slow: i64,
    pub froze: i64,
    /// What the person did, and for how long, if they had that recorded.
    pub did: i64,
    pub minutes: i64,
}

pub(crate) fn sums(conn: &Connection, install: &str) -> Result<Sums> {
    let (since, runs, cut) = conn.query_row(
        "SELECT MIN(began), COUNT(*), COALESCE(SUM(ending = 'cut'), 0) FROM record_runs WHERE install = ?1",
        [install],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let (failures, slow, froze, did, minutes) = conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN kind IN ('failed', 'page', 'panic') THEN times END), 0), \
                COALESCE(SUM(CASE WHEN kind = 'slow' THEN times END), 0), \
                COALESCE(SUM(CASE WHEN kind = 'froze' THEN times END), 0), \
                COALESCE(SUM(CASE WHEN kind = 'did' THEN times END), 0), \
                COALESCE(SUM(CASE WHEN kind = 'time' THEN total_ms END), 0) / 60000 \
           FROM record_events e JOIN record_runs r ON r.id = e.run WHERE r.install = ?1",
        [install],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    Ok(Sums {
        since,
        runs,
        cut,
        failures,
        slow,
        froze,
        did,
        minutes,
    })
}

pub(crate) struct RunRow {
    pub id: i64,
    pub began: i64,
    pub version: String,
    pub system: String,
    pub ready_ms: Option<i64>,
    pub ended: Option<i64>,
    pub ending: String,
}

/// The runs that began or had something happen since `from`, the newest first.
pub(crate) fn runs(conn: &Connection, install: &str, from: i64) -> Result<Vec<RunRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, began, version, system, ready_ms, ended, ending FROM record_runs r \
          WHERE install = ?1 AND (began >= ?2 OR ended >= ?2 OR ending = 'open' \
                OR EXISTS (SELECT 1 FROM record_events e WHERE e.run = r.id AND e.last_at >= ?2)) \
          ORDER BY began DESC, id DESC",
    )?;
    let rows = stmt.query_map(params![install, from], |r| {
        Ok(RunRow {
            id: r.get(0)?,
            began: r.get(1)?,
            version: r.get(2)?,
            system: r.get(3)?,
            ready_ms: r.get(4)?,
            ended: r.get(5)?,
            ending: r.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// One thing that happened, all its times together.
pub(crate) struct Group {
    pub what: String,
    pub place: String,
    pub screen: String,
    pub times: i64,
    pub first_at: i64,
    pub last_at: i64,
    pub total_ms: i64,
    pub worst_ms: i64,
    /// As it was said the last time.
    pub words: String,
}

/// What happened of one kind since `from`, the most often first.
pub(crate) fn groups(
    conn: &Connection,
    install: &str,
    kind: Kind,
    from: i64,
) -> Result<Vec<Group>> {
    // With one MAX in a query, SQLite takes the bare `words` from the row that has it.
    let mut stmt = conn.prepare(
        "SELECT e.what, e.place, e.screen, SUM(e.times), MIN(e.first_at), MAX(e.last_at), e.words, \
                SUM(e.total_ms), \
                (SELECT MAX(w.worst_ms) FROM record_events w JOIN record_runs q ON q.id = w.run \
                  WHERE q.install = ?1 AND w.kind = ?2 AND w.last_at >= ?3 AND w.what = e.what \
                    AND w.place = e.place AND w.screen = e.screen) \
           FROM record_events e JOIN record_runs r ON r.id = e.run \
          WHERE r.install = ?1 AND e.kind = ?2 AND e.last_at >= ?3 \
          GROUP BY e.what, e.place, e.screen ORDER BY 4 DESC, 6 DESC",
    )?;
    let rows = stmt.query_map(params![install, kind.as_str(), from], |r| {
        Ok(Group {
            what: r.get(0)?,
            place: r.get(1)?,
            screen: r.get(2)?,
            times: r.get(3)?,
            first_at: r.get(4)?,
            last_at: r.get(5)?,
            words: r.get(6)?,
            total_ms: r.get(7)?,
            worst_ms: r.get(8)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The last things that happened in a run, in their order. What the person did is among them only with
/// `actions`.
pub(super) fn last_of(
    conn: &Connection,
    run: i64,
    most: i64,
    actions: bool,
) -> Result<Vec<(String, Group)>> {
    let mut stmt = conn.prepare(
        "SELECT kind, what, place, screen, times, first_at, last_at, total_ms, worst_ms, words \
           FROM record_events WHERE run = ?1 AND kind <> 'time' AND (?3 OR kind <> 'did') ORDER BY last_at DESC, id DESC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![run, most, actions], |r| {
        Ok((
            r.get(0)?,
            Group {
                what: r.get(1)?,
                place: r.get(2)?,
                screen: r.get(3)?,
                times: r.get(4)?,
                first_at: r.get(5)?,
                last_at: r.get(6)?,
                total_ms: r.get(7)?,
                worst_ms: r.get(8)?,
                words: r.get(9)?,
            },
        ))
    })?;
    let mut rows = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.reverse();
    Ok(rows)
}
