// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What there is of the map on this computer, behind one lock: the switch, the list of areas and every
//! file. Whatever writes to or deletes one of the map's files in PM's own folder holds that lock; only a whole
//! area on its way to a folder the person chose is moved out of there without it.
//!
//! **Nobody waits under it for a folder the person chose**, to look there, to write or to delete. Such a
//! folder can be on a drive that takes its time or on a network that doesn't answer any more, and that is
//! nothing to whoever only wants a square, or the switch off. What was seen or done there is carried in
//! after, and matters only to an area that is still on the list. Whoever wants an answer from such a folder
//! asks it through [`Shelf::ask`] or [`Shelf::ask_patiently`], which don't wait for ever either (`crate::looks`).
//!
//! **The list says what there may be.** A download looks its area up in it, under the lock, each time it
//! writes ([`Shelf::with_area`]) and once more when it has put the file in its place, so once the person
//! deleted the area nothing of it comes back.
//!
//! **A list PM couldn't read** has areas on it that this PM knows nothing of ([`Shelf::list_unread`]). For
//! as long as there is one, no file is taken for one that nobody has, and the person is told.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::watch;

use super::areas::{self, Area, End, Erased, Place};
use super::choices::{self, Choices, Switches};
use super::download::Coming;
use super::grid::Bounds;
use super::mbtiles;
use super::source::{self, Square};
use crate::looks::{Looks, GLANCE, PATIENT};

pub struct Shelf {
    /// PM's data folder on this computer.
    pub dir: PathBuf,
    /// Whether PM may stream.
    pub switch: watch::Sender<bool>,
    /// Whether it may stream as near as streets for a page that shows people.
    pub streets: watch::Sender<bool>,
    /// Where areas are kept from now on, or `None` for PM's own folder.
    folder: Mutex<Option<String>>,
    files: Mutex<Files>,
    pub looks: Looks,
    /// The list couldn't be read whole when PM started, and the file it is in still has to be put aside before
    /// anything is written in its place.
    in_the_way: AtomicBool,
}

pub struct Files {
    /// How often the person changed the switch or cleared the cache (`MapData::era`).
    pub era: u64,
    pub areas: Vec<Area>,
    /// An area went missing or came back, and nobody has been told yet.
    news: bool,
}

/// What stands of an area. The map's contract (`src/kit/mapData.ts`) has the same words but one
/// ([`State::for_a_mod`]).
#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Ready,
    /// Some of it is here.
    Partial,
    Downloading,
    /// The person pressed for a part of it, and another area is being downloaded.
    Waiting,
    /// It was whole, and its file isn't there now, or what is there can't be used.
    Missing,
}

impl State {
    /// As a mod is told: one that waits its turn is on its way.
    pub fn for_a_mod(self) -> Self {
        match self {
            Self::Waiting => Self::Downloading,
            other => other,
        }
    }
}

/// An area as PM's own window shows it. A mod is told less (`mods/api/map_calls.rs`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AreaView {
    pub id: String,
    pub name: String,
    pub bounds: Bounds,
    pub max_zoom: u32,
    pub state: State,
    /// What there is where it is kept. Deleting it names what the person was shown here.
    pub place: Place,
    pub bytes: u64,
    /// How many of its squares are here, and how many it has.
    pub squares: u64,
    pub of: u64,
    /// How its last part ended, if none is running or waits its turn.
    pub end: Option<End>,
    pub at: String,
    /// The folder the person chose for it.
    pub folder: Option<String>,
}

/// What a look found of an area.
pub struct Seen {
    pub state: State,
    pub place: Place,
    squares: u64,
    bytes: u64,
}

/// What became of deleting one area.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Deleted {
    /// It is off the list, and what PM could see of it is deleted.
    Gone,
    /// This is how it stands now, which isn't what the person was shown. Nothing was deleted, and it is still
    /// on the list.
    Differs(Place),
    /// Its file couldn't be deleted, so it is still on the list.
    Failed,
}

/// What the person's "delete all of it" couldn't.
#[derive(Default)]
pub struct Left {
    /// Something of what PM keeps by itself: a kept square, which is encrypted, or its own small file.
    pub kept: bool,
    /// Areas whose file couldn't be reached or deleted. They are still on the list.
    pub areas: Vec<PathBuf>,
    /// Files in an area's place that aren't PM's, which PM left alone.
    pub strangers: Vec<PathBuf>,
    /// PM couldn't read all of a list of areas ([`Shelf::list_unread`]), so files of theirs may be in folders
    /// the person chose.
    pub list_unread: bool,
}

impl Left {
    /// Whether there is nothing to tell the person of.
    pub fn is_nothing(&self) -> bool {
        !self.kept && self.areas.is_empty() && self.strangers.is_empty() && !self.list_unread
    }
}

/// What became of each area in the folder the person chose for it, by its id, and what of it can be there
/// still.
pub type ErasedThere = HashMap<String, (Erased, Vec<PathBuf>)>;

impl Shelf {
    pub fn new(dir: PathBuf) -> Self {
        let Choices {
            switches:
                Switches {
                    streaming,
                    streets,
                    folder,
                },
            areas,
            unread,
        } = choices::read(&dir);
        if unread {
            eprintln!("map: couldn't read all of the list of areas, so it will be put aside");
        }
        Self {
            dir,
            switch: watch::Sender::new(streaming),
            streets: watch::Sender::new(streets),
            folder: Mutex::new(folder),
            files: Mutex::new(Files {
                era: 0,
                areas,
                news: false,
            }),
            looks: Looks::default(),
            in_the_way: AtomicBool::new(unread),
        }
    }

    pub fn files(&self) -> MutexGuard<'_, Files> {
        self.files.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether there is a list of areas PM couldn't read all of: this run's, or one that was put aside, now or
    /// by a PM before this one.
    pub fn list_unread(&self) -> bool {
        self.in_the_way.load(Ordering::Relaxed) || choices::is_one_aside(&self.dir)
    }

    /// Read a list that couldn't be read once more: a disk that failed for a moment may answer now. The switch
    /// stays as the person has seen it since PM started.
    fn read_again(&self, files: &mut Files) {
        if !self.in_the_way.load(Ordering::Relaxed) {
            return;
        }
        let Choices { areas, unread, .. } = choices::read(&self.dir);
        if unread {
            return;
        }
        let since = std::mem::replace(&mut files.areas, areas);
        for area in since {
            if !files.areas.iter().any(|a| a.id == area.id) {
                files.areas.push(area);
            }
        }
        files.news = true;
        self.in_the_way.store(false, Ordering::Relaxed);
    }

    /// Before anything is written where the list is: put one that can't be read aside, or it would be lost for
    /// good.
    pub fn make_way(&self, files: &mut Files) -> io::Result<()> {
        self.read_again(files);
        if self.in_the_way.load(Ordering::Relaxed) {
            choices::put_aside(&self.dir)?;
            self.in_the_way.store(false, Ordering::Relaxed);
        }
        Ok(())
    }

    /// Delete the list, and the ones that were put aside: whoever does this tells the person of those.
    pub fn forget_list(&self) -> io::Result<()> {
        choices::forget(&self.dir)?;
        self.in_the_way.store(false, Ordering::Relaxed);
        Ok(())
    }

    /// Write down what there is, the switches as they stand.
    pub fn save(&self, files: &mut Files) -> io::Result<()> {
        self.make_way(files)?;
        // Read first: an "off" must not wait for the disk.
        let switches = self.switches();
        choices::write(&self.dir, switches, &files.areas)
    }

    pub fn switches(&self) -> Switches {
        Switches {
            streaming: *self.switch.borrow(),
            streets: *self.streets.borrow(),
            folder: self.folder(),
        }
    }

    pub fn folder(&self) -> Option<String> {
        let folder = self.folder.lock().unwrap_or_else(PoisonError::into_inner);
        folder.clone()
    }

    pub fn set_folder(&self, chosen: Option<String>) {
        *self.folder.lock().unwrap_or_else(PoisonError::into_inner) = chosen;
    }

    /// Do `work` on an area, unless the person deleted it meanwhile.
    pub fn with_area<T>(&self, id: &str, work: impl FnOnce(&mut Area) -> T) -> Option<T> {
        self.files().areas.iter_mut().find(|a| a.id == id).map(work)
    }

    /// `work` on an area where it is kept, for something to show. `None` when that is a folder the person chose
    /// and it doesn't answer soon; `work` goes on by itself then. Hold no lock.
    pub fn ask<T: Send + 'static>(
        &self,
        area: &Area,
        work: impl FnOnce(&Area, &Path) -> T + Send + 'static,
    ) -> Option<T> {
        self.ask_for(GLANCE, area, work)
    }

    /// The same for something to do there, or to draw from there: a drive that sleeps gets the time to wake.
    pub fn ask_patiently<T: Send + 'static>(
        &self,
        area: &Area,
        work: impl FnOnce(&Area, &Path) -> T + Send + 'static,
    ) -> Option<T> {
        self.ask_for(PATIENT, area, work)
    }

    fn ask_for<T: Send + 'static>(
        &self,
        limit: Duration,
        area: &Area,
        work: impl FnOnce(&Area, &Path) -> T + Send + 'static,
    ) -> Option<T> {
        let Some(folder) = &area.folder else {
            return Some(work(area, &self.dir));
        };
        let (area, dir) = (area.clone(), self.dir.clone());
        let folder = Path::new(folder);
        self.looks.at(folder, limit, move || work(&area, &dir))
    }

    /// Whether an area went missing or came back since this was last asked.
    pub fn news(&self) -> bool {
        std::mem::take(&mut self.files().news)
    }

    /// Delete what came in for an area nobody has, unless PM can't say who has which.
    pub fn drop_strays(&self, files: &Files) {
        if !self.list_unread() {
            areas::drop_strays(&self.dir, &files.areas);
        }
    }

    /// A square from the areas, unpacked: empty for bare land, `None` when none of them has it.
    pub fn look(&self, at: Square) -> Option<Vec<u8>> {
        let (zoom, ..) = at.numbers();
        let covers = |area: &&Area| zoom <= area.max_zoom && area.bounds.has(at);
        // One that is damaged is as good as not here.
        let square = move |file: &Path, area: &Area| {
            mbtiles::square(file, &area.id, at).and_then(|packed| source::unpack(&packed).ok())
        };
        // What is on its way first: PM writes to those files, so under the lock.
        let areas: Vec<Area> = {
            let files = self.files();
            for area in files.areas.iter().filter(covers) {
                if area.end != End::Ready {
                    let found = square(&area.incoming_at(&self.dir), area);
                    if found.is_some() {
                        return found;
                    }
                }
            }
            files.areas.iter().filter(covers).cloned().collect()
        };
        for area in areas {
            let asked = self.ask_patiently(&area, move |area, dir| {
                let found = square(&area.kept_at(dir), area);
                // One that was away may be back, and one that has nothing here may be gone.
                let doubt = area.found != Place::Here || found.is_none();
                let place = (area.end == End::Ready && doubt).then(|| area.place(dir));
                (found, place)
            });
            let (found, place) = asked.unwrap_or((None, Some(Place::Unreadable)));
            if let Some(place) = place {
                self.notice(&area, place);
            }
            if found.is_some() {
                return found;
            }
        }
        None
    }

    /// Carry in what a look at an area found. Of one that isn't whole that is no news: it is drawn from PM's
    /// own folder.
    fn notice(&self, seen: &Area, place: Place) {
        let mut files = self.files();
        let Files { areas, news, .. } = &mut *files;
        let area = areas
            .iter_mut()
            .find(|a| a.id == seen.id && a.end == seen.end && a.folder == seen.folder);
        if let Some(area) = area {
            let was = std::mem::replace(&mut area.found, place);
            *news |= area.end == End::Ready && (was == Place::Here) != (place == Place::Here);
        }
    }

    /// Look how an area stands. A folder the person chose is asked only when they can wait for it (`ask`);
    /// otherwise the last look at it stands. The caller doesn't hold the lock: see above.
    pub fn see(&self, area: &mut Area, coming: &Coming, ask: bool) -> Seen {
        let of = area.bounds.count(area.max_zoom);
        if let Some(running) = coming.running(&area.id) {
            return Seen {
                state: State::Downloading,
                place: Place::Here,
                squares: running.done(),
                bytes: running.bytes(),
            };
        }
        let came = match area.end {
            End::Ready => None,
            _ => self.what_came(area),
        };
        let (squares, bytes) = came.unwrap_or((0, 0));
        if ask || area.folder.is_none() {
            // PM can have ended after it was put in its place and before that was written down, with all of it
            // still where it came in as well.
            let may_be_home = area.end != End::Ready && (squares == 0 || squares == of);
            let looked = self.ask(area, move |area, dir| {
                let home = may_be_home && matches!(area.is_home(dir), Ok(true));
                let home = home.then(|| (area.kept_bytes(dir), area.drop_copy(dir).is_err()));
                (area.place(dir), home)
            });
            let (place, home) = looked.unwrap_or((Place::Unreadable, None));
            if let Some((bytes, left)) = home {
                self.settle_home(area, bytes, left);
            }
            area.found = place;
            self.notice(area, place);
        }
        let place = area.found;
        if area.end != End::Ready {
            return Seen {
                state: match coming.waits(&area.id) {
                    true => State::Waiting,
                    false => State::Partial,
                },
                place,
                squares,
                bytes,
            };
        }
        Seen {
            state: match place {
                Place::Here => State::Ready,
                _ => State::Missing,
            },
            place,
            squares: of,
            bytes: area.bytes,
        }
    }

    /// How much of an area that is on its way is here: how many squares, and how many bytes. `None` when
    /// nothing has come in; no squares when what has can't be read.
    fn what_came(&self, area: &Area) -> Option<(u64, u64)> {
        let _files = self.files();
        let file = area.incoming_at(&self.dir);
        if !file.exists() {
            return None;
        }
        // Counted first: that is what takes back a write PM was killed in, and with it the room it took.
        let squares = mbtiles::came(&file, &area.id).map_or(0, |all| all.len() as u64);
        Some((squares, std::fs::metadata(&file).ok()?.len()))
    }

    /// An area turned out to be in its place, `bytes` long: only a whole one is ever there, so write that down
    /// and let go of what came in. `left` says that a copy beside it couldn't be deleted.
    fn settle_home(&self, area: &mut Area, bytes: u64, left: bool) {
        area.settle_whole(bytes);
        area.placing = left;
        let mut files = self.files();
        let known = files.areas.iter_mut().find(|a| a.id == area.id);
        if let Some(known) = known.filter(|a| a.end != End::Ready) {
            known.settle_whole(bytes);
            known.placing = left;
            let _ = known.drop_incoming(&self.dir);
            files.news = true;
            let _ = self.save(&mut files);
        }
    }

    /// Every area, the newest first. `ask` as in [`Shelf::see`].
    pub fn views(&self, coming: &Coming, ask: bool) -> Vec<AreaView> {
        let listed = self.files().areas.clone();
        let mut views: Vec<_> = listed
            .into_iter()
            .rev()
            .map(|mut area| {
                let Seen {
                    state,
                    place,
                    squares,
                    bytes,
                } = self.see(&mut area, coming, ask);
                AreaView {
                    state,
                    place,
                    bytes,
                    squares,
                    of: area.bounds.count(area.max_zoom),
                    end: (!matches!(state, State::Downloading | State::Waiting))
                        .then_some(area.end),
                    id: area.id,
                    name: area.name,
                    bounds: area.bounds,
                    max_zoom: area.max_zoom,
                    at: area.at,
                    folder: area.folder,
                }
            })
            .collect();
        // One that was deleted while PM looked isn't there to be shown.
        let files = self.files();
        views.retain(|view| files.areas.iter().any(|area| area.id == view.id));
        views
    }

    /// What the areas take up on this computer, wherever they are, and what is in PM's two folders that no
    /// area has. A folder that doesn't answer has nothing here.
    pub fn area_bytes(&self) -> u64 {
        let listed = self.files().areas.clone();
        let known: u64 = listed
            .iter()
            .map(|area| {
                let incoming = std::fs::metadata(area.incoming_at(&self.dir));
                let kept = self.ask(area, |area, dir| area.kept_bytes(dir));
                incoming.map_or(0, |about| about.len()) + kept.unwrap_or(0)
            })
            .sum();
        known + areas::stray_bytes(&self.dir, &listed)
    }

    /// How an area stands before it is deleted. `None` when it isn't on the list.
    pub fn place_of(&self, id: &str, coming: &Coming) -> Option<Place> {
        let mut area = self.with_area(id, |area| area.clone())?;
        Some(self.see(&mut area, coming, true).place)
    }

    /// Write down that a part of an area begins, and return the area as it stands then. `None` when it isn't on
    /// the list any more or is whole, and when that can't be written down.
    pub fn set_out(&self, id: &str) -> Option<Area> {
        let mut files = self.files();
        let find = |area: &&mut Area| area.id == id && area.end != End::Ready;
        let area = files.areas.iter_mut().find(find)?;
        let was = std::mem::replace(&mut area.end, End::Closed);
        let going = area.clone();
        if was != End::Closed && self.save(&mut files).is_err() {
            if let Some(area) = files.areas.iter_mut().find(find) {
                area.end = End::Disk;
            }
            return None;
        }
        Some(going)
    }

    /// Take an area off the list that nothing was ever downloaded of. Where that can't be written, it is on it
    /// the next time PM starts.
    pub fn take_off(&self, id: &str) {
        let mut files = self.files();
        files.areas.retain(|area| area.id != id);
        let _ = self.save(&mut files);
    }

    /// Delete PM's files of an area in the folder the person chose, where they were told of `shown` and PM just
    /// found that. False when one stays that they weren't told of.
    pub fn leave_chosen(&self, area: &Area, shown: Place) -> bool {
        let known = matches!(shown, Place::Away | Place::Unreadable);
        // They were told that it stays, so nobody waits for a folder that doesn't answer to say so again.
        let limit = if known { GLANCE } else { PATIENT };
        match self.ask_for(limit, area, move |area, dir| area.leave_chosen(dir, shown)) {
            Some(done) => done.is_ok(),
            None => known,
        }
    }

    /// Delete an area and what there is of it, when it stands as the person was `shown`; otherwise nothing.
    /// One whose file they were told PM can't delete is only taken off the list, and that file stays.
    pub fn delete(&self, id: &str, shown: Place) -> Deleted {
        let Some(area) = self.with_area(id, |area| area.clone()) else {
            return Deleted::Gone;
        };
        let now = self.ask(&area, |area, dir| area.place(dir));
        let now = now.unwrap_or(Place::Unreadable);
        if now != shown {
            return Deleted::Differs(now);
        }
        if !self.leave_chosen(&area, shown) {
            return Deleted::Failed;
        }
        let mut files = self.files();
        let Some(at) = files.areas.iter().position(|a| a.id == id) else {
            return Deleted::Gone;
        };
        if files.areas[at].drop_own(&self.dir).is_err() {
            return Deleted::Failed;
        }
        files.areas.remove(at);
        // Where that can't be written, the area is shown as not here the next time PM starts.
        let _ = self.save(&mut files);
        Deleted::Gone
    }

    /// Delete every area's file in the folder the person chose for it: the first half of deleting them all.
    pub fn erase_there(&self) -> ErasedThere {
        let listed = {
            let mut files = self.files();
            self.read_again(&mut files);
            files.areas.clone()
        };
        listed
            .into_iter()
            .map(|area| {
                let asked = self.ask_patiently(&area, |area, dir| {
                    let done = area.erase(dir);
                    let stay = match done {
                        Erased::Gone => Vec::new(),
                        _ => area.stay_at(dir, Some(area.place(dir))),
                    };
                    (done, stay)
                });
                let (done, stay) =
                    asked.unwrap_or_else(|| (Erased::Failed, area.stay_at(&self.dir, None)));
                // PM never began to put anything there, so nothing stays, whatever the folder says or doesn't.
                let done = match done {
                    Erased::Unreachable | Erased::Failed if stay.is_empty() => Erased::Gone,
                    done => done,
                };
                (area.id.clone(), (done, stay))
            })
            .collect()
    }

    /// The second half: delete what there is of every area in PM's own folder. What couldn't be deleted, `there`
    /// or here, stays on the list, and is returned.
    pub fn delete_all(&self, files: &mut Files, mut there: ErasedThere) -> Left {
        let mut left = Left {
            list_unread: self.list_unread(),
            ..Left::default()
        };
        files.areas.retain(|area| {
            let (done, stay) = there
                .remove(&area.id)
                .unwrap_or_else(|| (Erased::Failed, area.stay_at(&self.dir, None)));
            let own = area.drop_own(&self.dir);
            if own.is_err() {
                let own = area.own_files(&self.dir);
                left.areas
                    .extend(own.into_iter().filter(|file| file.exists()));
            }
            match done {
                Erased::Gone => own.is_err(),
                Erased::NotOurs => {
                    left.strangers.push(area.kept_at(&self.dir));
                    own.is_err()
                }
                Erased::Unreachable | Erased::Failed => {
                    left.areas.extend(stay);
                    true
                }
            }
        });
        left
    }
}
