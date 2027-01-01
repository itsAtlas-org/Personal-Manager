// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A change asked for in the Focus box (#1446): [`crate::assistant::orders`] says what a line asks for, and
//! this asks the assistant's model and hands the drafts to [`changes::propose`], which shows them, or makes a
//! small one at once where the person said so. What the page shows then is `assistant_changes.rs`'s.

use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::assistant::changes::{self, Change, Draft, From, Now, Origin, Proposed};
use crate::assistant::events::{self, At};
use crate::assistant::focus;
use crate::assistant::memories;
use crate::assistant::orders::{self, Asked, Before, Outcome};
use crate::assistant::{Small, Switches};
use crate::blocking::spawn_blocking_result;
use crate::calendar::CalendarEvent;
use crate::error::{Error, Result};
use crate::llm_gateway::{self, LlmOutcome, Role};
use crate::milestones::ops::Aftermath;
use crate::openrouter::ChatMessage;
use crate::own_record::asked::{self, Step};
use crate::preferences::DraftPreference;
use crate::reply_shape::ReplyShape;
use crate::{clock, flags, AppState};

use super::assistant_changes::{require_changes_window, require_on, write, ASSISTANT_CHANGED};
use super::assistant_focus::before_it;
use super::shared::resolve_zone;
use super::spend::log_usage;

/// What came of a line that asks for a change.
#[derive(Serialize)]
#[serde(tag = "result", rename_all = "snake_case")]
pub enum Ordered {
    /// Waiting for a yes, or made already.
    Proposed { proposed: Proposed },
    /// The line fits several things. The person picks one ([`pick_focus_change`]).
    Which { options: Vec<Pick> },
    /// A new event, for the Calendar tab's own form. Nothing is saved before the person does that there.
    NewEvent { title: String, at: At },
    /// An event at another time, or each the line may mean. The Calendar tab moves it after the person's yes.
    MoveEvent { events: Vec<CalendarEvent>, at: At },
    /// Nothing was changed, and why.
    Nothing { why: String },
}

impl Ordered {
    /// In one line, with the data that a wrong one is found by.
    fn in_words(&self) -> String {
        match self {
            Ordered::Proposed { proposed } => {
                let each = proposed
                    .entries
                    .iter()
                    .map(|e| format!("{} ({}): {}", e.about, e.state, asked::as_data(&e.change)));
                each.collect::<Vec<_>>().join("; ")
            }
            Ordered::Which { options } => {
                let each = options.iter().map(|o| o.label.as_str());
                format!("to pick from: {}", each.collect::<Vec<_>>().join("; "))
            }
            Ordered::NewEvent { title, at } => {
                format!("a new event \"{title}\": {}", asked::as_data(at))
            }
            Ordered::MoveEvent { events, at } => {
                let each = events
                    .iter()
                    .map(|e| format!("\"{}\" at {}", e.summary, e.start));
                format!(
                    "to move {} to {}",
                    each.collect::<Vec<_>>().join(" or "),
                    asked::as_data(at)
                )
            }
            Ordered::Nothing { why } => format!("nothing: {why}"),
        }
    }
}

#[derive(Serialize)]
pub struct Pick {
    pub label: String,
    pub draft: Draft,
}

/// Turn one line into changes. `flag` is a reminder the router found done, which needs no model
/// where the line has its words.
#[tauri::command]
pub async fn change_from_focus(
    window: tauri::Window,
    text: String,
    flag: Option<i64>,
) -> Result<Ordered> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let typed = focus::typed(&text)?;
    let state = app.state::<AppState>();
    state.mark_user_activity();
    let ordered = state
        .in_one_vault(Box::pin(order(&app, typed.clone(), flag)))
        .await;
    log_what_came(&app, &typed, &ordered);
    ordered
}

/// What else a line in the Focus box would change: PM is to remember `draft`, or the reminder `flag` is done. The router
/// found it, which the box has with the assistant off too, so this doesn't need it on either. A reminder is asked
/// about like any change (#1713). Something new about the person is kept at once and shown as saved, unless it goes
/// against what PM keeps or was said `aloud` ([`memories::said_in_focus`]).
#[tauri::command]
pub async fn ask_about_focus_line(
    window: tauri::Window,
    text: String,
    draft: Option<DraftPreference>,
    flag: Option<i64>,
    aloud: bool,
) -> Result<Ordered> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let typed = focus::typed(&text)?;
    let state = app.state::<AppState>();
    let asked = ask_about(window, &app, typed.clone(), draft, flag, aloud);
    let ordered = state.in_one_vault(Box::pin(asked)).await.map(ordered);
    log_what_came(&app, &typed, &ordered);
    ordered
}

async fn ask_about(
    window: tauri::Window,
    app: &AppHandle,
    said: String,
    draft: Option<DraftPreference>,
    flag: Option<i64>,
    aloud: bool,
) -> Result<Proposed> {
    let old = match &draft {
        Some(draft) => goes_against(app, draft).await,
        None => Ok(None),
    };
    write(window, move |conn, _, now| {
        if let Some(draft) = &draft {
            let kept = memories::said_in_focus(conn, &said, draft, old, aloud, now)?;
            return Ok((kept, Aftermath::default()));
        }
        let change = flag.map(|id| Change::ResolveFlag { id });
        let drafts = change.map(memories::plain).into_iter().collect();
        let origin = Origin::of(From::Focus);
        let proposed = changes::propose(conn, origin, &said, drafts, Small::Ask, now, None)?;
        Ok((proposed, Aftermath::default()))
    })
    .await
}

/// What PM keeps that the line goes against, as the assistant's own model sees it: what was typed here is for no other.
async fn goes_against(app: &AppHandle, draft: &DraftPreference) -> Result<Option<i64>> {
    let plan = llm_gateway::resolve_plan(app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Assistant)))?
        .while_somebody_waits();
    let found = std::slice::from_ref(draft);
    let old = crate::chat_prefs::go_against(app, &plan, found, "background").await?;
    Ok(old.into_iter().next().flatten())
}

/// The person picked which one they meant.
#[tauri::command]
pub async fn pick_focus_change(
    window: tauri::Window,
    text: String,
    draft: Draft,
) -> Result<Ordered> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let typed = focus::typed(&text)?;
    let plain = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        !focus::leans(&typed, clock::today_in_at(resolve_zone(&conn), Utc::now()))
    };
    asked::step_in(&app, &typed, Step::Picked, &asked::as_data(&draft.change));
    let ordered = propose(&app, typed.clone(), vec![draft], plain, None).await;
    log_what_came(&app, &typed, &ordered);
    ordered
}

/// What the person is about to see, for the assistant's log.
fn log_what_came(app: &AppHandle, typed: &str, ordered: &Result<Ordered>) {
    if let Ok(ordered) = ordered {
        asked::step_in(app, typed, Step::Suggested, &ordered.in_words());
    }
    asked::ended(app, typed, ordered);
}

async fn order(app: &AppHandle, typed: String, flag: Option<i64>) -> Result<Ordered> {
    let flag = match flag {
        Some(id) => {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            let zone = resolve_zone(&conn);
            let all = flags::describe_active(&conn, &clock::today_sql_in(zone), zone)?;
            let label = all.iter().find(|f| f.id == id).map(|f| f.label.as_str());
            match label {
                Some(l) if orders::means_reminder(&conn, &typed, l, Utc::now(), zone)? => Some(id),
                _ => None,
            }
        }
        None => None,
    };
    if let Some(id) = flag {
        let draft = Draft {
            change: Change::ResolveFlag { id },
            reason: String::new(),
            based_on: Vec::new(),
        };
        return propose(app, typed, vec![draft], true, None).await;
    }
    // It leaves this function only as something to show: no calendar is changed from here (I-22).
    if events::plainly_calendar(&typed) {
        return for_the_calendar(app, typed).await;
    }
    let asked = {
        let typed = typed.clone();
        read(app, move |conn, now, zone| {
            Asked::read(conn, &typed, before(conn)?, now, zone)
        })
        .await?
    };
    let reply = ask(app, &typed, &asked.messages(), &orders::shape()).await?;
    let reply = reply.ok_or_else(unusable)?;
    match asked.outcome(&reply.text).ok_or_else(unusable)? {
        Outcome::Changes(drafts) => {
            propose(app, typed, drafts, asked.plain(), Some(reply.model)).await
        }
        Outcome::Which(options) => Ok(Ordered::Which {
            options: options
                .into_iter()
                .map(|(label, draft)| Pick { label, draft })
                .collect(),
        }),
        Outcome::Calendar => for_the_calendar(app, typed).await,
        Outcome::Nothing => Ok(Ordered::Nothing {
            why: "PM didn't find what to change. Name the task or milestone as it is called in PM."
                .into(),
        }),
    }
}

/// A line about the calendar: what it asks for, to be shown.
async fn for_the_calendar(app: &AppHandle, typed: String) -> Result<Ordered> {
    let asked = {
        let typed = typed.clone();
        read(app, move |conn, now, zone| {
            events::Asked::read(conn, &typed, now, zone)
        })
        .await?
    };
    let reply = ask(app, &typed, &asked.messages(), &events::shape()).await?;
    let nothing = |why: &str| Ordered::Nothing { why: why.into() };
    Ok(
        match reply.and_then(|said| asked.outcome(&said.text)).ok_or_else(unusable)? {
            events::Outcome::New { title, at } => Ordered::NewEvent { title, at },
            events::Outcome::Move { events, at } => Ordered::MoveEvent { events, at },
            events::Outcome::Other => nothing(
                "From this box PM can add an event or move one. For anything else, open it in the Calendar.",
            ),
            events::Outcome::Nothing => nothing(
                "PM didn't find which event you mean, or when. Name it as it is called in your calendar, with the new \
                 day or time.",
            ),
        },
    )
}

/// Read the vault for a line, off the main thread.
async fn read<T: Send + 'static>(
    app: &AppHandle,
    find: impl FnOnce(&Connection, DateTime<Utc>, Tz) -> Result<T> + Send + 'static,
) -> Result<T> {
    let device = crate::location::commands::this_device(app)?;
    let app = app.clone();
    spawn_blocking_result("the Focus box", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        require_on(Switches::read(&conn, &device)?)?;
        find(&conn, Utc::now(), resolve_zone(&conn))
    })
    .await
}

/// A reply, and the model that gave it.
struct Said {
    text: String,
    model: String,
}

/// Ask the assistant's model. `None` where the reply stopped halfway: it may have left out the half that
/// matters.
async fn ask(
    app: &AppHandle,
    typed: &str,
    messages: &[ChatMessage],
    shape: &ReplyShape,
) -> Result<Option<Said>> {
    let plan = llm_gateway::resolve_plan(app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Assistant)))?
        .while_somebody_waits();
    let LlmOutcome { completion, meta } =
        llm_gateway::complete(app, &plan, messages, false, Some(shape)).await?;
    let model = completion
        .model
        .as_deref()
        .unwrap_or(plan.primary_model_id());
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    log_usage(&conn, "background", Some(model), &completion.usage, &meta);
    asked::step(&conn, typed, Step::Reply, &completion.text);
    Ok(completion.usable_text().map(|text| Said {
        text: text.to_owned(),
        model: model.to_owned(),
    }))
}

fn unusable() -> Error {
    Error::Other("The assistant's reply can't be used, so nothing was changed. Try again.".into())
}

/// What the line may go on from: the last change asked for here, or the last answer, whichever came later.
fn before(conn: &Connection) -> Result<Option<Before>> {
    let answered = before_it(conn)?;
    let changed = orders::before(conn, Utc::now())?.filter(|b| b.is_later_than(answered.as_ref()));
    Ok(changed.or_else(|| answered.as_ref().map(Before::answered)))
}

/// The line the last change here was asked with, where that came after `answered`: for the router.
pub(super) fn last_order(
    conn: &Connection,
    answered: Option<&focus::Exchange>,
) -> Result<Option<String>> {
    let last = orders::before(conn, Utc::now())?;
    Ok(last.filter(|b| b.is_later_than(answered)).map(|b| b.said))
}

async fn propose(
    app: &AppHandle,
    typed: String,
    drafts: Vec<Draft>,
    plain: bool,
    model: Option<String>,
) -> Result<Ordered> {
    let device = crate::location::commands::this_device(app)?;
    let mut proposed = {
        let app = app.clone();
        spawn_blocking_result("the assistant", move || {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            let switches = Switches::read(&conn, &device)?;
            require_on(switches)?;
            let zone = resolve_zone(&conn);
            let now = Now {
                today: clock::today_sql_in(zone),
                zone,
            };
            let choice = if plain { switches.small } else { Small::Ask };
            let origin = Origin::of(From::Focus);
            changes::propose(
                &conn,
                origin,
                &typed,
                drafts,
                choice,
                &now,
                model.as_deref(),
            )
        })
        .await?
    };
    std::mem::take(&mut proposed.after).finish(&app.state::<AppState>(), app);
    let _ = app.emit(ASSISTANT_CHANGED, ());
    Ok(ordered(proposed))
}

fn ordered(proposed: Proposed) -> Ordered {
    if proposed.entries.is_empty() {
        Ordered::Nothing {
            why: "It is like that already, or it can't be done. Nothing was changed.".into(),
        }
    } else {
        Ordered::Proposed { proposed }
    }
}
