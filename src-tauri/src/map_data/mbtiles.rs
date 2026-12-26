// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One downloaded area as a file: MBTiles 1.3, the open format other map programs read too, so the map
//! somebody downloaded is theirs to use elsewhere. Not encrypted, unlike the squares PM keeps by itself
//! (`cache`): it is the same map for everybody who downloads that place.
//!
//! - Its rows are numbered **from the south**, as the format has it, where everything else here counts
//!   from the north ([`row_of`]).
//! - Its squares are gzip, as the format asks, so each carries a checksum of its own.
//! - Its `metadata` says which of PM's areas it is ([`OURS`]). PM reads from and deletes a file in a
//!   folder of the person's own only when that says so ([`is_ours`]).
//!
//! The file is opened for each use and closed after it. Whoever writes one, or counts one that is on its way
//! ([`came`]), holds the map's one lock; a look at a whole one needs none (`shelf`).

use std::collections::HashSet;
use std::io::{self, Write};
use std::path::Path;
use std::time::Duration;

use flate2::write::GzEncoder;
use flate2::Compression;
use rusqlite::{params, Connection, ErrorCode, OpenFlags};

use super::grid::Bounds;
use super::source::{Square, MAX_PACKED};

/// The `metadata` row that names the area.
const OURS: &str = "pm_area";

const SCHEMA: &str = "\
    PRAGMA application_id = 0x4d504258; \
    CREATE TABLE metadata(name TEXT, value TEXT); \
    CREATE TABLE tiles( \
        zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB); \
    CREATE UNIQUE INDEX tile_index ON tiles(zoom_level, tile_column, tile_row);";

/// The layers a square can have, which the format wants named: the OpenMapTiles schema's.
const LAYERS: [&str; 16] = [
    "aerodrome_label",
    "aeroway",
    "boundary",
    "building",
    "housenumber",
    "landcover",
    "landuse",
    "mountain_peak",
    "park",
    "place",
    "poi",
    "transportation",
    "transportation_name",
    "water",
    "water_name",
    "waterway",
];

/// What the file says of itself.
pub struct About<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub bounds: Bounds,
    pub max_zoom: u32,
    pub credit: &'a str,
}

/// A row as the file numbers it, from the south, or back again.
fn row_of(z: u32, y: u32) -> u32 {
    (1 << z) - 1 - y
}

/// Put `squares` in the file, all or none, and make the file when there is none. Each is as it arrived;
/// bare land is one that unpacks to nothing.
pub fn add(path: &Path, about: &About, squares: &[(Square, Vec<u8>)]) -> rusqlite::Result<()> {
    let mut conn = Connection::open(path)?;
    let tx = conn.transaction()?;
    let new: bool = tx.query_row("SELECT count(*) = 0 FROM sqlite_schema", [], |r| r.get(0))?;
    if new {
        tx.execute_batch(SCHEMA)?;
        describe(&tx, about)?;
    }
    {
        let mut insert = tx.prepare(
            "INSERT OR REPLACE INTO tiles(zoom_level, tile_column, tile_row, tile_data) \
             VALUES (?1, ?2, ?3, ?4)",
        )?;
        for (at, packed) in squares {
            let (z, x, y) = at.numbers();
            let packed =
                zipped(packed).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
            insert.execute(params![z, x, row_of(z, y), packed])?;
        }
    }
    tx.commit()
}

fn describe(conn: &Connection, about: &About) -> rusqlite::Result<()> {
    let bounds = about.bounds.numbers().map(|n| n.to_string()).join(",");
    let layers: Vec<_> = LAYERS
        .iter()
        .map(|id| serde_json::json!({"id": id, "fields": {}}))
        .collect();
    let json = serde_json::json!({ "vector_layers": layers }).to_string();
    let max_zoom = about.max_zoom.to_string();
    let rows = [
        ("name", about.name),
        ("format", "pbf"),
        ("bounds", &bounds),
        ("minzoom", "0"),
        ("maxzoom", &max_zoom),
        ("type", "baselayer"),
        ("attribution", about.credit),
        ("description", "Downloaded by PM from OpenFreeMap"),
        ("json", &json),
        (OURS, about.id),
    ];
    for (name, value) in rows {
        conn.execute(
            "INSERT INTO metadata(name, value) VALUES (?1, ?2)",
            [name, value],
        )?;
    }
    Ok(())
}

/// A square as the format wants it: gzip, whatever the site sent.
fn zipped(packed: &[u8]) -> io::Result<Vec<u8>> {
    if packed.starts_with(&[0x1f, 0x8b]) {
        return Ok(packed.to_vec());
    }
    let mut out = GzEncoder::new(Vec::new(), Compression::default());
    out.write_all(packed)?;
    out.finish()
}

/// How long a look at whose a file is waits for a program that has it locked.
const PATIENCE: Duration = Duration::from_millis(250);

/// Open a file that is there, `how` saying whether to look or to write. It can be in a folder that others
/// write to, so nothing in it is run on its own say.
fn open(path: &Path, how: OpenFlags, wait: Duration) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(path, how | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.busy_timeout(wait)?;
    conn.execute_batch("PRAGMA trusted_schema = OFF;")?;
    Ok(conn)
}

/// Open a file to look in it, never to make or change one.
fn look(path: &Path, wait: Duration) -> rusqlite::Result<Connection> {
    open(path, OpenFlags::SQLITE_OPEN_READ_ONLY, wait)
}

fn says(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM metadata WHERE name = ?1 AND value = ?2)",
        [OURS, id],
        |r| r.get(0),
    )
}

/// Whose a file is.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Whose {
    /// It says it is the area.
    Ours,
    /// It can be read, and says something else: another map, or no map at all.
    NotOurs,
    /// It can't be read now: another program has it locked, its disk fails, or it is damaged.
    CantTell,
}

/// Whether the file there is PM's area `id`, by what it says inside. A look, not a scan.
pub fn is_ours(path: &Path, id: &str) -> Whose {
    match look(path, PATIENCE).and_then(|conn| says(&conn, id)) {
        Ok(true) => Whose::Ours,
        Ok(false) => Whose::NotOurs,
        Err(e) => match e.sqlite_error_code() {
            // No database, or one without that table (a mistake in the question, as SQLite sees it).
            Some(ErrorCode::NotADatabase | ErrorCode::Unknown) | None => Whose::NotOurs,
            Some(_) => Whose::CantTell,
        },
    }
}

/// The square as it is in area `id`'s file, packed, if it is there. A program that has the file locked isn't
/// waited for: somebody is looking at the map.
pub fn square(path: &Path, id: &str, at: Square) -> Option<Vec<u8>> {
    let conn = look(path, Duration::ZERO).ok()?;
    if !says(&conn, id).ok()? {
        return None;
    }
    let (z, x, y) = at.numbers();
    conn.query_row(
        "SELECT tile_data FROM tiles WHERE zoom_level = ?1 AND tile_column = ?2 \
         AND tile_row = ?3 AND length(tile_data) <= ?4",
        params![z, x, row_of(z, y), MAX_PACKED as i64],
        |r| r.get(0),
    )
    .ok()
}

/// Why the squares of an area that is on its way couldn't be counted.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Uncounted {
    /// SQLite says it is no database, or a damaged one: nothing in it can be used again.
    Broken,
    /// Anything else, which may pass: it is locked, its disk fails, or it says it is something else.
    NotNow,
}

impl From<rusqlite::Error> for Uncounted {
    fn from(e: rusqlite::Error) -> Self {
        match e.sqlite_error_code() {
            Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => Self::Broken,
            _ => Self::NotNow,
        }
    }
}

/// The squares in the file that area `id` comes in to, in PM's own folder. The file is there.
///
/// A PM that is killed in the middle of a write leaves SQLite's journal beside it, and only somebody who may
/// write can put the file back as that says it was. So this opens it to write, and makes none.
pub fn came(path: &Path, id: &str) -> Result<HashSet<Square>, Uncounted> {
    let conn = open(path, OpenFlags::SQLITE_OPEN_READ_WRITE, PATIENCE)?;
    let begun: bool = conn.query_row("SELECT count(*) > 0 FROM sqlite_schema", [], |r| r.get(0))?;
    if !begun {
        // Killed in its very first write.
        return Ok(HashSet::new());
    }
    if !says(&conn, id)? {
        return Err(Uncounted::NotNow);
    }
    let mut there = conn.prepare("SELECT zoom_level, tile_column, tile_row FROM tiles")?;
    let mut rows = there.query([])?;
    let mut all = HashSet::new();
    while let Some(row) = rows.next()? {
        let (z, x, row): (u32, u32, u32) = (row.get(0)?, row.get(1)?, row.get(2)?);
        // The numbers are checked before the row is turned round, so none of them can run over.
        let at = Square::new(z, x, row).and_then(|at| {
            let (z, x, row) = at.numbers();
            Square::new(z, x, row_of(z, row))
        });
        all.insert(at.ok_or(Uncounted::NotNow)?);
    }
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::map_data::source::unpack;
    use crate::map_data::testing::{cut_off, gz, square_of};

    const ID: &str = "00112233445566778899aabbccddeeff";

    fn about(id: &str) -> About<'_> {
        About {
            id,
            name: "Exampleton",
            bounds: Bounds::new([-12.03, 47.98, -11.97, 48.02]).unwrap(),
            max_zoom: 14,
            credit: "An invented town, not a real map",
        }
    }

    fn at(z: u32, x: u32, y: u32) -> Square {
        Square::new(z, x, y).unwrap()
    }

    /// Charing Cross is 14/8186/5448 to everybody, and row 10935 in this format: 2^14 - 1 - 5448.
    #[test]
    fn rows_are_counted_from_the_south_in_the_file_and_from_the_north_outside_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.mbtiles");
        let square_there = square_of(40);
        add(
            &path,
            &about(ID),
            &[
                (at(14, 8186, 5448), gz(&square_there)),
                (at(1, 0, 0), gz(&square_of(3))),
            ],
        )
        .unwrap();
        let conn = Connection::open(&path).unwrap();
        let rows: Vec<(u32, u32, u32)> = conn
            .prepare("SELECT zoom_level, tile_column, tile_row FROM tiles ORDER BY 1")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(rows, [(1, 0, 1), (14, 8186, 10_935)]);
        let read = square(&path, ID, at(14, 8186, 5448)).unwrap();
        assert_eq!(unpack(&read).unwrap(), square_there);
        assert!(square(&path, ID, at(14, 8186, 10_935)).is_none());
        let all = came(&path, ID).ok().unwrap();
        assert!(all.len() == 2 && all.contains(&at(14, 8186, 5448)) && all.contains(&at(1, 0, 0)));
    }

    /// What any program that reads the format looks for, and no key needed to look.
    #[test]
    fn the_file_is_a_plain_mbtiles_file_that_says_what_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.mbtiles");
        // One that came as it is, and bare land, which is a square that unpacks to nothing.
        add(
            &path,
            &about(ID),
            &[(at(2, 1, 1), square_of(9)), (at(2, 2, 1), Vec::new())],
        )
        .unwrap();
        let head = std::fs::read(&path).unwrap();
        assert!(head.starts_with(b"SQLite format 3\0"));
        assert_eq!(&head[68..72], b"MPBX");
        let conn = Connection::open(&path).unwrap();
        let said = |name: &str| -> String {
            conn.query_row("SELECT value FROM metadata WHERE name = ?1", [name], |r| {
                r.get(0)
            })
            .unwrap()
        };
        assert_eq!(said("name"), "Exampleton");
        assert_eq!(said("format"), "pbf");
        assert_eq!(said("bounds"), "-12.03,47.98,-11.97,48.02");
        assert_eq!(
            (said("minzoom"), said("maxzoom")),
            ("0".into(), "14".into())
        );
        assert_eq!(said("attribution"), "An invented town, not a real map");
        let json: serde_json::Value = serde_json::from_str(&said("json")).unwrap();
        assert_eq!(
            json["vector_layers"].as_array().unwrap().len(),
            LAYERS.len()
        );
        for (square_there, holds) in [(at(2, 1, 1), square_of(9)), (at(2, 2, 1), Vec::new())] {
            let packed = square(&path, ID, square_there).unwrap();
            assert!(
                packed.starts_with(&[0x1f, 0x8b]),
                "gzip, as the format asks"
            );
            assert_eq!(unpack(&packed).unwrap(), holds);
        }
    }

    #[test]
    fn only_the_areas_own_file_is_read_and_a_look_makes_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.mbtiles");
        assert!(square(&path, ID, at(0, 0, 0)).is_none() && is_ours(&path, ID) != Whose::Ours);
        assert!(came(&path, ID) == Err(Uncounted::NotNow));
        assert!(!path.exists());
        add(&path, &about(ID), &[(at(0, 0, 0), gz(&square_of(1)))]).unwrap();
        assert!(is_ours(&path, ID) == Whose::Ours && square(&path, ID, at(0, 0, 0)).is_some());
        let other = "ffeeddccbbaa99887766554433221100";
        assert!(is_ours(&path, other) == Whose::NotOurs);
        assert!(square(&path, other, at(0, 0, 0)).is_none());
        assert!(came(&path, other) == Err(Uncounted::NotNow));
        // Something that is no database.
        for bytes in [&b"SQLite format 3\0"[..], b"a shopping list"] {
            std::fs::write(&path, bytes).unwrap();
            assert!(is_ours(&path, ID) == Whose::NotOurs);
            assert!(came(&path, ID) == Err(Uncounted::Broken));
            assert_eq!(std::fs::read(&path).unwrap(), bytes, "and it is left alone");
        }
        // An empty one is what a kill in the first write leaves.
        std::fs::write(&path, "").unwrap();
        assert!(is_ours(&path, ID) == Whose::NotOurs);
        assert!(came(&path, ID).is_ok_and(|all| all.is_empty()));
    }

    #[test]
    fn a_file_that_cant_be_read_now_isnt_said_to_be_somebody_elses() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.mbtiles");
        add(&path, &about(ID), &[(at(0, 0, 0), gz(&square_of(1)))]).unwrap();
        // Another program has it locked.
        let other = Connection::open(&path).unwrap();
        other.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert!(is_ours(&path, ID) == Whose::CantTell);
        assert!(came(&path, ID) == Err(Uncounted::NotNow));
        // For a moment only: that is waited out.
        std::thread::scope(|threads| {
            let looking = threads.spawn(|| is_ours(&path, ID));
            std::thread::sleep(PATIENCE / 5);
            other.execute_batch("ROLLBACK").unwrap();
            assert!(looking.join().unwrap() == Whose::Ours);
        });
        drop(other);
        // Damaged past its first page's header.
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[100..].fill(0xff);
        std::fs::write(&path, bytes).unwrap();
        assert!(is_ours(&path, ID) == Whose::CantTell);
        assert!(came(&path, ID) == Err(Uncounted::Broken));
        // A folder by that name.
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(is_ours(&path, ID) == Whose::CantTell);
    }

    /// PM killed in the middle of a write: what was written before that is still here.
    #[test]
    fn a_write_that_was_cut_off_is_taken_back_when_the_squares_are_counted() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.mbtiles");
        add(&path, &about(ID), &[(at(0, 0, 0), gz(&square_of(1)))]).unwrap();
        cut_off(&path);
        // A look alone can't put it back.
        assert!(square(&path, ID, at(0, 0, 0)).is_none());
        assert!(is_ours(&path, ID) == Whose::CantTell);
        assert!(came(&path, ID).is_ok_and(|all| all.len() == 1 && all.contains(&at(0, 0, 0))));
        assert!(square(&path, ID, at(0, 0, 0)).is_some());
        assert!(is_ours(&path, ID) == Whose::Ours);
    }
}
