// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Optional biometric / OS app-lock — a **soft UI gate** (opt-in, off by default).
//!
//! This does **not** gate the database key. The encrypted store still unlocks at
//! launch (see `lib.rs` → `secrets::get_or_create_db_key` → `db::open`); this only
//! withholds the *window* until the OS verifies the user: Windows Hello, on a Mac Touch ID or
//! the password (`applock/macos.rs`), or on Linux the desktop's own password window, with a
//! fingerprint or a face where the system uses one (`applock/linux.rs`). While PM runs it locks
//! again by itself, see [`crate::autolock`].
//! It's a convenience lock against a walk-up, not a second crypto layer — the data
//! is already decrypted in memory by the time the lock screen shows. Hard key-gating
//! (withhold the DB key until verification succeeds) is documented as deferred to v4
//! in `docs/DECISIONS.md`.

use serde::Serialize;

#[cfg(not(target_os = "linux"))]
use crate::error::Error;
use crate::error::Result;
use crate::identity::What;

/// What the person is asked to show that it's them for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// To open PM, and to turn the lock on where that has to be proved first ([`PROVE_FIRST`]).
    Unlock,
    /// Before PM removes its data (`wipe::confirm_wipe_identity`).
    RemoveData,
    /// Before something that needs the person themselves while PM is open (`crate::identity`).
    Allow(What),
}

/// Why this computer can't verify anybody, where PM can say more than that.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
// Only the Linux backend tells them apart.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub enum WhyNot {
    /// The system doesn't know PM's question yet: an AppImage or a development build, which no
    /// package manager installed. [`set_up`] tells it.
    NeedsSetup,
    /// No service that could ask anybody.
    NoService,
    /// The system would say yes without asking, so a lock would open for anybody.
    AlwaysYes,
    /// The system's rules say no without asking, so a lock would never open.
    AlwaysNo,
}

/// What the system would take besides the password, for Settings to say.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct Methods {
    pub fingerprint: Fingerprint,
    /// The system looks at a face too (Howdy).
    pub face: bool,
}

/// How far a fingerprint is from opening PM.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub enum Fingerprint {
    /// No reader, or none the system knows.
    NoReader,
    /// A reader, and no finger of this person's.
    NoFinger,
    /// A finger is there, and the system doesn't use it for a question like PM's.
    NotUsed,
    Ready,
}

/// Pure policy: should the UI be locked right now? Locked iff the feature is enabled,
/// this OS can actually run a verification, *and* the user hasn't verified yet this
/// session. Availability is part of the decision because the enabled flag is a settings
/// row that travels inside a `.pmbackup`: a backup made on Windows with the lock on and
/// restored where nothing can verify must open normally (the preference stays stored and re-arms
/// on a capable machine), not sit behind a prompt that can never succeed. Kept separate
/// from the OS call so the decision is unit-testable without a real biometric prompt.
pub fn should_lock(enabled: bool, available: bool, verified_this_session: bool) -> bool {
    enabled && available && !verified_this_session
}

// --- Windows: Windows Hello via UserConsentVerifier ---------------------------------

#[cfg(target_os = "windows")]
mod platform {
    use super::{Error, Reason, Result};
    use crate::app_language::say;

    /// Run `f` on a fresh thread initialised into the COM **multi-threaded** apartment.
    ///
    /// The blocking `IAsyncOperation::get()` waits on a Win32 event with no message
    /// pump; on the STA UI thread that would deadlock (the completion can't be
    /// delivered to a blocked STA). An MTA worker thread delivers the completion to a
    /// pool thread, which signals the event — no pump needed. COM init is balanced with
    /// `CoUninitialize` on every return path via the guard.
    fn on_mta_thread<F, T>(f: F) -> Result<T>
    where
        F: FnOnce() -> Result<T> + Send,
        T: Send,
    {
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

        std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    // SAFETY: balanced CoInitialize/CoUninitialize on this thread only.
                    unsafe {
                        let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                        if hr.is_err() {
                            return Err(Error::Other(format!(
                                "failed to initialise COM for biometric verification ({hr:?})"
                            )));
                        }
                    }
                    struct ComGuard;
                    impl Drop for ComGuard {
                        fn drop(&mut self) {
                            // SAFETY: matched with the CoInitializeEx above on this thread.
                            unsafe { CoUninitialize() };
                        }
                    }
                    let _com = ComGuard;
                    f()
                })
                .join()
                .map_err(|_| Error::Other("biometric verification thread panicked".into()))?
        })
    }

    /// True when the OS can perform a user-presence check (a Windows Hello PIN or
    /// biometric is enrolled). Gates the Settings toggle so the lock can't be enabled
    /// on a device that could never satisfy it (which would strand the user behind it).
    pub fn available() -> bool {
        use windows::Security::Credentials::UI::{
            UserConsentVerifier, UserConsentVerifierAvailability,
        };
        on_mta_thread(|| {
            let availability = UserConsentVerifier::CheckAvailabilityAsync()
                .map_err(win_err)?
                .get()
                .map_err(win_err)?;
            Ok(availability == UserConsentVerifierAvailability::Available)
        })
        .unwrap_or(false)
    }

    /// Prompt Windows Hello, parented to the given window. `Ok(true)` only on a
    /// successful verification; `Ok(false)` when the user cancels/fails; `Err` when the
    /// verifier can't run at all (so the UI can offer an escape rather than trap the
    /// user — the lock guards the window, not the already-decrypted data).
    pub fn verify(window_handle: isize, reason: Reason) -> Result<bool> {
        use windows::core::{factory, HSTRING};
        use windows::Security::Credentials::UI::{
            UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
        };
        use windows::Win32::Foundation::HWND;
        use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
        use windows_future::IAsyncOperation;

        let message = match reason {
            Reason::Unlock => say("Unlock PM"),
            Reason::RemoveData => say("Confirm you want to remove PM data"),
            Reason::Allow(_) => say("Confirm that it's you"),
        };
        on_mta_thread(move || {
            // Availability first, so an unenrolled device gives a clear error instead of
            // a confusing async failure mid-prompt.
            let availability = UserConsentVerifier::CheckAvailabilityAsync()
                .map_err(win_err)?
                .get()
                .map_err(win_err)?;
            if availability != UserConsentVerifierAvailability::Available {
                return Err(Error::Other(format!(
                    "Windows Hello is unavailable on this device ({availability:?})"
                )));
            }

            // Desktop (Win32) apps must use the interop variant that takes an HWND;
            // the windowless `RequestVerificationAsync` only works for UWP.
            let interop =
                factory::<UserConsentVerifier, IUserConsentVerifierInterop>().map_err(win_err)?;
            // SAFETY: `window_handle` is the live main-window HWND captured on the UI
            // thread; the interop call only reads it to parent the system dialog.
            let operation: IAsyncOperation<UserConsentVerificationResult> = unsafe {
                interop
                    .RequestVerificationForWindowAsync(
                        HWND(window_handle as *mut core::ffi::c_void),
                        &HSTRING::from(message.as_str()),
                    )
                    .map_err(win_err)?
            };
            let result = operation.get().map_err(win_err)?;
            Ok(result == UserConsentVerificationResult::Verified)
        })
    }

    fn win_err(e: windows::core::Error) -> Error {
        Error::Other(format!("biometric verification failed: {e}"))
    }
}

// --- Linux: polkit, the desktop's own password window -------------------------------

#[cfg(target_os = "linux")]
#[path = "applock/linux.rs"]
mod platform;

// --- macOS: Touch ID or the password, through LocalAuthentication --------------------

#[cfg(target_os = "macos")]
#[path = "applock/macos.rs"]
mod platform;

// --- A phone: PM there has a lock of its own, in its page and in Kotlin (`phone/`) -------

#[cfg(mobile)]
mod platform {
    use super::{Error, Reason, Result};

    pub fn available() -> bool {
        false
    }

    pub fn verify(_window_handle: isize, _reason: Reason) -> Result<bool> {
        Err(Error::Other("PM can't ask who you are here.".into()))
    }
}

pub use platform::{available, verify};
#[cfg(target_os = "linux")]
pub use platform::{methods, set_up, why_not};

/// Turning the lock on needs a successful check first. On Linux nobody can say beforehand whether the
/// desktop has a window to ask in, and a Mac's answer is as new to PM, so the lock is only turned on once it
/// has opened for this person.
pub const PROVE_FIRST: bool = cfg!(any(target_os = "linux", target_os = "macos"));

/// Why this computer can't verify anybody, or `None` when it can, or when PM can't say more.
#[cfg(not(target_os = "linux"))]
pub fn why_not() -> Option<WhyNot> {
    None
}

/// What the system would take besides the password. `None` where the system says that itself.
#[cfg(not(target_os = "linux"))]
pub fn methods() -> Option<Methods> {
    None
}

/// Have the system know PM's question ([`WhyNot::NeedsSetup`]), with an administrator's yes. `false` when
/// they didn't give it.
#[cfg(not(target_os = "linux"))]
pub fn set_up() -> Result<bool> {
    Err(Error::Other(
        "There is nothing to set up for the app lock on this system.".into(),
    ))
}

/// Have the system ask the person, in front of `window`. `Ok(false)` when they closed its window or it wasn't
/// them, `Err` when nobody could be asked.
pub async fn ask(window: &tauri::WebviewWindow, reason: Reason) -> Result<bool> {
    // Read here: the handle is `!Send`. The wait for the person is on a thread of its own.
    #[cfg(target_os = "windows")]
    let raw_handle = window
        .hwnd()
        .map_err(|e| Error::Other(format!("no window handle for verification: {e}")))?
        .0 as isize;
    #[cfg(not(target_os = "windows"))]
    let raw_handle = {
        let _ = window;
        0isize
    };
    crate::blocking::spawn_blocking_result("verification", move || verify(raw_handle, reason)).await
}

/// Set once the OS has said it can verify, and never cleared.
static EVER_AVAILABLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// [`available`], asked once while it keeps answering yes. For the mod dispatcher's lock check,
/// which runs on every mod call and event: Windows' probe spawns a COM thread and waits on a WinRT
/// round trip, and a probe that fails transiently reads as "can't verify", which would read as
/// "not locked". Once the OS has said it can verify, a later failure of the probe can't open the
/// lock. Linux' probe costs a few file lookups while PM's question isn't installed, and a call to the
/// system bus once it is.
pub fn available_remembered() -> bool {
    remember(&EVER_AVAILABLE, available)
}

/// `probe`'s answer, unless `seen` already holds a yes (then `probe` is not asked); a yes is kept.
fn remember(seen: &std::sync::atomic::AtomicBool, probe: impl FnOnce() -> bool) -> bool {
    use std::sync::atomic::Ordering::Relaxed;
    if seen.load(Relaxed) {
        return true;
    }
    let yes = probe();
    if yes {
        seen.store(true, Relaxed);
    }
    yes
}

#[cfg(test)]
mod tests {
    use super::{remember, should_lock};
    use std::sync::atomic::AtomicBool;

    #[test]
    fn a_yes_from_the_os_is_kept_and_a_no_is_asked_again() {
        let seen = AtomicBool::new(false);
        // A no is not remembered: the probe is asked every time.
        assert!(!remember(&seen, || false));
        assert!(remember(&seen, || true));
        // After a yes the probe isn't asked, so a transient failure can't read as "can't verify".
        assert!(remember(&seen, || panic!("asked again after a yes")));
    }

    #[test]
    fn locks_only_when_enabled_available_and_unverified() {
        assert!(
            should_lock(true, true, false),
            "enabled + available + unverified → locked"
        );
        assert!(
            !should_lock(true, true, true),
            "verified this session → unlocked"
        );
        assert!(
            !should_lock(true, false, false),
            "enabled but this OS can't verify (e.g. a Windows backup restored on \
             macOS) → never locked"
        );
        assert!(!should_lock(false, true, false), "disabled → never locked");
        assert!(!should_lock(false, false, false), "disabled → never locked");
        assert!(!should_lock(false, true, true), "disabled → never locked");
    }
}
