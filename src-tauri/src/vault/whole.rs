// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether a vault, or the copy that was made of one, is all there and all in one key: the question to ask
//! of one that may be half-changed before anything of it is deleted ([`super::migrate::recover`]). Nothing
//! is written to it.

use std::path::Path;

use rusqlite::Connection;

use super::{
    current_db_key, load_meta, master_from_db_key_hex, resolve_layout, verifier, KeyMode,
    MarkdownCipher, DB_FILENAME, ENCRYPTED_SUFFIX, MARKDOWN_DIRNAME,
};
use crate::error::{Error, Result};
use crate::secret::Secret;
use crate::{db, entities, index_only, ingest, secrets};

/// A file in a vault while a backup is being put back over it, from before the first thing is cleared
/// away until everything is there. What is in between can look whole to anybody who doesn't have the
/// backup: the store is back before the notes are.
pub(crate) const BEING_PUT_BACK: &str = ".pm-putting-back";

/// What a look through a vault finds. The reasons are for the person, to stand in brackets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Verdict {
    /// Its store opens with the key its settings accept, and names no file that isn't there.
    Whole,
    /// Its store isn't there, is empty, or doesn't open with that key. That says nothing of what somebody
    /// did in the vault before the store was in that state.
    Shut,
    /// Its store opens, and something else is missing or is in another key.
    Mixed(String),
    /// It can't be told: there is no key here to look with, or the disk doesn't answer.
    Unsure(String),
}

/// How much of it to look at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Look {
    /// The store, and whether the files it names are there. Quick.
    Store,
    /// And read every file.
    Everything,
}

/// Look at the vault at `root` with each of `keys`. `other` is its copy, or what it is a copy of: a file
/// that is missing from both was missing before there were two.
pub(crate) fn check(root: &Path, keys: &[Secret], look: Look, other: Option<&Path>) -> Verdict {
    match try_check(root, keys, look, other) {
        Ok(verdict) => verdict,
        Err(e) => Verdict::Unsure(e.to_string()),
    }
}

fn try_check(root: &Path, keys: &[Secret], look: Look, other: Option<&Path>) -> Result<Verdict> {
    let mixed = |why: &str| Ok(Verdict::Mixed(why.into()));
    let resolved = resolve_layout(root, None);
    if !resolved.db_path.try_exists()? || !has_store(root) {
        return Ok(Verdict::Shut);
    }
    if root.join(BEING_PUT_BACK).exists() {
        return mixed("PM stopped while it was putting it back");
    }
    let Some(meta) = load_meta(root)? else {
        return mixed("its settings file isn't there");
    };
    let mut verdict = Verdict::Unsure("PM doesn't have its key on this account".into());
    for key in keys {
        let master = master_from_db_key_hex(key.expose())?;
        if let Some(verifier) = &meta.verifier {
            if !verifier::check(verifier, &master)? {
                // Unless the one it does ask for has been tried.
                if verdict != Verdict::Shut {
                    verdict = Verdict::Unsure(
                        "the passphrase PM has for it isn't the one its settings ask for".into(),
                    );
                }
                continue;
            }
        }
        let conn = match db::open_to_look(&resolved.db_path, key.expose()) {
            Ok(conn) => conn,
            Err(e) if e.to_string().contains(db::WRONG_KEY_OR_CORRUPT_MSG) => {
                verdict = Verdict::Shut;
                continue;
            }
            Err(e) => return Err(e),
        };
        if !has_paths(&conn, "documents")? {
            return Ok(Verdict::Shut);
        }
        let gone = missing(&conn, root, other)?;
        drop(conn);
        if let Some(first) = gone.first() {
            return mixed(&format!(
                "{} of its files aren't there, {first} for one",
                gone.len()
            ));
        }
        if look == Look::Store {
            return Ok(Verdict::Whole);
        }
        let cipher = MarkdownCipher::from_meta(&meta, &master);
        let (texts, texts_unseen) = ingest::walk_vault_markdown(&resolved.markdown_dir)?;
        let (photos, photos_unseen) = ingest::walk_vault_photos(&resolved.markdown_dir)?;
        if texts_unseen + photos_unseen > 0 {
            return Ok(Verdict::Unsure("some of its files can't be read".into()));
        }
        for file in texts.into_iter().chain(photos) {
            match cipher.read_bytes(&file.path) {
                Err(Error::Io(e)) => return Err(e.into()),
                Err(_) => return mixed(&format!("{} is in another key", file.rel)),
                Ok(_) => {}
            }
        }
        let id = &meta.vault_id;
        let rules = entities::RulesCipher::from_master(id, &master);
        let manifest = index_only::ManifestCipher::from_master(id, &master);
        for sidecar in [
            entities::read_rules_file(root, &rules).map(drop),
            index_only::read_manifest(root, &manifest).map(drop),
        ] {
            match sidecar {
                Err(Error::Io(e)) => return Err(e.into()),
                Err(e) => return mixed(&e.to_string()),
                Ok(()) => {}
            }
        }
        return Ok(Verdict::Whole);
    }
    Ok(verdict)
}

/// Whether there is a store in the vault at `root` with something in it. A power cut can leave an empty file,
/// which SQLite opens with any key, as a new store.
pub(crate) fn has_store(root: &Path) -> bool {
    length(&root.join(DB_FILENAME)).is_some_and(|long| long > 0)
}

fn length(file: &Path) -> Option<u64> {
    std::fs::metadata(file).ok().map(|found| found.len())
}

/// Whether the store has that table. It can be an older build's, from before one of them; a store with no
/// documents at all isn't PM's.
fn has_paths(conn: &Connection, table: &str) -> Result<bool> {
    let columns: i64 = conn.query_row(
        "SELECT count(*) FROM pragma_table_info(?1) WHERE name = 'vault_path'",
        [table],
        |r| r.get(0),
    )?;
    Ok(columns > 0)
}

/// The files that the store of the vault at `root` names and that aren't there. With an `other` copy, those
/// that it does have, by either of the two names a file goes by, and those that are empty here and not there.
///
/// Without one only the documents count. A chat has a name in the store before it has anything to write to
/// a file, so one that isn't there is ordinary.
pub(super) fn missing(conn: &Connection, root: &Path, other: Option<&Path>) -> Result<Vec<String>> {
    let tables: &[&str] = match other {
        Some(_) => &["documents", "chat_sessions", "photos"],
        None => &["documents"],
    };
    let mut gone = Vec::new();
    for table in tables {
        if !has_paths(conn, table)? {
            continue;
        }
        let mut stmt = conn.prepare(&format!(
            "SELECT vault_path FROM {table} WHERE vault_path <> '' AND vault_path NOT LIKE '%://%'"
        ))?;
        let names = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for name in names {
            let name = name?;
            let here = length(&root.join(MARKDOWN_DIRNAME).join(&name));
            let there = other.map(|other| length_of_either(other, &name));
            let is_gone = match (here, there) {
                (None, None) => true,
                (None, Some(there)) => there.is_some(),
                (Some(0), Some(Some(long))) => long > 0,
                _ => false,
            };
            if is_gone && !gone.contains(&name) {
                gone.push(name);
            }
        }
    }
    Ok(gone)
}

fn length_of_either(root: &Path, name: &str) -> Option<u64> {
    let plain = MarkdownCipher::logical_name(name);
    let folder = root.join(MARKDOWN_DIRNAME);
    let encrypted = format!("{plain}{ENCRYPTED_SUFFIX}");
    length(&folder.join(plain)).max(length(&folder.join(encrypted)))
}

/// The keys this account has for the vault at `root`: the one kept for that vault, and its own.
pub(super) fn keys_kept_here(root: &Path) -> Result<Vec<Secret>> {
    let Some(meta) = load_meta(root)? else {
        return Ok(Vec::new());
    };
    let mut keys: Vec<Secret> = current_db_key(&meta)?.into_iter().collect();
    if meta.key_mode == KeyMode::Device {
        keys.push(secrets::get_or_create_db_key()?);
        // The one a clean-up made for it ([`super::clean_up`]), if PM stopped before it was the vault's own.
        keys.extend(secrets::next_vault_key(&meta.vault_id)?);
    }
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::{store_meta, VaultMeta};

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const OTHER: &str = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
    const FILES: [&str; 4] = [
        "a.md.pmenc",
        "chats/b.md.pmenc",
        "photos/c.png.pmenc",
        "pictures/d.png.pmenc",
    ];

    fn vault(root: &Path) -> (VaultMeta, MarkdownCipher) {
        let folder = root.join(MARKDOWN_DIRNAME);
        std::fs::create_dir_all(folder.join(ingest::CHATS_SUBDIR)).unwrap();
        std::fs::create_dir_all(folder.join("photos")).unwrap();
        std::fs::create_dir_all(folder.join(ingest::PICTURES_SUBDIR)).unwrap();
        let conn = db::open(&root.join(DB_FILENAME), KEY).unwrap();
        conn.execute_batch(
            "INSERT INTO documents(vault_path, title, content_hash) VALUES \
             ('a.md.pmenc', 'A', 'a'), ('idx://elsewhere', 'E', 'e'), ('chats/b.md.pmenc', 'B', 'b');
             INSERT INTO conversations(id, title) VALUES (1, 'B'), (2, 'Never saved');
             INSERT INTO chat_sessions(conversation_id, scope, vault_path) VALUES \
             (1, 'general', 'chats/b.md.pmenc'), (2, 'general', 'chats/never.md.pmenc');",
        )
        .unwrap();
        drop(conn);
        let mut meta = VaultMeta::new_device();
        meta.markdown.encryption = crate::vault::MarkdownEncryption::XChaCha20Poly1305;
        store_meta(root, &meta).unwrap();
        let cipher = MarkdownCipher::from_meta(&meta, &master_from_db_key_hex(KEY).unwrap());
        for name in FILES {
            cipher.write_to(&folder.join(name), "Fish.").unwrap();
        }
        (meta, cipher)
    }

    fn is_mixed(verdict: Verdict, why: &str) {
        assert!(
            matches!(&verdict, Verdict::Mixed(said) if said.contains(why)),
            "{why}: {verdict:?}"
        );
    }

    /// Each part of a vault is looked at, and one that is left in another key is enough for a no.
    #[test]
    fn one_part_in_another_key_is_not_a_whole_vault() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (meta, _) = vault(root);
        let folder = root.join(MARKDOWN_DIRNAME);
        let ask = || check(root, &[OTHER.into(), KEY.into()], Look::Everything, None);
        let quick = |key: &str| check(root, &[key.into()], Look::Store, None);
        assert_eq!(ask(), Verdict::Whole);

        let other = master_from_db_key_hex(OTHER).unwrap();
        let wrong = MarkdownCipher::from_meta(&meta, &other);
        for name in FILES {
            let before = std::fs::read(folder.join(name)).unwrap();
            wrong.write_to(&folder.join(name), "Fish.").unwrap();
            is_mixed(ask(), name);
            assert_eq!(quick(KEY), Verdict::Whole);
            std::fs::write(folder.join(name), before).unwrap();
        }
        assert_eq!(ask(), Verdict::Whole);
        let wrong = entities::RulesCipher::from_master(&meta.vault_id, &other);
        entities::write_rules_file(root, &wrong, &entities::Rules::default()).unwrap();
        is_mixed(ask(), "");
        std::fs::remove_file(entities::rules_path(root)).unwrap();
        assert_eq!(ask(), Verdict::Whole);

        assert_eq!(quick(OTHER), Verdict::Shut);
        let no_key = check(root, &[], Look::Store, None);
        assert!(matches!(no_key, Verdict::Unsure(_)));
        std::fs::write(root.join(BEING_PUT_BACK), "").unwrap();
        is_mixed(ask(), "putting it back");
        std::fs::remove_file(root.join(BEING_PUT_BACK)).unwrap();
        std::fs::remove_file(root.join(DB_FILENAME)).unwrap();
        assert_eq!(ask(), Verdict::Shut);
        assert!(!root.join(DB_FILENAME).exists(), "and none was made");

        // SQLite opens these with any key.
        std::fs::write(root.join(DB_FILENAME), "").unwrap();
        assert_eq!(ask(), Verdict::Shut);
        let conn = db::open_snapshot(&root.join(DB_FILENAME), KEY).unwrap();
        conn.execute_batch("CREATE TABLE fish(name TEXT)").unwrap();
        drop(conn);
        assert_eq!(ask(), Verdict::Shut);
    }

    /// A rollback puts the store back before the notes, so everything there can open and still not be all.
    #[test]
    fn a_vault_without_a_file_its_store_names_is_not_whole() {
        let (dir, copy) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (root, copy) = (dir.path(), copy.path());
        vault(root);
        super::super::migrate::copy_vault_artifacts(root, copy).unwrap();
        let with = |other| check(root, &[KEY.into()], Look::Store, other);
        for name in &FILES[..2] {
            let (here, there) = (
                root.join(MARKDOWN_DIRNAME).join(name),
                copy.join(MARKDOWN_DIRNAME).join(name),
            );
            let kept = std::fs::read(&here).unwrap();
            std::fs::remove_file(&here).unwrap();
            is_mixed(with(None), name);
            is_mixed(with(Some(copy)), name);
            // Under its other name it is the same file.
            let plain = there.with_extension("");
            std::fs::rename(&there, &plain).unwrap();
            is_mixed(with(Some(copy)), name);
            // Missing from the copy as well, it was missing before.
            std::fs::remove_file(&plain).unwrap();
            assert_eq!(with(Some(copy)), Verdict::Whole);
            // There, but with nothing left in it: only the copy can say that this isn't how it was.
            std::fs::write(&here, "").unwrap();
            assert_eq!(with(None), Verdict::Whole);
            std::fs::write(&there, "").unwrap();
            assert_eq!(with(Some(copy)), Verdict::Whole);
            std::fs::write(&there, &kept).unwrap();
            is_mixed(with(Some(copy)), name);
            std::fs::write(&here, kept).unwrap();
        }
        assert_eq!(with(None), Verdict::Whole, "a chat with nothing in it");
    }

    /// Not a byte of the vault changes. SQLite folds a left-over `-wal` into the store when somebody opens it
    /// to write, and deletes it, whether or not the key was right. All a look makes is the index SQLite
    /// needs to read one, the `-shm`, which holds nothing of the vault and is made again each time.
    #[test]
    fn a_look_changes_nothing() {
        let (live, dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        vault(live.path());
        let conn = db::open(&live.path().join(DB_FILENAME), KEY).unwrap();
        conn.execute_batch("UPDATE documents SET title = 'Changed since'")
            .unwrap();
        // As PM leaves it when it is killed.
        for name in [DB_FILENAME, "pm.sqlite-wal", "vault-meta.json"] {
            std::fs::copy(live.path().join(name), dir.path().join(name)).unwrap();
        }
        let folder = MARKDOWN_DIRNAME;
        super::super::migrate::copy_tree_verified(
            &live.path().join(folder),
            &dir.path().join(folder),
        )
        .unwrap();
        let files = || {
            let mut all: Vec<_> = std::fs::read_dir(dir.path())
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path.is_file())
                .map(|path| (path.clone(), std::fs::read(path).unwrap()))
                .collect();
            all.sort();
            all
        };
        let shm = dir.path().join("pm.sqlite-shm");
        for wal in [true, false] {
            if !wal {
                drop(db::open(&dir.path().join(DB_FILENAME), KEY).unwrap());
            }
            let before = files();
            let has_wal = before.iter().any(|(p, _)| p.ends_with("pm.sqlite-wal"));
            assert_eq!(has_wal, wal);
            for (key, seen) in [(OTHER, Verdict::Shut), (KEY, Verdict::Whole)] {
                assert_eq!(check(dir.path(), &[key.into()], Look::Store, None), seen);
                assert!(wal || !shm.exists(), "nor that, with nothing to read");
                let _ = std::fs::remove_file(&shm);
                assert!(files() == before, "{wal} {seen:?}");
            }
        }
    }
}
