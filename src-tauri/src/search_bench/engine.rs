// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's real document engine for the bench, with a memory: what a model answered once is read from a file
//! the next time, so a change to the search itself is measured in seconds and not in an hour. A model, a
//! library or the engine's own code that changed is asked again.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::sidecar::{SidecarManager, SidecarPaths};

/// How many texts go to the engine at once, so that a run that is stopped keeps what it had.
const AT_ONCE: usize = 64;

pub(super) struct Engine {
    real: SidecarManager,
    answers: Connection,
    /// Of the engine's code and its libraries.
    version: Vec<u8>,
    /// Ask the models whatever is remembered, for a time that means something.
    asks_again: Arc<AtomicBool>,
}

impl Engine {
    /// The engine in `folder`, which is set up there first. Its models are downloaded when they are needed.
    pub(super) fn in_folder(folder: &Path, asks_again: Arc<AtomicBool>) -> Self {
        let source_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sidecar");
        let source_dir = source_dir.canonicalize().unwrap();
        let mut version = Sha256::new();
        for file in ["pm_sidecar.py", "requirements.lock"] {
            version.update(std::fs::read(source_dir.join(file)).unwrap());
        }
        let real = SidecarManager::new(SidecarPaths {
            source_dir,
            venv_dir: folder.join("runtime").join("venv"),
        });
        real.ensure_installed().unwrap();
        let answers = Connection::open(folder.join("answers.sqlite")).unwrap();
        let table = "CREATE TABLE IF NOT EXISTS answers (asked BLOB PRIMARY KEY, answer TEXT) WITHOUT ROWID";
        answers.execute_batch(table).unwrap();
        Self {
            real,
            answers,
            version: version.finalize().to_vec(),
            asks_again,
        }
    }

    /// Answers as the engine does, one remembered answer for each text.
    pub(super) fn answer(&mut self, method: &str, params: &Value) -> Value {
        let (of, gives) = match method {
            "embed" => ("texts", "vectors"),
            "count_tokens" => ("texts", "counts"),
            "rerank" => ("passages", "scores"),
            _ => return self.real.call(method, params.clone()).unwrap(),
        };
        let texts = params[of].as_array().unwrap();
        // Everything about the request but the texts themselves, and how many go at a time.
        let mut about = params.clone();
        let fields = about.as_object_mut().unwrap();
        fields.remove(of);
        fields.remove("batch_size");
        let about = about.to_string();
        let keys: Vec<Vec<u8>> = texts
            .iter()
            .map(|text| {
                let mut key = Sha256::new();
                let parts = [method, &about, text.as_str().unwrap()];
                key.update(&self.version);
                for part in parts {
                    key.update(part.len().to_le_bytes());
                    key.update(part);
                }
                key.finalize().to_vec()
            })
            .collect();
        let mut answers: Vec<Option<String>> = match self.asks_again.load(Ordering::Relaxed) {
            true => vec![None; keys.len()],
            false => keys.iter().map(|key| self.remembered(key)).collect(),
        };
        let missing: Vec<usize> = (0..keys.len()).filter(|&i| answers[i].is_none()).collect();
        for some in missing.chunks(AT_ONCE) {
            let mut request = params.clone();
            request[of] = some.iter().map(|&i| texts[i].clone()).collect();
            let reply = self.real.call(method, request).unwrap();
            let given = reply[gives].as_array().unwrap();
            assert_eq!(given.len(), some.len(), "{method}");
            let tx = self.answers.transaction().unwrap();
            for (&i, answer) in some.iter().zip(given) {
                let answer = answer.to_string();
                let keep = "INSERT OR REPLACE INTO answers VALUES (?1, ?2)";
                tx.execute(keep, params![keys[i], answer]).unwrap();
                answers[i] = Some(answer);
            }
            tx.commit().unwrap();
        }
        let answers = answers.into_iter().flatten();
        let answers: Vec<Value> = answers.map(|a| serde_json::from_str(&a).unwrap()).collect();
        json!({ gives: answers })
    }

    fn remembered(&self, key: &[u8]) -> Option<String> {
        let sql = "SELECT answer FROM answers WHERE asked = ?1";
        let mut find = self.answers.prepare_cached(sql).unwrap();
        find.query_row([key], |r| r.get(0)).optional().unwrap()
    }
}

/// The memory of everything this process started, in bytes: the engine with the models it has loaded.
pub(super) fn memory() -> u64 {
    use sysinfo::{get_current_pid, ProcessesToUpdate, System};
    let mut system = System::new().unwrap();
    system.refresh_processes(ProcessesToUpdate::All, true);
    let mut ours = vec![get_current_pid().unwrap()];
    let mut total = 0;
    while let Some(parent) = ours.pop() {
        for (id, process) in system.processes() {
            // On Linux a thread is listed like a process, with the memory of the whole.
            if process.parent() == Some(parent) && process.thread_kind().is_none() {
                total += process.memory();
                ours.push(*id);
            }
        }
    }
    total
}

/// What each model takes on the disk, by the name of its folder.
pub(super) fn downloads(folder: &Path) -> Vec<(String, u64)> {
    fn size(path: &Path) -> u64 {
        let Ok(about) = path.symlink_metadata() else {
            return 0;
        };
        // A hub's folder has each file once, and links to it.
        match about.is_dir() {
            true => below(path).iter().map(|p| size(p)).sum(),
            false if about.is_symlink() => 0,
            false => about.len(),
        }
    }
    fn below(path: &Path) -> Vec<PathBuf> {
        let entries = std::fs::read_dir(path).into_iter().flatten().flatten();
        entries.map(|e| e.path()).collect()
    }
    let models = folder.join("runtime").join("models");
    let mut found = Vec::new();
    for hub in below(&models) {
        for model in below(&hub) {
            let name = model.file_name().unwrap().to_string_lossy().into_owned();
            if name.starts_with("models--") {
                found.push((name, size(&model)));
            }
        }
    }
    found.sort();
    found
}
