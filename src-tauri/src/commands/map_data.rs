// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The "Map data" window (#1269): whether PM streams the map and how near while people are shown on it, the
//! areas the person downloaded and the folder they go to, the lists that place an address, and what else is kept
//! of it on this computer. Only PM's own window turns streaming on or downloads anything; a mod can ask for the
//! window, on an area or a country, and no more. Clear takes every
//! vault's kept squares on this computer, since the size beside it counts them all, and leaves the areas.
//!
//! Where areas are kept is chosen in the system's own folder window, opened here: the page is shown the folder
//! and never says one.

#[cfg(mobile)]
use crate::phone::PickFolder as _;
use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::error::{Error, Result};
use crate::map_data::folders::{self, Fences};
use crate::map_data::grid::{Bounds, DETAILS, MOST_SQUARES};
use crate::map_data::lists::{self, ListView, Missed};
use crate::map_data::{
    cache, parts, AreaView, Deleted, Map, Part, Place, Refusal, GLANCE, PATIENT,
};
use crate::mods::api::events;
use crate::{hardware, localfolder, paths, AppState};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapDataInfo {
    streaming: bool,
    /// What the kept squares take up on this computer.
    kept_bytes: u64,
    /// The most they may take up, and for how long one is kept.
    kept_cap_bytes: u64,
    kept_days: i64,
    credit: String,
    areas: Vec<AreaView>,
    /// The folder an area that is downloaded now goes to, and whether that is PM's own.
    folder: String,
    folder_is_own: bool,
    /// PM couldn't read all of a list of areas, so files of ones it doesn't show may be in folders the person
    /// chose.
    list_unread: bool,
    /// Whether squares nearer than town level are kept back from a page that shows people.
    town_level: bool,
    /// The lists of postcodes and towns that are here; the ones that were asked for, the first of which is
    /// being downloaded while the others wait; and the ones that didn't come.
    lists: Vec<ListView>,
    lists_coming: Vec<String>,
    lists_missed: Vec<Missed>,
    /// The ones that a press on Download would get.
    lists_to_get: Vec<&'static str>,
}

/// How big an area would be, as near as `max_zoom`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AreaSize {
    max_zoom: u32,
    squares: u64,
    /// About how many bytes, and in how many parts those come.
    bytes: u64,
    parts: u64,
    too_large: bool,
}

fn info(map: &Map, areas: Vec<AreaView>) -> MapDataInfo {
    // In this order, so that one that comes or doesn't just now is in one of the three.
    let lists_coming = map.lists_on_their_way();
    let lists_missed = map.lists_missed();
    let chosen = map.chosen_folder();
    MapDataInfo {
        streaming: map.streaming(),
        kept_bytes: map.kept_bytes(),
        kept_cap_bytes: cache::CAP,
        kept_days: cache::KEEP_DAYS,
        credit: map.credit(),
        areas,
        folder_is_own: chosen.is_none(),
        folder: (chosen.unwrap_or_else(|| map.own_folder()))
            .to_string_lossy()
            .into_owned(),
        list_unread: map.list_unread(),
        town_level: !*map.streets().borrow(),
        lists: map.lists(),
        lists_coming,
        lists_missed,
        lists_to_get: map.lists_to_get(),
    }
}

fn refused(why: Refusal) -> Error {
    Error::Other(why.words().into())
}

/// `work` on the map, off the async runtime: it reads and writes files. Returns how things stand after, the
/// areas by `areas`: [`Map::areas`] asks each folder the person chose, and [`Map::areas_as_last_seen`] is for
/// an answer that waits for none.
async fn on_map(
    app: AppHandle,
    areas: fn(&Map) -> Vec<AreaView>,
    work: impl FnOnce(&AppHandle, &Map) -> Result<()> + Send + 'static,
) -> Result<MapDataInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let map = app.state::<Map>();
        work(&app, &map)?;
        let now = info(&map, areas(&map));
        // Looking at the areas is how one is found missing, and the frames that draw them hear of it.
        if map.news() {
            events::map_changed(&app);
        }
        Ok(now)
    })
    .await
    .map_err(|_| Error::Other("PM couldn't look at the map's data.".into()))?
}

#[tauri::command]
pub async fn get_map_data(app: AppHandle) -> Result<MapDataInfo> {
    on_map(app, Map::areas, |_, _| Ok(())).await
}

/// Turn streaming on or off, and tell the frames that draw the map. Off is off at once, also when that
/// couldn't be saved, and the answer waits for no folder.
#[tauri::command]
pub async fn set_map_streaming(app: AppHandle, on: bool) -> Result<MapDataInfo> {
    on_map(app, Map::areas_as_last_seen, move |app, map| {
        let saved = map.set_streaming(on);
        events::map_changed(app);
        saved.map_err(|_| {
            Error::Other(if on {
                "PM couldn't save that, so streaming stays off. Check that the disk isn't full and try again.".into()
            } else {
                "Streaming is off, but PM couldn't save that, so it will be on again the next time PM starts. Check that the disk isn't full and try again.".into()
            })
        })
    })
    .await
}

/// Stream to town level only for a page that shows people, or as near as it goes. Town level holds at once,
/// also when that couldn't be saved.
#[tauri::command]
pub async fn set_map_town_level(app: AppHandle, on: bool) -> Result<MapDataInfo> {
    on_map(app, Map::areas_as_last_seen, move |app, map| {
        let saved = map.set_streets(!on);
        events::map_changed(app);
        saved.map_err(|_| {
            Error::Other(if on {
                "This is on, but PM couldn't save that, so it will be off again the next time PM starts. Check that the disk isn't full and try again.".into()
            } else {
                "PM couldn't save that, so this stays on. Check that the disk isn't full and try again.".into()
            })
        })
    })
    .await
}

/// Download the lists that say where the world's postcodes and towns are, those that aren't here: the person
/// pressed the button. They come one after another, whatever becomes of the window. Answers at once.
#[tauri::command]
pub async fn download_place_lists(app: AppHandle) -> Result<MapDataInfo> {
    on_map(app, Map::areas_as_last_seen, |app, map| {
        for list in map.want_lists(map.lists_to_get()) {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if app.state::<Map>().bring_list(list).await.is_ok() {
                    // Somebody may have a place on the map now who had none.
                    events::people_changed(&app);
                }
            });
        }
        Ok(())
    })
    .await
}

/// Whether some of the person's photos could say their town if the list of towns were here, which it isn't.
#[tauri::command]
pub async fn photos_want_towns(app: AppHandle) -> Result<bool> {
    crate::blocking::spawn_blocking_result("photo towns", move || {
        let map = app.state::<Map>();
        let coming = map.lists_on_their_way();
        if map.named_towns().is_some() || coming.iter().any(|list| list == lists::TOWNS) {
            return Ok(false);
        }
        crate::ingest::photo_towns::any_waits(&*app.state::<AppState>().conn()?)
    })
    .await
}

/// Take back the lists that wait, and stop the download of the one that is on its way. Those that are here stay.
#[tauri::command]
pub async fn stop_place_lists(app: AppHandle) -> Result<MapDataInfo> {
    on_map(app, Map::areas_as_last_seen, |_, map| {
        map.stop_lists();
        Ok(())
    })
    .await
}

/// Delete all of the lists.
#[tauri::command]
pub async fn delete_place_lists(app: AppHandle) -> Result<MapDataInfo> {
    on_map(app, Map::areas_as_last_seen, |app, map| {
        let gone = map.delete_lists();
        events::people_changed(app);
        gone.map_err(|_| {
            Error::Other("PM couldn't delete all of the lists. Try again in a moment.".into())
        })
    })
    .await
}

/// Delete the squares PM kept.
#[tauri::command]
pub async fn clear_map_data(app: AppHandle) -> Result<MapDataInfo> {
    on_map(app, Map::areas, |_, map| {
        map.clear().map_err(|_| {
            Error::Other("PM couldn't delete all of it. Try again in a moment.".into())
        })
    })
    .await
}

/// What downloading an area would come to, for each of the ways to do it. Asks nobody anything.
#[tauri::command]
pub fn size_map_area(bounds: Bounds) -> Vec<AreaSize> {
    DETAILS
        .into_iter()
        .map(|max_zoom| {
            let squares = bounds.count(max_zoom);
            let bytes = bounds.about_bytes(max_zoom);
            AreaSize {
                max_zoom,
                squares,
                bytes,
                parts: parts(squares, bytes),
                too_large: squares > MOST_SQUARES,
            }
        })
        .collect()
}

fn fences(app: &AppHandle) -> Result<Fences> {
    let own = paths::data_dir(app)?;
    let state = app.state::<AppState>();
    let connected = {
        let conn = state.conn()?;
        localfolder::tracked_roots(&conn)?
    };
    let written = Fences {
        vault: state
            .active_vault_place()
            .map_or_else(|| own.clone(), |(_, root)| root),
        own,
        connected: connected.into_iter().map(|folder| folder.root).collect(),
    };
    let map = app.state::<Map>();
    Ok(written.real(|fence| {
        let asked = fence.to_owned();
        map.ask_folder(fence, GLANCE, move || asked.canonicalize().ok())
            .flatten()
    }))
}

/// Whether an area of about `size` bytes may be kept in `chosen`, or in PM's own folder.
fn may_keep(app: &AppHandle, chosen: Option<&Path>, size: u64) -> Result<()> {
    let own = paths::data_dir(app)?;
    let Some(chosen) = chosen else {
        return folders::room(None, &own, size, hardware::available_bytes).map_err(no_folder);
    };
    in_folder(app, chosen, move |chosen| {
        folders::room(Some(chosen), &own, size, hardware::available_bytes)
    })
}

fn no_folder(why: folders::Refused) -> Error {
    Error::Other(why.words())
}

/// Whether an area may be kept in `chosen`, and whether there is `room`. One that doesn't answer is as good
/// as not there.
fn in_folder(
    app: &AppHandle,
    chosen: &Path,
    room: impl FnOnce(&Path) -> std::result::Result<(), folders::Refused> + Send + 'static,
) -> Result<()> {
    let (folder, fences) = (chosen.to_owned(), fences(app)?);
    app.state::<Map>()
        .ask_folder(chosen, PATIENT, move || {
            folders::check(&folder, &fences).and_then(|()| room(&folder))
        })
        .unwrap_or(Err(folders::Refused::NotThere))
        .map_err(no_folder)
}

/// Whether the next press on `area` may do what it says: download more of it, or, when all of it is here, put
/// it in the folder the person chose, for which only that folder has to have room.
fn may_go_on(app: &AppHandle, area: &AreaView) -> Result<()> {
    let chosen = area.folder.as_deref().map(Path::new);
    if area.squares < area.of {
        return may_keep(app, chosen, area.bounds.about_bytes(area.max_zoom));
    }
    let Some(chosen) = chosen else {
        return Ok(());
    };
    let bytes = area.bytes;
    in_folder(app, chosen, move |chosen| {
        folders::room_to_move(chosen, bytes, hardware::available_bytes)
    })
}

fn not_saved(_: std::io::Error) -> Error {
    Error::Other(
        "PM couldn't save that, so the folder stays as it was. Check that the disk isn't full and try again."
            .into(),
    )
}

/// Ask the person, in the system's own window, for the folder to keep downloaded areas in from now on. Returns
/// how things stand after, or `None` when they chose none. The areas that are here stay where they are.
#[tauri::command]
pub async fn choose_map_folder(app: AppHandle) -> Result<Option<MapDataInfo>> {
    let asking = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        asking
            .dialog()
            .file()
            .set_title(crate::app_language::say("Choose a folder for map areas"))
            .blocking_pick_folder()
    })
    .await
    .map_err(|_| Error::Other("PM couldn't open the folder window.".into()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    on_map(app, Map::areas_as_last_seen, move |app, map| {
        let folder = picked.into_path().ok();
        let folder = folder
            .as_deref()
            .and_then(Path::to_str)
            .ok_or_else(|| Error::Other("PM couldn't read the folder you chose.".into()))?;
        may_keep(app, Some(Path::new(folder)), 0)?;
        map.choose_folder(Some(folder.to_owned()))
            .map_err(not_saved)
    })
    .await
    .map(Some)
}

/// Keep downloaded areas in PM's own folder again, from now on.
#[tauri::command]
pub async fn use_own_map_folder(app: AppHandle) -> Result<MapDataInfo> {
    on_map(app, Map::areas_as_last_seen, |_, map| {
        map.choose_folder(None).map_err(not_saved)
    })
    .await
}

/// Show the folder downloaded areas are kept in, in the system's own file manager.
#[tauri::command]
pub async fn open_map_folder(app: AppHandle) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let map = app.state::<Map>();
        let folder = match map.chosen_folder() {
            Some(chosen) => {
                let asked = chosen.clone();
                let is_there = map.ask_folder(&chosen, PATIENT, move || asked.is_dir());
                if is_there != Some(true) {
                    return Err(no_folder(folders::Refused::NotThere));
                }
                chosen
            }
            None => {
                map.make_own_folder()
                    .map_err(|_| no_folder(folders::Refused::NotWritable))?;
                map.own_folder()
            }
        };
        open::that(folder)
            .map_err(|e| Error::Other(format!("Couldn't open the file manager ({:?}).", e.kind())))
    })
    .await
    .map_err(|_| Error::Other("PM couldn't open that folder.".into()))?
}

/// Download the first part of an area: the person pressed the button. It is kept in the folder they were shown
/// beside it ([`choose_map_folder`]). Answers once it has begun, or waits for the one that is going on.
#[tauri::command]
pub async fn download_map_area(
    app: AppHandle,
    name: String,
    bounds: Bounds,
    max_zoom: u32,
) -> Result<MapDataInfo> {
    on_map(app, Map::areas, move |app, map| {
        let folder = map.chosen_folder();
        may_keep(app, folder.as_deref(), bounds.about_bytes(max_zoom))?;
        let part = map
            .begin(&name, bounds, max_zoom, folder)
            .map_err(refused)?;
        go(app, part);
        Ok(())
    })
    .await
}

/// Download the next part of an area that isn't whole: another press. One that is all here is put in the
/// folder the person chose, and nobody is asked for anything.
#[tauri::command]
pub async fn download_next_map_part(app: AppHandle, id: String) -> Result<MapDataInfo> {
    on_map(app, Map::areas, move |app, map| {
        if let Some(area) = map.areas().into_iter().find(|area| area.id == id) {
            may_go_on(app, &area)?;
        }
        go(app, map.begin_next(&id).map_err(refused)?);
        Ok(())
    })
    .await
}

/// Let a part that was agreed to run when its turn comes, whatever becomes of the window. It ends with PM. The
/// end of one is also when the next begins, so the frames hear of both at once.
fn go(app: &AppHandle, part: Part) {
    events::map_changed(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        app.state::<Map>().run(part).await;
        events::map_changed(&app);
    });
}

/// Stop the download of an area, or take back one that waits. What came of it stays. The answer waits for no
/// folder: one that is just being put in its folder still shows as on its way then.
#[tauri::command]
pub async fn stop_map_download(app: AppHandle, id: String) -> Result<MapDataInfo> {
    on_map(app, Map::areas_as_last_seen, move |app, map| {
        map.stop_download(&id);
        events::map_changed(app);
        Ok(())
    })
    .await
}

/// Keep an area in PM's own folder after all, not in the one the person chose for it. `shown` as for
/// [`delete_map_area`]. Asks nobody for anything.
#[tauri::command]
pub async fn keep_map_area_here(app: AppHandle, id: String, shown: Place) -> Result<MapDataInfo> {
    on_map(app, Map::areas, move |app, map| {
        let kept = map.keep_here(&id, shown);
        events::map_changed(app);
        kept.map_err(refused)
    })
    .await
}

/// Delete an area and its file. `shown` is what the person was told of where it is kept: when that isn't how
/// it stands any more, nothing is deleted, and they are told how it does.
#[tauri::command]
pub async fn delete_map_area(app: AppHandle, id: String, shown: Place) -> Result<MapDataInfo> {
    on_map(app, Map::areas, move |app, map| {
        let done = map.delete_area(&id, shown);
        events::map_changed(app);
        why_not_deleted(done).map_or(Ok(()), |why| Err(Error::Other(why.into())))
    })
    .await
}

fn why_not_deleted(done: Deleted) -> Option<&'static str> {
    match done {
        Deleted::Gone => None,
        Deleted::Differs(Place::Here) => {
            Some("PM can reach that area's file again, so it hasn't deleted anything. Look at it again and choose.")
        }
        Deleted::Differs(Place::Away) => {
            Some("PM can't find that area's file any more, so it hasn't deleted anything. The area is still on the list.")
        }
        Deleted::Differs(Place::Foreign) => {
            Some("The file in that area's place isn't the one PM made, so PM hasn't deleted anything. The area is still on the list.")
        }
        Deleted::Differs(Place::Unreadable) => {
            Some("PM can't read that area's file now, so it hasn't deleted anything. If another program has it open, close it there and try again.")
        }
        Deleted::Failed => {
            Some("PM couldn't delete that area. If another program has it open, close it there and try again.")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A part or a list is put in line by a press and by nothing else: the commands behind the buttons are the
    /// only callers, and nothing PM does at launch, on a timer or after a failure is one. By the text of every
    /// source file, so that a caller somewhere else is found too.
    #[test]
    fn only_the_buttons_start_a_part_or_fetch_a_list() {
        fn sources(dir: &Path, into: &mut Vec<(String, String)>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    sources(&path, into);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let name = path.file_name().unwrap().to_string_lossy().into_owned();
                    into.push((name, std::fs::read_to_string(&path).unwrap()));
                }
            }
        }
        let mut all = Vec::new();
        sources(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut all);
        assert!(all.len() > 100);
        let mine = include_str!("map_data.rs")
            .split("#[cfg(test)]\nmod tests")
            .next()
            .unwrap();
        for begins in [
            ".begin(&name, bounds",
            ".begin_next(&id)",
            ".want_lists(",
            ".bring_list(",
        ] {
            assert_eq!(mine.matches(begins).count(), 1, "{begins}");
        }
        for (name, source) in &all {
            let tests =
                name.ends_with("tests.rs") || name == "map_data.rs" || name == "download.rs";
            assert!(
                tests || !source.contains(concat!("begin", "_next(")),
                "{name} starts a part"
            );
            assert!(
                tests || !source.contains(concat!("Map", ">().run(")),
                "{name} runs a part"
            );
            let lists = tests || name == "lists.rs" || name == "testing.rs";
            for asks in [concat!("want", "_lists("), concat!("bring", "_list(")] {
                assert!(lists || !source.contains(asks), "{name} downloads a list");
            }
        }
    }

    /// The frames that draw areas hear of one when it begins, when it ends, when it goes and when it is
    /// found missing. By this file's text: an `AppHandle` can't be made in a test.
    #[test]
    fn the_frames_are_told_when_an_area_begins_ends_goes_or_is_missing() {
        let mine = include_str!("map_data.rs");
        for (of, times) in [
            ("async fn on_map(", 1),
            ("fn go(", 2),
            ("pub async fn stop_map_download(", 1),
            ("pub async fn delete_map_area(", 1),
            ("pub async fn keep_map_area_here(", 1),
        ] {
            let from = mine.split(["\n", of].concat().as_str()).nth(1).unwrap();
            let body = from.split("\n}\n").next().unwrap();
            assert_eq!(body.matches("events::map_changed(").count(), times, "{of}");
        }
    }

    #[test]
    fn a_size_says_what_it_comes_to_in_both_ways() {
        // Amsterdam and Haarlem: 666 squares, about 48 MB as measured.
        let sizes = size_map_area(Bounds::new([4.50, 52.25, 5.08, 52.46]).unwrap());
        let of = |at: usize| serde_json::to_value(&sizes[at]).unwrap();
        assert_eq!(
            of(0),
            serde_json::json!({
                // More than a part of 49 MB brings: room for a largest square is kept to its end.
                "maxZoom": 14, "squares": 666, "bytes": 48_332_000, "parts": 2, "tooLarge": false,
            })
        );
        assert_eq!(of(1)["parts"], 1);
        assert_eq!(of(1)["maxZoom"], 13);
        assert_eq!(of(1)["squares"], 190);
        let country = size_map_area(Bounds::new([3.31, 50.75, 7.23, 53.56]).unwrap());
        assert!(country.iter().all(|size| size.too_large));
        let london = size_map_area(Bounds::new([-0.54, 51.27, 0.26, 51.70]).unwrap());
        assert_eq!(london[0].parts, 3);
        // The site's description is one of the 3,000 requests.
        assert_eq!((parts(2_999, 1), parts(3_000, 1)), (1, 2));
    }

    /// Only one of them says that something was deleted, and that one says nothing.
    #[test]
    fn an_area_that_stands_otherwise_than_shown_is_said_to_and_not_to_be_deleted() {
        assert!(why_not_deleted(Deleted::Gone).is_none());
        for place in [Place::Here, Place::Away, Place::Foreign, Place::Unreadable] {
            let why = why_not_deleted(Deleted::Differs(place)).unwrap();
            assert!(why.contains("hasn't deleted anything"), "{why}");
        }
        assert!(why_not_deleted(Deleted::Failed)
            .unwrap()
            .contains("couldn't delete"));
    }
}
