// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A file in a watched folder. It is replaced whole or not at all: the new one is written beside it and
//! takes its place, so a power cut leaves the old one or the new one and never half of either.

use std::path::{Path, PathBuf};

use super::{kind_of, Files, Held, Home, Wrote};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::pathguard;

/// The most PM reads of a file to edit it, as for one from the internet.
const MAX_BYTES: u64 = 25 * 1024 * 1024;

const IN_USE: &str =
    "Another app has this file open, and would write over what PM saves. Close it there, then save again.";

/// Whether the file can only be read. One that isn't there is not this question's.
pub(super) fn is_read_only(at: &str) -> bool {
    std::fs::metadata(at).is_ok_and(|about| about.permissions().readonly())
}

/// One file, by its place.
pub(crate) struct OnDisk(pub String);

impl Files for OnDisk {
    fn home(&self) -> Home {
        Home::Computer
    }

    async fn read(&self) -> Result<Held> {
        let stored = self.0.clone();
        let path = spawn_blocking_result("find file", move || pathguard::sanitize_source(&stored));
        crate::cloud_files::bring(&path.await?).await?;
        let stored = self.0.clone();
        spawn_blocking_result("read file", move || read(&stored)).await
    }

    async fn write(&self, held: &Held, bytes: Vec<u8>) -> Result<Wrote> {
        let (stored, was) = (self.0.clone(), held.bytes.clone());
        spawn_blocking_result("write file", move || {
            write(&pathguard::sanitize_source(&stored)?, &was, &bytes)
        })
        .await
    }
}

fn read(stored: &str) -> Result<Held> {
    // Where the path really leads, so that a link put in its place is asked what it leads to.
    let path = pathguard::sanitize_source(stored)?;
    let about = std::fs::metadata(&path).map_err(unreadable)?;
    if !about.is_file() || about.len() > MAX_BYTES {
        return Err(Error::Other("This file is too large to edit in PM.".into()));
    }
    Ok(Held {
        kind: kind_of(&path.to_string_lossy(), ""),
        mime: String::new(),
        bytes: std::fs::read(&path).map_err(unreadable)?,
        version: String::new(),
        locked: about
            .permissions()
            .readonly()
            .then_some("This file can only be read on this computer, so PM can't change it."),
        changed_at: None,
    })
}

/// The system's own words may name the path.
fn unreadable(e: std::io::Error) -> Error {
    Error::Other(format!("PM couldn't read this file ({}).", e.kind()))
}

/// The files Word and LibreOffice leave beside one they have open.
fn left_by_an_open_app(path: &Path) -> Vec<PathBuf> {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return Vec::new();
    };
    // Word writes its two signs over the start of a name, or in front of a short one.
    let from = |n: usize| name.char_indices().nth(n).map(|(at, _)| &name[at..]);
    [Some(name), from(1), from(2)]
        .into_iter()
        .flatten()
        .map(|rest| format!("~${rest}"))
        .chain([format!(".~lock.{name}#")])
        .map(|name| path.with_file_name(name))
        .collect()
}

fn write(path: &Path, was: &[u8], bytes: &[u8]) -> Result<Wrote> {
    if left_by_an_open_app(path).iter().any(|p| p.exists()) {
        return Ok(Wrote::InUse(IN_USE));
    }
    if std::fs::read(path).map_err(unreadable)? != was {
        return Ok(Wrote::Changed);
    }
    match crate::vault::replace_a_persons_file(path, bytes) {
        Ok(()) => Ok(Wrote::Done),
        Err(e) if crate::vault::is_in_use(&e) => Ok(Wrote::InUse(IN_USE)),
        Err(e) => Err(Error::Other(format!(
            "PM couldn't write this file, and nothing was changed ({}).",
            e.kind()
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_replaced_only_if_it_is_the_one_that_was_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Plan.docx");
        std::fs::write(&path, b"old").unwrap();
        assert_eq!(write(&path, b"older", b"new").unwrap(), Wrote::Changed);
        assert_eq!(std::fs::read(&path).unwrap(), b"old");
        assert_eq!(write(&path, b"old", b"new").unwrap(), Wrote::Done);
        assert_eq!(std::fs::read(&path).unwrap(), b"new");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn who_may_read_it_stays_as_it_was() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, b"old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
        write(&path, b"old", b"new").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o640);
    }

    #[test]
    fn one_that_word_or_libreoffice_has_open_is_left_alone() {
        for (name, sign) in [
            ("Quarterly plan.docx", "~$arterly plan.docx"),
            ("a.docx", "~$a.docx"),
            ("Plan.docx", ".~lock.Plan.docx#"),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(name);
            std::fs::write(&path, b"old").unwrap();
            std::fs::write(dir.path().join(sign), b"").unwrap();
            assert_eq!(write(&path, b"old", b"new").unwrap(), Wrote::InUse(IN_USE));
            assert_eq!(std::fs::read(&path).unwrap(), b"old");
        }
    }

    #[test]
    fn a_file_that_can_only_be_read_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        std::fs::write(&path, b"x").unwrap();
        let at = path.to_str().unwrap();
        assert!(!is_read_only(at) && read(at).unwrap().locked.is_none());
        let mut about = std::fs::metadata(&path).unwrap().permissions();
        about.set_readonly(true);
        std::fs::set_permissions(&path, about).unwrap();
        assert!(is_read_only(at) && read(at).unwrap().locked.is_some());
        assert!(!is_read_only("/nowhere/at/all"));
    }
}
