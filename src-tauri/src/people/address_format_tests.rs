// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The country table and the composer over it. Every address here is invented, on example roads or
//! a public landmark.

use serde_json::{json, Map, Value};

use super::address_format::{by_code, by_name, compose, pick_parts, street_line, Row, TABLE};
use super::fold::fold_key;
use super::vcard::address_value;
use crate::places::Place;

fn parts(v: Value) -> Map<String, Value> {
    v.as_object().cloned().expect("an object")
}

fn code(c: &str) -> &'static Row {
    by_code(c).unwrap_or_else(|| panic!("{c} is in the table"))
}

#[test]
fn the_table_has_a_row_for_every_iso_code_once_and_no_two_countries_share_a_name() {
    assert_eq!(TABLE.len(), 251);
    let mut codes: Vec<&str> = TABLE.iter().map(|r| r.code).collect();
    codes.sort_unstable();
    codes.dedup();
    assert_eq!(codes.len(), TABLE.len(), "a code appears twice");
    for r in TABLE {
        assert_eq!(r.code.len(), 2, "{}", r.code);
        assert!(r.code.bytes().all(|b| b.is_ascii_uppercase()), "{}", r.code);
        assert!(!r.name.is_empty(), "{}", r.code);
    }
    // A name or alias reads back as exactly one country.
    let mut seen: Vec<(String, &str)> = Vec::new();
    for r in TABLE {
        for word in std::iter::once(&r.name).chain(r.aliases.iter()) {
            let key = fold_key(word);
            if let Some((_, other)) = seen.iter().find(|(k, _)| *k == key) {
                panic!("{word:?} names both {} and {}", other, r.code);
            }
            seen.push((key, r.code));
        }
    }
}

#[test]
fn a_country_reads_back_from_its_name_an_alias_or_a_capital_code() {
    for (typed, want) in [
        ("United Kingdom", "GB"),
        ("UK", "GB"),
        ("great britain", "GB"),
        ("  England ", "GB"),
        ("United States", "US"),
        ("USA", "US"),
        ("United States of America", "US"),
        ("Germany", "DE"),
        ("Deutschland", "DE"),
        ("DE", "DE"),
        ("Österreich", "AT"),
        ("Osterreich", "AT"),
        ("España", "ES"),
        ("Türkiye", "TR"),
        ("Turkey", "TR"),
        ("Ireland", "IE"),
        ("Republic of Ireland", "IE"),
    ] {
        assert_eq!(by_name(typed).map(|r| r.code), Some(want), "{typed}");
    }
}

#[test]
fn a_word_that_is_not_a_country_reads_as_none_and_a_lowercase_code_is_not_a_country() {
    for typed in [
        "",
        "  ",
        "Atlantis",
        "in",
        "it",
        "de",
        "Leeds",
        "1 Example Road",
    ] {
        assert!(by_name(typed).is_none(), "{typed:?}");
    }
    // The capitals form is the only code form.
    assert_eq!(by_name("IN").map(|r| r.code), Some("IN"));
    assert_eq!(by_code("gb").map(|r| r.code), Some("GB"));
}

#[test]
fn the_uk_puts_the_postcode_on_its_own_line_and_writes_no_region() {
    let p = parts(json!({
        "street": "1 Example Road", "extended": "Flat 2", "city": "Leeds",
        "region": "West Yorkshire", "postal_code": "LS1 1AA", "country": "United Kingdom"
    }));
    assert_eq!(
        address_value(&p),
        "1 Example Road\nFlat 2\nLeeds\nLS1 1AA\nUnited Kingdom"
    );
}

#[test]
fn germany_writes_the_postcode_before_the_town_and_france_too() {
    let de = parts(json!({
        "street": "Beispielstrasse 5", "city": "Berlin", "postal_code": "10117", "country": "Germany"
    }));
    assert_eq!(
        address_value(&de),
        "Beispielstrasse 5\n10117 Berlin\nGermany"
    );
    let fr = parts(json!({
        "street": "3 Rue Exemple", "city": "Paris", "postal_code": "75001", "country": "FR"
    }));
    assert_eq!(address_value(&fr), "3 Rue Exemple\n75001 Paris\nFR");
}

#[test]
fn the_us_keeps_the_state_after_a_comma_and_the_postcode_last() {
    let p = parts(json!({
        "street": "1 Example Street", "extended": "Apt 4", "city": "Springfield",
        "region": "Illinois", "postal_code": "62701", "country": "United States"
    }));
    assert_eq!(
        address_value(&p),
        "1 Example Street\nApt 4\nSpringfield, Illinois 62701\nUnited States"
    );
}

#[test]
fn australia_writes_the_state_between_the_town_and_the_postcode_with_no_comma() {
    let p = parts(json!({
        "street": "1 Example Road", "city": "Sydney", "region": "NSW", "postal_code": "2000",
        "country": "Australia"
    }));
    assert_eq!(
        address_value(&p),
        "1 Example Road\nSydney NSW 2000\nAustralia"
    );
}

#[test]
fn a_country_that_starts_from_the_largest_part_writes_the_country_first() {
    let p = parts(json!({
        "street": "Example Street, 5", "city": "Minsk", "region": "Minsk Region",
        "postal_code": "220000", "country": "Belarus"
    }));
    assert_eq!(
        address_value(&p),
        "Belarus\nMinsk Region\n220000 Minsk\nExample Street, 5"
    );
}

#[test]
fn a_part_a_country_does_not_write_is_left_out_of_the_text_only() {
    let p = parts(json!({"city": "Leeds", "region": "West Yorkshire", "country": "UK"}));
    // The text leaves the region out; the parts that were given are the caller's and untouched.
    assert_eq!(address_value(&p), "Leeds\nUK");
    assert_eq!(p["region"], "West Yorkshire");
}

#[test]
fn a_region_is_written_when_no_town_or_postcode_says_where_it_is() {
    for (v, text) in [
        (
            json!({"region": "Scotland", "country": "United Kingdom"}),
            "Scotland\nUnited Kingdom",
        ),
        (
            json!({"region": "Bavaria", "country": "Germany"}),
            "Bavaria\nGermany",
        ),
        (
            json!({"street": "1 Example Road", "region": "County Kerry", "country": "Ireland"}),
            "1 Example Road\nCounty Kerry\nIreland",
        ),
        // A postcode says where it is, as a town does.
        (
            json!({"region": "Scotland", "postal_code": "EH99 1SP", "country": "United Kingdom"}),
            "EH99 1SP\nUnited Kingdom",
        ),
    ] {
        assert_eq!(address_value(&parts(v)), text);
    }
}

#[test]
fn a_picked_region_reads_as_that_region() {
    for (kind, name, cc, country, text) in [
        (
            "state",
            "Scotland",
            "GB",
            "United Kingdom",
            "Scotland\nUnited Kingdom",
        ),
        (
            "county",
            "Kent",
            "GB",
            "United Kingdom",
            "Kent\nUnited Kingdom",
        ),
        ("state", "Bavaria", "DE", "Germany", "Bavaria\nGermany"),
    ] {
        let place = Place {
            name: name.into(),
            kind: kind.into(),
            countrycode: cc.into(),
            country: country.into(),
            ..Place::default()
        };
        assert_eq!(super::address_format::match_of(&place).text, text);
    }
}

#[test]
fn an_unknown_or_missing_country_composes_exactly_as_it_always_did() {
    let old = |p: &Map<String, Value>| {
        let get = |k: &str| {
            p.get(k)
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let area = [get("city"), get("region"), get("postal_code")]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        [
            get("street"),
            get("extended"),
            get("po_box"),
            area,
            get("country"),
        ]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
    };
    for country in [None, Some("Narnia"), Some("   "), Some("in")] {
        let mut v = json!({
            "po_box": "PO 9", "extended": "Suite 1", "street": "1 Example Road",
            "city": "Leeds", "region": "WY", "postal_code": "LS1 1AA"
        });
        if let Some(c) = country {
            v["country"] = json!(c);
        }
        let p = parts(v);
        assert_eq!(address_value(&p), old(&p), "{country:?}");
    }
}

#[test]
fn every_row_composes_something_for_a_full_address_without_dropping_the_street_or_postcode() {
    let p = parts(json!({
        "street": "STREETWORD", "extended": "FLATWORD", "po_box": "BOXWORD", "city": "CITYWORD",
        "region": "REGIONWORD", "postal_code": "POSTWORD", "country": "COUNTRYWORD"
    }));
    for r in TABLE {
        let mut q = p.clone();
        q.insert("country".into(), json!(r.name));
        let text = compose(r, &q);
        for word in ["STREETWORD", "FLATWORD", "BOXWORD", "CITYWORD", "POSTWORD"] {
            assert!(text.contains(word), "{}: {word} in {text:?}", r.code);
        }
        assert!(text.contains(r.name), "{}", r.code);
        assert_eq!(
            text.contains("REGIONWORD"),
            r.region,
            "{}: the region is written exactly when the row says so",
            r.code
        );
    }
}

#[test]
fn the_street_takes_its_number_on_the_countrys_side() {
    assert_eq!(
        street_line(code("GB"), "Downing Street", "10"),
        "10 Downing Street"
    );
    assert_eq!(
        street_line(code("DE"), "Unter den Linden", "77"),
        "Unter den Linden 77"
    );
    assert_eq!(
        street_line(code("ES"), "Calle Ejemplo", "5"),
        "Calle Ejemplo, 5"
    );
    assert_eq!(
        street_line(code("BJ"), "Rue Exemple", "12"),
        "12, Rue Exemple"
    );
    assert_eq!(
        street_line(code("DE"), "Unter den Linden", ""),
        "Unter den Linden"
    );
    // A building placed by its locality has a number and no street: the number is kept.
    assert_eq!(street_line(code("DE"), "", "77"), "77");
    assert_eq!(street_line(code("DE"), "", ""), "");
}

#[test]
fn a_house_with_a_number_and_no_street_keeps_its_number() {
    let mut p = house("", "", "12", "", "", "GB", "United Kingdom");
    p.locality = "Example Hamlet".into();
    let parts = pick_parts(&p);
    assert_eq!(parts["street"], "12");
    assert_eq!(parts["city"], "Example Hamlet");
    let m = super::address_format::match_of(&p);
    assert!(m.title.contains("12"), "{}", m.title);
}

fn house(
    name: &str,
    street: &str,
    number: &str,
    post: &str,
    city: &str,
    cc: &str,
    country: &str,
) -> Place {
    Place {
        name: name.into(),
        street: street.into(),
        housenumber: number.into(),
        postcode: post.into(),
        city: city.into(),
        countrycode: cc.into(),
        country: country.into(),
        kind: "house".into(),
        lat: 51.5,
        lon: -0.12,
        ..Place::default()
    }
}

#[test]
fn a_picked_house_fills_the_parts_in_the_countrys_order() {
    let uk = pick_parts(&house(
        "10 Downing Street",
        "Downing Street",
        "10",
        "SW1A 2AA",
        "London",
        "GB",
        "United Kingdom",
    ));
    assert_eq!(uk["street"], "10 Downing Street");
    assert_eq!(uk["city"], "London");
    assert_eq!(uk["postal_code"], "SW1A 2AA");
    assert_eq!(uk["country"], "United Kingdom");
    assert_eq!(
        address_value(&uk),
        "10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom"
    );
    let de = pick_parts(&house(
        "Adlon",
        "Unter den Linden",
        "77",
        "10117",
        "Berlin",
        "DE",
        "Germany",
    ));
    assert_eq!(de["street"], "Unter den Linden 77");
    assert_eq!(
        address_value(&de),
        "Unter den Linden 77\n10117 Berlin\nGermany"
    );
    // No flat and no PO box come from a pick.
    assert!(!de.contains_key("extended") && !de.contains_key("po_box"));
}

#[test]
fn the_country_is_the_tables_english_name_for_the_code_not_the_services_wording() {
    let mut p = house(
        "",
        "Example Street",
        "1",
        "10001",
        "New York",
        "US",
        "United States",
    );
    p.state = "New York".into();
    let parts = pick_parts(&p);
    assert_eq!(parts["country"], "United States of America");
    assert_eq!(parts["region"], "New York");
    // A code the table doesn't have keeps the service's own wording, and the number goes first.
    let mut q = house("", "Example Street", "1", "", "Nowhere", "ZZ", "Zedland");
    q.countrycode = "ZZ".into();
    let parts = pick_parts(&q);
    assert_eq!(parts["country"], "Zedland");
    assert_eq!(parts["street"], "1 Example Street");
}

#[test]
fn the_town_comes_from_the_city_else_the_locality_else_the_district() {
    let mut p = house("", "Example Street", "1", "", "", "DE", "Germany");
    p.locality = "Altstadt".into();
    p.district = "Mitte".into();
    assert_eq!(pick_parts(&p)["city"], "Altstadt");
    p.locality.clear();
    assert_eq!(pick_parts(&p)["city"], "Mitte");
    p.city = "Berlin".into();
    assert_eq!(pick_parts(&p)["city"], "Berlin");
}

#[test]
fn a_town_a_county_and_a_street_result_name_what_they_are() {
    let town = Place {
        name: "Lisbon".into(),
        kind: "city".into(),
        state: "Lisbon".into(),
        country: "Portugal".into(),
        countrycode: "PT".into(),
        ..Place::default()
    };
    let parts = pick_parts(&town);
    assert_eq!(parts["city"], "Lisbon");
    assert!(!parts.contains_key("street"));
    let county = Place {
        kind: "county".into(),
        ..Place {
            name: "Lisbon District".into(),
            ..town.clone()
        }
    };
    let parts = pick_parts(&county);
    assert_eq!(parts["region"], "Lisbon District");
    assert!(!parts.contains_key("city"));
    let street = Place {
        name: "Rua Exemplo".into(),
        kind: "street".into(),
        city: "Lisbon".into(),
        countrycode: "PT".into(),
        country: "Portugal".into(),
        ..Place::default()
    };
    assert_eq!(pick_parts(&street)["street"], "Rua Exemplo");
}
