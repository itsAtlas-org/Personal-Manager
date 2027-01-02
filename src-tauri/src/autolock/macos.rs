// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Hears the Mac lock, sleep, turn its screen off or change to another person, by AppKit's notifications.
//! That the screen was locked has no documented one: `com.apple.screenIsLocked` is what macOS has sent for
//! many versions, and the others here don't depend on it.

use std::ffi::CStr;
use std::ptr::NonNull;

use block2::RcBlock;
use objc2::rc::autoreleasepool;
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};

/// From the shared workspace.
const WORKSPACE: [&CStr; 3] = [
    c"NSWorkspaceWillSleepNotification",
    c"NSWorkspaceScreensDidSleepNotification",
    c"NSWorkspaceSessionDidResignActiveNotification",
];
/// From the other programs of this person's session.
const LOCKED: &CStr = c"com.apple.screenIsLocked";

pub fn watch(
    _app: &tauri::AppHandle,
    tell: impl Fn() + Send + Sync + 'static,
) -> Result<(), String> {
    observe(tell).map_err(str::to_owned)
}

fn observe(tell: impl Fn() + Send + Sync + 'static) -> Result<(), &'static str> {
    let heard = RcBlock::new(move |_note: NonNull<AnyObject>| tell());
    autoreleasepool(|_| {
        // SAFETY: AppKit's shared objects, which live as long as PM. Both centres copy the block, and call it
        // with a notification it doesn't keep. Without a queue it runs on the thread that posts, for which the
        // block is fit: what it holds is Send and Sync. The observers they return are kept by the centres
        // until they are removed, which PM never does.
        unsafe {
            let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
            let of_workspace: *mut AnyObject = msg_send![workspace, notificationCenter];
            let of_others: *mut AnyObject =
                msg_send![class!(NSDistributedNotificationCenter), defaultCenter];
            if of_workspace.is_null() || of_others.is_null() {
                return Err("no notification centre");
            }
            let names = WORKSPACE
                .map(|name| (of_workspace, name))
                .into_iter()
                .chain([(of_others, LOCKED)]);
            for (centre, name) in names {
                let name: *mut AnyObject =
                    msg_send![class!(NSString), stringWithUTF8String: name.as_ptr()];
                let any: *mut AnyObject = std::ptr::null_mut();
                let _: *mut AnyObject = msg_send![
                    centre,
                    addObserverForName: name,
                    object: any,
                    queue: any,
                    usingBlock: &*heard
                ];
            }
        }
        Ok(())
    })
}
