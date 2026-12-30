// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A time zone as an iCalendar file describes one (`VTIMEZONE`), which every file that names a zone
//! must carry (RFC 5545 section 3.6.5). Apple knows the zones PM names and writes its own description
//! over this one, so it needs to be right around the event rather than for all time.

use chrono::{DateTime, Datelike, Duration, NaiveDate, Offset, TimeDelta, TimeZone, Utc, Weekday};
use chrono_tz::Tz;

use super::file::{Component, Item};

/// How many years ahead a zone whose changes follow no yearly rule is written out for.
const YEARS: i32 = 10;

/// One change of the clocks.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Change {
    at: DateTime<Utc>,
    from: i32,
    to: i32,
}

impl Change {
    /// The time the old clock shows as it changes, which is how a file says when.
    fn local(&self) -> chrono::NaiveDateTime {
        self.at.naive_utc() + TimeDelta::seconds(i64::from(self.from))
    }

    /// The change as one that comes back every year: its month, weekday and which one of the month
    /// (`-1` for the last).
    fn yearly(&self) -> (u32, Weekday, i8, chrono::NaiveTime) {
        let local = self.local();
        let last = (local.date() + Duration::days(7)).month() != local.month();
        let nth = if last {
            -1
        } else {
            ((local.day() - 1) / 7 + 1) as i8
        };
        (local.month(), local.weekday(), nth, local.time())
    }
}

fn offset_at(zone: Tz, at: DateTime<Utc>) -> i32 {
    at.with_timezone(&zone).offset().fix().local_minus_utc()
}

/// The changes in `zone` between `from` and `to`, each found to the second.
fn changes(zone: Tz, from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<Change> {
    let mut out = Vec::new();
    let mut at = from;
    while at < to {
        let next = at + Duration::days(1);
        let (before, after) = (offset_at(zone, at), offset_at(zone, next));
        if before != after {
            let (mut low, mut high) = (at.timestamp(), next.timestamp());
            while high - low > 1 {
                let middle = low + (high - low) / 2;
                let there = DateTime::from_timestamp(middle, 0).unwrap_or(next);
                if offset_at(zone, there) == before {
                    low = middle;
                } else {
                    high = middle;
                }
            }
            out.push(Change {
                at: DateTime::from_timestamp(high, 0).unwrap_or(next),
                from: before,
                to: after,
            });
        }
        at = next;
    }
    out
}

/// `zone` for a file with an event on `day`.
pub fn describe(zone: Tz, day: NaiveDate) -> Component {
    let year = |y: i32| {
        NaiveDate::from_ymd_opt(y, 1, 1)
            .unwrap_or(day)
            .and_time(chrono::NaiveTime::MIN)
            .and_utc()
    };
    let first = day.year() - 1;
    let changes = changes(zone, year(first), year(first + YEARS));
    let of = |y: i32| -> Vec<&Change> { changes.iter().filter(|c| c.at.year() == y).collect() };
    let shape = |y: i32| -> Vec<_> {
        of(y)
            .iter()
            .map(|c| (c.yearly(), c.from, c.to))
            .collect::<Vec<_>>()
    };
    let by_rule = !changes.is_empty() && (first..first + YEARS).all(|y| shape(y) == shape(first));

    let mut out = Component::new("VTIMEZONE");
    out.add(format!("TZID:{}", zone.name()));
    if by_rule {
        for change in of(first) {
            let (month, weekday, nth, _) = change.yearly();
            let rule = format!(
                "RRULE:FREQ=YEARLY;BYMONTH={month};BYDAY={nth}{}",
                code(weekday)
            );
            out.items
                .push(Item::Part(observance(zone, change, Some(rule))));
        }
        return out;
    }
    // What the clocks showed before the first change written here.
    let standing = offset_at(zone, year(first));
    out.items.push(Item::Part(observance(
        zone,
        &Change {
            at: year(first) - Duration::seconds(i64::from(standing)),
            from: standing,
            to: standing,
        },
        None,
    )));
    for change in &changes {
        out.items.push(Item::Part(observance(zone, change, None)));
    }
    out
}

fn observance(zone: Tz, change: &Change, rule: Option<String>) -> Component {
    use chrono_tz::OffsetComponents;
    let there = zone.from_utc_datetime(&change.at.naive_utc());
    let summer = !there.offset().dst_offset().is_zero();
    let mut out = Component::new(if summer { "DAYLIGHT" } else { "STANDARD" });
    out.add(format!(
        "DTSTART:{}",
        change.local().format("%Y%m%dT%H%M%S")
    ));
    if let Some(rule) = rule {
        out.add(rule);
    }
    out.add(format!("TZOFFSETFROM:{}", offset(change.from)));
    out.add(format!("TZOFFSETTO:{}", offset(change.to)));
    out
}

fn offset(seconds: i32) -> String {
    let sign = if seconds < 0 { '-' } else { '+' };
    let all = seconds.unsigned_abs();
    let (hours, minutes, rest) = (all / 3600, all / 60 % 60, all % 60);
    if rest == 0 {
        format!("{sign}{hours:02}{minutes:02}")
    } else {
        format!("{sign}{hours:02}{minutes:02}{rest:02}")
    }
}

fn code(day: Weekday) -> &'static str {
    match day {
        Weekday::Mon => "MO",
        Weekday::Tue => "TU",
        Weekday::Wed => "WE",
        Weekday::Thu => "TH",
        Weekday::Fri => "FR",
        Weekday::Sat => "SA",
        Weekday::Sun => "SU",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    #[test]
    fn a_zone_that_changes_by_a_yearly_rule_is_written_as_one() {
        let text = describe(chrono_tz::Europe::Amsterdam, day(2026, 10, 12)).write();
        assert_eq!(
            text,
            "BEGIN:VTIMEZONE\r\nTZID:Europe/Amsterdam\r\n\
             BEGIN:DAYLIGHT\r\nDTSTART:20250330T020000\r\n\
             RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\n\
             END:DAYLIGHT\r\nBEGIN:STANDARD\r\nDTSTART:20251026T030000\r\n\
             RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\n\
             END:STANDARD\r\nEND:VTIMEZONE\r\n"
        );
        let us = describe(chrono_tz::America::New_York, day(2026, 10, 12)).write();
        assert!(us.contains("BYMONTH=3;BYDAY=2SU"), "{us}");
        assert!(us.contains("BYMONTH=11;BYDAY=1SU"), "{us}");
    }

    #[test]
    fn a_zone_without_changes_has_one_offset_and_one_without_a_rule_every_change() {
        let tokyo = describe(chrono_tz::Asia::Tokyo, day(2026, 10, 12)).write();
        assert_eq!(tokyo.matches("BEGIN:STANDARD").count(), 1);
        assert!(tokyo.contains("DTSTART:20250101T000000\r\nTZOFFSETFROM:+0900\r\nTZOFFSETTO:+0900"));
        assert!(describe(chrono_tz::Asia::Kolkata, day(2026, 1, 1))
            .write()
            .contains("+0530"));
        // Morocco's clocks go by Ramadan, on another day each year.
        let casablanca = describe(chrono_tz::Africa::Casablanca, day(2026, 10, 12)).write();
        assert!(!casablanca.contains("RRULE"), "{casablanca}");
        assert!(casablanca.matches("TZOFFSETFROM").count() > 10);
    }

    /// What is written says the same as the zone itself, on every day of the years around the event.
    #[test]
    fn the_changes_written_are_the_zones_own() {
        for zone in [
            chrono_tz::Europe::London,
            chrono_tz::America::Sao_Paulo,
            chrono_tz::Australia::Lord_Howe,
            chrono_tz::Africa::Casablanca,
            chrono_tz::America::Santiago,
        ] {
            let start = day(2025, 1, 1).and_time(chrono::NaiveTime::MIN).and_utc();
            let end = start + Duration::days(3000);
            let found = changes(zone, start, end);
            let mut offset = offset_at(zone, start);
            let mut at = start;
            while at < end {
                for c in found
                    .iter()
                    .filter(|c| c.at <= at && c.at > at - Duration::hours(1))
                {
                    assert_eq!(c.from, offset, "{zone} {at}");
                    offset = c.to;
                }
                assert_eq!(offset, offset_at(zone, at), "{zone} {at}");
                at += Duration::hours(1);
            }
        }
    }
}
