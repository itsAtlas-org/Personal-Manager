// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The lists that say where a postcode or a town is, kept on this computer so that no address is ever sent
//! anywhere to be placed: one for each country, and one of the towns of the world. They are PM's own, whichever
//! mod draws a map.
//!
//! **They come from GeoNames** (CC BY 4.0; the UK's also has Royal Mail data), all of them by one press in PM's
//! "Map data" window ([`MapData::want_lists`], [`ALL`]). It is the whole world for everybody, so GeoNames hears
//! nothing of where the person knows somebody. The way out is `source.rs`'s, like the map's.
//!
//! The world's postcodes are one file ([`WORLD`]), and those of the three countries of which that has only half
//! are three more ([`WHOLE_ELSEWHERE`]). PM keeps a database for each country all the same: an address needs one of
//! them, and what an older PM downloaded a country at a time is still good.
//!
//! **A file is read into small databases** (`data_dir/map/places/<name>.db`), which [`super::geo`] looks
//! in. GeoNames publishes no checksum, so what PM can check is that the zip's own holds and that most of
//! its lines are what they should be. It is made beside its place and moved there whole, so one that is
//! there is good. Everybody who downloads it has the same file, so it isn't encrypted; it is in no backup.
//!
//! One at a time, the others in line behind it ([`super::line`]). One that doesn't come keeps the rest from
//! nothing, and what went wrong with it is said until it is asked for again. The person can stop them all
//! ([`MapData::stop_lists`]), and deleting them does that too: once that has been asked for nothing is written.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{self, BufRead, BufReader, Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::Serialize;
use tokio::sync::watch;
use zip::ZipArchive;

use super::address::{area_key, code_key, first_half, is_letters, key};
use super::cache::FOLDER;
use super::geo::{cell, Position, Precision, PER_DEGREE};
use super::line::{Line, Turn};
use super::source::{Fault, WHOLE_ELSEWHERE};
use super::{areas, MapData};
use crate::mods::disk::sync_dir;
use crate::mods::netfetch::HopFetcher;
use crate::vault::sync_file;

/// The list of towns, by the name it goes by here. A country's goes by its two capitals.
pub const TOWNS: &str = "towns";

/// The world's postcodes. Its own file here is empty and made last: it says that all the countries' are here.
pub const WORLD: &str = "world";
/// Everything one press gets, in this order: the towns place the most people for the least.
pub const ALL: [&str; 5] = [TOWNS, WORLD, "GB", "NL", "CA"];

/// What GeoNames' licence asks for, and what the UK's list asks for beside it.
const CREDIT: &str = "Places: GeoNames, CC BY 4.0";
const ROYAL_MAIL: &str = "Contains Royal Mail data © Royal Mail copyright and database right 2026";

/// Under PM's folder of the map.
const PLACES: &str = "places";
/// What a list is called while it is being made.
const COMING: &str = "part";

/// Which way a list is written. One of another PM's is as good as not here.
const FORMAT: i64 = 1;
/// And the list of towns, which has what each is called since 2. An older one still places an address, but the
/// person is offered a new one ([`lacking`]).
const TOWNS_FORMAT: i64 = 2;

fn format_of(name: &str) -> i64 {
    match name {
        TOWNS => TOWNS_FORMAT,
        _ => FORMAT,
    }
}

/// Whether PM can look for an address in a list by that name, written in that way.
pub(super) fn is_readable(name: &str, format: i64) -> bool {
    (FORMAT..=format_of(name)).contains(&format)
}

/// Whether the list at `path` is written as PM writes it now: by the number SQLite keeps in a file's header.
fn is_current(path: &Path, name: &str) -> bool {
    let mut header = [0; 64];
    let read = fs::File::open(path).and_then(|mut file| file.read_exact(&mut header));
    let format = i32::from_be_bytes([header[60], header[61], header[62], header[63]]);
    read.is_ok() && i64::from(format) == format_of(name)
}

/// `codes` is by postcode, with the name of the place it is in; `spots` has where the places of a name are,
/// and the counties and districts, which are `wide`; `areas` in which tenths of a degree a state, a county
/// or a district has postcodes ([`cell`]), by its name and by its letters, where a state's number is below
/// nought: a county elsewhere may have its name. Positions are whole hundred-thousandths of a degree.
const COUNTRY_SCHEMA: &str = "\
    CREATE TABLE places(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE); \
    CREATE TABLE codes(code TEXT NOT NULL, place INTEGER NOT NULL, lat INTEGER NOT NULL, \
        lon INTEGER NOT NULL, PRIMARY KEY(code, place)) WITHOUT ROWID; \
    CREATE TABLE spots(place INTEGER NOT NULL, lat INTEGER NOT NULL, lon INTEGER NOT NULL, \
        wide INTEGER NOT NULL, PRIMARY KEY(place, lat, lon, wide)) WITHOUT ROWID; \
    CREATE TABLE areas(area INTEGER NOT NULL, cell INTEGER NOT NULL, \
        PRIMARY KEY(area, cell)) WITHOUT ROWID;";
/// `called` is a town's name as GeoNames writes it. `names` has every name it goes by, each a [`key`], and
/// whether it is its `own` or one it once had or has in another language; `capital` is of a country, or of a
/// region of one.
const TOWNS_SCHEMA: &str = "\
    CREATE TABLE towns(id INTEGER PRIMARY KEY, country TEXT NOT NULL, region TEXT NOT NULL, \
        lat INTEGER NOT NULL, lon INTEGER NOT NULL, people INTEGER NOT NULL, \
        capital INTEGER NOT NULL, called TEXT NOT NULL); \
    CREATE INDEX towns_by_region ON towns(country, region); \
    CREATE INDEX towns_by_place ON towns(lat, lon, people); \
    CREATE TABLE names(name TEXT NOT NULL, town INTEGER NOT NULL, own INTEGER NOT NULL, \
        PRIMARY KEY(name, town)) WITHOUT ROWID;";

/// The most a list may unpack to, and the longest a line of one may be. The UK's is 178 MB.
const MAX_UNPACKED: u64 = 512 << 20;
const MAX_LINE: u64 = 1 << 16;
/// How many fields a line of postcodes has at least ([`Country`]).
const COUNTRY_FIELDS: usize = 11;
/// From this size on, a town is found by its names in other languages too ("Lisboa"). A smaller one isn't:
/// there are a great many, and a name that few use is likelier to be somebody else's town.
const KNOWN_ABROAD_FROM: i64 = 15_000;

/// Whether a list may go by this name, which is a file's name too.
pub fn is_name(name: &str) -> bool {
    name == TOWNS || name == WORLD || is_country(name)
}

fn is_country(name: &str) -> bool {
    name.len() == 2 && name.bytes().all(|b| b.is_ascii_uppercase())
}

fn folder(data_dir: &Path) -> PathBuf {
    data_dir.join(FOLDER).join(PLACES)
}

/// Where the list by that name is, or would be.
pub(super) fn path_of(data_dir: &Path, name: &str) -> PathBuf {
    folder(data_dir).join([name, ".db"].concat())
}

/// A list on this computer, for PM's own window.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListView {
    /// A country by its two capitals, [`TOWNS`] or [`WORLD`].
    name: String,
    bytes: u64,
    /// When it was downloaded, in milliseconds since 1970.
    at: i64,
}

/// A list that didn't come, for PM's own window.
#[derive(Serialize)]
pub struct Missed {
    name: String,
    why: &'static str,
}

/// Every list that is here, by name.
pub(super) fn views(data_dir: &Path) -> Vec<ListView> {
    let mut lists: Vec<ListView> = fs::read_dir(folder(data_dir))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let file = entry.file_name().to_string_lossy().into_owned();
            let name = file.strip_suffix(".db").filter(|name| is_name(name))?;
            let about = entry.metadata().ok().filter(fs::Metadata::is_file)?;
            let at = about.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
            Some(ListView {
                name: name.to_owned(),
                bytes: about.len(),
                at: i64::try_from(at.as_millis()).unwrap_or(0),
            })
        })
        .collect();
    lists.sort_by(|a, b| a.name.cmp(&b.name));
    lists
}

/// Which of [`ALL`] aren't here, or are as an older PM wrote them.
pub(super) fn lacking(data_dir: &Path) -> Vec<&'static str> {
    let is_here = |name: &&str| is_current(&path_of(data_dir, name), name);
    ALL.into_iter().filter(|name| !is_here(name)).collect()
}

/// Delete what was being made of a list, by this PM or by one that crashed. Only while none is being made, or by
/// whoever makes it.
fn drop_parts(data_dir: &Path) {
    let there = fs::read_dir(folder(data_dir))
        .into_iter()
        .flatten()
        .flatten();
    for entry in there {
        if entry.path().extension().is_some_and(|e| e == COMING) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Delete every list on this computer, and what a crash left of one. A file that can't be deleted, one
/// another program has open on Windows, doesn't keep the rest, and is the error.
pub(super) fn clear(data_dir: &Path) -> io::Result<()> {
    let folder = folder(data_dir);
    let gone = |done: io::Result<()>| match done {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    };
    let files = match fs::read_dir(&folder) {
        Ok(files) => files,
        Err(e) => return gone(Err(e)),
    };
    let mut left = Ok(());
    for file in files {
        let done = file.and_then(|file| gone(fs::remove_file(file.path())));
        left = left.and(done);
    }
    left.and_then(|()| gone(fs::remove_dir(&folder)))
}

/// How long deleting the lists waits for the one that is being made to stop: it looks for that every few
/// thousand lines, and only the last of its work can't be broken off.
const STOPS_WITHIN: Duration = Duration::from_secs(60);

/// A list the person asked for.
struct Coming {
    name: String,
    stop: watch::Sender<bool>,
}

/// A list's place in the line, from the press that asked for it: for [`MapData::bring_list`].
pub struct ListTurn(Turn<Coming>);

/// The lists that were asked for and aren't here yet.
#[derive(Default)]
pub struct Desk {
    line: Arc<Line<Coming>>,
    /// Why one didn't come, until it is asked for again or PM closes.
    missed: Mutex<BTreeMap<String, Trouble>>,
}

impl Desk {
    fn missed(&self) -> MutexGuard<'_, BTreeMap<String, Trouble>> {
        self.missed.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Write down why a list didn't come, while it is still in the line: whoever finds it there no more finds
    /// this. One the person stopped is no trouble.
    fn miss(&self, name: &str, why: Trouble) -> Trouble {
        if why != Trouble::Stopped {
            self.missed().insert(name.to_owned(), why);
        }
        why
    }

    /// Take the lists that are `which` out of the line, and stop the one that is on its way if it is one.
    fn stop(&self, which: impl Fn(&str) -> bool) {
        if let Some(first) = self.line.take_out(|list| which(&list.name)).first {
            first.stop.send_replace(true);
        }
    }
}

/// Why a list didn't come.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Trouble {
    /// GeoNames has no such file.
    NoSuchList,
    Network,
    /// What came is no list, or is damaged.
    Site,
    Disk,
    Stopped,
}

impl Trouble {
    pub fn words(self) -> &'static str {
        match self {
            Self::NoSuchList => {
                "GeoNames doesn't have this list any more. PM can still place people by the others."
            }
            Self::Network => {
                "The list didn't arrive. Check your internet connection and try again."
            }
            Self::Site => "What GeoNames sent isn't a list PM can use. Try again later.",
            Self::Disk => {
                "PM couldn't save the list. Check that the disk isn't full and try again."
            }
            Self::Stopped => "The download was stopped.",
        }
    }
}

impl From<rusqlite::Error> for Trouble {
    fn from(_: rusqlite::Error) -> Self {
        Self::Disk
    }
}

impl<F: HopFetcher + 'static> MapData<F> {
    /// Put these lists in the line, in this order: the person pressed the button. One that is in it already keeps
    /// its place.
    pub fn want_lists<'a>(&self, names: impl IntoIterator<Item = &'a str>) -> Vec<ListTurn> {
        let names = names.into_iter().filter(|name| is_name(name));
        names
            .filter_map(|name| {
                let list = Coming {
                    name: name.to_owned(),
                    stop: watch::Sender::new(false),
                };
                let turn = self.desk.line.join(list, |other| other.name == name)?;
                self.desk.missed().remove(name);
                Some(ListTurn(turn))
            })
            .collect()
    }

    /// Download a list when its turn comes, in the place of the one there is.
    pub async fn bring_list(&self, ListTurn(turn): ListTurn) -> Result<(), Trouble> {
        if !turn.comes().await {
            return Err(Trouble::Stopped);
        }
        let name = turn.me.name.clone();
        let mut stop = turn.me.stop.subscribe();
        let got = tokio::select! {
            biased;
            _ = stop.wait_for(|stop| *stop) => Err(Trouble::Stopped),
            got = self.source.list(&name) => match got {
                Ok(zipped) => zipped.ok_or(Trouble::NoSuchList),
                Err(Fault::NoAnswer(_)) => Err(Trouble::Network),
                Err(Fault::BadAnswer(_)) => Err(Trouble::Site),
            },
        };
        let zipped = got.map_err(|why| self.desk.miss(&name, why))?;
        let (shelf, desk, named) = (
            Arc::clone(&self.shelf),
            Arc::clone(&self.desk),
            name.clone(),
        );
        tokio::task::spawn_blocking(move || {
            // One that was asked to stop while it waits for the files can't bring anything back.
            let stopped = || *stop.borrow();
            let coming = |name: &str| path_of(&shelf.dir, name).with_extension(COMING);
            let made = areas::make(&shelf.dir, PLACES)
                .map_err(|_| Trouble::Disk)
                .and_then(|()| match name.as_str() {
                    WORLD => build_world(&zipped, coming, stopped),
                    _ => {
                        build(&zipped, &name, &coming(&name), stopped).map(|()| vec![name.clone()])
                    }
                })
                .and_then(|all| {
                    let _files = shelf.files();
                    if stopped() {
                        return Err(Trouble::Stopped);
                    }
                    all.iter().try_for_each(|name| {
                        fs::rename(coming(name), path_of(&shelf.dir, name))
                            .map_err(|_| Trouble::Disk)
                    })
                });
            match made {
                Ok(()) => drop(sync_dir(&folder(&shelf.dir))),
                Err(_) => drop_parts(&shelf.dir),
            }
            let made = made.map_err(|why| desk.miss(&name, why));
            // Only now may the next one begin, whatever became of whoever asked for this one.
            drop(turn);
            made
        })
        .await
        .unwrap_or_else(|_| Err(self.desk.miss(&named, Trouble::Disk)))
    }

    /// The lists that were asked for and aren't here yet, by name: the one that is being downloaded first, and
    /// then those that wait. Look at this before [`MapData::lists`], and one that arrives just now is in one of
    /// the two.
    pub fn lists_on_their_way(&self) -> Vec<String> {
        let line = self.desk.line.stand();
        line.iter().map(|list| list.name.clone()).collect()
    }

    /// The lists that didn't come, and why. Look at this after [`MapData::lists_on_their_way`].
    pub fn lists_missed(&self) -> Vec<Missed> {
        let missed = self.desk.missed();
        let one = |(name, why): (&String, &Trouble)| Missed {
            name: name.clone(),
            why: why.words(),
        };
        missed.iter().map(one).collect()
    }

    /// Take back the lists that wait, and stop the download of the one that is on its way.
    pub fn stop_lists(&self) {
        self.desk.stop(|_| true);
    }

    /// Stop them all, and wait until nothing of one is written any more. Blocking.
    pub(super) fn end_lists(&self) {
        self.stop_lists();
        self.desk.line.wait_while(STOPS_WITHIN, |_| true);
        self.desk.missed().clear();
    }

    /// Every list that is here. Blocking.
    pub fn lists(&self) -> Vec<ListView> {
        views(self.dir())
    }

    /// Which list of towns is here with their names, to know another by: when it was written, and how long it is.
    /// `None` without one. Blocking.
    pub fn named_towns(&self) -> Option<(SystemTime, u64)> {
        let path = path_of(self.dir(), TOWNS);
        let about = fs::metadata(&path).ok()?;
        is_current(&path, TOWNS).then_some((about.modified().ok()?, about.len()))
    }

    /// What the lists take up on this computer. Blocking.
    pub fn list_bytes(&self) -> u64 {
        self.lists().iter().map(|list| list.bytes).sum()
    }

    /// The credit to show with a map that has people on it, as plain text: whose lists they were placed by.
    /// `None` while no list is here. Blocking.
    pub fn places_credit(&self) -> Option<String> {
        let lists = self.lists();
        let royal_mail = lists.iter().any(|list| list.name == "GB");
        let credit = [Some(CREDIT), royal_mail.then_some(ROYAL_MAIL)];
        (!lists.is_empty()).then(|| credit.into_iter().flatten().collect::<Vec<_>>().join(". "))
    }

    /// Delete what a crash left of a list. Blocking.
    pub(super) fn drop_stray_lists(&self) {
        // So that none begins meanwhile.
        self.desk.line.while_empty(|| drop_parts(self.dir()));
    }

    /// The lists that one press would get: [`ALL`], without those that are here or on their way. Blocking.
    pub fn lists_to_get(&self) -> Vec<&'static str> {
        let coming = self.lists_on_their_way();
        let mut lacking = lacking(self.dir());
        lacking.retain(|name| !coming.iter().any(|other| other == name));
        lacking
    }

    /// Delete every list, and don't download any more of them. Blocking.
    pub fn delete_lists(&self) -> io::Result<()> {
        self.end_lists();
        let _files = self.shelf.files();
        clear(self.dir())
    }
}

/// The lines of a zipped list, one after another. Nothing that goes wrong names one.
struct Lines<'a> {
    from: BufReader<io::Take<zip::read::ZipFile<'a, Cursor<&'a [u8]>>>>,
    stopped: &'a dyn Fn() -> bool,
    line: Vec<u8>,
    /// The line was looked at and belongs to whoever asks next.
    is_kept: bool,
    good: u64,
    bad: u64,
}

impl<'a> Lines<'a> {
    fn of(
        zip: &'a mut ZipArchive<Cursor<&'a [u8]>>,
        stopped: &'a dyn Fn() -> bool,
    ) -> Result<Self, Trouble> {
        // The list, and beside it a page about it in some.
        let largest = (0..zip.len())
            .filter_map(|at| Some((zip.by_index_raw(at).ok()?.size(), at)))
            .max()
            .ok_or(Trouble::Site)?;
        let entry = zip.by_index(largest.1).map_err(|_| Trouble::Site)?;
        Ok(Self {
            from: BufReader::new(entry.take(MAX_UNPACKED)),
            stopped,
            line: Vec::new(),
            is_kept: false,
            good: 0,
            bad: 0,
        })
    }

    /// The next line that has anything in it, by its fields, or `None` after the last. One that isn't text has
    /// no more than an empty field.
    fn next(&mut self) -> Result<Option<Vec<&str>>, Trouble> {
        while !std::mem::take(&mut self.is_kept) {
            if (self.good + self.bad).is_multiple_of(4096) && (self.stopped)() {
                return Err(Trouble::Stopped);
            }
            self.line.clear();
            // To the very end, which is where the zip's own checksum is looked at.
            let read = self
                .from
                .by_ref()
                .take(MAX_LINE)
                .read_until(b'\n', &mut self.line)
                .map_err(|_| Trouble::Site)?;
            if read == 0 {
                return Ok(None);
            }
            if read as u64 == MAX_LINE && !self.line.ends_with(b"\n") {
                return Err(Trouble::Site);
            }
            if !self.line.iter().all(u8::is_ascii_whitespace) {
                break;
            }
        }
        let text = std::str::from_utf8(&self.line).unwrap_or_default();
        Ok(Some(text.trim_end().split('\t').collect()))
    }

    /// Give the last line back, for the next to ask.
    fn keep(&mut self) {
        self.is_kept = true;
    }

    fn count(&mut self, is_good: bool) {
        match is_good {
            true => self.good += 1,
            false => self.bad += 1,
        }
    }

    /// After the last line: whether this was a list, all of it.
    fn were_a_list(&self) -> Result<(), Trouble> {
        let is_one = self.good > 0 && self.good >= self.bad && self.from.get_ref().limit() > 0;
        is_one.then_some(()).ok_or(Trouble::Site)
    }
}

/// Read a zipped list into a new database at `to`.
fn build(zipped: &[u8], name: &str, to: &Path, stopped: impl Fn() -> bool) -> Result<(), Trouble> {
    let mut zip = ZipArchive::new(Cursor::new(zipped)).map_err(|_| Trouble::Site)?;
    let mut lines = Lines::of(&mut zip, &stopped)?;
    fill(&mut lines, name, to, |_| false)?;
    lines.were_a_list()
}

/// Read the world's list into a new database for each country, at `to` of its name: which ones there are, and
/// [`WORLD`]'s own last. It has a country's lines together. The countries it has only half of are left out.
fn build_world(
    zipped: &[u8],
    to: impl Fn(&str) -> PathBuf,
    stopped: impl Fn() -> bool,
) -> Result<Vec<String>, Trouble> {
    let mut zip = ZipArchive::new(Cursor::new(zipped)).map_err(|_| Trouble::Site)?;
    let mut lines = Lines::of(&mut zip, &stopped)?;
    let mut made: Vec<String> = Vec::new();
    while let Some(fields) = lines.next()? {
        let Some(country) = country_of(&fields).map(ToOwned::to_owned) else {
            lines.count(false);
            continue;
        };
        if WHOLE_ELSEWHERE.contains(&country.as_str()) {
            lines.count(true);
            continue;
        }
        // Its lines aren't together, so what was made of it lacks some: this isn't the file PM knows.
        if made.contains(&country) {
            return Err(Trouble::Site);
        }
        lines.keep();
        let is_anothers = |fields: &[&str]| country_of(fields).is_some_and(|of| of != country);
        fill(&mut lines, &country, &to(&country), is_anothers)?;
        made.push(country);
    }
    lines.were_a_list()?;
    let all = to(WORLD);
    let _ = fs::remove_file(&all);
    let conn = Connection::open(&all)?;
    conn.pragma_update(None, "user_version", format_of(WORLD))?;
    conn.close().map_err(|(_, e)| Trouble::from(e))?;
    sync_file(&all).map_err(|_| Trouble::Disk)?;
    made.push(WORLD.to_owned());
    Ok(made)
}

/// Which country a line of postcodes is of, if it is one.
fn country_of<'a>(fields: &[&'a str]) -> Option<&'a str> {
    let is_line = fields.len() >= COUNTRY_FIELDS;
    fields
        .first()
        .copied()
        .filter(|country| is_line && is_country(country))
}

/// Read lines into a new database at `to`, up to the first that `ends` it.
fn fill(
    lines: &mut Lines,
    name: &str,
    to: &Path,
    ends: impl Fn(&[&str]) -> bool,
) -> Result<(), Trouble> {
    let _ = fs::remove_file(to);
    let mut conn = Connection::open(to)?;
    // Nobody reads it before it is whole, so there is nothing to undo.
    conn.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;")?;
    let tx = conn.transaction()?;
    let mut rows: Box<dyn Rows + '_> = if name == TOWNS {
        Box::new(Towns::new(&tx)?)
    } else {
        Box::new(Country::new(&tx, name)?)
    };
    while let Some(fields) = lines.next()? {
        if ends(&fields) {
            lines.keep();
            break;
        }
        let is_good = rows.add(&fields)?;
        lines.count(is_good);
    }
    rows.finish()?;
    drop(rows);
    tx.pragma_update(None, "user_version", format_of(name))?;
    tx.commit()?;
    conn.close().map_err(|(_, e)| Trouble::from(e))?;
    sync_file(to).map_err(|_| Trouble::Disk)
}

/// What reads the lines of a list into its database.
trait Rows {
    /// False for a line that isn't what it should be, which is left out.
    fn add(&mut self, fields: &[&str]) -> rusqlite::Result<bool>;
    fn finish(&mut self) -> rusqlite::Result<()>;
}

/// Two numbers of a line as the lists keep them, if they are a place on Earth.
fn spot(lat: &str, lon: &str) -> Option<(i64, i64)> {
    let (lat, lon): (f64, f64) = (lat.parse().ok()?, lon.parse().ok()?);
    Position::new(lat, lon, Precision::Postcode)?;
    Some((whole(lat), whole(lon)))
}

#[allow(clippy::cast_possible_truncation)] // at most 180 degrees
fn whole(degrees: f64) -> i64 {
    (degrees * PER_DEGREE).round() as i64
}

/// A country's postcodes. A line has twelve fields: the country, the code, the place, then a name and a code
/// for each of its state, its county and its district, then where it is, and how surely.
struct Country<'a> {
    conn: &'a Connection,
    name: &'a str,
    places: HashMap<String, i64>,
    /// The first halves of whole codes.
    halves: HashMap<String, Half>,
    /// What `spots` has already, each once in a [`cell`], and what `areas` has.
    spots: HashSet<(i64, i64, bool)>,
    areas: HashSet<(i64, i64)>,
}

/// Where the codes are that begin alike.
#[derive(Default)]
struct Half {
    count: i64,
    lat: Along,
    lon: Along,
}

#[derive(Default)]
struct Along {
    sum: i64,
    least: Option<i64>,
    most: i64,
}

impl Along {
    fn add(&mut self, at: i64) {
        self.sum += at;
        self.most = self.least.map_or(at, |_| self.most.max(at));
        self.least = Some(self.least.map_or(at, |least| least.min(at)));
    }

    /// Whether all of it is within half a degree, so that its middle says something.
    fn is_short(&self) -> bool {
        self.least.is_some_and(|least| self.most - least <= 50_000)
    }
}

impl<'a> Country<'a> {
    fn new(conn: &'a Connection, name: &'a str) -> rusqlite::Result<Self> {
        conn.execute_batch(COUNTRY_SCHEMA)?;
        Ok(Self {
            conn,
            name,
            places: HashMap::new(),
            halves: HashMap::new(),
            spots: HashSet::new(),
            areas: HashSet::new(),
        })
    }

    fn place(&mut self, name: String) -> rusqlite::Result<i64> {
        if let Some(id) = self.places.get(&name) {
            return Ok(*id);
        }
        self.conn
            .prepare_cached("INSERT INTO places(name) VALUES (?1)")?
            .execute([&name])?;
        let id = self.conn.last_insert_rowid();
        self.places.insert(name, id);
        Ok(id)
    }

    fn code(&self, code: &str, place: i64, (lat, lon): (i64, i64)) -> rusqlite::Result<()> {
        self.conn
            .prepare_cached(
                "INSERT OR IGNORE INTO codes(code, place, lat, lon) VALUES (?1, ?2, ?3, ?4)",
            )?
            .execute(params![code, place, lat, lon])
            .map(drop)
    }

    fn spot(&mut self, place: i64, at: (i64, i64), wide: bool) -> rusqlite::Result<()> {
        if self.spots.insert((place, cell(at.0, at.1), wide)) {
            self.conn
                .prepare_cached(
                    "INSERT OR IGNORE INTO spots(place, lat, lon, wide) VALUES (?1, ?2, ?3, ?4)",
                )?
                .execute(params![place, at.0, at.1, wide])?;
        }
        Ok(())
    }

    /// A state, a county or a district, by its name or its letters. The number of that name, unless it has
    /// none.
    fn area(&mut self, name: String, at: (i64, i64), state: bool) -> rusqlite::Result<Option<i64>> {
        if name.is_empty() {
            return Ok(None);
        }
        let place = self.place(name)?;
        let area = if state { -place } else { place };
        let cell = cell(at.0, at.1);
        if self.areas.insert((area, cell)) {
            self.conn
                .prepare_cached("INSERT INTO areas(area, cell) VALUES (?1, ?2)")?
                .execute([area, cell])?;
        }
        Ok(Some(place))
    }
}

impl Rows for Country<'_> {
    fn add(&mut self, fields: &[&str]) -> rusqlite::Result<bool> {
        let [country, code, place, state, state_code, county, county_code, district, _, lat, lon, ..] =
            fields
        else {
            return Ok(false);
        };
        let (code, place) = (code_key(code), key(place));
        let Some(at) = spot(lat, lon) else {
            return Ok(false);
        };
        if *country != self.name || code.is_empty() || place.is_empty() {
            return Ok(false);
        }
        let place = self.place(place)?;
        self.code(&code, place, at)?;
        if let Some(half) = first_half(self.name, &code) {
            let half = self.halves.entry(half.to_owned()).or_default();
            half.count += 1;
            half.lat.add(at.0);
            half.lon.add(at.1);
        }
        self.spot(place, at, false)?;
        self.area(area_key(state), at, true)?;
        for area in [county, district] {
            if let Some(area) = self.area(area_key(area), at, false)? {
                self.spot(area, at, true)?;
            }
        }
        for (code, state) in [(state_code, true), (county_code, false)] {
            if is_letters(code) {
                self.area(key(code), at, state)?;
            }
        }
        Ok(true)
    }

    fn finish(&mut self) -> rusqlite::Result<()> {
        let nowhere = self.place(String::new())?;
        for (name, half) in &self.halves {
            if half.lat.is_short() && half.lon.is_short() {
                let middle = (half.lat.sum / half.count, half.lon.sum / half.count);
                self.code(name, nowhere, middle)?;
            }
        }
        Ok(())
    }
}

/// The towns of the world. A line has nineteen fields, of which these are read: its number, its name, the
/// same in plain letters, its other names with commas between, where it is, what kind of place, its country,
/// its state's code and how many people live there.
struct Towns<'a> {
    conn: &'a Connection,
}

impl<'a> Towns<'a> {
    fn new(conn: &'a Connection) -> rusqlite::Result<Self> {
        conn.execute_batch(TOWNS_SCHEMA)?;
        Ok(Self { conn })
    }
}

impl Rows for Towns<'_> {
    fn add(&mut self, fields: &[&str]) -> rusqlite::Result<bool> {
        let [_, name, plain, others, lat, lon, _, kind, country, _, state, _, _, _, people, ..] =
            fields
        else {
            return Ok(false);
        };
        let (Some(at), Ok(people)) = (spot(lat, lon), people.parse::<i64>()) else {
            return Ok(false);
        };
        if key(name).is_empty() || !is_name(country) {
            return Ok(false);
        }
        let called = name.replace(char::is_control, " ");
        // GeoNames' words for the capital of a country, and of its largest regions.
        let capital = matches!(*kind, "PPLC" | "PPLA");
        self.conn
            .prepare_cached(
                "INSERT INTO towns(country, region, lat, lon, people, capital, called) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?
            .execute(params![country, state, at.0, at.1, people, capital, called])?;
        let town = self.conn.last_insert_rowid();
        // Three letters or fewer are an airport's or a railway's.
        let abroad = others
            .split(',')
            .filter(|other| people >= KNOWN_ABROAD_FROM && other.chars().count() > 3);
        // Its own first: a name it has already stays as it is.
        let own = [*name, *plain].into_iter().map(|name| (name, true));
        for (name, own) in own.chain(abroad.map(|name| (name, false))) {
            let name = key(name);
            if !name.is_empty() {
                self.conn
                    .prepare_cached(
                        "INSERT OR IGNORE INTO names(name, town, own) VALUES (?1, ?2, ?3)",
                    )?
                    .execute(params![name, town, own])?;
            }
        }
        Ok(true)
    }

    fn finish(&mut self) -> rusqlite::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
#[path = "lists_tests.rs"]
mod tests;
