// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Local-folder indexing (Stage 3, board card 6 / spec §8.1) — PM's third index-only source, a
//! sibling of the Google Drive ([`crate::drive`]) and OneDrive ([`crate::onedrive`]) connectors but
//! reading from the local filesystem rather than a cloud API. Builds on the same index-only
//! foundation ([`crate::index_only`]): this module supplies the per-folder change DETECTION (a
//! filtered directory walk + mtime→hash reconcile) and the on-disk body fetch; the foundation owns
//! the source-agnostic SEMANTICS (the [`react`](crate::index_only::react) reducer, `register_pointer`,
//! `apply_actions`, the encrypted manifest, the soft reachability states).
//!
//! **Observe, never write.** A tracked folder's real owner is the user (and whatever tools edit it);
//! PM only observes it. So — like the cloud connectors — no vault lock is taken here: a local file is
//! indexed-only (a metadata row + an embedding + a pointer: the file's OS id, path, mtime, content
//! hash), never a copy of the bytes. The body is read + converted live on demand.
//!
//! **Stable-id keying, not path.** Each file's item id is `local:<folderKey>:<fileId>` where `fileId`
//! is the file's OS-stable identity ([`file_identity`], NTFS FileId / inode). That is what lets a
//! rename or a folder reorganisation keep the item + its project/tags — a naive path key would read a
//! move as delete-plus-add and silently strip the classification (see [`crate::index_only`]). On a
//! filesystem that gives no stable id we fall back to a path digest; there a move degrades to a soft
//! delete + re-add, which the reducer keeps non-destructive.
//!
//! **Path continuity (#1211).** A program that saves by writing a new file and renaming it over the
//! old one (or by renaming the old one aside first) gives the file a new OS id. A new id at a path a
//! document of the same folder is stored at, whose own id is gone from the folder, moves that
//! document onto the new id ([`successor`], [`adopt_file_id`]), on the watcher's route and as the
//! walk's pre-pass, so the saved file keeps its document and its filing.
//!
//! **Two ways in, one reconcile.** A "Sync now" walks the folder and diffs it against the
//! known-healthy set: a new file → `Add`, a touched file → mtime→hash → `Update`, a vanished file →
//! soft `Delete`, a moved file (same OS id, new path) → `Rename`, an unreadable root → `SourceFailure`
//! (→ `unreachable`, never a mass deletion). The live `notify` watcher ([`classify_event`] →
//! [`FsChange`], routed through [`folder_of`]) reduces a debounced filesystem event to the SAME
//! per-file decision — a save re-embeds within seconds without a full walk — and the watch set is kept
//! in step with the registry by [`diff_watch_set`]. Both paths converge on the shared `react`/
//! `apply_actions` semantics; nothing here duplicates them.
//!
//! **Files that are only in the cloud.** A folder iCloud Drive or another sync program keeps can list
//! files whose contents aren't on this computer ([`crate::cloud_files`]). Reading one downloads it, so
//! PM leaves them alone, and says how many there are, until the person tells it to download them
//! ([`LocalScope::download`]). One that is known already keeps what PM read of it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use notify::event::{EventKind, ModifyKind, RenameMode};
use notify_debouncer_full::{new_debouncer_opt, DebounceEventResult, RecommendedCache};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::connector_sync::StartedBy;
use crate::error::{Error, Result};
use crate::file_reading::{self, text_of_blocking, How, NewFile};
use crate::kept_text::Choices;
use crate::vault::hold::spawn_blocking;
use crate::{cloud_files, connector_sync, db, index_only, ingest, AppState};

/// The `connector_sources.provider` / `.service` for a tracked local folder (the pair the v14 schema
/// reserved for exactly this — free TEXT, so no constraint change).
pub const PROVIDER: &str = "local";
pub const SERVICE: &str = "folder";

/// Directory names never descended into during a walk — version-control metadata, dependency/build
/// caches, and virtualenvs: high-volume, machine-generated, and never what a user means to index.
/// Dotfile directories are skipped generically on top of this (see [`is_ignored_dir`]). Also ext4's
/// `lost+found`, which only root can read: at the top of a tracked drive it made every walk
/// incomplete, and an incomplete walk marks nothing missing and continues no document (I-09.3).
const IGNORE_DIRS: &[&str] = &[
    "lost+found",
    ".git",
    ".svn",
    ".hg",
    "node_modules",
    "__pycache__",
    ".venv",
    "venv",
    "target",
    ".gradle",
    ".idea",
    ".vscode",
];

/// Upper bound on a single file's size we'll attempt to index. A file over this is skipped at the walk
/// (not pointed at) — indexing means reading + converting the whole body, and a giant binary is both
/// unlikely to be a document and expensive to churn. Generous for real documents.
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// Bounds mirroring the drag-drop walk ([`crate::ingest`]) so a deep or symlink-looped tree can't
/// recurse without end.
const MAX_WALK_DEPTH: usize = 32;
const MAX_COLLECTED_FILES: usize = 100_000;

// --- namespacing -----------------------------------------------------------

/// A stable, short key for a tracked folder: a digest of its **canonical absolute path**. Re-adding
/// the same folder (even via a differently-spelled path) reuses the same key, so its already-indexed
/// items are recognised rather than duplicated. Canonicalisation also fixes the on-disk letter case
/// on Windows/macOS; an un-canonicalisable path (an unmounted root) still yields a stable key.
pub fn folder_key(root: &Path) -> String {
    canonical_key(&std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()))
}

/// [`folder_key`] of a path that is canonical already, without asking the disk.
fn canonical_key(canonical: &Path) -> String {
    ingest::hex_digest(canonical.to_string_lossy().as_bytes())[..16].to_string()
}

/// The `connector_sources.id` for a tracked folder — `local:<folderKey>`. Also the prefix every one
/// of its files' item ids carry, so the foundation's `source_id LIKE 'local:<folderKey>:%'` fan-out
/// flips the whole folder to `unreachable` on a `SourceFailure` without touching other folders.
pub fn folder_source_id(folder_key: &str) -> String {
    format!("local:{folder_key}")
}

/// The stable index-only `source_id` for one file under a tracked folder: `local:<folderKey>:<fileId>`.
pub fn source_id_for(folder_key: &str, file_id: &str) -> String {
    format!("local:{folder_key}:{file_id}")
}

/// A file's OS-stable identity as a compact string — NTFS FileId on Windows, inode on Unix — so a
/// rename/move keeps the same item id. Falls back to a digest of the file's path relative to the
/// folder root when the filesystem gives no stable id (some network/removable volumes); there the item
/// is effectively path-keyed and a move reads as delete + re-add (non-destructive via the reducer's
/// soft state). The leading tag (`f`/`p`) records which so the two can never collide.
pub fn file_identity(abs: &Path, root: &Path) -> String {
    match file_id::get_file_id(abs) {
        Ok(id) => format!("f{}", encode_file_id(&id)),
        Err(_) => {
            let rel = abs.strip_prefix(root).unwrap_or(abs);
            format!(
                "p{}",
                &ingest::hex_digest(rel.to_string_lossy().as_bytes())[..24]
            )
        }
    }
}

/// Deterministic compact encoding of a [`file_id::FileId`], stable across renames on the same volume.
fn encode_file_id(id: &file_id::FileId) -> String {
    match id {
        file_id::FileId::Inode {
            device_id,
            inode_number,
        } => format!("i{device_id:x}-{inode_number:x}"),
        file_id::FileId::LowRes {
            volume_serial_number,
            file_index,
        } => format!("l{volume_serial_number:x}-{file_index:x}"),
        file_id::FileId::HighRes {
            volume_serial_number,
            file_id,
        } => format!("h{volume_serial_number:x}-{file_id:x}"),
    }
}

// --- the walk --------------------------------------------------------------

/// One file discovered by the walk: enough to key it, diff it, and (later) fetch its body. Cheap to
/// build — no bytes read here; the content hash is computed lazily only when the mtime says it might
/// have changed (see the reconcile driver).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalFile {
    /// `local:<folderKey>:<fileId>`.
    pub source_id: String,
    pub abs_path: PathBuf,
    /// The path relative to the folder root, shown as the item's external ref / review context.
    pub rel_path: String,
    pub size: u64,
}

/// The folders Windows keeps at the root of every NTFS volume (and so of an NTFS disk mounted on Linux
/// or macOS), which PM can never list completely: "System Volume Information" refuses everyone but the
/// system, and the Recycle Bin holds other accounts' folders PM cannot open, beside this account's
/// deleted files, which are not its documents. Unskipped, a tracked drive root made every walk
/// incomplete: no deletion sweep and no path continuity (I-09.3). Matched whatever the letter case,
/// as NTFS matches names: Windows names the bin `$Recycle.Bin` on its system volume and `$RECYCLE.BIN`
/// on other and removable volumes. Windows XP's `RECYCLER` and `RECYCLED` are not skipped: a folder of
/// one's own may well be called "Recycled", and skipping it would drop its files.
const SYSTEM_DIRS: &[&str] = &["System Volume Information", "$Recycle.Bin"];

/// Whether a directory name is one we never descend into (VCS/build/cache, a volume's system folders,
/// or any dotfile dir).
fn is_ignored_dir(name: &str) -> bool {
    name.starts_with('.')
        || IGNORE_DIRS.contains(&name)
        || SYSTEM_DIRS.iter().any(|d| d.eq_ignore_ascii_case(name))
}

/// A path's `Normal` components, lower-cased. Used to compare a walked path against a stored exclude
/// entry independently of separator style (`/` vs `\`) and on-disk letter case — the walk yields real
/// OS-case, OS-separator paths while excludes are stored root-relative with `/` from the picker. The
/// lower-casing is unconditional (not gated on the case-insensitive desktops) so the match honours the
/// documented "case never trips it" contract on every platform; the result is used only for this
/// comparison, never to store or display a path, so the real on-disk case is preserved everywhere.
fn normalized_components(p: &Path) -> Vec<String> {
    p.components()
        .filter_map(|c| match c {
            std::path::Component::Normal(os) => Some(os.to_string_lossy().to_lowercase()),
            _ => None,
        })
        .collect()
}

/// Whether every component of a root-relative path is an ordinary name — no `..`, no absolute/root or
/// drive prefix. Guards the picker/exclude boundary so a crafted or malformed path can't escape the
/// tracked root (`..`) or be silently collapsed by [`normalized_components`] (which drops `..`) into a
/// prefix that prunes the wrong folder.
fn is_safe_rel(rel: &Path) -> bool {
    rel.components()
        .all(|c| matches!(c, std::path::Component::Normal(_)))
}

/// Whether a root-relative path is at or below any excluded subfolder — i.e. one of `exclude` is a
/// leading component-prefix of `rel`. Excludes hold root-relative paths (as the picker emits them);
/// matching is component-wise via [`normalized_components`] so separators and case never trip it.
/// Malformed exclude entries (containing `..`, absolute) are ignored rather than collapsed. An empty
/// exclude list (the common case) short-circuits.
fn is_excluded(rel: &Path, exclude: &[String]) -> bool {
    if exclude.is_empty() {
        return false;
    }
    let rel_comps = normalized_components(rel);
    exclude.iter().any(|ex| {
        let ex_path = Path::new(ex);
        if !is_safe_rel(ex_path) {
            return false;
        }
        let ex_comps = normalized_components(ex_path);
        !ex_comps.is_empty()
            && rel_comps.len() >= ex_comps.len()
            && rel_comps[..ex_comps.len()] == ex_comps[..]
    })
}

/// Whether a walked path is a file worth indexing: a supported extension, under the size cap, not
/// hidden. Pure over `(path, size, is_hidden)` so it's unit-testable without a filesystem.
pub fn should_index(path: &Path, size: u64, hidden: bool) -> bool {
    !hidden && size <= MAX_FILE_BYTES && ingest::is_supported_source(path)
}

/// Whether a failed directory read leaves files PM never enumerated — in which case the walk is
/// INCOMPLETE and the caller must not infer deletions from absence (INVARIANTS I-09.3).
///
/// Fail-closed by construction: only a `NotFound` BELOW the root is a provable absence (the directory
/// was deleted between the `is_dir` check and the open — a real delete the sweep should act on).
/// Everything else counts as unseen. The test is inverted deliberately: an allow-list of "unreadable"
/// kinds would miss the ones that matter most, because Windows maps a dropped share
/// (ERROR_BAD_NETPATH, ERROR_NETNAME_DELETED) to an uncategorised kind, not `PermissionDenied`.
///
/// At the ROOT (`depth == 0`) even `NotFound` counts: a tracked folder that vanished mid-walk is
/// [`run_local_sync`]'s `missing` branch (one `SourceFailure` → state `unreachable`) and must never
/// arrive as a mass deletion of every item under it.
pub(crate) fn read_failure_hides_files(kind: std::io::ErrorKind, depth: usize) -> bool {
    depth == 0 || kind != std::io::ErrorKind::NotFound
}

/// Recursively collect the indexable files under `root`, keyed by OS file id. Skips ignored/hidden
/// directories, any `exclude`d subfolder (and its whole subtree), unsupported extensions, over-cap
/// files, and (below the top level) every symlink [`walk_lists_link`] does not list. `root` itself
/// must be a directory. `exclude` holds root-relative subfolder paths.
/// Returns the collected files and whether the walk did NOT provably see everything: it hit the
/// `MAX_COLLECTED_FILES` cap, or a directory/entry it could not read (see
/// [`read_failure_hides_files`]). Either way the enumeration is incomplete and the caller must NOT
/// infer deletions from a file's absence. A deliberate prune (an ignored dir, an exclude, the depth
/// cap) is NOT incompleteness — the watcher applies the same gates, so nothing beneath is ever
/// indexed and there is nothing to soft-delete.
pub fn walk(root: &Path, exclude: &[String]) -> (Vec<LocalFile>, bool) {
    let key = folder_key(root);
    let mut out = Vec::new();
    let mut truncated = false;
    walk_into(root, root, &key, exclude, &mut out, 0, &mut truncated);
    (out, truncated)
}

fn walk_into(
    root: &Path,
    path: &Path,
    key: &str,
    exclude: &[String],
    out: &mut Vec<LocalFile>,
    depth: usize,
    truncated: &mut bool,
) {
    if out.len() >= MAX_COLLECTED_FILES {
        *truncated = true;
        return;
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    // Below the top level a symlink is listed only by [`walk_lists_link`]'s rule, which the watcher
    // applies too ([`arriving_file`]): never one to a directory, which could loop or leave the folder,
    // and one to a file only where the walk does not list its target, since the two share the target's
    // OS id (#1211). The root the user explicitly picked is always honoured. The stat result is kept
    // rather than discarded: a FAILED stat is the only evidence we have that a listed entry exists but
    // could not be seen (the non-dir/non-file arm below).
    let link_meta = if depth > 0 {
        let meta = std::fs::symlink_metadata(path);
        if meta.as_ref().is_ok_and(|m| m.file_type().is_symlink())
            && !walk_lists_link(path, root, exclude)
        {
            return;
        }
        Some(meta)
    } else {
        None
    };
    if path.is_dir() {
        if depth > 0 && is_ignored_dir(&name) {
            return;
        }
        // Prune an excluded subfolder (and its whole subtree) — the user chose to skip it. Checked at the
        // directory so nothing beneath is ever read; the watcher applies the same gate (see
        // `upsert_local_path`) so a create inside it can't sneak back in.
        if depth > 0 {
            if let Ok(rel) = path.strip_prefix(root) {
                if is_excluded(rel, exclude) {
                    return;
                }
            }
        }
        if depth >= MAX_WALK_DEPTH {
            return;
        }
        match std::fs::read_dir(path) {
            Ok(entries) => {
                for entry in entries {
                    // A dir entry we could not read is a file we never enumerated — fail closed, the
                    // rule the vault walk applies.
                    let Ok(entry) = entry else {
                        *truncated = true;
                        continue;
                    };
                    walk_into(root, &entry.path(), key, exclude, out, depth + 1, truncated);
                    if out.len() >= MAX_COLLECTED_FILES {
                        *truncated = true;
                        break;
                    }
                }
            }
            // A directory PM cannot OPEN is not an empty directory: everything beneath it would look
            // absent and the caller would soft-delete the subtree. The trade this accepts is that a
            // PERMANENTLY unreadable subtree (a system junction, a placeholder folder that denies
            // enumeration) permanently withholds this folder's absence-inferred deletion sweep — I-09.3
            // mandates it, and the live watcher still reconciles real single-file deletes, so the sweep
            // is a backstop rather than the only path. Don't "fix" this back.
            Err(e) => {
                if read_failure_hides_files(e.kind(), depth) {
                    *truncated = true;
                }
            }
        }
        return;
    }
    if !path.is_file() {
        // `read_dir` listed this entry, so something IS here. If we could not stat it (a dropped
        // share, a locked file) it is neither a dir nor a file to us — an item we could not SEE, so
        // the same fail-closed rule applies. A broken symlink never reaches here: it stats fine via
        // `symlink_metadata` and is skipped above, so it raises no false incompleteness.
        if let Some(Err(e)) = &link_meta {
            if read_failure_hides_files(e.kind(), depth) {
                *truncated = true;
            }
        }
        return;
    }
    let hidden = name.starts_with('.');
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if !should_index(path, size, hidden) {
        return;
    }
    // L-2 (a link whose target is outside the folder) is covered by [`walk_lists_link`] above.
    let file_id = file_identity(path, root);
    let rel_path = path
        .strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .to_string();
    out.push(LocalFile {
        source_id: source_id_for(key, &file_id),
        abs_path: path.to_path_buf(),
        rel_path,
        size,
    });
}

// --- hard links: one file, one path (#1212, pure but for one stat) ---------

/// One listing per file. A hard link gives one file two paths under one id, and reconciling both in
/// turn flipped the document's stored path (and a title that is only the file name) on every pass.
/// Kept: the path the file's document is stored at; failing that a path some document of the folder
/// is stored at, so a replaced file still continues it; failing that the first in path order,
/// whatever order the disk listed them.
fn one_path_per_file(files: Vec<LocalFile>, known: &HashMap<String, KnownItem>) -> Vec<LocalFile> {
    let stored: std::collections::HashSet<&str> = known
        .values()
        .filter_map(|k| k.external_ref.as_deref())
        .collect();
    let rank = |f: &LocalFile| {
        let path = f.abs_path.to_string_lossy();
        let own = known
            .get(&f.source_id)
            .and_then(|k| k.external_ref.as_deref());
        (
            own != Some(path.as_ref()),
            !stored.contains(path.as_ref()),
            f.abs_path.clone(),
        )
    };
    let mut kept = HashMap::new();
    for f in &files {
        let r = rank(f);
        let best = kept.entry(f.source_id.clone()).or_insert_with(|| r.clone());
        if r < *best {
            *best = r;
        }
    }
    files
        .into_iter()
        .filter(|f| {
            kept.get(&f.source_id)
                .is_some_and(|(_, _, p)| *p == f.abs_path)
        })
        .collect()
}

/// The watcher's half of [`one_path_per_file`]: the file as its document knows it. `file` itself,
/// or, when the document's stored path still holds this very file, the file there: a second name is
/// not a move. A change of letter case alone is always a rename, since on a volume that ignores
/// case the old spelling still opens the file.
fn at_stored_path(file: LocalFile, known: &KnownItem, folder: &LocalRoot) -> LocalFile {
    let Some(stored) = known.external_ref.as_deref() else {
        return file;
    };
    if stored.to_lowercase() == file.abs_path.to_string_lossy().to_lowercase() {
        return file;
    }
    match arriving_file(Path::new(stored), folder) {
        Some(there) if there.source_id == file.source_id => there,
        _ => file,
    }
}

// --- the mtime→hash reconcile decision (pure) ------------------------------

/// The persisted view of one already-indexed local item the reconcile needs: where it was, when, and
/// its stored content hash (so the reducer can decide re-embed vs no-op once we hash the file).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KnownItem {
    /// The last path we recorded (the item's `external_ref`) — a mismatch means a rename/move.
    pub external_ref: Option<String>,
    /// The last mtime we recorded — equal means "untouched", so we can skip the (costly) hash.
    pub modified_at: Option<String>,
    /// The last content hash we recorded — the reducer compares a fresh hash against this.
    pub content_hash: Option<String>,
    /// The item's `source_state` string (`ok` / `source_missing` / `unreachable`).
    pub source_state: String,
    /// Whether this item's chunks were built from its ~500-char summary (see
    /// [`index_only::ItemState::summary_indexed`]) — carried into the reducer so an unchanged local
    /// file still upgrades to the full body after a rebuild-from-manifest restore.
    pub summary_indexed: bool,
}

impl KnownItem {
    /// The reducer's view of this item ([`index_only::ItemState`]) for a `react` call on `source_id`.
    pub fn to_item_state(&self, source_id: &str) -> index_only::ItemState {
        index_only::ItemState {
            source_id: source_id.to_string(),
            source_modified_at: self.modified_at.clone(),
            source_content_hash: self.content_hash.clone(),
            source_state: index_only::SourceState::from_db(&self.source_state),
            summary_indexed: self.summary_indexed,
        }
    }
}

/// What a present file needs, decided purely from its persisted state, its current path, and its
/// current mtime — no IO. The driver performs the IO (hashing, body fetch) and the reducer decides the
/// final action from the hash. This is the local mtime→hash gate: only `content_maybe_changed` files
/// get read + hashed.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct FilePlan {
    /// The item was `source_missing`/`unreachable` but is present again → mark it reachable first.
    pub came_back: bool,
    /// The path moved (same OS id) → update the stored external ref, keeping classification.
    pub renamed_to: Option<String>,
    /// The mtime differs from the stored one, or there is no stored hash to go with it (the item is
    /// new, or its document has just moved onto this file and PM hasn't read it: a file saved by
    /// replace can keep the old one's mtime) → read + hash to decide a re-embed.
    pub content_maybe_changed: bool,
}

/// Decide what a present file needs. A never-seen file (`known` is `None`) is a pure content case (it
/// will `Add`/ingest); a known file is checked for having come back, moved, and been touched.
pub fn plan_file(
    known: Option<&KnownItem>,
    current_path: &str,
    current_modified_at: Option<&str>,
) -> FilePlan {
    match known {
        None => FilePlan {
            came_back: false,
            renamed_to: None,
            content_maybe_changed: true,
        },
        Some(k) => FilePlan {
            came_back: k.source_state != ingest::SOURCE_STATE_OK,
            renamed_to: (k.external_ref.as_deref() != Some(current_path))
                .then(|| current_path.to_string()),
            content_maybe_changed: k.modified_at.as_deref() != current_modified_at
                || k.content_hash.is_none(),
        },
    }
}

// --- path continuity: a file saved by replacing it keeps its document (#1211, pure) ----------

/// Which document a file whose OS id PM does not know continues, or `None` for a new document.
/// `holders` are the documents of its tracked folder stored at its path; `present` says whether an
/// id is still in the folder, by the walk's own enumeration and gates.
///
/// Many programs save by writing a new file and renaming it over the old one, or by renaming the old
/// one aside first, and the new file has a new OS id. A holder whose own id is gone from the folder
/// is the file that was replaced, so its document moves onto the new id and keeps its filing. A
/// holder whose id is still in the folder is not: its file is elsewhere (a backup under a name PM
/// indexes, a hard link, a copy), and the newcomer is a second file. A holder already "Source
/// missing" qualifies: the backup-then-write save marks it so before the new file lands (Bobby,
/// 2026-12-10), at the cost that an unrelated file created at a deleted file's name later continues
/// the deleted file's document.
///
/// Only an UNKNOWN id asks. A known id follows its file wherever it lands (a rename, two files
/// swapped through a hidden name, a temp file PM had already indexed), and a volume with no stable
/// id keys by path, so a replaced file there keeps its id. Two holders at one path (a pair left by a
/// build without this): the live one continues before a missing one, so a pair is not flipped by
/// its next save, then the older row. Only a document's anchor continues: a second location of a
/// document is not the place its path and filing describe.
///
/// Paths are compared exactly as stored. On a case-insensitive volume a save that changes the
/// name's letter case is a new path to PM, so its file becomes a second document there (as the
/// removal arm has always matched paths); on a case-sensitive one two spellings are two files.
pub fn successor<'a>(
    holders: impl IntoIterator<Item = &'a PathHolder>,
    present: impl Fn(&str) -> bool,
) -> Option<&'a PathHolder> {
    let rank = |h: &PathHolder| match index_only::SourceState::from_db(&h.source_state) {
        index_only::SourceState::Ok => 0u8,
        index_only::SourceState::Unreachable => 1,
        index_only::SourceState::SourceMissing => 2,
    };
    holders
        .into_iter()
        .filter(|h| h.anchor && !present(&h.source_id))
        .min_by_key(|h| (rank(h), h.document_id))
}

/// The volume an item's file id names (`f<volume>-<file>`, [`encode_file_id`]), or `None` for an id
/// that names none: a path digest.
fn volume_of(source_id: &str) -> Option<&str> {
    let (_, id) = source_id.rsplit_once(':')?;
    let (volume, file) = id.strip_prefix('f')?.split_once('-')?;
    (!volume.is_empty() && !file.is_empty()).then_some(volume)
}

/// Whether two ids name files on different volumes: another drive, or one drive mounted again, since
/// Linux and macOS number a volume when it is mounted (a USB drive in the order it was plugged in).
/// Windows' number is written on the drive itself.
fn other_volume(a: &str, b: &str) -> bool {
    matches!((volume_of(a), volume_of(b)), (Some(a), Some(b)) if a != b)
}

/// Each walked file with the documents left behind at its path: the anchors among `holders` stored there
/// whose own id the walk did not list. A file with none is left out.
fn left_behind<'a>(
    files: &'a [LocalFile],
    holders: &'a [PathHolder],
) -> Vec<(&'a LocalFile, Vec<&'a PathHolder>)> {
    let present: std::collections::HashSet<&str> =
        files.iter().map(|f| f.source_id.as_str()).collect();
    // By path, so a volume that re-ids every file at once (a new device number) stays linear.
    let mut at: HashMap<&str, Vec<&PathHolder>> = HashMap::new();
    for h in holders {
        if h.anchor && !present.contains(h.source_id.as_str()) {
            at.entry(h.external_ref.as_str()).or_default().push(h);
        }
    }
    files
        .iter()
        .filter_map(|f| Some((f, at.get(f.abs_path.to_string_lossy().as_ref())?.clone())))
        .collect()
}

/// The adoptions a walk owes before it reconciles: `(old id, new id)` for each walked file whose id
/// is not in `known`, at a path one of `holders` is stored at, by [`successor`] with the walk itself
/// as the presence test. That is how a file replaced while PM was closed keeps its document, instead
/// of the walk marking the old id missing and ingesting the new one beside it. `may` says whether a
/// document may move onto the file at its path at all, and is asked before the documents at one path
/// are ranked: with two drives used in turn at one place, the live document is the other drive's.
pub fn plan_adoptions(
    files: &[LocalFile],
    known: &HashMap<String, KnownItem>,
    holders: &[PathHolder],
    may: impl Fn(&PathHolder, &LocalFile) -> bool,
) -> Vec<(String, String)> {
    left_behind(files, holders)
        .into_iter()
        .filter(|(f, _)| !known.contains_key(&f.source_id))
        .filter_map(|(f, here)| {
            successor(here.into_iter().filter(|h| may(h, f)), |_| false)
                .map(|h| (h.source_id.clone(), f.source_id.clone()))
        })
        .collect()
}

/// The documents a removal reported for a path makes "Source missing": every one stored there (two
/// can share a path, #1212), except one whose own file is at the path again. The watcher can deliver
/// a replaced file's removal after the replacement was adopted onto its document, and that removal
/// is about the file that left. `live` is the id of the file at the path now, if there is one.
pub fn removal_targets<'a>(
    holders: &'a [PathHolder],
    live: Option<&'a str>,
) -> impl Iterator<Item = &'a PathHolder> {
    holders
        .iter()
        .filter(move |h| Some(h.source_id.as_str()) != live)
}

// --- live watcher: reduce a debounced fs event to a per-file change (pure) ----

/// A filesystem change already reduced from a debounced [`notify`] event to what the reconcile acts
/// on. `Arrived` (a create, or a path renamed in from somewhere unwatched) and `Upsert` (any other
/// modify) are handled alike for a file: the reconcile decides Add vs re-embed vs touch from its
/// persisted state. They differ only for a DIRECTORY, where an arrival can bring files no event will
/// ever name (#1204) and a modify is noise; see [`dir_arrival`]. A `Renamed` carries both endpoints so
/// the processor can repoint the item by its stable OS id (upsert `to`, then a remove of `from` that
/// no-ops when the id was preserved, or soft-deletes the orphan when the file was only path-keyed).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FsChange {
    Arrived(PathBuf),
    Upsert(PathBuf),
    Removed(PathBuf),
    Renamed { from: PathBuf, to: PathBuf },
}

/// Reduce one debounced notify event (its kind + paths) to zero or more [`FsChange`]s. **PURE** over
/// notify's own types, so the create/modify/delete/rename mapping is unit-testable without touching a
/// real filesystem. Access-only events and empty-path events reduce to nothing. An ambiguous kind
/// (a bare `Any`/`Other`) degrades to an `Upsert`, and a one-sided rename we can't pair becomes a
/// `Removed` (its `From` side) or an `Arrived` (its `To` side, or macOS's `Any`); the reconcile
/// self-heals either way — a vanished path simply finds nothing to index and the next sweep catches
/// the deletion.
pub fn classify_event(kind: &EventKind, paths: &[PathBuf]) -> Vec<FsChange> {
    match kind {
        EventKind::Create(_) => paths.iter().cloned().map(FsChange::Arrived).collect(),
        // The debouncer stitches a rename into one `Both` event carrying [from, to].
        EventKind::Modify(ModifyKind::Name(RenameMode::Both)) if paths.len() >= 2 => {
            vec![FsChange::Renamed {
                from: paths[0].clone(),
                to: paths[1].clone(),
            }]
        }
        // A half-rename that couldn't be paired: the `From` side is gone, the `To` side arrived. An
        // unpaired `To` is what a move IN from outside the watched tree looks like on Linux and
        // Windows; macOS reports every rename as `Any`, and an unpaired one that still exists is a move
        // in there (one that no longer exists finds nothing to index).
        EventKind::Modify(ModifyKind::Name(RenameMode::From)) => {
            paths.iter().cloned().map(FsChange::Removed).collect()
        }
        EventKind::Modify(ModifyKind::Name(RenameMode::To | RenameMode::Any)) => {
            paths.iter().cloned().map(FsChange::Arrived).collect()
        }
        // Any other modify (data, metadata, an unplaceable name change) → re-check the path. Never an
        // arrival: Windows reports a directory's last-write time on every change inside it.
        EventKind::Modify(_) => paths.iter().cloned().map(FsChange::Upsert).collect(),
        EventKind::Remove(_) => paths.iter().cloned().map(FsChange::Removed).collect(),
        EventKind::Access(_) => Vec::new(),
        // A bare Any/Other with a path: treat conservatively as "something here changed".
        _ => paths.iter().cloned().map(FsChange::Upsert).collect(),
    }
}

/// One tracked folder as the live watcher resolves an event path against it: its key, canonical root,
/// and the subfolders excluded from indexing. Carries `exclude` so the watcher can apply the SAME
/// directory pruning the periodic walk does — otherwise a create inside an excluded folder would index
/// and the next walk (which skips it) would soft-delete it, the `ok`↔`source_missing` thrash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalRoot {
    pub key: String,
    pub root: PathBuf,
    pub exclude: Vec<String>,
}

/// Which tracked folder a filesystem path belongs to: the watched root that is a prefix of `path`,
/// longest match winning so a nested tracked folder claims its own files. Pure; returns the matching
/// [`LocalRoot`]. A path under no watched root (a stray event) yields `None`.
pub fn folder_of(path: &Path, roots: &[LocalRoot]) -> Option<LocalRoot> {
    roots
        .iter()
        .filter(|r| path.starts_with(&r.root))
        .max_by_key(|r| r.root.components().count())
        .cloned()
}

/// Whether a stored `external_ref` (an item's absolute path) lies under `dir`. Component-wise, so
/// `<root>/notes-old/x.md` is NOT under `<root>/notes` — the Rust confirmation of the SQL prefix
/// [`items_under_dir`] uses.
pub fn ref_under_dir(external_ref: &str, dir: &Path) -> bool {
    Path::new(external_ref).starts_with(dir)
}

/// Where a stored ref lands when an ancestor directory is renamed `from` → `to`. The file's OS id is
/// untouched by a directory rename, so this is a pure repoint (same item, new path), not a delete +
/// add. `None` when the ref isn't under `from` at all.
pub fn repoint_ref(external_ref: &str, from: &Path, to: &Path) -> Option<PathBuf> {
    Path::new(external_ref)
        .strip_prefix(from)
        .ok()
        .map(|rest| to.join(rest))
}

/// A directory fan-out target, which must be STRICTLY BELOW a tracked root. The root itself is never
/// fanned out: an unmounted/removed root is the manager's `gone_absent` → `unreachable` path (see
/// [`diff_watch_set`] and `run_local_sync`'s missing branch), and per-item `source_missing` there would
/// be exactly the mass deletion that branch exists to prevent.
pub fn fanout_dir<'a>(dir: &'a Path, root: &Path) -> Option<&'a Path> {
    (dir.starts_with(root) && dir != root).then_some(dir)
}

/// The walk's DIRECTORY gates for a root-relative file path: within the depth cap, no ignored
/// ancestor, not inside an excluded subtree. Extracted from [`upsert_local_path`] (which now calls it)
/// so the watcher's directory endpoints apply exactly the gates [`walk_into`] applies — that
/// equivalence is the only thing preventing an `ok`↔`source_missing` thrash between the two paths.
pub fn walk_admits_file(rel: &Path, exclude: &[String]) -> bool {
    let comps: Vec<_> = rel.components().collect();
    let dir_count = comps.len().saturating_sub(1); // components minus the file name
    comps.len() <= MAX_WALK_DEPTH
        && !comps.iter().take(dir_count).any(|c| {
            matches!(c, std::path::Component::Normal(os) if is_ignored_dir(&os.to_string_lossy()))
        })
        && !is_excluded(rel, exclude)
}

/// Whether the walk lists the symlink at `path`, below the folder `root` with its `exclude` list, at
/// the link's own path (#1211). A link to a file shares its target's OS id: where the walk lists the
/// target too, the two would hand one document two paths in turn, and a save of the target by replace
/// while the document named the link would make a second one, so the link is not listed and the
/// document sits at the target. A target the walk does not list (inside a dot-folder such as
/// git-annex's store, an ignored or excluded subfolder, too deep, hidden, of a type PM does not read)
/// leaves the link listed, as every build before #1211 listed it, so its document stays at the link.
/// Never a link to a directory (it could loop or leave the folder), a broken link, or one whose target
/// is outside the folder (L-2). One rule for the walk ([`walk_into`]) and the watcher
/// ([`arriving_file`]).
fn walk_lists_link(path: &Path, root: &Path, exclude: &[String]) -> bool {
    // Broken, or a directory.
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    let (Ok(target), Ok(real_root)) = (std::fs::canonicalize(path), std::fs::canonicalize(root))
    else {
        return false;
    };
    // Outside the folder: the containment `ingest::symlink_escapes_root` tests, on the same paths.
    let Ok(rel) = target.strip_prefix(&real_root) else {
        return false;
    };
    let hidden = rel
        .file_name()
        .is_some_and(|n| n.to_string_lossy().starts_with('.'));
    !(walk_admits_file(rel, exclude) && should_index(&target, meta.len(), hidden))
}

/// The walk's gates for a root-relative DIRECTORY: [`walk_into`] reads one only when it is strictly
/// below the root, above the depth cap, has no ignored name on the way down (its own included) and is
/// not in an excluded subtree. The directory twin of [`walk_admits_file`], for [`dir_arrival`]: a
/// directory the walk would skip is never a reason to run it.
pub fn walk_enters_dir(rel: &Path, exclude: &[String]) -> bool {
    let comps: Vec<_> = rel.components().collect();
    !comps.is_empty()
        && comps.len() < MAX_WALK_DEPTH
        && comps.iter().all(|c| {
            matches!(c, std::path::Component::Normal(os) if !is_ignored_dir(&os.to_string_lossy()))
        })
        && !is_excluded(rel, exclude)
}

/// One tracked folder as the watcher's set-management sees it: its key, root, and whether the root is
/// currently a readable directory (an unmounted/deleted root reads `present = false`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WatchTarget {
    pub key: String,
    pub root: PathBuf,
    pub present: bool,
}

/// How the live watch set should change to match the registry. Pure so the churn logic is testable
/// without a real watcher: which roots to start watching, which to stop, and which tracked folders
/// have just gone absent (so the driver can fan their items out to `unreachable`).
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct WatchDiff {
    pub to_watch: Vec<WatchTarget>,
    pub to_unwatch: Vec<PathBuf>,
    /// Keys still registered but whose root is no longer present, while we were watching them — an
    /// unmount/removal to reconcile to `unreachable` (never a mass deletion).
    pub gone_absent: Vec<String>,
}

/// Diff the currently-watched folders (key → root) against the registry. A present, un-watched folder
/// is started; a folder that left the registry, or whose root vanished while watched, is stopped; a
/// still-registered folder whose root vanished under us is also reported as `gone_absent` so its items
/// go unreachable. Watching a root is what later triggers its catch-up sync (see the driver), so this
/// stays purely about the watch set.
pub fn diff_watch_set(watched: &HashMap<String, PathBuf>, registry: &[WatchTarget]) -> WatchDiff {
    let registered: HashMap<&String, &WatchTarget> = registry.iter().map(|t| (&t.key, t)).collect();
    let mut diff = WatchDiff::default();
    for t in registry {
        if t.present && !watched.contains_key(&t.key) {
            diff.to_watch.push(t.clone());
        }
    }
    for (key, root) in watched {
        match registered.get(key) {
            // Left the registry entirely (removed) → stop watching it.
            None => diff.to_unwatch.push(root.clone()),
            // Still registered but its root vanished under us → stop + flag it unreachable.
            Some(t) if !t.present => {
                diff.to_unwatch.push(root.clone());
                diff.gone_absent.push(key.clone());
            }
            Some(_) => {}
        }
    }
    diff
}

// --- registry (the connector_sources row per tracked folder) ---------------

/// A tracked local folder as the Settings UI lists it.
#[derive(Clone, Debug, Serialize)]
pub struct LocalFolder {
    /// The stable folder key (`connector_sources.id` is `local:<key>`).
    pub key: String,
    /// The absolute path being tracked.
    pub path: String,
    /// User-facing name (the folder's own name).
    pub label: String,
    /// `'ok' | 'unreachable' | 'error'`.
    pub state: String,
    pub last_synced_at: Option<String>,
    /// How many index-only documents this folder currently has.
    pub indexed: i64,
    /// Whether the path is currently a readable directory (a removed/unmounted root reads `false`).
    pub present: bool,
    /// Root-relative subfolders excluded from indexing (empty = index the whole folder).
    pub exclude: Vec<String>,
    /// The key of a tracked folder this one is inside, whether or not that one leaves it out: a pair
    /// from before [`track_folder`] refused them (#1212). Neither of a pair could be added again.
    pub inside: Option<String>,
    /// Whether that folder takes this one's files in as well, so that PM has them twice.
    pub twice: bool,
    /// The key of a tracked folder inside this one.
    pub contains: Option<String>,
    /// Whether this is iCloud Drive's own folder.
    pub icloud: bool,
    /// [`LocalScope::download`].
    pub download: Option<bool>,
    /// [`LocalScope::cloud_only`].
    pub cloud_only: CloudOnly,
}

/// The files a walk left unread because they are only in the cloud: how many, and how much there is to
/// download.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloudOnly {
    pub files: u64,
    pub bytes: u64,
}

/// What a tracked local folder indexes, persisted as JSON in `connector_sources.folder_ids`: the
/// canonical root plus the subfolders to skip. Older rows stored the bare root path there (no exclude
/// concept); [`parse_scope`] reads both shapes, so this is additive with no migration.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalScope {
    /// The canonical absolute root path.
    pub root: String,
    /// Root-relative subfolders excluded from indexing (each skips that folder and its subtree).
    #[serde(default)]
    pub exclude: Vec<String>,
    /// Whether PM may download the files that are only in the cloud, to read them. `None` for a folder
    /// added before PM asked: it goes on downloading them, as it always has. A new one says no.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download: Option<bool>,
    /// What the last whole walk left unread for that reason.
    #[serde(default)]
    pub cloud_only: CloudOnly,
}

impl LocalScope {
    fn may_download(&self) -> bool {
        self.download.unwrap_or(true)
    }
}

/// What a tracked folder is called: its own name, or its path when it has none (the root of a drive).
fn folder_label(canonical: &Path) -> String {
    if cloud_files::is_icloud_drive(canonical) {
        return "iCloud Drive".to_string();
    }
    match canonical.file_name() {
        Some(name) => name.to_string_lossy().to_string(),
        None => shown_path(&canonical.to_string_lossy()),
    }
}

/// A canonical path as a person writes it. Windows puts `\\?\` in front of every one, and `\\?\UNC\` in
/// front of a network folder's.
pub(crate) fn shown_path(canonical: &str) -> String {
    match canonical.strip_prefix(r"\\?\") {
        Some(rest) => match rest.strip_prefix(r"UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => rest.to_string(),
        },
        None => canonical.to_string(),
    }
}

/// Read a folder's stored scope from the `folder_ids` cell, tolerating the two shapes: the current
/// JSON object, or a legacy bare root path (which reads as that root with no excludes). An absolute
/// path never starts with `{`, so the leading brace cleanly distinguishes them.
fn parse_scope(raw: &str) -> LocalScope {
    let t = raw.trim();
    if t.starts_with('{') {
        if let Ok(s) = serde_json::from_str::<LocalScope>(t) {
            return s;
        }
    }
    LocalScope {
        root: raw.to_string(),
        ..LocalScope::default()
    }
}

// --- one tracked folder inside another (#1212) -----------------------------
//
// A document's id names the tracked folder it came through, so a file under two of them is two
// documents: the outer walk goes into the inner folder too. PM refuses to make such a pair. One from
// before is left as it is, since nothing says which copy holds the filing that matters, and is named
// in Settings ([`LocalFolder::inside`]).

/// What the disk says of a folder ([`look`]): `None` when none is there, otherwise its id, if it has one.
type Look<'a> = dyn Fn(&Path) -> Option<Option<file_id::FileId>> + 'a;

/// A folder's own id on disk, or `None` when no folder is there. It has no id to give when its volume
/// answers with number 0 for everything, which would make any two folders look like one.
fn look(dir: &Path) -> Option<Option<file_id::FileId>> {
    let id = |dir| {
        file_id::get_file_id(dir).ok().filter(|id| match *id {
            file_id::FileId::Inode { inode_number, .. } => inode_number != 0,
            file_id::FileId::LowRes { file_index, .. } => file_index != 0,
            file_id::FileId::HighRes { file_id, .. } => file_id != 0,
        })
    };
    dir.is_dir().then(|| id(dir))
}

/// Where a folder is, as the disk has it.
struct Place {
    present: bool,
    /// The folder's canonical path, then every folder it sits in, each with its id.
    trail: Vec<(PathBuf, Option<file_id::FileId>)>,
}

/// Where each of `folders` is. A network share that has gone can take a minute to say so, so this never
/// runs with the DB lock held, asks for each path once, and asks nothing about the folders above one
/// that isn't there.
fn places<'a>(folders: impl IntoIterator<Item = &'a Path>, look: &Look) -> Vec<Place> {
    let mut answers = HashMap::new();
    let mut ask = |dir: &Path| {
        *answers
            .entry(dir.to_path_buf())
            .or_insert_with(|| look(dir))
    };
    let mut out = Vec::new();
    for folder in folders {
        let present = ask(folder).is_some();
        let mut trail = Vec::new();
        for dir in folder.ancestors() {
            let id = if present { ask(dir).flatten() } else { None };
            trail.push((dir.to_path_buf(), id));
        }
        out.push(Place { present, trail });
    }
    out
}

/// Where `inner` sits below `outer`: the path from one to the other, empty when they are one folder.
/// By path, or, for a folder with two paths (a bind mount, another spelling of the letter case), by
/// the folder's id. Both are canonical, so a link has already become the folder it leads to; a folder
/// that isn't there now (a drive that is unplugged) is compared by its path alone.
fn below(inner: &Place, outer: &Place) -> Option<PathBuf> {
    let (path, id) = outer.trail.first()?;
    let (top, _) = inner
        .trail
        .iter()
        .find(|(dir, dir_id)| dir == path || (id.is_some() && dir_id == id))?;
    let (inner, _) = inner.trail.first()?;
    inner.strip_prefix(top).ok().map(Path::to_path_buf)
}

/// Whether the walk of `outer`, leaving out `exclude`, goes into `inner`.
fn takes_in(outer: &Place, inner: &Place, exclude: &[String]) -> bool {
    below(inner, outer).is_some_and(|rel| walk_enters_dir(&rel, exclude))
}

/// Why the folder `new` can't be tracked beside those `watched` already, in words for the person, or
/// `None` when it can. A folder that is tracked already is how one is reconnected, and a folder the
/// outer one's walk never goes into (a dot-folder, `node_modules`) is taken in once. A subfolder the
/// outer one leaves out is refused all the same: it can be ticked again later.
fn nesting_refusal(new: &Path, watched: &[LocalFolder], look: &Look) -> Option<String> {
    let key = canonical_key(new);
    if watched.iter().any(|w| w.key == key) {
        return None;
    }
    let paths = watched.iter().map(|w| Path::new(&w.path));
    let places = places(std::iter::once(new).chain(paths), look);
    let (new_place, places) = places.split_first()?;
    let new_label = folder_label(new);
    watched.iter().zip(places).find_map(|(w, place)| {
        let path = shown_path(&w.path);
        // A name two folders share doesn't say which of them is meant.
        let shared = w.label == new_label
            || (watched.iter()).any(|other| other.key != w.key && other.label == w.label);
        let (name, full) = if shared || w.label == path {
            (&path, format!("“{path}”"))
        } else {
            (&w.label, format!("“{}” ({path})", w.label))
        };
        if below(new_place, place).is_some_and(|rel| rel.as_os_str().is_empty()) {
            return Some(format!("PM already watches this folder, as {path}."));
        }
        if takes_in(place, new_place, &[]) {
            // Only a folder PM can read now has the button (`offersSubfolders` on the page).
            let look_there = if place.present && w.state != "unreachable" {
                format!(
                    " If some of its files are missing from PM, look under Choose subfolders on \
                     “{name}”."
                )
            } else {
                String::new()
            };
            return Some(format!(
                "PM already watches {full}, and this folder is inside it.{look_there}"
            ));
        }
        takes_in(new_place, place, &[]).then(|| {
            format!(
                "This folder contains {full}, which PM already watches. To watch all of it, remove \
                 “{name}” from this list first. Its documents stay in PM, marked “source \
                 unreachable”, and its files come in again as new documents to sort."
            )
        })
    })
}

/// Start tracking the folder at `path`, or reconnect it when it is tracked already; returns its key.
/// What the `add_local_folder` command does, on the app state alone so a test drives it whole.
pub fn track_folder(state: &AppState, path: &str) -> Result<String> {
    track_folder_by(state, path, &look)
}

fn track_folder_by(state: &AppState, path: &str, look: &Look) -> Result<String> {
    let begun_in = state.store_epoch();
    // L-5: the path is a webview string (from the native picker, but a compromised webview could
    // supply any path). Require a real, absolute, well-formed location before we register a root
    // whose whole subtree we then walk and read.
    let root = crate::pathguard::sanitize_source(path)?;
    if !root.is_dir() {
        return Err(Error::Other("That path isn't a folder we can read.".into()));
    }
    // Judged with the lock let go ([`places`]). A folder can be added or removed meanwhile, or another
    // vault opened, so the answer stands only for the very folders it was given for.
    let mut judged = Vec::new();
    loop {
        let conn = state.conn()?;
        state.check_same_vault(begun_in)?;
        let watched = stored_folders(&conn)?;
        let keys: Vec<String> = watched.iter().map(|w| w.key.clone()).collect();
        if keys == judged {
            return add_folder(&conn, &root);
        }
        drop(conn);
        if let Some(why) = nesting_refusal(&root, &watched, look) {
            return Err(Error::Other(why));
        }
        judged = keys;
    }
}

/// Register the folder at the `canonical` path to track (or reactivate one already tracked), returning
/// its stable key. The scope (root path + any excludes) is stored as JSON in `folder_ids`. Re-adding
/// the same folder reuses the row and clears any prior failure state, **preserving its existing scope**
/// (the canonical root can't change for a given key, and its excludes should survive a reconnect). No
/// documents are touched here — indexing happens on the following sync.
fn add_folder(conn: &Connection, canonical: &Path) -> Result<String> {
    let key = canonical_key(canonical);
    let id = folder_source_id(&key);
    let path = canonical.to_string_lossy().to_string();
    let label = folder_label(canonical);
    let scope_json = serde_json::to_string(&LocalScope {
        root: path,
        download: Some(false),
        ..LocalScope::default()
    })
    .map_err(|e| Error::Other(format!("encode local scope: {e}")))?;
    conn.execute(
        "INSERT INTO connector_sources (id, provider, service, label, mode, folder_ids, state) \
         VALUES (?1, ?2, ?3, ?4, 'index_only', ?5, 'ok') \
         ON CONFLICT(id) DO UPDATE SET label = excluded.label, state = 'ok'",
        params![id, PROVIDER, SERVICE, label, scope_json],
    )?;
    Ok(key)
}

/// A folder's stored scope (root + excludes), or `None` if the key isn't registered.
pub fn get_scope(conn: &Connection, key: &str) -> Result<Option<LocalScope>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT folder_ids FROM connector_sources WHERE id = ?1",
            params![folder_source_id(key)],
            |r| r.get(0),
        )
        .optional()
        .map(Option::flatten)?;
    Ok(raw.map(|s| parse_scope(&s)))
}

/// Persist a folder's excluded subfolders, keeping its stored root. The UI follows this with a sync to
/// apply the change (soft-remove now-excluded files, re-index any un-excluded ones). A no-op if the key
/// isn't registered.
pub fn set_excludes(conn: &Connection, key: &str, exclude: &[String]) -> Result<()> {
    change_scope(conn, key, |scope| scope.exclude = exclude.to_vec())
}

/// Say whether PM may download a folder's files that are only in the cloud. A yes takes effect at the
/// folder's next sync, which the UI starts. A no-op if the key isn't registered.
pub fn set_download(conn: &Connection, key: &str, download: bool) -> Result<()> {
    change_scope(conn, key, |scope| scope.download = Some(download))
}

/// Keep what a whole walk left unread because it is only in the cloud.
fn set_cloud_only(conn: &Connection, key: &str, cloud_only: CloudOnly) -> Result<()> {
    if get_scope(conn, key)?.is_some_and(|scope| scope.cloud_only == cloud_only) {
        return Ok(());
    }
    change_scope(conn, key, |scope| scope.cloud_only = cloud_only)
}

/// Read a folder's scope, change it and write it back, under the caller's hold of the store.
fn change_scope(conn: &Connection, key: &str, change: impl FnOnce(&mut LocalScope)) -> Result<()> {
    let Some(mut scope) = get_scope(conn, key)? else {
        return Ok(());
    };
    change(&mut scope);
    let json = serde_json::to_string(&scope)
        .map_err(|e| Error::Other(format!("encode local scope: {e}")))?;
    conn.execute(
        "UPDATE connector_sources SET folder_ids = ?2 WHERE id = ?1",
        params![folder_source_id(key), json],
    )?;
    Ok(())
}

/// Every tracked local folder, with its live document count, whether its path is currently present, and
/// how it sits to the others.
pub fn list_folders(state: &AppState) -> Result<Vec<LocalFolder>> {
    list_folders_by(state, &look)
}

fn list_folders_by(state: &AppState, look: &Look) -> Result<Vec<LocalFolder>> {
    // The lock is let go before the disk is asked ([`places`]).
    let mut folders = {
        let conn = state.conn()?;
        stored_folders(&conn)?
    };
    let places = places(folders.iter().map(|f| Path::new(&f.path)), look);
    for (inner, place) in places.iter().enumerate() {
        folders[inner].present = place.present;
        for (outer, around) in places.iter().enumerate() {
            if inner == outer || !takes_in(around, place, &[]) {
                continue;
            }
            // With the outer folder's excludes, so the note goes once the inner one is left out of it.
            let twice = takes_in(around, place, &folders[outer].exclude);
            if folders[inner].inside.is_none() || (twice && !folders[inner].twice) {
                folders[inner].inside = Some(folders[outer].key.clone());
                folders[inner].twice = twice;
            }
            if folders[outer].contains.is_none() {
                folders[outer].contains = Some(folders[inner].key.clone());
            }
        }
    }
    for folder in &mut folders {
        folder.path = shown_path(&folder.path);
    }
    Ok(folders)
}

/// Every tracked local folder as the registry has it: by its canonical path, and with what only the
/// disk can say (`present`, and how the folders sit to each other) left for [`list_folders`].
fn stored_folders(conn: &Connection) -> Result<Vec<LocalFolder>> {
    let mut stmt = conn.prepare(
        "SELECT id, label, folder_ids, state, last_synced_at, \
                (SELECT COUNT(*) FROM documents d \
                   WHERE d.source_type = 'index_only' AND d.source_id LIKE cs.id || ':%') \
         FROM connector_sources cs \
         WHERE provider = ?1 AND service = ?2 ORDER BY created_at",
    )?;
    let rows = stmt
        .query_map(params![PROVIDER, SERVICE], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut out = Vec::with_capacity(rows.len());
    for (id, label, raw, state, last_synced_at, indexed) in rows {
        let scope = parse_scope(raw.as_deref().unwrap_or_default());
        let key = id.strip_prefix("local:").unwrap_or(&id).to_string();
        out.push(LocalFolder {
            key,
            icloud: cloud_files::is_icloud_drive(Path::new(&scope.root)),
            download: scope.download,
            cloud_only: scope.cloud_only,
            path: scope.root,
            // A whole drive added before [`folder_label`] minded has Windows' prefix in its name.
            label: shown_path(&label),
            state,
            last_synced_at,
            indexed,
            present: false,
            exclude: scope.exclude,
            inside: None,
            twice: false,
            contains: None,
        });
    }
    Ok(out)
}

/// The absolute root path of a tracked folder, or `None` if the key isn't registered.
pub fn folder_root(conn: &Connection, key: &str) -> Result<Option<PathBuf>> {
    Ok(get_scope(conn, key)?.map(|s| PathBuf::from(s.root)))
}

/// The folder keys of every tracked local folder (for an all-folders sync).
pub fn folder_keys(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM connector_sources WHERE provider = ?1 AND service = ?2 ORDER BY created_at",
    )?;
    let keys = stmt
        .query_map(params![PROVIDER, SERVICE], |r| r.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .map(|id| id.strip_prefix("local:").unwrap_or(&id).to_string())
        .collect();
    Ok(keys)
}

/// Set a tracked folder's registry state (`ok` / `unreachable` / `error`).
pub fn set_state(conn: &Connection, key: &str, state: &str) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources SET state = ?2 WHERE id = ?1",
        params![folder_source_id(key), state],
    )?;
    Ok(())
}

/// Stamp a healthy sync: record the time and clear any failure state.
pub fn finalize_sync(conn: &Connection, key: &str) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources \
         SET last_synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), state = 'ok' WHERE id = ?1",
        params![folder_source_id(key)],
    )?;
    Ok(())
}

/// Finalize a folder pass honoring failures: a clean pass records the time + state 'ok' (via
/// [`finalize_sync`]); a pass with ANY failed item is stamped 'error' so the failure isn't hidden
/// behind a misleading 'ok' — the item retries next sync (mirrors the cloud connectors, F-29).
pub fn finalize_or_flag(conn: &Connection, key: &str, failed: bool) -> Result<()> {
    if !failed {
        return finalize_sync(conn, key);
    }
    conn.execute(
        "UPDATE connector_sources SET state = 'error' WHERE id = ?1",
        params![folder_source_id(key)],
    )?;
    Ok(())
}

/// Stop tracking a folder: soft-flag its items `unreachable` (kept findable, never hard-deleted — the
/// summaries stay searchable offline) and drop the registry row. Mirrors a cloud `disconnect`.
pub fn remove_folder(conn: &Connection, key: &str) -> Result<()> {
    let id = folder_source_id(key);
    // Through the places, never the document's own column: a file PM can still reach somewhere else
    // stays reachable, and the folder coming back finds these unreachable and clears them.
    crate::locations::set_source_state(conn, &id, index_only::SourceState::Unreachable)?;
    conn.execute("DELETE FROM connector_sources WHERE id = ?1", params![id])?;
    Ok(())
}

/// Load the persisted state of every already-indexed item under a tracked folder, keyed by source id,
/// so the reconcile can diff the walk against it (present-but-known, and known-but-absent = deleted).
pub fn known_items(conn: &Connection, key: &str) -> Result<HashMap<String, KnownItem>> {
    let id = folder_source_id(key);
    let mut stmt = conn.prepare(&format!(
        "{KNOWN_ITEM_COLUMNS} AND l.source_id LIKE ?1 || ':%'"
    ))?;
    let rows = stmt
        .query_map(params![id], known_item_row)?
        .collect::<std::result::Result<HashMap<_, _>, _>>()?;
    Ok(rows)
}

/// The three walk-side lookups below all read one item's persisted state, and all three read it from
/// its LOCATION rather than its document (#710): the pointer columns describe one place a file
/// lives, and a document may have several. The trailing `d.source_id` is the ANCHOR id — what the
/// stored `content_hash` was derived from, and therefore the only id `summary_indexed_flag` can
/// honestly ask its question with.
const KNOWN_ITEM_COLUMNS: &str =
    "SELECT l.source_id, l.external_ref, l.source_modified_at, l.source_content_hash, \
            l.source_state, d.content_hash, d.stored_summary, d.source_id \
     FROM document_locations l JOIN documents d ON d.id = l.document_id \
     WHERE d.source_type = 'index_only'";

fn known_item_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<(String, KnownItem)> {
    let sid: String = r.get(0)?;
    let content_hash: String = r.get(5)?;
    let stored_summary: Option<String> = r.get(6)?;
    let anchor_id: Option<String> = r.get(7)?;
    let summary_indexed = index_only::summary_indexed_flag(
        anchor_id.as_deref().unwrap_or_default(),
        &content_hash,
        stored_summary.as_deref(),
    );
    Ok((
        sid,
        KnownItem {
            external_ref: r.get::<_, Option<String>>(1)?,
            modified_at: r.get::<_, Option<String>>(2)?,
            content_hash: r.get::<_, Option<String>>(3)?,
            source_state: r.get::<_, String>(4)?,
            summary_indexed,
        },
    ))
}

/// The persisted state of a single already-indexed item, keyed by its source id — the watcher's
/// per-event lookup (the on-demand walk loads the whole set up front instead). `None` = never
/// indexed. The shared foundation lookup, kept to live index-only rows (like OneDrive; only Drive
/// widens to promoted rows).
pub fn known_item(conn: &Connection, source_id: &str) -> Result<Option<KnownItem>> {
    Ok(
        index_only::read_raw_item_state(conn, source_id, /* include_promoted */ false)?.map(
            |raw| KnownItem {
                external_ref: raw.external_ref,
                modified_at: raw.source_modified_at,
                content_hash: raw.source_content_hash,
                source_state: raw.source_state,
                summary_indexed: raw.summary_indexed,
            },
        ),
    )
}

/// One location of a tracked folder stored at a path, as path continuity (#1211) and the removal arm
/// weigh it: its id, its reachability, its document (the tie-break between two at one path), and
/// whether it is that document's anchor (only an anchor continues, see [`successor`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PathHolder {
    pub source_id: String,
    pub external_ref: String,
    pub source_state: String,
    pub document_id: i64,
    pub anchor: bool,
}

/// [`path_holders`]' query. The folder's ids are a RANGE of `source_id` (`local:<key>:` up to
/// `local:<key>;`, the next character), which the column's UNIQUE index answers; `LIKE` cannot use
/// it, and this runs under the DB lock for every new file's arrival. `CROSS JOIN` keeps the locations
/// the outer loop: left to itself SQLite starts from `documents`' `source_type` index, which is every
/// connector document. Ordered, so ties are stable.
const PATH_HOLDERS_SQL: &str = "SELECT l.source_id, l.external_ref, l.source_state, d.id, \
            l.source_id IS d.source_id \
     FROM document_locations l CROSS JOIN documents d ON d.id = l.document_id \
     WHERE l.source_id >= ?1 || ':' AND l.source_id < ?1 || ';' \
       AND d.source_type = 'index_only' \
       AND l.external_ref IS NOT NULL AND (?2 IS NULL OR l.external_ref = ?2) \
     ORDER BY d.id, l.source_id";

/// The folder's locations stored at `abs_path`, or at any path when `None` (the walk's pre-pass asks
/// once per folder, not once per file). A gone path can't re-derive its OS file id, which is why a
/// removal resolves its documents this way. Exact equality (letter case: see [`successor`]). Scoped
/// to the folder's ids so two folders can't cross-match.
pub fn path_holders(
    conn: &Connection,
    key: &str,
    abs_path: Option<&str>,
) -> Result<Vec<PathHolder>> {
    let mut stmt = conn.prepare(PATH_HOLDERS_SQL)?;
    let rows = stmt
        .query_map(params![folder_source_id(key), abs_path], |r| {
            Ok(PathHolder {
                source_id: r.get(0)?,
                external_ref: r.get(1)?,
                source_state: r.get(2)?,
                document_id: r.get(3)?,
                anchor: r.get(4)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Every indexed item whose stored path lies under `dir`, for the watcher's directory endpoints (a
/// renamed or deleted subfolder, which no single `external_ref` can match). Returns
/// `(source_id, external_ref, persisted state)` per row.
///
/// The prefix compare is `substr(external_ref, 1, n) = ?`, NOT `LIKE`: real paths contain `%` and `_`,
/// which a `LIKE` pattern would read as wildcards and match a sibling folder with them. The prefix
/// carries a trailing separator so `<root>/notes` can't claim `<root>/notesX`, and every row is
/// confirmed component-wise with [`ref_under_dir`] before it is acted on. Scoped to the folder's id
/// prefix so two tracked folders can't cross-match.
pub fn items_under_dir(
    conn: &Connection,
    key: &str,
    dir: &Path,
) -> Result<Vec<(String, String, KnownItem)>> {
    let id = folder_source_id(key);
    let prefix = format!("{}{}", dir.display(), std::path::MAIN_SEPARATOR);
    // SQLite's `substr` counts CHARACTERS on a TEXT value, so the bound length must too.
    let prefix_len = prefix.chars().count() as i64;
    let mut stmt = conn.prepare(&format!(
        "{KNOWN_ITEM_COLUMNS} AND l.source_id LIKE ?1 || ':%' \
           AND substr(l.external_ref, 1, ?3) = ?2"
    ))?;
    let rows = stmt
        .query_map(params![id, prefix, prefix_len], |r| {
            let (sid, item) = known_item_row(r)?;
            let external_ref: String = r.get(1)?;
            Ok((sid, external_ref, item))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .filter(|(_, external_ref, _)| ref_under_dir(external_ref, dir))
        .collect())
}

/// The [`tracked_roots`] as lean [`WatchTarget`]s (key, root, present) for the live watcher's set
/// management. It polls this every few seconds, so it takes the roots, not the store: asking a network
/// share that has gone whether a folder is there can take a minute, which the DB lock must not wait for.
pub fn watch_targets(roots: Vec<LocalRoot>) -> Vec<WatchTarget> {
    let target = |r: LocalRoot| WatchTarget {
        present: r.root.is_dir(),
        key: r.key,
        root: r.root,
    };
    roots.into_iter().map(target).collect()
}

/// Every tracked folder as a [`LocalRoot`] (key, canonical root, exclude list) — the live watcher's
/// per-event resolution set. It carries the excludes, so a create/modify event can be pruned exactly
/// as the periodic walk prunes it. No per-folder document count, unlike [`list_folders`].
pub fn tracked_roots(conn: &Connection) -> Result<Vec<LocalRoot>> {
    let mut stmt = conn.prepare(
        "SELECT id, folder_ids FROM connector_sources \
         WHERE provider = ?1 AND service = ?2 ORDER BY created_at",
    )?;
    let rows = stmt
        .query_map(params![PROVIDER, SERVICE], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|(id, raw)| {
            let key = id.strip_prefix("local:").unwrap_or(&id).to_string();
            let scope = parse_scope(raw.as_deref().unwrap_or_default());
            LocalRoot {
                key,
                root: PathBuf::from(scope.root),
                exclude: scope.exclude,
            }
        })
        .collect())
}

/// One immediate subfolder for the local folder picker: its root-relative path (what an exclude
/// stores) and its own name (what the tree shows).
#[derive(Clone, Debug, Serialize)]
pub struct LocalSubfolder {
    pub rel: String,
    pub name: String,
}

/// The immediate child subfolders of `rel` (root-relative, `/`-joined, empty = the root) inside the
/// tracked folder `root` — one lazy level of the local folder picker. Skips the same ignored dirs the
/// walk does (VCS/build/cache, dotfiles) and directory symlinks, so the tree shows only what could
/// actually be indexed. Each entry's `rel` is what an exclude stores.
pub fn list_subfolders(root: &Path, rel: &str) -> Result<Vec<LocalSubfolder>> {
    // Never let a `..`/absolute `rel` escape the tracked root — `PathBuf::join` doesn't normalise it,
    // so the OS would resolve it at read time and enumerate directories outside the folder.
    if !rel.is_empty() && !is_safe_rel(Path::new(rel)) {
        return Err(Error::Other("invalid subfolder path".into()));
    }
    let base = if rel.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel)
    };
    let mut out: Vec<LocalSubfolder> = Vec::new();
    let entries = std::fs::read_dir(&base)
        .map_err(|e| Error::Other(format!("read {}: {e}", base.display())))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let meta = match std::fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        // A directory, but not a symlinked one (the walk won't descend those below the root).
        if !meta.is_dir() || meta.file_type().is_symlink() {
            continue;
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        if is_ignored_dir(&name) {
            continue;
        }
        let child_rel = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        out.push(LocalSubfolder {
            rel: child_rel,
            name,
        });
    }
    out.sort_by_key(|s| s.name.to_lowercase());
    Ok(out)
}

/// Record a file's new mtime without re-embedding — used when the mtime moved but the content hash
/// didn't (a touch, not an edit), so the next sync doesn't re-hash it needlessly.
pub fn touch_modified_at(
    conn: &Connection,
    source_id: &str,
    modified_at: Option<&str>,
) -> Result<()> {
    // The LOCATION's pointer first: since #710 that is the column `plan_file` reads its change gate
    // back from, and `documents.source_modified_at` is only its mirror. Advancing the mirror alone
    // leaves a touched-but-unedited file (a backup tool, a metadata write) re-hashing on every
    // fifteen-minute poll for the rest of its life.
    conn.execute(
        "UPDATE document_locations SET source_modified_at = ?2 WHERE source_id = ?1",
        params![source_id, modified_at],
    )?;
    conn.execute(
        "UPDATE documents SET source_modified_at = ?2 WHERE source_id = ?1 AND source_type = 'index_only'",
        params![source_id, modified_at],
    )?;
    Ok(())
}

/// The title a renamed file's document should now carry (#1205), or `None` to leave it alone.
///
/// A local file whose body states no title of its own is titled by its file name (see
/// [`build_local_pointer`]), and a rename moves only the pointer, so that title stayed the OLD name
/// until the content next changed. It follows the new name only while it still IS the old one: a
/// title the document stated itself differs from its file name and is kept. A directory rename
/// changes no file name, so it moves nothing. Pure over the two stored paths.
pub fn title_after_rename(title: &str, old_ref: &str, new_ref: &str) -> Option<String> {
    let name = |r: &str| {
        Path::new(r)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
    };
    let (old, new) = (name(old_ref)?, name(new_ref)?);
    (title == old && new != old).then_some(new)
}

/// Apply [`title_after_rename`] to the document a renamed location belongs to, once the pointer has
/// moved. Only when that location is the document's ANCHOR (its `documents.source_id`, the place whose
/// path the document shows): a second copy of a file being renamed says nothing about the name the
/// document was given. Returns whether the title moved.
///
/// Only the row's title changes. The chunks embed the title they were cut with and are not re-embedded
/// for a rename: they pick the new name up at the next content change.
pub fn retitle_after_rename(
    conn: &Connection,
    source_id: &str,
    old_ref: &str,
    new_ref: &str,
) -> Result<bool> {
    let title: Option<String> = conn
        .query_row(
            "SELECT title FROM documents WHERE source_id = ?1 AND source_type = 'index_only'",
            params![source_id],
            |r| r.get(0),
        )
        .optional()?;
    let Some((title, new_title)) =
        title.and_then(|t| title_after_rename(&t, old_ref, new_ref).map(|n| (t, n)))
    else {
        return Ok(false);
    };
    let moved = conn.execute(
        "UPDATE documents SET title = ?3 \
         WHERE source_id = ?1 AND source_type = 'index_only' AND title = ?2",
        params![source_id, title, new_title],
    )?;
    Ok(moved > 0)
}

/// What an adoption moved off the old id: the two hashes the document's index was derived from, so
/// an unchanged file can keep that index under the new id ([`resalted_hash`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Adopted {
    pub document_id: i64,
    pub from: String,
    /// The location's change pointer before the adoption cleared it (the replaced file's bytes).
    pub source_content_hash: Option<String>,
    pub content_hash: String,
}

/// Move a local document onto its file's new OS id (#1211, [`successor`] decides which), in the
/// caller's transaction, so a pass of adoptions can share one: every place the id is stored moves
/// ([`index_only::rekey_document`]: the row, its `idx://` path, its location, a flag naming it, the
/// manifest's note), and the change pointer is cleared so the next reconcile reads the file whatever
/// its mtime says ([`plan_file`]; this one, or after a crash the next walk). The row, and so its
/// project, tags, review state, chunks and citations, stays. So does the modified time: until the file
/// is read again it is all that tells its drive from another ([`allowed_moves`]), and a sync can be
/// stopped, or the drive pulled out, before that.
///
/// The id moves rather than a second location being recorded: ext4 and XFS reuse inode numbers, and
/// a stale id would later claim an unrelated file. `None`, writing nothing, when the old id is not an
/// anchor here or the new one is already known: another reconcile got there first.
pub fn adopt_file_id(conn: &Connection, old: &str, new: &str) -> Result<Option<Adopted>> {
    let taken: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM document_locations WHERE source_id = ?1) \
             OR EXISTS(SELECT 1 FROM documents WHERE source_id = ?1 OR vault_path = 'idx://' || ?1)",
        params![new],
        |r| r.get(0),
    )?;
    if taken {
        return Ok(None);
    }
    let Some(adopted) = conn
        .query_row(
            "SELECT d.id, l.source_content_hash, d.content_hash \
             FROM document_locations l JOIN documents d ON d.id = l.document_id \
             WHERE l.source_id = ?1 AND d.source_id = ?1 AND d.source_type = 'index_only'",
            params![old],
            |r| {
                Ok(Adopted {
                    document_id: r.get(0)?,
                    from: old.to_string(),
                    source_content_hash: r.get(1)?,
                    content_hash: r.get(2)?,
                })
            },
        )
        .optional()?
    else {
        return Ok(None);
    };
    if !index_only::rekey_document(conn, old, new)? {
        return Ok(None);
    }
    Ok(Some(adopted))
}

/// Whether the file at `file`'s path is still the one `file` names: the id its path has now is the one
/// the walk listed or the event read. A save by replace gives the path a new id in between, and so does
/// another drive mounted at the same place; the old one then names a file that is gone, and the newer id
/// is the watcher's (or the next walk's).
///
/// Asked before a document moves onto the file ([`adopt_file_id`]): a walk's list, or an event, can be a
/// save behind by then, and the document would move backwards. Asked before the store is taken, because
/// a network share that has gone answers late and the window must not wait with it. A file replaced in
/// the moment between is continued from there: the id the document then has is gone as well.
fn holds_its_id(file: &LocalFile, root: &Path) -> bool {
    file.source_id
        .rsplit_once(':')
        .is_some_and(|(_, id)| file_identity(&file.abs_path, root) == id)
}

/// The content hash an adopted document carries under its new id when its file's text is unchanged,
/// or `None` when the stored chunk map does not index `text` under the old id (a summary-indexed
/// restore, a converter that changed): the reconcile then re-embeds.
///
/// An index-only `content_hash` is the text salted with the anchor id
/// ([`index_only::pointer_content_hash`]). Left alone after the id moves, the reader's alignment check
/// stops matching it, and a later file given the OLD id with the same text would collide with it on
/// the column's UNIQUE. Re-deriving it needs the text, not an embedding.
pub fn resalted_hash(adopted: &Adopted, new: &str, text: &str) -> Option<String> {
    (index_only::pointer_content_hash(&adopted.from, text) == adopted.content_hash)
        .then(|| index_only::pointer_content_hash(new, text))
}

/// Write [`resalted_hash`]'s answer and give the location (and the row's mirror of it) back the change
/// pointer the adoption cleared, so the reconcile that follows finds the file unchanged and re-embeds
/// nothing. Only while the row still carries the hash it was adopted with: a re-embed that got there
/// first stands.
pub fn resalt(conn: &Connection, adopted: &Adopted, new: &str, salted: &str) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let moved = tx.execute(
        "UPDATE documents SET content_hash = ?3 \
         WHERE id = ?1 AND source_id = ?2 AND content_hash = ?4",
        params![adopted.document_id, new, salted, adopted.content_hash],
    )?;
    if moved > 0 {
        tx.execute(
            "UPDATE document_locations SET source_content_hash = ?2 \
             WHERE source_id = ?1 AND source_content_hash IS NULL",
            params![new, adopted.source_content_hash],
        )?;
        crate::locations::sync_document(&tx, adopted.document_id)?;
    }
    tx.commit()?;
    Ok(moved > 0)
}

/// How many adoptions share one transaction (and one hold of the DB lock) on a walk's pre-pass. A
/// volume back under a new device number re-ids every file at once; one hold for all of them would
/// keep every other command waiting.
const ADOPT_CHUNK: usize = 64;

/// What the walk's pre-pass for path continuity did (#1211).
struct PrePass {
    /// The folder's known set as it stands after the adoptions.
    known: HashMap<String, KnownItem>,
    /// What each adoption moved, by new id (for [`keep_unchanged_index`]).
    adopted: HashMap<String, Adopted>,
    /// Owed adoptions left to the next walk because a Rebuild is running, both ids of each: the
    /// reconcile skips the file (ingesting it would make the pair) and the deletion sweep leaves the
    /// document alone.
    deferred: std::collections::HashSet<String>,
    /// The sync was stopped before the pre-pass knew what it owes. It moved nothing, and nothing may be
    /// marked missing on the strength of it.
    stopped: bool,
}

/// How much later a file modified at `now` ([`ingest::mtime_secs`]) was modified than PM `stored` when it
/// read the document, in whole seconds, which is what PM stores. `None` when either is unknown.
fn later_by(now: Option<i64>, stored: Option<&KnownItem>) -> Option<i64> {
    let stored = stored?.modified_at.as_deref()?;
    let stored = chrono::DateTime::parse_from_rfc3339(stored).ok()?;
    Some(now? - stored.timestamp())
}

/// The device number an item's file id names, or `None` when it names none that can change. Linux and
/// macOS give a drive the next free number each time it is mounted, so one drive can come back under
/// another. Windows' number is written on the drive ([`volume_of`]): another one is another drive.
fn device_number(source_id: &str) -> Option<&str> {
    volume_of(source_id).filter(|v| v.starts_with('i'))
}

/// What a walk found at the paths of the documents PM read under one device number.
#[derive(Default)]
struct Found<'a> {
    /// How many of those documents have a file at their path.
    documents: usize,
    /// How much later each of those files was modified than PM stored ([`later_by`]), by its id.
    later: HashMap<&'a str, Option<i64>>,
}

/// Which pairs of device numbers, the one documents were read under and the one their paths have now,
/// are one drive mounted again.
///
/// Only the modified times are compared, of the files at the documents' paths, known to PM or not
/// (`left`, [`left_behind`]). A file with the time PM stored is kept. Two numbers are one drive:
/// 1. when more files are kept than have another time;
/// 2. or, on a `complete` walk, when everything fits a drive that was edited elsewhere: no file is older
///    than PM stored, every document read there still has a file, PM knows no file under the new number
///    (`settled`), and as many files are kept as are newer. A folder's only document needs none kept:
///    there is nothing but its path to go by;
/// 3. but not when another number's documents hold some of the same paths and fit those files better,
///    or as well while the two differ on them, whether that number is recognised or not. Two sticks used
///    in turn can share handouts, and then most of what is on either fits both; the paths where each has
///    a document of its own say which one this is, and when all of those were edited nothing does.
///
/// The new number's own documents are weighed as well, a known file by the one it has: a drive put back
/// whole, or one that PM knows files on, is itself before it is another. Where PM knows no file on it,
/// they count only when they fit better: the number may have been another drive's until now.
///
/// Two numbers whose documents fit every shared path alike are one drive PM read twice, as it did before
/// #1212. Both stay, and the documents at one path are ranked as any pair is ([`successor`]).
fn recognised_drives<'a>(
    left: &[(&'a LocalFile, Vec<&'a PathHolder>)],
    known: &HashMap<String, KnownItem>,
    holders: &[PathHolder],
    settled: &std::collections::HashSet<Option<&str>>,
    complete: bool,
) -> std::collections::HashSet<(&'a str, &'a str)> {
    const KEPT: Option<i64> = Some(0);
    let mut found: HashMap<(&str, &str), Found> = HashMap::new();
    for (file, here) in left {
        let Some(new) = device_number(&file.source_id) else {
            continue;
        };
        let mut documents: Vec<&str> = here.iter().map(|h| h.source_id.as_str()).collect();
        if !documents.iter().any(|id| other_volume(id, &file.source_id)) {
            continue;
        }
        if known.contains_key(&file.source_id) {
            documents.push(&file.source_id);
        }
        let now = ingest::mtime_secs(&file.abs_path);
        for id in documents {
            let Some(old) = device_number(id) else {
                continue;
            };
            let by = later_by(now, known.get(id));
            let on = found.entry((old, new)).or_default();
            on.documents += 1;
            // Of two documents at one path, the one that knows the file speaks for the number.
            let later = on.later.entry(&file.source_id).or_insert(by);
            if by == KEPT {
                *later = by;
            }
        }
    }
    let read_under = |old| {
        let on = |h: &&PathHolder| h.anchor && device_number(&h.source_id) == Some(old);
        holders.iter().filter(on).count()
    };
    let only_document = holders.iter().filter(|h| h.anchor).count() == 1;

    let mut same = std::collections::HashSet::new();
    for (&(old, new), on) in &found {
        let times = || on.later.values().flatten();
        let kept = times().filter(|by| **by == 0).count();
        let newer = times().filter(|by| **by > 0).count();
        let older = times().count() - kept - newer;
        let fits_an_edit = || {
            complete
                && older == 0
                && read_under(old) == on.documents
                && !settled.contains(&Some(new))
                && (only_document || (kept > 0 && kept >= newer))
        };
        if old != new && (kept > newer + older || fits_an_edit()) {
            same.insert((old, new));
        }
    }

    let is_another = |&(old, new): &(&str, &str)| {
        let mine = &found[&(old, new)].later;
        found.iter().any(|(&(other, there), theirs)| {
            if other == old || there != new {
                return false;
            }
            let both = mine
                .iter()
                .filter_map(|(file, by)| Some((by, theirs.later.get(file)?)));
            let (mut kept, mut kept_there, mut differ) = (0, 0, false);
            for (by, there) in both {
                kept += usize::from(*by == KEPT);
                kept_there += usize::from(*there == KEPT);
                differ |= by != there;
            }
            let says_as_much = other != new || settled.contains(&Some(new));
            kept_there > kept || (kept_there == kept && differ && says_as_much)
        })
    };
    same.iter().filter(|p| !is_another(p)).copied().collect()
}

/// Which documents may move onto the file now at their path ([`left_behind`]), as `(old id, new id)`;
/// `None` when the sync was stopped while it read files for the answer. Only a file whose id PM does not
/// know is given one.
///
/// On one volume an id that is gone says its file was replaced, once the walk is `complete`: an absence
/// it did not see proves nothing (I-09.3). Across two volumes ([`other_volume`]) it says nothing at all.
/// A drive back under a new device number gives every file a new id, and so does another drive mounted
/// at the same place, with files of the same names (#1212). There the file has to be recognised:
/// - its bytes are the ones PM last read. That needs no absence, so it holds on an incomplete walk too;
/// - or, on a complete walk, its drive is the one PM read ([`recognised_drives`]). A file edited while
///   the drive was away then keeps its document (Bobby, 2026-12-10);
/// - or, on an incomplete one, its drive is, the file has the time PM stored, and PM has no bytes to
///   compare: an earlier move was cut short before the file was read again ([`adopt_file_id`]).
///
/// Never the inode: two fresh volumes number their first files alike. A drive that is recognised gets
/// its own documents and no other's: when two were used in turn at one place, the other's may rank
/// first, may hold the same bytes, and may have been read under the number this drive has now. One
/// number can have been both drives' in turn: where it left several documents at one path, those with
/// the file's time go before the others.
///
/// Where a document read on this volume and one read on another are both at the path, the file replaced
/// this volume's own if PM knows any file here. If it knows none, the number may have been given to
/// another drive, and this volume's own is asked last, except when PM read the same bytes for it.
///
/// An ordinary walk weighs nothing here and asks the disk nothing. Otherwise a stat for each file at a
/// path another number has a document for, and on a complete walk only the files of a drive that isn't
/// recognised are read.
fn allowed_moves<'a>(
    state: &AppState,
    files: &'a [LocalFile],
    known: &HashMap<String, KnownItem>,
    holders: &'a [PathHolder],
    complete: bool,
) -> Option<std::collections::HashSet<(&'a str, &'a str)>> {
    let left = left_behind(files, holders);
    // The volumes PM knows a file on, of those the walk listed.
    let settled: std::collections::HashSet<Option<&str>> = files
        .iter()
        .filter(|f| known.contains_key(&f.source_id))
        .map(|f| volume_of(&f.source_id))
        .collect();
    let recognised = recognised_drives(&left, known, holders, &settled, complete);
    let last_read = |h: &PathHolder| known.get(&h.source_id)?.content_hash.as_deref();

    // Whether a file holds the bytes PM last read for a document, each file read once at most.
    let mut digests: HashMap<&str, Option<String>> = HashMap::new();
    let mut same_bytes = |h: &PathHolder, f: &'a LocalFile| -> Option<bool> {
        let Some(last_read) = last_read(h) else {
            return Some(false);
        };
        let digest = match digests.entry(&f.source_id) {
            std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::hash_map::Entry::Vacant(e) => {
                if stop_asked(state) {
                    return None;
                }
                // Reading one that is only in the cloud would download it, for a comparison.
                let bytes = (!cloud_files::only_in_cloud(&f.abs_path))
                    .then(|| std::fs::read(&f.abs_path).ok())
                    .flatten();
                e.insert(bytes.map(|b| ingest::hex_digest(&b)))
            }
        };
        Some(digest.as_deref() == Some(last_read))
    };

    let mut allowed = std::collections::HashSet::new();
    for (file, here) in left {
        if known.contains_key(&file.source_id) {
            continue;
        }
        let (mut across, replaced): (Vec<_>, Vec<_>) = here
            .into_iter()
            .partition(|h| other_volume(&h.source_id, &file.source_id));
        if !replaced.is_empty() && settled.contains(&volume_of(&file.source_id)) {
            across.clear();
        }
        let same_drive = |h: &&'a PathHolder| {
            let numbers = (device_number(&h.source_id), device_number(&file.source_id));
            matches!(numbers, (Some(old), Some(new)) if recognised.contains(&(old, new)))
        };
        // Asked only when it matters, and once.
        let now = std::cell::LazyCell::new(|| ingest::mtime_secs(&file.abs_path));
        let kept_its_time = |h: &&'a PathHolder| later_by(*now, known.get(&h.source_id)) == Some(0);
        let its_own = across.iter().any(same_drive);
        if its_own {
            across.retain(same_drive);
            if across.len() > 1 && across.iter().any(kept_its_time) {
                across.retain(kept_its_time);
            }
        }
        let mut moves = Vec::new();
        for h in across {
            let unread = || last_read(h).is_none() && kept_its_time(&h);
            if (its_own && (complete || unread())) || same_bytes(h, file)? {
                moves.push(h);
            }
        }
        if complete {
            let same_read = |r: &PathHolder| {
                last_read(r).is_some() && moves.iter().any(|m| last_read(m) == last_read(r))
            };
            let nothing_else = moves.is_empty();
            let own: Vec<_> = replaced
                .into_iter()
                .filter(|r| nothing_else || same_read(r))
                .collect();
            moves.extend(own);
        }
        allowed.extend(
            moves
                .into_iter()
                .map(|h| (h.source_id.as_str(), file.source_id.as_str())),
        );
    }
    Some(allowed)
}

/// Make the adoptions of `chunk`, `(old id, new id)` each, in one transaction: what each moved, by its
/// new id, or `None` when a Rebuild runs and nothing may move. `still_there` says whether a new id's path
/// still holds it ([`holds_its_id`]), and is asked for the whole chunk before the store is taken.
fn adopt_chunk(
    state: &AppState,
    chunk: &[(String, String)],
    still_there: impl Fn(&str) -> bool,
) -> Result<Option<Vec<(String, Adopted)>>> {
    let there: Vec<_> = chunk.iter().filter(|(_, new)| still_there(new)).collect();
    let conn = state.conn()?;
    // Under the lock, so a Rebuild's manifest snapshot (read under it too) is taken either before these
    // commit, with their re-keys carried, or after this sees it running.
    if state.rebuild_running() {
        return Ok(None);
    }
    let tx = conn.unchecked_transaction()?;
    let mut done = Vec::new();
    for (old, new) in there {
        if let Some(adopted) = adopt_file_id(&tx, old, new)? {
            done.push((new.clone(), adopted));
        }
    }
    tx.commit()?;
    Ok(Some(done))
}

/// The walk's pre-pass for path continuity: make the adoptions [`plan_adoptions`] owes, of those that
/// are allowed ([`allowed_moves`]), carry them into the manifest, and return the folder's known set as
/// it now stands. The store is asked for holders only when an unknown file sits at a stored path, so a
/// settled folder costs one pass over the walk in memory.
///
/// The walk listed the files a moment ago, so each adoption first checks that the file's path still
/// holds the id it was listed with ([`holds_its_id`]). The known set is read again whenever the store
/// was asked, adopted or not: the watcher may have moved a document since it was loaded, and a stale
/// set would read that document's new id as a new file and its old one as deleted. Adoptions are
/// committed in chunks with the lock released between them, carried together, and carried even when a
/// later chunk fails. None is made while a Rebuild runs (its manifest snapshot would bring the old id
/// back as a second document); those are deferred to the next walk.
fn adopt_replaced_files(
    state: &AppState,
    key: &str,
    root: &Path,
    files: &[LocalFile],
    known: HashMap<String, KnownItem>,
    complete: bool,
) -> Result<PrePass> {
    let mut pass = PrePass {
        known,
        adopted: HashMap::new(),
        deferred: std::collections::HashSet::new(),
        stopped: false,
    };
    let owed = {
        let stored: std::collections::HashSet<&str> = pass
            .known
            .values()
            .filter_map(|k| k.external_ref.as_deref())
            .collect();
        files.iter().any(|f| {
            !pass.known.contains_key(&f.source_id)
                && stored.contains(f.abs_path.to_string_lossy().as_ref())
        })
    };
    if !owed {
        return Ok(pass);
    }
    let holders = {
        let conn = state.conn()?;
        // Read again with the holders: what PM last read of a file is weighed against the file itself.
        pass.known = known_items(&conn, key)?;
        path_holders(&conn, key, None)?
    };
    // The lock is let go before files are read.
    let Some(allowed) = allowed_moves(state, files, &pass.known, &holders, complete) else {
        pass.stopped = true;
        return Ok(pass);
    };
    let plan = plan_adoptions(files, &pass.known, &holders, |h, f| {
        allowed.contains(&(h.source_id.as_str(), f.source_id.as_str()))
    });
    let by_id: HashMap<&str, &LocalFile> =
        files.iter().map(|f| (f.source_id.as_str(), f)).collect();
    let mut failed = None;
    for chunk in plan.chunks(ADOPT_CHUNK) {
        match adopt_chunk(state, chunk, |new| holds_its_id(by_id[new], root)) {
            Ok(Some(done)) => pass.adopted.extend(done),
            Ok(None) => pass
                .deferred
                .extend(chunk.iter().flat_map(|(o, n)| [o.clone(), n.clone()])),
            Err(e) => {
                failed = Some(e);
                break;
            }
        }
    }
    if !pass.adopted.is_empty() {
        state.carry_rekeys();
    }
    if let Some(e) = failed {
        return Err(e);
    }
    pass.known = {
        let conn = state.conn()?;
        known_items(&conn, key)?
    };
    Ok(pass)
}

// --- path continuity on the watcher's route (#1211) ------------------------

/// The presence sets the watcher's path continuity asks ([`successor`]): per tracked folder, the ids
/// its last walk found (`None` when that walk could not see everything) and when the walk started. A
/// walk that started after a batch was handed over answers for every event in it ([`batch_changes`]),
/// so a batch of replaced files (a checkout or a pull, a sync client, an archive unpacked over a
/// folder) costs one walk, not one per file. It also keeps how many files each folder's last walk
/// listed, and when that walk started, kept when the walk itself is forgotten: what says a folder is
/// too large to walk here ([`PRESENCE_WALK_MAX`]) while its documents still lag its files, for
/// [`PRESENCE_SIZE_KEPT`].
pub(crate) struct Presence {
    walks: HashMap<String, (Instant, Option<std::collections::HashSet<String>>)>,
    sizes: HashMap<String, (Instant, usize)>,
    walker: Walker,
}

/// How long the size of a folder's last presence walk counts ([`Presence`]): fifteen minutes. A folder
/// that shrank below [`PRESENCE_WALK_MAX`] (files deleted, a large subfolder excluded) is walked on the
/// watcher's route again once its size is that old, and one still large costs at most one presence
/// walk per fifteen minutes, each for a save by replace at a document's path.
const PRESENCE_SIZE_KEPT: Duration = Duration::from_secs(15 * 60);

/// How [`Presence`] walks a folder: [`walk`], or a counted one in a test.
type Walker = Box<dyn FnMut(&Path, &[String]) -> (Vec<LocalFile>, bool) + Send>;

/// How [`gather_folder`] walks a folder: [`walk`], or one a test acts inside.
type WalkWith<'a> = dyn Fn(&Path, &[String]) -> (Vec<LocalFile>, bool) + 'a;

impl Presence {
    pub(crate) fn new() -> Self {
        Self::with_walker(Box::new(walk))
    }

    fn with_walker(walker: Walker) -> Self {
        Self {
            walks: HashMap::new(),
            sizes: HashMap::new(),
            walker,
        }
    }

    /// How many files `key`'s last walk listed, or 0 before its first and once that walk started
    /// [`PRESENCE_SIZE_KEPT`] or more before `at` (when the batch asking was handed over).
    fn last_size(&self, key: &str, at: Instant) -> usize {
        self.sizes
            .get(key)
            .filter(|(walked, _)| at.saturating_duration_since(*walked) < PRESENCE_SIZE_KEPT)
            .map_or(0, |(_, size)| *size)
    }

    /// The ids in `folder` as of a walk that started after `at`, walking it now when the last one is
    /// older. `None` when that walk could not see everything: an absence it did not see proves nothing
    /// (I-09.3).
    fn of(
        &mut self,
        folder: &LocalRoot,
        at: Instant,
    ) -> Option<&std::collections::HashSet<String>> {
        let fresh = self
            .walks
            .get(&folder.key)
            .is_some_and(|(started, _)| *started >= at);
        if !fresh {
            let started = Instant::now();
            let (files, truncated) = (self.walker)(&folder.root, &folder.exclude);
            self.sizes
                .insert(folder.key.clone(), (started, files.len()));
            let ids = (!truncated).then(|| files.into_iter().map(|f| f.source_id).collect());
            self.walks.insert(folder.key.clone(), (started, ids));
        }
        self.walks
            .get(&folder.key)
            .and_then(|(_, ids)| ids.as_ref())
    }

    /// Drop the walks that started before `cutoff`: no event still to come is that old.
    fn forget_before(&mut self, cutoff: Instant) {
        self.walks.retain(|_, (started, _)| *started >= cutoff);
    }
}

/// What the watcher does with an arriving file, decided by [`plan_arrival`].
#[derive(Debug)]
pub(crate) enum Arrival {
    /// Its id is known: reconcile with this state.
    Known(KnownItem),
    /// The document at its path moved onto its id: reconcile from [`adopted_state`].
    Adopted(Adopted),
    /// No document of the folder continues as this file: ingest it.
    New,
    /// An id PM does not know at a stored path while a Rebuild runs, in a folder too large to walk on
    /// the watcher's route, or whose document's file was on another volume: left to the folder's walk.
    Deferred,
}

/// The file at `path` as the walk would list it, or `None`: when the walk would not list it (gone, not
/// a file, filtered by type, size or name, inside a directory the walk skips: ignored, excluded, too
/// deep), and for a symlink the walk does not list ([`walk_lists_link`]: a link to a file the walk
/// lists itself shares its OS id, so reconciling the link's path would move that document onto it).
/// The watcher indexes nothing the walk skips, or the next walk marks it missing again.
fn arriving_file(path: &Path, folder: &LocalRoot) -> Option<LocalFile> {
    let mut meta = std::fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() {
        if !walk_lists_link(path, &folder.root, &folder.exclude) {
            return None;
        }
        // The target's size, as the walk reads it.
        meta = std::fs::metadata(path).ok()?;
    }
    if !meta.is_file() {
        return None;
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    if !should_index(path, meta.len(), name.starts_with('.')) {
        return None;
    }
    if let Ok(rel) = path.strip_prefix(&folder.root) {
        if !walk_admits_file(rel, &folder.exclude) {
            return None;
        }
    }
    Some(LocalFile {
        source_id: source_id_for(&folder.key, &file_identity(path, &folder.root)),
        abs_path: path.to_path_buf(),
        rel_path: path
            .strip_prefix(&folder.root)
            .unwrap_or(path)
            .to_string_lossy()
            .to_string(),
        size: meta.len(),
    })
}

/// Above this size a folder is not walked on the watcher's route ([`plan_arrival`]): the presence
/// walk stats every file (on Windows it opens each one for its id), and the processor waits for it,
/// every tracked folder's events with it. The size is the larger of the folder's stored locations
/// ([`folder_locations`]) and the files its last presence walk listed, if that walk is recent
/// ([`Presence`], [`PRESENCE_SIZE_KEPT`]): during a large folder's first sync its documents lag its
/// files by hours, and only the walk's own count says it is large; the first save by replace there
/// walks, then one every fifteen minutes at most. Such a folder's replaced file is left to its
/// arrival walk instead ([`Arrival::Deferred`]), which starts once the watcher has been quiet five
/// seconds, a minute at the latest ([`arrival_walks_due`]), and whose pre-pass adopts it: until then
/// the document keeps its old text, not a second document.
const PRESENCE_WALK_MAX: i64 = 20_000;

/// How many locations of a tracked folder the store holds: every id a document of the folder is
/// stored under, a "Source missing" one too, so a document with a second location counts twice. A
/// range of the UNIQUE `source_id` index, so it never reads the documents.
fn folder_locations(conn: &Connection, key: &str) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT count(*) FROM document_locations WHERE source_id > ?1 || ':' AND source_id < ?1 || ';'",
        params![folder_source_id(key)],
        |r| r.get(0),
    )?)
}

/// Path continuity on the watcher's route, the synchronous half (#1211): for a file whose event
/// happened by `at` (when its batch was handed over), its known state, or, for an id PM does not know at
/// a path a document of its folder is stored at whose own id is gone from the folder ([`successor`]),
/// that document moved onto it.
///
/// The presence test is the folder's own walk, its enumeration and gates, so this route and the walk's
/// pre-pass agree, and one walk serves every event it post-dates ([`Presence`]). The adoption runs only
/// while the path still holds the file's id ([`holds_its_id`]). When it writes nothing because the
/// store moved meanwhile (a walk's pre-pass adopted the document first, perhaps onto an id the path no
/// longer holds), the state is read again and the decision made once more: the id may be known by now,
/// or the document may continue from where the walk left it. While a Rebuild runs nothing is adopted:
/// the Rebuild restores from a snapshot of the manifest, and would bring the old id back as a second
/// document. An incomplete walk proves no absence (I-09.3): the file is new. A folder too large to walk
/// here ([`PRESENCE_WALK_MAX`]) leaves the file to its arrival walk, as a Rebuild does. So does a
/// document at the path whose id names another volume: which of them the file continues is weighed over
/// the whole folder, and may take reading files ([`allowed_moves`]).
pub(crate) fn plan_arrival(
    state: &AppState,
    folder: &LocalRoot,
    file: &LocalFile,
    at: Instant,
    presence: &mut Presence,
) -> Result<Arrival> {
    let path = file.abs_path.to_string_lossy().to_string();
    for _ in 0..2 {
        let (holders, large) = {
            let conn = state.conn()?;
            if let Some(known) = known_item(&conn, &file.source_id)? {
                return Ok(Arrival::Known(known));
            }
            let holders = path_holders(&conn, &folder.key, Some(&path))?;
            let large = holders.iter().any(|h| h.anchor)
                && (presence.last_size(&folder.key, at) as i64 > PRESENCE_WALK_MAX
                    || folder_locations(&conn, &folder.key)? > PRESENCE_WALK_MAX);
            (holders, large)
        };
        if !holders.iter().any(|h| h.anchor) {
            return Ok(Arrival::New);
        }
        let from_another_volume = holders
            .iter()
            .any(|h| h.anchor && other_volume(&h.source_id, &file.source_id));
        if large || from_another_volume || state.rebuild_running() {
            return Ok(Arrival::Deferred);
        }
        let Some(present) = presence.of(folder, at) else {
            return Ok(Arrival::New);
        };
        let Some(holder) = successor(&holders, |id| present.contains(id)) else {
            return Ok(Arrival::New);
        };
        let owed = [(holder.source_id.clone(), file.source_id.clone())];
        match adopt_chunk(state, &owed, |_| holds_its_id(file, &folder.root))? {
            None => return Ok(Arrival::Deferred),
            Some(done) => {
                if let Some((_, adopted)) = done.into_iter().next() {
                    return Ok(Arrival::Adopted(adopted));
                }
            }
        }
    }
    let conn = state.conn()?;
    Ok(known_item(&conn, &file.source_id)?.map_or(Arrival::New, Arrival::Known))
}

/// The synchronous half of a removal reported for `path` (#1211), in the order it must run.
///
/// First, when the path holds a file the walk would list whose id is not one of the path's documents,
/// that file's arrival ([`plan_arrival`]): the removal overtook it. macOS can fold a save by replace
/// into one event, notify can hand over the removal after the create, and the debouncer can drop the
/// create from the path's queue, so the replacement's own event may come later or not at all. Weighed
/// the other way round, the removal marks the document missing while its file is present, and a pair
/// left by an older build flips to its older row (see [`successor`]).
///
/// Then the documents the removal makes "Source missing": every one stored at the path except the one
/// whose own file is there now ([`removal_targets`]), with the state each is reconciled from. None
/// when the replacement was deferred to the folder's walk: that walk settles the path.
#[allow(clippy::type_complexity)]
pub(crate) fn plan_removal(
    state: &AppState,
    folder: &LocalRoot,
    path: &Path,
    at: Instant,
    presence: &mut Presence,
) -> Result<(Option<(LocalFile, Arrival)>, Vec<(String, KnownItem)>)> {
    let abs = path.to_string_lossy().to_string();
    let first = match arriving_file(path, folder) {
        Some(file) => {
            let holders = {
                let conn = state.conn()?;
                path_holders(&conn, &folder.key, Some(&abs))?
            };
            if holders.is_empty() || holders.iter().any(|h| h.source_id == file.source_id) {
                None
            } else {
                let arrival = plan_arrival(state, folder, &file, at, presence)?;
                Some((file, arrival))
            }
        }
        None => None,
    };
    if matches!(first, Some((_, Arrival::Deferred))) {
        // The replacement waits for the folder's walk, whose pre-pass continues the document: marked
        // missing now, it would read "Source missing" with its file present until then.
        return Ok((first, Vec::new()));
    }
    let live = std::fs::symlink_metadata(path)
        .is_ok()
        .then(|| source_id_for(&folder.key, &file_identity(path, &folder.root)));
    let conn = state.conn()?;
    let mut missing = Vec::new();
    for holder in removal_targets(
        &path_holders(&conn, &folder.key, Some(&abs))?,
        live.as_deref(),
    ) {
        if let Some(known) = known_item(&conn, &holder.source_id)? {
            missing.push((holder.source_id.clone(), known));
        }
    }
    Ok((first, missing))
}

/// An adopted file's state for the reconcile that reads it again (#1211), once
/// [`keep_unchanged_index`] has had its go. Changed bytes come back with no change pointer, so the
/// reconcile re-embeds the document in place; unchanged ones with the pointer restored, so it does
/// nothing. A missing document comes back with its file either way (`came_back`). `convert` turns the
/// file into the text PM indexes (the sidecar).
fn adopted_state(
    state: &AppState,
    file: &LocalFile,
    adopted: &Adopted,
    convert: &dyn Fn(&Path) -> Result<String>,
) -> Result<Option<KnownItem>> {
    if let Err(e) = keep_unchanged_index(state, file, adopted, convert) {
        // Not fatal: the cleared pointer makes the reconcile re-embed instead.
        eprintln!("local folder: an adopted file's index was not kept ({e}); it is re-read");
    }
    let conn = state.conn()?;
    known_item(&conn, &file.source_id)
}

/// Keep the index of an adopted file whose bytes did not change (the same text saved by replace, or
/// a volume back under a new device number): convert it, and when the stored chunk map indexes that
/// text, re-derive the content hash under the new id ([`resalted_hash`], [`resalt`]). A conversion,
/// never an embedding. Changed bytes, or a map that does not match, are left to the reconcile.
fn keep_unchanged_index(
    state: &AppState,
    file: &LocalFile,
    adopted: &Adopted,
    convert: &dyn Fn(&Path) -> Result<String>,
) -> Result<()> {
    let Some(before) = adopted.source_content_hash.as_deref() else {
        return Ok(());
    };
    // Left to the reconcile, which asks whether it may be downloaded.
    if cloud_files::only_in_cloud(&file.abs_path) {
        return Ok(());
    }
    if ingest::hex_digest(&std::fs::read(&file.abs_path)?) != before {
        return Ok(());
    }
    let text = convert(&file.abs_path)?;
    let Some(salted) = resalted_hash(adopted, &file.source_id, text.trim()) else {
        return Ok(());
    };
    let conn = state.conn()?;
    resalt(&conn, adopted, &file.source_id, &salted)?;
    Ok(())
}

/// The walk's phase 2 for one listed file, before its reconcile (#1211): the state to reconcile it
/// with, or `None` to skip it. An adopted file's state is read after [`adopted_state`]. A file with no
/// document whose path no longer holds its id was replaced again after the walk listed it (saved
/// again while a long pass ran, and adopted onto by the watcher): the newer id is the watcher's or the
/// next walk's, and ingesting this one would make a document for a file that is gone.
fn walk_entry(
    state: &AppState,
    root: &Path,
    file: &LocalFile,
    known: Option<KnownItem>,
    adopted: Option<&Adopted>,
    convert: &dyn Fn(&Path) -> Result<String>,
) -> Result<Option<Option<KnownItem>>> {
    let known = match adopted {
        Some(adopted) => adopted_state(state, file, adopted, convert)?,
        None => known,
    };
    Ok((known.is_some() || holds_its_id(file, root)).then_some(known))
}

/// The sidecar's conversion of a file, as [`adopted_state`] takes it.
fn sidecar_text(state: &AppState, path: &Path) -> Result<String> {
    let how = How::for_index(Choices::read(&*state.conn()?)?);
    let (read, _) = text_of_blocking(&state.sidecar, path, &how)?;
    Ok(read.map(|r| r.text).unwrap_or_default())
}

/// Run `f` with the app's state on the blocking pool: the routes' synchronous halves stat, walk and
/// convert, which must not pin an async worker.
async fn on_blocking_pool<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce(&AppState) -> Result<T> + Send + 'static,
) -> Result<T> {
    let app = app.clone();
    spawn_blocking(move || f(app.state::<AppState>().inner()))
        .await
        .map_err(|e| Error::Other(format!("local folder task panicked: {e}")))?
}

// --- sync progress + report (mirrors the Drive/OneDrive shapes) ------------

/// One file the sync attempted but couldn't index (unsupported/empty, or a read error), for the report.
#[derive(Clone, Debug, Serialize)]
pub struct LocalSyncIssue {
    pub name: String,
    pub reason: String,
}

/// The outcome of a sync pass, shown in Settings and stashed in the live snapshot so a user returning
/// after it finished still sees the result.
#[derive(Clone, Debug, Serialize, Default)]
pub struct LocalSyncReport {
    pub indexed: usize,
    pub updated: usize,
    pub removed: usize,
    pub skipped: usize,
    pub failed: usize,
    /// The user pressed Stop — already-indexed files are kept; the rest were left for next time.
    pub cancelled: bool,
    pub issues: Vec<LocalSyncIssue>,
    /// True when more files couldn't be indexed than the capped `issues` list holds.
    pub issues_truncated: bool,
}

/// Progress broadcast on the global `local://sync` event, the same `counted`/`item`/`finished` shape
/// the cloud connectors use, so the UI reuses `IngestProgress` verbatim.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LocalSyncEvent {
    /// The total this PASS will work through, and which folder it is for (`None` = every folder).
    /// A run can span several passes — see [`crate::connector_sync::SyncQueue`] — so this is also how
    /// the UI learns a folder it is showing as "Queued" has come up.
    Counted {
        total: usize,
        target: Option<String>,
    },
    Item {
        processed: usize,
        total: usize,
        name: String,
    },
    /// `None` = nothing to say, so what is on screen stays ([`connector_sync::settle_report`]).
    Finished { report: Option<LocalSyncReport> },
}

impl connector_sync::RunReport for LocalSyncReport {
    fn adds_nothing_to(&self, shown: Option<&Self>) -> bool {
        let listed = |i: &LocalSyncIssue| {
            shown.is_some_and(|s| {
                s.issues
                    .iter()
                    .any(|o| o.name == i.name && o.reason == i.reason)
            })
        };
        self.indexed + self.updated + self.removed == 0
            && !self.cancelled
            && self.issues.iter().all(listed)
            && (!self.issues_truncated || shown.is_some_and(|s| s.issues_truncated))
    }
}

// ===== Local-folder indexing (board card 6) =====
//
// A third index-only source (siblings: Drive, OneDrive), reading from the filesystem. This first card
// reconciles a tracked folder on demand — the live `notify` watcher is the next card. The engine
// mirrors `drive_sync_core`: detached + single-flight + crash-resumable, broadcasting progress on
// `local://sync` (the same `counted`/`item`/`finished` shape) so the UI reuses `IngestProgress`. All
// change SEMANTICS are the shared foundation's (`index_only::react`/`apply_actions`); this only
// supplies DETECTION (walk + mtime→hash) and the on-disk body fetch.

/// Settings key marking a local-folder sync started but not cleanly finished (the crash-resume marker,
/// sibling of [`crate::cloud_sync::DRIVE_SYNC_PENDING_KEY`]).
pub(crate) const LOCAL_SYNC_PENDING_KEY: &str = "local_sync_pending";

/// Apply `f` to the local-folder sync snapshot, best-effort (a poisoned lock is skipped).
fn with_local_snap(app: &AppHandle, f: impl FnOnce(&mut crate::LocalFolderSyncState)) {
    let state = app.state::<AppState>();
    // Bind the guard to a named local before `if let` so the lock `Result` temporary (which borrows
    // `state`) drops before `state` does — the E0597 pitfall the Drive snapshot helper documents.
    let guard = state.local_sync.lock();
    if let Ok(mut snap) = guard {
        f(&mut snap);
    }
}

/// Update the snapshot + broadcast a `local://sync` progress event globally (the local mirror of the
/// cloud engines' `emit_drive_progress` / `emit_onedrive_progress`).
fn emit_local_progress(app: &AppHandle, ev: LocalSyncEvent) {
    with_local_snap(app, |snap| match &ev {
        LocalSyncEvent::Counted { total, .. } => {
            snap.total = Some(*total);
            snap.processed = 0;
        }
        LocalSyncEvent::Item {
            processed, total, ..
        } => {
            snap.processed = *processed;
            snap.total = Some(*total);
        }
        LocalSyncEvent::Finished { .. } => {}
    });
    let _ = app.emit("local://sync", ev);
}

/// Fold one pass's report into the run's running total, without emitting. The local mirror of
/// [`crate::cloud_sync`]'s accumulator, and for the same reason: a run is one or more passes, and
/// reporting only the last would end a run that indexed 50 files by announcing "0 indexed".
fn accumulate_local_pass(app: &AppHandle, report: LocalSyncReport) {
    with_local_snap(app, |snap| match snap.run_report.as_mut() {
        None => snap.run_report = Some(report),
        Some(run) => merge_local_pass_into_run(run, report),
    });
}

/// Add one pass's counts to the run's — the local mirror of `cloud_sync::merge_pass_into_run`, with
/// the same rules (`cancelled` is the last pass's, the issue list stays capped, truncation sticky).
fn merge_local_pass_into_run(run: &mut LocalSyncReport, pass: LocalSyncReport) {
    run.indexed += pass.indexed;
    run.updated += pass.updated;
    run.removed += pass.removed;
    run.skipped += pass.skipped;
    run.failed += pass.failed;
    run.cancelled = pass.cancelled;
    let room = connector_sync::MAX_REPORT_ISSUES.saturating_sub(run.issues.len());
    if pass.issues.len() > room {
        run.issues_truncated = true;
    }
    run.issues.extend(pass.issues.into_iter().take(room));
    run.issues_truncated |= pass.issues_truncated;
}

/// Emit the run's single terminal event from the accumulated totals. Called once by
/// [`connector_sync::run_detached_sync`] after the final pass, on every exit path.
fn emit_local_run_finished(app: &AppHandle) {
    let report = {
        // Bind the state to a named local so its temporary outlives the guard borrowed from it
        // (the E0716 trap the Drive snapshot helper documents).
        let state = app.state::<AppState>();
        let guard = state.local_sync.lock();
        guard.ok().and_then(|snap| snap.announce.clone())
    };
    let _ = app.emit("local://sync", LocalSyncEvent::Finished { report });
    crate::duplicates::sweep_arrivals(app);
}

/// True if the running local-folder sync has been asked to stop.
fn local_sync_cancelled(app: &AppHandle) -> bool {
    stop_asked(app.state::<AppState>().inner())
}

fn stop_asked(state: &AppState) -> bool {
    // A pass whose vault has gone has nothing to do any more either.
    state.local_sync_cancel.load(Ordering::SeqCst) || state.check_begun_here().is_err()
}

/// Record a local file that couldn't be indexed, up to the shared report cap.
fn record_local_issue(
    issues: &mut Vec<LocalSyncIssue>,
    truncated: &mut bool,
    name: &str,
    reason: &str,
) {
    if issues.len() < connector_sync::MAX_REPORT_ISSUES {
        issues.push(LocalSyncIssue {
            name: name.to_string(),
            reason: reason.to_string(),
        });
    } else {
        *truncated = true;
    }
}

/// The sync engine behind [`crate::commands::sync_local_folder`] and
/// [`crate::commands::resume_local_folder_sync`]. Single-flight (a
/// request arriving mid-sync folds into one follow-up all-folders pass), detached (progress via the
/// global `local://sync` event + [`crate::LocalFolderSyncState`]), and crash-resumable (a marker
/// persisted while running, cleared on the clean exit). Returns the number of items touched.
pub(crate) async fn local_sync_core(
    app: &AppHandle,
    folder: Option<String>,
    by: StartedBy,
) -> Result<usize> {
    let st: &AppState = app.state::<AppState>().inner();
    connector_sync::run_detached_sync(
        st,
        &st.local_sync,
        &st.local_sync_cancel,
        LOCAL_SYNC_PENDING_KEY,
        folder,
        by,
        // The local connector covers the same ground whichever request a pass is answering, so
        // `req.rerun` is unused here (Drive's Shared-with-me widening is the only reader).
        |req: connector_sync::PassRequest| run_local_sync(app, req.target),
        || emit_local_run_finished(app),
    )
    .await
}

/// One folder's gathered work: the walk result + the known-item set, or a `missing` root to fan out.
struct FolderWork {
    key: String,
    root: std::path::PathBuf,
    files: Vec<LocalFile>,
    known: std::collections::HashMap<String, KnownItem>,
    missing: bool,
    /// The walk did not provably see everything — it hit `MAX_COLLECTED_FILES`, or a directory/entry
    /// it could not read. An incomplete enumeration; don't infer deletions from it.
    truncated: bool,
    /// The system wouldn't let PM open the folder at all ([`refused_reason`]).
    refused: bool,
    /// What the pre-pass moved, by new id: the files whose documents it adopted (#1211).
    adopted: HashMap<String, Adopted>,
    /// What phase 2 skips and the sweep marks missing ([`plan_walk`]).
    plan: WalkPlan,
}

/// What a walk's phase 2 leaves alone and what its deletion sweep marks missing (#1211).
#[derive(Debug, Default, PartialEq, Eq)]
struct WalkPlan {
    /// Listed files phase 2 does not reconcile: adoptions a Rebuild deferred (ingesting the file
    /// would make the pair).
    skip: std::collections::HashSet<String>,
    /// Known documents the sweep marks "Source missing", in id order.
    sweep: Vec<String>,
}

/// Decide [`WalkPlan`] from the walk's `files`, the folder's known ids as read `before` the walk, the
/// known set as it stands after the pre-pass (`known`), the ids the pre-pass `deferred`, and whether
/// the walk was `complete`.
///
/// The sweep marks a document only when it was known before the walk started and the walk did not
/// list it. The known set is read again after the pre-pass, and by then the watcher may have made or
/// moved a document the walk could not list: a file that arrived in a directory the walk had already
/// read, or a save by replace the watcher adopted onto an id newer than the one the walk listed.
/// Marking those would leave a present file "Source missing" until the next walk or save. Neither
/// side of a deferred adoption is touched, and an incomplete walk marks nothing (I-09.3).
fn plan_walk(
    files: &[LocalFile],
    before: &std::collections::HashSet<String>,
    known: &HashMap<String, KnownItem>,
    deferred: &std::collections::HashSet<String>,
    complete: bool,
) -> WalkPlan {
    let listed: std::collections::HashSet<&str> =
        files.iter().map(|f| f.source_id.as_str()).collect();
    let mut sweep: Vec<String> = known
        .keys()
        .filter(|id| {
            complete
                && before.contains(*id)
                && !listed.contains(id.as_str())
                && !deferred.contains(*id)
        })
        .cloned()
        .collect();
    sweep.sort();
    WalkPlan {
        skip: files
            .iter()
            .filter(|f| deferred.contains(&f.source_id))
            .map(|f| f.source_id.clone())
            .collect(),
        sweep,
    }
}

impl WalkPlan {
    /// Whether the folder is owed a walk once the Rebuild ends: it deferred adoptions, and nothing
    /// else comes back for them (the watcher owes walks only for what it saw itself).
    fn owes_a_walk(&self) -> bool {
        !self.skip.is_empty()
    }
}

/// A walk's phase 1 for one folder, synchronous so a test drives it whole (#1211): read the folder's
/// scope and known set, walk it with `walker`, make the adoptions the walk owes
/// ([`adopt_replaced_files`]), and decide what phase 2 skips and the sweep marks ([`plan_walk`]) from
/// the known ids as read before the walk started. `None` when the folder left the registry meanwhile;
/// a root that is not a directory comes back `missing`, for the pass to fan out.
fn gather_folder(state: &AppState, key: &str, walker: &WalkWith<'_>) -> Result<Option<FolderWork>> {
    let (scope, known) = {
        let conn = state.conn()?;
        let Some(scope) = get_scope(&conn, key)? else {
            return Ok(None);
        };
        (scope, known_items(&conn, key)?)
    };
    let root = PathBuf::from(&scope.root);
    if !root.is_dir() {
        return Ok(Some(FolderWork {
            key: key.to_string(),
            root,
            files: Vec::new(),
            known,
            missing: true,
            truncated: false,
            refused: false,
            adopted: HashMap::new(),
            plan: WalkPlan::default(),
        }));
    }
    let before: std::collections::HashSet<String> = known.keys().cloned().collect();
    let (files, truncated) = walker(&root, &scope.exclude);
    let refused = truncated && files.is_empty() && is_refused(&root);
    let files = one_path_per_file(files, &known);
    // Path continuity (#1211): a file replaced since the last pass, or while PM was closed, is its
    // document's file under a new id. Before the total is counted and the reconcile runs, so the old
    // id is not swept as missing and the new one not ingested beside it. On an incomplete walk only
    // what needs no absence is adopted (I-09.3).
    let pass = adopt_replaced_files(state, key, &root, &files, known, !truncated)?;
    let complete = !truncated && !pass.stopped;
    let plan = plan_walk(&files, &before, &pass.known, &pass.deferred, complete);
    Ok(Some(FolderWork {
        key: key.to_string(),
        root,
        files,
        known: pass.known,
        missing: false,
        truncated,
        refused,
        adopted: pass.adopted,
        plan,
    }))
}

/// Whether the system keeps PM out of `root` itself.
fn is_refused(root: &Path) -> bool {
    std::fs::read_dir(root).is_err_and(|e| e.kind() == std::io::ErrorKind::PermissionDenied)
}

/// What to do about a folder PM isn't let into. macOS asks the person once, the first time PM reads
/// iCloud Drive, Documents, a USB drive and so on, and a no there can only be changed in its settings.
fn refused_reason() -> &'static str {
    if cfg!(target_os = "macos") {
        "macOS isn't letting PM read this folder. In System Settings, open Privacy & Security, then \
         Files & Folders, and allow PM. If PM isn't listed there, add it under Full Disk Access. Then \
         sync again."
    } else {
        "This computer isn't letting PM open this folder. Check that your account may read it, then \
         sync again."
    }
}

/// One sync pass: walk each folder off the lock, then reconcile it against the known set. Split out so
/// [`local_sync_core`] can run it again (the follow-up sweep) and own the running/marker lifecycle.
async fn run_local_sync(app: &AppHandle, folder: Option<String>) -> Result<usize> {
    // The sidecar converts each file's body to Markdown — ensure it once up front. It's blocking
    // (a first run installs the Python venv + deps), so run it on the blocking pool rather than
    // the async runtime so a first-sync-after-install can't pin a tokio worker (F-41).
    {
        let app = app.clone();
        tokio::task::spawn_blocking(move || app.state::<AppState>().sidecar.ensure_installed())
            .await
            .map_err(|e| Error::Other(format!("sidecar install task panicked: {e}")))??;
    }

    let keys: Vec<String> = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        match &folder {
            Some(k) => vec![k.clone()],
            None => folder_keys(&conn)?,
        }
    };

    // Phase 1 — gather, per folder on the blocking pool ([`gather_folder`]): the walk stats and opens
    // files for their OS id, so it must not hold the DB, and it must not pin an async worker either.
    let mut work: Vec<FolderWork> = Vec::new();
    for key in keys {
        let gathered =
            on_blocking_pool(app, move |state| gather_folder(state, &key, &walk)).await?;
        let Some(w) = gathered else {
            continue; // the registry row was removed mid-run
        };
        // Adoptions a Rebuild deferred (#1211) are owed a walk once it ends. Spawned now, before
        // phase 2, which can stop the pass with an error and would take the owed walk with it.
        if w.plan.owes_a_walk() {
            walk_after_the_rebuild(app, vec![w.key.clone()]);
        }
        work.push(w);
    }

    // Total = present files + known-but-absent (deletions); a missing folder is one fan-out step.
    let total: usize = work
        .iter()
        .map(|w| {
            if w.missing {
                return 1;
            }
            w.files.len() + w.plan.sweep.len()
        })
        .sum();
    emit_local_progress(
        app,
        LocalSyncEvent::Counted {
            total,
            target: folder,
        },
    );

    // Phase 2 — reconcile.
    let (mut indexed, mut updated, mut removed, mut skipped, mut failed) = (0usize, 0, 0, 0, 0);
    let mut processed = 0usize;
    let mut issues: Vec<LocalSyncIssue> = Vec::new();
    let mut issues_truncated = false;
    let mut cancelled = false;
    let mut last_err: Option<Error> = None;
    // Batch the manifest rewrite across the whole walk: each reconcile only commits DB rows, and the
    // encrypted manifest is flushed every MANIFEST_FLUSH_EVERY items + once after the loop, not per file
    // (which was O(n²) over a pass). A mid-walk bail is caught by the flusher's Drop.
    let mut manifest_flush = connector_sync::ManifestFlusher::new(app);

    'folders: for w in &work {
        if local_sync_cancelled(app) {
            cancelled = true;
            break 'folders;
        }

        // Unreadable root → fan every item of this folder out to `unreachable` (never a mass deletion).
        if w.missing {
            let actions = index_only::react(
                index_only::ChangeEvent::SourceFailure {
                    source: folder_source_id(&w.key),
                },
                None,
            );
            manifest_flush.note(apply_local_actions_off_lock(app, actions, None).await?)?;
            {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                set_state(&conn, &w.key, "unreachable")?;
            }
            processed += 1;
            emit_local_progress(
                app,
                LocalSyncEvent::Item {
                    processed,
                    total,
                    name: w.root.to_string_lossy().to_string(),
                },
            );
            continue;
        }

        // Per-folder failure gate (mirrors the cloud connectors, F-29): any failed item flags this
        // folder 'error' at finalize instead of a misleading 'ok', so the item retries next sync.
        let mut folder_failed = w.refused;
        let mut downloads = cloud_files::Downloads::default();
        let mut cloud_only = CloudOnly::default();
        // A truncated walk (the file cap, or a directory/entry it could not read) is an INCOMPLETE
        // enumeration: surface it and, below, skip inferring deletions from absence so unseen files
        // aren't soft-deleted every sync. The note stays cause-agnostic because the user's next step is
        // the same for all of them: wait a sync. Pushed directly, NOT through the capped
        // `record_local_issue`: there's at most one of these per folder and it's the only report-side
        // signal that a deletion sweep was withheld, so it must never be starved by a full per-file
        // issues list (the cloud engine pushes its twin the same way).
        if w.truncated {
            issues.push(LocalSyncIssue {
                name: w.root.to_string_lossy().to_string(),
                reason: if w.refused {
                    refused_reason()
                } else {
                    "Some of this folder couldn't be listed this sync (too many files, or a \
                     subfolder PM couldn't read). Nothing was removed — PM tries again on the \
                     next sync."
                }
                .to_string(),
            });
        }

        // Present files: came-back → rename → mtime→hash content, each via the shared reducer path
        // (identical to what the live watcher runs per event — see [`reconcile_present_file`]).
        for f in &w.files {
            if local_sync_cancelled(app) {
                cancelled = true;
                break 'folders;
            }
            let name = f.rel_path.clone();
            // An owed adoption a Rebuild deferred, or a file replaced again since the walk listed it:
            // left to the next walk or the watcher (#1211), counted as seen.
            let entry = if w.plan.skip.contains(&f.source_id) {
                None
            } else {
                let (root, file) = (w.root.clone(), f.clone());
                let (known, adopted) = (
                    w.known.get(&f.source_id).cloned(),
                    w.adopted.get(&f.source_id).cloned(),
                );
                on_blocking_pool(app, move |state| {
                    walk_entry(state, &root, &file, known, adopted.as_ref(), &|p| {
                        sidecar_text(state, p)
                    })
                })
                .await?
            };
            let outcome = match entry {
                Some(known) => {
                    let mut cloud = CloudReads {
                        downloads: &mut downloads,
                        stopped: &|| local_sync_cancelled(app),
                    };
                    reconcile_present_file(
                        app,
                        &w.root,
                        f,
                        known.as_ref(),
                        &mut manifest_flush,
                        &mut cloud,
                    )
                    .await?
                }
                None => PresentOutcome::NoChange,
            };
            match outcome {
                PresentOutcome::Indexed => indexed += 1,
                PresentOutcome::Updated => updated += 1,
                PresentOutcome::NoChange => {}
                PresentOutcome::OnlyInCloud => {
                    cloud_only.files += 1;
                    cloud_only.bytes += f.size;
                }
                PresentOutcome::NoText => {
                    skipped += 1;
                    let ext = crate::commands::ext_of(&name);
                    let why = file_reading::why_without_text(
                        app.state::<AppState>().inner(),
                        ext.as_deref(),
                    )?;
                    if let Some(why) = why {
                        record_local_issue(&mut issues, &mut issues_truncated, &name, why);
                    }
                }
                PresentOutcome::Failed(reason) => {
                    failed += 1;
                    folder_failed = true;
                    record_local_issue(&mut issues, &mut issues_truncated, &name, &reason);
                    last_err = Some(Error::Other(reason));
                }
            }

            processed += 1;
            emit_local_progress(
                app,
                LocalSyncEvent::Item {
                    processed,
                    total,
                    name,
                },
            );

            // Gentle mode: breathe between files (re-read the setting each item, off any await).
            let pause_ms = {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                db::indexing_pause_ms(&conn)
            };
            if pause_ms > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(pause_ms)).await;
            }
        }

        // Deletions: known items no longer present → soft `source_missing` (kept findable). None when
        // the walk was truncated — an incomplete enumeration must not read a file it never saw as
        // deleted, whether it sat past the cap or inside a subfolder that wouldn't open ([`plan_walk`]).
        for source_id in &w.plan.sweep {
            let Some(item) = w.known.get(source_id) else {
                continue;
            };
            if local_sync_cancelled(app) {
                cancelled = true;
                break 'folders;
            }
            reconcile_deleted_item(app, source_id, item, &mut manifest_flush).await?;
            removed += 1;
            processed += 1;
            emit_local_progress(
                app,
                LocalSyncEvent::Item {
                    processed,
                    total,
                    name: source_id.clone(),
                },
            );
        }

        // Finalize, honoring any failure: a clean pass records the time + 'ok'; a pass with any failed
        // item is flagged 'error' so it isn't hidden behind a misleading 'ok' (F-29).
        {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            set_cloud_only(&conn, &w.key, cloud_only)?;
            finalize_or_flag(&conn, &w.key, folder_failed)?;
        }
    }

    // Persist the tail of the batched manifest — reached on a normal finish AND a Stop that broke the
    // loop. A hard `?` bail earlier is covered by the flusher's Drop (bounded to < MANIFEST_FLUSH_EVERY).
    manifest_flush.flush()?;
    connector_sync::settle_manifest(app)?;

    let report = LocalSyncReport {
        indexed,
        updated,
        removed,
        skipped,
        failed,
        cancelled,
        issues,
        issues_truncated,
    };
    // End of a PASS, not the run — accumulate; `run_detached_sync` announces the run once.
    accumulate_local_pass(app, report);

    if !cancelled {
        if let Some(e) = last_err {
            return Err(e);
        }
    }
    Ok(indexed + updated + removed)
}

/// Walk each of `keys` once no Rebuild runs (polled every few seconds), detached. A plain `fn`, so the
/// walk that owes these can spawn the next without its future containing itself.
fn walk_after_the_rebuild(app: &AppHandle, keys: Vec<String>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while app.state::<AppState>().rebuild_running() {
            tokio::time::sleep(Duration::from_secs(ARRIVAL_QUIET_SECS)).await;
        }
        for key in keys {
            let _ = local_sync_core(&app, Some(key), StartedBy::Pm).await;
        }
    });
}

/// How reconciling one present local file resolved. Kept distinct from an `Err` (a fatal DB/embed
/// failure that aborts the pass): a per-file read/convert problem is a `Failed` the caller records as
/// an issue and moves past.
enum PresentOutcome {
    /// A never-seen file was ingested.
    Indexed,
    /// An existing item's body changed and was re-embedded (classification preserved).
    Updated,
    /// A state-only change (came back / renamed / a same-hash touch) or nothing to do — no re-embed.
    NoChange,
    /// The file rendered to no extractable text — kept out of the index; caller records an issue.
    NoText,
    /// The file is new or changed, and only in the cloud: PM may not download it, or couldn't. What PM
    /// already has of it stands, its stored modified time included, so the next pass asks again.
    OnlyInCloud,
    /// The file couldn't be read/converted — caller records the reason + counts it failed.
    Failed(String),
}

/// What a reconcile needs for a file that is only in the cloud: the pass's downloads, and whether the
/// person has pressed Stop meanwhile.
struct CloudReads<'a> {
    downloads: &'a mut cloud_files::Downloads,
    stopped: &'a (dyn Fn() -> bool + Send + Sync),
}

/// Whether the file, which the reconcile wants to read, can be read here now: it is on this computer, or
/// its folder lets PM download it and that worked.
async fn is_here(app: &AppHandle, file: &LocalFile, cloud: &mut CloudReads<'_>) -> Result<bool> {
    let path = file.abs_path.clone();
    let away = spawn_blocking(move || cloud_files::only_in_cloud(&path))
        .await
        .map_err(|e| Error::Other(format!("local stat task panicked: {e}")))?;
    if !away {
        return Ok(true);
    }
    let may = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        may_download(&conn, &file.source_id)?
    };
    Ok(may && cloud.downloads.fetch(&file.abs_path, cloud.stopped).await)
}

/// Whether the tracked folder a file is in lets PM download it ([`LocalScope::download`]). No, once the
/// folder isn't tracked any more.
pub(crate) fn may_download(conn: &Connection, source_id: &str) -> Result<bool> {
    let key = source_id
        .strip_prefix("local:")
        .and_then(|rest| rest.split_once(':'))
        .map_or("", |(key, _)| key);
    Ok(get_scope(conn, key)?.is_some_and(|scope| scope.may_download()))
}

/// Reconcile ONE present local file against its persisted state: came-back → rename → mtime→hash
/// content, each via the shared [`index_only::react`] reducer. The single source of the per-file
/// semantics — the on-demand walk calls it for every file it finds, the live watcher calls it for the
/// one file an fs event touched, so both behave identically. Performs its IO (stat/hash/convert) off
/// the DB lock. `known` is the item's persisted state (`None` = never indexed). A fatal DB/embed error
/// propagates as `Err`; a per-file read/convert failure returns `Ok(PresentOutcome::Failed)`. `root` is
/// the file's tracked folder.
async fn reconcile_present_file(
    app: &AppHandle,
    root: &Path,
    file: &LocalFile,
    known: Option<&KnownItem>,
    flusher: &mut connector_sync::ManifestFlusher,
    cloud: &mut CloudReads<'_>,
) -> Result<PresentOutcome> {
    let path_str = file.abs_path.to_string_lossy().to_string();

    // Current mtime (formatted like ingest) + this item's persisted reducer state. The disk is asked
    // before the store is taken: a network share that has gone answers late.
    let current_iso = {
        let path = file.abs_path.clone();
        let secs = spawn_blocking(move || ingest::mtime_secs(&path))
            .await
            .map_err(|e| Error::Other(format!("local stat task panicked: {e}")))?;
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        ingest::iso_from_secs(&conn, secs).ok()
    };
    let plan = plan_file(known, &path_str, current_iso.as_deref());
    let cur_state = known.map(|k| k.to_item_state(&file.source_id));

    // It came back (was missing/unreachable) → mark reachable before anything else.
    if plan.came_back {
        let actions = index_only::react(
            index_only::ChangeEvent::Add {
                source_id: file.source_id.clone(),
                modified_at: current_iso.clone(),
            },
            cur_state.as_ref(),
        );
        flusher.note(apply_local_actions_off_lock(app, actions, None).await?)?;
    }
    // It moved (same OS id, new path) → update the stored ref, keeping classification, and let a title
    // that was only the old file name follow the new one (#1205). Before the flusher is told, so the
    // manifest it writes carries the new title too.
    if let Some(newref) = &plan.renamed_to {
        let actions = index_only::react(
            index_only::ChangeEvent::Rename {
                source_id: file.source_id.clone(),
                new_external_ref: Some(newref.clone()),
            },
            cur_state.as_ref(),
        );
        let mut dirtied = apply_local_actions_off_lock(app, actions, None).await?;
        if let Some(oldref) = known.and_then(|k| k.external_ref.as_deref()) {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            dirtied |= retitle_after_rename(&conn, &file.source_id, oldref, newref)?;
        }
        flusher.note(dirtied)?;
    }
    // Content unchanged (same mtime) and not new → normally the state work above (if any) is all
    // there was. EXCEPT an item whose stored chunks were built from its ~500-char summary (a
    // rebuild-from-manifest restore) must still be upgraded to the full body — so fall through to
    // hash + re-embed even on a stable mtime; the reducer turns the unchanged-hash Update into a
    // ReEmbed, and once it is full-body indexed the flag self-clears so later walks no-op again.
    // Before the early return below, and for the same reason the cloud engines refresh before their
    // `needs_body` gate: the item that needs no work is exactly the one whose recorded facts drift.
    // A file moved between subfolders, or renamed in place, changes not one byte of content —
    // so the walk takes the unchanged-mtime path and the stored folder, size and created columns
    // would never move again. Writes nothing when nothing differs (see `refresh_source_facts`), so a
    // fifteen-minute poll over a settled folder still touches no pages.
    if known.is_some() {
        // Everything EXCEPT the mtime. That column is this walk's change GATE — `plan_file` reads it
        // straight back off the location as `KnownItem.modified_at` — so advancing it here would
        // record the edit as seen before a single byte of the new content has been read. Every
        // failure path below (`Failed` on an unreadable file, `NoText`) then returns without writing
        // the body, and the next walk compares the NEW mtime against itself, concludes nothing
        // changed, and never offers the file again: PM serves the pre-edit body forever. A file held
        // open by the application that just saved it is the ordinary way to hit that. The gate is
        // advanced only where the outcome is final — `register_pointer`/`reembed_item` on a real
        // ingest, `touch_modified_at` on a same-hash touch.
        let facts = local_facts_for_refresh(file, None);
        let app2 = app.clone();
        let source_id = file.source_id.clone();
        spawn_blocking(move || -> Result<()> {
            let state = app2.state::<AppState>();
            let conn = state.conn()?;
            let now = ingest::iso_now(&conn)?;
            crate::locations::seen_at(&conn, &source_id)?;
            index_only::refresh_source_facts(&conn, &source_id, &facts, &now)?;
            Ok(())
        })
        .await
        .map_err(|e| Error::Other(format!("local facts refresh task panicked: {e}")))??;
    }

    let summary_only = known.is_some_and(|k| k.summary_indexed);
    if !plan.content_maybe_changed && !summary_only {
        return Ok(PresentOutcome::NoChange);
    }

    let ext = crate::commands::ext_of(&path_str);
    let new_file = NewFile {
        source_id: &file.source_id,
        ext: ext.as_deref(),
        version: current_iso.as_deref(),
    };
    let state = app.state::<AppState>();
    let seen = file_reading::pictures(&state)?;
    if known.is_none() && file_reading::is_passed_over(&*state.conn()?, &new_file, seen)? {
        return Ok(PresentOutcome::NoText);
    }

    // From here the file is read, which would download one that is only in the cloud.
    if !is_here(app, file, cloud).await? {
        return Ok(unread_in_cloud(known, current_iso.as_deref()));
    }

    // The mtime moved (or the file is new) → hash off the lock → Add / ReEmbed / touch.
    let path = file.abs_path.clone();
    let hashed =
        tokio::task::spawn_blocking(move || std::fs::read(&path).map(|b| ingest::hex_digest(&b)))
            .await
            .map_err(|e| Error::Other(format!("local hash task panicked: {e}")))?;
    let hash = match hashed {
        Ok(h) => h,
        Err(e) => {
            return Ok(PresentOutcome::Failed(format!(
                "Couldn't read the file: {e}"
            )))
        }
    };
    let event = if known.is_none() {
        index_only::ChangeEvent::Add {
            source_id: file.source_id.clone(),
            modified_at: current_iso.clone(),
        }
    } else {
        index_only::ChangeEvent::Update {
            source_id: file.source_id.clone(),
            modified_at: current_iso.clone(),
            new_content_hash: Some(hash.clone()),
        }
    };
    let actions = index_only::react(event, cur_state.as_ref());
    let category = connector_sync::action_category(&actions);
    let needs_body = actions.iter().any(|a| {
        matches!(
            a,
            index_only::Action::IngestNew { .. } | index_only::Action::ReEmbed { .. }
        )
    });
    if needs_body {
        let built = match build_local_pointer(app, file, &hash, current_iso.clone()).await {
            Ok(None) => {
                if known.is_none() {
                    file_reading::note_without_text(&*state.conn()?, &new_file, seen)?;
                }
                Ok(None)
            }
            // One photo the text recognition fails on doesn't mark its whole folder as failed.
            Err(e) if file_reading::is_photo_not_looked_at(&e) => Ok(None),
            built => built,
        };
        match body_step(built, || holds_its_id(file, root)) {
            BodyStep::Done(outcome) => Ok(outcome),
            BodyStep::Apply(input) => {
                let dirtied = match apply_local_actions_off_lock(app, actions, Some(input)).await {
                    Ok(dirtied) => dirtied,
                    // A new file another reconcile ingested meanwhile (a walk and the watcher's per-file
                    // path reached it together): this one lost the insert, and its transaction left
                    // nothing behind. Stand down rather than abort the whole pass.
                    Err(e) => {
                        let lost_the_race = known.is_none() && {
                            let state = app.state::<AppState>();
                            let conn = state.conn()?;
                            indexed_meanwhile(&conn, &file.source_id)?
                        };
                        if lost_the_race {
                            return Ok(PresentOutcome::NoChange);
                        }
                        return Err(e);
                    }
                };
                flusher.note(dirtied)?;
                Ok(match category {
                    connector_sync::ActionKind::Indexed => PresentOutcome::Indexed,
                    connector_sync::ActionKind::Updated => PresentOutcome::Updated,
                    _ => PresentOutcome::NoChange,
                })
            }
        }
    } else {
        // Same hash — a touch, not an edit. Advance the stored mtime so the next sync doesn't re-hash.
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        touch_modified_at(&conn, &file.source_id, current_iso.as_deref())?;
        Ok(PresentOutcome::NoChange)
    }
}

/// The outcome for a file left unread in the cloud. One PM read before, and that hasn't changed since,
/// is not waiting for anything: PM wanted it only to index it better (a summary's upgrade, a new id).
fn unread_in_cloud(known: Option<&KnownItem>, modified_at: Option<&str>) -> PresentOutcome {
    match known {
        Some(k) if k.modified_at.as_deref() == modified_at => PresentOutcome::NoChange,
        _ => PresentOutcome::OnlyInCloud,
    }
}

/// What a reconcile does once it has read a file's body for the index ([`reconcile_present_file`]).
enum BodyStep<T> {
    /// Write it: ingest the new file, or re-embed the known one.
    Apply(T),
    /// Nothing to write; the file's outcome is this.
    Done(PresentOutcome),
}

/// Decide [`BodyStep`] from the body `built` for a file (`None`: no text to index) and whether its path
/// still holds its id, asked only when there is a body. When it doesn't, another file came to the path
/// while this ran, and what was read may be that one's: the file was replaced again (#1211), or another
/// drive was mounted at the same place (#1212). A document made for a new file would be for one that is
/// gone, and a known file's would take over the other's text. So nothing is written, the modified time
/// PM stored included, and the watcher or the next walk reads whatever is there. Asked last, after the
/// conversion, to keep that window short. Generic over the body so a test drives the decision.
fn body_step<T>(built: Result<Option<T>>, holds_its_id: impl FnOnce() -> bool) -> BodyStep<T> {
    match built {
        Ok(Some(_)) if !holds_its_id() => BodyStep::Done(PresentOutcome::NoChange),
        Ok(Some(body)) => BodyStep::Apply(body),
        Ok(None) => BodyStep::Done(PresentOutcome::NoText),
        Err(e) => BodyStep::Done(PresentOutcome::Failed(format!(
            "Couldn't read the file: {e}"
        ))),
    }
}

/// Whether a file this reconcile found new, and then failed to ingest, has a document after all,
/// because another reconcile saw it at the same moment and won the insert: the live watcher's per-file
/// path and a walk (an arrival's, the poll's, Sync now) both reach a file that lands mid-pass. The
/// loser's insert is one transaction (`ingest::index_document`), so its failure left nothing behind.
/// Asked of the document row as well as its location, because `register_pointer` commits the row and
/// records the anchor location in two steps.
fn indexed_meanwhile(conn: &Connection, source_id: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM documents WHERE source_id = ?1) \
             OR EXISTS(SELECT 1 FROM document_locations WHERE source_id = ?1)",
        params![source_id],
        |r| r.get(0),
    )?)
}

/// Reconcile ONE deleted local item → soft `source_missing` (kept findable, never a hard drop), via
/// the shared reducer. Shared by the walk (a known id the walk no longer found) and the watcher (a
/// remove event resolved to its item by external ref).
async fn reconcile_deleted_item(
    app: &AppHandle,
    source_id: &str,
    known: &KnownItem,
    flusher: &mut connector_sync::ManifestFlusher,
) -> Result<()> {
    let cur_state = known.to_item_state(source_id);
    let actions = index_only::react(
        index_only::ChangeEvent::Delete {
            source_id: source_id.to_string(),
        },
        Some(&cur_state),
    );
    flusher.note(apply_local_actions_off_lock(app, actions, None).await?)
}

/// Read + convert a local file's body via the sidecar (off the DB lock), returning the foundation's
/// [`index_only::PointerInput`] — the external ref is the absolute path, the parent folder rides along
/// as review context. `Ok(None)` when the file renders to no indexable text (kept findable by title).
async fn build_local_pointer(
    app: &AppHandle,
    file: &LocalFile,
    hash: &str,
    modified_at: Option<String>,
) -> Result<Option<index_only::PointerInput>> {
    let path = file.abs_path.clone();
    let app2 = app.clone();
    // One blocking hop for both. The properties read is a zip-directory or PDF-trailer lookup that
    // costs nothing beside the conversion, and it is skipped outright for the formats that state
    // nothing (see `carries_document_properties`) — so a folder of text notes pays not one call.
    // Only once the conversion has succeeded: a file that will not convert has no document for
    // these to describe.
    let converted = tokio::task::spawn_blocking(move || {
        let state = app2.state::<AppState>();
        let how = How::for_index(Choices::read(&*state.conn()?)?);
        text_of_blocking(&state.sidecar, &path, &how)
            .map(|out| (out, state.sidecar.file_properties(&path)))
    })
    .await
    .map_err(|e| Error::Other(format!("local convert task panicked: {e}")))?;
    let ((read, title), props) = converted?;
    let Some(read) = read else {
        return Ok(None);
    };
    let title = if title.trim().is_empty() {
        file.abs_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| file.rel_path.clone())
    } else {
        title
    };
    // One definition of what a local file's facts ARE, shared with the refresh path so first sight
    // and every later sighting cannot disagree — then whatever the DOCUMENT itself stated folded on
    // top (#709). The filesystem still knows no author, and PM still never names the machine's own
    // user account; what changed is that a .docx or .pdf that plainly states one is now read.
    let facts = with_document_properties(local_source_facts(file, modified_at), props);
    Ok(Some(index_only::PointerInput {
        source_id: file.source_id.clone(),
        title,
        external_ref: Some(file.abs_path.to_string_lossy().to_string()),
        source_modified_at: facts.modified_at,
        source_content_hash: Some(hash.to_string()),
        body: read.text,
        read_by: Some(read.by),
        source_parent_folder_id: facts.parent_folder_id,
        source_parent_folder_name: facts.parent_folder_name,
        source_folder_path: facts.folder_path,
        source_author: facts.author,
        source_last_modified_by: facts.last_modified_by,
        source_created_at: facts.created_at,
        source_size_bytes: facts.size_bytes,
    }))
}

/// What the filesystem says about a local file right now, for the freshness refresh (#708).
///
/// The local counterpart of the cloud drivers' `refresh_facts`, and reachable on the path where
/// nothing needs re-reading: a file that is moved between subfolders, or renamed, changes none
/// of its content, so the reconcile takes its unchanged-mtime early return and the stored folder
/// columns would otherwise never move again.
///
/// Author and last-editor stay `None` here on purpose — a filesystem knows neither. What the FILE
/// itself states is folded on top by [`with_document_properties`], on the path that reads it (#709).
fn local_source_facts(file: &LocalFile, modified_at: Option<String>) -> index_only::SourceFacts {
    let parent = file.abs_path.parent();
    let (created_at, _) = file_times_and_size(&file.abs_path);
    index_only::SourceFacts {
        author: None,
        last_modified_by: None,
        created_at,
        // Already stat'ed by the walk, so this costs nothing beyond the conversion.
        size_bytes: i64::try_from(file.size).ok(),
        modified_at,
        parent_folder_id: parent.map(|p| p.to_string_lossy().to_string()),
        parent_folder_name: parent
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_string()),
        folder_path: Some(folder_trail(&file.rel_path)),
    }
}

/// The folders between the tracked folder's root and a file, root-most first (#736).
///
/// Free, unlike Drive's: `rel_path` is already the path relative to the root the user picked, so the
/// trail is a split rather than a walk, and it is deliberately relative — the absolute one would open
/// a breadcrumb with `C:` and the machine's user account, which says nothing about the document and
/// names the person's own login in a list they might screenshot.
///
/// An empty trail is the real answer for a file sitting directly in the tracked folder, and stays
/// distinct from the `None` that means PM never worked it out. Splits on BOTH separators because a
/// `rel_path` is built with the host's, and a vault carried from one OS to another must not turn one
/// folder into one crumb named `a/b/c`.
fn folder_trail(rel_path: &str) -> Vec<String> {
    let mut parts: Vec<String> = rel_path
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    // The last component is the file itself; a breadcrumb names the folders above it.
    parts.pop();
    parts
}

/// A local file's filesystem facts with whatever the DOCUMENT stated about itself folded on top.
///
/// Precedence is the whole point. Where both have an answer the document's wins: a .docx states when
/// the DOCUMENT was created, while the filesystem states when THIS COPY landed on THIS disk — and for
/// anything that was ever emailed, downloaded, or restored from a backup those are far apart, with
/// only one of them being what a reader means by "Created". Where the document says nothing (a PDF
/// has no notion of a last editor; a writer may omit the block entirely) the filesystem's answer
/// stands, and where neither says anything the column reads "Unknown", as before.
fn with_document_properties(
    mut facts: index_only::SourceFacts,
    props: crate::sidecar::FileProperties,
) -> index_only::SourceFacts {
    facts.author = props.author.or(facts.author);
    facts.last_modified_by = props.last_modified_by.or(facts.last_modified_by);
    facts.created_at = props.created_at.or(facts.created_at);
    facts
}

/// [`local_source_facts`] for the no-work path, minus anything the document may have stated better.
///
/// The refresh COALESCEs, so a `None` can never unlearn a stored fact — but a `Some` overwrites, and
/// the filesystem's birth time is a `Some` that would quietly replace the creation date a .docx
/// stated about ITSELF with the moment this copy landed on this disk, on the very next poll. So the
/// formats that can state their own creation date don't have it re-asserted here.
///
/// Properties are read once, at ingest, and not re-read on this path on purpose: it runs for every
/// tracked file on every fifteen-minute poll, and opening every archive in the tree to re-learn a
/// fact that cannot change without the mtime changing too — which is the path that *does* re-read
/// them — is a cost with no answer to show for it.
fn local_facts_for_refresh(
    file: &LocalFile,
    modified_at: Option<String>,
) -> index_only::SourceFacts {
    let mut facts = local_source_facts(file, modified_at);
    if crate::sidecar::carries_document_properties(&file.abs_path) {
        facts.created_at = None;
    }
    facts
}

/// A local file's creation time (ISO-8601 UTC) and size in bytes, best-effort.
///
/// `created()` is genuinely unavailable on some platform/filesystem pairs — it is `Unsupported` on
/// Linux kernels or filesystems without `statx` birth-time support — so a `None` here is the ordinary
/// case, not a failure, and reads as "Unknown" like any other source that will not say. Size is
/// always available once the file has been read.
fn file_times_and_size(path: &Path) -> (Option<String>, Option<i64>) {
    let Ok(meta) = std::fs::metadata(path) else {
        return (None, None);
    };
    let created = meta
        .created()
        .ok()
        .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
    (created, i64::try_from(meta.len()).ok())
}

/// [`connector_sync::apply_connector_actions`] on a blocking thread, awaited — so the async driver
/// never runs the sidecar on the runtime. Local applies per file mid-pass, so it needs the async form
/// (the cloud engines spawn_blocking the shared apply inline). Returns whether the mirror changed, so
/// the caller can note it against its [`connector_sync::ManifestFlusher`] and defer the manifest write.
async fn apply_local_actions_off_lock(
    app: &AppHandle,
    actions: Vec<index_only::Action>,
    fetched: Option<index_only::PointerInput>,
) -> Result<bool> {
    let app2 = app.clone();
    spawn_blocking(move || connector_sync::apply_connector_actions(&app2, &actions, fetched))
        .await
        .map_err(|e| Error::Other(format!("local apply task panicked: {e}")))?
}

// --- the live filesystem watcher (board card 6, PR2) -----------------------
//
// The on-demand sync above answers "reconcile this folder now"; the watcher answers "keep it
// reconciled". `notify-debouncer-full` coalesces the multi-write burst of a save into one settled
// event (and stitches rename From→To pairs), so a save re-embeds within seconds without a full walk.
// Every event is reduced to a per-file change (`classify_event` → `FsChange`), placed to
// its tracked folder (`folder_of`), and pushed through the SAME `reconcile_present_file` /
// `reconcile_deleted_item` the walk uses — the watcher adds detection, never new semantics.
//
// Two cooperating tasks: a MANAGER owns the debouncer and keeps its watch set in step with the
// registry (start newly-added folders, stop removed/unmounted ones, catch up after a lock→unlock),
// and a PROCESSOR drains the debounced events and applies them. No vault lock is taken — this is a
// read-only observer, like the cloud connectors.
//
// Watching a folder can simply FAIL, and not transiently: on Linux a recursive watch costs one
// inotify watch per directory out of a machine-wide budget shared with every other running app.
// Both the manager (a root that won't register) and the processor (a watcher-level error) respond to
// failure by reconciling, and both are on hot paths — so both are rate-limited. Without that, a
// single unwatchable folder re-registers, fails, and re-triggers a full reconcile on every tick,
// forever. Backing off is safe because the watcher is an optimisation, not the only path: the
// connector poll reconciles every tracked folder on its own timer regardless.

/// Debounce window: wait this long after the last fs event on a path before emitting, so a
/// multi-write save settles into one change (and the file is stable to hash).
const LOCAL_WATCH_DEBOUNCE_SECS: u64 = 2;
/// How often the manager reconciles its watch set with the tracked-folder registry and re-checks
/// whether the vault is unlocked. Short enough that a just-added folder starts being watched promptly.
const LOCAL_WATCH_TICK_SECS: u64 = 5;
/// How long to leave a root alone after its watch registration failed, before trying again. Without
/// a penalty the manager re-proposes the failed root on every tick, and since a newly-watched folder
/// triggers a catch-up reconcile, one unwatchable folder becomes a permanent sync storm. The usual
/// cause on Linux is `fs.inotify.max_user_watches` — a machine-wide budget shared with every other
/// app, which PM cannot raise and which will not clear in five seconds.
const LOCAL_WATCH_RETRY_SECS: u64 = 300;
/// Minimum gap between watcher-error self-heal sweeps. A watcher-level error can recur on every
/// batch (an inotify queue that keeps overflowing), and each sweep walks every tracked folder — with
/// no floor the errors and the sweeps feed each other.
const LOCAL_HEAL_MIN_GAP_SECS: u64 = 60;
/// How long the watcher must have been quiet before it runs a walk a directory arrival owes (#1204).
/// A copy, a download or a sync client still landing keeps raising debounced events every couple of
/// seconds, so this keeps the walk from reading its files half-written; a plain move raises one event
/// and is walked this long after it.
const ARRIVAL_QUIET_SECS: u64 = 5;

/// Which owed arrival walks may start now, and how long to wait before asking again (#1204). `owed`
/// maps each folder that owes a walk to when it FIRST became owed.
///
/// What is guaranteed, outside a Rebuild:
/// - a folder's walk waits until the watcher has gone `ARRIVAL_QUIET_SECS` without a batch (from any
///   tracked folder), so a copy or download still landing is not read half-written;
/// - but never longer than `LOCAL_HEAL_MIN_GAP_SECS` after the folder became owed, however busy the
///   watcher stays (a download, a log, a build or a sync client in another tracked folder);
/// - and never sooner than `LOCAL_HEAL_MIN_GAP_SECS` after that folder's last arrival walk started.
///
/// So a folder is walked within a minute of the first arrival it owes (its last walk started before
/// that arrival, so its floor ends sooner), and at most once a minute. Nothing starts while a Rebuild
/// runs, and nothing is ever dropped: a folder that may not start yet comes back in the wait, so its
/// walk TRAILS the burst, and the caller keeps it owed until it runs. Pure (the clock and the Rebuild
/// flag are arguments), so the timing is testable.
fn arrival_walks_due(
    owed: &std::collections::BTreeMap<String, Instant>,
    last_batch: Instant,
    last_walk: &HashMap<String, Instant>,
    rebuilding: bool,
    now: Instant,
) -> (Vec<String>, Option<Duration>) {
    if owed.is_empty() {
        return (Vec::new(), None);
    }
    if rebuilding {
        // `sync_local_folder` refuses during a Rebuild, and so does this; ask again after a quiet spell.
        return (Vec::new(), Some(Duration::from_secs(ARRIVAL_QUIET_SECS)));
    }
    let mut due = Vec::new();
    let mut wait: Option<Duration> = None;
    for (key, owed_since) in owed {
        let quiet = (last_batch + Duration::from_secs(ARRIVAL_QUIET_SECS))
            .min(*owed_since + Duration::from_secs(LOCAL_HEAL_MIN_GAP_SECS));
        let floor = last_walk
            .get(key)
            .map(|t| *t + Duration::from_secs(LOCAL_HEAL_MIN_GAP_SECS));
        let at = floor.map_or(quiet, |f| f.max(quiet));
        match at.checked_duration_since(now).filter(|d| !d.is_zero()) {
            None => due.push(key.clone()),
            Some(left) => wait = Some(wait.map_or(left, |w| w.min(left))),
        }
    }
    (due, wait)
}

/// When the last watcher-error self-heal sweep fired. Watcher-local bookkeeping with no reader
/// outside this module, so it stays out of `AppState` (and out of the database).
static LAST_WATCH_HEAL: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);

/// Whether a backoff has expired and the guarded work may run: `None` means it has never tripped, so
/// the first attempt always passes. Pure — takes the elapsed time rather than reading a clock — so
/// both watcher backoffs are testable without a real watcher.
fn backoff_elapsed(since: Option<Duration>, min_gap_secs: u64) -> bool {
    since.is_none_or(|d| d.as_secs() >= min_gap_secs)
}

/// Whether a watcher batch means changes may have been missed: a watcher-level error, or an event
/// the backend flagged for a rescan (an inotify, FSEvents or Windows queue overflow). Pure, so the
/// rule is testable without a real watcher.
fn batch_needs_heal(res: &DebounceEventResult) -> bool {
    match res {
        Err(_) => true,
        Ok(events) => events.iter().any(|e| e.event.need_rescan()),
    }
}

/// Run the self-heal reconcile (a detached full walk + diff, single-flight) unless one ran in the
/// last `LOCAL_HEAL_MIN_GAP_SECS`.
fn heal_if_due(app: &AppHandle) {
    let due = {
        let mut last = LAST_WATCH_HEAL
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = Instant::now();
        let due = backoff_elapsed(last.map(|t| now.duration_since(t)), LOCAL_HEAL_MIN_GAP_SECS);
        if due {
            *last = Some(now);
        }
        due
    };
    if due {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = local_sync_core(&app2, None, StartedBy::Pm).await;
        });
    }
}

/// Start the live local-folder watcher: a debouncer feeding two background tasks for the life of the
/// app. A no-op in practice until the user tracks a folder (nothing to watch), and quiet whenever the
/// vault is locked (the manager drops its watches and the processor skips events; a lock→unlock
/// re-watches everything and runs a catch-up reconcile for anything changed while away).
pub fn spawn_local_watcher(app: AppHandle) {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(Instant, DebounceEventResult)>();

    // Manager: owns the debouncer, keeps the watch set matching the registry.
    let manager_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let handler = move |res: DebounceEventResult| {
            // Forward to the processor, stamped with when the debouncer handed it over: every event in
            // it happened by then (see `batch_changes`). A full channel/closed receiver just means
            // we're shutting down.
            let _ = tx.send((Instant::now(), res));
        };
        // `follow_symlinks(false)`: the periodic walk refuses to descend a symlink, so a watcher that
        // followed them would register (and spend inotify watches on) trees the walk will never index
        // — including, for a link that points at or above its own root, an unbounded one.
        // `EventKindMask::CORE` leaves out access events (opens, reads, closes): none of them is a
        // change the walk would index, and on a large tree they are what fills the inotify queue.
        let config = notify_debouncer_full::Config::default()
            .with_timeout(Duration::from_secs(LOCAL_WATCH_DEBOUNCE_SECS))
            .with_notify_config(
                notify::Config::default()
                    .with_event_kinds(notify::EventKindMask::CORE)
                    .with_follow_symlinks(false),
            );
        let mut debouncer = match new_debouncer_opt::<_, notify::RecommendedWatcher, _>(
            config,
            handler,
            RecommendedCache::new(),
        ) {
            Ok(d) => d,
            Err(e) => {
                eprintln!("local watcher: could not start the debouncer: {e}");
                return;
            }
        };
        // key -> watched root. Cleared whenever the vault locks; rebuilt on the next unlock.
        let mut watched: std::collections::HashMap<String, std::path::PathBuf> =
            std::collections::HashMap::new();
        // key -> when its watch registration last failed, so a root PM cannot watch is retried on a
        // slow cadence instead of every tick. Cleared alongside `watched` when the vault locks.
        let mut failed: std::collections::HashMap<String, Instant> =
            std::collections::HashMap::new();
        let mut was_ready = false;
        loop {
            tokio::time::sleep(Duration::from_secs(LOCAL_WATCH_TICK_SECS)).await;
            manage_local_watches(
                &manager_app,
                &mut debouncer,
                &mut watched,
                &mut failed,
                &mut was_ready,
            );
        }
    });

    // Processor: apply each debounced batch as it arrives (prompt, not tied to the manager's tick).
    tauri::async_runtime::spawn(async move {
        // The folders a directory ARRIVED in that still owe a walk (#1204) and since when, when each
        // last had one, and when the last batch was applied: what `arrival_walks_due` decides from.
        let mut owed = std::collections::BTreeMap::new();
        let mut last_walk: HashMap<String, Instant> = HashMap::new();
        let mut last_batch = Instant::now();
        // The folders' walks path continuity asks, kept across batches (#1211, see `Presence`).
        let presence = std::sync::Arc::new(std::sync::Mutex::new(Presence::new()));
        loop {
            let rebuilding = app.state::<AppState>().rebuild_running();
            let (due, wait) =
                arrival_walks_due(&owed, last_batch, &last_walk, rebuilding, Instant::now());
            for key in due {
                owed.remove(&key);
                last_walk.insert(key.clone(), Instant::now());
                // Detached, like the heal, so the watcher keeps applying saves while the walk runs.
                // Single-flight: with a sync already running this queues one follow-up pass for the
                // folder. A new file the walk and this processor both reach is ingested once: the
                // loser of the insert stands down (see `indexed_meanwhile`).
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = local_sync_core(&app, Some(key), StartedBy::Pm).await;
                });
            }
            // While something is owed, wait for the next batch only until the soonest walk is due.
            // `recv` is cancel-safe, so a timeout loses no batch.
            let next = match wait {
                None => rx.recv().await,
                Some(wait) => match tokio::time::timeout(wait, rx.recv()).await {
                    Ok(next) => next,
                    Err(_) => continue,
                },
            };
            let Some((handed_over, res)) = next else {
                return;
            };
            // The folders are looked up when the batch begins, and are of the vault that is open then.
            let batch = process_local_watch_batch(&app, handed_over, res, &mut owed, &presence);
            app.state::<AppState>().in_one_vault(batch).await;
            // Quiet is counted from the END of the batch, so batches that queued while it was applied
            // are taken before any walk starts.
            last_batch = Instant::now();
        }
    });
}

/// One manager tick: bring the live watch set in line with the tracked-folder registry. Synchronous
/// (all debouncer ops are non-async); the catch-up reconciles it triggers are fired detached so a big
/// sync never stalls the tick. Clears every watch when the vault is locked and rebuilds + catches up
/// on the next unlock.
fn manage_local_watches(
    app: &AppHandle,
    debouncer: &mut notify_debouncer_full::Debouncer<
        notify::RecommendedWatcher,
        notify_debouncer_full::RecommendedCache,
    >,
    watched: &mut std::collections::HashMap<String, std::path::PathBuf>,
    failed: &mut std::collections::HashMap<String, Instant>,
    was_ready: &mut bool,
) {
    let ready = app.state::<AppState>().conn().is_ok();
    if !ready {
        // Vault locked → stop watching; a fresh unlock re-watches and re-syncs from scratch.
        if *was_ready {
            for root in watched.values() {
                let _ = debouncer.unwatch(root);
            }
            watched.clear();
            failed.clear();
            *was_ready = false;
        }
        return;
    }

    let roots = {
        let state = app.state::<AppState>();
        // Bind the lock Result to a named local before destructuring so its DbGuard temporary drops
        // before `state` does (the E0597 pitfall the Drive snapshot helper documents).
        let conn = state.conn();
        let Ok(conn) = conn else { return };
        tracked_roots(&conn).unwrap_or_default()
    };
    let targets = watch_targets(roots);
    // Drop the retry penalty for anything that left the registry or whose root went away, so a folder
    // that is removed and re-added — or a drive that comes back — is tried again at once.
    failed.retain(|key, _| targets.iter().any(|t| t.key == *key && t.present));

    let diff = diff_watch_set(watched, &targets);
    let now = Instant::now();
    // Count roots that actually STARTED being watched, not roots we merely intended to watch: the
    // catch-up reconcile below hangs off this, and a root that fails to register has not caught up
    // on anything.
    let mut started = 0usize;
    for t in &diff.to_watch {
        let since_failure = failed.get(&t.key).map(|s| now.duration_since(*s));
        if !backoff_elapsed(since_failure, LOCAL_WATCH_RETRY_SECS) {
            continue;
        }
        match debouncer.watch(&t.root, notify::RecursiveMode::Recursive) {
            Ok(()) => {
                watched.insert(t.key.clone(), t.root.clone());
                if failed.remove(&t.key).is_some() {
                    eprintln!("local watcher: watching {} again", t.root.display());
                }
                started += 1;
            }
            Err(e) => {
                // A recursive add registers directory by directory and gives up on the first failure,
                // keeping everything it already registered. Those watches are live but unreachable to
                // us, so hand them back before we forget the root.
                let _ = debouncer.unwatch(&t.root);
                // Unwatching a root drops every watch beneath it, including those of a tracked folder
                // nested inside — forget those too so the next tick re-registers them.
                watched.retain(|_, r| !r.starts_with(&t.root));
                if failed.insert(t.key.clone(), now).is_none() {
                    eprintln!(
                        "local watcher: could not watch {} ({e}) — retrying in {LOCAL_WATCH_RETRY_SECS}s. \
                         On Linux this is usually the machine-wide fs.inotify.max_user_watches limit. \
                         The folder is still reconciled by the periodic sync.",
                        t.root.display()
                    );
                }
            }
        }
    }
    for root in &diff.to_unwatch {
        let _ = debouncer.unwatch(root);
        // Same caveat as above: dropping a root's watches drops every nested folder's watches with it.
        watched.retain(|_, r| !r.starts_with(root));
    }
    // A watched root vanished under us (unmount/removal) → fan its items out to `unreachable` via a
    // per-folder reconcile (the driver's missing-root branch), never a mass deletion.
    for key in &diff.gone_absent {
        let (app2, key2) = (app.clone(), key.clone());
        tauri::async_runtime::spawn(async move {
            let _ = local_sync_core(&app2, Some(key2), StartedBy::Pm).await;
        });
    }
    // A fresh unlock, or any newly-watched folder → catch up on changes made while closed/locked/away.
    if !*was_ready || started > 0 {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = local_sync_core(&app2, None, StartedBy::Pm).await;
        });
    }
    *was_ready = true;
}

/// Apply one debounced batch of filesystem events. Quiet while the vault is locked or the engine
/// isn't ready (a catch-up sweep heals on the next unlock). Emits `local://changed` once if anything
/// in the batch altered the index, so a UI can refresh. Adds to `arrived` the key of every tracked
/// folder a directory arrived in, or a change left to a walk (and when, if it was not owed already),
/// for the processor to walk once the watcher has gone quiet, or a minute on at the latest. The
/// batch's manifest changes go through one flusher, which writes at its end (and every
/// `MANIFEST_FLUSH_EVERY` changes on the way, as every pass's does), carrying its adoptions with them.
async fn process_local_watch_batch(
    app: &AppHandle,
    handed_over: Instant,
    res: DebounceEventResult,
    arrived: &mut std::collections::BTreeMap<String, Instant>,
    presence: &std::sync::Arc<std::sync::Mutex<Presence>>,
) {
    let ready = {
        let state = app.state::<AppState>();
        state.conn().is_ok() && state.sidecar.is_ready()
    };
    if !ready {
        return;
    }
    // A watcher-level error (an inotify/FSEvents queue overflow, or a path briefly inaccessible) means
    // we may have MISSED changes in this batch — and nothing else reconciles folder CONTENT on a timer
    // (the manager only catches up on a fresh unlock or a newly-watched folder). So self-heal with a
    // detached full reconcile, exactly as the manager does on unlock: idempotent (walk + diff) and
    // single-flight, so an error burst folds into one follow-up pass instead of piling up syncs. An
    // unmount still surfaces separately in the manager as an absent root → `unreachable`.
    //
    // Rate-limited, because "an error burst folds into one pass" only holds while the errors stop: a
    // watcher wedged at the inotify limit keeps erroring, and single-flight does not damp that — a
    // busy run sets the rerun flag and the guard immediately runs another pass.
    //
    // Since notify 9 a queue overflow usually arrives as an EVENT flagged for a rescan (often with no
    // path at all), not as an error, so both mean the same here. The other events of a batch that
    // carries a rescan flag are still applied: the heal is rate-limited and may not run this time.
    if batch_needs_heal(&res) {
        heal_if_due(app);
    }
    let Ok(events) = res else { return };
    // Snapshot the tracked roots once for this batch, to place each event's path to its folder (and
    // carry each folder's excludes so an event inside an excluded subtree is pruned like the walk does).
    let roots: Vec<LocalRoot> = {
        let state = app.state::<AppState>();
        let conn = state.conn();
        let Ok(conn) = conn else { return };
        tracked_roots(&conn).unwrap_or_default()
    };
    if roots.is_empty() {
        return;
    }

    // No walk older than the batch answers for it (see `batch_changes`). `checked_sub`: an `Instant`
    // a minute back does not exist in the first minute after boot, and the subtraction would panic.
    if let Some(cutoff) = handed_over.checked_sub(Duration::from_secs(LOCAL_HEAL_MIN_GAP_SECS)) {
        presence
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .forget_before(cutoff);
    }
    let mut batch = WatchBatch {
        presence: presence.clone(),
        at: handed_over,
        flusher: connector_sync::ManifestFlusher::new(app),
        downloads: cloud_files::Downloads::default(),
        owed: Vec::new(),
    };
    let mut touched = false;
    for change in batch_changes(&events) {
        if let Some(key) = dir_arrival(&change, &roots) {
            // Keep the FIRST time: it is what bounds the wait (`arrival_walks_due`).
            arrived.entry(key).or_insert_with(Instant::now);
        }
        match handle_fs_change(app, change, &roots, &mut batch).await {
            Ok(true) => touched = true,
            Ok(false) => {}
            Err(e) => eprintln!("local watcher: applying a change failed: {e}"),
        }
    }
    if let Err(e) = batch.flusher.flush() {
        eprintln!("local watcher: the manifest write failed: {e}");
    }
    for key in batch.owed {
        arrived.entry(key).or_insert_with(Instant::now);
    }
    if touched {
        let _ = app.emit("local://changed", ());
    }
}

/// A batch's changes. They carry no time: the time path continuity's presence walk must have started
/// after to answer for a change ([`Presence::of`]) is the batch's, when the debouncer handed it over
/// ([`WatchBatch::at`], set once per batch).
///
/// Not an event's own time. A file written under a temporary name and renamed over the original
/// reaches the processor as a create of the original's path carrying the TEMPORARY file's creation
/// time (notify-debouncer-full moves the temporary path's queue onto the destination unchanged), so a
/// walk that started between that creation and the rename counted as fresh, still listed the old file
/// and made the replacement a second document. Every event of a batch happened before the batch was
/// handed over, so one walk started after that answers for all of them: a batch of replaced files
/// costs one walk.
fn batch_changes(events: &[notify_debouncer_full::DebouncedEvent]) -> Vec<FsChange> {
    events
        .iter()
        .flat_map(|e| classify_event(&e.event.kind, &e.event.paths))
        .collect()
}

/// Route one reduced filesystem change to the shared per-file reconcile. Returns whether the index
/// changed. A rename repoints by the stable OS id: upsert `to` (keeps the item when the id survived,
/// or ingests a fresh one when the file was only path-keyed), then a remove of `from` that no-ops on
/// the survived-id case and soft-deletes the orphan otherwise.
///
/// Both endpoints of a rename/removal can be a DIRECTORY, and no single item's `external_ref` (always
/// a file's absolute path) can ever match one — so those two arms fan out over the stored refs beneath
/// the directory ([`rename_local_dir`] / [`remove_local_dir`]). `Upsert` and `Arrived` deliberately do
/// NOT fan out per event: notify's Windows backend reports directory LAST_WRITE constantly, and a
/// scoped fan-out per event would be a hot-path regression. A directory that ARRIVED instead (a
/// create, a move in from outside the tracked folder, a rename in from another tracked folder or from
/// a subfolder the walk skips; never a plain modify, so that noise stays ignored) is picked out by
/// [`dir_arrival`] before this runs, and the processor runs the folder's own reconcile for it once the
/// watcher has gone quiet, or a minute on at the latest ([`arrival_walks_due`], #1204): a same-disk
/// move raises one event for the directory and none for the files it brings. An arrival whose path is
/// already gone is a removal ([`gone_arrival_is_a_removal`]).
async fn handle_fs_change(
    app: &AppHandle,
    change: FsChange,
    roots: &[LocalRoot],
    batch: &mut WatchBatch,
) -> Result<bool> {
    match gone_arrival_is_a_removal(change) {
        FsChange::Arrived(path) | FsChange::Upsert(path) => {
            upsert_local_path(app, &path, roots, batch).await
        }
        FsChange::Removed(path) => {
            // Try the exact ref first (cheap, and the overwhelmingly common case). A gone path can't be
            // stat'd, so a directory is only recognisable as a prefix of the refs we stored.
            if remove_local_path(app, &path, roots, batch).await? {
                Ok(true)
            } else {
                remove_local_dir(app, &path, roots, batch).await
            }
        }
        FsChange::Renamed { from, to } => {
            if to.is_dir() {
                return rename_local_dir(app, &from, &to, roots, batch).await;
            }
            let upserted = upsert_local_path(app, &to, roots, batch).await?;
            keep_change(upserted, remove_local_path(app, &from, roots, batch).await)
        }
    }
}

/// What the changes of one watcher batch share: the folders' walks path continuity asks (#1211), the
/// time a walk must have started after to answer for any change of the batch ([`batch_changes`]),
/// the manifest flusher (which also carries the batch's adoptions), and the folders a change left to a
/// walk.
struct WatchBatch {
    presence: std::sync::Arc<std::sync::Mutex<Presence>>,
    /// When the debouncer handed the batch over: set once, the same for every change of it.
    at: Instant,
    flusher: connector_sync::ManifestFlusher,
    downloads: cloud_files::Downloads,
    owed: Vec<String>,
}

impl WatchBatch {
    /// Reconcile one present file. Nobody can stop the watcher, so nothing ends a download early.
    async fn reconcile(
        &mut self,
        app: &AppHandle,
        root: &Path,
        file: &LocalFile,
        known: Option<&KnownItem>,
    ) -> Result<PresentOutcome> {
        let mut cloud = CloudReads {
            downloads: &mut self.downloads,
            stopped: &|| false,
        };
        reconcile_present_file(app, root, file, known, &mut self.flusher, &mut cloud).await
    }
}

/// An [`FsChange::Arrived`] whose path no longer exists becomes a [`FsChange::Removed`]; every other
/// change passes through. macOS reports every rename as `RenameMode::Any`, and one that LEAVES the
/// tracked folder (moved elsewhere, or to the Trash from Finder) has no partner inside the watched
/// tree, so the debouncer hands over the old path unpaired, which [`classify_event`] can only read as
/// an arrival. For a path that is gone, a removal is the truth on every OS: the removal arm soft-deletes
/// the item stored at it, or every item beneath it for a folder. Only a path that is NOT FOUND counts as
/// gone: one that will not stat for another reason keeps its item, as before.
///
/// An unpaired rename of a FILE inside the folder on macOS then arrives as two changes, old path and
/// new. Old first: its item goes `source_missing`, then the new path's arrival finds the same OS file
/// id, so the same row comes back (`came_back`) and is repointed. New first: the row is repointed, and
/// the old path then matches no stored ref, so nothing is touched. Either way one row, no orphan.
///
/// An unpaired rename of a DIRECTORY is different, in either order: the new path's arrival repoints
/// nothing (a directory only makes its folder owe a walk, see [`dir_arrival`]), so the old path's
/// removal finds every item still stored beneath it and marks each `source_missing`. The arrival walk
/// then brings the same rows back by OS file id, within the minute [`arrival_walks_due`] allows, and
/// the open Documents page re-reads when that run ends. Rare: the debouncer pairs most in-folder
/// renames by file id, and those take the [`rename_local_dir`] route.
fn gone_arrival_is_a_removal(change: FsChange) -> FsChange {
    match change {
        FsChange::Arrived(path)
            if std::fs::symlink_metadata(&path)
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
        {
            FsChange::Removed(path)
        }
        other => other,
    }
}

/// The tracked folder a directory ARRIVAL owes a reconcile to (#1204), or `None`.
///
/// An arrival is a [`FsChange::Arrived`], or a directory renamed in from somewhere the walk of its new
/// folder never entered: ANOTHER tracked folder (the case [`rename_local_dir`] hands to
/// [`remove_local_dir`]: the walk of this folder indexes those files as new documents), or a subfolder
/// of the same one the walk skips (an excluded one, a dot-folder, an ignored name, below the depth cap),
/// where `rename_local_dir` finds nothing to repoint. Only when the path is a real directory now (a
/// symlink is not: the walk never follows one), the walk would enter it ([`walk_enters_dir`]), and it
/// holds something the walk could index: an empty one ("New folder" in a file manager), or one holding
/// only dot-entries (`.DS_Store`, `.git`), has nothing, and whatever lands in it later raises its own
/// event.
fn dir_arrival(change: &FsChange, roots: &[LocalRoot]) -> Option<String> {
    let path = match change {
        FsChange::Arrived(path) => path,
        FsChange::Renamed { from, to } => {
            let walked_before = folder_of(from, roots).is_some_and(|f| {
                folder_of(to, roots).is_some_and(|t| t.key == f.key)
                    && from
                        .strip_prefix(&f.root)
                        .is_ok_and(|rel| walk_enters_dir(rel, &f.exclude))
            });
            if walked_before {
                return None;
            }
            to
        }
        _ => return None,
    };
    let LocalRoot { key, root, exclude } = folder_of(path, roots)?;
    let rel = path.strip_prefix(&root).ok()?;
    let is_dir = std::fs::symlink_metadata(path).is_ok_and(|m| m.is_dir());
    // An entry that won't read counts as something: a walk then finds out, rather than this guessing.
    let holds_something = || {
        std::fs::read_dir(path).is_ok_and(|mut d| {
            d.any(|e| e.map_or(true, |e| !e.file_name().to_string_lossy().starts_with('.')))
        })
    };
    (is_dir && walk_enters_dir(rel, &exclude) && holds_something()).then_some(key)
}

/// Reconcile a created/modified path: place it to its folder, key it by OS file id, and run the shared
/// present-file reconcile. Ignores directories (a directory that arrived is [`dir_arrival`]'s) and
/// files the walk would skip ([`arriving_file`]). Returns whether it changed the list.
async fn upsert_local_path(
    app: &AppHandle,
    path: &std::path::Path,
    roots: &[LocalRoot],
    batch: &mut WatchBatch,
) -> Result<bool> {
    let Some(folder) = folder_of(path, roots) else {
        return Ok(false);
    };
    let Some(file) = arriving_file(path, &folder) else {
        return Ok(false);
    };
    let arrival = {
        let (folder, file, at) = (folder.clone(), file.clone(), batch.at);
        let presence = batch.presence.clone();
        on_blocking_pool(app, move |state| {
            let mut presence = presence
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            plan_arrival(state, &folder, &file, at, &mut presence)
        })
        .await?
    };
    reconcile_arrival(app, &folder, &file, arrival, batch).await
}

/// Reconcile a file the watcher saw arrive, once [`plan_arrival`] has decided what it is. Returns
/// whether it changed the list.
///
/// A rename or move moves the pointer (and maybe the title, #1205), and a file put back where it was
/// (restored from the Trash, an undo in the file manager) turns a missing item reachable again, both
/// without touching the content, so the outcome reads `NoChange`; the row did change, though, and the
/// `local://changed` this feeds is what an open Documents list re-reads on. An adoption is the same
/// kind of change (#1211), and dirties the batch's manifest write, which carries it. The walk never
/// comes through here, so a sync still raises no event per file.
async fn reconcile_arrival(
    app: &AppHandle,
    folder: &LocalRoot,
    file: &LocalFile,
    arrival: Arrival,
    batch: &mut WatchBatch,
) -> Result<bool> {
    let (known, adopted) = match arrival {
        Arrival::Known(known) => (Some(known), false),
        Arrival::New => (None, false),
        Arrival::Deferred => {
            batch.owed.push(folder.key.clone());
            return Ok(false);
        }
        Arrival::Adopted(adopted) => {
            let noted = batch.flusher.note(true);
            let file = file.clone();
            let known = on_blocking_pool(app, move |state| {
                adopted_state(state, &file, &adopted, &|p| sidecar_text(state, p))
            })
            .await;
            match noted.and(known) {
                Ok(known) => (known, true),
                // The row has moved: the list re-reads it whatever failed after.
                Err(e) => return keep_change(true, Err(e)),
            }
        }
    };
    // An event under a second name of the file (a hard link) leaves the document where it is.
    let file = match &known {
        Some(known) => at_stored_path(file.clone(), known, folder),
        None => file.clone(),
    };
    let changed = adopted
        || plan_changes_the_list(&plan_file(
            known.as_ref(),
            &file.abs_path.to_string_lossy(),
            None,
        ));
    let outcome = batch
        .reconcile(app, &folder.root, &file, known.as_ref())
        .await;
    settle(changed, outcome)
}

/// Whether a watcher change altered the list: `changed` (a rename, a return, an adoption, known before
/// the reconcile) or a reconcile that indexed or re-embedded. A reconcile that fails after the row has
/// already changed still reports the change, so an open Documents list re-reads it; the failure is
/// logged as any other change's is.
fn settle(changed: bool, outcome: Result<PresentOutcome>) -> Result<bool> {
    keep_change(
        changed,
        outcome.map(|o| matches!(o, PresentOutcome::Indexed | PresentOutcome::Updated)),
    )
}

/// `changed`, or the next step's answer: a step that fails after an earlier one already changed the
/// list still reports the change (logged), so an open Documents list re-reads it.
fn keep_change(changed: bool, then: Result<bool>) -> Result<bool> {
    match then {
        Ok(more) => Ok(changed || more),
        Err(e) if changed => {
            eprintln!("local watcher: applying a change failed: {e}");
            Ok(true)
        }
        Err(e) => Err(e),
    }
}

/// Whether a present file's plan changes what a Documents list shows whatever its content outcome
/// turns out to be: the pointer moved (a rename or a move), or the item was missing or unreachable and
/// is back. Neither reads the modified time, so the answer is the same with or without one.
fn plan_changes_the_list(plan: &FilePlan) -> bool {
    plan.came_back || plan.renamed_to.is_some()
}

/// Reconcile a removed path → soft-delete the items stored at it (by external ref, since a gone path
/// can't re-derive its OS id), after reconciling a replacement the removal overtook, and except one
/// whose own file is at the path again ([`plan_removal`]). A path we never indexed is a clean no-op.
async fn remove_local_path(
    app: &AppHandle,
    path: &std::path::Path,
    roots: &[LocalRoot],
    batch: &mut WatchBatch,
) -> Result<bool> {
    let Some(folder) = folder_of(path, roots) else {
        return Ok(false);
    };
    let (first, missing) = {
        let (folder, path, at) = (folder.clone(), path.to_path_buf(), batch.at);
        let presence = batch.presence.clone();
        on_blocking_pool(app, move |state| {
            let mut presence = presence
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            plan_removal(state, &folder, &path, at, &mut presence)
        })
        .await?
    };
    let mut changed = false;
    if let Some((file, arrival)) = first {
        changed |= reconcile_arrival(app, &folder, &file, arrival, batch).await?;
    }
    for (source_id, known) in &missing {
        let marked = reconcile_deleted_item(app, source_id, known, &mut batch.flusher).await;
        changed = keep_change(changed, marked.map(|()| true))?;
    }
    Ok(changed)
}

/// Reconcile a renamed/moved DIRECTORY: repoint every stored ref beneath it, then soft-delete whatever
/// didn't make the move. A directory rename leaves each file's OS id untouched, so this is a pure
/// repoint — the items keep their project, tags and embeddings, exactly as the periodic walk would
/// resolve them (it just wouldn't run for up to 15 minutes).
///
/// A subtree that moved BETWEEN tracked roots, or one whose source wasn't strictly below its root, is
/// handed to [`remove_local_dir`] instead. Nothing carries a document from one folder's `local:<key>:`
/// namespace into another's: the old documents go "Source missing", and the destination's walk indexes
/// the files as new ones. [`dir_arrival`] counts that move as an arrival, so the processor runs that
/// walk once the watcher goes quiet (a minute on at the latest).
async fn rename_local_dir(
    app: &AppHandle,
    from: &Path,
    to: &Path,
    roots: &[LocalRoot],
    batch: &mut WatchBatch,
) -> Result<bool> {
    let Some(LocalRoot { key, root, exclude }) = folder_of(to, roots) else {
        return Ok(false);
    };
    let from_key = folder_of(from, roots).map(|f| f.key);
    if from_key.as_deref() != Some(key.as_str()) || fanout_dir(from, &root).is_none() {
        return remove_local_dir(app, from, roots, batch).await;
    }
    // Collect under a guard that DROPS before any await (the DB mutex is not reentrant, and
    // `reconcile_present_file` takes its own short locks).
    let items = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        items_under_dir(&conn, &key, from)?
    };
    let mut changed = false;
    for (source_id, external_ref, known) in items {
        let Some(new_path) = repoint_ref(&external_ref, from, to) else {
            continue;
        };
        if !new_path.is_file() {
            continue; // gone, not moved — the removal pass below owns it
        }
        let Ok(rel) = new_path.strip_prefix(&root) else {
            continue;
        };
        if !walk_admits_file(rel, &exclude) {
            continue; // renamed into .archive/node_modules/an excluded subtree — the walk skips it too
        }
        let file = LocalFile {
            source_id: source_id_for(&key, &file_identity(&new_path, &root)),
            abs_path: new_path.clone(),
            rel_path: rel.to_string_lossy().to_string(),
            size: std::fs::metadata(&new_path).map(|m| m.len()).unwrap_or(0),
        };
        // A volume with no stable file id keys items by PATH, so the move produced a NEW id: hand the
        // reconcile no prior state and let it ingest a fresh item (the old one is soft-deleted below).
        let known = (file.source_id == source_id).then_some(known);
        batch.reconcile(app, &root, &file, known.as_ref()).await?;
        changed = true; // a repoint IS a row change even when the content outcome is NoChange
    }
    // Ordering is load-bearing: this re-reads the refs under `from` AFTER the repoint loop, so an item
    // that moved no longer matches and only genuine leftovers are soft-deleted.
    let removed = remove_local_dir(app, from, roots, batch).await?;
    Ok(changed || removed)
}

/// Reconcile a removed DIRECTORY: soft-delete every indexed item beneath it whose file is really gone.
/// Deletion is decided per item by a `Path::exists()` check, never by absence from an enumeration, so a
/// truncated walk can't leak into it.
///
/// The tracked ROOT is never fanned out (see [`fanout_dir`]), and neither is anything beneath a root
/// that has itself gone away: an unmounted or deleted root is the manager's `unreachable` path, and
/// per-item `source_missing` there would be the mass deletion that path exists to prevent.
async fn remove_local_dir(
    app: &AppHandle,
    dir: &Path,
    roots: &[LocalRoot],
    batch: &mut WatchBatch,
) -> Result<bool> {
    let Some(LocalRoot { key, root, .. }) = folder_of(dir, roots) else {
        return Ok(false);
    };
    if fanout_dir(dir, &root).is_none() || !root.is_dir() {
        return Ok(false);
    }
    // Same guard discipline as the rename fan-out: collect, drop, then await.
    let items = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        items_under_dir(&conn, &key, dir)?
    };
    let mut changed = false;
    for (source_id, external_ref, known) in items {
        if Path::new(&external_ref).exists() {
            continue; // still on disk → this was a rename of an ancestor, not a deletion
        }
        reconcile_deleted_item(app, &source_id, &known, &mut batch.flusher).await?;
        changed = true;
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_id_namespacing_round_trips_and_matches_the_fanout_shape() {
        let sid = source_id_for("abc123", "fh12-34");
        assert_eq!(sid, "local:abc123:fh12-34");
        // The fan-out matches `local:<key>:%`, so the folder prefix must be exactly this.
        assert!(sid.starts_with("local:abc123:"));
        assert_eq!(folder_source_id("abc123"), "local:abc123");
        // The item id is namespaced under its folder's source id, so a SourceFailure fan-out
        // (`source_id LIKE 'local:abc123:%'`) catches it.
        assert!(sid.starts_with(&format!("{}:", folder_source_id("abc123"))));
    }

    /// A scan with no text in it is met again by every walk. PM's own walk must not answer "Indexed 3"
    /// with "Indexed 0" because of it, and still says so when an issue is new.
    #[test]
    fn pms_own_walk_speaks_up_only_for_a_change_or_a_new_issue() {
        use connector_sync::RunReport;
        let report = |indexed: usize, issues: &[&str]| LocalSyncReport {
            indexed,
            skipped: issues.len(),
            issues: issues
                .iter()
                .map(|name| LocalSyncIssue {
                    name: name.to_string(),
                    reason: "no text".into(),
                })
                .collect(),
            ..Default::default()
        };
        let shown = report(3, &["scan.pdf"]);
        assert!(report(0, &[]).adds_nothing_to(Some(&shown)));
        assert!(report(0, &[]).adds_nothing_to(None));
        assert!(report(0, &["scan.pdf"]).adds_nothing_to(Some(&shown)));
        assert!(!report(0, &["scan.pdf"]).adds_nothing_to(None));
        assert!(!report(0, &["scan.pdf", "new.pdf"]).adds_nothing_to(Some(&shown)));
        assert!(!report(1, &["scan.pdf"]).adds_nothing_to(Some(&shown)));
        let stopped = LocalSyncReport {
            cancelled: true,
            ..Default::default()
        };
        assert!(!stopped.adds_nothing_to(Some(&shown)));
    }

    #[test]
    fn a_local_files_breadcrumb_is_relative_to_the_folder_you_picked() {
        // Free, unlike Drive's: `rel_path` is already relative to the tracked root, so the trail is
        // a split rather than a walk — and relative on purpose. The absolute path would open the
        // breadcrumb with `C:` and the machine's login name, which says nothing about the document
        // and names the person in a list they might well screenshot.
        assert_eq!(folder_trail("notes/2026/q3.md"), vec!["notes", "2026"]);
        // Both separators: a `rel_path` is built with the host's, and a vault carried between two
        // machines must not turn one folder into one crumb called `notes\\2026`.
        assert_eq!(folder_trail("notes\\2026\\q3.md"), vec!["notes", "2026"]);
        // A file directly in the tracked folder has an EMPTY trail, which is a real answer ("it sits
        // at the top") and stays distinct from the NULL that means PM never worked it out.
        assert_eq!(folder_trail("q3.md"), Vec::<String>::new());
        assert_eq!(folder_trail(""), Vec::<String>::new());
        // The last component is the file; a breadcrumb names the folders above it, never the file
        // whose title is already on the line above.
        assert!(!folder_trail("a/b/c.md").contains(&"c.md".to_string()));
    }

    #[test]
    fn a_removed_folder_is_unreachable_where_its_next_walk_looks() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let sid = source_id_for("k1", "f1");
        conn.execute(
            "INSERT INTO documents(source_type, source_id, title, vault_path, content_hash) \
             VALUES ('index_only', ?1, 'T', 'v/1', 'h1')",
            params![sid],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO document_locations(document_id, source_id, source_state) \
             VALUES (?1, ?2, 'ok')",
            params![conn.last_insert_rowid(), sid],
        )
        .unwrap();
        remove_folder(&conn, "k1").unwrap();
        // Added again, the walk sees a file that came back, and marks it reachable.
        let known = known_items(&conn, "k1").unwrap();
        assert_eq!(known[&sid].source_state, "unreachable");
        let shown: String = conn
            .query_row("SELECT source_state FROM documents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(shown, "unreachable");
    }

    #[test]
    fn a_touch_advances_the_gate_the_walk_actually_reads() {
        // `plan_file`'s `content_maybe_changed` compares against `KnownItem.modified_at`, which since
        // #710 is read from `document_locations.source_modified_at` — the `documents` column is only
        // its mirror. `touch_modified_at` wrote the mirror alone, so a file that had been touched
        // without being edited (a backup tool, a metadata write) was re-hashed on every
        // fifteen-minute poll for the rest of its life: the gate it was checked against never moved.
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let sid = "local:abc123:report.docx";
        conn.execute(
            "INSERT INTO documents(source_type, source_id, title, project, tags, reviewed, \
                 vault_path, content_hash, source_modified_at) \
             VALUES ('index_only', ?1, 'T', 'Unsorted', '[]', 0, 'v/1', 'h1', '2026-01-01T00:00:00Z')",
            params![sid],
        )
        .unwrap();
        let id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO document_locations(document_id, source_id, source_state, \
                 source_modified_at) \
             VALUES (?1, ?2, 'ok', '2026-01-01T00:00:00Z')",
            params![id, sid],
        )
        .unwrap();

        touch_modified_at(&conn, sid, Some("2026-08-04T09:00:00Z")).unwrap();

        let at_location: Option<String> = conn
            .query_row(
                "SELECT source_modified_at FROM document_locations WHERE source_id = ?1",
                params![sid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            at_location.as_deref(),
            Some("2026-08-04T09:00:00Z"),
            "the gate moved, so the next walk no-ops instead of re-hashing"
        );
        let mirrored: Option<String> = conn
            .query_row(
                "SELECT source_modified_at FROM documents WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(mirrored.as_deref(), Some("2026-08-04T09:00:00Z"));
    }

    #[test]
    fn a_rename_moves_a_title_that_was_only_the_old_file_name() {
        // #1205: `new-quote.txt` renamed to `renamed-quote.txt` kept its old title, so Documents went
        // on listing the old name. Built with `join` so the separators are the host's on every OS.
        let folder = Path::new("watched");
        let old = folder.join("new-quote.txt").to_string_lossy().to_string();
        let new = folder
            .join("renamed-quote.txt")
            .to_string_lossy()
            .to_string();
        assert_eq!(
            title_after_rename("new-quote.txt", &old, &new).as_deref(),
            Some("renamed-quote.txt")
        );
        // A title the document stated itself is not its file name, and stays.
        assert_eq!(title_after_rename("Kitchen quote", &old, &new), None);
        // A folder rename (or a move) changes the path but not the file name: nothing to follow.
        let moved = folder
            .join("archive")
            .join("new-quote.txt")
            .to_string_lossy()
            .to_string();
        assert_eq!(title_after_rename("new-quote.txt", &old, &moved), None);
    }

    #[test]
    fn a_renamed_files_document_takes_the_new_name_through_its_anchor_only() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let path = |name: &str| dir.path().join(name).to_string_lossy().to_string();
        // One document per case, its anchor location recorded the way `register_pointer` records it.
        let add = |sid: &str, title: &str, at: &str| -> i64 {
            conn.execute(
                "INSERT INTO documents(source_type, source_id, title, project, tags, reviewed, \
                     vault_path, content_hash, external_ref) \
                 VALUES ('index_only', ?1, ?2, 'Unsorted', '[]', 0, 'idx://' || ?1, 'h-' || ?1, ?3)",
                params![sid, title, at],
            )
            .unwrap();
            let id = conn.last_insert_rowid();
            crate::locations::record(
                &conn,
                id,
                &crate::locations::Location {
                    source_id: sid.to_string(),
                    state: index_only::SourceState::Ok,
                    external_ref: Some(at.to_string()),
                    source_modified_at: None,
                    source_content_hash: None,
                    source_parent_folder_id: None,
                    source_parent_folder_name: None,
                    source_folder_path: None,
                    anchor: true,
                },
            )
            .unwrap();
            id
        };
        let title_of = |id: i64| -> String {
            conn.query_row("SELECT title FROM documents WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .unwrap()
        };
        // The rename as the reconcile applies it: the pointer moves (`UpdatePointer`), then the title.
        let rename = |sid: &str, from: &str, to: &str| -> bool {
            crate::locations::set_external_ref(&conn, sid, Some(to)).unwrap();
            retitle_after_rename(&conn, sid, from, to).unwrap()
        };

        let named_by_file = add("local:k:f1", "new-quote.txt", &path("new-quote.txt"));
        assert!(rename(
            "local:k:f1",
            &path("new-quote.txt"),
            &path("renamed-quote.txt")
        ));
        assert_eq!(title_of(named_by_file), "renamed-quote.txt");

        let own_title = add("local:k:f2", "Kitchen quote", &path("kitchen.docx"));
        assert!(!rename(
            "local:k:f2",
            &path("kitchen.docx"),
            &path("kitchen-2.docx")
        ));
        assert_eq!(title_of(own_title), "Kitchen quote");

        // A second place the same document lives (not its anchor) being renamed leaves the title be.
        let anchored = add("local:k:f3", "plan.md", &path("plan.md"));
        crate::locations::record(
            &conn,
            anchored,
            &crate::locations::Location {
                source_id: "local:other:f3".into(),
                state: index_only::SourceState::Ok,
                external_ref: Some(path("copy-of-plan.md")),
                source_modified_at: None,
                source_content_hash: None,
                source_parent_folder_id: None,
                source_parent_folder_name: None,
                source_folder_path: None,
                anchor: false,
            },
        )
        .unwrap();
        assert!(!rename(
            "local:other:f3",
            &path("plan.md"),
            &path("plan-final.md")
        ));
        assert_eq!(title_of(anchored), "plan.md");
    }

    #[test]
    fn the_pre_body_facts_refresh_never_carries_the_mtime() {
        // The other half of the same defect, from the other direction. `reconcile_present_file`
        // refreshes the source facts BEFORE it reads the body — deliberately, because a file that
        // needs no work is exactly the one whose folder and size drift. Carrying the mtime through
        // that call marked the edit as seen before a byte had been read, so a failed read (a file
        // still held open by the app that saved it) left the gate at the NEW mtime and the walk
        // never offered the file again: PM served the pre-edit body forever.
        let dir = tempfile::tempdir().unwrap();
        let file = local_file(dir.path(), "report.md");
        let facts = local_facts_for_refresh(&file, None);
        assert!(
            facts.modified_at.is_none(),
            "the change gate is not the facts refresh's to move"
        );
        assert!(
            !facts.is_empty(),
            "and the refresh still has real work to do — size and created still travel"
        );
    }

    /// A `LocalFile` for a file that REALLY EXISTS, so the filesystem has a birth time to give and
    /// a test about discarding one is testing something.
    fn local_file(dir: &Path, name: &str) -> LocalFile {
        let abs_path = dir.join(name);
        std::fs::write(&abs_path, b"x").unwrap();
        LocalFile {
            source_id: format!("local:abc123:{name}"),
            abs_path,
            rel_path: format!("reports/{name}"),
            size: 1,
        }
    }

    fn stated(
        author: Option<&str>,
        editor: Option<&str>,
        created: Option<&str>,
    ) -> crate::sidecar::FileProperties {
        crate::sidecar::FileProperties {
            author: author.map(str::to_string),
            last_modified_by: editor.map(str::to_string),
            created_at: created.map(str::to_string),
        }
    }

    #[test]
    fn what_the_document_states_outranks_what_the_disk_says() {
        // The filesystem knows this copy landed today; the .docx knows it was written in 2023. Only
        // one of those is what a reader means by "Created", and it is not the one the disk holds —
        // for anything ever emailed, downloaded or restored from a backup they are years apart.
        let disk = index_only::SourceFacts {
            created_at: Some("2026-08-02T10:00:00+00:00".into()),
            size_bytes: Some(4096),
            ..Default::default()
        };
        let facts = with_document_properties(
            disk,
            stated(
                Some("Jane Okafor"),
                Some("Sam Reyes"),
                Some("2023-04-11T09:12:00Z"),
            ),
        );
        assert_eq!(facts.author.as_deref(), Some("Jane Okafor"));
        assert_eq!(facts.last_modified_by.as_deref(), Some("Sam Reyes"));
        assert_eq!(facts.created_at.as_deref(), Some("2023-04-11T09:12:00Z"));
        assert_eq!(facts.size_bytes, Some(4096), "disk facts are not discarded");
    }

    #[test]
    fn a_document_that_states_nothing_leaves_the_disks_answer_standing() {
        // A .txt, or a writer that omitted the property block. Silence must not overwrite what PM
        // already had — the same rule the refresh COALESCE enforces one layer down.
        let disk = index_only::SourceFacts {
            created_at: Some("2026-08-02T10:00:00+00:00".into()),
            ..Default::default()
        };
        let facts = with_document_properties(disk, crate::sidecar::FileProperties::default());
        assert_eq!(
            facts.created_at.as_deref(),
            Some("2026-08-02T10:00:00+00:00")
        );
        assert!(
            facts.author.is_none(),
            "still Unknown, never the OS account"
        );
    }

    #[test]
    fn the_poll_never_overwrites_a_creation_date_the_document_stated() {
        // The trap this exists for: `refresh_source_facts` COALESCEs, so a None can't unlearn — but
        // the filesystem's birth time is a Some, and left in place it would replace the .docx's own
        // creation date with "when this copy landed here" on the very next fifteen-minute poll.
        // Properties are read at ingest, on the path a content change already takes.
        let dir = tempfile::tempdir().unwrap();
        let docx = local_file(dir.path(), "plan.docx");
        let notes = local_file(dir.path(), "notes.md");

        // The premise, asserted rather than assumed: this platform DOES hand back a birth time, so
        // dropping it below is a decision instead of an accident of the fixture. Where it doesn't
        // (a Linux filesystem without statx birth-time support) there is nothing to clobber, and
        // the rest of the test has no subject.
        if local_source_facts(&notes, None).created_at.is_none() {
            return;
        }

        let refreshed = local_facts_for_refresh(&docx, Some("2026-08-02".into()));
        assert!(
            refreshed.created_at.is_none(),
            "a format that states its own creation date keeps it"
        );
        assert_eq!(refreshed.modified_at.as_deref(), Some("2026-08-02"));
        assert_eq!(refreshed.size_bytes, Some(1), "the rest still refreshes");

        // A .md states nothing, so there is nothing to clobber and the disk's answer still lands —
        // which is what keeps a file moved between subfolders from going stale (#708).
        let refreshed = local_facts_for_refresh(&notes, Some("2026-08-02".into()));
        assert!(refreshed.created_at.is_some());
        assert!(refreshed.parent_folder_name.is_some());
    }

    #[test]
    fn folder_key_is_stable_and_path_derived() {
        let dir = tempfile::tempdir().unwrap();
        let k1 = folder_key(dir.path());
        let k2 = folder_key(dir.path());
        assert_eq!(k1, k2, "same path → same key");
        assert_eq!(k1.len(), 16);
        let other = tempfile::tempdir().unwrap();
        assert_ne!(
            k1,
            folder_key(other.path()),
            "different paths → different keys"
        );
    }

    #[test]
    fn should_index_filters_by_type_size_and_hidden() {
        let doc = Path::new("notes.md");
        assert!(should_index(doc, 1_000, false));
        // Hidden file → skipped even if supported.
        assert!(!should_index(doc, 1_000, true));
        // Over the size cap → skipped.
        assert!(!should_index(doc, MAX_FILE_BYTES + 1, false));
        // Unsupported extension → skipped.
        assert!(!should_index(Path::new("archive.zip"), 10, false));
        assert!(!should_index(Path::new("binary"), 10, false));
        // Photos and spreadsheets are supported sources.
        assert!(should_index(Path::new("scan.png"), 10, false));
        assert!(should_index(Path::new("budget.xlsx"), 10, false));
    }

    #[test]
    fn is_ignored_dir_skips_vcs_caches_and_dotfiles() {
        assert!(is_ignored_dir(".git"));
        assert!(is_ignored_dir("node_modules"));
        assert!(is_ignored_dir(".anything")); // any dotfile dir
        assert!(!is_ignored_dir("src"));
        assert!(!is_ignored_dir("Documents"));
        // A Windows volume's own folders, whatever the case they are listed in.
        assert!(is_ignored_dir("System Volume Information"));
        assert!(is_ignored_dir("$Recycle.Bin"));
        assert!(is_ignored_dir("$RECYCLE.BIN"));
        assert!(!is_ignored_dir("Recycle Bin notes"));
    }

    #[test]
    fn plan_file_new_file_is_a_content_case() {
        let plan = plan_file(None, "a/b.md", Some("2026-01-01T00:00:00.000Z"));
        assert!(plan.content_maybe_changed);
        assert!(!plan.came_back);
        assert_eq!(plan.renamed_to, None);
    }

    #[test]
    fn plan_file_untouched_known_file_is_a_noop() {
        let known = KnownItem {
            external_ref: Some("a/b.md".into()),
            modified_at: Some("2026-01-01T00:00:00.000Z".into()),
            content_hash: Some("deadbeef".into()),
            source_state: ingest::SOURCE_STATE_OK.into(),
            summary_indexed: false,
        };
        let plan = plan_file(Some(&known), "a/b.md", Some("2026-01-01T00:00:00.000Z"));
        assert_eq!(
            plan,
            FilePlan::default(),
            "unchanged, same place, reachable → nothing"
        );
    }

    #[test]
    fn plan_file_detects_touch_move_and_return() {
        let known = KnownItem {
            external_ref: Some("old/name.md".into()),
            modified_at: Some("2026-01-01T00:00:00.000Z".into()),
            content_hash: Some("deadbeef".into()),
            source_state: ingest::SOURCE_STATE_MISSING.into(),
            summary_indexed: false,
        };
        // Moved (new path), touched (new mtime), and previously missing → all three flags set.
        let plan = plan_file(
            Some(&known),
            "new/name.md",
            Some("2026-02-02T00:00:00.000Z"),
        );
        assert!(plan.came_back);
        assert_eq!(plan.renamed_to.as_deref(), Some("new/name.md"));
        assert!(plan.content_maybe_changed);
    }

    #[test]
    fn a_file_put_back_or_moved_changes_the_list_and_an_untouched_one_does_not() {
        let item = |external_ref: &str, source_state: &str| KnownItem {
            external_ref: Some(external_ref.into()),
            modified_at: Some("2026-01-01T00:00:00.000Z".into()),
            content_hash: Some("deadbeef".into()),
            source_state: source_state.into(),
            summary_indexed: false,
        };
        // The watcher's single-file route plans without a modified time, as here.
        let changes = |known: &KnownItem, path: &str| {
            plan_changes_the_list(&plan_file(Some(known), path, None))
        };
        // Deleted, then restored to the same path: no rename, but the missing item is back.
        assert!(changes(
            &item("a/quote.txt", ingest::SOURCE_STATE_MISSING),
            "a/quote.txt"
        ));
        // Renamed or moved: the pointer changes.
        assert!(changes(
            &item("a/quote.txt", ingest::SOURCE_STATE_OK),
            "a/renamed.txt"
        ));
        // Reachable and where it was: only its content outcome can change the list.
        assert!(!changes(
            &item("a/quote.txt", ingest::SOURCE_STATE_OK),
            "a/quote.txt"
        ));
        // A file never seen before is the content route's to report (`Indexed`).
        assert!(!plan_changes_the_list(&plan_file(None, "a/new.txt", None)));
    }

    #[test]
    fn walk_collects_supported_files_and_skips_ignored_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("a.md"), b"hello").unwrap();
        std::fs::write(root.join("photo.png"), b"x").unwrap();
        std::fs::write(root.join("archive.zip"), b"x").unwrap(); // unsupported
        std::fs::write(root.join(".hidden.md"), b"x").unwrap(); // hidden
        let sub = root.join("sub");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(sub.join("b.txt"), b"deep").unwrap();
        let git = root.join(".git");
        std::fs::create_dir(&git).unwrap();
        std::fs::write(git.join("config.txt"), b"vcs").unwrap(); // ignored dir

        let (files, truncated) = walk(root, &[]);
        let mut rels: Vec<String> = files
            .into_iter()
            .map(|f| f.rel_path.replace('\\', "/"))
            .collect();
        rels.sort();
        assert_eq!(
            rels,
            vec!["a.md".to_string(), "photo.png".into(), "sub/b.txt".into()]
        );
        // A healthy walk is COMPLETE: nothing here was unreadable, so the caller may infer deletions
        // from absence. A flag that fired on a normal tree would suppress every deletion forever.
        assert!(!truncated, "a healthy walk is complete");
        // Every item is namespaced under this folder's key.
        let key = folder_key(root);
        assert!(walk(root, &[])
            .0
            .iter()
            .all(|f| f.source_id.starts_with(&format!("local:{key}:"))));
    }

    #[test]
    fn walk_prunes_excluded_subfolders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("keep.md"), b"x").unwrap();
        let archive = root.join("Archive");
        std::fs::create_dir(&archive).unwrap();
        std::fs::write(archive.join("old.md"), b"x").unwrap();
        let deep = archive.join("2020");
        std::fs::create_dir(&deep).unwrap();
        std::fs::write(deep.join("older.md"), b"x").unwrap();
        let work = root.join("Work");
        std::fs::create_dir(&work).unwrap();
        std::fs::write(work.join("plan.md"), b"x").unwrap();

        // Excluding "Archive" drops it and its whole subtree, and nothing else.
        let (files, truncated) = walk(root, &["Archive".to_string()]);
        let mut rels: Vec<String> = files
            .into_iter()
            .map(|f| f.rel_path.replace('\\', "/"))
            .collect();
        rels.sort();
        assert_eq!(rels, vec!["Work/plan.md".to_string(), "keep.md".into()]);
        // A DELIBERATE prune is not incompleteness: the watcher applies the same gate, so nothing under
        // an exclude is ever indexed and there is nothing to soft-delete. Flagging it would withhold
        // this folder's deletion sweep for as long as the exclude exists.
        assert!(!truncated, "a deliberate prune is not incompleteness");

        // A nested exclude prunes just that branch; the case/separator style don't matter.
        let mut rels: Vec<String> = walk(root, &["archive/2020".to_string()])
            .0
            .into_iter()
            .map(|f| f.rel_path.replace('\\', "/"))
            .collect();
        rels.sort();
        assert_eq!(
            rels,
            vec![
                "Archive/old.md".to_string(),
                "Work/plan.md".into(),
                "keep.md".into()
            ]
        );
    }

    #[test]
    fn unreadable_dir_is_incomplete_but_a_deleted_one_is_not() {
        use std::io::ErrorKind;
        // A subtree we were refused is a subtree we never enumerated → the picture is incomplete.
        assert!(read_failure_hides_files(ErrorKind::PermissionDenied, 1));
        assert!(
            read_failure_hides_files(ErrorKind::Other, 1),
            "Windows reports a dropped share as an uncategorised errno, not PermissionDenied"
        );
        // Below the root, a vanished directory is a REAL absence — the sweep must still reap it, or a
        // deleted folder's items would stay 'ok' forever.
        assert!(
            !read_failure_hides_files(ErrorKind::NotFound, 1),
            "a directory deleted mid-walk is a REAL delete — the sweep must still reap it"
        );
        // At the root it is not: a tracked folder that vanished is the missing/unreachable branch.
        assert!(
            read_failure_hides_files(ErrorKind::NotFound, 0),
            "the tracked root vanishing is `missing`/unreachable, never a mass deletion"
        );
    }

    #[cfg(unix)]
    #[test]
    fn walk_flags_an_unreadable_subdirectory() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("keep.md"), b"x").unwrap();
        let locked = root.join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::write(locked.join("inside.md"), b"x").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read_dir(&locked).is_ok() {
            // Running as root ignores the mode bits — skip rather than flake.
            std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();
            return;
        }

        let (files, truncated) = walk(root, &[]);
        // Restore before the tempdir drops, so its recursive cleanup can succeed.
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();

        assert!(
            truncated,
            "a directory that would not open leaves files unseen — the walk is incomplete"
        );
        let rels: Vec<String> = files
            .iter()
            .map(|f| f.rel_path.replace('\\', "/"))
            .collect();
        assert!(
            rels.contains(&"keep.md".to_string()),
            "readable files still index"
        );
        assert!(
            !rels.iter().any(|r| r.contains("inside.md")),
            "nothing under the locked directory was enumerated"
        );
    }

    #[test]
    fn repoint_ref_maps_a_subtree_and_ignores_a_sibling_prefix() {
        assert_eq!(
            repoint_ref(
                "/root/notes/a.md",
                Path::new("/root/notes"),
                Path::new("/root/archive")
            ),
            Some(PathBuf::from("/root/archive/a.md"))
        );
        // Nested refs keep their whole tail.
        assert_eq!(
            repoint_ref(
                "/root/notes/2026/q1/a.md",
                Path::new("/root/notes"),
                Path::new("/root/archive")
            ),
            Some(PathBuf::from("/root/archive/2026/q1/a.md"))
        );
        // A sibling that merely shares a string prefix is NOT under the renamed directory.
        assert_eq!(
            repoint_ref(
                "/root/notes-old/a.md",
                Path::new("/root/notes"),
                Path::new("/root/archive")
            ),
            None
        );
    }

    #[test]
    fn ref_under_dir_is_component_wise_not_string_prefix() {
        assert!(ref_under_dir("/root/notes/a.md", Path::new("/root/notes")));
        assert!(ref_under_dir(
            "/root/notes/deep/a.md",
            Path::new("/root/notes")
        ));
        // `notesX` starts with `notes` as a STRING but is a different directory.
        assert!(!ref_under_dir(
            "/root/notesX/a.md",
            Path::new("/root/notes")
        ));
        assert!(!ref_under_dir("/root/other/a.md", Path::new("/root/notes")));
    }

    #[test]
    fn fanout_dir_never_targets_the_tracked_root() {
        // The one-way guard: an unmounted/removed ROOT must stay the manager's `unreachable` path, never
        // a per-item `source_missing` fan-out (which would be a mass deletion over the user's files).
        assert!(fanout_dir(Path::new("/root"), Path::new("/root")).is_none());
        assert!(fanout_dir(Path::new("/root/sub"), Path::new("/root")).is_some());
        assert!(fanout_dir(Path::new("/root/sub/deep"), Path::new("/root")).is_some());
        // A path outside the root isn't this folder's business at all.
        assert!(fanout_dir(Path::new("/other/sub"), Path::new("/root")).is_none());
    }

    #[test]
    fn walk_admits_file_matches_the_walks_directory_gates() {
        let none: &[String] = &[];
        assert!(walk_admits_file(Path::new("a/b/c.md"), none));
        assert!(walk_admits_file(Path::new("c.md"), none));
        // The walk never descends into these, so the watcher must never index into them either.
        assert!(!walk_admits_file(Path::new("node_modules/x.md"), none));
        assert!(!walk_admits_file(Path::new(".git/x.md"), none));
        assert!(!walk_admits_file(
            Path::new("a/node_modules/deep/x.md"),
            none
        ));
        // An excluded subtree is pruned at the directory, whatever the depth beneath it.
        let exclude = &["skipme".to_string()];
        assert!(!walk_admits_file(Path::new("skipme/deep/x.md"), exclude));
        assert!(walk_admits_file(Path::new("keepme/deep/x.md"), exclude));
        // The depth cap counts components: a file exactly at the cap is admitted, one past it is not
        // (the walk stops descending at `depth >= MAX_WALK_DEPTH`, so its children reach the cap).
        let at_cap: PathBuf = (0..MAX_WALK_DEPTH).map(|i| format!("d{i}")).collect();
        assert!(walk_admits_file(&at_cap, none));
        assert!(!walk_admits_file(&at_cap.join("past.md"), none));
    }

    #[test]
    fn items_under_dir_finds_only_the_named_subtree() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE documents (
                 id INTEGER PRIMARY KEY, source_type TEXT, source_id TEXT, external_ref TEXT,
                 source_modified_at TEXT, source_content_hash TEXT, source_state TEXT,
                 content_hash TEXT, stored_summary TEXT
             );
             CREATE TABLE document_locations (
                 id INTEGER PRIMARY KEY, document_id INTEGER, source_id TEXT UNIQUE,
                 source_state TEXT, external_ref TEXT, source_modified_at TEXT,
                 source_content_hash TEXT, source_parent_folder_id TEXT,
                 source_parent_folder_name TEXT, first_seen_at TEXT
             );",
        )
        .unwrap();
        let root = PathBuf::from("/vault/docs");
        let notes = root.join("notes");
        // A document plus its anchor location, the shape v54's backfill leaves every existing row in.
        let add = |sid: &str, path: &Path| {
            conn.execute(
                "INSERT INTO documents(source_type,source_id,external_ref,source_modified_at,\
                     source_content_hash,source_state,content_hash,stored_summary) \
                 VALUES ('index_only',?1,?2,'t0','h0','ok','h0',NULL)",
                params![sid, path.to_string_lossy()],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO document_locations(document_id,source_id,source_state,external_ref,\
                     source_modified_at,source_content_hash,first_seen_at) \
                 VALUES (?1,?2,'ok',?3,'t0','h0','t0')",
                params![conn.last_insert_rowid(), sid, path.to_string_lossy()],
            )
            .unwrap();
        };
        add("local:k1:f1", &notes.join("a.md"));
        // A file name full of LIKE metacharacters still comes back — the prefix compare is `substr`.
        add("local:k1:f2", &notes.join("100%_done.md"));
        add("local:k1:f3", &notes.join("deep").join("c.md"));
        add("local:k1:f4", &root.join("notesX").join("b.md")); // sibling prefix, not a child
        add("local:k2:f5", &notes.join("other.md")); // another tracked folder's namespace

        let mut ids: Vec<String> = items_under_dir(&conn, "k1", &notes)
            .unwrap()
            .into_iter()
            .map(|(sid, _, _)| sid)
            .collect();
        ids.sort();
        assert_eq!(
            ids,
            vec![
                "local:k1:f1".to_string(),
                "local:k1:f2".into(),
                "local:k1:f3".into()
            ]
        );

        // The discriminating case for `substr` vs `LIKE`: the metacharacters in the DIRECTORY name. A
        // `LIKE '<root>/q_1/%'` pattern would read `_` as "any character" and drag `qX1` in with it.
        let tricky = root.join("q_1");
        add("local:k1:f6", &tricky.join("z.md"));
        add("local:k1:f7", &root.join("qX1").join("z.md"));
        let ids: Vec<String> = items_under_dir(&conn, "k1", &tricky)
            .unwrap()
            .into_iter()
            .map(|(sid, _, _)| sid)
            .collect();
        assert_eq!(ids, vec!["local:k1:f6".to_string()]);

        // The rows carry the persisted state the reconcile needs, not just an id.
        let (_, external_ref, known) = items_under_dir(&conn, "k1", &tricky)
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(external_ref, tricky.join("z.md").to_string_lossy());
        assert_eq!(known.source_state, "ok");
        assert_eq!(known.content_hash.as_deref(), Some("h0"));
    }

    #[test]
    fn list_subfolders_rejects_parent_dir_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir(root.join("sub")).unwrap();
        // A legit relative level works.
        assert!(list_subfolders(root, "").is_ok());
        assert!(list_subfolders(root, "sub").is_ok());
        // A `..` escape is refused rather than enumerating outside the root.
        assert!(list_subfolders(root, "..").is_err());
        assert!(list_subfolders(root, "../..").is_err());
        assert!(list_subfolders(root, "sub/../..").is_err());
    }

    #[test]
    fn is_excluded_ignores_malformed_parent_dir_entries() {
        // A `..`-bearing exclude must NOT collapse to "Work" and prune a top-level Work folder.
        assert!(!is_excluded(Path::new("Work"), &["../Work".to_string()]));
        // A well-formed exclude still matches (itself and descendants), case/separator-insensitively.
        assert!(is_excluded(Path::new("Archive"), &["archive".to_string()]));
        assert!(is_excluded(
            Path::new("Archive/2020/x"),
            &["Archive/2020".to_string()]
        ));
        assert!(!is_excluded(Path::new("Work"), &["Archive".to_string()]));
    }

    #[test]
    fn a_new_folder_downloads_nothing_until_it_is_told_to_and_an_old_one_goes_on() {
        let store = tempfile::tempdir().unwrap();
        let state = route_state(store.path());
        let conn = state.conn().unwrap();
        let key = add_folder(&conn, Path::new("/invented/new")).unwrap();
        let file = source_id_for(&key, "f1-2");
        assert!(!may_download(&conn, &file).unwrap());

        // Excluding a subfolder and counting what is in the cloud leave the answer as it is.
        set_download(&conn, &key, true).unwrap();
        set_excludes(&conn, &key, &["Private".to_string()]).unwrap();
        let waiting = CloudOnly {
            files: 2,
            bytes: 40,
        };
        set_cloud_only(&conn, &key, waiting).unwrap();
        assert!(may_download(&conn, &file).unwrap());
        let listed = stored_folders(&conn).unwrap().remove(0);
        assert_eq!(
            (listed.exclude, listed.download, listed.cloud_only),
            (vec!["Private".to_string()], Some(true), waiting)
        );
        // Added again, to reconnect it: its answer stands.
        add_folder(&conn, Path::new("/invented/new")).unwrap();
        assert!(may_download(&conn, &file).unwrap());

        // The two shapes from before PM asked.
        for raw in [r#"{"root":"/invented/new","exclude":[]}"#, "/invented/new"] {
            conn.execute(
                "UPDATE connector_sources SET folder_ids = ?2 WHERE id = ?1",
                params![folder_source_id(&key), raw],
            )
            .unwrap();
            assert!(may_download(&conn, &file).unwrap());
            assert_eq!(stored_folders(&conn).unwrap()[0].download, None);
        }

        remove_folder(&conn, &key).unwrap();
        assert!(!may_download(&conn, &file).unwrap());
    }

    #[test]
    fn a_file_in_the_cloud_waits_only_if_pm_lacks_what_it_says_now() {
        let known = |modified_at: &str| KnownItem {
            external_ref: Some("/w/a.md".into()),
            modified_at: Some(modified_at.into()),
            content_hash: None,
            source_state: "ok".into(),
            summary_indexed: true,
        };
        let waits = |known: Option<&KnownItem>| {
            matches!(
                unread_in_cloud(known, Some("2026-12-01T00:00:00.000Z")),
                PresentOutcome::OnlyInCloud
            )
        };
        assert!(waits(None));
        assert!(waits(Some(&known("2026-11-01T00:00:00.000Z"))));
        assert!(!waits(Some(&known("2026-12-01T00:00:00.000Z"))));
    }

    /// A walk lists a file that is only in the cloud, since it is there, and doesn't read it to keep an
    /// adopted document's index.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_walk_never_reads_a_file_that_is_only_in_the_cloud() {
        let name = format!("{}.md", cloud_files::tests::MARK);
        let (_store, state, tracked, path, id, _doc) = filed_file(&name);
        assert!(cloud_files::only_in_cloud(&path));
        let (files, truncated) = walk(tracked.path(), &[]);
        assert_eq!((files.len(), truncated), (1, false));

        let adopted = Adopted {
            document_id: 1,
            from: id,
            source_content_hash: Some(ingest::hex_digest(TEXT.as_bytes())),
            content_hash: String::new(),
        };
        // The same bytes, which it would have gone on to convert had it read them.
        let convert = |_: &Path| -> Result<String> { panic!("read a file in the cloud") };
        keep_unchanged_index(&state, &files[0], &adopted, &convert).unwrap();
    }

    /// Nor to compare it with a document read when its drive had another number. The file here is, and is
    /// recognised by its bytes; the one in the cloud keeps its document where it was.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_file_in_the_cloud_is_not_read_to_recognise_its_drive() {
        let (_store, state, tracked, key) = drive();
        let went_on = |name: &str| {
            let path = tracked.path().join(name);
            std::fs::write(&path, format!("{name}. Invented.")).unwrap();
            let doc = read_on(&state, tracked.path(), &path, "i999");
            continued(&state, &sync_from(&state, &key, false), &path) == Some(doc)
        };
        assert!(went_on("here.md"));
        assert!(!went_on(&format!("{}.md", cloud_files::tests::MARK)));
    }

    #[test]
    fn parse_scope_reads_json_and_legacy_bare_path() {
        // Legacy rows stored a bare path with no exclude concept.
        let legacy = parse_scope("/home/docs");
        assert_eq!(legacy.root, "/home/docs");
        assert!(legacy.exclude.is_empty());
        // The current JSON shape round-trips root + excludes.
        let json = parse_scope(r#"{"root":"/home/docs","exclude":["Archive","Work/tmp"]}"#);
        assert_eq!(json.root, "/home/docs");
        assert_eq!(json.exclude, vec!["Archive".to_string(), "Work/tmp".into()]);
        // A JSON object without the key defaults excludes to empty.
        let no_excl = parse_scope(r#"{"root":"/x"}"#);
        assert_eq!(no_excl.root, "/x");
        assert!(no_excl.exclude.is_empty());
    }

    // --- live-watcher event translation (pure) ---

    use notify::event::{CreateKind, DataChange, MetadataKind, RemoveKind};

    #[test]
    fn classify_maps_create_modify_and_delete_to_a_per_file_change() {
        let p = PathBuf::from("/root/a.md");
        // A create and any modify both re-check the path (Add vs re-embed is the reconcile's call). A
        // create is an ARRIVAL, which matters only if the path turns out to be a directory (#1204).
        assert_eq!(
            classify_event(
                &EventKind::Create(CreateKind::File),
                std::slice::from_ref(&p)
            ),
            vec![FsChange::Arrived(p.clone())]
        );
        assert_eq!(
            classify_event(
                &EventKind::Create(CreateKind::Folder),
                std::slice::from_ref(&p)
            ),
            vec![FsChange::Arrived(p.clone())]
        );
        // Windows reports a directory's last-write time as a bare modify on every change inside it:
        // a plain modify, never an arrival.
        assert_eq!(
            classify_event(
                &EventKind::Modify(ModifyKind::Any),
                std::slice::from_ref(&p)
            ),
            vec![FsChange::Upsert(p.clone())]
        );
        assert_eq!(
            classify_event(
                &EventKind::Modify(ModifyKind::Data(DataChange::Content)),
                std::slice::from_ref(&p)
            ),
            vec![FsChange::Upsert(p.clone())]
        );
        assert_eq!(
            classify_event(
                &EventKind::Modify(ModifyKind::Metadata(MetadataKind::WriteTime)),
                std::slice::from_ref(&p)
            ),
            vec![FsChange::Upsert(p.clone())]
        );
        // A delete → a removal the processor soft-resolves by external ref.
        assert_eq!(
            classify_event(
                &EventKind::Remove(RemoveKind::File),
                std::slice::from_ref(&p)
            ),
            vec![FsChange::Removed(p.clone())]
        );
        // Access events carry no change.
        assert_eq!(
            classify_event(
                &EventKind::Access(notify::event::AccessKind::Read),
                std::slice::from_ref(&p)
            ),
            Vec::<FsChange>::new()
        );
    }

    #[test]
    fn classify_stitches_and_splits_renames() {
        let from = PathBuf::from("/root/old.md");
        let to = PathBuf::from("/root/new.md");
        // The debouncer's paired rename → one Renamed carrying both endpoints, from then to.
        assert_eq!(
            classify_event(
                &EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
                &[from.clone(), to.clone()]
            ),
            vec![FsChange::Renamed {
                from: from.clone(),
                to: to.clone(),
            }]
        );
        // An unpaired half-rename: the From side reads as a removal, the To side as an arrival (a move
        // in from outside the watched tree, on Linux and Windows).
        assert_eq!(
            classify_event(
                &EventKind::Modify(ModifyKind::Name(RenameMode::From)),
                std::slice::from_ref(&from)
            ),
            vec![FsChange::Removed(from)]
        );
        assert_eq!(
            classify_event(
                &EventKind::Modify(ModifyKind::Name(RenameMode::To)),
                std::slice::from_ref(&to)
            ),
            vec![FsChange::Arrived(to.clone())]
        );
        // macOS reports every rename as `Any`; the debouncer passes an unpaired one through as it came.
        assert_eq!(
            classify_event(
                &EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
                std::slice::from_ref(&to)
            ),
            vec![FsChange::Arrived(to)]
        );
    }

    #[test]
    fn walk_enters_dir_applies_the_walks_own_directory_gates() {
        let none: Vec<String> = Vec::new();
        assert!(walk_enters_dir(Path::new("projects"), &none));
        assert!(walk_enters_dir(&Path::new("projects").join("2026"), &none));
        // The tracked folder itself is not below it (an unmounted root is the manager's to handle).
        assert!(!walk_enters_dir(Path::new(""), &none));
        // An ignored name anywhere on the way down, its own included.
        assert!(!walk_enters_dir(Path::new("node_modules"), &none));
        assert!(!walk_enters_dir(
            &Path::new("app").join(".git").join("objects"),
            &none
        ));
        assert!(!walk_enters_dir(&Path::new("notes").join(".drafts"), &none));
        // An excluded subtree, at any depth beneath it; a name that only starts the same is not in it.
        let ex = vec!["archive".to_string()];
        assert!(!walk_enters_dir(Path::new("archive"), &ex));
        assert!(!walk_enters_dir(&Path::new("archive").join("2019"), &ex));
        assert!(walk_enters_dir(Path::new("archived"), &ex));
        // The depth cap: `walk_into` reads a directory only above MAX_WALK_DEPTH.
        let deep = |n: usize| (0..n).map(|i| format!("d{i}")).collect::<PathBuf>();
        assert!(walk_enters_dir(&deep(MAX_WALK_DEPTH - 1), &none));
        assert!(!walk_enters_dir(&deep(MAX_WALK_DEPTH), &none));
    }

    #[test]
    fn a_directory_that_arrives_holding_files_owes_its_folder_a_walk() {
        // #1204: a folder moved into a tracked one on the same disk raises ONE event, for the folder,
        // and none for the files it brings, so nothing indexed them until the 15-minute poll.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("watched");
        let other = dir.path().join("also-watched");
        let with_file = |d: &Path| {
            std::fs::create_dir_all(d).unwrap();
            std::fs::write(d.join("one.md"), "x").unwrap();
        };
        let moved = root.join("moving-folder");
        with_file(&moved);
        with_file(&root.join("node_modules").join("pkg"));
        with_file(&root.join("skipped"));
        with_file(&dir.path().join("loose"));
        std::fs::create_dir_all(root.join("empty")).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let roots = vec![
            LocalRoot {
                key: "w".into(),
                root: root.clone(),
                exclude: vec!["skipped".into()],
            },
            LocalRoot {
                key: "o".into(),
                root: other.clone(),
                exclude: Vec::new(),
            },
        ];
        let arrived = |p: PathBuf| dir_arrival(&FsChange::Arrived(p), &roots);
        // What the processor does with one debounced event: classify it, then ask each change.
        let owed_by = |kind: EventKind, p: &PathBuf| -> Vec<String> {
            classify_event(&kind, std::slice::from_ref(p))
                .iter()
                .filter_map(|c| dir_arrival(c, &roots))
                .collect()
        };

        // The event `mv` raises on Linux for a folder moved in from outside: an unpaired rename-to.
        assert_eq!(
            owed_by(EventKind::Modify(ModifyKind::Name(RenameMode::To)), &moved),
            vec!["w".to_string()]
        );
        // Windows' bare modify on the same directory owes nothing.
        assert!(owed_by(EventKind::Modify(ModifyKind::Any), &moved).is_empty());
        // Moved or copied in, holding a file: the folder's reconcile is owed.
        assert_eq!(arrived(moved.clone()), Some("w".to_string()));
        // The same directory merely modified (Windows' last-write noise) is not an arrival.
        assert_eq!(dir_arrival(&FsChange::Upsert(moved.clone()), &roots), None);
        // Renamed in from ANOTHER tracked folder is one; within this folder it is `rename_local_dir`'s
        // repoint, and nothing new arrived.
        let renamed = |from: PathBuf| {
            dir_arrival(
                &FsChange::Renamed {
                    from,
                    to: moved.clone(),
                },
                &roots,
            )
        };
        assert_eq!(renamed(other.join("moving-folder")), Some("w".to_string()));
        assert_eq!(renamed(root.join("old-name")), None);
        // Nothing for an empty folder, a file, a folder the walk skips, a path already gone again,
        // one outside every tracked folder, or the tracked folder itself.
        assert_eq!(arrived(root.join("empty")), None);
        assert_eq!(arrived(moved.join("one.md")), None);
        assert_eq!(arrived(root.join("node_modules")), None);
        assert_eq!(arrived(root.join("skipped")), None);
        assert_eq!(arrived(root.join("gone")), None);
        assert_eq!(arrived(dir.path().join("loose")), None);
        assert_eq!(arrived(root.clone()), None);
    }

    #[test]
    fn a_folder_renamed_into_view_inside_its_tracked_folder_owes_a_walk() {
        // From a subfolder the walk never enters to one it does, in the same tracked folder:
        // `rename_local_dir` finds nothing under `from` to repoint, so only a walk indexes the files.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("watched");
        let project = root.join("ProjectX");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(project.join("plan.md"), "x").unwrap();
        let roots = vec![LocalRoot {
            key: "w".into(),
            root: root.clone(),
            exclude: vec!["Archive".into()],
        }];
        let renamed_from = |from: PathBuf| {
            dir_arrival(
                &FsChange::Renamed {
                    from,
                    to: project.clone(),
                },
                &roots,
            )
        };
        // `mv Archive/ProjectX ProjectX` with Archive excluded.
        assert_eq!(
            renamed_from(root.join("Archive").join("ProjectX")),
            Some("w".to_string())
        );
        // `mv .drafts ProjectX`, and an ignored name.
        assert_eq!(renamed_from(root.join(".drafts")), Some("w".to_string()));
        assert_eq!(
            renamed_from(root.join("node_modules").join("ProjectX")),
            Some("w".to_string())
        );
        // Below the depth cap.
        let deep: PathBuf = (0..MAX_WALK_DEPTH).map(|i| format!("d{i}")).collect();
        assert_eq!(renamed_from(root.join(deep)), Some("w".to_string()));
        // From a folder the walk did enter: the repoint covers it.
        assert_eq!(renamed_from(root.join("Old name")), None);
    }

    #[test]
    fn a_folder_holding_only_dot_entries_owes_no_walk() {
        // `.DS_Store` or a `.git` folder is nothing the walk would index, so it is no reason to run one.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("watched");
        let finder = root.join("from-a-mac");
        let repo = root.join("a-checkout");
        std::fs::create_dir_all(&finder).unwrap();
        std::fs::write(finder.join(".DS_Store"), "x").unwrap();
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::write(repo.join(".git").join("HEAD"), "x").unwrap();
        let roots = vec![LocalRoot {
            key: "w".into(),
            root: root.clone(),
            exclude: Vec::new(),
        }];
        let arrived = |p: &PathBuf| dir_arrival(&FsChange::Arrived(p.clone()), &roots);
        assert_eq!(arrived(&finder), None);
        assert_eq!(arrived(&repo), None);
        // One real file beside them and it does.
        std::fs::write(repo.join("README.md"), "x").unwrap();
        assert_eq!(arrived(&repo), Some("w".to_string()));
    }

    /// Folders owing an arrival walk, each since `since`.
    fn owed(keys: &[&str], since: Instant) -> std::collections::BTreeMap<String, Instant> {
        keys.iter().map(|k| (k.to_string(), since)).collect()
    }

    #[test]
    fn an_arrival_walk_waits_for_the_watcher_to_go_quiet() {
        let t0 = Instant::now();
        let secs = Duration::from_secs;
        let none = HashMap::new();
        let quiet = secs(ARRIVAL_QUIET_SECS);

        // Nothing owed: wait for the next batch, however long.
        assert_eq!(
            arrival_walks_due(&owed(&[], t0), t0, &none, false, t0),
            (Vec::new(), None)
        );
        // A first arrival runs once the watcher has been quiet for the quiet period, not before, so a
        // copy still landing is not walked half-written.
        assert_eq!(
            arrival_walks_due(&owed(&["w"], t0), t0, &none, false, t0),
            (Vec::new(), Some(quiet))
        );
        assert_eq!(
            arrival_walks_due(&owed(&["w"], t0), t0, &none, false, t0 + quiet),
            (vec!["w".to_string()], None)
        );
        // A batch landing later pushes it back: the walk starts after the LAST of a burst.
        assert_eq!(
            arrival_walks_due(&owed(&["w"], t0), t0 + secs(3), &none, false, t0 + quiet),
            (Vec::new(), Some(secs(3)))
        );
    }

    #[test]
    fn a_second_arrival_walk_trails_the_floor_and_is_never_dropped() {
        let t0 = Instant::now();
        let secs = Duration::from_secs;
        let quiet = secs(ARRIVAL_QUIET_SECS);
        let floor = secs(LOCAL_HEAL_MIN_GAP_SECS);

        // A second arrival inside the floor waits for the floor to end, and then runs: trailing, not
        // dropped, and never a second walk straight after the first.
        let walked: HashMap<String, Instant> = [("w".to_string(), t0)].into();
        let later_batch = t0 + secs(20);
        let just_w = owed(&["w"], later_batch);
        assert_eq!(
            arrival_walks_due(&just_w, later_batch, &walked, false, later_batch + quiet),
            (Vec::new(), Some(floor - secs(20) - quiet))
        );
        assert_eq!(
            arrival_walks_due(&just_w, later_batch, &walked, false, t0 + floor),
            (vec!["w".to_string()], None)
        );

        // Two folders: the one that may run does, and the wait is what the other has left.
        assert_eq!(
            arrival_walks_due(&owed(&["o", "w"], t0), t0, &walked, false, t0 + quiet),
            (vec!["o".to_string()], Some(floor - quiet))
        );
    }

    #[test]
    fn an_arrival_whose_path_is_gone_is_followed_as_a_removal() {
        // macOS reports every rename as `Any`; a file or folder moved out of the tracked folder (or to
        // the Trash from Finder) arrives unpaired with its OLD path, and was dropped as a vanished
        // arrival, so nothing was soft-deleted until the next walk.
        let dir = tempfile::tempdir().unwrap();
        let here = dir.path().join("kept.md");
        std::fs::write(&here, "x").unwrap();
        let folder = dir.path().join("kept-folder");
        std::fs::create_dir_all(&folder).unwrap();
        let gone = dir.path().join("moved-to-the-trash.md");
        let gone_folder = dir.path().join("moved-out-folder");
        // What the processor does with one debounced event: classify, then route.
        let routed = |kind: EventKind, p: &PathBuf| -> Vec<FsChange> {
            classify_event(&kind, std::slice::from_ref(p))
                .into_iter()
                .map(gone_arrival_is_a_removal)
                .collect()
        };
        let any_rename = || EventKind::Modify(ModifyKind::Name(RenameMode::Any));
        assert_eq!(
            routed(any_rename(), &gone),
            vec![FsChange::Removed(gone.clone())]
        );
        assert_eq!(
            routed(any_rename(), &gone_folder),
            vec![FsChange::Removed(gone_folder.clone())]
        );
        // A path that is still there is a real arrival, file or folder.
        assert_eq!(
            routed(any_rename(), &here),
            vec![FsChange::Arrived(here.clone())]
        );
        assert_eq!(
            routed(EventKind::Create(CreateKind::Folder), &folder),
            vec![FsChange::Arrived(folder.clone())]
        );
        // Only an arrival is rerouted: a plain modify of a gone path stays as it was.
        assert_eq!(
            gone_arrival_is_a_removal(FsChange::Upsert(gone.clone())),
            FsChange::Upsert(gone.clone())
        );
    }

    #[test]
    fn a_busy_watcher_delays_an_arrival_walk_by_a_minute_at_most() {
        // A download, a log or a build in another tracked folder keeps batches coming under the quiet
        // period apart; the walk a moved-in folder owes must not wait for all of it to stop.
        let t0 = Instant::now();
        let secs = Duration::from_secs;
        let floor = secs(LOCAL_HEAL_MIN_GAP_SECS);
        // When the walk first comes due under a batch every second for two minutes, the folder having
        // become owed at `since` and its last arrival walk (if any) having started at `walked`.
        let first_due = |since: Instant, walked: &HashMap<String, Instant>| {
            (0..=120u64).find(|s| {
                let now = since + secs(*s);
                let (due, _) = arrival_walks_due(&owed(&["w"], since), now, walked, false, now);
                due == vec!["w".to_string()]
            })
        };
        assert_eq!(
            first_due(t0, &HashMap::new()),
            Some(LOCAL_HEAL_MIN_GAP_SECS)
        );
        // A folder walked ten seconds before this arrival: still a minute after the arrival, no later.
        let walked: HashMap<String, Instant> = [("w".to_string(), t0)].into();
        assert_eq!(
            first_due(t0 + secs(10), &walked),
            Some(LOCAL_HEAL_MIN_GAP_SECS)
        );
        // And the wait it reports while busy is what is left of that minute, not another quiet spell.
        let since = t0;
        let now = since + secs(59);
        assert_eq!(
            arrival_walks_due(&owed(&["w"], since), now, &HashMap::new(), false, now),
            (Vec::new(), Some(floor - secs(59)))
        );
    }

    #[test]
    fn no_arrival_walk_starts_during_a_rebuild_and_none_is_dropped() {
        // `sync_local_folder` refuses during a Rebuild; the arrival walk holds back too, however
        // overdue, and asks again after a quiet spell (the caller keeps it owed meanwhile).
        let t0 = Instant::now();
        let quiet = Duration::from_secs(ARRIVAL_QUIET_SECS);
        let floor = Duration::from_secs(LOCAL_HEAL_MIN_GAP_SECS);
        assert_eq!(
            arrival_walks_due(&owed(&["w"], t0), t0, &HashMap::new(), true, t0 + floor),
            (Vec::new(), Some(quiet))
        );
    }

    #[test]
    fn a_new_file_another_reconcile_ingested_meanwhile_counts_as_indexed() {
        // The walk and the watcher can reach one new file together; the loser of the insert stands
        // down instead of aborting its pass, once this says the other committed it.
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        assert!(!indexed_meanwhile(&conn, "local:k:f1").unwrap());

        // The winner has committed its row but not yet recorded its location (two steps in
        // `register_pointer`): already indexed.
        conn.execute(
            "INSERT INTO documents(source_type, source_id, title, project, tags, reviewed, \
                 vault_path, content_hash) \
             VALUES ('index_only', 'local:k:f1', 'a.md', 'Unsorted', '[]', 0, 'idx://local:k:f1', 'h1')",
            [],
        )
        .unwrap();
        assert!(indexed_meanwhile(&conn, "local:k:f1").unwrap());

        // A location folded onto another document is a home for the file too.
        let other = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO document_locations(document_id, source_id, source_state) \
             VALUES (?1, 'local:k:f2', 'ok')",
            params![other],
        )
        .unwrap();
        assert!(indexed_meanwhile(&conn, "local:k:f2").unwrap());
        assert!(!indexed_meanwhile(&conn, "local:k:f3").unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_directory_never_owes_a_walk() {
        // The walk never follows a directory symlink below the root, so one arriving is no reason to
        // run it. Unix-only: creating a symlink on Windows needs a privilege CI does not have.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("watched");
        let target = dir.path().join("target-folder");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("one.md"), "x").unwrap();
        std::os::unix::fs::symlink(&target, root.join("link")).unwrap();
        let roots = vec![LocalRoot {
            key: "w".into(),
            root: root.clone(),
            exclude: Vec::new(),
        }];
        assert_eq!(
            dir_arrival(&FsChange::Arrived(root.join("link")), &roots),
            None
        );
    }

    #[test]
    fn folder_of_picks_the_innermost_tracked_root() {
        let mk = |key: &str, root: &str| LocalRoot {
            key: key.to_string(),
            root: PathBuf::from(root),
            exclude: Vec::new(),
        };
        let roots = vec![mk("outer", "/home/docs"), mk("inner", "/home/docs/work")];
        // A file under the nested root belongs to the nested folder (longest prefix wins).
        assert_eq!(
            folder_of(Path::new("/home/docs/work/plan.md"), &roots)
                .unwrap()
                .key,
            "inner"
        );
        // A file only under the outer root belongs to it.
        assert_eq!(
            folder_of(Path::new("/home/docs/notes.md"), &roots)
                .unwrap()
                .key,
            "outer"
        );
        // A path under no tracked root → no folder.
        assert!(folder_of(Path::new("/tmp/x.md"), &roots).is_none());
    }

    #[test]
    fn diff_watch_set_starts_stops_and_flags_unmounts() {
        let mut watched = HashMap::new();
        watched.insert("keep".to_string(), PathBuf::from("/a"));
        watched.insert("removed".to_string(), PathBuf::from("/b"));
        watched.insert("unmounted".to_string(), PathBuf::from("/c"));
        let registry = vec![
            WatchTarget {
                key: "keep".into(),
                root: "/a".into(),
                present: true,
            },
            // "removed" is absent from the registry (the user dropped it).
            WatchTarget {
                key: "unmounted".into(),
                root: "/c".into(),
                present: false, // still tracked, but its drive vanished under us
            },
            WatchTarget {
                key: "fresh".into(),
                root: "/d".into(),
                present: true, // newly added, not yet watched
            },
        ];
        let diff = diff_watch_set(&watched, &registry);
        assert_eq!(
            diff.to_watch,
            vec![WatchTarget {
                key: "fresh".into(),
                root: "/d".into(),
                present: true
            }],
            "a present, un-watched folder is started"
        );
        let mut unwatch = diff.to_unwatch.clone();
        unwatch.sort();
        assert_eq!(
            unwatch,
            vec![PathBuf::from("/b"), PathBuf::from("/c")],
            "the removed folder and the vanished-root folder are both stopped"
        );
        assert_eq!(
            diff.gone_absent,
            vec!["unmounted".to_string()],
            "only the still-registered vanished root is flagged for unreachable"
        );
    }

    #[test]
    fn backoff_lets_the_first_attempt_through_then_holds_it_off() {
        assert!(
            backoff_elapsed(None, LOCAL_WATCH_RETRY_SECS),
            "a root that has never failed is watched immediately"
        );
        assert!(
            !backoff_elapsed(Some(Duration::from_secs(0)), LOCAL_WATCH_RETRY_SECS),
            "the tick right after a failure does not retry — this is the sync storm"
        );
        assert!(
            !backoff_elapsed(
                Some(Duration::from_secs(LOCAL_WATCH_RETRY_SECS - 1)),
                LOCAL_WATCH_RETRY_SECS
            ),
            "still held off one second short of the window"
        );
        assert!(
            backoff_elapsed(
                Some(Duration::from_secs(LOCAL_WATCH_RETRY_SECS)),
                LOCAL_WATCH_RETRY_SECS
            ),
            "retried once the window has fully elapsed"
        );
    }

    #[test]
    fn backoff_window_is_long_enough_to_break_the_tick_loop() {
        // The storm exists because the manager re-proposes a failed root every tick. Whatever the
        // window is, it has to be longer than a tick or the penalty changes nothing.
        const {
            assert!(
                LOCAL_WATCH_RETRY_SECS > LOCAL_WATCH_TICK_SECS,
                "a retry window inside one tick is no backoff at all"
            );
        }
        assert!(
            !backoff_elapsed(
                Some(Duration::from_secs(LOCAL_WATCH_TICK_SECS)),
                LOCAL_WATCH_RETRY_SECS
            ),
            "one tick after the failure the root is still skipped"
        );
        // The self-heal sweep walks every tracked folder, so its floor must clear the debouncer's
        // own cadence (tick_rate defaults to timeout/4) by a wide margin.
        const {
            assert!(
                LOCAL_HEAL_MIN_GAP_SECS > LOCAL_WATCH_DEBOUNCE_SECS,
                "a heal floor inside the debounce window would not damp an error burst"
            );
        }
    }

    #[test]
    fn a_batch_flagged_for_a_rescan_heals_like_a_watcher_error() {
        let ev = |e: notify::Event| {
            notify_debouncer_full::DebouncedEvent::new(e, std::time::Instant::now())
        };
        let edit =
            || ev(notify::Event::new(EventKind::Modify(ModifyKind::Any)).add_path("a".into()));
        // notify 9 reports a lost-events overflow as an event with the rescan flag and no path.
        let lost =
            || ev(notify::Event::new(EventKind::Other).set_flag(notify::event::Flag::Rescan));
        assert!(!batch_needs_heal(&Ok(vec![edit()])));
        assert!(!batch_needs_heal(&Ok(vec![])));
        assert!(batch_needs_heal(&Ok(vec![lost()])));
        assert!(batch_needs_heal(&Ok(vec![edit(), lost()])));
        assert!(batch_needs_heal(&Err(vec![notify::Error::generic(
            "overflow"
        )])));
    }

    // --- path continuity (#1211) ---------------------------------------------------------------

    fn holder(source_id: &str, path: &Path, state: &str, document_id: i64) -> PathHolder {
        PathHolder {
            source_id: source_id.to_string(),
            external_ref: path.to_string_lossy().to_string(),
            source_state: state.to_string(),
            document_id,
            anchor: true,
        }
    }

    /// Keep a file's inode allocated while the test runs. ext4 hands the next new file the inode the
    /// last one freed, so a file replaced and then a temp file written could share an id and the walk
    /// would read the replaced file as still present.
    fn hold(path: &Path) -> Option<std::fs::File> {
        // NTFS does not hand a freed file id straight back, and Windows refuses to rename over an
        // open file, so only Unix holds.
        cfg!(unix).then(|| std::fs::File::open(path).unwrap())
    }

    fn known_at(path: &Path, state: &str) -> KnownItem {
        KnownItem {
            external_ref: Some(path.to_string_lossy().to_string()),
            modified_at: None,
            content_hash: None,
            source_state: state.to_string(),
            summary_indexed: false,
        }
    }

    /// The id the walk gives the file at `path` now: the real OS id, as both routes see it.
    fn id_at(root: &Path, path: &Path) -> String {
        walk(root, &[])
            .0
            .into_iter()
            .find(|f| f.abs_path == path)
            .map(|f| f.source_id)
            .expect("the walk lists the file")
    }

    /// Save by replace: write a temp file beside `path` and rename it over, as an editor does.
    fn save_by_replace(path: &Path, temp_name: &str, text: &str) {
        let temp = path.with_file_name(temp_name);
        std::fs::write(&temp, text).unwrap();
        std::fs::rename(&temp, path).unwrap();
    }

    /// A tracked folder with one filed document per name, known and stored at its path, as the walk's
    /// pre-pass would load them: returns the root, the known set and the holders.
    fn tracked(
        names: &[&str],
        state: &str,
    ) -> (
        tempfile::TempDir,
        HashMap<String, KnownItem>,
        Vec<PathHolder>,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let (mut known, mut holders) = (HashMap::new(), Vec::new());
        for (i, name) in names.iter().enumerate() {
            let path = dir.path().join(name);
            std::fs::write(&path, format!("{name}: the first draft. Invented.\n")).unwrap();
            let id = id_at(dir.path(), &path);
            known.insert(id.clone(), known_at(&path, state));
            holders.push(holder(&id, &path, state, i as i64 + 1));
        }
        (dir, known, holders)
    }

    #[test]
    fn a_file_saved_by_replacing_it_continues_its_document_on_the_walk() {
        // The survey's first two rows and the same text saved again, read by the walk (a file replaced
        // while PM was closed takes exactly this route): a temp file with a visible name and new text,
        // one with a hidden name, and one with the same text. Each replacement is a new OS id at the
        // stored path, and the old id is gone, so each document moves onto the new id instead of a
        // second one appearing.
        let (dir, known, holders) = tracked(&["notes.txt", "notes2.txt", "same.txt"], "ok");
        let root = dir.path();
        let old: Vec<String> = ["notes.txt", "notes2.txt", "same.txt"]
            .iter()
            .map(|n| id_at(root, &root.join(n)))
            .collect();
        let _held: Vec<_> = ["notes.txt", "notes2.txt", "same.txt"]
            .iter()
            .map(|n| hold(&root.join(n)))
            .collect();
        save_by_replace(
            &root.join("notes.txt"),
            "notes.txt.tmp-1",
            "Revised. Invented.\n",
        );
        save_by_replace(
            &root.join("notes2.txt"),
            ".notes2.txt.swp",
            "Revised. Invented.\n",
        );
        save_by_replace(
            &root.join("same.txt"),
            "same.txt.tmp-9",
            "same.txt: the first draft. Invented.\n",
        );
        let (files, truncated) = walk(root, &[]);
        assert!(!truncated);
        let mut planned = plan_adoptions(&files, &known, &holders, |_, _| true);
        planned.sort();
        let mut expected: Vec<(String, String)> = ["notes.txt", "notes2.txt", "same.txt"]
            .iter()
            .zip(&old)
            .map(|(n, o)| (o.clone(), id_at(root, &root.join(n))))
            .collect();
        expected.sort();
        assert_eq!(planned, expected);
        assert!(
            planned.iter().all(|(o, n)| o != n),
            "each replacement really has a new id"
        );
    }

    #[test]
    fn a_backup_then_write_save_continues_a_missing_document() {
        // The fourth save style: the original is renamed aside to a name PM does not index, then the
        // new file is written. The watcher marks the document missing first; it is adopted anyway
        // (Bobby, 2026-12-10).
        let (dir, known, holders) = tracked(&["plan.md"], "source_missing");
        let root = dir.path();
        let (plan, old) = (root.join("plan.md"), id_at(root, &root.join("plan.md")));
        std::fs::rename(&plan, root.join("plan.md~")).unwrap();
        std::fs::write(&plan, "# Plan, revised. Invented.\n").unwrap();
        let files = walk(root, &[]).0;
        assert_eq!(
            plan_adoptions(&files, &known, &holders, |_, _| true),
            vec![(old, id_at(root, &plan))]
        );
    }

    #[test]
    fn a_second_file_holding_the_old_id_keeps_its_own_document() {
        // The old id still in the folder means the newcomer is a second file, not a replacement:
        // a backup kept under a name PM indexes (also what the watcher sees when it reports the new
        // file before the old one is gone), and a hard link.
        let (dir, known, holders) = tracked(&["plan.md", "report.md"], "ok");
        let root = dir.path();
        std::fs::rename(root.join("plan.md"), root.join("plan (backup).md")).unwrap();
        std::fs::write(root.join("plan.md"), "Plan, revised. Invented.\n").unwrap();
        std::fs::hard_link(root.join("report.md"), root.join("report-link.md")).unwrap();
        save_by_replace(
            &root.join("report.md"),
            "report.md.tmp",
            "Revised. Invented.\n",
        );
        let files = walk(root, &[]).0;
        assert_eq!(
            plan_adoptions(&files, &known, &holders, |_, _| true),
            vec![]
        );

        // Once the backup is gone (PM closed meanwhile), the walk adopts after all.
        std::fs::remove_file(root.join("plan (backup).md")).unwrap();
        let files = walk(root, &[]).0;
        assert_eq!(
            plan_adoptions(&files, &known, &holders, |_, _| true)
                .into_iter()
                .map(|(o, _)| o)
                .collect::<Vec<_>>(),
            vec![holders[0].source_id.clone()]
        );
    }

    #[test]
    fn a_hard_linked_file_stays_at_its_documents_path() {
        // One file at two names (#1212): listed twice, each pass moved the document to the other
        // name and back. The second name sorts first, so path order alone would not keep it.
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let root = tracked.path();
        let folder = folder_at(root);
        let key = track(&state, root);
        let link = path.with_file_name("a-second-name.txt");
        std::fs::hard_link(&path, &link).unwrap();
        for _ in 0..2 {
            let w = gather_folder(&state, &key, &walk)
                .unwrap()
                .expect("tracked");
            assert_eq!(w.files.len(), 1, "{:?}", w.files);
            assert_eq!((&w.files[0].abs_path, &w.files[0].source_id), (&path, &old));
            assert_eq!(w.plan, WalkPlan::default(), "nothing is swept");
        }
        assert_eq!((id_of(&state, doc), documents(&state)), (old.clone(), 1));

        // The watcher, told about the second name, stays with the first too.
        let known = {
            let conn = state.conn().unwrap();
            known_item(&conn, &old).unwrap().unwrap()
        };
        let seen = arriving(&folder, &link);
        assert_eq!(at_stored_path(seen.clone(), &known, &folder).abs_path, path);

        // Once the first name has gone it is a rename like any other.
        std::fs::remove_file(&path).unwrap();
        assert_eq!(at_stored_path(seen, &known, &folder).abs_path, link);
        let w = gather_folder(&state, &key, &walk)
            .unwrap()
            .expect("tracked");
        assert_eq!(w.files.len(), 1);
        assert_eq!(w.files[0].abs_path, link);

        // A file PM has never seen, under two names, is one file: the first name in path order.
        std::fs::write(root.join("new-b.txt"), "New. Invented.\n").unwrap();
        std::fs::hard_link(root.join("new-b.txt"), root.join("new-a.txt")).unwrap();
        let w = gather_folder(&state, &key, &walk)
            .unwrap()
            .expect("tracked");
        let names: Vec<_> = w.files.iter().map(|f| f.rel_path.as_str()).collect();
        assert_eq!(names.len(), 2, "{names:?}");
        assert!(names.contains(&"new-a.txt"), "{names:?}");
    }

    #[test]
    fn a_file_moved_between_two_tracked_folders_is_a_new_file_and_a_missing_one() {
        // Nothing carries a document across (#1212 item 3): each folder's ids are its own.
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let other = tempfile::tempdir().unwrap();
        let from = track(&state, tracked.path());
        let to = track(&state, other.path());
        std::fs::rename(&path, other.path().join("notes.txt")).unwrap();

        let arrived = gather_folder(&state, &to, &walk).unwrap().expect("tracked");
        assert!(arrived.adopted.is_empty() && arrived.known.is_empty());
        assert_eq!(arrived.files.len(), 1);
        assert_ne!(arrived.files[0].source_id, old);

        let left = gather_folder(&state, &from, &walk)
            .unwrap()
            .expect("tracked");
        assert_eq!(left.plan.sweep, std::slice::from_ref(&old));
        assert_eq!(id_of(&state, doc), old);
    }

    #[test]
    fn two_files_swapped_by_renames_each_keep_their_document() {
        // Swapped through a name PM does not index. Both ids are known, so path continuity never
        // asks: each document follows its own file, at the end and at the step in between (where
        // `a.md` holds b's file while a's sits under the hidden name).
        let (dir, known, holders) = tracked(&["a.md", "b.md"], "ok");
        let root = dir.path();
        std::fs::rename(root.join("a.md"), root.join("swap.tmp")).unwrap();
        std::fs::rename(root.join("b.md"), root.join("a.md")).unwrap();
        assert_eq!(
            plan_adoptions(&walk(root, &[]).0, &known, &holders, |_, _| true),
            vec![]
        );
        std::fs::rename(root.join("swap.tmp"), root.join("b.md")).unwrap();
        assert_eq!(
            plan_adoptions(&walk(root, &[]).0, &known, &holders, |_, _| true),
            vec![]
        );
    }

    #[test]
    fn a_temp_file_pm_had_indexed_keeps_following_its_own_file() {
        // A temp file with a visible, supported name, indexed under that name before it was renamed
        // over the original: two known ids end at one path. The known one follows its file (as in a
        // swap or a deliberate rename over another file, which nothing tells apart from this), so it
        // is not an adoption; the original goes missing at the next walk. Deleting the temp file's
        // document and pressing Sync now then lets the original adopt the file.
        let (dir, mut known, holders) = tracked(&["notes.md"], "ok");
        let root = dir.path();
        let temp = root.join("notes.tmp.md");
        std::fs::write(&temp, "Revised. Invented.\n").unwrap();
        let temp_id = id_at(root, &temp);
        known.insert(temp_id.clone(), known_at(&temp, "ok"));
        std::fs::rename(&temp, root.join("notes.md")).unwrap();
        let files = walk(root, &[]).0;
        assert_eq!(
            plan_adoptions(&files, &known, &holders, |_, _| true),
            vec![]
        );

        known.remove(&temp_id);
        assert_eq!(
            plan_adoptions(&files, &known, &holders, |_, _| true),
            vec![(holders[0].source_id.clone(), temp_id)]
        );
    }

    #[test]
    fn a_file_moved_into_a_subfolder_the_walk_skips_is_gone_from_the_folder() {
        // Presence goes by the walk's gates: the original moved into an excluded subfolder is out of
        // the folder as PM sees it, so a new file at its old path continues its document, as it would
        // had the original been deleted. The same move into a subfolder the walk lists is a rename,
        // and the newcomer is a second file.
        let (dir, known, holders) = tracked(&["plan.md"], "ok");
        let root = dir.path();
        let plan = root.join("plan.md");
        let old = id_at(root, &plan);
        for sub in ["drafts", "kept"] {
            std::fs::create_dir(root.join(sub)).unwrap();
        }
        std::fs::rename(&plan, root.join("drafts").join("plan.md")).unwrap();
        std::fs::write(&plan, "Plan, the new one. Invented.\n").unwrap();
        let files = walk(root, &["drafts".to_string()]).0;
        assert_eq!(
            plan_adoptions(&files, &known, &holders, |_, _| true),
            vec![(old, id_at(root, &plan))]
        );
        std::fs::rename(
            root.join("drafts").join("plan.md"),
            root.join("kept").join("plan.md"),
        )
        .unwrap();
        let files = walk(root, &["drafts".to_string()]).0;
        assert_eq!(
            plan_adoptions(&files, &known, &holders, |_, _| true),
            vec![]
        );
    }

    #[test]
    fn a_volume_back_under_a_new_device_number_keeps_every_document() {
        // The file id carries the device number, so a volume mounted again under another one gives
        // every file a new id at its old path (#1212's first item). Each old id is gone, so each
        // document adopts its file and keeps its filing.
        let paths = ["a.md", "b.md"].map(|n| Path::new("vol").join(n));
        let holders = vec![
            holder("local:k:fi39-10", &paths[0], "unreachable", 1),
            holder("local:k:fi39-11", &paths[1], "unreachable", 2),
        ];
        let known: HashMap<String, KnownItem> = holders
            .iter()
            .map(|h| {
                (
                    h.source_id.clone(),
                    known_at(Path::new(&h.external_ref), "unreachable"),
                )
            })
            .collect();
        let files: Vec<LocalFile> = [("fi3a-10", &paths[0]), ("fi3a-11", &paths[1])]
            .iter()
            .map(|(id, p)| LocalFile {
                source_id: format!("local:k:{id}"),
                abs_path: p.to_path_buf(),
                rel_path: p.to_string_lossy().to_string(),
                size: 1,
            })
            .collect();
        let mut planned = plan_adoptions(&files, &known, &holders, |_, _| true);
        planned.sort();
        assert_eq!(
            planned,
            vec![
                ("local:k:fi39-10".to_string(), "local:k:fi3a-10".to_string()),
                ("local:k:fi39-11".to_string(), "local:k:fi3a-11".to_string()),
            ]
        );
        // A volume with no stable id keys by path, so a replaced file keeps its id: known, unchanged.
        let by_path = vec![LocalFile {
            source_id: "local:k:pabc".into(),
            abs_path: paths[0].clone(),
            rel_path: "a.md".into(),
            size: 1,
        }];
        let known: HashMap<String, KnownItem> =
            [("local:k:pabc".to_string(), known_at(&paths[0], "ok"))].into();
        let holders = vec![holder("local:k:pabc", &paths[0], "ok", 1)];
        assert_eq!(
            plan_adoptions(&by_path, &known, &holders, |_, _| true),
            vec![]
        );
    }

    #[test]
    fn the_live_holder_continues_before_a_missing_one_then_the_older_row() {
        let p = Path::new("w").join("notes.txt");
        let absent = |_: &str| false;
        // A pair a build without this left behind: the live document continues, so its next save
        // does not flip the pair (the person repairs it: delete the newer one, Sync now).
        let pair = [
            holder("local:k:a", &p, "source_missing", 1),
            holder("local:k:b", &p, "ok", 2),
        ];
        assert_eq!(successor(&pair, absent).unwrap().source_id, "local:k:b");
        let both_missing = [
            holder("local:k:b", &p, "source_missing", 7),
            holder("local:k:a", &p, "source_missing", 3),
        ];
        assert_eq!(successor(&both_missing, absent).unwrap().document_id, 3);
        assert_eq!(
            successor(&[holder("local:k:a", &p, "unreachable", 4)], absent)
                .unwrap()
                .document_id,
            4
        );
        // Present anywhere in the folder: no successor.
        assert_eq!(successor(&pair, |_| true), None);
        assert_eq!(successor(&[], absent), None);
    }

    #[test]
    fn a_removal_reported_after_the_adoption_spares_the_adopted_document() {
        // The backup-then-write save, with the new file handed over first: the document already
        // holds the new id when the old path's removal arrives, and that removal is about the file
        // that left. Everything else stored at the path is marked missing (two can share it).
        let p = Path::new("w").join("plan.md");
        let held = [
            holder("local:k:new", &p, "ok", 1),
            holder("local:k:old-pair", &p, "ok", 2),
        ];
        let targets = |live| {
            removal_targets(&held, live)
                .map(|h| h.source_id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(targets(Some("local:k:new")), vec!["local:k:old-pair"]);
        assert_eq!(targets(None), vec!["local:k:new", "local:k:old-pair"]);
        assert_eq!(targets(Some("local:k:other")).len(), 2);
    }

    const STORE_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const TEXT: &str = "Birchfield allotment notes. Plot 12 needs mulch. Invented.";

    /// A filed local document as `register_pointer` leaves it: anchor id, `idx://` path, a content
    /// hash salted with the id, one chunk, a project, a label, reviewed, and its location.
    fn filed(conn: &Connection, source_id: &str, path: &Path) -> i64 {
        conn.execute(
            "INSERT INTO documents(source_type, source_id, title, project, tags, reviewed, \
                 vault_path, content_hash, external_ref, source_state) \
             VALUES ('index_only', ?1, 'notes.txt', 'Birchfield', '[\"garden\"]', 1, \
                 'idx://' || ?1, ?2, ?3, 'ok')",
            params![
                source_id,
                index_only::pointer_content_hash(source_id, TEXT),
                path.to_string_lossy()
            ],
        )
        .unwrap();
        let id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chunks(document_id, ordinal, content, char_count) VALUES (?1, 0, 'x', 1)",
            params![id],
        )
        .unwrap();
        crate::tags::set_document_group_tags(conn, id, &["garden".to_string()]).unwrap();
        crate::locations::record(
            conn,
            id,
            &crate::locations::Location {
                source_id: source_id.to_string(),
                state: index_only::SourceState::Ok,
                external_ref: Some(path.to_string_lossy().to_string()),
                source_modified_at: Some("2026-12-10T04:49:54.000Z".into()),
                source_content_hash: Some("bytes-before".into()),
                source_parent_folder_id: None,
                source_parent_folder_name: None,
                source_folder_path: None,
                anchor: true,
            },
        )
        .unwrap();
        id
    }

    fn count(conn: &Connection, sql: &str, arg: &dyn rusqlite::ToSql) -> i64 {
        conn.query_row(sql, [arg], |r| r.get(0)).unwrap()
    }

    #[test]
    fn an_adoption_moves_the_id_everywhere_it_is_stored_and_keeps_the_row() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), STORE_KEY).unwrap();
        let path = Path::new("w").join("notes.txt");
        let (old, new) = ("local:k:fi39-1", "local:k:fi39-2");
        let id = filed(&conn, old, &path);
        let cipher = index_only::ManifestCipher::from_master("vault-t", &[7u8; 32]);
        index_only::write_synced(&conn, dir.path(), &cipher).unwrap();
        // A flag resolved by this document names it by id (`flags::assert_done_in`'s artifact pointer).
        conn.execute(
            "INSERT INTO flags(anchor_kind, anchor, type, artifact_ptr) \
             VALUES ('milestone', '7', 'deadline-approaching', ?1)",
            [old],
        )
        .unwrap();

        let tx = conn.unchecked_transaction().unwrap();
        let adopted = adopt_file_id(&tx, old, new).unwrap().expect("adopted");
        tx.commit().unwrap();
        assert_eq!(adopted.document_id, id);
        assert_eq!(adopted.source_content_hash.as_deref(), Some("bytes-before"));
        let (sid, vault_path, project, tags, reviewed): (String, String, String, String, i64) =
            conn.query_row(
                "SELECT source_id, vault_path, project, tags, reviewed FROM documents WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .unwrap();
        assert_eq!(
            (sid.as_str(), vault_path.as_str()),
            (new, "idx://local:k:fi39-2")
        );
        assert_eq!(
            (project.as_str(), tags.as_str(), reviewed),
            ("Birchfield", "[\"garden\"]", 1)
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM chunks WHERE document_id = ?1",
                &id
            ),
            1
        );
        assert_eq!(crate::tags::document_tag_ids(&conn, id).unwrap().len(), 1);
        // The old id is stored nowhere any more; the location moved, with its change pointer
        // cleared so the reconcile reads the new file even when it kept the old one's mtime. The
        // time itself stays, for telling this drive from another until the file is read.
        for table in ["documents", "document_locations"] {
            let sql = format!("SELECT count(*) FROM {table} WHERE source_id = ?1");
            assert_eq!(count(&conn, &sql, &old), 0, "{table}");
        }
        assert_eq!(crate::locations::document_of(&conn, new).unwrap(), Some(id));
        let k = known_item(&conn, new).unwrap().unwrap();
        let time = "2026-12-10T04:49:54.000Z";
        assert_eq!(
            (
                k.external_ref.clone(),
                k.modified_at.as_deref(),
                k.content_hash.clone()
            ),
            (Some(path.to_string_lossy().to_string()), Some(time), None)
        );
        let plan = plan_file(Some(&k), &path.to_string_lossy(), Some(time));
        assert_eq!((plan.content_maybe_changed, plan.renamed_to), (true, None));
        // The row's mirror of the pointer is cleared too: `sync_document` only COALESCEs, so left
        // alone it would carry the replaced file's hash into the manifest and back onto the location
        // at a Re-index.
        let mirror: (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT source_modified_at, source_content_hash FROM documents WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(mirror, (Some(time.to_string()), None));
        let ptr: String = conn
            .query_row("SELECT artifact_ptr FROM flags", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ptr, new, "the flag follows the document");

        // The manifest: the adoption noted the pair in its own transaction, so the next write
        // carries it, whoever makes it: the same item under the new id, with its filing.
        index_only::write_synced(&conn, dir.path(), &cipher).unwrap();
        let items = index_only::read_manifest(dir.path(), &cipher)
            .unwrap()
            .unwrap()
            .items;
        assert_eq!(items.len(), 1);
        assert_eq!(
            (items[0].source_id.as_str(), items[0].project.as_str()),
            (new, "Birchfield")
        );
        assert!(
            !index_only::carry_rekeys(&conn, dir.path(), &cipher).unwrap(),
            "carried once"
        );
    }

    #[test]
    fn an_adoption_another_reconcile_made_first_changes_nothing() {
        // The watcher and a walk (or two walks queued by the single-flight engine) can reach one
        // replacement together. Whoever commits first moves the document; the other finds the old
        // id gone, or the new one taken, and writes nothing.
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), STORE_KEY).unwrap();
        let path = Path::new("w").join("notes.txt");
        filed(&conn, "local:k:a", &path);
        let other = filed(&conn, "local:k:c", &Path::new("w").join("other.txt"));
        assert!(adopt_file_id(&conn, "local:k:a", "local:k:b")
            .unwrap()
            .is_some());
        assert_eq!(
            adopt_file_id(&conn, "local:k:a", "local:k:b").unwrap(),
            None
        );
        // A new id already held by another document: refused, the holder untouched.
        let before: String = conn
            .query_row(
                "SELECT source_id FROM documents WHERE id = ?1",
                [other],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            adopt_file_id(&conn, "local:k:b", "local:k:c").unwrap(),
            None
        );
        let sql = "SELECT count(*) FROM documents WHERE source_id = ?1";
        assert_eq!(count(&conn, sql, &"local:k:b"), 1);
        assert_eq!(before, "local:k:c");
        // A stale id from a walk's snapshot finds nothing to write to.
        assert!(!crate::locations::set_state(
            &conn,
            "local:k:a",
            index_only::SourceState::SourceMissing
        )
        .unwrap());
    }

    #[test]
    fn an_id_an_adoption_released_is_a_stranger_when_it_is_reused() {
        // ext4 and XFS reuse inode numbers. After the document moved off `a`, a file later given `a`
        // (elsewhere, or a temp file at the same path) is unknown: it never brings the adopted
        // document back by its old id. At the same path it simply continues the document again.
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), STORE_KEY).unwrap();
        let path = Path::new("w").join("notes.txt");
        let id = filed(&conn, "local:k:a", &path);
        adopt_file_id(&conn, "local:k:a", "local:k:b")
            .unwrap()
            .unwrap();
        assert!(known_item(&conn, "local:k:a").unwrap().is_none());
        let elsewhere = Path::new("w").join("copy.txt");
        assert!(path_holders(&conn, "k", Some(&elsewhere.to_string_lossy()))
            .unwrap()
            .is_empty());
        let here = path_holders(&conn, "k", Some(&path.to_string_lossy())).unwrap();
        assert_eq!(here, vec![holder("local:k:b", &path, "ok", id)]);
        assert_eq!(successor(&here, |_| false).map(|h| h.document_id), Some(id));
    }

    #[test]
    fn a_holder_is_the_exact_stored_path() {
        // On a case-insensitive volume a save that changes the name's case is not continuity: PM
        // compares paths as stored, the way the removal arm always has, so it stays a second
        // document there, and on a case-sensitive volume two names are two files.
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), STORE_KEY).unwrap();
        filed(&conn, "local:k:a", &Path::new("w").join("Notes.txt"));
        let lower = Path::new("w").join("notes.txt");
        assert!(path_holders(&conn, "k", Some(&lower.to_string_lossy()))
            .unwrap()
            .is_empty());
        assert!(path_holders(&conn, "other", None).unwrap().is_empty());
        assert_eq!(path_holders(&conn, "k", None).unwrap().len(), 1);
    }

    #[test]
    fn unchanged_text_keeps_its_index_under_the_new_id() {
        // The same text saved by replace: no re-embed, but the id-salted content hash is re-derived,
        // or the reader's alignment check fails and a later file given the old id with the same
        // text would collide with it on the UNIQUE.
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), STORE_KEY).unwrap();
        let id = filed(&conn, "local:k:a", &Path::new("w").join("same.txt"));
        let adopted = adopt_file_id(&conn, "local:k:a", "local:k:b")
            .unwrap()
            .unwrap();
        let salted = resalted_hash(&adopted, "local:k:b", TEXT).expect("the map indexes this text");
        assert_eq!(salted, index_only::pointer_content_hash("local:k:b", TEXT));
        assert!(resalt(&conn, &adopted, "local:k:b", &salted).unwrap());
        let stored: String = conn
            .query_row(
                "SELECT content_hash FROM documents WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(stored, salted, "aligned again under the anchor id");
        let k = known_item(&conn, "local:k:b").unwrap().unwrap();
        assert_eq!(k.content_hash.as_deref(), Some("bytes-before"));
        let mirror: Option<String> = conn
            .query_row(
                "SELECT source_content_hash FROM documents WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            mirror.as_deref(),
            Some("bytes-before"),
            "the row's mirror of the pointer, which the manifest carries"
        );
        // So the reconcile's hashed Update of the same bytes is a no-op, not a re-embed.
        let acts = index_only::react(
            index_only::ChangeEvent::Update {
                source_id: "local:k:b".into(),
                modified_at: None,
                new_content_hash: Some("bytes-before".into()),
            },
            Some(&k.to_item_state("local:k:b")),
        );
        assert_eq!(acts, vec![index_only::Action::Noop]);
        // Twice is a no-op: the row no longer carries the hash it was adopted with.
        assert!(!resalt(&conn, &adopted, "local:k:b", &salted).unwrap());
    }

    #[test]
    fn changed_text_or_a_stale_map_is_re_embedded_in_place() {
        // Changed bytes never reach the re-salt; a map that does not index the text (a summary
        // restore, a converter that changed) is refused by it. Either way the cleared pointer makes
        // the reconcile re-embed the same row.
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), STORE_KEY).unwrap();
        filed(&conn, "local:k:a", &Path::new("w").join("notes.txt"));
        let adopted = adopt_file_id(&conn, "local:k:a", "local:k:b")
            .unwrap()
            .unwrap();
        assert_eq!(
            resalted_hash(&adopted, "local:k:b", "Other text. Invented."),
            None
        );
        let k = known_item(&conn, "local:k:b").unwrap().unwrap();
        let acts = index_only::react(
            index_only::ChangeEvent::Update {
                source_id: "local:k:b".into(),
                modified_at: None,
                new_content_hash: Some("bytes-before".into()),
            },
            Some(&k.to_item_state("local:k:b")),
        );
        assert!(matches!(
            acts.as_slice(),
            [index_only::Action::ReEmbed { .. }]
        ));
    }

    // --- path continuity through the routes (#1211) -------------------------------------------

    /// The routes' state: a store with a vault runtime, so the lock, the manifest and the Rebuild
    /// flag are the real ones. No sidecar: a conversion fails, as it may in the field.
    fn route_state(dir: &Path) -> AppState {
        AppState::for_tests(dir, STORE_KEY)
    }

    fn folder_at(root: &Path) -> LocalRoot {
        LocalRoot {
            key: folder_key(root),
            root: root.to_path_buf(),
            exclude: Vec::new(),
        }
    }

    /// The file at `path` as an event hands it over.
    fn arriving(folder: &LocalRoot, path: &Path) -> LocalFile {
        arriving_file(path, folder).expect("the walk lists it")
    }

    /// A presence cache whose walks are counted.
    fn counted() -> (Presence, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        let walks = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = walks.clone();
        let presence = Presence::with_walker(Box::new(move |root, exclude| {
            seen.fetch_add(1, Ordering::SeqCst);
            walk(root, exclude)
        }));
        (presence, walks)
    }

    fn id_of(state: &AppState, doc: i64) -> String {
        let conn = state.conn().unwrap();
        conn.query_row(
            "SELECT source_id FROM documents WHERE id = ?1",
            [doc],
            |r| r.get(0),
        )
        .unwrap()
    }

    fn documents(state: &AppState) -> i64 {
        let conn = state.conn().unwrap();
        conn.query_row("SELECT count(*) FROM documents", [], |r| r.get(0))
            .unwrap()
    }

    fn manifest_ids(state: &AppState) -> Vec<String> {
        let (root, cipher) = state.manifest_io().unwrap();
        index_only::read_manifest(&root, &cipher)
            .unwrap()
            .map(|m| m.items.into_iter().map(|i| i.source_id).collect())
            .unwrap_or_default()
    }

    fn write_manifest_now(state: &AppState) {
        let (root, cipher) = state.manifest_io().unwrap();
        let conn = state.conn().unwrap();
        index_only::write_synced(&conn, &root, &cipher).unwrap();
    }

    /// A tracked folder holding `name`, filed as one document: the store, the folder, the file's
    /// path, its id and the document.
    fn filed_file(
        name: &str,
    ) -> (
        tempfile::TempDir,
        AppState,
        tempfile::TempDir,
        PathBuf,
        String,
        i64,
    ) {
        let store = tempfile::tempdir().unwrap();
        let state = route_state(store.path());
        let tracked = tempfile::tempdir().unwrap();
        let path = tracked.path().join(name);
        std::fs::write(&path, TEXT).unwrap();
        let id = id_at(tracked.path(), &path);
        let doc = {
            let conn = state.conn().unwrap();
            filed(&conn, &id, &path)
        };
        (store, state, tracked, path, id, doc)
    }

    /// Track `root` as the test sees it, not canonicalised, so the walk lists the paths the store
    /// holds on every OS (macOS's temporary folders sit behind a link). Returns its key.
    fn track(state: &AppState, root: &Path) -> String {
        let conn = state.conn().unwrap();
        let key = add_folder(&conn, &std::fs::canonicalize(root).unwrap()).unwrap();
        let scope = serde_json::to_string(&LocalScope {
            root: root.to_string_lossy().to_string(),
            exclude: Vec::new(),
            ..LocalScope::default()
        })
        .unwrap();
        conn.execute(
            "UPDATE connector_sources SET folder_ids = ?2 WHERE id = ?1",
            params![folder_source_id(&key), scope],
        )
        .unwrap();
        key
    }

    fn no_sidecar(_: &Path) -> Result<String> {
        Err(Error::Other("no sidecar in a unit test".into()))
    }

    #[test]
    fn the_watcher_adopts_nothing_while_the_old_file_is_still_in_the_folder() {
        // The backup kept under a name PM indexes: the watcher's presence walk finds the old id, so
        // the new file at the path is a second document and the first keeps its id (14a).
        let (_store, state, tracked, plan, old, doc) = filed_file("plan.md");
        let folder = folder_at(tracked.path());
        std::fs::rename(&plan, tracked.path().join("plan (backup).md")).unwrap();
        std::fs::write(&plan, "Plan, revised. Invented.\n").unwrap();
        let (mut presence, walks) = counted();
        let arrival = plan_arrival(
            &state,
            &folder,
            &arriving(&folder, &plan),
            Instant::now(),
            &mut presence,
        )
        .unwrap();
        assert!(matches!(arrival, Arrival::New), "{arrival:?}");
        assert_eq!(id_of(&state, doc), old);
        assert_eq!(walks.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_removal_reported_after_the_watcher_adopted_spares_the_document() {
        // The backup-then-write save, the new file's event first: the watcher adopts, then the old
        // path's removal comes and finds the document already holding the file at the path (14b).
        let (_store, state, tracked, plan, _old, doc) = filed_file("plan.md");
        let folder = folder_at(tracked.path());
        std::fs::rename(&plan, tracked.path().join("plan.md~")).unwrap();
        std::fs::write(&plan, "Plan, revised. Invented.\n").unwrap();
        let (mut presence, _) = counted();
        let at = Instant::now();
        let file = arriving(&folder, &plan);
        let arrival = plan_arrival(&state, &folder, &file, at, &mut presence).unwrap();
        assert!(matches!(arrival, Arrival::Adopted(_)), "{arrival:?}");
        let (first, missing) = plan_removal(&state, &folder, &plan, at, &mut presence).unwrap();
        assert!(first.is_none());
        assert!(missing.is_empty(), "{missing:?}");
        assert_eq!(id_of(&state, doc), file.source_id);
    }

    #[test]
    fn a_removal_that_overtakes_the_replacements_arrival_continues_the_live_document() {
        // A pair an older build left at one path: the older row "Source missing", the newer one
        // holding the file. The file is saved by replace, and the watcher hands over the removal of
        // the path with no arrival before it (macOS folds the events, or the debouncer drops the
        // create). The removal reconciles the replacement first, so the live document continues and
        // only the missing one is marked; then the arrival's own event, if it comes, finds it known.
        // The other order ends the same (finding 4).
        for removal_first in [true, false] {
            let store = tempfile::tempdir().unwrap();
            let state = route_state(store.path());
            let tracked = tempfile::tempdir().unwrap();
            let folder = folder_at(tracked.path());
            let path = tracked.path().join("notes.txt");
            std::fs::write(&path, TEXT).unwrap();
            let live_id = id_at(tracked.path(), &path);
            // On the same volume, as the pairs an older build left are.
            let stale = format!("{}-dead", live_id.rsplit_once('-').unwrap().0);
            let (stale_doc, live_doc) = {
                let conn = state.conn().unwrap();
                let stale_doc = filed(&conn, &stale, &path);
                crate::locations::set_state(&conn, &stale, index_only::SourceState::SourceMissing)
                    .unwrap();
                (stale_doc, filed(&conn, &live_id, &path))
            };
            assert!(stale_doc < live_doc);
            let _held = hold(&path);
            save_by_replace(&path, "notes.txt.tmp", "Revised. Invented.\n");
            let new = arriving(&folder, &path);
            let (mut presence, _) = counted();
            let at = Instant::now();
            let missing = if removal_first {
                let (first, missing) =
                    plan_removal(&state, &folder, &path, at, &mut presence).unwrap();
                let (file, arrival) = first.expect("the replacement is reconciled first");
                assert_eq!(file.source_id, new.source_id);
                assert!(
                    matches!(arrival, Arrival::Adopted(ref a) if a.from == live_id),
                    "{arrival:?}"
                );
                missing
            } else {
                let arrival = plan_arrival(&state, &folder, &new, at, &mut presence).unwrap();
                assert!(
                    matches!(arrival, Arrival::Adopted(ref a) if a.from == live_id),
                    "{arrival:?}"
                );
                let (first, missing) =
                    plan_removal(&state, &folder, &path, at, &mut presence).unwrap();
                assert!(first.is_none());
                missing
            };
            assert_eq!(
                missing.iter().map(|(id, _)| id.clone()).collect::<Vec<_>>(),
                vec![stale.clone()],
                "removal first: {removal_first}"
            );
            assert_eq!(id_of(&state, live_doc), new.source_id);
            assert_eq!(id_of(&state, stale_doc), stale);
        }
    }

    #[test]
    fn two_saves_inside_the_debounce_window_continue_the_document_once_onto_the_last_file() {
        // The watcher reads the path when it applies an event, not what the event saw: both saves'
        // events name the path, the first adopts onto the last file's id, the second finds it known,
        // and the middle file's id never reaches the store. The second finds its id known without a
        // walk, so one walk is all the pair costs.
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let folder = folder_at(tracked.path());
        let _first = hold(&path);
        save_by_replace(&path, "notes.txt.1", "Save one. Invented.\n");
        let _middle = hold(&path);
        save_by_replace(&path, "notes.txt.2", "Save two. Invented.\n");
        let last = id_at(tracked.path(), &path);
        let (mut presence, walks) = counted();
        let at = Instant::now();
        let one = plan_arrival(
            &state,
            &folder,
            &arriving(&folder, &path),
            at,
            &mut presence,
        )
        .unwrap();
        assert!(
            matches!(one, Arrival::Adopted(ref a) if a.from == old),
            "{one:?}"
        );
        let two = plan_arrival(
            &state,
            &folder,
            &arriving(&folder, &path),
            at,
            &mut presence,
        )
        .unwrap();
        assert!(matches!(two, Arrival::Known(_)), "{two:?}");
        assert_eq!(id_of(&state, doc), last);
        assert_eq!((documents(&state), walks.load(Ordering::SeqCst)), (1, 1));
    }

    /// A debounced create of `path`, as notify reports it, carrying `time`.
    fn created(path: &Path, time: Instant) -> notify_debouncer_full::DebouncedEvent {
        notify_debouncer_full::DebouncedEvent::new(
            notify::Event::new(EventKind::Create(notify::event::CreateKind::File))
                .add_path(path.to_path_buf()),
            time,
        )
    }

    #[test]
    fn a_walk_between_the_temporary_files_creation_and_the_rename_does_not_answer_for_it() {
        // A file written under a temporary name and renamed over the original reaches the watcher as
        // a create of the original's path carrying the TEMPORARY file's creation time. A presence walk
        // that started between that creation and the rename still listed the old file; taken as
        // answering for the event, it made the replacement a second document. A change carries no
        // time of its own: the batch's is when it was handed over, so that walk is too old and a new
        // one answers.
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let folder = folder_at(tracked.path());
        let temporary_created = Instant::now();
        let (mut presence, walks) = counted();
        assert!(presence
            .of(&folder, temporary_created)
            .is_some_and(|ids| ids.contains(&old)));
        let _held = hold(&path);
        save_by_replace(&path, "notes.txt.tmp", "Revised. Invented.\n");
        std::thread::sleep(Duration::from_millis(2));
        let handed_over = Instant::now();
        let changes = batch_changes(&[created(&path, temporary_created)]);
        let [FsChange::Arrived(p)] = changes.as_slice() else {
            panic!("{changes:?}")
        };
        let file = arriving(&folder, p);
        let arrival = plan_arrival(&state, &folder, &file, handed_over, &mut presence).unwrap();
        assert!(
            matches!(arrival, Arrival::Adopted(ref a) if a.from == old),
            "{arrival:?}"
        );
        assert_eq!(walks.load(Ordering::SeqCst), 2);
        assert_eq!((id_of(&state, doc), documents(&state)), (file.source_id, 1));
    }

    #[test]
    fn five_hundred_files_replaced_in_one_batch_cost_one_walk() {
        // A checkout, a sync client or an archive unpacked over a folder replaces many tracked files
        // at once. Every event in a batch happened before the batch was delivered, so the walk the
        // first one starts answers for all of them (finding 6).
        let store = tempfile::tempdir().unwrap();
        let state = route_state(store.path());
        let tracked = tempfile::tempdir().unwrap();
        let folder = folder_at(tracked.path());
        let paths: Vec<PathBuf> = (0..500)
            .map(|i| tracked.path().join(format!("note-{i:03}.txt")))
            .collect();
        {
            let conn = state.conn().unwrap();
            for p in &paths {
                std::fs::write(p, TEXT).unwrap();
                filed(&conn, &id_at(tracked.path(), p), p);
            }
        }
        // Every new file before any rename, so no new file can take a freed inode.
        for p in &paths {
            std::fs::write(p.with_extension("tmp"), "Revised. Invented.\n").unwrap();
        }
        for p in &paths {
            std::fs::rename(p.with_extension("tmp"), p).unwrap();
        }
        let (mut presence, walks) = counted();
        // The batch as the debouncer hands it over: a create per replaced path, every change of it
        // answered for by a walk that started after the hand-over.
        let events: Vec<_> = paths.iter().map(|p| created(p, Instant::now())).collect();
        let handed_over = Instant::now();
        let changes = batch_changes(&events);
        assert_eq!(changes.len(), 500);
        for change in changes {
            let FsChange::Arrived(p) = change else {
                panic!("{change:?}")
            };
            let arrival = plan_arrival(
                &state,
                &folder,
                &arriving(&folder, &p),
                handed_over,
                &mut presence,
            )
            .unwrap();
            assert!(matches!(arrival, Arrival::Adopted(_)), "{arrival:?}");
        }
        assert_eq!(walks.load(Ordering::SeqCst), 1);
        assert_eq!(documents(&state), 500);
        // An event that happened after that walk started gets a walk of its own.
        let later = Instant::now();
        let file = arriving(&folder, &paths[0]);
        assert!(matches!(
            plan_arrival(&state, &folder, &file, later, &mut presence).unwrap(),
            Arrival::Known(_)
        ));
        let p = tracked.path().join("note-000.txt");
        let _held = hold(&p);
        save_by_replace(&p, "note-000.txt.tmp", "Again. Invented.\n");
        let later = Instant::now();
        plan_arrival(
            &state,
            &folder,
            &arriving(&folder, &p),
            later,
            &mut presence,
        )
        .unwrap();
        assert_eq!(walks.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn an_adoption_a_walk_made_meanwhile_is_continued_from_where_it_left_the_document() {
        // The watcher read the path's holder, then walked; meanwhile a walk's pre-pass moved the
        // document onto the id the path held a save earlier (its still-check passed just before the
        // second save landed). The watcher's adoption from the id it read writes nothing, so it reads
        // the holders again and continues the document from there, rather than ingesting the file as
        // a second document (finding 2).
        let store = tempfile::tempdir().unwrap();
        let state = route_state(store.path());
        let tracked = tempfile::tempdir().unwrap();
        let folder = folder_at(tracked.path());
        let path = tracked.path().join("notes.txt");
        std::fs::write(&path, TEXT).unwrap();
        let first = id_at(tracked.path(), &path);
        let doc = {
            let conn = state.conn().unwrap();
            filed(&conn, &first, &path)
        };
        let _one = hold(&path);
        save_by_replace(&path, "notes.txt.1", "Save one. Invented.\n");
        let middle = id_at(tracked.path(), &path);
        let _two = hold(&path);
        save_by_replace(&path, "notes.txt.2", "Save two. Invented.\n");
        let other = crate::db::open(&store.path().join("pm.sqlite"), STORE_KEY).unwrap();
        let (from, to) = (first.clone(), middle.clone());
        let mut walked = false;
        let mut presence = Presence::with_walker(Box::new(move |root, exclude| {
            if !std::mem::replace(&mut walked, true) {
                let tx = other.unchecked_transaction().unwrap();
                adopt_file_id(&tx, &from, &to).unwrap().unwrap();
                tx.commit().unwrap();
            }
            walk(root, exclude)
        }));
        let file = arriving(&folder, &path);
        let arrival = plan_arrival(&state, &folder, &file, Instant::now(), &mut presence).unwrap();
        assert!(
            matches!(arrival, Arrival::Adopted(ref a) if a.from == middle),
            "{arrival:?}"
        );
        assert_eq!((id_of(&state, doc), documents(&state)), (file.source_id, 1));
    }

    #[test]
    fn the_walks_pre_pass_never_moves_a_document_back_onto_an_id_its_path_no_longer_holds() {
        // The walk listed the path a save ago; the watcher has since moved the document onto the
        // newest file. The pre-pass adopts only while the path still holds the id it listed, so the
        // document stays on the newest id; and it reads the known set again, so the reconcile sees
        // that id as known rather than new (findings 1 and 2).
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let root = tracked.path();
        let key = folder_key(root);
        let known = {
            let conn = state.conn().unwrap();
            known_items(&conn, &key).unwrap()
        };
        let _one = hold(&path);
        save_by_replace(&path, "notes.txt.1", "Save one. Invented.\n");
        let files = walk(root, &[]).0;
        let _two = hold(&path);
        save_by_replace(&path, "notes.txt.2", "Save two. Invented.\n");
        let newest = id_at(root, &path);
        {
            let conn = state.conn().unwrap();
            adopt_file_id(&conn, &old, &newest).unwrap().unwrap();
        }
        let pass = adopt_replaced_files(&state, &key, root, &files, known, true).unwrap();
        assert!(pass.adopted.is_empty());
        assert_eq!(id_of(&state, doc), newest);
        assert!(
            pass.known.contains_key(&newest),
            "the known set is read again"
        );
        assert!(!pass.known.contains_key(&old));
    }

    #[test]
    fn a_file_replaced_again_during_a_long_walk_is_left_to_the_watcher() {
        // The pre-pass adopted the document onto the file the walk listed; the person saved again
        // while phase 2 worked through other files, and the watcher moved the document on. When the
        // walk reaches the file it listed, its id names nothing and its path holds another: it is
        // skipped, not ingested as a second document (finding 1).
        let (_store, state, tracked, path, _old, doc) = filed_file("notes.txt");
        let root = tracked.path();
        let key = folder_key(root);
        let known = {
            let conn = state.conn().unwrap();
            known_items(&conn, &key).unwrap()
        };
        let _one = hold(&path);
        save_by_replace(&path, "notes.txt.1", "Save one. Invented.\n");
        let files = walk(root, &[]).0;
        let pass = adopt_replaced_files(&state, &key, root, &files, known, true).unwrap();
        let listed = files[0].clone();
        let adopted = pass
            .adopted
            .get(&listed.source_id)
            .cloned()
            .expect("adopted");
        let _two = hold(&path);
        save_by_replace(&path, "notes.txt.2", "Save two. Invented.\n");
        let newest = id_at(root, &path);
        {
            let conn = state.conn().unwrap();
            adopt_file_id(&conn, &listed.source_id, &newest)
                .unwrap()
                .unwrap();
        }
        let entry = walk_entry(
            &state,
            root,
            &listed,
            pass.known.get(&listed.source_id).cloned(),
            Some(&adopted),
            &no_sidecar,
        )
        .unwrap();
        assert_eq!(entry, None);
        // A new file whose path still holds its id is reconciled as new, and a known one as known.
        let fresh = root.join("fresh.txt");
        std::fs::write(&fresh, "New. Invented.\n").unwrap();
        let fresh = arriving(&folder_at(root), &fresh);
        assert_eq!(
            walk_entry(&state, root, &fresh, None, None, &no_sidecar).unwrap(),
            Some(None)
        );
        assert_eq!(id_of(&state, doc), newest);
        // A known file whose path no longer holds it (moved on after the walk listed it) is still
        // reconciled as known: its own id follows it.
        let moved = root.join("moved.txt");
        std::fs::rename(&fresh.abs_path, &moved).unwrap();
        let known = known_at(&fresh.abs_path, "ok");
        assert_eq!(
            walk_entry(&state, root, &fresh, Some(known.clone()), None, &no_sidecar).unwrap(),
            Some(Some(known))
        );
    }

    #[test]
    fn the_sweep_marks_only_what_was_known_before_the_walk_and_never_a_deferred_side() {
        // The walk listed the path one save ago; the watcher then adopted the document onto the newest
        // save. The pre-pass can adopt nothing (the path no longer holds the listed id) and reads the
        // known set again, which names the newest id: the walk never listed it, but the sweep must not
        // mark it, its file is right there. Only a document known before the walk started is swept.
        // Driven through the walk's whole phase 1 ([`gather_folder`]), the watcher's save and adoption
        // made inside its walk.
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let root = tracked.path();
        let key = track(&state, root);
        let _one = hold(&path);
        save_by_replace(&path, "notes.txt.1", "Save one. Invented.\n");
        let _two = hold(&path);
        let w = gather_folder(&state, &key, &|root, exclude| {
            let listed = walk(root, exclude);
            save_by_replace(&path, "notes.txt.2", "Save two. Invented.\n");
            let conn = state.conn().unwrap();
            adopt_file_id(&conn, &old, &id_at(root, &path))
                .unwrap()
                .unwrap();
            listed
        })
        .unwrap()
        .expect("tracked");
        let newest = id_at(root, &path);
        assert!(w.adopted.is_empty() && w.known.contains_key(&newest));
        assert!(!w.files.iter().any(|f| f.source_id == newest));
        assert_eq!(w.plan, WalkPlan::default());
        assert_eq!(id_of(&state, doc), newest);
        assert!(gather_folder(&state, "untracked", &walk).unwrap().is_none());

        // The rest of the rule, on invented ids: a deferred adoption's file is skipped and its
        // document spared; a document the watcher made during the walk is spared; one known before
        // the walk and not listed is swept; an incomplete walk sweeps nothing.
        let set = |ids: &[&str]| -> std::collections::HashSet<String> {
            ids.iter().map(|i| i.to_string()).collect()
        };
        let listed = |id: &str| LocalFile {
            source_id: id.into(),
            abs_path: root.join(id),
            rel_path: id.into(),
            size: 1,
        };
        let known: HashMap<String, KnownItem> = ["held", "gone", "kept", "watcher"]
            .iter()
            .map(|i| (i.to_string(), known_at(&root.join(i), "ok")))
            .collect();
        let files = [listed("new"), listed("kept")];
        let before = set(&["held", "gone", "kept"]);
        let deferred = set(&["held", "new"]);
        let plan = plan_walk(&files, &before, &known, &deferred, true);
        assert_eq!(
            plan,
            WalkPlan {
                skip: set(&["new"]),
                sweep: vec!["gone".to_string()],
            }
        );
        assert!(plan_walk(&files, &before, &known, &deferred, false)
            .sweep
            .is_empty());
    }

    /// `n` filed documents in a tracked folder, every file replaced while PM was closed, the manifest
    /// written before: the store, the state, the folder, the old ids, and the walk's list.
    fn replaced_while_closed(
        n: usize,
    ) -> (
        tempfile::TempDir,
        AppState,
        tempfile::TempDir,
        Vec<String>,
        Vec<LocalFile>,
    ) {
        let store = tempfile::tempdir().unwrap();
        let state = route_state(store.path());
        let tracked = tempfile::tempdir().unwrap();
        let root = tracked.path();
        let paths: Vec<PathBuf> = (0..n).map(|i| root.join(format!("n{i}.md"))).collect();
        let mut old = Vec::new();
        {
            let conn = state.conn().unwrap();
            for p in &paths {
                std::fs::write(p, TEXT).unwrap();
                old.push(id_at(root, p));
                filed(&conn, old.last().unwrap(), p);
            }
        }
        write_manifest_now(&state);
        for p in &paths {
            std::fs::write(p.with_extension("tmp"), "Revised. Invented.\n").unwrap();
        }
        for p in &paths {
            std::fs::rename(p.with_extension("tmp"), p).unwrap();
        }
        let files = walk(root, &[]).0;
        (store, state, tracked, old, files)
    }

    fn known_now(state: &AppState, key: &str) -> HashMap<String, KnownItem> {
        let conn = state.conn().unwrap();
        known_items(&conn, key).unwrap()
    }

    #[test]
    fn the_walks_pre_pass_carries_more_adoptions_than_one_transaction_takes() {
        // More files than one transaction takes, all replaced while PM was closed: every document
        // continues, and the manifest names each by its new id and none by its old, without waiting
        // for another write (14c, findings 5 and 7).
        let n = ADOPT_CHUNK + 6;
        let (_store, state, tracked, old, files) = replaced_while_closed(n);
        let (root, key) = (tracked.path(), folder_key(tracked.path()));
        let pass = adopt_replaced_files(&state, &key, root, &files, known_now(&state, &key), true)
            .unwrap();
        assert_eq!(pass.adopted.len(), n);
        let mut ids = manifest_ids(&state);
        ids.sort();
        let mut new: Vec<String> = files.iter().map(|f| f.source_id.clone()).collect();
        new.sort();
        assert_eq!(ids, new);
        assert!(old.iter().all(|o| !ids.contains(o)));
    }

    #[test]
    fn a_failing_chunk_keeps_and_carries_the_adoptions_committed_before_it() {
        // The pre-pass commits its adoptions in chunks of ADOPT_CHUNK. When the second chunk fails
        // (here a trigger refuses its first move), the first chunk's adoptions stay committed and
        // reach the manifest before the error is returned; the failed chunk moves nothing.
        let n = ADOPT_CHUNK + 6;
        let (_store, state, tracked, old, files) = replaced_while_closed(n);
        let (root, key) = (tracked.path(), folder_key(tracked.path()));
        let known = known_now(&state, &key);
        let plan = {
            let conn = state.conn().unwrap();
            let holders = path_holders(&conn, &key, None).unwrap();
            plan_adoptions(&files, &known, &holders, |_, _| true)
        };
        assert_eq!(plan.len(), n);
        {
            let conn = state.conn().unwrap();
            conn.execute_batch(&format!(
                "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON documents \
                 WHEN OLD.source_id = '{}' BEGIN SELECT RAISE(ABORT, 'invented failure'); END",
                plan[ADOPT_CHUNK].0
            ))
            .unwrap();
        }
        assert!(adopt_replaced_files(&state, &key, root, &files, known, true).is_err());
        let (first, second) = plan.split_at(ADOPT_CHUNK);
        let mut expected: Vec<String> = first
            .iter()
            .map(|(_, new)| new.clone())
            .chain(second.iter().map(|(old, _)| old.clone()))
            .collect();
        expected.sort();
        let mut ids = manifest_ids(&state);
        ids.sort();
        assert_eq!(ids, expected, "chunk one carried, chunk two unmoved");
        let conn = state.conn().unwrap();
        let mut stored: Vec<String> = conn
            .prepare("SELECT source_id FROM documents")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        stored.sort();
        assert_eq!(stored, expected);
        assert_eq!(old.len(), n);
    }

    #[test]
    fn an_incomplete_walk_adopts_nothing() {
        // The walk could not list everything, so an absence proves nothing (I-09.3): its pre-pass
        // adopts nothing, as the watcher's route adopts nothing on an incomplete presence walk.
        let (_store, state, tracked, old, files) = replaced_while_closed(2);
        let (root, key) = (tracked.path(), folder_key(tracked.path()));
        let pass = adopt_replaced_files(&state, &key, root, &files, known_now(&state, &key), false)
            .unwrap();
        assert!(pass.adopted.is_empty());
        let mut ids = manifest_ids(&state);
        ids.sort();
        let mut old = old;
        old.sort();
        assert_eq!(ids, old);

        let folder = folder_at(root);
        let mut presence =
            Presence::with_walker(Box::new(|root, exclude| (walk(root, exclude).0, true)));
        let arrival =
            plan_arrival(&state, &folder, &files[0], Instant::now(), &mut presence).unwrap();
        assert!(matches!(arrival, Arrival::New), "{arrival:?}");
    }

    #[test]
    fn an_adoption_reaches_the_manifest_even_when_the_process_dies_before_it_is_written() {
        // The watcher adopts, and the batch's manifest write never happens (a crash, the vault
        // locked). The pair was noted in the adoption's own transaction, so the next manifest write
        // carries it: the open's, which renames it in the file before reading it (finding 5, N1).
        let (_store, state, tracked, path, old, _doc) = filed_file("notes.txt");
        let folder = folder_at(tracked.path());
        write_manifest_now(&state);
        let _held = hold(&path);
        save_by_replace(&path, "notes.txt.tmp", "Revised. Invented.\n");
        let file = arriving(&folder, &path);
        let (mut presence, _) = counted();
        let arrival = plan_arrival(&state, &folder, &file, Instant::now(), &mut presence).unwrap();
        assert!(matches!(arrival, Arrival::Adopted(_)));
        assert_eq!(manifest_ids(&state), vec![old]);
        // The next open, as `after_store_open` runs it.
        state.reconcile_index_only();
        assert_eq!(manifest_ids(&state), vec![file.source_id.clone()]);
    }

    #[test]
    fn nothing_is_adopted_while_a_rebuild_runs() {
        // A Rebuild restores from a snapshot of the manifest, so an id moved meanwhile would come back
        // as a second document. Both routes leave the file to a walk after it: the watcher owes the
        // folder one (without walking for presence while the Rebuild runs), the walk skips the file
        // and spares the document from its sweep (finding 5, `plan_walk`).
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let root = tracked.path();
        let folder = folder_at(root);
        let key = track(&state, root);
        let _held = hold(&path);
        save_by_replace(&path, "notes.txt.tmp", "Revised. Invented.\n");
        let file = arriving(&folder, &path);
        state.pretend_to_rebuild(true);
        let (mut presence, walks) = counted();
        let arrival = plan_arrival(&state, &folder, &file, Instant::now(), &mut presence).unwrap();
        assert!(matches!(arrival, Arrival::Deferred), "{arrival:?}");
        assert_eq!(
            walks.load(Ordering::SeqCst),
            0,
            "no presence walk while it runs"
        );
        let w = gather_folder(&state, &key, &walk)
            .unwrap()
            .expect("tracked");
        assert!(w.adopted.is_empty());
        assert!(w.plan.skip.contains(&file.source_id) && w.plan.sweep.is_empty());
        assert!(w.plan.owes_a_walk(), "owed a walk once the Rebuild ends");
        assert_eq!(id_of(&state, doc), old);
        state.pretend_to_rebuild(false);
        let arrival = plan_arrival(&state, &folder, &file, Instant::now(), &mut presence).unwrap();
        assert!(matches!(arrival, Arrival::Adopted(_)), "{arrival:?}");
    }

    #[test]
    fn a_rebuild_that_starts_during_the_presence_walk_still_stops_the_adoption() {
        // The second check, under the DB lock after the walk: a Rebuild starting while the watcher
        // walks takes its manifest snapshot under the same lock, so the adoption is either made
        // before that snapshot (its re-key noted and applied to it) or not at all.
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let state: &'static AppState = Box::leak(Box::new(state));
        let folder = folder_at(tracked.path());
        let _held = hold(&path);
        save_by_replace(&path, "notes.txt.tmp", "Revised. Invented.\n");
        let mut presence = Presence::with_walker(Box::new(move |root, exclude| {
            state.pretend_to_rebuild(true);
            walk(root, exclude)
        }));
        let file = arriving(&folder, &path);
        let arrival = plan_arrival(state, &folder, &file, Instant::now(), &mut presence).unwrap();
        assert!(matches!(arrival, Arrival::Deferred), "{arrival:?}");
        assert_eq!(id_of(state, doc), old);
    }

    #[test]
    fn only_an_anchor_continues_but_a_removal_reaches_every_holder() {
        // A second location of a document at a path (one a stale re-embed once wrote) is not the
        // place the document describes: it never continues, while a removal still marks it.
        let p = Path::new("w").join("notes.txt");
        let mut second = holder("local:k:old", &p, "ok", 1);
        second.anchor = false;
        let held = [second, holder("local:k:b", &p, "source_missing", 2)];
        assert_eq!(successor(&held, |_| false).map(|h| h.document_id), Some(2));
        assert_eq!(successor(&held[..1], |_| false), None);
        assert_eq!(removal_targets(&held, None).count(), 2);
        // Read from the store: the anchor flag, in a stable order.
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), STORE_KEY).unwrap();
        let doc = filed(&conn, "local:k:b", &p);
        filed(&conn, "local:k:a", &Path::new("w").join("a.txt"));
        let mut loc = crate::locations::list(&conn, doc).unwrap().remove(0);
        loc.source_id = "local:k:old".into();
        loc.anchor = false;
        crate::locations::record(&conn, doc, &loc).unwrap();
        let read = path_holders(&conn, "k", Some(&p.to_string_lossy())).unwrap();
        assert_eq!(
            read.iter()
                .map(|h| (h.source_id.as_str(), h.anchor))
                .collect::<Vec<_>>(),
            vec![("local:k:b", true), ("local:k:old", false)]
        );
        assert_eq!(path_holders(&conn, "k", None).unwrap().len(), 3);
    }

    #[test]
    fn path_holders_reads_the_location_index_not_the_whole_table() {
        // Asked under the DB lock at every new file's arrival: a `LIKE` prefix cannot use the
        // UNIQUE index on `source_id`, a range can (finding 8).
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), STORE_KEY).unwrap();
        let mut stmt = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {PATH_HOLDERS_SQL}"))
            .unwrap();
        let plan: Vec<String> = stmt
            .query_map(params!["local:k", "w/notes.txt"], |r| r.get(3))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        assert!(
            plan.iter().any(|d| d.starts_with("SEARCH l USING INDEX")
                && d.contains("source_id>? AND source_id<?")),
            "{plan:?}"
        );
        assert!(!plan.iter().any(|d| d.starts_with("SCAN l")), "{plan:?}");
    }

    #[test]
    fn settle_and_keep_change_report_a_change_a_later_step_failed_after() {
        // An adoption (or a rename) already changed the row when the reconcile fails, a removal's
        // second document fails after its first was marked, or a rename's removal half fails after
        // its upsert: the list is told to re-read it, and the failure is logged (finding 9, M6).
        // These are the rules the watcher's routes apply; the routes themselves run on an app handle
        // no unit test has.
        let fail = || Err(Error::Other("embedding failed".into()));
        assert!(settle(true, fail()).unwrap());
        assert!(settle(false, fail()).is_err());
        assert!(!settle(false, Ok(PresentOutcome::NoChange)).unwrap());
        assert!(settle(false, Ok(PresentOutcome::Updated)).unwrap());
        let failed = || Err(Error::Other("the second document's write failed".into()));
        assert!(keep_change(true, failed()).unwrap());
        assert!(keep_change(false, failed()).is_err());
        assert!(keep_change(false, Ok(true)).unwrap());
        assert!(!keep_change(false, Ok(false)).unwrap());
    }

    #[test]
    fn a_removal_whose_replacement_waits_for_the_walk_marks_nothing_missing() {
        // While a Rebuild runs the replacement is left to the folder's walk after it, which continues
        // the document. Marked missing now, the document would read "Source missing" with its file
        // right there until that walk.
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let folder = folder_at(tracked.path());
        let _held = hold(&path);
        save_by_replace(&path, "notes.txt.tmp", "Revised. Invented.\n");
        state.pretend_to_rebuild(true);
        let (mut presence, _) = counted();
        let (first, missing) =
            plan_removal(&state, &folder, &path, Instant::now(), &mut presence).unwrap();
        assert!(matches!(first, Some((_, Arrival::Deferred))), "{first:?}");
        assert!(missing.is_empty(), "{missing:?}");
        assert_eq!(id_of(&state, doc), old);
    }

    #[test]
    fn a_folder_too_large_to_walk_on_the_watchers_route_leaves_the_file_to_its_walk() {
        // The presence walk stats (on Windows opens) every file while every folder's events wait. Past
        // the bound the replacement is left to the folder's arrival walk, without a walk here.
        let (_store, state, tracked, path, old, doc) = filed_file("notes.txt");
        let folder = folder_at(tracked.path());
        {
            let conn = state.conn().unwrap();
            let tx = conn.unchecked_transaction().unwrap();
            let mut add = tx
                .prepare(
                    "INSERT INTO document_locations(document_id, source_id, source_state) \
                     VALUES (?1, ?2, 'ok')",
                )
                .unwrap();
            for i in 0..PRESENCE_WALK_MAX {
                add.execute(params![doc, format!("local:{}:fx-{i}", folder.key)])
                    .unwrap();
            }
            drop(add);
            tx.commit().unwrap();
        }
        let _held = hold(&path);
        save_by_replace(&path, "notes.txt.tmp", "Revised. Invented.\n");
        let (mut presence, walks) = counted();
        let file = arriving(&folder, &path);
        let arrival = plan_arrival(&state, &folder, &file, Instant::now(), &mut presence).unwrap();
        assert!(matches!(arrival, Arrival::Deferred), "{arrival:?}");
        assert_eq!(walks.load(Ordering::SeqCst), 0);
        assert_eq!(id_of(&state, doc), old);
    }

    #[test]
    #[cfg(unix)]
    fn lost_and_found_a_volumes_system_folders_and_an_unreadable_file_leave_the_walk_complete() {
        // ext4's lost+found, root-only, at the top of a tracked drive: skipped, so the walk stays
        // complete. A file PM may not read is still listed (its name and id come from the directory
        // and a stat), so it does not make the walk incomplete either: its reconcile reports it.
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let lf = dir.path().join("lost+found");
        std::fs::create_dir(&lf).unwrap();
        std::fs::write(lf.join("#1234.md"), "Recovered. Invented.\n").unwrap();
        std::fs::set_permissions(&lf, std::fs::Permissions::from_mode(0o000)).unwrap();
        // An NTFS disk's own folders, as a Linux mount shows them: unreadable, and skipped.
        let svi = dir.path().join("System Volume Information");
        std::fs::create_dir(&svi).unwrap();
        std::fs::set_permissions(&svi, std::fs::Permissions::from_mode(0o000)).unwrap();
        let bin = dir.path().join("$RECYCLE.BIN");
        std::fs::create_dir(&bin).unwrap();
        std::fs::write(bin.join("$R2X9.docx"), "Deleted. Invented.\n").unwrap();
        let locked = dir.path().join("locked.md");
        std::fs::write(&locked, "Private. Invented.\n").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let (files, truncated) = walk(dir.path(), &[]);
        std::fs::set_permissions(&lf, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::set_permissions(&svi, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(!truncated);
        assert_eq!(
            files
                .iter()
                .map(|f| f.rel_path.as_str())
                .collect::<Vec<_>>(),
            vec!["locked.md"]
        );
    }

    #[test]
    fn a_file_replaced_again_while_its_body_was_read_stands_down() {
        // The decision `reconcile_present_file` takes once the body is read: a file whose path no
        // longer holds its id was replaced again meanwhile, and the newer id is the watcher's or the
        // next walk's (T-2).
        let asked = std::cell::Cell::new(0);
        let holds = |answer: bool| {
            let asked = &asked;
            move || {
                asked.set(asked.get() + 1);
                answer
            }
        };
        assert!(matches!(
            body_step(Ok(Some(())), holds(false)),
            BodyStep::Done(PresentOutcome::NoChange)
        ));
        assert!(matches!(
            body_step(Ok(Some(())), holds(true)),
            BodyStep::Apply(())
        ));
        assert_eq!(asked.get(), 2);
        assert!(matches!(
            body_step::<()>(Ok(None), holds(true)),
            BodyStep::Done(PresentOutcome::NoText)
        ));
        assert!(matches!(
            body_step::<()>(Err(Error::Other("unreadable".into())), holds(true)),
            BodyStep::Done(PresentOutcome::Failed(_))
        ));
        assert_eq!(asked.get(), 2);
    }

    #[test]
    fn a_known_file_never_takes_the_text_of_another_one_that_came_to_its_path() {
        // As when one stick is swapped for another while PM reads: the document is the first one's,
        // and the text that was read may be the second one's.
        let (_store, state, tracked, path, id, _) = filed_file("notes.txt");
        let listed = arriving(&folder_at(tracked.path()), &path);
        assert_eq!(listed.source_id, id);
        let step = || {
            let read = std::fs::read_to_string(&path).unwrap();
            body_step(Ok(Some(read)), || holds_its_id(&listed, tracked.path()))
        };
        assert!(matches!(step(), BodyStep::Apply(text) if text == TEXT));
        let _held = hold(&path);
        save_by_replace(&path, "other.tmp", "The other stick's. Invented.\n");
        let known = known_item(&state.conn().unwrap(), &listed.source_id).unwrap();
        assert!(known.is_some(), "a file PM knows");
        assert!(matches!(step(), BodyStep::Done(PresentOutcome::NoChange)));
    }

    #[test]
    fn adoptions_ask_the_drive_before_they_take_the_store() {
        // A network share that has gone answers after a long wait, and whatever needs the store
        // meanwhile, the window's own commands among them, must not wait with it.
        let (_store, state, tracked, _old, files) = replaced_while_closed(3);
        let key = folder_key(tracked.path());
        let known = known_now(&state, &key);
        let holders = path_holders(&state.conn().unwrap(), &key, None).unwrap();
        let owed = plan_adoptions(&files, &known, &holders, |_, _| true);
        let asked = std::cell::Cell::new(0);
        let done = adopt_chunk(&state, &owed, |new| {
            assert!(state.db.try_lock().is_ok(), "the store waits for {new}");
            asked.set(asked.get() + 1);
            // The second one's path was given another file since.
            new != owed[1].1
        })
        .unwrap()
        .expect("no Rebuild runs");
        assert_eq!(asked.get(), 3);
        let moved: Vec<&String> = done.iter().map(|(new, _)| new).collect();
        assert_eq!(moved, [&owed[0].1, &owed[2].1]);
    }

    #[test]
    fn a_folder_whose_last_walk_was_large_is_not_walked_again_on_the_watchers_route() {
        // During a large folder's first sync its documents lag its files by hours, so a count of
        // documents says small while every walk lists tens of thousands. The walk's own size counts
        // too: the first save by replace walks, the next waits for the folder's walk (L3).
        let (_store, state, tracked, first, _, first_doc) = filed_file("first.txt");
        let root = tracked.path().to_path_buf();
        let second = root.join("second.txt");
        std::fs::write(&second, TEXT).unwrap();
        let second_old = id_at(&root, &second);
        let second_doc = {
            let conn = state.conn().unwrap();
            filed(&conn, &second_old, &second)
        };
        let folder = folder_at(&root);
        let walks = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = walks.clone();
        // Whether the folder holds the extra files: emptied later, as when a large subfolder goes.
        let large = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let still_large = large.clone();
        let mut presence = Presence::with_walker(Box::new(move |root, exclude| {
            seen.fetch_add(1, Ordering::SeqCst);
            let (mut files, truncated) = walk(root, exclude);
            if still_large.load(Ordering::SeqCst) {
                files.extend((0..PRESENCE_WALK_MAX).map(|i| LocalFile {
                    source_id: format!("local:fx:{i}"),
                    abs_path: root.join(format!("fx-{i}.txt")),
                    rel_path: format!("fx-{i}.txt"),
                    size: 1,
                }));
            }
            (files, truncated)
        }));
        let _one = hold(&first);
        save_by_replace(&first, "first.txt.tmp", "Revised. Invented.\n");
        let arrival = plan_arrival(
            &state,
            &folder,
            &arriving(&folder, &first),
            Instant::now(),
            &mut presence,
        )
        .unwrap();
        assert!(matches!(arrival, Arrival::Adopted(_)), "{arrival:?}");
        let _two = hold(&second);
        save_by_replace(&second, "second.txt.tmp", "Revised. Invented.\n");
        let arrival = plan_arrival(
            &state,
            &folder,
            &arriving(&folder, &second),
            Instant::now(),
            &mut presence,
        )
        .unwrap();
        assert!(matches!(arrival, Arrival::Deferred), "{arrival:?}");
        assert_eq!(walks.load(Ordering::SeqCst), 1);
        assert_eq!(id_of(&state, second_doc), second_old);
        assert_ne!(id_of(&state, first_doc), id_of(&state, second_doc));

        // The size counts for fifteen minutes from its walk, then no longer (L-B): the folder has
        // shrunk meanwhile, and a save there a quarter of an hour on is walked for and continued.
        let walked = presence.sizes[&folder.key].0;
        let window = PRESENCE_SIZE_KEPT - Duration::from_secs(1);
        assert!(presence.last_size(&folder.key, walked + window) as i64 > PRESENCE_WALK_MAX);
        assert_eq!(
            presence.last_size(&folder.key, walked + PRESENCE_SIZE_KEPT),
            0
        );
        large.store(false, Ordering::SeqCst);
        let later = walked + PRESENCE_SIZE_KEPT;
        let arrival = plan_arrival(
            &state,
            &folder,
            &arriving(&folder, &second),
            later,
            &mut presence,
        )
        .unwrap();
        assert!(matches!(arrival, Arrival::Adopted(_)), "{arrival:?}");
        assert_eq!(walks.load(Ordering::SeqCst), 2);
        assert_ne!(id_of(&state, second_doc), second_old);
        assert_eq!(presence.last_size(&folder.key, later), 2, "small again");
    }

    #[test]
    #[cfg(unix)]
    fn a_link_to_a_file_in_the_folder_is_not_listed_and_its_document_follows_the_target() {
        // A link and its target share the target's OS id. Listed both, the walk handed the document
        // the link's path and the target's in turn, its title with them; while it named the link, a
        // save of the target by replace found no document at its path and made a second one, and the
        // next walk swept the filed one to "Source missing". The walk lists the target only, as the
        // watcher does, and a document stored at the link's path moves to the target's, same id.
        let (_store, state, tracked, target, id, doc) = filed_file("notes.txt");
        let root = tracked.path();
        let link = root.join("link.txt");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        {
            let conn = state.conn().unwrap();
            for table in ["documents", "document_locations"] {
                conn.execute(
                    &format!("UPDATE {table} SET external_ref = ?2 WHERE source_id = ?1"),
                    params![id, link.to_string_lossy()],
                )
                .unwrap();
            }
        }
        let files = walk(root, &[]).0;
        assert_eq!(
            files
                .iter()
                .map(|f| (f.rel_path.as_str(), f.source_id.as_str()))
                .collect::<Vec<_>>(),
            vec![("notes.txt", id.as_str())]
        );
        let known = known_now(&state, &folder_key(root));
        let plan = plan_file(known.get(&id), &target.to_string_lossy(), None);
        assert_eq!(
            plan.renamed_to.as_deref(),
            Some(target.to_string_lossy().as_ref())
        );
        assert_eq!(id_of(&state, doc), id);
        // The watcher agrees: the link is not a file it reconciles, and a removal reported for it
        // spares the document, whose file is the link's target.
        let folder = folder_at(root);
        assert!(arriving_file(&link, &folder).is_none());
        let (first, missing) =
            plan_removal(&state, &folder, &link, Instant::now(), &mut counted().0).unwrap();
        assert!(first.is_none() && missing.is_empty(), "{missing:?}");
        // A link pointing out of the folder, a link to a directory and a broken link: none listed,
        // by the walk or the watcher, and none makes the walk incomplete.
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("away.txt"), TEXT).unwrap();
        std::os::unix::fs::symlink(outside.path().join("away.txt"), root.join("away.txt")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("elsewhere")).unwrap();
        std::os::unix::fs::symlink(root.join("gone.txt"), root.join("broken.txt")).unwrap();
        let (files, truncated) = walk(root, &[]);
        assert!(!truncated);
        assert_eq!(files.len(), 1);
        for name in ["away.txt", "elsewhere", "broken.txt"] {
            assert!(arriving_file(&root.join(name), &folder).is_none(), "{name}");
        }
    }

    #[test]
    #[cfg(unix)]
    fn a_link_to_a_file_the_walk_does_not_list_keeps_its_document_at_the_link() {
        // v3.169.1 listed a link to a file at its own path, under its target's OS id. Where the walk
        // never lists the target (git-annex keeps it under `.git`; an excluded subfolder; a name PM
        // does not read), that document was stable at the link, and must stay so: no flip to the
        // target, no "Source missing" while the file opens fine. The walk and the watcher list the
        // link where they list no target, and a save of the target by replace continues the
        // document there (L-A).
        let store = tempfile::tempdir().unwrap();
        let state = route_state(store.path());
        let tracked = tempfile::tempdir().unwrap();
        let root = tracked.path();
        let key = track(&state, root);
        {
            let conn = state.conn().unwrap();
            let scope = serde_json::to_string(&LocalScope {
                root: root.to_string_lossy().to_string(),
                exclude: vec!["skip".to_string()],
                ..LocalScope::default()
            })
            .unwrap();
            conn.execute(
                "UPDATE connector_sources SET folder_ids = ?2 WHERE id = ?1",
                params![folder_source_id(&key), scope],
            )
            .unwrap();
        }
        let folder = LocalRoot {
            key: key.clone(),
            root: root.to_path_buf(),
            exclude: vec!["skip".to_string()],
        };
        let mut links = Vec::new();
        for (target, link) in [
            (".git/annex/objects/notes.txt", "annexed.txt"),
            ("skip/away.txt", "kept.txt"),
            ("data/blob", "blob.txt"),
        ] {
            let (target, link) = (root.join(target), root.join(link));
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::write(&target, TEXT).unwrap();
            std::os::unix::fs::symlink(&target, &link).unwrap();
            let id = source_id_for(&key, &file_identity(&target, root));
            let doc = {
                let conn = state.conn().unwrap();
                filed(&conn, &id, &link)
            };
            links.push((target, link, id, doc));
        }
        for _ in 0..2 {
            let w = gather_folder(&state, &key, &walk)
                .unwrap()
                .expect("tracked");
            assert!(!w.truncated);
            assert_eq!(w.plan, WalkPlan::default(), "nothing is swept");
            for (_, link, id, doc) in &links {
                let listed = w.files.iter().find(|f| &f.source_id == id).expect("listed");
                assert_eq!(&listed.abs_path, link);
                let plan = plan_file(w.known.get(id), &link.to_string_lossy(), None);
                assert!(plan.renamed_to.is_none() && !plan.came_back);
                assert_eq!(&id_of(&state, *doc), id);
                // The watcher lists the link as the walk does, and a removal reported for it
                // spares the document while the link is there.
                assert_eq!(arriving_file(link, &folder).as_ref(), Some(listed));
                let (first, missing) =
                    plan_removal(&state, &folder, link, Instant::now(), &mut counted().0).unwrap();
                assert!(first.is_none() && missing.is_empty(), "{missing:?}");
            }
        }
        let (target, _, old, doc) = &links[0];
        let _held = hold(target);
        save_by_replace(target, "notes.txt.tmp", "Revised. Invented.\n");
        let w = gather_folder(&state, &key, &walk)
            .unwrap()
            .expect("tracked");
        let new = source_id_for(&key, &file_identity(target, root));
        assert_ne!(&new, old);
        assert!(w.adopted.contains_key(&new), "{:?}", w.adopted.keys());
        assert_eq!(id_of(&state, *doc), new);
        assert_eq!(documents(&state), 3);
    }

    // --- a drive that comes back under a new device number (#1212) -----------------------------
    //
    // The device number is part of the id PM stores, so a document filed under an id that names
    // another volume is what a renumbered drive looks like to the next real walk. On Windows such an id
    // is another drive's, and only the bytes count, so the tests that expect a drive to be recognised
    // run on Linux and macOS alone.

    /// `id` as it was on the volume `volume`, the file on it unchanged.
    fn on_volume(id: &str, volume: &str) -> String {
        let (folder, file) = id.rsplit_once(":f").expect("the volume gives ids");
        let (now, inode) = file.split_once('-').unwrap();
        format!("{folder}:f{}{volume}-{inode}", &now[..1])
    }

    const DAY: i64 = 24 * 3_600;

    /// `path` holding `text`, last saved `days` before a fixed moment.
    fn saved(path: &Path, text: &str, days: i64) {
        saved_at(path, text, -days * DAY);
    }

    /// `path` holding `text`, last saved `secs` after that moment.
    fn saved_at(path: &Path, text: &str, secs: i64) {
        std::fs::write(path, text).unwrap();
        let file = std::fs::File::options().write(true).open(path).unwrap();
        let at = Duration::from_secs((1_790_000_000 + secs) as u64);
        file.set_modified(std::time::UNIX_EPOCH + at).unwrap();
    }

    /// Whether each file found in a folder went on with its document, when PM read the files `before`
    /// on another volume and finds `now` there, on a whole walk: a name, how much later than before it
    /// was saved, and whether its text changed. A file of `before` that isn't in `now` is gone.
    #[cfg(unix)]
    fn went_on(before: &[&str], now: &[(&str, i64, bool)]) -> Vec<bool> {
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let mut docs = HashMap::new();
        for name in before {
            let path = root.join(name);
            saved_at(&path, &format!("{name}. Invented.\n"), 0);
            docs.insert(*name, read_on(&state, root, &path, "dead1"));
        }
        for name in before {
            match now.iter().find(|(n, ..)| n == name) {
                None => std::fs::remove_file(root.join(name)).unwrap(),
                Some((_, later, changed)) => {
                    let text = if *changed { "Another text" } else { *name };
                    saved_at(&root.join(name), &format!("{text}. Invented.\n"), *later);
                }
            }
        }
        let w = sync_from(&state, &key, true);
        now.iter()
            .map(|(name, ..)| {
                let went_on = continued(&state, &w, &root.join(name));
                assert!(went_on.is_none() || went_on == Some(docs[name]));
                went_on.is_some()
            })
            .collect()
    }

    /// The file at `path` filed as PM last read it, on the volume `volume`: its own bytes and time.
    fn read_on(state: &AppState, root: &Path, path: &Path, volume: &str) -> i64 {
        let id = on_volume(&id_at(root, path), volume);
        let conn = state.conn().unwrap();
        let doc = filed(&conn, &id, path);
        let mut place = crate::locations::list(&conn, doc).unwrap().remove(0);
        place.source_modified_at = Some(ingest::iso_from_mtime(&conn, path).unwrap());
        place.source_content_hash = Some(ingest::hex_digest(&std::fs::read(path).unwrap()));
        crate::locations::record(&conn, doc, &place).unwrap();
        doc
    }

    /// [`read_on`], and "Source missing" since: another drive was read whole at the same place.
    fn missing_on(state: &AppState, root: &Path, path: &Path, volume: &str) -> i64 {
        let doc = read_on(state, root, path, volume);
        let id = id_of(state, doc);
        let conn = state.conn().unwrap();
        crate::locations::set_state(&conn, &id, index_only::SourceState::SourceMissing).unwrap();
        doc
    }

    /// The folder's drive was pulled out while PM ran: every location of the folder says the same.
    #[cfg(unix)]
    fn unplug(state: &AppState, key: &str) {
        let conn = state.conn().unwrap();
        let away = index_only::SourceState::Unreachable;
        crate::locations::set_source_state(&conn, &folder_source_id(key), away).unwrap();
    }

    /// A store, and a tracked folder on a drive.
    fn drive() -> (tempfile::TempDir, AppState, tempfile::TempDir, String) {
        let store = tempfile::tempdir().unwrap();
        let state = route_state(store.path());
        let tracked = tempfile::tempdir().unwrap();
        let key = track(&state, tracked.path());
        (store, state, tracked, key)
    }

    fn sync_from(state: &AppState, key: &str, complete: bool) -> FolderWork {
        gather_folder(state, key, &|root, exclude| {
            let (files, truncated) = walk(root, exclude);
            (files, truncated || !complete)
        })
        .unwrap()
        .expect("tracked")
    }

    /// The document the reconcile will take the file at `path` for, or `None` when it goes in as new;
    /// an old document must have kept its filing.
    fn continued(state: &AppState, w: &FolderWork, path: &Path) -> Option<i64> {
        let file = w.files.iter().find(|f| f.abs_path == path).expect("listed");
        w.known.get(&file.source_id)?;
        let conn = state.conn().unwrap();
        let (doc, project, tags): (i64, String, String) = conn
            .query_row(
                "SELECT id, project, tags FROM documents WHERE source_id = ?1",
                [&file.source_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            (project.as_str(), tags.as_str()),
            ("Birchfield", "[\"garden\"]")
        );
        Some(doc)
    }

    #[test]
    fn an_id_names_the_volume_its_file_is_on() {
        for (id, volume) in [
            ("local:k:fi39-1a2b", Some("i39")),
            ("local:k:fl5e3a-10", Some("l5e3a")),
            ("local:k:fh9c5e3a-10", Some("h9c5e3a")),
            ("local:k:p0123456789abcdef01234567", None),
            ("local:k:fi39", None),
            ("local:k:f-1a", None),
            ("local:k:fi39-", None),
            ("local:k:", None),
            ("fi39-1a", None),
        ] {
            assert_eq!(volume_of(id), volume, "{id}");
        }
        assert!(other_volume("local:k:fi39-1", "local:k:fi3a-1"));
        assert!(!other_volume("local:k:fi39-1", "local:k:fi39-2"));
        // An id that names no volume is weighed as it always was.
        assert!(!other_volume("local:k:fi39-1", "local:k:pabc"));
    }

    #[test]
    fn a_renumbered_drive_pm_cannot_read_whole_keeps_the_documents_of_unchanged_files() {
        // Every id is new and an absence proves nothing (I-09.3), but the same bytes at the same path
        // do. The second file has a new number of its own too, as exFAT and FAT give one per mount.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let (a, b) = (root.join("a.txt"), root.join("b.txt"));
        saved(&a, "Beds. Invented.\n", 9);
        saved(&b, "Paths. Invented.\n", 9);
        let doc_a = read_on(&state, root, &a, "dead1");
        let doc_b = {
            let conn = state.conn().unwrap();
            let id = format!(
                "{}-beef",
                on_volume(&id_at(root, &b), "dead1")
                    .rsplit_once('-')
                    .unwrap()
                    .0
            );
            let doc = filed(&conn, &id, &b);
            conn.execute(
                "UPDATE document_locations SET source_content_hash = ?2 WHERE document_id = ?1",
                params![doc, ingest::hex_digest(&std::fs::read(&b).unwrap())],
            )
            .unwrap();
            doc
        };
        let w = sync_from(&state, &key, false);
        assert_eq!(continued(&state, &w, &a), Some(doc_a));
        assert_eq!(continued(&state, &w, &b), Some(doc_b));
        assert_eq!(documents(&state), 2);
        assert_eq!(w.plan, WalkPlan::default());
    }

    #[test]
    fn a_changed_or_never_read_file_on_a_renumbered_drive_pm_cannot_read_whole_is_a_new_one() {
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let (changed, unread) = (root.join("changed.txt"), root.join("unread.txt"));
        saved(&changed, "Before. Invented.\n", 9);
        saved(&unread, "Unread. Invented.\n", 9);
        read_on(&state, root, &changed, "dead1");
        let doc = read_on(&state, root, &unread, "dead1");
        {
            let conn = state.conn().unwrap();
            conn.execute(
                "UPDATE document_locations SET source_content_hash = NULL WHERE document_id = ?1",
                [doc],
            )
            .unwrap();
        }
        saved(&changed, "After. Invented.\n", 1);
        let w = sync_from(&state, &key, false);
        assert!(w.adopted.is_empty());
        assert_eq!(continued(&state, &w, &changed), None);
        assert_eq!(continued(&state, &w, &unread), None);
        assert!(w.plan.sweep.is_empty(), "an incomplete walk marks nothing");
    }

    #[test]
    fn another_drive_with_the_same_file_names_takes_over_no_document() {
        // Read whole, but another drive at the same place: its times are its own. Only the file that
        // is the same to the byte continues a document.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let [plan, notes, licence] = ["plan.txt", "notes.txt", "licence.txt"].map(|n| root.join(n));
        for p in [&plan, &notes, &licence] {
            saved(p, "The first drive's. Invented.\n", 9);
        }
        let first = [&plan, &notes, &licence].map(|p| read_on(&state, root, p, "dead1"));
        let ids = first.map(|d| id_of(&state, d));
        saved(&plan, "The other drive's plan. Invented.\n", 3);
        saved(&notes, "The other drive's notes. Invented.\n", 3);
        saved(&licence, "The first drive's. Invented.\n", 3);

        let w = sync_from(&state, &key, true);
        assert_eq!(continued(&state, &w, &plan), None);
        assert_eq!(continued(&state, &w, &notes), None);
        assert_eq!(continued(&state, &w, &licence), Some(first[2]));
        let mut missing = vec![ids[0].clone(), ids[1].clone()];
        missing.sort();
        assert_eq!(w.plan.sweep, missing, "the first drive's own go missing");
    }

    #[test]
    #[cfg(unix)]
    fn two_drives_used_in_turn_at_one_place_each_get_their_own_documents_back() {
        // The first drive's documents are missing and the other's are live. The first drive returns
        // under a third number: its documents continue, though a live one ranks first, and though
        // the other drive's copy of `shared.txt` has the very bytes this one has now.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let paths = ["plan.txt", "notes.txt", "shared.txt"].map(|n| root.join(n));
        let mut own = Vec::new();
        for p in &paths {
            saved(p, "The first drive's. Invented.\n", 9);
            own.push(missing_on(&state, root, p, "dead1"));
        }
        let mut others = Vec::new();
        for p in &paths {
            let shared = p.ends_with("shared.txt");
            let text = if shared {
                "Edited on both. Invented.\n"
            } else {
                "The other's. Invented.\n"
            };
            saved(p, text, 3);
            others.push(id_of(&state, read_on(&state, root, p, "dead2")));
        }
        for p in &paths[..2] {
            saved(p, "The first drive's. Invented.\n", 9);
        }
        saved(&paths[2], "Edited on both. Invented.\n", 1);

        let w = sync_from(&state, &key, true);
        for (p, doc) in paths.iter().zip(&own) {
            assert_eq!(continued(&state, &w, p), Some(*doc), "{}", p.display());
        }
        others.sort();
        assert_eq!(w.plan.sweep, others, "the drive that was taken out");
    }

    #[test]
    fn a_drive_back_under_the_number_another_one_had_last_gets_its_own_documents_back() {
        // The other drive's documents then look like files of this volume that were replaced, and they
        // are the live ones.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let paths = ["plan.txt", "notes.txt"].map(|n| root.join(n));
        let mut own = Vec::new();
        for p in &paths {
            saved(p, "The first drive's. Invented.\n", 9);
            own.push(missing_on(&state, root, p, "dead1"));
        }
        let mut others = Vec::new();
        for (i, p) in paths.iter().enumerate() {
            let this_volume = id_at(root, p).rsplit_once('-').unwrap().0.to_string();
            let conn = state.conn().unwrap();
            let id = format!("{this_volume}-beef{i}");
            filed(&conn, &id, p);
            others.push(id);
        }
        let w = sync_from(&state, &key, true);
        for (p, doc) in paths.iter().zip(&own) {
            assert_eq!(continued(&state, &w, p), Some(*doc), "{}", p.display());
        }
        assert_eq!(w.plan.sweep, others);
    }

    #[test]
    #[cfg(unix)]
    fn a_file_edited_elsewhere_does_not_go_by_the_number_its_drive_came_back_under() {
        // The same, and the plan was edited. Neither document has its time, and PM knows no file on the
        // drive yet, so the number says nothing for the other drive's document, live though it is.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let paths = ["plan.txt", "1.txt", "2.txt"].map(|n| root.join(n));
        let own = paths.clone().map(|p| {
            saved(&p, "The first drive's. Invented.\n", 9);
            missing_on(&state, root, &p, "dead1")
        });
        saved(&paths[0], "The other's. Invented.\n", 3);
        let other = replaced_at(&state, root, &paths[0]);
        let other = id_of(&state, other);
        saved(&paths[0], "Edited elsewhere. Invented.\n", 1);
        let w = sync_from(&state, &key, true);
        for (p, doc) in paths.iter().zip(own) {
            assert_eq!(continued(&state, &w, p), Some(doc), "{}", p.display());
        }
        assert_eq!(w.plan.sweep, [other]);
    }

    #[test]
    #[cfg(unix)]
    fn a_file_edited_while_its_drive_was_away_keeps_its_document_when_the_drive_is_the_same() {
        // Bobby, 24-12-2026 (and his rule of 10 December): told apart from another drive by the
        // files whose times didn't move.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let paths = ["a.txt", "b.txt", "c.txt"].map(|n| root.join(n));
        let docs = paths.clone().map(|p| {
            saved(&p, "Before. Invented.\n", 9);
            read_on(&state, root, &p, "dead1")
        });
        saved(&paths[2], "Edited elsewhere. Invented.\n", 1);
        let w = sync_from(&state, &key, true);
        for (p, doc) in paths.iter().zip(docs) {
            assert_eq!(continued(&state, &w, p), Some(doc));
        }
        assert_eq!(w.plan, WalkPlan::default());
        assert_eq!(documents(&state), 3);
    }

    #[test]
    #[cfg(unix)]
    fn a_stick_with_one_document_keeps_it_when_it_was_edited_on_another_computer() {
        assert_eq!(went_on(&["a.txt"], &[("a.txt", DAY, true)]), [true]);
        // Older than what PM read is no edit.
        assert_eq!(went_on(&["a.txt"], &[("a.txt", -DAY, true)]), [false]);
    }

    #[test]
    #[cfg(unix)]
    fn a_stick_with_two_documents_keeps_both_when_one_was_edited_on_another_computer() {
        let now = [("a.txt", 0, false), ("b.txt", DAY, true)];
        assert_eq!(went_on(&["a.txt", "b.txt"], &now), [true, true]);
    }

    #[test]
    #[cfg(unix)]
    fn a_stick_whose_every_time_moved_keeps_the_documents_of_unchanged_files() {
        // FAT stores local time, so a clock change or another time zone moves every file's time.
        let now = [
            ("a.txt", 3_600, false),
            ("b.txt", 3_600, false),
            ("c.txt", DAY, true),
        ];
        let names = ["a.txt", "b.txt", "c.txt"];
        assert_eq!(went_on(&names, &now), [true, true, false]);
    }

    #[test]
    #[cfg(unix)]
    fn the_same_bytes_do_not_make_two_drives_one() {
        // Two sticks with one pack downloaded to each, on two days: those files are the same, the
        // person's own notes on each are not.
        let pack = ["1.txt", "2.txt", "3.txt", "notes.txt"];
        let later = 6 * DAY + 13;
        let now = [
            ("1.txt", later, false),
            ("2.txt", later, false),
            ("3.txt", later, false),
            ("notes.txt", later, true),
        ];
        assert_eq!(went_on(&pack, &now), [true, true, true, false]);
        // Nor does one licence with nothing gone and nothing older.
        assert_eq!(went_on(&pack[2..], &now[2..]), [true, false]);
    }

    #[test]
    #[cfg(unix)]
    fn a_drive_that_lacks_a_file_or_holds_an_older_one_is_another_drive() {
        // One file is the same on both, its time included: a handout copied to each. Alone it says
        // no more than the one file that differs.
        let names = ["handout.txt", "plan.txt", "notes.txt"];
        let handout = ("handout.txt", 0, false);
        let lacks = [handout, ("plan.txt", DAY, true)];
        assert_eq!(went_on(&names, &lacks), [true, false]);
        let older = [handout, ("plan.txt", -DAY, true)];
        assert_eq!(went_on(&names[..2], &older), [true, false]);
        // Two that differ outweigh it.
        let more = [handout, ("plan.txt", DAY, true), ("notes.txt", DAY, true)];
        assert_eq!(went_on(&names, &more), [true, false, false]);
    }

    #[test]
    fn a_drive_and_its_copy_used_in_turn_each_keep_their_own_edited_file() {
        // The copy is back. It could also be the first drive with `b.txt` edited, but its own document
        // knows this very file.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let (a, b) = (root.join("a.txt"), root.join("b.txt"));
        saved(&a, "On both. Invented.\n", 9);
        saved(&b, "The first drive's. Invented.\n", 9);
        read_on(&state, root, &a, "dead1");
        read_on(&state, root, &b, "dead1");
        saved(&b, "The copy's. Invented.\n", 3);
        let own = missing_on(&state, root, &b, "dead2");
        let w = sync_from(&state, &key, true);
        assert_eq!(continued(&state, &w, &b), Some(own));
    }

    #[test]
    fn files_put_on_a_drive_pm_already_knows_do_not_make_it_another_one() {
        // The other drive's two documents, and this drive with a file PM knows on it: its copy of
        // the handout and a list of its own are new here.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let [handout, list, known] = ["handout.txt", "list.txt", "known.txt"].map(|n| root.join(n));
        saved(&handout, "On both. Invented.\n", 9);
        saved(&list, "The other drive's. Invented.\n", 9);
        missing_on(&state, root, &handout, "dead1");
        missing_on(&state, root, &list, "dead1");
        saved(&known, "Known here. Invented.\n", 9);
        {
            let conn = state.conn().unwrap();
            filed(&conn, &id_at(root, &known), &known);
        }
        saved(&list, "This drive's. Invented.\n", 1);
        let w = sync_from(&state, &key, true);
        assert_eq!(continued(&state, &w, &list), None);
    }

    #[test]
    fn the_last_document_left_on_a_drives_old_number_is_not_the_folders_only_one() {
        // The first drive's other file went on with the second drive's (the same bytes). A third
        // drive's file at the path of the one left behind is not its.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let (left, moved) = (root.join("left.txt"), root.join("moved.txt"));
        saved(&left, "The first drive's. Invented.\n", 9);
        saved(&moved, "On the first two. Invented.\n", 9);
        missing_on(&state, root, &left, "dead1");
        read_on(&state, root, &moved, "dead2");
        std::fs::remove_file(&moved).unwrap();
        saved(&left, "The third drive's. Invented.\n", 1);
        let w = sync_from(&state, &key, true);
        assert_eq!(continued(&state, &w, &left), None);
    }

    #[test]
    #[cfg(unix)]
    fn a_move_cut_short_does_not_cost_the_drive_its_documents_the_next_time() {
        // The pre-pass moved the documents, and the sync was stopped (or the drive pulled out) before
        // one file was read again, so PM has no bytes to compare. Under a third number the drive must
        // still be told from another, in a folder PM can't read whole too.
        for complete in [true, false] {
            let (_store, state, tracked, key) = drive();
            let root = tracked.path();
            let paths = ["a.txt", "b.txt", "c.txt"].map(|n| root.join(n));
            let docs = paths.clone().map(|p| {
                saved(&p, "Kept. Invented.\n", 9);
                read_on(&state, root, &p, "dead1")
            });
            let w = sync_from(&state, &key, complete);
            assert_eq!(w.adopted.len(), 3);
            for doc in docs {
                let now = id_of(&state, doc);
                let conn = state.conn().unwrap();
                let next = on_volume(&now, "dead2");
                assert!(index_only::rekey_document(&conn, &now, &next).unwrap());
            }
            saved(&paths[2], "Edited elsewhere. Invented.\n", 1);
            let w = sync_from(&state, &key, complete);
            assert_eq!(continued(&state, &w, &paths[0]), Some(docs[0]));
            assert_eq!(continued(&state, &w, &paths[1]), Some(docs[1]));
            // An edited file is only its document's once the folder was read whole.
            let edited = continued(&state, &w, &paths[2]);
            assert_eq!(edited, complete.then_some(docs[2]));
        }
    }

    #[test]
    #[cfg(unix)]
    fn two_sticks_that_share_handouts_each_get_their_own_files_back() {
        // The handouts are the same files on both sticks, times included, and their documents went
        // with the second stick's. When the first comes back under a third number, most of what is on
        // it fits the second's documents too.
        let mut wrong = Vec::new();
        for (unplugged, edited) in [(false, false), (true, false), (false, true), (true, true)] {
            let (_store, state, tracked, key) = drive();
            let root = tracked.path();
            let own = ["plan.txt", "notes.txt"].map(|n| root.join(n));
            let handouts = ["1.txt", "2.txt", "3.txt"].map(|n| root.join(n));
            let mut second = Vec::new();
            for p in &own {
                saved(p, "The second stick's. Invented.\n", 3);
                second.push(read_on(&state, root, p, "dead2"));
            }
            let first = own.clone().map(|p| {
                saved(&p, "The first stick's. Invented.\n", 9);
                missing_on(&state, root, &p, "dead1")
            });
            let shared = handouts.clone().map(|p| {
                saved(&p, "Handout. Invented.\n", 20);
                read_on(&state, root, &p, "dead2")
            });
            if unplugged {
                unplug(&state, &key);
            }
            if edited {
                saved(&own[1], "The first stick's, edited. Invented.\n", 1);
            }
            let mut out: Vec<String> = second.iter().map(|d| id_of(&state, *d)).collect();
            out.sort();

            let w = sync_from(&state, &key, true);
            let went_on = own.iter().zip(first).chain(handouts.iter().zip(shared));
            let kept = went_on
                .filter(|(p, doc)| continued(&state, &w, p) == Some(*doc))
                .count();
            if kept != 5 || w.plan.sweep != out {
                wrong.push(format!("unplugged: {unplugged}, edited: {edited}: {kept}"));
            }
        }
        assert!(wrong.is_empty(), "{wrong:?}");
    }

    #[test]
    #[cfg(unix)]
    fn a_much_edited_stick_is_not_taken_for_the_other_one_it_shares_handouts_with() {
        // Two of its own three files were edited, or all of them, so it isn't recognised. The other
        // stick's documents fit the handouts, and must not get the edited files.
        for unedited in [1, 0] {
            let (_store, state, tracked, key) = drive();
            let root = tracked.path();
            let own = ["plan.txt", "notes.txt", "todo.txt"].map(|n| root.join(n));
            let handouts = ["1.txt", "2.txt", "3.txt", "4.txt"].map(|n| root.join(n));
            let second = own.clone().map(|p| {
                saved(&p, "The second stick's. Invented.\n", 3);
                read_on(&state, root, &p, "dead2")
            });
            let first = own.clone().map(|p| {
                saved(&p, "The first stick's. Invented.\n", 9);
                missing_on(&state, root, &p, "dead1")
            });
            let shared = handouts.clone().map(|p| {
                saved(&p, "Handout. Invented.\n", 20);
                read_on(&state, root, &p, "dead2")
            });
            for p in &own[unedited..] {
                saved(p, "Edited elsewhere. Invented.\n", 1);
            }
            let left = second.iter().chain(&first[unedited..]);
            let mut left: Vec<String> = left.map(|d| id_of(&state, *d)).collect();
            left.sort();

            let w = sync_from(&state, &key, true);
            for p in &own[unedited..] {
                assert_eq!(continued(&state, &w, p), None, "{unedited}");
            }
            let kept = own[..unedited].iter().zip(first);
            for (p, doc) in kept.chain(handouts.iter().zip(shared)) {
                assert_eq!(continued(&state, &w, p), Some(doc), "{unedited}");
            }
            assert_eq!(w.plan.sweep, left, "{unedited}");
        }
    }

    #[test]
    #[cfg(unix)]
    fn a_stick_gets_its_own_files_back_from_a_number_the_other_one_had_too() {
        // The first stick came back under the number the second one had, so that number has both
        // sticks' documents at the same paths, the first one's live. Now the second one is back.
        for unplugged in [false, true] {
            let (_store, state, tracked, key) = drive();
            let root = tracked.path();
            let paths = ["plan.txt", "notes.txt"].map(|n| root.join(n));
            let first = paths.clone().map(|p| {
                saved(&p, "The first stick's. Invented.\n", 9);
                gone_from(&state, root, &p, "dead2")
            });
            let second = paths.clone().map(|p| {
                saved(&p, "The second stick's. Invented.\n", 3);
                missing_on(&state, root, &p, "dead2")
            });
            if unplugged {
                unplug(&state, &key);
            }
            let mut out = first.map(|d| id_of(&state, d));
            out.sort();
            let w = sync_from(&state, &key, true);
            for (p, doc) in paths.iter().zip(second) {
                assert_eq!(continued(&state, &w, p), Some(doc), "{unplugged}");
            }
            assert_eq!(w.plan.sweep, out, "{unplugged}");
        }
    }

    #[test]
    #[cfg(unix)]
    fn handouts_put_on_a_drive_pm_already_knows_do_not_make_it_the_one_they_came_from() {
        // This drive's plan and notes are known, and differ from the other drive's documents at the
        // same paths. Handouts from there arrive with their times, and a list of this drive's own at a
        // path the other one has a document for. However many handouts, and also when the plan and the
        // notes were edited here since PM read them.
        for (handouts, edited) in [(2, false), (4, false), (4, true)] {
            let case = format!("handouts: {handouts}, edited: {edited}");
            let (_store, state, tracked, key) = drive();
            let root = tracked.path();
            let own = ["plan.txt", "notes.txt"].map(|n| root.join(n));
            let todo = root.join("todo.txt");
            let handouts: Vec<PathBuf> = (0..handouts)
                .map(|n| root.join(format!("{n}.txt")))
                .collect();
            for p in own.iter().chain([&todo]) {
                saved(p, "The other drive's. Invented.\n", 9);
                missing_on(&state, root, p, "dead1");
            }
            let shared: Vec<i64> = handouts
                .iter()
                .map(|p| {
                    saved(p, "Handout. Invented.\n", 20);
                    missing_on(&state, root, p, "dead1")
                })
                .collect();
            for p in &own {
                saved(p, "This drive's. Invented.\n", 3);
                read_on(&state, root, p, &this_volume(root, p));
                if edited {
                    saved(p, "This drive's, edited. Invented.\n", 2);
                }
            }
            saved(&todo, "This drive's own. Invented.\n", 1);
            let w = sync_from(&state, &key, true);
            assert_eq!(continued(&state, &w, &todo), None, "{case}");
            for (p, doc) in handouts.iter().zip(shared) {
                assert_eq!(continued(&state, &w, p), Some(doc), "{case}");
            }
        }
    }

    #[test]
    #[cfg(unix)]
    fn an_edited_file_two_sticks_both_have_a_document_for_is_neithers() {
        // What is on the stick fits both: the first one's own files and the second one's handouts. The
        // one file both have a document for was edited, and can't say which of them this is.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let plan = root.join("plan.txt");
        for (volume, days, others) in [
            ("dead2", 3, ["1.txt", "2.txt"]),
            ("dead1", 9, ["a.txt", "b.txt"]),
        ] {
            saved(&plan, &format!("Of {volume}. Invented.\n"), days);
            read_on(&state, root, &plan, volume);
            for name in others {
                saved(&root.join(name), "Unchanged. Invented.\n", 9);
                read_on(&state, root, &root.join(name), volume);
            }
        }
        saved(&plan, "Edited elsewhere. Invented.\n", 1);
        let w = sync_from(&state, &key, true);
        assert_eq!(continued(&state, &w, &plan), None);
        for name in ["1.txt", "2.txt", "a.txt", "b.txt"] {
            assert!(continued(&state, &w, &root.join(name)).is_some(), "{name}");
        }
    }

    #[test]
    #[cfg(unix)]
    fn a_drive_pm_read_under_two_numbers_before_goes_on_with_the_live_documents() {
        // Before #1212 a drive's documents were made again under each new number, and the older ones
        // are still there, "Source missing". Both sets are of the same files, so nothing speaks for
        // one against the other, and an edited file goes on with the live document of the two.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let paths = ["a.txt", "b.txt", "c.txt"].map(|n| root.join(n));
        for p in &paths {
            saved(p, "Kept. Invented.\n", 9);
            missing_on(&state, root, p, "dead1");
        }
        let live = paths.clone().map(|p| read_on(&state, root, &p, "dead2"));
        saved(&paths[2], "Edited elsewhere. Invented.\n", 1);
        let w = sync_from(&state, &key, true);
        for (p, doc) in paths.iter().zip(live) {
            assert_eq!(continued(&state, &w, p), Some(doc), "{}", p.display());
        }
    }

    #[test]
    fn a_number_written_on_the_drive_names_another_drive_when_it_differs() {
        // Windows reads the number off the volume itself, so the same drive never has a second one:
        // only a file with the very bytes PM read moves. Where the number is given out as the drive is
        // mounted, the edited file is this drive's too. The ids are made up, so this runs on any OS.
        let store = tempfile::tempdir().unwrap();
        let state = route_state(store.path());
        let dir = tempfile::tempdir().unwrap();
        for (was, is, edited_too) in [
            ("fi39", "fi3a", true),
            ("fl5e3a", "fl77b1", false),
            ("fh9c5e3a", "fh9c77b1", false),
        ] {
            let (mut files, mut holders, mut known) = (Vec::new(), Vec::new(), HashMap::new());
            for (i, name) in ["same.txt", "edited.txt"].iter().enumerate() {
                let path = dir.path().join(name);
                saved(&path, "As read. Invented.\n", 9);
                let old = format!("local:k:{was}-1{i}");
                let read = std::fs::metadata(&path).unwrap().modified().unwrap();
                let item = KnownItem {
                    external_ref: Some(path.to_string_lossy().to_string()),
                    modified_at: Some(chrono::DateTime::<chrono::Utc>::from(read).to_rfc3339()),
                    content_hash: Some(ingest::hex_digest(&std::fs::read(&path).unwrap())),
                    source_state: "ok".to_string(),
                    summary_indexed: false,
                };
                known.insert(old.clone(), item);
                holders.push(holder(&old, &path, "ok", i as i64));
                if *name == "edited.txt" {
                    saved(&path, "Changed. Invented.\n", 1);
                }
                files.push(LocalFile {
                    source_id: format!("local:k:{is}-1{i}"),
                    size: path.metadata().unwrap().len(),
                    abs_path: path,
                    rel_path: name.to_string(),
                });
            }
            let moves = allowed_moves(&state, &files, &known, &holders, true).unwrap();
            let moved = |i: usize| {
                let (old, new) = (&holders[i].source_id, &files[i].source_id);
                moves.contains(&(old.as_str(), new.as_str()))
            };
            assert!(moved(0), "{was}");
            assert_eq!(moved(1), edited_too, "{was}");
        }
    }

    /// The number of the volume `path` is on, as [`on_volume`] takes one.
    fn this_volume(root: &Path, path: &Path) -> String {
        volume_of(&id_at(root, path)).expect("the volume gives ids")[1..].to_string()
    }

    /// [`replaced_at`], on the volume the file is on now.
    fn replaced_at(state: &AppState, root: &Path, path: &Path) -> i64 {
        gone_from(state, root, path, &this_volume(root, path))
    }

    /// [`read_on`], of a file of that volume that is gone from there: another one has its path. PM last
    /// read the bytes and the time that are at the path.
    fn gone_from(state: &AppState, root: &Path, path: &Path, volume: &str) -> i64 {
        let doc = read_on(state, root, path, "dead9");
        let old = id_of(state, doc);
        let conn = state.conn().unwrap();
        let place = crate::locations::list(&conn, doc).unwrap().remove(0);
        let volume = on_volume(&old, volume);
        let gone = format!("{}-beef{doc}", volume.rsplit_once('-').unwrap().0);
        assert!(index_only::rekey_document(&conn, &old, &gone).unwrap());
        conn.execute(
            "UPDATE document_locations SET source_content_hash = ?2 WHERE source_id = ?1",
            params![gone, place.source_content_hash],
        )
        .unwrap();
        doc
    }

    #[test]
    fn a_file_copied_over_a_document_on_a_drive_pm_knows_continues_that_document() {
        // The copy kept its time, so it is to the byte and the second what PM read on the other drive.
        // It still replaced this drive's own file.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let [copied, known] = ["copied.txt", "known.txt"].map(|n| root.join(n));
        saved(&copied, "This drive's. Invented.\n", 3);
        let own = replaced_at(&state, root, &copied);
        saved(&copied, "The other drive's. Invented.\n", 9);
        let other = missing_on(&state, root, &copied, "dead1");
        saved(&known, "Known here. Invented.\n", 9);
        {
            let conn = state.conn().unwrap();
            filed(&conn, &id_at(root, &known), &known);
        }
        let w = sync_from(&state, &key, true);
        assert_eq!(continued(&state, &w, &copied), Some(own));
        let other = id_of(&state, other);
        assert!(!w.adopted.values().any(|a| a.from == other));
    }

    #[test]
    fn a_folder_whose_files_were_all_replaced_keeps_the_documents_it_has() {
        // PM knows no file on the volume then, as when another drive is back under this number. The
        // documents an older number left behind are of the same files, and must not take over.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let paths = ["a.txt", "b.txt"].map(|n| root.join(n));
        for p in &paths {
            saved(p, "Put back with its time. Invented.\n", 9);
            missing_on(&state, root, p, "dead1");
        }
        let own = paths.clone().map(|p| replaced_at(&state, root, &p));
        let w = sync_from(&state, &key, true);
        for (p, doc) in paths.iter().zip(own) {
            assert_eq!(continued(&state, &w, p), Some(doc), "{}", p.display());
        }
    }

    #[test]
    fn a_drive_put_back_whole_keeps_its_own_file_when_most_others_match_another_drives() {
        // The handouts have the times PM read on the other drive. The plan has the time PM read here.
        let (_store, state, tracked, key) = drive();
        let root = tracked.path();
        let plan = root.join("plan.txt");
        saved(&plan, "The other drive's. Invented.\n", 9);
        missing_on(&state, root, &plan, "dead1");
        for name in ["1.txt", "2.txt", "3.txt"] {
            saved(&root.join(name), "Handout. Invented.\n", 20);
            missing_on(&state, root, &root.join(name), "dead1");
        }
        saved(&plan, "This drive's. Invented.\n", 3);
        let own = replaced_at(&state, root, &plan);
        let w = sync_from(&state, &key, true);
        assert_eq!(continued(&state, &w, &plan), Some(own));
    }

    #[test]
    fn a_sync_stopped_while_it_weighs_a_drive_moves_nothing_and_marks_nothing_missing() {
        for complete in [true, false] {
            let (_store, state, tracked, key) = drive();
            let root = tracked.path();
            let (path, other) = (root.join("a.txt"), root.join("b.txt"));
            saved(&path, "Same bytes. Invented.\n", 9);
            saved(&other, "Before. Invented.\n", 9);
            let doc = read_on(&state, root, &path, "dead1");
            read_on(&state, root, &other, "dead1");
            let old = id_of(&state, doc);
            // Copied over without its time, so only the bytes can say.
            saved(&path, "Same bytes. Invented.\n", 2);
            saved(&other, "After. Invented.\n", 2);
            state.local_sync_cancel.store(true, Ordering::SeqCst);
            let w = sync_from(&state, &key, complete);
            assert!(w.adopted.is_empty());
            assert_eq!(w.plan, WalkPlan::default(), "complete: {complete}");
            assert!(!w.plan.owes_a_walk(), "Stop starts nothing of its own");
            assert_eq!(id_of(&state, doc), old);
            // The next sync settles it.
            state.local_sync_cancel.store(false, Ordering::SeqCst);
            let w = sync_from(&state, &key, complete);
            assert_eq!(continued(&state, &w, &path), Some(doc));
        }
    }

    #[test]
    fn the_watcher_leaves_a_document_from_another_volume_to_the_folders_walk() {
        // Whether it may move takes evidence the watcher doesn't gather. Neither moved here nor made
        // into a second document, and a removal reported for the path marks nothing.
        for complete in [true, false] {
            let (_store, state, tracked, _key) = drive();
            let folder = folder_at(tracked.path());
            let path = tracked.path().join("notes.txt");
            saved(&path, "Same bytes. Invented.\n", 9);
            let doc = read_on(&state, tracked.path(), &path, "dead1");
            let old = id_of(&state, doc);
            let mut presence = Presence::with_walker(Box::new(move |root, exclude| {
                let (files, truncated) = walk(root, exclude);
                (files, truncated || !complete)
            }));
            let file = arriving(&folder, &path);
            let at = Instant::now();
            let arrival = plan_arrival(&state, &folder, &file, at, &mut presence).unwrap();
            assert!(matches!(arrival, Arrival::Deferred), "{arrival:?}");
            let (first, missing) = plan_removal(&state, &folder, &path, at, &mut presence).unwrap();
            assert!(matches!(first, Some((_, Arrival::Deferred))), "{first:?}");
            assert!(missing.is_empty(), "{missing:?}");
            assert_eq!(id_of(&state, doc), old);
        }
    }

    // --- a folder inside or around a watched one (#1212) ---------------------------------------

    /// A store with nothing tracked, and an empty place on disk to make folders in, by its canonical
    /// path (macOS's temporary folders sit behind a link).
    fn nesting_ground() -> (tempfile::TempDir, AppState, tempfile::TempDir, PathBuf) {
        let store = tempfile::tempdir().unwrap();
        let state = route_state(store.path());
        let ground = tempfile::tempdir().unwrap();
        let top = std::fs::canonicalize(ground.path()).unwrap();
        (store, state, ground, top)
    }

    fn made(dir: PathBuf) -> PathBuf {
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn try_tracking(state: &AppState, dir: &Path) -> Result<String> {
        track_folder(state, &dir.to_string_lossy())
    }

    /// The words `dir` is refused with; it must leave nothing behind in the list.
    fn refused(state: &AppState, dir: &Path) -> String {
        let before = tracked_paths(state);
        let words = try_tracking(state, dir).expect_err("refused").to_string();
        assert_eq!(tracked_paths(state), before);
        words
    }

    fn tracked_paths(state: &AppState) -> Vec<PathBuf> {
        let conn = state.conn().unwrap();
        tracked_roots(&conn)
            .unwrap()
            .into_iter()
            .map(|r| r.root)
            .collect()
    }

    #[test]
    fn nesting_a_folder_inside_a_watched_one_is_refused() {
        let (_store, state, _ground, top) = nesting_ground();
        let docs = made(top.join("docs"));
        try_tracking(&state, &docs).unwrap();
        for inner in [docs.join("work"), docs.join("work").join("2026")] {
            let words = refused(&state, &made(inner));
            assert!(words.contains("this folder is inside it"), "{words}");
            let seen = format!("“docs” ({})", shown_path(&docs.to_string_lossy()));
            assert!(words.contains(&seen), "{words}");
        }
    }

    #[test]
    fn nesting_words_name_a_folder_by_its_path_when_two_share_a_name() {
        let (_store, state, _ground, top) = nesting_ground();
        let outer = made(top.join("docs"));
        try_tracking(&state, &outer).unwrap();
        let words = refused(&state, &made(outer.join("docs")));
        let by_path = format!("“{}”", shown_path(&outer.to_string_lossy()));
        assert_eq!(words.matches(&by_path).count(), 2, "{words}");
        assert!(!words.contains("“docs”"), "{words}");
        // Another watched folder with the outer one's name.
        try_tracking(&state, &made(top.join("elsewhere").join("docs"))).unwrap();
        let words = refused(&state, &made(outer.join("work")));
        assert_eq!(words.matches(&by_path).count(), 2, "{words}");
    }

    #[test]
    fn nesting_words_show_a_windows_path_as_it_is_written() {
        for (canonical, shown) in [
            (r"\\?\C:\Users\Ramit\docs", r"C:\Users\Ramit\docs"),
            (r"\\?\UNC\server\share\docs", r"\\server\share\docs"),
            (r"C:\docs", r"C:\docs"),
            ("/home/ramit/docs", "/home/ramit/docs"),
        ] {
            assert_eq!(shown_path(canonical), shown);
        }
    }

    #[test]
    fn nesting_a_folder_around_a_watched_one_is_refused() {
        let (_store, state, _ground, top) = nesting_ground();
        let work = made(top.join("docs").join("work"));
        try_tracking(&state, &work).unwrap();
        for outer in [top.join("docs"), top.clone()] {
            let words = refused(&state, &outer);
            assert!(words.starts_with("This folder contains “work”"), "{words}");
        }
    }

    #[test]
    fn nesting_a_subfolder_the_outer_one_excludes_is_still_refused() {
        // It can be ticked again later, which would make the pair.
        let (_store, state, _ground, top) = nesting_ground();
        let docs = made(top.join("docs"));
        let private = made(docs.join("private"));
        let key = try_tracking(&state, &docs).unwrap();
        {
            let conn = state.conn().unwrap();
            set_excludes(&conn, &key, &["private".to_string()]).unwrap();
        }
        assert!(refused(&state, &private).contains("Choose subfolders on “docs”"));
        // The row has no such button while PM can't read the folder.
        set_state(&state.conn().unwrap(), &key, "unreachable").unwrap();
        let words = refused(&state, &private);
        assert!(words.ends_with("this folder is inside it."), "{words}");
    }

    #[test]
    fn nesting_a_watched_folder_that_is_not_there_still_refuses_by_its_path() {
        // An unplugged drive's folder has no id to compare; its stored path still says where it is.
        let (_store, state, _ground, top) = nesting_ground();
        let work = made(top.join("drive").join("work"));
        try_tracking(&state, &work).unwrap();
        std::fs::remove_dir(&work).unwrap();
        let words = refused(&state, &top.join("drive"));
        assert!(words.starts_with("This folder contains “work”"), "{words}");
        assert!(words.contains("remove “work” from this list"), "{words}");
    }

    #[test]
    fn nesting_neighbours_the_same_folder_again_and_what_the_walk_skips_are_allowed() {
        let (_store, state, _ground, top) = nesting_ground();
        let a = made(top.join("a"));
        let key = try_tracking(&state, &a).unwrap();
        // The same start is not the same folder.
        try_tracking(&state, &made(top.join("ab"))).unwrap();
        // Adding a watched folder again is how it is reconnected.
        assert_eq!(try_tracking(&state, &a).unwrap(), key);
        let with_separator = format!("{}{}", a.display(), std::path::MAIN_SEPARATOR);
        assert_eq!(track_folder(&state, &with_separator).unwrap(), key);
        // The outer walk never enters these, so nothing is taken in twice, either way round.
        try_tracking(&state, &made(a.join(".notes"))).unwrap();
        try_tracking(&state, &made(a.join("node_modules").join("pkg"))).unwrap();
        let hidden = made(top.join("b").join(".hidden"));
        try_tracking(&state, &hidden).unwrap();
        try_tracking(&state, &top.join("b")).unwrap();
        assert_eq!(tracked_paths(&state).len(), 6);
    }

    #[test]
    #[cfg(unix)]
    fn nesting_sees_through_a_link() {
        let (_store, state, _ground, top) = nesting_ground();
        let docs = made(top.join("docs"));
        let work = made(docs.join("work"));
        let elsewhere = made(top.join("elsewhere"));
        try_tracking(&state, &docs).unwrap();
        let link = |at: PathBuf, to: &Path| {
            std::os::unix::fs::symlink(to, &at).unwrap();
            at
        };
        // A link to a subfolder is that subfolder; a link in the folder to somewhere else is not in it,
        // and the walk never follows one.
        let words = refused(&state, &link(top.join("shortcut"), &work));
        assert!(words.contains("this folder is inside it"), "{words}");
        try_tracking(&state, &link(docs.join("out"), &elsewhere)).unwrap();
    }

    /// Another path to `dir`, not canonicalised, as a bind mount gives one: the paths differ, and only
    /// the folder's id says they are one folder. A link on Linux and macOS, the letter case on Windows.
    fn another_path(dir: &Path) -> PathBuf {
        #[cfg(unix)]
        {
            let link = dir.with_file_name("mount");
            std::os::unix::fs::symlink(dir, &link).unwrap();
            link
        }
        #[cfg(windows)]
        {
            let name = dir.file_name().unwrap().to_string_lossy();
            dir.with_file_name(name.to_uppercase())
        }
    }

    #[test]
    fn nesting_knows_a_watched_folder_by_its_id_under_another_path() {
        let (_store, state, _ground, top) = nesting_ground();
        let docs = made(top.join("docs"));
        let mount = another_path(&docs);
        add_folder(&state.conn().unwrap(), &mount).unwrap();
        let itself = shown_path(&mount.to_string_lossy());
        assert_eq!(
            refused(&state, &docs),
            format!("PM already watches this folder, as {itself}.")
        );
        let words = refused(&state, &made(docs.join("work")));
        assert!(words.contains("this folder is inside it"), "{words}");
        // The other way round: the watched one is under a path inside the new one's.
        let words = refused(&state, &top);
        assert!(words.starts_with("This folder contains"), "{words}");
        try_tracking(&state, &made(top.join("elsewhere"))).unwrap();
    }

    #[test]
    fn nesting_is_worked_out_off_the_lock_and_asks_the_disk_about_a_folder_once() {
        // A network share that has gone answers after a long wait. Whatever needs the store meanwhile,
        // the window's own commands among them, must not wait with it.
        let (_store, state, _ground, top) = nesting_ground();
        let docs = made(top.join("docs"));
        let gone = made(top.join("drive").join("gone"));
        for dir in [&docs, &made(docs.join("work")), &gone] {
            add_folder(&state.conn().unwrap(), dir).unwrap();
        }
        std::fs::remove_dir(&gone).unwrap();
        let asked = std::cell::RefCell::new(Vec::new());
        let asking = |dir: &Path| {
            let free = state.db.try_lock().is_ok();
            assert!(free, "the store waits for {}", dir.display());
            asked.borrow_mut().push(dir.to_path_buf());
            look(dir)
        };
        let each_once = || {
            let mut dirs = asked.take();
            let all = dirs.len();
            dirs.sort();
            dirs.dedup();
            assert_eq!(dirs.len(), all);
            // Nothing above a folder that isn't there.
            assert!(dirs.contains(&gone) && !dirs.contains(&top.join("drive")));
        };
        let rows = list_folders_by(&state, &asking).unwrap();
        let present: Vec<bool> = rows.iter().map(|r| r.present).collect();
        assert_eq!(present, [true, true, false]);
        each_once();
        let new = made(top.join("new"));
        track_folder_by(&state, &new.to_string_lossy(), &asking).unwrap();
        each_once();
    }

    #[test]
    fn nesting_is_judged_again_when_another_folder_was_added_meanwhile() {
        // Two can be added at once, each while the other isn't in the list yet.
        let (_store, state, _ground, top) = nesting_ground();
        try_tracking(&state, &made(top.join("other"))).unwrap();
        let docs = made(top.join("docs"));
        let work = made(docs.join("work"));
        let first = std::cell::Cell::new(true);
        let asking = |dir: &Path| {
            if first.replace(false) {
                add_folder(&state.conn().unwrap(), &docs).unwrap();
            }
            look(dir)
        };
        let words = track_folder_by(&state, &work.to_string_lossy(), &asking).expect_err("refused");
        assert!(words.to_string().contains("this folder is inside it"));
        assert_eq!(tracked_paths(&state).len(), 2);
    }

    #[test]
    #[cfg(any(windows, target_os = "macos"))]
    fn nesting_another_spelling_of_the_letter_case_is_the_same_folder() {
        let (_store, state, _ground, top) = nesting_ground();
        let docs = made(top.join("Docs"));
        made(docs.join("Work"));
        if !top.join("docs").is_dir() {
            return; // a volume that tells the cases apart
        }
        try_tracking(&state, &docs).unwrap();
        refused(&state, &top.join("docs").join("work"));
        // The folder itself, in the other case, is either the same row again or refused, never a second.
        let _ = try_tracking(&state, &top.join("docs"));
        assert_eq!(tracked_paths(&state).len(), 1);
    }

    #[test]
    fn nesting_a_pair_from_before_is_named_until_the_outer_one_leaves_the_inner_one_out() {
        let (_store, state, _ground, top) = nesting_ground();
        let docs = made(top.join("docs"));
        // Written straight into the table, as PM did before it refused them.
        let add = |dir: PathBuf| add_folder(&state.conn().unwrap(), &made(dir)).unwrap();
        let outer = add(docs.clone());
        let inner = add(docs.join("work"));
        let skipped = add(docs.join(".notes"));
        let row = |key: &str| {
            let rows = list_folders(&state).unwrap();
            let row = rows.into_iter().find(|f| f.key == key).unwrap();
            (row.inside, row.twice, row.contains)
        };
        let alone = (None, false, None);
        assert_eq!(row(&inner), (Some(outer.clone()), true, None));
        assert_eq!(row(&outer), (None, false, Some(inner.clone())));
        assert_eq!(row(&skipped), alone);

        // Left out, its files are in once. Neither folder could be added again all the same.
        set_excludes(&state.conn().unwrap(), &outer, &["work".to_string()]).unwrap();
        assert_eq!(row(&inner), (Some(outer.clone()), false, None));
        assert_eq!(row(&outer), (None, false, Some(inner.clone())));
        // Of two around it, the one that takes its files in is the one to name.
        let around = add(top.clone());
        assert_eq!(row(&inner), (Some(around.clone()), true, None));

        for key in [&outer, &around] {
            remove_folder(&state.conn().unwrap(), key).unwrap();
        }
        assert_eq!(row(&inner), alone);
    }
}
