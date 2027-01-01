// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What helps a person to see their own security mistakes before somebody uses them.
//!
//! What all of it keeps to: it is code and never a cloud model; it works on this computer and sends nothing;
//! it says what it saw and never that something is safe; it stops nobody from doing what they want, and a
//! warning they answered stays answered until what it is about changes.
//!
//! - [`checkup`]: what the safety check in Settings says about the computer and about PM's own settings.
//! - [`disk`]: whether the disk that holds the vault is encrypted.

pub(crate) mod checkup;
pub(crate) mod disk;
