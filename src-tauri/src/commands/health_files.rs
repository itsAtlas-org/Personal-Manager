// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Health from files in Settings › Connectors: see what a Strava, Whoop, Google Fit or Fitbit export holds,
//! keep it, take it out again. The reading is [`crate::health::files`]'.
//!
//! Choosing files only reads them: the person sees what is in them before anything is kept. PM holds nothing
//! in between, so keeping them reads them once more. The files stay where they are. PM keeps one of its own only
//! when the person ticked that, encrypted ([`kept`]). Every command is the main window's and the vault owner's.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use chrono::NaiveDate;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::health::files::{self, Found, Trouble, Useful};
use crate::health::kept::{self, KeptFile};
use crate::health::store::{self, Source, SourceKind, Taken};
use crate::health::{reading, Kind};
use crate::{paths, AppState};

use super::health::require_main_window;
use super::vaults::require_vault_owner;

/// What the files hold of one service, and what of it PM hasn't got.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct HealthFile {
    pub kind: SourceKind,
    pub sleeps: usize,
    pub workouts: usize,
    pub days: usize,
    pub first: Option<NaiveDate>,
    pub last: Option<NaiveDate>,
    pub taken: Taken,
    pub unread: usize,
}

fn about(found: &Found, taken: Taken) -> HealthFile {
    let count = |kind: Kind| {
        let of_kind = |r: &&crate::health::Record| r.what.kind() == kind;
        found.batch.records.iter().filter(of_kind).count()
    };
    let days: HashSet<NaiveDate> = found.batch.days.iter().map(|d| d.day).collect();
    let all = || {
        let records = found.batch.records.iter().filter_map(|r| r.day());
        days.iter().copied().chain(records)
    };
    HealthFile {
        kind: found.kind,
        sleeps: count(Kind::Sleep),
        workouts: count(Kind::Workout),
        days: days.len(),
        first: all().min(),
        last: all().max(),
        taken,
        unread: found.unread,
    }
}

fn in_words(why: Trouble) -> Error {
    Error::Other(why.words().into())
}

async fn open(paths: Vec<String>) -> Result<(Vec<Found>, Useful)> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    spawn_blocking_result("health files", move || {
        files::open_each(&paths, &files::here).map_err(in_words)
    })
    .await
}

/// What is in the chosen files. Nothing is kept.
#[tauri::command]
pub async fn preview_health_files(
    window: tauri::Window,
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<HealthFile>> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let (found, _) = open(paths).await?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    found
        .iter()
        .map(|f| Ok(about(f, would_take(&conn, f)?)))
        .collect()
}

/// What keeping it would change: done, counted, and undone again.
fn would_take(conn: &rusqlite::Connection, found: &Found) -> Result<Taken> {
    let tx = conn.unchecked_transaction()?;
    let taken = store::take_in(&tx, &Source::only(found.kind), &found.batch, 0)?;
    tx.rollback()?;
    Ok(taken)
}

/// Keep what the files hold, and with `keep_files` the files themselves too.
#[tauri::command]
pub async fn import_health_files(
    window: tauri::Window,
    app: AppHandle,
    paths: Vec<String>,
    keep_files: bool,
) -> Result<Vec<HealthFile>> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let (found, useful) = open(paths).await?;
    let now = chrono::Utc::now().timestamp();
    let taken = take(&state, epoch, &found, now);
    reading::announce(&app);
    let taken = taken?;
    if keep_files {
        let app = app.clone();
        spawn_blocking_result("keep health files", move || {
            let state = app.state::<AppState>();
            let data_dir = paths::data_dir(&app)?;
            let conn = || {
                state.check_same_vault(epoch)?;
                state.conn()
            };
            for (path, kinds) in &useful {
                kept::keep(conn, &data_dir, path, kinds, now)?;
            }
            Ok(())
        })
        .await
        .map_err(|why| {
            Error::Other(format!(
                "What is in your files is added, but PM couldn't keep the files themselves: {why}"
            ))
        })?;
    }
    Ok(taken)
}

fn take(state: &AppState, epoch: u64, found: &[Found], now: i64) -> Result<Vec<HealthFile>> {
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    found
        .iter()
        .map(|f| {
            let taken = store::take(&conn, &Source::only(f.kind), &f.batch, now)?;
            Ok(about(f, taken))
        })
        .collect()
}

/// The export files PM keeps.
#[tauri::command]
pub fn kept_health_files(app: AppHandle) -> Result<Vec<KeptFile>> {
    let state = app.state::<AppState>();
    let kept = kept::list(&*state.conn()?);
    kept
}

/// Read a kept file once more, for what a newer PM finds in it or after its data was removed.
#[tauri::command]
pub async fn read_kept_health_file(
    window: tauri::Window,
    app: AppHandle,
    id: String,
) -> Result<Vec<HealthFile>> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let worker = app.clone();
    let taken = spawn_blocking_result("read a kept health file", move || {
        let state = worker.state::<AppState>();
        let epoch = state.store_epoch();
        let data_dir = paths::data_dir(&worker)?;
        let (name, bytes) = kept::read(|| state.conn(), &data_dir, &id)?;
        let found = files::open_held(&name, &bytes, &files::here).map_err(in_words)?;
        take(&state, epoch, &found, chrono::Utc::now().timestamp())
    })
    .await?;
    reading::announce(&app);
    Ok(taken)
}

/// Save a kept file as the ordinary file `path`, which the person chose.
#[tauri::command]
pub async fn save_kept_health_file(
    window: tauri::Window,
    app: AppHandle,
    id: String,
    path: String,
) -> Result<()> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    spawn_blocking_result("save a kept health file", move || {
        let state = app.state::<AppState>();
        kept::save_as(
            || state.conn(),
            &paths::data_dir(&app)?,
            &id,
            Path::new(&path),
        )
    })
    .await
}

/// Delete a kept file. What was read from it stays.
#[tauri::command]
pub fn delete_kept_health_file(window: tauri::Window, app: AppHandle, id: String) -> Result<()> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let gone = kept::forget(&*state.conn()?, &paths::data_dir(&app)?, &id);
    gone
}

/// What PM has from files, by service.
#[tauri::command]
pub fn health_files(app: AppHandle) -> Result<Vec<store::Held>> {
    let state = app.state::<AppState>();
    let held = store::held(&*state.conn()?)?;
    Ok(held.into_iter().filter(|h| h.kind.is_file()).collect())
}

/// Everything from one service's files out of PM, and the files PM kept of it. The person's own stay where they
/// are.
#[tauri::command]
pub fn remove_health_files(window: tauri::Window, app: AppHandle, kind: SourceKind) -> Result<()> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    if !kind.is_file() {
        return Err(Error::Other("That didn't come from a file.".into()));
    }
    let state = app.state::<AppState>();
    {
        let conn = state.conn()?;
        store::forget(&conn, &Source::only(kind))?;
        kept::forget_all_of(&conn, &paths::data_dir(&app)?, kind)?;
    }
    reading::announce(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::health::store_testing::{day, empty_store, run};
    use crate::health::{Batch, DayFigure, Figure};

    #[test]
    fn a_look_says_what_is_new_and_keeps_nothing() {
        let (_dir, conn) = empty_store();
        let found = Found {
            kind: SourceKind::Strava,
            batch: Batch {
                records: vec![
                    run("1", "2024-03-01T07:00:00Z", 30),
                    run("2", "2025-03-01T07:00:00Z", 40),
                ],
                days: vec![DayFigure {
                    day: day("2023-01-02"),
                    figure: Figure::Steps,
                    value: Some(900.0),
                }],
                ..Batch::default()
            },
            unread: 3,
        };
        let look = about(&found, would_take(&conn, &found).unwrap());
        assert_eq!((look.workouts, look.sleeps, look.days), (2, 0, 1));
        assert_eq!((look.taken.new, look.unread), (2, 3));
        assert_eq!(look.first, Some(day("2023-01-02")));
        assert_eq!(look.last, Some(day("2025-03-01")));
        assert!(
            store::held(&conn).unwrap().is_empty(),
            "a look keeps nothing"
        );

        let source = Source::only(SourceKind::Strava);
        store::take(&conn, &source, &found.batch, 5).unwrap();
        assert!(would_take(&conn, &found).unwrap().is_nothing());
        assert_eq!(store::held(&conn).unwrap()[0].read_at, Some(5));
    }
}
