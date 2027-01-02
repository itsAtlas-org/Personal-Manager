// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Automatic (scheduled) encrypted backups — the last layer of the backup feature. A background
//! scheduler (modelled on [`crate::chat_summary::spawn_summary_scheduler`]) runs a backup when one
//! is *due* per the user's cadence, fanning the one archive out to every **enabled + ready**
//! destination (Proton Drive, Google Drive, a folder of the person's own), then trims each to the
//! keep-last-N setting.
//!
//! The folder can be on a drive that is only connected now and then, so it also **catches up**: when it
//! missed a backup that another destination got, it has one of its own as soon as it is back
//! ([`due_now`]). That one leaves the shared clock alone, so the other two go on as they would have. Nor does
//! the folder cost them a turn: when a backup that was due reached it and neither cloud, they are tried again
//! at the next tick, as they would be without a folder, and the folder isn't.
//!
//! Everything here is gated so it never surprises the user or fights foreground work:
//! it runs only when the vault is **unlocked**, the user is **idle**, no **sync** is active, no
//! backup/restore is already **busy**, a backup is **due**, the user has **opted in** by storing a
//! backup passphrase (unattended runs can't prompt — see [`crate::secrets::set_backup_passphrase`]),
//! and at least one destination is **enabled + ready** (Proton installed + connected, a Google
//! account with the `drive.file` grant, or a folder that is there and can be written to). Any gate failing
//! just skips this pass; the next tick tries again, and the folder an hour after a try that failed.
//!
//! The two schedule knobs live in the encrypted `settings` table (non-secret): the cadence and
//! the retention count. Which folder it is, whether it is ticked and when a backup last reached it is this
//! computer's own (`folder_choice`). `last_backup_at` is stamped after each success so `backup_due` is honest
//! across restarts. The passphrase is the only secret, and only in the OS keychain.

use std::sync::atomic::Ordering;
use std::time::Duration;

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use tauri::{AppHandle, Emitter, Manager};

use crate::backup::destination::BackupDestination;
use crate::backup::missed::{self, Missed, Moment, OfFolder, Why};
use crate::backup::{folder, folder_choice};
use crate::{db, power_saving, secrets, AppState};

/// Cadence setting key (`off` | `daily` | `weekly` | `monthly`).
pub const BACKUP_FREQUENCY_KEY: &str = "backup_frequency";
/// Keep-last-N retention setting key (a positive integer, as text).
pub const BACKUP_RETENTION_KEY: &str = "backup_retention_n";
/// When the last successful (manual or scheduled) backup completed (RFC3339). Shared across
/// destinations — it records "the last time at least one destination succeeded" (the cadence clock), but for a
/// run that [`Clock`] doesn't let move it.
pub const LAST_BACKUP_AT_KEY: &str = "last_backup_at";

/// When a backup was last saved as a file by hand. Only the safety check goes by it: where that file went,
/// and whether it is still there, nobody knows, so no automatic backup waits because of it.
pub const SAVED_BACKUP_AT_KEY: &str = "last_backup_saved_at";

/// The PER-DESTINATION last-success stamp key (F-22). The shared [`LAST_BACKUP_AT_KEY`] advances when
/// *any* destination succeeds, which masks a second destination that persistently fails — so each also
/// records its own last success under `last_backup_at:<kind>` (see [`BackupDestination::kind`]). Reading
/// these back lets Settings surface a destination that has gone silently stale. Only the two clouds have one:
/// the folder's stands beside it (`folder_choice`).
pub fn last_backup_at_key(kind: &str) -> String {
    format!("{LAST_BACKUP_AT_KEY}:{kind}")
}

/// Default archives to keep if the user never set a number.
pub const DEFAULT_RETENTION_N: u32 = 5;

/// Per-destination enable flags for scheduled runs (`"true"`/`"false"`). Proton defaults ON (absent
/// ⇒ true) so existing scheduled behavior is unchanged on upgrade; Google Drive is opt-in (absent ⇒
/// false). `BACKUP_GDRIVE_ACCOUNT_KEY` holds the email of the Google account chosen for backup.
pub const BACKUP_PROTON_ENABLED_KEY: &str = "backup_proton_enabled";
pub const BACKUP_GDRIVE_ENABLED_KEY: &str = "backup_gdrive_enabled";
pub const BACKUP_GDRIVE_ACCOUNT_KEY: &str = "backup_gdrive_account";

/// Read a boolean setting: `"true"` → true, any other present value → false, absent (or a read
/// error) → `default`.
///
/// The second reader of the `"true"`/`"false"` encoding [`db::set_bool`] writes, and it is NOT
/// equivalent to that encoding's documented reader [`db::get_bool`]: on a present-but-non-canonical
/// value `get_bool` returns `default` while this returns false, and this swallows a DB read error
/// into `default` where `get_bool` propagates it. That matters most for
/// [`BACKUP_PROTON_ENABLED_KEY`], whose default is `true` — a corrupt value reads "Proton backups
/// off" here and "on" there. Unreachable today (every writer of these keys goes through
/// `db::set_bool`, so only a canonical literal can be stored), so the divergence is latent, and
/// collapsing the two readers is a semantics decision rather than a cleanup — deliberately left
/// alone here.
pub fn setting_bool(conn: &rusqlite::Connection, key: &str, default: bool) -> bool {
    match db::get_setting(conn, key) {
        Ok(Some(v)) => v == "true",
        _ => default,
    }
}

/// Disable the Google-Drive backup destination and forget its account (F-38). Called when the shared
/// Google client is torn down ([`crate::commands::clear_google_client`]): otherwise the schedule keeps
/// `gdrive_enabled` pointed at a now-tokenless account and every scheduled run fails on it. Additive to
/// the existing disconnect path; leaves Proton untouched.
pub fn clear_gdrive_destination(conn: &rusqlite::Connection) -> crate::error::Result<()> {
    db::set_bool(conn, BACKUP_GDRIVE_ENABLED_KEY, false)?;
    db::set_setting(conn, BACKUP_GDRIVE_ACCOUNT_KEY, "")?;
    Ok(())
}

/// The Google account backups go to, exactly as stored, or `None` when there is none ("" means
/// none). Set whether or not Drive backups are switched on: the account's grant, and the archives it
/// made, exist either way.
pub fn gdrive_account(conn: &rusqlite::Connection) -> crate::error::Result<Option<String>> {
    Ok(db::get_setting(conn, BACKUP_GDRIVE_ACCOUNT_KEY)?
        .map(|a| a.trim().to_string())
        .filter(|a| !a.is_empty()))
}

/// Launch catch-up: wait up to `LAUNCH_WAIT_TICKS × LAUNCH_WAIT_SECS` (~5 min) for the vault to
/// unlock, then run one due-check.
const LAUNCH_WAIT_TICKS: u32 = 60;
const LAUNCH_WAIT_SECS: u64 = 5;
/// Idle backstop: check every `TICK_SECS`, and only back up once the user has been idle past
/// `IDLE_THRESHOLD_SECS` — packing + uploading shouldn't compete with active use.
const TICK_SECS: u64 = 300;
const IDLE_THRESHOLD_SECS: u64 = 300;

/// How often the vault is backed up automatically. Serialized to/from the `off|daily|weekly|
/// monthly` setting; an unknown value degrades to `Off` (safe default — no automation).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Frequency {
    Off,
    Daily,
    Weekly,
    Monthly,
}

impl Frequency {
    pub fn from_setting(s: &str) -> Self {
        match s {
            "daily" => Self::Daily,
            "weekly" => Self::Weekly,
            "monthly" => Self::Monthly,
            _ => Self::Off,
        }
    }

    pub fn as_setting(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Daily => "daily",
            Self::Weekly => "weekly",
            Self::Monthly => "monthly",
        }
    }

    /// The minimum time between backups, or `None` for `Off`. `Monthly` is a flat 30 days (a
    /// backup cadence doesn't need calendar-month precision).
    fn interval(self) -> Option<ChronoDuration> {
        match self {
            Self::Off => None,
            Self::Daily => Some(ChronoDuration::days(1)),
            Self::Weekly => Some(ChronoDuration::days(7)),
            Self::Monthly => Some(ChronoDuration::days(30)),
        }
    }
}

/// Whether a backup is due now: `Off` never; otherwise due if there's no prior backup, or the
/// cadence interval has elapsed since the last one. Pure, so the cadence logic is unit-tested
/// without a clock or a vault.
pub fn backup_due(last_at: Option<DateTime<Utc>>, freq: Frequency, now: DateTime<Utc>) -> bool {
    let Some(interval) = freq.interval() else {
        return false;
    };
    match last_at {
        None => true,
        Some(last) => now.signed_duration_since(last) >= interval,
    }
}

/// The folder's own part in what is due, when it is ticked.
#[derive(Debug, Clone, Copy)]
pub struct FolderClock {
    /// When a backup last reached it.
    pub last_at: Option<DateTime<Utc>>,
    /// A try came to nothing less than an hour ago (`folder::Tries`).
    pub held_off: bool,
}

/// Which places a backup is due for now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Due {
    Nothing,
    /// Every ticked one, whenever each had its last: one archive for all of them.
    All,
    /// The folder has had the backup that is due and the clouds haven't, so they are tried again without it.
    CloudsAlone,
    /// The folder missed a backup that another place got, so this one is for it alone.
    FolderAlone,
}

/// Whether a run that reached something moves the shared clock ([`LAST_BACKUP_AT_KEY`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Clock {
    Moves,
    /// It does if it reached a cloud. One is ticked, and stays due for as long as only the folder got it.
    MovesWithACloud,
    /// It was for the folder alone, to catch up: the others are due when they would have been.
    Stays,
}

impl Clock {
    /// For a backup by hand to one place ([`BackupDestination::kind`]). To the folder it goes by the rule of
    /// the automatic ones: PM would otherwise stop trying the clouds, which haven't got it.
    pub fn by_hand(kind: &str, conn: &rusqlite::Connection) -> Self {
        let a_cloud_is_ticked = setting_bool(conn, BACKUP_PROTON_ENABLED_KEY, true)
            || setting_bool(conn, BACKUP_GDRIVE_ENABLED_KEY, false);
        match kind == "folder" && a_cloud_is_ticked {
            true => Self::MovesWithACloud,
            false => Self::Moves,
        }
    }

    /// Whether it moves after a run that reached these places ([`BackupDestination::kind`]), if any.
    pub fn moves(self, reached: &[&str]) -> bool {
        match self {
            Self::Moves => true,
            Self::MovesWithACloud => reached.iter().any(|kind| *kind != "folder"),
            Self::Stays => false,
        }
    }
}

/// What is due, before anyone looks which places are there. Pure. `last_at` is the shared clock, which the
/// two clouds go by and nothing else; `clouds` says whether one of them is ticked.
pub fn due_now(
    freq: Frequency,
    last_at: Option<DateTime<Utc>>,
    clouds: bool,
    folder: Option<FolderClock>,
    now: DateTime<Utc>,
) -> Due {
    if backup_due(last_at, freq, now) {
        // Its last one is from after this one came due. An older one that is still fresh doesn't count: then
        // all of them get this one together, and stay together.
        let has_it = folder
            .and_then(|folder| folder.last_at)
            .filter(|at| !backup_due(Some(*at), freq, now))
            .is_some_and(|at| backup_due(last_at, freq, at));
        return match (has_it, clouds) {
            (false, _) => Due::All,
            (true, true) => Due::CloudsAlone,
            (true, false) => Due::Nothing,
        };
    }
    match folder {
        Some(folder) if !folder.held_off && backup_due(folder.last_at, freq, now) => {
            Due::FolderAlone
        }
        _ => Due::Nothing,
    }
}

/// The vault session is open (so we can read the DB / snapshot). Cheap.
fn unlocked(app: &AppHandle) -> bool {
    app.state::<AppState>().conn().is_ok()
}

/// Whether all "run a backup now" gates are met: vault open, user idle past `threshold`, no sync or Rebuild
/// running, and nothing already backing up, restoring or exporting. Shared by BOTH the launch catch-up and the
/// idle loop, so an overdue backup never packs + uploads while a sync is active or the user is
/// mid-task. (`backup_busy` is also re-checked by the `BusyGuard` inside `run_backup`.)
fn ready_to_backup(app: &AppHandle, threshold: Duration) -> bool {
    let state = app.state::<AppState>();
    // First, because a change to the vault holds the store until it is over. Its backup would be refused
    // (`AppState::mark_vault`), also between two changes in a row; the next tick asks again.
    if state.mark_vault().is_err() {
        return false;
    }
    // Refused as well, once the vault has been copied for nothing (`Copying::pin_with`).
    if state.is_rebuilding() {
        return false;
    }
    // Bind `open` first: `state.conn()` returns a guard borrowing the block-local `state`.
    let open = state.conn().is_ok();
    open && state.idle_for() >= threshold
        && !state.sync_active()
        && !state.backup_busy.load(Ordering::SeqCst)
}

/// Launch catch-up + idle backstop scheduler. Spawned once from `setup`; mirrors the summary
/// scheduler's shape. Fully detached — a scheduled backup reuses the same detached progress
/// events as a manual one, so the Backup tab shows it if the user happens to be looking.
pub fn spawn_backup_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let threshold = Duration::from_secs(IDLE_THRESHOLD_SECS);

        // Launch catch-up: bounded wait for the vault to unlock, then a *gated* due-check — an
        // overdue backup fires soon after launch, but never while a sync runs or the user is
        // mid-task (the same gate the idle backstop uses, since a backup is expensive).
        for _ in 0..LAUNCH_WAIT_TICKS {
            if unlocked(&app) {
                break;
            }
            tokio::time::sleep(Duration::from_secs(LAUNCH_WAIT_SECS)).await;
        }
        if ready_to_backup(&app, threshold) {
            maybe_run_scheduled_backup(&app).await;
        }

        // Idle backstop.
        loop {
            tokio::time::sleep(Duration::from_secs(TICK_SECS)).await;
            if ready_to_backup(&app, threshold) {
                maybe_run_scheduled_backup(&app).await;
            }
        }
    });
}

/// One scheduled-backup attempt. Reads the schedule config under the lock (then drops it before
/// any `.await`/subprocess — repo rule #4), bails on any unmet precondition, runs the shared
/// backup routine, and on success stamps `last_backup_at` and applies retention. Best-effort:
/// failures are logged, and because `last_backup_at` is only stamped on success, a failed pass
/// stays due and retries next tick (bounded by `TICK_SECS`, so no hammering).
async fn maybe_run_scheduled_backup(app: &AppHandle) {
    // 1) Read cadence + retention + last-run under the DB lock, then release it. And whose they are:
    //    another vault can be open by the time a later step looks, and none of this is about that one.
    let (vault_id, freq, retention_n, last_at, proton_ticked, gdrive_ticked) = {
        let state = app.state::<AppState>();
        let Ok(conn) = state.conn() else {
            return; // vault not open
        };
        let Some(vault_id) = state.active_vault_id() else {
            return;
        };
        let freq = Frequency::from_setting(
            &db::get_setting(&conn, BACKUP_FREQUENCY_KEY)
                .ok()
                .flatten()
                .unwrap_or_default(),
        );
        let retention_n = db::get_setting(&conn, BACKUP_RETENTION_KEY)
            .ok()
            .flatten()
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(DEFAULT_RETENTION_N);
        let last_at = db::get_setting_time(&conn, LAST_BACKUP_AT_KEY);
        let proton = setting_bool(&conn, BACKUP_PROTON_ENABLED_KEY, true);
        let gdrive = setting_bool(&conn, BACKUP_GDRIVE_ENABLED_KEY, false);
        (vault_id, freq, retention_n, last_at, proton, gdrive)
    };

    // 2) Preconditions (cheap, no network, and no look at the folder).
    if freq == Frequency::Off {
        return;
    }
    let choice = crate::paths::data_dir(app)
        .ok()
        .and_then(|dir| folder_choice::read(&dir).in_use(&vault_id).cloned());
    let held_off = choice
        .as_ref()
        .and_then(|choice| folder::TRIES.held_off(&choice.folder, std::time::Instant::now()));
    let folder_clock = choice.as_ref().map(|choice| FolderClock {
        last_at: choice.last_backup_at.map(|at| at.0),
        held_off: held_off.is_some(),
    });
    let clouds = proton_ticked || gdrive_ticked;
    // While power is being saved, one that came due waits for the plug, but not for ever. A first one doesn't.
    let now = if power_saving::on(power_saving::Save::Backups) {
        Utc::now() - power_saving::BACKUP_WAITS
    } else {
        Utc::now()
    };
    let (to_clouds, to_folder) = match due_now(freq, last_at, clouds, folder_clock, now) {
        Due::Nothing => return,
        Due::All => (true, true),
        Due::CloudsAlone => (true, false),
        Due::FolderAlone => (false, true),
    };
    let alone = !to_clouds;
    let clock = match (alone, clouds) {
        (true, _) => Clock::Stays,
        (false, true) => Clock::MovesWithACloud,
        (false, false) => Clock::Moves,
    };
    let backup_folder = choice.filter(|_| to_folder).map(|choice| choice.place());
    let Some(passphrase) = secrets::get_backup_passphrase().ok().flatten() else {
        return; // not opted in — unattended backup can't prompt
    };

    // 3) Read the chosen Google account + any manual Proton CLI path under the lock.
    let (gdrive_account, proton_cli_override) = {
        let state = app.state::<crate::AppState>();
        let Ok(conn) = state.conn_of(&vault_id) else {
            return;
        };
        (
            db::get_setting(&conn, BACKUP_GDRIVE_ACCOUNT_KEY)
                .ok()
                .flatten()
                .filter(|s| !s.is_empty()),
            db::get_setting(&conn, crate::backup::proton::CLI_PATH_SETTING)
                .ok()
                .flatten()
                .map(std::path::PathBuf::from)
                .filter(|p| p.is_file()),
        )
    };

    // 4) Build the enabled + READY destination set. Ready = reachable without the expensive pack:
    //    Proton must be installed + a live session; Google must have a chosen account whose token
    //    carries the drive.file grant (a local keychain check — the upload fails cleanly and is
    //    simply not stamped if the grant was revoked); the folder must be there and take a small
    //    file, with no lock held while it is asked. Skipping the pack when nothing is ready
    //    keeps an offline/unconfigured machine from packing a full archive just to fail.
    //    A ticked destination that isn't ready is kept, with the reason, to be told about below.
    //    What is said of the folder is kept apart, beside the folder.
    let mut targets: Vec<BackupDestination> = Vec::new();
    let mut folder_left_out: Option<Why> = None;
    let mut left_out: Vec<Missed> = Vec::new();
    let mut leave_out = |kind: &str, why: Why| {
        left_out.push(Missed {
            kind: kind.to_string(),
            why,
        });
    };
    if to_clouds && proton_ticked {
        if let Some(cli) = crate::backup::proton::locate_proton_cli(proton_cli_override.as_deref())
        {
            let cli_probe = cli.clone();
            let conn =
                tokio::task::spawn_blocking(move || crate::backup::proton::connection(&cli_probe))
                    .await;
            match conn {
                Ok(c) if c.connected => targets.push(BackupDestination::Proton { cli }),
                Ok(c) if c.error.is_none() => leave_out("proton", Why::SignedOut),
                _ => leave_out("proton", Why::ToolFailed),
            }
        } else {
            leave_out("proton", Why::ToolMissing);
        }
    }
    if to_clouds && gdrive_ticked {
        if let Some(email) = gdrive_account {
            let token_key = crate::drive::account_token_key(&email);
            if crate::google::token_has_scope(&token_key, crate::google::DRIVE_FILE_SCOPE)
                .unwrap_or(false)
            {
                targets.push(BackupDestination::GoogleDrive { token_key });
            } else {
                leave_out("gdrive", Why::NoAccess);
            }
        } else {
            leave_out("gdrive", Why::NoAccess);
        }
    }
    if let Some(place) = backup_folder.clone() {
        match held_off {
            // It failed less than an hour ago, and that is still why. Stopped by hand it isn't missed.
            Some(why) => folder_left_out = why,
            None => {
                let at = place.clone();
                match tokio::task::spawn_blocking(move || folder::ready(&at)).await {
                    Ok(Ok(())) => targets.push(BackupDestination::Folder { place }),
                    Ok(Err(e)) => folder_left_out = Some(e.why()),
                    Err(_) => folder_left_out = Some(Why::Failed),
                }
            }
        }
    }
    let note_folder = |why: Option<Why>, write: fn(&mut OfFolder, _, _, _) -> bool, at| {
        if let (Some(place), Some(why)) = (&backup_folder, why) {
            note_folder_missed(app, &vault_id, place, |of, last| write(of, at, why, last));
        }
    };
    if targets.is_empty() {
        let now = Utc::now();
        if alone {
            // Still away: that was said when the others got their backup, and nothing was tried. Anything
            // else in the way is news.
            let news = folder_left_out.filter(|why| *why != Why::Away);
            note_folder(news, OfFolder::still_missed, now);
        } else {
            // Nothing ready this pass: try again next tick. Said once it has gone on for a while.
            note_missed(app, &vault_id, |conn| {
                missed::still_trying(conn, now, left_out)
            });
            note_folder(folder_left_out, OfFolder::still_trying, now);
        }
        return;
    }
    // Asking the destinations took a moment. These are this vault's, and no other's backup goes there.
    if app.state::<AppState>().conn_of(&vault_id).is_err() {
        return;
    }
    let started = Utc::now();
    let mut sent_to: Vec<&'static str> = targets.iter().map(|t| t.kind()).collect();
    // A failure until it gets there or says why it didn't: the run can also end before it comes to the folder.
    let tried = backup_folder
        .as_ref()
        .filter(|_| sent_to.contains(&"folder"))
        .map(|place| place.folder.as_path());
    if let Some(at) = tried {
        folder::TRIES.failed(at, Some(Why::Failed));
    }
    sent_to.retain(|kind| *kind != "folder");
    let failed_at = |kind: &'static str| Missed {
        kind: kind.to_string(),
        why: Why::Failed,
    };
    // Why the folder got nothing, once the run is over: it wasn't ready, or the try came to nothing.
    let folder_missed = || {
        let tried = tried.and_then(|at| folder::TRIES.held_off(at, std::time::Instant::now()));
        folder_left_out.or(tried.flatten())
    };

    // 5) Run the shared backup routine (snapshot + pack ONCE + fan out + per-destination retention +
    //    progress events). It stamps `last_backup_at` itself when at least one destination succeeds.
    if let Err(e) = crate::commands::run_backup(
        app,
        passphrase.expose().to_string(),
        targets,
        Some(retention_n),
        clock,
    )
    .await
    {
        // Nothing was stamped, so it stays due and is tried again next tick (the folder in an hour).
        eprintln!("scheduled backup skipped: {}", e.logged);
        // Stopped by hand, or never started because another backup, or an export, is running: it didn't fail.
        if cancelled(app) {
            tried.iter().for_each(|at| folder::TRIES.failed(at, None));
        } else if app
            .state::<crate::AppState>()
            .backup_busy
            .load(Ordering::SeqCst)
        {
            tried.iter().for_each(|at| folder::TRIES.clear(at));
        } else if alone {
            note_folder(folder_missed(), OfFolder::still_missed, started);
        } else {
            left_out.extend(sent_to.into_iter().map(failed_at));
            note_missed(app, &vault_id, |conn| {
                missed::still_trying(conn, started, left_out)
            });
            note_folder(folder_missed(), OfFolder::still_trying, started);
        }
        return;
    }
    if alone {
        // Its new stamp answers whatever the note said of it, and what it says of the others stands.
        return;
    }

    // 6) The run is done. When it moved the shared clock the next is a whole interval away, so say what this
    //    one didn't reach: what wasn't ready, and what was and has no new stamp. When only the folder got it,
    //    the clouds are tried again next tick, and that is said once it has gone on for a while.
    //    Stopped by the person part of the way, the rest wasn't missed: they said no to it. What
    //    wasn't ready before it began still is said.
    let (reached, failed): (Vec<&str>, Vec<&str>) = {
        let state = app.state::<crate::AppState>();
        // The stamps went to this vault's store, if it was still open. Another's says nothing about this run.
        let Ok(conn) = state.conn_of(&vault_id) else {
            return;
        };
        let has_it = |kind: &&str| missed::stamp(&conn, kind).is_some_and(|at| at >= started);
        sent_to.into_iter().partition(has_it)
    };
    let over = clock.moves(&reached);
    let say_of_folder = if over {
        OfFolder::record
    } else {
        OfFolder::still_trying
    };
    if cancelled(app) {
        // The folder comes last, so when the run was stopped before it, it isn't tried by itself at once.
        let now = std::time::Instant::now();
        let got_nothing = |at: &&std::path::Path| folder::TRIES.held_off(at, now).is_some();
        if let Some(at) = tried.filter(got_nothing) {
            folder::TRIES.failed(at, None);
        }
        note_missed(app, &vault_id, |conn| match over {
            true => missed::stopped(conn, started, left_out),
            false => missed::still_trying(conn, started, left_out),
        });
        note_folder(folder_left_out, say_of_folder, started);
        return;
    }
    left_out.extend(failed.into_iter().map(failed_at));
    note_missed(app, &vault_id, |conn| match over {
        true => missed::record(conn, started, left_out),
        false => missed::still_trying(conn, started, left_out),
    });
    note_folder(folder_missed(), say_of_folder, started);
}

/// Whether the run that just ended was stopped by hand.
fn cancelled(app: &AppHandle) -> bool {
    app.state::<crate::AppState>()
        .backup_cancel
        .load(Ordering::SeqCst)
}

/// Keep what a run for the vault `vault_id` left out ([`missed`]) and tell the window if that is news.
/// Best-effort, as the run is.
fn note_missed(
    app: &AppHandle,
    vault_id: &str,
    write: impl FnOnce(&rusqlite::Connection) -> crate::error::Result<bool>,
) {
    let state = app.state::<crate::AppState>();
    let noted = state.conn_of(vault_id).and_then(|conn| write(&conn));
    match noted {
        Ok(true) => {
            let _ = app.emit(missed::EVENT, ());
        }
        Ok(false) => {}
        Err(e) => eprintln!("backup: couldn't note what the run left out: {e}"),
    }
}

/// [`note_missed`] for the folder at `place`, in this computer's own file, if it is still the one in use.
/// `write` is also told when a backup last reached it.
fn note_folder_missed(
    app: &AppHandle,
    vault_id: &str,
    place: &folder::Place,
    write: impl FnOnce(&mut OfFolder, Option<Moment>) -> bool,
) {
    let Ok(dir) = crate::paths::data_dir(app) else {
        return;
    };
    let mut news = false;
    let noted = folder_choice::update(&dir, vault_id, place, |choice| {
        news = write(&mut choice.missed, choice.last_backup_at);
    });
    match noted {
        Ok(()) if news => {
            let _ = app.emit(missed::EVENT, ());
        }
        Ok(()) => {}
        Err(e) => eprintln!(
            "backup: couldn't note that the folder was left out: {:?}",
            e.kind()
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn t() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 7, 2, 12, 0, 0).unwrap()
    }

    #[test]
    fn frequency_setting_round_trips_and_defaults_to_off() {
        for f in [
            Frequency::Off,
            Frequency::Daily,
            Frequency::Weekly,
            Frequency::Monthly,
        ] {
            assert_eq!(Frequency::from_setting(f.as_setting()), f);
        }
        assert_eq!(Frequency::from_setting("garbage"), Frequency::Off);
        assert_eq!(Frequency::from_setting(""), Frequency::Off);
    }

    #[test]
    fn off_is_never_due() {
        assert!(!backup_due(None, Frequency::Off, t()));
        assert!(!backup_due(
            Some(t() - ChronoDuration::days(365)),
            Frequency::Off,
            t()
        ));
    }

    #[test]
    fn no_prior_backup_is_always_due() {
        assert!(backup_due(None, Frequency::Daily, t()));
        assert!(backup_due(None, Frequency::Weekly, t()));
        assert!(backup_due(None, Frequency::Monthly, t()));
    }

    #[test]
    fn due_only_after_the_interval_elapses() {
        let now = t();
        // Daily: not at 23h, yes at 25h.
        assert!(!backup_due(
            Some(now - ChronoDuration::hours(23)),
            Frequency::Daily,
            now
        ));
        assert!(backup_due(
            Some(now - ChronoDuration::hours(25)),
            Frequency::Daily,
            now
        ));
        // Weekly: not at 6d, yes at 8d.
        assert!(!backup_due(
            Some(now - ChronoDuration::days(6)),
            Frequency::Weekly,
            now
        ));
        assert!(backup_due(
            Some(now - ChronoDuration::days(8)),
            Frequency::Weekly,
            now
        ));
        // Monthly (30d): not at 29d, yes at 31d.
        assert!(!backup_due(
            Some(now - ChronoDuration::days(29)),
            Frequency::Monthly,
            now
        ));
        assert!(backup_due(
            Some(now - ChronoDuration::days(31)),
            Frequency::Monthly,
            now
        ));
    }

    /// The decision of which places are due, by itself. What the two clouds do hangs on the shared clock alone.
    #[test]
    fn the_folder_catches_up_alone_and_changes_nothing_for_the_others() {
        let now = t();
        let ago = |hours: i64| Some(now - ChronoDuration::hours(hours));
        let folder = |last_at, held_off| Some(FolderClock { last_at, held_off });
        let due = |last_at, folder| due_now(Frequency::Daily, last_at, true, folder, now);
        // The shared clock is due: every ticked place, however the folder stands, unless it has had this one.
        for clock in [None, folder(None, false), folder(ago(50), true)] {
            assert_eq!(due(ago(24), clock), Due::All);
            assert_eq!(due(None, clock), Due::All);
        }
        assert_eq!(due(ago(24), folder(ago(1), false)), Due::All);
        // It isn't: nothing without a folder, or with one that had its backup too.
        assert_eq!(due(ago(23), None), Due::Nothing);
        assert_eq!(due(ago(1), folder(ago(1), false)), Due::Nothing);
        assert_eq!(due(ago(1), folder(ago(23), false)), Due::Nothing);
        // It was away when the others had theirs, or was chosen since.
        assert_eq!(due(ago(1), folder(ago(25), false)), Due::FolderAlone);
        assert_eq!(due(ago(1), folder(None, false)), Due::FolderAlone);
        // Not within the hour after a try that failed.
        assert_eq!(due(ago(1), folder(ago(25), true)), Due::Nothing);
        assert_eq!(due(ago(1), folder(None, true)), Due::Nothing);
        // By its own interval.
        let weekly = |hours| {
            let clock = folder(ago(hours), false);
            due_now(Frequency::Weekly, ago(1), true, clock, now)
        };
        assert_eq!(weekly(6 * 24), Due::Nothing);
        assert_eq!(weekly(7 * 24), Due::FolderAlone);
        assert_eq!(
            due_now(Frequency::Off, None, true, folder(None, false), now),
            Due::Nothing
        );
    }

    /// A monthly backup is due while there is no connection, and only the folder gets it. The connection is back
    /// an hour later: the clouds are due then and not in a month, and the folder isn't packed for again.
    #[test]
    fn a_folder_that_got_the_backup_costs_the_clouds_no_turn() {
        let last = t();
        let offline = last + ChronoDuration::days(30);
        let due = |last_at, clouds, got: Option<DateTime<Utc>>, now| {
            let folder = Some(FolderClock {
                last_at: got,
                held_off: false,
            });
            due_now(Frequency::Monthly, last_at, clouds, folder, now)
        };
        assert_eq!(due(Some(last), true, Some(last), offline), Due::All);
        // It reached the folder alone, and the shared clock says what it said.
        assert!(!Clock::MovesWithACloud.moves(&["folder"]));
        let hour = |n| offline + ChronoDuration::hours(n);
        for now in [offline, hour(1), hour(29 * 24)] {
            assert_eq!(due(Some(last), true, Some(offline), now), Due::CloudsAlone);
            assert_eq!(due(None, true, Some(offline), now), Due::CloudsAlone);
        }
        // Still no connection when the folder is due again: then it is for all of them.
        assert_eq!(
            due(Some(last), true, Some(offline), hour(30 * 24)),
            Due::All
        );
        // The clouds got it: nothing until the folder's own month is over, and then one for it.
        assert!(Clock::MovesWithACloud.moves(&["gdrive"]));
        assert!(Clock::MovesWithACloud.moves(&["proton", "folder"]));
        let back = Some(hour(1));
        assert_eq!(due(back, true, Some(offline), hour(2)), Due::Nothing);
        // Without a cloud there is nobody to try again for.
        assert_eq!(due(Some(last), false, Some(offline), hour(1)), Due::Nothing);
        assert_eq!(due(Some(last), false, Some(last), offline), Due::All);
        assert!(Clock::Moves.moves(&["folder"]));
        assert!(!Clock::Stays.moves(&["folder"]));
    }

    /// The scheduler needs the app, so this is by its text: nobody asks the folder with the store held, and
    /// before the vault is packed it is asked.
    #[test]
    fn the_folder_is_asked_with_no_lock_and_before_the_pack() {
        let source = include_str!("schedule.rs");
        let run = &source[source.find("async fn maybe_run_scheduled_backup(").unwrap()..];
        let run = &run[..run.find("\n}\n").unwrap()];
        let looks = run.find("folder::ready(").unwrap();
        assert!(looks < run.find("commands::run_backup(").unwrap());
        // Each hold of the store ends with the block it is in, and none is open where the folder is asked.
        let before = &run[..looks];
        let hold = before.rfind("conn_of(&vault_id)").unwrap();
        assert!(before[hold..].contains("\n    };\n"));
        assert_eq!(run.matches("folder::ready(").count(), 1);
    }

    #[test]
    fn last_backup_at_key_is_per_destination_and_distinct_from_the_shared_stamp() {
        // F-22: each destination stamps its own success, so a persistently-failing sibling is not
        // masked by the shared cadence clock.
        assert_eq!(last_backup_at_key("proton"), "last_backup_at:proton");
        assert_eq!(last_backup_at_key("gdrive"), "last_backup_at:gdrive");
        assert_ne!(last_backup_at_key("gdrive"), LAST_BACKUP_AT_KEY);
    }

    #[test]
    fn clearing_the_gdrive_destination_disables_it_and_forgets_the_account() {
        // F-38: tearing down the shared Google client must also disable the Drive BACKUP destination,
        // or the schedule keeps firing at a now-tokenless account. Proton is left untouched.
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        db::set_setting(&conn, BACKUP_GDRIVE_ENABLED_KEY, "true").unwrap();
        db::set_setting(&conn, BACKUP_GDRIVE_ACCOUNT_KEY, "me@example.com").unwrap();
        db::set_setting(&conn, BACKUP_PROTON_ENABLED_KEY, "true").unwrap();

        clear_gdrive_destination(&conn).unwrap();

        assert!(
            !setting_bool(&conn, BACKUP_GDRIVE_ENABLED_KEY, false),
            "the Drive backup destination is disabled"
        );
        assert_eq!(
            db::get_setting(&conn, BACKUP_GDRIVE_ACCOUNT_KEY)
                .unwrap()
                .as_deref(),
            Some(""),
            "the tokenless account is forgotten"
        );
        assert!(
            setting_bool(&conn, BACKUP_PROTON_ENABLED_KEY, false),
            "Proton is untouched"
        );
    }
}
