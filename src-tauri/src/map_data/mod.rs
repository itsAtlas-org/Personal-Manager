// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The map PM can show (World Map, #1269): whether it may be streamed, fetching it a square at a time,
//! and keeping what was fetched for a while. A mod draws it and asks for squares by their numbers
//! (`mods/api/map_calls.rs`); PM fetches, keeps and decides.
//!
//! - [`source`]: the site, and the only way out to it.
//! - [`cache`]: the squares already looked at, encrypted, on this computer.
//! - [`choices`]: whether the person turned streaming on, on this computer.
//!
//! **Nothing is asked of the network until the person turns streaming on**, the site's description of
//! itself included, and turning it off stops what is on its way ([`MapData::fetch`]). What was kept is
//! still shown while it is off, until it is a month old or cleared.
//!
//! **One request for a square however many ask** ([`MapData::fetch`]): the callers share it, and it goes
//! on for as long as one of them is still there. When the last one goes, its request is dropped.
//!
//! **What was looked at stays private.** The numbers of a square are where someone looked, which can be a
//! friend's street. No log line, error or panic here carries one, nor the cache's key (a test in
//! `tests.rs` reads the sources to keep it so), and nothing about a person reaches this module: a caller
//! has three whole numbers to give and no more.

pub mod cache;
mod choices;
pub mod source;
#[cfg(test)]
pub(crate) mod testing;

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::future::{BoxFuture, FutureExt, Shared, WeakShared};
use tauri::{AppHandle, Manager};
use tokio::sync::watch;

use self::cache::CacheFile;
use self::choices::Choices;
use self::source::{Arrived, Source, Square};
use crate::mods::netfetch::{FetchError, HopFetcher, PooledHops};
use crate::{paths, AppState};

/// The map as the app holds it. A test's has a scripted network.
pub type Map = MapData<PooledHops>;

type Fetching = BoxFuture<'static, Result<Arc<Arrived>, FetchError>>;

pub struct MapData<F> {
    source: Arc<Source<F>>,
    /// PM's data folder on this computer.
    dir: PathBuf,
    /// Whether PM may stream.
    switch: watch::Sender<bool>,
    /// Held while the choice or a cache file is read, written or deleted. It counts the times the
    /// person changed the switch or cleared the cache ([`MapData::era`]).
    files: Mutex<u64>,
    fetching: Mutex<HashMap<Square, WeakShared<Fetching>>>,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// How long after launch old squares are first let go of, clear of everything else that starts then.
const FIRST_TIDY: Duration = Duration::from_secs(10 * 60);
const TIDY_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// Let go of old squares while PM runs, whether or not anyone looks at a map again: a month is what the
/// person was told.
pub fn spawn_tidier(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_TIDY).await;
        loop {
            let app = app.clone();
            let turn = tauri::async_runtime::spawn_blocking(move || {
                // After "delete everything" PM creates nothing, and there is nothing here to delete.
                if paths::data_dir_is_purged() {
                    return;
                }
                let map = app.state::<Map>();
                // A locked PM can't read its cache's key: that cache waits for the next turn.
                let open = app
                    .state::<AppState>()
                    .conn()
                    .ok()
                    .and_then(|conn| cache::existing(&conn, map.dir()));
                map.tidy(open.as_ref());
            });
            if turn.await.is_err() {
                eprintln!("map: couldn't let go of the old parts of the map");
            }
            tokio::time::sleep(TIDY_EVERY).await;
        }
    });
}

/// What became of asking for a square.
pub enum Fetched {
    /// Streaming is off, or was turned off while the square was on its way.
    Off,
    Here(Arc<Arrived>),
    Failed(FetchError),
}

impl Map {
    /// The map with PM's real network, as it was left on this computer.
    pub fn new(dir: PathBuf) -> Self {
        Self::over(PooledHops::default(), dir)
    }
}

impl<F: HopFetcher + 'static> MapData<F> {
    pub(crate) fn over(net: F, dir: PathBuf) -> Self {
        let on = choices::read(&dir).streaming;
        Self {
            source: Arc::new(Source::new(net)),
            dir,
            switch: watch::Sender::new(on),
            files: Mutex::new(0),
            fetching: Mutex::default(),
        }
    }

    /// The network edge, for a test to script and to count at.
    #[cfg(test)]
    pub fn net(&self) -> &F {
        self.source.net()
    }

    pub fn streaming(&self) -> bool {
        *self.switch.borrow()
    }

    /// The credit to show with the map, as plain text.
    pub fn credit(&self) -> String {
        self.source.credit()
    }

    /// Whether the credit changed since this was last asked, so whoever shows it reads it again.
    pub fn credit_news(&self) -> bool {
        self.source.credit_news()
    }

    fn files(&self) -> MutexGuard<'_, u64> {
        self.files.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Turn streaming on or off, and write that down. Off is off at once, whether or not it could be
    /// written; on only counts once it is. Blocking.
    pub fn set_streaming(&self, on: bool) -> io::Result<()> {
        if !on {
            return self.off(choices::turn_off);
        }
        let mut era = self.files();
        *era += 1;
        choices::write(&self.dir, &Choices { streaming: true })?;
        self.turn(true);
        Ok(())
    }

    /// Turn the switch off, then do `work` on the files. The switch goes before the wait for them, which
    /// squares being kept can make long, and once more after it: an "on" that had them in the meantime
    /// was asked for first.
    fn off(&self, work: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
        self.turn(false);
        let mut era = self.files();
        *era += 1;
        self.turn(false);
        work(&self.dir)
    }

    /// Off and on again is told as two changes, however quickly: what was on its way before them is not
    /// wanted after. On when it is on already is none.
    fn turn(&self, on: bool) {
        self.switch
            .send_if_modified(|was| std::mem::replace(was, on) != on);
    }

    /// Be as if the map had never been used on this computer: streaming off, and nothing kept. What
    /// can't be deleted doesn't keep the rest here. Blocking.
    pub fn forget(&self) -> io::Result<()> {
        self.off(|dir| {
            let squares = cache::clear(dir);
            squares.and(choices::forget(dir))
        })
    }

    /// PM's data folder on this computer, where `cache::existing` and `cache::for_store` look.
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// What was kept of a square, unpacked: empty for bare land, `None` when it isn't here. Blocking.
    pub fn look(&self, cache: &CacheFile, at: Square) -> Option<Vec<u8>> {
        let _files = self.files();
        source::unpack(&cache.get(at, now_ms())?).ok()
    }

    /// When a request began, for [`MapData::keep`] to know whether the person changed their mind since.
    pub fn era(&self) -> u64 {
        *self.files()
    }

    /// Keep a square that was asked for in `era`, unless streaming was turned off or the cache cleared
    /// since: what the person just let go of doesn't come back with a square that was on its way.
    /// Blocking.
    pub fn keep(&self, cache: &CacheFile, at: Square, packed: &[u8], era: u64) {
        let files = self.files();
        if *files == era {
            cache.put(at, packed, now_ms());
        }
    }

    /// What the kept squares take up on this computer, of every vault opened on it. Blocking.
    pub fn kept_bytes(&self) -> u64 {
        cache::bytes(&self.dir)
    }

    /// Let go of every kept square on this computer. Blocking.
    pub fn clear(&self) -> io::Result<()> {
        let mut era = self.files();
        *era += 1;
        cache::clear(&self.dir)
    }

    /// Let go of what is a month old: in the open store's cache, when it has one, and whole caches
    /// no square was kept in for that long. Blocking.
    pub fn tidy(&self, open: Option<&CacheFile>) {
        let _files = self.files();
        let now = now_ms();
        if let Some(cache) = open {
            cache.tidy(now);
        }
        cache::drop_untouched(&self.dir, now);
    }

    /// Fetch one square, if streaming is on. Turning it off meanwhile ends the wait at once.
    pub async fn fetch(&self, at: Square) -> Fetched {
        let mut switch = self.switch.subscribe();
        if !*switch.borrow_and_update() {
            return Fetched::Off;
        }
        let arriving = self.arriving(at);
        tokio::select! {
            // The switch first, so a square that arrives with it isn't handed over.
            biased;
            _ = switch.changed() => Fetched::Off,
            got = arriving => match got {
                Ok(square) => Fetched::Here(square),
                Err(e) => Fetched::Failed(e),
            },
        }
    }

    /// The request for a square: the one already on its way, or a new one. The map of them holds each
    /// weakly, so one that nobody waits for any more is dropped, and its connection with it.
    fn arriving(&self, at: Square) -> Shared<Fetching> {
        let mut fetching = self.fetching.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(there) = fetching.get(&at).and_then(WeakShared::upgrade) {
            return there;
        }
        fetching.retain(|_, f| f.upgrade().is_some());
        let source = Arc::clone(&self.source);
        let new = async move { source.square(at).await.map(Arc::new) }
            .boxed()
            .shared();
        if let Some(weak) = new.downgrade() {
            fetching.insert(at, weak);
        }
        new
    }
}

#[cfg(test)]
mod tests;
