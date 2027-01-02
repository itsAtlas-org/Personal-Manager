// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The index lifecycle end to end: the sidecar, ingest, rebuild/resume, the document
//! readouts, and the retrieval explain/diagnose + relevance-feedback instrumentation.

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::ingest::edit::{DocumentEdit, DocumentWrite, EditPolicy};
use crate::ingest::{self, Document, IngestEvent};
use crate::llm_gateway::{self, Role};
use crate::notes;
use crate::retrieval_config::RetrievalConfig;
use crate::retrieval_diag;
use crate::retrieval_feedback;
use crate::sidecar::SidecarStatus;
use crate::vault::hold::{HeldFor, VaultHold};
use crate::{chat, db, index_only, pathguard, AppState, IndexHolder};

use super::connectors::{refuse_if_left_in_cloud, reindex_index_only_core};

/// Marker for a rebuild started but not cleanly finished (crash-resume) — the ingest sibling of
/// `DRIVE_SYNC_PENDING_KEY`. Written before the rebuild's first destructive statement and cleared
/// only on success, so a value surviving a restart means the app closed mid-rebuild and the index
/// is partial. `resume_rebuild` picks it up on launch.
///
/// Unlike a connector resume, this one restarts from zero rather than continuing: rebuild drops the
/// index and re-ingests with no per-document checkpoint. That is still strictly better than leaving
/// a half-built index (it is already dropped; it MUST be rebuilt) — but it is a weaker guarantee
/// than the connectors', whose resume only does the work that was left.
///
/// The key itself lives in `db`, because the insert seam reads it too: a new store's first document
/// must not stamp the index current while a Rebuild still owes it (`db::stamp_new_store`).
const REBUILD_PENDING_KEY: &str = db::REBUILD_PENDING_KEY;

/// Delete ONE document (#575): its index rows, and the file behind it where PM owns one.
///
/// The three source kinds are genuinely different deletions, which is why this dispatches rather
/// than doing one thing:
///
/// * **A chat** is routed to the conversation delete instead. `chat_sessions.document_id` is
///   `ON DELETE SET NULL`, so purging the document alone would leave a live conversation whose
///   transcript index had silently vanished, plus an orphaned vault file. A saved chat and its
///   document are one object to the user, so deleting either deletes both.
/// * **An index-only document is a POINTER** at a file in Drive/OneDrive/a watched local folder. PM
///   drops its own row and its `.pmindex` manifest entry; the file at the source is never touched.
/// * **Everything else is a document PM holds the file for** — a plain vault document, a photo, a
///   spreadsheet — and loses its `documents`/`chunks` rows AND the Markdown behind it. For a photo
///   saved with "keep a copy", the original in `vault/photos/` goes with it: it exists only because
///   this document does, and the `photos` row that records where it is cascades away with the
///   delete, so nothing would ever find it again.
///
/// Side effects land only AFTER the commit — the same rule `MutationFiles` encodes for project
/// deletion: a file or manifest entry that outlives its row is harmless and self-healing, whereas
/// removing either before a failed commit strands the database pointing at truth that is gone.
///
/// Async and off the runtime: a plain `fn` command runs on the main thread, so a document with a
/// lot of chunks held the whole window still while its rows went.
#[tauri::command]
pub async fn delete_document(app: AppHandle, document_id: i64) -> Result<()> {
    spawn_blocking_result("document delete", move || {
        let forget = |id| crate::duplicates::forget_document(&app, id);
        delete_document_blocking(&app.state::<AppState>(), document_id, &forget)
    })
    .await
}

/// [`delete_document`]. `forget` drops a document from the cached duplicate report.
pub(crate) fn delete_document_blocking(
    state: &AppState,
    document_id: i64,
    forget: &dyn Fn(i64),
) -> Result<()> {
    // To the end: the files are removed after the DB guard is let go of, by the names and in the folder
    // the rows had. A key change in between would rename them, and the document would be back with the
    // next Rebuild.
    let hold = state.hold_vault(HeldFor::AMoment)?;
    let conn = state.conn()?;
    // Required before anything is deleted, as it always was: a pointer whose manifest entry cannot be
    // removed is not deleted at all. Read again under the guard by the strip after the commit.
    state.manifest_io()?;

    // A chat document belongs to a conversation — delete that instead (see above).
    let conversation_id: Option<i64> = conn
        .query_row(
            "SELECT conversation_id FROM chat_sessions WHERE document_id = ?1",
            params![document_id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(cid) = conversation_id {
        chat::delete_conversation_inner(&conn, &hold.vault, cid)?;
        // And the links PM held in memory for its answers.
        state.web_links.forget(cid);
        return Ok(());
    }

    let tx = conn.unchecked_transaction()?;
    let chains = index_only::RekeyChains::read(&tx)?;
    let leftover = delete_rows(&tx, document_id, &chains)?
        .ok_or_else(|| Error::Other("that document no longer exists".into()))?;
    tx.commit()?;
    // Release the connection BEFORE the duplicate watch is touched below: `sweep_arrivals` takes the
    // watch and then a connection, so taking them the other way round here is how the two would
    // deadlock. The manifest strip after it takes the connection again, once the watch is released.
    drop(conn);
    tidy_after_delete(forget, &hold, vec![leftover]);
    Ok(())
}

/// What a deleted document leaves outside the database, to be removed only once its rows are gone.
pub(super) struct Leftover {
    pub(super) document_id: i64,
    /// Vault-relative files PM held for it: the Markdown, and a photo's saved original.
    vault_files: Vec<String>,
    /// An index-only pointer's `source_id`, whose `.pmindex` manifest entry must go too, and every
    /// id a re-key not yet carried moves onto it that no row holds now (#1211): the manifest may still
    /// name the document by one of those, and the carry would rename that entry onto the deleted id,
    /// a file-only entry a Rebuild restores ([`index_only::RekeyChains::olds_of`]). Read in the
    /// delete's transaction.
    sources: Vec<String>,
    /// The ids such a re-key moves onto it that a live row holds now (the OS reused one): stripped
    /// only when the carry fails ([`ids_to_strip`]).
    held: Vec<String>,
}

/// Delete one non-chat document's rows inside the caller's transaction, returning what is left to
/// tidy after the commit — or `None` when the row is already gone. The rows half of
/// [`delete_document`], shared with the bulk delete and the connector reset so none of them can
/// disagree on what a deletion removes. `chains` are the noted re-keys, read once by the caller's
/// transaction for all its deletes.
pub(super) fn delete_rows(
    tx: &rusqlite::Connection,
    document_id: i64,
    chains: &index_only::RekeyChains,
) -> Result<Option<Leftover>> {
    let Some((vault_path, source_type, source_id)) = tx
        .query_row(
            "SELECT vault_path, source_type, source_id FROM documents WHERE id = ?1",
            params![document_id],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?
    else {
        return Ok(None);
    };
    // Read BEFORE the delete — the `photos` row cascades away with the document.
    let photo_original = ingest::saved_photo_original(tx, document_id)?;
    let owns_file = ingest::owns_a_vault_file(source_type.as_deref());
    // Deleting files never deletes their project (#1024) — only Delete project or Merge does.
    crate::projects::keep_projects_of(tx, document_id)?;
    ingest::delete_document(tx, document_id)?;
    let nonblank = |s: &String| !s.trim().is_empty();
    Ok(Some(if owns_file {
        Leftover {
            document_id,
            vault_files: [vault_path, photo_original]
                .into_iter()
                .flatten()
                .filter(nonblank)
                .collect(),
            sources: Vec::new(),
            held: Vec::new(),
        }
    } else {
        let (mut sources, mut held) = (Vec::new(), Vec::new());
        if let Some(id) = source_id.filter(nonblank) {
            // After the delete, so the row that went holds none of them.
            (sources, held) = chains.olds_of(tx, &id)?;
            sources.push(id);
        }
        Leftover {
            document_id,
            vault_files: Vec::new(),
            sources,
            held,
        }
    }))
}

/// The after-commit half of a delete: drop the documents from the cached duplicate report, remove the
/// vault files PM held, and forget the index-only pointers in the manifest ([`forget_in_manifest`]).
/// Call it with the connection already released (see [`delete_document`] on the lock order), under the
/// hold the rows went under. Best-effort by design: a file or manifest entry that outlives its row is
/// harmless and self-healing, which is why the row goes first.
pub(super) fn tidy_after_delete(
    forget: &dyn Fn(i64),
    hold: &VaultHold<'_>,
    leftovers: Vec<Leftover>,
) {
    let (mut sources, mut held) = (Vec::new(), Vec::new());
    for left in leftovers {
        // The cached duplicate report is a derived snapshot the panel re-reads on mount, and a pair
        // naming a row that no longer exists is not a question — left in place it rendered a card,
        // with live Open and Remove buttons, for a deleted document.
        forget(left.document_id);
        for rel in left.vault_files {
            let _ = std::fs::remove_file(hold.vault.join(rel));
        }
        sources.extend(left.sources);
        held.extend(left.held);
    }
    forget_in_manifest(hold.state, &sources, &held);
    // After the strip, so the manifest this may write no longer has the deleted documents in it.
    super::organise::carry_owed_versions(hold.state);
}

/// Strip deleted index-only documents from the manifest in ONE rewrite, under the DB guard, so no
/// flush or carry lands between its read and its write and is undone (#1211). The noted re-keys are
/// carried first: an adoption whose carry is still owed leaves the deleted document under its old
/// id in the file, and `sources` names that id as well ([`delete_rows`]); `held` names the old ids
/// a live row holds now, stripped too when the carry fails ([`ids_to_strip`]). Best-effort: when the
/// store or the vault closed since the delete committed, the strip is skipped and said so, and the
/// entries stay in the file, where a Rebuild would restore the deleted documents, until a connector
/// reset empties it.
fn forget_in_manifest(state: &AppState, sources: &[String], held: &[String]) {
    if sources.is_empty() {
        return;
    }
    let io = state
        .conn()
        .and_then(|conn| state.manifest_io().map(|io| (conn, io)));
    let (conn, (vault_root, cipher)) = match io {
        Ok(v) => v,
        Err(e) => {
            eprintln!(
                "index_only: {} deleted entries were not removed from the manifest ({e})",
                sources.len()
            );
            return;
        }
    };
    let carried = index_only::carry_rekeys(&conn, &vault_root, &cipher);
    if let Err(e) = &carried {
        eprintln!("index_only: the re-keys owed to the manifest were not written ({e})");
    }
    let _ = index_only::forget_sources(
        &vault_root,
        &cipher,
        &ids_to_strip(sources, held, carried.is_ok()),
    );
}

/// What a delete strips from the manifest once it has tried to carry the noted re-keys (#1211):
/// `sources`, and `held` as well when the carry failed. A held old id names the live row that holds
/// it in the file only once a write has carried the note moving the deleted document off it (every
/// write that adds a live row's item carries every note); while that note is owed, the file's item
/// under it is the deleted document's, and the next write would rename it onto the deleted id, a
/// file-only item a Rebuild restores. Stripped with it, the live row's own item comes with that write.
fn ids_to_strip(sources: &[String], held: &[String], carried: bool) -> Vec<String> {
    let mut ids = sources.to_vec();
    if !carried {
        ids.extend_from_slice(held);
    }
    ids
}

/// The source states the bulk delete clears: the source can't be reached (an unmounted folder, a
/// disconnected account) or the file is gone at the source.
const DEAD_SOURCE_STATES: &str = "('unreachable', 'source_missing')";

/// Of `ids`, the documents whose source is STILL dead, in id order. The bulk delete acts on the list
/// the user confirmed, re-checked here because a sync can bring an item back between the dialog
/// opening and the click — and a file that came back is no longer what they agreed to delete. Saved
/// chats are never in it: they are vault documents whose source is PM itself.
fn still_dead(conn: &rusqlite::Connection, ids: &[i64]) -> Result<Vec<i64>> {
    let wanted: std::collections::HashSet<i64> = ids.iter().copied().collect();
    let mut stmt = conn.prepare(&format!(
        "SELECT id FROM documents WHERE source_state IN {DEAD_SOURCE_STATES} \
         AND id NOT IN (SELECT document_id FROM chat_sessions WHERE document_id IS NOT NULL) \
         ORDER BY id"
    ))?;
    let dead = stmt
        .query_map([], |r| r.get::<_, i64>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(dead.into_iter().filter(|id| wanted.contains(id)).collect())
}

/// Delete every document in `document_ids` whose source is still unreachable or deleted (#1017), in
/// one transaction, with exactly the per-kind semantics of [`delete_document`]: an index-only pointer
/// loses PM's row and manifest entry and never the file at the source. Returns how many went.
///
/// A connector or folder that comes back later re-indexes these as new, unsorted items — the honest
/// consequence of removing PM's record of them, and the one the dialog states.
///
/// Off the main thread, as the connector reset is: a plain `fn` command runs there, and hundreds of
/// row deletes froze the whole window until the last one went.
#[tauri::command]
pub async fn delete_unreachable_documents(app: AppHandle, document_ids: Vec<i64>) -> Result<usize> {
    spawn_blocking_result("unreachable delete", move || -> Result<usize> {
        let state = app.state::<AppState>();
        // To the end, as in `delete_document_blocking`.
        let hold = state.hold_vault(HeldFor::AMoment)?;
        let conn = state.conn()?;
        state.manifest_io()?;
        let doomed = still_dead(&conn, &document_ids)?;
        let tx = conn.unchecked_transaction()?;
        let chains = index_only::RekeyChains::read(&tx)?;
        let mut leftovers = Vec::with_capacity(doomed.len());
        for id in doomed {
            leftovers.extend(delete_rows(&tx, id, &chains)?);
        }
        tx.commit()?;
        drop(conn);
        let deleted = leftovers.len();
        let forget = |id| crate::duplicates::forget_document(&app, id);
        tidy_after_delete(&forget, &hold, leftovers);
        Ok(deleted)
    })
    .await
}

/// Drop the documents whose vault file was deleted outside PM (#1024), the way Rebuild's sweep does,
/// so the Documents list stops showing files that are gone. The list calls this as it loads. Returns
/// how many went.
///
/// Quietly does nothing (`0`) rather than erroring when it can't be sure: while a Rebuild or import
/// has the index (a Rebuild sweeps for itself), when any part of the vault couldn't be read
/// ([`ingest::may_reap`]), and when the walk found no Markdown at all. That last one is a vault folder
/// that's been moved, emptied or unmounted far more often than a user deleting everything, and an
/// automatic sweep must not turn it into an empty library. A Rebuild still reaps that case.
#[tauri::command]
pub async fn reap_deleted_vault_documents(app: AppHandle) -> Result<usize> {
    let worker = app.clone();
    let reaped = spawn_blocking_result("vault reap", move || -> Result<Vec<i64>> {
        let state = worker.state::<AppState>();
        let Ok(_claim) = state.claim_index(IndexHolder::VaultCheck) else {
            return Ok(Vec::new());
        };
        // Under the claim above, which a change of the vault's key or place takes as well.
        let (vault, _cipher) = state.markdown_io_to_read()?;
        let (files, unreadable) = ingest::walk_vault_markdown(&vault)?;
        if !ingest::may_reap(unreadable == 0) || files.is_empty() {
            return Ok(Vec::new());
        }
        let conn = state.conn()?;
        ingest::sweep_deleted_vault_files(&conn, &vault)
    })
    .await?;
    for id in &reaped {
        crate::duplicates::forget_document(&app, *id);
    }
    Ok(reaped.len())
}

/// In-chat "Retrieval explain" (card 7H): the same instrumented read the Developer-mode panel runs,
/// surfaced to graduated users so they can see which chunks a query retrieves and how they scored.
/// `k` defaults to the user's saved retrieval depth — so the panel opens showing what a real chat
/// turn would retrieve — while the live slider passes an explicit override to preview a different
/// candidate pool without committing it. Strictly read-only; delegates to the shared helper.
#[tauri::command]
pub async fn retrieval_explain(
    app: AppHandle,
    query: String,
    project: Option<String>,
    k: Option<usize>,
    // The chat the panel sits under, so the explained pool carries the same in-window chat dedup a
    // real turn here would apply.
    conversation_id: Option<i64>,
) -> Result<crate::commands_dev::DevRetrievalExplain> {
    spawn_blocking_result("retrieval explain", move || {
        let k = match k {
            Some(k) => k,
            None => {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                crate::db::retrieval_k(&conn)
            }
        };
        crate::commands_dev::run_retrieval_explain(
            &app,
            &query,
            project.as_deref(),
            k,
            conversation_id,
        )
    })
    .await
}

/// Natural-language retrieval diagnostic (card 7H): the user describes a symptom, and the background
/// model — reading their own current explain state — explains what it usually means and what to
/// change and why. RECOMMEND-only: it writes nothing; the user commits any change themselves via the
/// depth slider. Runs on the background key; resolves models under a short lock, then drops it before
/// the network call (rule #4).
#[tauri::command]
pub async fn retrieval_diagnose(
    app: AppHandle,
    symptom: String,
    query: String,
    explain: crate::commands_dev::DevRetrievalExplain,
) -> Result<String> {
    let Some(plan) = llm_gateway::resolve_plan(&app, Role::Background)? else {
        return Err(Error::Other(llm_gateway::no_provider_message_for(
            &app,
            Role::Background,
        )));
    };
    retrieval_diag::diagnose(&app, &plan, &symptom, &query, &explain).await
}

// --- archivist: documents ---

/// Where the document engine (Python sidecar) is in its lifecycle, so the UI can
/// show first-run setup.
#[tauri::command]
pub fn sidecar_status(state: State<'_, AppState>) -> SidecarStatus {
    state.sidecar.status()
}

/// Progress for an optional-component download, broadcast on `<component>://install` — i.e.
/// `python://install` (the macOS interpreter fetch) and `ocr://install`. None of
/// these downloads has a file count, so `fraction` (0.0..=1.0, monotonic) renders as a percentage
/// bar. One shape + one emit helper for all of them (X-D6); the per-component structs it replaced
/// were byte-identical. The python leg only ever fires on macOS when no system Python was found.
#[derive(Clone, Serialize)]
pub struct InstallProgressEvent {
    fraction: f32,
}

/// Emit optional-component install progress on the `<component>://install` channel. Fire-and-forget
/// (a dropped event costs a progress tick, never the install). Shared by `ensure_sidecar` (python)
/// and `install_optional_ocr`, so the channel name is built exactly one way.
pub fn emit_install_progress(app: &AppHandle, component: &str, fraction: f32) {
    let _ = app.emit(
        &format!("{component}://install"),
        InstallProgressEvent { fraction },
    );
}

/// Provision the managed venv if needed (slow on first run). Run off the async
/// runtime so the UI stays responsive. On macOS, if no interpreter is found and PM
/// downloads one, its byte progress streams over `python://install`.
#[tauri::command]
pub async fn ensure_sidecar(app: AppHandle) -> Result<()> {
    let progress_app = app.clone();
    spawn_blocking_result("setup", move || {
        app.state::<AppState>()
            .sidecar
            .ensure_installed_with_progress(move |fraction| {
                emit_install_progress(&progress_app, "python", fraction);
            })
    })
    .await
}

/// Refuse a user-started indexing operation that would race a running rebuild (#371).
///
/// A rebuild re-reads the whole vault, upserts each document, then sweeps away the ones it never saw; on
/// the vector-width arm it clears the store outright first. Either way, work started underneath it is the
/// thing at risk — so the automatic writers (the folder watcher, the idle chat-indexer) quietly defer,
/// while these user-pressed paths say so out loud. Nothing was going to happen either way; the difference
/// is whether the user finds out. `what` completes "…rebuilding the search index right now, so {what}".
/// Anything else that has the index (a vault change, say) says what it is instead, and one that only has
/// it for a moment (a document being saved, the Documents list's check) is waited for first.
pub(super) async fn refuse_if_rebuilding(app: &AppHandle, what: &str) -> Result<()> {
    let state = app.state::<AppState>();
    state
        .index_free_soon()
        .await
        .map_err(|holder| Error::Other(index_taken(holder, what)))
}

/// What a user-pressed action that can't share the index says, by who has it.
fn index_taken(holder: IndexHolder, what: &str) -> String {
    match holder {
        IndexHolder::Rebuild => format!(
            "PM is rebuilding the search index right now, so {what}. Open the Documents tab to watch it, \
             then try again once it's finished."
        ),
        other => other.busy_message().into(),
    }
}

/// What pressing Rebuild says while something else has the index.
fn rebuild_turned_away(holder: IndexHolder) -> String {
    match holder {
        IndexHolder::Rebuild => {
            "A rebuild is already running. It keeps going in the background — open the Documents tab \
             to watch it."
                .into()
        }
        other => other.busy_message().into(),
    }
}

/// Ingest files/folders: convert → chunk → embed → index. Progress streams over
/// `on_event`. The whole pipeline is blocking, so it runs on a blocking thread.
///
/// `paths` are raw filesystem paths, so this is effectively an arbitrary-file-read
/// primitive — deliberately trusted: the only caller is PM's own webview, and the
/// paths come from the user's drag-drop / file-dialog (the same reach the dialog
/// already grants). It is not exposed to any external/untrusted caller.
#[tauri::command]
pub async fn ingest_paths(
    app: AppHandle,
    paths: Vec<String>,
    copy_photos_to_vault: Option<bool>,
    on_event: Channel<IngestEvent>,
) -> Result<()> {
    refuse_if_rebuilding(&app, "it can't take new documents").await?;
    // L-5: `paths` arrives straight from the webview — the file picker AND the OS drag-drop both
    // funnel here — so validate every entry server-side before we read a byte. A path that is
    // relative, malformed, or doesn't exist is rejected fail-closed (a compromised webview can't
    // point ingest at a fabricated location). The originals are then walked unchanged so stored
    // source paths keep their on-disk form.
    for p in &paths {
        pathguard::sanitize_source(p)?;
    }
    let opts = ingest::IngestOpts {
        copy_photos_to_vault: copy_photos_to_vault.unwrap_or(false),
    };
    spawn_blocking_result("ingest", move || ingest::run(&app, paths, opts, on_event)).await
}

/// Drop the index and rebuild it from the Markdown vault (spec §3 acceptance), then upgrade every
/// reachable index-only item (Drive / OneDrive / local folder) from the ~500-char summary the rebuild
/// restored to a FULL-body index — so connected files end up chunked from their whole contents, not a
/// preview. The upgrade is best-effort and one item at a time: an unreachable source is left on its
/// summary and healed by the next connector Sync (its `summary_indexed` flag forces a re-embed).
///
/// Progress is broadcast on the global `ingest://progress` event rather than a per-call `Channel`,
/// so it reaches whatever view is mounted — including one that mounts long after the rebuild began.
/// Read `rebuild_status` on mount for what was missed.
#[tauri::command]
pub async fn rebuild_index(app: AppHandle) -> Result<()> {
    let sink = ingest::ProgressSink::new(app.clone());
    // A user-started Rebuild always mints a FRESH pass id, so nothing is skipped: "my index looks wrong,
    // rebuild it" must redo every document, not notice they all carry a stamp and do nothing. Only a
    // RESUME reuses a stored id (see `resume_rebuild`) — that is the whole distinction.
    rebuild_core(app, sink, ingest::new_pass_id(), Some(crate::INDEX_WAIT)).await
}

/// What `REBUILD_PENDING_KEY` holds while a rebuild is in flight: the run's pass id, plus the retrieval
/// config that run is building under (#371).
///
/// Both halves are needed to decide whether a stored pass may be RESUMED. The pass id says which run's
/// stamps to trust; the config says whether this build would still produce the same chunks as that run
/// did. A marker whose config no longer matches must not be resumed — its committed documents carry
/// chunks today's build would not produce, and skipping them would silently bank them forever.
#[derive(Serialize, Deserialize)]
struct RebuildMarker {
    pass: String,
    config: RetrievalConfig,
}

impl RebuildMarker {
    fn encode(pass: &str, config: &RetrievalConfig) -> Result<String> {
        serde_json::to_string(&RebuildMarker {
            pass: pass.to_string(),
            config: config.clone(),
        })
        .map_err(|e| Error::Other(format!("encode rebuild marker: {e}")))
    }

    /// The pass id this marker's run may be resumed under, given what THIS build would produce — or
    /// `None` when the interrupted pass can't be continued and the caller must mint a fresh one.
    ///
    /// `None` covers both the pre-v3.19 marker (a bare `"1"`, which parses as neither a pass nor a
    /// config) and a marker written by a build whose retrieval config differs from this one. Either way
    /// the honest answer is the same: don't trust those stamps, rebuild everything.
    fn resumable_pass(marker: &str, current: &RetrievalConfig) -> Option<String> {
        let parsed: RebuildMarker = serde_json::from_str(marker).ok()?;
        (&parsed.config == current).then_some(parsed.pass)
    }
}

/// The rebuild itself, over whatever progress sink the caller supplies — a user-started rebuild
/// (channel + global) or one resumed on launch (global only). Owns the single-flight guard, the
/// shared snapshot's lifecycle, and the crash-resume marker, so every entry point gets them.
///
/// `patience` is how long it waits for something that only has the index for a moment
/// ([`crate::IndexHolder::is_passing`]): a little for a press of Rebuild, which gets an answer either way,
/// and as long as it takes (`None`) for one resumed at launch, which has nobody to tell.
async fn rebuild_core(
    app: AppHandle,
    sink: ingest::ProgressSink,
    pass: String,
    patience: Option<std::time::Duration>,
) -> Result<()> {
    // Single-flight. Two rebuilds at once would fight over the same rows and, on the width-change arm,
    // one's `DELETE FROM documents` would still eat the other's in-progress work — reachable before this
    // guard by switching tabs (which resets the UI's own component-local guard) and clicking Rebuild
    // again. It is also the flag every other indexing writer now defers to (see `rebuild_running`).
    // Refuse loudly rather than silently no-op: the user pressed a button and deserves an answer.
    // `state` is bound first so it outlives the guard borrowed out of it (locals drop in reverse).
    let state = app.state::<AppState>();
    let _claim = state
        .claim_index_soon(IndexHolder::Rebuild, patience)
        .await
        .map_err(|holder| Error::Other(rebuild_turned_away(holder)))?;
    // The store this rebuild works on, for the mods' resync notice when it settles.
    let store_epoch = state.store_epoch();

    // PRECONDITION, not housekeeping: repair any chat vault file the pre-3.81.2 organisation-write
    // bug stripped of its identity, BEFORE this pass reads a single file.
    //
    // A stripped chat is recoverable right up until a Rebuild, and destroyed by one: with
    // `source_type: chat` gone the walk stops matching `is_chat_vault_file`, re-ingests the
    // conversation as an ordinary document, NULLs every turn pointer and indexes PM's own answers as
    // source material. Healing on vault open alone would leave a real window — update, click Rebuild,
    // lose the chats — so the dangerous path heals first rather than racing the open-time pass. It is
    // idempotent and writes nothing on a healthy store, so this costs one front-matter read per chat.
    //
    // Inside the single-flight guard and before the resume marker, so it cannot interleave with
    // another rebuild or be skipped by a resumed one.
    state.reconcile_chat_identity();

    // Count reachable index-only items up front so the progress bar's total spans BOTH phases (the
    // vault rebuild AND the full-body re-index). The count is stable because a local rebuild never
    // changes a source's reachability.
    let extra_total = {
        let conn = state.conn()?;
        conn.query_row(
            "SELECT count(*) FROM documents WHERE source_type = 'index_only' AND source_state = 'ok'",
            [],
            |r| r.get::<_, i64>(0),
        )? as usize
    };

    if let Ok(mut snap) = state.ingest_job.lock() {
        *snap = crate::IngestJobState {
            running: true,
            started_at_ms: Some(crate::epoch_ms()),
            ..Default::default()
        };
    }

    // The resume marker carries this run's PASS ID **and the retrieval config it is building under**, so
    // a relaunch doesn't merely know "a rebuild was unfinished" — it knows WHICH one, and whether this
    // build would still produce the same chunks (#371).
    //
    // The config half is load-bearing, not bookkeeping. The marker is durable, so a rebuild interrupted
    // at 50% can be resumed by a DIFFERENT BUILD — close PM mid-rebuild, the updater installs a version
    // with a new `SPLITTER_VERSION`, and the resume fires on next launch. Skipping on pass id alone would
    // then bank the half of the vault the old build chunked, finish the rest with the new splitter, and
    // stamp the vault as fully current — a permanently mixed-config index with the "Rebuild recommended"
    // prompt cleared, so nothing would ever tell the user. See `resume_rebuild` for the other half.
    //
    // `ingest::rebuild` writes it, not this function: only it knows when the mutating phase actually
    // begins, and it must land after the model warmup proves the embedder works. A warmup failure
    // destroys nothing, so it must not leave a marker behind that makes every future launch retry a
    // rebuild that fails identically — which is what writing it here unconditionally did.
    let marker_app = app.clone();
    let marker_pass = pass.clone();
    let on_pass_start = move || -> Result<()> {
        let state = marker_app.state::<AppState>();
        let conn = state.conn()?;
        let config = RetrievalConfig::current_for(&db::selected_embedder(&conn)?);
        db::set_setting(
            &conn,
            REBUILD_PENDING_KEY,
            &RebuildMarker::encode(&marker_pass, &config)?,
        )
    };

    let result = rebuild_passes(&app, &sink, extra_total, &pass, on_pass_start).await;

    // A rebuild re-creates documents (new ids after a wipe, in-place rewrites otherwise): every live
    // mod frame is told once, whether it succeeded or stopped part way (the wipe has run either
    // way), that it missed events and should list again.
    {
        let app = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            crate::mods::api::events::documents_resync(&app, store_epoch)
        })
        .await;
    }

    // Clear `running` on every path, success or failure, so a failed rebuild can't wedge the UI
    // showing a phantom in-flight job for the rest of the session. The marker only clears on
    // success: a failure leaves the pass unfinished, which is exactly what resume is for.
    {
        if let Ok(mut snap) = state.ingest_job.lock() {
            snap.running = false;
            snap.started_at_ms = None;
        }
        if result.is_ok() {
            if let Ok(conn) = state.conn() {
                let _ = db::set_setting(&conn, REBUILD_PENDING_KEY, "");
            }
        }
    }

    let (ingested, skipped, failed, unreadable) = result?;
    sink.send(IngestEvent::Finished {
        ingested,
        skipped,
        failed,
        // A real number from the vault walk, not a placeholder. The walk's partial-picture signal
        // already withholds the straggler sweep (`may_reap`), but that is invisible: without this the
        // rebuild reported a clean run over a vault it had only half enumerated.
        unreadable,
    });
    Ok(())
}

/// Both rebuild phases: rebuild from the vault, then upgrade index-only items to a full body. Split out
/// so `rebuild_core` can bracket it with the guard/snapshot/marker teardown on every exit path, including
/// the error ones.
async fn rebuild_passes<F>(
    app: &AppHandle,
    sink: &ingest::ProgressSink,
    extra_total: usize,
    pass: &str,
    on_pass_start: F,
) -> Result<(usize, usize, usize, usize)>
where
    F: Fn() -> Result<()> + Send + 'static,
{
    // `spawn_blocking` needs 'static, so the blocking phase gets its own clone of the sink — as the
    // pre-sink code did with the bare Channel. Both clones address the same snapshot and emit the
    // same global event, so progress is continuous across the phase boundary.
    let app2 = app.clone();
    let sink2 = sink.clone();
    let pass2 = pass.to_string();
    // `unreadable` comes only from phase 1: phase 2 works from the encrypted manifest, not a walk of
    // the filesystem, so it has no entries it could fail to enumerate.
    let (ingested, skipped, failed, unreadable) = spawn_blocking_result("rebuild", move || {
        // Before, because the files are about to be read as the truth. After, because the sweep at the
        // end may have found the middle one of three versions gone.
        super::organise::carry_owed_versions(&app2.state::<AppState>());
        let rebuilt = ingest::rebuild(&app2, &sink2, extra_total, &pass2, &on_pass_start);
        super::organise::carry_owed_versions(&app2.state::<AppState>());
        rebuilt
    })
    .await?;
    let (upgraded, up_skipped, up_failed) =
        upgrade_index_only_to_full_body(app, sink, pass).await?;
    let failed_total = failed + up_failed;

    // Stamp the vault ONLY once BOTH phases have finished with nothing failed — that, and only that, means
    // the stored index really does reflect the current retrieval config end to end. The stamp clears the
    // "Rebuild recommended" prompt, so it is the user's ONLY signal that a rebuild is owed: writing it
    // after a pass that left documents on their old chunks (a vault file that wouldn't read, a connector
    // item phase 2 couldn't re-fetch) would retire that signal while the reason for it still stands, and
    // nothing would ever raise it again. Withholding it keeps the prompt up, and the next Rebuild heals
    // them. It lives here, not in `ingest::rebuild`, because only this layer has seen both phases.
    //
    // Skips don't block it: a skipped document was built by this same pass under this same config, which
    // `resume_rebuild` verifies against the marker before it agrees to reuse a pass id at all.
    if failed_total == 0 {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let config = RetrievalConfig::current_for(&db::selected_embedder(&conn)?);
        db::set_retrieval_stamp(&conn, &config)?;
    }
    Ok((
        ingested + upgraded,
        skipped + up_skipped,
        failed_total,
        unreadable,
    ))
}

/// Upgrade every reachable index-only item to a full-body index: re-fetch its live body and re-embed (via
/// [`reindex_index_only_core`], which preserves the item's classification), one at a time with per-item
/// progress. Their bodies are remote and never held locally, so this network pass is the ONLY thing that
/// can re-chunk them under a changed splitter/embedder — which is why it runs on every rebuild, not just
/// the ones that restored a summary. Best-effort: a per-item failure is reported and counted, never fatal.
/// Returns `(upgraded, skipped, failed)`.
///
/// **What a failure leaves behind, honestly.** An item PM can't re-fetch (offline source, expired auth, a
/// file only in the cloud whose folder may not download: [`refuse_if_left_in_cloud`]) is
/// left exactly as it was — which since #371 means it keeps its existing full-body chunks rather than being
/// knocked down to its ~500-char summary first. That is strictly better to search, but it does mean the
/// next connector Sync will NOT heal it the way it used to: `summary_indexed` only fires for a row that
/// really is summary-derived, and this row isn't. So if the failure happened during a splitter/embedder
/// change, that item keeps chunks cut by the old config until another Rebuild reaches it. The signal that
/// one is owed is the retrieval stamp, which `ingest::rebuild` withholds whenever a pass had failures.
///
/// Resumable since #371, on the same pass stamp as the vault loop: an item this pass already upgraded is
/// skipped, so a rebuild interrupted at 95% doesn't re-download every connected file on the next launch —
/// the single most expensive thing an interrupted rebuild used to repeat.
async fn upgrade_index_only_to_full_body(
    app: &AppHandle,
    on_event: &ingest::ProgressSink,
    pass: &str,
) -> Result<(usize, usize, usize)> {
    let items: Vec<(i64, String, Option<String>)> = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, title, rebuild_pass FROM documents \
             WHERE source_type = 'index_only' AND source_state = 'ok' ORDER BY id",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    let (mut upgraded, mut skipped, mut failed) = (0usize, 0usize, 0usize);
    for (doc_id, title, item_pass) in items {
        // `Started` first even when we're about to skip — the views amend the row `Started` opened, so a
        // bare `Skipped` renders as a nameless entry.
        on_event.send(IngestEvent::Started {
            path: format!("idx://{doc_id}"),
            name: title,
        });
        if ingest::plan_rebuild_one(item_pass.as_deref(), pass) == ingest::RebuildPlan::AlreadyDone
        {
            skipped += 1;
            on_event.send(IngestEvent::Skipped {
                path: format!("idx://{doc_id}"),
                reason: "already rebuilt by the run that was interrupted".into(),
            });
            continue;
        }
        let read = match refuse_if_left_in_cloud(app, doc_id).await {
            Ok(()) => reindex_index_only_core(app, doc_id).await,
            Err(e) => Err(e),
        };
        let outcome = match read {
            Ok(_) => {
                let state = app.state::<AppState>();
                // Claim it for this pass in the same breath as loading it back. A transient failure here
                // is this ITEM's failure, not the whole pass's — a bare `?` would abort the upgrade of
                // every remaining item over one momentary DB lock.
                state.conn().and_then(|conn| {
                    ingest::stamp_rebuild_pass(&conn, doc_id, pass)?;
                    ingest::load_document(&conn, doc_id)
                })
            }
            Err(e) => Err(e),
        };
        match outcome {
            Ok(document) => {
                upgraded += 1;
                on_event.send(IngestEvent::Done {
                    document,
                    warning: None,
                });
            }
            Err(e) => {
                // Leave it as it is (the next Sync heals it) and report — never fatal.
                failed += 1;
                on_event.send(IngestEvent::Failed {
                    path: format!("idx://{doc_id}"),
                    error: e.to_string(),
                });
            }
        }
    }
    Ok((upgraded, skipped, failed))
}

/// Dev-only: drive the index-only substrate (board card 3) through its reducer, without a real
/// connector. `kind` is `add` (ingest a pasted body as a new index-only item), `update` (re-embed
/// from a new body), `delete` (→ soft source-missing), `rename` (update the external ref), or
/// `source_failure` (→ unreachable for every item of the source). The real "add a source" + change
/// detection ship with the connector cards; this routes a hand-made event through `react` +
/// `apply_actions`, so the whole observe-and-react path — Add included — is exercised. Debug only.
#[cfg(debug_assertions)]
#[tauri::command]
pub async fn dev_apply_change_event(
    app: AppHandle,
    kind: String,
    source_id: String,
    title: Option<String>,
    body: Option<String>,
    external_ref: Option<String>,
) -> Result<()> {
    spawn_blocking_result("dev change", move || -> Result<()> {
        let state = app.state::<AppState>();
        state.sidecar.ensure_installed()?;
        let gateway = {
            let conn = state.conn()?;
            state.gateway_for_write(&conn)?
        };

        // The item's current persisted state (for the reducer). `None` if the source id is unknown.
        let current: Option<(String, Option<String>, Option<String>, String)> = {
            let conn = state.conn()?;
            match conn.query_row(
                "SELECT title, source_modified_at, source_content_hash, source_state \
                 FROM documents WHERE source_id = ?1 AND source_type = 'index_only'",
                params![source_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            ) {
                Ok(row) => Some(row),
                Err(rusqlite::Error::QueryReturnedNoRows) => None,
                Err(e) => return Err(e.into()),
            }
        };
        let now = {
            let conn = state.conn()?;
            ingest::iso_now(&conn)?
        };
        // The title for a fetched body: an explicit one (add), else the stored one (update).
        let item_title = title
            .clone()
            .or_else(|| current.as_ref().map(|c| c.0.clone()))
            .unwrap_or_else(|| source_id.clone());

        let (event, fetched) = match kind.as_str() {
            "add" => {
                let body = body.unwrap_or_default();
                let new_hash = ingest::hex_digest(body.as_bytes());
                (
                    index_only::ChangeEvent::Add {
                        source_id: source_id.clone(),
                        modified_at: Some(now.clone()),
                    },
                    Some(index_only::PointerInput {
                        source_id: source_id.clone(),
                        title: item_title,
                        external_ref,
                        source_modified_at: Some(now.clone()),
                        source_content_hash: Some(new_hash),
                        body,
                        read_by: None,
                        // Dev affordance (pasted body) — no source folder to tag with, and no
                        // provider to ask about author/created/size either.
                        source_parent_folder_id: None,
                        source_parent_folder_name: None,
                        source_folder_path: None,
                        source_author: None,
                        source_last_modified_by: None,
                        source_created_at: None,
                        source_size_bytes: None,
                    }),
                )
            }
            "update" => {
                let body = body.unwrap_or_default();
                // Stand in for the source's reported content hash with a digest of the new body
                // (deterministic, so re-firing the same body is a no-op — the debounce/hash guard).
                let new_hash = ingest::hex_digest(body.as_bytes());
                (
                    index_only::ChangeEvent::Update {
                        source_id: source_id.clone(),
                        modified_at: Some(now.clone()),
                        new_content_hash: Some(new_hash.clone()),
                    },
                    Some(index_only::PointerInput {
                        source_id: source_id.clone(),
                        title: item_title,
                        external_ref: None,
                        source_modified_at: Some(now.clone()),
                        source_content_hash: Some(new_hash),
                        body,
                        read_by: None,
                        // Dev affordance (pasted body) — no source folder to tag with, and no
                        // provider to ask about author/created/size either.
                        source_parent_folder_id: None,
                        source_parent_folder_name: None,
                        source_folder_path: None,
                        source_author: None,
                        source_last_modified_by: None,
                        source_created_at: None,
                        source_size_bytes: None,
                    }),
                )
            }
            "delete" => (
                index_only::ChangeEvent::Delete {
                    source_id: source_id.clone(),
                },
                None,
            ),
            "rename" => (
                index_only::ChangeEvent::Rename {
                    source_id: source_id.clone(),
                    new_external_ref: external_ref,
                },
                None,
            ),
            "source_failure" => (
                index_only::ChangeEvent::SourceFailure {
                    source: source_id.clone(),
                },
                None,
            ),
            other => return Err(Error::Other(format!("unknown dev event kind: {other}"))),
        };

        let item_state = current.map(|(_, smod, shash, sstate)| index_only::ItemState {
            source_id: source_id.clone(),
            source_modified_at: smod,
            source_content_hash: shash,
            source_state: index_only::SourceState::from_db(&sstate),
            // The dev harness always pastes a full body (never a summary restore), so this item is
            // never summary-derived.
            summary_indexed: false,
        });
        let actions = index_only::react(event, item_state.as_ref());
        // A single dev event: apply, then flush its manifest change immediately (no batch loop here).
        let applied = index_only::apply_actions(&state, &gateway, &actions, fetched.as_ref())?;
        // This harness doesn't go through `apply_connector_actions`, which announces arrivals; a
        // document it creates is no less a new document to the mods that may read documents.
        for document in &applied.landed {
            crate::mods::api::events::note_landed(&[document.id]);
        }
        if applied.dirtied {
            // The guard first, then the vault's file under it, as `open_session` takes them.
            let conn = state.conn()?;
            let (vault_root, manifest_cipher) = state.manifest_io()?;
            index_only::write_synced(&conn, &vault_root, &manifest_cipher)?;
        }
        Ok(())
    })
    .await
}

/// What a pinboard note became after ingest — enough for the board to show "in review" / "filed
/// to X" without a second query. `source_id` is `note:<widget_id>`; the document is a full vault
/// Markdown file that lives on its own (nothing reconciles a `note:` source), so it survives the
/// note being deleted.
#[derive(Serialize)]
pub struct NoteIngest {
    pub source_id: String,
    pub document_id: i64,
    pub reviewed: bool,
    pub project: String,
}

/// The title for a note-derived document: its first non-blank line, trimmed and capped by
/// characters (never splitting a codepoint), else a friendly fallback. Pure — see tests.
pub(crate) fn derive_title(body: &str) -> String {
    const MAX: usize = 80;
    let line = body
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    if line.is_empty() {
        return "Untitled note".into();
    }
    let mut out: String = line.chars().take(MAX).collect();
    if line.chars().count() > MAX {
        out.push('…');
    }
    out
}

/// Ingest a pinboard note's text as a REAL vault Markdown document (the note is already Markdown),
/// so it flows through the review → proposal → project-importance pipeline and then shows in
/// Documents / Focus / the briefing like any document. Keyed on the note's widget id
/// (`note:<widget_id>`), so it's idempotent: an unchanged re-ingest is a no-op, and an edited note
/// re-embeds in place, KEEPING whatever project / tags / importance it was filed under. The document
/// is standalone — no reconcile watches a `note:` source, and its full body lives in the vault — so
/// deleting the note never removes it, and it's fully readable/searchable offline (not a 500-char
/// summary). See [`ingest::ingest_note_document`], which also promotes any note ingested under the
/// earlier index-only path (v2.89.0-alpha #214) in place.
#[tauri::command]
pub async fn ingest_note(
    app: AppHandle,
    widget_id: String,
    title: String,
    text: String,
) -> Result<NoteIngest> {
    spawn_blocking_result("ingest note", move || -> Result<NoteIngest> {
        // An empty body is refused by `notes::save`, with the same words.
        let body = text.trim();
        // Prefer the note's own (editable) title; fall back to the first non-blank line of the body
        // for untitled notes, preserving the previous behaviour.
        let title = {
            let t = title.trim();
            if t.is_empty() {
                derive_title(body)
            } else {
                t.to_string()
            }
        };

        let state = app.state::<AppState>();
        let namespace = notes::Namespace::Legacy;
        let document = notes::save(&state, &namespace, &widget_id, &title, body)?;

        Ok(NoteIngest {
            source_id: namespace.source_id(&widget_id),
            document_id: document.id,
            reviewed: document.reviewed,
            project: document.project,
        })
    })
    .await
}

// --- the document editor (#1135) ---
//
// Thin over `ingest::edit`, which owns the rules. What lives here is what needs the app: the arrival
// event, and the duplicate check.

/// Whether a document can be edited in place, only saved as a new one, or neither, and why.
#[tauri::command]
pub async fn document_edit_policy(app: AppHandle, doc_id: i64) -> Result<EditPolicy> {
    spawn_blocking_result("document policy", move || {
        ingest::edit::document_edit_policy(&app.state::<AppState>(), doc_id)
    })
    .await
}

/// What the editor opens with: the text, the hash a save sends back, the policy and the title.
#[tauri::command]
pub async fn document_edit_text(app: AppHandle, doc_id: i64) -> Result<DocumentEdit> {
    spawn_blocking_result("document text", move || {
        ingest::edit::document_edit_text(&app.state::<AppState>(), doc_id)
    })
    .await
}

/// Save the editor's text over the document's own vault file. `base_hash` is the one the text was
/// opened with (or the last save answered with); `title` a new title for it, if it is given one.
#[tauri::command]
pub async fn save_document_text(
    app: AppHandle,
    doc_id: i64,
    base_hash: String,
    text: String,
    title: Option<String>,
) -> Result<DocumentWrite> {
    spawn_blocking_result("document save", move || {
        let done = ingest::edit::save_document_text(
            &app.state::<AppState>(),
            doc_id,
            &base_hash,
            &text,
            title.as_deref(),
        )?;
        if let DocumentWrite::Saved { changed: true, .. } = &done {
            // What the last check said about this document it said about the old text.
            crate::duplicates::forget_document(&app, doc_id);
            check_for_duplicates(&app, doc_id);
            super::linked_documents::written(&app, doc_id);
        }
        Ok(done)
    })
    .await
}

/// New document, and Save as when `copy_of` is the document the text was opened from. An empty
/// `project` leaves it Unsorted, for Review to propose a filing.
#[tauri::command]
pub async fn create_document(
    app: AppHandle,
    title: String,
    project: String,
    text: String,
    copy_of: Option<i64>,
) -> Result<DocumentWrite> {
    spawn_blocking_result("new document", move || {
        let done = ingest::edit::create_document(
            &app.state::<AppState>(),
            &title,
            &project,
            &text,
            copy_of,
        )?;
        if let DocumentWrite::Saved { document, .. } = &done {
            // As an import announces what it landed: the Documents list and the review queue insert it.
            if !document.reviewed {
                let _ = app.emit(ingest::DOCUMENT_LANDED, document);
            }
            check_for_duplicates(&app, document.id);
        }
        Ok(done)
    })
    .await
}

/// Have the background duplicate check look at one document, as it does at the end of an import. Call it
/// with no DB guard held.
fn check_for_duplicates(app: &AppHandle, doc_id: i64) {
    crate::duplicates::note_arrival(&app.state::<AppState>(), doc_id);
    crate::duplicates::sweep_arrivals(app);
}

#[tauri::command]
pub fn list_documents(state: State<'_, AppState>) -> Result<Vec<Document>> {
    let conn = state.conn()?;
    ingest::list_documents(&conn)
}

/// Fetch a single document by id — the reader's "open by citation id" path uses this instead of
/// refetching the entire document list to resolve one id (F-48), which scales with connector estates.
#[tauri::command]
pub fn get_document(state: State<'_, AppState>, id: i64) -> Result<Document> {
    let conn = state.conn()?;
    ingest::load_document(&conn, id)
}

// --- retrieval-relevance feedback (Stage-4 card 10) ---
//
// Capture only. Nothing reads these signals yet; they accrue so a learned reranker has a corpus to
// train on when that work lands. See `retrieval_feedback` for why `corrections` can't serve.

/// Rate a grounded answer (`"up"` / `"down"`), or clear the rating with `None`.
///
/// Silently no-ops on an answer that retrieved nothing — there is no relevance judgement to record
/// against an empty grounding, and failing the click would be a worse answer to a harmless action.
#[tauri::command]
pub fn rate_answer(
    state: State<'_, AppState>,
    message_id: i64,
    rating: Option<String>,
) -> Result<()> {
    let parsed = rating
        .as_deref()
        .map(retrieval_feedback::Rating::parse)
        .transpose()?;
    let conn = state.conn()?;
    retrieval_feedback::set_rating(&conn, message_id, parsed)?;
    Ok(())
}

/// Log that the user opened one of the sources an answer cited — an implicit relevance signal.
#[tauri::command]
pub fn record_citation_click(
    state: State<'_, AppState>,
    message_id: i64,
    document_id: i64,
) -> Result<()> {
    let conn = state.conn()?;
    retrieval_feedback::record_citation_click(&conn, message_id, document_id)?;
    Ok(())
}

/// The feedback already recorded for an answer, so its controls render in the right state.
#[tauri::command]
pub fn answer_feedback(
    state: State<'_, AppState>,
    message_id: i64,
) -> Result<retrieval_feedback::AnswerFeedback> {
    let conn = state.conn()?;
    retrieval_feedback::feedback_for(&conn, message_id)
}

/// The currently-running rebuild snapshot (empty / `running:false` when idle), so the Documents tab
/// and the Settings rebuild modal can resume showing progress after the user leaves and returns —
/// the ingest sibling of [`drive_sync_status`]. Also carries the last finished run's counts, so a
/// user who returns after it completed still sees the result.
#[tauri::command]
pub fn rebuild_status(state: State<'_, AppState>) -> Result<crate::IngestJobState> {
    state
        .ingest_job
        .lock()
        .map(|s| s.clone())
        .map_err(|_| Error::Other("rebuild state poisoned".into()))
}

/// Acknowledge the last finished rebuild's counts, so the "Done — N ingested" line stops coming
/// back.
///
/// That line is a REPLAY: `rebuild_status` serves `last_report` on every mount, and the only thing
/// that ever cleared it was the START of the next rebuild (:344-350). So it outlived every tab
/// switch and only a relaunch — which builds a fresh `IngestJobState` — made it go. A user who had
/// read the result was told it again every time they came back to Documents.
///
/// Deliberately leaves `recent` alone. Clearing the rows here too would be the tidier-looking
/// "clear the finished card as a unit", and it would defeat the neighbouring fix: the common case
/// is watching a rebuild end while the view is mounted, so the rows would be dropped the instant
/// the run finished and "show me every file this pass built" would yield nothing. The banner is
/// what was unwanted; the list is what was asked for. `clear_rebuild_activity` drops both, on an
/// explicit act.
///
/// No-ops while a rebuild is running: `RebuildProgress` is a second live listener on the same
/// snapshot, so a stray acknowledge must never touch an in-flight run.
#[tauri::command]
pub fn ack_rebuild_report(state: State<'_, AppState>) -> Result<()> {
    if let Ok(mut snap) = state.ingest_job.lock() {
        ack_report(&mut snap);
    }
    Ok(())
}

/// The acknowledge rule itself, lifted out of the lock so it can be tested without an app handle.
///
/// It is one line and it carries two promises a user will notice: the Done line is shown exactly
/// once and never again, and acknowledging it does not take the per-file rows with it.
pub(crate) fn ack_report(snap: &mut crate::IngestJobState) {
    if !snap.running {
        snap.last_report = None;
    }
}

/// Drop the whole finished-rebuild card — the counts AND the per-file rows.
///
/// Two callers, both of which mean "the previous rebuild's Activity is no longer what this tab is
/// about": the explicit dismiss on the Done line, and the start of an IMPORT. The import case
/// matters more than it looks: drag-and-drop and Add files report through a per-call `Channel`, not
/// through `ProgressSink`, so they never write `recent` at all. Without this the next mount would
/// restore the last REBUILD's rows and present them as that import's Activity.
///
/// No-ops while a rebuild is running, for the same reason as `ack_rebuild_report`.
#[tauri::command]
pub fn clear_rebuild_activity(state: State<'_, AppState>) -> Result<()> {
    if let Ok(mut snap) = state.ingest_job.lock() {
        if !snap.running {
            snap.last_report = None;
            snap.recent.clear();
            snap.recent_truncated = false;
        }
    }
    Ok(())
}

/// Resume a rebuild a previous app session started but didn't finish (the app was closed/crashed
/// mid-rebuild). Called once on launch. Returns whether a resume was kicked off.
///
/// Genuinely **continues** the interrupted pass since #371: the marker holds that pass's id, and every
/// document it managed to commit carries the same id (`documents.rebuild_pass`), so the resumed run
/// recognises them, skips them, and does only the work that was left — the guarantee the connectors' sync
/// already gave. A rebuild closed at 95% no longer re-embeds the whole vault, and no longer re-downloads
/// every connected file. No marker → nothing to resume.
///
/// **A pass is only continued if this build would still produce the same chunks.** The marker records the
/// retrieval config its run was building under, and a mismatch mints a fresh pass id instead — so the
/// resume degrades to a full rebuild rather than banking chunks the running build no longer agrees with.
/// This is the case where PM auto-updated between the interruption and the resume: without the check, a
/// new `SPLITTER_VERSION` would leave half the vault on the old boundaries and then stamp it all current.
/// A pre-v3.19 marker (a bare `"1"`) fails to parse and takes the same path — a full restart, exactly as
/// that version behaved.
#[tauri::command]
pub fn resume_rebuild(app: AppHandle) -> Result<bool> {
    let marker: Option<String> = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        db::get_setting(&conn, REBUILD_PENDING_KEY)?
    };
    // Cleared markers are stored as "" rather than deleted, so treat empty as nothing-to-do.
    let Some(marker) = marker.filter(|m| !m.is_empty()) else {
        return Ok(false);
    };
    // Resume the interrupted pass, or mint a fresh one when its work can no longer be trusted. Note the
    // vault's STORED stamp can't answer this: during an interrupted pass it still holds the PRE-rebuild
    // config (the stamp is only written when a run finishes), so the marker has to carry it.
    let pass = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let current = RetrievalConfig::current_for(&db::selected_embedder(&conn)?);
        RebuildMarker::resumable_pass(&marker, &current).unwrap_or_else(ingest::new_pass_id)
    };
    // Don't stack on a rebuild already running this session.
    if resume_stands_down(app.state::<AppState>().index_holder()) {
        return Ok(false);
    }
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let sink = ingest::ProgressSink::new(app2.clone());
        // No limit to its patience: it is asked for once, at launch, when the Documents list is loading
        // too and has the index for its own check.
        if let Err(e) = rebuild_core(app2, sink, pass, None).await {
            eprintln!("rebuild: the interrupted rebuild wasn't resumed ({e})");
        }
    });
    Ok(true)
}

/// Whether an interrupted Rebuild is left for the next launch, by who has the index now. Only for a
/// Rebuild already running, or a vault being changed. What has it for a moment is waited for.
fn resume_stands_down(holder: Option<IndexHolder>) -> bool {
    holder.is_some_and(|holder| !holder.is_passing())
}

#[cfg(test)]
mod rebuild_marker_tests {
    use super::RebuildMarker;
    use crate::registry;
    use crate::retrieval_config::RetrievalConfig;

    fn current() -> RetrievalConfig {
        RetrievalConfig::current_for(&registry::active_embedder())
    }

    #[test]
    fn a_pass_resumes_only_under_the_config_it_was_built_with() {
        let cfg = current();
        let marker = RebuildMarker::encode("pass-a", &cfg).unwrap();

        // Same build, same config → continue the interrupted pass. This is the #371 win.
        assert_eq!(
            RebuildMarker::resumable_pass(&marker, &cfg),
            Some("pass-a".to_string())
        );

        // THE case this exists for: PM auto-updated between the interruption and the resume, and the new
        // build chunks differently. The pass's committed documents carry boundaries this build would not
        // produce, so its stamps must NOT be trusted — resume must decline and rebuild everything.
        // Any field feeding `current_for` would do; the splitter version is the one that actually moves
        // between releases.
        let mut newer = cfg.clone();
        newer.splitter_version += 1;
        assert_eq!(
            RebuildMarker::resumable_pass(&marker, &newer),
            None,
            "a pass built by a different splitter must never be resumed"
        );
    }

    #[test]
    fn a_pre_v3_19_marker_declines_to_resume_rather_than_matching_nothing() {
        // Before #371 the marker was the literal "1". It carries no pass and no config, so the only
        // honest answer is "don't trust any stamp" → a full rebuild, exactly as that version behaved.
        assert_eq!(RebuildMarker::resumable_pass("1", &current()), None);
        // Garbage must not panic its way through launch either.
        assert_eq!(RebuildMarker::resumable_pass("{not json", &current()), None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Rebuild, adding files and Sync now are turned away while anything has the index. Only a Rebuild is
    /// called one.
    #[test]
    fn what_is_turned_away_says_who_has_the_index() {
        use IndexHolder::*;
        let what = "it can't take new documents";
        assert!(rebuild_turned_away(Rebuild).contains("already running"));
        assert!(index_taken(Rebuild, what).contains("rebuilding the search index"));
        let saving = "PM is saving a document. Try again in a moment.";
        assert_eq!(rebuild_turned_away(Saving), saving);
        assert_eq!(index_taken(Saving, what), saving);
        for holder in [
            VaultChange,
            VaultChangeFailed,
            VaultCheck,
            ConnectorReset,
            Disconnect,
        ] {
            for said in [rebuild_turned_away(holder), index_taken(holder, what)] {
                assert!(!said.to_lowercase().contains("rebuild"), "{said}");
                assert!(said.contains("again"), "{said}");
            }
        }
    }

    fn a_state() -> (tempfile::TempDir, std::sync::Arc<AppState>) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        (dir, std::sync::Arc::new(state))
    }

    /// Has the index until `letting_go` is over, on the same thread as whoever waits for it: a waiter
    /// that blocked its worker would never see it go.
    async fn hold(
        state: &AppState,
        holder: IndexHolder,
        letting_go: std::time::Duration,
        taken: tokio::sync::oneshot::Sender<()>,
    ) {
        let _claim = state.claim_index(holder).unwrap();
        taken.send(()).unwrap();
        tokio::time::sleep(letting_go).await;
    }

    /// The Documents list looks at the vault each time it loads, and a save takes a moment. Rebuild and
    /// the buttons beside it wait for either, without holding up the worker they run on.
    #[tokio::test]
    async fn a_button_waits_for_what_only_has_the_index_for_a_moment() {
        let short = std::time::Duration::from_millis(200);
        let (_dir, state) = a_state();
        for holder in [IndexHolder::VaultCheck, IndexHolder::Saving] {
            let (taken, is_taken) = tokio::sync::oneshot::channel();
            let press = async {
                is_taken.await.unwrap();
                state.index_free_soon().await
            };
            let (_, free) = tokio::join!(hold(&state, holder, short, taken), press);
            assert_eq!(free, Ok(()), "adding files, {holder:?}");

            let (taken, is_taken) = tokio::sync::oneshot::channel();
            let press = async {
                is_taken.await.unwrap();
                let wait = Some(crate::INDEX_WAIT);
                state
                    .claim_index_soon(IndexHolder::Rebuild, wait)
                    .await
                    .map(drop)
            };
            let (_, claimed) = tokio::join!(hold(&state, holder, short, taken), press);
            assert_eq!(claimed, Ok(()), "Rebuild, {holder:?}");
        }
        // What takes long is not waited for: the person is told at once.
        for holder in [IndexHolder::Rebuild, IndexHolder::VaultChange] {
            let _held = state.claim_index(holder).unwrap();
            let asked = std::time::Instant::now();
            assert_eq!(state.index_free_soon().await, Err(holder));
            let wait = Some(crate::INDEX_WAIT);
            let refused = state.claim_index_soon(IndexHolder::Rebuild, wait).await;
            assert_eq!(refused.map(drop), Err(holder));
            assert!(asked.elapsed() < crate::INDEX_WAIT / 2);
        }
    }

    /// At launch the Documents list loads while the interrupted Rebuild is looked for. That is no reason
    /// to leave it for another day, however long the check of a big vault takes.
    #[tokio::test]
    async fn an_interrupted_rebuild_outwaits_the_lists_check() {
        for holder in [
            IndexHolder::VaultCheck,
            IndexHolder::Saving,
            IndexHolder::ConnectorReset,
            IndexHolder::Disconnect,
        ] {
            assert!(!resume_stands_down(Some(holder)), "{holder:?}");
        }
        assert!(!resume_stands_down(None));
        for holder in [
            IndexHolder::Rebuild,
            IndexHolder::VaultChange,
            IndexHolder::VaultChangeFailed,
        ] {
            assert!(resume_stands_down(Some(holder)), "{holder:?}");
        }

        let (_dir, state) = a_state();
        let long = crate::INDEX_WAIT + std::time::Duration::from_millis(300);
        let (taken, is_taken) = tokio::sync::oneshot::channel();
        let resume = async {
            is_taken.await.unwrap();
            state
                .claim_index_soon(IndexHolder::Rebuild, None)
                .await
                .map(drop)
        };
        let check = hold(&state, IndexHolder::VaultCheck, long, taken);
        let (_, claimed) = tokio::join!(check, resume);
        assert_eq!(claimed, Ok(()));
        // And the resume is the one that asks this way (it takes the app's handle, so by its text).
        let source = include_str!("archivist.rs");
        let body = &source[source.find("pub fn resume_rebuild(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.contains("if resume_stands_down("));
        assert!(body.contains("rebuild_core(app2, sink, pass, None)"));
    }

    #[test]
    fn a_deleted_document_whose_move_is_not_carried_yet_stays_out_of_the_manifest() {
        // An adoption moved the document from `old` to `new` and its carry is still owed (the file
        // names it `old`) when the person deletes it. Stripping `new` alone found nothing; the carry
        // then renamed `old` onto the deleted id, a file-only entry the next Rebuild restored. The
        // strip carries first, under the guard, and names `old` as well (#1211).
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(
            dir.path(),
            "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        );
        let (root, cipher) = state.manifest_io().unwrap();
        let id = {
            let conn = state.conn().unwrap();
            conn.execute(
                "INSERT INTO documents(source_type, source_id, title, project, tags, vault_path, \
                     content_hash, stored_summary) \
                 VALUES ('index_only', 'local:k:old', 'T', 'Taxes', '[]', 'idx://local:k:old', \
                     'h', 's')",
                [],
            )
            .unwrap();
            let id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO document_locations(document_id, source_id, source_state) \
                 VALUES (?1, 'local:k:old', 'ok')",
                params![id],
            )
            .unwrap();
            index_only::write_synced(&conn, &root, &cipher).unwrap();
            assert!(index_only::rekey_document(&conn, "local:k:old", "local:k:new").unwrap());
            id
        };
        let left = {
            let conn = state.conn().unwrap();
            let tx = conn.unchecked_transaction().unwrap();
            let chains = index_only::RekeyChains::read(&tx).unwrap();
            let left = delete_rows(&tx, id, &chains).unwrap().unwrap();
            tx.commit().unwrap();
            left
        };
        assert_eq!(left.sources, vec!["local:k:old", "local:k:new"]);
        // The carry failed (a transient write fault, say) and the strip went through: the old id
        // goes with the new one, so the carry that comes later renames nothing onto the deleted id.
        index_only::forget_sources(&root, &cipher, &left.sources).unwrap();
        assert!(ids(&root, &cipher).is_empty());
        {
            let conn = state.conn().unwrap();
            index_only::write_synced(&conn, &root, &cipher).unwrap();
        }
        assert!(ids(&root, &cipher).is_empty(), "nothing comes back");
    }

    /// The manifest's ids, in order.
    fn ids(root: &std::path::Path, cipher: &index_only::ManifestCipher) -> Vec<String> {
        index_only::read_manifest(root, cipher)
            .unwrap()
            .map(|m| m.items.into_iter().map(|i| i.source_id).collect())
            .unwrap_or_default()
    }

    /// A document moved from `old` to `new`, the carry still owed (the file names it `old`), and the
    /// OS then gave a new file the id `old`, now a live document of its own filed in Garden. The moved
    /// one is deleted: the state, the manifest's place and what the delete leaves to tidy.
    fn delete_the_moved_one_whose_old_id_was_reused() -> (
        tempfile::TempDir,
        AppState,
        std::path::PathBuf,
        index_only::ManifestCipher,
        Leftover,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(
            dir.path(),
            "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        );
        let (root, cipher) = state.manifest_io().unwrap();
        let add = |conn: &rusqlite::Connection, sid: &str, project: &str| -> i64 {
            conn.execute(
                "INSERT INTO documents(source_type, source_id, title, project, tags, vault_path, \
                     content_hash, stored_summary) \
                 VALUES ('index_only', ?1, 'T', ?2, '[]', 'idx://' || ?1, 'h-' || ?2, 's')",
                params![sid, project],
            )
            .unwrap();
            let id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO document_locations(document_id, source_id, source_state) \
                 VALUES (?1, ?2, 'ok')",
                params![id, sid],
            )
            .unwrap();
            id
        };
        let moved = {
            let conn = state.conn().unwrap();
            let moved = add(&conn, "local:k:old", "Taxes");
            index_only::write_synced(&conn, &root, &cipher).unwrap();
            assert!(index_only::rekey_document(&conn, "local:k:old", "local:k:new").unwrap());
            add(&conn, "local:k:old", "Garden");
            moved
        };
        let left = {
            let conn = state.conn().unwrap();
            let tx = conn.unchecked_transaction().unwrap();
            let chains = index_only::RekeyChains::read(&tx).unwrap();
            let left = delete_rows(&tx, moved, &chains).unwrap().unwrap();
            tx.commit().unwrap();
            left
        };
        assert_eq!(
            left.sources,
            vec!["local:k:new"],
            "the reused id is not stripped unless the carry fails"
        );
        assert_eq!(left.held, vec!["local:k:old"]);
        (dir, state, root, cipher, left)
    }

    /// After the next write: the manifest holds only the live document, under `old`, in Garden.
    fn only_the_live_document_after_the_next_write(
        state: &AppState,
        root: &std::path::Path,
        cipher: &index_only::ManifestCipher,
    ) {
        {
            let conn = state.conn().unwrap();
            index_only::write_synced(&conn, root, cipher).unwrap();
        }
        let filed: Vec<(String, String)> = index_only::read_manifest(root, cipher)
            .unwrap()
            .unwrap()
            .items
            .into_iter()
            .map(|i| (i.source_id, i.project))
            .collect();
        assert_eq!(
            filed,
            vec![("local:k:old".to_string(), "Garden".to_string())],
            "nothing comes back, and the live document keeps its own filing"
        );
    }

    #[test]
    fn a_deleted_documents_owed_move_is_carried_before_the_strip_when_its_old_id_was_reused() {
        // Deleting the moved one: `old` is the live document's, so it is not stripped (D6); only
        // carrying first renames the file's stale `old` onto `new`, which the strip then removes.
        // Stripped without the carry, the next write renamed it onto the deleted id: a file-only
        // entry a Rebuild restores.
        let (_dir, state, root, cipher, left) = delete_the_moved_one_whose_old_id_was_reused();
        forget_in_manifest(&state, &left.sources, &left.held);
        assert_eq!(ids(&root, &cipher), vec!["local:k:old"]);
        only_the_live_document_after_the_next_write(&state, &root, &cipher);
    }

    #[test]
    fn a_deleted_documents_reused_old_id_is_stripped_too_when_its_move_was_not_carried() {
        // The same delete, but the carry fails (a transient write fault, say) and the strip goes
        // through: the file's `old` is still the deleted document's entry, so it goes as well. Left,
        // the next write renamed it onto the deleted id, `new`: a file-only entry a Rebuild restores
        // as the deleted document (D-A).
        let (_dir, state, root, cipher, left) = delete_the_moved_one_whose_old_id_was_reused();
        let stripped = ids_to_strip(&left.sources, &left.held, false);
        index_only::forget_sources(&root, &cipher, &stripped).unwrap();
        assert!(ids(&root, &cipher).is_empty());
        only_the_live_document_after_the_next_write(&state, &root, &cipher);
        assert_eq!(
            ids_to_strip(&left.sources, &left.held, true),
            left.sources,
            "carried, the live document's entry stays"
        );
    }

    fn finished_snapshot() -> crate::IngestJobState {
        let mut snap = crate::IngestJobState {
            last_report: Some(crate::IngestReport {
                ingested: 161,
                skipped: 0,
                failed: 0,
                unreadable: 0,
            }),
            ..Default::default()
        };
        snap.recent.push_back(crate::IngestItem {
            name: "Contract.pdf".into(),
            status: "done".into(),
            detail: None,
        });
        snap
    }

    #[test]
    fn the_done_line_is_shown_once_and_is_gone_on_every_return_after() {
        // "Done — 161 ingested" used to be replayed from the snapshot on every mount, so only
        // starting another rebuild or restarting PM ever cleared it. Acknowledging it on the
        // restore path is what makes the SECOND return quiet — the promise being pinned here.
        let mut snap = finished_snapshot();
        assert!(snap.last_report.is_some(), "first return still shows it");

        super::ack_report(&mut snap);
        assert!(snap.last_report.is_none(), "second return must be quiet");

        // And it stays gone: nothing short of a new run writes `last_report` again.
        super::ack_report(&mut snap);
        assert!(snap.last_report.is_none());
    }

    #[test]
    fn acknowledging_the_done_line_keeps_the_files_it_listed() {
        // The deliberate half of the trade-off: the banner was unwanted, the per-file rows were
        // the thing asked for. Clearing both here would empty the Activity list the instant a
        // rebuild ended for anyone watching it happen.
        let mut snap = finished_snapshot();
        super::ack_report(&mut snap);
        assert_eq!(snap.recent.len(), 1);
    }

    #[test]
    fn a_running_rebuild_is_never_acknowledged_out_from_under_itself() {
        // `RebuildProgress` is a second live listener on the same snapshot.
        let mut snap = finished_snapshot();
        snap.running = true;
        super::ack_report(&mut snap);
        assert!(snap.last_report.is_some());
    }

    #[test]
    fn derive_title_takes_first_non_blank_line_capped() {
        // First non-blank line, trimmed.
        assert_eq!(derive_title("  Buy milk\nand eggs"), "Buy milk");
        assert_eq!(
            derive_title("\n\n   Second para is the title"),
            "Second para is the title"
        );
        // Empty / whitespace-only → a friendly fallback (register_pointer also rejects empty bodies).
        assert_eq!(derive_title(""), "Untitled note");
        assert_eq!(derive_title("   \n  \n"), "Untitled note");
        // Long first line is capped by characters with an ellipsis (never splitting a codepoint).
        let long = "x".repeat(100);
        let title = derive_title(&long);
        assert_eq!(title.chars().count(), 81); // 80 chars + the ellipsis
        assert!(title.ends_with('…'));
        // A multi-byte first line is capped by chars, not bytes — no panic, no split codepoint.
        let emoji = "🌍".repeat(100);
        assert_eq!(
            derive_title(&emoji).chars().filter(|c| *c == '🌍').count(),
            80
        );
    }

    #[test]
    fn the_bulk_delete_takes_only_what_is_still_dead_and_was_confirmed() {
        // A sync can bring an item back between the dialog opening and the click; what came back is
        // no longer what the user agreed to delete. A dead item they were never shown is not theirs
        // to lose either, and a saved chat is never a candidate whatever its state says.
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let seed = |vp: &str, state: &str| -> i64 {
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash, source_state) \
                 VALUES (?1, 'T', ?1, ?2)",
                params![vp, state],
            )
            .unwrap();
            conn.last_insert_rowid()
        };
        let unreachable = seed("idx://a", "unreachable");
        let missing = seed("idx://b", "source_missing");
        let back = seed("idx://c", "ok");
        let unseen = seed("idx://d", "unreachable");
        let chat = seed("chats/chat-1.md", "unreachable");
        conn.execute("INSERT INTO conversations(id, title) VALUES (1, 'c')", [])
            .unwrap();
        conn.execute(
            "INSERT INTO chat_sessions(conversation_id, document_id, scope) VALUES (1, ?1, 'general')",
            params![chat],
        )
        .unwrap();

        let got = still_dead(&conn, &[unreachable, missing, back, chat]).unwrap();
        assert_eq!(got, vec![unreachable, missing]);
        assert!(!got.contains(&unseen));
    }
}
