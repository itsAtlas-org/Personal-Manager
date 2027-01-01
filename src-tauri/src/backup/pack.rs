// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Build a `.pmbackup` archive: list the files of a copy of the vault, then stream them
//! through `bundle → zstd(19) → chunked STREAM cipher` into a single file.
//! [`back_up_open_vault`] is the one way that is done for the open vault, from the copy
//! ([`strip::copy_for_leaving`], as the export's) to the finished archive.
//!
//! The write is staged to a temp file in the destination directory and atomically
//! `persist`ed over the final path, so a crash never leaves a half-written archive
//! where a real backup should be.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::{Key, KeyInit, XChaCha20Poly1305};
use chrono::{DateTime, Utc};

use crate::db;
use crate::error::{Error, Result};
use crate::file_copies;
use crate::secret::Secret;
use crate::vault::copy::{files, Copying, Stop};
use crate::vault::kdf;
use crate::vault::{self, KeyMode, MarkdownEncryption, VaultMeta};
use crate::AppState;

use super::strip::{self, Job};
use super::{bundle, format, manifest, naming, BackupPhase, ProgressReader, StoppableReader};

/// zstd compression level — high, since a backup is cold storage and we optimise ratio
/// over speed (the whole run happens in the background).
const ZSTD_LEVEL: i32 = 19;
/// For what doesn't get any smaller.
const ZSTD_LEVEL_QUICK: i32 = 1;
/// Argon2id calibration target for stretching the backup passphrase (~mid of the
/// 250–500 ms unlock band, matching the vault's own creation target).
const KDF_TARGET_MS: u64 = 350;

/// Everything `pack` needs: a copy of a vault, which nobody changes, and what the archive says of it.
pub struct PackInputs {
    /// The folder with the copy's files, and those of them that are packed: neither fewer nor more.
    pub vault_root: PathBuf,
    pub files: files::Listed,
    /// The copy of the store, stripped (archived as `pm.sqlite`).
    pub db_snapshot: PathBuf,
    pub meta: VaultMeta,
    /// The 64-hex SQLCipher key (= hex of the master), embedded so the archive is portable.
    pub db_key_hex: Secret,
    pub app_version: String,
    pub created_at: String,
    /// This machine's cached mod safety list, for the manifest (`manifest::BackupManifest`).
    pub mods_index: Option<manifest::ModsIndex>,
    /// The mods the snapshot holds, read from the snapshot itself by [`super::strip`] so the list
    /// and the rows can't disagree. `None` only for a pack that took no snapshot of a mods-aware
    /// store (the tests that build a bare vault).
    pub mods: Option<Vec<manifest::BackupMod>>,
}

/// One archive member: synthesized bytes (the manifest) or a file on disk, `name` in the folder `root`.
enum Source {
    Bytes {
        path: String,
        data: Vec<u8>,
    },
    File {
        path: String,
        root: PathBuf,
        name: String,
        len: u64,
    },
}

impl Source {
    fn len(&self) -> u64 {
        match self {
            Source::Bytes { data, .. } => data.len() as u64,
            Source::File { len, .. } => *len,
        }
    }
}

/// What a backup needs to know besides the vault that is open.
pub(crate) struct Order {
    /// PM's data folder, where the copy of the vault is made ([`strip::work_dir`]).
    pub data_dir: PathBuf,
    /// Where the archive goes. `None`: beside the copy, under the name it has at a cloud destination.
    pub dest: Option<PathBuf>,
    pub passphrase: zeroize::Zeroizing<String>,
    pub app_version: String,
    pub created_at: DateTime<Utc>,
    pub mods_index: Option<manifest::ModsIndex>,
}

/// An archive that is finished and in its place.
#[derive(Debug)]
pub(crate) struct Archive {
    pub vault_id: String,
    pub path: PathBuf,
    /// The folder the copy was made in goes when this does, and with it an archive packed there.
    _work: tempfile::TempDir,
}

/// Back up the vault that is open: the one way an archive of it is made, for a file the person chose and
/// for the cloud. `report(phase, fraction)` is called as it goes on.
///
/// The vault is copied first, all of one moment and under one key ([`Copying::copy_into`]), and the archive
/// is made of the copy, while anything may happen to the vault. It ends early when it is told to, and while
/// it copies also when another account gets the vault: nothing is left of it then, whatever it had done,
/// and what was at the destination stays there. So too after an error or a panic.
///
/// The copy is gone when this returns, and only the archive is left. A copy that can't be deleted is an
/// error, for a cloud backup before any of it is sent.
///
/// Blocking, and never with the DB guard held. The caller has the slot ([`AppState::claim_backup_slot`])
/// for as long as its run goes on.
pub(crate) fn back_up_open_vault(
    state: &AppState,
    order: Order,
    mut report: impl FnMut(BackupPhase, f32),
) -> Result<Archive> {
    let job = Job::Backup;
    let copying = Copying::start(state, job)?;
    let keeps = strip::Keeps::in_backups(state).map_err(|e| copying.ended_by(e))?;
    // Asked now: once the copy is made, the vault may go to PM in another account.
    let beside = match keeps.has_files() {
        true => folder_beside(state, &order.data_dir).map_err(|e| copying.ended_by(e))?,
        false => None,
    };
    // On disk in PM's own folder, never the OS temp dir (tmpfs, RAM, on many Linux desktops).
    let work = strip::work_dir(&order.data_dir, "pm-backup-", job)?;
    let archive_in = order.dest.as_deref().map_or(work.path(), folder_of);
    // Stripped of what must not leave (D4). The strip is the backup's gate: a copy that couldn't be
    // stripped fails the whole backup.
    let strip::Leaving { mut copied, mods } =
        strip::copy_for_leaving(copying, work.path(), keeps, archive_in, &mut report)?;

    if let Some(beside) = beside {
        let store = db::open_snapshot(&copied.vault.db_path, copied.key.expose())?;
        let to = &copied.vault.vault_root;
        let linked = link_copies(&store, state, &beside, to);
        copied
            .files
            .extend(linked.map_err(|e| strip::say_if_disk_full(e, job))?);
    }

    let vault_id = copied.settings.vault_id.clone();
    let is_here = order.dest.is_none();
    let path = order.dest.unwrap_or_else(|| {
        let stamp = order.created_at.format(naming::STAMP).to_string();
        work.path()
            .join(naming::archive_name(&vault_id, &stamp, &order.app_version))
    });
    let inputs = PackInputs {
        vault_root: copied.vault.vault_root,
        files: copied.files,
        db_snapshot: copied.vault.db_path,
        meta: copied.settings,
        db_key_hex: copied.key,
        app_version: order.app_version,
        created_at: order.created_at.to_rfc3339(),
        mods_index: order.mods_index,
        mods: Some(mods),
    };
    let stop = || state.backup_cancel.load(Ordering::SeqCst);
    let version = format::FORMAT_VERSION;
    pack_as(inputs, &path, &order.passphrase, report, &stop, version)
        .map_err(|e| job.ended_by(state, e))?;
    strip::clear_copy(work.path(), is_here.then_some(path.as_path())).map_err(|e| {
        // An archive the person chose a place for is finished, and in it.
        Error::Other(if is_here {
            format!("{}: {e}, then back up again.", job.lead())
        } else {
            format!("your backup was saved, but {e}.")
        })
    })?;
    Ok(Archive {
        vault_id,
        path,
        _work: work,
    })
}

/// Where the open vault's copies and export files are, with what it brought along from a backup itself.
fn folder_beside(state: &AppState, data_dir: &Path) -> Result<Option<PathBuf>> {
    file_copies::folder_to_read(&*state.conn()?, data_dir)
}

/// Put the copies of cloud files and the export files that `store` (the copy that leaves) names beside it in
/// `to`, and say what they are called in the archive. They are links where the disk has those, so they take
/// no room, and stay as they are whatever PM does with its own. One that isn't in `from` any more isn't in
/// the backup.
fn link_copies(
    store: &rusqlite::Connection,
    state: &AppState,
    from: &Path,
    to: &Path,
) -> Result<Vec<(String, u64)>> {
    let to = to.join(file_copies::IN_A_BACKUP);
    std::fs::create_dir_all(&to)?;
    let mut linked = Vec::new();
    for name in file_copies::names(store)? {
        if state.backup_cancel.load(Ordering::SeqCst) {
            return Err(Job::Backup.stopped(Stop::Asked));
        }
        let (from, to) = (from.join(&name), to.join(&name));
        if std::fs::hard_link(&from, &to).is_err() {
            match std::fs::copy(&from, &to) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
                Ok(_) => {}
            }
        }
        let len = std::fs::metadata(&to)?.len();
        linked.push((format!("{}/{name}", file_copies::IN_A_BACKUP), len));
    }
    Ok(linked)
}

/// The folder a file at `dest` is in.
pub(crate) fn folder_of(dest: &Path) -> &Path {
    let parent = dest.parent().filter(|p| !p.as_os_str().is_empty());
    parent.unwrap_or_else(|| Path::new("."))
}

/// The pack alone, of files nobody is changing.
#[cfg(test)]
pub fn pack(
    inputs: PackInputs,
    dest: &Path,
    passphrase: &str,
    report: impl FnMut(BackupPhase, f32),
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<()> {
    let stop = || cancel.load(std::sync::atomic::Ordering::SeqCst);
    let version = format::FORMAT_VERSION;
    pack_as(inputs, dest, passphrase, report, &stop, version)
}

/// The pack itself, writing container version `format_version` (one this build can read back; only the
/// restore tests ask for another, format 1, to prove a pre-mods archive still restores). `stop` is asked
/// before every read, and once more when everything has been read and before the archive takes its name.
pub(super) fn pack_as(
    inputs: PackInputs,
    dest: &Path,
    passphrase: &str,
    mut report: impl FnMut(BackupPhase, f32),
    stop: &dyn Fn() -> bool,
    format_version: u16,
) -> Result<()> {
    let sources = enumerate_sources(&inputs)?;
    let total: u64 = sources.iter().map(Source::len).sum();

    // Stretch the backup passphrase with a fresh salt; pick a fresh STREAM nonce prefix.
    let salt: [u8; kdf::SALT_LEN] = vault::random_array()?;
    let params = kdf::calibrate(KDF_TARGET_MS);
    let key = kdf::derive_master(passphrase, &salt, &params)?;
    let nonce_prefix: [u8; format::NONCE_PREFIX_LEN] = vault::random_array()?;

    let header = format::Header {
        format_version,
        cipher: format::CIPHER_ID.to_string(),
        kdf: format::KdfBlock {
            params,
            kdf_salt_b64: B64.encode(salt),
        },
        stream_nonce_prefix_b64: B64.encode(nonce_prefix),
        chunk_size: format::DEFAULT_CHUNK_SIZE,
        compression: format::COMPRESSION_ID.to_string(),
        created_at: inputs.created_at.clone(),
    };
    let flags = format::FLAG_DB_KEY_EMBEDDED
        | md_flag(inputs.meta.markdown.encryption)
        | key_mode_flag(inputs.meta.key_mode);

    // Stage in the destination directory so the final `persist` is a same-volume rename.
    let dest_parent = folder_of(dest);
    std::fs::create_dir_all(dest_parent)?;
    let tmp = tempfile::Builder::new()
        .prefix(".pmbackup-")
        .tempfile_in(dest_parent)?;

    {
        let mut file = tmp.as_file().try_clone()?;
        let header_json = format::write_header(&mut file, flags, &header)?;
        let aad = format::aad(header.format_version, flags, &header_json);
        let cipher = XChaCha20Poly1305::new(Key::from_slice(key.as_slice()));
        let aead_w =
            format::ChunkedAeadWriter::new(file, cipher, &nonce_prefix, aad, header.chunk_size)?;
        let mut zstd_w = zstd::stream::write::Encoder::new(aead_w, ZSTD_LEVEL)?;

        bundle::write_header(&mut zstd_w, sources.len() as u32)?;

        let mut done: u64 = 0;
        let mut last_pct: i32 = -1;
        let is_copy = |src: &Source| matches!(src, Source::File { path, .. } if file_copies::is_in_a_backup(path));
        let mut quick = false;
        for src in &sources {
            if is_copy(src) && !quick {
                // Packed and encrypted already. They are last, and a frame of their own: to the reader the
                // frames are one stream.
                let aead_w = zstd_w
                    .finish()
                    .map_err(|e| finish_failed(e, "compression failed"))?;
                zstd_w = zstd::stream::write::Encoder::new(aead_w, ZSTD_LEVEL_QUICK)?;
                quick = true;
            }
            match src {
                Source::Bytes { path, data } => {
                    let inner = &data[..];
                    let mut pr = ProgressReader {
                        inner: StoppableReader { inner, stop },
                        done: &mut done,
                        total,
                        last_pct: &mut last_pct,
                        phase: BackupPhase::Pack,
                        report: &mut report,
                    };
                    bundle::write_entry(&mut zstd_w, path, data.len() as u64, &mut pr)?;
                }
                Source::File {
                    path,
                    root,
                    name,
                    len,
                } => {
                    let inner = files::open_copied(root, name, *len, Job::Backup)?;
                    let mut pr = ProgressReader {
                        inner: StoppableReader { inner, stop },
                        done: &mut done,
                        total,
                        last_pct: &mut last_pct,
                        phase: BackupPhase::Pack,
                        report: &mut report,
                    };
                    bundle::write_entry(&mut zstd_w, path, *len, &mut pr)?;
                }
            }
        }

        let aead_w = zstd_w
            .finish()
            .map_err(|e| finish_failed(e, "compression failed"))?;
        let file = aead_w.finish()?;
        file.sync_all()?;
    }

    if stop() {
        return Err(Error::Other("cancelled".into()));
    }
    tmp.persist(dest)
        .map_err(|e| finish_failed(e.error, "could not save the backup file"))?;
    report(BackupPhase::Pack, 1.0);
    Ok(())
}

/// A failure of the pack's last writes (the final zstd frame, sealed into the last chunk, and the
/// rename into place), worded as `what` ... unless the disk was full. A full disk stays the I/O
/// error so `strip::say_if_disk_full` can say it as one: the last chunk is as likely to hit it as
/// any before it, and a string made of the error would hide its kind.
fn finish_failed(e: std::io::Error, what: &str) -> Error {
    if e.kind() == std::io::ErrorKind::StorageFull {
        Error::Io(e)
    } else {
        Error::Other(format!("{what}: {e}"))
    }
}

/// The archive's members, in their order. The manifest goes first so a restore can read it early; then
/// come the store and the vault's own files, those that were copied ([`files::durable`] says which that are)
/// and not what is in the folder by now. An error if one of them isn't there as it was, before the long part.
fn enumerate_sources(inputs: &PackInputs) -> Result<Vec<Source>> {
    let mut out = Vec::new();

    let m = manifest::BackupManifest {
        schema: manifest_schema(&inputs.meta, &inputs.db_key_hex)?,
        source_vault_id: inputs.meta.vault_id.clone(),
        source_key_mode: key_mode_str(inputs.meta.key_mode).to_string(),
        db_key_hex: inputs.db_key_hex.expose().to_string(),
        source_markdown_encryption: md_str(inputs.meta.markdown.encryption).to_string(),
        app_version: inputs.app_version.clone(),
        created_at: inputs.created_at.clone(),
        mods_index: inputs.mods_index.clone(),
        mods: inputs.mods.clone(),
    };
    let mbytes = serde_json::to_vec(&m)
        .map_err(|e| Error::Other(format!("could not encode the backup manifest: {e}")))?;
    out.push(Source::Bytes {
        path: manifest::MANIFEST_ENTRY.to_string(),
        data: mbytes,
    });

    // The settings, the store, and then the rest of the copy's files. An entry's name is what the file is
    // called in a vault, the store's too (`files::durable` says why that can't be changed lightly).
    for (name, len) in &inputs.files {
        files::open_copied(&inputs.vault_root, name, *len, Job::Backup)?;
    }
    let mut files = inputs.files.clone();
    let settings = files.remove_entry(vault::META_FILENAME);
    let in_the_copy = |(path, len): (String, u64)| Source::File {
        root: inputs.vault_root.clone(),
        name: path.clone(),
        path,
        len,
    };
    out.extend(settings.map(in_the_copy));
    let store = &inputs.db_snapshot;
    let called = store.file_name().unwrap_or_default();
    out.push(Source::File {
        path: vault::DB_FILENAME.to_string(),
        root: folder_of(store).to_path_buf(),
        name: called.to_string_lossy().into_owned(),
        len: std::fs::metadata(store)?.len(),
    });
    let (copies, files): (Vec<_>, Vec<_>) = files
        .into_iter()
        .partition(|(name, _)| file_copies::is_in_a_backup(name));
    out.extend(files.into_iter().chain(copies).map(in_the_copy));
    Ok(out)
}

fn key_mode_str(mode: KeyMode) -> &'static str {
    match mode {
        KeyMode::Device => "device",
        KeyMode::Passphrase => "passphrase",
    }
}

fn md_str(enc: MarkdownEncryption) -> &'static str {
    match enc {
        MarkdownEncryption::None => "none",
        MarkdownEncryption::XChaCha20Poly1305 => "xchacha20poly1305",
    }
}

fn manifest_schema(meta: &VaultMeta, db_key_hex: &Secret) -> Result<u32> {
    let master = vault::master_from_db_key_hex(db_key_hex.expose())?;
    let encrypts = vault::MarkdownCipher::from_meta(meta, &master).encryption_on();
    Ok(match meta.key_mode {
        KeyMode::Device if encrypts => manifest::SCHEMA_PRIVATE_ENCRYPTED,
        _ => manifest::SCHEMA,
    })
}

fn md_flag(enc: MarkdownEncryption) -> u16 {
    match enc {
        MarkdownEncryption::None => 0,
        MarkdownEncryption::XChaCha20Poly1305 => format::FLAG_SOURCE_MD_ENCRYPTED,
    }
}

fn key_mode_flag(mode: KeyMode) -> u16 {
    match mode {
        KeyMode::Device => 0,
        KeyMode::Passphrase => format::FLAG_SOURCE_KEY_MODE_PASSPHRASE,
    }
}

#[cfg(test)]
mod tests {
    use std::fs::File;
    use std::sync::atomic::AtomicBool;

    use super::*;

    #[test]
    fn a_full_disk_at_the_last_write_stays_a_full_disk_for_the_pack_s_caller() {
        use std::io::{Error as IoError, ErrorKind};
        let full = finish_failed(IoError::from(ErrorKind::StorageFull), "compression failed");
        assert!(
            matches!(&full, Error::Io(e) if e.kind() == ErrorKind::StorageFull),
            "{full:?}"
        );
        // The wording the user sees is the full-disk one, whichever of the two writes hit it.
        for what in ["compression failed", "could not save the backup file"] {
            let said = crate::backup::strip::say_if_disk_full(
                finish_failed(IoError::from(ErrorKind::StorageFull), what),
                crate::backup::strip::Job::Backup,
            );
            assert!(said.to_string().contains("ran out of space"), "{said}");
        }
        // Any other failure keeps its own wording.
        let other = finish_failed(
            IoError::from(ErrorKind::PermissionDenied),
            "compression failed",
        );
        assert!(
            matches!(&other, Error::Other(m) if m.starts_with("compression failed: ")),
            "{other:?}"
        );
    }

    #[test]
    fn the_manifest_carries_the_mod_list_the_snapshot_was_stripped_to() {
        // `enumerate_sources` puts the manifest first; its `mods` is what the caller read out of the
        // stripped snapshot (`strip::copy_for_leaving`), written for people and tools.
        let dir = tempfile::tempdir().unwrap();
        let meta = vault::ensure_device_meta(dir.path()).unwrap();
        let snap = dir.path().join("snap.sqlite");
        std::fs::write(&snap, b"db").unwrap();
        let listed = vec![manifest::BackupMod {
            id: "atlas.map".into(),
            version: "1.0.0".into(),
            tier: "first".into(),
            source: "catalogue".into(),
            signed: true,
        }];
        let manifest_of = |mods: Option<Vec<manifest::BackupMod>>| {
            let inputs = PackInputs {
                vault_root: dir.path().to_path_buf(),
                files: files::listed(dir.path()),
                db_snapshot: snap.clone(),
                meta: meta.clone(),
                db_key_hex: Secret::from("00".repeat(32)),
                app_version: "test".into(),
                created_at: "2026-11-11T00:00:00Z".into(),
                mods_index: None,
                mods,
            };
            let sources = enumerate_sources(&inputs).unwrap();
            let Source::Bytes { path, data } = &sources[0] else {
                panic!("the manifest comes first");
            };
            assert_eq!(path, manifest::MANIFEST_ENTRY);
            serde_json::from_slice::<manifest::BackupManifest>(data).unwrap()
        };
        assert_eq!(manifest_of(Some(listed.clone())).mods, Some(listed));
        // "No mods installed" is written as an empty list, not left out.
        assert_eq!(manifest_of(Some(Vec::new())).mods, Some(Vec::new()));
        assert_eq!(manifest_of(None).mods, None);
    }

    /// Only a private vault with encrypted files is one an older PM must not restore.
    #[test]
    fn an_older_pm_refuses_a_private_vault_with_encrypted_files_and_no_other() {
        let key = Secret::from("00".repeat(32));
        let version = |meta: &VaultMeta| manifest_schema(meta, &key).unwrap();
        let mut meta = VaultMeta::new_device();
        assert_eq!(version(&meta), manifest::SCHEMA);
        meta.markdown.encryption = MarkdownEncryption::XChaCha20Poly1305;
        assert_eq!(version(&meta), manifest::SCHEMA_PRIVATE_ENCRYPTED);
        meta.key_mode = KeyMode::Passphrase;
        assert_eq!(version(&meta), manifest::SCHEMA);
    }

    /// What is in the archive at `path`, in its order, and the version of its container.
    fn members(path: &Path, passphrase: &str) -> (u16, Vec<(String, Vec<u8>)>) {
        let mut file = File::open(path).unwrap();
        let (flags, json, header) = format::read_header(&mut file).unwrap();
        let of_b64 = |text: &str| B64.decode(text).unwrap();
        let salt = of_b64(&header.kdf.kdf_salt_b64);
        let key = kdf::derive_master(passphrase, &salt, &header.kdf.params).unwrap();
        let cipher = XChaCha20Poly1305::new(Key::from_slice(key.as_slice()));
        let nonce = of_b64(&header.stream_nonce_prefix_b64);
        let aad = format::aad(header.format_version, flags, &json);
        let plain =
            format::ChunkedAeadReader::new(file, cipher, &nonce, aad, header.chunk_size).unwrap();
        let plain = zstd::stream::read::Decoder::new(plain).unwrap();
        let mut members = Vec::new();
        bundle::read_bundle(plain, |path, _, content| {
            let mut bytes = Vec::new();
            content.read_to_end(&mut bytes)?;
            members.push((path.to_string(), bytes));
            Ok(())
        })
        .unwrap();
        (header.format_version, members)
    }

    /// The format, which every PM that has ever made or restored one of these agrees on.
    #[test]
    fn an_archive_is_what_it_always_was() {
        let dir = tempfile::tempdir().unwrap();
        let snap = dir.path().join("snap.sqlite");
        let held: [(&str, &[u8]); 5] = [
            ("entities.pmrules", b"rules"),
            ("index-only.pmindex", b"pointers"),
            ("vault/chats/two.md", b"two"),
            ("vault/one.md", b"one"),
            ("vault/photos/three.png", b"\x00\xff"),
        ];
        std::fs::write(&snap, b"the store").unwrap();
        for (name, bytes) in held {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, bytes).unwrap();
        }
        // Over files that are there already, so they stay readable.
        let meta = vault::ensure_device_meta(dir.path()).unwrap();
        let settings = std::fs::read(dir.path().join(vault::META_FILENAME)).unwrap();
        let inputs = PackInputs {
            vault_root: dir.path().to_path_buf(),
            files: files::listed(dir.path()),
            db_snapshot: snap,
            meta,
            db_key_hex: Secret::from("00".repeat(32)),
            app_version: "test".into(),
            created_at: "2026-12-24T00:00:00Z".into(),
            mods_index: None,
            mods: None,
        };
        let dest = dir.path().join("mine.pmbackup");
        let cancel = AtomicBool::new(false);
        pack(inputs, &dest, "a passphrase", |_, _| {}, &cancel).unwrap();
        let (version, members) = members(&dest, "a passphrase");
        assert_eq!(version, 2);
        let mut expected = vec![
            ("vault-meta.json", settings.as_slice()),
            ("pm.sqlite", b"the store".as_slice()),
        ];
        expected.extend(held);
        let rest = members[1..].iter();
        let rest: Vec<(&str, &[u8])> = rest.map(|(n, b)| (n.as_str(), b.as_slice())).collect();
        assert_eq!(rest, expected);
        assert_eq!(members[0].0, "backup-manifest.json");
        let manifest: serde_json::Value = serde_json::from_slice(&members[0].1).unwrap();
        assert_eq!(manifest["schema"], 1);
    }

    /// What is packed is what was copied. A note that has gone from the folder since, or isn't what it was,
    /// fails the archive instead of being missing from it without a word, and what somebody else put there
    /// stays out.
    #[test]
    fn the_archive_holds_the_files_that_were_copied_and_no_others() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("copy");
        std::fs::create_dir_all(root.join("vault")).unwrap();
        let meta = vault::ensure_device_meta(&root).unwrap();
        let (one, two) = (root.join("vault/one.md"), root.join("vault/two.md"));
        std::fs::write(&one, "one").unwrap();
        std::fs::write(&two, "two").unwrap();
        let snap = root.join(vault::DB_FILENAME);
        std::fs::write(&snap, b"the store").unwrap();
        let copied = files::listed(&root);
        let dest = dir.path().join("mine.pmbackup");
        let pack = |meanwhile: &dyn Fn()| {
            let inputs = PackInputs {
                vault_root: root.clone(),
                files: copied.clone(),
                db_snapshot: snap.clone(),
                meta: meta.clone(),
                db_key_hex: Secret::from("00".repeat(32)),
                app_version: "test".into(),
                created_at: "2026-12-26T00:00:00Z".into(),
                mods_index: None,
                mods: None,
            };
            let report = |_, _| meanwhile();
            super::pack(inputs, &dest, PASS, report, &AtomicBool::new(false))
        };
        const PASS: &str = "a passphrase";
        std::fs::write(root.join("vault/not one of them.md"), "x").unwrap();
        pack(&|| ()).unwrap();
        let names: Vec<String> = members(&dest, PASS).1.into_iter().map(|it| it.0).collect();
        let whole = [
            "backup-manifest.json",
            "vault-meta.json",
            "pm.sqlite",
            "vault/one.md",
            "vault/two.md",
        ];
        assert_eq!(names, whole);

        std::fs::write(&dest, "my last backup").unwrap();
        let goes = || drop(std::fs::remove_file(&two));
        let grows = || std::fs::write(&two, "two and more").unwrap();
        for (how, before, meanwhile) in [
            ("gone", true, &goes as &dyn Fn()),
            ("gone meanwhile", false, &goes),
            ("another length", true, &grows),
            ("another length meanwhile", false, &grows),
        ] {
            std::fs::write(&two, "two").unwrap();
            let refused = if before {
                meanwhile();
                pack(&|| ()).unwrap_err()
            } else {
                pack(meanwhile).unwrap_err()
            };
            let refused = refused.to_string();
            let said = "nothing was saved: vault/two.md isn't as it was in the copy";
            assert!(refused.starts_with(said), "{how}: {refused}");
            assert_eq!(std::fs::read(&dest).unwrap(), b"my last backup");
        }
    }

    #[test]
    fn a_pack_that_fails_leaves_the_file_already_at_the_destination_and_no_temporary() {
        // The destination is where the user chose, and may hold their last backup: it is replaced
        // only by the rename of a finished archive. A cancelled pack fails mid-stream, after the
        // temporary beside it was made and written to.
        let dir = tempfile::tempdir().unwrap();
        let meta = vault::ensure_device_meta(dir.path()).unwrap();
        let snap = dir.path().join("snap.sqlite");
        std::fs::write(&snap, vec![7u8; 50_000]).unwrap();
        let inputs = PackInputs {
            vault_root: dir.path().to_path_buf(),
            files: files::listed(dir.path()),
            db_snapshot: snap,
            meta,
            db_key_hex: Secret::from("00".repeat(32)),
            app_version: "test".into(),
            created_at: "2026-11-12T00:00:00Z".into(),
            mods_index: None,
            mods: None,
        };
        let out = dir.path().join("out");
        std::fs::create_dir(&out).unwrap();
        let dest = out.join("mine.pmbackup");
        std::fs::write(&dest, b"my last backup").unwrap();
        let cancel = AtomicBool::new(true);
        pack(inputs, &dest, "a passphrase", |_, _| {}, &cancel).unwrap_err();
        assert_eq!(std::fs::read(&dest).unwrap(), b"my last backup");
        let left: Vec<_> = std::fs::read_dir(&out)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, vec![std::ffi::OsString::from("mine.pmbackup")]);
    }
}
