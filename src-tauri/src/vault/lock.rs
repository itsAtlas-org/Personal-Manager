// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Cooperative single-writer lock for a (possibly shared) vault (spec §5). SQLite is
//! single-writer; when a vault folder is reachable from more than one OS profile, two
//! PM instances can run at once. They share only the folder, so all coordination is
//! file-based here: a heartbeat lockfile says who's active, and a request/ack pair
//! lets a second instance ASK the active one to hand over. The live writer always
//! finishes its write and releases on its own terms — we never seize a live writer;
//! only a crashed one (stale heartbeat) can be force-taken, and only with a warning.
//!
//! **Two computers don't agree on the time**, and a vault on a network share can have one PM on each. The
//! times in these files are their writer's, so they are never compared with ours to decide anything that
//! matters. What counts is whether a value has CHANGED since this PM last looked, timed on its own
//! monotonic clock: a live holder writes a new heartbeat every ten seconds and a waiting requester a new
//! request, whatever their clocks say. The clocks only say for how long to watch ([`Watched::is_gone`]).
//! The times are still written, because builds from before this read them.
//!
//! **A file here that can't be made sense of** (an older build's, cut short by a power cut) is somebody's
//! all the same. As a lock it is watched like any other, by its bytes, and can be taken once nobody has
//! written it for as long as a crashed holder gets; a holder that is there writes it afresh. As a request it
//! is none.
//!
//! This module is the pure mechanism (lockfile + staleness + request/ack files). The
//! async heartbeat task, the cross-process watcher, and the UI curtain are wired on
//! top of it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result, VaultFault, VaultFaultCode};

/// How often the active instance refreshes its lockfile heartbeat.
pub const HEARTBEAT_INTERVAL_SECS: u64 = 10;
/// A lock whose heartbeat hasn't moved for this long is treated as abandoned (a crashed
/// owner); only then may a second instance force-take it, and only with a warning.
pub const STALE_AFTER_SECS: u64 = 30;
/// How long a lock over a half-changed vault has to have been silent before anybody but the PM that was
/// changing it may look into the vault ([`super::migrate::recover`]). Far past any pause of one that is
/// still at work.
pub(crate) const LONG_SILENT_SECS: u64 = 600;
/// How long a lock is watched when it already looks that old at a first look, and hasn't moved since:
/// longer than a live holder leaves between two heartbeats, which is the ten seconds, a tick, and however
/// long the write takes. The rest, some 13 seconds, is for a slow share. Without this the clocks would
/// decide.
///
/// So this is also the soonest anybody can take a vault from a holder that has gone quiet, and a holder that
/// was quiet for as long may have lost it ([`refresh`]).
pub const CONFIRM_SECS: u64 = 25;
/// The most that one look adds to the time a lock has been watched. Looks are a second or two apart; when
/// two are further apart than this the computer was asleep, on some systems with its clock running on, and
/// a holder that slept beside us hasn't had the time to say that it is back.
const MOST_PER_LOOK: Duration = Duration::from_secs(5);
/// A baton request that hasn't been renewed for this long is treated as abandoned — the requester likely
/// gave up or crashed without clearing it. Comfortably above the normal hand-off latency (a few
/// `TICK_INTERVAL_MS`) and below `STALE_AFTER_SECS`, so a live request always wins yet a dead one can't
/// curtain the only live writer forever.
pub const REQUEST_TTL_SECS: u64 = 20;
/// A writer that hasn't looked for a request for longer than this was asleep, so one it finds then may be
/// from any time.
const LOOKED_LATELY_SECS: u64 = 10;

const LOCK_FILE: &str = "vault.lock";
const REQUEST_FILE: &str = "vault.baton-request";
const ACK_FILE: &str = "vault.baton-ack";

/// Who currently holds the vault, and when they last proved they're alive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LockFile {
    /// Random per-process id, so we can tell our own (possibly stale) lock from another's.
    pub instance_id: String,
    /// Human label for the UI (e.g. the OS profile/user name).
    pub profile: String,
    pub pid: u32,
    pub acquired_at_ms: u64,
    pub heartbeat_ms: u64,
    /// The vault is part-way through a change of its key, and its old state is in the holder's own data
    /// folder, where nobody else can see it. Such a lock never goes stale: only the holder's next launch
    /// can put the vault back ([`super::migrate::recover`]), and it then takes the lock away. So does
    /// anybody who has found the vault to be whole, long after the holder was last heard of.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub half_changed: bool,
    /// Set for a file that is there and can't be made sense of, to a digest of its bytes: they change when
    /// its holder writes it. Everything else says nothing then.
    #[serde(skip)]
    pub unreadable: Option<u64>,
}

impl LockFile {
    fn new(me: &Me) -> Self {
        let now = now_ms();
        Self {
            instance_id: me.instance_id.clone(),
            profile: me.profile.clone(),
            pid: std::process::id(),
            acquired_at_ms: now,
            heartbeat_ms: now,
            half_changed: false,
            unreadable: None,
        }
    }

    fn from_bytes(bytes: &[u8]) -> Self {
        serde_json::from_slice(bytes).unwrap_or_else(|_| {
            use std::hash::{DefaultHasher, Hash, Hasher};
            let mut digest = DefaultHasher::new();
            bytes.hash(&mut digest);
            Self::of_nobody_known(Some(digest.finish()))
        })
    }

    fn of_nobody_known(unreadable: Option<u64>) -> Self {
        Self {
            instance_id: String::new(),
            profile: String::new(),
            pid: 0,
            acquired_at_ms: 0,
            heartbeat_ms: 0,
            half_changed: false,
            unreadable,
        }
    }

    /// The account that has the vault, if the file says.
    pub fn account(&self) -> Option<String> {
        Some(self.profile.clone()).filter(|profile| !profile.is_empty())
    }

    /// What changes with every heartbeat.
    fn beat(&self) -> (u64, Option<u64>) {
        (self.heartbeat_ms, self.unreadable)
    }

    /// Whether it was written long ago, going by two clocks that may not agree.
    fn looks_old(&self, now_ms: u64) -> bool {
        self.unreadable.is_none() && now_ms.abs_diff(self.heartbeat_ms) > STALE_AFTER_SECS * 1000
    }

    /// Whether this lock of ours was last written so long ago that somebody can have taken the vault since,
    /// and have gone again. By the wall clock, which goes on while the computer sleeps, and which is ours
    /// both times.
    fn may_have_been_taken(&self, now_ms: u64) -> bool {
        now_ms.abs_diff(self.heartbeat_ms) >= CONFIRM_SECS * 1000
    }
}

/// Who is taking a lock.
#[derive(Debug, Clone)]
pub struct Me {
    pub instance_id: String,
    pub profile: String,
    /// The file in this PM's own data folder that says which run of it last took a lock. Only one PM runs
    /// on a data folder, so a lock of that run is what a crash left behind, and there is nobody to wait
    /// for. A copy of the folder (a restored home, a new computer) has an older run in it. `None` costs a
    /// short wait after a crash.
    pub last_run: Option<PathBuf>,
}

impl Me {
    pub(crate) fn last_run(&self) -> Option<String> {
        std::fs::read_to_string(self.last_run.as_ref()?).ok()
    }

    /// Before the lock is written: a crash in between leaves a record of a lock that was never there.
    fn remember_this_run(&self) {
        if let Some(record) = &self.last_run {
            if self.last_run().as_deref() != Some(&self.instance_id) {
                if let Err(e) = super::write_atomic(record, self.instance_id.as_bytes()) {
                    eprintln!("vault: couldn't note which run of PM took the lock: {e}");
                }
            }
        }
    }
}

/// A second instance's request that the active one hand over the baton.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BatonRequest {
    pub requester_instance: String,
    pub requested_at_ms: u64,
    /// The newest store its maker's PM can open ([`crate::db::newest_store`]). A build from before this
    /// (3.235.1 and older) doesn't say, and can't open one that a build with it has opened.
    #[serde(default)]
    pub opens: Option<usize>,
}

impl BatonRequest {
    /// Whether its maker could open the store as this PM leaves it. One that can't would take the lock all
    /// the same, and a build that doesn't say so keeps it, trying again and again, with everybody shut out.
    /// So its request is as good as none, and the person in front of this PM is told.
    pub(crate) fn can_open_it(&self) -> bool {
        self.opens
            .is_some_and(|newest| newest >= crate::db::newest_store())
    }
}

/// The active instance's acknowledgement that it has released.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BatonAck {
    pub by_instance: String,
    pub released_at_ms: u64,
}

/// What a starting instance should do, given the lock it found in the folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Standing {
    /// No lockfile — acquire it freely.
    Free,
    /// The lockfile is already ours (same instance id).
    Owned,
    /// Another instance holds it with a fresh heartbeat — must hand off (prompt the user).
    HeldByLive(LockFile),
    /// Another instance's lock is stale (it likely crashed) — offer a warned force-take.
    HeldByStale(LockFile),
}

/// Current epoch milliseconds (0 on the impossible pre-1970 clock).
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// A fresh random instance id for this process run.
pub fn new_instance_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub(super) fn lock_path(vault_root: &Path) -> PathBuf {
    vault_root.join(LOCK_FILE)
}
fn request_path(vault_root: &Path) -> PathBuf {
    vault_root.join(REQUEST_FILE)
}
fn ack_path(vault_root: &Path) -> PathBuf {
    vault_root.join(ACK_FILE)
}

fn json_of<T: Serialize>(path: &Path, value: &T) -> Result<Vec<u8>> {
    serde_json::to_vec_pretty(value)
        .map_err(|e| Error::Other(format!("could not encode {}: {e}", path.display())))
}

/// Never seen half-written, by another PM or after a power cut ([`super::replace_file`]). The folder isn't
/// flushed: there is a heartbeat every few seconds, and the one before will do.
fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    super::replace_file(path, &json_of(path, value)?)?;
    Ok(())
}

fn read_if_there(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// A request or an answer to one. One that can't be made sense of asks for nothing.
fn read_note<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    Ok(read_if_there(path)?.and_then(|bytes| serde_json::from_slice(&bytes).ok()))
}

fn remove_if_exists(path: &Path) -> Result<()> {
    Ok(gone_by_now(std::fs::remove_file(path))?)
}

/// [`remove_if_exists`], tried again for a moment ([`patiently`]). Only for a file that is to go whoever
/// wrote it: by the next try somebody else's can be there. So never for the lock.
fn remove_patiently(path: &Path) -> Result<()> {
    Ok(gone_by_now(patiently(|| std::fs::remove_file(path)))?)
}

fn gone_by_now(removed: std::io::Result<()>) -> std::io::Result<()> {
    match removed {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

/// One step with a file that others may be at in the same instant: Windows refuses it then, and it is tried
/// again for a moment.
fn patiently<T>(mut step: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    super::once_it_is_free(|| {
        #[cfg(test)]
        if is_refused() {
            return Err(std::io::ErrorKind::ResourceBusy.into());
        }
        step()
    })
}

/// What this PM has seen of somebody else's lock.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Watched {
    instance_id: String,
    beat: (u64, Option<u64>),
    /// It is of the last run of this very PM ([`Me::last_run`]).
    ours: bool,
    /// Its heartbeat has changed under our eyes: somebody was there.
    moved: bool,
    /// How long it hasn't, going by our own clock.
    still_for: Duration,
    looked_at: Instant,
    /// Nobody is expected to be there, and it hasn't been watched for long enough to know.
    unsure: bool,
}

/// One entry for each vault folder this process has looked at, and each `instance_id` it looked as (one,
/// outside the tests).
static WATCHED: Mutex<Option<HashMap<(PathBuf, String), Watched>>> = Mutex::new(None);

impl Watched {
    /// Look again: `lock` as it is now, `before` what the last look saw, `ours` whether it is known to be
    /// of our own last run.
    fn look(
        before: Option<Self>,
        lock: &LockFile,
        ours: bool,
        now_ms: u64,
        now: Instant,
    ) -> (Self, bool) {
        let before = before.filter(|b| b.instance_id == lock.instance_id);
        let (moved, still_for) = match &before {
            None => (false, Duration::ZERO),
            Some(b) if b.beat != lock.beat() => (true, Duration::ZERO),
            Some(b) => {
                let gap = now.saturating_duration_since(b.looked_at);
                (b.moved, b.still_for + gap.min(MOST_PER_LOOK))
            }
        };
        let mut seen = Self {
            instance_id: lock.instance_id.clone(),
            beat: lock.beat(),
            ours: ours || before.is_some_and(|b| b.ours),
            moved,
            still_for,
            looked_at: now,
            unsure: false,
        };
        let looks_old = lock.looks_old(now_ms);
        let gone = seen.is_gone(looks_old);
        seen.unsure = (looks_old || seen.ours) && !moved && !gone;
        (seen, gone)
    }

    /// Whether it has been still for long enough. How long that is depends on how likely it is that anybody
    /// is there, and only there do the clocks have a say.
    fn is_gone(&self, looks_old: bool) -> bool {
        let enough = match (self.moved, self.ours, looks_old) {
            (true, ..) | (false, false, false) => STALE_AFTER_SECS,
            // What our own crash left. A copy of our data folder that was made while that run was going
            // names it too, so it still has to look like one that ended.
            (false, true, true) => 0,
            (false, ..) => CONFIRM_SECS,
        };
        self.still_for >= Duration::from_secs(enough)
    }
}

/// Whether the holder of somebody else's `lock` has gone, going by every look so far, this one included.
/// Never for a lock over a half-changed vault, whoever has gone.
fn is_abandoned(
    vault_root: &Path,
    me: &str,
    last_run: Option<&str>,
    lock: &LockFile,
    (now_ms, now): (u64, Instant),
) -> bool {
    let mut all = WATCHED.lock().unwrap_or_else(PoisonError::into_inner);
    let all = all.get_or_insert_with(HashMap::new);
    let key = (vault_root.to_path_buf(), me.to_string());
    let ours = last_run == Some(&lock.instance_id);
    let (seen, gone) = Watched::look(all.remove(&key), lock, ours, now_ms, now);
    all.insert(key, seen);
    gone && !lock.half_changed
}

/// Whether the last look at the vault's lock ([`standing`]) couldn't tell yet: it looks like a crashed
/// PM's, and a few seconds of watching will show.
pub(crate) fn still_finding_out(vault_root: &Path, me: &str) -> bool {
    let all = WATCHED.lock().unwrap_or_else(PoisonError::into_inner);
    let key = (vault_root.to_path_buf(), me.to_string());
    all.as_ref()
        .and_then(|all| all.get(&key))
        .is_some_and(|seen| seen.unsure)
}

/// Refuse to open a vault whose lock says it is part-way through a change ([`LockFile::half_changed`]):
/// its files are in two keys, and whatever was written to it would be undone. Asked before any store is
/// opened. The one this run of PM is changing itself is never opened that way. A lock that says so is
/// written whole or not at all, so one that can't be made sense of isn't it.
pub(crate) fn refuse_half_changed(vault_root: &Path) -> Result<()> {
    let message = match read_lock(vault_root)? {
        Some(lock) if lock.half_changed => format!(
            "PM in the account {} is part-way through changing this vault, so it can't be opened from \
             anywhere else yet. If PM isn't open in that account, open it there: it puts the vault \
             right. Then try again here.",
            lock.profile
        ),
        _ => return Ok(()),
    };
    Err(Error::Vault(VaultFault {
        code: VaultFaultCode::HalfChanged,
        op: "open the vault".into(),
        path: Some(vault_root.display().to_string()),
        message,
    }))
}

/// For how many seconds nobody has written the lock file `lock` was read from, if our clock and its
/// writer's agree. One that can't be made sense of goes by the file's own time.
pub(crate) fn silent_secs(vault_root: &Path, lock: Option<&LockFile>) -> u64 {
    match lock {
        Some(lock) if lock.unreadable.is_none() => {
            now_ms().saturating_sub(lock.heartbeat_ms) / 1000
        }
        _ => std::fs::metadata(lock_path(vault_root))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .map_or(0, |ago| ago.as_secs()),
    }
}

/// Take away a lock file of somebody who isn't there any more, unless it has changed since it was `seen`.
pub(crate) fn take_away(vault_root: &Path, seen: Option<&LockFile>) -> Result<()> {
    if read_lock(vault_root).ok().flatten().as_ref() == seen {
        remove_if_exists(&lock_path(vault_root))?;
    }
    Ok(())
}

/// The lock file as it is now. An error is the folder's own trouble (this account may not read it, a share
/// has gone), which has its own way out; what is in the file never is one ([`LockFile::unreadable`]).
pub fn read_lock(vault_root: &Path) -> Result<Option<LockFile>> {
    lock_in(vault_root, read_if_there)
}

/// [`read_lock`], tried again for a moment ([`patiently`]). For whoever is about to take the vault, or just
/// has, and not for the ticks: where this account may not read it, each of them would wait.
pub(crate) fn read_lock_patiently(vault_root: &Path) -> Result<Option<LockFile>> {
    lock_in(vault_root, |path| patiently(|| read_if_there(path)))
}

fn lock_in(
    vault_root: &Path,
    read: impl FnOnce(&Path) -> std::io::Result<Option<Vec<u8>>>,
) -> Result<Option<LockFile>> {
    let path = lock_path(vault_root);
    let bytes = read(&path).map_err(crate::error::io_at("see who has the vault open", &path))?;
    Ok(bytes.map(|bytes| LockFile::from_bytes(&bytes)))
}

/// Whether the lock is `my_instance_id`'s, as [`Standing::Owned`] says it, for whoever has just taken it.
pub(crate) fn is_still_with(vault_root: &Path, my_instance_id: &str) -> Result<bool> {
    let now = read_lock_patiently(vault_root)?;
    Ok(now.is_some_and(|now| now.instance_id == my_instance_id))
}

/// Classify the current standing of the vault folder for `my_instance_id`. Somebody else's lock counts as
/// held until it has been watched for long enough ([`Watched`]), so whoever waits for it asks again and
/// again.
pub fn standing(vault_root: &Path, my_instance_id: &str) -> Result<Standing> {
    standing_at(vault_root, my_instance_id, None, clocks())
}

/// [`standing`], for a PM about to open the vault: the lock its own last run left is known for that, by
/// this look and the ones that follow.
pub(crate) fn standing_for(vault_root: &Path, me: &Me) -> Result<Standing> {
    let there = read_lock_patiently(vault_root)?;
    let last_run = me.last_run();
    Ok(standing_of(
        there,
        vault_root,
        &me.instance_id,
        last_run.as_deref(),
        clocks(),
    ))
}

/// Whether anybody writes the lock file while we look, for as long as a holder ever leaves between two
/// heartbeats. For a lock that never goes stale, whoever has gone. Blocking.
pub(crate) fn is_being_written(vault_root: &Path) -> Result<bool> {
    let first = read_lock(vault_root)?;
    for _ in 0..CONFIRM_SECS {
        let_time_pass(Duration::from_secs(1));
        if read_lock(vault_root)? != first {
            return Ok(true);
        }
    }
    Ok(false)
}

/// [`standing`], looked at again and again until it is certain, for somebody who has asked and is waiting:
/// whether the holder is there shows by the next heartbeat, or by there being none. Blocking, for as long
/// as [`STALE_AFTER_SECS`].
pub(crate) fn standing_for_sure(vault_root: &Path, my_instance_id: &str) -> Result<Standing> {
    let mut first = None;
    loop {
        // A holder can be at its lock at any of these looks.
        let there = read_lock_patiently(vault_root)?;
        let now = standing_of(there, vault_root, my_instance_id, None, clocks());
        let Standing::HeldByLive(holder) = &now else {
            return Ok(now);
        };
        let beat = (holder.instance_id.clone(), holder.beat());
        if holder.half_changed || *first.get_or_insert_with(|| beat.clone()) != beat {
            return Ok(now);
        }
        let_time_pass(Duration::from_secs(1));
    }
}

#[cfg(not(test))]
fn let_time_pass(time: Duration) {
    std::thread::sleep(time);
}

/// A test doesn't wait: for its thread it is later from then on, and what others do meanwhile is done
/// ([`MEANWHILE`]).
#[cfg(test)]
pub(crate) fn let_time_pass(time: Duration) {
    LATER.set(LATER.get() + time);
    if let Some(mut others) = MEANWHILE.take() {
        others();
        MEANWHILE.set(Some(others));
    }
}

#[cfg(test)]
thread_local! {
    static LATER: std::cell::Cell<Duration> = const { std::cell::Cell::new(Duration::ZERO) };
    pub(crate) static MEANWHILE: std::cell::RefCell<Option<Box<dyn FnMut()>>> =
        const { std::cell::RefCell::new(None) };
}

/// Somebody else's PM has the vault at `root` and goes on saying so while this thread's time passes.
#[cfg(test)]
pub(crate) fn somebody_goes_on_beating(root: &Path) {
    let root = root.to_path_buf();
    MEANWHILE.set(Some(Box::new(move || {
        if let Ok(Some(mut lock)) = read_lock(&root) {
            lock.heartbeat_ms += 1000;
            write_lock(&root, &lock).unwrap();
        }
    })));
}

/// The two clocks, the wall's and our own.
fn clocks() -> (u64, Instant) {
    #[cfg(test)]
    let later = LATER.get();
    #[cfg(not(test))]
    let later = Duration::ZERO;
    (now_ms() + later.as_millis() as u64, Instant::now() + later)
}

/// [`standing`], with what our clocks say passed in, and the last run of this PM if that is known.
pub(crate) fn standing_at(
    vault_root: &Path,
    my_instance_id: &str,
    last_run: Option<&str>,
    clocks: (u64, Instant),
) -> Result<Standing> {
    let there = read_lock(vault_root)?;
    Ok(standing_of(
        there,
        vault_root,
        my_instance_id,
        last_run,
        clocks,
    ))
}

fn standing_of(
    there: Option<LockFile>,
    vault_root: &Path,
    my_instance_id: &str,
    last_run: Option<&str>,
    clocks: (u64, Instant),
) -> Standing {
    match there {
        None => Standing::Free,
        Some(lock) if lock.instance_id == my_instance_id => Standing::Owned,
        Some(lock) if is_abandoned(vault_root, my_instance_id, last_run, &lock, clocks) => {
            Standing::HeldByStale(lock)
        }
        Some(lock) => Standing::HeldByLive(lock),
    }
}

/// Take the lock, from `gone` if there is one (a holder [`standing`] found to have gone). `None` when
/// somebody else was faster. Whoever wants the vault then looks again, as if for the first time.
///
/// A new file is linked into place, which fails when there is one already. An old one is first moved away,
/// which only one can do. (Some systems, Windows for one, move the file they have found, by whatever name
/// that goes by then, so a second one can move it on from where the first put it. Whoever finds it gone
/// from there gives way, and the link decides between the others.) That leaves two ways for two to think
/// they have it: a file system that can't link files, where two can see that there is none and the last one
/// has it, and one who is so slow between looking at the old file and moving it that it is the next one's by
/// then (it is put back, unless a third has come). So whoever takes it looks whether it is still its own
/// before it opens the store and again after, and its first heartbeat is due at once.
///
/// Windows refuses a step while somebody else is at the same file, so each is tried again for a moment
/// ([`patiently`]). The old file is looked at again before each try to move it: by then it can be the next
/// one's.
pub(crate) fn take(
    vault_root: &Path,
    me: &Me,
    gone: Option<&LockFile>,
) -> Result<Option<LockFile>> {
    let path = lock_path(vault_root);
    let mine = |what: &str| vault_root.join(format!("{LOCK_FILE}.{}.{what}.tmp", me.instance_id));
    if let Some(gone) = gone {
        let aside = mine("old");
        let mut was_refused = false;
        let moved = patiently(|| {
            match read_if_there(&path)?.map(|bytes| LockFile::from_bytes(&bytes)) {
                Some(now) if now != *gone => return Ok(false),
                // Whoever was at it when we were refused has it.
                None if was_refused => return Ok(false),
                _ => {}
            }
            let moved = std::fs::rename(&path, &aside);
            #[cfg(test)]
            let moved = match WHILE_MOVING.take() {
                Some(meanwhile) => meanwhile(moved),
                None => moved,
            };
            was_refused = moved.is_err();
            moved.map(|()| true)
        });
        match moved {
            Ok(false) => return Ok(None),
            Ok(true) => {
                let was = patiently(|| std::fs::read(&aside));
                let was = was.map(|bytes| LockFile::from_bytes(&bytes));
                if was.is_ok_and(|was| was == *gone) {
                    remove_patiently(&aside)?;
                } else {
                    // Somebody has taken it since we looked, or has moved it on from where we put it.
                    put_there(&aside, &path)?;
                    return Ok(None);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) if read_lock_patiently(vault_root)?.as_ref() != Some(gone) => return Ok(None),
            Err(e) => return Err(e.into()),
        }
    }
    me.remember_this_run();
    let (lock, new) = (LockFile::new(me), mine("new"));
    write_json(&new, &lock)?;
    if !put_there(&new, &path)? {
        return Ok(None);
    }
    // What was asked of whoever had it before is over. A writer starts clean, or a request left by somebody
    // who has gone would have the vault handed to nobody.
    if let Err(e) = clear_baton_files(vault_root) {
        let _ = release(vault_root, &me.instance_id);
        return Err(e);
    }
    Ok(Some(lock))
}

/// Give the file at `from` the name `to`, if nothing has it. Whether it has it now; `from` is gone either
/// way, and may have been already. Where files can't be linked it is moved there, and then replaces what
/// somebody else puts there at that very moment.
fn put_there(from: &Path, to: &Path) -> Result<bool> {
    let linked = patiently(|| std::fs::hard_link(from, to));
    let there_already = matches!(&linked, Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists);
    if linked.is_err() && !there_already {
        let moved = patiently(|| {
            // Neither end is in the way, so it is the file system that can't.
            let cannot_link = from.exists() && !to.exists();
            if cannot_link {
                std::fs::rename(from, to)?;
            }
            Ok(cannot_link)
        })?;
        if moved {
            return Ok(true);
        }
    }
    remove_patiently(from)?;
    Ok(linked.is_ok())
}

/// The lock on the vault, whoever has it, for a test.
#[cfg(test)]
pub fn acquire(vault_root: &Path, instance_id: &str, profile: &str) -> Result<LockFile> {
    let lock = LockFile::new(&Me::for_tests(instance_id, profile));
    write_lock(vault_root, &lock)?;
    Ok(lock)
}

#[cfg(test)]
impl Me {
    pub fn for_tests(instance_id: &str, profile: &str) -> Self {
        Self {
            instance_id: instance_id.to_string(),
            profile: profile.to_string(),
            last_run: None,
        }
    }
}

#[cfg(test)]
fn write_lock(vault_root: &Path, lock: &LockFile) -> Result<()> {
    write_json(&lock_path(vault_root), lock)
}

/// The result of a heartbeat [`refresh`]: did we still own the lockfile, or did another
/// instance take it while we were Active? The caller relinquishes on the latter rather than
/// clobbering the new owner — a blind overwrite would leave two Active writers on one vault.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefreshOutcome {
    /// The lockfile was still ours (or absent, and nobody can have had it since); the heartbeat was
    /// written.
    Refreshed,
    /// A *different* instance owns the lockfile now, or may have owned it since our last heartbeat; we did
    /// NOT write. Carries the new owner's lockfile so the caller can name it in the curtain, or one that
    /// names nobody ([`LockFile::account`]).
    LostOwnership(LockFile),
}

/// Refresh our heartbeat (called on the heartbeat interval while active). Re-reads the
/// lockfile FIRST and only writes if it is still ours: a plain overwrite would clobber a new
/// owner that legitimately force-took the vault while this instance was suspended past the
/// stale threshold, leaving two Active writers on one folder (split-brain; WAL corruption on
/// a share — B1-1).
///
/// A missing file means no competing owner, and so does one that can't be made sense of, so we write ours
/// again. But not when our last heartbeat is long enough ago for somebody to have taken the vault
/// ([`CONFIRM_SECS`]): whoever closes PM takes their lock away with them, and what they did in the vault,
/// this PM's open store knows nothing of. They may have moved it or changed its key.
///
/// `lock` keeps the time of the last heartbeat that was really written: on a share that had gone from here
/// the others saw none of those that failed.
///
/// Its folder is flushed as well while it says that the vault is half-changed, and when it stops saying so:
/// after a power cut that has to be as the journal beside it has it ([`super::migrate`]).
pub fn refresh(vault_root: &Path, lock: &mut LockFile) -> Result<RefreshOutcome> {
    let path = lock_path(vault_root);
    let flush = std::cell::Cell::new(lock.half_changed);
    // Who has it instead of us.
    let look = || -> Result<Option<LockFile>> {
        let current = read_lock(vault_root)?;
        let is_ours = match &current {
            Some(now) if now.unreadable.is_none() => now.instance_id == lock.instance_id,
            _ => !lock.may_have_been_taken(now_ms()),
        };
        if is_ours {
            flush.set(flush.get() || current.is_some_and(|now| now.half_changed));
            return Ok(None);
        }
        Ok(Some(
            current.unwrap_or_else(|| LockFile::of_nobody_known(None)),
        ))
    };
    if let Some(theirs) = look()? {
        return Ok(RefreshOutcome::LostOwnership(theirs));
    }
    let next = LockFile {
        heartbeat_ms: now_ms(),
        ..lock.clone()
    };
    let new = super::write_beside(&path, &json_of(&path, &next)?)?;
    #[cfg(test)]
    if let Some(meanwhile) = WHILE_WRITING.take() {
        meanwhile();
    }
    // Looked at again right before the new file takes the old one's place: writing it can stall on a share
    // for long enough to lose the vault, and it would take the place of theirs.
    let lost = look();
    if !matches!(lost, Ok(None)) {
        let _ = std::fs::remove_file(&new);
    }
    if let Some(theirs) = lost? {
        return Ok(RefreshOutcome::LostOwnership(theirs));
    }
    super::put_in_place(&new, &path)?;
    if flush.get() {
        super::flush_the_rename(&path);
    }
    *lock = next;
    Ok(RefreshOutcome::Refreshed)
}

#[cfg(test)]
thread_local! {
    /// What others do while the next heartbeat is on its way to the disk.
    static WHILE_WRITING: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    /// And right after the next [`take`] has moved an old lock file away, or tried to. Told how that went,
    /// it says how [`take`] is to find that it went.
    static WHILE_MOVING: std::cell::RefCell<Option<WhileMoving>> =
        const { std::cell::RefCell::new(None) };
    /// How many more tries of [`patiently`] go through before one is refused.
    pub(crate) static REFUSED_AFTER: std::cell::Cell<Option<usize>> =
        const { std::cell::Cell::new(None) };
}

#[cfg(test)]
type WhileMoving = Box<dyn FnOnce(std::io::Result<()>) -> std::io::Result<()>>;

#[cfg(test)]
fn is_refused() -> bool {
    let after = REFUSED_AFTER.get();
    REFUSED_AFTER.set(after.and_then(|tries| tries.checked_sub(1)));
    after == Some(0)
}

/// Release the lock, but only if it is still ours — never delete another instance's lock.
pub fn release(vault_root: &Path, instance_id: &str) -> Result<()> {
    if let Some(lock) = read_lock(vault_root)? {
        if lock.instance_id == instance_id {
            remove_if_exists(&lock_path(vault_root))?;
            // What it said about the vault goes for good, before the journal behind it does.
            #[cfg(unix)]
            if lock.half_changed {
                let _ = super::sync_folder(vault_root);
            }
            super::a_moment();
        }
    }
    Ok(())
}

// --- baton request / ack (cross-process hand-off signalling) ---

/// A second instance asks the active one to hand over, or says again that it is still there.
///
/// Stamped with the holder's time when that is ahead of ours: a holder from before requests were judged by
/// their changing compares the stamp with its own clock, and would never see one from a computer that is
/// 20 seconds behind. And never with the stamp our last one had, which is what says it is a new one.
pub fn request_baton(vault_root: &Path, requester_instance: &str) -> Result<()> {
    let holders = read_lock(vault_root)?.map_or(0, |lock| lock.heartbeat_ms);
    let last = read_request(vault_root)?
        .filter(|r| r.requester_instance == requester_instance)
        .map_or(0, |r| r.requested_at_ms);
    write_json(
        &request_path(vault_root),
        &BatonRequest {
            requester_instance: requester_instance.to_string(),
            requested_at_ms: now_ms().max(holders).max(last.saturating_add(1)),
            opens: Some(crate::db::newest_store()),
        },
    )
}

/// Take our request back, if it is still ours, so that nobody hands the vault to a PM that no longer wants
/// it, or has gone.
pub fn withdraw_request(vault_root: &Path, requester_instance: &str) -> Result<()> {
    match read_request(vault_root)? {
        Some(request) if request.requester_instance == requester_instance => {
            remove_if_exists(&request_path(vault_root))
        }
        _ => Ok(()),
    }
}

/// What the writer has seen of the requests filed with it.
#[derive(Debug, Clone)]
pub struct RequestWatch {
    seen: Option<BatonRequest>,
    /// When it was first seen, on our own clock, and whether it was new then.
    since: Instant,
    new: bool,
    /// When we last looked, on the wall clock: the one that goes on while the computer sleeps. Only ever
    /// compared with itself.
    looked_ms: Option<u64>,
}

impl Default for RequestWatch {
    fn default() -> Self {
        Self {
            seen: None,
            since: Instant::now(),
            new: false,
            looked_ms: None,
        }
    }
}

impl RequestWatch {
    /// For a writer that has just cleared the folder of requests: the next one is new.
    pub fn from_a_clean_folder(now_ms: u64) -> Self {
        Self {
            looked_ms: Some(now_ms),
            ..Self::default()
        }
    }

    /// Whether `request`, as it is now, is one to answer: somebody else's that turned up, or was renewed,
    /// while this writer was looking, less than [`REQUEST_TTL_SECS`] ago. The first one found after a
    /// sleep may be from hours before, so for that one the clocks have to do, until it is renewed.
    pub fn counts(&mut self, request: Option<&BatonRequest>, now_ms: u64, now: Instant) -> bool {
        let looking = self
            .looked_ms
            .replace(now_ms)
            .is_some_and(|last| now_ms.abs_diff(last) <= LOOKED_LATELY_SECS * 1000);
        if request != self.seen.as_ref() {
            self.new = request.is_some_and(|r| looking || request_is_fresh(r, now_ms));
            self.since = now;
            self.seen = request.cloned();
        }
        let age = now.saturating_duration_since(self.since);
        self.seen.is_some() && self.new && age <= Duration::from_secs(REQUEST_TTL_SECS)
    }
}

/// What is asked for. Not everybody who asks can have it ([`BatonRequest::can_open_it`]).
pub fn read_request(vault_root: &Path) -> Result<Option<BatonRequest>> {
    read_note(&request_path(vault_root))
}

/// Whether a request looks recent by the clocks alone, which is all there is to go by the first time
/// ([`RequestWatch::counts`]), and all an older build ever goes by. A stale request is ignored so a crashed
/// requester (or a leftover request an `acquire` didn't clear) can't force the active writer to hand the
/// baton off to nobody.
pub fn request_is_fresh(req: &BatonRequest, now_ms: u64) -> bool {
    now_ms.saturating_sub(req.requested_at_ms) <= REQUEST_TTL_SECS * 1000
}

/// The active instance acknowledges it has released the lock.
pub fn ack_baton(vault_root: &Path, by_instance: &str) -> Result<()> {
    write_json(
        &ack_path(vault_root),
        &BatonAck {
            by_instance: by_instance.to_string(),
            released_at_ms: now_ms(),
        },
    )
}

pub fn read_ack(vault_root: &Path) -> Result<Option<BatonAck>> {
    read_note(&ack_path(vault_root))
}

/// Clear both hand-off files (after a completed hand-off or a force-take).
pub fn clear_baton_files(vault_root: &Path) -> Result<()> {
    remove_patiently(&request_path(vault_root))?;
    remove_patiently(&ack_path(vault_root))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lock_with_heartbeat(id: &str, heartbeat_ms: u64) -> LockFile {
        LockFile {
            instance_id: id.to_string(),
            profile: "tester".to_string(),
            pid: 1234,
            acquired_at_ms: heartbeat_ms,
            heartbeat_ms,
            half_changed: false,
            unreadable: None,
        }
    }

    /// Take the lock over from whoever has it.
    fn take_over(root: &Path, me: &Me) -> LockFile {
        let gone = read_lock(root).unwrap();
        take(root, me, gone.as_ref()).unwrap().unwrap()
    }

    /// Another PM, whose clock is `ahead_ms` from ours, and time as both live through it.
    struct Them {
        dir: tempfile::TempDir,
        ahead_ms: i64,
        started: (u64, Instant),
        secs: u64,
    }

    impl Them {
        fn new(ahead_secs: i64) -> Self {
            Self {
                dir: tempfile::tempdir().unwrap(),
                ahead_ms: ahead_secs * 1000,
                started: (now_ms(), Instant::now()),
                secs: 0,
            }
        }

        fn root(&self) -> &Path {
            self.dir.path()
        }

        fn ours(&self) -> (u64, Instant) {
            let (ms, at) = self.started;
            (ms + self.secs * 1000, at + Duration::from_secs(self.secs))
        }

        fn theirs(&self) -> u64 {
            self.ours().0.checked_add_signed(self.ahead_ms).unwrap()
        }

        fn beats(&self) {
            write_lock(self.root(), &lock_with_heartbeat("them", self.theirs())).unwrap();
        }

        fn asks(&self) -> BatonRequest {
            BatonRequest {
                requester_instance: "them".into(),
                requested_at_ms: self.theirs(),
                opens: None,
            }
        }

        fn standing(&self) -> Standing {
            standing_at(self.root(), "me", None, self.ours()).unwrap()
        }

        fn looks_live(&self) -> bool {
            matches!(self.standing(), Standing::HeldByLive(_))
        }

        /// Look every second, as a waiting PM about does, until `secs`. Live every time, except perhaps
        /// the last.
        fn looks_live_until(&mut self, secs: u64) -> bool {
            for second in self.secs + 1..secs {
                self.secs = second;
                assert!(self.looks_live(), "at {second} s");
            }
            self.secs = secs;
            self.looks_live()
        }
    }

    /// How far apart two computers' clocks are makes no difference: a holder that writes its heartbeats is
    /// there, and one that stopped is found out, about as soon as it ever was.
    #[test]
    fn a_holder_is_there_as_long_as_its_heartbeat_moves_whatever_its_clock_says() {
        for ahead in [-3 * 3600, -31, -20, 0, 31, 3 * 3600] {
            let mut them = Them::new(ahead);
            for second in 0..120 {
                them.secs = second;
                // Every eleven seconds: the interval and a tick.
                if second % 11 == 0 {
                    them.beats();
                }
                assert!(them.looks_live(), "{ahead} s ahead, at {second} s");
            }
            // It stopped at 110 s.
            them.secs = 110 + STALE_AFTER_SECS - 1;
            for second in 120..them.secs {
                them.secs = second;
                assert!(them.looks_live(), "{ahead} s ahead, at {second} s");
            }
            them.secs = 110 + STALE_AFTER_SECS + 1;
            assert!(!them.looks_live(), "{ahead} s ahead: gone for good");
        }
    }

    /// The first look at a lock is all a starting PM has. One that looks old is watched for a little while,
    /// not for as long as one that looks new, and it counts as held until that is over.
    #[test]
    fn an_old_lock_is_watched_briefly_at_a_first_look() {
        for age in [31, 3600, -3600] {
            let mut them = Them::new(-age);
            them.beats();
            for second in 0..CONFIRM_SECS {
                them.secs = second;
                assert!(them.looks_live(), "{age} s old, at {second} s");
                assert!(still_finding_out(them.root(), "me"));
            }
            them.secs = CONFIRM_SECS;
            assert!(matches!(them.standing(), Standing::HeldByStale(_)));
            assert!(!still_finding_out(them.root(), "me"));
        }
        // One that looks new is watched for longer: somebody may very well be there.
        let mut them = Them::new(0);
        them.beats();
        assert!(them.looks_live());
        for _ in 1..STALE_AFTER_SECS {
            assert!(them.looks_live_until(them.secs + 1));
            assert!(!still_finding_out(them.root(), "me"));
        }
        assert!(!them.looks_live_until(STALE_AFTER_SECS));
    }

    /// A share can take its time. The first look comes right after a heartbeat, and the next one arrives
    /// twelve seconds late.
    #[test]
    fn a_holder_whose_heartbeat_comes_late_is_still_there() {
        for ahead in [-3600, 0, 3600] {
            let mut them = Them::new(ahead);
            them.beats();
            assert!(them.looks_live());
            assert!(them.looks_live_until(11 + 12), "{ahead} s ahead");
            them.beats();
            assert!(them.looks_live());
            // It has been seen to write now, so the next one may take longer still.
            assert!(them.looks_live_until(11 + 12 + STALE_AFTER_SECS - 1));
        }
    }

    /// The computer slept for an hour right after the first look. On Windows our own clock went on
    /// meanwhile: that nobody wrote anything then says nothing.
    #[test]
    fn a_sleep_after_the_first_look_does_not_make_a_holder_gone() {
        for age in [0, 3600] {
            let mut them = Them::new(-age);
            them.beats();
            assert!(them.looks_live());
            them.secs = 3600;
            assert!(them.looks_live(), "{age} s old");
            // And watched for the rest of the time after that.
            assert!(them.looks_live_until(3600 + CONFIRM_SECS - 5 - 1));
        }
    }

    /// Cut short by a power cut, or never filled in: whoever left that isn't there, but somebody who still
    /// writes something like it is. It neither keeps everybody out for good nor lets anybody in at once.
    #[test]
    fn a_lock_that_makes_no_sense_is_watched_like_any_other() {
        for torn in ["", "\0\0\0\0", "{\"instance_id\": \"th"] {
            let mut them = Them::new(0);
            std::fs::write(lock_path(them.root()), torn).unwrap();
            assert!(them.looks_live());
            assert_eq!(
                read_lock(them.root()).unwrap().unwrap().account(),
                None,
                "nobody to name"
            );
            refuse_half_changed(them.root()).unwrap();
            assert!(them.looks_live_until(20));
            std::fs::write(lock_path(them.root()), "something else").unwrap();
            assert!(them.looks_live());
            assert!(them.looks_live_until(20 + STALE_AFTER_SECS - 1), "{torn:?}");
            them.secs += 1;
            let Standing::HeldByStale(gone) = them.standing() else {
                panic!("nobody ever gets in: {torn:?}");
            };
            // By the bytes it was found with, and only by one.
            let me = Me::for_tests("me", "Me");
            assert!(take(them.root(), &me, Some(&gone)).unwrap().is_some());
            assert_eq!(
                standing(them.root(), "me").unwrap(),
                Standing::Owned,
                "{torn:?}"
            );
        }
    }

    /// Its holder is there and writes it afresh. After a sleep it can't know whether somebody else has taken
    /// the vault, and the file is theirs, being written.
    #[test]
    fn a_holder_heals_a_lock_that_makes_no_sense() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut ours = acquire(root, "us", "Me").unwrap();
        std::fs::write(lock_path(root), "").unwrap();
        assert_eq!(refresh(root, &mut ours).unwrap(), RefreshOutcome::Refreshed);
        assert_eq!(standing(root, "us").unwrap(), Standing::Owned);

        std::fs::write(lock_path(root), "").unwrap();
        ours.heartbeat_ms -= 3_600_000;
        assert!(matches!(
            refresh(root, &mut ours).unwrap(),
            RefreshOutcome::LostOwnership(_)
        ));
        assert_eq!(std::fs::read(lock_path(root)).unwrap(), b"");
    }

    /// A request or an answer that makes no sense asks for nothing, and is in nobody's way.
    #[test]
    fn a_request_that_makes_no_sense_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(request_path(root), "{").unwrap();
        std::fs::write(ack_path(root), "").unwrap();
        assert_eq!(read_request(root).unwrap(), None);
        assert_eq!(read_ack(root).unwrap(), None);
        withdraw_request(root, "me").unwrap();
        request_baton(root, "me").unwrap();
        assert!(read_request(root).unwrap().is_some());
    }

    /// However many try at the same moment, one gets the vault: with no lock there, or one of somebody who
    /// has gone.
    #[test]
    fn of_many_who_take_the_lock_at_once_one_gets_it() {
        let mut more_than_one = 0;
        for left in [false, true] {
            for _ in 0..50 {
                let dir = tempfile::tempdir().unwrap();
                let root = dir.path();
                let gone = left.then(|| acquire(root, "gone", "Ghost").unwrap());
                let start = std::sync::Barrier::new(4);
                let got = std::thread::scope(|threads| {
                    let tries: Vec<_> = (0..4)
                        .map(|n| {
                            let (start, gone) = (&start, gone.as_ref());
                            threads.spawn(move || {
                                let me = Me::for_tests(&format!("n{n}"), "Me");
                                start.wait();
                                take(root, &me, gone).unwrap()
                            })
                        })
                        .collect();
                    let tries = tries.into_iter().filter_map(|t| t.join().unwrap());
                    tries.collect::<Vec<_>>()
                });
                // The one whose it is now is who has it, and everybody else finds that out.
                let has_it = read_lock(root).unwrap().expect("somebody gets it");
                assert!(got.contains(&has_it), "{got:?}");
                more_than_one += usize::from(got.len() > 1);
                let left: Vec<_> = std::fs::read_dir(root).unwrap().collect();
                assert_eq!(left.len(), 1, "{left:?}");
            }
            // With nobody's there before, there is no way for two to think so at all.
            assert!(left || more_than_one == 0);
        }
        assert!(more_than_one < 10, "{more_than_one} of 50");
        // Somebody has come since the old one was looked at: theirs stays.
        let dir = tempfile::tempdir().unwrap();
        let gone = acquire(dir.path(), "gone", "Ghost").unwrap();
        let theirs = acquire(dir.path(), "them", "Ramit").unwrap();
        let me = Me::for_tests("me", "Me");
        assert_eq!(take(dir.path(), &me, Some(&gone)).unwrap(), None);
        assert_eq!(take(dir.path(), &me, None).unwrap(), None);
        assert_eq!(read_lock(dir.path()).unwrap(), Some(theirs));
    }

    /// Whichever step Windows refuses for a moment, because somebody else is at the same file, whoever takes
    /// the lock still gets it and leaves nothing else behind.
    #[test]
    fn a_step_that_is_refused_for_a_moment_is_tried_again() {
        for (left, steps) in [(false, 4), (true, 7)] {
            for after in 0..=steps {
                let dir = tempfile::tempdir().unwrap();
                let root = dir.path();
                let gone = left.then(|| acquire(root, "gone", "Ghost").unwrap());
                REFUSED_AFTER.set(Some(after));
                let ours = take(root, &Me::for_tests("me", "Me"), gone.as_ref());
                let was_refused = REFUSED_AFTER.take().is_none();
                assert_eq!(was_refused, after < steps, "{after} of {steps}");
                assert!(
                    ours.as_ref().is_ok_and(Option::is_some),
                    "{after}: {ours:?}"
                );
                assert_eq!(read_lock(root).unwrap(), ours.unwrap());
                assert_eq!(std::fs::read_dir(root).unwrap().count(), 1, "{after}");
            }
        }
    }

    /// Looking for as long as it takes isn't cut short by a look that comes while the holder writes.
    #[test]
    fn a_look_that_is_refused_for_a_moment_does_not_end_the_wait() {
        let dir = tempfile::tempdir().unwrap();
        let gone = acquire(dir.path(), "gone", "Ghost").unwrap();
        for after in [0, 3] {
            REFUSED_AFTER.set(Some(after));
            let now = standing_for_sure(dir.path(), &format!("me{after}")).unwrap();
            assert_eq!(REFUSED_AFTER.take(), None, "{after}");
            assert_eq!(now, Standing::HeldByStale(gone.clone()));
        }
    }

    /// The move is refused because somebody else is at the old lock, and by the next try it is theirs, or
    /// they have moved it and theirs is on its way. Neither is taken from them.
    #[test]
    fn a_move_that_was_refused_leaves_what_has_come_since() {
        for theirs_is_there in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().to_path_buf();
            let gone = acquire(&root, "gone", "Ghost").unwrap();
            let (path, aside) = (lock_path(&root), root.join("vault.lock.me.old.tmp"));
            WHILE_MOVING.set(Some(Box::new(move |moved| {
                moved.unwrap();
                std::fs::remove_file(aside).unwrap();
                if theirs_is_there {
                    acquire(path.parent().unwrap(), "them", "Ramit").unwrap();
                }
                WHILE_MOVING.set(Some(Box::new(|_| panic!("moved again"))));
                Err(std::io::ErrorKind::ResourceBusy.into())
            })));
            let ours = take(&root, &Me::for_tests("me", "Me"), Some(&gone)).unwrap();
            WHILE_MOVING.take();
            assert_eq!(ours, None);
            let has_it = read_lock(&root).unwrap().map(|lock| lock.instance_id);
            assert_eq!(has_it.as_deref(), theirs_is_there.then_some("them"));
            let left = std::fs::read_dir(&root).unwrap().count();
            assert_eq!(left, usize::from(theirs_is_there));
        }
    }

    /// What Windows lets happen when two take the lock of somebody who has gone: the second moves the file
    /// on from where the first put it, or has its move refused. One of them goes on, and the other gives
    /// way. It isn't told that something is wrong.
    #[test]
    fn whoever_finds_the_old_lock_moved_on_gives_way() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let (me, them) = (Me::for_tests("me", "Me"), Me::for_tests("them", "Ramit"));
        let aside = root.join("vault.lock.me.old.tmp");
        let gone = acquire(&root, "gone", "Ghost").unwrap();
        let (from, to) = (aside.clone(), root.join("vault.lock.them.old.tmp"));
        WHILE_MOVING.set(Some(Box::new(move |moved| {
            std::fs::rename(from, to).unwrap();
            moved
        })));
        assert_eq!(take(&root, &me, Some(&gone)).unwrap(), None);
        assert_eq!(read_lock(&root).unwrap(), None, "left to the other one");
        assert!(!aside.exists());

        // The move is refused, and theirs is there by then. A folder in the way refuses it here.
        std::fs::create_dir(&aside).unwrap();
        let gone = acquire(&root, "gone", "Ghost").unwrap();
        let (their_root, before) = (root.clone(), gone.clone());
        WHILE_MOVING.set(Some(Box::new(move |moved| {
            assert!(take(&their_root, &them, Some(&before)).unwrap().is_some());
            moved
        })));
        assert_eq!(take(&root, &me, Some(&gone)).unwrap(), None);
        let theirs = read_lock(&root).unwrap().unwrap();
        assert_eq!(theirs.instance_id, "them");
        // Nobody else was there, so what refused it is the folder's own trouble.
        take(&root, &me, Some(&theirs)).unwrap_err();
        assert_eq!(read_lock(&root).unwrap(), Some(theirs));
    }

    /// The computer slept, and so did both PMs. The one that wakes first doesn't take the other for gone.
    #[test]
    fn a_holder_that_slept_beside_us_gets_to_say_so() {
        let mut them = Them::new(0);
        them.beats();
        assert!(them.looks_live());
        them.secs = 10;
        them.beats();
        assert!(them.looks_live());
        them.secs = 3600;
        assert!(them.looks_live(), "asleep for an hour");
        them.beats();
        them.secs = 3602;
        assert!(them.looks_live());
    }

    /// A request is answered when it turns up while the writer is looking, whatever the time on it, and for
    /// as long as it is renewed.
    #[test]
    fn a_request_counts_while_it_is_new_whatever_its_clock_says() {
        for ahead in [-3 * 3600, -21, 0, 21, 3 * 3600] {
            let mut them = Them::new(ahead);
            let mut watch = RequestWatch::from_a_clean_folder(them.ours().0);
            let look = |watch: &mut RequestWatch, them: &Them, request: Option<&BatonRequest>| {
                let (now_ms, now) = them.ours();
                watch.counts(request, now_ms, now)
            };
            them.secs = 1;
            assert!(!look(&mut watch, &them, None));
            let mut request = them.asks();
            // Renewed every ten seconds while its maker waits, then not any more.
            for second in 2..80 {
                them.secs = second;
                if second % 10 == 0 && second <= 40 {
                    request = them.asks();
                }
                assert_eq!(
                    look(&mut watch, &them, Some(&request)),
                    second <= 40 + REQUEST_TTL_SECS,
                    "{ahead} s ahead, at {second} s"
                );
            }
        }
    }

    /// What a writer finds when it wakes may be hours old, and its maker long gone.
    #[test]
    fn a_request_from_before_a_sleep_has_to_be_renewed() {
        let mut them = Them::new(0);
        let mut watch = RequestWatch::from_a_clean_folder(them.ours().0);
        them.secs = 60;
        let old = them.asks();
        // Asleep from just after the start: our own clock stood still, as it does on some systems.
        them.secs = 7200;
        let (now_ms, _) = them.ours();
        let now = them.started.1 + Duration::from_secs(2);
        assert!(!watch.counts(Some(&old), now_ms, now));
        assert!(!watch.counts(Some(&old), now_ms + 1500, now));
        let renewed = them.asks();
        assert!(watch.counts(Some(&renewed), now_ms + 3000, now));
    }

    /// A holder of an older build compares a request with its own clock, so one from a computer whose clock
    /// is behind is stamped with the holder's. A renewed one never looks like the one before.
    #[test]
    fn a_request_is_stamped_so_that_an_older_holder_sees_it() {
        let mut them = Them::new(3600);
        them.beats();
        request_baton(them.root(), "me").unwrap();
        them.secs = 5;
        let first = read_request(them.root()).unwrap().unwrap();
        assert!(request_is_fresh(&first, them.theirs()));
        request_baton(them.root(), "me").unwrap();
        assert_ne!(read_request(them.root()).unwrap().unwrap(), first);
    }

    #[test]
    fn a_request_is_withdrawn_by_its_maker_only() {
        let dir = tempfile::tempdir().unwrap();
        withdraw_request(dir.path(), "me").unwrap();
        request_baton(dir.path(), "me").unwrap();
        withdraw_request(dir.path(), "them").unwrap();
        assert!(read_request(dir.path()).unwrap().is_some());
        withdraw_request(dir.path(), "me").unwrap();
        assert!(read_request(dir.path()).unwrap().is_none());
    }

    /// PM crashed, or the computer was switched off under it, and is started again on the same data folder.
    /// How long it is until the lock its last run left can be taken, `after_secs` later.
    fn waits_for_its_last_run(after_secs: u64, change: impl Fn(&Path, &mut LockFile)) -> u64 {
        let data = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let run = |instance: &str| Me {
            last_run: Some(data.path().join("last-run")),
            ..Me::for_tests(instance, "Me")
        };
        let mut lock = take(vault.path(), &run("before"), None).unwrap().unwrap();
        change(data.path(), &mut lock);
        write_lock(vault.path(), &lock).unwrap();
        let last_run = run("now").last_run();
        // From when the lock says it was written: a millisecond more would make it a second less.
        let (now_ms, now) = (lock.heartbeat_ms, Instant::now());
        (0..=60)
            .find(|secs| {
                let secs = after_secs + secs;
                let clocks = (now_ms + secs * 1000, now + Duration::from_secs(secs));
                let found = standing_at(vault.path(), "now", last_run.as_deref(), clocks);
                matches!(found.unwrap(), Standing::HeldByStale(_))
            })
            .unwrap_or(u64::MAX)
    }

    #[test]
    fn what_the_last_run_of_this_pm_left_is_known_for_ours() {
        assert_eq!(waits_for_its_last_run(60, |_, _| {}), 0);
        // One that looks as if it had been written a moment ago may be another computer's, whose data
        // folder this one is a copy of.
        assert_eq!(waits_for_its_last_run(2, |_, _| {}), CONFIRM_SECS);
        assert_eq!(
            waits_for_its_last_run(60, |_, lock| lock.half_changed = true),
            u64::MAX,
            "for the recovery, not for this"
        );
    }

    /// A restored home or a copy for a new computer brings the record along, but not from the run that is
    /// going there now.
    #[test]
    fn a_copy_of_the_data_folder_does_not_take_a_live_vault() {
        let since = |data: &Path, _: &mut LockFile| {
            std::fs::write(data.join("last-run"), "an older run").unwrap();
        };
        // Until it looks old as well.
        assert_eq!(waits_for_its_last_run(2, since), STALE_AFTER_SECS + 1 - 2);
        assert_eq!(waits_for_its_last_run(60, since), CONFIRM_SECS);
    }

    /// Whoever has gone, a half-changed vault is nobody else's to take or to open: only the account that
    /// was changing it has what puts it back. An older build's lock, which says nothing, reads as before.
    #[test]
    fn a_half_changed_vault_never_goes_stale_and_is_not_opened() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut lock = acquire(root, "them", "Ramit").unwrap();
        assert!(refuse_half_changed(root).is_ok());
        // Looked at every second for `mins` minutes.
        let start = (now_ms(), Instant::now());
        let after = |mins: u64| {
            let look = |secs| {
                let clocks = (start.0 + secs * 1000, start.1 + Duration::from_secs(secs));
                standing_at(root, "me", None, clocks)
            };
            for secs in (mins - 1) * 60..mins * 60 {
                look(secs).unwrap();
            }
            look(mins * 60)
        };
        assert!(matches!(after(1).unwrap(), Standing::HeldByStale(_)));
        assert!(!std::fs::read_to_string(lock_path(root))
            .unwrap()
            .contains("half_changed"));

        lock.half_changed = true;
        refresh(root, &mut lock).unwrap();
        for mins in 2..9 {
            assert!(matches!(after(mins).unwrap(), Standing::HeldByLive(_)));
        }
        let Err(Error::Vault(fault)) = refuse_half_changed(root) else {
            panic!("it would be opened");
        };
        assert_eq!(fault.code, VaultFaultCode::HalfChanged);
        assert!(fault.message.contains("Ramit"), "{}", fault.message);

        std::fs::remove_file(lock_path(root)).unwrap();
        refuse_half_changed(root).unwrap();
    }

    /// What a lock says of the vault is on disk before the next step of the change, and so is that it no
    /// longer says it. After an ordinary heartbeat the folder isn't flushed: there is one every few seconds.
    #[cfg(unix)]
    #[test]
    fn the_word_in_a_lock_is_flushed() {
        use crate::vault::SYNCED;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut lock = acquire(root, "me", "Me").unwrap();
        let mut flushes = |half_changed| {
            SYNCED.with_borrow_mut(Vec::clear);
            lock.half_changed = half_changed;
            refresh(root, &mut lock).unwrap();
            SYNCED.with_borrow(|seen| seen.contains(&root.to_path_buf()))
        };
        assert!(!flushes(false));
        assert!(flushes(true) && flushes(true));
        assert!(flushes(false));
        assert!(!flushes(false));
        assert!(flushes(true));
        SYNCED.with_borrow_mut(Vec::clear);
        release(root, "me").unwrap();
        assert!(SYNCED.with_borrow(|seen| seen.contains(&root.to_path_buf())));
    }

    /// Only the very lock somebody looked at is taken away: its holder may have come back since.
    #[test]
    fn a_lock_that_has_changed_is_not_taken_away() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let seen = acquire(root, "them", "Ramit").unwrap();
        let mut back = seen.clone();
        back.heartbeat_ms += 1;
        std::fs::write(lock_path(root), serde_json::to_vec(&back).unwrap()).unwrap();
        take_away(root, Some(&seen)).unwrap();
        take_away(root, None).unwrap();
        assert_eq!(read_lock(root).unwrap().as_ref(), Some(&back));
        take_away(root, Some(&back)).unwrap();
        assert_eq!(read_lock(root).unwrap(), None);
    }

    #[test]
    fn request_freshness_uses_the_ttl() {
        let now = 1_000_000;
        let recent = BatonRequest {
            opens: None,
            requester_instance: "b".into(),
            requested_at_ms: now - 5_000, // 5s ago
        };
        let abandoned = BatonRequest {
            opens: None,
            requester_instance: "b".into(),
            requested_at_ms: now - (REQUEST_TTL_SECS * 1000 + 1),
        };
        assert!(request_is_fresh(&recent, now));
        assert!(!request_is_fresh(&abandoned, now));
    }

    #[test]
    fn acquire_read_release_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(standing(root, "me").unwrap(), Standing::Free);
        let lock = acquire(root, "me", "Alice").unwrap();
        assert_eq!(read_lock(root).unwrap().as_ref(), Some(&lock));
        assert_eq!(standing(root, "me").unwrap(), Standing::Owned);
        release(root, "me").unwrap();
        assert_eq!(read_lock(root).unwrap(), None);
    }

    #[test]
    fn release_never_deletes_another_instances_lock() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let other = acquire(root, "other", "Bob").unwrap();
        // We try to release, but it isn't ours — the lock must remain.
        release(root, "me").unwrap();
        assert_eq!(read_lock(root).unwrap(), Some(other));
    }

    #[test]
    fn refresh_advances_the_heartbeat() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut lock = acquire(root, "me", "Alice").unwrap();
        let original = lock.heartbeat_ms;
        lock.heartbeat_ms = original.saturating_sub(10_000); // pretend it's old
        assert_eq!(refresh(root, &mut lock).unwrap(), RefreshOutcome::Refreshed);
        assert!(lock.heartbeat_ms >= original);
        assert_eq!(
            read_lock(root).unwrap().unwrap().heartbeat_ms,
            lock.heartbeat_ms
        );
    }

    #[test]
    fn refresh_relinquishes_when_another_instance_took_the_lock() {
        // The split-brain guard (B1-1): while we were Active another profile force-took the
        // vault (wrote its own lockfile). Our next heartbeat must NOT overwrite it — it must
        // report lost ownership and leave the new owner's lockfile untouched, so we can step
        // back rather than run as a second Active writer.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut ours = acquire(root, "us", "Alice").unwrap();
        let theirs = take_over(root, &Me::for_tests("them", "Bob"));
        match refresh(root, &mut ours).unwrap() {
            RefreshOutcome::LostOwnership(owner) => assert_eq!(owner.instance_id, "them"),
            RefreshOutcome::Refreshed => panic!("must not reclaim another instance's lock"),
        }
        // The on-disk lock is still the new owner's — we did not clobber it.
        assert_eq!(read_lock(root).unwrap(), Some(theirs));
    }

    #[test]
    fn refresh_reacquires_when_the_lockfile_vanished() {
        // No competing owner (the file is simply gone) — re-acquire rather than curtain, so a
        // transient removal doesn't needlessly step us back.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut ours = acquire(root, "us", "Alice").unwrap();
        remove_if_exists(&lock_path(root)).unwrap();
        assert_eq!(refresh(root, &mut ours).unwrap(), RefreshOutcome::Refreshed);
        assert_eq!(read_lock(root).unwrap().unwrap().instance_id, "us");
    }

    /// Nobody can have taken the vault from a holder that wrote its last heartbeat less than
    /// [`CONFIRM_SECS`] ago. After that somebody can have been and gone.
    #[test]
    fn a_holder_that_was_quiet_for_long_does_not_put_its_lock_back() {
        for (secs, keeps_it) in [
            (CONFIRM_SECS - 1, true),
            (CONFIRM_SECS, false),
            (3600, false),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path();
            let mut ours = acquire(root, "us", "Alice").unwrap();
            ours.heartbeat_ms -= secs * 1000;
            take_over(root, &Me::for_tests("them", "Ramit"));
            release(root, "them").unwrap();
            let before = ours.clone();
            // As often as it looks.
            for _ in 0..2 {
                let RefreshOutcome::LostOwnership(theirs) = refresh(root, &mut ours).unwrap()
                else {
                    assert!(keeps_it, "after {secs} s");
                    continue;
                };
                assert!(!keeps_it, "after {secs} s");
                assert_eq!((theirs.account(), &ours), (None, &before));
                assert_eq!(read_lock(root).unwrap(), None);
            }
        }
    }

    /// The share was gone from here, but not from the others: none of the heartbeats that failed was one.
    #[cfg(unix)]
    #[test]
    fn a_heartbeat_that_fails_does_not_count() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let allow = |mode| {
            std::fs::set_permissions(root, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        let mut ours = acquire(root, "us", "Alice").unwrap();
        ours.heartbeat_ms -= CONFIRM_SECS * 1000;
        allow(0o500);
        let failed = refresh(root, &mut ours);
        allow(0o700);
        assert!(failed.is_err());
        take_over(root, &Me::for_tests("them", "Ramit"));
        release(root, "them").unwrap();
        assert!(matches!(
            refresh(root, &mut ours).unwrap(),
            RefreshOutcome::LostOwnership(_)
        ));
    }

    /// A heartbeat that is held up on its way to the disk, for as long as it takes somebody to find this PM
    /// gone. It doesn't take the place of theirs.
    #[test]
    fn a_heartbeat_that_was_held_up_does_not_take_the_vault_back() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let mut ours = acquire(&root, "us", "Alice").unwrap();
        let there = root.clone();
        WHILE_WRITING.set(Some(Box::new(move || {
            take_over(&there, &Me::for_tests("them", "Ramit"));
        })));
        let RefreshOutcome::LostOwnership(theirs) = refresh(&root, &mut ours).unwrap() else {
            panic!("it took it back");
        };
        assert_eq!(theirs.account().as_deref(), Some("Ramit"));
        assert_eq!(read_lock(&root).unwrap(), Some(theirs));
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1, "nothing left");
    }

    #[test]
    fn taking_the_lock_over_clears_the_handoff_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        acquire(root, "crashed", "Ghost").unwrap();
        request_baton(root, "me").unwrap();
        ack_baton(root, "crashed").unwrap();
        let lock = take_over(root, &Me::for_tests("me", "Alice"));
        assert_eq!(lock.instance_id, "me");
        assert_eq!(read_lock(root).unwrap().unwrap().instance_id, "me");
        assert_eq!(read_request(root).unwrap(), None);
        assert_eq!(read_ack(root).unwrap(), None);
    }

    #[test]
    fn baton_request_ack_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(read_request(root).unwrap(), None);
        request_baton(root, "me").unwrap();
        assert_eq!(
            read_request(root).unwrap().unwrap().requester_instance,
            "me"
        );
        ack_baton(root, "owner").unwrap();
        assert_eq!(read_ack(root).unwrap().unwrap().by_instance, "owner");
        clear_baton_files(root).unwrap();
        assert_eq!(read_request(root).unwrap(), None);
        assert_eq!(read_ack(root).unwrap(), None);
    }

    #[test]
    fn lockfile_serde_round_trips() {
        let lock = lock_with_heartbeat("abc", 42);
        let json = serde_json::to_string(&lock).unwrap();
        assert_eq!(serde_json::from_str::<LockFile>(&json).unwrap(), lock);
    }
}
