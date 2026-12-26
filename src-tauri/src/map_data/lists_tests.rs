// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The lists of postcodes and towns: asked for once, by one press, and kept only when they are whole. The
//! lists here are made up, in GeoNames' format, and the site is scripted: nothing is asked of anyone.

use std::sync::Arc;
use std::time::Duration;

use super::super::testing::{country_line, serve_lists, town_line, zipped, LISTS};
use super::*;
use crate::mods::netfetch::fake::{reply, ScriptedHops};
use crate::mods::netfetch::FetchError;

/// For `assert_eq!`, here alone.
impl std::fmt::Debug for Trouble {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.words())
    }
}

type Scripted = MapData<ScriptedHops>;

fn map() -> (tempfile::TempDir, Arc<Scripted>) {
    let dir = tempfile::tempdir().unwrap();
    let map = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    serve_lists(map.net());
    (dir, Arc::new(map))
}

fn urls(map: &Scripted) -> Vec<String> {
    map.net().seen().into_iter().map(|s| s.url).collect()
}

fn names(map: &Scripted) -> Vec<String> {
    map.lists().into_iter().map(|list| list.name).collect()
}

/// Every file under the map's folder, by its own name.
fn files(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> = fs::read_dir(folder(dir))
        .into_iter()
        .flatten()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[tokio::test]
async fn a_press_asks_geonames_for_that_one_file_and_says_nothing_else() {
    let (dir, map) = map();
    assert!(map.lists().is_empty() && urls(&map).is_empty());
    for (name, path) in [
        ("GB", "/export/zip/GB_full.csv.zip"),
        ("DE", "/export/zip/DE.zip"),
        (TOWNS, "/export/dump/cities500.zip"),
    ] {
        let before = map.net().seen().len();
        map.fetch_list(name).await.unwrap();
        let seen = map.net().seen().split_off(before);
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].url, format!("https://{LISTS}{path}"));
        assert!(seen[0].body.is_none());
        // Who asks is the program, with nothing about whose computer it is or why.
        let headers: Vec<&str> = seen[0].headers.iter().map(|(n, _)| n.as_str()).collect();
        assert!(
            headers.iter().all(|n| n.eq_ignore_ascii_case("user-agent")),
            "{headers:?}"
        );
    }
    assert_eq!(names(&map), ["DE", "GB", "towns"]);
    assert!(map.list_bytes() > 0);
    assert_eq!(files(dir.path()), ["DE.db", "GB.db", "towns.db"]);
    // Not the map's switch, nor is there anything of the map.
    assert!(!map.streaming());
    map.delete_list("GB").unwrap();
    map.delete_list("GB").unwrap();
    assert_eq!(names(&map), ["DE", "towns"]);
}

#[tokio::test]
async fn only_a_country_or_the_towns_can_be_asked_for() {
    let (_dir, map) = map();
    for name in ["", "gb", "GBR", "../x", "G/", "towns2", "allCountries"] {
        assert_eq!(map.fetch_list(name).await, Err(Trouble::NoSuchList));
        map.delete_list(name).unwrap();
    }
    assert_eq!(map.net().looked_up().len(), 0);
}

/// Nothing half made is ever there to be looked in, and what was there before stays.
#[tokio::test]
async fn what_isnt_a_whole_list_leaves_the_one_that_is_here() {
    let (dir, map) = map();
    map.fetch_list("GB").await.unwrap();
    let was = fs::read(path_of(dir.path(), "GB")).unwrap();
    let good = country_line("GB", "ZZ1 1AA", "Exampleton", ["", "", ""], 48.0, -12.0);
    let mostly_bad = [good.as_str(), "GB\tZZ1", "not a line at all"].join("\n");
    let mut damaged = zipped("GB_full.txt", &good.repeat(200));
    let middle = damaged.len() / 3;
    damaged[middle] ^= 0xff;
    let answers = [
        (reply(200, &[], b"<!doctype html>"), Trouble::Site),
        (
            reply(200, &[], &zipped("GB_full.txt", &mostly_bad)),
            Trouble::Site,
        ),
        (reply(200, &[], &zipped("GB_full.txt", "")), Trouble::Site),
        (reply(200, &[], &damaged), Trouble::Site),
        // Another country's: whoever sent it, it isn't what was asked for.
        (
            reply(200, &[], &zipped("DE.txt", &good.replace("GB\t", "DE\t"))),
            Trouble::Site,
        ),
        (reply(404, &[], b"none"), Trouble::NoSuchList),
        (reply(500, &[], b"ZZ1 1AA"), Trouble::Site),
        (
            reply(302, &[("Location", "https://example.org/GB.zip")], b""),
            Trouble::Site,
        ),
    ];
    for (answer, trouble) in answers {
        map.net().answer(move |_| Ok(answer.clone()));
        assert_eq!(map.fetch_list("GB").await, Err(trouble));
        assert_eq!(files(dir.path()), ["GB.db"], "{trouble:?}");
    }
    for fault in [FetchError::Unavailable, FetchError::Timeout] {
        map.net().answer(move |_| Err(fault));
        assert_eq!(map.fetch_list("GB").await, Err(Trouble::Network));
    }
    assert!(fs::read(path_of(dir.path(), "GB")).unwrap() == was);
    assert!(map.list_on_its_way().is_none());
}

/// A few lines PM can't read are left out, and don't cost the rest.
#[tokio::test]
async fn a_few_bad_lines_are_left_out() {
    let (dir, map) = map();
    let lines = [
        &country_line("GB", "ZZ1 1AA", "Exampleton", ["", "", ""], 48.0, -12.0),
        &country_line("GB", "ZZ1 1AB", "Exampleton", ["", "", ""], 48.0, -12.0),
        &country_line("GB", "ZZ1 1AC", "Exampleton", ["", "", ""], 91.0, -12.0),
        "GB\tshort",
        "",
        &country_line("GB", "ZZ1 1AD", "Exampleton", ["", "", ""], 48.0, -12.0),
    ]
    .join("\n");
    map.net()
        .answer(move |_| Ok(reply(200, &[], &zipped("GB_full.txt", &lines))));
    map.fetch_list("GB").await.unwrap();
    let conn = Connection::open(path_of(dir.path(), "GB")).unwrap();
    let codes: i64 = conn
        .query_row("SELECT count(*) FROM codes", [], |r| r.get(0))
        .unwrap();
    // The three, and the first half they share.
    assert_eq!(codes, 4);
}

/// The page beside a list in its zip isn't the list, whichever comes first.
#[test]
fn the_list_in_a_zip_is_its_largest_file() {
    let dir = tempfile::tempdir().unwrap();
    let line = country_line("GB", "ZZ1 1AA", "Exampleton", ["", "", ""], 48.0, -12.0);
    let mut both = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    for (name, text) in [("readme.txt", "About it."), ("GB.txt", line.as_str())] {
        both.start_file(name, options).unwrap();
        std::io::Write::write_all(&mut both, text.as_bytes()).unwrap();
    }
    let both = both.finish().unwrap().into_inner();
    build(&both, "GB", &dir.path().join("a"), || false).unwrap();
}

#[tokio::test(start_paused = true)]
async fn one_at_a_time_and_a_stop_ends_it() {
    let (dir, map) = map();
    map.net().send_takes(Duration::from_secs(5));
    let going = {
        let map = Arc::clone(&map);
        tokio::spawn(async move { map.fetch_list("GB").await })
    };
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(map.list_on_its_way().as_deref(), Some("GB"));
    assert_eq!(map.fetch_list("DE").await, Err(Trouble::Busy));
    map.stop_lists();
    assert_eq!(going.await.unwrap(), Err(Trouble::Stopped));
    assert!(map.list_on_its_way().is_none());
    assert!(files(dir.path()).is_empty());
}

/// "Remove PM data" and the last map mod's uninstall: nothing of them is left, and one that was on its way
/// brings nothing back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forgetting_the_map_takes_the_lists_and_stops_the_one_that_is_coming() {
    let (dir, map) = map();
    map.fetch_list("DE").await.unwrap();
    map.set_streets(true).unwrap();
    map.net().send_takes(Duration::from_millis(400));
    let going = {
        let map = Arc::clone(&map);
        tokio::spawn(async move { map.fetch_list("GB").await })
    };
    tokio::time::sleep(Duration::from_millis(100)).await;
    let forgotten = {
        let map = Arc::clone(&map);
        tokio::task::spawn_blocking(move || map.forget().is_nothing())
    };
    assert!(forgotten.await.unwrap());
    assert_eq!(going.await.unwrap(), Err(Trouble::Stopped));
    assert!(!*map.streets().borrow(), "town level again");
    assert!(fs::read_dir(dir.path()).unwrap().next().is_none());
}

/// Windows deletes no file that is open, so the lists go only once nothing writes one. What is on its way
/// here is held up by the test itself.
#[test]
fn the_lists_are_deleted_once_the_one_that_is_being_made_has_ended() {
    let (dir, map) = map();
    fs::create_dir_all(folder(dir.path())).unwrap();
    for name in ["GB.part", "DE.db"] {
        fs::write(folder(dir.path()).join(name), "x").unwrap();
    }
    let stops = map.desk.stops.subscribe();
    let being_made = map.desk.claim("GB").unwrap();
    let forgetting = {
        let map = Arc::clone(&map);
        std::thread::spawn(move || map.forget().is_nothing())
    };
    std::thread::sleep(Duration::from_millis(200));
    assert!(stops.has_changed().unwrap(), "it is asked to stop");
    assert_eq!(files(dir.path()), ["DE.db", "GB.part"], "and waited for");
    drop(being_made);
    assert!(forgetting.join().unwrap());
    assert!(files(dir.path()).is_empty());
}

/// Whoever asked for a list may be gone while its file is still being written.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_list_is_on_its_way_until_its_file_is_in_its_place() {
    let (dir, map) = map();
    let held = Arc::clone(&map.shelf);
    let (go, wait) = std::sync::mpsc::channel::<()>();
    let (has, there) = std::sync::mpsc::channel::<()>();
    let holder = std::thread::spawn(move || {
        let _files = held.files();
        has.send(()).unwrap();
        let _ = wait.recv();
    });
    there.recv().unwrap();
    let going = {
        let map = Arc::clone(&map);
        tokio::spawn(async move { map.fetch_list("GB").await })
    };
    // Built, and in line for the files.
    while files(dir.path()).is_empty() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    going.abort();
    assert!(going.await.is_err());
    assert_eq!(map.list_on_its_way().as_deref(), Some("GB"));
    go.send(()).unwrap();
    holder.join().unwrap();
    while map.list_on_its_way().is_some() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(files(dir.path()), ["GB.db"]);
}

/// One file that can't be deleted doesn't keep the others, and is said.
#[test]
fn a_list_that_cant_be_deleted_is_said_and_the_others_go() {
    let (dir, map) = map();
    // `remove_file` refuses a folder, as it does a file another program has open on Windows.
    fs::create_dir_all(folder(dir.path()).join("FR.db")).unwrap();
    for name in ["DE.db", "GB.db", "towns.db"] {
        fs::write(folder(dir.path()).join(name), "x").unwrap();
    }
    let left = map.forget();
    assert!(left.kept && !left.is_nothing());
    assert_eq!(files(dir.path()), ["FR.db"]);
}

/// The lists are closed before anyone else has the files.
#[test]
fn the_lists_are_closed_before_the_files_are_let_go_of() {
    let (_dir, map) = map();
    let (said, heard) = std::sync::mpsc::channel();
    let shelf = Arc::clone(&map.shelf);
    map.with_lists(|lists| {
        lists.on_close = Some(Box::new(move || {
            let (free, is_free) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                drop(shelf.files());
                let _ = free.send(());
            });
            said.send(is_free.recv_timeout(Duration::from_millis(200)).is_err())
                .unwrap();
        }));
    });
    assert!(heard.recv().unwrap(), "still held");
}

/// With people on the map, whoever placed them is named beside the map's own credit.
#[tokio::test]
async fn the_lists_that_are_here_say_which_credit_applies() {
    let (_dir, map) = map();
    assert_eq!(map.places_credit(), None);
    map.fetch_list("DE").await.unwrap();
    let geonames = "Places: GeoNames, CC BY 4.0";
    assert_eq!(map.places_credit().as_deref(), Some(geonames));
    map.fetch_list("GB").await.unwrap();
    let both = map.places_credit().unwrap();
    assert!(both.starts_with(geonames) && both.contains("Royal Mail copyright"));
}

/// Asked to stop between the last byte and its place: the list that was made is let go of.
#[test]
fn a_list_that_is_no_longer_wanted_isnt_finished() {
    let dir = tempfile::tempdir().unwrap();
    let line = town_line("Exampleton", "", "GB", "ENG", 48.0, -12.0, 900);
    let to = dir.path().join("a");
    let made = build(&zipped("cities500.txt", &line), TOWNS, &to, || true);
    assert_eq!(made, Err(Trouble::Stopped));
}

#[test]
fn what_a_crash_left_of_a_list_goes_and_the_lists_stay() {
    let (dir, map) = map();
    fs::create_dir_all(folder(dir.path())).unwrap();
    for name in ["GB.part", "GB.db"] {
        fs::write(folder(dir.path()).join(name), "x").unwrap();
    }
    map.tidy(None);
    assert_eq!(files(dir.path()), ["GB.db"]);
}

/// After "remove PM completely" the folder is gone, and PM, still running, doesn't bring it back.
#[tokio::test]
async fn a_list_never_makes_pms_own_folder() {
    let (dir, map) = map();
    fs::remove_dir_all(dir.path()).unwrap();
    assert_eq!(map.fetch_list("GB").await, Err(Trouble::Disk));
    assert!(!dir.path().exists());
}
