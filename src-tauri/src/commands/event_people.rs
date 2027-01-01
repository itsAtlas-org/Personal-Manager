// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who is coming to a calendar event, who was at one PM recorded, and when PM reminds of it: thin commands
//! over `crate::event_kept` (what is kept), `crate::people::on_events` and `crate::people::at_meeting` (the
//! names). Not calendar writes (I-22): nobody is invited and nothing leaves PM, so any event has them, a
//! read-only one too, with editing on or off.
//!
//! All of them for the main window and the pop-out Calendar, which shows the same event. Not model-path code:
//! what they answer names the user's contacts.

use chrono::Duration;
use tauri::{AppHandle, Manager, State, Window};

use super::shared::{require_people_window, resolve_zone};
use crate::blocking::spawn_blocking_result;
use crate::error::Result;
use crate::event_kept;
use crate::event_projects::Reach;
use crate::ingest::load_document;
use crate::people::at_meeting::{self, AtMeeting};
use crate::people::birthdays::{self, Birthdays};
use crate::people::expected::{self, Expected, Meeting};
use crate::people::on_events::{self, DueReminder, EventKept};
use crate::speech::minutes;
use crate::{clock, AppState};

/// No recording is longer, in seconds (`speech::recorder`).
const LONGEST: f64 = 8.0 * 3600.0;

/// Who is coming to the event in the open panel, and its reminder.
#[tauri::command]
pub fn event_kept(
    window: Window,
    state: State<'_, AppState>,
    event_id: String,
) -> Result<EventKept> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    on_events::describe(&conn, &event_kept::mirrored(&conn, &event_id)?)
}

/// Who to offer as guests of a meeting being made or changed, before anything is typed: those expected at
/// it, then those the user meets most. Off the main thread: it reads a year of meetings.
#[tauri::command]
pub async fn expected_guests(
    window: Window,
    app: AppHandle,
    meeting: Meeting,
) -> Result<Vec<Expected>> {
    require_people_window(&window)?;
    spawn_blocking_result("who a meeting would have", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        expected::expected(&conn, &meeting, chrono::Utc::now())
    })
    .await
}

/// Who was at the meeting `document` was made from, which lasted `seconds`, as far as the calendar knows:
/// for giving its speakers their names. `None` when it knows nothing. Off the main thread: it may look at
/// every calendar there is.
#[tauri::command]
pub async fn people_at_meeting(
    window: Window,
    app: AppHandle,
    document: i64,
    seconds: f64,
) -> Result<Option<AtMeeting>> {
    require_people_window(&window)?;
    spawn_blocking_result("who was at a meeting", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let made_from = load_document(&conn, document)?.source_id;
        let Some(began) = made_from.as_deref().and_then(minutes::began) else {
            return Ok(None);
        };
        let lasted = Duration::seconds(seconds.clamp(0.0, LONGEST) as i64);
        at_meeting::of_recording(&conn, began, began + lasted)
    })
    .await
}

/// Put somebody on an event, or take them off (`coming`), every time it repeats or this once. Resolves to
/// how the panel reads now.
#[tauri::command]
pub fn put_person_on_event(
    window: Window,
    app: AppHandle,
    state: State<'_, AppState>,
    event_id: String,
    person: i64,
    coming: bool,
    reach: Reach,
) -> Result<EventKept> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    let ev = event_kept::mirrored(&conn, &event_id)?;
    event_kept::set_person(&conn, &ev, person, coming, reach)?;
    let now = on_events::describe(&conn, &ev)?;
    drop(conn);
    event_kept::announce_changed(&app);
    Ok(now)
}

/// Remind of an event so many days before it (0: on the day), or not (`None`).
#[tauri::command]
pub fn remind_of_event(
    window: Window,
    app: AppHandle,
    state: State<'_, AppState>,
    event_id: String,
    days: Option<i64>,
    reach: Reach,
) -> Result<EventKept> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    let ev = event_kept::mirrored(&conn, &event_id)?;
    event_kept::set_remind(&conn, &ev, days, reach)?;
    let now = on_events::describe(&conn, &ev)?;
    drop(conn);
    event_kept::announce_changed(&app);
    Ok(now)
}

/// Whose birthdays the Calendar draws, and which a calendar has already. Off the main thread: it reads
/// everybody, and it is asked again whenever a calendar synced.
#[tauri::command]
pub async fn calendar_birthdays(window: Window, app: AppHandle) -> Result<Birthdays> {
    require_people_window(&window)?;
    spawn_blocking_result("whose birthdays there are", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        birthdays::birthdays(&conn)
    })
    .await
}

/// "No" to whether a birthday is somebody's: kept, so PM doesn't ask it again.
#[tauri::command]
pub fn not_their_birthday(
    window: Window,
    app: AppHandle,
    state: State<'_, AppState>,
    event_id: String,
    person: i64,
) -> Result<()> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    let ev = event_kept::mirrored(&conn, &event_id)?;
    event_kept::never_on(&conn, &ev, person)?;
    drop(conn);
    event_kept::announce_changed(&app);
    Ok(())
}

/// What an event was made with, once its calendar has it: `made` is the UID its create answered with.
#[tauri::command]
pub fn keep_for_new_event(
    window: Window,
    app: AppHandle,
    state: State<'_, AppState>,
    made: String,
    people: Vec<i64>,
    days: Option<i64>,
) -> Result<()> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    event_kept::keep_new(&conn, &made, &people, days)?;
    drop(conn);
    event_kept::announce_changed(&app);
    Ok(())
}

/// The reminders due today, with who is coming.
#[tauri::command]
pub fn due_event_reminders(window: Window, state: State<'_, AppState>) -> Result<Vec<DueReminder>> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    let zone = resolve_zone(&conn);
    on_events::due(&conn, &clock::today_sql_in(zone), zone)
}

/// "Got it" on a reminder: quiet until the event's next time, if it has one.
#[tauri::command]
pub fn dismiss_event_reminder(
    window: Window,
    app: AppHandle,
    state: State<'_, AppState>,
    event_id: String,
) -> Result<()> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    let ev = event_kept::mirrored(&conn, &event_id)?;
    event_kept::seen(&conn, &ev, resolve_zone(&conn))?;
    drop(conn);
    event_kept::announce_changed(&app);
    Ok(())
}
