// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The old vaults and the copies that are in PM's own folder until the person deletes them, which
//! [`super::kept`] puts there: which there are, and whether one may go.

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::answers::meta_at_a_glance;
use super::kept::{self, KEPT, PUT_ASIDE};
use super::{load_meta, lock, pointer, whole, KeyMode, VaultMeta};
use crate::error::{Error, Result};

/// One of them, for the page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OldVault {
    /// The name PM gave the folder. It is all the page can say about which one it means ([`find`]).
    pub id: String,
    pub folder: String,
    /// The copy from before a change, not a vault that made room.
    pub is_copy: bool,
    /// The day it was put there: YYYY-MM-DD.
    pub put_there: String,
}

/// The day in a name that PM gave one of these folders. `None` for every other name, a path included.
fn day_in(name: &str) -> Option<&str> {
    let rest = name
        .strip_prefix(KEPT)
        .or_else(|| name.strip_prefix(PUT_ASIDE))?;
    let (day, n) = rest.rsplit_once('-')?;
    let date = chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()?;
    let is_ours = date.format("%Y-%m-%d").to_string() == day
        && n.parse::<u32>().is_ok_and(|number| number.to_string() == n);
    is_ours.then_some(day)
}

/// Whether there is a folder there, and not a link to one somewhere else.
fn is_a_folder(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|found| found.is_dir())
}

/// All of them, the newest first.
pub(crate) fn all(data_dir: &Path) -> Vec<OldVault> {
    let mut found: Vec<OldVault> = kept::all_kept(data_dir)
        .into_iter()
        .filter(|folder| is_a_folder(folder))
        .filter_map(|folder| {
            let id = folder.file_name()?.to_str()?.to_owned();
            Some(OldVault {
                put_there: day_in(&id)?.to_owned(),
                is_copy: kept::is_a_copy(&folder),
                folder: folder.display().to_string(),
                id,
            })
        })
        .collect();
    found.sort_by(|a, b| b.put_there.cmp(&a.put_there).then(b.id.cmp(&a.id)));
    found
}

/// The folder that `id` names. It is PM's to delete, so nothing but a name PM gives leads to one: no path,
/// no link, and nothing outside PM's own folder.
pub(crate) fn find(data_dir: &Path, id: &str) -> Result<PathBuf> {
    let folder = data_dir.join(id);
    if day_in(id).is_none() || !is_a_folder(&folder) {
        return Err(Error::Other(
            "PM has no old vault or copy of that name any more.".into(),
        ));
    }
    Ok(folder)
}

/// One that is on its way out: it has another name by now, under which PM deletes whatever is left of it.
#[derive(Debug)]
pub(crate) struct Going {
    pub(crate) folder: PathBuf,
    /// The vault it was, if no other old vault or copy here is of the same one, nor a vault this profile can
    /// go back to.
    pub(crate) last_of: Option<String>,
}

/// Take the one that `id` names out, for its files to be deleted. For who has the claim of a change to the
/// vault (`migrate::claim_vault_change`), so that nobody puts a vault right or opens another meanwhile.
///
/// Its new name is the one step: from then on it is neither listed nor opened, and if deleting it is cut
/// short the next launch goes on with it ([`kept::settle`]).
pub(crate) fn take_out(data_dir: &Path, id: &str) -> Result<Going> {
    let folder = find(data_dir, id)?;
    refuse_if_needed(data_dir, &folder)?;
    let last_of = last_of(data_dir, &folder);
    Ok(Going {
        folder: kept::to_be_deleted(data_dir, &folder)?,
        last_of,
    })
}

fn refuse_if_needed(data_dir: &Path, folder: &Path) -> Result<()> {
    let refuse = |why: &str| Err(Error::Other(format!("{why} Nothing was deleted.")));
    // A pointer that can't be read could lead there.
    let root = pointer::load(data_dir)?.map_or(data_dir.to_path_buf(), |to| to.vault_root);
    let real = |at: &Path| at.canonicalize().unwrap_or_else(|_| at.to_path_buf());
    if root.starts_with(folder) || real(&root).starts_with(real(folder)) {
        return refuse("PM is using the vault in this folder right now.");
    }
    let half = |at: &Path| matches!(lock::read_lock(at), Ok(Some(lock)) if lock.half_changed);
    if kept::is_waiting(data_dir) || half(&root) || root.join(whole::BEING_PUT_BACK).exists() {
        return refuse(
            "A change to your vault didn't finish, and PM may still need this to put the vault right. Restart \
             PM, and delete this once your vault opens.",
        );
    }
    Ok(())
}

fn last_of(data_dir: &Path, folder: &Path) -> Option<String> {
    let id = load_meta(folder).ok()??.vault_id;
    let mut others = kept::all_kept(data_dir);
    others.retain(|other| other != folder);
    // This account's own, while it uses another.
    if pointer::load(data_dir).ok()?.is_some() {
        others.push(data_dir.to_path_buf());
    }
    // One that can't be read may be it.
    let may_be_it = |read: Result<Option<VaultMeta>>| match read {
        Ok(meta) => meta.is_some_and(|meta| meta.vault_id == id),
        Err(_) => true,
    };
    if others.iter().any(|other| may_be_it(load_meta(other))) {
        return None;
    }
    // Nor does the one this profile left have to answer: its drive can be why.
    let left = pointer::load_retired(data_dir).ok()?;
    if left.is_some_and(|left| meta_at_a_glance(&left.vault_root).is_none_or(may_be_it)) {
        return None;
    }
    Some(id)
}

/// Hand the vault id and the folder's name of each to `keep`, which keeps the vault's key for it as well.
/// For whoever is about to write another key under the id of a vault, or has just put one aside.
///
/// Not of one with a passphrase, which is what opens it: "forget the passphrase on this device" has to mean
/// that no key is left of it here. Nor of one that PM closes, which has its key with it.
pub(crate) fn keep_their_keys(data_dir: &Path, keep: &dyn Fn(&str, &str) -> Result<()>) {
    for old in all(data_dir) {
        let Ok(Some(meta)) = load_meta(Path::new(&old.folder)) else {
            continue;
        };
        if meta.key_mode == KeyMode::Passphrase || meta.lock_box.is_some() {
            continue;
        }
        // Nothing is lost by that yet: the key is where it was.
        if let Err(e) = keep(&meta.vault_id, &old.id) {
            eprintln!("vault: the key of {} isn't kept for it: {e}", old.id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::migrate::backup_dir;
    use crate::vault::pointer::VaultPointer;
    use crate::vault::{store_meta, DB_FILENAME};

    const OLD: &str = "vault-put-aside-2026-12-24-1";
    const COPY: &str = "vault-copy-kept-2026-12-23-2";

    fn vault_at(root: &Path) -> VaultMeta {
        let meta = VaultMeta::new_device();
        store_meta(root, &meta).unwrap();
        std::fs::write(root.join(DB_FILENAME), "store").unwrap();
        meta
    }

    fn refusal(data: &Path, id: &str) -> String {
        take_out(data, id).unwrap_err().to_string()
    }

    #[test]
    fn only_a_name_pm_gives_is_an_id() {
        for name in [OLD, COPY] {
            assert!(day_in(name).is_some(), "{name}");
        }
        for name in [
            "",
            "vault",
            "vault-put-aside-",
            "vault-put-aside-2026-12-24",
            "vault-put-aside-2026-12-24-",
            "vault-put-aside-2026-12-24-1/..",
            "vault-put-aside-2026-12-24-1/vault",
            "vault-put-aside-2026-12-24-1\\..",
            "vault-put-aside-../../2026-12-24-1",
            "vault-put-aside-2026-12-24--1",
            "vault-put-aside-2026-12-24-+1",
            "vault-put-aside-2026-12-24-01",
            "vault-put-aside-2026-12-24-1 ",
            "vault-put-aside-2026-13-24-1",
            "vault-put-aside-2026-1-2-1",
            "Vault-Put-Aside-2026-12-24-1",
            "vault-backup-done-2026-12-24-1",
            "vault-going-aside",
            "/vault-put-aside-2026-12-24-1",
            "../vault-put-aside-2026-12-24-1",
        ] {
            assert_eq!(day_in(name), None, "{name}");
        }
    }

    #[test]
    fn they_are_listed_newest_first_and_nothing_else_is() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            OLD,
            COPY,
            "vault-put-aside-2026-12-24-2",
            "vault-put-aside-of-mine",
            "vault-backup-done-2026-12-24-1",
            "vault",
        ] {
            std::fs::create_dir(dir.path().join(name)).unwrap();
        }
        std::fs::write(dir.path().join("vault-put-aside-2026-12-25-1"), "a file").unwrap();
        let found = all(dir.path());
        let ids: Vec<&str> = found.iter().map(|old| &*old.id).collect();
        assert_eq!(ids, ["vault-put-aside-2026-12-24-2", OLD, COPY]);
        assert_eq!(
            (&*found[2].put_there, found[2].is_copy),
            ("2026-12-23", true)
        );
        assert!(!found[1].is_copy && Path::new(&found[1].folder).is_dir());
    }

    /// Whatever the page asks for, nothing goes but one of these folders.
    #[test]
    fn nothing_else_is_taken_out() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        for folder in [data.join("vault"), data.join("runtime"), data.join(COPY)] {
            std::fs::create_dir_all(&folder).unwrap();
        }
        let outside = dir.path().join(OLD);
        std::fs::create_dir(&outside).unwrap();
        for id in ["vault", "runtime", "", ".", "..", &format!("../{OLD}"), OLD] {
            assert!(refusal(&data, id).contains("no old vault"), "{id}");
        }
        let absolute = outside.display().to_string();
        assert!(refusal(&data, &absolute).contains("no old vault"));
        // A link under one of these names leads out of PM's folder.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, data.join(OLD)).unwrap();
            assert!(all(&data).iter().all(|old| old.id != OLD));
            assert!(refusal(&data, OLD).contains("no old vault"));
        }
        assert!(outside.exists() && data.join("vault").exists() && data.join("runtime").exists());
        let going = take_out(&data, COPY).unwrap();
        assert!(going.folder.exists() && !data.join(COPY).exists());
        assert_eq!(kept::all_done(&data), [going.folder]);
        assert!(all(&data).iter().all(|old| old.id != COPY));
    }

    /// The person can have joined one of them as told, and then it is their vault.
    #[test]
    fn the_vault_in_use_is_not_taken_out() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().to_path_buf();
        vault_at(&data.join(OLD));
        vault_at(&data.join(COPY));
        for root in [
            data.join(COPY),
            data.join(COPY).join("."),
            data.join(COPY).join("in it"),
        ] {
            pointer::store(&data, &VaultPointer::new(root)).unwrap();
            assert!(refusal(&data, COPY).contains("using the vault in this folder"));
        }
        std::fs::write(data.join(pointer::POINTER_FILENAME), "{\"va").unwrap();
        refusal(&data, OLD);
        assert!(data.join(OLD).exists() && data.join(COPY).exists());
        pointer::store(&data, &VaultPointer::new(data.join(COPY))).unwrap();
        take_out(&data, OLD).unwrap();
        // Left again, it isn't in use any more.
        pointer::retire(&data).unwrap();
        take_out(&data, COPY).unwrap();
    }

    /// As long as a vault still has to be put right, everything there is of it stays.
    #[test]
    fn what_a_recovery_may_need_is_not_taken_out() {
        let dir = tempfile::tempdir().unwrap();
        let (data, shared) = (dir.path().join("data"), dir.path().join("shared"));
        vault_at(&data.join(COPY));
        vault_at(&shared);
        pointer::store(&data, &VaultPointer::new(shared.clone())).unwrap();
        let refused = || {
            assert!(refusal(&data, COPY).contains("didn't finish"));
            assert!(data.join(COPY).join(DB_FILENAME).exists());
        };
        std::fs::create_dir_all(backup_dir(&data)).unwrap();
        refused();
        std::fs::remove_dir(backup_dir(&data)).unwrap();

        std::fs::write(shared.join(whole::BEING_PUT_BACK), "").unwrap();
        refused();
        std::fs::remove_file(shared.join(whole::BEING_PUT_BACK)).unwrap();

        let mut theirs = lock::acquire(&shared, "another run", "Ramit").unwrap();
        theirs.half_changed = true;
        std::fs::write(
            lock::lock_path(&shared),
            serde_json::to_vec(&theirs).unwrap(),
        )
        .unwrap();
        refused();
        lock::release(&shared, "another run").unwrap();
        take_out(&data, COPY).unwrap();
    }

    /// Its mods go with the last there is of a vault, and with nothing before that.
    #[test]
    fn it_is_known_whether_it_was_the_last_of_its_vault() {
        let dir = tempfile::tempdir().unwrap();
        let (data, shared) = (dir.path().join("data"), dir.path().join("shared"));
        let old = |name: &str, meta: &VaultMeta| {
            std::fs::create_dir_all(data.join(name)).unwrap();
            store_meta(&data.join(name), meta).unwrap();
        };
        let meta = vault_at(&shared);
        let last_of = |id: &str| take_out(&data, id).unwrap().last_of;
        old(OLD, &meta);
        assert_eq!(last_of(OLD), Some(meta.vault_id.clone()));

        old(OLD, &meta);
        old(COPY, &meta);
        assert_eq!(last_of(OLD), None, "there is a copy of it");
        assert_eq!(last_of(COPY), Some(meta.vault_id.clone()));

        pointer::store(&data, &VaultPointer::new(shared.clone())).unwrap();
        pointer::retire(&data).unwrap();
        old(OLD, &meta);
        assert_eq!(last_of(OLD), None, "this profile can go back to it");
        pointer::clear_retired(&data).unwrap();

        // What the current vault is, whoever removes the mods looks at.
        store_meta(&data, &meta).unwrap();
        old(OLD, &meta);
        assert_eq!(last_of(OLD), Some(meta.vault_id.clone()));
        pointer::store(&data, &VaultPointer::new(shared)).unwrap();
        old(OLD, &meta);
        assert_eq!(last_of(OLD), None, "this account's own, set aside");
        std::fs::create_dir_all(data.join(OLD)).unwrap();
        assert_eq!(last_of(OLD), None, "nobody can say which it was");
    }

    /// Its drive may be why this profile left it. It isn't waited for, and it may be the same vault.
    #[cfg(unix)]
    #[test]
    fn a_left_vault_that_is_silent_may_be_the_same_one() {
        use crate::vault::answers::dead_drive;
        let dir = tempfile::tempdir().unwrap();
        let (data, left) = (dir.path().join("data"), dir.path().join("left"));
        vault_at(&data.join(OLD));
        dead_drive::at(&left);
        pointer::store(&data, &VaultPointer::new(left)).unwrap();
        pointer::retire(&data).unwrap();
        let last_of = dead_drive::in_time(move || take_out(&data, OLD).unwrap().last_of);
        assert_eq!(last_of, None);
    }

    #[test]
    fn each_has_its_key_kept_under_its_own_name() {
        let dir = tempfile::tempdir().unwrap();
        let first = vault_at(&dir.path().join(OLD));
        let second = vault_at(&dir.path().join(COPY));
        std::fs::create_dir(dir.path().join("vault-put-aside-2026-12-24-9")).unwrap();
        // The passphrase is what opens this one.
        let mut with_a_passphrase = VaultMeta::new_device();
        with_a_passphrase.key_mode = KeyMode::Passphrase;
        let third = dir.path().join("vault-copy-kept-2026-12-23-3");
        store_meta(&third, &with_a_passphrase).unwrap();
        let asked = std::cell::RefCell::new(Vec::new());
        keep_their_keys(dir.path(), &|id, folder| {
            asked.borrow_mut().push((id.to_owned(), folder.to_owned()));
            Err(Error::Other("the keychain is shut".into()))
        });
        let expected = [(first.vault_id, OLD.into()), (second.vault_id, COPY.into())];
        assert_eq!(asked.into_inner(), expected);
    }
}
