// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The store: one bundled SQLite connection that is encrypted (SQLCipher /
//! AES-256), vector-capable (sqlite-vec), and keyword-capable (FTS5). Nothing
//! here links against a system SQLite — it is all vendored, so Windows and Mac
//! builds are one command (spec §6, §8.7).

mod migrations;
pub(crate) use migrations::newest_store;

use std::path::Path;
use std::sync::Once;

use rusqlite::config::DbConfig;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};

use crate::error::{Error, Result};

/// Read a value from the `settings` key/value table.
pub fn get_setting(conn: &Connection, key: &str) -> Result<Option<String>> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        params![key],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(Error::from)
}

/// Read a `settings` value stored as an RFC3339 timestamp, as UTC. Missing, unreadable, and
/// unparseable all read as `None` — the scheduler callers treat "no valid stamp" as "never ran".
pub fn get_setting_time(conn: &Connection, key: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    get_setting(conn, key)
        .ok()
        .flatten()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok())
        .map(|d| d.with_timezone(&chrono::Utc))
}

/// Upsert a value into the `settings` key/value table.
pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO settings(key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// Remove a key from the `settings` table (a no-op if it isn't present).
pub fn delete_setting(conn: &Connection, key: &str) -> Result<()> {
    conn.execute("DELETE FROM settings WHERE key = ?1", params![key])?;
    Ok(())
}

/// Read a boolean `settings` value stored as `"true"`/`"false"`, using `default` when the key is
/// absent or holds anything else. The one true reader for the on/off toggles that used to hand-roll
/// `== Some("true")` at each call site.
pub fn get_bool(conn: &Connection, key: &str, default: bool) -> Result<bool> {
    Ok(match get_setting(conn, key)?.as_deref() {
        Some("true") => true,
        Some("false") => false,
        _ => default,
    })
}

/// Persist a boolean `settings` value as `"true"`/`"false"` — the writer paired with [`get_bool`],
/// replacing the hand-rolled `if enabled { "true" } else { "false" }` sites.
pub fn set_bool(conn: &Connection, key: &str, value: bool) -> Result<()> {
    set_setting(conn, key, if value { "true" } else { "false" })
}

/// Settings key for the indexing-speed preference: "fast" (default, max throughput) or "gentle"
/// (paced so a low-end machine stays usable while it indexes in the background).
pub const INDEXING_SPEED_KEY: &str = "indexing_speed";

/// Pause (ms) inserted after each indexed file in "gentle" mode, so embedding doesn't pin the CPU
/// continuously. A balance: enough idle for the machine to stay responsive, not so much that a large
/// index never finishes. "fast" inserts no pause.
const GENTLE_INDEX_PAUSE_MS: u64 = 250;

/// Embedding batch cap in "gentle" mode: the sidecar embeds at most this many chunks per forward
/// pass, bounding peak activation memory so indexing on a low-memory machine doesn't spike RAM.
/// Also the floor of [`embed_batch_for_ram`] — gentle is never larger than what fast would pick.
const GENTLE_EMBED_BATCH: usize = 8;

/// The largest batch "fast" mode will ever ask for.
///
/// This is a measured ceiling, not a memory budget. On a 24-core CPU, embedding throughput for
/// `bge-small` is flat from a batch of 8 to 32 (~15-16 chunks/s) and then *falls* — 64 and 128
/// measured 11-14 chunks/s. A bigger batch buys nothing on CPU, where the matmul already has every
/// core; it only enlarges the single biggest tensor in flight. fastembed's own default is 256,
/// which is a GPU-shaped number: it costs a 256 x 12 x 512 x 512 fp32 attention tensor — exactly
/// 3 GiB — to run slower than a batch of 32.
const MAX_EMBED_BATCH: usize = 32;

/// RAM (GiB) at or above which a machine gets the full [`MAX_EMBED_BATCH`].
const AMPLE_RAM_GB: f64 = 8.0;

/// RAM (GiB) at or above which a machine gets the middle rung.
const MODEST_RAM_GB: f64 = 4.0;

/// The index-time embedding batch for a machine with `total_ram_gb` of RAM.
///
/// Peak activation scales linearly with the batch — for `bge-small` (12 heads, a 512-token window,
/// fp32) it is almost exactly `batch x 12 MiB`, so the ladder below spends 96 MiB / 192 MiB /
/// 384 MiB. Pure so the ladder is testable without a machine to read; `None` (a platform that won't
/// report its RAM) takes the smallest rung, because the failure that matters is being too greedy on
/// a small machine, not too shy on a large one.
pub fn embed_batch_for_ram(total_ram_gb: Option<f64>) -> usize {
    match total_ram_gb {
        Some(gb) if gb >= AMPLE_RAM_GB => MAX_EMBED_BATCH,
        Some(gb) if gb >= MODEST_RAM_GB => MAX_EMBED_BATCH / 2,
        _ => GENTLE_EMBED_BATCH,
    }
}

/// The machine's total RAM, read once. Physical memory doesn't change while the app runs, and
/// [`indexing_embed_batch`] is deliberately re-read between files, so this must not become a
/// `/proc/meminfo` parse per document.
static TOTAL_RAM_GB: std::sync::OnceLock<Option<f64>> = std::sync::OnceLock::new();

/// How long indexing should pause between files for the current speed setting (0 unless "gentle", or
/// while power saving is on).
/// Cheap to read, so callers re-read it between files — flipping Fast/Gentle then takes effect on
/// the very next file, even partway through a sync.
pub fn indexing_pause_ms(conn: &Connection) -> u64 {
    if crate::power_saving::on(crate::power_saving::Save::Files) {
        return GENTLE_INDEX_PAUSE_MS;
    }
    match get_setting(conn, INDEXING_SPEED_KEY) {
        Ok(Some(v)) if v == "gentle" => GENTLE_INDEX_PAUSE_MS,
        _ => 0,
    }
}

/// The index-time embedding batch cap for the current speed setting. Read alongside
/// [`indexing_pause_ms`]; the Drive path re-reads it per item, so a mid-sync flip takes effect on
/// the next one.
///
/// Always `Some`. This used to hand "fast" mode `None`, meaning "whatever the embedder likes" —
/// which was fastembed's default of 256 and a 3 GiB attention tensor that onnxruntime's arena then
/// kept for the life of the sidecar. Nothing about that was a decision anyone made; it was a
/// library default inherited by omission. "Fast" now means the largest batch that is actually
/// fastest ([`embed_batch_for_ram`]), which is both smaller and quicker.
pub fn indexing_embed_batch(conn: &Connection) -> Option<usize> {
    if crate::power_saving::on(crate::power_saving::Save::Files) {
        return Some(GENTLE_EMBED_BATCH);
    }
    match get_setting(conn, INDEXING_SPEED_KEY) {
        Ok(Some(v)) if v == "gentle" => Some(GENTLE_EMBED_BATCH),
        _ => Some(embed_batch_for_ram(
            *TOTAL_RAM_GB.get_or_init(crate::hardware::total_ram_gb),
        )),
    }
}

/// The `settings` key holding the retrieval-config stamp (spec §21.4). One JSON row capturing
/// the index-time config that produced this vault's index.
const RETRIEVAL_STAMP_KEY: &str = "retrieval_config";

/// The retrieval-config stamp recorded for this vault, if any. `None` for a vault indexed
/// before stamping existed (pre-PR-1) or one whose stamp can't be parsed — both treated as a
/// mismatch by the caller, so the user is offered a one-time Rebuild.
pub fn get_retrieval_stamp(
    conn: &Connection,
) -> Result<Option<crate::retrieval_config::RetrievalConfig>> {
    match get_setting(conn, RETRIEVAL_STAMP_KEY)? {
        Some(json) => Ok(serde_json::from_str(&json).ok()),
        None => Ok(None),
    }
}

/// Record the retrieval-config stamp for this vault — written when an empty store takes its first
/// document ([`stamp_new_store`]) or after a Rebuild, so the stored index and the stamp always
/// describe the same pipeline.
pub fn set_retrieval_stamp(
    conn: &Connection,
    cfg: &crate::retrieval_config::RetrievalConfig,
) -> Result<()> {
    let json = serde_json::to_string(cfg)
        .map_err(|e| Error::Other(format!("encode retrieval stamp: {e}")))?;
    set_setting(conn, RETRIEVAL_STAMP_KEY, &json)
}

/// The `settings` key of a Rebuild's crash-resume marker: written before the Rebuild's first
/// destructive statement and cleared only when it succeeds, so a non-empty value means a Rebuild is
/// running or stopped part-way. `commands::archivist` owns it; [`stamp_new_store`] reads it.
pub(crate) const REBUILD_PENDING_KEY: &str = "rebuild_pending";

/// Stamp the index current as an EMPTY store takes its first document (#1206). Called by
/// `ingest::insert_document_row`, the one INSERT every path that creates a document goes through
/// (a hand import, a connector's index-only item, a chat, a note), inside the caller's transaction,
/// so the stamp commits or rolls back with the row.
///
/// Sound because nothing in an empty store was built by another config: this document is the whole
/// index, and this build made it with the store's own embedder. Without it only a hand import into
/// an empty store stamped, so a store whose first document came any other way read as needing a
/// Rebuild from the start. A store that already holds documents is never stamped here (an old
/// pre-stamp store must keep its prompt), and neither is one a Rebuild still owes: its wipe arm
/// empties the store and re-inserts, and the stamp is `commands::rebuild_passes`' to write once both
/// phases finish clean, so a Rebuild that stops part-way keeps its prompt.
pub(crate) fn stamp_new_store(conn: &Connection) -> Result<()> {
    let rebuild_owed = get_setting(conn, REBUILD_PENDING_KEY)?.is_some_and(|m| !m.is_empty());
    if rebuild_owed {
        return Ok(());
    }
    let current = crate::retrieval_config::RetrievalConfig::current_for(&selected_embedder(conn)?);
    set_retrieval_stamp(conn, &current)
}

/// The `settings` key naming the vault's embedder (seeded by migration v2; chosen at onboarding).
const EMBEDDING_MODEL_KEY: &str = "embedding_model";
/// The `settings` key for the query-time reranking toggle (absent ⇒ on).
const RERANKING_ENABLED_KEY: &str = "reranking_enabled";

/// The embedder this vault indexes with — its stored id resolved against the registry, falling
/// back to the English default for an unset/unknown value. Per-vault and **index-time**: changing
/// it (PR 3) re-embeds the vault.
pub fn selected_embedder(conn: &Connection) -> Result<crate::registry::ModelEntry> {
    Ok(match get_setting(conn, EMBEDDING_MODEL_KEY)? {
        Some(id) => crate::registry::embedder_or_default(&id),
        None => crate::registry::active_embedder(),
    })
}

/// Record the vault's embedder selection. Stores **only** the canonical model id — the physical
/// `embedding_dim` is owned by [`ensure_vec_dim`] (the thing that actually resizes the vector
/// table), so a selection that hasn't been re-indexed yet can never desync the recorded width from
/// the real one. Caller validates the id is selectable first.
pub fn set_selected_embedder(conn: &Connection, id: &str) -> Result<()> {
    let e = crate::registry::embedder_or_default(id);
    set_setting(conn, EMBEDDING_MODEL_KEY, e.id)
}

/// Whether query-time reranking is on. Default **true** (absent, or anything but `"false"`, ⇒ on),
/// so existing vaults get reranking after upgrade without needing a settings write.
pub fn reranking_enabled(conn: &Connection) -> Result<bool> {
    Ok(get_setting(conn, RERANKING_ENABLED_KEY)?.as_deref() != Some("false"))
}

/// Turn query-time reranking on or off (stateless — never triggers a Rebuild).
pub fn set_reranking(conn: &Connection, enabled: bool) -> Result<()> {
    set_bool(conn, RERANKING_ENABLED_KEY, enabled)
}

/// The `settings` key for the retrieval depth `k` — how many fused candidates survive to the
/// reranker (card 7H). Query-time and stateless (like reranking): changing it never re-indexes.
const RETRIEVAL_K_KEY: &str = "retrieval_k";

/// Smallest / largest retrieval depth the user can set. Mirrors the bounds the Retrieval-explain
/// panel clamps to; 1 keeps at least one candidate, 50 caps the reranker's workload.
pub const RETRIEVAL_K_MIN: usize = 1;
pub const RETRIEVAL_K_MAX: usize = 50;

/// The retrieval depth `k` this vault uses — the number of fused candidates that reach the
/// reranker (and, after it, the model). Absent/invalid ⇒ [`crate::retrieval::DEFAULT_TOP_K`], so an
/// upgraded vault behaves exactly as before until the user tunes it. Always clamped to
/// `[RETRIEVAL_K_MIN, RETRIEVAL_K_MAX]` so a hand-edited setting can't widen the pool unbounded.
pub fn retrieval_k(conn: &Connection) -> usize {
    get_setting(conn, RETRIEVAL_K_KEY)
        .ok()
        .flatten()
        .and_then(|v| v.parse::<usize>().ok())
        .map(|k| k.clamp(RETRIEVAL_K_MIN, RETRIEVAL_K_MAX))
        .unwrap_or(crate::retrieval::DEFAULT_TOP_K)
}

/// Set the retrieval depth `k`, clamped to `[RETRIEVAL_K_MIN, RETRIEVAL_K_MAX]`. Stateless — the
/// effect lands on the next query, no Rebuild.
pub fn set_retrieval_k(conn: &Connection, k: usize) -> Result<()> {
    let k = k.clamp(RETRIEVAL_K_MIN, RETRIEVAL_K_MAX);
    set_setting(conn, RETRIEVAL_K_KEY, &k.to_string())
}

/// The confidence-gate DEFAULT threshold — the minimum top-rerank score for PM to treat retrieved
/// sources as authoritative: the line of the reranker this vault searches with
/// ([`crate::registry::weak_below`]). Applied when the setting is ABSENT, so the gate is ON by default
/// for every vault; a below-threshold top score makes PM hedge instead of fabricating around a weak
/// match. A dev can override the value or disable the gate entirely (see the control in Developer
/// mode); nothing else exposes it.
pub fn default_confidence_threshold(conn: &Connection) -> f32 {
    let embedder = selected_embedder(conn).unwrap_or_else(|_| crate::registry::active_embedder());
    crate::registry::weak_below(&crate::registry::reranker_for(&embedder))
}

/// The stored sentinel that DISABLES the gate — deliberately distinct from an absent row, which means
/// "use the default". Written by the Developer-mode control when the gate is toggled off.
const CONFIDENCE_GATE_OFF: &str = "off";

/// The `settings` key for the confidence-gate threshold.
const RETRIEVAL_CONFIDENCE_THRESHOLD_KEY: &str = "retrieval_confidence_threshold";

/// The EFFECTIVE confidence-gate threshold, or `None` when the gate is disabled. Resolution:
/// - absent -> [`default_confidence_threshold`] — the gate is ON by default;
/// - the `"off"` sentinel -> `None` — a dev has explicitly disabled it;
/// - a finite number -> `Some(n)` — a dev override;
/// - anything else (garbage / non-finite) -> [`default_confidence_threshold`] — never silently drop the
///   safety gate.
///
/// When it returns a value, a retrieval whose TOP rerank score falls below it swaps in the
/// low-confidence grounding instruction so PM hedges instead of grounding on a weak match. Query-time
/// and stateless (like `retrieval_k` / reranking): changing it never re-indexes. Only meaningful when
/// reranking is on, since that is where the score comes from.
pub fn retrieval_confidence_threshold(conn: &Connection) -> Option<f32> {
    match get_setting(conn, RETRIEVAL_CONFIDENCE_THRESHOLD_KEY)
        .ok()
        .flatten()
    {
        None => Some(default_confidence_threshold(conn)),
        Some(v) if v.as_str() == CONFIDENCE_GATE_OFF => None,
        Some(v) => Some(
            v.parse::<f32>()
                .ok()
                .filter(|t| t.is_finite())
                .unwrap_or_else(|| default_confidence_threshold(conn)),
        ),
    }
}

/// Set the confidence gate. `Some(finite n)` -> the gate is ON at `n`; `None` (or a non-finite value)
/// -> the gate is OFF (writes the [`CONFIDENCE_GATE_OFF`] sentinel, NOT a delete — an absent row means
/// "use the default", a different state). Stateless — the effect lands on the next query, no Rebuild.
pub fn set_retrieval_confidence_threshold(conn: &Connection, threshold: Option<f32>) -> Result<()> {
    match threshold.filter(|t| t.is_finite()) {
        Some(t) => set_setting(conn, RETRIEVAL_CONFIDENCE_THRESHOLD_KEY, &t.to_string()),
        None => set_setting(
            conn,
            RETRIEVAL_CONFIDENCE_THRESHOLD_KEY,
            CONFIDENCE_GATE_OFF,
        ),
    }
}

/// The **live** vector width of this vault's `chunk_vec`, read from the table's own DDL. Migration
/// v2 creates it at `float[384]`; a multilingual vault is drop+recreated to a wider column by
/// [`ensure_vec_dim`] at re-index time, so this reflects the *current physical* width — the source
/// of truth the ingest dimension-guard and the resize check both read. We parse the `sqlite_master`
/// DDL rather than trust the `embedding_dim` setting so the two can never silently disagree.
pub fn vec0_dim(conn: &Connection) -> Result<usize> {
    let sql: String = conn.query_row(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chunk_vec'",
        [],
        |row| row.get(0),
    )?;
    parse_vec_width(&sql)
        .ok_or_else(|| Error::Other(format!("could not read chunk_vec vector width from: {sql}")))
}

/// Pull the `N` out of a vec0 column declaration `... float[N] ...` — case- and whitespace-
/// tolerant, no `regex` dependency. Pure so it can be unit-tested against the exact DDL sqlite-vec
/// round-trips into `sqlite_master` (which may differ from the `CREATE` string we wrote).
fn parse_vec_width(ddl: &str) -> Option<usize> {
    let lower = ddl.to_ascii_lowercase();
    let start = lower.find("float[")? + "float[".len();
    let rest = &ddl[start..];
    let end = rest.find(']')?;
    rest[..end].trim().parse::<usize>().ok()
}

/// Resize `chunk_vec` to `target` by drop+recreate — the destructive heart of PR 3's re-index that
/// deliberately is **not** an additive migration (a vec0 column's width is fixed at creation; you
/// cannot `ALTER` it, and a migration would wrongly fire for every vault, English ones included).
/// Called only when the table is **empty**: from [`crate::commands::set_vault_embedder`] on a
/// brand-new vault, and from `ingest::rebuild` after it has cleared the store. A no-op when the
/// width already matches, so callers can invoke it unconditionally.
///
/// Safety: refuses to drop a **non-empty** `chunk_vec` (that would silently lose vectors with no
/// rebuild) — the caller clears chunks first. The drop+recreate and the `embedding_dim` mirror
/// update run in one transaction, so a crash can never leave the vault with no `chunk_vec`. This is
/// the **sole writer** of `embedding_dim` (the human-readable mirror of the physical width).
pub fn ensure_vec_dim(conn: &Connection, target: usize) -> Result<()> {
    if vec0_dim(conn)? == target {
        return Ok(());
    }
    let rows: i64 = conn.query_row("SELECT count(*) FROM chunk_vec", [], |r| r.get(0))?;
    if rows > 0 {
        return Err(Error::Other(format!(
            "refusing to resize a populated vector index ({rows} vectors) to {target}-d; clear the \
             index first (this is what the Re-index flow does)"
        )));
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(&format!(
        "DROP TABLE chunk_vec; \
         CREATE VIRTUAL TABLE chunk_vec USING vec0(embedding float[{target}]);"
    ))?;
    set_setting(&tx, "embedding_dim", &target.to_string())?;
    tx.commit()?;
    Ok(())
}

/// Distinct project labels across all documents, alphabetical. The one query
/// behind the review picker, the proposal prompts' "existing projects" list, and
/// per-project proposals — kept here so those callers can't drift apart.
pub fn distinct_projects(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT DISTINCT project FROM documents ORDER BY project")?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

static REGISTER_VEC: Once = Once::new();

/// Register the sqlite-vec extension as an auto-extension so every connection
/// opened afterwards in this process gets the `vec0` virtual table. This is
/// static linkage — no dynamic `.dll`/`.so` loading.
// A single, audited FFI cast (sqlite-vec's init fn → the auto-extension fn pointer).
// Spelling out the transmute's types would couple this to rusqlite's internal
// libsqlite3-sys type paths, which is more fragile than the cast itself.
#[allow(clippy::missing_transmute_annotations)]
fn register_sqlite_vec() {
    REGISTER_VEC.call_once(|| unsafe {
        rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute(
            sqlite_vec::sqlite3_vec_init as *const (),
        )));
    });
}

/// The message [`open`] reports for a genuine, non-transient open failure — a wrong key or a
/// corrupt file, as opposed to a recoverable transient lock / disk-I/O error, which get distinct
/// messages (see the error-code mapping in [`open_keyed`]). This one is deterministic: the store
/// will never open, so it — and ONLY it — is what the boot-error "Start fresh" recovery keys on
/// before it puts an unreadable vault aside (`wipe::reset_after_open_error`). Sharing the literal
/// keeps the two in lockstep so a message tweak can never silently arm that for a transient
/// failure (or disarm it for a real brick).
pub const WRONG_KEY_OR_CORRUPT_MSG: &str = "could not open database (wrong key or corrupt file)";

/// What [`open`] says, as a [`crate::error::VaultFaultCode::NewerStore`] fault, for a store whose
/// `user_version` is past this build's migrations (INVARIANTS.md I-28). Deliberately shares no words
/// with [`WRONG_KEY_OR_CORRUPT_MSG`]: the "Start fresh" gate keys on that literal, and a newer store
/// is healthy data that must never reach it.
pub const NEWER_STORE_MSG: &str =
    "This data was written by a newer version of PM. Update PM to open it.";

/// Open the encrypted store, unlock it with the raw 256-bit key, and bring the
/// schema up to date. Returns an error if the key is wrong or the file is
/// corrupt, and refuses, writing nothing, a store a newer PM wrote.
pub fn open(path: &Path, key: &str) -> Result<Connection> {
    let conn = open_keyed(path, key)?;
    migrations::run(&conn)?;
    apply_wipe_on_delete(&conn, get_bool(&conn, WIPE_ON_DELETE_KEY, true)?)?;
    crate::marks::start(&conn)?;
    // What couldn't be moved waits for the next time: it is no reason not to open the store.
    if let Err(e) = crate::assistant::memories::move_waiting(&conn) {
        eprintln!("PM: couldn't ask about what waited in preferences: {e}");
    }
    Ok(conn)
}

/// `settings` key of "Wipe deleted data" (Settings > Data & Security): `"true"` or `"false"`, on
/// when absent. Per vault, in the store's own `settings`.
pub const WIPE_ON_DELETE_KEY: &str = "wipe_on_delete";

/// `settings` key that says deleted words are still in the keyword index: set by the trigger below,
/// cleared by [`wipe_step`]. In the store, so a quit or a crash doesn't forget.
const WORDS_DUE_KEY: &str = "wipe_words_due";

/// `settings` key: when a merge of the keyword index last started (RFC 3339). Absent, the store has
/// never been swept, so one is due: it may hold what was deleted before this, or with wiping off.
const MERGE_STARTED_KEY: &str = "wipe_words_merge_started";

/// `settings` key: chunks deleted since a merge last finished, counted by the trigger below. A merge
/// cut short leaves the count alone.
const WORDS_DELETED_KEY: &str = "wipe_words_deleted";

/// How long after one merge starts before the next may. A merge writes the whole index again,
/// however little was deleted, so a file saved over and over must not buy one a minute.
const MERGE_GAP: chrono::Duration = chrono::Duration::hours(1);

/// A merge doesn't wait out [`MERGE_GAP`] once one chunk in this many has been deleted. A share and
/// not a count, so that what a merge writes stays in proportion to what was deleted.
const MERGE_SHARE: i64 = 10;

/// Forget that the store was ever swept, so the next turn merges whatever is there.
pub(crate) fn sweep_again(conn: &Connection) -> Result<()> {
    delete_setting(conn, MERGE_STARTED_KEY)
}

/// Make `conn`, a live store, overwrite what it deletes (or stop doing so), from the next statement.
///
/// `secure_delete` zeroes freed rows and pages (and sqlite-vec zeroes a deleted vector itself).
/// SQLCipher turns it on for every keyed connection, so turning the switch off is what changes it;
/// it is set here all the same, so that it can be turned back on and doesn't rest on that default.
/// Two places keep the old bytes whatever it says, and [`wipe_step`] clears them afterwards: the
/// WAL, and the keyword index, where a delete only adds a marker and the words stay until their
/// segment is merged. A temporary trigger notes that a merge is due, and counts the chunks deleted.
///
/// FTS5's own `secure-delete` option is not used: it rewrites the index for every deleted row, which
/// made deleting and re-syncing several times slower, and a large re-sync wrote gigabytes.
pub(crate) fn apply_wipe_on_delete(conn: &Connection, on: bool) -> Result<()> {
    if on {
        // `OR REPLACE` puts a merge already under way back to the start, so it takes these too.
        conn.execute_batch(&format!(
            "PRAGMA secure_delete = ON; \
             CREATE TEMP TRIGGER IF NOT EXISTS wipe_words AFTER DELETE ON main.chunks BEGIN \
               INSERT OR REPLACE INTO settings(key, value) VALUES ('{WORDS_DUE_KEY}', 'new'); \
               INSERT INTO settings(key, value) VALUES ('{WORDS_DELETED_KEY}', 1) \
                 ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1; \
             END;"
        ))?;
    } else {
        conn.execute_batch("PRAGMA secure_delete = OFF; DROP TRIGGER IF EXISTS temp.wipe_words;")?;
    }
    Ok(())
}

/// One bounded step of clearing what a delete left behind, while `conn` wipes: first the keyword
/// index is merged into one segment, a few hundred pages a call, and once that is done the WAL is
/// copied into the store and cut to nothing. `true` means there is more to merge. The one step with
/// no bound is the rebuild a merge can end in ([`rebuild_unless_merged_to_top`]), which `quitting`
/// leaves for later.
///
/// `carrying_on` is a caller's second and later steps. Something deleted between two of them leaves
/// the merge to a later turn: starting over at once would merge without end all through a re-sync.
/// That turn waits out the gap like any other.
/// A merge starts at most once in [`MERGE_GAP`], except when `quitting` or when much of the index has
/// been deleted ([`MERGE_SHARE`]). The WAL is emptied whether or not there is a merge, and even when
/// the merge fails.
pub(crate) fn wipe_step(conn: &Connection, carrying_on: bool, quitting: bool) -> Result<bool> {
    let wiping: i64 = conn.query_row("PRAGMA secure_delete", [], |r| r.get(0))?;
    if wiping != 1 {
        return Ok(false);
    }
    let merged = merge_step(conn, carrying_on, quitting);
    if matches!(merged, Ok(true)) {
        return merged;
    }
    let emptied = empty_wal(conn, quitting);
    merged.and(emptied).map(|()| false)
}

/// [`wipe_step`]'s share of the keyword index: `true` while the merge has more to do.
fn merge_step(conn: &Connection, carrying_on: bool, quitting: bool) -> Result<bool> {
    let started = get_setting_time(conn, MERGE_STARTED_KEY);
    let due = get_setting(conn, WORDS_DUE_KEY)?.or_else(|| started.is_none().then(|| "new".into()));
    let Some(due) = due.filter(|due| !carrying_on || due != "new") else {
        return Ok(false);
    };
    if let Some(stage) = WORDS_STAGES.iter().position(|stage| *stage == due) {
        return merge_words_step(conn, stage);
    }
    // FTS5's incremental `optimize`: a negative count starts it, a positive one carries on, and a
    // call that changes fewer than two rows found nothing left to merge.
    let pages: i64 = if due == "merging" {
        500
    } else {
        let now = chrono::Utc::now();
        // A start "in the future" is a clock that has since been set back: don't wait on it.
        let lately = started.is_some_and(|at| at <= now && now - at < MERGE_GAP);
        if lately && !quitting && !much_deleted(conn)? {
            return Ok(false);
        }
        // Owed before it is stamped as started: a first sweep has no note from a delete, so one
        // that failed or was cut off would otherwise never be tried again.
        set_setting(conn, WORDS_DUE_KEY, "new")?;
        set_setting(conn, MERGE_STARTED_KEY, &now.to_rfc3339())?;
        // The later calls pass over a level with fewer segments than this (4 by default). Writes
        // between two of them leave such levels below the merge under way, and it would stop there.
        conn.execute(
            "INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('usermerge', 2)",
            [],
        )?;
        -500
    };
    let before = conn.total_changes();
    conn.execute(
        "INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('merge', ?1)",
        [pages],
    )?;
    if conn.total_changes() - before >= 2 {
        set_setting(conn, WORDS_DUE_KEY, "merging")?;
        return Ok(true);
    }
    // The rebuild this would end in can't be cut short, so quitting leaves it owed. As "merging",
    // the next launch's first turn comes back to it without waiting out the gap.
    if quitting && !merged_to_top(conn)? {
        set_setting(conn, WORDS_DUE_KEY, "merging")?;
        return Ok(false);
    }
    // Back to waiting out the gap first: a rebuild that fails (a full disk) would otherwise be tried
    // again every minute, whole.
    set_setting(conn, WORDS_DUE_KEY, "new")?;
    delete_setting(conn, WORDS_DELETED_KEY)?;
    rebuild_unless_merged_to_top(conn)?;
    set_setting(conn, WORDS_DUE_KEY, WORDS_STAGES[0])?;
    Ok(true)
}

/// What [`WORDS_DUE_KEY`] says while the other index of words, `chunk_words`, has its turn: about to
/// start, and under way.
const WORDS_STAGES: [&str; 2] = ["words", "words-merging"];

/// [`merge_step`] for the words kept of connected files. That index can't be rebuilt, having no text, and
/// needn't be: where a row is deleted it notes so beside the segment, and a merge that starts writes the
/// segments without those rows, one alone included.
fn merge_words_step(conn: &Connection, stage: usize) -> Result<bool> {
    let before = conn.total_changes();
    conn.execute(
        "INSERT INTO chunk_words(chunk_words, rank) VALUES ('merge', ?1)",
        [[-500, 500][stage]],
    )?;
    if conn.total_changes() - before >= 2 {
        set_setting(conn, WORDS_DUE_KEY, WORDS_STAGES[1])?;
        return Ok(true);
    }
    delete_setting(conn, WORDS_DUE_KEY)?;
    Ok(false)
}

/// Call once a merge of the keyword index has nothing left to do. FTS5 drops a delete's marker, and
/// the words under it, only when a merge writes into the highest level the index has had. Once a
/// large write has moved the old segment down beside the new ones, a merge can stop short of that,
/// and merging the one segment left does nothing. `rebuild` indexes the stored text afresh. It is one
/// statement and several times dearer than a merge, so only that case pays for it. Its time grows
/// with the index and nothing cuts it short.
pub(crate) fn rebuild_unless_merged_to_top(conn: &Connection) -> Result<()> {
    if !merged_to_top(conn)? {
        conn.execute("INSERT INTO chunks_fts(chunks_fts) VALUES ('rebuild')", [])?;
    }
    Ok(())
}

fn merged_to_top(conn: &Connection) -> Result<bool> {
    // Row 10 is FTS5's own record of which segment sits on which level.
    let structure: Vec<u8> =
        conn.query_row("SELECT block FROM chunks_fts_data WHERE id = 10", [], |r| {
            r.get(0)
        })?;
    Ok(top_level_occupied(&structure))
}

/// Read that record: four bytes of config cookie, then SQLite varints for the number of levels, of
/// segments and of writes, then for each level its merge inputs, its segment count and three numbers
/// per segment. Anything it can't read counts as not occupied, which only costs a rebuild.
fn top_level_occupied(structure: &[u8]) -> bool {
    let mut bytes = structure.iter().skip(4);
    let mut varint = || {
        let mut value = 0u64;
        loop {
            let byte = *bytes.next()?;
            value = (value << 7) | u64::from(byte & 0x7f);
            if byte < 0x80 {
                return Some(value);
            }
        }
    };
    let mut read = || {
        let levels = varint()?;
        let (_segments, _writes) = (varint()?, varint()?);
        let mut on_level = 0;
        for _ in 0..levels {
            let _merging = varint()?;
            on_level = varint()?;
            for _ in 0..on_level.saturating_mul(3) {
                varint()?;
            }
        }
        Some(on_level > 0)
    };
    read().unwrap_or(false)
}

/// Whether the chunks deleted and not yet merged away are [`MERGE_SHARE`]'s part of the index.
fn much_deleted(conn: &Connection) -> Result<bool> {
    let deleted: i64 = get_setting(conn, WORDS_DELETED_KEY)?
        .and_then(|n| n.parse().ok())
        .unwrap_or(0);
    if deleted == 0 {
        return Ok(false);
    }
    let live: i64 = conn.query_row("SELECT count(*) FROM chunks", [], |r| r.get(0))?;
    Ok(deleted.saturating_mul(MERGE_SHARE) >= live + deleted)
}

/// How long quitting lets a copy of the store that was told to stop let go of it: one batch of pages
/// (`vault::copy`).
const LET_GO: std::time::Duration = std::time::Duration::from_secs(1);

/// Copy the WAL into the store and cut it to nothing. An error when another connection kept that
/// from finishing, so the old pages are still there: a store that is being copied is read for minutes.
/// Whoever calls this keeps everybody else from the store, so it doesn't wait for that, as any other
/// statement would, unless there is no next time (`quitting`).
pub(crate) fn empty_wal(conn: &Connection, quitting: bool) -> Result<()> {
    let patience: u32 = conn.query_row("PRAGMA busy_timeout", [], |r| r.get(0))?;
    conn.busy_timeout(if quitting {
        LET_GO
    } else {
        std::time::Duration::ZERO
    })?;
    let busy = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
        r.get::<_, i64>(0)
    });
    conn.busy_timeout(std::time::Duration::from_millis(patience.into()))?;
    if busy? != 0 {
        return Err(Error::Other(
            "the store's working file is still in use".into(),
        ));
    }
    Ok(())
}

/// Take every deleted word out of both indexes of words now, whole, whatever "Wipe deleted data" says and
/// however lately that was done.
pub(crate) fn merge_deleted_words_away(conn: &Connection) -> Result<()> {
    sweep_again(conn)?;
    set_setting(conn, WORDS_DUE_KEY, "new")?;
    while merge_step(conn, false, false)? {}
    Ok(())
}

/// Write the store at `from` over the open one, page by page, both under `key`. `conn` stays open and has its
/// contents from then on, and the file is as long as that one. In one transaction: if it fails, or PM stops,
/// there is the old one.
pub(crate) fn put_in_place(conn: &mut Connection, from: &Path, key: &str) -> Result<()> {
    use rusqlite::backup::{Backup, StepResult};
    let from = open_to_look(from, key)?;
    {
        let copy = Backup::new(&from, conn)?;
        loop {
            match copy.step(4096)? {
                StepResult::Done => break,
                StepResult::More => {}
                _ => {
                    return Err(Error::Other(
                        "the database is in use by another program".into(),
                    ))
                }
            }
        }
    }
    // Until then the old pages are still in the file.
    empty_wal(conn, true)
}

/// Test-only: a keyed store with NO migrations run, at whatever `user_version` the file carries, for
/// tests outside this module that must build or inspect an old (or newer) store without migrating it.
#[cfg(test)]
pub(crate) fn open_unmigrated(path: &Path, key: &str) -> Result<Connection> {
    open_keyed(path, key)
}

/// Test-only: an authentic store at exactly version `n`, built from the first `n` real migrations
/// (not a teardown of the current schema), reopened so its schema is freshly parsed after any
/// `writable_schema` patch among them.
#[cfg(test)]
pub(crate) fn open_at_version(path: &Path, key: &str, n: usize) -> Result<Connection> {
    migrations::apply_through(&open_keyed(path, key)?, n)?;
    open_keyed(path, key)
}

/// Test-only: a keyword index whose next merge keeps a deleted word, which is returned. Two merges
/// leave the old segment two levels up; a write bigger than it then has FTS5 move it down beside the
/// new ones, so the next merge stops one level short of the top.
#[cfg(test)]
pub(crate) fn plant_a_word_a_merge_keeps(conn: &Connection) -> String {
    let word = "qzvxwkjhgfdsmnbp";
    // Out of the way of what is there, and of what comes next.
    let last: i64 = conn
        .query_row(
            "SELECT coalesce(max(rowid) + 1000, 0) FROM chunks_fts",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let add = |rowid: i64, text: &str| {
        conn.execute(
            "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
            rusqlite::params![last + rowid, text],
        )
        .unwrap();
    };
    let words =
        |n: std::ops::Range<u32>| n.map(|n| format!("w{n:07}")).collect::<Vec<_>>().join(" ");
    let merge = "INSERT INTO chunks_fts(chunks_fts) VALUES ('optimize')";
    // Tiny index pages, so that sizes in pages differ between a few short rows.
    conn.execute(
        "INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('pgsz', 32)",
        [],
    )
    .unwrap();
    add(1, word);
    add(2, &words(0..20));
    conn.execute(merge, []).unwrap();
    add(3, "one");
    conn.execute(merge, []).unwrap();
    add(4, &words(100..300));
    conn.execute("DELETE FROM chunks_fts WHERE rowid = ?1", [last + 1])
        .unwrap();
    word.to_string()
}

/// Open + unlock the encrypted store WITHOUT running migrations: the returned
/// connection is keyed, has sqlite-vec registered, WAL + foreign_keys on, and sits at
/// whatever `user_version` the file carries (0 for a fresh file). [`open`] is this plus
/// `migrations::run`. The split lets the migration-ladder test (T-05) build an
/// authentic old-version store from the real migration SQL and drive the full ladder
/// over real data, rather than tearing the current schema back down.
fn open_keyed(path: &Path, key: &str) -> Result<Connection> {
    open_keyed_as(path, key, true)
}

/// Open a SNAPSHOT of the store (a copy about to leave this machine) to make or edit it:
/// keyed and with foreign keys on like any connection, but with no migration (the copy stays at the
/// version it was taken at) and without asking for WAL. A snapshot left in WAL would keep part of
/// its content in a `-wal` file the archive never carries, and the strip's `VACUUM` has to land in
/// the one file that is packed (`backup::strip`).
pub(crate) fn open_snapshot(path: &Path, key: &str) -> Result<Connection> {
    open_keyed_as(path, key, false)
}

/// The store at `path` to look at and nothing more, for one that may be half-changed: neither it nor what is
/// beside it is written or deleted, whether or not the key is its own. An ordinary open folds a left-over
/// `-wal` into the store when it is closed again. To read one SQLite makes a `-shm`, and leaves it.
pub(crate) fn open_to_look(path: &Path, key: &str) -> Result<Connection> {
    register_sqlite_vec();
    let mut wal = path.as_os_str().to_owned();
    wal.push("-wal");
    let wal = std::path::PathBuf::from(wal);
    let conn = match reqwest::Url::from_file_path(path) {
        // With nothing else to read, SQLite is told that nobody changes the store, or it would make the two
        // files that go beside it. It takes no address of another computer.
        Ok(uri) if !wal.exists() && !uri.has_host() => Connection::open_with_flags(
            format!("{uri}?immutable=1"),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
        )?,
        // A `-wal` has the last changes in it.
        _ => Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?,
    };
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
    unlock(&conn, key)?;
    Ok(conn)
}

/// Open an encrypted file of PM's own that isn't the store (the map's cache, `map_data::cache`): the same
/// cipher as the store, and none of its migrations, functions or journal. Don't log what it fails with:
/// SQLite's words can repeat the statement that holds the key.
pub(crate) fn open_beside(path: &Path, key: &str) -> Result<Connection> {
    let conn = Connection::open(path)?;
    unlock(&conn, key)?;
    Ok(conn)
}

/// The store at `path`, which another connection of PM has open and goes on writing to, for reading it over
/// longer than anybody can be kept from writing (`vault::copy`). It takes the locks every reader takes, so
/// what it reads is of one moment, and it writes nothing, not even when it is closed last: folding the
/// `-wal` in is the business of whoever opens the store next. Not [`open_to_look`], which may tell SQLite
/// that nobody writes.
pub(crate) fn open_reader(path: &Path, key: &str) -> Result<Connection> {
    register_sqlite_vec();
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
    unlock(&conn, key)?;
    Ok(conn)
}

fn open_keyed_as(path: &Path, key: &str, wal: bool) -> Result<Connection> {
    register_sqlite_vec();
    let conn = Connection::open(path)?;
    unlock(&conn, key)?;

    // Tests only: SQLite hands its writes to the system without waiting for the disk to have them. What a
    // test reads back is the same; only a power cut would tell the difference, and no test cuts the power.
    // Each test migrates a store of its own, and those waits were most of the suite's time on a real disk
    // (the whole suite: over 14 minutes with them, about 1 on a RAM disk). PM's own flushes
    // (`write_atomic` and the others) stay real in tests: they have brought out races between threads.
    #[cfg(test)]
    conn.execute_batch("PRAGMA synchronous = OFF;")?;

    // journal_mode returns a row, so consume it via query rather than execute.
    if wal {
        conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
    }
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    register_functions(&conn)?;

    Ok(conn)
}

fn unlock(conn: &Connection, key: &str) -> Result<()> {
    // Unlock first — SQLCipher requires `PRAGMA key` before any other access.
    // `key` should be 32 bytes hex (64 chars); validate to avoid malformed input.
    if key.len() != 64 || !key.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(Error::Other("invalid database key format".into()));
    }
    // The `x'…'` form means SQLCipher takes these 64 hex chars as the raw 256-bit
    // key directly — no passphrase KDF. Build the PRAGMA in a `Zeroizing` buffer so
    // the heap copy carrying the key is wiped immediately after we use it.
    let key_pragma = zeroize::Zeroizing::new(format!("PRAGMA key = \"x'{key}'\";"));
    conn.execute_batch(&key_pragma)?;

    // Pin the cipher profile explicitly to the SQLCipher 4 defaults. Existing
    // default-created stores still open (the values match), and a future SQLCipher
    // bump can't silently change the at-rest page size / HMAC / KDF and fail to
    // open them. (For a raw key the KDF is bypassed, so kdf_iter is recorded only
    // to keep the profile deliberate and complete.)
    conn.execute_batch(
        "PRAGMA cipher_page_size = 4096; \
         PRAGMA kdf_iter = 256000; \
         PRAGMA cipher_hmac_algorithm = HMAC_SHA512; \
         PRAGMA cipher_kdf_algorithm = PBKDF2_HMAC_SHA512;",
    )?;

    // Touch the schema to confirm the key actually decrypts the database. Map the
    // failure by SQLite error code: a transient file lock (common on Windows when
    // antivirus or the search indexer is holding the file) or a disk I/O error is
    // recoverable on retry, so don't report it as a wrong key / corruption — that
    // would steer the user toward deleting their store. Anything else (incl.
    // NotADatabase from a wrong key) keeps the original message.
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))
        .map_err(|e| {
            use rusqlite::ErrorCode;
            match e.sqlite_error_code() {
                Some(ErrorCode::DatabaseBusy) | Some(ErrorCode::DatabaseLocked) => Error::Other(
                    "the database is in use by another program; close other copies of PM (or your antivirus's lock) and try again".into(),
                ),
                Some(ErrorCode::SystemIoFailure) => {
                    Error::Other(format!("could not read the database file (disk I/O error): {e}"))
                }
                _ => Error::Other(WRONG_KEY_OR_CORRUPT_MSG.into()),
            }
        })
}

/// PM's own SQL functions, registered once per connection as it opens: registering again later
/// would expire every prepared statement on the shared connection, and fail while one is stepping.
///
/// - `pm_fold(text)`: lower case in every script, for the calendar search
///   (`calendar::search_events`). SQLite's own `lower` and `LIKE` fold only A to Z, so "élodie"
///   never found "Élodie". Anything not text (NULL, or a packed BLOB) folds to NULL, which matches
///   nothing.
/// - `pm_board_changes(old, new)`: which cards of the Pinboard differ between two boards (`marks/board.rs`).
fn register_functions(conn: &Connection) -> Result<()> {
    use rusqlite::functions::FunctionFlags;
    use rusqlite::types::ValueRef;
    conn.create_scalar_function(
        "pm_fold",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            Ok(match ctx.get_raw(0) {
                ValueRef::Text(t) => Some(String::from_utf8_lossy(t).to_lowercase()),
                _ => None,
            })
        },
    )?;
    conn.create_scalar_function(
        "pm_board_changes",
        2,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            let text = |i| match ctx.get_raw(i) {
                ValueRef::Text(t) | ValueRef::Blob(t) => Some(t),
                _ => None,
            };
            Ok(crate::marks::board_changes(text(0), text(1)))
        },
    )?;
    Ok(())
}

/// Re-key the open store in place (SQLCipher `PRAGMA rekey`). The same connection
/// stays usable with the new key afterward. Used by the vault mode transitions
/// (device <-> passphrase). Validates the key shape exactly like [`open`].
pub fn rekey(conn: &Connection, new_key: &str) -> Result<()> {
    if new_key.len() != 64 || !new_key.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(Error::Other("invalid database key format".into()));
    }
    // Same `x'…'` raw-key form + Zeroizing buffer as `open`, so the heap copy carrying
    // the new key is wiped right after SQLCipher re-encrypts the database with it.
    let pragma = zeroize::Zeroizing::new(format!("PRAGMA rekey = \"x'{new_key}'\";"));
    conn.execute_batch(&pragma)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    /// SQLite is built with its memory statistics off (`SQLITE_DEFAULT_MEMSTATUS=0`, set by
    /// `LIBSQLITE3_FLAGS` in the repo root's `.cargo/config.toml`). With them on, every allocation
    /// takes one process-wide lock, and threads using databases at once queue on it. The setting can
    /// stop reaching the build without any error, for example if cargo runs from a folder that
    /// doesn't see that file, or the environment sets its own `LIBSQLITE3_FLAGS`. So this checks the
    /// built library in two ways: the build records the option, and SQLite's running total of the
    /// memory it holds stays at zero while a store is open and in use (it can't be zero with the
    /// statistics on, because this test's own connection holds memory).
    #[test]
    fn sqlite_is_built_without_memory_statistics() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("memstatus.sqlite"), KEY).unwrap();
        conn.execute_batch(
            "CREATE TABLE probe(x BLOB); INSERT INTO probe VALUES (randomblob(65536));",
        )
        .unwrap();

        let options: Vec<String> = conn
            .prepare("PRAGMA compile_options")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(
            options.iter().any(|o| o == "DEFAULT_MEMSTATUS=0"),
            "SQLite was built without SQLITE_DEFAULT_MEMSTATUS=0 (see .cargo/config.toml); \
             its compile options are {options:?}"
        );

        // SAFETY: sqlite3_memory_used takes no arguments and only reads SQLite's own counter.
        let used = unsafe { rusqlite::ffi::sqlite3_memory_used() };
        assert_eq!(
            used, 0,
            "SQLite is counting its memory use, so its memory statistics are on"
        );
    }

    /// Pins the on-disk encoding of a boolean setting, not just the round-trip. The point is the
    /// middle assertion: the stored value is the bare string `"true"` / `"false"`. Several call
    /// sites used to hand-roll `set_setting(k, if v { "true" } else { "false" })`, and this is what
    /// makes replacing them with [`set_bool`] a checked refactor rather than an asserted one — if
    /// the helper ever changes its literals, every one of those settings flips meaning on upgrade.
    #[test]
    fn a_boolean_setting_is_stored_as_the_bare_word_true_or_false() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("bools.sqlite"), KEY).unwrap();

        set_bool(&conn, "probe", true).unwrap();
        assert_eq!(
            get_setting(&conn, "probe").unwrap().as_deref(),
            Some("true")
        );
        assert!(get_bool(&conn, "probe", false).unwrap());

        set_bool(&conn, "probe", false).unwrap();
        assert_eq!(
            get_setting(&conn, "probe").unwrap().as_deref(),
            Some("false")
        );
        assert!(!get_bool(&conn, "probe", true).unwrap());

        // Absent and unparseable both fall back to the caller's default — the documented contract
        // that `backup::schedule::setting_bool` does NOT share (it reads a non-canonical value as
        // false). Left as two readers deliberately; see the note on that function.
        assert!(get_bool(&conn, "never-written", true).unwrap());
        set_setting(&conn, "probe", "yes").unwrap();
        assert!(get_bool(&conn, "probe", true).unwrap());
    }

    #[test]
    fn encrypted_store_supports_vectors_and_keyword_search() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.sqlite");

        {
            let conn = open(&path, KEY).unwrap();

            // Vector search (sqlite-vec): create, insert, and run a KNN query.
            conn.execute_batch("CREATE VIRTUAL TABLE vec_demo USING vec0(embedding float[4]);")
                .unwrap();
            conn.execute(
                "INSERT INTO vec_demo(rowid, embedding) VALUES (1, ?1)",
                params!["[1.0, 2.0, 3.0, 4.0]"],
            )
            .unwrap();
            let nearest: i64 = conn
                .query_row(
                    "SELECT count(*) FROM (SELECT rowid FROM vec_demo \
                     WHERE embedding MATCH ?1 ORDER BY distance LIMIT 1)",
                    params!["[1.0, 2.0, 3.0, 4.0]"],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(nearest, 1, "vec0 KNN query should return a match");

            // Keyword search (FTS5).
            conn.execute_batch("CREATE VIRTUAL TABLE fts_demo USING fts5(body);")
                .unwrap();
            conn.execute(
                "INSERT INTO fts_demo(body) VALUES ('the quick brown fox is searchable')",
                [],
            )
            .unwrap();
            let hits: i64 = conn
                .query_row(
                    "SELECT count(*) FROM fts_demo WHERE fts_demo MATCH 'searchable'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(hits, 1, "fts5 MATCH should find the row");

            // App schema from migrations is present and writable.
            conn.execute("INSERT INTO conversations(title) VALUES ('hello')", [])
                .unwrap();

            // The Archivist schema (migration v2): a document, a chunk, its
            // 384-d embedding in chunk_vec, and its text in the FTS index — the
            // exact shape ingestion writes. Prove each can be read back.
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash, ext) \
                 VALUES ('note-abc123.md', 'A note', 'abc123', 'md')",
                [],
            )
            .unwrap();
            let doc_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO chunks(document_id, ordinal, content, char_count) \
                 VALUES (?1, 0, 'the quick brown fox is searchable', 33)",
                params![doc_id],
            )
            .unwrap();
            let chunk_id = conn.last_insert_rowid();

            // A 384-d embedding, stored against the chunk's rowid.
            let embedding = format!("[{}]", vec!["0.01"; 384].join(", "));
            conn.execute(
                "INSERT INTO chunk_vec(rowid, embedding) VALUES (?1, ?2)",
                params![chunk_id, embedding],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
                params![chunk_id, "the quick brown fox is searchable"],
            )
            .unwrap();

            // KNN over the real chunk vectors returns our chunk.
            let nearest_chunk: i64 = conn
                .query_row(
                    "SELECT rowid FROM chunk_vec WHERE embedding MATCH ?1 ORDER BY distance LIMIT 1",
                    params![embedding],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(nearest_chunk, chunk_id);

            // Keyword search over the chunk FTS finds it too.
            let fts_hits: i64 = conn
                .query_row(
                    "SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH 'searchable'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(fts_hits, 1);

            // Organisation + learning columns (migration v4): the document took
            // the defaults, and they round-trip; a correction logs against it.
            let (project, tags, importance, reviewed): (String, String, Option<String>, i64) = conn
                .query_row(
                    "SELECT project, tags, importance, reviewed FROM documents WHERE id = ?1",
                    params![doc_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .unwrap();
            assert_eq!(
                (project.as_str(), tags.as_str(), importance, reviewed),
                ("Unsorted", "[]", None, 0)
            );

            conn.execute(
                "UPDATE documents SET project = 'Finances', importance = 'high', reviewed = 1 WHERE id = ?1",
                params![doc_id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO corrections(document_id, field, before_val, after_val, title) \
                 VALUES (?1, 'project', '\"Unsorted\"', '\"Finances\"', 'A note')",
                params![doc_id],
            )
            .unwrap();
            let corr: i64 = conn
                .query_row(
                    "SELECT count(*) FROM corrections WHERE document_id = ?1",
                    params![doc_id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(corr, 1);
        }

        // Reopening with the correct key succeeds and the data persisted.
        {
            let conn = open(&path, KEY).unwrap();
            let count: i64 = conn
                .query_row("SELECT count(*) FROM conversations", [], |row| row.get(0))
                .unwrap();
            assert_eq!(count, 1);
        }

        // Reopening with the wrong key fails — the file really is encrypted.
        {
            let wrong = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
            assert!(open(&path, wrong).is_err(), "wrong key must not decrypt");
        }
    }

    #[test]
    fn rekey_swaps_the_key_and_preserves_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rekey.sqlite");
        let new_key = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
        {
            let conn = open(&path, KEY).unwrap();
            conn.execute("INSERT INTO conversations(title) VALUES ('keep me')", [])
                .unwrap();
        }
        {
            let conn = open(&path, KEY).unwrap();
            rekey(&conn, new_key).unwrap();
        }
        // The old key no longer opens it; the new key does, with the row intact.
        assert!(
            open(&path, KEY).is_err(),
            "old key must stop working after rekey"
        );
        let conn = open(&path, new_key).unwrap();
        let n: i64 = conn
            .query_row("SELECT count(*) FROM conversations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn retrieval_k_defaults_roundtrips_and_clamps() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("k.sqlite");
        let conn = open(&path, KEY).unwrap();

        // Unset ⇒ the retriever's default depth, so an upgraded vault behaves exactly as before.
        assert_eq!(retrieval_k(&conn), crate::retrieval::DEFAULT_TOP_K);

        // A normal value round-trips.
        set_retrieval_k(&conn, 12).unwrap();
        assert_eq!(retrieval_k(&conn), 12);

        // Out-of-range writes are clamped to the bounds, not rejected — the panel can't persist a
        // pool that's empty or unbounded even if the frontend sent a wild value.
        set_retrieval_k(&conn, 0).unwrap();
        assert_eq!(retrieval_k(&conn), RETRIEVAL_K_MIN);
        set_retrieval_k(&conn, 9999).unwrap();
        assert_eq!(retrieval_k(&conn), RETRIEVAL_K_MAX);

        // A garbage stored value (hand-edited) also falls back to the default rather than panicking.
        set_setting(&conn, RETRIEVAL_K_KEY, "not-a-number").unwrap();
        assert_eq!(retrieval_k(&conn), crate::retrieval::DEFAULT_TOP_K);
    }

    #[test]
    fn confidence_gate_defaults_on_with_off_sentinel_and_override() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("gate.sqlite");
        let conn = open(&path, KEY).unwrap();

        // Unset ⇒ the gate is ON at the line of the reranker in use, so every vault is protected out
        // of the box.
        assert_eq!(retrieval_confidence_threshold(&conn), Some(-8.5));
        set_selected_embedder(&conn, "intfloat/multilingual-e5-large").unwrap();
        assert_eq!(retrieval_confidence_threshold(&conn), Some(-6.0));

        // A dev override round-trips.
        set_retrieval_confidence_threshold(&conn, Some(-7.0)).unwrap();
        assert_eq!(retrieval_confidence_threshold(&conn), Some(-7.0));

        // Disabling writes the "off" sentinel (NOT a delete), which resolves to None — a state distinct
        // from "absent", so it survives and does NOT fall back to the default.
        set_retrieval_confidence_threshold(&conn, None).unwrap();
        assert_eq!(retrieval_confidence_threshold(&conn), None);
        assert_eq!(
            get_setting(&conn, RETRIEVAL_CONFIDENCE_THRESHOLD_KEY)
                .unwrap()
                .as_deref(),
            Some(CONFIDENCE_GATE_OFF)
        );

        // A non-finite request is treated as "off".
        set_retrieval_confidence_threshold(&conn, Some(f32::NAN)).unwrap();
        assert_eq!(retrieval_confidence_threshold(&conn), None);

        // A garbage stored value (hand-edited) falls back to the default rather than silently disabling
        // the safety gate.
        set_setting(&conn, RETRIEVAL_CONFIDENCE_THRESHOLD_KEY, "not-a-number").unwrap();
        assert_eq!(
            retrieval_confidence_threshold(&conn),
            Some(default_confidence_threshold(&conn))
        );
    }

    #[test]
    fn chunk_schema_v9_parents_are_structural_only() {
        // The retrieval-foundation schema (migration v9): a structural parent spanning two
        // embedded leaves. The parent lives in `chunks` but is NOT in chunk_vec/chunks_fts, so
        // the "rowid mirrors chunks.id" invariant holds and a KNN never returns it.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v9.sqlite");
        let conn = open(&path, KEY).unwrap();

        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash) VALUES ('doc.md','Doc','h9')",
            [],
        )
        .unwrap();
        let doc = conn.last_insert_rowid();

        // Parent: stored, with a uid + offsets + kind, but never embedded / FTS-indexed.
        conn.execute(
            "INSERT INTO chunks(document_id, ordinal, content, char_count, uid, kind, start_offset, end_offset) \
             VALUES (?1, 0, 'parent section text', 19, 'uid-parent', 'parent', 0, 40)",
            params![doc],
        )
        .unwrap();
        let parent_id = conn.last_insert_rowid();

        // Two leaves linked to the parent, each embedded + FTS-indexed on its own rowid.
        for (ord, uid, text, seed) in [
            (1i64, "uid-leaf-a", "alpha leaf about cats", "0.10"),
            (2i64, "uid-leaf-b", "beta leaf about cats", "0.20"),
        ] {
            conn.execute(
                "INSERT INTO chunks(document_id, ordinal, content, char_count, uid, parent_id, kind, start_offset, end_offset) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'leaf', 0, 20)",
                params![doc, ord, text, text.len() as i64, uid, parent_id],
            )
            .unwrap();
            let leaf_id = conn.last_insert_rowid();
            let emb = format!("[{}]", vec![seed; 384].join(", "));
            conn.execute(
                "INSERT INTO chunk_vec(rowid, embedding) VALUES (?1, ?2)",
                params![leaf_id, emb],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
                params![leaf_id, text],
            )
            .unwrap();
        }

        // New columns round-trip, and the parent/child linkage resolves.
        let (kind, uid): (String, String) = conn
            .query_row(
                "SELECT kind, uid FROM chunks WHERE id = ?1",
                params![parent_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((kind.as_str(), uid.as_str()), ("parent", "uid-parent"));
        let children: i64 = conn
            .query_row(
                "SELECT count(*) FROM chunks WHERE parent_id = ?1",
                params![parent_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(children, 2);

        // The invariant: a KNN over chunk_vec returns only leaves — never the parent (which has
        // no vector row), so a structural parent being a gap in chunk_vec is safe.
        let query = format!("[{}]", vec!["0.10"; 384].join(", "));
        let mut stmt = conn
            .prepare(
                "SELECT rowid FROM chunk_vec WHERE embedding MATCH ?1 ORDER BY distance LIMIT 10",
            )
            .unwrap();
        let hits: Vec<i64> = stmt
            .query_map(params![query], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        assert_eq!(hits.len(), 2, "only the two leaves are in the vector index");
        assert!(
            !hits.contains(&parent_id),
            "KNN must never return a structural parent"
        );
    }

    #[test]
    fn embedder_selection_and_reranking_toggle_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sel.sqlite");
        let conn = open(&path, KEY).unwrap();

        // Fresh vault: migration v2 seeds the English embedder; reranking defaults on.
        assert_eq!(
            selected_embedder(&conn).unwrap().id,
            "BAAI/bge-small-en-v1.5"
        );
        assert!(reranking_enabled(&conn).unwrap());

        // Select the multilingual embedder; only the model id is recorded. The physical vec width
        // (embedding_dim) is owned by ensure_vec_dim, so it stays the seeded 384 until a resize —
        // a selection without a re-index can never desync the recorded width from the real one.
        set_selected_embedder(&conn, "intfloat/multilingual-e5-large").unwrap();
        assert_eq!(
            selected_embedder(&conn).unwrap().id,
            "intfloat/multilingual-e5-large"
        );
        assert_eq!(selected_embedder(&conn).unwrap().dimension, 1024);
        assert_eq!(
            get_setting(&conn, "embedding_dim").unwrap().as_deref(),
            Some("384"),
            "set_selected_embedder must not touch the physical width"
        );

        // An unknown stored id resolves to the English default rather than breaking ingest.
        set_setting(&conn, EMBEDDING_MODEL_KEY, "nope/not-a-model").unwrap();
        assert_eq!(
            selected_embedder(&conn).unwrap().id,
            "BAAI/bge-small-en-v1.5"
        );

        // Reranking toggles off and back on (stateless).
        set_reranking(&conn, false).unwrap();
        assert!(!reranking_enabled(&conn).unwrap());
        set_reranking(&conn, true).unwrap();
        assert!(reranking_enabled(&conn).unwrap());
    }

    #[test]
    fn parse_vec_width_tolerates_spacing_and_case() {
        assert_eq!(
            parse_vec_width("CREATE VIRTUAL TABLE chunk_vec USING vec0(embedding float[384])"),
            Some(384)
        );
        assert_eq!(parse_vec_width("... FLOAT[ 1024 ] ..."), Some(1024));
        assert_eq!(parse_vec_width("no vector column here"), None);
    }

    #[test]
    fn vec0_dim_reads_the_live_table_width() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vecdim.sqlite");
        let conn = open(&path, KEY).unwrap();

        // Fresh vault: migration v2 built chunk_vec at float[384].
        assert_eq!(vec0_dim(&conn).unwrap(), 384);

        // Recreate at a different width by hand — vec0_dim follows the actual table, not a setting.
        conn.execute_batch(
            "DROP TABLE chunk_vec; CREATE VIRTUAL TABLE chunk_vec USING vec0(embedding float[512]);",
        )
        .unwrap();
        assert_eq!(vec0_dim(&conn).unwrap(), 512);
    }

    #[test]
    fn ensure_vec_dim_resizes_an_empty_table_and_is_idempotent() {
        // Use 512 — a real, model-independent width — to prove the SQL machinery without any model.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("resize.sqlite");
        let conn = open(&path, KEY).unwrap();
        assert_eq!(vec0_dim(&conn).unwrap(), 384);

        // Same width: a no-op that leaves the table untouched.
        ensure_vec_dim(&conn, 384).unwrap();
        assert_eq!(vec0_dim(&conn).unwrap(), 384);

        // Resize the (empty) table to 512: the width flips and the embedding_dim mirror follows.
        ensure_vec_dim(&conn, 512).unwrap();
        assert_eq!(vec0_dim(&conn).unwrap(), 512);
        assert_eq!(
            get_setting(&conn, "embedding_dim").unwrap().as_deref(),
            Some("512")
        );

        // The recreated table really works: a 512-d KNN round-trips.
        let v = format!("[{}]", vec!["0.1"; 512].join(", "));
        conn.execute(
            "INSERT INTO chunk_vec(rowid, embedding) VALUES (1, ?1)",
            params![v],
        )
        .unwrap();
        let hit: i64 = conn
            .query_row(
                "SELECT rowid FROM chunk_vec WHERE embedding MATCH ?1 ORDER BY distance LIMIT 1",
                params![v],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(hit, 1);

        // Idempotent at the new width.
        ensure_vec_dim(&conn, 512).unwrap();
        assert_eq!(vec0_dim(&conn).unwrap(), 512);
    }

    #[test]
    fn ensure_vec_dim_refuses_a_populated_table() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("refuse.sqlite");
        let conn = open(&path, KEY).unwrap();

        // One 384-d vector in the table, then try to resize — the safety guard must refuse.
        let v = format!("[{}]", vec!["0.1"; 384].join(", "));
        conn.execute(
            "INSERT INTO chunk_vec(rowid, embedding) VALUES (1, ?1)",
            params![v],
        )
        .unwrap();

        let err = ensure_vec_dim(&conn, 1024).unwrap_err();
        assert!(err.to_string().contains("refusing to resize"), "got: {err}");
        // Untouched — still 384-d and still holding its vector.
        assert_eq!(vec0_dim(&conn).unwrap(), 384);
        let n: i64 = conn
            .query_row("SELECT count(*) FROM chunk_vec", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn ensure_vec_dim_is_the_sole_writer_of_embedding_dim() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("owner.sqlite");
        let conn = open(&path, KEY).unwrap();

        // Selecting an embedder does NOT move embedding_dim (migration seeded "384").
        set_selected_embedder(&conn, "intfloat/multilingual-e5-large").unwrap();
        assert_eq!(
            get_setting(&conn, "embedding_dim").unwrap().as_deref(),
            Some("384")
        );

        // Only ensure_vec_dim advances it (the empty table resizes cleanly).
        ensure_vec_dim(&conn, 1024).unwrap();
        assert_eq!(
            get_setting(&conn, "embedding_dim").unwrap().as_deref(),
            Some("1024")
        );
        assert_eq!(vec0_dim(&conn).unwrap(), 1024);
    }

    /// The encrypted store across v61: a keyed v60 file with a document opens at v61 with the Map's
    /// marker and without its cache table, reopens without running v61 again, and a wrong key is
    /// refused as before.
    #[test]
    fn a_keyed_v60_store_opens_at_v61_with_the_marker_and_no_doc_layout() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v60.sqlite");
        let marker = |conn: &Connection| -> Option<String> {
            conn.query_row(
                "SELECT value FROM settings WHERE key = 'mods_autoinstall_map'",
                [],
                |r| r.get(0),
            )
            .ok()
        };
        let has_layout = |conn: &Connection| -> bool {
            conn.query_row(
                "SELECT count(*) FROM sqlite_master WHERE name = 'doc_layout'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
                > 0
        };
        {
            let conn = open_at_version(&path, KEY, 60).unwrap();
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash) VALUES ('a.md', 'A', 'h')",
                [],
            )
            .unwrap();
            assert!(has_layout(&conn), "a v60 store still has the cache");
        }

        let rowid_of_marker = {
            let conn = open(&path, KEY).unwrap();
            let version: i64 = conn
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap();
            assert_eq!(version, latest_version());
            assert_eq!(marker(&conn).as_deref(), Some("1"));
            assert!(!has_layout(&conn));
            conn.query_row(
                "SELECT rowid FROM settings WHERE key = 'mods_autoinstall_map'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
        };

        // Opened again with the same key: v61 does not re-run, so the marker's row is the same row
        // (and one the install cleared would stay cleared).
        {
            let conn = open(&path, KEY).unwrap();
            let again: i64 = conn
                .query_row(
                    "SELECT rowid FROM settings WHERE key = 'mods_autoinstall_map'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(again, rowid_of_marker);
            conn.execute(
                "DELETE FROM settings WHERE key = 'mods_autoinstall_map'",
                [],
            )
            .unwrap();
        }
        assert_eq!(
            marker(&open(&path, KEY).unwrap()),
            None,
            "not written twice"
        );

        // A wrong key is refused exactly as before.
        let wrong = "ff".repeat(32);
        let err = open(&path, &wrong).unwrap_err().to_string();
        assert!(err.contains(WRONG_KEY_OR_CORRUPT_MSG), "{err}");
    }

    /// The encrypted store across v62: a keyed v61 file holding a board that is not JSON and a
    /// note document opens (the bare widget count would have stopped it), carries both Pinboard
    /// markers, keeps the board's bytes, does not write a cleared marker again, and a wrong key
    /// is refused as before.
    #[test]
    fn a_keyed_v61_store_opens_at_v62_with_the_pinboard_markers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v61.sqlite");
        let get = |conn: &Connection, key: &str| -> Option<String> {
            conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .ok()
        };
        {
            let conn = open_at_version(&path, KEY, 61).unwrap();
            conn.execute(
                "INSERT INTO settings(key, value) VALUES ('pinboard', '- a note')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash, source_id) \
                 VALUES ('n.md', 'N', 'h', 'note:x')",
                [],
            )
            .unwrap();
        }

        {
            let conn = open(&path, KEY).unwrap();
            let version: i64 = conn
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap();
            assert_eq!(version, latest_version());
            assert!(version >= 62);
            assert_eq!(
                get(&conn, "mods_autoinstall_pinboard").as_deref(),
                Some("1")
            );
            assert_eq!(get(&conn, "pinboard_move_pending").as_deref(), Some("1"));
            assert_eq!(
                get(&conn, "pinboard").as_deref(),
                Some("- a note"),
                "the board is untouched"
            );
            conn.execute(
                "DELETE FROM settings WHERE key IN ('mods_autoinstall_pinboard', 'pinboard_move_pending')",
                [],
            )
            .unwrap();
        }

        let conn = open(&path, KEY).unwrap();
        assert_eq!(
            get(&conn, "mods_autoinstall_pinboard"),
            None,
            "not written twice"
        );
        assert_eq!(
            get(&conn, "pinboard_move_pending"),
            None,
            "not written twice"
        );
        drop(conn);

        let wrong = "ff".repeat(32);
        let err = open(&path, &wrong).unwrap_err().to_string();
        assert!(err.contains(WRONG_KEY_OR_CORRUPT_MSG), "{err}");
    }

    #[test]
    fn migration_v10_backfills_one_entity_per_project_no_auto_merge() {
        // The canonical-entity backfill, exercised over a realistic v9→v10 upgrade: tear the v10
        // tables back down to a v9-shaped store, seed it with documents carrying name variants,
        // then re-run migrations so the real backfill processes them. Because `migrations::run`
        // re-applies EVERY step from the reset `user_version` forward, every later step must be
        // reverted too — otherwise v11's/v12's ADD COLUMNs and v13's/v19's CREATE TABLEs would collide
        // with schema still on disk. Drop order respects FKs: `preferences` (v13) drops before the
        // `entities` it references, and `shared_drive_access` (v19) before its `connector_sources`.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v10.sqlite");
        let conn = open(&path, KEY).unwrap();
        crate::marks::stop(&conn);

        conn.execute_batch(
            // v43/v44: `corrections` and `messages` both predate the rewind point, so unlike
            // `project_milestones` (dropped wholesale below) their added columns have to come off
            // explicitly — and their indexes first, since SQLite won't drop an indexed column.
            // v46: the join drops before the tags it points at — `document_tags.tag_id REFERENCES
            // tags(id)` under `PRAGMA foreign_keys = ON`, so the parent cannot go first (the same
            // rule the `preferences`/`entities` pair below follows).
            // v59: `tasks` references `project_milestones`, `projects` and `task_stacks`, so it drops
            // first, then its stacks.
            // v60: the mod tables go first of all: `mod_ledger` points at `tasks` and
            // `project_milestones`, and every other one at `mods`, which drops after its children.
            // v63: the eleven people tables go before everything, children first: `person_projects`
            // points at `projects` and every other one at `people` or `contact_labels`.
            // v70: `event_projects` points at `projects` too.
            // v71: the one column `preferences` gained.
            "DROP INDEX idx_documents_version_key; \
             DROP INDEX idx_documents_replaced_by; \
             ALTER TABLE documents DROP COLUMN version_key; \
             ALTER TABLE documents DROP COLUMN read_by; \
             DROP TABLE looks_without_text; \
             ALTER TABLE documents DROP COLUMN replaced_by; \
             ALTER TABLE documents DROP COLUMN written_by; \
             ALTER TABLE preferences DROP COLUMN ends_on; \
             DROP TABLE event_projects; \
             DROP TABLE mail_tidying_mails; \
             DROP TABLE mail_tidying; \
             DROP TABLE mail_tidy_left; \
             DROP TABLE document_drafts; \
             DROP TABLE calendar_waiting; \
             DROP TABLE calendar_just_saved; \
             DROP TABLE document_edits; \
             DROP TABLE document_versions; \
             DROP TABLE link_asks; \
             DROP TABLE link_kinds; \
             DROP TABLE link_peers; \
             DROP TABLE link_me; \
             DROP TABLE sync_clashes; \
             DROP TABLE sync_aliases; \
             DROP INDEX idx_mail_messages_with; \
             ALTER TABLE people DROP COLUMN note_blocks; \
             DROP TABLE person_photos; \
             DROP TABLE person_merges; \
             DROP TABLE task_people; \
             DROP TABLE health_files; \
             DROP TABLE tracked_rows; \
             DROP TABLE tracked_sources; \
             DROP TABLE filing_answers; \
             DROP TABLE saved_links; \
             DROP TABLE own_places; \
             ALTER TABLE corrections DROP COLUMN model; \
             DROP TABLE sync_marks; \
             DROP TABLE sync_ids; \
             DROP TABLE file_copies; \
             DROP TABLE mood_entries; \
             DROP TABLE mood_names; \
             DROP TABLE mood_groups; \
             DROP TABLE mood_activities; \
             DROP TABLE mood_words; \
             DROP TABLE health_records; \
             DROP TABLE health_days; \
             DROP TABLE health_sources; \
             DROP TABLE record_asked_steps; \
             DROP TABLE record_asked; \
             DROP TABLE record_events; \
             DROP TABLE record_runs; \
             DROP TABLE record_days; \
             DROP TABLE mail_ruled; \
             DROP TABLE mail_rules; \
             ALTER TABLE mail_filings DROP COLUMN by_rule; \
             DROP TABLE mail_tagged; \
             DROP TABLE mail_tags; \
             DROP TABLE mail_not_waiting; \
             DROP INDEX idx_mail_messages_thread; \
             ALTER TABLE mail_messages DROP COLUMN thread; \
             DROP TABLE mail_draft_files; \
             DROP TABLE mail_drafts; \
             DROP TABLE event_people; \
             DROP TABLE event_reminders; \
             DROP TABLE person_distinct_pairs; \
             DROP TABLE person_projects; \
             DROP TABLE meet_prompt_answers; \
             DROP TABLE interaction_people; \
             DROP TABLE interactions; \
             DROP TABLE person_sources; \
             DROP TABLE label_sources; \
             DROP TABLE person_labels; \
             DROP TABLE contact_labels; \
             DROP TABLE person_details; \
             DROP TABLE people; \
             DROP TABLE mod_ledger; \
             DROP TABLE mod_grants; \
             DROP TABLE mod_kv; \
             DROP TABLE mod_doc_data; \
             DROP TABLE mod_secrets; \
             DROP TABLE mod_overlay; \
             DROP TABLE mod_focus_lines; \
             DROP TABLE mod_things; \
             DROP TABLE focus_shown; \
             DROP TABLE entry_filings; \
             DROP TABLE work_names; \
             DROP TABLE watched_entries; \
             DROP TABLE watched_documents; \
             DROP TABLE watches; \
             DROP TABLE ai_reservations; \
             DROP TABLE mods; \
             DROP TABLE mcp_clients; \
             DROP INDEX idx_usage_log_provider_created; \
             ALTER TABLE usage_log DROP COLUMN served_provider; \
             ALTER TABLE usage_log DROP COLUMN cached_tokens; \
             ALTER TABLE usage_log DROP COLUMN cache_write_tokens; \
             ALTER TABLE usage_log DROP COLUMN thinking_tokens; \
             ALTER TABLE usage_log DROP COLUMN outcome; \
             ALTER TABLE usage_log DROP COLUMN cost_note; \
             ALTER TABLE usage_log DROP COLUMN mod_id; \
             DROP TABLE tasks; \
             DROP TABLE task_stacks; \
             DROP TABLE document_tags; \
             DROP TABLE tags; \
             DROP TABLE retrieval_feedback; \
             ALTER TABLE messages DROP COLUMN retrieved_chunk_ids; \
             ALTER TABLE messages DROP COLUMN retrieved_chunk_uids; \
             ALTER TABLE messages DROP COLUMN retrieved_config_stamp; \
             DROP INDEX idx_corrections_pipeline; \
             ALTER TABLE corrections DROP COLUMN pipeline_version; \
             ALTER TABLE usage_log DROP COLUMN provider; \
             ALTER TABLE usage_log DROP COLUMN latency_ms; \
             ALTER TABLE usage_log DROP COLUMN fallback_reason; \
             ALTER TABLE documents DROP COLUMN rebuild_pass; \
             DROP TABLE flags; \
             ALTER TABLE chunks DROP COLUMN chat_turn_id; \
             ALTER TABLE chunks DROP COLUMN chunk_at; \
             DROP TABLE chat_sessions; \
             DROP TABLE photos; \
             DROP TABLE project_activity; \
             DROP TABLE project_activity_daily; \
             DROP TABLE spreadsheets; \
             DROP TABLE project_milestones; \
             ALTER TABLE projects DROP COLUMN last_touched; \
             ALTER TABLE projects DROP COLUMN importance; \
             ALTER TABLE projects DROP COLUMN archived_at; \
             DROP INDEX idx_calendar_events_special; \
             DROP INDEX idx_calendar_events_uid; \
             DROP INDEX idx_calendar_events_entity; \
             ALTER TABLE calendar_events DROP COLUMN kind_override; \
             DROP INDEX idx_calendar_events_calendar; \
             DROP TABLE calendars; \
             ALTER TABLE calendar_events DROP COLUMN uid; \
             ALTER TABLE calendar_events DROP COLUMN entity_id; \
             ALTER TABLE calendar_events DROP COLUMN show_as; \
             ALTER TABLE calendar_events DROP COLUMN organizer; \
             ALTER TABLE calendar_events DROP COLUMN attendees; \
             ALTER TABLE calendar_events DROP COLUMN conference_url; \
             ALTER TABLE calendar_events DROP COLUMN recurring; \
             ALTER TABLE calendar_events DROP COLUMN recurrence_summary; \
             ALTER TABLE calendar_events DROP COLUMN status; \
             ALTER TABLE calendar_events DROP COLUMN visibility; \
             ALTER TABLE calendar_events DROP COLUMN created; \
             ALTER TABLE calendar_events DROP COLUMN updated; \
             ALTER TABLE calendar_events DROP COLUMN etag; \
             ALTER TABLE calendar_events DROP COLUMN event_type; \
             ALTER TABLE calendar_events DROP COLUMN organizer_self; \
             ALTER TABLE calendar_events DROP COLUMN locked; \
             ALTER TABLE calendar_events DROP COLUMN guests_can_modify; \
             ALTER TABLE calendar_events DROP COLUMN series_id; \
             ALTER TABLE calendar_events DROP COLUMN original_start; \
             ALTER TABLE calendar_events DROP COLUMN color_id; \
             ALTER TABLE calendar_events DROP COLUMN event_label_id; \
             ALTER TABLE calendar_events DROP COLUMN start_zone; \
             ALTER TABLE calendar_events DROP COLUMN end_zone; \
             ALTER TABLE calendar_events DROP COLUMN dial_in; \
             ALTER TABLE calendar_events DROP COLUMN special_date; \
             DROP TABLE icloud_calendar_objects; \
             DROP TABLE icloud_calendar_state; \
             DROP TABLE document_locations; \
             DROP TABLE document_shapes; \
             DROP TABLE assistant_exchanges; \
             DROP TABLE assistant_changes; \
             DROP TABLE mail_filings; \
             DROP TABLE mail_labels; \
             DROP TABLE mail_messages; \
             DROP TABLE mail_folders; \
             DROP TABLE assistant_batches; \
             DROP TABLE document_proposals; \
             DROP TABLE shared_drive_access; \
             DROP TABLE shared_with_me_access; \
             DROP TABLE connector_sources; \
             DROP TABLE preferences; \
             DROP INDEX idx_documents_source_id; \
             DROP INDEX idx_documents_source_type; \
             ALTER TABLE documents DROP COLUMN source_type; \
             ALTER TABLE documents DROP COLUMN source_state; \
             ALTER TABLE documents DROP COLUMN source_id; \
             ALTER TABLE documents DROP COLUMN external_ref; \
             ALTER TABLE documents DROP COLUMN source_modified_at; \
             ALTER TABLE documents DROP COLUMN source_content_hash; \
             ALTER TABLE documents DROP COLUMN stored_summary; \
             ALTER TABLE documents DROP COLUMN source_parent_folder_id; \
             ALTER TABLE documents DROP COLUMN source_parent_folder_name; \
             ALTER TABLE documents DROP COLUMN source_folder_path; \
             ALTER TABLE documents DROP COLUMN source_account; \
             ALTER TABLE documents DROP COLUMN source_author; \
             ALTER TABLE documents DROP COLUMN source_last_modified_by; \
             ALTER TABLE documents DROP COLUMN source_created_at; \
             ALTER TABLE documents DROP COLUMN source_size_bytes; \
             ALTER TABLE documents DROP COLUMN pm_refreshed_at; \
             DROP INDEX IF EXISTS idx_documents_entity; \
             DROP TABLE entity_aliases; \
             DROP TABLE entities; \
             ALTER TABLE documents DROP COLUMN entity_id; \
             ALTER TABLE projects  DROP COLUMN entity_id; \
             ALTER TABLE usage_log DROP COLUMN cost_usd; \
             DROP TABLE chunk_words; DROP TABLE document_texts; DROP TABLE pictures; DROP TABLE document_links; \
             PRAGMA user_version = 9;",
        )
        .unwrap();

        // Two "PM" docs, one "Atlas - PM" variant of the same project, one "Research"; plus a
        // triage row and a stray chunk vector (to prove the metadata migration leaves vectors be).
        for (vp, hash, project) in [
            ("a.md", "ha", "PM"),
            ("b.md", "hb", "Atlas - PM"),
            ("c.md", "hc", "Research"),
            ("d.md", "hd", "PM"),
        ] {
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash, project) VALUES (?1,'T',?2,?3)",
                params![vp, hash, project],
            )
            .unwrap();
        }
        conn.execute("INSERT INTO projects(name) VALUES ('Research')", [])
            .unwrap();
        let vec = format!("[{}]", vec!["0.1"; 384].join(", "));
        conn.execute(
            "INSERT INTO chunk_vec(rowid, embedding) VALUES (1, ?1)",
            params![vec],
        )
        .unwrap();

        migrations::run(&conn).unwrap();

        // No document is left unresolved.
        let null_ids: i64 = conn
            .query_row(
                "SELECT count(*) FROM documents WHERE entity_id IS NULL",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(null_ids, 0, "every document must resolve to an entity");

        // One entity per distinct project string + the always-seeded 'Unsorted' (NO auto-merge of
        // the variant into PM — that is the user's call via the Teach tab).
        let names: Vec<String> = {
            let mut s = conn
                .prepare("SELECT canonical_name FROM entities WHERE type='project' ORDER BY canonical_name")
                .unwrap();
            s.query_map([], |r| r.get(0))
                .unwrap()
                .collect::<std::result::Result<_, _>>()
                .unwrap()
        };
        assert_eq!(names, vec!["Atlas - PM", "PM", "Research", "Unsorted"]);

        // Each canonical is its own self-alias; the two PM docs share one entity, the variant has
        // its own, and the triage row was attached to the same entity by name.
        let pm: i64 = conn
            .query_row(
                "SELECT entity_id FROM entity_aliases WHERE alias='PM'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let variant: i64 = conn
            .query_row(
                "SELECT entity_id FROM entity_aliases WHERE alias='Atlas - PM'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_ne!(pm, variant);
        let pm_docs: i64 = conn
            .query_row(
                "SELECT count(*) FROM documents WHERE entity_id=?1",
                params![pm],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(pm_docs, 2);
        let research_entity: Option<i64> = conn
            .query_row(
                "SELECT entity_id FROM projects WHERE name='Research'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            research_entity.is_some(),
            "triage row attached to its entity"
        );

        // The vector index is untouched — a metadata migration must never disturb embeddings.
        let vecs: i64 = conn
            .query_row("SELECT count(*) FROM chunk_vec", [], |r| r.get(0))
            .unwrap();
        assert_eq!(vecs, 1, "chunk vectors must survive the entity migration");
    }

    #[test]
    fn migration_v11_defaults_existing_rows_to_stored_vault_documents() {
        // Tear the store back down to a v10-shaped store, seed a document the way v10 wrote them (no
        // source_* columns), then re-run migrations so the real v11 step processes a pre-existing
        // row. Every migration ABOVE v10 must be reverted — v11's source_* columns, v12's
        // `entities.confidence`/`user_confirmed`, v13's `preferences` table, AND v19's
        // `shared_drive_access` — otherwise their re-run ADD COLUMNs / CREATE TABLEs collide with
        // schema still on disk from the initial `open`. FK order: `preferences` drops before
        // `entities`, and `shared_drive_access` before `connector_sources`.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v11.sqlite");
        let conn = open(&path, KEY).unwrap();
        crate::marks::stop(&conn);

        conn.execute_batch(
            // v43/v44: `corrections` and `messages` both predate the rewind point, so unlike
            // `project_milestones` (dropped wholesale below) their added columns have to come off
            // explicitly — and their indexes first, since SQLite won't drop an indexed column.
            // v46: the join drops before the tags it points at — `document_tags.tag_id REFERENCES
            // tags(id)` under `PRAGMA foreign_keys = ON`, so the parent cannot go first (the same
            // rule the `preferences`/`entities` pair below follows).
            // v59: `tasks` references `project_milestones`, `projects` and `task_stacks`, so it drops
            // first, then its stacks.
            // v60: the mod tables go first of all: `mod_ledger` points at `tasks` and
            // `project_milestones`, and every other one at `mods`, which drops after its children.
            // v63: the eleven people tables go before everything, children first: `person_projects`
            // points at `projects` and every other one at `people` or `contact_labels`.
            // v70: `event_projects` points at `projects` too.
            // v71: the one column `preferences` gained.
            "DROP INDEX idx_documents_version_key; \
             DROP INDEX idx_documents_replaced_by; \
             ALTER TABLE documents DROP COLUMN version_key; \
             ALTER TABLE documents DROP COLUMN read_by; \
             DROP TABLE looks_without_text; \
             ALTER TABLE documents DROP COLUMN replaced_by; \
             ALTER TABLE documents DROP COLUMN written_by; \
             ALTER TABLE preferences DROP COLUMN ends_on; \
             DROP TABLE event_projects; \
             DROP TABLE mail_tidying_mails; \
             DROP TABLE mail_tidying; \
             DROP TABLE mail_tidy_left; \
             DROP TABLE document_drafts; \
             DROP TABLE calendar_waiting; \
             DROP TABLE calendar_just_saved; \
             DROP TABLE document_edits; \
             DROP TABLE document_versions; \
             DROP TABLE link_asks; \
             DROP TABLE link_kinds; \
             DROP TABLE link_peers; \
             DROP TABLE link_me; \
             DROP TABLE sync_clashes; \
             DROP TABLE sync_aliases; \
             DROP INDEX idx_mail_messages_with; \
             ALTER TABLE people DROP COLUMN note_blocks; \
             DROP TABLE person_photos; \
             DROP TABLE person_merges; \
             DROP TABLE task_people; \
             DROP TABLE health_files; \
             DROP TABLE tracked_rows; \
             DROP TABLE tracked_sources; \
             DROP TABLE filing_answers; \
             DROP TABLE saved_links; \
             DROP TABLE own_places; \
             ALTER TABLE corrections DROP COLUMN model; \
             DROP TABLE sync_marks; \
             DROP TABLE sync_ids; \
             DROP TABLE file_copies; \
             DROP TABLE mood_entries; \
             DROP TABLE mood_names; \
             DROP TABLE mood_groups; \
             DROP TABLE mood_activities; \
             DROP TABLE mood_words; \
             DROP TABLE health_records; \
             DROP TABLE health_days; \
             DROP TABLE health_sources; \
             DROP TABLE record_asked_steps; \
             DROP TABLE record_asked; \
             DROP TABLE record_events; \
             DROP TABLE record_runs; \
             DROP TABLE record_days; \
             DROP TABLE mail_ruled; \
             DROP TABLE mail_rules; \
             ALTER TABLE mail_filings DROP COLUMN by_rule; \
             DROP TABLE mail_tagged; \
             DROP TABLE mail_tags; \
             DROP TABLE mail_not_waiting; \
             DROP INDEX idx_mail_messages_thread; \
             ALTER TABLE mail_messages DROP COLUMN thread; \
             DROP TABLE mail_draft_files; \
             DROP TABLE mail_drafts; \
             DROP TABLE event_people; \
             DROP TABLE event_reminders; \
             DROP TABLE person_distinct_pairs; \
             DROP TABLE person_projects; \
             DROP TABLE meet_prompt_answers; \
             DROP TABLE interaction_people; \
             DROP TABLE interactions; \
             DROP TABLE person_sources; \
             DROP TABLE label_sources; \
             DROP TABLE person_labels; \
             DROP TABLE contact_labels; \
             DROP TABLE person_details; \
             DROP TABLE people; \
             DROP TABLE mod_ledger; \
             DROP TABLE mod_grants; \
             DROP TABLE mod_kv; \
             DROP TABLE mod_doc_data; \
             DROP TABLE mod_secrets; \
             DROP TABLE mod_overlay; \
             DROP TABLE mod_focus_lines; \
             DROP TABLE mod_things; \
             DROP TABLE focus_shown; \
             DROP TABLE entry_filings; \
             DROP TABLE work_names; \
             DROP TABLE watched_entries; \
             DROP TABLE watched_documents; \
             DROP TABLE watches; \
             DROP TABLE ai_reservations; \
             DROP TABLE mods; \
             DROP TABLE mcp_clients; \
             DROP INDEX idx_usage_log_provider_created; \
             ALTER TABLE usage_log DROP COLUMN served_provider; \
             ALTER TABLE usage_log DROP COLUMN cached_tokens; \
             ALTER TABLE usage_log DROP COLUMN cache_write_tokens; \
             ALTER TABLE usage_log DROP COLUMN thinking_tokens; \
             ALTER TABLE usage_log DROP COLUMN outcome; \
             ALTER TABLE usage_log DROP COLUMN cost_note; \
             ALTER TABLE usage_log DROP COLUMN mod_id; \
             DROP TABLE tasks; \
             DROP TABLE task_stacks; \
             DROP TABLE document_tags; \
             DROP TABLE tags; \
             DROP TABLE retrieval_feedback; \
             ALTER TABLE messages DROP COLUMN retrieved_chunk_ids; \
             ALTER TABLE messages DROP COLUMN retrieved_chunk_uids; \
             ALTER TABLE messages DROP COLUMN retrieved_config_stamp; \
             DROP INDEX idx_corrections_pipeline; \
             ALTER TABLE corrections DROP COLUMN pipeline_version; \
             ALTER TABLE usage_log DROP COLUMN provider; \
             ALTER TABLE usage_log DROP COLUMN latency_ms; \
             ALTER TABLE usage_log DROP COLUMN fallback_reason; \
             ALTER TABLE documents DROP COLUMN rebuild_pass; \
             DROP TABLE flags; \
             ALTER TABLE chunks DROP COLUMN chat_turn_id; \
             ALTER TABLE chunks DROP COLUMN chunk_at; \
             DROP TABLE chat_sessions; \
             DROP TABLE photos; \
             DROP TABLE project_activity; \
             DROP TABLE project_activity_daily; \
             DROP TABLE spreadsheets; \
             DROP TABLE project_milestones; \
             ALTER TABLE projects DROP COLUMN last_touched; \
             ALTER TABLE projects DROP COLUMN importance; \
             ALTER TABLE projects DROP COLUMN archived_at; \
             DROP INDEX idx_calendar_events_special; \
             DROP INDEX idx_calendar_events_uid; \
             DROP INDEX idx_calendar_events_entity; \
             ALTER TABLE calendar_events DROP COLUMN kind_override; \
             DROP INDEX idx_calendar_events_calendar; \
             DROP TABLE calendars; \
             ALTER TABLE calendar_events DROP COLUMN uid; \
             ALTER TABLE calendar_events DROP COLUMN entity_id; \
             ALTER TABLE calendar_events DROP COLUMN show_as; \
             ALTER TABLE calendar_events DROP COLUMN organizer; \
             ALTER TABLE calendar_events DROP COLUMN attendees; \
             ALTER TABLE calendar_events DROP COLUMN conference_url; \
             ALTER TABLE calendar_events DROP COLUMN recurring; \
             ALTER TABLE calendar_events DROP COLUMN recurrence_summary; \
             ALTER TABLE calendar_events DROP COLUMN status; \
             ALTER TABLE calendar_events DROP COLUMN visibility; \
             ALTER TABLE calendar_events DROP COLUMN created; \
             ALTER TABLE calendar_events DROP COLUMN updated; \
             ALTER TABLE calendar_events DROP COLUMN etag; \
             ALTER TABLE calendar_events DROP COLUMN event_type; \
             ALTER TABLE calendar_events DROP COLUMN organizer_self; \
             ALTER TABLE calendar_events DROP COLUMN locked; \
             ALTER TABLE calendar_events DROP COLUMN guests_can_modify; \
             ALTER TABLE calendar_events DROP COLUMN series_id; \
             ALTER TABLE calendar_events DROP COLUMN original_start; \
             ALTER TABLE calendar_events DROP COLUMN color_id; \
             ALTER TABLE calendar_events DROP COLUMN event_label_id; \
             ALTER TABLE calendar_events DROP COLUMN start_zone; \
             ALTER TABLE calendar_events DROP COLUMN end_zone; \
             ALTER TABLE calendar_events DROP COLUMN dial_in; \
             ALTER TABLE calendar_events DROP COLUMN special_date; \
             DROP TABLE icloud_calendar_objects; \
             DROP TABLE icloud_calendar_state; \
             DROP TABLE document_locations; \
             DROP TABLE document_shapes; \
             DROP TABLE assistant_exchanges; \
             DROP TABLE assistant_changes; \
             DROP TABLE mail_filings; \
             DROP TABLE mail_labels; \
             DROP TABLE mail_messages; \
             DROP TABLE mail_folders; \
             DROP TABLE assistant_batches; \
             DROP TABLE document_proposals; \
             DROP TABLE shared_drive_access; \
             DROP TABLE shared_with_me_access; \
             DROP TABLE connector_sources; \
             DROP TABLE preferences; \
             DROP INDEX idx_documents_source_id; \
             DROP INDEX idx_documents_source_type; \
             ALTER TABLE documents DROP COLUMN source_type; \
             ALTER TABLE documents DROP COLUMN source_state; \
             ALTER TABLE documents DROP COLUMN source_id; \
             ALTER TABLE documents DROP COLUMN external_ref; \
             ALTER TABLE documents DROP COLUMN source_modified_at; \
             ALTER TABLE documents DROP COLUMN source_content_hash; \
             ALTER TABLE documents DROP COLUMN stored_summary; \
             ALTER TABLE documents DROP COLUMN source_parent_folder_id; \
             ALTER TABLE documents DROP COLUMN source_parent_folder_name; \
             ALTER TABLE documents DROP COLUMN source_folder_path; \
             ALTER TABLE documents DROP COLUMN source_account; \
             ALTER TABLE documents DROP COLUMN source_author; \
             ALTER TABLE documents DROP COLUMN source_last_modified_by; \
             ALTER TABLE documents DROP COLUMN source_created_at; \
             ALTER TABLE documents DROP COLUMN source_size_bytes; \
             ALTER TABLE documents DROP COLUMN pm_refreshed_at; \
             ALTER TABLE entities DROP COLUMN confidence; \
             ALTER TABLE entities DROP COLUMN user_confirmed; \
             ALTER TABLE usage_log DROP COLUMN cost_usd; \
             DROP TABLE chunk_words; DROP TABLE document_texts; DROP TABLE pictures; DROP TABLE document_links; \
             PRAGMA user_version = 10;",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash) VALUES ('a.md','A','ha')",
            [],
        )
        .unwrap();

        migrations::run(&conn).unwrap();

        // The pre-existing row reads as a fully-stored vault document with an empty pointer — no
        // backfill needed (rule #3).
        let (st, state, sid): (String, String, Option<String>) = conn
            .query_row(
                "SELECT source_type, source_state, source_id FROM documents WHERE vault_path='a.md'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(st, "vault");
        assert_eq!(state, "ok");
        assert_eq!(sid, None);

        // An index-only row keyed by a stable source id coexists, using the synthetic vault_path
        // sentinel to satisfy NOT NULL UNIQUE without a real Markdown file.
        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash, source_type, source_id) \
             VALUES ('idx://src-1','Pointer','hp','index_only','src-1')",
            [],
        )
        .unwrap();

        // The partial unique index permits many NULL-source_id vault rows but rejects a duplicate
        // stable id.
        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash) VALUES ('b.md','B','hb')",
            [],
        )
        .unwrap();
        let dup = conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash, source_type, source_id) \
             VALUES ('idx://src-1-dup','Dup','hd','index_only','src-1')",
            [],
        );
        assert!(
            dup.is_err(),
            "a duplicate stable source_id must be rejected"
        );

        // The CHECK constraints reject an out-of-range discriminator / state.
        assert!(
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash, source_type) \
                 VALUES ('z.md','Z','hz','bogus')",
                [],
            )
            .is_err(),
            "source_type CHECK must reject an unknown value"
        );
    }

    #[test]
    fn embed_batch_ladder_spends_peak_activation_in_proportion_to_ram() {
        // bge-small activations are ~12 MiB per unit of batch, so these rungs are 96 / 192 / 384 MiB.
        assert_eq!(embed_batch_for_ram(Some(32.0)), MAX_EMBED_BATCH);
        assert_eq!(embed_batch_for_ram(Some(16.0)), MAX_EMBED_BATCH);
        assert_eq!(embed_batch_for_ram(Some(AMPLE_RAM_GB)), MAX_EMBED_BATCH);
        assert_eq!(embed_batch_for_ram(Some(7.9)), MAX_EMBED_BATCH / 2);
        assert_eq!(
            embed_batch_for_ram(Some(MODEST_RAM_GB)),
            MAX_EMBED_BATCH / 2
        );
        assert_eq!(embed_batch_for_ram(Some(3.9)), GENTLE_EMBED_BATCH);
        assert_eq!(embed_batch_for_ram(Some(1.0)), GENTLE_EMBED_BATCH);
    }

    #[test]
    fn unknown_ram_takes_the_smallest_rung() {
        // A platform that won't report its RAM must not be treated as a large one: being too greedy
        // on a small machine is the failure that matters.
        assert_eq!(embed_batch_for_ram(None), GENTLE_EMBED_BATCH);
    }

    #[test]
    fn fast_mode_never_asks_for_an_unbounded_batch() {
        // The whole defect in one assertion: `None` here meant "whatever fastembed likes", which was
        // 256 and a 3 GiB attention tensor the onnxruntime arena never gave back.
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("speed.sqlite"), KEY).unwrap();
        assert!(
            indexing_embed_batch(&conn).is_some(),
            "fast mode (the default, with no setting stored) must still cap the batch"
        );

        set_setting(&conn, INDEXING_SPEED_KEY, "fast").unwrap();
        let fast = indexing_embed_batch(&conn).expect("fast mode caps the batch");
        set_setting(&conn, INDEXING_SPEED_KEY, "gentle").unwrap();
        let gentle = indexing_embed_batch(&conn).expect("gentle mode caps the batch");

        assert!(
            fast <= MAX_EMBED_BATCH,
            "fast batch {fast} exceeds the measured ceiling"
        );
        assert!(
            gentle <= fast,
            "gentle ({gentle}) must never ask for more than fast ({fast})"
        );
    }

    /// The current build's schema version, read off a freshly migrated store.
    fn latest_version() -> i64 {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("probe.sqlite"), KEY).unwrap();
        conn.query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap()
    }

    /// I-28: a store a newer PM wrote is refused with the typed fault, and the refusal writes
    /// nothing: the file is byte-for-byte what the newer PM left, at its own version, data intact.
    #[test]
    fn a_store_newer_than_this_build_is_refused_and_left_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let newer = latest_version() + 1;
        {
            let conn = open(&path, KEY).unwrap();
            conn.execute("INSERT INTO projects(name) VALUES ('Atlas')", [])
                .unwrap();
            // What a newer PM's next migration would leave behind: its own version, and schema this
            // build has never seen.
            conn.execute_batch(&format!(
                "CREATE TABLE from_the_future(x); PRAGMA user_version = {newer};"
            ))
            .unwrap();
            // Fold the WAL in, so the main file alone is the whole store being compared.
            conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .unwrap();
        }
        let before = std::fs::read(&path).unwrap();

        let err = open(&path, KEY).expect_err("a newer store must not open");
        match &err {
            Error::Vault(fault) => {
                assert_eq!(fault.code, crate::error::VaultFaultCode::NewerStore);
                assert_eq!(fault.message, NEWER_STORE_MSG);
            }
            other => panic!("expected the typed newer-store fault, got {other:?}"),
        }
        assert_eq!(
            err.to_string(),
            NEWER_STORE_MSG,
            "the message the user reads"
        );
        assert!(
            !err.to_string().contains(WRONG_KEY_OR_CORRUPT_MSG),
            "nothing about it may read as a brick"
        );

        assert_eq!(
            std::fs::read(&path).unwrap(),
            before,
            "the refused open wrote nothing"
        );
        let conn = open_keyed(&path, KEY).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, newer, "its version is the newer PM's, not rewound");
        let kept: i64 = conn
            .query_row(
                "SELECT count(*) FROM projects WHERE name = 'Atlas'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, 1);
    }

    /// The boundary: a store at exactly this build's version opens as it always has, and migrates
    /// nothing (its schema cookie doesn't move).
    #[test]
    fn a_store_at_this_builds_version_opens_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let cookie = {
            let conn = open(&path, KEY).unwrap();
            conn.query_row("PRAGMA schema_version", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        let conn = open(&path, KEY).expect("a current store opens");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, latest_version());
        let after: i64 = conn
            .query_row("PRAGMA schema_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(after, cookie, "nothing ran");
    }

    // ---- wipe on delete ------------------------------------------------------------------------

    use crate::backup::strip::decrypted_file;

    fn random_hex() -> String {
        crate::vault::random_array::<8>()
            .unwrap()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    fn holds(haystack: &[u8], needle: &[u8]) -> bool {
        haystack.windows(needle.len()).any(|w| w == needle)
    }

    /// Every page the WAL holds, decrypted. Page 1 of the store goes first only because the reader
    /// expects a file to start with it.
    fn decrypted_wal(path: &Path) -> Vec<u8> {
        let wal = std::fs::read(path.with_extension("sqlite-wal")).unwrap();
        let mut pages = std::fs::read(path).unwrap()[..4096].to_vec();
        for frame in wal
            .get(32..)
            .unwrap_or_default()
            .as_chunks::<{ 24 + 4096 }>()
            .0
        {
            pages.extend_from_slice(&frame[24..]);
        }
        let dir = tempfile::tempdir().unwrap();
        let copy = dir.path().join("pages");
        std::fs::write(&copy, pages).unwrap();
        decrypted_file(&copy, KEY)
    }

    /// What one planted document can be found by: its text, a word only the keyword index was
    /// given, and its vector.
    struct Planted {
        id: i64,
        text: String,
        word: String,
        vector: Vec<u8>,
    }

    impl Planted {
        /// Which of the three are still somewhere in `bytes`. The word is looked for by its tail,
        /// because the index stores a term as what differs from the one before it.
        fn found_in(&self, bytes: &[u8]) -> [bool; 3] {
            [
                holds(bytes, self.text.as_bytes()),
                holds(bytes, &self.word.as_bytes()[4..]),
                holds(bytes, &self.vector[..32]),
            ]
        }
    }

    /// Enough documents, each in its own write, that deleting every other one frees whole pages,
    /// rebalances others and leaves the keyword index in several segments.
    fn plant(conn: &Connection) -> Vec<Planted> {
        (0..120u32)
            .map(|n| {
                let (text, word) = (random_hex(), random_hex());
                // Between 1 and 2, with the document's number in the bits: a vector that two of them
                // shared would still be found after one was deleted.
                let random = u16::from_le_bytes(crate::vault::random_array::<2>().unwrap());
                let value = f32::from_bits(0x3f80_0000 | (n << 16) | u32::from(random));
                let vector: Vec<u8> = std::iter::repeat_n(value.to_le_bytes(), 384)
                    .flatten()
                    .collect();
                let body = format!("{text} ").repeat(if n % 10 == 0 { 600 } else { 60 });
                conn.execute_batch("BEGIN").unwrap();
                conn.execute(
                    "INSERT INTO documents(vault_path, title, content_hash, ext) \
                     VALUES (?1, ?2, ?1, 'md')",
                    params![format!("{n}.md"), text],
                )
                .unwrap();
                let id = conn.last_insert_rowid();
                conn.execute(
                    "INSERT INTO chunks(document_id, ordinal, content, char_count) \
                     VALUES (?1, 0, ?2, 1)",
                    params![id, body],
                )
                .unwrap();
                let chunk = conn.last_insert_rowid();
                conn.execute(
                    "INSERT INTO chunk_vec(rowid, embedding) VALUES (?1, ?2)",
                    params![chunk, vector],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
                    params![chunk, format!("{body} {word}")],
                )
                .unwrap();
                conn.execute_batch("COMMIT").unwrap();
                Planted {
                    id,
                    text,
                    word,
                    vector,
                }
            })
            .collect()
    }

    fn delete_every_other(conn: &Connection, planted: &[Planted]) {
        let tx = conn.unchecked_transaction().unwrap();
        for doc in planted.iter().step_by(2) {
            crate::ingest::delete_document(&tx, doc.id).unwrap();
        }
        tx.commit().unwrap();
    }

    #[test]
    fn what_is_deleted_is_gone_from_the_store_and_its_wal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let conn = open(&path, KEY).unwrap();
        // Keep every frame in the WAL, so the control below doesn't depend on when SQLite would
        // next have checkpointed by itself.
        conn.execute_batch("PRAGMA wal_autocheckpoint = 0").unwrap();
        let planted = plant(&conn);
        delete_every_other(&conn, &planted);
        // The control: until the WAL is emptied, the pages from before the delete are still in it.
        assert!(holds(&decrypted_wal(&path), planted[0].text.as_bytes()));

        while wipe_step(&conn, false, false).unwrap() {}
        let wal = path.with_extension("sqlite-wal");
        assert_eq!(std::fs::metadata(wal).unwrap().len(), 0);
        let bytes = decrypted_file(&path, KEY);
        for (n, doc) in planted.iter().enumerate() {
            let expected = [n % 2 == 1; 3];
            assert_eq!(
                doc.found_in(&bytes),
                expected,
                "document {n}: [text, index word, vector]"
            );
        }
    }

    #[test]
    fn the_switch_is_on_until_turned_off_and_stays_as_left() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let pragma = |conn: &Connection| -> i64 {
            conn.query_row("PRAGMA secure_delete", [], |r| r.get(0))
                .unwrap()
        };
        {
            let conn = open(&path, KEY).unwrap();
            assert_eq!(pragma(&conn), 1, "on by default");
            set_bool(&conn, WIPE_ON_DELETE_KEY, false).unwrap();
        }
        let conn = open(&path, KEY).unwrap();
        assert_eq!(pragma(&conn), 0);

        // Off, a delete leaves its bytes behind, which is also what shows the test above can see.
        let planted = plant(&conn);
        delete_every_other(&conn, &planted);
        assert!(!wipe_step(&conn, false, false).unwrap());
        assert!(
            std::fs::metadata(path.with_extension("sqlite-wal"))
                .unwrap()
                .len()
                > 0,
            "off, the WAL is left alone"
        );
        conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
            .unwrap();
        let bytes = decrypted_file(&path, KEY);
        let left = |what: usize| {
            planted
                .iter()
                .step_by(2)
                .any(|doc| doc.found_in(&bytes)[what])
        };
        assert!(left(0), "deleted text should still be in the free space");
        assert!(left(1), "the keyword index should still hold deleted words");
    }

    /// How many of the keyword index's blocks hold `word`, looked for by its tail: the index stores
    /// a term as what differs from the one before it.
    fn indexed(conn: &Connection, word: &str) -> i64 {
        conn.query_row(
            "SELECT count(*) FROM chunks_fts_data WHERE instr(block, ?1) > 0",
            [&word.as_bytes()[4..]],
            |r| r.get(0),
        )
        .unwrap()
    }

    /// Documents added between two steps leave a few new segments below the ones being merged,
    /// fewer than the four FTS5 would otherwise ask of a level: that isn't the merge finishing.
    #[test]
    fn documents_added_between_two_steps_do_not_end_the_merge_early() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        // Tiny index pages, so that these few documents take more than one step to merge.
        conn.execute(
            "INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('pgsz', 32)",
            [],
        )
        .unwrap();
        let planted = plant(&conn);
        while wipe_step(&conn, false, false).unwrap() {}
        crate::ingest::delete_document(&conn, planted[0].id).unwrap();
        assert!(wipe_step(&conn, false, true).unwrap(), "more to merge");
        for rowid in [1001, 1002] {
            conn.execute(
                "INSERT INTO chunks_fts(rowid, content) VALUES (?1, 'added')",
                [rowid],
            )
            .unwrap();
        }
        while wipe_step(&conn, true, false).unwrap() {}
        assert_eq!(indexed(&conn, &planted[0].word), 0);
    }

    /// The words kept of connected files have an index of their own, which has no text to be built from
    /// again.
    #[test]
    fn the_words_kept_of_a_connected_file_are_wiped_too() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        let held = |word: &str| -> i64 {
            conn.query_row(
                "SELECT count(*) FROM chunk_words_data WHERE instr(block, ?1) > 0",
                [&word.as_bytes()[4..]],
                |r| r.get(0),
            )
            .unwrap()
        };
        let planted = plant(&conn);
        for doc in &planted {
            conn.execute(
                "INSERT INTO chunk_words(rowid, content) \
                 SELECT id, ?2 FROM chunks WHERE document_id = ?1",
                params![doc.id, doc.word],
            )
            .unwrap();
        }
        while wipe_step(&conn, false, false).unwrap() {}
        assert!(held(&planted[0].word) > 0);
        // One alone, in an index that is already one segment: the hardest to get out.
        crate::ingest::delete_document(&conn, planted[0].id).unwrap();
        assert!(held(&planted[0].word) > 0, "a delete only notes it");
        while wipe_step(&conn, false, true).unwrap() {}
        assert_eq!(held(&planted[0].word), 0);
        assert!(held(&planted[1].word) > 0, "the others stay");

        delete_every_other(&conn, &planted[1..]);
        while wipe_step(&conn, false, true).unwrap() {}
        for (n, doc) in planted.iter().enumerate().skip(1) {
            assert_eq!(held(&doc.word) > 0, n % 2 == 0, "document {n}");
        }
        conn.execute(
            "INSERT INTO chunk_words(chunk_words) VALUES ('integrity-check')",
            [],
        )
        .unwrap();
        assert_eq!(get_setting(&conn, WORDS_DUE_KEY).unwrap(), None);
    }

    /// A merge that stops short of the top level keeps the delete's marker and the words under it,
    /// and no later merge of that one segment takes them out.
    #[test]
    fn words_a_merge_would_keep_are_cleared_all_the_same() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        let word = plant_a_word_a_merge_keeps(&conn);
        while wipe_step(&conn, false, false).unwrap() {}
        assert_eq!(indexed(&conn, &word), 0);
    }

    /// The quit limit can't cut a rebuild short, so quitting leaves it owed, and the next launch's
    /// turn runs it without waiting out the hour.
    #[test]
    fn quitting_leaves_the_rebuild_to_a_later_turn() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        let word = plant_a_word_a_merge_keeps(&conn);
        while wipe_step(&conn, false, true).unwrap() {}
        assert!(indexed(&conn, &word) > 0, "no rebuild while quitting");
        while wipe_step(&conn, false, false).unwrap() {}
        assert_eq!(indexed(&conn, &word), 0);
    }

    /// A rebuild costs the whole index, so one that fails isn't tried again every minute.
    #[test]
    fn a_rebuild_that_fails_waits_for_the_gap() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        plant_a_word_a_merge_keeps(&conn);
        // As if much had been deleted, which is what lets a merge start inside the gap.
        set_setting(&conn, WORDS_DELETED_KEY, "1000").unwrap();
        // A merge never touches this table and a rebuild empties it.
        conn.execute_batch("DROP TABLE chunks_fts_docsize").unwrap();
        while wipe_step(&conn, false, false).is_ok_and(|more| more) {}
        assert_eq!(
            get_setting(&conn, WORDS_DUE_KEY).unwrap().as_deref(),
            Some("new"),
            "still owed"
        );
        assert!(
            !wipe_step(&conn, false, false).expect("the next minute doesn't try"),
            "nothing to do yet"
        );
    }

    /// Reading FTS5's record wrong in that direction would rebuild the index after every merge, and
    /// nothing else here would notice.
    #[test]
    fn a_merge_that_reaches_the_top_level_needs_no_rebuild() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        let occupied = || {
            let structure: Vec<u8> = conn
                .query_row("SELECT block FROM chunks_fts_data WHERE id = 10", [], |r| {
                    r.get(0)
                })
                .unwrap();
            top_level_occupied(&structure)
        };
        let add = |rowid: i64, text: &str| {
            conn.execute(
                "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
                rusqlite::params![rowid, text],
            )
            .unwrap();
        };
        // Tiny index pages and two long rows, so that the merged segment is bigger in pages than
        // the write after it, which would otherwise move it down.
        conn.execute(
            "INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('pgsz', 32)",
            [],
        )
        .unwrap();
        let long = (0..20).map(|n| format!("w{n:07} ")).collect::<String>();
        add(1, &long);
        add(2, &long);
        conn.execute("INSERT INTO chunks_fts(chunks_fts) VALUES ('optimize')", [])
            .unwrap();
        assert!(occupied());
        // A later write sits below it.
        add(3, "one");
        assert!(occupied());
    }

    #[test]
    fn a_delete_in_the_middle_of_a_merge_leaves_it_to_the_next_turn() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        let planted = plant(&conn);
        delete_every_other(&conn, &planted);
        assert!(wipe_step(&conn, false, false).unwrap(), "more to merge");
        crate::ingest::delete_document(&conn, planted[1].id).unwrap();
        assert!(!wipe_step(&conn, true, false).unwrap());
        assert_eq!(
            get_setting(&conn, WORDS_DUE_KEY).unwrap().as_deref(),
            Some("new")
        );
        // Half of everything is deleted, so the next turn doesn't wait out the hour: the merge was
        // cut short and the count was kept. Under the share it waits like any other.
        assert!(wipe_step(&conn, false, false).unwrap());
        while wipe_step(&conn, true, false).unwrap() {}
        assert_eq!(get_setting(&conn, WORDS_DUE_KEY).unwrap(), None);
    }

    fn started_minutes_ago(conn: &Connection, minutes: i64) {
        let at = chrono::Utc::now() - chrono::Duration::minutes(minutes);
        set_setting(conn, MERGE_STARTED_KEY, &at.to_rfc3339()).unwrap();
    }

    /// An hour is too long to keep the words of something big: one chunk in ten deleted since the
    /// last merge brings the next one at once.
    #[test]
    fn a_large_share_deleted_does_not_wait_the_hour() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        let planted = plant(&conn);
        while wipe_step(&conn, false, false).unwrap() {}
        started_minutes_ago(&conn, 1);

        // 11 of 120 is under a tenth.
        for doc in &planted[..11] {
            crate::ingest::delete_document(&conn, doc.id).unwrap();
        }
        assert!(!wipe_step(&conn, false, false).unwrap());
        crate::ingest::delete_document(&conn, planted[11].id).unwrap();
        assert!(wipe_step(&conn, false, false).unwrap());
        while wipe_step(&conn, true, false).unwrap() {}

        // Counted from that merge: one more is nowhere near.
        started_minutes_ago(&conn, 1);
        crate::ingest::delete_document(&conn, planted[12].id).unwrap();
        assert!(!wipe_step(&conn, false, false).unwrap());
    }

    fn wal_bytes(path: &Path) -> u64 {
        std::fs::metadata(path.with_extension("sqlite-wal"))
            .unwrap()
            .len()
    }

    /// A merge writes the whole index, so a file saved over and over must not buy one a minute. The
    /// WAL is emptied every turn all the same.
    #[test]
    fn a_merge_starts_at_most_once_an_hour_unless_quitting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let conn = open(&path, KEY).unwrap();
        let planted = plant(&conn);
        delete_every_other(&conn, &planted);
        while wipe_step(&conn, false, false).unwrap() {}

        crate::ingest::delete_document(&conn, planted[1].id).unwrap();
        for minutes in [0, 59] {
            started_minutes_ago(&conn, minutes);
            assert!(!wipe_step(&conn, false, false).unwrap(), "{minutes} min");
            assert_eq!(wal_bytes(&path), 0);
            assert_eq!(
                get_setting(&conn, WORDS_DUE_KEY).unwrap().as_deref(),
                Some("new"),
                "still owed"
            );
        }
        assert!(holds(
            &decrypted_file(&path, KEY),
            &planted[1].word.as_bytes()[4..]
        ));

        // Quitting doesn't wait, and nor does a clock that has been set back since.
        started_minutes_ago(&conn, 1);
        assert!(wipe_step(&conn, false, true).unwrap());
        crate::ingest::delete_document(&conn, planted[3].id).unwrap();
        started_minutes_ago(&conn, -90);
        assert!(wipe_step(&conn, false, false).unwrap());
    }

    /// Words deleted before a store was ever swept (an older PM noted nothing) are merged away
    /// without waiting for another delete.
    #[test]
    fn what_was_deleted_before_the_first_sweep_is_merged_away_too() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let planted = {
            let conn = open(&path, KEY).unwrap();
            conn.execute_batch("DROP TRIGGER temp.wipe_words").unwrap();
            let planted = plant(&conn);
            delete_every_other(&conn, &planted);
            planted
        };
        let conn = open(&path, KEY).unwrap();
        while wipe_step(&conn, false, false).unwrap() {}
        let bytes = decrypted_file(&path, KEY);
        assert!(planted
            .iter()
            .step_by(2)
            .all(|doc| !doc.found_in(&bytes)[1]));
    }

    /// Only the live index is swept: what a delete freed while wiping was off stays in free space,
    /// which is why this looks in the index's own blocks and not in the file.
    #[test]
    fn turning_wiping_back_on_sweeps_what_was_deleted_while_it_was_off() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        let planted = plant(&conn);
        while wipe_step(&conn, false, false).unwrap() {}
        let indexed = || indexed(&conn, &planted[0].word);
        crate::settings::save_wipe_on_delete(&conn, false).unwrap();
        crate::ingest::delete_document(&conn, planted[0].id).unwrap();
        assert!(indexed() > 0, "a delete only adds a marker");
        crate::settings::save_wipe_on_delete(&conn, true).unwrap();
        while wipe_step(&conn, false, false).unwrap() {}
        assert_eq!(indexed(), 0);
    }

    /// The first sweep has no note from a delete behind it: failing (a full disk, a quit that
    /// couldn't wait) must not be the last anyone hears of it.
    #[test]
    fn a_merge_that_fails_is_still_owed_and_the_wal_is_emptied() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let conn = open(&path, KEY).unwrap();
        conn.execute_batch("DROP TABLE chunks_fts").unwrap();
        assert!(wal_bytes(&path) > 0);
        assert!(wipe_step(&conn, false, false).is_err());
        assert_eq!(wal_bytes(&path), 0);
        assert_eq!(
            get_setting(&conn, WORDS_DUE_KEY).unwrap().as_deref(),
            Some("new")
        );
    }

    #[test]
    fn a_wal_another_reader_holds_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let conn = open(&path, KEY).unwrap();
        let patience = || -> i64 {
            conn.query_row("PRAGMA busy_timeout", [], |r| r.get(0))
                .unwrap()
        };
        let as_opened = patience();
        assert!(as_opened > 0);
        let reader = open_reader(&path, KEY).unwrap();
        reader
            .execute_batch("BEGIN; SELECT count(*) FROM settings")
            .unwrap();
        set_setting(&conn, "something", "written").unwrap();
        assert!(empty_wal(&conn, false).is_err());
        assert!(wal_bytes(&path) > 0);
        assert_eq!(patience(), as_opened, "everything else goes on waiting");
        reader.execute_batch("COMMIT").unwrap();
        empty_wal(&conn, false).unwrap();
        assert_eq!(wal_bytes(&path), 0);
    }

    #[test]
    fn a_merge_still_due_is_remembered_when_the_store_is_shut() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let planted = {
            let conn = open(&path, KEY).unwrap();
            // Swept already, so only the note of the delete can bring the next merge.
            while wipe_step(&conn, false, false).unwrap() {}
            let planted = plant(&conn);
            delete_every_other(&conn, &planted);
            planted
        };
        let conn = open(&path, KEY).unwrap();
        while wipe_step(&conn, false, true).unwrap() {}
        let bytes = decrypted_file(&path, KEY);
        assert!(planted
            .iter()
            .step_by(2)
            .all(|doc| doc.found_in(&bytes) == [false; 3]));
        assert_eq!(get_setting(&conn, WORDS_DUE_KEY).unwrap(), None);
    }
}
