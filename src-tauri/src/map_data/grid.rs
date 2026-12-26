// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which squares of the map cover an area, and about how much they take up. Pure.
//!
//! An area is downloaded with every zoom from the whole world down, so that a map drawn from it alone has
//! something to show from far off too. The far zooms are a handful of squares.

use serde::{Deserialize, Serialize};

use super::source::Square;

/// How near a downloaded area goes: with buildings, or as far as the streets, a quarter of the squares.
pub const BUILDINGS: u32 = 14;
pub const STREETS: u32 = 13;
pub const DETAILS: [u32; 2] = [BUILDINGS, STREETS];

/// The most squares one area may have: what the site's terms allow of one download (19-12-2026).
pub const MOST_SQUARES: u64 = 3_000;

/// What a square takes up on average, packed, the closest zoom and the ones before it. From what whole cities
/// came to on 25-12-2026, and no less than the densest of them, Amsterdam with Haarlem: somebody who is told
/// 48 MB and gets 40 is better off than the other way round. Open country is far less, about 22 kB over a box
/// round the Netherlands, so a size made from these is "about".
const NEAREST_BYTES: u64 = 72_000;
const FARTHER_BYTES: u64 = 74_000;

/// How far north and south the map goes.
const MOST_NORTH: f64 = 85.051_128_779_806_6;

/// An area of the world: west, south, east, north, in degrees. `west` is the larger of the two where the
/// area crosses the 180th meridian. No `Debug`: it is where someone looked.
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "[f64; 4]", into = "[f64; 4]")]
pub struct Bounds([f64; 4]);

impl Bounds {
    pub fn new([west, south, east, north]: [f64; 4]) -> Option<Self> {
        let within = |v: f64, most: f64| (-most..=most).contains(&v);
        let real = within(west, 180.0)
            && within(east, 180.0)
            && within(south, 90.0)
            && within(north, 90.0)
            && west != east
            && south < north;
        real.then_some(Self([west, south, east, north]))
    }

    pub fn numbers(self) -> [f64; 4] {
        self.0
    }

    /// The first and last column of zoom `z`, and a second run of them where the area crosses the 180th
    /// meridian. The two never share a column.
    fn columns(self, z: u32) -> [Option<(u32, u32)>; 2] {
        let [west, _, east, _] = self.0;
        let across = |lon: f64| (lon + 180.0) / 360.0;
        let first = first_line(across(west), z);
        let last = last_line(across(east), z);
        if west < east {
            [Some((first, last.max(first))), None]
        } else if last >= first {
            [Some((0, (1 << z) - 1)), None]
        } else {
            [Some((0, last)), Some((first, (1 << z) - 1))]
        }
    }

    fn rows(self, z: u32) -> (u32, u32) {
        let [_, south, _, north] = self.0;
        let down = |lat: f64| {
            let sin = lat.clamp(-MOST_NORTH, MOST_NORTH).to_radians().sin();
            0.5 - ((1.0 + sin) / (1.0 - sin)).ln() / (4.0 * std::f64::consts::PI)
        };
        let first = first_line(down(north), z);
        (first, last_line(down(south), z).max(first))
    }

    fn count_at(self, z: u32) -> u64 {
        let (top, bottom) = self.rows(z);
        let wide: u64 = self
            .columns(z)
            .iter()
            .flatten()
            .map(|(a, b)| u64::from(b - a) + 1)
            .sum();
        wide * (u64::from(bottom - top) + 1)
    }

    /// How many squares cover it, from the whole world down to `max_zoom`.
    pub fn count(self, max_zoom: u32) -> u64 {
        (0..=max_zoom).map(|z| self.count_at(z)).sum()
    }

    /// About how much those take up, in bytes.
    pub fn about_bytes(self, max_zoom: u32) -> u64 {
        let nearest = if max_zoom == BUILDINGS {
            self.count_at(max_zoom)
        } else {
            0
        };
        nearest * NEAREST_BYTES + (self.count(max_zoom) - nearest) * FARTHER_BYTES
    }

    /// Whether `at` is one of the squares that cover it.
    pub fn has(self, at: Square) -> bool {
        let (z, x, y) = at.numbers();
        let (top, bottom) = self.rows(z);
        let runs = self.columns(z);
        (top..=bottom).contains(&y) && runs.iter().flatten().any(|(a, b)| (*a..=*b).contains(&x))
    }

    /// The squares that cover it, the far zooms first, so that what came of a download that stopped is a
    /// whole map from further away.
    pub fn squares(self, max_zoom: u32) -> impl Iterator<Item = Square> {
        (0..=max_zoom).flat_map(move |z| {
            let (top, bottom) = self.rows(z);
            (top..=bottom).flat_map(move |y| {
                self.columns(z)
                    .into_iter()
                    .flatten()
                    .flat_map(|(a, b)| a..=b)
                    .filter_map(move |x| Square::new(z, x, y))
            })
        })
    }
}

/// The line of squares that `share` of the way across the world falls in, at zoom `z`.
fn first_line(share: f64, z: u32) -> u32 {
    let lines = f64::from(1u32 << z);
    (share * lines).floor().clamp(0.0, lines - 1.0) as u32
}

/// The last line of squares that begins before `share`, so an area that ends on a line's edge doesn't
/// take the next one with it.
fn last_line(share: f64, z: u32) -> u32 {
    let lines = f64::from(1u32 << z);
    ((share * lines).ceil() - 1.0).clamp(0.0, lines - 1.0) as u32
}

impl TryFrom<[f64; 4]> for Bounds {
    type Error = &'static str;

    fn try_from(numbers: [f64; 4]) -> Result<Self, Self::Error> {
        Self::new(numbers).ok_or("not an area of the world")
    }
}

impl From<Bounds> for [f64; 4] {
    fn from(bounds: Bounds) -> Self {
        bounds.0
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    fn area(numbers: [f64; 4]) -> Bounds {
        Bounds::new(numbers).unwrap()
    }

    /// Boxes with the very numbers of squares the plan counted.
    const AMSTERDAM_AND_HAARLEM: [f64; 4] = [4.50, 52.25, 5.08, 52.46];
    const LONDON: [f64; 4] = [-0.54, 51.27, 0.26, 51.70];
    const NETHERLANDS: [f64; 4] = [3.31, 50.75, 7.23, 53.56];

    #[test]
    fn an_area_is_four_numbers_inside_the_world() {
        for good in [
            [-180.0, -90.0, 180.0, 90.0],
            [179.5, -17.0, -179.5, -16.0],
            LONDON,
        ] {
            assert!(Bounds::new(good).is_some(), "{good:?}");
        }
        for bad in [
            [0.0, 1.0, 1.0, 1.0],
            [0.0, 2.0, 1.0, 1.0],
            [1.0, 0.0, 1.0, 1.0],
            [-181.0, 0.0, 1.0, 1.0],
            [0.0, 0.0, 1.0, 90.1],
            [f64::NAN, 0.0, 1.0, 1.0],
            [0.0, 0.0, f64::INFINITY, 1.0],
        ] {
            assert!(Bounds::new(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn the_squares_of_a_place_are_the_ones_everybody_numbers_it_by() {
        // Charing Cross, whose square is 14/8186/5448.
        let here = area([-0.1277, 51.5071, -0.1275, 51.5073]);
        let nearest: Vec<_> = here
            .squares(14)
            .map(Square::numbers)
            .filter(|(z, ..)| *z == 14)
            .collect();
        assert_eq!(nearest, [(14, 8186, 5448)]);
        assert_eq!(here.count(14), 15, "one at each zoom");
        assert!(here.squares(14).map(Square::numbers).next() == Some((0, 0, 0)));
    }

    #[test]
    fn counted_listed_and_asked_about_are_one_and_the_same() {
        for numbers in [
            AMSTERDAM_AND_HAARLEM,
            LONDON,
            [179.5, -17.0, -179.5, -16.0],
            // So wide that the two sides meet at the far zooms.
            [10.0, -60.0, 9.0, -59.0],
            [-180.0, -90.0, 180.0, 90.0],
        ] {
            let area = area(numbers);
            for max_zoom in [0, 3, 8] {
                let listed: Vec<_> = area.squares(max_zoom).map(Square::numbers).collect();
                assert_eq!(listed.len() as u64, area.count(max_zoom), "{numbers:?}");
                let once: HashSet<_> = listed.iter().copied().collect();
                assert_eq!(once.len(), listed.len(), "none twice: {numbers:?}");
                for (z, x, y) in listed {
                    assert!(area.has(Square::new(z, x, y).unwrap()));
                }
            }
        }
        // And the ones beside it aren't in it.
        let london = area(LONDON);
        let (top, bottom) = london.rows(14);
        let [Some((first, last)), None] = london.columns(14) else {
            panic!("one run");
        };
        for (x, y) in [
            (first - 1, top),
            (last + 1, top),
            (first, top - 1),
            (first, bottom + 1),
        ] {
            assert!(!london.has(Square::new(14, x, y).unwrap()));
        }
    }

    #[test]
    fn an_area_over_the_180th_meridian_is_two_strips_and_not_the_way_round() {
        let fiji = area([179.5, -17.0, -179.5, -16.0]);
        assert_eq!(
            fiji.columns(14),
            [Some((0, 22)), Some((16_361, 16_383))],
            "half a degree on each side"
        );
        // The way round would be three quarters of a million at the nearest zoom.
        assert!(fiji.count(14) < 4_000);
    }

    #[test]
    fn an_area_that_ends_on_an_edge_doesnt_take_the_next_square_too() {
        // The north-western quarter of the world, whose edges are the equator and Greenwich.
        let quarter = area([-180.0, 0.0, 0.0, 90.0]);
        assert_eq!(quarter.count_at(1), 1);
        assert_eq!(quarter.count_at(2), 4);
        assert_eq!(area([-180.0, -90.0, 180.0, 90.0]).count_at(5), 1 << 10);
    }

    /// The sizes the plan measured (megabytes, to zoom 14 and to 13), against what PM says before a
    /// download: never less than it came to, and not much more. Cities are what one download is for; a box round
    /// a country comes out far too large, and is refused anyway.
    #[test]
    fn a_size_is_about_right_for_a_city_and_not_below_it() {
        let near = |numbers: [f64; 4], squares: u64, whole: f64, streets: f64| {
            let area = area(numbers);
            let off = |max_zoom, measured: f64| area.about_bytes(max_zoom) as f64 / 1e6 / measured;
            assert_eq!(area.count(14), squares);
            for off in [off(BUILDINGS, whole), off(STREETS, streets)] {
                assert!((1.0..1.25).contains(&off), "{numbers:?}: {off}");
            }
        };
        near(AMSTERDAM_AND_HAARLEM, 666, 48.0, 14.0);
        near(LONDON, 1_696, 100.0, 31.0);
        let country = area(NETHERLANDS);
        assert_eq!(country.count_at(14), 37_800);
        assert!(country.count(13) > MOST_SQUARES);
    }

    #[test]
    fn only_an_area_of_the_world_reads_back() {
        let text = serde_json::to_string(&area(LONDON)).unwrap();
        assert_eq!(text, "[-0.54,51.27,0.26,51.7]");
        assert!(serde_json::from_str::<Bounds>(&text).unwrap() == area(LONDON));
        for bad in ["[0,2,1,1]", "[0,0,1]", "[0,0,1,1,1]", "null"] {
            assert!(serde_json::from_str::<Bounds>(bad).is_err(), "{bad}");
        }
    }
}
