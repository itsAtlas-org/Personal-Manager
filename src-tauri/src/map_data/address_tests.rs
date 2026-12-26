// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Telling the lines of an address apart. Every address is made up.

use super::super::testing::written;
use super::*;

fn names(wanted: &Wanted) -> Vec<&str> {
    let names = wanted.town.iter().chain(&wanted.within);
    names.map(String::as_str).collect()
}

/// Which line is the town, and what it is in.
#[test]
fn the_town_is_beside_the_postcode_or_after_the_street() {
    for (country, lines, expected) in [
        (
            "DE",
            &["Beispielstr. 5", "10115 Berlin"][..],
            &["Berlin"][..],
        ),
        (
            "DE",
            &["Beispielweg", "Kreuzberg", "10115 Berlin"],
            &["Berlin"],
        ),
        ("DE", &["Beispielstr. 5", "D-10115 Berlin"], &["Berlin"]),
        (
            "ES",
            &["Calle Ejemplo 5", "29601 Marbella", "Málaga"],
            &["Marbella", "Málaga"],
        ),
        ("ES", &["29601 Marbella", "Málaga"], &["Marbella", "Málaga"]),
        (
            "ES",
            &["Calle Ejemplo 5", "Marbella", "Málaga"],
            &["Marbella", "Málaga"],
        ),
        (
            "ES",
            &["Calle Ejemplo 5", "29601", "Marbella", "Málaga"],
            &["Marbella", "Málaga"],
        ),
        (
            "ES",
            &["Calle Ejemplo 5", "Marbella CP 29601", "Málaga"],
            &["Marbella", "Málaga"],
        ),
        (
            "",
            &["Calle Ejemplo 5", "29601 Marbella", "Málaga"],
            &["Marbella", "Málaga"],
        ),
        ("IT", &["Via Esempio 5", "00184 Roma RM"], &["Roma", "RM"]),
        ("IT", &["Via Esempio 5", "Roma RM"], &["Roma", "RM"]),
        ("DE", &["89073 ULM"], &["ULM"]),
        ("CZ", &["Example 5", "110 00 Praha 1"], &["Praha"]),
        ("NL", &["Example 5", "1234 AB Amsterdam"], &["Amsterdam"]),
        ("CH", &["8001 Zürich", "ZH"], &["Zürich", "ZH"]),
        (
            "US",
            &["5 Example St", "Buffalo 14201", "New York"],
            &["Buffalo", "New York"],
        ),
        (
            "US",
            &["Buffalo 14201", "New York"],
            &["Buffalo", "New York"],
        ),
        (
            "US",
            &["5 Example St", "Springfield", "Illinois 62701"],
            &["Springfield", "Illinois"],
        ),
        (
            "US",
            &["5 Example St", "Springfield IL 62701"],
            &["Springfield", "IL"],
        ),
        (
            "US",
            &["5 Example St", "Springfield", "IL 62701"],
            &["Springfield", "IL"],
        ),
        (
            "US",
            &["Seattle", "Washington 98101"],
            &["Seattle", "Washington"],
        ),
        ("US", &["123 Example Avenue", "New York"], &["New York"]),
        ("US", &["5 Example St", "CA 90001"], &[]),
        (
            "AU",
            &["5 Example St", "Sydney NSW 2000"],
            &["Sydney", "NSW"],
        ),
        ("AU", &["Sydney 2000", "NSW"], &["Sydney", "NSW"]),
        (
            "BR",
            &["Rua Exemplo 5", "São Paulo - SP", "01310-100"],
            &["São Paulo", "SP"],
        ),
        (
            "TR",
            &["Örnek Cd. No:5", "34710 Kadıköy/İstanbul"],
            &["Kadıköy", "İstanbul"],
        ),
        (
            "GB",
            &["Flat 5", "12 Example Road", "Leeds", "ZL6 1DR"],
            &["Leeds"],
        ),
        (
            "GB",
            &["1 Example Road", "Kirkstall", "Leeds ZL6 1DR"],
            &["Kirkstall", "Leeds"],
        ),
        ("GB", &["1 Example Road", "Leeds ZL6"], &["Leeds"]),
        // Never the name of a house.
        ("GB", &["York", "5 Example Road", "Leeds"], &["Leeds"]),
        (
            "ES",
            &["Calle Ejemplo", "5", "Marbella", "Málaga"],
            &["Marbella", "Málaga"],
        ),
        (
            "ES",
            &["Calle Ejemplo 5", "Marbella (Málaga)"],
            &["Marbella", "Málaga"],
        ),
        (
            "US",
            &["5 Example St", "Unit B", "SANTA FE", "NM"],
            &["SANTA FE", "NM"],
        ),
        (
            "US",
            &["5 Example St", "SPRINGFIELD IL"],
            &["SPRINGFIELD", "IL"],
        ),
        (
            "AU",
            &["12 SAMPLE ST", "MELBOURNE VIC"],
            &["MELBOURNE", "VIC"],
        ),
        ("CA", &["12 SAMPLE ST", "TORONTO ON"], &["TORONTO", "ON"]),
        (
            "BR",
            &["RUA EXEMPLO 5", "CURITIBA - PR"],
            &["CURITIBA", "PR"],
        ),
        ("IT", &["VIA ESEMPIO 5", "VERONA VR"], &["VERONA", "VR"]),
        ("AR", &["CALLE EJEMPLO 5", "SANTA FE"], &["SANTA FE"]),
        ("BR", &["Rua Exemplo 5", "Pueblito/MG"], &["Pueblito", "MG"]),
        // A number and its street, whatever is between them.
        ("IN", &["12", "Example Road", "Leeds"], &["Leeds"]),
        ("FR", &["5 Rue Exemple", "Paris 12"], &["Paris"]),
        ("GB", &["5 Example Road"], &["Example Road"]),
        ("GB", &["Leeds"], &["Leeds"]),
        ("GB", &["5"], &[]),
        ("GB", &[], &[]),
    ] {
        assert_eq!(names(&written(country, lines)), expected, "{lines:?}");
    }
}

/// Were its line taken for the street's, the county after it would be the town.
#[test]
fn a_postcode_is_read_where_people_write_it_and_not_only_where_their_country_does() {
    for (country, lines, code, town) in [
        (
            "ES",
            &["Calle Ejemplo 5", "29601-Marbella", "Málaga"][..],
            "29601",
            "Marbella",
        ),
        (
            "ES",
            &["Calle Ejemplo 5", "29601 - Marbella", "Málaga"],
            "29601",
            "Marbella",
        ),
        (
            "ES",
            &["Calle Ejemplo 5", "Marbella 29601", "Málaga"],
            "29601",
            "Marbella",
        ),
        ("ES", &["Marbella 29601", "Málaga"], "29601", "Marbella"),
        (
            "US",
            &["12 Example St", "14999 Smallhamlet", "New York"],
            "14999",
            "Smallhamlet",
        ),
        (
            "MX",
            &["Calle 5 12", "Pueblito", "C.P. 72810", "Puebla"],
            "72810",
            "Pueblito",
        ),
        (
            "MX",
            &["Calle 5 12", "CP 72810 Pueblito", "Puebla"],
            "72810",
            "Pueblito",
        ),
        (
            "BR",
            &["Rua 5", "CEP: 24999-000 Pueblito", "Rio de Janeiro"],
            "24999000",
            "Pueblito",
        ),
        (
            "AR",
            &["Calle 1234", "B1669 Pueblito", "Buenos Aires"],
            "1669",
            "Pueblito",
        ),
        (
            "AR",
            &["Calle 1234", "C1043AAZ Pueblito", "Buenos Aires"],
            "1043",
            "Pueblito",
        ),
        (
            "IN",
            &["12 Example Rd", "Smallvillage-110099", "Delhi"],
            "110099",
            "Smallvillage",
        ),
        (
            "LV",
            &["Example 5", "Mazciems", "LV-3999", "Rīga"],
            "3999",
            "Mazciems",
        ),
        (
            "CA",
            &["12 Example St", "Smallville J0K", "Quebec"],
            "J0K",
            "Smallville",
        ),
        (
            "IT",
            &["Via Esempio 5 - 20121 Milano", "MI"],
            "20121",
            "Milano",
        ),
        ("CZ", &["Example 5 110 00 Praha 1"], "11000", "Praha"),
        (
            "FR",
            &["12 Rue Exemple", "69398 Lyon Cedex 03"],
            "69398",
            "Lyon",
        ),
        (
            "AT",
            &["Example 5", "Postfach 12345", "1010 Wien"],
            "1010",
            "Wien",
        ),
    ] {
        let wanted = written(country, lines);
        assert!(
            wanted.codes.iter().any(|c| c == code),
            "{lines:?} {:?}",
            wanted.codes
        );
        assert_eq!(wanted.town.as_deref(), Some(town), "{lines:?}");
        assert_eq!(wanted.list(), Some(country), "{lines:?}");
    }
}

/// So for the count in PM's window, and for the list an address is said to need.
#[test]
fn what_is_in_no_postcodes_shape_is_none() {
    for (country, lines) in [
        ("US", &["12345 Example Street", "Springfield"][..]),
        ("US", &["12 Example Street", "Suite 1234", "Springfield"]),
        ("US", &["P.O. Box 12345", "Springfield"]),
        ("KE", &["PO Box No. 12345-00100", "Nairobi"]),
        ("SN", &["BP 12345", "Dakar"]),
        ("ES", &["Apartado 12345", "Málaga"]),
        ("DE", &["Beispielstr. 123", "Berlin"]),
        ("FR", &["Apt 3", "1234 Rue Exemple", "Paris"]),
        ("GB", &["Flat 12345", "221 1AB Road", "Leeds"]),
        ("NL", &["Example 1234", "Amsterdam"]),
        ("CA", &["Unit A1B2", "Suite 12345", "Ottawa"]),
        ("IE", &["Example 12345", "Unit 12ABCDE", "Dublin 24"]),
        ("FR", &["Exemple B1234", "Paris"]),
        // A door and a floor, and the name of a place.
        ("GB", &["Flat B1 2nd Floor", "Leeds"]),
        ("IE", &["Unit D12 Park West", "Dublin 24"]),
        ("", &["12 Example St", "Apt B1 2nd Floor", "Boston"]),
        ("", &["Calle Ejemplo 5", "Bloque B1 2ºA", "Madrid"]),
    ] {
        let wanted = written(country, lines);
        assert!(wanted.codes.is_empty(), "{lines:?} {:?}", wanted.codes);
        assert_eq!(
            wanted.town.as_deref(),
            lines.last().map(|line| line.trim_end_matches(" 24"))
        );
        assert!(wanted.list().is_none());
    }
}

/// People leave their own country out.
#[test]
fn a_postcode_no_other_country_has_says_which_country_it_is() {
    for (lines, country) in [
        (&["5 Example Street", "Perth PH1 5AB"][..], "GB"),
        (&["5 Example Street", "London", "N6A 1A1"], "CA"),
        (&["5 Example Street", "Springfield", "IL 62701"], "US"),
        (&["5 Example Street", "Springfield IL 62701-1234"], "US"),
        (&["5 Example Street", "Springfield", "Illinois 62701"], "US"),
        (&["Beispielstr. 5", "10115 Berlin"], ""),
        (&["5 Example Street", "Perth 6000"], ""),
        (&["5 Example Street", "Springfield", "IL"], ""),
    ] {
        assert_eq!(written("", lines).country, country, "{lines:?}");
    }
    for (code, region, country) in [
        ("SW1A 2AA", "", "GB"),
        ("N6A 1A1", "ON", "CA"),
        ("62701", "Illinois", "US"),
        ("10115", "Berlin", ""),
    ] {
        let parts = Wanted::of_parts("", Some(code), None, vec![region.to_owned()]);
        assert_eq!(parts.country, country, "{code}");
    }
}

/// Lands that are countries of their own to the lists, and part of another to those who write to them.
#[test]
fn an_island_is_looked_for_where_the_lists_have_it() {
    for (country, lines, own, list, names_left) in [
        (
            "US",
            &["12 Example St", "San Juan", "PR 00901"][..],
            "PR",
            "PR",
            &["San Juan"][..],
        ),
        (
            "US",
            &["12 Example St", "Dededo", "Guam"],
            "GU",
            "GU",
            &["Dededo"],
        ),
        (
            "FR",
            &["12 Rue Exemple", "97400 Saint-Denis"],
            "RE",
            "RE",
            &["Saint-Denis"],
        ),
        (
            "FR",
            &["12 Rue Exemple", "93200 Saint-Denis"],
            "FR",
            "FR",
            &["Saint-Denis"],
        ),
        (
            "GB",
            &["12 Example St", "Douglas", "IM1 1AA"],
            "IM",
            "GB",
            &["Douglas"],
        ),
        (
            "GB",
            &["12 Example St", "Leeds", "ZL6 1DR"],
            "GB",
            "GB",
            &["Leeds"],
        ),
    ] {
        let wanted = written(country, lines);
        assert_eq!(
            (wanted.country, list_of(wanted.country)),
            (own, Some(list)),
            "{lines:?}"
        );
        assert_eq!(names(&wanted), names_left, "{lines:?}");
    }
}

#[test]
fn an_address_in_parts_says_as_much() {
    let parts = |country: &'static str, code: &str, town: &str| {
        Wanted::of_parts(country, Some(code), Some(town.to_owned()), Vec::new())
    };
    for (country, code, way) in [
        ("DE", "D-15230", "15230"),
        ("CH", "CH-8001", "8001"),
        ("LV", "1010", "LV1010"),
        ("AR", "C1043AAZ", "1043"),
        ("GB", "zl6 1dr", "ZL61DR"),
    ] {
        let wanted = parts(country, code, "Praha 1");
        assert!(
            wanted.codes.iter().any(|c| c == way),
            "{code} {:?}",
            wanted.codes
        );
        assert_eq!(wanted.town.as_deref(), Some("Praha"));
    }
    assert!(parts("DE", " ", "Berlin").codes.is_empty());
}

#[test]
fn names_and_codes_are_compared_without_what_people_type_differently() {
    assert_eq!(key("  Stoke-on-Trent "), key("stoke on trent"));
    assert_eq!(key("Saint-Étienne"), "saint etienne");
    assert_eq!(key("King's Lynn"), key("Kings Lynn"));
    assert_eq!(key("KADIKÖY"), key("Kadıköy"));
    assert_eq!(key("Łódź"), key("Lodz"));
    assert_eq!(area_key("Co. Galway"), area_key("County Galway"));
    assert_eq!(area_key("Orange County"), "orange");
    assert_eq!(area_key("Lagos State"), "lagos");
    assert_eq!(area_key("Miyagi Prefecture"), "miyagi");
    assert_eq!(area_key("Kanton Zürich"), "zurich");
    assert_eq!(area_key("Estado de México"), "mexico");
    assert_eq!(letters(&key("D.C.")), "DC");
    assert_eq!(code_key("sw1a 2aa"), "SW1A2AA");
    for (country, code, half) in [
        ("GB", "SW1A2AA", Some("SW1A")),
        ("GB", "M12AB", Some("M1")),
        ("GB", "M1234", None),
        ("GB", "2211AB", None),
        ("NL", "1234AB", Some("1234")),
        ("CA", "K1A0B1", Some("K1A")),
        ("IE", "D02X285", Some("D02")),
        ("IE", "D6WX285", Some("D6W")),
        ("IE", "EXAMPLE", None),
        ("US", "627011234", Some("62701")),
        ("DE", "10115", None),
    ] {
        assert_eq!(first_half(country, code), half, "{country} {code}");
    }
}
