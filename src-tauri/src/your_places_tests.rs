// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's own places over a real store and made-up lists: two homes, an office, a town by the sea. Nobody
//! lives at any of these.

use rusqlite::Connection;

use super::*;
use crate::map_data::lists::TOWNS;
use crate::map_data::testing::serve_lists;
use crate::map_data::MapData;
use crate::mods::netfetch::fake::ScriptedHops;
use crate::people::address_text::wanted;

/// Leeds, in the lists.
const LEEDS: (f64, f64) = (53.8, -1.55);

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    (dir, conn)
}

fn at(lat: f64, lon: f64, exact: Exact) -> Whereabouts {
    Whereabouts { lat, lon, exact }
}

/// The map's lists: the towns', and the United Kingdom's postcodes.
async fn lists(names: &[&str]) -> (tempfile::TempDir, MapData<ScriptedHops>) {
    let dir = tempfile::tempdir().unwrap();
    let net = ScriptedHops::new();
    serve_lists(&net);
    let map = MapData::over(net, dir.path().to_path_buf());
    for name in names {
        map.fetch_list(name).await.unwrap();
    }
    (dir, map)
}

fn found(map: &MapData<ScriptedHops>, text: &str, spot: bool) -> LookedUp {
    map.with_lists(|lists| look_up(lists, text, &wanted(text), spot))
}

fn here(found: LookedUp) -> Whereabouts {
    match found {
        LookedUp::Here(at) => at,
        LookedUp::Needs(_) => panic!("needs a list"),
        LookedUp::Unknown => panic!("unknown"),
        LookedUp::NoTown => panic!("no town"),
    }
}

fn names(conn: &Connection) -> Vec<String> {
    let places = all(conn).unwrap();
    places.into_iter().map(|place| place.name).collect()
}

#[test]
fn a_position_is_read_as_maps_write_one_and_a_house_number_is_none() {
    for (text, lat, lon) in [
        ("55.9533, -3.1883", 55.9533, -3.1883),
        ("  (55.9533,-3.1883) ", 55.9533, -3.1883),
        ("55.9533 -3.1883", 55.9533, -3.1883),
        ("geo:55.9533,-3.1883", 55.9533, -3.1883),
        ("55.95330° N, 3.18830° W", 55.9533, -3.1883),
        ("33.8688° s; 151.2093° e", -33.8688, 151.2093),
    ] {
        assert!(position_in(text) == Some((lat, lon)), "{text}");
    }
    for text in [
        "",
        "12, 14",
        "Leeds",
        "12 Example Road, Leeds",
        "55.9533",
        "95.5, 3.2",
        "55.9533, 200.1",
        "55.9533, -3.1883, 15z",
        "-55.9533° N, 3.1883° W",
        "3.1883° W, 55.9533° N",
        "1.5 Example Street",
        "nan., inf.",
    ] {
        assert!(position_in(text).is_none(), "{text}");
    }
}

/// A postcode is as exact as the list has it, a pasted position is the spot, and without "the exact spot" either
/// is the town and no more.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pm_keeps_the_town_unless_the_person_wants_the_exact_spot() {
    let (_dir, map) = lists(&[TOWNS, "GB"]).await;
    let spot = here(found(&map, "53.8123, -1.5678", true));
    assert!(spot == at(53.8123, -1.5678, Exact::Spot));
    let town = here(found(&map, "53.8123, -1.5678", false));
    assert!(town == at(LEEDS.0, LEEDS.1, Exact::Town));
    let named = here(found(&map, "Leeds, United Kingdom", true));
    assert!(named == at(LEEDS.0, LEEDS.1, Exact::Town));
    let words = map.with_lists(|lists| town_of(lists, spot));
    assert_eq!(words.as_deref(), Some("Leeds, United Kingdom"));

    let code = here(found(&map, "1 Example Road, Leeds ZL6 1DR, UK", true));
    assert!(code.exact == Exact::Postcode);
    let of_it = here(found(&map, "1 Example Road, Leeds ZL6 1DR, UK", false));
    assert!(of_it == at(LEEDS.0, LEEDS.1, Exact::Town));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_pm_cant_place_says_why() {
    let (_dir, map) = lists(&[]).await;
    // A pasted position needs no list, unless only the town of it is to be kept.
    assert!(here(found(&map, "53.8123, -1.5678", true)).exact == Exact::Spot);
    let needs = found(&map, "53.8123, -1.5678", false);
    assert!(matches!(needs, LookedUp::Needs("")));
    assert!(matches!(
        found(&map, "Leeds", true),
        LookedUp::Needs(country) if country.is_empty()
    ));
    let (_dir, map) = lists(&[TOWNS]).await;
    assert!(matches!(
        found(&map, "Nowhere in Particular", true),
        LookedUp::Unknown
    ));
    // Far out at sea.
    assert!(matches!(
        found(&map, "-40.5, -120.5", false),
        LookedUp::NoTown
    ));
    assert!(here(found(&map, "-40.5, -120.5", true)).exact == Exact::Spot);
}

#[test]
fn places_are_added_changed_and_deleted_homes_first() {
    let (_dir, conn) = store();
    let here = at(53.8, -1.55, Exact::Spot);
    add(&conn, "  The   office ", Kind::Work, here, BY_HAND).unwrap();
    add(&conn, "allotment", Kind::Other, here, BY_HAND).unwrap();
    let flat = add(&conn, "Flat", Kind::Home, here, BY_HAND).unwrap();
    add(&conn, "Cottage", Kind::Home, here, "atlas.travel").unwrap();
    assert_eq!(names(&conn), ["Cottage", "Flat", "The office", "allotment"]);

    change(&conn, flat, "Old flat", Kind::Other, None).unwrap();
    let now = one(&conn, flat).unwrap();
    assert_eq!((now.name.as_str(), now.kind), ("Old flat", Kind::Other));
    assert!(now.at == here && now.confirmed);
    // A new position is the person's word, whoever offered the first.
    let cottage = all(&conn).unwrap()[0].id;
    let moved = at(48.85, 2.35, Exact::Town);
    change(&conn, cottage, "Cottage", Kind::Home, Some(moved)).unwrap();
    let now = one(&conn, cottage).unwrap();
    assert!(now.at == moved);
    assert_eq!(now.source, BY_HAND);

    delete(&conn, cottage).unwrap();
    assert!(change(&conn, cottage, "Cottage", Kind::Home, None).is_err());
    assert_eq!(names(&conn), ["The office", "allotment", "Old flat"]);
}

#[test]
fn a_name_is_one_short_line() {
    assert_eq!(name_of(" Grandma's \n house ").unwrap(), "Grandma's house");
    for name in ["", "  ", "a\u{202e}b", &"x".repeat(NAME_MAX + 1)] {
        assert!(name_of(name).is_err(), "{name:?}");
    }
    assert!(where_of(" ").is_err());
    assert!(where_of(&"x".repeat(301)).is_err());
}

#[test]
fn joined_places_keep_one_name_the_home_and_the_more_exact_position() {
    let (_dir, conn) = store();
    let (town, spot) = (at(53.8, -1.55, Exact::Town), at(53.81, -1.56, Exact::Spot));
    let keep = add(&conn, "Mum's", Kind::Other, town, BY_HAND).unwrap();
    let gone = add(&conn, "Home 2", Kind::Home, spot, "atlas.travel").unwrap();
    join(&conn, keep, gone).unwrap();
    let left = all(&conn).unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!((left[0].id, left[0].name.as_str()), (keep, "Mum's"));
    assert_eq!(left[0].kind, Kind::Home);
    assert!(left[0].at == spot);
    assert_eq!(left[0].source, "atlas.travel");

    // Of two that are known as well, the one that stays is where it was.
    let other = add(
        &conn,
        "Again",
        Kind::Work,
        at(1.5, 2.5, Exact::Spot),
        BY_HAND,
    )
    .unwrap();
    join(&conn, keep, other).unwrap();
    let left = all(&conn).unwrap();
    assert!(left[0].at == spot && left[0].kind == Kind::Home);
    assert!(join(&conn, keep, keep).is_err());
    assert!(join(&conn, keep, other).is_err());
    assert_eq!(
        all(&conn).unwrap().len(),
        1,
        "a join that fails leaves both"
    );
}

#[test]
fn there_is_an_end_to_the_list() {
    let (_dir, conn) = store();
    conn.execute(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) \
         INSERT INTO own_places(name, kind, lat, lon, exact, source, confirmed) \
         SELECT 'Place ' || i, 'other', 1, 1, 'town', 'you', 1 FROM n",
        [MOST as i64],
    )
    .unwrap();
    let more = add(
        &conn,
        "More",
        Kind::Other,
        at(1.0, 1.0, Exact::Town),
        BY_HAND,
    );
    assert!(more.unwrap_err().to_string().contains("500"));
}

/// A mod's place is known where one is already, a few doors on too, and a town where any place in it is. Another spot
/// in a town the person gave a name isn't.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_on_the_list_already_is_known_again() {
    let (_store, conn) = store();
    let (_dir, map) = lists(&[TOWNS]).await;
    let home = at(53.8123, -1.5678, Exact::Spot);
    add(&conn, "Home", Kind::Home, home, BY_HAND).unwrap();
    map.with_lists(|lists| {
        let have: Vec<_> = (all(&conn).unwrap().into_iter())
            .map(|place| {
                let town = town_of(lists, place.at);
                (place, town)
            })
            .collect();
        let mut is_known = |lat: f64, lon: f64, exact: Exact| {
            let offered = at(lat, lon, exact);
            let town = town_of(lists, offered);
            known(&have, offered, town.as_ref()).map(|place| place.name.clone())
        };
        let home = Some("Home".to_owned());
        assert_eq!(is_known(53.8123, -1.5678, Exact::Spot), home);
        assert_eq!(is_known(53.8135, -1.5668, Exact::Spot), home);
        assert_eq!(is_known(53.8223, -1.5678, Exact::Spot), None);
        assert_eq!(is_known(LEEDS.0, LEEDS.1, Exact::Town), home);
        // Across the line where the day changes, two places side by side are still beside each other.
        assert_eq!(is_known(-40.5, -120.5, Exact::Town), None);
    });
    let (_store, conn) = store();
    add(
        &conn,
        "Atoll",
        Kind::Other,
        at(-16.8, 179.9999, Exact::Spot),
        BY_HAND,
    )
    .unwrap();
    let have: Vec<_> = all(&conn).unwrap().into_iter().map(|p| (p, None)).collect();
    assert!(known(&have, at(-16.8, -179.9999, Exact::Spot), None).is_some());
}

/// All that were ticked are kept, as from the mod, or none of them is.
#[test]
fn a_mods_places_are_kept_together_and_say_where_they_came_from() {
    let (_dir, conn) = store();
    let here = at(53.8, -1.55, Exact::Spot);
    let ticked = [
        ("Home".to_owned(), Kind::Home, here),
        (
            "The office".to_owned(),
            Kind::Work,
            at(53.9, -1.5, Exact::Spot),
        ),
    ];
    add_offered(&conn, "atlas.travel", &ticked).unwrap();
    let places = all(&conn).unwrap();
    assert!((places.iter()).all(|place| place.source == "atlas.travel" && place.confirmed));
    assert_eq!(names(&conn), ["Home", "The office"]);
    let bad = [
        ("Allotment".to_owned(), Kind::Other, here),
        ("  ".to_owned(), Kind::Other, here),
    ];
    assert!(add_offered(&conn, "atlas.travel", &bad).is_err());
    assert_eq!(names(&conn), ["Home", "The office"]);
}

/// The list is read and written here, asked for by Teach's commands and by the one call of a map, and named by no
/// module that reaches a model, the network or a log. By the text of every source file.
#[test]
fn nothing_else_in_pm_reads_the_places() {
    fn sources(dir: &std::path::Path, into: &mut Vec<(String, String)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, into);
            } else if path.extension().is_some_and(|e| e == "rs") {
                let root = concat!(env!("CARGO_MANIFEST_DIR"), "/src/");
                let name = path.to_string_lossy().replace('\\', "/");
                let name = name.replace(&root.replace('\\', "/"), "");
                into.push((name, std::fs::read_to_string(&path).unwrap()));
            }
        }
    }
    let mut all = Vec::new();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    sources(&root, &mut all);
    assert!(all.len() > 100);
    let naming = |words: &[&str]| -> Vec<&str> {
        let mut names: Vec<&str> = (all.iter())
            .filter(|(_, text)| {
                // A word of its own: "known places" is another.
                let stands = |(at, _): (usize, &str)| {
                    !text[..at].ends_with(|before: char| before.is_ascii_alphanumeric())
                };
                (words.iter()).any(|word| text.match_indices(word).any(stands))
            })
            .map(|(name, _)| name.as_str())
            .filter(|name| !name.ends_with("_tests.rs"))
            .collect();
        names.sort_unstable();
        names
    };
    assert_eq!(
        naming(&[concat!("your", "_places::"), concat!("your", "_places;")]),
        [
            "commands/mod.rs",
            "commands/your_places.rs",
            "lib.rs",
            "mods/api/own_place_calls.rs"
        ]
    );
    // The Developer tab counts them and shows no name and no position, and the migrations make the table.
    assert_eq!(
        naming(&[concat!("own", "_places")]),
        [
            "commands/your_places.rs",
            "commands_dev.rs",
            "db/migrations.rs",
            "db/mod.rs",
            "lib.rs",
            "your_places.rs"
        ]
    );
    // None of the three says anything aloud, and no type that holds a position can be printed.
    for file in [
        "your_places.rs",
        "commands/your_places.rs",
        "mods/api/own_place_calls.rs",
    ] {
        let text = &all.iter().find(|(name, _)| name == file).unwrap().1;
        for word in ["println!", "log::", "tracing", "dbg!"] {
            assert!(!text.contains(word), "{file}: {word}");
        }
        for (before, _) in text
            .match_indices("struct Whereabouts")
            .chain(text.match_indices("struct OwnPlace"))
            .chain(text.match_indices("struct Offer"))
            .chain(text.match_indices("struct Ticked"))
            .chain(text.match_indices("enum LookedUp"))
        {
            let above = &text[text[..before].rfind("}\n").unwrap_or(0)..before];
            assert!(!above.contains("Debug"), "{file}");
        }
    }
}

/// What PM says when something is wrong names no place and no position.
#[test]
fn an_error_says_nothing_of_the_place() {
    let (_dir, conn) = store();
    let secret = at(53.8123, -1.5678, Exact::Spot);
    let id = add(&conn, "Hideout", Kind::Home, secret, BY_HAND).unwrap();
    let long = "Hideout ".repeat(50);
    let mut said = vec![
        name_of(&long).unwrap_err(),
        where_of(&long).unwrap_err(),
        join(&conn, id, 999).unwrap_err(),
        change(&conn, 999, "Hideout", Kind::Home, Some(secret)).unwrap_err(),
    ];
    conn.execute_batch("DROP TABLE own_places").unwrap();
    said.push(add(&conn, "Hideout", Kind::Home, secret, BY_HAND).unwrap_err());
    for error in said {
        let words = [error.to_string(), format!("{error:?}")].concat();
        for leak in ["Hideout", "53.8", "1.56"] {
            assert!(!words.contains(leak), "{words}");
        }
    }
}

/// Every command is the main window's and the list's owner's. Only the first answers an account that joined the vault,
/// and says no more than that the list isn't theirs.
#[test]
fn every_command_is_the_main_windows_and_the_owners() {
    let source = include_str!("commands/your_places.rs");
    let commands: Vec<_> = (source.split("#[tauri::command]").skip(1))
        .map(|chunk| chunk.split("\n}\n").next().unwrap())
        .collect();
    assert_eq!(commands.len(), 7);
    let (asks, others) = commands.split_first().unwrap();
    assert!(asks.contains("fn get_own_places"));
    assert!(asks.contains("require_main_window(&window)?;"));
    assert!(asks.contains("owns_vault(&app).then(|| views(&app))"));
    for command in others {
        assert!(
            command.contains("{\n    require_own_list(&window, &app)?;")
                || command.contains("{\n    on_list(window, app, "),
            "{command}"
        );
    }
    let helper = source.split("async fn on_list(").nth(1).unwrap();
    let helper = helper.split_once("{\n").unwrap().1.trim_start();
    assert!(helper.starts_with("require_own_list(&window, &app)?;"));
}
