// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the connection did while nobody watched: how long it held, how often it dropped, how long it
//! took to come back.

use std::time::{Duration, Instant};

use pm_link::{Phase, Status, Why};
use serde::{Deserialize, Serialize};

#[derive(Debug)]
pub struct Journal {
    began: Instant,
    now: Option<(Instant, Phase)>,
    open: Duration,
    longest: Duration,
    /// When an open connection ended without anybody asking for it.
    dropped: Option<Instant>,
    drops: u32,
    returns: Vec<Duration>,
    why: Vec<Why>,
    pings: Vec<f64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Summary {
    pub minutes: f64,
    pub minutes_open: f64,
    pub longest_minutes: f64,
    pub drops: u32,
    /// Seconds from a drop until content moved again.
    pub return_usual: Option<f64>,
    pub return_worst: Option<f64>,
    pub reasons: Vec<Why>,
    pub ping_usual: Option<f64>,
}

impl Default for Journal {
    fn default() -> Self {
        Self {
            began: Instant::now(),
            now: None,
            open: Duration::ZERO,
            longest: Duration::ZERO,
            dropped: None,
            drops: 0,
            returns: Vec::new(),
            why: Vec::new(),
            pings: Vec::new(),
        }
    }
}

impl Journal {
    /// `planned`: the trial itself ended the connection, to measure how it comes back.
    pub fn note(&mut self, status: Status, planned: bool) {
        self.note_at(status, planned, Instant::now());
    }

    fn note_at(&mut self, status: Status, planned: bool, at: Instant) {
        if let Some((since, phase)) = self.now {
            if phase == status.phase {
                return;
            }
            if phase == Phase::Open {
                let held = at - since;
                self.open += held;
                self.longest = self.longest.max(held);
                if !planned {
                    self.drops += 1;
                    self.dropped = Some(at);
                    if self.why.len() < 50 {
                        self.why.extend(status.why);
                    }
                }
            }
        }
        if status.phase == Phase::Open {
            if let Some(then) = self.dropped.take() {
                self.returns.push(at - then);
            }
        }
        self.now = Some((at, status.phase));
    }

    pub fn ping(&mut self, ms: f64) {
        // A week at three a minute.
        if self.pings.len() < 30_000 {
            self.pings.push(ms);
        }
    }

    pub fn summary(&self) -> Summary {
        self.summary_at(Instant::now())
    }

    fn summary_at(&self, at: Instant) -> Summary {
        let held = match self.now {
            Some((since, Phase::Open)) => at - since,
            _ => Duration::ZERO,
        };
        let minutes = |d: Duration| d.as_secs_f64() / 60.0;
        let mut returns: Vec<_> = self.returns.iter().map(Duration::as_secs_f64).collect();
        returns.sort_by(f64::total_cmp);
        let mut pings = self.pings.clone();
        pings.sort_by(f64::total_cmp);
        Summary {
            minutes: minutes(at - self.began),
            minutes_open: minutes(self.open + held),
            longest_minutes: minutes(self.longest.max(held)),
            drops: self.drops,
            return_usual: returns.get(returns.len() / 2).copied(),
            return_worst: returns.last().copied(),
            reasons: self.why.clone(),
            ping_usual: pings.get(pings.len() / 2).copied(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(phase: Phase, why: Option<Why>) -> Status {
        Status {
            phase,
            route: None,
            family: None,
            why,
            policy: None,
        }
    }

    #[test]
    fn a_drop_and_a_return_are_counted_and_a_planned_one_is_not() {
        let mut j = Journal::default();
        let t = |s| j_began(&Journal::default()) + Duration::from_secs(s);
        let start = t(0);
        let at = |s| start + Duration::from_secs(s);
        j.note_at(status(Phase::Open, None), false, at(0));
        j.note_at(
            status(Phase::Looking, Some(Why::DirectPathLost)),
            false,
            at(120),
        );
        j.note_at(status(Phase::Met, None), false, at(123));
        j.note_at(status(Phase::Open, None), false, at(125));
        j.note_at(status(Phase::Paused, None), true, at(185));
        j.note_at(status(Phase::Open, None), false, at(190));
        let s = j.summary_at(at(250));
        assert_eq!(s.drops, 1);
        assert_eq!(s.return_usual, Some(5.0));
        assert_eq!(s.reasons, [Why::DirectPathLost]);
        assert!((s.minutes_open - 4.0).abs() < 0.01, "{s:?}");
        assert!((s.longest_minutes - 2.0).abs() < 0.01);
    }

    fn j_began(j: &Journal) -> Instant {
        j.began
    }
}
