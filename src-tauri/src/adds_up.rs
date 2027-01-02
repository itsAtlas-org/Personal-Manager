// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What adds up (#148): one reminder made of several facts that say little alone. "No answer from Tom yet" is
//! not worth a line, nor is "the order is due on Friday"; that it is Tom's answer the order waits for is.
//!
//! Plain rules over what PM holds already, with no model, and pure: `commands::adds_up` reads the facts and
//! the person sees them on Focus. There are three ways to add up:
//!
//! - **Something is due, and somebody waits.** A task or milestone is due within [`AHEAD`] days, and a mail
//!   between the person and somebody it is for has no answer, either way round.
//! - **You meet somebody you owe something**, today or tomorrow: an answer, or a task that is for them.
//! - **Something is due, not begun, and the days until then are taken** by the calendar.
//!
//! What one task or milestone collects is one reminder. A reminder always rests on two kinds of source at
//! least, and says every fact it rests on, so that the person can see where PM is wrong.
//!
//! **It reaches nobody but the person** (INVARIANTS.md I-40, I-47): the facts hold mail, and whom a task is for.

use std::cmp::Reverse;
use std::collections::HashSet;

use chrono::{Days, NaiveDate};
use serde::Serialize;

use crate::assistant::cite::Target;
use crate::focus_shown;

/// So many days before something is due its people's mail counts.
pub const AHEAD: u64 = 5;
/// What was due longer ago than this is forgotten, not late.
const LATE_DAYS: u64 = 14;
/// An older mail is hardly what today's deadline waits for.
pub const LETTER_DAYS: u64 = 21;
/// Something due this soon and not begun needs the time that is left.
const SOON: u64 = 2;
/// The part of a day that can be worked in, in minutes, and how little of it left until the day is too little.
const DAY: (u32, u32) = (9 * 60, 18 * 60);
const LITTLE: u32 = 3 * 60;
/// With more people on it, nobody brings a thing of their own to a meeting.
const CROWD: usize = 8;
/// The most that one reminder says of one kind of thing: two mails, two tasks.
const EACH_MOST: usize = 2;
/// The most of the things that one full calendar stands in the way of; the others are counted.
const CROWDED_MOST: usize = 3;

/// Somebody in People.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct Who {
    #[serde(skip)]
    pub id: i64,
    pub uid: String,
    pub name: String,
}

/// Who wrote last.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Waits {
    /// The person's answer is missing.
    You,
    /// The other's is.
    Them,
}

/// A mail that asks for an answer and has none.
#[derive(Clone)]
pub struct Letter {
    pub id: i64,
    pub with: Who,
    pub waits: Waits,
    pub subject: String,
    pub on: NaiveDate,
    /// The project its subject names.
    pub project: Option<String>,
}

/// A task or a milestone that is still open.
#[derive(Clone)]
pub struct Thing {
    /// `Target::Task` or `Target::Milestone`.
    pub target: Target,
    pub title: String,
    pub project: Option<String>,
    pub due: Option<NaiveDate>,
    /// Its day is that of an event, so that day itself is no time to work on it.
    pub until_event: bool,
    pub begun: bool,
    /// Whom it is for, by the person's own word.
    pub people: Vec<i64>,
}

/// An event that hasn't begun, with somebody else on it.
#[derive(Clone)]
pub struct Meeting {
    pub id: String,
    pub title: String,
    pub start: String,
    pub all_day: bool,
    pub day: NaiveDate,
    pub with: Vec<Who>,
}

/// Everything the rules look at.
pub struct Facts {
    pub today: NaiveDate,
    /// Minutes since midnight.
    pub now: u32,
    pub things: Vec<Thing>,
    /// The newest first.
    pub letters: Vec<Letter>,
    /// The soonest first.
    pub meetings: Vec<Meeting>,
    /// What takes the person's time: the day, and from when until when, in minutes.
    pub booked: Vec<(NaiveDate, u32, u32)>,
    /// Who is on which project that is going on.
    pub on_projects: Vec<(i64, String)>,
}

/// One fact, in the parts the page makes a sentence of.
#[derive(Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Fact {
    Letter {
        who: Who,
        waits: Waits,
        subject: String,
        on: NaiveDate,
        /// Days from today, below zero.
        days: i64,
        href: String,
    },
    Due {
        title: String,
        project: Option<String>,
        on: NaiveDate,
        /// Days from today; below zero it is late.
        days: i64,
        begun: bool,
        href: String,
    },
    /// A task for somebody, with no day to say.
    Open { title: String, href: String },
    Meeting {
        who: Who,
        title: String,
        on: NaiveDate,
        start: String,
        all_day: bool,
        /// Days from today.
        days: i64,
        href: String,
    },
    /// So many more things are due by then and not begun.
    More { count: usize },
    /// How much the calendar takes until then.
    Booked { minutes: u32 },
}

/// One reminder.
#[derive(Clone, PartialEq, Serialize)]
pub struct Reminder {
    /// What it is put away by. Another as soon as it rests on other facts.
    pub key: String,
    pub facts: Vec<Fact>,
    /// Tomorrow is too late to do something about it: it is due by then, or the meeting is today.
    pub pressing: bool,
    #[serde(skip)]
    day: NaiveDate,
    /// What it rests on, each by a name that stays.
    #[serde(skip)]
    rests_on: Vec<String>,
}

/// What adds up, the most pressing first.
pub fn reminders(facts: &Facts) -> Vec<Reminder> {
    let mut things: Vec<&Thing> = facts.things.iter().collect();
    // A mail is told with one thing only: the first that is due, and there the one that is for its person.
    things.sort_by_key(|t| (t.due, t.people.is_empty()));
    let mut told = HashSet::new();
    let mut crowded = Vec::new();
    let mut found = Vec::new();
    for thing in things {
        let little = taken(facts, thing);
        match of_thing(facts, thing, little, &mut told) {
            Some(reminder) => found.push(reminder),
            None => crowded.extend(little.map(|minutes| (thing, minutes))),
        }
    }
    found.extend(of_full_days(facts, &crowded));
    // The next time the person meets somebody is the one to be ready for.
    let mut met = HashSet::new();
    for meeting in facts.meetings.iter().filter(|m| m.with.len() <= CROWD) {
        for who in &meeting.with {
            if met.insert(who.id) {
                found.extend(of_meeting(facts, meeting, who, &told));
            }
        }
    }
    let all: Vec<HashSet<String>> = found
        .iter()
        .map(|r| r.rests_on.iter().cloned().collect())
        .collect();
    // What another reminder says already, and more, isn't said twice.
    let mut kept: Vec<Reminder> = Vec::new();
    for (n, reminder) in found.into_iter().enumerate() {
        let is_told = all
            .iter()
            .enumerate()
            .any(|(m, other)| m != n && all[n].is_subset(other) && (all[n] != *other || m < n));
        if !is_told {
            kept.push(reminder);
        }
    }
    kept.sort_by_key(|r| (r.day, Reverse(r.facts.len())));
    kept
}

/// What is due, with who waits for whom, when they meet, and how little time is left (`little`).
fn of_thing(
    facts: &Facts,
    thing: &Thing,
    little: Option<u32>,
    told: &mut HashSet<i64>,
) -> Option<Reminder> {
    let due = thing.due?;
    if due > facts.today + Days::new(AHEAD) || due + Days::new(LATE_DAYS) < facts.today {
        return None;
    }
    let letters: Vec<&Letter> = facts
        .letters
        .iter()
        .filter(|l| !told.contains(&l.id) && is_about(facts, l, thing) && has_waited(facts, l, due))
        .take(EACH_MOST)
        .collect();
    if letters.is_empty() {
        return None;
    }
    let mut made = Making::default();
    for letter in &letters {
        told.insert(letter.id);
        made.letter(facts, letter);
    }
    made.due(facts, thing, due);
    // The next time they meet is when to ask.
    let next = facts
        .meetings
        .iter()
        .filter(|m| m.day <= due && m.with.len() <= CROWD)
        .find_map(|m| {
            let is_theirs = |w: &&Who| letters.iter().any(|l| l.with.id == w.id);
            Some((m, m.with.iter().find(is_theirs)?))
        });
    if let Some((meeting, who)) = next {
        made.meeting(facts, meeting, who);
    }
    if let Some(minutes) = little {
        made.add("booked".into(), Fact::Booked { minutes });
    }
    made.done(facts, due, 1)
}

/// One reminder for everything that isn't begun and that the days until then have no room for.
fn of_full_days(facts: &Facts, crowded: &[(&Thing, u32)]) -> Option<Reminder> {
    let mut made = Making::default();
    for (n, (thing, _)) in crowded.iter().enumerate() {
        let due = thing.due?;
        if n < CROWDED_MOST {
            made.due(facts, thing, due);
        } else {
            made.rests_on.push(format!("{} {due}", thing.target.href()));
        }
    }
    if crowded.len() > CROWDED_MOST {
        let count = crowded.len() - CROWDED_MOST;
        made.facts.push(Fact::More { count });
    }
    let minutes = crowded.iter().map(|(_, minutes)| *minutes).max()?;
    made.add("booked".into(), Fact::Booked { minutes });
    made.done(facts, crowded[0].0.due?, 1)
}

/// A meeting with somebody, with what the person owes them, less the mails `told` beside something due.
fn of_meeting(
    facts: &Facts,
    meeting: &Meeting,
    who: &Who,
    told: &HashSet<i64>,
) -> Option<Reminder> {
    if meeting.day > facts.today + Days::new(1) {
        return None;
    }
    let mut made = Making::default();
    made.meeting(facts, meeting, who);
    let owed = |l: &&Letter| l.waits == Waits::You && l.with.id == who.id && !told.contains(&l.id);
    for letter in facts.letters.iter().filter(owed).take(EACH_MOST) {
        made.letter(facts, letter);
    }
    let until = facts.today + Days::new(AHEAD);
    let for_them = |t: &&Thing| t.people.contains(&who.id) && t.due.is_none_or(|d| d <= until);
    for thing in facts.things.iter().filter(for_them).take(EACH_MOST) {
        match thing.due {
            Some(due) => made.due(facts, thing, due),
            None => made.add(
                thing.target.href(),
                Fact::Open {
                    title: thing.title.clone(),
                    href: thing.target.href(),
                },
            ),
        }
    }
    made.done(facts, meeting.day, 0)
}

/// Whether a letter may be what this waits for: it is with somebody it is for, or, where the person named
/// nobody, with somebody on its project, and the subject names the project or they are on no other.
fn is_about(facts: &Facts, letter: &Letter, thing: &Thing) -> bool {
    if !thing.people.is_empty() {
        return thing.people.contains(&letter.with.id);
    }
    let Some(project) = &thing.project else {
        return false;
    };
    let mut theirs = facts
        .on_projects
        .iter()
        .filter(|(id, _)| *id == letter.with.id)
        .map(|(_, name)| name);
    match &letter.project {
        Some(named) => named == project && theirs.any(|name| name == project),
        None => theirs.next() == Some(project) && theirs.next().is_none(),
    }
}

/// A mail of today has had no time to be answered, nor one of yesterday unless it is urgent.
fn has_waited(facts: &Facts, letter: &Letter, due: NaiveDate) -> bool {
    let patience = if due > facts.today + Days::new(SOON) {
        2
    } else {
        1
    };
    letter.on + Days::new(patience) <= facts.today
}

/// The minutes the calendar takes until something is due, where it isn't begun and is left with too few.
fn taken(facts: &Facts, thing: &Thing) -> Option<u32> {
    let due = thing.due?;
    if thing.begun || due < facts.today || due > facts.today + Days::new(SOON) {
        return None;
    }
    let (mut booked, mut free) = (0, 0);
    for day in facts.today.iter_days().take_while(|d| *d <= due) {
        if thing.until_event && day == due {
            break;
        }
        let from = if day == facts.today {
            facts.now.clamp(DAY.0, DAY.1)
        } else {
            DAY.0
        };
        let taken = covered(&facts.booked, day, from);
        booked += taken;
        free += DAY.1 - from - taken;
    }
    // A short evening is no news: it is the calendar that has to have taken the time.
    (free < LITTLE && booked >= LITTLE).then_some(booked)
}

/// The minutes of `day` between `from` and its end that something stands in, each once.
fn covered(booked: &[(NaiveDate, u32, u32)], day: NaiveDate, from: u32) -> u32 {
    let mut spans: Vec<(u32, u32)> = booked
        .iter()
        .filter(|(on, _, _)| *on == day)
        .map(|(_, a, b)| ((*a).max(from), (*b).min(DAY.1)))
        .filter(|(a, b)| a < b)
        .collect();
    spans.sort_unstable();
    let (mut at, mut sum) = (from, 0);
    for (a, b) in spans {
        sum += b.saturating_sub(a.max(at));
        at = at.max(b);
    }
    sum
}

/// A reminder being put together.
#[derive(Default)]
struct Making {
    facts: Vec<Fact>,
    rests_on: Vec<String>,
}

impl Making {
    fn add(&mut self, name: String, fact: Fact) {
        self.rests_on.push(name);
        self.facts.push(fact);
    }

    fn due(&mut self, facts: &Facts, thing: &Thing, due: NaiveDate) {
        let href = thing.target.href();
        self.add(
            format!("{href} {due}"),
            Fact::Due {
                title: thing.title.clone(),
                project: thing.project.clone(),
                on: due,
                days: (due - facts.today).num_days(),
                begun: thing.begun,
                href,
            },
        );
    }

    fn letter(&mut self, facts: &Facts, letter: &Letter) {
        let href = Target::Mail { id: letter.id }.href();
        self.add(
            href.clone(),
            Fact::Letter {
                who: letter.with.clone(),
                waits: letter.waits,
                subject: letter.subject.clone(),
                on: letter.on,
                days: (letter.on - facts.today).num_days(),
                href,
            },
        );
    }

    fn meeting(&mut self, facts: &Facts, meeting: &Meeting, who: &Who) {
        let href = Target::Event {
            id: meeting.id.clone(),
        }
        .href();
        self.add(
            format!("{href} {}", who.id),
            Fact::Meeting {
                who: who.clone(),
                title: meeting.title.clone(),
                on: meeting.day,
                start: meeting.start.clone(),
                all_day: meeting.all_day,
                days: (meeting.day - facts.today).num_days(),
                href,
            },
        );
    }

    /// One fact alone is no news. It presses from so many days (`within`) before its day.
    fn done(mut self, facts: &Facts, day: NaiveDate, within: u64) -> Option<Reminder> {
        if self.facts.len() < 2 {
            return None;
        }
        self.rests_on.sort();
        let key = focus_shown::key_of(None, &format!("adds up {}", self.rests_on.join(" ")));
        Some(Reminder {
            key,
            facts: self.facts,
            pressing: day <= facts.today + Days::new(within),
            day: day.max(facts.today),
            rests_on: self.rests_on,
        })
    }
}

#[cfg(test)]
#[path = "adds_up_tests.rs"]
mod tests;
