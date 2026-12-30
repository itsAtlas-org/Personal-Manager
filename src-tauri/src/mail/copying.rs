// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How far PM is with its first copy of a mailbox, for the bar in the Mail tab, and how long the rest
//! will take. Counts and times only. In memory: a pass says it again as soon as it runs.

use std::time::{Duration, Instant};

/// Where a pass stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Progress {
    /// Mails PM has, of all there are.
    pub have: usize,
    pub of: usize,
    /// The work left. A whole mail takes longer than who, what and when of one, so this isn't always the
    /// mails left.
    pub work: usize,
}

/// Before this PM's speed says little.
const FIRST_GUESS: Duration = Duration::from_secs(40);
/// With nothing copied for so long (asleep, offline), the speed is measured anew.
const STALE: Duration = Duration::from_secs(120);

/// One mailbox being copied.
#[derive(Debug, Clone, Copy)]
pub struct Copying {
    now: Progress,
    at: Instant,
    /// Where the measuring began.
    from: usize,
    since: Instant,
}

/// What the Mail tab says of it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Shown {
    pub have: usize,
    pub of: usize,
    /// None until PM can tell.
    pub minutes_left: Option<u64>,
}

impl Copying {
    /// Take in where the pass stands `at` this moment, after what was known of the mailbox.
    pub fn next(before: Option<Copying>, now: Progress, at: Instant) -> Copying {
        match before {
            // More work than at the start: another round began.
            Some(b) if at.duration_since(b.at) < STALE && now.work <= b.from => {
                Copying { now, at, ..b }
            }
            _ => Copying {
                now,
                at,
                from: now.work,
                since: at,
            },
        }
    }

    pub fn shown(&self) -> Shown {
        let took = self.at.duration_since(self.since);
        let done = self.from.saturating_sub(self.now.work);
        let minutes_left = (took >= FIRST_GUESS && done > 0).then(|| {
            let seconds = took.as_secs_f64() / done as f64 * self.now.work as f64;
            (seconds / 60.0).ceil() as u64
        });
        Shown {
            have: self.now.have.min(self.now.of),
            of: self.now.of,
            minutes_left,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(have: usize, work: usize) -> Progress {
        Progress {
            have,
            of: 1_000,
            work,
        }
    }

    #[test]
    fn the_time_left_goes_by_the_work_done_since_it_was_measured() {
        let start = Instant::now();
        let after = |s: u64| start + Duration::from_secs(s);
        let first = Copying::next(None, at(100, 1_800), start);
        assert_eq!(first.shown().minutes_left, None);
        let soon = Copying::next(Some(first), at(110, 1_770), after(10));
        assert_eq!(soon.shown().minutes_left, None);
        // 300 of the work in a minute, 1,500 left.
        let then = Copying::next(Some(soon), at(200, 1_500), after(60));
        let said = then.shown();
        assert_eq!(
            (said.have, said.of, said.minutes_left),
            (200, 1_000, Some(5))
        );
        // The computer slept for an hour: that hour isn't PM's speed.
        let woke = Copying::next(Some(then), at(200, 1_500), after(3_660));
        assert_eq!(woke.shown().minutes_left, None);
        let later = Copying::next(Some(woke), at(300, 1_200), after(3_720));
        assert_eq!(later.shown().minutes_left, Some(4));
    }

    #[test]
    fn a_mailbox_that_grew_is_measured_anew_and_never_more_than_whole() {
        let start = Instant::now();
        let first = Copying::next(None, at(900, 100), start);
        let grew = Copying::next(Some(first), at(900, 400), start + Duration::from_secs(60));
        assert_eq!(grew.shown().minutes_left, None);
        let over = Copying::next(None, at(1_200, 0), start);
        assert_eq!(over.shown().have, 1_000);
    }
}
