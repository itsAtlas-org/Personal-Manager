// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Text in the document editor that isn't saved, and a quit that would lose it (#1135).
//!
//! What someone types there is written down a moment later (`document_drafts.rs`), and the last of it may
//! still be nowhere but in the page. So the page says when it holds text that isn't saved
//! ([`set_unsaved_text`]), and a quit that finds it is held: the main window comes forward, the page writes
//! the rest down and lets the quit go on ([`answer_quit`]). Only if it can't be written, the page asks "Discard
//! changes?", and going back leaves PM open. The one place that asks is the top of [`crate::mods::suspend::quit`],
//! which every quit PM can refuse goes through: a close of the main window from anywhere (Alt+F4, the
//! taskbar, PM's own button) and the tray's Quit. A restart can't be refused by the time Rust hears of
//! it, so the updater's page asks before it starts one (`beforeLosingText`, `src/lib/docEditor/shown.ts`).
//!
//! **PM can always be quit.** The page has [`PAGE_ANSWERS_WITHIN`] to say that it is asking; a page that
//! is hung or gone doesn't, and PM exits without it. That is so for every request, also while the
//! question is up. A page that starts again holds nothing, whatever the last one said.
//!
//! **A log-out or a shutdown.** macOS asks the app first (`applicationShouldTerminate:`, which is also
//! how Cmd+Q and the Dock's Quit arrive: they never reach `RunEvent::ExitRequested`), and Windows sends
//! `WM_QUERYENDSESSION`. PM refuses both while there is text, or while the vault is being changed, and does
//! what it does for any other quit ([`crate::mods::suspend::held_by`]): it asks, or it finishes the change
//! and closes then. On Linux a desktop that closes the windows first (Plasma does) is a close like any
//! other. One that ends PM with a signal can't be refused, and a close that only hides the window asks
//! nothing.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, Webview};

use crate::error::{Error, Result};

/// How long the page has to say it is asking before PM exits without it, [`MAIN_THREAD_GRACE`] included.
const PAGE_ANSWERS_WITHIN: Duration = Duration::from_secs(3);

/// The last part of that wait, which starts only once the main thread is free. The question and its
/// answer both go through that thread, so while it is busy (waiting for the database, say) the page is
/// silent however well it is.
const MAIN_THREAD_GRACE: Duration = Duration::from_millis(500);

/// Sent to the main window: a quit is held, ask about the text.
const QUIT_HELD: &str = "quit://held";

#[derive(Default)]
struct Held {
    /// The page holds text that isn't saved.
    text: bool,
    /// How many waits have been started, so that one never ends another's.
    waits: u64,
    /// The wait for the page to say that it is asking; none once it has.
    waiting: Option<u64>,
}

/// Whether the page holds unsaved text, and the quit waiting on it. Managed by `setup()`.
#[derive(Clone, Default)]
pub struct UnsavedText(Arc<Mutex<Held>>);

impl UnsavedText {
    fn lock(&self) -> MutexGuard<'_, Held> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(&self, text: bool) {
        self.lock().text = text;
    }

    /// Hold a quit if there is text: `ask` tells the page, and `exit` runs if it doesn't answer in
    /// time. `on_main` runs what it is given on the main thread. False when there is nothing to ask
    /// about.
    fn hold(
        &self,
        ask: impl FnOnce(),
        on_main: impl FnOnce(Task) + Send + 'static,
        exit: impl FnOnce() + Send + 'static,
    ) -> bool {
        let wait = {
            let mut held = self.lock();
            if !held.text {
                return false;
            }
            // While a wait is on, asking again doesn't start it afresh: pressing Quit over and over must
            // not put off the end of a page that is dead.
            if held.waiting.is_some() {
                None
            } else {
                held.waits += 1;
                held.waiting = Some(held.waits);
                held.waiting
            }
        };
        ask();
        if let Some(wait) = wait {
            let state = self.clone();
            drop(tauri::async_runtime::spawn(async move {
                if state.unanswered(wait, on_main).await {
                    exit();
                }
            }));
        }
        true
    }

    /// Whether the page let `wait` run out. One wait for the main thread and one short sleep, never
    /// again: a main thread that stays stuck couldn't exit PM either.
    async fn unanswered(&self, wait: u64, on_main: impl FnOnce(Task)) -> bool {
        tokio::time::sleep(PAGE_ANSWERS_WITHIN - MAIN_THREAD_GRACE).await;
        if self.lock().waiting != Some(wait) {
            return false;
        }
        let (free, freed) = tokio::sync::oneshot::channel::<()>();
        // Dropped without being run (the event loop has gone) counts as free too.
        on_main(Box::new(move || drop(free)));
        let _ = freed.await;
        tokio::time::sleep(MAIN_THREAD_GRACE).await;
        let mut held = self.lock();
        if held.waiting != Some(wait) {
            return false;
        }
        held.waiting = None;
        held.text = false;
        true
    }

    fn heard(&self) {
        self.lock().waiting = None;
    }
}

type Task = Box<dyn FnOnce() + Send>;

/// Whether a quit has to wait for an answer about unsaved text. If so the question is on its way, and
/// whoever asked stops here: the answer starts the quit again.
pub fn holds_quit(app: &AppHandle) -> bool {
    let Some(unsaved) = app.try_state::<UnsavedText>() else {
        return false;
    };
    let main = app.clone();
    let gone = app.clone();
    unsaved.hold(
        || {
            // It may be in the tray, minimised or behind something.
            crate::tray::show_main_window(app);
            let _ = app.emit_to("main", QUIT_HELD, ());
        },
        move |task| {
            let _ = main.run_on_main_thread(task);
        },
        // Not `suspend::quit`: a mod's frame saves through this same page, so there is nothing to wait
        // for, and a shutdown may be waiting for PM.
        move || gone.exit(0),
    )
}

/// A new page in the main window: whatever the last one held is gone with it.
pub fn page_started(app: &AppHandle) {
    if let Some(unsaved) = app.try_state::<UnsavedText>() {
        unsaved.set(false);
    }
}

fn main_only(webview: &Webview) -> Result<()> {
    if webview.label() == "main" {
        return Ok(());
    }
    Err(Error::Other(
        "Documents are edited only in PM's main window.".into(),
    ))
}

/// The page holds text that isn't saved, or no longer does.
#[tauri::command]
pub fn set_unsaved_text(webview: Webview, unsaved: bool) -> Result<()> {
    main_only(&webview)?;
    webview.state::<UnsavedText>().set(unsaved);
    Ok(())
}

/// The page's answer about a held quit. Without `go_on` it only says that it has it and is asking;
/// with it, the text may go and so does PM.
#[tauri::command]
pub fn answer_quit(webview: Webview, go_on: bool) -> Result<()> {
    main_only(&webview)?;
    let unsaved = webview.state::<UnsavedText>();
    unsaved.heard();
    if go_on {
        unsaved.set(false);
        crate::mods::suspend::quit(webview.app_handle());
    }
    Ok(())
}

/// The system's own ways to end PM that no Tauri event lets it refuse. Called once, from `setup()`, on
/// the main thread, with the main window built.
#[cfg(any(target_os = "macos", windows))]
pub fn hook_system_quit(app: &AppHandle) {
    let _ = APP.set(app.clone());
    if let Err(e) = system::hook(app) {
        eprintln!("unsaved: a log-out or a system quit won't ask first ({e})");
    }
}

#[cfg(any(target_os = "macos", windows))]
static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
mod system {
    use objc2::ffi::class_addMethod;
    use objc2::runtime::{AnyObject, Imp, Sel};
    use objc2::{class, msg_send, sel};

    use super::*;
    use crate::mods::suspend::held_by;

    /// `NSApplicationTerminateReply`: stay open, or end now.
    const CANCEL: usize = 0;
    const NOW: usize = 1;

    extern "C-unwind" fn should_terminate(
        _delegate: *mut AnyObject,
        _cmd: Sel,
        _sender: *mut AnyObject,
    ) -> usize {
        match APP.get().and_then(held_by) {
            Some(_) => CANCEL,
            None => NOW,
        }
    }

    /// Tao's application delegate doesn't implement `applicationShouldTerminate:`, so AppKit ends PM
    /// without asking. This gives its class the method.
    pub fn hook(_app: &AppHandle) -> std::result::Result<(), &'static str> {
        // SAFETY: on the main thread, with AppKit's shared application and the delegate tao set and
        // keeps for the app's life. The function has the signature its type encoding says: it returns
        // an NSUInteger and takes self, _cmd and the sender.
        unsafe {
            let shared: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let delegate: *mut AnyObject = msg_send![shared, delegate];
            let Some(delegate) = delegate.as_ref() else {
                return Err("no application delegate");
            };
            let imp = std::mem::transmute::<
                extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize,
                Imp,
            >(should_terminate);
            let class = std::ptr::from_ref(delegate.class()).cast_mut();
            let added = class_addMethod(
                class,
                sel!(applicationShouldTerminate:),
                imp,
                c"Q@:@".as_ptr(),
            );
            if !added.as_bool() {
                return Err("the delegate has its own answer");
            }
            // The same delegate again. AppKit may have noted which of these methods it answers when tao
            // set it, which was before this one was there (UIKit does so; whether AppKit does isn't
            // documented). By way of none, or setting the one it has could count as no change. Tao
            // holds the delegate, so it isn't freed in between.
            let none: *mut AnyObject = std::ptr::null_mut();
            let _: () = msg_send![shared, setDelegate: none];
            let _: () = msg_send![shared, setDelegate: delegate];
            Ok(())
        }
    }
}

#[cfg(windows)]
mod system {
    use windows::core::w;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Shutdown::{ShutdownBlockReasonCreate, ShutdownBlockReasonDestroy};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{WM_ENDSESSION, WM_QUERYENDSESSION};

    use super::*;
    use crate::mods::suspend::{held_by, Held};

    unsafe extern "system" fn answer(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        if msg == WM_QUERYENDSESSION {
            if let Some(held) = APP.get().and_then(held_by) {
                let why = match held {
                    Held::VaultChange => {
                        w!("PM is changing your vault, and closes when that is done.")
                    }
                    Held::Text => w!("A document in PM hasn't been saved."),
                };
                // The window is on screen by now, which Windows needs before it shows a reason or waits.
                // Through tao, which would otherwise take the window for hidden still.
                let _ = ShutdownBlockReasonCreate(hwnd, why);
                return LRESULT(0);
            }
        }
        if msg == WM_ENDSESSION && wparam.0 == 0 {
            // It was called off.
            let _ = ShutdownBlockReasonDestroy(hwnd);
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    /// Tao answers a log-out itself, always with yes. This answers first.
    pub fn hook(app: &AppHandle) -> std::result::Result<(), String> {
        let main = app.get_webview_window("main").ok_or("no main window")?;
        let hwnd = main.hwnd().map_err(|e| e.to_string())?;
        // SAFETY: the main window's own handle, on the thread that made it. The function keeps to
        // SUBCLASSPROC's signature and lives as long as PM does.
        let hooked = unsafe { SetWindowSubclass(HWND(hwnd.0), Some(answer), 1, 0) };
        if hooked.as_bool() {
            Ok(())
        } else {
            Err("the window couldn't be subclassed".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A quit of a page with text, and a count of how often it was asked: the wait it started, if any.
    /// `hold`'s own spawn runs on Tauri's runtime, so the waits are awaited here, on a paused clock.
    fn quit(unsaved: &UnsavedText, asked: &AtomicUsize) -> Option<u64> {
        let before = unsaved.lock().waits;
        let ask = || {
            asked.fetch_add(1, Ordering::SeqCst);
        };
        assert!(unsaved.hold(ask, |task| task(), || {}));
        let after = unsaved.lock().waits;
        (after > before).then_some(after)
    }

    fn with_text() -> (UnsavedText, AtomicUsize) {
        let unsaved = UnsavedText::default();
        unsaved.set(true);
        (unsaved, AtomicUsize::new(0))
    }

    /// A main thread with nothing to do.
    fn free(task: Task) {
        task();
    }

    #[tokio::test(start_paused = true)]
    async fn a_quit_is_held_only_while_there_is_unsaved_text() {
        let unsaved = UnsavedText::default();
        let held = || unsaved.hold(|| {}, |task| task(), || {});
        assert!(!held());
        unsaved.set(true);
        assert!(held());
        // Saved, or a new page.
        unsaved.set(false);
        assert!(!held());
    }

    #[tokio::test(start_paused = true)]
    async fn a_page_that_is_asking_holds_the_quit_for_as_long_as_it_takes() {
        let (unsaved, asked) = with_text();
        let wait = quit(&unsaved, &asked).unwrap();
        unsaved.heard();
        assert!(!unsaved.unanswered(wait, free).await);
        assert!(unsaved.lock().text);
        assert!(quit(&unsaved, &asked).is_some(), "and is asked again");
    }

    /// Three seconds in all, however often PM is told to quit meanwhile: a shutdown may be waiting.
    #[tokio::test(start_paused = true)]
    async fn a_page_that_never_answers_keeps_pm_open_for_three_seconds_and_no_more() {
        let (unsaved, asked) = with_text();
        let start = tokio::time::Instant::now();
        let wait = quit(&unsaved, &asked).unwrap();
        let (gone, ()) = tokio::join!(unsaved.unanswered(wait, free), async {
            for _ in 0..5 {
                tokio::time::sleep(Duration::from_millis(550)).await;
                assert_eq!(quit(&unsaved, &asked), None, "no second wait");
            }
        });
        assert!(gone);
        assert_eq!(start.elapsed(), Duration::from_secs(3));
        assert_eq!(asked.load(Ordering::SeqCst), 6);
        assert!(!unsaved.lock().text, "the next one goes through");
    }

    /// The page hung after it had asked: the next press of Quit finds out.
    #[tokio::test(start_paused = true)]
    async fn a_second_quit_asks_again_and_ends_a_page_that_has_hung_since() {
        let (unsaved, asked) = with_text();
        let first = quit(&unsaved, &asked).unwrap();
        unsaved.heard();
        let second = quit(&unsaved, &asked).unwrap();
        assert!(!unsaved.unanswered(first, free).await);
        assert!(unsaved.unanswered(second, free).await);
        assert_eq!(asked.load(Ordering::SeqCst), 2);
    }

    /// The main thread is busy for eight seconds (a long commit has the database, say), so what the page
    /// answered at once can't arrive. When the thread is free it does, and PM stays.
    #[tokio::test(start_paused = true)]
    async fn a_busy_main_thread_is_not_a_dead_page() {
        for answers in [true, false] {
            let (unsaved, asked) = with_text();
            let start = tokio::time::Instant::now();
            let wait = quit(&unsaved, &asked).unwrap();
            let (sent, queued) = tokio::sync::oneshot::channel::<Task>();
            let on_main = move |task| drop(sent.send(task));
            let (gone, ()) = tokio::join!(unsaved.unanswered(wait, on_main), async {
                tokio::time::sleep(Duration::from_secs(8)).await;
                queued.await.unwrap()();
                tokio::time::sleep(MAIN_THREAD_GRACE / 2).await;
                if answers {
                    unsaved.heard();
                }
            });
            assert_eq!(gone, !answers);
            assert_eq!(unsaved.lock().text, answers);
            // One short grace after it, and that is all.
            assert_eq!(start.elapsed(), Duration::from_secs(8) + MAIN_THREAD_GRACE);
        }
    }

    /// `hold` starts the wait itself and exits at the end of it. On the real clock, so it takes the
    /// three seconds.
    #[tokio::test]
    async fn a_held_quit_exits_when_the_page_never_answers() {
        let (unsaved, _) = with_text();
        let (exited, exit) = tokio::sync::oneshot::channel();
        assert!(unsaved.hold(|| {}, free, move || exited.send(()).unwrap()));
        let exit = tokio::time::timeout(PAGE_ANSWERS_WITHIN * 5, exit).await;
        assert!(matches!(exit, Ok(Ok(()))), "{exit:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn an_event_loop_that_has_gone_does_not_keep_pm_open() {
        let (unsaved, asked) = with_text();
        let wait = quit(&unsaved, &asked).unwrap();
        assert!(unsaved.unanswered(wait, drop).await);
    }

    /// `text` from `from` up to the next `to` after it.
    fn part<'a>(text: &'a str, from: &str, to: &str) -> &'a str {
        let start = text.find(from).unwrap_or_else(|| panic!("no {from}"));
        let rest = &text[start..];
        &rest[..rest.find(to).unwrap_or_else(|| panic!("no {to}"))]
    }

    /// What the Mac's own hook does, by the text: it can't be run where the tests are.
    #[test]
    fn a_mac_log_out_goes_through_the_same_question() {
        let source = include_str!("unsaved.rs");
        let mac = part(source, "#[cfg(target_os = \"macos\")]\nmod system", "\n}\n");
        assert!(mac.contains("match APP.get().and_then(held_by) {\n            Some(_) => CANCEL,"));
        // The delegate is set again after it has the method, not before.
        let add = mac.find("= class_addMethod(").unwrap();
        let none = mac.find("setDelegate: none]").unwrap();
        assert!(add < none && none < mac.find("setDelegate: delegate]").unwrap());
    }

    /// And what Windows' does.
    #[test]
    fn a_windows_shutdown_goes_through_the_same_question() {
        let source = include_str!("unsaved.rs");
        let windows = part(source, "#[cfg(windows)]\nmod system", "\n}\n");
        // Not the flag alone: a page that has died would then block every shutdown.
        assert!(windows.contains(
            "msg == WM_QUERYENDSESSION {\n            if let Some(held) = APP.get().and_then(held_by) {"
        ));
        assert!(windows.contains("ShutdownBlockReasonCreate(hwnd"));
        // Nor a look at the change alone: PM then has to say so, and to close when it is over.
        assert!(!windows.contains("is_changing"));
        assert!(!windows.contains(".text") && !windows.contains("ShowWindow("));
    }

    /// Closing to the tray keeps the page and its text, so it asks nothing.
    #[test]
    fn a_close_that_only_hides_the_window_asks_nothing() {
        let tray = include_str!("tray.rs");
        let close = part(tray, "if close_hides(", "\n        }\n    }\n");
        let (hides, quits) = close.split_once("\n        } else {").unwrap();
        assert!(hides.contains("window.hide()") && hides.contains("window.minimize()"));
        assert!(!hides.contains("quit") && !hides.contains("unsaved"));
        assert!(quits.contains("suspend::quit(app)"));
    }

    /// Every quit asks first, a new page clears what the last one said, and both system hooks are put
    /// in place. By the text: each needs the running app.
    #[test]
    fn every_quit_goes_through_the_question() {
        let suspend = include_str!("mods/suspend.rs");
        let asks = part(suspend, "pub(crate) fn held_by(app: &AppHandle)", "\n}\n");
        let change = asks.find("vault::migrate::holds_quit(app)").unwrap();
        // The page is covered during a change, so the question about the text comes after it.
        assert!(change < asks.find("crate::unsaved::holds_quit(app)").unwrap());
        let body = part(suspend, "pub fn quit(app: &AppHandle) {", "\n}\n");
        let ask = body
            .find("if held_by(app).is_some() {\n        return;")
            .expect("asks first");
        assert!(ask < body.find("exit(app)").unwrap());
        assert!(ask < body.find("request_quit(").unwrap());

        let lib = include_str!("lib.rs");
        let live = &lib[..lib.find("#[cfg(test)]\nmod tests {").unwrap()];
        assert!(live.contains("unsaved::hook_system_quit("));
        let page = include_str!("mods/mod.rs");
        assert!(page.contains("crate::unsaved::page_started(&reload_app)"));

        // A restart is the page's to ask about: src/lib/docEditor/shown.test.ts.
    }

    /// Nothing else in the backend ends PM by itself. A new line here has to ask first, or say why it
    /// needn't.
    #[test]
    fn nothing_else_ends_pm() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        let mut found = Vec::new();
        for path in files {
            let name = path.strip_prefix(&root).unwrap().to_string_lossy();
            let name = name.replace('\\', "/");
            if name.ends_with("tests.rs") {
                continue;
            }
            let source = std::fs::read_to_string(&path).unwrap().replace('\r', "");
            let live = source.split("#[cfg(test)]\nmod tests {").next().unwrap();
            for line in live.lines().map(str::trim) {
                // Python's, in the text of a script.
                let code = line.replace("sys.exit(", "");
                let ends = [
                    ".exit(",
                    "::exit(",
                    "::_exit(",
                    "process::abort(",
                    ".restart(",
                    "request_restart(",
                ]
                .iter()
                .any(|end| code.contains(end));
                if ends && !line.starts_with("//") {
                    found.push(format!("{name}: {line}"));
                }
            }
        }
        found.sort();
        let expected = [
            // The end of a quit that has been let go, beside work that still runs.
            "lib.rs: unsafe { libc::_exit(0) }",
            // Another program: what an assistant app starts to talk to PM.
            "main.rs: std::process::exit(pm_lib::run_mcp_shim());",
            // Called by `quit`, after the question at its top, and by `quit_now`, whose page has asked.
            "mods/suspend.rs: app.exit(0);",
            // Before there is a window: a dev build that would open the real data folder.
            "paths.rs: std::process::exit(code);",
            // The page never answered.
            "unsaved.rs: move || gone.exit(0),",
        ];
        assert_eq!(found, expected);
    }
}
