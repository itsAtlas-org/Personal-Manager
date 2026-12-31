// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The pill that floats above the other windows while PM records a meeting, for who wants one: how long it
//! has been, a wave that moves when PM hears something, Stop, and the last words if they are asked for. So a
//! person sees that they are recorded, and that it works, in the call they are in and not only in PM.
//!
//! A `WebviewWindow` like the pop-out Calendar's ([`crate::popout`], which says why one is **only ever built
//! from async code**), with `PillRoot.tsx` in it. It is there only while PM records
//! (`commands/meetings.rs` shows and closes it) and it doesn't take the keyboard: somebody is typing in
//! another window. All that can be done in it can be done on the Meetings page too.
//!
//! # Above the others
//!
//! Windows, macOS and X11 do that for any window that asks. On Wayland only the desktop can: KWin (KDE
//! Plasma) is asked for it ([`crate::open_anywhere::kwin`]), and for the pill's place, which it alone knows
//! there. Other Wayland desktops have no way for an app to ask, so [`stays_above`] says no, and the page says
//! what the person can do.

#[cfg(mobile)]
use crate::phone::ComputerBuilder as _;
use tauri::{
    AppHandle, LogicalSize, LogicalUnit, Manager, PhysicalPosition, PhysicalRect, PhysicalSize,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowSizeConstraints,
};

use crate::error::{Error, Result};
use crate::mods;
#[cfg(target_os = "linux")]
use crate::open_anywhere::kwin;

/// Also named in `capabilities/pill.json`.
const LABEL: &str = "pill";
/// The window's name for the desktop. KWin finds it by this, so no other window of PM's has it.
const TITLE: &str = "PM is recording";
/// In logical pixels: the strip alone, and with the words under it. As wide, so that it only grows downwards.
const WIDTH: f64 = 340.0;
const STRIP: f64 = 48.0;
const WITH_WORDS: f64 = 184.0;
/// From the top of the screen, in logical pixels.
const MARGIN: f64 = 12.0;

/// The corner of the pill, as the desktop counts it.
pub type Corner = (i32, i32);

pub fn is_there(app: &AppHandle) -> bool {
    app.get_webview_window(LABEL).is_some()
}

/// Show the pill, or give the one that is there its size. Returns where a new one was put. Called ONLY from
/// async code.
pub async fn show(app: &AppHandle, words: bool, at: Option<Corner>) -> Result<Option<Corner>> {
    let size = LogicalSize::new(WIDTH, if words { WITH_WORDS } else { STRIP });
    if let Some(pill) = app.get_webview_window(LABEL) {
        return resize(&pill, size).await.map(|()| None);
    }
    let builder =
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?window=pill".into()))
            .title(TITLE)
            .inner_size(size.width, size.height)
            .resizable(cfg!(target_os = "linux"))
            .decorations(false)
            .shadow(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .focused(false)
            .focusable(false)
            .accept_first_mouse(true)
            .visible(false);
    // The corners are round. On a Mac Tauri offers this only together with private API.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.transparent(true);
    let pill = mods::build_window(builder, app, mods::Role::NoMods)?;
    #[cfg(target_os = "macos")]
    round_corners(&pill);
    fit(&pill, size)?;
    #[cfg(target_os = "linux")]
    if on_wayland() {
        let place = at.map_or(kwin::Place::Top, |(x, y)| kwin::Place::At(x, y));
        let ready = kwin::ready(TITLE, place, true).await;
        pill.show().map_err(from_tauri)?;
        let held = match ready {
            Some(ready) => ready.held().await,
            None => None,
        };
        if held.is_some_and(|held| !held.above) {
            eprintln!("[pill] KWin didn't keep it above the other windows");
        }
        return Ok(held.map(|held| held.at));
    }
    let at = put(&pill, at, size);
    pill.show().map_err(from_tauri)?;
    Ok(at)
}

fn from_tauri(e: tauri::Error) -> Error {
    Error::Other(e.to_string())
}

/// Under GTK a window that can't be resized is as large as what is in it, and a page never asks for less than
/// it has. So there it can be resized, between one size and the same size.
fn fit(pill: &WebviewWindow, size: LogicalSize<f64>) -> Result<()> {
    if cfg!(target_os = "linux") {
        let width = Some(LogicalUnit::new(size.width).into());
        let height = Some(LogicalUnit::new(size.height).into());
        pill.set_size_constraints(WindowSizeConstraints {
            min_width: width,
            max_width: width,
            min_height: height,
            max_height: height,
        })
        .map_err(from_tauri)?;
    }
    pill.set_size(size).map_err(from_tauri)
}

async fn resize(pill: &WebviewWindow, size: LogicalSize<f64>) -> Result<()> {
    let at = corner(pill).await;
    fit(pill, size)?;
    #[cfg(target_os = "linux")]
    if on_wayland() {
        // Until KWin knows the new size.
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        if let Some((x, y)) = at {
            kwin::ready(TITLE, kwin::Place::At(x, y), true).await;
        }
        return Ok(());
    }
    put(pill, at, size);
    Ok(())
}

/// Take the pill away. Returns where the person had it.
pub async fn close(app: &AppHandle) -> Option<Corner> {
    let pill = app.get_webview_window(LABEL)?;
    let at = corner(&pill).await;
    let _ = pill.destroy();
    at
}

/// For "Remove PM data", as [`crate::popout::destroy`].
pub fn destroy(app: &AppHandle) {
    if let Some(pill) = app.get_webview_window(LABEL) {
        let _ = pill.destroy();
    }
}

/// Whether the pill can stay above the other windows here.
pub async fn stays_above() -> bool {
    #[cfg(target_os = "linux")]
    if on_wayland() {
        return kwin::is_there().await;
    }
    true
}

#[cfg(target_os = "linux")]
fn on_wayland() -> bool {
    let set = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    set("WAYLAND_DISPLAY").is_some() && !set("GDK_BACKEND").is_some_and(|b| b.starts_with("x11"))
}

async fn corner(pill: &WebviewWindow) -> Option<Corner> {
    #[cfg(target_os = "linux")]
    if on_wayland() {
        return kwin::ready(TITLE, kwin::Place::Stay, true)
            .await?
            .held()
            .await
            .map(|held| held.at);
    }
    pill.outer_position().ok().map(|at| (at.x, at.y))
}

/// Put it where the person left it, or at the top of the screen PM is on.
fn put(pill: &WebviewWindow, at: Option<Corner>, size: LogicalSize<f64>) -> Option<Corner> {
    let app = pill.app_handle();
    let monitors = app.available_monitors().unwrap_or_default();
    let areas: Vec<_> = monitors
        .iter()
        .map(|m| (*m.work_area(), m.scale_factor()))
        .collect();
    let main = app.get_webview_window(mods::MAIN_LABEL);
    let here = main.and_then(|main| main.current_monitor().ok().flatten());
    let here = here.or_else(|| app.primary_monitor().ok().flatten());
    let here = here.map(|m| (*m.work_area(), m.scale_factor()));
    let at = spot(&areas, here, at, size)?;
    pill.set_position(PhysicalPosition::new(at.0, at.1)).ok()?;
    Some(at)
}

type Screen = (PhysicalRect<i32, u32>, f64);

/// The corner for a pill of this `size`: `at`, moved so that all of it is on the screen it is on, or the
/// middle of the top of `here` when none has it.
fn spot(
    screens: &[Screen],
    here: Option<Screen>,
    at: Option<Corner>,
    size: LogicalSize<f64>,
) -> Option<Corner> {
    // By the middle of the strip: the words may reach over the edge, and it is moved for them.
    let has = |(area, scale): &Screen, (x, y): Corner| {
        let strip: PhysicalSize<i32> = LogicalSize::new(size.width, STRIP).to_physical(*scale);
        let (x, y) = (
            x + strip.width / 2 - area.position.x,
            y + strip.height / 2 - area.position.y,
        );
        x >= 0 && y >= 0 && x < area.size.width as i32 && y < area.size.height as i32
    };
    let left = at.and_then(|at| Some((*screens.iter().find(|s| has(s, at))?, Some(at))));
    let ((area, scale), at) = left.or(here.map(|here| (here, None)))?;
    let size: PhysicalSize<i32> = size.to_physical(scale);
    let room = |all: u32, own: i32| (all as i32 - own).max(0);
    let room = (
        room(area.size.width, size.width),
        room(area.size.height, size.height),
    );
    let (x, y) = match at {
        Some((x, y)) => (x - area.position.x, y - area.position.y),
        None => (room.0 / 2, (MARGIN * scale).round() as i32),
    };
    Some((
        area.position.x + x.clamp(0, room.0),
        area.position.y + y.clamp(0, room.1),
    ))
}

/// The page fills the window, and the window's own content view cuts its corners off.
#[cfg(target_os = "macos")]
fn round_corners(pill: &WebviewWindow) {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};

    let of = pill.clone();
    let _ = pill.run_on_main_thread(move || {
        let Ok(window) = of.ns_window() else { return };
        let window = window.cast::<AnyObject>();
        // SAFETY: on the main thread, on the window Tauri has just built and `of` keeps, with AppKit's own
        // public methods and their types.
        unsafe {
            let clear: *mut AnyObject = msg_send![class!(NSColor), clearColor];
            let _: () = msg_send![window, setOpaque: false];
            let _: () = msg_send![window, setBackgroundColor: clear];
            let content: *mut AnyObject = msg_send![window, contentView];
            let _: () = msg_send![content, setWantsLayer: true];
            let layer: *mut AnyObject = msg_send![content, layer];
            let _: () = msg_send![layer, setCornerRadius: STRIP / 2.0];
            let _: () = msg_send![layer, setMasksToBounds: true];
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const PILL: LogicalSize<f64> = LogicalSize::new(WIDTH, STRIP);

    fn screen(x: i32, y: i32, width: u32, height: u32, scale: f64) -> Screen {
        let area = PhysicalRect {
            position: PhysicalPosition::new(x, y),
            size: PhysicalSize::new(width, height),
        };
        (area, scale)
    }

    #[test]
    fn it_begins_at_the_top_of_the_screen_pm_is_on() {
        let right = screen(1920, 30, 3840, 2130, 2.0);
        let screens = [screen(0, 0, 1920, 1080, 1.0), right];
        assert_eq!(
            spot(&screens, Some(right), None, PILL),
            Some((1920 + 1580, 30 + 24))
        );
        assert_eq!(spot(&[], None, None, PILL), None);
    }

    #[test]
    fn it_comes_back_to_where_it_was_left_and_never_off_the_screen() {
        let left = screen(0, 0, 1920, 1080, 1.0);
        let at = |x, y, size| spot(&[left], Some(left), Some((x, y)), size);
        assert_eq!(at(40, 900, PILL), Some((40, 900)));
        // Half over the edge, and at the bottom when the words open under it.
        assert_eq!(at(-100, 500, PILL), Some((0, 500)));
        let words = LogicalSize::new(WIDTH, WITH_WORDS);
        for y in [940, 1030] {
            assert_eq!(at(40, y, words), Some((40, 1080 - 184)));
        }
        // That screen isn't there any more.
        assert_eq!(at(2500, 300, PILL), Some((790, 12)));
    }

    #[test]
    fn a_screen_that_is_too_small_shows_its_left_end() {
        let small = screen(10, 10, 200, 40, 1.0);
        assert_eq!(spot(&[small], Some(small), None, PILL), Some((10, 10)));
    }
}
