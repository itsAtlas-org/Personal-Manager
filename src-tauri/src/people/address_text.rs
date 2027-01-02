// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What an address written as one text says of where it is, to look up in the map's lists on this computer. For
//! an address on a record ([`super::for_mods`]), and for one the person types for a place of their own
//! (`your_places`). It reads the text it is given and nobody's record.

use super::address_format::{by_code, Number, Shape};
use super::zone_hint::lines_of;
use crate::map_data::address::{nation, Habits, Side, Wanted};

/// Of an address that is one text.
pub fn wanted(text: &str) -> Wanted {
    wanted_in(lines_of(text).0, text)
}

/// The same, where the country is known from something else.
pub(super) fn wanted_in(country: &'static str, text: &str) -> Wanted {
    let (_, mut lines) = lines_of(text);
    let part_of_uk = lines.pop_if(|line| nation(line).is_some());
    let mut wanted = Wanted::of_lines(country, habits_of(country), &lines);
    wanted.within.extend(part_of_uk.map(str::to_owned));
    wanted
}

/// Where a country writes the numbers of an address, by the table of how each writes one.
fn habits_of(country: &str) -> Habits {
    let row = by_code(country);
    Habits {
        postcode: match row.map(|row| row.shape) {
            Some(Shape::PostcodeCity) => Side::Before,
            Some(Shape::CityPostcode | Shape::CityRegionPostcode | Shape::PostcodeOwnLine) => {
                Side::After
            }
            Some(Shape::LargestFirst) | None => Side::Either,
        },
        house: match row.map(|row| row.number) {
            Some(Number::Before | Number::BeforeComma) => Side::Before,
            Some(Number::After | Number::AfterComma) => Side::After,
            None => Side::Either,
        },
    }
}
