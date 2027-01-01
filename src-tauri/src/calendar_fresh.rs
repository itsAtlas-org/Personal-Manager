// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Keeping Google calendars fresh between full syncs (#884, F3; Bobby: "google change, pm needs me to
//! press refresh … it should be maybe 30 seconds or at most a minute").
//!
//! A full sync re-downloads every selected calendar's whole mirrored band, every iCal feed and every
//! account's calendar list, so it runs every 15 minutes. In between, while PM's window is on screen,
//! the webview asks about every 30 seconds, and every 10 while it shows a calendar, for a cheap check: one small request per Google calendar,
//! "which events changed since H?" (`calendar::check_for_changes`: ids and timestamps only), and only a
//! calendar that answers with something new is fetched again.
//!
//! H, the high-water mark, is read off Google's own clock (the `Date` header of a reply), never this
//! computer's: the laptop's clock can run hours fast, and an `updatedMin` in Google's future would hide
//! every change for as long as it ran ahead. H is set back by [`LAG`] to cover the moment between a
//! change and its showing in a listing; what that overlap lists again is recognised by its
//! (id, updated) and isn't counted as new.
//!
//! This module is the bookkeeping only, pure apart from the `Instant`s it is handed, so it tests
//! without a network or a clock; `commands::calendars` does the I/O around it.

use chrono::{DateTime, TimeDelta, Utc};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

/// How far behind Google's clock H is kept: a change can take a moment to show in a listing.
pub fn lag() -> TimeDelta {
    TimeDelta::seconds(60)
}

/// The shortest gap between two checks, however often one is asked for (the tick, the window coming
/// back into view, a focus). Just under the shortest wait between two ticks of the webview's 10 seconds,
/// which vary by a quarter: with more, every tick that came early would be lost.
pub const MIN_GAP: Duration = Duration::from_secs(7);

/// With many calendars the gap is longer: this much for each, so 240 of these requests a minute at the
/// most. Google allows a person 600 a minute, for all their devices and PM's other requests together.
const GAP_PER_CALENDAR: Duration = Duration::from_millis(250);

/// After a failed check or fetch: wait 30 s, doubling each time, to at most 15 minutes (the full
/// sync's own cadence), as Google asks of a client that keeps failing.
const BACKOFF_BASE: Duration = Duration::from_secs(30);
const BACKOFF_MAX: Duration = Duration::from_secs(15 * 60);

/// What PM knows about keeping each Google calendar fresh. In memory only: after a restart the first
/// full sync sets it up again.
#[derive(Default)]
pub struct Freshness {
    calendars: HashMap<String, CalendarFresh>,
    last_check: Option<Instant>,
    /// Apple's side of the change check.
    pub icloud: Watch,
}

/// The shortest gap between two iCloud change checks. The webview asks every two minutes and on
/// focus; Apple throttles and publishes no limits, so focus alone must not turn into a stream.
pub const ICLOUD_MIN_GAP: Duration = Duration::from_secs(30);

/// What PM knows about keeping iCloud calendars fresh, in memory only. iCloud has no "what changed
/// since" across calendars: one request lists every calendar's version, and a calendar is read again
/// when its version isn't the one last applied.
///
/// A failure is the account's (Apple is busy, or its calendar list can't be read) or one calendar's,
/// and is kept by the id of whose it is: a calendar that fails waits on its own while the others go
/// on. Only a throttle holds back the full sync too, which is what finds a moved account again.
#[derive(Default)]
pub struct Watch {
    /// The version each calendar had when its changes were last applied whole.
    seen: HashMap<String, String>,
    /// The failures in a row of an account (by Apple ID) or a calendar (by its id).
    waiting: HashMap<String, Waiting>,
    /// How many times in a row an account's calendar home gave no answer at all.
    silent: HashMap<String, u32>,
    last_check: Option<Instant>,
}

/// One run of failures.
struct Waiting {
    failures: u32,
    /// When to ask again.
    until: Instant,
    /// Apple asked PM to wait, rather than answering wrongly.
    throttled: bool,
}

/// How many times in a row a calendar home may give no answer before PM looks for it from the start.
/// (Offline, the look costs the one request the home would have.)
const SILENT_HOME: u32 = 3;

impl Watch {
    /// Whether a check may run now: none ran in the last [`ICLOUD_MIN_GAP`]. Notes this one as run.
    pub fn begin_check(&mut self, now: Instant) -> bool {
        if self
            .last_check
            .is_some_and(|last| now.saturating_duration_since(last) < ICLOUD_MIN_GAP)
        {
            return false;
        }
        self.last_check = Some(now);
        true
    }

    /// Whether the change check may ask for this account or calendar now (it isn't waiting out a
    /// failure).
    pub fn may_ask(&self, id: &str, now: Instant) -> bool {
        self.waiting.get(id).is_none_or(|w| now >= w.until)
    }

    /// Whether Apple asked PM to leave this account alone for now, which every sync keeps to.
    pub fn throttled(&self, account: &str, now: Instant) -> bool {
        self.waiting
            .get(account)
            .is_some_and(|w| w.throttled && now < w.until)
    }

    /// Whether `calendar_id` has moved since it was last applied. An empty version (iCloud gave
    /// none) always has.
    pub fn moved(&self, calendar_id: &str, version: &str) -> bool {
        version.is_empty() || self.seen.get(calendar_id).is_none_or(|v| v != version)
    }

    /// Everything `version` stands for is in the mirror. Only ever called after that.
    pub fn applied(&mut self, calendar_id: &str, version: &str) {
        self.seen
            .insert(calendar_id.to_string(), version.to_string());
    }

    /// An account or a calendar failed in a way of its own: the change check waits before asking
    /// for it again, doubling each time ([`backoff`]).
    pub fn failed(&mut self, id: &str, now: Instant) {
        self.wait(id, now, Duration::ZERO, false);
    }

    /// Apple is busy: wait before asking this account for anything again, doubling each time and
    /// never less than its Retry-After.
    pub fn busy(&mut self, account: &str, now: Instant, retry_after: Option<Duration>) {
        self.wait(account, now, retry_after.unwrap_or_default(), true);
    }

    fn wait(&mut self, id: &str, now: Instant, at_least: Duration, throttled: bool) {
        let failures = self
            .waiting
            .get(id)
            .map_or(0, |w| w.failures)
            .saturating_add(1);
        self.waiting.insert(
            id.to_string(),
            Waiting {
                failures,
                until: now + backoff(failures).max(at_least),
                throttled,
            },
        );
    }

    /// An account's whole turn got through, or a calendar was read: its run of failures is over.
    /// Never called for an account because one request of its turn succeeded: Apple can give the
    /// list and refuse the calendars, and the wait would then never grow.
    pub fn answered(&mut self, id: &str) {
        self.waiting.remove(id);
    }

    /// The account's calendar home gave no answer.
    pub fn home_silent(&mut self, account: &str) {
        let n = self.silent.entry(account.to_string()).or_default();
        *n = n.saturating_add(1);
    }

    /// The account's calendar home answered, whatever it said.
    pub fn home_answered(&mut self, account: &str) {
        self.silent.remove(account);
    }

    /// Whether the home has been silent long enough to look for it from the start.
    pub fn look_for_home(&self, account: &str) -> bool {
        self.silent.get(account).is_some_and(|n| *n >= SILENT_HOME)
    }

    /// The account was just linked or reconnected, or its calendars turned on: Apple has answered,
    /// so nothing PM waited for, of the account or of its calendars (their ids start with
    /// `calendars`), holds the next sync back.
    pub fn start_over(&mut self, account: &str, calendars: &str) {
        self.waiting
            .retain(|id, _| id != account && !id.starts_with(calendars));
        self.silent.remove(account);
    }

    /// Every wait is over, as if that much time had passed. The counts of failures stay.
    #[cfg(test)]
    pub fn wait_out(&mut self) {
        let now = Instant::now();
        for w in self.waiting.values_mut() {
            w.until = now;
        }
    }
}

#[derive(Default)]
struct CalendarFresh {
    /// The `updatedMin` of the next check, by Google's clock. `None` until a complete fetch has read
    /// Google's clock for this calendar.
    since: Option<DateTime<Utc>>,
    /// Changes already fetched, as (event id, updated): the [`lag`] overlap lists them again.
    absorbed: HashSet<(String, String)>,
    failures: u32,
    retry_at: Option<Instant>,
    /// Google wants the account signed in again: no checks until a full sync gets through.
    needs_sign_in: bool,
    /// When a fetch last ran without giving PM Google's clock (no `Date` header): not again before
    /// the backoff's longest wait, so a reply missing it can't turn every check into a fetch.
    blind_fetch: Option<Instant>,
}

/// What to do about one calendar now.
#[derive(Debug, PartialEq)]
pub enum Plan {
    /// Leave it: it's waiting out a failure, or its account needs signing in again.
    Skip,
    /// Fetch it: nothing yet says from when to check.
    Fetch,
    /// Ask Google what changed since this time.
    Check(DateTime<Utc>),
}

/// What a check found.
#[derive(Debug, PartialEq)]
pub enum Verdict {
    Unchanged,
    Changed,
}

impl Freshness {
    /// Whether a check may run now: none ran in the last [`MIN_GAP`], or longer with many calendars.
    /// Notes this one as run.
    pub fn begin_check(&mut self, now: Instant) -> bool {
        let known = u32::try_from(self.calendars.len()).unwrap_or(u32::MAX);
        let gap = MIN_GAP.max(GAP_PER_CALENDAR.saturating_mul(known));
        if self
            .last_check
            .is_some_and(|last| now.saturating_duration_since(last) < gap)
        {
            return false;
        }
        self.last_check = Some(now);
        true
    }

    /// Forget every calendar not in `selected` (unticked, disconnected).
    pub fn keep_only(&mut self, selected: &HashSet<&str>) {
        self.calendars
            .retain(|id, _| selected.contains(id.as_str()));
    }

    /// What to do about `calendar_id` now.
    pub fn plan(&self, calendar_id: &str, now: Instant) -> Plan {
        let Some(c) = self.calendars.get(calendar_id) else {
            return Plan::Fetch;
        };
        if c.needs_sign_in || c.retry_at.is_some_and(|at| now < at) {
            return Plan::Skip;
        }
        match c.since {
            Some(since) => Plan::Check(since),
            None if c
                .blind_fetch
                .is_some_and(|at| now.saturating_duration_since(at) < BACKOFF_MAX) =>
            {
                Plan::Skip
            }
            None => Plan::Fetch,
        }
    }

    /// A check's answer: the (id, updated) pairs it listed, whether there were more than it read, and
    /// Google's clock. Nothing new: H moves up to Google's time (less the [`lag`]), and a run of
    /// failures is over. Something new: the fetch that follows decides that ([`Self::fetched`] ends
    /// the run, [`Self::failed`] extends it), so a calendar whose fetch keeps failing still backs off.
    pub fn checked(
        &mut self,
        calendar_id: &str,
        items: &[(String, String)],
        more: bool,
        server_time: Option<DateTime<Utc>>,
    ) -> Verdict {
        let c = self.calendars.entry(calendar_id.to_string()).or_default();
        if more || items.iter().any(|item| !c.absorbed.contains(item)) {
            return Verdict::Changed;
        }
        c.failures = 0;
        c.retry_at = None;
        if let Some(t) = server_time {
            let next = t - lag();
            if c.since.is_none_or(|since| next > since) {
                c.since = Some(next);
            }
        }
        c.prune();
        Verdict::Unchanged
    }

    /// A complete fetch landed. H becomes Google's time when it answered the fetch's first page (less
    /// the [`lag`]), the changes the check that asked for it listed are absorbed, and any failure or
    /// sign-in pause is over.
    pub fn fetched(
        &mut self,
        calendar_id: &str,
        server_time: Option<DateTime<Utc>>,
        absorb: &[(String, String)],
        now: Instant,
    ) {
        let c = self.calendars.entry(calendar_id.to_string()).or_default();
        c.failures = 0;
        c.retry_at = None;
        c.needs_sign_in = false;
        c.absorbed.extend(absorb.iter().cloned());
        match server_time {
            Some(t) => {
                c.since = Some(t - lag());
                c.blind_fetch = None;
            }
            None => c.blind_fetch = Some(now),
        }
        c.prune();
    }

    /// Google refused a check or a fetch, or answered it wrongly: wait before the next try (doubling
    /// each time), and stop altogether while the account needs signing in again.
    ///
    /// Returns how many failures in a row that makes and how long the calendar now waits, for the
    /// log line (`failure_line` in `commands::calendars`).
    pub fn failed(
        &mut self,
        calendar_id: &str,
        now: Instant,
        needs_sign_in: bool,
    ) -> (u32, Duration) {
        let c = self.calendars.entry(calendar_id.to_string()).or_default();
        c.failures = c.failures.saturating_add(1);
        let wait = backoff(c.failures);
        c.retry_at = Some(now + wait);
        c.needs_sign_in |= needs_sign_in;
        (c.failures, wait)
    }

    /// A check or fetch never reached Google (offline, no DNS, a connection that timed out): try again
    /// with the next check, without counting it. Google's back-off is for its own refusals; counting
    /// a dropped hotspot would leave PM up to 15 minutes behind once the connection came back.
    pub fn unreachable(&mut self, calendar_id: &str, now: Instant) -> Duration {
        let c = self.calendars.entry(calendar_id.to_string()).or_default();
        c.retry_at = Some(now + MIN_GAP);
        MIN_GAP
    }
}

impl CalendarFresh {
    /// Drop absorbed changes older than H: a check from H on can never list them again.
    fn prune(&mut self) {
        let Some(since) = self.since else {
            return;
        };
        self.absorbed.retain(|(_, updated)| {
            DateTime::parse_from_rfc3339(updated)
                .map(|u| u.with_timezone(&Utc) >= since)
                .unwrap_or(true)
        });
    }
}

/// The wait after `failures` failures in a row: 30 s, 1 min, 2 min … at most 15 min.
pub fn backoff(failures: u32) -> Duration {
    let doublings = failures.saturating_sub(1).min(16);
    BACKOFF_BASE
        .saturating_mul(1u32 << doublings)
        .min(BACKOFF_MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    fn item(id: &str, updated: &str) -> (String, String) {
        (id.to_string(), updated.to_string())
    }

    /// A calendar PM has never fetched is fetched; once a fetch has read Google's clock, it is
    /// checked from that time less the lag, never from this computer's clock.
    #[test]
    fn a_calendar_is_checked_from_googles_clock_after_its_first_fetch() {
        let now = Instant::now();
        let mut f = Freshness::default();
        assert_eq!(f.plan("cal", now), Plan::Fetch);
        f.fetched("cal", Some(t("2026-10-10T10:00:00Z")), &[], now);
        assert_eq!(f.plan("cal", now), Plan::Check(t("2026-10-10T09:59:00Z")));
    }

    /// Nothing listed, or only what was already fetched: unchanged, and H moves up with Google's
    /// clock. Anything new, or more than one page: changed, and H waits for the fetch.
    #[test]
    fn only_a_change_not_yet_fetched_counts() {
        let now = Instant::now();
        let mut f = Freshness::default();
        f.fetched(
            "cal",
            Some(t("2026-10-10T10:00:00Z")),
            &[item("a", "2026-10-10T09:59:30Z")],
            now,
        );
        // The overlap lists the change the fetch already took: not new.
        let seen = [item("a", "2026-10-10T09:59:30Z")];
        assert_eq!(
            f.checked("cal", &seen, false, Some(t("2026-10-10T10:00:30Z"))),
            Verdict::Unchanged
        );
        assert_eq!(f.plan("cal", now), Plan::Check(t("2026-10-10T09:59:30Z")));
        // The same event changed again: new.
        let again = [item("a", "2026-10-10T10:00:10Z")];
        assert_eq!(
            f.checked("cal", &again, false, Some(t("2026-10-10T10:01:00Z"))),
            Verdict::Changed
        );
        // A changed check leaves H where it was until the fetch lands.
        assert_eq!(f.plan("cal", now), Plan::Check(t("2026-10-10T09:59:30Z")));
        assert_eq!(f.checked("cal", &[], true, None), Verdict::Changed);
        assert_eq!(f.checked("cal", &[], false, None), Verdict::Unchanged);
    }

    /// H never goes back, whatever a reply's clock says.
    #[test]
    fn the_high_water_mark_only_moves_forward() {
        let now = Instant::now();
        let mut f = Freshness::default();
        f.fetched("cal", Some(t("2026-10-10T10:00:00Z")), &[], now);
        f.checked("cal", &[], false, Some(t("2026-10-10T09:00:00Z")));
        assert_eq!(f.plan("cal", now), Plan::Check(t("2026-10-10T09:59:00Z")));
    }

    /// What the fetch absorbed is forgotten once H has passed it, so the set stays small.
    #[test]
    fn absorbed_changes_older_than_the_mark_are_dropped() {
        let now = Instant::now();
        let mut f = Freshness::default();
        f.fetched(
            "cal",
            Some(t("2026-10-10T10:00:00Z")),
            &[item("a", "2026-10-10T09:59:30Z")],
            now,
        );
        f.checked("cal", &[], false, Some(t("2026-10-10T10:05:00Z")));
        assert!(f.calendars["cal"].absorbed.is_empty());
    }

    /// A check that finds a change doesn't end a run of failures: a calendar whose fetch keeps
    /// failing after a successful check still backs off.
    #[test]
    fn a_fetch_that_keeps_failing_after_a_changed_check_backs_off() {
        let now = Instant::now();
        let mut f = Freshness::default();
        f.fetched("cal", Some(t("2026-10-10T10:00:00Z")), &[], now);
        let new = [item("a", "2026-10-10T10:00:10Z")];
        assert_eq!(f.checked("cal", &new, false, None), Verdict::Changed);
        f.failed("cal", now, false);
        assert_eq!(f.checked("cal", &new, false, None), Verdict::Changed);
        f.failed("cal", now, false);
        // Two in a row: a minute, not 30 s.
        assert_eq!(f.plan("cal", now + Duration::from_secs(31)), Plan::Skip);
        assert_eq!(
            f.plan("cal", now + Duration::from_secs(61)),
            Plan::Check(t("2026-10-10T09:59:00Z"))
        );
    }

    /// Not reaching Google at all (offline) isn't Google refusing: the next check tries again, and
    /// it never grows the wait.
    #[test]
    fn being_offline_never_grows_the_wait() {
        let now = Instant::now();
        let mut f = Freshness::default();
        f.fetched("cal", Some(t("2026-10-10T10:00:00Z")), &[], now);
        for _ in 0..5 {
            f.unreachable("cal", now);
        }
        assert_eq!(f.plan("cal", now), Plan::Skip);
        assert_eq!(
            f.plan("cal", now + Duration::from_secs(11)),
            Plan::Check(t("2026-10-10T09:59:00Z"))
        );
    }

    /// Failures back off, doubling to the full sync's 15 minutes; a sign-in problem stops checks
    /// until a full sync gets through; a success clears both.
    #[test]
    fn failures_back_off_and_a_sign_in_problem_waits_for_a_full_sync() {
        assert_eq!(backoff(1), Duration::from_secs(30));
        assert_eq!(backoff(2), Duration::from_secs(60));
        assert_eq!(backoff(3), Duration::from_secs(120));
        assert_eq!(backoff(10), Duration::from_secs(900));
        assert_eq!(backoff(u32::MAX), Duration::from_secs(900));

        let now = Instant::now();
        let mut f = Freshness::default();
        f.fetched("cal", Some(t("2026-10-10T10:00:00Z")), &[], now);
        f.failed("cal", now, false);
        assert_eq!(f.plan("cal", now), Plan::Skip);
        assert_eq!(
            f.plan("cal", now + Duration::from_secs(31)),
            Plan::Check(t("2026-10-10T09:59:00Z"))
        );
        f.failed("cal", now, true);
        assert_eq!(f.plan("cal", now + Duration::from_secs(3600)), Plan::Skip);
        f.fetched("cal", Some(t("2026-10-10T11:00:00Z")), &[], now);
        assert_eq!(f.plan("cal", now), Plan::Check(t("2026-10-10T10:59:00Z")));
    }

    /// What the log line reports: how many failures in a row, and the wait they earned. An offline
    /// calendar is never counted and waits just the minimum gap.
    #[test]
    fn a_failure_reports_its_count_and_wait() {
        let now = Instant::now();
        let mut f = Freshness::default();
        assert_eq!(f.failed("cal", now, false), (1, Duration::from_secs(30)));
        assert_eq!(f.failed("cal", now, false), (2, Duration::from_secs(60)));
        assert_eq!(f.failed("other", now, false), (1, Duration::from_secs(30)));
        assert_eq!(f.unreachable("cal", now), MIN_GAP);
    }

    /// A fetch that didn't give PM Google's clock isn't repeated on every check.
    #[test]
    fn a_fetch_without_googles_clock_is_not_repeated_at_once() {
        let now = Instant::now();
        let mut f = Freshness::default();
        f.fetched("cal", None, &[], now);
        assert_eq!(f.plan("cal", now + Duration::from_secs(60)), Plan::Skip);
        assert_eq!(f.plan("cal", now + Duration::from_secs(901)), Plan::Fetch);
    }

    /// Checks keep their distance, however often they're asked for, and more of it with many calendars.
    #[test]
    fn checks_are_spaced_out() {
        let now = Instant::now();
        let mut f = Freshness::default();
        assert!(f.begin_check(now));
        assert!(!f.begin_check(now + Duration::from_secs(6)));
        let now = now + MIN_GAP;
        assert!(f.begin_check(now));
        for n in 0..60 {
            f.fetched(&format!("cal{n}"), None, &[], now);
        }
        assert!(!f.begin_check(now + Duration::from_secs(14)));
        assert!(f.begin_check(now + Duration::from_secs(15)));
    }

    /// A calendar unticked or disconnected is forgotten.
    #[test]
    fn only_selected_calendars_are_kept() {
        let now = Instant::now();
        let mut f = Freshness::default();
        f.fetched("a", Some(t("2026-10-10T10:00:00Z")), &[], now);
        f.fetched("b", Some(t("2026-10-10T10:00:00Z")), &[], now);
        f.keep_only(&HashSet::from(["a"]));
        assert_eq!(f.plan("b", now), Plan::Fetch);
        assert_eq!(f.plan("a", now), Plan::Check(t("2026-10-10T09:59:00Z")));
    }

    /// iCloud: a calendar is read until its version has been applied, again when it moves, and
    /// always when iCloud gives no version.
    #[test]
    fn an_icloud_calendar_moves_until_its_version_is_applied() {
        let mut w = Watch::default();
        assert!(w.moved("c", "v1"));
        assert!(w.moved("c", "v1"), "asking doesn't note it");
        w.applied("c", "v1");
        assert!(!w.moved("c", "v1"));
        assert!(w.moved("c", "v2"));
        w.applied("c", "");
        assert!(w.moved("c", ""));
    }

    /// iCloud: an account backs off by itself, never for less than Apple asked, and an answer ends
    /// the run.
    #[test]
    fn a_busy_apple_account_waits_and_an_answer_ends_it() {
        let now = Instant::now();
        let mut w = Watch::default();
        let after = |secs: u64| now + Duration::from_secs(secs);
        assert!(w.may_ask("a", now));
        w.busy("a", now, None);
        assert!(!w.may_ask("a", after(29)) && w.may_ask("a", after(30)));
        assert!(w.may_ask("b", now), "another account isn't held");
        w.busy("a", now, None);
        assert!(!w.may_ask("a", after(59)) && w.may_ask("a", after(60)));
        w.busy("a", now, Some(Duration::from_secs(300)));
        assert!(!w.may_ask("a", after(299)) && w.may_ask("a", after(300)));
        w.answered("a");
        assert!(w.may_ask("a", now));
        w.busy("a", now, None);
        assert!(w.may_ask("a", after(30)), "the count started again");

        assert!(w.begin_check(now));
        assert!(!w.begin_check(now + Duration::from_secs(29)));
        assert!(w.begin_check(now + ICLOUD_MIN_GAP));
    }

    /// iCloud: a failure that isn't a throttle holds the check back and not the full sync, one
    /// calendar's holds back nothing else, and linking again clears both.
    #[test]
    fn only_a_throttle_holds_the_full_sync_and_a_calendar_waits_alone() {
        let now = Instant::now();
        let mut w = Watch::default();
        let (cal, other) = ("icloudcal:a:home", "icloudcal:b:home");
        w.failed("a", now);
        w.failed(cal, now);
        w.failed(other, now);
        assert!(!w.may_ask("a", now) && !w.throttled("a", now));
        assert!(!w.may_ask(cal, now));
        assert!(w.may_ask("icloudcal:a:work", now));
        w.busy("a", now, None);
        assert!(w.throttled("a", now) && !w.throttled("a", now + Duration::from_secs(60)));
        w.start_over("a", "icloudcal:a:");
        assert!(w.may_ask("a", now) && w.may_ask(cal, now));
        assert!(
            !w.may_ask(other, now),
            "another account's calendar waits on"
        );
    }

    /// iCloud: a home that gives no answer is looked for from the start after a few times in a row.
    #[test]
    fn a_silent_home_is_looked_for_after_a_few_times() {
        let mut w = Watch::default();
        for _ in 0..SILENT_HOME {
            assert!(!w.look_for_home("a"));
            w.home_silent("a");
        }
        assert!(w.look_for_home("a") && !w.look_for_home("b"));
        w.home_answered("a");
        assert!(!w.look_for_home("a"));
    }
}
