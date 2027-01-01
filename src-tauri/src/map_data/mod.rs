// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The map PM can show (World Map, #1269): whether it may be streamed, fetching it a square at a time,
//! keeping what was fetched for a while, and downloading the areas the person asks for. A mod draws it and
//! asks for squares by their numbers (`mods/api/map_calls.rs`); PM fetches, keeps and decides.
//!
//! - [`source`]: the site, and the only way out to it.
//! - [`cache`]: the squares already looked at, encrypted, on this computer.
//! - [`areas`]: the areas the person downloaded, each a file ([`mbtiles`]) of the squares that cover it
//!   ([`grid`]); [`download`] gets them, a part for each press of a button, and [`folders`] says where
//!   they may be kept.
//! - [`lists`]: which postcode and which town is where, once the person asked for them; [`address`]
//!   reads what an address says, and [`geo`] places it by them.
//! - [`line`]: one at a time and the others behind it, for the areas and for the lists.
//! - [`choices`]: the small file with the switches and the list of areas, and [`shelf`] the one lock around
//!   all of the files. `crate::looks` asks a folder the person chose without waiting for it for ever.
//!
//! **Nothing is asked of the network until the person says so**, the site's description of itself
//! included. They say it in one of three ways, all in PM's own window: by turning streaming on, for what
//! they look at, by pressing Download, for that area and no more, and by pressing it for the lists of
//! postcodes and towns. None does another's work, and what has to wait its turn was pressed for all the same.
//! Turning streaming off stops what is on its way ([`MapData::fetch`]). What was kept is still shown while
//! it is off, until it is a month old or cleared, and an area until it is deleted.
//!
//! **One request for a square however many ask** ([`MapData::fetch`]): the callers share it, and it goes
//! on for as long as one of them is still there. When the last one goes, its request is dropped.
//!
//! **What was looked at stays private.** The numbers of a square are where someone looked, which can be a
//! friend's street, and so are the edges and the name of an area. No log line, error or panic here carries
//! one, nor the cache's key (a test in `tests.rs` reads the sources to keep it so).
//!
//! **Nothing about a person leaves by here.** A mod has three whole numbers to give for a square and no more.
//! [`geo`] is handed an address without whose it is, looks it up in the lists on this computer and forgets it;
//! it has no way to the network, and nothing here may name the address book
//! (`scripts/check-contacts-write-fence.mjs`). For a page that shows people, squares nearer than town level
//! aren't streamed ([`source::TOWN_ZOOM`]): which street is looked at would say where one of them lives.

pub mod address;
mod areas;
pub mod cache;
mod choices;
mod download;
pub mod folders;
pub mod geo;
pub mod grid;
mod line;
pub mod lists;
mod mbtiles;
mod shelf;
pub mod source;
#[cfg(test)]
pub(crate) mod testing;

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::future::{BoxFuture, FutureExt, Shared, WeakShared};
use tauri::{AppHandle, Manager};
use tokio::sync::watch;

pub(crate) use self::areas::patiently;
pub use self::areas::{plain_name, Place};
use self::cache::CacheFile;
use self::choices::Switches;
use self::download::Slot;
pub use self::download::{parts, Part, Refusal};
use self::lists::Desk;
pub use self::shelf::{AreaView, Deleted, Left};
use self::shelf::{Files, Shelf};
use self::source::{Arrived, Source, Square};
pub use crate::looks::{GLANCE, PATIENT};
use crate::mods::netfetch::{FetchError, HopFetcher, PooledHops};
use crate::{paths, AppState};

/// The map as the app holds it. A test's has a scripted network.
pub type Map = MapData<PooledHops>;

type Fetching = BoxFuture<'static, Result<Arc<Arrived>, FetchError>>;

pub struct MapData<F> {
    source: Arc<Source<F>>,
    /// The switch, the areas and the files, and the lock around them.
    shelf: Arc<Shelf>,
    /// The one download of an area there may be, and the ones that wait.
    slot: Slot,
    /// And the lists that were asked for.
    desk: Arc<Desk>,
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
        Self {
            source: Arc::new(Source::new(net)),
            shelf: Arc::new(Shelf::new(dir)),
            slot: Slot::default(),
            desk: Arc::default(),
            fetching: Mutex::default(),
        }
    }

    /// The network edge, for a test to script and to count at.
    #[cfg(test)]
    pub fn net(&self) -> &F {
        self.source.net()
    }

    pub fn streaming(&self) -> bool {
        *self.shelf.switch.borrow()
    }

    /// The credit to show with the map, as plain text.
    pub fn credit(&self) -> String {
        self.source.credit()
    }

    /// Whether anything a map shows beside its squares changed by itself since this was last asked: the
    /// credit, or an area that isn't there any more or is back. Whoever shows it then reads it again.
    /// Blocking.
    pub fn news(&self) -> bool {
        self.source.credit_news() | self.shelf.news()
    }

    /// Turn streaming on or off, and write that down. Off is off at once, whether or not it could be
    /// written; on only counts once it is. Blocking.
    pub fn set_streaming(&self, on: bool) -> io::Result<()> {
        if !on {
            return self.off(|files| {
                self.shelf.make_way(files)?;
                choices::turn_off(self.dir(), self.shelf.switches(), &files.areas)
            });
        }
        let mut files = self.shelf.files();
        files.era += 1;
        self.shelf.make_way(&mut files)?;
        let on = Switches {
            streaming: true,
            ..self.shelf.switches()
        };
        choices::write(self.dir(), on, &files.areas)?;
        self.turn(true);
        Ok(())
    }

    /// Whether PM may stream as near as streets for a page that shows people ([`source::TOWN_ZOOM`]), and
    /// word of it when that changes.
    pub fn streets(&self) -> watch::Receiver<bool> {
        self.shelf.streets.subscribe()
    }

    /// Say whether it may, and write that down. "Town level only" holds at once, whether or not it could be
    /// written; streets only once they are. Blocking.
    pub fn set_streets(&self, on: bool) -> io::Result<()> {
        if !on {
            self.shelf.streets.send_replace(false);
        }
        let mut files = self.shelf.files();
        self.shelf.make_way(&mut files)?;
        let switches = Switches {
            streets: on,
            ..self.shelf.switches()
        };
        choices::write(self.dir(), switches, &files.areas)?;
        self.shelf.streets.send_replace(on);
        Ok(())
    }

    /// Do `work` with the lists of postcodes and towns that are here, none of which changes meanwhile.
    /// Blocking.
    pub fn with_lists<T>(&self, work: impl FnOnce(&mut geo::Lists) -> T) -> T {
        let _files = self.shelf.files();
        // Named after the lock, so that it goes before it: Windows deletes no file that is open.
        let mut lists = geo::Lists::new(self.dir());
        work(&mut lists)
    }

    /// Turn the switch off, then do `work` on the files. The switch goes before the wait for them, which
    /// squares being kept can make long, and once more after it: an "on" that had them in the meantime
    /// was asked for first.
    fn off<T>(&self, work: impl FnOnce(&mut Files) -> T) -> T {
        self.turn(false);
        let mut files = self.shelf.files();
        files.era += 1;
        self.turn(false);
        work(&mut files)
    }

    /// Off and on again is told as two changes, however quickly: what was on its way before them is not
    /// wanted after. On when it is on already is none.
    fn turn(&self, on: bool) {
        self.shelf
            .switch
            .send_if_modified(|was| std::mem::replace(was, on) != on);
    }

    /// Be as if the map had never been used on this computer: streaming off, every download stopped, no area,
    /// no list and nothing kept. What can't be deleted doesn't keep the rest here, and an area whose file
    /// stays is still on the list ([`Left`]). Blocking.
    pub fn forget(&self) -> Left {
        self.turn(false);
        self.shelf.streets.send_replace(false);
        self.shelf.set_folder(None);
        self.stop_downloads();
        self.end_lists();
        // The folders the person chose first: nobody waits for those with the files held.
        let there = self.shelf.erase_there();
        self.off(|files| {
            let mut left = self.shelf.delete_all(files, there);
            for stays in areas::clear_own(self.dir()) {
                if !left.areas.iter().any(|named| named.starts_with(&stays)) {
                    left.areas.push(stays);
                }
            }
            let lists = lists::clear(self.dir());
            let squares = cache::clear(self.dir()).and(lists);
            let list = if files.areas.is_empty() {
                self.shelf.forget_list()
            } else {
                self.shelf.save(files)
            };
            left.kept = squares.and(list).is_err();
            left
        })
    }

    /// Forget the areas [`MapData::forget`] couldn't delete, once the person has been told where they are, and
    /// of a list that couldn't be read. Blocking.
    pub fn forget_the_list(&self) -> io::Result<()> {
        self.shelf.files().areas.clear();
        self.shelf.forget_list()
    }

    /// Whether PM couldn't read all of a list of areas, in this run or before it, so that files of areas it
    /// doesn't show may be in folders the person chose. Blocking.
    pub fn list_unread(&self) -> bool {
        self.shelf.list_unread()
    }

    /// What `work` finds in a folder the person chose, or `None` when that doesn't answer within `limit`
    /// ([`GLANCE`], [`PATIENT`]). Everything that looks there for an answer goes this way. Blocking.
    pub fn ask_folder<T: Send + 'static>(
        &self,
        folder: &Path,
        limit: Duration,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        self.shelf.looks.at(folder, limit, work)
    }

    /// PM's data folder on this computer, where `cache::existing` and `cache::for_store` look.
    pub fn dir(&self) -> &Path {
        &self.shelf.dir
    }

    /// A square from the areas that are here, unpacked: empty for bare land, `None` when none has it.
    /// Blocking.
    pub fn look_in_areas(&self, at: Square) -> Option<Vec<u8>> {
        self.shelf.look(at)
    }

    /// Every area as it stands, the newest first. Blocking.
    pub fn areas(&self) -> Vec<AreaView> {
        self.shelf.views(&self.slot.coming(), true)
    }

    /// The same, with what the last look found in the folders the person chose: for an answer that waits for
    /// none of them. Blocking.
    pub fn areas_as_last_seen(&self) -> Vec<AreaView> {
        self.shelf.views(&self.slot.coming(), false)
    }

    /// How many areas there are, whole or not. Blocking.
    pub fn area_count(&self) -> usize {
        self.shelf.files().areas.len()
    }

    /// What the areas take up on this computer, in the person's own folders too, with what is in PM's folders
    /// for them that none of them has. Blocking.
    pub fn area_bytes(&self) -> u64 {
        self.shelf.area_bytes()
    }

    /// The folder the person chose for the areas they download, or `None` for PM's own ([`MapData::own_folder`]).
    pub fn chosen_folder(&self) -> Option<PathBuf> {
        self.shelf.folder().map(PathBuf::from)
    }

    /// PM's own folder of areas, whether or not it is there yet.
    pub fn own_folder(&self) -> PathBuf {
        areas::own_folder(self.dir())
    }

    /// Make that one, for the person to look into.
    pub fn make_own_folder(&self) -> io::Result<()> {
        areas::make_own_folder(self.dir())
    }

    /// Keep the areas from now on in the folder the person chose in the system's own window, or in PM's own again.
    /// Those that are here stay where they are. It holds once it is written down. Blocking.
    pub fn choose_folder(&self, folder: Option<String>) -> io::Result<()> {
        let mut files = self.shelf.files();
        self.shelf.make_way(&mut files)?;
        let switches = Switches {
            folder: folder.clone(),
            ..self.shelf.switches()
        };
        choices::write(self.dir(), switches, &files.areas)?;
        self.shelf.set_folder(folder);
        Ok(())
    }

    /// What was kept of a square, unpacked: empty for bare land, `None` when it isn't here. Blocking.
    pub fn look(&self, cache: &CacheFile, at: Square) -> Option<Vec<u8>> {
        let _files = self.shelf.files();
        source::unpack(&cache.get(at, now_ms())?).ok()
    }

    /// When a request began, for [`MapData::keep`] to know whether the person changed their mind since.
    pub fn era(&self) -> u64 {
        self.shelf.files().era
    }

    /// Keep a square that was asked for in `era`, unless streaming was turned off or the cache cleared
    /// since: what the person just let go of doesn't come back with a square that was on its way.
    /// Blocking.
    pub fn keep(&self, cache: &CacheFile, at: Square, packed: &[u8], era: u64) {
        let files = self.shelf.files();
        if files.era == era {
            cache.put(at, packed, now_ms());
        }
    }

    /// What the kept squares take up on this computer, of every vault opened on it. Blocking.
    pub fn kept_bytes(&self) -> u64 {
        cache::bytes(self.dir())
    }

    /// Let go of every kept square on this computer. The areas stay. Blocking.
    pub fn clear(&self) -> io::Result<()> {
        let mut files = self.shelf.files();
        files.era += 1;
        cache::clear(self.dir())
    }

    /// Let go of what is a month old: in the open store's cache, when it has one, and whole caches
    /// no square was kept in for that long. And of what a crash left of an area nobody has. Blocking.
    pub fn tidy(&self, open: Option<&CacheFile>) {
        let files = self.shelf.files();
        let now = now_ms();
        if let Some(cache) = open {
            cache.tidy(now);
        }
        cache::drop_untouched(self.dir(), now);
        self.shelf.drop_strays(&files);
        self.drop_stray_lists();
    }

    /// Fetch one square, if streaming is on. Turning it off meanwhile ends the wait at once.
    pub async fn fetch(&self, at: Square) -> Fetched {
        let mut switch = self.shelf.switch.subscribe();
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
