// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The data folder: reveal it, and export everything out of it.

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::ingest;
use crate::vault::hold::{HeldFor, VaultMark};
use crate::{pathguard, paths, vault, AppState};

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
/// can still live in the `-wal` sidecar — so we `VACUUM INTO` a consistent snapshot
/// first (which preserves SQLCipher encryption and folds in all WAL pages) under the
/// DB lock, then archive that snapshot as `pm.sqlite`. The lock is released before the
/// slower zip walk. The exported store stays encrypted with the same key, so it opens
/// only on a machine whose keychain holds this app's DB key.
#[tauri::command]
pub async fn export_all_data(
    app: AppHandle,
    state: State<'_, AppState>,
    dest_path: String,
) -> Result<()> {
    // Before anything of the vault is read, its settings included: a key change or a switch to another
    // vault from here on spoils the export (`AppState::is_as_marked`).
    let since = state.mark_vault()?;
    // L-5: `dest_path` is a webview-supplied write destination — validate its shape and that its
    // containing folder exists before we write the export archive there.
    pathguard::sanitize_destination(&dest_path)?;
    // A fresh *directory* (not file) so `VACUUM INTO` writes a fresh file into an empty dir — it
    // refuses a pre-existing target. On disk in PM's own folder, never the OS temp dir (tmpfs, RAM,
    // on many Linux desktops). The dir (and snapshot) is removed on drop.
    let tmp = crate::backup::strip::work_dir(
        &paths::data_dir(&app)?,
        "pm-export-",
        crate::backup::strip::Job::Export,
    )?;
    let snapshot = tmp.path().join(vault::DB_FILENAME);
    // The RESOLVED vault root, not the profile data dir (#712). The snapshot below already comes
    // from the live (possibly pointed) store, so joining a hard-coded "vault" under the data dir
    // paired the right database with the wrong Markdown tree on every moved or shared vault — and
    // on a vault moved out of the profile, with no Markdown at all.
    let resolved = vault::resolve(&app)?;
    // The vault whose Markdown the zip will hold: the copy of the store is refused if another
    // vault's is open when it is taken (a switch or a join in between).
    let vault_id = vault::load_meta(&resolved.vault_root)?
        .ok_or_else(|| Error::Other("this vault has no metadata to export".into()))?
        .vault_id;
    // By its folder too: a restored copy of this vault keeps the vault id.
    let from = crate::backup::strip::Origin::of(&vault_id, &resolved);
    let dest = dest_path;
    // Snapshot + zip on the blocking pool (F-42): the copy of a multi-GB store would otherwise pin a
    // tokio worker *and* hold the global DB mutex for the whole of it. The snapshot helper takes the
    // lock for the copy only, so it still releases before the slower zip walk. The snapshot reaches
    // the store via the cloned `app` handle (DbGuard is !Send). `tmp` stays owned here and outlives
    // the task.
    spawn_blocking_result("export", move || -> Result<()> {
        let state = app.state::<AppState>();
        {
            // Stripped as a backup's is (D4): an export is the other way the database leaves the
            // computer, so a mod's secrets and the connected apps are never in the zip. The copy is
            // opened with the open store's own key, not the keychain's. The export is the user's own
            // copy of their data, so it keeps the mods' saved data whatever the backup toggle says:
            // that toggle is about what a backup file carries.
            crate::backup::strip::snapshot_for_leaving(
                &state,
                &from,
                &snapshot,
                true,
                0,
                crate::backup::strip::Job::Export,
            )?;
        }
        // The zip is written to the user's chosen place after the space check (which counts the
        // store only), so a full disk there is said as one.
        export_open_vault(
            &state,
            since,
            &resolved,
            &snapshot,
            std::path::Path::new(&dest),
        )
    })
    .await
}

/// The export of the open vault, from the copy of its store. The files are read without keeping anybody
/// from changing the vault, so an archive that a change got into is thrown away before it takes its name,
/// as a backup is ([`crate::backup::pack::pack_open_vault`]): it would hold a store and documents that
/// don't belong together.
pub(crate) fn export_open_vault(
    state: &AppState,
    since: VaultMark,
    resolved: &vault::ResolvedVault,
    db_snapshot: &std::path::Path,
    dest: &std::path::Path,
) -> Result<()> {
    let unchanged = || {
        if state.is_as_marked(since) {
            Ok(())
        } else {
            Err(Error::Other(
                "Your vault changed while PM was exporting it. Export it again.".into(),
            ))
        }
    };
    write_export_zip(resolved, db_snapshot, dest, unchanged)
        // A file that went missing half-way is the change's doing, not a fault to report.
        .map_err(|e| unchanged().err().unwrap_or(e))
        .map_err(|e| crate::backup::strip::say_if_disk_full(e, crate::backup::strip::Job::Export))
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
    use tauri_plugin_dialog::DialogExt;
    let app2 = app.clone();
    // Deliberately NOT `blocking::spawn_blocking_result`: the picker returns an `Option`, not a
    // `Result`, so it does not fit the helper's bound — and its message says "failed", not
    // "panicked", which converting would silently retype.
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .set_title("Choose a folder for the plaintext export")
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
    let dest_for_task = dest.clone();
    let count = spawn_blocking_result("export", move || {
        export_markdown_to(&app.state::<AppState>(), &dest_for_task)
    })
    .await?;
    Ok(Some(PlaintextExportOutcome {
        count,
        dest: dest.to_string_lossy().into_owned(),
    }))
}

/// The open vault's Markdown, decrypted into `dest`: how many files. It only reads, but a vault moved away
/// part-way would leave a folder that looks complete.
pub(crate) fn export_markdown_to(state: &AppState, dest: &std::path::Path) -> Result<usize> {
    let hold = state.hold_vault(HeldFor::AMoment)?;
    ingest::export_plaintext(&hold.vault, &hold.cipher, dest)
}

/// Write the export archive: the DB snapshot as `pm.sqlite`, the two always-encrypted sidecars and
/// the vault metadata, then the Markdown tree.
///
/// The file set matches [`crate::backup::pack`]'s, and that is the point (#712). This archive used to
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
/// `finished` is asked once everything has been read and before that rename; its refusal discards it.
fn write_export_zip(
    resolved: &vault::ResolvedVault,
    db_snapshot: &std::path::Path,
    dest: &std::path::Path,
    finished: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let dest_parent = dest.parent().filter(|p| !p.as_os_str().is_empty());
    let dest_parent = dest_parent.unwrap_or_else(|| std::path::Path::new("."));
    let tmp = tempfile::Builder::new()
        .prefix(".pmexport-")
        .tempfile_in(dest_parent)?;
    let file = tmp.as_file().try_clone()?;
    let file = write_zip_into(file, resolved, db_snapshot)?;
    file.sync_all()?;
    finished()?;
    tmp.persist(dest).map_err(|e| Error::from(e.error))?;
    Ok(())
}

/// The archive's contents, written into `file`, which is handed back finished.
fn write_zip_into(
    file: std::fs::File,
    resolved: &vault::ResolvedVault,
    db_snapshot: &std::path::Path,
) -> Result<std::fs::File> {
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    // The zip entry name is the layout constant, like the `.pmbackup` entry names: this archive is a
    // same-machine copy of the vault folder, so the member has to be called what the file is called.
    zip.start_file(vault::DB_FILENAME, opts)?;
    let mut snap = std::fs::File::open(db_snapshot)?;
    std::io::copy(&mut snap, &mut zip)?;

    // Optional in the same sense the backup treats them: a fresh vault may not have written them
    // yet, and NotFound is the only absence accepted — any other read error propagates rather than
    // quietly producing an archive that is missing something it could not prove was absent.
    for name in [
        vault::META_FILENAME,
        crate::entities::RULES_FILENAME,
        crate::index_only::MANIFEST_FILENAME,
    ] {
        let path = resolved.vault_root.join(name);
        match std::fs::File::open(&path) {
            Ok(mut f) => {
                zip.start_file(name, opts)?;
                std::io::copy(&mut f, &mut zip)?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(Error::from(e)),
        }
    }

    if resolved.markdown_dir.is_dir() {
        add_dir_to_zip(
            &mut zip,
            &resolved.markdown_dir,
            vault::MARKDOWN_DIRNAME,
            opts,
        )?;
    }
    Ok(zip.finish()?)
}

/// Recursively add `dir` to the archive under `prefix`, preserving relative paths.
fn add_dir_to_zip<W: std::io::Write + std::io::Seek>(
    zip: &mut zip::ZipWriter<W>,
    dir: &std::path::Path,
    prefix: &str,
    opts: zip::write::SimpleFileOptions,
) -> Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let zip_path = format!("{prefix}/{}", name.to_string_lossy());
        if path.is_dir() {
            add_dir_to_zip(zip, &path, &zip_path, opts)?;
        } else {
            zip.start_file(zip_path, opts)?;
            let mut f = std::fs::File::open(&path)?;
            std::io::copy(&mut f, zip)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// The archive of files nobody is changing.
    fn write_export_zip(
        resolved: &vault::ResolvedVault,
        db_snapshot: &std::path::Path,
        dest: &std::path::Path,
    ) -> Result<()> {
        super::write_export_zip(resolved, db_snapshot, dest, || Ok(()))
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

        let resolved = vault::ResolvedVault {
            vault_root: root.clone(),
            db_path: root.join(vault::DB_FILENAME),
            markdown_dir: root.join("vault"),
        };
        let dest = dir.path().join("out.zip");
        write_export_zip(&resolved, &snapshot, &dest).unwrap();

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
        // the file it came from.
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

        let resolved = vault::ResolvedVault {
            vault_root: root.clone(),
            db_path: root.join(vault::DB_FILENAME),
            markdown_dir: root.join("vault"),
        };
        let dest = dir.path().join("out.zip");
        write_export_zip(&resolved, &snapshot, &dest).unwrap();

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

    #[test]
    fn a_moved_vault_exports_its_own_markdown_not_the_profiles() {
        // The defect #712 names. The DB snapshot has always come from the live (possibly pointed)
        // store while the tree came from `<data_dir>/vault` — so a moved or shared vault paired the
        // right database with a stale, unrelated Markdown tree, or with none at all.
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("Personal Manager");
        let moved = dir.path().join("Shared").join("PM Vault");
        write(&profile.join("vault").join("stale.md"), "old profile copy");
        write(&moved.join("vault").join("real.md"), "the live vault");
        let snapshot = dir.path().join("snap.sqlite");
        write(&snapshot, "db");

        let resolved = vault::ResolvedVault {
            vault_root: moved.clone(),
            db_path: moved.join(vault::DB_FILENAME),
            markdown_dir: moved.join("vault"),
        };
        let dest = dir.path().join("out.zip");
        write_export_zip(&resolved, &snapshot, &dest).unwrap();

        let names = entries(&dest);
        assert!(names.contains(&"vault/real.md".to_string()));
        assert!(!names.contains(&"vault/stale.md".to_string()));
    }

    /// A vault whose Markdown tree has a note that can't be read (a link to nothing), so the zip
    /// fails after it has already written the database and the notes before it.
    #[cfg(unix)]
    fn vault_that_fails_mid_zip(dir: &std::path::Path) -> (vault::ResolvedVault, PathBuf) {
        let root = dir.join("Vault");
        write(&root.join("vault").join("a.md"), &"a note\n".repeat(5000));
        std::os::unix::fs::symlink(root.join("nowhere.md"), root.join("vault").join("z.md"))
            .unwrap();
        let snapshot = dir.join("snap.sqlite");
        write(&snapshot, &"db page ".repeat(8192));
        (
            vault::ResolvedVault {
                vault_root: root.clone(),
                db_path: root.join(vault::DB_FILENAME),
                markdown_dir: root.join("vault"),
            },
            snapshot,
        )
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
        let (resolved, snapshot) = vault_that_fails_mid_zip(dir.path());
        let out = dir.path().join("out");
        std::fs::create_dir(&out).unwrap();
        let dest = out.join("export.zip");
        write_export_zip(&resolved, &snapshot, &dest).unwrap_err();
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
        let (resolved, snapshot) = vault_that_fails_mid_zip(dir.path());
        let out = dir.path().join("out");
        let dest = out.join("export.zip");
        write(&dest, "the export from last week");
        write_export_zip(&resolved, &snapshot, &dest).unwrap_err();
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
        write(&root.join("vault").join("a.md"), "# a");
        let snapshot = dir.path().join("snap.sqlite");
        write(&snapshot, "db");
        let resolved = vault::ResolvedVault {
            vault_root: root.clone(),
            db_path: root.join(vault::DB_FILENAME),
            markdown_dir: root.join("vault"),
        };
        let out = dir.path().join("out");
        let dest = out.join("export.zip");
        write(&dest, "the export from last week");
        write_export_zip(&resolved, &snapshot, &dest).unwrap();
        assert_eq!(
            entries(&dest),
            vec!["pm.sqlite".to_string(), "vault/a.md".to_string()]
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
        std::fs::create_dir_all(&root).unwrap();
        let resolved = vault::ResolvedVault {
            vault_root: root.clone(),
            db_path: root.join(vault::DB_FILENAME),
            markdown_dir: root.join("vault"),
        };
        let out = dir.path().join("out");
        let dest = out.join("export.zip");
        write(&dest.join("keep.txt"), "mine");
        write_export_zip(&resolved, &snapshot, &dest).unwrap_err();
        assert_eq!(
            std::fs::read_to_string(dest.join("keep.txt")).unwrap(),
            "mine"
        );
        assert_eq!(names_in(&out), vec!["export.zip".to_string()]);
    }

    #[test]
    fn a_fresh_vault_exports_without_the_sidecars_it_has_not_written_yet() {
        // Absent is fine; unreadable is not. The three optional members are skipped only on
        // NotFound, so an archive can never quietly omit something it could not prove was absent.
        let dir = tempfile::tempdir().unwrap();
        let root: PathBuf = dir.path().join("Vault");
        std::fs::create_dir_all(&root).unwrap();
        let snapshot = dir.path().join("snap.sqlite");
        write(&snapshot, "db");

        let resolved = vault::ResolvedVault {
            vault_root: root.clone(),
            db_path: root.join(vault::DB_FILENAME),
            markdown_dir: root.join("vault"),
        };
        let dest = dir.path().join("out.zip");
        write_export_zip(&resolved, &snapshot, &dest).unwrap();
        assert_eq!(entries(&dest), vec!["pm.sqlite".to_string()]);
    }
}
