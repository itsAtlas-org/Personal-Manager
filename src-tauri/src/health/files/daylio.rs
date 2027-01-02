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
        let words = plain(cell(line, names.first(name))?);
        (!words.is_empty()).then_some(words)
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

/// A note's words without its formatting: a line for each paragraph, point and break. A `<` that begins no tag
/// is the person's own.
fn plain(note: &str) -> String {
    let mut out = String::with_capacity(note.len());
    let mut rest = note;
    while let Some(at) = rest.find('<') {
        let (before, from) = rest.split_at(at);
        out.push_str(before);
        let tag = from[1..].trim_start_matches('/');
        let end = from
            .find('>')
            .filter(|_| tag.starts_with(|c: char| c.is_ascii_alphabetic()));
        let Some(end) = end else {
            out.push('<');
            rest = &from[1..];
            continue;
        };
        let name = tag
            .split(|c: char| !c.is_ascii_alphanumeric())
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let closes = from.starts_with("</");
        if name == "br" || (closes && matches!(name.as_str(), "p" | "div" | "li")) {
            out.push('\n');
        }
        rest = &from[end + 1..];
    }
    out.push_str(rest);
    // `&amp;` last, so a sign somebody wrote out stays as they wrote it.
    [
        ("&nbsp;", " "),
        ("&#39;", "'"),
        ("&apos;", "'"),
        ("&quot;", "\""),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&amp;", "&"),
    ]
    .iter()
    .fold(out, |text, (from, to)| text.replace(from, to))
    .chars()
    .filter(|c| *c == '\n' || !c.is_control())
    .collect::<String>()
    .trim()
    .to_string()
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
    fn a_note_is_its_words() {
        for (said, is) in [
            (
                "<p>First &amp; <b>second</b></p><p>line</p>",
                "First & second\nline",
            ),
            ("one<br/>two<BR>three", "one\ntwo\nthree"),
            ("<ul><li>a</li><li>b</li></ul>", "a\nb"),
            ("5 < 7 and I <3 this", "5 < 7 and I <3 this"),
            ("&amp;lt; stays", "&lt; stays"),
            ("<p></p>", ""),
            ("cut <b", "cut <b"),
        ] {
            assert_eq!(plain(said), is, "{said}");
        }
    }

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
