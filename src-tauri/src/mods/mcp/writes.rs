// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a connected app may change (#1276): tasks and milestones, added or edited. Never a delete, never
//! the calendar.
//!
//! **Off unless the person ticks it.** `tasks.write` and `milestones.write` are scopes of their own, given
//! for each app when it is connected. A read scope never brings one along, and a tool that names a task, a
//! project or a milestone also needs the scope that reads it, so an app can't try numbers or names to learn
//! what is there.
//!
//! **PM's one way of changing things.** A call becomes [`Change`]s and goes through
//! [`changes::record`]: checked and made by the code PM's own screens use, all of it or nothing, written in
//! "What it changed" under the app's name, and undone from there.
//!
//! **A small answer.** The app hears the number of the thing and which of its fields moved, not the rest
//! of it: reading has its own tools.

use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};

use super::clients::{name_of, VerifiedClient};
use super::tools::Tool;
use crate::assistant::changes::{self, Change, Clearable};
use crate::error::Error;
use crate::milestones::ops::Aftermath;
use crate::mods::api::limits::Family;
use crate::mods::api::{Code, ModError};
use crate::{milestones, tasks};

/// Adding and changing tasks.
pub const TASKS: &str = "tasks.write";
/// Adding and changing milestones.
pub const MILESTONES: &str = "milestones.write";

/// The four tools, in the order they are listed after the ones that read.
pub const TOOLS: [Tool; 4] = [
    Tool {
        name: "add_task",
        scope: TASKS,
        family: Family::Changes,
        description:
            "Add a task to the user's list, only when the user asks for it. The user sees \
                      it in PM and can undo it.",
    },
    Tool {
        name: "change_task",
        scope: TASKS,
        family: Family::Changes,
        description: "Change one task by its `id` from `tasks`: its words, dates or status. What is left out stays as it is. Only when the user asks for it. The \
                      user sees every change in PM and can undo it. There is no way to delete.",
    },
    Tool {
        name: "add_milestone",
        scope: MILESTONES,
        family: Family::Changes,
        description: "Add a milestone to one of the user's projects, only when the user asks for \
                      it. The user sees it in PM and can undo it.",
    },
    Tool {
        name: "change_milestone",
        scope: MILESTONES,
        family: Family::Changes,
        description: "Change one milestone by its `id` from `milestones`: its name, date or \
                      status. What is left out stays as it is. A date that comes from the calendar \
                      can't be changed here. Only when the user asks for it. The user sees every \
                      change in PM and can undo it. There is no way to delete.",
    },
];

/// Whether `tool` changes something.
pub fn is(tool: &Tool) -> bool {
    TOOLS.iter().any(|t| t.name == tool.name)
}

/// The scope a tool needs beside its own: a tool that names what is there says whether it is there, and
/// that is reading.
pub fn also_needs(tool: &Tool) -> Option<&'static str> {
    match tool.name {
        "change_task" => Some("tasks.read"),
        "add_milestone" | "change_milestone" => Some("projects.read"),
        _ => None,
    }
}

/// The arguments of `tool` for `client`, as a JSON schema's properties, and which of them it needs.
pub fn arguments(tool: &Tool, client: &VerifiedClient) -> (Value, Value) {
    let day = |what: &str| json!({"type": "string", "format": "date", "description": what});
    let text = |max: usize, what: &str| json!({"type": "string", "minLength": 1, "maxLength": max, "description": what});
    let id = json!({"type": "integer", "minimum": 1});
    let mut task = json!({
        "title": text(tasks::TITLE_MAX, "What to do, in a few words."),
        "why": text(tasks::NOTE_MAX, "A note on why it matters."),
        "do_start": day("The day to do it, YYYY-MM-DD."),
        "do_end": day("The last day to do it, when it takes several."),
        "deadline": day("The day it is due, YYYY-MM-DD."),
    });
    if client.holds("projects.read") {
        task["project"] = json!({
            "type": "string",
            "description": "One of the user's projects, by its name. A new one can't be made.",
        });
    }
    match tool.name {
        "add_task" => (task, json!(["title"])),
        "change_task" => {
            let mut emptied = vec!["why", "do_date", "deadline"];
            if client.holds("projects.read") {
                emptied.push("project");
            }
            task["id"] = id;
            task["status"] = json!({"type": "string", "enum": tasks::STATUSES});
            task["clear"] = json!({
                "type": "array",
                "items": {"type": "string", "enum": emptied},
                "description": "What to empty.",
            });
            (task, json!(["id"]))
        }
        "add_milestone" => (
            json!({
                "name": text(milestones::MOD_LABEL_MAX, "What is reached, in a few words."),
                "project": {
                    "type": "string",
                    "description": "One of the user's projects, by its name. A new one can't be made.",
                },
                "date": day("The day it is due, YYYY-MM-DD."),
            }),
            json!(["name", "project"]),
        ),
        _ => (
            json!({
                "id": id,
                "name": text(milestones::MOD_LABEL_MAX, "Its new name."),
                "date": day("Its new day, YYYY-MM-DD."),
                "status": {"type": "string", "enum": milestones::STATUSES},
            }),
            json!(["id"]),
        ),
    }
}

/// Changes one app may make in a day, counted from the log, so closing PM doesn't start it again.
pub const CHANGES_PER_DAY: i64 = 200;

fn no_more_today() -> ModError {
    ModError::new(
        Code::RateLimited,
        "This app has made as many changes today as PM allows. Try again tomorrow.",
    )
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NewTask {
    title: String,
    why: Option<String>,
    project: Option<String>,
    do_start: Option<String>,
    do_end: Option<String>,
    deadline: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct TaskEdit {
    id: i64,
    title: Option<String>,
    why: Option<String>,
    project: Option<String>,
    do_start: Option<String>,
    do_end: Option<String>,
    deadline: Option<String>,
    #[serde(default)]
    clear: Vec<Clearable>,
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NewMilestone {
    name: String,
    project: String,
    date: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct MilestoneEdit {
    id: i64,
    name: Option<String>,
    date: Option<String>,
    status: Option<String>,
}

fn parse<T: serde::de::DeserializeOwned>(args: &Value) -> Result<T, ModError> {
    // Serde's own words can quote what was sent, so the app gets a fixed sentence.
    T::deserialize(args).map_err(|_| {
        ModError::bad_args("Those arguments aren't what this tool takes. See its schema.")
    })
}

/// One of the words PM keeps for a status. The core's own refusal repeats what was sent.
fn known(status: Option<String>, words: &[&str]) -> Result<Option<String>, ModError> {
    match status {
        Some(s) if !words.contains(&s.as_str()) => Err(ModError::bad_args(
            "PM has no such status. See the tool's schema.",
        )),
        status => Ok(status),
    }
}

/// What a call asks for, in PM's terms.
fn asked(tool: &Tool, client: &VerifiedClient, args: &Value) -> Result<Vec<Change>, ModError> {
    // Naming a project says whether there is one, so it takes the scope that reads them.
    let project_named = args.get("project").is_some_and(|p| !p.is_null())
        || args["clear"]
            .as_array()
            .is_some_and(|c| c.iter().any(|w| w == "project"));
    if project_named && !client.holds("projects.read") {
        return Err(ModError::bad_args(
            "This app may not see projects, so it can't name one.",
        ));
    }
    let changes = match tool.name {
        "add_task" => {
            let t: NewTask = parse(args)?;
            vec![Change::AddTask {
                title: t.title,
                why: t.why,
                project: t.project,
                milestone_id: None,
                do_start: t.do_start,
                do_end: t.do_end,
                deadline: t.deadline,
            }]
        }
        "change_task" => {
            let t: TaskEdit = parse(args)?;
            let edits = !t.clear.is_empty()
                || [
                    &t.title,
                    &t.why,
                    &t.project,
                    &t.do_start,
                    &t.do_end,
                    &t.deadline,
                ]
                .iter()
                .any(|field| field.is_some());
            let id = t.id;
            let edit = edits.then_some(Change::EditTask {
                id,
                title: t.title,
                why: t.why,
                project: t.project,
                do_start: t.do_start,
                do_end: t.do_end,
                deadline: t.deadline,
                clear: t.clear,
            });
            let status =
                known(t.status, &tasks::STATUSES)?.map(|status| Change::TaskStatus { id, status });
            edit.into_iter().chain(status).collect()
        }
        "add_milestone" => {
            let m: NewMilestone = parse(args)?;
            vec![Change::AddMilestone {
                label: m.name,
                project: m.project,
                date: m.date,
            }]
        }
        "change_milestone" => {
            let m: MilestoneEdit = parse(args)?;
            let id = m.id;
            let name = m.name.map(|label| Change::MilestoneLabel { id, label });
            let date = m.date.map(|date| Change::MilestoneDate { id, date });
            let status = known(m.status, &milestones::STATUSES)?
                .map(|status| Change::MilestoneStatus { id, status });
            name.into_iter().chain(date).chain(status).collect()
        }
        _ => return Err(ModError::internal("no write core for that tool")),
    };
    if changes.is_empty() {
        return Err(ModError::bad_args("Say what to change."));
    }
    Ok(changes)
}

/// Make what `client` asks, under the DB guard `conn` is, and what is left to do once it is dropped. The
/// caller has checked the client holds the tool's scopes.
pub fn run(
    tool: &Tool,
    conn: &Connection,
    client: &VerifiedClient,
    args: &Value,
) -> Result<(Value, Aftermath), ModError> {
    let changes = asked(tool, client, args)?;
    let app = name_of(conn, client.id)?;
    if changes::made_lately(conn, &app).map_err(ModError::internal)? + changes.len() as i64
        > CHANGES_PER_DAY
    {
        return Err(no_more_today());
    }
    let zone = crate::commands::resolve_zone(conn);
    let now = changes::Now {
        today: crate::clock::today_sql_in(zone),
        zone,
    };
    let (made, after) = changes::record(conn, &app, changes, &now).map_err(|e| match e {
        Error::Other(words) => ModError::bad_args(words),
        other => ModError::internal(other),
    })?;
    let id = made
        .first()
        .and_then(changes::Entry::target)
        .map(|(_, id)| id)
        .or_else(|| args["id"].as_i64());
    if args["id"].is_null() {
        return Ok((json!({ "added": id }), after));
    }
    let moved: Vec<&str> = made
        .iter()
        .flat_map(|entry| entry.fields.iter().map(|f| f.name.as_str()))
        .collect();
    Ok((json!({ "id": id, "changed": moved }), after))
}
