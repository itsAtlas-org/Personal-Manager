// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The report a person makes from PM's own record. Plain text, so that what they read is what they hand over.
//!
//! There are two (Atlas, 31-12-2026), and the first lines of each say which it is:
//! - **The one to send** has nothing ticked in [`With`]. Anyone can send it to whoever fixes PM without a thought:
//!   it is made of fixed texts, places in PM's code, days and counts alone. What errors said isn't even read into
//!   it, and it has no time of day, because that would tell when somebody is at their computer.
//! - **The one for themselves** has any of the ticks: what errors said (`full`), what the person did in PM
//!   (`actions`), what they asked the assistant (`asked`). With them come the times.

use std::fmt::Write;

use chrono::{Local, TimeZone};
use rusqlite::Connection;

use super::store::{self, Group};
use super::{asked, Kind};
use crate::error::Result;

/// The most lines of each part, and how much of each run that was cut off.
const LINES_MOST: usize = 60;
const RUNS_MOST: usize = 30;
const BEFORE_A_STOP: i64 = 15;
const STOPS_MOST: usize = 5;
const ASKED_MOST: usize = 200;

pub(super) fn day(at: i64) -> String {
    stamp(at, "%d-%m-%Y")
}

pub(super) fn stamp(at: i64, how: &str) -> String {
    Local
        .timestamp_opt(at, 0)
        .single()
        .map_or_else(|| "?".into(), |t| t.format(how).to_string())
}

fn seconds(ms: i64) -> String {
    format!("{}.{} s", ms / 1000, ms % 1000 / 100)
}

/// `2 h 5 min`, for time that was spent and not waited.
fn spent(ms: i64) -> String {
    match ms / 60_000 {
        0 => "under a minute".into(),
        min if min < 60 => format!("{min} min"),
        min => format!("{} h {} min", min / 60, min % 60),
    }
}

/// On one line, whatever the error said.
pub(super) fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// What the person ticked for a report.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct With {
    /// What errors said, which can name files, projects and accounts.
    pub full: bool,
    /// What the person did in PM.
    pub actions: bool,
    /// What the person asked the assistant, in their words, and all that came of it.
    pub asked: bool,
}

impl With {
    /// Whether the report has nothing private in it.
    pub(crate) const fn is_to_send(self) -> bool {
        !(self.full || self.actions || self.asked)
    }

    /// When something was: to the minute, or in a report to send the day alone.
    fn time(self, at: i64) -> String {
        stamp(
            at,
            if self.is_to_send() {
                "%d-%m"
            } else {
                "%d-%m %H:%M"
            },
        )
    }
}

/// The days up to `now`, as text.
pub(crate) fn text(
    conn: &Connection,
    install: &str,
    days: i64,
    with: With,
    now: i64,
) -> Result<String> {
    let With {
        full,
        actions,
        asked,
    } = with;
    let from = now - days * 86_400;
    let runs = store::runs(conn, install, from)?;
    let mut out = String::new();
    let o = &mut out;
    let _ = writeln!(o, "PM's own record, {} to {}", day(from), day(now));
    if with.is_to_send() {
        let _ = writeln!(
            o,
            "SAFE TO SEND: nothing private is in it. No names, words, files or accounts, and no times of day.\n\
             It says which parts of PM went wrong, how often, on which days, and where in PM's code."
        );
    } else {
        let _ = writeln!(
            o,
            "FOR YOURSELF, not to send around. To report a fault, make the report to send."
        );
        let _ = writeln!(
            o,
            "It shows when PM was open, what failed in it and what was slow{}.",
            if actions {
                ", and what you did in it and when"
            } else {
                ""
            }
        );
    }
    if full {
        let _ = writeln!(
            o,
            "WITH the full text of errors, which can name your files, projects and accounts."
        );
    } else if !with.is_to_send() {
        let _ = writeln!(
            o,
            "It leaves out the text of errors, since that can name your files, projects and accounts."
        );
    }
    if asked {
        let _ = writeln!(
            o,
            "WITH what you typed to the assistant and what it said, in full."
        );
    }

    let cut = runs.iter().filter(|r| r.ending == "cut").count();
    let _ = writeln!(
        o,
        "\nRUNS: {}, {cut} of them stopped without closing",
        runs.len()
    );
    for run in runs.iter().take(RUNS_MOST) {
        let ending = match (run.ending.as_str(), run.ended) {
            ("closed", _) if with.is_to_send() => "closed".into(),
            ("closed", Some(at)) => format!("closed {}", with.time(at)),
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
            with.time(run.began),
            run.version,
            run.system
        );
    }
    more(o, runs.len(), RUNS_MOST);

    if actions {
        let mut tabs = store::groups(conn, install, Kind::Time, from)?;
        tabs.sort_by_key(|g| std::cmp::Reverse(g.total_ms));
        if !tabs.is_empty() {
            let all = tabs.iter().map(|g| g.total_ms).sum();
            let _ = writeln!(o, "\nTIME IN EACH TAB: {}", spent(all));
            for tab in &tabs {
                let _ = writeln!(o, "  {}  {}", one_line(&tab.what), spent(tab.total_ms));
            }
        }
    }

    for (title, kind) in [
        ("WHAT YOU DID", Kind::Did),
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
        if kind.is_action() && !actions {
            continue;
        }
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
            let _ = writeln!(o, "  {}", said(kind.as_str(), group, with));
        }
        more(o, groups.len(), LINES_MOST);
    }

    for run in runs.iter().filter(|r| r.ending == "cut").take(STOPS_MOST) {
        let last = store::last_of(conn, run.id, BEFORE_A_STOP, actions)?;
        if last.is_empty() {
            continue;
        }
        let _ = writeln!(
            o,
            "\nTHE LAST THINGS BEFORE IT STOPPED (the run of {})",
            with.time(run.began)
        );
        for (kind, group) in &last {
            // In a report to send, this is all there is to tell their distance by.
            let after = spent((group.last_at - run.began).max(0) * 1000);
            let _ = writeln!(o, "  after {after}: {kind}: {}", said(kind, group, with));
        }
    }

    if asked {
        let mut lines = asked::lines(conn, install, from, i64::MAX)?;
        let there = lines.len();
        lines.truncate(ASKED_MOST);
        let _ = writeln!(
            o,
            "\nWHAT YOU ASKED THE ASSISTANT (the newest first): {there}"
        );
        for line in &lines {
            let _ = writeln!(o, "\n{}", line.text);
        }
        more(o, there, ASKED_MOST);
    }
    Ok(out)
}

fn more(o: &mut String, there: usize, shown: usize) {
    if there > shown {
        let _ = writeln!(o, "  and {} more", there - shown);
    }
}

fn said(kind: &str, g: &Group, with: With) -> String {
    let mut line = format!("{}x  {}", g.times, one_line(&g.what));
    if !g.screen.is_empty() {
        let _ = write!(line, "  on {}", g.screen);
    }
    let waited = [Kind::Slow, Kind::Froze].iter().any(|k| k.as_str() == kind);
    // What the person did is mostly done at once, and then its time says nothing.
    if waited || (kind == Kind::Did.as_str() && g.worst_ms >= 100) {
        let _ = write!(
            line,
            "  average {}, worst {}",
            seconds(g.total_ms / g.times.max(1)),
            seconds(g.worst_ms)
        );
    }
    if !g.place.is_empty() {
        let _ = write!(line, "  at {}", one_line(&g.place));
    }
    let (first, last) = (with.time(g.first_at), with.time(g.last_at));
    let _ = if first == last {
        write!(line, "  {last}")
    } else {
        write!(line, "  {first} to {last}")
    };
    if with.full && !g.words.is_empty() {
        let _ = write!(line, "\n        said: {}", one_line(&g.words));
    }
    line
}
