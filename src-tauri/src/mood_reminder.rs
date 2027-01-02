// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The question how the day was, once a day at a time the person sets (#1729). Off until they do.
//!
//! It is a small window of PM's own above the others, with the five moods in it (`MoodRoot.tsx`), and no notification
//! of the computer's: those lie in a list that other people and other programs can read, and have no room for five
//! answers. One press is enough and the window goes. It comes once for a day: closing it is an answer too, and only
//! "Later" brings it back. The Focus tab keeps the question for who missed it ([`open`]).
//!
//! It doesn't come while PM is locked or records a meeting, nor for a day that has a mood already, wherever that
//! came from. PM has to be running for it, in the tray is enough.

use std::sync::Mutex;
use std::time::Duration;

use chrono::{Days as Ahead, Local, NaiveDate, NaiveDateTime, NaiveTime, Timelike};
use rusqlite::Connection;
use tauri::{AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::error::{Error, Result};
use crate::health::diary;
use crate::{db, mods, pill, settings, AppState};

/// Also named in `capabilities/mood.json`.
pub const LABEL: &str = "mood";
/// The window's name for the desktop. KWin finds it by this, so no other window of PM's has it.
const TITLE: &str = "PM asks how your day was";
const SIZE: LogicalSize<f64> = LogicalSize::new(440.0, 208.0);

/// When to ask, "HH:MM". Not there: never.
const AT: &str = "mood_reminder_at";
/// The last day that was asked about.
const ASKED: &str = "mood_reminder_asked";

const TICK: Duration = Duration::from_secs(20);
const LATER: Duration = Duration::from_secs(60 * 60);
/// Who is asked this early in the day is asked about the day before.
const STILL_LAST_NIGHT: u32 = 5;
/// Until this hour the Focus tab still asks about yesterday.
const MORNING_ENDS: u32 = 12;

/// When "Later" ends. Only as long as PM runs: after that the Focus tab has the question.
static AGAIN: Mutex<Option<NaiveDateTime>> = Mutex::new(None);

fn again() -> std::sync::MutexGuard<'static, Option<NaiveDateTime>> {
    AGAIN.lock().unwrap_or_else(|held| held.into_inner())
}

fn read_time(text: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(text, "%H:%M").ok()
}

pub fn at(conn: &Connection) -> Result<Option<NaiveTime>> {
    Ok(db::get_setting(conn, AT)?.and_then(|text| read_time(&text)))
}

/// Set the time, or turn it off. Today isn't asked about when its time has gone by: whoever sets it is there. A time
/// that is still to come today does ask, also after an earlier one was set first.
pub fn set(conn: &Connection, to: Option<&str>, now: NaiveDateTime) -> Result<()> {
    let Some(text) = to else {
        return db::delete_setting(conn, AT);
    };
    let Some(time) = read_time(text) else {
        return Err(Error::Other("That isn't a time.".into()));
    };
    db::set_setting(conn, AT, &time.format("%H:%M").to_string())?;
    match due(time, now) {
        Some(day) => db::set_setting(conn, ASKED, &day.to_string()),
        None => db::delete_setting(conn, ASKED),
    }
}

fn day_before(day: NaiveDate) -> NaiveDate {
    day.checked_sub_days(Ahead::new(1)).unwrap_or(day)
}

/// The day to ask about `now`, when it is `at` or later. Somebody who is asked after midnight means the day that has
/// just ended.
fn due(at: NaiveTime, now: NaiveDateTime) -> Option<NaiveDate> {
    let night = at.hour() < STILL_LAST_NIGHT;
    if now.time() < at || (night && now.hour() >= MORNING_ENDS) {
        return None;
    }
    Some(match night {
        true => day_before(now.date()),
        false => now.date(),
    })
}

/// The day the Focus tab asks about: the one that is due, or in the morning the one before, for who was away.
fn open_day(at: NaiveTime, now: NaiveDateTime) -> Option<NaiveDate> {
    let morning = (now.hour() < MORNING_ENDS).then(|| day_before(now.date()));
    due(at, now).or(morning)
}

/// The day without a mood that PM may ask about now. Nothing is asked while the reminder is off.
pub fn open(conn: &Connection, now: NaiveDateTime) -> Result<Option<NaiveDate>> {
    let Some(at) = at(conn)? else {
        return Ok(None);
    };
    match open_day(at, now) {
        Some(day) if !diary::has(conn, day)? => Ok(Some(day)),
        _ => Ok(None),
    }
}

/// Whether the window comes now. It was asked about that day when this says yes.
fn take(conn: &Connection, now: NaiveDateTime) -> Result<bool> {
    let Some(day) = at(conn)?.and_then(|at| due(at, now)) else {
        return Ok(false);
    };
    let asked = db::get_setting(conn, ASKED)?.is_some_and(|last| last == day.to_string());
    let mut again = again();
    if (asked && !again.is_some_and(|until| now >= until)) || diary::has(conn, day)? {
        return Ok(false);
    }
    *again = None;
    db::set_setting(conn, ASKED, &day.to_string())?;
    Ok(true)
}

/// Ask again in an hour, if the day isn't over by then.
pub fn later(app: &AppHandle) {
    *again() = Some(Local::now().naive_local() + LATER);
    close(app);
}

pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(TICK).await;
            if may_ask(&app) {
                if let Err(e) = show(&app).await {
                    eprintln!("[mood] the question couldn't be shown: {e}");
                }
            }
        }
    });
}

/// Whether the window comes now. A locked PM asks nothing, and takes a question away that is there.
fn may_ask(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    if settings::app_locked_for_mods(&state).unwrap_or(true) {
        close(app);
        return false;
    }
    if app.state::<crate::speech::recorder::Recorder>().is_on() || !crate::commands::owns_vault(app)
    {
        return false;
    }
    let taken = match state.conn() {
        Ok(conn) => take(&conn, Local::now().naive_local()).unwrap_or(false),
        Err(_) => false,
    };
    taken
}

/// A `WebviewWindow` as the pill's ([`crate::pill`]), so only ever built from async code. It doesn't take the
/// keyboard: somebody may be typing.
async fn show(app: &AppHandle) -> Result<()> {
    let failed = |e: tauri::Error| Error::Other(e.to_string());
    if app.get_webview_window(LABEL).is_some() {
        return Ok(());
    }
    let builder =
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?window=mood".into()))
            .title(TITLE)
            .inner_size(SIZE.width, SIZE.height)
            .resizable(cfg!(target_os = "linux"))
            .decorations(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .focused(false)
            .accept_first_mouse(true)
            .visible(false);
    let window = mods::build_window(builder, app, mods::Role::NoMods)?;
    pill::fit(&window, SIZE)?;
    #[cfg(target_os = "linux")]
    if pill::on_wayland() {
        use crate::open_anywhere::kwin;
        let ready = kwin::ready(TITLE, kwin::Place::Top, true).await;
        window.show().map_err(failed)?;
        if let Some(ready) = ready {
            ready.held().await;
        }
        return Ok(());
    }
    pill::put(&window, None, SIZE);
    window.show().map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::health::diary::Draft;

    const KEY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn when(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn clock(text: &str) -> NaiveTime {
        read_time(text).unwrap()
    }

    fn store(at: &str) -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        set(&conn, Some(at), when("2026-05-01 08:00")).unwrap();
        (dir, conn)
    }

    fn log(conn: &Connection, on: &str) {
        let tx = conn.unchecked_transaction().unwrap();
        let entry = Draft {
            id: None,
            day: day(on),
            time: None,
            step: 4,
            activities: Vec::new(),
            note: String::new(),
        };
        diary::save(&tx, &entry, day("2026-06-01"), 1).unwrap();
        tx.commit().unwrap();
    }

    #[test]
    fn the_day_is_the_one_that_ends() {
        let asks = |at: &str, now: &str| due(clock(at), when(now));
        assert_eq!(asks("20:00", "2026-05-02 19:59"), None);
        assert_eq!(asks("20:00", "2026-05-02 20:00"), Some(day("2026-05-02")));
        assert_eq!(asks("20:00", "2026-05-03 00:10"), None);
        assert_eq!(asks("00:30", "2026-05-03 00:30"), Some(day("2026-05-02")));
        assert_eq!(asks("00:30", "2026-05-03 12:00"), None);
    }

    /// One test, since "Later" is one for the whole of PM.
    #[test]
    fn it_asks_once_a_day_unless_later_was_pressed() {
        let (_dir, conn) = store("20:00");
        let asks = |now: &str| take(&conn, when(now)).unwrap();
        assert!(!asks("2026-05-02 12:00"));
        assert!(asks("2026-05-02 20:00"));
        assert!(!asks("2026-05-02 20:01"));
        *again() = Some(when("2026-05-02 21:00"));
        assert!(!asks("2026-05-02 20:59"));
        assert!(asks("2026-05-02 21:00"));
        assert!(!asks("2026-05-02 21:01"));
        // A computer that slept through it asks when it is back, on the same day.
        assert!(asks("2026-05-03 23:40"));
        log(&conn, "2026-05-04");
        assert!(!asks("2026-05-04 20:00"));
        set(&conn, None, when("2026-05-05 08:00")).unwrap();
        assert!(!asks("2026-05-05 20:00"));
    }

    #[test]
    fn setting_a_time_that_has_gone_by_asks_from_tomorrow_on() {
        let (_dir, conn) = store("20:00");
        set(&conn, Some("19:00"), when("2026-05-02 21:00")).unwrap();
        let asked = db::get_setting(&conn, ASKED).unwrap();
        assert_eq!(asked.as_deref(), Some("2026-05-02"));
        set(&conn, Some("21:30"), when("2026-05-02 21:00")).unwrap();
        assert_eq!(db::get_setting(&conn, ASKED).unwrap(), None);
        set(&conn, Some("19:00"), when("2026-05-02 21:00")).unwrap();
        assert!(set(&conn, Some("25:00"), when("2026-05-02 21:00")).is_err());
        assert_eq!(at(&conn).unwrap(), Some(clock("19:00")));
    }

    #[test]
    fn focus_keeps_the_question_until_noon() {
        let (_dir, conn) = store("20:00");
        let asks = |now: &str| open(&conn, when(now)).unwrap();
        assert_eq!(asks("2026-05-02 20:05"), Some(day("2026-05-02")));
        assert_eq!(asks("2026-05-03 09:00"), Some(day("2026-05-02")));
        assert_eq!(asks("2026-05-03 12:00"), None);
        log(&conn, "2026-05-02");
        assert_eq!(asks("2026-05-03 09:00"), None);
        set(&conn, None, when("2026-05-03 09:00")).unwrap();
        assert_eq!(asks("2026-05-03 20:05"), None);
    }
}
