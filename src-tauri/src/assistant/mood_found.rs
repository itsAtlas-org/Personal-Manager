// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The moods that fit one question typed in Focus. Only [`super::for_chat`] asks here, once it knows that the
//! person lets the assistant see them ([`super::health_yes`]), and no chat and no other app ever does
//! (INVARIANTS.md I-51).
//!
//! The model gets the person's word for each mood, the step they gave it and the activities. **What they wrote
//! in an entry stays out**: it is a diary, and the line says where to read it. The averages are made here, and a
//! day with several entries counts once, as on the page.

use std::collections::BTreeMap;

use chrono::{Datelike, Days as Ahead, NaiveDate};
use rusqlite::Connection;

use super::bundle::Item;
use super::gather;
use super::health_found::{said, Figures};
use super::question::Span;
use crate::error::Result;
use crate::health::moods::{self, Felt};
use crate::health::Days;

/// How many days a question is about that names none: "how was my mood?".
const USUAL_DAYS: u64 = 30;
/// Past this many days a line is a month, not a day.
const DAY_BY_DAY_MOST: i64 = 31;
/// Of a day or a list of words.
const NAMED_MOST: usize = 8;

/// PM's own words above the lines.
const NOTE: &str = "Moods the user logged in an app, in their own words, each on one of five steps they gave it, \
5 the best. PM has made the averages: take them as they are. Say what they logged and how it changed. Give no \
cause for a mood and no diagnosis, use no medical words, and don't praise or scold. What they wrote in an entry \
isn't here: it is in the Health tab. If the user isn't well, be kind, and say that somebody they trust or a \
doctor can help";

/// What PM has for `asked`, or for the last thirty days.
pub fn look(conn: &Connection, asked: Option<Span>, today: NaiveDate) -> Result<Figures> {
    let back = |day: NaiveDate, by: u64| day.checked_sub_days(Ahead::new(by)).unwrap_or(day);
    let span = match asked {
        // Nothing was felt yet of what is to come.
        Some(span) if span.from <= today => Span {
            from: span.from,
            to: span.to.min(today),
        },
        _ => Span {
            from: back(today, USUAL_DAYS - 1),
            to: today,
        },
    };
    let now = Read::new(conn, span)?;
    if now.0.is_empty() {
        return Ok(Figures {
            items: Vec::new(),
            others: 0,
            note: "The user logged no mood on these days, or hasn't brought them into PM yet",
        });
    }
    let long = u64::try_from(span.days()).unwrap_or(1);
    let before = Span {
        from: back(span.from, long),
        to: back(span.from, 1),
    };
    let mut items = vec![Item::new(
        0,
        format!("{}, average: {}", said(span), now.average(|_| true)),
    )];
    let then = Read::new(conn, before)?;
    if !then.0.is_empty() {
        items.push(Item::new(
            0,
            format!(
                "Before that, {}, average: {}",
                said(before),
                then.average(|_| true)
            ),
        ));
    }
    items.push(Item::new(
        0,
        format!("How often each was logged: {}", now.names()),
    ));
    if span.days() > DAY_BY_DAY_MOST {
        let mut months: Vec<(i32, u32)> = now.0.keys().map(|d| (d.year(), d.month())).collect();
        months.dedup();
        for (year, month) in months {
            let of = now.average(|d| (d.year(), d.month()) == (year, month));
            items.push(Item::new(1, format!("{year}-{month:02}, average: {of}")));
        }
    } else {
        for (day, felt) in &now.0 {
            items.push(Item::new(1, one_day(*day, felt)));
        }
    }
    Ok(Figures {
        items,
        others: 0,
        note: NOTE,
    })
}

/// The entries by their day, each day's in the order they were felt.
struct Read(BTreeMap<NaiveDate, Vec<Felt>>);

impl Read {
    fn new(conn: &Connection, span: Span) -> Result<Self> {
        let days = Days {
            from: span.from,
            to: span.to.succ_opt().unwrap_or(span.to),
        };
        let mut all: BTreeMap<NaiveDate, Vec<Felt>> = BTreeMap::new();
        // Nothing of what was written is read.
        for felt in moods::read(conn, days, 0)?.into_iter().rev() {
            if let Ok(day) = felt.day.parse() {
                all.entry(day).or_default().push(felt);
            }
        }
        Ok(Self(all))
    }

    /// "3.6 of 5 (12 days)".
    fn average(&self, among: impl Fn(NaiveDate) -> bool) -> String {
        let days: Vec<f64> = self
            .0
            .iter()
            .filter(|(day, _)| among(**day))
            .map(|(_, felt)| {
                felt.iter().map(|f| f64::from(f.step)).sum::<f64>() / felt.len() as f64
            })
            .collect();
        let n = days.len();
        let say = if n == 1 { "day" } else { "days" };
        let mean = days.iter().sum::<f64>() / n.max(1) as f64;
        format!("{mean:.1} of 5 ({n} {say})")
    }

    /// Each mood with its step and how often it is there, the best first.
    fn names(&self) -> String {
        let mut count: BTreeMap<(std::cmp::Reverse<u8>, &str), usize> = BTreeMap::new();
        for felt in self.0.values().flatten() {
            *count
                .entry((std::cmp::Reverse(felt.step), &felt.name))
                .or_default() += 1;
        }
        let all: Vec<String> = count
            .into_iter()
            .map(|((step, name), n)| format!("{} ({} of 5) {n}", gather::title(name), step.0))
            .collect();
        few(all)
    }
}

/// "2026-12-28 Mon: good (4 of 5) at 21:30 with reading, garden; meh (3 of 5)". The words are the person's, so
/// each is cut and folded to one line like any title.
fn one_day(day: NaiveDate, felt: &[Felt]) -> String {
    let all = felt.iter().map(|f| {
        let mut text = format!("{} ({} of 5)", gather::title(&f.name), f.step);
        if let Some(time) = &f.time {
            text.push_str(&format!(" at {time}"));
        }
        if !f.activities.is_empty() {
            let with = f.activities.iter().map(|a| gather::title(a)).collect();
            text.push_str(&format!(" with {}", few(with)));
        }
        text
    });
    format!(
        "{}: {}",
        day.format("%Y-%m-%d %a"),
        all.collect::<Vec<_>>().join("; ")
    )
}

fn few(all: Vec<String>) -> String {
    let more = all.len().saturating_sub(NAMED_MOST);
    let mut text = all[..all.len() - more].join(", ");
    if more > 0 {
        text.push_str(&format!(" and {more} more"));
    }
    text
}

#[cfg(test)]
#[path = "mood_found_tests.rs"]
mod tests;
