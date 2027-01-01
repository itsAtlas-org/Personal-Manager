// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Your places" in Teach (#1707): see, add, rename, join and delete them. The list is [`crate::your_places`]'s, and
//! what an address says of where it is comes from the lists on this computer.
//!
//! The page is never told a position: it gets the name, the town and how exactly PM knows it. Every command is the
//! main window's.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::map_data::Map;
use crate::mods::api::events;
use crate::your_places::{self, Exact, Kind, LookedUp, Whereabouts};
use crate::AppState;

#[derive(Serialize)]
pub struct OwnPlaceView {
    id: i64,
    name: String,
    kind: Kind,
    exact: Exact,
    /// In words, once the list of towns is here: "Leith and Edinburgh, United Kingdom".
    town: Option<String>,
    source: String,
    confirmed: bool,
}

/// What PM finds for what the person typed, before they keep it.
#[derive(Serialize)]
#[serde(tag = "what", rename_all = "snake_case")]
pub enum FoundPlace {
    Here {
        exact: Exact,
        town: Option<String>,
    },
    /// A list may say: of this country, or of the world's towns where that is empty.
    Needs {
        country: &'static str,
    },
    Unknown,
    NoTown,
}

fn require_main_window(window: &tauri::Window) -> Result<()> {
    if super::shared::main_window_ok(window.label()) {
        return Ok(());
    }
    Err(Error::Other(
        "Your places can only be changed in PM's main window.".into(),
    ))
}

/// Every place as it stands. The list first and the towns after it, so that the two locks are never held
/// together.
fn views(app: &AppHandle) -> Result<Vec<OwnPlaceView>> {
    let places = your_places::all(&*app.state::<AppState>().conn()?)?;
    if places.is_empty() {
        return Ok(Vec::new());
    }
    Ok(app.state::<Map>().with_lists(|lists| {
        let view = |place: your_places::OwnPlace| OwnPlaceView {
            town: your_places::town_of(lists, place.at),
            id: place.id,
            name: place.name,
            kind: place.kind,
            exact: place.at.exact,
            source: place.source,
            confirmed: place.confirmed,
        };
        places.into_iter().map(view).collect()
    }))
}

fn look_up(app: &AppHandle, text: &str, spot: bool) -> Result<(LookedUp, Option<String>)> {
    let text = your_places::where_of(text)?;
    let wanted = crate::people::address_text::wanted(text);
    Ok(app.state::<Map>().with_lists(|lists| {
        let found = your_places::look_up(lists, text, &wanted, spot);
        let town = match found {
            LookedUp::Here(at) => your_places::town_of(lists, at),
            _ => None,
        };
        (found, town)
    }))
}

/// The position to keep, or why there is none, as the page says it beside the box already.
fn to_keep(app: &AppHandle, text: &str, spot: bool) -> Result<Whereabouts> {
    match look_up(app, text, spot)?.0 {
        LookedUp::Here(at) => Ok(at),
        LookedUp::Needs(_) => Err(Error::Other(
            "PM needs the lists of postcodes and towns to find that.".into(),
        )),
        LookedUp::Unknown => Err(Error::Other(
            "PM can't tell where that is. Add the town or the country, or paste the position."
                .into(),
        )),
        LookedUp::NoTown => Err(Error::Other(
            "There is no town near there. Keep the exact spot instead.".into(),
        )),
    }
}

/// `work` on the list, then how it stands. The maps that show it hear that it changed, and not what.
async fn on_list(
    window: tauri::Window,
    app: AppHandle,
    work: impl FnOnce(&AppHandle) -> Result<()> + Send + 'static,
) -> Result<Vec<OwnPlaceView>> {
    require_main_window(&window)?;
    spawn_blocking_result("your places", move || {
        work(&app)?;
        events::app_places_changed(&app);
        views(&app)
    })
    .await
}

#[tauri::command]
pub async fn get_own_places(window: tauri::Window, app: AppHandle) -> Result<Vec<OwnPlaceView>> {
    require_main_window(&window)?;
    spawn_blocking_result("your places", move || views(&app)).await
}

/// What PM makes of `text`, with nothing kept.
#[tauri::command]
pub async fn find_own_place(
    window: tauri::Window,
    app: AppHandle,
    text: String,
    spot: bool,
) -> Result<FoundPlace> {
    require_main_window(&window)?;
    spawn_blocking_result("your places", move || {
        let (found, town) = look_up(&app, &text, spot)?;
        Ok(match found {
            LookedUp::Here(at) => FoundPlace::Here {
                exact: at.exact,
                town,
            },
            LookedUp::Needs(country) => FoundPlace::Needs { country },
            LookedUp::Unknown => FoundPlace::Unknown,
            LookedUp::NoTown => FoundPlace::NoTown,
        })
    })
    .await
}

/// Add a place, or with `id` change one. Without `at` one that is there stays where it is.
#[tauri::command]
pub async fn save_own_place(
    window: tauri::Window,
    app: AppHandle,
    id: Option<i64>,
    name: String,
    kind: Kind,
    at: Option<String>,
    spot: bool,
) -> Result<Vec<OwnPlaceView>> {
    on_list(window, app, move |app| {
        your_places::name_of(&name)?;
        let at = match at {
            Some(text) => Some(to_keep(app, &text, spot)?),
            None => None,
        };
        let conn = app.state::<AppState>();
        let conn = conn.conn()?;
        match (id, at) {
            (Some(id), at) => your_places::change(&conn, id, &name, kind, at),
            (None, Some(at)) => {
                your_places::add(&conn, &name, kind, at, your_places::BY_HAND).map(|_| ())
            }
            (None, None) => Err(Error::Other("Say where the place is.".into())),
        }
    })
    .await
}

/// Make two into one, which keeps the name of `keep`.
#[tauri::command]
pub async fn join_own_places(
    window: tauri::Window,
    app: AppHandle,
    keep: i64,
    gone: i64,
) -> Result<Vec<OwnPlaceView>> {
    on_list(window, app, move |app| {
        your_places::join(&*app.state::<AppState>().conn()?, keep, gone)
    })
    .await
}

#[tauri::command]
pub async fn delete_own_place(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
) -> Result<Vec<OwnPlaceView>> {
    on_list(window, app, move |app| {
        your_places::delete(&*app.state::<AppState>().conn()?, id)
    })
    .await
}
