// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One Apple account's turn at its iCloud calendars, read-only: list them, then bring PM's copy of
//! each up to date ([`calendar_icloud::sync`]) and write the mirror from it. The full sync takes both
//! halves apart ([`list_for_sync`], then [`Turn::read`] of every ticked calendar); the change check
//! takes them together and reads only what moved ([`check_account`]).
//!
//! The store, the bookkeeping and the client are all handed in, so the tests drive a whole turn
//! against a scripted server.
//!
//! **Whose failure is whose.** Signed out, busy and offline are the account's: they end the turn.
//! Anything else is one calendar's: it waits on its own ([`Watch::failed`]) and the others go on. The
//! account's own wait is over only when a turn got through to its end, never because the list alone
//! was given. A password the keychain wouldn't read is not a password Apple refused.

use std::time::Instant;

use super::super::CalendarEditState;
use super::{failure_category, mirror_listing};
use crate::calendar::{self, Band, Calendar, CalendarAccount};
use crate::calendar_fresh::Watch;
use crate::calendar_icloud::{self, Account, Db, Fail, Listing, Mirror, Passed};
use crate::dav::client::Transport;
use crate::dav::{Client, DavError};
use crate::error::{Error, Result};

/// Read or change Apple's side of the change check's bookkeeping (a short lock, never held across an
/// await).
fn watch<R: Default>(edit: &CalendarEditState, f: impl FnOnce(&mut Watch) -> R) -> R {
    edit.fresh
        .lock()
        .map(|mut fresh| f(&mut fresh.icloud))
        .unwrap_or_default()
}

/// Apple has just taken this account's password (a link, a reconnect, Calendar turned on): whatever
/// wait PM kept for it is over, so the sync the page asks for next isn't told Apple is busy.
pub(in crate::commands) fn icloud_answers_again(edit: &CalendarEditState, source_id: &str) {
    if let Some(apple_id) = calendar::account_email_of(source_id) {
        watch(edit, |w| w.start_over(&apple_id, &format!("{source_id}:")));
    }
}

/// Whether a failure is the account's, so that nothing more is asked of Apple this turn.
fn ends_the_turn(e: &Fail) -> bool {
    matches!(e, Fail::Dav(e) if calendar_icloud::ends_the_turn(*e))
}

pub(super) fn is_signed_out(e: &Fail) -> bool {
    matches!(e, Fail::Dav(DavError::SignedOut))
}

/// What a turn read of one calendar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct One {
    /// How many events the copy lists.
    pub count: usize,
    /// The copy lists the whole calendar, so the mirror dropped what it lacks.
    pub complete: bool,
    /// Every event file was read or given up on. False: the next pass asks for the rest.
    pub all_read: bool,
}

/// What a turn did with one calendar.
pub(super) struct Turned {
    pub calendar_id: String,
    /// Its events were written to the mirror: all of them, or as far as a pass that failed got.
    pub wrote: bool,
    /// `None`: it was unticked or removed meanwhile, and is left to the next sync.
    pub ended: std::result::Result<Option<One>, Fail>,
}

/// An account's turn, signed in.
pub(super) struct Turn<'a, D, T> {
    db: &'a D,
    edit: &'a CalendarEditState,
    /// The store the turn began in: another vault's copy may hold the same calendar at another state.
    epoch: u64,
    source_id: String,
    apple_id: String,
    client: Client<T>,
}

impl<'a, D: Db, T: Transport> Turn<'a, D, T> {
    /// `client` is what the keychain gave: none means PM has no password for the account, which
    /// needs reconnecting; an error means it wouldn't say, which is tried again later.
    fn open(
        db: &'a D,
        edit: &'a CalendarEditState,
        epoch: u64,
        account: &CalendarAccount,
        client: Result<Option<Client<T>>>,
    ) -> std::result::Result<Self, Fail> {
        let apple_id = account.email.clone().unwrap_or_default();
        let client = match client {
            Ok(Some(client)) => client,
            Ok(None) => return Err(DavError::SignedOut.into()),
            Err(_) => {
                watch(edit, |w| w.failed(&apple_id, Instant::now()));
                return Err(
                    Error::Other("PM couldn't read the app-specific password.".into()).into(),
                );
            }
        };
        Ok(Turn {
            db,
            edit,
            epoch,
            source_id: account.id.clone(),
            apple_id,
            client,
        })
    }

    fn watch<R: Default>(&self, f: impl FnOnce(&mut Watch) -> R) -> R {
        watch(self.edit, f)
    }

    /// The account's calendars, its home found again when it moved, when it has been silent for a
    /// while and once a week (with the addresses that are you).
    async fn list(&self) -> std::result::Result<Listing, Fail> {
        let known = self
            .db
            .with(|conn| calendar_icloud::load_account(conn, &self.source_id))?;
        let look_again = known.as_ref().is_some_and(Account::due_a_look)
            || self.watch(|w| w.look_for_home(&self.apple_id));
        let listed = calendar_icloud::refresh_calendars(
            &self.client,
            &self.apple_id,
            known.as_ref(),
            look_again,
        )
        .await;
        let now = Instant::now();
        let (found, listing) = listed.inspect_err(|e| {
            self.watch(|w| match e {
                DavError::Offline => w.home_silent(&self.apple_id),
                DavError::SignedOut => {}
                DavError::Busy(wait) => w.busy(&self.apple_id, now, *wait),
                _ => w.failed(&self.apple_id, now),
            })
        })?;
        self.watch(|w| w.home_answered(&self.apple_id));
        if let Some(account) = found {
            self.keep(|conn| calendar_icloud::save_account(conn, &self.source_id, &account))?;
        }
        Ok(listing)
    }

    /// Write something of the account, unless it was removed while Apple answered: then nothing of
    /// it comes back.
    fn keep(&self, write: impl FnOnce(&rusqlite::Connection) -> Result<()>) -> Result<()> {
        self.db.with(|conn| {
            if calendar_icloud::has_calendar(conn, &self.apple_id)? {
                write(conn)?;
            }
            Ok(())
        })
    }

    /// Bring `calendars` up to date, one after another: every one, or, for the change check, those
    /// that moved since they were last applied. `listing` is what the first half listed, if it did.
    pub async fn read(
        &self,
        calendars: &[&Calendar],
        listing: Option<&Listing>,
        only_moved: bool,
        band: &Band,
        tz: chrono_tz::Tz,
    ) -> Vec<Turned> {
        let mut out = Vec::new();
        let mut got_through = listing.is_some();
        for cal in calendars {
            // Listed before the calendar is read, so a change made in between is still news later.
            let version = listing.and_then(|l| self.version_of(cal, l));
            if only_moved && !self.wants(cal, version.as_deref()) {
                continue;
            }
            let turned = self.read_one(cal, band, tz).await;
            let now = Instant::now();
            self.watch(|w| match &turned.ended {
                Ok(Some(one)) if one.all_read => {
                    w.answered(&cal.id);
                    // Noted only now that it is applied.
                    if let Some(version) = &version {
                        w.applied(&cal.id, version);
                    }
                }
                Ok(None) => {}
                Err(Fail::Dav(DavError::Busy(wait))) => w.busy(&self.apple_id, now, *wait),
                Err(e) if ends_the_turn(e) => {}
                Ok(Some(_)) | Err(_) => w.failed(&cal.id, now),
            });
            let ends = turned.ended.as_ref().is_err_and(ends_the_turn);
            out.push(turned);
            if ends {
                got_through = false;
                break;
            }
        }
        if got_through {
            self.watch(|w| w.answered(&self.apple_id));
        }
        out
    }

    /// The version `listing` gives the calendar: `None` when it isn't listed, empty when iCloud gives
    /// it none.
    fn version_of(&self, cal: &Calendar, listing: &Listing) -> Option<String> {
        let listed = listing
            .calendars
            .iter()
            .find(|l| Some(l.input.remote_id.as_str()) == cal.remote_id.as_deref())?;
        Some(match listed.version.as_str() {
            "" => String::new(),
            v => format!("{}|{v}", self.epoch),
        })
    }

    /// Whether the change check reads this calendar: it is listed, isn't waiting out a failure, and
    /// moved since it was last applied or has no whole copy (ticked again, say, and cut off part-way,
    /// whatever was seen before).
    fn wants(&self, cal: &Calendar, version: Option<&str>) -> bool {
        let Some(version) = version else {
            return false;
        };
        if !self.watch(|w| w.may_ask(&cal.id, Instant::now())) {
            return false;
        }
        let copied = self
            .db
            .with(|conn| {
                Ok(calendar_icloud::has_copy(conn, &cal.id)?
                    && !calendar_icloud::is_partial(conn, &cal.id)?)
            })
            .unwrap_or(false);
        !copied || self.watch(|w| w.moved(&cal.id, version))
    }

    async fn read_one(&self, cal: &Calendar, band: &Band, tz: chrono_tz::Tz) -> Turned {
        // Taken before the fetch, like every provider's.
        let started = Instant::now();
        let passed = self.copy(cal, band, tz).await;
        // The copy and the mirror in one guard, in the vault the turn began in.
        let mirror = || {
            self.db
                .with(|conn| mirror_copy(conn, self.edit, cal, band, tz, started))
        };
        let (wrote, ended) = match passed {
            Ok(Passed::Superseded) => (false, Ok(None)),
            Ok(passed) => match mirror() {
                Ok(Some((count, complete))) => (
                    true,
                    Ok(Some(One {
                        count,
                        complete,
                        all_read: passed == Passed::Whole,
                    })),
                ),
                Ok(None) => (false, Ok(None)),
                Err(e) => (false, Err(e.into())),
            },
            // A pass that failed part-way stored what it had read: that is shown.
            Err(e) => {
                let part_way = self
                    .db
                    .with(|conn| calendar_icloud::is_partial(conn, &cal.id))
                    .unwrap_or(false);
                let wrote = part_way && matches!(mirror(), Ok(Some(_)));
                (wrote, Err(e))
            }
        };
        Turned {
            calendar_id: cal.id.clone(),
            wrote,
            ended,
        }
    }

    async fn copy(
        &self,
        cal: &Calendar,
        band: &Band,
        tz: chrono_tz::Tz,
    ) -> std::result::Result<Passed, Fail> {
        let account = self
            .db
            .with(|conn| calendar_icloud::load_account(conn, &self.source_id))?;
        let found = account
            .zip(cal.remote_id.as_deref().filter(|r| !r.is_empty()))
            .and_then(|(account, remote)| Some((account.collection_url(remote)?, account)));
        let Some((url, account)) = found else {
            // Unlinked, or its calendars removed, while this turn ran: there is nothing to report.
            let linked = self
                .db
                .with(|conn| calendar_icloud::has_calendar(conn, &self.apple_id))?;
            if !linked {
                return Ok(Passed::Superseded);
            }
            return Err(Error::Other("PM couldn't find this calendar in iCloud.".into()).into());
        };
        let mirror = Mirror {
            addresses: &account.addresses,
            tz,
            until: calendar::feed_window(band)?.1,
        };
        calendar_icloud::sync(self.db, &self.client, &cal.id, &url, &mirror).await
    }
}

/// Write `band` of the mirror from PM's copy of an iCloud calendar, with no network. Returns how many
/// events the copy lists there and whether that is all of them, or `None` for a calendar with no copy.
/// The caller holds the DB lock.
pub(super) fn mirror_copy(
    conn: &rusqlite::Connection,
    edit: &CalendarEditState,
    cal: &Calendar,
    band: &Band,
    tz: chrono_tz::Tz,
    started: Instant,
) -> Result<Option<(usize, bool)>> {
    if !calendar_icloud::has_copy(conn, &cal.id)? {
        return Ok(None);
    }
    let addresses = calendar_icloud::load_account(conn, &cal.source_id)?
        .map(|a| a.addresses)
        .unwrap_or_default();
    let (from, to) = calendar::feed_window(band)?;
    let (events, complete) = calendar_icloud::events(conn, &cal.id, &addresses, from, to, tz)?;
    let count = events.len();
    mirror_listing(conn, edit, cal, band, tz, events, complete, started)?;
    Ok(Some((count, complete)))
}

/// The first half of a full sync's turn: the turn, with what it listed, or why it is over.
pub(super) type Listed<'a, D, T> = std::result::Result<(Turn<'a, D, T>, Option<Listing>), Fail>;

/// The first half of an account's turn in a full sync: sign in, list its calendars and bring the
/// registry to the list. A list that fails in a way of its own still leaves the calendars PM knows to
/// be read (no listing beside the turn); what ends the turn is the `Err`. Nothing is asked while
/// Apple has told PM to wait.
pub(super) async fn list_for_sync<'a, D: Db, T: Transport>(
    db: &'a D,
    edit: &'a CalendarEditState,
    epoch: u64,
    account: &CalendarAccount,
    client: impl FnOnce() -> Result<Option<Client<T>>>,
) -> Listed<'a, D, T> {
    let apple_id = account.email.as_deref().unwrap_or_default();
    if watch(edit, |w| w.throttled(apple_id, Instant::now())) {
        return Err(DavError::Busy(None).into());
    }
    let turn = Turn::open(db, edit, epoch, account, client())?;
    let listing = match turn.list().await {
        Ok(listing) => listing,
        Err(e) if ends_the_turn(&e) => return Err(e),
        Err(e) => {
            log_list_failure(e);
            return Ok((turn, None));
        }
    };
    let saved =
        turn.keep(|conn| calendar_icloud::register_calendar_list(conn, &turn.source_id, &listing));
    if let Err(e) = saved {
        eprintln!(
            "calendar: an iCloud calendar list wasn't saved ({})",
            failure_category(&e)
        );
    }
    Ok((turn, Some(listing)))
}

/// Log a list that couldn't be read, as a category (never its words, or whose it is).
pub(super) fn log_list_failure(e: Fail) {
    eprintln!(
        "calendar: an iCloud calendar list couldn't be read ({})",
        failure_category(&e.into())
    );
}

/// Log a calendar that couldn't be brought up to date, likewise.
pub(super) fn log_calendar_failure(e: &Error) {
    eprintln!(
        "calendar: an iCloud calendar wasn't brought up to date ({})",
        failure_category(e)
    );
}

/// What one account's part in a change check did.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Checked {
    /// Apple was asked (not when the account waits, or is signed out).
    pub asked: bool,
    /// The calendars whose events were written, by id.
    pub wrote: Vec<String>,
    /// Every calendar it read came in whole.
    pub whole: bool,
}

/// One account's part in a change check: one request lists its calendars' versions, and only one that
/// moved since it was last applied is read. An account that is signed out waits for the full sync or
/// a reconnect.
#[allow(clippy::too_many_arguments)]
pub(super) async fn check_account<D: Db, T: Transport>(
    db: &D,
    edit: &CalendarEditState,
    epoch: u64,
    account: &CalendarAccount,
    calendars: &[&Calendar],
    client: impl FnOnce() -> Result<Option<Client<T>>>,
    band: &Band,
    tz: chrono_tz::Tz,
) -> Checked {
    let Some(apple_id) = account.email.as_deref() else {
        return Checked::default();
    };
    if calendars.is_empty()
        || account.state == "unreachable"
        || !watch(edit, |w| w.may_ask(apple_id, Instant::now()))
    {
        return Checked::default();
    }
    let mut signed_out = false;
    let mut checked = Checked {
        asked: true,
        wrote: Vec::new(),
        whole: true,
    };
    let listed = match Turn::open(db, edit, epoch, account, client()) {
        Ok(turn) => turn.list().await.map(|listing| (turn, listing)),
        Err(e) => Err(e),
    };
    match listed {
        Ok((turn, listing)) => {
            for one in turn.read(calendars, Some(&listing), true, band, tz).await {
                if one.wrote {
                    checked.wrote.push(one.calendar_id);
                }
                checked.whole &= matches!(&one.ended, Ok(Some(o)) if o.all_read && o.complete);
                if let Err(e) = one.ended {
                    signed_out |= is_signed_out(&e);
                    log_calendar_failure(&e.into());
                }
            }
        }
        Err(e) => {
            checked.whole = false;
            signed_out = is_signed_out(&e);
            log_list_failure(e);
        }
    }
    if signed_out {
        let marked = db.with(|conn| calendar::set_source_state(conn, &account.id, "unreachable"));
        if let Err(e) = marked {
            log_calendar_failure(&e);
        }
    }
    checked
}

#[cfg(test)]
#[path = "icloud_turn_tests.rs"]
mod tests;
