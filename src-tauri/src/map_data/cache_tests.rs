// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The kept squares: found again, let go of in time and in turn, and unreadable without the store's key.

use super::*;
use crate::map_data::testing::{square_of, store};

const NOW: i64 = 1_790_000_000_000;
const DAY: i64 = 24 * 60 * 60 * 1000;

fn at(z: u32, x: u32, y: u32) -> Square {
    Square::new(z, x, y).unwrap()
}

struct Here {
    dir: tempfile::TempDir,
    store: Connection,
}

impl Here {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
            store: store(),
        }
    }

    fn cache(&self) -> CacheFile {
        for_store(&self.store, self.dir.path()).unwrap()
    }

    fn squares(&self) -> i64 {
        let conn = self.cache().open().ok().unwrap();
        conn.query_row("SELECT count(*) FROM squares", [], |r| r.get(0))
            .unwrap()
    }
}

#[test]
fn a_square_is_found_again_as_it_came_and_no_other_is() {
    let here = Here::new();
    assert!(
        existing(&here.store, here.dir.path()).is_none(),
        "no key yet"
    );
    let cache = here.cache();
    assert_eq!(cache.get(at(5, 1, 2), NOW), None);
    assert!(!cache.path.exists(), "looking begins nothing");
    cache.put(at(5, 1, 2), &square_of(300), NOW);
    cache.put(at(5, 2, 1), &[], NOW);
    assert_eq!(cache.get(at(5, 1, 2), NOW), Some(square_of(300)));
    assert_eq!(cache.get(at(5, 2, 1), NOW), Some(Vec::new()), "bare land");
    assert_eq!(cache.get(at(4, 1, 2), NOW), None);
    // The store finds the same file and the same key again.
    let again = existing(&here.store, here.dir.path()).unwrap();
    assert_eq!(again.get(at(5, 1, 2), NOW), Some(square_of(300)));
    cache.put(at(5, 1, 2), &square_of(7), NOW);
    assert_eq!(cache.get(at(5, 1, 2), NOW), Some(square_of(7)));
    assert_eq!(here.squares(), 2);
}

#[test]
fn the_file_shows_nothing_of_what_is_in_it() {
    let here = Here::new();
    let cache = here.cache();
    for x in 0..40 {
        cache.put(at(14, 8000 + x, 5000), &square_of(3000), NOW);
    }
    let bytes = fs::read(&cache.path).unwrap();
    assert!(bytes.len() > 40 * 3000);
    let holds = |needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    assert!(!holds(b"SQLite format 3"));
    assert!(!holds(b"squares"));
    assert!(!holds(&[0x5a; 16]));
}

/// A cache another store made isn't read. It is begun again with this store's key, and what was in it
/// is gone.
#[test]
fn another_stores_key_opens_nothing_and_the_file_starts_again() {
    let here = Here::new();
    let cache = here.cache();
    cache.put(at(9, 3, 3), &square_of(100), NOW);
    let other = store();
    ledger::store_id_for(&other, Mint::Always).unwrap();
    let theirs = CacheFile {
        path: cache.path.clone(),
        key: for_store(&other, here.dir.path()).unwrap().key,
    };
    assert_ne!(theirs.key.expose(), cache.key.expose());
    assert!(matches!(theirs.open(), Err(Trouble::Broken)));
    assert_eq!(theirs.get(at(9, 3, 3), NOW), None);
    assert!(!cache.path.exists(), "deleted, not kept for later");
    cache.put(at(9, 3, 3), &square_of(100), NOW);
    theirs.put(at(1, 0, 0), &square_of(5), NOW);
    assert_eq!(theirs.get(at(1, 0, 0), NOW), Some(square_of(5)));
    assert_eq!(theirs.get(at(9, 3, 3), NOW), None);
    // And two stores on one computer never share a file to begin with.
    assert_ne!(
        for_store(&other, here.dir.path()).unwrap().path,
        here.cache().path
    );
}

#[test]
fn a_damaged_file_or_another_pms_starts_again() {
    let here = Here::new();
    let cache = here.cache();
    for spoil in 0..3 {
        cache.put(at(9, 3, 3), &square_of(5000), NOW);
        assert!(cache.get(at(9, 3, 3), NOW).is_some());
        match spoil {
            0 => fs::write(&cache.path, b"not a database, and longer than a header").unwrap(),
            1 => {
                // A page in the middle, which only the square's own read meets.
                let mut bytes = fs::read(&cache.path).unwrap();
                let from = bytes.len() - 4096;
                bytes[from..].fill(0);
                fs::write(&cache.path, bytes).unwrap();
            }
            _ => {
                let conn = cache.open().ok().unwrap();
                conn.execute_batch("PRAGMA user_version = 9;").unwrap();
            }
        }
        assert_eq!(cache.get(at(9, 3, 3), NOW), None, "{spoil}");
        assert!(!cache.path.exists(), "{spoil}");
        cache.put(at(1, 0, 0), &square_of(5), NOW);
        assert_eq!(cache.get(at(1, 0, 0), NOW), Some(square_of(5)), "{spoil}");
    }
}

#[test]
fn a_busy_file_is_left_alone() {
    let here = Here::new();
    let cache = here.cache();
    cache.put(at(9, 3, 3), &square_of(5), NOW);
    let other = cache.open().ok().unwrap();
    other
        .execute_batch("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;")
        .unwrap();
    let busy = Trouble::from(
        Connection::open(&cache.path)
            .and_then(|c| {
                c.busy_timeout(Duration::ZERO)?;
                c.query_row("SELECT 1 FROM sqlite_master", [], |_| Ok(()))
            })
            .unwrap_err(),
    );
    assert!(matches!(busy, Trouble::NotNow));
    other.execute_batch("COMMIT;").unwrap();
    assert_eq!(cache.get(at(9, 3, 3), NOW), Some(square_of(5)));
}

#[test]
fn a_square_goes_after_thirty_days_however_often_it_is_looked_at() {
    let here = Here::new();
    let cache = here.cache();
    cache.put(at(9, 3, 3), &square_of(5), NOW);
    assert!(cache.get(at(9, 3, 3), NOW + 29 * DAY).is_some());
    assert!(cache.get(at(9, 3, 3), NOW + 30 * DAY).is_some());
    assert!(cache.get(at(9, 3, 3), NOW + 30 * DAY + 1).is_none());
    // Keeping another lets go of it, and so does looking after the file.
    cache.put(at(9, 4, 4), &square_of(5), NOW + 31 * DAY);
    assert_eq!(here.squares(), 1);
    cache.tidy(NOW + 40 * DAY);
    assert_eq!(here.squares(), 1);
    cache.tidy(NOW + 62 * DAY);
    assert!(!cache.path.exists(), "nothing left in it");
    // One from the future (a clock that ran ahead) would never get old.
    cache.put(at(9, 5, 5), &square_of(5), NOW + 100 * DAY);
    assert!(cache.get(at(9, 5, 5), NOW).is_none());
    cache.put(at(9, 6, 6), &square_of(5), NOW);
    assert_eq!(here.squares(), 1);
}

#[test]
fn a_full_cache_lets_go_of_what_was_used_longest_ago() {
    const SMALL: u64 = 2 << 20;
    let here = Here::new();
    let cache = here.cache();
    let packed = square_of(20_000);
    let keep = |x: i64| {
        let square = at(14, u32::try_from(x).unwrap(), 0);
        cache.put_within(square, &packed, NOW + x, SMALL);
    };
    for x in 0..90 {
        keep(x);
    }
    assert_eq!(here.squares(), 90, "they fit");
    // The first is looked at again, so it is no longer the one used longest ago.
    assert!(cache.get(at(14, 0, 0), NOW + 1000).is_some());
    for x in 2000..2030 {
        keep(x);
    }
    let there = |x: u32| cache.get(at(14, x, 0), NOW + 3000).is_some();
    assert!(there(0), "used since");
    assert!(!there(1) && !there(2), "used longest ago");
    assert!(there(2000) && there(2029));
    for x in 3000..3400 {
        keep(x);
    }
    let size = fs::metadata(&cache.path).unwrap().len();
    assert!(size <= SMALL && size > SMALL / 2, "{size}");
    const { assert!(CAP == 200 * 1024 * 1024) };
}

/// The person was told one number for the computer, however many vaults they open on it.
#[test]
fn every_stores_squares_share_the_room_and_the_others_go_first() {
    const SMALL: u64 = 2 << 20;
    let here = Here::new();
    let dir = here.dir.path();
    let packed = square_of(20_000);
    let fill = |cache: &CacheFile, squares: u32| {
        for x in 0..squares {
            cache.put_within(at(14, x, 0), &packed, NOW + i64::from(x), SMALL);
            assert!(bytes(dir) <= SMALL, "{x}");
        }
    };
    let (first, second) = (store(), store());
    let (first, second) = (
        for_store(&first, dir).unwrap(),
        for_store(&second, dir).unwrap(),
    );
    fill(&first, 25);
    fill(&second, 25);
    // The second was touched after the first, by the files' own times.
    for (cache, when) in [(&second, 2_000), (&first, 1_000)] {
        let file = fs::File::options().write(true).open(&cache.path).unwrap();
        let when = UNIX_EPOCH + Duration::from_secs(when);
        file.set_modified(when).unwrap();
        fs::File::options()
            .write(true)
            .open(kept_beside(&cache.path))
            .unwrap()
            .set_modified(when)
            .unwrap();
    }
    let cache = here.cache();
    fill(&cache, 25);
    assert_eq!(here.squares(), 25);
    assert!(first.path.exists() && second.path.exists(), "they all fit");
    fill(&cache, 60);
    assert!(
        !first.path.exists(),
        "the one untouched longest goes, whole"
    );
    assert!(!kept_beside(&first.path).exists());
    assert!(second.path.exists());
    assert_eq!(here.squares(), 60, "before any square of this store");
    fill(&cache, 300);
    assert!(!second.path.exists());
    assert!(cache.get(at(14, 0, 0), NOW).is_none(), "and then its own");
    assert!(cache.get(at(14, 299, 0), NOW).is_some());
    // It holds about 97, and lets go of 64 at a time.
    assert!(here.squares() > 30);
}

/// Letting go of the old squares reads those, by the index, and never the whole file: it runs while
/// someone waits for a map.
#[test]
fn old_squares_are_found_by_the_index_and_looked_for_once_an_hour() {
    let here = Here::new();
    let cache = here.cache();
    cache.put(at(9, 1, 1), &square_of(5), NOW - 30 * DAY);
    let conn = cache.open().ok().unwrap();
    let plan: Vec<String> = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {EXPIRE}"))
        .unwrap()
        .query_map([0, 1], |r| r.get(3))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let by_index = plan.iter().filter(|s| s.contains("squares_fetched"));
    assert_eq!(by_index.count(), 2, "{plan:?}");
    assert!(!plan.iter().any(|s| s.contains("SCAN")), "{plan:?}");
    drop(conn);
    // Kept half an hour ago: the old one stays in the file for now, and isn't answered.
    let kept = |at: i64| {
        let at = UNIX_EPOCH + Duration::from_millis(at.unsigned_abs());
        let file = fs::File::create(kept_beside(&cache.path)).unwrap();
        file.set_modified(at).unwrap();
    };
    kept(NOW + 1);
    cache.put(at(9, 2, 2), &square_of(5), NOW + HOUR_MS / 2);
    assert_eq!(here.squares(), 2);
    assert_eq!(cache.get(at(9, 1, 1), NOW + HOUR_MS / 2), None);
    cache.put(at(9, 3, 3), &square_of(5), NOW + 1 + HOUR_MS);
    assert_eq!(here.squares(), 2, "an hour on it went");
    assert_eq!(modified(&kept_beside(&cache.path)), Some(NOW + 1 + HOUR_MS));
}

/// PM ended, or the disk was full, while the file was being begun.
#[test]
fn a_file_that_was_never_finished_starts_again() {
    let here = Here::new();
    let cache = here.cache();
    cache.put(at(9, 3, 3), &square_of(5), NOW);
    let conn = cache.open().ok().unwrap();
    conn.execute_batch("PRAGMA user_version = 0;").unwrap();
    drop(conn);
    assert!(matches!(cache.open(), Err(Trouble::Broken)));
    cache.put(at(9, 4, 4), &square_of(6), NOW);
    assert_eq!(cache.get(at(9, 4, 4), NOW), Some(square_of(6)));
    assert_eq!(here.squares(), 1);
}

#[test]
fn a_square_is_answered_though_the_look_cant_be_written_down() {
    let here = Here::new();
    let cache = here.cache();
    cache.put(at(9, 3, 3), &square_of(5), NOW);
    let conn = cache.open().ok().unwrap();
    conn.execute_batch(
        "CREATE TRIGGER full BEFORE UPDATE ON squares BEGIN SELECT RAISE(ABORT, 'full'); END;",
    )
    .unwrap();
    drop(conn);
    assert_eq!(cache.get(at(9, 3, 3), NOW + 1), Some(square_of(5)));
}

#[test]
fn clearing_takes_every_stores_squares_and_nothing_else_in_the_folder() {
    let here = Here::new();
    let theirs = store();
    here.cache().put(at(1, 0, 0), &square_of(5000), NOW);
    for_store(&theirs, here.dir.path())
        .unwrap()
        .put(at(1, 0, 0), &square_of(5000), NOW);
    let folder = here.dir.path().join(FOLDER);
    fs::write(folder.join("cache-left.db-journal"), b"left behind").unwrap();
    fs::create_dir(folder.join("areas")).unwrap();
    assert!(bytes(here.dir.path()) > 10_000);
    let kept = kept_beside(&here.cache().path);
    assert!(kept.exists());
    clear(here.dir.path()).unwrap();
    assert_eq!(bytes(here.dir.path()), 0);
    assert!(!kept.exists());
    assert!(folder.join("areas").is_dir());
    fs::remove_dir(folder.join("areas")).unwrap();
    clear(here.dir.path()).unwrap();
    assert!(!folder.exists(), "an empty folder isn't left");
    clear(here.dir.path()).unwrap();
}

/// A cache whose store may never be opened here again goes, unread, a month after a square was last kept
/// in it, whoever looked at one since.
#[test]
fn a_cache_goes_unread_a_month_after_its_last_square() {
    let here = Here::new();
    let cache = here.cache();
    let touch = |when: i64| {
        let file = fs::File::options().write(true).open(&cache.path).unwrap();
        file.set_modified(UNIX_EPOCH + Duration::from_millis(when.unsigned_abs()))
            .unwrap();
    };
    let there_at = |now: i64| {
        drop_untouched(here.dir.path(), now);
        cache.path.exists()
    };
    cache.put(at(1, 0, 0), &square_of(5), NOW);
    assert!(cache.get(at(1, 0, 0), NOW + 20 * DAY).is_some());
    touch(NOW + 20 * DAY);
    assert_eq!(modified(&kept_beside(&cache.path)), Some(NOW));
    assert!(there_at(NOW + 30 * DAY));
    assert!(!there_at(NOW + 30 * DAY + 1), "looked at ten days ago");
    assert!(!kept_beside(&cache.path).exists());
    // One that doesn't say when goes by its own time.
    cache.put(at(1, 0, 0), &square_of(5), NOW);
    fs::remove_file(kept_beside(&cache.path)).unwrap();
    touch(NOW + 20 * DAY);
    assert!(there_at(NOW + 50 * DAY));
    assert!(!there_at(NOW + 51 * DAY));
    // What is left without its cache goes too.
    cache.say_kept(NOW).unwrap();
    drop_untouched(here.dir.path(), NOW + 31 * DAY);
    assert!(!kept_beside(&cache.path).exists());
}

/// After "remove PM completely" PM's own folder is gone on purpose, and PM may still be running.
#[test]
fn keeping_a_square_never_makes_pms_own_folder() {
    let here = Here::new();
    let cache = here.cache();
    fs::remove_dir_all(here.dir.path()).unwrap();
    cache.put(at(1, 0, 0), &square_of(5), NOW);
    assert!(!here.dir.path().exists());
}

#[test]
fn a_key_pm_didnt_make_is_replaced() {
    let here = Here::new();
    here.cache().put(at(1, 0, 0), &square_of(5), NOW);
    for bad in ["", "x'; DROP TABLE settings; --", &"g".repeat(64)] {
        db::set_setting(&here.store, KEY, bad).unwrap();
        assert!(existing(&here.store, here.dir.path()).is_none(), "{bad}");
        let cache = here.cache();
        assert_eq!(cache.key.expose().len(), 64);
        cache.put(at(1, 0, 0), &square_of(6), NOW);
        assert_eq!(cache.get(at(1, 0, 0), NOW), Some(square_of(6)));
    }
}
