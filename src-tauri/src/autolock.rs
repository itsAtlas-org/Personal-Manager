// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM locks itself again while it runs, where the app lock ([`crate::applock`]) is on: after a time
//! without input in PM, when the computer sleeps, locks or turns its screen off, and when the person says
//! so. Each of them is [`lock`], so they all do the same:
//!
//! 1. The pages are told first ([`CHANGED`]), and cover themselves at once (`src/components/AppLockCover`).
//!    What is under the cover stays as it was, or a mail half written would be lost.
//! 2. The mods' frames save what they hold (`mods::suspend`), which takes [`SUSPEND_DEADLINE`] at most.
//! 3. PM counts as locked (`AppState::app_unlocked`), which mods, connected apps and whatever opens a
//!    window ask about.
//!
//! What PM does by itself goes on behind it: syncing, backups, a meeting that is being recorded.
//!
//! **Input** is what a page saw of a key, a button, the wheel or the pointer ([`app_lock_input`]), a mod's
//! frame included (`mods/frame_input.js`), and words spoken to PM. What happens by itself is none.
//!
//! **The computer's own lock** is heard from each system in its own way (`autolock/linux.rs`, `macos.rs`,
//! `windows.rs`). A sleep that nobody told of shows in the clock: a look that took far longer than it was
//! set for slept through it ([`slept`]).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::error::{Error, Result};
use crate::identity::{self, What};
use crate::mods::refresh;
use crate::mods::suspend::SUSPEND_DEADLINE;
use crate::{db, settings, tray, AppState};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "linux")]
use linux as computer;
#[cfg(target_os = "macos")]
use macos as computer;
#[cfg(target_os = "windows")]
use windows as computer;

/// Told to every window: whether PM is locked now. What locks at the start says nothing, the pages ask then.
pub const CHANGED: &str = "applock://changed";

/// `settings`: after how many minutes without input. 0 is never.
const AFTER_KEY: &str = "app_lock_after_minutes";
/// `settings`: whether PM locks when the computer does.
const WITH_COMPUTER_KEY: &str = "app_lock_with_computer";

/// What may be chosen for [`AFTER_KEY`].
const AFTER: [u32; 7] = [5, 10, 15, 30, 60, 120, 0];
const AFTER_UNSET: u32 = 15;

/// What the computer says of itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Says {
    /// It is about to sleep.
    Sleeps,
    /// It was locked, or its screen turned off.
    Locks,
}

/// The longest wait between two looks while PM could lock itself.
const LOOK: Duration = Duration::from_secs(30);
/// The same while it couldn't. What changes that wakes the loop, except another vault opening.
const LOOK_OFF: Duration = Duration::from_secs(60);
/// How much longer than it was set for a look may take before the computer must have slept.
const SLEPT: Duration = Duration::from_secs(15);

/// When PM locks itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Rules {
    /// Minutes without input, or 0 for never.
    pub after_minutes: u32,
    /// When the computer sleeps, locks or turns its screen off.
    pub with_computer: bool,
}

impl Rules {
    pub fn read(conn: &Connection) -> Result<Self> {
        let after = db::get_setting(conn, AFTER_KEY)?.and_then(|v| v.parse().ok());
        Ok(Self {
            after_minutes: after.filter(|m| AFTER.contains(m)).unwrap_or(AFTER_UNSET),
            with_computer: db::get_bool(conn, WITH_COMPUTER_KEY, true)?,
        })
    }

    /// Whether PM would stay open where it locks itself now.
    fn looser_than(self, now: Self) -> bool {
        let minutes = |rules: Self| match rules.after_minutes {
            0 => u32::MAX,
            some => some,
        };
        minutes(self) > minutes(now) || (now.with_computer && !self.with_computer)
    }

    fn write(self, conn: &Connection) -> Result<()> {
        db::set_setting(conn, AFTER_KEY, &self.after_minutes.to_string())?;
        db::set_bool(conn, WITH_COMPUTER_KEY, self.with_computer)
    }
}

/// In [`AppState`].
#[derive(Default)]
pub struct AutoLock {
    /// [`since_boot`] at the last input, in milliseconds.
    input: AtomicU64,
    /// Something changed that the loop waits by.
    look: tokio::sync::Notify,
    /// One lock at a time, and no unlock in the middle of one: it would be undone by the lock's end.
    turn: tokio::sync::Mutex<()>,
    /// The system couldn't ask the person, so PM may be opened without ([`open_without_verifying`]).
    nobody_to_ask: AtomicBool,
    /// The small window was up when PM locked.
    panel_was_up: AtomicBool,
}

impl AutoLock {
    /// Somebody is at PM.
    pub fn input(&self) {
        let now = u64::try_from(since_boot().as_millis()).unwrap_or(u64::MAX);
        self.input.store(now, Ordering::Relaxed);
    }

    fn idle(&self) -> Duration {
        since_boot().saturating_sub(Duration::from_millis(self.input.load(Ordering::Relaxed)))
    }

    /// The lock, its rules or whether PM is open changed.
    pub fn look_again(&self) {
        self.look.notify_one();
    }

    /// Waits for a lock that is under way.
    pub async fn settled(&self) {
        let _ = self.turn.lock().await;
    }

    /// Nobody unlocks PM, nor does it lock, while this is held.
    pub async fn one_at_a_time(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.turn.lock().await
    }

    /// What came of asking the person to unlock PM. `asked` is false when the system couldn't.
    pub fn was_asked(&self, asked: bool) {
        self.nobody_to_ask.store(!asked, Ordering::SeqCst);
    }
}

/// How long the computer has been on, asleep or not.
#[cfg(unix)]
pub fn since_boot() -> Duration {
    // `Instant` stands still during a sleep on both.
    #[cfg(target_os = "linux")]
    const CLOCK: libc::clockid_t = libc::CLOCK_BOOTTIME;
    #[cfg(not(target_os = "linux"))]
    const CLOCK: libc::clockid_t = libc::CLOCK_MONOTONIC_RAW;
    let mut now = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `now` is a timespec of ours that the call fills in.
    unsafe { libc::clock_gettime(CLOCK, &mut now) };
    Duration::new(
        u64::try_from(now.tv_sec).unwrap_or(0),
        u32::try_from(now.tv_nsec).unwrap_or(0),
    )
}

/// Since PM first asked. Windows' clock goes on during a sleep.
#[cfg(windows)]
pub fn since_boot() -> Duration {
    static FIRST: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    FIRST.get_or_init(std::time::Instant::now).elapsed()
}

#[derive(Debug, PartialEq, Eq)]
enum Next {
    Lock,
    Look(Duration),
}

/// What to do after `idle` without input.
fn next(rules: Rules, idle: Duration) -> Next {
    if rules.after_minutes == 0 {
        return Next::Look(LOOK);
    }
    let left = Duration::from_secs(u64::from(rules.after_minutes) * 60).saturating_sub(idle);
    if left.is_zero() {
        Next::Lock
    } else {
        Next::Look(left.min(LOOK))
    }
}

/// Whether the computer slept during a wait of `set` that took `took`.
pub(crate) fn slept(set: Duration, took: Duration) -> bool {
    took > set + SLEPT
}

/// PM's rules while it could lock itself: the lock is on, works here, and PM is open. `None` otherwise, and
/// while the store is closed.
async fn armed(app: &AppHandle) -> Option<Rules> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if !settings::app_lock_armed(&state).ok()? {
            return None;
        }
        let conn = state.conn().ok()?;
        Rules::read(&conn).ok()
    })
    .await
    .ok()
    .flatten()
}

/// Watch the time and the computer. Called once, when the windows are there.
pub fn spawn(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.autolock.input();
    let told = {
        let app = app.clone();
        move |says| {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if armed(&app).await.is_some_and(|rules| rules.with_computer) {
                    lock(&app).await;
                }
                if says == Says::Sleeps {
                    app.state::<AppState>().closing.slept();
                }
            });
        }
    };
    if let Err(e) = computer::watch(app, told) {
        eprintln!("app lock: PM can't hear this computer lock ({e})");
    }

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        loop {
            let rules = armed(&app).await;
            tray::offer_lock(&app, rules.is_some());
            if tray::recording() {
                // Whoever sits in a meeting isn't away.
                state.autolock.input();
            }
            let wait = match rules.map(|rules| next(rules, state.autolock.idle())) {
                Some(Next::Lock) => {
                    lock(&app).await;
                    continue;
                }
                Some(Next::Look(wait)) => wait,
                None => LOOK_OFF,
            };
            let began = since_boot();
            let woken = tokio::time::timeout(wait, state.autolock.look.notified()).await;
            let took = since_boot().saturating_sub(began);
            if woken.is_err() && slept(wait, took) && rules.is_some_and(|rules| rules.with_computer)
            {
                lock(&app).await;
                state.closing.slept();
            }
        }
    });
}

/// Have the computer wait for PM before it sleeps, for a few seconds at most, or not any more. Only Linux can
/// be asked to: a Mac and Windows say that they sleep and give no more than a moment.
pub(crate) async fn hold_off_sleep(on: bool) {
    #[cfg(target_os = "linux")]
    linux::hold_off_sleep(on).await;
    #[cfg(not(target_os = "linux"))]
    let _ = on;
}

/// Lock PM. False when there is nothing to lock: the app lock is off, can't work here, or is locked already.
pub async fn lock(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let _turn = state.autolock.turn.lock().await;
    if armed(app).await.is_none() {
        return false;
    }
    let _ = app.emit(CHANGED, true);
    let panel = app.get_webview_window(tray::BRIEFING_LABEL);
    if panel.is_some_and(|w| w.is_visible().unwrap_or(false)) {
        state.autolock.panel_was_up.store(true, Ordering::SeqCst);
        let _ = tray::set_briefing_window_visible(app, false);
    }
    for window in app.webview_windows().keys() {
        crate::speech::out_of_sight(app, window);
    }
    if app
        .try_state::<crate::mods::runtime::ModRuntime>()
        .is_some()
    {
        use crate::mods::api::events::SuspendReason;
        use crate::mods::runtime::Audience;
        crate::mods::suspend::suspend(
            app,
            Audience::Everyone,
            SuspendReason::Locked,
            SUSPEND_DEADLINE,
        )
        .await;
    }
    state.app_unlocked.store(false, Ordering::SeqCst);
    state.closing.hidden();
    state.identity.forget();
    state.autolock.nobody_to_ask.store(false, Ordering::SeqCst);
    if let Some(runtime) = app.try_state::<crate::mods::runtime::ModRuntime>() {
        // No call of a mod's that is under way goes on.
        runtime.bump_all();
    }
    crate::mods::mcp::supervisor::on_lock(app);
    state.autolock.look_again();
    true
}

/// PM is open: the person was asked and it's them, or nobody could be asked.
pub fn opened(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.app_unlocked.store(true, Ordering::SeqCst);
    state.closing.shown();
    state.autolock.input();
    state.autolock.look_again();
    let _ = app.emit(CHANGED, false);
    // Mods were refused while PM was locked, and what asked for them then has an old answer.
    refresh::emit_changed(app, refresh::CHANGED_UNLOCKED);
    if state.autolock.panel_was_up.swap(false, Ordering::SeqCst) {
        let _ = tray::set_briefing_window_visible(app, true);
    }
}

/// "Lock PM", from the tray, the command palette and Settings. False when there is nothing to lock.
#[tauri::command]
pub async fn lock_app(app: AppHandle) -> Result<bool> {
    Ok(lock(&app).await)
}

/// Somebody is at this window. The page says so a few times a minute at most.
#[tauri::command]
pub fn app_lock_input(state: State<'_, AppState>) {
    state.autolock.input();
}

/// When PM locks itself. Refused while it is locked, as the lock's switch is, and less than before needs the
/// person.
#[tauri::command]
pub async fn set_app_lock_rules(
    app: AppHandle,
    state: State<'_, AppState>,
    after_minutes: u32,
    with_computer: bool,
) -> Result<()> {
    if !AFTER.contains(&after_minutes) {
        return Err(Error::Other(
            "PM can't lock itself after that long. Choose one of the times in the list.".into(),
        ));
    }
    let wanted = Rules {
        after_minutes,
        with_computer,
    };
    let now = Rules::read(&*state.conn()?)?;
    if wanted.looser_than(now) {
        identity::confirm(&app, What::LoosenLock).await?;
    }
    settings::refuse_while_locked(&state)?;
    wanted.write(&*state.conn()?)?;
    state.autolock.look_again();
    Ok(())
}

/// Open PM although nobody could be asked. Only right after the system said that it can't ask: the lock
/// guards the window, and a broken sensor must not keep the person out.
#[tauri::command]
pub fn open_without_verifying(app: AppHandle, state: State<'_, AppState>) -> Result<()> {
    if !state.autolock.nobody_to_ask.swap(false, Ordering::SeqCst) {
        return Err(Error::Other(
            "This computer can check that it's you, so PM stays locked.".into(),
        ));
    }
    opened(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), &"ab".repeat(32)).unwrap();
        (dir, conn)
    }

    const fn rules(after_minutes: u32) -> Rules {
        Rules {
            after_minutes,
            with_computer: true,
        }
    }

    #[test]
    fn unset_rules_lock_with_the_computer_and_after_a_quarter_of_an_hour() {
        let (_dir, conn) = store();
        assert_eq!(Rules::read(&conn).unwrap(), rules(15));
        let chosen = Rules {
            after_minutes: 0,
            with_computer: false,
        };
        chosen.write(&conn).unwrap();
        assert_eq!(Rules::read(&conn).unwrap(), chosen);
        // What PM never offered counts as not chosen, or a typo in the store could mean "never".
        db::set_setting(&conn, AFTER_KEY, "7").unwrap();
        assert_eq!(Rules::read(&conn).unwrap().after_minutes, 15);
    }

    #[test]
    fn a_longer_time_and_leaving_out_the_computer_are_looser() {
        assert!(rules(10).looser_than(rules(5)));
        assert!(rules(0).looser_than(rules(120)), "never");
        assert!(!rules(5).looser_than(rules(0)));
        assert!(!rules(5).looser_than(rules(5)));
        let alone = Rules {
            after_minutes: 5,
            with_computer: false,
        };
        assert!(alone.looser_than(rules(5)));
        assert!(!rules(5).looser_than(alone));
    }

    #[test]
    fn pm_locks_once_the_time_without_input_is_over_and_looks_no_later_than_that() {
        let min = |m: u64| Duration::from_secs(m * 60);
        assert_eq!(next(rules(5), Duration::ZERO), Next::Look(LOOK));
        let almost = min(5) - Duration::from_secs(7);
        assert_eq!(
            next(rules(5), almost),
            Next::Look(Duration::from_secs(7)),
            "the last look is set for the end"
        );
        assert_eq!(next(rules(5), min(5)), Next::Lock);
        assert_eq!(next(rules(120), min(119)), Next::Look(LOOK));
        assert_eq!(next(rules(0), min(60 * 24)), Next::Look(LOOK), "never");
    }

    #[test]
    fn a_look_that_took_far_too_long_was_a_sleep() {
        assert!(!slept(LOOK, LOOK + Duration::from_secs(2)));
        assert!(slept(LOOK, LOOK + Duration::from_secs(60)));
        assert!(slept(
            Duration::from_secs(1),
            Duration::from_secs(8 * 60 * 60)
        ));
    }

    #[test]
    fn input_starts_the_time_again() {
        let lock = AutoLock::default();
        #[cfg(unix)]
        assert!(lock.idle() > Duration::from_secs(1), "nobody was there yet");
        lock.input();
        assert!(lock.idle() < Duration::from_secs(1));
    }
}
