// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the person may want to remember of somebody before they meet them: for PM's own list to tick from, which a
//! mod of Atlas's asks for (`ui.pickPeople`, `people.pick`), and then the ticked things for that mod (INVARIANTS.md
//! I-40). Who is at an event comes from its guests, as `at_meeting` reads them, and from whoever the person put on
//! it with "@".
//!
//! **Nothing here goes to a mod by itself.** `commands/mod_people.rs`, the one file that may name this one, shows it
//! in PM's window and hands on what was ticked there. It is words to know somebody by: where they work, who they
//! are to the person, where they met. Never a phone number, an email address or an address, which are no help in a
//! conversation; somebody PM knows by nothing else isn't on the list. `scripts/check-contacts-write-fence.mjs` (rule
//! 12) holds the file to reading, and away from the network and the models.
//!
//! No contact value reaches a log or an error, and nothing here has a `Debug`.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::at_meeting::{invited, time};
use super::fold::{clean_text, email_key};
use super::meet::{add_guests, match_address, my_addresses, Guest, Reply};
use super::timeline::KIND_MET;
use super::{
    links, me, named_by_a_way_to_reach_them, search_people, KIND_LOCATION, KIND_NICKNAME,
    KIND_RELATION, KIND_SCHOOL, KIND_TO_YOU, KIND_WORK,
};
use crate::calendar::list_events_between;
use crate::error::Result;
use crate::event_kept;

/// The most people of one event, and that one search finds.
const AT_EVENT_MOST: usize = 60;
const FOUND_MOST: usize = 30;
/// The most things of one person, and how long each may be. Together they stay far under what one message to a mod
/// may be (`mods::api::limits::MAX_EVENT_BYTES`).
pub const FACTS_MOST: usize = 20;
const NAME_MAX: usize = 200;
const LABEL_MAX: usize = 60;
const TITLE_MAX: usize = 120;
const VALUE_MAX: usize = 200;
const NOTES_MAX: usize = 600;

/// One thing PM knows of somebody.
#[derive(Clone, Serialize)]
pub struct Fact {
    /// What it is ticked by: its kind, and for one of several its row.
    pub id: String,
    pub kind: &'static str,
    /// What a relation is called ("Sister"); empty for the other kinds.
    pub label: String,
    pub value: String,
    /// What they do at the work in `value`.
    pub title: Option<String>,
    /// A day, a month or a year, as PM stores one.
    pub on: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct Someone {
    /// `people.uid`, which means nothing outside this vault.
    pub key: String,
    pub name: String,
    pub facts: Vec<Fact>,
}

/// Who is at an event.
#[derive(Serialize)]
pub struct AtEvent {
    pub title: String,
    pub people: Vec<Someone>,
    /// Guests who aren't in the address book, by the name on the invitation.
    pub others: Vec<String>,
}

/// What was ticked of one person.
#[derive(Deserialize)]
pub struct Ticked {
    pub key: String,
    pub facts: Vec<String>,
}

/// One line of at most `most` characters.
fn cut(text: &str, most: usize) -> String {
    clean_text(text).chars().take(most).collect()
}

/// Whoever is at the event of this iCal id that starts at `start`, but the person and those who declined. `None` when
/// PM has no such event any more.
pub fn at_event(conn: &Connection, uid: &str, start: &str) -> Result<Option<AtEvent>> {
    let same = |other: &str| {
        other == start
            || time(other)
                .zip(time(start))
                .is_some_and(|(theirs, ours)| theirs == ours)
    };
    let mut copies = list_events_between(conn, None, None, Some(uid))?;
    copies.retain(|ev| same(&ev.start));
    let Some(first) = copies.first() else {
        return Ok(None);
    };
    let title = cut(&first.summary, VALUE_MAX);
    let mine = my_addresses(conn)?;
    let (mut guests, mut seen): (Vec<Guest>, _) = (Vec::new(), HashMap::new());
    let mut there: Vec<i64> = Vec::new();
    for ev in &copies {
        add_guests(&mut guests, &mut seen, &ev.attendees, &mine);
        for coming in event_kept::people_on(conn, ev)? {
            there.push(coming.person);
        }
    }
    let mut others = Vec::new();
    for guest in guests.iter().filter(|g| g.reply != Some(Reply::No)) {
        match match_address(conn, &email_key(&guest.email))?.live {
            Some((id, _)) => there.push(id),
            None => {
                others.extend(invited(&guest.name, &guest.email).map(|a| cut(&a.name, NAME_MAX)))
            }
        }
    }
    let mut once = HashSet::new();
    there.retain(|id| once.insert(*id));
    let mut people = Vec::new();
    for id in there {
        people.extend(someone(conn, id)?);
    }
    people.truncate(AT_EVENT_MOST);
    others.sort();
    others.dedup();
    others.truncate(AT_EVENT_MOST - people.len());
    Ok(Some(AtEvent {
        title,
        people,
        others,
    }))
}

/// People of the address book by the words of their name, nickname or company; the first ones without any words.
pub fn find(conn: &Connection, words: &str) -> Result<Vec<Someone>> {
    let mut found = Vec::new();
    for row in search_people(conn, words, FOUND_MOST)? {
        found.extend(someone(conn, row.id)?);
    }
    Ok(found)
}

/// Those of `ticked` who are still there, each with what was ticked and no more.
pub fn ticked(conn: &Connection, ticked: &[Ticked]) -> Result<Vec<Someone>> {
    let mut stmt = conn.prepare("SELECT id FROM people WHERE uid = ?1")?;
    let mut all = Vec::new();
    for asked in ticked {
        let id: Option<i64> = stmt
            .query_map(params![asked.key], |r| r.get(0))?
            .next()
            .transpose()?;
        let Some(mut one) = id.map(|id| someone(conn, id)).transpose()?.flatten() else {
            continue;
        };
        one.facts.retain(|fact| asked.facts.contains(&fact.id));
        all.push(one);
    }
    Ok(all)
}

/// Somebody with what PM knows of them. `None` for the person themselves, for somebody in Trash, and for a record
/// without a name.
fn someone(conn: &Connection, id: i64) -> Result<Option<Someone>> {
    if me::me(conn)? == Some(id) {
        return Ok(None);
    }
    let mut stmt = conn.prepare_cached(
        "SELECT uid, display_name, birthday, met_where, met_on, notes FROM people \
          WHERE id = ?1 AND trashed_at IS NULL",
    )?;
    type Row = (
        String,
        String,
        Option<String>,
        String,
        Option<String>,
        String,
    );
    let row: Option<Row> = stmt
        .query_map(params![id], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })?
        .next()
        .transpose()?;
    let Some((key, name, born_on, met_where, met_on, notes)) = row else {
        return Ok(None);
    };
    if named_by_a_way_to_reach_them(conn, &key, &name)? {
        return Ok(None);
    }
    let one = |kind: &'static str, value: String, on: Option<String>| Fact {
        id: kind.to_owned(),
        kind,
        label: String::new(),
        value,
        title: None,
        on,
    };
    let mut facts = details(conn, id)?;
    let met_where = cut(&met_where, VALUE_MAX);
    if !met_where.is_empty() || met_on.is_some() {
        facts.push(one("met", met_where, met_on));
    }
    facts.extend(last_met(conn, id)?);
    if born_on.is_some() {
        facts.push(one("birthday", String::new(), born_on));
    }
    facts.truncate(FACTS_MOST - 1);
    let notes = cut(&notes, NOTES_MAX);
    if !notes.is_empty() {
        facts.push(one("notes", notes, None));
    }
    Ok(Some(Someone {
        key,
        name: cut(&name, NAME_MAX),
        facts,
    }))
}

/// Their work, who they are to the person and to others, what they are called, where they are now and where they went
/// to school. What is over isn't told.
fn details(conn: &Connection, id: i64) -> Result<Vec<Fact>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id, kind, label, value, CASE WHEN json_valid(parts) THEN json_extract(parts, '$.title') END, \
                from_date \
           FROM person_details \
          WHERE person_id = ?1 AND (kind IN (?2, ?3, ?4, ?5) OR (kind IN (?6, ?7) AND to_date IS NULL)) \
          ORDER BY CASE kind WHEN ?6 THEN 0 WHEN ?2 THEN 1 WHEN ?3 THEN 2 WHEN ?4 THEN 3 WHEN ?7 THEN 4 ELSE 5 END, \
                   position, id",
    )?;
    let kinds = params![
        id,
        KIND_TO_YOU,
        KIND_RELATION,
        KIND_NICKNAME,
        KIND_SCHOOL,
        KIND_WORK,
        KIND_LOCATION
    ];
    let mut facts = Vec::new();
    let mut rows = stmt.query(kinds)?;
    while let Some(row) = rows.next()? {
        let (at, kind): (i64, String) = (row.get(0)?, row.get(1)?);
        let kind = match kind.as_str() {
            KIND_TO_YOU => "toYou",
            KIND_RELATION => "relation",
            KIND_NICKNAME => "nickname",
            KIND_SCHOOL => "school",
            KIND_WORK => "work",
            _ => "location",
        };
        let fact = Fact {
            id: format!("{kind}:{at}"),
            kind,
            label: match kind {
                "relation" => cut(&row.get::<_, String>(2)?, LABEL_MAX),
                _ => String::new(),
            },
            value: cut(&row.get::<_, String>(3)?, VALUE_MAX),
            // A title that isn't text is somebody else's JSON, and no reason to lose the person.
            title: row
                .get::<_, String>(4)
                .ok()
                .filter(|_| kind == "work")
                .map(|title| cut(&title, TITLE_MAX))
                .filter(|title| !title.is_empty()),
            on: row
                .get::<_, Option<String>>(5)?
                .filter(|_| kind == "location"),
        };
        if !fact.value.is_empty() || fact.title.is_some() {
            facts.push(fact);
        }
    }
    // Written on the other one's record: "Sister of Ada".
    for other in links::related_to(conn, id)? {
        if other.is_me || other.label.trim().is_empty() {
            continue;
        }
        facts.push(Fact {
            id: format!("relationOf:{}", other.id),
            kind: "relationOf",
            label: cut(&other.label, LABEL_MAX),
            value: cut(&other.name, NAME_MAX),
            title: None,
            on: None,
        });
    }
    Ok(facts)
}

/// When they last met, and at what.
fn last_met(conn: &Connection, id: i64) -> Result<Option<Fact>> {
    let mut stmt = conn.prepare_cached(
        "SELECT i.on_date, COALESCE(i.event_title, '') \
           FROM interaction_people ip JOIN interactions i ON i.id = ip.interaction_id \
          WHERE ip.person_id = ?1 AND i.kind = ?2 ORDER BY i.on_date DESC, i.id DESC LIMIT 1",
    )?;
    let last = stmt
        .query_map(params![id, KIND_MET], |r| {
            Ok(Fact {
                id: "lastMet".into(),
                kind: "lastMet",
                label: String::new(),
                value: cut(&r.get::<_, String>(1)?, VALUE_MAX),
                title: None,
                on: r.get(0)?,
            })
        })?
        .next()
        .transpose()?;
    Ok(last)
}

#[cfg(test)]
#[path = "for_remembering_tests.rs"]
mod tests;
