// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where this computer is, for the travel check (docs/travel-check-spec-2026-11-28.md, sections
//! 1.5, 1.9 and 4.3). Not to be confused with `crate::locations`, every place a document's file
//! lives.
//!
//! **A position never leaves this folder.** A [`Fix`] holds latitude and longitude in fields only
//! this module and its children can read. It is not `Clone`, not `Serialize`, and its `Debug` shows
//! the accuracy and the time but never the position, so a log line or an error text that formats
//! one can't leak it. [`zone::zone_for`] takes the fix by value and hands back only zone names and
//! a time ([`zone::LocationReading`]), so the coordinates are gone the moment they have been looked
//! up. Nothing here logs, formats or returns a coordinate; keep it that way.
//!
//! What is here now (PR 3a): the fix, the pure "is this read usable" rule ([`usable_fix`]) and the
//! offline lookup from a usable fix to the zone names around it ([`zone::zone_for`]). The per-OS
//! reader that produces a [`Fix`] (`os_location`: GeoClue on Linux, CoreLocation on macOS, the
//! Geolocator on Windows) is PR 3b's and goes beside them in this folder, so everything that ever
//! touches a coordinate sits under one directory and its privacy rule can be checked in one place.

pub(crate) mod zone;

use std::fmt;

use chrono::{DateTime, TimeDelta, Utc};

/// The coarsest accuracy a read may have, in metres: 25 km (spec 1.5). Coarser is a guess at a
/// region (an IP address's country, say), not a place, and could name the wrong zone near a border.
pub(crate) const MAX_ACCURACY_M: f64 = 25_000.0;

/// How far a fix's own timestamp may be from now: five minutes (spec 1.5 and 1.8). A shared system
/// location service can hand back an older fix straight away; one from somewhere else an hour ago
/// says nothing about where the computer is now.
pub(crate) const MAX_FIX_AGE: TimeDelta = TimeDelta::minutes(5);

/// One position from the system's location service, exactly as it reported it.
///
/// Built only by the per-OS reader (PR 3b) and by tests. Its fields stay private to this module
/// (see the module notes): nothing outside `location` can read where the computer is.
pub(crate) struct Fix {
    /// Degrees north, -90 to 90.
    lat: f64,
    /// Degrees east, -180 to 180.
    lon: f64,
    /// The radius of the circle the service says the computer is inside, in metres. GeoClue
    /// reports an unknown accuracy as -1.
    accuracy_m: f64,
    /// When the service measured it (its own timestamp, not when PM asked).
    at: DateTime<Utc>,
}

impl Fix {
    /// A fix as the service reported it. Nothing is checked here: [`usable_fix`] decides. Private
    /// to this folder, like the fields: only the reader beside it makes one.
    fn new(lat: f64, lon: f64, accuracy_m: f64, at: DateTime<Utc>) -> Self {
        Fix {
            lat,
            lon,
            accuracy_m,
            at,
        }
    }
}

/// Shows the accuracy and the time, never the position.
impl fmt::Debug for Fix {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Fix")
            .field("accuracy_m", &self.accuracy_m)
            .field("at", &self.at)
            .finish_non_exhaustive()
    }
}

/// A fix [`usable_fix`] accepted: the only thing [`zone::zone_for`] takes, so a lookup can never
/// run on an unknown accuracy, a 1,000 km circle or a stale read.
#[derive(Debug)]
pub(crate) struct UsableFix(Fix);

impl UsableFix {
    /// The accuracy radius in metres, so the reader can keep the best of several usable fixes.
    pub(crate) fn accuracy_m(&self) -> f64 {
        self.0.accuracy_m
    }
}

/// Whether a fix can be used at all (spec 1.5), as of `now`. Refused when:
///
/// - the accuracy is not a finite number greater than 0 and at most [`MAX_ACCURACY_M`]: GeoClue's
///   "unknown" (-1), NaN, 0 and the infinities all fail;
/// - the fix's own timestamp is more than [`MAX_FIX_AGE`] from `now`, in either direction (a fix
///   stamped well in the future comes from a clock that disagrees with this computer's, and would
///   otherwise look fresh for hours);
/// - the position is not a real one (latitude outside -90 to 90, longitude outside -180 to 180, or
///   either not finite).
///
/// Whether the zones around an accepted fix agree on their clocks is decided later, in TypeScript
/// (`zonesAgree`), not here.
pub(crate) fn usable_fix(fix: Fix, now: DateTime<Utc>) -> Option<UsableFix> {
    let accuracy_ok =
        fix.accuracy_m.is_finite() && fix.accuracy_m > 0.0 && fix.accuracy_m <= MAX_ACCURACY_M;
    let age = now - fix.at;
    let fresh = age <= MAX_FIX_AGE && -age <= MAX_FIX_AGE;
    let real = fix.lat.is_finite()
        && fix.lon.is_finite()
        && (-90.0..=90.0).contains(&fix.lat)
        && (-180.0..=180.0).contains(&fix.lon);
    (accuracy_ok && fresh && real).then_some(UsableFix(fix))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 11, 29, 12, 0, 0).unwrap()
    }

    /// Central London, a minute ago, Wi-Fi-grade accuracy.
    fn london(accuracy_m: f64, at: DateTime<Utc>) -> Fix {
        Fix::new(51.5074, -0.1278, accuracy_m, at)
    }

    fn usable(fix: Fix) -> bool {
        usable_fix(fix, now()).is_some()
    }

    #[test]
    fn a_recent_precise_fix_is_usable() {
        let fix = usable_fix(london(35.0, now() - TimeDelta::minutes(1)), now());
        assert_eq!(fix.map(|f| f.accuracy_m()), Some(35.0));
    }

    #[test]
    fn an_unknown_or_impossible_accuracy_is_refused() {
        let at = now() - TimeDelta::seconds(10);
        // GeoClue's "unknown accuracy" is -1.
        assert!(!usable(london(-1.0, at)));
        assert!(!usable(london(f64::NAN, at)));
        assert!(!usable(london(0.0, at)));
        assert!(!usable(london(-0.0, at)));
        assert!(!usable(london(f64::INFINITY, at)));
        assert!(!usable(london(f64::NEG_INFINITY, at)));
    }

    #[test]
    fn accuracy_is_capped_at_25_km() {
        let at = now() - TimeDelta::seconds(10);
        assert!(usable(london(25_000.0, at)));
        assert!(!usable(london(25_000.1, at)));
        // An IP-address guess is usually city- or country-sized.
        assert!(!usable(london(100_000.0, at)));
    }

    #[test]
    fn a_fix_more_than_five_minutes_old_is_refused() {
        assert!(usable(london(35.0, now() - TimeDelta::minutes(5))));
        assert!(!usable(london(
            35.0,
            now() - TimeDelta::minutes(5) - TimeDelta::seconds(1)
        )));
        assert!(!usable(london(35.0, now() - TimeDelta::hours(3))));
    }

    #[test]
    fn a_fix_stamped_well_in_the_future_is_refused() {
        assert!(usable(london(35.0, now() + TimeDelta::seconds(30))));
        assert!(usable(london(35.0, now() + TimeDelta::minutes(5))));
        assert!(!usable(london(
            35.0,
            now() + TimeDelta::minutes(5) + TimeDelta::seconds(1)
        )));
        assert!(!usable(london(35.0, now() + TimeDelta::hours(6))));
    }

    #[test]
    fn a_position_that_is_not_on_earth_is_refused() {
        let at = now() - TimeDelta::seconds(10);
        assert!(!usable(Fix::new(f64::NAN, 0.0, 35.0, at)));
        assert!(!usable(Fix::new(0.0, f64::NAN, 35.0, at)));
        assert!(!usable(Fix::new(90.5, 0.0, 35.0, at)));
        assert!(!usable(Fix::new(-90.5, 0.0, 35.0, at)));
        assert!(!usable(Fix::new(0.0, 180.5, 35.0, at)));
        assert!(!usable(Fix::new(0.0, -180.5, 35.0, at)));
        assert!(!usable(Fix::new(0.0, -200.0, 35.0, at)));
        assert!(!usable(Fix::new(0.0, f64::INFINITY, 35.0, at)));
        // The poles and the antimeridian themselves are real places.
        assert!(usable(Fix::new(90.0, 180.0, 35.0, at)));
        assert!(usable(Fix::new(-90.0, -180.0, 35.0, at)));
    }

    #[test]
    fn debug_output_never_shows_the_position() {
        let at = now() - TimeDelta::seconds(10);
        let shown = format!("{:?}", london(35.0, at));
        assert!(shown.contains("35.0"), "{shown}");
        assert!(!shown.contains("51.5"), "{shown}");
        assert!(!shown.contains("0.1278"), "{shown}");
        assert!(!shown.contains("lat") && !shown.contains("lon"), "{shown}");
        let usable = usable_fix(london(35.0, at), now()).expect("usable");
        let shown = format!("{usable:?}");
        assert!(
            !shown.contains("51.5") && !shown.contains("0.1278"),
            "{shown}"
        );
    }
}
