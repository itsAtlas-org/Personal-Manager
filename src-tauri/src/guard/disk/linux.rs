// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! On Linux: which block device the folder is on, and whether dm-crypt (LUKS and its like) lies anywhere
//! under it. The kernel says both to everybody, in `/proc/self/mountinfo` and `/sys/dev/block`.

use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use super::Disk;

/// How many layers (a volume on a RAID on a partition) are looked through.
const DEEPEST: usize = 16;

pub(super) fn of(path: &Path) -> Disk {
    let Ok(path) = path.canonicalize() else {
        return Disk::Unknown;
    };
    if folder_is_encrypted(&path) {
        return Disk::Closed;
    }
    let Some(mount) = std::fs::read_to_string("/proc/self/mountinfo")
        .ok()
        .and_then(|text| mount_of(&text, &path))
    else {
        return Disk::Unknown;
    };
    if encrypts_its_files(&mount.kind) {
        return Disk::Closed;
    }
    let Some(device) = mount.device() else {
        return Disk::Unknown;
    };
    below(
        &Path::new("/sys/dev/block").join(format!("{}:{}", device.0, device.1)),
        0,
    )
}

/// Encrypted by the file system itself, folder by folder (fscrypt on ext4 and F2FS).
fn folder_is_encrypted(path: &Path) -> bool {
    let Ok(name) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: all zeroes is a valid `statx`, which the call fills in; `name` ends with a zero.
    let mut seen: libc::statx = unsafe { std::mem::zeroed() };
    let done = unsafe {
        libc::statx(
            libc::AT_FDCWD,
            name.as_ptr(),
            0,
            libc::STATX_BASIC_STATS,
            &mut seen,
        )
    };
    done == 0 && seen.stx_attributes & (libc::STATX_ATTR_ENCRYPTED as u64) != 0
}

/// File systems that keep their files encrypted on another one.
fn encrypts_its_files(kind: &str) -> bool {
    matches!(
        kind,
        "ecryptfs" | "fuse.gocryptfs" | "fuse.cryfs" | "fuse.encfs" | "fuse.securefs"
    )
}

#[derive(Debug, PartialEq, Eq)]
struct Mount {
    number: (u32, u32),
    kind: String,
    source: String,
}

impl Mount {
    /// The block device under it. Btrfs gives a number of its own, so there it comes from the device's name.
    fn device(&self) -> Option<(u32, u32)> {
        if self.number.0 != 0 {
            return Some(self.number);
        }
        if !self.source.starts_with("/dev/") {
            return None;
        }
        let number = std::fs::metadata(&self.source).ok()?.rdev();
        (number != 0).then(|| (libc::major(number), libc::minor(number)))
    }
}

/// The mount `path` is in: the longest mount point over it, and the newest of those.
fn mount_of(mountinfo: &str, path: &Path) -> Option<Mount> {
    let mut best: Option<(usize, Mount)> = None;
    for line in mountinfo.lines() {
        // "36 35 98:0 /root /mnt/point rw,noatime master:1 - ext4 /dev/root rw,errors=continue"
        let Some((left, right)) = line.split_once(" - ") else {
            continue;
        };
        let left: Vec<&str> = left.split(' ').collect();
        let right: Vec<&str> = right.split(' ').collect();
        let (Some(number), Some(point), Some(kind), Some(source)) =
            (left.get(2), left.get(4), right.first(), right.get(1))
        else {
            continue;
        };
        let point = PathBuf::from(unescaped(point));
        let Some(number) = number
            .split_once(':')
            .and_then(|(a, b)| Some((a.parse().ok()?, b.parse().ok()?)))
        else {
            continue;
        };
        let depth = point.components().count();
        if path.starts_with(&point) && best.as_ref().is_none_or(|(most, _)| depth >= *most) {
            best = Some((
                depth,
                Mount {
                    number,
                    kind: (*kind).to_owned(),
                    source: unescaped(source),
                },
            ));
        }
    }
    best.map(|(_, mount)| mount)
}

/// The kernel writes a space, a tab, a line end and a backslash as `\040` and so on.
fn unescaped(text: &str) -> String {
    text.replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}

/// Whether what this device is made of is encrypted. `device` is its folder in `/sys`.
fn below(device: &Path, depth: usize) -> Disk {
    let Ok(device) = device.canonicalize() else {
        return Disk::Unknown;
    };
    if depth > DEEPEST || device.join("loop").is_dir() {
        return Disk::Unknown;
    }
    if let Ok(uuid) = std::fs::read_to_string(device.join("dm/uuid")) {
        if is_crypt(&uuid) {
            return Disk::Closed;
        }
    }
    // A part of a disk has nothing below it of its own, but the disk it is on can (a partition on a RAID).
    if device.join("partition").exists() {
        return device
            .parent()
            .map_or(Disk::Unknown, |whole| below(whole, depth + 1));
    }
    let Ok(entries) = std::fs::read_dir(device.join("slaves")) else {
        return Disk::Open;
    };
    let found: Vec<Disk> = entries
        .flatten()
        .map(|entry| below(&entry.path(), depth + 1))
        .collect();
    // One open disk among several is enough to read what lies on it.
    if found.is_empty() || found.contains(&Disk::Open) {
        Disk::Open
    } else if found.iter().all(|disk| *disk == Disk::Closed) {
        Disk::Closed
    } else {
        Disk::Unknown
    }
}

/// cryptsetup names what it opens. Its helpers for checking data (`VERITY`, `INTEGRITY`, `SUBDEV`) encrypt
/// nothing.
fn is_crypt(uuid: &str) -> bool {
    [
        "LUKS1", "LUKS2", "PLAIN", "TCRYPT", "BITLK", "FVAULT2", "LOOPAES",
    ]
    .iter()
    .any(|kind| {
        uuid.strip_prefix("CRYPT-")
            .and_then(|rest| rest.strip_prefix(kind))
            .is_some_and(|rest| rest.trim_end().is_empty() || rest.starts_with('-'))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const MOUNTS: &str = "\
22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw
30 22 0:40 /@home /home rw,relatime shared:5 - btrfs /dev/mapper/home rw,subvol=/@home
31 30 0:51 / /home/mia/My\\040Vault rw - fuse.gocryptfs /home/mia/.closed rw
32 22 0:60 / /mnt/nas rw - nfs4 nas:/share rw
33 22 8:17 / /mnt/stick rw - ext4 /dev/sdb1 rw
34 22 253:3 / /mnt/stick rw - ext4 /dev/mapper/stick rw
broken line";

    #[test]
    fn the_folder_belongs_to_the_nearest_mount_and_the_newest_there() {
        let at = |path: &str| mount_of(MOUNTS, Path::new(path)).unwrap();
        assert_eq!(at("/var/lib/pm").number, (259, 2));
        assert_eq!(at("/home/mia/PM").source, "/dev/mapper/home");
        assert_eq!(at("/homework").number, (259, 2), "/home isn't over it");
        assert!(encrypts_its_files(&at("/home/mia/My Vault/PM").kind));
        assert_eq!(at("/mnt/stick/PM").number, (253, 3));
        assert_eq!(at("/mnt/nas/PM").device(), None, "another computer's disk");
        assert_eq!(mount_of("", Path::new("/")), None);
    }

    /// Something like `/sys`, where a device's folder points at those it is made of.
    struct Sys(tempfile::TempDir);

    impl Sys {
        fn new() -> Self {
            Self(tempfile::tempdir().unwrap())
        }
        fn at(&self, name: &str) -> PathBuf {
            self.0.path().join(name)
        }
        fn device(&self, name: &str, uuid: Option<&str>, on: &[&str]) {
            let here = self.at(name);
            std::fs::create_dir_all(here.join("slaves")).unwrap();
            if let Some(uuid) = uuid {
                std::fs::create_dir_all(here.join("dm")).unwrap();
                std::fs::write(here.join("dm/uuid"), format!("{uuid}\n")).unwrap();
            }
            for other in on {
                let name = other.rsplit('/').next().unwrap();
                std::os::unix::fs::symlink(self.at(other), here.join("slaves").join(name)).unwrap();
            }
        }
        fn partition(&self, name: &str) {
            std::fs::create_dir_all(self.at(name)).unwrap();
            std::fs::write(self.at(name).join("partition"), "1\n").unwrap();
        }
        fn says(&self, name: &str) -> Disk {
            below(&self.at(name), 0)
        }
    }

    #[test]
    fn encryption_is_found_through_what_lies_between() {
        let sys = Sys::new();
        sys.device("sda", None, &[]);
        sys.partition("sda/sda1");
        sys.device("crypt", Some("CRYPT-LUKS2-0123-root"), &["sda/sda1"]);
        sys.device("volume", Some("LVM-abcdef"), &["crypt"]);
        sys.device("plain-volume", Some("LVM-123456"), &["sda/sda1"]);
        assert_eq!(sys.says("sda/sda1"), Disk::Open);
        assert_eq!(sys.says("crypt"), Disk::Closed);
        assert_eq!(sys.says("volume"), Disk::Closed);
        assert_eq!(sys.says("plain-volume"), Disk::Open);

        // A partition on a RAID of encrypted disks.
        sys.device("sdb", None, &[]);
        sys.device("crypt-b", Some("CRYPT-LUKS1-4567-b"), &["sdb"]);
        sys.device("md0", None, &["crypt", "crypt-b"]);
        sys.partition("md0/md0p1");
        assert_eq!(sys.says("md0/md0p1"), Disk::Closed);
        // One of them isn't.
        sys.device("half", Some("LVM-999"), &["crypt", "sdb"]);
        assert_eq!(sys.says("half"), Disk::Open);
    }

    #[test]
    fn what_isnt_clear_is_never_called_encrypted() {
        let sys = Sys::new();
        assert_eq!(sys.says("gone"), Disk::Unknown);
        sys.device("loop0", None, &[]);
        std::fs::create_dir_all(sys.at("loop0/loop")).unwrap();
        assert_eq!(sys.says("loop0"), Disk::Unknown);
        sys.device("sda", None, &[]);
        sys.device("crypt", Some("CRYPT-LUKS2-0123-root"), &["sda"]);
        sys.device("mixed", Some("LVM-1"), &["crypt", "loop0"]);
        assert_eq!(sys.says("mixed"), Disk::Unknown);
        for helper in [
            "CRYPT-VERITY-1-usr",
            "CRYPT-INTEGRITY-x",
            "CRYPT-SUBDEV-1",
            "LVM-CRYPT-LUKS2-",
        ] {
            assert!(!is_crypt(helper), "{helper}");
        }
        assert!(is_crypt("CRYPT-PLAIN-swap\n"));
    }

    /// Whatever this computer has: an answer, and the same one twice.
    #[test]
    fn this_computer_gets_an_answer() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(of(dir.path()), of(dir.path()));
        assert_eq!(of(Path::new("/no/such/folder")), Disk::Unknown);
    }
}
