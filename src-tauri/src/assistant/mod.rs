// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The assistant (#1440). It thinks once over the whole picture, so PM's own code does the collecting:
//! [`gather`] reads everything relevant and [`bundle`] cuts it to a size a model can hold and says what it
//! left out (#1441). Chat asks a narrower thing of the same reads: [`for_chat`] works out what one question
//! is about and looks up only that (#1442), and only what the person lets that chat see ([`access`]). Nothing here calls a model, writes anything or sends anything.
//!
//! **Two switches, per computer** (`location::opt_in`): the assistant, off until it is turned on in
//! its tab, and its reading of the address book, on with it until it is turned off.
//! Turning the assistant on is where the screen says that contacts are read and may go to a cloud model
//! (Atlas, 29-12-2026), so a later step that calls a model must ask [`Switches::read`] first.

pub mod access;
pub mod bundle;
pub mod cite;
pub mod for_chat;
pub mod gather;
mod mod_data;
pub mod question;

use rusqlite::Connection;
use serde::Serialize;

use crate::error::Result;
use crate::location::opt_in::{ASSISTANT, ASSISTANT_WITHOUT_CONTACTS};

/// What this computer's person has said about the assistant.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Switches {
    /// The assistant is on here.
    pub on: bool,
    /// It may read the address book.
    pub contacts: bool,
}

impl Switches {
    pub fn read(conn: &Connection, device: &str) -> Result<Self> {
        Ok(Self {
            on: ASSISTANT.is_on(conn, device)?,
            contacts: ASSISTANT_WITHOUT_CONTACTS.surely_not_listed(conn, device)?,
        })
    }
}
