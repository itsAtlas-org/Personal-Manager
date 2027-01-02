// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the assistant wants changed, what it changed, and taking that back (#1445). The one owner of
//! `assistant_batches` and `assistant_changes` (v76), and the only way from the assistant to a write
//! (INVARIANTS.md I-46).
//!
//! **One row lives through all of it.** [`propose`] writes it, [`decide`] makes the change or keeps the no,
//! and [`undo`] takes it back however much later. So the log is the table itself: nothing in it goes away
//! by age, and undoing marks a row and never deletes it.
//!
//! **Nothing is written a second way.** A change is made by the functions the person's own edit calls
//! (`tasks`, `milestones::ops`, `flags`), in one transaction with its row. What it would do is found the same
//! way: made in a transaction that is thrown away ([`preview`]), so what the person is shown can't differ from
//! what happens.
//!
//! **Things move on.** A row keeps how its thing was `before` and `after`. If the thing isn't as it was,
//! [`decide`] and [`undo`] say what is different and do nothing, until the person says to go ahead.
//!
//! **Another app's suggestion** comes in by [`left_by_app`] and always waits.
//!
//! **An event of the calendar is only written down here** (#1447). The Calendar tab changes it (INVARIANTS.md
//! I-22) and then says so ([`note_event`]); an undo answers which event goes back where
//! ([`Outcome::InCalendar`]), the Calendar tab does that too, and then says so ([`event_undone`]).
//!
//! **A thing of a mod is changed by the mod** (`mods::things`): PM keeps what the person said yes to, and the mod
//! makes it when it next runs. Until then the row says that it waits (`carried`), never that it is done, and an
//! undo just takes the wish back ([`settle_carried`]).
//!
//! **Who may skip the question.** A lone small change ([`Change::is_small`]) from a line typed in the Focus
//! box, whose texts are the person's own words, once they said so ([`super::Small`]). The caller says where a
//! batch comes from, never the model, and whether the words are theirs is worked out here from the line
//! ([`Change::in_the_words_of`]): "add that as a task" takes them from an answer, a document or a mail
//! somebody else wrote, so it asks. Reasons and sources can come from such text too, so they are cut to one
//! plain line and are only ever shown.

use super::Small;
use chrono_tz::Tz;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::calendar::{self, CalendarEvent};
use crate::error::{Error, Result};
use crate::milestones::ops::{self, Aftermath};
use crate::mods::package::tidy_user_line;
use crate::mods::things::{self, How, Part, Settled};
use crate::tasks::{self, TaskFields};
use crate::{entities, flags, milestones, preferences, projects};

/// The most changes one batch may hold, and that wait from a chat or an import; what comes after is dropped.
pub(super) const MOST: usize = 50;
/// The longest reason, source and quoted request, in characters.
const REASON_MAX: usize = 300;
const SOURCE_MAX: usize = 160;
const SOURCES_MAX: usize = 6;
/// The most suggestions of other apps that wait at once.
const FROM_APPS_MOST: usize = 20;

/// Where a batch comes from: `assistant_batches.came_from`. No CHECK holds these, so another kind needs no
/// migration; a word this build doesn't know reads as [`From::Elsewhere`], which always asks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum From {
    /// A line the person typed in the Focus box.
    Focus,
    /// The daily report.
    Report,
    /// Something PM noticed during the day.
    Notice,
    /// Taken from an answer in a chat.
    Chat,
    /// Another app on this computer, through PM's own server for them (`mods::mcp`). `said` is its name. What it
    /// suggests waits ([`left_by_app`]); what it was allowed to change is made at once ([`record`]).
    App,
    /// "Make it a task" on the line of the day.
    Pick,
    /// What another AI kept about the person, which they pasted into PM.
    Import,
    /// What PM had learned before it kept single preferences.
    Profile,
    /// What the Archivist noticed in what the person typed, in a chat or the Focus box (#1715): a sentence of theirs.
    Noticed,
    Elsewhere,
}

impl From {
    const KNOWN: [From; 9] = [
        From::Focus,
        From::Report,
        From::Notice,
        From::Chat,
        From::App,
        From::Pick,
        From::Import,
        From::Profile,
        From::Noticed,
    ];

    fn word(self) -> &'static str {
        match self {
            From::Focus => "focus",
            From::Report => "report",
            From::Notice => "notice",
            From::Chat => "chat",
            From::App => "app",
            From::Pick => "pick",
            From::Import => "import",
            From::Profile => "profile",
            From::Noticed => "noticed",
            From::Elsewhere => "elsewhere",
        }
    }

    fn from_word(word: &str) -> Self {
        let known = Self::KNOWN.into_iter().find(|from| from.word() == word);
        known.unwrap_or(From::Elsewhere)
    }

    /// Nobody asked for it: the assistant thought of it by itself, or another app did.
    fn unasked(self) -> bool {
        matches!(self, From::Report | From::Notice | From::App)
    }

    /// What a memory the person said yes to says of where it came from.
    fn source(self) -> &'static str {
        match self {
            From::Chat => preferences::SOURCE_CHAT,
            From::Import => preferences::SOURCE_IMPORTED,
            From::Focus | From::Noticed => preferences::SOURCE_USER,
            _ => preferences::SOURCE_INFERRED,
        }
    }
}

/// [`From`], with the chat and the message where there is one. Plain ids and no link: the log outlives the
/// chat.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Origin {
    pub from: From,
    pub conversation: Option<i64>,
    pub message: Option<i64>,
}

impl Origin {
    pub fn of(from: From) -> Self {
        Self {
            from,
            conversation: None,
            message: None,
        }
    }
}

/// `assistant_changes.state`: the whole set, held to the table's CHECK by a test.
#[cfg(test)]
const STATES: [&str; 4] = [PROPOSED, APPLIED, UNDONE, REJECTED];
pub(super) const PROPOSED: &str = "proposed";
const APPLIED: &str = "applied";
const UNDONE: &str = "undone";
const REJECTED: &str = "rejected";

/// What can be emptied on a task.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Clearable {
    Why,
    Project,
    DoDate,
    Deadline,
}

/// One change, by the ids of PM's own rows. What is left out stays as it is.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Change {
    AddTask {
        title: String,
        #[serde(default)]
        why: Option<String>,
        #[serde(default)]
        project: Option<String>,
        #[serde(default)]
        milestone_id: Option<i64>,
        #[serde(default)]
        do_start: Option<String>,
        #[serde(default)]
        do_end: Option<String>,
        #[serde(default)]
        deadline: Option<String>,
    },
    /// Edit or move a task.
    EditTask {
        id: i64,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        why: Option<String>,
        #[serde(default)]
        project: Option<String>,
        #[serde(default)]
        do_start: Option<String>,
        #[serde(default)]
        do_end: Option<String>,
        #[serde(default)]
        deadline: Option<String>,
        #[serde(default)]
        clear: Vec<Clearable>,
    },
    /// Tick a task off, start it, or open it again.
    TaskStatus {
        id: i64,
        status: String,
    },
    DeleteTask {
        id: i64,
    },
    /// Only in a project that is there: PM makes none from a name somebody else wrote.
    AddMilestone {
        label: String,
        project: String,
        #[serde(default)]
        date: Option<String>,
    },
    MilestoneLabel {
        id: i64,
        label: String,
    },
    MilestoneStatus {
        id: i64,
        status: String,
    },
    MilestoneDate {
        id: i64,
        date: String,
    },
    /// "Not now" on a milestone that has been in progress for long.
    QuietMilestone {
        id: i64,
    },
    /// Mark a flag done. One about a milestone becomes [`Change::MilestoneStatus`]: they are one fact.
    ResolveFlag {
        id: i64,
    },
    /// Snooze a flag. PM can do that for a milestone long in progress only, so it becomes
    /// [`Change::QuietMilestone`], and for any other flag there is nothing to propose.
    QuietFlag {
        id: i64,
    },
    /// Something PM is to remember about the person: kept in `preferences`.
    AddMemory(Memory),
    /// It takes the place of what PM remembers as `id`, which stays with the days it held (#1714).
    ReplaceMemory {
        id: i64,
        #[serde(flatten)]
        by: Memory,
    },
    /// What PM remembers reads differently now, or holds until another day.
    EditMemory {
        id: i64,
        #[serde(default)]
        value: Option<String>,
        #[serde(default)]
        ends_on: Option<String>,
    },
    /// The Calendar tab moved an event a line in the Focus box asked it to. Never suggested or made here.
    MoveEvent {
        /// PM's row of it.
        event: String,
        from: When,
        to: When,
        /// Which of a repeating event, where that isn't only this one.
        #[serde(default)]
        scope: Option<Scope>,
    },
    /// The Calendar tab saved a new event that began with a line in the Focus box. Never suggested or made here.
    AddEvent {
        /// Its iCal UID, where the service told one: its row in PM comes with the next sync.
        uid: Option<String>,
        /// PM's id of the calendar it is on: a guest of the user's own may have a copy on another.
        calendar: String,
        at: When,
    },
    /// Ask a mod for another day for one of its things: a day of its own, or when it comes up next.
    MoveThing {
        id: i64,
        day: String,
    },
    /// Ask a mod to leave a thing be for now, or to go on with it.
    PauseThing {
        id: i64,
        paused: bool,
    },
}

/// What became of a change that a mod has to make: `assistant_changes.carried`.
mod carried {
    /// The mod is asked and hasn't yet, or, on an undone row, hasn't taken it back yet.
    pub const WAITS: &str = "waits";
    pub const MADE: &str = "made";
    /// The thing was changed in the mod meanwhile, so nothing was done.
    pub const MOVED: &str = "moved";
    /// The mod had it no more.
    pub const GONE: &str = "gone";
    /// It waits and the mod is switched off. Worked out when a row is read, never stored.
    pub const OFF: &str = "off";
}

/// The mod that makes a change, and how far that is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Carrier {
    pub r#mod: String,
    pub name: String,
    /// One of [`carried`]'s; `None` while the person hasn't said yes.
    pub how: Option<String>,
}

/// What a new memory says.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Memory {
    pub value: String,
    /// By its name, and only one that is there.
    #[serde(default)]
    pub project: Option<String>,
    /// When it applies, in words.
    #[serde(default)]
    pub condition: Option<String>,
    /// One of [`preferences::KINDS`]; none is a preference.
    #[serde(default)]
    pub what: Option<String>,
    /// Whom of the contacts it is about.
    #[serde(default)]
    pub person: Option<i64>,
    /// Those the name in it fits, where that is more than one: the person says which before their yes.
    #[serde(default)]
    pub which: Vec<i64>,
    /// The first and the last day it holds.
    #[serde(default)]
    pub starts_on: Option<String>,
    #[serde(default)]
    pub ends_on: Option<String>,
    /// The chat it was said in, and the message.
    #[serde(default)]
    pub chat: Option<i64>,
    #[serde(default)]
    pub message: Option<i64>,
}

/// When an event is, as PM's copy of the calendar writes it: UTC instants, or days with the end not in it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct When {
    pub start: String,
    pub end: Option<String>,
    pub all_day: bool,
}

impl When {
    fn of(event: &CalendarEvent) -> Self {
        Self {
            start: event.start.clone(),
            end: event.end.clone(),
            all_day: event.all_day,
        }
    }

    /// The same time, however each is written.
    fn is(&self, other: &When) -> bool {
        let same = |a: &str, b: &str| {
            let at = |s: &str| chrono::DateTime::parse_from_rfc3339(s).ok();
            a == b || at(a).is_some_and(|a| at(b) == Some(a))
        };
        let ends = match (&self.end, &other.end) {
            (Some(a), Some(b)) => same(a, b),
            (a, b) => a == b,
        };
        self.all_day == other.all_day && same(&self.start, &other.start) && ends
    }

    /// Days or instants, and nothing else.
    fn is_real(&self) -> bool {
        let real = |s: &String| match self.all_day {
            true => chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok(),
            false => chrono::DateTime::parse_from_rfc3339(s).is_ok(),
        };
        real(&self.start) && self.end.iter().all(real)
    }
}

/// Which of a repeating event a move was for, beside "only this one".
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    Following,
    All,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Thing {
    Task,
    Milestone,
    Flag,
    Memory,
    Event,
    /// A thing of a mod's.
    Mods,
}

impl Change {
    /// Whether it may skip the question once the person said so: one task added, edited, moved or ticked
    /// (Atlas, 29-12-2026). Deleting, milestones and flags ask every time.
    pub fn is_small(&self) -> bool {
        matches!(
            self,
            Change::AddTask { .. } | Change::EditTask { .. } | Change::TaskStatus { .. }
        )
    }

    /// Whether every word it would write is in `said`, which the person typed. Strict on purpose: a word
    /// the model put in another form only means that PM asks.
    pub(super) fn in_the_words_of(&self, said: &str) -> bool {
        let said = said.to_lowercase();
        let theirs = |text: &Option<String>| {
            text.iter().all(|text| {
                text.to_lowercase()
                    .split(|c: char| !crate::lang::is_word_char(c))
                    .all(|word| said.contains(word))
            })
        };
        match self {
            Change::AddTask { title, why, .. } => theirs(&Some(title.clone())) && theirs(why),
            Change::EditTask { title, why, .. } => theirs(title) && theirs(why),
            Change::AddMemory(m) | Change::ReplaceMemory { by: m, .. } => {
                theirs(&Some(m.value.clone())) && theirs(&m.condition)
            }
            _ => true,
        }
    }

    fn target(&self) -> (Thing, Option<i64>) {
        match self {
            Change::AddTask { .. } => (Thing::Task, None),
            Change::EditTask { id, .. }
            | Change::TaskStatus { id, .. }
            | Change::DeleteTask { id } => (Thing::Task, Some(*id)),
            Change::AddMilestone { .. } => (Thing::Milestone, None),
            Change::MilestoneLabel { id, .. }
            | Change::MilestoneStatus { id, .. }
            | Change::MilestoneDate { id, .. }
            | Change::QuietMilestone { id } => (Thing::Milestone, Some(*id)),
            Change::ResolveFlag { id } | Change::QuietFlag { id } => (Thing::Flag, Some(*id)),
            Change::AddMemory(_) => (Thing::Memory, None),
            Change::EditMemory { id, .. } | Change::ReplaceMemory { id, .. } => {
                (Thing::Memory, Some(*id))
            }
            Change::MoveEvent { .. } | Change::AddEvent { .. } => (Thing::Event, None),
            Change::MoveThing { id, .. } | Change::PauseThing { id, .. } => {
                (Thing::Mods, Some(*id))
            }
        }
    }

    /// Which part of a mod's thing it asks for.
    fn part(&self) -> Option<Part> {
        match self {
            Change::MoveThing { .. } => Some(Part::Day),
            Change::PauseThing { .. } => Some(Part::Paused),
            _ => None,
        }
    }
}

/// A change as a caller hands it in, with why and what it is based on.
#[derive(Clone, Serialize, Deserialize)]
pub struct Draft {
    pub change: Change,
    #[serde(default)]
    pub reason: String,
    /// The names of what it is based on, as the person knows them.
    #[serde(default)]
    pub based_on: Vec<String>,
}

/// The day and the zone a change is made in.
pub struct Now {
    pub today: String,
    pub zone: Tz,
}

/// One thing that is or would be different.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Field {
    pub name: String,
    pub from: Option<String>,
    pub to: Option<String>,
}

/// One row, for the review and the log.
#[derive(Clone, Serialize)]
pub struct Entry {
    pub id: i64,
    pub batch: i64,
    pub origin: Origin,
    /// What the person typed, or what the run is called.
    pub said: String,
    /// It is one that "Don't ask again for small things" covers.
    pub small: bool,
    pub state: String,
    pub change: Change,
    /// The task, milestone or event it is about, and its project.
    pub about: String,
    pub project: Option<String>,
    pub fields: Vec<Field>,
    /// The whole of the thing as it would be, or became, for the page's own editor; `None` once deleted.
    pub becomes: Option<Value>,
    pub reason: String,
    /// `reason` is a model's words, and is shown as such.
    pub by_model: bool,
    pub based_on: Vec<String>,
    /// While it waits: what is different since it was suggested.
    pub since: Vec<Field>,
    /// When it was decided, or suggested while it waits; and when it was undone.
    pub at: String,
    pub undone_at: Option<String>,
    /// The contacts a memory may be about, where its name fits several, each with what tells them apart.
    pub which: Vec<crate::people::Named>,
    /// The mod that makes it, where one does.
    pub carrier: Option<Carrier>,
    /// The id of its task or milestone, once there is one.
    #[serde(skip)]
    target: Option<i64>,
}

impl Entry {
    /// It is about what PM remembers of the person.
    pub fn is_memory(&self) -> bool {
        self.change.target().0 == Thing::Memory
    }

    /// The task (`true`) or milestone it is about, once there is one.
    pub(crate) fn target(&self) -> Option<(bool, i64)> {
        match self.change.target().0 {
            Thing::Task => Some((true, self.target?)),
            Thing::Milestone => Some((false, self.target?)),
            Thing::Flag | Thing::Memory | Thing::Event | Thing::Mods => None,
        }
    }
}

/// How one row of a [`decide`] or an [`undo`] went.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum Outcome {
    Done {
        id: i64,
    },
    /// The thing isn't as it was, so nothing was done. `since` says what is different.
    Changed {
        id: i64,
        since: Vec<Field>,
    },
    /// It can't be done, in words for the person.
    Refused {
        id: i64,
        why: String,
    },
    /// Nothing was done here: the Calendar tab puts `event`, as it is now, `back` to that time, or asks whether
    /// to delete it where it was a new one.
    InCalendar {
        id: i64,
        event: Box<CalendarEvent>,
        back: Option<When>,
    },
}

/// What became of a [`propose`].
#[derive(Serialize)]
pub struct Proposed {
    /// The rows, waiting or, for one that skipped the question, applied.
    pub entries: Vec<Entry>,
    /// How many named something that isn't there, can't be done, or would change nothing.
    pub dropped: usize,
    /// It waits only because the person hasn't said yet what to do with small ones: with their yes comes
    /// the choice.
    pub offer: bool,
    #[serde(skip)]
    pub after: Aftermath,
}

/// A row's JSON is PM's own, so this is a fault of PM's or a damaged store. Never quotes it.
fn unreadable(_: serde_json::Error) -> Error {
    Error::Other("PM couldn't read its record of that change.".into())
}

// --- what a thing looks like ---------------------------------------------------------------------

/// How a thing is now, as a flat object, or `None` when it isn't there.
fn seen(conn: &Connection, thing: Thing, id: i64) -> Result<Option<Value>> {
    let value = match thing {
        Thing::Task => tasks::stored(conn, id)?.map(serde_json::to_value),
        Thing::Milestone => milestones::stored(conn, id)?.map(serde_json::to_value),
        Thing::Flag => {
            flags::get(conn, id)?.map(|f| Ok(serde_json::json!({ "reminder": f.state })))
        }
        Thing::Mods => things::stored(conn, id)?.map(serde_json::to_value),
        Thing::Memory => preferences::stored(conn, id)?.map(serde_json::to_value),
        // It has no number of PM's ([`Change::target`]).
        Thing::Event => None,
    };
    value.transpose().map_err(unreadable)
}

/// What the person is shown of a change, in this order, and what counts as the thing having moved on. The
/// rest of a row (its place in the list, when it was finished) follows from these.
const SHOWN: [&str; 24] = [
    "title",
    "label",
    "value",
    "status",
    "project",
    "milestone_id",
    "do_start",
    "do_end",
    "due_date",
    "day",
    "next",
    "deadline",
    "deadline_from",
    "deadline_kind",
    "parked",
    "paused",
    "quiet_until",
    "reminder",
    "why",
    "condition",
    "person_id",
    "kind",
    "starts_on",
    "ends_on",
];

/// What a new task has unless somebody chose otherwise, so not worth showing.
const PLAIN: [(&str, &str); 5] = [
    ("kind", preferences::KIND_PREFERENCE),
    ("status", "todo"),
    ("deadline_from", "date"),
    ("deadline_kind", "hard"),
    ("parked", "false"),
];

fn part<'a>(value: Option<&'a Value>, key: &str) -> &'a Value {
    value.and_then(|v| v.get(key)).unwrap_or(&Value::Null)
}

fn words(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

/// What is different between two looks at a thing, of what the person is shown.
fn difference(from: Option<&Value>, to: Option<&Value>) -> Vec<Field> {
    SHOWN
        .iter()
        .filter(|key| part(from, key) != part(to, key))
        .map(|key| Field {
            name: (*key).to_owned(),
            from: words(part(from, key)),
            to: words(part(to, key)),
        })
        .collect()
}

/// [`difference`] for the page: a milestone and a contact by their names, and nothing a new or deleted task has anyway.
fn shown(conn: &Connection, from: Option<&Value>, to: Option<&Value>) -> Result<Vec<Field>> {
    let whole = from.is_none() || to.is_none();
    let mut fields = difference(from, to);
    fields.retain(|f| {
        let value = f.from.as_deref().or(f.to.as_deref()).unwrap_or_default();
        !(whole
            && (matches!(&*f.name, "title" | "label" | "value")
                || PLAIN.contains(&(f.name.as_str(), value))))
    });
    for f in fields.iter_mut().filter(|f| f.name == "milestone_id") {
        for side in [&mut f.from, &mut f.to] {
            if let Some(id) = side.as_deref().and_then(|id| id.parse().ok()) {
                *side = Some(match milestones::stored(conn, id)? {
                    Some(m) => m.label,
                    None => "a milestone that is gone".into(),
                });
            }
        }
    }
    for f in fields.iter_mut().filter(|f| f.name == "person_id") {
        for side in [&mut f.from, &mut f.to] {
            if let Some(id) = side.as_deref().and_then(|id| id.parse().ok()) {
                *side = crate::people::named(conn, &[id])?.pop().map(|p| p.name);
            }
        }
    }
    // Somebody who has no name to show any more is no line either.
    fields.retain(|f| f.name != "person_id" || f.from.is_some() || f.to.is_some());
    Ok(fields)
}

// --- making a change -----------------------------------------------------------------------------

/// A line of the model's as PM keeps it: plain, on one line, no hidden characters.
fn line(text: &str, max: usize) -> String {
    let folded = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = tidy_user_line(&folded).chars().take(max).collect();
    cut.trim_end().to_owned()
}

/// A milestone's name as PM keeps it. Without one PM would call it "deadline", which nobody asked for.
fn milestone_name(label: &str) -> Result<String> {
    let label = line(label, milestones::MOD_LABEL_MAX);
    if label.is_empty() {
        return Err(Error::Other("A milestone needs a name.".into()));
    }
    Ok(label)
}

fn memory_line(value: &str) -> Result<String> {
    let value = line(value, preferences::MAX_VALUE_CHARS);
    if value.is_empty() {
        return Err(Error::Other("There is nothing to remember.".into()));
    }
    Ok(value)
}

fn settled(m: Memory) -> Result<Memory> {
    let condition = m
        .condition
        .map(|c| line(&c, preferences::MAX_CONDITION_CHARS));
    Ok(Memory {
        value: memory_line(&m.value)?,
        condition: condition.filter(|c| !c.is_empty()),
        // Once one is chosen there is nothing left to ask.
        which: match m.person {
            Some(_) => Vec::new(),
            None => m.which,
        },
        ..m
    })
}

/// A milestone's date, a real day within the years the Calendar takes one in.
fn milestone_date(date: &str) -> Result<String> {
    tasks::validate_date("milestone date", Some(date.to_owned()))?
        .filter(|d| crate::mods::api::real_overlay_date(d))
        .ok_or_else(|| Error::Other("That isn't a date PM can use.".into()))
}

/// The change in the terms PM works in, its texts cleaned, or why there is none.
fn settle(conn: &Connection, change: Change) -> Result<Change> {
    let title = |t: String| line(&t, tasks::TITLE_MAX);
    Ok(match change {
        Change::AddTask {
            title: t,
            why,
            project,
            milestone_id,
            do_start,
            do_end,
            deadline,
        } => Change::AddTask {
            title: title(t),
            why: why.map(|w| line(&w, tasks::NOTE_MAX)),
            project,
            milestone_id,
            do_start,
            do_end,
            deadline,
        },
        Change::EditTask {
            id,
            title: t,
            why,
            project,
            do_start,
            do_end,
            deadline,
            clear,
        } => Change::EditTask {
            id,
            title: t.map(title),
            why: why.map(|w| line(&w, tasks::NOTE_MAX)),
            project,
            do_start,
            do_end,
            deadline,
            clear,
        },
        Change::AddMilestone {
            label,
            project,
            date,
        } => Change::AddMilestone {
            label: milestone_name(&label)?,
            project,
            date,
        },
        Change::MilestoneLabel { id, label } => Change::MilestoneLabel {
            id,
            label: milestone_name(&label)?,
        },
        Change::ResolveFlag { id } | Change::QuietFlag { id } => {
            let flag = flags::get(conn, id)?
                .filter(|f| f.state == flags::STATE_ACTIVE)
                .ok_or_else(|| Error::Other("That reminder is gone.".into()))?;
            let milestone = (flag.anchor_kind == flags::ANCHOR_MILESTONE)
                .then(|| flag.anchor.parse::<i64>().ok())
                .flatten();
            let resolve = matches!(change, Change::ResolveFlag { .. });
            match milestone {
                Some(id) if resolve => Change::MilestoneStatus {
                    id,
                    status: milestones::STATUS_DONE.into(),
                },
                Some(id) if flag.r#type == flags::TYPE_LONG_IN_PROGRESS => {
                    Change::QuietMilestone { id }
                }
                None if resolve => Change::ResolveFlag { id },
                _ => return Err(Error::Other("PM can't put that reminder off.".into())),
            }
        }
        Change::AddMemory(m) => Change::AddMemory(settled(m)?),
        Change::ReplaceMemory { id, by } => Change::ReplaceMemory {
            id,
            by: settled(by)?,
        },
        Change::EditMemory { id, value, ends_on } => Change::EditMemory {
            id,
            value: value.map(|v| memory_line(&v)).transpose()?,
            ends_on,
        },
        Change::MoveEvent { .. } | Change::AddEvent { .. } => return Err(only_the_calendar()),
        same => same,
    })
}

/// A date as many days after `date` as `to` is after `from`.
fn moved_along(date: &str, from: &str, to: &str) -> Option<String> {
    let day = |s: &str| chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok();
    let moved = day(date)?.checked_add_signed(day(to)? - day(from)?)?;
    Some(moved.format("%Y-%m-%d").to_string())
}

/// The edit's fields, over the task as it is now.
#[allow(clippy::too_many_arguments)]
fn edited(
    conn: &Connection,
    mut f: TaskFields,
    title: &Option<String>,
    why: &Option<String>,
    project: &Option<String>,
    do_start: &Option<String>,
    do_end: &Option<String>,
    deadline: &Option<String>,
    clear: &[Clearable],
) -> Result<TaskFields> {
    if let Some(title) = title {
        f.title.clone_from(title);
    }
    if why.is_some() || clear.contains(&Clearable::Why) {
        f.why.clone_from(why);
    }
    if project.is_some() || clear.contains(&Clearable::Project) {
        let to = match project {
            Some(name) => Some(tasks::resolve_existing_project(conn, name)?),
            None => None,
        };
        // A milestone is its own project's, so it doesn't come along, as in the task editor.
        if f.project != to
            && f.milestone_id.take().is_some()
            && f.deadline_from == tasks::FROM_MILESTONE
        {
            f.deadline_from = tasks::FROM_DATE.into();
        }
        f.project = to;
    }
    if clear.contains(&Clearable::DoDate) {
        (f.do_start, f.do_end) = (None, None);
    }
    if let Some(start) = do_start {
        // A plan of several days that is given a new start keeps its length.
        f.do_end = match (&f.do_start, &f.do_end) {
            (Some(from), Some(end)) => moved_along(end, from, start),
            _ => None,
        };
        f.do_start = Some(start.clone());
        f.parked = false;
    }
    if do_end.is_some() {
        f.do_end.clone_from(do_end);
    }
    if deadline.is_some() || clear.contains(&Clearable::Deadline) {
        f.deadline.clone_from(deadline);
        f.deadline_from = tasks::FROM_DATE.into();
    }
    Ok(f)
}

/// No model, app or page gets an event changed by way of a suggestion (I-22).
fn only_the_calendar() -> Error {
    Error::Other("Only the Calendar can change an event.".into())
}

/// What PM remembers of the person comes from them, never from another program.
fn only_the_person() -> Error {
    Error::Other("An app can't say what PM remembers.".into())
}

fn gone(thing: Thing) -> Error {
    Error::Other(
        match thing {
            Thing::Task => "That task no longer exists.",
            Thing::Milestone => "That milestone no longer exists.",
            Thing::Flag => "That reminder is gone.",
            Thing::Memory => "PM doesn't keep that any more.",
            Thing::Event => "PM doesn't find that event in your calendar.",
            Thing::Mods => "That mod doesn't have it any more.",
        }
        .into(),
    )
}

/// A mod is asked for something, which its open page hears of at once.
const ASKS: Aftermath = Aftermath {
    briefing: false,
    tasks: false,
    overlays: false,
    calendar_sync: false,
    focus: false,
    log: false,
    asks: true,
};

/// Whether `thing` may be given another day now, and is in a mod that can do it.
fn may_move(conn: &Connection, thing: &things::Stored, day: &str, now: &Now) -> Result<()> {
    let why = if !things::takes(conn, &thing.r#mod)? {
        MOD_IS_OFF
    } else if thing.fixed {
        "Its day can only be changed in the mod itself."
    } else if thing.day.is_none() && thing.next.is_none() {
        "It has no day to move."
    } else if !crate::mods::api::real_overlay_date(day) {
        "That isn't a date PM can use."
    } else if thing.next.is_some() && day < now.today.as_str() {
        "That day has passed."
    } else {
        return Ok(());
    };
    Err(Error::Other(why.into()))
}

const MOD_IS_OFF: &str = "That mod is switched off, so nothing in it can be changed.";

const TASKS: Aftermath = Aftermath {
    briefing: false, // `tasks::announce_changed` nudges it
    tasks: true,
    overlays: false,
    calendar_sync: false,
    focus: false,
    log: false,
    asks: false,
};

/// Make `change` in the caller's transaction, with everything the person's own edit does. Answers the id of
/// what it changed. `from` is where it was thought of.
fn make(tx: &Connection, change: &Change, from: From, now: &Now) -> Result<(i64, Aftermath)> {
    let touch = |project: Option<&str>| match project {
        Some(p) => projects::touch(tx, p),
        None => Ok(()),
    };
    let (thing, target) = change.target();
    let id = target.unwrap_or_default();
    if target.is_some() && seen(tx, thing, id)?.is_none() {
        return Err(gone(thing));
    }
    let project = match thing {
        Thing::Task => tasks::project_of(tx, id)?,
        _ => None,
    };
    let after = match change {
        Change::AddTask {
            title,
            why,
            project,
            milestone_id,
            do_start,
            do_end,
            deadline,
        } => {
            // PM never makes up a project from a name the assistant wrote.
            let project = match project {
                Some(name) => Some(tasks::resolve_existing_project(tx, name)?),
                None => None,
            };
            let fields = TaskFields {
                title: title.clone(),
                why: why.clone(),
                project,
                milestone_id: *milestone_id,
                event_uid: None,
                do_start: do_start.clone(),
                do_end: do_end.clone(),
                deadline: deadline.clone(),
                deadline_kind: tasks::DEADLINE_KINDS[0].into(),
                deadline_from: tasks::FROM_DATE.into(),
                lane: tasks::LANES[0].into(),
                stack_id: None,
                parked: false,
            };
            let id = tasks::add_in(tx, &fields, tasks::SOURCE_ASSISTANT)?;
            touch(tasks::project_of(tx, id)?.as_deref())?;
            return Ok((id, TASKS));
        }
        Change::EditTask {
            title,
            why,
            project: to,
            do_start,
            do_end,
            deadline,
            clear,
            ..
        } => {
            let was = tasks::stored(tx, id)?.ok_or_else(|| gone(thing))?;
            let fields = edited(
                tx,
                was.fields(),
                title,
                why,
                to,
                do_start,
                do_end,
                deadline,
                clear,
            )?;
            tasks::update_in(tx, id, &fields)?;
            touch(project.as_deref())?;
            touch(tasks::project_of(tx, id)?.as_deref())?;
            TASKS
        }
        Change::TaskStatus { status, .. } => {
            tasks::change_status(tx, id, status)?;
            touch(project.as_deref())?;
            TASKS
        }
        Change::DeleteTask { .. } => {
            tasks::remove(tx, id)?;
            touch(project.as_deref())?;
            TASKS
        }
        Change::AddMilestone {
            label,
            project,
            date,
        } => {
            let project = tasks::resolve_existing_project(tx, project)?;
            let date = date.as_deref().map(milestone_date).transpose()?;
            return ops::add_in(tx, &project, label, date, None);
        }
        Change::MilestoneLabel { label, .. } => ops::update(tx, id, label, None)?,
        Change::MilestoneStatus { status, .. } => ops::set_status(tx, id, status)?,
        Change::MilestoneDate { date, .. } => {
            let was = milestones::stored(tx, id)?.ok_or_else(|| gone(thing))?;
            if was.event_uid.is_some() {
                return Err(Error::Other("Its date comes from a calendar event.".into()));
            }
            ops::update(tx, id, &was.label, Some(Some(milestone_date(date)?)))?
        }
        Change::QuietMilestone { .. } => ops::quiet_in_progress(tx, id, &now.today)?,
        Change::ResolveFlag { .. } => {
            flags::assert_done_in(tx, id, None, None)?;
            Aftermath {
                briefing: true,
                ..Aftermath::default()
            }
        }
        Change::AddMemory(m) => return Ok((remember(tx, m, None, from)?, NOTHING)),
        Change::ReplaceMemory { by, .. } => {
            let by = Memory {
                starts_on: by.starts_on.clone().or_else(|| Some(now.today.clone())),
                ..by.clone()
            };
            let day = by.starts_on.as_deref().unwrap_or_default();
            preferences::end_before(tx, id, day)?;
            return Ok((remember(tx, &by, Some(id), from)?, NOTHING));
        }
        Change::EditMemory { value, ends_on, .. } => {
            let mut is = preferences::stored(tx, id)?.ok_or_else(|| gone(thing))?;
            if let Some(value) = value {
                is.value.clone_from(value);
            }
            if ends_on.is_some() {
                is.ends_on = preferences::clean_ends_on(ends_on.as_deref())?;
            }
            preferences::put_back_in(tx, id, &is)?;
            NOTHING
        }
        // `settle` turned it into what it means.
        Change::QuietFlag { .. } => {
            return Err(Error::Other("PM can't put that reminder off.".into()))
        }
        Change::MoveEvent { .. } | Change::AddEvent { .. } => return Err(only_the_calendar()),
        Change::MoveThing { day, .. } => {
            let was = things::stored(tx, id)?.ok_or_else(|| gone(thing))?;
            may_move(tx, &was, day, now)?;
            things::want_day(tx, id, day)?;
            ASKS
        }
        Change::PauseThing { paused, .. } => {
            let was = things::stored(tx, id)?.ok_or_else(|| gone(thing))?;
            if !things::takes(tx, &was.r#mod)? {
                return Err(Error::Other(MOD_IS_OFF.into()));
            }
            if was.paused.is_none() {
                return Err(Error::Other("It can't be paused.".into()));
            }
            things::want_paused(tx, id, *paused)?;
            ASKS
        }
    };
    Ok((id, after))
}

/// Keep something about the person, with their yes.
fn remember(tx: &Connection, m: &Memory, replaces: Option<i64>, from: From) -> Result<i64> {
    let no_project = || Error::Other(tasks::NO_SUCH_PROJECT.into());
    let (scope, entity) = match &m.project {
        Some(name) => {
            let id = entities::resolve_project(tx, name, false)?.ok_or_else(no_project)?;
            (preferences::SCOPE_PROJECT, Some(id))
        }
        None if m.condition.is_some() => (preferences::SCOPE_CONTEXT, None),
        None => (preferences::SCOPE_GLOBAL, None),
    };
    let condition = m.condition.as_deref();
    if !preferences::live_twins(tx, scope, entity, condition, &m.value)?.is_empty() {
        return Err(Error::Other("PM keeps that already.".into()));
    }
    let id = preferences::add_preference(
        tx,
        scope,
        entity,
        condition,
        &m.value,
        from.source(),
        1.0,
        true,
    )?;
    preferences::set_details(
        tx,
        id,
        &preferences::Details {
            kind: m.what.clone().unwrap_or_default(),
            person_id: m.person,
            starts_on: m.starts_on.clone(),
            ends_on: m.ends_on.clone(),
            replaces,
            conversation_id: m.chat,
            message_id: m.message,
        },
    )?;
    Ok(id)
}

/// A memory was deleted for good: what the log and what waits still say of it goes too. What the person said no to
/// stays, as that is what keeps it away.
pub fn forget_memory(conn: &Connection, id: i64) -> Result<()> {
    conn.execute(
        "DELETE FROM assistant_changes \
          WHERE json_extract(change, '$.kind') IN ('add_memory', 'edit_memory', 'replace_memory') \
            AND (target_id = ?1 OR json_extract(change, '$.id') = ?1)",
        [id],
    )?;
    tidy(conn)
}

/// What a change would do, found by making it and throwing that away.
struct Planned {
    before: Option<Value>,
    after: Option<Value>,
    about: String,
}

/// [`Planned`], or `None` where it would change nothing the person can see. Never leaves anything behind.
fn preview(conn: &Connection, change: &Change, from: From, now: &Now) -> Result<Option<Planned>> {
    let (thing, target) = change.target();
    let before = match target {
        Some(id) => Some(seen(conn, thing, id)?.ok_or_else(|| gone(thing))?),
        None => None,
    };
    let about = match (thing, target) {
        (Thing::Flag, Some(id)) => flags::describe_active(conn, &now.today, now.zone)?
            .into_iter()
            .find(|f| f.id == id)
            .map(|f| line(&f.label, SOURCE_MAX)),
        _ => None,
    };
    let after = {
        // Dropped without a commit, which rolls it back.
        let tx = conn.unchecked_transaction()?;
        let (id, _) = make(&tx, change, from, now)?;
        seen(&tx, thing, id)?
    };
    if difference(before.as_ref(), after.as_ref()).is_empty() {
        return Ok(None);
    }
    let named = before.as_ref().or(after.as_ref());
    let about = about
        .or_else(|| words(part(named, "title")))
        .or_else(|| words(part(named, "label")))
        .or_else(|| words(part(named, "value")))
        .unwrap_or_default();
    Ok(Some(Planned {
        before,
        after,
        about,
    }))
}

// --- the rows --------------------------------------------------------------------------------------

struct Row {
    id: i64,
    batch: i64,
    origin: Origin,
    said: String,
    state: String,
    change: Change,
    target: Option<i64>,
    about: String,
    before: Option<Value>,
    after: Option<Value>,
    reason: String,
    by_model: bool,
    based_on: Vec<String>,
    /// How many its batch has.
    of: i64,
    at: String,
    undone_at: Option<String>,
    carried: Option<String>,
}

const ROW_SQL: &str =
    "SELECT c.id, c.batch_id, b.came_from, b.said, c.state, c.change, c.target_id, \
        c.about, c.before, c.after, c.reason, c.based_on, COALESCE(c.decided_at, b.created_at), \
        c.undone_at, b.conversation_id, b.message_id, \
        (SELECT COUNT(*) FROM assistant_changes o WHERE o.batch_id = c.batch_id), c.carried, \
        b.model IS NOT NULL OR b.came_from = 'report' \
   FROM assistant_changes c JOIN assistant_batches b ON b.id = c.batch_id";

fn rows(conn: &Connection, tail: &str, args: impl rusqlite::Params) -> Result<Vec<Row>> {
    let mut stmt = conn.prepare(&format!("{ROW_SQL} {tail}"))?;
    let read = stmt
        .query_map(args, |r| {
            Ok((
                Row {
                    id: r.get(0)?,
                    batch: r.get(1)?,
                    origin: Origin {
                        from: From::from_word(&r.get::<_, String>(2)?),
                        conversation: r.get(14)?,
                        message: r.get(15)?,
                    },
                    said: r.get(3)?,
                    state: r.get(4)?,
                    // Filled in below, where a text that can't be read is an error of ours.
                    change: Change::QuietFlag { id: 0 },
                    target: r.get(6)?,
                    about: r.get(7)?,
                    before: None,
                    after: None,
                    reason: r.get(10)?,
                    by_model: r.get(18)?,
                    based_on: Vec::new(),
                    of: r.get(16)?,
                    at: r.get(12)?,
                    undone_at: r.get(13)?,
                    carried: r.get(17)?,
                },
                r.get::<_, String>(5)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, Option<String>>(9)?,
                r.get::<_, String>(11)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let value = |v: Option<String>| -> Result<Option<Value>> {
        v.map(|v| serde_json::from_str(&v))
            .transpose()
            .map_err(unreadable)
    };
    read.into_iter()
        .map(|(row, change, before, after, based_on)| {
            Ok(Row {
                change: serde_json::from_str(&change).map_err(unreadable)?,
                before: value(before)?,
                after: value(after)?,
                based_on: serde_json::from_str(&based_on).map_err(unreadable)?,
                ..row
            })
        })
        .collect()
}

fn row(conn: &Connection, id: i64, state: &str) -> Result<Option<Row>> {
    Ok(rows(conn, "WHERE c.id = ?1 AND c.state = ?2", params![id, state])?.pop())
}

fn text(value: &Option<Value>) -> Option<String> {
    value.as_ref().map(Value::to_string)
}

impl Row {
    fn thing(&self) -> Thing {
        self.change.target().0
    }

    /// The thing as it is now; `None` for one that isn't there, or isn't made yet.
    fn now(&self, conn: &Connection) -> Result<Option<Value>> {
        match self.target {
            Some(id) => seen(conn, self.thing(), id),
            None => Ok(None),
        }
    }

    /// The mod that makes it. One that is asked and can't be reached is said to be, so that a row that waits
    /// for good doesn't read as one that will soon be done.
    fn carrier(&self, conn: &Connection) -> Result<Option<Carrier>> {
        if self.thing() != Thing::Mods {
            return Ok(None);
        }
        let known = self.after.as_ref().or(self.before.as_ref());
        let of = |key| words(part(known, key)).unwrap_or_default();
        let id = of("mod");
        let how = match (self.state.as_str(), self.carried.as_deref()) {
            (PROPOSED, _) => None,
            (_, Some(carried::WAITS)) if self.now(conn)?.is_none() => Some(carried::GONE),
            (_, Some(carried::WAITS)) if !things::takes(conn, &id)? => Some(carried::OFF),
            (_, how) => how,
        };
        Ok(Some(Carrier {
            name: of("mod_name"),
            how: how.map(str::to_owned),
            r#mod: id,
        }))
    }

    fn entry(self, conn: &Connection) -> Result<Entry> {
        let since = if self.state == PROPOSED && self.target.is_some() {
            let now = self.now(conn)?;
            shown(conn, self.before.as_ref(), now.as_ref())?
        } else {
            Vec::new()
        };
        let carrier = self.carrier(conn)?;
        let known = self.after.as_ref().or(self.before.as_ref());
        let which = match &self.change {
            Change::AddMemory(m) | Change::ReplaceMemory { by: m, .. }
                if self.state == PROPOSED =>
            {
                crate::people::named(conn, &m.which)?
            }
            _ => Vec::new(),
        };
        Ok(Entry {
            carrier,
            id: self.id,
            batch: self.batch,
            origin: self.origin,
            state: self.state,
            project: words(part(known, "project")),
            small: self.of == 1 && skips(&self.change, self.origin, &self.said),
            fields: shown(conn, self.before.as_ref(), self.after.as_ref())?,
            becomes: self.after,
            about: self.about,
            said: self.said,
            change: self.change,
            reason: self.reason,
            by_model: self.by_model,
            based_on: self.based_on,
            since,
            at: self.at,
            undone_at: self.undone_at,
            which,
            target: self.target,
        })
    }
}

/// Whether a lone `change` may be made with no question, if the person said so.
fn skips(change: &Change, origin: Origin, said: &str) -> bool {
    origin.from == From::Focus && change.is_small() && change.in_the_words_of(said)
}

/// Batches with nothing left in them.
fn tidy(conn: &Connection) -> Result<()> {
    conn.execute(
        "DELETE FROM assistant_batches \
         WHERE NOT EXISTS (SELECT 1 FROM assistant_changes c WHERE c.batch_id = assistant_batches.id)",
        [],
    )?;
    Ok(())
}

/// Whether the person already said no to this point, with the thing as it is now. Another day for the same
/// thing is the same point: a plan made every day would ask it again with every day's date.
fn said_no(conn: &Connection, change: &Change, before: Option<&Value>) -> Result<bool> {
    let noes = rows(
        conn,
        "WHERE c.state = ?1 AND c.target_id IS ?2",
        params![REJECTED, change.target().1],
    )?;
    Ok(noes.iter().any(|no| {
        same_point(&no.change, change) && difference(no.before.as_ref(), before).is_empty()
    }))
}

/// Whether two changes of one thing would change the same of it. A new task is known by its title, and
/// something new to remember by what it says and when that applies.
fn same_point(a: &Change, b: &Change) -> bool {
    let set = |c: &Change| -> Option<Vec<String>> {
        let value = serde_json::to_value(c).ok()?;
        let given = |v: &Value| !v.is_null() && v.as_array().is_none_or(|a| !a.is_empty());
        let each = value.as_object()?.iter().filter(|(_, v)| given(v));
        let but_the_day = each.map(|(key, v)| match key.as_str() {
            "do_start" | "do_end" | "deadline" | "date" | "day" | "ends_on" => key.clone(),
            _ => format!("{key}={v}"),
        });
        Some(but_the_day.collect())
    };
    let title = |c: &Change| match c {
        Change::AddTask { title, .. } => Some(title.to_lowercase()),
        Change::AddMemory(Memory {
            value,
            project,
            condition,
            ..
        }) => Some(format!("{value}\n{project:?}\n{condition:?}").to_lowercase()),
        _ => None,
    };
    let kind = std::mem::discriminant::<Change>;
    kind(a) == kind(b)
        && match (title(a), title(b)) {
            (Some(a), Some(b)) => a == b,
            _ => set(a) == set(b),
        }
}

/// A draft that can be put before the person.
struct Kept {
    change: Change,
    /// The change as its row has it.
    written: String,
    plan: Planned,
    draft: Draft,
}

/// `draft` in PM's terms with what it would do, or `None` where it names something that isn't there, can't be
/// done, or would change nothing.
fn checked(conn: &Connection, draft: Draft, from: From, now: &Now) -> Result<Option<Kept>> {
    let Ok(change) = settle(conn, draft.change.clone()) else {
        return Ok(None);
    };
    let Ok(Some(plan)) = preview(conn, &change, from, now) else {
        return Ok(None);
    };
    Ok(Some(Kept {
        written: serde_json::to_string(&change).map_err(unreadable)?,
        change,
        plan,
        draft,
    }))
}

/// Write `kept` as one batch that waits, in the caller's transaction. Answers the ids of its rows.
/// `model` is the one that thought of them, where one did.
fn put_down(
    tx: &Connection,
    origin: Origin,
    said: &str,
    kept: &[Kept],
    model: Option<&str>,
) -> Result<Vec<i64>> {
    if kept.is_empty() {
        return Ok(Vec::new());
    }
    tx.execute(
        "INSERT INTO assistant_batches(came_from, conversation_id, message_id, said, model) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            origin.from.word(),
            origin.conversation,
            origin.message,
            line(said, REASON_MAX),
            model
        ],
    )?;
    let batch = tx.last_insert_rowid();
    let mut ids = Vec::new();
    for k in kept {
        let based_on: Vec<String> = k
            .draft
            .based_on
            .iter()
            .map(|s| line(s, SOURCE_MAX))
            .filter(|s| !s.is_empty())
            .take(SOURCES_MAX)
            .collect();
        tx.execute(
            "INSERT INTO assistant_changes(batch_id, change, target_id, about, before, after, \
                                           reason, based_on) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                batch,
                k.written,
                k.change.target().1,
                k.plan.about,
                text(&k.plan.before),
                text(&k.plan.after),
                line(&k.draft.reason, REASON_MAX),
                serde_json::to_string(&based_on).map_err(unreadable)?
            ],
        )?;
        ids.push(tx.last_insert_rowid());
    }
    Ok(ids)
}

/// What became of an app's suggestion.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Left {
    Waits,
    /// It names something that isn't there, can't be done, or is like that already.
    Nothing,
    /// The person said no to it before.
    SaidNo,
    TooMany,
}

/// Put one change of another app before the person, called `app` in PM. It always waits, whatever they chose
/// for small things, and it adds to what waits: only this app's own suggestion on the same point goes.
pub fn left_by_app(conn: &Connection, app: &str, draft: Draft, now: &Now) -> Result<Left> {
    if draft.change.part().is_some() {
        return Ok(Left::Nothing);
    }
    if draft.change.target().0 == Thing::Memory {
        return Err(only_the_person());
    }
    let Some(new) = checked(conn, draft, From::App, now)? else {
        return Ok(Left::Nothing);
    };
    if said_no(conn, &new.change, new.plan.before.as_ref())? {
        return Ok(Left::SaidNo);
    }
    let app = line(app, REASON_MAX);
    let waiting = rows(
        conn,
        "WHERE c.state = ?1 AND b.came_from = ?2",
        params![PROPOSED, From::App.word()],
    )?;
    let (same, others): (Vec<_>, Vec<_>) = waiting.iter().partition(|w| {
        w.said == app && w.target == new.change.target().1 && same_point(&w.change, &new.change)
    });
    if others.len() >= FROM_APPS_MOST {
        return Ok(Left::TooMany);
    }
    let tx = conn.unchecked_transaction()?;
    for old in same {
        tx.execute("DELETE FROM assistant_changes WHERE id = ?1", [old.id])?;
    }
    tidy(&tx)?;
    put_down(&tx, Origin::of(From::App), &app, &[new], None)?;
    tx.commit()?;
    Ok(Left::Waits)
}

/// Put changes before the person: a new batch, which takes the place of what still waited from the same
/// place (with no drafts it only clears that). `said` is what the person typed, or the run's name. A
/// draft that names something that isn't there is dropped, never matched to something like it, and so is one
/// the assistant thought of that the person said no to before.
///
/// With [`super::Small::AtOnce`] a lone small change the person asked for is made here.
///
/// `model` is the one that wrote the drafts, as it was served; `None` where PM's own code did.
pub fn propose(
    conn: &Connection,
    origin: Origin,
    said: &str,
    drafts: Vec<Draft>,
    choice: Small,
    now: &Now,
    model: Option<&str>,
) -> Result<Proposed> {
    let given = drafts.len();
    let mut kept: Vec<Kept> = Vec::new();
    for draft in drafts.into_iter().take(MOST) {
        let Some(new) = checked(conn, draft, origin.from, now)? else {
            continue;
        };
        let again = kept.iter().any(|k| k.written == new.written);
        let refused =
            origin.from.unasked() && said_no(conn, &new.change, new.plan.before.as_ref())?;
        if !again && !refused {
            kept.push(new);
        }
    }

    let small = given == 1 && kept.first().is_some_and(|k| skips(&k.change, origin, said));
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM assistant_changes WHERE state = ?1 \
            AND batch_id IN (SELECT id FROM assistant_batches WHERE came_from = ?2)",
        params![PROPOSED, origin.from.word()],
    )?;
    tidy(&tx)?;
    let ids = put_down(&tx, origin, said, &kept, model)?;
    tx.commit()?;

    let mut after = Aftermath::default();
    if small && choice == Small::AtOnce {
        after = decide(conn, &ids, true, false, now)?.1;
    }
    Ok(Proposed {
        dropped: given - ids.len(),
        offer: small && choice == Small::NotSaid,
        entries: entries(conn, &ids)?,
        after,
    })
}

/// Make what a connected app asks, at once and in the log, for an app the person lets change things
/// (#1276): the permission is their yes. All of it or nothing: when one of the changes can't be made, none
/// is, and the refusal says why in PM's own words. One that would change nothing is left out. It takes the
/// place of nothing that waits. Must be called with no transaction open.
pub fn record(
    conn: &Connection,
    app: &str,
    changes: Vec<Change>,
    now: &Now,
) -> Result<(Vec<Entry>, Aftermath)> {
    if changes.iter().any(|c| c.target().0 == Thing::Memory) {
        return Err(only_the_person());
    }
    if changes
        .iter()
        .any(|c| matches!(c, Change::DeleteTask { .. }))
    {
        return Err(Error::Other(
            "A connected app can't delete anything.".into(),
        ));
    }
    if changes.iter().any(|c| c.part().is_some()) {
        return Err(Error::Other(
            "A connected app can't change what a mod has.".into(),
        ));
    }
    let origin = Origin::of(From::App);
    let mut kept: Vec<Kept> = Vec::new();
    for change in changes {
        let change = settle(conn, change)?;
        if let Some(plan) = preview(conn, &change, From::App, now)? {
            kept.push(Kept {
                written: serde_json::to_string(&change).map_err(unreadable)?,
                draft: Draft {
                    change: change.clone(),
                    reason: String::new(),
                    based_on: Vec::new(),
                },
                change,
                plan,
            });
        }
    }
    let tx = conn.unchecked_transaction()?;
    let ids = put_down(&tx, origin, app, &kept, None)?;
    let mut all = Aftermath::default();
    for (Kept { change, .. }, id) in kept.iter().zip(&ids) {
        let thing = change.target().0;
        let before = match change.target().1 {
            Some(target) => seen(&tx, thing, target)?,
            None => None,
        };
        let (target, after) = make(&tx, change, From::App, now)?;
        applied(&tx, *id, target, &before, &seen(&tx, thing, target)?)?;
        all = all.and(after);
    }
    tx.commit()?;
    Ok((entries(conn, &ids)?, all))
}

/// Write down what the Calendar tab did with an event because a line in the Focus box asked for it (#1447),
/// `said` being that line and `title` the event's. The change is made already: this makes none, and an event's
/// is the only kind it takes. Answers the row's id.
pub fn note_event(conn: &Connection, said: &str, title: &str, change: &Change) -> Result<i64> {
    let real = match change {
        Change::MoveEvent { from, to, .. } => from.is_real() && to.is_real(),
        Change::AddEvent { at, .. } => at.is_real(),
        _ => false,
    };
    if !real {
        return Err(Error::Other("That isn't a change to an event.".into()));
    }
    let title = match line(title, SOURCE_MAX) {
        t if t.is_empty() => "(no title)".to_owned(),
        t => t,
    };
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO assistant_batches(came_from, said) VALUES (?1, ?2)",
        params![From::Focus.word(), line(said, REASON_MAX)],
    )?;
    tx.execute(
        "INSERT INTO assistant_changes(batch_id, state, change, about, decided_at) \
         VALUES (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        params![
            tx.last_insert_rowid(),
            APPLIED,
            serde_json::to_string(change).map_err(unreadable)?,
            title
        ],
    )?;
    let id = tx.last_insert_rowid();
    tx.commit()?;
    Ok(id)
}

/// The Calendar tab took the change to an event back, or (`undone` false) took that back in its turn.
pub fn event_undone(conn: &Connection, id: i64, undone: bool) -> Result<()> {
    let (is, becomes) = match undone {
        true => (APPLIED, UNDONE),
        false => (UNDONE, APPLIED),
    };
    let Some(row) = row(conn, id, is)?.filter(|row| row.thing() == Thing::Event) else {
        return Ok(());
    };
    conn.execute(
        "UPDATE assistant_changes SET state = ?2, \
                undone_at = CASE WHEN ?3 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END \
          WHERE id = ?1",
        params![row.id, becomes, undone],
    )?;
    Ok(())
}

/// Where the Calendar tab puts an event back, or why it can't. An event that has another time by now was moved
/// since, here or elsewhere, and is left as it is.
fn event_back(conn: &Connection, id: i64, change: &Change) -> Result<Outcome> {
    let (event, back) = match change {
        Change::MoveEvent { event, from, .. } => (calendar::event_by_id(conn, event)?, Some(from)),
        Change::AddEvent {
            uid: Some(uid),
            calendar,
            ..
        } => (calendar::first_with_uid(conn, calendar, uid)?, None),
        _ => (None, None),
    };
    let Some(event) = event else {
        return Ok(refused(id, gone(Thing::Event).to_string()).0);
    };
    if let Change::MoveEvent { to, .. } = change {
        if !to.is(&When::of(&event)) {
            return Ok(refused(
                id,
                "It has another time by now, so PM leaves it as it is. You can move it in the Calendar.",
            )
            .0);
        }
    }
    Ok(Outcome::InCalendar {
        id,
        event: Box::new(event),
        back: back.cloned(),
    })
}

/// Mark a row as made.
fn applied(
    tx: &Connection,
    id: i64,
    target: i64,
    before: &Option<Value>,
    after: &Option<Value>,
) -> Result<()> {
    tx.execute(
        "UPDATE assistant_changes \
            SET state = ?2, target_id = ?3, before = ?4, after = ?5, \
                decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
          WHERE id = ?1",
        params![id, APPLIED, target, text(before), text(after)],
    )?;
    Ok(())
}

/// Say on a mod's row how far the change is. `made` already is one that was only ever a wish.
fn carry(tx: &Connection, id: i64, target: i64, change: &Change, was_a_wish: bool) -> Result<()> {
    let Some(part) = change.part() else {
        return Ok(());
    };
    let asked = things::is_asked(tx, target, part)?;
    let how = if asked && !was_a_wish {
        carried::WAITS
    } else {
        carried::MADE
    };
    tx.execute(
        "UPDATE assistant_changes SET carried = ?2 WHERE id = ?1",
        params![id, how],
    )?;
    // Nothing is asked of the mod any more, so none waits for it.
    if !asked {
        settle_carried(
            tx,
            &[Settled {
                id: target,
                part,
                how: How::Made,
            }],
        )?;
    }
    Ok(())
}

/// A mod listed its things, and this became of what it was asked (`mods::api::thing_calls`), in the same
/// transaction. What it didn't do reads as undone, and says why.
pub fn settle_carried(tx: &Connection, settled: &[Settled]) -> Result<()> {
    for s in settled {
        let kind = match s.part {
            Part::Day => "move_thing",
            Part::Paused => "pause_thing",
        };
        let how = match s.how {
            How::Made => carried::MADE,
            How::Moved => carried::MOVED,
            How::Gone => carried::GONE,
        };
        tx.execute(
            "UPDATE assistant_changes \
                SET carried = ?3, \
                    state = CASE WHEN ?4 THEN state ELSE ?5 END, \
                    undone_at = CASE WHEN ?4 THEN undone_at \
                                     ELSE COALESCE(undone_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) END \
              WHERE target_id = ?1 AND json_extract(change, '$.kind') = ?2 AND carried = ?6",
            params![
                s.id,
                kind,
                how,
                s.how == How::Made,
                UNDONE,
                carried::WAITS
            ],
        )?;
    }
    Ok(())
}

/// These rows, in this order.
pub fn entries(conn: &Connection, ids: &[i64]) -> Result<Vec<Entry>> {
    let mut found = Vec::new();
    for id in ids {
        for row in rows(conn, "WHERE c.id = ?1", params![id])? {
            found.push(row.entry(conn)?);
        }
    }
    Ok(found)
}

/// Put what PM may remember before the person. Unlike [`propose`] it joins what waits: only the same point, said
/// again with another end, takes the place of the one before. What they said no to stays away. `also` is written
/// with it, all or nothing. Answers how many are new. Must be called with no transaction open.
pub fn suggest(
    conn: &Connection,
    origin: Origin,
    drafts: Vec<Draft>,
    now: &Now,
    model: Option<&str>,
    also: impl FnOnce(&Connection) -> Result<()>,
) -> Result<usize> {
    let drafts = drafts.into_iter().map(|draft| (draft, false)).collect();
    notice(conn, origin, drafts, now, model, also)
}

/// [`suggest`] for what the Archivist noticed: each draft with whether it may be kept without asking. Such a one is
/// made at once and shown as saved until the person has seen it ([`unseen`]). Where it can't be, it waits like the
/// others. Answers how many are new.
pub fn notice(
    conn: &Connection,
    origin: Origin,
    drafts: Vec<(Draft, bool)>,
    now: &Now,
    model: Option<&str>,
    also: impl FnOnce(&Connection) -> Result<()>,
) -> Result<usize> {
    let waiting = rows(conn, "WHERE c.state = ?1", params![PROPOSED])?;
    let full = waiting_from(conn, origin.from)?;
    let mut kept: Vec<Kept> = Vec::new();
    let mut old: Vec<i64> = Vec::new();
    let mut at_once: Vec<bool> = Vec::new();
    for (draft, sure) in drafts {
        let Some(new) = checked(conn, draft, origin.from, now)? else {
            continue;
        };
        if said_no(conn, &new.change, new.plan.before.as_ref())? {
            continue;
        }
        let same = |change: &Change| {
            change.target() == new.change.target() && same_point(change, &new.change)
        };
        // Said again without an end isn't taking the end away.
        let no_end = matches!(&new.change, Change::AddMemory(Memory { ends_on: None, .. }));
        if kept.iter().any(|k| same(&k.change)) {
            continue;
        }
        if let Some(was) = waiting.iter().find(|w| same(&w.change)) {
            let written = serde_json::to_string(&was.change).map_err(unreadable)?;
            if no_end || written == new.written {
                continue;
            }
            old.push(was.id);
        } else if full + kept.len() - old.len() >= MOST {
            continue;
        }
        kept.push(new);
        at_once.push(sure);
    }
    let tx = conn.unchecked_transaction()?;
    for id in &old {
        tx.execute("DELETE FROM assistant_changes WHERE id = ?1", [id])?;
    }
    tidy(&tx)?;
    let ids = put_down(&tx, origin, "", &kept, model)?;
    also(&tx)?;
    tx.commit()?;
    for (id, _) in ids.into_iter().zip(at_once).filter(|(_, sure)| *sure) {
        // What PM remembers leaves nothing to do afterwards.
        let _ = decide(conn, &[id], true, false, now)?;
        conn.execute(
            "UPDATE assistant_changes SET unseen = 1 WHERE id = ?1 AND state = ?2",
            params![id, APPLIED],
        )?;
    }
    Ok(kept.len() - old.len())
}

/// How long what was saved without asking is shown where it was said. In Teach it stays.
const SHOWN_DAYS: &str = "-14 days";

/// What PM saved without asking and the person hasn't put away yet.
pub fn unseen(conn: &Connection) -> Result<Vec<Entry>> {
    let made = rows(
        conn,
        "WHERE c.unseen = 1 AND c.state = ?1 \
           AND c.decided_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now', ?2) ORDER BY c.batch_id, c.id",
        params![APPLIED, SHOWN_DAYS],
    )?;
    made.into_iter().map(|row| row.entry(conn)).collect()
}

/// The person has seen it.
pub fn saw(conn: &Connection, id: i64) -> Result<()> {
    conn.execute(
        "UPDATE assistant_changes SET unseen = 0 WHERE id = ?1",
        [id],
    )?;
    Ok(())
}

/// What PM may remember that waits, of what was said in this chat.
pub(super) fn asked_in_chat(conn: &Connection, chat: i64) -> Result<Vec<i64>> {
    let waiting = rows(
        conn,
        "WHERE c.state = ?1 AND b.conversation_id = ?2",
        params![PROPOSED, chat],
    )?;
    let memories = waiting.iter().filter(|w| w.thing() == Thing::Memory);
    Ok(memories.map(|w| w.id).collect())
}

/// These aren't asked about any more.
pub(super) fn withdraw(conn: &Connection, ids: &[i64]) -> Result<()> {
    for id in ids {
        conn.execute(
            "DELETE FROM assistant_changes WHERE id = ?1 AND state = ?2",
            params![id, PROPOSED],
        )?;
    }
    tidy(conn)
}

/// How many wait from `from`.
pub(super) fn waiting_from(conn: &Connection, from: From) -> Result<usize> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assistant_changes c JOIN assistant_batches b ON b.id = c.batch_id \
          WHERE c.state = ?1 AND b.came_from = ?2",
        params![PROPOSED, from.word()],
        |r| r.get(0),
    )?;
    Ok(usize::try_from(n).unwrap_or_default())
}

/// Whether the person may answer these with the assistant off: what they said in the Focus box themselves, and
/// what PM may remember, which Teach shows either way.
pub fn without_the_assistant(conn: &Connection, ids: &[i64]) -> Result<bool> {
    for entry in entries(conn, ids)? {
        if entry.origin.from != From::Focus && !entry.is_memory() {
            return Ok(false);
        }
    }
    Ok(true)
}

/// What waits for the person's yes, oldest batch first. One whose thing is gone since is left out.
pub fn waiting(conn: &Connection) -> Result<Vec<Entry>> {
    let mut found = Vec::new();
    for row in rows(
        conn,
        "WHERE c.state = ?1 ORDER BY c.batch_id, c.id",
        params![PROPOSED],
    )? {
        if row.target.is_none() || row.now(conn)?.is_some() {
            found.push(row.entry(conn)?);
        }
    }
    Ok(found)
}

/// The last batch asked for in the Focus box since `since`, of which something waits or was made: what a line
/// there may go on from ("make it Friday").
pub(super) fn last_from_focus(conn: &Connection, since: &str) -> Result<Vec<Entry>> {
    rows(
        conn,
        "WHERE c.batch_id = (SELECT max(id) FROM assistant_batches \
                              WHERE came_from = ?1 AND created_at >= ?2) \
            AND c.state IN (?3, ?4) ORDER BY c.id",
        params![From::Focus.word(), since, PROPOSED, APPLIED],
    )?
    .into_iter()
    .map(|row| row.entry(conn))
    .collect()
}

/// What the assistant changed, the newest first, undone or not: `most` rows after the first `skip`.
pub fn log(conn: &Connection, skip: i64, most: i64) -> Result<Vec<Entry>> {
    rows(
        conn,
        "WHERE c.state IN (?1, ?2) ORDER BY c.decided_at DESC, c.id DESC LIMIT ?3 OFFSET ?4",
        params![APPLIED, UNDONE, most, skip],
    )?
    .into_iter()
    .map(|row| row.entry(conn))
    .collect()
}

/// How many changes stand that could be undone.
pub fn standing(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM assistant_changes WHERE state = ?1",
        [APPLIED],
        |r| r.get(0),
    )?)
}

/// How many changes the connected app `app` made in the last day, undone ones too.
pub fn made_lately(conn: &Connection, app: &str) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM assistant_changes c JOIN assistant_batches b ON b.id = c.batch_id \
          WHERE b.came_from = ?1 AND b.said = ?2 AND c.state IN (?3, ?4) \
            AND c.decided_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')",
        params![From::App.word(), line(app, REASON_MAX), APPLIED, UNDONE],
        |r| r.get(0),
    )?)
}

/// The person's yes or no to these, each on its own: one that can't be made doesn't hold up the others.
/// `anyway` is their yes to one they were told had moved on.
pub fn decide(
    conn: &Connection,
    ids: &[i64],
    yes: bool,
    anyway: bool,
    now: &Now,
) -> Result<(Vec<Outcome>, Aftermath)> {
    let mut ids = ids.to_vec();
    ids.sort_unstable();
    ids.dedup();
    let mut all = Aftermath::default();
    let mut outcomes = Vec::new();
    for id in ids {
        outcomes.push(if yes {
            let (outcome, after) = approve(conn, id, anyway, now)?;
            all = all.and(after);
            outcome
        } else {
            conn.execute(
                "UPDATE assistant_changes \
                    SET state = ?2, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
                  WHERE id = ?1 AND state = ?3",
                params![id, REJECTED, PROPOSED],
            )?;
            Outcome::Done { id }
        });
    }
    Ok((outcomes, all))
}

const NOTHING: Aftermath = Aftermath {
    briefing: false,
    tasks: false,
    overlays: false,
    calendar_sync: false,
    focus: false,
    log: false,
    asks: false,
};

fn refused(id: i64, why: impl Into<String>) -> (Outcome, Aftermath) {
    (
        Outcome::Refused {
            id,
            why: why.into(),
        },
        NOTHING,
    )
}

fn approve(conn: &Connection, id: i64, anyway: bool, now: &Now) -> Result<(Outcome, Aftermath)> {
    let Some(row) = row(conn, id, PROPOSED)? else {
        return Ok(refused(id, "That isn't waiting any more."));
    };
    let thing = row.thing();
    let is = row.now(conn)?;
    if row.target.is_some() {
        if is.is_none() {
            return Ok(refused(id, gone(thing).to_string()));
        }
        let since = shown(conn, row.before.as_ref(), is.as_ref())?;
        if !since.is_empty() && !anyway {
            return Ok((Outcome::Changed { id, since }, NOTHING));
        }
    }
    if let Change::AddMemory(m) | Change::ReplaceMemory { by: m, .. } = &row.change {
        if !m.which.is_empty() {
            return Ok(refused(id, "Say first who it is about."));
        }
    }
    let tx = conn.unchecked_transaction()?;
    let (target, after) = match make(&tx, &row.change, row.origin.from, now) {
        Ok(made) => made,
        Err(e) => return Ok(refused(id, e.to_string())),
    };
    let became = seen(&tx, thing, target)?;
    applied(&tx, id, target, &is, &became)?;
    if let Change::ReplaceMemory { id: old, .. } = row.change {
        // It has ended, so nothing else waits to be done with it.
        for other in rows(
            &tx,
            "WHERE c.state = ?1 AND c.target_id = ?2",
            params![PROPOSED, old],
        )? {
            if other.thing() == thing {
                tx.execute("DELETE FROM assistant_changes WHERE id = ?1", [other.id])?;
            }
        }
        tidy(&tx)?;
    }
    carry(&tx, id, target, &row.change, false)?;
    tx.commit()?;

    // What else waits for the same thing was worked out from how it was. The person's own yes is no
    // surprise to them, so those are worked out again, unless they had moved on already.
    for other in rows(
        conn,
        "WHERE c.state = ?1 AND c.target_id = ?2",
        params![PROPOSED, target],
    )? {
        if other.thing() == thing
            && difference(other.before.as_ref(), is.as_ref()).is_empty()
            && became.is_some()
        {
            replan(conn, other.id, &other.change, other.origin.from, now)?;
        }
    }
    Ok((Outcome::Done { id }, after))
}

/// Work a waiting row out again; one that would change nothing now goes.
fn replan(conn: &Connection, id: i64, change: &Change, from: From, now: &Now) -> Result<()> {
    match preview(conn, change, from, now) {
        Ok(Some(plan)) => {
            conn.execute(
                "UPDATE assistant_changes SET change = ?2, about = ?3, before = ?4, after = ?5 \
                  WHERE id = ?1 AND state = ?6",
                params![
                    id,
                    serde_json::to_string(change).map_err(unreadable)?,
                    plan.about,
                    text(&plan.before),
                    text(&plan.after),
                    PROPOSED
                ],
            )?;
        }
        _ => {
            conn.execute(
                "DELETE FROM assistant_changes WHERE id = ?1 AND state = ?2",
                params![id, PROPOSED],
            )?;
            tidy(conn)?;
        }
    }
    Ok(())
}

/// The person rewrote a waiting change. It stays about the same thing, and still waits for their yes.
pub fn revise(conn: &Connection, id: i64, change: Change, now: &Now) -> Result<Entry> {
    let row = row(conn, id, PROPOSED)?
        .ok_or_else(|| Error::Other("That isn't waiting any more.".into()))?;
    let change = settle(conn, change)?;
    if change.target() != row.change.target()
        || std::mem::discriminant(&change) != std::mem::discriminant(&row.change)
    {
        return Err(Error::Other("That is a different change.".into()));
    }
    let from = row.origin.from;
    if preview(conn, &change, from, now)?.is_none() {
        return Err(Error::Other("That wouldn't change anything.".into()));
    }
    replan(conn, id, &change, from, now)?;
    if serde_json::to_string(&change).ok() != serde_json::to_string(&row.change).ok() {
        conn.execute(
            "UPDATE assistant_changes SET revised = 1 WHERE id = ?1",
            [id],
        )?;
    }
    entries(conn, &[id])?
        .pop()
        .ok_or_else(|| Error::Other("That isn't waiting any more.".into()))
}

/// Take changes back, the newest first whatever order they are named in, so several to one thing come off
/// the way they went on. Each on its own; `anyway` is the person's yes to losing what changed since.
pub fn undo(conn: &Connection, ids: &[i64], anyway: bool) -> Result<(Vec<Outcome>, Aftermath)> {
    let mut chosen = Vec::new();
    for id in ids {
        chosen.extend(row(conn, *id, APPLIED)?);
    }
    chosen.sort_by(|a, b| (&b.at, b.id).cmp(&(&a.at, a.id)));
    chosen.dedup_by_key(|row| row.id);
    let mut all = Aftermath::default();
    let mut outcomes = Vec::new();
    for row in chosen {
        let (outcome, after) = take_back(conn, &row, anyway)?;
        all = all.and(after);
        outcomes.push(outcome);
    }
    Ok((outcomes, all))
}

/// "That isn't about me": [`undo`] of something PM saved about the person, and a no to it, so that PM doesn't come
/// with it again.
pub fn not_about_me(conn: &Connection, id: i64) -> Result<(Vec<Outcome>, Aftermath)> {
    let row = row(conn, id, APPLIED)?.filter(|row| {
        matches!(
            row.change,
            Change::AddMemory(_) | Change::ReplaceMemory { .. }
        )
    });
    let Some(row) = row else {
        return Ok((
            vec![refused(id, "PM doesn't keep that any more.").0],
            NOTHING,
        ));
    };
    let (outcome, after) = take_back(conn, &row, true)?;
    if matches!(outcome, Outcome::Done { .. }) {
        conn.execute(
            "UPDATE assistant_changes SET state = ?2, target_id = ?3, undone_at = NULL WHERE id = ?1",
            params![id, REJECTED, row.change.target().1],
        )?;
    }
    Ok((vec![outcome], after))
}

/// The tasks that belong to a milestone by now: with it gone they lose it, so the person hears of them first.
fn followers(conn: &Connection, thing: Thing, id: i64) -> Result<Option<Field>> {
    if thing != Thing::Milestone {
        return Ok(None);
    }
    let tasks: i64 = conn.query_row(
        "SELECT COUNT(*) FROM tasks WHERE milestone_id = ?1",
        [id],
        |r| r.get(0),
    )?;
    Ok((tasks > 0).then(|| Field {
        name: "tasks".into(),
        from: None,
        to: Some(tasks.to_string()),
    }))
}

/// The columns a change moved.
fn moved(before: &Value, after: &Value) -> Vec<String> {
    let empty = Map::new();
    let before = before.as_object().unwrap_or(&empty);
    before
        .iter()
        .filter(|(key, value)| after.get(key.as_str()) != Some(value))
        .map(|(key, _)| key.clone())
        .collect()
}

fn take_back(conn: &Connection, row: &Row, anyway: bool) -> Result<(Outcome, Aftermath)> {
    let id = row.id;
    let thing = row.thing();
    if thing == Thing::Event {
        return Ok((event_back(conn, id, &row.change)?, NOTHING));
    }
    let Some(target) = row.target else {
        return Ok(refused(id, gone(thing).to_string()));
    };
    let is = row.now(conn)?;
    let tx = conn.unchecked_transaction()?;
    let after = match (&row.before, &row.after, &is) {
        // It was added. If it is gone already there is nothing left to take back.
        (None, _, None) => NOTHING,
        (None, was, Some(_)) => {
            let mut since = shown(conn, was.as_ref(), is.as_ref())?;
            since.extend(followers(conn, thing, target)?);
            if !since.is_empty() && !anyway {
                return Ok((Outcome::Changed { id, since }, NOTHING));
            }
            if thing == Thing::Milestone {
                ops::remove_in(&tx, target)?
            } else if thing == Thing::Memory {
                preferences::delete_preference(&tx, target)?;
                NOTHING
            } else {
                let project = tasks::project_of(&tx, target)?;
                tasks::remove(&tx, target)?;
                if let Some(project) = project {
                    projects::touch(&tx, &project)?;
                }
                TASKS
            }
        }
        // It was deleted, and ids aren't given out twice, so nothing can be in its place.
        (Some(before), None, None) => put_back(&tx, thing, target, before)?,
        (Some(_), None, Some(_)) => NOTHING,
        (Some(_), Some(_), None) => return Ok(refused(id, gone(thing).to_string())),
        // The one that took its place goes, and it holds again as long as it did.
        (Some(before), Some(became), Some(now))
            if matches!(row.change, Change::ReplaceMemory { .. }) =>
        {
            let since = shown(conn, Some(became), Some(now))?;
            if !since.is_empty() && !anyway {
                return Ok((Outcome::Changed { id, since }, NOTHING));
            }
            preferences::delete_preference(&tx, target)?;
            if let Some(old) = row.change.target().1 {
                preferences::set_ends_on(
                    &tx,
                    old,
                    words(part(Some(before), "ends_on")).as_deref(),
                )?;
            }
            NOTHING
        }
        (Some(before), Some(became), Some(now)) => {
            let columns = moved(before, became);
            // Only what the change moved: anything else the person did to it since stays, and so does
            // nothing of theirs get lost where they put it back by hand.
            let since: Vec<Field> = shown(conn, Some(became), Some(now))?
                .into_iter()
                .filter(|f| {
                    columns.contains(&f.name)
                        && part(Some(now), &f.name) != part(Some(before), &f.name)
                })
                .collect();
            if !since.is_empty() && !anyway {
                return Ok((Outcome::Changed { id, since }, NOTHING));
            }
            let mut merged = now.clone();
            for column in columns {
                merged[column.as_str()] = before[column.as_str()].clone();
            }
            put_back(&tx, thing, target, &merged)?
        }
    };
    tx.execute(
        "UPDATE assistant_changes \
            SET state = ?2, undone_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1",
        params![id, UNDONE],
    )?;
    let waited = row.carried.as_deref() == Some(carried::WAITS);
    carry(&tx, id, target, &row.change, waited)?;
    tx.commit()?;
    Ok((Outcome::Done { id }, after))
}

/// Make a thing what `was` says.
fn put_back(tx: &Connection, thing: Thing, id: i64, was: &Value) -> Result<Aftermath> {
    match thing {
        Thing::Task => {
            tasks::put_back_in(
                tx,
                id,
                &serde_json::from_value(was.clone()).map_err(unreadable)?,
            )?;
            if let Some(project) = tasks::project_of(tx, id)? {
                projects::touch(tx, &project)?;
            }
            Ok(TASKS)
        }
        Thing::Milestone => ops::put_back(
            tx,
            id,
            &serde_json::from_value(was.clone()).map_err(unreadable)?,
        ),
        Thing::Flag => {
            flags::reopen(tx, id)?;
            Ok(Aftermath {
                briefing: true,
                ..Aftermath::default()
            })
        }
        Thing::Memory => {
            let was = serde_json::from_value(was.clone()).map_err(unreadable)?;
            preferences::put_back_in(tx, id, &was)?;
            Ok(NOTHING)
        }
        Thing::Event => Err(only_the_calendar()),
        Thing::Mods => {
            let day = part(Some(was), "day").as_str();
            if let Some(day) = day.or(part(Some(was), "next").as_str()) {
                things::want_day(tx, id, day)?;
            }
            if let Some(paused) = part(Some(was), "paused").as_bool() {
                things::want_paused(tx, id, paused)?;
            }
            Ok(ASKS)
        }
    }
}

/// Undo the newest change that stands. One whose thing is gone can't be undone any more, so it doesn't stand
/// in the way of the one before it: it is only the answer when nothing else is left. Empty when there is none.
pub fn undo_last(conn: &Connection) -> Result<(Vec<Outcome>, Aftermath)> {
    let ids = conn
        .prepare(
            "SELECT id FROM assistant_changes WHERE state = ?1 ORDER BY decided_at DESC, id DESC",
        )?
        .query_map([APPLIED], |r| r.get(0))?
        .collect::<std::result::Result<Vec<i64>, _>>()?;
    let mut first = None;
    for id in ids {
        let (outcomes, after) = undo(conn, &[id], false)?;
        if !matches!(outcomes[..], [Outcome::Refused { .. }]) {
            return Ok((outcomes, after));
        }
        first.get_or_insert((outcomes, after));
    }
    Ok(first.unwrap_or((Vec::new(), NOTHING)))
}

/// A project has another name now, or went up in another one. The rows go along, so an undo puts a task back
/// in it and doesn't take the new name for a change of the person's.
pub fn rename_project(conn: &Connection, old: &str, new: &str) -> Result<()> {
    for column in ["change", "before", "after"] {
        conn.execute(
            &format!(
                "UPDATE assistant_changes SET {column} = json_set({column}, '$.project', ?2) \
                  WHERE json_extract({column}, '$.project') = ?1"
            ),
            params![old, new],
        )?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "changes_tests.rs"]
mod tests;
