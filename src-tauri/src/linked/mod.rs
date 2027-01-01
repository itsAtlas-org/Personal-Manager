// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's other devices (INVARIANTS.md I-56): a phone and a laptop keep the same tasks, projects and
//! Pinboard, and tell each other what changed.
//!
//! `marks` says what changed here and when. [`tell`] makes of that what the other device has to hear, [`take`]
//! puts what it says into this store, and [`talk`] is the conversation: who speaks when, and what is known to
//! have arrived. None of them knows how the two are connected, so that all of it can be tried between two
//! stores on one computer, with a connection that breaks off at any moment (`tests`).

mod cards;
mod health;
mod say;
mod store;
mod take;
mod talk;
mod tell;

#[cfg(test)]
mod tests;

pub(crate) use take::Changed;
pub(crate) use talk::Talk;
