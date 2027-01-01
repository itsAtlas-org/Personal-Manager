// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The keys that are only in PM's memory: what opens a vault that PM closes ([`crate::closing`]), from when
//! somebody has typed its password until it is closed again. Such a key is in no keychain, so whatever needs
//! it while the vault is open asks here ([`super::current_db_key`]), and after [`let_go`] nobody has it.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use super::lock_box::{BoxKey, Opener};
use super::{db_key_hex, VaultMeta};
use crate::error::Result;
use crate::secret::Secret;

enum Held {
    /// What opens the vault's [`super::lock_box`]. The vault's key is in there, the current one whatever
    /// became of a change of it.
    Box(BoxKey),
    /// The key of a vault with a passphrase of its own.
    Vault(Secret),
}

/// By the vault's id.
static HELD: Mutex<BTreeMap<String, Held>> = Mutex::new(BTreeMap::new());

fn held() -> MutexGuard<'static, BTreeMap<String, Held>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn hold_box_key(vault_id: &str, own: BoxKey) {
    held().insert(vault_id.to_owned(), Held::Box(own));
}

pub(crate) fn hold_vault_key(vault_id: &str, key: Secret) {
    held().insert(vault_id.to_owned(), Held::Vault(key));
}

/// Open the vault's box with what somebody typed, its password or the recovery code, and hold what it gives.
pub(crate) fn open_with(meta: &VaultMeta, typed: &str) -> Result<bool> {
    let Some(the_box) = &meta.lock_box else {
        return Ok(false);
    };
    for by in [Opener::Password, Opener::RecoveryCode] {
        if let Some(own) = the_box.open(&meta.vault_id, by, typed)? {
            hold_box_key(&meta.vault_id, own);
            return Ok(true);
        }
    }
    Ok(false)
}

/// What opens the box of the vault `vault_id`, if somebody has opened it.
pub(crate) fn box_key(vault_id: &str) -> Option<BoxKey> {
    match held().get(vault_id) {
        Some(Held::Box(own)) => Some(own.clone()),
        _ => None,
    }
}

/// Whether anything of the vault `vault_id` is held here. While it is open, that says that PM closes it.
pub(crate) fn holds_one_for(vault_id: &str) -> bool {
    held().contains_key(vault_id)
}

/// The key of the vault with these settings, if it is held here.
pub(super) fn db_key(meta: &VaultMeta) -> Result<Option<Secret>> {
    let held = held();
    match (held.get(&meta.vault_id), &meta.lock_box) {
        (Some(Held::Box(own)), Some(the_box)) => {
            Ok(Some(db_key_hex(&*the_box.vault_key(&meta.vault_id, own)?)))
        }
        (Some(Held::Vault(key)), None) => Ok(Some(key.clone())),
        _ => Ok(None),
    }
}

/// Forget the vault's, which wipes it.
pub(crate) fn let_go(vault_id: &str) {
    held().remove(vault_id);
}

/// Forget all of them.
pub(crate) fn let_go_of_all() {
    held().clear();
}
