// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Wires the cooperative vault lock ([`crate::vault::lock`]) into the running app: a
//! heartbeat + cross-process watcher that keeps exactly one instance the *active writer*
//! of a shared vault, hands the baton over when another instance asks, and force-takes a
//! crashed owner (stale heartbeat). It emits `vault://` events so the UI can raise or lift
//! a curtain, and it ties writer-ownership to the open store: when this instance is not
//! the active writer, the store is closed, so a DB command can't race another profile's.
//!
//! **The lock comes first.** Opening a store is writing to it (a newer build's migrations, and all that
//! puts its files in order), so every way to open a vault that others can open goes through
//! [`open_here`], which looks at the lock and takes it before the store is touched.
//!
//! Device vaults need none of this (a single profile, guarded by the single-instance
//! plugin), so the session simply stays disengaged for them.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{mpsc, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::{Error, Result, VaultFault, VaultFaultCode};
use crate::vault::{self, lock};
use crate::{paths, AppState, IndexClaim, IndexHolder, VaultRuntime};

/// How often the watcher ticks (well under the stale threshold, fast enough for a
/// responsive hand-off). Cross-share filesystems give no reliable change notifications,
/// so we poll.
const TICK_INTERVAL_MS: u64 = 1500;

/// How often the lock file is refreshed beside something that can take long ([`while_beating`]).
const BEAT_EVERY: Duration = if cfg!(test) {
    Duration::from_millis(30)
} else {
    Duration::from_secs(lock::HEARTBEAT_INTERVAL_SECS)
};

/// This instance's standing toward the shared vault it has engaged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LockMode {
    /// We hold the baton — the active writer (store open, heartbeat running).
    Active,
    /// Found on opening: a lock that looks like a crashed PM's. A few seconds of watching will show, and
    /// then we take it by ourselves, or wait like anybody else.
    Checking,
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
    /// While Active: the requests the others have filed.
    requests: lock::RequestWatch,
    /// While Active: which PM is asking that is too old to open the vault. It may renew its request for as long
    /// as it waits, and the person is told once.
    turned_away: Option<String>,
    /// While Requesting: what we asked for.
    asked: Option<Asked>,
    /// Why the last try to get the vault came to nothing, for the curtain to say.
    problem: Option<String>,
}

/// A request of ours.
#[derive(Debug, Clone)]
struct Asked {
    /// Who had the vault then.
    holder: String,
    profile: String,
    /// When it was last filed.
    at: Instant,
}

impl LockSession {
    /// Whether this is (still) about the vault at `root`, in `mode`. Between a look at the session and
    /// what follows from it, PM may have gone on to another vault: whoever writes to the session asks
    /// this first, under its lock.
    fn is(&self, root: &Path, mode: LockMode) -> bool {
        self.mode == Some(mode) && self.root.as_deref() == Some(root)
    }

    /// Whether this is about the vault at `root` and it is somebody else's.
    fn waits_for(&self, root: &Path) -> bool {
        self.mode != Some(LockMode::Active) && self.root.as_deref() == Some(root)
    }

    /// Curtained, with nothing asked for.
    fn wait(&mut self, problem: Option<String>) {
        self.mode = Some(LockMode::Waiting);
        self.lock = None;
        self.asked = None;
        self.problem = problem;
    }
}

/// The session, for a moment. Never held while waiting for the database. Nothing leaves it half-written, so
/// a poisoned one is as good as any.
fn session(state: &AppState) -> MutexGuard<'_, LockSession> {
    state
        .lock_session
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// What the UI needs to draw the curtain: whether this instance is the active writer,
/// whether another live instance holds it, and whether that holder looks crashed.
#[derive(Debug, Clone, Serialize)]
pub struct VaultLockStatus {
    pub active: bool,
    /// Somebody has it. Not so when a take-over here failed, or when whoever we handed it to has gone.
    pub contended: bool,
    pub stale: bool,
    /// The holder is part-way through changing the vault's key, so it can't be taken over at all until
    /// PM has finished, or been opened again, in that account.
    pub half_changed: bool,
    /// PM is finding out whether the holder is still there, and opens the vault by itself if not.
    pub checking: bool,
    /// We have asked for the vault and are waiting for it.
    pub requesting: bool,
    /// PM can't look who has it ([`Self::problem`] says why).
    pub unseen: bool,
    /// Why the last try to get it came to nothing.
    pub problem: Option<String>,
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
pub(crate) fn os_profile() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "another profile".to_string())
}

/// Which run of the PM on this data folder last took a lock ([`lock::Me::last_run`]).
pub(crate) const LAST_RUN_FILENAME: &str = "vault-last-run";

/// Who this PM is to the others that share the vault.
pub(crate) fn me(state: &AppState, data_dir: &Path) -> lock::Me {
    lock::Me {
        instance_id: state.instance_id.clone(),
        profile: os_profile(),
        last_run: Some(data_dir.join(LAST_RUN_FILENAME)),
    }
}

/// Close the store (drop the connection + runtime) — used when this instance is not the
/// active writer, so any DB command fails cleanly rather than racing the other profile. Its mods
/// stop being served too: only the writer runs them.
fn close_store(app: &AppHandle, state: &AppState) {
    let _ = state.take_conn();
    let _ = state.clear_vault_runtime();
    crate::mods::ledger::on_store_closed(app);
}

/// Close the store for "Close PM's data", and let a shared vault go to whoever asks for it next.
pub(crate) fn close_and_let_go(app: &AppHandle) {
    let state = app.state::<AppState>();
    close_store(app, &state);
    let_go(&state);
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
    if !about_this_one || holds_the_vault_now(state) {
        return Ok(());
    }
    // Is it somebody's, or can PM only not tell? The next heartbeat puts a lock file that has gone back.
    let unsure = this_instance_writes(state)
        && match lock::standing(root, &state.instance_id) {
            Ok(lock::Standing::HeldByLive(lock) | lock::Standing::HeldByStale(lock)) => {
                lock.unreadable.is_some()
            }
            _ => true,
        };
    if unsure {
        return Err(Error::Other(
            "PM can't tell right now whether this shared vault is still its own to change (the file that \
             says so is missing or can't be read), so nothing was changed. Try again in a few seconds."
                .into(),
        ));
    }
    Err(not_ours())
}

fn not_ours() -> Error {
    Error::Other(
        "Someone else has taken this shared vault, so nothing was changed. Try again once PM has it back."
            .into(),
    )
}

/// Say in the lock file of the shared vault at `root` that it is part-way through a change of its key,
/// or whole again ([`lock::LockFile::half_changed`]). Nothing to say for a vault nobody else can open.
/// Refused, with nothing written, when somebody else has the lock now. Safe under the DB guard.
pub(crate) fn say_half_changed(state: &AppState, root: &Path, half_changed: bool) -> Result<()> {
    let mut session = state
        .lock_session
        .lock()
        .map_err(|_| Error::Other("lock session poisoned".into()))?;
    if session.root.as_deref() != Some(root) {
        return Ok(());
    }
    let Some(ours) = session.lock.as_mut() else {
        return Ok(());
    };
    let before = ours.half_changed;
    ours.half_changed = half_changed;
    let said = match lock::refresh(root, ours) {
        Ok(lock::RefreshOutcome::Refreshed) => Ok(()),
        Ok(lock::RefreshOutcome::LostOwnership(_)) => Err(not_ours()),
        Err(e) => Err(e),
    };
    // That it is whole again is true whether or not it could be written, and the next heartbeat says it.
    if said.is_err() && half_changed {
        ours.half_changed = before;
    }
    said
}

/// Whether the vault at `root` has a lock file of this instance's to say that in. One that has none is
/// nobody else's to open.
pub(crate) fn has_a_lock(state: &AppState, root: &Path) -> bool {
    state
        .lock_session
        .lock()
        .is_ok_and(|session| session.root.as_deref() == Some(root) && session.lock.is_some())
}

/// Engage `root` as the active writer, for a test in another module (the session's fields are this
/// module's own). Writes no lock file: the test writes the one it wants found.
#[cfg(test)]
pub(crate) fn engage_for_tests(state: &AppState, root: &Path) {
    let mut session = state.lock_session.lock().unwrap();
    session.root = Some(root.to_path_buf());
    session.mode = Some(LockMode::Active);
}

/// The same with a lock file, as the app takes it, for a test in another module.
#[cfg(test)]
pub(crate) fn take_the_lock_for_tests(state: &AppState, root: &Path) {
    let ours = lock::acquire(root, &state.instance_id, "Me").unwrap();
    set_active(state, root.to_path_buf(), ours);
}

/// The computer slept, or the share was gone from here: the last heartbeat anybody saw was `secs` ago.
#[cfg(test)]
pub(crate) fn sleep_for_tests(state: &AppState, secs: u64) {
    let mut session = session(state);
    let ours = session.lock.as_mut().unwrap();
    ours.heartbeat_ms -= secs * 1000;
    session.last_heartbeat_ms = 0;
}

/// The writer's tick, closing the store as the app does. Whether it found that it isn't the writer.
#[cfg(test)]
pub(crate) fn finds_it_lost_for_tests(state: &AppState, root: &Path) -> bool {
    let close = || drop(state.take_conn());
    let done = tick_as_writer(state, root, &state.instance_id, &close, &|| ()).unwrap();
    matches!(done, WriterTick::Lost { .. })
}

/// Another account asks for the vault, and the writer's tick answers it. Whether whoever held the vault had
/// let go of it when the store was closed, or `None` if it wasn't handed over.
#[cfg(test)]
pub(crate) fn hands_over_for_tests(state: &AppState, root: &Path) -> Option<bool> {
    lock::request_baton(root, "other").unwrap();
    let let_go = std::cell::Cell::new(None);
    let close = || {
        let_go.set(Some(!state.vault_is_held()));
        let _ = state.take_conn();
        let _ = state.clear_vault_runtime();
    };
    let done = tick_as_writer(state, root, &state.instance_id, &close, &|| ()).unwrap();
    let_go
        .get()
        .filter(|_| matches!(done, WriterTick::HandedOff { released: Ok(()) }))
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
    if state.is_unlocked() {
        crate::tray::on_store_opened(app);
    }
}

/// What opening a store came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Store {
    Open,
    /// The vault is there, and this profile has no key for it, or one that isn't its key any more: the
    /// account that had it meanwhile changed the passphrase. Only the person can open it.
    Locked,
}

/// What opening a vault here came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Opened {
    /// PM has it, with the store open.
    Here,
    /// See [`Store::Locked`]. Nobody has the vault until the person has typed the passphrase.
    Locked,
    /// Somebody else has it, so nothing was opened here.
    Theirs(lock::LockFile),
}

/// Open the vault at `root` here, under the claim every switch of vaults needs: `open` opens its store and
/// puts it in place ([`AppState::open_session`]). If others can open that vault too, its lock is looked at
/// and taken before that. When it is somebody else's nothing here changes, and the caller, once this profile
/// is about that vault, waits with [`stand_behind`]. What the lock means for the rest of PM is settled by
/// [`engage`], which comes after.
pub(crate) fn open_here(
    app: &AppHandle,
    root: &Path,
    meta: &vault::VaultMeta,
    open: &dyn Fn() -> Result<Store>,
) -> Result<Opened> {
    if meta.key_mode != vault::KeyMode::Passphrase {
        return Ok(match open()? {
            Store::Open => Opened::Here,
            Store::Locked => Opened::Locked,
        });
    }
    // It has its own story, and its own way out.
    lock::refuse_half_changed(root)?;
    let state = app.state::<AppState>();
    let state = state.inner();
    let me = me(state, &paths::data_dir(app)?);
    open_under_the_lock(state, root, &me, open, &|| {
        // The one that was open before stays open when this one can't be.
        if state.active_vault_place().is_some_and(|(_, at)| at == root) {
            close_store(app, state);
        }
    })
}

/// [`open_here`] with the key this profile keeps, waiting behind whoever has the vault. Without a key there is
/// nothing to wait for yet: the passphrase comes first, or anybody could have the vault handed to them.
pub(crate) fn open_with_kept_key(
    app: &AppHandle,
    resolved: &vault::ResolvedVault,
    meta: &vault::VaultMeta,
) -> Result<Opened> {
    let shared = meta.key_mode == vault::KeyMode::Passphrase;
    if shared && vault::current_db_key(meta)?.is_none() {
        return Ok(Opened::Locked);
    }
    let opened = open_here(app, &resolved.vault_root, meta, &|| {
        open_store(app, resolved, meta)
    })?;
    if let Opened::Theirs(holder) = &opened {
        stand_behind(app, &resolved.vault_root, holder);
    }
    Ok(opened)
}

/// Open the store with the key this profile keeps. A passphrase vault's key is kept after the first unlock,
/// so this is silent, unless the passphrase was changed.
fn open_store(
    app: &AppHandle,
    resolved: &vault::ResolvedVault,
    meta: &vault::VaultMeta,
) -> Result<Store> {
    let state = app.state::<AppState>();
    let Some((conn, master, report)) = vault::open_at_boot(resolved, meta)? else {
        return Ok(Store::Locked);
    };
    state.open_session(conn, VaultRuntime::build(resolved, meta, &master))?;
    state.note_meta_report(&report);
    Ok(Store::Open)
}

/// Look at the lock of the vault at `root` and take it, if nobody has it: ours, or who has it. Of several
/// who try at once one gets it, and the others then find that.
fn look_and_take(
    root: &Path,
    me: &lock::Me,
) -> Result<std::result::Result<lock::LockFile, lock::LockFile>> {
    for _ in 0..5 {
        let gone = match lock::standing_for(root, me)? {
            lock::Standing::HeldByLive(holder) => return Ok(Err(holder)),
            lock::Standing::HeldByStale(gone) => Some(gone),
            lock::Standing::Free => None,
            // Written by this run already, for a move to here.
            lock::Standing::Owned => lock::read_lock_patiently(root)?,
        };
        if let Some(ours) = lock::take(root, me, gone.as_ref())? {
            return Ok(Ok(ours));
        }
    }
    Err(Error::Other(
        "PM couldn't tell who has this shared vault. Try again in a few seconds.".into(),
    ))
}

/// [`open_here`] for a vault others can open. `close` closes its store again. Takes no app handle, so it is
/// tested over a real folder.
fn open_under_the_lock(
    state: &AppState,
    root: &Path,
    me: &lock::Me,
    open: &dyn Fn() -> Result<Store>,
    close: &dyn Fn(),
) -> Result<Opened> {
    let is_ours = || lock::is_still_with(root, &me.instance_id);
    if session(state).is(root, LockMode::Active) && is_ours()? {
        // The ticks keep it so: only the store was closed.
        return Ok(match open()? {
            Store::Open => Opened::Here,
            Store::Locked => Opened::Locked,
        });
    }
    let mut ours = match look_and_take(root, me)? {
        Ok(ours) => ours,
        Err(holder) => return Ok(Opened::Theirs(holder)),
    };
    // Opening can take a while (a migration, a big store on a slow share), and so can closing.
    let (done, _) = while_beating(root, Some(&mut ours), || {
        // Where the lock file couldn't be linked into place, two can have written theirs. The one whose
        // is there now has it.
        if !is_ours()? {
            return Ok(None);
        }
        let done = open().and_then(|store| Ok(is_ours()?.then_some(store)));
        if !matches!(done, Ok(Some(_))) {
            // Closed first, and only then let go of, as in a hand-off.
            close();
        }
        done
    });
    match done {
        Ok(Some(Store::Open)) => {
            // Whatever the session was about: its store has made room for this one.
            go_over(state, root, ours);
            Ok(Opened::Here)
        }
        Ok(Some(Store::Locked)) => {
            lock::release(root, &me.instance_id)?;
            Ok(Opened::Locked)
        }
        Ok(None) => match lock::read_lock_patiently(root)? {
            Some(theirs) if theirs.instance_id != me.instance_id => Ok(Opened::Theirs(theirs)),
            _ => {
                lock::release(root, &me.instance_id)?;
                Err(Error::Other(
                    "PM in another account opened this shared vault at the same moment. Try again."
                        .into(),
                ))
            }
        },
        Err(e) => {
            let _ = lock::release(root, &me.instance_id);
            Err(e)
        }
    }
}

/// Wait behind `holder`, who has the vault at `root` that this profile uses: no store is open meanwhile,
/// and the page draws the curtain.
pub(crate) fn stand_behind(app: &AppHandle, root: &Path, holder: &lock::LockFile) {
    let state = app.state::<AppState>();
    let state = state.inner();
    close_store(app, state);
    release_held(state, &state.instance_id);
    {
        let mut session = session(state);
        session.wait(None);
        if lock::still_finding_out(root, &state.instance_id) {
            session.mode = Some(LockMode::Checking);
        }
        session.root = Some(root.to_path_buf());
        session.other_profile = holder.account();
    }
    // Why the store was closed before is no longer why it is.
    state.set_vault_fault(None);
    let _ = app.emit(
        "vault://curtain",
        CurtainEvent {
            reason: "other-active",
            other_profile: holder.account(),
        },
    );
}

/// The session goes from the vault it was about, whose lock it gives up, to the one at `root`, with the
/// lock taken there.
pub(crate) fn go_over(state: &AppState, root: &Path, lock: lock::LockFile) {
    // Not when it is this very vault's: that would be the lock just taken.
    let elsewhere = session(state).root.as_deref() != Some(root);
    if elsewhere {
        release_held(state, &state.instance_id);
    }
    set_active(state, root.to_path_buf(), lock);
}

/// Bring the lock session into line with the current vault, after any open/migration. A
/// shareable vault with the store open engages the lock, if opening it hasn't already
/// ([`open_here`]); anything else (device, or still locked) disengages. Idempotent —
/// re-calling while already active here is a no-op. Every open path calls this once the
/// store is open, so it is also where the writer's mods are loaded (a reload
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

    // A half-changed vault's lock is what keeps everybody else out of it until the next launch puts it
    // back, so nothing here may give it up, whatever the vault looks like by now.
    if state.index_holder() == Some(IndexHolder::VaultChangeFailed) {
        return Ok(());
    }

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
    let settings = paths::data_dir(app)
        .and_then(|data_dir| settings_to_settle(&data_dir, &resolved, state.is_unlocked()));
    let meta = match settings {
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

    let root = resolved.vault_root.clone();
    // Only a shareable vault with the store actually open needs writer coordination.
    if !is_shareable || !state.is_unlocked() {
        settle_closed(state, &root, is_shareable);
        return Ok(());
    }

    if session(state).is(&root, LockMode::Active) {
        return Ok(()); // already the active writer here
    }
    // Its store is open already, by a way that had nobody to ask: it was made shareable where it is, or
    // put back from a backup.
    let close = || close_store(app, state);
    let opened = paths::data_dir(app).and_then(|data_dir| {
        let me = me(state, &data_dir);
        open_under_the_lock(state, &root, &me, &|| Ok(Store::Open), &close)
    });
    match opened {
        Ok(Opened::Theirs(holder)) => stand_behind(app, &root, &holder),
        Ok(_) => {}
        // No store stays open without a lock.
        Err(e) => close_and_disengage(&e),
    }
    Ok(())
}

/// The settings of the vault that [`settle`] is about. Behind a pointer, none while the store is open is a vault
/// that has gone from under it, with its drive for one. It isn't one that nobody shares: that would give up its
/// lock and leave the store open. What a launch would say is the error.
fn settings_to_settle(
    data_dir: &Path,
    resolved: &vault::ResolvedVault,
    is_open: bool,
) -> Result<Option<vault::VaultMeta>> {
    let meta = vault::load_meta(&resolved.vault_root)?;
    if meta.is_none() && is_open && vault::pointer::load(data_dir)?.is_some() {
        return vault::settings_to_open(resolved, data_dir, true)
            .map(Some)
            .map_err(Error::Vault);
    }
    Ok(meta)
}

/// [`settle`] for a vault with no store open, or that nobody shares: nothing to coordinate, so let go. But
/// behind the curtain of this very vault the store is closed because of that. A key change can finish just
/// before its vault is handed over, and settle the lock just after: the curtain stays where it is.
fn settle_closed(state: &AppState, root: &Path, is_shareable: bool) {
    let curtained = {
        let session = session(state);
        session.waits_for(root) && session.mode.is_some()
    };
    if !(is_shareable && curtained) {
        let_go(state);
    }
}

/// Release any lock we hold and clear the session (a vault became device-only, or closed).
pub fn disengage(app: &AppHandle) {
    let_go(app.state::<AppState>().inner());
}

fn let_go(state: &AppState) {
    release_held(state, &state.instance_id);
    *session(state) = LockSession::default();
}

/// Give up what the session has in the shared folder: our lock, or our request (helper for
/// re-engage/disengage). The session first, so that no heartbeat puts the lock file back.
fn release_held(state: &AppState, id: &str) {
    let (root, mode) = {
        let mut session = session(state);
        session.lock = None;
        session.asked = None;
        (session.root.clone(), session.mode.take())
    };
    let Some(root) = root else {
        return;
    };
    let _ = match mode {
        Some(LockMode::Active) => lock::release(&root, id),
        _ => lock::withdraw_request(&root, id),
    };
}

/// How long PM takes to leave a shared vault when it closes. The event loop has ended by then, so a window
/// that is still there looks hung: `mods::suspend::quit` puts them away first.
const LEAVE_WITHIN: Duration = Duration::from_secs(2);

/// PM is closing: whoever shares the vault needn't wait to find out. On a thread of its own, and only waited
/// for so long: a share that has gone can keep a file operation for ever, and quitting must not hang on it.
pub fn on_exit(app: &AppHandle) {
    let (left, has_left) = mpsc::channel();
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(state) = app.try_state::<AppState>() {
            let until = Instant::now() + LEAVE_WITHIN;
            leave(state.inner(), until);
            let_a_stopped_backup_finish(state.inner(), until);
        }
        let _ = left.send(());
    });
    // What it can't do by `LEAVE_WITHIN` it doesn't do, so this is for a file operation that hangs.
    let _ = has_left.recv_timeout(LEAVE_WITHIN + Duration::from_millis(500));
}

/// [`on_exit`]'s work, given up at `until`. Our request goes, or nobody would be there to take what it asks
/// for, and so does our lock, once the store is closed, which waits for what is working on the vault as a
/// hand-off does. Not while the vault is being changed, nor over something that isn't done by then: the lock
/// goes stale by itself, as it does after a crash.
///
/// The store of a vault nobody waits for is closed too, if nothing uses it this moment: what follows is the
/// end of the process, and something that began on the store meanwhile would be cut off in the middle.
fn leave(state: &AppState, until: Instant) {
    let wait = || {
        let more = Instant::now() < until;
        if more {
            std::thread::sleep(Duration::from_millis(20));
        }
        more
    };
    let id = &state.instance_id;
    if session(state).mode != Some(LockMode::Active) {
        release_held(state, id);
        state.close_if_idle();
        return;
    }
    // Kept until the end, so that nothing new starts on the vault.
    let _claim = loop {
        match state.claim_index(IndexHolder::HandOff) {
            Ok(claim) => break Some(claim),
            // Cut off, and resumed by whoever opens the vault next.
            Err(IndexHolder::Rebuild) => break None,
            Err(IndexHolder::VaultChange | IndexHolder::VaultChangeFailed) => return,
            Err(_) if wait() => {}
            Err(_) => return,
        }
    };
    while state.vault_is_held() || !state.close_if_idle() {
        if !wait() {
            return;
        }
    }
    release_held(state, id);
}

/// A backup, an export or a restore was told to stop when PM began to exit ([`AppState::backup_cancel`]).
/// Until `until` it gets the moment it takes to remove what it was writing, which for a file the person chose
/// a place for nobody else would do. So it is for the copy of a backup in the person's own folder. Not for one
/// that is being sent or fetched: that can't always be stopped, and what it leaves in PM's own folder goes at
/// the next launch.
fn let_a_stopped_backup_finish(state: &AppState, until: Instant) {
    use crate::backup::BackupPhase::{Download, Upload};
    let on_its_way = || {
        let run = state.backup_state.lock();
        run.is_ok_and(|run| match run.phase {
            Some(Upload) => !run.into_folder,
            phase => phase == Some(Download),
        })
    };
    while state.backup_busy.load(Ordering::SeqCst) && !on_its_way() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn set_active(state: &AppState, root: PathBuf, lock: lock::LockFile) {
    *session(state) = LockSession {
        root: Some(root),
        mode: Some(LockMode::Active),
        // Due at once. Of two who took the vault at the same moment, where that can happen
        // ([`lock::take`]), one then finds out within a tick.
        last_heartbeat_ms: 0,
        requests: lock::RequestWatch::from_a_clean_folder(lock::now_ms()),
        lock: Some(lock),
        ..LockSession::default()
    };
}

/// The lock status for the UI (see [`VaultLockStatus`]). A device/disengaged vault reports
/// itself active and uncontended — there is no second writer to coordinate with.
pub fn status(app: &AppHandle) -> VaultLockStatus {
    status_of(app.state::<AppState>().inner())
}

fn status_of(state: &AppState) -> VaultLockStatus {
    let (root, mode, other_profile, problem) = {
        let session = session(state);
        (
            session.root.clone(),
            session.mode,
            session.other_profile.clone(),
            session.problem.clone(),
        )
    };
    let root = root.filter(|_| mode != Some(LockMode::Active));
    let Some(root) = root else {
        return VaultLockStatus {
            active: true,
            contended: false,
            stale: false,
            half_changed: false,
            checking: false,
            requesting: false,
            unseen: false,
            problem: None,
            other_profile: None,
        };
    };
    // Curtained: report whether the holder is live or looks crashed (offer force-take).
    let (holder, stale, trouble) = match lock::standing(&root, &state.instance_id) {
        Ok(lock::Standing::HeldByLive(holder)) => (Some(holder), false, None),
        Ok(lock::Standing::HeldByStale(holder)) => (Some(holder), true, None),
        Ok(_) => (None, false, None),
        Err(e) => (None, false, Some(e.to_string())),
    };
    VaultLockStatus {
        active: false,
        contended: holder.is_some(),
        stale,
        half_changed: holder.as_ref().is_some_and(|holder| holder.half_changed),
        checking: mode == Some(LockMode::Checking),
        requesting: mode == Some(LockMode::Requesting),
        unseen: trouble.is_some(),
        // That PM can't look now matters more than why it couldn't take the vault before.
        problem: trouble.or(problem),
        other_profile: match &holder {
            Some(holder) => holder.account(),
            None => other_profile,
        },
    }
}

/// The vault this PM is curtained behind, if it is.
fn curtained_root(state: &AppState) -> Option<PathBuf> {
    let session = session(state);
    let curtained = session.mode != Some(LockMode::Active);
    session.root.clone().filter(|_| curtained)
}

/// User chose "Continue here" on the curtain: ask the live holder to hand over (the
/// watcher completes the take-over once it releases). If the holder already vanished, take
/// it now.
pub fn continue_here(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let state = state.inner();
    let Some(root) = curtained_root(state) else {
        return Ok(()); // already active, or no shared vault
    };
    // A second look when somebody else got it first: then it is them to ask.
    for _ in 0..2 {
        match lock::standing(&root, &state.instance_id) {
            Ok(lock::Standing::HeldByLive(holder)) => return ask(state, &root, &holder),
            Ok(_) => {}
            Err(e) => {
                settle_failure(app, &root, &e);
                return Ok(());
            }
        }
        if take_over_or_say(app, &root)? != Took::Nothing {
            break;
        }
    }
    Ok(())
}

/// The vault this PM waits for can't be opened, or not even be looked at (it was moved, made private or
/// damaged, or its drive has gone). The curtain has nothing to offer then: the page shows what is wrong, with
/// the ways out a launch has for it (try again, repair, or a vault of one's own).
fn settle_failure(app: &AppHandle, root: &Path, e: &Error) {
    if give_up(app.state::<AppState>().inner(), root, e) {
        // The curtain is over, and the page looks at what there is.
        let _ = app.emit("vault://acquired", ());
    }
}

/// [`settle_failure`], all but telling the window. Whether this PM was still waiting for that vault.
fn give_up(state: &AppState, root: &Path, e: &Error) -> bool {
    if !session(state).waits_for(root) {
        return false;
    }
    let_go(state);
    state.set_vault_fault(Some(crate::error::VaultFault::from_error(
        "open the shared vault",
        e,
    )));
    true
}

/// File our request with `holder`, and wait for the answer.
fn ask(state: &AppState, root: &Path, holder: &lock::LockFile) -> Result<()> {
    lock::request_baton(root, &state.instance_id)?;
    let mut session = session(state);
    if !session.waits_for(root) {
        let _ = lock::withdraw_request(root, &state.instance_id);
    } else {
        session.wait(None);
        session.mode = Some(LockMode::Requesting);
        session.other_profile = holder.account();
        session.asked = Some(Asked {
            holder: holder.instance_id.clone(),
            profile: holder.profile.clone(),
            at: Instant::now(),
        });
    }
    Ok(())
}

/// User chose not to wait any longer: the vault stays where it is.
pub fn stop_waiting(state: &AppState) {
    if let Some(root) = curtained_root(state) {
        step_back(state, &root, None);
    }
}

/// Back to waiting, with the button, and why if there is something to say. Our request goes with it, or
/// the vault would be handed to a PM that isn't waiting for it.
fn step_back(state: &AppState, root: &Path, problem: Option<String>) {
    {
        let mut session = session(state);
        if !session.waits_for(root) {
            return;
        }
        session.wait(problem);
    }
    let _ = lock::withdraw_request(root, &state.instance_id);
}

/// Force-take a crashed owner's lock (the UI shows the "may not have saved" warning first).
pub fn force_take(app: &AppHandle) -> Result<()> {
    match curtained_root(app.state::<AppState>().inner()) {
        Some(root) => take_over_or_say(app, &root).map(drop),
        None => Ok(()),
    }
}

/// [`take_over`]. When PM's own work is in the way it goes on waiting as before, and the curtain says why. When
/// the vault can't be opened it is nobody's again, or still somebody else's, and nothing is tried by itself:
/// that would keep the others out and wipe what they ask for.
fn take_over_or_say(app: &AppHandle, root: &Path) -> Result<Took> {
    let state = app.state::<AppState>();
    let state = state.inner();
    let claim = paths::data_dir(app)
        .and_then(|data_dir| vault::migrate::claim_vault_switch(state, &data_dir))
        .inspect_err(|e| {
            let why = format!("PM couldn't take the vault over here. {e}");
            step_back(state, root, Some(why));
        })?;
    let took = take_over(app, root);
    drop(claim);
    match &took {
        Ok(Took::Nothing) => {}
        Ok(_) => {
            after_settle(app);
            // Said for a vault that stayed locked too: the curtain is over either way, and the page asks
            // for the passphrase when it finds the store closed.
            let _ = app.emit("vault://acquired", ());
        }
        Err(e) => settle_failure(app, root, e),
    }
    // What went wrong with the vault is on the page now, and needn't be said by the button as well.
    Ok(took.unwrap_or(Took::Failed))
}

/// Acquire the lock for this instance and reopen the store, under a claim.
///
/// Whatever still works on this vault's files from before the curtain finishes first: the account that
/// had it meanwhile may have changed its key.
fn take_over(app: &AppHandle, root: &Path) -> Result<Took> {
    let state = app.state::<AppState>();
    let state = state.inner();
    let resolved = vault::resolve(app)?;
    let meta = vault::load_meta(&resolved.vault_root)?;
    let Some(meta) = meta.filter(|_| resolved.vault_root == root) else {
        return Err(no_vault_any_more(root));
    };
    take(state, root, &|| {
        open_here(app, root, &meta, &|| open_store(app, &resolved, &meta))
    })
}

/// As a launch says it, so that the page has the same words and ways out for it.
fn no_vault_any_more(root: &Path) -> Error {
    Error::Vault(VaultFault {
        code: VaultFaultCode::NoVault,
        op: "open the shared vault".into(),
        path: Some(root.display().to_string()),
        message: "There is no vault in the shared folder any more. It may have been moved or made private."
            .into(),
    })
}

/// What a take-over came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Took {
    /// This PM is the writer, with the store open.
    Writer,
    /// The passphrase was changed meanwhile. The vault is nobody's until somebody types it, which is where
    /// a launch without a key stands too.
    Locked,
    /// There was nothing to take: somebody else got it first, or this PM has it already, or has gone on to
    /// another vault.
    Nothing,
    /// See [`settle_failure`].
    Failed,
}

/// [`take_over`]'s work. `open` is [`open_here`] for the vault at `root`. Takes no app handle, so it is
/// tested over a real folder.
fn take(state: &AppState, root: &Path, open: &dyn Fn() -> Result<Opened>) -> Result<Took> {
    if !session(state).waits_for(root) {
        return Ok(Took::Nothing);
    }
    Ok(match open()? {
        Opened::Here => Took::Writer,
        Opened::Locked => {
            *session(state) = LockSession::default();
            Took::Locked
        }
        Opened::Theirs(holder) => {
            let mut session = session(state);
            if session.waits_for(root) {
                session.other_profile = holder.account();
            }
            Took::Nothing
        }
    })
}

/// Do `work`, which can take long, with the lock file at `root` kept fresh beside it: a holder that goes
/// quiet looks like a crashed one, and is helped out of the vault. Also says who has taken it all the same.
/// Nothing is kept fresh when there is no lock of `ours`.
pub(crate) fn while_beating<T>(
    root: &Path,
    ours: Option<&mut lock::LockFile>,
    work: impl FnOnce() -> T,
) -> (T, Option<lock::LockFile>) {
    let Some(ours) = ours else {
        return (work(), None);
    };
    let (working, is_working) = mpsc::channel::<()>();
    std::thread::scope(|threads| {
        let beat = threads.spawn(move || loop {
            match lock::refresh(root, ours) {
                Ok(lock::RefreshOutcome::Refreshed) => {}
                Ok(lock::RefreshOutcome::LostOwnership(theirs)) => return Some(theirs),
                Err(e) => eprintln!("vault: the lock file couldn't be refreshed: {e}"),
            }
            // Ends as soon as the work does, a panic's end included.
            if is_working.recv_timeout(BEAT_EVERY) != Err(mpsc::RecvTimeoutError::Timeout) {
                return None;
            }
        });
        let done = work();
        drop(working);
        (done, beat.join().unwrap_or(None))
    })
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
///
/// A tick runs on the blocking pool: it reads and writes files, and a hand-off closes the store, which
/// waits for whatever is using it.
pub fn spawn_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut denied_ticks: u32 = 0;
        loop {
            tokio::time::sleep(Duration::from_millis(TICK_INTERVAL_MS)).await;
            let ticking = app.clone();
            let ticked = tauri::async_runtime::spawn_blocking(move || tick(&ticking)).await;
            match ticked.unwrap_or_else(|e| Err(Error::Other(e.to_string()))) {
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
    /// Requesting (or Checking) + the holder is gone → take over and lift the curtain.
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
        LockMode::Requesting | LockMode::Checking if holder_live => TickAction::Idle,
        LockMode::Requesting | LockMode::Checking => TickAction::TakeOver,
        LockMode::Waiting => TickAction::Idle,
    }
}

/// What an Active writer's tick came to, for [`tick`] to tell the window.
#[derive(Debug)]
enum WriterTick {
    /// Still the writer.
    Kept,
    /// The vault went to whoever asked for it, which a request doesn't say. `released` is whether its lock
    /// file could be given up. When it couldn't, it goes stale by itself, since nothing refreshes it any
    /// more.
    HandedOff { released: Result<()> },
    /// Another profile (`to`) had taken it while this one slept.
    Lost { to: Option<String> },
}

/// Take the index for a hand-off, so that no key change can start between here and the lock file being
/// given up. `None`: not now, the request stays filed and the next tick asks again.
///
/// Not while the vault is being changed: its files are part in one key and part in the next, and the
/// other account would open it with the old one. Not after a change that stopped half-way either, until
/// PM restarts and puts the vault back. Nor for the moment a save or a check has the index. A Rebuild is
/// no reason to keep the vault: it is cut off, as it always was, and resumed by whoever opens it next.
pub(crate) fn clear_to_hand_off(state: &AppState) -> Option<Option<IndexClaim<'_>>> {
    match state.claim_index(IndexHolder::HandOff) {
        Ok(claim) => Some(Some(claim)),
        Err(IndexHolder::Rebuild) => Some(None),
        Err(_) => None,
    }
}

/// Whether the store that is open, if any, is the vault at `root`. A command that opens another vault
/// settles the lock last, so for a moment the session still speaks of the old one, and what happens to that
/// is no reason to close the new one's store.
fn has_open(state: &AppState, root: &Path) -> bool {
    state
        .active_vault_place()
        .is_none_or(|(_, open)| open == root)
}

/// What the person in front of the writer is told when a PM asks that is too old to open the vault. That one
/// says nothing: builds up to 3.235.1 show "Waiting for the other profile to hand over" for ever, and say
/// that they need an update only when they are closed and opened again.
const TOO_OLD_TO_HAVE_IT: &str =
    "PM in another account asked for this shared vault, but it is an older version that can't open it any \
     more, so the vault stays here. Close PM in that account and update it.";

/// [`tick`] for the Active writer, all but telling the window. `close` closes the store, and `turned_away`
/// says [`TOO_OLD_TO_HAVE_IT`], once for as long as the same PM asks. Takes no app handle, so the hand-off is
/// tested over a real folder.
fn tick_as_writer(
    state: &AppState,
    root: &Path,
    id: &str,
    close: &dyn Fn(),
    turned_away: &dyn Fn(),
) -> Result<WriterTick> {
    // The two Active observations, gathered in the original order (request first). A request only counts
    // if it's foreign AND still fresh — a leftover request from a crashed requester must not curtain the
    // only live writer (see RequestWatch).
    //
    // One that can't be read is as good as none for this tick, and is reported after the heartbeat: without
    // that the others would take this PM for a crashed one.
    let (asked, unread) = match lock::read_request(root) {
        Ok(asked) => (asked.filter(|r| r.requester_instance != id), None),
        Err(e) => (None, Some(e)),
    };
    let (request, in_vain) = match asked {
        Some(asked) if !asked.can_open_it() => (None, Some(asked)),
        asked => (asked, None),
    };
    let kept = |unread: Option<Error>| unread.map_or(Ok(WriterTick::Kept), Err);
    if unread.is_none() {
        let who = in_vain.map(|request| request.requester_instance);
        let mut session = session(state);
        if session.is(root, LockMode::Active) && session.turned_away != who {
            let somebody = who.is_some();
            session.turned_away = who;
            drop(session);
            if somebody {
                turned_away();
            }
        }
    }
    let (counts, heartbeat_due) = {
        let mut session = session(state);
        if !session.is(root, LockMode::Active) {
            return Ok(WriterTick::Kept);
        }
        let now_ms = lock::now_ms();
        // Nor does it count as gone: the same one, read again, isn't a new one.
        let counts = unread.is_none()
            && session
                .requests
                .counts(request.as_ref(), now_ms, Instant::now());
        // Either way: a clock that was put back would otherwise stop the heartbeats for as long.
        let since = now_ms.abs_diff(session.last_heartbeat_ms);
        (counts, since >= lock::HEARTBEAT_INTERVAL_SECS * 1000)
    };
    // One that can't be answered now is as good as none: the heartbeat goes on, or the other side would
    // take this PM for a crashed one and help itself to the vault.
    let answer = request
        .filter(|_| counts)
        .and_then(|_| clear_to_hand_off(state))
        // Asked with the claim, which every switch to another vault needs.
        .filter(|_| has_open(state, root));
    match next_action(LockMode::Active, answer.is_some(), heartbeat_due, false) {
        TickAction::HandOff => {
            let Some(claim) = answer else {
                return Ok(WriterTick::Kept);
            };
            let mut ours = session(state).lock.clone();
            let ((), taken) = while_beating(root, ours.as_mut(), || {
                // A note or a chat turn gets the moment it needs. An import can take minutes and gives
                // way: its next step finds the store closed and that file is reported as not added.
                // Somebody is sitting in front of the other account.
                if let Some(claim) = &claim {
                    let _ = claim.wait_for_holds();
                }
                // Finish here, and only then let go: closing waits for whatever is using the store, and
                // the other side opens the vault the moment the lock file is gone.
                close();
            });
            step_aside(state, root, None);
            if let Some(theirs) = taken {
                step_aside(state, root, Some(&theirs));
                return Ok(WriterTick::Lost {
                    to: theirs.account(),
                });
            }
            let released = lock::release(root, id).and_then(|()| lock::ack_baton(root, id));
            Ok(WriterTick::HandedOff { released })
        }
        TickAction::RefreshHeartbeat => {
            // Keep the heartbeat fresh — but re-verify ownership first. If another
            // profile force-took this vault while we were suspended past the stale
            // threshold (B1-1), `refresh` reports lost ownership instead of clobbering
            // the new owner's lockfile; we then step back exactly like a hand-off
            // (close the store, curtain, go Waiting) rather than running as a second
            // Active writer.
            let theirs = {
                let mut session = session(state);
                if !session.is(root, LockMode::Active) {
                    return Ok(WriterTick::Kept);
                }
                let Some(ours) = session.lock.as_mut() else {
                    return Ok(WriterTick::Kept);
                };
                match lock::refresh(root, ours)? {
                    lock::RefreshOutcome::Refreshed => {
                        session.last_heartbeat_ms = ours.heartbeat_ms;
                        return kept(unread);
                    }
                    lock::RefreshOutcome::LostOwnership(theirs) => theirs,
                }
            };
            // Kept while the store closes, where it can be had, so that no other vault is opened
            // meanwhile and closed for this one. While one is, or this one is being changed, the store
            // is in use anyway: the next tick finds the lock lost again.
            let _claim = clear_to_hand_off(state);
            if state.index_holder() == Some(IndexHolder::VaultChange) || !has_open(state, root) {
                return Ok(WriterTick::Kept);
            }
            close();
            step_aside(state, root, Some(&theirs));
            Ok(WriterTick::Lost {
                to: theirs.account(),
            })
        }
        // next_action never yields TakeOver for Active (and Idle is a no-op).
        TickAction::TakeOver | TickAction::Idle => kept(unread),
    }
}

/// The writer of the vault at `root` isn't any more: `to` has it, if that is known. Only while the session is
/// still about that vault.
fn step_aside(state: &AppState, root: &Path, to: Option<&lock::LockFile>) {
    let mut session = session(state);
    if session.root.as_deref() == Some(root) {
        session.wait(None);
        session.other_profile = to.and_then(lock::LockFile::account);
    }
}

/// [`tick`] for a PM behind the curtain that has asked for the vault, or is finding out whether anybody
/// still has it. Whether to take it now; everything else is done here.
fn tick_behind_curtain(state: &AppState, root: &Path, id: &str) -> Result<TickAction> {
    let (mode, asked) = {
        let session = session(state);
        (session.mode, session.asked.clone())
    };
    // Every look counts, whatever we are waiting for: it is how a crashed holder is found out.
    let holder = match lock::standing(root, id)? {
        lock::Standing::HeldByLive(holder) => Some(holder),
        _ => None,
    };
    match (mode, asked) {
        (Some(LockMode::Checking), _) => {
            if holder.is_some() && !lock::still_finding_out(root, id) {
                // It is there after all.
                let mut session = session(state);
                if session.is(root, LockMode::Checking) {
                    session.mode = Some(LockMode::Waiting);
                }
                return Ok(TickAction::Idle);
            }
            Ok(next_action(
                LockMode::Checking,
                false,
                false,
                holder.is_some(),
            ))
        }
        (Some(LockMode::Requesting), Some(asked)) => {
            // One that no writer answers is no reason not to ask.
            let request = lock::read_request(root)?.filter(lock::BatonRequest::can_open_it);
            // Theirs is the later one, and the writer answers it. Asking over it would have two people
            // take the vault from each other for ever.
            if request.as_ref().is_some_and(|r| r.requester_instance != id) {
                let why =
                    "PM in another account asked for the vault after you did, so it goes there.";
                step_back(state, root, Some(why.into()));
                return Ok(TickAction::Idle);
            }
            let Some(holder) = holder else {
                return Ok(TickAction::TakeOver);
            };
            // A lock that can't be made sense of is nobody else's until it says so.
            let another = holder.unreadable.is_none() && holder.instance_id != asked.holder;
            if another && !asked.profile.is_empty() && holder.profile != asked.profile {
                let why = format!("The vault went to PM in the account {}.", holder.profile);
                step_back(state, root, Some(why));
                let mut session = session(state);
                if session.waits_for(root) {
                    session.other_profile = holder.account();
                }
                return Ok(TickAction::Idle);
            }
            // Again before it goes stale: the holder may be in the middle of a key change, which can take
            // longer than a request counts for. And when it has gone: PM there started again, and cleared
            // what it found.
            let due = asked.at.elapsed() >= Duration::from_secs(lock::REQUEST_TTL_SECS / 2);
            if due || request.is_none() || another {
                let mut session = session(state);
                if session.is(root, LockMode::Requesting) {
                    lock::request_baton(root, id)?;
                    let whom = match holder.unreadable {
                        None => (holder.instance_id, holder.profile),
                        Some(_) => (asked.holder, asked.profile),
                    };
                    session.asked = Some(Asked {
                        holder: whom.0,
                        profile: whom.1,
                        at: Instant::now(),
                    });
                }
            }
            Ok(TickAction::Idle)
        }
        // Curtained, and the user hasn't chosen to continue here.
        _ => Ok(TickAction::Idle),
    }
}

/// One watcher tick: refresh our heartbeat and hand the baton over if asked (when Active),
/// or take it once the holder releases (when Requesting). Gathers the observations, lets the
/// pure [`next_action`] pick the move, then applies its effect.
fn tick(app: &AppHandle) -> Result<()> {
    let state = app.state::<AppState>();
    let state = state.inner();
    let id = state.instance_id.clone();
    let (root, mode) = {
        let session = session(state);
        (session.root.clone(), session.mode)
    };
    let (Some(root), Some(mode)) = (root, mode) else {
        return Ok(());
    };

    match mode {
        LockMode::Active => {
            let close = || close_store(app, state);
            // The strip that every word about the vault goes in.
            let turned_away = || drop(app.emit("vault://meta-warning", TOO_OLD_TO_HAVE_IT));
            let (reason, other_profile, released) =
                match tick_as_writer(state, &root, &id, &close, &turned_away)? {
                    WriterTick::Kept => return Ok(()),
                    WriterTick::HandedOff { released } => ("handed-off", None, released),
                    // Reuse the "other-active" curtain: from the user's side this is the same
                    // situation as finding another writer active on open.
                    WriterTick::Lost { to } => ("other-active", to, Ok(())),
                };
            let _ = app.emit(
                "vault://curtain",
                CurtainEvent {
                    reason,
                    other_profile,
                },
            );
            released?;
        }
        LockMode::Requesting | LockMode::Checking | LockMode::Waiting => {
            // The holder released (or crashed) → take over and lift the curtain. Not over something here
            // that still has the vault's files from before the curtain: the next tick asks again.
            if tick_behind_curtain(state, &root, &id)? == TickAction::TakeOver
                && !state.vault_in_use()
            {
                // The curtain says why it came to nothing (`VaultLockStatus::problem`).
                if let Err(e) = take_over_or_say(app, &root) {
                    eprintln!("vault: the shared vault couldn't be taken over: {e}");
                }
            }
        }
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
        take_the_lock_for_tests(&state, &root);
        (dir, state, root)
    }

    /// The writer's tick, closing the store as the app does. Says whether the lock file was still ours
    /// when it closed.
    fn writer_tick(state: &AppState, root: &Path) -> (WriterTick, Option<bool>) {
        let held_at_close = std::cell::Cell::new(None);
        let id = state.instance_id.clone();
        let close = || {
            let standing = lock::standing(root, &id).unwrap();
            held_at_close.set(Some(standing == lock::Standing::Owned));
            let _ = state.take_conn();
        };
        let done = tick_as_writer(state, root, &id, &close, &|| ()).unwrap();
        (done, held_at_close.get())
    }

    fn heartbeat(root: &Path) -> u64 {
        lock::read_lock(root).unwrap().unwrap().heartbeat_ms
    }

    /// The last heartbeat was longer ago than they are apart.
    fn a_heartbeat_is_due(state: &AppState, root: &Path) {
        let long_ago = lock::now_ms() - 35_000;
        session(state).last_heartbeat_ms = long_ago;
        let mut file = lock::read_lock(root).unwrap().unwrap();
        file.heartbeat_ms = long_ago;
        write(root, "vault.lock", &file);
    }

    fn write(root: &Path, file: &str, what: &impl Serialize) {
        std::fs::write(root.join(file), serde_json::to_vec(what).unwrap()).unwrap();
    }

    /// A PM that found "Ramit" (`other`) with the vault: curtained, its store closed.
    fn waiter() -> (tempfile::TempDir, AppState, PathBuf) {
        let (dir, state, root) = writer();
        let _ = state.take_conn();
        lock::acquire(&root, "other", "Ramit").unwrap();
        session(&state).wait(None);
        (dir, state, root)
    }

    /// The same one, having asked for it.
    fn asker() -> (tempfile::TempDir, AppState, PathBuf) {
        let (dir, state, root) = waiter();
        let holder = lock::read_lock(&root).unwrap().unwrap();
        ask(&state, &root, &holder).unwrap();
        assert_eq!(requester(&root).as_deref(), Some(&*state.instance_id));
        (dir, state, root)
    }

    fn requester(root: &Path) -> Option<String> {
        let request = lock::read_request(root).unwrap();
        request.map(|request| request.requester_instance)
    }

    fn curtain_tick(state: &AppState, root: &Path) -> TickAction {
        tick_behind_curtain(state, root, &state.instance_id).unwrap()
    }

    fn mode(state: &AppState) -> Option<LockMode> {
        session(state).mode
    }

    /// Try to take the vault, with the store opening as `open` says. Whether the lock was still ours when
    /// the store was closed again, if it was.
    fn try_to_take(
        state: &AppState,
        root: &Path,
        open: &dyn Fn() -> Result<Store>,
    ) -> (Result<Took>, Option<bool>) {
        let held_at_close = std::cell::Cell::new(None);
        let me = lock::Me::for_tests(&state.instance_id, "Me");
        let close = || {
            let standing = lock::standing(root, &state.instance_id).unwrap();
            held_at_close.set(Some(standing == lock::Standing::Owned));
        };
        let took = take(state, root, &|| {
            open_under_the_lock(state, root, &me, open, &close)
        });
        (took, held_at_close.get())
    }

    /// Every way to open a shared vault, over one somebody else has: nothing is opened, nothing is written,
    /// and the session is left as it was until the caller waits for it. One that has a store open already
    /// (it was put back from a backup, say) has it closed.
    #[test]
    fn a_vault_somebody_has_is_not_opened() {
        let (_dir, state, root) = writer();
        lock::acquire(&root, "other", "Ramit").unwrap();
        session(&state).mode = None;
        let me = lock::Me::for_tests(&state.instance_id, "Me");
        let before = lock::read_lock(&root).unwrap();
        let done = open_under_the_lock(&state, &root, &me, &|| panic!("opened"), &|| ());
        let Ok(Opened::Theirs(holder)) = done else {
            panic!("{done:?}");
        };
        assert_eq!(holder.account().as_deref(), Some("Ramit"));
        assert_eq!(lock::read_lock(&root).unwrap(), before);
        assert_ne!(mode(&state), Some(LockMode::Active));
        // One this PM only thinks it has still: it slept.
        session(&state).mode = Some(LockMode::Active);
        let done = open_under_the_lock(&state, &root, &me, &|| panic!("opened"), &|| ());
        assert!(matches!(done, Ok(Opened::Theirs(_))), "{done:?}");
    }

    /// The lock is there before the store is opened, whichever way that ends, and is given up unless it was.
    #[test]
    fn the_lock_is_taken_before_the_store_is_opened() {
        for ends in [Ok(Store::Open), Ok(Store::Locked), Err("no")] {
            let (_dir, state, root) = writer();
            lock::release(&root, &state.instance_id).unwrap();
            *session(&state) = LockSession::default();
            let me = lock::Me::for_tests(&state.instance_id, "Me");
            let done = open_under_the_lock(
                &state,
                &root,
                &me,
                &|| {
                    let standing = lock::standing(&root, &state.instance_id).unwrap();
                    assert_eq!(standing, lock::Standing::Owned);
                    ends.map_err(|e: &str| Error::Other(e.into()))
                },
                &|| (),
            );
            let ours = lock::read_lock(&root).unwrap().is_some();
            assert_eq!(ours, matches!(done, Ok(Opened::Here)), "{done:?}");
            assert_eq!(ours, mode(&state) == Some(LockMode::Active));
        }
    }

    /// Whatever Windows refuses for a moment on the way, because another PM is at the lock as well, the
    /// vault opens here.
    #[test]
    fn a_refusal_for_a_moment_does_not_keep_the_vault_from_opening() {
        for after in 0.. {
            let (_dir, state, root) = writer();
            lock::release(&root, &state.instance_id).unwrap();
            *session(&state) = LockSession::default();
            let me = lock::Me::for_tests(&state.instance_id, "Me");
            lock::REFUSED_AFTER.set(Some(after));
            let done = open_under_the_lock(&state, &root, &me, &|| Ok(Store::Open), &|| ());
            let was_refused = lock::REFUSED_AFTER.take().is_none();
            assert!(matches!(done, Ok(Opened::Here)), "{after}: {done:?}");
            if !was_refused {
                assert!(
                    after >= 7,
                    "a look, the taking, and two looks more: {after}"
                );
                break;
            }
        }
    }

    /// The drive went away under an open vault and left its empty folder. That isn't a private vault, whose
    /// lock is let go of with the store open.
    #[test]
    fn a_vault_that_went_from_under_its_store_is_closed() {
        use vault::pointer::{self, VaultPointer};
        let dir = tempfile::tempdir().unwrap();
        let (data, root) = (dir.path().join("data"), dir.path().join("vault"));
        std::fs::create_dir(&root).unwrap();
        let settle_on = |is_open| {
            let resolved = vault::resolve_layout(&data, pointer::load(&data).unwrap().as_ref());
            settings_to_settle(&data, &resolved, is_open)
        };
        // In PM's own folder there is none yet.
        assert!(settle_on(true).unwrap().is_none());
        pointer::store(&data, &VaultPointer::new(root.clone())).unwrap();
        assert!(settle_on(false).unwrap().is_none(), "nothing to close");
        let Err(Error::Vault(fault)) = settle_on(true) else {
            panic!("the store would stay open");
        };
        assert_eq!(fault.code, VaultFaultCode::NoVault);
        let resolved = vault::resolve_layout(&data, pointer::load(&data).unwrap().as_ref());
        let at_launch = vault::settings_to_open(&resolved, &data, true).unwrap_err();
        assert_eq!(fault, at_launch);
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
        vault::store_meta(&root, &vault::VaultMeta::new_device()).unwrap();
        assert!(settle_on(true).unwrap().is_some());
        // And `settle` closes the store for it, before it could let go of the lock. By its text.
        let source = include_str!("lock_session.rs");
        let body = &source[source.find("\nfn settle(app").unwrap()..];
        let asks = body.find("settings_to_settle(").unwrap();
        let closes = asks + body[asks..].find("close_and_disengage(&e)").unwrap();
        assert!(closes < body.find("settle_closed(").unwrap());
    }

    /// From one shared vault to another: the first is given up, once the second is open.
    #[test]
    fn a_switch_gives_up_the_vault_it_leaves() {
        let (_dir, state, old) = writer();
        let new = tempfile::tempdir().unwrap();
        let me = lock::Me::for_tests(&state.instance_id, "Me");
        let owns = |root: &Path| {
            lock::standing(root, &state.instance_id).unwrap() == lock::Standing::Owned
        };
        let open = |ends: Result<Store>| {
            let ends = std::cell::RefCell::new(Some(ends));
            open_under_the_lock(
                &state,
                new.path(),
                &me,
                &|| {
                    assert!(owns(&old) && owns(new.path()));
                    ends.take().unwrap()
                },
                &|| (),
            )
        };
        open(Err(Error::Other("no".into()))).unwrap_err();
        assert!(owns(&old) && !owns(new.path()), "nothing has changed");
        assert!(session(&state).is(&old, LockMode::Active));
        open(Ok(Store::Open)).unwrap();
        assert!(!owns(&old) && owns(new.path()));
        assert!(session(&state).is(new.path(), LockMode::Active));
    }

    /// The passphrase was changed by the account that had the vault meanwhile. PM isn't the writer of a
    /// store it can't open: the lock goes back, and the page is left with a locked vault to unlock.
    #[test]
    fn a_vault_whose_passphrase_was_changed_is_taken_over_locked() {
        let (_dir, state, root) = asker();
        lock::release(&root, "other").unwrap();
        assert_eq!(curtain_tick(&state, &root), TickAction::TakeOver);
        let (took, _) = try_to_take(&state, &root, &|| Ok(Store::Locked));
        assert_eq!(took.unwrap(), Took::Locked);
        assert_eq!(
            lock::standing(&root, "other").unwrap(),
            lock::Standing::Free
        );
        assert!(
            status_of(&state).active,
            "no curtain over the unlock screen"
        );
        assert!(session(&state).root.is_none());
    }

    /// The store wouldn't open. The vault is given up again and nothing is tried by itself, so whoever asks
    /// for the vault next gets it. The page has a way out of a vault that can't be opened, which the curtain
    /// hasn't: it goes, and says why.
    #[test]
    fn a_take_over_that_fails_gives_the_vault_up_again() {
        let (_dir, state, root) = asker();
        lock::release(&root, "other").unwrap();
        let full = || Err(Error::Other("The disk is full.".into()));
        let (took, held_at_close) = try_to_take(&state, &root, &full);
        assert_eq!(held_at_close, Some(true), "closed before it is let go of");
        assert_eq!(
            lock::standing(&root, "other").unwrap(),
            lock::Standing::Free
        );
        assert!(give_up(&state, &root, &took.unwrap_err()));
        assert!(requester(&root).is_none());
        assert!(
            status_of(&state).active,
            "no curtain over the page that says why"
        );
        assert!(session(&state).root.is_none(), "and nothing to try again");
        let fault = state.vault_fault().unwrap();
        assert!(fault.message.contains("The disk is full."), "{fault:?}");
        // Said once, and not of a vault PM has nothing to do with any more.
        assert!(!give_up(&state, &root, &Error::Other("late".into())));
    }

    /// PM's own work was in the way: the curtain stays, with why, and nothing is tried by itself.
    #[test]
    fn stepping_back_leaves_the_vault_to_others() {
        let (_dir, state, root) = asker();
        lock::release(&root, "other").unwrap();
        step_back(&state, &root, Some("Busy.".into()));
        let status = status_of(&state);
        assert!(!status.active && !status.requesting);
        assert_eq!(status.problem.as_deref(), Some("Busy."));
        lock::request_baton(&root, "third").unwrap();
        for _ in 0..3 {
            assert_eq!(curtain_tick(&state, &root), TickAction::Idle);
        }
        assert_eq!(requester(&root).as_deref(), Some("third"));
        // Pressed again, once that is over.
        let (took, _) = try_to_take(&state, &root, &|| Ok(Store::Open));
        assert_eq!(took.unwrap(), Took::Writer);
        assert!(status_of(&state).active && status_of(&state).problem.is_none());
        assert_eq!(
            lock::standing(&root, &state.instance_id).unwrap(),
            lock::Standing::Owned
        );
    }

    /// A share that is gone: the curtain says so, whatever it said before.
    #[test]
    fn the_curtain_says_when_the_vault_cant_be_looked_at() {
        let (_dir, state, root) = waiter();
        session(&state).problem = Some("an older reason".into());
        std::fs::remove_file(root.join("vault.lock")).unwrap();
        std::fs::create_dir(root.join("vault.lock")).unwrap();
        let status = status_of(&state);
        assert!(status.unseen && !status.active);
        let problem = status.problem.unwrap();
        assert!(problem.contains("see who has the vault open"), "{problem}");
    }

    /// Whoever has the vault is named, half-way through a change as well, unless the file doesn't say.
    #[test]
    fn the_curtain_names_the_account_that_has_the_vault() {
        let (_dir, state, root) = waiter();
        for half_changed in [false, true] {
            let mut theirs = lock::read_lock(&root).unwrap().unwrap();
            theirs.half_changed = half_changed;
            write(&root, "vault.lock", &theirs);
            let status = status_of(&state);
            assert_eq!(status.half_changed, half_changed);
            assert_eq!(status.other_profile.as_deref(), Some("Ramit"));
        }
        std::fs::write(root.join("vault.lock"), "").unwrap();
        let status = status_of(&state);
        assert!(status.contended && status.other_profile.is_none());
    }

    /// Somebody else takes the vault from a PM that goes on saying it is there. A heartbeat that had looked
    /// already can still land on theirs, so they take it until none is on its way: the next one looks first.
    fn third_takes_it_for_good(root: &Path) {
        let since = Instant::now();
        let on_its_way = || {
            assert!(since.elapsed() < Duration::from_secs(10), "it never lasts");
            let mut files = std::fs::read_dir(root).unwrap().flatten();
            files.any(|file| file.path().extension().is_some_and(|e| e == "tmp"))
        };
        let theirs =
            || matches!(lock::read_lock(root), Ok(Some(lock)) if lock.instance_id == "third");
        loop {
            let written = lock::acquire(root, "third", "Ramit").is_ok();
            while on_its_way() {
                std::thread::yield_now();
            }
            if written && theirs() {
                return;
            }
        }
    }

    /// Two who were waiting both find the vault free. One of them gets it, and the other knows before it
    /// writes anything.
    #[test]
    fn of_two_who_take_the_vault_at_once_one_gets_it() {
        let (_dir, state, root) = asker();
        lock::release(&root, "other").unwrap();
        let (took, closed) = try_to_take(&state, &root, &|| {
            third_takes_it_for_good(&root);
            Ok(Store::Open)
        });
        assert_eq!(took.unwrap(), Took::Nothing);
        assert_eq!(closed, Some(false), "it is closed again all the same");
        assert_ne!(mode(&state), Some(LockMode::Active));
        assert_eq!(session(&state).other_profile.as_deref(), Some("Ramit"));
        let theirs = lock::read_lock(&root).unwrap().unwrap();
        assert_eq!(theirs.instance_id, "third", "and theirs is left alone");
        // And one that has it by the time we look isn't disturbed at all.
        let (took, closed) = try_to_take(&state, &root, &|| panic!("opened"));
        assert_eq!((took.unwrap(), closed), (Took::Nothing, None));
        // Whoever took it looks for itself at the next tick, not in ten seconds.
        let (_dir, state, root) = asker();
        lock::release(&root, "other").unwrap();
        let (took, _) = try_to_take(&state, &root, &|| Ok(Store::Open));
        assert_eq!(took.unwrap(), Took::Writer);
        lock::acquire(&root, "third", "Ramit").unwrap();
        assert!(matches!(
            writer_tick(&state, &root).0,
            WriterTick::Lost { .. }
        ));
    }

    /// A store that opened and has to be closed again can take long to close, when something has begun to
    /// use it.
    #[test]
    fn the_heartbeat_goes_on_while_a_failed_opening_is_closed() {
        let (_dir, state, root) = asker();
        lock::release(&root, "other").unwrap();
        let me = lock::Me::for_tests(&state.instance_id, "Me");
        let seen = std::cell::Cell::new(0);
        let fails = || Err(Error::Other("no".into()));
        let done = open_under_the_lock(&state, &root, &me, &fails, &|| {
            let first = heartbeat(&root);
            let since = Instant::now();
            while heartbeat(&root) == first {
                assert!(since.elapsed() < Duration::from_secs(10), "it stopped");
                std::thread::sleep(Duration::from_millis(5));
            }
            seen.set(seen.get() + 1);
        });
        assert!(done.is_err() && seen.get() == 1);
    }

    /// Whatever takes long (a chat turn that has the store, a store that opens slowly), the lock goes on
    /// saying that this PM is there.
    #[test]
    fn the_heartbeat_goes_on_while_the_store_closes_or_opens() {
        let beats = |root: &Path| {
            let mut seen = std::collections::BTreeSet::new();
            let since = Instant::now();
            while seen.len() < 4 {
                assert!(since.elapsed() < Duration::from_secs(10), "{seen:?}");
                // Read while it is being written: some systems refuse that for a moment.
                if let Ok(Some(ours)) = lock::read_lock(root) {
                    seen.insert(ours.heartbeat_ms);
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        };
        let (_dir, state, root) = writer();
        lock::request_baton(&root, "other").unwrap();
        let id = state.instance_id.clone();
        let done = tick_as_writer(&state, &root, &id, &|| beats(&root), &|| ()).unwrap();
        assert!(matches!(done, WriterTick::HandedOff { .. }), "{done:?}");
        assert!(lock::read_lock(&root).unwrap().is_none(), "and then ends");

        let (_dir, state, root) = asker();
        lock::release(&root, "other").unwrap();
        let (took, _) = try_to_take(&state, &root, &|| {
            beats(&root);
            Ok(Store::Open)
        });
        assert_eq!(took.unwrap(), Took::Writer);
    }

    /// Whatever is the matter with the request file, the others go on seeing that this PM is there.
    #[test]
    fn a_request_that_cant_be_read_does_not_stop_the_heartbeats() {
        let (_dir, state, root) = writer();
        let request = root.join("vault.baton-request");
        std::fs::write(&request, "{").unwrap();
        a_heartbeat_is_due(&state, &root);
        let before = heartbeat(&root);
        assert!(matches!(writer_tick(&state, &root).0, WriterTick::Kept));
        assert!(heartbeat(&root) > before);

        std::fs::remove_file(&request).unwrap();
        std::fs::create_dir(&request).unwrap();
        a_heartbeat_is_due(&state, &root);
        let before = heartbeat(&root);
        let id = state.instance_id.clone();
        tick_as_writer(&state, &root, &id, &|| panic!("closed"), &|| ()).unwrap_err();
        assert!(heartbeat(&root) > before, "and it is reported");
    }

    /// A tick can wait for as long as something has the store, which no async worker may.
    #[test]
    fn a_tick_runs_on_the_blocking_pool() {
        let watcher = include_str!("lock_session.rs")
            .split("pub fn spawn_watcher(")
            .nth(1)
            .unwrap();
        let watcher = watcher.split("\n}\n").next().unwrap();
        assert_eq!(watcher.matches("tick(").count(), 1);
        assert!(watcher.contains("spawn_blocking(move || tick("));
    }

    /// A key change finishes, the vault goes to somebody who was waiting for that, and then the command
    /// that made the change settles the lock. The curtain stays.
    #[test]
    fn settling_the_lock_leaves_the_curtain_of_a_vault_just_handed_over() {
        let (_dir, state, root) = writer();
        lock::request_baton(&root, "other").unwrap();
        assert!(matches!(
            writer_tick(&state, &root).0,
            WriterTick::HandedOff { .. }
        ));
        settle_closed(&state, &root, true);
        assert!(!status_of(&state).active);
        // Asked for back meanwhile: still asked for.
        lock::acquire(&root, "other", "Ramit").unwrap();
        let holder = lock::read_lock(&root).unwrap().unwrap();
        ask(&state, &root, &holder).unwrap();
        settle_closed(&state, &root, true);
        assert!(status_of(&state).requesting);

        // Another vault, or one that isn't shared any more, has nothing to do with it.
        settle_closed(&state, Path::new("/elsewhere"), true);
        assert!(status_of(&state).active);
        assert!(requester(&root).is_none(), "and nothing is asked for");
        let (_dir, state, root) = writer();
        settle_closed(&state, &root, true);
        assert!(session(&state).root.is_none(), "a writer without a store");
        assert!(lock::read_lock(&root).unwrap().is_none());
    }

    /// Nobody hands a vault to a PM that has stopped waiting for it, or has gone.
    #[test]
    fn a_request_goes_when_its_maker_does() {
        let (_dir, state, root) = asker();
        stop_waiting(&state);
        assert!(requester(&root).is_none());
        let status = status_of(&state);
        assert!(!status.active && !status.requesting && status.problem.is_none());

        let (_dir, state, root) = asker();
        leave(&state, Instant::now());
        assert!(requester(&root).is_none());
        let theirs = lock::read_lock(&root).unwrap().unwrap();
        assert_eq!(theirs.instance_id, "other", "their lock is theirs");
    }

    /// Whoever shares the vault finds it free after PM is closed, unless there is something to be careful
    /// about.
    #[test]
    fn closing_pm_gives_the_vault_up() {
        use crate::vault::hold::HeldFor;
        let soon = || Instant::now() + Duration::from_millis(100);
        let (_dir, state, root) = writer();
        leave(&state, soon());
        assert!(!state.is_unlocked());
        assert!(lock::read_lock(&root).unwrap().is_none());
        // A tick that had already started doesn't put it back.
        a_tick_that_was_late(&state, &root);
        assert!(lock::read_lock(&root).unwrap().is_none());

        // The vault is part in one key and part in another: the next launch needs the lock as it is.
        let (_dir, state, root) = writer();
        let _change = state.claim_index(IndexHolder::VaultChange).unwrap();
        let since = Instant::now();
        leave(&state, since + Duration::from_secs(60));
        assert!(state.is_unlocked() && lock::read_lock(&root).unwrap().is_some());
        assert!(
            since.elapsed() < Duration::from_secs(30),
            "nothing to wait for"
        );
        // A Rebuild is cut off, as it is for somebody who asks.
        let (_dir, state, root) = writer();
        let _rebuild = state.claim_index(IndexHolder::Rebuild).unwrap();
        leave(&state, soon());
        assert!(!state.is_unlocked() && lock::read_lock(&root).unwrap().is_none());

        // What goes on for too long keeps the lock, and with it everybody else out.
        let (_dir, state, root) = writer();
        let _using = state.conn().unwrap();
        leave(&state, soon());
        assert!(lock::read_lock(&root).unwrap().is_some());
        let (_dir, state, root) = writer();
        let _import = state.hold_vault(HeldFor::Import).unwrap();
        leave(&state, soon());
        assert!(state.is_unlocked() && lock::read_lock(&root).unwrap().is_some());
    }

    /// A save that is just being written is waited for, and no other one starts meanwhile.
    #[test]
    fn closing_pm_waits_for_a_moment() {
        use crate::vault::hold::HeldFor;
        let (_dir, state, root) = writer();
        std::thread::scope(|threads| {
            let (held, is_held) = mpsc::channel();
            let state = &state;
            threads.spawn(move || {
                let hold = state.hold_vault(HeldFor::AMoment).unwrap();
                held.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(200));
                assert!(state.is_unlocked());
                drop(hold);
            });
            is_held.recv().unwrap();
            leave(state, Instant::now() + Duration::from_secs(10));
        });
        assert!(lock::read_lock(&root).unwrap().is_none());
    }

    /// PM's exit gives a backup that it told to stop the moment to clear up, and no more than that. One that
    /// is being sent can't be stopped, so it isn't waited for, and one that is being copied to a folder can.
    #[test]
    fn closing_pm_waits_for_a_stopped_backup() {
        use crate::backup::BackupPhase;
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let waited = |state: &AppState, at_most: Duration| {
            let since = Instant::now();
            let_a_stopped_backup_finish(state, since + at_most);
            since.elapsed()
        };
        let long = Duration::from_secs(30);
        assert!(waited(&state, long) < long / 2, "there is none");
        std::thread::scope(|threads| {
            let (taken, is_taken) = mpsc::channel();
            let state = &state;
            threads.spawn(move || {
                let slot = state.claim_backup_slot().unwrap();
                taken.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(200));
                drop(slot);
            });
            is_taken.recv().unwrap();
            assert!(waited(state, long) < long / 2);
            assert!(state.claim_backup_slot().is_ok(), "it was over by then");
        });
        let _slot = state.claim_backup_slot().unwrap();
        let short = Duration::from_millis(100);
        assert!(waited(&state, short) >= short);
        state.backup_state.lock().unwrap().phase = Some(BackupPhase::Upload);
        assert!(waited(&state, long) < long / 2);
        state.backup_state.lock().unwrap().into_folder = true;
        assert!(waited(&state, short) >= short);
        state.backup_state.lock().unwrap().phase = Some(BackupPhase::Download);
        assert!(waited(&state, long) < long / 2);
        // Each place says which it is before its upload begins.
        let run = include_str!("commands/backups.rs");
        let run = &run[run.find("async fn run_backup(").unwrap()..];
        let said = run.find(".into_folder = dest.kind() == \"folder\";");
        let begins = run.find("phase: BackupPhase::Upload,");
        assert!(said.is_some() && said < begins);
    }

    fn a_tick_that_was_late(state: &AppState, root: &Path) {
        session(state).last_heartbeat_ms = 0;
        assert!(matches!(writer_tick(state, root).0, WriterTick::Kept));
    }

    /// The holder's PM started again and cleared what it found: ask again. Somebody else asked after us, or
    /// got it: that is where the vault goes, and the person decides whether to ask for it back.
    #[test]
    fn a_request_that_is_gone_is_filed_again_or_given_up() {
        let (_dir, state, root) = asker();
        lock::clear_baton_files(&root).unwrap();
        assert_eq!(curtain_tick(&state, &root), TickAction::Idle);
        assert_eq!(requester(&root).as_deref(), Some(&*state.instance_id));
        lock::acquire(&root, "other, started again", "Ramit").unwrap();
        lock::clear_baton_files(&root).unwrap();
        curtain_tick(&state, &root);
        assert_eq!(requester(&root).as_deref(), Some(&*state.instance_id));
        assert_eq!(mode(&state), Some(LockMode::Requesting));

        lock::request_baton(&root, "third").unwrap();
        // Not even when the vault is free: it is theirs to take.
        lock::release(&root, "other, started again").unwrap();
        assert_eq!(curtain_tick(&state, &root), TickAction::Idle);
        assert_eq!(requester(&root).as_deref(), Some("third"));
        let status = status_of(&state);
        assert!(!status.requesting && status.problem.unwrap().contains("after you"));

        let (_dir, state, root) = asker();
        lock::acquire(&root, "third", "somebody else").unwrap();
        lock::clear_baton_files(&root).unwrap();
        assert_eq!(curtain_tick(&state, &root), TickAction::Idle);
        assert!(requester(&root).is_none(), "not taken straight back");
        let status = status_of(&state);
        assert!(!status.requesting && status.problem.unwrap().contains("somebody else"));
        assert_eq!(status.other_profile.as_deref(), Some("somebody else"));
    }

    /// PM went on to another vault while a tick was still busy with the old one: neither the new vault's
    /// place in the session nor its store is touched.
    #[test]
    fn a_tick_never_touches_another_vaults_session_or_store() {
        let (_dir, state, root) = writer();
        let id = state.instance_id.clone();
        let elsewhere = tempfile::tempdir().unwrap();
        lock::request_baton(&root, "other").unwrap();
        let goes_on = || take_the_lock_for_tests(&state, elsewhere.path());
        let done = tick_as_writer(&state, &root, &id, &goes_on, &|| ());
        assert!(matches!(done.unwrap(), WriterTick::HandedOff { .. }));
        assert!(session(&state).is(elsewhere.path(), LockMode::Active));
        assert!(session(&state).lock.is_some());

        // The store that is open is the new one's already, the session not yet: asked for the old one, and
        // then finding it gone.
        for lost in [false, true] {
            let (_dir, state, _) = writer();
            let old = tempfile::tempdir().unwrap();
            take_the_lock_for_tests(&state, old.path());
            if lost {
                lock::acquire(old.path(), "other", "Ramit").unwrap();
                session(&state).last_heartbeat_ms = 0;
            } else {
                lock::request_baton(old.path(), "other").unwrap();
            }
            let (done, closed) = writer_tick(&state, old.path());
            assert!(matches!(done, WriterTick::Kept), "{done:?}");
            assert!(closed.is_none() && state.is_unlocked());
        }
    }

    /// The other side can't say why it waits, so this one does: once for each time it is asked, and never
    /// about a request that is met.
    #[test]
    fn the_person_hears_of_a_request_that_cant_be_met() {
        let (_dir, state, root) = writer();
        let told = std::cell::Cell::new(0);
        let ticks = || {
            for _ in 0..3 {
                let turned_away = || told.set(told.get() + 1);
                let closed = || panic!("closed");
                tick_as_writer(&state, &root, &state.instance_id, &closed, &turned_away).unwrap();
            }
            told.get()
        };
        assert_eq!(ticks(), 0);
        let ask = |who: &str, at: u64| {
            let request = serde_json::json!({ "requester_instance": who, "requested_at_ms": at });
            write(&root, "vault.baton-request", &request);
        };
        ask("other", 1);
        assert_eq!(ticks(), 1);
        // It is still waiting.
        ask("other", 2);
        assert_eq!(ticks(), 1);
        ask("a third", 3);
        assert_eq!(ticks(), 2);
        // It stops waiting, and asks again.
        lock::withdraw_request(&root, "a third").unwrap();
        assert_eq!(ticks(), 2);
        ask("a third", 4);
        assert_eq!(ticks(), 3);
        // Our own, left from before this PM had the vault.
        lock::request_baton(&root, &state.instance_id).unwrap();
        assert_eq!(ticks(), 3);
    }

    /// Asked for by a PM that is too old to open the store: it would keep the lock all the same, and shut
    /// everybody out. Nor does its request keep anybody else's from being filed.
    #[test]
    fn the_vault_stays_out_of_the_hands_of_a_pm_that_cant_open_it() {
        let newest = crate::db::newest_store();
        for (opens, gets_it) in [
            (None, false),
            (Some(newest - 1), false),
            (Some(newest), true),
            (Some(newest + 1), true),
        ] {
            let mut request = serde_json::json!({
                "requester_instance": "other",
                "requested_at_ms": lock::now_ms(),
            });
            if let Some(opens) = opens {
                request["opens"] = opens.into();
            }
            let (_dir, state, root) = writer();
            write(&root, "vault.baton-request", &request);
            let handed_off = matches!(writer_tick(&state, &root).0, WriterTick::HandedOff { .. });
            assert_eq!(handed_off, gets_it, "{opens:?}");

            let (_dir, state, root) = asker();
            write(&root, "vault.baton-request", &request);
            curtain_tick(&state, &root);
            let still = mode(&state) == Some(LockMode::Requesting);
            assert_eq!(still, !gets_it, "{opens:?}");
            if still {
                let filed = lock::read_request(&root).unwrap().unwrap();
                assert_eq!(filed.requester_instance, state.instance_id);
            }
        }
    }

    /// The page has its own words for a vault that isn't there any more, and goes by the code.
    #[test]
    fn a_vault_that_was_moved_away_is_not_a_file_in_use() {
        let (_dir, state, root) = asker();
        assert!(give_up(&state, &root, &no_vault_any_more(&root)));
        let fault = state.vault_fault().unwrap();
        assert_eq!(fault.code, VaultFaultCode::NoVault);
    }

    /// Nobody waits for a private vault, but its store is closed as well before the process ends.
    #[test]
    fn closing_pm_closes_a_private_vault_too() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let long = || Instant::now() + Duration::from_secs(60);
        let busy = state.conn().unwrap();
        std::thread::scope(|threads| threads.spawn(|| leave(&state, long())).join().unwrap());
        drop(busy);
        assert!(state.is_unlocked(), "not waited for");
        leave(&state, long());
        assert!(!state.is_unlocked());
    }

    /// "Somebody else has it" is said only when somebody has.
    #[test]
    fn a_lock_file_that_cant_be_read_is_not_somebody_elses() {
        let (_dir, state, root) = writer();
        check_still_ours(&state, &root).unwrap();
        let says = || check_still_ours(&state, &root).unwrap_err().to_string();
        lock::release(&root, &state.instance_id).unwrap();
        assert!(says().contains("can't tell"), "{}", says());
        std::fs::write(root.join("vault.lock"), b"not a lock").unwrap();
        assert!(says().contains("can't tell"), "{}", says());
        lock::acquire(&root, "other", "Ramit").unwrap();
        assert!(says().contains("Someone else has"), "{}", says());
        // One it has handed over is somebody's, whoever has taken it by now.
        lock::release(&root, "other").unwrap();
        session(&state).wait(None);
        assert!(says().contains("Someone else has"), "{}", says());
    }

    /// With nobody asking, the writer leaves the index alone: taken every tick, it turned a Rebuild or an
    /// import away now and then for no reason.
    #[test]
    fn a_tick_takes_the_index_only_when_somebody_asks() {
        let (_dir, state, root) = writer();
        let ticking = std::sync::atomic::AtomicBool::new(true);
        std::thread::scope(|threads| {
            let (state, ticking) = (&state, &ticking);
            let watching = threads.spawn(move || {
                let mut taken = 0;
                while ticking.load(std::sync::atomic::Ordering::SeqCst) {
                    taken += usize::from(state.index_holder().is_some());
                }
                taken
            });
            for _ in 0..3000 {
                writer_tick(state, &root);
            }
            ticking.store(false, std::sync::atomic::Ordering::SeqCst);
            assert_eq!(watching.join().unwrap(), 0);
        });
    }

    /// Found at a launch: a lock that looks like a crashed PM's. It is taken without asking once it has been
    /// watched, and a holder that turns out to be there is waited for like any other.
    #[test]
    fn a_lock_found_old_is_checked_before_it_is_taken() {
        for there in [true, false] {
            let (_dir, state, root) = waiter();
            let mut theirs = lock::read_lock(&root).unwrap().unwrap();
            theirs.heartbeat_ms -= 3_600_000;
            write(&root, "vault.lock", &theirs);
            session(&state).mode = Some(LockMode::Checking);
            assert_eq!(curtain_tick(&state, &root), TickAction::Idle);
            assert!(status_of(&state).checking && !status_of(&state).stale);
            if there {
                theirs.heartbeat_ms += 10_000;
                write(&root, "vault.lock", &theirs);
                assert_eq!(curtain_tick(&state, &root), TickAction::Idle);
                assert_eq!(mode(&state), Some(LockMode::Waiting));
            } else {
                for _ in 1..lock::CONFIRM_SECS {
                    lock::let_time_pass(Duration::from_secs(1));
                    assert_eq!(curtain_tick(&state, &root), TickAction::Idle);
                }
                lock::let_time_pass(Duration::from_secs(1));
                assert_eq!(curtain_tick(&state, &root), TickAction::TakeOver);
            }
        }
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
            a_heartbeat_is_due(&state, &root);
            let before = heartbeat(&root);
            let (done, closed) = writer_tick(&state, &root);
            assert!(matches!(done, WriterTick::Kept), "{holder:?}: {done:?}");
            assert!(closed.is_none() && state.is_unlocked());
            assert!(lock::read_ack(&root).unwrap().is_none(), "not answered");
            assert!(
                heartbeat(&root) > before,
                "to the other side this PM is alive, so it goes on waiting"
            );

            drop(change);
            let (done, closed) = writer_tick(&state, &root);
            let WriterTick::HandedOff { released } = done else {
                panic!("the request was forgotten: {done:?}");
            };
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

    /// A note gets the moment it needs to be written; an import doesn't keep anybody waiting for long, and
    /// no new one starts meanwhile.
    #[test]
    fn a_hand_off_waits_for_a_moment_and_no_longer() {
        use crate::vault::hold::HeldFor;
        use std::time::Instant;

        let (_dir, state, root) = writer();
        lock::request_baton(&root, "other").unwrap();
        let written = std::sync::atomic::AtomicBool::new(false);
        std::thread::scope(|threads| {
            let (held, is_held) = std::sync::mpsc::channel();
            let (state, written) = (&state, &written);
            threads.spawn(move || {
                let _hold = state.hold_vault(HeldFor::AMoment).unwrap();
                held.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(300));
                let refused = std::thread::scope(|another| {
                    let import = another.spawn(|| state.hold_vault(HeldFor::Import).map(drop));
                    import.join().unwrap()
                });
                assert!(refused.unwrap_err().to_string().contains("handing"));
                written.store(true, std::sync::atomic::Ordering::SeqCst);
            });
            is_held.recv().unwrap();
            let (done, _) = writer_tick(state, &root);
            assert!(matches!(done, WriterTick::HandedOff { .. }), "{done:?}");
            assert!(written.load(std::sync::atomic::Ordering::SeqCst));
        });

        let (_dir, state, root) = writer();
        lock::request_baton(&root, "other").unwrap();
        let _import = state.hold_vault(HeldFor::Import).unwrap();
        let since = Instant::now();
        let (done, _) = writer_tick(&state, &root);
        assert!(matches!(done, WriterTick::HandedOff { .. }), "{done:?}");
        assert!(since.elapsed() < Duration::from_secs(10));
        assert!(state.vault_in_use(), "it isn't taken back over the import");
    }

    /// A half-changed vault keeps its lock file whatever the lock session is asked to settle, and nobody
    /// else can say it is whole.
    #[test]
    fn a_lock_says_that_its_vault_is_half_changed() {
        let (_dir, state, root) = writer();
        let says = || lock::read_lock(&root).unwrap().unwrap().half_changed;
        say_half_changed(&state, &root, true).unwrap();
        assert!(says());
        // Every heartbeat goes on saying it.
        state.lock_session.lock().unwrap().last_heartbeat_ms = 0;
        assert!(matches!(writer_tick(&state, &root).0, WriterTick::Kept));
        assert!(says());
        // That it is whole is true even when it couldn't be written then: the next heartbeat says it.
        let (file, away) = (root.join("vault.lock"), root.join("away"));
        std::fs::rename(&file, &away).unwrap();
        std::fs::create_dir(&file).unwrap();
        assert!(say_half_changed(&state, &root, false).is_err());
        std::fs::remove_dir(&file).unwrap();
        std::fs::rename(&away, &file).unwrap();
        assert!(says());
        state.lock_session.lock().unwrap().last_heartbeat_ms = 0;
        writer_tick(&state, &root);
        assert!(!says());
        say_half_changed(&state, &root, true).unwrap();
        say_half_changed(&state, &root, false).unwrap();
        assert!(!says());

        // Another vault than the one that is shared, and one that somebody else has.
        say_half_changed(&state, Path::new("/elsewhere"), true).unwrap();
        assert!(!says());
        lock::acquire(&root, "other", "Ramit").unwrap();
        assert!(say_half_changed(&state, &root, true).is_err());
        assert!(!says());
        let session = state.lock_session.lock().unwrap();
        assert!(!session.lock.as_ref().unwrap().half_changed);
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
        let (_dir, state, root) = asker();
        let young = lock::read_request(&root).unwrap();
        curtain_tick(&state, &root);
        assert_eq!(lock::read_request(&root).unwrap(), young);

        let half = Duration::from_secs(lock::REQUEST_TTL_SECS / 2);
        let long_ago = Instant::now().checked_sub(half).unwrap();
        session(&state).asked.as_mut().unwrap().at = long_ago;
        curtain_tick(&state, &root);
        let renewed = lock::read_request(&root).unwrap();
        assert_ne!(renewed, young);
        curtain_tick(&state, &root);
        assert_eq!(lock::read_request(&root).unwrap(), renewed, "and once only");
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
