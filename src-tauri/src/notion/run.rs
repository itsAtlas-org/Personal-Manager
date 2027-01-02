// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The work with a Notion export while PM is open: one thing at a time, reading the export or bringing its pages
//! over, which goes on when its window is closed and can be stopped. The window asks for the [`Status`] and is
//! told when it changed.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

pub use super::bring::document;
use super::bring::{title_of, Desk, Progress, Run, Stop, Wanted};
use super::export::Export;
use crate::db;
use crate::error::{Error, Result};
use crate::held_export::STALE;
use crate::ingest::edit::{create_arrived, Arrival, DocumentWrite, RefusedBecause};
use crate::pictures::{self, Added};
use crate::{ingest, AppState};

/// Told to the window when the status is another one.
pub const CHANGED: &str = "notion://changed";
/// What became of the last run, JSON: an [`Outcome`].
const LAST: &str = "notion_last";
/// Where files go that aren't pictures, on this computer.
const FOLDER: &str = "notion_files_folder";
/// What that folder is called where the person chose none.
const FOLDER_NAME: &str = "Notion files";
/// How often the window hears of a run at most.
const OFTEN: Duration = Duration::from_millis(400);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Doing {
    #[default]
    Nothing,
    Reading,
    Bringing,
}

/// How a run ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Ended {
    Done,
    /// The person pressed Stop.
    Stopped,
    Failed,
    /// PM was closed meanwhile. It is written down when a run begins, and replaced when it ends.
    Closed,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Outcome {
    pub ended: Ended,
    pub at: String,
    pub why: Option<String>,
    #[serde(default)]
    pub progress: Progress,
}

/// The export the window shows. It is let go with the window, and with the vault it was compared with.
#[derive(Clone)]
struct Chosen {
    id: String,
    epoch: u64,
    export: Arc<Export>,
}

#[derive(Default)]
struct Job {
    doing: Doing,
    stop: Arc<AtomicBool>,
    /// How many of how many pages are read.
    read: (usize, usize),
    progress: Progress,
    chosen: Option<Chosen>,
    /// Why the last file couldn't be read.
    trouble: Option<String>,
}

#[derive(Default)]
pub struct Runtime(Mutex<Job>);

#[derive(Serialize)]
pub struct Status {
    pub doing: Doing,
    pub read: usize,
    pub of: usize,
    pub progress: Progress,
    pub trouble: Option<String>,
    /// What there is to choose from, once an export is read.
    pub export: Option<Shown>,
    pub last: Option<Outcome>,
    pub folder: Option<String>,
}

/// An export, for the person to choose from.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Shown {
    pub id: String,
    pub pages: Vec<RootRow>,
    /// Files that no page names.
    pub unnamed: usize,
}

/// A page at the top of the export, with what is in it.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct RootRow {
    /// Its place among the pages.
    pub n: usize,
    pub title: String,
    pub database: bool,
    /// How many documents it and everything in it becomes, and how many of them are in PM.
    pub documents: usize,
    pub there: usize,
    /// Rows that are only a line in their database's table.
    pub rows: usize,
}

impl Runtime {
    fn job(&self) -> MutexGuard<'_, Job> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// End what is running. What was brought stays.
    pub fn stop(&self) {
        self.job().stop.store(true, Ordering::Relaxed);
    }

    /// The vault was closed or switched: what was read was compared with the other one.
    pub fn forget(&self) {
        let mut job = self.job();
        job.stop.store(true, Ordering::Relaxed);
        job.chosen = None;
        job.trouble = None;
    }

    /// The window was closed. What is being brought goes on, and has the export as long as it needs it.
    pub fn let_go(&self) {
        let mut job = self.job();
        if job.doing == Doing::Reading {
            job.stop.store(true, Ordering::Relaxed);
        }
        if job.doing != Doing::Bringing {
            job.chosen = None;
            job.trouble = None;
        }
    }

    fn begin(&self, doing: Doing) -> Result<Arc<AtomicBool>> {
        let mut job = self.job();
        if job.doing != Doing::Nothing {
            return Err(Error::Other("PM is still busy with Notion's pages.".into()));
        }
        job.doing = doing;
        job.stop = Arc::default();
        job.read = (0, 0);
        job.trouble = None;
        job.progress = Progress::default();
        Ok(job.stop.clone())
    }

    fn chosen(&self, id: &str, epoch: u64) -> Result<Arc<Export>> {
        match &self.job().chosen {
            Some(chosen) if chosen.id == id && chosen.epoch == epoch => Ok(chosen.export.clone()),
            _ => Err(Error::Other(STALE.into())),
        }
    }
}

/// Puts the job down whatever happens, a panic among it.
struct Busy<'a>(&'a AppHandle);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.state::<AppState>().notion.job().doing = Doing::Nothing;
        let _ = self.0.emit(CHANGED, ());
    }
}

/// Lets the window hear of something, but not all the time.
struct Often(Instant);

impl Often {
    fn new() -> Often {
        Often(Instant::now())
    }

    fn tell(&mut self, app: &AppHandle) {
        if self.0.elapsed() >= OFTEN {
            self.0 = Instant::now();
            let _ = app.emit(CHANGED, ());
        }
    }
}

// --- what is kept --------------------------------------------------------------------------------------

fn kept(conn: &Connection) -> Result<Option<Outcome>> {
    Ok(db::get_setting(conn, LAST)?.and_then(|text| serde_json::from_str(&text).ok()))
}

fn keep(conn: &Connection, outcome: &Outcome) -> Result<()> {
    let text = serde_json::to_string(outcome)
        .map_err(|_| Error::Other("PM couldn't write down what came from Notion.".into()))?;
    db::set_setting(conn, LAST, &text)
}

fn folder(app: &AppHandle, conn: &Connection) -> Result<Option<PathBuf>> {
    let chosen = db::get_setting(conn, FOLDER)?.filter(|at| !at.is_empty());
    Ok(match chosen {
        Some(at) => Some(PathBuf::from(at)),
        None => app
            .path()
            .document_dir()
            .ok()
            .map(|documents| documents.join(FOLDER_NAME)),
    })
}

pub fn choose_folder(conn: &Connection, at: &Path) -> Result<()> {
    db::set_setting(conn, FOLDER, &at.to_string_lossy())
}

pub fn status(app: &AppHandle) -> Result<Status> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let epoch = state.store_epoch();
    let chosen = {
        let job = state.notion.job();
        // While its pages come over nobody chooses, and what is there changes with each.
        let idle = job.doing == Doing::Nothing;
        job.chosen.clone().filter(|_| idle)
    };
    let export = match chosen.filter(|chosen| chosen.epoch == epoch) {
        Some(chosen) => Some(Shown {
            pages: rows(&conn, &chosen.export)?,
            unnamed: chosen.export.unnamed,
            id: chosen.id,
        }),
        None => None,
    };
    let last = kept(&conn)?;
    let folder = folder(app, &conn)?.map(|at| at.to_string_lossy().into_owned());
    drop(conn);
    let job = state.notion.job();
    Ok(Status {
        doing: job.doing,
        read: job.read.0,
        of: job.read.1,
        progress: job.progress.clone(),
        trouble: job.trouble.clone(),
        export,
        last,
        folder,
    })
}

fn rows(conn: &Connection, export: &Export) -> Result<Vec<RootRow>> {
    let mut rows: Vec<RootRow> = Vec::new();
    let mut at = std::collections::HashMap::new();
    for (n, sheet) in export.sheets.iter().enumerate() {
        let root = export.root(n);
        let row = *at.entry(root).or_insert_with(|| {
            let sheet = &export.sheets[root];
            rows.push(RootRow {
                n: root,
                title: title_of(&sheet.title),
                database: sheet.database,
                documents: 0,
                there: 0,
                rows: 0,
            });
            rows.len() - 1
        });
        if sheet.only_in.is_some() {
            rows[row].rows += 1;
            continue;
        }
        rows[row].documents += 1;
        if document(conn, &export.document(n, 1))?.is_some() {
            rows[row].there += 1;
        }
    }
    rows.sort_by_cached_key(|row| (row.title.to_lowercase(), row.n));
    Ok(rows)
}

// --- reading and bringing ------------------------------------------------------------------------------

fn in_background(app: &AppHandle, work: impl FnOnce(&AppHandle) + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = Busy(&app);
        work(&app);
    });
}

/// Read what the person chose. What is in it is there when the status says so; nothing is written.
pub fn start_read(app: &AppHandle, chosen: Vec<PathBuf>) -> Result<()> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let stop = state.notion.begin(Doing::Reading)?;
    state.notion.job().chosen = None;
    in_background(app, move |app| {
        let state = app.state::<AppState>();
        let _ = app.emit(CHANGED, ());
        let mut often = Often::new();
        let read = Export::read(&chosen, &mut |n, of| {
            state.notion.job().read = (n, of);
            often.tell(app);
            !stop.load(Ordering::Relaxed)
        });
        let mut job = state.notion.job();
        match read {
            // Stopped, perhaps just now.
            Ok(None) => {}
            _ if stop.load(Ordering::Relaxed) => {}
            Ok(Some(export)) => {
                job.chosen = Some(Chosen {
                    id: uuid::Uuid::new_v4().to_string(),
                    epoch,
                    export: Arc::new(export),
                });
            }
            Err(e) => job.trouble = Some(e.to_string()),
        }
    });
    Ok(())
}

/// Bring what is ticked, and everything in it.
pub fn start_bring(app: &AppHandle, id: &str, roots: Vec<usize>) -> Result<()> {
    let state = app.state::<AppState>();
    let export = state.notion.chosen(id, state.store_epoch())?;
    if roots.is_empty() {
        return Err(Error::Other("Tick at least one page first.".into()));
    }
    let stop = state.notion.begin(Doing::Bringing)?;
    let ready = (|| {
        let conn = state.conn()?;
        let begun = Outcome {
            ended: Ended::Closed,
            at: ingest::iso_now(&conn)?,
            why: None,
            progress: Progress::default(),
        };
        keep(&conn, &begun)?;
        folder(app, &conn)
    })();
    let folder = match ready {
        Ok(folder) => folder,
        Err(e) => {
            state.notion.job().doing = Doing::Nothing;
            return Err(e);
        }
    };
    in_background(app, move |app| {
        let state = app.state::<AppState>();
        let epoch = state.store_epoch();
        let mut often = Often::new();
        let _ = app.emit(CHANGED, ());
        let mut tell = |progress: &Progress| {
            state.notion.job().progress = progress.clone();
            often.tell(app);
        };
        let mut desk = App(app);
        let wanted = Wanted {
            export: &export,
            roots,
            folder,
            stopped: &|| stop.load(Ordering::Relaxed),
        };
        let (ended, progress) = match Run::new(&state, &mut desk, &mut tell, wanted) {
            Ok(mut run) => (run.go(), run.progress),
            Err(e) => (Err(e.into()), Progress::default()),
        };
        let (ended, why) = match ended {
            Ok(()) => (Ended::Done, None),
            Err(Stop::Pressed) => (Ended::Stopped, None),
            Err(Stop::This(why) | Stop::All(why)) => (Ended::Failed, Some(why)),
        };
        // Going on means choosing the file again, which finds what is there by then.
        state.notion.job().chosen = None;
        // Into the vault it was begun in, or nowhere.
        if let (Ok(conn), true) = (state.conn(), state.store_epoch() == epoch) {
            let at = ingest::iso_now(&conn).unwrap_or_default();
            let outcome = Outcome {
                ended,
                at,
                why,
                progress,
            };
            if let Err(e) = keep(&conn, &outcome) {
                eprintln!("notion: the outcome wasn't kept: {e}");
            }
        };
    });
    Ok(())
}

/// PM's own code for writing documents, which needs its engine.
struct App<'a>(&'a AppHandle);

impl Desk for App<'_> {
    fn create(&mut self, arrival: &Arrival) -> std::result::Result<(), Stop> {
        let state = self.0.state::<AppState>();
        let document = match create_arrived(&state, arrival)? {
            DocumentWrite::Saved { document, .. } => document,
            DocumentWrite::Refused { because, message } => {
                use RefusedBecause::*;
                return Err(match because {
                    Stale | TooLong | TitleTooLong | ProjectTooLong | NotEditable | Gone => {
                        Stop::This(message)
                    }
                    Rebuilding | EngineNotReady | AnotherWriter => Stop::All(message),
                });
            }
        };
        let _ = self.0.emit(ingest::DOCUMENT_LANDED, &document);
        crate::duplicates::note_arrival(&state, document.id);
        Ok(())
    }

    fn picture(&mut self, bytes: &[u8]) -> Result<Option<String>> {
        Ok(match pictures::add(&self.0.state::<AppState>(), bytes)? {
            Added::Kept { name } => Some(name),
            Added::UnknownKind | Added::TooLarge => None,
        })
    }
}

#[cfg(test)]
#[path = "run_tests.rs"]
mod tests;
