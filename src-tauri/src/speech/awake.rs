// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Keeps the computer from going to sleep by itself during a meeting, when nobody touches the keyboard for
//! an hour. The screen may still go dark, and closing the lid still does what it always does.

#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::process::{Child, Command, Stdio};

/// It may sleep again once this is dropped.
pub struct Awake {
    /// The system's own tool, which holds the request for as long as it runs.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    tool: Option<Child>,
    /// The request is the thread's, so it is given up on the same one.
    #[cfg(windows)]
    _here: std::marker::PhantomData<*const ()>,
}

/// Ask for it, on the thread that will drop it. A system that can't be asked sleeps when it always did.
pub fn keep() -> Awake {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        // Both end with the pipe, and so with PM, however PM ends.
        #[cfg(target_os = "linux")]
        let (tool, asks): (&str, &[&str]) = (
            "systemd-inhibit",
            &[
                "--what=idle",
                "--who=PM",
                "--why=Recording a meeting",
                "--mode=block",
                "cat",
            ],
        );
        #[cfg(target_os = "macos")]
        let (tool, asks): (&str, &[&str]) = ("/usr/bin/caffeinate", &["-i", "/bin/cat"]);
        let tool = Command::new(tool)
            .args(asks)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .inspect_err(|e| eprintln!("[speech] the computer may go to sleep by itself: {e}"))
            .ok();
        Awake { tool }
    }
    #[cfg(windows)]
    {
        use windows::Win32::System::Power::{
            SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
        };
        // SAFETY: it takes flags and changes nothing but this thread's own request.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
        Awake {
            _here: std::marker::PhantomData,
        }
    }
    // Android keeps the app that is on screen awake, or doesn't: PM can't ask for it here.
    #[cfg(mobile)]
    Awake {}
}

impl Drop for Awake {
    fn drop(&mut self) {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if let Some(tool) = &mut self.tool {
            drop(tool.stdin.take());
            let _ = tool.wait();
        }
        #[cfg(windows)]
        {
            use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS};
            // SAFETY: as above.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        }
    }
}
