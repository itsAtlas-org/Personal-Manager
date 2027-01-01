// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Daylio's own export (More › Export Entries › CSV): one line for each entry, the newest first, and a day can
//! have several. Columns go by their names, because an older file has fewer.
//!
//! The file says what a mood is called and not which of the five steps it is: the person says that once
//! (`health::moods`). It holds no pictures, and no time zone either, so a time is the one on the person's clock.

use chrono::NaiveDate;

use super::csv::{cell, Names};
use crate::health::moods::Entry;
use crate::people_google::map::strip_html;

pub fn is_one(head: &[Vec<String>]) -> bool {
    head.first().is_some_and(|top| {
        let names = Names::of(top);
        ["full_date", "time", "mood", "activities"]
            .iter()
            .all(|name| names.has(name))
    })
}

/// The entries, and how many lines couldn't be read.
pub fn read(lines: &[Vec<String>]) -> (Vec<Entry>, usize) {
    let Some((top, lines)) = lines.split_first() else {
        return (Vec::new(), 0);
    };
    let names = Names::of(top);
    let text = |line: &[String], name: &str| {
        let words = strip_html(cell(line, names.first(name))?);
        (!words.trim().is_empty()).then(|| words.trim().to_string())
    };
    let mut unread = 0;
    let mut entries = Vec::new();
    for line in lines {
        let one = || -> Option<Entry> {
            let said = cell(line, names.first("full_date"))?;
            Some(Entry {
                day: NaiveDate::parse_from_str(said, "%Y-%m-%d").ok()?,
                time: cell(line, names.first("time")).and_then(clock),
                name: cell(line, names.first("mood"))?.to_string(),
                activities: cell(line, names.first("activities"))
                    .unwrap_or("")
                    .split(" | ")
                    .map(str::trim)
                    .filter(|a| !a.is_empty())
                    .map(str::to_string)
                    .collect(),
                title: text(line, "note_title"),
                note: text(line, "note"),
            })
        };
        match one() {
            Some(entry) => entries.push(entry),
            None => unread += 1,
        }
    }
    (entries, unread)
}

/// `22:15`, `10:15 PM` or `下午10:15` as `22:15`. None for a clock PM doesn't know: the day is still right.
fn clock(said: &str) -> Option<String> {
    let mark: String = said
        .chars()
        .filter(|c| !c.is_ascii_digit() && !c.is_whitespace() && !matches!(c, ':' | '.'))
        .flat_map(char::to_lowercase)
        .collect();
    let digits: String = said
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == ':')
        .collect();
    let mut parts = digits.split(':').map(str::parse::<u32>);
    let (hour, minute) = (parts.next()?.ok()?, parts.next()?.ok()?);
    let hour = match mark.as_str() {
        "" => hour,
        "am" | "上午" if hour <= 12 => hour % 12,
        "pm" | "下午" if hour <= 12 => hour % 12 + 12,
        _ => return None,
    };
    (hour < 24 && minute < 60).then(|| format!("{hour:02}:{minute:02}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clocks_of_several_phones() {
        for (said, is) in [
            ("22:15", "22:15"),
            ("9:05", "09:05"),
            ("10:15 PM", "22:15"),
            ("10:15\u{202f}p.m.", "22:15"),
            ("12:01 AM", "00:01"),
            ("12:30 pm", "12:30"),
            ("下午10:15", "22:15"),
        ] {
            assert_eq!(clock(said).as_deref(), Some(is), "{said}");
        }
        for none in ["", "evening", "25:00", "10:75", "10:15 soir", "13"] {
            assert_eq!(clock(none), None, "{none}");
        }
    }
}
