// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Downloading an area: one part of it for each press of a button in PM's own window, and never one more.
//!
//! **A part keeps to the site's terms** (19-12-2026) for one download: at most [`PART_SQUARES`] requests,
//! the one for the site's description among them, and [`PART_BYTES`], over [`AT_ONCE`] connections, started
//! by a person. What a failed try brought counts as well. What came by then is a map that can be used,
//! "partial", and the next part is another press.
//!
//! **A part goes on from what is here.** It asks for no square that is in the file already, so a stop, a
//! lost connection and a crash all go on the same way: when the person says so. Nothing here starts by
//! itself, at launch or after a failure.
//!
//! **A square that doesn't come is asked for once more** a moment later, and when it doesn't come then
//! either the part ends and says why ([`End`]). All of a part is of one build of the map, so its squares
//! fit together; the site makes one a week, and may take an old one away.
//!
//! One download at a time ([`Slot`]). It has nothing to do with the streaming switch: it is a yes of its
//! own, and turns nothing else on.

use std::collections::{HashSet, VecDeque};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

use futures_util::stream::{FuturesUnordered, StreamExt};
use tokio::sync::watch;

use super::areas::{plain_name, stamp, Area, Cut, End, Place};
use super::grid::{Bounds, DETAILS, MOST_SQUARES};
use super::mbtiles::{self, Uncounted};
use super::shelf::{Deleted, Files, Shelf, State};
use super::source::{Fault, Square, MAX_PACKED};
use super::MapData;
use crate::mods::netfetch::HopFetcher;

/// What the site's terms allow of one download. The bytes are a little under their 50 MB, for the headers
/// that come with each square and the site's description.
pub const PART_SQUARES: u64 = MOST_SQUARES;
pub const PART_BYTES: u64 = 49_000_000;
const AT_ONCE: usize = 4;

/// In how many parts about `bytes` in `squares` come. Less goes into one than it may bring: room is kept for a
/// largest square to the end, and one request is for the site's description.
pub fn parts(squares: u64, bytes: u64) -> u64 {
    let by_size = bytes.div_ceil(PART_BYTES - MAX_PACKED as u64);
    by_size.max(squares.div_ceil(PART_SQUARES - 1))
}

/// How long a square that didn't come is left before it is asked for again.
const SECOND_TRY_AFTER: Duration = Duration::from_secs(1);

/// How many squares are written together, and how many bytes of them at the most. A crash costs these.
const TOGETHER: usize = 32;
const TOGETHER_BYTES: usize = 4 << 20;

/// How long whoever deletes an area waits for its download to have ended. It ends in moments, unless a
/// disk doesn't answer, and it can't bring anything back after either (`shelf`).
const END_TAKES: Duration = Duration::from_secs(5);

/// The download that is going on.
pub struct Running {
    pub id: String,
    squares: AtomicU64,
    bytes: AtomicU64,
    stop: watch::Sender<bool>,
    /// It is at the folder the person chose, which can take any time.
    at_folder: AtomicBool,
}

impl Running {
    /// How many of the area's squares are here by now, and how many bytes of them.
    pub fn done(&self) -> u64 {
        self.squares.load(Ordering::Relaxed)
    }

    pub fn bytes(&self) -> u64 {
        self.bytes.load(Ordering::Relaxed)
    }

    fn came(&self, squares: u64, bytes: u64) {
        self.squares.fetch_add(squares, Ordering::Relaxed);
        self.bytes.fetch_add(bytes, Ordering::Relaxed);
    }

    fn stopped(&self) -> bool {
        *self.stop.borrow()
    }
}

/// Room for one download.
#[derive(Default)]
pub struct Slot {
    now: Mutex<Option<Arc<Running>>>,
    ended: Condvar,
}

impl Slot {
    fn claim(self: &Arc<Self>, id: &str) -> Option<Claim> {
        let mut now = self.now.lock().unwrap_or_else(PoisonError::into_inner);
        if now.is_some() {
            return None;
        }
        let running = Arc::new(Running {
            id: id.to_owned(),
            squares: AtomicU64::new(0),
            bytes: AtomicU64::new(0),
            stop: watch::Sender::new(false),
            at_folder: AtomicBool::new(false),
        });
        *now = Some(Arc::clone(&running));
        Some(Claim {
            slot: Arc::clone(self),
            running,
        })
    }

    pub fn running(&self) -> Option<Arc<Running>> {
        self.now
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Stop the download, or only area `id`'s, and wait until it has ended. Blocking.
    pub fn stop(&self, id: Option<&str>) {
        self.stop_and_wait(id, true);
    }

    /// Stop the download. One that is at a folder the person chose ends by itself when that answers, and isn't
    /// waited for. Blocking.
    pub fn stop_at_once(&self) {
        self.stop_and_wait(None, false);
    }

    fn stop_and_wait(&self, id: Option<&str>, for_a_folder: bool) {
        let now = self.now.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(running) = now
            .as_ref()
            .filter(|r| id.is_none_or(|id| r.id == id))
            .cloned()
        else {
            return;
        };
        running.stop.send_replace(true);
        let same = |now: &mut Option<Arc<Running>>| {
            now.as_ref().is_some_and(|now| Arc::ptr_eq(now, &running))
                && (for_a_folder || !running.at_folder.load(Ordering::Relaxed))
        };
        drop(self.ended.wait_timeout_while(now, END_TAKES, same));
    }
}

/// The one download there may be, for as long as this is held. A copy to a share that never answers again
/// holds it until PM is started anew: nothing can call that copy back, and another beside it could meet it.
struct Claim {
    slot: Arc<Slot>,
    running: Arc<Running>,
}

impl Claim {
    fn at_folder(&self, is: bool) {
        let _now = self.slot.now.lock().unwrap_or_else(PoisonError::into_inner);
        self.running.at_folder.store(is, Ordering::Relaxed);
        self.slot.ended.notify_all();
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        *self.slot.now.lock().unwrap_or_else(PoisonError::into_inner) = None;
        self.slot.ended.notify_all();
    }
}

/// A part that was agreed to, for [`MapData::run`].
pub struct Part {
    area: Area,
    claim: Claim,
}

/// Why a part didn't begin, or an area isn't kept in PM's own folder after all.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    Busy,
    TooLarge,
    /// The area isn't on the list, or it is whole.
    NothingToGet,
    CantSave,
    /// It stands otherwise than the person was shown.
    Differs,
    /// Something of it stays in the folder they chose.
    StaysThere,
}

impl Refusal {
    pub fn words(self) -> &'static str {
        match self {
            Self::Busy => {
                "PM is downloading an area already. Wait until that is done, or stop it first."
            }
            Self::TooLarge => {
                "That's too large for one download. Zoom in on the map, or choose Streets."
            }
            Self::NothingToGet => "There is nothing left to download of that area.",
            Self::CantSave => {
                "PM couldn't save that, so nothing was downloaded. Check that the disk isn't full and try again."
            }
            Self::Differs => {
                "PM finds something else in the folder you chose than it did before, so it hasn't changed anything. Look at that area again and choose."
            }
            Self::StaysThere => {
                "PM couldn't delete what it had put of that area in the folder you chose, which isn't encrypted. So the area still goes to that folder. Look at it again and choose."
            }
        }
    }
}

/// `work` off the async runtime. `None` when it panicked.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tokio::task::spawn_blocking(work).await.ok()
}

impl<F: HopFetcher + 'static> MapData<F> {
    /// Agree to the first part of a new area: the person pressed Download on it. It is written down before
    /// anything is asked for. Blocking.
    pub fn begin(
        &self,
        name: &str,
        bounds: Bounds,
        max_zoom: u32,
        folder: Option<PathBuf>,
    ) -> Result<Part, Refusal> {
        if !DETAILS.contains(&max_zoom) || bounds.count(max_zoom) > MOST_SQUARES {
            return Err(Refusal::TooLarge);
        }
        // A folder whose name isn't text can't be written down. `folders` has refused it before this.
        let folder = match folder.map(|f| f.into_os_string().into_string()) {
            Some(Err(_)) => return Err(Refusal::CantSave),
            Some(Ok(folder)) => Some(folder),
            None => None,
        };
        let mut id = [0u8; 16];
        getrandom::fill(&mut id).map_err(|_| Refusal::CantSave)?;
        let area = Area {
            id: hex::encode(id),
            name: plain_name(name),
            bounds,
            max_zoom,
            folder,
            at: stamp(),
            bytes: 0,
            end: End::Closed,
            placing: false,
            found: Place::Here,
        };
        let claim = self.slot.claim(&area.id).ok_or(Refusal::Busy)?;
        let mut files = self.shelf.files();
        files.areas.push(area.clone());
        if self.shelf.save(&mut files).is_err() {
            files.areas.pop();
            return Err(Refusal::CantSave);
        }
        Ok(Part { area, claim })
    }

    /// Agree to the next part of an area that isn't whole. Blocking.
    pub fn begin_next(&self, id: &str) -> Result<Part, Refusal> {
        let claim = self.slot.claim(id).ok_or(Refusal::Busy)?;
        let mut files = self.shelf.files();
        let area = files
            .areas
            .iter_mut()
            .find(|a| a.id == id && a.end != End::Ready)
            .ok_or(Refusal::NothingToGet)?;
        let was = std::mem::replace(&mut area.end, End::Closed);
        let going = area.clone();
        if self.shelf.save(&mut files).is_err() {
            for area in files.areas.iter_mut().filter(|a| a.id == id) {
                area.end = was;
            }
            return Err(Refusal::CantSave);
        }
        Ok(Part { area: going, claim })
    }

    /// Download a part. It ends by itself, whole or not, and what came of it stands in the list after.
    pub async fn run(&self, part: Part) {
        let Part { area, claim } = part;
        let end = self.fetch_part(&area, &claim).await;
        let shelf = Arc::clone(&self.shelf);
        blocking(move || {
            let end = match end {
                End::Ready => {
                    claim.at_folder(area.folder.is_some());
                    bring_home(&shelf, &area, &claim.running)
                }
                end => end,
            };
            settle(&shelf, &area, end);
            // Only now may another begin, and whoever waits for the end go on.
            drop(claim);
        })
        .await;
    }

    /// Stop the download that is going on, and wait until it has ended, unless it is only waiting for the
    /// folder the person chose. Blocking.
    pub fn stop_download(&self) {
        self.slot.stop_at_once();
    }

    /// Delete an area, and stop its download first, when it stands as the person was `shown`. Otherwise it is
    /// left as it is, its download too. Blocking.
    pub fn delete_area(&self, id: &str, shown: Place) -> Deleted {
        // Without the lock first: the folder it is in may take its time, or not answer at all.
        match self.shelf.place_of(id, self.slot.running().as_deref()) {
            None => return Deleted::Gone,
            Some(now) if now != shown => return Deleted::Differs(now),
            Some(_) => {}
        }
        self.slot.stop(Some(id));
        self.shelf.delete(id, shown)
    }

    /// Keep an area in PM's own folder after all, whatever folder the person chose for it, and put it in its
    /// place there when all of it is here. Only when it stands as they were `shown`, since PM forgets that
    /// folder: what is in it goes first, or they were told that it can't. Asks nobody for anything. Blocking.
    pub fn keep_here(&self, id: &str, shown: Place) -> Result<(), Refusal> {
        let _claim = self.slot.claim(id).ok_or(Refusal::Busy)?;
        let on_its_way = |area: &mut Area| (area.end != End::Ready).then(|| area.clone());
        let Some(mut area) = self.shelf.with_area(id, on_its_way).flatten() else {
            return Ok(());
        };
        // One that turns out to be whole in that folder is settled there by this look.
        let now = self.shelf.see(&mut area, None, true);
        if now.state != State::Partial || now.place != shown {
            return Err(Refusal::Differs);
        }
        if !self.shelf.leave_chosen(&area, shown) {
            self.shelf.with_area(id, |area| area.placing = true);
            let _ = self.shelf.save(&mut self.shelf.files());
            return Err(Refusal::StaysThere);
        }
        // Where all PM had put there was within its reach, nothing of it is there any more.
        area.placing &= shown != Place::Here;
        let mut files = self.shelf.files();
        let find = |files: &Files| files.areas.iter().position(|a| a.id == id);
        let Some(at) = find(&files) else {
            return Ok(());
        };
        let here = &mut files.areas[at];
        here.folder = None;
        here.placing = false;
        here.end = End::Closed;
        here.found = Place::Here;
        // Written down before the file moves: PM finds it by this if it ends in between.
        let saved = self.shelf.save(&mut files);
        let Some(at) = find(&files) else {
            return Ok(());
        };
        if saved.is_err() {
            files.areas[at] = area;
            return Err(Refusal::CantSave);
        }
        let here = &mut files.areas[at];
        let incoming = here.incoming_at(self.dir());
        let came = mbtiles::came(&incoming, id).map_or(0, |all| all.len() as u64);
        if came < here.bounds.count(here.max_zoom) {
            here.end = area.end;
        } else if here.move_home(self.dir()).is_ok() {
            here.at = stamp();
            here.settle_whole(here.kept_bytes(self.dir()));
        } else {
            here.end = End::Disk;
        }
        let _ = self.shelf.save(&mut files);
        Ok(())
    }

    /// Fetch what isn't here yet, as far as one part goes. [`End::Ready`] when all of it came.
    async fn fetch_part(&self, area: &Area, claim: &Claim) -> End {
        let running = &claim.running;
        let shelf = Arc::clone(&self.shelf);
        let looked_at = area.clone();
        claim.at_folder(area.folder.is_some());
        let looked = blocking(move || what_is_here(&shelf, &looked_at)).await;
        claim.at_folder(false);
        let Some(Some((here, bytes))) = looked else {
            return End::Disk;
        };
        let all = area.bounds.squares(area.max_zoom);
        let mut todo: VecDeque<_> = all
            .filter(|at| !here.contains(at))
            .map(|at| (at, false))
            .collect();
        let of = area.bounds.count(area.max_zoom);
        running.came(of - todo.len() as u64, bytes);
        if todo.is_empty() {
            return End::Ready;
        }

        let mut stop = running.stop.subscribe();
        let build = tokio::select! {
            biased;
            _ = stop.wait_for(|stop| *stop) => return End::Stopped,
            build = self.source.build_for_a_part() => match build {
                Ok(build) => build,
                Err(fault) => return why(fault),
            },
        };
        let ask = |at: Square, again: bool| {
            let build = &build;
            async move {
                if again {
                    tokio::time::sleep(SECOND_TRY_AFTER).await;
                }
                (at, again, self.source.square_of(build, at).await)
            }
        };
        let mut on_their_way = FuturesUnordered::new();
        // The site's description was one.
        let mut asked = 1;
        // What the tries that failed brought too.
        let mut came = 0;
        let mut together = Vec::new();
        let mut together_bytes = 0;
        let end = loop {
            // Room is kept for the largest each could be, so what comes never passes the limit.
            while on_their_way.len() < AT_ONCE
                && asked < PART_SQUARES
                && came + (on_their_way.len() as u64 + 1) * MAX_PACKED as u64 <= PART_BYTES
            {
                let Some((at, again)) = todo.pop_front() else {
                    break;
                };
                asked += 1;
                on_their_way.push(ask(at, again));
            }
            let got = tokio::select! {
                // The stop first, or squares that keep coming could hold it up.
                biased;
                _ = stop.wait_for(|stop| *stop) => break End::Stopped,
                got = on_their_way.next() => got,
            };
            match got {
                None if todo.is_empty() => break End::Ready,
                None => break End::Limit,
                Some((at, _, Ok(square))) => {
                    let bytes = square.packed.len();
                    came += bytes as u64;
                    running.came(1, bytes as u64);
                    together.push((at, square.packed));
                    together_bytes += bytes;
                    if together.len() >= TOGETHER || together_bytes >= TOGETHER_BYTES {
                        together_bytes = 0;
                        if let Err(end) = self.write(area, std::mem::take(&mut together)).await {
                            break end;
                        }
                    }
                }
                Some((at, false, Err(missed))) => {
                    came += missed.brought;
                    todo.push_front((at, true));
                }
                Some((_, true, Err(missed))) => break why(missed.fault),
            }
        };
        match self.write(area, together).await {
            Ok(()) => end,
            Err(end) => end,
        }
    }

    /// Write squares into the area's file, unless the person deleted it meanwhile.
    async fn write(&self, area: &Area, squares: Vec<(Square, Vec<u8>)>) -> Result<(), End> {
        if squares.is_empty() {
            return Ok(());
        }
        let (shelf, id, credit) = (
            Arc::clone(&self.shelf),
            area.id.clone(),
            self.source.credit(),
        );
        let written = blocking(move || {
            shelf.with_area(&id, |area| {
                Area::make_incoming(&shelf.dir).is_ok()
                    && mbtiles::add(
                        &area.incoming_at(&shelf.dir),
                        &area.about(&credit),
                        &squares,
                    )
                    .is_ok()
            })
        })
        .await;
        match written {
            Some(Some(true)) => Ok(()),
            Some(None) => Err(End::Stopped),
            Some(Some(false)) | None => Err(End::Disk),
        }
    }
}

fn why(fault: Fault) -> End {
    match fault {
        Fault::NoAnswer(_) => End::Network,
        Fault::BadAnswer(_) => End::Site,
    }
}

/// The squares of an area that are here already, and how much they take up. `None` when what is here can't be
/// read now: it stays, for a part that can.
fn what_is_here(shelf: &Shelf, area: &Area) -> Option<(HashSet<Square>, u64)> {
    let size = |file: &Path| std::fs::metadata(file).map_or(0, |about| about.len());
    {
        let _files = shelf.files();
        let incoming = area.incoming_at(&shelf.dir);
        if incoming.try_exists().ok()? {
            match mbtiles::came(&incoming, &area.id) {
                Ok(squares) => return Some((squares, size(&incoming))),
                Err(Uncounted::NotNow) => return None,
                // It would be in the way of the squares to come.
                Err(Uncounted::Broken) => area.drop_incoming(&shelf.dir).ok()?,
            }
        }
    }
    let home = shelf.ask_patiently(area, |area, dir| {
        matches!(area.is_home(dir), Ok(true)).then(|| area.kept_bytes(dir))
    });
    Some(match home? {
        // Only a whole one is ever there.
        Some(bytes) => (area.bounds.squares(area.max_zoom).collect(), bytes),
        None => (HashSet::new(), 0),
    })
}

/// Put a whole area where it is to be kept. At a folder the person chose it works without the lock, for as
/// long as that folder takes, and asks the list afterwards whether the area is still wanted there.
fn bring_home(shelf: &Shelf, area: &Area, running: &Running) -> End {
    let trouble = |e: Option<io::Error>| match e.map(|e| e.kind()) {
        None => End::Stopped,
        Some(_) if area.folder.is_none() => End::Disk,
        Some(io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded) => End::Disk,
        Some(_) => End::Folder,
    };
    let dir = &shelf.dir;
    let chosen = area.folder.is_some();
    let put = if chosen {
        // Wakes a drive that sleeps, or waits for a network that doesn't answer.
        let home = area.is_home(dir);
        if running.stopped() {
            return End::Stopped;
        }
        match home {
            Err(e) => return trouble(Some(e)),
            // PM ended after it was put there.
            Ok(true) => Ok(area.drop_copy(dir).is_err()),
            Ok(false) => {
                // Should PM be killed from here on, it knows that something can be there.
                shelf.with_area(&area.id, |area| area.placing = true);
                let _ = shelf.save(&mut shelf.files());
                match area.move_home(dir) {
                    Ok(()) => Ok(area.placing && !matches!(area.drop_copy(dir), Ok(true))),
                    // Another disk, most likely.
                    Err(_) => copy_home(area, dir, running),
                }
            }
        }
    } else {
        match shelf.with_area(&area.id, |area| area.move_home(dir)) {
            None => return End::Stopped,
            Some(Ok(())) => Ok(false),
            Some(Err(_)) => copy_home(area, dir, running),
        }
    };
    let (end, left) = match put {
        Ok(left) => (End::Ready, left),
        Err(Cut { why, left }) => (trouble(why), left),
    };
    let wanted = shelf.with_area(&area.id, |area| {
        area.placing = left && chosen;
        if end == End::Ready {
            let _ = area.drop_incoming(dir);
        }
    });
    if wanted.is_none() {
        // The person deleted it meanwhile.
        let _ = area.leave_chosen(dir, Place::Here);
        let _files = shelf.files();
        let _ = area.drop_own(dir);
        return End::Stopped;
    }
    end
}

/// Put a whole area in its place on another disk. Says whether something of an earlier copy can be left.
fn copy_home(area: &Area, dir: &Path, running: &Running) -> Result<bool, Cut> {
    let left = area.copy_near(dir, || running.stopped())?;
    area.finish_copy(dir).map_err(|cut| Cut {
        left: cut.left || left,
        ..cut
    })?;
    Ok(left)
}

/// Write down how a part ended. Where that can't be written, what stands there from the beginning is that
/// PM closed, and the next part finds out what is here.
fn settle(shelf: &Shelf, area: &Area, end: End) {
    // Of the folder the person chose too, so before the lock.
    let whole = (end == End::Ready).then(|| area.kept_bytes(&shelf.dir));
    let found = shelf.with_area(&area.id, |area| {
        area.at = stamp();
        match whole {
            Some(bytes) => area.settle_whole(bytes),
            None => area.end = end,
        }
    });
    if found.is_some() {
        let _ = shelf.save(&mut shelf.files());
    }
}

#[cfg(test)]
#[path = "download_tests.rs"]
mod tests;
