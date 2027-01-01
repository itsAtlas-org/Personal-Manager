// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the user keeps beside a calendar event, in PM alone: who is coming, without inviting anybody, and
//! how long before it PM should remind them. Nothing here is written to a calendar or sent anywhere, so an
//! event PM can't change has both too.
//!
//! **The key** is [`crate::event_projects`]'s: the event's iCal UID (INVARIANTS.md I-04), then `''` for
//! every time it repeats, or one occurrence's slot ([`occurrence_of`]). **Who wins** is its order too: the
//! occurrence's own row, the whole event's, then, for a part split off in Google itself, the whole of the
//! series it came from. For people that is asked person by person, so one more can come to a single dinner,
//! or one stay away, and the others keep who they had. A "no" (`coming` 0, no days) is stored only where
//! there is a "yes" under it to answer.
//!
//! **A reminder** is due from so many days before the event until it is over, on the user's own days.
//! "Got it" keeps the day of the event it was said of (`seen_day`): that one and any before it are quiet,
//! the next one of a series and one put off to a later day are not.
//!
//! This file knows people by their ids alone. Their names are joined on in `people/on_events.rs`, which is
//! the address book's, so what uses this one (the calendar's write path) learns nobody's name.
//!
//! A title or a UID never reaches a log or an error string.

use std::collections::HashSet;

use chrono_tz::Tz;
use rusqlite::{params, Connection, OptionalExtension};

use crate::calendar::{self, CalendarEvent};
use crate::error::{Error, Result};
use crate::event_projects::{split_from, uid_of, Reach, EVENT_GONE, NO_UID};
use crate::flags::occurrence_of;
use crate::{clock, milestones};

/// Told to every window by [`announce_changed`].
const CHANGED: &str = "calendar://kept-changed";
/// The furthest ahead a reminder can be: a year, so a yearly event can have one.
pub const DAYS_MOST: i64 = 366;
/// Far above what anybody has reminders on in a year.
const REMINDED_MOST: usize = 5000;

/// Someone on an event, by their id in People.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Coming {
    pub person: i64,
    /// Said for this occurrence alone, not for every time it repeats.
    pub only_this: bool,
}

/// How long before an event PM reminds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Remind {
    /// Days before the day it starts; 0 is on the day.
    pub days: i64,
    pub only_this: bool,
}

/// The rows an event is answered from, the one that counts first: its slot, all of it, and all of the
/// series it was split from in Google.
fn keys_of(ev: &CalendarEvent) -> Option<Vec<(String, String)>> {
    let uid = uid_of(ev)?;
    let (slot, _) = occurrence_of(ev);
    let mut keys = Vec::with_capacity(3);
    if !slot.is_empty() {
        keys.push((uid.to_string(), slot.to_string()));
    }
    keys.push((uid.to_string(), String::new()));
    if let Some(from) = ev.series_id.as_deref().and_then(split_from) {
        if from != uid {
            keys.push((from, String::new()));
        }
    }
    Some(keys)
}

/// The row a choice goes in, and whether it is for this occurrence alone.
fn target_of(ev: &CalendarEvent, reach: Reach) -> Result<(String, String, bool)> {
    let uid = uid_of(ev).ok_or_else(|| Error::Other(NO_UID.into()))?;
    let (slot, repeats) = occurrence_of(ev);
    let own = repeats && reach == Reach::OnlyThis;
    let start = if own { slot } else { "" };
    Ok((uid.to_string(), start.to_string(), own))
}

/// Who is on `ev`, in the order they were added.
pub fn people_on(conn: &Connection, ev: &CalendarEvent) -> Result<Vec<Coming>> {
    let Some(keys) = keys_of(ev) else {
        return Ok(Vec::new());
    };
    let (slot, repeats) = occurrence_of(ev);
    let mut stmt = conn.prepare(
        "SELECT person_id, coming FROM event_people WHERE event_uid = ?1 AND event_start = ?2 \
          ORDER BY created_at, person_id",
    )?;
    let mut answered = HashSet::new();
    let mut coming = Vec::new();
    for (uid, start) in &keys {
        let rows = stmt
            .query_map(params![uid, start], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (person, yes) in rows {
            if answered.insert(person) && yes {
                coming.push(Coming {
                    person,
                    only_this: repeats && !start.is_empty() && start == slot,
                });
            }
        }
    }
    // Those of every time it repeats before those of this one, as they were found the other way round.
    coming.sort_by_key(|c| c.only_this);
    Ok(coming)
}

/// Put `person` on `ev`, or take them off. For every time it repeats, this occurrence's own answer goes,
/// or the choice just made wouldn't show on it.
pub fn set_person(
    conn: &Connection,
    ev: &CalendarEvent,
    person: i64,
    coming: bool,
    reach: Reach,
) -> Result<()> {
    let (uid, start, own) = target_of(ev, reach)?;
    let tx = conn.unchecked_transaction()?;
    // Said once more, somebody keeps their place among the others.
    let since: Option<String> = tx
        .query_row(
            "SELECT created_at FROM event_people \
              WHERE event_uid = ?1 AND event_start = ?2 AND person_id = ?3 AND coming = ?4",
            params![uid, start, person, coming],
            |r| r.get(0),
        )
        .optional()?;
    tx.execute(
        "DELETE FROM event_people WHERE event_uid = ?1 AND person_id = ?2 AND event_start IN (?3, ?4)",
        params![uid, person, start, if own { &start } else { occurrence_of(ev).0 }],
    )?;
    // What is said once this one's own row is out of the way: a "no" is kept only against a "yes".
    let already = people_on(&tx, ev)?.iter().any(|c| c.person == person);
    if coming != already {
        tx.execute(
            "INSERT INTO event_people(event_uid, event_start, person_id, coming, created_at) \
             VALUES (?1, ?2, ?3, ?4, ifnull(?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))",
            params![uid, start, person, coming, since],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// `person` has nothing to do with `ev`, any time it repeats: the "no" to a question PM asked. Kept against
/// no "yes", unlike [`set_person`]'s, so that PM knows it was answered.
pub fn never_on(conn: &Connection, ev: &CalendarEvent, person: i64) -> Result<()> {
    let (uid, start, _) = target_of(ev, Reach::Every)?;
    conn.execute(
        "INSERT INTO event_people(event_uid, event_start, person_id, coming) VALUES (?1, ?2, ?3, 0) \
         ON CONFLICT(event_uid, event_start, person_id) DO UPDATE SET coming = 0",
        params![uid, start, person],
    )?;
    Ok(())
}

/// What a new event was made with, before the calendar has shown PM a row of it: `uid` is what the
/// service gave it. Everybody is put on every time it repeats.
pub fn keep_new(conn: &Connection, uid: &str, people: &[i64], days: Option<i64>) -> Result<()> {
    if uid.trim().is_empty() {
        return Err(Error::Other(NO_UID.into()));
    }
    let days = days.map(checked).transpose()?;
    let tx = conn.unchecked_transaction()?;
    for person in people {
        // Somebody deleted while the event was being made is left out, and doesn't cost the others theirs.
        tx.execute(
            "INSERT OR IGNORE INTO event_people(event_uid, event_start, person_id) \
             SELECT ?1, '', id FROM people WHERE id = ?2",
            params![uid, person],
        )?;
    }
    if let Some(days) = days {
        tx.execute(
            "INSERT OR REPLACE INTO event_reminders(event_uid, event_start, days_before) VALUES (?1, '', ?2)",
            params![uid, days],
        )?;
    }
    tx.commit()?;
    Ok(())
}

fn checked(days: i64) -> Result<i64> {
    if (0..=DAYS_MOST).contains(&days) {
        Ok(days)
    } else {
        Err(Error::Other(
            "A reminder can be up to a year before the event.".into(),
        ))
    }
}

/// The row that says when to remind of `ev`: its key, its days (`None`: never) and what was seen of it.
struct Said {
    uid: String,
    start: String,
    days: Option<i64>,
    seen_day: Option<String>,
}

fn said_of(conn: &Connection, ev: &CalendarEvent) -> Result<Option<Said>> {
    let mut stmt = conn.prepare(
        "SELECT days_before, seen_day FROM event_reminders WHERE event_uid = ?1 AND event_start = ?2",
    )?;
    for (uid, start) in keys_of(ev).unwrap_or_default() {
        let mut rows = stmt.query(params![uid, start])?;
        if let Some(r) = rows.next()? {
            let (days, seen_day) = (r.get(0)?, r.get(1)?);
            return Ok(Some(Said {
                uid,
                start,
                days,
                seen_day,
            }));
        }
    }
    Ok(None)
}

/// When PM reminds of `ev`, if it does.
pub fn remind_of(conn: &Connection, ev: &CalendarEvent) -> Result<Option<Remind>> {
    let (_, repeats) = occurrence_of(ev);
    Ok(said_of(conn, ev)?.and_then(|said| {
        Some(Remind {
            days: said.days?,
            only_this: repeats && !said.start.is_empty(),
        })
    }))
}

/// Remind of `ev` so many days before it, or not (`None`). A new choice is a new reminder: one already
/// waved away can come back.
pub fn set_remind(
    conn: &Connection,
    ev: &CalendarEvent,
    days: Option<i64>,
    reach: Reach,
) -> Result<()> {
    let days = days.map(checked).transpose()?;
    let (uid, start, own) = target_of(ev, reach)?;
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM event_reminders WHERE event_uid = ?1 AND event_start IN (?2, ?3)",
        params![uid, start, if own { &start } else { occurrence_of(ev).0 }],
    )?;
    if days.is_some() || remind_of(&tx, ev)?.is_some() {
        tx.execute(
            "INSERT INTO event_reminders(event_uid, event_start, days_before) VALUES (?1, ?2, ?3)",
            params![uid, start, days],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// An event PM reminds of now.
pub struct Due {
    pub event: CalendarEvent,
    /// Days until the day it starts; 0 is today, or under way since.
    pub days_left: i64,
}

/// What to remind of on `today`, the user's civil date in `zone`: soonest first, a series once, never one
/// the user declined. A quiet calendar's too: the user asked for this one by hand.
pub fn due(conn: &Connection, today: &str, zone: Tz) -> Result<Vec<Due>> {
    let mut out = Vec::new();
    let mut series = HashSet::new();
    for a in calendar::agenda_reminded(conn, DAYS_MOST, REMINDED_MOST, today)? {
        if a.declined {
            continue;
        }
        let ev = a.event;
        let Some(said) = said_of(conn, &ev)? else {
            continue;
        };
        let day = clock::zone_date_of(&ev.start, zone);
        let (Some(days), Some(left)) = (said.days, milestones::days_until(today, &day)) else {
            continue;
        };
        let left = (left as i64).max(0);
        if left > days || said.seen_day.is_some_and(|seen| day <= seen) {
            continue;
        }
        if uid_of(&ev).is_some_and(|uid| series.insert(uid.to_string())) {
            out.push(Due {
                event: ev,
                days_left: left,
            });
        }
    }
    Ok(out)
}

/// "Got it": no more of this one, nor of any of its series before it.
pub fn seen(conn: &Connection, ev: &CalendarEvent, zone: Tz) -> Result<()> {
    if let Some(said) = said_of(conn, ev)? {
        conn.execute(
            "UPDATE event_reminders SET seen_day = ?3 WHERE event_uid = ?1 AND event_start = ?2",
            params![said.uid, said.start, clock::zone_date_of(&ev.start, zone)],
        )?;
    }
    Ok(())
}

/// The mirrored row a page names, so a page never says a UID or a slot itself.
pub fn mirrored(conn: &Connection, event_id: &str) -> Result<CalendarEvent> {
    calendar::event_by_id(conn, event_id)?.ok_or_else(|| Error::Other(EVENT_GONE.into()))
}

/// Copy what is kept beside the event `uid` to the one its service made of it, `to_uid`, as
/// [`crate::event_projects::carry`] does its project (`series_id` as there). Whether anything was.
pub fn carry(conn: &Connection, uid: &str, series_id: Option<&str>, to_uid: &str) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let mut copied = 0;
    // Its own first: what the series it was split from says only fills in what is missing.
    let from = series_id.and_then(split_from);
    for (uid, whole_only) in std::iter::once((uid, false)).chain(from.as_deref().map(|f| (f, true)))
    {
        copied += tx.execute(
            "INSERT OR IGNORE INTO event_people(event_uid, event_start, person_id, coming, created_at) \
             SELECT ?2, event_start, person_id, coming, created_at FROM event_people \
              WHERE event_uid = ?1 AND (event_start = '' OR NOT ?3)",
            params![uid, to_uid, whole_only],
        )?;
        copied += tx.execute(
            "INSERT OR IGNORE INTO event_reminders(event_uid, event_start, days_before, seen_day) \
             SELECT ?2, event_start, days_before, seen_day FROM event_reminders \
              WHERE event_uid = ?1 AND (event_start = '' OR NOT ?3)",
            params![uid, to_uid, whole_only],
        )?;
    }
    tx.commit()?;
    Ok(copied > 0)
}

/// Whether anything is kept beside the event `uid` (Google's series `series_id`), or an occurrence of it.
pub fn any_on(conn: &Connection, uid: &str, series_id: Option<&str>) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM event_people WHERE coming = 1 \
                        AND (event_uid = ?1 OR (event_uid = ?2 AND event_start = ''))) \
             OR EXISTS(SELECT 1 FROM event_reminders WHERE days_before IS NOT NULL \
                        AND (event_uid = ?1 OR (event_uid = ?2 AND event_start = '')))",
        params![uid, series_id.and_then(split_from)],
        |r| r.get(0),
    )?)
}

/// Tell every window that who is on an event, or when PM reminds of it, may read differently. The one place
/// [`CHANGED`] is emitted. Call it once the DB guard is dropped.
pub fn announce_changed(app: &tauri::AppHandle) {
    use tauri::Emitter;
    let _ = app.emit(CHANGED, ());
}

#[cfg(test)]
#[path = "event_kept_tests.rs"]
mod tests;
