// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Copying the whole open vault, for a backup or an export: what keeps the vault still meanwhile, how the
//! files and the store come to be of one moment, and what the copy itself gives way to (INVARIANTS I-43).
//!
//! All of it is read under one hold ([`super::hold`]), so no key change, no move and no other vault gets
//! into the middle, and what comes out is of one vault under one key. Whoever starts a copy has
//! [`AppState::claim_backup_slot`] first, so there is one at a time. The hold goes with the copying: what is
//! made of the copy then takes far longer, needs nothing of the vault, and keeps nobody from anything.
//!
//! Nobody waits for a copy, though: somebody may be sitting in front of the other account that wants this
//! shared vault, and PM may be closing. So it asks between its steps, and between any two reads, whether to
//! end here ([`Copying::stop`]). What it had made by then goes with it.
//!
//! Nor does anybody wait for the store. It can be gigabytes, so the DB guard is held only to fix the moment
//! that is copied ([`pin`]); the pages are read after that, by a connection of the copy's own.
//!
//! And people go on writing, so the files are copied first and then looked at again on either side of that
//! moment, until nothing has changed ([`Copying::pin_with`]).

use std::collections::BTreeSet;
use std::ffi::c_int;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use rusqlite::backup::{Backup, StepResult};
use rusqlite::Connection;

use files::{FilesCopy, Listed};

use super::hold::{HeldFor, VaultHold, VaultMark};
use super::{KeyMode, ResolvedVault, VaultMeta};
use crate::backup::strip::{self, Job};
use crate::backup::BackupPhase;
use crate::error::{Error, Result};
use crate::secret::Secret;
use crate::{db, ingest, AppState, DbGuard, IndexHolder, INDEX_WAIT};

pub(crate) mod files;

/// How often the files are looked at again before the last look is as good as it gets. Each look comes after
/// the one before it was caught up with, which takes a moment, so whoever changes a file at every one of them
/// is at it all the time.
const LOOKS: usize = 5;

/// How long each look waits for whoever is writing. A test's writers either take no time or never end.
const WRITERS: Duration = if cfg!(test) {
    Duration::from_millis(300)
} else {
    INDEX_WAIT
};

/// How many pages of the store are copied between two looks at whether to go on: 4 MB, a moment even on a
/// slow disk. A test's store is far smaller than that, and its copy is to take several batches as well.
const BATCH: c_int = if cfg!(test) { 40 } else { 1_000 };

/// How long a batch that somebody else's lock keeps from being copied is tried again.
const PATIENCE: Duration = Duration::from_secs(5);

/// Why a copy ends early.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stop {
    /// The person pressed Stop, or PM is closing.
    Asked,
    /// The store is closed, or about to be, though nothing about the vault may change: another account asked
    /// for the shared vault, or has taken it while this computer slept.
    VaultGone,
}

/// The open vault, held still for a copy of it.
pub(crate) struct Copying<'a> {
    pub(crate) hold: VaultHold<'a>,
    job: Job,
    mark: VaultMark,
}

impl<'a> Copying<'a> {
    /// Hold the vault for `job`, or say why not now. Blocking, and never with the DB guard held.
    pub(crate) fn start(state: &'a AppState, job: Job) -> Result<Self> {
        let hold = state.hold_vault(match job {
            Job::Export => HeldFor::Export,
            Job::Backup | Job::Restore => HeldFor::Backup,
        })?;
        // Under the hold, so that only a store that is closed spoils it.
        let mark = state.mark_vault()?;
        Ok(Self { hold, job, mark })
    }

    pub(crate) fn job(&self) -> Job {
        self.job
    }

    /// Copy the whole vault into `folder`, an empty one of PM's own, laid out as a vault is, but for the store,
    /// which goes to `store`: it holds what must not leave yet. Then the vault is let go of.
    ///
    /// The store and the files are of one moment ([`Self::pin_with`]), and the key is the store's. An error
    /// says why, in words for the person, and what is there by then is for the caller to remove. `room` is
    /// asked before anything is written whether `(the store, the files)` of these sizes fit. Blocking.
    pub(crate) fn copy_into(
        self,
        folder: &Path,
        store: &Path,
        room: impl FnOnce(u64, u64) -> Result<()>,
        report: &mut dyn FnMut(BackupPhase, f32),
    ) -> Result<Copied> {
        self.copy_all(folder, store, room, report)
            .map_err(|e| match self.stop() {
                // It fails on whatever it was at, which is not the reason.
                Some(why) => self.job.stopped(why),
                None => strip::space_or(e, folder, self.job),
            })
    }

    fn copy_all(
        &self,
        folder: &Path,
        store: &Path,
        room: impl FnOnce(u64, u64) -> Result<()>,
        report: &mut dyn FnMut(BackupPhase, f32),
    ) -> Result<Copied> {
        let (from, _) = self.hold.state.rules_io()?;
        let go_on = || self.go_on();
        let mut files = FilesCopy::new(&from, folder, self.job, &go_on);
        let there = files.look()?;
        let files_size = there.values().map(|file| file.len).sum();
        let store_size = strip::store_bytes(&*self.hold.state.conn()?)?;
        room(store_size, files_size)?;

        // One bar for both, by their size.
        let of_files = files_size as f32 / files_size.saturating_add(store_size).max(1) as f32;
        let mut each = self.each_batch(report);
        files.catch_up(there, &|_| false, &mut |done| each(of_files * done))?;
        let pinned = self.pin_with(&mut files)?;
        let key = pinned.copy_to(store, &mut |done| each(of_files + (1.0 - of_files) * done))?;
        // And whether the vault was open to the end.
        each(1.0)?;

        let vault = super::resolve_layout(folder, None);
        let settings = super::load_meta(&vault.vault_root)?.ok_or_else(|| files.nothing_there())?;
        self.check_settings(&settings, &key)?;
        Ok(Copied {
            files: files.into_list(),
            vault,
            settings,
            key,
        })
    }

    /// Fix the moment of the store that is copied, with `files` as they are at that moment.
    ///
    /// A look at the files before it and another after it that find the same mean that none of them changed in
    /// between. And each goes with its row then: PM writes a file before its row and takes a row away before
    /// its file, and whoever is between the two has the DB guard, which is ours while the moment is fixed, or
    /// a hold ([`AppState::somebody_writes`]). So it is tried until there is nobody and the looks agree. The
    /// store is copied last, and not first, because the files take long and this takes milliseconds.
    ///
    /// With somebody who is at it all the time, adding many files for one, the last of [`LOOKS`] looks has to
    /// do. There can then be a file that is newer than its row, or one whose row isn't there yet. A Rebuild
    /// puts both right, but for a chat that had just begun. A row without its file takes a document that was
    /// added since the look before the last and deleted again before the last; the Documents list drops it.
    ///
    /// A Rebuild that is still running then is not made do with: the store may be short of most documents.
    fn pin_with(&self, files: &mut FilesCopy<'_>) -> Result<Pinned<'a>> {
        let state = self.hold.state;
        let mut looks = 0;
        loop {
            looks += 1;
            self.wait_for_writers()?;
            super::a_moment();
            let (pinned, all_done, rebuilding) = {
                let open = state.conn()?;
                // Under the guard that fixes what is copied, so this is the key the store is encrypted with,
                // whatever opens, switches or rekeys later.
                let key = state.session_db_key()?;
                let rebuilding = state.is_rebuilding();
                let all_done = !rebuilding && !state.somebody_writes();
                let pinned = pin(open, key).map_err(|e| {
                    // Said as what it is, if the whole vault has gone.
                    let gone = files.look().err();
                    gone.unwrap_or_else(|| {
                        Error::Other(format!(
                            "{}: PM couldn't open its database a second time to copy it ({e})",
                            self.job.lead()
                        ))
                    })
                })?;
                (pinned, all_done, rebuilding)
            };
            super::a_moment();
            let now = files.look()?;
            super::a_moment();
            let is_one_moment = all_done && files.is_of(&now);
            if !is_one_moment && looks < LOOKS {
                drop(pinned);
                files.catch_up(now, &|_| false, &mut |_| self.go_on())?;
                continue;
            }
            if rebuilding {
                return Err(self.job.not_during_a_rebuild());
            }
            let named = ingest::known_paths(pinned.store())?;
            let named = named.iter().filter(|path| !path.starts_with("idx://"));
            let named: BTreeSet<String> = named.map(|path| files::in_archive(path)).collect();
            if !is_one_moment {
                // What this store still names was taken away after the moment that is copied.
                files.catch_up(now, &|name| named.contains(name), &mut |_| self.go_on())?;
            }
            // One that isn't there is a document deleted outside PM, which its list drops when it is next
            // looked at. All of them is a folder that isn't what it was, or somebody who deleted all they had.
            if !named.is_empty() && !named.iter().any(|name| files.has(name)) {
                return Err(files.none_of_them_there());
            }
            return Ok(pinned);
        }
    }

    /// Give whoever has a file without its row, or the other way round, a little time. Somebody who is adding
    /// files takes longer than that.
    fn wait_for_writers(&self) -> Result<()> {
        let until = Instant::now() + WRITERS;
        while self.hold.state.somebody_writes() && Instant::now() < until {
            self.go_on()?;
            std::thread::sleep(Duration::from_millis(20));
        }
        self.go_on()
    }

    /// Whether to end here, and why. Cheap enough to ask before every read.
    pub(crate) fn stop(&self) -> Option<Stop> {
        let state = self.hold.state;
        if state.backup_cancel.load(Ordering::SeqCst) {
            Some(Stop::Asked)
        } else if state.index_holder() == Some(IndexHolder::HandOff)
            || !state.is_as_marked(self.mark)
        {
            // The hand-off waits a little for this hold, then closes the store all the same.
            Some(Stop::VaultGone)
        } else {
            None
        }
    }

    /// For the steps in between: goes on, or ends with why not.
    pub(crate) fn go_on(&self) -> Result<()> {
        self.stop().map_or(Ok(()), |why| Err(self.job.stopped(why)))
    }

    /// What to say of a copy that `e` ended. One that was told to stop fails on whatever it was at (a read
    /// that was refused, a store that is closed), which is not the reason.
    pub(crate) fn ended_by(&self, e: Error) -> Error {
        match self.stop() {
            Some(why) => self.job.stopped(why),
            None => strip::say_if_disk_full(e, self.job),
        }
    }

    /// For the copy, between any two files or batches of pages: [`Self::go_on`], and then says how much is
    /// done, a percent at a time so that the window isn't flooded.
    fn each_batch<'r>(
        &'r self,
        report: &'r mut dyn FnMut(BackupPhase, f32),
    ) -> impl FnMut(f32) -> Result<()> + 'r {
        let mut last = 0;
        move |done| {
            self.go_on()?;
            let percent = (done * 100.0) as i32;
            if percent != last {
                last = percent;
                report(BackupPhase::Snapshot, done);
            }
            Ok(())
        }
    }

    /// Whether the settings that were copied are those of the vault that is open, and ask for `key`, which the
    /// store in the copy is under. A shared vault is opened with a passphrase, and they are what tells the
    /// right one, so with others nobody could open the copy that way. A private vault has no such thing.
    fn check_settings(&self, settings: &VaultMeta, key: &Secret) -> Result<()> {
        let master = super::master_from_db_key_hex(key.expose())?;
        let accepted = match &settings.verifier {
            Some(verifier) => super::verifier::check(verifier, &master)?,
            None => settings.key_mode != KeyMode::Passphrase,
        };
        let wrong = if settings.vault_id != self.hold.cipher.vault_id() {
            "the settings beside it ({}) are another vault's"
        } else if !accepted {
            "the vault is open with another key than its settings ({}) ask for, so its passphrase wouldn't \
             open the copy"
        } else {
            return Ok(());
        };
        Err(Error::Other(format!(
            "{}: {}. Restart PM and try again.",
            self.job.lead(),
            wrong.replace("{}", super::META_FILENAME)
        )))
    }
}

/// A copy of a whole vault, laid out as a vault is.
#[derive(Debug)]
pub(crate) struct Copied {
    /// Where it is. Not its store ([`Copying::copy_into`]).
    pub(crate) vault: ResolvedVault,
    /// Its files, which are all that is packed of the folder.
    pub(crate) files: Listed,
    pub(crate) settings: VaultMeta,
    /// What the store in it is encrypted with.
    pub(crate) key: Secret,
}

/// The open store as it was at one moment, for copying it.
struct Pinned<'a> {
    from: Source<'a>,
    key: Secret,
}

enum Source<'a> {
    /// A connection of the copy's own, with a read transaction open: whatever is written to the store from
    /// here on, it goes on seeing that moment.
    Reader(Connection),
    /// The connection everybody shares, kept from them until the copy is done.
    Shared(DbGuard<'a>),
}

/// Fix the moment that is copied: now, with `open` held, and let go of `open` again. `key` is the one the
/// store was opened with, read under the same guard. That is milliseconds, and PM goes on writing to the
/// store while it is copied. What is written meanwhile stays in the `-wal` file until the copy is done.
///
/// On a disk where the store can't have a `-wal` (`journal_mode` says so) a reader keeps everybody from
/// writing for as long as it reads. So `open` stays held there, and PM waits for the copy.
fn pin(open: DbGuard<'_>, key: Secret) -> Result<Pinned<'_>> {
    // The very file that is open, and not where the vault is said to be.
    let path = open.path().ok_or_else(|| {
        Error::Other("the database isn't in a file that can be read again".into())
    })?;
    let reader = db::open_reader(Path::new(path), key.expose())?;
    let mode: String = reader.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
    let from = if mode.eq_ignore_ascii_case("wal") {
        // `BEGIN` alone fixes nothing: the moment is that of the first read.
        reader.execute_batch("BEGIN; SELECT count(*) FROM sqlite_master;")?;
        Source::Reader(reader)
    } else {
        Source::Shared(open)
    };
    Ok(Pinned { from, key })
}

impl Pinned<'_> {
    /// The store as it was at that moment, to read from.
    fn store(&self) -> &Connection {
        match &self.from {
            Source::Reader(reader) => reader,
            Source::Shared(open) => open,
        }
    }

    /// Copy the store into `to`, a file that isn't there yet, page by page as it is: free pages come along,
    /// with what was deleted in them. The copy is under the store's own key, which is handed back. Whatever
    /// was kept of the store is let go of, however this ends.
    ///
    /// `each_batch` is told how much there is of it, from 0 to 1, after every batch, and an error from it
    /// ends the copy. What is at `to` then is for the caller to remove. Blocking.
    fn copy_to(self, to: &Path, each_batch: &mut dyn FnMut(f32) -> Result<()>) -> Result<Secret> {
        let mut copy = db::open_snapshot(to, self.key.expose())?;
        // SQLite would have the whole copy written out to the disk in the last batch, which can take longer
        // than anybody waits for the copy to give way. It is needed for no longer than PM runs.
        copy.execute_batch("PRAGMA synchronous = OFF")?;
        let pages = Backup::new(self.store(), &mut copy)?;
        let mut kept_out: Option<Instant> = None;
        loop {
            let step = pages.step(BATCH)?;
            match step {
                // Not by PM: a reader of a store in WAL mode waits for nobody, and otherwise the guard is held.
                StepResult::Busy | StepResult::Locked => {
                    if kept_out.get_or_insert_with(Instant::now).elapsed() >= PATIENCE {
                        return Err(Error::Other(
                            "another program keeps PM from reading its own database".into(),
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                _ => kept_out = None,
            }
            let now = pages.progress();
            let copied = now.pagecount - now.remaining;
            each_batch(copied as f32 / now.pagecount.max(1) as f32)?;
            if step == StepResult::Done {
                break;
            }
        }
        drop(pages);
        copy.close().map_err(|(_, e)| e)?;
        Ok(self.key)
    }
}

#[cfg(test)]
mod tests {
    use rusqlite::types::ValueRef;

    use super::super::migrate::{claim_vault_change, claim_vault_switch, TellTheWindows};
    use super::*;

    fn state(dir: &std::path::Path) -> AppState {
        AppState::for_tests(dir, &"00".repeat(32))
    }

    fn words<T>(refused: Result<T>) -> String {
        match refused {
            Err(e) => e.to_string(),
            Ok(_) => panic!("it was let in"),
        }
    }

    /// Whoever is turned away is told what is going on and what can be done about it, and nothing is left
    /// behind by asking.
    #[test]
    fn a_change_is_told_that_the_vault_is_being_copied() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        for (job, says, stop, does_not) in [
            (Job::Backup, "for a backup", "stop the backup in", "export"),
            (Job::Export, "for an export", "stop the export in", "backup"),
        ] {
            let copying = Copying::start(&state, job).unwrap();
            // Something shorter that goes on as well is not what is worth knowing about.
            let _moment = state.hold_vault(HeldFor::AMoment).unwrap();
            let told = words(claim_vault_change(&state));
            assert!(told.contains(says) && told.contains(stop), "{told}");
            assert!(!told.contains(does_not), "{told}");
            assert!(state.index_holder().is_none());
            drop(copying);
        }
        // An import is, and it is named first.
        let _copying = Copying::start(&state, Job::Backup).unwrap();
        let _import = state.hold_vault(HeldFor::Import).unwrap();
        assert!(words(claim_vault_switch(&state, dir.path())).contains("adding files"));
    }

    /// A shared vault that is made private is changed twice in a row, and the claim is nobody's in between.
    /// A copy that began there would have the second change refused, and the vault left in the middle.
    #[test]
    fn no_copy_starts_between_two_changes_that_belong_together() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        let windows = TellTheWindows::by(&state, |_| ());
        assert!(state.index_holder().is_none() && !state.vault_is_held());
        let changing = IndexHolder::VaultChange.busy_message();
        assert_eq!(words(state.mark_vault()), changing);
        assert_eq!(words(Copying::start(&state, Job::Backup)), changing);
        assert!(!state.vault_is_held());
        // Everybody else gets on with it, and the second change waits for them as ever.
        drop(state.hold_vault(HeldFor::Import).unwrap());
        drop(claim_vault_change(&state).unwrap());

        // Who exports has just chosen where to, and is made to wait instead.
        std::thread::scope(|threads| {
            let export = threads.spawn(|| Copying::start(&state, Job::Export).map(drop));
            std::thread::sleep(std::time::Duration::from_millis(150));
            assert!(!export.is_finished());
            drop(windows);
            export.join().unwrap().unwrap();
        });
        drop(Copying::start(&state, Job::Backup).unwrap());
        assert!(!state.vault_is_held());
    }

    /// Everything a copy gives way to, with a reason for the person where there is one to read it.
    #[test]
    fn a_copy_gives_way() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        for (job, cancelled, gone) in [
            (Job::Backup, "Backup cancelled.", "Back up again when"),
            (Job::Export, "Export cancelled.", "Export it again when"),
        ] {
            let copying = Copying::start(&state, job).unwrap();
            copying.go_on().unwrap();
            // A Rebuild and a save are none of its business.
            for other in [IndexHolder::Rebuild, IndexHolder::Saving] {
                let _claim = state.claim_index(other).unwrap();
                assert_eq!(copying.stop(), None);
            }
            state.backup_cancel.store(true, Ordering::SeqCst);
            assert_eq!(words(copying.go_on()), cancelled);
            state.backup_cancel.store(false, Ordering::SeqCst);

            let handing_over = state.claim_index(IndexHolder::HandOff).unwrap();
            assert!(words(copying.go_on()).contains(gone));
            // Another failure at that moment is not the reason; without one it is said as it came.
            let e = || Error::Other("No such file".into());
            assert!(copying.ended_by(e()).to_string().contains(gone));
            drop(handing_over);
            assert_eq!(copying.ended_by(e()).to_string(), "No such file");
        }
        let copying = Copying::start(&state, Job::Backup).unwrap();
        // The lock was lost: no hand-off, only a store that is gone.
        drop(state.take_conn().unwrap());
        assert_eq!(copying.stop(), Some(Stop::VaultGone));
    }

    /// A shared vault's settings say which passphrase opens it, and must go with the key the copy is under.
    #[test]
    fn a_copy_goes_with_settings_that_ask_for_its_key() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        let copying = Copying::start(&state, Job::Backup).unwrap();
        let check = |settings: &VaultMeta, key| copying.check_settings(settings, key);
        let (root, _) = state.rules_io().unwrap();
        let private = super::super::load_meta(&root).unwrap().unwrap();
        let (mut shared, master) = super::super::new_passphrase("a passphrase", 1).unwrap();
        let key = super::super::db_key_hex(&master);
        let other = state.session_db_key().unwrap();
        assert!(words(check(&shared, &key)).contains("another vault's"));
        shared.vault_id.clone_from(&private.vault_id);
        check(&shared, &key).unwrap();
        let refused = words(check(&shared, &other));
        let lead = "nothing was saved: the vault is open with another key than its settings \
                    (vault-meta.json) ask for";
        assert!(refused.starts_with(lead), "{refused}");
        assert!(refused.ends_with(". Restart PM and try again."));
        // Whatever they call the vault: a private one has no passphrase, and nothing that tells one.
        shared.key_mode = KeyMode::Device;
        assert!(check(&shared, &other).is_err());
        check(&private, &other).unwrap();
        // Without it no passphrase is ever the right one.
        shared.key_mode = KeyMode::Passphrase;
        shared.verifier = None;
        assert!(check(&shared, &key).is_err());
    }

    // --- the store's copy ------------------------------------------------------------------------------

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    /// The open store pinned as it is now, as a backup does it.
    fn pin_now(state: &AppState) -> Pinned<'_> {
        pin(state.conn().unwrap(), state.session_db_key().unwrap()).unwrap()
    }

    /// Where a chunk is among the vectors. No two are at the same place, so the nearest to each is itself.
    fn vector(id: i64) -> Vec<u8> {
        let at = |n: i64| ((id * 7919 + n * 104_729) % 1_000_003) as f32 / 1_000_003.0;
        (0..384).flat_map(|n| at(n).to_le_bytes()).collect()
    }

    /// Chunks as an import writes them: the text, its words and its vector.
    fn write_chunks(conn: &Connection, ids: std::ops::Range<i64>, word: &str) {
        let tx = conn.unchecked_transaction().unwrap();
        tx.execute(
            "INSERT OR IGNORE INTO documents(id, vault_path, content_hash) VALUES (1, 'd.md', 'h')",
            [],
        )
        .unwrap();
        for id in ids {
            let text = format!("{word}{id} {}", "the walrus meets on Monday ".repeat(8));
            tx.execute(
                "INSERT INTO chunks(id, document_id, ordinal, content, char_count) VALUES (?1, 1, ?1, ?2, 1)",
                rusqlite::params![id, text],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
                rusqlite::params![id, text],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO chunk_vec(rowid, embedding) VALUES (?1, ?2)",
                rusqlite::params![id, vector(id)],
            )
            .unwrap();
        }
        tx.commit().unwrap();
    }

    fn delete_chunk(conn: &Connection, id: i64) {
        for sql in [
            "DELETE FROM chunk_vec WHERE rowid = ?1",
            "DELETE FROM chunks_fts WHERE rowid = ?1",
            "DELETE FROM chunks WHERE id = ?1",
        ] {
            conn.execute(sql, [id]).unwrap();
        }
    }

    fn one<T: rusqlite::types::FromSql>(conn: &Connection, sql: &str) -> T {
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    /// Everything in the store: each table that is really in the file (a search index is, as the tables
    /// under it), with how many rows it has and a hash of them all.
    fn contents(conn: &Connection) -> std::collections::BTreeMap<String, (usize, String)> {
        let tables: Vec<String> = conn
            .prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'",
            )
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let hashed = |table: &String| {
            let mut stmt = conn.prepare(&format!("SELECT * FROM \"{table}\"")).unwrap();
            let columns = stmt.column_count();
            let (mut hash, mut count) = (blake3::Hasher::new(), 0);
            let mut rows = stmt.query([]).unwrap();
            while let Some(row) = rows.next().unwrap() {
                count += 1;
                for column in 0..columns {
                    let value = row.get_ref(column).unwrap();
                    hash.update(value.data_type().to_string().as_bytes());
                    match value {
                        ValueRef::Null => hash.update(b""),
                        ValueRef::Integer(n) => hash.update(&n.to_le_bytes()),
                        ValueRef::Real(n) => hash.update(&n.to_le_bytes()),
                        ValueRef::Text(bytes) | ValueRef::Blob(bytes) => {
                            hash.update(&bytes.len().to_le_bytes()).update(bytes)
                        }
                    };
                }
            }
            (count, hash.finalize().to_string())
        };
        tables.iter().map(|t| (t.clone(), hashed(t))).collect()
    }

    /// The copy at `path` is a sound store under `key`: every page is as SQLCipher wrote it, and every table
    /// and index agree.
    fn sound(path: &std::path::Path, key: &str) -> Connection {
        let copy = db::open_snapshot(path, key).unwrap();
        let bad_pages: Vec<String> = copy
            .prepare("PRAGMA cipher_integrity_check")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(bad_pages.is_empty(), "{bad_pages:?}");
        assert_eq!(one::<String>(&copy, "PRAGMA integrity_check"), "ok");
        copy.execute(
            "INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('integrity-check', 1)",
            [],
        )
        .unwrap();
        copy
    }

    fn found(conn: &Connection, word: &str) -> i64 {
        conn.query_row(
            "SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH ?1",
            [word],
            |r| r.get(0),
        )
        .unwrap()
    }

    fn nearest(conn: &Connection, id: i64) -> i64 {
        conn.query_row(
            "SELECT rowid FROM chunk_vec WHERE embedding MATCH ?1 ORDER BY distance LIMIT 1",
            [vector(id)],
            |r| r.get(0),
        )
        .unwrap()
    }

    /// What this whole module rests on, and the documentation doesn't promise for SQLCipher: SQLite's online
    /// backup, from a reader that has a read transaction open, copies that one moment of a store in WAL mode,
    /// however much another connection commits between two batches, and it never starts over. Without the
    /// transaction it does, at every write.
    #[test]
    fn sqlite_copies_one_moment_of_a_store_that_is_written_to() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let live = db::open(&path, KEY).unwrap();
        write_chunks(&live, 1..3001, "word");
        for id in (1..3001).step_by(7).chain(1000..1500) {
            delete_chunk(&live, id);
        }
        assert!(one::<i64>(&live, "PRAGMA freelist_count") > 0);
        for pinned in [true, false] {
            let reader = db::open_reader(&path, KEY).unwrap();
            assert_eq!(one::<String>(&reader, "PRAGMA journal_mode"), "wal");
            if pinned {
                reader.execute_batch("BEGIN").unwrap();
            }
            let then = contents(&reader);
            assert_eq!(then, contents(&live));
            assert_eq!(nearest(&reader, 2999), 2999);
            let pages: i32 = one(&reader, "PRAGMA page_count");

            let to = dir.path().join(format!("copy {pinned}"));
            let mut copy = db::open_snapshot(&to, KEY).unwrap();
            let backup = Backup::new(&reader, &mut copy).unwrap();
            let (mut left, mut batches, mut again) = (pages, 0, 0);
            const BATCH: i32 = 100;
            let first_new = one::<i64>(&live, "SELECT max(id) FROM chunks") + 1;
            loop {
                let step = backup.step(BATCH).unwrap();
                batches += 1;
                let now = backup.progress();
                if now.remaining >= left {
                    again += 1;
                }
                left = now.remaining;
                if step == StepResult::Done {
                    break;
                }
                assert_eq!(step, StepResult::More);
                if pinned {
                    assert_eq!(now.pagecount, pages);
                }
                if batches > 60 && !pinned {
                    break;
                }
                // New pages, changed ones and freed ones, and the WAL copied into the store as far as it goes.
                let id = first_new + i64::from(batches) * 20;
                write_chunks(&live, id..id + 20, "later");
                delete_chunk(&live, 2 + i64::from(batches) * 7);
                live.execute("UPDATE documents SET title = title || '!'", [])
                    .unwrap();
                live.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(()))
                    .unwrap();
            }
            drop(backup);
            eprintln!("pinned {pinned}: {pages} pages, {batches} batches, went back {again} times");
            if !pinned {
                assert!(again > 0, "it starts over without the transaction");
                continue;
            }
            assert_eq!((left, again), (0, 0));
            assert_eq!(batches, (pages + BATCH - 1) / BATCH);
            drop((copy, reader));

            assert_ne!(contents(&live), then);
            let copy = sound(&to, KEY);
            assert_eq!(contents(&copy), then);
            assert_eq!(found(&copy, "word2"), 1);
            let chunks: i64 = one(&copy, "SELECT count(*) FROM chunks");
            assert_eq!(found(&copy, "walrus"), chunks);
            assert_eq!(found(&copy, &format!("later{}", first_new + 20)), 0);
            assert_eq!(found(&live, &format!("later{}", first_new + 20)), 1);
            assert_eq!(nearest(&copy, 2999), 2999);
            // And it is a store like any other: it can be written to.
            write_chunks(&copy, 9001..9003, "more");
            assert_eq!((found(&copy, "more9001"), nearest(&copy, 9002)), (1, 9002));
        }
    }

    /// The freeze: between any two batches somebody else gets the store and writes to it, and the minute's
    /// turn that empties the `-wal` comes round. None of it is in the copy, all of it is in the store.
    #[test]
    fn nobody_waits_while_the_store_is_copied() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        write_chunks(&state.conn().unwrap(), 1..600, "word");
        let then = contents(&state.conn().unwrap());
        let pinned = pin_now(&state);
        let write = |id: i64| {
            let open = state.db.try_lock().expect("the store was kept from us");
            write_chunks(open.as_ref().unwrap(), id..id + 1, "later");
        };
        write(1000);
        let (mut batches, mut last) = (0, 0.0);
        let to = dir.path().join("copy");
        let each_batch = &mut |copied| {
            assert!(copied > last && copied <= 1.0, "{last}, then {copied}");
            last = copied;
            batches += 1;
            write(1000 + batches);
            state.wipe_leftovers(false);
            Ok(())
        };
        let key = pinned.copy_to(&to, each_batch).unwrap();
        assert!(batches > 5, "{batches}");
        assert_eq!(last, 1.0);

        assert_eq!(key.expose(), state.session_db_key().unwrap().expose());
        let copy = sound(&to, key.expose());
        assert_eq!(contents(&copy), then);
        let written = "SELECT count(*) FROM chunks WHERE id >= 1000";
        assert_eq!(one::<i64>(&copy, written), 0);
        let live = state.conn().unwrap();
        assert_eq!(one::<i64>(&live, written), batches + 1);
        // Nothing reads it any longer, so what was written is folded in, and the `-wal` is empty again.
        db::empty_wal(&live, false).unwrap();
    }

    /// Where the store can't be read and written at the same time, everybody waits, as they always did, and
    /// the copy is as good. Another program's lock on it is sat out, and what that program wrote is copied.
    #[test]
    fn a_store_with_no_wal_is_copied_while_everybody_waits() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        {
            let conn = state.conn().unwrap();
            write_chunks(&conn, 1..600, "word");
            let mode: String = one(&conn, "PRAGMA journal_mode = DELETE");
            assert_eq!(mode, "delete");
            // It is told that there is a lock at once, not after five seconds.
            conn.busy_timeout(Duration::ZERO).unwrap();
        }
        let then = contents(&state.conn().unwrap());
        for another_program in [false, true] {
            let to = dir.path().join(format!("copy {another_program}"));
            let path = dir.path().join("pm.sqlite");
            let other = db::open_snapshot(&path, &"00".repeat(32)).unwrap();
            let mut other = another_program.then_some(other);
            let (mut seen, mut writing) = (Vec::new(), None);
            let each_batch = &mut |copied: f32| {
                assert!(state.db.try_lock().is_err(), "somebody could write");
                seen.push(copied);
                if let Some(other) = other.take_if(|_| copied > 0.5) {
                    other.execute_batch("BEGIN EXCLUSIVE").unwrap();
                    write_a_setting(&other);
                    writing = Some(std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(200));
                        other.execute_batch("COMMIT").unwrap();
                    }));
                }
                Ok(())
            };
            let key = pin_now(&state).copy_to(&to, each_batch).unwrap();
            assert_eq!(
                writing.map(|it| it.join().unwrap()).is_some(),
                another_program
            );
            let went_on = seen.windows(2).all(|two| two[0] < two[1]);
            assert_eq!(went_on, !another_program, "{seen:?}");
            let copy = contents(&sound(&to, key.expose()));
            assert_eq!(copy, contents(&state.conn().unwrap()));
            assert_eq!(copy == then, !another_program);
        }
    }

    fn write_a_setting(conn: &Connection) {
        db::set_setting(conn, "something", "written").unwrap();
    }

    /// When a copy is over, however it ended, nothing of it has the vault's files open, the store or what it
    /// made: Windows neither moves nor deletes a file that somebody has open, and the `-wal` is folded in by
    /// whoever closes the store last.
    #[test]
    fn the_vault_can_go_elsewhere_right_after_a_copy() {
        for how in ["done", "stopped", "panicked"] {
            let dir = tempfile::tempdir().unwrap();
            let state = state(dir.path());
            write_chunks(&state.conn().unwrap(), 1..200, "word");
            let root = dir.path().join("vault-root");
            std::fs::create_dir(root.join("vault")).unwrap();
            std::fs::write(root.join("vault/d.md"), "The document of these chunks.").unwrap();
            let work = dir.path().join("work");
            std::fs::create_dir(&work).unwrap();
            let report = &mut |_, done| match how {
                "stopped" => state.backup_cancel.store(done > 0.3, Ordering::SeqCst),
                "panicked" if done > 0.3 => panic!("on purpose"),
                _ => {}
            };
            let copied = std::panic::AssertUnwindSafe(|| {
                let copying = Copying::start(&state, Job::Backup).unwrap();
                copying.copy_into(&work, &work.join("store"), |_, _| Ok(()), report)
            });
            let ended = std::panic::catch_unwind(copied);
            assert_eq!(ended.is_err(), how == "panicked");
            assert_eq!(matches!(ended, Ok(Ok(_))), how == "done");
            assert!(!state.vault_is_held());
            let copy = std::fs::read_to_string(work.join("vault/d.md")).unwrap();
            assert_eq!(copy, "The document of these chunks.");
            std::fs::remove_dir_all(&work).unwrap();
            write_a_setting(&state.conn().unwrap());
            drop(state.take_conn().unwrap());
            assert!(!dir.path().join("pm.sqlite-wal").exists(), "{how}");
            let moved = dir.path().join("moved");
            std::fs::rename(&root, &moved).unwrap();
            std::fs::rename(dir.path().join("pm.sqlite"), moved.join("pm.sqlite")).unwrap();
            sound(&moved.join("pm.sqlite"), &"00".repeat(32));
        }
    }

    /// Not a test: it makes the store of a sandbox as big as that of somebody who has used PM for years, to
    /// see in the real app that nobody waits while it is copied. What it adds is noise in a table of its own,
    /// which PM never reads. PM must not be running there, and never on a vault that is somebody's.
    ///
    /// `PM_GROW_STORE` is the `pm.sqlite`, `PM_GROW_KEY` its key (64 hex) and `PM_GROW_GB` how big it gets.
    #[test]
    #[ignore = "fills the store it is pointed at with noise"]
    fn grow_a_store() {
        let told = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
        let store = std::path::PathBuf::from(told("PM_GROW_STORE"));
        assert!(store.is_file(), "there is no store there");
        let gigabytes: f64 = told("PM_GROW_GB").parse().unwrap();
        // Not migrated, so that the PM it was made with can still open it.
        let conn = db::open_unmigrated(&store, &told("PM_GROW_KEY")).unwrap();
        conn.execute_batch(
            "PRAGMA synchronous = OFF;
             CREATE TABLE IF NOT EXISTS noise (id INTEGER PRIMARY KEY, bytes BLOB NOT NULL);",
        )
        .unwrap();
        while (strip::store_bytes(&conn).unwrap() as f64) < gigabytes * 1e9 {
            conn.execute(
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000) \
                 INSERT INTO noise(bytes) SELECT randomblob(4000) FROM n",
                [],
            )
            .unwrap();
        }
        db::empty_wal(&conn, true).unwrap();
    }
}
