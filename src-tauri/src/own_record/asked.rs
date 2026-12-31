// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The assistant's log: each line typed to it in the Focus box, what PM and the model made of it, and what the
//! person did with that (INVARIANTS.md I-50). It is for finding out why a line was read wrongly, so it holds the
//! person's words in full, and those of what it was answered from.
//!
//! That is why it is off until somebody turns it on in the Developer tab, and takes no line while developer mode
//! is off ([`typed`]). A chat keeps itself already and isn't in here.
//!
//! [`typed`] begins an entry and [`step`] adds to the newest one with the same line. Neither can fail, or a fault
//! here would stand in the way of the answer.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::report::{day, one_line, stamp};
use crate::error::Result;
use crate::AppState;

/// How long a line is kept, and how many at most.
const KEPT_DAYS: i64 = 90;
const LINES_MOST: i64 = 2_000;
/// The most characters of one step: a reply that went wrong can go on for pages.
const SAID_MOST: usize = 8_000;
/// How much of a line tells it from another. What the assistant suggests keeps no more than 300 characters of the
/// line it came from (`assistant::changes`).
const KEY_MOST: usize = 200;
/// How far back a step looks for its line.
const LOOK_BACK: i64 = 500;

/// What happened with a line. The store keeps [`Step::as_str`]; this is its only owner (I-12).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Step {
    /// What kind of line PM took it for.
    Understood,
    /// What the model wrote, before PM read it.
    Reply,
    /// What PM put before the person.
    Suggested,
    Answered,
    /// The person's own.
    Picked,
    Yes,
    No,
    Edited,
    Undone,
    /// Sent on to another tab, a chat or the web.
    Handed,
    /// The calendar has it, as the person saved it.
    Saved,
    /// The yes didn't go through.
    Held,
    Stopped,
    Failed,
}

/// Each step, as it is stored and as a person reads it.
const STEPS: [(Step, &str, &str); 14] = [
    (Step::Understood, "understood", "PM took it for"),
    (Step::Reply, "reply", "The model wrote"),
    (Step::Suggested, "suggested", "PM suggested"),
    (Step::Answered, "answered", "PM answered"),
    (Step::Picked, "picked", "You picked"),
    (Step::Yes, "yes", "You said yes"),
    (Step::No, "no", "You said no"),
    (Step::Edited, "edited", "You changed it to"),
    (Step::Undone, "undone", "Undone"),
    (Step::Handed, "handed", "Went on in"),
    (Step::Saved, "saved", "Saved in the calendar"),
    (Step::Held, "held", "It wasn't done"),
    (Step::Stopped, "stopped", "You stopped it"),
    (Step::Failed, "failed", "It failed"),
];

impl Step {
    pub(crate) fn as_str(self) -> &'static str {
        STEPS.iter().find(|s| s.0 == self).map_or("", |s| s.1)
    }

    /// What only the page sees: the presses that lead to no command of the assistant's.
    pub(crate) fn from_page(word: &str) -> Option<Self> {
        STEPS.iter().find(|s| s.1 == word).map(|s| s.0).filter(|s| {
            matches!(
                s,
                Step::Picked | Step::Yes | Step::No | Step::Handed | Step::Failed
            )
        })
    }
}

fn label(word: &str) -> &'static str {
    STEPS.iter().find(|s| s.1 == word).map_or("Then", |s| s.2)
}

fn key(line: &str) -> String {
    super::cut(&one_line(line), KEY_MOST)
}

/// The person typed `line`. Takes the store itself, so call it without holding it.
pub(crate) fn typed(app: &AppHandle, line: &str) {
    if !super::keeps_asked() {
        return;
    }
    let state = app.state::<AppState>();
    if !crate::mods::ledger::developer_mode_is_on(app, &state) {
        return;
    }
    let version = app.package_info().version.to_string();
    let written = state
        .conn()
        .and_then(|conn| begin(&conn, super::install(), line, &version, super::now()));
    if let Err(e) = written {
        std::eprintln!("own record: a line to the assistant wasn't logged ({e})");
    }
}

/// Something came of `line`. Nothing happens for one that isn't in the log.
pub(crate) fn step(conn: &Connection, line: &str, what: Step, said: &str) {
    if !super::keeps_asked() {
        return;
    }
    if let Err(e) = add(conn, super::install(), line, what, said, super::now()) {
        std::eprintln!("own record: what came of a line wasn't logged ({e})");
    }
}

/// [`step`], for who doesn't hold the store.
pub(crate) fn step_in(app: &AppHandle, line: &str, what: Step, said: &str) {
    if super::keeps_asked() {
        if let Ok(conn) = app.state::<AppState>().conn() {
            step(&conn, line, what, said);
        }
    }
}

/// How a line's work ended, where that wasn't as it should.
pub(crate) fn ended<T>(app: &AppHandle, line: &str, result: &Result<T>) {
    if let Err(e) = result {
        step_in(app, line, Step::Failed, &e.to_string());
    }
}

/// Anything that is data, as the log and whoever reads it for a fault can use it.
pub(crate) fn as_data(thing: &impl Serialize) -> String {
    serde_json::to_string(thing).unwrap_or_default()
}

pub(super) fn begin(
    conn: &Connection,
    install: &str,
    line: &str,
    version: &str,
    at: i64,
) -> Result<()> {
    conn.execute(
        "INSERT INTO record_asked(install, at, version, line) VALUES (?1, ?2, ?3, ?4)",
        params![install, at, version, super::cut(line.trim(), SAID_MOST)],
    )?;
    Ok(())
}

pub(super) fn add(
    conn: &Connection,
    install: &str,
    line: &str,
    what: Step,
    said: &str,
    at: i64,
) -> Result<()> {
    let key_of = key(line);
    let mut newest = conn.prepare(
        "SELECT id, line FROM record_asked WHERE install = ?1 ORDER BY id DESC LIMIT ?2",
    )?;
    let mut rows = newest.query(params![install, LOOK_BACK])?;
    while let Some(row) = rows.next()? {
        if key(row.get_ref(1)?.as_str().unwrap_or_default()) == key_of {
            // The page and PM's own half can both see the same failure: said once is enough.
            conn.execute(
                "INSERT INTO record_asked_steps(asked, at, what, said) SELECT ?1, ?2, ?3, ?4 \
                  WHERE NOT EXISTS (SELECT 1 FROM record_asked_steps WHERE what = ?3 AND said = ?4 \
                    AND id = (SELECT MAX(id) FROM record_asked_steps WHERE asked = ?1))",
                params![
                    row.get::<_, i64>(0)?,
                    at,
                    what.as_str(),
                    super::cut(said.trim(), SAID_MOST)
                ],
            )?;
            return Ok(());
        }
    }
    Ok(())
}

pub(super) fn tidy(conn: &Connection, now: i64) -> Result<()> {
    let too_many: Option<i64> = conn
        .query_row(
            "SELECT id FROM record_asked ORDER BY id DESC LIMIT 1 OFFSET ?1",
            [LINES_MOST],
            |r| r.get(0),
        )
        .optional()?;
    conn.execute(
        "DELETE FROM record_asked WHERE at < ?1 OR id <= ?2",
        params![now - KEPT_DAYS * 86_400, too_many.unwrap_or(0)],
    )?;
    Ok(())
}

/// Forget one line, or all of this computer's.
pub(crate) fn forget(conn: &Connection, install: &str, id: Option<i64>) -> Result<()> {
    conn.execute(
        "DELETE FROM record_asked WHERE install = ?1 AND (?2 IS NULL OR id = ?2)",
        params![install, id],
    )?;
    Ok(())
}

/// How many lines are in the log.
pub(crate) fn count(conn: &Connection, install: &str) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM record_asked WHERE install = ?1",
        [install],
        |r| r.get(0),
    )?)
}

#[derive(Debug, Serialize)]
pub(crate) struct Line {
    pub id: i64,
    /// Unix seconds.
    pub at: i64,
    pub line: String,
    pub steps: Vec<Then>,
    /// The whole of it as text, to hand over just this one.
    pub text: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct Then {
    pub at: i64,
    pub label: &'static str,
    pub said: String,
}

/// The lines since `from`, the newest first.
pub(crate) fn lines(conn: &Connection, install: &str, from: i64, most: i64) -> Result<Vec<Line>> {
    let mut stmt = conn.prepare(
        "SELECT id, at, line, version FROM record_asked WHERE install = ?1 AND at >= ?2 \
          ORDER BY id DESC LIMIT ?3",
    )?;
    let mut steps_of =
        conn.prepare("SELECT at, what, said FROM record_asked_steps WHERE asked = ?1 ORDER BY id")?;
    let rows = stmt.query_map(params![install, from, most], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    })?;
    let mut found = Vec::new();
    for row in rows {
        let (id, at, line, version) = row?;
        let steps = steps_of
            .query_map([id], |r| {
                Ok(Then {
                    at: r.get(0)?,
                    label: label(r.get_ref(1)?.as_str()?),
                    said: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let text = as_text(at, &line, &version, &steps);
        found.push(Line {
            id,
            at,
            line,
            steps,
            text,
        });
    }
    Ok(found)
}

/// `Then` can come long after the line, so each step says when, and in which offset the clock was read: a time
/// read wrongly is one of the things this is for.
fn as_text(at: i64, line: &str, version: &str, steps: &[Then]) -> String {
    let mut out = format!(
        "{} {} (PM {version})\n  You typed: {}",
        day(at),
        stamp(at, "%H:%M:%S %:z"),
        one_line(line)
    );
    for then in steps {
        out.push_str(&format!(
            "\n  {} {}",
            stamp(then.at, "%H:%M:%S"),
            then.label
        ));
        if !then.said.is_empty() {
            out.push_str(&format!(": {}", one_line(&then.said)));
        }
    }
    out
}
