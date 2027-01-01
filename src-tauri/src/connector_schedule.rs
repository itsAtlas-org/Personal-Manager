// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own turn at the connectors, the calendars and Google Health: soon after a vault is opened, then every fifteen
//! minutes for as long as PM runs, or every hour while power is being saved ([`crate::power_saving`]). Mail and contacts have schedules of their own ([`crate::mail`],
//! [`crate::contacts_sync`]), and the folder watcher needs none; this one is for the rest.
//!
//! It used to be a timer in the page. A window that is closed to the tray is a hidden page, whose
//! timers belong to the system's web view to slow down or stop, so what the briefing and the chats were
//! told could be as old as the moment the window was closed. Nothing here asks whether a window is there.
//!
//! **Why it asks instead of being told.** Google Drive's `changes.watch` and Microsoft Graph's subscriptions
//! deliver to a web server that anybody can reach. A desktop app has none. Asking is cheap for nearly all of
//! it: a whole My Drive, a shared drive and a whole OneDrive are asked what changed since the last time,
//! and an answer with nothing in it is one request.

use std::future::Future;
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use tauri::{AppHandle, Manager};

use crate::connector_sync::StartedBy;
use crate::power_saving;
use crate::{cloud_sync, commands, file_reading, localfolder, settings, AppState};

/// One rhythm for the files and the calendars. While PM is on screen, a Google or iCloud calendar is also
/// asked every few moments whether it changed (`calendarPoll.ts`).
const EVERY: TimeDelta = TimeDelta::minutes(15);
/// Drive's "Shared with me" has no list of changes: each look walks all of it. So it is looked at less often.
const SHARED_WITH_ME_EVERY: TimeDelta = TimeDelta::minutes(60);
/// How long to wait now, where it is `every` otherwise.
fn now_every(every: TimeDelta) -> TimeDelta {
    every
        .to_std()
        .ok()
        .and_then(|every| TimeDelta::from_std(power_saving::between_looks(every)).ok())
        .unwrap_or(every)
}

/// How often PM looks whether something is due. Until something is, that is a comparison of two times.
const TICK: Duration = Duration::from_secs(5);

/// When something was last done, and in which vault.
#[derive(Clone, Copy, Debug, Default)]
struct Last(Option<(u64, DateTime<Utc>)>);

impl Last {
    /// Whether it is time again. Always for a vault that was just opened: opening PM brings everything up to
    /// date. The clock on the wall counts, since the others stand still while the computer sleeps; one that
    /// was put back makes it due rather than keeping it waiting.
    fn due(self, epoch: u64, now: DateTime<Utc>, every: TimeDelta) -> bool {
        match self.0 {
            Some((then, at)) if then == epoch => {
                let since = now - at;
                since >= every || since < TimeDelta::zero()
            }
            _ => true,
        }
    }
}

/// Whether a vault is open that PM may work in: not during the first set-up, where somebody is still choosing
/// what PM reads.
fn may_run(app: &AppHandle) -> bool {
    app.state::<AppState>().conn().is_ok() && settings::is_set_up(app)
}

/// Do `work` whenever it is due. It says whether it could: what it couldn't stays due. The time counts from
/// its end, so one that takes long isn't followed by itself.
async fn keep_doing<F>(app: AppHandle, mut work: impl FnMut(AppHandle, u64) -> F)
where
    F: Future<Output = bool> + Send + 'static,
{
    let mut last = Last::default();
    loop {
        tokio::time::sleep(TICK).await;
        let epoch = app.state::<AppState>().store_epoch();
        if !last.due(epoch, Utc::now(), now_every(EVERY)) || !may_run(&app) {
            continue;
        }
        // A task of its own: one that panics ends itself and not the schedule.
        let done = tauri::async_runtime::spawn(work(app.clone(), epoch)).await;
        if done.unwrap_or(true) {
            last = Last(Some((epoch, Utc::now())));
        }
    }
}

/// Drive, then OneDrive, then the folders on this computer: they share one store and one engine, so side by
/// side they would only wait for each other. What fails is said in Connectors, by the account it is about.
/// `asked_by` is who wants the files read again that aren't as the choices want them.
pub(crate) async fn read_files(app: AppHandle, shared_with_me: bool, asked_by: StartedBy) -> bool {
    let state = app.state::<AppState>();
    if state.index_free_soon().await.is_err() {
        return false;
    }
    if let Err(e) = file_reading::look_for_pictures(&state) {
        eprintln!("file-reading: the scans and photos weren't looked for ({e})");
    }
    let _ = cloud_sync::drive_sync_core(&app, None, shared_with_me, StartedBy::Pm).await;
    let _ = cloud_sync::onedrive_sync_core(&app, None, StartedBy::Pm).await;
    let _ = localfolder::local_sync_core(&app, None, StartedBy::Pm).await;
    // By itself, so that the next look isn't held up by it: the first time it is every connected file.
    tauri::async_runtime::spawn(async move { file_reading::read_again(&app, asked_by).await });
    true
}

pub fn spawn_scheduler(app: AppHandle) {
    let health = app.clone();
    let shared = std::sync::Arc::new(std::sync::Mutex::new(Last::default()));
    tauri::async_runtime::spawn(keep_doing(app.clone(), move |app, epoch| {
        let shared = shared.clone();
        async move {
            let last = shared.lock().map(|last| *last).unwrap_or_default();
            let with_shared = last.due(epoch, Utc::now(), now_every(SHARED_WITH_ME_EVERY));
            let done = read_files(app, with_shared, StartedBy::Pm).await;
            if done && with_shared {
                if let Ok(mut last) = shared.lock() {
                    *last = Last(Some((epoch, Utc::now())));
                }
            }
            done
        }
    }));
    tauri::async_runtime::spawn(keep_doing(app, |app, _| async move {
        // A calendar that can't be reached is said in the calendar's header.
        let _ = commands::sync_calendar(app, None).await;
        true
    }));
    tauri::async_runtime::spawn(keep_doing(health, |app, _| async move {
        // An account that can't be read says so in Connectors.
        crate::health::reading::read(&app, None).await;
        true
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minute: i64) -> DateTime<Utc> {
        "2026-12-30T08:00:00Z".parse::<DateTime<Utc>>().unwrap() + TimeDelta::minutes(minute)
    }

    #[test]
    fn a_vault_that_was_just_opened_is_brought_up_to_date() {
        assert!(Last::default().due(1, at(0), EVERY));
        let last = Last(Some((1, at(0))));
        assert!(!last.due(1, at(1), EVERY));
        assert!(
            last.due(2, at(1), EVERY),
            "another vault, or the same one again"
        );
    }

    #[test]
    fn it_is_due_again_after_its_time() {
        let last = Last(Some((1, at(0))));
        assert!(!last.due(1, at(14), EVERY) && last.due(1, at(15), EVERY));
        // Shared with me sits out the looks in between.
        assert!(!last.due(1, at(45), SHARED_WITH_ME_EVERY));
        assert!(last.due(1, at(60), SHARED_WITH_ME_EVERY));
        // The computer slept, or its clock was put back.
        assert!(last.due(1, at(600), EVERY) && last.due(1, at(-1), EVERY));
    }
}
