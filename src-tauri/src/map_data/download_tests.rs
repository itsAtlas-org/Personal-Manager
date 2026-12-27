// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Downloading an area over a scripted network, counted at its edge: what one press may ask for, that a
//! part goes on from what is here, and what each way of stopping leaves. The squares are made up.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize};
use std::sync::Mutex;

use rusqlite::Connection;
use tokio::task::JoinHandle;

use super::super::shelf::{AreaView, State};
use super::super::source::Arrived;
use super::super::testing::{
    an_area, cut_off, gz, serve, sheet, site, square_of, write_area, SHEET_URL, TOWN,
};
use super::super::Fetched;
#[cfg(unix)]
use super::super::{GLANCE, PATIENT};
use super::*;
use crate::mods::netfetch::fake::{reply, ScriptedHops, Seen};
use crate::mods::netfetch::{FetchError, HopReply};

type Scripted = MapData<ScriptedHops>;

/// How many squares the town has to zoom 14.
const TOWNS: u64 = 40;

fn map() -> (tempfile::TempDir, Arc<Scripted>) {
    let dir = tempfile::tempdir().unwrap();
    let map = MapData::over(site(gz(&square_of(100))), dir.path().to_path_buf());
    (dir, Arc::new(map))
}

fn town() -> Bounds {
    Bounds::new(TOWN).unwrap()
}

fn begin(map: &Scripted, folder: Option<PathBuf>) -> Part {
    map.begin("Exampleton", town(), 14, folder).ok().unwrap()
}

/// The one area there is.
fn the(map: &Scripted) -> AreaView {
    let mut areas = map.areas();
    assert_eq!(areas.len(), 1);
    areas.remove(0)
}

/// The person's Stop on an area, or their taking it back.
async fn stop(map: &Arc<Scripted>, id: &str) {
    let (map, id) = (Arc::clone(map), id.to_owned());
    let stopping = tokio::task::spawn_blocking(move || map.stop_download(&id));
    stopping.await.unwrap();
}

async fn next_part(map: &Scripted) {
    let id = the(map).id;
    let part = map.begin_next(&id).ok().unwrap();
    map.run(part).await;
}

fn is_a_square(seen: &Seen) -> bool {
    seen.url != SHEET_URL
}

/// How often each square was asked for.
fn asked(map: &Scripted) -> HashMap<String, usize> {
    let mut times = HashMap::new();
    for seen in map.net().seen().into_iter().filter(is_a_square) {
        *times.entry(seen.url).or_default() += 1;
    }
    times
}

fn squares_asked(map: &Scripted) -> usize {
    asked(map).values().sum()
}

fn sheets_asked(map: &Scripted) -> usize {
    map.net().seen().len() - squares_asked(map)
}

/// The site, answering a square with what `square` says to the how-manieth it is, from 0.
fn answers(
    map: &Scripted,
    square: impl Fn(usize, &Seen) -> Result<HopReply, FetchError> + Send + Sync + 'static,
) {
    let count = AtomicUsize::new(0);
    map.net().answer(move |seen| {
        if !is_a_square(seen) {
            return Ok(reply(200, &[], &sheet()));
        }
        square(count.fetch_add(1, Ordering::SeqCst), seen)
    });
}

fn good() -> Result<HopReply, FetchError> {
    Ok(reply(200, &[], &gz(&square_of(100))))
}

fn at(z: u32, x: u32, y: u32) -> Square {
    Square::new(z, x, y).unwrap()
}

// ---- a yes of its own ---------------------------------------------------------------------------------

#[tokio::test]
async fn an_area_is_downloaded_and_drawn_with_streaming_off_all_along() {
    let (dir, map) = map();
    map.run(begin(&map, None)).await;
    let area = the(&map);
    assert!(area.state == State::Ready && area.end == Some(End::Ready));
    assert_eq!((area.squares, area.of), (TOWNS, TOWNS));
    assert!(area.bytes > 0 && area.bytes == map.area_bytes());
    assert_eq!(area.folder, None);
    // Each square once, and the site's description once, for this press.
    assert_eq!((sheets_asked(&map), squares_asked(&map)), (1, 40));
    assert!(asked(&map).values().all(|times| *times == 1));
    // It turned nothing else on, and it is drawn without anybody being asked.
    assert!(!map.streaming());
    let square = town().squares(14).last().unwrap();
    assert_eq!(map.look_in_areas(square), Some(square_of(100)));
    assert_eq!(map.look_in_areas(at(14, 0, 0)), None, "somewhere else");
    assert!(matches!(map.fetch(at(14, 0, 0)).await, Fetched::Off));
    assert_eq!(squares_asked(&map), 40);
    // And it is there the next time PM starts.
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert!(the(&again).state == State::Ready);
    assert_eq!(again.look_in_areas(square), Some(square_of(100)));
}

#[tokio::test]
async fn bare_land_in_an_area_is_empty_and_not_missing() {
    let (_dir, map) = map();
    serve(map.net(), Vec::new());
    map.run(begin(&map, None)).await;
    assert!(the(&map).state == State::Ready);
    assert_eq!(map.look_in_areas(at(0, 0, 0)), Some(Vec::new()));
}

/// Nothing goes on by itself: not after a failure, not at the next start, and not for an agreement alone.
#[tokio::test(start_paused = true)]
async fn nothing_is_asked_for_without_a_press() {
    let (dir, map) = map();
    let part = begin(&map, None);
    tokio::time::sleep(Duration::from_secs(3600)).await;
    assert_eq!(map.net().looked_up().len(), 0, "agreed to and not run");
    drop(part);
    answers(&map, |n, _| {
        if n < 10 {
            good()
        } else {
            Err(FetchError::Unavailable)
        }
    });
    next_part(&map).await;
    let after = map.net().seen().len();
    let area = the(&map);
    assert!(area.state == State::Partial && area.end == Some(End::Network));
    tokio::time::sleep(Duration::from_secs(7 * 24 * 3600)).await;
    assert_eq!(map.net().seen().len(), after);
    let again = MapData::over(site(gz(&square_of(100))), dir.path().to_path_buf());
    tokio::time::sleep(Duration::from_secs(7 * 24 * 3600)).await;
    assert!(the(&again).state == State::Partial);
    assert_eq!(again.net().looked_up().len(), 0);
}

// ---- the site's terms -----------------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn four_squares_are_on_the_wire_and_never_a_fifth() {
    let (_dir, map) = map();
    map.net().send_takes(Duration::from_secs(1));
    let running = {
        let (map, part) = (Arc::clone(&map), begin(&map, None));
        tokio::spawn(async move { map.run(part).await })
    };
    // The description first, then four a second.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!((sheets_asked(&map), squares_asked(&map)), (1, 0));
    for second in 1..=10 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(squares_asked(&map), 4 * second);
    }
    running.await.unwrap();
    assert!(the(&map).state == State::Ready);
}

/// Two boxes just over and just under the limit.
const TOO_WIDE: [f64; 4] = [0.0, 51.0, 1.0, 51.65];
const JUST_FITS: [f64; 4] = [0.0, 51.0, 1.08, 51.6];

#[tokio::test]
async fn an_area_of_more_squares_than_one_download_may_have_is_never_begun() {
    let (dir, map) = map();
    let wide = Bounds::new(TOO_WIDE).unwrap();
    let fits = Bounds::new(JUST_FITS).unwrap();
    assert_eq!((wide.count(14), fits.count(14)), (3_009, 2_998));
    assert!(map.begin("Too wide", wide, 14, None).err() == Some(Refusal::TooLarge));
    assert!(map.begin("Too near", town(), 15, None).err() == Some(Refusal::TooLarge));
    assert!(map.areas().is_empty());
    assert_eq!(map.net().looked_up().len(), 0);
    assert!(std::fs::read_dir(dir.path()).unwrap().next().is_none());
    // As far as the streets it is a quarter of that.
    assert!(map.begin("Too wide", wide, 13, None).is_ok());
    assert!(map.begin("Fits", fits, 14, None).is_ok());
}

/// Second tries count too, and so does the site's description. Every square fails once here, so a part of
/// nearly 3,000 squares would take nearly 6,000 requests.
#[tokio::test(start_paused = true)]
async fn a_part_ends_at_three_thousand_requests_and_the_next_goes_on_from_there() {
    let (_dir, map) = map();
    let failed = Mutex::new(HashSet::new());
    answers(&map, move |_, seen| {
        if failed.lock().unwrap().insert(seen.url.clone()) {
            Ok(reply(503, &[], b""))
        } else {
            good()
        }
    });
    let bounds = Bounds::new(JUST_FITS).unwrap();
    let part = map.begin("Fits", bounds, 14, None).ok().unwrap();
    map.run(part).await;
    let area = the(&map);
    assert!(area.state == State::Partial && area.end == Some(End::Limit));
    assert_eq!((sheets_asked(&map), squares_asked(&map)), (1, 2_999));
    assert!((1_490..=1_500).contains(&area.squares), "{}", area.squares);
    // What came is a map already.
    assert_eq!(map.look_in_areas(at(0, 0, 0)), Some(square_of(100)));
    let had: HashSet<_> = asked(&map)
        .into_iter()
        .filter_map(|(url, times)| (times == 2).then_some(url))
        .collect();
    next_part(&map).await;
    assert!(the(&map).state == State::Ready);
    let all = asked(&map);
    assert!(had.iter().all(|url| all[url] == 2), "none it had again");
    assert_eq!(all.len() as u64, bounds.count(14));
}

/// Forty squares of 1.9 MB are 76 MB.
#[tokio::test]
async fn a_part_ends_before_fifty_megabytes() {
    let (_dir, map) = map();
    let square = square_of(1_900_000);
    let each = square.len();
    answers(&map, move |_, _| Ok(reply(200, &[], &square)));
    map.run(begin(&map, None)).await;
    let first = squares_asked(&map);
    assert!(first * each <= 50_000_000, "{first} squares");
    assert!(first * each > 45_000_000, "{first} squares");
    let area = the(&map);
    assert!(area.state == State::Partial && area.end == Some(End::Limit));
    assert_eq!(area.squares, first as u64, "all that came is kept");
    next_part(&map).await;
    assert!(the(&map).state == State::Ready);
    assert_eq!(squares_asked(&map), 40);
}

/// Every square is sent once as something that is no map, then as one: what came of the first counts by its
/// length, and as the most a square may be where that isn't known.
#[tokio::test(start_paused = true)]
async fn what_failed_tries_brought_counts_toward_the_fifty_megabytes() {
    type Failure = (fn() -> Result<HopReply, FetchError>, u64);
    let failures: [Failure; 3] = [
        (|| Ok(reply(503, &[], &vec![b'x'; 1_500_000])), 1_500_000),
        (|| Ok(reply(200, &[], &vec![b'x'; 1_500_000])), 1_500_000),
        (|| Err(FetchError::Timeout), MAX_PACKED as u64),
    ];
    for (n, (failure, brought)) in failures.into_iter().enumerate() {
        let (_dir, map) = map();
        let square = square_of(500_000);
        let each = square.len() as u64;
        let failed = Mutex::new(HashSet::new());
        answers(&map, move |_, seen| {
            if failed.lock().unwrap().insert(seen.url.clone()) {
                failure()
            } else {
                Ok(reply(200, &[], &square))
            }
        });
        map.run(begin(&map, None)).await;
        let area = the(&map);
        assert!(area.end == Some(End::Limit), "{n}");
        let missed = squares_asked(&map) as u64 - area.squares;
        let all = missed * brought + area.squares * each;
        assert!((45_000_000..=PART_BYTES).contains(&all), "{n}: {all}");
    }
}

// ---- going on ------------------------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn a_stop_is_at_once_and_the_next_part_asks_for_nothing_that_came() {
    let (_dir, map) = map();
    map.net().send_takes(Duration::from_secs(1));
    let running = {
        let (map, part) = (Arc::clone(&map), begin(&map, None));
        tokio::spawn(async move { map.run(part).await })
    };
    tokio::time::sleep(Duration::from_millis(3500)).await;
    let area = the(&map);
    assert!(area.state == State::Downloading && area.end.is_none());
    assert_eq!((area.squares, area.of), (8, TOWNS));
    stop(&map, &area.id).await;
    // It has ended by the time the stop answers.
    let area = the(&map);
    assert!(area.state == State::Partial && area.end == Some(End::Stopped));
    assert_eq!(area.squares, 8, "what came is here");
    running.await.unwrap();
    let before = asked(&map);
    assert_eq!(before.len(), 12, "eight came and four were on their way");
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(asked(&map).len(), 12, "and nothing more went out");

    next_part(&map).await;
    assert!(the(&map).state == State::Ready);
    let twice = asked(&map).values().filter(|times| **times == 2).count();
    assert_eq!(twice, 4, "only the four that never came");
    assert_eq!(squares_asked(&map), 44);
}

/// PM is killed in the middle: what was written is a map, it says so at the next start, and the next part
/// goes on from it.
#[tokio::test(start_paused = true)]
async fn a_download_that_pm_didnt_live_to_end_is_partial_and_goes_on() {
    let (dir, map) = map();
    map.net().send_takes(Duration::from_secs(1));
    let part = begin(&map, None);
    let cut = tokio::time::timeout(Duration::from_millis(10_500), map.run(part)).await;
    assert!(cut.is_err());
    let again = MapData::over(site(gz(&square_of(100))), dir.path().to_path_buf());
    let area = the(&again);
    assert!(area.state == State::Partial && area.end == Some(End::Closed));
    assert_eq!(
        area.squares, TOGETHER as u64,
        "as many as are written together"
    );
    assert_eq!(again.look_in_areas(at(0, 0, 0)), Some(square_of(100)));
    next_part(&again).await;
    assert!(the(&again).state == State::Ready);
    assert_eq!(squares_asked(&again) as u64, TOWNS - TOGETHER as u64);
}

#[tokio::test]
async fn a_file_that_cant_be_read_is_begun_again() {
    let (dir, map) = map();
    drop(begin(&map, None));
    let id = the(&map).id;
    let incoming = dir.path().join("map/incoming");
    std::fs::create_dir_all(&incoming).unwrap();
    std::fs::write(incoming.join([&id, ".mbtiles"].concat()), "half a page").unwrap();
    assert_eq!(the(&map).squares, 0);
    next_part(&map).await;
    assert!(the(&map).state == State::Ready);
}

/// An area whose file has 32 of its 40 squares and says why the last part ended.
async fn partly(map: &Scripted, dir: &Path) -> Area {
    answers(map, |n, _| {
        if n < TOGETHER {
            good()
        } else {
            Err(FetchError::Unavailable)
        }
    });
    map.run(begin(map, None)).await;
    let area = map.shelf.files().areas[0].clone();
    assert_eq!(the(map).squares, TOGETHER as u64);
    assert!(area.incoming_at(dir).is_file());
    answers(map, |_, _| good());
    area
}

/// PM is killed while SQLite writes: what was written before that is still here, and isn't asked for again.
#[tokio::test(start_paused = true)]
async fn a_kill_in_the_middle_of_a_write_costs_that_write_alone() {
    // Whether the window looks before the next part begins, or not.
    for looked in [false, true] {
        let (dir, map) = map();
        let area = partly(&map, dir.path()).await;
        let file = area.incoming_at(dir.path());
        cut_off(&file);
        if looked {
            let area = the(&map);
            assert_eq!(area.squares, TOGETHER as u64);
            // Without the room the write took.
            assert_eq!(area.bytes, std::fs::metadata(&file).unwrap().len());
        }
        let before = squares_asked(&map);
        let part = map.begin_next(&area.id).ok().unwrap();
        map.run(part).await;
        assert!(the(&map).state == State::Ready);
        let after = squares_asked(&map) - before;
        assert_eq!(after as u64, TOWNS - TOGETHER as u64, "{looked}");
    }
}

/// Another program has the file locked, or it can't be read for another reason that may pass.
#[tokio::test(start_paused = true)]
async fn a_file_that_cant_be_read_now_stays_and_the_part_ends() {
    let (dir, map) = map();
    let area = partly(&map, dir.path()).await;
    let file = area.incoming_at(dir.path());
    let other = Connection::open(&file).unwrap();
    other.execute_batch("BEGIN EXCLUSIVE").unwrap();
    let before = map.net().seen().len();
    let part = map.begin_next(&area.id).ok().unwrap();
    map.run(part).await;
    assert!(the(&map).end == Some(End::Disk));
    assert!(the(&map).bytes > 0, "something is here");
    assert_eq!(map.net().seen().len(), before, "nobody is asked");
    other.execute_batch("ROLLBACK").unwrap();
    drop(other);
    assert_eq!(the(&map).squares, TOGETHER as u64);
}

// ---- when it doesn't come ---------------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn a_square_is_asked_for_twice_and_then_the_part_ends_and_says_why() {
    type Answer = fn() -> Result<HopReply, FetchError>;
    let failures: [(Answer, End); 8] = [
        (|| Err(FetchError::Unavailable), End::Network),
        (|| Err(FetchError::Timeout), End::Network),
        (|| Err(FetchError::Unresolved), End::Network),
        (|| Err(FetchError::TooLarge), End::Site),
        (|| Ok(reply(404, &[], b"")), End::Site),
        (|| Ok(reply(503, &[], b"")), End::Site),
        (|| Ok(reply(200, &[], b"<!doctype html>")), End::Site),
        (
            || Ok(reply(302, &[("Location", "https://example.org/")], b"")),
            End::Site,
        ),
    ];
    for (n, (failure, end)) in failures.into_iter().enumerate() {
        let (_dir, map) = map();
        let bad = Mutex::new(None);
        answers(&map, move |n, seen| {
            let mut bad = bad.lock().unwrap();
            if n == 20 {
                *bad = Some(seen.url.clone());
            }
            if bad.as_ref() == Some(&seen.url) {
                failure()
            } else {
                good()
            }
        });
        map.run(begin(&map, None)).await;
        let area = the(&map);
        assert!(area.state == State::Partial && area.end == Some(end), "{n}");
        assert!(area.squares >= 20 && area.squares < TOWNS, "{n}");
        let times: Vec<_> = asked(&map).into_values().filter(|n| *n != 1).collect();
        assert_eq!(times, [2], "{n}: that one twice, and no other");
        let after = squares_asked(&map);
        tokio::time::sleep(Duration::from_secs(24 * 3600)).await;
        assert_eq!(squares_asked(&map), after, "{n}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_square_that_comes_the_second_time_is_no_failure() {
    let (_dir, map) = map();
    answers(&map, |n, _| match n {
        5 | 17 => Err(FetchError::Timeout),
        _ => good(),
    });
    map.run(begin(&map, None)).await;
    assert!(the(&map).state == State::Ready);
    assert_eq!(squares_asked(&map), 42);
}

/// The site makes a new build each week and takes the old one away.
#[tokio::test(start_paused = true)]
async fn a_part_is_of_one_build_and_the_next_asks_which_there_is_now() {
    let (_dir, map) = map();
    let newer = Arc::new(AtomicBool::new(false));
    let is_newer = Arc::clone(&newer);
    map.net().answer(move |seen| {
        let now = if is_newer.load(Ordering::SeqCst) {
            "b_2"
        } else {
            "a_1"
        };
        if !is_a_square(seen) {
            let text = String::from_utf8(sheet()).unwrap();
            return Ok(reply(
                200,
                &[],
                text.replace("20261216_001001_pt", now).as_bytes(),
            ));
        }
        // The old build goes away part way through.
        if seen.url.ends_with("/14/7645/5694.pbf") {
            is_newer.store(true, Ordering::SeqCst);
        }
        if seen.url.contains(["/planet/", now, "/"].concat().as_str()) {
            good()
        } else {
            Ok(reply(404, &[], b""))
        }
    });
    map.run(begin(&map, None)).await;
    let area = the(&map);
    assert!(area.end == Some(End::Site), "the old build is gone");
    assert!(asked(&map).keys().all(|url| url.contains("/a_1/")));
    let before = asked(&map);
    assert_eq!(sheets_asked(&map), 1);
    // Pressed again straight away.
    next_part(&map).await;
    assert!(the(&map).state == State::Ready);
    assert_eq!(sheets_asked(&map), 2);
    let new: Vec<_> = asked(&map)
        .into_keys()
        .filter(|url| !before.contains_key(url))
        .collect();
    assert_eq!(new.len() as u64, TOWNS - area.squares);
    assert!(new.iter().all(|url| url.contains("/b_2/")));
}

#[tokio::test(start_paused = true)]
async fn a_site_that_is_away_from_the_start_ends_the_part_with_one_request() {
    let (_dir, map) = map();
    map.net().answer(|_| Err(FetchError::Unavailable));
    map.run(begin(&map, None)).await;
    let area = the(&map);
    assert!(area.state == State::Partial && area.end == Some(End::Network));
    assert_eq!((area.squares, area.bytes), (0, 0));
    assert_eq!(map.net().seen().len(), 1);
}

// ---- a disk that doesn't take it --------------------------------------------------------------------------

/// A disk with room for 35 squares: the file refuses the 36th, as SQLite does on a full one.
#[tokio::test]
async fn a_disk_that_fills_up_half_way_leaves_a_partial_area_and_never_a_whole_one() {
    let (dir, map) = map();
    let folder = dir.path().join("map/incoming");
    let file = move || {
        let entry = std::fs::read_dir(&folder).ok()?.next()?;
        Some(entry.unwrap().path())
    };
    let full = file.clone();
    answers(&map, move |n, _| {
        if n == 38 {
            // The first 32 are written by now.
            let conn = Connection::open(full().unwrap()).unwrap();
            conn.execute_batch(
                "CREATE TRIGGER full BEFORE INSERT ON tiles \
                 WHEN (SELECT count(*) FROM tiles) >= 35 \
                 BEGIN SELECT RAISE(ABORT, 'full'); END;",
            )
            .unwrap();
        }
        good()
    });
    map.run(begin(&map, None)).await;
    let area = the(&map);
    assert!(area.state == State::Partial && area.end == Some(End::Disk));
    assert_eq!(area.squares, TOGETHER as u64);
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert!(the(&again).state == State::Partial, "and at the next start");
    // Room again.
    let conn = Connection::open(file().unwrap()).unwrap();
    conn.execute_batch("DROP TRIGGER full").unwrap();
    drop(conn);
    next_part(&map).await;
    assert!(the(&map).state == State::Ready);
    assert_eq!(squares_asked(&map), 40 + 8);
}

/// All of it came, and the drive it was for is gone.
#[tokio::test]
async fn an_area_whose_folder_goes_meanwhile_is_kept_where_it_came_in_and_put_there_later() {
    let (dir, map) = map();
    let drive = dir.path().join("a drive");
    std::fs::create_dir(&drive).unwrap();
    let away = drive.clone();
    answers(&map, move |n, _| {
        if n == 39 {
            std::fs::remove_dir(&away).unwrap();
        }
        good()
    });
    map.run(begin(&map, Some(drive.clone()))).await;
    let area = the(&map);
    assert!(area.state == State::Partial && area.end == Some(End::Folder));
    assert_eq!(area.squares, TOWNS);
    assert!(!drive.exists(), "not made");
    assert_eq!(map.look_in_areas(at(0, 0, 0)), Some(square_of(100)));
    // It is back: the next press asks nobody for anything.
    std::fs::create_dir(&drive).unwrap();
    let before = map.net().seen().len();
    next_part(&map).await;
    let area = the(&map);
    assert!(area.state == State::Ready);
    assert_eq!(map.net().seen().len(), before);
    assert_eq!(area.folder.as_deref(), drive.to_str());
    assert!(drive.join([&area.id, ".mbtiles"].concat()).is_file());
    assert_eq!(map.area_bytes(), area.bytes, "there and nowhere else");
}

#[tokio::test]
async fn a_download_that_cant_be_written_down_isnt_begun() {
    let (dir, map) = map();
    // Something no file can be written over.
    std::fs::create_dir_all(dir.path().join("map.json/x")).unwrap();
    let refused = map.begin("Exampleton", town(), 14, None).err();
    assert!(refused == Some(Refusal::CantSave));
    assert!(map.areas().is_empty());
    std::fs::remove_dir_all(dir.path().join("map.json")).unwrap();
    assert!(
        map.begin("Exampleton", town(), 14, None).is_ok(),
        "free again"
    );
}

// ---- one at a time, and deleting ----------------------------------------------------------------------------

/// Let these run as the command does: each waits its turn by itself.
fn go(map: &Arc<Scripted>, parts: impl IntoIterator<Item = Part>) -> Vec<JoinHandle<()>> {
    let run = |part| {
        let map = Arc::clone(map);
        tokio::spawn(async move { map.run(part).await })
    };
    parts.into_iter().map(run).collect()
}

/// A further area, of 24 squares.
fn another(map: &Scripted, name: &str) -> Part {
    map.begin(name, town(), 13, None).ok().unwrap()
}

/// Every area by its name and how it stands, the oldest first.
fn stand(map: &Scripted) -> Vec<(String, State)> {
    let mut all: Vec<_> = map.areas().into_iter().map(|a| (a.name, a.state)).collect();
    all.reverse();
    all
}

fn stands(map: &Scripted, as_said: &[(&str, State)]) -> bool {
    let all = stand(map);
    all.len() == as_said.len()
        && all
            .iter()
            .zip(as_said)
            .all(|((name, state), said)| name == said.0 && *state == said.1)
}

/// Each area of its own press waits for the one before it, so that no more than one download is ever going on.
#[tokio::test(start_paused = true)]
async fn the_areas_that_were_pressed_for_come_one_after_another() {
    use State::{Downloading, Ready, Waiting};
    let (_dir, map) = map();
    map.net().send_takes(Duration::from_secs(1));
    let parts = [begin(&map, None), another(&map, "B"), another(&map, "C")];
    let first = parts[0].area.id.clone();
    let going = go(&map, parts);
    tokio::time::sleep(Duration::from_millis(3_500)).await;
    assert!(stands(
        &map,
        &[("Exampleton", Downloading), ("B", Waiting), ("C", Waiting)]
    ));
    // Four at a time, however many wait.
    assert_eq!((sheets_asked(&map), squares_asked(&map)), (1, 12));
    let waits = map.areas().remove(0);
    assert!(waits.end.is_none() && waits.squares == 0);
    assert!(waits.state.for_a_mod() == Downloading, "as a mod is told");
    // Pressed once more for one that is in line.
    assert!(map.begin_next(&first).err() == Some(Refusal::Busy));
    assert!(map.begin_next(&waits.id).err() == Some(Refusal::Busy));
    for one in going {
        one.await.unwrap();
    }
    assert!(stands(
        &map,
        &[("Exampleton", Ready), ("B", Ready), ("C", Ready)]
    ));
    assert_eq!((sheets_asked(&map), squares_asked(&map)), (3, 40 + 24 + 24));
    assert!(map.begin_next(&first).err() == Some(Refusal::NothingToGet));
    assert!(map.begin_next("nobody").err() == Some(Refusal::NothingToGet));
    // Neither kept a place in the line.
    assert!(map.slot.coming().0.is_empty());
}

/// The site allows so much for one download, which is a press of the person's. An area that needs two gets one,
/// also when others wait behind it, and the second is another press, at the end of the line.
#[tokio::test]
async fn the_next_part_of_an_area_is_never_begun_by_itself() {
    use State::{Partial, Ready};
    let (_dir, map) = map();
    // 76 MB for the whole town, and 45 MB for the half of it that goes to zoom 13.
    let square = square_of(1_900_000);
    answers(&map, move |_, _| Ok(reply(200, &[], &square)));
    let parts = [begin(&map, None), another(&map, "B")];
    let first = parts[0].area.id.clone();
    for one in go(&map, parts) {
        one.await.unwrap();
    }
    assert!(stands(&map, &[("Exampleton", Partial), ("B", Ready)]));
    assert_eq!(sheets_asked(&map), 2, "one download each");
    let after = map.net().seen().len();
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(map.net().seen().len(), after);
    map.run(map.begin_next(&first).ok().unwrap()).await;
    assert!(stands(&map, &[("Exampleton", Ready), ("B", Ready)]));
}

/// One that waits can be taken back, and then it is as if it had never been pressed for. The one that comes can
/// be stopped, and the next in line begins.
#[tokio::test(start_paused = true)]
async fn an_area_that_waits_can_be_taken_back_and_a_stop_lets_the_next_begin() {
    use State::{Downloading, Partial, Ready, Waiting};
    let (dir, map) = map();
    // An area that has some of it already.
    let old = partly(&map, dir.path()).await;
    map.net().send_takes(Duration::from_secs(1));
    let parts = [
        another(&map, "B"),
        map.begin_next(&old.id).ok().unwrap(),
        another(&map, "C"),
        another(&map, "D"),
    ];
    let (b, c) = (parts[0].area.id.clone(), parts[2].area.id.clone());
    let going = go(&map, parts);
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    let said = [
        ("Exampleton", Waiting),
        ("B", Downloading),
        ("C", Waiting),
        ("D", Waiting),
    ];
    assert!(stands(&map, &said));
    stop(&map, &old.id).await;
    stop(&map, &c).await;
    let said = [("Exampleton", Partial), ("B", Downloading), ("D", Waiting)];
    assert!(stands(&map, &said), "the new one is nowhere");
    let as_it_was = map.areas().pop().unwrap();
    assert!(as_it_was.end == Some(End::Network) && as_it_was.squares == TOGETHER as u64);
    // On the disk too.
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert_eq!(again.areas().len(), 3);
    stop(&map, &b).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let said = [("Exampleton", Partial), ("B", Partial), ("D", Downloading)];
    assert!(stands(&map, &said));
    for one in going {
        one.await.unwrap();
    }
    let said = [("Exampleton", Partial), ("B", Partial), ("D", Ready)];
    assert!(stands(&map, &said));
}

/// PM closes, or everything is forgotten or one is deleted, with others in line: none of them begins.
#[tokio::test(start_paused = true)]
async fn nothing_that_waits_begins_after_a_close_a_delete_or_a_clean_sweep() {
    use State::Partial;
    // Closed.
    let (dir, map) = map();
    map.net().send_takes(Duration::from_secs(1));
    let going = go(&map, [begin(&map, None), another(&map, "B")]);
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    going.iter().for_each(JoinHandle::abort);
    let again = MapData::over(site(gz(&square_of(100))), dir.path().to_path_buf());
    tokio::time::sleep(Duration::from_secs(3600)).await;
    assert_eq!(again.net().looked_up().len(), 0);
    assert!(stands(&again, &[("Exampleton", Partial), ("B", Partial)]));
    assert!(again.areas()[0].end == Some(End::Closed));

    // Deleted, and then all of it.
    let (_dir, map) = super::tests::map();
    map.net().send_takes(Duration::from_secs(1));
    let parts = [begin(&map, None), another(&map, "B"), another(&map, "C")];
    let b = parts[1].area.id.clone();
    let going = go(&map, parts);
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    assert!(map.delete_area(&b, Place::Here) == Deleted::Gone);
    assert_eq!(map.areas().len(), 2);
    let everything = Arc::clone(&map);
    let forgotten = tokio::task::spawn_blocking(move || everything.forget().is_nothing());
    assert!(forgotten.await.unwrap());
    let after = map.net().seen().len();
    for one in going {
        one.await.unwrap();
    }
    assert!(map.areas().is_empty() && map.net().seen().len() == after);
}

/// One that only waited for its turn, to be kept on a drive that is away by then, had no file anywhere: a clean
/// sweep names none, and keeps nothing of it.
#[tokio::test(start_paused = true)]
async fn a_clean_sweep_names_no_file_of_an_area_that_only_waited() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    map.net().send_takes(Duration::from_secs(1));
    let first = begin(&map, None);
    let at = Some(drive.at.clone());
    let second = map.begin("B", town(), 13, at).ok().unwrap();
    let going = go(&map, [first, second]);
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    assert!(map.areas()[0].state == State::Waiting);
    drive.pull();
    let everything = Arc::clone(&map);
    let forgotten = tokio::task::spawn_blocking(move || everything.forget().is_nothing());
    assert!(forgotten.await.unwrap());
    for one in going {
        one.await.unwrap();
    }
    assert_eq!(map.area_count(), 0);
}

/// It waited, and by the time its turn comes it can't be written down that it begins: nobody is asked.
#[tokio::test(start_paused = true)]
async fn a_part_whose_beginning_cant_be_written_down_isnt_begun() {
    let (dir, map) = map();
    let area = partly(&map, dir.path()).await;
    let before = map.net().seen().len();
    let part = map.begin_next(&area.id).ok().unwrap();
    let list = dir.path().join("map.json");
    std::fs::remove_file(&list).unwrap();
    std::fs::create_dir_all(list.join("x")).unwrap();
    map.run(part).await;
    assert_eq!(map.net().seen().len(), before);
    let area = the(&map);
    assert!(area.state == State::Partial && area.end == Some(End::Disk));
}

/// Deleted or all of it forgotten in the middle: it stops, and not a file of it comes back.
#[tokio::test(start_paused = true)]
async fn an_area_deleted_while_it_is_on_its_way_doesnt_come_back() {
    for everything in [false, true] {
        let (dir, map) = map();
        let drive = dir.path().join("a drive");
        std::fs::create_dir(&drive).unwrap();
        map.net().send_takes(Duration::from_secs(1));
        let part = begin(&map, Some(drive.clone()));
        let id = the(&map).id;
        let running = {
            let map = Arc::clone(&map);
            tokio::spawn(async move { map.run(part).await })
        };
        tokio::time::sleep(Duration::from_millis(9_500)).await;
        assert!(map.area_bytes() > 0, "some of it is written");
        let deleting = Arc::clone(&map);
        tokio::task::spawn_blocking(move || {
            if everything {
                assert!(deleting.forget().is_nothing());
            } else {
                assert!(deleting.delete_area(&id, Place::Here) == Deleted::Gone);
            }
        })
        .await
        .unwrap();
        let after = squares_asked(&map);
        running.await.unwrap();
        tokio::time::sleep(Duration::from_secs(60)).await;
        assert_eq!(squares_asked(&map), after);
        assert!(map.areas().is_empty());
        assert_eq!(map.area_bytes(), 0);
        assert!(std::fs::read_dir(&drive).unwrap().next().is_none());
        assert!(!dir.path().join("map/incoming").exists() || !everything);
        let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
        assert!(again.areas().is_empty());
    }
}

/// A write that was under way when the area went, however late it is: the list is asked, not the stop.
#[tokio::test]
async fn squares_that_arrive_for_a_deleted_area_are_not_written() {
    let (dir, map) = map();
    let part = begin(&map, None);
    let area = part.area.clone();
    assert!(map.shelf.delete(&area.id, Place::Here) == Deleted::Gone);
    let square = Arrived {
        packed: gz(&square_of(3)),
        data: Vec::new(),
    };
    let late = map.write(&area, vec![(at(0, 0, 0), square.packed)]).await;
    assert!(late == Err(End::Stopped));
    assert!(!area.incoming_at(dir.path()).exists());
    map.run(part).await;
    assert!(map.areas().is_empty());
    assert_eq!(map.area_bytes(), 0);
}

// ---- where it isn't any more ------------------------------------------------------------------------------

#[tokio::test]
async fn an_area_on_a_drive_that_goes_is_missing_until_it_is_back_and_that_is_news_once() {
    let (dir, map) = map();
    let (drive, unplugged) = (dir.path().join("a drive"), dir.path().join("unplugged"));
    std::fs::create_dir(&drive).unwrap();
    map.run(begin(&map, Some(drive.clone()))).await;
    let whole = the(&map);
    map.news();
    assert!(!map.news());
    std::fs::rename(&drive, &unplugged).unwrap();
    assert_eq!(map.look_in_areas(at(0, 0, 0)), None);
    assert!(map.news(), "the look found it out");
    let area = the(&map);
    assert!(area.state == State::Missing);
    assert_eq!(area.bytes, whole.bytes, "as big as it was");
    assert_eq!(map.area_bytes(), 0, "and nothing of it here");
    assert!(!map.news(), "told already");
    std::fs::rename(&unplugged, &drive).unwrap();
    assert_eq!(map.look_in_areas(at(0, 0, 0)), Some(square_of(100)));
    assert!(map.news());
    assert!(the(&map).state == State::Ready);
}

/// The uninstall's: everything goes but what can't be reached, which stays on the list, and what isn't PM's.
#[test]
fn forgetting_deletes_the_areas_pm_made_and_says_what_is_left() {
    let (dir, map) = map();
    let maps = dir.path().join("maps");
    let away = dir.path().join("a drive");
    let areas = [
        an_area('a', None),
        an_area('b', maps.to_str()),
        an_area('c', maps.to_str()),
        an_area('d', away.to_str()),
    ];
    for area in &areas[..2] {
        write_area(&area.kept_at(dir.path()), area);
    }
    let foreign = areas[2].kept_at(dir.path());
    std::fs::write(&foreign, "the person's own").unwrap();
    std::fs::write(maps.join("notes.txt"), "theirs too").unwrap();
    map.shelf.files().areas = areas.to_vec();
    map.set_streaming(true).unwrap();

    let left = map.forget();
    assert!(!left.kept && !left.is_nothing());
    assert_eq!(left.areas, [areas[3].kept_at(dir.path())]);
    assert_eq!(left.strangers, std::slice::from_ref(&foreign));
    assert_eq!(std::fs::read(&foreign).unwrap(), b"the person's own");
    assert_eq!(std::fs::read_dir(&maps).unwrap().count(), 2);
    assert!(!dir.path().join("map").exists());
    // The one on the drive is still known, so it can be deleted when the drive is back.
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert!(!again.streaming() && the(&again).state == State::Missing);
    assert!(again.delete_area(&areas[3].id, Place::Away) == Deleted::Gone);
    assert!(again.areas().is_empty());
}

/// A file that isn't PM's is something to tell the person of, also when all else went.
#[test]
fn a_stranger_alone_is_something_left() {
    let (dir, map) = map();
    let area = an_area('c', dir.path().to_str());
    std::fs::write(area.kept_at(dir.path()), "the person's own").unwrap();
    map.shelf.files().areas = vec![area];
    let left = map.forget();
    assert!(left.areas.is_empty() && !left.kept && !left.is_nothing());
}

/// The drive an area is on, and where that is while it isn't connected.
struct Drive {
    at: PathBuf,
    unplugged: PathBuf,
}

impl Drive {
    fn new(dir: &Path) -> Self {
        let drive = Self {
            at: dir.join("a drive"),
            unplugged: dir.join("unplugged"),
        };
        std::fs::create_dir(&drive.at).unwrap();
        drive
    }

    fn pull(&self) {
        std::fs::rename(&self.at, &self.unplugged).unwrap();
    }

    fn plug_in(&self) {
        std::fs::rename(&self.unplugged, &self.at).unwrap();
    }
}

/// What the question said is what is done, or nothing is.
#[tokio::test]
async fn an_area_that_stands_otherwise_than_shown_is_not_deleted() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    map.run(begin(&map, Some(drive.at.clone()))).await;
    let Some(AreaView { id, place, .. }) = map.areas().pop() else {
        panic!("one area");
    };
    let file = drive.at.join([&id, ".mbtiles"].concat());
    assert!(place == Place::Here);
    // Shown here, and the drive is gone.
    drive.pull();
    assert!(map.delete_area(&id, Place::Here) == Deleted::Differs(Place::Away));
    assert!(the(&map).state == State::Missing && the(&map).place == Place::Away);
    // Shown missing, and it is back.
    drive.plug_in();
    assert!(map.delete_area(&id, Place::Away) == Deleted::Differs(Place::Here));
    assert!(file.is_file() && the(&map).state == State::Ready);
    // Shown here, and the file is another by its name; or can't be read.
    let whole = std::fs::read(&file).unwrap();
    std::fs::write(&file, "the person's own").unwrap();
    assert!(map.delete_area(&id, Place::Here) == Deleted::Differs(Place::Foreign));
    assert_eq!(std::fs::read(&file).unwrap(), b"the person's own");
    let mut damaged = whole.clone();
    damaged[100..].fill(0xff);
    std::fs::write(&file, &damaged).unwrap();
    assert!(map.delete_area(&id, Place::Here) == Deleted::Differs(Place::Unreadable));
    // Told that it stays, the person can still take it off the list.
    assert!(map.delete_area(&id, Place::Unreadable) == Deleted::Gone);
    assert!(std::fs::read(&file).unwrap() == damaged);
    assert!(map.areas().is_empty());
}

/// It was there when PM looked and isn't when it deletes.
#[test]
fn an_area_that_goes_while_it_is_deleted_stays_on_the_list() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    let area = an_area('a', drive.at.to_str());
    write_area(&area.kept_at(dir.path()), &area);
    write_area(&area.incoming_at(dir.path()), &area);
    map.shelf.files().areas = vec![area.clone()];
    drive.pull();
    assert!(map.shelf.delete(&area.id, Place::Here) == Deleted::Differs(Place::Away));
    assert!(area.incoming_at(dir.path()).exists());
    assert_eq!(map.area_count(), 1);
}

/// A file by its name is not enough to be drawn from, so it isn't said to be.
#[test]
fn an_area_whose_file_is_damaged_or_another_is_missing() {
    let (dir, map) = map();
    let area = an_area('a', None);
    let file = area.kept_at(dir.path());
    write_area(&file, &area);
    map.shelf.files().areas = vec![area];
    assert!(the(&map).state == State::Ready);
    map.news();
    write_area(&dir.path().join("b"), &an_area('b', None));
    let other = std::fs::read(dir.path().join("b")).unwrap();
    for (bytes, place) in [
        (other, Place::Foreign),
        (b"a shopping list".to_vec(), Place::Foreign),
    ] {
        std::fs::write(&file, bytes).unwrap();
        let area = the(&map);
        assert!(area.state == State::Missing && area.place == place);
    }
    assert!(map.news(), "and the frames hear of it");
    // In PM's own folder it is PM's by its name, and goes.
    assert!(map.delete_area(&"a".repeat(32), Place::Foreign) == Deleted::Gone);
    assert!(!file.exists());
}

/// Whether the lock around the files can be had now.
fn is_free(map: &Arc<Scripted>) -> bool {
    let (tell, told) = std::sync::mpsc::channel();
    let others = Arc::clone(map);
    std::thread::spawn(move || {
        others.era();
        let _ = tell.send(());
    });
    told.recv_timeout(Duration::from_millis(1_500)).is_ok()
}

/// A share that doesn't answer: opening a pipe to read waits until somebody opens it to write.
#[cfg(unix)]
struct Silent(PathBuf);

#[cfg(unix)]
impl Silent {
    fn at(file: PathBuf) -> Self {
        let made = std::process::Command::new("mkfifo").arg(&file).status();
        assert!(made.unwrap().success());
        Self(file)
    }

    /// It answers at last, however often it is asked, until `over`. Opened so that this never waits itself.
    fn answer_until(&self, over: impl Fn() -> bool) {
        use std::os::unix::fs::OpenOptionsExt;
        while !over() {
            let mut options = std::fs::OpenOptions::new();
            options.write(true).custom_flags(libc::O_NONBLOCK);
            drop(options.open(&self.0));
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

/// A folder on a network that doesn't answer: whoever asks gets an answer all the same, soon, and nobody who
/// doesn't ask waits at all.
#[cfg(unix)]
#[test]
fn a_folder_that_doesnt_answer_holds_nobody_up() {
    let asks: [fn(&Scripted); 4] = [
        |map| {
            let area = the(map);
            assert!(area.state == State::Missing && area.place == Place::Unreadable);
        },
        |map| {
            assert_eq!(map.look_in_areas(at(0, 0, 0)), None);
            assert!(map.news());
        },
        |map| {
            let done = map.delete_area(&"a".repeat(32), Place::Here);
            assert!(done == Deleted::Differs(Place::Unreadable));
        },
        |map| {
            let left = map.forget();
            assert_eq!(left.areas.len(), 1, "it stays, and is named");
            assert_eq!(map.area_count(), 1);
        },
    ];
    for ask in asks {
        let (dir, map) = map();
        let drive = Drive::new(dir.path());
        let area = an_area('a', drive.at.to_str());
        let share = Silent::at(area.kept_at(dir.path()));
        map.shelf.files().areas = vec![area];
        std::thread::scope(|threads| {
            let asking = threads.spawn(|| {
                let began = std::time::Instant::now();
                ask(&map);
                began.elapsed()
            });
            std::thread::sleep(Duration::from_millis(200));
            let waits = !asking.is_finished();
            let free = is_free(&map);
            let took = asking.join().unwrap();
            // The next one doesn't even wait that long.
            let began = std::time::Instant::now();
            let next = map.areas();
            assert!(began.elapsed() < Duration::from_secs(1));
            assert!(next[0].place == Place::Unreadable);
            share.answer_until(|| map.ask_folder(&drive.at, GLANCE, || ()).is_some());
            assert!(waits && free, "the lock is free meanwhile");
            assert!(took < 2 * PATIENT, "{took:?}");
        });
    }
}

/// Nothing of an area was ever begun in its folder, which doesn't answer: PM has no file to name there, and
/// nothing to keep the area on the list for.
#[cfg(unix)]
#[test]
fn an_area_that_was_never_put_in_a_silent_folder_goes_without_a_word_about_it() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    let mut area = an_area('a', drive.at.to_str());
    area.end = End::Limit;
    let share = Silent::at(area.kept_at(dir.path()));
    map.shelf.files().areas = vec![area];
    std::thread::scope(|threads| {
        let left = threads.spawn(|| map.forget()).join().unwrap();
        assert!(left.is_nothing());
        assert_eq!(map.area_count(), 0);
        share.answer_until(|| map.ask_folder(&drive.at, GLANCE, || ()).is_some());
    });
}

/// A disk that sleeps: too long for the window, and not for whoever deletes what is on it.
#[cfg(unix)]
#[test]
fn a_folder_that_only_takes_its_time_is_emptied_all_the_same() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    let area = an_area('a', drive.at.to_str());
    let file = area.kept_at(dir.path());
    write_area(&file, &area);
    map.shelf.files().areas = vec![area];
    std::thread::scope(|threads| {
        let asleep = threads.spawn(|| {
            let wakes = GLANCE + Duration::from_millis(500);
            map.ask_folder(&drive.at, GLANCE, move || std::thread::sleep(wakes))
        });
        assert!(asleep.join().unwrap().is_none());
        // The window has given up on it.
        assert!(the(&map).place == Place::Unreadable);
        assert!(map.forget().is_nothing() && !file.exists());
    });
}

/// All of it came, and the share it goes to doesn't answer.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stop_and_an_off_wait_for_no_folder() {
    let (dir, map) = map();
    map.set_streaming(true).unwrap();
    let drive = Drive::new(dir.path());
    let part = begin(&map, Some(drive.at.clone()));
    let file = part.area.kept_at(dir.path());
    let pipe = file.clone();
    answers(&map, move |n, _| {
        if n == 39 {
            Silent::at(pipe.clone());
        }
        good()
    });
    let running = {
        let map = Arc::clone(&map);
        tokio::spawn(async move { map.run(part).await })
    };
    let at_folder = || {
        let coming = map.slot.coming();
        let running = &coming.0[0];
        running.done() == TOWNS && running.at_folder.load(Ordering::Relaxed)
    };
    while !at_folder() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let began = std::time::Instant::now();
    let (presses, id) = (Arc::clone(&map), map.shelf.files().areas[0].id.clone());
    let shown = tokio::task::spawn_blocking(move || {
        presses.stop_download(&id);
        presses.set_streaming(false).unwrap();
        presses.areas_as_last_seen()
    });
    let shown = shown.await.unwrap();
    let took = began.elapsed();
    Silent(file.clone()).answer_until(|| running.is_finished());
    assert!(took < Duration::from_secs(1), "{took:?}");
    assert!(shown[0].state == State::Downloading, "until it answers");
    std::fs::remove_file(&file).unwrap();
    let area = the(&map);
    assert!(area.state == State::Partial && area.end == Some(End::Stopped));
    assert!(area.squares == TOWNS && area.place == Place::Here);
    assert!(std::fs::read_dir(&drive.at).unwrap().next().is_none());
}

/// What asks such a folder on its way there, and in writing down how it ended, holds no lock.
#[test]
fn an_area_is_put_in_its_folder_without_the_lock() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    let mut area = an_area('a', drive.at.to_str());
    area.end = End::Closed;
    write_area(&area.incoming_at(dir.path()), &area);
    map.shelf.files().areas = vec![area.clone()];
    let asked = std::rc::Rc::new(std::cell::Cell::new(0));
    let (times, others) = (std::rc::Rc::clone(&asked), Arc::clone(&map));
    super::super::areas::ASKING.set(Some(Box::new(move || {
        times.set(times.get() + 1);
        assert!(is_free(&others), "asked for the {}. time", times.get());
    })));
    let turn = map.slot.join(&area.id, false).unwrap();
    let end = bring_home(&map.shelf, &area, &turn.me);
    settle(&map.shelf, &area, end);
    super::super::areas::ASKING.set(None);
    drop(turn);
    // Whether it is there, once more before it is put there, and its size.
    assert_eq!(asked.get(), 3);
    assert!(the(&map).state == State::Ready);
    assert!(!area.incoming_at(dir.path()).exists());
}

// ---- all here, and not in the folder it was for --------------------------------------------------------------

/// PM ended after the file was moved and before that was written down.
#[tokio::test]
async fn an_area_that_is_in_its_place_is_whole_whatever_the_list_says() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    map.run(begin(&map, Some(drive.at.clone()))).await;
    let bytes = the(&map).bytes;
    for area in &mut map.shelf.files().areas {
        (area.end, area.bytes, area.placing) = (End::Closed, 0, true);
    }
    // With the drive away, PM doesn't say that nothing is left of it.
    drive.pull();
    let area = the(&map);
    assert!(area.state == State::Partial && area.place == Place::Away);
    assert!(map.delete_area(&area.id, Place::Here) == Deleted::Differs(Place::Away));
    drive.plug_in();
    let area = the(&map);
    assert!(area.state == State::Ready && area.bytes == bytes);
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert!(
        the(&again).end == Some(End::Ready),
        "and it is written down"
    );
}

/// PM ended after the copy was put in its place and before the one it was made from went.
#[tokio::test]
async fn an_area_that_is_whole_in_both_places_is_in_the_chosen_one() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    map.run(begin(&map, Some(drive.at.clone()))).await;
    let area = map.shelf.files().areas[0].clone();
    let (incoming, kept) = (area.incoming_at(dir.path()), area.kept_at(dir.path()));
    std::fs::copy(&kept, &incoming).unwrap();
    for area in &mut map.shelf.files().areas {
        (area.end, area.placing) = (End::Closed, true);
    }
    // Something by the name of PM's copy that can't be deleted as a file.
    let copy = drive.at.join([&area.id, ".part"].concat());
    std::fs::create_dir(&copy).unwrap();
    let shown = the(&map);
    assert!(shown.state == State::Ready && shown.place == Place::Here);
    assert!(kept.is_file() && !incoming.exists());
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert!(again.shelf.files().areas[0].placing, "it isn't forgotten");
    assert!(again.delete_area(&area.id, Place::Here) == Deleted::Failed);
    assert_eq!(again.area_count(), 1);
}

/// "Keep it in PM's own folder" lets PM forget the chosen one, so what is in that comes first.
#[tokio::test(start_paused = true)]
async fn nothing_in_the_chosen_folder_is_forgotten_with_it() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    let whole = begin(&map, Some(drive.at.clone()));
    let id = whole.area.id.clone();
    let copy = drive.at.join([&id, ".part"].concat());
    let gone = drive.at.clone();
    let folder = |map: &Scripted| map.shelf.files().areas[0].folder.clone();
    drop(whole);
    // A copy is on a drive that isn't there, and the person wasn't told.
    map.shelf.files().areas[0].placing = true;
    std::fs::write(&copy, "half").unwrap();
    assert!(the(&map).place == Place::Here);
    drive.pull();
    assert!(map.keep_here(&id, Place::Here) == Err(Refusal::Differs));
    assert!(the(&map).place == Place::Away && folder(&map).is_some());
    drive.plug_in();
    assert!(map.keep_here(&id, Place::Away) == Err(Refusal::Differs));
    // It is there and can't be deleted.
    std::fs::remove_file(&copy).unwrap();
    std::fs::create_dir(&copy).unwrap();
    map.shelf.files().areas[0].placing = false;
    assert!(map.keep_here(&id, Place::Here) == Err(Refusal::StaysThere));
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert!(again.shelf.files().areas[0].placing && folder(&again).is_some());
    // All of it is there after all, and nowhere else.
    std::fs::remove_dir(&copy).unwrap();
    map.shelf.files().areas[0].placing = false;
    let area = map.shelf.files().areas[0].clone();
    write_area(&area.kept_at(dir.path()), &area);
    assert!(map.keep_here(&id, Place::Here) == Err(Refusal::Differs));
    assert!(the(&map).state == State::Ready && the(&map).folder.as_deref() == gone.to_str());
    assert!(area.kept_at(dir.path()).is_file());
    // Told that something can be there, the person can do without.
    std::fs::remove_file(area.kept_at(dir.path())).unwrap();
    for area in &mut map.shelf.files().areas {
        (area.end, area.placing) = (End::Closed, true);
    }
    assert!(the(&map).place == Place::Away);
    assert!(map.keep_here(&id, Place::Away).is_ok() && folder(&map).is_none());
}

/// The person would rather have it in PM's own folder than wait for the drive.
#[tokio::test]
async fn an_area_can_be_kept_in_pms_own_folder_after_all() {
    let (dir, map) = map();
    let drive = Drive::new(dir.path());
    let away = drive.at.clone();
    answers(&map, move |n, _| {
        if n == 39 {
            std::fs::remove_dir(&away).unwrap();
        }
        good()
    });
    map.run(begin(&map, Some(drive.at.clone()))).await;
    let area = the(&map);
    assert!(area.end == Some(End::Folder) && area.squares == TOWNS);
    // A copy that PM had begun there goes, where the folder is back.
    std::fs::create_dir(&drive.at).unwrap();
    std::fs::write(drive.at.join([&area.id, ".part"].concat()), "half").unwrap();
    let before = map.net().seen().len();
    assert!(map.keep_here(&area.id, Place::Here).is_ok());
    let area = the(&map);
    assert!(area.state == State::Ready && area.folder.is_none());
    assert!(area.bytes > 0 && area.bytes == map.area_bytes());
    assert_eq!(map.net().seen().len(), before, "nobody is asked");
    assert_eq!(map.look_in_areas(at(0, 0, 0)), Some(square_of(100)));
    assert!(std::fs::read_dir(&drive.at).unwrap().next().is_none());
    assert!(map.begin_next(&area.id).err() == Some(Refusal::NothingToGet));
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert!(the(&again).state == State::Ready);
    // Not while it is being downloaded, or waits for that. Others don't matter.
    let _part = map.begin("Another", town(), 13, None).ok().unwrap();
    assert!(map.keep_here(&area.id, Place::Here).is_ok());
    let part = another(&map, "B");
    assert!(map.keep_here(&part.area.id, Place::Here) == Err(Refusal::Busy));
}

// ---- a list that couldn't be read ----------------------------------------------------------------------------

#[tokio::test]
async fn a_list_that_couldnt_be_read_is_put_aside_and_its_files_stay() {
    let turns: [fn(&Scripted) -> bool; 3] = [
        |map| map.set_streaming(true).is_ok(),
        |map| map.set_streaming(false).is_ok(),
        |map| map.begin("Another", town(), 13, None).is_ok(),
    ];
    for write in turns {
        let dir = tempfile::tempdir().unwrap();
        let area = an_area('a', None);
        write_area(&area.incoming_at(dir.path()), &area);
        std::fs::write(dir.path().join("map.json"), "half a li").unwrap();
        let map = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
        assert!(write(&map));
        let aside = dir.path().join("map-unread-1.json");
        assert_eq!(std::fs::read(&aside).unwrap(), b"half a li");
        // Once: what is written after is PM's own.
        assert!(write(&map) || map.area_count() == 1);
        assert!(!dir.path().join("map-unread-2.json").exists());
        map.tidy(None);
        assert!(area.incoming_at(dir.path()).exists(), "it has an owner");
        // Nor is it known at the next start, when the list there is can be read.
        let next = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
        next.tidy(None);
        assert!(area.incoming_at(dir.path()).exists());
        assert!(map.list_unread() && next.list_unread(), "and it is said");
        // It says where somebody looked, so it goes with the rest, and that is said too.
        let left = next.forget();
        assert!(left.list_unread && !left.is_nothing() && !aside.exists());
        assert!(left.areas.is_empty() && !left.kept);
        assert!(!next.list_unread() && next.forget().is_nothing());
    }
}

/// The disk failed for a moment, just when PM started.
#[test]
fn a_list_that_can_be_read_after_all_is_used() {
    let turns: [fn(&Scripted) -> usize; 3] = [
        |map| {
            map.set_streaming(false).unwrap();
            1
        },
        |map| {
            map.begin("Another", town(), 13, None).ok().unwrap();
            2
        },
        |map| {
            assert!(map.forget().is_nothing());
            0
        },
    ];
    for write in turns {
        let (dir, before) = map();
        let area = an_area('a', None);
        write_area(&area.kept_at(dir.path()), &area);
        before.shelf.files().areas = vec![area.clone()];
        before.set_streaming(true).unwrap();
        let file = dir.path().join("map.json");
        let good = std::fs::read(&file).unwrap();
        std::fs::write(&file, "half a li").unwrap();
        let map = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
        assert!(map.list_unread() && map.area_count() == 0);
        std::fs::write(&file, good).unwrap();
        let count = write(&map);
        assert!(!map.list_unread() && !map.streaming());
        assert_eq!(map.area_count(), count);
        assert_eq!(area.kept_at(dir.path()).exists(), count > 0);
        assert!(!dir.path().join("map-unread-1.json").exists());
        let next = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
        assert!(next.area_count() == count && !next.list_unread());
    }
}

/// Clear is for the squares PM kept by itself.
#[tokio::test]
async fn clearing_the_kept_squares_leaves_the_areas() {
    let (_dir, map) = map();
    map.run(begin(&map, None)).await;
    let bytes = map.area_bytes();
    map.clear().unwrap();
    map.tidy(None);
    assert!(the(&map).state == State::Ready && map.area_bytes() == bytes);
    assert_eq!(map.look_in_areas(at(0, 0, 0)), Some(square_of(100)));
}
