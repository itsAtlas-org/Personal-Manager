// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the assistant is shown, cut to size. Pure: lines in, one text out, no database and no model.
//!
//! **Every size here is a promise.** A local server that is sent more than its window drops the front of
//! the prompt and says nothing, so lines are counted with the pessimistic
//! [`context_budget::est_tokens_upper`] and a bundle is never larger than the room it was given. What
//! didn't fit is counted and said, to the model and to the person.
//!
//! **Every line is somebody's data** (I-17): a title from an invitation, a note, a contact's name. Each is
//! folded to one line, stripped of what could close the fence, and marked with a dash, so nothing in it can
//! look like a heading of PM's or like a second line. A line about one thing starts with the id a model
//! cites it by ([`super::cite`]). The whole of it sits between two fences, in what
//! will be the user's message and never the system prompt.
//!
//! The lines hold contact values, so no type here that carries one has a `Debug`.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use super::cite::{defuse, Cited, Target};
use crate::context_budget::{est_tokens_upper, prompt_ceiling};
use crate::openrouter::clip_prompt_line;
use crate::retrieval::{sanitize_source_field, SOURCE_FENCE};

/// What a part of the bundle is about, in the order the model reads them. Each has its entry in the list of
/// sources ([`super::sources::of`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// The plan the assistant made for today, for a question in the Focus box about it (#1446).
    Plan,
    /// What the files hold on a question typed there.
    Passages,
    /// What the documents they watch have for it ([`super::watch_lines`]).
    Watched,
    /// What a first look noted of each project, for the plan that follows it (#1444).
    Notes,
    /// What they put away from the last plans, for the plan that follows.
    PutAway,
    Flags,
    Calendar,
    Tasks,
    Milestones,
    Projects,
    Chats,
    Documents,
    /// What the user's other AI apps say they are doing ([`super::work_log`]); only once one is chosen.
    Work,
    People,
    Pinboard,
    Mods,
    Preferences,
    Mail,
    /// Steps, sleep and workouts, for a question in the Focus box alone ([`super::health_found`]).
    Health,
    /// Moods from an app that logs them, for a question in the Focus box alone ([`super::mood_found`]).
    Mood,
    /// What PM says about itself, for a question about PM (#1478). None of the next five is in the daily
    /// bundle, and no chat sees them.
    Guide,
    /// What is on, installed and connected on this computer.
    Here,
    /// What went wrong in it lately, by PM's own record ([`super::pm_troubles`]).
    Troubles,
    /// PM's public list on GitHub.
    Public,
    /// What says that the person makes PM themselves.
    Maker,
}

impl Kind {
    #[cfg(test)]
    pub const ALL: [Kind; 12] = [
        Kind::Flags,
        Kind::Calendar,
        Kind::Tasks,
        Kind::Milestones,
        Kind::Projects,
        Kind::Chats,
        Kind::Documents,
        Kind::People,
        Kind::Pinboard,
        Kind::Mods,
        Kind::Preferences,
        Kind::Mail,
    ];

    /// Its heading, for the model and for the inspector.
    pub fn title(self) -> &'static str {
        match self {
            Kind::Plan => "The plan you made for today",
            Kind::Passages => "Found in their files and past chats",
            Kind::Watched => "In documents the user watches",
            Kind::Notes => "Your notes on each project",
            Kind::PutAway => "Points of your last plans that the user put away",
            Kind::Flags => "Needs attention",
            Kind::Calendar => "Calendar",
            Kind::Tasks => "Tasks",
            Kind::Milestones => "Milestones",
            Kind::Projects => "Projects",
            Kind::Chats => "Recent chats",
            Kind::Documents => "Documents",
            Kind::Work => "Work in other AI apps",
            Kind::People => "People",
            Kind::Pinboard => "Pinboard notes",
            Kind::Mods => "Other mods",
            Kind::Preferences => "How the user likes things",
            Kind::Mail => "Mail",
            Kind::Health => "Health figures",
            Kind::Mood => "Moods",
            Kind::Guide => "How PM works",
            Kind::Here => "On this computer",
            Kind::Troubles => "What went wrong in PM lately",
            Kind::Public => "PM's public list",
            Kind::Maker => "Whether the user makes PM",
        }
    }

    /// Its share of the room when every section wants more than there is. What one doesn't use goes to
    /// the others ([`share_out`]).
    fn weight(self) -> i64 {
        match self {
            Kind::Calendar
            | Kind::Tasks
            | Kind::Notes
            | Kind::Passages
            | Kind::Health
            | Kind::Mood => 18,
            Kind::People | Kind::Mail => 12,
            Kind::Projects | Kind::Plan | Kind::Watched => 10,
            Kind::Flags | Kind::Milestones | Kind::Chats | Kind::Documents | Kind::Work => 8,
            Kind::Pinboard | Kind::PutAway => 4,
            Kind::Mods | Kind::Preferences => 3,
            Kind::Guide => 40,
            Kind::Public => 22,
            Kind::Here => 18,
            Kind::Troubles => 24,
            Kind::Maker => 10,
        }
    }

    /// The most characters one line of it may have.
    fn line_max(self) -> usize {
        match self {
            Kind::Passages => 2_400,
            Kind::People | Kind::Mail => 1_200,
            Kind::Chats
            | Kind::Documents
            | Kind::Watched
            | Kind::Health
            | Kind::Mood
            | Kind::Troubles => 600,
            Kind::Guide => 1_000,
            Kind::Pinboard => 400,
            Kind::Mods => 200,
            _ => 320,
        }
    }

    /// The same in a small room, where one long line would be the whole section: short enough that a few
    /// fit in its share. `weights` is what the sections beside it weigh, itself included: with only a few
    /// of them, as in chat, each has more room.
    fn line_max_in(self, room: Room, weight: i64, weights: i64) -> usize {
        let share = usize::try_from(room.0 * weight / weights.max(1)).unwrap_or(0);
        self.line_max().min(share.max(SHORTEST))
    }

    /// Whether its lines still say what matters when they are cut: the name and the days come first in them.
    fn shortens(self) -> bool {
        matches!(
            self,
            Kind::Tasks | Kind::Calendar | Kind::Milestones | Kind::Projects
        )
    }
}

/// How much more a part weighs that the question is about.
const ASKED_WEIGHS: i64 = 4;
const SHORTEST: usize = 80;
/// What lines are cut to, in turn, where not all of them fit.
const SHORTER: [usize; 4] = [200, 140, 110, SHORTEST];

/// The one thing a line is about.
#[derive(Clone)]
pub struct About {
    pub target: Target,
    /// What it is called.
    pub label: String,
    /// The id it is cited by, once [`super::cite::number`] has given it one.
    pub id: String,
}

/// One line that may go in, as it was read.
#[derive(Clone)]
pub struct Item {
    pub text: String,
    /// What goes first when not everything fits; 0 is the most pressing. The lines that made it keep the
    /// order they were read in.
    pub rank: u8,
    /// The project it belongs to, which is how [`everything`] splits.
    pub project: Option<String>,
    pub about: Option<About>,
}

impl Item {
    pub fn new(rank: u8, text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            rank,
            project: None,
            about: None,
        }
    }

    pub fn about(mut self, target: Target, label: impl Into<String>) -> Self {
        self.about = Some(About {
            target,
            label: label.into(),
            id: String::new(),
        });
        self
    }

    pub fn of(mut self, project: Option<&str>) -> Self {
        self.project = project.map(str::to_owned);
        self
    }
}

/// Everything read for one section.
#[derive(Clone)]
pub struct Gathered {
    pub kind: Kind,
    pub items: Vec<Item>,
    /// How many more there are that weren't read, because the reading itself has a limit.
    pub unread: usize,
    /// PM's own words about the section, such as why it is empty. Never data.
    pub note: Option<&'static str>,
    /// The question is about this part, so where the room is short it goes before the rest.
    pub asked: bool,
}

impl Gathered {
    pub fn new(kind: Kind, items: Vec<Item>) -> Self {
        Self {
            kind,
            items,
            unread: 0,
            note: None,
            asked: false,
        }
    }
}

/// How much there is room for, in tokens.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Room(i64);

/// Kept free of a model's window for PM's own instructions, which go with the bundle.
const INSTRUCTIONS_TOKENS: i64 = 900;
/// The most a bundle takes however large the window is: past this a cheap model stops using what it reads.
const MOST_TOKENS: i64 = 12_000;

impl Room {
    /// For a model served with `window` tokens; `None` is one PM doesn't know the window of. A window too
    /// small for the instructions still gets half of what may be sent.
    pub fn for_window(window: Option<i64>) -> Self {
        Self::for_ceiling(prompt_ceiling(window))
    }

    /// For a prompt of `ceiling` tokens at most (`llm_gateway::prompt_ceiling_for`).
    pub fn for_ceiling(ceiling: Option<i64>) -> Self {
        let Some(ceiling) = ceiling else {
            return Self(MOST_TOKENS);
        };
        Self((ceiling - INSTRUCTIONS_TOKENS.min(ceiling / 2)).min(MOST_TOKENS))
    }

    /// Room for `tokens` and no more.
    pub fn of(tokens: i64) -> Self {
        Self(tokens.clamp(0, MOST_TOKENS))
    }

    /// What is left beside another `tokens` of data, or nothing when that is more than a quarter of it.
    pub fn beside(self, tokens: i64) -> Option<Self> {
        (tokens <= self.0 / 4).then_some(Self(self.0 - tokens))
    }

    #[cfg(test)]
    pub fn tokens(self) -> i64 {
        self.0
    }
}

/// One section as it went in.
#[derive(Clone, Serialize)]
pub struct Section {
    pub kind: Kind,
    pub title: &'static str,
    pub lines: Vec<String>,
    /// The size of its lines, and the most they were allowed.
    pub tokens: i64,
    pub budget: i64,
    pub left_out: usize,
    pub note: Option<&'static str>,
}

/// One text for one request: all of [`what_changed`], or one project's worth of [`everything`].
#[derive(Clone, Serialize)]
pub struct Part {
    /// The project it is about; `None` for everything that belongs to none.
    pub project: Option<String>,
    pub sections: Vec<Section>,
    pub text: String,
    /// What the ids in `text` stand for. PM's own to look up, so it isn't sent to the page.
    #[serde(skip)]
    pub refs: Vec<Cited>,
    /// The size of `text`, counted high, and the room it had.
    pub tokens: i64,
    pub room: i64,
}

/// `text` as one line of data: whitespace of every kind folded, control characters and forged `[1]` and
/// `[T1]` citations defused, and cut to `max` characters.
pub fn data_line(text: &str, max: usize) -> String {
    let folded = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let safe = defuse(&sanitize_source_field(&folded));
    if safe.chars().count() <= max {
        return clip_prompt_line(&safe, max);
    }
    format!("{}…", clip_prompt_line(&safe, max - 1))
}

/// Divide `room` between sections that need `needs` tokens and weigh `weights`: each gets its share, and
/// what one doesn't need is shared again among those that want more.
fn share_out(needs: &[i64], weights: &[i64], room: i64) -> Vec<i64> {
    let mut given = vec![0; needs.len()];
    let mut open: Vec<usize> = (0..needs.len()).filter(|i| needs[*i] > 0).collect();
    let mut left = room.max(0);
    while !open.is_empty() {
        let weight: i64 = open.iter().map(|i| weights[*i]).sum();
        let share = |i: usize| left * weights[i] / weight.max(1);
        let (content, wanting): (Vec<usize>, Vec<usize>) =
            open.iter().partition(|i| needs[**i] <= share(**i));
        if content.is_empty() {
            for i in wanting {
                given[i] = share(i);
            }
            return given;
        }
        for i in &content {
            given[*i] = needs[*i];
        }
        left -= content.iter().map(|i| needs[*i]).sum::<i64>();
        open = wanting;
    }
    given
}

/// A line as it is written, behind the id of what it is about.
fn written(item: &Item, line: &str) -> String {
    match item.about.as_ref().filter(|a| !a.id.is_empty()) {
        Some(about) => format!("- [{}] {line}\n", about.id),
        None => format!("- {line}\n"),
    }
}

/// Which of `costs` fit in `budget`, by rank and then by the order they came in. One that is too large is
/// passed over, so a long note doesn't keep out the short ones after it.
fn that_fit(items: &[Item], costs: &[i64], budget: i64) -> Vec<usize> {
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by_key(|i| items[*i].rank);
    let mut left = budget;
    let mut kept: Vec<usize> = order
        .into_iter()
        .filter(|i| {
            let fits = costs[*i] <= left;
            if fits {
                left -= costs[*i];
            }
            fits
        })
        .collect();
    kept.sort_unstable();
    kept
}

fn heading(kind: Kind) -> String {
    format!("## {}\n", kind.title())
}

fn left_out_line(n: usize) -> String {
    format!("({n} more left out)\n")
}

/// Put `gathered` in one text that fits `room`. `opening` is PM's own words (the date, what the marks
/// mean); a project's name goes in as data.
fn fit(opening: &str, project: Option<&str>, gathered: &[&Gathered], room: Room) -> Part {
    let weights: Vec<i64> = gathered
        .iter()
        .map(|g| g.kind.weight() * if g.asked { ASKED_WEIGHS } else { 1 })
        .collect();
    let in_lines = |g: &Gathered, max: usize| -> (Vec<String>, Vec<i64>) {
        let each = g.items.iter().map(|i| {
            let line = data_line(&i.text, max);
            let cost = est_tokens_upper(&written(i, &line));
            (line, cost)
        });
        each.unzip()
    };
    let (mut lines, mut costs): (Vec<Vec<String>>, Vec<Vec<i64>>) = gathered
        .iter()
        .zip(&weights)
        .map(|(g, weight)| in_lines(g, g.kind.line_max_in(room, *weight, weights.iter().sum())))
        .unzip();

    // What is there whatever fits: PM's own words, with room to say in each section what is missing.
    let start = match project {
        Some(name) => format!(
            "{opening}\n{SOURCE_FENCE}\nProject: {}\n",
            data_line(name, 120)
        ),
        None => format!("{opening}\n{SOURCE_FENCE}\n"),
    };
    let end = SOURCE_FENCE.to_string();
    let empty: Vec<&str> = gathered
        .iter()
        .filter(|g| g.items.is_empty() && g.note.is_none() && project.is_none())
        .map(|g| g.kind.title())
        .collect();
    let nothing = if empty.is_empty() {
        String::new()
    } else {
        format!("Nothing in: {}.\n", empty.join(", "))
    };
    let frame = |g: &Gathered, left_out: usize| {
        let mut text = heading(g.kind);
        if let Some(note) = g.note {
            text.push_str(&format!("({note})\n"));
        }
        if left_out > 0 {
            text.push_str(&left_out_line(left_out));
        }
        text
    };
    let speaks = |g: &Gathered| !g.items.is_empty() || g.note.is_some();
    let fixed: i64 = est_tokens_upper(&start)
        + est_tokens_upper(&end)
        + est_tokens_upper(&nothing)
        + gathered
            .iter()
            .filter(|g| speaks(g))
            .map(|g| est_tokens_upper(&frame(g, g.items.len() + g.unread)))
            .sum::<i64>();

    let needs: Vec<i64> = costs.iter().map(|of| of.iter().sum()).collect();
    let budgets = share_out(&needs, &weights, room.0 - fixed);
    // Every task in a few words says more than two of them with their reasons.
    for (i, g) in gathered.iter().enumerate() {
        if needs[i] <= budgets[i] || !g.kind.shortens() {
            continue;
        }
        for max in SHORTER {
            let (short, cost) = in_lines(g, max);
            let fits = cost.iter().sum::<i64>() <= budgets[i];
            (lines[i], costs[i]) = (short, cost);
            if fits {
                break;
            }
        }
    }

    let mut text = start;
    let mut sections = Vec::new();
    let mut refs: Vec<Cited> = Vec::new();
    let mut known: HashSet<&str> = HashSet::new();
    for (i, g) in gathered.iter().enumerate() {
        let kept = that_fit(&g.items, &costs[i], budgets[i]);
        let left_out = g.items.len() - kept.len() + g.unread;
        if speaks(g) {
            text.push_str(&heading(g.kind));
            if let Some(note) = g.note {
                text.push_str(&format!("({note})\n"));
            }
            for at in &kept {
                text.push_str(&written(&g.items[*at], &lines[i][*at]));
                let about = g.items[*at].about.as_ref();
                if let Some(a) = about.filter(|a| !a.id.is_empty() && known.insert(&a.id)) {
                    refs.push(Cited {
                        id: a.id.clone(),
                        target: a.target.clone(),
                        label: a.label.clone(),
                    });
                }
            }
            if left_out > 0 {
                text.push_str(&left_out_line(left_out));
            }
        }
        sections.push(Section {
            kind: g.kind,
            title: g.kind.title(),
            tokens: kept.iter().map(|at| costs[i][*at]).sum(),
            lines: kept.iter().map(|at| lines[i][*at].clone()).collect(),
            budget: budgets[i],
            left_out,
            note: g.note,
        });
    }
    text.push_str(&nothing);
    text.push_str(&end);
    Part {
        project: project.map(str::to_owned),
        sections,
        tokens: est_tokens_upper(&text),
        room: room.0,
        text,
        refs,
    }
}

/// The standing picture with what is new since the last look, as one text.
pub fn what_changed(opening: &str, gathered: &[Gathered], room: Room) -> Part {
    fit(opening, None, &gathered.iter().collect::<Vec<_>>(), room)
}

/// Everything, for a first look: a text for what belongs to no project, then one for each of `projects`,
/// each with the whole room. What belongs to a project that isn't among them stays in the first.
pub fn everything(
    opening: &str,
    projects: &[String],
    gathered: Vec<Gathered>,
    room: Room,
) -> Vec<Part> {
    let mut general: Vec<Gathered> = Vec::new();
    let mut theirs: HashMap<&str, Vec<Gathered>> =
        projects.iter().map(|p| (p.as_str(), Vec::new())).collect();
    for g in gathered {
        let mut rest = Gathered {
            items: Vec::new(),
            ..g
        };
        for item in g.items {
            let home = item.project.as_deref().and_then(|p| theirs.get_mut(p));
            let Some(sections) = home else {
                rest.items.push(item);
                continue;
            };
            match sections.last_mut().filter(|last| last.kind == rest.kind) {
                Some(last) => last.items.push(item),
                None => sections.push(Gathered::new(rest.kind, vec![item])),
            }
        }
        general.push(rest);
    }
    let mut parts = vec![what_changed(opening, &general, room)];
    for name in projects {
        let sections = theirs.get(name.as_str()).filter(|of| !of.is_empty());
        if let Some(sections) = sections {
            let sections: Vec<&Gathered> = sections.iter().collect();
            parts.push(fit(opening, Some(name), &sections, room));
        }
    }
    parts
}

#[cfg(test)]
#[path = "bundle_tests.rs"]
mod tests;
