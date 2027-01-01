// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Open PM from anywhere (#1310): a key you choose, or a command, that brings PM up where you want it.
//!
//! There are three ways in, and all end in [`request`]:
//!
//! - **A command**, `pm --open <word>`, on every system. A second launch hands its arguments to the running
//!   PM through the single-instance plugin; a first launch keeps the request until the page is ready.
//! - **A key.** On Linux the DESKTOP keeps it, through the global shortcuts portal ([`portal`]), because a
//!   Wayland app never sees a key pressed in another app's window. On Windows and macOS PM registers it
//!   itself (`keys`).
//! - **A page from the browser** (#1691): an address of PM's own, which the extension opens ([`handed`]).
//!
//! A request never gets past a lock. While the vault is closed or the app lock is up, PM comes forward on
//! its lock screen and the request waits, for a few minutes at most ([`WAITS`]); the page collects it once
//! it is past every gate (`take_pending_open`).
//!
//! The words of `--open` and the address are untrusted, as any program can start PM with them: only the
//! known ones are read ([`Target::from_word`]), they only choose what to SHOW, and anything else opens PM as
//! it was left.

#[cfg(any(windows, target_os = "macos", test))]
pub mod accelerator;
#[cfg(target_os = "linux")]
pub mod copilot;
pub mod handed;
#[cfg(any(windows, target_os = "macos"))]
mod keys;
#[cfg(target_os = "linux")]
pub(crate) mod kwin;
pub mod panel;
#[cfg(target_os = "linux")]
mod portal;
pub mod store;

use std::borrow::Cow;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition};

use crate::error::{Error, Result};
use crate::{popout, settings, tray, AppState};
use handed::Handed;
use panel::Panel;
use store::{Go, Saved};

/// To the main window: a request is waiting (no payload; the page asks for it when it can).
const PENDING_EVENT: &str = "open-anywhere://pending";
/// To the main window: the key's state changed (no payload; the Settings page reads it again).
const STATUS_EVENT: &str = "open-anywhere://status";
/// To the small window: it is to show other pieces (no payload; the page asks which).
const PANEL_EVENT: &str = "briefing://panel";

/// The argument that carries a word.
const OPEN_FLAG: &str = "--open";

/// How long a request waits behind a lock screen. Longer than typing a passphrase takes; short enough that
/// an unlock in the afternoon doesn't open what was asked for in the morning.
const WAITS: Duration = Duration::from_secs(5 * 60);

/// How long the store may take to say whether PM is unlocked. A change of the vault can hold it for
/// minutes: PM then comes forward as it is, and the page collects the request.
const STORE_WAIT: Duration = Duration::from_millis(1500);

/// The core tabs a request can name, by their ids in `src/lib/nav.ts`.
const TABS: [&str; 8] = [
    "focus",
    "chat",
    "calendar",
    "mail",
    "people",
    "documents",
    "teach",
    "mods",
];

/// What a request opens.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    /// PM as it was left.
    Last,
    /// A core tab, or a mod's (`mod:<id>`).
    Tab(String),
    CalendarWindow,
    /// The small always-on-top window, with these pieces in it: `panel:<pieces>`.
    Panel(Panel),
    NewDocument,
    /// The window for saving a link, with the page in it that the browser handed over. No `--open` word.
    SaveLink(Box<Handed>),
}

impl Target {
    /// The target a word names, or `None` for a word PM doesn't know.
    pub fn from_word(word: &str) -> Option<Self> {
        Some(match word {
            "last" => Self::Last,
            "calendar-window" => Self::CalendarWindow,
            // What the small window was called while it only held the briefing and the box.
            "briefing-window" => Self::Panel(Panel::USUAL),
            "new-document" => Self::NewDocument,
            // A tab until its files became a view of Documents, which the page opens for it.
            "review" => Self::Tab(word.to_string()),
            tab if TABS.contains(&tab) => Self::Tab(tab.to_string()),
            other => {
                if let Some(pieces) = other.strip_prefix("panel:") {
                    return Panel::read(pieces).map(Self::Panel);
                }
                let id = other.strip_prefix("mod:")?;
                crate::mods::ids::ModId::parse(id).ok()?;
                Self::Tab(other.to_string())
            }
        })
    }

    pub fn word(&self) -> Cow<'_, str> {
        match self {
            Self::Last => "last".into(),
            Self::Tab(tab) => tab.into(),
            Self::CalendarWindow => "calendar-window".into(),
            Self::Panel(panel) => format!("panel:{panel}").into(),
            Self::NewDocument => "new-document".into(),
            Self::SaveLink(page) => {
                let page = serde_json::to_string(page).unwrap_or_default();
                format!("save-link:{page}").into()
            }
        }
    }
}

/// What a command line asks for: `None` without `--open`, and [`Target::Last`] for one with a word that is
/// missing or unknown. Only the first `--open` counts. Beside it, only an address of PM's own is looked at.
pub fn target_of(args: impl IntoIterator<Item = impl AsRef<str>>) -> Option<Target> {
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let arg = arg.as_ref();
        if let Some(target) = handed::target_of(arg) {
            return Some(target);
        }
        if arg == OPEN_FLAG {
            let word = args.next();
            return Some(
                word.and_then(|w| Target::from_word(w.as_ref()))
                    .unwrap_or(Target::Last),
            );
        }
        if let Some(word) = arg.strip_prefix("--open=") {
            return Some(Target::from_word(word).unwrap_or(Target::Last));
        }
    }
    None
}

/// What this PM process was started with.
///
/// Once: PM starts itself again with the same arguments, after an update or a change of the vault, and
/// nobody asked for a new document then. The mark goes along to that start and to nothing else.
fn target_of_this_launch() -> Option<Target> {
    const DONE: &str = "PM_OPEN_DONE";
    if std::env::var_os(DONE).is_some() {
        return None;
    }
    let target = target_of(
        std::env::args_os()
            .skip(1)
            .map(|a| a.to_string_lossy().into_owned()),
    );
    if target.is_some() {
        std::env::set_var(DONE, "1");
    }
    target
}

/// How the key is doing.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyState {
    /// Switched off, or this system has no way for PM to have a key.
    #[default]
    Off,
    /// The desktop is being asked; it may be asking the person in turn. Only Linux has one to ask.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Waiting,
    /// A key is set and opens PM.
    Ready,
    /// Switched on without a key.
    NoKey,
    /// It couldn't be set up; the message says why.
    Failed,
}

/// The key as it is now, beside what was chosen.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Key {
    state: KeyState,
    /// The key in words, as the desktop (or PM) writes it.
    label: String,
    error: Option<String>,
    /// The desktop has a window of its own to change the key in.
    can_change: bool,
}

/// A moment by both clocks. The date goes on while the computer sleeps, which the other doesn't everywhere,
/// and the other still counts when the date is set back. The longer of the two is believed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Moment(Instant, SystemTime);

impl Moment {
    fn now() -> Self {
        Self(Instant::now(), SystemTime::now())
    }

    fn since(self, then: Self) -> Duration {
        let slept = self.1.duration_since(then.1).unwrap_or_default();
        self.0.saturating_duration_since(then.0).max(slept)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Pending {
    target: Target,
    at: Moment,
}

/// Managed state. Made before any plugin, because a second launch can arrive while PM is still starting.
#[derive(Default)]
pub struct OpenAnywhere {
    pending: Mutex<Option<Pending>>,
    key: Mutex<Key>,
    /// What the small window shows; `None` for the usual, which is what it is built with.
    panel: Mutex<Option<Panel>>,
    #[cfg(target_os = "linux")]
    portal: Mutex<Option<portal::Running>>,
}

impl OpenAnywhere {
    /// With what this launch was asked to open. Called before any thread is started, as it may set an
    /// environment variable.
    pub fn at_launch() -> Self {
        let state = Self::default();
        if let Some(target) = target_of_this_launch() {
            state.hold(target, Moment::now());
        }
        state
    }

    /// Keep a request. A newer one replaces it: the last thing asked for is the thing wanted.
    fn hold(&self, target: Target, at: Moment) {
        // Nothing to do later for PM as it was left, and an older request is over too.
        *lock(&self.pending) = (target != Target::Last).then_some(Pending { target, at });
    }

    /// Take the request, if there is one that isn't too old.
    fn take(&self, now: Moment) -> Option<Target> {
        let Pending { target, at } = lock(&self.pending).take()?;
        (now.since(at) < WAITS).then_some(target)
    }

    /// Take the request made at `at`, unless it has been taken or a newer one has replaced it.
    fn take_that(&self, at: Moment) -> bool {
        lock(&self.pending).take_if(|p| p.at == at).is_some()
    }
}

/// A poisoned lock here only guards small plain values, so its content is still good.
fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Open `target`, or as much of it as a lock allows. Never blocks and never builds a window here: it is
/// called from the key handler and the single-instance handler, which on Windows run inside the window
/// procedure (`popout.rs` has why that matters).
pub fn request(app: &AppHandle, target: Target) {
    request_with(app, target, None);
}

/// [`request`], with the token some desktops hand over beside a key press, which is what lets an app come
/// to the front on Wayland.
fn request_with(app: &AppHandle, target: Target, token: Option<String>) {
    let Some(state) = app.try_state::<OpenAnywhere>() else {
        return;
    };
    let at = Moment::now();
    state.hold(target.clone(), at);
    let app = app.clone();
    tauri::async_runtime::spawn(async move { answer(&app, target, at, token).await });
}

/// macOS hands PM its own addresses while it runs, and right after it was started by one.
#[cfg(target_os = "macos")]
pub fn opened(app: &AppHandle, addresses: &[tauri::Url]) {
    let mut all = addresses.iter();
    if let Some(target) = all.find_map(|a| handed::target_of(a.as_str())) {
        request(app, target);
    }
}

/// A second launch of PM: its `--open` word, or PM as it was left.
pub fn second_launch(app: &AppHandle, args: &[String]) {
    let target = target_of(args.iter().skip(1)).unwrap_or(Target::Last);
    request(app, target);
}

async fn answer(app: &AppHandle, target: Target, at: Moment, token: Option<String>) {
    let go = saved(app).go;
    if let Some(window) = window_of(&target) {
        if unlocked(app).await {
            if app.state::<OpenAnywhere>().take_that(at) {
                open_window(app, window, go, token).await;
            }
            return;
        }
    }
    // The main window, on whatever screen it is: PM itself, its lock, the vault's passphrase.
    raise(app, "main", go, token, None).await;
    let _ = app.emit_to("main", PENDING_EVENT, ());
}

/// The windows of their own a target can be.
#[derive(Clone, Copy, PartialEq, Eq)]
enum OwnWindow {
    Calendar,
    Small(Panel),
}

fn window_of(target: &Target) -> Option<OwnWindow> {
    match target {
        Target::CalendarWindow => Some(OwnWindow::Calendar),
        Target::Panel(panel) => Some(OwnWindow::Small(*panel)),
        _ => None,
    }
}

async fn open_window(app: &AppHandle, window: OwnWindow, go: Go, token: Option<String>) {
    let (label, resized) = match window {
        OwnWindow::Calendar => {
            if app.get_webview_window(popout::CALENDAR_LABEL).is_none() {
                // It comes up in front, being new. `popout::open` asks about the locks for itself as well.
                if let Err(e) = popout::open(app) {
                    eprintln!("open from anywhere: the calendar window didn't open ({e})");
                    return;
                }
            }
            (popout::CALENDAR_LABEL, None)
        }
        OwnWindow::Small(panel) => {
            let resized = show_in_panel(app, panel);
            (tray::BRIEFING_LABEL, resized)
        }
    };
    raise(app, label, go, token, resized).await;
}

/// What the small window shows.
pub fn panel(app: &AppHandle) -> Panel {
    lock(&app.state::<OpenAnywhere>().panel).unwrap_or(Panel::USUAL)
}

/// Have the small window show `panel`. When that is something else than it was showing, it gets the name
/// and the size that go with it (answered, when it is another one); otherwise it stays as big as the person
/// made it.
pub fn show_in_panel(app: &AppHandle, wanted: Panel) -> Option<(f64, f64)> {
    let was = lock(&app.state::<OpenAnywhere>().panel)
        .replace(wanted)
        .unwrap_or(Panel::USUAL);
    let win = app.get_webview_window(tray::BRIEFING_LABEL)?;
    if was == wanted {
        return None;
    }
    let _ = win.set_title(wanted.title());
    let resized = (was.size() != wanted.size()).then(|| wanted.size());
    if let Some((width, height)) = resized {
        let _ = win.set_size(LogicalSize::new(width, height));
    }
    let _ = app.emit_to(tray::BRIEFING_LABEL, PANEL_EVENT, ());
    resized
}

/// Whether the store is open and the app lock is down. "No" while the store doesn't answer.
async fn unlocked(app: &AppHandle) -> bool {
    let app = app.clone();
    let read = tauri::async_runtime::spawn_blocking(move || {
        settings::app_locked_for_mods(&app.state::<AppState>()).is_ok_and(|locked| !locked)
    });
    matches!(tokio::time::timeout(STORE_WAIT, read).await, Ok(Ok(true)))
}

/// Bring a window to the front, where `go` says. The pointer is for the small window: a big one has no
/// room to follow it, and comes to the desktop in front.
async fn raise(
    app: &AppHandle,
    label: &str,
    go: Go,
    token: Option<String>,
    resized: Option<(f64, f64)>,
) {
    let Some(win) = app.get_webview_window(label) else {
        return;
    };
    let go = match go {
        Go::Pointer if label != tray::BRIEFING_LABEL => Go::Here,
        go => go,
    };
    #[cfg(target_os = "linux")]
    {
        let title = win.title().unwrap_or_default();
        // KWin can bring the small window over as it is. Hiding and showing it, as for the others, would
        // lose the place it was dragged to.
        let place = match go {
            Go::Pointer => Some(kwin::Place::Pointer),
            Go::Here if label == tray::BRIEFING_LABEL => Some(kwin::Place::Stay),
            _ => None,
        };
        if let Some(place) = place {
            if let Some(ready) = kwin::ready(&title, place, false).await {
                show(&win);
                ready.kept().await;
                let _ = kwin::activate(&title, Go::There).await;
                return;
            }
        }
        if go == Go::Pointer && on_x11() {
            return show_at_pointer(&win, resized);
        }
        bring_forward(&win, &title, go, token).await;
        if label == tray::BRIEFING_LABEL {
            keep_above(&win).await;
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = token;
        if go == Go::Pointer {
            return show_at_pointer(&win, resized);
        }
        // Windows and macOS go to the window's desktop or Space by their own settings.
        show(&win);
    }
}

/// Bring a window to the front where it is, or to the desktop in front.
#[cfg(target_os = "linux")]
async fn bring_forward(win: &tauri::WebviewWindow, title: &str, go: Go, token: Option<String>) {
    let shown = win.is_visible().unwrap_or(false);
    if shown {
        match kwin::activate(title, go).await {
            kwin::Outcome::Activated => return,
            // On another desktop, and wanted on this one: a window that is shown afresh comes up on
            // the desktop in front.
            kwin::Outcome::Elsewhere => {
                let _ = win.hide();
                show(win);
                let _ = kwin::activate(title, Go::There).await;
                return;
            }
            kwin::Outcome::NotKwin => {}
        }
    }
    if let Some(token) = token {
        portal::present_with(win, token);
        return;
    }
    show(win);
    if !shown {
        let _ = kwin::activate(title, Go::There).await;
    }
}

/// Keep the small window above the others where only the desktop can: on Wayland the wish it is built with
/// (`always_on_top`) reaches nobody, and every showing makes a new window of it. Once it is on screen.
#[cfg(target_os = "linux")]
async fn keep_above(win: &tauri::WebviewWindow) {
    let title = win.title().unwrap_or_default();
    if let Some(ready) = kwin::ready(&title, kwin::Place::Stay, false).await {
        ready.kept().await;
    }
}

/// The small window has just been shown by something else than a request: have it stay on top.
pub fn shown_on_top(win: tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    tauri::async_runtime::spawn(async move { keep_above(&win).await });
    #[cfg(not(target_os = "linux"))]
    let _ = win;
}

/// Show the window under the mouse pointer. Hidden first, as a window that is shown afresh comes up on the
/// desktop (or Space) in front. `resized` is the size it was only just given. Not for Wayland, where an app
/// can't place its own window.
fn show_at_pointer(win: &tauri::WebviewWindow, resized: Option<(f64, f64)>) {
    let _ = win.hide();
    if let Some(at) = spot_at_pointer(win, resized) {
        let _ = win.set_position(at);
    }
    show(win);
}

fn spot_at_pointer(
    win: &tauri::WebviewWindow,
    resized: Option<(f64, f64)>,
) -> Option<PhysicalPosition<i32>> {
    let pointer = win.cursor_position().ok()?;
    let screen = win.monitor_from_point(pointer.x, pointer.y).ok()??;
    // As big as it will be on that screen, whose scale can be another one.
    // On X11 a window that isn't on screen still tells the size it had before, or none at all.
    let told = win
        .outer_size()
        .ok()?
        .to_logical::<f64>(win.scale_factor().ok()?);
    let size = resized
        .or((told.width < 1.0).then(|| panel(win.app_handle()).size()))
        .map_or(told, LogicalSize::from)
        .to_physical::<f64>(screen.scale_factor());
    let area = screen.work_area();
    let along = |pointer: f64, offset: f64, size: f64, from: i32, length: u32| {
        under_pointer(pointer, offset, size, from.into(), length.into())
    };
    let grip = GRIP * screen.scale_factor();
    Some(PhysicalPosition::new(
        along(
            pointer.x,
            size.width / 2.0,
            size.width,
            area.position.x,
            area.size.width,
        ),
        along(
            pointer.y,
            grip,
            size.height,
            area.position.y,
            area.size.height,
        ),
    ))
}

/// How far down the window the pointer is: on the strip that moves it.
const GRIP: f64 = 16.0;

/// Where a window of `size` starts along one axis, with the pointer `offset` into it, and the whole of it
/// on the screen that runs from `from` for `length`. One that is too big starts where the screen does.
fn under_pointer(pointer: f64, offset: f64, size: f64, from: f64, length: f64) -> i32 {
    (pointer - offset)
        .min(from + length - size)
        .max(from)
        .round() as i32
}

fn show(win: &tauri::WebviewWindow) {
    let _ = win.show();
    let _ = win.unminimize();
    let _ = win.set_focus();
}

/// The request, by its word, for the page to act on. The page only asks once it is past every lock screen
/// and set-up screen, and shows PM's content already then. A window of its own is opened here, and is no
/// business of the page's.
pub async fn take_pending(app: &AppHandle) -> Option<String> {
    let target = app.state::<OpenAnywhere>().take(Moment::now())?;
    match window_of(&target) {
        Some(window) => {
            open_window(app, window, saved(app).go, None).await;
            None
        }
        None => Some(target.word().into_owned()),
    }
}

fn saved(app: &AppHandle) -> Saved {
    crate::paths::data_dir(app)
        .map(|dir| store::read(&dir))
        .unwrap_or_default()
}

/// How PM can have a key on this system.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Method {
    /// The desktop keeps the key and asks for it itself (Linux).
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Desktop,
    /// PM registers the key it recorded (Windows, macOS).
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    Keys,
    /// Only the command: this desktop has no way for an app to have a key.
    Command,
}

/// Everything the Settings section shows.
#[derive(Clone, Debug, Serialize)]
pub struct OpenAnywhereStatus {
    pub enabled: bool,
    /// The target's word.
    pub target: String,
    pub go: Go,
    /// Where PM can come up on this system. [`Go::Pointer`] is for the small window alone.
    pub places: Vec<Go>,
    /// The recorded key, for [`Method::Keys`].
    pub accelerator: Option<String>,
    pub method: Method,
    pub state: KeyState,
    pub key_label: String,
    pub can_change: bool,
    pub error: Option<String>,
    /// How to start this PM from a command line, without the `--open` part.
    pub command: String,
    /// The switch that has KDE know the Copilot key, where it needs one.
    #[cfg(target_os = "linux")]
    pub copilot: Option<copilot::Copilot>,
}

pub async fn status(app: &AppHandle) -> OpenAnywhereStatus {
    let saved = saved(app);
    let (method, places) = abilities().await;
    #[cfg(target_os = "linux")]
    let kwin = places.contains(&Go::Here);
    let key = lock(&app.state::<OpenAnywhere>().key).clone();
    OpenAnywhereStatus {
        enabled: saved.enabled,
        target: saved.target,
        go: saved.go,
        places,
        accelerator: saved.accelerator,
        method,
        state: key.state,
        key_label: key.label,
        can_change: key.can_change,
        // Said beside a switch, which isn't there with the command.
        error: key.error.filter(|_| method != Method::Command),
        command: this_command(),
        #[cfg(target_os = "linux")]
        copilot: if kwin && !on_x11() {
            copilot::status(app).await
        } else {
            None
        },
    }
}

#[cfg(target_os = "linux")]
async fn abilities() -> (Method, Vec<Go>) {
    let (portal, kwin) = futures_util::future::join(portal::available(), kwin::available()).await;
    let method = if portal {
        Method::Desktop
    } else {
        Method::Command
    };
    let places = if kwin {
        vec![Go::There, Go::Here, Go::Pointer]
    } else if on_x11() {
        vec![Go::There, Go::Pointer]
    } else {
        // Wayland tells an app neither where the pointer is nor where its own windows are.
        vec![Go::There]
    };
    (method, places)
}

/// Whether the desktop itself is X11. In a Wayland one PM can still be drawn through X11, and then sees the
/// pointer only while it is over such a window, so that doesn't count.
#[cfg(target_os = "linux")]
fn on_x11() -> bool {
    let set = |name| std::env::var_os(name).is_some_and(|v| !v.is_empty());
    set("DISPLAY") && !set("WAYLAND_DISPLAY")
}

#[cfg(not(target_os = "linux"))]
async fn abilities() -> (Method, Vec<Go>) {
    (Method::Keys, vec![Go::There, Go::Pointer])
}

/// Keep a choice and put it into force. A NEW key that can't be had is refused, and what was in force stays.
/// One that was chosen before and that another app has by now is kept and reported, or nothing beside it
/// could be changed any more, itself included.
pub async fn set(app: &AppHandle, wanted: Saved) -> Result<OpenAnywhereStatus> {
    if Target::from_word(&wanted.target).is_none() {
        return Err(Error::Other("PM doesn't know what to open.".into()));
    }
    let dir = crate::paths::data_dir(app)?;
    if let Err(e) = apply(app, &wanted).await {
        if wanted.accelerator != store::read(&dir).accelerator {
            return Err(e);
        }
        failed(app, e.to_string());
    }
    store::write(&dir, &wanted)?;
    Ok(status(app).await)
}

/// At launch: put the saved choice into force. Best-effort, as PM is whole without it.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let saved = saved(&app);
        if saved.enabled {
            if let Err(e) = apply(&app, &saved).await {
                failed(&app, e.to_string());
            }
        }
    });
}

fn failed(app: &AppHandle, error: String) {
    set_key(
        app,
        Key {
            state: KeyState::Failed,
            error: Some(error),
            ..Key::default()
        },
    );
}

fn set_key(app: &AppHandle, key: Key) {
    let state = app.state::<OpenAnywhere>();
    let mut now = lock(&state.key);
    if *now != key {
        *now = key;
        drop(now);
        let _ = app.emit_to("main", STATUS_EVENT, ());
    }
}

#[cfg(target_os = "linux")]
async fn apply(app: &AppHandle, wanted: &Saved) -> Result<()> {
    let state = app.state::<OpenAnywhere>();
    let mut running = lock(&state.portal);
    if !wanted.enabled {
        // Dropped with its connection, and with that the desktop lets go of the key. It remembers which one
        // it was for the next time.
        *running = None;
        drop(running);
        set_key(app, Key::default());
    } else if !running.as_ref().is_some_and(portal::Running::is_alive) {
        *running = Some(portal::Running::start(app));
    }
    Ok(())
}

#[cfg(any(windows, target_os = "macos"))]
async fn apply(app: &AppHandle, wanted: &Saved) -> Result<()> {
    let key = match &wanted.accelerator {
        Some(accelerator) => Some(accelerator::check(accelerator).map_err(Error::Other)?),
        None => None,
    }
    .filter(|_| wanted.enabled);
    keys::register(app, key.clone()).await?;
    set_key(
        app,
        match (&key, wanted.enabled) {
            (Some(key), _) => Key {
                state: KeyState::Ready,
                label: accelerator::label(key, cfg!(target_os = "macos")),
                ..Key::default()
            },
            (None, true) => Key {
                state: KeyState::NoKey,
                ..Key::default()
            },
            (None, false) => Key::default(),
        },
    );
    Ok(())
}

/// Open the desktop's own window for changing the key.
#[cfg(target_os = "linux")]
pub fn change_key(app: &AppHandle) -> Result<()> {
    let state = app.state::<OpenAnywhere>();
    let running = lock(&state.portal);
    match running.as_ref().filter(|r| r.is_alive()) {
        Some(running) => {
            running.change_key();
            Ok(())
        }
        None => Err(Error::Other("Turn the shortcut on first.".into())),
    }
}

#[cfg(not(target_os = "linux"))]
pub fn change_key(_app: &AppHandle) -> Result<()> {
    Err(Error::Other("PM records the shortcut itself here.".into()))
}

/// Have KDE know the Copilot key, or no longer ([`copilot`]).
pub async fn set_copilot_key(app: &AppHandle, on: bool) -> Result<OpenAnywhereStatus> {
    #[cfg(target_os = "linux")]
    copilot::set(app, on)?;
    #[cfg(not(target_os = "linux"))]
    let _ = on;
    Ok(status(app).await)
}

/// How this PM is started from a command line.
fn this_command() -> String {
    let exe = std::env::current_exe().unwrap_or_default();
    command_for(
        std::env::var("APPIMAGE").ok().as_deref(),
        &exe.to_string_lossy(),
    )
}

/// An AppImage by its own file, as what runs is a copy inside it that goes when PM does; the installed
/// package by its plain name; anything else by its full path.
fn command_for(appimage: Option<&str>, exe: &str) -> String {
    match (appimage, exe) {
        (Some(file), _) if !file.is_empty() => format!("\"{file}\""),
        (_, "/usr/bin/pm") => "pm".into(),
        (_, exe) => format!("\"{exe}\""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(line: &[&str]) -> Option<Target> {
        target_of(line)
    }

    #[test]
    fn a_command_line_opens_only_what_pm_knows() {
        let tab = |id: &str| Some(Target::Tab(id.into()));
        for (line, wanted) in [
            (&[][..], None),
            (&["--mcp"], None),
            (&["calendar"], None),
            (&["--open", "calendar"], tab("calendar")),
            (&["--open=calendar"], tab("calendar")),
            (&["--open", "mod:atlas.pinboard"], tab("mod:atlas.pinboard")),
            (&["--open", "calendar-window"], Some(Target::CalendarWindow)),
            (
                &["--open", "briefing-window"],
                Some(Target::Panel(Panel::USUAL)),
            ),
            (
                &["--open", "panel:assistant+briefing"],
                Some(Target::Panel(Panel::USUAL)),
            ),
            (&["--open", "panel:"], Some(Target::Last)),
            (&["--open", "panel:briefing+mail"], Some(Target::Last)),
            (&["--open", "new-document"], Some(Target::NewDocument)),
            (&["--open", "last"], Some(Target::Last)),
            // PM as it was left, for anything else: never a guess, a path or a page's address.
            (&["--open"], Some(Target::Last)),
            (&["--open", ""], Some(Target::Last)),
            (&["--open", "Calendar"], Some(Target::Last)),
            (&["--open", "dev"], Some(Target::Last)),
            (&["--open", "/etc/passwd"], Some(Target::Last)),
            (&["--open", "javascript:alert(1)"], Some(Target::Last)),
            (&["--open", "mod:"], Some(Target::Last)),
            (&["--open", "mod:../x"], Some(Target::Last)),
            // The first one counts.
            (&["--open", "focus", "--open", "chat"], tab("focus")),
        ] {
            assert_eq!(asked(line), wanted, "{line:?}");
        }
    }

    #[test]
    fn a_page_from_the_browser_is_handed_to_the_page_as_it_came() {
        let asked = asked(&["atlas-pm:save?url=https://example.org/a&title=\"A\""]).unwrap();
        let word = asked.word();
        let page = word.strip_prefix("save-link:").unwrap();
        let page: serde_json::Value = serde_json::from_str(page).unwrap();
        assert_eq!(
            page,
            serde_json::json!({"url": "https://example.org/a", "title": "\"A\"", "text": ""})
        );
        // It can't be what a key opens: that would be the same page each time.
        assert_eq!(Target::from_word(&word), None);
    }

    #[test]
    fn every_word_reads_back_as_itself() {
        let old = Target::from_word("briefing-window").unwrap();
        assert_eq!(old.word(), "panel:briefing+assistant");
        let words = [
            "last",
            "calendar-window",
            "new-document",
            "panel:briefing+assistant",
            "panel:tasks+upcoming+assistant-texting",
        ];
        for word in words
            .into_iter()
            .chain(TABS)
            .chain(["mod:atlas.map", "review"])
        {
            assert_eq!(Target::from_word(word).unwrap().word(), word);
        }
    }

    /// The page's list of tabs and this one say the same: a tab added there is offered in Settings, and
    /// would open nothing from here.
    #[test]
    fn the_tabs_are_the_pages_tabs() {
        let nav = include_str!("../../../src/lib/nav.ts");
        let list = &nav[nav.find("export type CoreView =").unwrap()..];
        let list = &list[..list.find(';').unwrap()];
        for tab in TABS {
            assert!(list.contains(&format!("\"{tab}\"")), "{tab}");
        }
    }

    #[test]
    fn a_window_at_the_pointer_stays_on_its_screen() {
        // The middle of a screen, both its edges, and one that starts left of the main one.
        assert_eq!(under_pointer(960.0, 180.0, 360.0, 0.0, 1920.0), 780);
        assert_eq!(under_pointer(5.0, 180.0, 360.0, 0.0, 1920.0), 0);
        assert_eq!(under_pointer(1915.0, 180.0, 360.0, 0.0, 1920.0), 1560);
        assert_eq!(under_pointer(-1900.0, 180.0, 360.0, -1920.0, 1920.0), -1920);
        // Taller than the screen: its strip stays in reach.
        assert_eq!(under_pointer(500.0, 16.0, 900.0, 30.0, 700.0), 30);
    }

    #[test]
    fn a_request_waits_a_few_minutes_and_is_given_once() {
        let state = OpenAnywhere::default();
        let now = Moment::now();
        let after =
            |awake: Duration, asleep: Duration| Moment(now.0 + awake, now.1 + awake + asleep);
        let none = Duration::ZERO;
        assert_eq!(state.take(now), None);
        state.hold(Target::CalendarWindow, now);
        state.hold(Target::NewDocument, now);
        let soon = after(WAITS - Duration::from_secs(1), none);
        assert_eq!(state.take(soon), Some(Target::NewDocument), "the newest");
        assert_eq!(state.take(soon), None, "once");
        state.hold(Target::NewDocument, now);
        assert_eq!(state.take(after(WAITS, none)), None, "too old");
        state.hold(Target::NewDocument, now);
        assert_eq!(state.take(after(none, WAITS)), None, "too old, asleep");
        // The date set back an hour meanwhile: the other clock knows better.
        state.hold(Target::NewDocument, now);
        let earlier = Moment(now.0, now.1 - Duration::from_secs(3600));
        assert_eq!(state.take(earlier), Some(Target::NewDocument));
        // A newer request is never taken for an older one.
        state.hold(Target::CalendarWindow, now);
        state.hold(Target::NewDocument, soon);
        assert!(!state.take_that(now));
        assert!(state.take_that(soon) && !state.take_that(soon));
        // Asking for PM as it was left calls off what was still waiting.
        state.hold(Target::NewDocument, now);
        state.hold(Target::Last, now);
        assert_eq!(state.take(now), None);
    }

    #[test]
    fn the_command_starts_this_pm() {
        assert_eq!(command_for(None, "/usr/bin/pm"), "pm");
        assert_eq!(
            command_for(Some("/home/me/PM 3.AppImage"), "/tmp/.mount_PM/usr/bin/pm"),
            "\"/home/me/PM 3.AppImage\""
        );
        assert_eq!(command_for(Some(""), "/usr/bin/pm"), "pm");
        assert_eq!(command_for(None, "/opt/pm/pm"), "\"/opt/pm/pm\"");
    }
}
