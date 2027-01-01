// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fetches the files to keep, one after the other, for as long as PM runs. It asks the source once more
//! what the file is now, so what is kept is never older than what the sync saw.
//!
//! It waits while the computer runs on its battery, except for a file the person opened. An account that
//! can't be reached makes it wait, a file that can't be had only makes it go on to the next.

use std::time::{Duration, Instant};

use chrono::{DateTime, TimeDelta, Utc};
use tauri::{AppHandle, Manager};

use super::{Incoming, Next, Why};
use crate::blocking::spawn_blocking_result;
use crate::drive;
use crate::error::{Error, Result};
use crate::{paths, settings, AppState};

/// How long after one file the next begins.
const BETWEEN: Duration = Duration::from_secs(2);
/// How often PM looks when there was nothing to do.
const IDLE: Duration = Duration::from_secs(60);
/// How long PM leaves the sources alone after one couldn't be reached.
const AWAY: Duration = Duration::from_secs(5 * 60);
/// How long the source has to answer while somebody waits for a file PM has a copy of.
const SOON: Duration = Duration::from_secs(6);
const SWEEP_EVERY: TimeDelta = TimeDelta::hours(1);

/// What came of one turn.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Turn {
    /// One file was dealt with, kept or not.
    Done,
    Nothing,
    /// This account couldn't be reached.
    Away(String),
}

/// What the loop knows from its turns before.
#[derive(Clone, Default)]
struct Before {
    /// When the copies of which vault were last put in order.
    swept: Option<(u64, DateTime<Utc>)>,
    away: Vec<(String, Instant)>,
}

pub fn spawn_fetcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut before = Before::default();
        let mut wait = IDLE;
        loop {
            // A file that was opened ends the wait.
            let state = app.state::<AppState>();
            let _ = tokio::time::timeout(wait, state.copies_wanted.notified()).await;
            before.away.retain(|(_, since)| since.elapsed() < AWAY);
            // A task of its own: one that panics ends itself and not the loop.
            let (worker, known) = (app.clone(), before.clone());
            let turn = tauri::async_runtime::spawn(async move { take_turn(&worker, known).await });
            wait = match turn.await {
                Ok(Ok((turn, swept))) => {
                    before.swept = swept;
                    match turn {
                        Turn::Nothing => IDLE,
                        Turn::Done => BETWEEN,
                        Turn::Away(account) => {
                            before.away.push((account, Instant::now()));
                            BETWEEN
                        }
                    }
                }
                _ => IDLE,
            };
        }
    });
}

async fn take_turn(
    app: &AppHandle,
    before: Before,
) -> Result<(Turn, Option<(u64, DateTime<Utc>)>)> {
    let Before { swept, away } = before;
    if paths::data_dir_is_purged() || !settings::is_set_up(app) {
        return Ok((Turn::Nothing, swept));
    }
    let worker = app.clone();
    let (epoch, next, swept) = spawn_blocking_result("copies", move || {
        let state = worker.state::<AppState>();
        let on_battery = on_battery(&state);
        let conn = state.conn()?;
        let (epoch, now) = (state.store_epoch(), Utc::now());
        let due =
            swept.is_none_or(|(then, at)| then != epoch || now - at >= SWEEP_EVERY || now < at);
        if due {
            super::sweep(&conn, &paths::data_dir(&worker)?, now)?;
        }
        let away: Vec<String> = away.into_iter().map(|(account, _)| account).collect();
        let next = super::next(&conn, now, on_battery, &away)?;
        Ok((epoch, next, if due { Some((epoch, now)) } else { swept }))
    })
    .await?;
    let Some(next) = next else {
        return Ok((Turn::Nothing, swept));
    };
    Ok((fetch_one(app, epoch, next).await?, swept))
}

/// Whether the computer has settled on its battery.
pub fn on_battery(state: &AppState) -> bool {
    state
        .local_ai
        .power_on_battery_for(Instant::now())
        .is_some()
}

/// What an error from the source says of the file, and whether the account is better left alone for a while.
fn said(e: &Error) -> (Option<Why>, bool) {
    if matches!(e, Error::Http(_) | Error::Reauth(_)) || drive::is_rate_limited(e) {
        return (None, true);
    }
    let words = e.technical();
    if words.contains("(401") {
        (None, true)
    } else if words.contains("too large") {
        (Some(Why::TooLarge), false)
    } else if drive::is_item_forbidden_or_missing(e) {
        (Some(Why::Refused), false)
    } else {
        // This file waits for its next turn too, or it would be the only one that is ever tried.
        (Some(Why::Failed), true)
    }
}

async fn fetch_one(app: &AppHandle, epoch: u64, next: Next) -> Result<Turn> {
    let token_key = next
        .account_id
        .strip_prefix("gdrive:")
        .map(drive::account_token_key);
    let file_id = next.source_id.rsplit_once(':').map(|(_, id)| id);
    let (Some(token_key), Some(file_id)) = (token_key, file_id) else {
        return Ok(Turn::Nothing);
    };
    let miss = |why: Why| -> Result<()> {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        let seen = super::seen(&conn, &next.source_id)?;
        let (id, account) = (next.document_id, &next.account_id);
        super::missed(&conn, id, account, seen.as_deref(), why, Utc::now())
    };
    let failed = |e: Error| -> Result<Turn> {
        let (why, leave_alone) = said(&e);
        if let Some(why) = why {
            miss(why)?;
        }
        Ok(if leave_alone {
            Turn::Away(next.account_id.clone())
        } else {
            Turn::Done
        })
    };
    let file = match drive::fetch_file(&token_key, file_id).await {
        Ok(file) => file,
        Err(e) => return failed(e),
    };
    let about = super::About {
        source_id: &next.source_id,
        name: &file.name,
        mime: &file.mime_type,
        size: file.size_bytes.map(i64::unsigned_abs),
    };
    let refusal = super::allowed(&next.settings, &about)
        .err()
        .or((file.can_download == Some(false)).then_some(Why::Refused));
    if let Some(why) = refusal {
        miss(why)?;
        return Ok(Turn::Done);
    }
    let largest = usize::try_from(next.settings.largest()).unwrap_or(usize::MAX);
    let fetched = match drive::fetch_to_keep(&token_key, &file, largest).await {
        Ok(fetched) => fetched,
        Err(e) => return failed(e),
    };
    let (Some(version), Some(fetched)) = (file.content_hash(), fetched) else {
        miss(Why::Refused)?;
        return Ok(Turn::Done);
    };
    let source_id = next.source_id.clone();
    let kept = keep(
        app,
        epoch,
        next.document_id,
        source_id,
        &file,
        version,
        fetched,
    )
    .await;
    if let Err(e) = kept {
        let full = matches!(&e, Error::Io(e) if e.kind() == std::io::ErrorKind::StorageFull);
        // Not at once again: the download was for nothing.
        miss(if full { Why::NoRoom } else { Why::Failed })?;
    }
    Ok(Turn::Done)
}

/// Keep what was fetched of a file in the vault of `epoch`.
pub async fn keep(
    app: &AppHandle,
    epoch: u64,
    document_id: i64,
    source_id: String,
    file: &drive::DriveFile,
    version: String,
    fetched: drive::ToKeep,
) -> Result<()> {
    let incoming = Incoming {
        document_id,
        source_id,
        name: file.name.clone(),
        mime: file.mime_type.clone(),
        version,
        ext: fetched.ext,
        exported: fetched.exported,
        bytes: fetched.bytes,
    };
    let app = app.clone();
    spawn_blocking_result("keep copy", move || {
        let state = app.state::<AppState>();
        let conn = || {
            let conn = state.conn()?;
            state.check_same_vault(epoch)?;
            Ok(conn)
        };
        super::keep(conn, &paths::data_dir(&app)?, incoming, Utc::now()).map(|_| ())
    })
    .await
}

/// What the source says of a file now. A person is waiting, so when there is a copy to show instead, this
/// gives up soon.
pub async fn ask(
    app: &AppHandle,
    document_id: i64,
    token_key: &str,
    id: &str,
) -> Result<drive::DriveFile> {
    let has_copy = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        super::has(&conn, document_id)?
    };
    let asked = drive::fetch_file(token_key, id);
    if !has_copy {
        return asked.await;
    }
    tokio::time::timeout(SOON, asked)
        .await
        .unwrap_or_else(|_| Err(Error::Other("Google Drive didn't answer in time.".into())))
}

/// The copy of a document, read off the runtime's own threads.
pub async fn read(app: &AppHandle, document_id: i64) -> Option<super::Copy> {
    let app = app.clone();
    spawn_blocking_result("read copy", move || {
        let state = app.state::<AppState>();
        Ok(super::read(
            || state.conn(),
            &paths::data_dir(&app)?,
            document_id,
        ))
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_says_nothing_about_a_file_isnt_held_against_it() {
        let other = |words: &str| said(&Error::Other(words.into()));
        assert_eq!(
            other("Google Drive error (403): cannotDownloadFile"),
            (Some(Why::Refused), false)
        );
        assert_eq!(
            other("That Google Drive file is too large to index."),
            (Some(Why::TooLarge), false)
        );
        assert_eq!(other("Google Drive error (401)"), (None, true));
        assert_eq!(other("odd"), (Some(Why::Failed), true));
    }
}
