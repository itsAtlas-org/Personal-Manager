// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Keeping the vault's key and place still while somebody works on its files (INVARIANTS I-43).
//!
//! A change to the vault's key or place ([`super::migrate`]) rewrites or moves every file. Whoever took
//! the folder and the cipher before it, and writes after it, writes a file nothing can open again, or
//! one in a folder PM has left. Work done under the DB guard is safe, because the change needs that
//! guard ([`AppState::markdown_io`]). Everything else (an import, a note, a chat turn, a delete that
//! tidies up after its commit) takes a [`VaultHold`] first. Any number are held at once, a change starts
//! only when there are none, and the folder and the cipher come with the hold, so they can't be asked
//! for too early.
//!
//! **The order, outermost first:** the slot of whatever carries a whole vault in, out or away
//! ([`AppState::claim_backup_slot`]), the flag a Rebuild holds ([`AppState::claim_index`]), a hold, the DB
//! guard, the open vault's runtime. A change takes the flag, then waits for the holds to go, then takes
//! the guard. So never ask for a hold with the DB guard held: the change would wait for the guard and
//! the hold for the change. For the same reason nothing a change itself calls may ask for one, nor for the
//! slot: whoever has that may be waiting for the change. The two small locks used here (the list of holds,
//! the flag's name) are never held while taking another, but for the name read under the list.
//!
//! A hold isn't `Send`, so it can't be kept over an `.await`, and a thread that has one is always given
//! another: a change can't be running then, only waiting for the first to end.

use std::marker::PhantomData;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{MutexGuard, PoisonError};
use std::thread::ThreadId;
use std::time::{Duration, Instant};

use super::MarkdownCipher;
use crate::error::{Error, Result};
use crate::{AppState, DbGuard, IndexClaim, IndexHolder, INDEX_WAIT};

/// How often somebody waiting looks again.
const POLL: Duration = Duration::from_millis(50);

/// What a hold is for. It decides what happens when the vault is changing, and what a change that can't
/// start says. Of several holds the one that comes first here is named: it is the one worth knowing about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum HeldFor {
    /// Files being added: as long as they take. Turned away while the vault is changing.
    Import,
    /// The vault being copied for a backup ([`super::copy`]). Turned away as well: an automatic one comes
    /// again by itself.
    Backup,
    /// The same for an export. Somebody has just chosen where to, so it waits for the change.
    Export,
    /// One piece of work: a chat turn, a note, a delete. Waits for the change to finish instead, so that
    /// nothing somebody wrote is lost to it.
    AMoment,
}

impl HeldFor {
    /// Whether it sits a change out.
    fn waits(self) -> bool {
        matches!(self, Self::Export | Self::AMoment)
    }

    /// Whether it copies the whole vault, and so mustn't begin between two changes that belong together.
    fn copies(self) -> bool {
        matches!(self, Self::Backup | Self::Export)
    }

    /// Why the vault can't be changed, or another one opened, yet, as the person is told it.
    fn busy_message(self) -> &'static str {
        match self {
            Self::Import => {
                "PM is adding files to your vault right now. Wait for it to finish, then try again."
            }
            Self::Backup => {
                "PM is copying your vault for a backup right now, and nothing about the vault can change \
                 until that is done. It takes seconds in most vaults, and longer in a very big one. Try \
                 again then, or stop the backup in Settings → Backup."
            }
            Self::Export => {
                "PM is copying your vault for an export right now, and nothing about the vault can change \
                 until that is done. It takes seconds in most vaults, and longer in a very big one. Try \
                 again then, or stop the export in Settings → Backup."
            }
            // The slow part of that work is the document engine's, and it can take half an hour to be given
            // up on.
            Self::AMoment => {
                "PM is still working on files in your vault: saving a note or a chat, or making one \
                 searchable. Wait a moment, then try again. If PM keeps saying this, close PM, open it \
                 again and try then."
            }
        }
    }
}

tokio::task_local! {
    /// The store that was open when this work began ([`AppState::in_one_vault`]).
    static BEGUN_IN: u64;
}

/// `tokio::task::spawn_blocking`, with what [`AppState::in_one_vault`] says of the work that asks for it.
pub(crate) fn spawn_blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> tokio::task::JoinHandle<T> {
    match BEGUN_IN.try_with(|epoch| *epoch) {
        Ok(epoch) => tokio::task::spawn_blocking(move || BEGUN_IN.sync_scope(epoch, work)),
        Err(_) => tokio::task::spawn_blocking(work),
    }
}

/// The holds there are, by the thread that has each.
pub(crate) type Holds = Vec<(ThreadId, HeldFor)>;

/// The vault's key and place stay as they are while this lives. Let go of on drop, a panic's included.
pub(crate) struct VaultHold<'a> {
    pub(crate) state: &'a AppState,
    /// Where the vault's files are, and what they are written with, for as long as this is held.
    pub(crate) vault: PathBuf,
    pub(crate) cipher: MarkdownCipher,
    /// Which store was open ([`AppState::store_epoch`]).
    epoch: u64,
    _entry: Entry<'a>,
}

impl VaultHold<'_> {
    /// Whether the vault is still open. A hold doesn't keep it from going to another account that asked
    /// for it (`lock_session`), so work of many steps asks before each: it could save none of them, and
    /// that account can't have the vault back while this one still works on it.
    pub(crate) fn check_open(&self) -> Result<()> {
        self.state.check_same_vault(self.epoch)
    }
}

/// See [`AppState::mark_vault`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct VaultMark {
    key_changes: u64,
    /// A move, a switch to another vault and a hand-off all close the store.
    store: u64,
}

/// A place in the list.
struct Entry<'a> {
    state: &'a AppState,
    held: (ThreadId, HeldFor),
    /// Not `Send`: the list goes by thread.
    _here: PhantomData<*const ()>,
}

impl Drop for Entry<'_> {
    fn drop(&mut self) {
        let mut holds = self.state.holds();
        // Two of one thread for the same thing are alike, so either may go.
        if let Some(mine) = holds.iter().position(|held| *held == self.held) {
            holds.swap_remove(mine);
        }
    }
}

impl AppState {
    /// Keep the vault's key and place still, and get its folder and cipher. Blocking, and never with the
    /// DB guard held. Refused, in words for the person, after a change that stopped half-way: the next
    /// launch puts the whole vault back, so what is written until then would be lost.
    pub(crate) fn hold_vault(&self, what: HeldFor) -> Result<VaultHold<'_>> {
        let entry = loop {
            match self.enter_vault(what) {
                Ok(entry) => break entry,
                Err(IndexHolder::VaultChange | IndexHolder::HandOff) if what.waits() => {
                    std::thread::sleep(POLL);
                }
                Err(holder) => return Err(Error::Other(holder.busy_message().into())),
            }
        };
        self.check_begun_here()?;
        let epoch = self.store_epoch();
        let (vault, cipher) = self.markdown_io_to_read()?;
        Ok(VaultHold {
            state: self,
            vault,
            cipher,
            epoch,
            _entry: entry,
        })
    }

    /// [`Self::hold_vault`] for a moment, from async code: a change can take minutes, which no async
    /// worker should sit out.
    pub(crate) async fn hold_vault_async(&self) -> Result<VaultHold<'_>> {
        while matches!(
            self.index_holder(),
            Some(IndexHolder::VaultChange | IndexHolder::HandOff)
        ) {
            tokio::time::sleep(POLL).await;
        }
        self.hold_vault(HeldFor::AMoment)
    }

    /// [`Self::hold_vault`], for work that was begun in the vault that was open at `epoch`
    /// ([`AppState::store_epoch`]) and knows a conversation or a document in it by its number: another
    /// vault has the same numbers. No other vault can be opened while the hold lasts.
    pub(crate) fn hold_same_vault(&self, what: HeldFor, epoch: u64) -> Result<VaultHold<'_>> {
        let hold = self.hold_vault(what)?;
        self.check_same_vault(epoch)?;
        Ok(hold)
    }

    /// The same, for a moment and from async code.
    pub(crate) async fn hold_same_vault_async(&self, epoch: u64) -> Result<VaultHold<'_>> {
        let hold = self.hold_vault_async().await?;
        self.check_same_vault(epoch)?;
        Ok(hold)
    }

    /// Whether the vault that was open at `epoch` still is. Under a hold or the DB guard, or it says
    /// nothing about what comes next.
    pub(crate) fn check_same_vault(&self, epoch: u64) -> Result<()> {
        if self.store_epoch() == epoch {
            return Ok(());
        }
        Err(Error::Other(
            "The vault this belongs to was closed in the meantime.".into(),
        ))
    }

    /// Do `work`, which belongs to the vault that is open now, and goes on for long with nothing held: a sync
    /// waits for the network most of the time. A switch to another vault doesn't wait for it. From then on
    /// it is given no store and no files ([`Self::conn`], [`Self::hold_vault`], [`Self::manifest_io`]
    /// refuse), so that nothing it has of one vault is written into the next. A thread it hands something
    /// to is part of it if it is asked for with [`spawn_blocking`]; a task it spawns isn't.
    pub(crate) async fn in_one_vault<T>(&self, work: impl std::future::Future<Output = T>) -> T {
        let epoch = BEGUN_IN.try_with(|epoch| *epoch);
        BEGUN_IN
            .scope(epoch.unwrap_or_else(|_| self.store_epoch()), work)
            .await
    }

    /// [`Self::in_one_vault`] for a sync, which nobody has to be told about when its vault has gone: that
    /// vault does it again, from where it was, when it is opened next.
    pub(crate) async fn sync_in_one_vault(
        &self,
        sync: impl std::future::Future<Output = Result<usize>>,
    ) -> Result<usize> {
        self.in_one_vault(async {
            let done = sync.await;
            match self.check_begun_here() {
                Err(_) if done.is_err() => Ok(0),
                _ => done,
            }
        })
        .await
    }

    /// Whether the vault that this work began in is still the open one. Always, for work that never said
    /// ([`Self::in_one_vault`]). Under the DB guard or a hold, or it says nothing about what comes next.
    pub(crate) fn check_begun_here(&self) -> Result<()> {
        BEGUN_IN
            .try_with(|epoch| *epoch)
            .map_or(Ok(()), |epoch| self.check_same_vault(epoch))
    }

    /// Whether anybody has the index or the vault's files right now: whether
    /// [`super::migrate::claim_vault_switch`] would have to wait.
    pub(crate) fn vault_in_use(&self) -> bool {
        self.index_holder().is_some() || self.vault_is_held()
    }

    /// Whether anybody works on the vault's files under a hold.
    pub(crate) fn vault_is_held(&self) -> bool {
        !self.holds().is_empty()
    }

    /// Whether anybody works on the vault's files under a hold who doesn't just copy them, or a Rebuild is
    /// running. Asked under the DB guard, `false` means that every file of the vault goes with its row:
    /// whoever writes the one without the other has a hold until both are done, or that guard, and a
    /// Rebuild, which has neither, takes its flag before it touches a row.
    pub(super) fn somebody_writes(&self) -> bool {
        self.is_rebuilding() || self.holds().iter().any(|(_, what)| !what.copies())
    }

    /// Whether a Rebuild is running, and not just somebody who has the index for something else. It can have
    /// taken every document out of the store and be putting them back one by one.
    pub(crate) fn is_rebuilding(&self) -> bool {
        self.index_holder() == Some(IndexHolder::Rebuild)
    }

    /// The open vault as it is now, for copying all of it ([`super::copy`]): [`Self::is_as_marked`] says
    /// afterwards whether what was read is all of one vault, under one key. Refused while the vault is
    /// changing, or was left half-changed. Before anything is read, the vault's metadata included.
    pub(crate) fn mark_vault(&self) -> Result<VaultMark> {
        // The marks first: a change that starts after this is seen by the counter, one before it by name.
        let mark = self.vault_mark();
        match self.index_holder() {
            Some(change @ (IndexHolder::VaultChange | IndexHolder::VaultChangeFailed)) => {
                Err(Error::Other(change.busy_message().into()))
            }
            _ if self.is_between_changes() => {
                Err(Error::Other(IndexHolder::VaultChange.busy_message().into()))
            }
            _ => Ok(mark),
        }
    }

    /// Whether one of several changes that belong together may just be over and the next still to come: a
    /// shared vault that is made private is moved first, then changed. The claim is nobody's then, but the
    /// windows know. Whoever began to copy the vault there would have the next one refused.
    fn is_between_changes(&self) -> bool {
        super::migrate::is_changing(self)
    }

    /// Whether no file of the vault has been changed by a key change, and no other vault opened, since
    /// `mark`.
    pub(crate) fn is_as_marked(&self, mark: VaultMark) -> bool {
        self.vault_mark() == mark
    }

    fn vault_mark(&self) -> VaultMark {
        VaultMark {
            key_changes: self.key_changes.load(Ordering::SeqCst),
            store: self.store_epoch(),
        }
    }

    /// A key change is about to touch the vault's files. Under the DB guard, which it holds until it is
    /// done, so that whoever marked the vault and then took a snapshot can't have one from the middle.
    pub(super) fn files_are_changing(&self, _held: &DbGuard<'_>) {
        self.key_changes.fetch_add(1, Ordering::SeqCst);
    }

    /// The change's name is read with the list locked, and [`IndexClaim::wait_for_holds`] reads the list
    /// once the name is written, so of the two one always sees the other.
    fn enter_vault(&self, what: HeldFor) -> std::result::Result<Entry<'_>, IndexHolder> {
        let held = (std::thread::current().id(), what);
        let mut holds = self.holds();
        if !holds.iter().any(|(thread, _)| *thread == held.0) {
            if let Some(
                change @ (IndexHolder::VaultChange
                | IndexHolder::VaultChangeFailed
                | IndexHolder::HandOff),
            ) = self.index_holder()
            {
                return Err(change);
            }
            if what.copies() && self.is_between_changes() {
                return Err(IndexHolder::VaultChange);
            }
        }
        holds.push(held);
        Ok(Entry {
            state: self,
            held,
            _here: PhantomData,
        })
    }

    /// A panic can't leave the list half-changed, so a poisoned lock is as good as any.
    fn holds(&self) -> MutexGuard<'_, Holds> {
        self.vault_holds
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

impl IndexClaim<'_> {
    /// For a change of the vault, whose claim keeps new holds out: wait a little for the ones there are,
    /// or say what is still going on.
    pub(crate) fn wait_for_holds(&self) -> Result<()> {
        let until = Instant::now() + INDEX_WAIT;
        while self.is_held_back(until)? {
            std::thread::sleep(POLL);
        }
        Ok(())
    }

    /// [`Self::wait_for_holds`], from async code.
    pub(crate) async fn wait_for_holds_async(&self) -> Result<()> {
        let until = Instant::now() + INDEX_WAIT;
        while self.is_held_back(until)? {
            tokio::time::sleep(POLL).await;
        }
        Ok(())
    }

    /// Whether there are any holds, or after `until` what the first of them is for ([`HeldFor`]).
    fn is_held_back(&self, until: Instant) -> Result<bool> {
        let first = self.state.holds().iter().map(|(_, what)| *what).min();
        match first {
            Some(what) if Instant::now() >= until => Err(Error::Other(what.busy_message().into())),
            first => Ok(first.is_some()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::super::migrate::claim_vault_change;
    use super::*;

    fn state(dir: &std::path::Path) -> Arc<AppState> {
        Arc::new(AppState::for_tests(dir, &"00".repeat(32)))
    }

    fn words<T>(refused: Result<T>) -> String {
        match refused {
            Err(e) => e.to_string(),
            Ok(_) => panic!("it was let in"),
        }
    }

    /// Whatever is being done with the vault's files is finished before the vault changes, and somebody
    /// turned away is told what it is.
    #[test]
    fn a_change_waits_for_the_holds_then_says_what_they_are() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        let moment = state.hold_vault(HeldFor::AMoment).unwrap();
        // It can take far longer than a moment, so it says what to do then as well.
        let still = words(claim_vault_change(&state));
        assert!(still.contains("still working on files") && still.contains("close PM"));
        let import = state.hold_vault(HeldFor::Import).unwrap();
        assert!(words(claim_vault_change(&state)).contains("adding files"));
        assert!(
            state.index_holder().is_none(),
            "and it isn't left half-claimed"
        );
        drop((moment, import));
        assert!(state.holds().is_empty());

        // One that ends while the change waits is not a reason to turn it away.
        let (state_too, (held, is_held)) = (state.clone(), std::sync::mpsc::channel());
        let work = std::thread::spawn(move || {
            let _hold = state_too.hold_vault(HeldFor::Import).unwrap();
            held.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(200));
        });
        is_held.recv().unwrap();
        drop(claim_vault_change(&state).unwrap());
        work.join().unwrap();
    }

    /// While the vault changes an import is turned away and shorter work waits, but a thread that is
    /// already in is let in again: the change is waiting for that one.
    #[test]
    fn a_change_keeps_new_holds_out_and_never_its_own_way() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        {
            let _outer = state.hold_vault(HeldFor::AMoment).unwrap();
            let _waiting = state.claim_index(IndexHolder::VaultChange).unwrap();
            drop(state.hold_vault(HeldFor::Import).unwrap());
            drop(state.hold_vault(HeldFor::AMoment).unwrap());
        }
        let change = claim_vault_change(&state).unwrap();
        assert!(words(state.hold_vault(HeldFor::Import)).contains("changing your vault"));
        let waiting = |go: fn(&AppState)| {
            let state = state.clone();
            std::thread::spawn(move || go(&state))
        };
        let blocking = waiting(|state| drop(state.hold_vault(HeldFor::AMoment).unwrap()));
        let polling = waiting(|state| {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_time()
                .build()
                .unwrap();
            drop(runtime.block_on(state.hold_vault_async()).unwrap());
        });
        std::thread::sleep(Duration::from_millis(150));
        assert!(!blocking.is_finished() && !polling.is_finished());
        drop(change);
        blocking.join().unwrap();
        polling.join().unwrap();
        assert!(state.holds().is_empty());
    }

    /// A mark is of one vault under one key: a key change and another store both spoil it, and there is
    /// none to be had while the vault is changing.
    #[test]
    fn a_mark_says_whether_the_vault_is_still_the_same() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        let mark = state.mark_vault().unwrap();
        assert!(state.is_as_marked(mark));
        state.files_are_changing(&state.conn().unwrap());
        assert!(!state.is_as_marked(mark));
        let mark = state.mark_vault().unwrap();
        state.take_conn().unwrap();
        assert!(!state.is_as_marked(mark));

        let change = claim_vault_change(&state).unwrap();
        assert!(words(state.mark_vault()).contains("changing your vault"));
        change.keep_until_restart();
        assert!(words(state.mark_vault()).contains("Restart PM"));
    }

    /// Nobody else is kept out by a Rebuild or a save: they don't change the vault's key.
    #[test]
    fn only_a_change_of_the_vault_keeps_a_hold_out() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        for holder in [
            IndexHolder::Rebuild,
            IndexHolder::Saving,
            IndexHolder::VaultCheck,
            IndexHolder::ConnectorReset,
            IndexHolder::Disconnect,
        ] {
            let _claim = state.claim_index(holder).unwrap();
            drop(state.hold_vault(HeldFor::Import).unwrap());
        }
    }

    /// Who waits for the holds, or looks through a whole vault, isn't on the main thread, where that
    /// would freeze the window. By the text of the commands, which need the app.
    #[test]
    fn no_command_waits_on_the_main_thread() {
        let sources = [
            include_str!("../commands/vaults.rs"),
            include_str!("../wipe.rs"),
        ]
        .concat();
        for name in [
            "retry_open_vault",
            "check_half_changed_vault",
            "create_replacement_store",
            "unlock_vault",
            "adopt_shared_vault",
            "detach_from_shared_vault",
            "leave_vault_keep_copy",
            "acknowledge_deleted_shared_vault",
            "delete_shared_vault",
            "repair_vault_access",
            "continue_here",
            "force_take_vault",
            "reset_after_open_error",
        ] {
            let off_it = format!("#[tauri::command(async)]\npub fn {name}(");
            assert!(sources.contains(&off_it), "{name}");
        }
    }

    #[test]
    fn a_panic_lets_go() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        let state_too = state.clone();
        std::thread::spawn(move || {
            let _hold = state_too.hold_vault(HeldFor::Import).unwrap();
            panic!("on purpose");
        })
        .join()
        .unwrap_err();
        drop(claim_vault_change(&state).unwrap());
    }

    /// A vault that is shut has no folder to give, and the refusal leaves nothing behind.
    #[test]
    fn a_locked_vault_is_not_held() {
        let dir = tempfile::tempdir().unwrap();
        let state = state(dir.path());
        state.clear_vault_runtime().unwrap();
        assert!(words(state.hold_vault(HeldFor::AMoment)).contains("locked"));
        assert!(state.holds().is_empty());
    }
}
