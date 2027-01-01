// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether a voice is the one this device has learned. README.md says how, and how well.

pub mod ear;
pub mod later;
pub mod profile;
pub mod sound;
pub mod speech;

pub use ear::{Broken, Ear, Print, NUMBERS};
pub use later::On;
pub use profile::{Profile, SENTENCES};
pub use speech::Speech;

/// What everything here takes: samples of one channel, from -1 to 1, this many a second.
pub const SAMPLE_RATE: usize = 16_000;
