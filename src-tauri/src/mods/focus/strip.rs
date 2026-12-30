// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The strip along the top of Focus (#1272): one line a day. PM may put a line of its own there
//! ([`put_own`]), and that one is shown before any mod's. Otherwise it is a line of a mod whose
//! `focus.panel` has the shape `strip`: such a mod sends its whole list, and PM shows the next one of it
//! each day, so that a mod need not run for tomorrow's to be there and nothing comes twice before
//! everything came once. With several such mods, they take turns by the day.
//!
//! A day's line stays all day, unless its mod is gone or took it away. What PM remembers for that is one
//! row of `settings`: the day, whose line it was, and for each mod where in its list PM is.

use std::collections::BTreeMap;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::{drawing, lines_of, Line};
use crate::db;
use crate::error::{Error, Result};
use crate::mods::api::limits::FOCUS_STRIP_MAX_LINES;

const KEY: &str = "focus_strip";

/// What the strip shows, as `focus_strip` answers it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Shown {
    /// Whose line it is; none for PM's own.
    pub from: Option<From>,
    pub line: Line,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct From {
    pub mod_id: String,
    pub label: String,
    /// Its tab's name, when it has one to open.
    pub tab: Option<String>,
}

/// A line of PM's own, for one day. Plain text: whoever makes it tidies it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Own {
    /// `2026-12-30`, in the person's zone.
    pub day: String,
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Kept {
    #[serde(default)]
    own: Option<Own>,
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

/// Put a line of PM's own in the strip for its day, or take it away. Tell the page with
/// [`super::announce_changed`] once no guard is held. Until then only tests call it.
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "the daily pick (#1514) is its first caller")
)]
pub fn put_own(conn: &Connection, own: Option<Own>) -> Result<()> {
    let mut state = kept(conn)?;
    if state.own != own {
        state.own = own;
        keep(conn, &state)?;
    }
    Ok(())
}

/// The line of `day`, chosen now if it wasn't yet.
pub fn today(conn: &Connection, engine_sealed: bool, day: &str) -> Result<Option<Shown>> {
    let mut state = kept(conn)?;
    if let Some(own) = state.own.as_ref().filter(|own| own.day == day) {
        return Ok(Some(Shown {
            from: None,
            line: Line {
                id: own.id.clone(),
                text: own.text.clone(),
                detail: own.detail.clone(),
                site: None,
            },
        }));
    }
    let mut lists = Vec::new();
    for m in drawing(conn, true)? {
        let (_, lines) = lines_of(conn, &m.id, engine_sealed, FOCUS_STRIP_MAX_LINES)?;
        if !lines.is_empty() {
            lists.push((m, lines));
        }
    }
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
        keep(conn, &state)?;
    }
    Ok(Some(Shown {
        from: Some(From {
            mod_id: of,
            label: m.label,
            tab: m.tab,
        }),
        line,
    }))
}

#[cfg(test)]
#[path = "strip_tests.rs"]
mod tests;
