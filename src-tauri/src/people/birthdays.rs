// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whose birthdays the Calendar draws (#1722): everybody in PM with one, and which birthday on a calendar is
//! whose, so that nobody's shows twice. For the user's own eyes: no model reads it, nothing of it goes to a
//! calendar or a log, and nothing here has a `Debug`.
//!
//! A birthday on a calendar belongs to somebody when Google took it from their contact in the same account,
//! when it is the account owner's own, or when the user put them on the event ([`crate::event_kept`]). For
//! the rest PM looks for one person's whole name in the title, and the details ask; a "no" is kept as they
//! not being on the event.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::Serialize;

use super::fold::fold_key;
use super::name_check::{is_in, split};
use super::{me, LeapDay};
use crate::calendar::{account_email_of, SpecialDate};
use crate::error::Result;

/// A birthday a calendar keeps.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct OnCalendar {
    /// The event's iCal id, which every year of it shares.
    pub uid: String,
    pub calendar_id: String,
    /// The date is the contact's: it changes with the person, and nowhere else.
    pub from_contact: bool,
    /// `MM-DD`.
    pub day: String,
}

/// Someone with a birthday, or whom a birthday on a calendar belongs to.
#[derive(Serialize)]
pub struct PersonBirthday {
    pub id: i64,
    #[serde(rename = "uid")]
    pub ident: String,
    pub name: String,
    #[serde(rename = "birthday")]
    pub born_on: Option<String>,
    pub leap_day: Option<LeapDay>,
    pub is_me: bool,
    pub events: Vec<OnCalendar>,
}

/// A birthday nobody is known for, and who it could be.
#[derive(Serialize)]
pub struct Ask {
    pub uid: String,
    pub person: i64,
}

#[derive(Serialize)]
pub struct Birthdays {
    pub people: Vec<PersonBirthday>,
    pub asks: Vec<Ask>,
}

/// One birthday event of the mirror, once however many years of it there are.
struct Kept {
    uid: String,
    calendar_id: String,
    account: Option<String>,
    title: String,
    day: String,
    date: SpecialDate,
}

fn kept(conn: &Connection) -> Result<Vec<Kept>> {
    let mut stmt = conn.prepare(
        "SELECT e.uid, e.calendar_id, c.source_id, e.summary, substr(max(e.start), 6, 5), e.special_date \
           FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id \
          WHERE e.special_date IS NOT NULL AND e.uid IS NOT NULL AND e.all_day = 1 \
          GROUP BY e.calendar_id, e.uid ORDER BY e.calendar_id, e.uid",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(uid, calendar_id, source, title, day, date)| {
            let date: SpecialDate = serde_json::from_str(&date).ok()?;
            // An anniversary is somebody's too, and isn't their birthday.
            matches!(date.kind.as_str(), "birthday" | "self").then(|| Kept {
                uid,
                calendar_id,
                account: account_email_of(&source).map(|a| a.to_lowercase()),
                title,
                day,
                date,
            })
        })
        .collect())
}

/// What the user said of who is on the events that are birthdays: by the event, each person and the answer.
fn said(conn: &Connection) -> Result<HashMap<String, Vec<(i64, bool)>>> {
    let mut stmt = conn.prepare(
        "SELECT event_uid, person_id, coming FROM event_people \
          WHERE event_start = '' AND event_uid IN \
            (SELECT uid FROM calendar_events WHERE special_date IS NOT NULL) \
          ORDER BY created_at, person_id",
    )?;
    let mut out: HashMap<String, Vec<(i64, bool)>> = HashMap::new();
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        out.entry(r.get(0)?)
            .or_default()
            .push((r.get(1)?, r.get(2)?));
    }
    Ok(out)
}

/// The one person whose whole name is in `title`, without those in `not`. Of several the longest name, so
/// "Sam Okafor" isn't taken for "Sam"; two people of one name are nobody.
fn named(title: &str, people: &[(i64, String)], not: &HashSet<i64>) -> Option<i64> {
    let text = fold_key(title);
    let words = split(&text);
    let mut best: Option<(usize, i64)> = None;
    let mut twice = false;
    for (id, name) in people {
        if not.contains(id) || !is_in(name, &text, &words) {
            continue;
        }
        let long = name.chars().count();
        match best {
            Some((had, _)) if had > long => {}
            Some((had, _)) if had == long => twice = true,
            _ => {
                best = Some((long, *id));
                twice = false;
            }
        }
    }
    best.filter(|_| !twice).map(|(_, id)| id)
}

pub fn birthdays(conn: &Connection) -> Result<Birthdays> {
    let me = me::me(conn)?;
    let mut people: Vec<PersonBirthday> = conn
        .prepare(
            "SELECT id, uid, display_name, birthday, leap_day FROM people \
              WHERE trashed_at IS NULL ORDER BY sort_key, id",
        )?
        .query_map([], |r| {
            let id = r.get(0)?;
            Ok(PersonBirthday {
                id,
                ident: r.get(1)?,
                name: r.get(2)?,
                born_on: r.get(3)?,
                leap_day: r
                    .get::<_, Option<String>>(4)?
                    .as_deref()
                    .and_then(LeapDay::from_word),
                is_me: me == Some(id),
                events: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let at: HashMap<i64, usize> = people.iter().enumerate().map(|(i, p)| (p.id, i)).collect();
    let names: Vec<(i64, String)> = people.iter().map(|p| (p.id, fold_key(&p.name))).collect();

    let mut of_contact = conn.prepare(
        "SELECT person_id FROM person_sources \
          WHERE provider = 'google' AND account = ?1 AND external_id = ?2 AND person_id IS NOT NULL",
    )?;
    let said = said(conn)?;
    let none = Vec::new();
    let mut asks: Vec<Ask> = Vec::new();
    for k in kept(conn)? {
        let answers = said.get(&k.uid).unwrap_or(&none);
        let linked = match (&k.date.contact, &k.account) {
            (Some(contact), Some(account)) => of_contact
                .query_map(params![account, contact], |r| r.get::<_, i64>(0))?
                .next()
                .transpose()?,
            _ => None,
        }
        .filter(|id| at.contains_key(id));
        let own = (k.date.kind == "self").then_some(me).flatten();
        let chosen = || {
            answers
                .iter()
                .find(|(id, yes)| *yes && at.contains_key(id))
                .map(|(id, _)| *id)
        };
        if let Some(i) = linked.or(own).or_else(chosen).and_then(|id| at.get(&id)) {
            people[*i].events.push(OnCalendar {
                uid: k.uid,
                calendar_id: k.calendar_id,
                from_contact: linked.is_some(),
                day: k.day,
            });
            continue;
        }
        let not: HashSet<i64> = answers
            .iter()
            .filter(|(_, yes)| !yes)
            .map(|(id, _)| *id)
            .collect();
        if k.date.kind == "self" || asks.iter().any(|a| a.uid == k.uid) {
            continue;
        }
        if let Some(person) = named(&k.title, &names, &not) {
            asks.push(Ask { uid: k.uid, person });
        }
    }
    let asked: HashSet<i64> = asks.iter().map(|a| a.person).collect();
    people.retain(|p| p.born_on.is_some() || !p.events.is_empty() || asked.contains(&p.id));
    Ok(Birthdays { people, asks })
}

#[cfg(test)]
#[path = "birthdays_tests.rs"]
mod tests;
