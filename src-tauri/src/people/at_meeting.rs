// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who was at a meeting PM recorded, as far as the calendar knows: the names the reader offers for its
//! speakers. For the user's own eyes. No model reads it, and a name reaches the document only once the user
//! has picked it there.
//!
//! The event is the one whose time fits the recording's best, in a calendar that isn't quiet, that the user
//! didn't decline, with somebody else on it. Its people are its guests who didn't decline, whoever
//! the user put on it with "@", and the user.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::fold::{clean_text, email_key};
use super::meet::{
    add_guests, match_address, my_addresses, names_the_user, the_user, Guest, Reply, ORDINARY,
};
use super::timeline::clip;
use super::{KIND_NICKNAME, VALUE_MAX};
use crate::calendar::{list_events_between, CalendarEvent};
use crate::error::Result;
use crate::event_kept;
use crate::event_projects::uid_of;

/// A recording stopped this long before its event began, or begun this long after it ended, is still of it.
const NEAR_MIN: i64 = 15;
/// An event that doesn't name the user counts for this much of what it would.
const THEIRS: f64 = 0.25;
/// The most people one meeting offers.
const MOST: usize = 30;

/// Somebody who was there.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct Attended {
    pub name: String,
    /// What the others may have called them: their first name, and their nicknames.
    pub called: Vec<String>,
    /// The user.
    pub you: bool,
}

/// The event a recording was of.
#[derive(Serialize)]
pub struct AtMeeting {
    pub title: String,
    pub people: Vec<Attended>,
}

/// One event, however many calendars show it.
struct Found {
    /// Each with the address of its calendar's account.
    copies: Vec<(CalendarEvent, Option<String>)>,
    /// The user is on it: a colleague's calendar shows meetings they aren't at.
    names_you: bool,
    /// Seconds it shares with the recording; below zero, how far from it.
    shares: i64,
    lasts: i64,
}

impl Found {
    /// How well it fits: an hour's meeting fits its recording better than the day of the conference it is in,
    /// which also holds the minutes before it began.
    fn fits(&self) -> f64 {
        let shares = self.shares as f64;
        if shares <= 0.0 {
            return shares;
        }
        let whose = if self.names_you { 1.0 } else { THEIRS };
        whose * shares * shares / self.lasts.max(1) as f64
    }
}

pub(super) fn time(text: &str) -> Option<DateTime<Utc>> {
    let at = DateTime::parse_from_rfc3339(text).ok()?;
    Some(at.with_timezone(&Utc))
}

/// The events near a recording, the likeliest first.
fn near(
    conn: &Connection,
    began: DateTime<Utc>,
    ended: DateTime<Utc>,
    mine: &HashSet<String>,
) -> Result<Vec<Found>> {
    let rfc = |t: DateTime<Utc>| t.to_rfc3339_opts(SecondsFormat::Secs, true);
    let accounts: HashMap<String, Option<String>> = conn
        .prepare(
            "SELECT c.id, s.account_email \
               FROM calendars c LEFT JOIN connector_sources s ON s.id = c.source_id \
              WHERE c.quiet = 0",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let around = Duration::minutes(NEAR_MIN);
    let (from, to) = (rfc(began - around), rfc(ended + around));
    let mut at: HashMap<(String, DateTime<Utc>), usize> = HashMap::new();
    let mut found: Vec<Found> = Vec::new();
    for ev in list_events_between(conn, Some(&from), Some(&to), None)? {
        let kind = ev.event_type.as_deref().unwrap_or_default();
        let Some(account) = accounts.get(&ev.calendar_id) else {
            continue;
        };
        if ev.all_day || !["", ORDINARY].contains(&kind) {
            continue;
        }
        let Some(start) = time(&ev.start) else {
            continue;
        };
        let end = ev.end.as_deref().and_then(time).unwrap_or(start);
        let key = (uid_of(&ev).unwrap_or(&ev.id).to_owned(), start);
        let slot = *at.entry(key).or_insert_with(|| {
            found.push(Found {
                copies: Vec::new(),
                names_you: false,
                shares: (end.min(ended) - start.max(began)).num_seconds(),
                lasts: (end - start).num_seconds(),
            });
            found.len() - 1
        });
        let account = account.as_deref().map(email_key).filter(|a| !a.is_empty());
        // An event with somebody on it by "@" is the user's own, even if nobody was invited.
        found[slot].names_you |= names_the_user(&ev.attendees, account.as_deref(), mine)
            || !event_kept::people_on(conn, &ev)?.is_empty();
        found[slot].copies.push((ev, account));
    }
    found.sort_by(|a, b| b.fits().total_cmp(&a.fits()));
    Ok(found)
}

/// A contact by name; `None` for somebody in Trash.
fn contact(conn: &Connection, id: i64) -> Result<Option<Attended>> {
    let named = conn
        .query_row(
            "SELECT display_name, given_name FROM people WHERE id = ?1 AND trashed_at IS NULL",
            params![id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .optional()?;
    let Some((name, given)) = named else {
        return Ok(None);
    };
    let mut called = match given.filter(|g| !g.trim().is_empty()) {
        Some(given) => vec![given],
        None => first_name(&name),
    };
    let mut stmt =
        conn.prepare_cached("SELECT value FROM person_details WHERE person_id = ?1 AND kind = ?2")?;
    for nickname in stmt.query_map(params![id, KIND_NICKNAME], |r| r.get(0))? {
        called.push(nickname?);
    }
    Ok(Some(Attended {
        name,
        called,
        you: false,
    }))
}

/// The first name in "Sam Lee".
fn first_name(name: &str) -> Vec<String> {
    let first = name.split_whitespace().next();
    first.map(str::to_owned).into_iter().collect()
}

/// "Sam Lee" for "Lee, Sam", as offices write it.
fn in_order(name: &str) -> String {
    match name.split_once(", ") {
        Some((family, given)) if !family.contains(' ') && !given.contains(',') => {
            format!("{given} {family}")
        }
        _ => name.to_owned(),
    }
}

/// "Sam Lee" for `sam.lee@…`: many calendars know a guest by address alone, and nobody wants an address in
/// a transcript.
fn from_address(email: &str) -> String {
    let before = email.split(['@', '+']).next().unwrap_or_default();
    let words = before
        .split(|c: char| !c.is_alphabetic())
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut letters = w.chars();
            let first = letters.next().into_iter().flat_map(char::to_uppercase);
            first.chain(letters).collect::<String>()
        });
    words.collect::<Vec<_>>().join(" ")
}

/// A guest as the invitation has them.
pub(super) fn invited(name: &str, email: &str) -> Option<Attended> {
    let name = match name.trim() {
        // Some calendars give the address for the name.
        name if name.is_empty() || name.contains('@') => from_address(email),
        name => in_order(name),
    };
    (!name.is_empty()).then(|| Attended {
        called: first_name(&name),
        name,
        you: false,
    })
}

/// Everybody at `meeting`, the user first. `None` when it has nobody else, or the user declined it.
fn people_at(
    conn: &Connection,
    meeting: &Found,
    mine: &HashSet<String>,
) -> Result<Option<Vec<Attended>>> {
    let mut guests: Vec<Guest> = Vec::new();
    let mut at = HashMap::new();
    let (mut named, mut declined) = (false, true);
    let mut you = None;
    let mut there: Vec<i64> = Vec::new();
    for (ev, account) in &meeting.copies {
        if let Some(me) = the_user(&ev.attendees, account.as_deref()) {
            named = true;
            declined &= me.response.as_deref() == Some("declined");
            let name = clip(
                &clean_text(me.name.as_deref().unwrap_or_default()),
                VALUE_MAX,
            );
            you = you.or((!name.is_empty() && !name.contains('@')).then_some(name));
        }
        add_guests(&mut guests, &mut at, &ev.attendees, mine);
        for coming in event_kept::people_on(conn, ev)? {
            if !there.contains(&coming.person) {
                there.push(coming.person);
            }
        }
    }
    if named && declined {
        return Ok(None);
    }
    let me = super::me::me(conn)?;
    let mut people: Vec<Attended> = Vec::new();
    for guest in guests
        .iter()
        .filter(|g| g.reply != Some(Reply::No))
        .take(MOST)
    {
        match match_address(conn, &email_key(&guest.email))?.live {
            Some((id, _)) => {
                if !there.contains(&id) {
                    there.push(id);
                }
            }
            None => people.extend(invited(&guest.name, &guest.email)),
        }
    }
    for id in there.into_iter().filter(|id| Some(*id) != me) {
        people.extend(contact(conn, id)?);
    }
    if people.is_empty() {
        return Ok(None);
    }
    people.truncate(MOST);
    let me = match me {
        Some(id) => contact(conn, id)?,
        None => you.and_then(|name| invited(&name, "")),
    };
    if let Some(me) = me {
        people.insert(0, Attended { you: true, ..me });
    }
    Ok(Some(people))
}

/// The event a recording from `began` to `ended` was of, and who was there.
pub fn of_recording(
    conn: &Connection,
    began: DateTime<Utc>,
    ended: DateTime<Utc>,
) -> Result<Option<AtMeeting>> {
    let mine = my_addresses(conn)?;
    for meeting in near(conn, began, ended, &mine)? {
        if let Some(people) = people_at(conn, &meeting, &mine)? {
            let title = clip(&clean_text(&meeting.copies[0].0.summary), VALUE_MAX);
            return Ok(Some(AtMeeting { title, people }));
        }
    }
    Ok(None)
}

#[cfg(test)]
#[path = "at_meeting_tests.rs"]
mod tests;
