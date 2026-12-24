// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A usable fix to the time zone names around it, offline (spec 1.5 and 1.9), and the zone at a
//! pinned address ([`zone_at`]). The only file that names `tzf_rs`: swapping the boundary data or
//! the crate is a change here and nowhere else.
//!
//! The data is tzf-dist's lite build of timezone-boundary-builder (OpenStreetMap, ODbL-1.0), about
//! 4 MB embedded in the binary and accurate to roughly 100 m at a border. It covers the oceans too:
//! open sea answers with the nautical `Etc/GMT±N` zones, never with "no zone".

use std::collections::BTreeSet;
use std::sync::LazyLock;

use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Serialize, Serializer};
use tzf_rs::EmbeddedFinder;

use super::{Fix, UsableFix};

/// The low-memory finder: it queries the embedded bytes in place (about the data's own 4 MB plus a
/// small index) instead of expanding every polygon (tens of MB), at a few microseconds a lookup.
/// A read makes five. Built once, on the first lookup, and shared.
static FINDER: LazyLock<EmbeddedFinder> = LazyLock::new(EmbeddedFinder::new);

/// The Earth's mean radius in metres. A sphere is close enough for a circle of at most 25 km.
const EARTH_RADIUS_M: f64 = 6_371_008.8;

/// What one location read says, with the position gone: the zone names and when.
///
/// The IPC shape has no coordinate field on purpose (spec 4.3): a later change can't send the
/// position to the webview by adding a field to something that already crosses. A test pins it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct LocationReading {
    /// The distinct zone names at the fix and at the four compass points of its accuracy circle:
    /// the name at the fix itself first, then the others in alphabetical order. More than one name
    /// means the circle crosses a boundary; whether their clocks agree (Hong Kong and Shanghai do,
    /// London and Paris don't) is TypeScript's call (`zonesAgree`), not this module's. Open sea
    /// gives a nautical `Etc/GMT±N` name, but only when the fix itself is at sea (see
    /// [`zone_for`]). Empty only where the data has no zone at all, which no real position was
    /// found to hit: treat that as no reading.
    pub zones: Vec<String>,
    /// When the system measured the fix (its own timestamp), as RFC 3339 UTC text.
    #[serde(serialize_with = "rfc3339")]
    pub at: DateTime<Utc>,
}

fn rfc3339<S: Serializer>(at: &DateTime<Utc>, s: S) -> Result<S::Ok, S::Error> {
    s.serialize_str(&at.to_rfc3339_opts(SecondsFormat::Secs, true))
}

/// The zone names at a usable fix and at the north, east, south and west edges of its accuracy
/// circle. Takes the fix by value: its coordinates go no further than this function.
///
/// When the fix itself is on land (it has a name that isn't a nautical `Etc/` one), a nautical name
/// found only at an edge is dropped. A coarse fix on a coast reaches open sea: Brighton with a
/// 25 km circle touches the open Channel's `Etc/GMT`, which leaves London's clock every summer and
/// would turn an ordinary read into a border read. Nobody's laptop is in a nautical zone while the
/// middle of its circle is on land. A fix at sea keeps every name, nautical or not: on a ferry the
/// coast an edge reaches is real news.
pub(crate) fn zone_for(fix: UsableFix) -> LocationReading {
    let UsableFix(Fix {
        lat,
        lon,
        accuracy_m,
        at,
    }) = fix;
    let [centre, edges @ ..] = compass_points(lat, lon, accuracy_m);
    let names_at = |(lat, lon): (f64, f64)| -> Vec<String> {
        FINDER
            .get_tz_names(lon, lat)
            .into_iter()
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
            .collect()
    };
    let mut zones = names_at(centre);
    let on_land = zones.iter().any(|name| !is_nautical(name));
    let others: BTreeSet<String> = edges
        .into_iter()
        .flat_map(names_at)
        .filter(|name| !zones.contains(name))
        .filter(|name| !(on_land && is_nautical(name)))
        .collect();
    zones.extend(others);
    LocationReading { zones, at }
}

/// The zone on land at a pinned address, for the time difference in People. This is a place the
/// user picked, not where the computer is: the travel check's reads go through [`zone_for`] alone.
/// `None` for a point at sea (a coarse pin on a coast), which says nothing about anyone's clock.
pub(crate) fn zone_at(lat: f64, lon: f64) -> Option<&'static str> {
    FINDER
        .get_tz_names(lon, lat)
        .into_iter()
        .find(|name| !name.is_empty() && !is_nautical(name))
}

/// A nautical zone (`Etc/GMT±N`, `Etc/UTC`): the data's name for open sea, outside every country's
/// waters.
fn is_nautical(name: &str) -> bool {
    name.starts_with("Etc/")
}

/// The fix itself, then the points `radius_m` due north, east, south and west of it, as
/// `(lat, lon)` in degrees. Great-circle maths, so a circle reaching over a pole comes back down
/// the other side (its north point is on the opposite meridian) and one crossing the antimeridian
/// wraps to the other sign of longitude (the boundary data has nothing past ±180). Every point is
/// a real position: latitude within ±90, longitude within -180 to 180.
fn compass_points(lat: f64, lon: f64, radius_m: f64) -> [(f64, f64); 5] {
    let destination = |bearing_deg: f64| -> (f64, f64) {
        let (phi, lambda, theta) = (lat.to_radians(), lon.to_radians(), bearing_deg.to_radians());
        let delta = radius_m / EARTH_RADIUS_M;
        // Clamped: rounding can push the sine a hair past ±1 at the poles, and asin of that is NaN.
        let phi2 = (phi.sin() * delta.cos() + phi.cos() * delta.sin() * theta.cos())
            .clamp(-1.0, 1.0)
            .asin();
        let lambda2 = lambda
            + (theta.sin() * delta.sin() * phi.cos()).atan2(delta.cos() - phi.sin() * phi2.sin());
        (phi2.to_degrees(), wrap_longitude(lambda2.to_degrees()))
    };
    [
        (lat, lon),
        destination(0.0),
        destination(90.0),
        destination(180.0),
        destination(270.0),
    ]
}

/// A longitude in degrees brought back into -180 (inclusive) to 180 (exclusive).
fn wrap_longitude(lon: f64) -> f64 {
    (lon + 180.0).rem_euclid(360.0) - 180.0
}

#[cfg(test)]
mod tests {
    use super::super::usable_fix;
    use super::*;
    use chrono::TimeZone;

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 11, 29, 12, 0, 0).unwrap()
    }

    /// The zone names for a fix at `lat`, `lon` with `accuracy_m`, measured a minute ago.
    fn zones(lat: f64, lon: f64, accuracy_m: f64) -> Vec<String> {
        let fix = Fix::new(lat, lon, accuracy_m, now() - chrono::TimeDelta::minutes(1));
        zone_for(usable_fix(fix, now()).expect("a usable fix")).zones
    }

    /// A Wi-Fi-grade fix: the circle stays inside the place.
    const WIFI_M: f64 = 50.0;

    #[test]
    fn cities_resolve_to_their_own_zone() {
        // Trafalgar Square, London.
        assert_eq!(zones(51.5080, -0.1281, WIFI_M), ["Europe/London"]);
        // Hôtel de Ville, Paris.
        assert_eq!(zones(48.8566, 2.3522, WIFI_M), ["Europe/Paris"]);
        // Central, Hong Kong.
        assert_eq!(zones(22.2819, 114.1580, WIFI_M), ["Asia/Hong_Kong"]);
        // Kolkata (UTC+5:30, a half-hour offset), near Howrah Bridge.
        assert_eq!(zones(22.5726, 88.3639, WIFI_M), ["Asia/Kolkata"]);
    }

    #[test]
    fn either_side_of_the_channel_is_its_own_country() {
        // Calais town hall: France, though it is nearer London's representative point than Paris's
        // (why a nearest-city table is not enough, spec 1.5).
        assert_eq!(zones(50.9513, 1.8587, WIFI_M), ["Europe/Paris"]);
        // Dover, Market Square: England.
        assert_eq!(zones(51.1279, 1.3134, WIFI_M), ["Europe/London"]);
    }

    #[test]
    fn open_sea_answers_with_a_nautical_zone() {
        // The open North Atlantic, far from any coast. The data covers the oceans, so this is the
        // 45°W-band nautical zone (UTC-3), not "no zone", with a tight circle or a coarse one.
        assert_eq!(zones(30.0, -40.0, WIFI_M), ["Etc/GMT+3"]);
        assert_eq!(zones(30.0, -40.0, 25_000.0), ["Etc/GMT+3"]);
        // The central Pacific on the equator, 150°W (UTC-10).
        assert_eq!(zones(0.0, -150.0, WIFI_M), ["Etc/GMT+10"]);
    }

    #[test]
    fn a_circle_across_a_border_names_both_zones_with_the_fix_first() {
        // Badajoz, Spain, 15 km wide of the mark: its west edge is in Portugal, an hour behind.
        // The fix's own zone leads, though "Lisbon" sorts first.
        assert_eq!(
            zones(38.8794, -6.9707, 15_000.0),
            ["Europe/Madrid", "Europe/Lisbon"]
        );
        // Bongaon, India, 10 km wide: its east edge is in Bangladesh, half an hour ahead.
        assert_eq!(
            zones(23.0450, 88.8200, 10_000.0),
            ["Asia/Kolkata", "Asia/Dhaka"]
        );
        // Dover with a 25 km circle: the south edge is in French waters mid-Channel.
        assert_eq!(
            zones(51.1279, 1.3134, 25_000.0),
            ["Europe/London", "Europe/Paris"]
        );
        // The same Badajoz fix with a 5 km circle stays in Spain.
        assert_eq!(zones(38.8794, -6.9707, 5_000.0), ["Europe/Madrid"]);
    }

    #[test]
    fn a_fix_on_land_ignores_open_sea_at_the_edge_of_its_circle() {
        // Brighton seafront with a 25 km circle: the south edge is past the territorial waters, in
        // the open Channel (Etc/GMT, which leaves London's clock every summer). The fix is on
        // land, so the sea zone is dropped and the read stays London.
        let [_, _, _, south, _] = compass_points(50.8225, -0.1372, 25_000.0);
        assert_eq!(FINDER.get_tz_names(south.1, south.0), ["Etc/GMT"]);
        assert_eq!(zones(50.8225, -0.1372, 25_000.0), ["Europe/London"]);
        assert_eq!(zones(50.8225, -0.1372, WIFI_M), ["Europe/London"]);
    }

    #[test]
    fn a_fix_at_sea_keeps_every_name() {
        // Mid-Channel, about 30 km off Brighton (a ferry, say), with a 25 km circle: the fix is in
        // open sea and its north edge reaches English waters. Both names stay.
        assert_eq!(zones(50.55, -0.14, 25_000.0), ["Etc/GMT", "Europe/London"]);
        // Mid-Atlantic just west of 37.5°W, where two nautical bands meet: the east edge is in the
        // next band, and a fix at sea keeps that nautical name too.
        assert_eq!(zones(30.0, -37.6, 25_000.0), ["Etc/GMT+3", "Etc/GMT+2"]);
    }

    #[test]
    fn a_circle_over_the_antimeridian_wraps_to_the_other_side() {
        // Taveuni, Fiji, which the 180° meridian crosses. The east edge of a 25 km circle wraps
        // to about 179.77°W, and that point is itself looked up and is still Fiji.
        let [_, _, east, _, west] = compass_points(-16.8, 179.99, 25_000.0);
        assert!((east.1 - -179.7751).abs() < 0.001, "{east:?}");
        assert!((west.1 - 179.7551).abs() < 0.001, "{west:?}");
        assert_eq!(FINDER.get_tz_names(east.1, east.0), ["Pacific/Fiji"]);
        assert_eq!(zones(-16.8, 179.99, 25_000.0), ["Pacific/Fiji"]);
        // Why the wrap matters: the crate checks its range and finds nothing past 180°, so the
        // same point left unwrapped (180.23°E) would silently drop out of the read.
        assert!(FINDER.get_tz_names(180.2251, -16.8).is_empty());
    }

    #[test]
    fn a_circle_over_a_pole_comes_down_the_other_side() {
        // 89.9°N on the 30°E meridian: 25 km north goes over the pole and lands on 150°W.
        let [centre, north, east, south, west] = compass_points(89.9, 30.0, 25_000.0);
        assert_eq!(centre, (89.9, 30.0));
        assert!((north.0 - 89.8752).abs() < 0.001, "{north:?}");
        assert!((north.1 - -150.0).abs() < 1e-9, "{north:?}");
        assert!((south.0 - 89.6752).abs() < 0.001, "{south:?}");
        for (lat, lon) in [north, east, south, west] {
            assert!((-90.0..=90.0).contains(&lat) && (-180.0..180.0).contains(&lon));
        }
        // The Arctic Ocean is nautical zones: the circle spans several meridian bands, the fix's
        // own (30°E, UTC+2) first.
        assert_eq!(
            zones(89.9, 30.0, 25_000.0),
            ["Etc/GMT-2", "Etc/GMT+10", "Etc/GMT+2", "Etc/GMT-6"]
        );
        // Exactly on the South Pole every direction is north; each point is still a real one.
        for (lat, lon) in compass_points(-90.0, 0.0, 25_000.0) {
            assert!(lat.is_finite() && lon.is_finite() && (-90.0..=-89.0).contains(&lat));
        }
        // Amundsen-Scott station keeps New Zealand time.
        assert_eq!(zones(-90.0, 0.0, 25_000.0), ["Antarctica/McMurdo"]);
    }

    #[test]
    fn a_pinned_address_names_its_zone_and_the_sea_names_none() {
        // London, New York, and the half-hour and 45-minute clocks of Kolkata and Kathmandu.
        assert_eq!(zone_at(51.5034, -0.1276), Some("Europe/London"));
        assert_eq!(zone_at(40.7484, -73.9857), Some("America/New_York"));
        assert_eq!(zone_at(22.5726, 88.3639), Some("Asia/Kolkata"));
        assert_eq!(zone_at(27.7172, 85.3240), Some("Asia/Kathmandu"));
        // A country with several zones: the pin settles which.
        assert_eq!(zone_at(34.0537, -118.2428), Some("America/Los_Angeles"));
        assert_eq!(zone_at(30.0, -40.0), None);
    }

    #[test]
    fn longitudes_wrap_into_range() {
        assert_eq!(wrap_longitude(0.0), 0.0);
        assert_eq!(wrap_longitude(179.5), 179.5);
        assert_eq!(wrap_longitude(180.0), -180.0);
        assert!((wrap_longitude(180.25) - -179.75).abs() < 1e-9);
        assert!((wrap_longitude(-180.25) - 179.75).abs() < 1e-9);
        assert!((wrap_longitude(540.0) - -180.0).abs() < 1e-9);
    }

    #[test]
    fn the_reading_carries_names_and_a_time_and_no_position() {
        let fix = Fix::new(
            51.5080,
            -0.1281,
            WIFI_M,
            now() - chrono::TimeDelta::seconds(90),
        );
        let reading = zone_for(usable_fix(fix, now()).expect("usable"));
        let shape = serde_json::to_value(&reading).expect("serializes");
        assert_eq!(
            shape,
            serde_json::json!({
                "zones": ["Europe/London"],
                "at": "2026-11-29T11:58:30Z",
            })
        );
        // Exactly these two keys: a coordinate field added later fails here.
        let mut keys: Vec<&String> = shape.as_object().expect("an object").keys().collect();
        keys.sort();
        assert_eq!(keys, ["at", "zones"]);
        let text = serde_json::to_string(&reading).expect("serializes");
        assert!(!text.contains("51.5") && !text.contains("0.128"), "{text}");
    }
}
