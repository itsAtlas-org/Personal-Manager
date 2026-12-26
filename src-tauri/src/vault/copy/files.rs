// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The files that go with a store when the whole vault is copied: which they are, and a copy of them that
//! is brought up to date for as long as the vault goes on changing ([`super::Copying::copy_into`]).
//!
//! It may be somebody's only copy, so what is left out of it is only what is known not to be there. A file
//! that can't be read fails the copy, and so does a vault that has gone as a whole: a drive that was pulled
//! out must not read as a vault whose notes were all deleted.

use std::collections::BTreeMap;
use std::fs::{File, Metadata};
use std::io::{Error as IoError, ErrorKind, Result as IoResult};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::super::{a_moment, is_half_written, MARKDOWN_DIRNAME, META_FILENAME};
use crate::backup::strip::Job;
use crate::entities::RULES_FILENAME;
use crate::error::{Error, Result};
use crate::index_only::MANIFEST_FILENAME;

/// A file as a look finds it. While it is found like this, nobody has written to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Found {
    pub(crate) len: u64,
    changed: SystemTime,
}

/// The files of a vault by their path in its folder, with `/` between: what they are called in an archive.
pub(crate) type Files = BTreeMap<String, Found>;

/// Everything of the vault at `root` that goes with its store: its settings, the two files beside it that PM
/// always encrypts, and the folder with the notes, the chats and the photos. An allow-list: what PM can make
/// again (`runtime/`, the squares of the map), what is of this computer (the pointer, the lock) and an old
/// vault beside this one are in no copy. The settings are always there, and the other two only once PM has
/// written them.
///
/// The names are the names in the archive, which a restore puts back as they are and then opens as a vault,
/// so another name for one of them is another format (`backup::manifest::SCHEMA`).
///
/// `go_on` is asked before each file, and an error from it ends the look.
pub(crate) fn durable(root: &Path, job: Job, go_on: &dyn Fn() -> Result<()>) -> Result<Files> {
    let mut files = Files::new();
    let notes = root.join(MARKDOWN_DIRNAME);
    if look_at(&notes, job)?.is_some_and(|it| it.is_dir()) {
        walk(&mut files, &notes, MARKDOWN_DIRNAME, job, go_on)?;
    }
    // The settings last: they are there, so everything else was there to be found.
    for name in [RULES_FILENAME, MANIFEST_FILENAME, META_FILENAME] {
        if let Some(it) = look_at(&root.join(name), job)? {
            files.insert(name.to_string(), found(&it, name, job)?);
        }
    }
    if !files.contains_key(META_FILENAME) {
        return Err(nothing_there(root, job));
    }
    Ok(files)
}

fn walk(
    files: &mut Files,
    folder: &Path,
    called: &str,
    job: Job,
    go_on: &dyn Fn() -> Result<()>,
) -> Result<()> {
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(e) if is_gone(folder, &e) => return Ok(()),
        Err(e) => return Err(unreadable(called, &e, job)),
    };
    for entry in entries {
        go_on()?;
        let entry = entry.map_err(|e| unreadable(called, &e, job))?;
        let name = entry.file_name();
        let name = name.to_str().ok_or_else(|| {
            Error::Other(format!(
                "{}: a file in your vault has a name PM can't copy ({called}/{})",
                job.lead(),
                name.display()
            ))
        })?;
        if is_half_written(name) {
            continue;
        }
        let called = format!("{called}/{name}");
        match look_at(&entry.path(), job)? {
            Some(it) if it.is_dir() => walk(files, &entry.path(), &called, job, go_on)?,
            Some(it) => drop(files.insert(called.clone(), found(&it, &called, job)?)),
            // Deleted since the folder was opened.
            None => {}
        }
    }
    Ok(())
}

fn found(it: &Metadata, called: &str, job: Job) -> Result<Found> {
    Ok(Found {
        len: it.len(),
        changed: it.modified().map_err(|e| unreadable(called, &e, job))?,
    })
}

/// What is at `path`, or `None` when nothing is.
fn look_at(path: &Path, job: Job) -> Result<Option<Metadata>> {
    match std::fs::metadata(path) {
        Ok(it) => Ok(Some(it)),
        Err(e) if is_gone(path, &e) => Ok(None),
        Err(e) => Err(unreadable(&path.display().to_string(), &e, job)),
    }
}

/// Whether `e`, from reading `path`, means that nothing is there. Not when it is a link to what isn't there:
/// that may be on a drive that is away.
fn is_gone(path: &Path, e: &IoError) -> bool {
    e.kind() == ErrorKind::NotFound
        && std::fs::symlink_metadata(path).is_err_and(|e| e.kind() == ErrorKind::NotFound)
}

fn unreadable(what: &str, e: &IoError, job: Job) -> Error {
    Error::Other(format!(
        "{}: PM couldn't read {what} in your vault ({e})",
        job.lead()
    ))
}

fn nothing_there(root: &Path, job: Job) -> Error {
    Error::Other(format!(
        "{}: PM can't find your vault's files any more ({}). If they are on another drive or a shared \
         folder, check that it's connected, then try again.",
        job.lead(),
        root.display()
    ))
}

/// The files of a finished copy, each with the size it has there: what an archive of it is made of, and not
/// of whatever is in the folder by then.
pub(crate) type Listed = BTreeMap<String, u64>;

/// The list of a folder that is laid out as a finished copy, for a test that packs one it made itself.
#[cfg(test)]
pub(crate) fn listed(root: &Path) -> Listed {
    let files = durable(root, Job::Backup, &|| Ok(())).unwrap();
    files.into_iter().map(|(name, it)| (name, it.len)).collect()
}

/// What a file is called in the folder of a copy until all of it is there.
pub(crate) const BEING_COPIED: &str = "being-copied";

/// A copy of a vault's files in the making, under the paths they have in the vault.
pub(super) struct FilesCopy<'a> {
    from: PathBuf,
    to: PathBuf,
    job: Job,
    go_on: &'a dyn Fn() -> Result<()>,
    /// What it is of, each as it was found before it was copied. One that is written to while it is copied
    /// is so found again as another.
    has: Files,
    /// What is in it. That is more than `has` says once a file that has gone from the vault `stays`.
    listed: Listed,
}

impl<'a> FilesCopy<'a> {
    /// Nothing is copied yet.
    pub(super) fn new(from: &Path, to: &Path, job: Job, go_on: &'a dyn Fn() -> Result<()>) -> Self {
        Self {
            from: from.to_path_buf(),
            to: to.to_path_buf(),
            job,
            go_on,
            has: Files::new(),
            listed: Listed::new(),
        }
    }

    /// The files there are now.
    pub(super) fn look(&self) -> Result<Files> {
        let now = durable(&self.from, self.job, self.go_on)?;
        self.check_still_there(has_notes(&self.has))?;
        Ok(now)
    }

    /// Whether the copy is of the files as they were found by this look.
    pub(super) fn is_of(&self, now: &Files) -> bool {
        self.has == *now
    }

    /// Bring the copy up to date with `now`, what the last look found. A file that has gone goes from the
    /// copy too, unless it `stays`. `each` is told how much is done, from 0 to 1, before every file, and an
    /// error from it ends the copy.
    pub(super) fn catch_up(
        &mut self,
        mut now: Files,
        stays: &dyn Fn(&str) -> bool,
        each: &mut dyn FnMut(f32) -> Result<()>,
    ) -> Result<()> {
        let notes = has_notes(&now);
        let not_found = self.listed.keys().filter(|name| !now.contains_key(*name));
        for name in not_found.cloned().collect::<Vec<_>>() {
            if look_at(&self.from.join(&name), self.job)?.is_some() {
                // A look through a folder that is being written to can miss a file that was there all along.
                // It is still what the copy has of it, so that it goes if the next look finds it gone.
                if let Some(found) = self.has.get(&name) {
                    now.insert(name, found.clone());
                }
            } else if !stays(&name) {
                self.take_out(&name)?;
            }
        }
        let news = now
            .iter()
            .filter(|(name, found)| self.has.get(*name) != Some(found));
        let news: Vec<(String, u64)> = news.map(|(name, it)| (name.clone(), it.len)).collect();
        let all: u64 = news.iter().map(|(_, len)| len).sum();
        let mut copied = 0;
        for (name, len) in news {
            each(copied as f32 / all.max(1) as f32)?;
            a_moment();
            match self.copy(&name)? {
                Some(len) => drop(self.listed.insert(name, len)),
                None => {
                    now.remove(&name);
                    if self.listed.contains_key(&name) && !stays(&name) {
                        self.take_out(&name)?;
                    }
                }
            }
            copied += len;
        }
        self.has = now;
        each(1.0)?;
        // A file that has gone may have been the first of all of them to go.
        self.check_still_there(notes)
    }

    fn take_out(&mut self, name: &str) -> Result<()> {
        std::fs::remove_file(self.to.join(name))?;
        self.listed.remove(name);
        Ok(())
    }

    /// Copy one file, and say how long the copy is, or `None` if the file has gone since it was found.
    fn copy(&self, name: &str) -> Result<Option<u64>> {
        let (from, to) = (self.from.join(name), self.to.join(name));
        if let Some(folder) = to.parent() {
            std::fs::create_dir_all(folder)?;
        }
        // Then put in the place of the one before it, which may be one that can't be written to.
        let new = self.to.join(BEING_COPIED);
        match copy_file(&from, &new) {
            Ok(len) => {
                std::fs::rename(&new, &to)?;
                Ok(Some(len))
            }
            Err(e) if is_gone(&from, &e) => Ok(None),
            // Said as a full disk by whoever began this.
            Err(e) if e.kind() == ErrorKind::StorageFull => Err(e.into()),
            Err(e) => Err(unreadable(name, &e, self.job)),
        }
    }

    /// Whether a file of this name is in the copy.
    pub(super) fn has(&self, name: &str) -> bool {
        self.listed.contains_key(name)
    }

    /// The copy is finished: what is in it.
    pub(super) fn into_list(self) -> Listed {
        self.listed
    }

    /// The vault is where it was, and so is its folder of notes, if there were any.
    fn check_still_there(&self, notes: bool) -> Result<()> {
        let is_there = |name: &str| -> Result<bool> {
            Ok(look_at(&self.from.join(name), self.job)?.is_some())
        };
        if is_there(META_FILENAME)? && (!notes || is_there(MARKDOWN_DIRNAME)?) {
            return Ok(());
        }
        Err(self.nothing_there())
    }

    pub(super) fn nothing_there(&self) -> Error {
        nothing_there(&self.from, self.job)
    }

    /// The vault is there, and of all the files its store names not one is. Somebody may have deleted their
    /// only document outside PM, and then this would be said for ever: the Documents tab drops what has gone
    /// from its list, but not when it finds no Markdown at all. A Rebuild does
    /// (`ingest::sweep_after_rebuild`), if there is a folder it can look through. A start makes one.
    pub(super) fn none_of_them_there(&self) -> Error {
        let folder = self.from.join(MARKDOWN_DIRNAME);
        if matches!(look_at(&folder, self.job), Ok(None)) {
            return Error::Other(format!(
                "{}: PM can't find the folder your notes are in, which should be {}. If you moved it or gave \
                 it another name, put it back and try again. If you deleted it yourself, restart PM, which \
                 makes a new one, rebuild the search index in the Documents tab, then try again.",
                self.job.lead(),
                folder.display()
            ));
        }
        Error::Other(format!(
            "{} If you deleted them yourself, rebuild the search index in the Documents tab, then try again.",
            self.nothing_there()
        ))
    }
}

/// Open the file `name` of the finished copy at `root`, which has to be as long as it was then. Another
/// program can clear out a folder that PM works in, and the archive must not be short of a note without a
/// word.
pub(crate) fn open_copied(root: &Path, name: &str, len: u64, job: Job) -> Result<File> {
    let not_as_it_was = |why: String| {
        Error::Other(format!(
            "{}: {name} isn't as it was in the copy PM made of your vault ({why}). Another program may have \
             changed the folder the copy is in ({}). Try again.",
            job.lead(),
            root.display()
        ))
    };
    let file = File::open(root.join(name)).map_err(|e| not_as_it_was(e.to_string()))?;
    let now = file.metadata()?.len();
    if now != len {
        return Err(not_as_it_was(format!("{now} bytes, not {len}")));
    }
    Ok(file)
}

/// Whether there is anything in the folder of notes, chats and photos: the one folder that is on the list.
fn has_notes(files: &Files) -> bool {
    files.keys().any(|name| name.contains('/'))
}

/// What the file that a row of the store calls `vault_path` is called here.
pub(super) fn in_archive(vault_path: &str) -> String {
    format!("{MARKDOWN_DIRNAME}/{vault_path}")
}

/// Copy what is in a file, and say how much that was. On btrfs the two share their blocks until one of them
/// changes.
///
/// Not with `std::fs::copy`, which copies more than that. On macOS a file that is locked in Finder has a copy
/// that is locked, and PM couldn't delete it again. And Windows' own copy may keep others from putting a new
/// file in the place of the one it reads, so that somebody's save fails.
fn copy_file(from: &Path, to: &Path) -> IoResult<u64> {
    let mut from = File::open(from)?;
    let mut new = File::options();
    new.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut new, 0o600);
    std::io::copy(&mut from, &mut new.open(to)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::write_atomic;

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn vault_at(root: &Path) {
        for (name, text) in [
            (META_FILENAME, "{}"),
            (RULES_FILENAME, "rules"),
            ("vault/one.md", "one"),
            ("vault/chats/two.md", "two"),
            ("vault/photos/three.png", "three"),
        ] {
            write(&root.join(name), text);
        }
    }

    const EVERYTHING: [&str; 5] = [
        RULES_FILENAME,
        META_FILENAME,
        "vault/chats/two.md",
        "vault/one.md",
        "vault/photos/three.png",
    ];

    fn look(root: &Path) -> Result<Files> {
        durable(root, Job::Backup, &|| Ok(()))
    }

    fn names(files: &Files) -> Vec<&str> {
        files.keys().map(String::as_str).collect()
    }

    /// Every file under `folder` by its path in it, with what is in it.
    fn contents(folder: &Path) -> BTreeMap<String, String> {
        look(folder)
            .unwrap()
            .into_keys()
            .map(|name| {
                let text = std::fs::read_to_string(folder.join(&name)).unwrap();
                (name, text)
            })
            .collect()
    }

    /// Only what belongs to the vault, and none of what PM is still writing. A person's own file stays in,
    /// whatever it is called.
    #[test]
    fn the_list_holds_what_belongs_to_the_vault() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        vault_at(root);
        assert_eq!(names(&look(root).unwrap()), EVERYTHING);
        for not_ours in [
            "pm.sqlite",
            "pm.sqlite-wal",
            "vault-pointer.json",
            "vault.lock",
            "runtime/venv/pyvenv.cfg",
            "vault-put-aside-2026-12-24-1/vault/old.md",
            "vault/one.md.4711.12.tmp",
            "vault/chats/two.md.pmenc.4711.13.tmp",
        ] {
            write(&root.join(not_ours), "x");
        }
        // The squares of the map, which PM keeps in its own folder: a vault that never moved is there too.
        let map = crate::map_data::testing::kept_square_beside(root);
        assert!(map.len() > 1 && map.iter().all(|file| file.is_file()));
        assert_eq!(names(&look(root).unwrap()), EVERYTHING);
        for ours in [
            "vault/notes.tmp",
            "vault/deep/er/still.txt",
            "vault/.hidden",
        ] {
            write(&root.join(ours), "x");
        }
        let all = look(root).unwrap();
        assert_eq!(all.len(), EVERYTHING.len() + 3);
        assert_eq!(all["vault/one.md"].len, 3);
        // One that is told to stop ends between two files.
        let stopped = durable(root, Job::Backup, &|| Err(Error::Other("stop".into())));
        assert_eq!(stopped.unwrap_err().to_string(), "stop");
    }

    /// A vault with no notes yet is one. A folder with no vault in it isn't.
    #[test]
    fn a_vault_has_its_settings() {
        let dir = tempfile::tempdir().unwrap();
        let refused = look(dir.path()).unwrap_err().to_string();
        assert!(refused.starts_with("nothing was saved: PM can't find your vault's files"));
        write(&dir.path().join("vault/one.md"), "one");
        look(dir.path()).unwrap_err();
        std::fs::remove_dir_all(dir.path().join("vault")).unwrap();
        write(&dir.path().join(META_FILENAME), "{}");
        assert_eq!(names(&look(dir.path()).unwrap()), [META_FILENAME]);
    }

    /// What can't be read is there all the same.
    #[cfg(unix)]
    #[test]
    fn what_cannot_be_read_is_not_left_out_in_silence() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault-root");
        vault_at(&root);
        // On another drive, which is away.
        let link = root.join("vault/elsewhere");
        symlink(dir.path().join("away"), &link).unwrap();
        let refused = look(&root).unwrap_err().to_string();
        assert!(refused.contains("elsewhere"), "{refused}");
        std::fs::create_dir(dir.path().join("away")).unwrap();
        write(&dir.path().join("away/far.md"), "far");
        assert!(look(&root).unwrap().contains_key("vault/elsewhere/far.md"));

        let shut = |path: &Path, mode| {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        shut(&root.join("vault/chats"), 0o000);
        let refused = look(&root).unwrap_err().to_string();
        shut(&root.join("vault/chats"), 0o700);
        assert!(refused.contains("chats"), "{refused}");

        shut(&root.join("vault/one.md"), 0o000);
        let to = dir.path().join("copy");
        let mut copy = FilesCopy::new(&root, &to, Job::Export, &|| Ok(()));
        let refused = copy.catch_up(copy.look().unwrap(), &|_| false, &mut |_| Ok(()));
        let refused = refused.unwrap_err().to_string();
        let why = "the export wasn't finished: PM couldn't read vault/one.md";
        assert!(refused.starts_with(why), "{refused}");
    }

    /// The copy follows what is done in the vault: files that come, change and go. One that goes after it was
    /// found has gone, and so has its older version, unless that is to stay.
    #[test]
    fn a_copy_catches_up_with_the_vault() {
        let dir = tempfile::tempdir().unwrap();
        let (root, to) = (dir.path().join("vault-root"), dir.path().join("copy"));
        vault_at(&root);
        let go_on = || Ok(());
        let mut copy = FilesCopy::new(&root, &to, Job::Backup, &go_on);
        let none = |_: &str| false;
        let quiet = &mut |_: f32| Ok(());

        let mut told = Vec::new();
        let first = copy.look().unwrap();
        assert!(!copy.is_of(&first));
        let tell = &mut |done| {
            told.push(done);
            Ok(())
        };
        copy.catch_up(first, &none, tell).unwrap();
        assert!(told.windows(2).all(|two| two[0] < two[1]), "{told:?}");
        assert_eq!((told[0], told.len()), (0.0, EVERYTHING.len() + 1));
        assert_eq!(told.last(), Some(&1.0));
        assert_eq!(contents(&to), contents(&root));
        assert!(copy.is_of(&copy.look().unwrap()));

        // Nothing is copied twice.
        let mut asked = 0;
        let count = &mut |_| {
            asked += 1;
            Ok(())
        };
        copy.catch_up(copy.look().unwrap(), &none, count).unwrap();
        assert_eq!(asked, 1);

        write_atomic(&root.join("vault/one.md"), b"another").unwrap();
        write(&root.join("vault/new.md"), "new");
        std::fs::remove_file(root.join("vault/chats/two.md")).unwrap();
        let now = copy.look().unwrap();
        assert!(!copy.is_of(&now));
        copy.catch_up(now, &none, quiet).unwrap();
        assert_eq!(contents(&to), contents(&root));
        assert!(copy.has(&in_archive("new.md")) && !copy.has(&in_archive("chats/two.md")));

        // Found, and gone by its turn: one that is new, and one that has changed.
        for stays in [false, true] {
            write(&root.join("vault/brief.md"), "brief");
            write(&root.join("vault/one.md"), "a third one");
            let now = copy.look().unwrap();
            for name in ["vault/brief.md", "vault/one.md"] {
                std::fs::remove_file(root.join(name)).unwrap();
            }
            copy.catch_up(now, &|_| stays, quiet).unwrap();
            assert_eq!(to.join("vault/one.md").exists(), stays);
            assert!(!to.join("vault/brief.md").exists());
            assert!(copy.is_of(&copy.look().unwrap()));
            write(&root.join("vault/one.md"), "one");
            copy.catch_up(copy.look().unwrap(), &none, quiet).unwrap();
            assert_eq!(contents(&to), contents(&root));
        }
        std::fs::remove_file(root.join("vault/one.md")).unwrap();
        copy.catch_up(copy.look().unwrap(), &|_| true, quiet)
            .unwrap();
        assert!(to.join("vault/one.md").exists());
    }

    /// A look can miss a file that is there. The copy keeps it, and still knows of it, so that it doesn't stay
    /// for good when it is deleted before the next look. And the list says what is in the folder, always.
    #[test]
    fn a_file_that_a_look_missed_is_not_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        let (root, to) = (dir.path().join("vault-root"), dir.path().join("copy"));
        vault_at(&root);
        let go_on = || Ok(());
        let mut copy = FilesCopy::new(&root, &to, Job::Backup, &go_on);
        let quiet = &mut |_: f32| Ok(());
        copy.catch_up(copy.look().unwrap(), &|_| false, quiet)
            .unwrap();
        assert_eq!(copy.listed, listed(&to));

        let mut now = copy.look().unwrap();
        now.remove("vault/one.md").unwrap();
        assert!(!copy.is_of(&now));
        copy.catch_up(now, &|_| false, quiet).unwrap();
        assert!(copy.has("vault/one.md") && copy.is_of(&copy.look().unwrap()));
        assert_eq!(copy.listed, listed(&to));

        std::fs::remove_file(root.join("vault/one.md")).unwrap();
        let now = copy.look().unwrap();
        assert!(!copy.is_of(&now), "it would stay in the copy");
        copy.catch_up(now, &|_| false, quiet).unwrap();
        assert!(!copy.has("vault/one.md") && !to.join("vault/one.md").exists());

        // One that has gone and is to stay is on the list, and one that never came isn't.
        write(&root.join("vault/brief.md"), "brief");
        let now = copy.look().unwrap();
        for name in ["vault/brief.md", "vault/chats/two.md"] {
            std::fs::remove_file(root.join(name)).unwrap();
        }
        let mut later = copy.look().unwrap();
        later.insert("vault/brief.md".into(), now["vault/brief.md"].clone());
        copy.catch_up(later, &|name| name.ends_with("two.md"), quiet)
            .unwrap();
        assert!(copy.has("vault/chats/two.md") && !copy.has("vault/brief.md"));
        assert_eq!(copy.into_list(), listed(&to));
    }

    /// The copy is as long as what was read, not as what was found: another program can write to a plain note
    /// in between.
    #[test]
    fn the_list_says_how_long_the_copy_is() {
        let dir = tempfile::tempdir().unwrap();
        let (root, to) = (dir.path().join("vault-root"), dir.path().join("copy"));
        vault_at(&root);
        let go_on = || Ok(());
        let mut copy = FilesCopy::new(&root, &to, Job::Backup, &go_on);
        let now = copy.look().unwrap();
        write(&root.join("vault/one.md"), "longer than it was");
        copy.catch_up(now, &|_| false, &mut |_| Ok(())).unwrap();
        assert!(!copy.is_of(&copy.look().unwrap()));
        assert_eq!(copy.into_list()["vault/one.md"], 18);
    }

    /// A drive that is pulled out takes everything along, whenever that is, and nothing of it reads as
    /// "deleted".
    #[test]
    fn a_vault_that_goes_as_a_whole_is_not_an_empty_one() {
        let gone = "nothing was saved: PM can't find your vault's files any more";
        for what in ["", "vault", META_FILENAME] {
            for found in [
                "again, after they were copied",
                "and one of them is new",
                "first",
            ] {
                let dir = tempfile::tempdir().unwrap();
                let (root, to) = (dir.path().join("vault-root"), dir.path().join("copy"));
                vault_at(&root);
                let go_on = || Ok(());
                let mut copy = FilesCopy::new(&root, &to, Job::Backup, &go_on);
                let quiet = &mut |_: f32| Ok(());
                if found != "first" {
                    copy.catch_up(copy.look().unwrap(), &|_| false, quiet)
                        .unwrap();
                    write(&root.join("vault/new.md"), "new");
                }
                let now = copy.look().unwrap();
                std::fs::rename(root.join(what), dir.path().join("away")).unwrap();
                let refused = if found.starts_with("again") {
                    copy.look().unwrap_err()
                } else {
                    copy.catch_up(now, &|_| false, quiet).unwrap_err()
                };
                let refused = refused.to_string();
                assert!(refused.starts_with(gone), "{what:?}, {found}: {refused}");
            }
        }
    }

    /// A file that can't be written to is copied like any other, again when somebody has put another in its
    /// place, and the copy of it can be deleted.
    #[test]
    fn a_file_that_is_read_only_is_copied_again() {
        let dir = tempfile::tempdir().unwrap();
        let (root, to) = (dir.path().join("vault-root"), dir.path().join("copy"));
        vault_at(&root);
        let go_on = || Ok(());
        let mut copy = FilesCopy::new(&root, &to, Job::Backup, &go_on);
        for text in ["mine", "mine again"] {
            let note = root.join("vault/one.md");
            std::fs::remove_file(&note).unwrap();
            write(&note, text);
            let mut only_read = std::fs::metadata(&note).unwrap().permissions();
            only_read.set_readonly(true);
            std::fs::set_permissions(&note, only_read).unwrap();
            copy.catch_up(copy.look().unwrap(), &|_| false, &mut |_| Ok(()))
                .unwrap();
            assert_eq!(contents(&to)["vault/one.md"], text);
            let copied = std::fs::metadata(to.join("vault/one.md")).unwrap();
            assert!(!copied.permissions().readonly());
        }
        std::fs::remove_dir_all(&to).unwrap();
    }

    /// A backup's look at the disk knows the volume of an ordinary folder. Here and not in `hardware`, whose
    /// tests CI doesn't run on Windows, where the two ways a path is written used to hide every volume.
    #[cfg(windows)]
    #[test]
    fn the_volume_of_a_folder_is_known() {
        let dir = tempfile::tempdir().unwrap();
        let volume = crate::hardware::volume_of(dir.path());
        assert!(volume.is_some_and(|volume| volume.free > 0));
    }

    /// "Locked" in Finder, a file can be neither changed nor deleted. The copy of it can.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_locked_file_has_a_copy_that_is_not() {
        let dir = tempfile::tempdir().unwrap();
        let (note, copy) = (dir.path().join("note.md"), dir.path().join("copy.md"));
        write(&note, "mine");
        let lock = |how: &str| {
            let done = std::process::Command::new("/usr/bin/chflags")
                .arg(how)
                .arg(&note)
                .status();
            assert!(done.unwrap().success());
        };
        lock("uchg");
        copy_file(&note, &copy).unwrap();
        let deleted = std::fs::remove_file(&copy);
        lock("nouchg");
        deleted.unwrap();
    }

    /// A save isn't kept from putting its file in place by the copy that is reading the one before it, and
    /// what is copied is one or the other.
    #[test]
    fn a_file_is_saved_while_it_is_copied() {
        let dir = tempfile::tempdir().unwrap();
        let (note, copy) = (dir.path().join("note.md"), dir.path().join("copy.md"));
        let text = |n: usize| format!("{n:05} ").repeat(50_000 + n);
        write_atomic(&note, text(0).as_bytes()).unwrap();
        let saved = std::sync::atomic::AtomicBool::new(false);
        std::thread::scope(|threads| {
            threads.spawn(|| {
                for n in 1..60 {
                    write_atomic(&note, text(n).as_bytes()).unwrap();
                }
                saved.store(true, std::sync::atomic::Ordering::SeqCst);
            });
            let mut last = 0;
            while !saved.load(std::sync::atomic::Ordering::SeqCst) {
                copy_file(&note, &copy).unwrap();
                let copied = std::fs::read_to_string(&copy).unwrap();
                let n = copied[..5].parse().unwrap();
                assert!(n >= last && copied == text(n), "{n} is half of it");
                last = n;
            }
        });
    }
}
