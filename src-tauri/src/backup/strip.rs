// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The one way a copy of the store leaves this computer (Mods spec D4, §1.11, §1.14).
//!
//! A copy is made of one moment of the live store, page by page, with the vault's files beside it
//! ([`Copying::copy_into`]), and it leaves in three kinds of file: a `.pmbackup` (typed, scheduled, or
//! pushed to Proton, Google Drive or a folder: `backup::pack`), and the same-machine export zip
//! (`commands::export`). Each of them goes through [`copy_for_leaving`] and nothing else, so what can't
//! leave is decided in one place:
//!
//! - **Always out:** `mod_secrets` (the user's typed credentials; they re-enter them after a
//!   restore, as they do their keychain ones), `mcp_clients` (connected apps' token hashes: a
//!   device's, never a vault's), the mail (`mail_folders`, `mail_messages`, `mail_filings`, `mail_drafts`, `mail_draft_files`, `mail_not_waiting`, `mail_tags`, `mail_tagged`, `mail_rules`, `mail_ruled`, `mail_tidying`, `mail_tidying_mails`, `mail_tidy_left`: other people's letters, and
//!   the mailbox still has them), the entries of watched documents (`watched_documents`,
//!   `watched_entries`, and where they were filed, `entry_filings`: the documents still have them, and `watches` stays), PM's own record (`record_runs`,
//!   `record_events`, `record_days`, and the assistant's log, `record_asked`, `record_asked_steps`: about this computer), what documents said before an edit (`document_versions` of `what = 'before'`: their files stay on this computer), the key of the map squares kept on this computer
//!   (`map_data::cache`; the squares are in no backup), `mod_doc_data` and cache-class `mod_kv`
//!   (rebuildable), and every
//!   mod installed from a developer's test folder (`installed_from = 'folder'`: nothing a restore
//!   could install again, and unpublished work), with the rows that hang off it. Such a mod's
//!   name also sits where its `mods` row can't take it along (no FK, by design): its gifts'
//!   attribution (`mod_ledger`: id, name, author, source repo) is blanked to "a test mod", its
//!   spend (`usage_log.mod_id`) loses the id, and its overlay leaves the calendar's hidden set. The
//!   gift attribution of an unsigned mod that is already uninstalled is blanked the same way (its
//!   ledger rows outlive its row, and the ledger doesn't record how it was installed, so every
//!   unsigned mod with no `mods` row is treated as a test mod there).
//! - **Out unless the user wants them** (`BACKUP_COPIES_KEY`, default off): the copies of cloud files
//!   (`file_copies`, whose rows hold their keys). The cloud has those files. On, a backup also holds the
//!   copies themselves (`backup::pack`), encrypted as they are; an export never does.
//! - **In every backup and in no export:** the health export files the person had PM keep (`health_files`, and the
//!   files as the copies above). PM's may be the last one there is.
//! - **Never taken out:** what is only on this computer of an edited document, an edit that wasn't sent yet
//!   (`document_edits`) and a version that lost to another (`document_versions` of `what = 'lost'`).
//! - **Never taken out:** what was typed in the document editor and not saved (`document_drafts`).
//! - **Never taken out:** the spend of a mod that has been uninstalled keeps the mod's id
//!   (`usage_log.mod_id`, I-29), so the history still says what spent the money. That includes a
//!   test mod's id once it has been uninstalled: nothing left says how it was installed.
//! - **Never taken out, and never sent on its own again:** a calendar change that waits for a connection
//!   (`calendar_waiting`): it may be the only copy of what somebody wrote, and the PM it was made in may
//!   have sent it since. In the copy each one asks first (I-62). The saves of the last ten minutes
//!   (`calendar_just_saved`) are this computer's and stay on it.
//! - **Out unless the user keeps it** (`BACKUP_MOD_DATA_KEY`, default on): content-class `mod_kv`,
//!   the mods' own saved data, and `mod_focus_lines` and `mod_things`, which can be that data's own words
//!   (a list the person typed). Off, a restore brings those mods back empty. One exception, made by
//!   the restore and not here: a Pinboard that moved into its mod still has its legacy snapshot in
//!   `settings` (never stripped), and the restore copies that back into the mod, so a backup then
//!   holds the board as it was when the Pinboard moved, and not the edits made since
//!   (`autoinstall::rearm_pinboard`). Someone whose board never moved (no legacy board, or a blank
//!   one) has nothing to give back: their backup taken with this off holds no Pinboard board at all.
//! - **Never taken out:** `mod_overlay` and the gift rows (`mod_ledger` and the tasks and
//!   milestones they name). The overlay is calendar entries a mod published into a core table; it
//!   is derived and carries nothing private, so it stays. Gifts are core tasks and milestones that
//!   are the user's own whatever made them (I-16, I-29). Neither is "a mod's data" in the sense the
//!   toggle or D4 means.
//!
//! The strip runs on the COPY's own connection, never on the live store. Without `secure_delete` a
//! `DELETE` leaves the row's bytes in the page (and a deleted overflow page on the free list), and
//! the strip doesn't rest on SQLCipher's default for it: it sets it, deletes, and then rewrites the
//! copy with a `VACUUM`
//! (`VACUUM INTO` the file that leaves, so the rewrite needs no temporary database: the bundled
//! SQLCipher keeps those in memory, `SQLITE_TEMP_STORE=2`, and an in-place `VACUUM` of a multi-GB
//! store would hold a whole copy in RAM). That rewrite also drops the live store's free pages, which the
//! first copy still has, with whatever was deleted in them. The tests read every decrypted page, free
//! ones included, to prove the values are gone. If any step fails both files are deleted and the caller
//! gets an error: a backup that might hold a secret is never written.
//!
//! **Where.** The copies are made in [`WORK_DIR`] under PM's data dir, never the OS temp dir (tmpfs,
//! which is RAM, on many Linux desktops). That is the store's own disk for a default vault, but not
//! for a moved or pointed one, whose store is elsewhere: the copies sit beside PM's data folder.
//! Before the first copy the volume must have room for the run's peak ([`room_needed`]): the vault's files
//! and twice the store (the first copy and the rewrite, and then the rewrite and the store in the archive),
//! and those files once more if the archive is written to the same volume, be it into this folder (a
//! scheduled or cloud backup) or to where the user chose. Some is left over for the user's own saves. An
//! archive that goes to another volume has to fit there. (A cloud restore's download is not measured: its
//! size isn't known to the command.)
//!
//! **For how long.** The store in a copy is encrypted; the notes in it are as they are in the vault, so
//! those of a private vault whose files aren't encrypted are readable there. The copy goes as soon as the
//! archive is made of it ([`clear_copy`]), before an upload begins, and the folder when its guard drops,
//! whether the run worked or not. PM's exit runs no destructors: a run it couldn't wait for has its copy
//! taken away there ([`clear_at_exit`]). What a crash left goes at the next start ([`sweep_work_dir`]).
//!
//! **Which key.** The copy is made and opened with the key the live store was opened with, read from the
//! open session ([`AppState::session_db_key`]) under the DB guard that fixed the moment of the copy, never
//! from the keychain: a passphrase vault whose key this account didn't cache is still open, and still backs
//! up, and a copy can't be keyed differently from the store it was taken from.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use rusqlite::{Connection, OptionalExtension};

use super::manifest::BackupMod;
use super::BackupPhase;
use crate::db;
use crate::error::{Error, Result};
use crate::hardware::Volume;
use crate::mods::store;
use crate::secret::Secret;
use crate::vault::copy::files::BEING_COPIED;
use crate::vault::copy::{Copied, Copying, Stop};
use crate::vault::{DB_FILENAME, MARKDOWN_DIRNAME};
use crate::wipe::remove_retrying;
use crate::AppState;

/// The folder under PM's data dir where a copy of the store is made, stripped and (for a backup)
/// packed before it leaves. One folder per run inside it ([`work_dir`]).
pub const WORK_DIR: &str = "copies-in-progress";

/// What a stripped attribution reads as: a folder mod's gifts keep a maker, just not which one.
pub const STRIPPED_MOD_NAME: &str = "a test mod";

/// `settings` key of "Also save mod data in my backups" (Backup settings): `"true"` or `"false"`,
/// on when absent. Per vault (it travels in the store's own `settings`), like the schedule.
pub const BACKUP_MOD_DATA_KEY: &str = "backup_mod_data";

/// `settings` key of "Also save copies of cloud files in my backups": `"true"` or `"false"`, off when
/// absent. Per vault, as the one above.
pub const BACKUP_COPIES_KEY: &str = "backup_file_copies";

/// What a copy of the store keeps of what can be left out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Keeps {
    /// What mods have saved.
    pub mod_data: bool,
    /// The copies of cloud files: here their rows, and [`super::pack`] puts the files beside them.
    pub copies: bool,
    /// The same for the health export files the person had PM keep (`health::kept`).
    pub exports: bool,
}

impl Keeps {
    /// What mods have saved, and no files from beside the vault.
    pub(crate) const MODS: Self = Self {
        mod_data: true,
        copies: false,
        exports: false,
    };

    /// What this vault's backups keep.
    pub(crate) fn in_backups(state: &AppState) -> Result<Self> {
        Ok(Self {
            mod_data: keep_mod_data(state)?,
            copies: db::get_bool(&*state.conn()?, BACKUP_COPIES_KEY, false)?,
            exports: true,
        })
    }

    /// Whether there are files to put beside the vault.
    pub(crate) fn has_files(self) -> bool {
        self.copies || self.exports
    }
}

/// The tables a mod's row owns through `mod_id REFERENCES mods(id) ON DELETE CASCADE`. A folder
/// mod's rows in each go before the mod's own row, so the strip never depends on the cascade
/// firing on a fresh connection; the guard test checks this list against the schema, so a future
/// table that references `mods` can't be missed.
pub(crate) const MOD_CHILD_TABLES: [&str; 8] = [
    "mod_grants",
    "mod_kv",
    "mod_doc_data",
    "mod_secrets",
    "mod_overlay",
    "mod_focus_lines",
    "mod_things",
    "ai_reservations",
];

/// Whether this vault keeps the mods' saved data in its copies (the toggle, default on).
pub fn keep_mod_data(state: &AppState) -> Result<bool> {
    let conn = state.conn()?;
    db::get_bool(&conn, BACKUP_MOD_DATA_KEY, true)
}

/// A fresh, empty folder for one backup's, export's or restore's copies, under [`WORK_DIR`] in
/// `data_dir`. Removed with everything in it when the returned guard drops, on success and on
/// failure alike. `job` words a full disk as what was being done (a restore's download folder says
/// nothing was restored, not that a copy of the data wasn't saved).
///
/// Only [`WORK_DIR`] is created, never `data_dir` itself (`create_dir`, not `create_dir_all`): after
/// a full "remove PM completely" the data folder is gone on purpose and PM, still running on
/// Linux and macOS, must create nothing (`paths::prepare_data_dir`), so a run then fails here
/// instead of rebuilding the folder.
pub(crate) fn work_dir(data_dir: &Path, prefix: &str, job: Job) -> Result<tempfile::TempDir> {
    let parent = data_dir.join(WORK_DIR);
    let made = match std::fs::create_dir(&parent) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e),
    }
    .and_then(|()| tempfile::Builder::new().prefix(prefix).tempdir_in(&parent));
    made.map_err(|e| space_or(Error::from(e), &parent, job))
}

/// A failure of making or filling a folder, said as a full disk when it was one ([`no_space`], in
/// `job`'s words) and returned as it came otherwise.
pub(crate) fn space_or(e: Error, folder: &Path, job: Job) -> Error {
    if is_disk_full(&e) {
        no_space(folder, job)
    } else {
        e
    }
}

/// Remove what a backup or export that never finished left in [`WORK_DIR`]: run at boot, when none
/// can be in flight. Each entry is a copy of a vault, its notes readable if they are so in the vault, or an
/// archive (packed for the cloud, or downloaded from there), so nothing is kept. Best-effort; returns how
/// many entries went, and how many are still there.
pub fn sweep_work_dir(data_dir: &Path) -> (usize, usize) {
    let Ok(entries) = std::fs::read_dir(data_dir.join(WORK_DIR)) else {
        return (0, 0); // never made, or unreadable: nothing to do now
    };
    let gone = entries
        .flatten()
        .map(|entry| remove_retrying(&entry.path()));
    let (went, stayed): (Vec<bool>, Vec<bool>) = gone.partition(|gone| *gone);
    (went.len(), stayed.len())
}

/// Everything in `work`, a run's folder, goes but `keep`: the archive is made, and nothing else is needed of
/// the copy of the vault. An upload can take an hour, and that isn't how long notes should be readable here.
/// An error, which says so, if any of it is still there. Blocking.
pub(crate) fn clear_copy(work: &Path, keep: Option<&Path>) -> Result<()> {
    let mut all_gone = true;
    for entry in std::fs::read_dir(work)? {
        let path = entry?.path();
        all_gone &= keep == Some(path.as_path()) || remove_retrying(&path);
    }
    if all_gone {
        return Ok(());
    }
    Err(Error::Other(format!(
        "PM couldn't delete the copy of your vault that it worked on, and the notes in it may be readable \
         ({}). Restart PM, which deletes it",
        work.display()
    )))
}

/// PM is about to end beside a run it couldn't wait for: take its copy away, the notes first, as they may be
/// readable. The store in it is encrypted, and in use, which only Windows minds: there it stays until the
/// next start. Best-effort.
pub(crate) fn clear_at_exit(data_dir: &Path) {
    let runs = std::fs::read_dir(data_dir.join(WORK_DIR));
    for run in runs.into_iter().flatten().flatten() {
        let _ = std::fs::remove_dir_all(run.path().join(MARKDOWN_DIRNAME));
        let _ = std::fs::remove_file(run.path().join(BEING_COPIED));
        let _ = std::fs::remove_dir_all(run.path());
    }
}

/// The folder to name to a person instead of `folder`: PM's own, for one of a run's, which is gone by the time
/// it is read about.
fn as_told(folder: &Path) -> std::path::Display<'_> {
    folder
        .ancestors()
        .find(|at| at.file_name().is_some_and(|name| name == WORK_DIR))
        .and_then(Path::parent)
        .unwrap_or(folder)
        .display()
}

/// A copy of the vault that is ready to leave, and the mods its store holds (for the manifest).
#[derive(Debug)]
pub(crate) struct Leaving {
    pub copied: Copied,
    pub mods: Vec<BackupMod>,
}

/// Copy the whole vault into `folder` (an empty [`work_dir`]) as it may leave, its store stripped: the only
/// way a copy of the store leaves (module doc). The vault is held for no longer than it is copied
/// ([`Copying::copy_into`]), so by the strip `copying` has been let go of.
///
/// `archive_in`: the folder the archive is going to be written to, which has to have room for it. `report` is
/// told how far the copy is, and when the strip begins, which can't be stopped part-way and says no more.
/// Blocking: call inside `spawn_blocking`.
pub(crate) fn copy_for_leaving(
    copying: Copying<'_>,
    folder: &Path,
    keeps: Keeps,
    archive_in: &Path,
    report: &mut dyn FnMut(BackupPhase, f32),
) -> Result<Leaving> {
    let volume = crate::hardware::volume_of;
    copy_checked(copying, folder, keeps, archive_in, report, volume)
}

/// [`copy_for_leaving`] with the look at the disks passed in (`volume`: the one holding a folder, none when
/// unknown), so a test can make one full.
fn copy_checked(
    copying: Copying<'_>,
    folder: &Path,
    keeps: Keeps,
    archive_in: &Path,
    report: &mut dyn FnMut(BackupPhase, f32),
    volume: impl Fn(&Path) -> Option<Volume>,
) -> Result<Leaving> {
    let (state, job) = (copying.hold.state, copying.job());
    let dest = folder.join(DB_FILENAME);
    let work = work_path(&dest);
    let copies = if keeps.has_files() {
        crate::file_copies::bytes_of(&*state.conn()?, keeps.copies, keeps.exports)?
    } else {
        0
    };
    let room = |store: u64, files: u64| {
        let (here, there) = (volume(folder), volume(archive_in));
        let same = match (&here, &there) {
            (Some(here), Some(there)) => here.shares_space_with(there),
            _ => folder == archive_in,
        };
        check_space(
            here,
            // The copies are in the archive, and take no room beside it (`pack::link_copies`).
            room_needed(store, files, same).saturating_add(if same { copies } else { 0 }),
            Writes::Copy,
            folder,
            job,
        )?;
        if same {
            return Ok(());
        }
        // Both in it as they are, at most: neither may get any smaller.
        let archive = store.saturating_add(files).saturating_add(copies);
        check_space(there, archive, Writes::Archive, archive_in, job)
    };
    let copied = copying
        .copy_into(folder, &work, room, report)
        .inspect_err(|_| discard(&work))?;
    report(BackupPhase::Strip, 0.0);
    let mods = strip_into(&work, &dest, &copied.key, keeps, job)?;
    if state.backup_cancel.load(Ordering::SeqCst) {
        return Err(job.stopped(Stop::Asked));
    }
    Ok(Leaving { copied, mods })
}

/// Make `dest`, the store that leaves, out of the first copy at `work`, which is gone afterwards whatever
/// happened. Returns the mods in it.
fn strip_into(
    work: &Path,
    dest: &Path,
    key: &Secret,
    keeps: Keeps,
    job: Job,
) -> Result<Vec<BackupMod>> {
    let stripped = strip_snapshot(work, dest, key.expose(), keeps);
    discard(work);
    stripped.map_err(|e| {
        // Nothing half-stripped is left to be picked up by mistake.
        discard(dest);
        if is_disk_full(&e) {
            no_space(dest.parent().unwrap_or(dest), job)
        } else {
            Error::Other(format!(
                "{}: PM couldn't take the mods' private data out of the copy of your data ({e})",
                job.lead()
            ))
        }
    })
}

/// Where the first copy is made and stripped, beside `dest`, which only the rewrite writes.
fn work_path(dest: &Path) -> PathBuf {
    let mut name = dest.file_name().unwrap_or_default().to_os_string();
    name.push(".stripping");
    dest.with_file_name(name)
}

/// Whether an error is the disk being full (`SQLITE_FULL` from a copy, or the OS's own). An error
/// that reached here as text (the Proton CLI's own stderr, which PM can only quote) is recognised by
/// the OS's two spellings of it.
fn is_disk_full(e: &Error) -> bool {
    match e {
        Error::Sqlite(e) => e.sqlite_error_code() == Some(rusqlite::ErrorCode::DiskFull),
        Error::Io(e) => e.kind() == std::io::ErrorKind::StorageFull,
        // The export zip's own writer wraps the OS error (its entry headers and final directory).
        Error::Zip(zip::result::ZipError::Io(e)) => e.kind() == std::io::ErrorKind::StorageFull,
        Error::Other(m) => {
            let m = m.to_ascii_lowercase();
            m.contains("no space left on device")
                || m.contains("not enough space on the disk")
                // SQLite's own text for `SQLITE_FULL`, which the restore's open/prepare steps
                // stringify into their message (and so lose the typed code).
                || m.contains("database or disk is full")
        }
        _ => false,
    }
}

/// A full disk is said as one, not as a strip that failed: nothing about the user's data is wrong.
fn no_space(folder: &Path, job: Job) -> Error {
    // A copy of the store is made for a backup and an export; a restore's folder holds the archive
    // downloaded from the cloud, whose size isn't known ahead.
    let lead = job.lead();
    let (what, room) = match job {
        Job::Restore => (
            "downloading the backup",
            "the whole backup file and what is unpacked from it",
        ),
        // The peak with the archive on the same disk ([`room_needed`]), as this failure can't know better.
        Job::Backup | Job::Export => (
            "the copy of your data",
            "up to two copies of your whole vault",
        ),
    };
    Error::Other(format!(
        "{lead}: there isn't enough free disk space for {what}. PM works in its own folder ({}), \
         and needs room there for {room} while it does",
        as_told(folder)
    ))
}

/// What was being written when the disk filled, for the wording ([`say_if_disk_full`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Job {
    Backup,
    /// A restore: the archive downloaded from a cloud destination, and what is unpacked from it.
    Restore,
    /// The export zip.
    Export,
}

impl Job {
    /// How a failed run starts its message: what the user is left with.
    pub(crate) fn lead(self) -> &'static str {
        match self {
            Job::Backup => "nothing was saved",
            Job::Restore => "nothing was restored",
            Job::Export => "the export wasn't finished",
        }
    }

    /// What a run says that was stopped before it was done.
    pub(crate) fn stopped(self, why: Stop) -> Error {
        let words = match (why, self) {
            (Stop::Asked, Job::Backup) => "Backup cancelled.",
            (Stop::Asked, Job::Export) => "Export cancelled.",
            // Nothing about a restore depends on the vault that is open.
            (_, Job::Restore) => "Restore cancelled.",
            (Stop::VaultGone, Job::Backup) => {
                "Your vault went to PM in another account while it was being backed up, so nothing was \
                 saved. Back up again when you have it back."
            }
            (Stop::VaultGone, Job::Export) => {
                "Your vault went to PM in another account while it was being exported, so nothing was \
                 saved. Export it again when you have it back."
            }
        };
        Error::Other(words.into())
    }

    /// What a run says that a Rebuild keeps from having a store that names every file.
    pub(crate) fn not_during_a_rebuild(self) -> Error {
        let again = match self {
            Job::Export => "Export your data",
            Job::Backup | Job::Restore => "Back up",
        };
        Error::Other(format!(
            "{}: PM is rebuilding its index. {again} when that has finished.",
            self.lead()
        ))
    }

    /// What to say of a run that `e` ended once it had its copy of the vault, when only the person, or PM's
    /// exit, tells it to stop ([`Copying::ended_by`] before that).
    pub(crate) fn ended_by(self, state: &AppState, e: Error) -> Error {
        if state.backup_cancel.load(Ordering::SeqCst) {
            self.stopped(Stop::Asked)
        } else {
            say_if_disk_full(e, self)
        }
    }
}

/// A write failing because the disk filled is said as that, not as the raw I/O error; any other
/// failure is returned as it came. For the pack, which writes the archive after the copy's
/// space check passed (the destination may be another volume, or the disk may have filled with the
/// user's own saves since), and for the restore's download and unpacking and the export zip, whose
/// sizes aren't checked ahead.
pub(crate) fn say_if_disk_full(e: Error, job: Job) -> Error {
    if !is_disk_full(&e) {
        return e;
    }
    Error::Other(
        match job {
            Job::Backup => {
                "nothing was saved: the disk ran out of space while the backup was being written. \
                 Free some space on the disk holding the backup's destination and PM's data \
                 folder, and try again"
            }
            Job::Restore => {
                "nothing was restored: the disk ran out of space while the backup was being \
                 downloaded or unpacked. Free some space on the disk holding PM's data folder, and \
                 try again"
            }
            Job::Export => {
                "the export wasn't finished: the disk ran out of space while the file was being \
                 written. Free some space on the disk holding the export's destination and PM's \
                 data folder, and try again"
            }
        }
        .into(),
    )
}

/// The live store's size in bytes, from its own page count (no file path needed; an open store).
pub(crate) fn store_bytes(conn: &Connection) -> Result<u64> {
    // The table-valued pragmas: under SQLCipher `PRAGMA page_size` answers with text.
    let bytes: i64 = conn.query_row(
        "SELECT (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size)",
        [],
        |r| r.get(0),
    )?;
    Ok(u64::try_from(bytes).unwrap_or(0))
}

/// What a run needs free, at its peak, on the volume of its folder. That is `files`, the copy of the vault's,
/// beside twice the store: the first copy and the rewrite in the strip, and after it the rewrite and the
/// store in the archive (SQLCipher's pages don't compress), if that is on this volume too
/// (`archive_as_well`). Such an archive also holds the files again (their size as they are: an upper bound).
///
/// And some that stays free. A default vault is on this same disk, and the user goes on saving to it, while
/// the store's `-wal` grows by all that is written for as long as the copy reads it.
fn room_needed(store: u64, files: u64, archive_as_well: bool) -> u64 {
    let left_over = (store / 20).max(200_000_000);
    let files = files.saturating_mul(1 + u64::from(archive_as_well));
    store
        .saturating_mul(2)
        .saturating_add(files)
        .saturating_add(left_over)
}

/// What a folder is to have room for, for the words of a refusal.
#[derive(Clone, Copy)]
enum Writes {
    Copy,
    Archive,
}

/// Refuse before the first copy when `volume`, which `folder` is on, has less free than `needed`. One that is
/// unknown ([`crate::hardware::volume_of`]) isn't checked: if it is too full after all, the run fails on that,
/// and says so ([`is_disk_full`]).
fn check_space(
    volume: Option<Volume>,
    needed: u64,
    what: Writes,
    folder: &Path,
    job: Job,
) -> Result<()> {
    let Some(free) = volume.map(|it| it.free).filter(|free| *free < needed) else {
        return Ok(());
    };
    let (needed, free) = figures(needed, free);
    let (lead, folder) = (job.lead(), as_told(folder));
    Err(Error::Other(match what {
        Writes::Copy => format!(
            "{lead}: there isn't enough free disk space for the copy of your data. PM works in its own \
             folder ({folder}), and needs {needed} free on that disk while it does. There is {free}"
        ),
        Writes::Archive => format!(
            "{lead}: there isn't enough free disk space where you want the file ({folder}). It can take up \
             to {needed}, and there is {free}"
        ),
    }))
}

/// What is needed and what is free, in words, rounded so that the one never reads as the other.
pub(crate) fn figures(needed: u64, free: u64) -> (String, String) {
    const TENTH: u64 = 100_000_000;
    let needed = format!("{:.1} GB", needed.div_ceil(TENTH) as f64 / 10.0);
    let free = match free / TENTH {
        0 => "less than 0.1 GB".to_string(),
        tenths => format!("{:.1} GB", tenths as f64 / 10.0),
    };
    (needed, free)
}

/// Remove a copy and any sidecar SQLite may have made beside it.
fn discard(dest: &Path) {
    let name = dest.to_string_lossy();
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let _ = std::fs::remove_file(format!("{name}{suffix}"));
    }
}

/// Strip the copy at `work`, rewrite it into `dest` with a `VACUUM INTO`, and check `dest` itself:
/// it opens with the key, holds nothing the strip took, has no free page and no WAL. Returns the
/// mod list read from `dest`, the file that leaves. (`pub(crate)` for the ledger's tests, which
/// strip a copy of a store holding a folder row the ledger itself wrote.)
pub(crate) fn strip_snapshot(
    work: &Path,
    dest: &Path,
    key_hex: &str,
    keeps: Keeps,
) -> Result<Vec<BackupMod>> {
    let conn = db::open_snapshot(work, key_hex)?;
    let blanked = strip(&conn, keeps)?;
    // The keyword index keeps a deleted row's words until its segments are merged, and the VACUUM
    // copies segments as they are: a copy made before the live store's merge would carry them.
    if db::get_bool(&conn, db::WIPE_ON_DELETE_KEY, true)? {
        // A damaged index fails this and not the VACUUM. A backup matters more than the words.
        let merged = conn
            .execute("INSERT INTO chunks_fts(chunks_fts) VALUES ('optimize')", [])
            .map_err(Error::from)
            .and_then(|_| db::rebuild_unless_merged_to_top(&conn));
        if let Err(e) = merged {
            eprintln!("backup: the copy may hold deleted words, its index wouldn't merge: {e}");
        }
    }
    // Rewrite the whole file from what is live, so no free page the deletes made goes along.
    crate::vault::migrate::vacuum_into(&conn, dest)?;
    close(conn)?;

    let out = db::open_snapshot(dest, key_hex)?;
    // The one file is the whole copy: a WAL beside it would never be packed.
    let mode: String = out.query_row("PRAGMA journal_mode = DELETE", [], |r| r.get(0))?;
    if !mode.eq_ignore_ascii_case("delete") {
        return Err(Error::Other(format!("journal mode stayed {mode}")));
    }
    let free = pragma_i64(&out, "freelist_count")?;
    if free != 0 {
        return Err(Error::Other(format!(
            "{free} free pages survived the vacuum"
        )));
    }
    let left = leftover(&out, keeps, &blanked)?;
    if left != 0 {
        return Err(Error::Other(format!(
            "{left} rows were back after the vacuum"
        )));
    }
    let mods = read_mod_list(&out)?;
    close(out)?;
    Ok(mods)
}

fn close(conn: Connection) -> Result<()> {
    conn.close()
        .map_err(|(_, e)| Error::Other(format!("the copy couldn't be closed cleanly: {e}")))
}

fn pragma_i64(conn: &Connection, name: &str) -> Result<i64> {
    Ok(conn.query_row(&format!("PRAGMA {name}"), [], |r| r.get(0))?)
}

/// How many rows the strip takes are still in `conn`: D4's tables, folder mods, cache-class (and,
/// when the content isn't kept, every) `mod_kv` row, and anything still naming one of the mods the
/// strip blanked (`blanked`: their attribution and spend).
fn leftover(conn: &Connection, keeps: Keeps, blanked: &Blanked) -> Result<i64> {
    let mut sql = format!(
        "SELECT (SELECT count(*) FROM mod_secrets) + (SELECT count(*) FROM mcp_clients) \
         + (SELECT count(*) FROM mail_messages) + (SELECT count(*) FROM mail_folders) \
         + (SELECT count(*) FROM mail_filings) + (SELECT count(*) FROM mail_labels) \
         + (SELECT count(*) FROM mail_drafts) + (SELECT count(*) FROM mail_draft_files) + (SELECT count(*) FROM mail_not_waiting) \
         + (SELECT count(*) FROM mail_tags) + (SELECT count(*) FROM mail_tagged) \
         + (SELECT count(*) FROM mail_rules) + (SELECT count(*) FROM mail_ruled) \
         + (SELECT count(*) FROM mail_tidying) + (SELECT count(*) FROM mail_tidying_mails) + (SELECT count(*) FROM mail_tidy_left) \
         + (SELECT count(*) FROM watched_entries) + (SELECT count(*) FROM watched_documents) \
         + (SELECT count(*) FROM record_runs) + (SELECT count(*) FROM record_events) + (SELECT count(*) FROM record_days) \
         + (SELECT count(*) FROM record_asked) + (SELECT count(*) FROM record_asked_steps) \
         + (SELECT count(*) FROM link_me) + (SELECT count(*) FROM link_peers) + (SELECT count(*) FROM link_kinds) + (SELECT count(*) FROM link_asks) \
         + (SELECT count(*) FROM mod_doc_data) \
         + (SELECT count(*) FROM document_versions WHERE what = 'before') \
         + (SELECT count(*) FROM calendar_just_saved) + (SELECT count(*) FROM calendar_waiting WHERE state <> 'asks') \
         + (SELECT count(*) FROM settings WHERE key IN ('{}', '{}')) \
         + (SELECT count(*) FROM mods WHERE installed_from = '{}') \
         + (SELECT count(*) FROM mod_kv WHERE class = '{}')",
        crate::map_data::cache::KEY,
        crate::mail::shown::PICTURES_FROM,
        store::FROM_FOLDER,
        store::KV_CACHE
    );
    if !keeps.mod_data {
        sql.push_str(
            " + (SELECT count(*) FROM mod_kv) + (SELECT count(*) FROM mod_focus_lines) \
              + (SELECT count(*) FROM sync_clashes WHERE kind = 'card')",
        );
        sql.push_str(" + (SELECT count(*) FROM mod_things)");
        sql.push_str(&format!(
            " + (SELECT count(*) FROM settings WHERE {})",
            crate::mod_calendar_sync::ANY_SETTING
        ));
    }
    if !keeps.copies {
        sql.push_str(" + (SELECT count(*) FROM file_copies)");
    }
    if !keeps.exports {
        sql.push_str(" + (SELECT count(*) FROM health_files)");
    }
    let mut left: i64 = conn.query_row(&sql, [], |r| r.get(0))?;
    // An unsigned, uninstalled mod's rows are all its ledger rows with no signature to keep; a
    // signed one of the same id (a later signed install) is not the strip's.
    for id in &blanked.orphans {
        left += conn.query_row(
            "SELECT count(*) FROM mod_ledger WHERE mod_id = ?1 AND signed = 0",
            [id],
            |r| r.get::<_, i64>(0),
        )?;
    }
    for id in &blanked.folder {
        left += conn.query_row(
            "SELECT (SELECT count(*) FROM mod_ledger WHERE mod_id = ?1) \
                  + (SELECT count(*) FROM usage_log WHERE mod_id = ?1)",
            [id],
            |r| r.get::<_, i64>(0),
        )?;
        left += i64::from(calendar_names(conn, id)?);
    }
    Ok(left)
}

/// Whether the calendar's hidden set (`settings['calendar_ui']`) still names the overlay of mod
/// `id` under its `mod:<id>` name. A blob that isn't the calendar's shape names nothing (the prune
/// leaves it alone too), and a legacy name (`pm:pinboard`) is the core's, not the mod's.
fn calendar_names(conn: &Connection, id: &str) -> Result<bool> {
    let Ok(id) = crate::mods::ids::ModId::parse(id) else {
        return Ok(false);
    };
    let name = crate::mods::ledger::overlay_source(&id);
    if !name.starts_with(crate::mods::ledger::OVERLAY_SOURCE_PREFIX) {
        return Ok(false);
    }
    let blob: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [crate::mods::ledger::CALENDAR_UI_KEY],
            |r| r.get(0),
        )
        .optional()?;
    let hidden = blob
        .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("hidden").and_then(|h| h.as_array()).cloned())
        .unwrap_or_default();
    Ok(hidden.iter().any(|e| e.as_str() == Some(name.as_str())))
}

/// The strip itself, on an open connection to a copy (not yet rewritten). Every step is checked,
/// because a step that quietly did nothing (a pragma a build ignores, foreign keys off, a delete
/// that matched nothing it should have) is exactly how a secret would stay in the file. Returns the
/// ids of the mods whose names it blanked, for the check of the rewritten file.
fn strip(conn: &Connection, keeps: Keeps) -> Result<Blanked> {
    // Freed bytes are overwritten with zeros, not just unlinked.
    conn.execute_batch("PRAGMA secure_delete = ON")?;
    if pragma_i64(conn, "secure_delete")? != 1 {
        return Err(Error::Other("secure_delete didn't turn on".into()));
    }
    // The cascade is the second line of defence, so make sure it can fire on this connection.
    conn.execute_batch("PRAGMA foreign_keys = ON")?;
    if pragma_i64(conn, "foreign_keys")? != 1 {
        return Err(Error::Other("foreign keys didn't turn on".into()));
    }
    // The working copy stays one file, so nothing it held lingers in a WAL beside it.
    let mode: String = conn.query_row("PRAGMA journal_mode = DELETE", [], |r| r.get(0))?;
    if !mode.eq_ignore_ascii_case("delete") {
        return Err(Error::Other(format!("journal mode stayed {mode}")));
    }

    let folder = format!(
        "SELECT id FROM mods WHERE installed_from = '{}'",
        store::FROM_FOLDER
    );
    // Found before their rows go: what names them outside the `mods` cascade is blanked by id.
    let folder_ids: Vec<String> = conn
        .prepare(&folder)?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    // An unsigned mod that is no longer installed leaves its name behind on its gifts (uninstall
    // keeps `mod_ledger`, I-29). The ledger can't say it was a folder install (it has no column for
    // that, and this change takes no migration), so it is treated as one: an unsigned mod is not in
    // the catalogue, so its name, author and repository are unpublished work whichever way it was
    // installed. Found before anything is blanked. Its spend is left alone and keeps its id.
    let orphan_ids: Vec<String> = conn
        .prepare(
            "SELECT DISTINCT mod_id FROM mod_ledger \
             WHERE signed = 0 AND mod_id <> '' AND mod_id NOT IN (SELECT id FROM mods)",
        )?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let tx = conn.unchecked_transaction()?;
    for id in &orphan_ids {
        tx.execute(
            "UPDATE mod_ledger SET mod_id = '', mod_name = ?2, author = '', source_repo = '' \
             WHERE mod_id = ?1 AND signed = 0",
            rusqlite::params![id, STRIPPED_MOD_NAME],
        )?;
    }
    for id in &folder_ids {
        // Its gifts stay the user's (I-16, I-29), made by "a test mod": no id a later install
        // could match (a real id is at least three characters), no author, no repository.
        tx.execute(
            "UPDATE mod_ledger SET mod_id = '', mod_name = ?2, author = '', source_repo = '' \
             WHERE mod_id = ?1",
            rusqlite::params![id, STRIPPED_MOD_NAME],
        )?;
        // Its spend stays in the history, as PM's own.
        tx.execute("UPDATE usage_log SET mod_id = NULL WHERE mod_id = ?1", [id])?;
        // Its overlay out of the calendar's hidden set, as an uninstall does. A legacy overlay name
        // (`pm:pinboard`) is the core's, names nothing, and stays.
        if let Ok(mod_id) = crate::mods::ids::ModId::parse(id) {
            if crate::mods::ledger::overlay_source(&mod_id)
                .starts_with(crate::mods::ledger::OVERLAY_SOURCE_PREFIX)
            {
                crate::mods::ledger::prune_calendar_hidden(&tx, &mod_id)?;
            }
            crate::mod_calendar_sync::forget(&tx, mod_id.as_str())?;
        }
    }
    for table in MOD_CHILD_TABLES {
        tx.execute(
            &format!("DELETE FROM {table} WHERE mod_id IN ({folder})"),
            [],
        )?;
    }
    tx.execute(
        &format!(
            "DELETE FROM mods WHERE installed_from = '{}'",
            store::FROM_FOLDER
        ),
        [],
    )?;
    tx.execute("DELETE FROM mod_secrets", [])?;
    tx.execute("DELETE FROM mcp_clients", [])?;
    // The mail (I-47): the mailbox has it, and PM reads it again once the account is reconnected.
    // The mails being written go too, so that no old copy can send one again.
    tx.execute("DELETE FROM mail_draft_files", [])?;
    tx.execute("DELETE FROM mail_not_waiting", [])?;
    tx.execute("DELETE FROM mail_tidying_mails", [])?;
    tx.execute("DELETE FROM mail_tidying", [])?;
    tx.execute("DELETE FROM mail_tidy_left", [])?;
    tx.execute("DELETE FROM mail_ruled", [])?;
    tx.execute("DELETE FROM mail_rules", [])?;
    tx.execute("DELETE FROM mail_tagged", [])?;
    tx.execute("DELETE FROM mail_tags", [])?;
    tx.execute("DELETE FROM mail_drafts", [])?;
    tx.execute("DELETE FROM mail_filings", [])?;
    tx.execute("DELETE FROM mail_labels", [])?;
    tx.execute("DELETE FROM mail_messages", [])?;
    tx.execute("DELETE FROM mail_folders", [])?;
    // PM's own record (I-50): about this computer, and it stays on it.
    tx.execute("DELETE FROM record_events", [])?;
    tx.execute("DELETE FROM record_runs", [])?;
    tx.execute("DELETE FROM record_days", [])?;
    tx.execute("DELETE FROM record_asked_steps", [])?;
    tx.execute("DELETE FROM record_asked", [])?;
    // Which devices are linked with this store, and its own name among them (I-56): what comes back from the
    // copy is another device to them, and begins with each anew.
    tx.execute("DELETE FROM link_asks", [])?;
    tx.execute("DELETE FROM link_kinds", [])?;
    tx.execute("DELETE FROM link_peers", [])?;
    tx.execute("DELETE FROM link_me", [])?;
    // And whose pictures the person wants to see, which are addresses out of it.
    tx.execute(
        "DELETE FROM settings WHERE key = ?1",
        [crate::mail::shown::PICTURES_FROM],
    )?;
    // The entries of watched documents: the documents have them, and stopping has to be the end of them. What
    // is watched stays, and a restored PM begins it again.
    tx.execute("DELETE FROM entry_filings", [])?;
    tx.execute("DELETE FROM watched_entries", [])?;
    tx.execute("DELETE FROM watched_documents", [])?;
    tx.execute("UPDATE watches SET began_at = NULL", [])?;
    // What this computer's automatic backups didn't reach, which is nothing to say on another one.
    for key in super::missed::LOCAL_KEYS {
        tx.execute("DELETE FROM settings WHERE key = ?1", [key])?;
    }
    // The copies of cloud files stay on this computer, and their keys with them.
    if !keeps.copies {
        tx.execute("DELETE FROM file_copies", [])?;
    }
    // A backup has the person's own export files with their rows. What leaves without the files has neither.
    if !keeps.exports {
        tx.execute("DELETE FROM health_files", [])?;
    }
    // So do the files of what documents said before an edit. What is only here isn't one of those.
    tx.execute("DELETE FROM document_versions WHERE what = 'before'", [])?;
    // A calendar change that waits asks before it is sent from a copy; the saves just made are the live
    // store's to lay over its syncs.
    tx.execute("DELETE FROM calendar_just_saved", [])?;
    tx.execute(
        "UPDATE calendar_waiting SET state = 'asks', asks = ?1, rev = rev + 1",
        [r#"{"why":"restored"}"#],
    )?;
    // The key of the map squares kept on this computer, which stay here.
    tx.execute(
        "DELETE FROM settings WHERE key = ?1",
        [crate::map_data::cache::KEY],
    )?;
    tx.execute("DELETE FROM mod_doc_data", [])?;
    tx.execute(
        &format!("DELETE FROM mod_kv WHERE class = '{}'", store::KV_CACHE),
        [],
    )?;
    if !keeps.mod_data {
        tx.execute("DELETE FROM mod_kv", [])?;
        tx.execute("DELETE FROM mod_focus_lines", [])?;
        tx.execute("DELETE FROM mod_things", [])?;
        // When each of the Pinboard's cards changed (I-54). A board that comes back is looked at anew.
        tx.execute(
            "DELETE FROM sync_marks WHERE kind = ?1",
            [crate::marks::CARD],
        )?;
        tx.execute("DELETE FROM sync_ids WHERE kind = ?1", [crate::marks::CARD])?;
        // And what was written on one and lost to another device's version.
        for table in ["sync_marks", "sync_ids"] {
            tx.execute(
                &format!(
                    "DELETE FROM {table} WHERE kind = ?1 \
                        AND uid IN (SELECT id FROM sync_clashes WHERE kind = ?2)"
                ),
                [crate::marks::CLASH, crate::marks::CARD],
            )?;
        }
        tx.execute(
            "DELETE FROM sync_clashes WHERE kind = ?1",
            [crate::marks::CARD],
        )?;
        // Their lists for Google Calendar say what those rows say.
        tx.execute(
            &format!(
                "DELETE FROM settings WHERE {}",
                crate::mod_calendar_sync::ANY_SETTING
            ),
            [],
        )?;
    }
    tx.commit()?;

    // Prove the rows are gone before the file is rewritten, so a delete that matched nothing it
    // should have is an error and not a hope.
    let blanked = Blanked {
        folder: folder_ids,
        orphans: orphan_ids,
    };
    let left = leftover(conn, keeps, &blanked)?;
    if left != 0 {
        return Err(Error::Other(format!("{left} rows were still there")));
    }
    Ok(blanked)
}

/// The mod ids the strip blanked out of the copy's attribution: the folder mods it took out, and
/// the unsigned mods that were already uninstalled (only their ledger rows are blanked).
struct Blanked {
    folder: Vec<String>,
    orphans: Vec<String>,
}

/// The mods the (already stripped) snapshot holds, for the manifest.
fn read_mod_list(conn: &Connection) -> Result<Vec<BackupMod>> {
    let mut stmt =
        conn.prepare("SELECT id, version, tier, installed_from, signed FROM mods ORDER BY id")?;
    let rows = stmt.query_map([], |r| {
        Ok(BackupMod {
            id: r.get(0)?,
            version: r.get(1)?,
            tier: r.get(2)?,
            source: r.get(3)?,
            signed: r.get::<_, i64>(4)? != 0,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// The store's tests read pages with this module's reader.
#[cfg(test)]
pub(crate) use tests::decrypted_file;

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    use std::path::PathBuf;

    // ---- reading a SQLCipher file page by page -----------------------------------------------
    //
    // Grepping an encrypted file for a plaintext value proves nothing (it never matches), and
    // `sqlcipher_export` or a SELECT only show LIVE rows. To see what is really in the file (free
    // pages and the unused tail of a page included) every page is decrypted here. SQLCipher 4 with
    // a raw `x'..'` key and the pinned profile (`db::open_keyed`) is: 4096-byte pages, the last 80
    // bytes of each a reserve of a 16-byte IV then a 64-byte HMAC, AES-256-CBC over the rest of the
    // page with the key itself as the cipher key (no KDF for a raw key), and on page 1 the first 16
    // bytes the salt, in the clear, with the encrypted part starting after them. The AES below is
    // checked against FIPS-197's own vector, and the first page must come out as an SQLite header
    // (its page size field reads 4096), so a wrong layout or a wrong cipher fails loudly instead of
    // reading as "nothing found".

    const PAGE: usize = 4096;
    const RESERVE: usize = 80;

    fn gmul(mut a: u8, mut b: u8) -> u8 {
        let mut p = 0;
        while b != 0 {
            if b & 1 != 0 {
                p ^= a;
            }
            let hi = a & 0x80;
            a <<= 1;
            if hi != 0 {
                a ^= 0x1b;
            }
            b >>= 1;
        }
        p
    }

    fn sboxes() -> ([u8; 256], [u8; 256]) {
        let mut sbox = [0u8; 256];
        let (mut p, mut q) = (1u8, 1u8);
        loop {
            p = p ^ (p << 1) ^ if p & 0x80 != 0 { 0x1b } else { 0 };
            q ^= q << 1;
            q ^= q << 2;
            q ^= q << 4;
            if q & 0x80 != 0 {
                q ^= 0x09;
            }
            let x = q ^ q.rotate_left(1) ^ q.rotate_left(2) ^ q.rotate_left(3) ^ q.rotate_left(4);
            sbox[p as usize] = x ^ 0x63;
            if p == 1 {
                break;
            }
        }
        sbox[0] = 0x63;
        let mut inv = [0u8; 256];
        for (i, s) in sbox.iter().enumerate() {
            inv[*s as usize] = i as u8;
        }
        (sbox, inv)
    }

    struct Aes256 {
        round_keys: [[u8; 16]; 15],
        inv_sbox: [u8; 256],
    }

    impl Aes256 {
        fn new(key: &[u8; 32]) -> Self {
            let (sbox, inv_sbox) = sboxes();
            let mut w = [[0u8; 4]; 60];
            for i in 0..8 {
                w[i].copy_from_slice(&key[i * 4..i * 4 + 4]);
            }
            let mut rcon = 1u8;
            for i in 8..60 {
                let mut t = w[i - 1];
                if i % 8 == 0 {
                    t = [
                        sbox[t[1] as usize] ^ rcon,
                        sbox[t[2] as usize],
                        sbox[t[3] as usize],
                        sbox[t[0] as usize],
                    ];
                    rcon = gmul(rcon, 2);
                } else if i % 8 == 4 {
                    t = [
                        sbox[t[0] as usize],
                        sbox[t[1] as usize],
                        sbox[t[2] as usize],
                        sbox[t[3] as usize],
                    ];
                }
                for j in 0..4 {
                    w[i][j] = w[i - 8][j] ^ t[j];
                }
            }
            let mut round_keys = [[0u8; 16]; 15];
            for (r, rk) in round_keys.iter_mut().enumerate() {
                for c in 0..4 {
                    rk[c * 4..c * 4 + 4].copy_from_slice(&w[r * 4 + c]);
                }
            }
            Self {
                round_keys,
                inv_sbox,
            }
        }

        fn decrypt_block(&self, block: &[u8]) -> [u8; 16] {
            let mut s = [0u8; 16];
            s.copy_from_slice(block);
            let add = |s: &mut [u8; 16], r: usize| {
                for (b, k) in s.iter_mut().zip(self.round_keys[r].iter()) {
                    *b ^= k;
                }
            };
            add(&mut s, 14);
            for round in (0..14).rev() {
                // InvShiftRows: row r (bytes r, r+4, r+8, r+12) rotates right by r.
                let old = s;
                for c in 0..4 {
                    for r in 0..4 {
                        s[((c + r) % 4) * 4 + r] = old[c * 4 + r];
                    }
                }
                for b in s.iter_mut() {
                    *b = self.inv_sbox[*b as usize];
                }
                add(&mut s, round);
                if round != 0 {
                    for c in 0..4 {
                        let col = [s[c * 4], s[c * 4 + 1], s[c * 4 + 2], s[c * 4 + 3]];
                        s[c * 4] = gmul(col[0], 14)
                            ^ gmul(col[1], 11)
                            ^ gmul(col[2], 13)
                            ^ gmul(col[3], 9);
                        s[c * 4 + 1] = gmul(col[0], 9)
                            ^ gmul(col[1], 14)
                            ^ gmul(col[2], 11)
                            ^ gmul(col[3], 13);
                        s[c * 4 + 2] = gmul(col[0], 13)
                            ^ gmul(col[1], 9)
                            ^ gmul(col[2], 14)
                            ^ gmul(col[3], 11);
                        s[c * 4 + 3] = gmul(col[0], 11)
                            ^ gmul(col[1], 13)
                            ^ gmul(col[2], 9)
                            ^ gmul(col[3], 14);
                    }
                }
            }
            s
        }

        /// AES-256-CBC, no padding.
        fn cbc_decrypt(&self, iv: &[u8], data: &[u8]) -> Vec<u8> {
            assert_eq!(data.len() % 16, 0);
            let mut prev = [0u8; 16];
            prev.copy_from_slice(iv);
            let mut out = Vec::with_capacity(data.len());
            for block in data.chunks(16) {
                let plain = self.decrypt_block(block);
                out.extend(plain.iter().zip(prev.iter()).map(|(a, b)| a ^ b));
                prev.copy_from_slice(block);
            }
            out
        }
    }

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len() / 2)
            .map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap())
            .collect()
    }

    /// Every page of the SQLCipher file at `path`, decrypted and concatenated: the live pages, the
    /// free pages, and the unused bytes inside each.
    pub(crate) fn decrypted_file(path: &Path, key_hex: &str) -> Vec<u8> {
        let raw = std::fs::read(path).unwrap();
        assert!(
            !raw.is_empty() && raw.len().is_multiple_of(PAGE),
            "whole pages only"
        );
        let mut key = [0u8; 32];
        key.copy_from_slice(&unhex(key_hex));
        let aes = Aes256::new(&key);
        let mut out = Vec::with_capacity(raw.len());
        for (n, page) in raw.chunks(PAGE).enumerate() {
            let iv = &page[PAGE - RESERVE..PAGE - RESERVE + 16];
            let start = if n == 0 { 16 } else { 0 };
            let plain = aes.cbc_decrypt(iv, &page[start..PAGE - RESERVE]);
            if n == 0 {
                // The header: its page-size field (bytes 16..18 of the file) reads 4096.
                assert_eq!(&plain[..2], &[0x10, 0x00], "page 1 didn't decrypt");
                out.extend_from_slice(b"SQLite format 3\0");
            }
            out.extend(plain);
            out.extend_from_slice(&page[PAGE - RESERVE..]);
        }
        out
    }

    fn contains(haystack: &[u8], needle: &str) -> bool {
        haystack
            .windows(needle.len())
            .any(|w| w == needle.as_bytes())
    }

    #[test]
    fn the_page_reader_decrypts_what_sqlcipher_wrote() {
        // FIPS-197 C.3: the AES under the reader.
        let key: Vec<u8> = (0u8..32).collect();
        let aes = Aes256::new(key.as_slice().try_into().unwrap());
        let ct = unhex("8ea2b7ca516745bfeafc49904b496089");
        assert_eq!(
            aes.decrypt_block(&ct).to_vec(),
            unhex("00112233445566778899aabbccddeeff")
        );
        // And a real store: a value written through SQLCipher is found in the decrypted file, and
        // is not in the raw bytes.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let key_hex = fresh_key();
        let marker = fresh_marker("reader");
        {
            let conn = db::open(&path, &key_hex).unwrap();
            conn.execute(
                "INSERT INTO settings(key, value) VALUES ('probe', ?1)",
                [&marker],
            )
            .unwrap();
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
                .unwrap();
        }
        let raw = std::fs::read(&path).unwrap();
        assert!(!contains(&raw, &marker), "the file is encrypted");
        assert!(contains(&decrypted_file(&path, &key_hex), &marker));
    }

    // ---- the fixtures --------------------------------------------------------------------------

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    /// A key and distinctive values made for each run, so no secret, not even a test one, is
    /// committed.
    fn fresh_key() -> String {
        hex(&crate::vault::random_array::<32>().unwrap())
    }

    fn fresh_marker(what: &str) -> String {
        format!(
            "{what}-{}",
            hex(&crate::vault::random_array::<8>().unwrap())
        )
    }

    /// A value spread over several pages (so part of it lives on overflow pages, which a delete
    /// puts on the free list), each page carrying the marker.
    fn bulky(marker: &str) -> String {
        marker.repeat(4096 / marker.len() * 3)
    }

    struct Planted {
        secret: String,
        cache: String,
        doc: String,
        folder_content: String,
        folder_secret: String,
        mcp: String,
        content: String,
        overlay: String,
        map_key: String,
        watched: String,
        copy_key: String,
    }

    const SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn add_mod(conn: &Connection, id: &str, from: &str, signed: bool, state: &str) {
        let sha = (from != "folder").then_some(SHA);
        conn.execute(
            "INSERT INTO mods(id, name, version, tier, author, source_repo, source_commit, signed, \
                              install_id, installed_from, package_sha256, manifest, files, state) \
             VALUES (?1, ?2, '1.2.3', ?3, 'someone', 'itsAtlas-org/PM-Mods', \
                     '0123456789abcdef0123456789abcdef01234567', ?4, '0123456789abcdef', ?5, ?6, \
                     '{}', '[]', ?7)",
            params![
                id,
                format!("{id} name"),
                if signed { "first" } else { "third" },
                signed as i64,
                from,
                sha,
                state
            ],
        )
        .unwrap();
    }

    /// A live store with three mods (a catalogue one, an unsigned file one, a folder one) holding a
    /// distinctive value in every place D4 names, plus a value that is meant to stay.
    fn plant(conn: &Connection) -> Planted {
        let p = Planted {
            secret: fresh_marker("mod-secret"),
            cache: fresh_marker("mod-cache"),
            doc: fresh_marker("mod-doc"),
            folder_content: fresh_marker("folder-content"),
            folder_secret: fresh_marker("folder-secret"),
            mcp: fresh_marker("mcp-token"),
            content: fresh_marker("mod-content"),
            overlay: fresh_marker("overlay"),
            map_key: fresh_marker("map-key"),
            watched: fresh_marker("watched"),
            copy_key: fresh_marker("copy-key"),
        };
        add_mod(conn, "atlas.board", "catalogue", true, "active");
        add_mod(conn, "friend.tool", "file", false, "paused");
        add_mod(conn, "dev.sandbox", "folder", false, "active");
        conn.execute(
            "INSERT INTO documents(vault_path, content_hash, title) VALUES ('d.md', 'h1', 'doc')",
            [],
        )
        .unwrap();
        let doc_id = conn.last_insert_rowid();
        let put = |sql: &str, args: &[&dyn rusqlite::ToSql]| {
            conn.execute(sql, args).unwrap();
        };
        put(
            "INSERT INTO mod_secrets(mod_id, name, host, header, value) \
             VALUES ('atlas.board', 'key', 'example.org', 'Authorization', ?1)",
            &[&bulky(&p.secret)],
        );
        put(
            "INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.board', 'layout', 'cache', ?1)",
            &[&bulky(&p.cache)],
        );
        put(
            "INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.board', 'board', 'content', ?1)",
            &[&bulky(&p.content)],
        );
        put(
            "INSERT INTO mod_doc_data(mod_id, document_id, key, value) \
             VALUES ('atlas.board', ?1, 'k', ?2)",
            &[&doc_id, &bulky(&p.doc)],
        );
        put(
            "INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('dev.sandbox', 'board', 'content', ?1)",
            &[&bulky(&p.folder_content)],
        );
        put(
            "INSERT INTO mod_secrets(mod_id, name, host, header, value) \
             VALUES ('dev.sandbox', 'key', 'example.org', 'X-Key', ?1)",
            &[&bulky(&p.folder_secret)],
        );
        put(
            "INSERT INTO mcp_clients(name, token_hash) VALUES ('a client', ?1)",
            &[&bulky(&p.mcp)],
        );
        put(
            "INSERT INTO mod_overlay(mod_id, id, date, label) \
             VALUES ('atlas.board', 'e1', '2026-12-01', ?1)",
            &[&p.overlay],
        );
        db::set_setting(conn, crate::map_data::cache::KEY, &bulky(&p.map_key)).unwrap();
        conn.execute_batch(
            "INSERT INTO watches(id, kind, key, name, began_at, created_at) \
                 VALUES (1, 'folder', 'f', 'Ideas', 'x', 'x'); \
             INSERT INTO watched_documents(id, watch_id, key, name) VALUES (1, 1, 'd', 'List');",
        )
        .unwrap();
        put(
            "INSERT INTO watched_entries(document_id, key, place, title, kind, says, why, checks, source) \
             VALUES (1, 'k', 0, 'An entry', '', ?1, '', '', '')",
            &[&bulky(&p.watched)],
        );
        put(
            "INSERT INTO connector_sources(id, provider, service, label) \
             VALUES ('gdrive:a@b.com', 'google', 'drive', 'a@b.com')",
            &[],
        );
        put(
            "INSERT INTO file_copies(document_id, account_id, file, key) \
             VALUES (?1, 'gdrive:a@b.com', 'f', CAST(?2 AS BLOB))",
            &[&doc_id, &bulky(&p.copy_key)],
        );
        p
    }

    /// A live store with the planted rows, as an `AppState` the way a backup reaches it: open, with
    /// the session built from the key it was opened with, as every open path builds it.
    fn live_state(dir: &Path, key_hex: &str) -> (AppState, Planted) {
        let conn = db::open(&dir.join("live.sqlite"), key_hex).unwrap();
        let planted = plant(&conn);
        let notes = dir.join("vault-root/vault");
        std::fs::create_dir_all(&notes).unwrap();
        std::fs::write(notes.join("d.md"), "The document there is a row for.").unwrap();
        (state_with(dir, conn, Some(key_hex)), planted)
    }

    /// An `AppState` over `conn` whose session holds `session_key` (none: no session runtime).
    fn state_with(dir: &Path, conn: Connection, session_key: Option<&str>) -> AppState {
        let sidecar = crate::sidecar::SidecarManager::new(crate::sidecar::SidecarPaths {
            source_dir: dir.join("sidecar"),
            venv_dir: dir.join("venv"),
        });
        let runtime = session_key.map(|key| {
            let root = dir.join("vault-root");
            std::fs::create_dir_all(&root).unwrap();
            let meta = crate::vault::ensure_device_meta(&root).unwrap();
            let resolved = crate::vault::resolve_layout(&root, None);
            let master = crate::vault::master_from_db_key_hex(key).unwrap();
            crate::VaultRuntime::build(&resolved, &meta, &master)
        });
        AppState::new(Some(conn), runtime, sidecar, None, None)
    }

    /// [`copy_for_leaving`] of the vault `state` has open, which nobody stops: its store becomes `dest`, and
    /// its files come beside it.
    fn leave(state: &AppState, dest: &Path, keep_content: bool) -> Result<Leaving> {
        leave_as(state, dest, keep_content, Job::Backup)
    }

    fn leave_as(state: &AppState, dest: &Path, keep_content: bool, job: Job) -> Result<Leaving> {
        let (copying, folder) = (Copying::start(state, job)?, dest.parent().unwrap());
        copy_for_leaving(
            copying,
            folder,
            Keeps {
                mod_data: keep_content,
                ..Keeps::MODS
            },
            folder,
            &mut |_, _| (),
        )
    }

    fn snapshot_dir() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("pm.sqlite");
        (dir, dest)
    }

    // ---- the tests -----------------------------------------------------------------------------

    #[test]
    fn the_scanner_can_fail_a_plain_snapshot_and_a_plain_delete_both_leak() {
        // The control for every test below: with the strip absent the values ARE in the decrypted
        // file, so "not found" later means something. First a bare VACUUM INTO (no strip at all)...
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, p) = live_state(dir.path(), &key);
        let (_d, dest) = snapshot_dir();
        {
            let conn = state.conn().unwrap();
            crate::vault::migrate::vacuum_into(&conn, &dest).unwrap();
        }
        let bytes = decrypted_file(&dest, &key);
        for (what, v) in [
            ("secret", &p.secret),
            ("cache", &p.cache),
            ("doc data", &p.doc),
            ("folder mod content", &p.folder_content),
            ("folder mod secret", &p.folder_secret),
            ("mcp token", &p.mcp),
            ("map key", &p.map_key),
        ] {
            assert!(contains(&bytes, v), "{what} is in an unstripped snapshot");
        }
        // ...then a plain DELETE of the same rows, secure_delete explicitly off and no VACUUM: the
        // bytes stay in the file, which is why the strip needs both.
        {
            let conn = db::open_snapshot(&dest, &key).unwrap();
            conn.execute_batch(
                "PRAGMA secure_delete = OFF; DELETE FROM mod_secrets; DELETE FROM mcp_clients; \
                 DELETE FROM mod_doc_data; DELETE FROM mod_kv;",
            )
            .unwrap();
        }
        let bytes = decrypted_file(&dest, &key);
        assert!(
            contains(&bytes, &p.secret),
            "a plain delete leaves the secret behind"
        );
        assert!(contains(&bytes, &p.mcp), "and the token");
    }

    /// The first copy is made page by page, so it has the live store's free pages, and what somebody deleted
    /// is still in them. That copy never leaves.
    #[test]
    fn what_was_deleted_in_the_store_does_not_leave_in_a_free_page() {
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, p) = live_state(dir.path(), &key);
        {
            let conn = state.conn().unwrap();
            conn.execute_batch("PRAGMA secure_delete = OFF; DELETE FROM mod_kv")
                .unwrap();
        }
        let (_d, first) = snapshot_dir();
        let copying = Copying::start(&state, Job::Backup).unwrap();
        let (folder, room) = (first.parent().unwrap(), |_, _| Ok(()));
        copying
            .copy_into(folder, &first, room, &mut |_, _| ())
            .unwrap();
        assert!(contains(&decrypted_file(&first, &key), &p.content));

        let (_d, dest) = snapshot_dir();
        leave(&state, &dest, true).unwrap();
        let bytes = decrypted_file(&dest, &key);
        assert!(!contains(&bytes, &p.content));
        assert!(contains(&bytes, &p.overlay), "it is that store");
    }

    #[test]
    fn a_stripped_snapshot_holds_none_of_the_values_in_any_page() {
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, p) = live_state(dir.path(), &key);
        let (_d, dest) = snapshot_dir();

        let Leaving { copied, mods } = leave(&state, &dest, true).unwrap();
        assert_eq!(
            copied.key.expose(),
            key,
            "the copy is the open store's, under its key"
        );

        let bytes = decrypted_file(&dest, &key);
        for (what, v) in [
            ("mod secret", &p.secret),
            ("cache-class storage", &p.cache),
            ("per-document data", &p.doc),
            ("a folder mod's content", &p.folder_content),
            ("a folder mod's secret", &p.folder_secret),
            ("a connected app's token", &p.mcp),
            ("the key of the kept map", &p.map_key),
            ("an entry of a watched document", &p.watched),
            ("the key of a kept cloud file", &p.copy_key),
        ] {
            assert!(!contains(&bytes, v), "{what} reached the file");
        }
        // What is meant to stay is there (so the scanner and the strip aren't both blind).
        assert!(
            contains(&bytes, &p.content),
            "content-class storage is kept"
        );
        assert!(
            contains(&bytes, &p.overlay),
            "the calendar overlay is not mod-private data"
        );
        // The one file is the whole snapshot: no WAL or journal beside it, and the working copy
        // the strip ran on is gone.
        assert_eq!(stores_in(&dest), ["pm.sqlite"]);
        // The list is the stripped snapshot's: no folder mod, the others as installed.
        assert_eq!(
            mods,
            vec![
                BackupMod {
                    id: "atlas.board".into(),
                    version: "1.2.3".into(),
                    tier: "first".into(),
                    source: "catalogue".into(),
                    signed: true,
                },
                BackupMod {
                    id: "friend.tool".into(),
                    version: "1.2.3".into(),
                    tier: "third".into(),
                    source: "file".into(),
                    signed: false,
                },
            ]
        );
        // The live store was not touched.
        let live = state.conn().unwrap();
        let count = |sql: &str| live.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT count(*) FROM mod_secrets"), 2);
        assert_eq!(count("SELECT count(*) FROM mcp_clients"), 1);
        assert_eq!(count("SELECT count(*) FROM mods"), 3);
    }

    #[test]
    fn a_copy_carries_no_deleted_words_in_its_keyword_index() {
        // A copy made before the live store's merge: the delete has only added a marker, and the
        // word is still in the segment it was written to.
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, _) = live_state(dir.path(), &key);
        let word = hex(&crate::vault::random_array::<8>().unwrap());
        {
            let conn = state.conn().unwrap();
            for (rowid, text) in [(1, "kept"), (2, word.as_str())] {
                conn.execute(
                    "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
                    rusqlite::params![rowid, text],
                )
                .unwrap();
            }
            conn.execute("DELETE FROM chunks_fts WHERE rowid = 2", [])
                .unwrap();
        }
        // By its tail: the index stores a term as what differs from the one before it.
        let in_a_copy = || {
            let (_d, dest) = snapshot_dir();
            leave(&state, &dest, true).unwrap();
            contains(&decrypted_file(&dest, &key), &word[4..])
        };
        assert!(!in_a_copy(), "the deleted word left with the copy");
        // With wiping off the index goes as it is, which also shows the word was there to find.
        db::set_bool(&state.conn().unwrap(), db::WIPE_ON_DELETE_KEY, false).unwrap();
        assert!(in_a_copy());
    }

    #[test]
    fn a_copy_carries_no_words_a_merge_would_have_kept() {
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, _) = live_state(dir.path(), &key);
        let word = db::plant_a_word_a_merge_keeps(&state.conn().unwrap());
        let (_d, dest) = snapshot_dir();
        leave(&state, &dest, true).unwrap();
        assert!(!contains(&decrypted_file(&dest, &key), &word[4..]));
    }

    #[test]
    fn a_damaged_keyword_index_does_not_stop_a_copy_leaving() {
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, _) = live_state(dir.path(), &key);
        {
            let conn = state.conn().unwrap();
            // Two writes, so there are two segments to merge; then their pages are spoiled.
            for rowid in [1, 2] {
                conn.execute(
                    "INSERT INTO chunks_fts(rowid, content) VALUES (?1, 'kept')",
                    [rowid],
                )
                .unwrap();
            }
            conn.execute(
                "UPDATE chunks_fts_data SET block = zeroblob(4) WHERE id > 10",
                [],
            )
            .unwrap();
            assert!(conn
                .execute("INSERT INTO chunks_fts(chunks_fts) VALUES ('optimize')", [])
                .is_err());
        }
        let (_d, dest) = snapshot_dir();
        leave(&state, &dest, true).unwrap();
    }

    #[test]
    fn the_toggle_off_drops_content_rows_and_on_keeps_them() {
        let key = fresh_key();
        let dir = tempfile::tempdir().unwrap();
        let (state, p) = live_state(dir.path(), &key);
        const FOCUS_LINE: &str = "a line of the person's own on Focus";
        state
            .conn()
            .unwrap()
            .execute(
                "INSERT INTO mod_focus_lines(mod_id, id, text, updated_at) \
                 VALUES ('atlas.board', 'l1', ?1, '2026-12-01T09:00:00Z')",
                [FOCUS_LINE],
            )
            .unwrap();
        const THING: &str = "a thing of the person's own in a mod";
        state
            .conn()
            .unwrap()
            .execute(
                "INSERT INTO mod_things(mod_id, thing, title) VALUES ('atlas.board', 't1', ?1)",
                [THING],
            )
            .unwrap();
        const MARK: &str = "INSERT INTO sync_ids(kind, key, uid) \
                            VALUES ('card', 'n1', 'n1'), ('task', '9000', 'n2'); \
                            INSERT INTO sync_marks(kind, uid, field, at, turn) \
                            VALUES ('card', 'n1', '', 'now', 9000), ('task', 'n2', '', 'now', 9000); \
                            INSERT INTO sync_clashes(id, kind, uid, field, lost, lost_by, at) \
                            VALUES ('c1', 'card', 'n1', 'text', '\"a line that lost\"', 'Phone', 'now'), \
                                   ('c2', 'task', 'n2', 'why', '\"a reason that lost\"', 'Phone', 'now'); \
                            INSERT INTO link_me VALUES (1, 'me-among-devices'); \
                            INSERT INTO link_peers(link, peer, name, paired_at) \
                            VALUES ('l', '{}', 'Pocket telephone', 'now'); \
                            INSERT INTO link_asks VALUES ('d', 'task', 'n3', ''); \
                            INSERT INTO link_kinds(device, kind, takes) VALUES ('d', 'task', '');";
        state.conn().unwrap().execute_batch(MARK).unwrap();
        for keep in [true, false] {
            let (_d, dest) = snapshot_dir();
            leave(&state, &dest, keep).unwrap();
            let bytes = decrypted_file(&dest, &key);
            assert_eq!(contains(&bytes, &p.content), keep, "keep_content = {keep}");
            // The mods themselves come back either way, so a restore finds them (empty).
            let conn = db::open_snapshot(&dest, &key).unwrap();
            let mods: i64 = conn
                .query_row("SELECT count(*) FROM mods", [], |r| r.get(0))
                .unwrap();
            assert_eq!(mods, 2);
            let kv: i64 = conn
                .query_row("SELECT count(*) FROM mod_kv", [], |r| r.get(0))
                .unwrap();
            assert_eq!(kv, if keep { 1 } else { 0 });
            for table in ["sync_ids", "sync_marks"] {
                let marked = |kind: &str| -> bool {
                    conn.query_row(
                        &format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE kind = ?1)"),
                        [kind],
                        |r| r.get(0),
                    )
                    .unwrap()
                };
                assert_eq!(marked("card"), keep, "{table}, keep_content = {keep}");
                assert!(marked("task"), "{table}");
            }
            assert_eq!(contains(&bytes, FOCUS_LINE), keep);
            assert_eq!(contains(&bytes, THING), keep);
            assert_eq!(contains(&bytes, "a line that lost"), keep);
            assert!(contains(&bytes, "a reason that lost"));
            for gone in ["me-among-devices", "Pocket telephone"] {
                assert!(!contains(&bytes, gone), "{gone}");
            }
        }
    }

    /// A calendar change that waits is in every copy, and there it asks before it is sent; in the live
    /// store it goes on waiting. The saves just made stay here.
    #[test]
    fn a_calendar_change_that_waits_goes_along_and_asks_there() {
        let key = fresh_key();
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = live_state(dir.path(), &key);
        const KEPT: &str =
            "INSERT INTO calendar_waiting(id, rev, event_id, calendar_id, what, made_at, \
                            agreed_at, state, asks) VALUES ('w1', 3, 'cal:a', 'cal', '{}', \
                            '2026-10-11T10:00:00Z', '2026-10-11T10:00:00Z', 'waiting', '{}'); \
                            INSERT INTO calendar_just_saved VALUES ('cal', 'cal:b', '{}', 1);";
        state.conn().unwrap().execute_batch(KEPT).unwrap();
        let (_d, dest) = snapshot_dir();
        leave(&state, &dest, false).unwrap();
        let stands = |conn: &Connection| -> (i64, String, String, i64) {
            conn.query_row(
                "SELECT rev, state, asks, (SELECT count(*) FROM calendar_just_saved) \
                 FROM calendar_waiting",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap()
        };
        let there = stands(&db::open_snapshot(&dest, &key).unwrap());
        let why = r#"{"why":"restored"}"#;
        assert_eq!(there, (4, "asks".into(), why.into(), 0));
        let here = stands(&state.conn().unwrap());
        assert_eq!(here, (3, "waiting".into(), "{}".into(), 1));
    }

    /// The whole road of a mod-data-off backup of a moved Pinboard: the live store has moved its
    /// board into the mod; the snapshot that leaves keeps the legacy row, the record of the move and
    /// the signed row but not the mod's board; the restore's reset owes the copy again; the pass's
    /// handover puts the legacy bytes back into the mod, byte for byte.
    #[test]
    fn a_mod_data_off_backup_of_a_moved_pinboard_restores_the_pre_move_board_into_the_mod() {
        const BOARD: &str = "{\"widgets\" : [{\"kind\":\"note\",\"id\":\"n\",\"text\":\"my words\"}],\n\"version\":1}\n";
        let key = fresh_key();
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = live_state(dir.path(), &key);
        {
            let conn = state.conn().unwrap();
            add_mod(&conn, "atlas.pinboard", "catalogue", true, "active");
            let sha = {
                use sha2::Digest;
                hex(&sha2::Sha256::digest(BOARD.as_bytes()))
            };
            for (k, v) in [
                ("pinboard", BOARD),
                ("pinboard_moved_sha", sha.as_str()),
                ("pinboard_move_conflict", sha.as_str()),
                ("mods_pilot_landed_pinboard", "1"),
            ] {
                conn.execute(
                    "INSERT INTO settings(key, value) VALUES (?1, ?2)",
                    params![k, v],
                )
                .unwrap();
            }
            // The mod's board, edited since the move (it is not what the snapshot holds).
            conn.execute(
                "INSERT INTO mod_kv(mod_id, key, class, value) \
                 VALUES ('atlas.pinboard', 'board', 'content', '{\"version\":1,\"widgets\":[]}')",
                [],
            )
            .unwrap();
            db::set_bool(&conn, BACKUP_MOD_DATA_KEY, false).unwrap();
            for key in crate::backup::missed::LOCAL_KEYS {
                db::set_setting(&conn, key, "about this computer").unwrap();
            }
        }
        let (_d, dest) = snapshot_dir();
        leave(&state, &dest, false).unwrap();

        // What was restored: the snapshot's own connection (no migration, as `restore` opens it).
        let conn = db::open_snapshot(&dest, &key).unwrap();
        let in_mod: i64 = conn
            .query_row(
                "SELECT count(*) FROM mod_kv WHERE mod_id = 'atlas.pinboard'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(in_mod, 0, "the strip took the mod's board out");
        let data_dir = tempfile::tempdir().unwrap();
        crate::backup::adopt_mods::reset_for_adopt(&conn, data_dir.path(), "vault-1").unwrap();
        let text = |k: &str| -> Option<String> {
            conn.query_row(
                "SELECT CAST(value AS TEXT) FROM settings WHERE key = ?1",
                [k],
                |r| r.get(0),
            )
            .optional()
            .unwrap()
        };
        assert_eq!(text("pinboard_move_pending").as_deref(), Some("1"));
        assert_eq!(text("pinboard_moved_sha"), None);
        assert_eq!(text("pinboard_move_conflict"), None);
        assert_eq!(text("pinboard_move_restored").as_deref(), Some("1"));
        for key in crate::backup::missed::LOCAL_KEYS {
            assert_eq!(
                text(key),
                None,
                "{key} is about the computer it was made on"
            );
        }

        // The pass: the marker the reset wrote, then the handover in the store's own transaction.
        let pinboard = &crate::mods::autoinstall::PILOTS[1];
        crate::mods::autoinstall::finish(&conn, pinboard).unwrap();
        let board: String = conn
            .query_row(
                "SELECT CAST(value AS TEXT) FROM mod_kv WHERE mod_id = 'atlas.pinboard' AND key = 'board'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(board, BOARD, "the pre-move board, byte for byte");
        assert_eq!(
            text("pinboard").as_deref(),
            Some(BOARD),
            "the old row stays"
        );
        assert!(text("pinboard_moved_sha").is_some());
        assert_eq!(text("pinboard_move_pending"), None);
        assert!(crate::mods::pinboard_move::state(&conn).unwrap().restored);
    }

    /// Cloud files' copies are in a backup when the person wants them, and then a restored vault has them on a
    /// computer that never had them. What is only here of an edited document always is, and so is an export file
    /// the person had PM keep.
    #[test]
    fn copies_of_cloud_files_go_along_when_they_are_wanted_and_come_back() {
        use crate::backup::pack::{back_up_open_vault, Order};
        use crate::backup::restore::restore;
        use crate::file_copies;
        use crate::health::kept as health;
        const PASSPHRASE: &str = "a passphrase for the test";
        let key = fresh_key();
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = live_state(dir.path(), &key);
        let data_dir = dir.path().join("data");
        std::fs::create_dir_all(&data_dir).unwrap();
        let words = "the plan for the summer fair ".repeat(300);
        {
            let conn = state.conn().unwrap();
            conn.execute_batch(
                "DELETE FROM file_copies; \
                 INSERT INTO documents(id, vault_path, content_hash, title, source_type, source_id) \
                     VALUES (70, 'idx://a', 'h70', 'Plan', 'index_only', 'gdrive:a@b.com:f1'); \
                 INSERT INTO document_locations(document_id, source_id, source_state) \
                     VALUES (70, 'gdrive:a@b.com:f1', 'ok'); \
                 INSERT INTO document_versions(id, document_id, came_from, kind, what, side, made_at, clashes, \
                         form, body, file, key, packed, size) VALUES \
                     ('v1', 70, 'm', 'text', 'lost', 'here', 'x', '[]', 'file', x'01', NULL, NULL, 0, 1), \
                     ('v2', 70, 'm', 'text', 'before', 'there', 'x', '[]', 'file', NULL, 'f', x'01', 0, 1);",
            )
            .unwrap();
            file_copies::want(&conn, 70, "gdrive:a@b.com:f1").unwrap();
        }
        let file = file_copies::Incoming {
            document_id: 70,
            source_id: "gdrive:a@b.com:f1".into(),
            name: "plan.txt".into(),
            mime: String::new(),
            version: "v1".into(),
            ext: "txt".into(),
            exported: false,
            bytes: Box::new(std::io::Cursor::new(words.clone().into_bytes())),
            size: None,
            beside: None,
        };
        let now = chrono::Utc::now();
        let kept = file_copies::keep(|| state.conn(), &data_dir, file, now).unwrap();
        assert!(format!("{kept:?}") == "Yes");
        let export = dir.path().join("whoop.csv");
        std::fs::write(&export, "nights").unwrap();
        let whoop = [crate::health::store::SourceKind::Whoop];
        health::keep(|| state.conn(), &data_dir, &export, &whoop, 1).unwrap();

        // The last time the vault has just been restored itself, and its files still lie where that put them.
        for (wanted, just_here) in [(false, false), (true, false), (true, true)] {
            {
                let conn = state.conn().unwrap();
                db::set_bool(&conn, BACKUP_COPIES_KEY, wanted).unwrap();
                if just_here {
                    let ours = file_copies::folder_of(&conn, &data_dir).unwrap().unwrap();
                    let vault = Path::new(conn.path().unwrap()).parent().unwrap();
                    std::fs::rename(ours, vault.join(file_copies::IN_A_BACKUP)).unwrap();
                }
            }
            let name = format!("{wanted}-{just_here}");
            let archive = dir.path().join(format!("{name}.pmbackup"));
            let order = Order {
                data_dir: data_dir.clone(),
                dest: Some(archive.clone()),
                passphrase: PASSPHRASE.to_string().into(),
                app_version: "test".into(),
                created_at: now,
                mods_index: None,
            };
            back_up_open_vault(&state, order, |_, _| ()).unwrap();

            let (target, elsewhere) = (
                dir.path().join(format!("restored-{name}")),
                dir.path().join(format!("elsewhere-{name}")),
            );
            std::fs::create_dir_all(&elsewhere).unwrap();
            let never = std::sync::atomic::AtomicBool::new(false);
            restore(&archive, PASSPHRASE, &target, |_, _| (), &never).unwrap();
            let brought = target.join(file_copies::IN_A_BACKUP);
            let files = std::fs::read_dir(&brought).unwrap().count();
            assert_eq!(files, if wanted { 2 } else { 1 });
            let conn = db::open(&target.join(DB_FILENAME), &key).unwrap();
            let id = &health::list(&conn).unwrap()[0].id;
            let (name, nights) = health::read(|| Ok(&conn), &elsewhere, id).unwrap();
            assert_eq!(
                (name.as_str(), nights.as_slice()),
                ("whoop.csv", &b"nights"[..])
            );
            let versions: String = conn
                .query_row("SELECT group_concat(id) FROM document_versions", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(versions, "v1");
            let copy = file_copies::read(|| Ok(&conn), &elsewhere, 70);
            assert_eq!(
                copy.map(|copy| copy.bytes),
                wanted.then(|| words.clone().into_bytes())
            );
            assert!(!brought.exists(), "they are where this computer has them");
        }
        // PM's own are untouched.
        let own = file_copies::read(|| state.conn(), &data_dir, 70);
        assert_eq!(own.unwrap().bytes, words.into_bytes());
        assert_eq!(
            std::fs::read_dir(data_dir.join(WORK_DIR)).unwrap().count(),
            0
        );
    }

    #[test]
    fn the_setting_defaults_on_and_is_read_from_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = live_state(dir.path(), &fresh_key());
        assert!(
            keep_mod_data(&state).unwrap(),
            "on until the user turns it off"
        );
        db::set_bool(&state.conn().unwrap(), BACKUP_MOD_DATA_KEY, false).unwrap();
        assert!(!keep_mod_data(&state).unwrap());
        db::set_bool(&state.conn().unwrap(), BACKUP_MOD_DATA_KEY, true).unwrap();
        assert!(keep_mod_data(&state).unwrap());
    }

    /// Every file of a store in a copy's folder: after a failure, none (no copy that might hold a secret).
    fn stores_in(dest: &Path) -> Vec<String> {
        std::fs::read_dir(dest.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(DB_FILENAME))
            .collect()
    }

    #[test]
    fn a_strip_that_fails_fails_the_snapshot_and_leaves_no_file() {
        let key = fresh_key();
        // A session whose key isn't the store's: a copy under that key would be one of another vault.
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("live.sqlite"), &key).unwrap();
        plant(&conn);
        let state = state_with(dir.path(), conn, Some(&fresh_key()));
        let (_d, dest) = snapshot_dir();
        let err = leave(&state, &dest, true).unwrap_err().to_string();
        let lead = "nothing was saved: PM couldn't open its database a second time";
        assert!(err.starts_with(lead), "{err}");
        assert!(err.contains(db::WRONG_KEY_OR_CORRUPT_MSG), "{err}");
        assert!(stores_in(&dest).is_empty());

        // A store missing one of the tables can't be proved clean either.
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = live_state(dir.path(), &key);
        {
            let conn = state.conn().unwrap();
            conn.execute_batch("DROP TABLE mcp_clients").unwrap();
        }
        let (_d, dest) = snapshot_dir();
        for (job, lead) in [
            (Job::Backup, "nothing was saved: PM couldn't take the mods'"),
            (
                Job::Export,
                "the export wasn't finished: PM couldn't take the mods'",
            ),
        ] {
            let err = leave_as(&state, &dest, true, job).unwrap_err();
            assert!(err.to_string().starts_with(lead), "{err}");
            assert!(
                stores_in(&dest).is_empty(),
                "no snapshot that might hold a secret is left, nor the working copy"
            );
        }
    }

    #[test]
    fn the_copy_is_keyed_from_the_open_session() {
        // The copy is opened with the key the live store was opened with, from the session: nothing
        // here has a keychain entry, which is a passphrase vault whose key this account didn't
        // cache (a cache write that failed at unlock, "Forget passphrase", a locked keyring).
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, _) = live_state(dir.path(), &key);
        let (_d, dest) = snapshot_dir();
        let used = leave(&state, &dest, true).unwrap().copied.key;
        assert_eq!(used.expose(), key);
        db::open_snapshot(&dest, used.expose()).expect("the copy opens with that key");
    }

    #[test]
    fn a_full_disk_in_the_copies_folder_is_said_in_the_words_of_the_job_that_hit_it() {
        // `work_dir` is shared: a restore's download folder is the same one a backup's copy is made
        // in, and the wording was a backup's whichever job hit it ("nothing was saved ... the copy
        // of your data" under a restore that had saved nothing and copied nothing).
        let folder = Path::new("/somewhere/copies-in-progress/pm-restore-1Z7Rd9");
        let full = || Error::Io(std::io::Error::from(std::io::ErrorKind::StorageFull));
        let said = |job| space_or(full(), folder, job).to_string();
        let backup = said(Job::Backup);
        assert!(backup.starts_with("nothing was saved"), "{backup}");
        let restore = said(Job::Restore);
        assert!(restore.starts_with("nothing was restored"), "{restore}");
        assert!(!restore.contains("nothing was saved"), "{restore}");
        assert!(!restore.contains("copy of your data"), "{restore}");
        let export = said(Job::Export);
        assert!(export.starts_with("the export wasn't finished"), "{export}");
        // Each still names the folder and says the disk is what is short.
        for text in [&backup, &restore, &export] {
            assert!(text.contains("isn't enough free disk space"), "{text}");
            assert!(
                text.contains("/somewhere") && !text.contains("1Z7Rd9"),
                "{text}"
            );
        }
        // The space check ahead of a copy speaks the same way; any other failure is not reworded.
        let full = Some(Volume::for_tests("here", 1));
        let short = check_space(full, 1_000, Writes::Copy, folder, Job::Export).unwrap_err();
        assert!(short.to_string().starts_with("the export wasn't finished"));
        let other = space_or(
            Error::Other("a vault file is unreadable".into()),
            folder,
            Job::Restore,
        );
        assert_eq!(other.to_string(), "a vault file is unreadable");
    }

    #[test]
    fn a_restore_s_download_folder_is_made_as_a_restore() {
        // The wording above only reaches a restore if the restore asks for its folder as one:
        // `restore_scratch_in` is the one place that makes it.
        let backups = production(include_str!("../commands/backups.rs"));
        let scratch = backups
            .split("fn restore_scratch_in(")
            .nth(1)
            .expect("restore_scratch_in exists")
            .split("\n}\n")
            .next()
            .unwrap();
        assert!(scratch.contains("strip::work_dir("), "{scratch}");
        assert!(scratch.contains("Job::Restore"), "{scratch}");
        assert!(!scratch.contains("Job::Backup"), "{scratch}");
        let export = production(include_str!("../commands/export.rs"));
        assert!(export.contains("Job::Export") && !export.contains("Job::Backup"));
    }

    #[test]
    fn a_full_disk_is_said_as_one() {
        // SQLITE_FULL from the first copy is a full disk, not a store that can't be copied.
        let full = Error::Sqlite(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_FULL),
            None,
        ));
        let err = space_or(full, Path::new("/somewhere"), Job::Backup).to_string();
        assert!(err.contains("isn't enough free disk space"), "{err}");
        // The OS's own word for it is the same.
        assert!(is_disk_full(&Error::Io(std::io::Error::from(
            std::io::ErrorKind::StorageFull
        ))));
        assert!(!is_disk_full(&Error::Other("x".into())));
    }

    #[test]
    fn copies_are_made_in_pms_own_folder_and_a_crash_leaves_nothing_after_boot() {
        let data = tempfile::tempdir().unwrap();
        let run = work_dir(data.path(), "pm-backup-", Job::Backup).unwrap();
        // On the data dir's disk, under the one folder the boot sweep and the wipe clear.
        assert_eq!(run.path().parent().unwrap(), data.path().join(WORK_DIR));
        let snapshot = run.path().join("pm.sqlite");
        std::fs::write(&snapshot, b"x").unwrap();
        drop(run);
        assert!(
            !snapshot.exists(),
            "a finished run's folder goes with its guard"
        );

        // What a crash leaves (a run folder, kept past its guard, and a stray file) goes at boot.
        let crashed = work_dir(data.path(), "pm-export-", Job::Export)
            .unwrap()
            .keep();
        std::fs::write(crashed.join("pm.sqlite"), b"x").unwrap();
        std::fs::create_dir_all(crashed.join("vault/chats")).unwrap();
        for half_made in ["vault/note.md", "vault/chats/chat.md", "being-copied"] {
            std::fs::write(crashed.join(half_made), b"what somebody wrote").unwrap();
        }
        std::fs::write(data.path().join(WORK_DIR).join("stray"), b"x").unwrap();
        assert_eq!(sweep_work_dir(data.path()), (2, 0));
        assert!(!crashed.exists());
        assert_eq!(
            std::fs::read_dir(data.path().join(WORK_DIR))
                .unwrap()
                .count(),
            0
        );
        // Nothing to sweep, or no folder at all, is not an error.
        assert_eq!(sweep_work_dir(data.path()), (0, 0));
        let empty = tempfile::tempdir().unwrap();
        assert_eq!(sweep_work_dir(empty.path()), (0, 0));
    }

    /// What can't be removed is counted, for the log, and the rest goes all the same.
    #[cfg(unix)]
    #[test]
    fn the_sweep_says_what_it_had_to_leave() {
        use std::os::unix::fs::PermissionsExt;
        let data = tempfile::tempdir().unwrap();
        let shut = |folder: &Path, mode: u32| {
            std::fs::set_permissions(folder, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        let runs = ["pm-backup-", "pm-export-"].map(|prefix| {
            let run = work_dir(data.path(), prefix, Job::Backup).unwrap().keep();
            std::fs::create_dir(run.join("vault")).unwrap();
            std::fs::write(run.join("vault/note.md"), b"x").unwrap();
            run
        });
        shut(&runs[0].join("vault"), 0o500);
        assert_eq!(sweep_work_dir(data.path()), (1, 1));
        assert!(runs[0].exists() && !runs[1].exists());
        shut(&runs[0].join("vault"), 0o700);
        assert_eq!(sweep_work_dir(data.path()), (1, 0));
    }

    #[test]
    fn a_run_after_the_data_folder_was_removed_makes_nothing() {
        // After "remove PM completely" the data folder is gone on purpose and PM creates nothing
        // (paths::prepare_data_dir): a copy's folder must not bring it back.
        let outer = tempfile::tempdir().unwrap();
        let gone = outer.path().join("Personal Manager");
        assert!(work_dir(&gone, "pm-export-", Job::Export).is_err());
        assert!(!gone.exists(), "the data folder was rebuilt");
        // Whereas the data folder that is there gets its one subfolder, again and again.
        let here = outer.path().join("here");
        std::fs::create_dir(&here).unwrap();
        drop(work_dir(&here, "pm-backup-", Job::Backup).unwrap());
        drop(work_dir(&here, "pm-backup-", Job::Backup).unwrap());
    }

    #[test]
    fn a_copy_that_would_not_fit_is_refused_before_a_byte_is_written() {
        const GB: u64 = 1_000_000_000;
        // Twice the store (the strip holds the first copy and the rewrite) and the vault's files, those once
        // more in an archive on the same disk, and some left over: more of it beside a big store.
        const LEFT_OVER: u64 = 200_000_000;
        assert_eq!(room_needed(GB, 300, false), 2 * GB + 300 + LEFT_OVER);
        assert_eq!(room_needed(GB, 300, true), 2 * GB + 600 + LEFT_OVER);
        assert_eq!(room_needed(10 * GB, 0, true), 20 * GB + GB / 2);
        assert_eq!(room_needed(0, 0, false), LEFT_OVER);
        assert_eq!(room_needed(u64::MAX, 0, true), u64::MAX);
        assert_eq!(room_needed(1, u64::MAX, true), u64::MAX);

        // Exactly that much is enough, a byte less is not, and an unknown volume is not a no. Whoever is
        // refused is told how much it would take, and never that there is as much.
        let folder = Path::new("/somewhere/copies-in-progress/pm-backup-1Z7Rd9");
        let check = |free: Option<u64>, needed, what, job| {
            let volume = free.map(|free| Volume::for_tests("here", free));
            check_space(volume, needed, what, folder, job).map_err(|e| e.to_string())
        };
        let needed = 5 * GB + 1;
        check(Some(needed), needed, Writes::Copy, Job::Backup).unwrap();
        check(None, needed, Writes::Copy, Job::Backup).unwrap();
        assert_eq!(
            check(Some(needed - 1), needed, Writes::Copy, Job::Backup).unwrap_err(),
            "nothing was saved: there isn't enough free disk space for the copy of your data. PM works in \
             its own folder (/somewhere), and needs 5.1 GB free on that disk while it does. There is 5.0 GB"
        );
        assert_eq!(
            check(Some(99_999_999), 3 * GB, Writes::Archive, Job::Export).unwrap_err(),
            "the export wasn't finished: there isn't enough free disk space where you want the file \
             (/somewhere). It can take up to 3.0 GB, and there is less than 0.1 GB"
        );

        // And it is wired in front of the first copy, with the files as they are found, for the disk that PM
        // works on and the one the archive goes to: not a byte is written when they don't fit.
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = live_state(dir.path(), &fresh_key());
        let root = dir.path().join("vault-root");
        std::fs::write(root.join("vault/long.md"), "long ".repeat(500)).unwrap();
        let len = |name: &str| std::fs::metadata(root.join(name)).unwrap().len();
        let files = len("vault/long.md") + len("vault/d.md") + len("vault-meta.json");
        let store = store_bytes(&state.conn().unwrap()).unwrap();
        let elsewhere = Path::new("/another/place");
        let (once, twice) = (
            room_needed(store, files, false),
            room_needed(store, files, true),
        );
        let lots = 100 * GB;
        for (archive_in, disk, short, enough) in [
            // For the cloud: in PM's own folder.
            (None, "here", (twice - 1, twice - 1), (twice, twice)),
            // To a place the person chose, on the same disk.
            (
                Some(elsewhere),
                "here",
                (twice - 1, twice - 1),
                (twice, twice),
            ),
            // On another one, either of which can be the one that is too full.
            (Some(elsewhere), "there", (once - 1, lots), (once, lots)),
            (
                Some(elsewhere),
                "there",
                (lots, store + files - 1),
                (lots, store + files),
            ),
        ] {
            let (_d, dest) = snapshot_dir();
            let folder = dest.parent().unwrap();
            let archive_in = archive_in.unwrap_or(folder);
            let copy = |(here, there): (u64, u64)| {
                let copying = Copying::start(&state, Job::Backup).unwrap();
                let volume = |of: &Path| {
                    Some(if of == folder {
                        Volume::for_tests("here", here)
                    } else {
                        Volume::for_tests(disk, there)
                    })
                };
                copy_checked(
                    copying,
                    folder,
                    Keeps::MODS,
                    archive_in,
                    &mut |_, _| (),
                    volume,
                )
            };
            let err = copy(short).unwrap_err().to_string();
            assert!(err.contains("enough free disk space"), "{err}");
            let the_other = short.0 == lots;
            assert_eq!(err.contains("where you want the file"), the_other, "{err}");
            assert_eq!(std::fs::read_dir(folder).unwrap().count(), 0);
            // With room it copies.
            copy(enough).unwrap();
            assert!(dest.exists());
        }
    }

    /// Once the archive is there nothing else is, whatever it is called; and what can't go is said.
    #[test]
    fn a_copy_is_cleared_but_for_its_archive() {
        let data = tempfile::tempdir().unwrap();
        let run = work_dir(data.path(), "pm-backup-", Job::Backup).unwrap();
        let archive = run.path().join("a.pmbackup");
        for name in [
            "a.pmbackup",
            "pm.sqlite",
            "vault-meta.json",
            "entities.pmrules",
        ] {
            std::fs::write(run.path().join(name), b"x").unwrap();
        }
        std::fs::create_dir_all(run.path().join("vault/chats")).unwrap();
        std::fs::write(run.path().join("vault/chats/chat.md"), b"x").unwrap();
        clear_copy(run.path(), Some(&archive)).unwrap();
        let left = std::fs::read_dir(run.path()).unwrap();
        let left: Vec<PathBuf> = left.map(|it| it.unwrap().path()).collect();
        assert_eq!(left, [archive]);
        clear_copy(run.path(), None).unwrap();
        assert_eq!(std::fs::read_dir(run.path()).unwrap().count(), 0);
    }

    /// Told to stop while the store is copied, nothing is stripped, and no store is left. The strip itself
    /// goes on to its end, and then the copy doesn't leave.
    #[test]
    fn a_copy_that_is_stopped_does_not_leave() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = live_state(dir.path(), &fresh_key());
        for stops_at in [
            (BackupPhase::Snapshot, 0.0),
            (BackupPhase::Snapshot, 0.5),
            (BackupPhase::Strip, 0.0),
        ] {
            let (_d, dest) = snapshot_dir();
            let mut stopped = false;
            let mut report = |phase, done| {
                assert!(!stopped, "it went on");
                // The store is nobody's while it is asked: a hand-off closes it.
                assert!(state.db.try_lock().is_ok());
                assert!(!dest.exists());
                stopped = phase == stops_at.0 && done >= stops_at.1;
                state.backup_cancel.store(stopped, Ordering::SeqCst);
                // By then nothing about the vault is held any more.
                assert_eq!(state.vault_is_held(), phase == BackupPhase::Snapshot);
            };
            let (copying, folder) = (Copying::start(&state, Job::Backup), dest.parent().unwrap());
            let copied =
                copy_for_leaving(copying.unwrap(), folder, Keeps::MODS, folder, &mut report);
            assert_eq!(copied.unwrap_err().to_string(), "Backup cancelled.");
            assert!(stopped);
            let was_stripped = !stores_in(&dest).is_empty();
            assert_eq!(was_stripped, stops_at.0 == BackupPhase::Strip);
            state.backup_cancel.store(false, Ordering::SeqCst);
        }
    }

    #[test]
    fn a_write_that_hits_a_full_disk_is_said_as_one_and_nothing_else_is_reworded() {
        // The pack writes the archive after the space check passed; its raw I/O error is worded as
        // a full disk, and any other failure comes back as it was.
        let full_io = || Error::Io(std::io::Error::from(std::io::ErrorKind::StorageFull));
        let full = say_if_disk_full(full_io(), Job::Backup);
        assert!(full.to_string().contains("ran out of space"), "{full}");
        let other = say_if_disk_full(
            Error::Other("a vault file has a non-UTF-8 name".into()),
            Job::Backup,
        );
        assert!(other.to_string().contains("non-UTF-8"), "{other}");
        let denied = say_if_disk_full(
            Error::Io(std::io::Error::from(std::io::ErrorKind::PermissionDenied)),
            Job::Backup,
        );
        assert!(!denied.to_string().contains("ran out of space"), "{denied}");
        // A restore and an export say what they were doing, not "nothing was saved".
        let restore = say_if_disk_full(full_io(), Job::Restore).to_string();
        assert!(restore.starts_with("nothing was restored"), "{restore}");
        let export = say_if_disk_full(full_io(), Job::Export).to_string();
        assert!(export.starts_with("the export wasn't finished"), "{export}");
    }

    #[test]
    fn a_full_disk_that_reached_us_as_text_is_still_one() {
        // The Proton CLI's own stderr is quoted, not typed: a download into a full disk fails inside
        // the child, so the OS's wording is all there is. Both of its spellings are the same thing.
        for text in [
            "proton-drive failed: ENOSPC: No space left on device, write",
            "Failed: There is not enough space on the disk. (os error 112)",
            // restore.rs stringifies the staged database's open/prepare errors.
            "the restored database could not be opened: database or disk is full",
        ] {
            assert!(is_disk_full(&Error::Other(text.into())), "{text}");
            let said = say_if_disk_full(Error::Other(text.into()), Job::Restore).to_string();
            assert!(said.starts_with("nothing was restored"), "{said}");
        }
        // The export zip's writer wraps the OS error in its own type.
        let zip_full = Error::Zip(zip::result::ZipError::Io(std::io::Error::from(
            std::io::ErrorKind::StorageFull,
        )));
        assert!(is_disk_full(&zip_full));
        let zip_other = Error::Zip(zip::result::ZipError::FileNotFound);
        assert!(!is_disk_full(&zip_other));
        // Anything else that mentions a disk or space is not.
        assert!(!is_disk_full(&Error::Other(
            "the vault has a lot of space".into()
        )));
    }

    #[test]
    fn a_folder_mods_name_author_and_repo_leave_its_gifts_and_spend() {
        // A test mod has no FK from its gifts' attribution or its spend, by design (they outlive an
        // uninstall), so deleting its `mods` row leaves its name, author and repository there. The
        // copy keeps the gift and the spend, made by "a test mod".
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, _) = live_state(dir.path(), &key);
        let id = format!("dev.{}", fresh_marker("secret"));
        let name = fresh_marker("Unreleased");
        let author = fresh_marker("someone-private");
        let repo = fresh_marker("private-org/unreleased");
        {
            let conn = state.conn().unwrap();
            conn.execute(
                "INSERT INTO mods(id, name, version, tier, author, source_repo, source_commit, \
                                  signed, install_id, installed_from, manifest, files, state) \
                 VALUES (?1, ?2, '0.1.0', 'third', ?3, ?4, \
                         '0123456789abcdef0123456789abcdef01234567', 0, 'fedcba9876543210', \
                         'folder', '{}', '[]', 'active')",
                params![id, name, author, repo],
            )
            .unwrap();
            conn.execute("INSERT INTO tasks(title) VALUES ('a gift')", [])
                .unwrap();
            conn.execute(
                "INSERT INTO mod_ledger(mod_id, mod_name, tier, author, source_repo, signed, \
                                        install_id, task_id) \
                 VALUES (?1, ?2, 'third', ?3, ?4, 0, 'fedcba9876543210', ?5)",
                params![id, name, author, repo, conn.last_insert_rowid()],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO usage_log(model, kind, mod_id) VALUES ('m', 'background', ?1)",
                [&id],
            )
            .unwrap();
            // The user hid its calendar overlay, beside a calendar of their own.
            conn.execute(
                "INSERT INTO settings(key, value) VALUES ('calendar_ui', ?1)",
                [
                    serde_json::json!({"hidden": [format!("mod:{id}"), "work@example.com"]})
                        .to_string(),
                ],
            )
            .unwrap();
        }
        // The control: an unstripped copy holds every one of them.
        let (_c, plain) = snapshot_dir();
        crate::vault::migrate::vacuum_into(&state.conn().unwrap(), &plain).unwrap();
        let bytes = decrypted_file(&plain, &key);
        for v in [&id, &name, &author, &repo] {
            assert!(contains(&bytes, v), "{v} is in an unstripped copy");
        }

        let (_d, dest) = snapshot_dir();
        leave(&state, &dest, true).unwrap();
        let bytes = decrypted_file(&dest, &key);
        for (what, v) in [
            ("its id", &id),
            ("its name", &name),
            ("its author", &author),
            ("its repository", &repo),
        ] {
            assert!(!contains(&bytes, v), "{what} reached the file");
        }
        // The gift and the spend are still there, attributed to nobody in particular.
        let copy = db::open_snapshot(&dest, &key).unwrap();
        let (maker, by, from): (String, String, String) = copy
            .query_row(
                "SELECT mod_id, mod_name, author || source_repo FROM mod_ledger \
                 WHERE task_id = (SELECT id FROM tasks WHERE title = 'a gift')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            (maker.as_str(), by.as_str(), from.as_str()),
            ("", STRIPPED_MOD_NAME, "")
        );
        let spend: i64 = copy
            .query_row(
                "SELECT count(*) FROM usage_log WHERE kind = 'background' AND mod_id IS NULL",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(spend, 1);
        // The user's own calendar stays hidden.
        let ui: String = copy
            .query_row(
                "SELECT value FROM settings WHERE key = 'calendar_ui'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(ui.contains("work@example.com"));
        // And the live store still names its maker: only the copy is changed.
        let live = state.conn().unwrap();
        let named: i64 = live
            .query_row(
                "SELECT count(*) FROM mod_ledger WHERE mod_id = ?1 AND mod_name = ?2",
                params![id, name],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(named, 1);
    }

    #[test]
    fn an_uninstalled_unsigned_mods_name_leaves_its_gifts_but_not_its_spend() {
        // Uninstalling a test mod deletes its `mods` row and keeps its ledger rows and spend (I-29),
        // so by the time a backup runs there is no folder row to find it by. The ledger has no
        // column for how a mod was installed, so every unsigned mod without a `mods` row is blanked;
        // a signed one's attribution (published work) and an installed mod's stay.
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, _) = live_state(dir.path(), &key);
        let gone = format!("dev.{}", fresh_marker("uninstalled"));
        let gone_name = fresh_marker("Unreleased");
        let gone_author = fresh_marker("someone-private");
        let gone_repo = fresh_marker("private-org/unreleased");
        let signed_id = format!("acme.{}", fresh_marker("published"));
        let signed_name = fresh_marker("Published");
        let installed_id = format!("dev.{}", fresh_marker("installed"));
        {
            let conn = state.conn().unwrap();
            add_mod(&conn, &installed_id, "file", false, "active");
            for (i, (id, name, author, repo, tier, signed)) in [
                (&gone, &gone_name, &gone_author, &gone_repo, "third", 0),
                (
                    &signed_id,
                    &signed_name,
                    &fresh_marker("acme"),
                    &fresh_marker("acme/r"),
                    "second",
                    1,
                ),
                (
                    &installed_id,
                    &format!("{installed_id} name"),
                    &"someone".to_string(),
                    &"r/r".to_string(),
                    "third",
                    0,
                ),
            ]
            .into_iter()
            .enumerate()
            {
                conn.execute(
                    "INSERT INTO tasks(title) VALUES (?1)",
                    [format!("gift {i}")],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO mod_ledger(mod_id, mod_name, tier, author, source_repo, signed, \
                                            install_id, task_id) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'fedcba9876543210', ?7)",
                    params![
                        id,
                        name,
                        tier,
                        author,
                        repo,
                        signed,
                        conn.last_insert_rowid()
                    ],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO usage_log(model, kind, mod_id) VALUES ('m', 'background', ?1)",
                    [id],
                )
                .unwrap();
            }
        }
        let (_d, dest) = snapshot_dir();
        leave(&state, &dest, true).unwrap();
        let bytes = decrypted_file(&dest, &key);
        for (what, v) in [
            ("its name", &gone_name),
            ("its author", &gone_author),
            ("its repository", &gone_repo),
        ] {
            assert!(!contains(&bytes, v), "{what} reached the file");
        }
        // What isn't an unsigned orphan keeps its name.
        assert!(contains(&bytes, &signed_name));
        assert!(contains(&bytes, &installed_id));
        let copy = db::open_snapshot(&dest, &key).unwrap();
        let count = |sql: &str| -> i64 { copy.query_row(sql, [], |r| r.get(0)).unwrap() };
        // All three gifts and all three spends survive; the orphan's gift is attributed to nobody,
        // and its spend still says which mod it was.
        assert_eq!(count("SELECT count(*) FROM mod_ledger"), 3);
        assert_eq!(
            count("SELECT count(*) FROM usage_log WHERE mod_id IS NOT NULL"),
            3
        );
        assert_eq!(
            count(&format!(
                "SELECT count(*) FROM usage_log WHERE mod_id = '{gone}'"
            )),
            1
        );
        assert_eq!(
            count(&format!(
                "SELECT count(*) FROM mod_ledger WHERE mod_id = '' AND mod_name = '{STRIPPED_MOD_NAME}' \
                 AND author = '' AND source_repo = '' AND signed = 0"
            )),
            1
        );
        // The live store still names it.
        let named: i64 = state
            .conn()
            .unwrap()
            .query_row(
                "SELECT count(*) FROM mod_ledger WHERE mod_id = ?1 AND mod_name = ?2",
                params![gone, gone_name],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(named, 1);
    }

    #[test]
    fn an_uninstalled_mods_spend_keeps_its_id() {
        // `usage_log.mod_id` outlives the `mods` row by itself (I-29), and it leaves with the copy:
        // the spending history says which mod spent, whether or not that mod is still here.
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, _) = live_state(dir.path(), &key);
        let spent_only = format!("dev.{}", fresh_marker("spentonly"));
        let signed_id = format!("acme.{}", fresh_marker("published"));
        let installed_id = format!("dev.{}", fresh_marker("installed"));
        {
            let conn = state.conn().unwrap();
            add_mod(&conn, &installed_id, "file", false, "active");
            conn.execute("INSERT INTO tasks(title) VALUES ('signed gift')", [])
                .unwrap();
            conn.execute(
                "INSERT INTO mod_ledger(mod_id, mod_name, tier, author, source_repo, signed, \
                                        install_id, task_id) \
                 VALUES (?1, 'Published', 'second', 'acme', 'acme/r', 1, 'fedcba9876543210', ?2)",
                params![signed_id, conn.last_insert_rowid()],
            )
            .unwrap();
            for id in [&spent_only, &signed_id, &installed_id] {
                conn.execute(
                    "INSERT INTO usage_log(model, kind, mod_id) VALUES ('m', 'background', ?1)",
                    [id],
                )
                .unwrap();
            }
        }
        let (_d, dest) = snapshot_dir();
        leave(&state, &dest, true).unwrap();
        let bytes = decrypted_file(&dest, &key);
        for id in [&spent_only, &signed_id, &installed_id] {
            assert!(contains(&bytes, id), "{id} left the spending history");
        }
        let copy = db::open_snapshot(&dest, &key).unwrap();
        let count = |sql: &str| -> i64 { copy.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT count(*) FROM usage_log"), 3);
        assert_eq!(
            count("SELECT count(*) FROM usage_log WHERE mod_id IS NULL"),
            0
        );
    }

    /// The settings in the vault's folder are the ones that go with the copy, and say which vault it is.
    #[test]
    fn a_copy_with_another_vaults_settings_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = live_state(dir.path(), &fresh_key());
        let root = dir.path().join("vault-root");
        let own = crate::vault::load_meta(&root).unwrap().unwrap();
        crate::vault::store_meta(&root, &crate::vault::VaultMeta::new_device()).unwrap();
        let (_d, dest) = snapshot_dir();
        for (job, lead) in [
            (Job::Backup, "nothing was saved: "),
            (Job::Export, "the export wasn't finished: "),
        ] {
            let err = leave_as(&state, &dest, true, job).unwrap_err().to_string();
            assert!(err.starts_with(lead) && !err.contains("backup"), "{err}");
            let why = "the settings beside it (vault-meta.json) are another vault's. Restart PM";
            assert!(err.contains(why), "{err}");
            assert!(stores_in(&dest).is_empty());
        }
        crate::vault::store_meta(&root, &own).unwrap();
        leave(&state, &dest, true).unwrap();
    }

    #[test]
    fn an_export_that_cannot_be_copied_says_export_not_backup() {
        // The copy is shared by the backup and the export, and its refusals used to say "backup" for
        // both. Here the session's key isn't the store's.
        let key = fresh_key();
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("live.sqlite"), &key).unwrap();
        plant(&conn);
        let state = state_with(dir.path(), conn, Some(&fresh_key()));
        let (_d, dest) = snapshot_dir();
        let err = leave_as(&state, &dest, true, Job::Export)
            .unwrap_err()
            .to_string();
        assert!(
            err.starts_with("the export wasn't finished: PM couldn't open its database"),
            "{err}"
        );
        assert!(
            !err.contains("backup") && !err.contains("nothing was saved"),
            "{err}"
        );
        assert!(stores_in(&dest).is_empty());
    }

    #[test]
    fn a_folder_mods_rows_are_gone_from_every_table_that_hangs_off_mods() {
        let key = fresh_key();
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = live_state(dir.path(), &key);
        let (_d, dest) = snapshot_dir();
        leave(&state, &dest, true).unwrap();
        let conn = db::open_snapshot(&dest, &key).unwrap();
        for table in MOD_CHILD_TABLES {
            let orphans: i64 = conn
                .query_row(
                    &format!("SELECT count(*) FROM {table} WHERE mod_id = 'dev.sandbox'"),
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(orphans, 0, "{table} still holds the folder mod");
        }
        // Every table whose rows hang off `mods` is named in the strip's list.
        let live = state.conn().unwrap();
        let tables: Vec<String> = live
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let mut referencing = Vec::new();
        for t in tables {
            let refs: i64 = live
                .query_row(
                    "SELECT count(*) FROM pragma_foreign_key_list(?1) WHERE \"table\" = 'mods'",
                    [&t],
                    |r| r.get(0),
                )
                .unwrap();
            if refs > 0 {
                referencing.push(t);
            }
        }
        referencing.sort();
        let mut named: Vec<String> = MOD_CHILD_TABLES.iter().map(|t| t.to_string()).collect();
        named.sort();
        assert_eq!(
            referencing, named,
            "a table that references mods needs the strip's delete"
        );
    }

    #[test]
    fn a_backup_made_through_the_strip_restores_with_its_mods_and_without_their_secrets() {
        // The whole path a backup takes: strip the snapshot, pack it, restore the archive. What
        // comes out is the store the strip left (the mods, their state, the kept content) and
        // none of what it took.
        use crate::backup::pack::{pack, PackInputs};
        use crate::backup::restore::restore;
        let dir = tempfile::tempdir().unwrap();
        let key = fresh_key();
        let (state, p) = live_state(dir.path(), &key);
        let (_snap_dir, snap) = snapshot_dir();
        // Which project a calendar event belongs to is written down nowhere else (SYNC-SET.md).
        let said = "SELECT event_uid || ' ' || event_start || ' ' || ifnull(project_name, 'none') \
                    FROM event_projects ORDER BY event_uid";
        let links = |conn: &Connection| -> Vec<String> {
            let mut stmt = conn.prepare(said).unwrap();
            let rows = stmt.query_map([], |r| r.get(0)).unwrap();
            rows.map(|row| row.unwrap()).collect()
        };
        let linked = {
            let conn = state.conn().unwrap();
            conn.execute_batch(
                "INSERT OR IGNORE INTO projects(name) VALUES ('Atlas');
                 INSERT INTO event_projects(event_uid, event_start, project_name) VALUES
                     ('a@example.org', '', 'Atlas'), ('b@example.org', '2026-12-26', NULL);",
            )
            .unwrap();
            links(&conn)
        };
        assert_eq!(linked.len(), 2);
        // The key the archive carries is the one the strip hands back, as the backup sites use it.
        let Leaving { copied, mods } = leave(&state, &snap, true).unwrap();
        let archive = dir.path().join("b.pmbackup");
        let cancel = std::sync::atomic::AtomicBool::new(false);
        pack(
            PackInputs {
                vault_root: copied.vault.vault_root,
                files: copied.files,
                db_snapshot: copied.vault.db_path,
                meta: copied.settings,
                db_key_hex: copied.key,
                app_version: "test".into(),
                created_at: "2026-11-11T00:00:00Z".into(),
                mods_index: None,
                mods: Some(mods),
            },
            &archive,
            "correct-horse",
            |_, _| {},
            &cancel,
        )
        .unwrap();

        let target = dir.path().join("restored");
        let outcome = restore(&archive, "correct-horse", &target, |_, _| {}, &cancel).unwrap();

        // The restored store lists the two mods that were stripped to, in the states they had.
        let listed: Vec<(&str, &str)> = outcome
            .mods
            .iter()
            .map(|m| (m.id.as_str(), m.state.as_str()))
            .collect();
        assert_eq!(
            listed,
            [("atlas.board", "active"), ("friend.tool", "paused")]
        );
        // And the file itself, read page by page, has none of what must not leave.
        let bytes = decrypted_file(&target.join("pm.sqlite"), &key);
        for v in [
            &p.secret,
            &p.cache,
            &p.doc,
            &p.folder_content,
            &p.folder_secret,
            &p.mcp,
            &p.map_key,
        ] {
            assert!(!contains(&bytes, v));
        }
        assert!(contains(&bytes, &p.content));
        // The events' projects are as they were, and stay so when the switch makes the vault this computer's.
        let restored = db::open(&target.join("pm.sqlite"), &key).unwrap();
        assert_eq!(links(&restored), linked);
        let vault_id = &outcome.vault_id;
        crate::backup::adopt_mods::reset_for_adopt(&restored, dir.path(), vault_id).unwrap();
        assert_eq!(links(&restored), linked);
    }

    // ---- every site that lets a copy leave -------------------------------------------------------

    /// Production code of a source file: everything before its test module, less comment lines
    /// (the docs name `VACUUM INTO` where they explain it).
    fn production(source: &str) -> String {
        source
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn every_site_that_copies_the_store_out_goes_through_the_strip() {
        // The two backup sites (the typed one and the shared run behind scheduled, Proton and Drive
        // backups) have their archive made by `make_archive`, and so by `pack::back_up_open_vault`,
        // which copies the vault with `copy_for_leaving`; so does the export. None of them calls
        // `vacuum_into` itself.
        let backups = production(include_str!("../commands/backups.rs"));
        let pack = production(include_str!("pack.rs"));
        let export = production(include_str!("../commands/export.rs"));
        assert_eq!(
            backups.matches("make_archive(").count(),
            3,
            "its definition, create_local_backup and run_backup"
        );
        assert_eq!(backups.matches("pack::back_up_open_vault(").count(), 1);
        assert_eq!(backups.matches("copy_for_leaving(").count(), 0);
        for (name, src) in [("pack.rs", &pack), ("export.rs", &export)] {
            assert_eq!(src.matches("copy_for_leaving(").count(), 1, "{name}");
            // Each makes its copy in PM's own folder, not the OS temp dir (tmpfs on many desktops).
            assert_eq!(src.matches("strip::work_dir(").count(), 1, "{name}");
        }
        assert_eq!(
            backups.matches("strip::work_dir(").count(),
            1,
            "the cloud restores' download folder"
        );
        assert!(!export.contains(".tempdir()"));
        for (name, src) in [
            ("backups.rs", &backups),
            ("pack.rs", &pack),
            ("export.rs", &export),
        ] {
            assert!(
                !src.contains("vacuum_into("),
                "{name} snapshots without the strip"
            );
            assert!(
                !src.contains("VACUUM INTO"),
                "{name} snapshots without the strip"
            );
        }
        // And no other file in the app does it: a new site has to be added here on purpose.
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let allowed = [
            "vault/migrate.rs", // the migration's own rollback copy, never leaves the vault folder
            "backup/strip.rs",
            "backup/restore.rs", // test fixtures
            // A test that copies a store holding a real folder row, to hand it to the strip.
            "mods/ledger/tests/test_folder.rs",
            // A test of the new key's class: it makes the backup's copy to hand it to the strip.
            "mods/ledger/tests/enhanced_keys.rs",
            // A test that puts an older copy of a made-up store back, as after a restore.
            "linked/tests.rs",
        ];
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let rel = path
                        .strip_prefix(&root)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/");
                    let text = std::fs::read_to_string(&path).unwrap();
                    let prod = production(&text);
                    // The page copy is made in one place, and only the strip asks for it.
                    let copies = prod.contains("Backup::new(");
                    // `db::put_in_place` goes the other way: into the open store, for a clean-up.
                    let may = ["vault/copy.rs", "db/mod.rs"].contains(&rel.as_str());
                    assert_eq!(copies, may, "{rel} copies the store");
                    if rel == "db/mod.rs" {
                        assert_eq!(prod.matches("Backup::new(").count(), 1);
                        assert!(prod.contains("Backup::new(&from, conn)"));
                    }
                    let puts = text.contains(concat!("db::put_", "in_place("));
                    assert_eq!(
                        puts,
                        rel == "vault/migrate.rs",
                        "{rel} writes over the store"
                    );
                    let asks = prod.contains(".copy_into(");
                    assert_eq!(asks, rel == "backup/strip.rs", "{rel} copies the store");
                    if allowed.contains(&rel.as_str()) {
                        continue;
                    }
                    assert!(
                        !prod.contains("vacuum_into(") && !prod.contains("VACUUM INTO"),
                        "{rel} takes a snapshot of the store: route it through backup::strip"
                    );
                }
            }
        }
    }
}
