// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's engine on a phone. The app itself is in `phone/` (its own crate, with the page and Android's
//! side); this is what the engine needs to be told, or to do differently, where there is one screen, no
//! tray and no keychain.
//!
//! What a phone doesn't have at all answers with "no" here, so that the rest of the engine asks the same
//! questions everywhere: folders can't be picked, windows can't be minimised, nothing floats on top.

pub mod board;
pub mod health;
pub mod kept;
pub mod keyring;
#[cfg_attr(not(mobile), allow(dead_code))]
pub mod voice;
pub mod watch;

#[cfg(mobile)]
mod absent;
#[cfg(mobile)]
pub mod ask;
#[cfg(mobile)]
pub mod copying;
#[cfg(mobile)]
pub mod files;
#[cfg(mobile)]
pub mod hardware;
#[cfg(mobile)]
pub mod links;
#[cfg(mobile)]
pub mod open;
#[cfg(mobile)]
pub use absent::{Computer, ComputerBuilder, PickFolder};
#[cfg(mobile)]
pub use ask::plugin;
