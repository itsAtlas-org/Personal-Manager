// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The small file beside PM's own record, for what has to be known before a store is open or after a crash:
//! whether recording is on and what of, the run that is going on, and where it panicked. A run that closes takes itself out,
//! so one that is still there at the next start stopped some other way. It isn't encrypted, so it holds times,
//! PM's version, the system's kind and places in PM's code, and never what an error said.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;

pub(crate) const FILENAME: &str = "own-record.json";
pub(super) const PANICS_MOST: usize = 20;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct File {
    /// A random name for this installation ([`super::install`]).
    pub install: String,
    pub off: bool,
    /// Whether PM may record what the person does in it. `None` until they were asked.
    pub actions: Option<bool>,
    /// Whether what the person asks the assistant is logged.
    pub asked: bool,
    pub run: Option<Run>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Run {
    pub token: String,
    pub began: i64,
    pub version: String,
    pub system: String,
    pub panics: Vec<Panic>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Panic {
    pub at: i64,
    pub place: String,
}

impl File {
    /// The first one on this computer.
    pub fn first() -> Self {
        File {
            install: uuid::Uuid::new_v4().simple().to_string(),
            ..File::default()
        }
    }
}

impl Run {
    pub fn new(began: i64, version: &str, system: String) -> Self {
        Run {
            token: uuid::Uuid::new_v4().simple().to_string(),
            began,
            version: version.to_owned(),
            system,
            panics: Vec::new(),
        }
    }
}

/// `None` for one that isn't there or can't be read, which is as good as none.
pub(super) fn read(dir: &Path) -> Option<File> {
    let text = std::fs::read_to_string(dir.join(FILENAME)).ok()?;
    let file: File = serde_json::from_str(&text).ok()?;
    (!file.install.is_empty()).then_some(file)
}

pub(super) fn save(dir: &Path, file: &File) -> Result<()> {
    let text = serde_json::to_vec_pretty(file).map_err(std::io::Error::from)?;
    // Beside it and then in its place: a crash halfway leaves the one that was there.
    let beside = dir.join("own-record.json.new");
    std::fs::write(&beside, text)?;
    std::fs::rename(&beside, dir.join(FILENAME))?;
    Ok(())
}

pub(super) fn write(dir: &Path, file: &File) {
    if crate::paths::data_dir_is_purged() {
        return;
    }
    if let Err(e) = save(dir, file) {
        std::eprintln!("own record: its small file wasn't written ({e})");
    }
}
