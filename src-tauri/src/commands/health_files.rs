// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Health from files in Settings › Connectors: see what a Strava, Whoop, Google Fit or Fitbit export holds,
//! keep it, take it out again. The reading is [`crate::health::files`]'.
//!
//! Choosing files only reads them: the person sees what is in them before anything is kept. PM holds nothing
//! in between, so keeping them reads them once more. The files stay where they are, and PM makes no copy of
//! one. Every command is the main window's and the vault owner's.

use std::collections::HashSet;
use std::path::PathBuf;

use chrono::NaiveDate;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::health::files::{self, Found};
use crate::health::store::{self, Source, SourceKind, Taken};
use crate::health::{reading, Kind};
use crate::AppState;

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

async fn open(paths: Vec<String>) -> Result<Vec<Found>> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || files::open(&paths, &files::here))
        .await
        .map_err(|e| Error::Other(e.to_string()))?
        .map_err(|why| Error::Other(why.words().into()))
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
    let found = open(paths).await?;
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

/// Keep what the files hold.
#[tauri::command]
pub async fn import_health_files(
    window: tauri::Window,
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<HealthFile>> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let found = open(paths).await?;
    let now = chrono::Utc::now().timestamp();
    let kept = {
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        found
            .iter()
            .map(|f| {
                let taken = store::take(&conn, &Source::only(f.kind), &f.batch, now)?;
                Ok(about(f, taken))
            })
            .collect::<Result<Vec<_>>>()?
    };
    reading::announce(&app);
    Ok(kept)
}

/// What PM has from files, by service.
#[tauri::command]
pub fn health_files(app: AppHandle) -> Result<Vec<store::Held>> {
    let state = app.state::<AppState>();
    let held = store::held(&*state.conn()?)?;
    Ok(held.into_iter().filter(|h| h.kind.is_file()).collect())
}

/// Everything from one service's files out of PM. The files themselves stay where they are.
#[tauri::command]
pub fn remove_health_files(window: tauri::Window, app: AppHandle, kind: SourceKind) -> Result<()> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    if !kind.is_file() {
        return Err(Error::Other("That didn't come from a file.".into()));
    }
    let state = app.state::<AppState>();
    store::forget(&*state.conn()?, &Source::only(kind))?;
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
