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
//! What is here:
//! - the fix, the pure "is this read usable" rule ([`usable_fix`]) and the offline lookup from a
//!   usable fix to the zone names around it ([`zone::zone_for`]) (PR 3a);
//! - [`os_location`], the per-OS reader that produces a fix: GeoClue on Linux, a stub answering
//!   "not available on this system yet" on macOS and Windows until PR 4 (PR 3b);
//! - [`opt_in`], the per-device opt-in record; [`cadence`], when a read is due and what is
//!   remembered of the answers; [`commands`], the three commands the webview calls (PR 3b).
//!
//! Everything that ever touches a coordinate sits under this one directory, so its privacy rule can
//! be checked in one place: only `os_location` and `zone` see a position, and [`read_reading`] is
//! the one function that joins them, handing back names and a time.

pub(crate) mod cadence;
pub(crate) mod commands;
pub(crate) mod opt_in;
pub(crate) mod os_location;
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
/// Built only by the per-OS reader ([`os_location`]) and by tests. Its fields stay private to this module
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
    // Only the Linux reader makes one until PR 4 adds the macOS and Windows readers.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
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
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))] // the Linux reader's, until PR 4
    pub(crate) fn accuracy_m(&self) -> f64 {
        self.0.accuracy_m
    }
}

/// Whether a fix can be used at all (spec 1.5), as of `now`: the fix, or every rule it broke
/// ([`Refusal`]). Refused when:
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
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // the Linux reader's, until PR 4
pub(crate) fn usable_fix(fix: Fix, now: DateTime<Utc>) -> Result<UsableFix, Refusal> {
    let finite = fix.accuracy_m.is_finite() && fix.accuracy_m > 0.0;
    let age = now - fix.at;
    let fresh = age <= MAX_FIX_AGE && -age <= MAX_FIX_AGE;
    let real = fix.lat.is_finite()
        && fix.lon.is_finite()
        && (-90.0..=90.0).contains(&fix.lat)
        && (-180.0..=180.0).contains(&fix.lon);
    let refusal = Refusal {
        coarse_m: (finite && fix.accuracy_m > MAX_ACCURACY_M).then_some(fix.accuracy_m),
        unknown_accuracy: !finite,
        stale_s: (!fresh).then_some(age.num_seconds()),
        off_earth: !real,
    };
    if refusal == Refusal::default() {
        Ok(UsableFix(fix))
    } else {
        Err(refusal)
    }
}

/// Why [`usable_fix`] refused a fix: every rule it broke, in numbers that are not a position (an
/// accuracy radius and an age say nothing about where the computer is), so the reader can log them
/// when no fix is usable.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // read by the Linux reader, until PR 4
pub(crate) struct Refusal {
    /// The accuracy radius in metres, when it is a real one over [`MAX_ACCURACY_M`].
    pub(crate) coarse_m: Option<f64>,
    /// The accuracy is unknown (GeoClue's -1), zero, or not a number.
    pub(crate) unknown_accuracy: bool,
    /// How old the fix's own timestamp is, in whole seconds, when that is more than
    /// [`MAX_FIX_AGE`] either way (negative: stamped in the future).
    pub(crate) stale_s: Option<i64>,
    /// The position is not a real place.
    pub(crate) off_earth: bool,
}

/// One read, start to finish, as names: the system's fix ([`os_location::read`]) looked up
/// ([`zone::zone_for`]) and dropped there. Blocking, for about 80 seconds at the very worst (see
/// [`os_location::read`]): call it from a blocking thread and never while holding the database
/// guard. `cancelled` as for [`os_location::read`].
pub(crate) fn read_reading(
    cancelled: &dyn Fn() -> bool,
) -> Result<zone::LocationReading, os_location::LocationFault> {
    os_location::read(cancelled)
        .map(zone::zone_for)
        .and_then(named)
}

/// A reading with at least one zone name. One with none (a position the boundary data has no zone
/// for, which no real place was found to hit) is no reading: the service answered, but with a
/// position PM couldn't use, reported as [`os_location::LocationFault::NoFix`] and logged (the
/// reason only: the position is already gone).
fn named(
    reading: zone::LocationReading,
) -> Result<zone::LocationReading, os_location::LocationFault> {
    if reading.zones.is_empty() {
        let fault = os_location::LocationFault::NoFix;
        eprintln!("location: the position matched no time zone; reported as {fault:?}");
        Err(fault)
    } else {
        Ok(reading)
    }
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
        usable_fix(fix, now()).is_ok()
    }

    #[test]
    fn a_recent_precise_fix_is_usable() {
        let fix = usable_fix(london(35.0, now() - TimeDelta::minutes(1)), now());
        assert_eq!(fix.map(|f| f.accuracy_m()), Ok(35.0));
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
    fn a_refusal_names_every_rule_broken_in_numbers_that_are_not_a_position() {
        let at = now() - TimeDelta::seconds(10);
        let refused = |fix: Fix| usable_fix(fix, now()).expect_err("refused");
        assert!(usable_fix(london(35.0, at), now()).is_ok());
        // Too coarse: its radius.
        assert_eq!(
            refused(london(48_000.0, at)),
            Refusal {
                coarse_m: Some(48_000.0),
                ..Refusal::default()
            }
        );
        // Unknown: no radius to give.
        for accuracy in [-1.0, 0.0, f64::NAN, f64::INFINITY] {
            let r = refused(london(accuracy, at));
            assert!(
                r.unknown_accuracy && r.coarse_m.is_none(),
                "{accuracy}: {r:?}"
            );
        }
        // Stale: its age in whole seconds, negative when stamped in the future.
        assert_eq!(
            refused(london(35.0, now() - TimeDelta::hours(3))),
            Refusal {
                stale_s: Some(10_800),
                ..Refusal::default()
            }
        );
        assert_eq!(
            refused(london(35.0, now() + TimeDelta::hours(1))).stale_s,
            Some(-3_600)
        );
        // Every rule broken, not just the first.
        assert_eq!(
            refused(london(100_000.0, now() - TimeDelta::minutes(6))),
            Refusal {
                coarse_m: Some(100_000.0),
                stale_s: Some(360),
                ..Refusal::default()
            }
        );
        assert_eq!(
            refused(Fix::new(91.0, 0.0, 35.0, at)),
            Refusal {
                off_earth: true,
                ..Refusal::default()
            }
        );
        // What it shows holds no position.
        let shown = format!("{:?}", refused(london(48_000.0, at)));
        assert!(
            !shown.contains("51.5") && !shown.contains("0.1278"),
            "{shown}"
        );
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

    #[test]
    fn a_reading_with_no_zone_name_is_no_reading() {
        let at = now() - TimeDelta::seconds(10);
        assert_eq!(
            named(zone::LocationReading {
                zones: Vec::new(),
                at
            }),
            Err(os_location::LocationFault::NoFix)
        );
        let fix = usable_fix(london(35.0, at), now()).expect("usable");
        let reading = named(zone::zone_for(fix)).expect("London has a zone");
        assert_eq!(reading.zones, ["Europe/London"]);
    }
}
