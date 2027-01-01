// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Clean up now": the store written anew with only what there still is, all of the vault under a new key,
//! and the old key gone. Then what was deleted can't be read any more, wherever pieces of the old store
//! still lie on the disk.
//!
//! It is one more change of the vault's key ([`super::migrate`]), with that one's copy to go back to. This has
//! what is its own: the room it takes, and the new key of a private vault. Nobody can type that one in, so it
//! is in the keychain before the store is under it, in a place beside the old one's:
//!
//! | PM stops | what the next launch finds | what it does |
//! |---|---|---|
//! | before the vault is whole under the new key | the old one is the vault's own | the vault goes back to how it was, and the new key is dropped |
//! | after that, and the old key is still the vault's own | the store opens with the new one only | the new one becomes the vault's own, and the old one goes |
//!
//! The old key stays for as long as anything here can need it: a vault or a copy that PM put aside keeps one
//! under its own name ([`keep_it_for_the_others`]).

use std::path::Path;

use super::{load_meta, migrate, old, pointer, KeyMode, VaultMeta, DB_FILENAME, MARKDOWN_DIRNAME};
use crate::backup::strip::figures;
use crate::error::{Error, Result};
use crate::hardware::{volume_of, Volume};
use crate::secret::Secret;
use crate::{paths, secrets};

/// What stays free however small the vault is.
const LEFT_OVER: u64 = 200_000_000;

/// Refuse before anything is done if the disk would fill up in the middle.
pub(crate) fn check_room(data_dir: &Path, root: &Path) -> Result<()> {
    let store = length(&root.join(DB_FILENAME)) + length(&root.join(format!("{DB_FILENAME}-wal")));
    let files = length_of_all(&root.join(MARKDOWN_DIRNAME));
    room_for(store, files, volume_of(data_dir), volume_of(root))
}

/// The copy of it all goes to PM's own folder. Beside the store SQLite keeps what it writes until all of it is
/// written, which is the store once more. A volume that can't be told isn't checked.
fn room_for(store: u64, files: u64, ours: Option<Volume>, vaults: Option<Volume>) -> Result<()> {
    let copy = store.saturating_add(files).saturating_add(LEFT_OVER);
    let beside = store.saturating_add(LEFT_OVER);
    let (Some(ours), Some(vaults)) = (ours, vaults) else {
        return Ok(());
    };
    let checks = if ours.shares_space_with(&vaults) {
        vec![(copy.saturating_add(store), ours.free)]
    } else {
        vec![(copy, ours.free), (beside, vaults.free)]
    };
    match checks.into_iter().find(|(needed, free)| free < needed) {
        None => Ok(()),
        Some((needed, free)) => {
            let (needed, free) = figures(needed, free);
            Err(Error::Other(format!(
                "There isn't enough free disk space to clean up. PM makes a second copy of your vault while \
                 it does, and needs {needed} for it. There is {free}. Nothing was changed."
            )))
        }
    }
}

/// How long the store at `root` is, with what hasn't been copied into it yet.
pub(crate) fn store_length(root: &Path) -> u64 {
    length(&root.join(DB_FILENAME))
}

fn length(file: &Path) -> u64 {
    std::fs::metadata(file).map_or(0, |found| found.len())
}

fn length_of_all(folder: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => length_of_all(&entry.path()),
            _ => length(&entry.path()),
        })
        .sum()
}

/// The vault is whole under its next key: make that one its own, and let go of `old_key`.
pub(super) fn use_the_next_key(data_dir: &Path, meta: &VaultMeta, old_key: &Secret) -> Result<()> {
    let id = &meta.vault_id;
    let next = secrets::next_vault_key(id)?
        .ok_or_else(|| Error::Other("the vault's new key isn't in the keychain".into()))?;
    if paths::data_dir_overridden() {
        // A dev build on a copy of somebody's real folder: that one has the same id and the same keychain.
        secrets::keep_beside(id, old_key)?;
    }
    keep_it_for_the_others(data_dir)?;
    secrets::set_cached_vault_key(id, next.expose())?;
    let_the_old_one_go(data_dir, &secrets::forget_device_key);
    secrets::forget_next_vault_key(id)
}

/// The vault is whole, and its key is in its own box ([`VaultMeta::lock_box`]): no key of it is to stay in the
/// keychain, nor the one it had before.
pub(super) fn keep_none(data_dir: &Path, meta: &VaultMeta, old_key: &Secret) -> Result<()> {
    if paths::data_dir_overridden() {
        // As in [`use_the_next_key`].
        secrets::keep_beside(&meta.vault_id, old_key)?;
    }
    clear_the_keychain(data_dir, &meta.vault_id)
}

fn clear_the_keychain(data_dir: &Path, vault_id: &str) -> Result<()> {
    keep_it_for_the_others(data_dir)?;
    secrets::clear_cached_vault_key(vault_id)?;
    let_the_old_one_go(data_dir, &secrets::forget_device_key);
    secrets::forget_next_vault_key(vault_id)
}

/// A private vault that has just been opened: finish with the new key that a clean-up had made for it, if PM
/// stopped before that was done. The vault's own key is the one it was opened with by now
/// ([`super::open_at_boot`]).
pub(crate) fn settle(data_dir: &Path, root: &Path) -> Result<()> {
    let Some(meta) = load_meta(root)? else {
        return Ok(());
    };
    let id = &meta.vault_id;
    if meta.lock_box.is_some() {
        // PM stopped between the change that locked the key away and this.
        return match migrate::rollback_is_owed(data_dir) {
            true => Ok(()),
            false => clear_the_keychain(data_dir, id),
        };
    }
    let Some(next) = secrets::next_vault_key(id)? else {
        return Ok(());
    };
    // The vault can still go back to the old one, or not know yet that it needn't.
    if migrate::rollback_is_owed(data_dir) {
        return Ok(());
    }
    let own = secrets::get_cached_vault_key(id)?;
    if meta.key_mode == KeyMode::Device && own.is_some_and(|own| own.expose() == next.expose()) {
        keep_it_for_the_others(data_dir)?;
        let_the_old_one_go(data_dir, &secrets::forget_device_key);
    }
    secrets::forget_next_vault_key(id)
}

/// The clean-up didn't begin, or was undone.
pub(super) fn drop_the_next_key(vault_id: &str) {
    if let Err(e) = secrets::forget_next_vault_key(vault_id) {
        eprintln!("vault: a key that nothing uses is still in the keychain: {e}");
    }
}

/// A private vault PM put aside, or a copy of one, can be under this account's device key, which is about to
/// go: keep that for each that has none of its own.
fn keep_it_for_the_others(data_dir: &Path) -> Result<()> {
    for folder in old::all(data_dir) {
        let meta = match load_meta(Path::new(&folder.folder)) {
            Ok(Some(meta)) if meta.key_mode == KeyMode::Passphrase => continue,
            // It has its key with it.
            Ok(Some(meta)) if meta.lock_box.is_some() => continue,
            Ok(Some(meta)) => meta,
            // It says nothing about a key, so nothing could look for one by its id.
            _ => continue,
        };
        secrets::keep_device_key_for(&meta.vault_id, &folder.id)?;
    }
    Ok(())
}

/// Delete this account's device key, which the next vault to need one makes anew. Not while there may be
/// another vault under it than those that have it under their own name.
fn let_the_old_one_go(data_dir: &Path, forget: &dyn Fn() -> Result<()>) {
    if paths::data_dir_overridden() || !nobody_else_has_it(data_dir) {
        return;
    }
    if let Err(e) = forget() {
        eprintln!("vault: the old key is still in the keychain: {e}");
    }
}

/// This account's own vault, while it uses one that is elsewhere, and the one it used before. And whatever was
/// put aside without settings to know it by.
fn nobody_else_has_it(data_dir: &Path) -> bool {
    let home_is_free =
        || matches!(load_meta(data_dir), Ok(None)) && !super::whole::has_store(data_dir);
    let uses_its_own = match pointer::load(data_dir) {
        Ok(None) => true,
        // What was put aside there can't be listed, so it has no key under its own name.
        Ok(Some(at)) => home_is_free() && super::kept::all_kept(&at.vault_root).is_empty(),
        Err(_) => false,
    };
    let left_none = matches!(pointer::load_retired(data_dir), Ok(None));
    let knows_them = old::all(data_dir)
        .iter()
        .all(|folder| matches!(load_meta(Path::new(&folder.folder)), Ok(Some(_))));
    uses_its_own && left_none && knows_them
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::{pointer, store_meta};

    #[test]
    fn a_disk_that_would_fill_up_is_found_out_first() {
        const GB: u64 = 1_000_000_000;
        let on = |name: &str, free: u64| Some(Volume::for_tests(name, free));
        // One disk: a copy of it all, and the store once more beside it.
        let needed = 2 * GB + 3 * GB + LEFT_OVER;
        room_for(GB, 3 * GB, on("a", needed), on("a", needed)).unwrap();
        let why = room_for(GB, 3 * GB, on("a", needed - 1), on("a", needed - 1)).unwrap_err();
        assert!(why.to_string().contains("needs 5.2 GB"), "{why}");
        assert!(why.to_string().contains("Nothing was changed"), "{why}");
        // Two: the copy is on PM's own, and what SQLite writes beside the store on the vault's.
        let (copy, beside) = (4 * GB + LEFT_OVER, GB + LEFT_OVER);
        room_for(GB, 3 * GB, on("a", copy), on("b", beside)).unwrap();
        room_for(GB, 3 * GB, on("a", copy - 1), on("b", beside)).unwrap_err();
        room_for(GB, 3 * GB, on("a", copy), on("b", beside - 1)).unwrap_err();
        // One that doesn't say isn't a full one.
        room_for(GB, 3 * GB, None, on("b", 0)).unwrap();
    }

    #[test]
    fn the_files_in_every_folder_count() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("photos")).unwrap();
        std::fs::write(dir.path().join("a.md"), "12345").unwrap();
        std::fs::write(dir.path().join("photos/b.png"), "123").unwrap();
        assert_eq!(length_of_all(dir.path()), 8);
        assert_eq!(length_of_all(&dir.path().join("not there")), 0);
    }

    /// Whether the device key goes, by what else there is in this account.
    fn goes(data_dir: &Path) -> bool {
        let gone = std::cell::Cell::new(false);
        let_the_old_one_go(data_dir, &|| {
            gone.set(true);
            Ok(())
        });
        gone.get()
    }

    #[test]
    fn the_device_key_stays_while_another_vault_may_need_it() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        store_meta(&data, &VaultMeta::new_device()).unwrap();
        assert!(goes(&data));
        // One that was put aside has it under its own name, if it says which it is.
        let aside = data.join("vault-put-aside-2026-12-24-1");
        store_meta(&aside, &VaultMeta::new_device()).unwrap();
        assert!(goes(&data));
        std::fs::remove_file(crate::vault::meta_path(&aside)).unwrap();
        assert!(!goes(&data));
        std::fs::remove_dir_all(&aside).unwrap();

        // The vault in use is elsewhere, and this account's own is here.
        let elsewhere = dir.path().join("elsewhere");
        let meta = VaultMeta::new_device();
        store_meta(&elsewhere, &meta).unwrap();
        pointer::store(&data, &pointer::VaultPointer::new(elsewhere.clone())).unwrap();
        assert!(!goes(&data));
        std::fs::remove_file(crate::vault::meta_path(&data)).unwrap();
        assert!(goes(&data));
        std::fs::write(data.join(DB_FILENAME), "a store").unwrap();
        assert!(!goes(&data));
        std::fs::remove_file(data.join(DB_FILENAME)).unwrap();
        std::fs::create_dir(elsewhere.join("vault-put-aside-2026-12-24-1")).unwrap();
        assert!(!goes(&data));
    }

    /// The keys here are made up, and the keychain too. Windows' tests have a real one.
    #[cfg(not(windows))]
    mod with_a_keychain {
        use super::*;
        use crate::secrets::{get_cached_vault_key, kept_vault_keys, next_vault_key};
        use crate::vault::{open_at_boot, resolve_layout};

        fn own(id: &str) -> Option<String> {
            get_cached_vault_key(id)
                .unwrap()
                .map(|key| key.expose().to_owned())
        }

        /// A data folder whose device key stays whatever is done here: every test of this run has the same.
        fn a_folder() -> (tempfile::TempDir, VaultMeta) {
            secrets::pretend_keychain();
            secrets::get_or_create_db_key().unwrap();
            let dir = tempfile::tempdir().unwrap();
            let meta = VaultMeta::new_device();
            store_meta(dir.path(), &meta).unwrap();
            std::fs::write(
                dir.path().join(pointer::RETIRED_POINTER_FILENAME),
                "not to be read",
            )
            .unwrap();
            assert!(!nobody_else_has_it(dir.path()));
            (dir, meta)
        }

        #[test]
        fn the_new_key_becomes_the_vaults_own() {
            let (dir, meta) = a_folder();
            let id = &meta.vault_id;
            let device = secrets::get_or_create_db_key().unwrap();
            // One of the same vault that was put aside, and one of another.
            let (one, other) = (
                "vault-copy-kept-2026-12-24-1",
                "vault-put-aside-2026-12-25-1",
            );
            store_meta(&dir.path().join(one), &meta).unwrap();
            let theirs = VaultMeta::new_device();
            store_meta(&dir.path().join(other), &theirs).unwrap();

            let new = secrets::random_key().unwrap();
            secrets::set_next_vault_key(id, &new).unwrap();
            assert_eq!(own(id), None, "not before the vault is under it");
            use_the_next_key(dir.path(), &meta, &device).unwrap();
            assert_eq!(own(id).as_deref(), Some(new.expose()));
            assert!(next_vault_key(id).unwrap().is_none());
            for id in [id, &theirs.vault_id] {
                let kept = kept_vault_keys(id);
                assert_eq!(kept.len(), 1);
                assert_eq!(kept[0].expose(), device.expose());
            }
        }

        /// PM stopped after the vault was whole under its new key and before the keychain said so.
        #[test]
        fn a_launch_finishes_with_the_new_key() {
            let (dir, meta) = a_folder();
            let id = &meta.vault_id;
            let place = resolve_layout(dir.path(), None);
            let new = secrets::random_key().unwrap();
            drop(crate::db::open(&place.db_path, new.expose()).unwrap());
            // The first time the old one is this account's device key, later the vault's own.
            for before in [None, Some("99".repeat(32))] {
                secrets::clear_cached_vault_key(id).unwrap();
                if let Some(before) = before {
                    secrets::set_cached_vault_key(id, &before).unwrap();
                }
                secrets::set_next_vault_key(id, &new).unwrap();
                assert!(matches!(
                    crate::vault::whole::check(
                        dir.path(),
                        &crate::vault::whole::keys_kept_here(dir.path()).unwrap(),
                        crate::vault::whole::Look::Store,
                        None
                    ),
                    crate::vault::whole::Verdict::Whole
                ));
                assert!(open_at_boot(&place, &meta).unwrap().is_some());
                settle(dir.path(), dir.path()).unwrap();
                assert_eq!(own(id).as_deref(), Some(new.expose()));
                assert!(next_vault_key(id).unwrap().is_none());
                assert!(open_at_boot(&place, &meta).unwrap().is_some());
            }
        }

        /// PM stopped before that, and the vault is as it was.
        #[test]
        fn a_launch_drops_a_key_that_came_to_nothing() {
            let (dir, meta) = a_folder();
            let id = &meta.vault_id;
            let place = resolve_layout(dir.path(), None);
            let old = "88".repeat(32);
            drop(crate::db::open(&place.db_path, &old).unwrap());
            secrets::set_cached_vault_key(id, &old).unwrap();
            secrets::set_next_vault_key(id, &secrets::random_key().unwrap()).unwrap();
            assert!(open_at_boot(&place, &meta).unwrap().is_some());
            settle(dir.path(), dir.path()).unwrap();
            assert_eq!(own(id).as_deref(), Some(old.as_str()));
            assert!(next_vault_key(id).unwrap().is_none());
        }
    }
}
