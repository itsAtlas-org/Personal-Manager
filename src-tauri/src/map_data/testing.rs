// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the map's tests share: a made-up site and made-up squares.

use std::io::Write;
use std::path::{Path, PathBuf};

use flate2::write::GzEncoder;
use flate2::Compression;
use rusqlite::Connection;

use super::areas::{Area, End, Place};
use super::cache;
use super::choices;
use super::grid::Bounds;
use super::mbtiles;
use super::source::Square;
use crate::mods::netfetch::fake::{reply, ScriptedHops};

pub const HOST: &str = "tiles.openfreemap.org";
pub const SHEET_URL: &str = "https://tiles.openfreemap.org/planet";
/// Where the made-up site is. A public address, so the screen lets it by; nothing is dialled.
pub const WEB: &str = "93.184.216.34";

/// The smallest thing with a square's outline: one layer of `n` bytes.
pub fn square_of(n: usize) -> Vec<u8> {
    let mut out = vec![0x1a];
    let mut left = n;
    while left >= 0x80 {
        out.push((left & 0x7f) as u8 | 0x80);
        left >>= 7;
    }
    out.push(left as u8);
    out.resize(out.len() + n, 0x5a);
    out
}

pub fn gz(bytes: &[u8]) -> Vec<u8> {
    let mut out = GzEncoder::new(Vec::new(), Compression::fast());
    out.write_all(bytes).unwrap();
    out.finish().unwrap()
}

/// The site's description, credit and all, as it writes it.
pub fn sheet() -> Vec<u8> {
    serde_json::json!({
        "tilejson": "3.0.0",
        "tiles": ["https://tiles.openfreemap.org/planet/20261216_001001_pt/{z}/{x}/{y}.pbf"],
        "attribution": "<a href=\"https://openfreemap.org\" target=\"_blank\">OpenFreeMap</a> \
                        <a href=\"https://www.openmaptiles.org/\" target=\"_blank\">&copy; OpenMapTiles</a> \
                        Data from <a href=\"https://www.openstreetmap.org/copyright\" \
                        target=\"_blank\">OpenStreetMap</a>",
        "minzoom": 0,
        "maxzoom": 14,
    })
    .to_string()
    .into_bytes()
}

/// Teach `net` the made-up site: every square of it is `square`.
pub fn serve(net: &ScriptedHops, square: Vec<u8>) {
    net.dns(HOST, &[WEB]).answer(move |seen| {
        Ok(match seen.url.as_str() {
            SHEET_URL => reply(200, &[("Content-Type", "application/json")], &sheet()),
            _ => reply(200, &[("Content-Encoding", "gzip")], &square),
        })
    });
}

pub fn site(square: Vec<u8>) -> ScriptedHops {
    let net = ScriptedHops::new();
    serve(&net, square);
    net
}

/// Exampleton, an invented town in the sea west of France (`src/kit/fakeTown.ts`): 40 squares to zoom 14,
/// 24 of them to zoom 13.
pub const TOWN: [f64; 4] = [-12.03, 47.98, -11.97, 48.02];

/// An area on the list, whole, whose id is one letter over and over.
pub fn an_area(letter: char, folder: Option<&str>) -> Area {
    Area {
        id: letter.to_string().repeat(32),
        name: "Exampleton".into(),
        bounds: Bounds::new(TOWN).unwrap(),
        max_zoom: 14,
        folder: folder.map(str::to_owned),
        at: "2026-12-26T10:00:00Z".into(),
        bytes: 480_000,
        end: End::Ready,
        placing: false,
        found: Place::Here,
    }
}

/// A file that says it is `area`'s, with one square in it.
pub fn write_area(file: &Path, area: &Area) {
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let square = (Square::new(0, 0, 0).unwrap(), gz(&square_of(7)));
    mbtiles::add(file, &area.about("An invented town"), &[square]).unwrap();
}

/// Leave `file` as a PM that is killed in the middle of a write leaves it: some of the write in it, and
/// SQLite's journal beside it that says how to take that back. Both are copies made while a real write was
/// going on, so nobody holds them.
pub fn cut_off(file: &Path) {
    let beside = |suffix: &str| {
        let mut path = file.as_os_str().to_owned();
        path.push(suffix);
        PathBuf::from(path)
    };
    let (journal, half) = (beside("-journal"), beside("-half"));
    let conn = Connection::open(file).unwrap();
    // Far more than SQLite may hold in memory, so that it writes before it is told to end.
    conn.execute_batch(
        "PRAGMA cache_size = 1; BEGIN; \
         WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 200) \
         INSERT INTO tiles SELECT 14, i, 0, randomblob(9000) FROM n;",
    )
    .unwrap();
    std::fs::copy(file, &half).unwrap();
    let to_take_back = std::fs::read(&journal).unwrap();
    assert!(!to_take_back.is_empty());
    conn.execute_batch("ROLLBACK").unwrap();
    drop(conn);
    std::fs::rename(half, file).unwrap();
    std::fs::write(journal, to_take_back).unwrap();
}

/// Leave in `dir` what the map leaves in PM's data folder: the choice to stream it, a kept square, an area
/// and one that is on its way. Returns the files.
pub fn kept_square_beside(dir: &Path) -> Vec<PathBuf> {
    let store = store();
    let (whole, coming) = (an_area('a', None), an_area('b', None));
    let areas = [whole.kept_at(dir), coming.incoming_at(dir)];
    for (file, area) in areas.iter().zip([&whole, &coming]) {
        write_area(file, area);
    }
    choices::write(dir, true, &[whole, coming]).unwrap();
    let file = cache::for_store(&store, dir).unwrap();
    file.put(Square::new(14, 8001, 5002).unwrap(), &square_of(50), 1_000);
    let cache = file.path().to_path_buf();
    let [whole, coming] = areas;
    vec![
        dir.join(choices::FILE),
        cache.with_extension("kept"),
        cache,
        whole,
        coming,
    ]
}

/// A store with the one table the cache's names and key are kept in.
pub fn store() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL); \
         CREATE TABLE mods(id TEXT);",
    )
    .unwrap();
    conn
}
