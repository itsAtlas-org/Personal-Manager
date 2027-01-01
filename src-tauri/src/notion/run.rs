// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The work with Notion while PM is open: one thing at a time, looking or bringing, which goes on when its
//! page is closed and can be stopped. The page asks for its [`Status`] and is told when it changed.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use super::api::{fetch_file, Answer, Ask, Client, Fault, Sink, Stop as Pressed};
use super::bring::{Change, Desk, Progress, Run, Stop, Wanted};
use super::inline::one_line;
use super::list::{look, Shared, Source};
use super::record::{self, How, Kind};
use super::PageId;
use crate::db;
use crate::error::{Error, Result};
use crate::ingest::edit::{
    self, create_arrived, document_edit_text, save_arrived, Arrival, DocumentWrite, RefusedBecause,
};
use crate::pictures::{self, Added};
use crate::secret::Secret;
use crate::{ingest, secrets, AppState};

/// Told to the window when the status is another one.
pub const CHANGED: &str = "notion://changed";
/// What the connection is called at Notion, JSON. No part of the key is in it.
const CONNECTION: &str = "notion_connection";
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
    Looking,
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

#[derive(Default, Serialize, Deserialize)]
struct Connection_ {
    workspace: String,
}

#[derive(Default)]
struct Job {
    doing: Doing,
    stop: Pressed,
    /// How much a look has found so far.
    found: usize,
    progress: Progress,
    /// What the key can see, and the store it was compared with.
    shared: Option<(u64, Arc<Shared>)>,
    /// Why the last look found nothing.
    trouble: Option<String>,
}

#[derive(Default)]
pub struct Runtime(Mutex<Job>);

#[derive(Serialize)]
pub struct Status {
    pub connected: bool,
    pub workspace: Option<String>,
    pub doing: Doing,
    pub found: usize,
    pub progress: Progress,
    pub trouble: Option<String>,
    /// There is a list to choose from ([`rows`]).
    pub listed: bool,
    pub last: Option<Outcome>,
    /// Pages that are in PM, and when the last one came.
    pub held: usize,
    pub held_at: Option<String>,
    pub folder: Option<String>,
}

/// Something at the top of what is shared, with what is in it.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct RootRow {
    pub id: String,
    pub title: String,
    pub database: bool,
    /// How many pages and databases are in it, itself among them, as far as Notion's list says.
    pub pages: usize,
    /// Of them: not in PM, changed at Notion since, and deleted in PM by the person.
    pub fresh: usize,
    pub changed: usize,
    pub deleted: usize,
}

impl Runtime {
    fn job(&self) -> MutexGuard<'_, Job> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// End what is running. What was brought stays.
    pub fn stop(&self) {
        self.job().stop.press();
    }

    /// The vault was closed or switched: what was found was compared with the other one.
    pub fn forget(&self) {
        let mut job = self.job();
        job.stop.press();
        job.shared = None;
    }

    fn begin(&self, doing: Doing) -> Result<Pressed> {
        let mut job = self.job();
        if job.doing != Doing::Nothing {
            return Err(Error::Other("PM is still busy with Notion.".into()));
        }
        job.doing = doing;
        job.stop = Pressed::default();
        job.found = 0;
        job.trouble = None;
        job.progress = Progress::default();
        Ok(job.stop.clone())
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

// --- what is kept --------------------------------------------------------------------------------------

fn kept<T: for<'de> Deserialize<'de>>(conn: &Connection, key: &str) -> Result<Option<T>> {
    Ok(db::get_setting(conn, key)?.and_then(|text| serde_json::from_str(&text).ok()))
}

fn keep(conn: &Connection, key: &str, value: &impl Serialize) -> Result<()> {
    let text = serde_json::to_string(value)
        .map_err(|_| Error::Other("PM couldn't write down how far Notion is.".into()))?;
    db::set_setting(conn, key, &text)
}

pub fn folder(app: &AppHandle, conn: &Connection) -> Result<Option<PathBuf>> {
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
    // Before the store: a keychain can wait for the person.
    let connected = secrets::get_notion_key()?.is_some();
    let conn = state.conn()?;
    let workspace = kept::<Connection_>(&conn, CONNECTION)?.map(|c| c.workspace);
    let last = kept(&conn, LAST)?;
    let (held, held_at) = record::held(&conn)?;
    let folder = folder(app, &conn)?.map(|at| at.to_string_lossy().into_owned());
    let epoch = state.store_epoch();
    drop(conn);
    let job = state.notion.job();
    Ok(Status {
        connected,
        workspace: workspace.filter(|name| connected && !name.is_empty()),
        doing: job.doing,
        found: job.found,
        progress: job.progress.clone(),
        trouble: job.trouble.clone(),
        listed: connected && job.shared.as_ref().is_some_and(|(of, _)| *of == epoch),
        last,
        held,
        held_at,
        folder,
    })
}

// --- the key -------------------------------------------------------------------------------------------

/// The key as it was pasted, without the space round it. Notion says itself whether it is one; this only
/// keeps out what can't be sent, a whole line of something else for one.
pub fn parse_key(typed: &str) -> Result<Secret> {
    let key = typed.trim();
    if key.len() < 20 || key.len() > 400 || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(Error::Other(
            "That doesn't look like a key from Notion. It is one long word that usually begins with \
             ntn_."
                .into(),
        ));
    }
    Ok(Secret::from(key))
}

/// Ask Notion whose key it is, and keep it if Notion knows it.
pub fn connect(app: &AppHandle, typed: &str) -> Result<()> {
    let key = parse_key(typed)?;
    let client = Client::new(key.clone(), Pressed::default());
    let me = Online(client).ask(&Ask::Me)?;
    let name = one_line(me["bot"]["workspace_name"].as_str().unwrap_or_default());
    let state = app.state::<AppState>();
    if state.notion.job().doing != Doing::Nothing {
        return Err(Error::Other("PM is still busy with Notion.".into()));
    }
    secrets::set_notion_key(key.expose())?;
    keep(
        &*state.conn()?,
        CONNECTION,
        &Connection_ { workspace: name },
    )?;
    let mut job = state.notion.job();
    job.shared = None;
    job.trouble = None;
    Ok(())
}

/// Forget the key. Every document stays, and so does the record of which page it was: connecting again then
/// brings nothing twice.
pub fn disconnect(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    state.notion.forget();
    secrets::clear_notion_key()?;
    db::delete_setting(&*state.conn()?, CONNECTION)?;
    state.notion.job().trouble = None;
    Ok(())
}

fn online(stop: Pressed) -> Result<Online> {
    let key =
        secrets::get_notion_key()?.ok_or_else(|| Error::Other("Connect Notion first.".into()))?;
    Ok(Online(Client::new(key, stop)))
}

/// Notion itself. The run is ordinary code on a thread of its own, which waits for each answer.
struct Online(Client);

impl Source for Online {
    fn ask(&self, ask: &Ask) -> Answer<Value> {
        tauri::async_runtime::block_on(self.0.ask(ask))
    }

    fn fetch(&self, url: &str, sink: &mut dyn Sink) -> Answer<bool> {
        tauri::async_runtime::block_on(fetch_file(url, sink, &self.0.stop))
    }

    fn stopped(&self) -> bool {
        self.0.stop.is_pressed()
    }
}

// --- looking and bringing ------------------------------------------------------------------------------

fn in_background(app: &AppHandle, work: impl FnOnce(&AppHandle) + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = Busy(&app);
        work(&app);
    });
}

/// Ask Notion for everything that is shared. The list is there when the status says so.
pub fn start_look(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let stop = state.notion.begin(Doing::Looking)?;
    let source = match online(stop) {
        Ok(source) => source,
        Err(e) => {
            state.notion.job().doing = Doing::Nothing;
            return Err(e);
        }
    };
    in_background(app, move |app| {
        let state = app.state::<AppState>();
        let epoch = state.store_epoch();
        let _ = app.emit(CHANGED, ());
        let found = look(&source, &mut |n| {
            state.notion.job().found = n;
            let _ = app.emit(CHANGED, ());
        });
        let mut job = state.notion.job();
        match found {
            Ok(shared) => job.shared = Some((epoch, Arc::new(shared))),
            Err(Fault::Stopped) => {}
            Err(fault) => job.trouble = Some(fault.words()),
        }
    });
    Ok(())
}

fn listed(state: &AppState) -> Result<Arc<Shared>> {
    let epoch = state.store_epoch();
    let job = state.notion.job();
    match &job.shared {
        Some((of, shared)) if *of == epoch => Ok(shared.clone()),
        _ => Err(Error::Other(
            "PM doesn't know any more what is in Notion. Look again first.".into(),
        )),
    }
}

/// What there is to choose from, and how much of it is in PM already.
pub fn rows(state: &AppState) -> Result<Vec<RootRow>> {
    let shared = listed(state)?;
    compare(&*state.conn()?, &shared)
}

fn compare(conn: &Connection, shared: &Shared) -> Result<Vec<RootRow>> {
    let known: std::collections::HashMap<PageId, record::Entry> = record::all(conn)?
        .into_iter()
        .filter(|e| e.part == 1)
        .map(|e| (e.page.clone(), e))
        .collect();
    let mut rows = Vec::new();
    for root in shared.roots() {
        let met = &shared.met[&root.id];
        let mut row = RootRow {
            id: root.id.to_string(),
            title: met.title.clone(),
            database: met.kind == Kind::Database,
            pages: root.all.len(),
            fresh: 0,
            changed: 0,
            deleted: 0,
        };
        for id in &root.all {
            let Some(e) = known.get(id) else {
                row.fresh += 1;
                continue;
            };
            let there = match e.how {
                How::Named => false,
                How::Inside => true,
                How::Imported | How::InStep => record::document(conn, &e.doc)?.is_some(),
            };
            match e.how {
                How::Named => row.fresh += 1,
                _ if !there => row.deleted += 1,
                // A database's own date says nothing of its rows, which are counted themselves.
                _ if e.edited != shared.met[id].edited && e.kind != Kind::Database => {
                    row.changed += 1;
                }
                _ => {}
            }
        }
        rows.push(row);
    }
    Ok(rows)
}

/// Bring what is ticked, and everything in it.
pub fn start_bring(app: &AppHandle, roots: &[String], again: bool) -> Result<()> {
    let state = app.state::<AppState>();
    let shared = listed(&state)?;
    let roots: Vec<PageId> = roots
        .iter()
        .filter_map(|id| PageId::read(id))
        .filter(|id| shared.met.contains_key(id))
        .collect();
    if roots.is_empty() {
        return Err(Error::Other("Tick at least one page first.".into()));
    }
    let stop = state.notion.begin(Doing::Bringing)?;
    let ready = (|| {
        let source = online(stop)?;
        let conn = state.conn()?;
        let begun = Outcome {
            ended: Ended::Closed,
            at: ingest::iso_now(&conn)?,
            why: None,
            progress: Progress::default(),
        };
        keep(&conn, LAST, &begun)?;
        Ok((source, folder(app, &conn)?))
    })();
    let (source, folder) = match ready {
        Ok(ready) => ready,
        Err(e) => {
            state.notion.job().doing = Doing::Nothing;
            return Err(e);
        }
    };
    let wanted = Wanted {
        roots,
        shared: (*shared).clone(),
        folder,
        again,
    };
    in_background(app, move |app| {
        let state = app.state::<AppState>();
        let epoch = state.store_epoch();
        let mut told = Instant::now() - OFTEN;
        let mut tell = |progress: &Progress| {
            state.notion.job().progress = progress.clone();
            if told.elapsed() >= OFTEN {
                told = Instant::now();
                let _ = app.emit(CHANGED, ());
            }
        };
        let mut desk = App(app);
        let (ended, progress) = match Run::new(&state, &source, &mut desk, &mut tell, wanted) {
            Ok(mut run) => (run.go(), run.progress),
            Err(e) => (Err(e.into()), Progress::default()),
        };
        let (ended, why) = match ended {
            Ok(()) => (Ended::Done, None),
            Err(Stop::Pressed) => (Ended::Stopped, None),
            Err(Stop::This(why) | Stop::All(why)) => (Ended::Failed, Some(why)),
        };
        // Into the vault it was begun in, or nowhere.
        if let (Ok(conn), true) = (state.conn(), state.store_epoch() == epoch) {
            let at = ingest::iso_now(&conn).unwrap_or_default();
            let outcome = Outcome {
                ended,
                at,
                why,
                progress,
            };
            if let Err(e) = keep(&conn, LAST, &outcome) {
                eprintln!("notion: the outcome wasn't kept: {e}");
            }
        };
    });
    Ok(())
}

/// PM's own code for writing documents, which needs its engine.
struct App<'a>(&'a AppHandle);

impl App<'_> {
    fn landed(&self, write: DocumentWrite) -> std::result::Result<(), Stop> {
        let document = match write {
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
        if !document.reviewed {
            let _ = self.0.emit(ingest::DOCUMENT_LANDED, &document);
        }
        crate::duplicates::note_arrival(&self.0.state::<AppState>(), document.id);
        Ok(())
    }
}

impl Desk for App<'_> {
    fn create(&mut self, arrival: &Arrival) -> std::result::Result<(), Stop> {
        self.landed(create_arrived(&self.0.state::<AppState>(), arrival)?)
    }

    fn change(&mut self, c: &Change) -> std::result::Result<(), Stop> {
        let state = self.0.state::<AppState>();
        self.landed(save_arrived(&state, c.id, c.base, c.text, c.title, c.at)?)
    }

    fn read(&mut self, id: i64) -> Result<Option<String>> {
        let now = document_edit_text(&self.0.state::<AppState>(), id)?;
        Ok(now
            .body
            .filter(|_| now.policy.mode == edit::EditMode::InPlace))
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
