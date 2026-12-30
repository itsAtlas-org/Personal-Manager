// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tidying up a large inbox (#1497): moving the piles the person said yes to ([`store::Move`]), a part at a
//! time and slowly, so that their provider isn't flooded and a press of theirs gets its turn in between.
//!
//! **Nothing moves twice.** What is still to go is kept in PM's store, and a mail that isn't in the inbox any
//! more drops out before each part. So PM can be closed in the middle and goes on when it is open again.
//! The person can stop a move, and take the whole of it back. It only ever files (INVARIANTS.md I-47).

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use chrono::Utc;
use tauri::{AppHandle, Manager};

use super::announce;
use super::filed::Wanted;
use super::filing::{self, Filed};
use super::imap::MailError;
use super::store::{self, Move, State};
use crate::error::Result;
use crate::AppState;

/// The mails of one part.
const PART: usize = 100;
/// The rest between two parts.
const REST: Duration = Duration::from_millis(1500);
/// How often in a row a part may fail before the move stands still. PM tries again once a minute.
const TRIES: i64 = 5;

const NOT_ALL_BACK: &str =
    "PM couldn't find all of them again. The others are in the folder they were moved to.";

/// Whether the moves are being carried out right now.
#[derive(Default)]
pub struct Working(AtomicBool);

/// Go on with the moves there are, if there are any and nobody does already.
pub fn go(app: &AppHandle) {
    let working = |app: &AppHandle, on| {
        let state = app.state::<AppState>();
        state.mail.tidying.0.swap(on, Ordering::SeqCst)
    };
    if !waits(app) || working(app, true) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            while part(&app).await {
                tokio::time::sleep(REST).await;
            }
            working(&app, false);
            // One that was said yes to between the last look and now, and nothing that just failed.
            if !fresh(&app) || working(&app, true) {
                break;
            }
        }
    });
}

fn next(app: &AppHandle) -> Option<Move> {
    let state = app.state::<AppState>();
    let conn = state.conn().ok()?;
    store::next(&conn).ok()?
}

fn waits(app: &AppHandle) -> bool {
    next(app).is_some()
}

fn fresh(app: &AppHandle) -> bool {
    next(app).is_some_and(|m| m.tries == 0)
}

/// Carry out a part of the next move. Whether to go on with another at once.
async fn part(app: &AppHandle) -> bool {
    let Some(job) = next(app) else { return false };
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let end = match job.state {
        State::Back => back(app, &job).await,
        _ => forth(app, &job).await,
    };
    let on = match end {
        Ok(None) => true,
        Ok(Some(why)) => note(app, epoch, &job, &why),
        Err(e) => note(app, epoch, &job, &e.to_string()),
    };
    announce(app);
    on
}

fn note(app: &AppHandle, epoch: u64, job: &Move, why: &str) -> bool {
    // PM's own words, and none of a mail.
    eprintln!("mail: tidying up waits: {why}");
    let state = app.state::<AppState>();
    if let (Ok(conn), Ok(())) = (state.conn(), state.check_same_vault(epoch)) {
        // Without a connection it waits for one, however long that is.
        let most = if why == MailError::Offline.words() {
            i64::MAX
        } else {
            TRIES
        };
        let _ = store::stuck(&conn, job.id, why, most);
    }
    false
}

/// Move the next mails, and say why when that stopped.
async fn forth(app: &AppHandle, job: &Move) -> Result<Option<String>> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let mails = store::next_mails(&*state.conn()?, job.id, PART)?;
    let mut done = Filed::default();
    if !mails.is_empty() {
        let wanted: Vec<Wanted> = mails
            .iter()
            .map(|id| Wanted {
                id: *id,
                folder: job.folder,
                from: None,
            })
            .collect();
        done = filing::file_part(app, epoch, &wanted, job.press).await?;
    }
    let went = match done.stopped {
        Some(_) => done.moved,
        None => mails,
    };
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    if done.stopped.is_none() || !went.is_empty() {
        store::went(&conn, job.id, &went, Utc::now())?;
    }
    Ok(done.stopped)
}

/// Put the next ones back. The move is forgotten once all of it is.
async fn back(app: &AppHandle, job: &Move) -> Result<Option<String>> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let (done, more) = filing::undo_part(app, epoch, job.press, PART).await?;
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    if done.stopped.is_some() {
        return Ok(done.stopped);
    }
    if done.missing > 0 {
        store::missed(&conn, job.id, NOT_ALL_BACK)?;
    }
    if !more {
        store::is_back(&conn, job.id, Utc::now())?;
    }
    Ok(None)
}
