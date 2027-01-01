// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The lists of postcodes and towns: asked for only by a press, one after another, and kept only when they
//! are whole. The lists here are made up, in GeoNames' format, and the site is scripted: nothing is asked of
//! anyone.

use std::sync::Arc;
use std::time::Duration;

use tokio::task::JoinHandle;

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
        (WORLD, "/export/zip/allCountries.zip"),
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
    assert_eq!(names(&map), ["DE", "GB", "IE", "towns", "world"]);
    assert!(map.list_bytes() > 0);
    assert_eq!(files(dir.path()).len(), 5);
    // Not the map's switch, nor is there anything of the map.
    assert!(!map.streaming());
    map.delete_lists().unwrap();
    map.delete_lists().unwrap();
    assert!(names(&map).is_empty());
}

#[tokio::test]
async fn only_a_country_or_the_towns_can_be_asked_for() {
    let (_dir, map) = map();
    for name in ["", "gb", "GBR", "../x", "G/", "towns2", "allCountries"] {
        assert_eq!(map.fetch_list(name).await, Err(Trouble::NoSuchList));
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
    assert!(map.lists_on_their_way().is_empty());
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

/// Press once for these lists, as the command does: each waits its turn by itself.
fn press(map: &Arc<Scripted>, names: &[&str]) -> Vec<JoinHandle<Result<(), Trouble>>> {
    map.want_lists(names.iter().copied())
        .into_iter()
        .map(|list| {
            let map = Arc::clone(map);
            tokio::spawn(async move { map.bring_list(list).await })
        })
        .collect()
}

fn missed(map: &Scripted) -> Vec<(String, &'static str)> {
    let missed = map.lists_missed();
    missed.into_iter().map(|m| (m.name, m.why)).collect()
}

/// One press for four: they come one after another, one that doesn't come keeps none of the others, and it is
/// said until it is asked for again.
#[tokio::test(start_paused = true)]
async fn the_lists_of_one_press_come_one_after_another_and_a_failure_stops_none() {
    let (dir, map) = map();
    map.net().send_takes(Duration::from_secs(5));
    // GeoNames has nothing for France here.
    let going = press(&map, &["DE", "FR", "nowhere", "GB", TOWNS]);
    assert_eq!(going.len(), 4);
    let line = |map: &Scripted| map.lists_on_their_way();
    assert_eq!(line(&map), ["DE", "FR", "GB", "towns"]);
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert_eq!(urls(&map).len(), 1, "one at a time");
    // Pressed for once more while they are in line: nobody loses their place, or has two.
    assert!(press(&map, &["GB", "DE"]).is_empty());
    let mut went = Vec::new();
    for one in going {
        went.push(one.await.unwrap());
    }
    assert_eq!(went, [Ok(()), Err(Trouble::NoSuchList), Ok(()), Ok(())]);
    assert!(line(&map).is_empty());
    let files_asked: Vec<_> = urls(&map)
        .iter()
        .map(|url| url.rsplit('/').next().unwrap().to_owned())
        .collect();
    assert_eq!(
        files_asked,
        ["DE.zip", "FR.zip", "GB_full.csv.zip", "cities500.zip"]
    );
    assert_eq!(files(dir.path()), ["DE.db", "GB.db", "towns.db"]);
    assert_eq!(
        missed(&map),
        [("FR".to_owned(), Trouble::NoSuchList.words())]
    );
    let again = press(&map, &["FR"]);
    assert!(missed(&map).is_empty(), "not while it is tried again");
    for one in again {
        assert_eq!(one.await.unwrap(), Err(Trouble::NoSuchList));
    }
    assert_eq!(missed(&map).len(), 1);
    map.delete_lists().unwrap();
    assert!(missed(&map).is_empty());
}

/// While its trouble is written down it is still in the line, or the window would find neither. That holds for one
/// that didn't arrive, and for one that did and can't be used.
#[tokio::test]
async fn a_list_that_doesnt_come_is_said_before_the_next_has_its_turn() {
    let no_list = Ok(reply(200, &[], b"<!doctype html>"));
    for (answer, trouble) in [
        (Err(FetchError::Unavailable), Trouble::Network),
        (no_list, Trouble::Site),
    ] {
        let (_dir, map) = map();
        map.net().answer(move |_| answer.clone());
        let turns = map.want_lists(["GB", "DE"]);
        let [gb, de]: [ListTurn; 2] = turns.try_into().ok().unwrap();
        let watched = Arc::clone(&map);
        let next = tokio::spawn(async move {
            assert!(de.0.comes().await);
            missed(&watched)
        });
        assert_eq!(map.bring_list(gb).await, Err(trouble));
        assert_eq!(next.await.unwrap(), [("GB".to_owned(), trouble.words())]);
    }
}

/// The person stops them: the one that comes and those that wait. What is here stays, and no trouble is said.
#[tokio::test(start_paused = true)]
async fn all_that_are_on_their_way_are_stopped_and_what_is_here_stays() {
    let (dir, map) = map();
    map.fetch_list("DE").await.unwrap();
    map.net().send_takes(Duration::from_secs(5));
    let going = press(&map, &["GB", TOWNS]);
    tokio::time::sleep(Duration::from_secs(1)).await;
    map.stop_lists();
    for one in going {
        assert_eq!(one.await.unwrap(), Err(Trouble::Stopped));
    }
    assert_eq!(files(dir.path()), ["DE.db"]);
    assert_eq!(urls(&map).len(), 2, "nobody was asked for the towns");
    assert!(missed(&map).is_empty(), "their own press is no trouble");
}

/// "Delete" while some are on their way: all are gone, and none comes back with what was asked for.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lists_that_are_deleted_arent_downloaded_any_more() {
    let (dir, map) = map();
    map.fetch_list("GB").await.unwrap();
    map.net().send_takes(Duration::from_millis(400));
    let going = press(&map, &["DE", TOWNS]);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let deleting = Arc::clone(&map);
    tokio::task::spawn_blocking(move || deleting.delete_lists().unwrap())
        .await
        .unwrap();
    for one in going {
        assert_eq!(one.await.unwrap(), Err(Trouble::Stopped));
    }
    assert!(files(dir.path()).is_empty() && map.lists_on_their_way().is_empty());
}

/// One press gets the whole world, in five files, and says of no country that somebody is known there. The next
/// press gets what is still lacking.
#[tokio::test]
async fn a_press_gets_everything_that_isnt_here() {
    let (_dir, map) = map();
    assert_eq!(map.lists_to_get(), ALL);
    let waiting = map.want_lists([TOWNS]);
    assert_eq!(map.lists_to_get(), ["world", "GB", "NL", "CA"], "not twice");
    drop(waiting);
    for (name, went) in ALL.into_iter().zip([
        Ok(()),
        Ok(()),
        Ok(()),
        // Neither is among the lists here.
        Err(Trouble::NoSuchList),
        Err(Trouble::NoSuchList),
    ]) {
        assert_eq!(map.fetch_list(name).await, went, "{name}");
    }
    assert_eq!(map.lists_to_get(), ["NL", "CA"]);
}

/// A country's database out of the world's file is the same as out of its own.
#[tokio::test]
async fn the_worlds_file_makes_a_list_of_each_country() {
    let (dir, map) = map();
    let rows = |name: &str| {
        let conn = Connection::open(path_of(dir.path(), name)).unwrap();
        ["codes", "places", "spots", "areas"].map(|table| {
            let sql = ["SELECT count(*) FROM ", table].concat();
            conn.query_row(&sql, [], |r| r.get::<_, i64>(0)).unwrap()
        })
    };
    let mut alone = Vec::new();
    for name in ["DE", "IE"] {
        map.fetch_list(name).await.unwrap();
        alone.push(rows(name));
    }
    map.delete_lists().unwrap();
    map.fetch_list(WORLD).await.unwrap();
    assert_eq!(files(dir.path()), ["DE.db", "IE.db", "world.db"]);
    assert_eq!([rows("DE"), rows("IE")].as_slice(), alone);
    assert!(alone.iter().all(|counts| counts[0] > 0));
}

/// A file that goes on after another country with one it had before would leave half of that one out.
#[tokio::test]
async fn a_world_that_isnt_in_order_or_isnt_whole_leaves_what_is_here() {
    let (dir, map) = map();
    let line =
        |country: &str| country_line(country, "10115", "Exampleton", ["", "", ""], 48.0, 12.0);
    let line = |country: &str| line(country).trim_end().to_owned();
    let answer = |lines: &[String]| {
        let zip = zipped("allCountries.txt", &lines.join("\n"));
        map.net().answer(move |_| Ok(reply(200, &[], &zip)));
    };
    // A bad line in the middle of a country doesn't end it.
    let bad = || "DE\tshort".to_owned();
    answer(&[line("DE"), bad(), line("DE"), line("FR"), line("DE")]);
    assert_eq!(map.fetch_list(WORLD).await, Err(Trouble::Site));
    assert!(files(dir.path()).is_empty(), "and nothing half made");
    answer(&[line("DE"), bad(), "what".to_owned(), line("DE"), line("FR")]);
    map.fetch_list(WORLD).await.unwrap();
    let was = fs::read(path_of(dir.path(), "FR")).unwrap();
    answer(&[line("FR"), bad(), bad(), bad()]);
    assert_eq!(map.fetch_list(WORLD).await, Err(Trouble::Site));
    assert_eq!(files(dir.path()), ["DE.db", "FR.db", "world.db"]);
    assert!(fs::read(path_of(dir.path(), "FR")).unwrap() == was);
}

/// "Remove PM data" and the last map mod's uninstall: nothing of them is left, and one that was on its way
/// brings nothing back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forgetting_the_map_takes_the_lists_and_stops_the_one_that_is_coming() {
    let (dir, map) = map();
    map.fetch_list("DE").await.unwrap();
    map.set_streets(true).unwrap();
    map.net().send_takes(Duration::from_millis(400));
    let going = press(&map, &["GB", TOWNS]);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let forgotten = {
        let map = Arc::clone(&map);
        tokio::task::spawn_blocking(move || map.forget().is_nothing())
    };
    assert!(forgotten.await.unwrap());
    for one in going {
        assert_eq!(one.await.unwrap(), Err(Trouble::Stopped));
    }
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
    let being_made = map.want_lists(["GB"]).remove(0);
    let stop = being_made.0.me.stop.subscribe();
    let forgetting = {
        let map = Arc::clone(&map);
        std::thread::spawn(move || map.forget().is_nothing())
    };
    std::thread::sleep(Duration::from_millis(200));
    assert!(*stop.borrow(), "it is asked to stop");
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
    assert_eq!(map.lists_on_their_way(), ["GB"]);
    go.send(()).unwrap();
    holder.join().unwrap();
    while !map.lists_on_their_way().is_empty() {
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
