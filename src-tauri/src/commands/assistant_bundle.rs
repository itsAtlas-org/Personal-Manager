// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The assistant's two switches and the look at what it reads (#1441): thin commands over
//! [`crate::assistant`]. The main window's only. The assistant counts as on only while developer mode is
//! on too, and both are read again for every look, so a page that is out of date gets a refusal. Nothing
//! here calls a model or sends anything.

use chrono::{DateTime, Utc};
use rusqlite::Connection;
use tauri::{AppHandle, Manager};

use crate::assistant::bundle::{Part, Room};
use crate::assistant::gather::{self, Ask, Mode};
use crate::assistant::Switches;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::location::opt_in::{Kind, ASSISTANT, ASSISTANT_WITHOUT_CONTACTS};
use crate::mods::{devmode, tab::dev_commands};
use crate::AppState;

use super::shared::{main_window_ok, resolve_zone};

fn require_main_window(window: &tauri::Window) -> Result<()> {
    if main_window_ok(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "The assistant can only be used from PM's main window.".into(),
        ))
    }
}

/// Run `work` on the open store with this computer's raw id and its developer mode, off the UI's thread.
async fn on_the_store<T: Send + 'static>(
    window: tauri::Window,
    work: impl FnOnce(&Connection, &str, bool) -> Result<T> + Send + 'static,
) -> Result<T> {
    require_main_window(&window)?;
    let app: AppHandle = window.app_handle().clone();
    spawn_blocking_result("the assistant", move || {
        let device = crate::location::commands::this_device(&app)?;
        let here = dev_commands::this_device(&app).map_err(|e| Error::Other(e.to_string()))?;
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        // The vault can have closed since the device was named: off, and nothing cleared.
        let developer = here.is_open_in(&state) && devmode::is_on(&conn, &here)?;
        work(&conn, &device, developer)
    })
    .await
}

/// What the switches come to: off while developer mode is, whatever the record says.
fn switches(conn: &Connection, device: &str, developer: bool) -> Result<Switches> {
    let stored = Switches::read(conn, device)?;
    Ok(Switches {
        on: stored.on && developer,
        ..stored
    })
}

/// Switch one of the records and answer with what holds now.
fn switch(
    conn: &Connection,
    device: &str,
    developer: bool,
    kind: Kind,
    listed: bool,
) -> Result<Switches> {
    if !developer {
        return Err(Error::Other(
            "Turn on developer mode first: the assistant is still being built.".into(),
        ));
    }
    kind.switch(conn, device, listed)?;
    switches(conn, device, developer)
}

/// The bundle a model would get now, exactly.
fn look(
    conn: &Connection,
    switches: Switches,
    mode: Mode,
    window: Option<i64>,
    since: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> Result<Vec<Part>> {
    if !switches.on {
        return Err(Error::Other(
            "The assistant is off on this computer. Turn it on in Settings, Developer.".into(),
        ));
    }
    let ask = Ask {
        mode,
        now,
        zone: resolve_zone(conn),
        since,
        contacts: switches.contacts,
        room: Room::for_window(window),
    };
    gather::gather(conn, &ask)
}

fn instant(at: &str) -> Result<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(at)
        .map(|at| at.with_timezone(&Utc))
        .map_err(|_| Error::Other("That isn't a time PM can read.".into()))
}

/// Whether the assistant is on here, and whether it may read contacts.
#[tauri::command]
pub async fn assistant_state(window: tauri::Window) -> Result<Switches> {
    on_the_store(window, switches).await
}

#[tauri::command]
pub async fn set_assistant_on(window: tauri::Window, enabled: bool) -> Result<Switches> {
    on_the_store(window, move |conn, device, dev| {
        switch(conn, device, dev, ASSISTANT, enabled)
    })
    .await
}

#[tauri::command]
pub async fn set_assistant_contacts(window: tauri::Window, enabled: bool) -> Result<Switches> {
    on_the_store(window, move |conn, device, dev| {
        switch(conn, device, dev, ASSISTANT_WITHOUT_CONTACTS, !enabled)
    })
    .await
}

/// What the assistant would read, for a model served with `model_window` tokens (`None`: not known),
/// marking what is newer than `since`. Nothing is sent.
#[tauri::command]
pub async fn assistant_bundle(
    window: tauri::Window,
    mode: Mode,
    model_window: Option<i64>,
    since: Option<String>,
) -> Result<Vec<Part>> {
    let since = since.map(|at| instant(&at)).transpose()?;
    on_the_store(window, move |conn, device, dev| {
        let switches = switches(conn, device, dev)?;
        look(conn, switches, mode, model_window, since, Utc::now())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::bundle::Kind as SectionKind;

    const ME: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn a_store() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        (dir, state)
    }

    fn a_look(conn: &Connection, switches: Switches) -> Result<Vec<Part>> {
        look(conn, switches, Mode::WhatChanged, None, None, Utc::now())
    }

    #[test]
    fn it_is_off_until_switched_on_and_off_whenever_developer_mode_is() {
        let (_dir, state) = a_store();
        let conn = state.conn().unwrap();
        assert!(!switches(&conn, ME, true).unwrap().on);
        assert!(switch(&conn, ME, false, ASSISTANT, true).is_err());
        assert!(!switches(&conn, ME, true).unwrap().on);

        let now = switch(&conn, ME, true, ASSISTANT, true).unwrap();
        assert!(now.on && now.contacts);
        assert!(!switches(&conn, ME, false).unwrap().on);
        assert!(!switches(&conn, "another computer", true).unwrap().on);

        let now = switch(&conn, ME, true, ASSISTANT_WITHOUT_CONTACTS, true).unwrap();
        assert!(now.on && !now.contacts);
    }

    #[test]
    fn a_look_is_refused_while_it_is_off() {
        let (_dir, state) = a_store();
        let conn = state.conn().unwrap();
        assert!(a_look(&conn, switches(&conn, ME, true).unwrap()).is_err());
        switch(&conn, ME, true, ASSISTANT, true).unwrap();
        assert!(a_look(&conn, switches(&conn, ME, false).unwrap()).is_err());
        assert_eq!(
            a_look(&conn, switches(&conn, ME, true).unwrap())
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn contacts_switched_off_are_named_as_off() {
        let (_dir, state) = a_store();
        let conn = state.conn().unwrap();
        let parts = a_look(
            &conn,
            Switches {
                on: true,
                contacts: false,
            },
        )
        .unwrap();
        let people = parts[0]
            .sections
            .iter()
            .find(|s| s.kind == SectionKind::People)
            .unwrap();
        assert!(people.lines.is_empty());
        assert!(people.note.unwrap().contains("contacts"));
    }

    #[test]
    fn a_locked_store_is_refused() {
        let (_dir, state) = a_store();
        drop(state.take_conn());
        assert!(state.conn().is_err());
    }
}
