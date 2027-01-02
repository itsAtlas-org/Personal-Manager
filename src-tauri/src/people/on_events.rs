// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The people the user put on a calendar event, by name: [`crate::event_kept`] knows them by id alone, and
//! this is where the address book says who they are. For the user's own eyes: what an event's details and
//! the reminder on Focus show. No model reads it, and nothing of it goes to a calendar.
//!
//! Somebody in Trash isn't shown, and is on the event again when they come back. Deleted for good, their
//! rows go with them (the foreign key). A merge puts whoever stays on the events of the one folded in.

use std::collections::HashSet;

use chrono_tz::Tz;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::calendar::CalendarEvent;
use crate::error::Result;
use crate::event_kept::{self, Coming, Remind};
use crate::event_projects::uid_of;
use crate::flags::occurrence_of;

/// Someone on an event.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct EventPerson {
    pub id: i64,
    #[serde(rename = "uid")]
    pub ident: String,
    pub name: String,
    /// The first name alone, for finding them in a title that calls them by it.
    pub given: String,
    /// On this occurrence alone, not on every time it repeats.
    pub only_this: bool,
}

impl std::fmt::Debug for EventPerson {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EventPerson")
            .field("id", &self.id)
            .field("only_this", &self.only_this)
            .finish_non_exhaustive()
    }
}

/// What an event's details show of what is kept beside it.
#[derive(Debug, Serialize)]
pub struct EventKept {
    /// False when its calendar gives it no permanent id, so nothing can be kept.
    pub linkable: bool,
    /// One occurrence of a series: a choice can be for this one only.
    pub repeats: bool,
    pub people: Vec<EventPerson>,
    pub remind: Option<Remind>,
}

/// A reminder that is due.
#[derive(Serialize)]
pub struct DueReminder {
    pub event_id: String,
    pub title: String,
    pub start: String,
    pub all_day: bool,
    /// Days until it starts; 0 is today.
    pub days_left: i64,
    pub people: Vec<EventPerson>,
}

/// The names of `coming`, in its order, without anybody in Trash.
fn named(conn: &Connection, coming: &[Coming]) -> Result<Vec<EventPerson>> {
    let mut stmt = conn.prepare_cached(
        "SELECT uid, display_name, given_name FROM people WHERE id = ?1 AND trashed_at IS NULL",
    )?;
    let mut out = Vec::with_capacity(coming.len());
    for c in coming {
        let person = stmt
            .query_row(params![c.person], |r| {
                Ok(EventPerson {
                    id: c.person,
                    ident: r.get(0)?,
                    name: r.get(1)?,
                    given: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    only_this: c.only_this,
                })
            })
            .optional()?;
        out.extend(person);
    }
    Ok(out)
}

/// What is kept beside `ev`.
pub fn describe(conn: &Connection, ev: &CalendarEvent) -> Result<EventKept> {
    Ok(EventKept {
        linkable: uid_of(ev).is_some(),
        repeats: occurrence_of(ev).1,
        people: named(conn, &event_kept::people_on(conn, ev)?)?,
        remind: event_kept::remind_of(conn, ev)?,
    })
}

/// The reminders due on `today` (the user's day in `zone`), with who is coming.
pub fn due(conn: &Connection, today: &str, zone: Tz) -> Result<Vec<DueReminder>> {
    event_kept::due(conn, today, zone)?
        .into_iter()
        .map(|d| {
            Ok(DueReminder {
                people: named(conn, &event_kept::people_on(conn, &d.event)?)?,
                event_id: d.event.id,
                title: d.event.summary,
                start: d.event.start,
                all_day: d.event.all_day,
                days_left: d.days_left,
            })
        })
        .collect()
}

// --- a merge ------------------------------------------------------------------------------------------

/// One row of `event_people`, less whose it is.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct EventRow {
    uid: String,
    start: String,
    coming: bool,
    created_at: String,
}

/// Every event row of `person`, a series' own before those of its occurrences.
pub(super) fn rows_of(tx: &Connection, person: i64) -> Result<Vec<EventRow>> {
    let rows = tx
        .prepare(
            "SELECT event_uid, event_start, coming, created_at FROM event_people WHERE person_id = ?1 \
              ORDER BY event_uid, event_start",
        )?
        .query_map(params![person], |r| {
            Ok(EventRow {
                uid: r.get(0)?,
                start: r.get(1)?,
                coming: r.get(2)?,
                created_at: r.get(3)?,
            })
        })?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

fn put(tx: &Connection, person: i64, row: &EventRow) -> Result<bool> {
    let n = tx.execute(
        "INSERT OR IGNORE INTO event_people(event_uid, event_start, person_id, coming, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![row.uid, row.start, person, row.coming, row.created_at],
    )?;
    Ok(n > 0)
}

/// Whoever stays is on the events of the one folded in, `rows`. What they had themselves stands, and the
/// other's "not this once" comes along only where the rest of that event does. Returns the rows it added,
/// for [`unfollow_merge`].
pub(super) fn follow_merge(tx: &Connection, rows: &[EventRow], into: i64) -> Result<Vec<EventRow>> {
    let theirs: HashSet<String> = rows_of(tx, into)?.into_iter().map(|r| r.uid).collect();
    let mut added = Vec::new();
    for row in rows {
        if (row.coming || !theirs.contains(&row.uid)) && put(tx, into, row)? {
            added.push(row.clone());
        }
    }
    Ok(added)
}

/// The merge is taken back: `added` leaves whoever stayed, and `rows` are the other's again.
pub(super) fn unfollow_merge(
    tx: &Connection,
    from: i64,
    into: i64,
    rows: &[EventRow],
    added: &[EventRow],
) -> Result<()> {
    for row in added {
        tx.execute(
            "DELETE FROM event_people WHERE event_uid = ?1 AND event_start = ?2 AND person_id = ?3",
            params![row.uid, row.start, into],
        )?;
    }
    for row in rows {
        put(tx, from, row)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "on_events_tests.rs"]
mod tests;
