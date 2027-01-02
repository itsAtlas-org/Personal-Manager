// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The files of a Notion export, wherever they lie: in a zip, in the zips a large export has inside its zip, or
//! in a folder, because some browsers unpack what they download.
//!
//! A page names other files by where they lie, and may name anything. So a name is only ever looked up among the
//! files that are in the export ([`Archive::find`]): none leads out of it.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use unicode_normalization::UnicodeNormalization;
use zip::ZipArchive;

use super::id::PageId;
use super::markdown::decoded;
use crate::error::{Error, Result};

const MOST_FILES: usize = 500_000;
/// How deep folders are followed.
const DEEPEST: usize = 64;
/// The most that is unpacked of the zips in a zip. It lies on the disk meanwhile.
const MOST_INSIDE: u64 = 64 * 1024 * 1024 * 1024;

const BROKEN: &str =
    "That zip file is damaged or wasn't downloaded completely. Export your pages at Notion again.";
const CANNOT: &str = "PM couldn't open that file.";
const TOO_MANY: &str = "That export has more files than PM can read.";

pub fn refuse(words: &str) -> Error {
    Error::Other(words.into())
}

trait Bytes: Read + Seek + Send {}
impl<T: Read + Seek + Send> Bytes for T {}
type Zip = ZipArchive<BufReader<Box<dyn Bytes>>>;

fn open(file: impl Bytes + 'static) -> Result<Zip> {
    let file: Box<dyn Bytes> = Box::new(file);
    ZipArchive::new(BufReader::new(file)).map_err(|_| refuse(BROKEN))
}

enum At {
    Zip { zip: usize, entry: usize },
    Disk(PathBuf),
}

/// Every file of an export, by its place: `Trip 0123…/map.pdf`.
#[derive(Default)]
pub struct Archive {
    zips: Vec<Mutex<Zip>>,
    files: HashMap<String, At>,
}

/// A file's place with one way of writing it. None: it isn't Notion's.
fn place_of(name: &str) -> Option<String> {
    let name = name.replace('\\', "/");
    let mut steps = Vec::new();
    for step in name.split('/') {
        match step {
            "" | "." => {}
            ".." | "__MACOSX" | ".DS_Store" => return None,
            step if step.starts_with("._") => return None,
            step => steps.push(step),
        }
    }
    // The parts of one export each have a folder of their own round it.
    if steps.len() > 1 && steps[0].starts_with("Export-") {
        steps.remove(0);
    }
    (!steps.is_empty()).then(|| steps.join("/").nfc().collect())
}

fn ends(name: &str, end: &str) -> bool {
    name.to_ascii_lowercase().ends_with(end)
}

impl Archive {
    /// Find every file in what the person chose: zips, or a folder.
    pub fn open(chosen: &[PathBuf]) -> Result<Archive> {
        let mut all = Archive::default();
        for path in chosen {
            if path.is_dir() {
                let mut found = Vec::new();
                walk(path, String::new(), 0, &mut found)?;
                let has_pages = found.iter().any(|(name, _)| is_page_or_md(name));
                for (name, at) in found {
                    if !has_pages && ends(&name, ".zip") {
                        let file = File::open(&at).map_err(|_| refuse(CANNOT))?;
                        all.zip(open(file)?, true)?;
                    } else {
                        all.add(&name, At::Disk(at))?;
                    }
                }
            } else {
                let file = File::open(path).map_err(|_| refuse(CANNOT))?;
                all.zip(open(file)?, true)?;
            }
        }
        Ok(all)
    }

    fn add(&mut self, name: &str, at: At) -> Result<()> {
        let Some(place) = place_of(name) else {
            return Ok(());
        };
        if self.files.len() >= MOST_FILES {
            return Err(refuse(TOO_MANY));
        }
        // The same file in two exports is one.
        self.files.entry(place).or_insert(at);
        Ok(())
    }

    fn zip(&mut self, mut zip: Zip, outer: bool) -> Result<()> {
        let mut names = Vec::new();
        for n in 0..zip.len() {
            let entry = zip.by_index_raw(n).map_err(|_| refuse(BROKEN))?;
            if entry.is_file() {
                // Notion writes UTF-8, and doesn't always say so.
                let name = match std::str::from_utf8(entry.name_raw()) {
                    Ok(name) => name.to_string(),
                    Err(_) => entry.name().map_err(|_| refuse(BROKEN))?.into_owned(),
                };
                names.push((n, name));
            }
        }
        // A zip that somebody put into a page is a file like any other.
        let parts = outer && !names.iter().any(|(_, name)| is_page_or_md(name));
        let mut left = MOST_INSIDE;
        let place = self.zips.len();
        let mut inner = Vec::new();
        for (entry, name) in names {
            if parts && ends(&name, ".zip") && place_of(&name).is_some() {
                let mut from = zip.by_index(entry).map_err(|_| refuse(BROKEN))?;
                let mut to = tempfile::tempfile()?;
                let mut some = (&mut from).take(left);
                let n = std::io::copy(&mut some, &mut to).map_err(|_| {
                    refuse("PM couldn't unpack the export. There may be too little space on this computer.")
                })?;
                left -= n;
                if left == 0 {
                    return Err(refuse(TOO_MANY));
                }
                inner.push(open(to)?);
            } else {
                self.add(&name, At::Zip { zip: place, entry })?;
            }
        }
        self.zips.push(Mutex::new(zip));
        for zip in inner {
            self.zip(zip, false)?;
        }
        Ok(())
    }

    /// Every place, in order.
    pub fn places(&self) -> Vec<&str> {
        let mut all: Vec<&str> = self.files.keys().map(String::as_str).collect();
        all.sort_unstable();
        all
    }

    /// The file that the page at `from` names by `at`, if it is in the export.
    pub fn find(&self, from: &str, at: &str) -> Option<&str> {
        let whole = decoded(at);
        // A place on the page behind it, which a name may have too.
        let before = decoded(at.split('#').next().unwrap_or_default());
        let mut steps: Vec<&str> = from.split('/').collect();
        steps.pop();
        for name in [&whole, &before] {
            let mut steps = steps.clone();
            for step in name.split('/') {
                match step {
                    "" | "." => {}
                    ".." => {
                        steps.pop();
                    }
                    step => steps.push(step),
                }
            }
            let place: String = steps.join("/").nfc().collect();
            if let Some((found, _)) = self.files.get_key_value(&place) {
                return Some(found);
            }
        }
        None
    }

    /// Read a file of the export.
    pub fn read<T>(&self, place: &str, with: impl FnOnce(&mut dyn Read) -> Result<T>) -> Result<T> {
        match self.files.get(place) {
            None => Err(refuse(CANNOT)),
            Some(At::Disk(path)) => with(&mut File::open(path).map_err(|_| refuse(CANNOT))?),
            Some(At::Zip { zip, entry }) => {
                let zip = &self.zips[*zip];
                let mut zip = zip.lock().unwrap_or_else(PoisonError::into_inner);
                let mut entry = zip.by_index(*entry).map_err(|_| refuse(BROKEN))?;
                with(&mut entry)
            }
        }
    }

    /// A whole file. None: it is larger than `most`.
    pub fn bytes(&self, place: &str, most: usize) -> Result<Option<Vec<u8>>> {
        self.read(place, |from| {
            let mut bytes = Vec::new();
            from.take(most as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| refuse(BROKEN))?;
            Ok((bytes.len() <= most).then_some(bytes))
        })
    }
}

fn is_page_or_md(name: &str) -> bool {
    // The list of the whole workspace is in the outer zip, where the pages are in others.
    (ends(name, ".html") && name.rsplit('/').next() != Some("index.html"))
        || (ends(name, ".md") && PageId::in_name(name).is_some())
}

/// Links aren't followed: they lead out of the folder.
fn walk(at: &Path, name: String, deep: usize, out: &mut Vec<(String, PathBuf)>) -> Result<()> {
    if deep > DEEPEST || out.len() > MOST_FILES {
        return Err(refuse(TOO_MANY));
    }
    for entry in std::fs::read_dir(at).map_err(|_| refuse(CANNOT))? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let own = entry.file_name().to_string_lossy().into_owned();
        let name = match name.is_empty() {
            true => own,
            false => format!("{name}/{own}"),
        };
        if kind.is_dir() {
            walk(&entry.path(), name, deep + 1, out)?;
        } else if kind.is_file() {
            out.push((name, entry.path()));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "archive_tests.rs"]
pub(super) mod tests;
