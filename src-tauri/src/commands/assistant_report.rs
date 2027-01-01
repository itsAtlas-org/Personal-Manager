// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Making the day's plan (#1444): PM reads everything, one request turns it into a plan, and PM keeps it
//! only when it came back whole. A first look sends one request for each project before that one.
//!
//! Three things start it: the schedule ([`plan_the_day_if_due`]), "Plan again" in the Assistant page in Settings, and
//! Refresh wherever today's briefing shows. All of them go through [`run`], one at a time with the
//! ordinary briefing (`AppState::briefing_refresh`), and none holds the store across a request.
//!
//! The switch is read again before every request, so switching the assistant off stops a run that is under
//! way. What it asks is the assistant's own model ([`Role::Assistant`]) and never another one's: a person who keeps the
//! assistant on this computer must not have their day sent to a cloud model because the local one failed.

use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::assistant::bundle::{self, Part, Room};
use crate::assistant::changes::{self, Draft, From, Now, Origin, Proposed};
use crate::assistant::daily::{self, At, Choices, Stored};
use crate::assistant::gather::{self, Ask, Gathering, Mode};
use crate::assistant::pick;
use crate::assistant::report::{self, Finding, Lists, Row};
use crate::assistant::{Small, Switches};
use crate::briefing::BRIEFING_UPDATED_EVENT;
use crate::error::{Error, Result};
use crate::list_plan::Plan;
use crate::llm_gateway::{self, LlmOutcome, Provider, Role};
use crate::mods::ai::current_month;
use crate::offers::EntryRef;
use crate::openrouter::ChatMessage;
use crate::reply_shape::ReplyShape;
use crate::AppState;

use super::assistant_bundle::require_main_window;
use super::assistant_changes::{require_changes_window, ASSISTANT_CHANGED};
use super::shared::resolve_zone;
use super::spend::log_usage;

/// The most projects a first look reads one by one. The rest are in the last request like everything else.
const PROJECTS_MOST: usize = 30;

const OFF: &str = "The assistant is off on this computer. Turn it on in Settings, under Assistant.";

// --- what the page gets ---

/// One thing a row is about: its link (`src/lib/targets.ts`), and whether it is over since.
#[derive(Clone, Serialize)]
pub struct ShownAbout {
    pub href: String,
    pub label: String,
    pub over: bool,
}

#[derive(Clone, Serialize)]
pub struct ShownRow {
    pub key: String,
    pub text: String,
    pub why: Option<String>,
    pub finding: Option<Finding>,
    pub check: bool,
    pub about: Vec<ShownAbout>,
    /// The first thing it is about is over, and with it the row.
    pub over: bool,
}

#[derive(Clone, Serialize)]
pub struct ShownLists {
    pub focus: Vec<ShownRow>,
    pub findings: Vec<ShownRow>,
    pub questions: Vec<ShownRow>,
}

#[derive(Clone, Serialize)]
pub struct ShownPlan {
    pub day: String,
    /// It is today's.
    pub current: bool,
    pub made_at: String,
    /// When PM last looked and found nothing new, if it did.
    pub checked_at: Option<String>,
    pub model: String,
    pub local: bool,
    pub cost_usd: Option<f64>,
    #[serde(flatten)]
    pub lists: ShownLists,
}

/// What a run now is likely to take.
#[derive(Clone, Serialize)]
pub struct Estimate {
    pub model: String,
    pub local: bool,
    /// `None` when PM knows no price.
    pub usd: Option<f64>,
    pub requests: usize,
}

/// The "Daily plan" part of the Assistant page in Settings.
#[derive(Clone, Serialize)]
pub struct PlanState {
    pub hour: u32,
    pub limit_usd: Option<f64>,
    pub mail: bool,
    pub spent_usd: f64,
    /// Requests of this month no price is known for.
    pub unpriced: u32,
    /// `None` when no model is set up for it.
    pub estimate: Option<Estimate>,
    pub plan: Option<ShownPlan>,
    /// Why the last try failed.
    pub error: Option<String>,
}

/// One model's answer in a comparison.
#[derive(Clone, Serialize)]
pub struct Compared {
    pub model: String,
    pub local: bool,
    pub seconds: f64,
    pub cost_usd: Option<f64>,
    pub lists: Option<ShownLists>,
    pub error: Option<String>,
}

fn shown_rows(conn: &Connection, rows: &[Row], now: DateTime<Utc>) -> Result<Vec<ShownRow>> {
    let each = rows.iter().map(|r| {
        let about = r
            .about
            .iter()
            .map(|a| {
                Ok(ShownAbout {
                    href: a.target.href(),
                    label: a.label.clone(),
                    over: report::is_over(conn, &a.target, now)?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(ShownRow {
            key: r.key.clone(),
            text: r.text.clone(),
            why: r.why.clone(),
            finding: r.finding,
            check: r.check,
            over: about.first().is_some_and(|a| a.over),
            about,
        })
    });
    each.collect()
}

fn shown_lists(conn: &Connection, lists: &Lists, now: DateTime<Utc>) -> Result<ShownLists> {
    Ok(ShownLists {
        focus: shown_rows(conn, &lists.focus, now)?,
        findings: shown_rows(conn, &lists.findings, now)?,
        questions: shown_rows(conn, &lists.questions, now)?,
    })
}

/// The plan without what the user put away from it.
fn shown(conn: &Connection, plan: &Stored, today: &str, now: DateTime<Utc>) -> Result<ShownPlan> {
    let away = daily::put_away(conn, now)?;
    let mut lists = shown_lists(conn, &plan.lists, now)?;
    for rows in [&mut lists.findings, &mut lists.questions] {
        rows.retain(|r| away.iter().all(|p| p.key != r.key));
    }
    Ok(ShownPlan {
        day: plan.day.clone(),
        current: plan.day == today,
        made_at: plan.made_at.into(),
        checked_at: plan.checked_at.map(String::from),
        model: plan.model.clone(),
        local: plan.local,
        cost_usd: plan.cost_usd,
        lists,
    })
}

/// The day a plan made now is for, and the line on top of Focus with it.
pub(super) fn plan_date(conn: &Connection, now: DateTime<Utc>) -> Result<NaiveDate> {
    let hour = daily::choices(conn)?.hour;
    Ok(daily::plan_day(now, resolve_zone(conn), hour))
}

fn today(conn: &Connection, now: DateTime<Utc>) -> Result<String> {
    Ok(plan_date(conn, now)?.to_string())
}

/// Whether PM picks the line of the day by itself: no plan was ever asked for, today's is there without having
/// picked, or it couldn't be made.
pub(super) fn picks_by_itself(conn: &Connection, now: DateTime<Utc>) -> Result<bool> {
    let today = today(conn, now)?;
    let runs = daily::runs(conn)?;
    let failed = runs.day == today && runs.error.is_some();
    Ok(failed || daily::last_plan(conn)?.is_none_or(|last| last.day == today))
}

// --- beside the ordinary briefing ---

/// How the day's plan stands, for the briefing that shows it or stands in for it.
pub(super) struct Standing {
    /// There is a plan, so the days have been planned since the user asked for the first.
    pub started: bool,
    /// Today's plan, if there is one.
    pub plan: Option<ShownPlan>,
    /// Why there is none, for under the briefing that shows instead.
    pub note: Option<String>,
    /// The ordinary briefing isn't wanted by itself: today's plan is there, or PM is about to make it.
    pub stands_down: bool,
}

const NOTHING_YET: Standing = Standing {
    started: false,
    plan: None,
    note: None,
    stands_down: false,
};

pub(super) fn standing(conn: &Connection, device: &str, now: DateTime<Utc>) -> Result<Standing> {
    if !Switches::read(conn, device)?.on {
        return Ok(NOTHING_YET);
    }
    let Some(last) = daily::last_plan(conn)? else {
        return Ok(NOTHING_YET);
    };
    let today = today(conn, now)?;
    let runs = daily::runs(conn)?;
    let failed = runs.error.filter(|_| runs.day == today);
    let current = last.day == today;
    Ok(Standing {
        started: true,
        stands_down: current || failed.is_none(),
        note: failed
            .filter(|_| !current)
            .map(|why| format!("The assistant couldn't make today's plan. {why}")),
        plan: if current {
            Some(shown(conn, &last, &today, now)?)
        } else {
            None
        },
    })
}

// --- how far a run is ---

/// Told to every window at each step of a run, with a [`Planning`], and with nothing once it is over.
const PLANNING_EVENT: &str = "briefing://planning";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanningStep {
    /// PM reads what there is in it.
    Reading,
    /// The first look goes through the projects, one request each.
    Project,
    /// The model writes the plan.
    Writing,
}

/// Where a run is. A model doesn't say how far it is, so the bar goes by how long the last plan took.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Planning {
    pub step: PlanningStep,
    /// Which of the first look's projects, from 1, and how many there are. Both 0 where it reads none.
    pub number: usize,
    pub of: usize,
    pub project: Option<String>,
    /// When this step began.
    pub since: String,
    pub usual_seconds: Option<u32>,
}

fn held(state: &AppState) -> std::sync::MutexGuard<'_, Option<Planning>> {
    state
        .planning
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Where the run under way is, if there is one.
pub(super) fn planning(state: &AppState) -> Option<Planning> {
    held(state).clone()
}

/// Says where the run is. Over when it is dropped, however the run ended.
struct Telling<'a> {
    app: &'a AppHandle,
    of: usize,
    usual_seconds: Option<u32>,
}

impl<'a> Telling<'a> {
    fn begin(app: &'a AppHandle, usual_seconds: Option<u32>) -> Self {
        let telling = Self {
            app,
            of: 0,
            usual_seconds,
        };
        telling.at(PlanningStep::Reading, 0, None);
        telling
    }

    fn at(&self, step: PlanningStep, number: usize, project: Option<&str>) {
        self.tell(Some(Planning {
            step,
            number,
            of: self.of,
            project: project.map(str::to_owned),
            since: Utc::now().to_rfc3339(),
            usual_seconds: self.usual_seconds,
        }));
    }

    fn tell(&self, now: Option<Planning>) {
        *held(&self.app.state::<AppState>()) = now.clone();
        let _ = self.app.emit(PLANNING_EVENT, now);
    }
}

impl Drop for Telling<'_> {
    fn drop(&mut self) {
        self.tell(None);
    }
}

// --- a run ---

/// What one run reads before it asks anything.
struct Prepared {
    today: String,
    month: String,
    now: DateTime<Utc>,
    last: Option<Stored>,
    choices: Choices,
    fingerprint: String,
    gathering: Gathering,
    /// What the line of the day can be picked from; empty when it was picked already.
    lines: Vec<pick::Line>,
}

fn prepare(conn: &Connection, device: &str, models: &[String], room: Room) -> Result<Prepared> {
    let switches = Switches::read(conn, device)?;
    if !switches.on {
        return Err(Error::Other(OFF.into()));
    }
    let now = Utc::now();
    let last = daily::last_plan(conn)?;
    let ask = Ask {
        mode: if last.is_some() {
            Mode::WhatChanged
        } else {
            Mode::Everything
        },
        now,
        zone: resolve_zone(conn),
        since: last.as_ref().map(|l| l.made_at.0),
        contacts: switches.contacts,
        room,
    };
    let day = plan_date(conn, now)?;
    let lines = if pick::is_made(conn, now, day)? {
        Vec::new()
    } else {
        pick::shortlist(conn, now, day)?
    };
    let fingerprint = gather::fingerprint(conn, &ask, models)?;
    let mut gathering = gather::read(conn, &ask)?;
    // After the fingerprint: to put something away is no reason to plan the day again.
    let away = daily::put_away_section(&daily::put_away(conn, now)?);
    gathering.sections.extend(away);
    Ok(Prepared {
        today: day.to_string(),
        month: current_month(conn, now),
        now,
        choices: daily::choices(conn)?,
        fingerprint,
        gathering,
        last,
        lines,
    })
}

impl Prepared {
    /// The first look's requests, one for each project there is something to say about.
    fn projects(&self, room: Room) -> Vec<Part> {
        if self.last.is_some() {
            return Vec::new();
        }
        let parts = self.gathering.parts(Mode::Everything, room);
        let with_more_than_itself = |p: &Part| {
            p.project.is_some() && p.sections.iter().map(|s| s.lines.len()).sum::<usize>() > 1
        };
        let each = parts.into_iter().filter(with_more_than_itself);
        each.take(PROJECTS_MOST).collect()
    }

    fn day(&self, room: Room) -> Part {
        bundle::what_changed(&self.gathering.opening, &self.gathering.sections, room)
    }

    /// The last request, with the lines to pick from where there are some and room for them.
    fn last_ask(&self, room: Room) -> LastAsk {
        let written = (!self.lines.is_empty()).then(|| pick::written(&self.lines));
        let beside = written
            .as_ref()
            .and_then(|lines| room.beside(report::pick_tokens(lines)));
        let part = self.day(beside.unwrap_or(room));
        let lines = written.filter(|_| beside.is_some());
        LastAsk {
            messages: report::ask_for_the_day(&part.text, lines.as_deref()),
            with_pick: lines.is_some(),
            part,
        }
    }
}

struct LastAsk {
    messages: Vec<ChatMessage>,
    with_pick: bool,
    part: Part,
}

/// The size of a request, as a price is worked out from it.
fn size(messages: &[ChatMessage]) -> i64 {
    messages
        .iter()
        .map(|m| crate::context_budget::est_tokens(&m.content))
        .sum()
}

/// The sizes of a run's requests, the plan's own last.
fn sizes(p: &Prepared, room: Room) -> Vec<i64> {
    let projects = p.projects(room);
    let first = projects.iter().map(|p| report::ask_for_a_project(&p.text));
    first
        .chain([p.last_ask(room).messages])
        .map(|m| size(&m))
        .collect()
}

/// A request that was answered.
struct Answer {
    text: std::result::Result<String, String>,
    model: String,
    local: bool,
    cost: Option<f64>,
}

/// Send one request, and write down what it cost whatever came back.
async fn send(
    app: &AppHandle,
    plan: &Plan,
    messages: &[ChatMessage],
    shape: &ReplyShape,
    month: &str,
) -> Result<Answer> {
    let state = app.state::<AppState>();
    // Read before the store is taken: it is a file.
    let device = crate::location::commands::this_device(app)?;
    {
        let conn = state.conn()?;
        if !Switches::read(&conn, &device)?.on {
            return Err(Error::Other(OFF.into()));
        }
    }
    let LlmOutcome { completion, meta } =
        llm_gateway::complete(app, plan, messages, false, Some(shape)).await?;
    let model = completion
        .model
        .clone()
        .unwrap_or_else(|| plan.primary_model_id().to_owned());
    let cost = {
        let conn = state.conn()?;
        log_usage(&conn, "background", Some(&model), &completion.usage, &meta);
        let cost = daily::cost_of(&conn, &completion.usage, &meta, &model);
        daily::add_spent(&conn, month, cost)?;
        cost
    };
    let text = match completion.usable_text() {
        Some(text) => Ok(text.to_owned()),
        None => Err(format!(
            "The plan can't be used: {}.",
            completion.unusable_reason().unwrap_or("it came back empty")
        )),
    };
    Ok(Answer {
        text,
        model,
        local: meta.provider == Provider::Local,
        cost,
    })
}

fn room_for(app: &AppHandle, plan: &Plan) -> Room {
    Room::for_ceiling(llm_gateway::prompt_ceiling_for(app, plan))
}

fn the_plan(app: &AppHandle) -> Result<Plan> {
    llm_gateway::resolve_plan(app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Assistant)))
}

/// Make today's plan and keep it. An `Err` leaves the last one as it was.
async fn run_now(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let device = crate::location::commands::this_device(app)?;
    let usual = daily::runs(&*state.conn()?)?.took_seconds;
    let mut telling = Telling::begin(app, usual);
    let plan = the_plan(app)?;
    let room = room_for(app, &plan);
    let (mut p, projects) = {
        let conn = state.conn()?;
        let p = prepare(&conn, &device, plan.models(), room)?;
        if let Some(mut same) = p.last.clone().filter(|l| l.fingerprint == p.fingerprint) {
            // Nothing is different, so the plan still holds, for today too.
            same.day.clone_from(&p.today);
            same.checked_at = Some(At(p.now));
            return daily::keep_plan(&conn, &same);
        }
        if p.day(room).refs.is_empty() {
            return Err(Error::Other(
                "There is nothing in PM to plan with yet.".into(),
            ));
        }
        let sizes = sizes(&p, room);
        let largest = sizes.iter().copied().max().unwrap_or(0);
        let estimate = daily::estimate(daily::rate(&conn, &plan, largest), &sizes);
        let spent = daily::spent(&conn, &p.month)?;
        if let Some(why) = daily::over_limit(p.choices.limit_usd, &spent, estimate) {
            return Err(Error::Other(why));
        }
        let projects = p.projects(room);
        (p, projects)
    };

    let mut cost = Some(0.0);
    let mut add = |of: Option<f64>| cost = cost.zip(of).map(|(a, b)| a + b);
    let mut notes = Vec::new();
    telling.of = projects.len();
    for (i, part) in projects.iter().enumerate() {
        telling.at(PlanningStep::Project, i + 1, part.project.as_deref());
        let ask = report::ask_for_a_project(&part.text);
        let answer = send(app, &plan, &ask, &report::project_shape(), &p.month).await?;
        add(answer.cost);
        // A note that can't be read is no reason to stop: the project's lines go in the last request too.
        if let (Ok(text), Some(name)) = (&answer.text, &part.project) {
            notes.extend(report::read_notes(text, name, &part.refs));
        }
    }
    if !notes.is_empty() {
        p.gathering.sections.insert(0, report::notes_section(notes));
    }

    let LastAsk {
        messages,
        with_pick,
        part,
    } = p.last_ask(room);
    let shape = report::day_shape(with_pick);
    telling.at(PlanningStep::Writing, projects.len(), None);
    let began = std::time::Instant::now();
    let answer = send(app, &plan, &messages, &shape, &p.month).await?;
    let took = u32::try_from(began.elapsed().as_secs().max(1)).unwrap_or(u32::MAX);
    add(answer.cost);
    let text = answer.text.map_err(Error::Other)?;
    // Nothing waits from here on, so the store is held to the end.
    let conn = state.conn()?;
    daily::note_took(&conn, took)?;
    let zone = resolve_zone(&conn);
    let date = p.now.with_timezone(&zone).date_naive();
    let (lists, drafts) = report::read(&text, &part.refs, date)?;
    daily::keep_plan(
        &conn,
        &Stored {
            day: p.today.clone(),
            made_at: At(p.now),
            checked_at: None,
            model: answer.model.clone(),
            local: answer.local,
            cost_usd: cost,
            fingerprint: p.fingerprint,
            lists,
        },
    )?;
    let now = Now {
        today: date.to_string(),
        zone,
    };
    // The plan is good without them, and without a line for the top of Focus.
    if let Err(e) = suggest(&conn, drafts, &now, &answer.model) {
        eprintln!("the plan's suggested changes were not kept: {e}");
    }
    if with_pick {
        let named = report::read_pick(&text);
        let day = plan_date(&conn, p.now)?;
        let picked = pick::from_the_plan(&conn, p.now, zone, day, &p.lines, named.as_deref());
        if let Err(e) = picked {
            eprintln!("the line of the day was not kept: {e}");
        }
    }
    Ok(())
}

/// Put what the plan would change before the user, in place of what still waited from the last one. A plan
/// is never the user's own words, so whatever they chose for small changes, each of these asks (I-46).
fn suggest(conn: &Connection, drafts: Vec<Draft>, now: &Now, model: &str) -> Result<Proposed> {
    let origin = Origin::of(From::Report);
    changes::propose(
        conn,
        origin,
        "The daily plan",
        drafts,
        Small::Ask,
        now,
        Some(model),
    )
}

/// One run at a time, with the ordinary briefing's. Someone who asked while another run was under way gets
/// what that one made.
async fn run_in_turn(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let made_at = || -> Result<Option<DateTime<Utc>>> {
        let conn = state.conn()?;
        Ok(daily::last_plan(&conn)?.map(|l| l.made_at.0))
    };
    let _turn = match state.briefing_refresh.try_lock() {
        Ok(turn) => turn,
        Err(_) => {
            let before = made_at()?;
            let turn = state.briefing_refresh.lock().await;
            if made_at()? != before {
                return Ok(());
            }
            turn
        }
    };
    {
        let conn = state.conn()?;
        let now = Utc::now();
        daily::begin_run(&conn, &today(&conn, now)?, now)?;
    }
    let done = run_now(app).await;
    {
        let conn = state.conn()?;
        daily::end_run(&conn, done.as_ref().err().map(ToString::to_string))?;
    }
    done
}

/// Make the day's plan now, and tell every window.
pub(super) async fn run(app: &AppHandle) -> Result<()> {
    app.state::<AppState>()
        .in_one_vault(run_in_turn(app))
        .await?;
    let _ = app.emit(BRIEFING_UPDATED_EVENT, ());
    let _ = app.emit(ASSISTANT_CHANGED, ());
    crate::mods::focus::announce_changed(app);
    Ok(())
}

/// The schedule's: a plan if one is due, and nothing otherwise. A failure is kept for the page to say.
pub(crate) async fn plan_the_day_if_due(app: &AppHandle) {
    let due = || -> Result<bool> {
        let state = app.state::<AppState>();
        if state.sync_active() {
            return Ok(false);
        }
        let device = crate::location::commands::this_device(app)?;
        let conn = state.conn()?;
        if !Switches::read(&conn, &device)?.on {
            return Ok(false);
        }
        let now = Utc::now();
        let last = daily::last_plan(&conn)?;
        let runs = daily::runs(&conn)?;
        Ok(daily::is_due(
            &today(&conn, now)?,
            now,
            last.as_ref(),
            &runs,
        ))
    };
    if !due().unwrap_or(false) || llm_gateway::own_work_waits(app, Role::Assistant) {
        return;
    }
    if let Err(e) = run(app).await {
        eprintln!("the day's plan was not made: {e}");
    }
}

// --- the page's commands ---

fn state_of(app: &AppHandle) -> Result<PlanState> {
    let device = crate::location::commands::this_device(app)?;
    // Both ask the keychain or the runtime, so before the store is taken.
    let plan = llm_gateway::resolve_plan(app, Role::Assistant)
        .ok()
        .flatten();
    let room = plan.as_ref().map(|plan| room_for(app, plan));
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let now = Utc::now();
    let on = Switches::read(&conn, &device)?.on;
    let choices = daily::choices(&conn)?;
    let spent = daily::spent(&conn, &current_month(&conn, now))?;
    let estimate = match plan.as_ref().zip(room).filter(|_| on) {
        Some((plan, room)) => {
            let sizes = sizes(&prepare(&conn, &device, plan.models(), room)?, room);
            let largest = sizes.iter().copied().max().unwrap_or(0);
            let rate = daily::rate(&conn, plan, largest);
            Some(Estimate {
                model: plan.primary_model_id().to_owned(),
                local: rate == daily::Rate::Free,
                usd: daily::estimate(rate, &sizes),
                requests: sizes.len(),
            })
        }
        None => None,
    };
    let last = daily::last_plan(&conn)?;
    let today = today(&conn, now)?;
    Ok(PlanState {
        hour: choices.hour,
        limit_usd: choices.limit_usd,
        mail: choices.mail,
        spent_usd: spent.usd,
        unpriced: spent.unpriced,
        estimate,
        plan: last
            .map(|last| shown(&conn, &last, &today, now))
            .transpose()?,
        error: daily::runs(&conn)?.error,
    })
}

async fn answer(app: AppHandle) -> Result<PlanState> {
    crate::blocking::spawn_blocking_result("the assistant", move || state_of(&app)).await
}

/// The day's plan, its settings, and what one costs.
#[tauri::command]
pub async fn assistant_plan(window: tauri::Window) -> Result<PlanState> {
    require_main_window(&window)?;
    answer(window.app_handle().clone()).await
}

/// Set the hour a day begins at, the monthly limit in dollars (`None` for none), and whether mail is in it.
#[tauri::command]
pub async fn set_assistant_plan(
    window: tauri::Window,
    hour: u32,
    limit_usd: Option<f64>,
    mail: bool,
) -> Result<PlanState> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let choices = Choices {
            hour,
            limit_usd,
            mail,
        };
        daily::set_choices(&conn, choices)?;
    }
    // The mail stands under today's briefing in every window.
    let _ = app.emit(BRIEFING_UPDATED_EVENT, ());
    answer(app).await
}

/// "Plan my day" and "Plan again".
#[tauri::command]
pub async fn plan_the_day(window: tauri::Window) -> Result<PlanState> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    run(&app).await?;
    answer(app).await
}

/// The × beside a point under "Worth knowing" or "Only you can say", and its Undo (`away` false). In the main
/// window and the small one. No model is asked.
#[tauri::command]
pub async fn put_plan_point_away(window: tauri::Window, key: String, away: bool) -> Result<()> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    crate::blocking::spawn_blocking_result("the plan", move || {
        {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            if away {
                daily::put_point_away(&conn, &key, Utc::now())?;
            } else {
                daily::bring_point_back(&conn, &key, Utc::now())?;
            }
        }
        let _ = app.emit(BRIEFING_UPDATED_EVENT, ());
        Ok(())
    })
    .await
}

/// Developer mode: the same bundle to the assistant's model and to `entry`, one after the other. Neither
/// answer is kept, but both cost what they cost.
#[tauri::command]
pub async fn compare_day_plans(window: tauri::Window, entry: EntryRef) -> Result<Vec<Compared>> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    app.state::<AppState>()
        .in_one_vault(compare(&app, &entry))
        .await
}

async fn compare(app: &AppHandle, entry: &EntryRef) -> Result<Vec<Compared>> {
    let state = app.state::<AppState>();
    let device = crate::location::commands::this_device(app)?;
    let mine = the_plan(app)?;
    let other: Plan = llm_gateway::plan_for_entry(app, Role::Assistant, entry)?.into();
    let room = room_for(app, &mine).min(room_for(app, &other));
    let (part, month) = {
        let conn = state.conn()?;
        let p = prepare(&conn, &device, mine.models(), room)?;
        let part = p.day(room);
        let prompt = [size(&report::ask_for_the_day(&part.text, None))];
        let each = [&mine, &other]
            .map(|plan| daily::estimate(daily::rate(&conn, plan, prompt[0]), &prompt));
        let both = each.into_iter().sum::<Option<f64>>();
        let spent = daily::spent(&conn, &p.month)?;
        if let Some(why) = daily::over_limit(p.choices.limit_usd, &spent, both) {
            return Err(Error::Other(why));
        }
        (part, p.month)
    };
    let ask = report::ask_for_the_day(&part.text, None);
    let mut out = Vec::new();
    for plan in [&mine, &other] {
        let start = std::time::Instant::now();
        let sent = send(app, plan, &ask, &report::day_shape(false), &month).await;
        let seconds = start.elapsed().as_secs_f64();
        let conn = state.conn()?;
        out.push(match sent {
            Ok(answer) => {
                let read = answer
                    .text
                    .map_err(Error::Other)
                    .and_then(|text| report::read(&text, &part.refs, Utc::now().date_naive()))
                    .and_then(|(lists, _)| shown_lists(&conn, &lists, Utc::now()));
                Compared {
                    model: answer.model,
                    local: answer.local,
                    seconds,
                    cost_usd: answer.cost,
                    error: read.as_ref().err().map(ToString::to_string),
                    lists: read.ok(),
                }
            }
            Err(e) => Compared {
                model: plan.primary_model_id().to_owned(),
                local: matches!(daily::start_of(plan), daily::Start::Local),
                seconds,
                cost_usd: None,
                lists: None,
                error: Some(e.to_string()),
            },
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::daily::At;
    use crate::assistant::report::About;
    use crate::location::opt_in::ASSISTANT;

    const ME: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn a_store() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        (dir, state)
    }

    fn now() -> DateTime<Utc> {
        "2026-12-29T12:00:00Z".parse().unwrap()
    }

    fn keep(conn: &Connection, day: &str) {
        let row = Row {
            key: "k".into(),
            text: "Send the budget".into(),
            why: None,
            finding: None,
            check: false,
            about: vec![About {
                target: crate::assistant::cite::Target::Task { id: 1 },
                label: "Send the budget".into(),
            }],
        };
        daily::keep_plan(
            conn,
            &Stored {
                day: day.into(),
                made_at: At(now()),
                checked_at: None,
                model: "m".into(),
                local: true,
                cost_usd: Some(0.0),
                fingerprint: "f".into(),
                lists: Lists {
                    focus: vec![row],
                    ..Lists::default()
                },
            },
        )
        .unwrap();
    }

    fn stands(conn: &Connection) -> Standing {
        standing(conn, ME, now()).unwrap()
    }

    /// The four ways a day can be: the assistant off, no plan ever asked for, today's plan there, and a
    /// plan that couldn't be made. Only the last two change what the ordinary briefing does.
    #[test]
    fn the_briefing_stands_down_only_for_a_plan() {
        let (_dir, state) = a_store();
        let conn = state.conn().unwrap();
        keep(&conn, "2026-12-29");
        let off = stands(&conn);
        assert!(!off.started && off.plan.is_none() && !off.stands_down);

        ASSISTANT.switch(&conn, ME, true).unwrap();
        let there = stands(&conn);
        assert!(there.started && there.stands_down && there.note.is_none());
        let plan = there.plan.unwrap();
        // Its task doesn't exist, so it is over.
        assert!(plan.current && plan.lists.focus[0].over);
        assert_eq!(plan.lists.focus[0].about[0].href, "#pm-open/task/1");

        // Yesterday's: PM is about to make a new one, so the briefing waits for it.
        keep(&conn, "2026-12-28");
        let due = stands(&conn);
        assert!(due.started && due.plan.is_none() && due.stands_down);

        daily::begin_run(&conn, "2026-12-29", now()).unwrap();
        daily::end_run(&conn, Some("No answer.".into())).unwrap();
        let failed = stands(&conn);
        assert!(!failed.stands_down && failed.plan.is_none());
        assert!(failed.note.unwrap().ends_with("No answer."));
    }

    #[test]
    fn before_the_first_plan_the_briefing_goes_on_as_ever() {
        let (_dir, state) = a_store();
        let conn = state.conn().unwrap();
        ASSISTANT.switch(&conn, ME, true).unwrap();
        let first = stands(&conn);
        assert!(!first.started && !first.stands_down && first.note.is_none());
    }

    /// A first look asks about each project there is something to say about, then for the day. After that
    /// a day is one request, and one with the same facts none.
    #[test]
    fn a_first_look_is_one_request_a_project_and_then_one_for_the_day() {
        let (_dir, state) = a_store();
        let conn = state.conn().unwrap();
        conn.execute_batch(
            "INSERT INTO projects(name) VALUES ('Harbour'), ('Thesis'), ('Empty');
             INSERT INTO tasks(title, project_name) VALUES ('a', 'Harbour'), ('b', 'Thesis');",
        )
        .unwrap();
        let room = Room::for_window(None);
        let models = ["m".to_owned()];
        assert!(prepare(&conn, ME, &models, room).is_err(), "it is off");
        ASSISTANT.switch(&conn, ME, true).unwrap();

        let first = prepare(&conn, ME, &models, room).unwrap();
        let mut projects: Vec<_> = first
            .projects(room)
            .into_iter()
            .filter_map(|p| p.project)
            .collect();
        projects.sort();
        assert_eq!(projects, ["Harbour", "Thesis"]);
        assert_eq!(sizes(&first, room).len(), 3);
        assert!(!first.day(room).refs.is_empty());

        keep(&conn, "2026-12-28");
        let next = prepare(&conn, ME, &models, room).unwrap();
        assert_eq!(sizes(&next, room).len(), 1);
        assert_eq!(next.fingerprint, first.fingerprint);
        let day = next.day(room);
        assert!(day.text.contains("The last look was at"), "{}", day.text);
    }

    /// What a plan suggests waits, whatever the user chose for small changes, and the next plan's takes its
    /// place, also when it suggests nothing.
    #[test]
    fn a_plans_changes_wait_until_the_next_plan() {
        let (_dir, state) = a_store();
        let conn = state.conn().unwrap();
        conn.execute("INSERT INTO tasks(title) VALUES ('Order seeds')", [])
            .unwrap();
        ASSISTANT.switch(&conn, ME, true).unwrap();
        let now = Now {
            today: "2026-12-29".into(),
            zone: chrono_tz::UTC,
        };
        let refs = [crate::assistant::cite::Cited {
            id: "T1".into(),
            target: crate::assistant::cite::Target::Task { id: 1 },
            label: "Order seeds".into(),
        }];
        let reply = r#"{"focus":[{"about":["T1"],"action":"Order seeds","why":""}],
            "changes":[{"about":["T1"],"kind":"plan","date":"2026-12-30","why":"Today is full."}]}"#;
        let (_, drafts) = report::read(reply, &refs, "2026-12-29".parse().unwrap()).unwrap();
        let told = suggest(&conn, drafts, &now, "made-up").unwrap();
        assert!(told.entries[0].state == "proposed" && !told.offer);
        let waits = changes::waiting(&conn).unwrap();
        assert_eq!(waits[0].reason, "Today is full.");
        assert!(crate::tasks::stored(&conn, 1)
            .unwrap()
            .unwrap()
            .fields()
            .do_start
            .is_none());
        let _ = suggest(&conn, Vec::new(), &now, "made-up").unwrap();
        assert!(changes::waiting(&conn).unwrap().is_empty());
    }
}
