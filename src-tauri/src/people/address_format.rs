// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How each country writes an address: the one table behind [`super::vcard::address_value`], the
//! composer every path calls (the editor's save, Google's and iCloud's mapping, the vCard importer,
//! the merge's part copy and `search_places`), so the text PM writes and the text a sync would
//! compose from the same parts never disagree.
//!
//! **Source.** The rows are generated, once, from OpenCage's address-formatting templates
//! (`conf/countries/worldwide.yaml`, with the country names of `conf/country_codes.yaml`):
//! github.com/OpenCageData/address-formatting, commit 4388c4f2d9f2968fa7ea4ad34b9ee9dc20827524
//! (14-12-2026), MIT licence, Copyright (c) 2020 Opencage GmbH. Each country's template was reduced to
//! the few shapes PM's seven parts need: which side of the street name the house number goes (and
//! whether a comma separates them), whether the region is written, and the shape of the town line.
//! A language variant of a template (`JP_en`, `CN_en`) wins over the local-script one, because the
//! text PM writes is English; a territory that uses another country's template (`use_country`) takes
//! that country's shape. The generator is not shipped; its work is the table below, and the MIT
//! notice is carried in the third-party NOTICE (`scripts/generate-npm-notice.mjs`).
//!
//! **A country the table doesn't know** (no `country` part, or a name it can't read) composes exactly
//! as it always has ([`super::vcard::address_value`]'s old order), so an address with no country, and
//! a fixture with a made-up one, are unchanged.
//!
//! Pure: no database, no network.

use std::collections::HashMap;
use std::sync::LazyLock;

use serde::Serialize;
use serde_json::{Map, Value};

use super::fold::fold_key;
use super::place::PlaceDraft;
// The generated rows name these bare.
use Number::{After, AfterComma, Before, BeforeComma};
use Shape::{CityPostcode, CityRegionPostcode, LargestFirst, PostcodeCity, PostcodeOwnLine};

/// Where the house number goes, with the street, in a street part PM writes from a pick.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Number {
    /// "10 Downing Street".
    Before,
    /// "12, Rue Example".
    BeforeComma,
    /// "Unter den Linden 77".
    After,
    /// "Calle Example, 5".
    AfterComma,
}

/// The shape of the lines between the street and the country.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Shape {
    /// "10117 Berlin".
    PostcodeCity,
    /// "Town 1234", or "Town, Region 1234" where the region is written ("Springfield, Illinois 62701").
    CityPostcode,
    /// "Sydney NSW 2000": the region between town and postcode, no comma.
    CityRegionPostcode,
    /// The town on one line and the postcode on the next ("Westminster", "London", "SW1A 2AA" in the
    /// UK).
    PostcodeOwnLine,
    /// The largest part first: the country, the region, "postcode town", then the street.
    LargestFirst,
}

/// One country.
#[derive(Debug)]
pub(crate) struct Row {
    /// ISO 3166-1 alpha-2.
    pub code: &'static str,
    /// The English name PM writes in the `country` part.
    pub name: &'static str,
    /// Other ways to write it that read back as this country.
    pub aliases: &'static [&'static str],
    pub number: Number,
    /// Whether the region is part of the written address (the US writes its state, the UK doesn't when
    /// there is a town or a postcode).
    pub region: bool,
    pub shape: Shape,
}

const fn row(
    code: &'static str,
    name: &'static str,
    aliases: &'static [&'static str],
    number: Number,
    region: bool,
    shape: Shape,
) -> Row {
    Row {
        code,
        name,
        aliases,
        number,
        region,
        shape,
    }
}

/// The row for a country as a person or a service wrote it: its English name, an alias, or its ISO
/// code when that is typed as capitals ("DE"). Accent, case and spacing don't matter for a name. A
/// word that is not a country returns `None`.
pub(crate) fn by_name(country: &str) -> Option<&'static Row> {
    let typed = country.trim();
    if typed.is_empty() {
        return None;
    }
    // A bare two-letter code only counts as capitals, so "in" or "it" in a free-text country
    // part is never taken for India or Italy.
    if typed.len() == 2 && typed.bytes().all(|b| b.is_ascii_uppercase()) {
        if let Some(found) = by_code(typed) {
            return Some(found);
        }
    }
    BY_KEY.get(&fold_key(typed)).copied()
}

/// The table by folded name and alias, the first row winning. Built once: the People list asks for
/// every person with an address, and folding the whole table each time took most of a second.
static BY_KEY: LazyLock<HashMap<String, &'static Row>> = LazyLock::new(|| {
    let mut map = HashMap::new();
    for row in TABLE {
        for name in std::iter::once(&row.name).chain(row.aliases) {
            map.entry(fold_key(name)).or_insert(row);
        }
    }
    map
});

/// The row for an ISO code (case does not matter).
pub(crate) fn by_code(code: &str) -> Option<&'static Row> {
    let code = code.trim();
    TABLE.iter().find(|r| r.code.eq_ignore_ascii_case(code))
}

/// The street part for a house number and a street name, in the country's order.
pub(crate) fn street_line(row: &Row, street: &str, number: &str) -> String {
    let (street, number) = (street.trim(), number.trim());
    if number.is_empty() {
        return street.to_string();
    }
    if street.is_empty() {
        // A building placed by its locality has a number and no street: keep the number.
        return number.to_string();
    }
    match row.number {
        Number::Before => format!("{number} {street}"),
        Number::BeforeComma => format!("{number}, {street}"),
        Number::After => format!("{street} {number}"),
        Number::AfterComma => format!("{street}, {number}"),
    }
}

fn join(sep: &str, items: &[&str]) -> String {
    items
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(sep)
}

/// The address as the country writes it, one part per line: the street, the flat and the PO box,
/// the town line or lines, then the country. Never drops a part but the region of a country that
/// doesn't write one (the part itself is kept; only the text leaves it out), and that only where a
/// town or a postcode says where it is: "Scotland, United Kingdom" is never just the country.
pub(crate) fn compose(row: &Row, parts: &Map<String, Value>) -> String {
    let get = |k: &str| {
        parts
            .get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
    };
    let (street, extended, po_box) = (get("street"), get("extended"), get("po_box"));
    let (city, postcode, country) = (get("city"), get("postal_code"), get("country"));
    let region = if row.region || (city.is_empty() && postcode.is_empty()) {
        get("region")
    } else {
        ""
    };
    let mut lines: Vec<String> = Vec::new();
    match row.shape {
        Shape::LargestFirst => {
            lines.extend([
                country.to_string(),
                region.to_string(),
                join(" ", &[postcode, city]),
                street.to_string(),
                extended.to_string(),
                po_box.to_string(),
            ]);
        }
        shape => {
            lines.extend([street.to_string(), extended.to_string(), po_box.to_string()]);
            match shape {
                Shape::PostcodeCity => {
                    let head = join(" ", &[postcode, city]);
                    lines.push(join(", ", &[head.as_str(), region]));
                }
                Shape::CityPostcode => {
                    let head = join(", ", &[city, region]);
                    lines.push(join(" ", &[head.as_str(), postcode]));
                }
                Shape::CityRegionPostcode => lines.push(join(" ", &[city, region, postcode])),
                Shape::PostcodeOwnLine => {
                    lines.push(join(", ", &[city, region]));
                    lines.push(postcode.to_string());
                }
                Shape::LargestFirst => {}
            }
            lines.push(country.to_string());
        }
    }
    lines
        .into_iter()
        .filter(|l| !l.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// The parts a picked place fills: the street (with its house number, in the country's order), the
/// town from the first of city, locality and district, the region from the state, the postcode, and
/// the country as the table's English name for the place's country code. No `extended` and no
/// `po_box`: the caller keeps the flat it has and the PO box goes.
pub(crate) fn pick_parts(place: &crate::places::Place) -> Map<String, Value> {
    let row = by_code(&place.countrycode);
    let first = |options: &[&str]| -> String {
        options
            .iter()
            .map(|s| s.trim())
            .find(|s| !s.is_empty())
            .unwrap_or("")
            .to_string()
    };
    let kind = place.kind.as_str();
    // A street result is named by its street; a town result by its own name.
    let street_name = if kind == "street" && place.street.trim().is_empty() {
        place.name.as_str()
    } else {
        place.street.as_str()
    };
    let street = match row {
        Some(r) => street_line(r, street_name, &place.housenumber),
        None => street_line(&FALLBACK_ORDER, street_name, &place.housenumber),
    };
    let named_town = matches!(kind, "city" | "district" | "locality");
    let city = first(&[
        &place.city,
        &place.locality,
        &place.district,
        if named_town { &place.name } else { "" },
    ]);
    let region = if matches!(kind, "state" | "county") {
        first(&[&place.name, &place.state])
    } else {
        first(&[&place.state])
    };
    let country = match row {
        Some(r) => r.name.to_string(),
        None => place.country.trim().to_string(),
    };
    let mut parts = Map::new();
    for (key, value) in [
        ("street", street),
        ("city", city),
        ("region", region),
        ("postal_code", place.postcode.trim().to_string()),
        ("country", country),
    ] {
        if !value.is_empty() {
            parts.insert(key.to_string(), Value::String(value));
        }
    }
    parts
}

/// One line of Find's dropdown, with what choosing it fills: the address's parts and the text the one
/// composer makes of them, and the pin that goes with it. The page keeps the flat it already has
/// (`extended`) and asks for the text again when there is one (`compose_address`).
#[derive(Serialize)]
pub struct PlaceMatch {
    pub title: String,
    pub subtitle: String,
    pub parts: Map<String, Value>,
    pub text: String,
    pub pin: PlaceDraft,
}

/// A match as the dropdown shows it and a pick fills it.
pub(crate) fn match_of(place: &crate::places::Place) -> PlaceMatch {
    let parts = pick_parts(place);
    let street = match by_code(&place.countrycode) {
        Some(r) => street_line(r, &place.street, &place.housenumber),
        None => street_line(&FALLBACK_ORDER, &place.street, &place.housenumber),
    };
    let title = crate::places::title_of(place, &street);
    PlaceMatch {
        subtitle: crate::places::subtitle_of(place, &title),
        title,
        text: super::vcard::address_value(&parts),
        parts,
        pin: PlaceDraft {
            lat: place.lat,
            lon: place.lon,
            precision: crate::places::precision_of(place).to_string(),
            country_code: place.countrycode.clone(),
        },
    }
}

/// The order for a country the table doesn't have.
const FALLBACK_ORDER: Row = row("", "", &[], Number::Before, false, Shape::CityPostcode);

// BEGIN GENERATED TABLE (OpenCage address-formatting 4388c4f2, see the header)
#[rustfmt::skip]
pub(super) const TABLE: &[Row] = &[
    row("AD", "Andorra", &[], Before, false, PostcodeCity),
    row("AE", "United Arab Emirates", &["UAE", "U.A.E."], Before, true, CityPostcode),
    row("AF", "Afghanistan", &[], After, false, CityPostcode),
    row("AG", "Antigua and Barbuda", &[], Before, false, CityPostcode),
    row("AI", "Anguilla", &[], After, false, PostcodeOwnLine),
    row("AL", "Albania", &[], After, false, PostcodeCity),
    row("AM", "Armenia", &[], Before, true, PostcodeCity),
    row("AO", "Angola", &[], After, false, CityPostcode),
    row("AQ", "Antarctica", &[], After, false, CityPostcode),
    row("AR", "Argentina", &[], After, false, PostcodeCity),
    row("AS", "American Samoa", &[], Before, true, CityPostcode),
    row("AT", "Austria", &["Osterreich"], After, false, PostcodeCity),
    row("AU", "Australia", &[], Before, true, CityRegionPostcode),
    row("AW", "Aruba", &[], After, false, CityPostcode),
    row("AX", "Åland Islands", &[], After, false, PostcodeCity),
    row("AZ", "Azerbaijan", &[], Before, false, PostcodeCity),
    row("BA", "Bosnia and Herzegovina", &[], After, false, PostcodeCity),
    row("BB", "Barbados", &[], Before, false, CityPostcode),
    row("BD", "Bangladesh", &[], Before, false, CityPostcode),
    row("BE", "Belgium", &[], After, false, PostcodeCity),
    row("BF", "Burkina Faso", &[], Before, true, CityPostcode),
    row("BG", "Bulgaria", &[], After, false, CityPostcode),
    row("BH", "Bahrain", &[], Before, false, CityPostcode),
    row("BI", "Burundi", &[], After, false, CityPostcode),
    row("BJ", "Benin", &[], BeforeComma, false, CityPostcode),
    row("BL", "Saint Barthélemy", &[], Before, false, PostcodeCity),
    row("BM", "Bermuda", &[], Before, false, CityPostcode),
    row("BN", "Brunei", &[], BeforeComma, false, PostcodeOwnLine),
    row("BO", "Bolivia", &["Plurinational State of Bolivia"], After, false, CityPostcode),
    row("BQ", "Caribbean Netherlands", &[], After, false, PostcodeCity),
    row("BR", "Brazil", &["Brasil"], AfterComma, true, PostcodeOwnLine),
    row("BS", "The Bahamas", &["Bahamas"], After, false, CityPostcode),
    row("BT", "Bhutan", &[], AfterComma, false, CityPostcode),
    row("BV", "Bouvet Island", &[], After, false, PostcodeCity),
    row("BW", "Botswana", &[], After, false, CityPostcode),
    row("BY", "Belarus", &[], AfterComma, true, LargestFirst),
    row("BZ", "Belize", &[], Before, false, CityPostcode),
    row("CA", "Canada", &[], Before, true, CityPostcode),
    row("CC", "Cocos (Keeling) Islands", &[], Before, true, CityRegionPostcode),
    row("CD", "Democratic Republic of the Congo", &["DR Congo", "DRC"], BeforeComma, false, CityPostcode),
    row("CF", "Central African Republic", &[], After, false, CityPostcode),
    row("CG", "Republic of the Congo", &["Congo-Brazzaville"], BeforeComma, false, CityPostcode),
    row("CH", "Switzerland", &["Schweiz", "Suisse", "Svizzera"], After, false, PostcodeCity),
    row("CI", "Côte d'Ivoire", &["Ivory Coast"], Before, false, CityPostcode),
    row("CK", "Cook Islands", &[], Before, false, CityPostcode),
    row("CL", "Chile", &[], After, false, PostcodeCity),
    row("CM", "Cameroon", &[], After, false, CityPostcode),
    row("CN", "China", &["People's Republic of China", "PRC"], Before, true, PostcodeOwnLine),
    row("CO", "Colombia", &[], After, true, PostcodeCity),
    row("CR", "Costa Rica", &[], After, true, PostcodeOwnLine),
    row("CU", "Cuba", &[], After, false, CityPostcode),
    row("CV", "Cabo Verde", &["Cape Verde"], After, false, PostcodeCity),
    row("CW", "Curaçao", &[], After, false, CityPostcode),
    row("CX", "Christmas Island", &[], Before, true, CityRegionPostcode),
    row("CY", "Cyprus", &[], After, false, PostcodeCity),
    row("CZ", "Czech Republic", &["Czechia"], After, false, PostcodeCity),
    row("DE", "Germany", &["Deutschland"], After, false, PostcodeCity),
    row("DJ", "Djibouti", &[], Before, false, CityPostcode),
    row("DK", "Denmark", &[], After, false, PostcodeCity),
    row("DM", "Dominica", &[], Before, false, CityPostcode),
    row("DO", "Dominican Republic", &[], After, true, PostcodeOwnLine),
    row("DZ", "Algeria", &[], Before, false, PostcodeCity),
    row("EC", "Ecuador", &[], After, false, PostcodeCity),
    row("EE", "Estonia", &[], After, false, PostcodeCity),
    row("EG", "Egypt", &[], Before, false, PostcodeOwnLine),
    row("EH", "Western Sahara", &[], After, false, CityPostcode),
    row("ER", "Eritrea", &[], After, false, CityPostcode),
    row("ES", "Spain", &["Espana"], AfterComma, false, PostcodeCity),
    row("ET", "Ethiopia", &[], After, false, PostcodeCity),
    row("FI", "Finland", &[], After, false, PostcodeCity),
    row("FJ", "Fiji", &[], Before, false, CityPostcode),
    row("FK", "Falkland Islands", &[], Before, false, PostcodeOwnLine),
    row("FM", "Federated States of Micronesia", &["Micronesia"], Before, true, CityPostcode),
    row("FO", "Faroe Islands", &[], After, false, PostcodeCity),
    row("FR", "France", &[], Before, false, PostcodeCity),
    row("GA", "Gabon", &[], Before, false, CityPostcode),
    row("GB", "United Kingdom", &["UK", "U.K.", "Great Britain", "Britain", "England", "Scotland", "Wales", "Northern Ireland"], Before, false, PostcodeOwnLine),
    row("GD", "Grenada", &[], After, false, CityPostcode),
    row("GE", "Georgia", &[], After, false, PostcodeCity),
    row("GF", "French Guiana", &[], Before, false, PostcodeCity),
    row("GG", "Guernsey", &[], Before, false, PostcodeOwnLine),
    row("GH", "Ghana", &[], Before, false, CityPostcode),
    row("GI", "Gibraltar", &[], Before, false, CityPostcode),
    row("GL", "Greenland", &[], After, false, PostcodeCity),
    row("GM", "The Gambia", &["Gambia"], Before, false, CityPostcode),
    row("GN", "Guinea", &[], Before, true, PostcodeCity),
    row("GP", "Guadeloupe", &[], Before, false, PostcodeCity),
    row("GQ", "Equatorial Guinea", &[], After, false, CityPostcode),
    row("GR", "Greece", &[], After, false, PostcodeCity),
    row("GS", "South Georgia and the South Sandwich Islands", &[], Before, false, PostcodeOwnLine),
    row("GT", "Guatemala", &[], After, false, PostcodeCity),
    row("GU", "Guam", &[], Before, true, CityPostcode),
    row("GW", "Guinea-Bissau", &[], After, false, PostcodeCity),
    row("GY", "Guyana", &[], Before, false, CityPostcode),
    row("HK", "Hong Kong", &[], Before, true, CityPostcode),
    row("HM", "Heard Island and McDonald Islands", &[], Before, true, CityRegionPostcode),
    row("HN", "Honduras", &[], After, false, PostcodeCity),
    row("HR", "Croatia", &[], After, false, PostcodeCity),
    row("HT", "Haiti", &[], After, false, PostcodeCity),
    row("HU", "Hungary", &[], After, false, PostcodeCity),
    row("ID", "Indonesia", &[], After, true, CityPostcode),
    row("IE", "Ireland", &["Republic of Ireland", "Eire"], Before, false, PostcodeOwnLine),
    row("IL", "Israel", &[], After, false, PostcodeCity),
    row("IM", "Isle of Man", &[], Before, false, PostcodeOwnLine),
    row("IN", "India", &[], BeforeComma, true, CityPostcode),
    row("IO", "British Indian Ocean Territory", &[], Before, false, PostcodeOwnLine),
    row("IQ", "Iraq", &[], Before, false, PostcodeOwnLine),
    row("IR", "Iran", &["Islamic Republic of Iran"], After, true, PostcodeOwnLine),
    row("IS", "Iceland", &[], After, false, PostcodeCity),
    row("IT", "Italy", &["Italia"], After, false, PostcodeCity),
    row("JE", "Jersey", &[], Before, false, PostcodeOwnLine),
    row("JM", "Jamaica", &[], Before, false, CityPostcode),
    row("JO", "Jordan", &[], After, false, PostcodeCity),
    row("JP", "Japan", &[], Before, true, CityPostcode),
    row("KE", "Kenya", &[], Before, false, PostcodeOwnLine),
    row("KG", "Kyrgyzstan", &[], AfterComma, true, LargestFirst),
    row("KH", "Cambodia", &[], Before, false, CityPostcode),
    row("KI", "Kiribati", &[], After, false, CityPostcode),
    row("KM", "Comoros", &[], After, false, CityPostcode),
    row("KN", "Saint Kitts and Nevis", &[], Before, true, CityPostcode),
    row("KP", "North Korea", &["DPRK"], After, false, CityPostcode),
    row("KR", "South Korea", &["Korea", "Republic of Korea"], Before, true, CityPostcode),
    row("KW", "Kuwait", &[], After, false, PostcodeCity),
    row("KY", "Cayman Islands", &[], Before, false, CityPostcode),
    row("KZ", "Kazakhstan", &[], AfterComma, true, LargestFirst),
    row("LA", "Laos", &["Lao PDR"], BeforeComma, false, PostcodeCity),
    row("LB", "Lebanon", &[], Before, false, CityPostcode),
    row("LC", "Saint Lucia", &[], After, false, CityPostcode),
    row("LI", "Liechtenstein", &[], After, false, PostcodeCity),
    row("LK", "Sri Lanka", &[], Before, false, CityPostcode),
    row("LR", "Liberia", &[], After, false, PostcodeCity),
    row("LS", "Lesotho", &[], Before, false, CityPostcode),
    row("LT", "Lithuania", &[], After, false, PostcodeCity),
    row("LU", "Luxembourg", &[], Before, false, PostcodeCity),
    row("LV", "Latvia", &[], After, false, CityPostcode),
    row("LY", "Libya", &[], After, false, CityPostcode),
    row("MA", "Morocco", &[], Before, false, PostcodeCity),
    row("MC", "Monaco", &[], Before, false, PostcodeCity),
    row("MD", "Moldova", &["Republic of Moldova"], AfterComma, false, PostcodeCity),
    row("ME", "Montenegro", &[], After, false, PostcodeCity),
    row("MF", "Collectivity of Saint Martin", &["Saint Martin"], Before, false, PostcodeCity),
    row("MG", "Madagascar", &[], Before, false, PostcodeCity),
    row("MH", "Marshall Islands", &[], Before, true, CityPostcode),
    row("MK", "North Macedonia", &["Macedonia", "Republic of North Macedonia"], After, false, PostcodeCity),
    row("ML", "Mali", &[], After, false, CityPostcode),
    row("MM", "Myanmar", &["Burma"], Before, false, CityPostcode),
    row("MN", "Mongolia", &[], After, false, PostcodeCity),
    row("MO", "Macau", &[], After, false, CityPostcode),
    row("MP", "Northern Mariana Islands", &[], Before, true, CityPostcode),
    row("MQ", "Martinique", &[], Before, false, PostcodeCity),
    row("MR", "Mauritania", &[], BeforeComma, false, CityPostcode),
    row("MS", "Montserrat", &[], Before, false, CityPostcode),
    row("MT", "Malta", &[], Before, false, PostcodeOwnLine),
    row("MU", "Mauritius", &[], BeforeComma, false, CityPostcode),
    row("MV", "Maldives", &[], Before, false, CityPostcode),
    row("MW", "Malawi", &[], Before, false, CityPostcode),
    row("MX", "Mexico", &[], After, true, PostcodeCity),
    row("MY", "Malaysia", &[], Before, true, PostcodeCity),
    row("MZ", "Mozambique", &[], AfterComma, false, PostcodeCity),
    row("NA", "Namibia", &[], Before, false, CityPostcode),
    row("NC", "New Caledonia", &[], Before, false, PostcodeCity),
    row("NE", "Niger", &[], Before, false, CityPostcode),
    row("NF", "Norfolk Island", &[], Before, true, CityRegionPostcode),
    row("NG", "Nigeria", &[], Before, true, CityPostcode),
    row("NI", "Nicaragua", &[], After, false, CityPostcode),
    row("NL", "Netherlands", &["The Netherlands", "Holland", "Nederland"], After, false, PostcodeCity),
    row("NO", "Norway", &[], After, false, PostcodeCity),
    row("NP", "Nepal", &[], After, false, CityPostcode),
    row("NR", "Nauru", &[], Before, false, CityPostcode),
    row("NU", "Niue", &[], Before, false, CityPostcode),
    row("NZ", "New Zealand", &[], Before, false, CityPostcode),
    row("OM", "Oman", &[], Before, true, PostcodeCity),
    row("PA", "Panama", &[], After, true, PostcodeCity),
    row("PE", "Peru", &[], After, false, CityPostcode),
    row("PF", "French Polynesia", &[], Before, false, PostcodeCity),
    row("PG", "Papua New Guinea", &[], Before, true, CityPostcode),
    row("PH", "Philippines", &[], BeforeComma, false, PostcodeCity),
    row("PK", "Pakistan", &[], Before, false, CityPostcode),
    row("PL", "Poland", &[], After, false, PostcodeCity),
    row("PM", "Saint Pierre and Miquelon", &[], Before, false, PostcodeCity),
    row("PN", "Pitcairn Islands", &[], After, false, CityPostcode),
    row("PR", "Puerto Rico", &[], Before, true, CityPostcode),
    row("PS", "State of Palestine", &["Palestine", "Palestinian Territories"], After, false, PostcodeCity),
    row("PT", "Portugal", &[], After, false, PostcodeCity),
    row("PW", "Palau", &[], After, false, PostcodeCity),
    row("PY", "Paraguay", &[], After, false, PostcodeCity),
    row("QA", "Qatar", &[], After, false, CityPostcode),
    row("RE", "Réunion", &[], Before, false, PostcodeCity),
    row("RO", "Romania", &[], After, false, PostcodeCity),
    row("RS", "Serbia", &[], After, false, PostcodeCity),
    row("RU", "Russia", &["Russian Federation"], AfterComma, true, PostcodeOwnLine),
    row("RW", "Rwanda", &[], Before, false, CityPostcode),
    row("SA", "Saudi Arabia", &[], BeforeComma, false, CityPostcode),
    row("SB", "Solomon Islands", &[], After, false, CityPostcode),
    row("SC", "Seychelles", &[], Before, false, CityPostcode),
    row("SD", "Sudan", &[], After, false, PostcodeCity),
    row("SE", "Sweden", &[], After, false, PostcodeCity),
    row("SG", "Singapore", &[], BeforeComma, false, CityPostcode),
    row("SH", "Saint Helena, Ascension and Tristan da Cunha", &[], Before, false, PostcodeOwnLine),
    row("SI", "Slovenia", &[], After, false, PostcodeCity),
    row("SJ", "Svalbard and Jan Mayen", &[], After, false, PostcodeCity),
    row("SK", "Slovakia", &[], After, false, PostcodeCity),
    row("SL", "Sierra Leone", &[], Before, false, CityPostcode),
    row("SM", "San Marino", &[], After, false, PostcodeCity),
    row("SN", "Senegal", &[], Before, false, PostcodeCity),
    row("SO", "Somalia", &[], After, false, CityPostcode),
    row("SR", "Suriname", &[], After, false, CityPostcode),
    row("SS", "South Sudan", &[], After, false, CityPostcode),
    row("ST", "São Tomé and Príncipe", &[], After, false, CityPostcode),
    row("SV", "El Salvador", &[], After, true, PostcodeCity),
    row("SX", "Sint Maarten", &[], After, false, CityPostcode),
    row("SY", "Syria", &["Syrian Arab Republic"], AfterComma, false, PostcodeCity),
    row("SZ", "Eswatini", &["Swaziland"], After, false, PostcodeOwnLine),
    row("TC", "Turks and Caicos Islands", &[], Before, false, PostcodeOwnLine),
    row("TD", "Chad", &[], After, false, CityPostcode),
    row("TF", "French Southern and Antarctic Lands", &[], Before, false, PostcodeCity),
    row("TG", "Togo", &[], BeforeComma, false, CityPostcode),
    row("TH", "Thailand", &[], Before, true, PostcodeOwnLine),
    row("TJ", "Tajikistan", &[], After, false, PostcodeCity),
    row("TK", "Tokelau", &[], Before, false, CityPostcode),
    row("TL", "East Timor", &["Timor-Leste"], After, false, CityPostcode),
    row("TM", "Turkmenistan", &[], BeforeComma, false, PostcodeCity),
    row("TN", "Tunisia", &[], Before, false, PostcodeCity),
    row("TO", "Tonga", &[], Before, false, CityPostcode),
    row("TR", "Türkiye", &["Turkey"], After, false, PostcodeCity),
    row("TT", "Trinidad and Tobago", &[], Before, false, CityPostcode),
    row("TV", "Tuvalu", &[], Before, false, CityPostcode),
    row("TW", "Taiwan", &["Republic of China"], BeforeComma, false, CityPostcode),
    row("TZ", "Tanzania", &["United Republic of Tanzania"], Before, true, PostcodeCity),
    row("UA", "Ukraine", &[], AfterComma, false, PostcodeOwnLine),
    row("UG", "Uganda", &[], Before, false, CityPostcode),
    row("UM", "United States Minor Outlying Islands", &[], Before, true, CityPostcode),
    row("US", "United States of America", &["USA", "U.S.A.", "U.S.", "United States", "America"], Before, true, CityPostcode),
    row("UY", "Uruguay", &[], After, false, PostcodeCity),
    row("UZ", "Uzbekistan", &[], After, true, PostcodeOwnLine),
    row("VA", "Vatican City", &["Holy See"], After, false, PostcodeCity),
    row("VC", "Saint Vincent and the Grenadines", &[], After, false, CityPostcode),
    row("VE", "Venezuela", &["Bolivarian Republic of Venezuela"], After, true, CityPostcode),
    row("VG", "British Virgin Islands", &[], Before, false, PostcodeOwnLine),
    row("VI", "United States Virgin Islands", &[], Before, true, CityPostcode),
    row("VN", "Vietnam", &["Viet Nam"], Before, true, PostcodeOwnLine),
    row("VU", "Vanuatu", &[], After, false, CityPostcode),
    row("WF", "Wallis and Futuna", &[], Before, false, PostcodeCity),
    row("WS", "Samoa", &[], After, false, CityPostcode),
    row("XC", "Sovereign Base Areas of Akrotiri and Dhekelia", &[], Before, true, CityPostcode),
    row("XK", "Kosovo", &[], BeforeComma, false, CityPostcode),
    row("YE", "Yemen", &[], BeforeComma, false, CityPostcode),
    row("YT", "Mayotte", &[], Before, false, PostcodeCity),
    row("ZA", "South Africa", &[], Before, false, PostcodeOwnLine),
    row("ZM", "Zambia", &[], Before, false, PostcodeCity),
    row("ZW", "Zimbabwe", &[], Before, false, CityPostcode),
];
// END GENERATED TABLE
