// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The assistant's switches and the look at what it reads (#1441): thin commands over
//! [`crate::assistant`], for its tab. The main window's only. The switches are read again for every look, so
//! a page that is out of date gets a refusal. Nothing here calls a model or sends anything.

use chrono::{DateTime, Utc};
use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

use crate::assistant::bundle::{Part, Room};
use crate::assistant::gather::{self, Ask, Mode};
use crate::assistant::health_yes::{Company, HealthYes};
use crate::assistant::Switches;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::location::opt_in::{Kind, ASSISTANT, ASSISTANT_WITHOUT_CONTACTS};
use crate::mods::voice::VOICE_CHANGED;
use crate::AppState;

use super::assistant_changes::require_changes_window;
use super::shared::{main_window_ok, resolve_zone};

pub(super) fn require_main_window(window: &tauri::Window) -> Result<()> {
    if main_window_ok(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "The assistant can only be used from PM's main window.".into(),
        ))
    }
}

/// Run `work` on the open store with this computer's raw id, off the UI's thread.
async fn on_the_store<T: Send + 'static>(
    window: tauri::Window,
    work: impl FnOnce(&Connection, &str) -> Result<T> + Send + 'static,
) -> Result<T> {
    require_main_window(&window)?;
    let app: AppHandle = window.app_handle().clone();
    spawn_blocking_result("the assistant", move || {
        let device = crate::location::commands::this_device(&app)?;
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        work(&conn, &device)
    })
    .await
}

/// Switch one of the records and answer with what holds now.
fn switch(conn: &Connection, device: &str, kind: Kind, listed: bool) -> Result<Switches> {
    kind.switch(conn, device, listed)?;
    Switches::read(conn, device)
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
            "The assistant is off on this computer. Turn it on in Settings, under Assistant."
                .into(),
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
    on_the_store(window, Switches::read).await
}

#[tauri::command]
pub async fn set_assistant_on(window: tauri::Window, enabled: bool) -> Result<Switches> {
    let app = window.app_handle().clone();
    let now = on_the_store(window, move |conn, device| {
        switch(conn, device, ASSISTANT, enabled)
    })
    .await?;
    // Its plan takes the briefing's place or gives it back, and the Focus box says what it can do.
    let _ = app.emit(crate::briefing::BRIEFING_UPDATED_EVENT, ());
    // Talking with it comes and goes with it (`voice::talk_on`).
    let _ = app.emit(VOICE_CHANGED, ());
    Ok(now)
}

#[tauri::command]
pub async fn set_assistant_contacts(window: tauri::Window, enabled: bool) -> Result<Switches> {
    on_the_store(window, move |conn, device| {
        switch(conn, device, ASSISTANT_WITHOUT_CONTACTS, !enabled)
    })
    .await
}

/// Whether a small change the person asked for is made at once, or PM asks every time.
#[tauri::command]
pub async fn set_assistant_small(window: tauri::Window, at_once: bool) -> Result<Switches> {
    require_changes_window(&window)?;
    let app: AppHandle = window.app_handle().clone();
    spawn_blocking_result("the assistant", move || {
        let device = crate::location::commands::this_device(&app)?;
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        Switches::choose_small(&conn, &device, at_once)
    })
    .await
}

/// Whether the assistant may see the person's health figures, and whose models may.
#[tauri::command]
pub async fn assistant_health(window: tauri::Window) -> Result<HealthYes> {
    on_the_store(window, HealthYes::read).await
}

#[tauri::command]
pub async fn set_assistant_health(window: tauri::Window, enabled: bool) -> Result<HealthYes> {
    on_the_store(window, move |conn, device| {
        HealthYes::switch(conn, device, enabled)
    })
    .await
}

/// Whether it may see the moods they logged too, for the same readers.
#[tauri::command]
pub async fn set_assistant_moods(window: tauri::Window, enabled: bool) -> Result<HealthYes> {
    on_the_store(window, move |conn, device| {
        HealthYes::let_moods(conn, device, enabled)
    })
    .await
}

/// The same for one company's models.
#[tauri::command]
pub async fn set_assistant_health_company(
    window: tauri::Window,
    company: Company,
    enabled: bool,
) -> Result<HealthYes> {
    on_the_store(window, move |conn, device| {
        HealthYes::let_company(conn, device, company, enabled)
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
    on_the_store(window, move |conn, device| {
        let switches = Switches::read(conn, device)?;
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
    fn it_is_off_until_switched_on_and_only_for_this_computer() {
        let (_dir, state) = a_store();
        let conn = state.conn().unwrap();
        assert!(!Switches::read(&conn, ME).unwrap().on);

        let now = switch(&conn, ME, ASSISTANT, true).unwrap();
        assert!(now.on && now.contacts);
        assert!(!Switches::read(&conn, "another computer").unwrap().on);

        let now = switch(&conn, ME, ASSISTANT_WITHOUT_CONTACTS, true).unwrap();
        assert!(now.on && !now.contacts);
        assert!(!switch(&conn, ME, ASSISTANT, false).unwrap().on);
    }

    #[test]
    fn a_look_is_refused_while_it_is_off() {
        let (_dir, state) = a_store();
        let conn = state.conn().unwrap();
        assert!(a_look(&conn, Switches::read(&conn, ME).unwrap()).is_err());
        let on = switch(&conn, ME, ASSISTANT, true).unwrap();
        assert_eq!(a_look(&conn, on).unwrap().len(), 1);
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
                small: crate::assistant::Small::NotSaid,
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
