// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The report a person makes from PM's own record, to read and then hand to whoever fixes PM. Plain text, so
//! that what they read is what they hand over. Without `full` it is made of fixed texts, places in PM's code,
//! times and counts alone, and an error's own words are not even read into it.

use std::fmt::Write;

use chrono::{Local, TimeZone};
use rusqlite::Connection;

use super::store::{self, Group};
use super::Kind;
use crate::error::Result;

/// The most lines of each part, and how much of each run that was cut off.
const LINES_MOST: usize = 60;
const RUNS_MOST: usize = 30;
const BEFORE_A_STOP: i64 = 15;
const STOPS_MOST: usize = 5;

fn day(at: i64) -> String {
    stamp(at, "%d-%m-%Y")
}

fn time(at: i64) -> String {
    stamp(at, "%d-%m %H:%M")
}

fn stamp(at: i64, how: &str) -> String {
    Local
        .timestamp_opt(at, 0)
        .single()
        .map_or_else(|| "?".into(), |t| t.format(how).to_string())
}

fn seconds(ms: i64) -> String {
    format!("{}.{} s", ms / 1000, ms % 1000 / 100)
}

/// On one line, whatever the error said.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The days up to `now`, as text.
pub(crate) fn text(
    conn: &Connection,
    install: &str,
    days: i64,
    full: bool,
    now: i64,
) -> Result<String> {
    let from = now - days * 86_400;
    let runs = store::runs(conn, install, from)?;
    let mut out = String::new();
    let o = &mut out;
    let _ = writeln!(o, "PM's own record, {} to {}", day(from), day(now));
    let _ = writeln!(
        o,
        "It shows when PM was open, what failed in it and what was slow."
    );
    let _ = writeln!(
        o,
        "{}\n",
        if full {
            "WITH the full text of errors, which can name your files, projects and accounts."
        } else {
            "It leaves out the text of errors, since that can name your files, projects and accounts."
        }
    );

    let cut = runs.iter().filter(|r| r.ending == "cut").count();
    let _ = writeln!(
        o,
        "RUNS: {}, {cut} of them stopped without closing",
        runs.len()
    );
    for run in runs.iter().take(RUNS_MOST) {
        let ending = match (run.ending.as_str(), run.ended) {
            ("closed", Some(at)) => format!("closed {}", time(at)),
            ("cut", _) => {
                "stopped without closing (a crash, a forced stop, or the computer went off)".into()
            }
            _ => "still open".into(),
        };
        let ready = run.ready_ms.map_or_else(String::new, |ms| {
            format!(", window ready after {}", seconds(ms))
        });
        let _ = writeln!(
            o,
            "  {}  PM {} on {}{ready}, {ending}",
            time(run.began),
            run.version,
            run.system
        );
    }
    more(o, runs.len(), RUNS_MOST);

    for (title, kind) in [
        ("CODE THAT GAVE UP (panics)", Kind::Panic),
        ("ERRORS IN THE WINDOW", Kind::Page),
        ("WHAT FAILED", Kind::Failed),
        ("THE WINDOW STOOD STILL", Kind::Froze),
        (
            "ANSWERS THAT TOOK OVER A SECOND (some wait for a network or an AI)",
            Kind::Slow,
        ),
        ("LINES FROM PM'S LOG", Kind::Line),
    ] {
        let groups = store::groups(conn, install, kind, from)?;
        if groups.is_empty() {
            continue;
        }
        let _ = writeln!(
            o,
            "\n{title}: {}",
            groups.iter().map(|g| g.times).sum::<i64>()
        );
        for group in groups.iter().take(LINES_MOST) {
            let _ = writeln!(o, "  {}", said(kind.as_str(), group, full));
        }
        more(o, groups.len(), LINES_MOST);
    }

    for run in runs.iter().filter(|r| r.ending == "cut").take(STOPS_MOST) {
        let last = store::last_of(conn, run.id, BEFORE_A_STOP)?;
        if last.is_empty() {
            continue;
        }
        let _ = writeln!(
            o,
            "\nTHE LAST THINGS BEFORE IT STOPPED (the run of {})",
            time(run.began)
        );
        for (kind, group) in &last {
            let _ = writeln!(o, "  {kind}: {}", said(kind, group, full));
        }
    }
    Ok(out)
}

fn more(o: &mut String, there: usize, shown: usize) {
    if there > shown {
        let _ = writeln!(o, "  and {} more", there - shown);
    }
}

fn said(kind: &str, g: &Group, full: bool) -> String {
    let mut line = format!("{}x  {}", g.times, one_line(&g.what));
    if !g.screen.is_empty() {
        let _ = write!(line, "  on {}", g.screen);
    }
    if kind == Kind::Slow.as_str() || kind == Kind::Froze.as_str() {
        let _ = write!(
            line,
            "  average {}, worst {}",
            seconds(g.average_ms),
            seconds(g.worst_ms)
        );
    }
    if !g.place.is_empty() {
        let _ = write!(line, "  at {}", one_line(&g.place));
    }
    let (first, last) = (time(g.first_at), time(g.last_at));
    let _ = if first == last {
        write!(line, "  {last}")
    } else {
        write!(line, "  {first} to {last}")
    };
    if full && !g.words.is_empty() {
        let _ = write!(line, "\n        said: {}", one_line(&g.words));
    }
    line
}
