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

use std::collections::{BTreeMap, BTreeSet, HashMap};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::api::limits::{OVERLAY_ID_MAX_CHARS, OVERLAY_LABEL_MAX_CHARS, OVERLAY_MAX_ENTRIES};
use super::ids::ModId;
use super::ledger::overlay_source;
use super::package::{tidy_user_line, MANIFEST_CAP};
use super::refs::is_wrong_type;
use super::store;
use crate::calendar_repeats::whole_series;
use crate::clock::zone_date_of;
use crate::error::Result;
use crate::mod_calendar_sync::ITEMS_MAX;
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
    /// The person's own events that stand for one of its items, so that the page can draw them as the mod's.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub events: Vec<OwnEvent>,
}

/// A repeating event that a calendar holds and an item of a mod's list goes with (`calendar.sync.set`): PM
/// keeps it there for the mod, or the item was brought in from it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OwnEvent {
    pub uid: String,
    /// The mod's name for the item. Its entry on a day is `<key>:<day>`.
    pub key: String,
    /// The item's title: the mod's text.
    pub title: String,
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
        let mut entries = rows_of(conn, m.id.as_str())?;
        let events = own_events(conn, m.id.as_str(), &mut entries)?;
        out.push(Overlay {
            source: overlay_source(&m.id),
            entries,
            events,
            label: m.label,
            tab: m.tab,
        });
    }
    Ok(out)
}

/// One occurrence of a [`OwnEvent`].
struct Shown {
    uid: String,
    calendar: String,
    day: String,
}

/// The events of the person's calendars that `mod_id`'s items go with (#1405), each of `entries` that one of
/// them shows on the same day marked with that event's calendar. An entry stands for the item it is named
/// after: `<key>:<day>`.
fn own_events(conn: &Connection, mod_id: &str, entries: &mut [Entry]) -> Result<Vec<OwnEvent>> {
    let items = crate::mod_calendar_sync::items(conn, mod_id)?.unwrap_or_default();
    let state = crate::mod_calendar_sync::state(conn, mod_id)?;
    if items.is_empty() && state.is_none() {
        return Ok(Vec::new());
    }
    let zone = crate::commands::resolve_zone(conn);
    let mut shown: BTreeMap<String, Vec<Shown>> = BTreeMap::new();
    // The ones PM keeps in Google come first: where a day has two, that calendar is the entry's twin.
    if let Some(state) = &state {
        let keys: HashMap<&str, &str> = state
            .links
            .iter()
            .map(|(key, link)| (link.event.as_str(), key.as_str()))
            .collect();
        let mut stmt = conn.prepare(
            "SELECT series_id, start, uid FROM calendar_events \
             WHERE calendar_id = ?1 AND series_id IS NOT NULL",
        )?;
        let rows = stmt.query_map([&state.calendar], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?;
        for (series, start, uid) in rows.filter_map(std::result::Result::ok) {
            if let Some(key) = keys.get(whole_series(&series)) {
                shown.entry((*key).to_owned()).or_default().push(Shown {
                    uid: uid.unwrap_or_default(),
                    calendar: state.calendar.clone(),
                    day: zone_date_of(&start, zone),
                });
            }
        }
    }
    let mut stmt = conn.prepare(
        "SELECT uid, calendar_id, start FROM calendar_events \
         WHERE recurring = 1 AND (uid = ?1 OR uid = ?2 OR (uid > ?3 AND uid < ?4)) \
         ORDER BY calendar_id, start",
    )?;
    for item in items.iter().take(ITEMS_MAX) {
        let Some(uid) = item.uid.as_deref().filter(|u| !u.is_empty()) else {
            continue;
        };
        let [whole, from, to] = google_parts(uid);
        let rows = stmt.query_map(params![uid, whole, from, to], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        for (uid, calendar, start) in rows.filter_map(std::result::Result::ok) {
            shown.entry(item.key.clone()).or_default().push(Shown {
                uid,
                calendar,
                day: zone_date_of(&start, zone),
            });
        }
    }
    for entry in entries {
        let on_the_day = entry
            .id
            .rsplit_once(':')
            .and_then(|(key, _)| shown.get(key))
            .and_then(|all| all.iter().find(|s| s.day == entry.date));
        entry.twin = on_the_day.map(|s| s.calendar.clone());
    }
    let titles: HashMap<&str, &str> = items
        .iter()
        .map(|i| (i.key.as_str(), i.title.as_str()))
        .collect();
    Ok(shown
        .into_iter()
        .flat_map(|(key, all)| {
            let title = tidy_user_line(titles.get(key.as_str()).copied().unwrap_or_default());
            let uids: BTreeSet<String> = all.into_iter().map(|s| s.uid).collect();
            uids.into_iter()
                .filter(|uid| !uid.is_empty())
                .map(move |uid| OwnEvent {
                    uid,
                    key: key.clone(),
                    title: title.clone(),
                })
        })
        .collect())
}

/// The uid of the whole series that Google's `uid` is of, and what the uids of the parts split off it by "this
/// and following" lie between (`<id>_R<day>@google.com`). Three empty ones for any other provider's: no uid
/// lies between those.
fn google_parts(uid: &str) -> [String; 3] {
    match uid.strip_suffix("@google.com") {
        Some(id) if !id.is_empty() => {
            let id = whole_series(id);
            [
                format!("{id}@google.com"),
                format!("{id}_R"),
                format!("{id}_S"),
            ]
        }
        _ => Default::default(),
    }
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
        events: Vec::new(),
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
