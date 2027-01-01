// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Power saving: one switch, pressed by the person or thrown when a laptop is unplugged, and the list of
//! what PM then does less of. The person ticks that list; nothing is saved that they can't see there.
//!
//! When it starts by itself is decided by the latch of the On battery rule ([`crate::power`]), a second one
//! fed by the same readings ([`crate::local_ai::spawn_power_watcher`]), so that there is one way of telling
//! what "unplugged" means. The two also share their "how soon" ([`set_when`], [`level_of_models`]): a person
//! chooses it once. What that rule does, moving a model's work to the cloud, stays its own, with its own yes.
//!
//! Whoever could do less asks [`on`], which reads one number and takes no lock. Something the person asked for
//! is never held back by it: a press on refresh, an import, a question.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::{Error, Result};
use crate::power::{self, Hold, Look, PowerReading, PowerSource, PowerState, PowerTracker};
use crate::{db, llm_gateway, AppState};

/// Told to the page when power saving began, ended or was set otherwise.
pub const CHANGED: &str = "power://saving";

/// `settings`: whether it starts by itself on battery.
const AUTO_KEY: &str = "power_saving_auto";
/// `settings`: at which charge, as [`power::THRESHOLD_KEY`] says it.
const LEVEL_KEY: &str = "power_saving_level";
/// `settings`: the person switched it on, and it stays on until they switch it off.
const NOW_KEY: &str = "power_saving_now";
/// `settings`: what is ticked, by its words with commas between them. Absent is everything.
const WHAT_KEY: &str = "power_saving_what";

/// How much longer PM waits between two looks at the files, calendars and contacts.
const SELDOMER: u32 = 4;
/// How long after it was due a backup is made all the same.
pub const BACKUP_WAITS: chrono::TimeDelta = chrono::TimeDelta::days(2);

/// One thing PM can do less of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Save {
    /// Files are read one at a time with pauses, and what can wait of it waits.
    Files = 1,
    /// Mail, calendars, contacts and connected files are looked at less often.
    Checks = 2,
    /// The model on this computer does nothing by itself.
    Models = 4,
    /// A backup that came due waits for the plug, for [`BACKUP_WAITS`] at most.
    Backups = 8,
    /// Nothing moves. The page's.
    Motion = 16,
    /// No light under the mouse, no marks, no blurred glass. The page's.
    Light = 32,
}

const ALL: [(Save, &str); 6] = [
    (Save::Files, "files"),
    (Save::Checks, "checks"),
    (Save::Models, "models"),
    (Save::Backups, "backups"),
    (Save::Motion, "motion"),
    (Save::Light, "light"),
];

/// Some of [`Save`], none of them or all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Saves(u8);

impl Saves {
    const NONE: Self = Self(0);
    const EVERYTHING: Self = Self(63);

    fn has(self, what: Save) -> bool {
        self.0 & what as u8 != 0
    }

    /// As stored. A word PM doesn't know is a newer PM's, and is left out.
    fn read(stored: Option<&str>) -> Self {
        let Some(stored) = stored else {
            return Self::EVERYTHING;
        };
        let ticked = |word: &str| stored.split(',').any(|s| s.trim() == word);
        Self(
            ALL.iter()
                .filter(|(_, word)| ticked(word))
                .fold(0, |sum, (what, _)| sum | *what as u8),
        )
    }

    /// As the page sends them: a word PM doesn't know is refused.
    fn of_words(words: &[String]) -> Result<Self> {
        if words.iter().any(|w| ALL.iter().all(|(_, word)| word != w)) {
            return Err(Error::Other("unknown power saving choice".into()));
        }
        Ok(Self::read(Some(&words.join(","))))
    }

    fn words(self) -> Vec<&'static str> {
        ALL.iter()
            .filter(|(what, _)| self.has(*what))
            .map(|(_, word)| *word)
            .collect()
    }
}

/// What is being saved on at this moment. One per app, for the many that ask and hold only a connection, or
/// nothing at all.
static SAVING: AtomicU8 = AtomicU8::new(0);

/// Whether PM does less of `what` now.
pub fn on(what: Save) -> bool {
    Saves(SAVING.load(Ordering::Relaxed)).has(what)
}

/// How long to wait between two looks by PM itself, where it is `every` otherwise.
pub fn between_looks(every: Duration) -> Duration {
    stretched(every, on(Save::Checks))
}

fn stretched(every: Duration, saving: bool) -> Duration {
    if saving {
        every * SELDOMER
    } else {
        every
    }
}

/// The choices, as the store has them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Choices {
    pub auto: bool,
    pub level: u8,
    pub wait: u8,
    pub now: bool,
    pub what: Saves,
}

impl Choices {
    /// A store nobody chose anything in.
    const UNSET: Self = Self {
        auto: false,
        level: power::ANY_CHARGE,
        wait: power::DEFAULT_WAIT,
        now: false,
        what: Saves::EVERYTHING,
    };

    pub fn read(conn: &Connection) -> Result<Self> {
        let level = db::get_setting(conn, LEVEL_KEY)?;
        Ok(Self {
            auto: db::get_bool(conn, AUTO_KEY, false)?,
            level: level
                .as_deref()
                .map_or(power::ANY_CHARGE, |s| power::threshold_from(Some(s))),
            wait: power::wait_from(db::get_setting(conn, power::WAIT_KEY)?.as_deref()),
            now: db::get_bool(conn, NOW_KEY, false)?,
            what: Saves::read(db::get_setting(conn, WHAT_KEY)?.as_deref()),
        })
    }

    /// The level for the latch, where 0 is never.
    fn trigger(self) -> u8 {
        if self.auto {
            self.level
        } else {
            0
        }
    }
}

/// The charge the models move at where the person chose none for them: the one power saving starts at, so
/// that there is one "how soon". Without it, PM's own default.
pub fn level_of_models(conn: &Connection) -> Result<u8> {
    let stored = db::get_setting(conn, power::THRESHOLD_KEY)?;
    let choices = Choices::read(conn)?;
    Ok(match stored {
        None if choices.auto => choices.level,
        stored => power::threshold_from(stored.as_deref()),
    })
}

/// A "how soon" chosen for the models counts for power saving too, once that starts by itself. "Never" is
/// about the models alone.
pub fn follow_models(conn: &Connection, level: u8) -> Result<()> {
    if level > 0 && db::get_bool(conn, AUTO_KEY, false)? {
        db::set_setting(conn, LEVEL_KEY, &level.to_string())?;
    }
    Ok(())
}

/// Choose when power saving starts by itself, for the models that move then as well. Models that never move
/// go on never moving.
fn set_when(conn: &Connection, auto: bool, level: u8) -> Result<()> {
    db::set_bool(conn, AUTO_KEY, auto)?;
    if !auto {
        return Ok(());
    }
    let level = match power::clamp_threshold(level) {
        0 => power::ANY_CHARGE,
        level => level,
    }
    .to_string();
    db::set_setting(conn, LEVEL_KEY, &level)?;
    let moves = db::get_setting(conn, power::THRESHOLD_KEY)?;
    if moves.is_some_and(|stored| power::threshold_from(Some(&stored)) > 0) {
        db::set_setting(conn, power::THRESHOLD_KEY, &level)?;
    }
    Ok(())
}

/// Who switched it on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    You,
    Battery,
}

/// What PM knows of it while it runs, one per app (in `AppState`). Its lock is a leaf: nothing is taken, the
/// store least of all, while it is held.
pub struct Saver(Mutex<State>);

struct State {
    latch: PowerTracker,
    choices: Choices,
}

impl Default for Saver {
    fn default() -> Self {
        Self(Mutex::new(State {
            latch: PowerTracker::default(),
            choices: Choices::UNSET,
        }))
    }
}

impl State {
    fn why(&self, now: Instant, wall: Option<SystemTime>) -> Option<Why> {
        if self.choices.now {
            return Some(Why::You);
        }
        let low = self.latch.snapshot_at(now, wall).state == PowerState::BatteryLow;
        (self.choices.auto && low).then_some(Why::Battery)
    }

    fn learn(&mut self, choices: Choices, now: Instant) {
        self.latch.apply_wait(choices.wait);
        self.latch.apply_threshold(choices.trigger(), now);
        self.choices = choices;
    }

    /// Switch it off although it started by itself: until the plug is back.
    fn not_now(&mut self, now: Instant) {
        self.latch.say(Hold::Here, now);
    }
}

impl Saver {
    fn with<T>(&self, work: impl FnOnce(&mut State) -> T) -> T {
        work(
            &mut self
                .0
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
    }

    /// The choices of the store that is open. Without one, the last that were known stay.
    pub fn learn(&self, choices: Choices, now: Instant) {
        self.with(|s| s.learn(choices, now));
    }

    /// One look at the machine, from the watcher.
    pub fn observe(&self, reading: PowerReading, wall: SystemTime, now: Instant) {
        self.with(|s| {
            s.latch.observe_wall(wall, now);
            let level = s.choices.trigger();
            s.latch.observe(reading, Some(level), now);
        });
    }

    /// How soon the watcher should look again for this, and nothing where it has nothing to tell.
    pub fn next_look(&self, now: Instant) -> Option<Look> {
        self.with(|s| s.choices.auto.then(|| s.latch.next_look(now)))
    }

    fn saves(&self, now: Instant) -> Saves {
        let wall = Some(SystemTime::now());
        self.with(|s| s.why(now, wall).map_or(Saves::NONE, |_| s.choices.what))
    }
}

/// The sooner of two looks. A look at the plug alone comes as often, and the watcher reads everything when
/// that changed.
pub fn sooner(a: Look, b: Option<Look>) -> Look {
    let Some(b) = b else { return a };
    match (a, b) {
        (Look::Full(x), Look::Full(y)) => Look::Full(x.min(y)),
        (Look::Plug(x), Look::Plug(y)) => Look::Plug(x.min(y)),
        // A short one of everything is a count that ends; a long one is the ordinary rhythm.
        (Look::Full(full), plug @ Look::Plug(_)) | (plug @ Look::Plug(_), Look::Full(full)) => {
            if full < power::POLL {
                Look::Full(full)
            } else {
                plug
            }
        }
    }
}

/// Bring what PM does in line with what was learned or seen: called after either. Tells the page when
/// something is different, and does what belongs to the beginning and the end of it.
pub fn settle(app: &AppHandle) {
    let state = app.state::<AppState>();
    let now = Instant::now();
    let saves = state.saver.saves(now);
    let before = Saves(SAVING.swap(saves.0, Ordering::SeqCst));
    if before == saves {
        return;
    }
    let began = |what| saves.has(what) && !before.has(what);
    let ended = |what| before.has(what) && !saves.has(what);
    // The models that may move do, without waiting for a charge of their own. Nothing on mains, and nothing
    // for one the person never lets move: `power_say` and the yes of each role see to that.
    if began(Save::Models) && state.local_ai.power_say(Hold::Cloud, now) {
        llm_gateway::ping_status(app);
    }
    if ended(Save::Models) {
        crate::chat_summary::catch_up(app);
        crate::chat_title::catch_up(app);
        crate::chat_prefs::catch_up(app);
    }
    if ended(Save::Files) {
        state.copies_wanted.notify_one();
    }
    let _ = app.emit(CHANGED, ());
}

/// Read the open store's choices and act on them.
fn learn_and_settle(app: &AppHandle, choices: Choices) {
    let state = app.state::<AppState>();
    state.saver.learn(choices, Instant::now());
    settle(app);
    let _ = app.emit(CHANGED, ());
    // Also wakes the watcher, which looks again at once.
    state.local_ai.power_apply_wait(choices.wait);
}

/// Everything the page shows of it.
#[derive(Serialize, Debug)]
pub struct View {
    /// Why it is on, or nothing while it is off.
    pub why: Option<Why>,
    pub auto: bool,
    pub level: u8,
    pub wait: u8,
    /// What is ticked, whether it is on or not.
    pub what: Vec<&'static str>,
    /// What is saved on now.
    pub saving: Vec<&'static str>,
    /// Switched off by the person although this computer is on battery, until the plug is back.
    pub held: bool,
    pub source: PowerSource,
    pub percent: Option<u8>,
    pub has_battery: bool,
}

#[tauri::command]
pub async fn power_saving(app: AppHandle) -> Result<View> {
    let state = app.state::<AppState>();
    let choices = Choices::read(&*state.conn()?)?;
    // What the watcher saw last, unless it has nothing to watch for.
    let reading = match crate::local_ai::read_power_now(&state.local_ai).await {
        Some(reading) => reading,
        None => state
            .saver
            .with(|s| s.latch.snapshot_at(Instant::now(), None).reading),
    };
    let (why, held) = state.saver.with(|s| {
        let snap = s.latch.snapshot_at(Instant::now(), None);
        (
            s.why(Instant::now(), Some(SystemTime::now())),
            snap.hold == Some(Hold::Here),
        )
    });
    Ok(View {
        why,
        auto: choices.auto,
        level: choices.level,
        wait: choices.wait,
        what: choices.what.words(),
        saving: why.map_or(Vec::new(), |_| choices.what.words()),
        held: held && choices.auto && reading.source == PowerSource::Battery,
        source: reading.source,
        percent: reading.percent,
        has_battery: reading.has_battery,
    })
}

/// Choose when it starts by itself and what it saves on. What isn't given stays.
#[tauri::command]
pub fn set_power_saving(
    app: AppHandle,
    auto: Option<bool>,
    level: Option<u8>,
    wait: Option<u8>,
    what: Option<Vec<String>>,
) -> Result<()> {
    let what = what.as_deref().map(Saves::of_words).transpose()?;
    let (choices, models) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        let old = Choices::read(&tx)?;
        if auto.is_some() || level.is_some() {
            set_when(&tx, auto.unwrap_or(old.auto), level.unwrap_or(old.level))?;
        }
        if let Some(wait) = wait {
            db::set_setting(&tx, power::WAIT_KEY, &wait.min(power::MAX_WAIT).to_string())?;
        }
        if let Some(what) = what {
            db::set_setting(&tx, WHAT_KEY, &what.words().join(","))?;
        }
        tx.commit()?;
        (Choices::read(&conn)?, level_of_models(&conn)?)
    };
    let state = app.state::<AppState>();
    state.local_ai.power_apply_threshold(models, Instant::now());
    state.local_ai.power_apply_wait(choices.wait);
    llm_gateway::ping_status(&app);
    learn_and_settle(&app, choices);
    Ok(())
}

/// Switch it on or off now. On, it stays until it is switched off; on battery, where it would be on by itself
/// but for an earlier "off", that is taken back instead. Off, it stays off until the plug was in once.
#[tauri::command]
pub fn save_power_now(app: AppHandle, on: bool) -> Result<()> {
    let state = app.state::<AppState>();
    let now = Instant::now();
    let by_itself = on
        && state.saver.with(|s| {
            let held = s.latch.snapshot_at(now, None).hold == Some(Hold::Here);
            held && s.choices.auto && s.latch.say(Hold::Cloud, now)
        });
    let choices = {
        let conn = state.conn()?;
        db::set_bool(&conn, NOW_KEY, on && !by_itself)?;
        Choices::read(&conn)?
    };
    if !on {
        state.saver.with(|s| s.not_now(now));
        // The models that moved with it come back with it.
        if self::on(Save::Models) && state.local_ai.power_say(Hold::Here, now) {
            llm_gateway::ping_status(&app);
        }
    }
    learn_and_settle(&app, choices);
    Ok(())
}

#[cfg(test)]
#[path = "power_saving_tests.rs"]
mod tests;
