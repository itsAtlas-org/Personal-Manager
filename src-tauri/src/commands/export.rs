// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The data folder: reveal it, and export everything out of it.

#[cfg(mobile)]
use crate::phone::open;
#[cfg(mobile)]
use crate::phone::PickFolder as _;
use std::cell::{Cell, RefCell};
use std::path::Path;
use std::sync::atomic::Ordering;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::backup::pack::folder_of;
use crate::backup::strip::{self, Job};
use crate::backup::{BackupEvent, BackupKind, BackupPhase, ProgressReader, StoppableReader};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::identity::{self, What};
use crate::ingest;
use crate::vault::copy::{files, Copied, Copying, Stop};
use crate::{pathguard, paths, vault, AppState};

use super::backups::{
    backup_failed, begin_backup, begin_backup_run, emit_backup_progress, finished_in_a_file,
};

// --- data folder: reveal + export ---

/// Where PM's data actually is, for a Settings card that has to SHOW the path it opens (#712).
///
/// Two paths rather than one, because there genuinely are two once a vault has been moved or joined:
/// the vault folder holds the store and the Markdown, while this profile's app-data folder keeps the
/// pointer that redirects to it plus the regenerable runtime. Before this, no command exposed either
/// to the frontend at all — the Vault card showed `status.location` while the button forty lines away
/// opened the profile default, so on a moved vault it opened somewhere the documents are not.
#[derive(Serialize)]
pub struct DataLocations {
    /// The folder holding `pm.sqlite`, `vault-meta.json` and the Markdown — what "Open data folder"
    /// opens, because it is where the user's data is.
    pub vault_root: String,
    /// This profile's own folder. Equal to `vault_root` for a vault that has never been moved.
    pub app_data_dir: String,
    /// True when the two differ — a pointed (moved or shared) vault. The card names the second
    /// folder only then, so an ordinary install still reads as one place.
    pub pointed: bool,
}

/// Resolve both folders. Cheap, and safe to call on every render of the Data section.
#[tauri::command]
pub fn data_locations(app: AppHandle) -> Result<DataLocations> {
    let app_data_dir = paths::data_dir(&app)?;
    let resolved = vault::resolve(&app)?;
    Ok(DataLocations {
        pointed: resolved.vault_root != app_data_dir,
        vault_root: resolved.vault_root.to_string_lossy().into_owned(),
        app_data_dir: app_data_dir.to_string_lossy().into_owned(),
    })
}

/// Reveal the data folder (the encrypted store + the Markdown vault) in the OS file
/// manager — Explorer on Windows, Finder on macOS — so the user can find, back up,
/// or copy it. Uses the same `open` crate that launches the OAuth browser.
///
/// Opens the RESOLVED vault root, not this profile's data dir (#712). It used to open the latter,
/// which is the same folder for an ordinary install and the wrong one for every moved or joined
/// vault — the case where a user most needs to be shown where their documents went.
///
/// On the blocking pool, as `open_url` is: a sync command runs on the main thread, and the launcher
/// can wait until the file manager it started quits (xdg-open does on a desktop it doesn't know),
/// which froze PM until then.
#[tauri::command]
pub async fn open_data_folder(app: AppHandle) -> Result<()> {
    spawn_blocking_result("open data folder", move || {
        let dir = vault::resolve(&app)?.vault_root;
        open::that(dir).map_err(Error::from)
    })
    .await
}

/// Bundle the user's data into a single `.zip` at `dest_path`: the encrypted store
/// plus the Markdown vault. The regenerable `runtime/` (the Python venv + model
/// cache) is deliberately excluded.
///
/// The live `pm.sqlite` is never copied directly — WAL means freshly committed pages
/// can still live in the `-wal` sidecar — so SQLite copies one moment of it first
/// (which preserves SQLCipher encryption and folds in all WAL pages), and that copy is
/// archived as `pm.sqlite`. PM goes on working with the vault meanwhile
/// ([`crate::vault::copy`]). The exported store stays encrypted with the same key, so it opens
/// only on a machine whose keychain holds this app's DB key.
///
/// How far it is, its end and a failure go out on the progress feed of a backup, so whoever left the page it
/// was begun on is told, and can stop it.
#[tauri::command]
pub async fn export_all_data(
    app: AppHandle,
    state: State<'_, AppState>,
    dest_path: String,
) -> Result<()> {
    identity::confirm(&app, What::Export).await?;
    // L-5: `dest_path` is a webview-supplied write destination — validate its shape and that its
    // containing folder exists before we write the export archive there.
    pathguard::sanitize_destination(&dest_path)?;
    let data_dir = paths::data_dir(&app)?;
    // Turned away while the vault is changing, before anything is held.
    let _slot = begin_backup(&app, &state, BackupKind::Export, Some(&dest_path))?;
    // All of it on the blocking pool (F-42): the copy of a multi-GB store would otherwise pin a
    // tokio worker, and the hold it is read under can't cross an `.await`.
    let exporting = app.clone();
    spawn_blocking_result("export", move || {
        let state = exporting.state::<AppState>();
        export_open_vault(&state, &data_dir, dest_path.as_ref(), tell(&exporting))
    })
    .await
    .map_err(|e| backup_failed(&app, e))?;
    finished_in_a_file(&app, BackupKind::Export, None);
    Ok(())
}

/// Says on the progress feed how far an export is.
fn tell(app: &AppHandle) -> impl FnMut(BackupPhase, f32) + '_ {
    |phase, fraction| emit_backup_progress(app, BackupEvent::Phase { phase, fraction })
}

/// "Export all data", from the copy of the vault to the finished zip, which is made of the copy, as a
/// backup's archive is ([`crate::backup::pack::back_up_open_vault`]). It ends early for the same reasons,
/// with nothing left of it, and the copy is gone in the end. Blocking, and never with the DB guard held. The
/// caller has the slot ([`AppState::claim_backup_slot`]).
pub(crate) fn export_open_vault(
    state: &AppState,
    data_dir: &Path,
    dest: &Path,
    mut report: impl FnMut(BackupPhase, f32),
) -> Result<()> {
    let job = Job::Export;
    let copying = Copying::start(state, job)?;
    // On disk in PM's own folder, never the OS temp dir (tmpfs, RAM, on many Linux desktops). It goes
    // with everything in it on drop.
    let work = strip::work_dir(data_dir, "pm-export-", job)?;
    // Stripped as a backup's is (D4): an export is the other way the database leaves the
    // computer, so a mod's secrets and the connected apps are never in the zip. The export is the
    // user's own copy of their data, so it keeps the mods' saved data whatever the backup toggle
    // says: that toggle is about what a backup file carries.
    let archive_in = folder_of(dest);
    // PM's copies of cloud files stay here: the cloud has those files.
    let keeps = strip::Keeps::MODS;
    let strip::Leaving { copied, .. } =
        strip::copy_for_leaving(copying, work.path(), keeps, archive_in, &mut report)?;
    let stop = || state.backup_cancel.load(Ordering::SeqCst);
    write_export_zip(&copied, dest, &stop, &mut report).map_err(|e| job.ended_by(state, e))?;
    strip::clear_copy(work.path(), None)
        .map_err(|e| Error::Other(format!("your data was exported, but {e}.")))
}

/// The result of a plaintext export: how many files were written and where.
#[derive(Serialize)]
pub struct PlaintextExportOutcome {
    pub count: usize,
    pub dest: String,
}

/// Export the Markdown vault as plaintext `.md` files — the spec's "you are never locked in" escape
/// hatch (§3). Reads every vault file, decrypting any encrypted ones with the in-session key, and
/// writes a clean tree with no `.pmenc` files, so the user can walk away with their notes in the
/// open at any time. The vault must be unlocked (the Markdown key has to be loaded). Unlike
/// `export_all_data`, this is a *plaintext* escape hatch, not an encrypted backup — it deliberately
/// strips the at-rest protection.
///
/// L-5: because this writes DECRYPTED vault content, the destination must not be a path a compromised
/// webview could fabricate. We therefore pick the folder in the BACKEND (off the main thread) rather
/// than trusting a webview-supplied string. Returns `None` if the user cancels; otherwise the count
/// and the chosen destination for the confirmation message.
#[tauri::command]
pub async fn export_plaintext_markdown(app: AppHandle) -> Result<Option<PlaintextExportOutcome>> {
    identity::confirm(&app, What::Export).await?;
    use tauri_plugin_dialog::DialogExt;
    // Asked here as well, so that nobody picks a folder for nothing. Not kept meanwhile: a picker can stay
    // open for hours, and would hold up every backup.
    drop(app.state::<AppState>().claim_backup_slot()?);
    let app2 = app.clone();
    // Deliberately NOT `blocking::spawn_blocking_result`: the picker returns an `Option`, not a
    // `Result`, so it does not fit the helper's bound — and its message says "failed", not
    // "panicked", which converting would silently retype.
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .set_title(crate::app_language::say(
                "Choose a folder for the plaintext export",
            ))
            .blocking_pick_folder()
    })
    .await
    .map_err(|e| Error::Other(format!("folder dialog task failed: {e}")))?;
    let Some(picked) = picked else {
        return Ok(None); // cancelled
    };
    let dest = picked
        .into_path()
        .map_err(|e| Error::Other(format!("couldn't read the chosen folder path: {e}")))?;
    let state = app.state::<AppState>();
    let (kind, phase) = (BackupKind::Export, BackupPhase::Snapshot);
    let _slot = begin_backup_run(&app, &state, kind, Some(&dest.to_string_lossy()), phase)?;
    let (exporting, dest_for_task) = (app.clone(), dest.clone());
    let count = spawn_blocking_result("export", move || {
        let state = exporting.state::<AppState>();
        export_markdown_to(&state, &dest_for_task, tell(&exporting))
    })
    .await
    .map_err(|e| backup_failed(&app, e))?;
    finished_in_a_file(&app, kind, None);
    Ok(Some(PlaintextExportOutcome {
        count,
        dest: dest.to_string_lossy().into_owned(),
    }))
}

/// The open vault's Markdown, decrypted into `dest`: how many files. It only reads, but a vault moved away
/// part-way would leave a folder that looks complete, and readable notes written after an erase would
/// outlive it. So it has the hold of the other export, and the caller has the slot
/// ([`AppState::claim_backup_slot`]). `report` is told how many of the files are done.
///
/// One that is begun while the vault changes waits for that, which "Export all data" doesn't: the person has
/// just been through a folder picker, and nothing has been read yet.
pub(crate) fn export_markdown_to(
    state: &AppState,
    dest: &Path,
    report: impl FnMut(BackupPhase, f32),
) -> Result<usize> {
    let copying = Copying::start(state, Job::Export)?;
    let (folder, cipher) = (&copying.hold.vault, &copying.hold.cipher);
    let all =
        ingest::walk_vault_markdown(folder)?.0.len() + ingest::walk_vault_photos(folder)?.0.len();
    let (done, last, report) = (Cell::new(0), Cell::new(0), RefCell::new(report));
    let each_file = || {
        copying.go_on()?;
        let percent = (done.get() * 100 / all.max(1)).min(100);
        if last.replace(percent) != percent {
            report.borrow_mut()(BackupPhase::Snapshot, percent as f32 / 100.0);
        }
        done.set(done.get() + 1);
        Ok(())
    };
    ingest::export_plaintext(folder, cipher, dest, &each_file).map_err(|e| {
        // Unlike a zip, what was written by then stays where it is.
        match copying.stop() {
            Some(Stop::VaultGone) => Error::Other(
                "Your vault went to PM in another account while it was being exported, so that folder has \
                 only some of your files. Export them again when you have it back."
                    .into(),
            ),
            Some(Stop::Asked) if done.get() > 0 => Error::Other(
                "Export cancelled. The files that were exported by then are still in the folder you chose."
                    .into(),
            ),
            _ => copying.ended_by(e),
        }
    })
}

/// Write the export archive: the store of the copy as `pm.sqlite`, then its other files.
///
/// The file set is a backup's ([`files::durable`]), those that were copied and not what is in the folder by
/// now ([`files::open_copied`]), and that is the point (#712). This archive used to
/// carry the store and the Markdown alone, so a user who unzipped it onto a new machine had a vault
/// PM could not open — `vault-meta.json` holds the KDF parameters and the verifier — and, if it did
/// open, one that had silently lost its entity rules and every index-only pointer. An export missing
/// what a backup includes is a promise of portability the archive cannot keep.
///
/// The zip is built in a temporary file beside `dest` and renamed over it only when it is whole
/// (the pattern [`crate::backup::pack`] uses), so a failure part-way (a full disk, an unreadable
/// note) leaves no partial archive at the place the user chose, and a file already there is
/// replaced only by a finished export, never truncated by one that didn't finish. The temporary is
/// beside `dest` so the rename is within one volume, and it is removed when this returns early.
/// `stop` is asked before every read, and once more when everything has been read and before that rename.
fn write_export_zip(
    copied: &Copied,
    dest: &Path,
    stop: &dyn Fn() -> bool,
    report: &mut dyn FnMut(BackupPhase, f32),
) -> Result<()> {
    let tmp = tempfile::Builder::new()
        .prefix(".pmexport-")
        .tempfile_in(folder_of(dest))?;
    let file = tmp.as_file().try_clone()?;
    let file = write_zip_into(file, copied, stop, report)?;
    file.sync_all()?;
    if stop() {
        return Err(Error::Other("cancelled".into()));
    }
    tmp.persist(dest).map_err(|e| Error::from(e.error))?;
    Ok(())
}

/// The archive's contents, written into `file`, which is handed back finished.
fn write_zip_into(
    file: std::fs::File,
    copied: &Copied,
    stop: &dyn Fn() -> bool,
    report: &mut dyn FnMut(BackupPhase, f32),
) -> Result<std::fs::File> {
    let mut zip = zip::ZipWriter::new(file);
    // An entry of 4 GB, as a store can be, has to be written in the zip's own way for that, or it fails.
    const LARGE: u64 = 4_000_000_000;
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let store = std::fs::File::open(&copied.vault.db_path)?;
    let store_len = store.metadata()?.len();
    let (mut done, mut last_pct) = (0, -1);
    let total = store_len + copied.files.values().sum::<u64>();
    let mut add = |name: &str, inner: std::fs::File, len: u64| -> Result<()> {
        zip.start_file(name, opts.large_file(len >= LARGE))?;
        let mut metered = ProgressReader {
            inner: StoppableReader { inner, stop },
            done: &mut done,
            total,
            last_pct: &mut last_pct,
            phase: BackupPhase::Pack,
            report,
        };
        let read = std::io::copy(&mut metered, &mut zip)?;
        if read != len {
            return Err(Error::Other(format!(
                "{name} changed while PM was exporting it ({read} bytes, not {len})"
            )));
        }
        Ok(())
    };
    // An entry is called what the file is called in the vault, like those of a `.pmbackup`: this archive
    // is a same-machine copy of the vault folder.
    add(vault::DB_FILENAME, store, store_len)?;
    for (name, len) in &copied.files {
        let file = files::open_copied(&copied.vault.vault_root, name, *len, Job::Export)?;
        add(name, file, *len)?;
    }
    Ok(zip.finish()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A finished copy, as `root` is laid out now.
    fn copied(root: &Path, db_snapshot: &Path) -> Copied {
        Copied {
            vault: vault::ResolvedVault {
                db_path: db_snapshot.to_path_buf(),
                ..vault::resolve_layout(root, None)
            },
            files: files::listed(root),
            settings: vault::VaultMeta::new_device(),
            key: "00".repeat(32).into(),
        }
    }

    /// The archive of a copy, which nobody stops.
    fn write_export_zip(root: &Path, db_snapshot: &Path, dest: &Path) -> Result<()> {
        let copied = copied(root, db_snapshot);
        super::write_export_zip(&copied, dest, &|| false, &mut |_, _| ())
    }

    /// The zip is of the files that were copied, says how far it is, and isn't made if one of them has gone.
    #[test]
    fn an_export_holds_the_files_that_were_copied_and_no_others() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Vault");
        write(&root.join(vault::META_FILENAME), "{}");
        write(&root.join("vault").join("a.md"), &"# a\n".repeat(50_000));
        let snapshot = dir.path().join("snap.sqlite");
        write(&snapshot, &"db page ".repeat(80_000));
        let copied = copied(&root, &snapshot);
        write(&root.join("vault").join("not one of them.md"), "x");
        let dest = dir.path().join("out.zip");
        let mut told = Vec::new();
        let mut report = |phase, done| told.push((phase, done));
        super::write_export_zip(&copied, &dest, &|| false, &mut report).unwrap();
        assert_eq!(
            entries(&dest),
            ["pm.sqlite", "vault-meta.json", "vault/a.md"].map(String::from)
        );
        assert!(told.len() > 10 && told.windows(2).all(|two| two[0].1 < two[1].1));
        assert!(told.iter().all(|(phase, _)| *phase == BackupPhase::Pack));
        assert_eq!(told.last().unwrap().1, 1.0);

        std::fs::remove_file(root.join("vault").join("a.md")).unwrap();
        let refused = super::write_export_zip(&copied, &dest, &|| false, &mut |_, _| ());
        let refused = refused.unwrap_err().to_string();
        let said = "the export wasn't finished: vault/a.md isn't as it was in the copy";
        assert!(refused.starts_with(said), "{refused}");
        assert_eq!(entries(&dest).len(), 3, "the one before it is still there");
    }

    fn write(path: &std::path::Path, body: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
    }

    fn entries(zip_path: &std::path::Path) -> Vec<String> {
        let f = std::fs::File::open(zip_path).unwrap();
        let mut z = zip::ZipArchive::new(f).unwrap();
        let mut names: Vec<String> = (0..z.len())
            .map(|i| z.by_index(i).unwrap().name().unwrap().to_string())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn an_export_carries_what_a_backup_carries() {
        // The archive used to hold the store and the Markdown alone. Unzipped onto another machine
        // that is a vault PM cannot open — `vault-meta.json` holds the KDF parameters and the
        // verifier — and if it did open, one that had silently lost its entity rules and every
        // index-only pointer. An export missing what a backup includes cannot keep the promise the
        // word "export" makes.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Vault");
        write(&root.join(vault::META_FILENAME), "{}");
        write(&root.join(crate::entities::RULES_FILENAME), "rules");
        write(&root.join(crate::index_only::MANIFEST_FILENAME), "index");
        write(&root.join("vault").join("a.md"), "# a");
        write(&root.join("vault").join("chats").join("b.md"), "# b");
        // An old vault beside it stays where it is.
        let old = root.join("vault-put-aside-2026-12-24-1");
        write(&old.join(vault::DB_FILENAME), "old");
        write(&old.join("vault").join("old.md"), "# old");
        let snapshot = dir.path().join("snap.sqlite");
        write(&snapshot, "db");

        let dest = dir.path().join("out.zip");
        write_export_zip(&root, &snapshot, &dest).unwrap();

        assert_eq!(
            entries(&dest),
            vec![
                "entities.pmrules".to_string(),
                "index-only.pmindex".to_string(),
                "pm.sqlite".to_string(),
                "vault-meta.json".to_string(),
                "vault/a.md".to_string(),
                "vault/chats/b.md".to_string(),
            ]
        );
    }

    #[test]
    fn every_entry_reads_back_byte_for_byte() {
        // zip 9.1 reuses one DEFLATE compressor across entries (zip2 #1119). Were its state not
        // reset between them, a later entry would carry back-references into the one before it, and
        // that only shows when neighbouring entries share content. The folder walk's order is the
        // filesystem's, so every note opens with the same compressible text, whichever comes first.
        // Every entry is read back in full (zip checks each one's CRC as it goes) and compared with
        // the file it came from. (`key_change_tests` exports a vault that was moved, #712.)
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Vault");
        let note = "A line every note repeats, so DEFLATE finds matches.\n".repeat(1300);
        write(&root.join(vault::META_FILENAME), "{}");
        write(&root.join("vault").join("a.md"), &note);
        write(&root.join("vault").join("b.md"), &note);
        write(
            &root.join("vault").join("chats").join("c.md"),
            &format!("{note}{}", note.to_uppercase()),
        );
        let snapshot = dir.path().join("snap.sqlite");
        write(&snapshot, &"db page ".repeat(8192));

        let dest = dir.path().join("out.zip");
        write_export_zip(&root, &snapshot, &dest).unwrap();

        let mut z = zip::ZipArchive::new(std::fs::File::open(&dest).unwrap()).unwrap();
        assert_eq!(z.len(), 5);
        for i in 0..z.len() {
            let mut entry = z.by_index(i).unwrap();
            let name = entry.name().unwrap().to_string();
            let mut got = Vec::new();
            std::io::Read::read_to_end(&mut entry, &mut got).unwrap();
            let source = if name == vault::DB_FILENAME {
                snapshot.clone()
            } else {
                root.join(&name)
            };
            assert!(
                got == std::fs::read(&source).unwrap(),
                "{name} doesn't match its source"
            );
        }
    }

    /// A copy whose Markdown tree has a note that can't be read, so the zip fails after it has already
    /// written the database and the notes before it.
    #[cfg(unix)]
    fn vault_that_fails_mid_zip(dir: &Path) -> (PathBuf, PathBuf) {
        use std::os::unix::fs::PermissionsExt;

        let root = dir.join("Vault");
        write(&root.join(vault::META_FILENAME), "{}");
        write(&root.join("vault").join("a.md"), &"a note\n".repeat(5000));
        let shut = root.join("vault").join("z.md");
        write(&shut, "shut");
        std::fs::set_permissions(shut, std::fs::Permissions::from_mode(0o000)).unwrap();
        let snapshot = dir.join("snap.sqlite");
        write(&snapshot, &"db page ".repeat(8192));
        (root, snapshot)
    }

    fn names_in(dir: &std::path::Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[cfg(unix)]
    #[test]
    fn an_export_that_fails_leaves_no_partial_file_where_the_user_chose() {
        // The zip used to be created at the chosen path and written in place, so a failure part-way
        // (a full disk, an unreadable note) left a truncated, unreadable "export" there.
        let dir = tempfile::tempdir().unwrap();
        let (root, snapshot) = vault_that_fails_mid_zip(dir.path());
        let out = dir.path().join("out");
        std::fs::create_dir(&out).unwrap();
        let dest = out.join("export.zip");
        write_export_zip(&root, &snapshot, &dest).unwrap_err();
        assert!(
            !dest.exists(),
            "a partial archive was left at the destination"
        );
        assert!(
            names_in(&out).is_empty(),
            "the temporary was left beside it: {:?}",
            names_in(&out)
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_export_leaves_a_file_the_user_already_had_there_untouched() {
        // Replacing an earlier export is the point of choosing its name again, but only a finished
        // one may replace it: a failed run used to truncate it first.
        let dir = tempfile::tempdir().unwrap();
        let (root, snapshot) = vault_that_fails_mid_zip(dir.path());
        let out = dir.path().join("out");
        let dest = out.join("export.zip");
        write(&dest, "the export from last week");
        write_export_zip(&root, &snapshot, &dest).unwrap_err();
        assert_eq!(
            std::fs::read_to_string(&dest).unwrap(),
            "the export from last week"
        );
        assert_eq!(names_in(&out), vec!["export.zip".to_string()]);
    }

    #[test]
    fn a_finished_export_replaces_the_file_there_and_leaves_no_temporary() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Vault");
        write(&root.join(vault::META_FILENAME), "{}");
        write(&root.join("vault").join("a.md"), "# a");
        let snapshot = dir.path().join("snap.sqlite");
        write(&snapshot, "db");
        let out = dir.path().join("out");
        let dest = out.join("export.zip");
        write(&dest, "the export from last week");
        write_export_zip(&root, &snapshot, &dest).unwrap();
        assert_eq!(
            entries(&dest),
            ["pm.sqlite", "vault-meta.json", "vault/a.md"].map(String::from)
        );
        assert_eq!(names_in(&out), vec!["export.zip".to_string()]);
    }

    #[test]
    fn an_export_that_cannot_be_renamed_into_place_leaves_the_destination_and_no_temporary() {
        // The last step is the rename: a destination that can't be replaced (here, a folder of that
        // name) fails there, after the whole archive was written, and the temporary goes.
        let dir = tempfile::tempdir().unwrap();
        let snapshot = dir.path().join("snap.sqlite");
        write(&snapshot, "db");
        let root = dir.path().join("Vault");
        write(&root.join(vault::META_FILENAME), "{}");
        let out = dir.path().join("out");
        let dest = out.join("export.zip");
        write(&dest.join("keep.txt"), "mine");
        write_export_zip(&root, &snapshot, &dest).unwrap_err();
        assert_eq!(
            std::fs::read_to_string(dest.join("keep.txt")).unwrap(),
            "mine"
        );
        assert_eq!(names_in(&out), vec!["export.zip".to_string()]);
    }

    /// The readable folder is written file by file, so one that is told to stop ends before the next,
    /// whichever kind that is.
    #[test]
    fn a_plain_export_that_is_stopped_ends_before_the_next_file() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("vault");
        write(&folder.join("a.md"), "# a");
        write(&folder.join("chats").join("b.md"), "# b");
        write(&folder.join("photos").join("c.png"), "c");
        write(&folder.join("pictures").join("d.gif"), "d");
        let cipher = vault::MarkdownCipher::plaintext("vault-1");
        for files in 0..5 {
            let to = dir.path().join(files.to_string());
            let asked = std::cell::Cell::new(0);
            let go_on = || {
                asked.set(asked.get() + 1);
                if asked.get() > files {
                    return Err(Job::Export.stopped(Stop::Asked));
                }
                Ok(())
            };
            let done = ingest::export_plaintext(&folder, &cipher, &to, &go_on);
            if files == 4 {
                assert_eq!(done.unwrap(), 4, "nobody stopped it");
            } else {
                assert_eq!(done.unwrap_err().to_string(), "Export cancelled.");
            }
            let written = ["a.md", "chats/b.md", "photos/c.png", "pictures/d.gif"]
                .map(|f| to.join(f).exists());
            assert_eq!(written.iter().filter(|there| **there).count(), files);
        }
    }

    #[test]
    fn a_fresh_vault_exports_without_the_sidecars_it_has_not_written_yet() {
        // Absent is fine; unreadable is not. The sidecars and the folder of notes are skipped only when
        // they aren't there, so an archive can never quietly omit something it could not prove was absent.
        let dir = tempfile::tempdir().unwrap();
        let root: PathBuf = dir.path().join("Vault");
        write(&root.join(vault::META_FILENAME), "{}");
        let snapshot = dir.path().join("snap.sqlite");
        write(&snapshot, "db");

        let dest = dir.path().join("out.zip");
        write_export_zip(&root, &snapshot, &dest).unwrap();
        assert_eq!(
            entries(&dest),
            ["pm.sqlite", "vault-meta.json"].map(String::from)
        );
    }
}
