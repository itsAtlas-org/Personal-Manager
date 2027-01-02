// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

/// PM's `eprintln!`, in place of the standard one for every module below: the line goes to stderr as ever,
/// and into PM's own record (`own_record`), because an installed PM has no window that shows stderr. The
/// record keeps the format text and the place in the code apart from the filled-in line: only those two are
/// sure to hold nothing of the person's, so a report leaves the filled-in line out unless it is asked for.
macro_rules! eprintln {
    () => {
        ::std::eprintln!()
    };
    ($text:literal $($rest:tt)*) => {{
        let line = ::std::format!($text $($rest)*);
        ::std::eprintln!("{line}");
        $crate::own_record::line($text, ::std::file!(), ::std::line!(), line);
    }};
}

mod adds_up;
// Your own Anthropic key: the one module that knows Anthropic's wire (its own request, stream and
// error shapes, not a flavour of the shared dialect) and its key check.
mod account_files;
mod alpha_releases;
mod anthropic_direct;
mod app_language;
mod applock;
mod assistant;
mod autolock;
mod backup;
// A scripted loopback server for the direct providers' wire tests (test-only).
#[cfg(test)]
mod direct_test_support;
// The request bodies the weekly provider canary sends, pinned against PM's real builders (test-only).
#[cfg(test)]
mod golden_request_bodies;
// "A model that fits your machine better is available" (#437): the pure, conservative decision about
// whether any curated model is worth interrupting the user about, given what they already run.
mod better_fit;
// One home for "run this blocking, fallible closure off the async runtime", so ~40 call sites stop
// hand-rolling the JoinError→Error conversion. It takes a label because the copies were the only
// thing keeping their ~30 distinct panic messages distinct.
mod blocking;
mod briefing;
mod calendar;
mod calendar_ask;
mod calendar_bookings;
mod calendar_colours;
mod calendar_editing;
mod calendar_flights;
mod calendar_fresh;
mod calendar_history;
mod calendar_labels;
mod calendar_recur;
mod calendar_repeats;
mod calendar_write;
mod chat;
mod chat_documents;
mod chat_index;
mod chat_prefs;
mod chat_summary;
mod chat_title;
mod clock;
// Files a sync program lists without keeping them here, and where iCloud Drive's folder is.
mod cloud_files;
mod cloud_openai;
// The Google Drive + OneDrive sync engines, lifted out of `commands` so the IPC layer keeps only the
// thin command wrappers. Two engines still (unifying them behind one driver is the next step); the
// shared single-flight lifecycle lives in `connector_sync`.
mod cloud_sync;
mod commands;
mod commands_dev;
mod components;
mod connected_edit;
mod connector_schedule;
mod connector_sync;
mod connector_text;
mod contacts_accounts;
// Syncing with Google Contacts (PR B): the scheduler, one pass per account (send, then read),
// matching and applying.
mod contacts_sync;
mod context_budget;
mod cost;
// The daily spend limit a person sets per provider, and the one check both cloud dispatch functions
// make before anything is sent.
mod daily_limit;
// PM's own DAV client for Apple (iCloud): reads only (PROPFIND, REPORT, GET), one transport, and the
// one rule for where the app-specific password may go.
mod dav;
mod db;
// The providers a person can reach with their own key (opt-in, off by default), the table each
// one is a row of, and the bundled list of the models PM offers on them with their prices.
mod direct_models;
mod direct_providers;
mod doc_vectors;
mod document_drafts;
mod document_picks;
mod document_shapes;
mod drive;
mod duplicates;
mod entities;
mod error;
// Who is coming to a calendar event and when PM reminds of it: the user's own, kept in PM alone.
mod event_kept;
// Which project a calendar event belongs to: the user's own links, kept in PM by the event's iCal
// UID, and the guess from its title (#1333).
mod event_projects;
// Copies of cloud files on this computer, for opening them at once and without the internet.
mod file_copies;
// How a file becomes the text PM indexes (scans, sheets, Google Docs), and reading the connected files
// again when the person chooses otherwise.
mod file_reading;
// One look through the person's files for an answer: search, read the connected ones, rerank, choose.
mod file_search;
mod filing_answers;
// Pure model-fit scoring (#296): sizes a model against a machine's memory and picks the best
// (quant, context) that fits. No I/O — a pure projection of hardware + catalog inputs.
mod fit;
// The structured flag layer (board card 9): detection (a pure reducer over milestones + calendar)
// populates first-class flag records, the briefing renders the active set, and a backstop
// scheduler keeps them current. Assertion/resolution and chat grounding arrive in the following PRs.
mod flags;
mod focus_shown;
mod fts_segment;
// Upper bounds on the futures of PM's heaviest async paths, so a thread's stack holds them
// (test-only).
#[cfg(test)]
mod future_size_tests;
// Your own Google Gemini key: the one module that knows Google's wire and key check (a flavour of the
// shared dialect, plus the tier probe and the free-key refusal).
mod gemini_direct;
mod google;
mod google_live;
mod google_refusal;
// Best-effort hardware scan (#296): RAM/CPU/disk via sysinfo, GPU/VRAM hand-rolled per-OS. Every
// probe nulls its field on failure rather than erroring.
mod guard;
mod hardware;
mod health;
mod held_export;
// Apple (iCloud) accounts: the app-specific password's keychain item, the Contacts connector row and the
// settings keys around it, link validation, status and unlink.
mod icloud_accounts;
// Whether PM may change an Apple account's calendars: the user's own switch, off until they turn it on.
mod icloud_editing;
// Mail (#1450): the read-only mail client, PM's encrypted copy of the linked mailboxes and when it is read.
mod mail;
// iCloud calendars, as they are read: the calendar list, PM's copy of each calendar's event files and the
// listing the calendar mirror is written from.
mod calendar_icloud;
mod ics;
mod identity;
mod index_only;
mod ingest;
// The walk down a person's list as pure policy (when another row may be tried, I-41), and the
// in-memory memory of rows that failed. The gateway's executors drive both.
mod entry_health;
// What PM keeps of a connected file: nothing but its summary, its words, or its whole text.
mod kept_text;
mod ladder;
mod lang;
// A role's list as a plan to run: the planner, the plan type the person's own paths use and the
// line that says why nothing can answer.
mod list_plan;
mod llm_gateway;
mod local_ai;
// The Local AI switch (D7): one stored setting that turns the whole Workbench on or off, enforced
// in routing, the executor and the local loops, not only by hiding the tab.
mod local_ai_switch;
// How fast a local model answers on this computer (#1305), the pure half: the protocol's numbers, the
// arithmetic, the record that is kept and the text that can be copied out.
mod local_bench;
// The curated local-model catalog (#296): in-repo GGUF table (include_str!), bridged into fit-scoring
// and the endpoint window ladder's catalog rung.
mod local_catalog;
// On-disk installed-model crawl (#449): find GGUF models a runner has downloaded but isn't serving,
// so the Workbench can size them without you loading them first. Read-only, metadata only.
mod local_disk;
// Measure speed (#1305): the job that times a model on this computer, what may start it and
// everything that stops it. What it finds is `local_bench`'s.
mod local_measure;

mod local_slot;
// Local-folder indexing (board card 6): a third index-only source on the shared foundation, reading
// from the filesystem. This first PR reconciles a tracked folder on demand (a filtered walk +
// mtime→hash diff); the live `notify` watcher is the next card.
mod localfolder;
// Where this computer is, for the travel check: the opt-in, a one-shot read from the system's
// location service (GeoClue on Linux), whether it is usable, and the time zone names around it (the
// boundary lookup). A position never leaves this module.
mod location;
// Every PLACE a document's file lives (#710): one file reachable through two accounts is one
// document with two locations, each reconciled by its own connector, and the document survives
// while any of them does.
mod locations;
mod lock_session;
// Asking a folder the person chose (map areas, backups) without waiting for it for ever.
// Links and senders whose site is written to be taken for another (paypa1.com): letters compared, no lookup.
mod lookalike;
mod looks;
mod made_by;
// The map PM can show (World Map, #1269): streamed a square at a time once the person turns it on.
/// The person's other devices, and what each tells the other (I-56).
mod linked;
mod map_data;
/// The id each task, project and Pinboard card has on all of the person's devices, and when it changed.
mod marks;
// `PM --mcp`: the pipe a connected app's MCP client talks through. Answered by `main` before `run()`.
mod mcp_shim;
pub use mcp_shim::run_mcp_shim;
mod microsoft;
mod milestones;
mod model_gateway;
// Mods (spec docs/mods-spec-2026-11-04.md): so far the sealed webview engine every window is built with.
mod mod_calendar_sync;
mod mods;
mod mood_reminder;
// The public-internet screen: calendar feeds now, a mod's `net.fetch` later.
mod net_screen;
mod network_export;
mod notes;
mod notion;
mod oauth_loopback;
// "Not working, use something else": the card a failed chat reply shows, and the one-click offers on it.
mod offers;
mod one_sign_in;
mod onedrive;
// Open PM from anywhere (#1310): a key or a command that brings PM up where you want it.
mod open_anywhere;
mod openai_compat;
// Your own OpenAI key: the one module that knows OpenAI's wire (a flavour of the shared dialect).
mod elevenlabs_speech;
mod openai_direct;
mod openai_speech;
mod openrouter;
mod outlook_calendar;
mod outlook_categories;
mod outlook_editing;
mod own_record;
mod pathguard;
mod paths;
mod people;
mod people_google;
// Apple (iCloud) Contacts, the pure core: a card from iCloud's address book as a person or a list.
mod people_icloud;
mod people_microsoft;
mod photos;
// The pictures in PM's own documents: files in the vault that the texts point at.
mod pictures;
mod pill;
mod pinboard_legacy;
/// The Calendar in a window of its own (#1039).
mod pm_public;
mod popout;
// The On battery policy (#432): the pure latch and settings parsers in `power`, the per-OS reading of
// the machine's power source in `power_source`. The watcher that joins them lives in `local_ai`.
mod power;
mod power_saving;
mod power_source;
mod preferences;
mod project_activity;
mod projects;
mod python_fetch;
mod readers;
mod region;
mod region_format;
mod registry;
// The JSON a background reply must be, for a local server that can hold a model to it (#787).
mod release_stage;
mod reply_shape;
mod residency;
mod retag;
mod retrieval;
mod retrieval_config;
mod retrieval_diag;
mod retrieval_feedback;
mod review;
// The ordered list of models a role tries: the type, the strict stored shape and the read, and (in
// `route/edit.rs`) every way a list is written.
mod route;
mod saved_links;
mod secret;
// The test bench for search (#1708): PM's own search with its real models over made-up files, by hand
// with `just search-bench` (test-only).
#[cfg(test)]
mod search_bench;
mod secrets;
mod server_downloads;
mod settings;
mod shared_http;
mod sidecar;
// The confinement's allow-set (which directories the worker may read / execute / write) is pure and
// platform-agnostic, so it is unit-tested everywhere — including the Windows dev box, where nothing
// else in `sidecar_sandbox_linux` compiles. Only the Linux sandbox consumes it, so it's dead code
// elsewhere; same arrangement as `sidecar_seccomp` below.
mod sidecar_allowset;
mod sidecar_engine;
#[cfg(windows)]
mod sidecar_sandbox;
#[cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
mod sidecar_sandbox_linux;
#[cfg(target_os = "macos")]
mod sidecar_sandbox_macos;
mod speech;
// The seccomp filter builder is pure and platform-agnostic (its cBPF-interpreter tests run on every
// platform); only the Linux sandbox installs what it produces, so it's dead code off Linux.
mod sidecar_seccomp;
mod sidecar_stage;
mod smart_app_control;
mod snapchat;
mod splitter;
mod spreadsheets;
mod tags;
mod task_people;
mod tasks;
mod tracked;
mod tray;
mod unsaved;
mod update_delivery;
mod usage_keys;
mod vault;
mod versions;
mod voice_profile;
mod web_decide;
mod web_picture;
mod websearch;
mod whatsapp;
#[cfg(target_os = "linux")]
mod window_ground;
mod windows_zones;
mod wipe;
mod wire_mark;
mod written_by;
mod your_places;

use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

use rusqlite::Connection;
use tauri::Manager;

use sidecar::{SidecarManager, SidecarPaths};

/// The active vault's runtime context, set whenever the store opens (boot, unlock,
/// open-existing, make-shareable). Holds where the Markdown lives and the policy-aware
/// cipher used to read/write it, so ingest never has to re-resolve paths or re-derive
/// keys. `None` exactly when `db` is `None` (the vault is locked).
pub struct VaultRuntime {
    /// The Markdown vault folder (source of truth) for the active vault.
    pub markdown_dir: PathBuf,
    /// The vault root (one level up from `markdown_dir`), where `pm.sqlite` and the encrypted
    /// entity-rules file live.
    pub vault_root: PathBuf,
    /// Policy-aware reader/writer for this vault's Markdown files.
    pub cipher: vault::MarkdownCipher,
    /// Always-on cipher for the encrypted entity-rules file (the canonical-entity source of
    /// truth). Distinct from `cipher`: it encrypts even for device vaults whose Markdown is
    /// plaintext, since an alias map of projects is more revealing than any one document.
    pub rules_cipher: entities::RulesCipher,
    /// Always-on cipher for the encrypted index-only manifest (the portable classification of
    /// sources we index but don't fully import). Same primitive as `rules_cipher`, a distinct AAD
    /// stem apart; sits next to the rules file at the vault root.
    pub manifest_cipher: index_only::ManifestCipher,
    /// The key the open store was opened with (`vault::db_key_hex` of the master every open path
    /// builds this runtime from). Private, and read only by [`AppState::session_db_key`] for a copy
    /// of the store that leaves (`backup::strip`), which must open the copy with the live store's
    /// own key: the keychain's cached copy can be missing while the store is open (a cache write
    /// that failed at unlock, "Forget passphrase", a locked keyring).
    db_key: secret::Secret,
}

impl VaultRuntime {
    /// Build the session runtime from the resolved layout, vault metadata, and the resolved
    /// 32-byte master: the policy-aware Markdown cipher and the always-on rules cipher are both
    /// subkeys of the same master, so every open path produces an identical runtime.
    pub fn build(
        resolved: &vault::ResolvedVault,
        meta: &vault::VaultMeta,
        master: &[u8; 32],
    ) -> Self {
        Self {
            markdown_dir: resolved.markdown_dir.clone(),
            vault_root: resolved.vault_root.clone(),
            cipher: vault::MarkdownCipher::from_meta(meta, master),
            rules_cipher: entities::RulesCipher::from_master(&meta.vault_id, master),
            manifest_cipher: index_only::ManifestCipher::from_master(&meta.vault_id, master),
            db_key: vault::db_key_hex(master),
        }
    }
}

/// Wall-clock milliseconds since the Unix epoch — what the detached-job snapshots below stamp
/// themselves with so a progress bar can show elapsed time from the TRUE start rather than from
/// whenever its component last mounted.
///
/// Deliberately `SystemTime`, not `ingest::iso_now(&AppState)`: the stamps are taken while a sync
/// slot's mutex is held, and `iso_now` reaches for the DB guard — an easy way to hit the
/// non-reentrant-mutex freeze. Deliberately millis-since-epoch, not an ISO string: the frontend
/// subtracts it from `Date.now()`, and a bare number needs no parsing or timezone handling.
///
/// Wall clock is skew-prone (an NTP step or a laptop sleep can move it), which a monotonic `Instant`
/// would avoid — but an `Instant` can't be serialised into something the webview can subtract from.
/// `formatElapsed` floors negatives at 0:00, so skew degrades to a stalled timer, never garbage.
pub fn epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Shared app state. The SQLite connection is guarded by a mutex; commands lock
/// it only for short synchronous work, never across an `.await`. The sidecar
/// manages its own interior locking.
/// A snapshot of a cloud sync (Google Drive or OneDrive) that's currently running (if any), shared so
/// the Settings UI can reflect an in-flight sync no matter which view is mounted. The sync runs
/// detached from the component that started it — leaving Settings (or starting it, then navigating
/// away) doesn't stop it; the UI re-reads this on return and follows the `drive://sync` /
/// `onedrive://sync` events live. One struct for both providers: `AppState` keeps a separate
/// `drive_sync` / `onedrive_sync` field so the two connectors run and report independently, but the
/// snapshot shape is identical (audit X-D1).
#[derive(Default, Clone, serde::Serialize)]
pub struct CloudSyncState {
    pub running: bool,
    pub processed: usize,
    pub total: Option<usize>,
    /// When this sync run actually began ([`epoch_ms`]), so a bar that mounts mid-run shows elapsed
    /// time from the true start instead of restarting at 0:00. `None` when idle. Set once in
    /// `begin_pass` and deliberately KEPT across `reset_for_rerun`: the follow-up sweep is the same
    /// run as far as the user is concerned, so the timer should keep counting, not restart.
    pub started_at_ms: Option<i64>,
    /// The account being synced (email), or `None` for an all-accounts pass.
    pub account: Option<String>,
    /// Internal single-flight queue: the sweeps this run still owes because a request arrived while a
    /// pass was running (the user pressed "Sync now" for another account mid-index, or connected
    /// one). Each queued account gets its own follow-up pass, so `account` above moves to it in turn
    /// and its row reads "Queued" and then "Syncing…"; a request that named no account collapses them
    /// into one all-accounts sweep. Projected onto `queued` / `queued_all` below at snapshot time;
    /// never serialized raw, so the merge rules stay this type's business and not a wire contract.
    #[serde(skip)]
    pub queue: connector_sync::SyncQueue,
    /// The accounts still awaiting a sweep, and whether an all-accounts sweep is owed. **Derived at
    /// snapshot time from `queue`, never stored here** — same rule as `stopping` below.
    ///
    /// They exist for the same reason `stopping` does. "Queued" was local React state, and the
    /// Connectors tab unmounts on a tab switch, so queueing a second account and stepping away came
    /// back to a row reading "Sync now" beside a sync that was still genuinely owed one (#725).
    ///
    /// **Both halves are load-bearing.** `SyncQueue::push(None)` clears the specific targets, and
    /// PM's own schedule asks for an all-accounts sync every 15 minutes — so a named request made during
    /// a long first sync is folded into an unnamed sweep well before it runs. Mirroring only
    /// `queued` would leave that row blank and reproduce the very bug this fixes.
    pub queued: Vec<String>,
    pub queued_all: bool,
    /// The report on show: the last finished sync's counts and not-indexed list, so a user returning
    /// to Settings after it still sees the result. Which runs replace it is
    /// [`connector_sync::settle_report`]'s rule.
    pub last_report: Option<cloud_sync::CloudSyncReport>,
    /// The running run's totals, across its passes.
    #[serde(skip)]
    pub run_report: Option<cloud_sync::CloudSyncReport>,
    /// Whether a person asked for anything this run covers ([`connector_sync::StartedBy`]).
    #[serde(skip)]
    pub by_person: bool,
    /// What the run's terminal event says, set as it ends; `None` = leave what is on screen.
    #[serde(skip)]
    pub announce: Option<cloud_sync::CloudSyncReport>,
    /// Whether a Stop has been requested for the pass that is running. **Derived at snapshot time from
    /// the connector's cancel flag, never stored here** — the flag is the one owner of that fact, so the
    /// two cannot drift.
    ///
    /// It has to reach the UI because "Stopping…" used to be local React state: the Connectors tab
    /// unmounts on a tab switch, so pressing Stop and stepping away came back to a frozen bar beside a
    /// button that once again read "Stop indexing", with the two surfaces disagreeing about one run
    /// (#699). Same rule as the Documents "Done — N ingested" line (#693): the run's state has exactly
    /// one owner and the view re-reads it on mount.
    pub stopping: bool,
}

/// A snapshot of the local-folder sync that's currently running (if any) — the filesystem sibling of
/// [`CloudSyncState`]. Its own field/channel so the connectors run and report independently.
#[derive(Default, Clone, serde::Serialize)]
pub struct LocalFolderSyncState {
    pub running: bool,
    pub processed: usize,
    pub total: Option<usize>,
    /// When this sync run began ([`epoch_ms`]) — see [`CloudSyncState::started_at_ms`].
    pub started_at_ms: Option<i64>,
    /// The folder key being synced, or `None` for an all-folders pass.
    pub folder: Option<String>,
    /// Internal single-flight queue (the sweeps still owed to requests that arrived while a pass was
    /// running) — see [`CloudSyncState::queue`]. Projected onto `queued` / `queued_all` at snapshot
    /// time, never serialized raw.
    #[serde(skip)]
    pub queue: connector_sync::SyncQueue,
    /// The folders still awaiting a sweep, and whether an all-folders sweep is owed — derived at
    /// snapshot time. See [`CloudSyncState::queued`].
    ///
    /// Note for this connector specifically: the watcher enqueues sweeps the user never asked for
    /// (`localfolder::` on a debounced on-disk change), so these can be non-empty with no click
    /// behind them. That is why the UI renders the all-case as one connector-level line rather than
    /// badging every row — a per-row "Queued" would narrate machine-initiated work as the user's.
    pub queued: Vec<String>,
    pub queued_all: bool,
    /// The report on show — see [`CloudSyncState::last_report`].
    pub last_report: Option<localfolder::LocalSyncReport>,
    #[serde(skip)]
    pub run_report: Option<localfolder::LocalSyncReport>,
    #[serde(skip)]
    pub by_person: bool,
    #[serde(skip)]
    pub announce: Option<localfolder::LocalSyncReport>,
    /// Whether a Stop has been requested for the running pass — derived at snapshot time from
    /// `local_sync_cancel`, never stored. See [`CloudSyncState::stopping`].
    pub stopping: bool,
}

/// A snapshot of the index rebuild that's currently running (if any) — the ingest sibling of
/// [`CloudSyncState`], and for the same reason: the rebuild runs detached from the component that
/// started it, so leaving the Documents tab (or starting it, then navigating away) doesn't stop it.
/// Before this existed the backend kept working while the UI, having lost its per-call `Channel` on
/// unmount, showed the interface of an idle machine — the user reasonably concluded it had died.
/// The UI re-reads this on mount and follows the `ingest://progress` event live.
#[derive(Default, Clone, serde::Serialize)]
pub struct IngestJobState {
    pub running: bool,
    pub processed: usize,
    pub total: Option<usize>,
    /// When this rebuild began ([`epoch_ms`]) — see [`CloudSyncState::started_at_ms`]. A rebuild
    /// RESUMED after a relaunch is stamped afresh, so the timer reads "since resume" rather than
    /// since the original interrupted run; carrying the original would mean persisting a timestamp
    /// in the resume marker, and "since resume" is the honest reading of what is happening now.
    pub started_at_ms: Option<i64>,
    /// The latest `Preparing` message (engine install / model download), so a UI mounting mid-setup
    /// shows the same indeterminate label as one that watched it start. Cleared once counting begins.
    pub prep: Option<String>,
    /// The most recent finished rebuild's counts, so a user returning after it completed still sees
    /// the result — the live event only reaches a listener that was mounted. Cleared on a new run.
    pub last_report: Option<IngestReport>,
    /// The tail of the per-file Activity list, capped at [`RECENT_ITEMS_CAP`]. Without it a tab
    /// switch emptied the list outright and the card had nothing to render until the next file
    /// finished — seconds of apparent death mid-rebuild, while the elapsed timer (restored from
    /// `started_at_ms`) kept counting, which is what made the gap look like a bug rather than a load.
    /// Capped-and-flagged like [`crate::cloud_sync::CloudSyncReport::issues`]; the tail is what a
    /// returning user is looking for, so the front is dropped first.
    ///
    /// A `VecDeque` so that eviction at the cap is O(1) rather than an O(n) `remove(0)` per file —
    /// it serialises to a JSON array identically, so the wire shape and the frontend are unchanged.
    pub recent: std::collections::VecDeque<IngestItem>,
    /// True once `recent` has dropped older rows, so the UI can say the list is partial.
    pub recent_truncated: bool,
}

/// The re-tag pass's live snapshot, read on mount and followed live on `retag://progress`.
///
/// A re-tag runs entirely in the backend on an owned `AppHandle`: nothing ties it to the React
/// tree, so it keeps going when the Teach tab unmounts. What it USED to lose was the audience —
/// progress went out over a per-call `Channel` minted by the component, so leaving the tab dropped
/// the only subscription and there was no way to rejoin. The counts were never the problem; both
/// numbers were already being emitted.
#[derive(Default, Clone, serde::Serialize)]
pub struct RetagJobState {
    pub running: bool,
    /// Which half is in flight. `vocabulary` is one model call over sampled titles and has nothing
    /// countable to report — it is honestly indeterminate, not a bar stuck at zero.
    pub phase: Option<RetagPhase>,
    pub processed: usize,
    pub total: Option<usize>,
    pub started_at_ms: Option<i64>,
    /// The vocabulary the first phase settled on. Held here so a user who leaves during the (billed)
    /// model call still gets the result on return — it used to be destroyed by the unmount.
    pub vocabulary: Vec<String>,
    /// How many documents the finished pass changed, so a returning user sees the outcome.
    pub last_changed: Option<usize>,
}

/// Which half of a re-tag pass is running.
#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RetagPhase {
    Vocabulary,
    Labelling,
}

/// How many per-file rows the snapshot keeps.
///
/// 50 was "enough to look continuous on return", which is the wrong goal: the Activity list is how
/// a user watches a rebuild, and at 50 a 161-file pass had already discarded two thirds of itself
/// before it finished — the list said "showing the most recent files" while the question being
/// asked was "what has been built so far". The cap now fits a normal vault whole and exists only as
/// a ceiling on the pathological case: 2,000 rows is ~200 KB in the snapshot and ~4,000 simple DOM
/// nodes in a scroller that renders ~15 of them at a time, while a 10,000-file rebuild still cannot
/// grow the snapshot without bound.
pub const RECENT_ITEMS_CAP: usize = 2_000;

/// The longest quitting holds on to clear deleted data ([`AppState::wipe_leftovers`]).
const QUIT_WIPE_TIME: std::time::Duration = std::time::Duration::from_secs(3);

/// One row of the rebuild's Activity list, mirrored into [`IngestJobState`].
#[derive(Clone, serde::Serialize)]
pub struct IngestItem {
    pub name: String,
    /// "working" | "done" | "skipped" | "failed" — the same vocabulary the UI's own rows use.
    pub status: String,
    /// The skip reason or error text; absent for working/done rows.
    pub detail: Option<String>,
}

/// The counts a finished rebuild reports, mirrored into [`IngestJobState`] so they survive the
/// unmount of whichever view started the run.
#[derive(Clone, serde::Serialize)]
pub struct IngestReport {
    pub ingested: usize,
    pub skipped: usize,
    pub failed: usize,
    /// Entries the vault walk could not read (`IngestEvent::Finished::unreadable`). Carried here too,
    /// not just on the live event, because the returning-tab snapshot is the ONLY thing a user who
    /// switched away sees — and "the run was partial" is precisely the part they must not miss.
    pub unreadable: usize,
}

// The three detached-sync snapshots share their single-flight lifecycle through
// [`connector_sync::SyncRunGuard`]; each exposes its `running`/`rerun` fields (and how to reset its
// own counters + target) via [`connector_sync::SyncSlot`] so the guard can own that lifecycle
// generically. The guard clears `running` on drop — including on a panicked pass — so a sync that
// crashes can't wedge the connector with `running = true` for the session (audit F-43).
impl connector_sync::SyncSlot for CloudSyncState {
    fn running(&self) -> bool {
        self.running
    }
    fn set_running(&mut self, running: bool) {
        self.running = running;
    }
    fn queue(&mut self) -> &mut connector_sync::SyncQueue {
        &mut self.queue
    }
    fn reset_for_rerun(&mut self, target: Option<String>) {
        self.processed = 0;
        self.total = None;
        // The sweep's OWN account, not `None`: the follow-up now answers one queued request at a
        // time, so the row that showed "Queued" is the one that shows "Syncing…" next.
        self.account = target;
        // `started_at_ms` is deliberately NOT reset: the follow-up sweep is a continuation of the
        // same run the user started, so the elapsed timer keeps counting instead of restarting.
    }
    fn begin_pass(&mut self, target: Option<String>) {
        *self = CloudSyncState {
            running: true,
            started_at_ms: Some(epoch_ms()),
            account: target,
            last_report: self.last_report.take(),
            ..Default::default()
        };
    }
    fn asked_for(&mut self) {
        self.by_person = true;
    }
    fn end_run(&mut self) {
        let by = connector_sync::StartedBy::from_person(self.by_person);
        let run = self.run_report.take();
        self.announce = connector_sync::settle_report(by, run, &mut self.last_report);
    }
}

impl connector_sync::SyncSlot for LocalFolderSyncState {
    fn running(&self) -> bool {
        self.running
    }
    fn set_running(&mut self, running: bool) {
        self.running = running;
    }
    fn queue(&mut self) -> &mut connector_sync::SyncQueue {
        &mut self.queue
    }
    fn reset_for_rerun(&mut self, target: Option<String>) {
        self.processed = 0;
        self.total = None;
        self.folder = target;
        // `started_at_ms` deliberately kept — see the cloud slot above.
    }
    fn begin_pass(&mut self, target: Option<String>) {
        *self = LocalFolderSyncState {
            running: true,
            started_at_ms: Some(epoch_ms()),
            folder: target,
            last_report: self.last_report.take(),
            ..Default::default()
        };
    }
    fn asked_for(&mut self) {
        self.by_person = true;
    }
    fn end_run(&mut self) {
        let by = connector_sync::StartedBy::from_person(self.by_person);
        let run = self.run_report.take();
        self.announce = connector_sync::settle_report(by, run, &mut self.last_report);
    }
}

/// A snapshot of the currently-running backup or restore (if any), shared so the Backup
/// settings UI can reflect progress no matter which view is mounted — the same detached
/// model as the Drive sync. Empty / `running:false` when nothing is in flight.
#[derive(Default, Clone, serde::Serialize)]
pub struct BackupState {
    pub running: bool,
    /// What the run is, or the last one was.
    pub kind: Option<backup::BackupKind>,
    /// The file (or for readable documents the folder) the person chose for it. None for a backup to the
    /// cloud and for a restore. Whoever chose a place is told on every tab how it went.
    pub dest: Option<String>,
    /// The person pressed Stop, and the run hasn't come to where it can.
    pub stopping: bool,
    /// When this backup/restore began ([`epoch_ms`]) — see [`CloudSyncState::started_at_ms`]. Stamped
    /// EDGE-TRIGGERED on idle→running: every phase transition emits a `Phase` event, so stamping it
    /// unconditionally there would restart the timer at each phase — worse than the bug it fixes.
    pub started_at_ms: Option<i64>,
    /// The current phase (snapshot/strip/pack/upload/download/restore/validate), or `None` when idle.
    pub phase: Option<backup::BackupPhase>,
    /// The upload that is going on is the copy to the person's own folder. For PM's exit, which waits for that
    /// one to stop (`lock_session`); the windows aren't told.
    #[serde(skip)]
    pub into_folder: bool,
    /// Monotonic `0.0..=1.0` progress within the current phase.
    pub fraction: f32,
    /// The most recent finished op's report, so a user returning to Settings still sees the outcome.
    pub last_report: Option<backup::BackupReport>,
    /// The most recent failure message (cleared when a new op starts).
    pub last_error: Option<String>,
    /// The still-switchable restored vault, if any — the display companion to
    /// `pending_restore_keys` (which holds the actual key). Set when a restore stages a vault,
    /// cleared when the user switches to it. Carries NO key, only the summary the UI already got
    /// back from the restore command, so the Backup panel can re-offer "switch to it" after being
    /// closed and reopened. In-memory like the key map: it survives a UI remount but not an app
    /// restart (matching that a restore not switched-to in a session is simply re-done).
    pub pending_restore: Option<commands::RestoreSummary>,
}

impl BackupState {
    /// A run begins: what it is, and where it goes if the person chose that.
    pub(crate) fn begin(&mut self, kind: backup::BackupKind, dest: Option<String>) {
        (self.kind, self.dest, self.stopping) = (Some(kind), dest, false);
    }

    /// Take in an event of the run, and say what goes out to the windows for it.
    pub(crate) fn hear(&mut self, event: backup::BackupEvent) -> backup::BackupTold {
        use backup::BackupEvent;
        match &event {
            BackupEvent::Phase { phase, fraction } => {
                // Edge-triggered on idle→running: EVERY phase transition arrives as a `Phase` event,
                // so stamping unconditionally would reset the elapsed timer at snapshot→pack→upload
                // and read even more wrongly than the mount-time fallback it replaces.
                if !self.running {
                    self.started_at_ms = Some(epoch_ms());
                }
                self.running = true;
                self.phase = Some(*phase);
                self.fraction = *fraction;
                self.last_error = None;
                // …and drop the PREVIOUS run's outcome with it. Without this, a panel mounted
                // mid-run replayed the last run's partial-failure banner underneath a live
                // progress bar. Unconditional is fine here (unlike `started_at_ms` above, which
                // must be edge-triggered): clearing is idempotent, and nothing reads
                // `last_report` while a run is in flight.
                self.last_report = None;
            }
            BackupEvent::Finished { report } => {
                self.end();
                self.fraction = 1.0;
                self.last_report = Some(report.clone());
            }
            BackupEvent::Failed { message } => {
                self.end();
                self.last_error = Some(message.clone());
            }
        }
        self.told(event)
    }

    fn end(&mut self) {
        self.running = false;
        self.stopping = false;
        self.started_at_ms = None;
        self.phase = None;
    }

    /// The person pressed Stop: what the windows are told of it, if anything runs.
    pub(crate) fn stop(&mut self) -> Option<backup::BackupTold> {
        let phase = self.phase.filter(|_| self.running)?;
        self.stopping = true;
        let fraction = self.fraction;
        Some(self.told(backup::BackupEvent::Phase { phase, fraction }))
    }

    fn told(&self, event: backup::BackupEvent) -> backup::BackupTold {
        backup::BackupTold {
            kind: self.kind,
            dest: self.dest.clone(),
            stopping: self.stopping,
            event,
        }
    }
}

pub struct AppState {
    /// The open store, or `None` when the vault is locked — a passphrase/shareable
    /// vault on a profile that hasn't unlocked it yet. Reach it via [`AppState::conn`],
    /// never by locking the mutex directly, so the locked case is handled uniformly.
    pub db: Mutex<Option<Connection>>,
    /// Which store `db` holds: bumped by every swap of the connection ([`AppState::open_session`],
    /// [`AppState::take_conn`]), always while `db`'s mutex is held, so a reader holding
    /// [`AppState::conn`]'s guard reads the epoch of exactly the store it is using. A mod's frame
    /// session is bound to the epoch it was opened under (`mods::runtime`), so a frame opened over
    /// one vault's store never reads or writes another's (Mods spec §1.8).
    store_epoch: AtomicU64,
    /// How many key changes have touched the open vault's files, which `store_epoch` doesn't see
    /// ([`AppState::mark_vault`]).
    key_changes: AtomicU64,
    /// How many changes of the vault the windows have been told are running
    /// (`vault::migrate::TellTheWindows`).
    told_changing: AtomicU64,
    /// PM was asked to quit during such a change, and does when it is over (`vault::migrate::holds_quit`).
    quit_when_changed: AtomicBool,
    /// The active vault's Markdown dir + cipher, kept in lockstep with `db`: set
    /// together when the store opens, both `None` while locked. Reach it via
    /// [`AppState::markdown_io`].
    pub vault: Mutex<Option<VaultRuntime>>,
    pub sidecar: SidecarManager,
    /// Whether the optional app-lock is open. Starts false;
    /// `unlock_app` sets it on a successful OS verification, and `autolock` takes it back. A soft UI gate only — the
    /// store is already decrypted (see `applock`). Backend-owned so the launch decision
    /// can't be flipped from the webview.
    pub app_unlocked: AtomicBool,
    /// When that ends again while PM runs.
    pub autolock: autolock::AutoLock,
    /// When the person last showed that it's them (`identity::confirm`).
    pub identity: identity::Identity,
    /// This process's random id, written into the vault lockfile so a shared vault's
    /// other instance can tell our heartbeat from its own (see `lock_session`).
    pub instance_id: String,
    /// Cooperative single-writer lock state for the engaged shared vault, if any.
    pub lock_session: Mutex<lock_session::LockSession>,
    /// Reading the connected files again after the person chose otherwise (`file_reading`).
    pub(crate) reading_again: file_reading::Slot,
    /// Snapshot of the currently-running Drive sync (so the UI can resume showing progress after the
    /// user navigates away and back). Empty/`running:false` when no sync is in flight. Listed in
    /// [`AppState::connector_slots`].
    pub drive_sync: Mutex<CloudSyncState>,
    /// Cooperative stop flag for the running Drive sync. `stop_drive_sync` sets it; the sync loop
    /// checks it between files and halts, keeping everything indexed so far. Reset at each sync start.
    pub drive_sync_cancel: AtomicBool,
    /// Snapshot of the currently-running OneDrive sync (the Microsoft sibling of `drive_sync`). Listed
    /// in [`AppState::connector_slots`].
    pub onedrive_sync: Mutex<CloudSyncState>,
    /// Cooperative stop flag for the running OneDrive sync (the sibling of `drive_sync_cancel`).
    pub onedrive_sync_cancel: AtomicBool,
    /// Snapshot of the currently-running local-folder sync (the filesystem sibling of `drive_sync`).
    /// Listed in [`AppState::connector_slots`].
    pub local_sync: Mutex<LocalFolderSyncState>,
    /// Cooperative stop flag for the running local-folder sync (the sibling of `drive_sync_cancel`).
    pub local_sync_cancel: AtomicBool,
    /// The background duplicate check's state (#711): what has landed since the last sweep, whether
    /// one is running, and what it found. In memory for the session — every pair is recomputable
    /// from the store, so persisting it would be a second copy of a derived thing to keep in step
    /// with deletions, re-embeds and dismissals.
    pub duplicate_watch: Mutex<duplicates::DuplicateWatch>,
    /// The people merges that can still be taken back (spec 4.3): before-images in memory only,
    /// each bound to the store epoch it was made in. Always locked while holding (or after) the DB
    /// guard, never the other way round.
    pub people_undo: Mutex<people::merge::UndoShelf>,
    /// The same for a deleted label: its name, who carried it and the groups it was.
    pub label_undo: Mutex<contacts_sync::label_undo::LabelShelf>,
    /// The vCard file read for an import and not yet imported (spec 5.2): one parse in memory for
    /// ten minutes, bound to the store epoch it was read under. Locked while holding (or after) the
    /// DB guard, never the other way round.
    pub people_import: Mutex<people::import::ImportHold>,
    /// Snapchat's data export while its window is open: other people's names and messages, in memory only,
    /// bound to the store epoch. Locked like `people_import`.
    pub snapchat: Mutex<held_export::Held<snapchat::Export>>,
    /// The same for chats exported from WhatsApp.
    pub whatsapp: Mutex<held_export::Held<whatsapp::Export>>,
    /// The same for somebody's connections on LinkedIn, or followers on Instagram.
    pub network_export: Mutex<held_export::Held<network_export::Export>>,
    /// A Notion export that is being read or brought over (`notion::run`). Never locked while the DB guard is
    /// taken: only after it, or without it.
    pub notion: notion::run::Runtime,
    /// The web searches of chat messages that have no reply yet, so that sending one again doesn't pay
    /// for its search twice. In memory only, for minutes, bound to the store epoch.
    pub web_unanswered: websearch::Unanswered,
    /// The web pages under answers given since PM opened (`websearch::Links`).
    pub web_links: websearch::Links,
    /// The person's other devices, and a code that waits for one (`linked::run`).
    pub links: linked::run::Links,
    /// The PDF the document reader has open, whose pages are drawn as they are reached. In memory only,
    /// bound to the store epoch, let go of when the reader closes.
    pub shown_pdf: commands::ShownPdf,
    /// The connected documents the editor has open, as they were read, and the turn to send an edit of one.
    /// In memory only, bound to the store epoch.
    pub edits_at_hand: commands::EditsAtHand,
    /// The person opened a cloud file PM is to keep a copy of, or changed what it keeps
    /// (`file_copies::fetch`).
    pub copies_wanted: tokio::sync::Notify,
    /// The model whose last filing vocabulary couldn't be used, so it isn't asked again (#684). In
    /// memory only, bound to the store epoch.
    pub seed_refusals: review::SeedRefusals,
    /// What the Google Contacts sync remembers between passes (backoff, which pass is running, a
    /// vCard import committing). In memory only, bound to the store epoch it was learned in.
    pub contacts_sync: contacts_sync::Runtime,
    /// What the mail sync remembers between passes (which one is running, what an account waits for).
    /// In memory only, bound to the store epoch it was learned in.
    pub mail: mail::Runtime,
    /// Which Google Health accounts are being read, and what stopped the last look at one.
    pub health: health::reading::Runtime,
    /// Snapshot of the currently-running index rebuild, so the Documents tab (and the Settings
    /// rebuild modal) can resume showing progress after the user navigates away and back — the
    /// ingest sibling of `drive_sync`.
    pub ingest_job: Mutex<IngestJobState>,
    /// The re-tag pass's live snapshot — the ingest sibling, for the same reason. Both phases of a
    /// re-tag outlive the Teach tab that started them, and the tab router unmounts that tab.
    pub retag_job: Mutex<RetagJobState>,
    /// Single-flight for the whole re-tag pass, held across BOTH phases. Without it, switching tabs
    /// resets the component-local `working` flag and a second pass can be started over a first —
    /// and `retag_assign` OPENS by clearing every staged proposal, so the second pass would wipe
    /// the first's half-staged work.
    pub retag_busy: AtomicBool,
    /// Single-flight guard for the rebuild, and the flag every other indexing writer defers to while one
    /// runs (see [`AppState::rebuild_running`]). Two overlapping rebuilds are not merely wasteful — they
    /// fight over the same rows, and on the vector-width arm (which still clears the store) the second's
    /// `DELETE FROM documents` destroys the first's in-progress work. The UI's own guard is
    /// component-local and resets on remount, which made that reachable by simply switching tabs and
    /// clicking again.
    ///
    /// Not only a Rebuild takes it: a save in the document editor, a change to the vault's key or place,
    /// and the others in [`IndexHolder`] do too. Take it with [`AppState::claim_index`]. The flag is whose
    /// it is, `None` when it is nobody's: as two values, a change that had just taken the first was
    /// nameless for a moment and passed for a Rebuild, which a hand-off doesn't wait for.
    index_holder: Mutex<Option<IndexHolder>>,
    /// Who is keeping the vault's key and place still ([`AppState::hold_vault`]).
    vault_holds: Mutex<vault::hold::Holds>,
    /// When the user was last active (a chat send / an ingest). The idle chat-indexer (`chat_index`)
    /// reads this so it only runs during a lull and never competes with active use.
    pub last_user_activity: Mutex<Instant>,
    /// Single-flight guard shared by the chat-index launch sweep and idle loop, so the two never overlap.
    pub chat_index_busy: AtomicBool,
    /// Single-flight guard shared by the rolling-summary eager nudge and the launch/idle scheduler
    /// (`chat_summary`), so a per-conversation extend and a full reconcile never overlap.
    pub summary_busy: AtomicBool,
    /// Single-flight guard shared by the chat-title eager nudge and the launch catch-up (`chat_title`),
    /// so a per-conversation title generation and a full reconcile never overlap.
    pub title_busy: AtomicBool,
    /// Single-flight guard shared by the chat-preference eager nudge and the launch catch-up
    /// (`chat_prefs`), so a per-conversation extraction and a full reconcile never overlap.
    pub prefs_busy: AtomicBool,
    /// Snapshot of the currently-running encrypted backup / restore, so the Backup settings UI can
    /// resume showing progress after the user navigates away and back (the sibling of `drive_sync`).
    pub backup_state: Mutex<BackupState>,
    /// Cooperative stop flag for the running backup, export or restore. `stop_backup` sets it, and so
    /// does PM's exit; the pack/restore loop checks it between reads and aborts. Reset at the start of
    /// each op ([`AppState::claim_backup_slot`]).
    pub backup_cancel: AtomicBool,
    /// Single-flight guard so a manual backup, a manual restore, a scheduled backup and an export can
    /// never overlap and contend for the DB snapshot / archive file. A switch to a restored vault and the
    /// deletion of a shared one take it too: neither may leave a backup behind that is of the vault from
    /// before it.
    ///
    /// It carries a DATA-SAFETY property as well as that UX one: `wipe::wipe_pm_data` takes this
    /// guard for the whole erase, so while it is set no backup, export or restore can start, and an
    /// erase requested while one IS in flight is refused outright. Without that, an upload finishing after
    /// "Remove PM data" reported success would leave a fully decryptable `.pmbackup` of the erased
    /// vault on a remote (it embeds the DB key, so it restores anywhere with the passphrase the user
    /// still knows), and a restore finishing after it would strand one in `restored-vaults/`.
    /// Anything that widens the set of doors taking this guard must keep that sentence true.
    ///
    /// Taken before anything else a run needs (the order in `vault::hold`). Reach it through
    /// [`AppState::claim_backup_slot`], never a bare `load` — a check-then-act read loses the race by
    /// construction, because the scheduler does a DB read and an async Proton probe between
    /// `ready_to_backup` and the acquire inside `run_backup`. Note also that `BackupState.running`
    /// (the display snapshot) is NOT this: `emit_backup_progress` clears it on `Finished`/`Failed`
    /// while the guard is still held and the run is still winding down, so it is a UI hint only.
    pub backup_busy: AtomicBool,
    /// Keys recovered by a restore, held in memory (never the keychain) keyed by the restored
    /// folder, until the user explicitly switches to that vault. Deferring the keychain write to the
    /// switch keeps a restore-you-never-switch-to from clobbering the LIVE vault's cached key. Dropped
    /// (and zeroized) on exit; a restore not switched-to in this session is simply re-done.
    pub pending_restore_keys: Mutex<std::collections::HashMap<String, secret::Secret>>,
    /// Why the store is unavailable beyond "locked, needs the passphrase" — a classified
    /// [`error::VaultFault`]: a boot-time open failure (transient AV/search-indexer file
    /// lock, disk I/O), an unreachable pointed root (access denied / folder gone), or a
    /// mid-session loss detected by the lock watcher. `None` for the normal cases (open,
    /// or merely `needs_unlock`). Set in `setup`/`engage`/the watcher; cleared by
    /// [`AppState::open_session`] on every successful open path, and re-armed by
    /// `retry_open_vault` on a failed retry. Drives `vault_status.fault` and the honest
    /// [`session_unavailable_message`] — "access denied" must never masquerade as
    /// "the vault is locked" (the ACL-lockout incident).
    pub vault_fault: Mutex<Option<error::VaultFault>>,
    /// The standing "this vault's settings file was altered outside PM" notice, if any — the
    /// user-facing half of [`vault::MetaAuthReport`]. Held rather than emitted because boot has no
    /// listener yet: `unlock_vault` and `adopt_shared_vault` can fire `vault://meta-warning` at a
    /// webview that is already up, but a vault opened from a cached key comes up before the frontend
    /// subscribes, so the boot report had nowhere to go but stderr. Surfaced through
    /// `vault_status.meta_warning`, which the app reads on load, and it STAYS set: a tampered meta is
    /// no longer re-signed on open, so the condition is real until the file is legitimately rewritten.
    pub meta_warning: Mutex<Option<String>>,
    /// See [`AppState::vault_notice`].
    vault_notice: Mutex<Option<String>>,
    /// See [`AppState::fresh_start`].
    fresh_start: Mutex<Option<String>>,
    /// Single-flight guard for the daily-briefing regeneration. A `tokio::Mutex` rather than the
    /// [`BusyGuard`] pattern above because the wanted semantics differ: a second caller must WAIT
    /// for the running generation and take its result, not give up. The briefing is shown in up to
    /// three places at once (Focus card, sidebar panel, always-on-top window) plus three background
    /// triggers, and each webview has its own frontend guard that cannot see the others — so
    /// "collapse concurrent refreshes" has to be enforced here. Without it, two overlapping model
    /// calls race on the stored trio and can pair an OLDER body with a NEWER timestamp.
    pub briefing_refresh: tokio::sync::Mutex<()>,
    /// How far the day's plan is while it is being made, for a window that opens in the middle of it.
    pub planning: Mutex<Option<commands::Planning>>,
    /// The question typed in the Focus box that the assistant is answering (#1446).
    pub focus_talk: commands::FocusTalk,
    /// The mail the assistant is writing words for (#1498).
    pub mail_writing: commands::MailWriting,
    /// What chats are looking up on the web for the Focus box (#1446).
    pub lookups: commands::Lookups,
    /// Set when something that feeds the briefing changes (a calendar sync landing events, a
    /// milestone edited, a flag resolved). The briefing scheduler consumes it on its next tick, so
    /// a burst of edits coalesces into ONE check — and that check still only spends a model call
    /// if the facts actually differ. See [`briefing::nudge`].
    pub briefing_dirty: AtomicBool,
    /// Local-endpoint runtime (#297): the single-inference slot (chat preempts background), the
    /// dead-host circuit breaker, and the per-endpoint context-window cache. In-memory — a restart
    /// re-probes, since the loaded model / window can change across relaunches.
    pub local_ai: local_slot::LocalRuntime,
    /// Power saving: when it is on, and what it saves on.
    pub saver: power_saving::Saver,
    /// Calendar editing (#884): open editors, writes on their way to Google, saves the next sync
    /// mustn't undo, and the single-flight lock calendar syncs take. In memory; see
    /// `commands::calendar_edit`.
    pub calendar_edit: commands::CalendarEditState,
    /// The travel check's location reads (spec 4.3): the two newest readings (zone names, never a
    /// position), the last status, and the single-flight lock that lets one read run at a time
    /// across windows. In memory only, never stored; forgotten when location is turned off. See
    /// `location::cadence`.
    pub travel_location: location::cadence::Runtime,
}

/// The sentence a command gets when it needs the store but the session is closed. Pure
/// so it unit-tests: `None` keeps today's "the vault is locked" (a passphrase vault
/// awaiting unlock); a Denied fault names the real problem and the way out; anything
/// else surfaces its own message with a pointer to Settings → Data & Security, where the vault is.
pub(crate) fn session_unavailable_message(fault: Option<&error::VaultFault>) -> String {
    match fault {
        None => "the vault is locked".to_string(),
        Some(f) if f.code == error::VaultFaultCode::Denied => format!(
            "PM lost access to the vault folder — {} — use Repair access in Settings → Data & Security",
            f.message
        ),
        Some(f) => format!("{} — check Settings → Data & Security", f.message),
    }
}

/// Single-flight guard with RAII release. [`BusyGuard::acquire`] returns `Some` if it flipped the flag
/// `false → true` (this caller won the single-flight), or `None` if another pass already holds it. The flag
/// resets to `false` when the guard drops — crucially including an unwinding panic, unlike a trailing
/// `store(false)`. A background task (title / summary / prefs / index sweep) that panics
/// mid-op therefore can't leave its subsystem's flag stuck `true`, which would otherwise silently wedge that
/// feature (its eager nudge AND its scheduler both short-circuit on the flag) until the app restarts.
pub(crate) struct BusyGuard<'a>(&'a AtomicBool);

impl<'a> BusyGuard<'a> {
    pub(crate) fn acquire(flag: &'a AtomicBool) -> Option<Self> {
        use std::sync::atomic::Ordering::SeqCst;
        flag.compare_exchange(false, true, SeqCst, SeqCst)
            .ok()
            .map(|_| BusyGuard(flag))
    }
}

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Who has the index ([`AppState::claim_index`]), so whoever is turned away can be told what is really
/// going on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IndexHolder {
    Rebuild,
    /// The document editor, for the moment its write takes.
    Saving,
    /// `vault::migrate::migrate_vault`: a key change, a change of the files' encryption, a move.
    VaultChange,
    /// One of those that stopped half-way. The next launch puts its backup back over the whole vault, so
    /// anything written until then would be lost: the flag is never let go of.
    VaultChangeFailed,
    /// The Documents list's look for files deleted outside PM.
    VaultCheck,
    /// "Remove and fetch again" for the connected files.
    ConnectorReset,
    /// A Google Drive account that is disconnected, and everything PM indexed of it with it.
    Disconnect,
    /// The shared vault going over to another account that asked for it (`lock_session`).
    HandOff,
}

impl IndexHolder {
    /// Whether it lets go of the index in a moment, so that waiting for it is better than giving up.
    pub(crate) fn is_passing(self) -> bool {
        match self {
            Self::Saving
            | Self::VaultCheck
            | Self::ConnectorReset
            | Self::Disconnect
            | Self::HandOff => true,
            Self::Rebuild | Self::VaultChange | Self::VaultChangeFailed => false,
        }
    }

    /// Why something else has to wait, as the person is told it.
    pub(crate) fn busy_message(self) -> &'static str {
        match self {
            Self::Rebuild => {
                "PM is rebuilding the search index right now. Try again once it's finished."
            }
            Self::Saving => "PM is saving a document. Try again in a moment.",
            Self::VaultChange => "PM is changing your vault right now. Try again once it's finished.",
            Self::VaultChangeFailed => {
                "A change to your vault didn't finish. Restart PM, which puts the vault back as it was \
                 before the change, then try again."
            }
            Self::VaultCheck => "PM is checking your vault's files. Try again in a moment.",
            Self::ConnectorReset => {
                "PM is removing your connected files so it can fetch them again. Try again in a moment."
            }
            Self::Disconnect => {
                "PM is removing what it indexed of a disconnected account. Try again in a moment."
            }
            Self::HandOff => {
                "PM is handing this shared vault over to the other account that asked for it."
            }
        }
    }
}

/// The index, held under a name. Let go of on drop, a panic's included.
pub(crate) struct IndexClaim<'a> {
    pub(crate) state: &'a AppState,
}

impl IndexClaim<'_> {
    /// Never let go of it: nothing may write to this vault before PM starts again.
    pub(crate) fn keep_until_restart(self) {
        *self.state.index_flag() = Some(IndexHolder::VaultChangeFailed);
        std::mem::forget(self);
    }
}

impl Drop for IndexClaim<'_> {
    fn drop(&mut self) {
        *self.state.index_flag() = None;
    }
}

/// How long a write or a button press waits for the index. Long enough for a save or the Documents list's
/// look at the vault, which take the flag for a moment; a Rebuild is not worth waiting for.
pub(crate) const INDEX_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// How often a waiter looks again.
const INDEX_POLL: std::time::Duration = std::time::Duration::from_millis(50);

/// What whoever needs the slot is told while somebody else has it ([`AppState::claim_backup_slot`]).
const SLOT_TAKEN: &str =
    "PM is making or restoring a backup, exporting your data, or switching or removing a vault right now. \
     Wait for that to finish, then try again. You can stop a backup or an export in Settings → Backup.";

impl AppState {
    /// The one slot of whatever carries a whole vault in, out or away: a backup, an export, a restore, a
    /// switch to a restored vault, the deletion of a shared one. Never waited for. Take it before the claim
    /// of a vault change or a hold, and keep it to the very end, an upload included.
    ///
    /// Whoever has it hasn't been told to stop yet: what the last one was told is over with it.
    pub(crate) fn claim_backup_slot(&self) -> error::Result<BusyGuard<'_>> {
        let slot = BusyGuard::acquire(&self.backup_busy)
            .ok_or_else(|| error::Error::Other(SLOT_TAKEN.into()))?;
        self.backup_cancel
            .store(false, std::sync::atomic::Ordering::SeqCst);
        Ok(slot)
    }

    /// Take the flag a Rebuild holds, or say who has it. Never with the DB guard held: the other holders
    /// take the flag first.
    pub(crate) fn claim_index(
        &self,
        holder: IndexHolder,
    ) -> std::result::Result<IndexClaim<'_>, IndexHolder> {
        let mut flag = self.index_flag();
        if let Some(other) = *flag {
            return Err(other);
        }
        *flag = Some(holder);
        Ok(IndexClaim { state: self })
    }

    /// Held only to read or write the one value, so a poisoned lock is as good as any.
    fn index_flag(&self) -> std::sync::MutexGuard<'_, Option<IndexHolder>> {
        self.index_holder
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A Rebuild that starts, or ends, for a test that has no claim to keep.
    #[cfg(test)]
    pub(crate) fn pretend_to_rebuild(&self, running: bool) {
        *self.index_flag() = running.then_some(IndexHolder::Rebuild);
    }

    /// [`Self::claim_index`] for async code: a holder that is only passing is waited for, up to `limit`
    /// (`None`: until it has let go), and any other is the answer at once. Sleeps on the timer, so it
    /// never holds up a worker.
    pub(crate) async fn claim_index_soon(
        &self,
        holder: IndexHolder,
        limit: Option<std::time::Duration>,
    ) -> std::result::Result<IndexClaim<'_>, IndexHolder> {
        let since = Instant::now();
        loop {
            match self.claim_index(holder) {
                Err(other) if other.is_passing() && limit.is_none_or(|l| since.elapsed() < l) => {}
                done => return done,
            }
            tokio::time::sleep(INDEX_POLL).await;
        }
    }

    /// Whether the index is anybody's, waiting as [`Self::claim_index_soon`] does. For what can't run
    /// beside the holder and doesn't take the flag itself.
    pub(crate) async fn index_free_soon(&self) -> std::result::Result<(), IndexHolder> {
        let since = Instant::now();
        loop {
            match self.index_holder() {
                None => return Ok(()),
                Some(holder) if holder.is_passing() && since.elapsed() < INDEX_WAIT => {}
                Some(holder) => return Err(holder),
            }
            tokio::time::sleep(INDEX_POLL).await;
        }
    }

    /// [`Self::claim_index`], waiting a little for whoever has it. Blocking: never on the main thread or
    /// an async worker.
    pub(crate) fn wait_to_claim_index(
        &self,
        holder: IndexHolder,
    ) -> std::result::Result<IndexClaim<'_>, IndexHolder> {
        let until = Instant::now() + INDEX_WAIT;
        loop {
            match self.claim_index(holder) {
                Err(_) if Instant::now() < until => {
                    std::thread::sleep(INDEX_POLL);
                }
                done => return done,
            }
        }
    }

    /// Who has the flag now, `None` when nobody does.
    pub(crate) fn index_holder(&self) -> Option<IndexHolder> {
        *self.index_flag()
    }

    /// The state as launch builds it: the store and its vault runtime as the boot open left them
    /// (both `None` for a vault that opened locked, or failed to open), the boot's fault and meta
    /// notice, and everything else at rest. One constructor so a test can build exactly what launch
    /// manages, and so a new field has one place to be initialised.
    pub(crate) fn new(
        db: Option<Connection>,
        vault: Option<VaultRuntime>,
        sidecar: SidecarManager,
        vault_fault: Option<error::VaultFault>,
        meta_warning: Option<String>,
    ) -> Self {
        AppState {
            db: Mutex::new(db),
            store_epoch: AtomicU64::new(0),
            key_changes: AtomicU64::new(0),
            told_changing: AtomicU64::new(0),
            quit_when_changed: AtomicBool::new(false),
            vault: Mutex::new(vault),
            sidecar,
            app_unlocked: AtomicBool::new(false),
            autolock: autolock::AutoLock::default(),
            identity: identity::Identity::default(),
            instance_id: vault::lock::new_instance_id(),
            lock_session: Mutex::new(lock_session::LockSession::default()),
            reading_again: Default::default(),
            drive_sync: Mutex::new(CloudSyncState::default()),
            drive_sync_cancel: AtomicBool::new(false),
            onedrive_sync: Mutex::new(CloudSyncState::default()),
            onedrive_sync_cancel: AtomicBool::new(false),
            local_sync: Mutex::new(LocalFolderSyncState::default()),
            local_sync_cancel: AtomicBool::new(false),
            duplicate_watch: Mutex::new(duplicates::DuplicateWatch::default()),
            people_undo: Mutex::new(people::merge::UndoShelf::default()),
            label_undo: Mutex::new(contacts_sync::label_undo::LabelShelf::default()),
            people_import: Mutex::new(people::import::ImportHold::default()),
            snapchat: Mutex::default(),
            whatsapp: Mutex::default(),
            network_export: Mutex::default(),
            notion: notion::run::Runtime::default(),
            web_unanswered: websearch::Unanswered::default(),
            web_links: websearch::Links::default(),
            links: linked::run::Links::default(),
            shown_pdf: commands::ShownPdf::default(),
            edits_at_hand: commands::EditsAtHand::default(),
            copies_wanted: tokio::sync::Notify::new(),
            seed_refusals: review::SeedRefusals::default(),
            contacts_sync: contacts_sync::Runtime::default(),
            mail: mail::Runtime::default(),
            health: health::reading::Runtime::default(),
            ingest_job: Mutex::new(IngestJobState::default()),
            retag_job: Mutex::new(RetagJobState::default()),
            retag_busy: AtomicBool::new(false),
            index_holder: Mutex::new(None),
            vault_holds: Mutex::default(),
            last_user_activity: Mutex::new(Instant::now()),
            chat_index_busy: AtomicBool::new(false),
            summary_busy: AtomicBool::new(false),
            title_busy: AtomicBool::new(false),
            prefs_busy: AtomicBool::new(false),
            backup_state: Mutex::new(BackupState::default()),
            backup_cancel: AtomicBool::new(false),
            backup_busy: AtomicBool::new(false),
            pending_restore_keys: Mutex::new(std::collections::HashMap::new()),
            vault_fault: Mutex::new(vault_fault),
            meta_warning: Mutex::new(meta_warning),
            vault_notice: Mutex::default(),
            fresh_start: Mutex::default(),
            briefing_refresh: tokio::sync::Mutex::new(()),
            planning: Mutex::default(),
            focus_talk: commands::FocusTalk::default(),
            mail_writing: commands::MailWriting::default(),
            lookups: commands::Lookups::default(),
            briefing_dirty: AtomicBool::new(false),
            local_ai: local_slot::LocalRuntime::default(),
            saver: power_saving::Saver::default(),
            calendar_edit: commands::CalendarEditState::default(),
            travel_location: location::cadence::Runtime::default(),
        }
    }

    /// A state over a fresh store in `dir` (keyed by `db_key`) with its vault runtime, as an open
    /// leaves it: the real lock, manifest and Rebuild flag. No sidecar is installed, so a conversion
    /// or an embedding fails, as it may in the field.
    #[cfg(test)]
    pub(crate) fn for_tests(dir: &std::path::Path, db_key: &str) -> Self {
        let conn = db::open(&dir.join("pm.sqlite"), db_key).unwrap();
        let sidecar = SidecarManager::new(sidecar::SidecarPaths {
            source_dir: dir.join("sidecar"),
            venv_dir: dir.join("venv"),
        });
        let vault_root = dir.join("vault-root");
        std::fs::create_dir_all(&vault_root).unwrap();
        let meta = vault::ensure_device_meta(&vault_root).unwrap();
        let resolved = vault::resolve_layout(&vault_root, None);
        let master = vault::master_from_db_key_hex(db_key).unwrap();
        let runtime = VaultRuntime::build(&resolved, &meta, &master);
        Self::new(Some(conn), Some(runtime), sidecar, None, None)
    }

    /// Mark the user as active right now. Bumped on a chat send, on ingest, and — via the
    /// `mark_activity` command (F-08) — on any real webview interaction (reading, scrolling,
    /// triaging, editing), so every idle-gated background job backs off during active use, not only
    /// during chat and imports.
    pub fn mark_user_activity(&self) {
        if let Ok(mut t) = self.last_user_activity.lock() {
            *t = Instant::now();
        }
    }

    /// How long since the last marked user activity (poisoned lock → treat as just-active).
    pub fn idle_for(&self) -> std::time::Duration {
        self.last_user_activity
            .lock()
            .map(|t| t.elapsed())
            .unwrap_or_default()
    }

    /// Whether an index rebuild is running right now. Every other writer of `documents`/`chunks` checks
    /// this and stands down (#371): a rebuild re-reads the whole vault and then sweeps away the documents
    /// it never saw, so a concurrent writer racing that pass could have its brand-new document swept, or —
    /// on the vector-width arm, the one that still clears the store first — written straight into the
    /// wiped window and lost.
    ///
    /// The sweep does not RELY on this (it re-checks each candidate's file on disk before deleting, so a
    /// racing writer's document is kept regardless). This is the cheaper, earlier guard: don't start the
    /// contending work at all.
    pub fn rebuild_running(&self) -> bool {
        self.index_holder().is_some()
    }

    /// Every detached connector-sync slot, in one place. **A new connector MUST be added here.**
    ///
    /// This register is the stand-down gate six background jobs share through
    /// [`AppState::sync_active`]: the backup schedule, the chat index, the chat rolling summary, the
    /// briefing, flag detection and the activity rollup. Omitting a slot fails silently — all six
    /// simply read "nothing is syncing" — which is what shipped for the local-folder slot (audit
    /// B1-7).
    pub fn connector_slots(&self) -> [&dyn connector_sync::SlotStatus; 3] {
        [&self.drive_sync, &self.onedrive_sync, &self.local_sync]
    }

    /// Whether ANY connector sync (Drive, OneDrive, local folder) is running right now — background
    /// jobs defer to all of them so they neither contend for the engine nor act on a half-synced index.
    pub fn sync_active(&self) -> bool {
        connector_sync::any_running(&self.connector_slots())
    }
}

/// A borrow of the open connection. Derefs to [`Connection`], so call sites read just
/// like the old `state.db.lock().unwrap()` did — only the acquisition line changes to
/// `state.conn()?`. Holding it keeps the store locked, exactly as before.
pub struct DbGuard<'a>(MutexGuard<'a, Option<Connection>>);

impl Deref for DbGuard<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.0
            .as_ref()
            .expect("DbGuard is only constructed when the connection is present")
    }
}

impl DerefMut for DbGuard<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        self.0
            .as_mut()
            .expect("DbGuard is only constructed when the connection is present")
    }
}

impl AppState {
    /// Borrow the open store, or a friendly error if the vault is locked (not unlocked
    /// this session) or the lock was poisoned. The single way commands reach the DB. Refused as well for
    /// work that was begun in another vault ([`Self::in_one_vault`]).
    pub fn conn(&self) -> error::Result<DbGuard<'_>> {
        let guard = self
            .db
            .lock()
            .map_err(|_| error::Error::Other("database lock poisoned".into()))?;
        if guard.is_none() {
            return Err(error::Error::Other(session_unavailable_message(
                self.vault_fault().as_ref(),
            )));
        }
        self.check_begun_here()?;
        Ok(DbGuard(guard))
    }

    /// [`Self::conn`], as long as the vault that is open is `vault_id`: for what is written down about a
    /// vault by something that kept nobody from opening another meanwhile (a backup's upload). A move and
    /// a key change leave the id as it is.
    pub(crate) fn conn_of(&self, vault_id: &str) -> error::Result<DbGuard<'_>> {
        let conn = self.conn()?;
        if self.active_vault_id().as_deref() == Some(vault_id) {
            Ok(conn)
        } else {
            Err(error::Error::Other(
                "The vault this belongs to was closed in the meantime.".into(),
            ))
        }
    }

    /// Clear what deletes left behind, if the store wipes ([`db::wipe_step`]), letting go of the
    /// store between steps. A shut store is left for next time. The minute's turn never waits for a
    /// store another job is holding; `quitting`, with no next turn to come, it keeps trying for
    /// [`QUIT_WIPE_TIME`], and a merge still going by then gives way to emptying the WAL. The rebuild
    /// some merges end in can't give way, so quitting leaves it to the next launch.
    pub(crate) fn wipe_leftovers(&self, quitting: bool) {
        let deadline = Instant::now() + QUIT_WIPE_TIME;
        let mut carrying_on = false;
        loop {
            let guard = match self.db.try_lock() {
                Ok(guard) => guard,
                Err(std::sync::TryLockError::WouldBlock)
                    if quitting && Instant::now() < deadline =>
                {
                    // Short enough to get in during another turn's pause between steps.
                    std::thread::sleep(std::time::Duration::from_millis(1));
                    continue;
                }
                Err(_) => return,
            };
            let Some(conn) = guard.as_ref() else {
                return;
            };
            match db::wipe_step(conn, carrying_on, quitting) {
                Ok(true) if quitting && Instant::now() >= deadline => {
                    if let Err(e) = db::empty_wal(conn, quitting) {
                        eprintln!("vault: couldn't clear deleted data: {e}");
                    }
                    return;
                }
                Ok(true) => carrying_on = true,
                Ok(false) => return,
                Err(e) => {
                    eprintln!("vault: couldn't clear deleted data: {e}");
                    return;
                }
            }
            drop(guard);
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    /// Whether something is using the store this moment. For PM's last steps, on the main thread: a change
    /// of the vault can have it for minutes.
    pub(crate) fn store_is_busy(&self) -> bool {
        matches!(self.db.try_lock(), Err(std::sync::TryLockError::WouldBlock))
    }

    /// Whether a thread of PM may be in SQLCipher this moment ([`end_beside_running_work`]). A backup and an
    /// export strip their copy of the store on a connection of their own, and a restore opens one, so for
    /// those it is the slot that tells.
    fn still_works_on_a_store(&self) -> bool {
        self.store_is_busy()
            || self.vault_is_held()
            || self.backup_busy.load(std::sync::atomic::Ordering::SeqCst)
            || self
                .index_holder()
                .is_some_and(|holder| holder != IndexHolder::VaultChangeFailed)
    }

    /// The current vault fault, if any (poison-tolerant — a poisoned slot reads as none).
    pub fn vault_fault(&self) -> Option<error::VaultFault> {
        self.vault_fault.lock().ok().and_then(|g| g.clone())
    }

    /// Record (or clear) why the store is unavailable. Poison-tolerant: fault state is
    /// advisory for the UI, never worth failing a command over.
    pub fn set_vault_fault(&self, fault: Option<error::VaultFault>) {
        if let Ok(mut guard) = self.vault_fault.lock() {
            *guard = fault;
        }
    }

    /// What this launch did about a change to the vault that had stopped, for the person who was making it
    /// (`vault::migrate::recover`). Not a [`Self::meta_warning`], which casts doubt on the vault.
    pub(crate) fn vault_notice(&self) -> Option<String> {
        self.vault_notice.lock().ok().and_then(|g| g.clone())
    }

    /// `None` leaves what there is: a second look finds nothing left to do.
    pub(crate) fn set_vault_notice(&self, notice: Option<String>) {
        if let (Some(notice), Ok(mut guard)) = (notice, self.vault_notice.lock()) {
            *guard = Some(notice);
        }
    }

    /// The same behind what there is, for something else that the person should know as well.
    pub(crate) fn add_to_vault_notice(&self, told: Option<String>) {
        self.set_vault_notice(told.map(|told| match self.vault_notice() {
            Some(before) => format!("{before} {told}"),
            None => told,
        }));
    }

    /// Which vault this run of PM has put aside to start a new one (`vault::old::OldVault::id`), for the
    /// page to say once where it is.
    pub(crate) fn fresh_start(&self) -> Option<String> {
        self.fresh_start.lock().ok().and_then(|g| g.clone())
    }

    pub(crate) fn set_fresh_start(&self, aside: &std::path::Path) {
        if let Ok(mut guard) = self.fresh_start.lock() {
            *guard = aside
                .file_name()
                .map(|name| name.to_string_lossy().into_owned());
        }
    }

    /// The standing meta-tamper notice, if any (poison-tolerant — a poisoned slot reads as none).
    pub fn meta_warning(&self) -> Option<String> {
        self.meta_warning.lock().ok().and_then(|g| g.clone())
    }

    /// Record the outcome of a meta authentication. Only a warning REPLACES what is stored: every
    /// open path calls this, and several run against a vault that isn't the one that raised the
    /// notice, so a clean report must not be able to quietly clear a real one. `clear_meta_warning`
    /// is the deliberate way to drop it.
    pub fn note_meta_report(&self, report: &vault::MetaAuthReport) {
        if let (Some(w), Ok(mut guard)) = (report.warning(), self.meta_warning.lock()) {
            *guard = Some(w);
        }
    }

    /// Drop the meta-tamper notice — for switching to a different vault, where the old vault's
    /// story no longer applies.
    pub fn clear_meta_warning(&self) {
        if let Ok(mut guard) = self.meta_warning.lock() {
            *guard = None;
        }
    }

    /// Open the session after an unlock / open-existing succeeds: install the
    /// connection and its Markdown runtime together, so `db` and `vault` never drift.
    pub fn open_session(&self, conn: Connection, runtime: VaultRuntime) -> error::Result<()> {
        {
            let mut db = self
                .db
                .lock()
                .map_err(|_| error::Error::Other("database lock poisoned".into()))?;
            let mut vault = self
                .vault
                .lock()
                .map_err(|_| error::Error::Other("vault lock poisoned".into()))?;
            *db = Some(conn);
            *vault = Some(runtime);
            // Under `db`'s guard, so whoever holds the guard next sees the new store's epoch.
            self.store_epoch
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            // The same rule as `take_conn`: a new store never inherits another's notes.
            direct_providers::forget_all_seen();
            // ...nor another vault's "not working" memory of its models and keys (a restore, an
            // unlock of a different vault, a shared-vault switch all land here).
            entry_health::global().clear_all();
            self.clear_people_undo();
            // A speed measurement begun in the old store has nowhere to go. Under `db`'s guard,
            // before its latch, as the measurement's own write takes the two.
            self.local_ai
                .stop_measure(local_slot::StopReason::VaultClosed);
        }
        // The one choke point that heals fault state: every successful open path (retry,
        // unlock, adopt, repair, curtain take-over) lands here, so none can leave a stale
        // "vault unreachable" story behind.
        self.set_vault_fault(None);
        // The guards are dropped above: every step re-locks what it needs.
        self.after_store_open();
        self.links.look();
        Ok(())
    }

    /// Everything a store needs once it is open, whichever way it opened: at launch, by an unlock, a
    /// join, a repair, a retry or a curtain take-over, all of which pass through
    /// [`Self::open_session`]. Launch used to repeat these steps by hand and missed the Local AI
    /// switch when it was added: every store opened at launch then kept Local AI reading off for the
    /// whole session. Some of them write, so for a shared vault its lock has been taken by then
    /// (`lock_session::open_here`).
    ///
    /// Best-effort throughout, and a no-op on a closed store: a hiccup here never blocks the open.
    /// Idempotent.
    pub(crate) fn after_store_open(&self) {
        // The rules reconcile re-locks both guards to (re)build the rules file or restore the mirror
        // from it. The index-only manifest reconcile runs AFTER it (it resolves item projects
        // through the rebuilt aliases).
        let rules_reconciled = self.reconcile_entity_rules();
        self.reconcile_index_only();
        // After both, so it reads the aliases they rebuilt.
        self.register_unlisted_projects(rules_reconciled);
        // Repair chat vault files stripped by the pre-3.81.2 organisation-write bug. Runs on every
        // open, launch included, so an affected store is healed during ordinary use, before the user
        // can reach any surface that would make the damage permanent and well before anyone reaches
        // for Rebuild — which is also independently guarded (`rebuild_core` calls this first).
        self.reconcile_chat_identity();
        // Teach the On battery latch this store's threshold now, not at the watcher's next tick. On
        // a passphrase vault the store was shut at launch, so the latch has been running on "never",
        // and the launch baseline — there so a cold start on battery can't load a model before the
        // policy engages — would otherwise arrive up to a poll after the first message.
        self.learn_power_threshold();
        // The Local AI switch (D7), decided on this store's first open and then read: the loops
        // park on it and the executor's gate reads it, and neither can read the store itself.
        self.learn_local_ai_switch();
        // People saved before search read usernames are found by them too.
        self.refresh_people_keys();
        // Remove the people who have been in Trash for 30 days (E4). After unlock by construction:
        // `conn()` refuses on a locked vault, so a store that is still shut is never touched.
        self.purge_expired_people();
        // Social rows an older PM stored in a form the address books no longer read them as.
        self.repair_social_rows();
        // Jobs, schools and dates an older PM wrongly took for ones Google doesn't keep.
        self.retry_dated_entries();
    }

    /// [`people::outbox::retry_dated_entries`]. Best-effort, and the line holds a count.
    fn retry_dated_entries(&self) {
        let Ok(conn) = self.conn() else { return };
        match people::outbox::retry_dated_entries(&conn) {
            Ok(0) => {}
            Ok(n) => eprintln!("people: {n} contacts send their work, school and dates again"),
            Err(e) => eprintln!("people: contact dates retry skipped ({e})"),
        }
    }

    /// [`people::social::repair_stored`]. Best-effort like every open-time step, and the line holds
    /// a count, never a contact's value.
    fn repair_social_rows(&self) {
        let Ok(conn) = self.conn() else { return };
        match people::social::repair_stored(&conn) {
            Ok(0) => {}
            Ok(n) => eprintln!("people: put {n} stored social links into today's form"),
            Err(e) => eprintln!("people: social link repair skipped ({e})"),
        }
    }

    /// Register any project that only has its row ([`projects::register_unlisted`]), then give any
    /// with no identity record one ([`projects::mint_unlisted_entities`]) and write the rules file.
    /// The second half only after a rules reconcile that succeeded. Best-effort like every open-time
    /// step: a failure is logged and never blocks the open.
    fn register_unlisted_projects(&self, rules_reconciled: bool) {
        let Ok(conn) = self.conn() else { return };
        if let Err(e) = projects::register_unlisted(&conn) {
            eprintln!("projects: registering document-less projects skipped ({e})");
        }
        if !rules_reconciled {
            return;
        }
        let made = projects::mint_unlisted_entities(&conn);
        // The rules sync takes the guard itself.
        drop(conn);
        match made {
            Ok(0) => {}
            Ok(_) => self.sync_entity_rules(),
            Err(e) => eprintln!("projects: giving projects their record skipped ({e})"),
        }
    }

    /// [`people::refresh_link_keys`]. Best-effort like every open-time step, and the line holds a
    /// count, never a contact's value.
    fn refresh_people_keys(&self) {
        let Ok(conn) = self.conn() else { return };
        match people::refresh_link_keys(&conn) {
            Ok(0) => {}
            Ok(n) => eprintln!("people: made {n} findable by their usernames"),
            Err(e) => eprintln!("people: refreshing the search keys skipped ({e})"),
        }
    }

    /// Purge the people trashed more than 30 days ago, keeping only a Google tombstone of ids
    /// ([`people::purge_expired`]). Best-effort like every open-time step: a failure is logged
    /// without a single contact value (the error is a database or fixed-words one) and never blocks
    /// the open; the next open tries again. A no-op while the vault is locked.
    fn purge_expired_people(&self) {
        let Ok(conn) = self.conn() else { return };
        match people::purge_on_open(&conn) {
            Ok(0) => {}
            Ok(n) => eprintln!("people: purged {n} from Trash"),
            Err(e) => eprintln!("people: Trash purge skipped ({e})"),
        }
    }

    /// Hand the open store's Local AI switch to the runtime, writing D7's default down first if the
    /// store has none yet. Best-effort like the reconcilers: a store whose write fails is still read
    /// (the default without the row), and one that can't be read at all keeps the runtime's last
    /// answer rather than blocking the open. The guard closes before the runtime is told.
    fn learn_local_ai_switch(&self) {
        let on = self.conn().ok().and_then(|conn| {
            local_ai_switch::stamp_default(&conn)
                .or_else(|e| {
                    eprintln!("local ai: couldn't record the switch's default ({e})");
                    local_ai_switch::read(&conn)
                })
                .ok()
        });
        if let Some(on) = on {
            self.local_ai.set_local_ai_on(on);
        }
    }

    /// Hand the open store's On battery threshold to the latch (#432). The DB guard is dropped
    /// before the latch's leaf lock is taken, so the two are never held together.
    pub(crate) fn learn_power_threshold(&self) {
        let learned = self.conn().ok().and_then(|conn| power::stored_level(&conn));
        if let Some((t, wait)) = learned {
            self.local_ai.power_apply_wait(wait);
            self.local_ai
                .power_apply_threshold(t, std::time::Instant::now());
        }
        self.learn_power_saving();
    }

    /// The open store's choices for power saving. What follows from them is the watcher's, which
    /// `power_apply_wait` above has woken, or the caller's ([`power_saving::settle`]).
    pub(crate) fn learn_power_saving(&self) {
        let choices = self
            .conn()
            .ok()
            .and_then(|conn| power_saving::Choices::read(&conn).ok());
        if let Some(choices) = choices {
            self.saver.learn(choices, std::time::Instant::now());
        }
    }

    /// Take the open connection out of the session, closing the store (the `Drop` of the
    /// returned `Connection` releases SQLite's file lock). Used by a vault relocation,
    /// which must unlock the DB file before it can be copied; the caller reopens at the
    /// new location afterwards. Leaves the vault locked (`None`) in the meantime.
    pub fn take_conn(&self) -> error::Result<Option<Connection>> {
        let mut guard = self
            .db
            .lock()
            .map_err(|_| error::Error::Other("database lock poisoned".into()))?;
        self.store_epoch
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        // What failed calls learned about a direct provider's key (free, paid, a spent allowance)
        // belongs to the store it was learned in: a locked or replaced vault starts clean.
        direct_providers::forget_all_seen();
        // And what PM remembered about a model or a key failing: it was learned on that vault's keys.
        entry_health::global().clear_all();
        self.clear_people_undo();
        // Nothing more can be kept in it, so a speed measurement gives the model back now.
        self.local_ai
            .stop_measure(local_slot::StopReason::VaultClosed);
        self.links.look();
        Ok(guard.take())
    }

    /// Close the store as PM exits, unless something is using it this moment: quitting never waits for
    /// that. Whether it is closed now.
    pub(crate) fn close_if_idle(&self) -> bool {
        match self.db.try_lock() {
            Ok(mut store) => {
                drop(store.take());
                true
            }
            Err(_) => false,
        }
    }

    /// Forget every merge's before-image: they hold contact values of a store that is now closed. And
    /// what else in memory is that store's (below). Called once the epoch has moved, under `db`'s guard,
    /// the same order every People command takes the two locks in.
    fn clear_people_undo(&self) {
        if let Ok(mut shelf) = self.people_undo.lock() {
            shelf.clear();
        }
        if let Ok(mut shelf) = self.label_undo.lock() {
            shelf.clear();
        }
        // A held vCard preview is the same kind of thing: contact values of a store now closed.
        if let Ok(mut held) = self.people_import.lock() {
            held.clear();
        }
        if let Ok(mut held) = self.snapchat.lock() {
            held.clear();
        }
        if let Ok(mut held) = self.whatsapp.lock() {
            held.clear();
        }
        if let Ok(mut held) = self.network_export.lock() {
            held.clear();
        }
        self.notion.forget();
        // So is a search kept for a message in one of its chats, and the links under its answers.
        self.web_unanswered.vault_changed(self.store_epoch());
        self.web_links.vault_changed(self.store_epoch());
        // And the mails that were on screen.
        self.mail.pages.forget();
        self.mail.booked.forget();
        self.mail.sites.forget();
        self.shown_pdf.forget();
        self.edits_at_hand.forget();
    }

    /// Which store is open: changes with every [`AppState::open_session`] and
    /// [`AppState::take_conn`]. Read it while holding [`AppState::conn`]'s guard to know it is the
    /// epoch of the store that guard reaches; read without it, it can only be stale, never ahead.
    pub fn store_epoch(&self) -> u64 {
        self.store_epoch.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Replace the active vault's Markdown runtime in place (the connection stays open).
    /// Used when a transition changes the Markdown policy — e.g. making a vault
    /// shareable flips encryption on without reopening the store.
    ///
    /// Test-only: the app's one such change swaps it under the guard it converts the files with
    /// ([`Self::swap_vault_runtime`]). This takes no guard, so a test can use it with no store open.
    #[cfg(test)]
    pub fn set_vault_runtime(&self, runtime: VaultRuntime) -> error::Result<()> {
        *self.vault.lock().unwrap() = Some(runtime);
        self.reconcile_after_key_change();
        Ok(())
    }

    /// Put `runtime` in place under the DB guard the caller holds. A writer takes that guard and then
    /// asks for the ciphers, so one that waited for the guard while the files were converted gets the
    /// ciphers those files are now in, never the ones from before. DB then vault, the order
    /// [`Self::open_session`] takes the two in.
    pub(crate) fn swap_vault_runtime(
        &self,
        _held: &DbGuard<'_>,
        runtime: VaultRuntime,
    ) -> error::Result<()> {
        let mut guard = self
            .vault
            .lock()
            .map_err(|_| error::Error::Other("vault lock poisoned".into()))?;
        *guard = Some(runtime);
        Ok(())
    }

    /// A policy or key change swaps the rules and manifest ciphers too; this heals each file under the
    /// new key (the mirror survived the SQLCipher rekey intact). Best-effort. Not under the DB guard:
    /// each step takes it.
    pub(crate) fn reconcile_after_key_change(&self) {
        self.reconcile_entity_rules();
        self.reconcile_index_only();
    }

    /// Clear the active vault's Markdown runtime (used alongside `take_conn` when the lock
    /// session closes the store because another profile became the active writer).
    pub fn clear_vault_runtime(&self) -> error::Result<()> {
        let mut guard = self
            .vault
            .lock()
            .map_err(|_| error::Error::Other("vault lock poisoned".into()))?;
        *guard = None;
        Ok(())
    }

    /// The open vault's id (`VaultMeta.vault_id`), or `None` while no vault is open. The mods
    /// ledger binds each of its DB steps to it, so a change begun in one vault never commits into
    /// another. Safe to call while holding [`Self::conn`]'s guard: DB then vault is the order
    /// [`Self::open_session`] takes them in.
    pub fn active_vault_id(&self) -> Option<String> {
        let guard = self.vault.lock().ok()?;
        guard.as_ref().map(|rt| rt.cipher.vault_id().to_owned())
    }

    /// The open vault's id and its folder, read together (one lock), or `None` while no vault is
    /// open. Developer mode ties its on-device record to both (`mods::devmode::Here`), so a pair
    /// read in two steps could name one vault's id with another's folder.
    pub fn active_vault_place(&self) -> Option<(String, PathBuf)> {
        let guard = self.vault.lock().ok()?;
        guard
            .as_ref()
            .map(|rt| (rt.cipher.vault_id().to_owned(), rt.vault_root.clone()))
    }

    /// The key the open store was opened with, for opening a copy of it (`backup::strip`: every
    /// backup and the export). Taken from the session rather than the keychain, so a passphrase
    /// vault whose key this account didn't cache (a failed cache write, "Forget passphrase", a
    /// locked keyring) still backs up while it is open. Safe to call while holding
    /// [`Self::conn`]'s guard (DB then vault, as [`Self::open_session`] takes them). The clone is a
    /// zeroizing [`secret::Secret`]; callers keep it only for the copy.
    pub(crate) fn session_db_key(&self) -> error::Result<secret::Secret> {
        let guard = self
            .vault
            .lock()
            .map_err(|_| error::Error::Other("vault lock poisoned".into()))?;
        guard.as_ref().map(|rt| rt.db_key.clone()).ok_or_else(|| {
            error::Error::Other(
                "this vault's key isn't available on this device, so nothing was copied".into(),
            )
        })
    }

    /// The open vault's Markdown dir + cipher, for whoever has the DB guard (`_held` is the connection
    /// it guards) and is done with the files before letting go of it. The vault's key and place can't
    /// change meanwhile. Work on the files without the guard takes [`Self::hold_vault`] instead, which
    /// brings them along (INVARIANTS I-43).
    ///
    /// Refused after a change that stopped half-way: the next launch puts the whole vault back.
    pub(crate) fn markdown_io(
        &self,
        _held: &Connection,
    ) -> error::Result<(PathBuf, vault::MarkdownCipher)> {
        if let Some(holder @ IndexHolder::VaultChangeFailed) = self.index_holder() {
            return Err(error::Error::Other(holder.busy_message().into()));
        }
        self.markdown_io_to_read()
    }

    /// Snapshot the active vault's Markdown dir + cipher, or a friendly error if the vault is locked.
    /// Cloned so the caller can do file IO without holding the lock. Only for showing what is in the
    /// vault, or under a claim on the index: nothing else keeps the vault's key and place as they were
    /// when this answered, so a write, a delete or "that file is gone" never follows from it.
    pub(crate) fn markdown_io_to_read(&self) -> error::Result<(PathBuf, vault::MarkdownCipher)> {
        let guard = self
            .vault
            .lock()
            .map_err(|_| error::Error::Other("vault lock poisoned".into()))?;
        match guard.as_ref() {
            Some(rt) => Ok((rt.markdown_dir.clone(), rt.cipher.clone())),
            None => Err(error::Error::Other(session_unavailable_message(
                self.vault_fault().as_ref(),
            ))),
        }
    }

    /// Snapshot the active vault's root + always-on rules cipher, or a friendly error if the vault
    /// is locked. Cloned so the caller can do file IO off the lock — the single way the entity
    /// layer reaches the encrypted rules file.
    pub fn rules_io(&self) -> error::Result<(PathBuf, entities::RulesCipher)> {
        let guard = self
            .vault
            .lock()
            .map_err(|_| error::Error::Other("vault lock poisoned".into()))?;
        match guard.as_ref() {
            Some(rt) => Ok((rt.vault_root.clone(), rt.rules_cipher.clone())),
            None => Err(error::Error::Other(session_unavailable_message(
                self.vault_fault().as_ref(),
            ))),
        }
    }

    /// Snapshot the active vault's root + always-on manifest cipher, or a friendly error if the
    /// vault is locked. The single way the index-only layer reaches its encrypted manifest, off the
    /// lock — parity with [`AppState::rules_io`].
    pub fn manifest_io(&self) -> error::Result<(PathBuf, index_only::ManifestCipher)> {
        let guard = self
            .vault
            .lock()
            .map_err(|_| error::Error::Other("vault lock poisoned".into()))?;
        self.check_begun_here()?;
        match guard.as_ref() {
            Some(rt) => Ok((rt.vault_root.clone(), rt.manifest_cipher.clone())),
            None => Err(error::Error::Other(session_unavailable_message(
                self.vault_fault().as_ref(),
            ))),
        }
    }

    /// Reconcile the encrypted rules file with the DB mirror for the active session: write it on
    /// first run, rebuild the mirror from it on later opens, or heal it after a key rotation. A
    /// no-op when the vault is locked. Best-effort — the DB mirror is the live truth, so a failure
    /// is logged, never propagated to block opening the vault. Returns whether it succeeded.
    pub fn reconcile_entity_rules(&self) -> bool {
        let reconcile = || {
            // DB guard first, then the vault's file under it (see `reconcile_index_only`).
            let conn = self.conn().ok()?;
            let (vault_root, rules_cipher) = self.rules_io().ok()?;
            entities::reconcile_on_open(&conn, &vault_root, &rules_cipher)
                .map_err(|e| eprintln!("entities: rules reconcile skipped ({e})"))
                .ok()
        };
        reconcile().is_some()
    }

    /// The setting key holding the most recent [`chat::ChatIdentityHeal`] as JSON, so the Developer
    /// readout can answer "did the repair actually run, and what did it find?" without re-scanning.
    pub const CHAT_HEAL_KEY: &'static str = "chat_identity_heal";

    /// Repair chat vault files stripped of their identity by the pre-3.81.2 organisation-write bug,
    /// and any damage a Rebuild has since done on top (see [`chat::reconcile_vault_identity`]).
    ///
    /// Called on vault open AND as a precondition of a Rebuild. Both, deliberately: the open-time run
    /// repairs a store during ordinary use, and the Rebuild-time run closes the one window that would
    /// otherwise turn recoverable damage into permanent damage — a user who updates and immediately
    /// hits Rebuild. It is idempotent and writes only where something is wrong, so the second call is
    /// free on a healthy store.
    ///
    /// A no-op when the vault is locked. Best-effort: a failure is logged, never propagated, because
    /// blocking vault open (or a Rebuild) over a repair would be worse than the defect it repairs.
    pub fn reconcile_chat_identity(&self) -> chat::ChatIdentityHeal {
        // The DB guard, never a hold: a move opens the store at its new place, which comes here, and
        // would wait for itself.
        let mut conn = match self.conn() {
            Ok(c) => c,
            Err(_) => return chat::ChatIdentityHeal::default(),
        };
        let (vault, cipher) = match self.markdown_io(&conn) {
            Ok(v) => v,
            Err(_) => return chat::ChatIdentityHeal::default(),
        };
        match chat::reconcile_vault_identity(&mut conn, &vault, &cipher) {
            Ok(report) => {
                if report.touched_anything() {
                    eprintln!(
                        "chat: repaired vault identity — {} file(s) restamped, {} row(s) restored, \
                         {} re-link(s), {} queued for re-index (of {} scanned)",
                        report.restamped,
                        report.rows_restored,
                        report.relinked,
                        report.reindex_queued,
                        report.scanned,
                    );
                }
                // Persisted even on a clean pass, so the readout can distinguish "checked, all well"
                // from "never ran" — the distinction that makes this verifiable rather than assumed.
                if let Ok(json) = serde_json::to_string(&report) {
                    let _ = db::set_setting(&conn, Self::CHAT_HEAL_KEY, &json);
                }
                report
            }
            Err(e) => {
                eprintln!("chat: vault identity reconcile skipped ({e})");
                chat::ChatIdentityHeal::default()
            }
        }
    }

    /// Push the DB mirror out to the encrypted rules file (the one-way mirror→file direction).
    /// Called after ingest/rebuild, which only ever resolve an existing entity in practice but may
    /// create one for a never-seen project — keeping the portable source of truth current. A no-op
    /// when locked; best-effort (the mirror remains the live truth if the file write hiccups).
    pub fn sync_entity_rules(&self) {
        // DB guard first, then the vault's file under it (see `reconcile_index_only`).
        let conn = match self.conn() {
            Ok(c) => c,
            Err(_) => return,
        };
        let (vault_root, rules_cipher) = match self.rules_io() {
            Ok(v) => v,
            Err(_) => return,
        };
        let synced = entities::rules_from_mirror(&conn)
            .and_then(|rules| entities::write_rules_file(&vault_root, &rules_cipher, &rules))
            .map(|_| ());
        if let Err(e) = synced {
            eprintln!("entities: rules sync skipped ({e})");
        }
    }

    /// Strip the ids a sweep at the open retired from the portable manifest, so they are not restored
    /// by a Rebuild (#711): a **retired** id is a document that no longer exists. A **re-keyed** one is
    /// the same document under a new id, renamed rather than stripped (stripping would throw away the
    /// user's filing): each re-key is noted in its own transaction ([`index_only::rekey_document`]),
    /// and the manifest reconcile below carries the notes, renamed in the file before it is read
    /// (#1211), so nothing here writes the file DB-first over a filing that is newer in the file.
    ///
    /// A retired id may still be the end of a re-key noted and not carried yet, and the file may name
    /// the document by its old id: the carry below would rename that onto the retired id, a file-only
    /// entry a Rebuild restores. So each retired id goes with every old id its notes move onto it
    /// ([`index_only::with_noted_olds`]), one a live row holds now included: before the carry below,
    /// the file's item under it is still the moved document's.
    ///
    /// Best-effort and logged, like every other step of the open: a manifest write that fails must
    /// not block the vault opening, and the DB is the live truth either way. A retired id that was not
    /// stripped costs a sweep that runs again next open.
    fn strip_from_manifest(
        conn: &rusqlite::Connection,
        vault_root: &std::path::Path,
        cipher: &index_only::ManifestCipher,
        retired: &[String],
    ) {
        let retired = index_only::with_noted_olds(conn, retired).unwrap_or_else(|e| {
            eprintln!("index_only: the retired ids' noted moves were not read ({e})");
            retired.to_vec()
        });
        for source_id in &retired {
            if let Err(e) = index_only::forget_source(vault_root, cipher, source_id) {
                eprintln!("index_only: could not strip {source_id} from the manifest ({e})");
            }
        }
    }

    /// [`crate::drive::heal_rekeyed_vault_paths`], logged: best-effort, like every step of the open.
    fn heal_vault_paths(
        conn: &rusqlite::Connection,
        vault_root: &std::path::Path,
        cipher: &index_only::ManifestCipher,
    ) {
        match crate::drive::heal_rekeyed_vault_paths(conn, vault_root, cipher) {
            Ok(n) if n > 0 => {
                eprintln!("drive: moved the vault path of {n} re-keyed rows to the id they hold")
            }
            Ok(_) => {}
            Err(e) => eprintln!("drive: re-keyed vault path heal skipped ({e})"),
        }
    }

    /// Reconcile the encrypted index-only manifest with the DB mirror for the active session. Runs
    /// AFTER [`AppState::reconcile_entity_rules`] (it resolves each item's project through the
    /// rebuilt aliases). A no-op when the vault is locked; best-effort, like the rules reconcile —
    /// the DB mirror is the live truth, so a hiccup never blocks the open.
    pub fn reconcile_index_only(&self) {
        // The DB guard first, then the vault's file under it, the order `open_session` takes them in:
        // the other way round a vault switch in between pairs one vault's file with another's store.
        let mut conn = match self.conn() {
            Ok(c) => c,
            Err(_) => return,
        };
        let (vault_root, cipher) = match self.manifest_io() {
            Ok(v) => v,
            Err(_) => return,
        };
        // The Drive re-keys and the heal wait while a Rebuild runs (#1211): it restores from a snapshot
        // of the manifest, and a move made after it would let the old id be restored beside the row.
        // The next open makes them. A vault change holds the same flag, but it is the one calling this:
        // while it does, no Rebuild has a snapshot, so there is nothing to wait for.
        let a_rebuild_may_be_reading =
            !matches!(self.index_holder(), None | Some(IndexHolder::VaultChange));
        if !a_rebuild_may_be_reading {
            // v19 follow-up: retire identical shared-drive twins (harmless duplicates); a divergent twin is
            // left in place for a user-facing merge (deferred). Best-effort, cheap after the first pass.
            match crate::drive::resolve_shared_drive_twins(&conn) {
                Ok(s) => {
                    if s.retired + s.divergent + s.adopted > 0 {
                        eprintln!(
                            "drive: shared-drive twins — retired {}, {} divergent left for review, adopted {}",
                            s.retired, s.divergent, s.adopted
                        );
                    }
                    // #711: carry the sweep into the portable manifest. Without this the whole sweep was
                    // a ghost — the DB changed, the file did not, and `reconcile_on_open`'s mirror-∪-file
                    // union below restored what had just been retired. It went unnoticed because the
                    // sweep is idempotent: it simply did the same work again on every open, forever. Its
                    // re-keys were noted, and `reconcile_on_open` carries them (#1211).
                    Self::strip_from_manifest(&conn, &vault_root, &cipher, &s.retired_ids);
                }
                Err(e) => eprintln!("drive: shared-drive twin sweep skipped ({e})"),
            }
            // #1211: rows an older build re-keyed without moving their `idx://` path. A row whose old
            // id the file still names keeps its path until the reconcile below has carried the move;
            // the heal after it moves the rest.
            Self::heal_vault_paths(&conn, &vault_root, &cipher);
        }
        // The word search of an index an older PM made learns today's cut (Chinese, Hindi), once.
        match fts_segment::refresh(&mut conn) {
            Ok(n) if n > 0 => eprintln!("search: cut the words of {n} passages anew"),
            Ok(_) => {}
            // The stamp stays old, so the Rebuild prompt offers what this could not do.
            Err(e) => eprintln!("search: the words were not refreshed ({e})"),
        }
        // #711: fill `provenance_key` on locations written before v55, then fold every set of rows
        // that are provably the same file into one document with many locations. Ordered — the fold
        // reads the key the backfill writes. Cheap once settled: the backfill converges to reading
        // no rows, and the fold is one grouped scan of `document_locations`.
        match crate::locations::backfill_keys(&conn) {
            Ok(n) if n > 0 => {
                eprintln!("locations: keyed {n} existing locations by provider file id")
            }
            Ok(_) => {}
            Err(e) => eprintln!("locations: provenance backfill skipped ({e})"),
        }
        match crate::duplicates::fold_by_identity(&conn) {
            Ok(f) if f.folded > 0 => {
                eprintln!(
                    "duplicates: folded {} rows into files PM already had",
                    f.folded
                );
                Self::strip_from_manifest(&conn, &vault_root, &cipher, &f.retired);
            }
            Ok(_) => {}
            Err(e) => eprintln!("duplicates: identity fold skipped ({e})"),
        }
        match index_only::reconcile_on_open(&conn, &vault_root, &cipher) {
            // F-04: the reconcile resolves each item's project with `create_if_new`, so a manifest
            // naming a project the mirror lacks MINTS an entity here. Push it to the portable rules
            // file or the next boot's file-is-truth pass rolls it straight back — the mint repeats,
            // and round it goes forever. Dropping the connection first: `sync_entity_rules` takes
            // its own, and re-entering `conn()` under the guard self-deadlocks the whole app.
            Ok(minted) => {
                // The file no longer names the old ids the heal above left in place: their paths move
                // now. Not after a failed write, which leaves them named.
                if !a_rebuild_may_be_reading {
                    Self::heal_vault_paths(&conn, &vault_root, &cipher);
                }
                drop(conn);
                if minted {
                    self.sync_entity_rules();
                }
            }
            Err(e) => eprintln!("index_only: manifest reconcile skipped ({e})"),
        }
    }

    /// Push the DB mirror out to the encrypted index-only manifest (mirror→file). Called after a
    /// pointer is registered / re-embedded so the portable classification stays current. A no-op
    /// when locked; best-effort.
    pub fn sync_index_only(&self) {
        // The DB guard first, then the vault's file under it, the order `open_session` takes them in:
        // the other way round a vault switch in between pairs one vault's file with another's store.
        let conn = match self.conn() {
            Ok(c) => c,
            Err(_) => return,
        };
        let (vault_root, cipher) = match self.manifest_io() {
            Ok(v) => v,
            Err(_) => return,
        };
        if let Err(e) = index_only::write_synced(&conn, &vault_root, &cipher).map(|_| ()) {
            // The DB has already moved on, so the file is now behind it. Record that, or the next
            // boot would read the stale file as portable truth and quietly revert the change.
            eprintln!("index_only: manifest sync skipped ({e})");
            index_only::mark_manifest_stale(&conn);
        }
    }

    /// Carry the source-id re-keys the DB has noted into the encrypted manifest now, under the DB
    /// guard ([`index_only::carry_rekeys`], #1211): a no-op when none is owed. Best-effort and logged,
    /// like [`Self::sync_index_only`]: what is not carried stays noted; the next manifest write and the
    /// next open carry it, and a Rebuild applies it to its snapshot.
    pub fn carry_rekeys(&self) {
        // The DB guard first, then the vault's file under it, the order `open_session` takes them in:
        // the other way round a vault switch in between pairs one vault's file with another's store.
        let conn = match self.conn() {
            Ok(c) => c,
            Err(_) => return,
        };
        let (vault_root, cipher) = match self.manifest_io() {
            Ok(v) => v,
            Err(_) => return,
        };
        if let Err(e) = index_only::carry_rekeys(&conn, &vault_root, &cipher) {
            eprintln!("index_only: the manifest re-key was skipped ({e}); it stays owed");
        }
    }

    /// Whether the store is currently open (the vault is unlocked this session).
    pub fn is_unlocked(&self) -> bool {
        self.db.lock().map(|guard| guard.is_some()).unwrap_or(false)
    }

    /// Build the model gateway for an operation, resolving this vault's embedder (and the reranker
    /// paired with it) from an already-open connection. Takes a `&Connection` rather than locking
    /// `db` itself, so a caller holding the guard doesn't deadlock — and, because the gateway
    /// captures owned model entries, the caller can drop the guard and still rerank off the lock.
    pub fn gateway(&self, conn: &Connection) -> error::Result<model_gateway::ModelGateway<'_>> {
        let embedder = db::selected_embedder(conn)?;
        let reranker = registry::reranker_for(&embedder);
        Ok(model_gateway::ModelGateway::new(
            &self.sidecar,
            embedder,
            reranker,
        ))
    }

    /// Like [`AppState::gateway`], but first refuses an embedder whose vector width the vault's
    /// **live** `chunk_vec` can no longer hold (via [`ingest::guard_dimension`]). This is the seam
    /// for every embed-**write** path — note ingest, spreadsheet promote, and the connector
    /// executors that run unattended each sync cycle. Without it, after the user switches search
    /// language but before re-indexing, those writes pass `check_embeddings` (which compares against
    /// the embedder's own width, not the table's) and then fail deep inside the insert with a raw
    /// sqlite-vec error — on a background connector sync, every cycle, with no guidance. The guard
    /// converts that into the same "re-index the vault" message `ingest::run` already gives (F-46).
    /// Read/query paths keep using the unchecked [`AppState::gateway`]: a query against a stale
    /// index is a separate concern, and guarding it would add a `sqlite_master` read to the
    /// chat-retrieval hot path.
    pub fn gateway_for_write(
        &self,
        conn: &Connection,
    ) -> error::Result<model_gateway::ModelGateway<'_>> {
        let embedder = db::selected_embedder(conn)?;
        ingest::guard_dimension(conn, &embedder)?;
        let reranker = registry::reranker_for(&embedder);
        Ok(model_gateway::ModelGateway::new(
            &self.sidecar,
            embedder,
            reranker,
        ))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Linux/WebKitGTK stability: the WebKitWebProcess renderer SIGABRTs on close when a
    // Skia GPU painting thread tears down its thread-local SkiaGLContext
    // (eglDestroyContext) while the process is already running exit handlers — an
    // upstream teardown race in WebKitGTK's Skia backend. Forcing Skia CPU rasterization
    // means no per-painting-thread GL context is created, so there is nothing to race at
    // exit. Accelerated compositing stays on; only layer rasterization moves to the CPU
    // (negligible for PM's DOM-heavy UI + 2D-canvas map, which uses no WebGL). The var is
    // value-sensitive ("1" = CPU); respect an explicit user override (any value). Must be
    // the FIRST statement: set_var is only sound while single-threaded, and no threads
    // exist before Builder starts (single-instance plugin, tokio runtime, and GTK/WebKit
    // all init inside/after it). Remove once the fleet is on a fixed system WebKitGTK.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_SKIA_ENABLE_CPU_RENDERING").is_none() {
        std::env::set_var("WEBKIT_SKIA_ENABLE_CPU_RENDERING", "1");
    }

    // A dev build refuses the real folder the installed app uses, unless it was pointed at another
    // one or told to use it on purpose. Before anything at all resolves the folder, the keychain or
    // the single-instance lock, and never in a release build (`paths::real_data_refusal`).
    paths::guard_real_data_folder();
    own_record::catch_panics();

    // What this launch was asked to open (`pm --open <word>`). Before any thread, as the line above says.
    let open_anywhere = open_anywhere::OpenAnywhere::at_launch();

    let builder = tauri::Builder::default();
    // macOS: a content process that died (a mod's frame can take it down) gets the frozen page's
    // recovery: the mod last active is paused, and the page reloads (`mods::watchdog`). Not
    // compiled on Linux; the one line of it that is here is this.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = builder.on_web_content_process_terminate(mods::watchdog::on_renderer_terminated);
    builder
        // Before the plugins: a second launch can ask for something while this one is still starting.
        .manage(open_anywhere)
        // Must be registered first. One instance only: a second launch (e.g. a
        // double-click or an updater relaunch overlap) focuses the running window,
        // or what its `--open` names, and exits, so two processes can't race to create the encrypted store
        // with different keys and orphan one of them (rule #2).
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            open_anywhere::second_launch(app, &args);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // Close policy: the briefing panel always just hides, and the main window hides instead of
        // quitting ONLY when the tray is on (see tray.rs). The pop-out Calendar (popout.rs) closes
        // like any window: it's destroyed.
        .on_window_event(tray::on_window_event)
        // Every mod is served from this one scheme (Mods spec §1.4): only to the main window, only
        // files a verified package lists, and a page only through a one-time entry URL.
        .register_asynchronous_uri_scheme_protocol(mods::SCHEME, mods::handle_scheme_request)
        .setup(|app| {
            let handle = app.handle();
            // The language PM is shown in, before anything that says something.
            app_language::at_launch(&paths::data_dir(handle)?);
            // The sealed webview engine (Mods spec §1.4) before anything else. Its sinkhole has to be
            // listening before any window exists, because WebView2's browser args carry its port and
            // every PM window must be built with the same args. Then the main window, which Tauri used
            // to build from tauri.conf.json just before calling this hook: it's built here now, from
            // that same entry, with the navigation guard, the init scripts and the download refusal.
            // The mod runtime goes in before the window too: its guard and the scheme handler ask it.
            // So do the mod API's call limits, which every `mod_call` reaches.
            // The daily limit's check is made inside the cloud dispatch functions, which hold an arm
            // and no app: this is how they reach the store.
            daily_limit::install(handle.clone());
            // How the last run ended, and that this one has begun. Early, so a start that fails is in it.
            own_record::begin(
                &paths::data_dir(handle)?,
                &app.package_info().version.to_string(),
            );
            own_record::spawn_writer(handle.clone());
            app.manage(mods::EngineState::start_for(handle));
            app.manage(mods::start_runtime(handle));
            app.manage(mods::api::Calls::default());
            // The MCP server's core: its per-app limiter, and where this computer's own record of
            // the switch and the paired apps lives (`mods::mcp::device`). No listener yet.
            app.manage(mods::mcp::Supervisor::new(paths::data_dir(handle)?));
            // The events a frame is told (spec §1.5): what waits out its interval, and the one
            // place document writes are reported from (`ingest::delete_document`, the archive and
            // landing notes: `mods::api::events::Note`).
            app.manage(mods::api::events::Hub::default());
            mods::api::events::install_notes(handle.clone());
            // The map a mod may draw: this computer's streaming switch, and the only way out to the
            // map's site. Nothing is asked of it unless the person has turned streaming on.
            app.manage(map_data::Map::new(paths::data_dir(handle)?));
            // The consent screens waiting for their answer (`mods::tab::stage`).
            app.manage(mods::tab::stage::Stage::default());
            // The reload-on-change watcher for developer test folders (no thread until one loads)
            // and the frozen-page watchdog (spec §1.4, plan decision 5): a heartbeat from the page
            // while a mod frame is mounted, a tick here every second.
            app.manage(mods::folder_watch::FolderWatch::default());
            app.manage(mods::watchdog::Watchdog::default());
            mods::watchdog::spawn(handle.clone());
            // Lets go of the parts of the map that are a month old, a few times a day.
            map_data::spawn_tidier(handle.clone());
            // Whether the page holds text a quit would lose (`unsaved`), known before the page is.
            app.manage(unsaved::UnsavedText::default());
            mods::build_main_window(handle)?;
            #[cfg(any(target_os = "macos", windows))]
            unsaved::hook_system_quit(handle);
            // One-time: move the Google Calendar token from the legacy shared keychain key to its
            // per-service key (the move to per-service connectors). Keychain-only, no vault needed;
            // idempotent and best-effort, so a keychain hiccup never blocks startup.
            let _ = secrets::migrate_legacy_google_token();
            // A vault on a drive that has stopped answering would hang whoever looks at it, and this
            // launch with it, window and all. So its folder is asked first, for a limited time. If it is
            // silent, nothing below touches it, and PM starts locked and says so.
            let silent = vault::answers::fault_at_launch(handle);
            // If a vault migration was interrupted, repair it before anything opens the
            // store: roll the in-place phase back to its backup, or finish/discard a
            // partial move. A no-op when no migration journal is present. When it can't (another account
            // has the shared vault that has to be put back, a drive isn't there, the disk is full), this
            // boots locked and says so, and Try again asks once more. What could take minutes isn't done
            // here, where the window would stay empty all that time: the page asks for it
            // (`VaultFaultCode::PuttingRight`).
            let put_right = match &silent {
                Some(fault) => Err(error::Error::Vault(fault.clone())),
                None => vault::migrate::recover(handle, false),
            };
            let (vault_notice, not_put_back) = match put_right {
                Ok(notice) => (notice, None),
                Err(e) => (
                    None,
                    Some(error::VaultFault::from_error("put the vault right", &e)),
                ),
            };
            // Resolve where this profile's vault lives — pointer-aware, but defaulting
            // to the per-profile data dir when no pointer is set (today's behaviour).
            // Resolved by hand (not `vault::resolve`) because a POINTED root that stopped
            // answering must degrade to a locked boot below, not abort setup here.
            let data_dir = paths::data_dir(handle)?;
            // A pointer FILE that exists but won't load (denied/corrupt) also degrades to a
            // locked boot carrying the fault — never an aborted setup, and never a fresh
            // default-location vault silently minted while the real one sits behind the
            // unreadable pointer. `Ok(None)` (no file at all) stays the plain default case.
            let (boot_pointer, pointer_fault) = match vault::pointer::load(&data_dir) {
                Ok(p) => (p, None),
                Err(e) => {
                    let fault = error::VaultFault::from_error("read PM's vault pointer", &e);
                    eprintln!(
                        "vault: pointer unreadable, booting locked: {}",
                        fault.message
                    );
                    (None, Some(fault))
                }
            };
            let resolved = vault::resolve_layout(&data_dir, boot_pointer.as_ref());

            // GC abandoned restore staging before opening: each `restored-vaults/restore-*` is a full,
            // decryptable vault copy left by a restore-and-inspect. A copy the user didn't switch to
            // has an in-memory-only key that died with the last process, so it can never be reopened —
            // sweep every staged copy except the one this profile is actually pointed at. Best-effort;
            // a locked file just waits for the next boot. (F-25)
            // Not when the pointer can't be read: the vault this profile uses may be one of them.
            // Nor when that vault is silent, since the sweep looks where it is.
            if let Ok(data_dir) = paths::data_dir(handle) {
                if pointer_fault.is_none() && silent.is_none() {
                    wipe::sweep_restore_staging(&data_dir, &resolved.vault_root);
                }
                // And the copies a backup or export makes before they leave
                // (`backup::strip::WORK_DIR`), of a run that never finished. Copies of the vault: their
                // store is encrypted, and their notes are only if the vault's are.
                // No backup or export can be in flight before the window exists.
                let (swept, left) = backup::strip::sweep_work_dir(&data_dir);
                if swept > 0 {
                    eprintln!(
                        "startup: cleared {swept} unfinished backup or export copy folder(s)"
                    );
                }
                if left > 0 {
                    eprintln!(
                        "startup: {left} unfinished backup or export copy folder(s) couldn't be removed; \
                         notes in them may be readable"
                    );
                }
            }

            // Same idea, one directory over: PM's staging files in the OS temp dir. A connector
            // download is staged there in the CLEAR for the converter to read, and its auto-delete
            // is deliberately disarmed so the converter can open it — so an interrupted sync leaves
            // the user's actual document lying in %TEMP%, and nothing has ever collected it. Boot is
            // the safe moment: no sync, backup or restore can be in flight yet.
            let swept = wipe::sweep_temp_staging(&handle.package_info().name);
            if swept > 0 {
                eprintln!(
                    "startup: cleared {swept} abandoned staging file(s) from the temp folder"
                );
            }

            // If a prior full "remove PM completely" wipe armed the uninstaller's purge marker but the
            // uninstall didn't happen (cancelled), we're booting normally — the user kept/reinstalled
            // PM — so clear the stale marker or a later *ordinary* uninstall would wrongly purge data.
            paths::clear_stale_uninstall_purge_marker(handle);

            // Decide what to do about metadata (spec §6). At the DEFAULT location a
            // fresh profile still gets its zero-friction device vault; behind a POINTER,
            // missing or unreachable metadata boots LOCKED with the fault carried —
            // never a fresh empty vault silently minted where the shared one should be
            // (the failure that made a broken join look like "all my data vanished").
            // Whatever it is, PM opens a window and says it there. A vault that has still to be put right,
            // or that is silent, is looked at no further, let alone given new metadata. An unreadable
            // pointer FILE keeps its own message — the pointed folder isn't even known in that case.
            let open_attempt = match not_put_back.or(pointer_fault) {
                Some(fault) => Err(fault),
                None => vault::settings_to_open(&resolved, &data_dir, boot_pointer.is_some()),
            };
            // The sidecar source folder is optional at boot — chat works without
            // it; ingestion surfaces a clear error if it (or Python) is missing.
            // M-5: `sidecar_source_dir` hard-errors in release when the bundled resource is missing.
            // Fall back to the ABSOLUTE resource path, never a CWD-relative "sidecar" an unprivileged
            // process could plant — if `pm_sidecar.py` isn't there, ingestion fails cleanly and chat
            // still works.
            let source_dir = paths::sidecar_source_dir(handle).unwrap_or_else(|_| {
                handle
                    .path()
                    .resource_dir()
                    .map(|r| r.join("sidecar"))
                    .unwrap_or_else(|_| PathBuf::from("sidecar"))
            });
            // Only a place to ask: nothing of the speech engine is started, or even looked at, here.
            app.manage(speech::Speech::new(source_dir.clone(), data_dir.clone()));
            app.manage(speech::dictation::Dictation::default());
            app.manage(speech::whose::Learning::default());
            app.manage(speech::aloud::Aloud::default());
            app.manage(speech::recorder::Recorder::default());
            let venv_dir = paths::venv_dir(handle)?;
            let sidecar = SidecarManager::new(SidecarPaths {
                source_dir,
                venv_dir,
            });

            app.manage(AppState::new(None, None, sidecar, None, None));
            autolock::spawn(handle);
            app.state::<AppState>().set_vault_notice(vault_notice);

            // Open the store and its Markdown runtime. A device vault opens with the keychain key; a
            // passphrase/shareable vault opens only if this profile cached its key, and stays closed
            // until an unlock command otherwise. For a shareable one the writer lock is taken first
            // (or PM waits behind another live profile): opening writes to it.
            let opened = open_attempt.and_then(|meta| {
                lock_session::open_with_kept_key(handle, &resolved, &meta)
                    .map(|opened| (opened, meta))
                    .map_err(|e| error::VaultFault::from_error("open the vault", &e))
            });
            match opened {
                // Self-heal the discovery marker for an open shared vault living outside the profile
                // (best-effort; a wiped ProgramData grows it back, and identical content skips the write).
                Ok((lock_session::Opened::Here, meta))
                    if meta.key_mode == vault::KeyMode::Passphrase
                        && !resolved.vault_root.starts_with(&data_dir) =>
                {
                    if let Some(ads) = vault::advert::ads_dir() {
                        let ad = vault::advert::SharedVaultAd::for_vault(
                            &meta.vault_id,
                            &resolved.vault_root,
                        );
                        if let Err(e) = vault::advert::publish(&ads, &ad) {
                            eprintln!("vault: could not refresh the shared-vault marker: {e}");
                        }
                    }
                }
                Ok(_) => {}
                // Nothing about the vault ends the launch: not a pointed one that is missing or
                // unreachable, nor an open that failed (a transient AV/search-indexer file lock, disk
                // I/O, which `db::open` already maps to friendly, retryable messages). PM starts with no
                // store open and carries the classified story, so the UI can offer Repair, Retry, or a
                // detach, exactly like a locked vault (B1-6).
                Err(fault) => {
                    eprintln!("vault: starting locked: {}", fault.message);
                    app.state::<AppState>().set_vault_fault(Some(fault));
                }
            }
            vault::kept::settle_open(&app.state::<AppState>(), &data_dir);

            // Settle the lock and the mods of whatever came of that, then run the heartbeat + hand-off
            // watcher for the life of the app. A no-op for a device-only vault.
            if let Err(e) = lock_session::engage(handle) {
                let state = app.state::<AppState>();
                let _ = state.take_conn();
                let _ = state.clear_vault_runtime();
                state.set_vault_fault(Some(error::VaultFault::from_error("open the vault", &e)));
            }
            lock_session::spawn_watcher(handle.clone());

            // Wipe deleted data: the WAL and the keyword index keep what a delete removed until
            // they are cleared, so clear them once a minute (and at quit).
            let wiper = handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    let app = wiper.clone();
                    app.state::<AppState>().web_unanswered.drop_old();
                    // Disk work and pauses between its steps: not for an async worker.
                    let turn = tauri::async_runtime::spawn_blocking(move || {
                        app.state::<AppState>().wipe_leftovers(false)
                    });
                    if let Err(e) = turn.await {
                        eprintln!("vault: couldn't clear deleted data: {e}");
                    }
                }
            });

            // The mod safety list (Mods spec §1.10, D6): fetched shortly after launch and every six
            // hours, on its own, whatever the updater's check did and with or without an open vault.
            // Quiet when offline. Release builds fetch only the public index; a dev build pointed at
            // another data folder may override the URL and the test key.
            mods::refresh::spawn_refresher(handle.clone());

            // One-time: distil the legacy "Learning You" blob into structured preference records
            // (§4.5) so nothing accumulated is lost. Background, idempotent (a settings flag guards
            // it), best-effort; a no-op when the vault is locked or it has already run. Also retried
            // after a review commit, so a vault locked at startup still migrates once unlocked.
            commands::spawn_preferences_migration(handle.clone());

            // Catch up chat indexing for anything whose turn-pairs ran ahead of the index while the app
            // was closed (board card 7B). Background, best-effort; waits for the vault to unlock + the
            // engine to be provisioned, and never triggers a first-run engine build itself. The idle
            // indexer then keeps a live session progressively indexed during lulls (never competing with
            // active use), so nothing waits for the next launch.
            // F-54: the four chat launch passes below (index / summary / title / prefs) all wait for the
            // vault to unlock and would otherwise fire at once (an embed sweep + three model calls) —
            // a thundering herd at t≈5s, worsened by wake-from-sleep making every backstop due together.
            // Stagger them: the index sweep runs first, the other three at +30 / +60 / +90s after unlock.
            chat_index::spawn_launch_sweep(handle.clone());
            chat_index::spawn_idle_indexer(handle.clone());
            // Photos that were here before PM's list of the world's towns get the name of their town.
            ingest::photo_towns::spawn(handle.clone());

            // Keep each long chat's rolling summary (board card 7C) caught up in the background: a launch
            // pass folds any backlog that grew while the app was closed, then an idle backstop reconciles
            // during lulls. The eager per-conversation nudge fires from `send_message`; this scheduler is
            // the catch-up net for sessions whose nudge never ran (no key at the time, app closed first).
            chat_summary::spawn_summary_scheduler(
                handle.clone(),
                std::time::Duration::from_secs(30),
            );

            // Automatic encrypted backups to Proton Drive (backup epic PR3): a launch catch-up +
            // idle backstop that backs up when due per the user's cadence and trims old archives.
            // Gated on unlocked + idle + Proton connected + an opted-in stored passphrase; a no-op
            // for everyone who hasn't turned it on.
            //
            // Not in a dev build pointed at a data copy (`PM_DATA_DIR`): the copy carries the real
            // vault's id, schedule and destination, and the keychain (with the destination's
            // sign-in) is shared, so its backups would land beside the real ones and trim them.
            // "Back up now" still works, for testing backups on purpose.
            if paths::data_dir_overridden() {
                eprintln!("backup: scheduled backups are off (a dev build using PM_DATA_DIR)");
            } else {
                backup::schedule::spawn_backup_scheduler(handle.clone());
            }

            // Compact the project activity log daily and prune its raw window (Stage-3 heat log):
            // once a day, when unlocked + idle, roll raw events older than the recent window into
            // per-day counts and delete them. A no-op until there are old events; nothing reads it yet.
            project_activity::spawn_rollup_scheduler(handle.clone());

            // Keep the structured flag layer current (board card 9): a backstop that re-evaluates
            // the proactive flags (deadline-approaching → overdue, today's events, prepare-ahead)
            // when the app is left open past a day boundary without a briefing refresh. Detection
            // also runs synchronously on every briefing refresh; gated on unlocked + idle + not
            // mid-sync, and a no-op until there are milestones/events in the near window.
            flags::spawn_flag_detection_scheduler(handle.clone());
            // Parks while Local AI is switched off (D7), which for a cloud-only user is always: it
            // wakes only when the switch goes on.
            local_ai::spawn_release_scheduler(handle.clone());
            // The On battery watcher (#432): reads the machine's power source every thirty seconds
            // and feeds the latch routing reads, and power saving's. Its own loop, so a release waiting on the slot's
            // lane can never stall it.
            local_ai::spawn_power_watcher(handle.clone());
            // Voice input is gone, so clear away what an older PM left for it: the speech engine in
            // the venv, the Whisper model and any recording left in runtime/tmp
            // (`SidecarManager::retire_voice`). Every launch after that finds nothing in a quick
            // look on disk; while something is left, each launch tries again. The work is pip, so
            // it runs on the blocking pool, and it waits for a provision that is already running.
            {
                let worker = handle.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let sidecar = &worker.state::<AppState>().sidecar;
                    sidecar.retire_voice();
                    // The enhanced map layout's libraries (openTSNE, scikit-learn, scipy and
                    // friends) are no use since the layout moved into the Document Map mod:
                    // `SidecarManager::retire_tsne`, the same shape, one pip call, never numpy.
                    sidecar.retire_tsne();
                });
            }

            // Tell the provider surfaces the moment a local call starts, not only when it ends.
            //
            // The status event has always fired after an outcome, which is enough to report health
            // and useless for reporting activity: a reply takes seconds to arrive and the one thing
            // the sidebar wanted to say during them was that the model was answering. The slot owns
            // the count, and this is the wire from it to the same event every other status change
            // already uses — installed here rather than reached for from `local_slot`, which
            // deliberately knows nothing about Tauri.
            {
                let emit_to = handle.clone();
                handle
                    .state::<AppState>()
                    .local_ai
                    .slot
                    .watch(std::sync::Arc::new(move || {
                        llm_gateway::ping_status(&emit_to);
                    }));
            }

            // Keep the daily briefing current without the user clicking Refresh (#540): picks up an
            // inputs-changed nudge (calendar sync, milestone edit, flag resolved) within a minute
            // and otherwise checks hourly. A check that finds the facts unmoved costs one DB pass
            // and no model call, so a quiet day is free. The launch check is the frontend's, since
            // it fires after unlock, when the store is actually open.
            briefing::spawn_briefing_scheduler(handle.clone());

            // Ask how the day was, once a day at the time the person set. Off until they do.
            mood_reminder::spawn(handle.clone());

            // Keep Google Contacts accounts that are kept in sync current: a 60-second tick that
            // reads each account that is due (every 15 minutes while PM is open). Skipped while no
            // store is open or a vCard import is committing; never holds the DB guard across an
            // await and writes nothing after a vault switch.
            contacts_sync::spawn_scheduler(handle.clone());

            // Drive, OneDrive, the watched folders and the calendars, soon after a vault is opened and
            // then every fifteen minutes, whether or not a window is there to see.
            connector_schedule::spawn_scheduler(handle.clone());
            file_copies::fetch::spawn_fetcher(handle.clone());
            pictures::spawn_tidying(handle.clone());
            commands::spawn_edit_sender(handle.clone());
            commands::spawn_calendar_sender(handle.clone());

            // Read the linked mailboxes every five minutes while PM is open, more often while it is on screen. It only reads (I-47), holds no
            // store guard while a server answers, and does nothing while no mail account is linked.
            mail::spawn_scheduler(handle.clone());

            // Keep up the connections to the person's other devices. Does nothing until one is linked.
            linked::run::spawn(handle.clone());

            // Give each conversation a real 5-7 word title (board card 7E) once it has a few turns: a launch
            // pass titles any session that crossed the threshold while the app was closed (the eager
            // per-conversation nudge fires from `send_message`). Background, best-effort, single model call.
            chat_title::spawn_title_scheduler(handle.clone(), std::time::Duration::from_secs(60));

            // Capture preferences a user STATED in chat (board card 7F) as suggested Teach records: a
            // launch pass scans turns added while the app was closed (the eager per-conversation nudge
            // fires from `send_message`). Background, best-effort, explicit-only — never inferred.
            chat_prefs::spawn_archivist(handle.clone(), std::time::Duration::from_secs(90));

            // Watch every tracked local folder (board card 6, PR2) for live changes: a debounced
            // filesystem watcher that re-embeds a saved file within seconds and keeps deletes/renames
            // reconciled, without a full walk. Reuses the on-demand sync's per-file semantics; runs a
            // catch-up reconcile on each unlock (self-healing anything changed while closed), and is a
            // no-op until a folder is tracked. Observer-only — takes no vault lock.
            localfolder::spawn_local_watcher(handle.clone());

            // The tray icon and the always-on-top briefing window. Both start hidden; the tray is
            // shown only if the user has switched it on. Best-effort: a desktop with no
            // StatusNotifierItem host (or no appindicator library at all) must not block startup.
            //
            // The window MUST be built here and nowhere else — `WebviewWindowBuilder::build()`
            // deadlocks Windows when called from a synchronous command or an event handler, which is
            // what the Settings toggle and the tray menu are (see tray.rs). Quitting properly is
            // handled by `tray::on_window_event`, which exits explicitly, not by withholding this.
            let _ = tray::build_briefing_window(handle);
            tray::init(handle);
            // The key that opens PM from anywhere, if there is one. Never in the way of a start.
            open_anywhere::start(handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::has_openrouter_key,
            commands::set_openrouter_key,
            commands::has_openrouter_background_key,
            commands::set_openrouter_background_key,
            // Your own provider keys (opt-in, off by default): the read model, the opt-in, the key
            // check, the per-role provider and its model and effort.
            commands::direct_providers_state,
            commands::set_direct_opt_in,
            // The daily spend limit per provider: set or clear it, and read OpenRouter's (the three
            // direct providers' ride in `direct_providers_state`).
            commands::set_daily_limit,
            commands::openrouter_limit_state,
            commands::save_direct_key,
            commands::recheck_direct_key,
            commands::clear_direct_key,
            commands::set_direct_data_sharing,
            // Web search from chat (#593): the Brave key and the switch. The search is `send_message`'s.
            commands::voice_status,
            commands::install_voice,
            commands::remove_voice,
            commands::install_speakers,
            commands::remove_speakers,
            commands::install_own_voice,
            commands::remove_own_voice,
            commands::begin_learning_voice,
            commands::end_learning_voice,
            commands::read_sentence,
            commands::sentence_read,
            commands::set_only_my_voice,
            commands::forget_my_voice,
            commands::try_voice,
            commands::stop_voice,
            commands::set_voice_model,
            commands::set_voice_language,
            commands::set_voice_by,
            commands::voice_cloud_models,
            commands::set_voice_cloud_model,
            commands::set_voice_tidy,
            commands::voice_tidied_by,
            commands::voice_key,
            commands::save_voice_key,
            commands::clear_voice_key,
            commands::voice_input_on,
            commands::talk_on,
            commands::meetings_on,
            commands::meeting_status,
            commands::recorded_meetings,
            commands::meeting_pill,
            commands::set_meeting_pill,
            commands::destroy_meeting_pill,
            commands::start_meeting,
            commands::stop_meeting,
            commands::write_meeting,
            commands::delete_meeting,
            commands::save_meeting_sound,
            commands::delete_meeting_sound,
            commands::start_dictation,
            commands::start_talk_turn,
            commands::start_speaking,
            commands::hear_voice,
            commands::speak,
            commands::end_speaking,
            commands::hush,
            commands::set_voice_aloud,
            commands::voice_online_voices,
            commands::voice_library,
            commands::add_library_voice,
            commands::start_mod_dictation,
            commands::retry_dictation,
            commands::stop_dictation,
            commands::drop_dictation,
            commands::leave_dictation,
            commands::tidy_dictation,
            commands::file_choices,
            commands::set_file_choices,
            commands::web_search_state,
            commands::set_web_search_enabled,
            commands::set_web_search_auto,
            commands::save_web_search_key,
            commands::clear_web_search_key,
            // A role's ordered list of models: read it, edit it, put a row first. Not `set_*`: a
            // refused edit must never show the Settings "Saved" tick.
            commands::route_status,
            commands::route_add,
            commands::route_move,
            commands::route_remove,
            commands::route_set_effort,
            commands::route_reset,
            commands::route_assistant_own,
            commands::route_try_again,
            commands::promote_entry,
            // Local AI endpoint (#297): detection, the posture-checked endpoint check, config
            // get/set, model listing, and the live status snapshot.
            local_ai::probe_local_llm_ports,
            local_ai::check_local_llm_endpoint,
            local_ai::get_local_llm_config,
            local_ai::set_local_llm_endpoint,
            local_ai::clear_local_llm_endpoint,
            local_ai::set_local_llm_role_model,
            local_ai::set_local_llm_token,
            local_ai::clear_local_llm_token,
            local_ai::list_local_llm_models,
            local_ai::local_server_downloads,
            local_ai::pull_local_model,
            local_ai::active_local_pull,
            local_ai::cancel_local_pull,
            local_ai::accept_local_model_terms,
            local_ai::local_llm_status,
            local_ai::test_local_llm,
            local_ai::active_local_test,
            // Measure speed (#1305).
            local_measure::measure_local_speed,
            local_measure::active_local_measure,
            local_measure::cancel_local_measure,
            // Workbench (#296): hardware scan + per-machine model recommendations.
            local_ai::local_hardware_scan,
            local_ai::local_model_recommendations,
            local_ai::set_local_model_scan_dir,
            local_ai::local_better_fit_notice,
            local_ai::dismiss_local_better_fit,
            local_ai::local_gpu_residency,
            local_ai::release_local_gpu,
            local_ai::get_local_release_policy,
            local_ai::set_local_release_policy,
            local_ai::set_local_power_policy,
            power_saving::power_saving,
            power_saving::set_power_saving,
            power_saving::save_power_now,
            local_ai::keep_local_on_battery,
            local_ai::answer_battery_move,
            local_ai::set_local_model_rescan_cadence,
            // The tab's "Reset to defaults" footer (#445).
            local_ai::local_ai_settings_are_default,
            local_ai::reset_local_ai_settings,
            // The Local AI switch (D7).
            local_ai_switch::get_local_ai_switch,
            local_ai_switch::set_local_ai_enabled,
            settings::get_settings,
            settings::settings_defaults,
            settings::set_indexing_speed,
            settings::use_larger_chat_model,
            settings::set_help_mode,
            settings::set_reranking,
            settings::get_wipe_on_delete,
            settings::set_wipe_on_delete,
            settings::set_background_cloud_when_pushed_aside,
            duplicates::scan_duplicates,
            duplicates::duplicate_snapshot,
            duplicates::dismiss_duplicate_pair,
            duplicates::restore_duplicate_dismissals,
            settings::set_retrieval_k,
            settings::set_retrieval_confidence_threshold,
            settings::ai_provider_status,
            settings::set_onboarding_done,
            settings::set_setup_left,
            commands::retrieval_explain,
            settings::language_options,
            settings::set_vault_embedder,
            settings::set_time_zone,
            settings::get_time_zone_setting,
            settings::set_time_zone_mode,
            settings::follow_time_zone,
            settings::os_time_zone,
            region_format::os_region_format,
            // The travel check's opt-in location (#1180, PR 3b): main window reads only.
            location::commands::get_travel_location,
            location::commands::set_travel_location,
            location::commands::location_zone,
            settings::get_pref,
            settings::set_pref,
            settings::app_lock_status,
            commands::safety_check,
            commands::safety_answer,
            settings::set_app_lock,
            autolock::set_app_lock_rules,
            autolock::lock_app,
            autolock::app_lock_input,
            autolock::open_without_verifying,
            settings::app_lock_methods,
            settings::set_up_app_lock,
            commands::unlock_app,
            commands::vault_status,
            commands::vault_change_status,
            commands::quit_during_change,
            commands::retry_open_vault,
            commands::check_half_changed_vault,
            commands::create_replacement_store,
            commands::create_shareable_vault,
            commands::change_vault_passphrase,
            commands::make_vault_private,
            commands::set_files_encrypted,
            commands::clean_up_vault,
            commands::move_vault,
            commands::unlock_vault,
            commands::forget_vault_passphrase,
            commands::score_passphrase,
            commands::link_vault_account,
            commands::list_shared_vaults,
            commands::adopt_shared_vault,
            commands::detach_from_shared_vault,
            commands::leave_vault_keep_copy,
            commands::repair_vault_access,
            commands::delete_shared_vault,
            commands::acknowledge_deleted_shared_vault,
            commands::suggest_shared_vault_location,
            commands::list_local_accounts,
            commands::vault_lock_status,
            commands::continue_here,
            commands::force_take_vault,
            commands::stop_waiting_for_vault,
            commands::list_models,
            commands::list_preferences,
            commands::add_preference,
            commands::update_preference,
            commands::delete_preference,
            commands::parse_preference_statement,
            commands::import_ai_memory,
            commands::list_conversations,
            commands::create_conversation,
            commands::get_messages,
            commands::rename_conversation,
            commands::set_conversation_project,
            commands::delete_conversation,
            commands::send_message,
            commands::mark_activity,
            commands::chat_context_status,
            commands::compress_chat,
            commands::revert_compress,
            commands::sidecar_status,
            commands::ensure_sidecar,
            commands::ingest_paths,
            commands::rebuild_index,
            commands::ingest_note,
            commands::document_edit_policy,
            commands::document_edit_text,
            commands::save_document_text,
            commands::create_document,
            commands::list_document_drafts,
            commands::read_document_draft,
            commands::keep_document_draft,
            commands::forget_document_draft,
            #[cfg(debug_assertions)]
            commands::dev_apply_change_event,
            commands::list_documents,
            commands::get_document,
            commands::list_projects,
            commands::retag_scope,
            commands::retag_status,
            commands::propose_retag_vocabulary,
            commands::apply_retag_vocabulary,
            commands::delete_tag,
            commands::rename_tag,
            commands::list_tag_proposals,
            commands::discard_tag_proposals,
            commands::commit_retag,
            commands::set_document_replaced_by,
            commands::list_tags,
            commands::list_milestone_mentions,
            commands::list_account_mentions,
            commands::review_queue,
            commands::review_queue_count,
            commands::cached_proposals,
            commands::propose_metadata,
            commands::commit_review,
            commands::undo_review,
            commands::set_document_metadata,
            commands::list_entities,
            commands::add_entity_alias,
            commands::remove_entity_alias,
            commands::rename_entity,
            commands::merge_entities,
            commands::merge_project_preview,
            commands::merge_projects,
            commands::delete_project_preview,
            commands::delete_project,
            commands::delete_document,
            commands::delete_unreachable_documents,
            commands::reap_deleted_vault_documents,
            commands::reset_connector_documents,
            commands::list_project_overviews,
            commands::set_project_archived,
            commands::list_archived_projects,
            commands::set_project_metadata,
            commands::propose_project_metadata,
            commands::list_milestones,
            commands::list_all_milestones,
            commands::calendar_overlays,
            commands::add_milestone,
            commands::update_milestone,
            commands::move_milestone,
            commands::set_milestone_event,
            commands::set_milestone_state,
            commands::set_milestone_status,
            commands::quiet_milestone_in_progress,
            commands::rate_answer,
            commands::record_citation_click,
            commands::answer_feedback,
            commands::delete_milestone,
            commands::reorder_milestones,
            commands::list_tasks,
            commands::add_task,
            commands::update_task,
            commands::plan_task,
            commands::change_task_status,
            commands::reorder_tasks,
            commands::delete_task,
            commands::people_on_tasks,
            commands::change_people_on_task,
            commands::open_tasks_of_person,
            commands::import_checklist_tasks,
            commands::list_task_stacks,
            commands::add_task_stack,
            commands::update_task_stack,
            commands::delete_task_stack,
            commands::list_people,
            commands::get_person,
            commands::people_photos,
            commands::person_photo,
            commands::create_person,
            commands::update_person,
            commands::trash_people,
            commands::restore_people,
            commands::delete_people_now,
            commands::star_people,
            commands::people_to_reach,
            commands::keep_in_touch,
            commands::put_off_reaching,
            commands::people_me_prompt,
            commands::choose_people_me,
            commands::dismiss_people_me_prompt,
            commands::list_relations,
            commands::relate_people,
            commands::list_labels,
            commands::create_label,
            commands::preview_label_change,
            commands::move_label,
            commands::label_inherits,
            commands::count_people_below_label,
            commands::add_people_below_label,
            commands::rename_label,
            commands::delete_label,
            commands::undo_delete_label,
            commands::label_people,
            commands::unlabel_people,
            commands::link_person_project,
            commands::unlink_person_project,
            commands::people_duplicates_snapshot,
            commands::merge_people_preview,
            commands::merge_people,
            commands::merge_identical_pairs,
            commands::undo_merge_people,
            commands::separate_people,
            commands::mark_people_distinct,
            commands::restore_people_distinct,
            commands::pick_vcard_and_preview,
            commands::commit_vcard_import,
            commands::discard_vcard_preview,
            commands::pick_snapchat_export,
            commands::add_snapchat_friends,
            commands::add_snapchat_chat,
            commands::discard_snapchat_export,
            commands::pick_network_export,
            commands::add_network_people,
            commands::discard_network_export,
            commands::pick_whatsapp_chats,
            commands::add_whatsapp_chat,
            commands::discard_whatsapp_chats,
            commands::read_link,
            commands::save_link,
            commands::notion_status,
            commands::pick_notion_export,
            commands::bring_from_notion,
            commands::stop_notion,
            commands::discard_notion_export,
            commands::choose_notion_folder,
            commands::document_by_link,
            commands::export_people,
            commands::people_table_rows,
            commands::search_people,
            commands::people_guest_matches,
            commands::compose_address,
            commands::list_timeline,
            commands::add_interaction,
            commands::update_interaction,
            commands::delete_interaction,
            commands::owed_meetings,
            commands::event_guests,
            commands::answer_meeting,
            commands::event_kept,
            commands::put_person_on_event,
            commands::remind_of_event,
            commands::keep_for_new_event,
            commands::due_event_reminders,
            commands::what_adds_up,
            commands::put_away_what_adds_up,
            commands::calendar_birthdays,
            commands::not_their_birthday,
            commands::expected_guests,
            commands::people_at_meeting,
            commands::dismiss_event_reminder,
            commands::contacts_google_status,
            commands::link_google_contacts,
            commands::ask_contacts_sending_consent,
            commands::pause_contacts_sending,
            commands::switch_contacts_to_copy_once,
            commands::stop_contacts_syncing,
            commands::forget_contacts_links,
            commands::pause_contacts_syncing,
            commands::choose_contacts_lists,
            commands::contacts_sync_status,
            commands::sync_contacts_now,
            commands::sync_contacts_if_due,
            commands::list_contacts_changes_to_check,
            commands::contacts_stored_where,
            commands::contacts_waiting_changes,
            commands::answer_contacts_conflict,
            commands::answer_contacts_deleted,
            commands::answer_contacts_changed_delete,
            commands::answer_contacts_changed_list_delete,
            commands::answer_contacts_unwritable_list,
            commands::answer_contacts_label_deleted,
            commands::answer_contacts_label_collision,
            commands::switch_person_in_google,
            commands::switch_person_in_icloud,
            commands::add_people_to_google,
            commands::add_people_to_icloud,
            commands::retry_google_create,
            commands::google_accounts_of_label,
            commands::icloud_accounts_status,
            commands::link_icloud_account,
            commands::relink_icloud_account,
            commands::turn_on_icloud_calendar,
            commands::add_icloud_contacts,
            commands::remove_icloud_calendars,
            commands::turn_on_icloud_mail,
            commands::remove_icloud_mail,
            commands::mail_overview,
            commands::mail_drafts,
            commands::mail_people,
            commands::start_mail_draft,
            commands::save_mail_draft,
            commands::discard_mail_draft,
            commands::look_at_mail_draft,
            commands::send_mail_draft,
            commands::decide_mail_draft,
            commands::let_mail_send,
            commands::attach_to_mail_draft,
            commands::bring_mail_files,
            commands::drop_mail_draft_file,
            commands::save_mail_file,
            commands::file_mail,
            commands::undo_mail_filing,
            commands::bin_mail,
            commands::mail_rules,
            commands::mail_rule_from_words,
            commands::mail_rule_would_catch,
            commands::mail_rules_there,
            commands::let_assistant_read_mail,
            commands::help_write_mail,
            commands::stop_mail_writing,
            commands::mail_for_words,
            commands::mail_tidy_piles,
            commands::mail_tidy_mails,
            commands::mail_tidy_moves,
            commands::leave_mail_pile,
            commands::move_mail_pile,
            commands::say_to_mail_move,
            commands::save_mail_rule,
            commands::turn_mail_rule,
            commands::delete_mail_rule,
            commands::make_mail_folder,
            commands::expected_mail_folders,
            commands::mail_ready_to_file,
            commands::google_live_status,
            commands::set_google_live,
            commands::link_google_live,
            commands::check_google_live,
            commands::leave_out_google_live,
            commands::unlink_google_live,
            commands::link_google_mail,
            commands::unlink_google_mail,
            commands::link_google_health,
            commands::unlink_google_health,
            commands::google_health_accounts,
            commands::sync_google_health,
            commands::linked_devices,
            commands::linked_invite,
            commands::linked_join,
            commands::linked_cancel,
            commands::linked_agree,
            commands::linked_remove,
            commands::linked_settings,
            commands::linked_ended_read,
            commands::linked_report,
            commands::linked_differences,
            commands::preview_health_files,
            commands::import_health_files,
            commands::health_files,
            commands::mood_days,
            commands::mood_diary,
            commands::mood_entries,
            commands::save_mood,
            commands::delete_mood,
            commands::change_mood_choices,
            commands::take_over_moods,
            commands::mood_reminder,
            commands::set_mood_reminder,
            commands::mood_question,
            commands::answer_mood_question,
            commands::close_mood_question,
            commands::remove_health_files,
            commands::kept_health_files,
            commands::read_kept_health_file,
            commands::save_kept_health_file,
            commands::delete_kept_health_file,
            commands::link_outlook_mail,
            commands::unlink_outlook_mail,
            commands::find_mail_server,
            commands::link_server_mail,
            commands::unlink_server_mail,
            commands::find_sending_server,
            commands::let_server_send,
            commands::list_mail,
            commands::mail_with_person,
            commands::people_written_to,
            commands::add_people_written_to,
            commands::show_mail_with_people,
            commands::open_mail,
            commands::mail_page,
            commands::mail_lookalikes,
            commands::mail_look_for_bookings,
            commands::mail_hand_bookings,
            commands::mail_web_picture,
            commands::show_pictures_from,
            commands::mark_mail_opened,
            commands::mail_lists,
            commands::put_mail_waiting,
            commands::mail_today,
            commands::settle_mail_today,
            commands::make_mail_tag,
            commands::put_mail_tag,
            commands::rename_mail_tag,
            commands::delete_mail_tag,
            commands::sync_mail_now,
            commands::sync_mailbox,
            commands::sync_mail_if_due,
            commands::stop_icloud_contacts,
            commands::unlink_icloud_account,
            commands::forget_icloud_contacts_links,
            commands::switch_icloud_contacts_to_copy_once,
            commands::switch_icloud_contacts_sending,
            commands::sync_icloud_contacts_now,
            commands::link_outlook_contacts,
            commands::switch_outlook_contacts_to_copy_once,
            commands::stop_outlook_contacts,
            commands::forget_outlook_contacts_links,
            commands::sync_outlook_contacts_now,
            commands::calendar_overview,
            commands::request_calendar_access,
            commands::set_calendar_selected,
            commands::set_calendar_quiet,
            commands::set_calendar_kind,
            commands::connect_google_calendar_account,
            commands::disconnect_google_calendar_account,
            commands::enable_calendar_editing,
            commands::allow_managing_calendars,
            commands::set_calendar_editing_paused,
            commands::get_calendar_event_for_edit,
            commands::update_calendar_event,
            commands::reschedule_calendar_event,
            commands::undo_calendar_change,
            commands::respond_to_calendar_event,
            commands::create_calendar_event,
            commands::delete_calendar_event,
            commands::cancel_calendar_delete,
            commands::list_held_deletes,
            commands::series_choices,
            commands::get_series_summary,
            commands::settle_series_split,
            commands::mod_calendar_sync_view,
            commands::turn_on_mod_calendar_sync,
            commands::run_mod_calendar_sync,
            commands::turn_off_mod_calendar_sync,
            commands::pick_calendar_file,
            commands::calendar_file_there,
            commands::bring_in_calendar_file,
            commands::stop_calendar_file,
            commands::list_waiting_calendar_changes,
            commands::answer_waiting_calendar_change,
            commands::create_google_calendar,
            commands::change_calendar,
            commands::google_calendar_sharing,
            commands::share_google_calendar,
            commands::stop_sharing_google_calendar,
            commands::recurrence_presets,
            commands::describe_recurrence,
            #[cfg(debug_assertions)]
            commands::dev_series_report,
            commands::connect_outlook_calendar,
            commands::disconnect_outlook_calendar,
            commands::enable_outlook_editing,
            commands::set_outlook_editing_paused,
            commands::set_icloud_calendar_editing,
            commands::list_ics_feeds,
            commands::list_duplicate_feeds,
            commands::add_ics_feed,
            commands::remove_ics_feed,
            commands::set_google_client,
            commands::clear_google_client,
            commands::google_saved_projects,
            #[cfg(debug_assertions)]
            commands::dev_google_grant_report,
            commands::sync_calendar,
            commands::check_google_calendars,
            commands::check_icloud_calendars,
            commands::list_calendar_events,
            commands::list_all_calendar_events,
            commands::calendar_event,
            commands::load_calendar_months,
            commands::search_calendar_events,
            commands::flight_evidence,
            commands::event_flags,
            commands::event_project,
            commands::set_event_project,
            commands::project_meetings,
            commands::connect_drive,
            commands::disconnect_drive,
            commands::drive_status,
            commands::sync_drive,
            commands::reindex_drive,
            commands::drive_sync_status,
            commands::stop_drive_sync,
            commands::resume_drive_sync,
            commands::rebuild_status,
            commands::ack_rebuild_report,
            commands::clear_rebuild_activity,
            commands::chat_identity_report,
            commands::resume_rebuild,
            commands::list_drive_shared_drives,
            commands::drive_shared_owners,
            commands::list_drive_folders,
            commands::list_drive_shared_with_me_roots,
            commands::drive_swm_root_owners,
            commands::get_drive_scope,
            commands::set_drive_scope,
            commands::onedrive_status,
            commands::set_microsoft_client,
            commands::clear_microsoft_client,
            commands::connect_onedrive,
            commands::disconnect_onedrive,
            commands::sync_onedrive,
            commands::reindex_onedrive,
            commands::onedrive_sync_status,
            commands::stop_onedrive_sync,
            commands::resume_onedrive_sync,
            commands::list_onedrive_folders,
            commands::get_onedrive_scope,
            commands::set_onedrive_scope,
            commands::add_local_folder,
            commands::remove_local_folder,
            commands::list_local_folders,
            commands::icloud_drive,
            commands::set_local_download,
            commands::list_local_subfolders,
            commands::set_local_excludes,
            commands::sync_local_folder,
            commands::local_folder_sync_status,
            commands::stop_local_folder_sync,
            commands::resume_local_folder_sync,
            commands::fetch_index_only_body,
            commands::reindex_index_only,
            commands::promote_index_only,
            photos::optional_ocr_status,
            photos::install_optional_ocr,
            photos::install_photo_describer,
            components::list_storage_components,
            components::remove_storage_component,
            commands::open_source,
            commands::read_document_body,
            commands::document_chunk_spans,
            commands::document_locations,
            commands::read_document_image,
            commands::read_document_picture,
            commands::add_document_picture,
            commands::add_document_picture_file,
            commands::view_document,
            commands::allow_connected_editing,
            commands::link_google_everything,
            commands::link_microsoft_everything,
            commands::accounts_not_everything,
            commands::open_connected_document,
            commands::save_connected_document,
            commands::view_document_pages,
            commands::close_document_view,
            commands::list_document_versions,
            commands::view_document_version,
            commands::keep_document_version,
            commands::delete_document_version,
            commands::send_document_edit,
            commands::look_before_turning,
            commands::turn_into_document,
            commands::leave_as_file,
            commands::follow_original,
            commands::end_document_link,
            commands::documents_parted_by,
            commands::delete_parted_documents,
            commands::join_document_text,
            commands::file_copies,
            commands::set_file_copies,
            commands::delete_file_copies,
            commands::document_copy,
            commands::save_document_copy,
            commands::open_url,
            commands::cancel_sign_in,
            commands::get_tray_enabled,
            commands::set_tray_enabled,
            commands::set_briefing_window_visible,
            commands::close_briefing_window,
            commands::destroy_briefing_window,
            commands::show_main_window,
            commands::open_calendar_window,
            commands::app_language,
            commands::set_app_language,
            commands::set_language_testing,
            commands::get_open_anywhere,
            commands::set_open_anywhere,
            commands::change_open_anywhere_key,
            commands::set_copilot_key,
            commands::get_briefing_panel,
            commands::take_open_request,
            commands::get_map_data,
            commands::set_map_streaming,
            commands::clear_map_data,
            commands::size_map_area,
            commands::choose_map_folder,
            commands::use_own_map_folder,
            commands::open_map_folder,
            commands::download_map_area,
            commands::download_next_map_part,
            commands::stop_map_download,
            commands::keep_map_area_here,
            commands::delete_map_area,
            commands::set_map_town_level,
            commands::download_place_lists,
            commands::photos_want_towns,
            commands::get_own_places,
            commands::find_own_place,
            commands::save_own_place,
            commands::join_own_places,
            commands::delete_own_place,
            commands::look_at_offered_places,
            commands::keep_offered_places,
            commands::stop_place_lists,
            commands::delete_place_lists,
            commands::show_in_main_window,
            commands::destroy_calendar_window,
            commands::get_daily_briefing,
            commands::refresh_daily_briefing,
            commands::sync_daily_briefing,
            commands::route_focus_input,
            commands::cost_summary,
            commands::refresh_pricing,
            commands::open_data_folder,
            commands::data_locations,
            commands::export_all_data,
            commands::export_plaintext_markdown,
            // "Remove PM data" teardown (Settings → Data & Security) — the à-la-carte counterpart to
            // the Windows uninstaller's automatic `runtime/` cleanup.
            wipe::wipe_pm_data,
            wipe::check_wipe,
            wipe::confirm_wipe_identity,
            // Recover a bricked boot (store present, key lost) and finish a full self-uninstall.
            wipe::reset_after_open_error,
            wipe::old_vaults::list_old_vaults,
            wipe::old_vaults::show_old_vault,
            wipe::old_vaults::delete_old_vault,
            wipe::launch_uninstaller,
            wipe::reveal_app_in_finder,
            // Encrypted portable backup: local `.pmbackup` archive/restore, plus three places
            // that share the compress→encrypt core and the one schedule — Proton Drive (via its CLI),
            // Google Drive (via the Drive v3 REST API) and a folder or a USB drive the person chose.
            commands::create_local_backup,
            commands::restore_local_backup,
            commands::switch_to_vault,
            commands::backup_status,
            commands::clear_backup_report,
            commands::stop_backup,
            commands::proton_cli_status,
            commands::set_proton_cli_path,
            commands::proton_connect,
            commands::proton_disconnect,
            commands::proton_status,
            commands::list_proton_backups,
            commands::backup_to_proton,
            commands::restore_from_proton,
            commands::get_backup_schedule,
            commands::backup_missed,
            commands::dismiss_backup_missed,
            commands::get_backup_mod_data,
            commands::save_backup_mod_data,
            commands::get_backup_copies,
            commands::save_backup_copies,
            commands::set_backup_schedule,
            commands::set_backup_passphrase,
            commands::forget_backup_passphrase,
            commands::set_backup_destinations,
            commands::backup_gdrive_status,
            commands::backup_gdrive_connect,
            commands::backup_gdrive_disconnect,
            commands::list_gdrive_backups,
            commands::backup_to_gdrive,
            commands::restore_from_gdrive,
            commands::backup_folder_status,
            commands::choose_backup_folder,
            commands::set_backup_folder_enabled,
            commands::forget_backup_folder,
            commands::list_folder_backups,
            commands::backup_to_folder,
            commands::restore_from_folder,
            commands::backup_now,
            commands::backup_archive_prefix,
            commands::prune_own_backups,
            commands::smart_app_control_state,
            commands::package_managed_linux,
            commands::macos_version,
            commands::check_alpha_releases,
            // Mods (spec §1.4): a frame's one-time entry URL and session, and the bridge's relay.
            // Main window only.
            mods::mod_frame_open,
            mods::mod_frame_close,
            mods::mod_call,
            mods::mod_confirm,
            mods::mod_events_ack,
            mods::mod_theme_changed,
            mods::mod_show_place,
            mods::mod_repeating_events,
            mods::mod_hand_events,
            mods::mod_bookings,
            mods::mod_hand_bookings,
            mods::mod_documents,
            mods::mod_hand_documents,
            commands::mod_hand_document_text,
            commands::mod_people_at,
            commands::mod_find_people,
            commands::mod_hand_people,
            mods::mod_save_picture,
            mods::mod_save_file,
            // The suspend handshake (K5): the page asks PM to tell frames they are about to retire,
            // and relays a frame's `flushed`.
            mods::suspend::mod_frames_suspend,
            mods::suspend::mod_frame_flushed,
            // Unsaved text in the document editor holds a quit until the person has answered.
            unsaved::set_unsaved_text,
            unsaved::answer_quit,
            // The Mods tab (spec §1.13): what is installed, installing from a file or the catalogue
            // with the user's consent, uninstalling, pausing, permissions, the disclaimer and the
            // safety list's status. Main window only.
            mods::focus::focus_panels,
            commands::focus_strip,
            commands::send_focus_line_away,
            commands::focus_pick_task,
            mods::focus::open_focus_line,
            mods::tab::commands::list_mods,
            mods::tab::commands::mod_icon,
            mods::tab::commands::list_catalogue,
            mods::tab::commands::install_mod_file,
            mods::tab::commands::install_mod_consented,
            mods::tab::commands::install_from_catalogue,
            mods::tab::commands::approve_update,
            mods::tab::commands::repair_mod,
            mods::tab::commands::uninstall_preview,
            mods::tab::commands::uninstall_mod,
            mods::tab::commands::uninstall_notes_plan,
            mods::tab::commands::uninstall_save_note,
            mods::tab::commands::uninstall_export_files,
            mods::tab::commands::pause_mod,
            mods::tab::commands::resume_mod,
            mods::tab::commands::consent_mod,
            mods::tab::commands::mod_permission_decide,
            mods::tab::commands::mod_ai_prompt_info,
            mods::tab::commands::mod_ai_cap_set,
            mods::tab::commands::mod_own_key_clear,
            mods::tab::commands::mod_secret_save,
            mods::tab::commands::mod_secret_clear,
            mods::tab::commands::mod_secret_status,
            mods::tab::commands::mods_disclaimer_state,
            mods::tab::commands::accept_mods_disclaimer,
            mods::tab::commands::mods_safety_status,
            mods::tab::commands::dismiss_mod_resumed,
            mods::tab::commands::reset_safety_record,
            // The pilots' auto-install (PR B, B8): "Try now", what landed, the Map's device-local prefs.
            mods::tab::pilots::retry_auto_install,
            mods::tab::pilots::mods_handover_state,
            mods::tab::pilots::adopt_map_prefs,
            // The Pinboard's move (PR C, K8): its three device prefs, and the strips about the move.
            mods::tab::pilots::adopt_pinboard_prefs,
            mods::tab::pilots::pinboard_move_state,
            mods::tab::pilots::pinboard_use_old_board,
            mods::tab::pilots::pinboard_move_dismiss,
            // Developer mode's switch, per device, and the unsigned file install's first step
            // (Mods slice 6, part 3). Not the `commands_dev` readers below: those are harmless
            // reads; these decide whether unsigned mods may be installed and run.
            mods::tab::dev_commands::dev_mode_state,
            mods::tab::dev_commands::dev_mode_switch,
            mods::tab::dev_commands::install_unsigned_file,
            // Connected apps (Mods spec 1.16): whether Settings offers them, what it shows, the
            // per-device switch, connecting an app (its token, once) and revoking one.
            mods::mcp::commands::mcp_offered,
            mods::mcp::commands::mcp_state,
            mods::mcp::commands::mcp_set_on,
            mods::mcp::commands::mcp_connect_app,
            mods::mcp::commands::mcp_revoke,
            // The Developer kit's readouts (API version, endpoints, limits, engine seal): read-only.
            mods::tab::kit::dev_kit_info,
            // Developer test folders (Mods slice 6, part 4): load (the stark screen's first step;
            // the second is `install_mod_consented`), reload, unload, and what is loaded.
            mods::tab::folder::load_test_mod,
            mods::tab::folder::reload_test_mod,
            mods::tab::folder::unload_test_mod,
            mods::tab::folder::list_test_mods,
            // The frozen-page watchdog's heartbeat, from the page while a mod frame is mounted.
            mods::watchdog::mods_heartbeat,
            // Developer mode (issue #78) — read-only inspection. Always registered (the
            // commands are harmless reads); only the UI is gated by the runtime `devMode`.
            commands_dev::dev_system_info,
            commands_dev::dev_table_counts,
            commands_dev::dev_table_list,
            commands_dev::dev_table_rows,
            commands_dev::dev_document_chunks,
            commands_dev::dev_retrieval_explain,
            commands_dev::dev_sidecar_sandbox_report,
            commands_dev::dev_flight_probe,
            commands::assistant_state,
            commands::set_assistant_on,
            commands::set_assistant_contacts,
            commands::assistant_bundle,
            commands::assistant_plan,
            commands::set_assistant_plan,
            commands::plan_the_day,
            commands::put_plan_point_away,
            commands::compare_day_plans,
            commands::work_log_state,
            commands::choose_work_log,
            commands::read_work_log,
            commands::stop_work_log,
            commands::tracked_look,
            commands::tracked_save,
            commands::tracked_in,
            commands::tracked_offers,
            commands::tracked_read,
            commands::tracked_stop,
            commands::tracked_settle,
            commands::watch_list,
            commands::watch_document,
            commands::watch_folder,
            commands::stop_watching,
            commands::read_watched,
            commands::watched_entries,
            commands::entries_waiting,
            commands::file_entries,
            commands::work_name_is,
            commands::set_watch_sorting,
            commands::entries_in_project,
            commands::set_assistant_small,
            commands::assistant_health,
            commands::set_assistant_health,
            commands::set_assistant_moods,
            commands::set_assistant_health_company,
            commands::focus_talk,
            commands::ask_in_focus,
            commands::ask_about_pm,
            commands::stop_focus_answer,
            commands::put_focus_answer_away,
            commands::clear_focus_talk,
            commands::assistant_app_talk,
            commands::clear_assistant_app_talk,
            commands::continue_focus_in_chat,
            commands::look_up,
            commands::stop_lookup,
            commands::retry_lookup,
            commands::words_to_look_up,
            commands::change_from_focus,
            commands::ask_about_focus_line,
            commands::pick_focus_change,
            commands::assistant_waiting,
            commands::saw_assistant_change,
            commands::assistant_log,
            commands::record_from_page,
            commands::record_window_ready,
            commands::own_record_state,
            commands::set_own_record,
            commands::set_own_record_actions,
            commands::own_record_report,
            commands::asked_log,
            commands::set_asked_log,
            commands::forget_asked,
            commands::note_asked,
            commands::save_own_record_report,
            commands::delete_own_record,
            commands::decide_assistant_changes,
            commands::revise_assistant_change,
            commands::undo_assistant_changes,
            commands::note_event_change,
            commands::set_event_undone,
            commands::undo_last_assistant_change,
            commands::not_about_me,
            commands::memories_from_chat,
            commands::assistant_try,
            commands::chat_access,
            commands::answer_chat_access,
            commands::set_chat_access_rule,
            #[cfg(debug_assertions)]
            commands_dev::dev_sidecar_net_selftest,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            // An exit with no code (the last window gone) is held while a running mod's frame saves
            // (`mods::suspend`, never past its deadline); `quit` then exits with a code, which passes
            // here. macOS's Cmd+Q and Dock Quit don't come this way (`unsaved`).
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = &event
            {
                if mods::suspend::exit_needs_wait(app) {
                    api.prevent_exit();
                    mods::suspend::quit(app);
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                open_anywhere::opened(app, urls);
            }
            if let tauri::RunEvent::ExitRequested {
                code: Some(tauri::RESTART_EXIT_CODE),
                ..
            } = &event
            {
                RESTARTING.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            // The last thing PM runs, and only after a full purge — on macOS and Linux the app
            // stays open on the "what to do next" screen instead of handing off to an uninstaller,
            // so this catches anything written back between the erase and the quit.
            //
            // It is a PRE-teardown hook: `RunEvent::Exit` fires while the window and webview are
            // still alive (see `wipe::final_sweep_after_purge` for the trace through tao). It
            // narrows the window rather than closing it, and it is deliberately the belt to the
            // braces of clearing the webview's own storage before the directory behind it goes.
            if matches!(event, tauri::RunEvent::Exit) {
                // First: no calendar delete still in its Undo window may go to Google during the
                // shutdown work below (it can take seconds), since quitting is meant to cancel it.
                if let Some(state) = app.try_state::<AppState>() {
                    state.calendar_edit.abandon_held_deletes();
                }
                // A meeting's last seconds, which are only in memory.
                if let Some(recorder) = app.try_state::<speech::recorder::Recorder>() {
                    recorder.leave_for_good();
                }
                if let Some(state) = app.try_state::<AppState>() {
                    // A backup or an export stops at its next read, and takes what it was writing with it
                    // while the rest here goes on (`lock_session::on_exit` gives it the moment it needs).
                    state
                        .backup_cancel
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                    // `process::exit` follows, so the connection is never closed: what was
                    // deleted in the last minute is still in the WAL unless it is cleared here.
                    state.wipe_leftovers(true);
                }
                // The MCP socket and its pid file go by hand: `process::exit` follows, so no
                // destructor runs, and a leftover socket would only be recovered at the next start.
                mods::mcp::supervisor::shutdown(app);
                if paths::data_dir_is_purged() {
                    wipe::final_sweep_after_purge(app);
                }
                // Hand the graphics card back, if that is what the user asked for. Here and only
                // here: `process::exit` follows this closure, so no destructor will ever run.
                local_ai::release_gpu_on_exit(app);
                // While the store is still open.
                own_record::end(app);
                // Last, because it closes the store: let the others who share the vault have it at once.
                lock_session::on_exit(app);
                clear_an_unfinished_copy(app);
                end_beside_running_work(app);
            }
        });
}

/// PM starts again when this run of it has ended (`tauri_plugin_process`, the updater).
static RESTARTING: AtomicBool = AtomicBool::new(false);

/// A backup or an export that `lock_session::on_exit` couldn't wait for (the strip can't be stopped) has its
/// copy of the vault still there, and nothing removes that when the process ends: it goes here.
fn clear_an_unfinished_copy(app: &tauri::AppHandle) {
    let unfinished = app
        .try_state::<AppState>()
        .is_some_and(|state| state.backup_busy.load(std::sync::atomic::Ordering::SeqCst));
    if let (true, Ok(data_dir)) = (unfinished, paths::data_dir(app)) {
        backup::strip::clear_at_exit(&data_dir);
    }
}

/// End PM here if something still works on the store, or on a copy of one: a change of the vault the person
/// didn't want to wait for, or anything that took longer than `lock_session::on_exit` gives it. What follows
/// otherwise is `process::exit`, which on Linux and macOS lets the libraries clean up after themselves while
/// PM's other threads run on, and one of those in SQLCipher then crashes. Windows stops the threads first.
///
/// Not before a restart: Tauri starts the new PM after this.
fn end_beside_running_work(app: &tauri::AppHandle) {
    let working = app
        .try_state::<AppState>()
        .is_some_and(|state| state.still_works_on_a_store());
    if working && !RESTARTING.load(std::sync::atomic::Ordering::SeqCst) {
        #[cfg(unix)]
        {
            app.cleanup_before_exit();
            // SAFETY: ends the process at once and returns to nobody.
            unsafe { libc::_exit(0) }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What PM remembered about a model or a key not working belongs to the vault whose keys failed:
    /// opening another store (an unlock, a restore, a shared-vault switch, all through `open_session`)
    /// and closing one (`take_conn`) both forget it, so one vault's "not working" never carries into
    /// another. The memory is process-wide, so this is pinned in the source (a behavioural test would
    /// clear the live memory under every parallel test that reads it).
    #[test]
    fn opening_or_closing_a_store_forgets_the_not_working_memory() {
        let live = include_str!("lib.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        for sig in [
            "pub fn open_session(",
            "pub fn take_conn(&self) -> error::Result<Option<Connection>> {",
        ] {
            let body = live.split(sig).nth(1).expect(sig);
            let body = body.split("\n    }\n").next().unwrap();
            assert!(
                body.contains("entry_health::global().clear_all()"),
                "{sig} forgets the not-working memory"
            );
        }
    }

    /// Leftovers are cleared through the session, never waiting for a store someone is using, and
    /// both the minute's loop and the quit hook do it.
    #[test]
    fn deleted_data_is_cleared_on_a_timer_and_at_quit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let conn = db::open(&path, &"ab".repeat(32)).unwrap();
        let sidecar = SidecarManager::new(SidecarPaths {
            source_dir: dir.path().join("sidecar"),
            venv_dir: dir.path().join("runtime").join("venv"),
        });
        let state = AppState::new(Some(conn), None, sidecar, None, None);
        let wal = || {
            std::fs::metadata(path.with_extension("sqlite-wal"))
                .unwrap()
                .len()
        };
        assert!(wal() > 0);
        {
            let _busy = state.conn().unwrap();
            state.wipe_leftovers(false);
            assert!(wal() > 0, "a busy store is left for the next turn");
        }
        state.wipe_leftovers(false);
        assert_eq!(wal(), 0);

        // At quit there is no next turn: a store someone holds a moment longer is waited for.
        db::set_setting(&state.conn().unwrap(), "something", "written").unwrap();
        assert!(wal() > 0);
        let (held, is_held) = std::sync::mpsc::channel();
        std::thread::scope(|s| {
            s.spawn(|| {
                let _busy = state.conn().unwrap();
                held.send(()).unwrap();
                std::thread::sleep(std::time::Duration::from_millis(200));
            });
            is_held.recv().unwrap();
            state.wipe_leftovers(true);
        });
        assert_eq!(wal(), 0, "quitting waits for a busy store");

        let source = include_str!("lib.rs");
        let live = source.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let live: String = live.split_whitespace().collect();
        assert!(
            live.contains("spawn_blocking(move||{app.state::<AppState>().wipe_leftovers(false)})"),
            "timer, off the async workers"
        );
        assert!(live.contains("state.wipe_leftovers(true);"), "quit");
    }

    /// A store that is being copied is read for minutes, and until then the WAL can't be emptied. The minute's
    /// turn leaves it to the next one: waiting for it, as SQLite does for five seconds unless it is told
    /// otherwise, would stop PM once a minute. At quit the copy has been told to end, and gets a moment.
    #[test]
    fn clearing_deleted_data_does_not_wait_for_a_copy_of_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let key = "00".repeat(32);
        let state = AppState::for_tests(dir.path(), &key);
        let path = dir.path().join("pm.sqlite");
        let wal = || {
            std::fs::metadata(path.with_extension("sqlite-wal"))
                .unwrap()
                .len()
        };
        let read_while_somebody_writes = |what: &str| {
            let reader = db::open_reader(&path, &key).unwrap();
            reader
                .execute_batch("BEGIN; SELECT count(*) FROM settings")
                .unwrap();
            db::set_setting(&state.conn().unwrap(), "something", what).unwrap();
            assert!(wal() > 0);
            reader
        };
        let reader = read_while_somebody_writes("one thing");
        let began = Instant::now();
        state.wipe_leftovers(false);
        assert!(began.elapsed() < std::time::Duration::from_secs(4));
        assert!(wal() > 0);
        drop(reader);
        state.wipe_leftovers(false);
        assert_eq!(wal(), 0, "the next turn does it");

        let reader = read_while_somebody_writes("another");
        let copy = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(200));
            drop(reader);
        });
        state.wipe_leftovers(true);
        assert_eq!(wal(), 0);
        copy.join().unwrap();
    }

    /// A backup that is running when PM exits is told to stop first of all, and PM doesn't end beside it as
    /// if nothing worked on a store: its copy is stripped with no guard on the live one.
    #[test]
    fn pm_does_not_end_as_usual_beside_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        assert!(!state.still_works_on_a_store());
        let slot = state.claim_backup_slot().unwrap();
        assert!(state.still_works_on_a_store());
        drop(slot);
        assert!(!state.still_works_on_a_store());

        let source = include_str!("lib.rs");
        let live = source.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let at = |text: &str| live.find(text).unwrap_or_else(|| panic!("{text}"));
        let exit = at("if matches!(event, tauri::RunEvent::Exit) {");
        let live: String = live[exit..].split_whitespace().collect();
        let at = |text: &str| live.find(text).unwrap_or_else(|| panic!("{text}"));
        let told = at("state.backup_cancel.store(true,");
        assert!(told < at("state.wipe_leftovers(true);"));
        assert!(told < at("lock_session::on_exit(app);"));
        assert!(at("lock_session::on_exit(app);") < at("clear_an_unfinished_copy(app);"));
        assert!(at("clear_an_unfinished_copy(app);") < at("end_beside_running_work(app);"));
    }

    /// Every window can tell what runs, where it goes, and that it was told to stop, until it has.
    #[test]
    fn whoever_shows_a_backup_or_an_export_knows_what_it_is() {
        use backup::{BackupEvent, BackupKind, BackupPhase};
        let mut state = BackupState::default();
        assert!(state.stop().is_none(), "nothing runs");
        let phase = |phase, fraction| BackupEvent::Phase { phase, fraction };
        state.begin(BackupKind::Export, Some("/home/me/all.zip".into()));
        state.hear(phase(BackupPhase::Snapshot, 0.0));
        let began = state.started_at_ms;
        assert!(began.is_some() && !state.stopping);
        let told = serde_json::to_value(state.hear(phase(BackupPhase::Strip, 0.5))).unwrap();
        let said = serde_json::json!({
            "type": "phase", "phase": "strip", "fraction": 0.5,
            "kind": "export", "dest": "/home/me/all.zip", "stopping": false,
        });
        assert_eq!(told, said);
        // The strip goes on to its end, and is said to be stopping for all of that.
        let told = serde_json::to_value(state.stop().unwrap()).unwrap();
        assert_eq!(
            (&told["phase"], &told["stopping"]),
            (&"strip".into(), &true.into())
        );
        assert!(state.hear(phase(BackupPhase::Strip, 0.6)).stopping);
        assert_eq!(state.started_at_ms, began);
        let message = "Export cancelled.".to_string();
        let ended = state.hear(BackupEvent::Failed { message });
        assert!(!ended.stopping && ended.dest.is_some() && !state.running);
        assert!(state.stop().is_none());
        // The next one is another.
        state.begin(BackupKind::Backup, None);
        let next = state.hear(phase(BackupPhase::Snapshot, 0.0));
        assert_eq!((next.kind, next.dest), (Some(BackupKind::Backup), None));
        assert!(state.last_error.is_none());
    }

    /// Whoever has the slot starts with nobody having told them to stop, and the next one gets it when they
    /// are done.
    #[test]
    fn one_at_a_time_has_the_slot_of_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let stopped = || {
            state
                .backup_cancel
                .load(std::sync::atomic::Ordering::SeqCst)
        };
        let stop = || {
            state
                .backup_cancel
                .store(true, std::sync::atomic::Ordering::SeqCst)
        };
        stop();
        let slot = state.claim_backup_slot().unwrap();
        assert!(!stopped());
        stop();
        let Err(refused) = state.claim_backup_slot() else {
            panic!("two at a time");
        };
        assert_eq!(refused.to_string(), SLOT_TAKEN);
        assert!(
            stopped(),
            "who is turned away changes nothing for who has it"
        );
        drop(slot);
        drop(state.claim_backup_slot().unwrap());
    }

    /// Whoever looks sees who has the index, or that nobody has: a claim that is a Rebuild's until it has
    /// been named lets a hand-off through while the vault changes key.
    #[test]
    fn the_index_never_has_a_nameless_holder() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let looking = AtomicBool::new(true);
        std::thread::scope(|threads| {
            let (state, looking) = (&state, &looking);
            let seen = threads.spawn(move || {
                let mut nameless = 0;
                while looking.load(std::sync::atomic::Ordering::SeqCst) {
                    let holder = state.index_holder();
                    nameless += usize::from(holder == Some(IndexHolder::Rebuild));
                }
                nameless
            });
            for _ in 0..200_000 {
                drop(state.claim_index(IndexHolder::VaultChange));
            }
            looking.store(false, std::sync::atomic::Ordering::SeqCst);
            assert_eq!(seen.join().unwrap(), 0);
        });
    }

    /// Opening a store must teach the runtime the Local AI switch and write its default down, or Local AI
    /// reads off for the whole session.
    #[test]
    fn a_store_opened_at_launch_learns_the_local_ai_switch() {
        let dir = tempfile::tempdir().unwrap();
        let sidecar = SidecarManager::new(SidecarPaths {
            source_dir: dir.path().join("sidecar"),
            venv_dir: dir.path().join("runtime").join("venv"),
        });
        // An existing Local AI user (a saved server).
        let conn = Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)",
            [],
        )
        .unwrap();
        db::set_setting(
            &conn,
            llm_gateway::LOCAL_BASE_URL_KEY,
            "http://127.0.0.1:11434",
        )
        .unwrap();
        let state = AppState::new(Some(conn), None, sidecar, None, None);
        assert!(!state.local_ai.local_ai_on(), "off until a store says on");

        state.after_store_open();

        assert!(state.local_ai.local_ai_on());
        let conn = state.conn().unwrap();
        assert_eq!(
            db::get_setting(&conn, local_ai_switch::LOCAL_AI_ENABLED_KEY)
                .unwrap()
                .as_deref(),
            Some("true"),
            "D7's default is written down"
        );
    }

    /// A project that only has its row is registered whichever way the store opened.
    #[test]
    fn opening_a_store_registers_a_project_that_only_has_its_row() {
        let dir = tempfile::tempdir().unwrap();
        let sidecar = SidecarManager::new(SidecarPaths {
            source_dir: dir.path().join("sidecar"),
            venv_dir: dir.path().join("runtime").join("venv"),
        });
        let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let conn = db::open(&dir.path().join("pm.sqlite"), key).unwrap();
        conn.execute("INSERT INTO projects(name) VALUES ('Atlas')", [])
            .unwrap();
        let state = AppState::new(Some(conn), None, sidecar, None, None);

        state.after_store_open();

        let conn = state.conn().unwrap();
        assert_eq!(
            tags::project_names(&conn).unwrap(),
            vec!["Atlas".to_string()]
        );
    }

    /// The open gives a project with only its row a record and writes it to the rules file, but
    /// leaves the file alone when the table could not be rebuilt from it.
    #[test]
    fn opening_a_store_writes_a_missing_record_only_after_the_rules_reconciled() {
        for broken in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let sidecar = SidecarManager::new(SidecarPaths {
                source_dir: dir.path().join("sidecar"),
                venv_dir: dir.path().join("runtime").join("venv"),
            });
            let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
            let conn = db::open(&dir.path().join("pm.sqlite"), key).unwrap();
            conn.execute("INSERT INTO projects(name) VALUES ('Atlas')", [])
                .unwrap();
            let root = dir.path().join("vault-root");
            std::fs::create_dir_all(&root).unwrap();
            let meta = vault::ensure_device_meta(&root).unwrap();
            let master = vault::master_from_db_key_hex(&"00".repeat(32)).unwrap();
            let runtime = VaultRuntime::build(&vault::resolve_layout(&root, None), &meta, &master);
            let cipher = runtime.rules_cipher.clone();
            let root = runtime.vault_root.clone();
            // Two records of one name can't be rebuilt into the table.
            let twice = entities::RuleEntity {
                kind: entities::TYPE_PROJECT.into(),
                canonical_name: "Twice".into(),
                aliases: Vec::new(),
                user_confirmed: false,
            };
            let rules = entities::Rules {
                schema: 2,
                entities: if broken {
                    vec![twice.clone(), twice]
                } else {
                    Vec::new()
                },
            };
            entities::write_rules_file(&root, &cipher, &rules).unwrap();
            let file = root.join(entities::RULES_FILENAME);
            let before = std::fs::read(&file).unwrap();
            let state = AppState::new(Some(conn), Some(runtime), sidecar, None, None);

            state.after_store_open();

            let conn = state.conn().unwrap();
            let minted = entities::resolve_project(&conn, "Atlas", false)
                .unwrap()
                .is_some();
            assert_eq!(minted, !broken);
            assert_eq!(std::fs::read(&file).unwrap() == before, broken);
        }
    }

    #[test]
    fn session_unavailable_message_tells_denied_apart_from_locked() {
        // No fault = the plain locked-vault story, byte-for-byte as before.
        assert_eq!(session_unavailable_message(None), "the vault is locked");
        // A Denied fault names the real problem and the way out — never "locked".
        let denied = error::VaultFault {
            code: error::VaultFaultCode::Denied,
            op: "read the vault's settings".into(),
            path: Some("C:/shared".into()),
            message: "PM couldn't read the vault's settings at C:/shared: the system refused \
                      this account access"
                .into(),
        };
        let msg = session_unavailable_message(Some(&denied));
        // The button, and the page it is on today ("Settings → Vault" named a page long gone).
        assert!(msg.contains("Repair access in Settings → Data & Security"));
        assert!(msg.contains("C:/shared"));
        assert!(!msg.contains("the vault is locked"));
        // Any other fault surfaces its own message with a Settings pointer.
        let other = error::VaultFault {
            code: error::VaultFaultCode::Other,
            op: "open the vault".into(),
            path: None,
            message: "disk I/O error".into(),
        };
        let msg = session_unavailable_message(Some(&other));
        assert!(msg.contains("disk I/O error"));
        assert!(msg.contains("check Settings → Data & Security"));
    }

    /// Whatever is wrong with the vault is said in a window, so nothing about it may end the launch: from
    /// putting it right to its writer lock, an error is carried as a fault. What is left are PM's own
    /// folders, without which there is nothing to start. By its text, because the launch needs the app.
    #[test]
    fn a_launch_never_ends_over_the_vault() {
        let source = include_str!("lib.rs");
        let from = source.find("vault::migrate::recover(handle,").unwrap();
        let body = &source[from..];
        let body = &body[..body.find("lock_session::spawn_watcher(").unwrap()];
        let ends: Vec<&str> = body
            .lines()
            .map(str::trim)
            .filter(|line| !line.starts_with("//"))
            .filter(|line| line.contains(")?") || line.contains("return Err"))
            .collect();
        assert_eq!(
            ends,
            [
                "let data_dir = paths::data_dir(handle)?;",
                "let venv_dir = paths::venv_dir(handle)?;"
            ]
        );
        // And with a pointer that can't be read, none of the restored vaults is taken for a leftover: it
        // may be the one in use.
        let sweep = body.find("wipe::sweep_restore_staging(").unwrap();
        assert!(body[..sweep]
            .trim_end()
            .ends_with("if pointer_fault.is_none() && silent.is_none() {"));
    }

    /// Whatever a launch does in the vault's folder waits for the question whether it answers, and isn't done
    /// if it doesn't: one look at a drive that has gone, and there is no window. By its text, as above. What
    /// comes after opens the vault or resolves it, and neither is done with that fault.
    #[test]
    fn a_launch_leaves_a_vault_alone_that_doesnt_answer() {
        let source = include_str!("lib.rs");
        let from = source.find("vault::answers::fault_at_launch(").unwrap();
        let setup = source.find(".setup(|app| {").unwrap();
        assert!(!source[setup..from].contains("vault::"), "asked first");
        let body = &source[from..];
        for touches in ["vault::migrate::recover(", "wipe::sweep_restore_staging("] {
            let before = &body[..body.find(touches).unwrap()];
            assert!(before[before.len() - 160..].contains("silent"), "{touches}");
        }
        // Its fault is the one that keeps the vault from being put right, and then nothing is decided here.
        // What is, is what Try again decides.
        assert!(body.contains(
            "let open_attempt = match not_put_back.or(pointer_fault) {
                Some(fault) => Err(fault),
                None => vault::settings_to_open("
        ));
        let vaults = include_str!("commands/vaults.rs");
        assert!(vaults.contains("vault::settings_to_open("));
        // And before that the launch makes nothing where the vault is.
        let before = &body[..body.find("let open_attempt =").unwrap()];
        assert!(!before.contains("create_dir_all(&resolved"));
    }

    #[test]
    fn busy_guard_admits_one_holder_and_reopens_the_slot_on_drop() {
        // Eight callers across seven flags stake single-flight on this type and, since the erase
        // joined them, one stakes a DATA-SAFETY property on it: `wipe_pm_data` refuses while a backup or
        // restore holds `backup_busy`, and holds it itself so none can start mid-erase. Both halves
        // are exactly the three assertions below, and neither was pinned anywhere before.
        let flag = AtomicBool::new(false);

        let first = BusyGuard::acquire(&flag).expect("an idle flag admits the first caller");
        assert!(
            flag.load(std::sync::atomic::Ordering::SeqCst),
            "winning the guard must publish the claim, so a later `load` sees it"
        );
        assert!(
            BusyGuard::acquire(&flag).is_none(),
            "a second caller must lose while the first holds it — this is the whole gate"
        );

        drop(first);
        assert!(
            !flag.load(std::sync::atomic::Ordering::SeqCst),
            "dropping the guard must clear the flag, not merely release the guard"
        );
        let second = BusyGuard::acquire(&flag);
        assert!(
            second.is_some(),
            "the slot must be reusable after a clean release, or one backup would wedge every later one"
        );
        drop(second);

        // Guards on different flags are independent — a held `backup_busy` must not stand down the
        // rebuild or the chat sweeps, which is only true because the guard borrows ONE flag.
        let other = AtomicBool::new(false);
        let _held = BusyGuard::acquire(&flag).unwrap();
        assert!(BusyGuard::acquire(&other).is_some());
    }

    #[test]
    fn busy_guard_releases_when_the_holder_panics() {
        // The F-43 regression for this type. A hand-rolled `store(false)` at the tail of the run is
        // skipped by an unwinding panic, which pins the flag `true` for the rest of the session:
        // every later backup, restore and — now — every "Remove PM data" would refuse until the app
        // restarts, with no way for the user to clear it. RAII release is what makes that
        // unreachable, so it is pinned here rather than left to the type's doc comment.
        let flag = AtomicBool::new(false);

        let hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {})); // the deliberate panic below isn't a test failure
        let unwound = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = BusyGuard::acquire(&flag).expect("the flag starts idle");
            panic!("the pass dies mid-run");
        }));
        std::panic::set_hook(hook);

        assert!(unwound.is_err(), "the panic really unwound past the guard");
        assert!(
            !flag.load(std::sync::atomic::Ordering::SeqCst),
            "an unwinding panic must still clear the flag"
        );
        assert!(
            BusyGuard::acquire(&flag).is_some(),
            "and the subsystem must be usable again without an app restart"
        );
    }

    #[test]
    fn the_opens_strip_takes_a_retired_ids_old_id_even_when_a_live_row_holds_it_now() {
        // Two notes no write has carried (the process died first): O→R, then Y→O as the OS handed
        // the freed id O to a file another document continued onto. The open's sweep retires R. The
        // file's O is R's document's, not the live row's (that one is Y in the file): kept, the carry
        // renamed it onto R, a file-only item a Rebuild restored (D-A).
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(
            dir.path(),
            "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        );
        let (root, cipher) = state.manifest_io().unwrap();
        let conn = state.conn().unwrap();
        let add = |sid: &str, project: &str| -> i64 {
            conn.execute(
                "INSERT INTO documents(source_type, source_id, title, project, tags, vault_path, \
                     content_hash, stored_summary) \
                 VALUES ('index_only', ?1, 'T', ?2, '[]', 'idx://' || ?1, 'h-' || ?2, 's')",
                rusqlite::params![sid, project],
            )
            .unwrap();
            let id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO document_locations(document_id, source_id, source_state) \
                 VALUES (?1, ?2, 'ok')",
                rusqlite::params![id, sid],
            )
            .unwrap();
            id
        };
        let retired = add("local:k:O", "Taxes");
        add("local:k:Y", "Garden");
        index_only::write_synced(&conn, &root, &cipher).unwrap();
        assert!(index_only::rekey_document(&conn, "local:k:O", "local:k:R").unwrap());
        assert!(index_only::rekey_document(&conn, "local:k:Y", "local:k:O").unwrap());
        ingest::delete_document(&conn, retired).unwrap();
        AppState::strip_from_manifest(&conn, &root, &cipher, &["local:k:R".to_string()]);
        index_only::reconcile_on_open(&conn, &root, &cipher).unwrap();
        let filed: Vec<(String, String)> = index_only::read_manifest(&root, &cipher)
            .unwrap()
            .unwrap()
            .items
            .into_iter()
            .map(|i| (i.source_id, i.project))
            .collect();
        assert_eq!(filed, vec![("local:k:O".to_string(), "Garden".to_string())]);
    }
}
