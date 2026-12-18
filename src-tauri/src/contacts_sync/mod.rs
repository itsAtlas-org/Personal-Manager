// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Syncing with Google Contacts (Contacts PR B, spec 7.3 to 7.6): the scheduler, one pass per
//! account (PM's changes sent first, then Google's read), matching Google's contacts to PM's people,
//! applying them with the three-way merge, and the status the screens read.
//!
//! - [`wire`]: where requests go ([`wire::PeopleWire`]): Google in the app, a script in the tests.
//! - [`cursor`]: where an account's sync has got to, and when a full sync is owed.
//! - [`pass`]: one account's pass, groups then people, full or incremental.
//! - [`outbound`]: the sending half, run before the read in each pass and only for an account whose
//!   sending is On (I-40: the one sender is private to `commands/contacts_google.rs`).
//! - [`matching`] and [`apply`]: finding the person for a contact, and writing what the merge decided.
//! - [`groups`]: Google's contact groups as PM's labels.
//! - [`answers`]: what the user's answers in "Changes to check" do to the links.
//! - [`status`]: what the screens read.
//!
//! **When it runs.** A 60-second tick (spawned beside the other schedulers in `setup()`) syncs every
//! Keep in sync account that is due: every 15 minutes while PM is open. The People tab opening and the
//! window gaining focus ask too, at most once a minute (a main-window command). A pass is skipped while
//! no store is open or a vCard import is committing, never holds the DB guard across an `.await`, and
//! re-checks the store epoch under the guard before every write (spec 2.2, 7.6).
//!
//! **When it stops.** Offline is not a refusal: the next tick tries again. A 429 backs off on the
//! calendar's ladder (30 s doubling to 15 min). A sign-in Google no longer honours (`invalid_grant`,
//! the Testing-mode 7-day sign-out) pauses that account and changes nothing in PM; reconnecting
//! resumes it. The People API being off shows the actionable sentence.
//!
//! **What it never does.** It never deletes a person, never marks a person for sending, and never
//! puts a token, an address, a contact value or a response body into an error or a log.

pub mod answers;
pub mod apply;
pub mod cursor;
pub mod groups;
pub mod matching;
pub mod outbound;
pub mod pass;
pub mod status;
pub mod wire;

#[cfg(test)]
mod fake;
#[cfg(test)]
mod test_support;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod write_tests;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};
use tauri::{AppHandle, Manager};

use crate::calendar_fresh::backoff;
use crate::contacts_accounts::{self, Acct, AcctKey, SyncMode, SERVICE};
use crate::error::Result;
use crate::AppState;
use pass::{Ctl, End, Stop, Store};
use status::Live;
use wire::PeopleWire;

/// How often an account is read while PM is open.
const CADENCE: Duration = Duration::from_secs(15 * 60);
/// How often the scheduler looks.
const TICK: Duration = Duration::from_secs(60);
/// The People tab opening and the window gaining focus ask at most this often.
const POKE_EVERY: Duration = Duration::from_secs(60);

// --- what the runtime remembers of an account -------------------------------------------------------------

/// What PM remembers of one account between passes. In memory only: every field is recomputed by the
/// next pass, and none of it is worth surviving a restart.
#[derive(Clone, Default)]
pub struct AccountRun {
    /// Passes in a row that were refused or failed (the ladder's step).
    failures: u32,
    /// No attempt before this: a rate limit or a failure is waiting out its ladder.
    not_before: Option<DateTime<Utc>>,
    /// The next regular pass.
    next_due: Option<DateTime<Utc>>,
    /// Full syncs in a row that were rate limited.
    full_failures: u32,
    /// The full sync that is due was rate limited: no attempt before this.
    full_retry_at: Option<DateTime<Utc>>,
    offline: bool,
    error: Option<String>,
    /// The scopes the account's token holds, read from the keychain just before a turn (never
    /// kept): with the account's mode and choice they decide whether PM may send.
    scope: Option<String>,
    /// People whose merge Undo strip is showing, read just before a turn: nothing is sent for them.
    held: Vec<i64>,
}

/// Why a pass is being run.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Trigger {
    /// The scheduler's tick: on its cadence.
    Tick,
    /// The People tab opened or the window gained focus: not on the cadence, but never through a
    /// backoff.
    Poke,
    /// The user asked: through everything but a sign-in Google has refused.
    Manual,
}

impl AccountRun {
    /// Whether a pass for this account may start now.
    fn may_run(&self, now: DateTime<Utc>, trigger: Trigger) -> bool {
        if trigger == Trigger::Manual {
            return true;
        }
        if self.not_before.is_some_and(|t| now < t) {
            return false;
        }
        trigger == Trigger::Poke || self.next_due.is_none_or(|t| now >= t)
    }

    fn full_blocked(&self, now: DateTime<Utc>) -> bool {
        self.full_retry_at.is_some_and(|t| now < t)
    }

    /// Take in how a pass ended.
    fn record(&mut self, end: &End, now: DateTime<Utc>) {
        let after = |d: Duration| now + chrono::Duration::from_std(d).unwrap_or_default();
        self.offline = false;
        match &end.stop {
            None => {
                let prior = self.failures;
                self.failures = 0;
                self.not_before = None;
                self.error = None;
                self.next_due = Some(after(CADENCE));
                // The read finished, but an item PM owed Google was refused or couldn't be sent:
                // the account backs off its ladder, so one stuck contact is tried again no more
                // than every 15 minutes at the end of it, and never held the others back (they
                // were sent in this pass).
                if end.report.send_failed > 0 {
                    self.failures = prior + 1;
                    self.not_before = Some(after(backoff(self.failures)));
                }
                if end.report.full_rate_limited {
                    self.full_failures += 1;
                    self.full_retry_at = Some(after(backoff(self.full_failures)));
                } else if end.report.full {
                    self.full_failures = 0;
                    self.full_retry_at = None;
                }
            }
            // Not a refusal: tried again at the next tick.
            Some(Stop::Offline) => {
                self.offline = true;
                self.next_due = Some(after(TICK));
            }
            // A 429 or a failure waits out the ladder.
            Some(Stop::Busy | Stop::Failed(_)) => {
                self.failures += 1;
                self.not_before = Some(after(backoff(self.failures)));
                self.next_due = self.not_before;
            }
            Some(Stop::ApiDisabled(sentence)) => {
                self.error = Some(sentence.clone());
                self.next_due = Some(after(CADENCE));
            }
            // The account is paused until it is reconnected, and the store or its vault changed.
            Some(Stop::SignedOut | Stop::StoreChanged | Stop::NoStore | Stop::Stopped) => {}
        }
    }

    fn live(&self, now: DateTime<Utc>, syncing: bool) -> Live {
        Live {
            offline: self.offline,
            backing_off: self.not_before.is_some_and(|t| now < t),
            syncing,
            error: self.error.clone(),
        }
    }
}

/// The runtime's state, one per app (in `AppState`).
#[derive(Default)]
pub struct Runtime {
    /// A pass is running: one at a time, whoever asked.
    running: AtomicBool,
    /// The last time the People tab or a focus asked.
    poked: Mutex<Option<Instant>>,
    /// vCard imports committing right now.
    importing: AtomicUsize,
    /// Each account's state, with the store epoch it was learned in. Keyed by provider and address:
    /// two providers can hold one address.
    accounts: Mutex<HashMap<AcctKey, (u64, AccountRun)>>,
}

impl Runtime {
    fn claim(&self) -> Option<RunGuard<'_>> {
        self.running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| RunGuard(&self.running))
    }

    /// Whether a vCard import is committing: the scheduler leaves the store to it.
    pub fn import_committing(&self) -> bool {
        self.importing.load(Ordering::SeqCst) > 0
    }

    /// Mark a vCard import as committing until the guard drops.
    pub fn importing(&self) -> ImportGuard<'_> {
        self.importing.fetch_add(1, Ordering::SeqCst);
        ImportGuard(&self.importing)
    }

    fn run_of(&self, acct: Acct<'_>, epoch: u64) -> AccountRun {
        self.accounts
            .lock()
            .ok()
            .and_then(|m| {
                m.get(&acct.key())
                    .filter(|(e, _)| *e == epoch)
                    .map(|(_, r)| r.clone())
            })
            .unwrap_or_default()
    }

    fn put_run(&self, acct: Acct<'_>, epoch: u64, run: AccountRun) {
        if let Ok(mut all) = self.accounts.lock() {
            // Whatever was learned in another store is gone with it.
            all.retain(|_, (e, _)| *e == epoch);
            all.insert(acct.key(), (epoch, run));
        }
    }

    /// What the runtime knows of an account, for its status line.
    pub fn live_of(&self, acct: Acct<'_>, epoch: u64, now: DateTime<Utc>) -> Live {
        self.run_of(acct, epoch)
            .live(now, self.running.load(Ordering::SeqCst))
    }

    /// Whether the People tab or a focus may ask now (once a minute), and note that it did.
    fn poke_allowed(&self) -> bool {
        let Ok(mut last) = self.poked.lock() else {
            return false;
        };
        let now = Instant::now();
        if last.is_some_and(|t| now.duration_since(t) < POKE_EVERY) {
            return false;
        }
        *last = Some(now);
        true
    }
}

/// Holds [`Runtime`]'s one-pass-at-a-time claim; released on drop.
struct RunGuard<'a>(&'a AtomicBool);

impl Drop for RunGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// A vCard import is committing while this lives ([`Runtime::importing`]).
pub struct ImportGuard<'a>(&'a AtomicUsize);

impl Drop for ImportGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

// --- the store, in the app -----------------------------------------------------------------------------------

/// The open store of the epoch a pass began in. Every call takes the guard, checks the epoch under it
/// and refuses once it has changed: a pass writes nothing after a vault switch (spec 7.6).
pub struct AppStore {
    app: AppHandle,
    epoch: u64,
}

impl Store for AppStore {
    fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> std::result::Result<T, Stop> {
        let state = self.app.state::<AppState>();
        let conn = state.conn().map_err(|_| Stop::NoStore)?;
        if state.store_epoch() != self.epoch {
            return Err(Stop::StoreChanged);
        }
        f(&conn).map_err(|_| Stop::Failed(pass::DB_FAILED))
    }

    fn held_people(&self) -> Vec<i64> {
        let state = self.app.state::<AppState>();
        state
            .people_undo
            .lock()
            .map(|shelf| shelf.held_people(self.epoch, Instant::now()))
            .unwrap_or_default()
    }
}

// --- which accounts, and one account's turn ------------------------------------------------------------------

/// An account to read.
pub struct Due {
    pub acct: AcctKey,
    pub mode: SyncMode,
}

/// The accounts a pass reads, of every provider: those signed in (a Contacts row, in a state that
/// isn't paused) with a mode. Keep in sync accounts are read on their cadence; a Copy once account that still has its
/// sign-in is owed its one copy. An account Google signed out, one with no row (Stop syncing, Forget,
/// a finished copy) and one with no mode are not read at all, so nothing is re-imported.
pub fn due_accounts(conn: &Connection, only: Option<Acct<'_>>) -> Result<Vec<Due>> {
    let only = only.map(|a| a.key());
    let mut due = Vec::new();
    for provider in contacts_accounts::providers() {
        let modes = contacts_accounts::sync_modes_of(conn, provider)?;
        let mut stmt = conn.prepare(
            "SELECT account_email FROM connector_sources \
              WHERE provider = ?1 AND service = ?2 AND account_email IS NOT NULL AND state = 'ok' \
              ORDER BY created_at",
        )?;
        let emails = stmt
            .query_map(params![provider, SERVICE], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for email in emails {
            let acct = Acct::new(provider, &email).key();
            if only.as_ref().is_some_and(|o| *o != acct) {
                continue;
            }
            if let Some(&mode) = modes.get(&acct.email) {
                due.push(Due { acct, mode });
            }
        }
    }
    Ok(due)
}

/// Run one account's pass and take its outcome in: the runtime's ladder, and Google signing the
/// account out (which pauses it: its row is marked, nothing in PM changes).
pub async fn run_turn<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    due: &Due,
    run: &mut AccountRun,
    now: DateTime<Utc>,
    force_full: bool,
) -> End {
    let ctl = Ctl {
        now,
        // A Copy once account's turn is its copy: everything, diffed against what PM holds.
        force_full: force_full || due.mode == SyncMode::Once,
        full_blocked: run.full_blocked(now),
        scope: run.scope.clone(),
        held: run.held.clone(),
    };
    let end = pass::sync_account(store, wire, due.acct.as_acct(), &ctl).await;
    if matches!(end.stop, Some(Stop::SignedOut)) {
        let _ = store.with(|c| pause_account(c, due.acct.as_acct()));
    }
    run.record(&end, now);
    end
}

/// Whether a Copy once account's copy is whole: a full sync that ended without a stop and stored its
/// token. Only then is the sign-in let go; a copy that stopped early is tried again at the next tick.
/// Only a Google account's: the release below is Google's (its mode and its token under the bare
/// address), so another provider's finished copy must never reach it, whatever address it shares.
fn copy_complete(acct: Acct<'_>, mode: SyncMode, end: &End) -> bool {
    acct.provider == crate::people::PROVIDER_GOOGLE
        && mode == SyncMode::Once
        && end.stop.is_none()
        && end.report.full
}

/// Remember that the account's full sync finished, and how many contacts it could not take. Only for
/// an account that is still linked (Stop syncing or Forget while the pass ran leaves nothing behind).
fn record_full_sync(conn: &Connection, acct: Acct<'_>, skipped: usize) -> Result<()> {
    if !contacts_accounts::is_linked_for(conn, acct)? {
        return Ok(());
    }
    let at = crate::ingest::iso_now(conn)?;
    contacts_accounts::set_full_sync_for(
        conn,
        acct,
        Some(contacts_accounts::FullSync {
            at,
            skipped: i64::try_from(skipped).unwrap_or(i64::MAX),
        }),
    )
}

/// Whether the account could have changes to send: Keep in sync with its sending switched on. Asked
/// before the keychain, which says whether the token still carries the write scope.
fn may_send(state: &AppState, due: &Due) -> bool {
    due.mode == SyncMode::Live
        && state.conn().is_ok_and(|conn| {
            contacts_accounts::writing_choice_for(&conn, due.acct.as_acct())
                .is_ok_and(|choice| choice == Some(crate::calendar_editing::Choice::On))
        })
}

/// Google no longer honours the account's sign-in: mark it so nothing runs until it is reconnected
/// (linking again resets it). No person, link or label changes.
fn pause_account(conn: &Connection, acct: Acct<'_>) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources SET state = 'unreachable' WHERE id = ?1 AND service = ?2",
        params![contacts_accounts::source_id_for(acct), SERVICE],
    )?;
    Ok(())
}

// --- in the app ---------------------------------------------------------------------------------------------

/// Run the accounts that are due (or the one asked for), one after another, then tell the views once
/// if anything changed. Returns how many accounts it read, or `None` when it could not start: no
/// store is open, a pass is already running or a vCard import is committing.
pub async fn run_accounts(
    app: &AppHandle,
    only: Option<Acct<'_>>,
    trigger: Trigger,
) -> Option<usize> {
    let state = app.state::<AppState>();
    let runtime = &state.contacts_sync;
    if runtime.import_committing() {
        return None;
    }
    let claim = runtime.claim()?;
    // The store this pass belongs to: read under the guard, so it is the epoch of what the guard
    // reaches. No store open (locked, mid-move) is no pass.
    let (epoch, accounts) = {
        let conn = state.conn().ok()?;
        let epoch = state.store_epoch();
        let accounts = due_accounts(&conn, only).ok()?;
        (epoch, accounts)
    };
    let store = AppStore {
        app: app.clone(),
        epoch,
    };
    let mut read = 0;
    let mut changed = false;
    for due in accounts {
        let now = Utc::now();
        let mut run = runtime.run_of(due.acct.as_acct(), epoch);
        // The cheap, in-memory answers first: an account backing off waits (a manual read goes
        // through), and one that isn't due on its cadence is read only if it has changes to send.
        // Neither needs the keychain, which a tick would otherwise ask once a minute per account.
        let ceiling = if trigger == Trigger::Manual {
            Trigger::Manual
        } else {
            Trigger::Poke
        };
        if !run.may_run(now, ceiling) {
            continue;
        }
        let on_cadence = run.may_run(now, trigger);
        if !on_cadence && !(trigger == Trigger::Tick && may_send(&state, &due)) {
            continue;
        }
        // What the keychain says the token may do, and who is waiting out a merge's Undo strip: read
        // before the turn, never under the guard (a keychain can wait on an unlock prompt).
        let scope = contacts_accounts::stored_token_scope_for(due.acct.as_acct()).flatten();
        let held = state
            .people_undo
            .lock()
            .map(|shelf| shelf.held_people(epoch, Instant::now()))
            .unwrap_or_default();
        // Changes waiting to be sent go out at the next tick, not at the next 15 minutes: PM's
        // edits reach Google within a minute or so. (A stuck item backs the account off its ladder,
        // which the ceiling above honours first.)
        if !on_cadence {
            let owes = state.conn().is_ok_and(|conn| {
                outbound::has_work(&conn, due.acct.as_acct(), scope.as_deref(), &held)
                    .unwrap_or(false)
            });
            if !owes {
                continue;
            }
        }
        run.scope = scope;
        run.held = held;
        let Ok(wire) = crate::commands::contacts_wire(app, due.acct.as_acct()) else {
            continue;
        };
        let end = run_turn(&store, &wire, &due, &mut run, now, false).await;
        // A complete full sync is remembered with what it left out: a Copy once account's row goes
        // with its sign-in below, and its screen still says when it was copied and how many weren't.
        if end.stop.is_none() && end.report.full {
            let _ = store.with(|c| record_full_sync(c, due.acct.as_acct(), end.report.skipped));
        }
        // A Copy once account is signed out of Contacts as soon as its copy is whole: the links stay,
        // the access doesn't. One that left contacts out is let go too, and says how many (above): a
        // contact PM can't take is refused again on every read, so holding the sign-in would only
        // repeat the full listing at every tick.
        // Only for the account as it still is, in the store the copy was made in: the user may have
        // chosen Keep in sync or Stop syncing while it ran, and a vault switched meanwhile has its
        // own account of that address. `release_finished_copy` checks both under the locks.
        if copy_complete(due.acct.as_acct(), due.mode, &end) {
            let _ = crate::commands::release_finished_copy(app, &due.acct.email, epoch).await;
        }
        changed |= end.report.changed;
        let store_moved = matches!(end.stop, Some(Stop::StoreChanged));
        if !store_moved {
            runtime.put_run(due.acct.as_acct(), epoch, run);
        }
        read += 1;
        if store_moved {
            break;
        }
    }
    drop(claim);
    if changed {
        crate::people::announce_changed(app);
    }
    Some(read)
}

/// The first read of a freshly linked account: a full sync, the same pass every later one is. For
/// Keep in sync the sign-in stays; for Copy once [`run_accounts`] lets it go when the copy finishes, so
/// the links stay and the access doesn't. Copy again and switching to Keep in sync are links too, and
/// match everyone by Google's id with the normal merge, creating nobody twice. Runs in the background
/// so the link command returns at once; the People tab refreshes on `people://changed`.
pub fn start_first_sync(app: &AppHandle, email: &str) {
    // A Google account's: another provider's link starts its own first read the same way.
    let app = app.clone();
    let email = contacts_accounts::key_of(email);
    tauri::async_runtime::spawn(async move {
        // A pass that is already running (the tick found the new row first) makes this wait its turn.
        for _ in 0..30 {
            if run_accounts(&app, Some(Acct::google(&email)), Trigger::Manual)
                .await
                .is_some()
            {
                return;
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

/// Spawn the scheduler: a 60-second tick that reads every account that is due.
pub fn spawn_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(TICK).await;
            run_accounts(&app, None, Trigger::Tick).await;
        }
    });
}

/// The People tab opened or the window gained focus: read what is due, at most once a minute.
pub fn poke(app: &AppHandle) {
    let state = app.state::<AppState>();
    if !state.contacts_sync.poke_allowed() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        run_accounts(&app, None, Trigger::Poke).await;
    });
}
