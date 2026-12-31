// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a watched document ([`super::watch`]) is made of: its entries, and which of them are new. All of it is
//! done here in code, whatever the size of the document; no model is given one to split.
//!
//! **An entry** begins with `ENTRY <date>: <title>` on a line of its own, and has the lines `Link:`, `Type:`,
//! `Says:`, `Why for me:`, `Check:` and `Source:` under it, each of them optional and in any order. A document
//! with no such line is read by its headings, and one without headings by its paragraphs.
//!
//! **What is new** is found by comparing entries, never positions: people put new ones on top, move old ones and
//! correct them. An entry that was moved is the same one, and so is one whose words were changed a little, or
//! whose link or title stayed ([`compare`]).
//!
//! **Every word in it is outside text** (I-17): it is kept and drawn as plain text, and is never an instruction.

use std::collections::{HashMap, HashSet};

use chrono::NaiveDate;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::made_by::is_invisible;

/// The most entries that are read of one document, from the top.
pub const ENTRIES_MOST: usize = 3_000;
const TITLE_CHARS: usize = 200;
const WORDS_CHARS: usize = 600;
const SHORT_CHARS: usize = 120;
const LINK_BYTES: usize = 2_048;
/// What stands between `ENTRY` and its colon is a date, or a word or two in its place.
const DATE_CHARS: usize = 40;
/// Two texts with this much of their words in common are one text that was edited.
const ALIKE: f64 = 0.6;
/// Texts are compared word by word only while there are at most this many pairs of them: a document that was
/// rewritten from end to end has nothing to find.
const PAIRS_MOST: usize = 40_000;

/// How a document was read. When that changes, all its entries look new and none is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Layout {
    /// `ENTRY <date>: <title>`.
    Entries,
    Headings,
    Paragraphs,
}

impl Layout {
    pub fn as_str(self) -> &'static str {
        match self {
            Layout::Entries => "entries",
            Layout::Headings => "headings",
            Layout::Paragraphs => "paragraphs",
        }
    }
}

/// One entry, as PM keeps it. Empty means the document didn't say.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub title: String,
    /// `2026-12-30`.
    pub day: Option<String>,
    /// A web address, checked.
    pub link: Option<String>,
    /// Its `Type:` line.
    pub kind: String,
    pub says: String,
    /// Its `Why for me:` line.
    pub why: String,
    pub check: String,
    pub source: String,
}

impl Entry {
    /// The same for the same entry, whatever else is in the document.
    fn key(&self) -> String {
        let whole = [
            fold(&self.title),
            self.day.clone().unwrap_or_default(),
            self.link.clone().unwrap_or_default(),
        ]
        .join("\n");
        hex::encode(Sha256::digest(whole))[..16].to_owned()
    }

    fn words(&self) -> HashSet<String> {
        words(&format!("{} {}", self.title, self.says))
    }
}

/// One line of plain text for the screen: no control or invisible characters, single spaces, at most `most`.
pub fn plain(text: &str, most: usize) -> String {
    let shown: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .filter(|c| !is_invisible(*c))
        .collect();
    let folded = shown.split_whitespace().collect::<Vec<_>>().join(" ");
    if folded.chars().count() <= most {
        return folded;
    }
    let cut: String = folded.chars().take(most - 1).collect();
    format!("{}…", cut.trim_end())
}

fn fold(text: &str) -> String {
    text.to_lowercase()
}

fn words(text: &str) -> HashSet<String> {
    fold(text)
        .split(|c: char| !crate::lang::is_word_char(c))
        .filter(|w| !w.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The web address `text` begins with, or nothing. One with a name and password in it is made to look like another.
pub fn web_link(text: &str) -> Option<String> {
    let first = text.split_whitespace().next()?;
    let first = first.trim_matches(|c| matches!(c, '<' | '>'));
    if first.len() > LINK_BYTES {
        return None;
    }
    let url = Url::parse(first).ok()?;
    let is_web = matches!(url.scheme(), "http" | "https") && url.has_host();
    (is_web && url.username().is_empty() && url.password().is_none()).then(|| url.to_string())
}

/// A line without the marks a list, a heading or bold text leaves in front of it.
fn bare(line: &str) -> &str {
    line.trim().trim_start_matches(|c: char| {
        c.is_whitespace() || matches!(c, '#' | '*' | '-' | '•' | '●' | '○' | '_')
    })
}

fn unmarked(text: &str) -> &str {
    text.trim()
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '*' | '_'))
}

/// "2026-12-30", "30-12-2026", "30 December 2026", "Dec 30, 2026", with or without a time after it.
fn day_of(text: &str) -> Option<NaiveDate> {
    let text = unmarked(text).replace(',', " ");
    let parts: Vec<&str> = text.split_whitespace().collect();
    let one = parts.first()?;
    for form in ["%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%Y/%m/%d"] {
        if let Ok(day) = NaiveDate::parse_from_str(one, form) {
            return Some(day);
        }
    }
    let three = parts.get(..3)?.join(" ");
    ["%d %B %Y", "%B %d %Y"]
        .iter()
        .find_map(|form| NaiveDate::parse_from_str(&three, form).ok())
}

/// The first line of an entry: its day and its title.
fn begins(line: &str) -> Option<(Option<NaiveDate>, &str)> {
    let line = bare(line);
    let rest = line.get(..6).filter(|w| w.eq_ignore_ascii_case("entry "))?;
    let is_loud = rest.starts_with("ENTRY");
    let rest = &line[6..];
    let colons = || {
        rest.char_indices()
            .filter(|(_, c)| *c == ':')
            .map(|(at, _)| (rest[..at].trim(), &rest[at + 1..]))
            .take_while(|(before, _)| before.chars().count() <= DATE_CHARS)
    };
    // The colon after the date, and not one in a time: "ENTRY 2026-12-30 21:45: A title".
    let dated = colons()
        .filter_map(|(before, title)| Some((day_of(before)?, title)))
        .find(|(_, title)| !is_minutes(title));
    if let Some((day, title)) = dated {
        return Some((Some(day), unmarked(title)));
    }
    // "Entry requirements: two photos" is a line of some other document.
    let (_, title) = colons().next().filter(|_| is_loud)?;
    Some((None, unmarked(title)))
}

/// What follows a colon is the minutes of a time: "45: A title".
fn is_minutes(after: &str) -> bool {
    let mut chars = after.chars();
    let two = chars.by_ref().take(2).filter(char::is_ascii_digit).count() == 2;
    two && !chars.next().is_some_and(|c| c.is_alphanumeric())
}

#[derive(Clone, Copy)]
enum Field {
    Link,
    Kind,
    Says,
    Why,
    Check,
    Source,
}

const FIELDS: [(&str, Field); 6] = [
    ("link", Field::Link),
    ("type", Field::Kind),
    ("says", Field::Says),
    ("why for me", Field::Why),
    ("check", Field::Check),
    ("source", Field::Source),
];

fn field_of(line: &str) -> Option<(Field, &str)> {
    let (name, rest) = bare(line).split_once(':')?;
    let name = fold(unmarked(name));
    let (_, field) = FIELDS.iter().find(|(known, _)| *known == name)?;
    Some((*field, unmarked(rest)))
}

/// An entry while its lines are read.
#[derive(Default)]
struct Open {
    day: Option<NaiveDate>,
    title: String,
    parts: [String; 6],
}

impl Open {
    fn add(&mut self, field: Field, text: &str) {
        let part = &mut self.parts[field as usize];
        // Room for what is kept, however long the document makes one line.
        if part.len() < 4 * LINK_BYTES {
            if !part.is_empty() {
                part.push(' ');
            }
            part.extend(text.chars().take(LINK_BYTES));
        }
    }

    fn close(self) -> Option<Entry> {
        let [link, kind, says, why, check, source] = &self.parts;
        let entry = Entry {
            title: plain(&self.title, TITLE_CHARS),
            day: self.day.map(|d| d.to_string()),
            link: web_link(link),
            kind: plain(kind, SHORT_CHARS),
            says: plain(says, WORDS_CHARS),
            why: plain(why, WORDS_CHARS),
            check: plain(check, WORDS_CHARS),
            source: plain(source, WORDS_CHARS),
        };
        titled(entry)
    }
}

/// An entry is known by its title; one without borrows what it says.
fn titled(mut entry: Entry) -> Option<Entry> {
    if entry.title.is_empty() {
        entry.title = plain(&entry.says, TITLE_CHARS);
    }
    (!entry.title.is_empty()).then_some(entry)
}

fn marked(lines: &[&str]) -> Vec<Entry> {
    let mut found = Vec::new();
    let mut open: Option<Open> = None;
    let mut field: Option<Field> = None;
    for line in lines {
        if let Some((day, title)) = begins(line) {
            found.extend(open.take().and_then(Open::close));
            if found.len() >= ENTRIES_MOST {
                return found;
            }
            field = None;
            open = Some(Open {
                day,
                title: title.to_owned(),
                ..Open::default()
            });
            continue;
        }
        let Some(entry) = open.as_mut() else { continue };
        if line.trim().is_empty() {
            // What stands after a gap and has no name is no part of the line before it.
            field = None;
        } else if let Some((named, rest)) = field_of(line) {
            field = Some(named);
            entry.add(named, rest);
        } else if let Some(field) = field {
            entry.add(field, line.trim());
        }
    }
    found.extend(open.and_then(Open::close));
    found
}

fn heading(line: &str) -> Option<&str> {
    let rest = line.trim_start_matches('#');
    let marks = line.len() - rest.len();
    ((1..=6).contains(&marks) && rest.starts_with(' ')).then(|| unmarked(rest))
}

/// Every heading with the text under it, up to the next one.
fn by_headings(lines: &[&str]) -> Option<Vec<Entry>> {
    let mut found: Vec<(&str, String)> = Vec::new();
    let mut in_code = false;
    for line in lines {
        in_code ^= line.trim_start().starts_with("```");
        if let Some(title) = heading(line).filter(|t| !in_code && !t.is_empty()) {
            found.push((title, String::new()));
        } else if let Some((_, under)) = found.last_mut() {
            if under.len() < 4 * WORDS_CHARS {
                under.push_str(line.trim());
                under.push(' ');
            }
        }
    }
    (found.len() >= 2).then(|| {
        found
            .into_iter()
            .filter_map(|(title, under)| {
                titled(Entry {
                    title: plain(title, TITLE_CHARS),
                    says: plain(&under, WORDS_CHARS),
                    ..Entry::default()
                })
            })
            .collect()
    })
}

/// `one_a_line`: each line is a paragraph, as in the text Google gives of a document. Elsewhere a paragraph can
/// go over several, and an empty line ends it.
fn by_paragraphs(lines: &[&str], one_a_line: bool) -> Vec<Entry> {
    let mut found: Vec<String> = Vec::new();
    let mut goes_on = false;
    for line in lines {
        let text = bare(line);
        if text.is_empty() {
            goes_on = false;
        } else if goes_on {
            if let Some(last) = found.last_mut().filter(|p| p.len() < 4 * WORDS_CHARS) {
                last.push(' ');
                last.push_str(text);
            }
        } else {
            found.push(text.to_owned());
            goes_on = !one_a_line;
        }
    }
    found
        .iter()
        // One word by itself is a label or a leftover.
        .filter(|p| p.split_whitespace().nth(1).is_some())
        .filter_map(|p| {
            let title = plain(p, TITLE_CHARS);
            let says = if title.ends_with('…') {
                plain(p, WORDS_CHARS)
            } else {
                String::new()
            };
            titled(Entry {
                title,
                says,
                ..Entry::default()
            })
        })
        .collect()
}

/// The entries of a document, in its order, and how they were told apart. `one_a_line` as in
/// [`by_paragraphs`].
pub fn read(text: &str, one_a_line: bool) -> (Layout, Vec<Entry>) {
    let lines: Vec<&str> = text.trim_start_matches('\u{feff}').lines().collect();
    let (layout, mut entries) = if lines.iter().any(|l| begins(l).is_some()) {
        (Layout::Entries, marked(&lines))
    } else if let Some(entries) = by_headings(&lines) {
        (Layout::Headings, entries)
    } else {
        (Layout::Paragraphs, by_paragraphs(&lines, one_a_line))
    };
    entries.truncate(ENTRIES_MOST);
    (layout, entries)
}

/// An entry PM already keeps of the document.
#[derive(Clone, Debug, PartialEq)]
pub struct Known {
    pub id: i64,
    pub key: String,
    pub entry: Entry,
}

/// One entry of the document as it is now.
#[derive(Debug, PartialEq)]
pub struct Matched {
    pub key: String,
    pub entry: Entry,
    /// The kept one it is, or `None` for one that wasn't there.
    pub was: Option<i64>,
}

/// Which of `now` PM knows already: the same entry wherever it stands, else one with the same link, else the
/// same title, else nearly the same words. Each kept entry is found once.
pub fn compare(known: &[Known], now: Vec<Entry>) -> Vec<Matched> {
    let mut times: HashMap<String, usize> = HashMap::new();
    let mut read: Vec<Matched> = now
        .into_iter()
        .map(|entry| {
            let key = entry.key();
            let time = times.entry(key.clone()).or_default();
            *time += 1;
            // The same entry twice is two rows.
            let key = if *time == 1 {
                key
            } else {
                format!("{key}#{time}")
            };
            Matched {
                key,
                entry,
                was: None,
            }
        })
        .collect();
    let mut left: Vec<&Known> = known.iter().collect();
    settle(
        &mut read,
        &mut left,
        |k| Some(k.key.clone()),
        |m| Some(m.key.clone()),
    );
    let link = |e: &Entry| e.link.clone();
    settle(&mut read, &mut left, |k| link(&k.entry), |m| link(&m.entry));
    let title = |e: &Entry| Some(fold(&e.title));
    settle(
        &mut read,
        &mut left,
        |k| title(&k.entry),
        |m| title(&m.entry),
    );

    let open: Vec<usize> = (0..read.len()).filter(|i| read[*i].was.is_none()).collect();
    if open.len() * left.len() > PAIRS_MOST {
        return read;
    }
    let mut kept: Vec<(i64, HashSet<String>)> =
        left.iter().map(|k| (k.id, k.entry.words())).collect();
    for i in open {
        let words = read[i].entry.words();
        let best = kept
            .iter()
            .enumerate()
            .map(|(at, (_, other))| (at, likeness(&words, other)))
            .filter(|(_, alike)| *alike >= ALIKE)
            .max_by(|a, b| a.1.total_cmp(&b.1));
        if let Some((at, _)) = best {
            read[i].was = Some(kept.swap_remove(at).0);
        }
    }
    read
}

/// Pair what is still open by one trait, in the document's order.
fn settle<K: Eq + std::hash::Hash>(
    read: &mut [Matched],
    left: &mut Vec<&Known>,
    of_known: impl Fn(&Known) -> Option<K>,
    of_read: impl Fn(&Matched) -> Option<K>,
) {
    let mut by: HashMap<K, Vec<i64>> = HashMap::new();
    // Backwards, so that the first one is the first to be taken.
    for known in left.iter().rev() {
        if let Some(k) = of_known(known) {
            by.entry(k).or_default().push(known.id);
        }
    }
    let mut taken = HashSet::new();
    for one in read.iter_mut().filter(|m| m.was.is_none()) {
        one.was = of_read(one).and_then(|k| by.get_mut(&k)?.pop());
        taken.extend(one.was);
    }
    left.retain(|k| !taken.contains(&k.id));
}

/// How much of their words two texts share, from 0 to 1.
fn likeness(a: &HashSet<String>, b: &HashSet<String>) -> f64 {
    let shared = a.intersection(b).count();
    let all = a.len() + b.len() - shared;
    if all == 0 {
        0.0
    } else {
        shared as f64 / all as f64
    }
}

#[cfg(test)]
#[path = "entries_tests.rs"]
mod tests;
