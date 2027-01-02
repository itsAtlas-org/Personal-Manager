// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Google Drive and OneDrive sync engines, unified behind one [`CloudDriver`]. Each is a detached,
//! single-flight, crash-resumable pass that gathers a connected account's work off the DB lock (phase
//! 1: a whole-drive delta cursor or a folder-scoped reconcile), then processes it item by item (phase
//! 2: `index_only::react` -> fetch a body only when needed -> apply off the lock). Phase 2 — identical
//! between the two providers except for the pointer's parent-folder tagging (Drive only) and the
//! provider labels in messages — is written **once** in [`run_cloud_pass`]; the genuinely
//! provider-specific parts (phase-1 gathering, the fetch/pointer/finalize seams, the `AppState`
//! snapshot + event name) live behind the [`CloudDriver`] trait, implemented by [`DriveDriver`] and
//! [`OneDriveDriver`]. This replaces the two ~350-line `run_*_sync` engines that mirrored each other
//! byte-for-byte (audit X-D1). The shared single-flight + crash-resume-marker lifecycle and the
//! blocking index-only apply live in [`crate::connector_sync`]; the local-folder connector keeps its
//! own engine in [`crate::localfolder`] (it has no cloud sibling to share a driver with).
//!
//! The driver methods that touch the network are declared `-> impl Future<…> + Send` (native RPITIT,
//! no `async-trait`): [`crate::commands::resume_drive_sync`] spawns the core onto the async runtime, so
//! the whole generic pass future must be `Send`, and the explicit bound makes that provable through the
//! generic `C`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::connector_sync::StartedBy;
use crate::error::{Error, Result};
use crate::file_reading::{self, How, NewFile};
use crate::kept_text::Choices;
use crate::readers::ReadText;
use crate::vault::hold::spawn_blocking;
use crate::{connector_sync, db, drive, index_only, onedrive, AppState};

// --- unified report / progress types (shared by both cloud connectors) ---------------------------

/// A file PM tried to index but couldn't, surfaced in the post-sync report so the user knows what was
/// left out (e.g. an unsupported file type MarkItDown can't read, or a fetch error). Not a fatal
/// error — the sync carries on; these are just reported. Shared by Drive + OneDrive (their reports
/// were byte-identical before this unification); the local-folder connector keeps its own.
#[derive(Clone, Serialize, Default)]
pub struct CloudSyncIssue {
    pub name: String,
    pub reason: String,
}

/// The outcome of a cloud sync pass: how many items were indexed/updated/removed, the list of files
/// that couldn't be indexed (capped), and whether the user stopped it early. Shown in Settings after a
/// sync and stashed in the live snapshot so a user returning after it finished still sees the result.
#[derive(Clone, Serialize, Default)]
pub struct CloudSyncReport {
    pub indexed: usize,
    pub updated: usize,
    pub removed: usize,
    pub skipped: usize,
    pub failed: usize,
    /// The user pressed Stop — already-indexed files are kept; the rest were left for next time.
    pub cancelled: bool,
    /// Files attempted but not indexed (unsupported/empty, or a fetch error), capped for memory.
    pub issues: Vec<CloudSyncIssue>,
    /// True when more files couldn't be indexed than the capped `issues` list holds.
    pub issues_truncated: bool,
}

impl connector_sync::RunReport for CloudSyncReport {
    fn adds_nothing_to(&self, shown: Option<&Self>) -> bool {
        let listed = |i: &CloudSyncIssue| {
            shown.is_some_and(|s| {
                s.issues
                    .iter()
                    .any(|o| o.name == i.name && o.reason == i.reason)
            })
        };
        self.indexed + self.updated + self.removed == 0
            && !self.cancelled
            && self.issues.iter().all(listed)
            && (!self.issues_truncated || shown.is_some_and(|s| s.issues_truncated))
    }
}

/// Progress for a running cloud sync, broadcast globally on the driver's `EVENT_NAME` (`drive://sync`
/// / `onedrive://sync`) and mirrored into the shared snapshot. The frontend maps `processed`/`total`
/// onto the shared `IngestProgress` bar and shows `report` when finished. One event type for both
/// providers — the JSON shape is unchanged from the former `DriveSyncEvent`/`OneDriveSyncEvent`, so
/// the existing per-provider listeners keep working.
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CloudSyncEvent {
    /// The total number of files/changes this PASS will work through (sent once, before its items),
    /// and which account it is for (`None` = every account). A run can span several passes — each
    /// request folded in mid-run gets its own — so this is also how the UI learns that the queued
    /// account it is showing as "Queued" has come up: see `useDetachedSync`.
    Counted {
        total: usize,
        target: Option<String>,
    },
    /// One item processed (1-based `processed` of `total`).
    Item {
        processed: usize,
        total: usize,
        name: String,
    },
    /// The run is done; `report` carries the breakdown + the not-indexed list (+ a `cancelled` flag).
    /// `None` = nothing to say, so what is on screen stays ([`connector_sync::settle_report`]).
    Finished { report: Option<CloudSyncReport> },
}

/// Marker key for a Drive sync started but not cleanly finished (crash-resume). Set when a sync begins
/// and removed when it ends (completed or stopped); a value surviving a restart means the app was
/// closed/crashed mid-index, and [`crate::commands::resume_drive_sync`] picks it back up.
pub(crate) const DRIVE_SYNC_PENDING_KEY: &str = "drive_sync_pending";
/// Marker key for a OneDrive sync started but not cleanly finished (crash-resume); the Drive sibling.
pub(crate) const ONEDRIVE_SYNC_PENDING_KEY: &str = "onedrive_sync_pending";

// --- the driver seam -----------------------------------------------------------------------------

/// All of one account's gathered work for a sync pass, generic over the connector's phase-1 work item
/// (`DriveItem` / `OneDriveItem`). Built off the DB lock in phase 1, drained in phase 2.
struct AccountWork<Item> {
    email: String,
    token_key: String,
    items: Vec<Item>,
    /// The advanced whole-drive delta cursor — set only when the whole drive synced this pass.
    new_cursor: Option<String>,
    /// Additional advanced delta cursors to persist — Drive's per-shared-drive `(driveId, cursor)`
    /// pairs (whole-drive shared selections). OneDrive has no such concept and always leaves this
    /// empty; its `finalize_or_flag` ignores it.
    extra_cursors: Vec<(String, String)>,
    auth_failed: bool,
    /// Set when any of this account's listings hit its page/folder guard (audit F-30). For a truncated
    /// *enumeration* (a full re-list / folder reconcile) the gather also withheld the cursor advance and
    /// dropped inferred deletions — absence proves nothing on a partial list. A truncated *delta feed*
    /// instead advances its resumable cursor (nothing withheld: its removes are explicit, so it just
    /// resumes next pass). Either way this flag makes phase 2 surface a coverage-incomplete note so the
    /// partial pass isn't mistaken for a clean one.
    coverage_incomplete: bool,
    /// Set when phase-1 gather hit a soft (non-auth) error — a transient delta/list/reconcile failure
    /// that left the item set possibly incomplete (F-29). Auth failures take the `auth_failed` path
    /// instead. Phase 2 seeds `account_failed` from this so the account finalizes 'error' with its
    /// cursor left unadvanced (retry next pass), rather than stamping a misleading 'ok' + advancing
    /// the cursor past changes a failed gather never saw. Distinct from `coverage_incomplete`, which
    /// is a *successful* but truncated pass.
    gather_failed: bool,
    /// What phase 1 has to tell the person about one part of the account (a shared drive it can't open
    /// any more), while the rest of it syncs as usual.
    notes: Vec<CloudSyncIssue>,
}

/// The phase-2 resolution of one gathered work item: either a no-op to skip (a changes-feed entry that
/// maps to nothing) or a concrete `(fetchable file, source id, change event)` to process. The file
/// borrows from the work item, so it stays available for the body fetch + pointer.
enum Resolved<'a, F> {
    /// The change maps to a no-op (e.g. a trashed-then-gone id we never indexed) — count it skipped.
    Skip,
    Process {
        file: Option<&'a F>,
        source_id: String,
        event: index_only::ChangeEvent,
    },
}

/// What [`run_cloud_pass`] needs from a cloud connector: the provider-specific phase-1 gather, the
/// per-item fetch/pointer/finalize seams, and the `AppState` snapshot + wire-event identity. Everything
/// the two engines shared byte-for-byte (the phase-2 loop, progress emission, issue recording,
/// single-flight lifecycle) lives generically outside the trait.
///
/// `Send`/`Sync` on the trait and its associated types make the monomorphised pass future `Send`, which
/// [`crate::commands::resume_drive_sync`] requires (it spawns the core onto the async runtime).
///
/// Module-private: the two `*_sync_core` entry points below hide it entirely (they don't name it), so
/// nothing outside this file needs to see the driver seam.
trait CloudDriver: Send + Sync + Clone {
    /// The fetchable file (`drive::DriveFile` / `onedrive::DriveItem`) — carries the name + builds the
    /// pointer + is passed to `fetch_body`.
    type File: Send + Sync;
    /// The phase-1 work item enum (`DriveItem` / `OneDriveItem`).
    type Item: Send;
    /// Per-pass state threaded into `make_pointer` — Drive's parent-folder-name memo (id → name),
    /// resolved once per folder across a whole pass; `()` for OneDrive, which doesn't tag folders.
    type FolderCache: Default + Send;

    /// The crash-resume marker key ([`DRIVE_SYNC_PENDING_KEY`] / [`ONEDRIVE_SYNC_PENDING_KEY`]).
    const PENDING_KEY: &'static str;
    /// The global progress event name (`drive://sync` / `onedrive://sync`).
    const EVENT_NAME: &'static str;
    /// The source-id namespace prefix (`gdrive` / `onedrive`) — used in the whole-account
    /// `SourceFailure` source string and the apply-panic message.
    const SOURCE_KIND: &'static str;
    /// Human label for the user-facing issue/error text (`Drive` / `OneDrive`).
    const PROVIDER_LABEL: &'static str;

    /// The driver for ONE pass of a run. A run spans several passes whenever requests arrive mid-sync
    /// (each queued target gets its own sweep), and those requests are not recorded individually — so
    /// `rerun` is all a pass knows about why it exists. A connector that varies what a pass covers
    /// decides here; the default keeps the run's driver unchanged, and only Drive overrides it.
    fn for_pass(&self, _rerun: bool) -> Self {
        self.clone()
    }

    /// This connector's live-sync snapshot field on [`AppState`] (`drive_sync` / `onedrive_sync`).
    fn snapshot(state: &AppState) -> &Mutex<crate::CloudSyncState>;
    /// This connector's cooperative stop flag on [`AppState`].
    fn cancel_flag(state: &AppState) -> &AtomicBool;

    /// Every connected account's email for an all-accounts pass.
    fn account_emails(conn: &Connection) -> Result<Vec<String>>;
    /// The stored item state for a source id (drives the reducer + the `known` change mapping).
    fn read_item_state(conn: &Connection, source_id: &str)
        -> Result<Option<index_only::ItemState>>;
    /// Whether `email` still reaches the place at `source_id`: an account disconnected, or a drive
    /// unticked, while a pass is running has just had its files marked unreachable, and the items this
    /// pass gathered before that must not mark them reachable again.
    fn still_reached(conn: &Connection, email: &str, _source_id: &str) -> Result<bool> {
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM connector_sources WHERE id = ?1)",
            [format!("{}:{email}", Self::SOURCE_KIND)],
            |r| r.get(0),
        )?)
    }
    /// Flag an account `error` (whole-account auth failure — its cursor is left unadvanced).
    fn set_error_state(conn: &Connection, email: &str) -> Result<()>;
    /// Persist the pass for one account: commit (cursor advance + `ok`) when clean, or flag `error`
    /// with the cursor left unadvanced when any item failed. Drive also persists `extra_cursors`.
    fn finalize_or_flag(
        conn: &Connection,
        work: &AccountWork<Self::Item>,
        account_failed: bool,
    ) -> Result<()>;
    /// The file's display name for the report/progress (falls back to the source id when absent).
    fn file_name(file: &Self::File) -> String;
    /// How a new file is recognised before it is fetched ([`crate::file_reading::NewFile`]): its ending
    /// (`commands::shown_ext`), and what changes when its content does.
    fn kind_and_version(file: &Self::File) -> (Option<String>, Option<String>);

    /// Whether a body-fetch error is a per-ITEM access failure (the item was revoked/removed/locked
    /// for this user — a "Shared with me" grant that was pulled, a malware-flagged or Personal-Vault
    /// item) rather than an account-wide or transient failure. Lets phase 2 skip that one file (record
    /// an issue, keep the account healthy) instead of failing the whole account and holding its cursor
    /// forever (M2). Both providers now override it; the `false` default is the safe fallback for a
    /// connector that hasn't classified its errors yet, not the expected answer.
    fn is_item_gone(_err: &Error) -> bool {
        false
    }

    /// A gathered item's own phase-2 work failed: its body fetch failed or found no text
    /// ([`ItemEffect::counts_against_item`]; an apply that failed is not the item's own). Drive counts
    /// it against a moved row it reads again ([`drive::moved_row_failed`], #1211); the default counts
    /// nothing.
    fn item_failed(_conn: &Connection, _item: &Self::Item) -> Result<()> {
        Ok(())
    }

    /// Gather one account's work off the DB lock (phase 1): the whole-drive delta cursor and/or a
    /// folder-scoped reconcile, plus Drive's opted-in shared drives. Returns the [`AccountWork`] and
    /// any soft (per-account) error to fold into the pass's `last_err` — hard errors (a poisoned
    /// lock, a failed scope read) propagate via `?`.
    fn gather_account(
        &self,
        app: &AppHandle,
        email: String,
    ) -> impl std::future::Future<Output = Result<(AccountWork<Self::Item>, Option<Error>)>> + Send;

    /// Resolve one gathered item into its `(file, source id, event)` for phase 2, or `Skip`. Reads the
    /// store for the incremental (`Changed`/`Delta`) case's `known` check.
    fn resolve_item<'a>(
        &self,
        app: &AppHandle,
        email: &str,
        item: &'a Self::Item,
    ) -> Result<Resolved<'a, Self::File>>;

    /// Fetch a file's body live (only called when the reducer needs one — a fresh ingest or re-embed).
    fn fetch_body(
        state: &AppState,
        token_key: &str,
        file: &Self::File,
    ) -> impl std::future::Future<Output = Result<Option<ReadText>>> + Send;

    /// Build the foundation pointer for a freshly-fetched body. Drive resolves the parent-folder name
    /// (memoised in `cache`) as sorting-review context; OneDrive builds it directly (no folder tag).
    fn make_pointer(
        &self,
        token_key: &str,
        file: &Self::File,
        source_id: String,
        read: ReadText,
        cache: &mut Self::FolderCache,
    ) -> impl std::future::Future<Output = index_only::PointerInput> + Send;

    /// What the source says about `file` right now, for an item whose CONTENT has not changed (#708).
    ///
    /// `make_pointer`'s sibling for the path where no body is fetched — which is nearly every item on
    /// nearly every pass of a settled library, and precisely where these facts used to freeze. A file
    /// can be renamed, resized, moved, or handed to a new editor without a byte of its content
    /// changing, and #704 wrote these columns only on first sight.
    ///
    /// `stored` is what PM currently has about where the item sits, so a provider that must PAY for
    /// folder context can skip the lookup unless the file has actually moved — or unless PM has never
    /// resolved its trail at all, which is true of every item indexed before #736. `cache` is the same
    /// per-pass memo `make_pointer` uses, so the two share every resolution.
    fn refresh_facts(
        &self,
        token_key: &str,
        file: &Self::File,
        stored: &index_only::StoredFolderContext,
        cache: &mut Self::FolderCache,
    ) -> impl std::future::Future<Output = index_only::SourceFacts> + Send;
}

// --- generic engine ------------------------------------------------------------------------------

/// Apply `f` to this connector's live-sync snapshot, best-effort (a poisoned lock is skipped). Binding
/// the lock guard to a named local first sidesteps the `if let` temporary-lifetime pitfall.
fn with_cloud_snap<C: CloudDriver>(app: &AppHandle, f: impl FnOnce(&mut crate::CloudSyncState)) {
    let state = app.state::<AppState>();
    let guard = C::snapshot(state.inner()).lock();
    if let Ok(mut snap) = guard {
        f(&mut snap);
    }
}

/// Update the connector's snapshot and broadcast its progress event globally. The snapshot lets the UI
/// restore an in-flight sync after navigating away; the global event (vs a per-call Channel) means
/// progress reaches whatever component is mounted, not just the starter.
fn emit_progress<C: CloudDriver>(app: &AppHandle, ev: CloudSyncEvent) {
    with_cloud_snap::<C>(app, |snap| match &ev {
        CloudSyncEvent::Counted { total, .. } => {
            snap.total = Some(*total);
            snap.processed = 0;
        }
        CloudSyncEvent::Item {
            processed, total, ..
        } => {
            snap.processed = *processed;
            snap.total = Some(*total);
        }
        // The snapshot's report is settled as the run ends, not by its event.
        CloudSyncEvent::Finished { .. } => {}
    });
    let _ = app.emit(C::EVENT_NAME, ev);
}

/// Fold one pass's report into the run's running total, without emitting anything.
///
/// A run is one or more passes (a request arriving mid-sync is folded into a follow-up sweep), and
/// the user thinks in runs. Reporting only the final pass would be actively wrong: the sweep that
/// follows a 50-document pass typically finds nothing new, so the run would end by announcing "0
/// indexed". `cancelled` takes the latest pass's value — whether the run ended by stopping is a
/// property of how it ended, not a sum.
fn accumulate_pass_report<C: CloudDriver>(app: &AppHandle, report: CloudSyncReport) {
    with_cloud_snap::<C>(app, |snap| match snap.run_report.as_mut() {
        None => snap.run_report = Some(report),
        Some(run) => merge_pass_into_run(run, report),
    });
}

/// Add one pass's counts to the run's. Pure, so the run-total arithmetic is testable without an app
/// handle: `cancelled` takes the latest pass's value (how the run ENDED, not a sum), and the issue
/// list stays bounded by the same cap one pass uses, with truncation sticky once either side hit it.
fn merge_pass_into_run(run: &mut CloudSyncReport, pass: CloudSyncReport) {
    run.indexed += pass.indexed;
    run.updated += pass.updated;
    run.removed += pass.removed;
    run.skipped += pass.skipped;
    run.failed += pass.failed;
    run.cancelled = pass.cancelled;
    let room = connector_sync::MAX_REPORT_ISSUES.saturating_sub(run.issues.len());
    if pass.issues.len() > room {
        run.issues_truncated = true;
    }
    run.issues.extend(pass.issues.into_iter().take(room));
    run.issues_truncated |= pass.issues_truncated;
}

/// Emit the run's single terminal event, from the totals accumulated across its passes. Called once
/// by [`connector_sync::run_detached_sync`] after the final pass, on every exit path.
fn emit_run_finished<C: CloudDriver>(app: &AppHandle) {
    let report = {
        let state = app.state::<AppState>();
        let guard = C::snapshot(state.inner()).lock();
        guard.ok().and_then(|snap| snap.announce.clone())
    };
    // A run with nothing to say still terminates the UI's run rather than leaving a bar up forever.
    let _ = app.emit(C::EVENT_NAME, CloudSyncEvent::Finished { report });
    // The run is over — check whatever it landed for duplicates, in the background and only if it
    // landed anything (#711). Deliberately here rather than per item: a pass that indexes four
    // hundred files should compare them once, together, not four hundred times.
    crate::duplicates::sweep_arrivals(app);
}

/// True if the running sync has been asked to stop.
fn sync_cancelled<C: CloudDriver>(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    // A pass whose vault has gone has nothing to do any more either.
    C::cancel_flag(state.inner()).load(Ordering::SeqCst) || state.check_begun_here().is_err()
}

/// How one item's phase-2 processing ended.
///
/// Every arm is a decision the engine already made inline; naming them is what lets the accounting
/// be checked without an `AppHandle`, a network round-trip, or a store — the three reasons the
/// shared engine had no test of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ItemOutcome {
    /// The change mapped to nothing we track (a trashed-then-gone id that was never indexed).
    Unmapped,
    /// A body was needed and the fetch produced no extractable text.
    NoText,
    /// A photo without text. Most photos are, so it is nothing to tell the person about.
    PhotoWithoutText,
    /// The body fetch failed. `permanent` marks a failure that will recur identically on every future
    /// pass — a per-ITEM revoke/removal/lock, or a body this build can never index (over a cap, or one
    /// the document engine refuses) — as opposed to a transient, auth, or network failure. Named for
    /// the CONSEQUENCE rather than the cause ("gone" is a lie for an over-cap file), because the whole
    /// decision it drives is "replay this next pass, or step past it".
    FetchFailed { permanent: bool },
    /// The reducer's actions applied cleanly, landing in this category.
    Applied(connector_sync::ActionKind),
    /// The apply itself failed.
    ApplyFailed,
}

/// What an outcome does to the pass: which counter it lands in, whether it records a user-visible
/// issue, and whether it fails the account.
///
/// `fails_account` is the consequential one. An account with any failed item is finalized `error`
/// with its delta cursor left UNADVANCED, so the failure retries next pass instead of hiding behind
/// a misleading `ok` that has already stepped past the change it never applied (F-29). Getting that
/// wrong cuts both ways: M2 fixed one revoked shared file failing the whole account, and the same
/// arm's `permanent` flag is what stops a file that can NEVER be fetched holding the cursor forever.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct ItemEffect {
    indexed: usize,
    updated: usize,
    removed: usize,
    skipped: usize,
    failed: usize,
    records_issue: bool,
    fails_account: bool,
    /// A failure of the item's own, which its connector may count against it
    /// ([`CloudDriver::item_failed`]): its body fetch failed or found no text. Never an apply that
    /// failed: that is far more often the embedder or the store down for every item than a fault of
    /// this one, and counted, five passes of an outage gave up every moved Drive row (#1211).
    counts_against_item: bool,
}

/// The pure accounting rule for one item. Every outcome lands in exactly one counter.
fn item_effect(outcome: ItemOutcome) -> ItemEffect {
    match outcome {
        // Nothing to do and nothing to tell the user about.
        ItemOutcome::Unmapped => ItemEffect {
            skipped: 1,
            ..ItemEffect::default()
        },
        ItemOutcome::PhotoWithoutText => ItemEffect {
            skipped: 1,
            counts_against_item: true,
            ..ItemEffect::default()
        },
        // We reached the file and it held nothing indexable — worth saying, not worth failing over.
        ItemOutcome::NoText => ItemEffect {
            skipped: 1,
            records_issue: true,
            counts_against_item: true,
            ..ItemEffect::default()
        },
        // The account survives a file that can never be fetched (gone for this user, or unindexable
        // by this build) — retrying it forever is what pins the account, not what heals it. Anything
        // else holds the cursor so the pass retries rather than stepping past what it never saw.
        ItemOutcome::FetchFailed { permanent } => ItemEffect {
            skipped: usize::from(permanent),
            failed: usize::from(!permanent),
            records_issue: true,
            fails_account: !permanent,
            counts_against_item: true,
            ..ItemEffect::default()
        },
        ItemOutcome::Applied(kind) => ItemEffect {
            indexed: usize::from(kind == connector_sync::ActionKind::Indexed),
            updated: usize::from(kind == connector_sync::ActionKind::Updated),
            removed: usize::from(kind == connector_sync::ActionKind::Removed),
            skipped: usize::from(kind == connector_sync::ActionKind::Other),
            ..ItemEffect::default()
        },
        ItemOutcome::ApplyFailed => ItemEffect {
            failed: 1,
            records_issue: true,
            fails_account: true,
            ..ItemEffect::default()
        },
    }
}

/// The pass's running totals, so [`item_effect`]'s verdict is applied in one place rather than
/// re-spelled at each of the five sites an item can end at.
#[derive(Default)]
struct PassCounts {
    indexed: usize,
    updated: usize,
    removed: usize,
    skipped: usize,
    failed: usize,
}

impl PassCounts {
    fn add(&mut self, eff: ItemEffect) {
        self.indexed += eff.indexed;
        self.updated += eff.updated;
        self.removed += eff.removed;
        self.skipped += eff.skipped;
        self.failed += eff.failed;
    }
}

/// Record a file that couldn't be indexed, up to the cap (after which we just flag truncation).
fn record_issue(issues: &mut Vec<CloudSyncIssue>, truncated: &mut bool, name: &str, reason: &str) {
    if issues.len() < connector_sync::MAX_REPORT_ISSUES {
        issues.push(CloudSyncIssue {
            name: name.to_string(),
            reason: reason.to_string(),
        });
    } else {
        *truncated = true;
    }
}

// --- shared fetch-body helpers (the connectors' byte-identical tails, hoisted like the types above) --

/// Stage downloaded bytes to a uniquely-named temp file tagged with the source's extension, so the
/// sidecar (MarkItDown) picks the right converter; removed by the caller after use. `prefix` keeps
/// each connector's temp files recognisable (`pm-drive-` / `pm-onedrive-`).
///
/// The name is **random per call** (it used to be content-addressed): a deterministic name let a
/// temp left behind by a crashed pass — or one Windows Defender was still scanning right after the
/// write — collide with the sidecar's `open(path, "rb")`, surfacing as `PermissionError [Errno 13]`
/// and failing that one document (#403). A fresh name can't collide, and the write handle is closed
/// before the path is handed on, so our own handle never blocks the reader either.
pub(crate) fn stage_temp(prefix: &str, name: &str, bytes: &[u8]) -> Result<PathBuf> {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.len() <= 8)
        .unwrap_or("bin");
    let mut file = tempfile::Builder::new()
        .prefix(prefix)
        .suffix(&format!(".{ext}"))
        .tempfile()
        .map_err(|e| Error::Other(format!("staging temp file: {e}")))?;
    std::io::Write::write_all(&mut file, bytes)?;
    std::io::Write::flush(&mut file)?;
    // Close our writer handle but keep the file on disk (the caller removes it after conversion);
    // on Windows an open writer would deny the sidecar's read `open`.
    file.into_temp_path()
        .keep()
        .map_err(|e| Error::Other(format!("staging temp file: {e}")))
}

/// The name a download is read by: with the ending its type says it should have, where its own says
/// nothing. Phones put photos and scans in a drive without one.
fn staged_name(name: &str, mime: &str) -> String {
    match crate::commands::shown_ext(name, mime) {
        Some(ext) if crate::commands::ext_of(name).as_deref() != Some(&ext) => {
            format!("{name}.{ext}")
        }
        _ => name.to_string(),
    }
}

/// The shared tail of both connectors' `FetchPlan::DownloadBinary` arms: take the download's
/// outcome, stage the bytes to a temp file, convert via the sidecar, remove the temp, and return
/// its text, if it has any. Never holds the DB lock.
pub(crate) async fn convert_downloaded_binary(
    state: &AppState,
    temp_prefix: &str,
    name: &str,
    mime: &str,
    downloaded: Result<Vec<u8>>,
    how: &How,
) -> Result<Option<ReadText>> {
    let bytes = match downloaded {
        Ok(b) => b,
        // An over-cap download is a skip (kept findable via its title), not a hard error.
        Err(e) if e.to_string().contains("too large") => return Ok(None),
        Err(e) => return Err(e),
    };
    let name = &staged_name(name, mime);
    // Removed on drop, so also when whoever asked stops waiting between two pages.
    let staged = tempfile::TempPath::try_from_path(stage_temp(temp_prefix, name, &bytes)?)?;
    convert_staged(state, &staged, how).await
}

/// Convert a staged temp file via the sidecar, retrying briefly on a transient Windows file lock.
/// Once the file is written, antivirus (Defender) opens it to scan, and during that window the
/// sidecar's `open(path, "rb")` is denied with `PermissionError [Errno 13]` (#403) — a lock that
/// clears in well under a second. A genuine conversion failure (unsupported/corrupt input) doesn't
/// match the lock signature and surfaces on the first try. Runs off the DB lock, like its caller.
async fn convert_staged(state: &AppState, path: &Path, how: &How) -> Result<Option<ReadText>> {
    const MAX_ATTEMPTS: u32 = 4;
    let mut attempt = 1u32;
    loop {
        match crate::file_reading::text_of(&state.sidecar, path, how).await {
            Ok((read, _title)) => return Ok(read),
            Err(e) if attempt < MAX_ATTEMPTS && is_file_lock_error(&e) => {
                // 160 / 320 / 640 ms — bounded (~1.1s total) so a genuinely stuck lock still fails fast.
                std::thread::sleep(std::time::Duration::from_millis(80 * (1u64 << attempt)));
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

/// Whether an error looks like a transient file lock worth retrying (the #403 Windows failure:
/// antivirus or another handle briefly holding the just-written temp). Matched on the sidecar's
/// surfaced Python/OS text — `PermissionError`/`Errno 13` (Python) and `os error 32`/"being used by
/// another process" (the Win32 sharing violation).
fn is_file_lock_error(e: &Error) -> bool {
    let s = e.to_string();
    s.contains("PermissionError")
        || s.contains("[Errno 13]")
        || s.contains("Permission denied")
        || s.contains("os error 32")
        || s.contains("being used by another process")
}

/// Whether a body fetch failed in a way that will fail identically on every future pass, so the item
/// must be SKIPPED rather than replayed forever. Provider-independent, and the reason it exists is the
/// cursor: a failure that fails the account holds its delta cursor at the last-good value (F-29), so a
/// permanently-unindexable file re-fails on every subsequent pass and the account never reads as
/// synced again. F-29 exists to prevent silent gaps; a permanent per-item failure is that same failure
/// inverted, so the rule is narrowed here rather than widened.
///
/// Four causes, all terminal: PM's own download cap (`google.rs`/`microsoft.rs` `read_capped*`), the
/// sidecar's input cap (`sidecar::check_input_size`), and the document engine ANSWERING and refusing
/// this file.
///
/// **Fail-closed on the third.** This used to match the bare `sidecar convert failed:` prefix, which
/// every convert error wears — including one raised by the engine being BROKEN. `do_convert` imports
/// markitdown lazily, so a half-installed venv answers `sidecar convert failed: No module named
/// 'markitdown'` for every file; that classified as permanently-unindexable, so each file was skipped,
/// the account stayed `ok`, and the delta cursor committed past changes PM had never indexed. The
/// changes feed never re-offers them, so the only recovery was disconnect-and-re-add. The prefix could
/// not distinguish the two cases because Python reports `str(exc)`, which carries no type: measured,
/// `str(UnsupportedFormatException("cannot handle .xyz"))` is exactly `cannot handle .xyz`.
///
/// So the verdict is now explicit: the sidecar raises `Unconvertible` for its own caps and for
/// markitdown's `UnsupportedFormatException` / `FileConversionException` only, the main loop tags the
/// reply `error_kind: "unconvertible"`, and `SidecarManager::request` renders that as
/// `sidecar convert failed [unconvertible]:`. Anything untagged — an ImportError, a
/// `MissingDependencyException` (the engine is incomplete; a repair fixes it), an OS error,
/// `sidecar convert IO error:`, "not installed" — is the engine being broken and stays account-fatal,
/// holding the cursor so the files are re-offered once it is repaired. A transient antivirus file lock
/// is still checked FIRST: [`convert_staged`] has already retried it, and it arrives untagged anyway.
fn is_permanently_unindexable(err: &Error) -> bool {
    if is_file_lock_error(err) {
        return false;
    }
    let s = err.to_string();
    file_reading::is_photo_not_looked_at(err)
        || s.contains("too large to index")
        || s.contains("too large to process")
        || s.contains("sidecar convert failed [unconvertible]:")
}

/// Drive both cloud sync engines: the detached, single-flight, crash-resumable lifecycle around one
/// [`run_cloud_pass`]. **My Drive / the whole drive** (on by default) uses the efficient delta cursor —
/// the first sync enumerates everything (the slow one the UI warns about), later syncs apply only the
/// changes feed. **Folder-scoped** accounts (and Drive's opted-in shared drives) are re-enumerated and
/// reconciled each pass. Every item is index-only: a pointer + embedding, the body fetched live. Never
/// holds the DB lock across a network/embed call (rule #4).
///
/// **Runs detached**: progress is broadcast via the global `EVENT_NAME` event and mirrored into the
/// shared snapshot, so the sync keeps running — and the UI keeps reflecting it — even if the user
/// leaves Settings. **Single-flight**: a request arriving mid-sync is folded into one follow-up
/// all-accounts pass rather than starting a second, racy sync. **Durable**: a crash-resume marker is
/// persisted while running and cleared on a clean exit, so an interrupted run resumes on next launch.
/// Already-indexed files survive (each is committed as it goes). Returns items touched by the last pass.
async fn run_cloud_sync<C: CloudDriver>(
    app: &AppHandle,
    driver: C,
    account: Option<String>,
    by: StartedBy,
) -> Result<usize> {
    let st: &AppState = app.state::<AppState>().inner();
    connector_sync::run_detached_sync(
        st,
        C::snapshot(st),
        C::cancel_flag(st),
        C::PENDING_KEY,
        account,
        by,
        |req: connector_sync::PassRequest| {
            // The driver is rebuilt per PASS, not per run: a follow-up sweep answers a request that
            // was folded into this run without being recorded, so what it should cover can differ
            // from what the run's first pass covered (see `DriveDriver::for_pass`).
            let pass_driver = driver.for_pass(req.rerun);
            async move { run_cloud_pass(app, &pass_driver, req.target).await }
        },
        || emit_run_finished::<C>(app),
    )
    .await
}

/// Count a phase-2 failure against `item` when `effect` says it is the item's own
/// ([`ItemEffect::counts_against_item`]) and its connector keeps such a count
/// ([`CloudDriver::item_failed`]). Logged, never fatal: a count not written costs one more read later.
fn note_item_failed<C: CloudDriver>(app: &AppHandle, item: &C::Item, effect: ItemEffect) {
    if !effect.counts_against_item {
        return;
    }
    let state = app.state::<AppState>();
    if let Err(e) = state.conn().and_then(|conn| C::item_failed(&conn, item)) {
        eprintln!("{}: a failed item was not counted ({e})", C::SOURCE_KIND);
    }
}

/// One sync pass: gather each account's work off the lock (phase 1), then process it item by item
/// (phase 2). Split out so [`run_cloud_sync`]'s single-flight wrapper can run it more than once (the
/// follow-up sweep) and own the running/marker lifecycle.
async fn run_cloud_pass<C: CloudDriver>(
    app: &AppHandle,
    driver: &C,
    account: Option<String>,
) -> Result<usize> {
    // The engine is needed for index-only embedding + binary conversion — ensure it once up front.
    // `ensure_installed` is blocking (a first run installs the Python venv + deps), so keep it off
    // the async runtime — run it on the blocking pool so a first-sync-after-install can't pin a
    // tokio worker (F-41). The cloned handle reaches AppState inside the closure.
    {
        let app = app.clone();
        tokio::task::spawn_blocking(move || app.state::<AppState>().sidecar.ensure_installed())
            .await
            .map_err(|e| Error::Other(format!("sidecar install task panicked: {e}")))??;
    }

    let emails: Vec<String> = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        match &account {
            Some(e) => vec![e.clone()],
            None => C::account_emails(&conn)?,
        }
    };

    let mut work: Vec<AccountWork<C::Item>> = Vec::new();
    let mut last_err: Option<Error> = None;

    // Phase 1 — gather each account's work off the lock. The driver owns the provider-specific shape
    // (My Drive + shared drives, or a single OneDrive) and reports any soft, per-account error to fold
    // into `last_err`; hard errors propagate via `?`.
    for email in emails {
        // Stop requested before this account's gather? Halt phase 1 — phase 2's first check reads the
        // same flag and reports the pass cancelled, and an ungathered account is simply left untouched
        // (cursor unadvanced, no inferred deletions). A walk ALREADY in flight also stops now rather
        // than running the account to completion: each driver hands the same flag down its listings as
        // a [`connector_sync::Cancel`] probe (#699), where a trip returns what was gathered flagged
        // truncated — which is what keeps a half-listed account from being read as a deletion.
        if sync_cancelled::<C>(app) {
            break;
        }
        let (w, soft_err) = driver.gather_account(app, email).await?;
        if let Some(e) = soft_err {
            last_err = Some(e);
        }
        work.push(w);
    }

    let total: usize = work.iter().map(|w| w.items.len()).sum();
    emit_progress::<C>(
        app,
        CloudSyncEvent::Counted {
            total,
            target: account,
        },
    );

    // Phase 2 — process each item: react → fetch body only when needed → apply (embed off the lock).
    let mut counts = PassCounts::default();
    let mut processed = 0usize;
    // Files we attempted but couldn't index (unsupported/empty, or a fetch error), for the report.
    let mut issues: Vec<CloudSyncIssue> = Vec::new();
    let mut issues_truncated = false;
    // Set if the user pressed Stop. Already-applied items stay committed; we stop early and skip the
    // interrupted account's cursor advance, so the next sync re-checks it.
    let mut cancelled = false;
    // Per-pass driver state (Drive's parent-folder-name memo; `()` for OneDrive).
    let mut folder_cache = C::FolderCache::default();
    // Batch the encrypted manifest rewrite across the pass: `apply_connector_actions` now only commits
    // DB rows, and we flush the manifest every MANIFEST_FLUSH_EVERY items + once after the loop, instead
    // of once per item (which was O(n²) over a pass). A mid-pass bail is caught by the flusher's Drop.
    let mut manifest_flush = connector_sync::ManifestFlusher::new(app);

    'accounts: for w in &work {
        // Stop requested (before this account, or after finishing the previous one)? Halt — keeping
        // everything indexed so far. The interrupted account's cursor is left unadvanced below.
        if sync_cancelled::<C>(app) {
            cancelled = true;
            break 'accounts;
        }

        // Any item in this account failing (a body fetch or an apply) blocks the clean finalize below:
        // the account is stamped 'error' with its cursor left unadvanced instead of a misleading 'ok'.
        // Reset per account so one bad account doesn't taint the next (the global `failed` counter is
        // cross-account and can't gate this per-account decision). Mirrors the calendar sync's "check
        // failures first" rule (F-29). Seeded from the phase-1 gather outcome: a transient gather error
        // already means the pass is incomplete, so the same 'hold the cursor, flag error' applies even
        // if every item that *was* gathered then applies cleanly.
        let mut account_failed = w.gather_failed;

        // A whole-account auth failure fans every item out to `unreachable` (never mass deletion).
        if w.auth_failed {
            let actions = index_only::react(
                index_only::ChangeEvent::SourceFailure {
                    source: format!("{}:{}", C::SOURCE_KIND, w.email),
                },
                None,
            );
            let app2 = app.clone();
            if let Ok(Ok(dirtied)) = spawn_blocking(move || {
                connector_sync::apply_connector_actions(&app2, &actions, None)
            })
            .await
            {
                manifest_flush.note(dirtied)?;
            }
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            C::set_error_state(&conn, &w.email)?;
            continue;
        }

        // A gather that couldn't see the whole account — a page/folder guard, or a subtree it wasn't
        // allowed to open — already withheld the enumeration's cursor advance and skipped inferred
        // deletions; surface it so the partial pass isn't read as a clean one (F-30). The note stays
        // cause-agnostic because the user's next step is the same for all of them: wait a sync.
        // Pushed directly, NOT through the per-file `record_issue` (which is capped): there's at most one
        // of these per account and it's the only report-side signal a pass was partial, so it must never
        // be starved by a full per-file issues list.
        if w.coverage_incomplete {
            issues.push(CloudSyncIssue {
                name: w.email.clone(),
                reason: "Only part of this account could be listed this sync. Nothing was \
                         removed, and PM tries the rest again at the next sync. If this keeps \
                         coming back, a folder you chose may be gone: choose your folders again \
                         in Connectors."
                    .to_string(),
            });
        }

        // Beside the coverage note, and past the per-file cap for the same reason.
        issues.extend(w.notes.iter().cloned());

        for item in &w.items {
            // Stop requested mid-account? Halt after the current file — already-indexed files stay.
            if sync_cancelled::<C>(app) {
                cancelled = true;
                break 'accounts;
            }
            let (file, source_id, event) = match driver.resolve_item(app, &w.email, item)? {
                Resolved::Skip => {
                    processed += 1;
                    counts.add(item_effect(ItemOutcome::Unmapped));
                    continue;
                }
                Resolved::Process {
                    file,
                    source_id,
                    event,
                } => (file, source_id, event),
            };

            let name = file.map(C::file_name).unwrap_or_else(|| source_id.clone());
            // Read the item's state HERE, not during phase 1. Gathers run in sequence and can re-key
            // rows out from under each other (`drive::adopt_legacy_swm_row`), so a plan built by an
            // earlier gather is only judged against the store as it stands now — see
            // [`baseline_my_drive`]'s note on legacy shared-with-me rows.
            let (current, stored_folder) = {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                (
                    C::read_item_state(&conn, &source_id)?,
                    index_only::stored_folder_context(&conn, &source_id)?,
                )
            };
            let actions = index_only::react(event, current.as_ref());
            let category = connector_sync::action_category(&actions);

            // Keep what the SOURCE says about this item true, whatever the reducer decided to do
            // about its CONTENT — and deliberately BEFORE the `needs_body` gate below, because the
            // whole point is the item that needs no body. #704 wrote the author, last editor,
            // created date and size once, at first sight, and nothing ever wrote them again: a file
            // renamed, resized, moved or handed to someone else reported whatever Drive had said the
            // first time PM saw it, for as long as the file existed.
            //
            // Free when there is nothing to say. `refresh_source_facts` matches no rows unless a
            // value actually differs, so a settled library's fifteen-minute poll writes nothing at
            // all; the folder-name lookup — the only part that costs a request — is gated on the
            // parent id having moved. Deliberately NOT reported to `manifest_flush`: the portable
            // manifest carries no source facts, so dirtying it here would rewrite and re-encrypt the
            // whole mirror every idle pass for a change it does not even hold.
            if let Some(f) = file {
                {
                    let state = app.state::<AppState>();
                    let conn = state.conn()?;
                    if C::still_reached(&conn, &w.email, &source_id)? {
                        crate::locations::seen_at(&conn, &source_id)?;
                    }
                }
                let facts = driver
                    .refresh_facts(&w.token_key, f, &stored_folder, &mut folder_cache)
                    .await;
                if !facts.is_empty() {
                    let state = app.state::<AppState>();
                    let conn = state.conn()?;
                    let now = crate::ingest::iso_now(&conn)?;
                    index_only::refresh_source_facts(&conn, &source_id, &facts, &now)?;
                }
            }

            let needs_body = actions.iter().any(|a| {
                matches!(
                    a,
                    index_only::Action::IngestNew { .. } | index_only::Action::ReEmbed { .. }
                )
            });
            // A new one that isn't worth fetching, and what to note if it turns out to have no text.
            let (kind, version) = file.map(C::kind_and_version).unwrap_or_default();
            let new_file = NewFile {
                source_id: &source_id,
                ext: kind.as_deref(),
                version: version.as_deref(),
            };
            let seen = file_reading::pictures(app.state::<AppState>().inner())?;
            let passed_over = needs_body && current.is_none() && {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                file_reading::is_passed_over(&conn, &new_file, seen)?
            };
            let fetched = if needs_body {
                let body = match file {
                    _ if passed_over => Ok(None),
                    Some(f) => {
                        let state = app.state::<AppState>();
                        C::fetch_body(state.inner(), &w.token_key, f).await
                    }
                    None => Ok(None),
                };
                match body {
                    // Build the pointer only now a body is in hand — Drive's parent-folder lookup
                    // (memoised in `folder_cache`) rides along here rather than on every attempt.
                    Ok(Some(read)) => match file {
                        Some(f) => Some(
                            driver
                                .make_pointer(
                                    &w.token_key,
                                    f,
                                    source_id.clone(),
                                    read,
                                    &mut folder_cache,
                                )
                                .await,
                        ),
                        None => None,
                    },
                    Ok(None) => {
                        processed += 1;
                        let why = {
                            let state = app.state::<AppState>();
                            if !passed_over && current.is_none() {
                                let conn = state.conn()?;
                                file_reading::note_without_text(&conn, &new_file, seen)?;
                            }
                            file_reading::why_without_text(&state, new_file.ext)?
                        };
                        let eff = item_effect(match why {
                            Some(_) => ItemOutcome::NoText,
                            None => ItemOutcome::PhotoWithoutText,
                        });
                        note_item_failed::<C>(app, item, eff);
                        counts.add(eff);
                        if let Some(why) = why {
                            record_issue(&mut issues, &mut issues_truncated, &name, why);
                        }
                        emit_progress::<C>(
                            app,
                            CloudSyncEvent::Item {
                                processed,
                                total,
                                name,
                            },
                        );
                        continue;
                    }
                    Err(e) => {
                        processed += 1;
                        let reason = if file_reading::is_photo_not_looked_at(&e) {
                            e.to_string()
                        } else {
                            format!("Couldn't fetch from {}: {e}", C::PROVIDER_LABEL)
                        };
                        record_issue(&mut issues, &mut issues_truncated, &name, &reason);
                        // A failure this file will hit again on every future pass — a per-item
                        // revoke/removal/lock, or a body PM can never index — skips just this file
                        // (recorded as an issue, account stays healthy) instead of failing the whole
                        // account. Holding the cursor for it would replay the same poison item every
                        // pass and the account would never read as synced again. Any other error
                        // (transient/auth/network) still fails the account so its cursor is held and it
                        // retries next pass (F-29, M2).
                        let eff = item_effect(ItemOutcome::FetchFailed {
                            permanent: C::is_item_gone(&e) || is_permanently_unindexable(&e),
                        });
                        note_item_failed::<C>(app, item, eff);
                        counts.add(eff);
                        if eff.fails_account {
                            account_failed = true;
                            last_err = Some(e);
                        }
                        emit_progress::<C>(
                            app,
                            CloudSyncEvent::Item {
                                processed,
                                total,
                                name,
                            },
                        );
                        continue;
                    }
                }
            } else {
                None
            };

            let app2 = app.clone();
            let apply = spawn_blocking(move || {
                connector_sync::apply_connector_actions(&app2, &actions, fetched)
            })
            .await
            // Lower-cased label ("drive" / "onedrive") reproduces the pre-unification per-engine panic
            // text exactly; only hit on a spawn_blocking JoinError (an apply-task panic), never normally.
            .map_err(|e| {
                Error::Other(format!(
                    "{} apply task panicked: {e}",
                    C::PROVIDER_LABEL.to_lowercase()
                ))
            })?;
            match apply {
                Ok(dirtied) => {
                    manifest_flush.note(dirtied)?;
                    counts.add(item_effect(ItemOutcome::Applied(category)));
                }
                Err(e) => {
                    counts.add(item_effect(ItemOutcome::ApplyFailed));
                    record_issue(
                        &mut issues,
                        &mut issues_truncated,
                        &name,
                        &format!("Indexing failed: {e}"),
                    );
                    last_err = Some(e);
                    account_failed = true;
                }
            }
            processed += 1;
            emit_progress::<C>(
                app,
                CloudSyncEvent::Item {
                    processed,
                    total,
                    name,
                },
            );
            // Gentle mode: breathe between files so indexing doesn't pin the CPU continuously. Re-read
            // the setting each item (a cheap read, dropped before the await per rule #4) so flipping
            // Fast/Gentle mid-sync takes effect on the very next file, not only on the next run. Only
            // items that reached here did real work (the cheap no-op/skip paths `continue` above).
            let pause_ms = {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                db::indexing_pause_ms(&conn)
            };
            if pause_ms > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(pause_ms)).await;
            }
        }

        // Persist the pass, honoring whether any item failed: a clean account commits (cursor advance,
        // time, state 'ok'); an account with ANY failed item is flagged 'error' with its cursor left
        // unadvanced, so the failure isn't hidden behind a misleading 'ok' and the failed items retry
        // next sync. Auth-failed accounts already `continue`d above. (F-29)
        {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            C::finalize_or_flag(&conn, w, account_failed)?;
        }
    }

    // Persist the tail of the batched manifest — reached on a normal finish AND on a Stop that broke the
    // loop. A hard `?` bail earlier is covered by the flusher's Drop (bounded to < MANIFEST_FLUSH_EVERY).
    manifest_flush.flush()?;
    connector_sync::settle_manifest(app)?;

    let report = CloudSyncReport {
        indexed: counts.indexed,
        updated: counts.updated,
        removed: counts.removed,
        skipped: counts.skipped,
        failed: counts.failed,
        cancelled,
        issues,
        issues_truncated,
    };
    // Accumulate, don't announce: this is the end of a PASS, and a run may still have a folded-in
    // sweep to go. `run_detached_sync` emits the one terminal event once the run is actually over.
    accumulate_pass_report::<C>(app, report);

    // A deliberate stop isn't an error. Otherwise surface a failure (auth/expired) even when some
    // items succeeded — the good ones are already committed.
    if !cancelled {
        if let Some(e) = last_err {
            return Err(e);
        }
    }
    Ok(counts.indexed + counts.updated + counts.removed)
}

// --- Google Drive driver -------------------------------------------------------------------------

/// Every folder this pass has looked up — the memo the resolvers below share.
///
/// **Keyed by (account, folder id), not by id alone.** Drive folder ids ARE globally unique, which
/// is what made one map for the whole pass look right; but `drive.file` authority is per-GRANT, so
/// the same id is a different question asked by a different account. Two Google accounts in one
/// pass, one folder shared into both: whichever resolved it first decided the answer for the other,
/// and if that first answer was "can't read it" the second account's breadcrumb was truncated using
/// a refusal aimed at somebody else — then frozen, because a trail is written once and trusted.
///
/// `None` records "asked, definitively can't reach it", which is worth remembering: without it a
/// folder above a share boundary would be re-requested for every single file beneath it. A
/// [`drive::FolderLookup::Retry`] is NOT recorded, because it is not an answer — see that type.
type DriveFolderCache = std::collections::HashMap<(String, String), Option<drive::FolderNode>>;

/// The most folders PM will climb through above one file. A Drive tree is nowhere near this deep in
/// practice; the cap exists so a cycle Drive should not be able to produce, or a pathological
/// hierarchy, costs a bounded number of requests instead of hanging a sync pass.
const MAX_FOLDER_DEPTH: usize = 32;

/// Look one folder up, memoised across the whole pass so many files in one folder cost one request.
///
/// A [`drive::FolderLookup::Retry`] deliberately falls through WITHOUT being cached: it says nothing
/// about the folder, so remembering it would spread one throttled request to every file underneath
/// it for the rest of the pass — the shape of failure that turns a blip into a permanent wrong
/// answer. It costs a repeat request per file in that folder while the fault lasts, which is the
/// right way round: the throttle is temporary and the stored breadcrumb would not be.
async fn resolve_folder(
    token_key: &str,
    folder_id: &str,
    cache: &mut DriveFolderCache,
) -> drive::FolderLookup {
    let key = (token_key.to_string(), folder_id.to_string());
    if let Some(hit) = cache.get(&key) {
        return match hit {
            Some(node) => drive::FolderLookup::Found(node.clone()),
            None => drive::FolderLookup::Unreachable,
        };
    }
    let found = drive::fetch_folder_node(token_key, folder_id).await;
    match &found {
        drive::FolderLookup::Found(node) => {
            cache.insert(key, Some(node.clone()));
        }
        drive::FolderLookup::Unreachable => {
            cache.insert(key, None);
        }
        drive::FolderLookup::Retry => {}
    }
    found
}

/// The folder trail above a file, root-most first — the breadcrumb (#736).
///
/// Climbs `parent` links from the file's own folder, memoised at every step, so a settled tree costs
/// one request per distinct folder for the whole pass rather than one per file. `None` when the
/// file's immediate folder itself couldn't be read, and when any step of the climb hit something
/// retryable; anything below a definitive refusal is returned.
///
/// **The climb stops for three different reasons, and only two of them are answers.** A node with no
/// parent is the top of its corpus (My Drive's root, or a shared drive's own folder), so the trail is
/// complete. A node PM is definitively refused is the *share boundary*: on a file shared with you,
/// the folders above the shared root are not yours to see, and the visible remainder — `crisis ›
/// study guide` — is exactly what Drive itself shows you. Neither case guesses at a name, which is
/// the one thing a breadcrumb must never do: a fabricated ancestor is worse than a short trail,
/// because it reads as certainty.
///
/// The third is a throttle or a server fault, and it is not an answer about anything — so the whole
/// trail is ABANDONED rather than returned short. `refresh_facts` writes nothing for a `None` and
/// leaves `has_trail` false, so the next pass asks again; returning the partial trail instead would
/// persist a plausible, complete-looking, permanently-wrong path, since a stored trail is never
/// revisited. A shorter breadcrumb one pass later beats a wrong one forever.
///
/// The corpus label ("My Drive", "Shared with you") is deliberately NOT prepended here. My Drive's
/// root folder answers to a real name of its own and arrives as the first segment naturally; a shared
/// root does not, and the frontend — which already decodes `source_id` into those words — supplies it
/// there rather than PM storing a label the provider never said.
async fn resolve_folder_path(
    token_key: &str,
    folder_id: &str,
    cache: &mut DriveFolderCache,
) -> Option<Vec<String>> {
    let mut trail: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut next = Some(folder_id.to_string());
    while let Some(id) = next {
        // A repeat means the parent chain loops. Drive should never produce one, and if it somehow
        // does, stopping with what we have beats climbing until the depth cap.
        if !seen.insert(id.clone()) {
            break;
        }
        if trail.len() >= MAX_FOLDER_DEPTH {
            eprintln!("drive: folder trail hit the depth guard at {MAX_FOLDER_DEPTH}");
            break;
        }
        let node = match resolve_folder(token_key, &id, cache).await {
            drive::FolderLookup::Found(node) => node,
            // Definitively refused. If it was the file's OWN folder there is nothing to show; higher
            // up, it is the share boundary and the trail below it stands.
            drive::FolderLookup::Unreachable => break,
            // Says nothing about the folder, so there is no honest trail to return this pass.
            drive::FolderLookup::Retry => return None,
        };
        trail.push(node.name);
        next = node.parent;
    }
    if trail.is_empty() {
        return None;
    }
    // Climbed leaf-first; the breadcrumb reads root-first.
    trail.reverse();
    Some(trail)
}

/// One unit of sync work for a Drive account, gathered off the lock in phase 1.
enum DriveItem {
    /// A My-Drive changes-feed entry → mapped via `map_change`.
    Changed(drive::DriveChange),
    /// An enumeration reconciled against what is already indexed, with its event pre-built: `Add` for a
    /// new/reactivating file (reducer: unknown→ingest, missing/unreachable→reachable), `Update` for a
    /// present healthy file (same-hash→noop, changed→re-embed), or `Delete` for a file that vanished
    /// from the enumeration. Every listing that returns a whole corpus lands here — folder-scoped, a
    /// shared-with-me root, and both whole-drive re-baselines (see [`drive_baseline_items`]).
    Reconciled {
        source_id: String,
        event: index_only::ChangeEvent,
        file: Option<drive::DriveFile>,
    },
    /// A moved row's file read again ([`refetch_moved`], #1211): about a row PM holds, never a new
    /// document. A row gone by phase 2 (deleted meanwhile, or moved away by this pass's
    /// shared-with-me adoption) is skipped ([`resolve_reread`]), and a failure of its own (its read,
    /// or its body fetch failing or finding no text) counts towards leaving it to its next change
    /// ([`drive::moved_row_failed`]).
    Reread {
        source_id: String,
        event: index_only::ChangeEvent,
        file: Option<drive::DriveFile>,
    },
}

/// A re-read item in phase 2 (#1211): processed while its row is still held, skipped once it is not.
/// The reducer reads an `Update` for an id PM does not hold as a new file, which would bring a document
/// the person deleted while the pass ran back as a new, unsorted one, though nothing changed at the
/// source.
fn resolve_reread<'a>(
    conn: &Connection,
    source_id: &str,
    event: &index_only::ChangeEvent,
    file: Option<&'a drive::DriveFile>,
) -> Result<Resolved<'a, drive::DriveFile>> {
    Ok(match drive::read_item_state(conn, source_id)? {
        Some(_) => Resolved::Process {
            file,
            source_id: source_id.to_string(),
            event: event.clone(),
        },
        None => Resolved::Skip,
    })
}

/// Map a shared reconcile-plan entry ([`index_only::reconcile_enumeration`]) onto this connector's
/// work item — the enumerated file rides along as `file` so phase 2 can fetch a body on `Add`/`Update`.
fn drive_reconciled(r: index_only::ReconcileItem<drive::DriveFile>) -> DriveItem {
    DriveItem::Reconciled {
        source_id: r.source_id,
        event: r.event,
        file: r.payload,
    }
}

/// Plan one Drive enumeration against what is already indexed under the same namespace, and map the
/// plan onto this connector's work items. **Every** Drive listing that hands back a whole corpus goes
/// through here — a folder-scoped reconcile, a shared-with-me root, and (since this) the two
/// whole-drive re-baselines — so "absent means deleted, unless the listing was cut short" has one
/// implementation rather than one per call site.
///
/// The re-baselines used to hand-build an `Add` per enumerated file instead, which silently lost both
/// halves of the gap the re-baseline exists to close: `react(Add, Some(ok))` is a `Noop`, so a file
/// deleted while the cursor was dead stayed `source_state = 'ok'` forever (I-09.2), and an *edit*
/// during the same gap was never compared either (an `Add` carries no content hash).
///
/// `truncated` is the listing's own report that it did not see everything; it is inverted into
/// [`index_only::reconcile_enumeration`]'s `complete`, which withholds the whole deletion pass — a
/// file we simply didn't reach must never be read as absent (F-30).
fn drive_baseline_items(
    files: Vec<drive::DriveFile>,
    known: impl Into<index_only::Known>,
    truncated: bool,
    source_id_of: impl Fn(&str) -> String,
) -> Vec<DriveItem> {
    index_only::reconcile_enumeration(files, known, !truncated, source_id_of)
        .into_iter()
        .map(drive_reconciled)
        .collect()
}

/// Gather one opted-in shared drive's work, dispatching on how much of it is in scope:
/// - **Folder-scoped** (`folders = Some`) → [`gather_shared_folders`] (re-enumerate + reconcile; the
///   changes feed can't be scoped to folders). No cursor.
/// - **Whole drive** (`folders = None`) → [`gather_shared_whole`] (the same efficient delta-cursor
///   path My Drive uses). Returns the advanced `(driveId, cursor)` to persist on a clean pass.
async fn gather_shared(
    app: &AppHandle,
    token_key: &str,
    email: &str,
    sel: &drive::SharedSelection,
    cancel: connector_sync::Cancel<'_>,
) -> Result<(Vec<DriveItem>, Option<(String, String)>, bool)> {
    match sel.folders.as_deref() {
        Some(folders) => {
            let (items, truncated) = gather_shared_folders(
                app,
                token_key,
                &sel.drive_id,
                folders,
                &sel.exclude,
                sel.include_root_files,
                cancel,
            )
            .await?;
            Ok((items, None, truncated))
        }
        None => gather_shared_whole(app, token_key, email, &sel.drive_id, cancel).await,
    }
}

/// Folder-scoped reconcile: enumerate the selected folders live and diff against the currently-healthy
/// known set. A present file already healthy → `Update` (catches edits); a present file new or
/// previously missing/unreachable → `Add` (ingests, or reactivates a folder the user removed and
/// re-added); a known file no longer present → `Delete`. Reads the known set under a brief lock; the
/// enumeration itself is off the lock.
async fn gather_shared_folders(
    app: &AppHandle,
    token_key: &str,
    drive_id: &str,
    folders: &[String],
    exclude: &[String],
    include_root_files: bool,
    cancel: connector_sync::Cancel<'_>,
) -> Result<(Vec<DriveItem>, bool)> {
    let (mut files, mut truncated) =
        drive::enumerate_shared(token_key, drive_id, Some(folders), exclude, cancel).await?;
    // Fix 4: also index files loose in the drive's root when opted in — a file has one parent, so a
    // root file never overlaps a folder-walked file (no dedup needed). Reconciled against the whole
    // drive's known set below, so toggling this off soft-removes the root files like unselecting a folder.
    if include_root_files {
        let (root_files, rt) = drive::enumerate_root_files(token_key, drive_id, cancel).await?;
        files.extend(root_files);
        truncated |= rt;
    }
    let known = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        drive::known_shared(&conn, drive_id)?
    };
    let items = drive_baseline_items(files, known, truncated, |file_id| {
        drive::shared_source_id(drive_id, file_id)
    });
    Ok((items, truncated))
}

/// Folder-scoped reconcile for **My Drive**: the personal counterpart to [`gather_shared_folders`].
/// Enumerates the selected My-Drive folders live and diffs against the account's currently-healthy
/// My-Drive items (shared-drive items excluded — they reconcile on their own). Same event semantics:
/// present+known → `Update`, present+new/missing → `Add`, known-but-absent → `Delete`. No cursor.
async fn gather_my_drive_folders(
    app: &AppHandle,
    token_key: &str,
    email: &str,
    folders: &[String],
    exclude: &[String],
    include_root_files: bool,
    cancel: connector_sync::Cancel<'_>,
) -> Result<(Vec<DriveItem>, bool)> {
    let (mut files, mut truncated) =
        drive::enumerate_my_folders(token_key, folders, exclude, cancel).await?;
    // Fix 4: also index files loose in My Drive's root when opted in (see [`gather_shared_folders`]).
    if include_root_files {
        let (root_files, rt) =
            drive::enumerate_root_files(token_key, drive::MY_DRIVE_ROOT, cancel).await?;
        files.extend(root_files);
        truncated |= rt;
    }
    let known = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        drive::known_my_drive(&conn, email)?
    };
    let items = drive_baseline_items(files, known, truncated, |file_id| {
        drive::source_id_for(email, file_id)
    });
    Ok((items, truncated))
}

/// Re-baseline **the whole of My Drive**: enumerate every file, take a fresh changes-feed start token,
/// and reconcile the enumeration against the account's currently-healthy My-Drive items. Reached on a
/// first sync, on a 410 cursor reset, and whenever `drive::set_scope` pruned the cursor on the way back
/// from folder-scoped to whole-drive — the last two run against a fully-populated known set, which is
/// exactly when a file that vanished (or was edited) while the cursor was dead has to be noticed.
///
/// The returned cursor is the one to PERSIST: withheld (`None`) when the enumeration was truncated,
/// because a partial re-list can't be baselined — the next sync re-enumerates from scratch (F-30).
///
/// Shared-with-me files are deliberately out of both sides of the diff: `enumerate_drive` filters
/// `sharedWithMe = false` and `drive::known_my_drive` matches only the `gdrive:<email>:` prefix,
/// while that corpus lives under `gdrive:swm:<rootId>:` and reconciles per root in
/// [`gather_shared_with_me`]. Do NOT union the two known sets.
///
/// One residue that leaves: a LEGACY shared-with-me row still keyed `gdrive:<email>:<fileId>` (indexed
/// before the swm namespace landed) is in the known set but can never be in this enumeration, so it
/// plans as a `Delete`. That is absorbed rather than acted on, because `gather_shared_with_me` runs
/// later in the SAME phase-1 gather and `drive::adopt_legacy_swm_row` re-keys the row before phase 2
/// evaluates the plan — at which point phase 2's per-item `read_item_state(old_id)` is `None` and the
/// reducer no-ops. That ordering is therefore load-bearing: pre-resolving item state during phase 1, or
/// gathering shared-with-me before My Drive, would turn it into a real (soft, self-healing) flag.
async fn baseline_my_drive(
    app: &AppHandle,
    token_key: &str,
    email: &str,
    cancel: connector_sync::Cancel<'_>,
) -> Result<(Vec<DriveItem>, Option<String>, bool)> {
    let (files, truncated) = drive::enumerate_drive(token_key, cancel).await?;
    let cursor = drive::start_page_token(token_key, None).await?;
    let known = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        drive::known_my_drive(&conn, email)?
    };
    let items = drive_baseline_items(files, known, truncated, |file_id| {
        drive::source_id_for(email, file_id)
    });
    Ok((items, (!truncated).then_some(cursor), truncated))
}

/// Whole-drive sync via a **per-drive delta cursor** — the same cheap path My Drive uses, so a large
/// shared drive isn't fully re-listed every sync. First pass (no stored cursor, or a 410 reset)
/// enumerates the drive as `Add`s and baselines a fresh start token; later passes pull only the
/// drive's own changes feed and advance the cursor. Returns the items plus `(driveId, newCursor)` to
/// persist after the pass commits.
async fn gather_shared_whole(
    app: &AppHandle,
    token_key: &str,
    email: &str,
    drive_id: &str,
    cancel: connector_sync::Cancel<'_>,
) -> Result<(Vec<DriveItem>, Option<(String, String)>, bool)> {
    let cursor = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        drive::resume_shared_cursor(&conn, email, drive_id)?
    };

    // First sync / 410 reset: the whole drive re-enumerated and reconciled against what is already
    // indexed for it + a fresh baseline cursor. Reconciled, not hand-built `Add`s — on a 410 reset the
    // known set is fully populated, so files deleted (or edited) while the cursor was dead are only
    // seen by diffing. Also reports whether the enumeration was truncated (⇒ don't baseline the cursor
    // yet — retry next pass; and `drive_baseline_items` withholds the deletions too).
    async fn baseline(
        app: &AppHandle,
        token_key: &str,
        drive_id: &str,
        cancel: connector_sync::Cancel<'_>,
    ) -> Result<(Vec<DriveItem>, String, bool)> {
        let (files, truncated) =
            drive::enumerate_shared(token_key, drive_id, None, &[], cancel).await?;
        let new_cursor = drive::start_page_token(token_key, Some(drive_id)).await?;
        let known = {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            drive::known_shared(&conn, drive_id)?
        };
        let items = drive_baseline_items(files, known, truncated, |file_id| {
            drive::shared_source_id(drive_id, file_id)
        });
        Ok((items, new_cursor, truncated))
    }

    // A truncated *baseline enumeration* indexes what it gathered but withholds the cursor (a partial
    // re-list can't be baselined), so the next sync re-enumerates. The delta branch below, by contrast,
    // advances even when truncated — its page token is resumable (F-30).
    let baseline_cursor =
        |truncated: bool, c: String| (!truncated).then(|| (drive_id.to_string(), c));

    let cursor = match cursor {
        None => {
            let (items, c, truncated) = baseline(app, token_key, drive_id, cancel).await?;
            return Ok((items, baseline_cursor(truncated, c), truncated));
        }
        Some(c) => c,
    };

    let (changes, new_cursor, truncated) =
        match drive::list_shared_changes(token_key, drive_id, &cursor, cancel).await {
            Ok(v) => v,
            Err(e) if drive::is_cursor_expired(&e) => {
                let (items, c, truncated) = baseline(app, token_key, drive_id, cancel).await?;
                return Ok((items, baseline_cursor(truncated, c), truncated));
            }
            Err(e) => return Err(e),
        };

    let mut items: Vec<DriveItem> = Vec::with_capacity(changes.len());
    for change in &changes {
        let source_id = drive::shared_source_id(drive_id, &change.file_id);
        let known = {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            drive::read_item_state(&conn, &source_id)?.is_some()
        };
        if let Some(event) = drive::map_shared_change(change, drive_id, known) {
            items.push(DriveItem::Reconciled {
                source_id,
                event,
                file: change.file.clone(),
            });
        }
    }
    let named: std::collections::HashSet<String> = changes
        .iter()
        .map(|c| drive::shared_source_id(drive_id, &c.file_id))
        .collect();
    items.extend(
        refetch_moved(
            app,
            token_key,
            &drive::shared_source_id(drive_id, ""),
            &named,
        )
        .await,
    );
    // Delta feed: advance the (possibly intermediate) cursor even when truncated — resumable checkpoint,
    // explicit removes only, so it drains a big backlog across passes instead of re-fetching the head.
    Ok((items, Some((drive_id.to_string(), new_cursor)), truncated))
}

/// How many moved rows one pass of a changes-feed namespace reads again ([`refetch_moved`]): a heal
/// of thousands spreads over passes instead of holding one up.
const REFETCH_MOVED_PER_PASS: usize = 50;

/// The rows under `prefix` a namespace move left without a content hash, fetched again, at most
/// [`REFETCH_MOVED_PER_PASS`] a pass and taken in turn ([`drive::take_moved_rows`], #1211). The move
/// cleared the hash so the next read re-embeds the row and re-salts its `content_hash` with the id it
/// holds; a corpus re-enumerated every pass reads it then, but the changes feed names only files that
/// change, so without this a moved row whose file never changes kept an index the reader calls out of
/// date. `named` are the ids this pass's own feed already names: their feed item settles them, and a
/// second item after it would undo a removal. A file Drive no longer has (404) or has in the trash is
/// a `Delete`, as the feed reads a trashed file, so it leaves the queue as `source_missing`; any other
/// failure is logged, counted against the row and tried again on a later pass
/// ([`drive::moved_row_event`]), until its reads have failed [`drive::MOVED_REFETCH_TRIES`] times.
async fn refetch_moved(
    app: &AppHandle,
    token_key: &str,
    prefix: &str,
    named: &std::collections::HashSet<String>,
) -> Vec<DriveItem> {
    let ids = {
        let state = app.state::<AppState>();
        let conn = state.conn();
        match conn.and_then(|c| drive::take_moved_rows(&c, prefix, REFETCH_MOVED_PER_PASS, named)) {
            Ok(ids) => ids,
            Err(e) => {
                eprintln!("drive: moved rows were not read again this pass ({e})");
                return Vec::new();
            }
        }
    };
    let mut items = Vec::with_capacity(ids.len());
    for source_id in ids {
        let Some((_, file_id)) = source_id.rsplit_once(':') else {
            continue;
        };
        let fetched = drive::fetch_file(token_key, file_id).await;
        match drive::moved_row_event(&source_id, fetched) {
            Some((event, file)) => items.push(DriveItem::Reread {
                source_id,
                event,
                file,
            }),
            None => {
                let state = app.state::<AppState>();
                let counted = state
                    .conn()
                    .and_then(|conn| drive::moved_row_failed(&conn, &source_id));
                if let Err(e) = counted {
                    eprintln!("drive: a moved row's failed read was not counted ({e})");
                }
            }
        }
    }
    items
}

/// Gather the account's **Shared with me** work. Lists the picked shared roots (or all, when the scope
/// carries no explicit list), and for each root this account OWNS (first-come via
/// `claim_or_skip_swm_root`, so a root shared with two connected accounts is indexed once) enumerates
/// its files — a folder root walked recursively, a shortcut resolved to its target, a single file
/// indexed on its own — and reconciles them under the root's own account-independent
/// `gdrive:swm:<rootId>:` namespace (no cursor). Legacy leaked rows are adopted in place first
/// ([`drive::adopt_legacy_swm_row`]). Returns the items plus whether any enumeration was incomplete
/// (⇒ no reconcile deletions for the affected root).
async fn gather_shared_with_me(
    app: &AppHandle,
    token_key: &str,
    email: &str,
    picked: Option<&[String]>,
    cancel: connector_sync::Cancel<'_>,
) -> Result<(Vec<DriveItem>, bool)> {
    let (roots, mut truncated) = drive::list_swm_roots(token_key, cancel).await?;
    let picked_set: Option<std::collections::HashSet<&str>> =
        picked.map(|ids| ids.iter().map(String::as_str).collect());

    let mut items: Vec<DriveItem> = Vec::new();
    for root in &roots {
        // Honour the pick list (`None` = every shared root).
        if picked_set
            .as_ref()
            .is_some_and(|s| !s.contains(root.id.as_str()))
        {
            continue;
        }
        // Claim ownership; a root already owned by another connected account is indexed there — skip.
        let owns = {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            drive::claim_or_skip_swm_root(&conn, email, &root.id, &root.name)?
        };
        if !owns {
            continue;
        }
        let (listed, root_truncated) = drive::enumerate_swm_root(token_key, root, cancel).await?;
        truncated |= root_truncated;
        // A file you OWN, found inside a folder someone shared with you, belongs to My Drive — which
        // has been indexing it all along. Keeping it here is what produced two documents for one file
        // (#700). Split it out BEFORE anything else touches the page: the adopt below would otherwise
        // re-key the My-Drive row INTO this namespace, whereupon the baseline re-adds it.
        let (files, owned) = drive::split_swm_descent(listed);
        // Adopt any legacy My-Drive-namespaced rows for these files, THEN read the root's known set —
        // so an adopted row is already in that set and reconciles as an Update, not a re-ingest. The
        // owned files split off above are resolved in the same pass and under the same guard, and
        // both are carried into the manifest there. While a Rebuild runs nothing moves and the root
        // waits for the next pass, flagged incomplete so nothing is inferred from its absence.
        let Some(known) = drive::settle_swm_root(
            app.state::<AppState>().inner(),
            email,
            &root.id,
            &files,
            &owned,
        )?
        else {
            truncated = true;
            continue;
        };
        let root_id = root.id.clone();
        let mut recon = drive_baseline_items(files, known, root_truncated, |file_id| {
            drive::swm_source_id(&root_id, file_id)
        });
        items.append(&mut recon);
    }

    // Heal roots whose share was REVOKED. A revoked root simply vanishes from `list_swm_roots`, so
    // the loop above never visits it, no reconcile runs for it, and its documents sat at
    // `source_state = 'ok'` with stale content forever — a later body fetch would just 403. Diff what
    // this account owns against what the listing actually returned and release the difference;
    // `release_swm_root` already drops the access row and soft-flags the items `unreachable` when no
    // other connected account can still reach them. Soft only: nothing is deleted, and re-sharing
    // restores it on the next sync.
    //
    // Gated on `!truncated` — the F-30 rule. A partial listing (a page guard trip, a tolerated
    // 403/404 mid-walk) is NOT evidence that the missing roots are gone, and acting on one would
    // mass-flag a perfectly healthy corpus.
    if !truncated {
        let live: std::collections::HashSet<&str> = roots.iter().map(|r| r.id.as_str()).collect();
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        for owned in drive::owned_swm_roots(&conn, email)? {
            // A root the user simply unpicked is handled by `set_scope`; only act on ones this
            // account still believes it indexes but Drive no longer offers at all.
            if !live.contains(owned.as_str()) {
                drive::release_swm_root(&conn, email, &owned)?;
            }
        }
    }

    Ok((items, truncated))
}

/// Whether a folder-scoped listing got an answer out of Google, which proves the sign-in. Choosing
/// folders with none chosen asks for nothing, and folders that are all missing list nothing.
fn listing_answered(folders: &[String], root_files: bool, empty: bool, truncated: bool) -> bool {
    let asked = !folders.is_empty() || root_files;
    asked && !(empty && truncated)
}

/// What came of the shared drives that refused PM in one pass ([`settle_refused`]).
#[derive(Default)]
struct Settled {
    auth_failed: bool,
    err: Option<Error>,
    incomplete: bool,
    notes: Vec<CloudSyncIssue>,
}

/// Judge each refused shared drive ([`drive::judge_shared_refusal`]) and release the lost ones. `None`
/// beside a selection: Google answered, and not one of the folders chosen in that drive could be opened.
fn settle_refused(
    conn: &Connection,
    email: &str,
    refused: Vec<(&drive::SharedSelection, Option<Error>)>,
    answered: bool,
    listing: &Result<(Vec<drive::SharedDrive>, bool)>,
) -> Result<Settled> {
    let mut out = Settled::default();
    for (sel, err) in refused {
        let reason = match drive::judge_shared_refusal(&sel.drive_id, answered, listing) {
            drive::SharedRefusal::Account => {
                out.auth_failed = true;
                out.err = err.or(out.err);
                continue;
            }
            drive::SharedRefusal::Lost => {
                drive::lose_shared_drive(conn, email, &sel.drive_id)?;
                "This account can't open this shared drive any more. You may have left it, or it was \
                 deleted. Its files stay findable here. To stop PM looking for it, untick it in \
                 Connectors."
            }
            // The drive is on the account's list, or the list didn't come. Nothing is removed, and the
            // other drives keep what they synced.
            drive::SharedRefusal::NotNow if err.is_some() => {
                "Google didn't let PM read this shared drive this time. Nothing was removed; PM tries \
                 again at the next sync."
            }
            drive::SharedRefusal::NotNow if listing.is_ok() => {
                "A folder you chose in this shared drive can't be opened any more. Choose its folders \
                 again in Connectors."
            }
            drive::SharedRefusal::NotNow => {
                out.incomplete = true;
                continue;
            }
        };
        out.notes.push(CloudSyncIssue {
            name: sel.name.clone(),
            reason: reason.to_string(),
        });
    }
    Ok(out)
}

/// The Google Drive connector's [`CloudDriver`] — see [`crate::commands::sync_drive`] /
/// [`crate::commands::resume_drive_sync`]. Honours each account's scope: **My Drive** (on by default)
/// uses the efficient delta cursor (first sync enumerates everything, later syncs the changes feed);
/// **shared drives** the account opted into are re-enumerated + reconciled each pass (whole drive, or
/// selected folders), de-duplicated across accounts via `claim_or_skip_shared_drive`.
#[derive(Clone, Copy)]
struct DriveDriver {
    /// Whether this pass also re-walks "Shared with me".
    ///
    /// Every other Drive corpus rides a `changes.list` delta cursor: one cheap call that returns an
    /// empty page when nothing moved, so polling it often costs almost nothing. Shared-with-me has
    /// no cursor — Google exposes no delta for it — so each pass RE-ENUMERATES every picked root and
    /// reconciles it. That is fine on the sync button and too heavy to repeat every few minutes, so
    /// the background poller runs it on a much longer cadence and asks for it explicitly.
    ///
    /// A manual sync always passes true: someone who pressed the button wants everything looked at.
    include_shared_with_me: bool,
}

impl CloudDriver for DriveDriver {
    type File = drive::DriveFile;
    type Item = DriveItem;
    type FolderCache = DriveFolderCache;

    /// A follow-up sweep always re-walks Shared with me.
    ///
    /// Only the background poller ever opts out, and the requests folded into a running run are not
    /// recorded with the options they were made under — so a user's "Sync now" landing mid-poll would
    /// otherwise be answered by a sweep that silently skips the corpus they pressed the button for,
    /// with no sign anything was left out. Widening is a superset, so the poller's own folded-in
    /// request loses nothing by being answered more thoroughly, and this only costs the extra
    /// enumeration when a pass outlives the poll interval — which is exactly when it is warranted.
    fn for_pass(&self, rerun: bool) -> Self {
        Self {
            include_shared_with_me: self.include_shared_with_me || rerun,
        }
    }

    const PENDING_KEY: &'static str = DRIVE_SYNC_PENDING_KEY;
    const EVENT_NAME: &'static str = "drive://sync";
    const SOURCE_KIND: &'static str = "gdrive";
    const PROVIDER_LABEL: &'static str = "Drive";

    fn snapshot(state: &AppState) -> &Mutex<crate::CloudSyncState> {
        &state.drive_sync
    }
    fn cancel_flag(state: &AppState) -> &AtomicBool {
        &state.drive_sync_cancel
    }

    fn account_emails(conn: &Connection) -> Result<Vec<String>> {
        Ok(drive::list_accounts(conn)?
            .into_iter()
            .map(|a| a.email)
            .collect())
    }
    fn read_item_state(
        conn: &Connection,
        source_id: &str,
    ) -> Result<Option<index_only::ItemState>> {
        drive::read_item_state(conn, source_id)
    }
    fn still_reached(conn: &Connection, email: &str, source_id: &str) -> Result<bool> {
        drive::still_reached(conn, email, source_id)
    }
    fn set_error_state(conn: &Connection, email: &str) -> Result<()> {
        drive::set_state(conn, email, "error")
    }
    fn finalize_or_flag(
        conn: &Connection,
        work: &AccountWork<DriveItem>,
        account_failed: bool,
    ) -> Result<()> {
        drive::finalize_or_flag(
            conn,
            &work.email,
            account_failed,
            work.new_cursor.as_deref(),
            &work.extra_cursors,
        )
    }
    fn file_name(file: &drive::DriveFile) -> String {
        file.name.clone()
    }
    fn kind_and_version(file: &drive::DriveFile) -> (Option<String>, Option<String>) {
        (
            crate::commands::shown_ext(&file.name, &file.mime_type),
            file.content_hash(),
        )
    }
    fn is_item_gone(err: &Error) -> bool {
        drive::is_item_forbidden_or_missing(err)
    }

    async fn gather_account(
        &self,
        app: &AppHandle,
        email: String,
    ) -> Result<(AccountWork<DriveItem>, Option<Error>)> {
        let token_key = drive::account_token_key(&email);
        let scope = {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            drive::get_scope(&conn, &email)?
        };
        // The same flag phase 1 and phase 2 read between accounts, handed DOWN into every listing so a
        // Stop lands inside the walk (#699). A trip returns what was gathered flagged truncated, which
        // withholds this account's cursor and its reconcile deletions — see [`drive_baseline_items`].
        let cancel = || sync_cancelled::<Self>(app);

        let mut items: Vec<DriveItem> = Vec::new();
        let mut new_cursor: Option<String> = None;
        let mut extra_cursors: Vec<(String, String)> = Vec::new();
        let mut auth_failed = false;
        let mut coverage_incomplete = false;
        let mut last_err: Option<Error> = None;
        let mut notes: Vec<CloudSyncIssue> = Vec::new();
        // Whether anything of this account listed: the proof that its sign-in is good, which a refusal
        // from one shared drive is weighed against.
        let mut answered = false;

        // --- My Drive. Whole-drive uses the cheap delta cursor; folder-scoped re-enumerates +
        // reconciles (like a folder-scoped shared drive), advancing no cursor. ---
        if scope.my_drive {
            match scope.my_drive_folders.as_deref() {
                Some(folders) => {
                    match gather_my_drive_folders(
                        app,
                        &token_key,
                        &email,
                        folders,
                        &scope.my_drive_exclude,
                        scope.my_drive_include_root_files,
                        &cancel,
                    )
                    .await
                    {
                        Ok((mut recon, truncated)) => {
                            answered |= listing_answered(
                                folders,
                                scope.my_drive_include_root_files,
                                recon.is_empty(),
                                truncated,
                            );
                            items.append(&mut recon);
                            coverage_incomplete |= truncated;
                        }
                        Err(e) => {
                            if drive::is_auth_failure(&e) {
                                auth_failed = true;
                            }
                            last_err = Some(e);
                        }
                    }
                }
                None => {
                    let cursor = {
                        let state = app.state::<AppState>();
                        let conn = state.conn()?;
                        drive::resume_cursor(&conn, &email)?
                    };
                    // The 2nd element is the cursor to PERSIST: `None` = withhold, `Some` = advance. The
                    // changes feed advances even when truncated — its page token is a resumable
                    // checkpoint and the feed has no absence-inferred deletes, so it drains a big backlog
                    // across passes instead of re-fetching the same head forever. A re-baseline
                    // ([`baseline_my_drive`]) withholds on truncation instead, and reconciles rather
                    // than re-adding — the only way a change made while the cursor was dead is seen.
                    let outcome: Result<(Vec<DriveItem>, Option<String>, bool)> =
                        if cursor.is_none() {
                            baseline_my_drive(app, &token_key, &email, &cancel).await
                        } else {
                            match drive::list_changes(
                                &token_key,
                                cursor.as_deref().unwrap_or(""),
                                &cancel,
                            )
                            .await
                            {
                                Ok((changes, c, truncated)) => {
                                    let named: std::collections::HashSet<String> = changes
                                        .iter()
                                        .map(|c| drive::source_id_for(&email, &c.file_id))
                                        .collect();
                                    let mut my_items: Vec<DriveItem> =
                                        changes.into_iter().map(DriveItem::Changed).collect();
                                    my_items.extend(
                                        refetch_moved(
                                            app,
                                            &token_key,
                                            &drive::source_id_for(&email, ""),
                                            &named,
                                        )
                                        .await,
                                    );
                                    Ok((my_items, Some(c), truncated))
                                }
                                Err(e) if drive::is_cursor_expired(&e) => {
                                    baseline_my_drive(app, &token_key, &email, &cancel).await
                                }
                                Err(e) => Err(e),
                            }
                        };
                    match outcome {
                        Ok((mut my_items, persist_cursor, truncated)) => {
                            answered = true;
                            items.append(&mut my_items);
                            new_cursor = persist_cursor;
                            coverage_incomplete |= truncated;
                        }
                        Err(e) => {
                            if drive::is_auth_failure(&e) {
                                auth_failed = true;
                            }
                            last_err = Some(e);
                        }
                    }
                }
            }
        }

        // --- shared drives. Skip if the account already auth-failed (same token). Shared drives are
        // de-duplicated across accounts: `claim_or_skip_shared_drive` records this account's access and
        // tells us whether it OWNS the drive (the first account to sync it does). A drive owned by
        // another account is skipped here — that owner already indexes it (the scope UI greys it out).
        // Whole-drive selections return an advanced cursor to persist; folder-scoped ones return None. ---
        if !auth_failed {
            // Drives Google refused, and folder choices in which it found not one folder. Judged after
            // the rest has had its say, so that one lost drive never speaks for the account.
            let mut refused: Vec<(&drive::SharedSelection, Option<Error>)> = Vec::new();
            for sel in &scope.shared {
                let owns = {
                    let state = app.state::<AppState>();
                    let conn = state.conn()?;
                    drive::claim_or_skip_shared_drive(&conn, &email, &sel.drive_id, &sel.name)?
                };
                if !owns {
                    continue;
                }
                match gather_shared(app, &token_key, &email, sel, &cancel).await {
                    Ok((recon, _, true))
                        if recon.is_empty() && sel.folders.is_some() && !cancel() =>
                    {
                        refused.push((sel, None));
                    }
                    Ok((mut recon, cursor, truncated)) => {
                        answered |= match sel.folders.as_deref() {
                            Some(folders) => listing_answered(
                                folders,
                                sel.include_root_files,
                                recon.is_empty(),
                                truncated,
                            ),
                            None => true,
                        };
                        items.append(&mut recon);
                        coverage_incomplete |= truncated;
                        // A truncated shared drive returns no cursor, so nothing is pushed here — it
                        // retries next pass rather than baselining past unlisted files (F-30).
                        if let Some(advanced) = cursor {
                            extra_cursors.push(advanced);
                        }
                    }
                    Err(e) if drive::is_item_forbidden_or_missing(&e) => {
                        refused.push((sel, Some(e)));
                    }
                    Err(e) => {
                        if drive::is_auth_failure(&e) {
                            auth_failed = true;
                        }
                        last_err = Some(e);
                        if auth_failed {
                            break;
                        }
                    }
                }
            }
            if !refused.is_empty() && !auth_failed {
                let listing = drive::shared_drive_listing(&token_key).await;
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                let settled = settle_refused(&conn, &email, refused, answered, &listing)?;
                auth_failed = settled.auth_failed;
                last_err = settled.err.or(last_err);
                coverage_incomplete |= settled.incomplete;
                notes.extend(settled.notes);
            }
        }

        // --- Shared with me: files/folders granted directly to the account, indexed under their own
        // account-independent `gdrive:swm:<rootId>:` namespace and de-duplicated across accounts via
        // `claim_or_skip_swm_root` (the same ownership model as shared drives). Re-enumerated +
        // reconciled per picked root each pass, no cursor. Skipped if the account already auth-failed. ---
        if scope.shared_with_me && self.include_shared_with_me && !auth_failed {
            match gather_shared_with_me(
                app,
                &token_key,
                &email,
                scope.shared_with_me_roots.as_deref(),
                &cancel,
            )
            .await
            {
                Ok((mut recon, truncated)) => {
                    items.append(&mut recon);
                    coverage_incomplete |= truncated;
                }
                Err(e) => {
                    if drive::is_auth_failure(&e) {
                        auth_failed = true;
                    }
                    last_err = Some(e);
                }
            }
        }

        // A soft (non-auth) gather error means the delta/reconcile may be incomplete — flag it so
        // phase 2 holds this account's cursor (F-29). Auth failures are carried separately.
        let gather_failed = last_err.is_some() && !auth_failed;
        Ok((
            AccountWork {
                email,
                token_key,
                items,
                new_cursor,
                extra_cursors,
                auth_failed,
                coverage_incomplete,
                gather_failed,
                notes,
            },
            last_err,
        ))
    }

    fn resolve_item<'a>(
        &self,
        app: &AppHandle,
        email: &str,
        item: &'a DriveItem,
    ) -> Result<Resolved<'a, drive::DriveFile>> {
        Ok(match item {
            DriveItem::Changed(change) => {
                let sid = drive::source_id_for(email, &change.file_id);
                let known = {
                    let state = app.state::<AppState>();
                    let conn = state.conn()?;
                    drive::read_item_state(&conn, &sid)?.is_some()
                };
                match drive::map_change(change, email, known) {
                    Some(ev) => Resolved::Process {
                        file: change.file.as_ref(),
                        source_id: sid,
                        event: ev,
                    },
                    None => Resolved::Skip,
                }
            }
            // A reconciled enumeration: the event (Add/Update/Delete) is already built.
            DriveItem::Reconciled {
                source_id,
                event,
                file,
            } => Resolved::Process {
                file: file.as_ref(),
                source_id: source_id.clone(),
                event: event.clone(),
            },
            DriveItem::Reread {
                source_id,
                event,
                file,
            } => {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                resolve_reread(&conn, source_id, event, file.as_ref())?
            }
        })
    }

    fn item_failed(conn: &Connection, item: &DriveItem) -> Result<()> {
        match item {
            DriveItem::Reread { source_id, .. } => drive::moved_row_failed(conn, source_id),
            _ => Ok(()),
        }
    }

    async fn fetch_body(
        state: &AppState,
        token_key: &str,
        file: &drive::DriveFile,
    ) -> Result<Option<ReadText>> {
        let how = How::for_index(Choices::read(&*state.conn()?)?);
        drive::fetch_body(state, token_key, file, &how).await
    }

    async fn make_pointer(
        &self,
        token_key: &str,
        file: &drive::DriveFile,
        source_id: String,
        read: ReadText,
        cache: &mut DriveFolderCache,
    ) -> index_only::PointerInput {
        // Snapshot the parent-folder name and the trail above it (both cached per pass) alongside the
        // body — plain context, resolved off the file's first `parents` entry, never chunked.
        let (folder_name, folder_path) = drive_folder_context(token_key, file, cache).await;
        file.pointer(source_id, read, folder_name, folder_path)
    }

    async fn refresh_facts(
        &self,
        token_key: &str,
        file: &drive::DriveFile,
        stored: &index_only::StoredFolderContext,
        cache: &mut DriveFolderCache,
    ) -> index_only::SourceFacts {
        // The folder context is the only thing here that costs requests, so it is fetched only when
        // there is a reason to: the file has genuinely moved, or PM has no trail for it yet (every
        // item indexed before #736, which is how they come to have one at all — there is no backfill).
        // Everything else — owner, last editor, created, size, modified — is already on the listing
        // payload PM has in hand.
        let moved = file.parent_id.as_deref() != stored.parent_folder_id.as_deref();
        if !moved && stored.has_trail {
            return file.source_facts(None, None);
        }
        let (folder_name, folder_path) = drive_folder_context(token_key, file, cache).await;
        // The name goes back whenever the climb produced one, moved or not. It used to be withheld
        // unless `moved`, on the reasoning that an unmoved file keeps the name PM already stored —
        // true, but only as long as this branch is reached ONLY when the file moved, and it is also
        // reached for every item that has no trail yet. `refresh_source_facts` writes a column only
        // when the value actually differs, so re-reporting an unchanged name costs nothing, and
        // reporting it covers a folder that was renamed in Drive without anything moving.
        file.source_facts(folder_name, folder_path)
    }
}

/// The folder name and the folder trail for one Drive file.
///
/// A file Drive reports no parent for sits at the top of its corpus — `parents` is explicitly asked
/// for in [`drive::FILE_FIELDS`], so its absence is an answer rather than a silence — and an empty
/// trail is how that is recorded, distinct from the `None` that means PM has not looked.
///
/// The NAME is the last segment of the trail rather than a lookup of its own. It is the same folder
/// asked about twice, so this is not only one fewer request on the failure path — it is what makes
/// "the name and the trail can never disagree about what a folder is called" true by construction
/// instead of by both of them happening to consult the same memo.
async fn drive_folder_context(
    token_key: &str,
    file: &drive::DriveFile,
    cache: &mut DriveFolderCache,
) -> (Option<String>, Option<Vec<String>>) {
    match file.parent_id.as_deref() {
        Some(pid) => {
            let trail = resolve_folder_path(token_key, pid, cache).await;
            let name = trail.as_ref().and_then(|t| t.last().cloned());
            (name, trail)
        }
        None => (None, Some(Vec::new())),
    }
}

// --- OneDrive driver -----------------------------------------------------------------------------

/// One unit of OneDrive sync work for an account, gathered off the lock in phase 1.
enum OneDriveItem {
    /// A whole-drive incremental delta entry → mapped via `map_change` in phase 2.
    Delta(onedrive::DriveDelta),
    /// An enumeration reconciled against what is already indexed, with its event pre-built
    /// (`Add`/`Update`/`Delete`) — a folder-scoped listing or a whole-drive re-baseline
    /// (see [`onedrive_baseline_items`]).
    Reconciled {
        source_id: String,
        event: index_only::ChangeEvent,
        item: Option<onedrive::DriveItem>,
    },
}

/// Map a reconcile-plan entry ([`index_only::reconcile_enumeration`]) onto this connector's work item
/// — the enumerated item rides along so phase 2 can fetch a body on `Add`/`Update`. The OneDrive twin
/// of [`drive_reconciled`].
fn onedrive_reconciled(r: index_only::ReconcileItem<onedrive::DriveItem>) -> OneDriveItem {
    OneDriveItem::Reconciled {
        source_id: r.source_id,
        event: r.event,
        item: r.payload,
    }
}

/// Plan one OneDrive enumeration against what is already indexed for the account — the twin of
/// [`drive_baseline_items`], and for the same reason: the whole-drive re-baseline used to hand-build an
/// `Add` per enumerated item, and `react(Add, Some(ok))` is a `Noop`, so nothing that happened while
/// the delta cursor was dead (a deletion OR an edit) was ever noticed.
fn onedrive_baseline_items(
    files: Vec<onedrive::DriveItem>,
    known: impl Into<index_only::Known>,
    truncated: bool,
    source_id_of: impl Fn(&str) -> String,
) -> Vec<OneDriveItem> {
    index_only::reconcile_enumeration(files, known, !truncated, source_id_of)
        .into_iter()
        .map(onedrive_reconciled)
        .collect()
}

/// Folder-scoped reconcile for OneDrive: enumerate the selected folders live and diff against the
/// account's currently-healthy items. Present+known → `Update` (catches edits); present+new/missing →
/// `Add` (ingests, or reactivates a folder removed then re-added); known-but-absent → `Delete`. Reads
/// the known set under a brief lock; the enumeration itself is off the lock.
async fn gather_onedrive_folders(
    app: &AppHandle,
    token_key: &str,
    email: &str,
    folders: &[String],
    exclude: &[String],
    cancel: connector_sync::Cancel<'_>,
) -> Result<(Vec<OneDriveItem>, bool)> {
    let (items, truncated) =
        onedrive::enumerate_folders(token_key, folders, exclude, cancel).await?;
    let known = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        onedrive::known(&conn, email)?
    };
    let work = onedrive_baseline_items(items, known, truncated, |id| {
        onedrive::source_id_for(email, id)
    });
    Ok((work, truncated))
}

/// Re-baseline **the whole drive**: the no-token `/root/delta` returns the full enumeration plus a
/// fresh delta link in one walk, and the enumeration is reconciled against the account's
/// currently-healthy items rather than replayed as `Add`s. Reached on a first sync and on a 410
/// `resyncRequired` — the second runs against a fully-populated known set, so a file deleted (or
/// edited) while the cursor was dead is only seen by diffing.
///
/// The returned link is always persisted, exactly as before: on a clean walk it is the true
/// `@odata.deltaLink`, and on a truncated one the last `@odata.nextLink`, itself resumable. Note the
/// consequence, which Drive does not share: a truncated re-baseline reconciles with `complete = false`
/// (no deletions) and the NEXT pass reads its cursor as an incremental delta, so gap deletions are
/// caught only when a re-baseline completes in one pass. Conservative under F-30 by design.
async fn baseline_onedrive(
    app: &AppHandle,
    token_key: &str,
    email: &str,
    cancel: connector_sync::Cancel<'_>,
) -> Result<(Vec<OneDriveItem>, String, bool)> {
    let (deltas, link, truncated) = onedrive::list_delta(token_key, None, cancel).await?;
    // A no-token delta carries no tombstones, so the live-file payloads ARE the enumeration.
    let files: Vec<onedrive::DriveItem> = deltas.into_iter().filter_map(|d| d.file).collect();
    let known = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        onedrive::known(&conn, email)?
    };
    let items = onedrive_baseline_items(files, known, truncated, |id| {
        onedrive::source_id_for(email, id)
    });
    Ok((items, link, truncated))
}

/// The OneDrive connector's [`CloudDriver`] (the Microsoft sibling of [`DriveDriver`]). The whole drive
/// uses the efficient Graph delta cursor (first sync enumerates everything, later syncs apply only
/// changes); a folder-scoped account is re-enumerated + reconciled each pass. No shared-drive concept,
/// so `extra_cursors` stays empty.
#[derive(Clone, Copy)]
struct OneDriveDriver;

impl CloudDriver for OneDriveDriver {
    type File = onedrive::DriveItem;
    type Item = OneDriveItem;
    type FolderCache = ();

    const PENDING_KEY: &'static str = ONEDRIVE_SYNC_PENDING_KEY;
    const EVENT_NAME: &'static str = "onedrive://sync";
    const SOURCE_KIND: &'static str = "onedrive";
    const PROVIDER_LABEL: &'static str = "OneDrive";

    fn snapshot(state: &AppState) -> &Mutex<crate::CloudSyncState> {
        &state.onedrive_sync
    }
    fn cancel_flag(state: &AppState) -> &AtomicBool {
        &state.onedrive_sync_cancel
    }

    fn account_emails(conn: &Connection) -> Result<Vec<String>> {
        Ok(onedrive::list_accounts(conn)?
            .into_iter()
            .map(|a| a.email)
            .collect())
    }
    fn read_item_state(
        conn: &Connection,
        source_id: &str,
    ) -> Result<Option<index_only::ItemState>> {
        onedrive::read_item_state(conn, source_id)
    }
    fn set_error_state(conn: &Connection, email: &str) -> Result<()> {
        onedrive::sign_in_failed(conn, email)
    }
    fn finalize_or_flag(
        conn: &Connection,
        work: &AccountWork<OneDriveItem>,
        account_failed: bool,
    ) -> Result<()> {
        onedrive::finalize_or_flag(
            conn,
            &work.email,
            account_failed,
            work.new_cursor.as_deref(),
        )
    }
    fn file_name(file: &onedrive::DriveItem) -> String {
        file.name.clone()
    }
    fn kind_and_version(file: &onedrive::DriveItem) -> (Option<String>, Option<String>) {
        (
            crate::commands::shown_ext(&file.name, &file.mime_type),
            file.content_hash(),
        )
    }
    fn is_item_gone(err: &Error) -> bool {
        onedrive::is_item_unfetchable(err)
    }

    async fn gather_account(
        &self,
        app: &AppHandle,
        email: String,
    ) -> Result<(AccountWork<OneDriveItem>, Option<Error>)> {
        let token_key = onedrive::account_token_key(&email);
        let scope = {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            onedrive::get_scope(&conn, &email)?
        };

        // See the Drive driver: the same cancel flag phase 1 reads between accounts, handed down into
        // the listings so a Stop lands inside the walk (#699).
        let cancel = || sync_cancelled::<Self>(app);

        let mut items: Vec<OneDriveItem> = Vec::new();
        let mut new_cursor: Option<String> = None;
        let mut auth_failed = false;
        let mut coverage_incomplete = false;
        let mut last_err: Option<Error> = None;

        match scope.folders.as_deref() {
            // Folder-scoped: re-enumerate selected folders + reconcile (no cursor).
            Some(folders) => {
                match gather_onedrive_folders(
                    app,
                    &token_key,
                    &email,
                    folders,
                    &scope.exclude,
                    &cancel,
                )
                .await
                {
                    Ok((mut recon, truncated)) => {
                        items.append(&mut recon);
                        coverage_incomplete |= truncated;
                    }
                    Err(e) => {
                        if onedrive::is_auth_failure(&e) {
                            auth_failed = true;
                        }
                        last_err = Some(e);
                    }
                }
            }
            // Whole drive: the Graph delta cursor. No cursor (or a 410 reset) re-baselines via the
            // no-token delta, reconciled against the known set ([`baseline_onedrive`]); otherwise pull
            // the incremental delta.
            None => {
                let cursor = {
                    let state = app.state::<AppState>();
                    let conn = state.conn()?;
                    onedrive::resume_cursor(&conn, &email)?
                };
                let outcome: Result<(Vec<OneDriveItem>, String, bool)> = match &cursor {
                    None => baseline_onedrive(app, &token_key, &email, &cancel).await,
                    Some(link) => match onedrive::list_delta(&token_key, Some(link), &cancel).await
                    {
                        Ok((deltas, link, truncated)) => Ok((
                            deltas.into_iter().map(OneDriveItem::Delta).collect(),
                            link,
                            truncated,
                        )),
                        Err(e) if onedrive::is_cursor_expired(&e) => {
                            baseline_onedrive(app, &token_key, &email, &cancel).await
                        }
                        Err(e) => Err(e),
                    },
                };
                match outcome {
                    Ok((mut its, link, truncated)) => {
                        items.append(&mut its);
                        // The delta cursor is always advanced — even a truncated walk hands back a
                        // resumable `@odata.nextLink`, so the next sync continues rather than re-fetching
                        // the same head forever. The feed's removes are explicit, so there's no
                        // absence-inferred deletion to guard against; a truncated pass is just flagged
                        // as still catching up (F-30 withholds only for enumerations).
                        new_cursor = Some(link);
                        coverage_incomplete |= truncated;
                    }
                    Err(e) => {
                        if onedrive::is_auth_failure(&e) {
                            auth_failed = true;
                        }
                        last_err = Some(e);
                    }
                }
            }
        }

        // A soft (non-auth) gather error means the delta/reconcile may be incomplete — flag it so
        // phase 2 holds this account's cursor (F-29). Auth failures are carried separately.
        let gather_failed = last_err.is_some() && !auth_failed;
        Ok((
            AccountWork {
                email,
                token_key,
                items,
                new_cursor,
                extra_cursors: Vec::new(),
                auth_failed,
                coverage_incomplete,
                gather_failed,
                notes: Vec::new(),
            },
            last_err,
        ))
    }

    fn resolve_item<'a>(
        &self,
        app: &AppHandle,
        email: &str,
        item: &'a OneDriveItem,
    ) -> Result<Resolved<'a, onedrive::DriveItem>> {
        Ok(match item {
            OneDriveItem::Delta(delta) => {
                let sid = onedrive::source_id_for(email, &delta.item_id);
                let known = {
                    let state = app.state::<AppState>();
                    let conn = state.conn()?;
                    onedrive::read_item_state(&conn, &sid)?.is_some()
                };
                match onedrive::map_change(delta, email, known) {
                    Some(ev) => Resolved::Process {
                        file: delta.file.as_ref(),
                        source_id: sid,
                        event: ev,
                    },
                    None => Resolved::Skip,
                }
            }
            OneDriveItem::Reconciled {
                source_id,
                event,
                item,
            } => Resolved::Process {
                file: item.as_ref(),
                source_id: source_id.clone(),
                event: event.clone(),
            },
        })
    }

    async fn fetch_body(
        state: &AppState,
        token_key: &str,
        file: &onedrive::DriveItem,
    ) -> Result<Option<ReadText>> {
        let how = How::for_index(Choices::read(&*state.conn()?)?);
        onedrive::fetch_body(state, token_key, file, &how).await
    }

    async fn make_pointer(
        &self,
        _token_key: &str,
        file: &onedrive::DriveItem,
        source_id: String,
        read: ReadText,
        _cache: &mut (),
    ) -> index_only::PointerInput {
        file.pointer(source_id, read)
    }

    async fn refresh_facts(
        &self,
        _token_key: &str,
        file: &onedrive::DriveItem,
        _stored: &index_only::StoredFolderContext,
        _cache: &mut (),
    ) -> index_only::SourceFacts {
        // Graph carries the parent folder's name inline, so unlike Drive there is nothing to resolve
        // and no reason to care whether the item moved — the answer is already in hand.
        //
        // It carries only the ONE name, though, so OneDrive contributes no folder trail (#736) and
        // its breadcrumb is that single folder. Graph does expose `parentReference.path`, which looks
        // like the whole answer — but nothing in this repo has seen a live response containing it,
        // and the one time PM put an unverified field name in a cloud request it took out every Drive
        // path in the app until #538. It stays out until a real response proves it.
        file.source_facts()
    }
}

// --- thin entry points the IPC-layer command wrappers call ---------------------------------------

/// The sync engine behind [`crate::commands::sync_drive`] / [`crate::commands::resume_drive_sync`].
///
/// `include_shared_with_me` is false only for the background poller's frequent passes — see
/// [`DriveDriver::include_shared_with_me`]. Every user-initiated sync passes true.
pub(crate) async fn drive_sync_core(
    app: &AppHandle,
    account: Option<String>,
    include_shared_with_me: bool,
    by: StartedBy,
) -> Result<usize> {
    run_cloud_sync(
        app,
        DriveDriver {
            include_shared_with_me,
        },
        account,
        by,
    )
    .await
}

/// The sync engine behind [`crate::commands::sync_onedrive`] / [`crate::commands::resume_onedrive_sync`].
pub(crate) async fn onedrive_sync_core(
    app: &AppHandle,
    account: Option<String>,
    by: StartedBy,
) -> Result<usize> {
    run_cloud_sync(app, OneDriveDriver, account, by).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The pass memo's key: one account's view of one folder id. Spelled out here because the pair
    /// IS the fix — the same id asked by two accounts is two different questions, since `drive.file`
    /// authority is granted per account.
    fn key(token: &str, id: &str) -> (String, String) {
        (token.to_string(), id.to_string())
    }

    /// A folder tree as seen by ONE account, seeded straight into the pass memo.
    ///
    /// This is what makes the climb testable without a network: [`resolve_folder`] answers from the
    /// cache when the key is present, so a fully-seeded map exercises every branch of the walk — and
    /// a deliberate `None` entry is exactly how a definitively unreachable folder behaves, since
    /// that is what gets memoised for one. A `Retry` is deliberately NOT representable here: it is
    /// never cached, which is the point of it.
    fn tree_for(token: &str, entries: &[(&str, &str, Option<&str>)]) -> DriveFolderCache {
        entries
            .iter()
            .map(|(id, name, parent)| {
                (
                    key(token, id),
                    Some(drive::FolderNode {
                        name: (*name).to_string(),
                        parent: parent.map(str::to_string),
                    }),
                )
            })
            .collect()
    }

    fn tree(entries: &[(&str, &str, Option<&str>)]) -> DriveFolderCache {
        tree_for("tok", entries)
    }

    #[tokio::test]
    async fn a_trail_climbs_to_the_root_and_reads_root_first() {
        // The whole feature in one assertion: `My Drive › Projects › PM`, built from the parent
        // links Drive already hands back, and ordered the way a person reads a path rather than the
        // way the climb walks it.
        let mut cache = tree(&[
            ("root", "My Drive", None),
            ("p", "Projects", Some("root")),
            ("pm", "PM", Some("p")),
        ]);
        assert_eq!(
            resolve_folder_path("tok", "pm", &mut cache).await,
            Some(vec![
                "My Drive".to_string(),
                "Projects".to_string(),
                "PM".to_string()
            ])
        );
        // And the leaf folder alone is a complete trail when it IS the root.
        assert_eq!(
            resolve_folder_path("tok", "root", &mut cache).await,
            Some(vec!["My Drive".to_string()])
        );
    }

    #[tokio::test]
    async fn a_share_boundary_ends_the_climb_without_inventing_what_is_above_it() {
        // The shared-with-me case, and the one that decides whether this feature can be trusted: the
        // folders above a shared root belong to someone else and are not readable by this account,
        // so the climb stops there and the VISIBLE remainder stands. Guessing at the hidden
        // ancestors would read as certainty about a path PM cannot see.
        let mut cache = tree(&[
            ("crisis", "crisis", Some("theirs")),
            ("guide", "study guide", Some("crisis")),
        ]);
        cache.insert(key("tok", "theirs"), None); // 403/404 — memoised as unreachable
        assert_eq!(
            resolve_folder_path("tok", "guide", &mut cache).await,
            Some(vec!["crisis".to_string(), "study guide".to_string()]),
        );
    }

    #[tokio::test]
    async fn a_folder_pm_cannot_read_at_all_yields_no_trail_rather_than_a_blank_one() {
        // Nothing visible means nothing to say. `None` leaves the stored trail alone (every write is
        // COALESCE'd), so an outage cannot erase a breadcrumb PM had already resolved.
        let mut cache: DriveFolderCache = DriveFolderCache::new();
        cache.insert(key("tok", "gone"), None);
        assert_eq!(resolve_folder_path("tok", "gone", &mut cache).await, None);
    }

    #[tokio::test]
    async fn a_parent_cycle_stops_instead_of_climbing_forever() {
        // Drive should not be able to produce one. If it ever does, a sync pass must not hang — and
        // the depth guard alone would still burn its whole budget on the same two folders.
        let mut cache = tree(&[("a", "A", Some("b")), ("b", "B", Some("a"))]);
        assert_eq!(
            resolve_folder_path("tok", "a", &mut cache).await,
            Some(vec!["B".to_string(), "A".to_string()]),
        );
    }

    #[tokio::test]
    async fn a_pathological_depth_is_capped() {
        // A bounded number of requests, whatever the tree does.
        let ids: Vec<String> = (0..MAX_FOLDER_DEPTH + 10)
            .map(|i| format!("f{i}"))
            .collect();
        let mut cache = DriveFolderCache::new();
        for (i, id) in ids.iter().enumerate() {
            cache.insert(
                key("tok", id),
                Some(drive::FolderNode {
                    name: format!("L{i}"),
                    parent: ids.get(i + 1).cloned(),
                }),
            );
        }
        let trail = resolve_folder_path("tok", "f0", &mut cache).await.unwrap();
        assert_eq!(trail.len(), MAX_FOLDER_DEPTH);
    }

    #[tokio::test]
    async fn one_account_s_refusal_does_not_answer_another_account_s_climb() {
        // `drive.file` authority is per-GRANT, so the same globally-unique folder id is a different
        // question depending on who is asking. Account A owns the tree and can read all of it;
        // account B has the leaf shared into it and nothing above. Keyed by id alone, whichever ran
        // first decided for both — and since a trail is written once and then trusted, the loser was
        // left with a plausible, complete-looking, permanently wrong breadcrumb.
        let mut cache = tree_for(
            "a@x.com",
            &[
                ("root", "My Drive", None),
                ("clients", "Clients", Some("root")),
                ("acme", "Acme", Some("clients")),
            ],
        );
        // B sees the leaf and is refused the folder above it.
        cache.extend(tree_for("b@x.com", &[("acme", "Acme", Some("clients"))]));
        cache.insert(key("b@x.com", "clients"), None);

        assert_eq!(
            resolve_folder_path("b@x.com", "acme", &mut cache).await,
            Some(vec!["Acme".to_string()]),
            "B sees only as far as its own grant reaches",
        );
        assert_eq!(
            resolve_folder_path("a@x.com", "acme", &mut cache).await,
            Some(vec![
                "My Drive".to_string(),
                "Clients".to_string(),
                "Acme".to_string()
            ]),
            "A's own grant still resolves the whole trail",
        );
    }

    #[test]
    fn only_a_definitive_refusal_is_an_answer_about_a_folder() {
        // The classifier behind the three-way lookup. A 403 that is Drive's usage-limit throttle
        // wears the same status code as a genuine permission denial, so it is asked about FIRST —
        // reading it as a denial is what would bake a truncated breadcrumb during a rate-limit
        // episode. Anything PM cannot place resolves to Retry, because asking twice costs one
        // request and being wrong costs a path that never corrects itself.
        use crate::error::Error;
        let retryable = [
            "Google API request failed (403 Forbidden): userRateLimitExceeded",
            "Google API request failed (429 Too Many Requests): rateLimitExceeded",
            "Google API request failed (500 Internal Server Error): backendError",
            "Google API request failed (503 Service Unavailable): ",
            "Google API request failed (400 Bad Request): invalid field selection",
            "error sending request for url",
        ];
        for msg in retryable {
            assert_eq!(
                drive::classify_folder_failure(&Error::Other(msg.into())),
                drive::FolderLookup::Retry,
                "{msg}",
            );
        }
        for msg in [
            "Google API request failed (403 Forbidden): insufficientFilePermissions",
            "Google API request failed (404 Not Found): File not found",
        ] {
            assert_eq!(
                drive::classify_folder_failure(&Error::Other(msg.into())),
                drive::FolderLookup::Unreachable,
                "{msg}",
            );
        }
    }

    #[test]
    fn a_download_is_read_by_what_its_name_or_its_type_says() {
        assert_eq!(staged_name("IMG_1.HEIC", "image/heif"), "IMG_1.HEIC");
        assert_eq!(staged_name("Scan 12", "application/pdf"), "Scan 12.pdf");
        assert_eq!(
            staged_name("20260312_0941", "image/jpeg"),
            "20260312_0941.jpg"
        );
        assert_eq!(staged_name("Plan v1.2", "image/png"), "Plan v1.2.png");
        assert_eq!(staged_name("old.doc", "application/msword"), "old.doc");
    }

    #[test]
    fn a_photo_without_text_is_neither_a_failure_nor_worth_a_line() {
        let eff = item_effect(ItemOutcome::PhotoWithoutText);
        assert_eq!((eff.skipped, eff.failed), (1, 0));
        assert!(!eff.records_issue && !eff.fails_account);
    }

    #[test]
    fn a_refused_shared_drive_is_settled_on_its_own() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let me = "me@example.com";
        drive::upsert_account(&conn, me, "Me").unwrap();
        let sel = |id: &str| drive::SharedSelection {
            drive_id: id.into(),
            name: format!("Drive {id}"),
            folders: None,
            exclude: Vec::new(),
            include_root_files: false,
        };
        let refusal = |code: u16| {
            Error::Google(crate::google_refusal::GoogleRefusal::new(
                reqwest::StatusCode::from_u16(code).unwrap(),
                "",
            ))
        };
        let (gone, kept, folders) = (sel("GONE"), sel("KEPT"), sel("FOLDERS"));
        for s in [&gone, &kept, &folders] {
            assert!(drive::claim_or_skip_shared_drive(&conn, me, &s.drive_id, &s.name).unwrap());
        }
        let on_list = |id: &str| drive::SharedDrive {
            id: id.into(),
            name: id.into(),
        };
        let listing = Ok((vec![on_list("KEPT"), on_list("FOLDERS")], false));
        let refused = vec![
            (&gone, Some(refusal(403))),
            (&kept, Some(refusal(404))),
            (&folders, None),
        ];
        let out = settle_refused(&conn, me, refused, false, &listing).unwrap();
        // The account goes on, and each drive is told apart.
        assert!(!out.auth_failed && out.err.is_none() && !out.incomplete);
        let said: Vec<(&str, bool, bool, bool)> = out
            .notes
            .iter()
            .map(|n| {
                (
                    n.name.as_str(),
                    n.reason.contains("untick it"),
                    n.reason.contains("tries again"),
                    n.reason.contains("Choose its folders again"),
                )
            })
            .collect();
        assert_eq!(
            said,
            [
                ("Drive GONE", true, false, false),
                ("Drive KEPT", false, true, false),
                ("Drive FOLDERS", false, false, true),
            ]
        );
        // Only the lost one was let go: another account may take it.
        let owned: Vec<String> = conn
            .prepare("SELECT drive_id FROM shared_drive_access ORDER BY drive_id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        assert_eq!(owned, ["FOLDERS", "KEPT"]);

        // Nothing answers, the list included: the sign-in, and nothing is let go.
        let none = Err(refusal(403));
        let refused = vec![(&kept, Some(refusal(403)))];
        let out = settle_refused(&conn, me, refused, false, &none).unwrap();
        assert!(out.auth_failed && out.err.is_some() && out.notes.is_empty());
    }

    #[test]
    fn a_listing_that_asked_for_nothing_proves_nothing() {
        let some = ["F1".to_string()];
        assert!(listing_answered(&some, false, false, true));
        assert!(listing_answered(&some, false, true, false));
        assert!(
            !listing_answered(&some, false, true, true),
            "every folder is missing"
        );
        assert!(
            !listing_answered(&[], false, true, false),
            "no folder chosen"
        );
        assert!(
            listing_answered(&[], true, true, false),
            "the drive's own loose files"
        );
    }

    #[test]
    fn stage_temp_writes_unique_openable_files() {
        let bytes = b"<html><body>hi</body></html>";
        // Identical bytes used to map to one content-addressed name — the collision behind #403.
        let a = stage_temp("pm-test-", "page.html", bytes).unwrap();
        let b = stage_temp("pm-test-", "page.html", bytes).unwrap();
        assert_ne!(a, b, "each staged file must get a fresh name");
        for p in [&a, &b] {
            // Readable back means the writer handle was closed before the path was returned.
            assert_eq!(std::fs::read(p).unwrap(), bytes);
            assert_eq!(p.extension().and_then(|e| e.to_str()), Some("html"));
            assert!(p
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("pm-test-"));
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn stage_temp_defaults_and_caps_extension() {
        // No extension → `.bin`; an over-long "extension" is not treated as one → `.bin`.
        let noext = stage_temp("pm-test-", "noext", b"x").unwrap();
        assert_eq!(noext.extension().and_then(|e| e.to_str()), Some("bin"));
        let longext = stage_temp("pm-test-", "file.superlongext", b"x").unwrap();
        assert_eq!(longext.extension().and_then(|e| e.to_str()), Some("bin"));
        let _ = std::fs::remove_file(&noext);
        let _ = std::fs::remove_file(&longext);
    }

    #[test]
    fn is_file_lock_error_matches_lock_signatures_only() {
        let py = Error::Other(
            "sidecar convert failed: PermissionError: [Errno 13] Permission denied: 'C:\\Temp\\pm-drive-ab.html'"
                .into(),
        );
        let win = Error::Other(
            "The process cannot access the file because it is being used by another process. (os error 32)"
                .into(),
        );
        let genuine = Error::Other("sidecar convert failed: unsupported file type .xyz".into());
        assert!(is_file_lock_error(&py));
        assert!(is_file_lock_error(&win));
        assert!(!is_file_lock_error(&genuine));
    }

    // ---- the shared apply engine's accounting ------------------------------------------------
    //
    // Everything above this line tests a helper the engine happens to call. These test the engine's
    // own decision: what one item's outcome does to the pass, and — the part that matters — whether
    // it holds the account's delta cursor.

    /// Total of every counter, so "lands in exactly one bucket" can be asserted directly.
    fn total(eff: ItemEffect) -> usize {
        eff.indexed + eff.updated + eff.removed + eff.skipped + eff.failed
    }

    #[test]
    fn every_outcome_lands_in_exactly_one_counter() {
        // A pass whose counters don't sum to the number of items processed is a pass whose
        // "N indexed, M skipped" line silently doesn't add up.
        for outcome in [
            ItemOutcome::Unmapped,
            ItemOutcome::NoText,
            ItemOutcome::FetchFailed { permanent: true },
            ItemOutcome::FetchFailed { permanent: false },
            ItemOutcome::Applied(connector_sync::ActionKind::Indexed),
            ItemOutcome::Applied(connector_sync::ActionKind::Updated),
            ItemOutcome::Applied(connector_sync::ActionKind::Removed),
            ItemOutcome::Applied(connector_sync::ActionKind::Other),
            ItemOutcome::ApplyFailed,
        ] {
            assert_eq!(
                total(item_effect(outcome)),
                1,
                "{outcome:?} must count once"
            );
        }
    }

    #[test]
    fn only_a_real_failure_holds_the_accounts_cursor() {
        // The F-29 rule: an account with a failed item finalizes 'error' with its cursor
        // UNADVANCED, so the change retries instead of being stepped over by a misleading 'ok'.
        assert!(item_effect(ItemOutcome::ApplyFailed).fails_account);
        assert!(item_effect(ItemOutcome::FetchFailed { permanent: false }).fails_account);

        // …and the exception the field is named for: a failure that will recur identically forever
        // must not fail the account, or ONE such file pins it in 'error' with its cursor frozen —
        // M2's revoked "Shared with me" grant, and now any body PM can never index.
        let gone = item_effect(ItemOutcome::FetchFailed { permanent: true });
        assert!(!gone.fails_account);
        assert_eq!((gone.skipped, gone.failed), (1, 0));

        // The engine composes the flag from the driver's per-item classifier OR the shared
        // unindexable one, so pin that a hit on EITHER reaches the non-failing arm. A revert of
        // either half is then a red test rather than a silently re-pinned account.
        for e in [
            Error::Other("Microsoft Graph request failed (404 Not Found): itemNotFound".into()),
            Error::Other("sidecar convert failed [unconvertible]: cannot handle .xyz".into()),
        ] {
            let permanent =
                <OneDriveDriver as CloudDriver>::is_item_gone(&e) || is_permanently_unindexable(&e);
            assert!(permanent, "{e}");
            assert!(!item_effect(ItemOutcome::FetchFailed { permanent }).fails_account);
        }

        // Nothing else ever does.
        for benign in [
            ItemOutcome::Unmapped,
            ItemOutcome::NoText,
            ItemOutcome::Applied(connector_sync::ActionKind::Other),
        ] {
            assert!(!item_effect(benign).fails_account, "{benign:?}");
        }
    }

    #[test]
    fn a_file_the_user_never_hears_about_is_the_one_that_needed_no_work() {
        // An issue is the only trace a file leaves in the report, so the rule is: say something
        // whenever we reached a file and could not index it, and stay quiet when there was
        // nothing to do. A silent fetch failure is a file that vanishes from the user's library
        // with no explanation anywhere.
        assert!(!item_effect(ItemOutcome::Unmapped).records_issue);
        assert!(
            !item_effect(ItemOutcome::Applied(connector_sync::ActionKind::Indexed)).records_issue
        );
        assert!(item_effect(ItemOutcome::NoText).records_issue);
        assert!(item_effect(ItemOutcome::FetchFailed { permanent: true }).records_issue);
        assert!(item_effect(ItemOutcome::FetchFailed { permanent: false }).records_issue);
        assert!(item_effect(ItemOutcome::ApplyFailed).records_issue);
    }

    #[test]
    fn applied_outcomes_map_to_their_own_category() {
        let idx = item_effect(ItemOutcome::Applied(connector_sync::ActionKind::Indexed));
        assert_eq!(
            (idx.indexed, idx.updated, idx.removed, idx.skipped),
            (1, 0, 0, 0)
        );
        let upd = item_effect(ItemOutcome::Applied(connector_sync::ActionKind::Updated));
        assert_eq!(
            (upd.indexed, upd.updated, upd.removed, upd.skipped),
            (0, 1, 0, 0)
        );
        let rem = item_effect(ItemOutcome::Applied(connector_sync::ActionKind::Removed));
        assert_eq!(
            (rem.indexed, rem.updated, rem.removed, rem.skipped),
            (0, 0, 1, 0)
        );
        // `Other` is real work that changed nothing citable — it counts as skipped, not indexed.
        let oth = item_effect(ItemOutcome::Applied(connector_sync::ActionKind::Other));
        assert_eq!(
            (oth.indexed, oth.updated, oth.removed, oth.skipped),
            (0, 0, 0, 1)
        );
    }

    #[test]
    fn pass_counts_accumulate_across_a_mixed_account() {
        // One account's worth of items, exactly as phase 2 would feed them in.
        let mut counts = PassCounts::default();
        for outcome in [
            ItemOutcome::Applied(connector_sync::ActionKind::Indexed),
            ItemOutcome::Applied(connector_sync::ActionKind::Indexed),
            ItemOutcome::Applied(connector_sync::ActionKind::Updated),
            ItemOutcome::Applied(connector_sync::ActionKind::Removed),
            ItemOutcome::Unmapped,
            ItemOutcome::NoText,
            ItemOutcome::FetchFailed { permanent: true },
            ItemOutcome::ApplyFailed,
        ] {
            counts.add(item_effect(outcome));
        }
        assert_eq!(
            (
                counts.indexed,
                counts.updated,
                counts.removed,
                counts.skipped,
                counts.failed
            ),
            (2, 1, 1, 3, 1)
        );
        // The pass's own return value — what `run_detached_sync` reports as "did anything change?"
        assert_eq!(counts.indexed + counts.updated + counts.removed, 4);
    }

    /// A run is one or more passes. Reporting only the last one is how a run that indexed 50 files
    /// ends by announcing "0 indexed" — the follow-up sweep finds nothing new.
    #[test]
    fn a_run_reports_the_sum_of_its_passes_not_the_last_one() {
        let mut run = CloudSyncReport {
            indexed: 50,
            updated: 3,
            removed: 1,
            skipped: 2,
            failed: 1,
            ..Default::default()
        };
        // The folded-in sweep re-scans everything and finds nothing new.
        merge_pass_into_run(&mut run, CloudSyncReport::default());
        assert_eq!(
            run.indexed, 50,
            "the sweep must not erase the first pass's work"
        );
        assert_eq!(
            (run.updated, run.removed, run.skipped, run.failed),
            (3, 1, 2, 1)
        );
    }

    #[test]
    fn cancelled_takes_the_last_pass_not_the_union() {
        let mut run = CloudSyncReport {
            cancelled: true,
            ..Default::default()
        };
        merge_pass_into_run(&mut run, CloudSyncReport::default());
        assert!(
            !run.cancelled,
            "how the run ENDED is the last pass's answer, not a sum"
        );

        let mut run = CloudSyncReport::default();
        merge_pass_into_run(
            &mut run,
            CloudSyncReport {
                cancelled: true,
                ..Default::default()
            },
        );
        assert!(
            run.cancelled,
            "a stop in the final pass ends the run stopped"
        );
    }

    #[test]
    fn merged_issues_stay_within_the_one_pass_cap() {
        let issue = |n: usize| CloudSyncIssue {
            name: format!("f{n}"),
            reason: "nope".into(),
        };
        let cap = connector_sync::MAX_REPORT_ISSUES;
        let mut run = CloudSyncReport {
            issues: (0..cap - 1).map(issue).collect(),
            ..Default::default()
        };
        merge_pass_into_run(
            &mut run,
            CloudSyncReport {
                issues: (0..5).map(issue).collect(),
                ..Default::default()
            },
        );
        assert_eq!(
            run.issues.len(),
            cap,
            "a multi-pass run must not grow the list past the cap"
        );
        assert!(run.issues_truncated, "dropping issues has to be admitted");
    }

    #[test]
    fn truncation_is_sticky_across_passes() {
        let mut run = CloudSyncReport {
            issues_truncated: true,
            ..Default::default()
        };
        merge_pass_into_run(&mut run, CloudSyncReport::default());
        assert!(
            run.issues_truncated,
            "a clean later pass cannot un-truncate an earlier one"
        );
    }

    // ---- whole-corpus re-baselines --------------------------------------------------------------
    //
    // A re-baseline runs precisely when the delta cursor was dead for a while (a 410, a first sync, a
    // folder-scoped→whole-drive round trip that pruned the cursor), so the diff against what is
    // already indexed is the ONLY evidence of what happened in that gap. These pin the mappers both
    // whole-drive paths now go through; the pure planner they wrap is pinned in `index_only.rs`.

    const EMAIL: &str = "a@b.com";

    /// An enumerated Drive file. Only `id` and the hash carry meaning for a reconcile — the rest are
    /// the harmless shape `parse_files` yields for a plain uploaded binary.
    fn drive_file(id: &str, md5: &str, modified: &str) -> drive::DriveFile {
        drive::DriveFile {
            id: id.into(),
            name: format!("{id}.pdf"),
            mime_type: "application/pdf".into(),
            modified_time: Some(modified.into()),
            md5: Some(md5.into()),
            trashed: false,
            web_view_link: None,
            parent_id: None,
            shared_with_me: false,
            shared_with_me_time: None,
            shared_by: None,
            owned_by_me: true,
            shortcut_target_id: None,
            shortcut_target_mime: None,
            shortcut_target_resource_key: None,
            can_download: None,
            resource_key: None,
            owner_name: None,
            last_modified_by: None,
            created_time: None,
            size_bytes: None,
        }
    }

    /// The OneDrive twin of [`drive_file`].
    fn onedrive_item(id: &str, hash: &str) -> onedrive::DriveItem {
        onedrive::DriveItem {
            id: id.into(),
            name: format!("{id}.pdf"),
            mime_type: "application/pdf".into(),
            modified_time: Some("2026-07-01T00:00:00Z".into()),
            quick_xor_hash: Some(hash.into()),
            sha256_hash: None,
            size: Some(10),
            is_folder: false,
            is_file: true,
            web_url: None,
            parent_id: None,
            parent_name: None,
            created_by: None,
            last_modified_by: None,
            created_time: None,
        }
    }

    /// Every `Delete` the plan emits, by source id — the assertion that actually matters, since a
    /// deletion is the one outcome a hand-built `Add` could never produce.
    fn deleted_ids(items: &[DriveItem]) -> Vec<&str> {
        items
            .iter()
            .filter_map(|i| match i {
                DriveItem::Reconciled {
                    source_id,
                    event: index_only::ChangeEvent::Delete { .. },
                    file: None,
                } => Some(source_id.as_str()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_moved_row_read_again_is_never_a_new_document_and_only_its_own_failures_count() {
        // A re-read is an `Update` for a row PM holds. One deleted while the pass ran, or moved
        // away by the same pass's shared-with-me adoption, reached the reducer as an unknown id, and
        // `react` made it a new, unsorted document though nothing changed at the source (D-C). And a
        // failure of the re-read item's own (its body fetch, never its apply) counts towards giving
        // it up, any other item's does not (D-B).
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(
            &dir.path().join("pm.sqlite"),
            "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        )
        .unwrap();
        let reread = |file: &str| {
            let source_id = drive::source_id_for(EMAIL, file);
            conn.execute(
                "INSERT INTO documents(source_type, source_id, title, project, tags, vault_path, \
                     content_hash) \
                 VALUES ('index_only', ?1, 'T', 'Taxes', '[]', 'idx://' || ?1, 'h-' || ?1)",
                rusqlite::params![source_id],
            )
            .unwrap();
            let id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO document_locations(document_id, source_id, source_state) \
                 VALUES (?1, ?2, 'ok')",
                rusqlite::params![id, source_id],
            )
            .unwrap();
            let file = drive_file(file, "h2", "2026-12-10T00:00:00Z");
            let item = DriveItem::Reread {
                source_id: source_id.clone(),
                event: index_only::ChangeEvent::Update {
                    source_id: source_id.clone(),
                    modified_at: file.modified_time.clone(),
                    new_content_hash: file.content_hash(),
                },
                file: Some(file),
            };
            (id, item)
        };
        // Whether phase 2 processes the item (or skips it).
        let processed = |item: &DriveItem| -> bool {
            let DriveItem::Reread {
                source_id,
                event,
                file,
            } = item
            else {
                unreachable!()
            };
            matches!(
                resolve_reread(&conn, source_id, event, file.as_ref()).unwrap(),
                Resolved::Process { .. }
            )
        };
        let (deleted, gone) = reread("f1");
        let (_, moved_away) = reread("f2");
        let (_, kept) = reread("f3");
        assert!(processed(&gone));
        crate::ingest::delete_document(&conn, deleted).unwrap();
        assert!(index_only::rekey_document(
            &conn,
            &drive::source_id_for(EMAIL, "f2"),
            &drive::source_id_for(EMAIL, "elsewhere"),
        )
        .unwrap());
        assert!(!processed(&gone), "deleted while the pass ran");
        assert!(!processed(&moved_away), "moved away by the same pass");
        assert!(processed(&kept));

        DriveDriver::item_failed(&conn, &kept).unwrap();
        DriveDriver::item_failed(
            &conn,
            &drive_baseline_items(
                vec![drive_file("f3", "h3", "2026-12-10T00:00:00Z")],
                std::collections::HashSet::new(),
                false,
                |id| drive::source_id_for(EMAIL, id),
            )[0],
        )
        .unwrap();
        let record: serde_json::Value = serde_json::from_str(
            &crate::db::get_setting(
                &conn,
                &format!("drive_moved_refetch:{}", drive::source_id_for(EMAIL, "")),
            )
            .unwrap()
            .expect("counted"),
        )
        .unwrap();
        assert_eq!(
            record["tries"],
            serde_json::json!({ drive::source_id_for(EMAIL, "f3"): 1 })
        );

        // Which phase-2 failures are the item's own: its body fetch failing, for good or not, or
        // finding no text. An apply that fails is not: far more often the embedder or the store is
        // down for every row, and five passes of that outage gave up every moved row.
        let own = |outcome: ItemOutcome| item_effect(outcome).counts_against_item;
        assert!(own(ItemOutcome::NoText));
        assert!(own(ItemOutcome::FetchFailed { permanent: true }));
        assert!(own(ItemOutcome::FetchFailed { permanent: false }));
        assert!(
            !own(ItemOutcome::ApplyFailed),
            "an apply failure counts nothing"
        );
        assert!(!own(ItemOutcome::Unmapped));
        assert!(!own(ItemOutcome::Applied(
            connector_sync::ActionKind::Updated
        )));
    }

    #[test]
    fn a_completed_rebaseline_soft_deletes_a_file_that_vanished_in_the_gap() {
        // f2 was deleted upstream while the cursor was dead. The old path mapped the enumeration to
        // `Add`s, and `react(Add, Some(ok))` is a Noop — so f2 stayed `source_state = 'ok'` forever,
        // retrieval kept citing it, and a later body fetch just 404'd (I-09.2).
        let known = std::collections::HashSet::from([
            drive::source_id_for(EMAIL, "f1"),
            drive::source_id_for(EMAIL, "f2"),
        ]);
        let items = drive_baseline_items(
            vec![drive_file("f1", "h1", "2026-07-01T00:00:00Z")],
            known,
            false,
            |id| drive::source_id_for(EMAIL, id),
        );
        assert_eq!(deleted_ids(&items), vec!["gdrive:a@b.com:f2"]);
    }

    #[test]
    fn a_truncated_rebaseline_deletes_nothing() {
        // Same inputs, but the listing admits it didn't see everything — absence then proves nothing,
        // so the whole deletion pass is withheld while the files we DID reach still reconcile (F-30).
        let known = std::collections::HashSet::from([
            drive::source_id_for(EMAIL, "f1"),
            drive::source_id_for(EMAIL, "f2"),
        ]);
        let items = drive_baseline_items(
            vec![drive_file("f1", "h1", "2026-07-01T00:00:00Z")],
            known,
            true,
            |id| drive::source_id_for(EMAIL, id),
        );
        assert!(
            deleted_ids(&items).is_empty(),
            "a partial listing must never infer a deletion"
        );
        assert_eq!(items.len(), 1, "the file it did reach still gets an event");
    }

    #[tokio::test]
    async fn a_gather_stopped_mid_walk_deletes_nothing_and_baselines_no_cursor() {
        // The join the Stop fix rests on (#699), asserted end to end rather than in two halves: the
        // flag a CANCELLED listing raises is the same `truncated` these guards already consume. Get
        // that wrong and pressing Stop mid-walk becomes a mass deletion — every file the walk had not
        // reached yet reads as absent from a listing that claims to be complete.
        let known = std::collections::HashSet::from([
            drive::source_id_for(EMAIL, "f1"),
            drive::source_id_for(EMAIL, "f2"),
        ]);

        // One page listed, then Stop — standing in for the real enumeration's page loop.
        let stop = std::sync::atomic::AtomicBool::new(false);
        let (files, truncated) =
            connector_sync::paginate_until(100, &|| stop.swap(true, Ordering::SeqCst), |_page| {
                let f = drive_file("f1", "h1", "2026-07-01T00:00:00Z");
                async move { Ok::<_, Error>((vec![f], Some("more".to_string()))) }
            })
            .await
            .unwrap();

        assert!(truncated, "a cancelled walk reports itself incomplete");
        let items = drive_baseline_items(files, known, truncated, |id| {
            drive::source_id_for(EMAIL, id)
        });
        assert!(
            deleted_ids(&items).is_empty(),
            "f2 was simply never reached — a Stop must not delete it"
        );
        assert_eq!(items.len(), 1, "the page it did list still reconciles");
        // The cursor half of the same contract needs no assertion here: `baseline_my_drive` and
        // `gather_shared_whole` both spell it `(!truncated).then_some(cursor)` at the call site, so the
        // flag proved above is literally what withholds the advance. Phase 2 is belt to that brace —
        // it breaks on the cancel flag before `finalize_or_flag` runs at all.
    }

    #[test]
    fn a_fresh_accounts_first_baseline_is_all_adds() {
        // The unchanged half: with nothing indexed yet every enumerated file is a new ingest, so the
        // first sync of a new account behaves exactly as it did before reconciling.
        let files = vec![
            drive_file("f1", "h1", "2026-07-01T00:00:00Z"),
            drive_file("f2", "h2", "2026-07-01T00:00:00Z"),
        ];
        let items = drive_baseline_items(files, std::collections::HashSet::new(), false, |id| {
            drive::source_id_for(EMAIL, id)
        });
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(|i| matches!(
            i,
            DriveItem::Reconciled {
                event: index_only::ChangeEvent::Add { .. },
                ..
            }
        )));
    }

    #[test]
    fn a_rebaseline_reembeds_a_file_edited_during_the_gap() {
        // The second silent loss: an EDIT during the gap. An `Add` carries no content hash, so the
        // reducer had nothing to compare and no-op'd. Reconciling emits an `Update`, and the chain
        // through `react` is what proves it actually reaches a re-embed rather than another no-op.
        let sid = drive::source_id_for(EMAIL, "f1");
        let items = drive_baseline_items(
            vec![drive_file("f1", "h2", "2026-07-20T00:00:00Z")],
            std::collections::HashSet::from([sid.clone()]),
            false,
            |id| drive::source_id_for(EMAIL, id),
        );
        assert_eq!(items.len(), 1);
        let event = match items.into_iter().next() {
            Some(DriveItem::Reconciled { event, .. }) => event,
            _ => panic!("a present, known file must reconcile"),
        };
        assert_eq!(
            event,
            index_only::ChangeEvent::Update {
                source_id: sid.clone(),
                modified_at: Some("2026-07-20T00:00:00Z".into()),
                new_content_hash: Some("h2".into()),
            }
        );
        let stored = index_only::ItemState {
            source_id: sid.clone(),
            source_modified_at: Some("2026-06-01T00:00:00Z".into()),
            source_content_hash: Some("h1".into()),
            source_state: index_only::SourceState::Ok,
            summary_indexed: false,
        };
        assert_eq!(
            index_only::react(event, Some(&stored)),
            vec![index_only::Action::ReEmbed {
                source_id: sid,
                new_content_hash: "h2".into(),
            }]
        );
    }

    #[test]
    fn onedrive_rebaseline_soft_deletes_a_known_absent_item() {
        // The OneDrive twin: a no-token `/root/delta` re-baseline is an enumeration too, so an item
        // that disappeared while the delta link was dead must be soft-flagged, not silently kept.
        let known = std::collections::HashSet::from([
            onedrive::source_id_for(EMAIL, "01F"),
            onedrive::source_id_for(EMAIL, "01G"),
        ]);
        let items = onedrive_baseline_items(vec![onedrive_item("01F", "h1")], known, false, |id| {
            onedrive::source_id_for(EMAIL, id)
        });
        let deletes: Vec<&str> = items
            .iter()
            .filter_map(|i| match i {
                OneDriveItem::Reconciled {
                    source_id,
                    event: index_only::ChangeEvent::Delete { .. },
                    item: None,
                } => Some(source_id.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(deletes, vec!["onedrive:a@b.com:01G"]);
    }

    // ---- a permanently-failing item must never pin the account ----------------------------------

    #[test]
    fn onedrive_skips_a_permanently_unfetchable_item_instead_of_pinning_the_account() {
        // Before this, OneDrive took the trait's `false` default: ANY body-fetch error failed the
        // account, so `finalize_or_flag` never wrote the delta link and every later pass replayed the
        // same window onto the same poison item. A whole-drive account has no `exclude` lever, so the
        // only offered remedy — "Press Sync now to retry" — could not work, ever.
        let gone =
            Error::Other("Microsoft Graph request failed (404 Not Found): itemNotFound".into());
        assert!(<OneDriveDriver as CloudDriver>::is_item_gone(&gone));
        assert!(!item_effect(ItemOutcome::FetchFailed { permanent: true }).fails_account);

        // …and the transient half is untouched: a 503 must still fail the account, or the cursor
        // steps past a change PM never applied — the silent gap F-29 exists to prevent.
        let flaky =
            Error::Other("Microsoft Graph request failed (503 Service Unavailable): ".into());
        assert!(!<OneDriveDriver as CloudDriver>::is_item_gone(&flaky));
        assert!(!is_permanently_unindexable(&flaky));
        assert!(item_effect(ItemOutcome::FetchFailed { permanent: false }).fails_account);
    }

    #[test]
    fn an_unconvertible_body_is_a_skip_but_a_broken_engine_is_a_failure() {
        // The provider-independent half (it fixes Drive as well as OneDrive): the engine ANSWERED and
        // refused this file, or the file is over a cap. Retrying either forever is what pins the
        // account, so they are skips. The `[unconvertible]` tag is minted by `SidecarManager::request`
        // from the sidecar's `error_kind`, which `do_convert` sets ONLY for markitdown's
        // UnsupportedFormatException / FileConversionException and PM's own caps.
        for terminal in [
            "sidecar convert failed [unconvertible]: cannot handle .xyz",
            "That OneDrive file is too large to index.",
            "sidecar convert failed [unconvertible]: file is too large to process (60 MiB; the limit is 40 MiB)",
        ] {
            assert!(
                is_permanently_unindexable(&Error::Other(terminal.into())),
                "{terminal}"
            );
        }
        // The negatives are the whole reason this is a predicate and not a `contains("sidecar")`. An
        // engine that is broken or absent will convert this file fine once fixed, and the antivirus
        // lock arrives wearing a convert-failure prefix — skipping either drops an indexable document.
        //
        // The UNTAGGED convert failures are the regression this test now pins. `str(exc)` on the
        // Python side carries no type, so a broken venv answers with an ordinary message under the
        // plain `sidecar convert failed:` prefix. Matching that prefix meant EVERY file was skipped
        // while the delta cursor advanced past it — permanently, since the changes feed never
        // re-offers a committed change. Untagged now means account-fatal, which holds the cursor.
        for retryable in [
            "sidecar convert IO error: broken pipe",
            "document engine is not installed yet — run setup first",
            // The worker refused while the venv is being updated: the file converts afterwards.
            crate::sidecar::ENGINE_UPDATING,
            "sidecar convert failed [unconvertible]: PermissionError: [Errno 13] Permission denied",
            "sidecar convert failed: No module named 'markitdown'",
            "sidecar convert failed: cannot import name 'MarkItDown' from partially initialized module",
            "sidecar convert failed: MissingDependencyException: PdfConverter requires pdfminer.six",
            "sidecar convert failed: [Errno 28] No space left on device",
        ] {
            assert!(
                !is_permanently_unindexable(&Error::Other(retryable.into())),
                "{retryable}"
            );
        }
    }
}
