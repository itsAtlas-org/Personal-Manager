// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The files in Notion's pages. Notion hands each out for an hour at a time, and none at all once the page is
//! gone, so PM fetches them while it reads the page.
//!
//! A picture PM can show goes into the vault, beside the document. Everything else, and a picture of a kind
//! PM can't show, goes as it is into a folder the person chose, by the page it was in, and the text says so.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use super::api::Sink;
use crate::error::Result;
use crate::pathguard::plain_file_name;

/// The most a picture in a document may have, as the vault's pictures do.
pub const PICTURE: usize = crate::pictures::MAX_BYTES as usize;
/// What a file is called until all of it is there.
const UNFINISHED: &str = ".pm-part";

/// A picture, in memory, as far as it may be one.
#[derive(Default)]
pub struct Bytes(pub Vec<u8>);

impl Sink for Bytes {
    fn take(&mut self, piece: &[u8]) -> Result<bool> {
        if self.0.len() + piece.len() > PICTURE {
            return Ok(false);
        }
        self.0.extend_from_slice(piece);
        Ok(true)
    }

    fn again(&mut self) -> Result<()> {
        self.0.clear();
        Ok(())
    }
}

/// A file on its way into the folder.
pub struct Arriving {
    /// The folder of its page.
    place: PathBuf,
    page: String,
    name: String,
    path: PathBuf,
    file: File,
}

impl Arriving {
    /// Make room for it: the folder, the page's folder in it, and a file that isn't called by its name yet.
    pub fn new(folder: &Path, page: &str, name: &str) -> Result<Arriving> {
        let page = plain_file_name(page);
        let place = folder.join(&page);
        fs::create_dir_all(&place)?;
        let path = place.join(format!("{}{UNFINISHED}", uuid::Uuid::new_v4()));
        let file = File::create(&path)?;
        Ok(Arriving {
            place,
            page,
            name: plain_file_name(name),
            path,
            file,
        })
    }

    /// All of it is there. Give it its name, or the next one that is free, and say where it is from the folder
    /// on. The same file from an earlier time is taken for it.
    pub fn done(mut self) -> Result<String> {
        self.file.flush()?;
        self.file.sync_all()?;
        for n in 1..1000 {
            let name = match (n, self.name.rsplit_once('.')) {
                (1, _) => self.name.clone(),
                (n, Some((stem, end))) => format!("{stem} ({n}).{end}"),
                (n, None) => format!("{} ({n})", self.name),
            };
            let to = self.place.join(&name);
            if fs::symlink_metadata(&to).is_ok() {
                if same(&self.path, &to) {
                    return Ok(format!("{}/{name}", self.page));
                }
                continue;
            }
            fs::rename(&self.path, &to)?;
            return Ok(format!("{}/{name}", self.page));
        }
        Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists).into())
    }
}

impl Drop for Arriving {
    fn drop(&mut self) {
        // Gone by now if it got its name.
        let _ = fs::remove_file(&self.path);
    }
}

impl Sink for Arriving {
    fn take(&mut self, piece: &[u8]) -> Result<bool> {
        self.file.write_all(piece)?;
        Ok(true)
    }

    fn again(&mut self) -> Result<()> {
        self.file = File::create(&self.path)?;
        Ok(())
    }
}

/// Whether two files hold the same.
fn same(a: &Path, b: &Path) -> bool {
    let compare = || -> std::io::Result<bool> {
        let (a, b) = (File::open(a)?, File::open(b)?);
        if !b.metadata()?.is_file() || a.metadata()?.len() != b.metadata()?.len() {
            return Ok(false);
        }
        let (mut a, mut b) = (std::io::BufReader::new(a), std::io::BufReader::new(b));
        let (mut x, mut y) = ([0; 8192], [0; 8192]);
        loop {
            let n = a.read(&mut x)?;
            if n == 0 {
                return Ok(true);
            }
            b.read_exact(&mut y[..n])?;
            if x[..n] != y[..n] {
                return Ok(false);
            }
        }
    };
    compare().unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(folder: &Path, page: &str, name: &str, text: &str) -> String {
        let mut file = Arriving::new(folder, page, name).unwrap();
        assert!(file.take(text.as_bytes()).unwrap());
        file.done().unwrap()
    }

    #[test]
    fn a_file_lies_under_its_page_and_is_kept_once() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            put(dir.path(), "Camping", "map.pdf", "a"),
            "Camping/map.pdf"
        );
        assert_eq!(
            put(dir.path(), "Camping", "map.pdf", "a"),
            "Camping/map.pdf"
        );
        assert_eq!(
            put(dir.path(), "Camping", "map.pdf", "b"),
            "Camping/map (2).pdf"
        );
        assert_eq!(put(dir.path(), "Camping", "notes", "c"), "Camping/notes");
        assert_eq!(
            put(dir.path(), "Camping", "notes", "d"),
            "Camping/notes (2)"
        );
        let there = fs::read_dir(dir.path().join("Camping")).unwrap().count();
        assert_eq!(there, 4, "nothing unfinished is left");
    }

    #[test]
    fn no_name_leads_out_of_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("files");
        let at = put(&folder, "../..", "../../up.txt", "x");
        let steps = Path::new(&at).components();
        let plain = |step| matches!(step, std::path::Component::Normal(_));
        assert!(steps.into_iter().all(plain), "{at}");
        assert!(folder.join(&at).is_file());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn what_broke_off_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let mut file = Arriving::new(dir.path(), "Camping", "map.pdf").unwrap();
        file.take(b"half").unwrap();
        file.again().unwrap();
        file.take(b"whole").unwrap();
        let at = file.done().unwrap();
        assert_eq!(fs::read(dir.path().join(at)).unwrap(), b"whole");
        drop(Arriving::new(dir.path(), "Camping", "other.pdf").unwrap());
        assert_eq!(fs::read_dir(dir.path().join("Camping")).unwrap().count(), 1);
    }

    #[test]
    fn a_picture_that_is_too_large_is_none() {
        let mut bytes = Bytes::default();
        assert!(bytes.take(&vec![0; PICTURE]).unwrap());
        assert!(!bytes.take(&[0]).unwrap());
    }
}
