// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the user's other AI apps are doing, from a document one of them keeps up to date. An app like
//! Claude has no door PM may go through to read a person's chats or projects, but it can write a few status
//! lines into a Google document on a schedule, and PM reads that through the Drive the person connected.
//! A trial, chosen in the Developer tab; nothing here is one app's own.
//!
//! **The layout** is plain text, lenient on purpose: `Work in <app>` once, then an entry for each day. An
//! entry begins with its time on a line of its own (`2026-12-29 21:45 UTC`, or only the date, or either after
//! `Updated:`), and holds headings (`Waiting on you`, `Working now`, `Finished …`, `Quiet`, `Notes`) with one
//! line for each thing under them. A line under no heading PM knows is still a line. The newest entry says how
//! things stand, wherever in the document it is; the earlier ones are read for the memory only, so a PM that
//! was closed for a week catches up. A text with no dates in it is one entry.
//!
//! **Every word in it is outside text** (I-17). It reaches a model only as lines of the bundle, inside the
//! fences, and a change that comes of it always asks first (I-46). No chat is given this section.
//!
//! **PM remembers it** (Atlas, 29-12-2026). PM keeps no copy of a connected document otherwise. Of this one it
//! keeps the newest entry, and each line with the first and the last day it was there ([`Seen`]): so it knows
//! since when something waits, and what was finished lately. All of it is one row of `settings`, and goes when
//! the person stops. The entry also goes when the document leaves PM.

use std::collections::HashMap;

use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::bundle::{data_line, Gathered, Item, Kind};
use super::cite::Target;
use super::daily::At;
use super::source::{self, row, Reading};
use crate::db;
use crate::error::{Error, Result};
use crate::locations;

const KEY: &str = "assistant_work_log";

/// The most lines of one entry that are read, and the most of one line.
const LINES_MOST: usize = 80;
const LINE_CHARS: usize = 400;
/// A heading is a short line.
const HEADING_CHARS: usize = 40;
/// How much of a line names it, on a link.
const LABEL_CHARS: usize = 80;
/// A log that is written every day is late after this.
const LATE_HOURS: i64 = 48;
/// How long a line is remembered after the last day it was there, and how many are.
const REMEMBER_DAYS: i64 = 60;
const REMEMBER_MOST: usize = 400;
/// What was finished is still told of for this long.
const FINISHED_DAYS: i64 = 14;

/// The document that was chosen, and what PM last read of it.
#[derive(Clone, Serialize, Deserialize)]
struct Kept {
    /// The file wherever it is reached from ([`locations::provenance_key`]), so it is still the same one
    /// when the row that stands for it in PM is made again.
    file: String,
    /// The newest entry.
    #[serde(default)]
    log: Option<Log>,
    #[serde(default)]
    read_at: Option<At>,
    /// The source's word for the text that was read last ([`Reading`]).
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    tried_at: Option<At>,
    /// Why the last try failed.
    #[serde(default)]
    error: Option<String>,
    /// What PM remembers of it.
    #[serde(default)]
    seen: Vec<Seen>,
}

/// A day as it is kept: `2026-12-29`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(into = "String", try_from = "String")]
pub struct Day(NaiveDate);

impl From<Day> for String {
    fn from(day: Day) -> Self {
        day.0.to_string()
    }
}

impl TryFrom<String> for Day {
    type Error = chrono::ParseError;

    fn try_from(text: String) -> std::result::Result<Self, Self::Error> {
        text.parse().map(Day)
    }
}

/// One line the document had, by its words, and the first and last day it had it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Seen {
    part: Part,
    text: String,
    first: Day,
    last: Day,
}

/// Note the lines of each entry, by the day it was written. A line that is still there keeps its first day.
fn remember(seen: &mut Vec<Seen>, entries: &[Log], now: DateTime<Utc>) {
    let mut newest = Day(NaiveDate::MIN);
    let mut known: HashMap<(Part, String), (Day, Day)> = seen
        .drain(..)
        .map(|s| ((s.part, s.text), (s.first, s.last)))
        .collect();
    for entry in entries {
        let day = entry.day(now);
        newest = newest.max(day);
        for line in entry.lines.iter().filter(|l| l.part.is_remembered()) {
            let (first, last) = known
                .entry((line.part, line.text.clone()))
                .or_insert((day, day));
            *first = day.min(*first);
            *last = day.max(*last);
        }
    }
    seen.extend(
        known
            .into_iter()
            .map(|((part, text), (first, last))| Seen {
                part,
                text,
                first,
                last,
            })
            .filter(|s| (newest.0 - s.last.0).num_days() <= REMEMBER_DAYS),
    );
    // The newest first, so that the oldest go.
    seen.sort_by(|a, b| b.last.cmp(&a.last).then_with(|| a.text.cmp(&b.text)));
    seen.truncate(REMEMBER_MOST);
}

fn kept(conn: &Connection) -> Result<Option<Kept>> {
    Ok(db::get_setting(conn, KEY)?.and_then(|text| serde_json::from_str(&text).ok()))
}

fn keep(conn: &Connection, log: &Kept) -> Result<()> {
    let text = serde_json::to_string(log)
        .map_err(|e| Error::Other(format!("PM couldn't keep what it read: {e}")))?;
    db::set_setting(conn, KEY, &text)
}

/// The file a Google link opens: what follows `/d/`, or `id=`.
fn file_of(link: &str) -> Option<String> {
    let link = link.trim();
    let rest = link.strip_prefix("https://")?;
    let (host, path) = rest.split_once('/')?;
    if !matches!(host, "docs.google.com" | "drive.google.com") {
        return None;
    }
    let (_, after) = path
        .split_once("/d/")
        .or_else(|| path.split_once("?id="))
        .or_else(|| path.split_once("&id="))?;
    let id = after.split(['/', '?', '#', '&']).next()?;
    let is_one = id.len() >= 20
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
    // The account in a source id is not part of a file's key.
    is_one
        .then(|| locations::provenance_key(&format!("gdrive:any:{id}")))
        .flatten()
}

/// Read the document at `link` from now on, in place of any other and of what PM remembers of that. It has to
/// be one PM already has: PM opens no link by itself.
pub fn choose(conn: &Connection, link: &str) -> Result<()> {
    let file = file_of(link).ok_or_else(|| {
        Error::Other("That isn't a link to a Google document. Copy it from the address bar.".into())
    })?;
    if row(conn, &file)?.is_none() {
        return Err(Error::Other(
            "PM doesn't have that document yet. Connect the Google account it is in, let the sync finish, and \
             try again."
                .into(),
        ));
    }
    if kept(conn)?.is_some_and(|log| log.file == file) {
        return Ok(());
    }
    keep(
        conn,
        &Kept {
            file,
            log: None,
            read_at: None,
            version: None,
            tried_at: None,
            error: None,
            seen: Vec::new(),
        },
    )
}

/// Stop reading it, and forget all that was read.
pub fn stop(conn: &Connection) -> Result<()> {
    super::entry_filing::forget_names(conn)?;
    db::delete_setting(conn, KEY)
}

/// A document to read at its source.
pub struct Wanted {
    pub document: i64,
    /// The version read last: the text isn't fetched while the source still has that one.
    pub seen: Option<String>,
    file: String,
}

/// The chosen document, to be read now whether or not it changed.
pub fn to_read(conn: &Connection) -> Result<Option<Wanted>> {
    let Some(log) = kept(conn)? else {
        return Ok(None);
    };
    let row = row(conn, &log.file)?;
    Ok(row.map(|row| Wanted {
        document: row.id,
        seen: None,
        file: log.file,
    }))
}

/// The same for the schedule: only when the last try was a while ago, and only if it changed. When the document has left PM, its
/// text goes too.
pub fn due(conn: &Connection, now: DateTime<Utc>) -> Result<Option<Wanted>> {
    let Some(mut log) = kept(conn)? else {
        return Ok(None);
    };
    let wanted = to_read(conn)?;
    if wanted.is_none() && log.log.take().is_some() {
        log.read_at = None;
        log.version = None;
        keep(conn, &log)?;
    }
    let waited = source::waited(log.tried_at.map(|at| at.0), now);
    Ok(wanted.filter(|_| waited).map(|wanted| Wanted {
        seen: log.version,
        ..wanted
    }))
}

/// Keep what reading `of` came to. Nothing is kept when another document was chosen meanwhile, or none; a
/// failure leaves the last entry.
pub fn keep_reading(
    conn: &Connection,
    of: &Wanted,
    read: std::result::Result<Reading, String>,
    now: DateTime<Utc>,
) -> Result<()> {
    let Some(mut log) = kept(conn)?.filter(|l| l.file == of.file) else {
        return Ok(());
    };
    log.tried_at = Some(At(now));
    match read {
        Ok(Reading::Same) => {
            log.read_at = Some(At(now));
            log.error = None;
        }
        Ok(Reading::Text { text, version }) => {
            let entries = read_text(&text);
            remember(&mut log.seen, &entries, now);
            log.log = newest(entries, now);
            log.read_at = Some(At(now));
            log.version = version;
            log.error = None;
        }
        Err(why) => log.error = Some(why),
    }
    keep(conn, &log)
}

// --- the text ---

/// Where a line stands, in the order that matters for a day.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Part {
    Waiting,
    Working,
    /// Under no heading PM knows.
    Other,
    Quiet,
    Finished,
    Notes,
}

impl Part {
    /// The part a heading begins.
    fn of(line: &str) -> Option<Self> {
        if line.chars().count() > HEADING_CHARS {
            return None;
        }
        let bare = line
            .trim_matches(|c: char| c.is_whitespace() || matches!(c, '#' | '*' | ':'))
            .to_lowercase();
        // "Finished: the poster" is a line and no heading.
        if bare.contains(':') {
            return None;
        }
        Some(match bare.as_str() {
            "waiting on you" | "waiting on me" | "waiting for you" => Part::Waiting,
            "working now" | "in progress" => Part::Working,
            "quiet" => Part::Quiet,
            "notes" => Part::Notes,
            "finished" => Part::Finished,
            other if other.starts_with("finished in ") || other == "finished today" => {
                Part::Finished
            }
            _ => return None,
        })
    }

    /// What is quiet and what the app notes on the text itself are only of their day.
    fn is_remembered(self) -> bool {
        matches!(self, Part::Waiting | Part::Working | Part::Finished)
    }

    /// What a line of it is, in PM's words for the model.
    fn says(self) -> &'static str {
        match self {
            Part::Waiting => "waiting on the user",
            Part::Working => "being worked on",
            Part::Other => "said",
            Part::Quiet => "quiet",
            Part::Finished => "finished",
            Part::Notes => "note",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Line {
    pub part: Part,
    pub text: String,
    /// The first day it was there, when that is before the day the text was written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<Day>,
}

/// One entry of the document, as PM understands it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Log {
    /// The app that did the work, from the document's first line.
    app: Option<String>,
    updated: Option<At>,
    lines: Vec<Line>,
}

impl Log {
    /// The day it is of. One still to come is a slip, and would never be over.
    fn day(&self, now: DateTime<Utc>) -> Day {
        Day(self.updated.map_or(now, |at| at.0.min(now)).date_naive())
    }
}

/// "2026-12-29 21:45 UTC", the same in RFC 3339, or only the date.
fn instant(text: &str) -> Option<DateTime<Utc>> {
    let text = text.trim_matches(|c: char| c.is_whitespace() || matches!(c, '*' | '#' | ':'));
    if let Ok(at) = DateTime::parse_from_rfc3339(text) {
        return Some(at.with_timezone(&Utc));
    }
    if let Ok(day) = NaiveDate::parse_from_str(text, "%Y-%m-%d") {
        return Some(day.and_time(NaiveTime::MIN).and_utc());
    }
    let bare = text.strip_suffix("UTC")?.trim();
    NaiveDateTime::parse_from_str(bare, "%Y-%m-%d %H:%M")
        .ok()
        .map(|at| at.and_utc())
}

/// The entries of the document, in its order. What stands above the first date is no entry, unless the
/// dates have nothing under them.
fn read_text(text: &str) -> Vec<Log> {
    let mut app = None;
    let mut entries = vec![Log::default()];
    let mut part = Part::Other;
    let lines = text
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty());
    for (at, line) in lines.enumerate() {
        let bare = line.trim_start_matches(['#', '*', ' ']);
        if at == 0 {
            if let Some(name) = bare.strip_prefix("Work in ") {
                app = Some(data_line(
                    name.trim_end_matches([':', '.', '*']),
                    HEADING_CHARS,
                ));
                continue;
            }
        }
        if let Some(when) = instant(bare.strip_prefix("Updated:").unwrap_or(bare)) {
            entries.push(Log {
                updated: Some(At(when)),
                ..Log::default()
            });
            part = Part::Other;
            continue;
        }
        if let Some(next) = Part::of(line) {
            part = next;
            continue;
        }
        // The mark of a list, which Google's text of one keeps.
        let text = line.trim_start_matches(['*', '-', '•', '●', '○']).trim();
        let Some(entry) = entries.last_mut() else {
            continue;
        };
        if !text.is_empty() && entry.lines.len() < LINES_MOST {
            entry.lines.push(Line {
                part,
                text: text.chars().take(LINE_CHARS).collect(),
                since: None,
            });
        }
    }
    let mut above = entries.remove(0);
    if entries.iter().all(|e| e.lines.is_empty()) {
        above.updated = entries
            .iter()
            .filter_map(|e| e.updated)
            .max_by_key(|at| at.0);
        entries = vec![above];
    }
    for entry in &mut entries {
        entry.app.clone_from(&app);
    }
    entries
}

/// The entry that says how things stand: the last one written, and the upper one of two at one time.
fn newest(entries: Vec<Log>, now: DateTime<Utc>) -> Option<Log> {
    let written = |e: &Log| e.updated.map(|at| at.0.min(now));
    entries
        .into_iter()
        .rev()
        .max_by_key(|entry| (!entry.lines.is_empty(), written(entry)))
}

/// What PM says about how old the text is, or nothing when it is fresh.
fn age(log: &Log, now: DateTime<Utc>) -> Option<&'static str> {
    match log.updated {
        None => Some("this doesn't say when it was written"),
        Some(At(at)) if now.signed_duration_since(at) > TimeDelta::hours(LATE_HOURS) => {
            Some("this was written more than two days ago, so it can be out of date")
        }
        Some(_) => None,
    }
}

/// Ten characters that are the same for the same line.
fn name_of(line: &str) -> String {
    hex::encode(Sha256::digest(line))[..10].to_owned()
}

/// The newest entry, each line with the day it has been there since, and what was finished before
/// it, the newest first.
fn with_memory(log: &Kept, now: DateTime<Utc>) -> Option<(Log, Vec<&Seen>)> {
    let mut read = log.log.clone()?;
    let day = read.day(now);
    for line in &mut read.lines {
        let known = log
            .seen
            .iter()
            .find(|s| s.part == line.part && s.text == line.text);
        line.since = known.map(|s| s.first).filter(|first| *first < day);
    }
    let earlier = log
        .seen
        .iter()
        .filter(|s| s.part == Part::Finished && (day.0 - s.last.0).num_days() <= FINISHED_DAYS)
        .filter(|s| {
            !read
                .lines
                .iter()
                .any(|l| l.part == s.part && l.text == s.text)
        })
        .collect();
    Some((read, earlier))
}

/// The section of the bundle, and the document it is from, once one was chosen and read. Each line is a
/// thing of its own: two of them are two points of a plan.
pub fn section(conn: &Connection, now: DateTime<Utc>) -> Result<Option<(i64, Gathered)>> {
    let Some(log) = kept(conn)? else {
        return Ok(None);
    };
    let (Some((read, earlier)), Some(row)) = (with_memory(&log, now), row(conn, &log.file)?) else {
        return Ok(None);
    };
    let note = age(&read, now);
    let app = read.app.map(|a| format!("{a}, ")).unwrap_or_default();
    let item = |rank: u8, says: String, text: &str| {
        let target = Target::Work {
            document: row.id,
            line: name_of(text),
        };
        Item::new(rank, format!("{app}{says}: {text}")).about(target, data_line(text, LABEL_CHARS))
    };
    let mut items: Vec<Item> = read
        .lines
        .iter()
        .map(|l| {
            let since = l.since.filter(|_| l.part != Part::Finished);
            let since = since.map(|d| format!(" since {}", d.0)).unwrap_or_default();
            item(l.part as u8, format!("{}{since}", l.part.says()), &l.text)
        })
        .collect();
    items.extend(earlier.into_iter().map(|s| {
        let says = format!("{} by {}", s.part.says(), s.first.0);
        item(Part::Notes as u8 + 1, says, &s.text)
    }));
    let gathered = Gathered {
        note,
        ..Gathered::new(Kind::Work, items)
    };
    Ok(Some((row.id, gathered)))
}

/// The document's key ([`source::row`]), while one is chosen.
pub fn file(conn: &Connection) -> Result<Option<String>> {
    Ok(kept(conn)?.map(|log| log.file))
}

/// A line that begins with the name of a piece of work, as in "Boat: choose the sail".
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Named {
    pub name: String,
    pub part: Part,
    /// What stands after the name.
    pub text: String,
    /// The first day it was there, for one that isn't finished; for one that is, the day it was first said.
    pub since: Option<Day>,
}

/// The lines of the log that have a name.
#[derive(Debug, PartialEq, Serialize)]
pub struct NamedLog {
    pub app: Option<String>,
    /// The document, while PM has it.
    pub document: i64,
    pub updated: Option<String>,
    pub lines: Vec<Named>,
}

/// A name is a short thing at the beginning of the line.
const NAME_CHARS: usize = 60;

fn name_in(line: &str) -> Option<(&str, &str)> {
    let (name, rest) = line.split_once(": ")?;
    let (name, rest) = (name.trim(), rest.trim());
    let is_one = !name.is_empty() && !rest.is_empty() && name.chars().count() <= NAME_CHARS;
    is_one.then_some((name, rest))
}

/// What waits, what is worked on and what was finished lately, by the name each line begins with, in the order of
/// the log. `None` while no document is chosen or it was never read.
pub fn named(conn: &Connection, now: DateTime<Utc>) -> Result<Option<NamedLog>> {
    let Some(log) = kept(conn)? else {
        return Ok(None);
    };
    let (Some((read, earlier)), Some(row)) = (with_memory(&log, now), row(conn, &log.file)?) else {
        return Ok(None);
    };
    let newest = read.day(now);
    let now_there = read
        .lines
        .iter()
        .map(|l| (l.part, l.text.as_str(), l.since));
    let before = earlier
        .iter()
        .map(|s| (s.part, s.text.as_str(), Some(s.first)));
    let lines = now_there
        .chain(before)
        .filter(|(part, ..)| part.is_remembered())
        .filter_map(|(part, line, since)| {
            let (name, text) = name_in(line)?;
            Some(Named {
                name: data_line(name, NAME_CHARS),
                part,
                text: data_line(text, LINE_CHARS),
                since: since.or((part == Part::Finished).then_some(newest)),
            })
        })
        .collect();
    Ok(Some(NamedLog {
        app: read.app,
        document: row.id,
        updated: read.updated.map(String::from),
        lines,
    }))
}

/// What the Developer tab shows.
#[derive(Serialize)]
pub struct State {
    /// The chosen document; `None` when it has left PM.
    pub document: Option<Shown>,
    pub app: Option<String>,
    pub updated: Option<String>,
    pub read_at: Option<String>,
    pub lines: Vec<Line>,
    /// How many lines PM remembers, the ones above among them, and since when.
    pub remembered: usize,
    pub remembered_since: Option<Day>,
    /// How old the text is, when that is worth saying.
    pub age: Option<&'static str>,
    /// Why the last try failed.
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct Shown {
    pub id: i64,
    pub title: String,
}

/// `None` while no document is chosen.
pub fn state(conn: &Connection, now: DateTime<Utc>) -> Result<Option<State>> {
    let Some(log) = kept(conn)? else {
        return Ok(None);
    };
    let document = row(conn, &log.file)?.map(|r| Shown {
        id: r.id,
        title: r.title,
    });
    let read = with_memory(&log, now).map(|(read, _)| read);
    Ok(Some(State {
        document,
        age: read.as_ref().and_then(|r| age(r, now)),
        updated: read.as_ref().and_then(|r| r.updated).map(String::from),
        app: read.as_ref().and_then(|r| r.app.clone()),
        lines: read.map(|r| r.lines).unwrap_or_default(),
        read_at: log.read_at.map(String::from),
        remembered: log.seen.len(),
        remembered_since: log.seen.iter().map(|s| s.first).min(),
        error: log.error,
    }))
}

#[cfg(test)]
#[path = "work_log_tests.rs"]
mod tests;
