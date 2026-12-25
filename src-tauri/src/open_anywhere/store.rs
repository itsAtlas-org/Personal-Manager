// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What was chosen for [opening PM from anywhere](super), in a small file of this computer's own.
//!
//! `data_dir/open-anywhere.json`, not the store: the key has to work before a vault with a passphrase is
//! open, and a key means nothing on another computer, so it is in no backup and in no shared vault.
//! Nothing in it is private. A file that is missing or can't be read is the switch being off.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

const FILE: &str = "open-anywhere.json";
const VERSION: u32 = 1;
/// Far more than PM ever writes; a bigger file isn't PM's.
const MAX_BYTES: u64 = 16 * 1024;

/// Where PM comes up when its window is on another desktop.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Go {
    /// Go to the desktop PM is on.
    #[default]
    There,
    /// Bring PM to the desktop in front.
    Here,
}

/// The choice, as the rest of PM uses it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Saved {
    pub enabled: bool,
    /// A word of [`super::Target`].
    pub target: String,
    pub go: Go,
    /// The recorded key (Windows and macOS; on Linux the desktop keeps it).
    pub accelerator: Option<String>,
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            enabled: false,
            target: "last".into(),
            go: Go::There,
            accelerator: None,
        }
    }
}

/// The file. A list of keys, though PM sets one: several with a target each can come without a new format.
#[derive(Serialize, Deserialize)]
struct File {
    v: u32,
    enabled: bool,
    go: Go,
    keys: Vec<Bound>,
}

#[derive(Serialize, Deserialize)]
struct Bound {
    target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    accelerator: Option<String>,
}

pub fn read(dir: &Path) -> Saved {
    let path = dir.join(FILE);
    if !std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES) {
        return Saved::default();
    }
    std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<File>(&bytes).ok())
        .filter(|file| file.v == VERSION)
        .and_then(|file| {
            let key = file.keys.into_iter().next()?;
            super::Target::from_word(&key.target)?;
            Some(Saved {
                enabled: file.enabled,
                target: key.target,
                go: file.go,
                accelerator: key.accelerator,
            })
        })
        .unwrap_or_default()
}

pub fn write(dir: &Path, saved: &Saved) -> Result<()> {
    let file = File {
        v: VERSION,
        enabled: saved.enabled,
        go: saved.go,
        keys: vec![Bound {
            target: saved.target.clone(),
            accelerator: saved.accelerator.clone(),
        }],
    };
    let bytes = serde_json::to_vec_pretty(&file)
        .map_err(|e| Error::Other(format!("encode the open-from-anywhere choice: {e}")))?;
    crate::vault::write_atomic(&dir.join(FILE), &bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_reads_back_and_anything_else_is_off() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()), Saved::default(), "no file");
        let saved = Saved {
            enabled: true,
            target: "calendar-window".into(),
            go: Go::Here,
            accelerator: Some("Super+Shift+F23".into()),
        };
        write(dir.path(), &saved).unwrap();
        assert_eq!(read(dir.path()), saved);
        for text in [
            "",
            "{}",
            r#"{"v":2,"enabled":true,"go":"here","keys":[{"target":"focus"}]}"#,
            r#"{"v":1,"enabled":true,"go":"here","keys":[]}"#,
            r#"{"v":1,"enabled":true,"go":"here","keys":[{"target":"/bin/sh"}]}"#,
        ] {
            std::fs::write(dir.path().join(FILE), text).unwrap();
            assert_eq!(read(dir.path()), Saved::default(), "{text}");
        }
        std::fs::write(dir.path().join(FILE), " ".repeat(20_000)).unwrap();
        assert_eq!(read(dir.path()), Saved::default(), "too big");
    }
}
