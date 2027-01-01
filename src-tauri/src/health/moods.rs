// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Moods from the export of an app that logs them (#1729): the tables `mood_entries` and `mood_names`. What the
//! person enters in PM itself is in the first of them too ([`super::diary`]), and nothing else touches either.
//!
//! An entry says what the person felt and when, in the words of their app. Which of five steps a mood is, the
//! file doesn't say, so PM asks once for each name and remembers it ([`names`]).
//!
//! **An app's export is everything so far**, and nothing in it has an id. So [`take_in`] compares by the day
//! and the minute: the file that reaches furthest is right about the days it covers, an older one only adds
//! what lies before, and the same one again changes nothing.
//!
//! One page gets them (INVARIANTS.md I-51): the one of Atlas's own that draws the health figures, by
//! `mods/api/health_calls.rs`. No model and no other device does. They are never documents, so no search and no
//! chat finds one.

use std::collections::{BTreeMap, HashMap};

use chrono::NaiveDate;
use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};

use super::diary::Words;
use super::store::{Source, SourceKind, Taken};
use super::Days;
use crate::error::{Error, Result};

/// The steps a mood can be, from the lowest to the best.
pub const LOWEST: u8 = 1;
pub const BEST: u8 = 5;

/// One entry, as the app has it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    /// The day and the time it was felt, by the person's clock. `HH:MM`, or None when the app gives only a day.
    pub day: NaiveDate,
    pub time: Option<String>,
    /// What the person calls the mood.
    pub name: String,
    pub activities: Vec<String>,
    pub title: Option<String>,
    pub note: Option<String>,
}

/// A mood's name and the step it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Step {
    pub name: String,
    pub step: u8,
}

/// A mood in a file, for the question which step it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Named {
    pub name: String,
    pub entries: usize,
    /// What the person said before, or what the app's own name for it means. None: nobody knows yet.
    pub step: Option<u8>,
    /// The person said so.
    pub said: bool,
}

/// The names Daylio comes with. Who changed them, or has the app in another language, is asked.
fn usual(name: &str) -> Option<u8> {
    Some(match name.trim().to_lowercase().as_str() {
        "rad" => 5,
        "good" => 4,
        "meh" => 3,
        "bad" => 2,
        "awful" => 1,
        _ => return None,
    })
}

/// What the person said the moods of `source` are.
fn said(conn: &Connection, source: &Source) -> Result<HashMap<String, u8>> {
    let mut stmt = conn.prepare("SELECT name, step FROM mood_names WHERE source = ?1")?;
    let rows = stmt.query_map([&source.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// The moods in `entries`, the best first and the ones nobody knows on top.
pub fn names(conn: &Connection, source: &Source, entries: &[Entry]) -> Result<Vec<Named>> {
    let said = said(conn, source)?;
    let mut count: BTreeMap<&str, usize> = BTreeMap::new();
    for entry in entries {
        *count.entry(&entry.name).or_default() += 1;
    }
    let mut all: Vec<Named> = count
        .into_iter()
        .map(|(name, entries)| Named {
            name: name.into(),
            entries,
            step: said.get(name).copied().or_else(|| usual(name)),
            said: said.contains_key(name),
        })
        .collect();
    all.sort_by_key(|n| (n.step.is_some(), std::cmp::Reverse(n.step)));
    Ok(all)
}

/// The step of each mood in `entries`: what `now` says, then what was said before, then the app's own name.
/// None when one is still unknown.
pub fn steps(
    conn: &Connection,
    source: &Source,
    entries: &[Entry],
    now: &[Step],
) -> Result<Option<Vec<Step>>> {
    Ok(names(conn, source, entries)?
        .into_iter()
        .map(|known| {
            let now = now.iter().find(|s| s.name == known.name).map(|s| s.step);
            let step = now.or(known.step)?;
            Some(Step {
                name: known.name,
                step,
            })
        })
        .collect())
}

pub fn not_said() -> Error {
    Error::Other("Say first which step each mood is.".into())
}

/// An entry that PM has: its id, and what can be different in a later file.
struct Held {
    id: String,
    what: What,
}

#[derive(PartialEq, Eq)]
struct What {
    name: String,
    step: u8,
    activities: String,
    title: Option<String>,
    note: Option<String>,
}

/// A minute. Text, so that it sorts as the days do; a day without a time comes first.
type At = (String, String);

/// Keep what a file says, inside a transaction of the caller's. `steps` has every mood in it ([`steps`]).
pub fn take_in(
    tx: &Transaction<'_>,
    source: &Source,
    entries: &[Entry],
    steps: &[Step],
    now: i64,
) -> Result<Taken> {
    super::store::met(tx, source, now)?;
    for Step { name, step } in steps {
        if !(LOWEST..=BEST).contains(step) {
            return Err(Error::Other("A mood is one of five steps.".into()));
        }
        tx.execute(
            "INSERT INTO mood_names(source, name, step) VALUES (?1, ?2, ?3) \
             ON CONFLICT(source, name) DO UPDATE SET step = excluded.step",
            params![source.id, name, step],
        )?;
    }
    let step_of: HashMap<&str, u8> = steps.iter().map(|s| (s.name.as_str(), s.step)).collect();
    let mut file: BTreeMap<At, Vec<What>> = BTreeMap::new();
    for entry in entries {
        let step = *step_of.get(entry.name.as_str()).ok_or_else(not_said)?;
        let activities =
            serde_json::to_string(&entry.activities).map_err(|e| Error::Other(e.to_string()))?;
        file.entry((
            entry.day.to_string(),
            entry.time.clone().unwrap_or_default(),
        ))
        .or_default()
        .push(What {
            name: entry.name.clone(),
            step,
            activities,
            title: entry.title.clone(),
            note: entry.note.clone(),
        });
    }
    let mut held = held(tx, source)?;
    let mut taken = Taken::default();
    let (Some(first), Some(last)) = (
        file.keys().next().cloned(),
        file.keys().next_back().cloned(),
    ) else {
        return Ok(taken);
    };
    // Whether this file is the newest word on the days it covers.
    let newest = held.keys().next_back().is_none_or(|at| last >= *at);
    let begins = held.keys().next().cloned();
    for (at, mut here) in file {
        if !newest && begins.as_ref().is_some_and(|b| at >= *b) {
            continue;
        }
        let mut there = held.remove(&at).unwrap_or_default();
        // What is the same on both sides is done. The rest of a minute is changed in the order it has.
        here.retain(|what| match there.iter().position(|h| h.what == *what) {
            Some(n) => {
                there.remove(n);
                false
            }
            None => true,
        });
        let mut there = there.into_iter();
        for what in here {
            match there.next() {
                Some(old) => {
                    change(tx, &old.id, &what)?;
                    taken.changed += 1;
                }
                None => {
                    add(tx, source, &at, &what, now)?;
                    taken.new += 1;
                }
            }
        }
        for old in there {
            taken.gone += forget(tx, &old.id)?;
        }
    }
    if newest {
        // What the app doesn't have any more, on the days the file covers.
        for (_, gone) in held.range(first..=last) {
            for old in gone {
                taken.gone += forget(tx, &old.id)?;
            }
        }
    }
    // A mood that is another step now is that on every day, also on those before this file.
    taken.changed += tx.execute(
        "UPDATE mood_entries SET step = (SELECT n.step FROM mood_names n \
             WHERE n.source = mood_entries.source AND n.name = mood_entries.name) \
          WHERE source = ?1 AND EXISTS (SELECT 1 FROM mood_names n WHERE n.source = mood_entries.source \
             AND n.name = mood_entries.name AND n.step <> mood_entries.step)",
        [&source.id],
    )?;
    Ok(taken)
}

fn held(conn: &Connection, source: &Source) -> Result<BTreeMap<At, Vec<Held>>> {
    let mut stmt = conn.prepare(
        "SELECT day, coalesce(time, ''), id, name, step, activities, title, note \
           FROM mood_entries WHERE source = ?1 ORDER BY day, time, rowid",
    )?;
    let rows = stmt.query_map([&source.id], |r| {
        Ok((
            (r.get(0)?, r.get(1)?),
            Held {
                id: r.get(2)?,
                what: What {
                    name: r.get(3)?,
                    step: r.get(4)?,
                    activities: r.get(5)?,
                    title: r.get(6)?,
                    note: r.get(7)?,
                },
            },
        ))
    })?;
    let mut all: BTreeMap<At, Vec<Held>> = BTreeMap::new();
    for row in rows {
        let (at, one) = row?;
        all.entry(at).or_default().push(one);
    }
    Ok(all)
}

fn add(conn: &Connection, source: &Source, at: &At, what: &What, now: i64) -> Result<()> {
    conn.execute(
        "INSERT INTO mood_entries(id, source, day, time, name, step, activities, title, note, added_at) \
         VALUES (lower(hex(randomblob(16))), ?1, ?2, nullif(?3, ''), ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            source.id,
            at.0,
            at.1,
            what.name,
            what.step,
            what.activities,
            what.title,
            what.note,
            now
        ],
    )?;
    Ok(())
}

/// When it was brought in stays.
fn change(conn: &Connection, id: &str, what: &What) -> Result<()> {
    conn.execute(
        "UPDATE mood_entries SET name = ?2, step = ?3, activities = ?4, title = ?5, note = ?6 WHERE id = ?1",
        params![id, what.name, what.step, what.activities, what.title, what.note],
    )?;
    Ok(())
}

fn forget(conn: &Connection, id: &str) -> Result<usize> {
    Ok(conn.execute("DELETE FROM mood_entries WHERE id = ?1", [id])?)
}

/// How many entries PM has of `source`, and the days of the first and the last one.
pub fn count(conn: &Connection, source: &str) -> Result<(i64, Option<String>, Option<String>)> {
    Ok(conn.query_row(
        "SELECT count(*), min(day), max(day) FROM mood_entries WHERE source = ?1",
        [source],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?)
}

/// A day and the average of its steps.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DayMood {
    pub day: String,
    pub average: f64,
}

/// Every day with a mood, the first one first. For the calendar, which needs nothing else of them.
pub fn by_day(conn: &Connection) -> Result<Vec<DayMood>> {
    let mut stmt =
        conn.prepare("SELECT day, avg(step) FROM mood_entries GROUP BY day ORDER BY day")?;
    let rows = stmt.query_map([], |r| {
        Ok(DayMood {
            day: r.get(0)?,
            average: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// An entry as it is shown.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Felt {
    pub day: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    pub name: String,
    pub step: u8,
    pub activities: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub from: SourceKind,
}

/// How much the titles and notes of one answer may come to. Who writes a page a day reaches it in some years.
pub const WORDS_MOST: usize = 2 << 20;

/// The entries of `days`, the newest first. Once the titles and notes come to `words` bytes, the ones before have
/// none: every mood is there, and what was written on the last of the days.
pub fn read(conn: &Connection, days: Days, mut words: usize) -> Result<Vec<Felt>> {
    let called = Words::load(conn)?;
    let mut stmt = conn.prepare(
        "SELECT m.day, m.time, m.name, m.step, m.activities, m.title, m.note, s.id, s.kind \
           FROM mood_entries m JOIN health_sources s ON s.id = m.source \
          WHERE m.day >= ?1 AND m.day < ?2 ORDER BY m.day DESC, m.time DESC, m.rowid",
    )?;
    let mut rows = stmt.query(params![days.from.to_string(), days.to.to_string()])?;
    let mut all = Vec::new();
    while let Some(r) = rows.next()? {
        // A kind from a newer PM: nothing here can say what it is.
        let Some(source) = Source::from_row(r.get(7)?, &r.get::<_, String>(8)?) else {
            continue;
        };
        let (mut title, mut note): (Option<String>, Option<String>) = (r.get(5)?, r.get(6)?);
        let long = [&title, &note].into_iter().flatten().map(String::len).sum();
        match words.checked_sub(long) {
            Some(left) => words = left,
            None => (title, note, words) = (None, None, 0),
        }
        let step = r.get(3)?;
        let kept = serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default();
        all.push(Felt {
            day: r.get(0)?,
            time: r.get(1)?,
            name: match source.kind {
                SourceKind::Pm => called.step(step),
                _ => r.get(2)?,
            },
            step,
            activities: called.of(source.kind, kept),
            title,
            note,
            from: source.kind,
        });
    }
    Ok(all)
}

/// What the person calls a step.
#[derive(Serialize)]
pub struct Called {
    pub step: u8,
    pub name: String,
}

/// Every name they have for a step, the one they use most first: also for a step none of a page's days has. Once
/// they entered a mood in PM, that is its words for all five.
pub fn called(conn: &Connection) -> Result<Vec<Called>> {
    let mut stmt = conn.prepare(
        "SELECT n.step, n.name, count(m.id) FROM mood_names n \
           LEFT JOIN mood_entries m ON m.source = n.source AND m.name = n.name \
          GROUP BY n.source, n.name ORDER BY count(m.id) DESC, n.name",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let mut all: Vec<(u8, String, i64)> = rows.collect::<std::result::Result<_, _>>()?;
    let pm = Source::only(SourceKind::Pm).id;
    if count(conn, &pm)?.0 > 0 {
        let words = Words::load(conn)?;
        for step in LOWEST..=BEST {
            let used = conn.query_row(
                "SELECT count(*) FROM mood_entries WHERE source = ?1 AND step = ?2",
                params![pm, step],
                |r| r.get(0),
            )?;
            all.push((step, words.step(step), used));
        }
        all.sort_by_key(|(.., used)| std::cmp::Reverse(*used));
    }
    let mut met = std::collections::HashSet::new();
    all.retain(|(step, name, _)| met.insert((*step, name.clone())));
    Ok(all
        .into_iter()
        .map(|(step, name, _)| Called { step, name })
        .collect())
}

#[cfg(test)]
#[path = "moods_tests.rs"]
mod tests;
