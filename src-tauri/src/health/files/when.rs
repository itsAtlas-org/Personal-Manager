// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The ways exports write a moment.

use chrono::{DateTime, Datelike, NaiveDate, NaiveDateTime};

/// A date and a time with no zone beside it, as one of several services and languages writes it.
pub fn naive(said: &str) -> Option<NaiveDateTime> {
    let said = said.replace(['\u{202f}', '\u{a0}'], " ");
    let said = said.trim();
    [
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%d %H:%M",
        "%Y/%m/%d %H:%M:%S",
        "%b %d, %Y, %I:%M:%S %p",
        "%b %d, %Y %I:%M:%S %p",
        "%d %b %Y, %H:%M:%S",
        "%d %b %Y %H:%M:%S",
        "%d.%m.%Y, %H:%M:%S",
        "%d.%m.%Y %H:%M:%S",
        "%m/%d/%y %H:%M:%S",
    ]
    .iter()
    .find_map(|form| {
        // `01/05/24` is no day in the year 1.
        NaiveDateTime::parse_from_str(said, form)
            .ok()
            .filter(|at| at.year() > 1900)
    })
}

/// Unix seconds of a moment that says its zone, or else is UTC.
pub fn utc(said: &str) -> Option<i64> {
    let said = said.trim();
    if let Ok(at) = DateTime::parse_from_rfc3339(said) {
        return Some(at.timestamp());
    }
    for form in ["%Y-%m-%d %H:%M:%S%.f%#z", "%Y-%m-%dT%H:%M:%S%.f%#z"] {
        if let Ok(at) = DateTime::parse_from_str(said, form) {
            return Some(at.timestamp());
        }
    }
    naive(said.trim_end_matches(" UTC")).map(|at| at.and_utc().timestamp())
}

/// Minutes ahead of UTC: `UTC+01:00`, `+0530`, `-05:00`, `UTCZ`.
pub fn offset(said: &str) -> Option<i32> {
    let said = said.trim();
    let said = said
        .strip_prefix("UTC")
        .or_else(|| said.strip_prefix("GMT"))
        .unwrap_or(said);
    if said.is_empty() || said == "Z" {
        return Some(0);
    }
    let sign = match said.chars().next()? {
        '+' => 1,
        '-' | '\u{2212}' => -1,
        _ => return None,
    };
    let digits: String = said.chars().filter(char::is_ascii_digit).collect();
    let (hours, minutes) = match digits.len() {
        1 | 2 => (digits.parse::<i32>().ok()?, 0),
        3 | 4 => {
            let (h, m) = digits.split_at(digits.len() - 2);
            (h.parse().ok()?, m.parse().ok()?)
        }
        _ => return None,
    };
    (hours <= 18 && minutes < 60).then_some(sign * (hours * 60 + minutes))
}

/// A day: `2024-01-05`, or `01/05/24` as Fitbit writes it.
pub fn day(said: &str) -> Option<NaiveDate> {
    let said = said.trim();
    ["%Y-%m-%d", "%m/%d/%y"]
        .iter()
        .find_map(|form| NaiveDate::parse_from_str(said, form).ok())
        .filter(|day| day.year() > 1900)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_moment_in_many_ways() {
        for said in [
            "Jan 5, 2024, 6:03:12 AM",
            "Jan 5, 2024, 6:03:12\u{202f}AM",
            "5 Jan 2024, 06:03:12",
            "05.01.2024, 06:03:12",
            "2024-01-05 06:03:12",
            "2024-01-05T06:03:12.000",
            "01/05/24 06:03:12",
            "2024-01-05T06:03:12Z",
            "2024-01-05 06:03:12+0000",
            "2024-01-05 07:03:12+01:00",
        ] {
            assert_eq!(utc(said), Some(1_704_434_592), "{said}");
        }
        assert_eq!(utc("yesterday"), None);
    }

    #[test]
    fn offsets() {
        for (said, is) in [
            ("UTC+01:00", 60),
            ("UTC-0500", -300),
            ("+05:30", 330),
            ("UTCZ", 0),
            ("UTC+2", 120),
        ] {
            assert_eq!(offset(said), Some(is), "{said}");
        }
        for none in ["Berlin", "+99:00", "01:00"] {
            assert_eq!(offset(none), None, "{none}");
        }
    }
}
