// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Recovery over real stores in real folders, looked at with [`whole::check`] itself. That every point where
//! a change can really stop is covered is `ingest::key_change_tests`' business; here it is what may be found.

use super::super::migrate::{
    copy_tree_verified, copy_vault_artifacts, forget_a_move, rollback_is_owed, JournalAbout,
    JOURNAL_FILENAME,
};
use super::*;
use crate::vault::{master_from_db_key_hex, store_meta, verifier, VaultMeta, MARKDOWN_DIRNAME};

const BOTH: [bool; 2] = [false, true];

fn every_find() -> Vec<Found> {
    let mut all = Vec::new();
    for says in [Says::Whole, Says::Owed, Says::Moved, Says::NotMoved] {
        for shared in [None, Some(false), Some(true)] {
            for backup in [
                Backup::Complete,
                Backup::Unproven,
                Backup::Damaged,
                Backup::Gone,
            ] {
                for lock in [
                    Lock::Nobody,
                    Lock::OurWord,
                    Lock::Ours,
                    Lock::Stale,
                    Lock::Live,
                    Lock::Unreadable,
                ] {
                    for bits in 0..64 {
                        let bit = |n: usize| BOTH[(bits >> n) & 1];
                        all.push(Found {
                            says,
                            shared,
                            there: bit(0),
                            done: bit(1),
                            has_store: bit(2),
                            backup,
                            lock,
                            arrived: bit(3),
                            taken: bit(4),
                            private: bit(5),
                        });
                    }
                }
            }
        }
    }
    all
}

/// Every combination of what can be found: which ones may lead to a vault being deleted without another
/// look, and that each row of the table is what happens.
#[test]
fn the_whole_table() {
    let mut seen = std::collections::HashSet::new();
    for found in every_find() {
        let next = what_to_do(&found);
        seen.insert(format!("{next:?}"));
        let Found { says, shared, .. } = found;
        let somebody_there = matches!(found.lock, Lock::Live | Lock::Unreadable);
        let may = match next {
            // Deletes the vault, for a complete copy of it.
            Do::PutBack => {
                says == Says::Owed
                    && found.there
                    && !found.done
                    && found.backup == Backup::Complete
                    && match shared {
                        Some(true) => found.lock == Lock::OurWord,
                        Some(false) => !somebody_there && found.lock != Lock::Stale,
                        None => found.lock == Lock::OurWord,
                    }
            }
            // Deletes the vault that was moved from.
            Do::ClearOldPlace => {
                says == Says::Moved
                    && found.arrived
                    && !somebody_there
                    && match shared {
                        Some(true) => found.lock == Lock::OurWord,
                        Some(false) => found.lock != Lock::Stale,
                        None => found.private,
                    }
            }
            // Deletes a copy of a vault that is still where it was, and that nobody has opened there.
            Do::DropCopy => {
                says == Says::NotMoved && found.there && found.has_store && !found.taken
            }
            // Takes the lock's word away, which has to be there for that, and lets the vault be opened.
            Do::Tidy => match says {
                Says::Owed => found.done || shared.is_none() && found.backup == Backup::Gone,
                Says::Moved => found.arrived,
                Says::Whole if found.there => found.backup == Backup::Gone,
                _ => found.there || shared != Some(true),
            },
            Do::AskTheStore => says == Says::Whole && found.there,
            Do::AskTheVault => says == Says::Owed && found.there && found.lock != Lock::Live,
            Do::WaitForTheVault | Do::WaitForThem => says == Says::Owed,
            Do::Later => says != Says::Owed,
        };
        assert!(may, "{next:?} for {found:?}");
    }
    assert_eq!(seen.len(), 9, "{seen:?}");
}

/// The key the vault had before the change, and the one it was to get.
const OLD: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const NEW: &str = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
const US: &str = "the last run";
const THEIRS: &str = "their work";

/// What is in the vault, or in a copy of it: the notes that the store names.
type Notes = Vec<(String, String)>;

fn notes(of: &[(&str, &str)]) -> Notes {
    of.iter()
        .map(|(name, text)| ((*name).to_owned(), (*text).to_owned()))
        .collect()
}

/// A vault with a note in it that nobody has written in for years, gone from its folder since.
fn make_vault(root: &Path, meta: &VaultMeta, notes: &Notes) {
    std::fs::create_dir_all(root.join(MARKDOWN_DIRNAME)).unwrap();
    let conn = crate::db::open_snapshot(&root.join(DB_FILENAME), OLD).unwrap();
    conn.execute_batch("CREATE TABLE documents(vault_path TEXT NOT NULL)")
        .unwrap();
    for (name, _) in notes {
        conn.execute("INSERT INTO documents VALUES (?1)", [name])
            .unwrap();
    }
    write_all(root, notes);
    store_meta(root, meta).unwrap();
}

fn write_all(root: &Path, notes: &Notes) {
    for (name, text) in notes {
        std::fs::write(root.join(MARKDOWN_DIRNAME).join(name), text).unwrap();
    }
}

fn before() -> Notes {
    notes(&[("a.md", "before"), ("b.md", "before"), ("c.md", "before")])
}

/// A shared vault's settings, which say which key is right.
fn settings(key: &str) -> VaultMeta {
    let mut meta = VaultMeta::new_device();
    meta.key_mode = KeyMode::Passphrase;
    meta.vault_id = "the vault".into();
    meta.verifier = Some(verifier::build(&master_from_db_key_hex(key).unwrap()).unwrap());
    meta
}

/// How far the change to the vault had got, or what has been done to it since.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum At {
    /// Nothing had changed yet, or it has all been undone.
    TheStart,
    /// The store is in the new key.
    HalfWay,
    /// And everything else.
    TheEnd,
    /// The backup was being put back: the store is, and of the notes only one.
    PuttingBack,
    /// By a build that didn't say so in the vault.
    OldPuttingBack,
    /// It is as at the start, and somebody has written in it since.
    TheirWork,
    /// And then the store was lost: a power cut left an empty file.
    ThenEmptied,
}

/// Which copy there is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Copy {
    Complete,
    /// Made by an older build.
    NoList,
    /// The person has had a look at it with their file manager.
    LookedAt,
    HalfDeleted,
    Gone,
}

/// A change to a vault that stopped, in a folder outside PM's own.
struct Stopped {
    dir: tempfile::TempDir,
    journal: Option<MigrationJournal>,
    /// Whether PM has the keys to look with.
    has_keys: bool,
}

impl Stopped {
    /// One that names its backup.
    fn new(shared: Option<bool>, at: At, copy: Copy) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("shared");
        make_vault(&root, &settings(OLD), &before());
        let this = Self {
            journal: Some(MigrationJournal {
                stage: MigrationStage::Markdown,
                started_at: "2026-12-24T00:00:00Z".into(),
                from_root: root,
                backup_dir: Some(backup_dir(&dir.path().join("data"))),
                target_location: None,
                instance: shared.map(|_| US.into()),
                about: shared.map(|shared| JournalAbout {
                    vault_id: "the vault".into(),
                    shared,
                }),
            }),
            has_keys: true,
            dir,
        };
        this.make_copy(copy);
        this.get_to(at);
        if shared == Some(true) {
            this.lock(US, "Me", true, 0);
        }
        this.with(|_| {})
    }

    fn make_copy(&self, copy: Copy) {
        let backup = self.backup();
        if copy == Copy::Gone {
            return;
        }
        copy_vault_artifacts(self.root(), &backup).unwrap();
        if copy != Copy::NoList {
            kept::is_made(&backup).unwrap();
        }
        match copy {
            Copy::LookedAt => std::fs::write(backup.join(".DS_Store"), "Finder's").unwrap(),
            Copy::HalfDeleted => {
                std::fs::remove_file(backup.join(MARKDOWN_DIRNAME).join("b.md")).unwrap();
            }
            _ => {}
        }
    }

    fn get_to(&self, at: At) {
        let folder = self.root().join(MARKDOWN_DIRNAME);
        let rekey = || {
            let conn = crate::db::open_snapshot(&self.root().join(DB_FILENAME), OLD).unwrap();
            crate::db::rekey(&conn, NEW).unwrap();
        };
        match at {
            At::TheStart => {}
            At::HalfWay => rekey(),
            At::TheEnd => {
                rekey();
                store_meta(self.root(), &settings(NEW)).unwrap();
            }
            At::PuttingBack | At::OldPuttingBack => {
                std::fs::remove_file(folder.join("b.md")).unwrap();
                std::fs::write(folder.join("c.md"), "bef").unwrap();
                std::fs::remove_file(folder.join("c.md")).unwrap();
                if at == At::PuttingBack {
                    std::fs::write(self.root().join(whole::BEING_PUT_BACK), "").unwrap();
                }
            }
            At::TheirWork | At::ThenEmptied => {
                std::fs::write(folder.join("a.md"), THEIRS).unwrap();
                if at == At::ThenEmptied {
                    std::fs::write(self.root().join(DB_FILENAME), "").unwrap();
                }
            }
        }
    }

    /// Whether what somebody wrote in the vault since is anywhere on the disk.
    fn has_their_work(&self) -> bool {
        fn is_in(folder: &Path) -> bool {
            std::fs::read_dir(folder).unwrap().any(|entry| {
                let path = entry.unwrap().path();
                match path.is_dir() {
                    true => is_in(&path),
                    false => std::fs::read(&path).is_ok_and(|bytes| bytes == THEIRS.as_bytes()),
                }
            })
        }
        is_in(self.dir.path())
    }

    /// The same with another journal.
    fn with(mut self, edit: impl FnOnce(&mut MigrationJournal)) -> Self {
        let data_dir = self.data_dir();
        if let Some(journal) = &mut self.journal {
            edit(journal);
            write_journal(&data_dir, journal).unwrap();
        }
        self
    }

    /// The same with the journal lost, or cut short.
    fn without_a_journal(mut self, cut_short: bool) -> Self {
        clear_journal(&self.data_dir()).unwrap();
        if cut_short {
            std::fs::write(self.data_dir().join(JOURNAL_FILENAME), "{\"sta").unwrap();
        } else if let Some(journal) = &mut self.journal {
            journal.backup_dir = None;
        }
        self
    }

    fn data_dir(&self) -> PathBuf {
        self.dir.path().join("data")
    }

    fn root(&self) -> &Path {
        &self.journal.as_ref().unwrap().from_root
    }

    fn backup(&self) -> PathBuf {
        backup_dir(&self.data_dir())
    }

    fn lock(&self, instance: &str, profile: &str, half_changed: bool, secs_ago: u64) {
        let mut lock = lock::acquire(self.root(), instance, profile).unwrap();
        lock.half_changed = half_changed;
        lock.heartbeat_ms -= secs_ago * 1000;
        let json = serde_json::to_vec(&lock).unwrap();
        std::fs::write(self.lock_file(), json).unwrap();
    }

    fn lock_file(&self) -> PathBuf {
        self.root().join("vault.lock")
    }

    fn keys(&self) -> Vec<crate::secret::Secret> {
        if self.has_keys {
            vec![OLD.into(), NEW.into()]
        } else {
            Vec::new()
        }
    }

    /// The next launch, and then its window, if it leaves the work to that.
    fn next_launch(&self) -> Result<Option<String>> {
        self.next_launch_at(self.root())
    }

    fn next_launch_at(&self, now: &Path) -> Result<Option<String>> {
        let theirs = lock::read_lock(self.root()).ok().flatten();
        if theirs.is_some_and(|lock| {
            lock.instance_id != US && lock::now_ms().abs_diff(lock.heartbeat_ms) < 30_000
        }) {
            lock::somebody_goes_on_beating(self.root());
        }
        let journal = std::fs::read(self.data_dir().join(JOURNAL_FILENAME)).ok();
        let found = self.whole_ones();
        let done = match self.ask(now, false) {
            Err(Error::Vault(fault)) if fault.code == VaultFaultCode::PuttingRight => {
                let still = std::fs::read(self.data_dir().join(JOURNAL_FILENAME)).ok();
                assert_eq!(
                    (still, self.whole_ones()),
                    (journal, found),
                    "it only says so"
                );
                self.ask(now, true)
            }
            done => done,
        };
        lock::MEANWHILE.set(None);
        done
    }

    fn ask(&self, now: &Path, patient: bool) -> Result<Option<String>> {
        let ask = Asking {
            now_at: &|| Ok(now.to_path_buf()),
            look: &|root, look, other| {
                assert!(patient || look == Look::Store, "that takes long");
                whole::check(root, &self.keys(), look, other)
            },
            may_look: &|left| left.instance_id == US,
            patient,
        };
        recover_in(&self.data_dir(), &ask)
    }

    /// Every whole vault on this disk, wherever it is, by what is in it.
    fn whole_ones(&self) -> Vec<(PathBuf, Notes)> {
        let mut places = vec![
            self.root().to_path_buf(),
            self.backup(),
            self.dir.path().join("moved"),
        ];
        places.extend(kept::all_kept(&self.data_dir()));
        places
            .into_iter()
            .filter(|at| {
                let keys = [OLD.into(), NEW.into()];
                whole::check(at, &keys, Look::Everything, None) == Verdict::Whole
            })
            .map(|at| {
                let texts = notes_in(&at);
                (at, texts)
            })
            .collect()
    }

    /// The person is told so, and everything is still there for the next try.
    fn is_left_alone(&self, words: &str) {
        let journal = std::fs::read(self.data_dir().join(JOURNAL_FILENAME)).ok();
        let (found, files) = (self.whole_ones(), notes_in(self.root()));
        for _ in 0..2 {
            let done = self.next_launch();
            let Err(Error::Vault(fault)) = done else {
                panic!("{done:?}");
            };
            assert_eq!(fault.code, VaultFaultCode::HalfChanged);
            assert!(fault.message.contains(words), "{}", fault.message);
            let still = std::fs::read(self.data_dir().join(JOURNAL_FILENAME)).ok();
            assert_eq!((still, self.whole_ones()), (journal.clone(), found.clone()));
            assert_eq!(notes_in(self.root()), files);
        }
    }

    /// The vault has been opened, and nothing of the change is left.
    fn is_over(&self) {
        assert!(!rollback_is_owed(&self.data_dir()));
        assert!(read_journal(&self.data_dir()).unwrap().is_none());
        let told = self.open();
        assert_eq!(told, None);
        assert!(!self.backup().exists());
    }

    /// Open the vault as a launch does after this.
    fn open(&self) -> Option<String> {
        let conn = [OLD, NEW]
            .iter()
            .find_map(|key| crate::db::open_snapshot(&self.root().join(DB_FILENAME), key).ok());
        kept::settle(&self.data_dir(), self.root(), &conn.unwrap()).unwrap()
    }
}

fn notes_in(root: &Path) -> Notes {
    let Ok(entries) = std::fs::read_dir(root.join(MARKDOWN_DIRNAME)) else {
        return Vec::new();
    };
    let mut all: Notes = entries
        .map(|entry| entry.unwrap())
        .map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            (name, std::fs::read_to_string(entry.path()).unwrap())
        })
        .collect();
    all.sort();
    all
}

/// What this is all for. Whatever is found, a launch never ends with less than it began with: if there was
/// a whole vault or a whole copy of one on the disk there still is, with what somebody wrote in it since,
/// and also after the vault has been opened. And a vault that is let open is a whole one, or its backup is
/// kept.
#[test]
fn a_whole_copy_is_never_the_last_one() {
    use Journal::{CutShort, Lost, Names, NamesNone};
    use MigrationStage::{Finalizing, Markdown, Rekeying};
    // SQLCipher writes three lines for every wrong key.
    let quiet = rusqlite::Connection::open_in_memory().unwrap();
    let _ = quiet.query_row("PRAGMA cipher_log_level = NONE", [], |_| Ok(()));
    // Side by side, because PM's own flushes are real here and it is them this waits for: one after the
    // other it took up to 20 minutes on Windows. Only six at once, since other tests are timed meanwhile.
    // Every vault has a folder of its own, and what the lock is told to do meanwhile is kept by thread.
    let (looked, refused) = std::thread::scope(|scope| {
        let mut parts = Vec::new();
        for journal in [
            Lost,
            CutShort,
            NamesNone(Rekeying),
            NamesNone(Finalizing),
            Names(Markdown),
            Names(Finalizing),
        ] {
            parts.push(scope.spawn(move || {
                [None, Some(false), Some(true)].map(|shared| never_the_last_one(journal, shared))
            }));
        }
        parts
            .into_iter()
            .flat_map(|part| {
                part.join()
                    .unwrap_or_else(|why| std::panic::resume_unwind(why))
            })
            .fold((0, 0), |sum, one| (sum.0 + one.0, sum.1 + one.1))
    });
    assert!(looked > 5000 && refused > 500, "{looked} {refused}");
}

/// What the journal of a change that stopped may look like.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Journal {
    Lost,
    CutShort,
    NamesNone(MigrationStage),
    Names(MigrationStage),
}

/// Every vault with this journal: how many there were, and how many of them were left alone.
fn never_the_last_one(journal: Journal, shared: Option<bool>) -> (u32, u32) {
    use Journal::{CutShort, Lost, Names, NamesNone};
    let (mut looked, mut refused) = (0, 0);
    for at in [
        At::TheStart,
        At::HalfWay,
        At::TheEnd,
        At::PuttingBack,
        At::OldPuttingBack,
        At::TheirWork,
        At::ThenEmptied,
    ] {
        let has_work = matches!(at, At::TheirWork | At::ThenEmptied);
        for copy in [
            Copy::Complete,
            Copy::NoList,
            Copy::LookedAt,
            Copy::HalfDeleted,
            Copy::Gone,
        ] {
            for lock in ["as it was", "none", "theirs, stale", "theirs", "unreadable"] {
                // Nobody can have worked in it: only this account ever could, or its lock would no
                // longer say what we said in it.
                let kept_out = shared == Some(false) || shared == Some(true) && lock == "as it was";
                if has_work && kept_out {
                    continue;
                }
                for has_keys in [true, false] {
                    let mut stopped = Stopped::new(shared, at, copy);
                    stopped.has_keys = has_keys;
                    match lock {
                        "none" => drop(std::fs::remove_file(stopped.lock_file())),
                        "theirs" => stopped.lock("other", "Ramit", false, 0),
                        "theirs, stale" => stopped.lock("other", "Ramit", false, 90),
                        "unreadable" => {
                            std::fs::write(stopped.lock_file(), "").unwrap();
                        }
                        _ => {}
                    }
                    let stopped = match journal {
                        Lost => stopped.without_a_journal(false),
                        CutShort => stopped.without_a_journal(true),
                        NamesNone(stage) => stopped.with(|journal| {
                            journal.stage = stage;
                            journal.backup_dir = None;
                        }),
                        Names(stage) => stopped.with(|journal| journal.stage = stage),
                    };
                    let what = format!(
                        "{journal:?} {shared:?} {at:?} {copy:?}, lock {lock}, keys {has_keys}"
                    );
                    looked += 1;
                    let found = stopped.whole_ones();
                    let done = stopped.next_launch();
                    let left = stopped.whole_ones();
                    // Those builds had nothing in the journal to know that by, and restored without
                    // a look: now only a vault that isn't whole is put back.
                    let texts = |all: &[(PathBuf, Notes)]| {
                        let mut texts: Vec<Notes> =
                            all.iter().map(|(_, notes)| notes.clone()).collect();
                        texts.sort();
                        texts.dedup();
                        texts
                    };
                    assert_eq!(texts(&left), texts(&found), "{what}: {done:?}");
                    assert_eq!(stopped.has_their_work(), has_work, "{what}: {done:?}");
                    if done.is_err() {
                        refused += 1;
                        assert_eq!(left, found, "{what}: {done:?}");
                        continue;
                    }
                    // Left half-way without its keys, it waits for the passphrase.
                    if at != At::HalfWay || left.iter().any(|(at, _)| at == stopped.root()) {
                        stopped.open();
                    }
                    let after = stopped.whole_ones();
                    assert_eq!(
                        after.is_empty(),
                        found.is_empty(),
                        "{what}: opened, {done:?}"
                    );
                    let has_it = after.iter().any(|(at, _)| at == stopped.root());
                    let has_copy = stopped.backup().exists()
                        || !kept::all_kept(&stopped.data_dir()).is_empty();
                    assert!(has_it || has_copy || copy == Copy::Gone, "{what}: {done:?}");
                }
            }
        }
    }
    (looked, refused)
}

#[test]
fn the_backup_is_put_back_and_the_person_is_told() {
    for shared in [None, Some(false), Some(true)] {
        let stopped = Stopped::new(shared, At::HalfWay, Copy::Complete);
        assert!(rollback_is_owed(&stopped.data_dir()));
        let told = stopped.next_launch().unwrap().unwrap();
        // Only this account's own journal says that there was nothing in it to lose.
        assert_eq!(told != UNDONE, shared.is_none(), "{told}");
        assert_eq!(stopped.whole_ones().len(), 2, "until the vault is opened");
        assert_eq!(notes_in(stopped.root()), before());
        assert!(!stopped.lock_file().exists());
        stopped.is_over();
        assert_eq!(stopped.next_launch().unwrap(), None, "and only once");
    }
}

/// A rollback that is cut off leaves a vault in which everything opens and half of the notes are missing.
/// It is never taken for a whole one, by this account or by another that looks into it.
#[test]
fn a_rollback_that_was_cut_off_is_not_a_whole_vault() {
    for at in [At::PuttingBack, At::OldPuttingBack] {
        // The person has looked at the copy meanwhile.
        for copy in [Copy::Complete, Copy::NoList, Copy::LookedAt] {
            let stopped = Stopped::new(Some(true), at, copy);
            // Another account asks, long after, with the passphrase.
            stopped.lock(US, "Me", true, lock::LONG_SILENT_SECS + 1);
            let theirs = tempfile::tempdir().unwrap();
            let refused = recover_in(
                theirs.path(),
                &Asking {
                    now_at: &|| Ok(stopped.root().to_path_buf()),
                    look: &|root, look, other| whole::check(root, &[OLD.into()], look, other),
                    may_look: &|_| true,
                    patient: true,
                },
            );
            assert!(refused
                .unwrap_err()
                .to_string()
                .contains("nothing was changed"));
            assert!(lock::refuse_half_changed(stopped.root()).is_err());

            stopped.next_launch().unwrap();
            assert_eq!(notes_in(stopped.root()), before(), "{at:?} {copy:?}");
            stopped.is_over();
        }
    }
    // Somebody with an older PM took it over all the same. As long as they have changed nothing it is gone on
    // with, and else nobody can say what they did in it.
    let taken_over = || {
        let stopped = Stopped::new(Some(true), At::PuttingBack, Copy::Complete);
        stopped.lock("other", "Ramit", false, 90);
        stopped
    };
    let stopped = taken_over();
    stopped.next_launch().unwrap();
    assert_eq!(notes_in(stopped.root()), before());
    stopped.is_over();
    let stopped = taken_over();
    let conn = crate::db::open_snapshot(&stopped.root().join(DB_FILENAME), OLD).unwrap();
    conn.execute_batch("INSERT INTO documents VALUES ('d.md')")
        .unwrap();
    drop(conn);
    stopped.is_left_alone("putting it back");
}

/// While the backup is put back over a shared vault, nobody else opens it, whatever became of the lock file
/// meanwhile, and wherever that is stopped. Afterwards it is anybody's again.
#[test]
fn nobody_comes_in_while_a_backup_is_put_back() {
    for (shared, theirs) in [(Some(true), false), (Some(true), true), (None, false)] {
        let stopped = Stopped::new(shared, At::HalfWay, Copy::Complete);
        let _ = std::fs::remove_file(stopped.lock_file());
        if theirs {
            stopped.lock("other", "Ramit", false, 90);
        }
        let root = stopped.root().to_path_buf();
        let seen = std::rc::Rc::new(std::cell::Cell::new(0));
        let looks = seen.clone();
        super::super::EACH_MOMENT.set(Some(Box::new(move || {
            if root.join(whole::BEING_PUT_BACK).exists() {
                assert!(lock::refuse_half_changed(&root).is_err());
                looks.set(looks.get() + 1);
            }
        })));
        let done = stopped.next_launch();
        super::super::EACH_MOMENT.set(None);
        assert!(done.unwrap().unwrap().starts_with(UNDONE));
        assert!(seen.get() > 0);
        assert_eq!(notes_in(stopped.root()), before());
        assert!(!stopped.lock_file().exists());
        stopped.is_over();
    }
}

/// Somebody left a shared vault that a change had stopped in, and comes back, or another account does. The
/// lock still says "half-changed", and nobody else will ever take that away.
#[test]
fn a_vault_that_was_left_can_be_joined_when_it_is_whole() {
    let params = super::super::KdfParams {
        algorithm: "argon2id".into(),
        version: 0x13,
        m_cost_kib: 64,
        t_cost: 1,
        p_cost: 1,
        key_len: 32,
    };
    let (mut meta, key) = super::super::build_passphrase_meta("walrus", params).unwrap();
    meta.vault_id = "the vault".into();
    let key = super::super::db_key_hex(&key);
    let vault = |secs_ago, half_way: bool| {
        let stopped = Stopped::new(Some(true), At::TheStart, Copy::Complete);
        let conn = crate::db::open_snapshot(&stopped.root().join(DB_FILENAME), OLD).unwrap();
        crate::db::rekey(&conn, if half_way { NEW } else { key.expose() }).unwrap();
        drop(conn);
        store_meta(stopped.root(), &meta).unwrap();
        stopped.lock(US, "Me", true, secs_ago);
        stopped
    };
    let join = |stopped: &Stopped, passphrase: &str| {
        let joined = look_before_joining(&stopped.data_dir(), stopped.root(), &meta, passphrase);
        let free = lock::refuse_half_changed(stopped.root()).is_ok();
        assert_eq!(joined.is_ok(), free);
        joined.map_err(|e| e.to_string())
    };
    let long = lock::LONG_SILENT_SECS + 1;
    let whole = vault(long, false);
    let wrong = join(&whole, "seal").unwrap_err();
    assert!(wrong.contains("doesn't match this vault"), "{wrong}");
    join(&whole, "walrus").unwrap();
    join(&whole, "walrus").unwrap();
    let recent = join(&vault(5, false), "walrus").unwrap_err();
    assert!(recent.contains("Try again in 10 minutes"), "{recent}");

    // Ten minutes by a clock that is ahead of theirs: they are at work in it.
    let at_work = vault(long, false);
    lock::somebody_goes_on_beating(at_work.root());
    let now = join(&at_work, "walrus");
    lock::MEANWHILE.set(None);
    assert!(now.unwrap_err().contains("right now"));

    let broken = vault(long, true);
    let elsewhere = join(&broken, "walrus").unwrap_err();
    assert!(
        elsewhere.contains("in the account that was changing it"),
        "{elsewhere}"
    );
    let copy = kept::set_aside(&broken.data_dir()).unwrap().unwrap();
    let here = join(&broken, "walrus").unwrap_err();
    assert!(here.contains(&*copy.to_string_lossy()), "{here}");
    assert!(here.contains("join that folder"), "{here}");
}

/// Released builds didn't flush the journal, so a power cut can leave a vault in its new key, the backup,
/// and nothing that says so. The backup is all there is.
#[test]
fn a_backup_with_no_journal_is_put_back_over_a_vault_that_does_not_open() {
    for copy in [Copy::Complete, Copy::NoList] {
        let stopped = Stopped::new(None, At::HalfWay, copy).without_a_journal(false);
        assert!(stopped.next_launch().unwrap().unwrap().starts_with(UNDONE));
        assert_eq!(notes_in(stopped.root()), before());
        stopped.is_over();
        // And one that says that the change hadn't begun, when it reached the disk after what followed it.
        let stopped =
            Stopped::new(Some(false), At::HalfWay, copy).with(|journal| journal.backup_dir = None);
        assert!(stopped.next_launch().unwrap().unwrap().starts_with(UNDONE));
        stopped.is_over();
    }
    // A backup that isn't whole is not put back, and not deleted.
    let stopped = Stopped::new(None, At::HalfWay, Copy::HalfDeleted).without_a_journal(false);
    stopped.is_left_alone("doesn't open");
    assert!(stopped.backup().exists());
    // Without the key nobody can tell. The person is asked for it, by the ordinary unlock.
    let mut stopped = Stopped::new(None, At::HalfWay, Copy::Complete).without_a_journal(false);
    stopped.has_keys = false;
    assert_eq!(stopped.next_launch().unwrap(), None);
    assert!(stopped.backup().exists());
    stopped.has_keys = true;
    stopped.next_launch().unwrap();
    stopped.is_over();
}

/// A backup can stay for weeks (its folder can't be renamed, or somebody else had the vault), and the store
/// break then. What was written in between is on the disk wherever the launch that puts the backup back is
/// stopped, and the person is told where.
#[test]
fn what_was_written_before_the_store_broke_is_put_aside() {
    for (shared, names_it) in [
        (None, false),
        (Some(false), false),
        (Some(true), false),
        (Some(true), true),
    ] {
        let stopped = || {
            let stopped = Stopped::new(shared, At::ThenEmptied, Copy::Complete);
            std::fs::remove_file(stopped.lock_file()).ok();
            stopped.with(|journal| {
                if !names_it {
                    journal.backup_dir = None;
                }
            })
        };
        let (count, stops) = (stopped(), std::rc::Rc::new(std::cell::Cell::new(0)));
        let seen = stops.clone();
        crate::vault::EACH_MOMENT.set(Some(Box::new(move || seen.set(seen.get() + 1))));
        let told = count.next_launch();
        crate::vault::EACH_MOMENT.set(None);
        assert!(stops.get() > 5, "{}", stops.get());
        let told = told.unwrap().unwrap();
        let [aside] = &kept::all_kept(count.root())[..] else {
            panic!("it isn't kept");
        };
        assert!(told.contains(&*aside.to_string_lossy()), "{told}");
        assert_eq!(id_of(aside).as_deref(), Some("the vault"));

        for stop in 1..=stops.get() {
            let stopped = stopped();
            let mut left = stop;
            crate::vault::EACH_MOMENT.set(Some(Box::new(move || {
                left -= 1;
                assert!(left > 0, "a power cut");
            })));
            let cut = std::panic::AssertUnwindSafe(|| stopped.next_launch());
            std::panic::catch_unwind(cut).unwrap_err();
            assert!(stopped.has_their_work(), "{stop}");
            let told = stopped.next_launch().unwrap();
            assert!(stopped.has_their_work(), "{stop}, and again");
            // The last is when the journal has just gone: like anything a launch says, it is said once.
            assert_eq!(told.is_none(), stop == stops.get(), "{stop}");
            for aside in kept::all_kept(stopped.root()) {
                let named = |told: &String| told.contains(&*aside.to_string_lossy());
                assert!(told.as_ref().is_none_or(named), "{stop}: {told:?}");
            }
            assert_eq!(notes_in(stopped.root()), before());
            stopped.is_over();
        }
    }
}

/// A rollback that can't be finished (the disk is full) and is tried again leaves no folder of its remains
/// each time. If there is more in the vault than it could have left, that is put aside.
#[test]
fn the_remains_of_a_rollback_are_not_kept() {
    for (more, folders) in [(false, 0), (true, 1)] {
        let stopped = Stopped::new(None, At::PuttingBack, Copy::Complete);
        std::fs::write(stopped.root().join("vault/b.md"), "bef").unwrap();
        if more {
            std::fs::write(stopped.root().join("vault/c.md"), THEIRS).unwrap();
        }
        stopped.next_launch().unwrap();
        assert_eq!(notes_in(stopped.root()), before());
        assert_eq!(kept::all_kept(stopped.root()).len(), folders);
        assert_eq!(stopped.has_their_work(), more);
    }
}

/// A vault that was making room for a new one when PM stopped is back in its place before the launch looks
/// for it.
#[test]
fn a_vault_on_its_way_out_is_put_back_first() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    make_vault(&data, &settings(OLD), &before());
    let on_its_way = data.join("vault-going-aside");
    std::fs::create_dir(&on_its_way).unwrap();
    std::fs::rename(data.join(DB_FILENAME), on_its_way.join(DB_FILENAME)).unwrap();
    let asked = std::cell::Cell::new(false);
    let ask = Asking {
        now_at: &|| {
            assert!(data.join(DB_FILENAME).exists() && !on_its_way.exists());
            asked.set(true);
            Ok(data.clone())
        },
        look: &|_, _, _| panic!("there is nothing to look into"),
        may_look: &|_| false,
        patient: false,
    };
    assert_eq!(recover_in(&data, &ask).unwrap(), None);
    assert!(asked.get());
    let keys = [OLD.into()];
    let whole = whole::check(&data, &keys, Look::Everything, None);
    assert_eq!(whole, Verdict::Whole);
}

/// A vault that opens doesn't need it, and one of another vault is none of its business.
#[test]
fn a_left_over_backup_goes_once_the_vault_has_been_opened() {
    for at in [At::TheStart, At::TheEnd, At::TheirWork] {
        let stopped = Stopped::new(None, at, Copy::NoList).without_a_journal(false);
        let texts = notes_in(stopped.root());
        assert_eq!(stopped.next_launch().unwrap(), None);
        assert!(stopped.backup().exists(), "nobody has opened it yet");
        stopped.is_over();
        assert_eq!(notes_in(stopped.root()), texts);
    }
    let stopped = Stopped::new(None, At::HalfWay, Copy::Complete).without_a_journal(false);
    let elsewhere = stopped.dir.path().join("elsewhere");
    let mut meta = settings(OLD);
    meta.vault_id = "another".into();
    make_vault(&elsewhere, &meta, &before());
    assert_eq!(stopped.next_launch_at(&elsewhere).unwrap(), None);
    assert!(stopped.backup().exists());
}

/// It is theirs to write in, so nothing is touched, and it is done as soon as they have gone.
#[test]
fn a_vault_somebody_else_has_is_put_back_only_when_they_have_gone() {
    let stopped = Stopped::new(Some(false), At::HalfWay, Copy::Complete);
    stopped.lock("other", "Ramit", false, 0);
    stopped.is_left_alone("Ramit");
    // Nor when the journal is lost, or says that there is nothing to put back.
    let lost = Stopped::new(Some(true), At::HalfWay, Copy::Complete).without_a_journal(false);
    lost.lock("other", "Ramit", false, 0);
    lost.is_left_alone("Ramit");

    lock::release(stopped.root(), "other").unwrap();
    stopped.next_launch().unwrap();
    assert_eq!(notes_in(stopped.root()), before());
    stopped.is_over();
}

/// A lock from yesterday, found by a launch: one look can't tell whether its holder is there. The window
/// waits until it can.
#[test]
fn a_first_look_does_not_tell() {
    let stopped = Stopped::new(None, At::HalfWay, Copy::Complete);
    stopped.lock("other", "Ramit", false, 86_400);
    let launch = stopped.ask(stopped.root(), false).unwrap_err();
    assert!(!launch.to_string().contains("right now"), "{launch}");
    stopped.next_launch().unwrap();
    assert_eq!(notes_in(stopped.root()), before());
    stopped.is_over();
}

/// Our word has gone from the lock file, so somebody has been here since. What they did in a whole vault is
/// kept, and the copy from before it is put aside.
#[test]
fn what_another_account_did_since_is_not_undone() {
    for shared in [None, Some(true)] {
        for lock in ["none", "theirs, stale", "unreadable"] {
            let mut stopped = Stopped::new(shared, At::TheirWork, Copy::Complete);
            drop(std::fs::remove_file(stopped.lock_file()));
            match lock {
                "theirs, stale" => stopped.lock("other", "Ramit", false, 90),
                "unreadable" => std::fs::write(stopped.lock_file(), "").unwrap(),
                _ => {}
            }
            stopped.has_keys = false;
            stopped.is_left_alone("type it below");
            stopped.has_keys = true;
            let theirs = notes_in(stopped.root());
            let told = stopped.next_launch().unwrap().unwrap();
            assert!(
                told.starts_with(WHOLE) && told.contains("the old one"),
                "{told}"
            );
            assert_eq!(notes_in(stopped.root()), theirs);
            let [aside] = &kept::all_kept(&stopped.data_dir())[..] else {
                panic!("it isn't kept");
            };
            assert!(told.contains(&*aside.to_string_lossy()));
            assert_eq!(notes_in(aside), before());
            stopped.is_over();
            assert_eq!(stopped.lock_file().exists(), lock != "none");
            assert!(aside.exists());
        }
    }
}

/// An older PM on the same vault takes over a lock that says "half-changed", and then can't open the store.
/// Nobody has worked in it, so it is put back.
#[test]
fn somebody_who_could_not_open_the_vault_has_not_worked_in_it() {
    for (lock, copy) in [
        ("none", Copy::Complete),
        ("theirs, stale", Copy::Complete),
        ("theirs, stale", Copy::LookedAt),
        ("unreadable", Copy::Complete),
    ] {
        let stopped = Stopped::new(Some(true), At::HalfWay, copy);
        std::fs::remove_file(stopped.lock_file()).unwrap();
        match lock {
            "theirs, stale" => stopped.lock("other", "Ramit", false, 90),
            "unreadable" => std::fs::write(stopped.lock_file(), "").unwrap(),
            _ => {}
        }
        assert!(stopped.next_launch().unwrap().unwrap().starts_with(UNDONE));
        assert_eq!(notes_in(stopped.root()), before());
        stopped.is_over();
    }
    // With other settings over it, it isn't the vault that was copied any more.
    let stopped = Stopped::new(Some(true), At::HalfWay, Copy::Complete);
    stopped.lock("other", "Ramit", false, 90);
    let other = "11".repeat(32);
    store_meta(stopped.root(), &settings(&other)).unwrap();
    let ask = |root: &Path, look, other_copy: Option<&Path>| {
        whole::check(
            root,
            &[OLD.into(), "11".repeat(32).as_str().into()],
            look,
            other_copy,
        )
    };
    let done = recover_in(
        &stopped.data_dir(),
        &Asking {
            now_at: &|| Ok(stopped.root().to_path_buf()),
            look: &ask,
            may_look: &|_| false,
            patient: true,
        },
    );
    assert!(done.unwrap_err().to_string().contains("doesn't open"));
    assert_eq!(id_of(stopped.root()).as_deref(), Some("the vault"));
}

/// Once the change was done, what is left of the backup means nothing. The person is told when they can't
/// have seen it: not when they went on working in the vault, and only a file was left to clear away.
#[test]
fn a_change_that_was_done_is_said_to_be() {
    for shared in [None, Some(false), Some(true)] {
        for (names, copy) in [
            (true, Copy::Complete),
            (true, Copy::HalfDeleted),
            (false, Copy::Complete),
            (false, Copy::Gone),
        ] {
            let stopped = Stopped::new(shared, At::TheEnd, copy).with(|journal| {
                journal.stage = MigrationStage::Finalizing;
                if !names {
                    journal.backup_dir = None;
                }
            });
            let told = stopped.next_launch().unwrap();
            let expected = (copy != Copy::Gone).then_some(DONE);
            assert_eq!(told.as_deref(), expected, "{shared:?} {names} {copy:?}");
            assert_eq!(id_of(stopped.root()).as_deref(), Some("the vault"));
            stopped.is_over();
            assert!(!stopped.lock_file().exists());
        }
    }
}

/// One that isn't what it was when it was made is no copy of the vault.
#[test]
fn a_damaged_backup_is_not_put_back() {
    for shared in [None, Some(false), Some(true)] {
        let stopped = Stopped::new(shared, At::HalfWay, Copy::HalfDeleted);
        stopped.is_left_alone("The copy from before the change");
        let note = stopped.backup().join(MARKDOWN_DIRNAME).join("b.md");
        std::fs::write(&note, "").unwrap();
        stopped.is_left_alone("The copy from before the change");
        std::fs::write(&note, "before").unwrap();
        stopped.next_launch().unwrap();
        stopped.is_over();
    }
}

/// Older builds clear the settings away before they put them back, the store first.
#[test]
fn a_rollback_an_older_build_began_is_gone_on_with() {
    for store in BOTH {
        let stopped = Stopped::new(None, At::TheStart, Copy::NoList);
        std::fs::remove_file(crate::vault::meta_path(stopped.root())).unwrap();
        std::fs::remove_dir_all(stopped.root().join(MARKDOWN_DIRNAME)).unwrap();
        if !store {
            // Then the lock of that run is all there is.
            std::fs::remove_file(stopped.root().join(DB_FILENAME)).unwrap();
            stopped.lock("the run before", "Me", false, 90);
        }
        stopped.next_launch().unwrap();
        assert_eq!(notes_in(stopped.root()), before());
        stopped.is_over();
    }
}

/// A drive that isn't connected leaves an empty folder where it goes, or none.
#[test]
fn a_vault_that_is_not_there_is_waited_for() {
    for shared in [None, Some(false), Some(true)] {
        let stopped = Stopped::new(shared, At::HalfWay, Copy::Complete);
        let (root, drive) = (stopped.root(), stopped.dir.path().join("drive"));
        std::fs::rename(root, &drive).unwrap();
        stopped.is_left_alone("isn't at");
        // As a launch makes it for a folder it can't find.
        std::fs::create_dir_all(root.join(MARKDOWN_DIRNAME)).unwrap();
        stopped.is_left_alone("isn't at");
        // Another vault in its place isn't it.
        store_meta(root, &VaultMeta::new_device()).unwrap();
        stopped.is_left_alone("isn't at");
        std::fs::remove_dir_all(root).unwrap();
        std::fs::rename(&drive, root).unwrap();
        stopped.next_launch().unwrap();
        assert_eq!(notes_in(stopped.root()), before());
        stopped.is_over();
    }
    // Nothing to put back, but the lock over there still says that it is half-changed.
    let stopped = Stopped::new(Some(true), At::TheStart, Copy::Gone)
        .with(|journal| journal.backup_dir = None);
    let drive = stopped.dir.path().join("drive");
    std::fs::rename(stopped.root(), &drive).unwrap();
    assert_eq!(stopped.next_launch().unwrap(), None);
    assert!(read_journal(&stopped.data_dir()).unwrap().is_some());
    std::fs::rename(&drive, stopped.root()).unwrap();
    stopped.next_launch().unwrap();
    assert!(!stopped.lock_file().exists());
    stopped.is_over();
}

/// Nothing can be deleted or written there: PM still starts, says so, and has lost nothing.
#[cfg(unix)]
#[test]
fn a_folder_that_cannot_be_written_to_is_tried_again() {
    use std::os::unix::fs::PermissionsExt;
    let writable = |root: &Path, yes: bool| {
        let mode = if yes { 0o755 } else { 0o555 };
        for folder in [root.join(MARKDOWN_DIRNAME), root.to_path_buf()] {
            std::fs::set_permissions(folder, PermissionsExt::from_mode(mode)).unwrap();
        }
    };
    let stopped = Stopped::new(Some(true), At::HalfWay, Copy::Complete);
    writable(stopped.root(), false);
    stopped.is_left_alone("couldn't put things right");
    writable(stopped.root(), true);
    stopped.next_launch().unwrap();
    assert_eq!(notes_in(stopped.root()), before());
    stopped.is_over();

    // The vault is whole, but the lock can't be told so: the journal behind it stays.
    let stopped = Stopped::new(Some(true), At::TheStart, Copy::Gone)
        .with(|journal| journal.backup_dir = None);
    writable(stopped.root(), false);
    stopped.next_launch().unwrap_err();
    assert!(read_journal(&stopped.data_dir()).unwrap().is_some());
    writable(stopped.root(), true);
    stopped.next_launch().unwrap();
    assert!(!stopped.lock_file().exists());
    stopped.is_over();
}

/// SQLite would read what is left of the old store into the one put back beside it.
#[test]
fn the_backup_is_not_put_beside_what_would_not_go() {
    let stopped = Stopped::new(Some(true), At::HalfWay, Copy::Complete);
    let in_the_way = stopped.root().join(format!("{DB_FILENAME}-wal"));
    std::fs::create_dir(&in_the_way).unwrap();
    for _ in 0..2 {
        let refused = stopped.next_launch().unwrap_err();
        assert!(refused.to_string().contains("couldn't be cleared"));
        assert_eq!(notes_in(&stopped.backup()), before());
    }
    std::fs::remove_dir(&in_the_way).unwrap();
    stopped.next_launch().unwrap();
    assert_eq!(notes_in(stopped.root()), before());
    stopped.is_over();
}

/// Older builds didn't flush the journal, so a power cut can leave an empty one.
#[test]
fn a_journal_that_cannot_be_read_is_not_acted_on() {
    let whole = Stopped::new(None, At::TheirWork, Copy::NoList).without_a_journal(true);
    assert!(rollback_is_owed(&whole.data_dir()));
    let theirs = notes_in(whole.root());
    whole.next_launch().unwrap();
    assert_eq!(notes_in(whole.root()), theirs);
    whole.is_over();

    let half_way = Stopped::new(None, At::HalfWay, Copy::NoList).without_a_journal(true);
    half_way.next_launch().unwrap();
    assert_eq!(notes_in(half_way.root()), before());
    half_way.is_over();

    // With no backup there is nothing it could be needed for.
    let stopped = Stopped::new(None, At::TheStart, Copy::Gone).without_a_journal(true);
    assert_eq!(stopped.next_launch().unwrap(), None);
    stopped.is_over();
}

/// A lock that says "half-changed", with no journal to say what to do. The PM that said it looks into it by
/// itself; another only when somebody asks it to.
#[test]
fn a_word_with_nothing_behind_it_goes_when_the_vault_is_whole() {
    let left = |at| {
        let stopped = Stopped::new(Some(true), at, Copy::Gone).without_a_journal(false);
        stopped.lock(US, "Me", true, lock::LONG_SILENT_SECS + 1);
        stopped
    };
    let says = |stopped: &Stopped| lock::refuse_half_changed(stopped.root()).is_err();
    let stopped = left(At::TheStart);
    stopped.lock(US, "Me", true, 5);
    stopped.is_left_alone("Try again in 10 minutes");
    let stopped = left(At::HalfWay);
    stopped.is_left_alone("doesn't open");
    assert!(says(&stopped));
    let stopped = left(At::TheirWork);
    stopped.next_launch().unwrap();
    assert!(!says(&stopped));

    // Somebody else's is not ours to look into until we are asked.
    stopped.lock("other", "Ramit", true, lock::LONG_SILENT_SECS + 1);
    stopped.next_launch().unwrap();
    assert!(says(&stopped));
    let asked = Asking {
        now_at: &|| Ok(stopped.root().to_path_buf()),
        look: &|root, look, other| whole::check(root, &stopped.keys(), look, other),
        may_look: &|_| true,
        patient: true,
    };
    recover_in(&stopped.data_dir(), &asked).unwrap();
    assert!(!says(&stopped));

    // A power cut can leave an empty lock, or one full of zeros. It says nothing, so it keeps nobody out,
    // and whoever opens the vault finds out whether anybody is there.
    for bytes in [&b""[..], &[0; 200]] {
        std::fs::write(stopped.lock_file(), bytes).unwrap();
        assert_eq!(stopped.next_launch().unwrap(), None);
        assert!(!says(&stopped));
        assert_eq!(std::fs::read(stopped.lock_file()).unwrap(), bytes);
    }
}

/// A move of the vault to `moved` that stopped, with the old place still there.
fn moving(shared: Option<bool>) -> (Stopped, PathBuf) {
    let stopped = Stopped::new(shared, At::TheStart, Copy::Gone);
    let moved = stopped.dir.path().join("moved");
    copy_tree_verified(stopped.root(), &moved).unwrap();
    let _ = std::fs::remove_file(moved.join("vault.lock"));
    std::fs::write(moved.join(VAULT_MARKER), "pm-vault\nthe vault\n").unwrap();
    let stopped = stopped.with(|journal| {
        journal.stage = MigrationStage::Relocating;
        journal.backup_dir = None;
        journal.target_location = Some(moved.clone());
    });
    (stopped, moved)
}

/// A move that was done, but for clearing away the old place. Somebody has been in it since unless the
/// lock still says that nobody may.
#[test]
fn an_old_place_somebody_has_been_in_is_left_to_them() {
    for (shared, lock, cleared) in [
        (Some(true), "ours", true),
        (Some(true), "none", false),
        (Some(true), "theirs", false),
        (Some(false), "none", true),
        (Some(false), "theirs", false),
        (None, "none", true),
        (None, "theirs", false),
    ] {
        let (stopped, moved) = moving(shared);
        if shared.is_none() {
            // The only one of these that an older build's journal can be sure of.
            store_meta(stopped.root(), &{
                let mut meta = settings(OLD);
                meta.key_mode = KeyMode::Device;
                meta
            })
            .unwrap();
        }
        match lock {
            "none" => drop(std::fs::remove_file(stopped.lock_file())),
            "theirs" => stopped.lock("other", "Ramit", false, 0),
            _ => {}
        }
        // The drive it was moved to isn't connected: nothing goes yet.
        let drive = stopped.dir.path().join("drive");
        std::fs::rename(&moved, &drive).unwrap();
        std::fs::create_dir(&moved).unwrap();
        stopped.next_launch_at(&moved).unwrap();
        assert!(stopped.root().join(DB_FILENAME).exists());
        assert!(read_journal(&stopped.data_dir()).unwrap().is_some());
        std::fs::remove_dir(&moved).unwrap();
        std::fs::rename(&drive, &moved).unwrap();

        assert_eq!(stopped.next_launch_at(&moved).unwrap(), None);
        assert_eq!(
            stopped.root().join(DB_FILENAME).exists(),
            !cleared,
            "{shared:?} {lock}"
        );
        assert_eq!(stopped.lock_file().exists(), lock == "theirs");
        assert!(moved.join(DB_FILENAME).exists());
        assert!(read_journal(&stopped.data_dir()).unwrap().is_none());
    }
}

/// What a move had copied when it stopped is dropped, as long as it can't be all there is and nobody has
/// opened it.
#[test]
fn a_copy_that_somebody_uses_is_not_dropped_as_a_half_made_one() {
    for (what, dropped) in [
        ("as it was left", true),
        ("with the move's own lock on it", true),
        ("the old place had been cleared", false),
        ("somebody is in it", false),
        ("somebody has been in it", false),
        ("this account went over to another vault", false),
    ] {
        let (stopped, moved) = moving(Some(false));
        let theirs = |secs_ago: u64| {
            let mut lock = lock::acquire(&moved, "other", "Ramit").unwrap();
            lock.heartbeat_ms -= secs_ago * 1000;
            let json = serde_json::to_vec(&lock).unwrap();
            std::fs::write(moved.join("vault.lock"), json).unwrap();
        };
        match what {
            "with the move's own lock on it" => {
                lock::acquire(&moved, US, "Me").unwrap();
            }
            "the old place had been cleared" => delete_vault_artifacts(stopped.root()),
            "somebody is in it" => theirs(0),
            "somebody has been in it" => theirs(86_400),
            // The move had been done, and the new place was away at the launch after it.
            "this account went over to another vault" => {
                forget_a_move(&stopped.data_dir()).unwrap();
            }
            _ => {}
        }
        let elsewhere = stopped.dir.path().join("elsewhere");
        stopped.next_launch_at(&elsewhere).unwrap();
        assert_eq!(!moved.join(DB_FILENAME).exists(), dropped, "{what}");
        assert_eq!(!moved.exists(), dropped, "{what}: with its lock");
        assert!(read_journal(&stopped.data_dir()).unwrap().is_none());
    }
}
