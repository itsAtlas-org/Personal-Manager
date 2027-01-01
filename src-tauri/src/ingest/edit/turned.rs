// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A file in the cloud as a document of PM's own, and that document when something changed in the file
//! (`connected_edit::linked`). Both write a text nobody typed here, so they are kept apart from the
//! editor's save, and neither is on the way of anything else.

use super::*;
use crate::index_only;

/// What goes into the store with the text, or not at all.
type Also<'a> = &'a dyn Fn(&Connection) -> Result<()>;

/// What the row has of an item that is to become a document.
struct Item {
    source_id: String,
    external_ref: Option<String>,
    title: String,
    project: String,
    tags: Vec<String>,
    importance: Option<String>,
    reviewed: bool,
    created_at: Option<String>,
    linked_projects: Vec<String>,
    versions: VersionLinks,
}

fn item(conn: &Connection, id: i64) -> Step<Item> {
    let found = conn
        .query_row(
            "SELECT source_id, external_ref, title, project, tags, importance, reviewed, \
                    COALESCE(created_at, source_created_at) \
             FROM documents WHERE id = ?1 AND source_type = ?2 AND source_id IS NOT NULL",
            params![id, SOURCE_TYPE_INDEX_ONLY],
            |r| {
                let tags: String = r.get(4)?;
                Ok(Item {
                    source_id: r.get(0)?,
                    external_ref: r.get(1)?,
                    title: r.get(2)?,
                    project: r.get(3)?,
                    tags: serde_json::from_str(&tags).unwrap_or_default(),
                    importance: r.get(5)?,
                    reviewed: r.get(6)?,
                    created_at: r.get(7)?,
                    linked_projects: Vec::new(),
                    versions: VersionLinks::default(),
                })
            },
        )
        .optional()?
        .ok_or(RefusedBecause::Gone)?;
    Ok(Item {
        linked_projects: crate::tags::linked_projects(conn, id, &found.project)?,
        versions: VersionLinks::of(conn, id)?,
        ..found
    })
}

/// A document's title without the kind of file it was.
fn own_title(title: &str) -> String {
    let title = one_line(title);
    let end = title.len().saturating_sub(".docx".len());
    match title.get(end..) {
        Some(kind) if end > 0 && kind.eq_ignore_ascii_case(".docx") => {
            title[..end].trim_end().to_string()
        }
        _ => title,
    }
}

/// Make the item `id`, of which PM has only an index, a document of PM's own with this text. It stays the
/// same document, with its number, its projects, tags and versions, and it has the file's id (`source_id`),
/// so that the next sync knows the file and adds no second one ([`promote_spreadsheet`] is the precedent).
/// `also` is written with it.
///
/// Blocking, and called with no DB guard held.
pub(crate) fn document_of_file(
    state: &AppState,
    id: i64,
    source_id: &str,
    text: &str,
    also: Also<'_>,
) -> Result<DocumentWrite> {
    answer((|| {
        check_vault_is_ours(state)?;
        turn_with(state, &engine(state)?, id, source_id, text, also)
    })())
}

pub(super) fn turn_with(
    state: &AppState,
    engine: &impl IndexEngine,
    id: i64,
    source_id: &str,
    text: &str,
    also: Also<'_>,
) -> Step<DocumentWrite> {
    let text = canonical_text(text);
    if text.len() > MAX_TEXT_BYTES {
        return Err(RefusedBecause::TooLong.into());
    }
    state.mark_user_activity();
    let (epoch, title) = {
        let conn = state.conn()?;
        (state.store_epoch(), own_title(&item(&conn, id)?.title))
    };
    let content_hash = index_only::pointer_content_hash(source_id, &text);
    let (chunks, embeddings) = chunk_and_embed(engine, &text, &title, &content_hash)?;

    let _index = claim_index(state)?;
    let mut conn = state.conn()?;
    check_still_the_same_vault(state, &conn, engine, epoch)?;
    let item = item(&conn, id)?;
    if own_title(&item.title) != title {
        return Err(Error::Other(
            "Something else changed while this was being saved, so nothing was saved. Try again."
                .into(),
        )
        .into());
    }

    let (vault, cipher) = state.markdown_io(&conn)?;
    let (vault_root, manifest_cipher) = state.manifest_io()?;
    let vault_path = cipher.on_disk_name(&vault_filename(&title, &content_hash));
    let vault_file = vault.join(&vault_path);
    if std::fs::symlink_metadata(&vault_file).is_ok() {
        return Err(Error::Other(
            "PM couldn't make a new file in the vault, so nothing was saved. Try again.".into(),
        )
        .into());
    }
    let now = iso_now(&conn)?;
    let created_at = item.created_at.as_deref().unwrap_or(&now);
    let front = Frontmatter {
        title: &title,
        source_path: "",
        ext: Some("md"),
        content_hash: &content_hash,
        created_at,
        ingested_at: &now,
        project: &item.project,
        linked_projects: &item.linked_projects,
        tags: &item.tags,
        importance: item.importance.as_deref(),
        last_activity: &now,
        reviewed: item.reviewed,
        photo: None,
        spreadsheet: None,
        chat: None,
        source_id: Some(source_id),
        external_ref: item.external_ref.as_deref(),
        versions: item.versions,
        written_by: WrittenBy::of(&conn, id)?,
        // It is a text people edit from now on, so no better reader may make it again.
        read_by: None,
    };
    let tx = conn.transaction()?;
    let result = (|| -> Result<Document> {
        cipher.write_to(&vault_file, &render_markdown(&front, &text))?;
        replace_chunks(&tx, id, &chunks, &embeddings, false, None)?;
        // The row is what a Rebuild makes of the file, so what only a sync knows goes, but not who wrote
        // it, which a Rebuild leaves as well.
        tx.execute(
            "UPDATE documents SET source_type = ?2, source_state = ?3, vault_path = ?4, title = ?5, \
                    content_hash = ?6, ext = 'md', byte_size = ?7, source_path = NULL, \
                    stored_summary = NULL, source_parent_folder_id = NULL, \
                    source_parent_folder_name = NULL, source_folder_path = NULL, \
                    source_modified_at = NULL, source_content_hash = NULL, \
                    source_last_modified_by = NULL, source_created_at = NULL, \
                    source_size_bytes = NULL, created_at = ?10, pm_refreshed_at = ?8, ingested_at = ?8, last_activity = ?8, source_id = ?9, \
                    read_by = NULL \
             WHERE id = ?1",
            params![
                id,
                SOURCE_TYPE_VAULT,
                SOURCE_STATE_OK,
                vault_path,
                title,
                content_hash,
                text.len() as i64,
                now,
                source_id,
                created_at,
            ],
        )?;
        // It is no place a sync looks after any more, and PM needs neither its copy nor its words twice.
        crate::locations::forget_all(&tx, id)?;
        crate::kept_text::forget(&tx, id)?;
        tx.execute("DELETE FROM file_copies WHERE document_id = ?1", [id])?;
        crate::pictures::used(&tx, &text)?;
        crate::review::drop_cached_proposal(&tx, id)?;
        also(&tx)?;
        load_document(&tx, id)
    })();
    // No bytes to put back means "remove it".
    let undo = vec![(vault_file, Vec::new())];
    let document = finish_vault_transaction(tx, undo, None, result)?;
    // After the commit and under the guard, as `promote_spreadsheet` says: nothing can bring it back as an
    // item that is only indexed.
    let was = [item.source_id, source_id.to_string()];
    index_only::forget_sources(&vault_root, &manifest_cipher, &was)?;
    crate::mods::api::events::note_landed(&[id]);
    Ok(DocumentWrite::Saved {
        document,
        base_hash: text_hash(&text),
        changed: true,
        original_gone: false,
    })
}

/// Save `text` over a document's, as [`save_document_text`] does, with what is known of its original
/// (`also`) in the same step. A text that is there already still writes that down.
pub(crate) fn save_from_original(
    state: &AppState,
    id: i64,
    base_hash: &str,
    text: &str,
    also: Also<'_>,
) -> Result<DocumentWrite> {
    answer((|| {
        check_vault_is_ours(state)?;
        save_also(state, &engine(state)?, id, base_hash, text, None, also)
    })())
}

#[cfg(test)]
#[path = "turned_tests.rs"]
mod tests;
