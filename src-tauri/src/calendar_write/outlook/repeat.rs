// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How an Outlook event repeats: Graph's `recurrence` as the RRULE line the rest of the write path
//! reads, and PM's rule as Graph's.
//!
//! Outlook puts a day the month doesn't have on the month's last day, where an RRULE skips the month.
//! So "day 31" reads as a rule of its own (the last of the days 28 to 31), which PM shows as custom
//! and leaves alone, and PM refuses to make one rather than have it land on days nobody picked.

use chrono::{Datelike, NaiveDate, Weekday};
use serde_json::{json, Value};

use super::Refusal;
use crate::calendar_recur::lines::{self, weekday_code, Kind, Rule, Stamp};
use crate::calendar_recur::spec::{
    self, rule_from_spec, Ends, MonthlyOn, Nth, Pattern, RecurrenceSpec, YearlyOn,
};
use crate::calendar_recur::{Point, SeriesStart};

const DAYS: [(&str, Weekday); 7] = [
    ("monday", Weekday::Mon),
    ("tuesday", Weekday::Tue),
    ("wednesday", Weekday::Wed),
    ("thursday", Weekday::Thu),
    ("friday", Weekday::Fri),
    ("saturday", Weekday::Sat),
    ("sunday", Weekday::Sun),
];

const INDEXES: [(&str, i8, Nth); 5] = [
    ("first", 1, Nth::First),
    ("second", 2, Nth::Second),
    ("third", 3, Nth::Third),
    ("fourth", 4, Nth::Fourth),
    ("last", -1, Nth::Last),
];

/// The days every month has.
const EVERY_MONTH: i64 = 28;

fn day_of(name: &str) -> Option<Weekday> {
    DAYS.iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .map(|(_, d)| *d)
}

fn name_of(day: Weekday) -> &'static str {
    DAYS.iter()
        .find(|(_, d)| *d == day)
        .map_or("monday", |(n, _)| *n)
}

/// Graph's `recurrence` as one `RRULE:` line, for a series that starts at `start`. `None` when it
/// says something PM doesn't know: such an event is then read as one whose rule can't be read, never
/// as one that doesn't repeat.
pub fn line_of(recurrence: &Value, start: &SeriesStart) -> Option<String> {
    let pattern = recurrence.get("pattern")?;
    let int = |key: &str| pattern.get(key).and_then(Value::as_i64);
    let interval = int("interval").filter(|n| *n >= 1)?;
    let days: Vec<Weekday> = match pattern.get("daysOfWeek").and_then(Value::as_array) {
        Some(list) => list
            .iter()
            .map(|d| d.as_str().and_then(day_of))
            .collect::<Option<_>>()?,
        None => Vec::new(),
    };
    let codes = |days: &[Weekday]| {
        let mut sorted = days.to_vec();
        sorted.sort_by_key(|d| d.num_days_from_monday());
        sorted.dedup();
        sorted
            .into_iter()
            .map(weekday_code)
            .collect::<Vec<_>>()
            .join(",")
    };
    let day_of_month = || int("dayOfMonth").filter(|d| (1..=31).contains(d));
    let month = || int("month").filter(|m| (1..=12).contains(m));
    // A day some month lacks falls on that month's last day in Outlook.
    let on_day = |day: i64| {
        if day <= EVERY_MONTH {
            format!("BYMONTHDAY={day}")
        } else {
            let list: Vec<String> = (EVERY_MONTH..=day).map(|d| d.to_string()).collect();
            format!("BYMONTHDAY={};BYSETPOS=-1", list.join(","))
        }
    };
    let on_weekday = || {
        let index = pattern
            .get("index")
            .and_then(Value::as_str)
            .unwrap_or("first");
        let (_, n, _) = INDEXES
            .iter()
            .find(|(name, _, _)| name.eq_ignore_ascii_case(index))?;
        match days.as_slice() {
            [] => None,
            [day] => Some(format!("BYDAY={n}{}", weekday_code(*day))),
            // "The second weekday": one of several days, counted together.
            many => Some(format!("BYDAY={};BYSETPOS={n}", codes(many))),
        }
    };
    let first = start.date();
    let mut parts: Vec<String> = Vec::new();
    let mut freq = |name: &str| {
        parts.push(format!("FREQ={name}"));
        if interval != 1 {
            parts.push(format!("INTERVAL={interval}"));
        }
    };
    match pattern.get("type").and_then(Value::as_str)? {
        "daily" => freq("DAILY"),
        "weekly" => {
            freq("WEEKLY");
            if days.is_empty() {
                return None;
            }
            parts.push(format!("BYDAY={}", codes(&days)));
            // Which day a week starts on matters only when weeks are skipped.
            let week_start = pattern
                .get("firstDayOfWeek")
                .and_then(Value::as_str)
                .and_then(day_of)
                .unwrap_or(Weekday::Sun);
            if interval > 1 && week_start != Weekday::Mon {
                parts.push(format!("WKST={}", weekday_code(week_start)));
            }
        }
        "absoluteMonthly" => {
            freq("MONTHLY");
            parts.push(on_day(day_of_month()?));
        }
        "relativeMonthly" => {
            freq("MONTHLY");
            parts.push(on_weekday()?);
        }
        "absoluteYearly" => {
            freq("YEARLY");
            let (day, month) = (day_of_month()?, month()?);
            // The 29th of February, and only that date, isn't in every year.
            let leap = month == 2 && day == 29;
            let own = i64::from(first.day()) == day && i64::from(first.month()) == month;
            if leap || !own {
                parts.push(format!("BYMONTH={month}"));
                parts.push(if leap {
                    on_day(day)
                } else {
                    format!("BYMONTHDAY={day}")
                });
            }
        }
        "relativeYearly" => {
            freq("YEARLY");
            parts.push(format!("BYMONTH={}", month()?));
            parts.push(on_weekday()?);
        }
        _ => return None,
    }
    let range = recurrence.get("range")?;
    match range.get("type").and_then(Value::as_str)? {
        "noEnd" => {}
        "numbered" => {
            let n = range
                .get("numberOfOccurrences")
                .and_then(Value::as_i64)
                .filter(|n| *n >= 1)?;
            parts.push(format!("COUNT={n}"));
        }
        "endDate" => {
            let day = range
                .get("endDate")
                .and_then(Value::as_str)
                .and_then(|d| NaiveDate::parse_from_str(d.get(..10)?, "%Y-%m-%d").ok())?;
            parts.push(until(day, start)?);
        }
        _ => return None,
    }
    Some(format!("RRULE:{}", parts.join(";")))
}

/// `UNTIL` for a series whose last day is `day`, exactly as PM's own rules write it
/// ([`rule_from_spec`]).
fn until(day: NaiveDate, start: &SeriesStart) -> Option<String> {
    let daily = RecurrenceSpec {
        pattern: Pattern::Daily,
        interval: 1,
        // An end before the start makes nothing; it still has to read as an end.
        ends: Ends::OnDate(day.max(start.date())),
    };
    let line = rule_from_spec(&daily, start).ok()?;
    line.rsplit(';')
        .next()
        .filter(|p| p.starts_with("UNTIL="))
        .map(str::to_string)
}

/// `lines` with every end said as Outlook keeps one: a last day, where an RRULE may end at any moment
/// (a series cut for "this and following" ends a second before the occurrence it's cut at). The same
/// occurrences either way: none of them starts between that moment and the end of that day.
pub fn ending_by_day(lines: &[String], start: &SeriesStart) -> Vec<String> {
    lines::parse(lines)
        .into_iter()
        .map(|line| match &line.kind {
            Kind::Rule(rule) => by_day(rule, start).unwrap_or(line.raw),
            _ => line.raw,
        })
        .collect()
}

fn by_day(rule: &Rule, start: &SeriesStart) -> Option<String> {
    let end = Stamp::parse(rule.get("UNTIL")?)?.point(None, start)?;
    let day = match (end, start) {
        (Point::Day(day), _) => day,
        (Point::At(at), SeriesStart::Timed { local, zone }) => {
            let at = at.with_timezone(zone).naive_local();
            if at.time() < local.time() {
                at.date().pred_opt()?
            } else {
                at.date()
            }
        }
        (Point::At(_), SeriesStart::AllDay(_)) => return None,
    };
    let end = until(day, start)?;
    Some(rule.with("UNTIL", end.strip_prefix("UNTIL=")?).line())
}

/// `lines` without the day their weeks start on, and that day: Outlook has one for every rule, where
/// PM's own rules always say Monday.
fn week_start_of(lines: &[String]) -> (Vec<String>, Weekday) {
    let mut first = Weekday::Mon;
    let lines = lines::parse(lines)
        .into_iter()
        .map(|line| match &line.kind {
            Kind::Rule(rule) => {
                let day = rule.get("WKST").and_then(|code| {
                    DAYS.iter()
                        .map(|(_, day)| *day)
                        .find(|day| weekday_code(*day) == code)
                });
                match day {
                    Some(day) => {
                        first = day;
                        rule.without("WKST").line()
                    }
                    None => line.raw,
                }
            }
            _ => line.raw,
        })
        .collect();
    (lines, first)
}

/// `recurrence` lines as Graph's `recurrence`, for a series that starts at `start`. `held` is what
/// Outlook has now with the start it goes with: a rule PM didn't change goes back as Outlook holds
/// it, whatever it is, as long as the series still starts on that day. Anything else must be a rule
/// from PM's own set.
pub fn graph_of(
    lines: &[String],
    start: &SeriesStart,
    held: Option<(&Value, &SeriesStart)>,
) -> Result<Value, Refusal> {
    if let Some((held, was)) = held {
        let same = line_of(held, was).is_some_and(|line| lines == [line]);
        if same && was.date() == start.date() {
            return Ok(held.clone());
        }
    }
    if lines.iter().any(|l| !l.starts_with("RRULE")) {
        return Err(Refusal::SetDates);
    }
    let (lines, week_start) = week_start_of(&ending_by_day(lines, start));
    let spec = spec::spec_of(&lines, start).ok_or(Refusal::CustomRepeat)?;
    let first = start.date();
    let mut pattern = match &spec.pattern {
        Pattern::Daily => json!({ "type": "daily" }),
        Pattern::Weekly(days) => json!({
            "type": "weekly",
            "daysOfWeek": days.iter().map(|d| name_of(*d)).collect::<Vec<_>>(),
            "firstDayOfWeek": name_of(week_start),
        }),
        Pattern::Monthly(MonthlyOn::Day(day)) if i64::from(*day) > EVERY_MONTH => {
            return Err(Refusal::ShortMonths)
        }
        Pattern::Monthly(MonthlyOn::Day(day)) => {
            json!({ "type": "absoluteMonthly", "dayOfMonth": day })
        }
        Pattern::Monthly(MonthlyOn::Weekday(nth, day)) => json!({
            "type": "relativeMonthly",
            "daysOfWeek": [name_of(*day)],
            "index": index_of(*nth),
        }),
        Pattern::Yearly(YearlyOn::Date) if (first.month(), first.day()) == (2, 29) => {
            return Err(Refusal::ShortMonths)
        }
        Pattern::Yearly(YearlyOn::Date) => json!({
            "type": "absoluteYearly",
            "dayOfMonth": first.day(),
            "month": first.month(),
        }),
        Pattern::Yearly(YearlyOn::Weekday {
            month,
            nth,
            weekday,
        }) => json!({
            "type": "relativeYearly",
            "daysOfWeek": [name_of(*weekday)],
            "index": index_of(*nth),
            "month": month,
        }),
    };
    pattern["interval"] = json!(spec.interval);
    let from = first.format("%Y-%m-%d").to_string();
    let range = match spec.ends {
        Ends::Never => json!({ "type": "noEnd", "startDate": from }),
        Ends::After(n) => {
            json!({ "type": "numbered", "startDate": from, "numberOfOccurrences": n })
        }
        Ends::OnDate(day) => json!({
            "type": "endDate",
            "startDate": from,
            "endDate": day.format("%Y-%m-%d").to_string(),
        }),
    };
    Ok(json!({ "pattern": pattern, "range": range }))
}

fn index_of(nth: Nth) -> &'static str {
    INDEXES
        .iter()
        .find(|(_, _, n)| *n == nth)
        .map_or("first", |(name, _, _)| *name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn timed(date: &str) -> SeriesStart {
        SeriesStart::Timed {
            local: NaiveDate::parse_from_str(date, "%Y-%m-%d")
                .unwrap()
                .and_hms_opt(9, 0, 0)
                .unwrap(),
            zone: chrono_tz::Europe::London,
        }
    }

    fn all_day(date: &str) -> SeriesStart {
        SeriesStart::AllDay(NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap())
    }

    fn never(pattern: Value) -> Value {
        json!({ "pattern": pattern, "range": { "type": "noEnd", "startDate": "2026-10-13" } })
    }

    /// A series cut in two ends a second before the occurrence it's cut at: on the day before, for
    /// Outlook, and the same series either way.
    #[test]
    fn an_end_within_a_day_is_a_last_day() {
        let start = timed("2026-10-13");
        let rows = [
            // 09:00 in London is 08:00 UTC in October, and 09:00 UTC in November.
            ("20261020T075959Z", "20261019T225959Z"),
            ("20261103T085959Z", "20261102T235959Z"),
            ("20261103T090000Z", "20261103T235959Z"),
            ("20270105T235959Z", "20270105T235959Z"),
        ];
        for (at, day) in rows {
            let line = format!("RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL={at}");
            let want = format!("RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL={day}");
            let lines = [line];
            assert_eq!(ending_by_day(&lines, &start), std::slice::from_ref(&want));
            let graph = graph_of(&lines, &start, None).unwrap();
            assert_eq!(line_of(&graph, &start), Some(want));
        }
        let all_day = all_day("2026-10-13");
        let line = ["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261019".to_string()];
        assert_eq!(ending_by_day(&line, &all_day), line);
    }

    /// Outlook's weeks start on a Sunday unless told otherwise, which a rule that skips weeks says.
    #[test]
    fn the_day_a_week_starts_on_stays() {
        let start = timed("2026-10-13");
        let line = "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;WKST=SU";
        let graph = graph_of(&[line.to_string()], &start, None).unwrap();
        assert_eq!(graph["pattern"]["firstDayOfWeek"], "sunday");
        assert_eq!(line_of(&graph, &start).as_deref(), Some(line));
    }

    /// Every rule PM's editor offers comes back from Graph's shape as the line it was sent from.
    #[test]
    fn pms_own_rules_survive_the_round_trip() {
        let rows = [
            ("2026-10-13", "RRULE:FREQ=DAILY"),
            ("2026-10-13", "RRULE:FREQ=DAILY;INTERVAL=3;COUNT=10"),
            ("2026-10-13", "RRULE:FREQ=WEEKLY;BYDAY=TU"),
            ("2026-10-13", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU,SU"),
            ("2026-10-13", "RRULE:FREQ=MONTHLY;BYMONTHDAY=13"),
            ("2026-10-13", "RRULE:FREQ=MONTHLY;INTERVAL=2;BYDAY=2TU"),
            ("2026-10-27", "RRULE:FREQ=MONTHLY;BYDAY=-1TU"),
            ("2026-10-13", "RRULE:FREQ=YEARLY"),
            ("2026-10-13", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=2TU"),
            (
                "2026-10-13",
                "RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270105T235959Z",
            ),
        ];
        for (date, line) in rows {
            let start = timed(date);
            let graph = graph_of(&[line.to_string()], &start, None).unwrap();
            assert_eq!(line_of(&graph, &start).as_deref(), Some(line), "{graph}");
            assert_eq!(graph["range"]["startDate"], date);
        }
        let start = all_day("2026-10-13");
        let line = "RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270105";
        let graph = graph_of(&[line.to_string()], &start, None).unwrap();
        assert_eq!(graph["range"]["endDate"], "2027-01-05");
        assert_eq!(line_of(&graph, &start).as_deref(), Some(line));
    }

    /// Outlook's last day of shorter months never reads as an RRULE that skips them, and PM makes no
    /// such rule.
    #[test]
    fn a_day_some_months_lack_is_never_taken_for_googles() {
        let start = timed("2026-10-31");
        let held = never(json!({ "type": "absoluteMonthly", "interval": 1, "dayOfMonth": 31 }));
        let line = line_of(&held, &start).unwrap();
        assert_eq!(
            line,
            "RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"
        );
        assert_eq!(spec::spec_of(std::slice::from_ref(&line), &start), None);
        // Unchanged, it goes back as Outlook holds it; a new one is refused.
        assert_eq!(
            graph_of(std::slice::from_ref(&line), &start, Some((&held, &start))),
            Ok(held.clone())
        );
        assert_eq!(
            graph_of(
                &["RRULE:FREQ=MONTHLY;BYMONTHDAY=31".into()],
                &start,
                Some((&held, &start))
            ),
            Err(Refusal::ShortMonths)
        );
        assert_eq!(
            graph_of(&["RRULE:FREQ=YEARLY".into()], &timed("2028-02-29"), None),
            Err(Refusal::ShortMonths)
        );
        let leap = never(json!({
            "type": "absoluteYearly", "interval": 1, "dayOfMonth": 29, "month": 2
        }));
        assert_eq!(
            line_of(&leap, &timed("2028-02-29")).as_deref(),
            Some("RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1")
        );
    }

    #[test]
    fn outlooks_other_rules_read_as_custom_ones() {
        let start = timed("2026-10-13");
        let rows = [
            (
                json!({ "type": "relativeMonthly", "interval": 1, "index": "second",
                    "daysOfWeek": ["monday", "tuesday", "wednesday", "thursday", "friday"] }),
                Some("RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=2"),
            ),
            (
                json!({ "type": "weekly", "interval": 2, "daysOfWeek": ["sunday", "tuesday"],
                    "firstDayOfWeek": "sunday" }),
                Some("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=SU"),
            ),
            // The week's first day changes nothing when every week is on.
            (
                json!({ "type": "weekly", "interval": 1, "daysOfWeek": ["tuesday"],
                    "firstDayOfWeek": "sunday" }),
                Some("RRULE:FREQ=WEEKLY;BYDAY=TU"),
            ),
            (
                json!({ "type": "absoluteYearly", "interval": 1, "dayOfMonth": 1, "month": 5 }),
                Some("RRULE:FREQ=YEARLY;BYMONTH=5;BYMONTHDAY=1"),
            ),
            (json!({ "type": "hourly", "interval": 1 }), None),
            (json!({ "type": "daily", "interval": 0 }), None),
            (
                json!({ "type": "weekly", "interval": 1, "daysOfWeek": ["someday"] }),
                None,
            ),
        ];
        for (pattern, want) in rows {
            assert_eq!(
                line_of(&never(pattern.clone()), &start).as_deref(),
                want,
                "{pattern}"
            );
        }
        let no_range = json!({ "pattern": { "type": "daily", "interval": 1 } });
        assert_eq!(line_of(&no_range, &start), None);
    }

    /// A rule that follows the start's own date takes the new one, and a custom one can't move.
    #[test]
    fn a_moved_series_takes_its_new_day() {
        let (was, now) = (timed("2026-10-13"), timed("2026-11-02"));
        let yearly = never(json!({
            "type": "absoluteYearly", "interval": 1, "dayOfMonth": 13, "month": 10
        }));
        let line = line_of(&yearly, &was).unwrap();
        let moved = graph_of(&[line], &now, Some((&yearly, &was))).unwrap();
        assert_eq!(moved["pattern"]["dayOfMonth"], 2);
        assert_eq!(moved["pattern"]["month"], 11);
        assert_eq!(moved["range"]["startDate"], "2026-11-02");

        let custom = never(json!({
            "type": "relativeMonthly", "interval": 1, "index": "last",
            "daysOfWeek": ["saturday", "sunday"]
        }));
        let line = line_of(&custom, &was).unwrap();
        assert_eq!(
            graph_of(&[line], &now, Some((&custom, &was))),
            Err(Refusal::CustomRepeat)
        );
        assert_eq!(
            graph_of(
                &[
                    "RRULE:FREQ=DAILY".into(),
                    "EXDATE;TZID=Europe/London:20261014T090000".into()
                ],
                &was,
                None
            ),
            Err(Refusal::SetDates)
        );
    }
}
