// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The connection trial: two people each run it, and it finds out which way of joining two computers
//! works between their two homes, and how well. What it sends is random bytes and the trial's own
//! document, never anything of a person's.

mod journal;
mod lab;
#[cfg(feature = "headless")]
pub mod local;
mod measure;
mod ways;

pub use journal::{Journal, Summary};
pub use lab::{Lab, LabConfig, Note, Report, Side, WayResult};
pub use measure::{Measured, Pipe};
pub use ways::Way;
