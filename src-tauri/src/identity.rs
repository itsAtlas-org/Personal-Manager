// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Is it you?", asked again while PM is open, before what somebody at an unlocked computer could do the
//! most harm with: taking data out (an export, a backup, files without encryption), letting another app read
//! PM, whose voice PM listens to, and loosening the app lock itself.
//!
//! [`confirm`] is the one way to ask. A command that does such a thing calls it before it does anything else,
//! so no page can go around it. It asks only while the app lock is on and works here ([`crate::applock`]):
//! who has none chose not to be asked. Once the person has shown that it's them, nothing asks again for
//! [`STANDS`], or a backup set up in four steps would ask four times. PM locking ends that.
//!
//! What PM does by itself (a backup on its schedule) was allowed when it was set up, and never asks.

// A phone has another lock, and needs little of this: `confirm` at its top.
#![cfg_attr(mobile, allow(dead_code, unused_imports))]

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::autolock::since_boot;
use crate::error::{Error, Result};
use crate::{applock, mods, settings, AppState};

/// For how long an answer stands.
const STANDS: Duration = Duration::from_secs(2 * 60);

/// What the person is about to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum What {
    /// Take data out of PM in an export.
    Export,
    /// Make a backup, or choose where backups go, when, and what opens them.
    Backup,
    /// Let another app on this computer read PM.
    ConnectApp,
    /// Turn the app lock off, or have PM lock itself less.
    LoosenLock,
    /// Give up encryption of the files, or let others open the vault.
    OpenVault,
    /// Teach PM another voice, or have it stop telling voices apart.
    Voice,
}

/// In [`AppState`].
#[derive(Default)]
pub struct Identity {
    /// [`since_boot`] when the person last showed that it's them, in milliseconds. 0 is never.
    shown: AtomicU64,
    /// One window at a time. Whoever waited for it looks again whether its answer is enough.
    asking: tokio::sync::Mutex<()>,
}

impl Identity {
    /// The system asked, and it's them.
    pub fn shown(&self) {
        self.shown.store(now(), Ordering::SeqCst);
    }

    /// PM locked.
    pub fn forget(&self) {
        self.shown.store(0, Ordering::SeqCst);
    }

    fn stands(&self) -> bool {
        stands(self.shown.load(Ordering::SeqCst), now())
    }
}

fn now() -> u64 {
    u64::try_from(since_boot().as_millis())
        .unwrap_or(u64::MAX)
        .max(1)
}

fn stands(shown: u64, now: u64) -> bool {
    shown != 0 && now.saturating_sub(shown) < STANDS.as_millis() as u64
}

/// Goes on only when it's the person, or when PM has no app lock that could ask. An `Err` is said as it is.
///
/// On a phone PM has a lock of another kind, and Android asks, each time (`phone/ask.rs`). No answer stands there.
#[cfg(mobile)]
pub async fn confirm(app: &AppHandle, _: What) -> Result<()> {
    crate::phone::ask::is_it_you(app).await
}

/// Goes on only when it's the person, or when PM has no app lock that could ask. An `Err` is said as it is.
#[cfg(not(mobile))]
pub async fn confirm(app: &AppHandle, what: What) -> Result<()> {
    let state = app.state::<AppState>();
    if !asks(app).await? {
        return Ok(());
    }
    let _one = state.identity.asking.lock().await;
    settings::refuse_while_locked(&state)?;
    if state.identity.stands() {
        return Ok(());
    }
    let window = app
        .get_webview_window(mods::MAIN_LABEL)
        .ok_or_else(|| Error::Other("PM has no window to ask in.".into()))?;
    let answer = applock::ask(&window, applock::Reason::Allow(what)).await;
    // The computer can lock while its window stands there.
    settings::refuse_while_locked(&state)?;
    match answer {
        Ok(true) => {
            state.identity.shown();
            state.autolock.input();
            Ok(())
        }
        Ok(false) => Err(Error::Other(
            "PM did nothing, because you didn't confirm that it's you.".into(),
        )),
        // Nobody could be asked. Whoever can't unlock PM can open it without, so the lock can go too, or it
        // would stand in the way for good.
        Err(_) if what == What::LoosenLock => Ok(()),
        Err(e) => Err(e),
    }
}

/// Whether the app lock is on and works here.
#[cfg(not(mobile))]
async fn asks(app: &AppHandle) -> Result<bool> {
    let app = app.clone();
    crate::blocking::spawn_blocking_result("app lock", move || {
        settings::app_lock_on(&app.state::<AppState>())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_stands_for_two_minutes_and_ends_when_pm_locks() {
        let at = 1_000_000;
        let min = 60 * 1000;
        assert!(stands(at, at));
        assert!(stands(at, at + 2 * min - 1));
        assert!(!stands(at, at + 2 * min));
        assert!(!stands(0, 1), "nobody was asked yet");

        let identity = Identity::default();
        assert!(!identity.stands());
        identity.shown();
        assert!(identity.stands());
        identity.forget();
        assert!(!identity.stands());
    }

    /// A command that loses its question would say nothing about it. A new one of these kinds belongs here.
    #[test]
    fn what_takes_data_out_or_lets_others_in_asks_first() {
        let asks = "identity::confirm(";
        let files: [(&str, &[&str]); 10] = [
            (
                include_str!("commands/export.rs"),
                &["export_all_data", "export_plaintext_markdown"],
            ),
            (include_str!("commands/people.rs"), &["export_people"]),
            (
                include_str!("commands/backups.rs"),
                &[
                    "create_local_backup",
                    "backup_now",
                    "backup_to_proton",
                    "backup_to_gdrive",
                    "backup_gdrive_connect",
                    "proton_connect",
                    "set_proton_cli_path",
                    "set_backup_passphrase",
                    "set_backup_schedule",
                    "set_backup_destinations",
                ],
            ),
            (
                include_str!("commands/backup_folder.rs"),
                &[
                    "choose_backup_folder",
                    "set_backup_folder_enabled",
                    "backup_to_folder",
                ],
            ),
            (
                include_str!("commands/vaults.rs"),
                &[
                    "create_shareable_vault",
                    "change_vault_passphrase",
                    "make_vault_private",
                    "set_files_encrypted",
                    "move_vault",
                    "link_vault_account",
                ],
            ),
            (
                include_str!("commands/own_voice.rs"),
                &[
                    "begin_learning_voice",
                    "set_only_my_voice",
                    "forget_my_voice",
                    "remove_own_voice",
                ],
            ),
            (
                include_str!("commands/linked.rs"),
                &["linked_shares_voice", "linked_voice_offered"],
            ),
            (include_str!("settings.rs"), &["set_app_lock"]),
            (include_str!("autolock.rs"), &["set_app_lock_rules"]),
            (
                include_str!("mods/mcp/commands.rs"),
                &["is_it_you", "mcp_set_on", "mcp_connect_app"],
            ),
        ];
        for (source, commands) in files {
            let source = source.replace("\r\n", "\n");
            for command in commands {
                let from = source
                    .find(&format!("async fn {command}("))
                    .unwrap_or_else(|| panic!("{command} is gone or can't wait for an answer"));
                let body = &source[from..];
                let body = &body[..body.find("\n}\n").unwrap_or(body.len())];
                assert!(
                    body.contains(asks) || body.contains("is_it_you(&webview).await?"),
                    "{command} doesn't ask whether it's the person"
                );
            }
        }
    }
}
