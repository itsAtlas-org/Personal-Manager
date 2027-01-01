// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The areas of the map the person downloaded: what PM remembers of each (`choices`), where its file is,
//! and how that file goes.
//!
//! **Where the file is.** While an area isn't whole it is in PM's own folder ([`INCOMING`]), wherever the
//! person wants it kept, and it can be drawn from there. Once whole it is moved to where they want it
//! ([`Area::kept_at`]): PM's own folder ([`AREAS`]), or one they chose. So a folder of theirs only ever
//! holds whole maps, and a drive that is unplugged half way costs nothing.
//!
//! **What may be deleted.** In PM's own folder, the file by the area's name. In the person's, only a file by
//! that name that also says inside that it is this area (`mbtiles::is_ours`): anything else there isn't
//! PM's, whatever it is called. And only what PM can see is said to be gone ([`Area::place`]): an area's file
//! isn't encrypted, so one that stays on a drive that was pulled out is something the person has to know of.
//!
//! **What asks a folder the person chose** may wait for it as long as it takes. So whoever calls it holds no
//! lock, and goes through `shelf::Shelf::ask` when somebody waits for the answer. Those are [`Area::place`],
//! [`Area::is_home`], [`Area::kept_bytes`], [`Area::leave_chosen`], [`Area::erase`], [`Area::stay_at`] and
//! what puts a file there.
//!
//! No `Debug` on what holds an area: its name and its edges are where somebody looked.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::cache::FOLDER;
use super::grid::{Bounds, DETAILS};
use super::mbtiles::{self, About, Whose};
use crate::mods::disk::sync_dir;

/// Under PM's folder of the map: the areas that are kept there, and the ones that aren't whole yet.
const AREAS: &str = "areas";
const INCOMING: &str = "incoming";

/// The most characters an area's name has, and what one is called that has none.
const NAME_MAX_CHARS: usize = 60;
const NO_NAME: &str = "Map area";

/// How the last part of an area ended. All but [`End::Ready`] leave it partly here.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum End {
    /// All of it is here, where it is kept.
    Ready,
    /// The site's limit for one download.
    Limit,
    /// The person stopped it.
    Stopped,
    /// The site couldn't be reached.
    Network,
    /// The site answered with something else, or no longer has this map.
    Site,
    /// It couldn't be saved.
    Disk,
    /// All of it came, and it couldn't be put in the folder the person chose.
    Folder,
    /// PM closed. Written down when a part begins, so it is what a crash leaves too.
    Closed,
}

/// Something a later PM wrote beside these is passed over: it is still an area.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Area {
    /// 32 hex characters at random: the file's name too.
    pub id: String,
    pub name: String,
    pub bounds: Bounds,
    pub max_zoom: u32,
    /// The folder the person chose, or `None` for PM's own.
    pub folder: Option<String>,
    /// When the last part ended, or began.
    pub at: String,
    /// The file's size when it was last whole.
    pub bytes: u64,
    pub end: End,
    /// PM has begun to put it in the folder the person chose, and can't say that nothing of that stayed there.
    /// Written down before it begins.
    #[serde(default)]
    pub placing: bool,
    /// What there was where it is kept when somebody last looked.
    #[serde(skip)]
    pub found: Place,
}

/// What there is where an area is kept, as far as PM can see.
#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    /// All that was ever put there of it is within PM's reach.
    #[default]
    Here,
    /// Its file isn't there now, and can be on a drive that was pulled out.
    Away,
    /// A file by its name that isn't PM's.
    Foreign,
    /// A file that can't be read now: locked, damaged, on a disk that fails, or in a folder that doesn't
    /// answer in time.
    Unreadable,
}

/// What became of what there was of an area in the folder the person chose.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Erased {
    /// Deleted, or there was nothing, or they chose none.
    Gone,
    /// The file that is there now isn't PM's, so it stays.
    NotOurs,
    /// It isn't there, and that doesn't say it is gone.
    Unreachable,
    /// It couldn't be deleted, or PM can't tell whose it is.
    Failed,
}

/// How a copy into the chosen folder ended that didn't become the area's file there.
pub struct Cut {
    /// What went wrong; `None` when it was stopped.
    pub why: Option<io::Error>,
    /// Something of it can still be there.
    pub left: bool,
}

/// One line of plain text, however it was written, and short.
pub fn plain_name(raw: &str) -> String {
    let line = crate::mods::package::tidy_user_line(raw);
    let short: String = line.chars().take(NAME_MAX_CHARS).collect();
    match short.trim() {
        "" => NO_NAME.to_owned(),
        name => name.to_owned(),
    }
}

/// Now, as an area has its times.
pub fn stamp() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn folder(data_dir: &Path, name: &str) -> PathBuf {
    data_dir.join(FOLDER).join(name)
}

/// Make one of PM's own folders of the map, under a PM's folder that is there: after "remove PM completely"
/// that one is gone on purpose, and PM, still running, must not bring it back.
pub(super) fn make(data_dir: &Path, name: &str) -> io::Result<()> {
    for path in [data_dir.join(FOLDER), folder(data_dir, name)] {
        match fs::create_dir(path) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
            _ => {}
        }
    }
    Ok(())
}

/// PM's own folder of whole areas.
pub(super) fn own_folder(data_dir: &Path) -> PathBuf {
    folder(data_dir, AREAS)
}

pub(super) fn make_own_folder(data_dir: &Path) -> io::Result<()> {
    make(data_dir, AREAS)
}

#[cfg(test)]
thread_local! {
    /// What a test does when this thread asks a folder the person chose.
    pub static ASKING: std::cell::RefCell<Option<Box<dyn Fn()>>> = const { std::cell::RefCell::new(None) };
}

const ID_CHARS: usize = 32;

fn is_id(id: &str) -> bool {
    id.len() == ID_CHARS
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl Area {
    /// Whether PM could have written this. The id is checked because it is a file's name.
    pub fn is_sound(&self) -> bool {
        is_id(&self.id)
            && DETAILS.contains(&self.max_zoom)
            && self
                .folder
                .as_deref()
                .is_none_or(|f| Path::new(f).is_absolute())
    }

    /// All of it is where it is kept, `bytes` long. A copy of it that couldn't be deleted can be there all the
    /// same, so [`Area::placing`] is for whoever knows of that to say.
    pub fn settle_whole(&mut self, bytes: u64) {
        self.end = End::Ready;
        self.bytes = bytes;
        self.found = Place::Here;
    }

    fn file(&self) -> String {
        [&self.id, ".mbtiles"].concat()
    }

    /// Where it is while it isn't whole.
    pub fn incoming_at(&self, data_dir: &Path) -> PathBuf {
        folder(data_dir, INCOMING).join(self.file())
    }

    /// Where it is once it is.
    pub fn kept_at(&self, data_dir: &Path) -> PathBuf {
        self.home(data_dir).join(self.file())
    }

    fn home(&self, data_dir: &Path) -> PathBuf {
        match &self.folder {
            Some(chosen) => PathBuf::from(chosen),
            None => folder(data_dir, AREAS),
        }
    }

    #[cfg(test)]
    fn asking(&self) {
        if self.folder.is_some() {
            ASKING.with_borrow(|asking| asking.iter().for_each(|work| work()));
        }
    }

    /// Whether its file is in its place. An error when that can't be told, or when another file is.
    pub fn is_home(&self, data_dir: &Path) -> io::Result<bool> {
        #[cfg(test)]
        self.asking();
        let kept = self.kept_at(data_dir);
        if !is_there(&kept)? {
            return Ok(false);
        }
        match mbtiles::is_ours(&kept, &self.id) {
            Whose::Ours => Ok(true),
            Whose::NotOurs | Whose::CantTell => Err(io::ErrorKind::AlreadyExists.into()),
        }
    }

    /// How big the file in its place is.
    pub fn kept_bytes(&self, data_dir: &Path) -> u64 {
        #[cfg(test)]
        self.asking();
        fs::metadata(self.kept_at(data_dir)).map_or(0, |about| about.len())
    }

    /// What there is where it is kept.
    pub fn place(&self, data_dir: &Path) -> Place {
        let whole = self.end == End::Ready;
        if self.folder.is_none() && !whole {
            return Place::Here;
        }
        let kept = self.kept_at(data_dir);
        match is_there(&kept) {
            Err(_) => Place::Unreadable,
            Ok(true) => match mbtiles::is_ours(&kept, &self.id) {
                Whose::Ours => Place::Here,
                Whose::NotOurs => Place::Foreign,
                Whose::CantTell => Place::Unreadable,
            },
            Ok(false) if whole || self.can_be_left(data_dir) => Place::Away,
            Ok(false) => Place::Here,
        }
    }

    /// Whether something of an area that isn't whole can be in the chosen folder though PM doesn't see it: that
    /// folder is gone and PM may have been putting it there, or PM had begun to and finds nothing of it now. A
    /// drive's folder can stay when the drive is pulled out, empty.
    fn can_be_left(&self, data_dir: &Path) -> bool {
        let part = is_there(&self.on_its_way(data_dir));
        let tried = matches!(self.end, End::Folder | End::Disk | End::Closed);
        !matches!(part, Ok(true))
            && (self.placing || (tried && !matches!(is_there(&self.home(data_dir)), Ok(true))))
    }

    /// The files to name to the person when what is in the folder they chose couldn't all be deleted: what is
    /// there, and what can be where PM can't look. `place` is how PM found it, and `None` that the folder
    /// doesn't answer: then it isn't asked again.
    pub fn stay_at(&self, data_dir: &Path, place: Option<Place>) -> Vec<PathBuf> {
        let hidden = place != Some(Place::Here);
        let may_be_kept = hidden && matches!(self.end, End::Ready | End::Closed);
        let may_be_part = hidden && (self.placing || matches!(self.end, End::Folder | End::Disk));
        [
            (self.kept_at(data_dir), may_be_kept),
            (self.on_its_way(data_dir), may_be_part),
        ]
        .into_iter()
        .filter(|(file, hidden)| *hidden || (place.is_some() && file.exists()))
        .map(|(file, _)| file)
        .collect()
    }

    /// Both, the one that has the most first.
    pub fn files(&self, data_dir: &Path) -> [PathBuf; 2] {
        [self.incoming_at(data_dir), self.kept_at(data_dir)]
    }

    /// The files it can have in PM's own folder.
    pub fn own_files(&self, data_dir: &Path) -> Vec<PathBuf> {
        let mut own = vec![self.incoming_at(data_dir)];
        if self.folder.is_none() {
            own.extend([self.on_its_way(data_dir), self.kept_at(data_dir)]);
        }
        own
    }

    pub fn about<'a>(&'a self, credit: &'a str) -> About<'a> {
        About {
            id: &self.id,
            name: &self.name,
            bounds: self.bounds,
            max_zoom: self.max_zoom,
            credit,
        }
    }

    /// Make the folder it comes in to.
    pub fn make_incoming(data_dir: &Path) -> io::Result<()> {
        make(data_dir, INCOMING)
    }

    /// The copy that is on its way into the folder it is kept in, from another disk. A file by this name can
    /// only be PM's.
    fn on_its_way(&self, data_dir: &Path) -> PathBuf {
        self.home(data_dir).join([&self.id, ".part"].concat())
    }

    /// Move the whole file to its place, on the same disk: one rename. A chosen folder that isn't there is
    /// never made, since it can be where a drive appears.
    pub fn move_home(&self, data_dir: &Path) -> io::Result<()> {
        let incoming = self.incoming_at(data_dir);
        if !incoming.exists() && mbtiles::is_ours(&self.kept_at(data_dir), &self.id) == Whose::Ours
        {
            // PM ended after it was moved and before that was written down.
            return Ok(());
        }
        if self.folder.is_none() {
            make(data_dir, AREAS)?;
        }
        self.take_place(&incoming, data_dir)
    }

    /// Copy the whole file beside its place, from another disk, and wait until that one has it. `stopped` is
    /// asked as it goes. Says whether something of an earlier copy can still be somewhere, as [`Cut::left`].
    pub fn copy_near(&self, data_dir: &Path, stopped: impl Fn() -> bool) -> Result<bool, Cut> {
        let part = self.on_its_way(data_dir);
        let mut left = self.placing;
        let files = File::open(self.incoming_at(data_dir)).and_then(|from| {
            // One that a killed PM left. It goes, and is never written into: it could be a link by now, to
            // something of the person's.
            left = match remove(&part) {
                Ok(gone) => left && !gone,
                Err(e) => {
                    left = true;
                    return Err(e);
                }
            };
            let to = File::options().write(true).create_new(true).open(&part)?;
            Ok((from, to))
        });
        let copied = match files {
            Ok((from, to)) => copy(from, to, stopped),
            Err(e) => return Err(Cut { why: Some(e), left }),
        };
        let why = match copied {
            Ok(true) => return Ok(left),
            Ok(false) => None,
            Err(e) => Some(e),
        };
        left |= !matches!(self.drop_copy(data_dir), Ok(true));
        Err(Cut { why, left })
    }

    /// Put that copy in its place. The one it was made from is still where it came in.
    pub fn finish_copy(&self, data_dir: &Path) -> Result<(), Cut> {
        self.take_place(&self.on_its_way(data_dir), data_dir)
            .map_err(|e| Cut {
                why: Some(e),
                left: !matches!(self.drop_copy(data_dir), Ok(true)),
            })
    }

    /// Delete that copy: it isn't wanted any more. Whether it was there to be deleted, and is gone.
    pub fn drop_copy(&self, data_dir: &Path) -> io::Result<bool> {
        remove(&self.on_its_way(data_dir))
    }

    fn take_place(&self, from: &Path, data_dir: &Path) -> io::Result<()> {
        self.is_home(data_dir)?;
        patiently(|| fs::rename(from, self.kept_at(data_dir)))?;
        // So that a power cut doesn't take back what PM is about to call whole.
        let _ = sync_dir(&self.home(data_dir));
        Ok(())
    }

    /// Delete what there is of it in the folder the person chose, by the rules above. What is in PM's own
    /// folder is for [`Area::drop_own`].
    pub fn erase(&self, data_dir: &Path) -> Erased {
        if self.folder.is_none() {
            return Erased::Gone;
        }
        let place = self.place(data_dir);
        let left = self.leave_chosen(data_dir, place);
        match place {
            _ if left.is_err() => Erased::Failed,
            Place::Here => Erased::Gone,
            Place::Away => Erased::Unreachable,
            Place::Foreign => Erased::NotOurs,
            Place::Unreadable => Erased::Failed,
        }
    }

    /// Delete PM's files of it in the folder the person chose, where PM just found `place`. An error when one
    /// of them stays, or went with its drive meanwhile. Where PM found that something can be there that it
    /// can't delete, that is no error: whoever asks has said so, or says it now.
    pub fn leave_chosen(&self, data_dir: &Path, place: Place) -> io::Result<()> {
        if self.folder.is_none() {
            return Ok(());
        }
        // The copy first: once it is gone, a download that goes on can't put it in its place.
        let copy = remove(&self.on_its_way(data_dir));
        match place {
            Place::Here => {
                let kept = remove(&self.kept_at(data_dir));
                let any = copy? | kept?;
                if !any && (self.end == End::Ready || self.placing) {
                    // One was there a moment ago.
                    return Err(io::ErrorKind::NotFound.into());
                }
                Ok(())
            }
            Place::Foreign => copy.map(drop),
            Place::Away | Place::Unreadable => Ok(()),
        }
    }

    /// Delete what there is of it in PM's own folder.
    pub fn drop_own(&self, data_dir: &Path) -> io::Result<()> {
        let came = self.drop_incoming(data_dir);
        let own = self.own_files(data_dir);
        own.iter()
            .fold(came, |gone, file| gone.and(remove(file).map(drop)))
    }

    /// Delete what came in, and then its journal: that one alone does nothing, and the file without it would
    /// be damaged and not known to be.
    pub fn drop_incoming(&self, data_dir: &Path) -> io::Result<()> {
        let incoming = self.incoming_at(data_dir);
        remove(&incoming)?;
        remove(&journal_beside(&incoming)).map(drop)
    }
}

/// Whether there is a file or a folder. Only "it isn't there" is no: a disk that fails, or a network that
/// doesn't answer, is an error.
fn is_there(path: &Path) -> io::Result<bool> {
    match fs::metadata(path) {
        Ok(_) => Ok(true),
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(false)
        }
        Err(e) => Err(e),
    }
}

/// Copy a file and wait until the disk has it. False when it was stopped half way.
fn copy(mut from: File, mut to: File, stopped: impl Fn() -> bool) -> io::Result<bool> {
    let mut piece = vec![0u8; 1 << 20];
    loop {
        if stopped() {
            return Ok(false);
        }
        match from.read(&mut piece)? {
            0 => return to.sync_all().map(|()| true),
            n => to.write_all(&piece[..n])?,
        }
    }
}

/// Delete a file, or a link and not what it leads to. True when there was one; none is no failure.
fn remove(path: &Path) -> io::Result<bool> {
    match patiently(|| fs::remove_file(path)) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

/// Windows neither deletes nor moves a file while somebody looks at it, and PM's own looks (`Area::place`)
/// don't hold the lock. They take a moment. Also for a backup in a folder (`backup::folder`).
pub(crate) fn patiently<T>(work: impl Fn() -> io::Result<T>) -> io::Result<T> {
    const IN_USE: i32 = 32;
    for _ in 0..5 {
        match work() {
            Err(e) if cfg!(windows) && e.raw_os_error() == Some(IN_USE) => {
                std::thread::sleep(Duration::from_millis(50));
            }
            done => return done,
        }
    }
    work()
}

/// The journal SQLite writes beside a file, and leaves there when PM is killed.
fn journal_beside(file: &Path) -> PathBuf {
    let mut journal = file.as_os_str().to_owned();
    journal.push("-journal");
    journal.into()
}

/// Delete everything in PM's own two folders. What can't be deleted doesn't keep the rest: the folders that
/// still have something in them are returned.
pub fn clear_own(data_dir: &Path) -> Vec<PathBuf> {
    [AREAS, INCOMING]
        .map(|name| folder(data_dir, name))
        .into_iter()
        .filter(|own| {
            let gone = fs::remove_dir_all(own);
            gone.is_err_and(|e| e.kind() != io::ErrorKind::NotFound)
        })
        .collect()
}

/// What is in one of PM's two folders. Nothing when it, or the map's folder, is a link: what that leads to
/// isn't PM's.
fn in_own(data_dir: &Path, name: &str) -> Vec<fs::DirEntry> {
    let own = folder(data_dir, name);
    let real = [&data_dir.join(FOLDER), &own]
        .iter()
        .all(|path| fs::symlink_metadata(path).is_ok_and(|about| about.is_dir()));
    let inside = real.then(|| fs::read_dir(own).ok()).flatten();
    inside.into_iter().flatten().flatten().collect()
}

/// Whether `name` is one PM gives a file it has an area come in by, and of which area.
fn area_of(name: &str) -> Option<&str> {
    const ENDS: [&str; 5] = [
        ".mbtiles",
        ".mbtiles-journal",
        ".mbtiles-wal",
        ".mbtiles-shm",
        ".part",
    ];
    let (id, end) = name.split_at_checked(ID_CHARS)?;
    (is_id(id) && ENDS.contains(&end)).then_some(id)
}

/// Delete what came in for an area nobody knows of any more: a crash can leave that. Only what goes by a name
/// PM makes.
pub fn drop_strays(data_dir: &Path, areas: &[Area]) {
    for entry in in_own(data_dir, INCOMING) {
        let name = entry.file_name();
        let of = name.to_str().and_then(area_of);
        if of.is_some_and(|id| !areas.iter().any(|area| area.id == id)) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// How much is in PM's two folders that no area on the list has for its file.
pub fn stray_bytes(data_dir: &Path, areas: &[Area]) -> u64 {
    let known: Vec<_> = areas.iter().flat_map(|area| area.files(data_dir)).collect();
    [AREAS, INCOMING]
        .into_iter()
        .flat_map(|name| in_own(data_dir, name))
        .filter(|entry| !known.contains(&entry.path()))
        .filter_map(|entry| entry.metadata().ok())
        .filter(fs::Metadata::is_file)
        .map(|about| about.len())
        .sum()
}

#[cfg(test)]
#[path = "areas_tests.rs"]
mod tests;
