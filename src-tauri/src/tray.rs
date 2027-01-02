// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The tray / menu-bar icon and the always-on-top briefing window it summons.
//!
//! Both are OFF by default: the tray icon is created hidden and the window is created hidden, so an
//! update never changes what an existing user sees until they switch one on in Settings.
//!
//! # The briefing window
//!
//! A second `WebviewWindow` labelled `briefing`, pointed at `index.html?window=briefing` so
//! `main.tsx` can mount a tiny popover root instead of a second full `<App/>` (which would duplicate
//! the boot IPC, the calendar poll and every resume effect).
//!
//! It holds the briefing and the Focus box, unless the key of `open_anywhere` asked for other pieces
//! (`open_anywhere/panel.rs`): what comes up is then what was ticked in Settings, in this same window.
//!
//! **It is created ONCE during `setup()`, and every later call only shows/hides it.** That placement
//! is load-bearing, not an optimisation: `WebviewWindowBuilder::build()` documents that on Windows it
//! **deadlocks when called from a synchronous command or an event handler** (tauri 2.11.5,
//! `webview/webview_window.rs`) — which is exactly what the Settings toggle and the tray menu are.
//! Building it lazily on first show wedged Tauri's main thread, and because WebView2 renders out of
//! process the UI kept painting while every IPC call, the window chrome and the tray icon went dead:
//! it reads as "the app looks fine but nothing works", not as a freeze. **Do not move this out of
//! `setup()`** without first moving it onto a thread of its own.
//!
//! Creating it eagerly means a window that outlives the main one — it refuses close (it hides
//! instead, being a panel) and Tauri only exits once every window is *destroyed*. So
//! [`on_window_event`] exits EXPLICITLY when the main window closes with the tray off. That, not lazy
//! creation, is what stops PM running on headless after you close it.
//!
//! # Two harmless lines on the dev console at quit
//!
//! Both were investigated in the 25-07-2026 live-test round and are **deliberately not fixed**;
//! neither reaches a user, because release builds are `windows_subsystem = "windows"` (main.rs) and
//! have no console at all.
//!
//! * `Error removing system tray icon` — an `eprintln!` inside `tray-icon` 0.24.1, whose `Drop`
//!   calls `Shell_NotifyIconW(NIM_DELETE)` unconditionally. With the tray OFF (the default) the
//!   `set_visible(false)` above has ALREADY deleted the icon — that is how the crate implements
//!   hiding — so the drop is a second delete of something no longer registered and the shell returns
//!   FALSE. The icon is genuinely gone either way; only the redundant second call complains. Fixing
//!   it means never creating the icon until the tray is switched on, which trades a cosmetic log line
//!   for a lazily-built tray on Linux, where a missing StatusNotifierItem host is a live failure mode.
//! * `Failed to unregister class Chrome_WidgetWin_0. Error = 1412` — WebView2's own
//!   `ui::gfx::WindowImpl` class registrar, running at CRT exit. 1412 is `ERROR_CLASS_HAS_WINDOWS`
//!   ("class still has open windows"), NOT "class does not exist" — so it is telling us webview HWNDs
//!   were still alive when the process ended. They always are: tao ends the process with
//!   `std::process::exit` from inside its event loop, and Tauri's `cleanup_before_exit` only HIDES
//!   windows on Windows. Destroying the briefing window before `app.exit(0)` would not silence it —
//!   the main window's HWNDs are alive at that moment too, by construction. The OS reclaims both
//!   classes and windows at process death.
//!
//! Its capability entry (capabilities/briefing.json) grants dragging, listening for events and reading
//! whether it is maximized, and nothing else. PM's own `#[tauri::command]`s are not ACL-gated (the
//! app ships no `permissions/` directory, so there is no `__app-acl__` manifest and the reject arm
//! in tauri's `on_message` is never taken), which means the popover can call `get_daily_briefing`
//! and what its Focus box needs freely — while `plugin:`-prefixed calls stay denied. **That is the
//! invariant to preserve: the popover root calls PM app commands ONLY.** Adding `getCurrentWindow().hide()` or `emit()` there
//! would fail at runtime with nothing in `just check` catching it; the Rust side owns show/hide, and
//! widening `capabilities/default.json` to cover this window would hand it dialog/process/updater
//! permissions it has no business holding.
//!
//! # Linux reality
//!
//! On Wayland an app can't keep its own window above the others, so `always_on_top` does nothing there. KDE
//! does it when it is asked in its own way (`open_anywhere/kwin.rs`), at every showing. GNOME has no way to
//! ask, and there this is an ordinary window.
//!
//! `TrayIconEvent` is never emitted on Linux — upstream documents it as unsupported, so a left click
//! does nothing there no matter which desktop is running. The context menu is therefore the primary
//! affordance and is wired first, with the left-click handler as a Windows/macOS convenience. Tauri
//! also warns the Linux icon may not appear at all unless a menu is set, which makes the menu load-
//! bearing rather than optional. Whether the icon shows at all depends on the desktop having a
//! StatusNotifierItem host: KDE Plasma, XFCE, Cinnamon and MATE do; stock GNOME Shell does not, and
//! needs the third-party AppIndicator extension. A missing icon there is the desktop's arrangement,
//! not a PM bug.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

use crate::app_language::say;
use crate::db;
use crate::error::{Error, Result};
use crate::mods;
use crate::open_anywhere::{self, panel::Panel, Target};

/// `tauri::Error` isn't one of the kinds `error::Error` converts from, and widening that enum
/// for one module would be the tail wagging the dog — fold it to the string variant here.
fn tauri_err(e: tauri::Error) -> Error {
    Error::Other(e.to_string())
}
use crate::AppState;

/// Window label for the briefing popover. Also matched in `on_window_event`.
pub const BRIEFING_LABEL: &str = "briefing";
/// Emitted when the briefing window is dismissed by the user, so the main window can put the
/// "Floating briefing" setting back to Off. (The briefing webview itself can't listen — no
/// capability entry — but it also has no reason to; a broadcast is harmless there.)
pub const BRIEFING_CLOSED_EVENT: &str = "briefing://closed";
/// The tray icon declared in `tauri.conf.json` (`app.trayIcon.id`).
const TRAY_ID: &str = "main";

/// `settings` key: whether the tray icon is shown. Backend-owned rather than a localStorage pref,
/// because Rust must know it at boot (to decide the icon's visibility and whether closing the main
/// window quits) — the frontend's own display prefs have no such consumer.
pub const TRAY_ENABLED_KEY: &str = "tray_icon_enabled";

/// Whether the user has switched the tray icon on. Defaults to false.
pub fn tray_enabled(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };
    let Ok(conn) = state.conn() else {
        return false;
    };
    db::get_bool(&conn, TRAY_ENABLED_KEY, false).unwrap_or(false)
}

/// Whether the icon is on screen. The close button asks this and not [`tray_enabled`], which waits for
/// whatever is using the store: on the main thread, and a change of the vault can use it for minutes.
static ICON_SHOWN: AtomicBool = AtomicBool::new(false);

fn show_icon(app: &AppHandle, shown: bool) -> Result<()> {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return Ok(());
    };
    tray.set_visible(shown).map_err(tauri_err)?;
    ICON_SHOWN.store(shown, Ordering::SeqCst);
    Ok(())
}

/// Show the icon if the store that has just been opened says so. It couldn't be asked before then, which for
/// a vault with a passphrase is after the launch.
pub(crate) fn on_store_opened(app: &AppHandle) {
    if let Err(e) = show_icon(app, tray_enabled(app)) {
        eprintln!("tray: the icon couldn't be shown or hidden ({e})");
    }
}

/// Create the briefing window, hidden. Idempotent, and called ONLY from `setup()` — see the module
/// docs for why building it anywhere else deadlocks Windows.
///
/// `always_on_top` + `skip_taskbar` make it read as a floating utility panel rather than a second
/// application window; `decorations(false)` matches the main window's custom chrome, and the popover
/// root draws its own title/drag strip.
pub fn build_briefing_window(app: &AppHandle) -> Result<()> {
    if app.get_webview_window(BRIEFING_LABEL).is_some() {
        return Ok(());
    }
    let (width, height) = Panel::USUAL.size();
    let builder = WebviewWindowBuilder::new(
        app,
        BRIEFING_LABEL,
        WebviewUrl::App("index.html?window=briefing".into()),
    )
    // Matches the strip the popover root draws (and the in-app floating panel's), so the window
    // manager's name for it and the one on screen agree.
    .title(Panel::USUAL.title())
    .inner_size(width, height)
    .min_inner_size(280.0, 200.0)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false);
    // Sealed like the main window, though it hosts no mods: on Windows it must be built with the
    // same WebView2 environment (PM's, which carries the browser args and keeps crash reports on
    // this computer) or WebView2 refuses to create it.
    mods::build_window(builder, app, mods::Role::NoMods)?;
    Ok(())
}

/// Put the briefing window into an explicit state. This is what a *setting* wants: "always on top"
/// means show, every other level means hide, whatever the window happens to be doing now.
///
/// Kept separate from [`toggle_briefing_window`] on purpose. Asking the toggle for "not on top" by
/// passing `force_show: false` used to SHOW an already-hidden window (the toggle's else arm), which
/// is how picking "inside PM" in Settings opened the OS window as well.
///
/// Never builds: the window already exists (created in `setup()`), and building from a command would
/// deadlock Windows — see the module docs. If it is somehow absent, this is a no-op, never a hang.
pub fn set_briefing_window_visible(app: &AppHandle, visible: bool) -> Result<()> {
    let Some(win) = app.get_webview_window(BRIEFING_LABEL) else {
        return Ok(());
    };
    if visible {
        open_anywhere::show_in_panel(app, Panel::USUAL);
        let _ = win.show();
        let _ = win.set_focus();
        open_anywhere::shown_on_top(win);
    } else {
        crate::speech::out_of_sight(app, BRIEFING_LABEL);
        let _ = win.hide();
    }
    Ok(())
}

/// Flip the briefing window between shown and hidden — the tray's affordance (menu item + left
/// click), where "toggle" is exactly the intent. Settings uses [`set_briefing_window_visible`].
///
/// Showing it goes the way of every other "open this" ([`open_anywhere::request`]), which asks
/// about the locks first: the tray is there while PM is locked, and the briefing names today's meetings.
/// A window that is showing something else, asked for with the key, shows the briefing instead of closing.
pub fn toggle_briefing_window(app: &AppHandle) -> Result<()> {
    let showing = app
        .get_webview_window(BRIEFING_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if showing && open_anywhere::panel(app).briefing {
        return set_briefing_window_visible(app, false);
    }
    open_anywhere::request(app, Target::Panel(Panel::USUAL));
    Ok(())
}

/// Hide the briefing window at the user's request (its own ✕, or the tray closing it) and tell the
/// main window, so the "Floating briefing → Always on top" setting follows it back to Off instead of
/// claiming a window that isn't there.
///
/// The briefing webview holds no capability entry and so cannot `listen()` or hide itself — Rust owns
/// this, which is why the close button is a command rather than a `getCurrentWindow().hide()`.
pub fn close_briefing_window(app: &AppHandle) -> Result<()> {
    set_briefing_window_visible(app, false)?;
    let _ = app.emit(BRIEFING_CLOSED_EVENT, ());
    Ok(())
}

/// DESTROY the briefing window, for "Remove PM data" — not hide it.
///
/// Hiding is what every other caller wants and is wrong here: a hidden webview is a live webview,
/// and this one is a second JS context writing theme preferences to the SAME origin store the main
/// window is about to clear. It cannot be told to stop — it holds no capability entry, so it can
/// neither `listen()` for a signal nor check the main window's teardown flag — so the only way to
/// stop it writing is for it to stop existing.
///
/// Safe for the app's lifetime: PM exits only when every window is DESTROYED, and the main window
/// remains. The window is built once in `setup`, so it does not come back until PM restarts — which
/// is why the wipe only calls this when it is actually about to clear that store.
pub fn destroy_briefing_window(app: &AppHandle) -> Result<()> {
    if let Some(win) = app.get_webview_window(BRIEFING_LABEL) {
        let _ = win.destroy();
    }
    Ok(())
}

/// Turn the tray icon on or off at runtime, persisting the choice.
pub fn set_tray_enabled(app: &AppHandle, enabled: bool) -> Result<()> {
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        db::set_bool(&conn, TRAY_ENABLED_KEY, enabled)?;
    }
    show_icon(app, enabled)?;
    // Switching the tray off must not leave an orphaned floating window with no way back to it —
    // and the frontend setting has to follow it down, so this goes through the close path.
    if !enabled {
        close_briefing_window(app)?;
    }
    Ok(())
}

/// Bring the main window to the front: show, unminimize, focus — in that order.
///
/// `show` + `unminimize` FIRST because with the tray on, closing the main window only hides it, so a
/// caller must bring it back rather than focus something invisible. The one definition of "open PM",
/// shared by the tray menu, the second-launch handler, and the briefing window's own button — it was
/// written out three times before, which is two chances for the order to drift. The updater's
/// failed-install path calls it too, through the same command: on Windows the plugin hides every
/// window before it finds out the installer won't launch.
///
/// A pure lookup: it never builds a window, so it is safe to call from a sync command. Building one
/// (`WebviewWindowBuilder::build`) deadlocks on Windows outside `setup()`.
pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

/// Wire the tray menu + click handler and apply the stored visibility.
///
/// Best-effort by design: on a Linux box with no appindicator library, `libappindicator-sys` panics
/// on load, and this must not take the whole app down with it — PM's main window works perfectly
/// well without a tray. Hence `catch_unwind` and a logged failure rather than `?`.
pub fn init(app: &AppHandle) {
    let handle = app.clone();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || wire_tray(&handle)));
    match result {
        Ok(Ok(())) => {}
        Ok(Err(e)) => eprintln!("tray: setup failed ({e}); continuing without a tray icon"),
        Err(_) => eprintln!("tray: unavailable on this desktop; continuing without a tray icon"),
    }
}

/// The tray's menu, in PM's language.
fn menu(app: &AppHandle) -> Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: String| {
        MenuItem::with_id(app, id, text, true, None::<&str>).map_err(tauri_err)
    };
    let show = item("briefing", say("Today's briefing"))?;
    let open = item("open", say("Open PM"))?;
    let quit = item("quit", say("Quit PM"))?;
    if LOCK_OFFERED.load(Ordering::SeqCst) {
        let lock = item("lock", say("Lock PM"))?;
        return Menu::with_items(app, &[&show, &open, &lock, &quit]).map_err(tauri_err);
    }
    Menu::with_items(app, &[&show, &open, &quit]).map_err(tauri_err)
}

/// The menu has "Lock PM" while there is something to lock.
static LOCK_OFFERED: AtomicBool = AtomicBool::new(false);

/// Called by `autolock` whenever that may have changed.
pub fn offer_lock(app: &AppHandle, on: bool) {
    if LOCK_OFFERED.swap(on, Ordering::SeqCst) != on {
        new_menu(app);
    }
}

/// PM's language changed: what Rust itself has on screen is said again in it. The pages load again by
/// themselves (`app_language::CHANGED`).
pub fn say_again(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(crate::popout::CALENDAR_LABEL) {
        let _ = window.set_title(&crate::popout::calendar_title());
    }
    new_menu(app);
}

fn new_menu(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let told = menu(app).and_then(|menu| tray.set_menu(Some(menu)).map_err(tauri_err));
    if let Err(e) = told {
        eprintln!("tray: the menu stays as it was ({e})");
    }
}

fn wire_tray(app: &AppHandle) -> Result<()> {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        // No tray in the config, or the platform refused to create one.
        return Ok(());
    };

    // The menu is the ONLY affordance that works on every platform, so it carries the real entry
    // points rather than being a right-click extra.
    tray.set_menu(Some(menu(app)?)).map_err(tauri_err)?;

    tray.on_menu_event(|app, event| match event.id.as_ref() {
        "briefing" => {
            let _ = toggle_briefing_window(app);
        }
        "open" => show_main_window(app),
        "lock" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { crate::autolock::lock(&app).await });
        }
        // Through the mods' suspend handshake: a running frame saves first, within PM's deadline.
        "quit" => crate::mods::suspend::quit(app),
        _ => {}
    });

    // Left click opens the briefing directly. Windows and macOS only — Linux never emits this.
    tray.on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
        {
            let _ = toggle_briefing_window(tray.app_handle());
        }
    });

    show_icon(app, tray_enabled(app))
}

/// Window-close policy, applied to every window.
///
/// With the tray ON, closing the main window HIDES it and PM keeps running in the tray (Quit lives
/// in the tray menu) — the standard tray-app contract, and the only way the icon can outlive the
/// window. With the tray OFF, close QUITS exactly as it always has, so a user who never opts in sees
/// no behaviour change at all. "On" means switched on AND the icon still exists — see
/// [`close_hides`] for when it doesn't.
///
/// That last part needs saying explicitly rather than falling through to Tauri's default. Tauri exits
/// when every window is *destroyed*, and the briefing window refuses to be destroyed (it hides — it's
/// a panel, not a document). So once the briefing window exists, letting the main window close on its
/// own would leave PM alive with nothing on screen and no tray icon to reach it by. `app.exit(0)` is
/// the honest expression of "close means quit here".
///
/// The briefing window's own close goes through [`close_briefing_window`], which hides it and tells
/// the main window so the setting follows.
pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let app = window.app_handle();
    let api = match event {
        WindowEvent::CloseRequested { api, .. } => api,
        // A window that is put away is one of these first.
        WindowEvent::Resized(_) | WindowEvent::Focused(false) => {
            if window.is_minimized().unwrap_or(false) {
                crate::speech::out_of_sight(app, window.label());
            }
            return;
        }
        _ => return,
    };
    if window.label() == BRIEFING_LABEL {
        api.prevent_close();
        let _ = close_briefing_window(app);
        return;
    }
    if window.label() == "main" {
        let shown = ICON_SHOWN.load(Ordering::SeqCst);
        if close_hides(shown, app.tray_by_id(TRAY_ID).is_some()) {
            api.prevent_close();
            crate::speech::out_of_sight(app, window.label());
            // While PM records, the sign for it stays in view: in the taskbar, with the window's name.
            if RECORDING.load(Ordering::SeqCst) {
                let _ = window.minimize();
            } else {
                let _ = window.hide();
            }
        } else {
            // Held open while a running mod's frame saves (`mods::suspend`, never past its deadline),
            // then PM exits as it always did.
            api.prevent_close();
            crate::mods::suspend::quit(app);
        }
    }
}

/// PM records a meeting (#1271).
static RECORDING: AtomicBool = AtomicBool::new(false);

pub fn recording() -> bool {
    RECORDING.load(Ordering::SeqCst)
}

/// Say in the main window's name whether PM records, so that it can be seen from another program.
pub fn say_recording(app: &AppHandle, on: bool) {
    if RECORDING.swap(on, Ordering::SeqCst) == on {
        return;
    }
    let name = app.config().app.windows.iter().find(|w| w.label == "main");
    let name = name.map_or("PM", |w| w.title.as_str());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_title(&match on {
            true => format!("{} - {name}", say("Recording")),
            false => name.to_owned(),
        });
    }
}

/// Whether closing the main window HIDES it (PM stays in the tray) rather than quitting.
///
/// The setting alone is not enough: the icon has to still exist, because it is the only way back to
/// a hidden window and the only place Quit lives. It can be gone while PM runs. On Windows the
/// updater plugin runs Tauri's `cleanup_before_exit` before it launches the installer, which drops
/// every tray icon, and since 2.11 it returns an error instead of exiting if the launch fails. A close
/// that hid the window after that would leave PM running with nothing on screen and nothing to
/// click, so it quits instead.
fn close_hides(tray_enabled: bool, tray_alive: bool) -> bool {
    tray_enabled && tray_alive
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The close button is answered on the main thread, and a change of the vault has the store for minutes:
    /// asking the store there froze every window until it was over. By text, as it needs a window.
    #[test]
    fn closing_a_window_never_asks_the_store() {
        let source = include_str!("tray.rs");
        let body = &source[source.find("pub fn on_window_event(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.contains("ICON_SHOWN.load("));
        assert!(!body.contains("tray_enabled(") && !body.contains("AppState"));
    }

    #[test]
    fn close_hides_only_with_the_tray_on_and_still_there() {
        assert!(close_hides(true, true));
        // The updater's failed Windows install has dropped the icon: hiding would strand PM.
        assert!(!close_hides(true, false));
        // Tray off: close quits, whether or not the (hidden) icon object exists.
        assert!(!close_hides(false, true));
        assert!(!close_hides(false, false));
    }
}
