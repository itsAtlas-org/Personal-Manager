// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Incremental chat indexing engine (board card 7B, #141) — the engine that turns completed chat
//! turn-pairs into indexed chunks, **incrementally, idempotently, and append-only**, off card A's
//! `chat_sessions.last_indexed_turn_id` cursor, so a chat flows through the same chunk → embed → index
//! → hybrid-retrieval pipeline as a document.
//!
//! The shape, and why it diverges from document ingest:
//!
//!   * **Append-only.** A chat session is one `documents` row (born here on first index, carrying the
//!     stable `chat:<id>` identity reserved by card A). Each completed turn-pair past the cursor is
//!     split on its own and its chunks are *appended* to that row, continuing the ordinal sequence —
//!     old chunks are never re-split or re-embedded. Document ingest re-splits the whole file on every
//!     change; chat can't afford that (it grows forever), and append-only is what makes per-chunk
//!     timestamps natural.
//!   * **The user's authored turn only.** We embed what the *user* wrote, read straight from the
//!     `messages` table — never what PM wrote, and never the RAG context assembled into the prompt.
//!     PM's own answers stay in the vault transcript but are never retrievable grounding, so a re-asked
//!     question can't retrieve PM's earlier reply and make the model re-ground on its own output
//!     (Bobby's 2026-07-18 decision); indexing the assembled prompt would likewise re-embed other
//!     documents' chunks as chat sources (near-duplicate retrieval poisoning + unbounded bloat). See
//!     [`render_authored_segment`].
//!   * **Cursor-driven idempotency.** The cursor advances only inside the same transaction that lands
//!     the chunks ([`commit_session_index`]). A crash mid-sweep leaves the cursor where it was, so the
//!     next run simply re-reads the same turn-pairs — never a double-insert. The trigger is always "is
//!     there content past the cursor?", never "is the conversation done?".
//!
//! Triggers in this card: an app-launch reconcile sweep ([`spawn_launch_sweep`]). The idle-cadence
//! background job and the triviality gate are card 7B's second PR. Context assembly (C), the
//! navigation pointer's UI (E), and learning-loop routing (F) are later cards.

use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Manager};

use crate::error::Result;
use crate::ingest::{self, DocMeta, SourceMeta};
use crate::model_gateway::ModelGateway;
use crate::splitter;
use crate::vault::hold::{HeldFor, VaultHold};
use crate::vault::MarkdownCipher;
use crate::{chat, registry, AppState};

/// How long the launch sweep waits for the vault to unlock + the engine to be provisioned before
/// giving up (a passphrase vault opens only once the user unlocks). `TICKS × SECS` ≈ 5 minutes; if the
/// session never unlocks this run, the next launch — or the PR2 idle job — catches up.
const LAUNCH_WAIT_TICKS: u32 = 60;
const LAUNCH_WAIT_SECS: u64 = 5;

/// Idle scheduler cadence: check every `IDLE_TICK_SECS`, and run a background sweep once the user has
/// been idle for at least `IDLE_THRESHOLD_SECS` (≈15 min) so indexing never competes with active use.
const IDLE_TICK_SECS: u64 = 300;
const IDLE_THRESHOLD_SECS: u64 = 900;

/// The result of indexing one session.
pub(crate) enum Outcome {
    /// No completed turn-pairs past the cursor (or no session/vault yet) — nothing done.
    UpToDate,
    /// Indexed `turns` new turn-pairs into `chunks` appended chunks.
    Indexed { turns: usize, chunks: usize },
}

/// A reconcile sweep's tally.
#[derive(Default)]
pub(crate) struct Summary {
    pub sessions: usize,
    pub turns: usize,
    pub chunks: usize,
    pub failed: usize,
}

/// One turn-pair already split + embedded, ready to land. Kept separate from the embed step so the
/// transaction half ([`commit_session_index`]) is pure DB logic — unit-testable without the sidecar.
pub(crate) struct IndexedSegment {
    pub turn_id: i64,
    pub at: String,
    pub chunks: Vec<splitter::Chunk>,
    pub embeddings: Vec<Vec<f32>>,
}

/// The raw `chat_sessions` row, as read before validating the vault path is present.
struct SessionRow {
    document_id: Option<i64>,
    last_indexed: Option<i64>,
    vault_path: Option<String>,
    scope: String,
}

/// The per-session context the commit needs (read once under a short lock).
struct SessionPlan {
    conversation_id: i64,
    /// The chat's `documents` row, or `None` until this is the first index (then the row is born).
    document_id: Option<i64>,
    vault_path: String,
    scope: String,
    title: String,
    project: Option<String>,
    created_at: String,
}

/// Index every completed turn-pair of one conversation that is past its index cursor. Reads the
/// session + new pairs under a short lock, chunks/embeds each pair off the lock, then lands them all in
/// one transaction. A best-effort unit — a failure leaves the cursor untouched, so the next sweep
/// retries from exactly where this one stopped.
///
/// `rebuilding` is set only by [`ingest::rebuild_chat`], which re-indexes a chat onto its EXISTING
/// (preserved) document id. It suppresses the card-F append re-evaluation: a rebuild replays every turn
/// as an "append", but the chat's authored classification is restored from the vault file right after,
/// so re-evaluating here would transiently un-archive the row and (worse) mirror that change into the
/// file, leaking an un-archive on the next rebuild. The live/idle sweep passes `false`.
pub(crate) fn index_session(
    state: &AppState,
    conversation_id: i64,
    rebuilding: bool,
) -> Result<Outcome> {
    // To the end, the embedding included: the plan names the chat's file, which a key change can rename,
    // and both the append (1b) and the document's row (4) use that name.
    let hold = state.hold_vault(HeldFor::AMoment)?;

    // 1. Short lock: the session row, its conversation context, and the pairs past the cursor.
    let (plan, pairs) = {
        let conn = state.conn()?;
        let row: Option<SessionRow> = conn
            .query_row(
                "SELECT document_id, last_indexed_turn_id, vault_path, scope \
                 FROM chat_sessions WHERE conversation_id = ?1",
                params![conversation_id],
                |r| {
                    Ok(SessionRow {
                        document_id: r.get(0)?,
                        last_indexed: r.get(1)?,
                        vault_path: r.get(2)?,
                        scope: r.get(3)?,
                    })
                },
            )
            .optional()?;
        // No session row (card A hasn't appended a turn-pair) or no vault file yet ⇒ nothing to index.
        let Some(SessionRow {
            document_id,
            last_indexed,
            vault_path: Some(vault_path),
            scope,
        }) = row
        else {
            return Ok(Outcome::UpToDate);
        };
        let (title, project, created_at): (String, Option<String>, String) = conn.query_row(
            "SELECT title, project, created_at FROM conversations WHERE id = ?1",
            params![conversation_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let pairs = chat::completed_turn_pairs_after(&conn, conversation_id, last_indexed)?;
        (
            SessionPlan {
                conversation_id,
                document_id,
                vault_path,
                scope,
                title,
                project,
                created_at,
            },
            pairs,
        )
    };

    if pairs.is_empty() {
        return Ok(Outcome::UpToDate);
    }

    // 1b. Vault reconcile (F-11). The file is the authoritative truth a Rebuild reads; card A's
    //     `record_turn_pair` writes it best-effort, so a failed append can leave a pair live in `messages`
    //     — and thus about to be indexed from `messages` just below — yet absent from the file, which a
    //     later Rebuild would then silently drop. Re-run the idempotent append for every pair past the
    //     cursor so the file always carries at least what we are about to index. Off the lock (file IO); a
    //     failure aborts the sweep with the cursor untouched, so the pair is retried next sweep.
    reconcile_vault_pairs(&hold, &plan, &pairs)?;

    // 2. Resolve the vault's embedder + build the gateway (off the lock). Refuse a width the live index
    //    can't hold (a mid-switch vault re-indexes via Rebuild, not here).
    let (embedder, embed_batch) = {
        let conn = state.conn()?;
        let embedder = crate::db::selected_embedder(&conn)?;
        ingest::guard_dimension(&conn, &embedder)?;
        (embedder, crate::db::indexing_embed_batch(&conn))
    };
    let gateway = ModelGateway::new(
        &state.sidecar,
        embedder.clone(),
        registry::reranker_for(&embedder),
    )
    .with_embed_batch(embed_batch);

    // 3. Chunk + embed each SUBSTANTIVE new pair, the whole sweep's leaf texts in ONE gateway call. The
    //    triviality gate (card B's lean firehose filter) skips pure-acknowledgement/greeting pairs from
    //    the index — they are never chunked, so they can't pollute retrieval — while the cursor still
    //    advances past them below (they are handled, not reconsidered). Batching the embed collapses one
    //    sidecar round-trip per pair into one per sweep (the gateway sub-batches by byte budget
    //    internally); any embed failure aborts the whole sweep with the cursor untouched (nothing lands
    //    outside the one transaction below).
    let substantive = pairs
        .iter()
        .filter(|pair| !matches!(chat::triviality(pair), chat::Triviality::Trivial));
    let segments = embed_pairs(&gateway, plan.conversation_id, &plan.title, substantive)?;

    // 4. Land it all in one transaction. The cursor advances to the newest pair PROCESSED — including any
    //    trivial pairs that were skipped — so a stretch of small talk is never re-examined every sweep.
    let newest = pairs
        .iter()
        .max_by_key(|p| p.turn_id)
        .expect("pairs is non-empty here");
    let indexed_turns = segments.len();
    let (doc_id, chunks, reclassified) = {
        let mut conn = state.conn()?;
        commit_session_index_mode(
            &mut conn,
            &plan,
            &segments,
            newest.turn_id,
            &newest.at,
            rebuilding,
        )?
    };

    // If the append re-evaluated the chat's bucket (card F), mirror the new importance/reviewed back into
    // the vault front-matter so file and row agree — a Rebuild reads the file as truth (card G). Best-effort
    // and OFF the commit: the row is already authoritative; a failure just leaves the file to re-sync on the
    // next re-eval.
    if reclassified {
        if let Some(doc_id) = doc_id {
            if let Err(e) = sync_chat_frontmatter(&hold, doc_id) {
                eprintln!(
                    "chat_index: front-matter re-sync after re-eval failed (doc {doc_id}): {e}"
                );
            }
        }
    }

    Ok(Outcome::Indexed {
        turns: indexed_turns,
        chunks,
    })
}

/// F-11 — before indexing, ensure every completed pair we are about to index is present in the session's
/// vault file, the truth a Rebuild reads. Card A's [`chat::record_turn_pair`] appends best-effort, so a
/// failed append (locked/full disk, or a crash between the `messages` commit and the file write) can leave
/// a pair indexed from `messages` yet missing from the file — which a later Rebuild would drop.
/// [`chat::append_turn_pair`] is idempotent (keyed on the turn anchor): re-running it for every pair past
/// the cursor is a no-op for the ones already written and a self-heal for any that are missing. Runs off
/// the DB lock; a failure propagates and aborts the sweep with the cursor untouched, so the pair is retried
/// next sweep — the same best-effort contract the index step already keeps.
fn reconcile_vault_pairs(
    hold: &VaultHold<'_>,
    plan: &SessionPlan,
    pairs: &[chat::TurnPair],
) -> Result<()> {
    reconcile_vault_pairs_io(&hold.vault, &hold.cipher, plan, pairs)
}

/// The file-IO core of [`reconcile_vault_pairs`], split out so the reconcile is unit-tested with a real
/// cipher + temp vault and no `AppState`. Appends every pair idempotently, in the caller's (cursor-ascending)
/// order. The front-matter arguments are consulted only when the file must be created — the rare case where
/// even card A's first append never landed — and mirror exactly what `record_turn_pair` writes, so a
/// self-healed file is indistinguishable from a normally-grown one.
fn reconcile_vault_pairs_io(
    vault_dir: &Path,
    cipher: &MarkdownCipher,
    plan: &SessionPlan,
    pairs: &[chat::TurnPair],
) -> Result<()> {
    let project = plan
        .project
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .unwrap_or("Unsorted");
    for pair in pairs {
        chat::append_turn_pair(
            vault_dir,
            cipher,
            &plan.vault_path,
            &plan.title,
            plan.conversation_id,
            &plan.scope,
            project,
            &plan.created_at,
            &pair.at,
            pair,
        )?;
    }
    Ok(())
}

/// Mirror a re-evaluated chat's classification from the (already-committed) `documents` row into its vault
/// front-matter, so file and row stay consistent for a later Rebuild. Reads the current importance, reviewed
/// flag, and vault path under a short lock, then patches the file off the lock via
/// [`chat::rewrite_chat_classification`], which touches only those two front-matter scalars (the chat
/// identity and body are preserved).
fn sync_chat_frontmatter(hold: &VaultHold<'_>, doc_id: i64) -> Result<()> {
    let (vault_path, importance, reviewed) = {
        let conn = hold.state.conn()?;
        conn.query_row(
            "SELECT vault_path, importance, reviewed FROM documents WHERE id = ?1",
            params![doc_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)? != 0,
                ))
            },
        )?
    };
    chat::rewrite_chat_classification(
        &hold.cipher,
        &hold.vault.join(&vault_path),
        None, // classification sync leaves the title alone
        importance.as_deref(),
        reviewed,
    )
}

/// DB half of [`mirror_title`]: point the linked chat `documents` row at the new title and hand back the
/// vault path (+ its current org scalars) whose front-matter still needs patching. Returns `None` when the
/// chat isn't indexed yet (`chat_sessions.document_id` NULL ⇒ the JOIN drops the row) or has no file yet, so
/// the caller does nothing. Split out so the join + update is unit-testable without an `AppState`/vault.
pub(crate) fn mirror_title_row(
    conn: &Connection,
    conversation_id: i64,
    title: &str,
) -> Result<Option<(String, Option<String>, bool)>> {
    let row = conn
        .query_row(
            "SELECT cs.document_id, cs.vault_path, d.importance, d.reviewed \
             FROM chat_sessions cs JOIN documents d ON d.id = cs.document_id \
             WHERE cs.conversation_id = ?1",
            params![conversation_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, i64>(3)? != 0,
                ))
            },
        )
        .optional()?;
    let Some((doc_id, vault_path, importance, reviewed)) = row else {
        return Ok(None); // not indexed yet — birth-time `chat_doc_meta` copies the then-current title
    };
    conn.execute(
        "UPDATE documents SET title = ?1 WHERE id = ?2",
        params![title, doc_id],
    )?;
    Ok(vault_path
        .filter(|p| !p.trim().is_empty())
        .map(|p| (p, importance, reviewed)))
}

/// Mirror a generated or user-set chat title (which lands on `conversations.title`) forward onto the linked
/// chat document — the denormalised `documents.title` AND the vault front-matter `title:` — so the Documents
/// list, chat citations (both read `documents.title`, [`crate::retrieval`]), and a later Rebuild all track it
/// instead of the 48-char first-message placeholder frozen at first index (B5-6). A no-op until the chat has
/// been indexed. Short DB lock for the row update; the file patch runs off the lock, and the row update runs
/// first so the visible citation/list fix lands even if the file patch later fails.
pub(crate) fn mirror_title(state: &AppState, conversation_id: i64, title: &str) -> Result<()> {
    // Before the path is read: a key change can rename the file it names.
    let hold = state.hold_vault(HeldFor::AMoment)?;
    let patch = {
        let conn = state.conn()?;
        mirror_title_row(&conn, conversation_id, title)?
    };
    if let Some((vault_path, importance, reviewed)) = patch {
        chat::rewrite_chat_classification(
            &hold.cipher,
            &hold.vault.join(&vault_path),
            Some(title),
            importance.as_deref(),
            reviewed,
        )?;
    }
    Ok(())
}

/// Land a session's pre-split, pre-embedded segments: birth the `documents` row on the first index that
/// has substance (linking it back onto the session), append every segment's chunks continuing the
/// document's ordinal sequence, and advance the index cursor to `cursor_to` — all atomically. Returns
/// `(document_id_or_none, appended_chunks)`. `cursor_to`/`cursor_at` are the newest turn-pair *processed*
/// (which may be a skipped trivial pair), so the cursor always moves past everything examined; with no
/// substantive `segments` this advances the cursor only and births nothing (a chat that has only ever
/// exchanged small talk gets no empty document). Pure DB logic (no sidecar), so the append-only
/// invariants are unit-tested directly. Caller owns the connection; this opens and commits its own
/// transaction.
/// Test-only convenience: commit in normal (non-rebuild) mode. The pure-DB unit tests call this;
/// `index_session` calls [`commit_session_index_mode`] directly with the live `rebuilding` flag.
#[cfg(test)]
fn commit_session_index(
    conn: &mut Connection,
    plan: &SessionPlan,
    segments: &[IndexedSegment],
    cursor_to: i64,
    cursor_at: &str,
) -> Result<(Option<i64>, usize, bool)> {
    commit_session_index_mode(conn, plan, segments, cursor_to, cursor_at, false)
}

fn commit_session_index_mode(
    conn: &mut Connection,
    plan: &SessionPlan,
    segments: &[IndexedSegment],
    cursor_to: i64,
    cursor_at: &str,
    rebuilding: bool,
) -> Result<(Option<i64>, usize, bool)> {
    let tx = conn.transaction()?;

    // Guard against a delete that raced this sweep. `index_session` reads the plan under one lock, RELEASES
    // it to embed off-lock, then re-acquires to commit here — and `delete_conversation` does NOT take the
    // chat-index single-flight guard, so it can delete the conversation (cascading its session row) in that
    // window. If it did, birthing the `(None, false)` documents row below would strand an orphan: a chat
    // document for a conversation that no longer exists, with no FK back to clean it up, retrievable
    // forever. The store is one mutex'd connection, so any racing delete has already committed by the time
    // we hold this transaction's lock — a single existence check closes the window. Nothing survives to
    // index, so abandon the commit (the empty tx rolls back on drop).
    let conversation_exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations WHERE id = ?1)",
        params![plan.conversation_id],
        |r| r.get(0),
    )?;
    if !conversation_exists {
        return Ok((None, 0, false));
    }

    // Birth the documents row only when there is substance to append (never for a trivial-only sweep).
    let doc_id = match (plan.document_id, segments.is_empty()) {
        (existing, true) => existing,
        (Some(id), false) => Some(id),
        (None, false) => {
            let meta = chat_doc_meta(plan, cursor_at);
            let id = ingest::insert_document_row(&tx, &meta)?;
            tx.execute(
                "UPDATE chat_sessions SET document_id = ?1 WHERE conversation_id = ?2",
                params![id, plan.conversation_id],
            )?;
            Some(id)
        }
    };

    let mut appended = 0usize;
    let mut reclassified = false;
    if let Some(doc_id) = doc_id {
        if !segments.is_empty() {
            // Append-only: continue after the document's highest ordinal — never renumber old chunks.
            let mut ordinal: i64 = tx.query_row(
                "SELECT COALESCE(MAX(ordinal) + 1, 0) FROM chunks WHERE document_id = ?1",
                params![doc_id],
                |r| r.get(0),
            )?;
            for seg in segments {
                let before = ordinal;
                ordinal = ingest::append_chat_chunks(
                    &tx,
                    doc_id,
                    ordinal,
                    &seg.chunks,
                    &seg.embeddings,
                    seg.turn_id,
                    &seg.at,
                )?;
                appended += (ordinal - before) as usize;
            }
            tx.execute(
                "UPDATE documents SET last_activity = ?1 WHERE id = ?2",
                params![cursor_at, doc_id],
            )?;
            // Card F append re-evaluation: substantive new turns on an ALREADY-EXISTING chat row can turn a
            // throwaway (archived) or already-filed chat into a real discussion — the classification must not
            // be sticky. Only fires on an append (`plan.document_id` was set on entry), never on the birth
            // above (which was just classified). Keys on the appended turns, not the whole history.
            // Skipped on a rebuild: rebuild_chat replays every turn as an append but restores the
            // authored classification from the vault file straight after, so a re-eval here would
            // transiently un-archive the row and leak that back into the file via the mirror below.
            if plan.document_id.is_some() && !rebuilding {
                reclassified = reevaluate_on_append(&tx, doc_id, &plan.scope)?;
            }
        }
    }

    // Advance the index cursor past everything processed. The cursor and the chunks commit together —
    // that is the crash-safety guarantee.
    tx.execute(
        "UPDATE chat_sessions SET last_indexed_turn_id = ?1, last_active_at = ?2 \
         WHERE conversation_id = ?3",
        params![cursor_to, cursor_at, plan.conversation_id],
    )?;

    tx.commit()?;
    // A chat document born now is a new document to the mods that may read documents (its later
    // turns change only its chunks). Noted after the commit; the announcement is made from the row.
    if plan.document_id.is_none() {
        if let Some(id) = doc_id {
            crate::mods::api::events::note_landed(&[id]);
        }
    }
    Ok((doc_id, appended, reclassified))
}

/// The `documents` row for a chat session, born on first index. Card F routing keys on the chat's ORIGIN
/// scope: a **project** chat is born already-filed — linked to its project, HIGH importance (most relevant
/// and recent), and `reviewed: true` so it skips the review queue (already scoped and trusted). A
/// **general** chat takes ingest defaults — `Unsorted`, no importance, `reviewed: false` — so it lands in
/// the review queue for the AI to propose project/tags/importance and the user to approve (card F refiles).
/// This mirrors the vault front-matter [`chat::render_chat_frontmatter`] writes at creation, so file and
/// row agree without a cross-write. The stable `chat:<id>` identity + body-independent `content_hash` are
/// what let an append-growing chat keep one UNIQUE document identity across every re-index.
fn chat_doc_meta(plan: &SessionPlan, last_at: &str) -> DocMeta {
    let is_project = plan.scope == "project";
    let project = if is_project {
        plan.project
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .unwrap_or("Unsorted")
            .to_string()
    } else {
        "Unsorted".to_string()
    };
    DocMeta {
        source_path: None,
        vault_path: plan.vault_path.clone(),
        title: plan.title.clone(),
        content_hash: chat::content_hash(plan.conversation_id),
        ext: Some("md".into()),
        byte_size: None,
        created_at: Some(plan.created_at.clone()),
        ingested_at: last_at.to_string(),
        project,
        // Birth only: this feeds `insert_document_row`, so the chat has no memberships to carry
        // yet. A chat linked into other projects later keeps them through `write_document_truth`
        // like any document, and restores them from its own front-matter on Rebuild.
        linked_projects: Vec::new(),
        tags: Vec::new(),
        importance: is_project.then(|| "high".to_string()),
        reviewed: is_project,
        last_activity: Some(last_at.to_string()),
        read_by: None,
        source: SourceMeta::chat(chat::source_id(plan.conversation_id)),
    }
}

/// Card F append re-evaluation: when substantive new turns land on a chat's already-existing `documents`
/// row, re-open its classification so a sticky bucket can't quietly bury content (an archived "what's the
/// weather" chat that becomes a real planning session must not stay archived + downranked). Applied to the
/// appended turns only — the caller fires this exactly when the sweep produced new chunks. Pure DB, inside
/// the caller's transaction, so it commits atomically with the chunks + cursor.
///
/// The rules, by the doc's current `(importance, reviewed)` and the chat's ORIGIN `scope`:
/// - **Archived, project chat** → un-archive back to the trusted-scope defaults (`high` / `reviewed`).
/// - **Archived, general chat** → un-archive and re-open the review queue (`importance` cleared,
///   `reviewed = 0`) so the AI re-proposes on the new content.
/// - **Filed (reviewed) general chat** → re-open the queue (`reviewed = 0`) for another review pass, since
///   the appended turns may change its bucket. (Accepted review-queue churn on an actively-used chat.)
/// - **Project chat, not archived** → no-op: it is already `high` / `reviewed` / filed to its project.
///
/// Returns `true` iff it changed the row's classification — the caller uses that to mirror the change back
/// into the vault front-matter (so file and row agree across a Rebuild).
fn reevaluate_on_append(tx: &Connection, doc_id: i64, scope: &str) -> Result<bool> {
    let (importance, reviewed): (Option<String>, bool) = tx.query_row(
        "SELECT importance, reviewed FROM documents WHERE id = ?1",
        params![doc_id],
        |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)),
    )?;
    let archived = importance.as_deref() == Some("archive");
    let is_project = scope == "project";

    if archived && is_project {
        tx.execute(
            "UPDATE documents SET importance = 'high', reviewed = 1 WHERE id = ?1",
            params![doc_id],
        )?;
        // Off the shelf: a landing, as far as a mod is concerned.
        crate::mods::api::events::note_listing_change(tx, doc_id, false);
        Ok(true)
    } else if archived {
        // General chat: clear the archive shelving and send it back through review.
        tx.execute(
            "UPDATE documents SET importance = NULL, reviewed = 0 WHERE id = ?1",
            params![doc_id],
        )?;
        crate::mods::api::events::note_listing_change(tx, doc_id, false);
        Ok(true)
    } else if !is_project && reviewed {
        // Already-filed general chat: re-open review so the new turns can re-file it.
        tx.execute(
            "UPDATE documents SET reviewed = 0 WHERE id = ?1",
            params![doc_id],
        )?;
        Ok(true)
    } else {
        // Project chat that is not archived is already filed correctly — nothing to do.
        Ok(false)
    }
}

/// One turn-pair as the text we embed: **the user's authored turn only**. Card B's rule was "index
/// the authored content, never the retrieved context"; Bobby's 2026-07-18 decision narrows it further
/// — index what the *user* wrote, never what *PM* wrote. PM's own answers stay in the vault transcript
/// (`chat::append_turn_pair` writes both sides), so conversations still read back and reopen in full,
/// but they are never retrievable grounding. Otherwise a re-asked question retrieves PM's earlier
/// answer and the model re-grounds on its own (possibly wrong) output — a compounding-hallucination
/// loop (the "what is stage 4 of pm" retrieval-explain panels: PM's prior answers reranked at the very
/// top and were parroted back). A turn indexed before that decision still has its answer in the index:
/// [`clear_indexed_answers`] takes those out. The RAG context is structurally absent here either way
/// because we only ever read the authored messages, never the assembled prompt.
fn render_authored_segment(pair: &chat::TurnPair) -> String {
    format!("{USER_TURN_LABEL}{}", pair.user.trim())
}

/// What an indexed turn opens with, before the user's own words.
pub(crate) const USER_TURN_LABEL: &str = "**You:** ";

/// The `settings` key that says this store's index holds none of PM's own answers any more, so
/// [`clear_indexed_answers`] looks through the chats once and not at every launch.
const ANSWERS_CLEARED_KEY: &str = "chat_index_answers_cleared";

/// Take PM's own answers out of an index an earlier PM made (#392), without a Rebuild: until 2026-07-18
/// a turn was indexed with its answer, and only a Rebuild replaced it. Each such turn is indexed again
/// from the user's words alone, so an old chat is still found by what was asked in it. The transcript
/// isn't touched.
///
/// A chat that fails is left as it was and tried at the next sweep; the note that the store is done is
/// written only when none did.
pub(crate) fn clear_indexed_answers(state: &AppState) -> Result<Summary> {
    let mut summary = Summary::default();
    let sessions: Vec<(i64, i64)> = {
        let conn = state.conn()?;
        if crate::db::get_setting(&conn, ANSWERS_CLEARED_KEY)?.is_some() {
            return Ok(summary);
        }
        let mut stmt = conn.prepare(
            "SELECT conversation_id, document_id FROM chat_sessions WHERE document_id IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    for (conversation_id, document_id) in sessions {
        match clear_answers_of(state, conversation_id, document_id) {
            Ok((0, _)) => {}
            Ok((turns, chunks)) => {
                summary.sessions += 1;
                summary.turns += turns;
                summary.chunks += chunks;
            }
            Err(e) => {
                summary.failed += 1;
                eprintln!("chat-index: old answers of session {conversation_id} stay for now: {e}");
            }
        }
    }
    if summary.failed == 0 {
        crate::db::set_setting(&*state.conn()?, ANSWERS_CLEARED_KEY, "1")?;
    }
    Ok(summary)
}

/// The turns of one chat whose index reaches past what the user wrote, with the ids of their chunks:
/// the turn's text was the user's words and then the answer, so an answer makes the last chunk end
/// beyond the user's words. Read from the offsets, so an answer cut into pieces is seen whole.
fn turns_with_answers(
    conn: &Connection,
    conversation_id: i64,
    document_id: i64,
) -> Result<Vec<(chat::TurnPair, Vec<i64>)>> {
    let mut stmt = conn.prepare(
        "SELECT id, end_offset FROM chunks WHERE document_id = ?1 AND chat_turn_id = ?2 ORDER BY id",
    )?;
    let mut found = Vec::new();
    for pair in chat::completed_turn_pairs_after(conn, conversation_id, None)? {
        let chunks: Vec<(i64, i64)> = stmt
            .query_map(params![document_id, pair.turn_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?
            .collect::<std::result::Result<_, _>>()?;
        let authored = render_authored_segment(&pair).len() as i64;
        if chunks.iter().any(|(_, end)| *end > authored) {
            found.push((pair, chunks.into_iter().map(|(id, _)| id).collect()));
        }
    }
    Ok(found)
}

/// [`clear_indexed_answers`] for one chat: how many turns it indexed again, into how many chunks. The
/// embedding is made off the lock, and every turn of the chat changes in one transaction.
fn clear_answers_of(
    state: &AppState,
    conversation_id: i64,
    document_id: i64,
) -> Result<(usize, usize)> {
    let (turns, title, embedder, embed_batch) = {
        let conn = state.conn()?;
        let turns = turns_with_answers(&conn, conversation_id, document_id)?;
        if turns.is_empty() {
            return Ok((0, 0));
        }
        let title: String = conn.query_row(
            "SELECT title FROM conversations WHERE id = ?1",
            params![conversation_id],
            |r| r.get(0),
        )?;
        let embedder = crate::db::selected_embedder(&conn)?;
        ingest::guard_dimension(&conn, &embedder)?;
        let batch = crate::db::indexing_embed_batch(&conn);
        (turns, title, embedder, batch)
    };
    let gateway = ModelGateway::new(
        &state.sidecar,
        embedder.clone(),
        registry::reranker_for(&embedder),
    )
    .with_embed_batch(embed_batch);

    let (pairs, old): (Vec<chat::TurnPair>, Vec<Vec<i64>>) = turns.into_iter().unzip();
    let segments = embed_pairs(&gateway, conversation_id, &title, pairs.iter())?;
    let mut conn = state.conn()?;
    replace_turns(&mut conn, document_id, &old, &segments)
}

/// Put each segment in the place of the chunks its turn had. A turn whose chunks are no longer the
/// ones that were read is passed over: the chat was deleted meanwhile, or a Rebuild indexed it anew.
fn replace_turns(
    conn: &mut Connection,
    document_id: i64,
    old: &[Vec<i64>],
    segments: &[IndexedSegment],
) -> Result<(usize, usize)> {
    let tx = conn.transaction()?;
    let (mut turns, mut appended) = (0, 0);
    for (old, segment) in old.iter().zip(segments) {
        let now: Vec<(i64, i64)> = tx
            .prepare_cached(
                "SELECT id, ordinal FROM chunks WHERE document_id = ?1 AND chat_turn_id = ?2 ORDER BY id",
            )?
            .query_map(params![document_id, segment.turn_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?
            .collect::<std::result::Result<_, _>>()?;
        if !now.iter().map(|(id, _)| id).eq(old) {
            continue;
        }
        for (id, _) in &now {
            tx.execute("DELETE FROM chunk_vec WHERE rowid = ?1", params![id])?;
            tx.execute("DELETE FROM chunks_fts WHERE rowid = ?1", params![id])?;
        }
        tx.execute(
            "DELETE FROM chunks WHERE document_id = ?1 AND chat_turn_id = ?2",
            params![document_id, segment.turn_id],
        )?;
        // The user's words are the front of what was there, so they need no more places than it had.
        // Should they, they go last, rather than share a number with the next turn.
        let first = now.iter().map(|(_, ordinal)| *ordinal).min().unwrap_or(0);
        let start = if segment.chunks.len() <= now.len() {
            first
        } else {
            tx.query_row(
                "SELECT COALESCE(MAX(ordinal) + 1, 0) FROM chunks WHERE document_id = ?1",
                params![document_id],
                |r| r.get(0),
            )?
        };
        let end = ingest::append_chat_chunks(
            &tx,
            document_id,
            start,
            &segment.chunks,
            &segment.embeddings,
            segment.turn_id,
            &segment.at,
        )?;
        turns += 1;
        appended += (end - start) as usize;
    }
    tx.commit()?;
    Ok((turns, appended))
}

/// Split each pair's authored text and embed all of it in one gateway call, in the order given. The
/// per-pair seed keeps leaf UIDs unique across turns (two single-paragraph turns would otherwise
/// collide) yet stable on a rebuild.
fn embed_pairs<'a>(
    gateway: &ModelGateway,
    conversation_id: i64,
    title: &str,
    pairs: impl Iterator<Item = &'a chat::TurnPair>,
) -> Result<Vec<IndexedSegment>> {
    let chat_hash = chat::content_hash(conversation_id);
    // Each entry: one pair's (turn_id, at, chunks, leaf count) — the count partitions the batched
    // embedding vector back into per-pair segments.
    let mut pending: Vec<(i64, String, Vec<splitter::Chunk>, usize)> = Vec::new();
    let mut texts: Vec<String> = Vec::new();
    for pair in pairs {
        let body = render_authored_segment(pair);
        let seed = format!("{chat_hash}:{}", pair.turn_id);
        let chunks = ingest::split_document(gateway, &body, title, &seed)?;
        let leaf_texts = ingest::leaf_embed_texts(&chunks);
        let leaves = leaf_texts.len();
        texts.extend(leaf_texts);
        pending.push((pair.turn_id, pair.at.clone(), chunks, leaves));
    }
    let embeddings = if texts.is_empty() {
        Vec::new()
    } else {
        let embeddings = gateway.embed_documents(&texts)?;
        ingest::check_embeddings(&embeddings, texts.len(), gateway.embedder().dimension)?;
        embeddings
    };
    let mut remaining = embeddings.into_iter();
    Ok(pending
        .into_iter()
        .map(|(turn_id, at, chunks, leaves)| IndexedSegment {
            turn_id,
            at,
            chunks,
            embeddings: remaining.by_ref().take(leaves).collect(),
        })
        .collect())
}

/// Index every chat session that has completed turn-pairs past its cursor. The launch/idle sweep. A
/// cheap EXISTS guard skips already-caught-up chats so we never build a gateway for nothing. Best-effort
/// per session: one failure is logged and the sweep moves on.
pub(crate) fn reconcile_chat_index(state: &AppState) -> Result<Summary> {
    let candidates: Vec<i64> = {
        let conn = state.conn()?;
        let mut stmt = conn.prepare(
            "SELECT s.conversation_id FROM chat_sessions s \
             WHERE EXISTS (SELECT 1 FROM messages m \
                           WHERE m.conversation_id = s.conversation_id AND m.role = 'assistant' \
                             AND m.id > COALESCE(s.last_indexed_turn_id, 0))",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, i64>(0))?;
        rows.collect::<std::result::Result<_, _>>()?
    };

    let mut summary = Summary::default();
    for conv in candidates {
        match index_session(state, conv, false) {
            Ok(Outcome::Indexed { turns, chunks }) => {
                summary.sessions += 1;
                summary.turns += turns;
                summary.chunks += chunks;
            }
            Ok(Outcome::UpToDate) => {}
            Err(e) => {
                summary.failed += 1;
                eprintln!("chat-index: session {conv} failed: {e}");
            }
        }
    }
    // F-04: birthing a chat document resolves its scope project with `create_if_new`, which can mint
    // a mirror entity. This sweep runs OUTSIDE `ingest::rebuild` (which syncs at its own end), so push
    // any such mint out to the portable rules file here — otherwise the next session's mirror rebuild
    // (the file is truth) would roll the new entity back. Once per sweep, only when something indexed;
    // best-effort + a byte-identical no-op when nothing was minted.
    if summary.sessions > 0 {
        state.sync_entity_rules();
    }
    Ok(summary)
}

/// The pure idle-gate decision, factored out so it is unit-tested without a wall-clock and so the future
/// screen-capture subsystem can share the same gate: run a background sweep only when the user has been
/// idle past `threshold`, no Drive/OneDrive sync is using the engine, no rebuild is in flight, and no
/// sweep is already running.
///
/// `rebuilding` is the #371 gate: a rebuild re-reads the whole vault and then sweeps away the documents it
/// never saw, so an indexer birthing a chat document underneath it is writing into a pass that has already
/// walked past — pointless at best. The rebuild skips finished chats itself, so deferring costs nothing:
/// the next idle tick picks up whatever is left.
pub(crate) fn should_run_now(
    idle_for: Duration,
    threshold: Duration,
    sync_active: bool,
    rebuilding: bool,
    already_running: bool,
) -> bool {
    idle_for >= threshold && !sync_active && !rebuilding && !already_running
}

/// Run a reconcile sweep under the single-flight guard the launch sweep and the idle loop share, so the
/// two never overlap. Blocking (it embeds) — only ever called from a blocking context.
fn run_sweep_guarded(state: &AppState, label: &str) {
    // Stand down while a rebuild owns the index (#371) — it re-indexes every chat from the vault itself,
    // so a sweep now would be duplicated work racing a pass that may already have walked past this chat.
    // The launch sweep reaches here too, and a rebuild resumed on launch starts in the same breath.
    if state.rebuild_running() {
        return;
    }
    let Some(_guard) = crate::BusyGuard::acquire(&state.chat_index_busy) else {
        return; // another sweep is already in flight
    };
    // `_guard` resets the flag on drop — including if the sweep panics — so indexing can't wedge.
    // Version links a delete couldn't write to the older documents' files (#1452).
    crate::commands::carry_owed_versions(state);
    match clear_indexed_answers(state) {
        Ok(s) if s.sessions > 0 || s.failed > 0 => eprintln!(
            "chat-index: {label} took PM's own answers out of {} turn(s) across {} session(s) ({} failed)",
            s.turns, s.sessions, s.failed
        ),
        Ok(_) => {}
        Err(e) => eprintln!("chat-index: {label} left old answers for later ({e})"),
    }
    let result = reconcile_chat_index(state);
    match result {
        Ok(s) if s.sessions > 0 || s.failed > 0 => eprintln!(
            "chat-index: {label} indexed {} turn(s) across {} session(s) ({} failed)",
            s.turns, s.sessions, s.failed
        ),
        Ok(_) => {}
        Err(e) => eprintln!("chat-index: {label} skipped ({e})"),
    }
}

/// Poll (bounded) until the vault is unlocked and the engine is provisioned, without ever triggering a
/// first-run build. Returns false if neither happened within the launch window (the idle loop / next
/// launch will catch up).
async fn wait_until_ready(app: &AppHandle) -> bool {
    for _ in 0..LAUNCH_WAIT_TICKS {
        {
            let state = app.state::<AppState>();
            if state.conn().is_ok() && state.sidecar.is_ready() {
                return true;
            }
        }
        tokio::time::sleep(Duration::from_secs(LAUNCH_WAIT_SECS)).await;
    }
    false
}

/// Fire-and-forget the app-launch reconcile sweep: catches up any chat whose turns ran ahead of the
/// index while the app was closed (or whose live append landed but the index step never ran). Background
/// and best-effort; the heavy embed runs on a blocking thread. Modelled on
/// `commands::spawn_preferences_migration`.
pub fn spawn_launch_sweep(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if !wait_until_ready(&app).await {
            return;
        }
        let _ = tauri::async_runtime::spawn_blocking(move || {
            run_sweep_guarded(&app.state::<AppState>(), "launch sweep");
        })
        .await;
    });
}

/// Fire-and-forget the idle-time background indexer: on an idle cadence it sweeps any chat with content
/// past its cursor, so a long live session is *progressively* indexed and nothing waits for the next
/// launch. It only ever touches *completed* turn-pairs, so it is safe even on the currently-open session.
/// Never competes with active use ([`should_run_now`] gates on idle + no active sync) and shares the
/// launch sweep's single-flight guard. The minimal scheduler this card builds (there is none to hook
/// into yet); `should_run_now` is the reusable seam the screen-capture subsystem can later share.
/// Modelled on `lock_session::spawn_watcher`.
pub fn spawn_idle_indexer(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let threshold = Duration::from_secs(IDLE_THRESHOLD_SECS);
        loop {
            tokio::time::sleep(Duration::from_secs(IDLE_TICK_SECS)).await;
            let (idle, sync_active, rebuilding, busy, ready) = {
                let state = app.state::<AppState>();
                let ready = state.conn().is_ok() && state.sidecar.is_ready();
                (
                    state.idle_for(),
                    state.sync_active(),
                    state.rebuild_running(),
                    state.chat_index_busy.load(Ordering::SeqCst),
                    ready,
                )
            };
            if !ready || !should_run_now(idle, threshold, sync_active, rebuilding, busy) {
                continue;
            }
            let app2 = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                run_sweep_guarded(&app2.state::<AppState>(), "idle sweep");
            })
            .await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    /// The default `chunk_vec` width a fresh migrated store carries (v2 creates `float[384]`); our
    /// dummy embeddings must match it or the vec0 insert rejects them.
    const DIM: usize = 384;

    fn open_db(dir: &std::path::Path) -> Connection {
        crate::db::open(&dir.join("pm.sqlite"), DB_KEY).unwrap()
    }

    fn new_session(conn: &Connection, scope: &str) -> i64 {
        conn.execute(
            "INSERT INTO conversations(title, project) VALUES ('My chat', NULL)",
            [],
        )
        .unwrap();
        let conv = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chat_sessions(conversation_id, scope, vault_path) VALUES (?1, ?2, ?3)",
            params![conv, scope, format!("vault/chat-{conv}.md")],
        )
        .unwrap();
        conv
    }

    /// A one-leaf segment with a dummy embedding — stands in for the split+embed step so the commit's
    /// DB invariants can be exercised without the sidecar.
    fn segment(turn_id: i64, at: &str, body: &str) -> IndexedSegment {
        let chunk = splitter::Chunk {
            uid: format!("uid-{turn_id}"),
            parent_uid: None,
            kind: splitter::ChunkKind::Leaf,
            heading: None,
            display_content: body.to_string(),
            embed_content: body.to_string(),
            start_offset: 0,
            end_offset: body.len(),
        };
        IndexedSegment {
            turn_id,
            at: at.to_string(),
            chunks: vec![chunk],
            embeddings: vec![vec![0.1f32; DIM]],
        }
    }

    fn plan(conn: &Connection, conv: i64) -> SessionPlan {
        let (document_id, vault_path, scope): (Option<i64>, String, String) = conn
            .query_row(
                "SELECT document_id, vault_path, scope FROM chat_sessions WHERE conversation_id = ?1",
                params![conv],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        let (title, project, created_at): (String, Option<String>, String) = conn
            .query_row(
                "SELECT title, project, created_at FROM conversations WHERE id = ?1",
                params![conv],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        SessionPlan {
            conversation_id: conv,
            document_id,
            vault_path,
            scope,
            title,
            project,
            created_at,
        }
    }

    #[test]
    fn commit_abandons_birth_when_the_conversation_was_deleted_mid_sweep() {
        // Card 7G / M4 fix: index_session reads the plan, releases the lock to embed, then commits here.
        // A delete can land in that window (it does not take the chat-index single-flight). If it does we
        // must NOT birth a documents row — it would be an orphan with no conversation and no FK to reap it.
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");
        // Plan captured while the conversation still exists (document_id NULL ⇒ the birth branch).
        let p = plan(&conn, conv);
        let segs = vec![segment(
            2,
            "2026-06-28T10:00:01.000Z",
            "**You:** hi\n\n**PM:** hello",
        )];

        // The racing delete: remove the conversation (its chat_sessions row cascades away).
        conn.execute("DELETE FROM conversations WHERE id = ?1", params![conv])
            .unwrap();

        let (doc_id, appended, _) =
            commit_session_index(&mut conn, &p, &segs, 2, "2026-06-28T10:00:01.000Z").unwrap();
        assert_eq!(
            doc_id, None,
            "no document is born for a deleted conversation"
        );
        assert_eq!(appended, 0);
        assert_eq!(
            conn.query_row("SELECT count(*) FROM documents", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0,
            "no orphan documents row survives the raced delete",
        );
    }

    #[test]
    fn a_birth_and_an_unarchive_tell_the_mods_and_an_ordinary_append_does_not() {
        // A chat document is a document: its birth is a landing to the mods that read documents
        // (a chat doesn't pass through the two `DOCUMENT_LANDED` emit points), and a new turn on a
        // shelved one takes it off the shelf, which is a landing too. A turn on a document the
        // mods already have adds only chunks.
        use crate::mods::api::events::testing::{record, Noted};
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");
        let notes = record();
        let at = |n: u32| format!("2026-06-28T10:00:0{n}.000Z");

        let p = plan(&conn, conv);
        let (doc_id, _, _) = commit_session_index(
            &mut conn,
            &p,
            &[segment(2, &at(1), "**You:** hi")],
            2,
            &at(1),
        )
        .unwrap();
        let doc_id = doc_id.unwrap();
        assert_eq!(notes.take(), [Noted::Joined(vec![doc_id])]);

        let p = plan(&conn, conv);
        commit_session_index(
            &mut conn,
            &p,
            &[segment(4, &at(2), "**You:** more")],
            4,
            &at(2),
        )
        .unwrap();
        assert_eq!(notes.take(), [], "an append is not a landing");

        // Shelved, then another turn: it comes back, for a general chat as for a project one.
        conn.execute(
            "UPDATE documents SET importance = 'archive' WHERE id = ?1",
            params![doc_id],
        )
        .unwrap();
        let p = plan(&conn, conv);
        commit_session_index(
            &mut conn,
            &p,
            &[segment(6, &at(3), "**You:** again")],
            6,
            &at(3),
        )
        .unwrap();
        assert_eq!(notes.take(), [Noted::Joined(vec![doc_id])]);
        let project = new_project_session(&conn, "Atlas - PM");
        let (importance, _) = append_after(&mut conn, project, Some("archive"), false);
        assert_eq!(importance.as_deref(), Some("high"));
        let noted = notes.take();
        assert_eq!(noted.len(), 2, "its birth, then its return: {noted:?}");
        assert!(matches!(noted[1], Noted::Joined(_)));
    }

    #[test]
    fn first_index_births_chat_document_and_advances_cursor() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");

        let segs = vec![segment(
            2,
            "2026-06-28T10:00:01.000Z",
            "**You:** hi\n\n**PM:** hello",
        )];
        let p = plan(&conn, conv);
        let (doc_id, appended, _) =
            commit_session_index(&mut conn, &p, &segs, 2, "2026-06-28T10:00:01.000Z").unwrap();
        let doc_id = doc_id.expect("a substantive sweep births the document");
        assert_eq!(appended, 1, "one chunk appended");

        // The documents row is born with the chat discriminator + stable identity.
        let (stype, sid, hash): (String, Option<String>, String) = conn
            .query_row(
                "SELECT source_type, source_id, content_hash FROM documents WHERE id = ?1",
                params![doc_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(stype, "chat");
        assert_eq!(sid, Some(chat::source_id(conv)));
        assert_eq!(hash, chat::content_hash(conv));

        // The session is linked to its document and the cursor advanced to the assistant message id.
        let (linked, cursor): (Option<i64>, Option<i64>) = conn
            .query_row(
                "SELECT document_id, last_indexed_turn_id FROM chat_sessions WHERE conversation_id = ?1",
                params![conv],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(linked, Some(doc_id));
        assert_eq!(cursor, Some(2), "cursor = newest indexed turn id");

        // The chunk carries its turn pointer + per-chunk timestamp, and is vector + FTS indexed.
        let (turn, at): (Option<i64>, Option<String>) = conn
            .query_row(
                "SELECT chat_turn_id, chunk_at FROM chunks WHERE document_id = ?1",
                params![doc_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(turn, Some(2));
        assert_eq!(at.as_deref(), Some("2026-06-28T10:00:01.000Z"));
        let leaf_id: i64 = conn
            .query_row(
                "SELECT id FROM chunks WHERE document_id = ?1",
                params![doc_id],
                |r| r.get(0),
            )
            .unwrap();
        let vecs: i64 = conn
            .query_row(
                "SELECT count(*) FROM chunk_vec WHERE rowid = ?1",
                params![leaf_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(vecs, 1, "leaf is vector-indexed");
    }

    #[test]
    fn mirror_title_row_updates_the_indexed_document_and_returns_its_path() {
        // B5-6: a generated/renamed title is copied forward from `conversations.title` onto the linked
        // chat document. Before indexing there is no documents row, so the mirror is a no-op; after
        // indexing it updates `documents.title` (frozen at the birth placeholder) and hands back the
        // vault path whose front-matter still needs the same patch.
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");

        // Not indexed yet ⇒ pure no-op (the JOIN finds no linked document row).
        assert_eq!(mirror_title_row(&conn, conv, "Renamed").unwrap(), None);

        // Index the session: births the documents row, copying the CURRENT conversations.title
        // ("My chat" — the placeholder stand-in) into documents.title, and links document_id.
        let segs = vec![segment(
            2,
            "2026-06-28T10:00:01.000Z",
            "**You:** hi\n\n**PM:** hello",
        )];
        let p = plan(&conn, conv);
        commit_session_index(&mut conn, &p, &segs, 2, "2026-06-28T10:00:01.000Z").unwrap();
        let title_at_birth: String = conn
            .query_row(
                "SELECT d.title FROM documents d JOIN chat_sessions cs ON cs.document_id = d.id \
                 WHERE cs.conversation_id = ?1",
                params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            title_at_birth, "My chat",
            "birth freezes the then-current placeholder title"
        );

        // Mirror a real title: documents.title is updated, and the vault path (general chat ⇒ no
        // importance, unreviewed) is returned for the off-lock front-matter patch.
        let patched = mirror_title_row(&conn, conv, "Quarterly budget review").unwrap();
        assert_eq!(
            patched,
            Some((format!("vault/chat-{conv}.md"), None, false)),
            "hands back the file to patch + its current org scalars"
        );
        let title_after: String = conn
            .query_row(
                "SELECT d.title FROM documents d JOIN chat_sessions cs ON cs.document_id = d.id \
                 WHERE cs.conversation_id = ?1",
                params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            title_after, "Quarterly budget review",
            "the mirror lands on the indexed documents.title"
        );
    }

    #[test]
    fn second_sweep_appends_without_touching_old_chunks() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");

        let p = plan(&conn, conv);
        let (doc_id, _, _) = commit_session_index(
            &mut conn,
            &p,
            &[segment(2, "2026-06-28T10:00:01.000Z", "first")],
            2,
            "2026-06-28T10:00:01.000Z",
        )
        .unwrap();
        let doc_id = doc_id.unwrap();
        let first_chunk_id: i64 = conn
            .query_row(
                "SELECT id FROM chunks WHERE document_id = ?1 AND ordinal = 0",
                params![doc_id],
                |r| r.get(0),
            )
            .unwrap();

        // A later sweep with a new turn-pair appends to the SAME document, continuing ordinals.
        let p2 = plan(&conn, conv); // document_id is now set, so no second row is born
        let (doc_id_2, appended, _) = commit_session_index(
            &mut conn,
            &p2,
            &[segment(4, "2026-06-28T10:05:00.000Z", "second")],
            4,
            "2026-06-28T10:05:00.000Z",
        )
        .unwrap();
        assert_eq!(doc_id_2, Some(doc_id), "same document, not a new one");
        assert_eq!(appended, 1);

        let docs: i64 = conn
            .query_row("SELECT count(*) FROM documents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(docs, 1, "no duplicate chat document");

        // The original chunk is untouched (same id, ordinal 0); the new one continues at ordinal 1.
        let (ordinals, ids): (i64, i64) = conn
            .query_row(
                "SELECT count(*), min(id) FROM chunks WHERE document_id = ?1",
                params![doc_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(ordinals, 2, "both turn-pairs' chunks present");
        assert_eq!(ids, first_chunk_id, "the first chunk's row is preserved");
        let new_ordinal: i64 = conn
            .query_row(
                "SELECT ordinal FROM chunks WHERE document_id = ?1 AND chat_turn_id = 4",
                params![doc_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(new_ordinal, 1, "appended after the existing chunk");

        // The cursor moved to the newest turn.
        let cursor: Option<i64> = conn
            .query_row(
                "SELECT last_indexed_turn_id FROM chat_sessions WHERE conversation_id = ?1",
                params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cursor, Some(4));
    }

    #[test]
    fn a_rebuild_append_does_not_re_evaluate_the_chats_classification() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");

        // Birth the chat document, then archive it (as a user would shelve a chat).
        let p = plan(&conn, conv);
        let (doc_id, _, _) = commit_session_index(
            &mut conn,
            &p,
            &[segment(2, "2026-06-28T10:00:01.000Z", "first")],
            2,
            "2026-06-28T10:00:01.000Z",
        )
        .unwrap();
        let doc_id = doc_id.unwrap();
        conn.execute(
            "UPDATE documents SET importance = 'archive' WHERE id = ?1",
            params![doc_id],
        )
        .unwrap();

        // A REBUILD append (rebuilding = true) must NOT re-evaluate: the row stays archived. rebuild_chat
        // restores the authored classification from the file itself, so a re-eval here would leak an
        // un-archive into the vault on the next rebuild.
        let p_rebuild = plan(&conn, conv);
        let (_, _, reclassified) = commit_session_index_mode(
            &mut conn,
            &p_rebuild,
            &[segment(4, "2026-06-28T10:05:00.000Z", "second")],
            4,
            "2026-06-28T10:05:00.000Z",
            true,
        )
        .unwrap();
        assert!(!reclassified, "a rebuild append never re-evaluates");
        let importance: Option<String> = conn
            .query_row(
                "SELECT importance FROM documents WHERE id = ?1",
                params![doc_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            importance.as_deref(),
            Some("archive"),
            "rebuild leaves the archived bucket untouched"
        );

        // A NORMAL append (the live sweep) DOES re-evaluate an archived general chat back into review.
        let p_live = plan(&conn, conv);
        let (_, _, reclassified) = commit_session_index_mode(
            &mut conn,
            &p_live,
            &[segment(6, "2026-06-28T10:10:00.000Z", "third")],
            6,
            "2026-06-28T10:10:00.000Z",
            false,
        )
        .unwrap();
        assert!(reclassified, "a live append re-evaluates an archived chat");
        let importance: Option<String> = conn
            .query_row(
                "SELECT importance FROM documents WHERE id = ?1",
                params![doc_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            importance, None,
            "the live append un-archived it back into review"
        );
    }

    #[test]
    fn trivial_only_sweep_advances_cursor_without_birthing_a_document() {
        // When every new pair is trivial (skipped from embedding), `index_session` calls commit with an
        // empty segment list but a cursor past the small talk. The cursor must advance (so the chatter is
        // never re-examined) yet no empty document is born.
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");

        let p = plan(&conn, conv);
        let (doc_id, appended, _) =
            commit_session_index(&mut conn, &p, &[], 6, "2026-06-28T10:10:00.000Z").unwrap();
        assert_eq!(doc_id, None, "no document born for a trivial-only sweep");
        assert_eq!(appended, 0);

        let docs: i64 = conn
            .query_row("SELECT count(*) FROM documents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(docs, 0, "no empty chat document created");

        let (linked, cursor): (Option<i64>, Option<i64>) = conn
            .query_row(
                "SELECT document_id, last_indexed_turn_id FROM chat_sessions WHERE conversation_id = ?1",
                params![conv],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(linked, None, "still unlinked");
        assert_eq!(cursor, Some(6), "but the cursor advanced past the chatter");
    }

    /// A project-scoped session: `conversations.project` set (the ORIGIN), `chat_sessions.scope='project'`.
    fn new_project_session(conn: &Connection, project: &str) -> i64 {
        conn.execute(
            "INSERT INTO conversations(title, project) VALUES ('My chat', ?1)",
            params![project],
        )
        .unwrap();
        let conv = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chat_sessions(conversation_id, scope, vault_path) VALUES (?1, 'project', ?2)",
            params![conv, format!("vault/chat-{conv}.md")],
        )
        .unwrap();
        conv
    }

    fn doc_org(conn: &Connection, doc_id: i64) -> (String, Option<String>, bool) {
        conn.query_row(
            "SELECT project, importance, reviewed FROM documents WHERE id = ?1",
            params![doc_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
        )
        .unwrap()
    }

    #[test]
    fn general_chat_is_born_unsorted_for_the_review_queue() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");
        let p = plan(&conn, conv);
        let (doc_id, _, _) = commit_session_index(
            &mut conn,
            &p,
            &[segment(2, "2026-06-28T10:00:01.000Z", "hi")],
            2,
            "2026-06-28T10:00:01.000Z",
        )
        .unwrap();
        let (project, importance, reviewed) = doc_org(&conn, doc_id.unwrap());
        assert_eq!(project, "Unsorted");
        assert_eq!(importance, None, "no importance until the user reviews it");
        assert!(!reviewed, "general chat lands in the review queue");
    }

    #[test]
    fn project_chat_is_born_filed_and_skips_the_review_queue() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_project_session(&conn, "Atlas - PM");
        let p = plan(&conn, conv);
        let (doc_id, _, _) = commit_session_index(
            &mut conn,
            &p,
            &[segment(2, "2026-06-28T10:00:01.000Z", "hi")],
            2,
            "2026-06-28T10:00:01.000Z",
        )
        .unwrap();
        let (project, importance, reviewed) = doc_org(&conn, doc_id.unwrap());
        assert_eq!(project, "Atlas - PM", "auto-linked to its origin project");
        assert_eq!(
            importance.as_deref(),
            Some("high"),
            "most relevant + recent"
        );
        assert!(reviewed, "trusted scope skips the review queue");
    }

    /// Card F append re-evaluation. Helper: birth a chat doc, force it into a `(importance, reviewed)`
    /// state, then append one more substantive turn and return the re-evaluated org.
    fn append_after(
        conn: &mut Connection,
        conv: i64,
        set_importance: Option<&str>,
        set_reviewed: bool,
    ) -> (Option<String>, bool) {
        let p = plan(conn, conv);
        let (doc_id, _, _) = commit_session_index(
            conn,
            &p,
            &[segment(2, "2026-06-28T10:00:01.000Z", "first")],
            2,
            "2026-06-28T10:00:01.000Z",
        )
        .unwrap();
        let doc_id = doc_id.unwrap();
        conn.execute(
            "UPDATE documents SET importance = ?1, reviewed = ?2 WHERE id = ?3",
            params![set_importance, set_reviewed as i64, doc_id],
        )
        .unwrap();
        // A later substantive turn on the now-existing row triggers re-evaluation.
        let p2 = plan(conn, conv);
        commit_session_index(
            conn,
            &p2,
            &[segment(
                4,
                "2026-06-28T10:05:00.000Z",
                "a real discussion now",
            )],
            4,
            "2026-06-28T10:05:00.000Z",
        )
        .unwrap();
        let (_, importance, reviewed) = doc_org(conn, doc_id);
        (importance, reviewed)
    }

    #[test]
    fn append_unarchives_and_requeues_a_general_chat() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");
        let (importance, reviewed) = append_after(&mut conn, conv, Some("archive"), false);
        assert_eq!(importance, None, "un-archived");
        assert!(
            !reviewed,
            "re-opened for review so the new content is re-proposed"
        );
    }

    #[test]
    fn append_unarchives_a_project_chat_back_to_high() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_project_session(&conn, "Atlas - PM");
        let (importance, reviewed) = append_after(&mut conn, conv, Some("archive"), false);
        assert_eq!(
            importance.as_deref(),
            Some("high"),
            "trusted scope returns to high"
        );
        assert!(reviewed, "still skips the queue");
    }

    #[test]
    fn append_requeues_an_already_filed_general_chat() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");
        let (importance, reviewed) = append_after(&mut conn, conv, Some("medium"), true);
        assert_eq!(
            importance.as_deref(),
            Some("medium"),
            "importance preserved"
        );
        assert!(!reviewed, "re-opened for another review pass");
    }

    #[test]
    fn append_leaves_an_active_project_chat_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_project_session(&conn, "Atlas - PM");
        let (importance, reviewed) = append_after(&mut conn, conv, Some("high"), true);
        assert_eq!(importance.as_deref(), Some("high"));
        assert!(reviewed, "already filed correctly — a no-op");
    }

    #[test]
    fn should_run_now_gates_on_idle_sync_rebuild_and_single_flight() {
        let threshold = Duration::from_secs(900);
        // Idle long enough, nothing else running → go.
        assert!(should_run_now(
            Duration::from_secs(1000),
            threshold,
            false,
            false,
            false
        ));
        // Still active (under threshold) → wait.
        assert!(!should_run_now(
            Duration::from_secs(60),
            threshold,
            false,
            false,
            false
        ));
        // A sync is running → defer to it.
        assert!(!should_run_now(
            Duration::from_secs(1000),
            threshold,
            true,
            false,
            false
        ));
        // A rebuild owns the index → defer to it, however idle the user is (#371).
        assert!(!should_run_now(
            Duration::from_secs(1000),
            threshold,
            false,
            true,
            false
        ));
        // A sweep is already in flight → single-flight.
        assert!(!should_run_now(
            Duration::from_secs(1000),
            threshold,
            false,
            false,
            true
        ));
    }

    #[test]
    fn authored_segment_indexes_the_user_turn_only() {
        // Bobby's 2026-07-18 decision: the user's turn is indexed; PM's answer never is (it stays in
        // the transcript only), so the model can't re-ground on its own prior output.
        let pair = chat::TurnPair {
            user: "  what should I name the org?  ".into(),
            assistant: "Atlas.".into(),
            turn_id: 2,
            at: "2026-06-28T10:00:01.000Z".into(),
        };
        let seg = render_authored_segment(&pair);
        assert_eq!(seg, "**You:** what should I name the org?");
        assert!(!seg.contains("**PM:**"));
        assert!(!seg.contains("Atlas."));
    }

    /// Create the vault file at exactly the path `delete_conversation_inner` will compute
    /// (`vault_dir.join(stored vault_path)`), and return that path so the test can assert its removal.
    fn materialise_vault_file(
        conn: &Connection,
        vault_dir: &std::path::Path,
        conv: i64,
    ) -> std::path::PathBuf {
        let stored: String = conn
            .query_row(
                "SELECT vault_path FROM chat_sessions WHERE conversation_id = ?1",
                params![conv],
                |r| r.get(0),
            )
            .unwrap();
        let file = vault_dir.join(stored);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "chat body").unwrap();
        file
    }

    fn count(conn: &Connection, sql: &str, id: i64) -> i64 {
        conn.query_row(sql, params![id], |r| r.get(0)).unwrap()
    }

    #[test]
    fn deleting_an_indexed_chat_purges_document_chunks_vectors_fts_and_vault_file() {
        // The card 7G cascade end-to-end: an indexed chat leaves nothing behind — not the conversation,
        // its messages, its session row, its document, its chunks, the two rowid-keyed mirrors, or its
        // vault file.
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let conv = new_session(&conn, "general");
        conn.execute(
            "INSERT INTO messages(conversation_id, role, content) VALUES (?1,'user','hi'),(?1,'assistant','hello')",
            params![conv],
        )
        .unwrap();

        let segs = vec![segment(
            2,
            "2026-06-28T10:00:01.000Z",
            "**You:** hi\n\n**PM:** hello",
        )];
        let p = plan(&conn, conv);
        let (doc_id, _, _) =
            commit_session_index(&mut conn, &p, &segs, 2, "2026-06-28T10:00:01.000Z").unwrap();
        let doc_id = doc_id.expect("a substantive sweep births the document");

        let vault_dir = dir.path().join("md");
        let file = materialise_vault_file(&conn, &vault_dir, conv);
        assert!(file.exists());

        chat::delete_conversation_inner(&conn, &vault_dir, conv).unwrap();

        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM conversations WHERE id=?1",
                conv
            ),
            0
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM messages WHERE conversation_id=?1",
                conv
            ),
            0
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM chat_sessions WHERE conversation_id=?1",
                conv
            ),
            0
        );
        assert_eq!(
            count(&conn, "SELECT count(*) FROM documents WHERE id=?1", doc_id),
            0
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM chunks WHERE document_id=?1",
                doc_id
            ),
            0
        );
        let vec_total: i64 = conn
            .query_row("SELECT count(*) FROM chunk_vec", [], |r| r.get(0))
            .unwrap();
        let fts_total: i64 = conn
            .query_row("SELECT count(*) FROM chunks_fts", [], |r| r.get(0))
            .unwrap();
        assert_eq!(vec_total, 0, "vector mirror purged");
        assert_eq!(fts_total, 0, "fts mirror purged");
        assert!(!file.exists(), "vault file removed");
    }

    #[test]
    fn deleting_a_not_yet_indexed_conversation_removes_conversation_and_messages() {
        // A brand-new chat that never recorded a turn-pair has no session row and no document; delete must
        // still clear the conversation + its messages and not error on the absent document/file.
        let dir = tempfile::tempdir().unwrap();
        let conn = open_db(dir.path());
        conn.execute(
            "INSERT INTO conversations(title, project) VALUES ('Fresh', NULL)",
            [],
        )
        .unwrap();
        let conv = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO messages(conversation_id, role, content) VALUES (?1,'user','unsent thought')",
            params![conv],
        )
        .unwrap();

        chat::delete_conversation_inner(&conn, &dir.path().join("md"), conv).unwrap();

        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM conversations WHERE id=?1",
                conv
            ),
            0
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM messages WHERE conversation_id=?1",
                conv
            ),
            0
        );
    }

    #[test]
    fn deleting_one_chat_leaves_a_second_chats_chunks_intact() {
        // Deleting one indexed chat must not touch another's document/chunks/vectors.
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_db(dir.path());
        let index_one = |conn: &mut Connection| -> (i64, i64) {
            let conv = new_session(conn, "general");
            let segs = vec![segment(
                2,
                "2026-06-28T10:00:01.000Z",
                "**You:** hi\n\n**PM:** hello",
            )];
            let p = plan(conn, conv);
            let (doc_id, _, _) =
                commit_session_index(conn, &p, &segs, 2, "2026-06-28T10:00:01.000Z").unwrap();
            (conv, doc_id.unwrap())
        };
        let (keep_conv, keep_doc) = index_one(&mut conn);
        let (drop_conv, drop_doc) = index_one(&mut conn);

        chat::delete_conversation_inner(&conn, &dir.path().join("md"), drop_conv).unwrap();

        // The dropped chat is gone...
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM documents WHERE id=?1",
                drop_doc
            ),
            0
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM chunks WHERE document_id=?1",
                drop_doc
            ),
            0
        );
        // ...the kept chat is fully intact: conversation, document, chunk, and both mirrors.
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM conversations WHERE id=?1",
                keep_conv
            ),
            1
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM documents WHERE id=?1",
                keep_doc
            ),
            1
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM chunks WHERE document_id=?1",
                keep_doc
            ),
            1
        );
        let vec_total: i64 = conn
            .query_row("SELECT count(*) FROM chunk_vec", [], |r| r.get(0))
            .unwrap();
        assert_eq!(vec_total, 1, "only the kept chat's vector remains");
    }

    // --- F-11: the launch sweep's vault reconcile ---

    fn reconcile_plan() -> SessionPlan {
        SessionPlan {
            conversation_id: 7,
            document_id: None,
            vault_path: "chat-test-7.md".to_string(),
            scope: "general".to_string(),
            title: "My chat".to_string(),
            project: None,
            created_at: "2026-06-28T10:00:00.000Z".to_string(),
        }
    }

    fn reconcile_pair(turn_id: i64, at: &str, user: &str, assistant: &str) -> chat::TurnPair {
        chat::TurnPair {
            user: user.to_string(),
            assistant: assistant.to_string(),
            turn_id,
            at: at.to_string(),
        }
    }

    #[test]
    fn launch_sweep_reconciles_a_vault_that_trails_its_messages() {
        // F-11: card A appended pair 2 to the vault, but its append for pair 4 failed — pair 4 is live in
        // `messages` and about to be indexed from there. Before F-11 the sweep indexed it yet never wrote it
        // to the file, so a later Rebuild (file = truth) dropped it. The reconcile must re-append the missing
        // pair, and be a pure no-op for the pair already present.
        let dir = tempfile::tempdir().unwrap();
        let cipher = MarkdownCipher::plaintext("v");
        let plan = reconcile_plan();
        let path = dir.path().join(&plan.vault_path);
        let read = |p: &std::path::Path| cipher.decode(&std::fs::read(p).unwrap(), p).unwrap();

        let pairs = vec![
            reconcile_pair(2, "2026-06-28T10:00:01.000Z", "hi", "hello"),
            reconcile_pair(4, "2026-06-28T10:05:00.000Z", "more", "ok"),
        ];

        // Card A's successful append of pair 2 only (pair 4 never made it to the file).
        reconcile_vault_pairs_io(dir.path(), &cipher, &plan, &pairs[..1]).unwrap();
        let before = read(&path);
        assert!(before.contains("<!-- turn 2 ·"));
        assert!(
            !before.contains("<!-- turn 4 ·"),
            "pair 4 is missing from truth — the trailing gap the sweep must close"
        );

        // The launch sweep sees [2, 4] past the cursor and reconciles the file before indexing.
        reconcile_vault_pairs_io(dir.path(), &cipher, &plan, &pairs).unwrap();
        let after = read(&path);
        assert_eq!(
            after.matches("<!-- turn 2 ·").count(),
            1,
            "the already-present pair is not duplicated"
        );
        assert_eq!(
            after.matches("<!-- turn 4 ·").count(),
            1,
            "the missing pair is self-healed into truth exactly once"
        );
        assert!(after.contains("**You:** more") && after.contains("**PM:** ok"));

        // Idempotent: re-running the reconcile appends nothing.
        reconcile_vault_pairs_io(dir.path(), &cipher, &plan, &pairs).unwrap();
        assert_eq!(read(&path), after, "a second reconcile is a pure no-op");
    }

    #[test]
    fn launch_sweep_reconcile_recreates_a_missing_vault_file() {
        // The pathological case: even card A's first append never landed, so there is no file at all. The
        // reconcile must create it with the correct chat front-matter (so a Rebuild reads it as a chat) plus
        // the missing turn — never leave the pair indexed-but-untruthed.
        let dir = tempfile::tempdir().unwrap();
        let cipher = MarkdownCipher::plaintext("v");
        let plan = reconcile_plan();
        let path = dir.path().join(&plan.vault_path);
        assert!(!path.exists(), "no vault file yet");

        let pairs = vec![reconcile_pair(2, "2026-06-28T10:00:01.000Z", "hi", "hello")];
        reconcile_vault_pairs_io(dir.path(), &cipher, &plan, &pairs).unwrap();

        let content = cipher
            .decode(&std::fs::read(&path).unwrap(), &path)
            .unwrap();
        let (fields, body) = ingest::parse_frontmatter(&content).expect("front-matter parses");
        assert_eq!(fields.get("source_type").map(String::as_str), Some("chat"));
        assert_eq!(
            fields.get("chat_scope").map(String::as_str),
            Some("general")
        );
        assert_eq!(
            fields.get("chat_conversation_id").map(String::as_str),
            Some("7")
        );
        assert!(body.contains("**You:** hi") && body.contains("**PM:** hello"));
    }

    /// A store with a document engine made of rules: a text's vector counts its words, so texts that
    /// share words are near each other, and four characters are a token.
    fn world() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), DB_KEY);
        state.sidecar.answer_with(|method, params| {
            let texts = || params["texts"].as_array().unwrap().iter();
            match method {
                "count_tokens" => serde_json::json!({
                    "counts": texts().map(|t| t.as_str().unwrap().len() / 4 + 1).collect::<Vec<_>>(),
                }),
                "embed" => serde_json::json!({
                    "vectors": texts().map(|t| words_vector(t.as_str().unwrap())).collect::<Vec<_>>(),
                }),
                _ => serde_json::json!({}),
            }
        });
        (dir, state)
    }

    fn words_vector(text: &str) -> Vec<f32> {
        let mut v = vec![0.0f32; DIM];
        for word in crate::fts_segment::fts_tokens(&text.to_lowercase()) {
            let at = word
                .bytes()
                .fold(7usize, |h, b| (h * 31 + b as usize) % DIM);
            v[at] += 1.0;
        }
        let length = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1.0);
        v.iter().map(|x| x / length).collect()
    }

    fn gateway(state: &AppState) -> ModelGateway<'_> {
        let embedder = registry::active_embedder();
        let reranker = registry::reranker_for(&embedder);
        ModelGateway::new(&state.sidecar, embedder, reranker)
    }

    /// A chat whose turns are indexed as PM did before 2026-07-18, each with its answer.
    fn chat_with_answers_indexed(state: &AppState, turns: &[(&str, &str)]) -> (i64, i64) {
        let conv = new_session(&state.conn().unwrap(), "general");
        say(state, conv, turns);
        let pairs = chat::completed_turn_pairs_after(&state.conn().unwrap(), conv, None).unwrap();
        let gateway = gateway(state);
        let segments: Vec<IndexedSegment> = pairs
            .iter()
            .map(|pair| {
                let body = format!("**You:** {}\n\n**PM:** {}", pair.user, pair.assistant);
                let seed = format!("{}:{}", chat::content_hash(conv), pair.turn_id);
                let chunks = ingest::split_document(&gateway, &body, "My chat", &seed).unwrap();
                let embeddings = gateway
                    .embed_documents(&ingest::leaf_embed_texts(&chunks))
                    .unwrap();
                IndexedSegment {
                    turn_id: pair.turn_id,
                    at: pair.at.clone(),
                    chunks,
                    embeddings,
                }
            })
            .collect();
        let mut conn = state.conn().unwrap();
        let plan = plan(&conn, conv);
        let last = pairs.last().unwrap();
        let (doc, ..) =
            commit_session_index(&mut conn, &plan, &segments, last.turn_id, &last.at).unwrap();
        (conv, doc.unwrap())
    }

    fn say(state: &AppState, conv: i64, turns: &[(&str, &str)]) {
        let conn = state.conn().unwrap();
        for (user, answer) in turns {
            conn.execute(
                "INSERT INTO messages(conversation_id, role, content) \
                 VALUES (?1, 'user', ?2), (?1, 'assistant', ?3)",
                params![conv, user, answer],
            )
            .unwrap();
        }
    }

    fn file(state: &AppState, title: &str, text: &str) {
        let conn = state.conn().unwrap();
        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash) VALUES (?1, ?1, ?1)",
            params![title],
        )
        .unwrap();
        let doc = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chunks(document_id, ordinal, content, char_count) VALUES (?1, 0, ?2, 1)",
            params![doc, text],
        )
        .unwrap();
        let id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chunk_vec(rowid, embedding) VALUES (?1, ?2)",
            params![id, ingest::embedding_blob(&words_vector(text))],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
            params![id, text],
        )
        .unwrap();
    }

    /// What a question finds, with the filter an answer sets or without it.
    fn found(state: &AppState, asked: &str, k: usize, for_an_answer: bool) -> Vec<String> {
        use crate::retrieval::{retrieve, Filters, RetrieveQuery, Strategy};
        let query = RetrieveQuery {
            text: asked,
            embedding: &words_vector(asked),
            k,
            filters: Filters {
                echoes_of: for_an_answer
                    .then(|| asked.to_owned())
                    .into_iter()
                    .collect(),
                ..Default::default()
            },
            strategy: Strategy::HybridRrf,
        };
        retrieve(&state.conn().unwrap(), &query, None)
            .unwrap()
            .into_iter()
            .map(|c| c.content)
            .collect()
    }

    /// What of a chat is in each of the three tables a search reads.
    fn indexed(state: &AppState, doc: i64) -> (Vec<(i64, String)>, i64, i64) {
        let conn = state.conn().unwrap();
        let chunks = conn
            .prepare("SELECT ordinal, content FROM chunks WHERE document_id = ?1 ORDER BY ordinal")
            .unwrap()
            .query_map(params![doc], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        let rows = |table: &str| {
            conn.query_row(
                &format!("SELECT count(*) FROM {table} WHERE rowid IN (SELECT id FROM chunks WHERE document_id = ?1 AND kind = 'leaf')"),
                params![doc],
                |r| r.get(0),
            )
            .unwrap()
        };
        let (vectors, words) = (rows("chunk_vec"), rows("chunks_fts"));
        (chunks, vectors, words)
    }

    fn all_rows(state: &AppState, table: &str) -> i64 {
        let conn = state.conn().unwrap();
        conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn a_question_asked_twice_gets_the_document_both_times() {
        let question = "When does the lease of the workshop end?";
        let document = "Lease of the workshop. It ends on the last day of March.";
        let (_dir, state) = world();
        file(&state, "Lease", document);
        assert_eq!(found(&state, question, 1, true), [document]);

        // Asked in an earlier PM, which indexed its wrong answer: that is what comes back.
        chat_with_answers_indexed(
            &state,
            &[(question, "The lease of the workshop does end in June.")],
        );
        assert_ne!(found(&state, question, 1, true), [document]);

        let done = clear_indexed_answers(&state).unwrap();
        assert_eq!((done.turns, done.failed), (1, 0));
        assert_eq!(found(&state, question, 1, true), [document]);

        // And however often it is asked from now on, in as many chats.
        for _ in 0..3 {
            let conv = new_session(&state.conn().unwrap(), "general");
            say(&state, conv, &[(question, "It ends in March.")]);
            index_session(&state, conv, false).unwrap();
        }
        assert_eq!(found(&state, question, 1, true), [document]);

        // The old chat is still found by what was asked in it.
        let searched = found(&state, "workshop lease end", 6, false);
        let turn = format!("**You:** {question}");
        assert_eq!(searched.iter().filter(|c| **c == turn).count(), 4);
        assert!(found(&state, question, 6, false).contains(&turn));
    }

    #[test]
    fn clearing_old_answers_leaves_every_question_in_its_place_and_runs_once() {
        let long = |of: &str| format!("{of} is a word of the answer.\n\n").repeat(120);
        let (_dir, state) = world();
        let (conv, doc) = chat_with_answers_indexed(
            &state,
            &[
                ("What did the surveyor say?", "Nothing yet."),
                ("And the roof?", &long("Slate")),
                ("Who paid the deposit in the end?", "You did."),
            ],
        );
        // A turn this PM indexed already, which has nothing to clear.
        say(
            &state,
            conv,
            &[("Remind me of the surveyor's name", "Marsh.")],
        );
        index_session(&state, conv, false).unwrap();
        assert!(
            indexed(&state, doc).0.len() > 5,
            "the long answer is in pieces"
        );
        let cursor = |state: &AppState| -> i64 {
            let conn = state.conn().unwrap();
            conn.query_row("SELECT last_indexed_turn_id FROM chat_sessions", [], |r| {
                r.get(0)
            })
            .unwrap()
        };
        let before = cursor(&state);

        let done = clear_indexed_answers(&state).unwrap();
        assert_eq!((done.sessions, done.turns, done.chunks), (1, 3, 3));
        let (chunks, vectors, words) = indexed(&state, doc);
        let said: Vec<&str> = chunks.iter().map(|(_, c)| c.as_str()).collect();
        assert_eq!(
            said,
            [
                "**You:** What did the surveyor say?",
                "**You:** And the roof?",
                "**You:** Who paid the deposit in the end?",
                "**You:** Remind me of the surveyor's name",
            ],
            "in the order they were said"
        );
        assert_eq!((vectors, words), (4, 4));
        // Nothing is left behind of the chunks that went.
        assert_eq!(all_rows(&state, "chunk_vec"), 4);
        assert_eq!(all_rows(&state, "chunks_fts"), 4);
        assert_eq!(cursor(&state), before, "nothing is indexed twice for it");
        let kept: i64 = {
            let conn = state.conn().unwrap();
            conn.query_row("SELECT count(*) FROM messages", [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(kept, 8, "the conversation itself is untouched");

        // Done for this store: a later launch doesn't look again.
        chat_with_answers_indexed(&state, &[("Is it dry?", "Yes.")]);
        assert_eq!(clear_indexed_answers(&state).unwrap().sessions, 0);
    }

    #[test]
    fn a_chat_whose_answers_could_not_be_cleared_is_tried_again() {
        let (_dir, state) = world();
        let (_, doc) = chat_with_answers_indexed(&state, &[("Is it dry?", "Bone dry.")]);
        state.sidecar.answer_with(|method, params| match method {
            "count_tokens" => {
                let n = params["texts"].as_array().unwrap().len();
                serde_json::json!({ "counts": vec![1; n] })
            }
            // Too few vectors, so the embedding is refused.
            _ => serde_json::json!({ "vectors": [] }),
        });
        let before = indexed(&state, doc);
        assert_eq!(clear_indexed_answers(&state).unwrap().failed, 1);
        assert_eq!(indexed(&state, doc), before, "it stays findable meanwhile");
        let conn = state.conn().unwrap();
        assert!(crate::db::get_setting(&conn, ANSWERS_CLEARED_KEY)
            .unwrap()
            .is_none());
    }

    #[test]
    fn a_turn_that_changed_while_it_was_embedded_is_passed_over() {
        let (_dir, state) = world();
        let (conv, doc) = chat_with_answers_indexed(&state, &[("Is it dry?", "Bone dry.")]);
        let mut conn = state.conn().unwrap();
        let (pairs, old): (Vec<_>, Vec<_>) = turns_with_answers(&conn, conv, doc)
            .unwrap()
            .into_iter()
            .unzip();
        let segments = [segment(pairs[0].turn_id, "2026-06-28T10:00:01.000Z", "x")];
        ingest::clear_document_chunks(&conn, doc).unwrap();
        assert_eq!(
            replace_turns(&mut conn, doc, &old, &segments).unwrap(),
            (0, 0)
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM chunks WHERE document_id = ?1",
                doc
            ),
            0,
            "a chat that is gone doesn't get chunks back"
        );
    }
}
