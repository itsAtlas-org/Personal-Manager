// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the Calendar draws for the installed mods (#1274): each mod's dated entries, read from the
//! rows it published (`calendar.overlay.set`), never by running its code. So the pop-out Calendar has
//! them too, and what is drawn is PM's text, not a mod's markup.
//!
//! One reader ([`rows_of`]) for every mod, the Pinboard included, so what guards one guards all: a
//! shared vault's member can write a row past what the call allows, and nothing here may fail or
//! flood the Calendar for it. The Pinboard has one thing of its own, a board that may not have moved
//! into the mod yet (`pinboard_legacy::calendar_entries`).
//!
//! **A paused mod draws nothing, whoever paused it** (the person, the safety list, the frozen-page
//! watchdog, developer mode being off): off means off, as for its frame and its calls. A pause leaves
//! the rows in the table, so they are back with the mod. A *parked* mod (its files are missing, or it
//! needs another PM) is not off by anyone's choice, and what is drawn is the person's own dates, so
//! those stay, as its tab does.

use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::api::limits::{OVERLAY_ID_MAX_CHARS, OVERLAY_LABEL_MAX_CHARS, OVERLAY_MAX_ENTRIES};
use super::ids::ModId;
use super::ledger::overlay_source;
use super::package::{tidy_user_line, MANIFEST_CAP};
use super::refs::is_wrong_type;
use super::store;
use crate::error::Result;
use crate::pinboard_legacy::{self, clamp_overlay, Entry, PINBOARD_MOD_ID};

/// Sent to every window when what [`overlays`] answers may have changed: a mod published, or was
/// installed, removed, paused or resumed. Carries nothing; the page's answer is to read again.
pub const OVERLAYS_CHANGED: &str = "calendar://overlays-changed";

/// The most rows read of one mod: room for the cap and for a planted run of rows the clamp drops, and
/// no more than that.
pub(crate) const READ_LIMIT: usize = OVERLAY_MAX_ENTRIES * 5;

/// The most mods drawn in one place, in id order. Far more than anybody keeps, and a bound on
/// what a store somebody else wrote can hand the page.
const MAX_MODS: usize = 20;

/// The most characters of a mod's own names sent to the page (the install check's cap on a label,
/// `package.rs`): only a hand-edited row holds a longer one.
const NAME_MAX_CHARS: usize = 40;

/// The Pinboard's row in the calendar list, and its tab. PM's words: its board may be in PM's own
/// store still, with no manifest to read them from.
const PINBOARD_NAME: &str = "Pinboard";

/// One mod's dated entries, as `calendar_overlays` answers them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Overlay {
    /// The calendar source id (`ledger::overlay_source`): what the hidden set names it by.
    pub source: String,
    /// The mod's words for its row in the calendar list.
    pub label: String,
    /// Its tab's name when a click on an entry can open it: the mod has a tab and is running. The
    /// pop-out Calendar holds no list of mods to work this out from.
    pub tab: Option<String>,
    pub entries: Vec<Entry>,
}

/// Tell every window to read [`overlays`] again. Call it with no DB guard held.
pub fn announce_changed(app: &AppHandle) {
    let _ = app.emit(OVERLAYS_CHANGED, ());
}

/// `mod_id`'s stored entries.
///
/// The table's own check is only the date's shape, so what is read is bounded in SQL (rows, and the
/// length of each cell) and then goes through [`clamp_overlay`], which never raises: no more than the
/// Calendar can draw, and nothing it would draw on a day that does not exist.
pub(crate) fn rows_of(conn: &Connection, mod_id: &str) -> Result<Vec<Entry>> {
    let mut stmt = conn.prepare(
        "SELECT substr(id, 1, ?2), date, substr(label, 1, ?3) FROM mod_overlay \
         WHERE mod_id = ?1 ORDER BY rowid LIMIT ?4",
    )?;
    let rows = stmt.query_map(
        params![
            mod_id,
            // One more than an id may hold, so a longer one still fails the id rule.
            (OVERLAY_ID_MAX_CHARS + 1) as i64,
            // Room for a label's hidden characters, which the tidy drops before the cut.
            (OVERLAY_LABEL_MAX_CHARS * 4) as i64,
            READ_LIMIT as i64
        ],
        |r| {
            Ok(Entry {
                id: r.get(0)?,
                date: r.get(1)?,
                label: r.get(2)?,
                twin: None,
            })
        },
    )?;
    // A row whose cell is not text (a BLOB, bytes that are not UTF-8) draws nothing and is never a
    // reason for the whole Calendar to fail; a database that fails (I/O, corruption) is an error, not
    // a shorter list of dots.
    let mut kept = Vec::new();
    for row in rows {
        match row {
            Ok(entry) => kept.push(entry),
            Err(e) if is_wrong_type(&e) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(clamp_overlay(kept))
}

/// Everything the Calendar draws for mods: the Pinboard's group first, then one for each other
/// installed mod whose manifest declares `calendar.overlay`, by id, with or without entries.
pub fn overlays(conn: &Connection) -> Result<Vec<Overlay>> {
    let mut out = Vec::new();
    out.extend(pinboard(conn)?);
    for m in declaring(
        conn,
        "calendar.overlay",
        Which::NotPaused {
            but: PINBOARD_MOD_ID,
        },
    )? {
        out.push(Overlay {
            source: overlay_source(&m.id),
            entries: with_twins(conn, m.id.as_str(), rows_of(conn, m.id.as_str())?)?,
            label: m.label,
            tab: m.tab,
        });
    }
    Ok(out)
}

/// `entries` of `mod_id`, each that its own Google Calendar event shows on the same day marked with that
/// event's calendar (#1405). An entry stands for the item it is named after: `<key>:<day>`.
fn with_twins(conn: &Connection, mod_id: &str, mut entries: Vec<Entry>) -> Result<Vec<Entry>> {
    let Some(state) = crate::mod_calendar_sync::state(conn, mod_id)? else {
        return Ok(entries);
    };
    let mut stmt = conn.prepare(
        "SELECT series_id, substr(start, 1, 10) FROM calendar_events \
         WHERE calendar_id = ?1 AND series_id IS NOT NULL",
    )?;
    let shown: HashSet<(String, String)> = stmt
        .query_map([&state.calendar], |r| Ok((r.get(0)?, r.get(1)?)))?
        .filter_map(std::result::Result::ok)
        .collect();
    for entry in &mut entries {
        let Some((key, _)) = entry.id.rsplit_once(':') else {
            continue;
        };
        let Some(link) = state.links.get(key) else {
            continue;
        };
        if shown.contains(&(link.event.clone(), entry.date.clone())) {
            entry.twin = Some(state.calendar.clone());
        }
    }
    Ok(entries)
}

/// The Pinboard's group: while the mod is installed and not paused, or while its board is still in
/// PM's own store with dates on it. Its tab always opens, as it has a panel for every state it can be in.
fn pinboard(conn: &Connection) -> Result<Option<Overlay>> {
    let state: Option<String> = conn
        .query_row(
            "SELECT state FROM mods WHERE id = ?1",
            [PINBOARD_MOD_ID],
            |r| r.get(0),
        )
        .optional()?;
    if state.as_deref() == Some(store::STATE_PAUSED) {
        return Ok(None);
    }
    let entries = pinboard_legacy::calendar_entries(conn)?;
    if state.is_none() && entries.is_empty() {
        return Ok(None);
    }
    let Ok(id) = ModId::parse(PINBOARD_MOD_ID) else {
        return Ok(None);
    };
    Ok(Some(Overlay {
        source: overlay_source(&id),
        label: PINBOARD_NAME.to_owned(),
        tab: Some(PINBOARD_NAME.to_owned()),
        entries,
    }))
}

pub(super) struct Declaring {
    pub id: ModId,
    pub label: String,
    pub tab: Option<String>,
}

/// Which installed mods [`declaring`] reads.
pub(super) enum Which {
    /// All but the paused ones and the one named, which has a group of its own.
    NotPaused { but: &'static str },
    /// Only those that run now.
    Running,
}

/// The installed mods that declare `contribution` (one with a label), by id: what PM draws for them. The
/// labels are cut out of the manifest in SQL, so a hand-edited one never brings its bulk along, and a
/// manifest that isn't JSON declares nothing.
pub(super) fn declaring(
    conn: &Connection,
    contribution: &str,
    which: Which,
) -> Result<Vec<Declaring>> {
    let (but, only_running) = match which {
        Which::NotPaused { but } => (Some(but), false),
        Which::Running => (None, true),
    };
    let mut stmt = conn.prepare(
        "WITH installed AS (
             SELECT id, name, state = ?2 AND consented_at IS NOT NULL AS running,
                    CASE WHEN typeof(manifest) = 'text' AND length(manifest) <= ?5
                         THEN CASE WHEN json_valid(manifest) THEN manifest END END AS m
             FROM mods WHERE id IS NOT ?1 AND state NOT IN (?3, ?4))
         SELECT id, running, substr(name, 1, ?6),
                substr(json_extract(m, ?8), 1, ?6),
                CASE WHEN json_type(m, '$.contributions.\"nav.tab\".label') = 'text'
                     THEN substr(json_extract(m, '$.contributions.\"nav.tab\".label'), 1, ?6) END
         FROM installed
         WHERE json_type(m, ?8) = 'text' AND (running OR NOT ?9)
         ORDER BY id LIMIT ?7",
    )?;
    let rows = stmt.query_map(
        params![
            but,
            store::STATE_ACTIVE,
            store::STATE_PAUSED,
            store::STATE_INSTALLING,
            MANIFEST_CAP as i64,
            NAME_MAX_CHARS as i64,
            MAX_MODS as i64,
            format!("$.contributions.\"{contribution}\".label"),
            only_running
        ],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, bool>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        },
    )?;
    let mut out = Vec::new();
    for row in rows {
        let (id, running, name, label, tab) = match row {
            Ok(row) => row,
            Err(e) if is_wrong_type(&e) => continue,
            Err(e) => return Err(e.into()),
        };
        // An id the grammar wouldn't allow names no source the hidden set could hold.
        let Ok(id) = ModId::parse(&id) else { continue };
        out.push(Declaring {
            label: first_words(&[&label, &name]),
            tab: tab
                .filter(|_| running)
                .map(|tab| first_words(&[&tab, &name])),
            id,
        });
    }
    Ok(out)
}

/// The first of a mod's names that has something to show once it is tidied (the page cleans it again,
/// as it does every name a mod chose).
fn first_words(names: &[&str]) -> String {
    names
        .iter()
        .map(|n| tidy_user_line(n))
        .find(|n| !n.is_empty())
        .unwrap_or_else(|| "Mod".to_owned())
}

#[cfg(test)]
mod tests;
