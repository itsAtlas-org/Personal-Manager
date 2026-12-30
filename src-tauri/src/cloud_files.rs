// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Files a sync program shows in a folder without keeping them on this computer, and where iCloud
//! Drive's folder is.
//!
//! iCloud Drive (and OneDrive, Dropbox and others) lists every file, and keeps the contents of some
//! only in the cloud. Such a file has a name, a size and a modified time like any other, and the
//! system downloads it the moment a program reads it. So a folder of local files is read with care:
//! [`only_in_cloud`] asks before the first byte, and what happens then is the folder's own choice
//! (`localfolder::LocalScope::download`). Asking costs a stat and downloads nothing.
//!
//! Apple offers other apps no sign-in for iCloud Drive (app-specific passwords cover mail, contacts and
//! calendars; CloudKit is for an app's own container), so PM reads the folder Apple's own software keeps:
//! part of macOS, and "iCloud for Windows" on a PC. Apple makes none for Linux.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use crate::error::{Error, Result};

// --- is the file here ------------------------------------------------------

/// macOS marks a file whose contents aren't on the disk with this flag (`SF_DATALESS`, `sys/stat.h`;
/// Apple's TN3150). PM needs macOS 14, where iCloud Drive always uses it: the hidden `.name.icloud`
/// stand-ins of older systems are gone.
#[cfg(any(target_os = "macos", test))]
const SF_DATALESS: u32 = 0x4000_0000;

/// Windows' marks for the same: OFFLINE, RECALL_ON_OPEN and RECALL_ON_DATA_ACCESS.
#[cfg(any(target_os = "windows", test))]
const NOT_HERE_ATTRIBUTES: u32 = 0x0000_1000 | 0x0004_0000 | 0x0040_0000;

#[cfg(any(target_os = "macos", test))]
fn flags_say_elsewhere(st_flags: u32) -> bool {
    st_flags & SF_DATALESS != 0
}

#[cfg(any(target_os = "windows", test))]
fn attributes_say_elsewhere(attributes: u32) -> bool {
    attributes & NOT_HERE_ATTRIBUTES != 0
}

/// Whether reading the file at `path` would download it. `false` for a file that can't be asked about:
/// whoever reads it next finds out why.
pub fn only_in_cloud(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|meta| meta.is_file() && says_elsewhere(path, &meta))
}

#[cfg(target_os = "macos")]
fn says_elsewhere(_path: &Path, meta: &std::fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    flags_say_elsewhere(meta.st_flags())
}

#[cfg(target_os = "windows")]
fn says_elsewhere(_path: &Path, meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    attributes_say_elsewhere(meta.file_attributes())
}

/// Linux has no such mark. A test names one instead.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn says_elsewhere(path: &Path, _meta: &std::fs::Metadata) -> bool {
    #[cfg(test)]
    return tests::is_marked(path);
    #[cfg(not(test))]
    {
        let _ = path;
        false
    }
}

// --- downloading one -------------------------------------------------------

/// How long PM waits for one file to download before it goes on without it.
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(120);

/// Have the system download the file at `path`, by reading it to the end. Nothing is kept of what is
/// read. An error when it can't be, or takes longer than [`DOWNLOAD_LIMIT`]; the system may still
/// finish the download then, and a later read finds the file here.
pub async fn download(path: &Path) -> Result<()> {
    let path = path.to_path_buf();
    // Plain `spawn_blocking`: a read the cloud never answers must not keep a vault from closing.
    let reading = tokio::task::spawn_blocking(move || {
        std::io::copy(&mut std::fs::File::open(path)?, &mut std::io::sink())
    });
    match tokio::time::timeout(DOWNLOAD_LIMIT, reading).await {
        Ok(Ok(Ok(_))) => Ok(()),
        Ok(Ok(Err(e))) => Err(e.into()),
        Ok(Err(e)) => Err(Error::Other(format!("download task panicked: {e}"))),
        Err(_) => Err(Error::Other("The download took too long.".into())),
    }
}

/// Have the file at `path` on this computer before it is read: for one the person opened, whatever its
/// folder says of the others.
pub async fn bring(path: &Path) -> Result<()> {
    if !only_in_cloud(path) {
        return Ok(());
    }
    download(path).await.map_err(|_| {
        Error::Other("This file is only in the cloud, and couldn't be downloaded just now.".into())
    })
}

/// Downloads during one pass over a folder. Without the internet every one fails, some only after
/// [`DOWNLOAD_LIMIT`], so after a few failures in a row the pass stops asking and leaves the rest for
/// the next.
#[derive(Default)]
pub struct Downloads {
    failed_in_a_row: u32,
}

impl Downloads {
    const GIVE_UP_AFTER: u32 = 3;

    fn given_up(&self) -> bool {
        self.failed_in_a_row >= Self::GIVE_UP_AFTER
    }

    fn note(&mut self, worked: bool) {
        self.failed_in_a_row = if worked { 0 } else { self.failed_in_a_row + 1 };
    }

    /// Download `path`, and say whether it is here now. `stopped` is asked twice a second, so a person
    /// who presses Stop doesn't wait for a large file.
    pub async fn fetch(&mut self, path: &Path, stopped: impl Fn() -> bool) -> bool {
        if self.given_up() || stopped() {
            return false;
        }
        let asked_to_stop = async {
            while !stopped() {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        };
        let worked = tokio::select! {
            done = download(path) => done.is_ok(),
            () = asked_to_stop => return false,
        };
        self.note(worked);
        worked
    }
}

// --- where iCloud Drive is -------------------------------------------------

/// iCloud Drive on this computer, for the page that offers it.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ICloudDrive {
    /// `"macos"`, `"windows"` or `"linux"`: what the page tells someone who hasn't got it.
    pub system: &'static str,
    /// The folder, when there is one.
    pub path: Option<String>,
}

/// Where iCloud Drive's own folder can be, below the home folder. Windows' is `iCloudDrive` on disk
/// and "iCloud Drive" in Explorer and in Apple's guide, so both are looked for. One a person has moved
/// isn't found: they add it as they would any folder.
fn places(system: &str) -> &'static [&'static str] {
    match system {
        "macos" => &["Library/Mobile Documents/com~apple~CloudDocs"],
        "windows" => &["iCloudDrive", "iCloud Drive"],
        _ => &[],
    }
}

fn find(system: &str, home: &Path) -> Option<PathBuf> {
    places(system)
        .iter()
        .map(|place| home.join(place))
        .find(|dir| dir.is_dir())
}

/// Whether `path` is iCloud Drive's folder itself.
fn is_drive_of(system: &str, home: &Path, path: &Path) -> bool {
    places(system).iter().any(|place| {
        let dir = home.join(place);
        // Tracked folders are stored by their canonical path.
        dir == path || std::fs::canonicalize(&dir).is_ok_and(|dir| dir == path)
    })
}

pub fn icloud_drive() -> ICloudDrive {
    let system = std::env::consts::OS;
    ICloudDrive {
        system,
        path: std::env::home_dir()
            .and_then(|home| find(system, &home))
            .map(|dir| dir.to_string_lossy().to_string()),
    }
}

/// Whether the folder at `path` is iCloud Drive's own on this computer. Its name on a Mac's disk
/// (`com~apple~CloudDocs`) is not one a person has ever seen.
pub fn is_icloud_drive(path: &Path) -> bool {
    std::env::home_dir().is_some_and(|home| is_drive_of(std::env::consts::OS, &home, path))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A test's stand-in for a file that is only in the cloud, on a system with no such mark: the name
    /// says so.
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    pub(crate) const MARK: &str = "only-in-cloud";

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    pub(super) fn is_marked(path: &Path) -> bool {
        path.file_name()
            .is_some_and(|n| n.to_string_lossy().contains(MARK))
    }

    #[test]
    fn the_systems_marks_are_read() {
        assert!(flags_say_elsewhere(0x4000_0000));
        // Compressed and hidden, as many ordinary files on a Mac are.
        assert!(!flags_say_elsewhere(0x0000_8020));

        // A file iCloud or OneDrive hasn't downloaded: sparse, a reparse point, recall on data access.
        assert!(attributes_say_elsewhere(0x0040_0000 | 0x0400 | 0x0200));
        assert!(attributes_say_elsewhere(0x1000));
        assert!(attributes_say_elsewhere(0x0004_0000));
        // One that is here and kept here (pinned), and an ordinary one.
        assert!(!attributes_say_elsewhere(0x0008_0000 | 0x0400 | 0x20));
        assert!(!attributes_say_elsewhere(0x20));
    }

    #[test]
    fn an_ordinary_file_a_folder_and_nothing_at_all_are_not_in_the_cloud() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        std::fs::write(&file, "here").unwrap();
        assert!(!only_in_cloud(&file));
        assert!(!only_in_cloud(dir.path()));
        assert!(!only_in_cloud(&dir.path().join("gone.md")));
    }

    #[test]
    fn a_pass_stops_asking_after_three_failures_in_a_row() {
        let mut downloads = Downloads::default();
        downloads.note(false);
        downloads.note(false);
        downloads.note(true);
        downloads.note(false);
        downloads.note(false);
        assert!(!downloads.given_up());
        downloads.note(false);
        assert!(downloads.given_up());
    }

    #[tokio::test]
    async fn a_stop_ends_the_wait_and_is_no_failure() {
        let mut downloads = Downloads::default();
        assert!(!downloads.fetch(Path::new("/gone.md"), || true).await);
        assert_eq!(downloads.failed_in_a_row, 0);
        assert!(!downloads.fetch(Path::new("/gone.md"), || false).await);
        assert_eq!(downloads.failed_in_a_row, 1);
    }

    #[tokio::test]
    async fn downloading_reads_the_file_and_a_missing_one_fails() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        std::fs::write(&file, "here").unwrap();
        assert!(download(&file).await.is_ok());
        assert!(download(&dir.path().join("gone.md")).await.is_err());
    }

    #[test]
    fn the_folder_is_found_where_each_system_keeps_it() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        assert_eq!(find("macos", home), None);

        let mac = home.join("Library/Mobile Documents/com~apple~CloudDocs");
        std::fs::create_dir_all(&mac).unwrap();
        assert_eq!(find("macos", home), Some(mac.clone()));
        assert!(is_drive_of("macos", home, &mac));
        assert!(!is_drive_of("macos", home, &mac.join("Taxes")));

        let pc = home.join("iCloudDrive");
        std::fs::create_dir_all(&pc).unwrap();
        assert_eq!(find("windows", home), Some(pc.clone()));
        assert!(!is_drive_of("macos", home, &pc));

        // Apple makes none for Linux, whatever folders are there.
        assert_eq!(find("linux", home), None);
    }
}
