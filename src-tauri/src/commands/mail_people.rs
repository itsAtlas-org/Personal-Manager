// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mail with a person, on their page (#1506). One of the two places where the address book and the
//! mailboxes meet (the other is `commands/adds_up.rs`): it takes somebody's addresses from People and asks
//! `mail/store/with.rs` which conversations they are in.
//!
//! Only when the person switched it on, in PM's main window, and only for the vault's owner, as all mail is
//! (INVARIANTS.md I-47). Nothing of the answer is kept, and nobody else gets it: not the assistant, which reads
//! a person's timeline without it, and no mod or connected app. Not model-path code.
//!
//! The other way round, it says whom the person writes to without having them in People (#1725), when they ask
//! for it in People's Import… menu and at no other time. PM keeps no list of them: it looks anew each time, and
//! only the ones the person ticks are stored, as contacts.

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::mail::require_own_mail;
use crate::error::Result;
use crate::mail::store::{self, After, WithPage};
use crate::people::from_mail::{self, Known, Pick};
use crate::people::import::ImportResult;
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

/// Somebody the person writes to who isn't in People. It has no `Debug`.
#[derive(Serialize)]
pub struct Correspondent {
    pub name: String,
    pub address: String,
    pub mails: usize,
    pub last: String,
    pub known: Known,
}

#[derive(Serialize)]
pub struct WrittenTo {
    /// There is a mailbox to look in.
    pub linked: bool,
    pub people: Vec<Correspondent>,
}

fn written_to(conn: &Connection) -> Result<WrittenTo> {
    let all = store::everybody_written_to(conn)?;
    let asked: Vec<(&str, &str)> = all
        .iter()
        .map(|w| (w.name.as_str(), w.address.as_str()))
        .collect();
    let known = from_mail::look(conn, &asked)?;
    Ok(WrittenTo {
        linked: !store::accounts(conn)?.is_empty(),
        people: all
            .into_iter()
            .zip(known)
            .filter_map(|(w, known)| {
                Some(Correspondent {
                    name: w.name,
                    address: w.address,
                    mails: w.mails,
                    last: w.last,
                    known: known?,
                })
            })
            .collect(),
    })
}

/// Whom the person writes to and doesn't have in People. Looks only in the mail PM has, and keeps nothing.
#[tauri::command(async)]
pub fn people_written_to(window: tauri::Window, app: AppHandle) -> Result<WrittenTo> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    written_to(&conn)
}

/// Save the ones the person ticked as contacts, or their address with the contact they are.
#[tauri::command(async)]
pub fn add_people_written_to(
    window: tauri::Window,
    app: AppHandle,
    picks: Vec<Pick>,
) -> Result<ImportResult> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    // The contacts sync leaves the store to an import while it is written.
    let _importing = state.contacts_sync.importing();
    let conn = state.conn()?;
    let mut done = from_mail::add(&conn, &picks)?;
    // A courtesy, as after every import: failing to count it is no failure of this.
    if let Ok(input) = people::dupes::load(&conn) {
        let (paired, _) = people::import::paired_split(&input);
        done.review = people::import::review_in(&paired, &done.touched);
    }
    drop(conn);
    people::announce_changed(&app);
    Ok(done)
}

#[cfg(test)]
#[path = "mail_people_tests.rs"]
mod tests;
