// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Placing an address by the lists on this computer. The lists are small and made up
//! (`testing::town_list` and the like), and so is every address.

use super::super::testing::{serve_lists, written};
use super::super::MapData;
use super::*;
use crate::mods::netfetch::fake::ScriptedHops;

/// A computer that has the lists named.
async fn with(names: &[&str]) -> (tempfile::TempDir, MapData<ScriptedHops>) {
    let dir = tempfile::tempdir().unwrap();
    let map = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    serve_lists(map.net());
    for name in names {
        map.fetch_list(name).await.unwrap();
    }
    (dir, map)
}

/// One in parts: its town, then what that is in.
fn parts(country: &'static str, postcode: &str, towns: &[&str]) -> Wanted {
    let mut towns = towns.iter().map(|&s| s.to_owned());
    let town = towns.next();
    Wanted::of_parts(country, Some(postcode), town, towns.collect())
}

fn town(country: &'static str, towns: &[&str]) -> Wanted {
    parts(country, "", towns)
}

/// Where it is, to a tenth of a degree, and how exactly; or which list is missing.
fn at(
    map: &MapData<ScriptedHops>,
    wanted: &Wanted,
) -> Result<(f64, f64, Precision), Option<&'static str>> {
    let found = map.with_lists(|lists| lists.place(wanted));
    match found.position {
        Some(at) => {
            assert!(found.needs.is_none(), "what is placed needs nothing");
            let tenth = |n: f64| (n * 10.0).round() / 10.0;
            Ok((tenth(at.lat), tenth(at.lon), at.precision))
        }
        None => Err(found.needs),
    }
}

/// For `assert_eq!`, here alone: nothing that is built can print one.
impl std::fmt::Debug for Precision {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&serde_json::to_string(self).unwrap())
    }
}

const POSTCODE: Precision = Precision::Postcode;
const TOWN: Precision = Precision::Town;

#[tokio::test]
async fn a_postcode_places_an_address_however_it_is_typed() {
    let (_dir, map) = with(&["GB", "DE", "US"]).await;
    for code in ["ZL6 1DR", "zl61dr", " ZL6  1dr ", "ZL6-1DR"] {
        let found = at(&map, &parts("GB", code, &["Leeds"]));
        assert_eq!(found, Ok((53.8, -1.6, POSTCODE)), "{code}");
    }
    // One that isn't in the list is placed by its first half: the middle of the three that are.
    let found = map.with_lists(|lists| lists.place(&parts("GB", "ZL6 1ZZ", &[])));
    let middle = found.position.unwrap();
    assert!((middle.lat - 53.83).abs() < 0.001 && (middle.lon + 1.59).abs() < 0.001);
    assert!(at(&map, &parts("GB", "ZL6", &[])).is_ok());
    assert_eq!(
        at(&map, &parts("US", "62701-1234", &[])),
        Ok((39.8, -89.6, POSTCODE))
    );
    assert_eq!(at(&map, &parts("GB", "ZZ9 9ZZ", &[])), Err(None));
}

#[tokio::test]
async fn a_postcode_is_found_in_a_line_of_text() {
    let (_dir, map) = with(&["GB", "DE", "US", "IE"]).await;
    for (country, lines, place) in [
        ("GB", &["1 Example Road", "Leeds ZL6 1DR"][..], (53.8, -1.6)),
        ("GB", &["1 Example Road Leeds ZL6 1DR"], (53.8, -1.6)),
        ("GB", &["1 Example Road", "Leeds", "ZL6 1DR"], (53.8, -1.6)),
        ("DE", &["Beispielstr. 5", "10115 Berlin"], (52.5, 13.4)),
        ("DE", &["10115 BERLIN"], (52.5, 13.4)),
        ("DE", &["Beispielstr. 5", "D 10115 Berlin"], (52.5, 13.4)),
        ("DE", &["Beispielstr. 5", "D-10115 Berlin"], (52.5, 13.4)),
        (
            "DE",
            &["Beispielstr. 5", "10115 Berlin Mitte"],
            (52.5, 13.4),
        ),
        (
            "DE",
            &["Beispielstr. 5", "10115 Berlin", "Berlin"],
            (52.5, 13.4),
        ),
        ("DE", &["Beispielstr. 5", "Berlin", "10115"], (52.5, 13.4)),
        // The list knows it by a longer name.
        ("DE", &["Beispielstr. 5", "15230 Frankfurt"], (52.3, 14.6)),
        (
            "US",
            &["5 Example Street", "Springfield", "IL 62701"],
            (39.8, -89.6),
        ),
        (
            "US",
            &["5 Example Street", "Springfield IL 62701-1234"],
            (39.8, -89.6),
        ),
        // The list has no more of an Irish one than its first half.
        ("IE", &["5 Example Street", "Dublin D02 X285"], (53.3, -6.3)),
    ] {
        let found = at(&map, &written(country, lines));
        assert_eq!(found, Ok((place.0, place.1, POSTCODE)), "{lines:?}");
    }
    // Half of one places an address where its town is, or one that has it in a field of its own.
    for (town, there) in [("Leeds", true), ("Newport", false)] {
        for code in ["ZL6 1ZZ", "ZL6"] {
            let line = [town, " ", code].concat();
            let found = at(&map, &written("GB", &["1 Example Road", &line]));
            assert_eq!(found.is_ok(), there, "{line}");
        }
    }
    assert!(at(&map, &parts("GB", "ZL6 1ZZ", &[])).is_ok());
}

/// GeoNames has some postcodes with places hundreds of kilometres apart.
#[tokio::test]
async fn of_the_places_with_a_postcode_it_is_the_one_the_address_names() {
    let (_dir, map) = with(&["DE", lists::TOWNS]).await;
    let (north, south) = (Ok((51.0, 13.0, POSTCODE)), Ok((50.0, 12.0, POSTCODE)));
    for (name, place) in [
        ("Nordheim", north),
        ("Südheim", south),
        ("Suedwest", Err(None)),
    ] {
        assert_eq!(at(&map, &parts("DE", "03333", &[name])), place, "{name}");
        let line = ["03333 ", name].concat();
        let lines = ["Nordheimer Str. 5", &line];
        assert_eq!(at(&map, &written("DE", &lines)), place, "{name}");
    }
    // A street called after one of them says less than the town.
    let street = written("DE", &["Straße nach Nordheim 5", "03333 Südheim"]);
    assert_eq!(at(&map, &street), south);
    // In short, and by no more than its state.
    let main = Ok((50.1, 8.7, POSTCODE));
    for line in ["60311 Frankfurt a.M.", "60311 Frankfurt a. Main"] {
        let line = written("DE", &["Beispielstr. 5", line]);
        assert_eq!(at(&map, &line), main);
    }
    let hessen = parts("DE", "60311", &["Unbekannt", "Hessen"]);
    assert_eq!(at(&map, &hessen), main);
    // The list has it in German, and by the village in its district.
    for lines in [
        ["Beispielstr. 5", "80331 Munich"],
        ["Beispielstr. 5", "04444 Seekreis"],
    ] {
        assert!(
            matches!(at(&map, &written("DE", &lines)), Ok((_, _, POSTCODE))),
            "{lines:?}"
        );
    }
}

/// "12345" is a postcode in New York state, and the number of a house in Illinois.
#[tokio::test]
async fn a_house_number_is_never_taken_for_a_postcode() {
    let (_dir, map) = with(&["DE", "US"]).await;
    for (country, lines) in [
        ("US", &["12345 Example Street", "Springfield"][..]),
        ("US", &["Building 3", "12345 Example Street", "Springfield"]),
        ("US", &["12345 Example Street"]),
        ("US", &["12345 Schenectady", "Springfield"]),
        ("DE", &["Musterdorfer Str. 12345", "München"]),
    ] {
        let found = at(&map, &written(country, lines));
        assert!(!matches!(found, Ok((_, _, POSTCODE))), "{lines:?}");
    }
    // With its town beside it, where the country writes it, it is one.
    let real = written("US", &["1 Example Street", "Schenectady 12345"]);
    assert_eq!(at(&map, &real), Ok((42.8, -73.9, POSTCODE)));
}

/// A state or a county often has a town of its own name, and that isn't where somebody lives in another.
#[tokio::test]
async fn a_town_pm_doesnt_know_isnt_looked_for_in_the_name_of_its_region() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    for (country, lines) in [
        ("US", &["12 Example St", "Smallhamlet", "New York"][..]),
        ("US", &["12 Example St", "Smallhamlet 14999", "New York"]),
        ("ES", &["Calle Ejemplo 5", "29999 Pueblecito", "Málaga"]),
        ("ES", &["Calle Ejemplo 5", "29999-Pueblecito", "Málaga"]),
        ("ES", &["Calle Ejemplo 5", "Pueblecito 29999", "Málaga"]),
        (
            "ES",
            &["Calle Ejemplo 5", "Pueblecito", "C.P. 29999", "Málaga"],
        ),
        ("ES", &["Calle Ejemplo", "5", "Pueblecito", "Málaga"]),
        ("", &["Buffalo 14201", "New York"]),
    ] {
        assert!(at(&map, &written(country, lines)).is_err(), "{lines:?}");
    }
    // One it does know is no street, whatever number is before it.
    let buffalo = written("US", &["14201 Buffalo", "New York"]);
    assert_eq!(at(&map, &buffalo), Ok((42.9, -78.9, TOWN)));
    for within in [&[][..], &["New York"]] {
        let within = within.iter().map(|&s| s.to_owned()).collect();
        let no_town = Wanted::of_parts("US", None, None, within);
        assert_eq!(at(&map, &no_town), Err(None));
    }
    // The town itself is found by its state's letters, and where nothing more is said of it.
    let buffalo = Ok((42.9, -78.9, TOWN));
    assert_eq!(at(&map, &town("US", &["Buffalo", "NY"])), buffalo);
    assert_eq!(
        at(&map, &written("US", &["12 Example St", "Buffalo"])),
        buffalo
    );
    let new_york = Ok((40.7, -74.0, TOWN));
    for lines in [
        &["350 Example Avenue", "New York"][..],
        // Not every street that shares its name with a town is one.
        &["14 Buffalo", "New York"],
        &["New York", "New York"],
    ] {
        assert_eq!(at(&map, &written("US", lines)), new_york, "{lines:?}");
        assert_eq!(at(&map, &written("", lines)), new_york, "{lines:?}");
    }
}

/// With a postcode PM can't look up, the larger of two isn't simply taken: it may be the smaller one's.
#[tokio::test]
async fn a_postcode_goes_before_the_size_of_a_town() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let main = Ok((50.1, 8.7, TOWN));
    assert_eq!(
        at(&map, &written("DE", &["Beispielstr. 5", "Frankfurt"])),
        main
    );
    let oder = written("DE", &["Beispielstr. 5", "15230 Frankfurt"]);
    assert_eq!(at(&map, &oder), Err(Some("DE")));
    assert_eq!(
        at(&map, &parts("DE", "15230", &["Frankfurt"])),
        Err(Some("DE"))
    );
    // Nor is a village there is one of: the list of towns doesn't have them all.
    let village = written("GB", &["1 Example Road", "Exampleton ZL9 9ZZ"]);
    assert_eq!(at(&map, &village), Err(Some("GB")));
    // There is one Berlin, and it is large.
    let berlin = written("DE", &["Beispielstr. 5", "10115 Berlin"]);
    assert_eq!(at(&map, &berlin), Ok((52.5, 13.4, TOWN)));
    map.fetch_list("DE").await.unwrap();
    for wanted in [oder, parts("DE", "15230", &["Frankfurt"])] {
        assert_eq!(at(&map, &wanted), Ok((52.3, 14.6, POSTCODE)));
    }
    // One the list doesn't have either.
    let unknown = parts("DE", "15999", &["Frankfurt"]);
    assert_eq!(at(&map, &unknown), Err(None));
    // One it has somewhere else: the postcode or the town is wrong, and PM doesn't choose.
    let both = written("DE", &["Beispielstr. 5", "15230 Berlin"]);
    assert_eq!(at(&map, &both), Err(None));
}

/// Réunion's is a French address, and there is a Saint-Denis beside Paris.
#[tokio::test]
async fn a_town_overseas_isnt_looked_for_in_the_mother_country() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let overseas = Ok((-20.9, 55.5, TOWN));
    assert_eq!(at(&map, &parts("FR", "97400", &["Saint-Denis"])), overseas);
    let near_paris = written("FR", &["5 Rue Exemple", "Saint-Denis"]);
    assert_eq!(at(&map, &near_paris), Ok((48.9, 2.4, TOWN)));
}

#[tokio::test]
async fn a_town_is_the_one_in_its_own_country() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let portugal = Ok((38.7, -9.1, TOWN));
    assert_eq!(at(&map, &town("PT", &["Lisbon"])), portugal);
    assert_eq!(at(&map, &town("PT", &["LISBOA"])), portugal);
    // Alone, only one town can be meant: a capital, more than ten times the size of the next.
    assert_eq!(at(&map, &town("", &["Lisbon"])), portugal);
    // So with a town of over a million, and not with a smaller one, however clear it is.
    let berlin = at(&map, &town("", &["Berlin"]));
    assert_eq!(berlin, Ok((52.5, 13.4, TOWN)));
    for name in ["Leeds", "Exampleton"] {
        assert_eq!(at(&map, &town("", &[name])), Err(None), "{name}");
        assert!(at(&map, &town("GB", &[name])).is_ok(), "{name}");
    }
    // In the United States, never the one in Portugal, and of two about as large neither.
    assert_eq!(at(&map, &town("US", &["Lisbon"])), Err(None));
    assert_eq!(at(&map, &town("GB", &["Newport"])), Err(None));
    let ohio = at(&map, &town("US", &["Lisbon", "OH"]));
    assert_eq!(ohio, Ok((40.8, -80.8, TOWN)));
    // And where it isn't said which country, what follows could say it is another one.
    assert_eq!(at(&map, &town("", &["Lisbon", "Ohio"])), Err(None));
    assert_eq!(at(&map, &town("", &["Paris", "Texas"])), Err(None));
    // Two about as large: nobody can tell.
    assert_eq!(at(&map, &town("", &["Springfield"])), Err(None));
    // A country with no town by that name has none, unless a village is called so.
    assert_eq!(at(&map, &town("FR", &["Lisbon"])), Err(Some("FR")));
    // A place without postcodes.
    assert_eq!(at(&map, &town("HK", &["Kowloon"])), Ok((22.3, 114.2, TOWN)));
}

#[tokio::test]
async fn a_town_is_told_apart_by_what_it_is_in() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let springfield = |state: &str| town("US", &["Springfield", state]);
    for illinois in ["Illinois", "IL"] {
        assert_eq!(at(&map, &springfield(illinois)), Ok((39.8, -89.6, TOWN)));
    }
    // A county PM can't read without the list, so the larger one in Missouri isn't guessed at, and the list
    // that would know is named.
    assert_eq!(at(&map, &springfield("Sangamon")), Err(Some("US")));
    map.fetch_list("US").await.unwrap();
    // Its county says as much. Missouri has one called Oregon, which is not where its Springfield is.
    assert_eq!(
        at(&map, &springfield("Sangamon County")),
        Ok((39.8, -89.6, TOWN))
    );
    assert_eq!(at(&map, &springfield("Oregon")), Err(None));
    // What no list calls a region says nothing, so there is to be only one.
    assert_eq!(at(&map, &springfield("Exampleshire")), Err(None));
    let both = town("US", &["Springfield", "Exampleshire", "IL"]);
    assert_eq!(at(&map, &both), Ok((39.8, -89.6, TOWN)));
    // Every one of them has to fit.
    let neither = town("US", &["Springfield", "Illinois", "MO"]);
    assert_eq!(at(&map, &neither), Err(None));
    let gwent = town("GB", &["Newport", "Gwent"]);
    assert_eq!(at(&map, &gwent), Err(Some("GB")));
    map.fetch_list("GB").await.unwrap();
    assert_eq!(at(&map, &gwent), Ok((51.6, -3.0, TOWN)));
    // The two lists number Germany's regions differently, which doesn't matter.
    let of = |state: &str| town("DE", &["Kleindorf", state]);
    assert_eq!(at(&map, &of("Bayern")), Ok((49.1, 11.1, TOWN)));
    assert_eq!(at(&map, &of("Sachsen")), Err(Some("DE")));
    map.fetch_list("DE").await.unwrap();
    assert_eq!(at(&map, &of("Bayern")), Ok((49.1, 11.1, TOWN)));
    // The one the list of towns doesn't have, and either of the two.
    assert_eq!(at(&map, &of("Sachsen")), Ok((51.0, 13.5, TOWN)));
    assert_eq!(at(&map, &town("DE", &["Kleindorf"])), Err(None));
    // Everybody in Brazil writes a state in letters, and its list has the names.
    map.fetch_list("BR").await.unwrap();
    let sao_paulo = |state: &str| {
        let line = ["São Paulo - ", state].concat();
        at(&map, &written("BR", &["Rua Exemplo 5", &line]))
    };
    assert_eq!(sao_paulo("SP"), Ok((-23.6, -46.6, TOWN)));
    assert_eq!(sao_paulo("RJ"), Err(None));
}

/// A region is often written in another language than the list has it in, or in short.
#[tokio::test]
async fn a_region_no_list_has_leaves_only_a_town_that_is_clear_without_it() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let munich = Ok((48.1, 11.6, TOWN));
    let of = |name: &str, region: &str| at(&map, &town("DE", &[name, region]));
    assert_eq!(of("München", "Bavière"), munich);
    // There may be more by that name than the list of towns has.
    assert_eq!(of("Kleindorf", "Bavière"), Err(Some("DE")));
    map.fetch_list("DE").await.unwrap();
    assert_eq!(of("München", "Bavière"), munich);
    assert_eq!(of("Kleindorf", "Bavière"), Err(None));
    // "Südheim" is a village here, so what is said to be in it may be a quarter, and not the place far away.
    assert_eq!(of("Musterdorf", "Bavière"), Ok((49.0, 11.0, TOWN)));
    assert_eq!(of("Musterdorf", "Südheim"), Err(None));
    // But no large town is a quarter of a village.
    assert_eq!(of("München", "Südheim"), munich);
}

/// People write less of a region than its list, or a word more.
#[tokio::test]
async fn a_state_is_read_in_the_words_people_have_for_it() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let of = |name: &str, state: &str| at(&map, &town("DE", &[name, state]));
    assert_eq!(of("Neuburg", "Musterland"), Err(Some("DE")));
    map.fetch_list("DE").await.unwrap();
    // Not the hamlet of that name beside one called Musterland, nor the one called "Neuburg Musterland".
    let there = Ok((51.5, 10.5, TOWN));
    assert_eq!(of("Neuburg", "Musterland"), there);
    assert_eq!(of("Neuburg", "State of Musterland"), there);
    assert_eq!(of("Neuburg", "Freistaat Musterland"), there);
    // Some lists have one position for all of a wide municipality, and the towns of its state say where it is.
    assert_eq!(of("Weitort", "Weitland"), Ok((52.9, 8.0, TOWN)));
    // A county is where its postcodes are and no wider.
    assert_eq!(of("Nachbar", "Eckkreis"), Ok((50.0, 7.0, TOWN)));
    // And "Wisch" may be another than "Oben Wisch", so it is no reason against a large town.
    assert_eq!(of("Adorf", "Wisch"), Ok((47.9, 10.0, TOWN)));
    // These need no list.
    for bavaria in ["BY", "Bayern", "Bavaria"] {
        assert_eq!(of("Neuburg", bavaria), Ok((48.7, 11.2, TOWN)));
    }
    let perth = |state: &str| at(&map, &town("AU", &["Perth", state]));
    assert_eq!(perth("Tasmania"), Ok((-41.6, 147.2, TOWN)));
    assert_eq!(perth("WA"), Ok((-32.0, 115.9, TOWN)));
    for with_or_without in 0..2 {
        let line = written("BR", &["Rua Exemplo 50", "Campo Grande - MS"]);
        assert_eq!(
            at(&map, &line),
            Ok((-20.4, -54.6, TOWN)),
            "{with_or_without}"
        );
        map.fetch_list("BR").await.unwrap();
    }
    // Its list has the middle of the municipality, also for its postcode.
    let line = written("BR", &["Rua Exemplo 50", "Campo Grande - MS, 79002-000"]);
    assert_eq!(at(&map, &line), Ok((-20.4, -54.6, POSTCODE)));
    // A country that has no list at all.
    for state in ["Lagos State", "Example Region"] {
        let lagos = town("NG", &["Lagos", state]);
        assert_eq!(at(&map, &lagos), Ok((6.5, 3.4, TOWN)), "{state}");
    }
}

/// "Marbella, Málaga" is a town in the province of Málaga, and "Kreuzberg, Berlin" a quarter.
#[tokio::test]
async fn a_region_may_have_the_name_of_its_town() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let of = |name: &str| at(&map, &town("DE", &[name, "Großstadt"]));
    assert_eq!(of("Mittelstadt"), Ok((54.3, 10.1, TOWN)));
    // The only one of its name is another town's.
    assert_eq!(of("Viertel"), Err(Some("DE")));
    assert_eq!(at(&map, &town("DE", &["Viertel"])), Ok((48.2, 11.6, TOWN)));
}

/// Somebody who says no more than their state is not in a town of its name in another.
#[tokio::test]
async fn a_state_alone_is_no_town() {
    let (_dir, map) = with(&[lists::TOWNS, "DE"]).await;
    assert_eq!(at(&map, &town("US", &["Indiana"])), Err(None));
    let indiana = town("US", &["Indiana", "PA"]);
    assert_eq!(at(&map, &indiana), Ok((40.6, -79.2, TOWN)));
    let new_york = Ok((40.7, -74.0, TOWN));
    assert_eq!(at(&map, &town("US", &["New York"])), new_york);
    assert_eq!(at(&map, &town("DE", &["Hessen"])), Err(None));
    assert!(at(&map, &town("DE", &["Berlin"])).is_ok());
    // A large town isn't its state only because there is a "Neu Adorf".
    assert_eq!(at(&map, &town("DE", &["Adorf"])), Ok((47.9, 10.0, TOWN)));
}

/// Some places have what is in brackets after them in their name.
#[tokio::test]
async fn a_name_in_two_halves_is_one() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let oder = written("DE", &["Beispielstr. 5", "Frankfurt (Oder)"]);
    assert_eq!(at(&map, &oder), Ok((52.4, 14.6, TOWN)));
    let oder = town("DE", &["Frankfurt (Oder)"]);
    assert_eq!(at(&map, &oder), Ok((52.4, 14.6, TOWN)));
    // Two names that only stand beside each other are two.
    let two = town("DE", &["Frankfurt", "Oder"]);
    assert_eq!(at(&map, &two), Err(Some("DE")));
    // Unless a large town is called so.
    let reggio = town("IT", &["Reggio", "Calabria"]);
    assert_eq!(at(&map, &reggio), Ok((38.1, 15.7, TOWN)));
}

/// A list has the names a town once had beside its own, and those are often the names of others now.
#[tokio::test]
async fn a_town_called_so_goes_before_one_that_was() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let newtown = Ok((41.4, -73.3, TOWN));
    assert_eq!(at(&map, &town("US", &["Newtown", "CT"])), newtown);
    assert_eq!(at(&map, &town("US", &["Newtown"])), newtown);
    // Eighty times larger, and perhaps meant after all.
    assert_eq!(at(&map, &town("US", &["Franklin", "OH"])), Err(None));
    // Nine thousand times larger: whoever writes that name means the city.
    let bengaluru = Ok((13.0, 77.6, TOWN));
    assert_eq!(at(&map, &town("IN", &["Bangalore"])), bengaluru);
    // A name of its own in another language is as good as its own where no other town has it.
    assert_eq!(at(&map, &town("DE", &["München"])), Ok((48.1, 11.6, TOWN)));
    // The county of that name around it doesn't make the city one that is called so.
    map.fetch_list("US").await.unwrap();
    assert_eq!(at(&map, &town("US", &["Franklin", "OH"])), Err(None));
}

/// So "Seekreis" is no town for certain while there is a district by that name in another corner.
#[tokio::test]
async fn a_district_keeps_a_village_of_its_name_from_being_the_only_one() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    assert_eq!(at(&map, &town("DE", &["Seekreis"])), Ok((48.5, 12.9, TOWN)));
    map.fetch_list("DE").await.unwrap();
    assert_eq!(at(&map, &town("DE", &["Seekreis"])), Err(None));
    // And one without a town of its name is no town at all.
    assert_eq!(at(&map, &town("DE", &["Nurkreis"])), Err(None));
    assert_eq!(
        at(&map, &town("DE", &["Beispielau"])),
        Ok((48.9, 12.4, TOWN))
    );
}

#[tokio::test]
async fn a_country_that_is_one_town_is_placed_by_its_name_alone() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    for lines in [
        &[][..],
        &["5 Example Road"],
        &["Example Tower", "Lantau Island"],
    ] {
        assert_eq!(
            at(&map, &written("HK", lines)),
            Ok((22.3, 114.2, TOWN)),
            "{lines:?}"
        );
    }
    let road = written("DE", &["5 Example Road"]);
    assert_eq!(at(&map, &road), Err(Some("DE")));
}

/// The parts of the UK, known without its list. The village of Wales is in none of these.
#[tokio::test]
async fn a_part_of_the_uk_says_which_town_is_meant() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    let of = |towns: &[&str]| at(&map, &town("GB", towns));
    assert_eq!(of(&["Bangor", "Wales"]), Ok((53.2, -4.1, TOWN)));
    assert_eq!(of(&["Bangor", "Northern Ireland"]), Ok((54.7, -5.7, TOWN)));
    assert_eq!(of(&["Newport", "Wales"]), Ok((51.6, -3.0, TOWN)));
    // There may be a village.
    assert_eq!(of(&["Bangor", "Scotland"]), Err(Some("GB")));
    assert_eq!(of(&["Bangor"]), Err(None));
    assert_eq!(of(&["Wales"]), Err(None));
}

#[tokio::test]
async fn only_a_large_town_is_found_by_its_names_abroad() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    assert!(at(&map, &town("DE", &["Kleindorf"])).is_ok());
    // It may be a village, and those are in the country's list.
    let smallville = town("DE", &["Smallville"]);
    assert_eq!(at(&map, &smallville), Err(Some("DE")));
    map.fetch_list("DE").await.unwrap();
    assert_eq!(at(&map, &smallville), Err(None));
    // An airport's letters are no town's name.
    assert_eq!(at(&map, &town("PT", &["LIS"])), Err(Some("PT")));
}

/// The pin first, then the postcode, then the town; and which list to ask for when none of them could say.
#[tokio::test]
async fn the_most_exact_answers_and_what_is_missing_is_named() {
    let (_dir, map) = with(&[]).await;
    let mut home = parts("GB", "ZL6 1DR", &["Leeds"]);
    assert_eq!(at(&map, &home), Err(Some("GB")));
    // Its towns are in there too. An address without a country has no list to ask for.
    assert_eq!(at(&map, &parts("GB", "", &["Leeds"])), Err(Some("GB")));
    assert_eq!(at(&map, &parts("", "10115", &["Berlin"])), Err(None));
    map.fetch_list(lists::TOWNS).await.unwrap();
    assert_eq!(at(&map, &home), Ok((53.8, -1.6, TOWN)));
    map.fetch_list("GB").await.unwrap();
    assert_eq!(at(&map, &home), Ok((53.8, -1.6, POSTCODE)));
    home.pin = Position::new(10.0, 20.0, Precision::Building);
    assert_eq!(at(&map, &home), Ok((10.0, 20.0, Precision::Building)));
    // The answer is worked out each time: without the list it isn't there any more.
    home.pin = None;
    map.delete_lists().unwrap();
    assert_eq!(at(&map, &home), Err(Some("GB")));
}

/// Once the world's lists are here, only the countries that have a file of their own can still be missing.
#[tokio::test]
async fn a_country_the_world_has_no_postcodes_of_isnt_asked_for_again() {
    let (_dir, map) = with(&[]).await;
    let (france, uk) = (parts("FR", "75001", &[]), parts("GB", "ZL6 1DR", &[]));
    assert_eq!(at(&map, &france), Err(Some("FR")));
    // The world as it is here has Germany and Ireland alone.
    map.fetch_list(lists::WORLD).await.unwrap();
    assert_eq!(at(&map, &france), Err(None));
    assert_eq!(at(&map, &uk), Err(Some("GB")));
    assert!(at(&map, &parts("DE", "10115", &["Berlin"])).is_ok());
}

#[test]
fn numbers_that_are_nowhere_are_no_position() {
    for (lat, lon) in [
        (91.0, 0.0),
        (0.0, 181.0),
        (f64::NAN, 0.0),
        (0.0, f64::INFINITY),
    ] {
        assert!(Position::new(lat, lon, TOWN).is_none());
    }
    assert!(Position::new(-90.0, 180.0, TOWN).is_some());
}

#[test]
fn a_name_in_short_is_that_of_the_whole_place() {
    for (short, place, is_it) in [
        ("frankfurt a m", "frankfurt am main", true),
        ("freiburg i br", "freiburg im breisgau", true),
        ("st denis", "saint denis", true),
        ("st polten", "sankt polten", true),
        ("st denis", "saint denis en val", false),
        ("frankfurt a o", "frankfurt am main", false),
        ("bad", "bad homburg", false),
        ("a b", "am bach", false),
    ] {
        assert_eq!(is_short_for(short, place), is_it, "{short}");
    }
}

#[test]
fn a_name_in_a_text_is_whole_words() {
    assert!(says("10115 berlin", "berlin") && without_district("paris 01") == "paris");
    assert!(!says("berliner allee", "berlin") && !says("anywhere", ""));
    assert_eq!(without_district("01"), "");
}

/// A file that isn't a list of this PM's is as good as none.
#[test]
fn a_file_that_is_no_list_answers_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let path = lists::path_of(dir.path(), "GB");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    for bytes in [&b"a shopping list"[..], b""] {
        std::fs::write(&path, bytes).unwrap();
        let found = Lists::new(dir.path()).place(&parts("GB", "ZL6 1DR", &[]));
        assert!(found.position.is_none() && found.needs == Some("GB"));
        assert_eq!(std::fs::read(&path).unwrap(), bytes, "and it is left alone");
    }
}

/// What a photo taken there would say.
fn near(map: &MapData<ScriptedHops>, lat: f64, lon: f64) -> String {
    match map.with_lists(|lists| lists.towns_at(lat, lon)) {
        TownsAt::Near(towns) => towns,
        TownsAt::Nowhere => "nowhere".into(),
        TownsAt::Unknown => "no list".into(),
    }
}

#[tokio::test]
async fn a_position_is_by_the_town_it_is_in() {
    let (_dir, map) = with(&[lists::TOWNS]).await;
    assert_eq!(near(&map, 48.86, 2.34), "Paris, France");
    // A small one that Paris reaches as far as: whoever looks for either finds it.
    assert_eq!(near(&map, 48.945, 2.351), "Saint-Denis and Paris, France");
    // Among the houses of no town, the nearest. At sea and in the middle of nowhere, none.
    assert_eq!(near(&map, 48.55, 12.95), "Seekreis, Germany");
    assert_eq!(near(&map, 56.5, 3.2), "nowhere");
    assert_eq!(near(&map, -89.9, 179.9), "nowhere");
    // A name as it is written, and which of many a town in the United States is.
    assert_eq!(near(&map, -23.5, -46.6), "São Paulo, Brazil");
    assert_eq!(
        near(&map, 40.7, -74.0),
        "New York, NY, United States of America"
    );
    // No position at all.
    assert_eq!(near(&map, 91.0, 0.0), "nowhere");
    assert_eq!(near(&map, f64::NAN, 0.0), "nowhere");
}

#[tokio::test]
async fn a_position_has_no_town_without_a_list_that_names_them() {
    let (dir, map) = with(&["DE"]).await;
    assert_eq!(near(&map, 48.86, 2.34), "no list");
    map.fetch_list(lists::TOWNS).await.unwrap();
    assert!(map.named_towns().is_some() && !map.lists_to_get().contains(&lists::TOWNS));
    // As an older PM wrote it: addresses are still placed by it, and the person can get the new one.
    let old = Connection::open(lists::path_of(dir.path(), lists::TOWNS)).unwrap();
    old.execute_batch("ALTER TABLE towns DROP COLUMN called; PRAGMA user_version = 1;")
        .unwrap();
    drop(old);
    assert_eq!(near(&map, 48.86, 2.34), "no list");
    assert_eq!(at(&map, &town("FR", &["Paris"])), Ok((48.9, 2.4, TOWN)));
    assert!(map.named_towns().is_none() && map.lists_to_get().contains(&lists::TOWNS));
    map.fetch_list(lists::TOWNS).await.unwrap();
    assert_eq!(near(&map, 48.86, 2.34), "Paris, France");
}
