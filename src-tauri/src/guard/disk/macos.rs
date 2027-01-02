// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! On a Mac: FileVault, which covers the disk the Mac starts from. Another disk isn't covered by it, so
//! nothing is said about one.

use std::path::Path;
use std::process::{Command, Stdio};

use super::Disk;

pub(super) fn of(path: &Path) -> Disk {
    let Ok(path) = path.canonicalize() else {
        return Disk::Unknown;
    };
    if path.starts_with("/Volumes") {
        return Disk::Unknown;
    }
    let said = Command::new("/usr/bin/fdesetup")
        .arg("status")
        .stdin(Stdio::null())
        .output();
    match said {
        Ok(out) if out.status.success() => read(&String::from_utf8_lossy(&out.stdout)),
        _ => Disk::Unknown,
    }
}

/// "FileVault is On.", with a second line while the disk is being encrypted or decrypted.
fn read(said: &str) -> Disk {
    if said.contains("Decryption in progress") || said.contains("FileVault is Off") {
        Disk::Open
    } else if said.contains("Encryption in progress") {
        Disk::Closing
    } else if said.contains("FileVault is On") {
        Disk::Closed
    } else {
        Disk::Unknown
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_system_says_is_read_and_nothing_is_guessed() {
        assert_eq!(read("FileVault is On.\n"), Disk::Closed);
        assert_eq!(read("FileVault is Off.\n"), Disk::Open);
        assert_eq!(
            read("FileVault is On.\nEncryption in progress: Percent completed = 12\n"),
            Disk::Closing
        );
        assert_eq!(
            read("FileVault is On.\nDecryption in progress: Percent completed = 12\n"),
            Disk::Open
        );
        assert_eq!(read(""), Disk::Unknown);
        assert_eq!(read("Error: -69594"), Disk::Unknown);
    }

    #[test]
    fn this_mac_gets_an_answer() {
        let said = of(Path::new("/"));
        println!("FileVault here: {said:?}");
        assert_ne!(said, Disk::Unknown);
        assert_eq!(of(Path::new("/no/such/folder")), Disk::Unknown);
    }
}
