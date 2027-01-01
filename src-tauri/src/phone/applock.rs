// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `applock.rs` on a phone: the lock there is the page's (`phone/ui/lock.js`), and Android asks for it
//! (`PhonePlugin.kt`). What asks "is it you?" from Rust goes the same way ([`crate::identity::confirm`]).

use super::{Reason, Result};
use crate::error::Error;

pub fn available() -> bool {
    false
}

pub fn verify(_window_handle: isize, _reason: Reason) -> Result<bool> {
    Err(Error::Other("PM's page locks itself on a phone.".into()))
}
