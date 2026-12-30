// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The repeating events of one calendar, a line for each series, for the person to pick from (#1405).
//!
//! **Every series that goes on, a yearly one too.** What PM mirrors reaches a year ahead and keeps what
//! has been ([`crate::calendar_history`]), so a series that repeats every year has its next occurrence
//! here, and mostly its last one. `calendar.agenda` looks 60 days ahead and would miss it.
//!
//! **How often is read from the days.** Google and Outlook hand PM the occurrences of a series and not
//! its rule, so [`rhythm`] goes by the days between them. One it can't be sure of is `None`, and the
//! person says it: a wrong guess would put a payment on the wrong day.
//!
//! Only reads the mirror. What a picked line tells a mod is `mods::api::pick_calls`' to say.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{Datelike, Days, NaiveDate};
use chrono_tz::Tz;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::{calendar_recur::wire::parse_date, clock};

/// How far back an occurrence still says how often its series repeats now.
const LOOK_BACK_DAYS: u64 = 3 * 366;
/// The latest occurrences a rhythm is read from: a series that changed goes by what it does now.
const RHYTHM_DAYS: usize = 24;
/// The largest step a rhythm may have, as PM's own repeat editor has it.
const MAX_EVERY: u32 = crate::calendar_recur::spec::MAX_INTERVAL as u32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Unit {
    Week,
    Month,
    Year,
}

/// "Every 3 months".
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Rhythm {
    pub every: u32,
    pub unit: Unit,
}

/// A series that goes on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RepeatingEvent {
    /// The mirror's row of its next occurrence, which is how the page names the ones the person ticked.
    pub id: String,
    pub title: String,
    /// The day of its next occurrence in the person's zone, today included (`YYYY-MM-DD`).
    pub next: String,
    pub repeat: Option<Rhythm>,
    /// The provider's id for the series, not for one occurrence of it.
    #[serde(skip)]
    pub uid: Option<String>,
    /// The mirror's rows of all of it that was read: an event pressed in the Calendar may be any of them.
    #[serde(skip)]
    pub rows: Vec<String>,
}

/// One mirrored occurrence.
struct Occurrence {
    id: String,
    title: String,
    /// The day it falls on, and the day its series meant it for: another one once it has been moved.
    day: NaiveDate,
    meant: NaiveDate,
    uid: Option<String>,
}

/// The series of `calendar_id` that go on after `today`, by title. Birthdays are left out: Google makes
/// one for every contact.
pub fn repeating(
    conn: &Connection,
    calendar_id: &str,
    zone: Tz,
    today: NaiveDate,
) -> Result<Vec<RepeatingEvent>> {
    let from = today
        .checked_sub_days(Days::new(LOOK_BACK_DAYS))
        .unwrap_or(today);
    let mut stmt = conn.prepare(
        "SELECT id, summary, start, original_start, series_id, uid FROM calendar_events \
         WHERE calendar_id = ?1 AND recurring = 1 AND substr(start, 1, 10) >= ?2 \
           AND COALESCE(event_type, '') <> 'birthday' \
         ORDER BY start, id",
    )?;
    let rows = stmt.query_map(params![calendar_id, from.to_string()], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, Option<String>>(5)?,
        ))
    })?;
    let on = |start: &str| parse_date(&clock::zone_date_of(start, zone));
    let mut series: BTreeMap<String, Vec<Occurrence>> = BTreeMap::new();
    for row in rows {
        let (id, title, start, original, series_id, uid) = row?;
        let Some(day) = on(&start) else { continue };
        let uid = uid.filter(|u| !u.is_empty());
        let key = match (&series_id, &uid) {
            (Some(s), _) => format!("s{}", whole_series(s)),
            (None, Some(u)) => format!("u{u}"),
            (None, None) => format!("t{}", title.to_lowercase()),
        };
        series.entry(key).or_default().push(Occurrence {
            id,
            title,
            day,
            meant: original.as_deref().and_then(on).unwrap_or(day),
            uid,
        });
    }
    let mut found: Vec<RepeatingEvent> = joined(series)
        .into_iter()
        .filter_map(|occurrences| going_on(occurrences, today))
        .collect();
    found.sort_by(|a, b| {
        (a.title.to_lowercase(), &a.next, &a.id).cmp(&(b.title.to_lowercase(), &b.next, &b.id))
    });
    Ok(found)
}

/// A series' id without the mark Google gives the part split off it by "this and following".
pub(crate) fn whole_series(series_id: &str) -> &str {
    match series_id.split_once("_R") {
        Some((whole, _)) if !whole.is_empty() => whole,
        _ => series_id,
    }
}

/// Microsoft may give each occurrence a uid of its own. Lines of one occurrence without a series id that
/// have the same title are read as one series.
fn joined(series: BTreeMap<String, Vec<Occurrence>>) -> Vec<Vec<Occurrence>> {
    let mut whole = Vec::new();
    let mut alone: BTreeMap<String, Vec<Occurrence>> = BTreeMap::new();
    for (key, mut occurrences) in series {
        if occurrences.len() == 1 && key.starts_with('u') {
            if let Some(one) = occurrences.pop() {
                alone.entry(one.title.to_lowercase()).or_default().push(one);
            }
        } else {
            whole.push(occurrences);
        }
    }
    for mut occurrences in alone.into_values() {
        if occurrences.len() > 1 {
            occurrences.sort_by(|a, b| (a.day, &a.id).cmp(&(b.day, &b.id)));
            // No uid of theirs names the series.
            for o in &mut occurrences {
                o.uid = None;
            }
        }
        whole.push(occurrences);
    }
    whole
}

/// The line for a series, or `None` when it has ended.
fn going_on(occurrences: Vec<Occurrence>, today: NaiveDate) -> Option<RepeatingEvent> {
    let days: Vec<NaiveDate> = occurrences
        .iter()
        .map(|o| o.meant)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let rows = occurrences.iter().map(|o| o.id.clone()).collect();
    let next = occurrences
        .into_iter()
        .filter(|o| o.day >= today)
        .min_by(|a, b| (a.day, &a.id).cmp(&(b.day, &b.id)))?;
    Some(RepeatingEvent {
        id: next.id,
        title: next.title,
        next: next.day.to_string(),
        repeat: rhythm(&days),
        uid: next.uid,
        rows,
    })
}

/// How often `days` repeat (sorted, each once), or `None` when most of them don't say the same: a series
/// on several days of the week, a daily one, or one PM has seen once. An occurrence that was deleted or
/// added on its own is outvoted.
pub fn rhythm(days: &[NaiveDate]) -> Option<Rhythm> {
    let days = &days[days.len().saturating_sub(RHYTHM_DAYS)..];
    let pairs: Vec<(NaiveDate, NaiveDate)> = days.windows(2).map(|w| (w[0], w[1])).collect();
    let most = |step: fn(NaiveDate, NaiveDate) -> Option<u32>| -> Option<(u32, usize)> {
        let mut seen: HashMap<u32, usize> = HashMap::new();
        for step in pairs.iter().filter_map(|&(a, b)| step(a, b)) {
            *seen.entry(step).or_default() += 1;
        }
        seen.into_iter()
            .max_by_key(|&(step, times)| (times, std::cmp::Reverse(step)))
            .filter(|&(_, times)| times * 2 > pairs.len())
    };
    // The one most pairs agree on, and of two as good the first here: 3 February and 3 March are a month
    // apart and four weeks apart.
    let mut best: Option<(Rhythm, usize)> = None;
    for (found, unit) in [
        (most(months_on_a_day), Unit::Month),
        (most(months_on_a_weekday), Unit::Month),
        (most(weeks), Unit::Week),
    ] {
        if let Some((every, times)) = found {
            if best.is_none_or(|(_, most)| times > most) {
                best = Some((Rhythm { every, unit }, times));
            }
        }
    }
    let (found, _) = best?;
    let found = match found {
        Rhythm {
            every,
            unit: Unit::Month,
        } if every % 12 == 0 => Rhythm {
            every: every / 12,
            unit: Unit::Year,
        },
        other => other,
    };
    (1..=MAX_EVERY).contains(&found.every).then_some(found)
}

fn months_between(a: NaiveDate, b: NaiveDate) -> Option<u32> {
    let count = |d: NaiveDate| d.year() * 12 + d.month0() as i32;
    u32::try_from(count(b) - count(a)).ok().filter(|&n| n > 0)
}

fn is_last_of_month(d: NaiveDate) -> bool {
    d.succ_opt().is_none_or(|next| next.month() != d.month())
}

/// The months between the same day of two months; the 31st and the last day of a shorter one count.
fn months_on_a_day(a: NaiveDate, b: NaiveDate) -> Option<u32> {
    let same = a.day() == b.day()
        || (is_last_of_month(a) && b.day() > a.day())
        || (is_last_of_month(b) && a.day() > b.day());
    months_between(a, b).filter(|_| same)
}

/// The months between, say, the second Tuesday of two months, or the last one.
fn months_on_a_weekday(a: NaiveDate, b: NaiveDate) -> Option<u32> {
    let nth = |d: NaiveDate| d.day0() / 7;
    let last = |d: NaiveDate| {
        d.checked_add_days(Days::new(7))
            .is_none_or(|n| n.month() != d.month())
    };
    let same = a.weekday() == b.weekday() && (nth(a) == nth(b) || (last(a) && last(b)));
    months_between(a, b).filter(|_| same)
}

fn weeks(a: NaiveDate, b: NaiveDate) -> Option<u32> {
    let days = (b - a).num_days();
    (days > 0 && days % 7 == 0)
        .then(|| u32::try_from(days / 7).ok())
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        parse_date(s).unwrap()
    }

    fn every(every: u32, unit: Unit) -> Option<Rhythm> {
        Some(Rhythm { every, unit })
    }

    fn of(days: &[&str]) -> Option<Rhythm> {
        rhythm(&days.iter().map(|s| d(s)).collect::<Vec<_>>())
    }

    /// `n` days, `step` days apart.
    fn apart(from: &str, step: u64, n: u64) -> Vec<NaiveDate> {
        (0..n)
            .map(|i| d(from).checked_add_days(Days::new(step * i)).unwrap())
            .collect()
    }

    #[test]
    fn months_quarters_and_years_are_read_from_their_days() {
        assert_eq!(
            of(&["2026-01-15", "2026-02-15", "2026-03-15", "2026-04-15"]),
            every(1, Unit::Month)
        );
        assert_eq!(
            of(&["2026-01-15", "2026-04-15", "2026-07-15"]),
            every(3, Unit::Month)
        );
        assert_eq!(of(&["2026-05-09", "2027-05-09"]), every(1, Unit::Year));
        assert_eq!(of(&["2025-05-09", "2027-05-09"]), every(2, Unit::Year));
        // A leap day's year.
        assert_eq!(of(&["2028-02-29", "2029-02-28"]), every(1, Unit::Year));
    }

    #[test]
    fn the_end_of_a_month_is_one_day_of_the_month() {
        assert_eq!(
            of(&["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]),
            every(1, Unit::Month)
        );
    }

    #[test]
    fn weeks_are_weeks_and_four_of_them_are_not_a_month() {
        assert_eq!(rhythm(&apart("2026-01-05", 7, 60)), every(1, Unit::Week));
        assert_eq!(rhythm(&apart("2026-01-05", 14, 20)), every(2, Unit::Week));
        assert_eq!(rhythm(&apart("2026-01-05", 28, 14)), every(4, Unit::Week));
        // Two days say both, and a month is the likelier.
        assert_eq!(of(&["2026-02-03", "2026-03-03"]), every(1, Unit::Month));
    }

    #[test]
    fn a_weekday_of_the_month_is_a_month_though_most_gaps_are_four_weeks() {
        // The second Tuesday.
        assert_eq!(
            of(&[
                "2026-01-13",
                "2026-02-10",
                "2026-03-10",
                "2026-04-14",
                "2026-05-12",
                "2026-06-09"
            ]),
            every(1, Unit::Month)
        );
        // The last Friday.
        assert_eq!(
            of(&[
                "2026-01-30",
                "2026-02-27",
                "2026-03-27",
                "2026-04-24",
                "2026-05-29"
            ]),
            every(1, Unit::Month)
        );
    }

    #[test]
    fn one_missing_or_one_more_is_outvoted() {
        assert_eq!(
            of(&[
                "2026-01-15",
                "2026-02-15",
                "2026-04-15",
                "2026-05-15",
                "2026-06-15"
            ]),
            every(1, Unit::Month)
        );
    }

    #[test]
    fn what_does_not_say_is_not_guessed() {
        assert_eq!(of(&[]), None);
        assert_eq!(of(&["2026-01-15"]), None);
        assert_eq!(rhythm(&apart("2026-01-05", 1, 40)), None);
        assert_eq!(
            of(&["2026-01-05", "2026-01-19", "2026-03-02", "2026-03-05"]),
            None
        );
    }

    // --- over a store -------------------------------------------------------------------------------

    fn store() -> (tempfile::TempDir, Connection) {
        const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        crate::calendar::upsert_source(&conn, "gcal:a", "google", Some("a"), "a").unwrap();
        for id in ["c1", "c2"] {
            conn.execute(
                "INSERT INTO calendars(id, source_id, provider, remote_id, name) \
                 VALUES (?1, 'gcal:a', 'google', ?1, 'Bills')",
                [id],
            )
            .unwrap();
        }
        (dir, conn)
    }

    struct Row<'a> {
        id: &'a str,
        calendar: &'a str,
        title: &'a str,
        start: &'a str,
        original: Option<&'a str>,
        series: Option<&'a str>,
        uid: Option<&'a str>,
        recurring: bool,
        kind: Option<&'a str>,
    }

    const ROW: Row<'static> = Row {
        id: "",
        calendar: "c1",
        title: "Film box",
        start: "",
        original: None,
        series: None,
        uid: None,
        recurring: true,
        kind: None,
    };

    fn add(conn: &Connection, r: Row<'_>) {
        conn.execute(
            "INSERT INTO calendar_events(id, calendar_id, summary, start, original_start, series_id, \
                                         uid, recurring, event_type) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![r.id, r.calendar, r.title, r.start, r.original, r.series, r.uid, r.recurring, r.kind],
        )
        .unwrap();
    }

    fn read(conn: &Connection) -> Vec<RepeatingEvent> {
        repeating(conn, "c1", chrono_tz::Europe::Amsterdam, d("2026-12-30")).unwrap()
    }

    #[test]
    fn a_yearly_series_is_found_with_its_next_day_eleven_months_away() {
        let (_dir, conn) = store();
        for (id, start) in [("y1", "2026-11-20"), ("y2", "2027-11-20")] {
            add(
                &conn,
                Row {
                    id,
                    start,
                    series: Some("yearly"),
                    uid: Some("yearly@google.com"),
                    ..ROW
                },
            );
        }
        assert_eq!(
            read(&conn),
            [RepeatingEvent {
                id: "y2".into(),
                title: "Film box".into(),
                next: "2027-11-20".into(),
                repeat: every(1, Unit::Year),
                uid: Some("yearly@google.com".into()),
                rows: vec!["y1".into(), "y2".into()],
            }]
        );
    }

    #[test]
    fn single_events_ended_series_birthdays_and_other_calendars_are_not_listed() {
        let (_dir, conn) = store();
        let next = "2027-01-05";
        add(
            &conn,
            Row {
                id: "single",
                start: next,
                recurring: false,
                ..ROW
            },
        );
        add(
            &conn,
            Row {
                id: "ended",
                start: "2026-12-29",
                series: Some("e"),
                ..ROW
            },
        );
        add(
            &conn,
            Row {
                id: "party",
                start: next,
                series: Some("b"),
                kind: Some("birthday"),
                ..ROW
            },
        );
        add(
            &conn,
            Row {
                id: "other",
                start: next,
                series: Some("o"),
                calendar: "c2",
                ..ROW
            },
        );
        assert_eq!(read(&conn), []);
        // Today's is the next one still.
        add(
            &conn,
            Row {
                id: "today",
                start: "2026-12-30",
                series: Some("e"),
                ..ROW
            },
        );
        assert_eq!(read(&conn).len(), 1);
    }

    #[test]
    fn a_timed_event_falls_on_the_day_it_is_for_the_person() {
        let (_dir, conn) = store();
        add(
            &conn,
            Row {
                id: "late",
                start: "2027-01-05T23:30:00Z",
                series: Some("l"),
                ..ROW
            },
        );
        assert_eq!(read(&conn)[0].next, "2027-01-06");
    }

    #[test]
    fn a_moved_occurrence_does_not_change_how_often_and_a_split_series_is_one() {
        let (_dir, conn) = store();
        let first = [
            ("a", "2026-10-03", None),
            ("b", "2026-11-05", Some("2026-11-03")),
        ];
        for (id, start, original) in first {
            add(
                &conn,
                Row {
                    id,
                    start,
                    original,
                    series: Some("m"),
                    uid: Some("m@google.com"),
                    ..ROW
                },
            );
        }
        for (id, start) in [
            ("c", "2027-01-03"),
            ("d", "2027-02-03"),
            ("e", "2027-03-03"),
        ] {
            let series = Some("m_R20261203");
            add(
                &conn,
                Row {
                    id,
                    start,
                    series,
                    uid: Some("m_R20261203@google.com"),
                    ..ROW
                },
            );
        }
        let found = read(&conn);
        assert_eq!(found.len(), 1);
        assert_eq!(
            (found[0].id.as_str(), found[0].repeat),
            ("c", every(1, Unit::Month))
        );
    }

    /// A feed's occurrences share a uid; an account may give each its own.
    #[test]
    fn a_series_without_an_id_goes_by_its_uid_and_then_by_its_title() {
        let (_dir, conn) = store();
        for (id, start) in [("i1", "2027-01-02"), ("i2", "2027-02-02")] {
            add(
                &conn,
                Row {
                    id,
                    start,
                    title: "Gym",
                    uid: Some("gym"),
                    ..ROW
                },
            );
        }
        for (id, start) in [("o1", "2027-01-09"), ("o2", "2027-02-09")] {
            add(
                &conn,
                Row {
                    id,
                    start,
                    title: "Music",
                    uid: Some(id),
                    ..ROW
                },
            );
        }
        let found = read(&conn);
        let lines: Vec<_> = found
            .iter()
            .map(|e| {
                (
                    e.title.as_str(),
                    e.next.as_str(),
                    e.repeat,
                    e.uid.as_deref(),
                )
            })
            .collect();
        let monthly = every(1, Unit::Month);
        assert_eq!(
            lines,
            [
                ("Gym", "2027-01-02", monthly, Some("gym")),
                ("Music", "2027-01-09", monthly, None)
            ]
        );
    }
}
