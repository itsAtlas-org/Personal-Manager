// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The times of day and the time zone a line about the calendar has in it. PM reads them itself, because a
//! small model leaves an end out, writes "1500" for "15:00", or counts a time over to the user's own zone.
//! What PM can't read here (a city no zone is named after, "3 in the afternoon") is left to the model
//! ([`super::events`]).

use std::sync::LazyLock;

use chrono::{Duration, NaiveTime, Timelike};
use chrono_tz::{Tz, TZ_VARIANTS};
use regex::{Captures, Regex};

use crate::lang::{self, fold};

/// One time of day, as somebody writes it.
const TIME: &str = r"(\d{1,2})(?:[:.](\d{2}))?(?:\s?(am\b|pm\b|a\.m\.|p\.m\.|uhr\b|h\b))?";
static CLOCK: LazyLock<Regex> = LazyLock::new(|| {
    // "1430" first, or its "14" would be read as an hour.
    Regex::new(&format!(r"([01]\d|2[0-4])([0-5]\d)\b(?:\s?h\b)?|{TIME}")).expect("a clock")
});
/// What stands between the start and the end.
static UNTIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*(?:to|until|till|til|bis|-|–|—|到|至|से)\s*$").expect("until")
});
/// A date in figures, which has no time of day in it.
static DATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}-\d{1,2}-\d{2,4}|\d{1,2}\.\d{1,2}\.\d{2,4}|\d{1,2}/\d{1,2})\b")
        .expect("a date")
});
/// "UTC+2", "GMT -3".
static OFFSET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:utc|gmt)\s?([+\-−])\s?(\d{1,2})(:?[0-5]\d)?\b").expect("an offset")
});

/// A time of day that stands in a line.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Clock {
    time: NaiveTime,
    /// It says which half of the day: "14:30", "0930", "3pm", and not "2:30".
    sure: bool,
    /// Nothing but a number: "3".
    bare: bool,
    /// Four figures: "1430".
    four: bool,
}

impl Clock {
    fn read(c: &Captures) -> Option<Self> {
        let number = |at: usize| c.get(at).and_then(|m| m.as_str().parse::<u32>().ok());
        if let (Some(h), Some(m)) = (number(1), number(2)) {
            return Some(Self {
                time: NaiveTime::from_hms_opt(h % 24, m, 0)?,
                sure: true,
                bare: false,
                four: true,
            });
        }
        let (h, m) = (number(3)?, number(4).unwrap_or(0));
        let word = c.get(5).map(|w| w.as_str());
        // "5.01" is a day of the month.
        if word.is_none() && c.get(0)?.as_str().contains('.') {
            return None;
        }
        let half = word.and_then(|w| w.chars().next().filter(|c| matches!(c, 'a' | 'p')));
        let hour = match half {
            Some(_) if !(1..=12).contains(&h) => return None,
            Some('a') => h % 12,
            Some(_) => h % 12 + 12,
            None if h == 24 && m == 0 => 0,
            None => h,
        };
        let zero = c.get(3)?.as_str().starts_with('0');
        Some(Self {
            time: NaiveTime::from_hms_opt(hour, m, 0)?,
            sure: word.is_some() || h >= 13 || zero,
            bare: word.is_none() && c.get(4).is_none(),
            four: false,
        })
    }

    /// Nobody has to say which half of the day it is in: "10:30" is that, unless the model knows better.
    fn is_full(self) -> bool {
        self.sure || (!self.bare && self.time.hour() >= 10)
    }

    /// "2027".
    fn is_a_year(self) -> bool {
        self.four && self.time.hour() == 20
    }

    /// Whether `time` can be what is meant.
    fn fits(self, time: NaiveTime) -> bool {
        let apart = (time - self.time).num_minutes();
        apart == 0 || (!self.sure && apart.abs() == 12 * 60)
    }
}

/// A time of day as a model writes it: "14:30", and "1430", "14:30:00" or "2:30 pm" as well.
pub(super) fn clock(written: &str) -> Option<NaiveTime> {
    let written = written.trim();
    let short = written.strip_suffix(":00").filter(|w| w.contains(':'));
    let written = short.unwrap_or(written);
    let found = CLOCK.captures(written)?;
    if found.get(0)?.as_str().len() != written.len() {
        return None;
    }
    Clock::read(&found).filter(|c| !c.bare).map(|c| c.time)
}

/// The times of day in a line.
#[derive(Debug, Default)]
pub(super) struct Clocks {
    all: Vec<Clock>,
    /// From, until, where the line has one such pair.
    span: Option<(Clock, Clock)>,
    /// "An hour later": the time is counted from the one an event has.
    shifts: bool,
}

impl Clocks {
    pub(super) fn read(line: &str) -> Self {
        let line = fold(line);
        // As long as it was, so that what stands beside a time is still found.
        let line = DATE.replace_all(&line, |c: &Captures| "/".repeat(c[0].len()));
        let mut found: Vec<(Clock, std::ops::Range<usize>)> = Vec::new();
        for c in CLOCK.captures_iter(&line) {
            let Some(at) = c.get(0).map(|m| m.range()) else {
                continue;
            };
            let letter = |c: char| c.is_alphanumeric() && !lang::is_unspaced(c);
            let before = line[..at.start].chars().next_back();
            let mut after = line[at.end..].chars();
            let (next, beyond) = (after.next(), after.next());
            // "3rd", "a4", "1.5", "10:000".
            if before.is_some_and(|c| letter(c) || matches!(c, '.' | ':' | '/'))
                || next.is_some_and(letter)
                || (matches!(next, Some('.' | ':' | '/' | ','))
                    && beyond.is_some_and(|c| c.is_ascii_digit()))
            {
                continue;
            }
            if let Some(clock) = Clock::read(&c) {
                found.push((clock, at));
            }
        }
        let pairs: Vec<(Clock, Clock)> = found
            .windows(2)
            .filter(|w| UNTIL.is_match(&line[w[0].1.end..w[1].1.start]))
            .map(|w| (w[0].0, w[1].0))
            // "January 2027 - 14:30".
            .filter(|(a, b)| (!a.is_a_year() || b.four) && (!b.is_a_year() || a.four))
            .collect();
        let said: Vec<_> = pairs.iter().filter(|(a, b)| !(a.bare && b.bare)).collect();
        let span = match (&said[..], &pairs[..]) {
            ([one], _) => Some(**one),
            ([], [one]) => Some(*one),
            _ => None,
        };
        let english = lang::in_english(&line);
        let shifts = lang::words(&english).any(|w| matches!(w, "later" | "earlier"));
        Self {
            all: found
                .into_iter()
                .map(|(clock, _)| clock)
                .filter(|c| !c.is_a_year())
                .collect(),
            span,
            shifts,
        }
    }

    /// The start and end a line means, where the model wrote `start` and `end`. `counted`: it may have
    /// counted them over to another clock, or made them up, so a start that isn't in the line gives way to
    /// the one that is.
    pub(super) fn meant(
        &self,
        start: Option<NaiveTime>,
        end: Option<NaiveTime>,
        counted: bool,
    ) -> (Option<NaiveTime>, Option<NaiveTime>) {
        let counted = counted && !self.shifts && !start.is_some_and(|s| self.has(s));
        if let Some((from, until)) = self.span {
            let start = match start {
                Some(s) if from.fits(s) => s,
                _ if counted && from.is_full() => from.time,
                _ => return (start, end),
            };
            // "Pages 3 to 4", too: that is no more than a guess.
            if from.bare && until.bare && end.is_some() {
                return (Some(start), end);
            }
            // "2:30 to 3" ends at the next three o'clock, whichever half of the day that is in.
            let round = if until.sure { 24 } else { 12 };
            let long = (until.time - start).num_minutes().rem_euclid(round * 60);
            let end = (long > 0).then(|| start + Duration::minutes(long));
            return (Some(start), end);
        }
        let mut full = self.all.iter().filter(|c| c.is_full());
        match (full.next(), full.next()) {
            (Some(one), None) if counted => {
                let end = start.zip(end).map(|(s, e)| one.time + (e - s));
                (Some(one.time), end)
            }
            _ => (start, end),
        }
    }

    /// Whether the line has this time of day.
    pub(super) fn has(&self, time: NaiveTime) -> bool {
        self.all.iter().any(|c| c.fits(time))
    }

    /// Whether the line says from when until when.
    pub(super) fn has_until(&self) -> bool {
        self.span.is_some()
    }

    /// Whether the line counts from the time an event has now, which is on the user's own clock.
    pub(super) fn shifts(&self) -> bool {
        self.shifts
    }
}

/// The time zone a line names for its times.
#[derive(Debug, PartialEq)]
pub(super) enum Zone {
    /// It names none.
    Own,
    /// This one, in these words of the line.
    Named(Tz, String),
    /// It speaks of one that PM can't read. `plainly`: nothing else can be meant ("time zone").
    Unread { plainly: bool },
}

/// What people write for a zone that isn't one of its cities. Of those with a daylight half both names mean
/// the place: "3pm EST" in July is New York's time.
const SHORT: &[(&str, Tz)] = &[
    ("utc", Tz::UTC),
    ("gmt", Tz::UTC),
    ("bst", Tz::Europe__London),
    ("uk", Tz::Europe__London),
    ("british", Tz::Europe__London),
    ("cet", Tz::Europe__Berlin),
    ("cest", Tz::Europe__Berlin),
    ("mez", Tz::Europe__Berlin),
    ("mesz", Tz::Europe__Berlin),
    ("eet", Tz::Europe__Athens),
    ("eest", Tz::Europe__Athens),
    ("est", Tz::America__New_York),
    ("edt", Tz::America__New_York),
    ("et", Tz::America__New_York),
    ("eastern", Tz::America__New_York),
    ("cst", Tz::America__Chicago),
    ("cdt", Tz::America__Chicago),
    ("ct", Tz::America__Chicago),
    ("central", Tz::America__Chicago),
    ("mst", Tz::America__Denver),
    ("mdt", Tz::America__Denver),
    ("mountain", Tz::America__Denver),
    ("pst", Tz::America__Los_Angeles),
    ("pdt", Tz::America__Los_Angeles),
    ("pt", Tz::America__Los_Angeles),
    ("pacific", Tz::America__Los_Angeles),
    ("ist", Tz::Asia__Kolkata),
    ("jst", Tz::Asia__Tokyo),
    ("kst", Tz::Asia__Seoul),
    ("hkt", Tz::Asia__Hong_Kong),
    ("sgt", Tz::Asia__Singapore),
    ("aest", Tz::Australia__Sydney),
    ("aedt", Tz::Australia__Sydney),
    ("awst", Tz::Australia__Perth),
    ("nzst", Tz::Pacific__Auckland),
    ("nzdt", Tz::Pacific__Auckland),
];
/// Those of [`SHORT`] that are words of a language too: only in capitals.
const CAPITALS: [&str; 4] = ["et", "ct", "pt", "ist"];
/// Those that are a zone only before "time".
const BEFORE_TIME: [&str; 6] = ["uk", "british", "eastern", "central", "mountain", "pacific"];
/// Cities in the zones' names that share theirs with a better-known one elsewhere, or with a word: the model
/// says which is meant.
const SHARED: [&str; 6] = [
    "cordoba", "la rioja", "san juan", "victoria", "easter", "wake",
];
/// What stands behind a place, or before it, where its time is meant.
const AFTER: [&str; 8] = [
    "time",
    "times",
    "timezone",
    "time zone",
    "local time",
    "zeit",
    "ortszeit",
    "zeitzone",
];
const BEFORE: [&str; 6] = [
    "timezone",
    "time zone",
    "local time",
    "zeitzone",
    "ortszeit",
    "uhrzeit",
];
const BETWEEN: [&str; 8] = ["", "in ", "of ", "for ", "is ", "von ", "at ", "the "];
/// Words before "time" that are no place: "lunch time".
const NO_PLACE: [&str; 40] = [
    "a",
    "all",
    "any",
    "arrival",
    "bed",
    "boarding",
    "break",
    "call",
    "coffee",
    "departure",
    "dinner",
    "each",
    "embarkation",
    "end",
    "every",
    "family",
    "finish",
    "first",
    "free",
    "full",
    "last",
    "launch",
    "lunch",
    "meeting",
    "new",
    "next",
    "of",
    "on",
    "part",
    "play",
    "same",
    "screen",
    "some",
    "start",
    "story",
    "tea",
    "the",
    "this",
    "travel",
    "what",
];

/// The zone a line names. "Dinner in Paris" names none: a place is one only with "time" beside it.
pub(super) fn zone(line: &str) -> Zone {
    let folded = fold(line);
    if let Some(c) = OFFSET.captures(&folded) {
        let ahead = !matches!(&c[1], "-" | "−");
        let named = c[2].parse().ok().and_then(|h| offset(ahead, h));
        return match named.filter(|_| c.get(3).is_none_or(|m| m.as_str().ends_with("00"))) {
            Some(zone) => Zone::Named(zone, c[0].to_owned()),
            None => Zone::Unread { plainly: true },
        };
    }
    let words: Vec<&str> = lang::words(&folded).collect();
    let text = format!(" {} ", words.join(" "));

    // The longest, or "Port of Spain" would be Spain's.
    let mut found: Option<(Tz, String)> = None;
    for zone in TZ_VARIANTS {
        let Some(city) = city(zone) else { continue };
        let longer = found.as_ref().is_none_or(|(z, _)| {
            (city.len(), zone.name().len())
                > (self::city(*z).unwrap_or_default().len(), z.name().len())
        });
        if !longer || !text.contains(city.as_str()) || SHARED.contains(&city.as_str()) {
            continue;
        }
        // "Paris time", "Paris's time", "Pariser Zeit".
        let behind = ["", " s", "er"].iter().flat_map(|by| {
            AFTER
                .iter()
                .map(|a| format!("{city}{by} {a}"))
                .collect::<Vec<_>>()
        });
        let ahead = BEFORE.iter().flat_map(|b| {
            BETWEEN
                .iter()
                .map(|i| format!("{b} {i}{city}"))
                .collect::<Vec<_>>()
        });
        let said = behind
            .chain(ahead)
            .find(|p| text.contains(&format!(" {p} ")));
        if let Some(said) = said {
            found = Some((zone, said));
        }
    }
    if let Some((zone, said)) = found {
        return Zone::Named(zone, said);
    }

    let is_time =
        |w: Option<&&str>| w.is_some_and(|w| AFTER.iter().any(|a| a.split(' ').next() == Some(w)));
    let is_clock = |w: &str| {
        w.starts_with(|c: char| c.is_ascii_digit()) || matches!(w, "am" | "pm" | "m" | "uhr")
    };
    for (i, word) in words.iter().enumerate() {
        let Some((_, zone)) = SHORT.iter().find(|(name, _)| name == word) else {
            continue;
        };
        let in_capitals = || lang::words(line).any(|w| w == word.to_uppercase());
        let timed = is_time(words.get(i + 1));
        let beside = i > 0 && is_clock(words[i - 1]) && !BEFORE_TIME.contains(word);
        if (timed || beside) && (!CAPITALS.contains(word) || in_capitals()) {
            return Zone::Named(*zone, (*word).to_owned());
        }
    }

    let plain = [
        "timezone",
        "time zone",
        "zeitzone",
        "ortszeit",
        "समय क्षेत्र",
        "时区",
        "時區",
    ];
    if plain.iter().any(|p| folded.contains(&fold(p))) {
        return Zone::Unread { plainly: true };
    }
    let place_time = words
        .windows(2)
        .any(|w| matches!(w[1], "time" | "zeit") && !NO_PLACE.contains(&w[0]) && !is_clock(w[0]));
    let elsewhere = ["समय", "时间", "時間"]
        .iter()
        .any(|p| folded.contains(&fold(p)));
    // "14:30 ART".
    let letters = lang::words(line).collect::<Vec<_>>().windows(2).any(|w| {
        is_clock(&w[0].to_lowercase())
            && (2..=5).contains(&w[1].len())
            && w[1].chars().all(|c| c.is_ascii_uppercase())
            && !matches!(w[1], "AM" | "PM")
    });
    match place_time || elsewhere || letters {
        true => Zone::Unread { plainly: false },
        false => Zone::Own,
    }
}

/// The zone a model wrote, whose reply has no capitals.
pub(super) fn by_name(written: &str) -> Option<Tz> {
    let written = written.trim().replace(' ', "_");
    if let Some((_, zone)) = SHORT.iter().find(|(name, _)| *name == written) {
        return Some(*zone);
    }
    TZ_VARIANTS
        .into_iter()
        .find(|z| z.name().eq_ignore_ascii_case(&written))
}

/// The zone so many hours ahead of UTC, or behind it. Its name has the sign the other way round.
fn offset(ahead: bool, hours: u32) -> Option<Tz> {
    match hours {
        0 => Some(Tz::UTC),
        _ => format!("Etc/GMT{}{hours}", if ahead { '-' } else { '+' })
            .parse()
            .ok(),
    }
}

/// The city a zone is named after, as [`fold`] writes it.
fn city(zone: Tz) -> Option<String> {
    let (area, rest) = zone.name().split_once('/')?;
    let is_place = matches!(
        area,
        "Africa"
            | "America"
            | "Antarctica"
            | "Asia"
            | "Atlantic"
            | "Australia"
            | "Europe"
            | "Indian"
            | "Pacific"
    );
    let city = rest
        .rsplit('/')
        .next()?
        .replace(['_', '-'], " ")
        .to_lowercase();
    // "Australia/North", "America/North_Dakota/Center".
    (is_place && !matches!(city.as_str(), "north" | "south" | "west" | "center" | "act"))
        .then_some(city)
}

#[cfg(test)]
#[path = "event_times_tests.rs"]
mod tests;
