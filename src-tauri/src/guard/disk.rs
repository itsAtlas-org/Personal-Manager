// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether the disk that holds the vault is encrypted, as far as the system says it to somebody who isn't an
//! administrator. Everything that isn't clear is [`Disk::Unknown`]: a wrong "encrypted" would be worse than
//! none.

use std::path::Path;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
// Not every system tells all of them apart.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) enum Disk {
    /// Encrypted.
    Closed,
    /// The system is encrypting it now.
    Closing,
    /// Encrypted, and its key lies open beside it (BitLocker paused, or not finished).
    Paused,
    /// Not encrypted.
    Open,
    /// The system doesn't say.
    Unknown,
}

/// The disk `path` is on. It can take a moment: not on the main thread.
pub(crate) fn of(path: &Path) -> Disk {
    #[cfg(target_os = "linux")]
    return linux::of(path);
    #[cfg(target_os = "macos")]
    return macos::of(path);
    #[cfg(windows)]
    return windows::of(path);
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        let _ = path;
        Disk::Unknown
    }
}
