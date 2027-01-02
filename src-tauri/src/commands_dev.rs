// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Developer-mode inspection commands — the STRICTLY READ-ONLY backend for the runtime
//! Developer mode (issue #78). Every command here reads internal state and returns a
//! redacted, allow-listed view of it; none mutates the store or the schema.
//!
//! Security model — the feature ships to ALL users from a PUBLIC repo, so the real risk is
//! outward leakage (a screenshot or a pasted bug report), not on-device viewing:
//!  * Redaction happens HERE, in the backend, so a withheld value never even crosses IPC.
//!  * The raw-table browser uses a fixed `(table → projected columns)` allow-list — never
//!    `SELECT *`, never an interpolated table name — so a column added by a future migration
//!    can never auto-appear; surfacing one is a deliberate edit to [`TABLES`] in this file.
//!  * Free-text/personal columns are truncated or shown only as a length; the `settings`
//!    grab-bag (which also holds the archived `learning_profile` and the UI blobs) shows
//!    key + type + length, with only a small safe-list of operational scalar keys rendered.
//!  * No keychain read and no portable-file (`*.pmrules` / `*.pmindex`) decrypt lives here —
//!    OAuth tokens, feed URLs and the encryption keys are never reachable from this module.

use rusqlite::types::Value;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::error::{Error, Result};
use crate::sidecar::{SandboxReport, SidecarStatus};
use crate::{db, retrieval, AppState};

/// How a column's value is rendered into the read-only browser. Applied to TEXT values
/// only; numbers/nulls/blobs are formatted directly, so a render can only ever *narrow*
/// what is shown, never widen it.
#[derive(Clone, Copy)]
enum Render {
    /// Short, non-personal value shown as-is (ids, enums, flags, timestamps, counts).
    Plain,
    /// Free text shown as its first `n` chars (a `…` is appended when it was longer).
    Trunc(usize),
    /// Personal/large free text shown only as a length — never its content.
    Len,
}

struct Column {
    name: &'static str,
    render: Render,
}

const fn plain(name: &'static str) -> Column {
    Column {
        name,
        render: Render::Plain,
    }
}
const fn trunc(name: &'static str, n: usize) -> Column {
    Column {
        name,
        render: Render::Trunc(n),
    }
}
const fn len(name: &'static str) -> Column {
    Column {
        name,
        render: Render::Len,
    }
}

struct Table {
    name: &'static str,
    columns: &'static [Column],
}

/// The ONE reviewed allow-list. Each entry is a browsable table and the exact columns
/// (with their redaction) exposed for it. To surface a new table or column, add it HERE —
/// that deliberate edit is the review step the security model relies on. `settings` is
/// intentionally absent: it routes to [`settings_page`], which redacts by default.
const TABLES: &[Table] = &[
    Table {
        name: "documents",
        columns: &[
            plain("id"),
            trunc("title", 80),
            plain("project"),
            plain("entity_id"),
            plain("source_type"),
            plain("source_state"),
            plain("importance"),
            plain("reviewed"),
            trunc("content_hash", 12),
            trunc("external_ref", 60),
            plain("source_id"),
            plain("ingested_at"),
        ],
    },
    Table {
        name: "chunks",
        columns: &[
            plain("id"),
            plain("document_id"),
            plain("ordinal"),
            trunc("heading", 60),
            plain("kind"),
            plain("char_count"),
            trunc("uid", 12),
            plain("parent_id"),
            len("content"),
        ],
    },
    Table {
        name: "entities",
        columns: &[
            plain("id"),
            plain("type"),
            trunc("canonical_name", 80),
            plain("confidence"),
            plain("user_confirmed"),
            plain("created_at"),
            plain("updated_at"),
        ],
    },
    Table {
        name: "entity_aliases",
        columns: &[
            plain("id"),
            plain("entity_id"),
            trunc("alias", 80),
            plain("created_at"),
        ],
    },
    Table {
        name: "preferences",
        columns: &[
            plain("id"),
            plain("scope"),
            plain("entity_id"),
            trunc("condition", 80),
            trunc("value", 80),
            plain("source"),
            plain("confidence"),
            plain("user_confirmed"),
            plain("created_at"),
            plain("updated_at"),
            plain("ends_on"),
        ],
    },
    Table {
        name: "corrections",
        columns: &[
            plain("id"),
            plain("document_id"),
            plain("field"),
            trunc("before_val", 60),
            trunc("after_val", 60),
            trunc("title", 60),
            plain("pipeline_version"),
            plain("model"),
            plain("created_at"),
        ],
    },
    Table {
        name: "filing_answers",
        columns: &[
            plain("id"),
            plain("document_id"),
            trunc("place", 60),
            trunc("folder", 60),
            plain("model"),
            plain("pipeline_version"),
            plain("known_project"),
            plain("folder_filed"),
            plain("folder_same"),
            plain("sure"),
            plain("project_changed"),
            plain("tags_changed"),
            plain("importance_changed"),
            plain("press"),
            plain("press_files"),
            plain("answered_at"),
        ],
    },
    // Without the name, the position and the town: this view is for copying from.
    Table {
        name: "own_places",
        columns: &[
            plain("id"),
            plain("kind"),
            plain("exact"),
            plain("source"),
            plain("confirmed"),
            plain("created_at"),
            plain("updated_at"),
        ],
    },
    Table {
        name: "projects",
        columns: &[
            plain("name"),
            plain("entity_id"),
            plain("deadline"),
            plain("size"),
            trunc("blocked_by", 40),
            trunc("parent", 40),
            plain("created_at"),
            plain("updated_at"),
        ],
    },
    Table {
        name: "conversations",
        columns: &[
            plain("id"),
            trunc("title", 60),
            plain("project"),
            plain("created_at"),
            plain("updated_at"),
        ],
    },
    Table {
        name: "messages",
        columns: &[
            plain("id"),
            plain("conversation_id"),
            plain("role"),
            plain("model"),
            plain("created_at"),
            // Chat bodies are personal and large — length only, never content.
            len("content"),
            len("citations"),
        ],
    },
    Table {
        name: "calendar_events",
        columns: &[
            plain("id"),
            plain("calendar_id"),
            trunc("summary", 60),
            plain("start"),
            plain("end"),
            plain("all_day"),
            // Personal free text — length only.
            len("description"),
            len("location"),
            // Gmail's flights carry these (v65): which kind of event, and its own two zones.
            plain("event_type"),
            plain("start_zone"),
            plain("end_zone"),
            plain("synced_at"),
        ],
    },
    Table {
        name: "usage_log",
        columns: &[
            plain("id"),
            plain("model"),
            plain("kind"),
            plain("prompt_tokens"),
            plain("completion_tokens"),
            plain("cost_usd"),
            plain("created_at"),
            // The v37 serving columns: which provider answered, how long it took, and why cloud
            // served a request a local route preferred (a failure, or the On battery policy).
            plain("provider"),
            plain("latency_ms"),
            plain("fallback_reason"),
            // v60: the mod a row's spend was for (NULL for PM's own calls). A mod id is public (it
            // names a published mod, or a developer's own test folder), not personal text.
            plain("mod_id"),
            // v64: which company answered, the cache and thinking counts, the outcome and the
            // cost note. Counts and fixed slugs only: no vendor text is ever stored in them.
            plain("served_provider"),
            plain("cached_tokens"),
            plain("cache_write_tokens"),
            plain("thinking_tokens"),
            plain("outcome"),
            plain("cost_note"),
        ],
    },
    Table {
        name: "model_pricing",
        columns: &[
            plain("model"),
            trunc("name", 40),
            plain("prompt_price"),
            plain("completion_price"),
            plain("cache_read_price"),
            plain("context_length"),
            plain("intelligence_index"),
            plain("fetched_at"),
        ],
    },
    Table {
        // Connector accounts (Google Drive today). `folder_ids` is the indexing scope (My Drive +
        // opted-in shared drives/folders) shown plainly; `cursor` is the delta-sync state — a JSON
        // map of opaque changes-feed page tokens, shown LENGTH-ONLY (so you can see a cursor is set
        // and advancing without surfacing the tokens). `last_synced_at` + `state` show sync health.
        name: "connector_sources",
        columns: &[
            plain("id"),
            plain("provider"),
            plain("service"),
            trunc("label", 60),
            plain("account_email"),
            plain("mode"),
            plain("folder_ids"),
            len("cursor"),
            plain("last_synced_at"),
            plain("state"),
            plain("created_at"),
        ],
    },
];

/// Every table whose row count the counts dashboard reports: the browsable tables plus the
/// derived indexes (`chunk_vec`/`chunks_fts`, count-only — their rows are binary/index noise)
/// and `settings`. A count is harmless and answers "is the index populated?" at a glance.
const COUNT_TABLES: &[&str] = &[
    "documents",
    "chunks",
    "chunk_vec",
    "chunks_fts",
    "chunk_words",
    "document_texts",
    "entities",
    "entity_aliases",
    "preferences",
    "corrections",
    "filing_answers",
    "own_places",
    "projects",
    "conversations",
    "messages",
    "calendar_events",
    "connector_sources",
    "usage_log",
    "model_pricing",
    "settings",
];

/// `settings` is a key/value grab-bag that also holds personal blobs — the archived
/// `learning_profile`, the `appearance` blob, the frozen legacy `pinboard` board, the cached daily
/// briefing — so
/// its values are REDACTED BY DEFAULT. Only these short, operational, non-personal scalar
/// keys are rendered in full; every other key shows type + length only.
const SETTINGS_VALUE_SAFE: &[&str] = &[
    "embedding_model",
    "embedding_dim",
    "reranking_enabled",
    "help_mode",
    "time_zone",
    "app_lock_enabled",
    "preferences_migrated_at",
    "google_last_sync",
    "chat_auto_switch",
    "background_auto_switch",
];

/// The running vault's index-time + runtime facts for the Dev tab's System panel. The app
/// version and sidecar status are composed on the frontend from their existing commands, so
/// this stays a pure read of the store.
#[derive(Serialize)]
pub struct DevSystemInfo {
    pub migration_version: i64,
    pub embedder_id: String,
    pub embedder_label: String,
    pub vector_dim: usize,
    pub reranking_enabled: bool,
    pub retrieval_stamp: Option<crate::retrieval_config::RetrievalConfig>,
}

#[derive(Serialize)]
pub struct DevTableCount {
    pub table: String,
    pub rows: i64,
}

/// One redacted page of a table: the projected column names and the rendered cell values
/// (already redacted — these strings are exactly what the UI may display).
#[derive(Serialize)]
pub struct DevTablePage {
    pub table: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub total: i64,
    pub limit: u32,
    pub offset: u32,
}

/// How many characters of a matched chunk the "Retrieval explain" panel previews. The preview is
/// the chunk's real body text cut to this many *chars* by [`truncate`] (char-boundary-safe, so it
/// can't panic on the multilingual tier) — a walk-up-convenience truncation, NOT a redaction
/// boundary; the boundary is that no full body and no outward path exist.
const PREVIEW_CHARS: usize = 160;

/// One ranked candidate in a "Retrieval explain" run, with every per-stage score. Mirrors
/// [`crate::retrieval::ExplainCandidate`] but with the chunk body replaced by a truncated preview
/// and the reranker score attached. Every value here is safe to display. `Deserialize` so the
/// in-chat diagnostic (card 7H) can take the panel's own explain payload back as read-only context.
#[derive(Serialize, Deserialize)]
pub struct DevRetrievalRow {
    pub final_rank: usize,
    pub chunk_id: i64,
    pub document_id: i64,
    pub title: String,
    pub heading: Option<String>,
    pub preview: String,
    pub vector_rank: Option<usize>,
    pub vector_distance: Option<f32>,
    pub keyword_rank: Option<usize>,
    pub fused_score: f64,
    /// Whether a `@tag` pin lifted this chunk (#276). The fused score of a pinned chunk is larger
    /// than its two branch ranks alone can account for, because it was fused a second time through
    /// the pinned sub-branches; without this the panel would show an unexplainable number.
    /// `serde(default)` so an explain payload captured before the flag existed still deserialises
    /// when the in-chat diagnostic reads it back.
    #[serde(default)]
    pub pinned: bool,
    /// Whether the search together with the question before this one found it
    /// ([`retrieval::searches_for`]): its ranks and scores are that search's.
    #[serde(default)]
    pub with_before: bool,
    pub decay_factor: f64,
    pub decayed_score: f64,
    pub reranker_score: Option<f32>,
}

/// The result of a "Retrieval explain" run: the ranked rows plus the engine context needed to read
/// them (embedder, whether reranking is on and actually ran, the RRF constant and half-life).
#[derive(Serialize, Deserialize)]
pub struct DevRetrievalExplain {
    pub embedder_id: String,
    pub embedder_label: String,
    pub reranking_enabled: bool,
    pub reranked: bool,
    pub rrf_k: f64,
    pub half_life_days: f64,
    pub k: usize,
    pub rows: Vec<DevRetrievalRow>,
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

/// Render one cell. Numbers/nulls/blobs are formatted structurally; only TEXT is subject to
/// the column's redaction policy.
fn render_value(value: Value, render: Render) -> String {
    match value {
        Value::Null => String::new(),
        Value::Integer(n) => n.to_string(),
        Value::Real(f) => f.to_string(),
        Value::Blob(b) => format!("<blob {} bytes>", b.len()),
        Value::Text(s) => match render {
            Render::Plain => s,
            Render::Trunc(n) => truncate(&s, n),
            Render::Len => format!("<{} chars>", s.chars().count()),
        },
    }
}

// ---- Pure cores (testable with a bare in-memory connection) -------------------------------

fn system_info(conn: &Connection) -> Result<DevSystemInfo> {
    let migration_version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    let embedder = db::selected_embedder(conn)?;
    Ok(DevSystemInfo {
        migration_version,
        embedder_id: embedder.id.to_string(),
        embedder_label: embedder.label.to_string(),
        vector_dim: db::vec0_dim(conn)?,
        reranking_enabled: db::reranking_enabled(conn)?,
        retrieval_stamp: db::get_retrieval_stamp(conn)?,
    })
}

fn table_counts(conn: &Connection) -> Result<Vec<DevTableCount>> {
    let mut out = Vec::with_capacity(COUNT_TABLES.len());
    for &t in COUNT_TABLES {
        // `t` is a compile-time constant from our own list — never user input.
        let rows: i64 = conn.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get(0))?;
        out.push(DevTableCount {
            table: t.to_string(),
            rows,
        });
    }
    Ok(out)
}

/// Browsable table names for the picker (`settings` appended — it browses through the
/// redacting [`settings_page`]).
fn table_names() -> Vec<String> {
    let mut names: Vec<String> = TABLES.iter().map(|t| t.name.to_string()).collect();
    names.push("settings".to_string());
    names
}

fn table_page(conn: &Connection, table: &str, limit: u32, offset: u32) -> Result<DevTablePage> {
    let limit = limit.clamp(1, 200);
    if table == "settings" {
        return settings_page(conn, limit, offset);
    }
    // The allow-list guard: reject anything not declared in TABLES *before* any SQL is built,
    // and only ever interpolate the matched static `spec.name` — never the caller's string.
    let spec = TABLES
        .iter()
        .find(|t| t.name == table)
        .ok_or_else(|| Error::Other(format!("table '{table}' is not inspectable")))?;

    let total: i64 = conn.query_row(&format!("SELECT count(*) FROM {}", spec.name), [], |r| {
        r.get(0)
    })?;
    let col_list = spec
        .columns
        .iter()
        .map(|c| c.name)
        .collect::<Vec<_>>()
        .join(", ");
    // rowid DESC surfaces the newest rows first — the most useful order for debugging.
    let sql = format!(
        "SELECT {col_list} FROM {} ORDER BY rowid DESC LIMIT ?1 OFFSET ?2",
        spec.name
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params![limit, offset], |row| {
            let mut cells = Vec::with_capacity(spec.columns.len());
            for (i, col) in spec.columns.iter().enumerate() {
                let v: Value = row.get(i)?;
                cells.push(render_value(v, col.render));
            }
            Ok(cells)
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;

    Ok(DevTablePage {
        table: spec.name.to_string(),
        columns: spec.columns.iter().map(|c| c.name.to_string()).collect(),
        rows,
        total,
        limit,
        offset,
    })
}

/// `settings` browser: key + value type + length, with the value shown only for the
/// operational safe-list keys and `<redacted>` for everything else (redact-by-default).
fn settings_page(conn: &Connection, limit: u32, offset: u32) -> Result<DevTablePage> {
    let total: i64 = conn.query_row("SELECT count(*) FROM settings", [], |r| r.get(0))?;
    let mut stmt =
        conn.prepare("SELECT key, value FROM settings ORDER BY key LIMIT ?1 OFFSET ?2")?;
    let rows = stmt
        .query_map(params![limit, offset], |row| {
            let key: String = row.get(0)?;
            let value: String = row.get(1)?;
            let vtype = if serde_json::from_str::<serde_json::Value>(&value).is_ok() {
                "json"
            } else {
                "text"
            };
            let length = value.chars().count().to_string();
            let shown = if SETTINGS_VALUE_SAFE.contains(&key.as_str()) {
                truncate(&value, 120)
            } else {
                "<redacted>".to_string()
            };
            Ok(vec![key, vtype.to_string(), length, shown])
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(DevTablePage {
        table: "settings".to_string(),
        columns: vec![
            "key".to_string(),
            "type".to_string(),
            "length".to_string(),
            "value".to_string(),
        ],
        rows,
        total,
        limit,
        offset,
    })
}

/// The chunk breakdown for ONE document (the in-context Documents inspector). Reuses the `chunks`
/// allow-list projection (so `content` stays length-only) and binds `document_id` as a typed
/// parameter; ordered by `ordinal` (natural reading order), capped at 500 chunks.
fn document_chunks(conn: &Connection, document_id: i64) -> Result<DevTablePage> {
    let spec = TABLES
        .iter()
        .find(|t| t.name == "chunks")
        .expect("the chunks table is declared in TABLES");
    let total: i64 = conn.query_row(
        "SELECT count(*) FROM chunks WHERE document_id = ?1",
        params![document_id],
        |r| r.get(0),
    )?;
    let col_list = spec
        .columns
        .iter()
        .map(|c| c.name)
        .collect::<Vec<_>>()
        .join(", ");
    let sql =
        format!("SELECT {col_list} FROM chunks WHERE document_id = ?1 ORDER BY ordinal LIMIT 500");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params![document_id], |row| {
            let mut cells = Vec::with_capacity(spec.columns.len());
            for (i, col) in spec.columns.iter().enumerate() {
                let v: Value = row.get(i)?;
                cells.push(render_value(v, col.render));
            }
            Ok(cells)
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(DevTablePage {
        table: "chunks".to_string(),
        columns: spec.columns.iter().map(|c| c.name.to_string()).collect(),
        rows,
        total,
        limit: 500,
        offset: 0,
    })
}

// ---- Command wrappers (thin: acquire the store, call a pure core) --------------------------

/// One-call snapshot of the running vault's index-time + runtime facts (System panel).
#[tauri::command]
pub fn dev_system_info(state: State<'_, AppState>) -> Result<DevSystemInfo> {
    let conn = state.conn()?;
    system_info(&conn)
}

/// Row counts for every inspected table (incl. the derived indexes and `settings`).
#[tauri::command]
pub fn dev_table_counts(state: State<'_, AppState>) -> Result<Vec<DevTableCount>> {
    let conn = state.conn()?;
    table_counts(&conn)
}

/// The browsable table names for the Dev tab's table picker.
#[tauri::command]
pub fn dev_table_list() -> Vec<String> {
    table_names()
}

/// A redacted page of one allow-listed table. Rejects any table not in the allow-list.
#[tauri::command]
pub fn dev_table_rows(
    state: State<'_, AppState>,
    table: String,
    limit: u32,
    offset: u32,
) -> Result<DevTablePage> {
    let conn = state.conn()?;
    table_page(&conn, &table, limit, offset)
}

/// The chunk breakdown for one document — the in-context Documents inspector (issue #78, PR 2).
#[tauri::command]
pub fn dev_document_chunks(state: State<'_, AppState>, document_id: i64) -> Result<DevTablePage> {
    let conn = state.conn()?;
    document_chunks(&conn, document_id)
}

/// Step 0 of the travel check (docs: travel-check spec, section 5): what this vault's mirrored
/// Google events say about flights, as counts. Over the last 365 days and the next 365: how many
/// Gmail made, how many carry both zones, how many keep different clocks, how many say "flight", and
/// what each flight rule accepts; and the legs from 30 days back to 30 ahead (rule, zones, times).
/// No title, place, guest or row id leaves the backend. Always registered (a harmless read, and the
/// probe has to run on the installed PM, where the real calendar is); only the Dev UI calls it.
#[tauri::command]
pub fn dev_flight_probe(
    state: State<'_, AppState>,
) -> Result<crate::calendar_flights::FlightProbe> {
    use crate::calendar_flights::{self as flights, PROBE_DAYS};
    let now = chrono::Utc::now();
    let span = chrono::TimeDelta::days(PROBE_DAYS);
    let (rows, live_from, last_sync) = {
        let conn = state.conn()?;
        let rows = flights::rows_starting_between(&conn, now - span, now + span)?;
        let live_from = crate::calendar::live_band(&conn)?.from.unwrap_or(now);
        (rows, live_from, crate::calendar::last_sync(&conn)?)
    };
    Ok(flights::probe(&rows, now, live_from, last_sync))
}

/// The untrusted-file worker's OS-confinement state for the Dev tab's Sandbox panel (issue #286). A
/// plain read of the last spawn's outcome — no store access, no mutation. Always registered (a harmless
/// read); the UI is gated by the runtime `devMode`. Off Windows it reports `Unsupported`.
#[tauri::command]
pub fn dev_sidecar_sandbox_report(state: State<'_, AppState>) -> SandboxReport {
    state.sidecar.sandbox_report()
}

/// The worker's answer to the network-block self-test (issue #286): whether the OS refused a direct
/// outbound socket AND out-of-process DNS resolution (the macOS mDNSResponder exfil path, finding #1),
/// each with a human detail. Mirrors the sidecar's `net_selftest` result. The `dns_*` fields default so
/// an older worker reply (socket-only) still parses.
#[cfg(debug_assertions)]
#[derive(Serialize, Deserialize)]
pub struct NetSelftest {
    pub blocked: bool,
    pub detail: String,
    pub errno: Option<i64>,
    #[serde(default)]
    pub dns_blocked: bool,
    #[serde(default)]
    pub dns_detail: String,
}

/// Dev-only (debug builds): ask the running worker to attempt ONE outbound socket and report whether it
/// was refused — the live proof the confinement denies network (issue #286). Compiled OUT of release
/// (like `dev_apply_change_event`), so the worker never attempts a socket in a shipped build; the UI
/// calls it only behind `isDevBuild`. Requires the engine ready (it spawns the worker to ask it), and
/// never touches the store. The socket targets a reserved TEST-NET address, so an unconfined attempt is
/// egress-safe.
#[cfg(debug_assertions)]
#[tauri::command]
pub async fn dev_sidecar_net_selftest(app: AppHandle) -> Result<NetSelftest> {
    tokio::task::spawn_blocking(move || -> Result<NetSelftest> {
        let state = app.state::<AppState>();
        if !matches!(state.sidecar.status(), SidecarStatus::Ready) {
            return Err(Error::Other(
                "the document engine isn't ready yet — finish setup first".into(),
            ));
        }
        let raw = state.sidecar.net_selftest()?;
        serde_json::from_value(raw)
            .map_err(|e| Error::Other(format!("could not parse net_selftest result: {e}")))
    })
    .await
    .map_err(|e| Error::Other(format!("net self-test task panicked: {e}")))?
}

/// Read-only "Retrieval explain" (issue #81): run `query` through the live hybrid retriever and
/// return each candidate chunk's per-stage scores — vector distance, keyword rank, RRF fused
/// score, recency decay, and the reranker score (when reranking is on). A parallel, instrumented
/// read; the production chat/search path is untouched. Embeds via the sidecar exactly as chat does
/// and never holds the DB lock across a sidecar call (AGENTS rule #4). Strictly read-only — chunk
/// bodies are previewed (truncated), never returned in full; no secret or outward path exists.
#[tauri::command]
pub async fn dev_retrieval_explain(
    app: AppHandle,
    query: String,
    project: Option<String>,
    k: Option<usize>,
    conversation_id: Option<i64>,
) -> Result<DevRetrievalExplain> {
    tokio::task::spawn_blocking(move || -> Result<DevRetrievalExplain> {
        let k = k.unwrap_or(retrieval::DEFAULT_TOP_K);
        run_retrieval_explain(&app, &query, project.as_deref(), k, conversation_id)
    })
    .await
    .map_err(|e| Error::Other(format!("retrieval explain task panicked: {e}")))?
}

/// The gateway's reranker, keeping the scores it gave: [`retrieval::rerank_and_select`] drops all but the
/// best, and the panel shows every one.
struct KeepingScores<'a> {
    reranker: &'a dyn retrieval::Reranker,
    scores: std::cell::RefCell<Vec<f32>>,
}

impl<'a> KeepingScores<'a> {
    fn of(reranker: &'a dyn retrieval::Reranker) -> Self {
        Self {
            reranker,
            scores: std::cell::RefCell::default(),
        }
    }
}

impl retrieval::Reranker for KeepingScores<'_> {
    fn scores(&self, query: &str, passages: &[&str]) -> Result<Option<Vec<f32>>> {
        let scores = self.reranker.scores(query, passages)?;
        if let Some(scores) = scores.as_ref().filter(|s| s.len() == passages.len()) {
            *self.scores.borrow_mut() = scores.clone();
        }
        Ok(scores)
    }
}

/// What one search of a "Retrieval explain" came to, by chunk id.
struct Judged {
    stages: std::collections::HashMap<i64, retrieval::ExplainCandidate>,
    scores: std::collections::HashMap<i64, f32>,
    picked: std::collections::HashSet<i64>,
}

/// The searches a live turn asking `query` in `conversation_id` would make, with what each leaves out —
/// resolved through the SAME [`crate::commands::replay_window`] the live turn uses, so the
/// panel can never explain a differently-filtered pool than the answer.
pub(crate) fn as_asked_in(
    conn: &rusqlite::Connection,
    conversation_id: i64,
    query: &str,
    pinned: &[crate::tags::PinnedTag],
) -> Result<Vec<retrieval::Search>> {
    use rusqlite::OptionalExtension;
    let session: Option<(Option<i64>, Option<i64>)> = conn
        .query_row(
            "SELECT document_id, summary_covers_up_to_turn_id FROM chat_sessions \
             WHERE conversation_id = ?1",
            rusqlite::params![conversation_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (document_id, summary_cursor) = session.unwrap_or((None, None));
    let window = crate::commands::replay_window(conn, conversation_id, summary_cursor)?;
    // The panel opens with the question that was answered last: what it went on from came before it.
    let mut earlier = window.history.as_slice();
    if let Some(at) = earlier.iter().rposition(|m| m.role == "user") {
        if earlier[at].content.trim() == query.trim() {
            earlier = &earlier[..at];
        }
    }
    Ok(retrieval::searches_for(
        &crate::tags::strip_mentions(query, pinned),
        crate::commands::asked_before(conn, earlier, document_id)?.as_ref(),
        crate::commands::chat_exclusion(document_id, window.floor),
    ))
}

/// Run one "Retrieval explain": embed `query`, fuse + recency-decay the candidates with per-stage
/// scores, and (when reranking is on) re-score them off the DB lock — returning the ranked rows plus
/// the engine context. Blocking (embeds + optionally reranks via the sidecar); callers wrap it in
/// `spawn_blocking`. Shared by the Developer-mode panel and the in-chat panel (card 7H) so both read
/// the exact same instrumented pipeline; `k` is clamped to the retrieval-depth bounds here.
pub(crate) fn run_retrieval_explain(
    app: &AppHandle,
    query: &str,
    project: Option<&str>,
    k: usize,
    // The conversation the panel is opened over, when it is opened from a chat. Retrieval in a live
    // turn skips that chat's own in-window turns (the model already has them verbatim), so a panel
    // that didn't know the conversation explained a strictly wider pool than the answer came from.
    // `None` from a surface with no conversation (the Developer-mode panel's free-text box).
    conversation_id: Option<i64>,
) -> Result<DevRetrievalExplain> {
    let state = app.state::<AppState>();
    let k = k.clamp(db::RETRIEVAL_K_MIN, db::RETRIEVAL_K_MAX);

    // Don't trigger a slow first-run install mid-inspection — require the engine ready.
    if !matches!(state.sidecar.status(), SidecarStatus::Ready) {
        return Err(Error::Other(
            "the document engine isn't ready yet — finish setup first".into(),
        ));
    }

    // Resolve the vault's models + reranking toggle + embedder identity in one short lock, then
    // drop it so neither the embed nor the rerank holds the DB lock across a sidecar call (#4).
    let (gateway, rerank_on, embedder) = {
        let conn = state.conn()?;
        (
            state.gateway(&conn)?,
            db::reranking_enabled(&conn)?,
            db::selected_embedder(&conn)?,
        )
    };

    // The searches the live turn would make: the panel's words may hold an `@mention`, which is resolved
    // the same way, or the explanation would be of a narrower corpus than the answer it is explaining.
    let (searches, pinned) = {
        let conn = state.conn()?;
        let pinned = crate::tags::resolve_mentions(&conn, &crate::tags::parse_mentions(query))?;
        let searches = match conversation_id {
            Some(id) => as_asked_in(&conn, id, query, &pinned)?,
            None => {
                let query = crate::tags::strip_mentions(query, &pinned);
                retrieval::searches_for(&query, None, None)
            }
        };
        (searches, pinned)
    };
    let texts: Vec<String> = searches.iter().map(|s| s.text.clone()).collect();
    let embeddings = gateway.embed_query(&texts)?;
    if embeddings.len() != searches.len() {
        return Err(Error::Other("failed to embed the query".into()));
    }

    // Fused + recency-decayed candidates with per-stage scores, under one short lock.
    let candidates = {
        let conn = state.conn()?;
        searches
            .iter()
            .zip(&embeddings)
            .map(|(search, vector)| retrieval::explain(&conn, search, vector, k, project, &pinned))
            .collect::<Result<Vec<_>>>()?
    };

    // The same reading of connected files an answer does, so the panel judges what the model gets.
    let chunks_of = |found: &Vec<retrieval::ExplainCandidate>| {
        found.iter().map(|c| c.chunk.clone()).collect::<Vec<_>>()
    };
    let pools = candidates.iter().map(chunks_of).collect();
    let read = |id, pages| {
        let app = app.clone();
        async move { crate::commands::live_text_of(&app, id, pages).await }
    };
    let pools = crate::connector_text::read_into(&state, &gateway, &searches, pools, k, read)?;

    // Rerank and select with production's own functions, off the lock, and keep each score on the way:
    // `k` places of each search, shared as an answer shares them.
    let mut found = Vec::new();
    let mut judged = Vec::new();
    let mut reranked = false;
    for ((search, stages), pool) in searches.iter().zip(candidates).zip(pools) {
        let keeping = KeepingScores::of(&gateway);
        let reranker = rerank_on.then_some(&keeping as &dyn retrieval::Reranker);
        let pool = retrieval::one_summary_each(pool);
        let ids: Vec<i64> = pool.iter().map(|c| c.chunk_id).collect();
        found.push(retrieval::rerank_and_select(
            reranker,
            &search.text,
            pool,
            k,
        )?);
        let scores = keeping.scores.into_inner();
        reranked |= !scores.is_empty();
        judged.push(Judged {
            stages: stages.into_iter().map(|c| (c.chunk.chunk_id, c)).collect(),
            scores: ids.into_iter().zip(scores).collect(),
            picked: found
                .last()
                .map(|(chunks, _)| chunks.iter().map(|c| c.chunk_id).collect())
                .unwrap_or_default(),
        });
    }
    // Which search a row shows the scores of: the one whose order put it there, as they are shared.
    let better_last = found.len() > 1 && found[1].1 > found[0].1;
    let (selected, _) = retrieval::select_together(found, k);
    let rows = selected
        .into_iter()
        .enumerate()
        .map(|(final_rank, chunk)| {
            let id = chunk.chunk_id;
            let mut order: Vec<usize> = (0..judged.len()).collect();
            if better_last {
                order.reverse();
            }
            let by = order
                .into_iter()
                .find(|n| judged[*n].picked.contains(&id))
                .unwrap_or(0);
            let reranker_score = judged[by].scores.get(&id).copied();
            // The stages' scores go back onto the chunk by its id; a passage added for its words has none.
            let c = match judged[by].stages.remove(&id) {
                Some(scored) => retrieval::ExplainCandidate { chunk, ..scored },
                None => retrieval::ExplainCandidate::unranked(chunk),
            };
            DevRetrievalRow {
                final_rank,
                chunk_id: id,
                document_id: c.chunk.document_id,
                title: c.chunk.title,
                heading: c.chunk.heading,
                preview: truncate(&c.chunk.content, PREVIEW_CHARS),
                vector_rank: c.vector_rank,
                vector_distance: c.vector_distance,
                keyword_rank: c.keyword_rank,
                fused_score: c.fused_score,
                pinned: c.pinned,
                with_before: by > 0,
                decay_factor: c.decay_factor,
                decayed_score: c.decayed_score,
                reranker_score,
            }
        })
        .collect();

    Ok(DevRetrievalExplain {
        embedder_id: embedder.id.to_string(),
        embedder_label: embedder.label.to_string(),
        reranking_enabled: rerank_on,
        reranked,
        rrf_k: retrieval::RRF_K,
        half_life_days: retrieval::HALF_LIFE_DAYS,
        k,
        rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    // A bare in-memory store with just the two tables the guards need — no vec0/FTS5/migrations
    // required, so the security guards are tested in isolation.
    fn fixture() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE entities (
                 id INTEGER PRIMARY KEY, type TEXT, canonical_name TEXT,
                 confidence REAL, user_confirmed INTEGER, created_at TEXT, updated_at TEXT
             );
             INSERT INTO entities(type,canonical_name,confidence,user_confirmed,created_at,updated_at)
                 VALUES ('project','Personal Manager',1.0,1,'t0','t0');
             CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO settings VALUES ('learning_profile','a distilled personal profile (synthetic)');
             INSERT INTO settings VALUES ('embedding_model','BAAI/bge-small-en-v1.5');",
        )
        .unwrap();
        c
    }

    #[test]
    fn rejects_a_table_not_in_the_allow_list() {
        let c = fixture();
        // A real table that exists in the store but is NOT declared inspectable.
        assert!(table_page(&c, "sqlite_master", 50, 0).is_err());
        assert!(table_page(&c, "secrets", 50, 0).is_err());
    }

    /// A mod's typed keys (`mod_secrets`, Mods spec §1.7) are never browsable, even redacted: the
    /// table is not on the allow-list, so showing it would take a deliberate edit that fails here.
    #[test]
    fn the_inspector_never_reads_a_mods_keys() {
        let c = fixture();
        c.execute_batch(
            "CREATE TABLE mod_secrets (mod_id TEXT, name TEXT, host TEXT, header TEXT, value TEXT);
             INSERT INTO mod_secrets VALUES ('acme.tool', 'k', 'h.example.com', 'X-K', 'sentinel');",
        )
        .unwrap();
        assert!(table_page(&c, "mod_secrets", 50, 0).is_err());
        assert!(TABLES.iter().all(|t| t.name != "mod_secrets"));
    }

    #[test]
    fn an_allowed_table_returns_only_its_projected_columns() {
        let c = fixture();
        let page = table_page(&c, "entities", 50, 0).unwrap();
        assert_eq!(
            page.columns,
            vec![
                "id",
                "type",
                "canonical_name",
                "confidence",
                "user_confirmed",
                "created_at",
                "updated_at"
            ]
        );
        assert_eq!(page.total, 1);
        assert_eq!(page.rows.len(), 1);
        // canonical_name is shown (short, under the truncation limit).
        assert_eq!(page.rows[0][2], "Personal Manager");
    }

    /// A mod's spend row shows which mod it was for (v60 `usage_log.mod_id`), read from the real
    /// store so a column the schema lacks, or one the list forgot, fails here.
    #[test]
    fn the_usage_log_inspector_shows_the_mod_a_row_was_for() {
        let (_dir, conn) = crate::mods::api::test_support::store();
        conn.execute(
            "INSERT INTO usage_log(model, kind, mod_id) VALUES ('m', 'background', 'acme.tool')",
            [],
        )
        .unwrap();
        let page = table_page(&conn, "usage_log", 50, 0).unwrap();
        let col = page
            .columns
            .iter()
            .position(|c| c == "mod_id")
            .expect("mod_id is inspectable");
        assert_eq!(page.rows[0][col], "acme.tool");
    }

    #[test]
    fn settings_redacts_unlisted_keys_and_never_returns_their_value() {
        let c = fixture();
        let page = table_page(&c, "settings", 50, 0).unwrap();
        assert_eq!(page.columns, vec!["key", "type", "length", "value"]);
        let learning = page
            .rows
            .iter()
            .find(|r| r[0] == "learning_profile")
            .unwrap();
        // The personal blob's value is never returned — only its shape.
        assert_eq!(learning[3], "<redacted>");
        assert_ne!(learning[2], "0"); // length is still reported
        let embed = page
            .rows
            .iter()
            .find(|r| r[0] == "embedding_model")
            .unwrap();
        // The operational safe-list key is shown in full.
        assert_eq!(embed[3], "BAAI/bge-small-en-v1.5");
    }

    #[test]
    fn truncate_marks_overflow_and_counts_chars() {
        assert_eq!(truncate("hello", 10), "hello");
        assert_eq!(truncate("hello world", 5), "hello…");
    }

    #[test]
    fn truncate_is_char_safe_on_multibyte() {
        // The multilingual embedder tier can produce multi-byte text; the preview cap counts CHARS
        // and must never slice a UTF-8 boundary (a naive byte slice would panic). "日本語テキスト"
        // is 7 chars / 21 bytes; "café" is 4 chars / 5 bytes.
        assert_eq!(truncate("日本語テキスト", 3), "日本語…");
        // A short multi-byte string is returned whole — the cap is a ceiling, not a cut length.
        assert_eq!(truncate("café", 10), "café");
    }

    #[test]
    fn document_chunks_scopes_to_one_document_and_hides_content() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE chunks (
                 id INTEGER PRIMARY KEY, document_id INTEGER, ordinal INTEGER, heading TEXT,
                 kind TEXT, char_count INTEGER, uid TEXT, parent_id INTEGER, content TEXT
             );
             INSERT INTO chunks(document_id,ordinal,heading,kind,char_count,uid,parent_id,content)
                 VALUES (1,0,'Intro','leaf',120,'uid-a',NULL,'the full secret body of chunk one'),
                        (1,1,'Body','leaf',90,'uid-b',NULL,'second chunk body'),
                        (2,0,'Other','leaf',50,'uid-c',NULL,'a different document');",
        )
        .unwrap();
        let page = document_chunks(&c, 1).unwrap();
        // Scoped to document 1 only (document 2's chunk is excluded).
        assert_eq!(page.total, 2);
        assert_eq!(page.rows.len(), 2);
        // `content` is shown as a length, never the body text (the chunks projection's Render::Len).
        let idx = page.columns.iter().position(|c| c == "content").unwrap();
        assert!(page.rows[0][idx].ends_with("chars>"));
        assert!(!page.rows[0][idx].contains("secret body"));
    }
}
