// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The one vault migration routine (spec §6). Every mode change — make shareable,
//! make private, change passphrase, move location — is expressed as a [`MigrationPlan`]
//! and run by a single ordered, crash-aware routine. That gives one place to enforce
//! the "shared ⇒ encrypted at rest" invariant and to sequence the one genuinely
//! dangerous step (the non-transactional `PRAGMA rekey`) behind a recovery journal.
//!
//! The order is: checkpoint the WAL, take a full pre-migration backup, rekey in place,
//! convert the Markdown, then (optionally) relocate — flipping the metadata, pointer,
//! and keychain last. [`recover`] repairs an interruption on the next launch: it rolls
//! the in-place phase back to its backup, or lets the pointer decide whether a partial
//! move should be finished or discarded. The vault's *identity* is never half-written,
//! so a crash always leaves a vault that can be put right. What each write here means to
//! that launch is written down in [`super::recover`]: change neither without the other.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

// The on-disk components of a vault within its root (the ones a move must carry): the encrypted DB
// and the Markdown subfolder, plus the metadata file. All three names come from `vault/mod.rs`,
// which owns the layout rule — this module used to declare its own private copies of the first two,
// so a rename here and a rename in `resolve_layout` could silently disagree. Lock/journal files are
// per-profile or ephemeral and are not moved.
use super::lock_box::{BoxKey, LockBox, RecoveryCode};
pub(crate) use super::recover::{recover, recover_with};
use super::{
    access, advert, clean_up, held, kdf, kept, load_meta, lock, master_from_db_key_hex, meta_path,
    pointer, prepare_shareable, resolve, store_meta, whole, KeyMode, MarkdownCipher,
    MarkdownEncryption, MarkdownPolicy, OwnerOnRekey, VaultMeta, DB_FILENAME, MARKDOWN_DIRNAME,
};
use crate::error::{io_at, Error, Result};
use crate::secret::Secret;
use crate::{closing, db, ingest, paths, secrets, AppState, IndexClaim, IndexHolder, VaultRuntime};

/// A requested vault transition. The four spec transitions are all expressed as plans:
/// make shareable (Device to Passphrase, encrypt), make private (Passphrase to Device,
/// decrypt), change passphrase (new passphrase), and move (location only). One plan can
/// combine changes, e.g. make shareable and relocate at once.
#[derive(Clone)]
pub struct MigrationPlan {
    pub target_key_mode: KeyMode,
    /// Required (non-empty) when the target is Passphrase; ignored for Device. Held in a `Zeroizing`
    /// so the passphrase plaintext is wiped from memory when the plan drops (I-03).
    pub new_passphrase: Option<zeroize::Zeroizing<String>>,
    pub target_markdown: MarkdownEncryption,
    /// New vault root, or `None` to stay in place.
    pub target_location: Option<PathBuf>,
    /// What this transition does to the vault's recorded owner. Every caller states it, and only a
    /// confirmed takeover says anything but [`OwnerOnRekey::Keep`] — see [`prepare_shareable`].
    /// Read ONLY on the new-passphrase path; a move / make-private / no-re-key plan reaches
    /// [`private_meta`] or clones the old meta, both of which decide ownership for themselves.
    pub owner: OwnerOnRekey,
    /// Write the store anew with only what there still is, and under another key even where the vault keeps
    /// its mode: a private vault gets a new random one ([`super::clean_up`]).
    pub clean_up: bool,
    /// Lock the key of a private vault away under a password of PM's own from here on, with `clean_up`: the key
    /// it had is in the keychain. `None` leaves that as it is.
    pub new_lock: Option<NewLock>,
}

/// See [`MigrationPlan::new_lock`].
#[derive(Clone)]
pub struct NewLock {
    pub password: zeroize::Zeroizing<String>,
    pub code: RecoveryCode,
    pub params: kdf::KdfParams,
}

// Manual Debug (I-03): redact the passphrase so it can never leak into a log line, while keeping the
// rest of the plan inspectable. The derived Debug this replaces would have printed the secret in full.
impl std::fmt::Debug for MigrationPlan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MigrationPlan")
            .field("target_key_mode", &self.target_key_mode)
            .field(
                "new_passphrase",
                &self.new_passphrase.as_ref().map(|_| "<redacted>"),
            )
            .field("target_markdown", &self.target_markdown)
            .field("target_location", &self.target_location)
            .field("owner", &self.owner)
            .field("clean_up", &self.clean_up)
            .field("new_lock", &self.new_lock.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

impl MigrationPlan {
    /// Enforce the security invariant *before* any destructive step runs (spec §3): a
    /// shareable (passphrase) vault MUST encrypt its Markdown at rest — once it can be
    /// opened from another account, folder isolation no longer protects the notes.
    ///
    /// Passphrase *presence* is checked later, in the orchestration, which knows the
    /// current mode — so a move of an already-shareable vault (which keeps its existing
    /// key and needs no new passphrase) is allowed.
    pub fn validate(&self) -> Result<()> {
        if self.target_key_mode == KeyMode::Passphrase
            && self.target_markdown != MarkdownEncryption::XChaCha20Poly1305
        {
            return Err(Error::Other(
                "a shareable vault must encrypt its Markdown at rest".into(),
            ));
        }
        if self.new_lock.is_some() && !(self.clean_up && self.target_key_mode == KeyMode::Device) {
            return Err(Error::Other(
                "only a private vault can be closed with a password, and only under a new key"
                    .into(),
            ));
        }
        Ok(())
    }
}

// --- recovery journal -------------------------------------------------------------

/// Filename of the migration journal. It lives in the per-profile **data dir** (next to the
/// pointer), NOT inside the vault, so boot can always find it even while a migration is
/// relocating the vault — an interrupted migration is detected (and repaired) on the next launch.
pub const JOURNAL_FILENAME: &str = "vault.migration.json";

/// Folder under the data dir holding the full, DECRYPTABLE pre-migration backup (DB snapshot +
/// Markdown + meta) taken before the destructive in-place rekey — the rollback point. It goes once the
/// vault has been opened and has everything ([`kept::settle`]), or with a data wipe (`wipe.rs`).
pub const MIGRATION_BACKUP_DIR: &str = "vault-migration-backup";

/// The pre-migration backup folder for a given profile data dir. One expression, reused by the
/// migration itself and by the wipe that must clear it (B1-4).
pub fn backup_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(MIGRATION_BACKUP_DIR)
}

/// The ordered stages of a migration. The journal records the stage currently in
/// progress; the metadata/pointer/keychain are flipped only after `Finalizing`, so a
/// crash before that leaves the *old* vault identity intact and openable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MigrationStage {
    /// The destructive in-place `PRAGMA rekey` — the one unrecoverable spot, which is
    /// why a full backup is taken first (`backup_dir`).
    Rekeying,
    /// Re-encrypting / decrypting the Markdown to match the new policy.
    Markdown,
    /// Copying the vault to a new location (copy-verify-delete).
    Relocating,
    /// Writing the new metadata + pointer + keychain entry; the point of no return.
    Finalizing,
}

/// On-disk record of an in-flight migration. Lives in the per-profile data dir (next to
/// the pointer), not inside the vault, so boot can always find it even when the
/// migration is relocating the vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MigrationJournal {
    pub stage: MigrationStage,
    pub started_at: String,
    /// The pre-migration vault root — where a full backup is restored to on rollback.
    pub from_root: PathBuf,
    /// A complete pre-migration backup (DB snapshot + Markdown + meta), to be put back over the vault.
    /// This is the one thing that says a rollback is owed: it is named after the backup is on disk and
    /// the lock file says that the vault is half-changed, and it is dropped the moment the vault is
    /// whole again, before anything of the backup is deleted.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub backup_dir: Option<PathBuf>,
    /// The destination root, when the migration also relocates the vault.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub target_location: Option<PathBuf>,
    /// The run of PM that wrote this, as the lock file of a shared vault names it: how the next launch
    /// knows its own old lock from somebody else's ([`recover`]).
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub instance: Option<String>,
    /// What else that launch goes by. A journal from an older build has none of it, and names its backup
    /// from before the first change until after the backup is deleted.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub about: Option<JournalAbout>,
}

/// See [`MigrationJournal::about`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JournalAbout {
    /// The vault's own id, to know it by at `from_root`: a drive that isn't there leaves an empty folder,
    /// or somebody else's.
    pub vault_id: String,
    /// Whether the vault had a lock file, that is, whether another account could open it. The change then
    /// says so in the lock ([`lock::LockFile::half_changed`]) for as long as its backup is named.
    pub shared: bool,
}

fn journal_path(data_dir: &Path) -> PathBuf {
    data_dir.join(JOURNAL_FILENAME)
}

/// Read the migration journal if one is present (a migration was interrupted).
pub fn read_journal(data_dir: &Path) -> Result<Option<MigrationJournal>> {
    match std::fs::read(journal_path(data_dir)) {
        Ok(bytes) => {
            let journal = serde_json::from_slice(&bytes)
                .map_err(|e| Error::Other(format!("{JOURNAL_FILENAME} is unreadable: {e}")))?;
            Ok(Some(journal))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Write the migration journal atomically and flush it to disk ([`super::write_atomic`]), so it can
/// never be observed half-written and is there after a power cut in whatever it announces.
pub fn write_journal(data_dir: &Path, journal: &MigrationJournal) -> Result<()> {
    let path = journal_path(data_dir);
    let named = || io_at("note what is being changed", &path);
    std::fs::create_dir_all(data_dir).map_err(named())?;
    let json = serde_json::to_vec_pretty(journal)
        .map_err(|e| Error::Other(format!("could not encode {JOURNAL_FILENAME}: {e}")))?;
    super::write_atomic(&path, &json).map_err(named())?;
    // `write_atomic` flushes the folder for the file's new name, which Windows has no way to do. There a
    // flush of the file under that name takes it along. Without it the change to the vault, which can be
    // on another drive, could outlive what the journal says about it.
    #[cfg(windows)]
    std::fs::File::options()
        .write(true)
        .open(&path)
        .and_then(|file| file.sync_all())
        .map_err(named())?;
    Ok(())
}

/// Remove the journal once a migration finishes (or after a successful repair). Flushed too: a power cut
/// that brought it back, with its backup, would undo a change the person was told is done.
pub fn clear_journal(data_dir: &Path) -> Result<()> {
    match std::fs::remove_file(journal_path(data_dir)) {
        Ok(()) => {
            #[cfg(unix)]
            let _ = super::sync_folder(data_dir);
            super::a_moment();
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

// --- copy-verify-delete primitives ------------------------------------------------

/// Copy one file, then check the destination ended up the same length as the source — a
/// cheap integrity check that the copy completed. Parent directories are created.
fn copy_file_verified(src: &Path, dst: &Path) -> Result<()> {
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(io_at("make a folder", parent))?;
    }
    // A crash, a full disk: some of the file is there.
    #[cfg(test)]
    if super::a_test_is_looking() {
        let bytes = std::fs::read(src)?;
        std::fs::write(dst, &bytes[..bytes.len() / 2])?;
        super::a_moment();
    }
    std::fs::copy(src, dst).map_err(|e| match std::fs::File::open(src) {
        Err(unreadable) => io_at("read a file of the vault", src)(unreadable),
        Ok(_) => io_at("write a copy of a vault file", dst)(e),
    })?;
    let length = |path: &Path| {
        let found = std::fs::metadata(path).map_err(io_at("check a copy of a vault file", path));
        found.map(|found| found.len())
    };
    let (src_len, dst_len) = (length(src)?, length(dst)?);
    if src_len != dst_len {
        return Err(Error::Other(format!(
            "copy verification failed for {} ({src_len} vs {dst_len} bytes)",
            src.display()
        )));
    }
    Ok(())
}

/// Recursively copy `src` into `dst`, verifying each file's length (see
/// [`copy_file_verified`]). A missing source directory is treated as empty. Shared with the
/// backup restore path as the cross-volume fallback when a staging rename can't apply.
pub(crate) fn copy_tree_verified(src: &Path, dst: &Path) -> Result<()> {
    std::fs::create_dir_all(dst).map_err(io_at("make a folder", dst))?;
    if !src.exists() {
        return Ok(());
    }
    for entry in std::fs::read_dir(src).map_err(io_at("look into a folder", src))? {
        let entry = entry.map_err(io_at("look into a folder", src))?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        if path.is_dir() {
            copy_tree_verified(&path, &target)?;
        } else {
            copy_file_verified(&path, &target)?;
        }
    }
    Ok(())
}

/// Every non-DB, non-Markdown file that belongs to a vault root, as one list so the copy and
/// the delete below can never drift apart again — the drift this list exists to prevent left
/// `entities.pmrules` and `index-only.pmindex` behind at the old root on every move, while the
/// backup packer and the wipe both correctly treated them as vault members. Both are encrypted
/// sidecars whose AAD binds the vault id and stem, not the path, so they survive a relocation.
///
/// `pub(crate)` because the user-facing teardown ([`crate::wipe`]) is a fourth caller and was
/// keeping its own copy of the list — which is exactly the drift this list exists to prevent.
pub(crate) fn vault_sidecar_files(root: &Path) -> Vec<PathBuf> {
    vec![
        meta_path(root),
        // The linked-accounts sidecar travels with the vault so a link made before a move
        // survives it (the move's ACL lockdown re-applies these principals).
        root.join(access::ACCESS_FILENAME),
        // The portable entity rules and the index-only manifest are vault members (they are
        // packed into a .pmbackup and removed by the wipe). Leaving them at the old root
        // stranded ciphertext an ex-joiner could still read — and they are the reason a
        // "deleted" shared folder could never actually be removed.
        root.join(crate::entities::RULES_FILENAME),
        root.join(crate::index_only::MANIFEST_FILENAME),
        root.join(super::META_COPY_FILENAME),
    ]
}

/// Copy a vault's artifacts (DB, Markdown tree, metadata, sidecars) from one root to another,
/// verifying each copy. The source is left intact — the caller removes it only after the
/// move commits — so an interrupted copy never harms the live vault. Used instead of a
/// rename so a move can cross volumes. The copy is on disk when this returns, since what follows is
/// the deletion of what it was made from.
pub(crate) fn copy_vault_artifacts(from_root: &Path, to_root: &Path) -> Result<()> {
    std::fs::create_dir_all(to_root)?;
    copy_file_verified(&from_root.join(DB_FILENAME), &to_root.join(DB_FILENAME))?;
    super::sync_file(&to_root.join(DB_FILENAME))?;
    super::a_moment();
    copy_tree_verified(
        &from_root.join(MARKDOWN_DIRNAME),
        &to_root.join(MARKDOWN_DIRNAME),
    )?;
    super::sync_tree(&to_root.join(MARKDOWN_DIRNAME))?;
    super::a_moment();
    for from in vault_sidecar_files(from_root) {
        if from.exists() {
            // Every sidecar is optional: a vault that has never minted an entity has no rules
            // file, and reconcile-on-open would rebuild both from the DB mirror anyway. Copying
            // them keeps the OLD root clean, which is the half that matters.
            let name = from
                .file_name()
                .ok_or_else(|| Error::Other("vault sidecar has no filename".into()))?;
            // Never seen half-written, and flushed: the settings are what a vault is known by when a
            // rollback has to be gone on with ([`restore_vault_from_backup`]).
            super::write_atomic(&to_root.join(name), &std::fs::read(&from)?)?;
        }
    }
    // The folder itself may be one the person picked, with other things in it: its entries only.
    #[cfg(unix)]
    let _ = super::sync_folder(to_root);
    Ok(())
}

/// Remove a vault's artifacts from a root (after a move has committed, or to clear the
/// destination before a restore). Best-effort: a leftover file is a harmless orphan. The
/// WAL/SHM sidecars are normally gone after a clean close, but are swept too just in case.
///
/// Deliberately does NOT remove `vault.lock`: this also runs from boot recovery paths
/// (restore, discard-partial-target) where another instance may legitimately hold the lock on
/// a shared root, and deleting a foreign lock invites split-brain. The baton request/ack files
/// are ephemeral signalling and do go (mirroring the wipe).
///
/// The settings go last: they are what says that there is still a vault here to be cleared away.
pub(crate) fn delete_vault_artifacts(root: &Path) {
    delete_all_but_the_settings(root);
    let _ = std::fs::remove_file(root.join(whole::BEING_PUT_BACK));
    let _ = std::fs::remove_file(meta_path(root));
    super::a_moment();
}

/// Delete a folder and all that is in it. A test sees every file go.
pub(super) fn remove_tree(folder: &Path) -> std::io::Result<()> {
    #[cfg(test)]
    if super::a_test_is_looking() {
        for entry in std::fs::read_dir(folder)? {
            let path = entry?.path();
            if path.is_dir() {
                remove_tree(&path)?;
            } else {
                std::fs::remove_file(&path)?;
                super::a_moment();
            }
        }
    }
    std::fs::remove_dir_all(folder)
}

/// The store, and what SQLite keeps beside it.
pub(super) fn store_files(root: &Path) -> [PathBuf; 3] {
    ["", "-wal", "-shm"].map(|suffix| root.join(format!("{DB_FILENAME}{suffix}")))
}

fn delete_all_but_the_settings(root: &Path) {
    for file in store_files(root) {
        let _ = std::fs::remove_file(file);
    }
    super::a_moment();
    let _ = remove_tree(&root.join(MARKDOWN_DIRNAME));
    for file in vault_sidecar_files(root) {
        if file != meta_path(root) {
            let _ = std::fs::remove_file(file);
        }
    }
    let _ = super::lock::clear_baton_files(root);
    super::a_moment();
}

/// A tiny provenance marker PM drops into a relocation destination while a move is in flight, so
/// [`recover`] can positively tell a copy it created from a folder the user picked that already
/// held their files. Removed once the move commits.
pub(super) const VAULT_MARKER: &str = ".pm-vault";

/// What the marker says: which vault is on its way there.
fn marker_for(vault_id: &str) -> String {
    format!("pm-vault\n{vault_id}\n")
}

/// Whether the [`VAULT_MARKER`] at `target` says that PM was copying the vault there, or, without an id, any.
fn is_a_copy_on_its_way(target: &Path, vault_id: Option<&str>) -> bool {
    std::fs::read(target.join(VAULT_MARKER))
        .is_ok_and(|said| vault_id.is_none_or(|id| said == marker_for(id).as_bytes()))
}

/// Whether two paths name the same directory, for the one comparison in [`recover`] that decides
/// whether to DELETE the source vault. Canonicalises both sides — `wipe::sweep_restore_staging`
/// already does this deliberately, and on macOS `/var` vs `/private/var` and case-insensitive
/// APFS make a raw `PathBuf` comparison read not-equal for a single directory.
///
/// A side that won't canonicalise falls back to raw equality rather than bailing: a pre-commit
/// abort frequently never created the target at all, so `canonicalize` failing there is the
/// NORMAL case, and it correctly reads as "not the same directory" — which takes the
/// marker-gated discard arm. Bailing instead would leave the journal in place to replay on
/// every boot, forever.
pub(super) fn same_dir(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => a == b,
    }
}

/// Discard a migration's partial destination copy WITHOUT ever removing a folder that isn't provably
/// ours. The [`VAULT_MARKER`] is checked FIRST: no marker ⇒ we touch nothing at all — critically,
/// because a crashed Phase-A migration's journal still names the target even though nothing was ever
/// written there, and a DIFFERENT account may have since put its own live vault in that well-known
/// folder (e.g. the default shared location). Stripping artifacts before the marker check would
/// destroy that other account's data. Only once the marker proves PM created this copy do we strip
/// our artifacts and remove the (now-empty, non-symlink) container. A stranded partial copy is inert
/// (the pointer commits elsewhere), so leaving one is always the safe failure.
///
/// `vault_id` is the vault that was being copied: another account may be moving its own into that folder.
/// `None` is a journal from before the marker said whose it was.
pub(super) fn discard_partial_target(target: &Path, vault_id: Option<&str>) {
    let marker = target.join(VAULT_MARKER);
    if !is_a_copy_on_its_way(target, vault_id) {
        return; // no marker ⇒ can't prove this is ours ⇒ leave it entirely (may be another vault)
    }
    // Never follow a symlink/reparse point out of the intended location before deleting.
    match std::fs::symlink_metadata(target) {
        Ok(m) if !m.file_type().is_symlink() => {}
        _ => return,
    }
    // Proven ours: reset any lockdown we applied (the verify-then-commit move locks the
    // destination down BEFORE copying, so a partial copy discarded at boot may carry a
    // restrictive DACL — the folder's owner can always reset it), then strip only the vault
    // artifacts we would have written, drop the marker, and remove the container iff that
    // left it empty (any other files the user kept there survive).
    let _ = super::acl::reset_inheritance(target);
    delete_vault_artifacts(target);
    if std::fs::remove_file(&marker).is_err() {
        return;
    }
    if let Ok(mut entries) = std::fs::read_dir(target) {
        if entries.next().is_none() {
            let _ = std::fs::remove_dir(target);
        }
    }
}

/// Restore a full backup over a vault root, discarding whatever an interrupted migration
/// left there (the live DB/Markdown may be half-rekeyed/converted). The destination
/// artifacts are cleared first so a rename-during-convert can't leave both forms behind.
///
/// It can stop anywhere (a power cut, a full disk) and be done again from the start. The settings file is
/// only ever replaced, never missing, so that the next launch still finds the vault there, and for as long
/// as it isn't done the vault says so ([`whole::BEING_PUT_BACK`]).
pub(super) fn restore_vault_from_backup(backup: &Path, from_root: &Path) -> Result<()> {
    let being_put_back = from_root.join(whole::BEING_PUT_BACK);
    super::write_atomic(&being_put_back, b"")?;
    delete_all_but_the_settings(from_root);
    // A file that wouldn't go would be mixed up with the ones that come: SQLite would read an old `-wal`
    // into the store, and a converted note would stand beside its original.
    let [store, wal, shm] = store_files(from_root);
    for left in [store, wal, shm, from_root.join(MARKDOWN_DIRNAME)] {
        if left.exists() {
            return Err(Error::Other(format!(
                "{} couldn't be cleared away first",
                left.display()
            )));
        }
    }
    copy_vault_artifacts(backup, from_root)?;
    std::fs::remove_file(&being_put_back)?;
    #[cfg(unix)]
    let _ = super::sync_folder(from_root);
    super::a_moment();
    Ok(())
}

// --- orchestration ----------------------------------------------------------------

/// Take a consistent SQLCipher snapshot of the open store into `dest` (which must not
/// exist), preserving encryption and folding in the WAL. Shared by migration, the local
/// export, and the encrypted backup so the single-quote escaping lives in exactly one place.
pub(crate) fn vacuum_into(conn: &rusqlite::Connection, dest: &Path) -> Result<()> {
    // VACUUM INTO takes a literal path, not a bound parameter; escape any single quote.
    let escaped = dest.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("VACUUM INTO '{escaped}'"))?;
    Ok(())
}

/// What already sits at a relocation target, from the caller's `load_meta` look.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetState {
    /// Nothing there (or no metadata) — safe to move in.
    Vacant,
    /// The target holds THIS vault, or a copy of it that can be whole: never written over
    /// ([`check_the_way_in`]). One that a crash left goes at the next launch ([`recover`]).
    SameVault,
    /// The target holds a DIFFERENT vault — moving in would silently overwrite it.
    ForeignVault,
    /// The target can't be checked (unreadable metadata / access denied) — refuse
    /// rather than risk clobbering something unseen.
    Unreadable,
}

/// Classify a relocation target from the result of `load_meta(target)`. Pure — the
/// guard that stops two accounts from silently overwriting each other's vault by
/// moving into the same folder.
pub fn relocation_target_state(
    looked: &Result<Option<VaultMeta>>,
    own_vault_id: &str,
) -> TargetState {
    match looked {
        Err(_) => TargetState::Unreadable,
        Ok(None) => TargetState::Vacant,
        Ok(Some(m)) if m.vault_id == own_vault_id => TargetState::SameVault,
        Ok(Some(_)) => TargetState::ForeignVault,
    }
}

/// The current SQLCipher key (64-hex) for a vault. Delegates to the shared resolver
/// [`super::current_db_key`] so a restored/relocated DEVICE vault — whose real key lives
/// in the per-vault keychain cache, not this machine's global device key — is migrated
/// with the key its DB is actually encrypted under (mirrors `open_at_boot`). A passphrase
/// vault that hasn't been unlocked yields the "must be unlocked" error, as before.
fn current_key_hex(meta: &VaultMeta) -> Result<Secret> {
    super::current_db_key(meta)?
        .ok_or_else(|| Error::Other("the vault must be unlocked before it can be migrated".into()))
}

/// The passphrase a plan hands to the KDF: **exactly what the user typed**, or `None` when the
/// plan carries no passphrase at all (a move of an already-shareable vault, which keeps its key).
///
/// The one rule this encodes is `kdf.rs` policy Rule 1 — no normalization, ever. Until 3.19.1 this
/// site trimmed *before* deriving while every read path hashed raw, keying a vault to a string its
/// owner could never retype. The trim survives only in the predicate, where it answers "is there a
/// passphrase at all" and never touches the bytes: a whitespace-only string still means "no re-key",
/// as it always did. Kept pure and separate so the rule is locked by a test that needs no key
/// derivation — a test one layer below the decision is precisely what let the original fix ship green.
pub(crate) fn new_passphrase_for(plan: &MigrationPlan) -> Option<&str> {
    plan.new_passphrase
        .as_deref()
        // Zeroizing<String> -> &String -> &str. A type conversion ONLY: the bug this function
        // exists to prevent looked exactly like this line but read `.map(|s| s.trim())`.
        .map(String::as_str)
        .filter(|p| !p.trim().is_empty())
}

/// The Device-mode metadata for a make-private (or a device-vault move): the vault keeps its id but
/// sheds every passphrase-vault attribute. Pure (no keychain), so the field resets are unit-testable.
///
/// Clearing `owner_sid` is the important one: a device vault has no sharing owner (matches
/// [`VaultMeta::new_device`]), so a stale SID a formerly-shareable vault carried is dropped here. Left
/// in place it lingers meaninglessly and — after a cross-machine restore — could gate connector setup
/// against a foreign account's SID (`require_vault_owner`). There is no share left to own once Device.
/// The [`OwnershipTransfer`](super::OwnershipTransfer) record goes with it, for the same reason and in
/// the same breath: it names two SIDs of a sharing arrangement that no longer exists.
fn private_meta(old_meta: &VaultMeta, target_markdown: MarkdownEncryption) -> VaultMeta {
    let mut meta = old_meta.clone();
    meta.key_mode = KeyMode::Device;
    meta.kdf = None;
    meta.verifier = None;
    meta.owner_sid = None;
    meta.ownership_transfer = None;
    // Drop the source vault's MAC so the next authenticated open stamps a fresh one (uniform with
    // `build_passphrase_meta`, which also leaves it `None`). Cloning the old tag would leave a MAC
    // that no longer covers the mutated fields — read on the next open as "altered outside PM".
    meta.meta_mac = None;
    meta.markdown = MarkdownPolicy {
        encryption: target_markdown,
        subkey: meta.markdown.subkey,
    };
    meta
}

/// Resolve a plan to the new SQLCipher key (64-hex) and the new metadata, preserving the
/// vault id. Derives a fresh passphrase key (make-shareable / change-passphrase), reuses
/// the device key (make-private), or keeps the current key (a move with no key change).
fn plan_new_key_and_meta(
    old_meta: &VaultMeta,
    plan: &MigrationPlan,
) -> Result<(Secret, VaultMeta)> {
    match plan.target_key_mode {
        KeyMode::Passphrase => {
            match new_passphrase_for(plan) {
                // New passphrase set: derive a new key + meta, keeping the vault id and (unless the
                // plan says a takeover was confirmed) the vault's recorded owner.
                // prepare_shareable also marks the Markdown encrypted (the invariant).
                Some(pass) => {
                    Ok(prepare_shareable(old_meta, pass, plan.owner).map(|(m, k)| (k, m))?)
                }
                // No new passphrase: a move of an already-shareable vault — keep the key.
                None => {
                    if old_meta.key_mode != KeyMode::Passphrase {
                        return Err(Error::Other(
                            "a passphrase is required to make this vault shareable".into(),
                        ));
                    }
                    Ok((current_key_hex(old_meta)?, old_meta.clone()))
                }
            }
        }
        KeyMode::Device => {
            // A vault CONVERTING from passphrase (make-private) gets a fresh random device key. A vault
            // ALREADY device (a device-vault move/adopt — e.g. re-homing a restored device backup) keeps
            // the key its DB is actually encrypted under, so a relocation never needlessly re-keys the
            // whole store. On the same machine `get_or_create_db_key` returns that same key anyway; the
            // difference bites a RESTORED device vault, whose key is the embedded source key, not this
            // machine's device key.
            let key = if plan.clean_up {
                secrets::random_key()?
            } else if old_meta.key_mode == KeyMode::Device {
                current_key_hex(old_meta)?
            } else {
                secrets::get_or_create_db_key()?
            };
            Ok((key, private_meta(old_meta, plan.target_markdown)))
        }
    }
}

/// The box with the vault's key for the settings a plan comes to ([`plan_new_key_and_meta`]): a new one, or the
/// one there is with the next key in it. What opens a new one comes back with it.
fn lock_up(
    old_meta: &VaultMeta,
    plan: &MigrationPlan,
    new_key: &Secret,
    new_meta: &mut VaultMeta,
) -> Result<Option<BoxKey>> {
    let id = &new_meta.vault_id;
    let key = master_from_db_key_hex(new_key.expose())?;
    if let Some(new) = &plan.new_lock {
        let (made, own) = LockBox::new(id, &key, &new.password, &new.code, &new.params)?;
        new_meta.lock_box = Some(made);
        return Ok(Some(own));
    }
    if let (Some(the_box), KeyMode::Device) = (&old_meta.lock_box, plan.target_key_mode) {
        let own = held::box_key(id)
            .ok_or_else(|| Error::Other("PM's password is needed to change this vault".into()))?;
        new_meta.lock_box = Some(the_box.with_vault_key(id, &own, &key)?);
    }
    Ok(None)
}

/// Bring this profile's keychain into line with the new key: cache the derived key for a
/// passphrase vault, or drop any cached key for a device vault (which uses the keychain
/// device key directly). Done after the journal is cleared, so a crash here costs at most
/// one extra passphrase prompt, never a key/DB mismatch.
///
/// What is there until then can be the only key of a copy of this vault that was put aside, this change's
/// own among them, so that is kept for the copy first.
///
/// Nothing to do when the key stayed (a private vault whose files are now encrypted, or no longer are). What
/// is cached is then still the vault's own, and for a private vault from a backup the only copy of it.
///
/// The key of a vault that PM closes stays out of it: it is in the vault's own box, or, with a passphrase,
/// typed in each time.
fn update_keychain(
    data_dir: &Path,
    new_meta: &VaultMeta,
    old_key: &Secret,
    new_key: &Secret,
    (clean_up, closes): (bool, bool),
) -> Result<()> {
    if old_key.expose() == new_key.expose() {
        return Ok(());
    }
    super::old::keep_their_keys(data_dir, &secrets::keep_vault_key_for);
    match new_meta.key_mode {
        KeyMode::Passphrase if closes => {
            held::hold_vault_key(&new_meta.vault_id, new_key.clone());
            secrets::clear_cached_vault_key(&new_meta.vault_id)
        }
        KeyMode::Device if new_meta.lock_box.is_some() => {
            clean_up::keep_none(data_dir, new_meta, old_key)
        }
        KeyMode::Passphrase => secrets::set_cached_vault_key(&new_meta.vault_id, new_key.expose()),
        KeyMode::Device if clean_up => clean_up::use_the_next_key(data_dir, new_meta, old_key),
        KeyMode::Device => {
            let _ = secrets::clear_cached_vault_key(&new_meta.vault_id);
            Ok(())
        }
    }
}

/// What the windows are told about a change of the vault, by the event `vault://change` and by asking
/// (`commands::vault_change_status`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum VaultChangeStatus {
    Still,
    /// The store is held until it is over, so a command that needs it waits, and one on the main thread
    /// stops the window. The page covers itself and sends none.
    Changing,
    /// The same, and PM closes when it is over ([`holds_quit`]).
    Closing,
    /// One stopped half-way: whatever is done before PM restarts is undone then.
    Failed,
}

/// Where the vault is with that. Takes no lock that a change holds.
pub fn change_status(state: &AppState) -> VaultChangeStatus {
    if state.index_holder() == Some(IndexHolder::VaultChangeFailed) {
        VaultChangeStatus::Failed
    } else if !is_changing(state) {
        VaultChangeStatus::Still
    } else if state.quit_when_changed.load(Ordering::SeqCst) {
        VaultChangeStatus::Closing
    } else {
        VaultChangeStatus::Changing
    }
}

/// Whether a change is running that the windows know of.
pub(crate) fn is_changing(state: &AppState) -> bool {
    state.told_changing.load(Ordering::SeqCst) > 0
}

/// Whether a quit has to wait for a change of the vault. If so the page says that PM closes when it is over,
/// with a button for who can't wait (`commands::quit_during_change`), and it does.
///
/// A change is never stopped half-way by a close: the next launch would put the vault back as it was, with
/// nobody asked.
pub(crate) fn holds_quit(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };
    let (tell, again) = (app.clone(), app.clone());
    hold_quit(
        state.inner(),
        move || {
            // It may be in the tray, or behind something.
            crate::tray::show_main_window(&tell);
            let status = change_status(tell.state::<AppState>().inner());
            let _ = tell.emit("vault://change", status);
        },
        move || {
            drop(tauri::async_runtime::spawn(async move {
                let state = again.state::<AppState>();
                until_changed(state.inner()).await;
                crate::mods::suspend::quit(&again);
            }));
        },
    )
}

/// [`holds_quit`]'s decision: `tell` the page each time, as its window may have been put away since, and
/// `wait` once, however often PM is asked to quit meanwhile.
fn hold_quit(state: &AppState, tell: impl FnOnce(), wait: impl FnOnce()) -> bool {
    if !is_changing(state) {
        return false;
    }
    let first = !state.quit_when_changed.swap(true, Ordering::SeqCst);
    tell();
    if first {
        wait();
    }
    true
}

async fn until_changed(state: &AppState) {
    while is_changing(state) {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    state.quit_when_changed.store(false, Ordering::SeqCst);
}

/// The windows know the vault is changing while this lives, and how it ended when it goes, a panic
/// included. One around several changes in a row keeps the pages covered between them.
pub(crate) struct TellTheWindows<'a> {
    state: &'a AppState,
    /// Sends the status to every window.
    tell: Box<dyn Fn(VaultChangeStatus) + Send + 'a>,
}

impl<'a> TellTheWindows<'a> {
    pub(crate) fn about_a_change(app: &'a AppHandle) -> Self {
        let state = app.state::<AppState>().inner();
        Self::by(state, move |status| {
            let _ = app.emit("vault://change", status);
        })
    }

    pub(super) fn by(state: &'a AppState, tell: impl Fn(VaultChangeStatus) + Send + 'a) -> Self {
        state.told_changing.fetch_add(1, Ordering::SeqCst);
        tell(change_status(state));
        Self {
            state,
            tell: Box::new(tell),
        }
    }
}

impl Drop for TellTheWindows<'_> {
    fn drop(&mut self) {
        self.state.told_changing.fetch_sub(1, Ordering::SeqCst);
        (self.tell)(change_status(self.state));
    }
}

/// The flag a Rebuild and a document save take, for as long as a vault change runs, once everybody
/// working on the vault's files under a hold ([`super::hold`]) is done.
pub(crate) fn claim_vault_change(state: &AppState) -> Result<IndexClaim<'_>> {
    let claim = state
        .wait_to_claim_index(IndexHolder::VaultChange)
        .map_err(not_now)?;
    claim.wait_for_holds()?;
    Ok(claim)
}

/// [`claim_vault_change`], from async code.
pub(crate) async fn claim_vault_change_async(state: &AppState) -> Result<IndexClaim<'_>> {
    let claim = state
        .claim_index_soon(IndexHolder::VaultChange, Some(crate::INDEX_WAIT))
        .await
        .map_err(not_now)?;
    claim.wait_for_holds_async().await?;
    Ok(claim)
}

fn not_now(holder: IndexHolder) -> Error {
    Error::Other(match holder {
        IndexHolder::Rebuild => {
            "PM is rebuilding the search index right now, and it's reading every file in your vault. \
             Wait for it to finish (the Documents tab shows its progress), then try again."
                .into()
        }
        other => other.busy_message().into(),
    })
}

/// [`claim_vault_change`], for opening another vault than the one that is open (or was): whatever still
/// works on the old one's files finishes first, or it would put its file in the old vault and its row in
/// the new one's store. Held until the new store is open.
///
/// Refused while a change to a vault owes its rollback. The next launch puts the vault back at the place
/// the journal names, whichever one PM has open by then, and leaving gives up the lock that keeps
/// everybody else out of it.
pub(crate) fn claim_vault_switch<'a>(
    state: &'a AppState,
    data_dir: &Path,
) -> Result<IndexClaim<'a>> {
    let claim = claim_vault_change(state)?;
    refuse_while_owed(data_dir)?;
    Ok(claim)
}

/// With the claim, no change is running here, so a journal that names a backup is of one that stopped. It
/// is the only record of that, and another change or move would write its own over it.
fn refuse_while_owed(data_dir: &Path) -> Result<()> {
    if rollback_is_owed(data_dir) {
        return Err(Error::Other(
            IndexHolder::VaultChangeFailed.busy_message().into(),
        ));
    }
    Ok(())
}

/// This profile leaves its vault for another, or begins another change to it. If a move of it was still to be
/// tidied up, nobody will: the next launch would find a pointer that leads to neither place, and take the one
/// it moved to for a copy that was never finished, or find the other change's journal in place of this one.
///
/// Before the pointer changes: it says whether the move was done. What comes back is what the person should
/// be told: where there is more of the vault, that nothing here speaks of any more.
pub(crate) fn forget_a_move(data_dir: &Path) -> Result<Option<String>> {
    match read_journal(data_dir) {
        Ok(Some(journal)) if journal.stage == MigrationStage::Relocating => {
            let aside = clear_a_copy_at_home(data_dir, &journal)?.map(|aside| {
                format!(
                    "Moving your vault into PM's own folder had stopped before it was done, so PM has put \
                     what was there aside, in {}, and won't delete it by itself: you can see it in Settings → \
                     Storage.",
                    aside.display()
                )
            });
            let told = aside.or_else(|| what_stays_of(data_dir, &journal));
            clear_journal(data_dir)?;
            Ok(told)
        }
        _ => Ok(None),
    }
}

/// The journal of a move is only still there after a launch if the vault isn't where it was moved to: then the
/// old place may have the only whole one. Or if the move wasn't done, and the new place didn't answer: then
/// there may be a part of the vault in it.
fn what_stays_of(data_dir: &Path, journal: &MigrationJournal) -> Option<String> {
    let uses = pointer::load(data_dir).ok()?;
    let uses = uses.map_or(data_dir.to_path_buf(), |uses| uses.vault_root);
    let target = journal.target_location.as_ref()?;
    if *target == uses {
        Some(format!(
            "The folder your vault was in before you moved it, {}, may still have the whole vault, so PM \
             won't clear it any more.",
            journal.from_root.display()
        ))
    } else if journal.from_root == uses && !target.starts_with(data_dir) {
        // The copy can be complete, and the vault it was made of lost since.
        let id = journal.about.as_ref().map(|about| about.vault_id.as_str());
        let sure = id.is_some_and(|id| super::answers::surely_has(&journal.from_root, id));
        let what = if sure {
            "There may still be files of the vault in it, and PM won't clear them any more."
        } else {
            "It may have the whole vault in it, so PM won't clear it any more. Keep it until you are sure."
        };
        Some(format!(
            "Moving your vault to {} had stopped before it was done. {what}",
            target.display()
        ))
    } else {
        None
    }
}

/// A move into PM's own folder that wasn't done left a part of the vault there: the store came first and the
/// settings last. It would be opened as this account's own vault, with notes missing. So it goes, if the
/// vault is surely still where it was. If that can't be told, it may be all there is, and is put aside: where
/// to is what comes back.
fn clear_a_copy_at_home(data_dir: &Path, journal: &MigrationJournal) -> Result<Option<PathBuf>> {
    let id = journal.about.as_ref().map(|about| about.vault_id.as_str());
    let Some(target) = &journal.target_location else {
        return Ok(None);
    };
    let uses = pointer::load(data_dir).ok().flatten();
    let not_done = uses.is_some_and(|uses| uses.vault_root == journal.from_root);
    if !not_done || !target.starts_with(data_dir) || !is_a_copy_on_its_way(target, id) {
        return Ok(None);
    }
    let mut aside = None;
    if id.is_some_and(|id| super::answers::surely_has(&journal.from_root, id)) {
        discard_partial_target(target, id);
    } else {
        aside = kept::make_room(target)?;
        let _ = std::fs::remove_file(target.join(VAULT_MARKER));
    }
    // The one the move had taken there.
    if let Some(us) = &journal.instance {
        let _ = lock::release(target, us);
    }
    Ok(aside)
}

/// Whether the vault is waiting for [`recover`] to put its pre-change backup back, or to find that it
/// needn't: a journal of the in-place phase that names one. An older build's still named it once it was
/// deleted, and a journal that can't be read says nothing, so for those it is whether there is one.
pub(crate) fn rollback_is_owed(data_dir: &Path) -> bool {
    match read_journal(data_dir) {
        Ok(Some(journal)) => {
            journal.stage != MigrationStage::Relocating
                && journal
                    .backup_dir
                    .is_some_and(|backup| journal.about.is_some() || backup.exists())
        }
        Ok(None) => false,
        Err(_) => backup_dir(data_dir).exists(),
    }
}

/// The claim over a change that is running. However that ends, a panic included, it is kept until PM
/// restarts if the change owes its rollback by then.
struct ChangeRunning<'a, 'd> {
    claim: Option<IndexClaim<'a>>,
    data_dir: &'d Path,
}

impl Drop for ChangeRunning<'_, '_> {
    fn drop(&mut self) {
        if let Some(claim) = self.claim.take() {
            if rollback_is_owed(self.data_dir) {
                claim.keep_until_restart();
            }
        }
    }
}

/// The in-place half of a migration: the store, every vault file and the sidecars go from one key (or
/// file encryption) to another, with a full backup to go back to. Hands the claim back when it is done.
/// When it fails once the backup is what the next launch will restore, the claim is kept for good, so
/// that nothing is saved into a vault about to be put back as it was.
pub(crate) fn change_in_place<'a>(
    claim: IndexClaim<'a>,
    data_dir: &Path,
    resolved: &super::ResolvedVault,
    target_location: Option<&Path>,
    from: (&VaultMeta, &Secret),
    to: (&VaultMeta, &Secret),
    clean_up: bool,
) -> Result<IndexClaim<'a>> {
    refuse_while_owed(data_dir)?;
    let state = claim.state;
    let mut conn = state.conn()?;
    // After the guard, so that it is let go of first: whoever is waiting for the guard asks next whether
    // it may write.
    let mut running = ChangeRunning {
        claim: Some(claim),
        data_dir,
    };
    state.files_are_changing(&conn);
    match convert_in_place(
        state,
        &mut conn,
        data_dir,
        resolved,
        target_location,
        from,
        to,
        clean_up,
    ) {
        Ok(()) => {
            drop(conn);
            state.reconcile_after_key_change();
            running
                .claim
                .take()
                .ok_or_else(|| Error::Other("the claim over the change was lost".into()))
        }
        Err(e) => {
            if !rollback_is_owed(data_dir) {
                return Err(e);
            }
            let what = e.to_string();
            Err(Error::Other(format!(
                "{}. Restart PM now. Anything you do before then will be undone.",
                what.trim_end().trim_end_matches('.')
            )))
        }
    }
}

/// [`change_in_place`]'s work, under its DB guard.
///
/// The guard is held from before the backup until the session has the new ciphers. Everything that
/// files, tags or saves a document takes that guard, then asks for the ciphers, then writes; everything
/// else that writes a vault file does it under a hold, and there is none by now. So none of them can
/// write a file after the backup copied it (a rollback would undo that without a word), nor write one
/// under the old key after it was converted (nothing could read it again).
#[allow(clippy::too_many_arguments)]
fn convert_in_place(
    state: &AppState,
    conn: &mut crate::DbGuard<'_>,
    data_dir: &Path,
    resolved: &super::ResolvedVault,
    target_location: Option<&Path>,
    (old_meta, old_key): (&VaultMeta, &Secret),
    (new_meta, new_key): (&VaultMeta, &Secret),
    clean_up: bool,
) -> Result<()> {
    let old_master = master_from_db_key_hex(old_key.expose())?;
    let old_cipher = MarkdownCipher::from_meta(old_meta, &old_master);
    let new_master = master_from_db_key_hex(new_key.expose())?;
    let new_cipher = MarkdownCipher::from_meta(new_meta, &new_master);

    crate::lock_session::check_still_ours(state, &resolved.vault_root)?;
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    let root = &resolved.vault_root;
    let mut journal = MigrationJournal {
        stage: MigrationStage::Rekeying,
        started_at: chrono::Utc::now().to_rfc3339(),
        from_root: root.clone(),
        backup_dir: None,
        target_location: target_location.map(Path::to_path_buf),
        instance: Some(state.instance_id.clone()),
        about: Some(JournalAbout {
            vault_id: old_meta.vault_id.clone(),
            shared: crate::lock_session::has_a_lock(state, root),
        }),
    };
    // What an earlier change left makes way first. It is not this one's to delete.
    state.add_to_vault_notice(kept::settle(data_dir, root, conn)?);
    state.add_to_vault_notice(forget_a_move(data_dir)?);
    if clean_up {
        // Before the copy is made, which is what the store is written anew from.
        db::merge_deleted_words_away(conn)?;
    }
    if let Err(e) = back_up_first(state, conn, data_dir, resolved, &mut journal) {
        // Nothing has changed yet, so there is nothing to put back, and the backup would only be a second
        // copy of the vault on this disk.
        let _ = kept::let_go(data_dir);
        let whole = crate::lock_session::say_half_changed(state, root, false);
        let _ = tidy_up(data_dir, whole);
        return Err(e);
    }

    if clean_up {
        // The copy has no page in it that nothing uses, so the store is exactly as long as what is in it.
        db::put_in_place(
            conn,
            &backup_dir(data_dir).join(DB_FILENAME),
            old_key.expose(),
        )?;
        super::a_moment();
    }
    if old_key.expose() != new_key.expose() {
        db::rekey(conn, new_key.expose())?;
        super::a_moment();
    }

    journal.stage = MigrationStage::Markdown;
    write_journal(data_dir, &journal)?;
    {
        let tx = conn.transaction()?;
        // The WHOLE vault, not just the Markdown: the opt-in saved photo originals are encrypted
        // with the same subkey, so they move with it or they stay stranded under the old key
        // forever — the copy the user kept precisely so they could delete the original. Both
        // halves are idempotent, so an interrupted migration re-runs cleanly; a failure here
        // leaves the journal at `Markdown` with the backup intact (`copy_tree_verified` is
        // recursive, so it already holds `photos/`), which is what `recover` restores from.
        ingest::convert_vault_files(&tx, &resolved.markdown_dir, &old_cipher, &new_cipher)?;
        tx.commit()?;
    }

    // The two portable sidecars move with the key as well. They are encrypted under a subkey of
    // the vault master, so a key change leaves them unreadable, and the boot-time heal would then
    // rewrite the manifest from the DB mirror alone — silently dropping any classification the
    // file holds that the mirror doesn't (#517). Converting them here means that heal never has
    // to run. Both helpers are idempotent, so an interrupted migration re-runs cleanly.
    crate::entities::reencrypt_rules_file(
        &resolved.vault_root,
        &crate::entities::RulesCipher::from_master(&old_meta.vault_id, &old_master),
        &crate::entities::RulesCipher::from_master(&new_meta.vault_id, &new_master),
    )?;
    crate::index_only::reencrypt_manifest(
        &resolved.vault_root,
        &crate::index_only::ManifestCipher::from_master(&old_meta.vault_id, &old_master),
        &crate::index_only::ManifestCipher::from_master(&new_meta.vault_id, &new_master),
    )?;

    // Commit the in-place phase. Write the new on-disk identity, then swap the live session onto
    // the new key BEFORE the best-effort cleanups below — so a failure in any can't leave
    // the running session on the OLD cipher, which would keep writing Markdown under the previous
    // key until the next restart. (The connection is still open + valid at this root; the new
    // master moves both the Markdown and rules-file subkeys, and the reconcile below puts the
    // rules file right under the new key.)
    //
    // Only while the vault is still ours: a computer that slept through this may have lost it.
    crate::lock_session::check_still_ours(state, root).map_err(|_| {
        Error::Other("Somebody else took this shared vault while PM was changing it".into())
    })?;
    journal.stage = MigrationStage::Finalizing;
    write_journal(data_dir, &journal)?;
    store_meta(root, new_meta)?;
    state.swap_vault_runtime(conn, VaultRuntime::build(resolved, new_meta, &new_master))?;
    // The vault is whole under its new key. In one write the backup stops being what the next launch puts
    // back over it, and only then does any of it go, or the lock say that others may come in.
    journal.backup_dir = None;
    write_journal(data_dir, &journal)?;
    let whole = crate::lock_session::say_half_changed(state, root, false);
    let settled = kept::settle(data_dir, root, conn).map(|told| state.add_to_vault_notice(told));
    if let Err(e) = settled.and(tidy_up(data_dir, whole)) {
        // The change is made and nothing is owed. The next launch does the rest.
        eprintln!("vault: the change is done, but not everything it left could be cleared: {e}");
    }
    Ok(())
}

/// The first part of [`convert_in_place`], which changes nothing: the backup, then the journal, then the
/// lock file that keeps everybody else out, and at last the backup's name in the journal. So whatever
/// finds a journal that names one knows that the lock said "half-changed" before anything was, and one
/// that names none has nothing to put back. A lock that says it always has a journal behind it, for the
/// launch that has to take it away.
fn back_up_first(
    state: &AppState,
    conn: &rusqlite::Connection,
    data_dir: &Path,
    resolved: &super::ResolvedVault,
    journal: &mut MigrationJournal,
) -> Result<()> {
    let backup = backup_dir(data_dir);
    let keep = || io_at("keep a copy of the vault as it was", &backup);
    // Left by a rollback that is long over (an older build finishes one and doesn't know the mark), it would
    // be taken for this change's.
    let _ = std::fs::remove_file(resolved.vault_root.join(whole::BEING_PUT_BACK));
    std::fs::create_dir_all(&backup).map_err(keep())?;
    // The encrypted sidecars too, so a rollback (which restores from this backup and first clears
    // the destination, them included) doesn't lose the linked principals, the entity rules, or the
    // index-only classifications. The last two are re-encrypted by the change, so without them here
    // a rollback would restore a vault on the OLD key beside sidecars written under the NEW one.
    // First, because the settings among them say which vault this is a copy of.
    for src in vault_sidecar_files(&resolved.vault_root) {
        if let (true, Some(name)) = (src.exists(), src.file_name()) {
            copy_file_verified(&src, &backup.join(name))?;
        }
    }
    vacuum_into(conn, &backup.join(DB_FILENAME))?;
    copy_tree_verified(&resolved.markdown_dir, &backup.join(MARKDOWN_DIRNAME))?;
    // On disk before the list says that it is all there, and that before the journal does: after a power
    // cut the next launch puts back whatever it finds with such a list.
    super::sync_tree(&backup).map_err(keep())?;
    super::a_moment();
    kept::is_made(&backup)?;
    write_journal(data_dir, journal)?;
    crate::lock_session::say_half_changed(state, &resolved.vault_root, true)?;
    journal.backup_dir = Some(backup);
    write_journal(data_dir, journal)
}

/// What a change leaves once the vault is whole and its journal names no backup any more. `whole` is what
/// came of saying so in the lock file: until that has been said the journal stays, for the next launch.
///
/// The backup is not this one's business: it stays until the vault has been opened ([`kept::settle`]).
pub(super) fn tidy_up(data_dir: &Path, whole: Result<()>) -> Result<()> {
    whole?;
    clear_journal(data_dir)
}

/// Run a vault migration: the single ordered routine behind every mode change (spec §6).
/// Validates the invariant, then performs the in-place key/Markdown change (backed up for
/// rollback) and finally the optional relocation (source kept until the pointer commits),
/// flipping the metadata/pointer/keychain last. An interruption is repaired on the next
/// launch by [`recover`]. Returns non-fatal warnings (folder ACL / discovery-marker
/// failures) for the UI to show — encryption still protects the vault when they fire.
///
/// The windows are told once it is certain that there will be a change: one that is refused covers nothing.
/// `windows` is the caller's, so that several in a row, and what belongs to them after the last, are one to
/// the page.
pub(crate) fn migrate_vault<'a>(
    app: &'a AppHandle,
    plan: MigrationPlan,
    windows: &mut Option<TellTheWindows<'a>>,
) -> Result<Vec<String>> {
    plan.validate()?;
    let state = app.state::<AppState>();
    let state = state.inner();
    // Never while a rebuild is walking the vault (#371). A migration re-keys every Markdown file and can
    // relocate the whole root out from under a pass that is mid-walk — reading files by a path that stops
    // existing, and re-encrypting the very files it is reading. This is the one guarded seam every mode
    // change funnels through, so it covers make-shareable, change-passphrase and relocate alike.
    //
    // And nobody else's while this runs: the flag is held to the end, so no Rebuild starts part-way and no
    // document is saved into a vault whose files are changing key, or being copied to their new folder.
    // Nor is a file added, a note saved or a chat turn written: those keep the vault still (`super::hold`).
    let claim = claim_vault_change(state)?;
    let data_dir = paths::data_dir(app)?;
    let resolved = resolve(app)?;
    let old_meta = load_meta(&resolved.vault_root)?
        .ok_or_else(|| Error::Other("this vault has no metadata to migrate".into()))?;

    // Collision guard, before any destructive step: never move onto a DIFFERENT vault
    // (the second mover would silently overwrite the first's DB + metadata).
    if let Some(target) = plan.target_location.as_ref() {
        if target != &resolved.vault_root {
            match relocation_target_state(&load_meta(target), &old_meta.vault_id) {
                TargetState::ForeignVault => {
                    return Err(Error::Other(
                        "that folder already holds a different PM vault — join it from this \
                         account instead of moving this vault onto it"
                            .into(),
                    ));
                }
                TargetState::Unreadable => {
                    return Err(Error::Other(
                        "that folder holds vault files PM can't read, so it can't be safely \
                         moved into — pick another folder"
                            .into(),
                    ));
                }
                state @ (TargetState::Vacant | TargetState::SameVault) => {
                    check_the_way_in(&resolved.vault_root, target, state)?;
                }
            }
        }
    }

    // Pre-flight the destination BEFORE any mutation (verify-then-commit): reject a location
    // a shared vault can't live on (network / non-ACL filesystem, spec §498) and dress-
    // rehearse the exact owner lockdown in a throwaway subfolder — so a machine whose policy
    // would strand the owner fails HERE, with nothing touched, instead of after the move has
    // committed. Gated to the case that actually locks the folder down: a passphrase result
    // moving OUT of the profile dir, on a platform that enforces ACLs.
    if let Some(target) = plan.target_location.as_ref() {
        if target != &resolved.vault_root
            && plan.target_key_mode == KeyMode::Passphrase
            && !target.starts_with(&data_dir)
            && super::acl::lockdown_supported()
        {
            super::preflight::preflight_share_target(target)?;
        }
    }

    let old_key = current_key_hex(&old_meta)?;
    let (new_key, mut new_meta) = plan_new_key_and_meta(&old_meta, &plan)?;
    let opens_the_new_box = lock_up(&old_meta, &plan, &new_key, &mut new_meta)?;
    let closes = held::holds_one_for(&new_meta.vault_id);
    let made_a_box = opens_the_new_box.is_some();

    // The in-place phase runs when the key changes (which also moves the Markdown subkey)
    // or the Markdown policy changes — either way the files must be re-encoded. By what is really written,
    // not by what the settings file says: PM can be encrypting against an edited one.
    let encrypts = |meta: &VaultMeta, key: &Secret| -> Result<bool> {
        let master = master_from_db_key_hex(key.expose())?;
        Ok(MarkdownCipher::from_meta(meta, &master).encryption_on())
    };
    let needs_inplace = old_key.expose() != new_key.expose()
        || encrypts(&old_meta, &old_key)? != encrypts(&new_meta, &new_key)?;

    // Nothing above has changed anything, and nothing below is refused for what the person asked for.
    if windows.is_none() {
        *windows = Some(TellTheWindows::about_a_change(app));
        // The pages hear that on the main thread, which a command already on its way to the store could
        // stop for the whole change. A moment for both, before anything holds the store.
        std::thread::sleep(std::time::Duration::from_millis(150));
    }
    // Asked after the windows were told: a quit that began before looks once more, right before PM exits,
    // for a change that has been told (`mods::suspend::quit`), so one of the two always sees the other.
    if crate::mods::suspend::is_quitting() {
        return Err(Error::Other(
            "PM is closing, so the vault was left as it is.".into(),
        ));
    }

    // ---- Phase A: in-place key + Markdown change (the risky, fully-backed-up part) ----
    // Held to the end of the function either way.
    let _claim = if needs_inplace {
        if let Some(own) = opens_the_new_box {
            // For whoever opens the vault's store again in this run of PM. Until the vault has the box, it
            // isn't asked for.
            held::hold_box_key(&new_meta.vault_id, own);
        } else if plan.clean_up
            && new_meta.key_mode == KeyMode::Device
            && new_meta.lock_box.is_none()
        {
            // Nothing else has this key. Once the store is under it, it has to be there to open it.
            secrets::set_next_vault_key(&new_meta.vault_id, &new_key)?;
        }
        let changed = change_in_place(
            claim,
            &data_dir,
            &resolved,
            plan.target_location.as_deref(),
            (&old_meta, &old_key),
            (&new_meta, &new_key),
            plan.clean_up,
        );
        if changed.is_err() && !rollback_is_owed(&data_dir) {
            clean_up::drop_the_next_key(&new_meta.vault_id);
            if made_a_box {
                held::let_go(&new_meta.vault_id);
            }
        }
        let claim = changed?;
        // The keychain cache is a convenience only; a failure costs at most one extra passphrase
        // prompt (see update_keychain), so it must never abort a migration that has already committed.
        let how = (plan.clean_up, closes);
        if let Err(e) = update_keychain(&data_dir, &new_meta, &old_key, &new_key, how) {
            eprintln!(
                "vault: could not cache the new vault key ({e}); you may be prompted to unlock once"
            );
        }
        claim
    } else {
        claim
    };

    let mut warnings = Vec::new();
    if closes && new_meta.key_mode == KeyMode::Device && new_meta.lock_box.is_none() {
        // What opened it was its passphrase, which a private vault hasn't got.
        closing::is_over(&*state.conn()?, &new_meta.vault_id)?;
        warnings.push(
            "PM doesn't close this vault any more, because it has no passphrase now. Turn that on again in \
             Settings → Data & Security if you want it."
                .into(),
        );
    }
    let final_root = plan
        .target_location
        .clone()
        .unwrap_or_else(|| resolved.vault_root.clone());

    // ---- Phase B: relocate (source kept until the pointer flips; lockdown BEFORE commit) ----
    // The owner lockdown used to run here, AFTER the move committed, as a swallowed warning —
    // the exact bug: a lockdown that stripped the owner's own access left the vault bricked and
    // no rollback possible. It now happens fatally inside `relocate`, on the near-empty
    // destination before the pointer flips, with an effective-access probe; a failure aborts
    // the move with the source vault intact.
    if let Some(target) = plan.target_location.as_ref() {
        if target != &resolved.vault_root {
            let lockdown = new_meta.key_mode == KeyMode::Passphrase
                && !target.starts_with(&data_dir)
                && super::acl::lockdown_supported();
            relocate(
                state,
                &data_dir,
                &resolved.vault_root,
                target,
                &new_meta,
                &new_key,
                lockdown,
                &|| crate::mods::ledger::on_store_closed(app),
            )?;
        }
    }

    if new_meta.key_mode == KeyMode::Passphrase {
        // Advertise a shareable vault that lives OUTSIDE this profile's private folder,
        // so another account's fresh install can discover and offer it. Non-secret and
        // best-effort; the passphrase stays the real gate. (The owner lockdown is now a
        // fatal pre-commit step inside `relocate`, not a post-commit warning here.)
        if !final_root.starts_with(&data_dir) {
            if let Some(ads) = advert::ads_dir() {
                let ad = advert::SharedVaultAd::for_vault(&new_meta.vault_id, &final_root);
                if let Err(e) = advert::publish(&ads, &ad) {
                    warnings.push(format!(
                        "PM couldn't announce this vault to other accounts ({e}). They can \
                         still join it by picking the folder by hand."
                    ));
                }
            }
        }
    } else if old_meta.key_mode == KeyMode::Passphrase {
        // A genuine make-private (was Passphrase, now Device) — NOT a plain move of an
        // already-device vault, which must not trigger any of this owner-lockdown / advert
        // cleanup (it had no share to undo).
        // Withdraw the discovery marker and the linked-accounts sidecar — there is nothing
        // left for another account to join.
        if let Some(ads) = advert::ads_dir() {
            let _ = advert::retract(&ads, &new_meta.vault_id);
        }
        // A vault made private while it still sits in a SHARED folder is the dangerous case:
        // previously-linked accounts still hold their folder ACEs — so their access must be revoked or
        // they could delete its files, and read them once the owner chooses readable ones. Two steps are needed, because `restrict_to_owner` alone can't
        // do it: on Windows its `/grant:r me admins` only REPLACES the principals it names, so a
        // linked account's explicit (inheritable) ACE survives. So (1) strip inheritance + grant
        // owner-only, then (2) explicitly `revoke_access` each previously-linked principal by name —
        // read from the sidecar BEFORE it's deleted below. A vault already in the per-profile dir is
        // OS-isolated and needs nothing. Best-effort — warn, never fail the migration that already
        // committed (the DB re-key is the real protection either way).
        if !final_root.starts_with(&data_dir) {
            let linked = access::principals(&final_root, &new_meta.vault_id);
            let mut acl_failed = super::acl::restrict_to_owner(&final_root, &[]).err();
            for principal in &linked {
                if let Err(e) = super::acl::revoke_access(&final_root, principal) {
                    acl_failed.get_or_insert(e);
                }
            }
            if let Some(e) = acl_failed {
                eprintln!("vault: could not re-lock the now-private folder ({e})");
                warnings.push(format!(
                    "PM couldn't lock the folder back down to just you ({e}). Your notes there \
                     are encrypted, but other accounts can still change or delete the files. Move the \
                     vault somewhere private, or fix the folder's permissions by hand."
                ));
            }
        }
        let _ = std::fs::remove_file(final_root.join(access::ACCESS_FILENAME));
    }
    Ok(warnings)
}

/// The location-move half of a migration, verify-then-commit. Ordered so the destination
/// is proven usable by THIS process before anything commits: journal, close the source
/// connection, then (in [`perform_relocation`]) re-check the target, lock it down on the
/// near-empty dir, probe access, copy, probe again, open the real DB — and only then flip
/// the pointer (the commit) and drop the source. A pre-commit failure aborts with the
/// source vault intact and openable, and this reopens it so the session survives.
///
/// A failure that leaves no store open (the source wouldn't reopen, or the destination
/// wouldn't install after the commit) runs `on_left_closed`: the command returns before
/// `engage`, so this is where the profile's mods stop being served (I-30).
#[allow(clippy::too_many_arguments)]
pub(crate) fn relocate(
    state: &AppState,
    data_dir: &Path,
    from_root: &Path,
    to_root: &Path,
    new_meta: &VaultMeta,
    new_key: &Secret,
    lockdown: bool,
    on_left_closed: &dyn Fn(),
) -> Result<()> {
    let moved = relocate_and_reopen(
        state, data_dir, from_root, to_root, new_meta, new_key, lockdown,
    );
    if moved.is_err() && !state.is_unlocked() {
        on_left_closed();
    }
    moved
}

/// [`relocate`]'s move: close the store, move it, and open whichever store is then live.
fn relocate_and_reopen(
    state: &AppState,
    data_dir: &Path,
    from_root: &Path,
    to_root: &Path,
    new_meta: &VaultMeta,
    new_key: &Secret,
    lockdown: bool,
) -> Result<()> {
    refuse_while_owed(data_dir)?;
    {
        let conn = state.conn()?;
        // A shared vault that somebody took while this PM slept is theirs: nothing is written to it, and
        // the copy they are working on is not what gets moved. Before the journal, so nothing is owed.
        crate::lock_session::check_still_ours(state, from_root)?;
        state.add_to_vault_notice(forget_a_move(data_dir)?);
        write_journal(
            data_dir,
            &MigrationJournal {
                stage: MigrationStage::Relocating,
                started_at: chrono::Utc::now().to_rfc3339(),
                from_root: from_root.to_path_buf(),
                backup_dir: None,
                target_location: Some(to_root.to_path_buf()),
                instance: Some(state.instance_id.clone()),
                about: Some(JournalAbout {
                    vault_id: new_meta.vault_id.clone(),
                    shared: crate::lock_session::has_a_lock(state, from_root),
                }),
            },
        )?;
        // From here until the old place is empty, or the move has failed, the vault there can't be opened by
        // anybody else, however long this computer sleeps in between: what they did in it would be cleared
        // away with it. Behind the journal, for the launch that has to take it back.
        if let Err(e) = crate::lock_session::say_half_changed(state, from_root, true) {
            let _ = clear_journal(data_dir);
            return Err(e);
        }
        // Fold the WAL into the main DB so the copied file is complete (a move with no key
        // change skips Phase A's checkpoint), then close the connection to unlock the file.
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    drop(state.take_conn()?);

    // The lockdown closure applies the owner + linked-account ACL to the destination.
    // Linked principals are read from the SOURCE sidecar (it hasn't been copied yet); the
    // inheritable ACEs then propagate to every file the copy lands there. `lockdown == false`
    // (a device move, an in-profile target, or a platform with no ACL primitive) makes it a
    // no-op.
    let linked = if lockdown {
        access::principals(from_root, &new_meta.vault_id)
    } else {
        Vec::new()
    };
    let apply_lockdown = |dir: &Path| -> Result<()> {
        if lockdown {
            super::acl::restrict_to_owner(dir, &linked)
        } else {
            Ok(())
        }
    };

    match perform_relocation(
        data_dir,
        from_root,
        to_root,
        new_meta,
        new_key,
        &apply_lockdown,
        &LocksOfAMove {
            say_leaving: &|leaving| {
                crate::lock_session::say_half_changed(state, from_root, leaving)
            },
            arriving: (new_meta.key_mode == KeyMode::Passphrase)
                .then(|| crate::lock_session::me(state, data_dir)),
        },
    ) {
        Ok((conn, lock)) => {
            // The session goes over with the vault, so that its heartbeats do.
            if let Some(lock) = lock {
                crate::lock_session::go_over(state, to_root, lock);
            }
            let to_resolved = super::ResolvedVault {
                vault_root: to_root.to_path_buf(),
                db_path: to_root.join(DB_FILENAME),
                markdown_dir: to_root.join(MARKDOWN_DIRNAME),
            };
            let new_master = master_from_db_key_hex(new_key.expose())?;
            state.open_session(
                conn,
                VaultRuntime::build(&to_resolved, new_meta, &new_master),
            )?;
            Ok(())
        }
        Err(e) => {
            // Nothing committed. Reopen the SOURCE so the session survives the failed move —
            // Phase A already committed at `from_root`, so it's the live, openable vault
            // (shareable but still in the profile folder, which the wizard's Move step
            // finishes later). Best-effort: a failure here just means a restart is needed.
            //
            // Not one that somebody else has taken: it is theirs, and the next heartbeat finds that out and
            // draws the curtain.
            if crate::lock_session::check_still_ours(state, from_root).is_err() {
                return Err(e);
            }
            if let (Ok(conn), Ok(new_master)) = (
                db::open(&from_root.join(DB_FILENAME), new_key.expose()),
                master_from_db_key_hex(new_key.expose()),
            ) {
                let from_resolved = super::ResolvedVault {
                    vault_root: from_root.to_path_buf(),
                    db_path: from_root.join(DB_FILENAME),
                    markdown_dir: from_root.join(MARKDOWN_DIRNAME),
                };
                let _ = state.open_session(
                    conn,
                    VaultRuntime::build(&from_resolved, new_meta, &new_master),
                );
            }
            Err(e)
        }
    }
}

/// The testable core of a relocate (between closing the source connection and reopening at
/// the destination): re-check the target, lock it down, probe, copy, probe, open the real
/// DB, then commit the pointer and drop the source. Returns the opened destination
/// connection once committed, and the lock on it. On any PRE-commit failure it resets +
/// discards the partial destination and clears the journal — the source is untouched and the
/// pointer never moved. Takes paths + closures (not `AppState`), so it exercises in a tempdir.
fn perform_relocation(
    data_dir: &Path,
    from_root: &Path,
    to_root: &Path,
    new_meta: &VaultMeta,
    new_key: &Secret,
    apply_lockdown: &dyn Fn(&Path) -> Result<()>,
    locks: &LocksOfAMove,
) -> Result<(rusqlite::Connection, Option<lock::LockFile>)> {
    let nobody_moves = || {
        // Somebody else's word in the lock is left alone, and the journal with it, for the next launch.
        if (locks.say_leaving)(false).is_ok() {
            let _ = clear_journal(data_dir);
        }
    };
    // Re-check the target FIRST — the collision guard ran before Phase A (a rekey/convert
    // ago), so a concurrent wizard could have dropped its own vault here since. A foreign /
    // unreadable target is returned WITHOUT any cleanup touching it (it isn't ours), so we
    // can never strip a bystander vault's ACLs or files.
    let gone = match relocation_target_state(&load_meta(to_root), &new_meta.vault_id) {
        TargetState::ForeignVault | TargetState::Unreadable => Err(Error::Other(
            "another PM vault appeared in that folder while this move was preparing — nothing \
             was overwritten; pick a different folder and try again"
                .into(),
        )),
        state @ (TargetState::Vacant | TargetState::SameVault) => {
            check_the_way_in(from_root, to_root, state)
        }
    };
    let mut arriving = gone
        .and_then(|gone| locks.take_the_new_place(to_root, gone.as_ref()))
        .inspect_err(|_| nobody_moves())?;

    // Everything from here writes into `to_root`, which the marker now proves is ours — so
    // the shared error cleanup below may safely reset + discard it.
    let attempt = || -> Result<rusqlite::Connection> {
        // Drop the provenance marker BEFORE the copy, so even an interrupted copy is
        // positively discardable by recover() (or the abort path here).
        std::fs::write(to_root.join(VAULT_MARKER), marker_for(&new_meta.vault_id))
            .map_err(crate::error::io_at("prepare the vault folder", to_root))?;
        // Lock the near-empty destination down to its owner (FATAL now), then prove THIS
        // process can still open a handle into it — before copying a possibly-large vault.
        apply_lockdown(to_root)?;
        super::preflight::probe_dir_access(to_root)?;
        // Closing the store folds this into it. If something kept it from that, the copy would lack what is
        // in it, and the move ends with deleting it.
        let [_, wal, _] = store_files(from_root);
        if std::fs::metadata(&wal).is_ok_and(|wal| wal.len() > 0) {
            return Err(Error::Other(
                "something else still has the vault's database open, so PM can't move it yet. Close other \
                 programs that could be reading it (a backup, for one), then try again"
                    .into(),
            ));
        }
        // Copy, the full effective-access probe, then the real SQLCipher open — the deepest
        // pre-commit proof that the vault is genuinely usable at the destination.
        copy_vault_artifacts(from_root, to_root)?;
        super::preflight::probe_vault_access(to_root)?;
        let conn = db::open(&to_root.join(DB_FILENAME), new_key.expose())?;
        // Both places are still this PM's: a PM that doesn't know the word in the lock can have taken
        // either while this computer slept.
        (locks.say_leaving)(true)?;
        locks.check_the_new_place(to_root)?;
        // Commit: flip the pointer. After this the move is done.
        pointer::store(data_dir, &pointer::VaultPointer::new(to_root.to_path_buf()))?;
        Ok(conn)
    };

    let work = || match attempt() {
        Ok(conn) => {
            // Committed. EVERYTHING here is best-effort — the pointer already flipped, so a
            // failure now must not turn a successful move into a reported error (which would
            // route the caller into the abort path and reopen the already-deleted source).
            // `clear_journal` therefore swallows its error like its two siblings below (a stale
            // journal is harmless: recover()'s Relocating→now==target arm finishes the cleanup
            // on the next launch).
            //
            // Asked again right before the delete. If somebody has the old place by now, it stays theirs.
            match (locks.say_leaving)(true) {
                Ok(()) => delete_vault_artifacts(from_root),
                Err(e) => eprintln!("vault: the vault at the old place was left there: {e}"),
            }
            let _ = std::fs::remove_file(to_root.join(VAULT_MARKER));
            // The lock file itself goes when the session leaves it for the new place's.
            nobody_moves();
            Ok(conn)
        }
        Err(e) => {
            // Nothing committed. Undo the destination we started: reset a possibly-botched
            // lockdown so the partial copy is deletable, discard it (marker-gated), and clear
            // the journal (the pointer never moved, so a leftover would only cause a spurious
            // repair prompt on next boot). Unless it is somebody else's now.
            if locks.check_the_new_place(to_root).is_ok() {
                let _ = super::acl::reset_inheritance(to_root);
                discard_partial_target(to_root, Some(&new_meta.vault_id));
            }
            nobody_moves();
            Err(e)
        }
    };
    let (moved, _) = crate::lock_session::while_beating(to_root, arriving.as_mut(), work);
    if let (Err(_), Some(ours)) = (&moved, &arriving) {
        let _ = lock::release(to_root, &ours.instance_id);
        // Where the lock kept the folder from being empty.
        let _ = std::fs::remove_dir(to_root);
    }
    moved.map(|conn| (conn, arriving))
}

/// The lock files at the two ends of a move.
struct LocksOfAMove<'a> {
    /// Says in the lock at the old place that nobody may open the vault there, or that they may again. It
    /// is refused when somebody else has the vault, so it is asked again before each step that can't be
    /// taken back. Nothing to say for a vault nobody else can open.
    say_leaving: &'a dyn Fn(bool) -> Result<()>,
    /// Who takes the lock at the new place, before anything is written there. `None` for a vault nobody
    /// else can open.
    arriving: Option<lock::Me>,
}

impl LocksOfAMove<'_> {
    /// `gone` is what a holder that has gone left there.
    fn take_the_new_place(
        &self,
        to_root: &Path,
        gone: Option<&lock::LockFile>,
    ) -> Result<Option<lock::LockFile>> {
        std::fs::create_dir_all(to_root)
            .map_err(crate::error::io_at("prepare the vault folder", to_root))?;
        let Some(me) = &self.arriving else {
            if gone.is_some() {
                lock::take_away(to_root, gone)?;
            }
            return Ok(None);
        };
        match lock::take(to_root, me, gone)? {
            Some(ours) => Ok(Some(ours)),
            None => Err(somebody_is_there()),
        }
    }

    fn check_the_new_place(&self, to_root: &Path) -> Result<()> {
        match &self.arriving {
            Some(me) if !lock::is_still_with(to_root, &me.instance_id)? => Err(somebody_is_there()),
            _ => Ok(()),
        }
    }
}

fn somebody_is_there() -> Error {
    Error::Other(
        "PM has that folder open in another account, or was changing a vault in it. Close PM there, or \
         pick another folder"
            .into(),
    )
}

/// Three more things that keep a vault from being moved to `target`, which is empty or has a copy of it.
///
/// There are files there that the move would write over, and delete if it fails. That goes for what an earlier
/// move left half-done as well, whatever its marker says: somebody can have worked in it since, or it has the
/// only store there is by now. Otherwise the next launch clears it ([`recover`]) if its drive is there then.
///
/// It is the folder it is in, by another name (a link, another case): copying a file onto itself empties
/// it. Or there is a lock file, which could keep everybody out of the vault for good once it is there. In
/// a folder without a vault that speaks of nothing, unless somebody is there now. Hands back the lock of a
/// holder that has gone, for the move to take. Can take half a minute, to be certain of that.
fn check_the_way_in(
    from: &Path,
    target: &Path,
    state: TargetState,
) -> Result<Option<lock::LockFile>> {
    if same_dir(from, target) {
        return Err(Error::Other(
            "that is the folder the vault is in already".into(),
        ));
    }
    let has_files = store_files(target).iter().any(|file| file.exists())
        || kept::may_hold_a_file(&target.join(MARKDOWN_DIRNAME));
    if state == TargetState::SameVault || has_files {
        return Err(Error::Other(format!(
            "{} has the files of a vault in it already, or a folder called \"{MARKDOWN_DIRNAME}\" with \
             something in it, and moving this vault there would replace them. Pick another folder, or move \
             them out of there first",
            target.display()
        )));
    }
    match lock::standing_for_sure(target, "a move")? {
        lock::Standing::Free => Ok(None),
        lock::Standing::HeldByStale(lock) => Ok(Some(lock)),
        lock::Standing::HeldByLive(lock)
            if lock.half_changed && !lock::is_being_written(target)? =>
        {
            Ok(Some(lock))
        }
        _ => Err(somebody_is_there()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_dir_survives_a_target_that_was_never_created() {
        let tmp = tempfile::tempdir().unwrap();
        let real = tmp.path().join("vault");
        std::fs::create_dir_all(&real).unwrap();

        // A real directory equals itself however it is spelled — this is the whole point on
        // macOS, where /var and /private/var name one directory and APFS is case-folding.
        assert!(same_dir(&real, &real));
        assert!(same_dir(&real, &tmp.path().join("vault")));
        // Two different real directories are not the same one.
        let other = tmp.path().join("elsewhere");
        std::fs::create_dir_all(&other).unwrap();
        assert!(!same_dir(&real, &other));

        // The load-bearing case: an aborted relocation usually never created the target, so
        // `canonicalize` FAILS there. That must read as "did not commit" (take the
        // marker-gated discard arm), never as an error that bails and leaves the journal to
        // replay on every boot forever.
        let never_made = tmp.path().join("was-never-created");
        assert!(!same_dir(&real, &never_made));
        // …and a path equal to itself still matches even when neither side resolves, so a
        // committed move to an unreadable location isn't mistaken for an abort.
        assert!(same_dir(&never_made, &never_made));
    }

    /// A vault change never starts over something else that has the index, and says what that is.
    #[test]
    fn a_vault_change_refuses_while_something_else_has_the_index() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        for (holder, words) in [
            (IndexHolder::Rebuild, "rebuilding the search index"),
            (IndexHolder::Saving, "saving a document"),
        ] {
            let _held = state.claim_index(holder).unwrap();
            let Err(e) = claim_vault_change(&state) else {
                panic!("the vault would change under {holder:?}");
            };
            assert!(e.to_string().contains(words), "{e}");
        }
        let claim = claim_vault_change(&state).unwrap();
        assert_eq!(state.index_holder(), Some(IndexHolder::VaultChange));
        assert!(
            state.rebuild_running(),
            "so a Rebuild and a sync stand down"
        );
        drop(claim);
        assert!(!state.rebuild_running());
    }

    /// The claim is taken once, before anything is looked at, and lives to the end: the move, which
    /// comes after the key change, is under it too. Held to that by text, because the function takes the
    /// app's handle.
    #[test]
    fn the_whole_migration_is_under_one_claim() {
        let source = include_str!("migrate.rs");
        let from = source.find("pub(crate) fn migrate_vault<'a>(").unwrap();
        let body = &source[from..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let claimed = body
            .find("let claim = claim_vault_change(state)?;")
            .unwrap();
        assert!(claimed < body.find("resolve(app)").unwrap());
        // The page is covered after everything a change is refused for, and before all that changes
        // anything or takes the store.
        let covers = body.find("TellTheWindows::about_a_change(app)").unwrap();
        for refuses in [
            "check_the_way_in(",
            "preflight_share_target(",
            "plan_new_key_and_meta(",
        ] {
            assert!(body.find(refuses).unwrap() < covers, "{refuses}");
        }
        for changes in ["change_in_place(", "relocate("] {
            assert!(covers < body.find(changes).unwrap(), "{changes}");
        }
        // And a quit that began before the page was covered is asked about after.
        assert!(covers < body.find("suspend::is_quitting()").unwrap());
        assert!(body.contains("let _claim = if needs_inplace {"));
        assert!(!body.contains("drop(_claim)") && !body.contains("drop(claim)"));
    }

    /// Whoever opens another vault lets what works on the open one finish first, or is told what it is.
    /// And never while a rollback is owed, by this run of PM or an earlier one.
    #[test]
    fn a_switch_of_vaults_waits_for_the_open_one_and_for_a_rollback() {
        use crate::vault::hold::HeldFor;
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let data_dir = dir.path().join("data");
        let refused = || {
            claim_vault_switch(&state, &data_dir)
                .map(drop)
                .unwrap_err()
                .to_string()
        };
        let import = state.hold_vault(HeldFor::Import).unwrap();
        assert!(refused().contains("adding files"));
        drop(import);
        drop(claim_vault_switch(&state, &data_dir).unwrap());

        let mut journal = MigrationJournal {
            stage: MigrationStage::Markdown,
            started_at: "2026-12-24T00:00:00Z".into(),
            from_root: dir.path().join("shared"),
            backup_dir: Some(backup_dir(&data_dir)),
            target_location: None,
            instance: None,
            about: None,
        };
        write_journal(&data_dir, &journal).unwrap();
        // An older build's. Its backup already gone: that change was done.
        drop(claim_vault_switch(&state, &data_dir).unwrap());
        std::fs::create_dir_all(backup_dir(&data_dir)).unwrap();
        assert!(refused().contains("Restart PM"));
        assert!(state.index_holder().is_none(), "and nothing is left held");
        journal.stage = MigrationStage::Relocating;
        write_journal(&data_dir, &journal).unwrap();
        drop(claim_vault_switch(&state, &data_dir).unwrap());
    }

    /// The commands that open another vault, or this one again, need the app's handle: held by text to
    /// the claim above, before they close or open a store.
    #[test]
    fn every_way_to_another_vault_is_under_the_claim() {
        let vaults = include_str!("../commands/vaults.rs");
        let vaults = &vaults[..vaults.find("#[cfg(test)]").unwrap()];
        let mut found = Vec::new();
        for body in vaults.split("\n}\n") {
            let swaps = [
                "take_conn()",
                "open_own_vault(&",
                "open_own_vault(app,",
                "open_with_kept_key(",
                "open_here(",
            ];
            let Some(at) = swaps.iter().filter_map(|s| body.find(s)).min() else {
                continue;
            };
            let name = body[..at].rsplit("fn ").next().unwrap();
            let name = name.split('(').next().unwrap().to_owned();
            // Made here, or handed over by whoever made it.
            let claimed = ["migrate::claim_vault_", "claim: crate::IndexClaim<"]
                .iter()
                .find_map(|claim| body.find(claim));
            assert!(claimed.is_some_and(|claimed| claimed < at), "{name}");
            found.push(name);
        }
        assert_eq!(found.len(), 9, "{found:?}");
        // The other place is a take-over.
        let session = include_str!("../lock_session.rs");
        let takes = "    let took = take_over(app, root);\n    drop(claim);";
        let before = &session[..session.find(takes).unwrap()];
        let caller = before.rsplit("\nfn ").next().unwrap();
        assert!(caller.contains("migrate::claim_vault_switch("));
    }

    /// A store is opened by [`crate::lock_session::open_here`] or not at all, which looks at the lock before:
    /// opening it writes to it. By text, over every place in the app that opens the vault PM is about to
    /// use.
    #[test]
    fn no_store_is_opened_before_the_lock_is_taken() {
        let sources = [
            ("lib.rs", include_str!("../lib.rs")),
            ("vaults.rs", include_str!("../commands/vaults.rs")),
            ("backups.rs", include_str!("../commands/backups.rs")),
            ("lock_session.rs", include_str!("../lock_session.rs")),
        ];
        let mut opens = Vec::new();
        for (name, source) in sources {
            let source = source.split("#[cfg(test)]\nmod ").next().unwrap();
            for (at, _) in source.match_indices("vault::open_") {
                let line = source[at..].split('(').next().unwrap();
                let body = &source[..at];
                let body = &body[body.rfind("\nfn ").max(body.rfind("\npub ")).unwrap()..];
                opens.push((name, line, body.contains("attach_profile_here(app: ")));
                // Inside what is handed to it.
                let handed = body.contains("open_here(&app")
                    || body.contains("attach_profile_here(&app")
                    || body.starts_with("\nfn open_store(");
                // A restored copy nobody else knows of yet.
                assert!(handed || name == "backups.rs", "{name}: {line}");
            }
        }
        assert_eq!(opens.len(), 4, "{opens:?}");
    }

    /// The windows are told that a change began and how it ended, once for several in a row, and a panic
    /// doesn't leave them covered.
    #[test]
    fn the_windows_are_told_how_a_change_ended() {
        use VaultChangeStatus::{Changing, Failed, Still};
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let told = std::sync::Mutex::new(Vec::new());
        let tell = || TellTheWindows::by(&state, |status| told.lock().unwrap().push(status));
        assert_eq!(change_status(&state), Still);
        {
            let _both = tell();
            drop(tell());
            assert_eq!(change_status(&state), Changing);
            drop(tell());
        }
        assert_eq!(change_status(&state), Still);
        let last = told.lock().unwrap().pop();
        assert_eq!(last, Some(Still));
        assert!(told.lock().unwrap().iter().all(|s| *s == Changing));

        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _windows = tell();
            panic!("on purpose");
        }));
        assert_eq!(change_status(&state), Still);

        let windows = tell();
        claim_vault_change(&state).unwrap().keep_until_restart();
        drop(windows);
        assert_eq!(told.lock().unwrap().last(), Some(&Failed));
        assert_eq!(change_status(&state), Failed);
    }

    /// Asked to quit during a change, however often, PM says so once and does it once, when all of it is
    /// over. With none running a quit isn't held.
    #[tokio::test]
    async fn a_quit_waits_for_a_change_and_no_longer() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let (told, waits) = (std::cell::RefCell::new(Vec::new()), std::cell::Cell::new(0));
        let quit = || {
            hold_quit(
                &state,
                || told.borrow_mut().push(change_status(&state)),
                || waits.set(waits.get() + 1),
            )
        };
        assert!(!quit());
        let windows = TellTheWindows::by(&state, |_| ());
        assert!(quit() && quit() && quit());
        assert_eq!(told.take(), [VaultChangeStatus::Closing; 3]);
        assert_eq!(waits.get(), 1);
        let over = until_changed(&state);
        tokio::pin!(over);
        let soon = std::time::Duration::from_millis(300);
        assert!(tokio::time::timeout(soon, &mut over).await.is_err());
        drop(windows);
        tokio::time::timeout(std::time::Duration::from_secs(10), over)
            .await
            .expect("and then PM closes");
        assert!(!quit(), "the next look finds nothing in the way");
        assert_eq!(change_status(&state), VaultChangeStatus::Still);
        // One that stopped half-way isn't running any more.
        let windows = TellTheWindows::by(&state, |_| ());
        claim_vault_change(&state).unwrap().keep_until_restart();
        drop(windows);
        assert!(!quit());
    }

    /// What a move or a rollback copies is on disk before what it was copied from goes. (The settings and
    /// the other small files are written by `write_atomic`, which flushes them.)
    #[cfg(unix)]
    #[test]
    fn a_copied_vault_is_flushed() {
        use crate::vault::SYNCED;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("from");
        build_test_vault(&root, &"ab".repeat(32));
        std::fs::write(root.join(MARKDOWN_DIRNAME).join("a.md"), "Fish.").unwrap();
        SYNCED.with_borrow_mut(Vec::clear);
        let to = dir.path().join("to");
        copy_vault_artifacts(&root, &to).unwrap();
        SYNCED.with_borrow(|seen| {
            let folder = to.join(MARKDOWN_DIRNAME);
            for path in [
                to.join(DB_FILENAME),
                folder.join("a.md"),
                folder,
                to.clone(),
            ] {
                assert!(seen.contains(&path), "{}", path.display());
            }
        });
    }

    fn plan(mode: KeyMode, pass: Option<&str>, md: MarkdownEncryption) -> MigrationPlan {
        MigrationPlan {
            target_key_mode: mode,
            new_passphrase: pass.map(|p| zeroize::Zeroizing::new(p.to_string())),
            target_markdown: md,
            target_location: None,
            // The default everywhere: a re-key carries its owner forward. `Claim` is reached only
            // through the confirmed-takeover branch of `change_vault_passphrase`.
            owner: OwnerOnRekey::Keep,
            clean_up: false,
            new_lock: None,
        }
    }

    #[test]
    fn debug_redacts_the_passphrase() {
        // I-03: a plan must never print its passphrase, even if a `{:?}` ends up in a log line — the
        // derived Debug this replaces would have leaked it verbatim.
        let p = plan(
            KeyMode::Passphrase,
            Some("hunter2-super-secret"),
            MarkdownEncryption::XChaCha20Poly1305,
        );
        let rendered = format!("{p:?}");
        assert!(
            !rendered.contains("hunter2"),
            "the passphrase must be redacted in Debug output: {rendered}"
        );
        assert!(rendered.contains("<redacted>"));
        // A plan with no passphrase renders it as None, not "<redacted>".
        let none = format!(
            "{:?}",
            plan(KeyMode::Device, None, MarkdownEncryption::None)
        );
        assert!(none.contains("new_passphrase: None"));
    }

    /// A copy that was put aside keeps its key, whatever a change writes or clears under the id they share.
    #[cfg(not(windows))]
    #[test]
    fn a_change_of_the_key_leaves_a_copy_its_own() {
        secrets::pretend_keychain();
        for mode in [KeyMode::Passphrase, KeyMode::Device] {
            let data = tempfile::tempdir().unwrap();
            let mut meta = VaultMeta::new_device();
            store_meta(&data.path().join("vault-copy-kept-2026-12-25-1"), &meta).unwrap();
            let (its_own, new) = ("66".repeat(32), "77".repeat(32));
            secrets::set_cached_vault_key(&meta.vault_id, &its_own).unwrap();
            meta.key_mode = mode;
            let (old, new) = (Secret::from(its_own.as_str()), Secret::from(new.as_str()));
            update_keychain(data.path(), &meta, &old, &new, (false, false)).unwrap();
            let kept = secrets::kept_vault_keys(&meta.vault_id);
            assert_eq!(kept.len(), 1, "{mode:?}");
            assert_eq!(kept[0].expose(), its_own);
        }
    }

    /// A private vault from a backup is open under the key that came with it, which only the cache has.
    /// Encrypting its files, or no longer, doesn't change that key and must not lose it.
    #[cfg(not(windows))]
    #[test]
    fn a_change_that_keeps_the_key_leaves_the_cached_one() {
        secrets::pretend_keychain();
        let data = tempfile::tempdir().unwrap();
        let mut meta = VaultMeta::new_device();
        let from_the_backup = "88".repeat(32);
        secrets::set_cached_vault_key(&meta.vault_id, &from_the_backup).unwrap();
        for md in [
            MarkdownEncryption::XChaCha20Poly1305,
            MarkdownEncryption::None,
        ] {
            let old = current_key_hex(&meta).unwrap();
            let (new, after) =
                plan_new_key_and_meta(&meta, &plan(KeyMode::Device, None, md)).unwrap();
            assert_eq!(after.markdown.encryption, md);
            update_keychain(data.path(), &after, &old, &new, (false, false)).unwrap();
            assert_eq!(current_key_hex(&after).unwrap().expose(), from_the_backup);
            meta = after;
        }
    }

    /// A clean-up gives a private vault a key that nothing had before, and leaves its files as they are.
    #[test]
    fn a_clean_up_makes_a_new_key() {
        let mut meta = VaultMeta::new_device();
        meta.meta_mac = Some("ab".into());
        for md in [
            MarkdownEncryption::XChaCha20Poly1305,
            MarkdownEncryption::None,
        ] {
            let mut plan = plan(KeyMode::Device, None, md);
            plan.clean_up = true;
            let (one, after) = plan_new_key_and_meta(&meta, &plan).unwrap();
            let (two, _) = plan_new_key_and_meta(&meta, &plan).unwrap();
            assert_eq!(one.expose().len(), 64);
            assert_ne!(one.expose(), two.expose());
            assert_eq!(after.markdown.encryption, md);
            assert_eq!(after.vault_id, meta.vault_id);
            // By which a launch knows that the change was done.
            assert_ne!(after, meta);
        }
    }

    #[test]
    fn a_new_passphrase_is_keyed_to_the_exact_bytes_the_user_typed() {
        // The lockout #298 was meant to close and didn't: this site trimmed before deriving
        // while every read path (unlock, adopt, restore) hashes raw, so a vault created or
        // re-keyed with a padded passphrase was keyed to a string its owner could never
        // retype. Nothing on disk records which form built a key, and the creator's cached
        // key hides it until someone actually types the passphrase — a second account
        // joining, or an unlock after "forget passphrase here". kdf.rs's Rule-1 test guards
        // `derive_master` itself and so cannot see a trim in a CALLER; this one can.
        //
        // Deliberately expensive (~6s measured): it drives the REAL create path, so it pays a
        // full `kdf::calibrate` — a dozen-odd Argon2 derivations each targeting 350ms — plus two
        // more to check the result. `new_passphrase_for` locks the same rule in microseconds; this
        // one exists to prove the wiring underneath it (that prepare_shareable really keys the meta
        // and verifier to those bytes), which is worth the seconds for the vault's master key.
        let padded = "  correct horse battery staple  ";
        let dir = tempfile::tempdir().unwrap();
        let old = super::super::ensure_device_meta(dir.path()).unwrap();
        let (key, meta) = plan_new_key_and_meta(
            &old,
            &plan(
                KeyMode::Passphrase,
                Some(padded),
                MarkdownEncryption::XChaCha20Poly1305,
            ),
        )
        .unwrap();

        // What unlock does, verbatim: derive from the exact bytes, check the verifier.
        let typed = crate::vault::derive_master_from_passphrase(&meta, padded).unwrap();
        assert!(
            crate::vault::verifier::check(meta.verifier.as_ref().unwrap(), &typed).unwrap(),
            "the passphrase the user typed must open the vault it just created"
        );
        assert_eq!(key.expose(), crate::vault::db_key_hex(&typed).expose());

        // ...and the trimmed form — what the bug keyed it to — must NOT be the key.
        let trimmed = crate::vault::derive_master_from_passphrase(&meta, padded.trim()).unwrap();
        assert_ne!(key.expose(), crate::vault::db_key_hex(&trimmed).expose());

        // The re-key keeps the vault's identity (prepare_shareable's contract).
        assert_eq!(meta.vault_id, old.vault_id);
    }

    #[test]
    fn private_meta_sheds_shareable_attributes_including_owner_sid() {
        // Making a vault private (make-private, or a cross-machine restore adopted as private) must
        // drop every passphrase-vault attribute — crucially `owner_sid`, a machine/account-scoped SID
        // that off its origin account would gate connector setup against a foreign owner. Pure, so it
        // needs no keychain.
        let mut shareable = VaultMeta::new_device();
        shareable.key_mode = KeyMode::Passphrase;
        shareable.owner_sid = Some("S-1-5-21-1111111111-2222222222-3333333333-1001".into());
        shareable.ownership_transfer = Some(super::super::OwnershipTransfer {
            from_sid: Some("S-1-5-21-1111111111-2222222222-3333333333-1002".into()),
            to_sid: shareable.owner_sid.clone(),
            at: "2026-01-02T03:04:05+00:00".into(),
        });
        shareable.markdown.encryption = MarkdownEncryption::XChaCha20Poly1305;

        let priv_meta = private_meta(&shareable, MarkdownEncryption::None);
        assert_eq!(priv_meta.key_mode, KeyMode::Device);
        assert_eq!(
            priv_meta.owner_sid, None,
            "a device vault carries no owner SID"
        );
        assert_eq!(
            priv_meta.ownership_transfer, None,
            "and no record of a takeover of a share that no longer exists"
        );
        assert!(priv_meta.kdf.is_none());
        assert!(priv_meta.verifier.is_none());
        assert!(
            priv_meta.meta_mac.is_none(),
            "the cloned MAC is dropped so the next open stamps a fresh one"
        );
        assert_eq!(priv_meta.markdown.encryption, MarkdownEncryption::None);
        assert_eq!(
            priv_meta.vault_id, shareable.vault_id,
            "the vault identity is preserved"
        );
    }

    #[test]
    fn new_passphrase_for_hands_over_the_exact_bytes_and_blank_means_no_re_key() {
        // kdf.rs Rule 1 at the one site that broke it, locked without deriving a key. The first
        // assertion is the whole regression: padding must reach the KDF, not a trimmed copy.
        let md = MarkdownEncryption::XChaCha20Poly1305;
        let padded = plan(KeyMode::Passphrase, Some("  correct horse  "), md);
        assert_eq!(new_passphrase_for(&padded), Some("  correct horse  "));

        // The trim that survives: it classifies, it never edits. Blank in any form means "no new
        // passphrase" (a move with no re-key), exactly as before the fix.
        assert_eq!(
            new_passphrase_for(&plan(KeyMode::Passphrase, Some("   "), md)),
            None
        );
        assert_eq!(
            new_passphrase_for(&plan(KeyMode::Passphrase, Some(""), md)),
            None
        );
        assert_eq!(
            new_passphrase_for(&plan(KeyMode::Passphrase, None, md)),
            None
        );
    }

    #[test]
    fn a_device_vault_with_a_blank_passphrase_is_told_to_supply_one() {
        // Not the "no re-key" branch (that one needs a Passphrase old_meta and a keychain): this
        // pins the OTHER half of the None arm — a device vault asked to go shareable with nothing
        // to derive from must refuse, never silently key itself to "   " or to the device key.
        let dir = tempfile::tempdir().unwrap();
        let device = super::super::ensure_device_meta(dir.path()).unwrap();
        let err = plan_new_key_and_meta(
            &device,
            &plan(
                KeyMode::Passphrase,
                Some("   "),
                MarkdownEncryption::XChaCha20Poly1305,
            ),
        )
        .unwrap_err();
        assert!(err.to_string().contains("passphrase is required"));
    }

    #[test]
    fn shareable_target_must_encrypt_markdown() {
        // The security invariant: passphrase mode with plaintext Markdown is rejected.
        assert!(
            plan(KeyMode::Passphrase, Some("pw"), MarkdownEncryption::None)
                .validate()
                .is_err()
        );
        // Passphrase mode with encryption on is valid — even without a *new* passphrase
        // (that's a move of an already-shareable vault; presence is checked downstream).
        assert!(plan(
            KeyMode::Passphrase,
            None,
            MarkdownEncryption::XChaCha20Poly1305
        )
        .validate()
        .is_ok());
        assert!(plan(
            KeyMode::Passphrase,
            Some("pw"),
            MarkdownEncryption::XChaCha20Poly1305
        )
        .validate()
        .is_ok());
    }

    #[test]
    fn device_target_has_no_extra_requirements() {
        // Going private (device) doesn't require a passphrase, with or without markdown.
        assert!(plan(KeyMode::Device, None, MarkdownEncryption::None)
            .validate()
            .is_ok());
        assert!(
            plan(KeyMode::Device, None, MarkdownEncryption::XChaCha20Poly1305)
                .validate()
                .is_ok()
        );
    }

    #[test]
    fn journal_round_trips_and_clears() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read_journal(dir.path()).unwrap().is_none());
        let j = MigrationJournal {
            stage: MigrationStage::Rekeying,
            started_at: "2026-06-24T00:00:00Z".into(),
            from_root: dir.path().join("vault"),
            backup_dir: Some(dir.path().join("backup")),
            target_location: None,
            instance: Some("this run".into()),
            about: Some(JournalAbout {
                vault_id: "a-vault".into(),
                shared: true,
            }),
        };
        write_journal(dir.path(), &j).unwrap();
        assert_eq!(read_journal(dir.path()).unwrap().as_ref(), Some(&j));
        // An older build's has no more than this in it.
        std::fs::write(
            journal_path(dir.path()),
            r#"{"stage":"markdown","started_at":"2026-06-24T00:00:00Z","from_root":"/v","backup_dir":"/b"}"#,
        )
        .unwrap();
        let older = read_journal(dir.path()).unwrap().unwrap();
        assert_eq!((older.stage, older.about), (MigrationStage::Markdown, None));
        clear_journal(dir.path()).unwrap();
        assert!(read_journal(dir.path()).unwrap().is_none());
        // Clearing again is a no-op, not an error.
        clear_journal(dir.path()).unwrap();
    }

    #[test]
    fn clearing_the_journal_at_the_wrong_dir_strands_it() {
        // B1-4 regression: the journal lives at the DATA DIR, not the vault root. For a relocated
        // vault the two differ, so clearing it at the vault root (the old `wipe` bug) is a silent
        // no-op that leaves a stale journal to drive `recover()` on the next launch. This pins the
        // path-sensitivity the wipe fix relies on: only clearing at the data dir removes it.
        let data_dir = tempfile::tempdir().unwrap();
        let vault_root = tempfile::tempdir().unwrap(); // a relocated vault's root ≠ the data dir
        let j = MigrationJournal {
            stage: MigrationStage::Rekeying,
            started_at: "2026-06-24T00:00:00Z".into(),
            from_root: vault_root.path().to_path_buf(),
            backup_dir: Some(backup_dir(data_dir.path())),
            target_location: None,
            instance: None,
            about: None,
        };
        write_journal(data_dir.path(), &j).unwrap();

        clear_journal(vault_root.path()).unwrap(); // the old bug: clears the wrong directory
        assert!(
            read_journal(data_dir.path()).unwrap().is_some(),
            "clearing at the vault root leaves the data-dir journal behind"
        );

        clear_journal(data_dir.path()).unwrap(); // the fix: clear at the data dir
        assert!(
            read_journal(data_dir.path()).unwrap().is_none(),
            "clearing at the data dir removes the journal"
        );
    }

    #[test]
    fn relocation_target_state_classifies_all_four_ways() {
        // The collision-guard matrix: vacant and same-vault targets are safe; a foreign
        // vault or an unreadable target must refuse the move.
        let own = "vault-own";
        let mut foreign = VaultMeta::new_device();
        foreign.vault_id = "vault-foreign".into();
        let mut same = VaultMeta::new_device();
        same.vault_id = own.into();

        assert_eq!(relocation_target_state(&Ok(None), own), TargetState::Vacant);
        assert_eq!(
            relocation_target_state(&Ok(Some(same)), own),
            TargetState::SameVault
        );
        assert_eq!(
            relocation_target_state(&Ok(Some(foreign)), own),
            TargetState::ForeignVault
        );
        assert_eq!(
            relocation_target_state(&Err(Error::Other("access denied".into())), own),
            TargetState::Unreadable
        );
    }

    #[test]
    fn vault_artifacts_carry_every_sidecar() {
        // A move must take the WHOLE artifact set, and a delete must remove it. The set drifted
        // once: the two encrypted sidecars were vault members to the backup packer and the wipe
        // but not to these two helpers, so every move stranded readable ciphertext at the old
        // root. Anything the backup packs, these must carry.
        let root = tempfile::tempdir().unwrap();
        let from = root.path().join("old");
        let to = root.path().join("new");
        std::fs::create_dir_all(&from).unwrap();
        std::fs::write(from.join(DB_FILENAME), b"db").unwrap();
        std::fs::write(from.join(access::ACCESS_FILENAME), b"{}").unwrap();
        std::fs::write(from.join(crate::entities::RULES_FILENAME), b"rules").unwrap();
        std::fs::write(from.join(crate::index_only::MANIFEST_FILENAME), b"index").unwrap();

        copy_vault_artifacts(&from, &to).unwrap();
        for name in [
            access::ACCESS_FILENAME,
            crate::entities::RULES_FILENAME,
            crate::index_only::MANIFEST_FILENAME,
        ] {
            assert!(to.join(name).exists(), "{name} must travel with the vault");
        }

        // The source is untouched until the caller commits the move.
        assert!(from.join(crate::entities::RULES_FILENAME).exists());

        delete_vault_artifacts(&from);
        for name in [
            access::ACCESS_FILENAME,
            crate::entities::RULES_FILENAME,
            crate::index_only::MANIFEST_FILENAME,
        ] {
            assert!(
                !from.join(name).exists(),
                "{name} must not be stranded at the old root"
            );
        }
    }

    #[test]
    fn a_vault_with_no_sidecars_still_moves() {
        // Every sidecar is optional (a vault that never minted an entity has no rules file).
        // A missing one must not fail the move — copy_file_verified would error on absent input.
        let root = tempfile::tempdir().unwrap();
        let from = root.path().join("old");
        let to = root.path().join("new");
        std::fs::create_dir_all(&from).unwrap();
        std::fs::write(from.join(DB_FILENAME), b"db").unwrap();

        copy_vault_artifacts(&from, &to).unwrap();
        assert!(to.join(DB_FILENAME).exists());
        assert!(!to.join(crate::entities::RULES_FILENAME).exists());
    }

    #[test]
    fn delete_vault_artifacts_spares_the_writer_lock() {
        // The lock is NOT ours to delete: this helper also runs from boot recovery, where
        // another instance may hold the lock on a shared root. Removing a foreign lock would
        // invite two writers into one vault. The ephemeral baton files do go.
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join(DB_FILENAME), b"db").unwrap();
        std::fs::write(root.path().join("vault.lock"), b"held").unwrap();

        delete_vault_artifacts(root.path());
        assert!(
            root.path().join("vault.lock").exists(),
            "a foreign writer lock must survive an artifact delete"
        );
    }

    #[test]
    fn backup_dir_hangs_off_the_data_dir() {
        // The backup folder is a single reused expression under the data dir (migration + wipe).
        let data_dir = tempfile::tempdir().unwrap();
        assert_eq!(
            backup_dir(data_dir.path()),
            data_dir.path().join(MIGRATION_BACKUP_DIR)
        );
    }

    /// Build a minimal, openable device vault at `root` keyed with `key_hex`, for the
    /// perform_relocation round-trip tests (a real SQLCipher DB + meta + Markdown dir).
    fn build_test_vault(root: &Path, key_hex: &str) -> VaultMeta {
        std::fs::create_dir_all(root.join(MARKDOWN_DIRNAME)).unwrap();
        let conn = db::open(&root.join(DB_FILENAME), key_hex).unwrap();
        conn.execute_batch("CREATE TABLE t (v INTEGER); INSERT INTO t VALUES (7);")
            .unwrap();
        drop(conn);
        let meta = VaultMeta::new_device();
        store_meta(root, &meta).unwrap();
        meta
    }

    #[test]
    fn perform_relocation_commits_then_drops_the_source() {
        // The verify-then-commit happy path: with a no-op lockdown the destination is
        // built, probed, opened, and committed — pointer flipped, source removed, marker
        // and journal gone, and the destination opens with the same key.
        let dd = tempfile::tempdir().unwrap();
        let src = dd.path().join("src");
        let dst = dd.path().join("dst");
        let key = "ab".repeat(32); // 64 hex chars
        let meta = build_test_vault(&src, &key);
        let secret = Secret::from(key.clone());
        write_journal(
            dd.path(),
            &MigrationJournal {
                stage: MigrationStage::Relocating,
                started_at: "2026-07-13T00:00:00Z".into(),
                from_root: src.clone(),
                backup_dir: None,
                target_location: Some(dst.clone()),
                instance: None,
                about: None,
            },
        )
        .unwrap();

        let noop = |_: &Path| -> Result<()> { Ok(()) };
        // Asked for the old place right before the commit and right before the delete, and let go of when it
        // is empty.
        let said = std::cell::RefCell::new(Vec::new());
        let say = |leaving: bool| {
            let committed = pointer::load(dd.path())?.is_some();
            let there = src.join(DB_FILENAME).exists();
            said.borrow_mut().push((leaving, committed, there));
            Ok(())
        };
        let locks = LocksOfAMove {
            say_leaving: &say,
            arriving: Some(lock::Me::for_tests("me", "Me")),
        };
        let (conn, ours) = perform_relocation(dd.path(), &src, &dst, &meta, &secret, &noop, &locks)
            .expect("commit");
        drop(conn);
        assert_eq!(
            said.take(),
            [
                (true, false, true),
                (true, true, true),
                (false, true, false)
            ]
        );
        assert_eq!(
            lock::read_lock(&dst).unwrap(),
            ours,
            "with this PM's lock on it"
        );
        assert!(ours.is_some());

        assert_eq!(
            pointer::load(dd.path()).unwrap().unwrap().vault_root,
            dst,
            "the pointer commits to the destination"
        );
        assert!(!src.join(DB_FILENAME).exists(), "the source is dropped");
        assert!(!dst.join(VAULT_MARKER).exists(), "the marker is cleared");
        assert!(
            read_journal(dd.path()).unwrap().is_none(),
            "journal cleared"
        );
        assert!(
            db::open(&dst.join(DB_FILENAME), &key).is_ok(),
            "the destination vault opens"
        );
    }

    #[test]
    fn perform_relocation_aborts_on_lockdown_failure_leaving_source_intact() {
        // The abort path: a fatal lockdown failure before the commit must leave the SOURCE
        // untouched and openable, the pointer unmoved, the partial destination discarded,
        // and the journal cleared — nothing half-committed.
        let dd = tempfile::tempdir().unwrap();
        let src = dd.path().join("src");
        let dst = dd.path().join("dst");
        let key = "cd".repeat(32);
        let meta = build_test_vault(&src, &key);
        let secret = Secret::from(key.clone());
        write_journal(
            dd.path(),
            &MigrationJournal {
                stage: MigrationStage::Relocating,
                started_at: "2026-07-13T00:00:00Z".into(),
                from_root: src.clone(),
                backup_dir: None,
                target_location: Some(dst.clone()),
                instance: None,
                about: None,
            },
        )
        .unwrap();

        let boom = |_: &Path| -> Result<()> { Err(Error::Other("lockdown refused".into())) };
        let locks = LocksOfAMove {
            say_leaving: &|_| Ok(()),
            arriving: Some(lock::Me::for_tests("me", "Me")),
        };
        let err = perform_relocation(dd.path(), &src, &dst, &meta, &secret, &boom, &locks);
        assert!(err.is_err(), "a lockdown failure aborts the move");
        assert!(!dst.exists(), "and leaves no lock behind");

        assert!(
            db::open(&src.join(DB_FILENAME), &key).is_ok(),
            "the source vault is intact and still opens"
        );
        assert!(
            pointer::load(dd.path()).unwrap().is_none(),
            "the pointer never moved"
        );
        assert!(
            !dst.join(DB_FILENAME).exists(),
            "the partial destination is discarded"
        );
        assert!(
            read_journal(dd.path()).unwrap().is_none(),
            "journal cleared"
        );
    }

    #[test]
    fn perform_relocation_refuses_a_foreign_target_without_touching_it() {
        // A foreign vault that appears at the destination between the collision guard and the
        // copy must be left completely alone — no reset, no discard, source intact.
        let dd = tempfile::tempdir().unwrap();
        let src = dd.path().join("src");
        let dst = dd.path().join("dst");
        let key = "ef".repeat(32);
        let meta = build_test_vault(&src, &key);
        // A DIFFERENT vault already sits at the destination.
        let mut foreign = VaultMeta::new_device();
        foreign.vault_id = "someone-elses-vault".into();
        std::fs::create_dir_all(&dst).unwrap();
        store_meta(&dst, &foreign).unwrap();
        std::fs::write(dst.join(DB_FILENAME), b"foreign-db").unwrap();
        let secret = Secret::from(key.clone());

        let noop = |_: &Path| -> Result<()> { Ok(()) };
        let err = perform_relocation(dd.path(), &src, &dst, &meta, &secret, &noop, &NOBODY_ELSE);
        assert!(err.is_err(), "a foreign target is refused");
        assert_eq!(
            std::fs::read(dst.join(DB_FILENAME)).unwrap(),
            b"foreign-db",
            "the bystander vault's files are untouched"
        );
        assert!(
            db::open(&src.join(DB_FILENAME), &key).is_ok(),
            "the source is intact"
        );
        assert!(pointer::load(dd.path()).unwrap().is_none());
    }

    /// A lock file at the new place would come with the vault. One somebody has left there over nothing goes,
    /// whatever it says; over another copy of the vault, or with somebody there now, the move is refused.
    #[test]
    fn a_move_brings_no_lock_of_somebody_elses() {
        let now = lock::now_ms();
        for (half_changed, secs_ago, state, moves) in [
            (true, 60, TargetState::Vacant, true),
            (true, 60, TargetState::SameVault, false),
            (true, 5, TargetState::Vacant, false),
            (false, 5, TargetState::Vacant, false),
            (false, 60, TargetState::Vacant, true),
            (false, 60, TargetState::SameVault, false),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let (from, to) = (dir.path().join("from"), dir.path().join("to"));
            std::fs::create_dir_all(&from).unwrap();
            std::fs::create_dir_all(&to).unwrap();
            std::fs::write(to.join(VAULT_MARKER), "").unwrap();
            let mut lock = lock::acquire(&to, "other", "Ramit").unwrap();
            lock.half_changed = half_changed;
            lock.heartbeat_ms = now - secs_ago * 1000;
            std::fs::write(to.join("vault.lock"), serde_json::to_vec(&lock).unwrap()).unwrap();
            if secs_ago < lock::STALE_AFTER_SECS {
                lock::somebody_goes_on_beating(&to);
            }
            let done = check_the_way_in(&from, &to, state);
            lock::MEANWHILE.set(None);
            assert_eq!(done.is_ok(), moves, "{half_changed} {secs_ago} {state:?}");
            // Handed back for the move to take, and nothing is touched here.
            if let Ok(gone) = done {
                assert_eq!(gone, Some(lock));
            }
            assert!(lock::read_lock(&to).unwrap().is_some());
        }
        // One that makes no sense, with nobody writing it for as long as it takes to know.
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("from"), dir.path().join("to"));
        std::fs::create_dir_all(&from).unwrap();
        std::fs::create_dir_all(&to).unwrap();
        std::fs::write(to.join("vault.lock"), "").unwrap();
        let gone = check_the_way_in(&from, &to, TargetState::Vacant).unwrap();
        assert!(gone.unwrap().unreadable.is_some());
    }

    /// The move would write over it, and delete it if it fails: another copy of the vault that somebody has
    /// worked in since (a move that left the old place to them), a vault that lost its settings, or a folder
    /// of the person's own that has the name PM uses.
    #[test]
    fn a_vault_is_not_moved_over_anything_that_is_there() {
        use TargetState::{SameVault, Vacant};
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("from"), dir.path().join("to"));
        std::fs::create_dir_all(&from).unwrap();
        std::fs::create_dir_all(to.join("vault/chats")).unwrap();
        std::fs::write(to.join("mine.txt"), "").unwrap();
        assert_eq!(check_the_way_in(&from, &to, Vacant).unwrap(), None);
        for (there, state) in [
            ("vault.json", SameVault),
            ("vault/chats/a.md", Vacant),
            (DB_FILENAME, Vacant),
        ] {
            std::fs::write(to.join(there), "theirs").unwrap();
            let why = check_the_way_in(&from, &to, state).unwrap_err().to_string();
            assert!(why.contains(&*to.to_string_lossy()), "{why}");
            // Nor over what a move that was cut short left: it can be all there is by now.
            std::fs::write(to.join(VAULT_MARKER), "").unwrap();
            assert!(check_the_way_in(&from, &to, state).is_err(), "{there}");
            std::fs::remove_file(to.join(VAULT_MARKER)).unwrap();
            std::fs::remove_file(to.join(there)).unwrap();
        }
    }

    const NOBODY_ELSE: LocksOfAMove<'static> = LocksOfAMove {
        say_leaving: &|_| Ok(()),
        arriving: None,
    };

    /// A shared vault that is being moved while this computer sleeps on the way, for longer than anybody
    /// waits, and somebody else's PM that takes it then: one that knows nothing of the word in the lock, or
    /// the vault at the new place. What they have is never deleted, written over or left without its lock.
    #[test]
    fn a_move_never_takes_a_vault_somebody_else_has_opened() {
        #[derive(Debug, Clone, Copy, PartialEq)]
        enum Taken {
            OldWhileCopying,
            OldAfterTheCommit,
            NewWhileCopying,
        }
        use Taken::*;
        for taken in [OldWhileCopying, OldAfterTheCommit, NewWhileCopying] {
            let dd = tempfile::tempdir().unwrap();
            let (src, dst) = (dd.path().join("src"), dd.path().join("dst"));
            let key = "ab".repeat(32);
            let meta = build_test_vault(&src, &key);
            let sidecar = crate::sidecar::SidecarManager::new(crate::sidecar::SidecarPaths {
                source_dir: dd.path().join("sidecar"),
                venv_dir: dd.path().join("venv"),
            });
            let state = AppState::new(None, None, sidecar, None, None);
            crate::lock_session::take_the_lock_for_tests(&state, &src);
            crate::lock_session::say_half_changed(&state, &src, true).unwrap();
            let theirs = |root: &Path| {
                // Nobody takes a lock in the middle of its holder's heartbeat, as this can.
                while lock::standing(root, "other").unwrap() != lock::Standing::Owned {
                    lock::acquire(root, "other", "Ramit").unwrap();
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                std::fs::write(root.join(MARKDOWN_DIRNAME).join("new.md"), "Theirs.").unwrap();
            };
            // Between two steps, as the copy is.
            let while_copying = |target: &Path| {
                match taken {
                    OldWhileCopying => theirs(&src),
                    NewWhileCopying => {
                        std::fs::create_dir_all(target.join(MARKDOWN_DIRNAME)).unwrap();
                        theirs(target);
                    }
                    OldAfterTheCommit => {}
                }
                Ok(())
            };
            let say = |leaving: bool| {
                let committed = pointer::load(dd.path()).unwrap().is_some();
                if leaving && committed && taken == OldAfterTheCommit {
                    theirs(&src);
                }
                crate::lock_session::say_half_changed(&state, &src, leaving)
            };
            let locks = LocksOfAMove {
                say_leaving: &say,
                arriving: Some(lock::Me::for_tests(&state.instance_id, "Me")),
            };
            let key = Secret::from(key);
            let moved =
                perform_relocation(dd.path(), &src, &dst, &meta, &key, &while_copying, &locks);

            let theirs = if taken == NewWhileCopying { &dst } else { &src };
            let standing = lock::standing(theirs, "other").unwrap();
            assert_eq!(standing, lock::Standing::Owned, "{taken:?}");
            assert!(theirs.join(MARKDOWN_DIRNAME).join("new.md").exists());
            assert!(db::open(&src.join(DB_FILENAME), key.expose()).is_ok());
            let committed = pointer::load(dd.path()).unwrap().is_some();
            assert_eq!(committed, taken == OldAfterTheCommit, "{taken:?}");
            assert_eq!(moved.is_ok(), committed, "{taken:?}");
            if taken == OldWhileCopying {
                assert!(!dst.exists(), "the copy that came to nothing goes");
            }
        }
    }

    /// Copied onto itself, a file is emptied before it is read.
    #[cfg(unix)]
    #[test]
    fn a_vault_is_not_moved_to_the_folder_it_is_in() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault-folder");
        let key = "ab".repeat(32);
        let meta = build_test_vault(&root, &key);
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&root, &link).unwrap();
        let ok = |_: &Path| Ok(());
        let (data_dir, key) = (dir.path().join("data"), Secret::from(key));
        perform_relocation(&data_dir, &root, &link, &meta, &key, &ok, &NOBODY_ELSE)
            .map(drop)
            .unwrap_err();
        assert!(db::open(&root.join(DB_FILENAME), key.expose()).is_ok());
    }

    /// Whoever reads the store as PM closes it (a backup program) keeps its last writes in a file beside it.
    #[test]
    fn a_vault_is_not_moved_without_its_last_writes() {
        let dir = tempfile::tempdir().unwrap();
        let (root, to) = (dir.path().join("here"), dir.path().join("there"));
        let key = "ab".repeat(32);
        let meta = build_test_vault(&root, &key);
        let reader = db::open(&root.join(DB_FILENAME), &key).unwrap();
        let writer = db::open(&root.join(DB_FILENAME), &key).unwrap();
        writer.execute_batch("CREATE TABLE last_writes(x)").unwrap();
        drop(writer);
        let ok = |_: &Path| Ok(());
        let (data_dir, key) = (dir.path().join("data"), Secret::from(key));
        let go = || {
            perform_relocation(&data_dir, &root, &to, &meta, &key, &ok, &NOBODY_ELSE)
                .map(|(conn, _)| conn)
        };
        go().unwrap_err();
        assert!(!to.exists() && root.join(DB_FILENAME).exists());
        drop(reader);
        go().unwrap().prepare("SELECT x FROM last_writes").unwrap();
    }

    /// The marker says whose copy it is, so another account's move into the same folder is left alone.
    #[test]
    fn only_a_copy_of_this_vault_is_discarded() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target");
        let meta = build_test_vault(&target, &"ab".repeat(32));
        let there = || target.join(DB_FILENAME).exists();
        discard_partial_target(&target, Some(&meta.vault_id));
        std::fs::write(target.join(VAULT_MARKER), marker_for("another")).unwrap();
        discard_partial_target(&target, Some(&meta.vault_id));
        assert!(there());
        std::fs::write(target.join(VAULT_MARKER), marker_for(&meta.vault_id)).unwrap();
        discard_partial_target(&target, Some(&meta.vault_id));
        assert!(!there());
    }

    /// A move closes the store to copy it. When the move fails and the source won't reopen either,
    /// no store is open and the command returns before `engage`, so `relocate` runs its hook (the
    /// profile's mods stop being served, I-30). It doesn't when the source reopens, or when the move
    /// commits and the destination opens.
    #[test]
    fn a_move_that_leaves_no_store_open_runs_its_hook() {
        let dd = tempfile::tempdir().unwrap();
        let src = dd.path().join("src");
        let key = "ab".repeat(32);
        let meta = build_test_vault(&src, &key);
        let open_at_src = || {
            let sidecar = crate::sidecar::SidecarManager::new(crate::sidecar::SidecarPaths {
                source_dir: dd.path().join("sidecar"),
                venv_dir: dd.path().join("venv"),
            });
            let conn = db::open(&src.join(DB_FILENAME), &key).unwrap();
            AppState::new(Some(conn), None, sidecar, None, None)
        };
        // A different vault at the destination fails the move before anything is copied.
        let foreign = dd.path().join("foreign");
        let mut other = VaultMeta::new_device();
        other.vault_id = "someone-elses-vault".into();
        std::fs::create_dir_all(&foreign).unwrap();
        store_meta(&foreign, &other).unwrap();
        let closed = std::cell::Cell::new(0);
        let hook = || closed.set(closed.get() + 1);
        let move_to = |state: &AppState, to: &Path, key: String| {
            relocate(
                state,
                dd.path(),
                &src,
                to,
                &meta,
                &Secret::from(key),
                false,
                &hook,
            )
        };

        let state = open_at_src();
        assert!(move_to(&state, &foreign, key.clone()).is_err());
        assert!(state.is_unlocked(), "the source reopened");
        assert_eq!(closed.get(), 0);

        // The key it reopens with doesn't open the source: no store is left open.
        assert!(move_to(&state, &foreign, "cd".repeat(32)).is_err());
        assert!(!state.is_unlocked());
        assert_eq!(closed.get(), 1);

        // Somebody took the vault while this PM slept: what they are working on isn't moved from under
        // them, the store stays as it is and nothing is owed to the next launch.
        let state = open_at_src();
        let dst = dd.path().join("dst");
        crate::lock_session::engage_for_tests(&state, &src);
        lock::acquire(&src, "other", "Ramit").unwrap();
        let e = move_to(&state, &dst, key.clone()).unwrap_err();
        assert!(e.to_string().contains("Someone else has"), "{e}");
        assert!(state.is_unlocked() && !dst.exists());
        assert!(read_journal(dd.path()).unwrap().is_none());
        lock::acquire(&src, &state.instance_id, "Me").unwrap();

        move_to(&state, &dst, key.clone()).expect("the move commits");
        assert!(state.is_unlocked(), "the destination is open");
        assert_eq!(closed.get(), 1);
    }

    #[test]
    fn copy_vault_artifacts_copies_db_markdown_and_meta_keeping_source() {
        let root = tempfile::tempdir().unwrap();
        let from = root.path().join("old");
        let to = root.path().join("new");
        std::fs::create_dir_all(from.join(MARKDOWN_DIRNAME)).unwrap();
        std::fs::write(from.join(DB_FILENAME), b"db-bytes").unwrap();
        std::fs::write(meta_path(&from), b"{}").unwrap();
        std::fs::write(
            from.join(MARKDOWN_DIRNAME).join("note.md.pmenc"),
            b"ciphertext",
        )
        .unwrap();

        copy_vault_artifacts(&from, &to).unwrap();

        // Source is intact (the move only deletes it after the pointer commits)...
        assert!(from.join(DB_FILENAME).exists());
        // ...and every artifact landed at the destination.
        assert_eq!(std::fs::read(to.join(DB_FILENAME)).unwrap(), b"db-bytes");
        assert_eq!(
            std::fs::read(to.join(MARKDOWN_DIRNAME).join("note.md.pmenc")).unwrap(),
            b"ciphertext"
        );
        assert!(meta_path(&to).exists());

        // delete_vault_artifacts removes exactly those, leaving other files alone.
        std::fs::write(from.join("unrelated.txt"), b"keep").unwrap();
        delete_vault_artifacts(&from);
        assert!(!from.join(DB_FILENAME).exists());
        assert!(!from.join(MARKDOWN_DIRNAME).exists());
        assert!(from.join("unrelated.txt").exists());
    }

    #[test]
    fn vacuum_into_snapshots_every_committed_row_folding_the_wal() {
        // `vacuum_into` makes the copy a key change can be undone from, and writes the file that leaves in
        // an export and both kinds of backup; it must produce a standalone copy holding every committed
        // row even when the source keeps fresh pages in a `-wal` sidecar. Open a WAL-mode DB, write rows,
        // snapshot, and reopen the snapshot (a plain single file) to prove the WAL was folded in.
        let dir = tempfile::tempdir().unwrap();
        let conn = rusqlite::Connection::open(dir.path().join("live.sqlite")).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT);
             INSERT INTO t (v) VALUES ('a'), ('b'), ('c');",
        )
        .unwrap();

        // VACUUM INTO refuses a pre-existing target, so aim at a fresh (empty) directory.
        let snap_dir = dir.path().join("snap");
        std::fs::create_dir_all(&snap_dir).unwrap();
        let dest = snap_dir.join(DB_FILENAME);
        vacuum_into(&conn, &dest).unwrap();

        let snap = rusqlite::Connection::open(&dest).unwrap();
        let n: i64 = snap
            .query_row("SELECT count(*) FROM t", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            n, 3,
            "the snapshot must contain every committed row, WAL included"
        );
    }

    #[test]
    fn vacuum_into_escapes_single_quotes_in_the_dest_path() {
        // `VACUUM INTO` takes a literal SQL string, so a single quote in the destination path would
        // break out of the quoting without escaping. A dir named `o'brien` exercises that — the
        // snapshot must still be written, not fail on malformed SQL.
        let dir = tempfile::tempdir().unwrap();
        let conn = rusqlite::Connection::open(dir.path().join("live.sqlite")).unwrap();
        conn.execute_batch("CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1);")
            .unwrap();

        let quoted = dir.path().join("o'brien");
        std::fs::create_dir_all(&quoted).unwrap();
        let dest = quoted.join(DB_FILENAME);
        vacuum_into(&conn, &dest).unwrap();
        assert!(
            dest.exists(),
            "a dest path with a single quote must still produce a snapshot"
        );
    }
}
