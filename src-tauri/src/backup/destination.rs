// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where a finished `.pmbackup` archive goes after the (destination-agnostic) compress→encrypt
//! core has produced it. A [`BackupDestination`] is one target — today Proton Drive (via its CLI),
//! Google Drive (via the Drive v3 REST API) or a folder the person chose — with a uniform async
//! surface: push a blob, list what's there, trim to keep-last-N, pull one back.
//!
//! This is an **enum**, not a trait: there are exactly three implementors, and they have opposite
//! execution models (Proton is a blocking CLI shell-out, a folder blocking file work; Google is native
//! async reqwest). An enum with async inherent methods expresses that with a plain `match` and needs no
//! `async_trait` dependency or `Box<dyn>` erasure. The Proton arm wraps the existing sync `proton::*`
//! functions in `spawn_blocking`, and the folder's does so through `folder::attended`, which doesn't wait
//! for ever; the Google arm calls the async `gdrive::*` functions (ensuring the backup folder first).
//! Adding a fourth destination is a new variant + arm.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::naming::BackupEntry;
use super::strip::Job;
use super::{folder, RetentionOutcome};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::vault::copy::Stop;
use crate::AppState;

/// A single place PM pushes encrypted archives to.
pub enum BackupDestination {
    /// Proton Drive via the official `proton-drive` CLI (path to the located binary).
    Proton { cli: PathBuf },
    /// Google Drive via the Drive v3 REST API, authorized by the account's keychain token key
    /// (`google_oauth_token_drive::<email>`, carrying the `drive.file` grant).
    GoogleDrive { token_key: String },
    /// A folder on this computer or on a drive, chosen in the system's own window and kept in this
    /// computer's own file (`folder_choice`).
    Folder { place: folder::Place },
}

/// Why a backup didn't get there, in words for the person and in words for the log. A folder's path is the
/// person's own and is in no log.
#[derive(Debug)]
pub struct Unsent {
    pub shown: Error,
    pub logged: String,
}

impl From<Error> for Unsent {
    fn from(shown: Error) -> Self {
        let logged = shown.to_string();
        Self { shown, logged }
    }
}

impl From<Unsent> for Error {
    fn from(unsent: Unsent) -> Self {
        unsent.shown
    }
}

impl BackupDestination {
    /// A short, user-facing name for progress/error copy.
    pub fn label(&self) -> &'static str {
        match self {
            Self::Proton { .. } => "Proton Drive",
            Self::GoogleDrive { .. } => "Google Drive",
            Self::Folder { .. } => "your backup folder",
        }
    }

    /// A STABLE machine key for this destination (never localised / renamed), used for the
    /// per-destination `last_backup_at:<kind>` stamp (F-22) so a persistently-failing target's
    /// freshness is tracked independently of a sibling that keeps succeeding. Matches the
    /// `backup_proton_*` / `backup_gdrive_*` schedule-setting vocabulary.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Proton { .. } => "proton",
            Self::GoogleDrive { .. } => "gdrive",
            Self::Folder { .. } => "folder",
        }
    }

    /// Whether a backup can go there now, asked before the vault is packed for it. The two clouds say so
    /// when it gets there: their callers have looked for the tool or the account already.
    pub async fn ready(&self) -> Result<()> {
        let Self::Folder { place } = self else {
            return Ok(());
        };
        let place = place.clone();
        spawn_blocking_result("backup", move || {
            folder::ready(&place).map_err(|e| e.into_error(&place.folder))
        })
        .await
    }

    /// Push the finished archive at `local` (whose basename is `archive_name`) to this destination.
    /// `app` is for the shared `backup_cancel` flag, so a mid-upload Cancel is honoured (F-13): the Proton
    /// arm re-derives it inside its blocking task, the Google one drops the request it is waiting for.
    pub async fn upload(
        &self,
        app: &AppHandle,
        local: &Path,
        archive_name: &str,
    ) -> std::result::Result<(), Unsent> {
        match self {
            Self::Proton { cli } => {
                let (cli, local, app) = (cli.clone(), local.to_path_buf(), app.clone());
                Ok(spawn_blocking_result("backup", move || {
                    let st = app.state::<AppState>();
                    super::proton::upload_archive(&cli, &local, Some(&st.backup_cancel))
                })
                .await?)
            }
            Self::GoogleDrive { token_key } => {
                let upload = async {
                    let folder = super::gdrive::ensure_backup_folder(token_key).await?;
                    super::gdrive::upload_archive(token_key, local, archive_name, &folder).await
                };
                Ok(unless_stopped(&app.state::<AppState>().backup_cancel, upload).await?)
            }
            Self::Folder { place } => {
                let (to, local, name) =
                    (place.clone(), local.to_path_buf(), archive_name.to_string());
                let put = folder::attended(asked_to_stop(app), move |watch| {
                    folder::put(&to, &local, &name, watch, crate::hardware::available_bytes)
                });
                into_folder(&folder::TRIES, &place.folder, put.await)
            }
        }
    }

    /// The archives already at this destination (newest first).
    pub async fn list(&self) -> Result<Vec<BackupEntry>> {
        match self {
            Self::Proton { cli } => {
                let cli = cli.clone();
                spawn_blocking_result("backup", move || super::proton::list_archives(&cli)).await
            }
            Self::GoogleDrive { token_key } => {
                let folder = super::gdrive::ensure_backup_folder(token_key).await?;
                super::gdrive::list_archives(token_key, &folder).await
            }
            Self::Folder { place } => {
                let place = place.clone();
                spawn_blocking_result("backup", move || {
                    let there = place.clone();
                    folder::LOOKS
                        .at(&place.folder, crate::looks::PATIENT, move || {
                            folder::list(&there)
                        })
                        .unwrap_or(Err(folder::Failed::NoAnswer))
                        .map_err(|e| e.into_error(&place.folder))
                })
                .await
            }
        }
    }

    /// Trim to keep the newest `keep_n` archives whose name carries `prefix` (this vault's). The
    /// outcome separates what was trimmed from what the destination refused to let PM touch — see
    /// [`RetentionOutcome`]; Proton Drive never reports a refusal. In a folder they are deleted for good, and
    /// no more of them once `stop` says so. The clouds don't ask it.
    pub async fn apply_retention(
        &self,
        keep_n: usize,
        prefix: &str,
        stop: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Result<RetentionOutcome> {
        match self {
            Self::Proton { cli } => {
                let (cli, prefix) = (cli.clone(), prefix.to_string());
                spawn_blocking_result("backup", move || {
                    super::proton::apply_retention(&cli, keep_n, &prefix)
                })
                .await
            }
            Self::GoogleDrive { token_key } => {
                let folder = super::gdrive::ensure_backup_folder(token_key).await?;
                super::gdrive::apply_retention(token_key, &folder, keep_n, prefix).await
            }
            Self::Folder { place } => {
                let (at, prefix) = (place.clone(), prefix.to_string());
                let trim = folder::attended(stop, move |watch| {
                    folder::trim(&at, keep_n, &prefix, chrono::Utc::now(), watch)
                });
                match trim.await {
                    // The new backup is in its place, and what is over goes the next time.
                    Err(folder::Failed::Stopped) => Ok(RetentionOutcome::default()),
                    done => done.map_err(|e| e.into_error(&place.folder)),
                }
            }
        }
    }

    /// Pull the archive named `name` into `dest_dir` (written as `dest_dir/<name>`). `app` is
    /// threaded for the same reason [`Self::upload`] takes it: the Proton arm re-derives the shared
    /// `backup_cancel` flag inside its blocking task so a mid-download Cancel kills and reaps the
    /// CLI child (F-13) instead of waiting out the whole transfer. The Google arm ignores it — the
    /// Drive download takes no cancel flag today (see `gdrive::download_archive`), which is why
    /// Cancel is inert for the length of a Drive restore's Download phase.
    ///
    /// This arm used to hard-code `cancel: None` and carry a comment saying it was never exercised,
    /// because `restore_from_proton` called `proton::download_archive` directly. That made the enum
    /// the weak path: routing the live restore through it as it stood would have silently deleted
    /// PM's only mid-download cancellation. The flag is threaded here so the two are the same path.
    pub async fn download(&self, app: &AppHandle, name: &str, dest_dir: &Path) -> Result<()> {
        match self {
            Self::Proton { cli } => {
                let (cli, name, dest, app) = (
                    cli.clone(),
                    name.to_string(),
                    dest_dir.to_path_buf(),
                    app.clone(),
                );
                spawn_blocking_result("backup", move || {
                    let st = app.state::<AppState>();
                    super::proton::download_archive(&cli, &name, &dest, Some(&st.backup_cancel))
                })
                .await
            }
            Self::GoogleDrive { token_key } => {
                super::gdrive::download_archive(token_key, name, dest_dir).await
            }
            // Nothing to fetch: `commands::restore_from_folder` restores it from where it is.
            Self::Folder { .. } => Err(Error::Other(
                "a backup in a folder is restored from where it is".into(),
            )),
        }
    }
}

/// Whether the run was stopped, for work on another thread.
pub fn asked_to_stop(app: &AppHandle) -> impl Fn() -> bool + Send + Sync + 'static {
    let app = app.clone();
    move || app.state::<AppState>().backup_cancel.load(Ordering::SeqCst)
}

/// How a copy into the folder at `path` ended, remembered for the schedule and in words.
fn into_folder(
    tries: &folder::Tries,
    path: &Path,
    ended: std::result::Result<(), folder::Failed>,
) -> std::result::Result<(), Unsent> {
    match ended {
        Ok(()) => {
            tries.clear(path);
            Ok(())
        }
        Err(e) => {
            let stopped = matches!(e, folder::Failed::Stopped);
            tries.failed(path, (!stopped).then(|| e.why()));
            Err(Unsent {
                logged: e.for_the_log(),
                shown: e.into_error(path),
            })
        }
    }
}

/// `work`, given up in the middle of whatever it waits for once `stop` is set: on a slow line one piece of an
/// archive takes minutes. An upload that isn't finished is no file at Google, which drops what it has of it.
async fn unless_stopped<T>(
    stop: &AtomicBool,
    work: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    let stopped = async {
        while !stop.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    };
    tokio::select! {
        done = work => done,
        () = stopped => Err(Job::Backup.stopped(Stop::Asked)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Stop ends a Google upload while it waits for the network, and doesn't touch one that is done.
    #[tokio::test(start_paused = true)]
    async fn an_upload_that_waits_is_given_up_on_stop() {
        let stop = AtomicBool::new(false);
        let done = unless_stopped(&stop, async {
            tokio::time::sleep(Duration::from_secs(60)).await;
            Ok(7)
        });
        assert_eq!(done.await.unwrap(), 7);

        let press = async {
            tokio::time::sleep(Duration::from_secs(5)).await;
            stop.store(true, Ordering::SeqCst);
        };
        let waiting = unless_stopped(&stop, std::future::pending::<Result<()>>());
        let (ended, ()) = tokio::join!(waiting, press);
        assert_eq!(ended.unwrap_err().to_string(), "Backup cancelled.");

        // And the upload is behind it: the rest needs Google.
        let source = include_str!("destination.rs");
        let upload = &source[source.find("pub async fn upload(").unwrap()..];
        let upload = &upload[..upload.find("pub async fn list(").unwrap()];
        assert!(upload.contains("unless_stopped(&app.state::<AppState>().backup_cancel, upload)"));
    }

    #[test]
    fn kind_is_a_stable_machine_key_per_destination() {
        // F-22: `kind` keys the per-destination `last_backup_at:<kind>` stamp, so it must be stable and
        // never localised (unlike `label`) and must match the schedule's proton/gdrive vocabulary.
        assert_eq!(
            BackupDestination::Proton {
                cli: PathBuf::from("proton-drive")
            }
            .kind(),
            "proton"
        );
        assert_eq!(
            BackupDestination::GoogleDrive {
                token_key: "google_oauth_token_drive::me@x.com".into()
            }
            .kind(),
            "gdrive"
        );
        let folder = BackupDestination::Folder {
            place: folder::Place {
                folder: PathBuf::from("backups"),
                id: String::new(),
            },
        };
        assert_eq!(
            (folder.kind(), folder.label()),
            ("folder", "your backup folder")
        );
    }

    /// What the schedule goes by when it leaves a folder alone for a while, and what it says of it.
    #[test]
    fn a_folder_that_got_nothing_is_remembered_with_the_reason_and_one_that_did_is_not() {
        use crate::backup::missed::Why;
        use folder::{Failed, Tries};
        let tries = Tries::default();
        let at = Path::new("backups");
        let held = || tries.held_off(at, std::time::Instant::now());
        let full = Failed::NoRoom {
            need: 2,
            free: Some(1),
        };
        into_folder(&tries, at, Err(full)).unwrap_err();
        assert_eq!(held(), Some(Some(Why::NoRoom)));
        let stopped = into_folder(&tries, at, Err(Failed::Stopped)).unwrap_err();
        assert_eq!(stopped.shown.to_string(), "Backup cancelled.");
        assert_eq!(held(), Some(None), "stopped by hand, so nothing to say");
        into_folder(&tries, at, Ok(())).unwrap();
        assert_eq!(held(), None);
    }

    /// The person is told where, and the log only what kind of place it was and why.
    #[test]
    fn the_log_never_has_the_folders_path() {
        use folder::{Failed, Tries};
        let at = Path::new("/media/ramit/holiday stick");
        let with_path = || format!("it broke at path \"{}\"", at.display());
        let system = std::io::Error::other(with_path());
        let full = |free| Failed::NoRoom { need: 2, free };
        for ended in [
            Failed::Stopped,
            Failed::Away,
            Failed::NotIt,
            Failed::NoAnswer,
            Failed::Denied,
            full(Some(1)),
            full(None),
            Failed::Full,
            Failed::TooBig { size: 2 },
            Failed::Taken,
            Failed::System(system.to_string(), system.kind()),
            Failed::Other(with_path()),
        ] {
            let told = into_folder(&Tries::default(), at, Err(ended)).unwrap_err();
            assert!(!told.logged.contains("stick"), "{}", told.logged);
            assert!(!told.logged.is_empty());
        }
        let away = into_folder(&Tries::default(), at, Err(Failed::Away)).unwrap_err();
        assert!(away.shown.to_string().contains("holiday stick"));
        // And that is what is logged of it: the two places that say how a run went say nothing else.
        let run = include_str!("../commands/backups.rs");
        let run = &run[run.find("async fn run_backup(").unwrap()..];
        let run = &run[..run.find("\n}\n").unwrap()];
        // The other one is of what was trimmed.
        assert_eq!(run.matches("eprintln!(").count(), 2);
        let failed = "eprintln!(\"backup: some destinations failed: {}\", logged.join(\"; \"))";
        assert!(
            run.contains(failed)
                && run.contains("logged.push(format!(\"{}: {}\", dest.kind(), e.logged))")
        );
        let schedule = include_str!("schedule.rs");
        assert!(schedule.contains("eprintln!(\"scheduled backup skipped: {}\", e.logged)"));
    }

    /// Stop also ends the trimming, which comes after the new backup has its place.
    #[tokio::test]
    async fn a_run_that_was_stopped_deletes_no_older_backup() {
        let dir = tempfile::tempdir().unwrap();
        let id = folder::mark(dir.path(), &|| true).unwrap();
        let names = [1, 2, 3].map(|day| format!("pm-backup-abc-2026060{day}T000000Z.pmbackup"));
        for name in &names {
            std::fs::write(dir.path().join(name), crate::backup::format::MAGIC).unwrap();
        }
        let there = || names.iter().filter(|name| dir.path().join(name).exists());
        let dest = BackupDestination::Folder {
            place: folder::Place {
                folder: dir.path().to_owned(),
                id,
            },
        };
        let done = dest.apply_retention(1, "pm-backup-abc-", || true).await;
        assert_eq!(done.unwrap(), RetentionOutcome::default());
        assert_eq!(there().count(), 3);
        let done = dest.apply_retention(1, "pm-backup-abc-", || false).await;
        assert_eq!(done.unwrap().trashed, 2);
        assert_eq!(there().count(), 1);
        let run = include_str!("../commands/backups.rs");
        let run = &run[run.find("async fn run_backup(").unwrap()..];
        let trims = &run[run.find(".apply_retention(").unwrap()..];
        assert!(trims[..trims.find(".await").unwrap()].contains("asked_to_stop(app)"));
    }

    #[test]
    fn kind_spells_the_restore_scratch_prefixes_the_two_commands_used_to_hardcode() {
        // `commands::restore_scratch_dir` mints `pm-restore-<kind>-`. Both restore commands used to
        // retype that prefix; the literals below are what they said, so this is the pin that makes
        // the substitution a rename-free refactor rather than an eyeballed one.
        assert_eq!(
            format!(
                "pm-restore-{}-",
                BackupDestination::Proton {
                    cli: PathBuf::from("proton-drive")
                }
                .kind()
            ),
            "pm-restore-proton-"
        );
        assert_eq!(
            format!(
                "pm-restore-{}-",
                BackupDestination::GoogleDrive {
                    token_key: "google_oauth_token_drive::me@x.com".into()
                }
                .kind()
            ),
            "pm-restore-gdrive-"
        );
    }
}
