// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the person chose about the map, in a small file of this computer's own.
//!
//! `data_dir/map.json`, not the store: a restored backup, a shared vault or a copied database must never
//! switch streaming on where nobody chose it. A file that is missing, can't be read or isn't what PM
//! writes is the switch being off, and a later PM's file with something in it this one doesn't know is
//! off too.

use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::mods::mcp::device::write_private;

pub const FILE: &str = "map.json";
const VERSION: u32 = 1;
/// Far more than PM writes; a bigger file isn't PM's.
const MAX_BYTES: u64 = 256 * 1024;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Choices {
    /// PM may fetch the map as it is looked at.
    pub streaming: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    v: u32,
    streaming: bool,
}

pub fn read(dir: &Path) -> Choices {
    let mut bytes = Vec::new();
    let read = File::open(dir.join(FILE))
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .is_ok_and(|n| n as u64 <= MAX_BYTES);
    Some(())
        .filter(|()| read)
        .and_then(|()| serde_json::from_slice::<Record>(&bytes).ok())
        .filter(|record| record.v == VERSION)
        .map(|record| Choices {
            streaming: record.streaming,
        })
        .unwrap_or_default()
}

pub fn write(dir: &Path, choices: &Choices) -> io::Result<()> {
    let record = Record {
        v: VERSION,
        streaming: choices.streaming,
    };
    let text = serde_json::to_vec(&record).map_err(io::Error::other)?;
    write_private(&dir.join(FILE), &text)
}

/// Write down that the switch is off. On a disk too full to write that, the file that says it is on goes
/// instead, which comes to the same.
pub fn turn_off(dir: &Path) -> io::Result<()> {
    off_by(dir, |dir| write(dir, &Choices { streaming: false }))
}

fn off_by(dir: &Path, write: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
    write(dir).or_else(|_| forget(dir))
}

/// Delete the file, which is the switch being off.
pub fn forget(dir: &Path) -> io::Result<()> {
    match std::fs::remove_file(dir.join(FILE)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_reads_back_and_anything_else_is_off() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!read(dir.path()).streaming, "no file");
        write(dir.path(), &Choices { streaming: true }).unwrap();
        assert!(read(dir.path()).streaming);
        for text in [
            "",
            "{}",
            "true",
            r#"{"v":2,"streaming":true}"#,
            r#"{"v":1,"streaming":"yes"}"#,
            r#"{"v":1,"streaming":true,"later":[]}"#,
        ] {
            std::fs::write(dir.path().join(FILE), text).unwrap();
            assert!(!read(dir.path()).streaming, "{text}");
        }
        let mut long = br#"{"v":1,"streaming":true}"#.to_vec();
        long.resize(MAX_BYTES as usize + 1, b' ');
        std::fs::write(dir.path().join(FILE), &long).unwrap();
        assert!(!read(dir.path()).streaming, "too big");
        long.truncate(MAX_BYTES as usize);
        std::fs::write(dir.path().join(FILE), &long).unwrap();
        assert!(
            read(dir.path()).streaming,
            "the spaces alone don't refuse it"
        );
    }

    #[test]
    fn an_off_that_cant_be_written_is_the_file_gone_and_only_fails_when_it_stays() {
        let dir = tempfile::tempdir().unwrap();
        let full = |_: &Path| Err(io::Error::from(io::ErrorKind::StorageFull));
        write(dir.path(), &Choices { streaming: true }).unwrap();
        off_by(dir.path(), full).unwrap();
        assert!(!dir.path().join(FILE).exists());
        assert!(!read(dir.path()).streaming);
        off_by(dir.path(), full).unwrap();
        write(dir.path(), &Choices { streaming: true }).unwrap();
        turn_off(dir.path()).unwrap();
        assert!(dir.path().join(FILE).exists(), "written where it can be");
        assert!(!read(dir.path()).streaming);
        // Something no file can be written over, and that isn't deleted as one.
        std::fs::remove_file(dir.path().join(FILE)).unwrap();
        std::fs::create_dir(dir.path().join(FILE)).unwrap();
        assert!(turn_off(dir.path()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn only_this_user_can_read_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), &Choices { streaming: true }).unwrap();
        let mode = std::fs::metadata(dir.path().join(FILE)).unwrap();
        assert_eq!(mode.permissions().mode() & 0o777, 0o600);
    }
}
