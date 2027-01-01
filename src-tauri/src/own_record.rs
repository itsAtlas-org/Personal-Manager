// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own record: what failed, what was slow, and how each run ended (INVARIANTS.md I-50). It is for the
//! person, and for whoever they hand a report made from it to. Nothing here sends anything.
//!
//! What comes in: every line PM writes to stderr (the crate's own `eprintln!`, `lib.rs`), every panic, and from
//! the page each call that failed or took long, each error nobody caught, and each time a window stood still.
//! What the person does in PM comes in too, but only once they said yes to that ([`records_actions`]). What they
//! ask the assistant is a log of its own, with its own switch ([`asked`]).
//!
//! An entry has two halves. `what`, `place` and `screen` come from fixed lists: a command's name, a format text
//! as it stands in the code, a file and a line, a tab. `words` is the rest, an error as it was said, which can
//! name a file or a project. The words stay in the encrypted store. The report to send never has them, the one the
//! person makes for themselves does when they tick that ([`report`]).
//!
//! [`note`] must never get in the way: it puts the entry in a short queue in memory, and a thread of its own
//! writes the queue to the store every few seconds, when one is open ([`store`]). [`last_run`] is the small
//! file beside it that is there without a store: whether the last run ended, and whether recording is on.
//!
//! This module's own lines use `std::eprintln!`, or a failure to write would be written about.

use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::error::Result;
use crate::AppState;

pub(crate) mod asked;
pub(crate) mod last_run;
pub(crate) mod report;
pub(crate) mod store;

#[cfg(test)]
mod tests;

/// How often what waits in memory is written down.
const WRITE_EVERY: Duration = Duration::from_secs(5);
/// How many entries wait at most, while no store is open. The oldest go first.
const QUEUE_MOST: usize = 500;
/// The most characters of an entry's words, and of its place.
const WORDS_MOST: usize = 500;
const PLACE_MOST: usize = 600;

/// What an entry is about. The store keeps [`Kind::as_str`]; this is its only owner (I-12).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    /// Something the page asked for came back as an error.
    Failed,
    /// Something the page asked for took over a second.
    Slow,
    /// A window stood still.
    Froze,
    /// An error in the page that nothing caught.
    Page,
    /// PM's own code gave up on something in the middle (a panic).
    Panic,
    /// A line PM wrote to stderr.
    Line,
    /// Something the person had PM do. Only once they said yes.
    Did,
    /// How long a tab was in use. Only once they said yes.
    Time,
}

impl Kind {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Kind::Failed => "failed",
            Kind::Slow => "slow",
            Kind::Froze => "froze",
            Kind::Page => "page",
            Kind::Panic => "panic",
            Kind::Line => "line",
            Kind::Did => "did",
            Kind::Time => "time",
        }
    }

    /// Whether it tells what the person did, and so needs their yes.
    pub(crate) const fn is_action(self) -> bool {
        matches!(self, Kind::Did | Kind::Time)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Entry {
    pub kind: Kind,
    pub what: String,
    pub place: String,
    pub screen: String,
    pub words: String,
    /// Unix seconds.
    pub at: i64,
    pub ms: i64,
}

/// What waits to be written down.
#[derive(Default)]
pub(crate) struct Queue(VecDeque<Entry>);

impl Queue {
    pub(crate) fn add(&mut self, entry: Entry) {
        if self.0.len() >= QUEUE_MOST {
            self.0.pop_front();
        }
        self.0.push_back(entry);
    }

    fn take(&mut self) -> Vec<Entry> {
        std::mem::take(&mut self.0).into()
    }

    /// Back to the front, after a write that failed, with what came meanwhile behind it.
    fn put_back(&mut self, entries: Vec<Entry>) {
        for entry in entries.into_iter().rev() {
            if self.0.len() >= QUEUE_MOST {
                return;
            }
            self.0.push_front(entry);
        }
    }
}

static QUEUE: Mutex<Queue> = Mutex::new(Queue(VecDeque::new()));
/// Off until [`begin`] has read whether the person wants a record, except that what comes before is kept: the
/// flag says "dropped", not "recorded".
static OFF: AtomicBool = AtomicBool::new(false);
/// Whether the person said yes to recording what they do in PM. `false` until [`begin`] has read that.
static ACTIONS: AtomicBool = AtomicBool::new(false);
/// Whether what the person asks the assistant is logged ([`asked`]). `false` until [`begin`] has read that.
static ASKED: AtomicBool = AtomicBool::new(false);
static RUN: OnceLock<Run> = OnceLock::new();
/// Holds [`last_run`]'s file for one change at a time.
static FILE: Mutex<()> = Mutex::new(());

struct Run {
    since: Instant,
    install: String,
    run: last_run::Run,
    /// The run before, when it stopped without closing.
    cut: Mutex<Option<last_run::Run>>,
}

fn queue() -> MutexGuard<'static, Queue> {
    QUEUE.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn cut(text: &str, most: usize) -> String {
    text.chars().take(most).collect()
}

/// Take one entry. Never fails and never waits for the store.
pub(crate) fn note(kind: Kind, what: &str, place: &str, screen: &str, words: &str, ms: i64) {
    if OFF.load(Ordering::Relaxed) || (kind.is_action() && !records_actions()) {
        return;
    }
    let entry = Entry {
        kind,
        what: cut(what, WORDS_MOST),
        place: cut(place, PLACE_MOST),
        screen: screen.to_owned(),
        words: cut(words, WORDS_MOST),
        at: now(),
        ms,
    };
    queue().add(entry);
}

/// A line for stderr, from the crate's `eprintln!`.
pub(crate) fn line(text: &str, file: &str, line: u32, filled_in: String) {
    // What it says beyond its fixed text. Nothing, when there was nothing to fill in.
    let words = if filled_in == text { "" } else { &filled_in };
    note(Kind::Line, text, &place(file, line), "", words, 0);
}

/// `src/drive.rs:120`, on every system.
fn place(file: &str, line: u32) -> String {
    let file = file.replace('\\', "/");
    // A crate of somebody else's is named by its folder in the registry, never by the home folder it is in.
    let file = match file.split_once("/registry/src/") {
        Some((_, inside)) => inside.split_once('/').map_or(inside, |(_, rest)| rest),
        None => file
            .rsplit_once("src-tauri/")
            .map_or(&*file, |(_, rest)| rest),
    };
    // A folder of this computer that is none of these can have the person's name in it: the file alone.
    let full = file.starts_with('/') || file.get(1..3) == Some(":/");
    let file = match file.split_once("/library/") {
        _ if !full => file,
        // Rust's own code.
        Some((before, inside)) if before.contains("/rust") => inside,
        _ => file.rsplit('/').next().unwrap_or(file),
    };
    format!("{file}:{line}")
}

/// Panics are recorded from here on, and still reported as before.
pub(crate) fn catch_panics() {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let at = info
            .location()
            .map_or_else(String::new, |l| place(l.file(), l.line()));
        let words = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| (*s).to_owned())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_default();
        note(Kind::Panic, "panic", &at, "", &words, 0);
        // It may be the end of the process, and with it of the queue.
        if let Some(run) = RUN.get() {
            change_file(|file| {
                if let Some(this) = file.run.as_mut().filter(|r| r.token == run.run.token) {
                    this.panics.push(last_run::Panic {
                        at: now(),
                        place: at.clone(),
                    });
                    this.panics.truncate(last_run::PANICS_MOST);
                }
            });
        }
        before(info);
    }));
}

static DATA_DIR: OnceLock<std::path::PathBuf> = OnceLock::new();

/// Change the small file. One that isn't there any more was erased with the rest, and stays away.
fn change_file(change: impl FnOnce(&mut last_run::File)) {
    let Some(dir) = DATA_DIR.get() else { return };
    // `try_lock`: a panic while the file is being changed must not wait for itself.
    let Ok(_one) = FILE.try_lock() else { return };
    if let Some(mut file) = last_run::read(dir) {
        change(&mut file);
        last_run::write(dir, &file);
    }
}

/// The start of a run: look how the last one ended, and say that this one has begun.
pub(crate) fn begin(data_dir: &Path, version: &str) {
    let mut file = last_run::read(data_dir).unwrap_or_else(last_run::File::first);
    OFF.store(file.off, Ordering::Relaxed);
    ACTIONS.store(file.actions == Some(true), Ordering::Relaxed);
    ASKED.store(file.asked, Ordering::Relaxed);
    if file.off {
        *queue() = Queue::default();
    }
    let before = file.run.take();
    let run = last_run::Run::new(now(), version, system());
    if !file.off {
        file.run = Some(run.clone());
    }
    let _ = DATA_DIR.set(data_dir.to_owned());
    let _ = RUN.set(Run {
        since: Instant::now(),
        install: file.install.clone(),
        run,
        cut: Mutex::new(before),
    });
    last_run::write(data_dir, &file);
}

/// The system PM runs on: no more than its name, the processor's kind and, on Linux, how windows are drawn.
fn system() -> String {
    let drawn = match std::env::var("XDG_SESSION_TYPE").as_deref() {
        Ok("wayland") if cfg!(target_os = "linux") => " wayland",
        Ok("x11") if cfg!(target_os = "linux") => " x11",
        _ => "",
    };
    format!("{} {}{drawn}", std::env::consts::OS, std::env::consts::ARCH)
}

/// How long after the start the main window first had its page. Once for each run.
static READY_MS: OnceLock<i64> = OnceLock::new();

pub(crate) fn window_is_ready() {
    if let Some(run) = RUN.get() {
        let _ = READY_MS.set(i64::try_from(run.since.elapsed().as_millis()).unwrap_or(i64::MAX));
    }
}

/// Write down what waits, if a store is open. What can't be written now waits for the next turn.
fn write_down(state: &AppState) {
    let Some(run) = RUN.get() else { return };
    if OFF.load(Ordering::Relaxed) {
        return;
    }
    let Ok(conn) = state.conn() else { return };
    let entries = queue().take();
    let mut cut = run.cut.lock().unwrap_or_else(PoisonError::into_inner);
    let written = store::write(
        &conn,
        &run.install,
        &run.run,
        READY_MS.get().copied(),
        cut.as_ref(),
        &entries,
    );
    match written {
        Ok(()) => *cut = None,
        Err(e) => {
            std::eprintln!("own record: not written this time ({e})");
            queue().put_back(entries);
        }
    }
}

/// The thread that writes, for the life of the app. A thread and not a task: it waits for the store's lock,
/// and has to go on while the async workers are what is stuck.
pub(crate) fn spawn_writer(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("own-record".into())
        .spawn(move || {
            let mut tidied: Option<Instant> = None;
            let mut begun = false;
            loop {
                std::thread::sleep(WRITE_EVERY);
                // Not there yet in the first moments of a start.
                let Some(state) = app.try_state::<AppState>() else {
                    continue;
                };
                if !begun || !queue().0.is_empty() {
                    write_down(&state);
                    begun = begun || state.conn().is_ok();
                }
                if tidied.is_none_or(|at| at.elapsed() > Duration::from_secs(6 * 3600)) {
                    if let Ok(conn) = state.conn() {
                        let done =
                            store::tidy(&conn, now()).and_then(|()| asked::tidy(&conn, now()));
                        match done {
                            Ok(()) => tidied = Some(Instant::now()),
                            Err(e) => std::eprintln!("own record: not tidied this time ({e})"),
                        }
                    }
                }
            }
        });
    if let Err(e) = spawned {
        std::eprintln!("own record: nothing is written down in this run ({e})");
    }
}

/// PM closes, as it should. Before the store does.
pub(crate) fn end(app: &AppHandle) {
    let Some(run) = RUN.get() else { return };
    if let Some(state) = app.try_state::<AppState>() {
        write_down(&state);
        if let Ok(conn) = state.conn() {
            let _ = store::ended(&conn, &run.run.token, now());
        }
    }
    change_file(|file| file.run = None);
}

pub(crate) fn is_on() -> bool {
    !OFF.load(Ordering::Relaxed)
}

pub(crate) fn records_actions() -> bool {
    is_on() && ACTIONS.load(Ordering::Relaxed)
}

/// What the person said when PM asked whether it may record what they do. `None`: not asked yet.
pub(crate) fn actions_answer() -> Option<bool> {
    last_run::read(DATA_DIR.get()?)?.actions
}

/// Change what the person chose, in the small file, before anything goes by it.
fn choose(change: impl FnOnce(&mut last_run::File, &Run)) -> Result<()> {
    let Some((dir, run)) = DATA_DIR.get().zip(RUN.get()) else {
        return Ok(());
    };
    let _one = FILE.lock().unwrap_or_else(PoisonError::into_inner);
    let mut file = last_run::read(dir).unwrap_or_else(|| last_run::File {
        install: run.install.clone(),
        ..last_run::File::first()
    });
    change(&mut file, run);
    last_run::save(dir, &file)
}

/// The person's answer on recording what they do in PM, on this computer.
pub(crate) fn turn_actions(on: bool) -> Result<()> {
    choose(|file, _| file.actions = Some(on))?;
    ACTIONS.store(on, Ordering::Relaxed);
    Ok(())
}

/// Whether the switch of the assistant's log is on. It has nothing to do with the other two.
pub(crate) fn keeps_asked() -> bool {
    ASKED.load(Ordering::Relaxed)
}

/// Turn the assistant's log on or off, on this computer. What is in it stays until it is deleted.
pub(crate) fn turn_asked(on: bool) -> Result<()> {
    choose(|file, _| file.asked = on)?;
    ASKED.store(on, Ordering::Relaxed);
    Ok(())
}

/// Turn recording on or off, on this computer. What is there stays until it is deleted.
pub(crate) fn turn(on: bool) -> Result<()> {
    choose(|file, run| {
        file.off = !on;
        file.run = on.then(|| run.run.clone());
    })?;
    OFF.store(!on, Ordering::Relaxed);
    if !on {
        *queue() = Queue::default();
    }
    Ok(())
}

/// The name this installation goes by in a store that several computers can share. It says nothing else.
pub(crate) fn install() -> &'static str {
    RUN.get().map_or("", |run| &run.install)
}

/// Everything PM has recorded on this computer, but for the assistant's log, which has a button of its own.
pub(crate) fn delete(conn: &rusqlite::Connection) -> Result<()> {
    *queue() = Queue::default();
    if let Some(run) = RUN.get() {
        *run.cut.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
    store::delete(conn, install())
}

/// Write down what waits right now, for whoever is about to read the record.
pub(crate) fn catch_up(state: &AppState) {
    write_down(state);
}
