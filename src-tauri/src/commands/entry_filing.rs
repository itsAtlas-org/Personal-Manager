// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Filing the new entries of watched documents in projects ([`crate::assistant::entry_filing`]): the schedule's
//! request to the background model, and the person's yes, no and another project.
//!
//! The model is asked only when an entry is new and nobody has decided about it, a few entries at a time, and only
//! while the assistant is on. Looking and deciding work with the assistant off too.

use std::sync::atomic::{AtomicI64, Ordering};

use chrono::Utc;
use tauri::{AppHandle, Emitter, Manager, Window};

use crate::assistant::entry_filing::{self, Decision, InProject, Place, Sorting, Waiting};
use crate::assistant::watch::Found;
use crate::assistant::Switches;
use crate::blocking::spawn_blocking_result;
use crate::error::Result;
use crate::llm_gateway::{self, Role};
use crate::{context_budget, preferences, AppState};

use super::assistant_bundle::require_main_window;
use super::spend::log_background_usage;
use super::watch::WATCH_CHANGED;

/// How long the schedule waits after a request that failed, in seconds.
const AFTER_A_FAILURE: i64 = 60 * 60;
/// When the last request failed, in seconds since 1970; 0 is never.
static FAILED_AT: AtomicI64 = AtomicI64::new(0);

/// Run `work` on the open store, off the UI's thread.
async fn on_the_store<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce(&mut rusqlite::Connection) -> Result<T> + Send + 'static,
) -> Result<T> {
    let app = app.clone();
    spawn_blocking_result("the watched documents", move || {
        let state = app.state::<AppState>();
        let mut conn = state.conn()?;
        work(&mut conn)
    })
    .await
}

struct Ask {
    entries: Vec<Found>,
    projects: Vec<String>,
    examples: Vec<(String, String)>,
    profile: Option<String>,
}

async fn what_to_ask(app: &AppHandle) -> Result<Option<Ask>> {
    let device = crate::location::commands::this_device(app)?;
    on_the_store(app, move |conn| {
        if !Switches::read(conn, &device)?.on {
            return Ok(None);
        }
        let entries = entry_filing::unsorted(conn, Utc::now(), entry_filing::A_REQUEST)?;
        if entries.is_empty() {
            return Ok(None);
        }
        Ok(Some(Ask {
            entries,
            projects: entry_filing::open_projects(conn)?,
            examples: entry_filing::examples(conn)?,
            profile: preferences::preferences_preamble(conn, preferences::PrefContext::global())?,
        }))
    })
    .await
}

/// Ask about as many of `ask`'s entries as the model can hold. One it leaves out, or a reply that can't be read,
/// is an entry with no suggestion: the person files it.
async fn places_of(app: &AppHandle, ask: &Ask) -> Result<Vec<(i64, Place)>> {
    let none = |entries: &[Found]| entries.iter().map(|e| (e.id, Place::default())).collect();
    // With no project, or no model, there is nothing to suggest.
    if ask.projects.is_empty() {
        return Ok(none(&ask.entries));
    }
    let Some(plan) = llm_gateway::resolve_plan(app, Role::Background)? else {
        return Ok(none(&ask.entries));
    };
    let messages = |n: usize| {
        entry_filing::messages(
            &ask.entries[..n],
            &ask.projects,
            &ask.examples,
            ask.profile.as_deref(),
        )
    };
    let ceiling = llm_gateway::prompt_ceiling_for(app, &plan);
    let fits = context_budget::largest_fitting(ask.entries.len(), ceiling, |n| {
        context_budget::est_messages_tokens_upper(messages(n).iter().map(|m| m.content.as_str()))
    });
    let entries = &ask.entries[..fits.clamp(1, ask.entries.len())];
    let shape = entry_filing::reply_shape();
    let asked = messages(entries.len());
    let outcome = llm_gateway::complete(app, &plan, &asked, true, Some(&shape)).await?;
    let said = outcome
        .completion
        .usable_text()
        .map(|text| entry_filing::read_reply(text, entries.len(), &ask.projects))
        .unwrap_or_else(|| vec![None; entries.len()]);
    log_background_usage(
        app,
        plan.models(),
        &[(
            outcome.completion.model.clone(),
            outcome.completion.usage,
            outcome.meta,
        )],
    );
    let ids = entries.iter().map(|e| e.id);
    Ok(ids
        .zip(said.into_iter().map(Option::unwrap_or_default))
        .collect())
}

async fn sort_some(app: &AppHandle) -> Result<()> {
    let Some(ask) = what_to_ask(app).await? else {
        return Ok(());
    };
    let said = match places_of(app, &ask).await {
        Ok(said) => said,
        Err(e) => {
            FAILED_AT.store(Utc::now().timestamp(), Ordering::Relaxed);
            return Err(e);
        }
    };
    let kept = on_the_store(app, move |conn| entry_filing::keep(conn, &said, Utc::now())).await?;
    if kept > 0 {
        let _ = app.emit(WATCH_CHANGED, ());
    }
    Ok(())
}

/// The schedule's turn: one request, and only when something is new. More than fits waits for the next turn.
pub(crate) async fn sort_new_entries_if_due(app: &AppHandle) {
    let since = Utc::now().timestamp() - FAILED_AT.load(Ordering::Relaxed);
    let state = app.state::<AppState>();
    if (0..AFTER_A_FAILURE).contains(&since) || state.sync_active() || state.rebuild_running() {
        return;
    }
    // A locked vault has nothing to sort, and is no news.
    if state.conn().is_err() || llm_gateway::own_work_waits(app, Role::Background) {
        return;
    }
    if let Err(e) = state.in_one_vault(sort_some(app)).await {
        eprintln!("the new entries were not sorted: {e}");
    }
}

/// What waits to be reviewed out of the watched documents and the work log.
#[tauri::command]
pub async fn entries_waiting(window: Window) -> Result<Waiting> {
    require_main_window(&window)?;
    on_the_store(window.app_handle(), |conn| {
        entry_filing::waiting(conn, Utc::now())
    })
    .await
}

async fn change(
    window: Window,
    work: impl FnOnce(&mut rusqlite::Connection) -> Result<()> + Send + 'static,
) -> Result<()> {
    require_main_window(&window)?;
    let app = window.app_handle();
    on_the_store(app, work).await?;
    let _ = app.emit(WATCH_CHANGED, ());
    Ok(())
}

/// File entries where the person says, or nowhere.
#[tauri::command]
pub async fn file_entries(window: Window, decisions: Vec<Decision>) -> Result<()> {
    change(window, move |conn| {
        entry_filing::decide(conn, &decisions, Utc::now())
    })
    .await
}

/// Which project a name in the work log is, or none.
#[tauri::command]
pub async fn work_name_is(window: Window, name: String, project: Option<String>) -> Result<()> {
    change(window, move |conn| {
        entry_filing::name_is(conn, &name, project.as_deref())
    })
    .await
}

/// Whether one watch's new entries are filed, and whether PM asks first.
#[tauri::command]
pub async fn set_watch_sorting(window: Window, watch: i64, sorting: Sorting) -> Result<()> {
    // Chosen again, it is worth another try at once.
    FAILED_AT.store(0, Ordering::Relaxed);
    change(window, move |conn| {
        entry_filing::choose(conn, watch, sorting)
    })
    .await
}

/// What was filed in a project, and what the work log says about it.
#[tauri::command]
pub async fn entries_in_project(window: Window, project: String) -> Result<InProject> {
    require_main_window(&window)?;
    on_the_store(window.app_handle(), move |conn| {
        entry_filing::in_project(conn, &project, Utc::now())
    })
    .await
}
