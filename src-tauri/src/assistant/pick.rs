// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's line of the day, on top of Focus (#1514): one entry of what the person asked PM to watch
//! ([`super::watch`]), a story they saved in News, or, by leaving the place to it, the next line of their own quotes
//! (`mods::focus::strip`).
//!
//! **Who picks.** PM makes a short list in code ([`shortlist`]) of what wasn't shown lately and wasn't sent
//! away. When there is a plan for the day, its one request has that list and the model names one of it. PM
//! picks by itself ([`choose`]) without a plan, or when the answer names none. There is no request for this alone.
//!
//! **Which one.** On a full day a quote or a reminder, on a quiet one an idea to start.
//!
//! **What is shown is the entry's own words**, never the model's, with its own `Check:` and `Source:`. PM
//! looks nothing up on the web for it. The words are outside text (I-17): in the request they are data between
//! fences, on the screen plain text.
//!
//! **What is kept** is one row of `settings` with the day and which one it was, never its words. They are read
//! again each time, so a line goes with what it came from: when the watching stops, or News is paused.

use chrono::{DateTime, Datelike, NaiveDate, TimeDelta, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::bundle::data_line;
use super::mod_data::{self, Story};
use super::watch::{self, Found};
use crate::error::{Error, Result};
use crate::mods::focus::strip;
use crate::retrieval::SOURCE_FENCE;
use crate::{briefing, calendar, db, focus_shown, tasks};

const KEY: &str = "focus_pick";

/// The most of each on the short list. With one quote that is at most eleven.
const NEW_MOST: usize = 4;
const OLD_MOST: usize = 4;
const SAVED_MOST: usize = 2;
/// The most characters of a line of it in a request.
const LINE_CHARS: usize = 220;
/// How long a line that was shown isn't picked again, in days.
const REST_DAYS: u32 = 30;

/// A day with this much in the calendar, or this many tasks for it, is a full one.
const FULL_MINUTES: i64 = 4 * 60;
const FULL_TASKS: usize = 5;
const EVENTS_MOST: usize = 100;

/// Which line it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "snake_case")]
pub enum Which {
    /// A watched entry.
    Entry { id: i64 },
    /// A story saved in News, by its [`focus_shown::key_of`].
    Saved { key: String },
    /// None of PM's: the mods' line, if there is one.
    Mods,
}

/// A line that can be picked, as it stands now.
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub which: Which,
    /// What [`focus_shown`] knows it by.
    pub key: String,
    pub text: String,
    pub says: String,
    /// Its `Type:` line.
    pub kind: String,
    pub why: String,
    pub check: String,
    pub source: String,
    pub link: Option<String>,
    /// The document it stands in, while PM has it, and what it is called.
    pub document: Option<i64>,
    pub place: String,
    pub fresh: bool,
}

impl Line {
    fn of_entry(found: Found) -> Self {
        let e = found.entry;
        Self {
            which: Which::Entry { id: found.id },
            key: focus_shown::key_of(e.link.as_deref(), &e.title),
            text: e.title,
            says: e.says,
            kind: e.kind,
            why: e.why,
            check: e.check,
            source: e.source,
            link: e.link,
            document: found.document,
            place: found.place,
            fresh: found.fresh,
        }
    }

    fn of_story(story: Story) -> Self {
        let key = focus_shown::key_of(Some(&story.link), &story.title);
        Self {
            which: Which::Saved { key: key.clone() },
            key,
            text: story.title,
            says: String::new(),
            kind: String::new(),
            why: String::new(),
            check: String::new(),
            source: story.source,
            link: Some(story.link),
            document: None,
            place: "News, saved".into(),
            fresh: false,
        }
    }

    fn of_mod(shown: strip::Shown) -> Self {
        Self {
            which: Which::Mods,
            key: shown.key,
            text: shown.line.text,
            says: shown.line.detail.unwrap_or_default(),
            kind: "Quote".into(),
            why: String::new(),
            check: String::new(),
            source: String::new(),
            link: None,
            document: None,
            place: shown.from.label,
            fresh: false,
        }
    }

    /// It asks for nothing: a quote, or something to keep in mind.
    fn is_calm(&self) -> bool {
        let kind = self.kind.to_lowercase();
        self.which == Which::Mods || kind.contains("quote") || kind.contains("reminder")
    }

    /// As it stands in a request.
    fn written(&self) -> String {
        let mut words = self.text.clone();
        for (name, said) in [
            ("", &self.says),
            ("Why for them: ", &self.why),
            ("Type: ", &self.kind),
        ] {
            if !said.is_empty() {
                words.push_str(&format!(" | {name}{said}"));
            }
        }
        let new = if self.fresh { "new | " } else { "" };
        // No id but its own stands in a line.
        let words = words.replace('[', "(").replace(']', ")");
        data_line(&format!("{new}{words}"), LINE_CHARS)
    }
}

// --- the short list ---

/// What can be picked on `day`, what is new first.
pub fn shortlist(conn: &Connection, now: DateTime<Utc>, day: NaiveDate) -> Result<Vec<Line>> {
    let today = day.to_string();
    // Far from the day's before, so that a list ordered by it is another one each day.
    let seed = i64::from(day.num_days_from_ce()) * 1_103_515_245 % 2_147_483_647;
    let spent = |key: &str| focus_shown::is_spent(conn, key, &today, REST_DAYS);
    let mut lines: Vec<Line> =
        watch::entries_for_a_day(conn, now, seed, (NEW_MOST, OLD_MOST), |e| {
            Ok(!spent(&focus_shown::key_of(e.link.as_deref(), &e.title))?)
        })?
        .into_iter()
        .map(Line::of_entry)
        .collect();

    let mut saved = Vec::new();
    for line in mod_data::saved_news(conn)?.into_iter().map(Line::of_story) {
        if !spent(&line.key)? {
            saved.push(line);
        }
    }
    // Another part of a long list each day.
    if !saved.is_empty() {
        let from = usize::try_from(seed).unwrap_or(0) % saved.len();
        saved.rotate_left(from);
    }
    lines.extend(saved.into_iter().take(SAVED_MOST));
    lines.extend(strip::waiting(conn, &today)?.map(Line::of_mod));

    let mut met = std::collections::HashSet::new();
    lines.retain(|l| met.insert(l.key.clone()));
    Ok(lines)
}

/// The list as it goes with a plan's request, after the bundle.
pub fn written(lines: &[Line]) -> String {
    let mut text = format!("{SOURCE_FENCE}\n## Lines for the top of their screen\n");
    for (at, line) in lines.iter().enumerate() {
        text.push_str(&format!("[L{}] {}\n", at + 1, line.written()));
    }
    text.push(SOURCE_FENCE);
    text
}

/// The place in the list that an answer names: "L3", "[l3]" or "3".
fn named(lines: &[Line], answer: &str) -> Option<usize> {
    let bare = answer.trim_matches(|c: char| !c.is_ascii_alphanumeric());
    let digits = bare.trim_start_matches(['L', 'l']);
    let at: usize = digits.parse().ok()?;
    at.checked_sub(1).filter(|at| *at < lines.len())
}

// --- picking ---

/// Whether `day` leaves no room for something new: what is in the calendar with a time, each minute counted
/// once, and the tasks that are planned for it or due on it.
pub fn is_full(conn: &Connection, day: NaiveDate, zone: Tz) -> Result<bool> {
    let today = day.to_string();
    let due = |t: &tasks::Task| {
        let on = |d: &Option<String>| briefing::day_of(d.as_deref()) == Some(today.as_str());
        t.status != tasks::STATUS_DONE
            && !t.parked
            && (on(&t.do_start) || on(&t.effective_deadline))
    };
    if tasks::list(conn, None, &today)?
        .iter()
        .filter(|t| due(t))
        .count()
        >= FULL_TASKS
    {
        return Ok(true);
    }
    let at = |text: &str| DateTime::parse_from_rfc3339(text).ok();
    let mut busy: Vec<_> = calendar::agenda_from(conn, day, 1, EVENTS_MOST, zone)?
        .into_iter()
        .filter(|a| !a.declined && !a.event.all_day && a.event.show_as.as_deref() != Some("free"))
        .filter_map(|a| {
            let from = at(&a.event.start)?;
            let to = at(a.event.end.as_deref()?)?;
            // One that began yesterday, or belongs to tomorrow, isn't this day's work.
            (from.with_timezone(&zone).date_naive() == day).then_some((from, to))
        })
        .collect();
    busy.sort();
    let mut minutes = 0;
    let mut until = None;
    for (from, to) in busy {
        let from = until.map_or(from, |u| from.max(u));
        minutes += (to - from).num_minutes().max(0);
        until = Some(until.map_or(to, |u: DateTime<_>| u.max(to)));
    }
    Ok(minutes >= FULL_MINUTES)
}

/// PM's own choice: on a full day the first that asks for nothing, on another the first that doesn't.
fn choose(lines: &[Line], full: bool) -> Option<usize> {
    let calm = lines.iter().position(Line::is_calm);
    if full {
        return calm;
    }
    lines.iter().position(|l| !l.is_calm()).or(calm)
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Kept {
    day: String,
    of: Which,
    /// The one that was sent away last on that day, for Undo.
    #[serde(default)]
    was: Option<Which>,
}

fn kept(conn: &Connection, day: NaiveDate) -> Result<Option<Kept>> {
    let read: Option<Kept> =
        db::get_setting(conn, KEY)?.and_then(|text| serde_json::from_str(&text).ok());
    Ok(read.filter(|k| k.day == day.to_string()))
}

fn keep(conn: &Connection, day: NaiveDate, line: Option<&Line>, was: Option<Which>) -> Result<()> {
    let day = day.to_string();
    let of = line.map_or(Which::Mods, |l| l.which.clone());
    if let Some(line) = line.filter(|l| l.which != Which::Mods) {
        focus_shown::note(conn, &line.key, &day)?;
    }
    let text = serde_json::to_string(&Kept { day, of, was })
        .map_err(|e| Error::Other(format!("PM couldn't keep the line of the day: {e}")))?;
    db::set_setting(conn, KEY, &text)
}

/// The line as it stands now, or nothing when it is gone or is the mods'.
fn line_of(conn: &Connection, which: &Which, now: DateTime<Utc>) -> Result<Option<Line>> {
    Ok(match which {
        Which::Entry { id } => watch::entry(conn, *id, now)?.map(Line::of_entry),
        Which::Saved { key } => mod_data::saved_news(conn)?
            .into_iter()
            .map(Line::of_story)
            .find(|l| l.key == *key),
        Which::Mods => None,
    })
}

/// PM's line of `day`, if it has one: what is there comes before any mod's.
pub fn current(conn: &Connection, now: DateTime<Utc>, day: NaiveDate) -> Result<Option<Line>> {
    let Some(kept) = kept(conn, day)? else {
        return Ok(None);
    };
    match line_of(conn, &kept.of, now)? {
        Some(line) if !focus_shown::is_hidden(conn, &line.key, &day.to_string())? => Ok(Some(line)),
        _ => Ok(None),
    }
}

/// Whether the pick of `day` was made and holds.
pub fn is_made(conn: &Connection, now: DateTime<Utc>, day: NaiveDate) -> Result<bool> {
    let left_to_mods = kept(conn, day)?.is_some_and(|k| k.of == Which::Mods);
    Ok(left_to_mods || current(conn, now, day)?.is_some())
}

/// Keep what the plan's request came to: the line of `lines` that `answer` names, else PM's own choice.
pub fn from_the_plan(
    conn: &Connection,
    now: DateTime<Utc>,
    zone: Tz,
    day: NaiveDate,
    lines: &[Line],
    answer: Option<&str>,
) -> Result<()> {
    if lines.is_empty() || is_made(conn, now, day)? {
        return Ok(());
    }
    let at = match answer.and_then(|a| named(lines, a)) {
        Some(at) => Some(at),
        None => choose(lines, is_full(conn, day, zone)?),
    };
    keep(conn, day, at.map(|at| &lines[at]), None)
}

/// Pick without a plan. Answers whether it picked. With nothing but a quote to
/// choose from nothing is kept, so that what is found later in the day still gets its place.
pub fn by_itself(conn: &Connection, now: DateTime<Utc>, zone: Tz, day: NaiveDate) -> Result<bool> {
    if is_made(conn, now, day)? {
        return Ok(false);
    }
    let lines = shortlist(conn, now, day)?;
    if lines.iter().all(|l| l.which == Which::Mods) {
        return Ok(false);
    }
    let picked = choose(&lines, is_full(conn, day, zone)?).map(|at| &lines[at]);
    keep(conn, day, picked, None)?;
    Ok(true)
}

// --- what the person does with it ---

/// "Later" is a week.
pub fn later(day: NaiveDate) -> NaiveDate {
    day + TimeDelta::days(7)
}

/// Once the line `key` was sent away: another takes its place, if it was PM's.
pub fn replace(
    conn: &Connection,
    now: DateTime<Utc>,
    zone: Tz,
    day: NaiveDate,
    key: &str,
) -> Result<()> {
    let Some(kept) = kept(conn, day)? else {
        return Ok(());
    };
    if line_of(conn, &kept.of, now)?.is_none_or(|l| l.key != key) {
        return Ok(());
    }
    let lines = shortlist(conn, now, day)?;
    let picked = choose(&lines, is_full(conn, day, zone)?).map(|at| &lines[at]);
    keep(conn, day, picked, Some(kept.of))
}

/// Undo of that. Answers whether the line was PM's.
pub fn put_back(conn: &Connection, now: DateTime<Utc>, day: NaiveDate, key: &str) -> Result<bool> {
    let Some((of, was)) = kept(conn, day)?.and_then(|k| Some((k.of, k.was?))) else {
        return Ok(false);
    };
    let Some(line) = line_of(conn, &was, now)?.filter(|l| l.key == key) else {
        return Ok(false);
    };
    // The one that took its place for a moment is still to come.
    if let Some(instead) = line_of(conn, &of, now)? {
        focus_shown::take_back(conn, &instead.key)?;
    }
    keep(conn, day, Some(&line), None)?;
    Ok(true)
}

#[cfg(test)]
#[path = "pick_tests.rs"]
mod tests;
