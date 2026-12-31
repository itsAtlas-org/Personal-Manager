// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the documents the person watches ([`super::watch`]) have for a question in the Focus box. They
//! watch them because they change often, so "anything new?" and a question about one of them are answered
//! from its entries, with the day each was added.
//!
//! It costs no call of its own: the lines go with the one request the question makes anyway, and only when
//! they fit it. No chat and no other AI app sees them (`access::Area::of`).
//!
//! **Every word of an entry is outside text** (I-17), so it goes in as a line of data like all the rest.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;

use super::bundle::{Gathered, Item, Kind};
use super::cite::Target;
use super::question::{fold, is_named, Question};
use super::watch::{self, Held};
use crate::error::Result;

/// The most entries that go with one question, and how many of those for a word of the question alone.
const LINES_MOST: usize = 8;
const FOUND_MOST: usize = 5;
/// The most entries that are looked through, the last found first.
const LOOKED_MOST: usize = 2_000;

const NOTHING_NEW: &str = "Nothing was added to any of them in the last 7 days";

/// What asks after what was added, besides the words for the whole picture.
const NEWS: &[&str] = &[
    "anything new",
    "something new",
    "what is new",
    "new entries",
    "new entry",
    "new in",
    "latest",
    "added to",
    "was added",
    "were added",
    "been added",
    "got added",
    "any changes",
    "changed in",
    "has changed",
    "have changed",
    "what changed",
    "updated",
    "update on",
    "updates",
    "watched",
    "watching",
    "keep an eye",
    "keeping an eye",
];

/// The entries that fit `typed`, the best first. `None` when nothing is watched or nothing fits. `before` is
/// the line before it, for one that leans on that.
pub fn section(
    conn: &Connection,
    typed: &str,
    before: Option<&str>,
    now: DateTime<Utc>,
    zone: Tz,
) -> Result<Option<Gathered>> {
    let entries = watch::last_found(conn, now, LOOKED_MOST)?;
    if entries.is_empty() {
        return Ok(None);
    }
    let today = crate::clock::today_in_at(zone, now);
    let mut question = Question::read(typed, today);
    let mut said = fold(&question.typed);
    if let Some(before) = before.filter(|_| question.leans || question.is_bare()) {
        let before = Question::read(before, today);
        said = format!("{said} \n {}", fold(&before.typed));
        question = question.after(before);
    }
    let of_news = {
        let said = crate::lang::in_english(&said);
        NEWS.iter().any(|phrase| is_named(phrase, &said))
    };
    let meant = Meant::read(&entries, &question, &said);
    let lines: Vec<String> = entries.iter().map(|e| line(e, zone)).collect();
    let mut picked = Picked::default();

    // Their words, in what an entry itself says: a word of its document's name would be in all of them.
    let words: Vec<String> = entries.iter().map(own_words).collect();
    let scores = question.scores(&words);
    let mut best: Vec<usize> = (0..entries.len())
        .filter(|i| scores[*i] > 0.0 && (!meant.by_whole_name || meant.has(&entries[*i])))
        .collect();
    best.sort_by(|a, b| scores[*b].total_cmp(&scores[*a]));
    picked.take(best, FOUND_MOST);

    if of_news || !meant.documents.is_empty() {
        // A document they name is told of from its newest entries, also when none of them came in lately.
        let fits: Vec<usize> = (0..entries.len())
            .filter(|i| match meant.documents.is_empty() {
                true => entries[*i].fresh,
                false => meant.has(&entries[*i]),
            })
            .collect();
        let that_day: Vec<usize> = match question.span {
            Some(span) => fits
                .iter()
                .copied()
                .filter(|i| span.is_in(&lines[*i]))
                .collect(),
            None => Vec::new(),
        };
        // With nothing of that day the last ones go, and say of which day they are.
        let these = if that_day.is_empty() { fits } else { that_day };
        picked.left_out = picked.take(these, LINES_MOST);
    } else if question.everything {
        let fresh = (0..entries.len()).filter(|i| entries[*i].fresh).collect();
        picked.left_out = picked.take(fresh, FOUND_MOST);
    }

    let note = (of_news && !entries.iter().any(|e| e.fresh)).then_some(NOTHING_NEW);
    if picked.these.is_empty() && note.is_none() {
        return Ok(None);
    }
    let mut documents: HashMap<&str, Option<i64>> = HashMap::new();
    let mut items = Vec::new();
    for (rank, i) in picked.these.iter().enumerate() {
        let held = &entries[*i];
        let document = match documents.get(held.document.as_str()) {
            Some(known) => *known,
            None => {
                let id = watch::document_of(conn, &held.document)?;
                documents.insert(&held.document, id);
                id
            }
        };
        let item = Item::new(u8::try_from(rank).unwrap_or(u8::MAX), lines[*i].clone());
        items.push(match document {
            Some(id) => item.about(Target::Document { id }, held.place.clone()),
            None => item,
        });
    }
    Ok(Some(Gathered {
        unread: picked.left_out,
        note,
        ..Gathered::new(Kind::Watched, items)
    }))
}

/// The places of the entries that go, the best first.
#[derive(Default)]
struct Picked {
    these: Vec<usize>,
    left_out: usize,
}

impl Picked {
    /// Take at most `most` of `each` that aren't in yet. How many didn't get in.
    fn take(&mut self, each: Vec<usize>, most: usize) -> usize {
        let known: HashSet<usize> = self.these.iter().copied().collect();
        let new: Vec<usize> = each.into_iter().filter(|i| !known.contains(i)).collect();
        let free = LINES_MOST.saturating_sub(self.these.len()).min(most);
        self.these.extend(new.iter().take(free));
        new.len().saturating_sub(free)
    }
}

/// The watched documents a question names, by their own name or by that of their folder.
struct Meant {
    documents: HashSet<String>,
    /// It has the whole of a name, and not only a word of one.
    by_whole_name: bool,
}

impl Meant {
    fn read(entries: &[Held], question: &Question, said: &str) -> Self {
        let mut names: Vec<(&str, &str)> = Vec::new();
        let mut met = HashSet::new();
        for e in entries {
            for name in [Some(&e.place), e.folder.as_ref()].into_iter().flatten() {
                if met.insert((name, &e.document)) {
                    names.push((name, &e.document));
                }
            }
        }
        let whole: HashSet<String> = names
            .iter()
            .filter(|(name, _)| is_named(&fold(name), said))
            .map(|(_, document)| (*document).to_owned())
            .collect();
        if !whole.is_empty() {
            return Self {
                documents: whole,
                by_whole_name: true,
            };
        }
        let scores = question.scores(&names.iter().map(|(name, _)| *name).collect::<Vec<_>>());
        Self {
            documents: names
                .iter()
                .zip(scores)
                .filter(|(_, score)| *score > 0.0)
                .map(|((_, document), _)| (*document).to_owned())
                .collect(),
            by_whole_name: false,
        }
    }

    fn has(&self, entry: &Held) -> bool {
        self.documents.contains(&entry.document)
    }
}

/// With the project it was filed in, so that a question about one finds what is in it.
fn own_words(held: &Held) -> String {
    let e = &held.entry;
    let project = held.project.as_deref().unwrap_or_default();
    [&e.title, &e.says, &e.why, &e.kind, &e.source, &e.check]
        .map(String::as_str)
        .into_iter()
        .chain([project])
        .collect::<Vec<_>>()
        .join(" ")
}

/// An entry as one line. Its link stays out: an answer never has a web address.
fn line(held: &Held, zone: Tz) -> String {
    let e = &held.entry;
    let mut line = format!("\"{}\"", e.title);
    if let Some(day) = &e.day {
        line.push_str(&format!(", of {day}"));
    }
    line.push_str(&format!(", in \"{}\"", held.place));
    if let Some(at) = held.found_at {
        let day = at.with_timezone(&zone).date_naive();
        line.push_str(&format!(", added {day}"));
    }
    if let Some(project) = &held.project {
        line.push_str(&format!(", filed in \"{project}\""));
    }
    let more = [
        ("", &e.says),
        ("Type: ", &e.kind),
        ("Why for the user: ", &e.why),
        ("To check: ", &e.check),
        ("Source: ", &e.source),
    ];
    let more: Vec<String> = more
        .iter()
        .filter(|(_, words)| !words.is_empty())
        .map(|(what, words)| format!("{what}{words}"))
        .collect();
    if !more.is_empty() {
        line.push_str(&format!(": {}", more.join(" ")));
    }
    line
}

#[cfg(test)]
#[path = "watch_lines_tests.rs"]
mod tests;
