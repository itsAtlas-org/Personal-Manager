// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A change asked for in the Focus box (#1446): [`crate::assistant::orders`] says what a line asks for, and
//! this asks the assistant's model and hands the drafts to [`changes::propose`], which shows them, or makes a
//! small one at once where the person said so. What the page shows then is `assistant_changes.rs`'s.

use chrono::Utc;
use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::assistant::changes::{self, Change, Draft, From, Now, Origin, Proposed};
use crate::assistant::focus;
use crate::assistant::orders::{self, Asked, Before, Outcome};
use crate::assistant::{Small, Switches};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::llm_gateway::{self, LlmOutcome, Role};
use crate::{clock, flags, AppState};

use super::assistant_changes::{require_changes_window, require_on, ASSISTANT_CHANGED};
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
    /// Nothing was changed, and why.
    Nothing { why: String },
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
    state.in_one_vault(Box::pin(order(&app, typed, flag))).await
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
    propose(&app, typed, vec![draft], plain).await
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
        return propose(app, typed, vec![draft], true).await;
    }
    let state = app.state::<AppState>();
    let device = crate::location::commands::this_device(app)?;
    let plan = llm_gateway::resolve_plan(app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Assistant)))?
        .while_somebody_waits();
    let asked = {
        let (app, typed) = (app.clone(), typed.clone());
        spawn_blocking_result("the Focus box", move || {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            require_on(Switches::read(&conn, &device)?)?;
            let now = Utc::now();
            Asked::read(&conn, &typed, before(&conn)?, now, resolve_zone(&conn))
        })
        .await?
    };
    let shape = orders::shape();
    let LlmOutcome { completion, meta } =
        llm_gateway::complete(app, &plan, &asked.messages(), false, Some(&shape)).await?;
    let model = completion
        .model
        .as_deref()
        .or(Some(plan.primary_model_id()));
    log_usage(
        &*state.conn()?,
        "background",
        model,
        &completion.usage,
        &meta,
    );
    // A reply that stopped halfway may have left out the half that matters.
    let Some(outcome) = completion.usable_text().and_then(|t| asked.outcome(t)) else {
        return Err(Error::Other(
            "The assistant's reply can't be used, so nothing was changed. Try again.".into(),
        ));
    };
    match outcome {
        Outcome::Changes(drafts) => propose(app, typed, drafts, asked.plain()).await,
        Outcome::Which(options) => Ok(Ordered::Which {
            options: options
                .into_iter()
                .map(|(label, draft)| Pick { label, draft })
                .collect(),
        }),
        Outcome::Calendar => Ok(Ordered::Nothing {
            why: "PM can't change your calendar from this box yet. Nothing was changed.".into(),
        }),
        Outcome::Nothing => Ok(Ordered::Nothing {
            why: "PM didn't find what to change. Name the task or milestone as it is called in PM."
                .into(),
        }),
    }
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
            changes::propose(&conn, Origin::of(From::Focus), &typed, drafts, choice, &now)
        })
        .await?
    };
    std::mem::take(&mut proposed.after).finish(&app.state::<AppState>(), app);
    let _ = app.emit(ASSISTANT_CHANGED, ());
    Ok(if proposed.entries.is_empty() {
        Ordered::Nothing {
            why: "It is like that already, or it can't be done. Nothing was changed.".into(),
        }
    } else {
        Ordered::Proposed { proposed }
    })
}
