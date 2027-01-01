// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a model says a photo shows, added to a photo that was added to PM before (#1704). The words go
//! into its file in the vault, where a Rebuild finds them, and its passages are cut anew. The photo is
//! looked at by `commands::describe_added_photo`.

use rusqlite::{params, Connection};

use super::edit::{
    canonical_text, check_still_the_same_vault, chunk_and_embed, claim_index, stays_in_the_vault,
    with_new_text, Stop,
};
use super::{iso_now, parse_frontmatter, replace_chunks, IndexEngine, READ_BY, SOURCE_TYPE_PHOTO};
use crate::commands::vault_writes::finish_vault_transaction;
use crate::error::{Error, Result};
use crate::{photos, readers, AppState};

/// The photos somebody added to PM that aren't described, the newest first.
pub(crate) fn missing(conn: &Connection) -> Result<Vec<i64>> {
    let all: Vec<(i64, Option<String>)> = conn
        .prepare(
            "SELECT d.id, d.read_by FROM photos p JOIN documents d ON d.id = p.document_id \
              WHERE d.source_type = ?1 ORDER BY p.capture_date DESC, d.id",
        )?
        .query_map(params![SOURCE_TYPE_PHOTO], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(all
        .into_iter()
        .filter(|(_, by)| !readers::is_described(by.as_deref()))
        .map(|(id, _)| id)
        .collect())
}

/// A photo's file in the vault, as it is now.
struct Found {
    path: std::path::PathBuf,
    /// The bytes on disk, which a write that fails puts back.
    bytes: Vec<u8>,
    raw: String,
    title: String,
    content_hash: String,
    body: String,
    read_by: Option<String>,
}

fn find(state: &AppState, conn: &Connection, id: i64) -> Result<Found> {
    let (rel, content_hash): (String, String) = conn.query_row(
        "SELECT vault_path, content_hash FROM documents WHERE id = ?1 AND source_type = ?2",
        params![id, SOURCE_TYPE_PHOTO],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let odd = || Error::Other("This photo's file in the vault isn't as PM wrote it.".into());
    if !stays_in_the_vault(&rel) {
        return Err(odd());
    }
    let (vault, cipher) = state.markdown_io(conn)?;
    let path = vault.join(rel);
    let bytes = cipher.read_raw(&path)?;
    let raw = cipher.decode(&bytes, &path)?;
    let (fields, body) = parse_frontmatter(&raw).ok_or_else(odd)?;
    if fields.get("source_type").map(String::as_str) != Some(SOURCE_TYPE_PHOTO) {
        return Err(odd());
    }
    Ok(Found {
        title: fields.get("title").cloned().unwrap_or_default(),
        read_by: fields.get(READ_BY).cloned(),
        body: canonical_text(body),
        content_hash,
        path,
        bytes,
        raw,
    })
}

/// Write what the photo `id` shows, in the store that was open at `epoch`. Blocking, and called with no DB
/// guard held. The photo stays as it is filed.
pub(crate) fn add(
    state: &AppState,
    engine: &impl IndexEngine,
    id: i64,
    epoch: u64,
    description: &str,
) -> Result<()> {
    let before = find(state, &*state.conn()?, id)?;
    let body = canonical_text(&photos::with_description(&before.body, description));
    let (chunks, embeddings) = chunk_and_embed(engine, &body, &before.title, &before.content_hash)?;

    let _index = claim_index(state).map_err(Stop::into_error)?;
    let mut conn = state.conn()?;
    check_still_the_same_vault(state, &conn, engine, epoch).map_err(Stop::into_error)?;
    // Filed otherwise meanwhile is fine: that is in the header, which is taken as it is now.
    let now = find(state, &conn, id)?;
    if (&now.title, &now.body) != (&before.title, &before.body) {
        return Err(Error::Other(
            "The photo changed while it was being described.".into(),
        ));
    }
    let read_by = readers::with_describe(now.read_by.as_deref());
    let file = with_new_text(&now.raw, &[(READ_BY, &read_by)], &body)
        .ok_or_else(|| Error::Other("vault file missing front-matter".into()))?;
    let (_, cipher) = state.markdown_io(&conn)?;
    let at = iso_now(&conn)?;
    // On its own and before the file, as the editor does it: a Rebuild that is still to be resumed must not
    // take this document for one it has already done.
    conn.execute(
        "UPDATE documents SET rebuild_pass = NULL WHERE id = ?1 AND rebuild_pass IS NOT NULL",
        params![id],
    )?;
    let tx = conn.transaction()?;
    let result = (|| -> Result<()> {
        cipher.write_to(&now.path, &file)?;
        replace_chunks(&tx, id, &chunks, &embeddings, false, None)?;
        tx.execute(
            "UPDATE documents SET read_by = ?2, pm_refreshed_at = ?3 WHERE id = ?1",
            params![id, read_by, at],
        )?;
        tx.execute(
            "UPDATE photos SET visual_description = ?2 WHERE document_id = ?1",
            params![id, photos::description_from_body(&body)],
        )?;
        Ok(())
    })();
    finish_vault_transaction(tx, vec![(now.path, now.bytes)], None, result)?;
    drop(conn);
    crate::mods::api::events::note_landed(&[id]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::json;

    use super::*;
    use crate::ingest::{self, IngestOpts};
    use crate::kept_text::Choices;
    use crate::model_gateway::ModelGateway;
    use crate::readers::Describing;
    use crate::registry;
    use crate::vault::hold::HeldFor;

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const SEEN: &str = "A walrus lies on a beach.";

    struct World {
        state: Arc<AppState>,
        // After the state, so the store is closed before its folder goes.
        dir: tempfile::TempDir,
    }

    impl World {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let state = Arc::new(AppState::for_tests(dir.path(), KEY));
            std::fs::create_dir_all(state.markdown_io_to_read().unwrap().0).unwrap();
            state.sidecar.answer_with(|method, params| {
                let texts = || params["texts"].as_array().unwrap().iter();
                match method {
                    "analyze_image" => json!({
                        "ocr_text": "Opening hours", "ocr_ran": true, "width": 4, "height": 4,
                        "capture_date": "2026-07-01",
                    }),
                    "describe_image" => json!({ "opened": true, "description": SEEN }),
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
            Self { state, dir }
        }

        fn gateway(&self) -> ModelGateway<'_> {
            let conn = self.state.conn().unwrap();
            self.state.gateway_for_write(&conn).unwrap()
        }

        fn add_photo(&self, name: &str) -> i64 {
            let path = self.dir.path().join(name);
            std::fs::write(&path, name).unwrap();
            let hold = self.state.hold_vault(HeldFor::Import).unwrap();
            let opts = IngestOpts {
                copy_photos_to_vault: false,
            };
            match ingest::ingest_photo(
                &hold,
                &self.gateway(),
                &path,
                Some("jpg"),
                opts,
                &crate::photos::Taken::At,
            )
            .unwrap()
            {
                ingest::Outcome::Indexed { document, .. } => document.id,
                _ => panic!("{name} wasn't added"),
            }
        }

        fn describe(&self, id: i64, said: &str) -> Result<()> {
            add(
                &self.state,
                &self.gateway(),
                id,
                self.state.store_epoch(),
                said,
            )
        }

        /// What the store and the vault say of a photo: who read it, what it shows, its text, its passages.
        fn kept(&self, id: i64) -> (String, Option<String>, String, Vec<String>) {
            let conn = self.state.conn().unwrap();
            let (read_by, shown) = conn
                .query_row(
                    "SELECT d.read_by, p.visual_description FROM documents d \
                       JOIN photos p ON p.document_id = d.id WHERE d.id = ?1",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            let passages = conn
                .prepare("SELECT content FROM chunks WHERE document_id = ?1 AND kind = 'leaf' ORDER BY ordinal")
                .unwrap()
                .query_map(params![id], |r| r.get(0))
                .unwrap()
                .collect::<std::result::Result<_, _>>()
                .unwrap();
            let found = find(&self.state, &conn, id).unwrap();
            assert_eq!(found.read_by.as_ref(), Some(&read_by));
            (read_by, shown, found.body, passages)
        }

        fn rebuild(&self, id: i64) {
            let (folder, cipher) = self.state.markdown_io_to_read().unwrap();
            let rel: String = {
                let conn = self.state.conn().unwrap();
                conn.query_row(
                    "SELECT vault_path FROM documents WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .unwrap()
            };
            let file = folder.join(&rel);
            let again =
                ingest::rebuild_one(&self.state, &self.gateway(), &cipher, &file, &rel, "again");
            assert_eq!(again.unwrap().id, id);
        }
    }

    #[test]
    fn an_older_photo_gets_its_description_and_keeps_it() {
        let world = World::new();
        let id = world.add_photo("a.jpg");
        let missing = || super::missing(&world.state.conn().unwrap()).unwrap();
        assert_eq!(missing(), [id]);
        let (read_by, shown, _, before) = world.kept(id);
        assert_eq!((read_by.as_str(), shown), ("photo 1, ocr 2", None));

        world.describe(id, SEEN).unwrap();
        let described = world.kept(id);
        let (read_by, shown, body, passages) = described.clone();
        assert_eq!(read_by, "photo 1, ocr 2, describe 1");
        assert_eq!(shown.as_deref(), Some(SEEN));
        assert!(body.contains("described by AI") && body.ends_with("## Text\n\nOpening hours"));
        assert_eq!(passages.len(), before.len() + 1);
        assert!(passages.iter().any(|p| p.contains("walrus")));
        assert!(missing().is_empty());

        world.rebuild(id);
        assert_eq!(world.kept(id), described);
    }

    #[test]
    fn a_description_that_can_t_be_written_leaves_the_photo_as_it_was() {
        let world = World::new();
        let id = world.add_photo("a.jpg");
        let before = world.kept(id);
        world
            .state
            .conn()
            .unwrap()
            .execute_batch(
                "CREATE TEMP TRIGGER stop BEFORE UPDATE OF visual_description ON main.photos \
                 BEGIN SELECT RAISE(ABORT, 'stop'); END;",
            )
            .unwrap();
        world.describe(id, SEEN).unwrap_err();
        assert_eq!(world.kept(id), before);
        // The vault was closed meanwhile.
        let gone = world.state.store_epoch() + 1;
        add(&world.state, &world.gateway(), id, gone, SEEN).unwrap_err();
        assert_eq!(world.kept(id), before);
    }

    #[test]
    fn a_new_photo_is_described_once_that_is_switched_on_and_the_model_is_here() {
        let world = World::new();
        let shown = |id| world.kept(id).1;
        let choices = Choices {
            describe: Describing::New,
            ..Choices::default()
        };
        choices.write(&world.state.conn().unwrap()).unwrap();
        assert_eq!(shown(world.add_photo("a.jpg")), None);
        world.state.sidecar.pretend_describer();
        let id = world.add_photo("b.jpg");
        assert_eq!(shown(id).as_deref(), Some(SEEN));
        assert_eq!(world.kept(id).0, "photo 1, ocr 2, describe 1");
        Choices::default()
            .write(&world.state.conn().unwrap())
            .unwrap();
        assert_eq!(shown(world.add_photo("c.jpg")), None);
    }
}
