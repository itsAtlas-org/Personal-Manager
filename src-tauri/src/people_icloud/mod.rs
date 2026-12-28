// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Apple (iCloud) Contacts, the pure core: no DB, no network and no clock in any of it, so every
//! rule is a table test.
//!
//! - [`map`]: a vCard card from iCloud's address book as one of PM's people or as one of its lists
//!   (iCloud stores a list as a card of its own), through the vCard parser PM already has.
//! - [`patch`]: one card changed in place, line by line, with everything PM doesn't model kept as it is.
//! - [`plan`]: what is sent for one person, a changed card or a new one.
//! - [`lists`]: what is sent for one list, the same two ways.
//!
//! Not model-path code: nothing on a model path may name it (the contacts write fence). Nothing
//! here derives `Debug` for a type holding contact values, and nothing puts a value into an error.

pub mod lists;
pub mod map;
pub mod patch;
pub mod plan;
pub mod untouched;
