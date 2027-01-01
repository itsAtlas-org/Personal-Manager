// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! When PM asks the system where this computer is, and what it remembers of the answers (spec 1.5
//! and 4.3). All of it is decided here in Rust, so a webview can't make PM read more often than
//! this says, whatever it asks for.
//!
//! - [`decide`] is the cadence, pure: why the webview is asking ([`Reason`]) against what is
//!   remembered ([`Memory`]) and the time.
//! - [`plan`] puts the two gates in front of it: the device's opt-in, and whether the calling
//!   window may make PM read at all (only the main window may).
//! - [`answer`] is the whole of one `location_zone` call once the opt-in is known: the gates, the
//!   lock, a second look, the read, and remembering it. [`call`] puts the opt-in read in front of
//!   it in the one safe order, and [`switch`] is the opt-in's switch in its one safe order. The
//!   commands give them the real clock, store and reader; the tests give them fakes.
//! - [`Runtime`] holds the memory and the single-flight lock. It lives in `AppState`
//!   (`travel_location`) rather than a module static: one per running PM, shared by every window,
//!   and each test builds its own instead of sharing one with every other test in the binary. It
//!   is about this computer, not a vault, so it outlives a vault switch; the opt-in is read on
//!   every call, so a vault that isn't opted in is answered `not_opted_in` and sees none of it.
//!
//! What is remembered: the two newest usable readings (zone names and when, never a position),
//! the last attempt's status, and when PM last tried and last failed. Nothing is stored.

use std::future::Future;
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, MutexGuard, PoisonError};

use chrono::{DateTime, SecondsFormat, TimeDelta, Utc};
use serde::{Deserialize, Serialize};

use super::os_location::LocationFault;
use super::zone::LocationReading;
use crate::BusyGuard;

/// A focus or becoming visible reads only when the newest reading is older than this (spec 4.3).
pub(crate) const FOCUS_STALE: TimeDelta = TimeDelta::hours(2);

/// The confirming read: only when the newest reading is at least this old (spec 1.5: two reads at
/// least 10 minutes apart)...
pub(crate) const CONFIRM_AFTER: TimeDelta = TimeDelta::minutes(10);

/// ...and no older than this (the older of two confirming reads may be up to 3 hours old).
pub(crate) const CONFIRM_WITHIN: TimeDelta = TimeDelta::hours(3);

/// A failed read isn't retried for this long, whatever the reason (spec 4.3).
pub(crate) const RETRY_AFTER_FAILURE: TimeDelta = TimeDelta::hours(1);

/// No reason reads again this soon after the last attempt. Not in the spec's cadence: a floor so a
/// webview that asks in a loop (a zone flickering, a bug) can't keep the system's location
/// indicator on. Below every interval the cadence relies on (the confirming read waits 10 minutes).
pub(crate) const MIN_GAP: TimeDelta = TimeDelta::minutes(2);

/// How many readings are remembered: two, what "confirmed" compares (spec 1.5).
pub(crate) const KEPT: usize = 2;

/// Why the webview asks (`location_zone(reason)`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    /// PM has started (the webview waits 30 seconds first): reads only when nothing is remembered.
    Launch,
    /// The window gained focus or became visible: reads when the newest reading is over 2 hours
    /// old, or there is none.
    Focus,
    /// The computer's time zone changed: reads.
    ZoneChange,
    /// The confirming read after a first read that would change the result: reads when the newest
    /// reading is 10 minutes to 3 hours old.
    Confirm,
    /// Only what is remembered; never reads.
    Peek,
}

/// What [`decide`] says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Decision {
    Read,
    Cache,
}

/// What [`plan`] says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Plan {
    /// This device hasn't opted in: no read, and nothing remembered is shown.
    NotOptedIn,
    /// Answer with what is remembered.
    Cache,
    /// Read now (if no other read is running).
    Read,
}

/// How old `then` is at `now`, or `None` when it is in the future: the clock moved back since. A
/// stamp from the future counts as stale, never as recent, so a clock set back by hours can't
/// hold reads off for hours.
fn age(then: DateTime<Utc>, now: DateTime<Utc>) -> Option<TimeDelta> {
    let a = now - then;
    (a >= TimeDelta::zero()).then_some(a)
}

/// The cadence (spec 4.3), pure. `peek` never reads. Every other reason gets what is remembered
/// while a failed read is less than [`RETRY_AFTER_FAILURE`] old or the last attempt less than
/// [`MIN_GAP`] old. Then: `launch` reads only when there is no reading; `focus` when the newest
/// reading is more than [`FOCUS_STALE`] old (or there is none); `zone_change` reads; `confirm` when
/// the newest reading is at least [`CONFIRM_AFTER`] and at most [`CONFIRM_WITHIN`] old (with no
/// reading there is nothing to confirm).
///
/// Not here, because the webview knows them and Rust doesn't: the 30-second wait after launch, the
/// timing of the confirming read, and "never while a flight is in the air".
pub(crate) fn decide(reason: Reason, memory: &Memory, now: DateTime<Utc>) -> Decision {
    if reason == Reason::Peek {
        return Decision::Cache;
    }
    let within = |at: Option<DateTime<Utc>>, span: TimeDelta| {
        at.and_then(|t| age(t, now)).is_some_and(|a| a < span)
    };
    if within(memory.last_failure, RETRY_AFTER_FAILURE) || within(memory.last_attempt, MIN_GAP) {
        return Decision::Cache;
    }
    // `None`: no reading. `Some(None)`: the newest is stamped in the future (stale, see `age`).
    let newest = memory.reads.first().map(|r| age(r.at, now));
    let read = match reason {
        Reason::Peek => false,
        Reason::Launch => newest.is_none(),
        Reason::Focus => match newest {
            None | Some(None) => true,
            Some(Some(a)) => a > FOCUS_STALE,
        },
        Reason::ZoneChange => true,
        Reason::Confirm => {
            matches!(newest, Some(Some(a)) if a >= CONFIRM_AFTER && a <= CONFIRM_WITHIN)
        }
    };
    if read {
        Decision::Read
    } else {
        Decision::Cache
    }
}

/// [`decide`] behind its two gates (pure). A device that hasn't opted in never reads and sees
/// nothing remembered, whatever the window or reason: the backend's refusal, not the toggle's. A
/// window that may not read (anything but the main one) gets what is remembered.
pub(crate) fn plan(
    opted_in: bool,
    may_read: bool,
    reason: Reason,
    memory: &Memory,
    now: DateTime<Utc>,
) -> Plan {
    if !opted_in {
        Plan::NotOptedIn
    } else if may_read && decide(reason, memory, now) == Decision::Read {
        Plan::Read
    } else {
        Plan::Cache
    }
}

/// One `location_zone` call: note the memory's generation, THEN read the opt-in (`read_opt_in`, on
/// a blocking thread under the store's guard in the command), then [`answer`]. The order is the
/// whole point: a switch while the opt-in is being read forgets, which moves the generation past
/// the one noted, so `answer` never reads on an opt-in that may already be stale. An `Err` from the
/// opt-in read (the store isn't open) is the call's, and nothing is read.
pub(crate) async fn call<O, OF, E, R, F>(
    runtime: &Runtime,
    read_opt_in: O,
    may_read: bool,
    reason: Reason,
    now: impl Fn() -> DateTime<Utc>,
    read: R,
) -> Result<LocationState, E>
where
    O: FnOnce() -> OF,
    OF: Future<Output = Result<bool, E>>,
    R: FnOnce(u64) -> F,
    F: Future<Output = Result<Result<LocationReading, LocationFault>, String>>,
{
    let seen = runtime.generation();
    let opted_in = read_opt_in().await?;
    Ok(answer(runtime, opted_in, seen, may_read, reason, now, read).await)
}

/// Switch this device's opt-in: forget first when turning it off (so nothing reads on the old
/// opt-in while the row is written), write (`write`, the row's transaction in the command), then
/// forget again, in both directions and whatever the write returned, so a read that slipped into the
/// gap (it read the old opt-in) is disowned and its answer dropped. Returns the write's own result.
pub(crate) async fn switch<W, WF, T>(runtime: &Runtime, on: bool, write: W) -> T
where
    W: FnOnce() -> WF,
    WF: Future<Output = T>,
{
    if !on {
        runtime.forget();
    }
    let written = write().await;
    runtime.forget();
    written
}

/// One `location_zone` call, once the opt-in has been read: [`plan`]'s gates, the single-flight
/// lock, a second look, the read, and remembering how it went. Returns what the webview is told.
///
/// - `seen` is [`Runtime::generation`] as it was **before** the opt-in was read. Switching the
///   opt-in either way forgets, which bumps it, so a ticket whose generation differs means the
///   opt-in this call read may already be stale: it answers from memory and never reads (the
///   opt-out race: read "on", the person turns it off, then the read would have started anyway).
/// - A device that isn't opted in also has any memory forgotten, so readings and the hour's wait
///   after a failure never outlive the opt-in they came from (lost to a restore, a vault switch,
///   another computer pushing it off the list), unless a switch happened since the opt-in was
///   read (then the "off" may be stale, and the memory is the new opt-in's).
/// - The second look, with the lock held, catches a read that finished between the first look and
///   the lock. The memory is read before the clock at the first look.
/// - `read` runs the read for the ticket's generation (so it can stop once that is no longer
///   current) and gives the outcome, or `Err(why)` when the read itself stopped (a panic on its
///   blocking thread), which is remembered as a `timeout`. The lock is released whatever happens.
pub(crate) async fn answer<R, F>(
    runtime: &Runtime,
    opted_in: bool,
    seen: u64,
    may_read: bool,
    reason: Reason,
    now: impl Fn() -> DateTime<Utc>,
    read: R,
) -> LocationState
where
    R: FnOnce(u64) -> F,
    F: Future<Output = Result<Result<LocationReading, LocationFault>, String>>,
{
    let memory = runtime.memory();
    let at = now();
    match plan(opted_in, may_read, reason, &memory, at) {
        Plan::NotOptedIn => {
            // Only while no switch has happened since the opt-in was read: a call that read "off"
            // just before the person turned it on must not wipe what the new opt-in has found.
            if memory != Memory::default() && runtime.generation() == seen {
                runtime.forget();
            }
            return LocationState::not_opted_in();
        }
        Plan::Cache => return memory.state(),
        Plan::Read => {}
    }
    let Some(ticket) = runtime.begin() else {
        return runtime.memory().state();
    };
    if ticket.generation() != seen || decide(reason, &runtime.memory(), now()) == Decision::Cache {
        return runtime.memory().state();
    }
    let outcome = read(ticket.generation()).await.unwrap_or_else(|why| {
        eprintln!("location: the read stopped ({why})");
        Err(LocationFault::Timeout)
    });
    runtime.finish(ticket, outcome, now());
    runtime.memory().state()
}

/// What PM remembers of its reads, for this run only.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Memory {
    /// The newest usable readings, newest first (by the fix's own time), at most [`KEPT`].
    reads: Vec<LocationReading>,
    /// The last attempt's fault; `None` when it succeeded or none was made.
    fault: Option<LocationFault>,
    /// When the last attempt finished.
    last_attempt: Option<DateTime<Utc>>,
    /// When the last attempt that failed finished; cleared by a success.
    last_failure: Option<DateTime<Utc>>,
}

impl Memory {
    /// Remember how an attempt that finished at `at` went. A reading joins the newest two (one
    /// with the same fix time as a remembered one, the same fix handed back twice, replaces it);
    /// a fault keeps the readings already remembered, since how fresh they still are is the
    /// webview's call (spec 1.5).
    pub(crate) fn record(
        &mut self,
        outcome: Result<LocationReading, LocationFault>,
        at: DateTime<Utc>,
    ) {
        self.last_attempt = Some(at);
        match outcome {
            Ok(reading) => {
                self.reads.retain(|r| r.at != reading.at);
                self.reads.push(reading);
                self.reads.sort_by_key(|r| std::cmp::Reverse(r.at));
                self.reads.truncate(KEPT);
                self.fault = None;
                self.last_failure = None;
            }
            Err(fault) => {
                self.fault = Some(fault);
                self.last_failure = Some(at);
            }
        }
    }

    /// What the webview is told.
    pub(crate) fn state(&self) -> LocationState {
        LocationState {
            reads: self.reads.clone(),
            status: self.fault.map_or(LocationStatus::Ok, LocationStatus::from),
            checked_at: self
                .last_attempt
                .map(|t| t.to_rfc3339_opts(SecondsFormat::Secs, true)),
        }
    }
}

/// The memory and the single-flight lock (module doc). One per running PM, in `AppState`.
#[derive(Default)]
pub struct Runtime {
    inner: Mutex<Inner>,
    /// Set while a read runs: one at a time across every window.
    busy: AtomicBool,
}

#[derive(Default)]
struct Inner {
    memory: Memory,
    /// Bumped by [`Runtime::forget`], so a read that started before the person turned location off
    /// can't put its answer back afterwards.
    generation: u64,
}

/// The right to run the one read, and which memory it reports to. Releases the lock when dropped,
/// a panic included.
pub(crate) struct Ticket<'a> {
    _busy: BusyGuard<'a>,
    generation: u64,
}

impl Ticket<'_> {
    pub(crate) fn generation(&self) -> u64 {
        self.generation
    }
}

impl Runtime {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A copy of what is remembered.
    pub(crate) fn memory(&self) -> Memory {
        self.lock().memory.clone()
    }

    /// Which memory is current: bumped by every [`forget`](Self::forget). Taken before the opt-in
    /// is read, so [`answer`] can tell when a switch happened since.
    pub(crate) fn generation(&self) -> u64 {
        self.lock().generation
    }

    /// The right to read, or `None` while another read runs: that caller answers with what is
    /// remembered and never waits for the other read.
    pub(crate) fn begin(&self) -> Option<Ticket<'_>> {
        let busy = BusyGuard::acquire(&self.busy)?;
        Some(Ticket {
            _busy: busy,
            generation: self.lock().generation,
        })
    }

    /// Whether a read that began at `generation` still reports to the current memory (no
    /// [`forget`](Self::forget) since). The reader asks it between polls, to stop early.
    pub(crate) fn is_current(&self, generation: u64) -> bool {
        self.lock().generation == generation
    }

    /// The read is over: remember how it went, unless the memory was forgotten while it ran, and
    /// release the lock. Says whether it was remembered.
    pub(crate) fn finish(
        &self,
        ticket: Ticket<'_>,
        outcome: Result<LocationReading, LocationFault>,
        at: DateTime<Utc>,
    ) -> bool {
        let mut inner = self.lock();
        let kept = inner.generation == ticket.generation;
        if kept {
            inner.memory.record(outcome, at);
        }
        drop(inner);
        drop(ticket);
        kept
    }

    /// Forget every reading and status (turning location off), and disown any read running now.
    pub(crate) fn forget(&self) {
        let mut inner = self.lock();
        inner.memory = Memory::default();
        inner.generation = inner.generation.wrapping_add(1);
    }
}

/// `status` of [`LocationState`]: `ok`, `not_opted_in`, or the last attempt's fault, by name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LocationStatus {
    /// Opted in, and the last attempt succeeded (or none was made yet: `checked_at` is null).
    Ok,
    /// This device hasn't opted in.
    NotOptedIn,
    Off,
    Denied,
    Unavailable,
    NotInstalled,
    Timeout,
    NoFix,
    TooCoarse,
}

impl From<LocationFault> for LocationStatus {
    fn from(fault: LocationFault) -> Self {
        match fault {
            LocationFault::Off => LocationStatus::Off,
            LocationFault::Denied => LocationStatus::Denied,
            LocationFault::Unavailable => LocationStatus::Unavailable,
            LocationFault::NotInstalled => LocationStatus::NotInstalled,
            LocationFault::Timeout => LocationStatus::Timeout,
            LocationFault::NoFix => LocationStatus::NoFix,
            LocationFault::TooCoarse => LocationStatus::TooCoarse,
        }
    }
}

/// What `location_zone` answers (`LocationState` in types.ts). **No coordinate field, on purpose**
/// (spec 4.3): a later change can't send the position to the webview by adding a field to
/// something that already crosses. A test pins the shape.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct LocationState {
    /// The two newest usable readings, newest first (zone names and the fix's own time).
    pub(crate) reads: Vec<LocationReading>,
    pub(crate) status: LocationStatus,
    /// When the last attempt finished, RFC 3339 UTC; `null` before the first.
    pub(crate) checked_at: Option<String>,
}

impl LocationState {
    /// The answer for a device that hasn't opted in: nothing remembered is shown.
    pub(crate) fn not_opted_in() -> Self {
        LocationState {
            reads: Vec::new(),
            status: LocationStatus::NotOptedIn,
            checked_at: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 11, 29, 12, 0, 0).unwrap()
    }

    fn reading(zone: &str, at: DateTime<Utc>) -> LocationReading {
        LocationReading {
            zones: vec![zone.to_owned()],
            at,
        }
    }

    /// A memory whose only reading was measured (and attempted) `ago` before now.
    fn read_ago(ago: TimeDelta) -> Memory {
        let mut m = Memory::default();
        m.record(Ok(reading("Europe/Paris", now() - ago)), now() - ago);
        m
    }

    fn reads(reason: Reason, memory: &Memory) -> bool {
        decide(reason, memory, now()) == Decision::Read
    }

    const ALL: [Reason; 5] = [
        Reason::Launch,
        Reason::Focus,
        Reason::ZoneChange,
        Reason::Confirm,
        Reason::Peek,
    ];

    #[test]
    fn peek_never_reads() {
        for memory in [
            Memory::default(),
            read_ago(TimeDelta::hours(5)),
            read_ago(TimeDelta::minutes(30)),
        ] {
            assert!(!reads(Reason::Peek, &memory));
        }
    }

    #[test]
    fn launch_reads_only_when_nothing_is_remembered() {
        assert!(reads(Reason::Launch, &Memory::default()));
        assert!(!reads(Reason::Launch, &read_ago(TimeDelta::hours(5))));
        assert!(!reads(Reason::Launch, &read_ago(TimeDelta::minutes(10))));
    }

    #[test]
    fn focus_reads_when_the_newest_reading_is_over_two_hours_old() {
        assert!(reads(Reason::Focus, &Memory::default()));
        assert!(!reads(Reason::Focus, &read_ago(TimeDelta::minutes(30))));
        assert!(!reads(Reason::Focus, &read_ago(FOCUS_STALE)));
        assert!(reads(
            Reason::Focus,
            &read_ago(FOCUS_STALE + TimeDelta::seconds(1))
        ));
        assert!(reads(Reason::Focus, &read_ago(TimeDelta::hours(9))));
    }

    #[test]
    fn a_zone_change_reads() {
        assert!(reads(Reason::ZoneChange, &Memory::default()));
        assert!(reads(Reason::ZoneChange, &read_ago(TimeDelta::minutes(5))));
        assert!(reads(Reason::ZoneChange, &read_ago(TimeDelta::hours(5))));
    }

    #[test]
    fn confirm_reads_only_between_ten_minutes_and_three_hours_after_the_newest_reading() {
        assert!(
            !reads(Reason::Confirm, &Memory::default()),
            "nothing to confirm"
        );
        assert!(!reads(Reason::Confirm, &read_ago(TimeDelta::minutes(9))));
        assert!(reads(Reason::Confirm, &read_ago(CONFIRM_AFTER)));
        assert!(reads(Reason::Confirm, &read_ago(TimeDelta::hours(1))));
        assert!(reads(Reason::Confirm, &read_ago(CONFIRM_WITHIN)));
        assert!(!reads(
            Reason::Confirm,
            &read_ago(CONFIRM_WITHIN + TimeDelta::seconds(1))
        ));
    }

    #[test]
    fn a_failed_read_is_not_retried_within_the_hour_for_any_reason() {
        let mut memory = Memory::default();
        memory.record(Err(LocationFault::Timeout), now() - TimeDelta::minutes(59));
        for reason in ALL {
            assert!(!reads(reason, &memory), "{reason:?}");
        }
        let mut memory = Memory::default();
        memory.record(Err(LocationFault::Off), now() - RETRY_AFTER_FAILURE);
        assert!(reads(Reason::Launch, &memory));
        assert!(reads(Reason::ZoneChange, &memory));
        // With an older reading kept, a failure 30 minutes ago still holds focus and zone change off.
        let mut memory = read_ago(TimeDelta::hours(4));
        memory.record(Err(LocationFault::Timeout), now() - TimeDelta::minutes(30));
        assert!(!reads(Reason::Focus, &memory));
        assert!(!reads(Reason::ZoneChange, &memory));
    }

    #[test]
    fn nothing_reads_again_within_two_minutes_of_the_last_attempt() {
        // The throttle: whatever the webview asks, the remembered answer within the floor.
        let memory = read_ago(TimeDelta::seconds(90));
        for reason in ALL {
            assert!(!reads(reason, &memory), "{reason:?}");
        }
        assert!(reads(Reason::ZoneChange, &read_ago(MIN_GAP)));
        // The floor runs from the last ATTEMPT, not from the fix's own time: a fix 4 minutes old
        // read 30 seconds ago still holds every reason off, a zone change included...
        let mut memory = Memory::default();
        memory.record(
            Ok(reading("Europe/Paris", now() - TimeDelta::minutes(4))),
            now() - TimeDelta::seconds(30),
        );
        for reason in ALL {
            assert!(!reads(reason, &memory), "{reason:?}");
        }
        // ...and the same fix with the attempt MIN_GAP ago lets a zone change read.
        let mut memory = Memory::default();
        memory.record(
            Ok(reading("Europe/Paris", now() - TimeDelta::minutes(4))),
            now() - MIN_GAP,
        );
        assert!(reads(Reason::ZoneChange, &memory));
    }

    #[test]
    fn a_clock_set_back_never_holds_reads_off() {
        // The reading and both attempts are stamped an hour in the future: stale, not recent.
        let ahead = now() + TimeDelta::hours(1);
        let mut memory = Memory::default();
        memory.record(Ok(reading("Europe/London", ahead)), ahead);
        assert!(reads(Reason::Focus, &memory));
        assert!(reads(Reason::ZoneChange, &memory));
        assert!(
            !reads(Reason::Confirm, &memory),
            "a future reading confirms nothing"
        );
        memory.record(Err(LocationFault::Timeout), ahead);
        assert!(reads(Reason::ZoneChange, &memory));
    }

    #[test]
    fn only_an_opted_in_device_reads_and_only_from_a_window_that_may() {
        let empty = Memory::default();
        for reason in ALL {
            for may_read in [true, false] {
                assert_eq!(
                    plan(false, may_read, reason, &empty, now()),
                    Plan::NotOptedIn,
                    "refused without the credential: {reason:?}"
                );
            }
            // Any other window: what is remembered, never a read.
            assert_eq!(plan(true, false, reason, &empty, now()), Plan::Cache);
        }
        assert_eq!(plan(true, true, Reason::Launch, &empty, now()), Plan::Read);
        assert_eq!(plan(true, true, Reason::Peek, &empty, now()), Plan::Cache);
    }

    #[test]
    fn two_newest_readings_are_kept_newest_first() {
        let mut memory = Memory::default();
        let t = |m: i64| now() - TimeDelta::minutes(m);
        memory.record(Ok(reading("Europe/London", t(30))), t(30));
        memory.record(Ok(reading("Europe/Paris", t(15))), t(15));
        memory.record(Ok(reading("Europe/Madrid", t(1))), t(1));
        let shown = memory.state();
        assert_eq!(
            shown.reads,
            [
                reading("Europe/Madrid", t(1)),
                reading("Europe/Paris", t(15))
            ]
        );
        // A fix older than both (a clock that moved) doesn't push a newer one out.
        memory.record(Ok(reading("Europe/Rome", t(60))), now());
        assert_eq!(
            memory.state().reads,
            [
                reading("Europe/Madrid", t(1)),
                reading("Europe/Paris", t(15))
            ]
        );
    }

    #[test]
    fn the_same_fix_handed_back_twice_is_one_reading() {
        let mut memory = Memory::default();
        let at = now() - TimeDelta::minutes(3);
        memory.record(
            Ok(reading("Europe/Paris", at)),
            now() - TimeDelta::minutes(3),
        );
        memory.record(Ok(reading("Europe/Paris", at)), now());
        assert_eq!(memory.state().reads, [reading("Europe/Paris", at)]);
    }

    #[test]
    fn a_failure_keeps_the_readings_and_says_why() {
        let mut memory = read_ago(TimeDelta::hours(1));
        memory.record(Err(LocationFault::Denied), now());
        let shown = memory.state();
        assert_eq!(shown.status, LocationStatus::Denied);
        assert_eq!(shown.reads.len(), 1);
        assert_eq!(shown.checked_at.as_deref(), Some("2026-11-29T12:00:00Z"));
        // A later success says ok again and lifts the hour's wait.
        memory.record(
            Ok(reading("Europe/Paris", now() + TimeDelta::hours(2))),
            now() + TimeDelta::hours(2),
        );
        assert_eq!(memory.state().status, LocationStatus::Ok);
        assert_eq!(memory.last_failure, None);
    }

    #[test]
    fn one_read_at_a_time() {
        let runtime = Runtime::default();
        let first = runtime.begin().expect("the first read may run");
        assert!(runtime.begin().is_none(), "a second caller gets the memory");
        assert!(runtime.begin().is_none());
        runtime.finish(first, Ok(reading("Europe/Paris", now())), now());
        let second = runtime.begin().expect("free again once the first is over");
        drop(second);
        assert!(
            runtime.begin().is_some(),
            "a dropped ticket frees the lock too"
        );
    }

    #[test]
    fn a_read_that_panics_frees_the_lock() {
        let runtime = std::sync::Arc::new(Runtime::default());
        let r = runtime.clone();
        let _ = std::thread::spawn(move || {
            let _ticket = r.begin().unwrap();
            panic!("the reader failed");
        })
        .join();
        assert!(runtime.begin().is_some());
    }

    #[test]
    fn turning_off_forgets_and_disowns_the_read_in_flight() {
        let runtime = Runtime::default();
        let earlier = runtime.begin().unwrap();
        runtime.finish(earlier, Ok(reading("Europe/Paris", now())), now());
        assert_eq!(runtime.memory().state().reads.len(), 1);

        let ticket = runtime.begin().unwrap();
        let generation = ticket.generation();
        assert!(runtime.is_current(generation));
        runtime.forget();
        assert!(
            !runtime.is_current(generation),
            "the reader is told to stop"
        );
        assert_eq!(runtime.memory(), Memory::default());
        // The answer that comes back after the switch-off is dropped.
        assert!(!runtime.finish(ticket, Ok(reading("Europe/Madrid", now())), now()));
        assert_eq!(runtime.memory(), Memory::default());
        // A read begun after it reports as usual.
        let fresh = runtime.begin().unwrap();
        assert!(runtime.finish(fresh, Err(LocationFault::Timeout), now()));
        assert_eq!(runtime.memory().state().status, LocationStatus::Timeout);
    }

    #[test]
    fn the_ipc_shape_has_no_coordinate_field() {
        let mut memory = Memory::default();
        memory.record(
            Ok(LocationReading {
                zones: vec!["Europe/London".to_owned(), "Europe/Paris".to_owned()],
                at: now() - TimeDelta::seconds(30),
            }),
            now(),
        );
        let shape = serde_json::to_value(memory.state()).unwrap();
        assert_eq!(
            shape,
            serde_json::json!({
                "reads": [{ "zones": ["Europe/London", "Europe/Paris"], "at": "2026-11-29T11:59:30Z" }],
                "status": "ok",
                "checked_at": "2026-11-29T12:00:00Z",
            })
        );
        // Exactly these keys, at both levels: a position field added later fails here.
        let mut keys: Vec<&String> = shape.as_object().unwrap().keys().collect();
        keys.sort();
        assert_eq!(keys, ["checked_at", "reads", "status"]);
        let mut inner: Vec<&String> = shape["reads"][0].as_object().unwrap().keys().collect();
        inner.sort();
        assert_eq!(inner, ["at", "zones"]);
        assert_eq!(
            serde_json::to_value(LocationState::not_opted_in()).unwrap(),
            serde_json::json!({ "reads": [], "status": "not_opted_in", "checked_at": null })
        );
        assert_eq!(
            serde_json::to_value(Memory::default().state()).unwrap(),
            serde_json::json!({ "reads": [], "status": "ok", "checked_at": null })
        );
    }

    #[test]
    fn every_fault_is_a_status_of_the_same_name() {
        for fault in [
            LocationFault::Off,
            LocationFault::Denied,
            LocationFault::Unavailable,
            LocationFault::NotInstalled,
            LocationFault::Timeout,
            LocationFault::NoFix,
            LocationFault::TooCoarse,
        ] {
            assert_eq!(
                serde_json::to_value(LocationStatus::from(fault)).unwrap(),
                serde_json::to_value(fault).unwrap()
            );
        }
    }

    #[test]
    fn reasons_arrive_as_snake_case_names_and_nothing_else() {
        for (word, reason) in [
            ("launch", Reason::Launch),
            ("focus", Reason::Focus),
            ("zone_change", Reason::ZoneChange),
            ("confirm", Reason::Confirm),
            ("peek", Reason::Peek),
        ] {
            assert_eq!(
                serde_json::from_value::<Reason>(serde_json::json!(word)).unwrap(),
                reason
            );
        }
        for bad in ["Launch", "zoneChange", "read", ""] {
            assert!(serde_json::from_value::<Reason>(serde_json::json!(bad)).is_err());
        }
    }

    // ---- `answer`: one call, with a fake clock and a fake reader ------------------------------

    use std::cell::Cell;

    type Outcome = Result<Result<LocationReading, LocationFault>, String>;

    /// A reader that must never run: it notes being called.
    fn never<'a>(called: &'a Cell<bool>) -> impl FnOnce(u64) -> std::future::Ready<Outcome> + 'a {
        move |_| {
            called.set(true);
            std::future::ready(Ok(Err(LocationFault::Timeout)))
        }
    }

    /// A reader that answers `zone`, measured just now.
    fn finds(zone: &'static str) -> impl FnOnce(u64) -> std::future::Ready<Outcome> {
        move |_| std::future::ready(Ok(Ok(reading(zone, now()))))
    }

    #[tokio::test]
    async fn a_call_reads_and_remembers() {
        let runtime = Runtime::default();
        let seen = runtime.generation();
        let shown = answer(
            &runtime,
            true,
            seen,
            true,
            Reason::Launch,
            now,
            finds("Europe/Paris"),
        )
        .await;
        assert_eq!(shown.reads, [reading("Europe/Paris", now())]);
        assert_eq!(shown.status, LocationStatus::Ok);
        assert!(runtime.begin().is_some(), "the lock is free again");
    }

    #[tokio::test]
    async fn the_second_caller_gets_the_memory_while_the_first_is_reading() {
        let runtime = Runtime::default();
        let mut first = Memory::default();
        first.record(
            Ok(reading("Europe/London", now() - TimeDelta::hours(5))),
            now() - TimeDelta::hours(5),
        );
        {
            let ticket = runtime.begin().unwrap();
            runtime.finish(
                ticket,
                Ok(reading("Europe/London", now() - TimeDelta::hours(5))),
                now() - TimeDelta::hours(5),
            );
        }
        let second_called = Cell::new(false);
        let second_answer = Cell::new(None);
        let seen = runtime.generation();
        let shown = answer(&runtime, true, seen, true, Reason::ZoneChange, now, |_| {
            let runtime = &runtime;
            let second_called = &second_called;
            let second_answer = &second_answer;
            async move {
                // While this read runs, another window asks: it gets the memory at once.
                let other = answer(
                    runtime,
                    true,
                    runtime.generation(),
                    true,
                    Reason::ZoneChange,
                    now,
                    never(second_called),
                )
                .await;
                second_answer.set(Some(other));
                Ok(Ok(reading("Europe/Paris", now())))
            }
        })
        .await;
        assert!(!second_called.get(), "the second caller never reads");
        assert_eq!(second_answer.take(), Some(first.state()));
        assert_eq!(shown.reads[0], reading("Europe/Paris", now()));
    }

    #[tokio::test]
    async fn a_reader_that_panics_is_a_timeout_and_frees_the_lock() {
        let runtime = Runtime::default();
        let seen = runtime.generation();
        let shown = answer(&runtime, true, seen, true, Reason::Launch, now, |_| async {
            tokio::task::spawn_blocking(|| -> Result<LocationReading, LocationFault> {
                panic!("the reader failed")
            })
            .await
            .map_err(|e| e.to_string())
        })
        .await;
        assert_eq!(shown.status, LocationStatus::Timeout);
        assert!(shown.reads.is_empty());
        assert!(runtime.begin().is_some(), "the lock is free again");
    }

    #[tokio::test]
    async fn a_read_that_finished_since_the_first_look_answers_this_call() {
        let runtime = Runtime::default();
        let called = Cell::new(false);
        let looks = Cell::new(0);
        // The clock is read after the first look's memory: on that first reading of it, another
        // read finishes, between the plan (nothing remembered: launch reads) and the lock.
        let clock = || {
            looks.set(looks.get() + 1);
            if looks.get() == 1 {
                let ticket = runtime.begin().unwrap();
                runtime.finish(ticket, Ok(reading("Europe/Madrid", now())), now());
            }
            now()
        };
        let seen = runtime.generation();
        let shown = answer(
            &runtime,
            true,
            seen,
            true,
            Reason::Launch,
            clock,
            never(&called),
        )
        .await;
        assert!(
            !called.get(),
            "the second look saw the read and didn't read again"
        );
        assert_eq!(shown.reads, [reading("Europe/Madrid", now())]);
    }

    #[tokio::test]
    async fn turning_off_after_the_opt_in_was_read_stops_the_read() {
        // The race: the call reads "opted in", the person turns location off (the switch forgets
        // before writing the row), and only then does the call reach the lock. It must not read.
        let runtime = Runtime::default();
        let seen = runtime.generation();
        runtime.forget();
        let called = Cell::new(false);
        let shown = answer(
            &runtime,
            true,
            seen,
            true,
            Reason::Launch,
            now,
            never(&called),
        )
        .await;
        assert!(!called.get(), "no read after the switch-off");
        assert!(shown.reads.is_empty());
        assert_eq!(runtime.memory(), Memory::default());
    }

    #[tokio::test]
    async fn a_read_begun_before_the_row_was_written_off_is_thrown_away() {
        // The other half: the call read "opted in" after the switch's first forget but before its
        // row write, so it reads; the switch forgets again once the row is written, while the read
        // runs. Its answer is dropped and nothing is remembered.
        let runtime = Runtime::default();
        let seen = runtime.generation();
        let shown = answer(
            &runtime,
            true,
            seen,
            true,
            Reason::Launch,
            now,
            |generation| {
                let runtime = &runtime;
                async move {
                    assert!(runtime.is_current(generation));
                    runtime.forget();
                    assert!(
                        !runtime.is_current(generation),
                        "the reader is told to stop"
                    );
                    Ok(Ok(reading("Europe/Paris", now())))
                }
            },
        )
        .await;
        assert!(shown.reads.is_empty());
        assert_eq!(runtime.memory(), Memory::default());
    }

    #[tokio::test]
    async fn not_opted_in_forgets_what_an_earlier_opt_in_left() {
        let runtime = Runtime::default();
        let ticket = runtime.begin().unwrap();
        runtime.finish(ticket, Err(LocationFault::Timeout), now());
        let ticket = runtime.begin().unwrap();
        runtime.finish(ticket, Ok(reading("Europe/Paris", now())), now());
        let before = runtime.generation();
        let called = Cell::new(false);
        let shown = answer(
            &runtime,
            false,
            before,
            true,
            Reason::Peek,
            now,
            never(&called),
        )
        .await;
        assert_eq!(shown, LocationState::not_opted_in());
        assert!(!called.get());
        assert_eq!(
            runtime.memory(),
            Memory::default(),
            "readings and the failure are gone"
        );
        assert_ne!(
            runtime.generation(),
            before,
            "and a read in flight is disowned"
        );
        // With nothing remembered there is nothing to forget, and nothing is disowned.
        let quiet = runtime.generation();
        answer(
            &runtime,
            false,
            quiet,
            true,
            Reason::Launch,
            now,
            never(&called),
        )
        .await;
        assert_eq!(runtime.generation(), quiet);
        // A stale "off": the call read the opt-in, then the person turned it on (a forget) and a
        // read found Paris. The stale call answers not_opted_in but leaves the new memory alone.
        let stale = runtime.generation();
        runtime.forget();
        let ticket = runtime.begin().unwrap();
        runtime.finish(ticket, Ok(reading("Europe/Paris", now())), now());
        let shown = answer(
            &runtime,
            false,
            stale,
            true,
            Reason::Peek,
            now,
            never(&called),
        )
        .await;
        assert_eq!(shown, LocationState::not_opted_in());
        assert_eq!(
            runtime.memory().state().reads,
            [reading("Europe/Paris", now())]
        );
    }

    // ---- `call` and `switch`: the ordering the commands rely on ------------------------------

    #[tokio::test]
    async fn a_call_reads_the_opt_in_and_then_answers() {
        let runtime = Runtime::default();
        let shown: Result<_, ()> = call(
            &runtime,
            || async { Ok(true) },
            true,
            Reason::Launch,
            now,
            finds("Europe/Paris"),
        )
        .await;
        assert_eq!(shown.unwrap().reads, [reading("Europe/Paris", now())]);
    }

    #[tokio::test]
    async fn a_switch_while_the_opt_in_is_being_read_stops_the_call_reading() {
        // The opt-in read says "on", but the person turned location off while it ran (the switch
        // forgets). The generation was noted before the opt-in read, so the call must not read.
        let runtime = Runtime::default();
        let called = Cell::new(false);
        let shown: Result<_, ()> = call(
            &runtime,
            || {
                runtime.forget();
                async { Ok(true) }
            },
            true,
            Reason::Launch,
            now,
            never(&called),
        )
        .await;
        assert!(!called.get(), "no read on an opt-in that may be stale");
        assert!(shown.unwrap().reads.is_empty());
    }

    #[tokio::test]
    async fn an_opt_in_that_cant_be_read_is_the_calls_error_and_nothing_reads() {
        let runtime = Runtime::default();
        let called = Cell::new(false);
        let shown = call(
            &runtime,
            || async { Err("the vault is locked") },
            true,
            Reason::Launch,
            now,
            never(&called),
        )
        .await;
        assert_eq!(shown, Err("the vault is locked"));
        assert!(!called.get());
    }

    /// A memory with one reading, as an earlier read left it.
    fn remembered(runtime: &Runtime) {
        let ticket = runtime.begin().unwrap();
        runtime.finish(ticket, Ok(reading("Europe/Paris", now())), now());
    }

    #[tokio::test]
    async fn switching_off_forgets_before_the_write_and_again_after_it() {
        let runtime = Runtime::default();
        remembered(&runtime);
        let at_write = Cell::new(None);
        let written = switch(&runtime, false, || {
            // Nothing is remembered by the time the row is written...
            at_write.set(Some(runtime.memory()));
            // ...and a read that finishes in the gap is remembered for now.
            remembered(&runtime);
            async { Ok::<bool, String>(false) }
        })
        .await;
        assert_eq!(written, Ok(false));
        assert_eq!(at_write.take(), Some(Memory::default()));
        assert_eq!(
            runtime.memory(),
            Memory::default(),
            "the gap's read is wiped too"
        );
    }

    #[tokio::test]
    async fn switching_on_forgets_after_the_write_only() {
        let runtime = Runtime::default();
        remembered(&runtime);
        let before = runtime.memory();
        let at_write = Cell::new(None);
        let written = switch(&runtime, true, || {
            at_write.set(Some(runtime.memory()));
            async { Ok::<bool, String>(true) }
        })
        .await;
        assert_eq!(written, Ok(true));
        assert_eq!(
            at_write.take(),
            Some(before),
            "not forgotten before an opt-in"
        );
        assert_eq!(runtime.memory(), Memory::default(), "but afresh after it");
    }

    #[tokio::test]
    async fn a_write_that_fails_still_forgets_in_both_directions() {
        for on in [true, false] {
            let runtime = Runtime::default();
            remembered(&runtime);
            let generation = runtime.generation();
            let written = switch(&runtime, on, || {
                remembered(&runtime);
                async { Err::<bool, &str>("the store isn't open") }
            })
            .await;
            assert_eq!(written, Err("the store isn't open"), "on: {on}");
            assert_eq!(runtime.memory(), Memory::default(), "on: {on}");
            assert!(
                !runtime.is_current(generation),
                "a read in flight is disowned (on: {on})"
            );
        }
    }
}
