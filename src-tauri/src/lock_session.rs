// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Wires the cooperative vault lock ([`crate::vault::lock`]) into the running app: a
//! heartbeat + cross-process watcher that keeps exactly one instance the *active writer*
//! of a shared vault, hands the baton over when another instance asks, and force-takes a
//! crashed owner (stale heartbeat). It emits `vault://` events so the UI can raise or lift
//! a curtain, and it ties writer-ownership to the open store: when this instance is not
//! the active writer, the store is closed, so a DB command can't race another profile's.
//!
//! Device vaults need none of this (a single profile, guarded by the single-instance
//! plugin), so the session simply stays disengaged for them.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::Result;
use crate::vault::{self, lock};
use crate::{AppState, IndexClaim, IndexHolder, VaultRuntime};

/// How often the watcher ticks (well under the stale threshold, fast enough for a
/// responsive hand-off). Cross-share filesystems give no reliable change notifications,
/// so we poll.
const TICK_INTERVAL_MS: u64 = 1500;

/// This instance's standing toward the shared vault it has engaged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LockMode {
    /// We hold the baton — the active writer (store open, heartbeat running).
    Active,
    /// Another live instance is active; we're curtained and have not asked to take over.
    Waiting,
    /// We've asked for the baton and are waiting for the holder to release.
    Requesting,
}

/// The lock coordination state for the engaged shared vault (if any).
#[derive(Default)]
pub struct LockSession {
    /// The shared vault folder being coordinated, or `None` for a device/locked vault.
    root: Option<PathBuf>,
    mode: Option<LockMode>,
    /// Our lockfile while Active, so the heartbeat can refresh it in place.
    lock: Option<lock::LockFile>,
    /// Profile label of the other instance, when we're curtained (for the UI).
    other_profile: Option<String>,
    last_heartbeat_ms: u64,
}

/// What the UI needs to draw the curtain: whether this instance is the active writer,
/// whether another live instance holds it, and whether that holder looks crashed.
#[derive(Debug, Clone, Serialize)]
pub struct VaultLockStatus {
    pub active: bool,
    pub contended: bool,
    pub stale: bool,
    pub other_profile: Option<String>,
}

/// Payload for `vault://curtain` — this instance has stepped back from being the writer.
#[derive(Clone, Serialize)]
struct CurtainEvent {
    /// "other-active" (found another writer on open) or "handed-off" (we released on request).
    reason: &'static str,
    other_profile: Option<String>,
}

/// A human label for the lockfile — the OS account, so the other profile is named in the UI.
fn os_profile() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "another profile".to_string())
}

/// Close the store (drop the connection + runtime) — used when this instance is not the
/// active writer, so any DB command fails cleanly rather than racing the other profile. Its mods
/// stop being served too: only the writer runs them.
fn close_store(app: &AppHandle, state: &AppState) {
    let _ = state.take_conn();
    let _ = state.clear_vault_runtime();
    crate::mods::ledger::on_store_closed(app);
}

/// Whether this instance writes the store it has open: a device vault (the session never engages,
/// `root` is `None`) or a shared vault whose baton it holds. A profile waiting behind another, or
/// asking for the baton, does not, and its store is closed anyway. The mods startup load and its
/// sweep run only when this holds (spec §1.3: a sweep reading "no rows" there would remove mods it
/// can't re-fetch).
fn holds_writer(engaged: bool, mode: Option<LockMode>) -> bool {
    !engaged || mode == Some(LockMode::Active)
}

/// [`holds_writer`], read now from the live session: the mods' auto-install asks it before every step
/// that writes, so a profile that stepped back mid-pass (or a poisoned lock) installs nothing.
pub fn this_instance_writes(state: &AppState) -> bool {
    state
        .lock_session
        .lock()
        .map(|session| holds_writer(session.root.is_some(), session.mode))
        .unwrap_or(false)
}

/// [`this_instance_writes`], asked of the lock file as well: whether nobody else has the shared vault
/// RIGHT NOW. The session alone can be up to a heartbeat behind the folder: a computer that slept
/// past the stale threshold wakes believing it holds a baton another profile has since taken. A save that overwrites a person's document
/// asks this last thing before it writes. A lock file that is missing or can't be read is a no: the
/// next heartbeat puts ours back, and the person can press Save again.
///
/// Safe under the DB guard: nothing holds the session's mutex while it waits for the database.
pub(crate) fn holds_the_vault_now(state: &AppState) -> bool {
    let root = match state.lock_session.lock() {
        Ok(session) if holds_writer(session.root.is_some(), session.mode) => session.root.clone(),
        _ => return false,
    };
    match root {
        None => true,
        Some(root) => matches!(
            lock::standing(&root, &state.instance_id),
            Ok(lock::Standing::Owned)
        ),
    }
}

/// Refuses when the vault at `root` is one this instance shares and somebody else has it now
/// ([`holds_the_vault_now`]). The session may be about another vault altogether (a restore being set up
/// while a shared one is still engaged), which says nothing of this one. Safe under the DB guard.
pub(crate) fn check_still_ours(state: &AppState, root: &Path) -> Result<()> {
    let about_this_one = state
        .lock_session
        .lock()
        .map(|session| session.root.as_deref() == Some(root))
        .unwrap_or(true);
    if about_this_one && !holds_the_vault_now(state) {
        return Err(crate::error::Error::Other(
            "Someone else has this shared vault right now, so nothing was changed. Try again once PM has \
             it back."
                .into(),
        ));
    }
    Ok(())
}

/// Engage `root` as the active writer, for a test in another module (the session's fields are this
/// module's own). Writes no lock file: the test writes the one it wants found.
#[cfg(test)]
pub(crate) fn engage_for_tests(state: &AppState, root: &Path) {
    let mut session = state.lock_session.lock().unwrap();
    session.root = Some(root.to_path_buf());
    session.mode = Some(LockMode::Active);
}

/// Once the lock is settled: if this instance came out of it as the writer with the store still
/// open, load its mods and sweep their folders; otherwise serve none. A store can close without
/// `close_store` (a detach whose next vault is locked takes the connection itself), so this is
/// what keeps the registry matching the store once `engage` returns.
fn after_settle(app: &AppHandle) {
    let state = app.state::<AppState>();
    let state = state.inner();
    crate::mods::ledger::after_settle(app, || {
        let writer = {
            let session = state.lock_session.lock().unwrap();
            holds_writer(session.root.is_some(), session.mode)
        };
        writer && state.is_unlocked()
    });
}

/// Reopen the store at the current (resolved) location with the cached key — used when we
/// (re)acquire the baton. A passphrase vault's key is cached after the first unlock, so
/// this is silent.
fn reopen_store(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let state = state.inner();
    let resolved = vault::resolve(app)?;
    let Some(meta) = vault::load_meta(&resolved.vault_root)? else {
        return Ok(());
    };
    if let Some((conn, master, report)) = vault::open_at_boot(&resolved, &meta)? {
        state.open_session(conn, VaultRuntime::build(&resolved, &meta, &master))?;
        state.note_meta_report(&report);
    }
    Ok(())
}

/// Bring the lock session into line with the current vault, after any open/migration. A
/// shareable vault with the store open engages the lock (acquire, force-take a crashed
/// owner, or step back behind a live one); anything else (device, or still locked)
/// disengages. Idempotent — re-calling while already active here is a no-op. Every open path
/// calls this once the store is open, so it is also where the writer's mods are loaded (a reload
/// keeps any mod that hasn't changed, frames and all).
pub fn engage(app: &AppHandle) -> Result<()> {
    // A settle that fails part-way can leave the new store open with the writer unproved, so stop
    // serving the previous store's mods rather than keep them running against this one.
    if let Err(e) = settle(app) {
        crate::mods::ledger::on_store_closed(app);
        return Err(e);
    }
    after_settle(app);
    Ok(())
}

fn settle(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let state = state.inner();
    let id = state.instance_id.clone();

    // A pointed root that stopped answering (access revoked, folder gone) can't be coordinated —
    // so tolerate a resolve/load failure instead of erroring, or a joiner's broken shared vault
    // would abort the boot/adopt/detach flows that call this. Close the store as well as releasing
    // the lock: if this instance were somehow still the active writer with the store open, dropping
    // the lock alone would let another profile acquire it while we kept writing (split-brain). A
    // closed store fails a DB command cleanly instead — but NEVER silently: record why, so the
    // "vault is locked" story every later command tells is replaced by the real one (denied /
    // gone), and emit `vault://fault` so the UI can raise its banner. The lockout incident was
    // exactly this branch swallowing an access-denied folder as a wordless lock.
    let close_and_disengage = |e: &crate::error::Error| {
        close_store(app, state);
        disengage(app);
        let fault = crate::error::VaultFault::from_error("reach the shared vault", e);
        eprintln!(
            "vault: shared vault unreachable, store closed: {}",
            fault.message
        );
        state.set_vault_fault(Some(fault.clone()));
        let _ = app.emit("vault://fault", fault);
    };
    let resolved = match vault::resolve(app) {
        Ok(resolved) => resolved,
        Err(e) => {
            close_and_disengage(&e);
            return Ok(());
        }
    };
    let meta = match vault::load_meta(&resolved.vault_root) {
        Ok(meta) => meta,
        Err(e) => {
            close_and_disengage(&e);
            return Ok(());
        }
    };
    let is_shareable = matches!(
        meta.as_ref().map(|m| m.key_mode),
        Some(vault::KeyMode::Passphrase)
    );

    // Only a shareable vault with the store actually open needs writer coordination.
    if !is_shareable || !state.is_unlocked() {
        disengage(app);
        return Ok(());
    }

    let root = resolved.vault_root.clone();
    {
        let session = state.lock_session.lock().unwrap();
        if session.root.as_deref() == Some(root.as_path()) && session.mode == Some(LockMode::Active)
        {
            return Ok(()); // already the active writer here
        }
    }
    // Moving to a different vault than we held — release the old lock first.
    release_held(state, &id);

    match lock::standing(&root, &id)? {
        lock::Standing::Free | lock::Standing::Owned => {
            let lock = lock::acquire(&root, &id, &os_profile())?;
            // Clear any leftover baton request/ack from a prior session (e.g. a requester that
            // crashed): otherwise a stale request would make our very first watcher tick hand the
            // baton off to nobody. A fresh Active writer starts clean — as force_take already does.
            lock::clear_baton_files(&root)?;
            set_active(state, root, lock);
        }
        lock::Standing::HeldByStale(_) => {
            // The owner crashed; at open time we take over (its unsaved work, if any, is
            // already lost — the user-facing warned force-take is for the live-then-stale case).
            let lock = lock::force_take(&root, &id, &os_profile())?;
            set_active(state, root, lock);
        }
        lock::Standing::HeldByLive(holder) => {
            close_store(app, state);
            {
                let mut session = state.lock_session.lock().unwrap();
                session.root = Some(root);
                session.mode = Some(LockMode::Waiting);
                session.lock = None;
                session.other_profile = Some(holder.profile.clone());
            }
            let _ = app.emit(
                "vault://curtain",
                CurtainEvent {
                    reason: "other-active",
                    other_profile: Some(holder.profile),
                },
            );
        }
    }
    Ok(())
}

/// Release any lock we hold and clear the session (a vault became device-only, or closed).
pub fn disengage(app: &AppHandle) {
    let state = app.state::<AppState>();
    let state = state.inner();
    let id = state.instance_id.clone();
    release_held(state, &id);
    let mut session = state.lock_session.lock().unwrap();
    *session = LockSession::default();
}

/// Release the lockfile if the session currently holds one (helper for re-engage/disengage).
fn release_held(state: &AppState, id: &str) {
    let root = {
        let session = state.lock_session.lock().unwrap();
        match (session.root.clone(), session.mode) {
            (Some(root), Some(LockMode::Active)) => Some(root),
            _ => None,
        }
    };
    if let Some(root) = root {
        let _ = lock::release(&root, id);
    }
}

fn set_active(state: &AppState, root: PathBuf, lock: lock::LockFile) {
    let mut session = state.lock_session.lock().unwrap();
    session.root = Some(root);
    session.mode = Some(LockMode::Active);
    session.last_heartbeat_ms = lock.heartbeat_ms;
    session.lock = Some(lock);
    session.other_profile = None;
}

/// The lock status for the UI (see [`VaultLockStatus`]). A device/disengaged vault reports
/// itself active and uncontended — there is no second writer to coordinate with.
pub fn status(app: &AppHandle) -> VaultLockStatus {
    let state = app.state::<AppState>();
    let state = state.inner();
    let id = state.instance_id.clone();
    let (root, mode, other) = {
        let session = state.lock_session.lock().unwrap();
        (
            session.root.clone(),
            session.mode,
            session.other_profile.clone(),
        )
    };
    let Some(root) = root else {
        return VaultLockStatus {
            active: true,
            contended: false,
            stale: false,
            other_profile: None,
        };
    };
    if mode == Some(LockMode::Active) {
        return VaultLockStatus {
            active: true,
            contended: false,
            stale: false,
            other_profile: None,
        };
    }
    // Curtained: report whether the holder is live or looks crashed (offer force-take).
    let stale = matches!(
        lock::standing(&root, &id),
        Ok(lock::Standing::HeldByStale(_))
    );
    VaultLockStatus {
        active: false,
        contended: true,
        stale,
        other_profile: other,
    }
}

/// User chose "Continue here" on the curtain: ask the live holder to hand over (the
/// watcher completes the take-over once it releases). If the holder already vanished, take
/// it now.
pub fn continue_here(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let state = state.inner();
    let id = state.instance_id.clone();
    let root = {
        let session = state.lock_session.lock().unwrap();
        match session.root.clone() {
            Some(root) if session.mode != Some(LockMode::Active) => root,
            _ => return Ok(()), // already active, or no shared vault
        }
    };
    match lock::standing(&root, &id)? {
        lock::Standing::HeldByLive(_) => {
            lock::request_baton(&root, &id)?;
            let mut session = state.lock_session.lock().unwrap();
            session.mode = Some(LockMode::Requesting);
        }
        _ => take_over(app, &root, &id)?,
    }
    Ok(())
}

/// Force-take a crashed owner's lock (the UI shows the "may not have saved" warning first).
pub fn force_take(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let state = state.inner();
    let id = state.instance_id.clone();
    let root = {
        let session = state.lock_session.lock().unwrap();
        match session.root.clone() {
            Some(root) => root,
            None => return Ok(()),
        }
    };
    take_over(app, &root, &id)
}

/// Acquire the lock for this instance, reopen the store, and lift the curtain.
fn take_over(app: &AppHandle, root: &Path, id: &str) -> Result<()> {
    let lock = lock::force_take(root, id, &os_profile())?;
    let state = app.state::<AppState>();
    let state = state.inner();
    reopen_store(app)?;
    set_active(state, root.to_path_buf(), lock);
    after_settle(app);
    let _ = app.emit("vault://acquired", ());
    Ok(())
}

/// How many CONSECUTIVE access-denied ticks the watcher tolerates before raising a
/// vault fault (~4.5s at the 1.5s tick) — enough to ride out AV scan flapping, short
/// enough that a mid-session ACL break is announced while the open handles still work.
const WATCHER_DENIED_FAULT_TICKS: u32 = 3;

/// Pure threshold rule for the watcher's denied-tick counter, split out so the
/// "mid-session revoke gets announced, transient noise doesn't" policy unit-tests.
fn watcher_fault_due(consecutive_denied: u32) -> bool {
    consecutive_denied >= WATCHER_DENIED_FAULT_TICKS
}

/// Spawn the heartbeat + hand-off watcher. Runs for the life of the app; it is a no-op
/// each tick unless a shared vault is engaged.
///
/// The watcher is also the earliest detector of a MID-SESSION access loss: its lock-file
/// reads/writes open fresh handles every tick, so a broken folder ACL fails here minutes
/// or hours before the user's next boot. Persistent denials raise the vault fault (and
/// `vault://fault`) instead of only spamming stderr — the session keeps running on its
/// open handles; the user just finally learns saving/coordination is degraded.
pub fn spawn_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut denied_ticks: u32 = 0;
        loop {
            tokio::time::sleep(Duration::from_millis(TICK_INTERVAL_MS)).await;
            match tick(&app) {
                Ok(()) => denied_ticks = 0,
                Err(e) => {
                    eprintln!("vault: lock watcher tick failed: {e}");
                    denied_ticks = if e.is_denied() { denied_ticks + 1 } else { 0 };
                    if watcher_fault_due(denied_ticks) {
                        let state = app.state::<AppState>();
                        let state = state.inner();
                        // First writer wins: engage/boot may already carry a richer story.
                        if state.vault_fault().is_none() {
                            let fault = crate::error::VaultFault::from_error(
                                "keep the shared vault's writer lock fresh",
                                &e,
                            );
                            state.set_vault_fault(Some(fault.clone()));
                            let _ = app.emit("vault://fault", fault);
                        }
                    }
                }
            }
        }
    });
}

/// What a single [`tick`] decides to do from its cheap observations, before any disk effect.
/// Splitting the decision out of `tick` lets the hand-off / heartbeat / take-over policy — the
/// split-brain guard (B1-1) — be unit-tested without a running app. Only the fields relevant to
/// `mode` are consulted (see [`next_action`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TickAction {
    /// Active + another instance asked for the baton → close the store, release + ack, curtain.
    HandOff,
    /// Active + the heartbeat interval elapsed → refresh our lockfile in place.
    RefreshHeartbeat,
    /// Requesting + the holder is gone → take over and lift the curtain.
    TakeOver,
    /// Nothing to do this tick.
    Idle,
}

/// Pure tick policy. `foreign_request` / `heartbeat_due` are the two things an Active writer
/// observes (a filed baton request, and whether its heartbeat is due); `holder_live` is what a
/// Requesting instance observes (does the current holder still look alive). Each is consulted
/// only in its owning mode, so the dummy `false`s the caller passes for the irrelevant ones
/// cannot change the result. A foreign request outranks a due heartbeat — we finish and hand
/// over rather than refresh a lock we're about to release. The heartbeat's *refresh outcome*
/// (kept writing vs. force-taken out from under us) is decided inline in `tick`, since it is
/// only known after `refresh` touches disk.
fn next_action(
    mode: LockMode,
    foreign_request: bool,
    heartbeat_due: bool,
    holder_live: bool,
) -> TickAction {
    match mode {
        LockMode::Active if foreign_request => TickAction::HandOff,
        LockMode::Active if heartbeat_due => TickAction::RefreshHeartbeat,
        LockMode::Active => TickAction::Idle,
        LockMode::Requesting if holder_live => TickAction::Idle,
        LockMode::Requesting => TickAction::TakeOver,
        LockMode::Waiting => TickAction::Idle,
    }
}

/// What an Active writer's tick came to, for [`tick`] to tell the window.
#[derive(Debug)]
enum WriterTick {
    /// Still the writer.
    Kept,
    /// The vault went to `requester`, who asked for it. `released` is whether its lock file could be
    /// given up. When it couldn't, it goes stale by itself, since nothing refreshes it any more.
    HandedOff {
        requester: String,
        released: Result<()>,
    },
    /// Another profile (`to`) had taken it while this one slept.
    Lost { to: String },
}

/// Take the index for a hand-off, so that no key change can start between here and the lock file being
/// given up. `None`: not now, the request stays filed and the next tick asks again.
///
/// Not while the vault is being changed: its files are part in one key and part in the next, and the
/// other account would open it with the old one. Not after a change that stopped half-way either, until
/// PM restarts and puts the vault back. Nor for the moment a save or a check has the index. A Rebuild is
/// no reason to keep the vault: it is cut off, as it always was, and resumed by whoever opens it next.
fn clear_to_hand_off(state: &AppState) -> Option<Option<IndexClaim<'_>>> {
    match state.claim_index(IndexHolder::HandOff) {
        Ok(claim) => Some(Some(claim)),
        Err(IndexHolder::Rebuild) => Some(None),
        Err(_) => None,
    }
}

/// [`tick`] for the Active writer, all but telling the window. `close` closes the store. Takes no app
/// handle, so the hand-off is tested over a real folder.
fn tick_as_writer(state: &AppState, root: &Path, id: &str, close: &dyn Fn()) -> Result<WriterTick> {
    // The two Active observations, gathered in the original order (request first). A request only counts
    // if it's foreign AND still fresh — a leftover request from a crashed requester must not curtain the
    // only live writer (see request_is_fresh).
    let requester = lock::read_request(root)?
        .filter(|r| r.requester_instance != id && lock::request_is_fresh(r, lock::now_ms()))
        .map(|r| r.requester_instance);
    // One that can't be answered now is as good as none: the heartbeat goes on, or the other side would
    // take this PM for a crashed one and help itself to the vault.
    let answer = requester.zip(clear_to_hand_off(state));
    let heartbeat_due = {
        let session = state.lock_session.lock().unwrap();
        lock::now_ms().saturating_sub(session.last_heartbeat_ms)
            >= lock::HEARTBEAT_INTERVAL_SECS * 1000
    };
    match next_action(LockMode::Active, answer.is_some(), heartbeat_due, false) {
        TickAction::HandOff => {
            let Some((requester, _claim)) = answer else {
                return Ok(WriterTick::Kept);
            };
            // Finish here, and only then let go: closing waits for whatever is using the store, and the
            // other side opens the vault the moment the lock file is gone.
            close();
            {
                let mut session = state.lock_session.lock().unwrap();
                session.mode = Some(LockMode::Waiting);
                session.lock = None;
            }
            let released = lock::release(root, id).and_then(|()| lock::ack_baton(root, id));
            Ok(WriterTick::HandedOff {
                requester,
                released,
            })
        }
        TickAction::RefreshHeartbeat => {
            // Keep the heartbeat fresh — but re-verify ownership first. If another
            // profile force-took this vault while we were suspended past the stale
            // threshold (B1-1), `refresh` reports lost ownership instead of clobbering
            // the new owner's lockfile; we then step back exactly like a hand-off
            // (close the store, curtain, go Waiting) rather than running as a second
            // Active writer.
            let mut session = state.lock_session.lock().unwrap();
            let outcome = match session.lock.as_mut() {
                Some(lock) => Some(lock::refresh(root, lock)?),
                None => None,
            };
            match outcome {
                Some(lock::RefreshOutcome::Refreshed) => {
                    if let Some(hb) = session.lock.as_ref().map(|l| l.heartbeat_ms) {
                        session.last_heartbeat_ms = hb;
                    }
                }
                Some(lock::RefreshOutcome::LostOwnership(new_owner)) => {
                    drop(session);
                    close();
                    let mut session = state.lock_session.lock().unwrap();
                    session.mode = Some(LockMode::Waiting);
                    session.lock = None;
                    session.other_profile = Some(new_owner.profile.clone());
                    return Ok(WriterTick::Lost {
                        to: new_owner.profile,
                    });
                }
                None => {}
            }
            Ok(WriterTick::Kept)
        }
        // next_action never yields TakeOver for Active (and Idle is a no-op).
        TickAction::TakeOver | TickAction::Idle => Ok(WriterTick::Kept),
    }
}

/// File our request again before it goes stale, while the holder is alive and hasn't answered. It may be
/// in the middle of a key change, which can take longer than a request counts for. Only our own: one
/// that is gone, or that somebody else has filed over it, is left alone.
fn keep_asking(root: &Path, id: &str, now_ms: u64) -> Result<()> {
    let Some(request) = lock::read_request(root)? else {
        return Ok(());
    };
    let age_ms = now_ms.saturating_sub(request.requested_at_ms);
    if request.requester_instance == id && age_ms >= lock::REQUEST_TTL_SECS * 1000 / 2 {
        lock::request_baton(root, id)?;
    }
    Ok(())
}

/// One watcher tick: refresh our heartbeat and hand the baton over if asked (when Active),
/// or take it once the holder releases (when Requesting). Gathers the observations, lets the
/// pure [`next_action`] pick the move, then applies its effect.
fn tick(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let state = state.inner();
    let id = state.instance_id.clone();
    let (root, mode) = {
        let session = state.lock_session.lock().unwrap();
        (session.root.clone(), session.mode)
    };
    let (Some(root), Some(mode)) = (root, mode) else {
        return Ok(());
    };

    match mode {
        LockMode::Active => {
            let (reason, other_profile, released) =
                match tick_as_writer(state, &root, &id, &|| close_store(app, state))? {
                    WriterTick::Kept => return Ok(()),
                    WriterTick::HandedOff {
                        requester,
                        released,
                    } => ("handed-off", requester, released),
                    // Reuse the "other-active" curtain: from the user's side this is the same
                    // situation as finding another writer active on open.
                    WriterTick::Lost { to } => ("other-active", to, Ok(())),
                };
            let _ = app.emit(
                "vault://curtain",
                CurtainEvent {
                    reason,
                    other_profile: Some(other_profile),
                },
            );
            released?;
        }
        LockMode::Requesting => {
            // The holder released (or crashed) → take over and lift the curtain.
            let holder_live = matches!(lock::standing(&root, &id)?, lock::Standing::HeldByLive(_));
            if next_action(mode, false, false, holder_live) == TickAction::TakeOver {
                take_over(app, &root, &id)?;
            } else {
                keep_asking(&root, &id, lock::now_ms())?;
            }
        }
        LockMode::Waiting => {} // curtained, user hasn't chosen to continue here
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The mods startup load and sweep run only for the writer: a device vault, or a shared one
    /// whose baton this instance holds. Never for a profile curtained behind another.
    #[test]
    fn only_the_writer_loads_and_sweeps_mods() {
        assert!(
            holds_writer(false, None),
            "a device vault never engages and is its own writer"
        );
        assert!(holds_writer(true, Some(LockMode::Active)));
        assert!(!holds_writer(true, Some(LockMode::Waiting)));
        assert!(!holds_writer(true, Some(LockMode::Requesting)));
        assert!(!holds_writer(true, None));
    }

    /// The live read the mods' auto-install asks before every write: a device vault and an Active
    /// baton write; a profile waiting behind another, asking for the baton, or with a poisoned lock
    /// does not.
    #[test]
    fn this_instance_writes_reads_the_live_session() {
        use crate::sidecar::{SidecarManager, SidecarPaths};
        let dir = tempfile::tempdir().unwrap();
        let sidecar = SidecarManager::new(SidecarPaths {
            source_dir: dir.path().join("sidecar"),
            venv_dir: dir.path().join("venv"),
        });
        let state = AppState::new(None, None, sidecar, None, None);
        assert!(this_instance_writes(&state), "a device vault never engages");
        let set = |root: Option<&str>, mode: Option<LockMode>| {
            let mut s = state.lock_session.lock().unwrap();
            s.root = root.map(PathBuf::from);
            s.mode = mode;
        };
        set(Some("/shared"), Some(LockMode::Active));
        assert!(this_instance_writes(&state));
        for mode in [Some(LockMode::Waiting), Some(LockMode::Requesting), None] {
            set(Some("/shared"), mode);
            assert!(!this_instance_writes(&state), "{mode:?} is a guest");
        }
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = state.lock_session.lock().unwrap();
            panic!("poison");
        }));
        assert!(
            !this_instance_writes(&state),
            "a lock that can't be read installs nothing"
        );
    }

    /// A shared vault this instance is the writer of, with a store open.
    fn writer() -> (tempfile::TempDir, AppState, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let (root, _) = state.rules_io().unwrap();
        let ours = lock::acquire(&root, &state.instance_id, "Me").unwrap();
        set_active(&state, root.clone(), ours);
        (dir, state, root)
    }

    /// The writer's tick, closing the store as the app does. Says whether the lock file was still ours
    /// when it closed.
    fn writer_tick(state: &AppState, root: &Path) -> (WriterTick, Option<bool>) {
        let held_at_close = std::cell::Cell::new(None);
        let id = state.instance_id.clone();
        let done = tick_as_writer(state, root, &id, &|| {
            let standing = lock::standing(root, &id).unwrap();
            held_at_close.set(Some(standing == lock::Standing::Owned));
            let _ = state.take_conn();
        })
        .unwrap();
        (done, held_at_close.get())
    }

    /// Asked for while the vault is changing key, it is kept: the other account would open it under a key
    /// half its files have left. The request is answered as soon as that is over.
    #[test]
    fn a_vault_changing_key_is_handed_over_only_afterwards() {
        for holder in [IndexHolder::VaultChange, IndexHolder::Saving] {
            let (_dir, state, root) = writer();
            lock::request_baton(&root, "other").unwrap();
            let change = state.claim_index(holder).unwrap();
            // A heartbeat is due as well, and is not skipped for the request that can't be answered.
            let long_ago = lock::now_ms() - (lock::STALE_AFTER_SECS + 5) * 1000;
            {
                let mut session = state.lock_session.lock().unwrap();
                session.last_heartbeat_ms = long_ago;
            }
            let mut file = lock::read_lock(&root).unwrap().unwrap();
            file.heartbeat_ms = long_ago;
            std::fs::write(root.join("vault.lock"), serde_json::to_vec(&file).unwrap()).unwrap();
            assert!(matches!(
                lock::standing(&root, "other").unwrap(),
                lock::Standing::HeldByStale(_)
            ));

            let (done, closed) = writer_tick(&state, &root);
            assert!(matches!(done, WriterTick::Kept), "{holder:?}: {done:?}");
            assert!(closed.is_none() && state.is_unlocked());
            assert!(lock::read_ack(&root).unwrap().is_none(), "not answered");
            assert!(
                matches!(
                    lock::standing(&root, "other").unwrap(),
                    lock::Standing::HeldByLive(_)
                ),
                "to the other side this PM is alive, so it goes on waiting"
            );

            drop(change);
            let (done, closed) = writer_tick(&state, &root);
            let WriterTick::HandedOff {
                requester,
                released,
            } = done
            else {
                panic!("the request was forgotten: {done:?}");
            };
            assert_eq!(requester, "other");
            released.unwrap();
            assert_eq!(closed, Some(true), "closed first, and only then let go of");
            assert_eq!(
                lock::standing(&root, "other").unwrap(),
                lock::Standing::Free
            );
            assert!(lock::read_ack(&root).unwrap().is_some());
            assert!(state.index_holder().is_none(), "and the index let go of");
        }
    }

    /// The next launch puts a half-changed vault back as it was. Until then nobody else gets it, and this
    /// PM goes on saying that it is there.
    #[test]
    fn a_vault_left_half_changed_is_not_handed_over() {
        let (_dir, state, root) = writer();
        lock::request_baton(&root, "other").unwrap();
        state
            .claim_index(IndexHolder::VaultChange)
            .unwrap()
            .keep_until_restart();
        for _ in 0..3 {
            let (done, closed) = writer_tick(&state, &root);
            assert!(matches!(done, WriterTick::Kept), "{done:?}");
            assert!(closed.is_none());
        }
        assert!(matches!(
            lock::standing(&root, "other").unwrap(),
            lock::Standing::HeldByLive(_)
        ));
    }

    /// A Rebuild can take an hour. It never kept the vault from somebody who asked, and still doesn't.
    #[test]
    fn a_rebuild_does_not_keep_the_vault() {
        let (_dir, state, root) = writer();
        lock::request_baton(&root, "other").unwrap();
        let _rebuild = state.claim_index(IndexHolder::Rebuild).unwrap();
        let (done, _) = writer_tick(&state, &root);
        assert!(matches!(done, WriterTick::HandedOff { .. }), "{done:?}");
    }

    /// A request counts for 20 seconds and a key change can take longer, so whoever is waiting files it
    /// again. Never over somebody else's, and never one that has been cleared.
    #[test]
    fn a_waiting_request_never_goes_stale_while_its_maker_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let later = |secs: u64| lock::now_ms() + secs * 1000;
        keep_asking(root, "me", later(60)).unwrap();
        assert!(lock::read_request(root).unwrap().is_none(), "none to renew");

        let filed = |requester: &str, secs_ago: u64| {
            let request = lock::BatonRequest {
                requester_instance: requester.into(),
                requested_at_ms: lock::now_ms() - secs_ago * 1000,
            };
            let json = serde_json::to_vec(&request).unwrap();
            std::fs::write(root.join("vault.baton-request"), json).unwrap();
            request
        };
        let young = filed("me", 2);
        keep_asking(root, "me", lock::now_ms()).unwrap();
        assert_eq!(lock::read_request(root).unwrap(), Some(young));

        filed("me", 15);
        keep_asking(root, "me", lock::now_ms()).unwrap();
        let renewed = lock::read_request(root).unwrap().unwrap();
        assert!(lock::request_is_fresh(&renewed, later(15)));

        let theirs = filed("somebody", 15);
        keep_asking(root, "me", lock::now_ms()).unwrap();
        assert_eq!(lock::read_request(root).unwrap(), Some(theirs));
    }

    #[test]
    fn active_hands_off_when_another_instance_requests() {
        // A foreign request wins even when the heartbeat is also due — we release rather than
        // refresh a lock we're about to hand over.
        assert_eq!(
            next_action(LockMode::Active, true, false, false),
            TickAction::HandOff
        );
        assert_eq!(
            next_action(LockMode::Active, true, true, true),
            TickAction::HandOff
        );
    }

    #[test]
    fn active_refreshes_only_when_due_and_unrequested() {
        assert_eq!(
            next_action(LockMode::Active, false, true, false),
            TickAction::RefreshHeartbeat
        );
        assert_eq!(
            next_action(LockMode::Active, false, false, false),
            TickAction::Idle
        );
    }

    #[test]
    fn requesting_takes_over_once_the_holder_is_gone() {
        assert_eq!(
            next_action(LockMode::Requesting, false, false, true),
            TickAction::Idle
        );
        assert_eq!(
            next_action(LockMode::Requesting, false, false, false),
            TickAction::TakeOver
        );
    }

    #[test]
    fn waiting_is_always_idle() {
        // Curtained and passive: nothing this instance observes moves it until the user acts.
        assert_eq!(
            next_action(LockMode::Waiting, true, true, true),
            TickAction::Idle
        );
    }

    #[test]
    fn watcher_fault_waits_out_transient_denials() {
        // One or two denied ticks are AV/indexer flapping; the third in a row is a broken
        // folder ACL worth announcing. (The caller resets the counter on any success or
        // non-denied error, so only a consecutive run reaches 3.)
        assert!(!watcher_fault_due(0));
        assert!(!watcher_fault_due(1));
        assert!(!watcher_fault_due(2));
        assert!(watcher_fault_due(3));
        assert!(watcher_fault_due(4));
    }
}
