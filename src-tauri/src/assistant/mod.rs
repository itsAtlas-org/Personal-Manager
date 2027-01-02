// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The assistant (#1440). It thinks once over the whole picture, so PM's own code does the collecting:
//! [`gather`] reads everything relevant and [`bundle`] cuts it to a size a model can hold and says what it
//! left out (#1441). [`sources`] is the list of everything that can be read, with the yes each needs and the
//! places it may be used in (#1712). Once a day a model turns that into a plan: [`report`] is what it is asked and how its
//! answer is read, [`daily`] when that happens and what it may cost (#1444). [`changes`] is the one way
//! anything the assistant wants changed is changed: suggested, asked about, made, and undone (#1445). [`work_log`] is what the
//! user's other AI apps say they are doing, and [`watch`] what was added to the documents and folders they asked
//! PM to watch (#1513): both are read at their source, again and again, by one schedule ([`source`]). [`entry_filing`] is which
//! project each new piece of those belongs to. [`pick`] is
//! the one line a day on top of Focus, chosen by the plan's one call or by PM (#1514). Chat
//! asks a narrower thing of the same reads: [`for_chat`] works out what one question is about and looks up
//! only that (#1442), and only what the person lets that chat see ([`access`]). [`focus`] is a question typed
//! in the Focus box, which the assistant answers from the same look-up (#1446), [`for_app`] one that another app
//! on this computer asks, answered only from what that app may read, and [`about_pm`] one about PM
//! itself, which has none of the person's things in it (#1478). [`letters`] is help with writing a mail (#1498). [`lookup`] is what passes between the box and a chat that
//! looks something up on the web for it. Nothing here calls a model or sends anything;
//! `commands/assistant_report.rs`, `assistant_focus.rs`, `assistant_lookup.rs`, `assistant_about_pm.rs` and `mail_writing.rs` do.
//!
//! **Two switches, per computer** (`location::opt_in`): the assistant, off until it is turned on in
//! its tab, and its reading of the address book, on with it until it is turned off. Health figures have a yes
//! of their own, off until it is given ([`health_yes`]).
//! Turning the assistant on is where the screen says that contacts are read and may go to a cloud model
//! (Atlas, 29-12-2026), so a later step that calls a model must ask [`Switches::read`] first.

pub mod about_pm;
pub mod access;
pub mod against;
pub mod bundle;
pub mod changes;
pub mod cite;
pub mod daily;
pub mod drafts;
pub(crate) mod entries;
pub mod entry_filing;
mod event_times;
pub mod events;
pub mod focus;
pub mod for_app;
pub mod for_chat;
pub mod gather;
mod health_found;
pub mod health_yes;
mod help_search;
pub mod letters;
pub mod lookup;
mod mail_found;
pub mod mail_today;
pub mod memories;
mod mod_data;
mod mood_found;
pub mod noticed;
pub mod orders;
pub mod pick;
pub mod pm_troubles;
pub mod question;
pub mod report;
pub mod rule_words;
pub mod source;
mod sources;
mod trip_days;
pub mod watch;
pub mod watch_lines;
pub mod work_log;

use rusqlite::Connection;
use serde::Serialize;

use crate::error::Result;
use crate::location::opt_in::{
    ASSISTANT, ASSISTANT_SMALL_ASK, ASSISTANT_SMALL_AT_ONCE, ASSISTANT_WITHOUT_CONTACTS,
};

/// What happens with a small change the person asked for ([`changes::Change::is_small`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Small {
    /// They haven't said: PM asks, and after the first yes offers the choice.
    NotSaid,
    /// It is made at once, and shows Undo.
    AtOnce,
    /// PM asks every time.
    Ask,
}

/// What this computer's person has said about the assistant.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Switches {
    /// The assistant is on here.
    pub on: bool,
    /// It may read the address book.
    pub contacts: bool,
    pub small: Small,
}

impl Switches {
    pub fn read(conn: &Connection, device: &str) -> Result<Self> {
        Ok(Self {
            on: ASSISTANT.is_on(conn, device)?,
            contacts: ASSISTANT_WITHOUT_CONTACTS.surely_not_listed(conn, device)?,
            small: if ASSISTANT_SMALL_AT_ONCE.is_on(conn, device)? {
                Small::AtOnce
            } else if ASSISTANT_SMALL_ASK.is_on(conn, device)? {
                Small::Ask
            } else {
                Small::NotSaid
            },
        })
    }

    /// Keep the person's answer about small changes, for this computer.
    pub fn choose_small(conn: &Connection, device: &str, at_once: bool) -> Result<Self> {
        ASSISTANT_SMALL_AT_ONCE.switch(conn, device, at_once)?;
        ASSISTANT_SMALL_ASK.switch(conn, device, !at_once)?;
        Self::read(conn, device)
    }
}
