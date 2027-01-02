// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a question is about, worked out from its words alone (#1442): the parts of PM it asks after, the
//! days it names, and the words left over, which are looked for in the lines themselves. Pure, and no
//! model: a call more for every message would cost money and seconds, and could leave something out
//! without saying so.
//!
//! The topics and the days are lists of English words. A question in German, Hindi or Chinese is read into
//! those first ([`crate::lang`]). The words left over work in any language, and so do the names of projects
//! and people: "wat moet ik nog doen voor Rio?" still finds what says Rio.

use std::collections::HashSet;

use chrono::{Datelike, Days, Months, NaiveDate, Weekday};

use super::bundle::Kind;
pub use crate::lang::fold;
use crate::lang::{self, is_unspaced, words as split};

/// What is read of a long message: a question stands before or after what was pasted.
const READ_END_CHARS: usize = 500;
/// The most words looked for.
const WORDS_MOST: usize = 24;
/// The most days one question spans.
const SPAN_MOST: u64 = 400;

/// The days a question names, the last one included.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub from: NaiveDate,
    pub to: NaiveDate,
}

impl Span {
    fn new(from: NaiveDate, to: NaiveDate) -> Self {
        let last = from.checked_add_days(Days::new(SPAN_MOST)).unwrap_or(from);
        Self {
            from,
            to: to.clamp(from, last),
        }
    }

    pub fn day(on: NaiveDate) -> Self {
        Self { from: on, to: on }
    }

    pub fn days(&self) -> i64 {
        (self.to - self.from).num_days() + 1
    }

    pub fn meets(&self, other: Span) -> bool {
        self.from <= other.to && self.to >= other.from
    }

    /// Whether `line` says a day in it, written as every line of the bundle writes one. "2026-12-27 to
    /// 2026-12-30" is each day from the first to the last.
    pub fn is_in(&self, line: &str) -> bool {
        let read = |word: &str| {
            let bare = word.trim_matches(|c: char| !c.is_ascii_digit());
            NaiveDate::parse_from_str(bare, "%Y-%m-%d").ok()
        };
        let words: Vec<&str> = line.split_whitespace().collect();
        words.iter().enumerate().any(|(at, word)| {
            let dates = word
                .split(|c: char| !(c.is_ascii_digit() || c == '-'))
                .filter_map(read);
            let to = match words.get(at + 1..).unwrap_or_default() {
                ["to", day, ..] if read(day).is_some() => read(day),
                ["to", weekday, day, ..] if weekday.parse::<Weekday>().is_ok() => read(day),
                _ => None,
            };
            dates.into_iter().any(|from| {
                let to = to.filter(|to| *to >= from).unwrap_or(from);
                self.meets(Span { from, to })
            })
        })
    }
}

/// How a question wants the address book listed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Listing {
    /// By name.
    Names,
    /// The next birthday first.
    Birthdays,
    /// By when they were last seen: the latest first, or those not seen for longest.
    LastSeen { longest_ago_first: bool },
}

#[derive(Clone, Debug, Default)]
pub struct Question {
    /// What was read of it, as it was typed.
    pub typed: String,
    /// The parts of PM it asks after by name.
    pub about: Vec<Kind>,
    pub span: Option<Span>,
    /// It asks for the whole picture: "what should I focus on?".
    pub everything: bool,
    /// It asks after what is done.
    pub finished: bool,
    /// It asks after what was: "what did I have this week?". Else what is over already isn't meant.
    pub past: bool,
    pub listing: Option<Listing>,
    /// The words that name something, folded and without their endings.
    pub words: Vec<String>,
    /// It leans on what was said before: "and what's their number?".
    pub leans: bool,
    /// Those of `about` that are plainly the person's own: "my calendar", "do I have a meeting". "How do
    /// project managers plan a launch?" is about projects and about none of theirs.
    pub own: Vec<Kind>,
}

/// The words that ask after a part of PM. Whole words in a row, in the folded text.
const TOPICS: &[(Kind, &[&str])] = &[
    (
        Kind::Tasks,
        &[
            "task",
            "tasks",
            "todo",
            "todos",
            "to do",
            "to dos",
            "to do list",
            "due",
            "overdue",
            "deadline",
            "deadlines",
            "left on",
            "left for",
            "left to do",
            "is left",
            "s left",
            "remaining",
            "still open",
            "finish",
            "finished",
            "complete",
            "completed",
            "blocked",
            "blocking",
            "tick",
            "ticked",
            "plan for",
            "planned",
            "plans for",
            "should i do",
            "need to do",
            "have to do",
            "work on",
            "priorities",
            "priority",
        ],
    ),
    (
        Kind::Milestones,
        &[
            "milestone",
            "milestones",
            "deadline",
            "deadlines",
            "due",
            "left on",
            "is left",
            "s left",
            "progress",
            "launch date",
            "priorities",
        ],
    ),
    (
        Kind::Projects,
        &[
            "project",
            "projects",
            "status",
            "progress",
            "blocked",
            "stuck",
            "working on",
            "work on",
            "priorities",
            "gone quiet",
            "neglecting",
            "neglected",
        ],
    ),
    (
        Kind::Flags,
        &[
            "flag",
            "flags",
            "flagged",
            "urgent",
            "overdue",
            "attention",
            "stuck",
            "priorities",
        ],
    ),
    (
        Kind::Calendar,
        &[
            "calendar",
            "calendars",
            "meeting",
            "meetings",
            "event",
            "events",
            "appointment",
            "appointments",
            "schedule",
            "scheduled",
            "agenda",
            "am i free",
            "free time",
            "i m free",
            "available",
            "busy",
            "booked",
            "invite",
            "invited",
            "invitation",
            "what s on",
            "whats on",
            "coming up",
            "upcoming",
            "i seeing",
            "i meeting",
            "plan for",
            "planned",
            "plans for",
            "trip",
            "travel",
            "flight",
        ],
    ),
    (
        Kind::Chats,
        &[
            "chat",
            "chats",
            "conversation",
            "conversations",
            "we discuss",
            "we discussed",
            "we talked",
            "we talk about",
            "i told you",
            "you told me",
            "i asked you",
            "you said",
        ],
    ),
    (
        Kind::Documents,
        &[
            "file",
            "files",
            "document",
            "documents",
            "docs",
            "folder",
            "folders",
            "spreadsheet",
            "spreadsheets",
            "pdf",
            "pdfs",
            "drive",
            "onedrive",
            "imported",
            "uploaded",
        ],
    ),
    (
        Kind::People,
        &[
            "contact",
            "contacts",
            "address book",
            "people",
            "person",
            "who",
            "whose",
            "whom",
            "birthday",
            "birthdays",
            "phone",
            "phone number",
            "number for",
            "mobile number",
            "s number",
            "his number",
            "her number",
            "their number",
            "email address",
            "s email",
            "his email",
            "her email",
            "their email",
            "home address",
            "s address",
            "his address",
            "her address",
            "their address",
            "friend",
            "friends",
            "family",
            "colleague",
            "colleagues",
            "last see",
            "last saw",
            "last seen",
            "last meet",
            "last met",
            "last spoke",
            "last speak",
            "relatives",
        ],
    ),
    (
        Kind::Pinboard,
        &[
            "pinboard", "note", "notes", "sticky", "stickies", "pinned", "jotted",
        ],
    ),
    (Kind::Mods, &["mod", "mods"]),
    (
        Kind::Preferences,
        &[
            "my preferences",
            "know about me",
            "learned about me",
            "learnt about me",
            "remember about me",
            "how i like",
        ],
    ),
    (
        Kind::Mail,
        &[
            "mail",
            "mails",
            "email",
            "emails",
            "e mail",
            "e mails",
            "inbox",
            "gmail",
            "outlook",
            "newsletter",
            "newsletters",
            "reply",
            "replied",
            "replies",
            "wrote to me",
            "write to me",
            "wrote me",
            "written to me",
            "sent me",
            "heard from",
            "hear from",
            "heard back",
            "hear back",
            "waiting on me",
            "waiting for me",
        ],
    ),
    (
        Kind::Mood,
        &[
            "mood",
            "moods",
            "daylio",
            "did i feel",
            "was i feeling",
            "have i felt",
            "have i been feeling",
            "was i happy",
            "was i happiest",
            "was i sad",
        ],
    ),
    (
        Kind::Health,
        &[
            "sleep",
            "slept",
            "sleeping",
            "asleep",
            "nap",
            "naps",
            "rem",
            "many steps",
            "step count",
            "daily steps",
            "steps did i",
            "steps have i",
            "steps a day",
            "steps per day",
            "steps today",
            "steps yesterday",
            "workout",
            "workouts",
            "did i work out",
            "exercise",
            "exercised",
            "heart rate",
            "heart rate variability",
            "hrv",
            "pulse",
            "weight",
            "weigh",
            "weighed",
            "calories",
            "kcal",
            "my health",
            "health figures",
            "fitness",
            "my recovery",
            "my strain",
            "strava",
            "whoop",
            "fitbit",
            "google fit",
            "google health",
            "my run",
            "my runs",
            "my last run",
            "far did i run",
            "far did i walk",
            "far have i run",
            "far have i walked",
            "did i walk",
            "have i walked",
            "i walk more",
            "walked more",
            "i go running",
            "i went running",
            "went for a run",
            "go for a run",
            "many runs",
            "i swim",
            "i cycle",
            "active minutes",
        ],
    ),
];

/// What asks for the whole picture.
const EVERYTHING: &[&str] = &[
    "focus on",
    "should i focus",
    "catch me up",
    "bring me up to date",
    "what matters",
    "what s important",
    "whats important",
    "what s going on",
    "whats going on",
    "what is going on",
    "plan my day",
    "plan my week",
    "plan my month",
    "plan my morning",
    "plan my afternoon",
    "my day look",
    "my week look",
    "overview",
    "what did i miss",
    "what have i missed",
    "what am i missing",
    "what am i forgetting",
    "am i forgetting",
    "summary of everything",
    "summarise everything",
    "summarize everything",
    "what should i do",
    "what do i need to know",
    "what s new",
    "whats new",
];

/// What asks which of their things comes first, but only where it is said of oneself: "the most important city
/// in Peru" is no such question.
const WHAT_FIRST: &[&str] = &[
    "most important",
    "important thing",
    "important things",
    "most urgent",
    "first priority",
    "top priority",
    "biggest priority",
    "to get done",
    "to be done",
    "should i start",
    "do i start",
    "should i do first",
    "should i do next",
    "do i do first",
    "do i do next",
];

const ONESELF: &[&str] = &["i", "my", "me", "we", "our"];

/// Said of one's own things, whatever they are.
const OWN: &[&str] = &[
    "do i have",
    "have i",
    "did i",
    "am i",
    "i have",
    "i ve got",
    "i need to do",
    "should i do",
    "what s on",
    "whats on",
    "what is on",
    "is due",
    "s due",
    "are due",
    "overdue",
    "is left on",
    "s left on",
    "is left for",
    "s left for",
    "left to do",
    "in pm",
    "when is my",
    "when do i",
    "where am i",
    "who am i",
    "i doing",
    "we discussed",
    "we talked",
    "we talk about",
    "i told you",
    "you told me",
    "i asked you",
    "you said",
    "address book",
    "whose birthday",
    "whose birthdays",
    "birthdays",
];

/// These name a thing of the world as often as one of the person's, so only "my flight" is theirs.
const OWN_ONLY_WITH_MY: &[&str] = &[
    "trip",
    "travel",
    "flight",
    "who",
    "people",
    "person",
    "drive",
    "available",
];

/// Said of the person's own mail alone.
const NEW_MAIL: &[&str] = &[
    "new mail",
    "new mails",
    "new email",
    "new emails",
    "unread",
    "the inbox",
    "wrote to me",
    "write to me",
    "wrote me",
    "sent me",
    "waiting on me",
    "waiting for me",
    "heard back",
];

/// Said of oneself, these are about what was: "I slept", with the day in between in another language.
const HEALTH_DONE: &[&str] = &["slept", "exercised", "weighed", "many steps"];

/// How many words after "my" may stand before the thing: "my last two meetings".
const MY_REACHES: usize = 4;

const FINISHED: &[&str] = &[
    "finished",
    "completed",
    "done",
    "ticked",
    "get done",
    "got done",
    "accomplish",
    "accomplished",
    "achieved",
    "did i do",
    "have i done",
    "did i finish",
    "did i complete",
];

/// Said of what isn't done yet, so "done" in it doesn't ask after what is.
const STILL_TO_DO: &[&str] = &[
    "to get done",
    "to be done",
    "have to get",
    "need to get",
    "must get",
    "should get",
    "can i get done",
    "isn t done",
    "not done",
    "not yet done",
];

/// Said of what was. "What have I got on this week?" isn't among them.
const WHAT_WAS: &[&str] = &[
    "did", "was", "were", "had", "happened", "so far", "been", "earlier", "attended", "went",
];

const LEANING: &[&str] = &[
    "it", "its", "that", "this", "those", "these", "them", "they", "their", "theirs", "him", "his",
    "he", "she", "her", "hers", "there", "then", "one", "ones", "same", "also", "too", "else",
    "again",
];

/// Words that say how a thing is asked and never which thing. The topics' own single words are left out
/// by [`Question::read`] too.
const EMPTY_WORDS: &str = "a about above across actually after again against ago all almost along already also \
always am an and another any anybody anyone anything are around as ask at away back be because been \
before being below best better between big both bring but by came can cannot can't come comes coming \
could couldn day days did didn different do does doesn doing don done down during each early either \
else end enough even ever every everybody everyone everything exactly few find first for from full further \
gave get gets getting give given go goes going gone good got had has have haven having he hello help her \
here hers hey hi him his how however i id if in info information inside instead into is isn it its just keep \
kind know known last late later latest least less let like list little ll long look looking looks lot made \
make makes making many matter may maybe me mean might mine missing month months more morning most \
much must my myself name named names near need needs never new next no nobody none nor not nothing now of \
off often ok okay old on once one ones only open or other others our out over own part past perhaps please \
pm possible put quick quickly quite rather re read ready really recent recently remind right said same saw \
say says see seen set several shall she should show since small so some somebody someone something soon \
start started still stop such sure take taken tell than thank thanks that the their them then there these \
they thing things think this those though through till time times to today together told tomorrow tonight \
too took total try under until up upon us use used using ve very want wanted wants was wasn way we week \
weekend weeks well went were what whats when where which while who whole whom whose why will with within \
without won work working works would wouldn write wrote year years yes yesterday yet you your yours \
afternoon evening night noon midnight hour hours minute minutes current currently access able answer \
check search add update move call called live lives living born old turn turning turns happen happened \
happening happens left leave mine details detail anything interesting based include including everybody \
monday tuesday wednesday thursday friday saturday sunday january february march april june july august \
september october november december";

/// A word without its plural, so "flights" finds "flight". English, and only where it is safe.
pub(super) fn stem(word: &str) -> &str {
    let long = word.len() > 3 && word.is_ascii();
    match word.strip_suffix('s') {
        Some(one) if long && !one.ends_with(['s', 'u', 'i']) => one,
        _ => word,
    }
}

/// The start and the end of a long message, by characters.
fn both_ends(message: &str) -> String {
    let chars: Vec<char> = message.chars().collect();
    if chars.len() <= 2 * READ_END_CHARS {
        return message.to_owned();
    }
    let head: String = chars[..READ_END_CHARS].iter().collect();
    let tail: String = chars[chars.len() - READ_END_CHARS..].iter().collect();
    format!("{head} \n {tail}")
}

/// Whether `phrase` stands in `spaced`, a text of words with one space around each.
fn says(spaced: &str, phrase: &str) -> bool {
    spaced.contains(&format!(" {phrase} "))
}

fn says_any(spaced: &str, phrases: &[&str]) -> bool {
    phrases.iter().any(|p| says(spaced, p))
}

impl Question {
    /// Read `message`, typed on `today`.
    pub fn read(message: &str, today: NaiveDate) -> Self {
        let typed = both_ends(message);
        let read = lang::read(&fold(&typed));
        let folded = read.english;
        let tokens: Vec<&str> = split(&folded).collect();
        let spaced = format!(" {} ", tokens.join(" "));

        let mut about: Vec<Kind> = TOPICS
            .iter()
            .filter(|(_, phrases)| says_any(&spaced, phrases))
            .map(|(kind, _)| *kind)
            .collect();
        // Somebody's email address is a contact's, and no mail.
        let address = [
            "email address",
            "s email",
            "his email",
            "her email",
            "their email",
        ];
        if says_any(&spaced, &address) && !says_any(&spaced, &["emails", "inbox", "gmail"]) {
            about.retain(|k| *k != Kind::Mail);
        }
        if says_any(&spaced, &["mood board", "mood boards"]) {
            about.retain(|k| *k != Kind::Mood);
        }
        let span = span_in(&folded, today);
        // A day alone is a question about that day. "How did I sleep on Monday?" isn't.
        let of_oneself = |k: &Kind| matches!(k, Kind::Health | Kind::Mood);
        if span.is_some() && (about.is_empty() || !about.iter().all(of_oneself)) {
            for kind in [Kind::Calendar, Kind::Tasks] {
                if !about.contains(&kind) {
                    about.push(kind);
                }
            }
        }

        let mut own = own_among(&about, span.is_some(), &tokens, &spaced);
        // Which comes first is in no single part, and a small model has room for few.
        if says_any(&spaced, WHAT_FIRST) && says_any(&spaced, ONESELF) {
            for kind in [Kind::Tasks, Kind::Flags, Kind::Milestones, Kind::Calendar] {
                if !about.contains(&kind) {
                    about.push(kind);
                }
            }
            for kind in [Kind::Tasks, Kind::Calendar] {
                if !own.contains(&kind) {
                    own.push(kind);
                }
            }
        }

        let empty: HashSet<&str> = EMPTY_WORDS.split_whitespace().collect();
        let topical: HashSet<&str> = TOPICS
            .iter()
            // "Weight" is as often a word of a document.
            .filter(|(kind, _)| !of_oneself(kind))
            .flat_map(|(_, phrases)| phrases.iter().copied())
            .filter(|p| !p.contains(' '))
            // These name a thing as often as they ask after a part of PM.
            .filter(|p| !matches!(*p, "flight" | "trip" | "travel" | "drive" | "invitation"))
            .collect();
        let mut words: Vec<String> = Vec::new();
        for token in read.left.iter().flat_map(|word| split(word)) {
            if token.chars().any(is_unspaced) {
                let chars: Vec<char> = token.chars().collect();
                words.extend(chars.windows(2).map(|w| w.iter().collect::<String>()));
                continue;
            }
            let digits = token.chars().all(|c| c.is_ascii_digit());
            let short = token.chars().count() < if digits { 4 } else { 2 };
            if !short && !empty.contains(token) && !topical.contains(token) {
                words.push(stem(token).to_owned());
            }
        }
        let mut seen = HashSet::new();
        words.retain(|w| seen.insert(w.clone()));
        words.truncate(WORDS_MOST);

        let people = about.contains(&Kind::People);
        Self {
            everything: says_any(&spaced, EVERYTHING),
            finished: says_any(&spaced, FINISHED) && !says_any(&spaced, STILL_TO_DO),
            past: says_any(&spaced, WHAT_WAS),
            listing: people.then(|| listing(&spaced)).flatten(),
            leans: says_any(&spaced, LEANING)
                || spaced.starts_with(" and ")
                || spaced.starts_with(" what about ")
                || spaced.starts_with(" how about "),
            typed,
            about,
            span,
            words,
            own,
        }
    }

    /// This question read with the one before it, for a message that leans on it: what it says itself
    /// goes first, and a day of its own takes the place of the other's.
    pub fn after(mut self, before: Question) -> Self {
        if self.about.is_empty() {
            self.everything |= before.everything;
            self.listing = self.listing.or(before.listing);
        }
        // "And their number?" is about contacts alone, though the one before was about the calendar.
        let own_topic = !self.about.is_empty() && self.span.is_none();
        if !own_topic {
            // "And on Thursday?" after "what did I finish on Wednesday?" is about what is finished too.
            self.finished |= before.finished;
            self.past |= before.past;
            for kind in before.about {
                if !self.about.contains(&kind) {
                    self.about.push(kind);
                }
            }
            self.span = self.span.or(before.span);
            for kind in before.own {
                if !self.own.contains(&kind) {
                    self.own.push(kind);
                }
            }
        }
        for word in before.words {
            if !self.words.contains(&word) {
                self.words.push(word);
            }
        }
        self.words.truncate(WORDS_MOST);
        self
    }

    /// Nothing in it says what it is about.
    pub fn is_bare(&self) -> bool {
        self.about.is_empty() && self.words.is_empty() && !self.everything
    }

    pub fn asks(&self, kind: Kind) -> bool {
        self.about.contains(&kind)
    }

    /// Which of the question's words are in `text`, by their place among them.
    pub fn words_in(&self, text: &str) -> Vec<bool> {
        let folded = fold(text);
        let said: HashSet<&str> = split(&folded).map(stem).collect();
        let is_in = |w: &String| match w.chars().any(is_unspaced) {
            true => folded.contains(w.as_str()),
            false => said.contains(w.as_str()),
        };
        self.words.iter().map(is_in).collect()
    }

    /// Whether the message says one of `phrases`: whole words in a row, folded.
    pub fn says_one_of(&self, phrases: &[&str]) -> bool {
        let said = lang::in_english(&fold(&self.typed));
        let spaced = format!(" {} ", split(&said).collect::<Vec<_>>().join(" "));
        says_any(&spaced, phrases)
    }

    /// How well each of `texts` fits the words of the question: 0 where none is in it. A word that is in
    /// few of them counts for more than one that is in many, and one that is in most of a long list says
    /// nothing.
    pub fn scores<T: AsRef<str>>(&self, texts: &[T]) -> Vec<f64> {
        let mut scores = vec![0.0; texts.len()];
        if self.words.is_empty() {
            return scores;
        }
        let folded: Vec<String> = texts.iter().map(|t| fold(t.as_ref())).collect();
        let said: Vec<HashSet<&str>> = folded
            .iter()
            .map(|t| split(t).map(stem).collect())
            .collect();
        let too_many = (texts.len() / 3).max(12);
        for word in &self.words {
            let unspaced = word.chars().any(is_unspaced);
            let hits: Vec<usize> = (0..texts.len())
                .filter(|i| match unspaced {
                    true => folded[*i].contains(word.as_str()),
                    false => said[*i].contains(word.as_str()),
                })
                .collect();
            if hits.is_empty() || hits.len() > too_many {
                continue;
            }
            let worth = (1.0 + texts.len() as f64 / hits.len() as f64).ln();
            for i in hits {
                scores[i] += worth;
            }
        }
        scores
    }
}

/// Which of `about` are the person's own things.
fn own_among(about: &[Kind], names_a_day: bool, tokens: &[&str], spaced: &str) -> Vec<Kind> {
    // "Do I have to file it?" has nothing to do with a file of theirs.
    let said = spaced.replace(" have to ", " must ");
    let plainly = says_any(&said, OWN);
    let after_my: Vec<String> = tokens
        .iter()
        .enumerate()
        .filter(|(_, word)| matches!(**word, "my" | "our" | "mine"))
        .map(|(at, _)| {
            let near = tokens.iter().skip(at + 1).take(MY_REACHES).copied();
            format!(" {} ", near.collect::<Vec<_>>().join(" "))
        })
        .collect();
    let phrases_of = |kind: &Kind| {
        let found = TOPICS.iter().find(|(of, _)| of == kind);
        found.map(|(_, phrases)| *phrases).unwrap_or_default()
    };
    let only_a_day = names_a_day && !about.iter().any(|k| says_any(&said, phrases_of(k)));
    let is_own = |kind: &Kind| {
        let phrases = phrases_of(kind);
        let named = |p: &&str| says(&said, p) && !OWN_ONLY_WITH_MY.contains(p);
        // A day has no word of its own among them: "am I doing anything tomorrow?".
        let by_day = only_a_day && matches!(kind, Kind::Calendar | Kind::Tasks);
        *kind == Kind::Preferences
            // "Any new emails?" is about nobody else's.
            || (*kind == Kind::Mail && says_any(&said, NEW_MAIL))
            || (*kind == Kind::Health
                && says_any(&said, ONESELF)
                && says_any(&said, HEALTH_DONE))
            || after_my.iter().any(|near| says_any(near, phrases))
            || (plainly && (by_day || phrases.iter().any(named)))
    };
    about.iter().copied().filter(is_own).collect()
}

/// Whether `text` writes `name`, one word, as a name: with its capital, somewhere other than at the start
/// of a sentence, where every word has one. With `alone`, not beside another word with a capital either,
/// so that "Ana Pauker" isn't the Ana in the address book.
pub fn is_written_as_a_name(name: &str, text: &str, alone: bool) -> bool {
    struct Word<'a> {
        bare: &'a str,
        ends_sentence: bool,
        ends: bool,
    }
    let key = fold(name);
    let words: Vec<Word> = text
        .split_whitespace()
        .map(|word| {
            let bare = word.trim_matches(|c: char| !c.is_alphanumeric());
            Word {
                bare: bare.split(['\'', '\u{2019}']).next().unwrap_or(bare),
                ends_sentence: word.ends_with(['.', '!', '?', ':']),
                ends: !word.ends_with(char::is_alphanumeric),
            }
        })
        .collect();
    let starts = |at: usize| at == 0 || words[at - 1].ends_sentence;
    let capital = |w: &Word| w.bare != "I" && w.bare.chars().next().is_some_and(char::is_uppercase);
    (0..words.len()).any(|at| {
        let word = &words[at];
        let before = at > 0 && !starts(at - 1) && !words[at - 1].ends && capital(&words[at - 1]);
        let after = !word.ends && words.get(at + 1).is_some_and(capital);
        capital(word) && !starts(at) && fold(word.bare) == key && !(alone && (before || after))
    })
}

/// Whether the folded `name`, as whole words in a row, is in the folded `text`.
pub fn is_named(name: &str, text: &str) -> bool {
    let words: Vec<&str> = split(name).collect();
    if words.iter().map(|w| w.chars().count()).sum::<usize>() < 2 {
        return false;
    }
    if name.chars().any(is_unspaced) {
        return text.contains(name);
    }
    let spaced = format!(" {} ", split(text).collect::<Vec<_>>().join(" "));
    says(&spaced, &words.join(" "))
}

fn listing(spaced: &str) -> Option<Listing> {
    if says_any(spaced, &["birthday", "birthdays"]) {
        return Some(Listing::Birthdays);
    }
    let last_seen = [
        "last see",
        "last saw",
        "last seen",
        "last meet",
        "last met",
        "last spoke",
        "last speak",
        "haven t seen",
        "havent seen",
        "not seen",
        "haven t spoken",
        "lost touch",
        "in touch",
        "reach out to",
        "catch up with",
        "seen lately",
        "seen recently",
        "met recently",
        "met lately",
    ];
    if says_any(spaced, &last_seen) {
        let longest = [
            "haven t seen",
            "havent seen",
            "not seen",
            "haven t spoken",
            "lost touch",
            "in touch",
            "reach out to",
            "catch up with",
        ];
        return Some(Listing::LastSeen {
            longest_ago_first: says_any(spaced, &longest),
        });
    }
    let all = [
        "contact",
        "contacts",
        "address book",
        "people",
        "friends",
        "family",
        "colleagues",
        "relatives",
        "who do i know",
    ];
    says_any(spaced, &all).then_some(Listing::Names)
}

const WEEKDAYS: [(&[&str], Weekday); 7] = [
    (&["monday", "mondays"], Weekday::Mon),
    (&["tuesday", "tuesdays", "tues"], Weekday::Tue),
    (&["wednesday", "wednesdays", "weds"], Weekday::Wed),
    (&["thursday", "thursdays", "thurs"], Weekday::Thu),
    (&["friday", "fridays"], Weekday::Fri),
    (&["saturday", "saturdays"], Weekday::Sat),
    (&["sunday", "sundays"], Weekday::Sun),
];

const MONTHS: [(&str, &str); 12] = [
    ("january", "jan"),
    ("february", "feb"),
    ("march", "mar"),
    ("april", "apr"),
    ("may", "may"),
    ("june", "jun"),
    ("july", "jul"),
    ("august", "aug"),
    ("september", "sep"),
    ("october", "oct"),
    ("november", "nov"),
    ("december", "dec"),
];

/// Said of what has been, so a day without "last" may be behind as well as ahead.
const PAST: &[&str] = &[
    "did",
    "was",
    "were",
    "had",
    "went",
    "happened",
    "met",
    "saw",
    "finished",
    "completed",
    "ago",
    "last",
    "past",
    "done",
];

/// The days the folded text names: all of them, from the first to the last.
fn span_in(folded: &str, today: NaiveDate) -> Option<Span> {
    // A date is one word: 2026-01-05, 5-1, 05/01/2027. So is a range before a month, 3-5.
    let words: Vec<&str> = folded
        .split(|c: char| !(c.is_alphanumeric() || matches!(c, '-' | '/')))
        .map(|w| w.trim_matches(['-', '/']))
        .filter(|w| !w.is_empty())
        .collect();
    let past = words.iter().any(|w| PAST.contains(w));
    let mut found: Vec<Span> = Vec::new();
    for at in 0..words.len() {
        found.extend(span_at(&words, at, today, past));
    }
    let from = found.iter().map(|s| s.from).min()?;
    let to = found.iter().map(|s| s.to).max()?;
    Some(Span::new(from, to))
}

fn span_at(words: &[&str], at: usize, today: NaiveDate, past: bool) -> Option<Span> {
    let word = words[at];
    let before = at.checked_sub(1).map(|i| words[i]).unwrap_or_default();
    let after = words.get(at + 1).copied().unwrap_or_default();
    let ahead = |days: u64| today.checked_add_days(Days::new(days));
    let back = |days: u64| today.checked_sub_days(Days::new(days));
    match word {
        "today" | "tonight" | "todays" => return Some(Span::day(today)),
        "tomorrow" | "tomorrows" if before == "after" => return ahead(2).map(Span::day),
        "tomorrow" | "tomorrows" => return ahead(1).map(Span::day),
        "yesterday" | "yesterdays" if before == "before" => return back(2).map(Span::day),
        "yesterday" | "yesterdays" => return back(1).map(Span::day),
        "weekend" => {
            let to_saturday = u64::from((12 - today.weekday().num_days_from_monday()) % 7);
            let coming = match today.weekday() {
                Weekday::Sun => back(1)?,
                _ => ahead(to_saturday)?,
            };
            let from = match before {
                "last" => coming.checked_sub_days(Days::new(7))?,
                "next" => return Some(Span::new(coming, coming.checked_add_days(Days::new(8))?)),
                _ => coming,
            };
            return Some(Span::new(from, from.checked_add_days(Days::new(1))?));
        }
        _ => {}
    }
    if let Some((_, day)) = WEEKDAYS.iter().find(|(names, _)| names.contains(&word)) {
        let coming = (0..7).filter_map(ahead).find(|d| d.weekday() == *day)?;
        let week = Days::new(7);
        return Some(match before {
            "last" => Span::day((1..8).filter_map(back).find(|d| d.weekday() == *day)?),
            // Some people mean the coming one, and some the one after.
            "next" => Span::new(coming, coming.checked_add_days(week)?),
            _ if past => Span::new(coming.checked_sub_days(week)?, coming),
            _ => Span::day(coming),
        });
    }
    if let Some(span) = unit_span(words, at, today) {
        return Some(span);
    }
    // The 3-5 of "3-5 Jan" is two days and no date.
    let is_month = MONTHS
        .iter()
        .any(|(long, short)| after == *long || after == *short);
    if let Some(span) = written_date(word, today, past).filter(|_| !is_month) {
        return Some(span);
    }
    month_span(word, before, after, words.get(at + 2).copied(), today, past)
}

/// "this week", "next month", "in 3 weeks", "the last 10 days", "2 months ago", "the next few days".
fn unit_span(words: &[&str], at: usize, today: NaiveDate) -> Option<Span> {
    let word = words[at];
    let before = at.checked_sub(1).map(|i| words[i]).unwrap_or_default();
    let further = at.checked_sub(2).map(|i| words[i]).unwrap_or_default();
    let after = words.get(at + 1).copied().unwrap_or_default();
    let days_of = |unit: &str, n: u32| -> Option<u64> {
        Some(
            u64::from(n)
                * match unit {
                    "day" | "days" => 1,
                    "week" | "weeks" => 7,
                    "month" | "months" => 31,
                    "year" | "years" => 365,
                    _ => return None,
                },
        )
    };
    let unit = days_of(word, 1)?;
    let ahead = |days: u64| today.checked_add_days(Days::new(days));
    let back = |days: u64| today.checked_sub_days(Days::new(days));

    let n = match before {
        "a" | "an" | "one" => Some(1),
        "two" | "couple" => Some(2),
        "three" | "few" | "several" => Some(3),
        "four" => Some(4),
        "five" => Some(5),
        "six" => Some(6),
        other => other.parse::<u32>().ok().filter(|n| (1..=400).contains(n)),
    };
    if let Some(n) = n {
        let days = days_of(word, n)?;
        if after == "ago" {
            // "Two weeks ago" is around then, and "two days ago" is that day.
            let around = if unit == 1 { 0 } else { unit / 2 };
            return Some(Span::new(
                back(days + around)?,
                back(days.saturating_sub(around))?,
            ));
        }
        // A few days of these may be wide of the mark, and "few" is any.
        let days = if before == "few" {
            days_of(word, 5)?
        } else {
            days
        };
        return match further {
            "in" => {
                let around = if unit == 1 { 0 } else { unit / 2 };
                Some(Span::new(
                    ahead(days.saturating_sub(around))?,
                    ahead(days + around)?,
                ))
            }
            "next" | "coming" => Some(Span::new(today, ahead(days)?)),
            "last" | "past" | "previous" => Some(Span::new(back(days)?, today)),
            _ => None,
        };
    }
    let monday = back(u64::from(today.weekday().num_days_from_monday()))?;
    let first = today.with_day(1)?;
    match (before, word) {
        ("this", "week") => Some(Span::new(monday, monday.checked_add_days(Days::new(6))?)),
        ("next", "week") => {
            let from = monday.checked_add_days(Days::new(7))?;
            Some(Span::new(from, from.checked_add_days(Days::new(6))?))
        }
        ("coming", "week") => Some(Span::new(today, ahead(7)?)),
        ("last" | "previous", "week") => Some(Span::new(
            monday.checked_sub_days(Days::new(7))?,
            monday.pred_opt()?,
        )),
        ("past", "week" | "month" | "year") => Some(Span::new(back(unit)?, today)),
        ("this", "month") => Some(month_of(first)),
        ("next", "month") => Some(month_of(first.checked_add_months(Months::new(1))?)),
        ("last" | "previous", "month") => Some(month_of(first.checked_sub_months(Months::new(1))?)),
        ("this", "year") => year(today.year()),
        ("next", "year") => year(today.year() + 1),
        ("last" | "previous", "year") => year(today.year() - 1),
        _ => None,
    }
}

fn year(of: i32) -> Option<Span> {
    Some(Span::new(
        NaiveDate::from_ymd_opt(of, 1, 1)?,
        NaiveDate::from_ymd_opt(of, 12, 31)?,
    ))
}

/// The whole month that begins on `first`.
fn month_of(first: NaiveDate) -> Span {
    let last = first
        .checked_add_months(Months::new(1))
        .and_then(|d| d.pred_opt())
        .unwrap_or(first);
    Span::new(first, last)
}

/// 2026-01-05, and day first as PM writes it: 5-1, 05/01/2027.
fn written_date(word: &str, today: NaiveDate, past: bool) -> Option<Span> {
    let parts: Vec<&str> = word.split(['-', '/']).collect();
    let numbers: Option<Vec<u32>> = parts.iter().map(|p| p.parse().ok()).collect();
    match (numbers?.as_slice(), parts.first()?.len()) {
        ([y, m, d], 4) => NaiveDate::from_ymd_opt(i32::try_from(*y).ok()?, *m, *d).map(Span::day),
        ([d, m, y], _) => {
            let y = i32::try_from(*y).ok()?;
            let y = if y < 100 { y + 2000 } else { y };
            NaiveDate::from_ymd_opt(y, *m, *d).map(Span::day)
        }
        ([d, m], _) => nearest(today, past, |y| NaiveDate::from_ymd_opt(y, *m, *d)).map(Span::day),
        _ => None,
    }
}

/// The date of this year, the last or the next that is nearest to today, and behind it if it is `past`.
fn nearest(
    today: NaiveDate,
    past: bool,
    on: impl Fn(i32) -> Option<NaiveDate>,
) -> Option<NaiveDate> {
    [today.year(), today.year() + 1, today.year() - 1]
        .into_iter()
        .filter_map(on)
        .filter(|d| !past || *d <= today)
        .min_by_key(|d| (*d - today).num_days().abs())
}

/// "in March", "5 January 2027", "January 5th", "3-5 Jan". A short name counts only beside a number, and so
/// does a month that is a word of its own unless something before it says it is a month.
fn month_span(
    word: &str,
    before: &str,
    after: &str,
    further: Option<&str>,
    today: NaiveDate,
    past: bool,
) -> Option<Span> {
    let at = MONTHS.iter().position(|(long, short)| {
        word == *long || word == *short || (*short == "sep" && word == "sept")
    })?;
    let month = u32::try_from(at).ok()? + 1;
    let number = |w: &str| -> Option<(u32, u32)> {
        let plain = |w: &str| -> Option<u32> {
            let digits = w.trim_end_matches(|c: char| c.is_ascii_alphabetic());
            let ending = &w[digits.len()..];
            let day = digits.parse().ok().filter(|d| (1..=31).contains(d))?;
            matches!(ending, "" | "st" | "nd" | "rd" | "th").then_some(day)
        };
        match w.split_once('-') {
            Some((a, b)) => Some((plain(a)?, plain(b)?)),
            None => plain(w).map(|d| (d, d)),
        }
    };
    let year_of = |w: Option<&str>| {
        w.filter(|w| w.len() == 4)
            .and_then(|w| w.parse::<i32>().ok())
            .filter(|y| (1900..2200).contains(y))
    };
    // "5 January 2027", then "January 5, 2027".
    let (days, year) = match (number(before), number(after)) {
        (Some(days), _) => (Some(days), year_of(Some(after))),
        (None, Some(days)) => (Some(days), year_of(further)),
        (None, None) => (None, year_of(Some(after))),
    };
    if let Some((first, last)) = days {
        let on = |day: u32| {
            let of = |y: i32| NaiveDate::from_ymd_opt(y, month, day);
            match year {
                Some(y) => of(y),
                None => nearest(today, past, of),
            }
        };
        return Some(Span::new(on(first)?, on(last)?));
    }
    let (long, _) = MONTHS[at];
    let introduced = matches!(
        before,
        "in" | "of"
            | "for"
            | "this"
            | "next"
            | "last"
            | "since"
            | "until"
            | "by"
            | "during"
            | "from"
            | "to"
            | "early"
            | "late"
            | "mid"
    );
    if word != long || (matches!(long, "march" | "may") && !introduced && year.is_none()) {
        return None;
    }
    let first = |y: i32| NaiveDate::from_ymd_opt(y, month, 1);
    let start = match (year, before) {
        (Some(y), _) => first(y)?,
        (None, "next") => nearest(today, false, |y| first(y).filter(|d| *d > today))?,
        (None, "last") => nearest(today, true, |y| {
            first(y).filter(|d| month_of(*d).to < today)
        })?,
        (None, _) => nearest(today, past, first)?,
    };
    Some(month_of(start))
}

#[cfg(test)]
#[path = "question_tests.rs"]
mod tests;
