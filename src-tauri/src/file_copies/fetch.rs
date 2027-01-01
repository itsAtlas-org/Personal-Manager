// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fetches the files to keep, one after the other, for as long as PM runs. It asks the source once more
//! what the file is now, so what is kept is never older than what the sync saw.
//!
//! It waits while the computer runs on its battery, except for a file the person opened. An account that
//! can't be reached makes it wait, a file that can't be had only makes it go on to the next.

use std::future::Future;
use std::io::{self, Read};
use std::path::Path;
use std::time::{Duration, Instant};

use chrono::{DateTime, TimeDelta, Utc};
use futures_util::{Stream, StreamExt};
use tauri::{AppHandle, Manager};
use tokio::sync::mpsc;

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
/// A download that nothing has come of for this long has broken off.
const SILENT: Duration = Duration::from_secs(60);
/// How long the source has to begin with one: it may ask PM to wait a minute first.
const TO_BEGIN: Duration = Duration::from_secs(150);
/// How often in a row a download that broke off goes on where it was.
const GOES_ON: u32 = 5;
/// One that broke off for good after this much isn't begun again at the next turn.
const DEAR: u64 = 100 << 20;
/// What stays free on the disk.
const LEFT_FREE: u64 = 1 << 30;
/// Pieces that wait to be written. The download waits when there are more.
const WAITING: usize = 16;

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
    let (Some(version), Some((export, ext))) = (file.content_hash(), drive::keep_plan(&file))
    else {
        miss(Why::Refused)?;
        return Ok(Turn::Done);
    };
    if !has_room(&paths::data_dir(app)?, file_size(&file)) {
        miss(Why::NoRoom)?;
        return Ok(Turn::Done);
    }
    let (id, source_id) = (next.document_id, next.source_id.clone());
    let kept = if let Some(export) = export {
        let bytes = match drive::export_to_keep(&token_key, &file, export).await {
            Ok(bytes) => bytes,
            Err(e) => return failed(e),
        };
        let fetched = ToKeep::held(bytes, ext, true);
        keep(app, epoch, id, source_id, &file, version, fetched).await
    } else {
        // Written while it arrives, so that no file is ever in memory as a whole.
        let (to, from) = mpsc::channel(WAITING);
        let fetched = ToKeep {
            bytes: Box::new(Arriving::new(from)),
            size: file_size(&file),
            ext,
            exported: false,
        };
        let (kept, brought) = tokio::join!(
            keep(app, epoch, id, source_id, &file, version, fetched),
            bring(&token_key, &file, next.settings.largest(), to),
        );
        // Without all of it there is no copy either, and this says why.
        if let Err(e) = brought {
            return failed(e);
        }
        kept
    };
    if let Err(e) = kept {
        let full = matches!(&e, Error::Io(e) if e.kind() == std::io::ErrorKind::StorageFull);
        // Not at once again: the download was for nothing.
        miss(if full { Why::NoRoom } else { Why::Failed })?;
    }
    Ok(Turn::Done)
}

fn file_size(file: &drive::DriveFile) -> Option<u64> {
    file.size_bytes.map(i64::unsigned_abs)
}

/// Whether the disk has room for a file of that size and some to spare. Yes when that can't be told.
fn has_room(data_dir: &Path, size: Option<u64>) -> bool {
    let free = crate::hardware::volume_of(data_dir).map(|volume| volume.free);
    free.is_none_or(|free| free >= size.unwrap_or(0).saturating_add(LEFT_FREE))
}

/// A file on its way to [`keep`].
pub struct ToKeep {
    bytes: Box<dyn Read + Send>,
    size: Option<u64>,
    ext: String,
    /// The provider wrote it out of a document of its own: these aren't the source's bytes.
    exported: bool,
}

impl ToKeep {
    /// One that is here already.
    pub fn held(bytes: Vec<u8>, ext: String, exported: bool) -> Self {
        Self {
            size: Some(bytes.len() as u64),
            bytes: Box::new(io::Cursor::new(bytes)),
            ext,
            exported,
        }
    }
}

/// A piece of a download, an empty one after the last, or that it broke off.
type Piece = io::Result<Vec<u8>>;

/// A download as something to read, for the thread that encrypts it. It ends well only after its last piece.
struct Arriving {
    from: mpsc::Receiver<Piece>,
    piece: io::Cursor<Vec<u8>>,
    over: bool,
}

impl Arriving {
    fn new(from: mpsc::Receiver<Piece>) -> Self {
        Self {
            from,
            piece: io::Cursor::default(),
            over: false,
        }
    }
}

impl Read for Arriving {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            let read = self.piece.read(buf)?;
            if read > 0 || self.over || buf.is_empty() {
                return Ok(read);
            }
            let broke_off = || Err(io::ErrorKind::UnexpectedEof.into());
            let next = self.from.blocking_recv().unwrap_or_else(broke_off)?;
            self.over = next.is_empty();
            self.piece = io::Cursor::new(next);
        }
    }
}

/// Download a file to `to`, which also hears when that fails.
async fn bring(
    token_key: &str,
    file: &drive::DriveFile,
    largest: u64,
    to: mpsc::Sender<Piece>,
) -> Result<()> {
    let open = |from| drive::download(token_key, file, from);
    let same = || async {
        let now = drive::fetch_file(token_key, &file.id).await?;
        Ok(now.content_hash() == file.content_hash())
    };
    let brought = pieces(open, same, file_size(file), largest, &to).await;
    let last = match brought {
        Ok(()) => Ok(Vec::new()),
        Err(_) => Err(io::ErrorKind::UnexpectedEof.into()),
    };
    let _ = to.send(last).await;
    brought
}

/// Everything `open` has, in pieces. Where the connection breaks off it goes on from there, as long as the
/// file is the `same` still.
async fn pieces<S, O, A>(
    open: impl Fn(u64) -> O,
    same: impl Fn() -> A,
    size: Option<u64>,
    largest: u64,
    to: &mpsc::Sender<Piece>,
) -> Result<()>
where
    S: Stream<Item = Result<Vec<u8>>> + Unpin,
    O: Future<Output = Result<S>>,
    A: Future<Output = Result<bool>>,
{
    let silent = || Error::Io(io::ErrorKind::TimedOut.into());
    let (mut got, mut in_a_row) = (0u64, 0);
    loop {
        let before = got;
        let stretch = async {
            if got > 0 && !same().await? {
                return Err(Error::Other("The file changed while it came.".into()));
            }
            let begun = tokio::time::timeout(TO_BEGIN, open(got)).await;
            let mut stream = begun.map_err(|_| silent())??;
            while let Some(piece) = tokio::time::timeout(SILENT, stream.next())
                .await
                .map_err(|_| silent())?
            {
                let piece = piece?;
                got += piece.len() as u64;
                if got > largest {
                    return Err(Error::Other("That file is too large to keep.".into()));
                }
                // Nobody writes it down any more: whoever did says why.
                if !piece.is_empty() && to.send(Ok(piece)).await.is_err() {
                    return Ok(());
                }
            }
            match size {
                Some(size) if size != got => Err(Error::Io(io::ErrorKind::UnexpectedEof.into())),
                _ => Ok(()),
            }
        };
        let Err(e) = stretch.await else {
            return Ok(());
        };
        in_a_row = if got > before { 1 } else { in_a_row + 1 };
        let broke_off = matches!(e, Error::Http(_) | Error::Io(_));
        if !broke_off || got == 0 || size.is_some_and(|size| got >= size) {
            return Err(e);
        }
        if in_a_row > GOES_ON {
            let dear = got >= DEAR;
            return Err(if dear { silent() } else { e });
        }
        tokio::time::sleep(Duration::from_secs(1 << in_a_row)).await;
    }
}

/// Fetch the file of a copy PM has once more: PM has just changed it at its source.
pub async fn again(app: &AppHandle, document_id: i64) -> Result<()> {
    let (epoch, next) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        (state.store_epoch(), super::kept_one(&conn, document_id)?)
    };
    if let Some(next) = next {
        fetch_one(app, epoch, next).await?;
    }
    Ok(())
}

/// Keep what was fetched of a file in the vault of `epoch`.
pub async fn keep(
    app: &AppHandle,
    epoch: u64,
    document_id: i64,
    source_id: String,
    file: &drive::DriveFile,
    version: String,
    fetched: ToKeep,
) -> Result<()> {
    let beside = if file.is_google_doc() {
        crate::commands::doc_to_edit(app, &source_id).await
    } else {
        None
    };
    let incoming = Incoming {
        document_id,
        source_id,
        name: file.name.clone(),
        mime: file.mime_type.clone(),
        version,
        ext: fetched.ext,
        exported: fetched.exported,
        bytes: fetched.bytes,
        size: fetched.size,
        beside,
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
            other("That file is too large to keep."),
            (Some(Why::TooLarge), false)
        );
        assert_eq!(other("Google Drive error (401)"), (None, true));
        assert_eq!(other("odd"), (Some(Why::Failed), true));
    }

    /// A source that breaks off after each of `stretches` bytes, and what arrived of it.
    async fn fetched(whole: &[u8], stretches: &[usize], largest: u64) -> (Result<()>, Piece) {
        let (to, from) = mpsc::channel(2);
        let asked = std::cell::Cell::new(0);
        let open = |from: u64| {
            let turn = asked.replace(asked.get() + 1);
            let from = usize::try_from(from).unwrap();
            let until = stretches.get(turn).map(|n| from + n);
            let now = whole[from..until.unwrap_or(whole.len())].to_vec();
            let mut all: Vec<Result<Vec<u8>>> = now.chunks(3).map(|c| Ok(c.to_vec())).collect();
            if until.is_some() {
                all.push(Err(Error::Io(io::ErrorKind::ConnectionReset.into())));
            }
            std::future::ready(Ok(futures_util::stream::iter(all)))
        };
        // Not one of tokio's, which would stop its paused clock.
        let reading = std::thread::spawn(move || {
            let mut all = Vec::new();
            Arriving::new(from).read_to_end(&mut all).map(|_| all)
        });
        let same = || std::future::ready(Ok(true));
        let brought = pieces(open, same, Some(whole.len() as u64), largest, &to).await;
        if brought.is_ok() {
            to.send(Ok(Vec::new())).await.unwrap();
        }
        drop(to);
        (brought, reading.join().unwrap())
    }

    #[tokio::test(start_paused = true)]
    async fn a_download_goes_on_where_it_broke_off() {
        let whole: Vec<u8> = (0..100).collect();
        let (brought, read) = fetched(&whole, &[10, 0, 0, 25, 1], u64::MAX).await;
        brought.unwrap();
        assert_eq!(read.unwrap(), whole);
        // Nothing came at all, or nothing more: it isn't tried for ever, and half a file isn't one.
        for broken in [&[0][..], &[10, 0, 0, 0, 0, 0, 0]] {
            let (brought, read) = fetched(&whole, broken, u64::MAX).await;
            assert!(brought.is_err() && read.is_err(), "{broken:?}");
        }
        let (brought, read) = fetched(&whole, &[], 50).await;
        assert_eq!(said(&brought.unwrap_err()).0, Some(Why::TooLarge));
        assert!(read.is_err());
    }
}
