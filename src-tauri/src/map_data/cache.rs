// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The squares already looked at, kept on this computer so they needn't be fetched again:
//! `data_dir/map/cache-<store id>.db`, none older than [`KEEP_DAYS`], and at most [`CAP`] over every store
//! opened on this computer. When that is full, other stores' files go first, whole, the one untouched
//! longest before the others (they can't be read here), and then this store's squares, the one used
//! longest ago first.
//!
//! **An empty file beside each says when a square was last kept in it** (`cache-<store id>.kept`, by its
//! own modification time, to the hour). It is how a file that can't be read is known to hold nothing
//! younger than a month: the cache's own time moves whenever someone looks at a square.
//!
//! **It says where someone looked,** which can be a friend's street, so the file is encrypted (SQLCipher)
//! with a random key of its own, and the key is kept in the store it belongs to (`settings`,
//! [`KEY`]). Whoever can't open the vault can't open the file. The key leaves in no backup
//! (`backup::strip`), and the file itself is in none (`backup::pack` lists what goes).
//!
//! **It is only a cache.** A file that this store's key doesn't open, that is damaged or that another
//! PM made is deleted and begun again. A file that is only busy is left alone and done without. Nothing
//! here fails a call, and nothing is logged: SQLite's own words can repeat a statement, and one of them
//! holds the key.
//!
//! The file is opened for each use and closed after it, so there is none open when the vault closes,
//! the person clears it or PM's data is removed. The caller holds one lock around each use
//! ([`super::MapData`]).

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, ErrorCode, OptionalExtension};

use super::source::Square;
use crate::db;
use crate::error::Error;
use crate::mods::ledger::{self, Mint};
use crate::secret::Secret;

/// The folder under PM's data folder that holds what PM keeps of the map.
pub const FOLDER: &str = "map";
const PREFIX: &str = "cache-";
/// `settings` key of the cache's key: 64 hex characters, made at random when the first square is kept.
pub const KEY: &str = "map_cache_key";

/// The most the squares may take up, every store's together.
pub const CAP: u64 = 200 << 20;
/// How long a square is kept, from when it was fetched.
pub const KEEP_DAYS: i64 = 30;
const KEEP_MS: i64 = KEEP_DAYS * 24 * 60 * 60 * 1000;
/// How far ahead of the clock a square may say it was fetched before it isn't believed (a clock put
/// right since). Past it the square goes, or it would outstay its month.
const AHEAD_MS: i64 = 24 * 60 * 60 * 1000;
/// How many squares go at a time when the file is full.
const EVICTED_AT_ONCE: u32 = 64;
/// How often, at most, keeping a square also looks for the old ones and writes down when it was. In
/// between, [`CacheFile::get`] answers none that is too old, and [`CacheFile::tidy`] comes round.
const HOUR_MS: i64 = 60 * 60 * 1000;

const FORMAT: i64 = 1;
/// All of it or none. The squares themselves come last in their row, so that reading the numbers before
/// them doesn't read, and decrypt, them. `crc` is the square's checksum: a page a power cut left empty is
/// nothing wrong to SQLCipher, and would be a square with a hole in it for a month.
const SCHEMA: &str = "\
    BEGIN; \
    CREATE TABLE squares( \
        id INTEGER PRIMARY KEY, \
        z INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, \
        fetched_at INTEGER NOT NULL, \
        used_at INTEGER NOT NULL, \
        crc INTEGER NOT NULL, \
        data BLOB NOT NULL, \
        UNIQUE(z, x, y)); \
    CREATE INDEX squares_fetched ON squares(fetched_at); \
    CREATE INDEX squares_used ON squares(used_at); \
    PRAGMA user_version = 1; \
    COMMIT;";
/// Two bounds and not `NOT BETWEEN`, which no index answers: that read the whole file.
const EXPIRE: &str = "DELETE FROM squares WHERE fetched_at < ?1 OR fetched_at > ?2";

/// One store's cache on this computer. No `Debug`: it holds the key.
pub struct CacheFile {
    path: PathBuf,
    key: Secret,
}

/// Why a cache couldn't be used.
enum Trouble {
    /// Another key's, damaged, or another PM's: it starts again.
    Broken,
    /// Anything else (busy, a full disk): it is left as it is, and done without this time.
    NotNow,
}

impl From<rusqlite::Error> for Trouble {
    fn from(e: rusqlite::Error) -> Self {
        match e.sqlite_error_code() {
            Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => Self::Broken,
            _ => Self::NotNow,
        }
    }
}

impl From<Error> for Trouble {
    fn from(e: Error) -> Self {
        match e {
            Error::Sqlite(e) => e.into(),
            Error::Other(why) if why == db::WRONG_KEY_OR_CORRUPT_MSG => Self::Broken,
            _ => Self::NotNow,
        }
    }
}

/// The open store's cache, if it has kept a square before. Reads the store only.
pub fn existing(conn: &Connection, data_dir: &Path) -> Option<CacheFile> {
    let store = ledger::read_store_id(conn).ok()??;
    let key = read_key(conn)?;
    Some(CacheFile {
        path: path_of(data_dir, &store),
        key,
    })
}

/// The open store's cache, with a store id and a key made for it when it has none.
pub fn for_store(conn: &Connection, data_dir: &Path) -> Option<CacheFile> {
    let store = ledger::store_id_for(conn, Mint::Always).ok()??;
    let key = match read_key(conn) {
        Some(key) => key,
        None => {
            let mut fresh = zeroize::Zeroizing::new([0u8; 32]);
            getrandom::fill(fresh.as_mut_slice()).ok()?;
            let key = Secret::from(hex::encode(fresh.as_slice()));
            db::set_setting(conn, KEY, key.expose()).ok()?;
            key
        }
    };
    Some(CacheFile {
        path: path_of(data_dir, &store),
        key,
    })
}

/// The key the store keeps, if it is one PM could have made.
fn read_key(conn: &Connection) -> Option<Secret> {
    let key = Secret::from(db::get_setting(conn, KEY).ok()??);
    let ours = key.expose().len() == 64 && key.expose().bytes().all(|b| b.is_ascii_hexdigit());
    ours.then_some(key)
}

fn path_of(data_dir: &Path, store: &str) -> PathBuf {
    data_dir.join(FOLDER).join(format!("{PREFIX}{store}.db"))
}

/// The oldest and the newest a square may say it was fetched.
fn believed(now: i64) -> (i64, i64) {
    (now - KEEP_MS, now + AHEAD_MS)
}

impl CacheFile {
    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The square as it was kept, if it is here and not too old. It counts as used.
    pub fn get(&self, at: Square, now: i64) -> Option<Vec<u8>> {
        let (z, x, y) = at.numbers();
        let (oldest, newest) = believed(now);
        self.run(false, |conn| {
            let found: Option<(i64, u32, Vec<u8>)> = conn
                .query_row(
                    "SELECT id, crc, data FROM squares \
                     WHERE z = ?1 AND x = ?2 AND y = ?3 AND fetched_at BETWEEN ?4 AND ?5",
                    params![z, x, y, oldest, newest],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            if let Some((id, crc, data)) = &found {
                if *crc != crc_of(data) {
                    // Damaged like any other file that is, so it starts again.
                    let damaged = rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT);
                    return Err(rusqlite::Error::SqliteFailure(damaged, None));
                }
                // On a full disk this fails, and the square is here all the same.
                let _ = conn.execute(
                    "UPDATE squares SET used_at = ?2 WHERE id = ?1",
                    params![id, now],
                );
            }
            Ok(found.map(|(.., data)| data))
        })
        .flatten()
    }

    /// Keep a square, and let go of what is too old or no longer fits.
    pub fn put(&self, at: Square, packed: &[u8], now: i64) {
        self.put_within(at, packed, now, CAP);
    }

    fn put_within(&self, at: Square, packed: &[u8], now: i64, cap: u64) {
        let (z, x, y) = at.numbers();
        // What it adds to the file at the most: whole pages, each with a little of its own in it, and a
        // few for the table and its indexes.
        let adds = (packed.len() as u64 / 4000 + 8) * 4096;
        let expiring = !self.kept_lately(now);
        let kept = self.run(true, |conn| {
            let room = self.make_way(used(conn)? + adds, cap);
            let tx = conn.unchecked_transaction()?;
            if expiring {
                expire(&tx, now)?;
            }
            while used(&tx)? + adds > room {
                let gone = tx.execute(
                    "DELETE FROM squares WHERE id IN \
                     (SELECT id FROM squares ORDER BY used_at, id LIMIT ?1)",
                    [EVICTED_AT_ONCE],
                )?;
                if gone == 0 {
                    // Another store's file that wouldn't go has the room.
                    return Ok(false);
                }
            }
            tx.execute(
                "INSERT OR REPLACE INTO squares(z, x, y, fetched_at, used_at, crc, data) \
                 VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6)",
                params![z, x, y, now, crc_of(packed), packed],
            )?;
            tx.commit()?;
            Ok(true)
        });
        // Asked again: a file begun anew has lost its own.
        if kept == Some(true) && !self.kept_lately(now) {
            let _ = self.say_kept(now);
        }
    }

    /// Delete other stores' caches, the one untouched longest first, until this one can be `ours` bytes
    /// within `cap`. Returns what is left for this one.
    fn make_way(&self, ours: u64, cap: u64) -> u64 {
        let Some(folder) = self.path.parent() else {
            return cap;
        };
        // The file never gets smaller, whatever is let go of inside it.
        let ours = ours.max(fs::metadata(&self.path).map_or(0, |m| m.len()));
        let mut others: Vec<_> = caches(folder)
            .into_iter()
            .filter(|(path, _)| *path != self.path)
            .collect();
        others.sort_by_key(|(_, cache)| cache.touched);
        let mut theirs: u64 = others.iter().map(|(_, cache)| cache.bytes).sum();
        for (path, cache) in others {
            if theirs + ours <= cap {
                break;
            }
            if remove(&path).is_ok() {
                theirs -= cache.bytes;
            }
        }
        cap.saturating_sub(theirs)
    }

    /// Whether a square was kept here less than an hour ago, by the file that says so.
    fn kept_lately(&self, now: i64) -> bool {
        modified(&kept_beside(&self.path)).is_some_and(|at| at <= now && now - at < HOUR_MS)
    }

    fn say_kept(&self, now: i64) -> io::Result<()> {
        let at = UNIX_EPOCH + Duration::from_millis(now.unsigned_abs());
        fs::File::create(kept_beside(&self.path))?.set_modified(at)
    }

    /// Let go of the squares that are too old, and of the file when it holds no other.
    pub fn tidy(&self, now: i64) {
        let left = self.run(false, |conn| {
            expire(conn, now)?;
            conn.query_row("SELECT EXISTS(SELECT 1 FROM squares)", [], |r| {
                r.get::<_, bool>(0)
            })
        });
        if left == Some(false) {
            let _ = remove(&self.path);
        }
    }

    /// Do `work` on the file. One that can't be used is begun again, once; `make` says whether to begin
    /// one where there is none. `None` when there is nothing to work on.
    fn run<T>(&self, make: bool, work: impl Fn(&Connection) -> rusqlite::Result<T>) -> Option<T> {
        for _ in 0..2 {
            if !self.path.exists() {
                if !make {
                    return None;
                }
                // Only this folder is made, never PM's own: after "remove PM completely" that one is gone
                // on purpose, and PM, still running, must not bring it back. Usually it is there already.
                let _ = fs::create_dir(self.path.parent()?);
            }
            match self.open().and_then(|conn| Ok(work(&conn)?)) {
                Ok(done) => return Some(done),
                Err(Trouble::NotNow) => return None,
                Err(Trouble::Broken) => remove(&self.path).ok()?,
            }
        }
        None
    }

    fn open(&self) -> Result<Connection, Trouble> {
        let conn = db::open_beside(&self.path, self.key.expose())?;
        // Not waiting for the disk: what a power cut spoils is fetched again.
        conn.execute_batch("PRAGMA synchronous = OFF;")?;
        match conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? {
            // New, or one that was never finished, which would be in the way for good.
            0 => conn.execute_batch(SCHEMA).map_err(|_| Trouble::Broken)?,
            FORMAT => {}
            _ => return Err(Trouble::Broken),
        }
        Ok(conn)
    }
}

fn crc_of(data: &[u8]) -> u32 {
    let mut crc = flate2::Crc::new();
    crc.update(data);
    crc.sum()
}

fn expire(conn: &Connection, now: i64) -> rusqlite::Result<usize> {
    let (oldest, newest) = believed(now);
    conn.execute(EXPIRE, params![oldest, newest])
}

/// What the squares take up in the file, in bytes. Room that is free inside it is used again, not counted.
fn used(conn: &Connection) -> rusqlite::Result<u64> {
    // In one sum, as `backup::strip` asks: on its own, SQLCipher's `PRAGMA page_size` answers with text.
    conn.query_row(
        "SELECT ((SELECT page_count FROM pragma_page_count) \
               - (SELECT freelist_count FROM pragma_freelist_count)) \
              * (SELECT page_size FROM pragma_page_size)",
        [],
        |r| r.get::<_, i64>(0),
    )
    .map(i64::unsigned_abs)
}

/// The file beside a cache that says when a square was last kept in it.
fn kept_beside(cache: &Path) -> PathBuf {
    cache.with_extension("kept")
}

/// The journal SQLite writes beside a cache, and may leave there.
fn journal_beside(cache: &Path) -> PathBuf {
    let mut journal = cache.as_os_str().to_owned();
    journal.push("-journal");
    journal.into()
}

fn modified(path: &Path) -> Option<i64> {
    fs::metadata(path).ok()?.modified().ok().map(ms)
}

/// A file's time as the squares have theirs. One from before 1970 is as old as can be.
fn ms(at: SystemTime) -> i64 {
    at.duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|since| i64::try_from(since.as_millis()).ok())
        .unwrap_or(0)
}

/// Every cache's files in `folder`, whichever store's: the cache, what says when a square was last kept in
/// it, and the journal SQLite may have left.
fn all(folder: &Path) -> Vec<fs::DirEntry> {
    fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry.file_type().is_ok_and(|t| t.is_file())
                && entry.file_name().to_string_lossy().starts_with(PREFIX)
        })
        .collect()
}

/// One store's files together.
#[derive(Default)]
struct Files {
    bytes: u64,
    /// When one of them last changed, a look at a square included.
    touched: Option<i64>,
}

/// The caches in `folder` by their own path, a cache that is gone and left something beside it included.
fn caches(folder: &Path) -> BTreeMap<PathBuf, Files> {
    let mut caches: BTreeMap<PathBuf, Files> = BTreeMap::new();
    for entry in all(folder) {
        let name = entry.file_name().to_string_lossy().into_owned();
        let cache = match name.strip_suffix("-journal") {
            Some(cache) => folder.join(cache),
            None if name.ends_with(".kept") => entry.path().with_extension("db"),
            None => entry.path(),
        };
        let files = caches.entry(cache).or_default();
        if let Ok(about) = entry.metadata() {
            files.bytes += about.len();
            files.touched = files.touched.max(about.modified().ok().map(ms));
        }
    }
    caches
}

/// What the caches take up on this computer.
pub fn bytes(data_dir: &Path) -> u64 {
    let size = |entry: &fs::DirEntry| entry.metadata().map_or(0, |m| m.len());
    all(&data_dir.join(FOLDER)).iter().map(size).sum()
}

/// Delete every cache on this computer, whichever store's.
pub fn clear(data_dir: &Path) -> io::Result<()> {
    let folder = data_dir.join(FOLDER);
    let mut first = Ok(());
    for entry in all(&folder) {
        let gone = fs::remove_file(entry.path());
        first = first.and(gone);
    }
    // Only when nothing else is in it.
    let _ = fs::remove_dir(folder);
    first
}

/// Delete the caches no square was kept in for [`KEEP_DAYS`], unread: every square in them is older than
/// that, and their store may never be opened here again. One that doesn't say when goes by when it was
/// last touched, which is no earlier.
pub fn drop_untouched(data_dir: &Path, now: i64) {
    let (oldest, newest) = believed(now);
    for (path, files) in caches(&data_dir.join(FOLDER)) {
        let kept = modified(&kept_beside(&path)).or(files.touched);
        if kept.is_some_and(|at| at < oldest || at > newest) {
            let _ = remove(&path);
        }
    }
}

/// A cache, with what is beside it. One that is gone already is no failure.
fn remove(path: &Path) -> io::Result<()> {
    let _ = fs::remove_file(journal_beside(path));
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        // Last: without it, a file that stayed would be taken for younger than it is.
        _ => {
            let _ = fs::remove_file(kept_beside(path));
            Ok(())
        }
    }
}

#[cfg(test)]
#[path = "cache_tests.rs"]
mod tests;
