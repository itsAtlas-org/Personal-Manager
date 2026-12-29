// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The one read of the address book the assistant has (#1441, I-40): the people who matter now, each as
//! one line with everything PM knows of them. Atlas decided on 29-12-2026 that the assistant may read
//! every contact and every detail, on a cloud model as well as a local one, so a line may leave this
//! computer. The screen says so where the assistant is switched on, and a switch there stops it.
//!
//! `scripts/check-contacts-write-fence.mjs` holds this file to that (rule 10): it writes nothing, it names
//! nothing that reaches the network or a model, and only `assistant/gather.rs` may name it, for this one
//! function. A mod and the MCP server still get nothing from here.
//!
//! **Not everybody.** An address book can hold thousands of people, so this is those in the events of the
//! next days, with a birthday soon, seen or added since the last look, or linked to a project that is
//! going on. The others are only counted. Nobody in Trash is either.
//!
//! No contact value reaches a log or an error, and nothing here has a `Debug`.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Datelike, Days, NaiveDate};
use rusqlite::{params, Connection};

use super::fold::{email_key, fold_key};
use super::partial_date::born_on_in;
use super::{me, name_check, LeapDay, KIND_EMAIL, KIND_NICKNAME, KIND_TO_YOU};
use crate::error::Result;

/// How far ahead a birthday counts as soon.
const BIRTHDAY_DAYS: u64 = 14;
/// The most people one bundle reads in full.
const PEOPLE_MOST: usize = 60;
/// The most details, meetings and characters of each that one line takes.
const DETAILS_MOST: usize = 24;
const MEETINGS_MOST: usize = 3;
const VALUE_MOST: usize = 160;
const NOTES_MOST: usize = 300;

/// What is going on, which decides who matters.
pub struct Now<'a> {
    pub today: NaiveDate,
    /// The guests' addresses and the titles of the events of the next days.
    pub guests: &'a [String],
    pub titles: &'a [String],
    /// The projects that aren't archived.
    pub projects: &'a [String],
    /// The last look, as PM stores an instant. `None` is a first look.
    pub since: Option<&'a str>,
}

/// One person who matters, as a line.
pub struct Known {
    /// 0 is who matters most.
    pub rank: u8,
    /// The one project they are linked to, when it is exactly one.
    pub project: Option<String>,
    /// Their permanent id, which opens their record, and their name.
    pub uid: String,
    pub name: String,
    pub line: String,
}

/// Who matters now, and how many others there are.
pub struct People {
    pub known: Vec<Known>,
    pub others: usize,
}

struct Row {
    id: i64,
    uid: String,
    name: String,
    given: Option<String>,
    born_on: Option<String>,
    leap: Option<LeapDay>,
    met_where: String,
    met_on: Option<String>,
    notes: String,
    added: String,
}

struct Detail {
    kind: String,
    label: String,
    value: String,
    title: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

/// Those who matter now, the most pressing first.
pub fn who_matters(conn: &Connection, now: &Now<'_>) -> Result<People> {
    let rows = everybody(conn)?;
    let you = me::me(conn)?;
    let guests = guests_of(conn, now.guests)?;
    let named = named_in(conn, &rows, now.titles)?;
    let projects = projects_of(conn, now.projects)?;
    let seen = seen_since(conn, now.since)?;

    let mut chosen: Vec<(u8, String, &Row)> = Vec::new();
    for row in &rows {
        let mut why: Vec<String> = Vec::new();
        let mut rank = u8::MAX;
        let mut because = |of: u8, words: String| {
            rank = rank.min(of);
            why.push(words);
        };
        if you == Some(row.id) {
            because(0, "this is the user".into());
        }
        if guests.contains(&row.id) {
            because(0, "a guest at an event in the next days".into());
        } else if named.contains(&row.id) && you != Some(row.id) {
            because(
                1,
                "their name is in the title of an event in the next days".into(),
            );
        }
        if let Some(day) = row
            .born_on
            .as_deref()
            .and_then(|b| birthday(b, row.leap, now.today))
        {
            because(1, format!("birthday on {day}"));
        }
        if seen.contains(&row.id) {
            because(1, "seen or spoken to since the last look".into());
        } else if now.since.is_some_and(|since| row.added.as_str() >= since) {
            because(2, "added since the last look".into());
        }
        if projects.contains_key(&row.id) {
            because(3, "on a project".into());
        }
        if rank < u8::MAX {
            chosen.push((rank, why.join(", "), row));
        }
    }
    chosen.sort_by_key(|(rank, _, _)| *rank);
    chosen.truncate(PEOPLE_MOST);
    let others = rows.len() - chosen.len();

    let mut known = Vec::with_capacity(chosen.len());
    for (rank, why, row) in chosen {
        let theirs = projects.get(&row.id).map(Vec::as_slice).unwrap_or_default();
        known.push(Known {
            rank,
            project: match theirs {
                [one] if rank == 3 => Some(one.clone()),
                _ => None,
            },
            uid: row.uid.clone(),
            name: row.name.clone(),
            line: line_of(conn, row, &why, theirs)?,
        });
    }
    Ok(People { known, others })
}

fn everybody(conn: &Connection) -> Result<Vec<Row>> {
    let mut stmt = conn.prepare(
        "SELECT id, display_name, given_name, birthday, met_where, met_on, notes, created_at, leap_day, uid \
           FROM people WHERE trashed_at IS NULL ORDER BY sort_key, id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Row {
            id: r.get(0)?,
            uid: r.get(9)?,
            name: r.get(1)?,
            given: r.get(2)?,
            born_on: r.get(3)?,
            leap: r
                .get::<_, Option<String>>(8)?
                .and_then(|w| LeapDay::from_word(&w)),
            met_where: r.get(4)?,
            met_on: r.get(5)?,
            notes: r.get(6)?,
            added: r.get(7)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Whose address is among `guests`.
fn guests_of(conn: &Connection, guests: &[String]) -> Result<HashSet<i64>> {
    let mut stmt =
        conn.prepare("SELECT person_id FROM person_details WHERE kind = ?1 AND value_key = ?2")?;
    let mut out = HashSet::new();
    for key in guests
        .iter()
        .map(|g| email_key(g))
        .filter(|k| !k.is_empty())
    {
        for id in stmt.query_map(params![KIND_EMAIL, key], |r| r.get(0))? {
            out.insert(id?);
        }
    }
    Ok(out)
}

/// Whose first name, nickname or whole name is in one of `titles`, as whole words.
fn named_in(conn: &Connection, rows: &[Row], titles: &[String]) -> Result<HashSet<i64>> {
    let text = fold_key(&titles.join(" / "));
    if text.is_empty() {
        return Ok(HashSet::new());
    }
    let said = name_check::split(&text);
    let is_said = |name: &str| name_check::is_in(&fold_key(name), &text, &said);
    let mut out: HashSet<i64> = rows
        .iter()
        .filter(|r| is_said(&r.name) || r.given.as_deref().is_some_and(is_said))
        .map(|r| r.id)
        .collect();
    let mut stmt = conn.prepare("SELECT person_id, value FROM person_details WHERE kind = ?1")?;
    let nicknames = stmt.query_map([KIND_NICKNAME], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in nicknames {
        let (id, value) = row?;
        if is_said(&value) {
            out.insert(id);
        }
    }
    Ok(out)
}

/// The projects that are going on, by the people linked to them.
fn projects_of(conn: &Connection, going_on: &[String]) -> Result<HashMap<i64, Vec<String>>> {
    let going_on: HashSet<&str> = going_on.iter().map(String::as_str).collect();
    let mut stmt = conn.prepare(
        "SELECT person_id, project_name FROM person_projects ORDER BY person_id, project_name",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    let mut out: HashMap<i64, Vec<String>> = HashMap::new();
    for row in rows {
        let (id, project) = row?;
        if going_on.contains(project.as_str()) {
            out.entry(id).or_default().push(project);
        }
    }
    Ok(out)
}

/// Who has something on their timeline that was written down since the last look.
fn seen_since(conn: &Connection, since: Option<&str>) -> Result<HashSet<i64>> {
    let Some(since) = since else {
        return Ok(HashSet::new());
    };
    let mut stmt = conn.prepare(
        "SELECT ip.person_id FROM interaction_people ip \
           JOIN interactions i ON i.id = ip.interaction_id WHERE i.created_at >= ?1",
    )?;
    let ids = stmt.query_map([since], |r| r.get(0))?;
    Ok(ids.collect::<std::result::Result<_, _>>()?)
}

/// The date of the next birthday when it is soon.
fn birthday(born_on: &str, answer: Option<LeapDay>, today: NaiveDate) -> Option<NaiveDate> {
    let last = today.checked_add_days(Days::new(BIRTHDAY_DAYS))?;
    [today.year(), today.year() + 1]
        .into_iter()
        .filter_map(|year| {
            let on = born_on_in(born_on, answer, u16::try_from(year).ok()?)?;
            NaiveDate::from_ymd_opt(year, on.month?.into(), on.day?.into())
        })
        .find(|d| (today..=last).contains(d))
}

fn cut(text: &str, most: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= most {
        return flat;
    }
    let cut: String = flat.chars().take(most - 1).collect();
    format!("{}…", cut.trim_end())
}

/// Everything PM knows of one person, the most useful first, since a small model gets only the start.
fn line_of(conn: &Connection, row: &Row, why: &str, projects: &[String]) -> Result<String> {
    let details = details_of(conn, row.id)?;
    let mut said: Vec<String> = Vec::new();
    let to_you: Vec<&str> = details
        .iter()
        .filter(|d| d.kind == KIND_TO_YOU)
        .map(|d| d.value.as_str())
        .collect();
    if !to_you.is_empty() {
        said.push(format!(
            "the user's {}",
            cut(&to_you.join(", "), VALUE_MOST)
        ));
    }
    said.push(why.to_owned());
    let labels = labels_of(conn, row.id)?;
    if !labels.is_empty() {
        said.push(format!("labels: {}", cut(&labels.join(", "), VALUE_MOST)));
    }
    if !projects.is_empty() {
        said.push(format!(
            "projects: {}",
            cut(&projects.join(", "), VALUE_MOST)
        ));
    }
    said.extend(meetings_of(conn, row.id)?);
    if let Some(born) = &row.born_on {
        said.push(format!("born {born}"));
    }
    for d in details
        .iter()
        .filter(|d| d.kind != KIND_TO_YOU)
        .take(DETAILS_MOST)
    {
        said.push(detail_words(d));
    }
    if !row.met_where.trim().is_empty() || row.met_on.is_some() {
        let on = row.met_on.as_deref().unwrap_or_default();
        said.push(format!(
            "first met: {}",
            cut(&format!("{} {on}", row.met_where), VALUE_MOST)
        ));
    }
    if !row.notes.trim().is_empty() {
        said.push(format!("notes: {}", cut(&row.notes, NOTES_MOST)));
    }
    Ok(format!("{}: {}", cut(&row.name, 80), said.join("; ")))
}

fn detail_words(d: &Detail) -> String {
    let kind = match d.kind.as_str() {
        "location" => "is now in",
        "web" => "link",
        "former_name" => "former name",
        "custom" => "other",
        "relation" => "related to",
        other => other,
    };
    let mut words = String::from(kind);
    if !d.label.trim().is_empty() {
        words.push_str(&format!(" ({})", cut(&d.label, 40)));
    }
    words.push(' ');
    if let Some(title) = d.title.as_deref().filter(|t| !t.trim().is_empty()) {
        words.push_str(&format!("{} at ", cut(title, 80)));
    }
    words.push_str(&cut(&d.value, VALUE_MOST));
    match (&d.from, &d.to) {
        (Some(from), Some(to)) => words.push_str(&format!(" ({from} to {to})")),
        (Some(from), None) => words.push_str(&format!(" (since {from})")),
        (None, Some(to)) => words.push_str(&format!(" (until {to})")),
        (None, None) => {}
    }
    words
}

fn details_of(conn: &Connection, id: i64) -> Result<Vec<Detail>> {
    let mut stmt = conn.prepare_cached(
        "SELECT kind, label, value, \
                CASE WHEN json_valid(parts) THEN json_extract(parts, '$.title') END, \
                from_date, to_date \
           FROM person_details WHERE person_id = ?1 \
          ORDER BY CASE kind WHEN 'work' THEN 0 WHEN 'location' THEN 1 WHEN 'relation' THEN 2 \
                             WHEN 'phone' THEN 3 WHEN 'email' THEN 4 WHEN 'address' THEN 5 ELSE 6 END, \
                   kind, position, id",
    )?;
    let rows = stmt.query_map([id], |r| {
        Ok(Detail {
            kind: r.get(0)?,
            label: r.get(1)?,
            value: r.get(2)?,
            // A title that isn't text is somebody else's JSON, and no reason to lose the person.
            title: r.get::<_, String>(3).ok(),
            from: r.get(4)?,
            to: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn labels_of(conn: &Connection, id: i64) -> Result<Vec<String>> {
    let mut stmt = conn.prepare_cached(
        "SELECT l.name FROM person_labels pl JOIN contact_labels l ON l.id = pl.label_id \
          WHERE pl.person_id = ?1 ORDER BY l.name_key",
    )?;
    let names = stmt.query_map([id], |r| r.get(0))?;
    Ok(names.collect::<std::result::Result<_, _>>()?)
}

/// The last things that happened with them, a day at a time.
fn meetings_of(conn: &Connection, id: i64) -> Result<Vec<String>> {
    let mut stmt = conn.prepare_cached(
        "SELECT i.kind, i.on_date, COALESCE(i.event_title, ''), i.note \
           FROM interaction_people ip JOIN interactions i ON i.id = ip.interaction_id \
          WHERE ip.person_id = ?1 ORDER BY i.on_date DESC, i.id DESC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![id, MEETINGS_MOST as i64], |r| {
        let (kind, on): (String, String) = (r.get(0)?, r.get(1)?);
        let (title, note): (String, String) = (r.get(2)?, r.get(3)?);
        Ok((kind, on, title, note))
    })?;
    // The same words for the same day and kind once, whatever they were at.
    let mut by_day: BTreeMap<std::cmp::Reverse<String>, Vec<String>> = BTreeMap::new();
    for row in rows {
        let (kind, on, title, note) = row?;
        let about = cut(&[title, note].join(" "), VALUE_MOST);
        let words = match kind.as_str() {
            "call" => "called",
            "message" => "wrote",
            "note" => "note",
            _ => "met",
        };
        by_day
            .entry(std::cmp::Reverse(on))
            .or_default()
            .push([words, &about].join(" ").trim().to_owned());
    }
    Ok(by_day
        .into_iter()
        .map(|(on, what)| format!("{} {}", on.0, what.join(", ")))
        .collect())
}

#[cfg(test)]
#[path = "for_assistant_tests.rs"]
mod tests;
