// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A change as a model writes it, made into a [`Draft`] for [`super::changes::propose`] (#1444). Pure: it
//! writes nothing and looks nothing up. The four words a model has ([`KINDS`]) are fewer than what PM can
//! change: a plan that nobody asked for never suggests deleting.
//!
//! What a change is about is an id PM gave ([`super::cite`]), and never a name PM has to guess from. A date
//! that isn't one, or has passed, is no date. Small models tick a task off because it is due, so a task is
//! done only where the model names something else that shows it, and the person sees that name.

use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{json, Value};

use super::changes::{Change, Draft};
use super::cite::{Cited, Target};
use super::report::{about, words};
use crate::reply_shape::object;
use crate::{milestones, tasks};

/// The most changes one plan suggests. The prompt asks for fewer.
const MOST: usize = 6;

const KINDS: [&str; 4] = ["plan", "done", "add", "due"];

/// The kinds, for a prompt that asks for changes.
pub const HOW: &str = "\
plan (do a task on \"date\", for one that is late or stands on a day that can't work), done (a task that \
another line shows has already happened, with that line in \"about\" too), add (a new task called \"title\", \
with its project in \"about\", for a next step no line has yet), due (a new deadline, only when a line gives \
the new date)";

/// One change in the JSON a prompt asks for.
pub const FORM: &str = "\
{\"about\":[\"T2\"],\"kind\":\"plan\"|\"done\"|\"add\"|\"due\",\"title\":\"\",\"date\":\"YYYY-MM-DD\",\
\"why\":\"<why>\"}";

/// The shape of [`FORM`].
pub fn shape(ids: Value) -> Value {
    let words = || json!({ "type": "string" });
    object(&[
        ("about", ids),
        ("kind", json!({ "enum": KINDS })),
        ("title", words()),
        ("date", words()),
        ("why", words()),
    ])
}

/// One change as it was written. Anything may be missing or odd, and then there is no change.
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Written {
    about: Value,
    kind: Value,
    title: Value,
    date: Value,
    why: Value,
}

fn day(written: &Value, today: NaiveDate) -> Option<String> {
    let date = NaiveDate::parse_from_str(written.as_str()?.trim(), "%Y-%m-%d").ok()?;
    (date >= today).then(|| date.to_string())
}

/// An edit of a task that only moves a date.
fn moved(id: i64, do_start: Option<String>, deadline: Option<String>) -> Change {
    Change::EditTask {
        id,
        title: None,
        why: None,
        project: None,
        do_start,
        do_end: None,
        deadline,
        clear: Vec::new(),
    }
}

/// A new task called `title`. One that is there already, by its title or as its line in the bundle reads
/// ("Order tiles for Kitchen"), is what a small model means by "do it that day".
fn new_task(title: String, of: &[Cited], date: Option<String>, refs: &[Cited]) -> Option<Change> {
    let asked = title.to_lowercase();
    let there = refs.iter().find_map(|r| match r.target {
        Target::Task { id } => {
            let rest = asked.strip_prefix(&r.label.to_lowercase())?;
            (rest.is_empty() || rest.starts_with(" for ")).then_some(id)
        }
        _ => None,
    });
    if let Some(id) = there {
        return Some(moved(id, Some(date?), None));
    }
    if title.is_empty() {
        return None;
    }
    let (project, milestone_id) = of
        .iter()
        .find_map(|c| match &c.target {
            Target::Project { name } => Some((Some(name.clone()), None)),
            Target::Milestone { id, project } => Some((Some(project.clone()), Some(*id))),
            _ => None,
        })
        .unwrap_or_default();
    Some(Change::AddTask {
        title,
        why: None,
        project,
        milestone_id,
        do_start: date,
        do_end: None,
        deadline: None,
    })
}

fn draft(written: &Written, refs: &[Cited], today: NaiveDate) -> Option<Draft> {
    let of = about(&written.about, &Value::Null, refs);
    let date = day(&written.date, today);
    let kind = written.kind.as_str()?.trim().to_lowercase();
    let (change, itself) = if kind == "add" {
        (new_task(words(&written.title, &of), &of, date, refs)?, None)
    } else {
        // The first thing that can be changed: a point may name its project or an event before it.
        let (at, target) = of.iter().enumerate().find_map(|(at, c)| match &c.target {
            t @ (Target::Task { .. } | Target::Milestone { .. }) => Some((at, t)),
            _ => None,
        })?;
        let change = match (kind.as_str(), target) {
            ("plan", Target::Task { id }) => moved(*id, Some(date?), None),
            ("due", Target::Task { id }) => moved(*id, None, Some(date?)),
            ("due", Target::Milestone { id, .. }) => Change::MilestoneDate {
                id: *id,
                date: date?,
            },
            ("done", Target::Task { id }) if of.len() > 1 => Change::TaskStatus {
                id: *id,
                status: tasks::STATUS_DONE.into(),
            },
            ("done", Target::Milestone { id, .. }) => Change::MilestoneStatus {
                id: *id,
                status: milestones::STATUS_DONE.into(),
            },
            _ => return None,
        };
        (change, Some(at))
    };
    let others = of.iter().enumerate().filter(|(at, _)| Some(*at) != itself);
    Some(Draft {
        change,
        reason: words(&written.why, &of),
        based_on: others.map(|(_, c)| c.label.clone()).collect(),
    })
}

/// The changes in a reply, those PM can read. `today` is the user's day.
pub fn drafts(written: &[Written], refs: &[Cited], today: NaiveDate) -> Vec<Draft> {
    let each = written.iter().filter_map(|w| draft(w, refs, today));
    each.take(MOST).collect()
}

#[cfg(test)]
#[path = "drafts_tests.rs"]
mod tests;
