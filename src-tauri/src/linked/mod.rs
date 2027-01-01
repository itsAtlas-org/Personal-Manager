// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's other devices (INVARIANTS.md I-56): a phone and a laptop keep the same tasks, projects and
//! Pinboard, and tell each other what changed.
//!
//! `marks` says what changed here and when. [`tell`] makes of that what the other device has to hear, [`take`]
//! puts what it says into this store, and [`talk`] is the conversation: who speaks when, and what is known to
//! have arrived. None of them knows how the two are connected, so that all of it can be tried between two
//! stores on one computer, with a connection that breaks off at any moment (`tests`).
//!
//! [`handed`] brings the links shared on the phone to the computer.
//!
//! [`lend`] and [`borrow`] are for something else: the computer's model answers for the phone's assistant.
//!
//! [`keep`] holds which devices are linked, and [`run`] the connections: the `pm-link` crate (`link/`) finds
//! the other device and carries what is said.

pub(crate) mod borrow;
pub(crate) mod cards;
pub(crate) mod differ;
pub(crate) mod handed;
mod health;
pub(crate) mod keep;
mod leave;
mod lend;
pub(crate) mod record;
pub(crate) mod run;
mod say;
pub(crate) mod store;
mod take;
mod talk;
mod tell;

#[cfg(test)]
mod tests;

pub(crate) use lend::LENDS;
use take::Changed;
pub(crate) use talk::TAKES_HEALTH;

/// Say what a message from another device changed, as if it had been done here. Never while holding the DB
/// guard.
fn announce(app: &tauri::AppHandle, changed: Changed) {
    use crate::mods::api::events;
    if changed.tasks {
        crate::tasks::announce_changed(app);
    }
    if changed.projects {
        crate::event_projects::announce_changed(app);
    }
    for change in changed.names {
        events::announce_project_change(app, change);
    }
    if changed.board {
        events::app_storage_changed(app, crate::marks::BOARD.0);
        // A phone's page shows the board itself.
        #[cfg(mobile)]
        let _ = tauri::Emitter::emit(app, crate::phone::board::CHANGED, ());
    }
    if changed.links {
        match cfg!(mobile) {
            true => drop(tauri::Emitter::emit(app, run::CHANGED, ())),
            false => handed::save_all(app),
        }
    }
    if changed.health {
        crate::health::reading::announce(app);
    }
}
