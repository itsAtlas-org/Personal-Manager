// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Backups to a folder on this computer or on a USB drive (`backup::folder`): choosing it, what the card in
//! Settings shows of it, and saving to it and restoring from it by hand.
//!
//! The folder is chosen in the system's own window, opened here, and kept in this computer's own file
//! (`backup::folder_choice`). The page is shown the path and never gives one: a backup to restore is named by
//! its file name alone, and has to be in the folder's own list.

#[cfg(mobile)]
use crate::phone::PickFolder as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::backup::destination::BackupDestination;
use crate::backup::folder::{self, Place, Refused, LOOKS};
use crate::backup::folder_choice::{self, Choice};
use crate::backup::naming::{self, BackupEntry};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::identity::{self, What};
use crate::looks::GLANCE;
use crate::{paths, vault, AppState};

use super::backups::{clock_by_hand, restore_local_backup, run_backup, RestoreSummary};

/// The folder as the card shows it.
#[derive(Serialize)]
pub struct BackupFolderStatus {
    /// Null when none was chosen for this vault on this computer.
    pub folder: Option<String>,
    /// Whether it is there now. False for a drive that isn't connected, and for a network that doesn't answer.
    pub here: bool,
    /// There is a folder at its path, and it isn't the one that was chosen (`folder::MARK`).
    pub not_it: bool,
    /// PM couldn't read all of what it had written down, so a folder may have been chosen and be forgotten.
    pub unread: bool,
}

/// The folder chosen for the open vault, if there is one. Looks at PM's own file and not at the folder.
pub(super) fn chosen(app: &AppHandle, state: &AppState) -> Result<Option<Choice>> {
    let dir = paths::data_dir(app)?;
    Ok(state
        .active_vault_id()
        .and_then(|id| folder_choice::read(&dir).of(&id).cloned()))
}

/// The folder as a place a backup goes to.
pub(super) fn destination(app: &AppHandle, state: &AppState) -> Result<BackupDestination> {
    let choice = chosen(app, state)?.ok_or_else(|| {
        Error::Other("No backup folder is chosen. Choose one in Settings → Backup.".into())
    })?;
    Ok(BackupDestination::Folder {
        place: choice.place(),
    })
}

fn open_vault(state: &AppState) -> Result<String> {
    // Its own words for a vault that is closed or changing.
    drop(state.conn()?);
    state
        .active_vault_id()
        .ok_or_else(|| Error::Other("Open your vault first.".into()))
}

/// PM's own file couldn't be written.
fn not_saved(_: std::io::Error) -> Error {
    Error::Other("PM couldn't save that. Check that the disk isn't full and try again.".into())
}

/// Change what is written down of the folder chosen for the open vault. Whether there is one.
pub(super) fn change_the_chosen(
    app: &AppHandle,
    state: &AppState,
    with: impl FnOnce(&mut Choice),
) -> Result<bool> {
    let vault_id = open_vault(state)?;
    let Some(choice) = chosen(app, state)? else {
        return Ok(false);
    };
    folder_choice::update(&paths::data_dir(app)?, &vault_id, &choice.place(), with)
        .map_err(not_saved)?;
    Ok(true)
}

/// The vault `vault_id` doesn't save in the folder `was` any more: clear up there what only it needs
/// ([`folder::let_go`]). Not while a backup is on its way: it could be to there.
fn clear_up(app: &AppHandle, vault_id: &str, was: &Choice) {
    if !app.state::<AppState>().backup_busy.load(Ordering::SeqCst) {
        folder::let_go(&was.place(), &naming::archive_prefix(vault_id));
    }
}

fn status(app: &AppHandle) -> Result<BackupFolderStatus> {
    let dir = paths::data_dir(app)?;
    let id = open_vault(&app.state::<AppState>())?;
    let choices = folder_choice::read(&dir);
    let choice = choices.of(&id);
    let found = choice.map(|choice| folder::is_here(&choice.place()));
    Ok(BackupFolderStatus {
        here: matches!(found, Some(Ok(()))),
        not_it: matches!(found, Some(Err(folder::Failed::NotIt))),
        folder: choice.map(|choice| choice.folder.to_string_lossy().into_owned()),
        unread: choices.unread,
    })
}

/// Which folder it is and whether it is there. Can take as long as a sleeping drive does to wake up, and
/// nobody else waits for it.
#[tauri::command]
pub async fn backup_folder_status(app: AppHandle) -> Result<BackupFolderStatus> {
    spawn_blocking_result("backup folder", move || status(&app)).await
}

/// Whether backups of the open vault may go to `picked`.
fn may_be_used(app: &AppHandle, picked: &Path) -> Result<()> {
    let own = paths::data_dir(app)?;
    let vault = app
        .state::<AppState>()
        .active_vault_place()
        .map_or_else(|| own.clone(), |(_, root)| root);
    // Where they really are, as `folder::check` compares. A vault can be on a network too.
    let real = |fence: PathBuf| {
        let asked = fence.clone();
        LOOKS
            .at(&fence, GLANCE, move || asked.canonicalize().ok())
            .flatten()
            .unwrap_or(fence)
    };
    let (own, vault, folder) = (real(own), real(vault), picked.to_owned());
    in_the_picked(picked, move |_| folder::check(&folder, &own, &vault))
}

/// `work` in the folder somebody just picked.
fn in_the_picked<T: Send + 'static>(
    picked: &Path,
    work: impl FnOnce(&dyn Fn() -> bool) -> std::result::Result<T, Refused> + Send + 'static,
) -> Result<T> {
    folder::change_there(picked, work)
        .unwrap_or(Err(Refused::NotThere))
        .map_err(|why| Error::Other(why.words().into()))
}

/// Ask the person, in the system's own window, for the folder their backups go to, and use it from now on.
/// `None` when they chose none, which changes nothing.
#[tauri::command]
pub async fn choose_backup_folder(app: AppHandle) -> Result<Option<BackupFolderStatus>> {
    identity::confirm(&app, What::Backup).await?;
    spawn_blocking_result("backup folder", move || {
        // The window can stay open for as long as they like, and it is for this vault that they choose.
        let vault_id = open_vault(&app.state::<AppState>())?;
        let Some(picked) = app
            .dialog()
            .file()
            .set_title(crate::app_language::say("Choose a folder for your backups"))
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let picked = picked
            .into_path()
            .map_err(|_| Error::Other(Refused::NoPath.words().into()))?;
        may_be_used(&app, &picked)?;
        let state = app.state::<AppState>();
        // Another vault can be open by now.
        drop(state.conn_of(&vault_id)?);
        let dir = paths::data_dir(&app)?;
        let marked = picked.clone();
        let id = in_the_picked(&picked, move |wanted| folder::mark(&marked, wanted))?;
        folder::TRIES.clear(&picked);
        let place = Place { folder: picked, id };
        let before = folder_choice::choose(&dir, &vault_id, place).map_err(not_saved)?;
        if let Some(was) = before {
            clear_up(&app, &vault_id, &was);
        }
        status(&app).map(Some)
    })
    .await
}

/// Tick or untick the folder for automatic backups. It stays chosen.
#[tauri::command]
pub async fn set_backup_folder_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<()> {
    if enabled {
        identity::confirm(&app, What::Backup).await?;
    }
    match change_the_chosen(&app, &state, |choice| choice.enabled = enabled)? {
        true => Ok(()),
        false => Err(Error::Other("Choose a folder first.".into())),
    }
}

/// Stop using the folder. The backups in it stay, and so does the small file PM knew it by. What a crash left
/// of this vault's goes if the folder answers, and PM doesn't look there again.
#[tauri::command]
pub async fn forget_backup_folder(app: AppHandle) -> Result<()> {
    spawn_blocking_result("backup folder", move || {
        let vault_id = open_vault(&app.state::<AppState>())?;
        let was = folder_choice::stop(&paths::data_dir(&app)?, &vault_id).map_err(not_saved)?;
        if let Some(was) = was {
            clear_up(&app, &vault_id, &was);
        }
        Ok(())
    })
    .await
}

/// What is in the folder.
#[derive(Serialize)]
pub struct FolderBackups {
    /// The newest first: this vault's, and any other that is there.
    pub backups: Vec<BackupEntry>,
    /// How many of them count for "keep the last few": the very ones that trimming goes by.
    pub own: usize,
}

/// The backups in the folder.
#[tauri::command]
pub async fn list_folder_backups(app: AppHandle) -> Result<FolderBackups> {
    spawn_blocking_result("backup folder", move || {
        let state = app.state::<AppState>();
        let prefix = naming::archive_prefix(&open_vault(&state)?);
        let BackupDestination::Folder { place } = destination(&app, &state)? else {
            return Err(Error::Other("Choose a folder first.".into()));
        };
        folder::list_and_count(&place, &prefix)
            .map(|(backups, own)| FolderBackups { backups, own })
            .map_err(|e| e.into_error(&place.folder))
    })
    .await
}

/// Make an encrypted archive and save it in the folder, with a passphrase that was typed. As for the two
/// clouds nothing is trimmed then.
#[tauri::command]
pub async fn backup_to_folder(app: AppHandle, passphrase: String) -> Result<()> {
    // Wiped on every way out; `run_backup` does the same with its own.
    let passphrase = zeroize::Zeroizing::new(passphrase);
    identity::confirm(&app, What::Backup).await?;
    if passphrase.is_empty() {
        return Err(Error::Other("a backup passphrase is required".into()));
    }
    // M-4: strength floor before the archive (which embeds the raw DB key) goes on a drive.
    vault::kdf::validate_passphrase_strength(&passphrase)?;
    let (dest, clock) = {
        let state = app.state::<AppState>();
        let dest = destination(&app, &state)?;
        let clock = clock_by_hand(&state, dest.kind())?;
        (dest, clock)
    };
    dest.ready().await?;
    run_backup(&app, passphrase.to_string(), vec![dest], None, clock).await?;
    Ok(())
}

/// The path of the backup the page calls `name`: one of those that are in the folder now, and nothing else.
fn in_the_list(folder: &Path, listed: &[BackupEntry], name: &str) -> Result<PathBuf> {
    if !naming::valid_archive_name(name) {
        return Err(Error::Other("invalid backup name".into()));
    }
    if !listed.iter().any(|entry| entry.name == name) {
        return Err(Error::Other(
            "That backup isn't in your backup folder any more.".into(),
        ));
    }
    Ok(folder.join(name))
}

/// Restore a backup from the folder. It is read where it is, exactly as a file somebody picks is
/// ([`restore_local_backup`]). `name` is a bare file name from [`list_folder_backups`].
#[tauri::command]
pub async fn restore_from_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    passphrase: String,
) -> Result<RestoreSummary> {
    let passphrase = zeroize::Zeroizing::new(passphrase);
    let dest = destination(&app, &state)?;
    let listed = dest.list().await?;
    let BackupDestination::Folder { place } = &dest else {
        return Err(Error::Other("Choose a folder first.".into()));
    };
    let file = in_the_list(&place.folder, &listed, &name)?;
    restore_local_backup(
        app,
        state,
        file.to_string_lossy().into_owned(),
        passphrase.to_string(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The page's name for a backup opens nothing but a backup that is in the folder.
    #[test]
    fn a_name_from_the_page_has_to_be_in_the_folders_own_list() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("backups");
        std::fs::create_dir_all(folder.join("a folder.pmbackup")).unwrap();
        for file in [
            "backups/mine.pmbackup",
            "backups/notes.txt",
            "outside.pmbackup",
        ] {
            std::fs::write(dir.path().join(file), "x").unwrap();
        }
        let id = folder::mark(&folder, &|| true).unwrap();
        let place = Place {
            folder: folder.clone(),
            id,
        };
        let listed = folder::list(&place).unwrap();
        let ask = |name: &str| in_the_list(&folder, &listed, name);
        assert_eq!(ask("mine.pmbackup").unwrap(), folder.join("mine.pmbackup"));
        for name in [
            "",
            "notes.txt",
            "../outside.pmbackup",
            "a folder.pmbackup",
            "gone.pmbackup",
            "mine.pmbackup/../../outside.pmbackup",
        ] {
            assert!(ask(name).is_err(), "{name}");
        }
        let whole = dir.path().join("outside.pmbackup");
        assert!(ask(whole.to_str().unwrap()).is_err());
    }

    /// Stopped or changed for another, a folder keeps the backups and the small file PM knows it by: somebody
    /// else may go by that and not have saved there yet. Only this vault's own half-copied backup goes.
    #[test]
    fn a_folder_that_is_let_go_of_keeps_the_backups_and_the_small_file() {
        struct Ground {
            _dir: tempfile::TempDir,
            data: PathBuf,
            usb: PathBuf,
        }
        const WHOLE: &str = "pm-backup-one-20260601T000000Z.pmbackup";
        const HALF: &str = "pm-backup-one-20260602T000000Z.pmbackup.part";
        const OTHERS: &str = "pm-backup-two-20260602T000000Z.pmbackup.part";
        let ground = || {
            let dir = tempfile::tempdir().unwrap();
            let (data, usb) = (dir.path().join("pm"), dir.path().join("usb"));
            std::fs::create_dir(&data).unwrap();
            std::fs::create_dir(&usb).unwrap();
            for name in [WHOLE, HALF] {
                std::fs::write(usb.join(name), "x").unwrap();
            }
            Ground {
                _dir: dir,
                data,
                usb,
            }
        };
        let choose = |ground: &Ground, vault: &str| {
            let id = folder::mark(&ground.usb, &|| true).unwrap();
            let place = Place {
                folder: ground.usb.clone(),
                id,
            };
            folder_choice::choose(&ground.data, vault, place).unwrap();
        };
        let let_go = |was: Choice, vault: &str| {
            folder::let_go(&was.place(), &naming::archive_prefix(vault));
        };
        let stop = |ground: &Ground, vault: &str| {
            let_go(
                folder_choice::stop(&ground.data, vault).unwrap().unwrap(),
                vault,
            );
        };
        let has = |ground: &Ground, name: &str| ground.usb.join(name).exists();

        // Only this vault's backups are there, and PM made the file for this very choice.
        let alone = ground();
        choose(&alone, "one");
        let said = std::fs::read(alone.usb.join(folder::MARK)).unwrap();
        stop(&alone, "one");
        assert!(!has(&alone, HALF) && has(&alone, WHOLE));
        assert_eq!(std::fs::read(alone.usb.join(folder::MARK)).unwrap(), said);

        // Another folder is chosen instead.
        let changed = ground();
        choose(&changed, "one");
        let place = Place {
            folder: changed.data.clone(),
            id: "0".repeat(32),
        };
        let was = folder_choice::choose(&changed.data, "one", place).unwrap();
        let_go(was.unwrap(), "one");
        assert!(!has(&changed, HALF) && has(&changed, WHOLE) && has(&changed, folder::MARK));

        // Another vault has it too.
        let shared = ground();
        choose(&shared, "one");
        choose(&shared, "two");
        std::fs::write(shared.usb.join(OTHERS), "x").unwrap();
        stop(&shared, "one");
        assert!(!has(&shared, HALF) && has(&shared, OTHERS) && has(&shared, folder::MARK));

        // Another drive is in its place: nothing there is touched.
        let swapped = ground();
        choose(&swapped, "one");
        std::fs::remove_file(swapped.usb.join(folder::MARK)).unwrap();
        folder::mark(&swapped.usb, &|| true).unwrap();
        stop(&swapped, "one");
        assert!(has(&swapped, HALF) && has(&swapped, folder::MARK));

        // Not there at all, which is no error.
        let away = ground();
        choose(&away, "one");
        std::fs::remove_dir_all(&away.usb).unwrap();
        stop(&away, "one");
        assert!(!away.usb.exists());
    }

    /// The commands need the app, so this is by their text: whoever lets go of a folder clears up there, and
    /// never while a backup is on its way.
    #[test]
    fn both_ways_to_let_go_of_a_folder_clear_up_there() {
        let source = include_str!("backup_folder.rs");
        let body = |name: &str| {
            let body = &source[source.find(name).unwrap()..];
            &body[..body.find("\n}\n").unwrap()]
        };
        for (way, lets_go) in [
            ("async fn choose_backup_folder(", "folder_choice::choose("),
            ("async fn forget_backup_folder(", "folder_choice::stop("),
        ] {
            let body = body(way);
            let cleared = body.find("clear_up(&app, &vault_id, &was)").unwrap();
            assert!(body.find(lets_go).unwrap() < cleared, "{way}");
        }
        assert!(body("fn clear_up(").contains("if !app.state::<AppState>().backup_busy.load("));
    }

    /// By this file's text, since the commands need the app: a path only ever comes from the system's own
    /// window, and the folder isn't asked for anything while the store is held.
    #[test]
    fn no_command_takes_a_path_from_the_page() {
        let source = include_str!("backup_folder.rs");
        let source = source.split("#[cfg(test)]\nmod tests").next().unwrap();
        let commands: Vec<_> = source.split("#[tauri::command]\n").skip(1).collect();
        assert_eq!(commands.len(), 7);
        for command in commands {
            let takes = &command[..command.find(" -> ").unwrap()];
            assert!(
                !takes.contains("path") && !takes.contains("folder:"),
                "{takes}"
            );
        }
        assert_eq!(source.matches("blocking_pick_folder()").count(), 1);
    }
}
