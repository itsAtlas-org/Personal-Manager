// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Syncing with Google Contacts, iCloud Contacts and Outlook's contacts (Contacts PR B, spec 7.3 to 7.6): the scheduler,
//! one pass per account (its lists read, PM's changes sent, then its people read), matching its
//! contacts to PM's people, applying them with the three-way merge, and the status the screens read.
//!
//! - [`wire`]: where requests go ([`wire::PeopleWire`]): Google in the app, a script in the tests.
//! - [`cursor`]: where an account's sync has got to, and when a full sync is owed.
//! - [`pass`]: one Google account's pass, groups then people, full or incremental, and the order the
//!   sends and the reads go in.
//! - [`pass_icloud`]: one Apple (iCloud) account's pass, lists then people: the same matching and
//!   merge, over CardDAV instead of the People API.
//! - [`pass_microsoft`]: one Outlook or Microsoft 365 account's pass over Microsoft Graph. It only reads:
//!   there is no sending half for it, and its sending is never On.
//! - [`outbound`]: the sending half, run before the people are read in each pass and only for an
//!   account whose sending is On (I-40: the one sender is private to `commands/contacts_google.rs`).
//! - [`outbound_icloud`]: the same for an Apple account, through `icloud_io`, its one sender.
//! - [`matching`] and [`apply`]: finding the person for a contact, and writing what the merge decided.
//! - [`groups`]: Google's contact groups as PM's labels.
//! - [`choices`]: an account's Sync switch (On / Paused) and Lists choice.
//! - [`answers`]: what the user's answers in "Changes to check" do to the links.
//! - [`label_undo`]: a label deleted in PM, and its Undo.
//! - [`photos`]: the photos of contacts, looked for after the account's pass. Only read.
//! - [`status`]: what the screens read.
//! - [`stored_where`]: which of PM, Google and iCloud each thing of a person is in.
//!
//! **When it runs.** A scheduler (spawned beside the others in `setup()`) looks 5 seconds after PM
//! starts, again every 5 seconds until a store is open, and then every 60 seconds. At a look, a Keep in
//! sync account is read every 15 minutes, and sooner when it has something to send and may: at the next
//! tick once its newest change is 15 seconds old. A ladder (below) holds this back. With the People API
//! off, only a change marked since the last pass ended brings the account forward. The People tab
//! opening and the window gaining focus ask too, at most once a minute (a main-window command). A delete
//! waits while its Undo is offered. A pass is skipped while no store is open or a vCard import is
//! committing, never holds the DB guard across an `.await`, and re-checks the store epoch under the
//! guard before every write (spec 2.2, 7.6).
//!
//! **When it stops.** Offline is not a refusal: the next tick tries again. A 429 backs off on the
//! calendar's ladder (30 s doubling to 15 min), and so does a change PM couldn't send: it is tried
//! again each time the wait runs out, so less and less often while it keeps failing. A sign-in Google
//! no longer honours (`invalid_grant`, the Testing-mode 7-day sign-out) pauses that account and
//! changes nothing in PM; reconnecting resumes it. The People API being off shows the actionable
//! sentence.
//!
//! **What it never does.** It never deletes a person, never marks for sending the link a change came by
//! (only the person's other links, which have it to hear), and never puts a token, an address, a
//! contact value or a response body into an error or a log.

pub mod answers;
pub mod apply;
pub mod choices;
pub mod cursor;
pub mod from_file;
pub mod groups;
mod icloud_io;
pub mod label_undo;
pub mod matching;
pub mod outbound;
mod outbound_icloud;
pub mod pass;
pub mod pass_icloud;
pub mod pass_microsoft;
pub mod photos;
pub mod sending_stopped;
pub mod status;
pub mod stored_where;
pub mod wire;

#[cfg(test)]
mod both_sides_tests;
#[cfg(test)]
mod fake;
#[cfg(test)]
mod place_tests;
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

use chrono::{DateTime, SubsecRound, Utc};
use rusqlite::{params, Connection};
use tauri::{AppHandle, Manager};

use crate::calendar_fresh::backoff;
use crate::contacts_accounts::{self, Acct, AcctKey, SyncMode, SERVICE};
use crate::error::Result;
use crate::AppState;
use pass::{Ctl, End, Stop, Store, UndoOpen};
use status::Live;
use wire::PeopleWire;

/// How often an account is read while PM is open.
const CADENCE: Duration = Duration::from_secs(15 * 60);
/// How often the scheduler looks.
const TICK: Duration = Duration::from_secs(60);
/// When it first looks, and how soon again while no store is open.
const FIRST_LOOK: Duration = Duration::from_secs(5);
/// A change younger than this waits for the next tick: someone may still be typing.
const QUIET: chrono::Duration = chrono::Duration::seconds(15);
/// How long a delete waits for its Undo: the notice shows for 12 seconds (`UNDO_NOTICE_MS`).
const DELETE_UNDO: Duration = Duration::from_secs(15);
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
    /// When the last turn ended.
    ended: Option<DateTime<Utc>>,
    /// The last turn found the People API off, which asking again doesn't change.
    api_off: bool,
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

    /// What the screens say of the account between passes: a change in it is announced.
    fn says(&self) -> (Option<String>, bool, bool) {
        (self.error.clone(), self.offline, self.not_before.is_some())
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
                self.next_due = Some(after(crate::power_saving::between_looks(CADENCE)));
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

    fn undo_open(&self) -> UndoOpen {
        let state = self.app.state::<AppState>();
        // The shelf is let go of before the guard is taken: the commands hold them the other way round.
        let groups = state
            .label_undo
            .lock()
            .map(|shelf| shelf.held_groups(self.epoch, Instant::now(), DELETE_UNDO))
            .unwrap_or_default();
        let people = self
            .with(|c| outbound::trashed_lately(c, DELETE_UNDO.as_secs()))
            .unwrap_or_default();
        UndoOpen { people, groups }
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
/// a finished copy) and one with no mode are not read at all, so nothing is re-imported. Nor is one
/// whose Sync is Paused: no tick, People opening or Sync now reads it or sends for it.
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
            if contacts_accounts::paused_since_for(conn, acct.as_acct())?.is_some() {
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
    let end = pass::run_pass(store, wire, due.acct.as_acct(), &ctl).await;
    settle_turn(store, due, run, now, end)
}

/// [`run_turn`] for an Apple account: its password from the keychain, then its pass over its address
/// book. An account with no password (a restored or joined vault, or one the keychain lost) is signed
/// out like one Apple refused: it is paused until it is reconnected, and nothing in PM changes.
pub async fn run_turn_icloud<S: Store>(
    store: &S,
    due: &Due,
    run: &mut AccountRun,
    now: DateTime<Utc>,
    force_full: bool,
) -> End {
    let client = crate::icloud_accounts::client_for(&due.acct.email);
    run_turn_icloud_with(store, client, due, run, now, force_full).await
}

/// [`run_turn_icloud`] with the client the keychain gave (a scripted one in the tests).
async fn run_turn_icloud_with<S: Store, T: crate::dav::client::Transport>(
    store: &S,
    client: Result<Option<crate::dav::Client<T>>>,
    due: &Due,
    run: &mut AccountRun,
    now: DateTime<Utc>,
    force_full: bool,
) -> End {
    let ctl = Ctl {
        now,
        force_full: force_full || due.mode == SyncMode::Once,
        full_blocked: false,
        scope: None,
        held: run.held.clone(),
    };
    let end = match client {
        Ok(Some(client)) => pass_icloud::run_pass(store, &client, due.acct.as_acct(), &ctl).await,
        Ok(None) => stopped(Stop::SignedOut),
        Err(_) => stopped(Stop::Failed("PM couldn't read the app-specific password.")),
    };
    settle_turn(store, due, run, now, end)
}

/// [`run_turn`] for an Outlook account, which only reads: a sign-in that is missing or no longer honoured
/// pauses it until it is reconnected, and nothing in PM changes.
pub async fn run_turn_microsoft<S: Store, W: pass_microsoft::ReadWire>(
    store: &S,
    wire: &W,
    due: &Due,
    run: &mut AccountRun,
    now: DateTime<Utc>,
    force_full: bool,
) -> End {
    let ctl = Ctl {
        now,
        force_full: force_full || due.mode == SyncMode::Once,
        full_blocked: false,
        scope: None,
        held: run.held.clone(),
    };
    let end = pass_microsoft::run_pass(store, wire, due.acct.as_acct(), &ctl).await;
    settle_turn(store, due, run, now, end)
}

fn stopped(stop: Stop) -> End {
    End {
        report: pass::Report::default(),
        stop: Some(stop),
    }
}

/// Take a turn's outcome in: the runtime's ladder, and the provider signing the account out (which
/// pauses it: its row is marked, nothing in PM changes).
fn settle_turn<S: Store>(
    store: &S,
    due: &Due,
    run: &mut AccountRun,
    now: DateTime<Utc>,
    end: End,
) -> End {
    if matches!(end.stop, Some(Stop::SignedOut)) {
        let _ = store.with(|c| pause_account(c, due.acct.as_acct()));
    }
    run.record(&end, now);
    run.ended = Some(Utc::now().trunc_subsecs(3));
    run.api_off = matches!(end.stop, Some(Stop::ApiDisabled(_)));
    if let Some(line) = end_line(&end) {
        eprintln!("{line}");
    }
    // A server that said how long to wait is waited for at least that long.
    if let (Some(Stop::Busy), Some(wait)) = (&end.stop, end.report.wait) {
        let asked = now + chrono::Duration::from_std(wait).unwrap_or_default();
        if run.not_before.is_none_or(|t| t < asked) {
            run.not_before = Some(asked);
            run.next_due = Some(asked);
        }
    }
    // A pass that stops ends in a fixed sentence, and a change PM couldn't send gets one too: the
    // account says which, rather than only that it is waiting. Only a throttle has none.
    let company = match due.acct.provider.as_str() {
        crate::people::PROVIDER_ICLOUD => "iCloud",
        crate::people::PROVIDER_MICROSOFT => "Outlook",
        _ => "Google",
    };
    run.error = match &end.stop {
        Some(Stop::Failed(sentence)) => Some((*sentence).to_string()),
        Some(Stop::Busy) => None,
        None if end.report.send_failed > 0 => Some(match end.report.refused {
            Some(code) => {
                let not_taken = match end.report.refused_fields.join(", ") {
                    none if none.is_empty() => none,
                    fields => format!(" {company} didn't take: {fields}."),
                };
                format!(
                    "PM couldn't send all your changes to {company} ({company} error {code}).{not_taken}"
                )
            }
            None => format!("PM couldn't send all your changes to {company}."),
        }),
        _ => run.error.take(),
    };
    end
}

/// The log's line for a turn that stopped or left something unsent. Counts and fixed words.
fn end_line(end: &End) -> Option<String> {
    let (sent, failed) = (end.report.sent, end.report.send_failed);
    if end.stop.is_none() && failed == 0 {
        return None;
    }
    let stopped = end.stop.as_ref().map_or("no", Stop::log_words);
    Some(format!(
        "contacts: pass ended: {sent} sent, {failed} not sent, stopped: {stopped}"
    ))
}

/// Dev builds only: why a change wasn't sent when `PM_CONTACTS_WRITE_ALLOW` (`allow`) names nothing,
/// which makes both senders refuse every change. Without this the account would only say that the send
/// failed.
#[cfg(debug_assertions)]
fn dev_refusal(end: &End, allow: Option<String>) -> Option<&'static str> {
    let unset = allow.is_none_or(|v| v.trim().is_empty());
    (end.report.send_failed > 0 && unset).then_some(
        "This development build changes no contacts unless PM_CONTACTS_WRITE_ALLOW names a label, \
         so nothing was sent.",
    )
}

/// Whether a Copy once account's copy is whole: a full sync that ended without a stop and stored its
/// token. Only then is the sign-in let go; a copy that stopped early is tried again at the next tick.
/// Each provider releases its own sign-in ([`release_finished`]), and a finished copy of one that has no
/// release here must never reach another's, whatever address it shares.
fn copy_complete(acct: Acct<'_>, mode: SyncMode, end: &End) -> bool {
    matches!(
        acct.provider,
        crate::people::PROVIDER_GOOGLE
            | crate::people::PROVIDER_ICLOUD
            | crate::people::PROVIDER_MICROSOFT
    ) && mode == SyncMode::Once
        && end.stop.is_none()
        && end.report.full
}

/// Let go of a finished Copy once account's sign-in: Google's or Microsoft's token, or PM's copy of the
/// Apple password (unless Calendar uses it too). Each checks, under its own locks, that the account is still what the
/// copy ran for.
async fn release_finished(app: &AppHandle, acct: Acct<'_>, epoch: u64) {
    let _ = match acct.provider {
        crate::people::PROVIDER_ICLOUD => {
            crate::commands::release_finished_icloud_copy(app, acct.email, epoch).await
        }
        crate::people::PROVIDER_MICROSOFT => {
            crate::commands::release_finished_microsoft_copy(app, acct.email, epoch).await
        }
        _ => crate::commands::release_finished_copy(app, acct.email, epoch).await,
    };
}

/// Remember that the account's full sync finished, and how many contacts it could not take (and what
/// PM went on without, which the cursor knows and goes with a finished copy's row). Only for an
/// account that is still linked (Stop syncing or Forget while the pass ran leaves nothing behind).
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
            given_up: pass_icloud::given_up(conn, acct)?.unwrap_or_default(),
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

/// Whether an account's turn may be taken: never through a backoff (but by hand), and then on its
/// cadence, or ahead of it at a tick that `owes` something.
fn turn_is_due(
    run: &AccountRun,
    trigger: Trigger,
    now: DateTime<Utc>,
    owes: impl FnOnce() -> bool,
) -> bool {
    let ceiling = if trigger == Trigger::Manual {
        Trigger::Manual
    } else {
        Trigger::Poke
    };
    run.may_run(now, ceiling) && (run.may_run(now, trigger) || (trigger == Trigger::Tick && owes()))
}

/// Whether what waits for an account goes at this tick, ahead of its quarter hour: PM may send it, the
/// newest change is [`QUIET`] old, and, where the last turn found the People API off, something was
/// marked since that turn ended. The ladder is [`turn_is_due`]'s: once its wait has run out, what
/// couldn't be sent is tried again, and what a turn didn't get to (a delete whose Undo was still
/// offered) goes too, though neither is newer than that turn.
fn owes_now(
    conn: &Connection,
    acct: Acct,
    scope: Option<&str>,
    held: &[i64],
    run: &AccountRun,
    now: DateTime<Utc>,
) -> Result<bool> {
    if !outbound::has_work(conn, acct, scope, held)? {
        return Ok(false);
    }
    let newest = outbound::newest_mark(conn, acct, held)?;
    if newest.is_some_and(|mark| now - mark < QUIET) {
        return Ok(false);
    }
    let since_then = |mark| run.ended.is_none_or(|ended| mark > ended);
    Ok(!run.api_off || newest.is_some_and(since_then))
}

/// Whether the screens have something to re-read after a turn: something in PM changed, or what they
/// say of the account did (a pass that only failed).
fn announces(end: &End, said: &(Option<String>, bool, bool), run: &AccountRun) -> bool {
    end.report.changed || run.says() != *said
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
        let said = run.says();
        // The cheap, in-memory answers first: an account backing off waits (a manual read goes
        // through), and one that isn't due on its cadence is read only if it has changes to send.
        // Neither needs the keychain, which a tick would otherwise ask once a minute per account.
        // Off the cadence, only a tick goes on, and only for an account that may send.
        if !turn_is_due(&run, trigger, now, || may_send(&state, &due)) {
            continue;
        }
        let on_cadence = run.may_run(now, trigger);
        // What the keychain says the token may do, and who is waiting out a merge's Undo strip: read
        // before the turn, never under the guard (a keychain can wait on an unlock prompt).
        let token = contacts_accounts::stored_token_scope_for(due.acct.as_acct());
        let unread = token.is_none() && due.acct.provider == crate::people::PROVIDER_GOOGLE;
        let scope = token.flatten();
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
                let (acct, scope) = (due.acct.as_acct(), scope.as_deref());
                owes_now(&conn, acct, scope, &held, &run, now).unwrap_or(false)
            });
            if !owes {
                continue;
            }
        }
        // With no sign-in to read its permission from, nothing waiting is sent: say why.
        if unread
            && may_send(&state, &due)
            && state.conn().is_ok_and(|conn| {
                outbound::anything_waits(&conn, due.acct.as_acct(), &held).unwrap_or(false)
            })
        {
            eprintln!(
                "contacts: PM couldn't send a change: couldn't read the sign-in's permission"
            );
        }
        run.scope = scope;
        run.held = held;
        // Apple reads over CardDAV with its own client, and Outlook over Graph; Google's account has the
        // People API's wire.
        // After a pass that went well come the photos, before a Copy once account's sign-in goes.
        let acct = due.acct.as_acct();
        let end = if acct.provider == crate::people::PROVIDER_ICLOUD {
            let end = run_turn_icloud(&store, &due, &mut run, now, false).await;
            changed |= end.stop.is_none() && photos::round_icloud(&store, acct).await;
            end
        } else if acct.provider == crate::people::PROVIDER_MICROSOFT {
            let wire = pass_microsoft::GraphWire::new(acct.email);
            let end = run_turn_microsoft(&store, &wire, &due, &mut run, now, false).await;
            changed |= end.stop.is_none() && photos::round_microsoft(&store, acct).await;
            end
        } else {
            let Ok(wire) = crate::commands::contacts_wire(app, acct) else {
                continue;
            };
            let end = run_turn(&store, &wire, &due, &mut run, now, false).await;
            changed |= end.stop.is_none() && photos::round_google(&store, &wire, acct).await;
            end
        };
        #[cfg(debug_assertions)]
        if let Some(why) = dev_refusal(&end, std::env::var("PM_CONTACTS_WRITE_ALLOW").ok()) {
            run.error = Some(why.to_string());
        }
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
        // own account of that address. The release checks both under the locks.
        if copy_complete(due.acct.as_acct(), due.mode, &end) {
            release_finished(app, due.acct.as_acct(), epoch).await;
        }
        changed |= announces(&end, &said, &run);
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

/// Read what the person asked for now, and wait for the end of it: after a pass that is already running
/// (the tick's, or another account's), which would otherwise swallow the press. Gives up after five
/// minutes of waiting, and as soon as the vault it was asked in is no longer the one that is open.
pub async fn read_now(app: &AppHandle, only: Option<Acct<'_>>) {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    for _ in 0..150 {
        if run_accounts(app, only, Trigger::Manual).await.is_some() {
            return;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        if state.store_epoch() != epoch {
            return;
        }
    }
}

/// The first read of a freshly linked account: a full sync, the same pass every later one is. For
/// Keep in sync the sign-in stays; for Copy once [`run_accounts`] lets it go when the copy finishes, so
/// the links stay and the access doesn't. Copy again and switching to Keep in sync are links too, and
/// match everyone by Google's id with the normal merge, creating nobody twice. Runs in the background
/// so the link command returns at once; the People tab refreshes on `people://changed`.
pub fn start_first_sync(app: &AppHandle, email: &str) {
    start_first_sync_for(app, Acct::google(email));
}

/// [`start_first_sync`] for an account of any provider: another provider's link starts its own first
/// read the same way.
pub fn start_first_sync_for(app: &AppHandle, acct: Acct<'_>) {
    let app = app.clone();
    let acct = acct.key();
    tauri::async_runtime::spawn(async move {
        // A pass that is already running (the tick found the new row first) makes this wait its turn.
        for _ in 0..30 {
            if run_accounts(&app, Some(acct.as_acct()), Trigger::Manual)
                .await
                .is_some()
            {
                return;
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

/// Look 5 seconds from now, again every 5 seconds until a look could be made, then every tick.
async fn keep_looking<F: std::future::Future<Output = bool>>(mut look: impl FnMut() -> F) {
    let mut wait = FIRST_LOOK;
    loop {
        tokio::time::sleep(wait).await;
        if look().await {
            wait = TICK;
        }
    }
}

/// Spawn the scheduler: it reads every account that is due, first soon after PM starts and then on a
/// 60-second tick.
pub fn spawn_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(keep_looking(move || {
        let app = app.clone();
        async move { run_accounts(&app, None, Trigger::Tick).await.is_some() }
    }));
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
