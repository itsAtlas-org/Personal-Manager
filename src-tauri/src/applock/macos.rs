// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The app lock on a Mac, through Apple's LocalAuthentication: Touch ID where there is one, an Apple Watch
//! where the person allows it, and always the password they sign in to the Mac with. macOS draws the window
//! and PM only learns yes or no.

use std::ffi::{CStr, CString};
use std::sync::mpsc;

use block2::RcBlock;
use objc2::rc::{autoreleasepool, Allocated, Retained};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};

use super::Reason;
use crate::app_language::say;
use crate::error::{Error, Result};
use crate::identity::What;

#[link(name = "LocalAuthentication", kind = "framework")]
extern "C" {}

/// `LAPolicyDeviceOwnerAuthentication`: a finger, a watch or the password. The one for a finger alone would
/// keep out whoever's Mac has no reader, or is used with its lid closed.
const DEVICE_OWNER: isize = 2;

/// `LAError`: the person closed the window, or got it wrong too often.
const AUTHENTICATION_FAILED: isize = -1;
const USER_CANCEL: isize = -2;
/// macOS took the window away (the Mac was locked, another program came to the front).
const SYSTEM_CANCEL: isize = -4;
const APP_CANCEL: isize = -9;

fn context() -> Option<Retained<AnyObject>> {
    // SAFETY: `LAContext`'s plain initialiser, on an object that is ours.
    unsafe {
        let new: Allocated<AnyObject> = msg_send![class!(LAContext), alloc];
        msg_send![new, init]
    }
}

/// Whether the Mac can ask: it can't where its user has no password.
pub fn available() -> bool {
    autoreleasepool(|_| {
        let Some(context) = context() else {
            return false;
        };
        let no_error: *mut *mut AnyObject = std::ptr::null_mut();
        // SAFETY: a method of LAContext's that takes the policy and, if wanted, a place for an error.
        let can: Bool =
            unsafe { msg_send![&*context, canEvaluatePolicy: DEVICE_OWNER, error: no_error] };
        can.as_bool()
    })
}

/// Have the Mac ask, and wait for the answer: call it from a blocking thread. `Ok(false)` when the person
/// closed the window or got it wrong, `Err` when nobody could be asked.
pub fn verify(_window_handle: isize, reason: Reason) -> Result<bool> {
    // macOS puts "PM is trying to" before it.
    let what = match reason {
        Reason::Unlock => say("unlock itself"),
        Reason::RemoveData => say("remove its data"),
        Reason::Allow(What::Export) => say("export your data"),
        Reason::Allow(What::Backup) => say("change or make your backups"),
        Reason::Allow(What::ConnectApp) => say("let another app or device read it"),
        Reason::Allow(What::LoosenLock) => say("change its app lock"),
        Reason::Allow(What::OpenVault) => say("change who can open your data"),
        Reason::Allow(What::Voice) => say("change whose voice it listens to"),
        Reason::Allow(What::CleanUp) => say("clean up your data"),
    };
    let what = CString::new(what).map_err(|_| nobody("the question can't be written"))?;
    let (answer, answered) = mpsc::channel::<std::result::Result<(), (isize, String)>>();
    autoreleasepool(|_| {
        let context = context().ok_or_else(|| nobody("no LAContext"))?;
        let reply = RcBlock::new(move |yes: Bool, error: *mut AnyObject| {
            let said = if yes.as_bool() {
                Ok(())
            } else {
                // SAFETY: with a no comes an NSError that lives for this call, or null.
                Err(unsafe { read(error) })
            };
            let _ = answer.send(said);
        });
        // SAFETY: a method of LAContext's. It copies the text and the block, and calls the block once, on a
        // thread of its own. `context` is kept until then, by this function waiting below.
        unsafe {
            let text: *mut AnyObject = ns_string(&what);
            let _: () = msg_send![
                &*context,
                evaluatePolicy: DEVICE_OWNER,
                localizedReason: text,
                reply: &*reply
            ];
        }
        // The block holds the only other sender, so one that is dropped unasked ends the wait too.
        drop(reply);
        match answered.recv() {
            Ok(Ok(())) => Ok(true),
            Ok(Err((AUTHENTICATION_FAILED | USER_CANCEL | SYSTEM_CANCEL | APP_CANCEL, _))) => {
                Ok(false)
            }
            Ok(Err((_, why))) => Err(nobody(&why)),
            Err(_) => Err(nobody("macOS gave no answer")),
        }
    })
}

fn nobody(why: &str) -> Error {
    Error::Other(format!("Your Mac couldn't check that it's you: {why}"))
}

/// An autoreleased NSString with `s`'s text.
unsafe fn ns_string(s: &CStr) -> *mut AnyObject {
    // SAFETY: a C string of ours that NSString copies.
    unsafe { msg_send![class!(NSString), stringWithUTF8String: s.as_ptr()] }
}

/// An NSError's code and what it says.
///
/// # Safety
/// `error` is null or a live NSError.
unsafe fn read(error: *mut AnyObject) -> (isize, String) {
    // SAFETY: the caller's promise; the text is copied before anything can release it.
    unsafe {
        let Some(error) = error.as_ref() else {
            return (0, String::new());
        };
        let code: isize = msg_send![error, code];
        let text: *mut AnyObject = msg_send![error, localizedDescription];
        let Some(text) = text.as_ref() else {
            return (code, String::new());
        };
        let chars: *const std::ffi::c_char = msg_send![text, UTF8String];
        let said = if chars.is_null() {
            String::new()
        } else {
            CStr::from_ptr(chars).to_string_lossy().into_owned()
        };
        (code, said)
    }
}
