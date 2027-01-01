// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Files somebody exported themselves: Strava's, Whoop's, Google Takeout's with Google Fit, Google Health
//! and Fitbit, and the moods from Daylio. This computer reads them; nobody is asked anything over the network.
//!
//! [`open`] takes what was chosen: archives as they were downloaded, one table out of them, or the folder one
//! was unpacked to. It looks at the first lines of each table and list, reads on in the ones it knows, and
//! opens no others: no recording with a route in it, no journal, no photo. It writes nothing. What comes out
//! is one [`Batch`] for each service, which `store::take` keeps when the person says so.
//!
//! None of these formats is promised by the service behind it. A row PM can't read is counted and the rest
//! is used, so the person is told rather than left with less than they think.

pub mod csv;
mod daylio;
mod google;
mod strava;
mod when;
mod whoop;

#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs::File;
use std::io::{BufReader, Read, Seek};
use std::path::{Path, PathBuf};

use chrono::NaiveDate;
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use super::moods::Entry;
use super::store::SourceKind;
use super::{Batch, DayFigure, Figure, Record, Sleep, What};

/// Minutes the person's clock was ahead of UTC at a moment, for files that only say UTC.
pub type Zone<'a> = &'a dyn Fn(i64) -> i32;

/// The clock of this computer, as it stood then.
pub fn here(at: i64) -> i32 {
    use chrono::{Local, Offset, TimeZone};
    match Local.timestamp_opt(at, 0).single() {
        Some(t) => t.offset().fix().local_minus_utc() / 60,
        None => 0,
    }
}

/// What the files hold of one service.
#[derive(Clone, Debug)]
pub struct Found {
    pub kind: SourceKind,
    pub batch: Batch,
    /// Daylio's entries. Its batch is empty.
    pub moods: Vec<Entry>,
    /// Rows that were there and couldn't be read.
    pub unread: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    /// A file is gone, isn't one PM may read, or is damaged.
    Unreadable,
    /// Nothing PM knows is in them.
    Nothing,
    /// More than anybody's export holds.
    TooBig,
}

impl Trouble {
    pub fn words(self) -> &'static str {
        match self {
            Trouble::Unreadable => "PM can't read that file. It may be damaged, or only half downloaded.",
            Trouble::Nothing => {
                "PM found no steps, sleep, workouts or moods in there. Choose the file as you downloaded it."
            }
            Trouble::TooBig => "There is more in there than PM reads at once.",
        }
    }
}

/// How much PM reads before it gives up: of one table, of all of them, and how many names it looks at.
const ONE: u64 = 256 * 1024 * 1024;
const ALL: u64 = 4 * 1024 * 1024 * 1024;
const NAMES: usize = 500_000;
/// How much of a file says what it is.
const HEAD: u64 = 8 * 1024;
const DEPTH: usize = 10;

/// What is known so far of one service.
#[derive(Default)]
struct Pile {
    records: BTreeMap<String, Record>,
    figures: BTreeMap<(Figure, NaiveDate), f64>,
    /// Sums of what comes by the minute, for each device by itself.
    minutes: BTreeMap<(Figure, NaiveDate, String), f64>,
    /// Stages of sleeps, by the sleep's id.
    stages: BTreeMap<String, Sleep>,
    unread: usize,
}

impl Pile {
    fn add(&mut self, record: Option<Record>) {
        match record.filter(Record::is_possible) {
            Some(record) => {
                self.records.insert(record.id.clone(), record);
            }
            None => self.unread += 1,
        }
    }

    /// Two files that both have a day's figure: the larger of one that grows, the later of another.
    fn figure(&mut self, figure: Figure, day: NaiveDate, value: f64) {
        if !figure.is_possible(value) {
            self.unread += 1;
            return;
        }
        let held = self.figures.entry((figure, day)).or_insert(value);
        if !figure.grows() || value > *held {
            *held = value;
        }
    }

    fn minute(&mut self, figure: Figure, day: NaiveDate, device: &str, value: f64) {
        *self
            .minutes
            .entry((figure, day, device.to_string()))
            .or_default() += value;
    }

    fn found(mut self, kind: SourceKind) -> Option<Found> {
        for ((figure, day, _), value) in std::mem::take(&mut self.minutes) {
            self.figure(figure, day, value);
        }
        for (id, stages) in std::mem::take(&mut self.stages) {
            if let Some(What::Sleep(sleep)) = self.records.get_mut(&id).map(|r| &mut r.what) {
                sleep.light = stages.light;
                sleep.deep = stages.deep;
                sleep.rem = stages.rem;
            }
        }
        if self.records.is_empty() && self.figures.is_empty() {
            return None;
        }
        Some(Found {
            kind,
            batch: Batch {
                records: self.records.into_values().collect(),
                days: self
                    .figures
                    .into_iter()
                    .map(|((figure, day), value)| DayFigure {
                        day,
                        figure,
                        value: Some(value),
                    })
                    .collect(),
                ..Batch::default()
            },
            moods: Vec::new(),
            unread: self.unread,
        })
    }
}

/// Which of the chosen files hold something, and of which services. A folder isn't one of them.
pub type Useful = Vec<(PathBuf, Vec<SourceKind>)>;

/// Everything PM knows in the chosen files, archives and folders, one for each service, and which of the chosen
/// files it came from.
pub fn open_each(chosen: &[PathBuf], zone: Zone) -> Result<(Vec<Found>, Useful), Trouble> {
    let mut reader = Reader::new(zone);
    let mut useful = Vec::new();
    for path in chosen {
        reader.path(path, 0)?;
        let kinds: Vec<SourceKind> = std::mem::take(&mut reader.kinds).into_iter().collect();
        if !kinds.is_empty() && path.is_file() {
            useful.push((path.clone(), kinds));
        }
    }
    Ok((reader.found()?, useful))
}

/// [`open_each`] for one file PM holds the bytes of.
pub fn open_held(name: &str, bytes: &[u8], zone: Zone) -> Result<Vec<Found>, Trouble> {
    let mut reader = Reader::new(zone);
    let name = name.to_lowercase();
    if name.ends_with(".zip") {
        reader.zip(std::io::Cursor::new(bytes))?;
    } else if is_text(&name) {
        reader.file(&name, bytes)?;
    }
    reader.found()
}

/// What a table or list is, from its name and its first lines.
enum Shape {
    Strava,
    Whoop(whoop::Table),
    Table(google::Table),
    List(google::List),
    Moods,
}

fn shape(name: &str, head: &str) -> Option<Shape> {
    if name.ends_with(".json") {
        return google::list(name, head).map(Shape::List);
    }
    let lines = csv::lines(head);
    if strava::is_one(name, &lines) {
        return Some(Shape::Strava);
    }
    if daylio::is_one(&lines) {
        return Some(Shape::Moods);
    }
    whoop::which(&lines)
        .map(Shape::Whoop)
        .or_else(|| google::table(name, &lines).map(Shape::Table))
}

struct Reader<'a> {
    zone: Zone<'a>,
    strava: Pile,
    whoop: Pile,
    google: Pile,
    /// The entries of each Daylio export, and its lines nobody could read.
    moods: Vec<(Vec<Entry>, usize)>,
    /// The services something was read of since this was last emptied.
    kinds: BTreeSet<SourceKind>,
    /// Files already read: a folder and the archive it came from hold the same minutes twice.
    seen: HashSet<[u8; 32]>,
    names: usize,
    bytes: u64,
}

impl<'a> Reader<'a> {
    fn new(zone: Zone<'a>) -> Self {
        Reader {
            zone,
            strava: Pile::default(),
            whoop: Pile::default(),
            google: Pile::default(),
            moods: Vec::new(),
            kinds: BTreeSet::new(),
            seen: HashSet::new(),
            names: 0,
            bytes: 0,
        }
    }

    fn found(self) -> Result<Vec<Found>, Trouble> {
        let mut found: Vec<Found> = [
            (SourceKind::Strava, self.strava),
            (SourceKind::Whoop, self.whoop),
            (SourceKind::GoogleExport, self.google),
        ]
        .into_iter()
        .filter_map(|(kind, pile)| pile.found(kind))
        .collect();
        if let Some((moods, unread)) = one_of(self.moods) {
            found.push(Found {
                kind: SourceKind::Daylio,
                batch: Batch::default(),
                moods,
                unread,
            });
        }
        if found.is_empty() {
            return Err(Trouble::Nothing);
        }
        Ok(found)
    }

    fn path(&mut self, path: &Path, depth: usize) -> Result<(), Trouble> {
        self.count()?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        // What a folder holds may be a link out of it. What the person chose may be one.
        let about = match depth {
            0 => std::fs::metadata(path),
            _ => std::fs::symlink_metadata(path),
        }
        .map_err(|_| Trouble::Unreadable)?;
        if about.is_dir() {
            if depth < DEPTH {
                let mut inside: Vec<PathBuf> = std::fs::read_dir(path)
                    .map_err(|_| Trouble::Unreadable)?
                    .filter_map(|entry| Some(entry.ok()?.path()))
                    .collect();
                inside.sort();
                for one in inside {
                    self.path(&one, depth + 1)?;
                }
            }
            return Ok(());
        }
        if !about.is_file() {
            return Ok(());
        }
        if name.ends_with(".zip") {
            let file = File::open(path).map_err(|_| Trouble::Unreadable)?;
            return self.zip(file);
        }
        if is_text(&name) {
            let file = File::open(path).map_err(|_| Trouble::Unreadable)?;
            self.file(&name, file)?;
        }
        Ok(())
    }

    fn zip(&mut self, file: impl Read + Seek) -> Result<(), Trouble> {
        let mut zip = ZipArchive::new(BufReader::new(file)).map_err(|_| Trouble::Unreadable)?;
        for n in 0..zip.len() {
            self.count()?;
            let entry = zip.by_index(n).map_err(|_| Trouble::Unreadable)?;
            // A name that can't be read is no table of anybody's.
            let Ok(full) = entry.name().map(|n| n.to_lowercase()) else {
                continue;
            };
            let name = full.rsplit(['/', '\\']).next().unwrap_or("");
            if entry.is_file() && is_text(name) {
                self.file(name, entry)?;
            }
        }
        Ok(())
    }

    fn count(&mut self) -> Result<(), Trouble> {
        self.names += 1;
        if self.names > NAMES {
            return Err(Trouble::TooBig);
        }
        Ok(())
    }

    fn file(&mut self, name: &str, mut from: impl Read) -> Result<(), Trouble> {
        let mut bytes = Vec::new();
        from.by_ref()
            .take(HEAD)
            .read_to_end(&mut bytes)
            .map_err(|_| Trouble::Unreadable)?;
        let Some(shape) = shape(name, &String::from_utf8_lossy(&bytes)) else {
            return Ok(());
        };
        from.take(ONE)
            .read_to_end(&mut bytes)
            .map_err(|_| Trouble::Unreadable)?;
        self.bytes += bytes.len() as u64;
        if bytes.len() as u64 >= ONE || self.bytes > ALL {
            return Err(Trouble::TooBig);
        }
        self.kinds.insert(match shape {
            Shape::Strava => SourceKind::Strava,
            Shape::Whoop(_) => SourceKind::Whoop,
            Shape::Table(_) | Shape::List(_) => SourceKind::GoogleExport,
            Shape::Moods => SourceKind::Daylio,
        });
        if !self.seen.insert(Sha256::digest(&bytes).into()) {
            return Ok(());
        }
        let text = String::from_utf8_lossy(&bytes);
        match shape {
            Shape::Strava => strava::read(&csv::lines(&text), self.zone, &mut self.strava),
            Shape::Whoop(table) => whoop::read(table, &csv::lines(&text), &mut self.whoop),
            Shape::Table(table) => {
                google::read_table(table, &csv::lines(&text), self.zone, &mut self.google)
            }
            Shape::List(list) => match serde_json::from_str(&text) {
                Ok(said) => google::read_list(list, &said, self.zone, &mut self.google),
                Err(_) => self.google.unread += 1,
            },
            Shape::Moods => self.moods.push(daylio::read(&csv::lines(&text))),
        }
        Ok(())
    }
}

/// Several exports of moods as one. Each has everything up to its day, so the one that reaches furthest counts, and
/// of the others only what lies before it: what somebody logged on an older phone.
fn one_of(mut exports: Vec<(Vec<Entry>, usize)>) -> Option<(Vec<Entry>, usize)> {
    fn at(entry: &Entry) -> (NaiveDate, &Option<String>) {
        (entry.day, &entry.time)
    }
    exports.sort_by(|(a, _), (b, _)| b.iter().map(at).max().cmp(&a.iter().map(at).max()));
    let mut exports = exports.into_iter();
    let (mut all, mut unread) = exports.next()?;
    for (entries, more) in exports {
        unread = unread.max(more);
        let begins = all
            .iter()
            .map(at)
            .min()
            .map(|(day, time)| (day, time.clone()));
        let before = |e: &Entry| begins.as_ref().is_none_or(|b| (e.day, e.time.clone()) < *b);
        all.extend(entries.into_iter().filter(before));
    }
    (!all.is_empty()).then_some((all, unread))
}

fn is_text(name: &str) -> bool {
    name.ends_with(".csv") || name.ends_with(".json")
}
