// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which folder the backups of a vault go to, in a small file of this computer's own:
//! `data_dir/backup-folder.json`, `{"v":1,"vaults":{"<vault id>":{"folder":"…","id":"…","enabled":true}}}`,
//! where `id` is the one PM left in the folder (`folder::MARK`). Beside them stands what PM remembers of that
//! folder: when a backup last reached it, and what is said of one that didn't (`missed::OfFolder`). It is
//! written down only while the folder is still the one it is about ([`update`]).
//!
//! Not in the store: a path means something else on another computer, or nothing, and a restored backup, a
//! shared vault or a copied database must never have PM write there, or think that a backup is there. A vault
//! that isn't in the file has no folder. A file that can't be read, or isn't what PM writes, is no folder for any; an entry that isn't sound
//! is left out alone, and what a later PM wrote beside what this one knows is passed over.
//!
//! **What couldn't be read isn't lost**: it says where somebody's backups are. So it is put aside before
//! another file is written in its place, and the page says that PM couldn't read it.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::folder::{is_mark_id, Place};
use super::missed::{Moment, OfFolder};
use crate::mods::mcp::device::write_private;

const FILE: &str = "backup-folder.json";
/// One PM couldn't read, put aside: this, a number and `.json`. Never read again by PM.
const UNREAD: &str = "backup-folder-unread-";
const VERSION: u32 = 1;
/// Far more than PM writes; a bigger file isn't PM's.
const MAX_BYTES: u64 = 1 << 20;

/// One change at a time, since each writes the whole file.
static CHANGING: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    pub folder: PathBuf,
    /// The one in PM's own file there.
    pub id: String,
    /// Whether automatic backups go there.
    pub enabled: bool,
    /// When a backup last reached it.
    #[serde(default)]
    pub last_backup_at: Option<Moment>,
    /// What is said of the backups that didn't.
    #[serde(default)]
    pub missed: OfFolder,
}

impl Choice {
    pub fn place(&self) -> Place {
        Place {
            folder: self.folder.clone(),
            id: self.id.clone(),
        }
    }

    fn is_at(&self, place: &Place) -> bool {
        self.folder == place.folder && self.id == place.id
    }
}

#[derive(Default)]
pub struct Choices {
    vaults: BTreeMap<String, Choice>,
    /// There is a file, and it, or a vault in it, couldn't be read.
    pub unread: bool,
}

impl Choices {
    pub fn of(&self, vault_id: &str) -> Option<&Choice> {
        self.vaults.get(vault_id)
    }

    /// Where automatic backups of this vault go.
    pub fn in_use(&self, vault_id: &str) -> Option<&Choice> {
        self.of(vault_id).filter(|choice| choice.enabled)
    }
}

#[derive(Serialize, Deserialize)]
struct Record<C> {
    v: u32,
    vaults: BTreeMap<String, C>,
}

fn read_file(path: &Path) -> Option<Choices> {
    let mut bytes = Vec::new();
    let read = File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .is_ok_and(|n| n as u64 <= MAX_BYTES);
    let record = Some(())
        .filter(|()| read)
        .and_then(|()| serde_json::from_slice::<Record<Value>>(&bytes).ok())
        .filter(|record| record.v == VERSION)?;
    let listed = record.vaults.len();
    let vaults: BTreeMap<_, _> = record
        .vaults
        .into_iter()
        .filter_map(|(id, choice)| Some((id, serde_json::from_value::<Choice>(choice).ok()?)))
        // A path of another system, or a part of one, would be looked for wherever PM was started.
        .filter(|(_, choice)| choice.folder.is_absolute() && is_mark_id(&choice.id))
        .collect();
    Some(Choices {
        unread: vaults.len() < listed,
        vaults,
    })
}

pub fn read(dir: &Path) -> Choices {
    let file = dir.join(FILE);
    // A file that can't even be looked for isn't known to be missing.
    if file.try_exists().is_ok_and(|there| !there) {
        return Choices::default();
    }
    read_file(&file).unwrap_or(Choices {
        unread: true,
        ..Choices::default()
    })
}

/// The folder at `place` is the one for this vault's backups from now on. Chosen again, it keeps what is known
/// of it; another one has had no backup. Returns the one before, if that was another.
pub fn choose(dir: &Path, vault_id: &str, place: Place) -> io::Result<Option<Choice>> {
    let before = change(dir, vault_id, |before| {
        let again = before.filter(|before| before.is_at(&place));
        let choice = again.unwrap_or_else(|| Choice {
            folder: place.folder.clone(),
            id: place.id.clone(),
            enabled: true,
            last_backup_at: None,
            missed: OfFolder::default(),
        });
        Some(Choice {
            enabled: true,
            ..choice
        })
    })?;
    Ok(before.filter(|before| !before.is_at(&place)))
}

/// Change what is written down of the folder at `place`, if that is still this vault's.
pub fn update(
    dir: &Path,
    vault_id: &str,
    place: &Place,
    with: impl FnOnce(&mut Choice),
) -> io::Result<()> {
    change(dir, vault_id, |mut now| {
        now.as_mut().filter(|now| now.is_at(place)).map(with);
        now
    })
    .map(drop)
}

/// This vault has no folder any more. Returns the one it had.
pub fn stop(dir: &Path, vault_id: &str) -> io::Result<Option<Choice>> {
    change(dir, vault_id, |_| None)
}

/// Write down what `to` makes of the choice of one vault. Nothing is changed when that fails. Returns what it
/// was.
fn change(
    dir: &Path,
    vault_id: &str,
    to: impl FnOnce(Option<Choice>) -> Option<Choice>,
) -> io::Result<Option<Choice>> {
    let _one = CHANGING.lock().unwrap_or_else(PoisonError::into_inner);
    let mut now = read(dir);
    let before = now.of(vault_id).cloned();
    let choice = to(before.clone());
    if before == choice {
        return Ok(before);
    }
    if now.unread {
        put_aside(dir)?;
    }
    match choice {
        Some(choice) => now.vaults.insert(vault_id.to_owned(), choice),
        None => now.vaults.remove(vault_id),
    };
    let record = Record {
        v: VERSION,
        vaults: now.vaults,
    };
    let text = serde_json::to_vec(&record).map_err(io::Error::other)?;
    write_private(&dir.join(FILE), &text)?;
    Ok(before)
}

#[cfg(test)]
pub fn set(dir: &Path, vault_id: &str, choice: Option<Choice>) -> io::Result<()> {
    change(dir, vault_id, |_| choice).map(drop)
}

/// Give the file another name as well, where no write goes. It keeps its own until a write takes that.
fn put_aside(dir: &Path) -> io::Result<()> {
    let file = dir.join(FILE);
    let aside = free_name(dir)?;
    // A second name needs no room on the disk. Not every disk has them.
    std::fs::hard_link(&file, &aside)
        .or_else(|_| std::fs::copy(&file, &aside).map(drop))
        .inspect_err(|_| drop(std::fs::remove_file(&aside)))
}

fn free_name(dir: &Path) -> io::Result<PathBuf> {
    for n in 1..1_000 {
        let path = dir.join(format!("{UNREAD}{n}.json"));
        if !path.try_exists()? {
            return Ok(path);
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

fn all_aside(dir: &Path) -> Vec<PathBuf> {
    let is_one = |name: &str| {
        name.strip_prefix(UNREAD)
            .and_then(|rest| rest.strip_suffix(".json"))
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    };
    let there = std::fs::read_dir(dir).into_iter().flatten().flatten();
    there
        .filter(|entry| entry.file_name().to_str().is_some_and(is_one))
        .map(|entry| entry.path())
        .collect()
}

/// What the person's "delete all of it" leaves to tell them of. The backups stay where they are.
#[derive(Default)]
pub struct Left {
    /// The folders backups went to.
    pub folders: Vec<PathBuf>,
    /// PM couldn't read all of what it had written down, so there may be others.
    pub unread: bool,
    /// Files of PM's own that couldn't be deleted. They say where the folders are.
    pub stay: Vec<PathBuf>,
}

/// Forget every vault's folder, the files put aside included. Looks at none of the folders.
pub fn forget(dir: &Path) -> Left {
    let _one = CHANGING.lock().unwrap_or_else(PoisonError::into_inner);
    let Choices { vaults, unread } = read(dir);
    let mut folders: Vec<_> = vaults.into_values().map(|choice| choice.folder).collect();
    folders.sort();
    folders.dedup();
    let aside = all_aside(dir);
    let unread = unread || !aside.is_empty();
    let stay = std::iter::once(dir.join(FILE))
        .chain(aside)
        .filter(|file| {
            std::fs::remove_file(file).is_err_and(|e| e.kind() != io::ErrorKind::NotFound)
        })
        .collect();
    Left {
        folders,
        unread,
        stay,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123456789abcdef0123456789abcdef";

    fn choice(folder: &Path, enabled: bool) -> Choice {
        Choice {
            folder: folder.to_owned(),
            id: ID.into(),
            enabled,
            last_backup_at: None,
            missed: OfFolder::default(),
        }
    }

    #[test]
    fn each_vault_has_its_own_folder_and_the_others_have_none() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (dir.path().join("a"), dir.path().join("b"));
        assert!(read(dir.path()).of("one").is_none() && !read(dir.path()).unread);
        set(dir.path(), "one", Some(choice(&a, true))).unwrap();
        set(dir.path(), "two", Some(choice(&b, false))).unwrap();
        let now = read(dir.path());
        assert_eq!(now.of("one"), Some(&choice(&a, true)));
        assert_eq!(now.in_use("one"), Some(&choice(&a, true)));
        assert_eq!(now.of("two"), Some(&choice(&b, false)));
        assert_eq!(now.in_use("two"), None, "chosen, and switched off");
        assert!(now.of("a restored one").is_none());
        set(dir.path(), "one", None).unwrap();
        let now = read(dir.path());
        assert!(now.of("one").is_none() && now.of("two").is_some());
    }

    #[test]
    fn whatever_isnt_what_pm_writes_is_no_folder() {
        let dir = tempfile::tempdir().unwrap();
        let folder = serde_json::to_string(&dir.path().join("a")).unwrap();
        let file = dir.path().join(FILE);
        for text in [
            String::new(),
            "[]".into(),
            r#"{"v":1}"#.into(),
            r#"{"v":1,"vaults":[]}"#.into(),
            format!(
                r#"{{"v":2,"vaults":{{"one":{{"folder":{folder},"id":"{ID}","enabled":true}}}}}}"#
            ),
            format!(
                r#"{{"v":1,"vaults":{{"one":{{"folder":{folder},"id":"{ID}","enabled":"yes"}}}}}}"#
            ),
            format!(r#"{{"v":1,"vaults":{{"one":{{"folder":{folder},"id":"{ID}"}}}}}}"#),
            format!(
                r#"{{"v":1,"vaults":{{"one":{{"folder":"backups","id":"{ID}","enabled":true}}}}}}"#
            ),
            format!(r#"{{"v":1,"vaults":{{"one":{{"folder":"","id":"{ID}","enabled":true}}}}}}"#),
            format!(r#"{{"v":1,"vaults":{{"one":{{"folder":{folder},"enabled":true}}}}}}"#),
            format!(
                r#"{{"v":1,"vaults":{{"one":{{"folder":{folder},"id":"7","enabled":true}}}}}}"#
            ),
            r#"{"v":1,"vaults":{"one":null}}"#.into(),
        ] {
            std::fs::write(&file, &text).unwrap();
            let now = read(dir.path());
            assert!(now.of("one").is_none() && now.unread, "{text}");
        }
        let mut long = format!(
            r#"{{"v":1,"vaults":{{"one":{{"folder":{folder},"id":"{ID}","enabled":true}}}}}}"#
        )
        .into_bytes();
        std::fs::write(&file, &long).unwrap();
        assert!(read(dir.path()).in_use("one").is_some(), "that one is");
        long.resize(MAX_BYTES as usize + 1, b' ');
        std::fs::write(&file, &long).unwrap();
        assert!(read(dir.path()).unread, "too big");
    }

    #[test]
    fn one_that_isnt_sound_costs_no_other_and_a_later_pms_file_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let folder = serde_json::to_string(&dir.path().join("a")).unwrap();
        let text = format!(
            r#"{{"v":1,"later":[1],"vaults":{{"one":{{"folder":{folder},"id":"{ID}","enabled":true,"later":1}},"two":{{"folder":7}}}}}}"#
        );
        std::fs::write(dir.path().join(FILE), text).unwrap();
        let now = read(dir.path());
        assert!(now.in_use("one").is_some() && now.of("two").is_none() && now.unread);
    }

    /// What PM remembers of a folder survives a restart, and is only ever of the one it is about.
    #[test]
    fn what_is_remembered_of_a_folder_stays_with_that_folder() {
        use crate::backup::missed::Why;
        let dir = tempfile::tempdir().unwrap();
        let at = "2026-12-24T09:00:00Z".parse().unwrap();
        let mine = choice(&dir.path().join("a"), true);
        let place = mine.place();
        choose(dir.path(), "one", place.clone()).unwrap();
        let know = |choice: &mut Choice| {
            choice.last_backup_at = Some(Moment(at));
            choice.missed.record(at, Why::NoRoom, None);
        };
        update(dir.path(), "one", &place, know).unwrap();
        let kept = read(dir.path()).of("one").cloned().unwrap();
        assert_eq!(kept.last_backup_at, Some(Moment(at)));
        assert_ne!(kept.missed, OfFolder::default());
        // Unticked and chosen again: ticked, and it is all still known.
        update(dir.path(), "one", &place, |choice| choice.enabled = false).unwrap();
        assert_eq!(choose(dir.path(), "one", place.clone()).unwrap(), None);
        assert_eq!(read(dir.path()).of("one"), Some(&kept));
        // Another folder starts with nothing, and hears nothing of the one before.
        let other = Place {
            folder: dir.path().join("b"),
            ..place.clone()
        };
        let before = choose(dir.path(), "one", other.clone()).unwrap();
        assert_eq!(before, Some(kept));
        update(dir.path(), "one", &place, know).unwrap();
        let now = read(dir.path()).of("one").cloned().unwrap();
        assert_eq!(
            (now.last_backup_at, now.missed),
            (None, OfFolder::default())
        );
    }

    #[test]
    fn what_couldnt_be_read_is_put_aside_before_a_write_and_never_lost() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("a");
        let there = |name: &str| std::fs::read_to_string(dir.path().join(name)).unwrap();
        for text in ["first", "second"] {
            std::fs::write(dir.path().join(FILE), text).unwrap();
            // Nothing to write: it stays as it is.
            set(dir.path(), "one", None).unwrap();
            assert_eq!(there(FILE), text);
            set(dir.path(), "one", Some(choice(&folder, true))).unwrap();
            assert!(!read(dir.path()).unread && read(dir.path()).of("one").is_some());
        }
        assert_eq!(there("backup-folder-unread-1.json"), "first");
        assert_eq!(there("backup-folder-unread-2.json"), "second");
    }

    #[test]
    fn forgetting_names_every_folder_and_leaves_no_file() {
        let dir = tempfile::tempdir().unwrap();
        let left = forget(dir.path());
        assert!(left.folders.is_empty() && !left.unread && left.stay.is_empty());
        let (a, b) = (dir.path().join("a"), dir.path().join("b"));
        for (id, folder) in [("one", &b), ("two", &a), ("three", &b)] {
            set(dir.path(), id, Some(choice(folder, id == "one"))).unwrap();
        }
        let left = forget(dir.path());
        assert_eq!(left.folders, [a.clone(), b]);
        assert!(!left.unread && left.stay.is_empty());
        std::fs::write(dir.path().join(FILE), "not PM's").unwrap();
        set(dir.path(), "one", Some(choice(&a, true))).unwrap();
        std::fs::write(dir.path().join("backup-folder-unread-mine.json"), "").unwrap();
        let left = forget(dir.path());
        assert!(left.unread && left.folders == [a]);
        let stays: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(
            stays,
            ["backup-folder-unread-mine.json"],
            "that one isn't PM's"
        );
    }

    #[cfg(unix)]
    #[test]
    fn only_this_user_can_read_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        set(dir.path(), "one", Some(choice(&dir.path().join("a"), true))).unwrap();
        let mode = std::fs::metadata(dir.path().join(FILE)).unwrap();
        assert_eq!(mode.permissions().mode() & 0o777, 0o600);
    }
}
