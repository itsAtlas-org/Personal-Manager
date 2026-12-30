// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Outlook and Microsoft 365 contacts, the pure core: no DB, no network and no clock, so every rule is
//! a table test.
//!
//! - [`map`]: a contact as Microsoft Graph answers it, as one of PM's people, with its categories as
//!   the labels it is in.
//!
//! There is no writing half: PM reads Outlook and changes nothing there. Not model-path code: nothing
//! on a model path may name it (the contacts write fence). Nothing here derives `Debug` for a type
//! holding contact values, and nothing puts a value into an error.

pub mod map;
