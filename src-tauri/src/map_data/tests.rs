// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The switch, and one request for a square however many ask, counted at the network edge.

use std::time::Duration;

use super::choices;
use super::testing::{gz, serve, site, square_of, SHEET_URL};
use super::*;
use crate::mods::netfetch::fake::ScriptedHops;

type Scripted = MapData<ScriptedHops>;

fn at(z: u32, x: u32, y: u32) -> Square {
    Square::new(z, x, y).unwrap()
}

fn map() -> (tempfile::TempDir, Arc<Scripted>) {
    let dir = tempfile::tempdir().unwrap();
    let map = MapData::over(site(gz(&square_of(100))), dir.path().to_path_buf());
    (dir, Arc::new(map))
}

/// Every address asked for, and every name looked up on the way to one.
fn asked(map: &Scripted) -> (Vec<String>, usize) {
    let urls = map.net().seen().into_iter().map(|s| s.url).collect();
    (urls, map.net().looked_up().len())
}

fn squares_asked(map: &Scripted) -> usize {
    asked(map).0.iter().filter(|u| *u != SHEET_URL).count()
}

#[tokio::test]
async fn nothing_is_asked_of_anyone_before_the_switch_is_on() {
    let (dir, map) = map();
    assert!(!map.streaming());
    for _ in 0..3 {
        assert!(matches!(map.fetch(at(1, 0, 0)).await, Fetched::Off));
    }
    assert_eq!(map.credit(), source::CREDIT);
    assert_eq!(asked(&map), (Vec::new(), 0), "not even a lookup");
    map.set_streaming(true).unwrap();
    assert_eq!(asked(&map), (Vec::new(), 0), "nor for turning it on");
    assert!(matches!(map.fetch(at(1, 0, 0)).await, Fetched::Here(_)));
    assert_eq!(asked(&map).0.len(), 2);
    // The choice is this computer's, and is still there the next time PM starts.
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert!(again.streaming());
    map.set_streaming(false).unwrap();
    assert!(matches!(map.fetch(at(1, 1, 0)).await, Fetched::Off));
    assert_eq!(asked(&map).0.len(), 2);
    let again = MapData::over(ScriptedHops::new(), dir.path().to_path_buf());
    assert!(!again.streaming());
}

#[tokio::test]
async fn on_counts_only_once_it_is_written_and_off_counts_at_once() {
    let (dir, map) = map();
    map.set_streaming(true).unwrap();
    // In the file's place, something that can be neither written over nor deleted as a file.
    let file = dir.path().join(choices::FILE);
    std::fs::remove_file(&file).unwrap();
    std::fs::create_dir(&file).unwrap();
    assert!(map.set_streaming(false).is_err());
    assert!(!map.streaming(), "off, whatever the file says");
    assert!(map.set_streaming(true).is_err());
    assert!(!map.streaming(), "a yes that can't be kept is not a yes");
    // Where nothing can be written and there is no file, it is off without one.
    std::fs::remove_dir_all(dir.path()).unwrap();
    map.set_streaming(false).unwrap();
}

/// Squares waiting to be kept hold the files, one after the other, and none of them holds up an "off".
#[test]
fn off_doesnt_wait_for_the_files() {
    for off in [
        (|map| map.set_streaming(false).is_ok()) as fn(&Scripted) -> bool,
        |map| map.forget().is_nothing(),
    ] {
        let (dir, map) = map();
        map.set_streaming(true).unwrap();
        let mut switch = map.shelf.switch.subscribe();
        let keeping = map.shelf.files();
        std::thread::scope(|threads| {
            let turned = threads.spawn(|| off(&map));
            let began = std::time::Instant::now();
            while !switch.has_changed().unwrap() && began.elapsed() < Duration::from_secs(20) {
                std::thread::sleep(Duration::from_millis(1));
            }
            assert!(
                !*switch.borrow_and_update(),
                "off, with the files still held"
            );
            assert!(!turned.is_finished(), "and not written yet");
            drop(keeping);
            assert!(turned.join().unwrap());
        });
        assert!(!choices::read(dir.path()).switches.streaming);
    }
}

/// Nor for a disk that takes its time over the list.
#[test]
fn off_doesnt_wait_while_the_list_is_written() {
    let (_dir, map) = map();
    map.set_streaming(true).unwrap();
    let turning = Arc::clone(&map);
    let (tell, told) = std::sync::mpsc::channel();
    choices::MEANWHILE.set(Some(Box::new(move || {
        let (map, done) = (Arc::clone(&turning), std::sync::mpsc::channel());
        std::thread::spawn(move || {
            map.turn(false);
            let _ = done.0.send(());
        });
        let off = done.1.recv_timeout(Duration::from_secs(5)).is_ok();
        let _ = tell.send(off);
    })));
    map.shelf.save(&mut map.shelf.files()).unwrap();
    choices::MEANWHILE.set(None);
    assert!(told.recv().unwrap(), "off, with the disk still writing");
}

#[tokio::test(start_paused = true)]
async fn turning_it_off_answers_whoever_waits_and_stops_what_is_on_its_way() {
    let (_dir, map) = map();
    map.set_streaming(true).unwrap();
    assert!(matches!(map.fetch(at(0, 0, 0)).await, Fetched::Here(_)));
    map.net().send_takes(Duration::from_secs(5));
    // Six on the wire and four waiting for their turn.
    let waiting: Vec<_> = (0..10)
        .map(|x| {
            let map = Arc::clone(&map);
            tokio::spawn(async move { matches!(map.fetch(at(6, x, 0)).await, Fetched::Off) })
        })
        .collect();
    tokio::time::sleep(Duration::from_secs(1)).await;
    let before = squares_asked(&map);
    assert_eq!(before, 1 + 6);
    // Off and on again, faster than anyone could look: what waited is still not wanted.
    map.set_streaming(false).unwrap();
    map.set_streaming(true).unwrap();
    for one in waiting {
        assert!(one.await.unwrap());
    }
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(squares_asked(&map), before, "the four never went out");
    assert!(map
        .fetching
        .lock()
        .unwrap()
        .values()
        .all(|f| f.upgrade().is_none()));
}

#[tokio::test(start_paused = true)]
async fn two_who_ask_for_one_square_share_one_request() {
    let (_dir, map) = map();
    map.set_streaming(true).unwrap();
    map.net().send_takes(Duration::from_secs(1));
    let ask = |square| {
        let map = Arc::clone(&map);
        tokio::spawn(async move {
            match map.fetch(square).await {
                Fetched::Here(got) => got.data == square_of(100),
                _ => false,
            }
        })
    };
    let first = ask(at(7, 3, 4));
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let second = ask(at(7, 3, 4));
    let other = ask(at(7, 4, 3));
    for one in [first, second, other] {
        assert!(one.await.unwrap());
    }
    assert_eq!(squares_asked(&map), 2);
    // Nothing is held here: once everyone has their answer the next to ask makes a request.
    assert!(ask(at(7, 3, 4)).await.unwrap());
    assert_eq!(squares_asked(&map), 3);
}

#[tokio::test(start_paused = true)]
async fn the_request_goes_on_when_the_first_to_ask_leaves_and_stops_with_the_last() {
    let (_dir, map) = map();
    map.set_streaming(true).unwrap();
    assert!(matches!(map.fetch(at(0, 0, 0)).await, Fetched::Here(_)));
    map.net().send_takes(Duration::from_secs(4));
    let ask = || {
        let map = Arc::clone(&map);
        tokio::spawn(async move { matches!(map.fetch(at(7, 3, 4)).await, Fetched::Here(_)) })
    };
    let (first, second) = (ask(), ask());
    tokio::time::sleep(Duration::from_secs(1)).await;
    first.abort();
    assert!(second.await.unwrap(), "the other still gets its square");
    assert_eq!(squares_asked(&map), 2);
    let last = ask();
    tokio::time::sleep(Duration::from_secs(1)).await;
    last.abort();
    tokio::time::sleep(Duration::from_secs(1)).await;
    let left = map.fetching.lock().unwrap();
    assert!(left.values().all(|f| f.upgrade().is_none()), "dropped");
}

/// Nothing these files print, panic with or build a sentence from can say which square it was, which area,
/// or the cache's key: a line that prints is one fixed sentence, and nothing else here can reach a log.
#[test]
fn no_log_line_can_name_a_square_an_area_or_the_key() {
    let files = [
        ("mod.rs", include_str!("mod.rs"), 0),
        ("choices.rs", include_str!("choices.rs"), 0),
        ("areas.rs", include_str!("areas.rs"), 0),
        ("download.rs", include_str!("download.rs"), 0),
        ("folders.rs", include_str!("folders.rs"), 0),
        ("grid.rs", include_str!("grid.rs"), 0),
        ("line.rs", include_str!("line.rs"), 0),
        ("looks.rs", include_str!("../looks.rs"), 0),
        ("mbtiles.rs", include_str!("mbtiles.rs"), 0),
        ("shelf.rs", include_str!("shelf.rs"), 0),
        // Given somebody's address to place, or knowing which countries they know people in.
        ("address.rs", include_str!("address.rs"), 0),
        ("geo.rs", include_str!("geo.rs"), 0),
        ("lists.rs", include_str!("lists.rs"), 0),
        (
            "place_calls.rs",
            include_str!("../mods/api/place_calls.rs"),
            0,
        ),
        // The two `format!`s are the cache's file name and the square's own address.
        ("cache.rs", include_str!("cache.rs"), 1),
        ("source.rs", include_str!("source.rs"), 2),
        ("map_calls.rs", include_str!("../mods/api/map_calls.rs"), 0),
    ];
    for (name, source, formats) in files {
        let code: String = source
            .split("#[cfg(test)]\nmod tests")
            .next()
            .unwrap()
            .lines()
            .filter(|line| !line.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        for word in [
            "dbg!",
            "panic!",
            "todo!",
            "unreachable!",
            "assert",
            ".expect(",
            ".unwrap()",
            "log::",
            "tracing::",
            "derive(Debug",
            ", Debug",
            "write!",
        ] {
            assert!(!code.contains(word), "{name}: {word}");
        }
        assert_eq!(code.matches("format!").count(), formats, "{name}");
        for printed in code.split("println!(").skip(1) {
            let said = printed.split(");").next().unwrap().trim();
            let sentence = said.strip_prefix('"').and_then(|s| s.strip_suffix('"'));
            assert!(
                sentence.is_some_and(|s| !s.contains(['"', '{', '\\'])),
                "{name}: {said}"
            );
        }
    }
}

/// A square that couldn't be fetched is asked for again by the next who wants it.
#[tokio::test]
async fn a_failure_isnt_remembered() {
    let (_dir, map) = map();
    map.set_streaming(true).unwrap();
    assert!(matches!(map.fetch(at(0, 0, 0)).await, Fetched::Here(_)));
    serve(map.net(), b"not a square".to_vec());
    assert!(matches!(
        map.fetch(at(1, 0, 0)).await,
        Fetched::Failed(FetchError::Unavailable)
    ));
    serve(map.net(), square_of(3));
    assert!(matches!(map.fetch(at(1, 0, 0)).await, Fetched::Here(_)));
}

#[test]
fn a_square_kept_is_seen_again_with_streaming_off_and_a_clear_is_final() {
    let (dir, map) = map();
    let store = super::testing::store();
    let cache = cache::for_store(&store, dir.path()).unwrap();
    let packed = gz(&square_of(100));
    let square = at(9, 1, 2);
    map.set_streaming(true).unwrap();
    let era = map.era();
    map.keep(&cache, square, &packed, era);
    map.keep(&cache, at(9, 2, 2), &[], era);
    map.set_streaming(false).unwrap();
    assert_eq!(map.look(&cache, square), Some(square_of(100)));
    assert_eq!(map.look(&cache, at(9, 2, 2)), Some(Vec::new()));
    assert_eq!(map.look(&cache, at(9, 3, 2)), None);
    assert!(map.kept_bytes() > 0);
    // Asked for before it was turned off, arrived after: not kept. Nor one from before a clear.
    map.keep(&cache, at(9, 4, 2), &packed, era);
    assert_eq!(map.look(&cache, at(9, 4, 2)), None);
    let era = map.era();
    map.clear().unwrap();
    assert_eq!(map.kept_bytes(), 0);
    map.keep(&cache, square, &packed, era);
    assert_eq!(map.look(&cache, square), None);
    assert_eq!(map.kept_bytes(), 0);
    map.keep(&cache, square, &packed, map.era());
    assert!(map.look(&cache, square).is_some());
}

/// The wipe's and the uninstall's: nothing kept, the switch off now and at the next start, and PM's own
/// folder and what else is in it left alone.
#[test]
fn forgetting_the_map_leaves_nothing_of_it() {
    let (dir, map) = map();
    let cache = cache::for_store(&super::testing::store(), dir.path()).unwrap();
    std::fs::write(dir.path().join("vault-meta.json"), "{}").unwrap();
    map.set_streaming(true).unwrap();
    let era = map.era();
    map.keep(&cache, at(9, 1, 2), &gz(&square_of(100)), era);
    assert!(map.kept_bytes() > 0);
    assert!(map.forget().is_nothing());
    assert!(!map.streaming());
    let left: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(left, ["vault-meta.json"]);
    // One that was on its way doesn't bring the folder back.
    map.keep(&cache, at(9, 1, 2), &gz(&square_of(100)), era);
    assert_eq!(map.kept_bytes(), 0);
    assert!(map.forget().is_nothing());
}
