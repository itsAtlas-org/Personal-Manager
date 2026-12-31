// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How fast PM asks Gmail.
//!
//! Google counts every question against a budget per account and minute. Everything PM asks an account goes
//! through the account's one [`Pace`]: copying old mail, looking for new mail, and what the person does
//! meanwhile. So together they stay under the budget, and a large mailbox takes its time.
//!
//! **The person goes first.** Copying never takes the last [`KEPT_FREE`] units, so a mail that is opened
//! while an account is copied is asked for at once.
//!
//! **When Google says no all the same** (the person's Google project is used by something else too), copying
//! waits a little longer each time and goes on at half the speed, which comes back over the next minutes.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::Duration;

use tokio::time::Instant;

/// What each question costs, in Google's units (developers.google.com/workspace/gmail/api/reference/quota,
/// read 2026-12-30). An account has [`A_MINUTE`] in the person's own project. A conversation costs the same
/// however many mails are in it.
pub(super) mod cost {
    pub const LIST: f64 = 5.0;
    pub const HISTORY: f64 = 2.0;
    pub const LABELS: f64 = 1.0;
    pub const HEADERS: f64 = 20.0;
    pub const WHOLE: f64 = 60.0;
    pub const TALK: f64 = 40.0;
    pub const ATTACHED: f64 = 20.0;
    pub const CHANGE: f64 = 5.0;
    pub const CHANGE_MANY: f64 = 50.0;
    pub const NEW_LABEL: f64 = 5.0;
    pub const SEND: f64 = 100.0;
    pub const FILTERS: f64 = 5.0;
}

/// What Google allows an account in any minute.
pub(super) const A_MINUTE: f64 = 6_000.0;
/// What may be spent at once, and what comes back each second. A minute can hold both, so together they
/// have to stay under [`A_MINUTE`]: raising one means lowering the other.
const AT_ONCE: f64 = 400.0;
const PER_SECOND: f64 = 90.0;
const _: () = assert!(AT_ONCE + 60.0 * PER_SECOND < A_MINUTE);
/// What copying leaves for the person: three mails opened in a row.
const KEPT_FREE: f64 = 200.0;
const _: () = assert!(cost::WHOLE + KEPT_FREE < AT_ONCE && cost::SEND < AT_ONCE);

/// After a refusal copying goes on this slowly at least, and gets this much faster each second.
const SLOWEST: f64 = 10.0;
const FASTER: f64 = 0.2;
/// How often one question is asked again while Google says that it is too much. For copying the waits add up
/// to a minute, after which Google counts from zero. Somebody who waits for a mail hears sooner.
const TRIES: u32 = 6;
const TRIES_FOR_THE_PERSON: u32 = 3;

/// For whom a question is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum For {
    /// Somebody is waiting for it.
    ThePerson,
    /// Reading the account in the background.
    Copying,
}

#[derive(Debug)]
struct Budget {
    left: f64,
    at: Instant,
    per_second: f64,
    /// Refusals since the last answer, and how long copying waits for them.
    refused: u32,
    not_before: Instant,
}

impl Budget {
    fn new(now: Instant) -> Budget {
        Budget {
            left: AT_ONCE,
            at: now,
            per_second: PER_SECOND,
            refused: 0,
            not_before: now,
        }
    }

    /// Take `units`, or say how long to wait before asking for them again.
    fn take(&mut self, units: f64, who: For, now: Instant) -> Result<(), Duration> {
        let passed = now.duration_since(self.at).as_secs_f64();
        self.left = (self.left + passed * self.per_second).min(AT_ONCE);
        self.per_second = (self.per_second + passed * FASTER).min(PER_SECOND);
        self.at = now;
        let free = match who {
            For::ThePerson => 0.0,
            For::Copying if now < self.not_before => return Err(self.not_before - now),
            For::Copying => KEPT_FREE,
        };
        let short = units + free - self.left;
        if short > 0.0 {
            // Never no time at all, whatever the rounding makes of it.
            let wait = Duration::from_secs_f64(short / self.per_second);
            return Err(wait.max(Duration::from_millis(1)));
        }
        self.left -= units;
        Ok(())
    }

    /// Google refused a question as too much. How long to wait before it is asked again, or `None` when that
    /// was tried often enough.
    fn refused(&mut self, who: For, tried: u32, now: Instant) -> Option<Duration> {
        // Whatever PM thought it had, Google counts differently.
        self.left = 0.0;
        self.at = now;
        self.per_second = (self.per_second / 2.0).max(SLOWEST);
        self.refused += 1;
        let second = |tries: u32| Duration::from_secs(1 << tries.clamp(1, TRIES).saturating_sub(1));
        self.not_before = now + second(self.refused);
        match who {
            For::Copying => (self.refused <= TRIES).then(|| second(self.refused)),
            For::ThePerson => (tried <= TRIES_FOR_THE_PERSON).then(|| second(tried)),
        }
    }
}

/// One account's budget.
#[derive(Debug)]
pub struct Pace(Mutex<Budget>);

impl Pace {
    pub fn new() -> Arc<Pace> {
        Arc::new(Pace(Mutex::new(Budget::new(Instant::now()))))
    }

    /// The one everything that asks `account` shares, for as long as PM runs.
    pub fn of(account: &str) -> Arc<Pace> {
        static ALL: LazyLock<Mutex<HashMap<String, Arc<Pace>>>> = LazyLock::new(Mutex::default);
        let mut all = ALL.lock().unwrap_or_else(PoisonError::into_inner);
        all.entry(account.to_lowercase())
            .or_insert_with(Pace::new)
            .clone()
    }

    fn budget(&self) -> std::sync::MutexGuard<'_, Budget> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Wait until `units` may be spent, and spend them.
    pub async fn wait_for(&self, units: f64, who: For) {
        loop {
            let taken = self.budget().take(units, who, Instant::now());
            match taken {
                Ok(()) => return,
                // Somebody else may have taken them by then.
                Err(wait) => tokio::time::sleep(wait).await,
            }
        }
    }

    /// Google said for the `tried`th time that a question was too much. Waits, and says whether to ask it
    /// again.
    pub async fn refused(&self, who: For, tried: u32) -> bool {
        let wait = self.budget().refused(who, tried, Instant::now());
        match wait {
            Some(wait) => {
                tokio::time::sleep(wait).await;
                true
            }
            None => false,
        }
    }

    /// The same for a question that isn't asked again.
    pub fn slow_down(&self) {
        self.budget().refused(For::Copying, 1, Instant::now());
    }

    /// Google answered.
    pub fn went_well(&self) {
        self.budget().refused = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The most that was spent in any minute.
    fn dearest_minute(spent: &[(Instant, f64)]) -> f64 {
        let in_the_minute_from = |start: Instant| -> f64 {
            let within = spent.iter().filter(|(at, _)| {
                *at >= start && at.duration_since(start) < Duration::from_secs(60)
            });
            within.map(|(_, units)| units).sum()
        };
        spent
            .iter()
            .map(|(at, _)| in_the_minute_from(*at))
            .fold(0.0, f64::max)
    }

    #[tokio::test(start_paused = true)]
    async fn copying_and_opening_mails_together_stay_under_googles_budget() {
        let pace = Pace::new();
        let (spent, longest) = (Mutex::new(Vec::new()), Mutex::new(Duration::ZERO));
        let start = Instant::now();
        let on = || start.elapsed() < Duration::from_secs(600);
        let copying = async {
            while on() {
                for units in [cost::HEADERS, cost::TALK, cost::WHOLE] {
                    pace.wait_for(units, For::Copying).await;
                    spent.lock().unwrap().push((Instant::now(), units));
                }
            }
        };
        let person = async {
            // A mail every five seconds, and in the fourth minute one after the other.
            let mut n = 0;
            while on() {
                let asked = Instant::now();
                pace.wait_for(cost::WHOLE, For::ThePerson).await;
                spent.lock().unwrap().push((Instant::now(), cost::WHOLE));
                let hurry = (180..240).contains(&start.elapsed().as_secs());
                if !hurry {
                    let mut longest = longest.lock().unwrap();
                    *longest = asked.elapsed().max(*longest);
                }
                n += 1;
                tokio::time::sleep(Duration::from_millis(if hurry { 50 } else { 5_000 })).await;
            }
            assert!(n > 100, "{n}");
        };
        tokio::join!(copying, person);
        let spent = spent.into_inner().unwrap();
        let most = dearest_minute(&spent);
        assert!((5_300.0..A_MINUTE).contains(&most), "{most}");
        // Nobody waited for a mail behind the copying, but right after that minute.
        let longest = longest.into_inner().unwrap();
        assert!(longest < Duration::from_secs(1), "{longest:?}");
    }

    #[test]
    fn after_a_quiet_hour_no_more_than_the_first_helping_is_there() {
        let start = Instant::now();
        let mut budget = Budget::new(start);
        let later = start + Duration::from_secs(3_600);
        let mut taken = 0.0;
        while budget.take(cost::HEADERS, For::ThePerson, later).is_ok() {
            taken += cost::HEADERS;
        }
        assert_eq!(taken, AT_ONCE);
    }

    #[test]
    fn a_refusal_slows_the_copying_down_and_that_wears_off() {
        let start = Instant::now();
        let mut budget = Budget::new(start);
        let wait = budget.refused(For::Copying, 1, start).unwrap();
        assert_eq!(wait, Duration::from_secs(1));
        assert_eq!(budget.per_second, PER_SECOND / 2.0);
        // Each refusal in a row makes the next wait twice as long, and after a minute of them PM gives up.
        let mut waited = wait;
        let mut now = start;
        while let Some(wait) = budget.refused(For::Copying, 1, now) {
            now += wait;
            waited += wait;
        }
        assert_eq!(waited, Duration::from_secs(63));
        assert_eq!(budget.per_second, SLOWEST);
        // Somebody who opens a mail meanwhile doesn't stand behind it.
        assert!(budget.take(cost::HEADERS, For::Copying, now).is_err());
        let soon = now + Duration::from_secs(7);
        assert_eq!(budget.take(cost::WHOLE, For::ThePerson, soon), Ok(()));
        let _ = budget.take(0.0, For::ThePerson, now + Duration::from_secs(600));
        assert_eq!(budget.per_second, PER_SECOND);
    }

    #[test]
    fn an_account_has_one_pace_however_it_is_written() {
        let (one, same) = (Pace::of("mia@example.org"), Pace::of("Mia@Example.org"));
        assert!(Arc::ptr_eq(&one, &same));
        assert!(!Arc::ptr_eq(&one, &Pace::of("ann@example.org")));
    }
}
