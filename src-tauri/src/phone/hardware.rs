// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What locks the key of the person's voice ([`crate::voice_profile`]) once more: a key of its own in the phone's
//! secure hardware, which Android makes and never gives away, and which opens nothing while the phone is locked
//! (`Keys.kt`). The accounts' secrets can't have that: new mail has to come while the phone lies there. A voice
//! is only ever checked while somebody uses PM.

use std::sync::OnceLock;

use zeroize::Zeroizing;

use crate::error::{Error, Result};
use crate::secret::Secret;

/// The ways into Android. Each gives nothing when Android says no.
pub struct Hardware {
    /// Lock it with a new key. What the one before locked can't be opened any more.
    pub lock: fn(&[u8]) -> Option<Vec<u8>>,
    pub open: fn(&[u8]) -> Option<Vec<u8>>,
    /// Delete the key.
    pub forget: fn(),
}

static HARDWARE: OnceLock<Hardware> = OnceLock::new();

/// The app's side hands them over at the start.
pub fn start(hardware: Hardware) {
    let _ = HARDWARE.set(hardware);
}

pub(crate) fn lock(what: &str) -> Result<Zeroizing<String>> {
    HARDWARE
        .get()
        .and_then(|hardware| (hardware.lock)(what.as_bytes()))
        .map(|locked| Zeroizing::new(hex::encode(locked)))
        .ok_or_else(|| Error::Other("This phone can't keep a key for your voice.".into()))
}

pub(crate) fn open(locked: &Secret) -> Option<Secret> {
    let locked = hex::decode(locked.expose()).ok()?;
    let open = (HARDWARE.get()?.open)(&locked)?;
    match String::from_utf8(open) {
        Ok(open) => Some(Secret::from(open)),
        Err(e) => {
            drop(Zeroizing::new(e.into_bytes()));
            None
        }
    }
}

pub(crate) fn forget() {
    if let Some(hardware) = HARDWARE.get() {
        (hardware.forget)();
    }
}
