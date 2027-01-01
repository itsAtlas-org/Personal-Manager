// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Made-up files only.

use super::*;
use crate::health::store_testing::empty_store;

const WORDS: &str = "Cycle start time,Recovery score %\n2026-02-01,67\n";

struct Kept {
    dir: tempfile::TempDir,
    conn: Connection,
}

impl Kept {
    fn new() -> Self {
        let (dir, conn) = empty_store();
        Kept { dir, conn }
    }

    /// Keeps a file of that name with `text` in it.
    fn add(&self, name: &str, text: &str, kinds: &[SourceKind], now: i64) {
        let from = tempfile::tempdir().unwrap();
        let path = from.path().join(name);
        std::fs::write(&path, text).unwrap();
        keep(|| Ok(&self.conn), self.dir.path(), &path, kinds, now).unwrap();
        assert!(path.exists(), "the person's own stays");
    }

    fn listed(&self) -> Vec<String> {
        let all = list(&self.conn).unwrap();
        all.into_iter().map(|f| f.name).collect()
    }

    fn on_disk(&self) -> Vec<std::path::PathBuf> {
        let mut all = Vec::new();
        let Ok(stores) = std::fs::read_dir(self.dir.path().join(copies::FOLDER)) else {
            return all;
        };
        for store in stores.flatten() {
            let files = std::fs::read_dir(store.path()).unwrap();
            all.extend(files.flatten().map(|f| f.path()));
        }
        all
    }
}

#[test]
fn a_kept_file_is_unreadable_on_the_disk_and_whole_again_from_pm() {
    let kept = Kept::new();
    kept.add("whoop.csv", WORDS, &[SourceKind::Whoop], 7);
    let disk = kept.on_disk();
    assert_eq!(disk.len(), 1);
    let name = disk[0].file_name().unwrap().to_string_lossy().into_owned();
    assert!(!name.contains("whoop"));
    let raw = std::fs::read(&disk[0]).unwrap();
    assert!(!String::from_utf8_lossy(&raw).contains("Recovery"));

    let all = list(&kept.conn).unwrap();
    assert_eq!((all[0].kept_at, all[0].size), (7, WORDS.len() as i64));
    assert_eq!(all[0].kinds, [SourceKind::Whoop]);
    let (name, bytes) = read(|| Ok(&kept.conn), kept.dir.path(), &all[0].id).unwrap();
    assert_eq!(
        (name.as_str(), bytes.as_slice()),
        ("whoop.csv", WORDS.as_bytes())
    );
    let out = kept.dir.path().join("saved.csv");
    save_as(|| Ok(&kept.conn), kept.dir.path(), &all[0].id, &out).unwrap();
    assert_eq!(std::fs::read_to_string(out).unwrap(), WORDS);
}

#[test]
fn the_same_file_is_kept_once() {
    let kept = Kept::new();
    kept.add("a.csv", WORDS, &[SourceKind::Whoop], 1);
    kept.add("a (1).csv", WORDS, &[SourceKind::Whoop], 2);
    assert_eq!(kept.listed(), ["a.csv"]);
    assert_eq!(kept.on_disk().len(), 1);
}

#[test]
fn a_deleted_one_and_a_removed_service_s_are_gone_from_the_disk() {
    let kept = Kept::new();
    kept.add("whoop.csv", "1", &[SourceKind::Whoop], 1);
    kept.add("both.zip", "2", &[SourceKind::Strava, SourceKind::Whoop], 2);
    kept.add("strava.zip", "3", &[SourceKind::Strava], 3);
    kept.add("old.zip", "4", &[SourceKind::Strava], 0);
    let old = list(&kept.conn).unwrap().pop().unwrap();
    forget(&kept.conn, kept.dir.path(), &old.id).unwrap();
    assert_eq!(kept.listed(), ["strava.zip", "both.zip", "whoop.csv"]);
    forget_all_of(&kept.conn, kept.dir.path(), SourceKind::Whoop).unwrap();
    assert_eq!(kept.listed(), ["strava.zip"]);
    assert_eq!(kept.on_disk().len(), 1);
    assert!(read(|| Ok(&kept.conn), kept.dir.path(), &old.id).is_err());
}

/// The sweep of the copies of cloud files runs over the same folder.
#[test]
fn the_sweep_of_the_copies_leaves_them() {
    let kept = Kept::new();
    kept.add("whoop.csv", WORDS, &[SourceKind::Whoop], 1);
    copies::sweep(&kept.conn, kept.dir.path(), chrono::Utc::now()).unwrap();
    assert_eq!(kept.on_disk().len(), 1);
}
