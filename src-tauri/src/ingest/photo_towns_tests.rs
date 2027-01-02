// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Made-up photos in a real store and vault folder, and a small list of towns (`map_data::testing`). Only the
//! document engine is a script.

use std::sync::{Arc, Mutex};

use serde_json::json;

use super::*;
use crate::map_data::lists;
use crate::map_data::testing::serve_lists;
use crate::map_data::MapData;
use crate::mods::netfetch::fake::ScriptedHops;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

struct World {
    state: AppState,
    map: MapData<ScriptedHops>,
    /// What the engine says of the next photo.
    photo: Arc<Mutex<(f64, f64, &'static str)>>,
    dir: tempfile::TempDir,
}

impl World {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), KEY);
        std::fs::create_dir_all(state.markdown_io_to_read().unwrap().0).unwrap();
        let store = state.rules_io().unwrap().0.join(crate::vault::DB_FILENAME);
        *state.db.lock().unwrap() = Some(crate::db::open(&store, KEY).unwrap());
        let photo = Arc::new(Mutex::new((0.0, 0.0, "")));
        let next = photo.clone();
        state.sidecar.answer_with(move |method, params| {
            let texts = || params["texts"].as_array().unwrap().iter();
            match method {
                "analyze_image" => {
                    let (lat, lon, text) = *next.lock().unwrap();
                    json!({ "ocr_text": text, "ocr_ran": true, "width": 4, "height": 4,
                            "capture_date": "2026-05-02", "lat": lat, "lon": lon })
                }
                "count_tokens" => json!({
                    "counts": texts().map(|t| t.as_str().unwrap().len() / 4 + 1).collect::<Vec<_>>(),
                }),
                "embed" => {
                    let vector = vec![0.5; registry::active_embedder().dimension];
                    json!({ "vectors": texts().map(|_| &vector).collect::<Vec<_>>() })
                }
                _ => json!({}),
            }
        });
        let net = ScriptedHops::new();
        serve_lists(&net);
        let maps = dir.path().join("map data");
        std::fs::create_dir(&maps).unwrap();
        let map = MapData::over(net, maps);
        Self {
            state,
            map,
            photo,
            dir,
        }
    }

    async fn with_towns() -> Self {
        let world = Self::new();
        world.map.fetch_list(lists::TOWNS).await.unwrap();
        world
    }

    fn gateway(&self) -> ModelGateway<'_> {
        let conn = self.state.conn().unwrap();
        self.state.gateway_for_write(&conn).unwrap()
    }

    /// Add a photo that was taken there, with the lists that are here.
    fn add(&self, name: &str, at: (f64, f64), text: &'static str) -> i64 {
        *self.photo.lock().unwrap() = (at.0, at.1, text);
        let path = self.dir.path().join(name);
        std::fs::write(&path, name).unwrap();
        let hold = self.state.hold_vault(HeldFor::Import).unwrap();
        let taken_at = |lat, lon| self.map.with_lists(|lists| Taken::by(lists, lat, lon));
        let done = ingest_one(
            &hold,
            &self.gateway(),
            &path,
            IngestOpts::default(),
            &taken_at,
        );
        match done.unwrap() {
            Outcome::Indexed { document, .. } => document.id,
            Outcome::Skipped(why) => panic!("skipped: {why}"),
        }
    }

    fn name_all(&self) -> Vec<i64> {
        name_all(&self.state, &self.gateway(), |some| {
            self.map.with_lists(|lists| some(lists))
        })
        .unwrap()
    }

    /// The first lines of the photo's text, as the index and as the vault have them.
    fn says(&self, id: i64) -> String {
        let conn = self.state.conn().unwrap();
        let indexed: String = conn
            .query_row(
                "SELECT content FROM chunks WHERE document_id = ?1 AND content LIKE '% captured %' \
                 ORDER BY ordinal LIMIT 1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        let file = read_file(&self.state, &conn, id).unwrap().unwrap().raw;
        let line = |text: &str| {
            let lines = text.lines().find(|l| l.contains(" captured "));
            lines.unwrap().to_owned()
        };
        let (indexed, file) = (line(&indexed), line(&file));
        assert!(indexed.ends_with(&file), "{indexed} / {file}");
        file
    }

    fn finds(&self, word: &str) -> i64 {
        let conn = self.state.conn().unwrap();
        conn.query_row(
            "SELECT count(DISTINCT c.document_id) FROM chunks_fts f JOIN chunks c ON c.id = f.rowid \
             WHERE chunks_fts MATCH ?1",
            [word],
            |r| r.get(0),
        )
        .unwrap()
    }
}

const LEEDS: (f64, f64) = (53.81, -1.54);
const AT_SEA: (f64, f64) = (56.5, 3.2);

#[tokio::test]
async fn a_new_photo_says_its_town_and_no_position() {
    let world = World::with_towns().await;
    let photo = world.add("IMG_1.jpg", LEEDS, "");
    assert_eq!(
        world.says(photo),
        "Photo captured 2026-05-02, near Leeds, United Kingdom."
    );
    assert_eq!(world.finds("leeds"), 1);
    let at_sea = world.add("IMG_2.jpg", AT_SEA, "");
    assert_eq!(world.says(at_sea), "Photo captured 2026-05-02.");
    // Where it was stays known, in the photo's own row.
    let conn = world.state.conn().unwrap();
    let at: (f64, f64) = conn
        .query_row(
            "SELECT lat, lon FROM photos WHERE document_id = ?1",
            [at_sea],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(at, AT_SEA);
    assert!(waiting(&conn, 9).unwrap().is_empty());
}

#[tokio::test]
async fn the_photos_that_were_here_get_their_town_once_the_list_is() {
    let world = World::new();
    let leeds = world.add("IMG_1.jpg", LEEDS, "Total due, near 1.000000, 2.000000.");
    let at_sea = world.add("IMG_2.jpg", AT_SEA, "");
    assert_eq!(
        world.says(leeds),
        "Photo captured 2026-05-02, near 53.810000, -1.540000."
    );
    assert!(any_waits(&world.state.conn().unwrap()).unwrap());
    // Nothing to go by yet.
    assert!(world.name_all().is_empty());
    let rows = || -> Vec<(i64, String, Option<String>, String)> {
        let conn = world.state.conn().unwrap();
        let mut rows = conn
            .prepare("SELECT id, title, last_activity, content_hash FROM documents ORDER BY id")
            .unwrap();
        let rows = rows.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)));
        rows.unwrap().map(|row| row.unwrap()).collect()
    };
    let before = rows();

    world.map.fetch_list(lists::TOWNS).await.unwrap();
    assert_eq!(world.name_all(), [leeds, at_sea]);
    assert_eq!(
        world.says(leeds),
        "Photo captured 2026-05-02, near Leeds, United Kingdom."
    );
    assert_eq!(world.says(at_sea), "Photo captured 2026-05-02.");
    assert_eq!((world.finds("leeds"), world.finds("total")), (1, 1));
    // Nothing else of it moved: not its dates, and not what is written in the picture.
    assert_eq!(rows(), before);
    let conn = world.state.conn().unwrap();
    let file = read_file(&world.state, &conn, leeds).unwrap().unwrap().raw;
    assert!(file.contains("Total due, near 1.000000, 2.000000."));
    assert!(file.contains("photo_lat: 53.81"));
    assert!(!any_waits(&conn).unwrap());
    drop(conn);
    assert!(world.name_all().is_empty());
}

#[tokio::test]
async fn one_that_was_broken_off_is_put_right_and_one_without_a_file_keeps_nobody() {
    let world = World::new();
    let gone = world.add("IMG_1.jpg", LEEDS, "");
    let half = world.add("IMG_2.jpg", LEEDS, "");
    world.map.fetch_list(lists::TOWNS).await.unwrap();
    {
        let conn = world.state.conn().unwrap();
        let (_, cipher) = world.state.markdown_io(&conn).unwrap();
        std::fs::remove_file(read_file(&world.state, &conn, gone).unwrap().unwrap().path).unwrap();
        // PM was closed between the file and the index.
        let file = read_file(&world.state, &conn, half).unwrap().unwrap();
        let numbers = Taken::At(LEEDS.0, LEEDS.1).end_of_sentence();
        let text = file.raw.replace(&numbers, ", near Leeds, United Kingdom.");
        cipher.write_to(&file.path, &text).unwrap();
    }
    assert_eq!(world.name_all(), [half]);
    assert_eq!(
        world.says(half),
        "Photo captured 2026-05-02, near Leeds, United Kingdom."
    );
}

#[tokio::test]
async fn a_photo_that_is_changed_meanwhile_keeps_the_change() {
    let world = World::new();
    let photo = world.add("IMG_1.jpg", LEEDS, "");
    world.map.fetch_list(lists::TOWNS).await.unwrap();
    let one = waiting(&world.state.conn().unwrap(), 1).unwrap()[0];
    let gateway = world.gateway();
    let taken = Taken::Near("Leeds, United Kingdom".into());
    // Another store than the one it was read from.
    let other = world.state.store_epoch() + 1;
    assert!(name_one(&world.state, &gateway, one, &taken, other).is_err());
    assert!(world.says(photo).contains("53.81"));
}
