// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! On Windows: BitLocker and device encryption, as the Explorer knows them for its padlock on a drive.
//! Everything else that tells (WMI, `manage-bde`) wants an administrator.

use std::path::{Component, Path, Prefix};

use windows::core::{w, HSTRING};
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows::Win32::UI::Shell::PropertiesSystem::PSGetPropertyKeyFromName;
use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};

use super::Disk;

pub(super) fn of(path: &Path) -> Disk {
    let Some(drive) = drive_of(path) else {
        return Disk::Unknown;
    };
    // A thread of its own, as COM belongs to a thread.
    std::thread::spawn(move || {
        // SAFETY: balanced with the one below on this thread, and nothing of COM outlives `protection`.
        if unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_err() {
            return Disk::Unknown;
        }
        let said = protection(&drive);
        // SAFETY: as above.
        unsafe { CoUninitialize() };
        said.map_or(Disk::Unknown, read)
    })
    .join()
    .unwrap_or(Disk::Unknown)
}

/// `C:\` for a folder on a drive of this computer, and nothing for one on the network.
fn drive_of(path: &Path) -> Option<String> {
    match path.components().next()? {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                Some(format!("{}:\\", char::from(letter)))
            }
            _ => None,
        },
        _ => None,
    }
}

fn protection(drive: &str) -> windows::core::Result<i32> {
    let mut key = PROPERTYKEY::default();
    // SAFETY: `key` outlives the call that fills it in, and the strings outlive theirs.
    unsafe {
        PSGetPropertyKeyFromName(w!("System.Volume.BitLockerProtection"), &mut key)?;
        let item: IShellItem2 = SHCreateItemFromParsingName(&HSTRING::from(drive), None)?;
        item.GetInt32(&key)
    }
}

/// What the Explorer's numbers mean.
fn read(said: i32) -> Disk {
    match said {
        1 | 6 => Disk::Closed,
        3 => Disk::Closing,
        // Off, or being decrypted.
        2 | 4 => Disk::Open,
        // Paused, or waiting for somebody to sign in with an account that keeps the key.
        5 | 8 => Disk::Paused,
        _ => Disk::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_drive_of_this_computer_is_asked_about() {
        assert_eq!(
            drive_of(Path::new(r"C:\Users\mia\PM")).as_deref(),
            Some(r"C:\")
        );
        assert_eq!(drive_of(Path::new(r"\\?\D:\PM")).as_deref(), Some(r"D:\"));
        assert_eq!(drive_of(Path::new(r"\\nas\share\PM")), None);
        assert_eq!(drive_of(Path::new("PM")), None);
    }

    #[test]
    fn a_number_nobody_knows_is_never_called_encrypted() {
        assert_eq!(read(1), Disk::Closed);
        assert_eq!(read(2), Disk::Open);
        for said in [-1, 0, 7, 9, 100] {
            assert_eq!(read(said), Disk::Unknown);
        }
    }

    /// Whatever this computer has, the question itself works.
    #[test]
    fn this_computer_is_asked() {
        let dir = std::env::temp_dir();
        println!("BitLocker here: {:?}", of(&dir));
    }
}
