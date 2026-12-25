// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The old vaults and copies that PM keeps until the person deletes them, for Settings → Storage and for
//! the notice after a fresh start. Which there are, and which may go, is [`crate::vault::old`]'s to say: the
//! page only ever names one by the id it was given.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, State};

use super::{dir_size, remove_dir_all_retrying};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::vault::{self, old::OldVault};
use crate::{paths, secrets, AppState};

/// One of them, with what it takes on the disk.
#[derive(Debug, Serialize)]
pub struct SizedVault {
    #[serde(flatten)]
    vault: OldVault,
    size_bytes: u64,
}

fn sized(data_dir: &Path) -> Vec<SizedVault> {
    vault::old::all(data_dir)
        .into_iter()
        .map(|vault| SizedVault {
            size_bytes: dir_size(Path::new(&vault.folder)),
            vault,
        })
        .collect()
}

/// All of them, measured. On the blocking pool, since one can hold a whole library.
#[tauri::command]
pub async fn list_old_vaults(app: AppHandle) -> Result<Vec<SizedVault>> {
    let data_dir = paths::data_dir(&app)?;
    spawn_blocking_result("measure the old vaults", move || Ok(sized(&data_dir))).await
}

/// Show the one that `id` names in the file manager.
#[tauri::command]
pub async fn show_old_vault(app: AppHandle, id: String) -> Result<()> {
    let folder = vault::old::find(&paths::data_dir(&app)?, &id)?;
    spawn_blocking_result("show an old vault", move || {
        crate::commands::reveal_in_file_manager(&folder.to_string_lossy())
    })
    .await
}

/// Delete the one that `id` names, for good: its files, the key that was kept for it, and, if it was the
/// last there is of its vault, that vault's mods. The page has asked once.
///
/// Refused, with nothing deleted, while it is in use or a vault still has to be put right
/// ([`vault::old::take_out`]).
#[tauri::command]
pub async fn delete_old_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<()> {
    let data_dir = paths::data_dir(&app)?;
    let going = {
        let _claim = vault::migrate::claim_vault_change_async(&state).await?;
        vault::old::take_out(&data_dir, &id)?
    };
    spawn_blocking_result("delete an old vault", move || {
        // It can't come back from here, so what was kept for it goes first: if PM is closed while the files
        // go, the next launch deletes the rest of them, and wouldn't know of a key. The one under the
        // vault's own id stays, since a vault with that id can still be somewhere else.
        let key = secrets::forget_vault_key_for(&id);
        if let Some(vault_id) = &going.last_of {
            crate::mods::ledger::remove_vacated_store(&app, &data_dir, vault_id);
        }
        remove_dir_all_retrying(&going.folder);
        if going.folder.exists() {
            return Err(Error::Other(format!(
                "PM has begun to delete it, but a file in it is still open in another program. PM deletes \
                 the rest when it starts next. Until then it is in {}.",
                going.folder.display()
            )));
        }
        key.map_err(|e| {
            Error::Other(format!(
                "PM has deleted it, but couldn't remove its saved key from the keychain ({e}). That key \
                 opens nothing any more."
            ))
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_is_measured_and_a_link_in_it_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let old = data.join("vault-put-aside-2026-12-24-1");
        std::fs::create_dir_all(old.join("vault")).unwrap();
        std::fs::write(old.join("pm.sqlite"), [0; 1000]).unwrap();
        std::fs::write(old.join("vault/a.md"), [0; 24]).unwrap();
        let mine = dir.path().join("mine");
        std::fs::create_dir(&mine).unwrap();
        std::fs::write(mine.join("photo.jpg"), [0; 5000]).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&mine, old.join("vault/link")).unwrap();
        let found = sized(&data);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].size_bytes, 1024);
        // What the page gets is flat, by the names `OldVault` has in types.ts.
        let json = serde_json::to_value(&found[0]).unwrap();
        assert_eq!(json["id"], "vault-put-aside-2026-12-24-1");
        assert_eq!(
            (&json["put_there"], &json["size_bytes"]),
            (&"2026-12-24".into(), &1024.into())
        );

        // Deleting it leaves what the link led to.
        let going = vault::old::take_out(&data, "vault-put-aside-2026-12-24-1").unwrap();
        remove_dir_all_retrying(&going.folder);
        assert!(!going.folder.exists() && mine.join("photo.jpg").exists());
    }

    /// The command needs the app's handle, so what it does in which order is held by text: nothing before
    /// the claim, and the folder has its other name before anything of it goes.
    #[test]
    fn it_is_taken_out_under_the_claim_before_anything_goes() {
        let source = include_str!("old_vaults.rs");
        let body = &source[source.find("pub async fn delete_old_vault(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let mut from = 0;
        for step in [
            "claim_vault_change_async(",
            "old::take_out(",
            "spawn_blocking_result(",
            "forget_vault_key_for(",
            "remove_dir_all_retrying(",
        ] {
            let at = body[from..].find(step);
            from += at.unwrap_or_else(|| panic!("{step} isn't there, or too early"));
        }
    }
}
