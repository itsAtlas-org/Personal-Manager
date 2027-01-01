// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Photos that were here before the list of the world's towns get the name of their town (#1707).
//!
//! A photo that comes in while the list is here says its town from the start ([`super::ingest_photo`]). One that
//! came before has its position as numbers in its text, and that is how this knows it ([`waiting`]): once the
//! sentence names a town, or nothing where no town is near, there are no numbers left to find. So nothing is
//! written down about who was done, and a photo that PM was closed in the middle of is simply still waiting.
//!
//! Only the end of that one sentence changes, in the vault file and in the index, and no date of the document
//! moves. The position stays in the header and in the photo's row. A position is never put in an error or a log.

use std::time::{Duration, SystemTime};

use super::edit::{check_still_the_same_vault, claim_index, stays_in_the_vault, Step};
use super::*;
use crate::commands::vault_writes::finish_vault_transaction;
use crate::map_data::{geo::Lists, Map};

/// How often PM looks whether there is a list, or a vault, that it hasn't been through yet.
const EVERY: Duration = Duration::from_secs(30);
/// So many are looked up in the lists together: the map waits that long for them.
const TOGETHER: usize = 50;

/// A photo whose text has its position in numbers.
#[derive(Clone, Copy)]
struct Waiting {
    document: i64,
    lat: f64,
    lon: f64,
}

/// Which store was gone through with which list.
type Done = (u64, (SystemTime, u64));

/// Keep looking, for as long as PM runs. Without the list it looks at one file and goes back to sleep.
pub(crate) fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut done: Option<Done> = None;
        loop {
            tokio::time::sleep(EVERY).await;
            let app = app.clone();
            let before = done;
            let turn = tauri::async_runtime::spawn_blocking(move || take_turn(&app, before)).await;
            done = turn.ok().flatten().or(before);
        }
    });
}

/// Go through the photos, unless this store was with this list. What it was, once every photo had its turn.
fn take_turn(app: &AppHandle, done: Option<Done>) -> Option<Done> {
    let (state, map) = (app.state::<AppState>(), app.state::<Map>());
    let now = (state.store_epoch(), map.named_towns()?);
    let busy = state.rebuild_running() || state.sync_active();
    if done == Some(now) || busy || !state.sidecar.is_ready() {
        return None;
    }
    let gateway = {
        let conn = state.conn().ok()?;
        state.gateway_for_write(&conn).ok()?
    };
    let all = name_all(&state, &gateway, |some| map.with_lists(|lists| some(lists)));
    let named = match all {
        Ok(named) => named,
        // Closed, or a Rebuild began: the next turn goes on.
        Err(_) => return None,
    };
    if !named.is_empty() {
        crate::mods::api::events::note_landed(&named);
    }
    // Deleted or closed meanwhile: what is left has its turn when it is back.
    ((state.store_epoch(), map.named_towns()?) == now).then_some(now)
}

/// Whether some photos could say their town, if the list were here. For the one time PM offers it.
pub(crate) fn any_waits(conn: &Connection) -> Result<bool> {
    Ok(!waiting(conn, 1)?.is_empty())
}

/// The photos whose text still has their position in numbers, `most` of them.
fn waiting(conn: &Connection, most: usize) -> Result<Vec<Waiting>> {
    let mut rows = conn.prepare(
        "SELECT p.document_id, p.lat, p.lon, c.content FROM photos p \
         JOIN chunks c ON c.document_id = p.document_id \
         WHERE p.lat IS NOT NULL AND p.lon IS NOT NULL AND c.content LIKE '% captured %, near %' \
         ORDER BY p.document_id",
    )?;
    let mut rows = rows.query([])?;
    let mut found: Vec<Waiting> = Vec::new();
    while let Some(row) = rows.next()? {
        let one = Waiting {
            document: row.get(0)?,
            lat: row.get(1)?,
            lon: row.get(2)?,
        };
        let text: String = row.get(3)?;
        let numbers = Taken::At(one.lat, one.lon).end_of_sentence();
        // A long text is in several chunks, and one that holds them has the one below it in it too.
        let is_new = found
            .last()
            .is_none_or(|last| last.document != one.document);
        if is_new && text.contains(&numbers) {
            found.push(one);
        }
        if found.len() == most {
            break;
        }
    }
    Ok(found)
}

/// Give every waiting photo its town: those that got one. `with_lists` lends the map's lists for a moment.
/// One that can't be changed keeps its numbers and doesn't keep the rest.
fn name_all(
    state: &AppState,
    engine: &impl IndexEngine,
    with_lists: impl Fn(&mut dyn FnMut(&mut Lists)),
) -> Result<Vec<i64>> {
    let all = waiting(&*state.conn()?, usize::MAX)?;
    let epoch = state.store_epoch();
    let mut named = Vec::new();
    for some in all.chunks(TOGETHER) {
        let mut taken = Vec::new();
        with_lists(&mut |lists| {
            taken = (some.iter())
                .map(|photo| Taken::by(lists, photo.lat, photo.lon))
                .collect();
        });
        for (photo, taken) in some.iter().zip(&taken) {
            // The list was deleted meanwhile, or the vault closed.
            if matches!(taken, Taken::At(..)) || state.store_epoch() != epoch {
                return Ok(named);
            }
            if name_one(state, engine, *photo, taken, epoch).is_ok_and(|done| done) {
                named.push(photo.document);
            }
            let pause = crate::db::indexing_pause_ms(&*state.conn()?);
            std::thread::sleep(Duration::from_millis(pause));
        }
    }
    Ok(named)
}

/// A photo's vault file, its bytes as they are on disk and its text.
struct PhotoFile {
    path: PathBuf,
    bytes: Vec<u8>,
    raw: String,
}

/// `None` for a document that is gone, is no photo or has no file to read.
fn read_file(state: &AppState, conn: &Connection, document: i64) -> Result<Option<PhotoFile>> {
    let vault_path: Option<String> = conn
        .query_row(
            "SELECT vault_path FROM documents WHERE id = ?1 AND source_type = ?2",
            params![document, SOURCE_TYPE_PHOTO],
            |r| r.get(0),
        )
        .optional()?;
    let Some(vault_path) = vault_path.filter(|path| stays_in_the_vault(path)) else {
        return Ok(None);
    };
    let (vault, cipher) = state.markdown_io(conn)?;
    let path = vault.join(vault_path);
    let bytes = cipher.read_raw(&path)?;
    let raw = cipher.decode(&bytes, &path)?;
    Ok(Some(PhotoFile { path, bytes, raw }))
}

/// Put `taken` where the numbers were. In the editor's order ([`super::edit`]): the slow part with nothing
/// held, then everything once more under the guard, then the file and the rows, or neither.
fn name_one(
    state: &AppState,
    engine: &impl IndexEngine,
    photo: Waiting,
    taken: &Taken,
    epoch: u64,
) -> Step<bool> {
    let Some(was) = read_file(state, &*state.conn()?, photo.document)? else {
        return Ok(false);
    };
    let numbers = Taken::At(photo.lat, photo.lon).end_of_sentence();
    // Without the numbers the file is ahead of the index: PM was closed between the two. Then only the index
    // is put right.
    let raw = was.raw.replacen(&numbers, &taken.end_of_sentence(), 1);
    let (fields, body) = parse_frontmatter(&raw)
        .ok_or_else(|| Error::Other("vault file missing front-matter".into()))?;
    let title = fields.get("title").map_or("Untitled", String::as_str);
    let hash = fields.get("content_hash").map_or("", String::as_str);
    let chunks = split_document(engine, body, title, hash)?;
    let texts = leaf_embed_texts(&chunks);
    let embeddings = engine.embed_documents(&texts)?;
    check_embeddings(&embeddings, texts.len(), engine.embedder().dimension)?;

    let _index = claim_index(state)?;
    let mut conn = state.conn()?;
    check_still_the_same_vault(state, &conn, engine, epoch)?;
    // It was filed, renamed or deleted meanwhile, which wrote its header anew: it has its turn another time.
    let now = read_file(state, &conn, photo.document)?;
    let Some(now) = now.filter(|now| now.raw == was.raw) else {
        return Ok(false);
    };
    let (_, cipher) = state.markdown_io(&conn)?;
    let tx = conn.transaction()?;
    let done = (|| {
        cipher.write_to(&now.path, &raw)?;
        replace_chunks(&tx, photo.document, &chunks, &embeddings, false, None)
    })();
    finish_vault_transaction(tx, vec![(now.path, now.bytes)], None, done)?;
    Ok(true)
}

#[cfg(test)]
#[path = "photo_towns_tests.rs"]
mod tests;
