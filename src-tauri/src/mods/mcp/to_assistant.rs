// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The two tools through which a connected app reaches the assistant: `ask_assistant` puts a question to it,
//! and `suggest` leaves a change for the person to say yes or no to (INVARIANTS.md I-39). Each has a scope of
//! its own, off until the person ticks it, and both need the assistant to be on for this computer.
//!
//! **An answer holds nothing the app couldn't read itself.** What the assistant is given is made here from
//! the app's own reading tools, over the same [`Projection`](crate::mods::api::projection::Projection)
//! ([`rows`]), and [`for_app`] says what becomes of it. Nothing is held back afterwards, because nothing else
//! was ever there. The model is the assistant's own, so a question goes where the person lets the assistant's
//! go. It can't start a web search, and it changes nothing.
//!
//! **A suggestion is never a change.** [`changes::left_by_app`] writes a row that waits, always, whatever the
//! person chose for small things in the Focus box (INVARIANTS.md I-46). An app names a task or a milestone by
//! an id its own reading tools gave it, so naming one needs that scope.
//!
//! **What an app is told** when it doesn't work is one of PM's fixed sentences, never a provider's.

use std::collections::VecDeque;
use std::future::Future;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use chrono::{NaiveDate, Utc};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::Emitter;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use super::clients::{self, VerifiedClient};
use super::{guarded, tools, Bound};
use crate::assistant::changes::{self, Change, Draft, Left, Now};
use crate::assistant::for_app::{self, Ask, Asker, Rows};
use crate::assistant::Switches;
use crate::mods::api::ai::ModelEdge;
use crate::mods::api::{
    blocking, calendar_calls, limits, milestone_calls, project_calls, search_calls, task_calls,
};
use crate::mods::api::{Code, Host, ModError};
use crate::openrouter::ChatMessage;
use crate::vault::hold::HeldFor;
use crate::{clock, commands, milestones, tasks};

/// The most questions of all apps together in an hour. Each may cost the person money.
pub const ASKS_PER_HOUR: usize = 60;
/// How long the assistant may take. A local model may have to load first.
const ANSWER_WITHIN: Duration = Duration::from_secs(300);
/// Passages of documents that go with a question.
const PASSAGES: usize = 8;

/// What the assistant's model said to an app's question.
pub struct Said {
    pub text: String,
    pub model: String,
    /// It ran on a server of the person's own.
    pub local: bool,
}

/// The assistant's side of [`Host::model`]: its own model, and the windows that show what apps did.
pub trait AssistantEdge: Send + Sync {
    /// Ask the assistant's model what `build` makes for the room it has (in tokens; `None` when PM knows of
    /// no limit). What it cost is in the usage log when this returns.
    fn ask_assistant(
        &self,
        build: impl FnOnce(Option<i64>) -> Vec<ChatMessage> + Send,
    ) -> impl Future<Output = Result<Said, ModError>> + Send;

    /// Something an app asked or suggested is there to see. Asked with no DB guard held.
    fn assistant_changed(&self);
}

impl AssistantEdge for tauri::AppHandle {
    fn ask_assistant(
        &self,
        build: impl FnOnce(Option<i64>) -> Vec<ChatMessage> + Send,
    ) -> impl Future<Output = Result<Said, ModError>> + Send {
        commands::ask_for_app(self, build)
    }

    fn assistant_changed(&self) {
        let _ = self.emit(commands::ASSISTANT_CHANGED, ());
    }
}

/// How many questions apps have asked lately, and whether one is being answered. In memory: closing PM
/// forgets it.
#[derive(Debug)]
pub struct Asking {
    one: Arc<Semaphore>,
    lately: Mutex<VecDeque<Instant>>,
}

impl Default for Asking {
    fn default() -> Self {
        Self {
            one: Arc::new(Semaphore::new(1)),
            lately: Mutex::default(),
        }
    }
}

impl Asking {
    /// The turn of one question at `now`, given back when it is dropped.
    pub fn begin(&self, now: Instant) -> Result<OwnedSemaphorePermit, ModError> {
        let turn = Arc::clone(&self.one).try_acquire_owned().map_err(|_| {
            ModError::new(
                Code::RateLimited,
                "The assistant is still answering another question. Ask again in a moment.",
            )
        })?;
        let mut lately = self.lately.lock().unwrap_or_else(PoisonError::into_inner);
        let hour = Duration::from_secs(3600);
        while lately
            .front()
            .is_some_and(|at| now.saturating_duration_since(*at) >= hour)
        {
            lately.pop_front();
        }
        if lately.len() >= ASKS_PER_HOUR {
            return Err(ModError::new(
                Code::RateLimited,
                "Apps have asked the assistant a lot in the last hour. Try again later.",
            ));
        }
        lately.push_back(now);
        Ok(turn)
    }
}

/// The assistant is on for this computer.
fn require_on(conn: &Connection, device: Option<&str>) -> Result<(), ModError> {
    let on = match device {
        Some(device) => Switches::read(conn, device).map_err(ModError::internal)?.on,
        None => false,
    };
    if on {
        return Ok(());
    }
    Err(ModError::new(
        Code::Paused,
        "PM's assistant is off on this computer. The user can turn it on in PM's Settings, under Assistant.",
    ))
}

// --- ask_assistant -------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AskArgs {
    question: String,
}

/// What `client` may read of the store, as its own tools would give it: every list whole, each text cut as
/// theirs is. Documents are looked for apart, because that waits on the engine.
fn rows(conn: &Connection, client: &VerifiedClient) -> Result<Rows, ModError> {
    let projection = tools::projection_of(client);
    let fit = tools::WHOLE;
    let mut rows = Rows::default();
    if client.holds("tasks.read") {
        let query = task_calls::ListQuery {
            project: None,
            after: None,
            limit: limits::MAX_TASKS_PER_CALL,
        };
        rows.tasks = Some(task_calls::list_core(conn, &projection, &query, fit, false)?.tasks);
    }
    if client.holds("projects.read") {
        let query = milestone_calls::ListQuery {
            after: 0,
            limit: limits::MAX_TASKS_PER_CALL,
        };
        let page = milestone_calls::list_core(conn, &projection, &query, fit)?;
        rows.milestones = Some(page.milestones);
        let (names, _) = project_calls::names(conn, limits::MAX_PROJECTS_LISTED)?;
        rows.projects = Some(names.into_iter().map(Value::String).collect());
    }
    if client.holds("calendar.read") {
        let query = calendar_calls::Query {
            days: for_app::DAYS_AHEAD,
            limit: calendar_calls::MAX_LIMIT,
        };
        rows.events = Some(calendar_calls::agenda(conn, &projection, &query)?);
    }
    Ok(rows)
}

/// The passages of the person's documents that fit `question`; `None` when they can't be searched now, which
/// the answer then says. A refusal of the app itself is an error, as everywhere.
async fn passages<H: Host>(
    host: &H,
    bound: Bound,
    question: &str,
) -> Result<Option<Vec<Value>>, ModError> {
    let text: String = question
        .chars()
        .take(search_calls::QUERY_MAX_CHARS)
        .collect();
    let query = json!({"query": text, "limit": PASSAGES});
    match super::search(host, bound, &query).await {
        Ok(mut found) => Ok(match found["hits"].take() {
            Value::Array(hits) => Some(hits),
            _ => None,
        }),
        Err(e)
            if matches!(
                e.code,
                Code::EngineNotReady | Code::Internal | Code::CallTimedOut
            ) =>
        {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// Answer an app's question. The caller has made the checks and admitted the call; it makes them once more
/// before the answer leaves.
pub(super) async fn ask<H: Host>(host: &H, bound: Bound, args: &Value) -> Result<Value, ModError> {
    let AskArgs { question } = tools::parse(args)?;
    let question = for_app::checked(&question).map_err(ModError::bad_args)?;
    let _turn = host.mcp().asking().begin(Instant::now())?;

    let now = Utc::now();
    let (name, client, mut rows, earlier, zone) = {
        let host = host.clone();
        blocking(move || {
            let device = host.model().device();
            guarded(&host, bound, |conn, client| {
                require_on(conn, device.as_deref())?;
                let name = clients::name_of(conn, client.id)?;
                let by = Asker {
                    client: client.id,
                    name: &name,
                    allowed: &client.scopes,
                };
                let earlier = for_app::earlier(conn, &by, now).map_err(ModError::internal)?;
                let rows = rows(conn, client)?;
                let zone = commands::resolve_zone(conn);
                Ok((name, client.clone(), rows, earlier, zone))
            })
        })
        .await?
    };
    if client.holds("documents.text") {
        let found = passages(host, bound, &question).await?;
        rows.files_failed = found.is_none();
        rows.files = Some(found.unwrap_or_default());
    }

    let mut refs = Vec::new();
    let said = {
        let by = Asker {
            client: client.id,
            name: &name,
            allowed: &client.scopes,
        };
        let ask = Ask {
            by: &by,
            question: &question,
            earlier,
            rows: &rows,
            now,
            zone,
        };
        let answered = host.model().ask_assistant(|ceiling| {
            let (messages, cited) = ask.request(ceiling);
            refs = cited;
            messages
        });
        tokio::time::timeout(ANSWER_WITHIN, answered)
            .await
            .unwrap_or_else(|_elapsed| {
                Err(ModError::new(
                    Code::CallTimedOut,
                    "The assistant took too long to answer.",
                ))
            })?
    };
    let reply = for_app::reply(&said.text, &refs);
    if reply.text.is_empty() {
        return Err(no_answer());
    }

    // Kept for the person to read, unless the app may no longer be told: then it never gets the answer.
    let kept = reply.text.clone();
    {
        let host = host.clone();
        blocking(move || {
            // The model may have taken minutes, and the vault's key may be changing by now.
            let _hold = host
                .store()
                .hold_vault(HeldFor::AMoment)
                .map_err(|_| ModError::locked())?;
            guarded(&host, bound, |conn, client| {
                let by = Asker {
                    client: client.id,
                    name: &name,
                    allowed: &client.scopes,
                };
                let new = for_app::New {
                    question: &question,
                    answer: &kept,
                    model: &said.model,
                    local: said.local,
                };
                for_app::keep(conn, &by, &new, now).map_err(ModError::internal)
            })
        })
        .await?;
    }
    host.model().assistant_changed();
    // Said by PM and not left to the model, which may be a small one.
    Ok(json!({
        "answer": reply.text,
        "about": reply.about,
        "not_ticked": rows.kinds(false),
        "note": "A model wrote this answer from what the user ticked for this app, so it can be wrong. It knows \
                 nothing of what stands under not_ticked. Asking changed nothing in PM and searched nothing on \
                 the web.",
    }))
}

/// The assistant's model gave nothing PM can use.
pub(crate) fn no_answer() -> ModError {
    ModError::new(
        Code::ModelCallFailed,
        "PM's assistant couldn't answer just now. Its model didn't reply.",
    )
}

/// There is no model for the assistant to use.
pub(crate) fn no_model() -> ModError {
    ModError::new(
        Code::NoModel,
        "PM's assistant has no AI model to answer with. The user can choose one in PM, in Settings under AI & Models.",
    )
}

// --- suggest -------------------------------------------------------------------------------------

/// What an app may suggest, and the scope naming the thing takes.
const KINDS: [(&str, Option<&str>); 4] = [
    ("add_task", None),
    ("finish_task", Some("tasks.read")),
    ("plan_task", Some("tasks.read")),
    ("finish_milestone", Some("projects.read")),
];

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, default)]
struct SuggestArgs {
    kind: String,
    id: Option<i64>,
    title: Option<String>,
    note: Option<String>,
    project: Option<String>,
    do_on: Option<String>,
    deadline: Option<String>,
    reason: Option<String>,
}

/// The argument schema of `suggest` for `client`: only what its scopes let it name.
pub(super) fn suggest_schema(client: &VerifiedClient) -> (Value, Value) {
    let kinds: Vec<&str> = KINDS
        .iter()
        .filter(|(_, scope)| scope.is_none_or(|s| client.holds(s)))
        .map(|(kind, _)| *kind)
        .collect();
    let day =
        |what: &str| json!({"type": "string", "description": format!("{what}, as YYYY-MM-DD.")});
    let mut properties = json!({
        "kind": {"type": "string", "enum": kinds},
        "title": {"type": "string", "maxLength": tasks::TITLE_MAX, "description": "add_task: what the task is called."},
        "note": {"type": "string", "maxLength": tasks::NOTE_MAX, "description": "add_task: a short note on it."},
        "do_on": day("The day to work on it (add_task, plan_task)"),
        "deadline": day("The day it is due (add_task, plan_task)"),
        "reason": {"type": "string", "maxLength": 300, "description": "One line for the user: why, and what you did."},
    });
    if kinds.len() > 1 {
        properties["id"] = json!({"type": "integer", "description": "The id of the task or milestone, from the tool that lists it."});
    }
    if client.holds("projects.read") {
        properties["project"] = json!({"type": "string", "description": "add_task: the name of a project that exists."});
    }
    (properties, json!(["kind", "reason"]))
}

/// A given text, trimmed; one with nothing in it wasn't given.
fn given(text: Option<String>) -> Option<String> {
    text.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty())
}

fn day(name: &str, text: Option<String>) -> Result<Option<String>, ModError> {
    let day = given(text);
    match &day {
        Some(d) if d.len() != 10 || NaiveDate::parse_from_str(d, "%Y-%m-%d").is_err() => Err(
            ModError::bad_args(format!("{name} is a day, as YYYY-MM-DD.")),
        ),
        _ => Ok(day),
    }
}

/// The arguments as a change, checked against what `client` may name.
fn drafted(args: SuggestArgs, client: &VerifiedClient) -> Result<Draft, ModError> {
    let Some((kind, scope)) = KINDS.iter().find(|(kind, _)| *kind == args.kind) else {
        return Err(ModError::bad_args(
            "kind is one of add_task, finish_task, plan_task and finish_milestone.",
        ));
    };
    if scope.is_some_and(|scope| !client.holds(scope)) {
        return Err(ModError::bad_args(
            "This app may not read those in PM, so it can't suggest something about one.",
        ));
    }
    let bad = |why: &str| Err(ModError::bad_args(why));
    let (title, note) = (given(args.title), given(args.note));
    let project = given(args.project);
    let (do_on, deadline) = (day("do_on", args.do_on)?, day("deadline", args.deadline)?);
    let Some(reason) = given(args.reason) else {
        return bad("reason says in one line why.");
    };
    if *kind != "add_task" && (title.is_some() || note.is_some() || project.is_some()) {
        return bad("title, note and project go with add_task only.");
    }
    if kind.starts_with("finish") && (do_on.is_some() || deadline.is_some()) {
        return bad("Finishing something takes no dates.");
    }
    let id = match (args.id, *kind) {
        (Some(_), "add_task") => return bad("A new task has no id yet."),
        (None, kind) if kind != "add_task" => return bad("id is the id of the task or milestone."),
        (id, _) => id.unwrap_or_default(),
    };
    let change = match *kind {
        "add_task" => {
            let Some(title) = title else {
                return bad("A new task needs a title.");
            };
            if title.chars().count() > tasks::TITLE_MAX {
                return bad("The title is too long.");
            }
            if note
                .as_ref()
                .is_some_and(|n| n.chars().count() > tasks::NOTE_MAX)
            {
                return bad("The note is too long.");
            }
            if project.is_some() && !client.holds("projects.read") {
                return bad("This app may not read the user's projects, so it can't name one.");
            }
            Change::AddTask {
                title,
                why: note,
                project,
                milestone_id: None,
                do_start: do_on,
                do_end: None,
                deadline,
            }
        }
        "plan_task" => {
            if do_on.is_none() && deadline.is_none() {
                return bad("plan_task needs do_on, deadline or both.");
            }
            Change::EditTask {
                id,
                title: None,
                why: None,
                project: None,
                do_start: do_on,
                do_end: None,
                deadline,
                clear: Vec::new(),
            }
        }
        "finish_task" => Change::TaskStatus {
            id,
            status: tasks::STATUS_DONE.into(),
        },
        _ => Change::MilestoneStatus {
            id,
            status: milestones::STATUS_DONE.into(),
        },
    };
    Ok(Draft {
        change,
        reason,
        based_on: Vec::new(),
    })
}

/// Leave a change for the person to decide on. Blocking.
pub(super) fn suggest<H: Host>(host: &H, bound: Bound, args: &Value) -> Result<Value, ModError> {
    let args: SuggestArgs = tools::parse(args)?;
    let device = host.model().device();
    let left = guarded(host, bound, |conn, client| {
        require_on(conn, device.as_deref())?;
        let draft = drafted(args, client)?;
        let name = clients::name_of(conn, client.id)?;
        let zone = commands::resolve_zone(conn);
        let now = Now {
            today: clock::today_sql_in(zone),
            zone,
        };
        changes::left_by_app(conn, &name, draft, &now).map_err(ModError::internal)
    })?;
    match left {
        Left::Waits => {
            host.model().assistant_changed();
            Ok(json!({
                "waiting": true,
                "note": "Nothing has changed yet. The suggestion waits in PM until the user says yes or no.",
            }))
        }
        Left::Nothing => Err(ModError::new(
            Code::NotFound,
            "There is nothing to change: PM has no such thing, or it is like that already.",
        )),
        Left::SaidNo => Err(ModError::new(
            Code::Declined,
            "The user said no to this before. Don't suggest it again.",
        )),
        Left::TooMany => Err(ModError::new(
            Code::QuotaExceeded,
            "Too many suggestions from apps are waiting for the user already.",
        )),
    }
}
