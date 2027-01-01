// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the map's tests share: a made-up site and made-up squares.

use std::io::Write;
use std::path::{Path, PathBuf};

use flate2::write::GzEncoder;
use flate2::Compression;
use rusqlite::Connection;

use super::address::{Habits, Side, Wanted};
use super::areas::{Area, End, Place};
use super::cache;
use super::choices;
use super::grid::Bounds;
use super::lists::{self, Trouble};
use super::mbtiles;
use super::source::Square;
use super::MapData;
use crate::mods::netfetch::fake::{reply, ScriptedHops};
use crate::mods::netfetch::HopFetcher;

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
/// and one that is on its way, and a list. Returns the files.
pub fn kept_square_beside(dir: &Path) -> Vec<PathBuf> {
    let store = store();
    let (whole, coming) = (an_area('a', None), an_area('b', None));
    let areas = [whole.kept_at(dir), coming.incoming_at(dir)];
    for (file, area) in areas.iter().zip([&whole, &coming]) {
        write_area(file, area);
    }
    choices::write(dir, true.into(), &[whole, coming]).unwrap();
    let file = cache::for_store(&store, dir).unwrap();
    file.put(Square::new(14, 8001, 5002).unwrap(), &square_of(50), 1_000);
    let cache = file.path().to_path_buf();
    let [whole, coming] = areas;
    let list = lists::path_of(dir, "GB");
    std::fs::create_dir_all(list.parent().unwrap()).unwrap();
    std::fs::write(&list, "a list").unwrap();
    vec![
        list,
        dir.join(choices::FILE),
        cache.with_extension("kept"),
        cache,
        whole,
        coming,
    ]
}

impl<F: HopFetcher + 'static> MapData<F> {
    /// One press for one list, and the wait for it.
    pub async fn fetch_list(&self, name: &str) -> Result<(), Trouble> {
        let turn = self.want_lists([name]).pop();
        self.bring_list(turn.ok_or(Trouble::NoSuchList)?).await
    }
}

/// Where the lists come from.
pub const LISTS: &str = "download.geonames.org";

/// An address as one text, by its lines, read as its country writes one (`people::address_format` has all of
/// them).
pub fn written(country: &'static str, lines: &[&str]) -> Wanted {
    let (postcode, house) = match country {
        "" => (Side::Either, Side::Either),
        "FR" | "SN" => (Side::Before, Side::Before),
        "AU" | "CA" | "GB" | "IE" | "IN" | "KE" | "US" => (Side::After, Side::Before),
        "BR" | "LV" => (Side::After, Side::After),
        _ => (Side::Before, Side::After),
    };
    Wanted::of_lines(country, Habits { postcode, house }, lines)
}

/// A line of a country's list, as GeoNames writes one: the state's name and code, then the county's name.
pub fn country_line(
    country: &str,
    code: &str,
    place: &str,
    [state, state_code, county]: [&str; 3],
    lat: f64,
    lon: f64,
) -> String {
    format!("{country}\t{code}\t{place}\t{state}\t{state_code}\t{county}\t\t\t\t{lat}\t{lon}\t6\n")
}

/// A line of the list of towns, as GeoNames writes one.
pub fn town_line(
    name: &str,
    others: &str,
    country: &str,
    state: &str,
    lat: f64,
    lon: f64,
    people: i64,
) -> String {
    format!(
        "1\t{name}\t{name}\t{others}\t{lat}\t{lon}\tP\tPPL\t{country}\t\t{state}\t\t\t\t{people}\t\t5\tEtc/UTC\t2026-12-01\n"
    )
}

pub fn zipped(name: &str, text: &str) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    zip.start_file(name, zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(text.as_bytes()).unwrap();
    zip.finish().unwrap().into_inner()
}

/// Two countries and the towns, much smaller than they are and moved about: no line of these is from
/// GeoNames, and only the names of a few well-known towns are real.
pub fn gb_list() -> String {
    let leeds = ["England", "ENG", "West Yorkshire"];
    [
        country_line("GB", "ZL6 1DR", "Leeds", leeds, 53.81, -1.57),
        country_line("GB", "ZL6 1DS", "Leeds", leeds, 53.83, -1.59),
        country_line("GB", "ZL6 9AA", "Kirkstall", leeds, 53.85, -1.61),
        country_line(
            "GB",
            "ZN1 1AA",
            "Newport",
            ["Wales", "WLS", "Gwent"],
            51.58,
            -2.99,
        ),
    ]
    .concat()
}

pub fn de_list() -> String {
    [
        country_line("DE", "10115", "Berlin", ["Berlin", "BE", ""], 52.53, 13.38),
        country_line("DE", "80331", "München", ["Bayern", "BY", ""], 48.13, 11.57),
        country_line(
            "DE",
            "12345",
            "Musterdorf",
            ["Bayern", "BY", ""],
            49.0,
            11.0,
        ),
        // Two towns that share the first word of their names.
        country_line(
            "DE",
            "15230",
            "Frankfurt (Oder)",
            ["Brandenburg", "BB", ""],
            52.34,
            14.55,
        ),
        country_line(
            "DE",
            "60311",
            "Frankfurt am Main",
            ["Hessen", "HE", ""],
            50.11,
            8.68,
        ),
        // Too small for the list of towns, and one of its name in it is elsewhere.
        country_line(
            "DE",
            "01001",
            "Kleindorf",
            ["Sachsen", "SN", ""],
            51.0,
            13.5,
        ),
        // One postcode, and two villages far apart.
        country_line("DE", "03333", "Nordheim", ["Sachsen", "SN", ""], 51.0, 13.0),
        country_line("DE", "03333", "Südheim", ["Sachsen", "SN", ""], 50.0, 12.0),
        // A district, and a village elsewhere that has its name.
        country_line(
            "DE",
            "04444",
            "Altstadt",
            ["Sachsen", "SN", "Seekreis"],
            51.3,
            14.0,
        ),
        // A district that has no town of its name.
        country_line(
            "DE",
            "05555",
            "Beispielau",
            ["Bayern", "BY", "Nurkreis"],
            48.9,
            12.4,
        ),
        // A state people write in short, and two hamlets of whose names one is the same and one is that of a
        // town in it. And one that is called as the two would be together.
        country_line(
            "DE",
            "06666",
            "Kleinheim",
            ["Freistaat Musterland", "ML", ""],
            51.5,
            10.5,
        ),
        country_line(
            "DE",
            "07777",
            "Musterland",
            ["Bayern", "BY", ""],
            47.7,
            12.8,
        ),
        country_line("DE", "07778", "Neuburg", ["Bayern", "BY", ""], 47.8, 12.9),
        country_line(
            "DE",
            "07779",
            "Neuburg Musterland",
            ["Bayern", "BY", ""],
            47.4,
            10.3,
        ),
        // A state whose list has one position for all of a wide municipality.
        country_line("DE", "08001", "Naheort", ["Weitland", "WL", ""], 53.0, 7.0),
        country_line("DE", "08002", "Weitort", ["Weitland", "WL", ""], 52.9, 8.9),
        // A state and a county with more to their names than that of a large town.
        country_line(
            "DE",
            "09001",
            "Irgendwo",
            ["Neu Adorf", "NA", "Oben Wisch"],
            54.5,
            13.5,
        ),
        country_line(
            "DE",
            "09002",
            "Kreisort",
            ["Eckland", "EL", "Eckkreis"],
            50.0,
            7.0,
        ),
    ]
    .concat()
}

/// An Irish list has no more of a code than its first half.
pub fn ie_list() -> String {
    let dublin = ["Leinster", "L", "Dublin"];
    country_line("IE", "D02", "Dublin 2", dublin, 53.34, -6.25)
}

/// Brazil's has its states' names, and not the letters everybody writes for them.
pub fn br_list() -> String {
    let state = |name| [name, "", ""];
    [
        country_line(
            "BR",
            "01000-000",
            "São Paulo",
            state("São Paulo"),
            -23.55,
            -46.64,
        ),
        country_line(
            "BR",
            "20000-000",
            "Rio de Janeiro",
            state("Rio de Janeiro"),
            -22.9,
            -43.2,
        ),
        // The middle of its municipality, seventy kilometres from the town.
        country_line(
            "BR",
            "79002-000",
            "Campo Grande",
            state("Mato Grosso do Sul"),
            -21.06,
            -54.34,
        ),
    ]
    .concat()
}

pub fn us_list() -> String {
    [
        country_line(
            "US",
            "62701",
            "Springfield",
            ["Illinois", "IL", "Sangamon"],
            39.8,
            -89.6,
        ),
        country_line(
            "US",
            "43001",
            "Lisbon",
            ["Ohio", "OH", "Columbiana"],
            40.77,
            -80.77,
        ),
        country_line(
            "US",
            "12345",
            "Schenectady",
            ["New York", "NY", ""],
            42.8,
            -73.9,
        ),
        // The county of Franklin is around Columbus, and the town of Franklin elsewhere.
        country_line(
            "US",
            "43004",
            "Exampleville",
            ["Ohio", "OH", "Franklin"],
            39.97,
            -82.9,
        ),
        // A state, and a county of another that has its name.
        country_line(
            "US",
            "00001",
            "Exampleton",
            ["Oregon", "OR", ""],
            44.0,
            -121.0,
        ),
        country_line(
            "US",
            "00002",
            "Exampleton",
            ["Missouri", "MO", "Oregon"],
            36.7,
            -91.4,
        ),
    ]
    .concat()
}

pub fn town_list() -> String {
    [
        town_line(
            "Lisbon",
            "Lisboa,Lissabon,LIS",
            "PT",
            "14",
            38.72,
            -9.13,
            517_802,
        )
        // The capital.
        .replace("\tPPL\t", "\tPPLC\t"),
        town_line("Lisbon", "", "US", "OH", 40.77, -80.77, 2_700),
        town_line("Lisbon", "", "US", "ME", 44.03, -70.1, 9_000),
        town_line("Springfield", "", "US", "MO", 37.2, -93.3, 169_000),
        town_line("Springfield", "", "US", "IL", 39.8, -89.6, 114_000),
        town_line("Leeds", "", "GB", "ENG", 53.8, -1.55, 455_000),
        town_line("Leeds", "", "US", "AL", 33.5, -86.5, 12_000),
        town_line("Newport", "", "GB", "WLS", 51.58, -3.0, 128_000),
        town_line("Newport", "", "GB", "ENG", 50.7, -1.29, 25_000),
        town_line("Bangor", "", "GB", "NIR", 54.65, -5.67, 60_000),
        town_line("Bangor", "", "GB", "WLS", 53.23, -4.13, 16_000),
        town_line("Wales", "", "GB", "ENG", 53.34, -1.28, 7_000),
        town_line("Paris", "", "FR", "11", 48.85, 2.35, 2_138_551),
        town_line("Paris", "", "US", "TX", 33.66, -95.55, 24_000),
        // A state with a town of its own name, and a town in it.
        town_line("New York", "", "US", "NY", 40.71, -74.0, 8_804_190),
        town_line("Buffalo", "", "US", "NY", 42.89, -78.88, 278_349),
        // A county with a town of its own name, and a town in it.
        town_line("Málaga", "", "ES", "51", 36.72, -4.42, 578_460),
        town_line("Marbella", "", "ES", "51", 36.51, -4.89, 143_386),
        town_line("Frankfurt", "", "DE", "05", 50.12, 8.68, 650_000),
        town_line("Munich", "München", "DE", "02", 48.14, 11.58, 1_260_000),
        town_line("Seekreis", "", "DE", "02", 48.5, 12.9, 900),
        town_line(
            "Frankfurt",
            "Frankfurt (Oder)",
            "DE",
            "11",
            52.35,
            14.55,
            51_691,
        ),
        town_line("Kowloon", "", "HK", "", 22.32, 114.17, 2_000_000),
        // One that was once called what a smaller one is.
        town_line("Hartford", "Newtown", "US", "CT", 41.76, -72.69, 121_000),
        town_line("Newtown", "", "US", "CT", 41.41, -73.3, 27_000),
        town_line("Columbus", "Franklin", "US", "OH", 39.96, -83.0, 913_000),
        town_line("Franklin", "", "US", "OH", 39.56, -84.3, 11_000),
        // One the world knows by the name of a village elsewhere in its country.
        town_line(
            "Bengaluru",
            "Bangalore",
            "IN",
            "19",
            12.97,
            77.59,
            8_443_675,
        ),
        town_line("Bangalore", "", "IN", "25", 10.0, 78.2, 900),
        // One in a state that is written in short, and a larger of its name in another.
        town_line("Neuburg", "", "DE", "15", 51.48, 10.52, 20_000),
        town_line("Neuburg", "", "DE", "02", 48.7, 11.2, 60_000),
        // A state that has the name of its town, a town in it and one of that name elsewhere, and a quarter of
        // another town.
        town_line("Großstadt", "", "DE", "07", 53.5, 10.0, 900_000),
        town_line("Mittelstadt", "", "DE", "07", 54.3, 10.1, 120_000),
        town_line("Mittelstadt", "", "DE", "02", 48.0, 12.0, 110_000),
        town_line("Viertel", "", "DE", "02", 48.2, 11.6, 300_000),
        town_line("Adorf", "", "DE", "02", 47.9, 10.0, 400_000),
        // Of one name, in a county and beside it.
        town_line("Kreisort", "", "DE", "40", 50.0, 7.0, 30_000),
        town_line("Nachbar", "", "DE", "40", 50.04, 7.04, 2_000),
        town_line("Nachbar", "", "DE", "40", 50.6, 7.9, 60_000),
        // Two words that people write with a comma between them.
        town_line("Reggio Calabria", "", "IT", "03", 38.11, 15.66, 180_000),
        town_line("Reggio", "", "IT", "05", 44.7, 10.63, 170_000),
        town_line("Naheort", "", "DE", "30", 53.0, 7.0, 40_000),
        town_line("Weitort", "", "DE", "30", 52.9, 8.0, 50_000),
        town_line("Campo Grande", "", "BR", "11", -20.44, -54.64, 906_000),
        // Named after a state they are not in.
        town_line("Indiana", "", "US", "PA", 40.62, -79.15, 13_000),
        town_line("Hessen", "", "DE", "14", 52.0, 10.8, 1_500),
        town_line("Perth", "", "AU", "08", -31.95, 115.86, 2_384_000),
        town_line("Perth", "", "AU", "06", -41.57, 147.17, 5_500),
        town_line("Lagos", "", "NG", "05", 6.45, 3.39, 9_000_000),
        town_line("Saint-Denis", "", "FR", "11", 48.94, 2.35, 115_000),
        town_line("Saint-Denis", "", "RE", "974", -20.88, 55.45, 153_000),
        town_line("São Paulo", "", "BR", "27", -23.55, -46.64, 12_400_000),
        town_line("Berlin", "", "DE", "16", 52.52, 13.41, 3_426_354),
        town_line("Exampleton", "", "GB", "ENG", 48.0, -12.0, 900),
        // Too small for its names in other languages to count.
        town_line("Kleindorf", "Smallville", "DE", "02", 49.1, 11.1, 700),
    ]
    .concat()
}

/// The world's list, as GeoNames writes it: each country's lines together, and the UK's with half of each code.
pub fn world_list() -> String {
    let half = country_line("GB", "ZL6", "Leeds", ["", "", ""], 53.8, -1.6);
    [de_list(), half, ie_list()]
        .map(|list| list.trim_end().to_owned())
        .join("\n")
}

/// Teach `net` where the lists are: the countries' above, and the towns'.
pub fn serve_lists(net: &ScriptedHops) {
    net.dns(LISTS, &[WEB]).answer(|seen| {
        let (name, text) = match seen.url.rsplit('/').next().unwrap_or_default() {
            "GB_full.csv.zip" => ("GB_full.txt", gb_list()),
            "DE.zip" => ("DE.txt", de_list()),
            "allCountries.zip" => ("allCountries.txt", world_list()),
            "US.zip" => ("US.txt", us_list()),
            "IE.zip" => ("IE.txt", ie_list()),
            "BR.zip" => ("BR.txt", br_list()),
            "cities500.zip" => ("cities500.txt", town_list()),
            _ => return Ok(reply(404, &[], b"no such file")),
        };
        Ok(reply(200, &[], &zipped(name, &text)))
    });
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
