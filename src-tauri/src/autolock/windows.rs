// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Hears Windows lock the session, sleep or turn the screen off, in the messages it sends the main window.
//! That window only hides when it is closed to the tray, so it is there for as long as PM is.

use std::sync::OnceLock;

use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Power::{RegisterPowerSettingNotification, POWERBROADCAST_SETTING};
use windows::Win32::System::RemoteDesktop::{
    WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
};
use windows::Win32::System::SystemServices::GUID_CONSOLE_DISPLAY_STATE;
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    DEVICE_NOTIFY_WINDOW_HANDLE, PBT_APMSUSPEND, PBT_POWERSETTINGCHANGE, WM_POWERBROADCAST,
    WM_WTSSESSION_CHANGE, WTS_CONSOLE_DISCONNECT, WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK,
};

use super::Says;

static TELL: OnceLock<Box<dyn Fn(Says) + Send + Sync>> = OnceLock::new();

/// Called on the thread that made the main window.
pub fn watch(
    app: &tauri::AppHandle,
    tell: impl Fn(Says) + Send + Sync + 'static,
) -> Result<(), String> {
    use tauri::Manager;
    let main = app.get_webview_window("main").ok_or("no main window")?;
    let hwnd = main.hwnd().map_err(|e| e.to_string())?;
    hook(HWND(hwnd.0), Box::new(tell))
}

fn hook(hwnd: HWND, tell: Box<dyn Fn(Says) + Send + Sync>) -> Result<(), String> {
    let _ = TELL.set(tell);
    // SAFETY: the main window's own handle, on the thread that made it. The function keeps to
    // SUBCLASSPROC's signature and lives as long as PM does. Number 2, beside the log-out's (`unsaved.rs`).
    if !unsafe { SetWindowSubclass(hwnd, Some(hear), 2, 0) }.as_bool() {
        return Err("the window couldn't be subclassed".into());
    }
    // SAFETY: the same window, which gets both for as long as it is there.
    unsafe {
        WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION).map_err(|e| e.to_string())?;
        RegisterPowerSettingNotification(
            HANDLE(hwnd.0),
            &GUID_CONSOLE_DISPLAY_STATE,
            DEVICE_NOTIFY_WINDOW_HANDLE,
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

unsafe extern "system" fn hear(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    // What the message means is a small number in all of them.
    let what = wparam.0 as u32;
    let says = match msg {
        WM_WTSSESSION_CHANGE => matches!(
            what,
            WTS_SESSION_LOCK | WTS_CONSOLE_DISCONNECT | WTS_REMOTE_DISCONNECT
        )
        .then_some(Says::Locks),
        WM_POWERBROADCAST if what == PBT_APMSUSPEND => Some(Says::Sleeps),
        WM_POWERBROADCAST if what == PBT_POWERSETTINGCHANGE => {
            // SAFETY: with this event Windows passes a POWERBROADCAST_SETTING that lives for the call.
            unsafe { screen_off(lparam) }.then_some(Says::Locks)
        }
        _ => None,
    };
    if let (Some(says), Some(tell)) = (says, TELL.get()) {
        tell(says);
    }
    // SAFETY: the arguments Windows called this with.
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

/// Whether the setting that changed is the screen, and it is off. Dimmed is still on.
///
/// # Safety
/// `lparam` is null or points at a `POWERBROADCAST_SETTING`.
unsafe fn screen_off(lparam: LPARAM) -> bool {
    const OFF: u8 = 0;
    // SAFETY: the caller's promise. The state is a DWORD, whose lowest byte comes first.
    let setting = unsafe { (lparam.0 as *const POWERBROADCAST_SETTING).as_ref() };
    setting.is_some_and(|s| {
        s.PowerSetting == GUID_CONSOLE_DISPLAY_STATE && s.DataLength >= 1 && s.Data[0] == OFF
    })
}
