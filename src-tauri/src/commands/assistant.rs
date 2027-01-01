// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The personal assistant: project milestones, the tray and briefing windows, the daily
//! briefing, flag resolution and the focus box.

use rusqlite::{params, OptionalExtension};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::assistant::{events, focus, orders, Switches};
use crate::calendar;
use crate::error::{Error, Result};
use crate::ingest;
use crate::llm_gateway::{self, Role};
use crate::milestones::ops::{self, touch_milestone_project};
// The tests below exercise the relink step by name; the command reaches it through `ops::set_event`.
#[cfg(test)]
use crate::milestones::ops::relink;
use crate::milestones::{self, Milestone};
use crate::own_record::asked::{self, Step};
use crate::projects;
use crate::tasks;
use crate::tray;
use crate::{briefing, clock, entities, flags, preferences, AppState};

use super::assistant_focus::before_it;
use super::assistant_lookup::goes_on_in;
use super::assistant_orders::last_order;
use super::assistant_report::{self, standing, Standing};
use super::mail_writing::is_for_mail;
use super::shared::resolve_zone;
use super::spend::log_usage;
use super::web_search::{has_a_key, web_switches};

// --- personal assistant: project milestones (multi-deadline — card 7) ---
//
// A project carries zero or more dated milestones (each its own stable-id row); the focus view's
// single status is derived from the nearest unmet one. PM-native milestones have a user-set date;
// calendar-linked ones (event_uid set) sync their date from the read-only calendar mirror. All quick
// synchronous DB work — no model calls, so the lock is held only briefly (rule #4).

/// One project's milestones, resolved (calendar-linked dates synced) and date-ordered.
#[tauri::command]
pub fn list_milestones(state: State<'_, AppState>, project: String) -> Result<Vec<Milestone>> {
    let conn = state.conn()?;
    let today = clock::today_sql_in(resolve_zone(&conn));
    milestones::list_for_project(&conn, project.trim(), &today)
}

/// Every project's milestones, resolved — read-only, for the calendar overlay (each carries its
/// `project_name` for click-to-open).
#[tauri::command]
pub fn list_all_milestones(state: State<'_, AppState>) -> Result<Vec<Milestone>> {
    let conn = state.conn()?;
    let today = clock::today_sql_in(resolve_zone(&conn));
    milestones::list_all(&conn, &today)
}

/// Add a milestone to a project (creating the project's metadata row if needed). A non-empty
/// `event_uid` makes it calendar-linked. Returns the new stable id. Every side effect of the
/// milestone commands lives in [`milestones::ops`], shared with the mod handlers.
#[tauri::command]
pub fn add_milestone(
    state: State<'_, AppState>,
    app: AppHandle,
    project: String,
    label: String,
    due_date: Option<String>,
    event_uid: Option<String>,
) -> Result<i64> {
    let conn = state.conn()?;
    let (id, after) = ops::add(&conn, &project, &label, due_date, event_uid)?;
    drop(conn);
    after.finish(&state, &app);
    Ok(id)
}

/// The date [`update_milestone`] is to write: `{ "on": "YYYY-MM-DD" }`, or `{ "on": null }` for
/// none. Wrapped, because an argument left out and one sent as `null` read the same.
#[derive(serde::Deserialize)]
pub struct DueDate {
    on: Option<String>,
}

/// Edit a milestone's label and (for a PM-native milestone) its date; `due_date` left out, the date
/// stays as it is. A calendar-linked milestone keeps its calendar-owned date regardless. A task
/// whose deadline follows a milestone reads that milestone's date, label and existence, so a change
/// to any of them is a change to what the task views show (PA-1): the aftermath re-reads them, once
/// the guard is dropped.
#[tauri::command]
pub fn update_milestone(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    label: String,
    due_date: Option<DueDate>,
) -> Result<()> {
    let conn = state.conn()?;
    let after = ops::update(&conn, id, &label, due_date.map(|d| d.on))?;
    drop(conn);
    after.finish(&state, &app);
    Ok(())
}

/// Move a milestone's own date from `from` to `to`, both `YYYY-MM-DD`: a drag on the Calendar, and its
/// Undo (#1362). Narrower than [`update_milestone`], which writes whatever label and date it's given:
/// only the date, and only while it's still `from` and no event gives it. Otherwise an error, and
/// nothing is written.
#[tauri::command]
pub fn move_milestone(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    from: String,
    to: String,
) -> Result<()> {
    let conn = state.conn()?;
    let after = ops::move_date(&conn, id, &from, &to)?;
    drop(conn);
    after.finish(&state, &app);
    Ok(())
}

/// Link a milestone to a calendar event (`event_uid` Some, `cached_date` seeds the offline cache)
/// or unlink it (None — the date becomes editable again). `only_if_linked_to`: only while it's
/// still linked to that event (the calendar's move between the two parts of a repeating event,
/// C9b-2). An id no milestone has, or a link changed since, is an error, so nothing is said to have
/// moved that didn't. A relink moves the date that governs the project, so the briefing looks again.
#[tauri::command]
pub fn set_milestone_event(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    event_uid: Option<String>,
    cached_date: Option<String>,
    only_if_linked_to: Option<String>,
) -> Result<()> {
    let conn = state.conn()?;
    let after = ops::set_event(
        &conn,
        id,
        event_uid,
        cached_date,
        only_if_linked_to.as_deref(),
    )?;
    drop(conn);
    after.finish(&state, &app);
    Ok(())
}

/// Mark a milestone met or unmet.
#[tauri::command]
pub fn set_milestone_state(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    met: bool,
) -> Result<()> {
    let conn = state.conn()?;
    let after = ops::set_state(&conn, id, met)?;
    drop(conn);
    after.finish(&state, &app);
    Ok(())
}

/// Set a milestone's progress status (v42) — the four-level counterpart to the met/unmet tick-box.
/// Moving OFF `done` is the same "I made a mistake" undo as un-ticking the box; [`ops::set_status`]
/// carries that step, shared with `set_milestone_state`.
#[tauri::command]
pub fn set_milestone_status(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    status: String,
) -> Result<()> {
    let conn = state.conn()?;
    let after = ops::set_status(&conn, id, &status)?;
    drop(conn);
    after.finish(&state, &app);
    Ok(())
}

/// "Not now" on the reminder that a milestone has been in progress for a long time: quiet for a week, or
/// until its progress changes.
#[tauri::command]
pub fn quiet_milestone_in_progress(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Result<()> {
    let conn = state.conn()?;
    let today = clock::today_sql_in(resolve_zone(&conn));
    let after = ops::quiet_in_progress(&conn, id, &today)?;
    drop(conn);
    after.finish(&state, &app);
    Ok(())
}

/// Delete a milestone by id. A task linked to it loses the link (the FK nulls it), so the task views
/// re-read.
#[tauri::command]
pub fn delete_milestone(app: AppHandle, state: State<'_, AppState>, id: i64) -> Result<()> {
    let conn = state.conn()?;
    let after = ops::remove(&conn, id)?;
    drop(conn);
    after.finish(&state, &app);
    Ok(())
}

/// Persist a new ordering of a project's milestones (ids in display order).
#[tauri::command]
pub fn reorder_milestones(
    state: State<'_, AppState>,
    app: AppHandle,
    project: String,
    ordered_ids: Vec<i64>,
) -> Result<()> {
    let conn = state.conn()?;
    let after = ops::reorder(&conn, &project, &ordered_ids)?;
    drop(conn);
    after.finish(&state, &app);
    Ok(())
}

// --- daily briefing (Step 7, spec §4 P1) ---

/// The stored "here's your picture today" briefing + whether it's due a refresh, for
/// the focus view. Read-only — no model call, so it's cheap on every mount.
/// Whether the tray / menu-bar icon is switched on. Backend-owned because Rust reads it at boot
/// (to decide the icon's visibility, and whether closing the main window quits or hides).
#[tauri::command]
pub fn get_tray_enabled(app: AppHandle) -> bool {
    tray::tray_enabled(&app)
}

/// Switch the tray icon on or off, persisting the choice. Also hides the briefing window when the
/// tray goes off, so no floating panel is left with no way back to it.
#[tauri::command]
pub fn set_tray_enabled(app: AppHandle, enabled: bool) -> Result<()> {
    tray::set_tray_enabled(&app, enabled)
}

/// Put the always-on-top briefing window into an explicit state — what the Settings control wants,
/// since "Floating briefing = inside PM" must HIDE the OS window rather than flip it.
#[tauri::command]
pub fn set_briefing_window_visible(app: AppHandle, visible: bool) -> Result<()> {
    tray::set_briefing_window_visible(&app, visible)
}

/// Dismiss the always-on-top briefing window from its own ✕. Hides it and emits `briefing://closed`
/// so the main window puts the "Floating briefing" setting back to Off. The briefing webview holds no
/// capability entry, so it can neither hide itself nor listen — Rust owns both halves.
#[tauri::command]
pub fn close_briefing_window(app: AppHandle) -> Result<()> {
    tray::close_briefing_window(&app)
}

/// Destroy the briefing window before "Remove PM data" clears the webview store.
///
/// Distinct from [`close_briefing_window`], which only HIDES it: a hidden webview still runs, and
/// this one is a second JS context persisting theme preferences into the same origin store the main
/// window is about to empty. It cannot be signalled — the briefing webview holds no capability entry
/// — so the erase removes it rather than asking it to be quiet.
#[tauri::command]
pub fn destroy_briefing_window(app: AppHandle) -> Result<()> {
    tray::destroy_briefing_window(&app)
}

/// Bring the main window to the front — the briefing window's "Open PM" button.
///
/// It has to be a PM command rather than `getCurrentWindow()`/`getAllWebviewWindows()` from
/// `@tauri-apps/api/window`: those are `plugin:`-prefixed and ACL-gated, and the briefing webview's
/// capability grants only dragging and event listen/unlisten. A plugin call from there would fail at
/// runtime with nothing in `just check` catching it. PM's own commands are not ACL-gated.
#[tauri::command]
pub fn show_main_window(app: AppHandle) -> Result<()> {
    tray::show_main_window(&app);
    Ok(())
}

#[tauri::command]
pub fn get_daily_briefing(app: AppHandle) -> Result<briefing::DailyBriefing> {
    with_the_plan(&app, |_| ())
}

/// The stored briefing, with the assistant's plan for today where there is one (#1444).
fn with_the_plan(app: &AppHandle, look: impl FnOnce(&Standing)) -> Result<briefing::DailyBriefing> {
    // A file, so before the store is taken. A computer that can't be named has no assistant.
    let device = crate::location::commands::this_device(app).ok();
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let mut now = briefing::get_briefing(&conn)?;
    if let Some(device) = device {
        let standing = standing(&conn, &device, chrono::Utc::now())?;
        look(&standing);
        now.assistant = Switches::read(&conn, &device)?.on;
        now.plan = standing.plan;
        now.note = standing.note;
    }
    now.planning = assistant_report::planning(&state);
    Ok(now)
}

/// Regenerate the daily briefing unconditionally — the "Refresh" button in every surface that
/// shows it. Returns the new briefing.
#[tauri::command]
pub async fn refresh_daily_briefing(app: AppHandle) -> Result<briefing::DailyBriefing> {
    run_briefing_refresh(&app, true).await
}

/// Regenerate the briefing ONLY if the facts it was written from have actually moved — the launch
/// check, and what the frontend calls after an edit that feeds it (a milestone ticked, a flag
/// resolved). Returns the current briefing either way.
///
/// This is the entry every automatic trigger uses, and the reason they can be frequent: the whole
/// check is a DB pass and a fingerprint comparison, so an hour (or a calendar sync) in which
/// nothing actually changed costs no tokens at all.
#[tauri::command]
pub async fn sync_daily_briefing(app: AppHandle) -> Result<briefing::DailyBriefing> {
    run_briefing_refresh(&app, false).await
}

/// [`sync_daily_briefing`] for the background scheduler, which holds a borrowed `AppHandle` rather
/// than a command's owned one.
pub(crate) async fn refresh_briefing_auto(app: &AppHandle) -> Result<briefing::DailyBriefing> {
    run_briefing_refresh(app, false).await
}

/// Regenerate the daily briefing from the current focus-view state. Background work: runs on the
/// background API key, never holds the DB lock across the model call (rule #4).
///
/// With nothing to brief on (see [`briefing::build_snapshot`]) it stores the canned empty day
/// ([`briefing::empty_text`]) with no model call, so it works with no AI provider set up, a forced
/// Refresh succeeds, and an outdated briefing is replaced rather than left standing (2026-12-16,
/// superseding #1151's error).
///
/// `force` separates the user asking from the app checking. Forced, it always calls the model and
/// surfaces a missing-provider error. Unforced, it calls the model only when
/// [`briefing::auto_refresh_due`] says the facts moved, and stays quiet when there's no provider —
/// an hourly scheduler must not manufacture an error the user never triggered.
///
/// Once the user has had the assistant plan a day, its plan comes first (#1444). A Refresh makes that plan
/// again, and by itself this does nothing while today's stands or is about to be made. When the plan can't be
/// made, the ordinary briefing takes over, as it does with the assistant off.
async fn run_briefing_refresh(app: &AppHandle, force: bool) -> Result<briefing::DailyBriefing> {
    let (mut started, mut planned, mut stands_down) = (false, false, false);
    let stored = with_the_plan(app, |s| {
        (started, planned, stands_down) = (s.started, s.plan.is_some(), s.stands_down);
    })?;
    if force && started {
        match assistant_report::run(app).await {
            Err(e) if planned => return Err(e),
            Err(e) => eprintln!("the day's plan was not made, so the briefing is: {e}"),
            Ok(()) => return with_the_plan(app, |_| ()),
        }
    } else if stands_down {
        return Ok(stored);
    }
    // One vault's day isn't written into another that is opened while the model is at it.
    app.state::<AppState>()
        .in_one_vault(refresh_briefing_now(app, force))
        .await?;
    with_the_plan(app, |_| ())
}

async fn refresh_briefing_now(app: &AppHandle, force: bool) -> Result<briefing::DailyBriefing> {
    let state = app.state::<AppState>();

    // SINGLE-FLIGHT. The briefing renders in up to three places at once (Focus card, sidebar
    // panel, always-on-top window) on top of three background triggers, and each webview's own
    // guard is blind to the others — so overlap has to be stopped here or two model calls race on
    // the stored trio and can leave an OLDER body wearing a NEWER timestamp.
    //
    // A second caller waits for the running generation, then decides whether it still has work.
    // Folding unconditionally would be wrong: an automatic check that regenerates NOTHING (the
    // common case) would swallow a Refresh the user clicked while it ran, and the click would look
    // dead. So the waiter folds only when the wait actually produced a newer briefing — which
    // covers "both windows clicked Refresh" with a single model call, while an explicit Refresh
    // that waited on a no-op check goes on to do the work.
    let _guard = match state.briefing_refresh.try_lock() {
        Ok(g) => g,
        Err(_) => {
            // Read where the briefing stands BEFORE blocking (and drop the guard first — no DB
            // lock may cross an `.await`, rule #4).
            let before = {
                let conn = state.conn()?;
                briefing::get_briefing(&conn)?.updated_at
            };
            let guard = state.briefing_refresh.lock().await;
            let landed = {
                let conn = state.conn()?;
                briefing::get_briefing(&conn)?
            };
            if !force || landed.updated_at != before {
                return Ok(landed);
            }
            guard
        }
    };

    // The facts first, then the provider: building them is DB work only, and a day with nothing to
    // brief on needs no model at all.
    let (snapshot, empty, profile) = {
        let conn = state.conn()?;
        let zone = resolve_zone(&conn);
        let now = clock::now_local_iso(zone);
        let today = clock::today_sql_in(zone);
        // Archived projects (#1018) brief nothing: no status line, no "gone quiet", no flags.
        let projects = projects::list_active_overviews(&conn, &today)?;
        let events = calendar::list_upcoming_going(&conn, briefing::BRIEFING_AGENDA_DAYS, &today)?;
        // The Focus tab's own agenda (its Upcoming list's rules) over the briefing window, for the
        // plain calendar view; `events` above stays the strict list flag detection runs on.
        let agenda = calendar::focus_agenda(&conn, briefing::BRIEFING_AGENDA_DAYS, zone)?;
        let all_tasks = tasks::list(&conn, None, &today)?;
        // Evaluate the structured flag layer BEFORE rendering (card 9): reconcile the stored flag
        // set to the current projects + calendar, then render the ACTIVE (unresolved) flags as the
        // briefing's facts. Best-effort — a detection hiccup must never fail the briefing, so a
        // failure just leaves the prior flag set in place and briefs from it.
        if let Err(e) = flags::detect_and_store(&conn, &projects, &events, &today, zone) {
            eprintln!("flag detection skipped during briefing refresh: {e}");
        }
        let active = flags::list_active(&conn, None)?;
        // Resolved prepare-ahead flags let a still-active happening-today render "you're prepared —
        // file's here" (card 9, decision 3) instead of the line simply disappearing on resolution.
        let resolved_prep = flags::list_resolved(&conn, flags::TYPE_PREPARE_AHEAD)?;
        let facts = briefing::SnapshotFacts {
            flags: &active,
            resolved_prep: &resolved_prep,
            projects: &projects,
            events: &events,
            agenda: &agenda,
            tasks: &all_tasks,
        };
        let snapshot = briefing::build_snapshot(&facts, &now, zone);
        let empty = briefing::empty_text(&all_tasks);
        // The briefing is the whole-picture view, so global + context preferences shape its voice.
        let profile = preferences::preferences_preamble(&conn, preferences::PrefContext::global())?;
        (snapshot, empty, profile)
    };

    // Nothing to brief on: store the calm empty day, no model call. A forced Refresh rewrites it (its
    // stamp shows the click ran); an automatic check leaves one already stored.
    let Some(snapshot) = snapshot else {
        let (wrote, fresh) = {
            let conn = state.conn()?;
            let now = ingest::iso_now(&conn)?;
            let wrote = briefing::save_empty_day(&conn, &empty, &now, force)?;
            (wrote, briefing::get_briefing(&conn)?)
        };
        if wrote {
            let _ = app.emit(briefing::BRIEFING_UPDATED_EVENT, ());
        }
        return Ok(fresh);
    };

    // No screen of the phone shows a briefing, so by itself it asks no model for one.
    if cfg!(mobile) && !force {
        return briefing::get_briefing(&*state.conn()?);
    }

    let Some(plan) = llm_gateway::resolve_plan(app, Role::Assistant)? else {
        // There are facts now, but nothing can write about them: a stored empty day would go on
        // saying "nothing needs you" over them, so it is cleared.
        retire_empty_day(app, &state)?;
        if force {
            return Err(Error::Other(llm_gateway::no_provider_message_for(
                app,
                Role::Assistant,
            )));
        }
        let conn = state.conn()?;
        return briefing::get_briefing(&conn);
    };

    // The cost gate. Everything above this line is DB work; everything below spends a model call.
    let fingerprint = briefing::snapshot_fingerprint(&snapshot.plain());
    if !force {
        let conn = state.conn()?;
        let stored = briefing::get_briefing(&conn)?;
        if !briefing::auto_refresh_due(
            briefing::stored_fingerprint(&conn)?.as_deref(),
            &fingerprint,
            stored.stale,
        ) {
            return Ok(stored);
        }
        drop(conn);
        // Saving power: Refresh still writes one.
        if llm_gateway::own_work_waits(app, Role::Assistant) {
            retire_empty_day(app, &state)?;
            return briefing::get_briefing(&*state.conn()?);
        }
    }

    let (text, usage, served, meta) =
        match briefing::generate(app, &plan, &snapshot, profile.as_deref()).await {
            Ok(generated) => generated,
            Err(e) => {
                // As with no provider: the facts moved past a stored empty day, and this run can't
                // say so. Best-effort, so the model's own error is the one reported.
                let _ = retire_empty_day(app, &state);
                return Err(e);
            }
        };

    let fresh = {
        let conn = state.conn()?;
        let now = ingest::iso_now(&conn)?;
        log_usage(
            &conn,
            "background",
            served.as_deref().or(Some(plan.primary_model_id())),
            &usage,
            &meta,
        );
        briefing::save_briefing(&conn, &text, &now, &fingerprint)?;
        briefing::get_briefing(&conn)?
    };
    // Tell every window, not only the caller: a scheduled regeneration has no caller at all, and a
    // Refresh clicked in one surface should land in the others rather than leaving them stale.
    let _ = app.emit(briefing::BRIEFING_UPDATED_EVENT, ());
    Ok(fresh)
}

/// Clear a stored empty day once there are facts it no longer tells the truth about but no briefing
/// can be written ([`briefing::retire_empty_day`]), and tell every window. A real briefing is left
/// as it is: yesterday's words about real work beat no words.
fn retire_empty_day(app: &AppHandle, state: &AppState) -> Result<()> {
    let cleared = {
        let conn = state.conn()?;
        let now = ingest::iso_now(&conn)?;
        briefing::retire_empty_day(&conn, &now)?
    };
    if cleared {
        let _ = app.emit(briefing::BRIEFING_UPDATED_EVENT, ());
    }
    Ok(())
}

/// Mark a flag done — a deliberate user assertion (card 9). Assertion outranks detection, so the flag
/// leaves the active set the briefing/chat render (resolution is a *filter*, not a text edit) and a
/// later re-detection can't reopen it. When the user names the satisfying artifact, its rename-stable
/// `source_id` and current open URL are recorded, so a downstream `happening-today` on the same anchor
/// can surface "you're prepared — file's here" (decision 3). Returns the resolved flag.
#[tauri::command]
pub fn resolve_flag(
    app: AppHandle,
    state: State<'_, AppState>,
    flag_id: i64,
    artifact_source_id: Option<String>,
) -> Result<flags::Flag> {
    let conn = state.conn()?;
    // The artifact's current open URL is display-only (it moves on rename, whereas source_id is the
    // rename-survives identity). Looked up here, then handed to `assert_done` purely as stored state.
    let artifact_url: Option<String> = match artifact_source_id.as_deref() {
        Some(sid) => conn
            .query_row(
                "SELECT external_ref FROM documents WHERE source_id = ?1",
                params![sid],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten(),
        None => None,
    };
    // Assert the flag done AND write the "done" through to its milestone in one transaction — a
    // milestone-anchored flag and its milestone are one fact (card 9 centralisation), so this keeps the
    // project view, the governing status and future detection in step with the briefing. `assert_done`
    // returns the milestone it ticked (if any), so we bump that project's activity like a direct
    // milestone edit does.
    let (flag, milestone_id) = flags::assert_done(
        &conn,
        flag_id,
        artifact_source_id.as_deref(),
        artifact_url.as_deref(),
    )?;
    if let Some(mid) = milestone_id {
        touch_milestone_project(&conn, mid)?;
    }
    // A resolved flag leaves the active set the briefing renders, so the briefing that still names
    // it is now wrong about the user's day — exactly the case worth re-briefing for.
    briefing::nudge(&state);
    drop(conn);
    // The box that did it may be in another window than the project's card, which shows the milestone.
    if milestone_id.is_some() {
        tasks::announce_changed(&app);
    }
    Ok(flag)
}

/// Classify one line the user typed in the polymorphic focus box (card 9, decisions 6–7) and route it:
/// mark a visible flag done, capture a durable preference, ask a (flag-grounded) question, or edit a
/// project. With the assistant on, a question about the user's own things is the assistant's to answer in
/// Focus (#1446, `assistant_focus.rs`). ONE background classification call over the CLOSED candidate set of active flags; the
/// frontend then acts on the returned route — `resolve`/`prefer` on the user's confirm (those are
/// writes), `ask`/`edit` navigate. This command itself never writes flag/preference state; a `prefer`
/// route only carries the draft the confirm step stores. The user's line is their own request, but the
/// ingested titles in the candidate list stay DATA (rule #6). Background key, no DB lock across the
/// await (rule #4). Returns [`flags::FocusRoute::Unclear`] for blank input or an unreadable reply.
#[tauri::command]
pub async fn route_focus_input(app: AppHandle, text: String) -> Result<flags::FocusRoute> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Ok(flags::FocusRoute::Unclear);
    }
    asked::typed(&app, &text);
    let route = place(&app, text.clone()).await;
    if let Ok(route) = &route {
        asked::step_in(&app, &text, Step::Understood, &asked::as_data(route));
    }
    asked::ended(&app, &text, &route);
    route
}

async fn place(app: &AppHandle, text: String) -> Result<flags::FocusRoute> {
    // A file, so before the store is taken. A computer that can't be named has no assistant.
    let device = crate::location::commands::this_device(app).ok();
    // The keychain too.
    let can_search = has_a_key();
    let (candidates, project_names, day, assistant, before, changed, web, auto) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let assistant = match &device {
            Some(device) => Switches::read(&conn, device)?.on,
            None => false,
        };
        // With the assistant off only a line about PM has an answer that another may go on from.
        let before = before_it(&conn)?.filter(|e| assistant || e.about_pm.is_some());
        if assistant && (orders::plainly_adds(&text) || events::plainly_calendar(&text)) {
            return Ok(flags::FocusRoute::change(&text));
        }
        let contacts = match &device {
            Some(device) => Switches::read(&conn, device)?.contacts,
            None => false,
        };
        if assistant && is_for_mail(app, &conn, contacts, &text)? {
            return Ok(flags::FocusRoute::Mail { text });
        }
        // What was asked for last may be a change, and then the line goes on from that.
        let changed = match assistant {
            true => last_order(&conn, before.as_ref())?,
            false => None,
        };
        let before = before.filter(|_| changed.is_none());
        let zone = resolve_zone(&conn);
        let today = clock::today_sql_in(zone);
        let candidates = flags::describe_active(&conn, &today, zone)?;
        let project_names = entities::canonical_project_names(&conn)?;
        // The person's own day, for "until Friday".
        let day = clock::today_in_at(zone, chrono::Utc::now());
        let (on, auto) = web_switches(&conn, device.as_deref())?;
        // Whether the box goes on in a chat is said by the words and the last exchange, whoever routes.
        let goes_on = assistant && changed.is_none() && goes_on_in(&state, &conn, &text)?.is_some();
        let web = match (on && can_search, goes_on) {
            (false, _) => flags::Web::No,
            (true, false) => flags::Web::Line,
            (true, true) => flags::Web::GoesOn,
        };
        (
            candidates,
            project_names,
            day,
            assistant,
            before,
            changed,
            web,
            auto,
        )
    };
    let goes_on = web == flags::Web::GoesOn;
    let Some(plan) = llm_gateway::resolve_plan(app, Role::Assistant)? else {
        return Err(Error::Other(llm_gateway::no_provider_message_for(
            app,
            Role::Assistant,
        )));
    };
    let plan = plan.while_somebody_waits();

    let line_before = changed
        .as_deref()
        .or(before.as_ref().map(|e| e.question.as_str()));
    let messages =
        flags::render_route_request(&text, &candidates, &project_names, day, line_before);
    let shape = flags::route_shape();
    let llm_gateway::LlmOutcome { completion, meta } =
        llm_gateway::complete(app, &plan, &messages, false, Some(&shape)).await?;
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        log_usage(
            &conn,
            "background",
            completion
                .model
                .as_deref()
                .or(Some(plan.primary_model_id())),
            &completion.usage,
            &meta,
        );
        asked::step(&conn, &text, Step::Reply, &completion.text);
    }
    // This router's output is an action — `resolve` crosses a flag off — so a reply that stopped
    // mid-word must not be read as a decision. `parse_route` is defensive and would fall through to
    // its own default, but "the model did not finish" and "the model chose the default" are not the
    // same thing and only one of them should act.
    let route = match completion.usable_text() {
        Some(text_out) => flags::parse_route(text_out, &candidates, &text, day),
        None => flags::FocusRoute::Unclear,
    };
    let about_pm = before.and_then(|e| e.about_pm);
    let route = match about_pm.filter(|_| focus::leans(&text, day)) {
        Some(offer) => route.after_one_about_pm(&text, offer.wish),
        None => route,
    };
    let route = if goes_on {
        route.after_a_lookup(&text)
    } else if changed.is_some() && focus::leans(&text, day) {
        route.after_a_change(&text)
    } else {
        route
    };
    // Small models call "what's on my calendar this week?" a question about the world. Where PM's own reading
    // of the words finds something of the person's, it is answered from PM, and no chat is offered for it.
    let route = match route {
        flags::FocusRoute::Choose { .. } | flags::FocusRoute::Unclear
            if assistant && orders::speaks_of_a_change(&text) =>
        {
            flags::FocusRoute::change(&text)
        }
        flags::FocusRoute::Choose { .. } | flags::FocusRoute::Unclear if assistant => {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            let theirs = focus::is_theirs(&conn, &text, chrono::Utc::now(), resolve_zone(&conn))?;
            if theirs {
                flags::FocusRoute::Ask { text: text.clone() }
            } else {
                route
            }
        }
        route => route,
    };

    // Resolve the entity for a project-scoped preference draft (read-only — never invent an entity the
    // user hasn't confirmed; a name that doesn't resolve falls back to a global preference, exactly like
    // `parse_preference_statement`). Other routes pass straight through.
    if let flags::FocusRoute::Prefer { draft } = &route {
        if draft.scope == preferences::SCOPE_PROJECT {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            let resolved = draft
                .project_name
                .as_deref()
                .and_then(|n| entities::resolve_project(&conn, n, false).ok().flatten());
            let mut draft = draft.clone();
            match resolved {
                Some(id) => {
                    draft.entity_id = Some(id);
                    draft.project_name = Some(entities::canonical_name(&conn, id)?);
                }
                None => {
                    draft.scope = preferences::SCOPE_GLOBAL.to_string();
                    draft.entity_id = None;
                    draft.project_name = None;
                }
            }
            return Ok(flags::FocusRoute::Prefer { draft });
        }
    }
    Ok(route.with_assistant(assistant, &text).with_web(web, auto))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What `ipc.ts` sends for [`update_milestone`]'s date: left out (`null` here) is no edit of
    /// it, and `{ "on": null }` is an edit to none.
    #[test]
    fn a_date_left_out_reads_apart_from_one_cleared() {
        let read = |sent| {
            serde_json::from_str::<Option<DueDate>>(sent)
                .unwrap()
                .map(|d| d.on)
        };
        assert_eq!(read("null"), None);
        assert_eq!(read(r#"{"on":null}"#), Some(None));
        assert_eq!(
            read(r#"{"on":"2027-01-12"}"#),
            Some(Some("2027-01-12".to_string()))
        );
    }

    /// The shared milestone-recency helper (used by update / set_event / set_state) appends a
    /// `kind='milestone'` activity observation for the owning project, ref = the milestone id
    /// (Stage-3 activity log). The direct-touch commands (add / delete / reorder) emit the same way.
    #[test]
    fn touch_milestone_project_logs_a_milestone_observation() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        // Adding a milestone also mints its project, giving us a real id to touch.
        let id = crate::milestones::add(&conn, "Atlas", "pitch", Some("2026-07-01".into()), None)
            .unwrap();

        touch_milestone_project(&conn, id).unwrap();

        let (project, kind, source_ref): (String, String, Option<i64>) = conn
            .query_row(
                "SELECT project, kind, source_ref FROM project_activity",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            (project.as_str(), kind.as_str(), source_ref),
            ("Atlas", "milestone", Some(id))
        );
    }

    /// C9b-2 review F6: a relink that finds no milestone with the id, or finds it linked elsewhere
    /// since, is refused in the words the calendar shows, and changes nothing, its project's activity
    /// included; the move as offered links it and seeds its date.
    #[test]
    fn a_relink_is_refused_in_the_users_words_and_changes_nothing() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let id = milestones::add(
            &conn,
            "Atlas",
            "Launch",
            Some("2026-10-12".into()),
            Some("abc@x".into()),
        )
        .unwrap();
        let row = || -> (Option<String>, Option<String>, i64) {
            conn.query_row(
                "SELECT event_uid, due_date, (SELECT COUNT(*) FROM project_activity) \
                 FROM project_milestones WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap()
        };
        let to_tail = |m: i64, only: &str| {
            relink(
                &conn,
                m,
                Some("tail@x".into()),
                Some("2026-10-19".into()),
                Some(only),
            )
        };
        let refused = |result: Result<()>| match result {
            Err(Error::Other(words)) => words,
            _ => String::new(),
        };
        let before = row();
        assert!(
            refused(to_tail(id + 99, "abc@x")) == "That milestone no longer exists.",
            "an id no milestone has"
        );
        assert!(
            refused(to_tail(id, "other@x")) == "That milestone changed since; nothing was moved.",
            "a link changed since"
        );
        assert!(row() == before, "neither changes anything");
        assert!(to_tail(id, "abc@x").is_ok(), "the move as offered");
        let after = row();
        assert!(
            after.0.as_deref() == Some("tail@x")
                && after.1.as_deref() == Some("2026-10-19")
                && after.2 == before.2 + 1,
            "linked, dated, and its project touched"
        );
    }

    /// Bobby (2026-12-16): an outdated briefing "still cant be refreshed away. If there is nothing,
    /// it should show something appropriate like nothing to do, take a break". A store with nothing
    /// to brief on builds no snapshot, and what the refresh then does needs no model and no provider:
    /// it stores the calm empty day, says it wrote (the refresh tells every window), and a forced
    /// Refresh writes again (a new stamp) where an automatic check leaves it. The first real fact
    /// re-briefs, and one that can't be briefed (no provider) clears the empty day rather than
    /// leaving "nothing needs you" over it.
    #[test]
    fn a_refresh_with_nothing_to_brief_on_stores_a_calm_empty_day() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let today = "2026-12-16";

        // An outdated briefing is stored, and now there is nothing at all.
        briefing::save_briefing(
            &conn,
            "Focus on your MDS interview in 2 hours.",
            "t0",
            "abc",
        )
        .unwrap();
        let all_tasks = tasks::list(&conn, None, today).unwrap();
        let facts = briefing::SnapshotFacts {
            tasks: &all_tasks,
            ..Default::default()
        };
        assert!(
            briefing::build_flag_snapshot(&facts, "2026-12-16T09:00", chrono_tz::Tz::UTC).is_none()
        );
        let empty = briefing::empty_text(&all_tasks);
        assert!(empty.contains("Take a break"));

        // An automatic check replaces the outdated one, and the event is due.
        let t1 = ingest::iso_now(&conn).unwrap();
        assert!(briefing::save_empty_day(&conn, &empty, &t1, false).unwrap());
        let stored = briefing::get_briefing(&conn).unwrap();
        assert_eq!(stored.briefing, empty);
        assert_eq!(stored.updated_at.as_deref(), Some(t1.as_str()));
        // The next automatic check finds it stored and fresh: no write, no event, the stamp stays.
        assert!(!briefing::save_empty_day(&conn, &empty, "t2", false).unwrap());
        assert_eq!(
            briefing::get_briefing(&conn).unwrap().updated_at.as_deref(),
            Some(t1.as_str())
        );
        // A forced Refresh writes again, so its stamp shows the click ran.
        assert!(briefing::save_empty_day(&conn, &empty, "t3", true).unwrap());
        assert_eq!(
            briefing::get_briefing(&conn).unwrap().updated_at.as_deref(),
            Some("t3")
        );
        // Days later on a quiet stretch the stored empty day is stale: an automatic check writes it
        // again, so "Updated" never shows days ago under words that are true today.
        briefing::save_briefing(
            &conn,
            &empty,
            "2020-01-01T09:00:00.000Z",
            &briefing::empty_fingerprint(&empty),
        )
        .unwrap();
        assert!(briefing::save_empty_day(&conn, &empty, "t3b", false).unwrap());

        // A task lands: there is something to brief on, and its fingerprint differs from the empty
        // day's, so the automatic check re-briefs.
        let id = tasks::add(
            &conn,
            &tasks::TaskFields {
                title: "Send the invoice".into(),
                why: None,
                project: None,
                milestone_id: None,
                event_uid: None,
                do_start: Some(today.into()),
                do_end: None,
                deadline: None,
                deadline_kind: "hard".into(),
                deadline_from: tasks::FROM_DATE.into(),
                lane: "foreground".into(),
                stack_id: None,
                parked: false,
            },
            tasks::SOURCE_USER,
        )
        .unwrap();
        assert!(id > 0);
        let all_tasks = tasks::list(&conn, None, today).unwrap();
        let facts = briefing::SnapshotFacts {
            tasks: &all_tasks,
            ..Default::default()
        };
        let snapshot =
            briefing::build_flag_snapshot(&facts, "2026-12-16T09:05", chrono_tz::Tz::UTC).unwrap();
        assert!(snapshot.contains("Tasks for today: Send the invoice"));
        let stored_fp = briefing::stored_fingerprint(&conn).unwrap();
        assert!(briefing::auto_refresh_due(
            stored_fp.as_deref(),
            &briefing::snapshot_fingerprint(&snapshot),
            false
        ));
        // With no provider to write it, the empty day is cleared rather than left standing.
        assert!(briefing::retire_empty_day(&conn, "t4").unwrap());
        assert_eq!(briefing::get_briefing(&conn).unwrap().briefing, "");
        assert!(
            !briefing::retire_empty_day(&conn, "t5").unwrap(),
            "only an empty day is cleared"
        );
    }

    /// The command nudges the briefing after [`relink`], and only once it's done: a refusal returns
    /// first, and a relink moves the date that governs the project. No test can build the command's
    /// state, so this reads the file's own text (the C9b-1 C1-M8 precedent).
    #[test]
    fn a_relink_nudges_the_briefing() {
        let source = include_str!("assistant.rs");
        let at = source
            .find("pub fn set_milestone_event(")
            .expect("the command is defined");
        let body = &source[at..];
        let body = &body[..body.find("\n}\n").unwrap_or(body.len())];
        let relinked = body.find("ops::set_event(").expect("the command relinks");
        let nudged = body[relinked..]
            .find(".finish(&state")
            .expect("then nudges the briefing (the aftermath's `finish`)");
        assert!(
            body[relinked..relinked + nudged].contains(")?;"),
            "only once the relink is done"
        );
    }
}
