// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own list of people, for a mod of Atlas's that asked for it to help the person remember who somebody is
//! (`ui.pickPeople`, INVARIANTS.md I-40): thin commands over `crate::people::for_remembering`, for the main window
//! alone.
//!
//! Two presses of the person's: one on somebody, which shows what PM knows of them, and one to hand over what is
//! still ticked. The window names a person and a fact by PM's own ids, and what goes to the mod is read again here
//! from those: nothing a window says of somebody reaches a mod.

use serde::Deserialize;
use tauri::{AppHandle, Manager, Window};

use super::shared::require_people_main_window;
use crate::blocking::spawn_blocking_result;
use crate::error::Result;
use crate::mods::api::{hand_people, ToldFact, ToldPerson};
use crate::people::for_remembering::{self, AtEvent, Fact, Someone, Ticked};
use crate::AppState;

/// The event people are wanted for, as `calendar.agenda` names one.
#[derive(Deserialize)]
pub struct OfEvent {
    pub uid: String,
    pub start: String,
}

/// Who is at the event a mod asked about. `None` when it has gone.
#[tauri::command]
pub async fn mod_people_at(
    window: Window,
    app: AppHandle,
    event: OfEvent,
) -> Result<Option<AtEvent>> {
    require_people_main_window(&window)?;
    spawn_blocking_result("who is at an event", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        for_remembering::at_event(&conn, &event.uid, &event.start)
    })
    .await
}

/// People of the address book by what is typed.
#[tauri::command]
pub async fn mod_find_people(
    window: Window,
    app: AppHandle,
    words: String,
) -> Result<Vec<Someone>> {
    require_people_main_window(&window)?;
    spawn_blocking_result("people by name", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        for_remembering::find(&conn, &words)
    })
    .await
}

/// The person pressed the button in that list: hand `session`'s frame, which asked for it, what they ticked of each
/// of `people`, and the names in `others` that are guests of `event`. Answers whether it was told.
#[tauri::command]
pub async fn mod_hand_people(
    window: Window,
    app: AppHandle,
    session: String,
    people: Vec<Ticked>,
    event: Option<OfEvent>,
    others: Vec<String>,
) -> Result<bool> {
    require_people_main_window(&window)?;
    spawn_blocking_result("the people you picked", move || {
        let told = {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            let mut told: Vec<ToldPerson> = for_remembering::ticked(&conn, &people)?
                .into_iter()
                .map(told)
                .collect();
            let at = match &event {
                Some(event) if !others.is_empty() => {
                    for_remembering::at_event(&conn, &event.uid, &event.start)?
                }
                _ => None,
            };
            let guests = at.map(|at| at.others).unwrap_or_default();
            told.extend(
                guests
                    .into_iter()
                    .filter(|name| others.contains(name))
                    .map(|name| ToldPerson {
                        key: None,
                        name,
                        facts: Vec::new(),
                    }),
            );
            told
        };
        Ok(hand_people(&app, &session, &told).sent > 0)
    })
    .await
}

fn told(one: Someone) -> ToldPerson {
    ToldPerson {
        key: Some(one.key),
        name: one.name,
        facts: one
            .facts
            .into_iter()
            .map(|fact| {
                let Fact {
                    id: _,
                    kind,
                    label,
                    value,
                    title,
                    on,
                } = fact;
                ToldFact {
                    kind,
                    label,
                    value,
                    title,
                    on,
                }
            })
            .collect(),
    }
}
