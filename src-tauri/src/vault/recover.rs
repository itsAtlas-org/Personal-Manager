// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a launch does about a change to the vault that stopped ([`super::migrate`]): a crash, a power cut
//! or a full disk can end one between any two of its writes, and in the middle of one.
//!
//! What the change writes, in order, and what is true from then on:
//!
//! 1. the backup, a list of what is in it, then the journal, naming no backup: the vault is untouched;
//! 2. "half-changed" in the lock file, if the vault is shared: nobody else opens it any more;
//! 3. the journal again, naming the backup: the vault may be half-changed from here;
//! 4. the store, the files, and last the vault's settings: it is whole again, under the new key;
//! 5. the journal, naming no backup;
//! 6. the lock file goes back to normal, the backup goes, the journal is deleted.
//!
//! Putting the backup back is done under a mark in the vault ([`whole::BEING_PUT_BACK`]) and ends with
//! the same steps 5 and 6. A move writes the journal, says "half-changed" in the lock at the old place,
//! takes the lock at the new one, copies the vault, flips the pointer, clears the old place away, and ends
//! with step 6. Each write of the journal, the pointer and the lock's word is flushed, so on one disk a
//! power cut leaves no other order than this one. Across two, Windows promises less.
//!
//! So the journal says whether a rollback is owed. It is not taken at its word where something would be
//! deleted for it. **Nothing here deletes the backup**: that is for when the vault has been opened
//! ([`super::kept::settle`]). And nothing deletes a vault unless what replaces it is known to be whole:
//!
//! | journal | the vault | backup | lock file | what the launch does |
//! |---|---|---|---|---|
//! | none, or unreadable | | none | | deletes the journal; then [`look_into_a_left_mark`] |
//! | none | there | there | | [`Do::AskTheStore`]; then [`look_into_a_left_mark`] |
//! | none | another one, or not there | there | | nothing: the backup isn't this vault's |
//! | unreadable | | there | | as one that names it |
//! | names no backup | there | there | | [`Do::AskTheStore`], then step 6 |
//! | names no backup | there, or never shared | none | | step 6 |
//! | names no backup | shared, and not there | | | nothing yet: its lock still has to be put right |
//! | names a backup | not there | | | [`Do::WaitForTheVault`] |
//! | names a backup | has the new settings | | | steps 5 and 6: the change was done |
//! | names a backup | there | | somebody has it open | [`Do::WaitForThem`] |
//! | names a backup | there | complete | our "half-changed", or a vault that was never shared | puts the backup back |
//! | names a backup | there | anything else | | [`Do::AskTheVault`] |
//! | a move, done | new place not there | | | nothing yet |
//! | a move, done | both there | | our word, or a vault that was never shared | clears the old place |
//! | a move, done | both there | | anything else | leaves the old place: somebody has been in it |
//! | a move, not done | old place there | | the move's own at the new place, or none on a vault nobody shares | deletes the copy it had begun |
//! | a move, not done | | | somebody else's there, or none on a vault others can open | leaves it: they have taken it over |
//! | a move, done | old place silent, or its folder not there | | | nothing yet, and says so once |
//! | a move, done, never shared | both there, the old one waited for, a week later | | | leaves the old place, and says so |
//! | a move, done | old place there, without the vault | | | step 6 |
//! | a move, not done | new place silent | | our word, or our lock | takes it off the old place, and nothing else yet: [`Do::FreeOldPlace`] |
//! | any other change | silent | | | as one that is not there |
//!
//! Silent is a place on a drive that gives no answer ([`super::answers`]). It is asked before anything looks
//! there, and only if the change needs it: the vault this profile uses has answered before any of this, and
//! where a change in place was going to move the vault afterwards is nothing to it. A journal that is kept
//! for a silent place lasts until that answers, or another change or another vault takes its place. Then
//! what is at the silent place stays there. The folder a vault was moved from can be on a drive that isn't
//! connected as well, so one that isn't there is waited for in the same way. Whoever has deleted it
//! themselves keeps the journal, which keeps nobody from anything.
//!
//! A journal from an older build doesn't say whether the vault was shared, and can name a backup that is
//! half-deleted or gone. For one of those, or one that is lost, the vault is always asked first. Wherever it
//! was asked and the backup is put back after all, what there was of the vault is put aside before
//! ([`super::kept::set_vault_aside`]): it can have notes in it that the backup doesn't.
//!
//! Before any of it, a vault that was on its way out to make room for another one is put back
//! ([`super::kept::take_back`]): there is nothing to judge until it is.
//!
//! All of that can take minutes, so a launch only does what is quick, and otherwise opens its window and
//! says that it is at it ([`Asking::patient`]).

use std::path::{Path, PathBuf};

use tauri::AppHandle;

use super::migrate::{
    backup_dir, clear_journal, delete_vault_artifacts, discard_partial_target, read_journal,
    restore_vault_from_backup, same_dir, tidy_up, write_journal, MigrationJournal, MigrationStage,
    VAULT_MARKER,
};
use super::whole::{Look, Verdict};
use super::{
    answers, kept, load_meta, lock, meta_path, resolve, whole, KeyMode, VaultMeta, DB_FILENAME,
};
use crate::error::{Error, Result, VaultFault, VaultFaultCode};
use crate::paths;

/// What the journal says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Says {
    /// The vault is whole: the change hadn't begun, or was done, or has been undone.
    Whole,
    /// It names a backup to put back.
    Owed,
    /// A move that this profile's pointer follows already.
    Moved,
    /// A move that it doesn't.
    NotMoved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Backup {
    /// Every file that was in it when it was made still is ([`kept::is_complete`]).
    Complete,
    /// Only a look through it could tell.
    Unproven,
    /// A file that was in it is gone or cut short. It is never put back.
    Damaged,
    Gone,
}

/// The lock file where the change was made.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Lock {
    Nobody,
    /// It says "half-changed", and the run of PM that wrote the journal said it.
    OurWord,
    /// That run's, saying nothing.
    Ours,
    /// Somebody else's, who has gone.
    Stale,
    /// Somebody else's, who is there or is changing the vault.
    Live,
    /// Anybody could have the vault.
    Unreadable,
}

/// One of the two that a move has. Any other change has only the old one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place {
    Old,
    New,
}

/// Everything the decision goes by.
#[derive(Debug, Clone, Copy)]
struct Found {
    says: Says,
    /// The place that gave no answer. Nothing below says anything about that one.
    silent: Option<Place>,
    /// Whether another account could open the vault. `None`: an older build's journal, which doesn't say.
    shared: Option<bool>,
    /// Whether the vault the change was about is where it was made. Its folder being there is not
    /// enough: a drive that isn't connected can leave an empty one.
    there: bool,
    /// Whether not even that folder is there, or nobody can tell.
    away: bool,
    /// Whether the old place has been waited for, and the move was longer ago than [`CLEARED_WITHIN`].
    overdue: bool,
    /// The change was finished.
    done: bool,
    has_store: bool,
    backup: Backup,
    lock: Lock,
    /// Whether the vault is where it was moved to.
    arrived: bool,
    /// Whether somebody else has been at that place: their lock file is there, or the move's own is gone.
    taken: bool,
    /// Whether no other account can open the vault at the old place, by what is there now.
    private: bool,
}

impl Found {
    /// Whether nobody but this account can have worked in the vault since the change stopped, by its lock
    /// file. An older build's journal says nothing about that, and those builds never asked.
    fn is_untouched(&self) -> bool {
        match self.lock {
            Lock::OurWord | Lock::Ours => true,
            Lock::Nobody => self.shared != Some(true),
            _ => self.shared.is_none(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Do {
    /// Only what a change leaves behind (step 6 above).
    Tidy,
    PutBack,
    /// Tidy, unless the store doesn't open with the key that the vault's settings ask for. Then the journal
    /// isn't right, or is lost, and the vault is half-changed after all.
    AskTheStore,
    /// Look through the whole vault ([`whole::check`]). If it is whole it stays as it is, and the backup is
    /// put aside. If its store doesn't open, or nobody can have worked in it since, a whole backup takes its
    /// place, and what there is of the vault is put aside. Otherwise touch nothing: PM starts locked, and
    /// says where the backup is.
    AskTheVault,
    /// Touch nothing, start locked, and say that the vault isn't there.
    WaitForTheVault,
    /// The same, because somebody else has it open.
    WaitForThem,
    /// Touch nothing and carry on; the journal is still needed.
    Later,
    /// The vault at the old place is the one that was copied and hasn't been opened since.
    ClearOldPlace,
    DropCopy,
    /// The vault never left the old place, and the copy can't be looked at. Our word goes from the lock at the
    /// old place, so that the vault can be opened, and the journal stays for the copy.
    FreeOldPlace,
}

impl Do {
    fn is_quick(self) -> bool {
        matches!(
            self,
            Self::Tidy
                | Self::AskTheStore
                | Self::WaitForTheVault
                | Self::Later
                | Self::FreeOldPlace
        )
    }
}

/// See the table at the top.
fn what_to_do(found: &Found) -> Do {
    let shared = found.shared;
    match found.says {
        Says::Moved if found.silent.is_some() => Do::Later,
        Says::NotMoved if found.silent == Some(Place::Old) => Do::Later,
        Says::Whole | Says::NotMoved if !found.there && shared == Some(true) => Do::Later,
        Says::NotMoved if found.silent == Some(Place::New) => Do::FreeOldPlace,
        Says::Whole if found.there && found.backup != Backup::Gone => Do::AskTheStore,
        Says::Whole => Do::Tidy,
        Says::Owed if !found.there => Do::WaitForTheVault,
        Says::Owed if found.done => Do::Tidy,
        // Older builds deleted the backup before the journal, once the vault was whole.
        Says::Owed if shared.is_none() && found.backup == Backup::Gone => Do::Tidy,
        Says::Owed => match (found.backup, found.lock) {
            (_, Lock::Live) => Do::WaitForThem,
            (Backup::Complete, Lock::OurWord) => Do::PutBack,
            (Backup::Complete, Lock::Nobody | Lock::Ours) if shared == Some(false) => Do::PutBack,
            // The lock no longer says what this change said in it, so somebody has been here since, with
            // a PM that doesn't know the word. Or the backup isn't what it was.
            _ => Do::AskTheVault,
        },
        Says::Moved if !found.arrived || found.away => Do::Later,
        Says::Moved if !found.there => Do::Tidy,
        Says::Moved => {
            let untouched = match shared {
                Some(true) => found.lock == Lock::OurWord,
                // Nothing there says that it is what the move left, and not a copy somebody has put in its
                // place since. That is less likely the sooner it is.
                Some(false) => matches!(found.lock, Lock::Nobody | Lock::Ours) && !found.overdue,
                None => {
                    found.private
                        && !matches!(found.lock, Lock::Live | Lock::Unreadable)
                        && !found.overdue
                }
            };
            if untouched {
                Do::ClearOldPlace
            } else {
                Do::Tidy
            }
        }
        // The copy could be all there is, if the old place has been cleared and the pointer changed since.
        // Or somebody has opened it and works in it.
        Says::NotMoved if found.there && found.has_store && !found.taken => Do::DropCopy,
        Says::NotMoved => Do::Tidy,
    }
}

/// What the decision and its doing need from outside, so that they can be tested without the app.
pub(crate) struct Asking<'a> {
    /// Where this profile's vault is.
    pub(crate) now_at: &'a dyn Fn() -> Result<PathBuf>,
    /// Look at the vault that is there, or at the copy of one ([`whole::check`]).
    pub(crate) look: &'a dyn Fn(&Path, Look, Option<&Path>) -> Verdict,
    /// Whether a lock that says "half-changed" with no journal here behind it may be looked into.
    pub(crate) may_look: &'a dyn Fn(&lock::LockFile) -> bool,
    /// Whether a folder answers at all. Asked about the places of a change that stopped, before anything looks
    /// there. Not about the vault this profile uses: that has answered already ([`answers::fault_of`]).
    pub(crate) answers: &'a dyn Fn(&Path) -> bool,
    /// Whether to do what takes long, and to wait for as long as half a minute to be certain that whoever
    /// has the lock is there or has gone. A launch doesn't, because its window can't show anything until
    /// it is over: it is told [`VaultFaultCode::PuttingRight`], and the window then asks again.
    pub(crate) patient: bool,
}

/// Put right what a change to the vault left when it stopped, before any store is opened. What comes back
/// is what the person should be told about it.
///
/// It refuses, as [`VaultFaultCode::HalfChanged`], when it can't: then nothing has been lost, PM starts
/// locked, and it is asked again by Try again (which is `patient`, see [`Asking`]) and by the next launch.
pub fn recover(app: &AppHandle, patient: bool) -> Result<Option<String>> {
    let data_dir = paths::data_dir(app)?;
    let last_run = std::fs::read_to_string(data_dir.join(crate::lock_session::LAST_RUN_FILENAME));
    recover_in(
        &data_dir,
        &Asking {
            now_at: &|| Ok(resolve(app)?.vault_root),
            look: &with_the_kept_keys,
            // Not by the account's name, which another computer can have as well.
            may_look: &|left| last_run.as_ref().is_ok_and(|run| *run == left.instance_id),
            answers: match patient {
                true => &answers::gives_one,
                false => &answers::gives_one_at_once,
            },
            patient,
        },
    )
}

fn with_the_kept_keys(root: &Path, look: Look, other: Option<&Path>) -> Verdict {
    match whole::keys_kept_here(root) {
        Ok(keys) => whole::check(root, &keys, look, other),
        Err(e) => Verdict::Unsure(e.to_string()),
    }
}

/// [`recover`], asked for by somebody who has typed the vault's passphrase: it is tried in place of the
/// key this account has, and a lock that another account left is looked into as well.
pub(crate) fn recover_with(app: &AppHandle, passphrase: &str) -> Result<Option<String>> {
    recover_in(
        &paths::data_dir(app)?,
        &Asking {
            now_at: &|| Ok(resolve(app)?.vault_root),
            look: &|root, look, other| match load_meta(root) {
                Ok(Some(meta)) if meta.key_mode == KeyMode::Passphrase => {
                    match super::derive_master_from_passphrase(&meta, passphrase) {
                        Ok(master) => {
                            whole::check(root, &[super::db_key_hex(&master)], look, other)
                        }
                        Err(e) => Verdict::Unsure(e.to_string()),
                    }
                }
                _ => with_the_kept_keys(root, look, other),
            },
            may_look: &|_| true,
            answers: &answers::gives_one,
            patient: true,
        },
    )
}

pub(crate) fn recover_in(data_dir: &Path, ask: &Asking) -> Result<Option<String>> {
    use VaultFaultCode::{HalfChanged, PuttingRight};
    // A vault that was making room for a new one is looked for in its place by everything below.
    let left = kept::take_back(data_dir)?;
    let done = recover_now(data_dir, ask);
    done.map(|told| match (left, told) {
        (Some(left), Some(told)) => Some(format!("{left} {told}")),
        (left, told) => left.or(told),
    })
    .map_err(|e| match e {
        Error::Vault(fault) if matches!(fault.code, HalfChanged | PuttingRight) => {
            Error::Vault(fault)
        }
        e => half_changed(
            data_dir,
            format!(
                "A change to your vault didn't finish, and PM couldn't put things right ({}). Nothing is \
                 lost: PM still has everything it needs for it. Try again, and if it goes on, restart \
                 your computer or make some room on the disk first.",
                e.to_string().trim_end_matches('.')
            ),
        ),
    })
}

pub(super) fn half_changed(at: &Path, message: String) -> Error {
    fault(VaultFaultCode::HalfChanged, at, message)
}

fn fault(code: VaultFaultCode, at: &Path, message: String) -> Error {
    Error::Vault(VaultFault {
        code,
        op: "put the vault right".into(),
        path: Some(at.display().to_string()),
        message,
    })
}

/// What a launch says instead of doing what takes long.
fn once_there_is_a_window(at: &Path) -> Error {
    fault(
        VaultFaultCode::PuttingRight,
        at,
        "A change to your vault didn't finish, and PM is putting that right.".into(),
    )
}

fn wait_for_them(root: &Path) -> Error {
    let holder = lock::read_lock(root).ok().flatten();
    let holder = holder.and_then(|lock| lock.account());
    let holder = holder.unwrap_or("Another account".into());
    half_changed(
        root,
        format!(
            "A change you were making to this shared vault didn't finish, and PM has to put the vault back \
             as it was before you can use it. {holder} has it open right now, so PM hasn't touched it. \
             Close PM in that account, then try again."
        ),
    )
}

/// Why a look at the vault didn't settle it, for the person, and whether the passphrase could.
fn and_why(root: &Path, verdict: Verdict) -> (String, &'static str) {
    let meta = load_meta(root).ok().flatten();
    let asks = meta.is_some_and(|meta| meta.key_mode == KeyMode::Passphrase);
    let hint = match verdict {
        Verdict::Unsure(_) if asks => " If you have its passphrase, type it below.",
        _ => "",
    };
    let why = match verdict {
        Verdict::Whole => "everything in it opens".into(),
        Verdict::Shut => "its database is missing or doesn't open".into(),
        Verdict::Mixed(why) | Verdict::Unsure(why) => why.trim_end_matches('.').to_owned(),
    };
    (why, hint)
}

const UNDONE: &str = "Your last change to the vault didn't finish, so PM has kept the vault as it was \
                      before it. If you were changing the passphrase, the old one is still the one to use.";
const DONE: &str =
    "PM stopped just as it was finishing your last change to the vault. The change was made, \
                    so if you set a new passphrase, that is the one to use now.";
const WHOLE: &str =
    "Your last change to the vault was interrupted. PM has looked through the whole vault, \
                     and everything in it is there and opens.";

/// [`WHOLE`], which passphrase that is, and where the backup went.
fn it_is_whole(data_dir: &Path, root: &Path) -> Result<String> {
    let mut told = WHOLE.to_owned();
    match (load_meta(root), load_meta(&backup_dir(data_dir))) {
        (Ok(Some(now)), Ok(Some(then))) if now == then => {
            told += " If you were changing the passphrase, the old one is still the one to use.";
        }
        (Ok(Some(_)), Ok(Some(_))) => {
            told += " If you set a new passphrase, that is the one to use now.";
        }
        _ => {}
    }
    if let Some(aside) = kept::set_aside(data_dir)? {
        told += &format!(
            " The copy it made before that change is in {}. PM won't delete it by itself. Once you are sure \
             that nothing is missing, you can, in Settings → Storage.",
            aside.display()
        );
    }
    Ok(told)
}

fn recover_now(data_dir: &Path, ask: &Asking) -> Result<Option<String>> {
    let backup = backup_dir(data_dir);
    let mut journal = match read_journal(data_dir) {
        Ok(Some(journal)) => journal,
        Err(Error::Io(e)) => return Err(e.into()),
        none if !backup.exists() => {
            if none.is_err() {
                clear_journal(data_dir)?;
            }
            look_into_a_left_mark(data_dir, ask)?;
            return Ok(None);
        }
        // One that was cut short: older builds didn't flush it. It named the backup.
        Err(_) => stand_in((ask.now_at)()?, Some(backup.clone())),
        Ok(None) => match (ask.now_at)() {
            Ok(root) => stand_in(root, None),
            // Whatever keeps the folder from being found is for the opening of the vault to say.
            Err(_) => return Ok(None),
        },
    };
    let now = match journal.stage {
        MigrationStage::Relocating => Some((ask.now_at)()?),
        _ => None,
    };
    let silent = who_is_silent(data_dir, &journal, ask);
    let found = look(data_dir, &journal, now.as_deref(), silent, ask.patient);
    let root = journal.from_root.clone();
    let mut next = what_to_do(&found);
    if !ask.patient && !next.is_quick() {
        return Err(once_there_is_a_window(&root));
    }
    if matches!(next, Do::AskTheStore | Do::AskTheVault) {
        next = ask_first(data_dir, ask, &found, &mut journal, next)?;
    }
    let mut told = None;
    match next {
        Do::Later => {
            // The move is done, and only its old place is out of reach.
            let in_use = found.says == Says::Moved
                && (found.silent == Some(Place::Old) || found.arrived && found.away);
            // The vault is in use at the new place for as long as that lasts. The marker would have it taken
            // for a copy that was never finished.
            if let (true, Some(target)) = (in_use, &journal.target_location) {
                let _ = std::fs::remove_file(target.join(VAULT_MARKER));
            }
            look_into_a_left_mark(data_dir, ask)?;
            if !in_use || journal.told_of_old_place {
                return Ok(None);
            }
            journal.told_of_old_place = true;
            // If it can't be written the vault opens all the same, and the next launch says it again.
            let _ = write_journal(data_dir, &journal);
            return Ok(Some(format!(
                "Your vault has been moved. The folder it was in before, {}, is on a drive that doesn't \
                 answer right now, so the old copy is still there. PM clears it when it starts with that \
                 drive connected.",
                root.display()
            )));
        }
        Do::FreeOldPlace => {
            if let (Some(us), Lock::OurWord | Lock::Ours) = (&journal.instance, found.lock) {
                lock::release(&root, us)?;
            }
            look_into_a_left_mark(data_dir, ask)?;
            return Ok(None);
        }
        Do::WaitForTheVault => {
            return Err(half_changed(
                &root,
                format!(
                    "A change you were making to your vault didn't finish, and PM has to put the vault \
                     back as it was before you can use it. But the vault isn't at {} right now. If that is \
                     on another drive or a shared folder, connect it, then try again. Until then PM keeps \
                     the copy it made before the change, in {}.",
                    root.display(),
                    backup.display()
                ),
            ))
        }
        Do::WaitForThem => return Err(wait_for_them(&root)),
        Do::PutBack => {
            keep_the_others_out(data_dir, &found, &mut journal)?;
            restore_vault_from_backup(&backup, &root)?;
            // The vault is as it was before the first stage, for whoever reads the journal next.
            journal.stage = MigrationStage::Rekeying;
            told = Some(UNDONE.to_owned());
        }
        Do::ClearOldPlace => delete_vault_artifacts(&root),
        Do::DropCopy => {
            if let Some(target) = &journal.target_location {
                discard_partial_target(target, journal.about.as_ref().map(|a| a.vault_id.as_str()));
                // The lock the move had taken there, and the folder if that is all that was left in it.
                if let Some(us) = &journal.instance {
                    let _ = lock::release(target, us);
                    let _ = std::fs::remove_dir(target);
                }
            }
        }
        Do::AskTheVault => told = Some(it_is_whole(data_dir, &root)?),
        // With the backup gone the vault has been opened since, and the person has seen how it ended.
        Do::Tidy | Do::AskTheStore if found.backup != Backup::Gone => {
            let done = found.done || journal.stage == MigrationStage::Finalizing;
            told = Some(if done { DONE } else { UNDONE }.to_owned());
        }
        Do::Tidy | Do::AskTheStore => {}
    }
    let left_there = found.says == Says::Moved && found.there && found.overdue && next == Do::Tidy;
    // Whichever launch it was that put it there: one can be cut short once the vault is whole again.
    let told = match found.silent {
        Some(Place::Old) => told,
        _ => told.map(|told| told + &kept::what_was_there(&root, &journal.started_at)),
    };
    if matches!(read_journal(data_dir), Ok(None)) {
        // Nobody knows what the backup is of a change that ended how, so there is nothing to tell.
        look_into_a_left_mark(data_dir, ask)?;
        return Ok(None);
    }
    if found.says == Says::Moved {
        // Committed to its new place; drop any leftover in-flight marker from the live vault.
        if let Some(target) = &journal.target_location {
            let _ = std::fs::remove_file(target.join(VAULT_MARKER));
        }
    }
    if journal.backup_dir.take().is_some() {
        write_journal(data_dir, &journal)?;
    }
    let whole = match &journal.instance {
        Some(us) if next == Do::PutBack || matches!(found.lock, Lock::OurWord | Lock::Ours) => {
            lock::release(&root, us)
        }
        _ => Ok(()),
    };
    tidy_up(data_dir, whole)?;
    if left_there {
        return Ok(Some(format!(
            "The folder your vault was in before you moved it, {}, still has a copy of the vault. PM couldn't \
             reach it for a while, so it leaves that copy to you: delete the folder if you don't need it.",
            root.display()
        )));
    }
    Ok(told.filter(|_| journal.stage != MigrationStage::Relocating))
}

/// Nobody opens a shared vault while a backup is being put back over it. If our word has gone from its lock
/// file since, the lock is taken like any other, and says it again.
fn keep_the_others_out(
    data_dir: &Path,
    found: &Found,
    journal: &mut MigrationJournal,
) -> Result<()> {
    if found.private || found.lock == Lock::OurWord {
        return Ok(());
    }
    let root = journal.from_root.clone();
    let us = match &journal.instance {
        Some(us) => us.clone(),
        None => {
            // Known to the next launch before the lock says anything in that name.
            let us = lock::new_instance_id();
            journal.instance = Some(us.clone());
            write_journal(data_dir, journal)?;
            us
        }
    };
    let gone = match lock::standing_for_sure(&root, &us)? {
        lock::Standing::HeldByLive(_) => return Err(wait_for_them(&root)),
        lock::Standing::HeldByStale(gone) => Some(gone),
        lock::Standing::Owned => lock::read_lock(&root)?,
        lock::Standing::Free => None,
    };
    let me = lock::Me {
        instance_id: us,
        profile: crate::lock_session::os_profile(),
        last_run: None,
    };
    let Some(mut ours) = lock::take(&root, &me, gone.as_ref())? else {
        return Err(wait_for_them(&root));
    };
    ours.half_changed = true;
    match lock::refresh(&root, &mut ours)? {
        lock::RefreshOutcome::Refreshed => Ok(()),
        lock::RefreshOutcome::LostOwnership(_) => Err(wait_for_them(&root)),
    }
}

/// [`Do::AskTheStore`] and [`Do::AskTheVault`]: look at the vault, and say what to do then. A backup that
/// is to be put back is looked through first: it has to be whole, and to open with the same key.
fn ask_first(
    data_dir: &Path,
    ask: &Asking,
    found: &Found,
    journal: &mut MigrationJournal,
    next: Do,
) -> Result<Do> {
    let (root, backup) = (journal.from_root.clone(), backup_dir(data_dir));
    let how = match next {
        Do::AskTheStore => Look::Store,
        _ => Look::Everything,
    };
    let copy = (found.backup != Backup::Gone).then_some(backup.as_path());
    let verdict = (ask.look)(&root, how, copy);
    // What a rollback that was cut off left of it, and nobody has added to.
    let was_begun = root.join(whole::BEING_PUT_BACK).exists();
    let remains =
        was_begun && ask.patient && verdict != Verdict::Whole && kept::has_all_of(&backup, &root);
    let may_put_back = match (&verdict, next) {
        (Verdict::Whole, _) => return Ok(next),
        (Verdict::Shut, _) => true,
        // It isn't that. The backup stays until the vault has been opened, and what is missing is found
        // out then. Not when it says that it was being put back.
        (_, Do::AskTheStore) if !was_begun => return Ok(next),
        (Verdict::Mixed(_), _) => found.is_untouched() || remains,
        (Verdict::Unsure(_), _) => false,
    };
    if !ask.patient {
        return Err(once_there_is_a_window(&root));
    }
    // Only over the settings it was made under, or none: with others the key has been changed since.
    let same = match (load_meta(&root), load_meta(&backup)) {
        (Ok(Some(now)), Ok(Some(then))) => now == then,
        (Ok(None), Ok(Some(_))) => true,
        _ => false,
    };
    if may_put_back
        && same
        && found.backup != Backup::Damaged
        && (ask.look)(&backup, Look::Everything, Some(&root)) == Verdict::Whole
    {
        if found.lock == Lock::Live {
            return Err(wait_for_them(&root));
        }
        // Somebody can have worked in it all the same, before its store broke or with a PM that asked
        // nobody, and written what the backup doesn't have. Before the journal names the backup: that is
        // taken to mean that there is nothing here to lose. The remains of a rollback make no folder each
        // time it is tried again: the disk can be full.
        if !remains {
            if !meta_path(&root).exists() {
                super::write_atomic(&meta_path(&root), &std::fs::read(meta_path(&backup))?)?;
            }
            kept::set_vault_aside(&root)?;
        }
        // Named from here, whatever the journal said, so that it is gone on with if this is cut short.
        journal.backup_dir = Some(backup.clone());
        write_journal(data_dir, journal)?;
        return Ok(Do::PutBack);
    }
    let (why, hint) = and_why(&root, verdict);
    let copy = match copy {
        Some(copy) => format!("The copy from before the change is in {}.", copy.display()),
        None => kept::where_it_went(data_dir),
    };
    Err(half_changed(
        &root,
        format!(
            "A change you were making to your vault didn't finish, and PM can't be sure what state it left \
             the vault in ({why}). So PM hasn't touched it. {copy}{hint}"
        ),
    ))
}

/// What stands in for a journal that is lost, over a backup that is there. The vault is this profile's own,
/// and everything else is as unknown as with an older build's.
fn stand_in(now_at: PathBuf, backup_dir: Option<PathBuf>) -> MigrationJournal {
    MigrationJournal {
        stage: MigrationStage::Rekeying,
        started_at: String::new(),
        from_root: now_at,
        backup_dir,
        target_location: None,
        instance: None,
        about: None,
        told_of_old_place: false,
    }
}

fn id_of(root: &Path) -> Option<String> {
    load_meta(root).ok().flatten().map(|meta| meta.vault_id)
}

/// How long after a move PM still clears its old place by itself, if it had to wait for that.
const CLEARED_WITHIN: chrono::Duration = chrono::Duration::days(7);

fn started_within(limit: chrono::Duration, started_at: &str) -> bool {
    chrono::DateTime::parse_from_rfc3339(started_at)
        .is_ok_and(|at| chrono::Utc::now().signed_duration_since(at).abs() < limit)
}

/// Where a move was going. A change in place knows as well where the vault is to go after it, and has nothing
/// to do with that place.
fn new_place(journal: &MigrationJournal) -> Option<&Path> {
    let is_a_move = journal.stage == MigrationStage::Relocating;
    journal.target_location.as_deref().filter(|_| is_a_move)
}

/// Which place of the change gives no answer. The new one isn't asked when the old one doesn't: nothing can be
/// done then anyway.
fn who_is_silent(data_dir: &Path, journal: &MigrationJournal, ask: &Asking) -> Option<Place> {
    let in_use = answers::root_elsewhere(data_dir);
    let is_silent = |at: &Path| {
        !at.starts_with(data_dir) && in_use.as_deref() != Some(at) && !(ask.answers)(at)
    };
    if is_silent(&journal.from_root) {
        return Some(Place::Old);
    }
    new_place(journal)
        .is_some_and(is_silent)
        .then_some(Place::New)
}

/// `now` is where this profile's vault is, for a move. Nothing here touches the place that is `silent`.
fn look(
    data_dir: &Path,
    journal: &MigrationJournal,
    now: Option<&Path>,
    silent: Option<Place>,
    patient: bool,
) -> Found {
    let root = &journal.from_root;
    let backup = backup_dir(data_dir);
    let target = new_place(journal);
    let older = journal.about.is_none();
    let id = match &journal.about {
        Some(about) => Some(about.vault_id.clone()),
        None => id_of(&backup),
    };
    let has_store = whole::has_store;
    let is_at =
        |root: &Path| id_of(root).is_some_and(|found| id.as_ref().is_none_or(|id| *id == found));
    // Compared with `same_dir`, not `==`: this decides whether to DELETE the source vault. It looks at both, so
    // not when one is silent, and then nothing is deleted.
    let is_same = |now: &Path, target: &Path| match silent {
        Some(_) => now == target,
        None => same_dir(now, target),
    };
    let says = match (now.zip(target), &journal.backup_dir) {
        (Some((now, target)), _) if is_same(now, target) => Says::Moved,
        (Some(_), _) => Says::NotMoved,
        (None, Some(_)) if journal.stage != MigrationStage::Relocating => Says::Owed,
        _ => Says::Whole,
    };
    let shared = journal.about.as_ref().map(|about| about.shared);
    let copy = match kept::is_complete(&backup) {
        _ if !backup.exists() => Backup::Gone,
        Some(true) => Backup::Complete,
        Some(false) => Backup::Damaged,
        None => Backup::Unproven,
    };
    if silent == Some(Place::Old) {
        return Found {
            says,
            silent,
            shared,
            there: false,
            away: false,
            overdue: false,
            done: false,
            has_store: false,
            backup: copy,
            lock: Lock::Nobody,
            arrived: false,
            taken: false,
            private: false,
        };
    }
    let target = target.filter(|_| silent.is_none());
    let settings = load_meta(root);
    Found {
        says,
        silent,
        shared,
        there: is_at(root)
            // Only a rollback can find the settings gone: an older build cleared them away first, and
            // brought the store back before them. In between its lock file can be all there is.
            || says == Says::Owed
                && !matches!(settings, Ok(Some(_)))
                && (root.starts_with(data_dir)
                    || older
                        && (root.join(DB_FILENAME).exists()
                            || !matches!(lock::read_lock(root), Ok(None)))),
        away: !root.exists(),
        overdue: journal.told_of_old_place && !started_within(CLEARED_WITHIN, &journal.started_at),
        // They are written when everything else has been, and a rollback clears the store before them.
        done: journal.stage == MigrationStage::Finalizing
            && has_store(root)
            && matches!((&settings, load_meta(&backup)), (Ok(Some(now)), Ok(Some(then))) if *now != then),
        has_store: has_store(root),
        backup: copy,
        lock: who_has(root, journal.instance.as_deref(), patient),
        arrived: target.is_some_and(|target| is_at(target) && has_store(target)),
        taken: target.is_some_and(|target| match lock::read_lock(target) {
            // A move takes the lock there before it copies a vault that others can open, and lets go of it only
            // once the copy is in use or gone. So somebody has opened this one since, and has closed it again.
            Ok(None) => !older && kept::has_a_passphrase(target),
            Ok(Some(lock)) => journal.instance.as_deref() != Some(lock.instance_id.as_str()),
            Err(_) => true,
        }),
        private: root.starts_with(data_dir)
            || matches!(&settings, Ok(Some(meta)) if meta.key_mode == KeyMode::Device),
    }
}

/// The lock file at `root`, as the run of PM named `us` left it. One look can't tell a holder that has gone
/// from one that is there, so until it is certain somebody else's counts as theirs.
fn who_has(root: &Path, us: Option<&str>, patient: bool) -> Lock {
    let ours = match lock::read_lock(root) {
        Err(_) => return Lock::Unreadable,
        Ok(lock) => lock.filter(|lock| us == Some(lock.instance_id.as_str())),
    };
    if let Some(lock) = ours {
        return if lock.half_changed {
            Lock::OurWord
        } else {
            Lock::Ours
        };
    }
    let look = if patient {
        lock::standing_for_sure
    } else {
        lock::standing
    };
    // Without a name of ours no lock is ours, one that names nobody included.
    match look(root, us.unwrap_or("a launch")) {
        Err(_) => Lock::Unreadable,
        Ok(lock::Standing::Free) => Lock::Nobody,
        Ok(lock::Standing::HeldByStale(_)) => Lock::Stale,
        Ok(_) => Lock::Live,
    }
}

/// A lock that says "half-changed" over this profile's vault, with no journal here to say what to do: the PM
/// that was changing it is another account's, or its journal is gone. If nobody has been heard of for long
/// and the vault is whole, the change it speaks of is over, and the lock goes.
fn look_into_a_left_mark(data_dir: &Path, ask: &Asking) -> Result<()> {
    // Whatever keeps the folder from being found is for the opening of the vault to say.
    let Ok(root) = (ask.now_at)() else {
        return Ok(());
    };
    let left = match lock::read_lock(&root) {
        Ok(Some(lock)) if lock.half_changed => lock,
        _ => return Ok(()),
    };
    if !(ask.may_look)(&left) {
        return Ok(());
    }
    let minutes = lock::LONG_SILENT_SECS / 60;
    if lock::silent_secs(&root, Some(&left)) < lock::LONG_SILENT_SECS {
        return Err(half_changed(
            &root,
            format!(
                "A change to this vault was under way less than {minutes} minutes ago, so PM is leaving it \
                 alone for now. Try again in {minutes} minutes."
            ),
        ));
    }
    if !ask.patient {
        return Err(once_there_is_a_window(&root));
    }
    // That was by two clocks, which may be far apart. Whoever is at work shows it.
    if lock::is_being_written(&root)? {
        return Err(half_changed(
            &root,
            "PM in another account is changing this vault right now, so nothing was changed. Try again \
             when it has finished."
                .into(),
        ));
    }
    let verdict = (ask.look)(&root, Look::Everything, None);
    if verdict == Verdict::Whole {
        return lock::take_away(&root, Some(&left));
    }
    let (why, hint) = and_why(&root, verdict);
    // If this account left the vault that way, there is nobody to wait for.
    let otherwise = id_of(&root).and_then(|id| kept::copies_to_join(data_dir, &id));
    let otherwise = otherwise.unwrap_or(
        "Otherwise it needs PM to be opened in the account that was changing it, or a backup."
            .into(),
    );
    Err(half_changed(
        &root,
        format!(
            "PM looked at this vault and can't tell that it is whole ({why}), so nothing was changed.{hint} \
             {otherwise}"
        ),
    ))
}

/// Before this account joins the vault at `root`, or goes back to it: a lock that says "half-changed" can have
/// been left there for good, by this account as well ([`kept::give_up`]). The vault is looked through with the
/// passphrase, and the lock's word goes if it is whole.
pub(crate) fn look_before_joining(
    data_dir: &Path,
    root: &Path,
    meta: &VaultMeta,
    passphrase: &str,
) -> Result<()> {
    if !matches!(lock::read_lock(root), Ok(Some(lock)) if lock.half_changed) {
        return Ok(());
    }
    // A wrong passphrase is that, and nothing about the vault.
    let master = super::check_passphrase(meta, passphrase)?;
    let key = super::db_key_hex(&master);
    look_into_a_left_mark(
        data_dir,
        &Asking {
            now_at: &|| Ok(root.to_path_buf()),
            look: &|root, look, other| whole::check(root, &[key.expose().into()], look, other),
            may_look: &|_| true,
            answers: &answers::gives_one,
            patient: true,
        },
    )
}

#[cfg(test)]
mod tests;
