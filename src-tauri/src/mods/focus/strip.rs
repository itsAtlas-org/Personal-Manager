// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mods' lines in the strip along the top of Focus (#1272): one a day, on a day PM has none of its own
//! ([`crate::assistant::pick`], shown before any mod's). It is a line of a mod whose `focus.panel` has the
//! shape `strip`: such a mod sends its whole list, and PM shows the next one of it each day, so that a mod
//! need not run for tomorrow's to be there and nothing comes twice before everything came once. With several
//! such mods, they take turns by the day.
//!
//! A day's line stays all day, unless its mod is gone or took it away, or the person sent it away
//! ([`crate::focus_shown`]). What PM remembers for that is one row of `settings`: the day, whose line it
//! was, and for each mod where in its list PM is.

use std::collections::BTreeMap;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::{drawing, lines_of, Declaring, Line};
use crate::error::{Error, Result};
use crate::mods::api::limits::FOCUS_STRIP_MAX_LINES;
use crate::{db, focus_shown};

const KEY: &str = "focus_strip";

/// A mod's line, and whose it is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shown {
    pub from: From,
    pub line: Line,
    /// What [`crate::focus_shown`] knows it by.
    pub key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct From {
    pub mod_id: String,
    pub label: String,
    /// Its tab's name, when it has one to open.
    pub tab: Option<String>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Kept {
    /// The day, and the mod whose line was shown on it.
    #[serde(default)]
    day: String,
    #[serde(default)]
    of: String,
    /// The line each mod had last, and the place it had in the list.
    #[serde(default)]
    at: BTreeMap<String, (String, usize)>,
}

fn kept(conn: &Connection) -> Result<Kept> {
    // A row nobody can read is one that was never there: the lists begin again.
    Ok(db::get_setting(conn, KEY)?
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default())
}

fn keep(conn: &Connection, state: &Kept) -> Result<()> {
    let text = serde_json::to_string(state)
        .map_err(|e| Error::Other(format!("PM couldn't keep the line on Focus: {e}")))?;
    db::set_setting(conn, KEY, &text)
}

/// What a line is known by when it is sent away. A mod's address stays in the backend, so its words count.
fn key_of(line: &Line) -> String {
    focus_shown::key_of(None, &line.text)
}

/// Each mod with the lines of it that may be shown on `day`, without the mods that have none.
fn lists(conn: &Connection, engine_sealed: bool, day: &str) -> Result<Vec<(Declaring, Vec<Line>)>> {
    let mut lists = Vec::new();
    for m in drawing(conn, true)? {
        let (_, all) = lines_of(conn, &m.id, engine_sealed, FOCUS_STRIP_MAX_LINES)?;
        let mut lines = Vec::new();
        for line in all {
            if !focus_shown::is_hidden(conn, &key_of(&line), day)? {
                lines.push(line);
            }
        }
        if !lines.is_empty() {
            lists.push((m, lines));
        }
    }
    Ok(lists)
}

/// The line of `day`, chosen now if it wasn't yet.
pub fn today(conn: &Connection, engine_sealed: bool, day: &str) -> Result<Option<Shown>> {
    let Some((shown, chosen)) = next(conn, engine_sealed, day)? else {
        return Ok(None);
    };
    if let Some(state) = chosen {
        keep(conn, &state)?;
    }
    Ok(Some(shown))
}

/// What [`today`] would show, without choosing it: a line nobody sees keeps its turn.
pub fn waiting(conn: &Connection, day: &str) -> Result<Option<Shown>> {
    // Which site a line opens is the only thing the seal decides, and nobody presses this one.
    Ok(next(conn, false, day)?.map(|(shown, _)| shown))
}

/// Put a line back that was sent away, as the one of `day`. No answer when no mod has it any more.
pub fn put_back(conn: &Connection, day: &str, key: &str) -> Result<()> {
    for (m, lines) in lists(conn, false, day)? {
        if let Some(at) = lines.iter().position(|l| key_of(l) == key) {
            let mut state = kept(conn)?;
            let of = m.id.as_str().to_owned();
            state.at.insert(of.clone(), (lines[at].id.clone(), at));
            state.day = day.to_owned();
            state.of = of;
            return keep(conn, &state);
        }
    }
    Ok(())
}

/// The line of `day`, and what to remember if it is only chosen now.
fn next(
    conn: &Connection,
    engine_sealed: bool,
    day: &str,
) -> Result<Option<(Shown, Option<Kept>)>> {
    let mut state = kept(conn)?;
    let mut lists = lists(conn, engine_sealed, day)?;
    let same_day = state.day == day;
    let place = |of: &str, lines: &[Line]| {
        let (last, was) = state.at.get(of)?;
        let now = lines.iter().position(|l| l.id == *last);
        Some((now, *was))
    };
    // Today's, while it is still there.
    let still = lists
        .iter()
        .position(|(m, _)| same_day && m.id.as_str() == state.of)
        .and_then(|i| Some((i, place(&state.of, &lists[i].1)?.0?)));
    let (whose, which) = match still {
        Some(found) => found,
        None => {
            // The mod after yesterday's, and the line after its last one. When that one was taken out of
            // the list, the next has moved up into its place.
            let whose = lists
                .iter()
                .position(|(m, _)| m.id.as_str() > state.of.as_str())
                .unwrap_or(0);
            let Some((m, lines)) = lists.get(whose) else {
                return Ok(None);
            };
            let next = match place(m.id.as_str(), lines) {
                None => 0,
                Some((Some(now), _)) => now + 1,
                Some((None, was)) => was,
            };
            (whose, next % lines.len())
        }
    };
    let (m, mut lines) = lists.swap_remove(whose);
    let line = lines.swap_remove(which);
    let of = m.id.as_str().to_owned();
    if still.is_none() {
        // A mod that is gone needs no place kept: it starts again, as it does when it comes back.
        let installed = |id: &String| *id == of || lists.iter().any(|(m, _)| m.id.as_str() == id);
        state.at.retain(|id, _| installed(id));
        state.at.insert(of.clone(), (line.id.clone(), which));
        state.day = day.to_owned();
        state.of.clone_from(&of);
    }
    let shown = Shown {
        from: From {
            mod_id: of,
            label: m.label,
            tab: m.tab,
        },
        key: key_of(&line),
        line,
    };
    Ok(Some((shown, still.is_none().then_some(state))))
}

#[cfg(test)]
#[path = "strip_tests.rs"]
mod tests;
