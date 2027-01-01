// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mail with a person, on their page (#1506). One of the two places where the address book and the
//! mailboxes meet (the other is `commands/adds_up.rs`): it takes somebody's addresses from People and asks
//! `mail/store/with.rs` which conversations they are in.
//!
//! Only when the person switched it on, in PM's main window, and only for the vault's owner, as all mail is
//! (INVARIANTS.md I-47). Nothing of the answer is kept, and nobody else gets it: not the assistant, which reads
//! a person's timeline without it, and no mod or connected app. Not model-path code.

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::mail::require_own_mail;
use crate::error::Result;
use crate::mail::store::{self, After, WithPage};
use crate::{db, people, AppState};

/// Whether mail shows on people's pages: one switch for all of them. Anything but "on" is off.
const SHOWN: &str = "mail_on_people";

#[derive(Serialize)]
pub struct MailWithPerson {
    /// There is a mailbox to read, so the switch means something.
    pub linked: bool,
    pub shown: bool,
    #[serde(flatten)]
    pub page: WithPage,
}

fn shown(conn: &Connection) -> Result<bool> {
    Ok(db::get_setting(conn, SHOWN)?.as_deref() == Some("on"))
}

fn read(conn: &Connection, person: i64, after: Option<&After>) -> Result<MailWithPerson> {
    let linked = !store::accounts(conn)?.is_empty();
    let shown = shown(conn)?;
    let page = if linked && shown {
        store::with_somebody(conn, &people::addresses_to_find(conn, person)?, after)?
    } else {
        WithPage::default()
    };
    Ok(MailWithPerson {
        linked,
        shown,
        page,
    })
}

/// A page of the mail with somebody, newest first. Empty while it is switched off. No network.
#[tauri::command(async)]
pub fn mail_with_person(
    window: tauri::Window,
    app: AppHandle,
    person: i64,
    after: Option<After>,
) -> Result<MailWithPerson> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    read(&conn, person, after.as_ref())
}

/// Show mail on people's pages, or not.
#[tauri::command]
pub fn show_mail_with_people(window: tauri::Window, app: AppHandle, shown: bool) -> Result<()> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    db::set_setting(&conn, SHOWN, if shown { "on" } else { "off" })
}

#[cfg(test)]
#[path = "mail_people_tests.rs"]
mod tests;
