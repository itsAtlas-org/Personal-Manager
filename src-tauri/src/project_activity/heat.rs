// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Project heat (#1453): which projects are being worked on right now, worked out on demand from the
//! activity log and never stored.
//!
//! Attention only. A deadline or an importance is not in it, because a cold project with a near deadline
//! must still come first: whoever uses heat combines the two itself. And it is about one project at a
//! time: several can be active at once, so nothing here ranks them against each other.
//!
//! Work on a day counts by its logarithm, so twenty messages in one evening are more than one and much
//! less than a week of days with a few. Each day then fades with a half-life of a week. So a burst cools
//! within two weeks, a project touched every week stays active, and a pause of a few days changes little.

use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::Connection;

use super::{Kind, SECS_PER_DAY};
use crate::error::Result;
use crate::retrieval;

/// How many days it takes a day's work to count half. A document's 90 days (`retrieval`) say whether it
/// is still worth finding; this says what somebody is busy with.
const HALF_LIFE_DAYS: f64 = 7.0;

/// The score from which a project is active: two messages on one day are, one alone isn't.
const ACTIVE: f64 = 1.0;

/// The longest pause within one stretch of work, so that a weekly rhythm that slips a few days is still
/// the same stretch.
const LONGEST_PAUSE_DAYS: i64 = 10;

/// What one observation of a kind is worth. Here and never in the log, which only says what happened.
fn weight(kind: Kind) -> f64 {
    match kind {
        Kind::Chat => 1.0,
        // Filing is often many documents in one go.
        Kind::Ingest => 0.5,
        // Few, and always the person's own decision about the project.
        Kind::Milestone => 2.0,
    }
}

/// What happened on a project on one day, of one kind. `day` is the log's: days since 1970, UTC.
#[derive(Clone, Copy, Debug)]
pub struct Observed {
    pub day: i64,
    pub kind: Kind,
    pub count: i64,
}

/// How active a project is, and since when. The default is a project nothing was ever logged for.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Heat {
    // Read next by general chat and the order of flags (#1453).
    #[allow(dead_code)]
    pub score: f64,
    pub active: bool,
    /// For an active project the day this stretch of work began, else the last day anything happened.
    /// A UTC day, as the log's are, so it can be one off from the person's own.
    pub since: Option<NaiveDate>,
}

/// How active one project is on `today` (a day as in [`Observed`]), from all that was logged for it, in
/// any order. PURE.
pub fn score(observed: &[Observed], today: i64) -> Heat {
    // The same day can be in both tables, half of it compacted, and counts once.
    let mut days: BTreeMap<i64, f64> = BTreeMap::new();
    for o in observed.iter().filter(|o| o.count > 0) {
        // A clock that was put back leaves days still to come: they are today.
        *days.entry(o.day.min(today)).or_default() += weight(o.kind) * o.count as f64;
    }
    let score = days
        .iter()
        .map(|(day, work)| {
            work.ln_1p() * retrieval::half_life_factor((today - day) as f64, HALF_LIFE_DAYS)
        })
        .sum();
    let active = score >= ACTIVE;
    let mut newest_first = days.keys().rev().copied();
    let since = newest_first.next().map(|last| {
        if !active {
            return last;
        }
        let mut began = last;
        for day in newest_first {
            if began - day > LONGEST_PAUSE_DAYS {
                break;
            }
            began = day;
        }
        began
    });
    Heat {
        score,
        active,
        since: since.and_then(date_of),
    }
}

fn date_of(day: i64) -> Option<NaiveDate> {
    DateTime::from_timestamp(day.checked_mul(SECS_PER_DAY)?, 0).map(|at| at.date_naive())
}

/// The heat of every project the log names. One that isn't in it has [`Heat::default`].
pub fn of_all(conn: &Connection, now: DateTime<Utc>) -> Result<HashMap<String, Heat>> {
    // The raw rows are the last month or so, the daily counts everything before (`run_rollup`).
    let mut stmt = conn.prepare(
        "SELECT project, occurred_at / 86400, kind, COUNT(*) FROM project_activity GROUP BY 1, 2, 3 \
         UNION ALL SELECT project, day, kind, count FROM project_activity_daily",
    )?;
    let mut by_project: HashMap<String, Vec<Observed>> = HashMap::new();
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let kind: String = row.get(2)?;
        // A kind this build doesn't know has no weight here.
        let Some(kind) = Kind::of(&kind) else {
            continue;
        };
        by_project.entry(row.get(0)?).or_default().push(Observed {
            day: row.get(1)?,
            kind,
            count: row.get(3)?,
        });
    }
    let today = now.timestamp().div_euclid(SECS_PER_DAY);
    Ok(by_project
        .into_iter()
        .map(|(project, observed)| (project, score(&observed, today)))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TODAY: i64 = 20_000;

    /// `count` messages `ago` days before [`TODAY`].
    fn chat(ago: i64, count: i64) -> Observed {
        Observed {
            day: TODAY - ago,
            kind: Kind::Chat,
            count,
        }
    }

    fn since(ago: i64) -> Option<NaiveDate> {
        date_of(TODAY - ago)
    }

    #[test]
    fn an_empty_log_is_no_heat_and_no_date() {
        assert_eq!(score(&[], TODAY), Heat::default());
        assert_eq!(score(&[chat(1, 0)], TODAY), Heat::default());
    }

    /// Active at once, and over within two weeks however big it was.
    #[test]
    fn a_burst_is_active_and_cools_within_two_weeks() {
        let burst = [chat(0, 40)];
        let at = |later: i64| score(&burst, TODAY + later);
        assert!(at(0).active && at(7).active);
        assert!(!at(14).active);
        assert_eq!((at(0).since, at(14).since), (since(0), since(0)));
        // Ten times the messages isn't ten times the heat.
        assert!(score(&[chat(0, 400)], TODAY).score < 2.0 * at(0).score);
        // One message is a glance, not work.
        assert!(!score(&[chat(0, 1)], TODAY).active);
    }

    /// Twice a week for three months, a few messages each: always active, hotter than one big evening a
    /// week ago, and since it began.
    #[test]
    fn a_slow_steady_project_stays_active_since_it_began() {
        let steady: Vec<_> = (0..26).map(|n| chat(n * 7 / 2, 3)).collect();
        let heat = score(&steady, TODAY);
        assert!(heat.active);
        assert_eq!(heat.since, since(87));
        assert!(heat.score > score(&[chat(7, 40)], TODAY).score);
        // Once a week is enough too, on the day before the next one.
        let weekly: Vec<_> = (0..12).map(|n| chat(6 + n * 7, 3)).collect();
        assert!(score(&weekly, TODAY).active);
    }

    /// A few days off cool a project a little and don't begin a new stretch; a month does.
    #[test]
    fn a_pause_of_a_few_days_is_still_the_same_stretch() {
        let work = |pause: i64| -> Vec<_> { (0..10).map(|n| chat(pause + n, 5)).collect() };
        let (busy, paused) = (score(&work(0), TODAY), score(&work(4), TODAY));
        assert!(paused.active && paused.score < busy.score);
        assert!(paused.score > busy.score / 2.0);
        assert_eq!(paused.since, since(13));

        let mut back = work(5);
        back.push(chat(0, 5));
        assert_eq!(score(&back, TODAY).since, since(14));
        let mut returned = work(30);
        returned.push(chat(0, 5));
        assert_eq!(score(&returned, TODAY).since, since(0));
        let left = score(&work(30), TODAY);
        assert!(!left.active);
        assert_eq!(left.since, since(30), "quiet since the last day");
    }

    /// Nothing compares projects, so two busy ones are both active.
    #[test]
    fn several_projects_are_active_at_once_and_a_day_in_both_tables_counts_once() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let now = date_of(TODAY)
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_utc();
        let log = |project: &str, kind: Kind, ago: i64, count: i64| {
            conn.execute(
                "INSERT OR IGNORE INTO projects(name) VALUES (?1)",
                [project],
            )
            .unwrap();
            for _ in 0..count {
                conn.execute(
                    "INSERT INTO project_activity(project, kind, occurred_at) VALUES (?1, ?2, ?3)",
                    rusqlite::params![project, kind.as_str(), now.timestamp() - ago * SECS_PER_DAY],
                )
                .unwrap();
            }
        };
        for (project, kind) in [("Atlas", Kind::Chat), ("Garden", Kind::Milestone)] {
            log(project, kind, 0, 3);
            log(project, kind, 8, 2);
        }
        for ago in [29, 31, 36, 60] {
            log("Attic", Kind::Ingest, ago, 4);
        }
        let before = of_all(&conn, now).unwrap();
        assert!(before["Atlas"].active && before["Garden"].active);
        assert!(before["Garden"].score > before["Atlas"].score);
        assert!(!before["Attic"].active);
        assert_eq!(before["Attic"].since, since(29));
        assert!(!before.contains_key("Never"));

        // Compacting the log changes no score, also on the day it cuts in two.
        for seconds in [-60, 60] {
            let cut = now.timestamp() - super::super::RAW_WINDOW_DAYS * SECS_PER_DAY;
            conn.execute(
                "INSERT INTO project_activity(project, kind, occurred_at) VALUES ('Attic', 'ingest', ?1)",
                [cut + seconds],
            )
            .unwrap();
        }
        let raw = of_all(&conn, now).unwrap();
        super::super::run_rollup(&conn, now.timestamp()).unwrap();
        let rolled = of_all(&conn, now).unwrap();
        for project in ["Atlas", "Garden", "Attic"] {
            assert!(
                (raw[project].score - rolled[project].score).abs() < 1e-9,
                "{project}"
            );
            assert_eq!(raw[project].since, rolled[project].since, "{project}");
        }
    }

    #[test]
    fn a_day_still_to_come_counts_as_today() {
        assert_eq!(score(&[chat(-5, 4)], TODAY), score(&[chat(0, 4)], TODAY));
    }

    #[test]
    fn every_kind_the_log_holds_is_read_back() {
        for kind in Kind::ALL {
            assert_eq!(Kind::of(kind.as_str()), Some(kind));
            assert!(weight(kind) > 0.0);
        }
        assert_eq!(Kind::of("calendar"), None);
    }
}
