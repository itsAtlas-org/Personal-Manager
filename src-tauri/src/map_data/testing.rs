// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the map's tests share: a made-up site and made-up squares.

use std::io::Write;
use std::path::{Path, PathBuf};

use flate2::write::GzEncoder;
use flate2::Compression;
use rusqlite::Connection;

use super::cache;
use super::choices::{self, Choices};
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

/// Leave in `dir` what looking at the map leaves in PM's data folder: the choice to stream it and a kept
/// square. Returns the files.
pub fn kept_square_beside(dir: &Path) -> Vec<PathBuf> {
    let store = store();
    choices::write(dir, &Choices { streaming: true }).unwrap();
    let file = cache::for_store(&store, dir).unwrap();
    file.put(Square::new(14, 8001, 5002).unwrap(), &square_of(50), 1_000);
    let cache = file.path().to_path_buf();
    vec![dir.join(choices::FILE), cache.with_extension("kept"), cache]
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
