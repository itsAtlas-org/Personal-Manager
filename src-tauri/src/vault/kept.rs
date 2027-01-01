// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The copy of a vault that a change of its key makes first ([`super::migrate`]), from when it is made
//! until it goes. It can be the only whole copy there is, so there is one rule for getting rid of it: the
//! vault has been opened with its key, and has every file its store names ([`settle`]). In doubt it is
//! put aside instead, under a name that PM never deletes by itself, and the person is told where
//! ([`set_aside`]). A vault that makes room for a new one is kept the same way ([`make_room`]). Deleting
//! what is kept is for the person ([`super::old`]).

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::migrate::{
    backup_dir, clear_journal, remove_tree, rollback_is_owed, store_files, vault_sidecar_files,
};
use super::{load_meta, lock, pointer, whole, KeyMode, DB_FILENAME, MARKDOWN_DIRNAME};
use crate::error::{Error, Result};
use crate::AppState;

/// What the copy is made of, in a file inside it that is written last. Without it nobody can say that a
/// copy is complete: a file that is there says nothing about one that isn't. What else turns up in the
/// folder means nothing, since a file manager leaves files of its own where somebody has looked.
const LIST: &str = "vault-backup-files.json";

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct FileList {
    /// Each file's place in the folder, and its length.
    files: BTreeMap<String, u64>,
}

/// Every file under `folder`, by its place in it.
fn files_in(folder: &Path, under: &Path, files: &mut BTreeMap<String, u64>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(folder.join(under))? {
        let entry = entry?;
        let place = under.join(entry.file_name());
        if entry.path().is_dir() {
            files_in(folder, &place, files)?;
        } else {
            // A name that isn't text, which Linux allows, is written with its odd bytes spelled out.
            let place = place
                .to_str()
                .map_or_else(|| format!("{place:?}"), str::to_owned);
            files.insert(place, std::fs::metadata(entry.path())?.len());
        }
    }
    Ok(())
}

/// Whether there is a file under `folder`, or no telling.
pub(crate) fn may_hold_a_file(folder: &Path) -> bool {
    let mut files = BTreeMap::new();
    folder.exists() && (files_in(folder, Path::new(""), &mut files).is_err() || !files.is_empty())
}

/// The copy is all there: say so. It has been flushed by now, or this would be true sooner than it.
pub(super) fn is_made(backup: &Path) -> Result<()> {
    let mut files = BTreeMap::new();
    files_in(backup, Path::new(""), &mut files)?;
    let json = serde_json::to_vec(&FileList { files })
        .map_err(|e| Error::Other(format!("could not encode {LIST}: {e}")))?;
    super::write_atomic(&backup.join(LIST), &json)?;
    Ok(())
}

/// Whether everything is still there that was when it was made. `None` if nobody has said what that is: an
/// older build made it, or it was never finished. Only a look through it could tell then
/// ([`whole::check`]), and not by everything: a note in plain text can be cut short and still be a note.
pub(super) fn is_complete(backup: &Path) -> Option<bool> {
    let bytes = std::fs::read(backup.join(LIST)).ok()?;
    let list: FileList = serde_json::from_slice(&bytes).ok()?;
    let mut found = BTreeMap::new();
    files_in(backup, Path::new(""), &mut found).ok()?;
    let has = |(place, long): (&String, &u64)| found.get(place) == Some(long);
    Some(list.files.iter().all(has))
}

/// Whether the store, the notes and the photos in the vault at `root` are all in the `copy` of it too, as
/// they are there or cut short: what copying them from there leaves, and nobody has worked in since.
pub(super) fn has_all_of(copy: &Path, root: &Path) -> bool {
    let same = |place: &Path| match is_the_beginning(&root.join(place), &copy.join(place)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => !root.join(place).exists(),
        done => done.unwrap_or(false),
    };
    let [store, wal, _] = store_files(Path::new(""));
    let (folder, mut files) = (root.join(MARKDOWN_DIRNAME), BTreeMap::new());
    same(&store)
        && same(&wal)
        && (!folder.exists() || files_in(&folder, Path::new(""), &mut files).is_ok())
        && files
            .keys()
            .all(|place| same(&Path::new(MARKDOWN_DIRNAME).join(place)))
}

/// Whether the file `part` is as `whole` begins.
fn is_the_beginning(part: &Path, whole: &Path) -> std::io::Result<bool> {
    let (mut part, mut whole) = (File::open(part)?, File::open(whole)?);
    let (mut here, mut there) = (vec![0; 1 << 16], vec![0; 1 << 16]);
    loop {
        let read = part.read(&mut here)?;
        if read == 0 {
            return Ok(true);
        }
        match whole.read_exact(&mut there[..read]) {
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(false),
            done => done?,
        }
        if here[..read] != there[..read] {
            return Ok(false);
        }
    }
}

/// What the names of these folders begin with. One that is to be deleted: nothing needs it any more, or the
/// person has said so.
const DONE: &str = "vault-backup-done-";
/// A copy that is kept until the person deletes it.
pub(super) const KEPT: &str = "vault-copy-kept-";
/// What there was of a vault that made room for its copy, or for a new vault. Kept just the same.
pub(super) const PUT_ASIDE: &str = "vault-put-aside-";
/// Where a vault is while it makes room for a new one, until all of it is there ([`make_room`]).
const ON_ITS_WAY: &str = "vault-going-aside";

fn named(folder: &Path, beginning: &str) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut found: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(beginning))
        .map(|entry| entry.path())
        .collect();
    found.sort();
    found
}

/// Everything in `folder` that PM keeps until the person deletes it.
pub(crate) fn all_kept(folder: &Path) -> Vec<PathBuf> {
    let mut kept = named(folder, KEPT);
    kept.extend(named(folder, PUT_ASIDE));
    kept
}

/// Whether what is kept there is the copy from before a change, not a vault that made room.
pub(crate) fn is_a_copy(kept: &Path) -> bool {
    kept.file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with(KEPT))
}

/// What in `folder` is to be deleted.
pub(crate) fn all_done(folder: &Path) -> Vec<PathBuf> {
    named(folder, DONE)
}

fn list(folders: &[PathBuf]) -> String {
    let folders: Vec<String> = folders.iter().map(|at| at.display().to_string()).collect();
    folders.join(" and ")
}

/// What a vault that has been deleted from `root` leaves there, for the person.
pub(crate) fn left_in(root: &Path) -> Option<String> {
    let left = all_kept(root);
    (!left.is_empty()).then(|| {
        format!(
            "When a change to this vault was interrupted, PM put what was in it aside, in {}. That can hold \
             notes, and it is still there. PM won't delete it, so do that yourself if nobody needs it.",
            list(&left)
        )
    })
}

/// Where the copy from before a change is that isn't in its place any more, for the person.
pub(super) fn where_it_went(data_dir: &Path) -> String {
    match &named(data_dir, KEPT)[..] {
        [] => "The copy from before the change isn't there any more.".into(),
        kept => format!(
            "PM has put the copy from before the change aside. What it keeps is in {}.",
            list(kept)
        ),
    }
}

/// Whether the vault at `at` has a passphrase. Without one its key is this account's, and PM has no way yet
/// to open such a vault but in its place.
pub(crate) fn has_a_passphrase(at: &Path) -> bool {
    matches!(load_meta(at), Ok(Some(meta)) if meta.key_mode == KeyMode::Passphrase)
}

/// How the copy that is still in its place opens, if there is one. In doubt it is what needs more care.
pub(crate) fn mode_of_the_copy(data_dir: &Path) -> Option<KeyMode> {
    let copy = backup_dir(data_dir);
    copy.exists().then(|| match has_a_passphrase(&copy) {
        true => KeyMode::Passphrase,
        false => KeyMode::Device,
    })
}

fn how_to_open(copy: &Path) -> &'static str {
    if has_a_passphrase(copy) {
        " To open it, join that folder in Settings as you would a shared vault, with the passphrase from \
         before the change, and then move the vault to a folder of your own."
    } else {
        " PM can't open it from there yet: its key is only on this device, so don't delete PM's saved keys."
    }
}

/// Of a vault that can't be used, for whoever has its passphrase: the whole copies of it that are kept here,
/// and what to do with them. Nothing if there are none.
pub(super) fn copies_to_join(data_dir: &Path, vault_id: &str) -> Option<String> {
    let mut copies = named(data_dir, KEPT);
    copies.retain(|at| {
        is_complete(at) != Some(false)
            && matches!(load_meta(at), Ok(Some(meta)) if meta.vault_id == vault_id)
    });
    let how = how_to_open(copies.first()?);
    Some(format!(
        "PM has a copy of it from before that change, in {}.{how}",
        list(&copies)
    ))
}

/// Put the copy aside, if there is one. Its new name is flushed before anything goes that would have found
/// it under the old one.
pub(crate) fn set_aside(data_dir: &Path) -> Result<Option<PathBuf>> {
    let backup = backup_dir(data_dir);
    if !backup.exists() {
        return Ok(None);
    }
    let aside = a_free_name(data_dir, KEPT)?;
    move_to(&backup, &aside)?;
    Ok(Some(aside))
}

fn a_free_name(folder: &Path, beginning: &str) -> Result<PathBuf> {
    let today = chrono::Local::now().format("%Y-%m-%d");
    (1..)
        .map(|n| folder.join(format!("{beginning}{today}-{n}")))
        .find(|path| !path.exists())
        .ok_or_else(|| Error::Other("there is no name left for the copy".into()))
}

/// Delete the copy. For who knows that the vault doesn't need it.
pub(super) fn let_go(data_dir: &Path) -> Result<()> {
    let backup = backup_dir(data_dir);
    if backup.exists() {
        to_be_deleted(data_dir, &backup)?;
    }
    let done = all_done(data_dir);
    let delete = move || {
        for copy in done {
            if let Err(e) = remove_tree(&copy) {
                eprintln!("vault: {} is still to be deleted: {e}", copy.display());
            }
        }
    };
    // Nobody waits for that: a large one takes a while, and the next launch goes on with what is left.
    #[cfg(not(test))]
    std::thread::spawn(delete);
    #[cfg(test)]
    delete();
    Ok(())
}

/// Give a folder the name of one that is to be deleted. In one step, so that what is left of it, if deleting
/// it is cut short, isn't taken for what it was.
pub(super) fn to_be_deleted(data_dir: &Path, folder: &Path) -> Result<PathBuf> {
    let done = a_free_name(data_dir, DONE)?;
    move_to(folder, &done)?;
    Ok(done)
}

fn move_to(from: &Path, to: &Path) -> Result<()> {
    let mut tries = 0;
    while let Err(e) = std::fs::rename(from, to) {
        tries += 1;
        // Windows only: whatever looks at every file (antivirus, the search index) can have it open for a
        // moment.
        if !cfg!(windows) || tries == 3 {
            return Err(crate::error::io_at("move the vault's files", from)(e));
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    // It is in its new place before it is out of its old one, if they are two.
    #[cfg(unix)]
    {
        let (new, old) = (to.parent(), from.parent());
        for folder in new.into_iter().chain(old.filter(|_| old != new)) {
            let _ = super::sync_folder(folder);
        }
    }
    super::a_moment();
    Ok(())
}

/// The vault at `root` is open, `conn` is its store: get rid of the copy that a change left, if one did. A
/// vault that has everything doesn't need it any more. If it is of another vault, or has a file that this
/// one should have and doesn't, it is put aside, and what comes back is what the person should be told.
///
/// Nothing while the copy is still to be put back.
pub(crate) fn settle(data_dir: &Path, root: &Path, conn: &Connection) -> Result<Option<String>> {
    let backup = backup_dir(data_dir);
    if !backup.exists() {
        let_go(data_dir)?;
        return Ok(None);
    }
    if rollback_is_owed(data_dir) {
        return Ok(None);
    }
    // PM stopped as it was beginning to make it: there is no store in it and no text.
    if !backup.join(DB_FILENAME).exists() && !backup.join(MARKDOWN_DIRNAME).exists() {
        let_go(data_dir)?;
        return Ok(None);
    }
    let id = |root: &Path| load_meta(root).ok().flatten().map(|meta| meta.vault_id);
    let (of, here) = (id(&backup), id(root));
    if of.is_some() && of == here {
        let gone = whole::missing(conn, root, Some(&backup))?;
        let being_put_back = root.join(whole::BEING_PUT_BACK);
        let why = match gone.first() {
            // A file that was being put back can be there and be cut short.
            None if being_put_back.exists() => "some of the vault's files may be incomplete".into(),
            None => {
                let_go(data_dir)?;
                return Ok(None);
            }
            Some(first) => format!(
                "{} of the vault's files are missing since, {first} for one",
                gone.len()
            ),
        };
        let aside = set_aside(data_dir)?;
        let _ = std::fs::remove_file(being_put_back);
        return Ok(aside.map(|aside| {
            format!(
                "A change to your vault was interrupted, and {why}. PM has kept the copy it made before \
                 that change. It is in {}, and PM won't delete it by itself. You can see it in Settings → \
                 Storage.",
                aside.display()
            )
        }));
    }
    let aside = set_aside(data_dir)?;
    Ok(aside.map(|aside| {
        format!(
            "PM found the copy of a vault that it makes before it changes one, and can't tell that it is of \
             this vault. PM has kept it in {}, and won't delete it by itself. You can see it in Settings → \
             Storage.",
            aside.display()
        )
    }))
}

/// Once a vault has been opened, or couldn't be: get rid of the copy that a change left ([`settle`]), if it is
/// open. And whatever was put aside, by the launch before that or by [`settle`], has its vault's key kept for
/// it from here on, before another can be written under that vault's id.
pub(crate) fn settle_open(state: &AppState, data_dir: &Path) {
    settle_whatever_is_open(state, data_dir);
    super::old::keep_their_keys(data_dir, &crate::secrets::keep_vault_key_for);
    if let Err(e) = crate::closing::settle_open(state) {
        eprintln!("app lock: whether PM closes this vault is settled at the next start: {e}");
    }
}

/// [`settle`] for whichever vault this PM has just opened, if it has. What can't be done now is done when it
/// is opened next.
fn settle_whatever_is_open(state: &AppState, data_dir: &Path) {
    let Ok((root, _)) = state.rules_io() else {
        return;
    };
    let done = state.conn().and_then(|conn| settle(data_dir, &root, &conn));
    if let Err(e) = super::clean_up::settle(data_dir, &root) {
        eprintln!("vault: the clean-up's new key is settled at the next start: {e}");
    }
    match done {
        Ok(told) => state.add_to_vault_notice(told),
        Err(e) => eprintln!("vault: the copy a change left stays for now: {e}"),
    }
}

/// What there is of the vault at `root` but for its settings and its lock. The store is first: a vault
/// without one doesn't open, whatever moving it is cut short after.
fn all_but_the_settings(root: &Path) -> Vec<PathBuf> {
    let mut parts = store_files(root).to_vec();
    parts.push(root.join(MARKDOWN_DIRNAME));
    parts.push(root.join(whole::BEING_PUT_BACK));
    parts.extend(vault_sidecar_files(root));
    parts.retain(|part| part.exists() && *part != super::meta_path(root));
    parts
}

fn move_into(folder: &Path, parts: &[PathBuf]) -> Result<()> {
    for part in parts {
        if let Some(name) = part.file_name() {
            move_to(part, &folder.join(name))?;
        }
    }
    Ok(())
}

/// Put what there is of the vault at `root` aside, in a folder beside it, because its copy is to be there
/// instead: nobody can say what state it is in, or what somebody wrote in it. Its settings and its lock
/// stay, for the next launch to know the vault by.
pub(super) fn set_vault_aside(root: &Path) -> Result<Option<PathBuf>> {
    let parts = all_but_the_settings(root);
    if parts.is_empty() {
        return Ok(None);
    }
    let aside = a_free_name(root, PUT_ASIDE)?;
    std::fs::create_dir(&aside)?;
    let settings = super::meta_path(root);
    if settings.exists() {
        super::write_atomic(&super::meta_path(&aside), &std::fs::read(settings)?)?;
    }
    move_into(&aside, &parts)?;
    Ok(Some(aside))
}

/// Put the whole vault at `root` aside, its settings and its lock too (that can say "half-changed", which
/// the new vault isn't). `None` if there is none.
///
/// It can't half-happen. The parts go one by one into a folder that nothing takes for a vault, and the one
/// step that counts is the last, which gives that folder its name. If one before it fails nothing has been
/// done: what was moved goes back. If PM stops among them, the next launch does that ([`take_back`]).
pub(crate) fn make_room(root: &Path) -> Result<Option<PathBuf>> {
    // An earlier try, if that couldn't be taken back.
    take_back(root)?;
    let mut parts = all_but_the_settings(root);
    parts.extend([lock::lock_path(root), super::meta_path(root)]);
    parts.retain(|part| part.exists());
    if parts.is_empty() {
        return Ok(None);
    }
    let on_its_way = root.join(ON_ITS_WAY);
    let moved = std::fs::create_dir(&on_its_way)
        .map_err(Error::from)
        .and_then(|()| move_into(&on_its_way, &parts))
        .and_then(|()| {
            let aside = a_free_name(root, PUT_ASIDE)?;
            move_to(&on_its_way, &aside)?;
            Ok(aside)
        });
    match moved {
        Ok(aside) => Ok(Some(aside)),
        Err(e) => {
            take_back(root)?;
            Err(Error::Other(format!(
                "{}. So PM put everything back where it was: nothing was deleted, and there is no new vault. \
                 Close other programs that may have the vault open (antivirus, for one), then try again.",
                e.to_string().trim_end_matches('.')
            )))
        }
    }
}

/// Put back what [`make_room`] had moved when it was cut short, before anything looks for the vault at
/// `root`. What comes back is what the person should be told.
pub(super) fn take_back(root: &Path) -> Result<Option<String>> {
    let on_its_way = root.join(ON_ITS_WAY);
    let put_back = || -> Result<Option<String>> {
        let mut parts = Vec::new();
        for part in std::fs::read_dir(&on_its_way)? {
            parts.push(part?.path());
        }
        // A launch makes the folder for the notes, so an empty one there is nobody's.
        if on_its_way.join(MARKDOWN_DIRNAME).exists() {
            let _ = std::fs::remove_dir(root.join(MARKDOWN_DIRNAME));
        }
        let is_there = |part: &PathBuf| part.file_name().is_some_and(|n| root.join(n).exists());
        if parts.iter().any(is_there) {
            // An older PM, which doesn't know this folder, has made another store or vault there since.
            let aside = a_free_name(root, PUT_ASIDE)?;
            move_to(&on_its_way, &aside)?;
            return Ok(Some(format!(
                "PM stopped while it was moving a vault out of the way, and there is another one in its \
                 place by now. What it had moved is in {}, and PM won't delete it by itself. You can see it \
                 in Settings → Storage.",
                aside.display()
            )));
        }
        move_into(root, &parts)?;
        std::fs::remove_dir(&on_its_way)?;
        Ok(None)
    };
    if !on_its_way.exists() {
        return Ok(None);
    }
    put_back().map_err(|e| {
        super::recover::half_changed(
            root,
            format!(
                "PM was moving this vault out of the way, and it can't put everything back yet ({}). Nothing \
                 has been deleted: part of the vault is in {}, and the rest is where it was. Close other \
                 programs that may have it open, then try again.",
                e.to_string().trim_end_matches('.'),
                on_its_way.display()
            ),
        )
    })
}

/// What [`set_vault_aside`] left at `root` when the copy took its place, for the person. Only what it did
/// since `started_at`, when the change began: what an earlier one left has nothing to do with it.
pub(super) fn what_was_there(root: &Path, started_at: &str) -> String {
    let began = chrono::DateTime::parse_from_rfc3339(started_at)
        .map(|at| at.with_timezone(&chrono::Local).format("%Y-%m-%d"));
    let first = began.map_or(PUT_ASIDE.into(), |day| format!("{PUT_ASIDE}{day}"));
    let mut aside = named(root, PUT_ASIDE);
    aside.retain(|path| path.file_name() >= Some(OsStr::new(&first)));
    if aside.is_empty() {
        return String::new();
    }
    format!(
        " What was in the vault's folder until then is in {}, and PM won't delete it. If you have written \
         notes since that change, look for them there.",
        list(&aside)
    )
}

/// Whether a change to the vault stopped and its copy, or the journal that speaks of one, is still there.
pub(crate) fn is_waiting(data_dir: &Path) -> bool {
    backup_dir(data_dir).exists() || rollback_is_owed(data_dir)
}

/// Give up on putting this profile's vault right, before it goes to another one: nothing is deleted, and
/// nothing is tried any more. What comes back is what the person should be told.
pub(crate) fn give_up(data_dir: &Path) -> Result<String> {
    let elsewhere = pointer::load(data_dir)?.map(|pointer| pointer.vault_root);
    // First, while the journal still says that the vault isn't right.
    let copy = set_aside(data_dir)?;
    let vault = match elsewhere {
        Some(root) => Some(root),
        None => make_room(data_dir)?,
    };
    clear_journal(data_dir)?;
    let mut told = "PM has left your vault, and hasn't deleted anything.".to_owned();
    if let Some(vault) = vault {
        told += &format!(
            " The vault is in {}, as the change left it.",
            vault.display()
        );
    }
    told += &match copy {
        Some(copy) => format!(
            " The copy PM made of it before the change is in {}.{}",
            copy.display(),
            how_to_open(&copy)
        ),
        // It can have been put aside by a try before this one that was cut short.
        None => format!(" {}", where_it_went(data_dir)),
    };
    Ok(told)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::migrate::{write_journal, JournalAbout, MigrationJournal, MigrationStage};
    use crate::vault::{store_meta, VaultMeta};

    /// A copy is complete as long as what it was made of is there, whatever else is.
    #[test]
    fn a_strangers_file_doesnt_make_a_copy_incomplete() {
        let dir = tempfile::tempdir().unwrap();
        let backup = dir.path();
        let folder = backup.join(MARKDOWN_DIRNAME);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(backup.join(DB_FILENAME), "store").unwrap();
        std::fs::write(folder.join("a.md"), "Fish.").unwrap();
        assert_eq!(is_complete(backup), None, "nobody has said so");
        is_made(backup).unwrap();
        assert_eq!(is_complete(backup), Some(true));
        for name in [".DS_Store", "vault/.DS_Store", "desktop.ini"] {
            std::fs::write(backup.join(name), "a file manager's").unwrap();
        }
        assert_eq!(is_complete(backup), Some(true));

        std::fs::write(folder.join("a.md"), "Fis").unwrap();
        assert_eq!(is_complete(backup), Some(false), "cut short");
        std::fs::remove_file(folder.join("a.md")).unwrap();
        assert_eq!(is_complete(backup), Some(false), "gone");
        std::fs::write(folder.join("a.md"), "Fish.").unwrap();
        assert_eq!(is_complete(backup), Some(true));
        std::fs::write(backup.join(LIST), "").unwrap();
        assert_eq!(is_complete(backup), None, "with a list that says nothing");
    }

    /// Linux allows a file name that isn't text. It is no reason not to have a list, and counts like any other.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_name_that_is_not_text_is_in_the_list() {
        use std::os::unix::ffi::OsStrExt;
        let dir = tempfile::tempdir().unwrap();
        let odd = |bytes: &[u8]| dir.path().join(std::ffi::OsStr::from_bytes(bytes));
        for name in [&b"fish\xff.md"[..], b"fish\xfe.md"] {
            std::fs::write(odd(name), "Fish.").unwrap();
        }
        is_made(dir.path()).unwrap();
        assert_eq!(is_complete(dir.path()), Some(true));
        std::fs::remove_file(odd(b"fish\xfe.md")).unwrap();
        assert_eq!(is_complete(dir.path()), Some(false));
    }

    /// The one place where a copy is deleted, and what has to be so first.
    #[test]
    fn a_copy_goes_only_when_the_vault_has_everything() {
        let dir = tempfile::tempdir().unwrap();
        let (root, data) = (dir.path().join("root"), dir.path().join("data"));
        let backup = backup_dir(&data);
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE documents(vault_path TEXT); INSERT INTO documents VALUES ('a.md');",
        )
        .unwrap();
        let meta = VaultMeta::new_device();
        let here = root.join(MARKDOWN_DIRNAME).join("a.md");
        let vault_at = |root: &Path, meta: &VaultMeta| {
            std::fs::create_dir_all(root.join(MARKDOWN_DIRNAME)).unwrap();
            std::fs::write(root.join(MARKDOWN_DIRNAME).join("a.md"), "Fish.").unwrap();
            store_meta(root, meta).unwrap();
        };
        let ask = || settle(&data, &root, &conn).unwrap();
        vault_at(&root, &meta);
        assert_eq!(ask(), None, "there is none");

        vault_at(&backup, &meta);
        assert_eq!(ask(), None);
        assert!(!backup.exists() && all_kept(&data).is_empty());

        vault_at(&backup, &meta);
        std::fs::remove_file(&here).unwrap();
        assert!(ask().unwrap().contains("a.md"));
        vault_at(&root, &meta);
        vault_at(&backup, &VaultMeta::new_device());
        assert!(ask()
            .unwrap()
            .contains("can't tell that it is of this vault"));
        assert!(!backup.exists());
        let kept = all_kept(&data);
        assert_eq!(
            kept.len(),
            2,
            "the second didn't take the first one's place"
        );
        for copy in &kept {
            let text = std::fs::read(copy.join(MARKDOWN_DIRNAME).join("a.md"));
            assert_eq!(text.unwrap(), b"Fish.");
        }

        // What was left of one that was being deleted.
        std::fs::create_dir_all(data.join("vault-backup-done-2026-12-24-1")).unwrap();
        assert_eq!(ask(), None);
        assert!(all_done(&data).is_empty());
        assert_eq!(all_kept(&data), kept);

        // One that was only just begun has nothing of anybody's in it.
        std::fs::create_dir_all(&backup).unwrap();
        std::fs::write(crate::vault::meta_path(&backup), "{\"sch").unwrap();
        assert_eq!(ask(), None);
        assert!(!backup.exists());
        assert_eq!(all_kept(&data), kept);

        // Everything is there, but a file can be cut short: it was being put back.
        vault_at(&backup, &meta);
        let mark = root.join(whole::BEING_PUT_BACK);
        std::fs::write(&mark, "").unwrap();
        assert!(ask().unwrap().contains("incomplete"));
        assert_eq!(all_kept(&data).len(), 3);
        assert!(!mark.exists(), "said once");
    }

    /// What a launch put aside has its key kept for it then, and not first when the vault is left: also when
    /// no vault could be opened.
    #[cfg(not(windows))]
    #[test]
    fn a_launch_keeps_the_keys_of_what_was_put_aside() {
        use crate::secrets;
        secrets::pretend_keychain();
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        for n in 1..=2 {
            let meta = VaultMeta::new_device();
            store_meta(&data.join(format!("{PUT_ASIDE}2026-12-25-{n}")), &meta).unwrap();
            let its_own = format!("8{n}").repeat(32);
            secrets::set_cached_vault_key(&meta.vault_id, &its_own).unwrap();
            settle_open(&state, &data);
            let kept = secrets::kept_vault_keys(&meta.vault_id);
            assert_eq!(kept.len(), 1, "{n}");
            assert_eq!(kept[0].expose(), its_own);
            // The second time around with nothing open.
            let _ = state.clear_vault_runtime();
            assert!(state.rules_io().is_err());
        }
    }

    /// A change to the vault at `root` that stopped, and its copy.
    fn stopped(data: &Path, root: &Path) {
        let meta = VaultMeta::new_device();
        for (at, text) in [
            (root, "as the change left it"),
            (&backup_dir(data), "whole"),
        ] {
            std::fs::create_dir_all(at.join(MARKDOWN_DIRNAME)).unwrap();
            std::fs::write(at.join(MARKDOWN_DIRNAME).join("a.md"), text).unwrap();
            std::fs::write(at.join(DB_FILENAME), text).unwrap();
            store_meta(at, &meta).unwrap();
        }
        write_journal(
            data,
            &MigrationJournal {
                stage: MigrationStage::Markdown,
                started_at: String::new(),
                from_root: root.to_path_buf(),
                backup_dir: Some(backup_dir(data)),
                target_location: None,
                instance: None,
                about: Some(JournalAbout {
                    vault_id: meta.vault_id,
                    shared: false,
                }),
            },
        )
        .unwrap();
    }

    fn holds(at: &Path, text: &str) -> bool {
        let note = at.join(MARKDOWN_DIRNAME).join("a.md");
        [note, at.join(DB_FILENAME)]
            .iter()
            .all(|file| std::fs::read_to_string(file).is_ok_and(|found| found == text))
            && load_meta(at).unwrap().is_some()
    }

    /// Leaving a vault that can't be put right deletes nothing, says where everything is, and leaves nothing
    /// for the next launch to go on with.
    #[test]
    fn giving_up_deletes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let (shared, data) = (dir.path().join("shared"), dir.path().join("data"));
        assert!(!is_waiting(&data));

        // Somewhere else: it stays there.
        stopped(&data, &shared);
        pointer::store(&data, &pointer::VaultPointer::new(shared.clone())).unwrap();
        assert!(is_waiting(&data));
        // Until then the copy is what puts it right, whichever vault is open meanwhile and has everything.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE documents(vault_path TEXT)")
            .unwrap();
        assert_eq!(settle(&data, &shared, &conn).unwrap(), None);
        assert!(holds(&backup_dir(&data), "whole"));

        let told = give_up(&data).unwrap();
        let [copy] = &all_kept(&data)[..] else {
            panic!("one copy")
        };
        assert!(holds(copy, "whole") && holds(&shared, "as the change left it"));
        for at in [copy, &shared] {
            assert!(told.contains(&at.display().to_string()), "{told}");
        }
        assert!(!is_waiting(&data));

        // In PM's own folder: it makes room for the new one, and both are kept.
        pointer::retire(&data).unwrap();
        stopped(&data, &data);
        std::fs::write(data.join(whole::BEING_PUT_BACK), "").unwrap();
        // One that is being made private is there already, with its lock.
        let mut left = lock::acquire(&data, "the last run", "Me").unwrap();
        left.half_changed = true;
        std::fs::write(lock::lock_path(&data), serde_json::to_vec(&left).unwrap()).unwrap();
        let before = all_kept(&data);
        let told = give_up(&data).unwrap();
        lock::refuse_half_changed(&data).unwrap();
        assert!(
            !lock::lock_path(&data).exists(),
            "the new vault has no lock"
        );
        let new: Vec<_> = all_kept(&data)
            .into_iter()
            .filter(|at| !before.contains(at))
            .collect();
        assert_eq!(new.len(), 2, "{told}");
        assert!(holds(&new[0], "whole") && holds(&new[1], "as the change left it"));
        assert!(new[1].join(whole::BEING_PUT_BACK).exists());
        for at in &new {
            assert!(told.contains(&at.display().to_string()), "{told}");
        }
        assert!(load_meta(&data).unwrap().is_none() && !data.join(DB_FILENAME).exists());
        assert!(!data.join(whole::BEING_PUT_BACK).exists() && !is_waiting(&data));
        assert!(told.contains("PM can't open it from there yet"), "{told}");

        // They outlive the vault, and whoever deletes that is told.
        assert!(left_in(&data).unwrap().contains(&*new[1].to_string_lossy()));
        assert_eq!(left_in(&shared), None);

        // Cut short once the copy had its new name. It isn't in its place any more, and is still named.
        stopped(&data, &data);
        let aside = set_aside(&data).unwrap().unwrap();
        assert!(is_waiting(&data));
        let told = give_up(&data).unwrap();
        assert!(told.contains(&aside.display().to_string()), "{told}");
    }

    /// A vault with everything a vault can have beside it, and what else PM keeps in the same folder.
    fn a_whole_vault(root: &Path) -> BTreeMap<String, u64> {
        let notes = root.join(MARKDOWN_DIRNAME).join("a project");
        std::fs::create_dir_all(&notes).unwrap();
        std::fs::write(notes.join("a.md"), "Fish.").unwrap();
        store_meta(root, &VaultMeta::new_device()).unwrap();
        let mut files = store_files(root).to_vec();
        files.extend(vault_sidecar_files(root).split_off(1));
        files.extend([lock::lock_path(root), root.join(whole::BEING_PUT_BACK)]);
        for (n, file) in files.iter().enumerate() {
            std::fs::write(file, "x".repeat(n + 1)).unwrap();
        }
        let found = everything_in(root);
        assert_eq!(found.len(), files.len() + 2);
        found
    }

    fn everything_in(folder: &Path) -> BTreeMap<String, u64> {
        let mut files = BTreeMap::new();
        files_in(folder, Path::new(""), &mut files).unwrap();
        files
    }

    /// PM can stop at any step of putting a vault aside: the next launch finds all of it in its place, or all
    /// of it in its new folder.
    #[test]
    fn making_room_is_all_or_nothing_wherever_it_stops() {
        let dir = tempfile::tempdir().unwrap();
        let mut steps = 0;
        for stop in 1.. {
            let root = dir.path().join(stop.to_string());
            let before = a_whole_vault(&root);
            std::fs::create_dir_all(root.join("runtime")).unwrap();
            let mut left = stop;
            super::super::EACH_MOMENT.set(Some(Box::new(move || {
                left -= 1;
                assert!(left > 0, "a power cut");
            })));
            let cut = std::panic::catch_unwind(|| make_room(&root).unwrap());
            super::super::EACH_MOMENT.set(None);
            if let Ok(aside) = cut {
                let aside = aside.unwrap();
                assert_eq!(all_kept(&root), std::slice::from_ref(&aside));
                assert_eq!(everything_in(&aside), before);
                let left: Vec<_> = std::fs::read_dir(&root).unwrap().flatten().collect();
                assert_eq!(left.len(), 2, "that, and the runtime");
                assert_eq!(take_back(&root).unwrap(), None);
                assert!(aside.exists(), "it stays there");
                break;
            }
            steps = stop;
            if let [aside] = &all_kept(&root)[..] {
                assert_eq!(everything_in(aside), before, "{stop}: it was done");
                continue;
            }
            // An older PM, or one that couldn't take it back, makes the folder for the notes.
            std::fs::create_dir_all(root.join(MARKDOWN_DIRNAME)).unwrap();
            assert_eq!(take_back(&root).unwrap(), None);
            assert_eq!(everything_in(&root), before, "{stop}");
            assert!(!root.join(ON_ITS_WAY).exists() && all_kept(&root).is_empty());
        }
        assert_eq!(steps, 12, "each of its eleven parts, and the name");
        assert_eq!(make_room(&dir.path().join("none")).unwrap(), None);
    }

    /// A part that can't be moved: nothing is, and the person is told that nothing was deleted.
    #[cfg(unix)]
    #[test]
    fn a_vault_that_cannot_be_moved_stays_where_it_is() {
        use std::os::unix::fs::PermissionsExt;
        let may_write = |folder: &Path, may: bool| {
            let mode = if may { 0o755 } else { 0o555 };
            std::fs::set_permissions(folder, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("data");
        let before = a_whole_vault(&root);
        // A folder that this account may not change can't be moved into another one.
        may_write(&root.join(MARKDOWN_DIRNAME), false);
        let said = make_room(&root).unwrap_err().to_string();
        assert!(said.contains("nothing was deleted"), "{said}");
        assert!(said.contains("vault: the system refused"), "{said}");
        assert_eq!(everything_in(&root), before);
        assert!(!root.join(ON_ITS_WAY).exists() && all_kept(&root).is_empty());
        may_write(&root.join(MARKDOWN_DIRNAME), true);

        // And when what was moved can't be put back either, PM says so and keeps the vault shut until it is.
        std::fs::create_dir(root.join(ON_ITS_WAY)).unwrap();
        let store = root.join(DB_FILENAME);
        std::fs::rename(&store, root.join(ON_ITS_WAY).join(DB_FILENAME)).unwrap();
        may_write(&root, false);
        for refused in [take_back(&root).map(drop), make_room(&root).map(drop)] {
            let Err(Error::Vault(fault)) = refused else {
                panic!("{refused:?}");
            };
            assert_eq!(fault.code, crate::error::VaultFaultCode::HalfChanged);
            assert!(fault.message.contains("Nothing has been deleted"));
        }
        may_write(&root, true);
        assert_eq!(take_back(&root).unwrap(), None);
        assert_eq!(everything_in(&root), before);
    }

    /// An older PM that is opened in between knows nothing of the folder, finds no store, and makes one when
    /// it is asked to. Neither takes the other's place.
    #[test]
    fn what_was_on_its_way_never_takes_the_place_of_another() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir(root.join(ON_ITS_WAY)).unwrap();
        std::fs::write(root.join(ON_ITS_WAY).join(DB_FILENAME), "the old one").unwrap();
        std::fs::write(root.join(DB_FILENAME), "the new one").unwrap();
        let told = take_back(root).unwrap().unwrap();
        let [aside] = &all_kept(root)[..] else {
            panic!("it isn't kept");
        };
        assert!(told.contains(&*aside.to_string_lossy()), "{told}");
        let text = |at: &Path| std::fs::read_to_string(at.join(DB_FILENAME)).unwrap();
        assert_eq!(
            (&*text(aside), &*text(root)),
            ("the old one", "the new one")
        );
        // It had only just begun.
        std::fs::create_dir(root.join(ON_ITS_WAY)).unwrap();
        assert_eq!(take_back(root).unwrap(), None);
        assert!(!root.join(ON_ITS_WAY).exists() && all_kept(root).len() == 1);
    }

    /// A change that ends well this year says nothing of what one put aside years ago.
    #[test]
    fn only_what_was_put_aside_since_the_change_began_is_named() {
        let dir = tempfile::tempdir().unwrap();
        for day in ["2020-01-01", "2099-01-01"] {
            std::fs::create_dir(dir.path().join(format!("{PUT_ASIDE}{day}-1"))).unwrap();
        }
        let told = what_was_there(dir.path(), "2026-12-24T12:00:00Z");
        assert!(told.contains("2099-01-01-1") && !told.contains("2020"));
        // The journal was lost, so nobody knows when that was.
        assert!(what_was_there(dir.path(), "").contains("2020"));
        assert_eq!(what_was_there(&dir.path().join("none"), ""), "");
    }

    /// Who can't use the vault any more and has its passphrase is shown the whole copies of it, and no other.
    #[test]
    fn a_copy_to_join_is_a_whole_one_of_that_vault() {
        let dir = tempfile::tempdir().unwrap();
        let mut meta = VaultMeta::new_device();
        let ask = |meta: &VaultMeta| copies_to_join(dir.path(), &meta.vault_id);
        assert_eq!(ask(&meta), None);
        for (n, name) in [KEPT, KEPT, PUT_ASIDE].iter().enumerate() {
            let copy = dir.path().join(format!("{name}{n}"));
            std::fs::create_dir(&copy).unwrap();
            std::fs::write(copy.join("a.md"), "Fish.").unwrap();
            store_meta(&copy, &meta).unwrap();
            is_made(&copy).unwrap();
        }
        let first = dir.path().join(format!("{KEPT}0"));
        std::fs::remove_file(first.join("a.md")).unwrap();
        let told = ask(&meta).unwrap();
        assert!(told.contains("vault-copy-kept-1") && told.contains("can't open it"));
        assert!(
            !told.contains("kept-0") && !told.contains("aside"),
            "{told}"
        );
        assert_eq!(ask(&VaultMeta::new_device()), None);
        meta.key_mode = KeyMode::Passphrase;
        let second = dir.path().join(format!("{KEPT}1"));
        std::fs::remove_file(second.join(LIST)).unwrap();
        store_meta(&second, &meta).unwrap();
        assert!(ask(&meta).unwrap().contains("join that folder"));
    }

    /// The commands around this need the app's handle, so what they do in which order is held by text.
    #[test]
    fn a_copy_is_seen_to_before_anything_replaces_its_vault() {
        let vaults = include_str!("../commands/vaults.rs");
        let in_order = |name: &str, steps: &[&str]| {
            let body = &vaults[vaults.find(&format!("fn {name}(")).unwrap()..];
            let body = &body[..body.find("\n}\n").unwrap()];
            let mut from = 0;
            for step in steps {
                let at = body[from..].find(step);
                from += at.unwrap_or_else(|| panic!("{name}: {step} isn't there, or too early"));
            }
        };
        in_order(
            "leave_vault_keep_copy",
            &[
                "claim_vault_change(",
                "if state.is_unlocked() || !vault::kept::is_waiting(",
                "return Err(",
                "kept::give_up(",
                "step_back(",
            ],
        );
        // Before another vault can come to have the id its key is under.
        in_order("step_back", &["keep_their_keys(", "open_own_vault("]);
        in_order(
            "create_replacement_store",
            &["claim_vault_switch(", "kept::set_aside(", "open_own_vault("],
        );
        in_order(
            "open_own_vault",
            &["open_with_kept_key(", "kept::settle_open("],
        );
        in_order(
            "unlock_vault",
            &["migrate::recover_with(", "open_", "kept::settle_open("],
        );
        // A lock that says "half-changed" can have been left for good, so it is looked into first.
        in_order(
            "adopt_shared_vault",
            &["recover::look_before_joining(", "prove_passphrase("],
        );
    }
}
