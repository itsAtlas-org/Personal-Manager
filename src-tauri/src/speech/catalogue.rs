// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The speech models PM can download (`src-tauri/speech_models.json`, written by hand and checked by
//! `just model-licences`), and which of their files are on this computer.
//!
//! A model that is here is a folder `runtime/voice/models/<id>` with every file and a marker that
//! names the revision. The marker comes last, once each file had the pinned size and SHA-256, so a
//! folder without it isn't a model. What of it has come so far is in `.part-<id>` beside it.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use crate::vault::once_it_is_free;

static CATALOGUE: LazyLock<Catalogue> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../speech_models.json"))
        .expect("bundled speech_models.json is valid")
});

/// The marker inside a finished model's folder.
const MARKER: &str = ".pm-model";

/// The language that leaves it to the model to tell which one it hears.
pub const AUTO: &str = "auto";

#[derive(Deserialize)]
struct Catalogue {
    /// Only for whoever reads the file: a change of its shape changes these types with it.
    #[allow(dead_code)]
    version: u32,
    models: Vec<Model>,
}

#[derive(Deserialize)]
pub struct Model {
    /// Also the name of its folder, so it never changes and other files get another one.
    pub id: String,
    pub name: String,
    pub maker: String,
    pub about: String,
    /// The Hugging Face repository the files come from, and the commit that pins them.
    pub repo: String,
    pub revision: String,
    /// The publisher's own page, where the licence was read.
    pub page: String,
    pub licence: Licence,
    pub memory_mb: u64,
    pub threads: u32,
    /// Whether it tells by itself which language it hears ([`AUTO`]).
    pub detects_language: bool,
    pub files: Vec<ModelFile>,
    pub sample: Sample,
    pub languages: Vec<Language>,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct Licence {
    pub name: String,
    pub url: String,
    pub open: bool,
    pub summary: String,
}

#[derive(Deserialize)]
pub struct ModelFile {
    /// Where it is in the repository and in the model's folder, with `/`.
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

/// The model's own recording, one of its `files`, and what is said in it.
#[derive(Deserialize)]
pub struct Sample {
    pub path: String,
    pub words: String,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct Language {
    pub code: String,
    pub name: String,
    /// The publisher lists it as working less well than the others.
    pub rough: bool,
}

/// How much of a model is on this computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OnDisk {
    Nothing,
    /// A download that ended early, and how many bytes of it are here.
    Part(u64),
    Whole,
}

pub fn models() -> &'static [Model] {
    &CATALOGUE.models
}

pub fn model(id: &str) -> Option<&'static Model> {
    models().iter().find(|m| m.id == id)
}

/// The model whoever has chosen none gets.
pub fn first() -> &'static Model {
    &models()[0]
}

impl Model {
    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.bytes).sum()
    }

    pub fn dir(&self, models: &Path) -> PathBuf {
        models.join(&self.id)
    }

    /// Where its files are put while they are coming.
    pub fn part_dir(&self, models: &Path) -> PathBuf {
        models.join(format!(".part-{}", self.id))
    }

    pub fn speaks(&self, language: &str) -> bool {
        (language == AUTO && self.detects_language)
            || self.languages.iter().any(|l| l.code == language)
    }

    /// Sizes only: the SHA-256 of every file was checked before the marker was written.
    pub fn on_disk(&self, models: &Path) -> OnDisk {
        let dir = self.dir(models);
        let whole = std::fs::read_to_string(dir.join(MARKER))
            .is_ok_and(|marked| marked.trim() == self.revision)
            && self
                .files
                .iter()
                .all(|f| size_of(&dir.join(&f.path)) == Some(f.bytes));
        if whole {
            return OnDisk::Whole;
        }
        let part = self.part_dir(models);
        let here = self
            .files
            .iter()
            .filter_map(|f| Some(size_of(&part.join(&f.path))?.min(f.bytes)))
            .sum();
        match here {
            0 => OnDisk::Nothing,
            bytes => OnDisk::Part(bytes),
        }
    }

    /// Every file has come and was checked: make it a model. An old folder of the same name (files
    /// went missing from it) makes way.
    pub fn finish(&self, models: &Path) -> std::io::Result<()> {
        let part = self.part_dir(models);
        std::fs::write(part.join(MARKER), &self.revision)?;
        let dir = self.dir(models);
        // On Windows a virus scanner may still have a file open that has just been written.
        match once_it_is_free(|| std::fs::remove_dir_all(&dir)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        // One this large it may read for some seconds.
        (0..4)
            .find_map(|_| once_it_is_free(|| std::fs::rename(&part, &dir)).ok())
            .map_or_else(|| std::fs::rename(&part, &dir), Ok)
    }
}

fn size_of(file: &Path) -> Option<u64> {
    std::fs::metadata(file)
        .ok()
        .filter(|m| m.is_file())
        .map(|m| m.len())
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A model of two small files whose bytes are known, for the tests of the download.
    pub fn small_model(files: &[(&str, &[u8])]) -> Model {
        use sha2::{Digest, Sha256};
        Model {
            id: "small-1".into(),
            name: "Small".into(),
            maker: "Test".into(),
            about: String::new(),
            repo: "some/repo".into(),
            revision: "abc123".into(),
            page: String::new(),
            licence: Licence {
                name: String::new(),
                url: String::new(),
                open: true,
                summary: String::new(),
            },
            memory_mb: 1,
            threads: 1,
            detects_language: true,
            files: files
                .iter()
                .map(|(path, bytes)| ModelFile {
                    path: (*path).into(),
                    bytes: bytes.len() as u64,
                    sha256: hex::encode(Sha256::digest(bytes)),
                })
                .collect(),
            sample: Sample {
                path: files[0].0.into(),
                words: "one two three".into(),
            },
            languages: vec![],
        }
    }

    #[test]
    fn every_listed_model_can_be_fetched_loaded_and_tried() {
        // The names the worker loads, as `MODEL_FILES` in pm_voice.py has them.
        let worker = include_str!("../../../sidecar/pm_voice.py");
        for m in models() {
            assert!(
                !m.id.starts_with('.')
                    && m.id
                        .chars()
                        .all(|c| matches!(c, 'a'..='z' | '0'..='9' | '.' | '-')),
                "{} is a folder name on every system",
                m.id
            );
            for f in &m.files {
                assert!(
                    f.path.split('/').all(|s| !matches!(s, "" | "." | ".."))
                        && !f.path.contains(['\\', ':']),
                    "{}",
                    f.path
                );
                if let Some(name) = f.path.strip_suffix(".onnx") {
                    assert!(worker.contains(&format!("\"{name}.onnx\"")), "{name}");
                }
            }
            assert!(m.files.iter().any(|f| f.path == m.sample.path));
            assert!(m.sample.words.split(' ').count() > 5);
            assert!(m.threads >= 1 && !m.languages.is_empty());
        }
        let ids: std::collections::BTreeSet<_> = models().iter().map(|m| &m.id).collect();
        assert_eq!(ids.len(), models().len());
    }

    #[test]
    fn a_language_is_one_the_model_lists() {
        let m = first();
        assert!(m.speaks(AUTO) && m.speaks("en-GB"));
        assert!(!m.speaks("tlh") && !m.speaks(""));
    }

    #[test]
    fn a_folder_is_a_model_only_when_it_is_marked_and_whole() {
        let m = small_model(&[("a.bin", b"aaaa"), ("sub/b.bin", b"bb")]);
        let tmp = tempfile::tempdir().unwrap();
        let models = tmp.path();
        assert_eq!(m.on_disk(models), OnDisk::Nothing);

        let part = m.part_dir(models);
        std::fs::create_dir_all(part.join("sub")).unwrap();
        std::fs::write(part.join("a.bin"), b"aa").unwrap();
        assert_eq!(m.on_disk(models), OnDisk::Part(2));

        std::fs::write(part.join("a.bin"), b"aaaa").unwrap();
        std::fs::write(part.join("sub/b.bin"), b"bb").unwrap();
        // Another file of an older try is in the way.
        std::fs::create_dir_all(m.dir(models)).unwrap();
        std::fs::write(m.dir(models).join("old"), b"old").unwrap();
        m.finish(models).unwrap();
        assert_eq!(m.on_disk(models), OnDisk::Whole);
        assert!(!part.exists() && !m.dir(models).join("old").exists());

        // A file cut short, and one of another revision.
        std::fs::write(m.dir(models).join("a.bin"), b"a").unwrap();
        assert_eq!(m.on_disk(models), OnDisk::Nothing);
        std::fs::write(m.dir(models).join("a.bin"), b"aaaa").unwrap();
        std::fs::write(m.dir(models).join(MARKER), "older").unwrap();
        assert_eq!(m.on_disk(models), OnDisk::Nothing);
    }
}
