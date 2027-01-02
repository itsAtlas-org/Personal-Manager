// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use rusqlite::Connection;

use crate::error::Result;

/// Schema migrations, applied in order. Each entry bumps `PRAGMA user_version`
/// by one. Migrations are additive — never destructive — so app updates never
/// wipe the store (spec §7). Re-keying index-only rows (e.g. connector row IDs)
/// must ship an old→new mapping so user classifications survive.
const MIGRATIONS: &[&str] = &[
    // v1: conversations, messages, settings.
    r#"
    CREATE TABLE conversations (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        title       TEXT NOT NULL DEFAULT 'New conversation',
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE messages (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role            TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
        content         TEXT NOT NULL,
        model           TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX idx_messages_conversation ON messages(conversation_id, id);

    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    "#,
    // v2: the Archivist store — documents, their chunks, and the search indexes.
    // `chunk_vec` (sqlite-vec) and `chunks_fts` (FTS5) are derived indexes whose
    // rowid mirrors `chunks.id`, so a retrieval hit maps straight back to a chunk
    // and both are clearable with a plain DELETE on rebuild (spec §3). A regular
    // (not external-content) FTS5 table is used precisely so `DELETE FROM` works.
    // The vector dimension is fixed at 384 to match the embedding model
    // (bge-small-en-v1.5); changing the model forces a re-index, so the model
    // identity is pinned in `settings` (embedding_model / embedding_dim).
    r#"
    CREATE TABLE documents (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        source_path  TEXT,
        vault_path   TEXT NOT NULL UNIQUE,
        title        TEXT NOT NULL DEFAULT 'Untitled',
        content_hash TEXT NOT NULL UNIQUE,
        ext          TEXT,
        byte_size    INTEGER,
        created_at   TEXT,
        ingested_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        -- RESERVED (v2): no reader and no writer other than this default. Kept because the
        -- additive-only rule forbids dropping a column, not because anything consumes it. An
        -- ingest that fails now leaves no row at all rather than a row with a status.
        status       TEXT NOT NULL DEFAULT 'ingested'
    );

    CREATE TABLE chunks (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        ordinal     INTEGER NOT NULL,
        heading     TEXT,
        content     TEXT NOT NULL,
        char_count  INTEGER NOT NULL
    );
    CREATE INDEX idx_chunks_document ON chunks(document_id, ordinal);

    CREATE VIRTUAL TABLE chunk_vec USING vec0(embedding float[384]);

    CREATE VIRTUAL TABLE chunks_fts USING fts5(content);

    -- Pin the embedding identity. Changing the model forces a re-index, so we
    -- record it once and the vector column dimension above must match.
    INSERT OR IGNORE INTO settings(key, value) VALUES ('embedding_model', 'BAAI/bge-small-en-v1.5');
    INSERT OR IGNORE INTO settings(key, value) VALUES ('embedding_dim', '384');
    "#,
    // v3: record which source documents an assistant answer cited, as a JSON
    // array, so the "which files did this draw from" provenance survives a
    // reload (spec §8.3). Additive and nullable — older messages stay NULL.
    r#"
    ALTER TABLE messages ADD COLUMN citations TEXT;
    "#,
    // v4: the organisation + learning-capture substrate (spec §8.4, §3, §4.5).
    // Documents gain a project label, tags (JSON array), an importance level, a
    // `reviewed` flag (the sorting-review queue is `reviewed = 0`), and a
    // `last_activity` timestamp that drives retrieval recency decay. The
    // `corrections` table logs every change the user makes to a proposed value —
    // the raw material the Learning-You profile is distilled from. `project` is a
    // free-form label (not a `projects` table): the project *hierarchy* the
    // focus view needs is Step 5, so a dedicated table would be speculative now.
    // All additive — older rows take the column defaults (rule #3).
    r#"
    ALTER TABLE documents ADD COLUMN project       TEXT NOT NULL DEFAULT 'Unsorted';
    ALTER TABLE documents ADD COLUMN tags          TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE documents ADD COLUMN importance    TEXT DEFAULT NULL
        CHECK (importance IN ('high','medium','low') OR importance IS NULL);
    ALTER TABLE documents ADD COLUMN reviewed      INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE documents ADD COLUMN last_activity TEXT;

    CREATE TABLE corrections (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
        field       TEXT NOT NULL CHECK (field IN ('project','tags','importance')),
        before_val  TEXT,
        after_val   TEXT,
        title       TEXT,
        context     TEXT,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_corrections_created ON corrections(created_at);
    "#,
    // v5: the Personal Assistant surfaces (spec §8.5, §4). Projects gain triage
    // metadata so the focus view can show one honest status per project: a manual
    // `deadline` (bridges "Due soon" until the calendar lands in Step 6), a `size`
    // estimate ("quick" → Quick win), a `blocked_by` link (→ Blocked), and a
    // `parent` (→ Part of …). The table is keyed by the free-form project *name*
    // that documents already store, so no `project_id` retrofit is needed; rows are
    // created lazily the first time the user (or an AI proposal) sets an attribute.
    // A document's project with no row here simply has all-null metadata. The
    // `conversations.project` column scopes a chat to one project's documents
    // (retrieval filters on it). All additive — older rows are untouched (rule #3).
    r#"
    CREATE TABLE projects (
        name       TEXT PRIMARY KEY,
        deadline   TEXT,
        size       TEXT CHECK (size IN ('quick','standard','large') OR size IS NULL),
        blocked_by TEXT,
        parent     TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    ALTER TABLE conversations ADD COLUMN project TEXT;
    "#,
    // v6: the read-only Google Calendar mirror (spec §8.6, §4.1). `calendar_events`
    // is a *derived* table — refilled from Google on each sync, cleared on
    // disconnect — so it's never a source of truth (Markdown/keychain remain
    // authoritative) and reconstructable from the API, in the spirit of the FTS/vec
    // indexes. It feeds the focus view's "Due soon" status (an upcoming event whose
    // title names a project), the on-screen agenda, and chat ("you have X at 3pm").
    // Which calendars are synced and the last-sync time are plain `settings` keys
    // (`google_calendar_ids` JSON / `google_last_sync`), so no schema is needed for
    // them. Additive — older stores just have an empty mirror (rule #3).
    r#"
    CREATE TABLE calendar_events (
        id          TEXT PRIMARY KEY,   -- "<calendar_id>:<event_id>" (unique across calendars)
        calendar_id TEXT NOT NULL,
        summary     TEXT NOT NULL DEFAULT '(no title)',
        description TEXT,
        location    TEXT,
        start       TEXT NOT NULL,      -- ISO datetime, or a date for all-day events
        end         TEXT,
        all_day     INTEGER NOT NULL DEFAULT 0,
        html_link   TEXT,
        synced_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_calendar_events_start ON calendar_events(start);
    "#,
    // v7: the Cost Logger (spec §11.2 / §17.1). `usage_log` records token usage per
    // model call (chat vs background), append-only, so spend can be attributed to the
    // model that actually ran — never read as a source of truth. `model_pricing`
    // caches OpenRouter's public price list (fetched ~once a day over plain HTTP, no
    // model call), so spend is a plain usage × pricing join. Both are derived /
    // regenerable and additive — older stores just start with empty tables (rule #3).
    r#"
    CREATE TABLE usage_log (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        model             TEXT NOT NULL,
        kind              TEXT NOT NULL CHECK (kind IN ('chat','background')),
        prompt_tokens     INTEGER,
        completion_tokens INTEGER,
        created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_usage_log_model_created ON usage_log(model, created_at);

    CREATE TABLE model_pricing (
        model            TEXT PRIMARY KEY,
        prompt_price     REAL,
        completion_price REAL,
        fetched_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    "#,
    // v8: cache the model **recommender**'s per-model signals next to the price cache
    // (spec §6). The cost logger's daily refresh already pulls the public catalogue, so
    // we store a few more of its columns on `model_pricing` rather than building a second
    // fetch/scheduler — the recommender then reads from the same cache and still works
    // offline (it recommends from the last-good list and flags staleness). `cache_read_price`
    // is the prompt-cache read rate (effective-cost weighting); `supported_parameters` /
    // `input_modalities` are JSON arrays; `intelligence_index` is the Artificial-Analysis
    // capability signal (NULL for the ~6 in 7 models without it). All additive and nullable
    // — older stores and unbenchmarked models just carry NULLs and the existing usage×pricing
    // cost join is untouched (rule #3).
    r#"
    ALTER TABLE model_pricing ADD COLUMN name                 TEXT;
    ALTER TABLE model_pricing ADD COLUMN context_length       INTEGER;
    ALTER TABLE model_pricing ADD COLUMN cache_read_price     REAL;
    ALTER TABLE model_pricing ADD COLUMN supported_parameters TEXT;
    ALTER TABLE model_pricing ADD COLUMN input_modalities     TEXT;
    ALTER TABLE model_pricing ADD COLUMN intelligence_index   REAL;
    "#,
    // v9: the retrieval-foundation chunk schema (spec §21.4, PR 1). The structure-aware
    // splitter records, per chunk: a STABLE `uid` (deterministic from the document hash +
    // structural position, so a rebuild reproduces identical ids — the retrofit-painful part
    // for a future graph / Stage-5 sync), a `parent_id` linking a leaf to the structural
    // parent that spans its section, source byte offsets (`start_offset`/`end_offset`, for
    // navigable citations), a `kind` ('leaf' | 'parent'), and a free-form `meta` JSON for
    // chunk-level facts not on the document. Parent rows are STRUCTURAL-ONLY: they live in
    // `chunks` but are never inserted into `chunk_vec`/`chunks_fts`, so the "rowid mirrors
    // chunks.id" invariant holds (KNN/FTS only ever see leaf rowids; parent ids are simply
    // gaps). All additive/nullable — older rows take the defaults and keep working until the
    // next Rebuild (prompted by the retrieval-config stamp) repopulates them (rule #3).
    r#"
    ALTER TABLE chunks ADD COLUMN uid          TEXT;
    ALTER TABLE chunks ADD COLUMN parent_id    INTEGER REFERENCES chunks(id) ON DELETE CASCADE;
    ALTER TABLE chunks ADD COLUMN start_offset INTEGER;
    ALTER TABLE chunks ADD COLUMN end_offset   INTEGER;
    ALTER TABLE chunks ADD COLUMN kind         TEXT NOT NULL DEFAULT 'leaf';
    -- RESERVED (v9): written by nothing and read by nothing. Per-chunk provenance ended up in the
    -- dedicated `chat_turn_id`/`chunk_at` columns (v24) instead, which is why this stayed empty.
    ALTER TABLE chunks ADD COLUMN meta         TEXT;
    CREATE INDEX idx_chunks_uid    ON chunks(document_id, uid);
    CREATE INDEX idx_chunks_parent ON chunks(parent_id);
    "#,
    // v10: canonical-entity resolution (Stage 3). Today the *name is the identity* —
    // `documents.project` is free text and `projects` is keyed by that same string — so name
    // variants ("PM", "Personal Manager", "Atlas - PM") are offered as three co-equal projects
    // and keep reappearing. This separates identity from name. `entities` is the stable identity
    // (generic over project/person/thing; only `project` is populated now — the seam for
    // people/things banked cheaply). `entity_aliases` maps every known name string — including
    // each canonical name as a SELF-ALIAS — to exactly one entity, so a review correction becomes
    // a forward-going rule, not a one-off row-patch. `documents.entity_id` is the resolved pointer;
    // `documents.project` is KEPT as a denormalised cache of the entity's canonical name (always
    // written through resolution, never a variant) so existing reads / FTS / the focus-view
    // group-by keep working untouched. `projects` gains a nullable `entity_id` (purely additive —
    // its `name` PK and every consumer stay as-is) to bank the entity seam without a destructive
    // re-key. The encrypted rules file at the data-home root is the portable source of truth; these
    // tables are its queryable mirror (written/reconciled at boot once the vault key is available).
    // One-time backfill: one entity per distinct existing project string, each with a self-alias —
    // NO auto-merge (collapsing variants that are really the same project is the user's call, via
    // the Teach tab). Chunk vectors are untouched: project is ranking metadata, not part of the
    // embedding, so no `ensure_vec_dim` / re-index fires. All additive — older rows resolve cleanly
    // and pre-Step-4 stores just back-fill an 'Unsorted' entity (rule #3).
    r#"
    CREATE TABLE entities (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        type           TEXT NOT NULL CHECK (type IN ('project','person','thing')),
        canonical_name TEXT NOT NULL,
        created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        UNIQUE(type, canonical_name)
    );

    -- An alias resolves to exactly one project entity; the canonical name is itself a row here.
    -- `alias` is globally UNIQUE — correct while only projects exist; becomes per-type when
    -- person/thing land (a deliberate, documented future refinement, not a silent constraint).
    CREATE TABLE entity_aliases (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_id  INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        alias      TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_entity_aliases_entity ON entity_aliases(entity_id);

    ALTER TABLE documents ADD COLUMN entity_id INTEGER REFERENCES entities(id);
    ALTER TABLE projects  ADD COLUMN entity_id INTEGER REFERENCES entities(id);

    -- One-time backfill: one project entity per distinct existing project string (NO auto-merge).
    INSERT INTO entities(type, canonical_name)
        SELECT 'project', project FROM documents GROUP BY project;
    -- 'Unsorted' is the ingest default + safe fallback, so guarantee its entity always exists (even
    -- on a brand-new empty vault) — index-time resolution then always finds it instead of creating
    -- (and de-syncing) one. A no-op when documents already carry an 'Unsorted' string.
    INSERT OR IGNORE INTO entities(type, canonical_name) VALUES ('project', 'Unsorted');
    -- The canonical name is itself stored as an alias row (self-alias), so resolution is uniform.
    INSERT INTO entity_aliases(entity_id, alias)
        SELECT id, canonical_name FROM entities WHERE type = 'project';
    -- Point every document at its entity, resolved by its current canonical project string. Every
    -- distinct project string just became an entity, so no document is left unresolved.
    -- guard:allow — preserving backfill: fills the freshly-added, all-NULL entity_id; overwrites nothing.
    UPDATE documents SET entity_id = (
        SELECT e.id FROM entities e WHERE e.type = 'project' AND e.canonical_name = documents.project
    );
    -- Attach existing triage rows to the same entity (additive; `name` stays the PK). A `projects`
    -- row with no surviving documents simply keeps a NULL entity_id (harmless — the focus view is
    -- driven by `documents`).
    -- guard:allow — preserving backfill (freshly-added entity_id); overwrites nothing.
    UPDATE projects SET entity_id = (
        SELECT e.id FROM entities e WHERE e.type = 'project' AND e.canonical_name = projects.name
    );
    CREATE INDEX idx_documents_entity ON documents(entity_id);
    "#,
    // v11: index-only foundation (Stage 3, §8.1) — the shared substrate for sources we index but
    // don't fully import (cloud connectors, local-folder watch). An index-only document stores a
    // metadata row + an embedding + a POINTER (stable source id, external ref/URL, the source's
    // last-modified + content hash) but NOT the body bytes; the body is fetched live on demand and
    // only a short `stored_summary` stays readable offline. `source_type` discriminates where a
    // document's organisational truth lives — `'vault'` (Markdown front-matter, every document
    // today) vs `'index_only'` (the encrypted index-only manifest at the data-home root, next to
    // `entities.pmrules`). `source_state` is the first-class reachability state: a deleted source
    // goes soft `'source_missing'` (kept findable, body flagged unretrievable — never a hard drop)
    // and an unreachable source (expired OAuth, unmounted drive) goes `'unreachable'`, never
    // masquerading as mass deletion. All columns are additive/nullable with safe defaults, so every
    // existing row reads as a fully-stored vault document with no backfill (rule #3). Index-only
    // rows reuse the NOT-NULL-UNIQUE `vault_path` with a synthetic `'idx://'||source_id` sentinel:
    // it satisfies the constraint for free, carries no `.md`/`.pmenc` extension so the rebuild
    // vault-walk (`is_vault_markdown`) skips it, and the truth dispatch keys on `source_type`, never
    // on parsing it. Vectors are unaffected — index-only leaves share `chunk_vec`, so a model/dim
    // switch re-embeds them on the next Rebuild like any other row.
    r#"
    ALTER TABLE documents ADD COLUMN source_type  TEXT NOT NULL DEFAULT 'vault'
        CHECK (source_type IN ('vault','index_only'));
    ALTER TABLE documents ADD COLUMN source_state TEXT NOT NULL DEFAULT 'ok'
        CHECK (source_state IN ('ok','source_missing','unreachable'));
    ALTER TABLE documents ADD COLUMN source_id           TEXT;
    ALTER TABLE documents ADD COLUMN external_ref        TEXT;
    ALTER TABLE documents ADD COLUMN source_modified_at  TEXT;
    ALTER TABLE documents ADD COLUMN source_content_hash TEXT;
    ALTER TABLE documents ADD COLUMN stored_summary      TEXT;
    -- The stable source id is the manifest key + the rename-survives identity; unique only where
    -- present (vault documents leave it NULL), so a partial unique index is the right constraint.
    CREATE UNIQUE INDEX idx_documents_source_id ON documents(source_id) WHERE source_id IS NOT NULL;
    CREATE INDEX idx_documents_source_type ON documents(source_type);
    "#,
    // v12: entity spine hardening (Stage 3, §8.5). The entity-resolution foundation (v10) left
    // `entities` a flat generic spine with no way to record two facts the audit flagged: how
    // CONFIDENT we are in an entity, and whether the USER has confirmed it. Confirmation was an
    // action with no recorded STATE. Shape the spine now — while the entity row count is small —
    // rather than retrofitting live, encrypted, user-held rows + the rules file later. Two columns,
    // nothing type-specific: per-type attributes (people/places/projects) will live in TYPE TABLES
    // keyed to `entities.id` (Stage 4, the relational-model card), never smeared onto this spine.
    //   * `confidence` is DB-only DERIVED state: today every entity originates from deterministic
    //     exact-match filing, so 1.0 is the honest seed; it re-seeds to the DEFAULT on a mirror
    //     rebuild (the rules file does not carry it) and is the seam for Stage-5 auto-merge scoring.
    //   * `user_confirmed` is PORTABLE user truth: it is mirrored into the encrypted `entities.pmrules`
    //     file (schema 2) so it survives a device copy or an index drop-recreate, like the aliases.
    // Both are additive with safe defaults — existing rows fill as confidence 1.0 / unconfirmed,
    // no backfill loop, every existing query untouched (rule #3). Vectors are unaffected.
    r#"
    ALTER TABLE entities ADD COLUMN confidence     REAL    NOT NULL DEFAULT 1.0
        CHECK (confidence >= 0.0 AND confidence <= 1.0);
    ALTER TABLE entities ADD COLUMN user_confirmed INTEGER NOT NULL DEFAULT 0
        CHECK (user_confirmed IN (0,1));
    "#,
    // v13: the structured preference model (spec §4.5 / §291, Stage 3) — replaces the single
    // free-text "Learning You" blob (`settings.learning_profile`, dumped WHOLE into every
    // chat/proposal/briefing prompt) with TYPED, QUERYABLE preference records. The blob can't be
    // queried by condition, can't be selectively retrieved, and silently loses the rule that
    // applied at the decision point as preferences accumulate — the "blob-in-context" failure mode.
    // A preference is now a row whose fields mirror the card's minimum model: `scope`
    // (global / per-project / per-context), `condition` (when it applies — the predicate text for
    // context scope), `value` (the preference itself), `source` (user-stated vs PM-inferred), and a
    // revisable `confidence`. Retrieval becomes a QUERY (`preferences::relevant_preferences`) that
    // injects only the records whose scope+condition match the current situation, so the applicable
    // rule is guaranteed-surfaced rather than hoped-for.
    //   * `entity_id` reuses the canonical `entities` spine (just hardened in v12) for per-project
    //     scope — a deterministic id match, never a name string — and is NULL for global/context.
    //     ON DELETE CASCADE cleans up a project's preferences if its entity is ever deleted; a
    //     MERGE repoints them first (`entities::merge_entities`) so they follow the survivor.
    //   * `user_confirmed` mirrors the entity convention: a user-stated preference is confirmed;
    //     records distilled once from the legacy blob land `source='inferred'`, unconfirmed, awaiting
    //     the user's vouch in the Teach tab. The ongoing inference loop is deferred (→ Stage 5).
    // DB-resident on purpose (NOT a portable `.pmrules` file): SQLCipher encrypts it at rest, the
    // table is never dropped (additive migrations, rule #3), and it already travels with a
    // shared/portable vault — the rules-file pattern exists to survive entity mirror-rebuilds +
    // id reassignment, which preferences don't face. Vectors are untouched. All additive — an
    // existing store just gains an empty table (rule #3).
    r#"
    CREATE TABLE preferences (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        scope          TEXT NOT NULL CHECK (scope IN ('global','project','context')),
        entity_id      INTEGER REFERENCES entities(id) ON DELETE CASCADE, -- set iff scope='project'
        condition      TEXT,                            -- when it applies (context scope; optional otherwise)
        value          TEXT NOT NULL,                   -- the preference itself
        source         TEXT NOT NULL DEFAULT 'user'  CHECK (source IN ('user','inferred')),
        confidence     REAL NOT NULL DEFAULT 1.0     CHECK (confidence >= 0.0 AND confidence <= 1.0),
        user_confirmed INTEGER NOT NULL DEFAULT 0    CHECK (user_confirmed IN (0,1)),
        created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_preferences_scope  ON preferences(scope);
    CREATE INDEX idx_preferences_entity ON preferences(entity_id);
    "#,
    // v14: the connector source registry (Stage 3, §8.1) — the per-service connection record the
    // index-only foundation (v11) deliberately left to the connector cards. The foundation owns the
    // source-agnostic SEMANTICS (pointer ingest, the change reducer, the encrypted manifest) and keys
    // items by a free-text `documents.source_id`; it intentionally has no table for the *accounts /
    // folders* a connector syncs from. This is that table: one row per connected service account
    // (e.g. a Google Drive account), holding what only the connector knows — the delta `cursor` (the
    // Drive changes page-token / OneDrive delta token), `last_synced_at`, the reachability `state`,
    // and the per-source `mode`. Generic on purpose so the sibling cards reuse it unchanged: 4A Drive
    // (`provider='google', service='drive'`), 4B OneDrive (`provider='microsoft'`), 4C local-folder
    // (`provider='local'`), and later Calendar/Gmail service rows under the same Google provider.
    //   * `id` is the stable row key a connector namespaces its item ids under — `documents.source_id`
    //     is `'<id>:<fileId>'`, so the foundation's `source_id LIKE '<id>:%'` fan-out flips a whole
    //     account to `unreachable` on an auth failure. For Drive: `'gdrive:<account-email>'`.
    //   * `provider`/`service` are free TEXT (documented, not CHECK-constrained) so a new connector
    //     class — a local folder is not an OAuth "provider" in the same sense — needs no constraint
    //     relaxation later. `mode`/`state` ARE closed enums I control, so they keep a CHECK.
    //   * `mode` defaults `index_only` (the only mode built now; the `import`-into-vault option is a
    //     deferred follow-up that needs no schema change). `folder_ids` is nullable JSON — NULL means
    //     "the whole source" (Drive's whole-My-Drive default); a narrowed selection lands later.
    // OAuth tokens never live here — they stay in the OS keychain, keyed per service+account; this
    // table holds only non-secret connection state. All additive — an existing store just gains an
    // empty table, no backfill (rule #3). Vectors and every existing query are untouched.
    r#"
    CREATE TABLE connector_sources (
        id             TEXT PRIMARY KEY,    -- stable account key, e.g. 'gdrive:<account-email>'
        provider       TEXT NOT NULL,       -- 'google' | 'microsoft' | 'apple' | 'local'
        service        TEXT NOT NULL,       -- 'drive' | 'calendar' | 'gmail' | 'folder'
        label          TEXT NOT NULL,       -- user-facing name (the account email / folder name)
        account_email  TEXT,
        mode           TEXT NOT NULL DEFAULT 'index_only'
                         CHECK (mode IN ('import','index_only')),
        folder_ids     TEXT,                -- JSON array of source-scoped folder ids; NULL = whole source
        cursor         TEXT,                -- opaque delta cursor (Drive changes page-token, etc.)
        last_synced_at TEXT,
        state          TEXT NOT NULL DEFAULT 'ok'
                         CHECK (state IN ('ok','unreachable','error')),
        created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_connector_sources_service ON connector_sources(provider, service);
    "#,
    // v15: record the **actual** USD cost OpenRouter reports per call (its usage-accounting
    // `usage.cost`), so the Usage tab can show real spend — including prompt-cache discounts — rather
    // than only a tokens × cached-price estimate that goes blank when a model isn't in the price
    // cache. Nullable: older rows (and any provider that doesn't report cost) stay NULL and fall back
    // to the estimate. Additive, regenerable, no backfill (rule #3).
    r#"
    ALTER TABLE usage_log ADD COLUMN cost_usd REAL;
    "#,
    // v16: cached 2-D coordinates for the semantic memory map (one row per document for the current
    // layout). Fully regenerable from `chunk_vec` — the layout module drops + rebuilds these on a
    // fingerprint mismatch (embedder/dim/node-cap/doc-set change), and the cache only spares
    // re-reading + averaging every leaf-chunk vector on each Map open. `method` records which reducer
    // produced the coords (`pca` | `tsne`) for display. Additive, no backfill — an existing store
    // just gains an empty table (rule #3); vectors and every existing query are untouched.
    r#"
    CREATE TABLE doc_layout (
        document_id  INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        method       TEXT NOT NULL,            -- 'pca' | 'tsne' (the reducer actually used)
        x            REAL NOT NULL,
        y            REAL NOT NULL,
        PRIMARY KEY (document_id, method)
    );
    "#,
    // v17: add 'archive' as a distinct importance level. Until now `documents.importance` was
    // `high|medium|low|NULL`, where NULL doubled as both "not yet triaged" and "none". 'archive' is
    // a fourth, EXPLICIT level — a document the user deliberately shelved: hidden from the Map,
    // sunk to the bottom of importance-sorted lists, but still fully searchable (incl. exact
    // keyword). It is deliberately SEPARATE from NULL so a brand-new, un-reviewed document (NULL)
    // still appears on the Map; only a deliberate Archive choice hides it.
    //
    // The only change is relaxing the column CHECK to admit 'archive'. SQLite can't ALTER a column
    // CHECK in place, and a full table rebuild would mean recreating `documents` (20+ columns) and
    // its three FK children (chunks, corrections, doc_layout) + every index — high-risk for a
    // one-token change. Instead we use the SQLite-documented `writable_schema` text-patch: it edits
    // the stored CREATE TABLE text only, moves no data, and touches nothing else. We surgically
    // replace the value list, which appears exactly once (in this CHECK) and only on `documents`.
    // The schema cookie is then bumped (see `run`) so this connection reparses the new constraint.
    //
    // GOTCHA (canonical note — the later writable_schema patches reference this one): the patch leaves
    // THIS connection's cached schema stale, and `run()` only reparses once, at the end of the batch.
    // A same-run LATER migration that `ALTER … ADD COLUMN`s a writable_schema-patched table then fails
    // with a baffling `near "…": syntax error` (a DEFAULT-expression DDL re-parse fault, not a bad
    // ALTER). Fix: emit `PRAGMA writable_schema=RESET;` at the top of that migration first — verified
    // clean on SQLCipher (reloads the schema in-memory, no page-1 write → no HMAC corruption). See
    // AGENTS.md rule 3; v37 does exactly this — a RESET, then ALTER usage_log ADD COLUMN.
    r#"
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''high'',''medium'',''low''', '''high'',''medium'',''low'',''archive''')
     WHERE type = 'table' AND name = 'documents';
    PRAGMA writable_schema = OFF;
    "#,
    // v18: the multi-provider calendar foundation (Stage 3, board cards 6A/6B). The v6 mirror was
    // single-Google-account and flat: events keyed by an overloaded `calendar_id` string (a Google
    // calendar id OR an `ics:<hex>` feed id), with no account model, no calendar registry, no stored
    // iCal UID, and no slot to ever link an event to a PM entity. This card builds the clean
    // three-level relational model — **account → calendar → event** — that Google (now multi-account),
    // Outlook (Microsoft Graph OAuth), and Apple/any iCal subscription all flow into, and that the
    // later unified calendar VIEW (card 6B) renders.
    //
    //   * `connector_sources` (v14) is REUSED as the account/subscription layer (one row per Google
    //     account `gcal:<email>`, Outlook account `outlook:<email>`, or iCal subscription `ical:<hex>`,
    //     all `service='calendar'`) — holding the uniform per-source `last_synced_at` + reachability
    //     `state`. Read-only with a small rolling window uses delete-then-reinsert per calendar, so
    //     `cursor` stays NULL (no delta tokens).
    //   * `calendars` (NEW) is one row per individual calendar within a source — a Google/Outlook
    //     account has many; an iCal subscription is exactly one. `selected` replaces the old
    //     `settings.google_calendar_ids` blob; `color` is the per-source colour the 6B view will use.
    //     `source_id` cascades, so dropping an account drops its calendars (the app also deletes their
    //     mirrored events explicitly — belt-and-braces, independent of the foreign_keys pragma).
    //   * `calendar_events` (the DERIVED mirror) is EXTENDED in place — additive ALTER, never a
    //     destructive rebuild (rule #3): it's reconstructable on the next sync, and `uid` simply
    //     backfills then. `uid` is the iCal UID — the durable identifier that survives edits and
    //     round-trips across Google/Outlook/Apple, the anchor the Stage-4 "Calendar ↔ PM
    //     correspondence" card needs. `entity_id` is that correspondence SLOT: nullable, **written by
    //     nobody this stage**, so the Stage-4 card ships with zero schema change. `calendar_events.
    //     calendar_id` now logically references `calendars.id` (an app-maintained relation, exactly as
    //     the old `remove_feed` already cleaned events by `calendar_id`). All additive — an existing
    //     store gains the `calendars` table + two nullable event columns, no backfill; the next sync
    //     repopulates the mirror under the new account→calendar ids (rule #3). Vectors are untouched.
    r#"
    CREATE TABLE calendars (
        id          TEXT PRIMARY KEY,    -- 'gcal:<email>:<calId>' | 'outlook:<email>:<calId>' | 'ical:<hex>'
        source_id   TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        provider    TEXT NOT NULL,       -- 'google' | 'microsoft' | 'apple' | 'other' (denorm for grouping/colour)
        remote_id   TEXT,                -- the provider's own calendar id; NULL for a single-calendar ICS subscription
        name        TEXT NOT NULL DEFAULT '(calendar)',
        color       TEXT,                -- per-source colour the unified view (6B) uses; nullable
        selected    INTEGER NOT NULL DEFAULT 1,  -- sync/show this calendar? (replaces settings.google_calendar_ids)
        is_primary  INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_calendars_source ON calendars(source_id);

    ALTER TABLE calendar_events ADD COLUMN uid       TEXT;                        -- iCal UID: the durable cross-provider anchor (Stage-4 seam)
    ALTER TABLE calendar_events ADD COLUMN entity_id INTEGER REFERENCES entities(id);  -- correspondence slot; WRITTEN BY NOBODY this stage
    CREATE INDEX idx_calendar_events_uid      ON calendar_events(uid);
    CREATE INDEX idx_calendar_events_entity   ON calendar_events(entity_id);
    CREATE INDEX idx_calendar_events_calendar ON calendar_events(calendar_id);
    "#,
    // v19: shared-drive deduplication across Google accounts (board card 4A follow-up).
    //
    // Shared (Team) drives were indexed PER ACCOUNT — source_id `gdrive:<email>:sd:<driveId>:<fileId>`
    // — so the same Team Drive reachable from two connected accounts was indexed twice. Drive file ids
    // are globally stable, so a shared drive's files now live ACCOUNT-INDEPENDENTLY under
    // `gdrive:sd:<driveId>:<fileId>` and are indexed once: by whichever account syncs the drive first
    // (its "owner"); other accounts with access don't re-index it (the scope UI greys those out).
    //
    // `shared_drive_access` is the access relation — one row per (drive, account) recording who can
    // reach each shared drive, and which one owns its index. `account_id` FKs the registry with
    // ON DELETE CASCADE, so disconnecting an account drops its access rows (the connector then
    // soft-flags any drive no remaining account can reach).
    //
    // Existing per-account shared-drive pointers are RE-KEYED in place to the new namespace, not
    // dropped: rule #3 requires an old→new mapping that preserves every user classification (and the
    // embeddings ride along for free). Where two accounts had indexed the same drive, the second row
    // collides on the source_id unique index and is left at its old id (a "twin"). NOTE: the original
    // claim that "the next sync's reconcile retires the twin" was never true — the reconcile only ever
    // matches the NEW `gdrive:sd:` namespace, so the twin was invisible to it and stranded forever.
    // `drive::resolve_shared_drive_twins` (run at vault open, v3.21.0) is what actually retires an
    // identical twin and surfaces a divergent one. Clearing every Drive account's delta cursor still
    // forces a re-baseline under the new namespace (My Drive re-enumerates as no-op Updates; each
    // shared drive is indexed once, by its owner).
    r#"
    CREATE TABLE shared_drive_access (
        drive_id   TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        is_owner   INTEGER NOT NULL DEFAULT 0,   -- the one account whose sync indexes + reconciles this drive
        -- RESERVED (v19): the "synced by X" UI reads the ACCOUNT's label, not this; nothing has
        -- ever written it. Kept per the additive-only rule.
        name       TEXT,                          -- cached drive display name (unused; see above)
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (drive_id, account_id)
    );
    CREATE INDEX idx_shared_drive_access_drive   ON shared_drive_access(drive_id);
    CREATE INDEX idx_shared_drive_access_account ON shared_drive_access(account_id);

    -- guard:allow — rule-#3 preserving re-key (old→new source_id mapping; no DELETE, no data-column
    -- overwrite). `substr(id, instr(id,':sd:')+4)` keeps `<driveId>:<fileId>` verbatim, so the row —
    -- its classification (project/importance/reviewed/entity_id) AND its embedding — survives intact.
    -- Where two accounts indexed the same drive the second row would collide on the source_id unique
    -- index; OR IGNORE leaves that twin at its old id. `drive::resolve_shared_drive_twins` (vault-open,
    -- v3.21.0) retires an identical twin and surfaces a divergent one — the reconcile never could, as
    -- it matches only the new `gdrive:sd:` namespace. It is a pointer, not file bytes; nothing is lost.
    UPDATE OR IGNORE documents
       SET source_id = 'gdrive:sd:' || substr(source_id, instr(source_id, ':sd:') + 4)
     WHERE source_type = 'index_only' AND source_id LIKE 'gdrive:%:sd:%';

    UPDATE connector_sources SET cursor = NULL WHERE provider = 'google' AND service = 'drive';
    "#,
    // v20: Project Milestones (multi-deadline) — board card 7. Replaces the single
    // `projects.deadline` scalar with a many-to-one milestone model: a project has zero or
    // more dated milestones, each its OWN row with a STABLE id (the anchor a later flag-layer
    // card hangs deadline-derived flags on, so the flag layer never re-keys project→milestone —
    // the destructive change rule #3 forbids).
    //
    // A milestone is either PM-native (a user-set, editable `due_date`) or calendar-linked
    // (`event_uid` set → its date syncs FROM the canonical, read-only `calendar_events` row by
    // iCal UID). Same table; the two provenances are distinguished by whether `event_uid` is
    // present. `due_date` stays nullable so a calendar-linked milestone whose event is gone /
    // unsynced resolves to NULL (excluded from the focus view's "governing milestone", never
    // silently treated as met).
    //
    // FK on `projects(name)` (the identity every focus-view consumer keys on — `documents.project`,
    // `projects.name`), ON DELETE CASCADE so dropping a project cleans up its milestones. The
    // milestone insert path upserts a bare `projects` row first, so the FK holds for a never-triaged
    // (lazy) project.
    //
    // Additive only (rule #3): `projects.deadline` is KEPT (never dropped) as a write-through legacy
    // cache — derivation reads ONLY milestones. The one-time backfill carries each existing manual
    // deadline into a single `label='deadline'` milestone (every such project already has a `projects`
    // row, so the FK is satisfied without creating rows here), so the governing-milestone derivation
    // reproduces today's behaviour with no data loss.
    r#"
    CREATE TABLE project_milestones (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,                 -- STABLE id (flag-layer anchor)
        project_name TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE,
        label        TEXT NOT NULL DEFAULT 'deadline',                  -- e.g. 'pitch', 'internal deadline'
        due_date     TEXT,                                              -- ISO date; NULL when event-linked & event missing
        event_uid    TEXT,                                              -- iCal UID into calendar_events; NULL = PM-native
        state        TEXT CHECK (state IN ('met','unmet') OR state IS NULL),  -- NULL = untracked (treated as unmet)
        sort_order   INTEGER NOT NULL DEFAULT 0,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_project_milestones_project ON project_milestones(project_name, sort_order);
    CREATE INDEX idx_project_milestones_uid     ON project_milestones(event_uid);

    INSERT INTO project_milestones (project_name, label, due_date, sort_order)
        SELECT name, 'deadline', deadline, 0
          FROM projects
         WHERE deadline IS NOT NULL AND trim(deadline) <> '';
    "#,
    // v21: Project active-date + manual priority (Stage-3 focus follow-ups). Two additive
    // columns on `projects` (rule #3 — never drop/rewrite existing data):
    //   * last_touched — bumped when the user engages a project OUTSIDE document ingest
    //     (sends a message in its scoped chat, or edits its milestones). `list_overviews`
    //     takes the project's "active" date as MAX(document activity, last_touched), so
    //     chatting/triaging a project counts as activity (and so feeds the Take-a-look
    //     staleness signal and the Recent-active sort). NULL until first touched.
    //   * importance — a MANUAL priority override (high/medium/low) set in Triage. NULL = Auto
    //     (shows no tag). This replaces the old "highest-importance document" heuristic, which
    //     was misleading: one important document doesn't make the PROJECT important. A real,
    //     structural auto-importance signal (e.g. depended-on by other projects) is deferred.
    // Additive only; no backfill — every project starts on Auto, untouched.
    r#"
    ALTER TABLE projects ADD COLUMN last_touched TEXT;
    ALTER TABLE projects ADD COLUMN importance   TEXT
        CHECK (importance IN ('high','medium','low') OR importance IS NULL);
    "#,
    // v22: Photo / screenshot ingestion (Stage-3 board card #135). Photos are a new ingestion
    // source type that REUSES the document pipeline wholesale: each ingested photo becomes a
    // `documents` row with `source_type='photo'` (so split/embed/FTS/vector/retrieval/Map/citations/
    // rebuild all work unchanged, exactly as 'index_only' is just a discriminator), PLUS one row in
    // this new `photos` satellite table holding the image-specific truth (capture date, GPS, the
    // OCR text, the on-disk hash, and the opt-in vault copy). The chunks attach to the documents row;
    // `photos` links back by `document_id`.
    //
    // Two parts, both additive (rule #3 — no data moved, no column dropped):
    //   * Relax the `documents.source_type` CHECK to admit 'photo'. SQLite can't ALTER a column CHECK
    //     in place, so we reuse v17's `writable_schema` text-patch (it edits the stored CREATE TABLE
    //     text only; `run` then bumps the schema cookie so this connection reparses the new
    //     constraint). The value list `'vault','index_only'` appears exactly once — in this CHECK,
    //     added by v11 — and only on `documents`. (A later same-run ALTER on this patched table needs
    //     `writable_schema=RESET` first — see v17's gotcha note + AGENTS.md rule 3.)
    //   * `photos` (NEW). `file_hash` is the SHA-256 of the image BYTES — the dedupe/identity anchor
    //     that survives a moved/renamed source (UNIQUE, so re-dropping the same image is a no-op).
    //     `source_type` is the capture provenance (screenshot/camera_roll/dragged_file/vault_copy),
    //     a DIFFERENT axis from documents.source_type. `ocr_text` is the indexed content (NULL when
    //     OCR was declined/empty). `visual_description` is RESERVED for Stage-4 image understanding —
    //     always NULL on insert, no writer this stage, so that card ships with zero schema change.
    //     `saved_to_vault`/`vault_path` record the opt-in original copy (NULL path unless copied).
    //     `document_id` cascades, so a rebuild's `DELETE FROM documents` teardown clears photos too
    //     (the photo-specific fields round-trip via the vault frontmatter, so rebuild reconstructs them).
    r#"
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''vault'',''index_only''', '''vault'',''index_only'',''photo''')
     WHERE type = 'table' AND name = 'documents';
    PRAGMA writable_schema = OFF;

    CREATE TABLE photos (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id        INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        source_path        TEXT,
        source_type        TEXT NOT NULL DEFAULT 'dragged_file'
                             CHECK (source_type IN ('screenshot','camera_roll','dragged_file','vault_copy')),
        capture_date       TEXT,
        file_hash          TEXT NOT NULL,
        ocr_text           TEXT,
        visual_description TEXT,
        saved_to_vault     INTEGER NOT NULL DEFAULT 0 CHECK (saved_to_vault IN (0,1)),
        vault_path         TEXT,
        width              INTEGER,
        height             INTEGER,
        lat                REAL,
        lon                REAL,
        created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_photos_document ON photos(document_id);
    CREATE UNIQUE INDEX idx_photos_file_hash ON photos(file_hash);
    "#,
    // v23: Chat ingestion foundation (Stage-3 board card 7A, #140). The substrate that turns PM's own
    // conversations into a first-class ingestion source — modelled like a document so the existing
    // pipeline (chunk → embed → index → hybrid retrieval) treats an indexed chat as "just another
    // document". This card lands ONLY the data-model + write-discipline seam: no indexing (card B), no
    // UI (cards C/E), no retrieval (card C), and no user-visible behaviour change.
    //
    // Two additive parts (rule #3 — no data moved, no column dropped):
    //   * Relax the `documents.source_type` CHECK to admit 'chat'. SQLite can't ALTER a column CHECK in
    //     place, so we reuse the v17/v22 `writable_schema` text-patch (it edits the stored CREATE TABLE
    //     text only; `run` then bumps the schema cookie so this connection reparses the new constraint;
    //     a later same-run ALTER on this patched table needs `writable_schema=RESET` first — see v17's
    //     gotcha note + AGENTS.md rule 3).
    //     The value list `'vault','index_only','photo'` appears exactly once — in this CHECK — and only on
    //     `documents`. A chat session, when card B indexes it, becomes a `documents` row with
    //     `source_type='chat'` backed by a real Markdown vault file, so split/embed/FTS/vector/retrieval/
    //     Map/citations/rebuild/deletion all work unchanged (exactly as 'index_only'/'photo' are just
    //     discriminators). The org fields it needs — project/tags/importance/archive/reviewed/source_state
    //     — therefore live on `documents` (reused, not duplicated), which is what lets card F file chat
    //     through the same `write_document_truth` path documents use and lets the Stage-4 M:N migration
    //     (card ii) carry chat as one shared migration. Nobody writes a 'chat' row THIS card.
    //   * `chat_sessions` (NEW) is the thin satellite holding the chat-specific state a document doesn't
    //     have. Keyed by `conversation_id` (one session per conversation; FK ON DELETE CASCADE so deleting
    //     a chat drops its session row — card G's deletion cascade also purges the documents row + chunks +
    //     vault file). `document_id` is the link to the source row card B creates; it stays NULL until then
    //     (ON DELETE SET NULL so a Rebuild's `DELETE FROM documents` teardown leaves the session row, and
    //     card B re-links on re-index). `scope` records ORIGIN — a chat opened global vs project-scoped —
    //     which is what card F routes on (general → review queue, project → skip), distinct from whichever
    //     project the chat is later FILED under (that's `documents.project`). The two cursors are the heart
    //     of the card: `last_indexed_turn_id` is an INDEX-STATE cursor (the assistant message id of the
    //     last indexed turn-pair) recording how far the index has caught up — NOT a truth cursor; card B
    //     only ever embeds turn-pairs past it, idempotently, so "is the conversation done?" never needs
    //     answering — only "is there content past the cursor?". `summary_covers_up_to_turn_id` records
    //     which turns the rolling summary already accounts for so card C extends it from the new tail
    //     rather than re-reading the whole history. Both cursors are NULL here (nothing indexed/summarised
    //     yet) and advanced by B/C. `vault_path` is the session's `.md` on-disk name, set when 7A first
    //     appends a turn-pair to the vault. All additive — an existing store just gains an empty table,
    //     no backfill (rule #3). Vectors and every existing query are untouched.
    r#"
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''vault'',''index_only'',''photo''', '''vault'',''index_only'',''photo'',''chat''')
     WHERE type = 'table' AND name = 'documents';
    PRAGMA writable_schema = OFF;

    CREATE TABLE chat_sessions (
        conversation_id              INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        document_id                  INTEGER REFERENCES documents(id) ON DELETE SET NULL, -- the source row card B creates; NULL until then
        scope                        TEXT NOT NULL CHECK (scope IN ('general','project')), -- ORIGIN (global vs project-scoped), card F routes on it
        vault_path                   TEXT,        -- the session's .md on-disk name; NULL until the first turn-pair is appended
        last_indexed_turn_id         INTEGER,     -- index-state cursor (assistant msg id of last indexed pair); card B advances. NOT a truth cursor
        summary_covers_up_to_turn_id INTEGER,     -- rolling-summary cursor; card C advances
        last_active_at               TEXT,
        created_at                   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_chat_sessions_document ON chat_sessions(document_id);
    "#,
    // v24: Incremental chat indexing — per-chunk provenance + timestamp (Stage-3 board card 7B, #141).
    // Card A (v23) made a chat a vault-truth file + cursors; card B is the engine that embeds completed
    // turn-pairs into chunks, append-only off `last_indexed_turn_id`. Two locked card-B decisions need a
    // per-CHUNK home that `chunks` doesn't have yet, so this migration adds two additive, nullable columns
    // (rule #3 — nothing moved, nothing dropped; existing rows keep NULL and behave exactly as before):
    //   * `chat_turn_id` — the turn-pair a chat chunk came from (the assistant message's id, card A's turn
    //     identity). With the chat's `documents.vault_path` and `chat_sessions.conversation_id` (reachable
    //     via `documents.id = chat_sessions.document_id`) this is the full source pointer card E needs to
    //     "open the chat to this turn" — stored as navigation metadata ALONGSIDE the vector, never embedded.
    //     NULL for every non-chat chunk.
    //   * `chunk_at` — a per-chunk timestamp (the turn-pair's own time). Chat is indexed append-only, so one
    //     document spans turns authored months apart; per-chunk recency means a months-old chat with one
    //     fresh decision isn't uniformly stale. Retrieval prefers this over the document's `last_activity`
    //     via COALESCE, so a NULL (every document/photo/index-only chunk) transparently falls back to the
    //     existing per-document recency — no behaviour change for anything but chat.
    // Both leave `chunk_vec`/`chunks_fts` (keyed by `chunks.id`) untouched; no Rebuild is forced (boundaries
    // and the SPLITTER_VERSION stamp are unchanged — these are pure metadata columns).
    r#"
    ALTER TABLE chunks ADD COLUMN chat_turn_id INTEGER;
    ALTER TABLE chunks ADD COLUMN chunk_at     TEXT;
    "#,
    // v25: Rolling conversation summary storage (Stage-3 board card 7C, #142). Card A (v23) reserved the
    // `summary_covers_up_to_turn_id` cursor on `chat_sessions` but left nowhere to PUT the summary it
    // bounds; card C is context assembly, which needs the summary text persisted so it survives a relaunch
    // and rides in the cache-stable prompt prefix turn after turn. One additive, nullable column (rule #3 —
    // existing rows keep NULL and assemble exactly as before, i.e. the whole recent window verbatim):
    //   * `summary` — the rolling summary of the conversation arc BEFORE the recency window, append-extended
    //     from the RAW indexed turns one segment at a time (never re-summarised — that would be lossy
    //     compounding). NULL until the conversation first grows past the window+batch threshold. Disposable
    //     by design: the markdown vault keeps every raw turn (card A), so this can be discarded and
    //     regenerated from the index at any time — it is a generation-time cost artifact, never a source of
    //     truth, and is never itself embedded.
    r#"
    ALTER TABLE chat_sessions ADD COLUMN summary TEXT;
    "#,
    // v26: Last-turn prompt size for the context-usage meter (Stage-3 board card 7D, #143). The meter shows
    // how full the SELECTED model's context window is; rather than estimate the prompt size with a local
    // tokenizer or a char heuristic, we persist the EXACT `prompt_tokens` OpenRouter reports for each reply
    // (already captured in `send_message`). One additive, nullable column (rule #3 — existing rows keep NULL):
    //   * `last_prompt_tokens` — the measured prompt-token count of this conversation's most recent turn, the
    //     meter's numerator over `model_pricing.context_length`. Because OpenRouter counted the real assembled
    //     prompt, it already reflects everything that rode along (profile, agenda, rolling summary, recency
    //     window, retrieved grounding). NULL until the first reply lands ⇒ the meter shows "unknown", never a
    //     wrong number. A cost/measurement artifact, not truth.
    r#"
    ALTER TABLE chat_sessions ADD COLUMN last_prompt_tokens INTEGER;
    "#,
    // v27: Title provenance for auto-generated, editable chat titles (Stage-3 board card 7E, #144). A chat's
    // history label starts as the first-message placeholder (card A names it the first 48 chars); once the
    // conversation has a few turns the BACKGROUND model writes a real 5-7 word title ONCE, and the user can
    // edit it. We must (a) generate exactly once, never on every idle tick, and (b) never overwrite a user
    // edit — so we track which of the three a title is. One additive, NOT-NULL-with-default column (existing
    // rows take 'pending', matching the placeholder they already carry):
    //   * `title_state` — 'pending' (still the placeholder; eligible for one background generation) →
    //     'generated' (the background model named it once; locked from regen) | 'custom' (the user renamed it;
    //     locked). The background pass guards its write with `WHERE title_state = 'pending'`, so a concurrent
    //     rename always wins.
    r#"
    ALTER TABLE chat_sessions ADD COLUMN title_state TEXT NOT NULL DEFAULT 'pending'
        CHECK (title_state IN ('pending','generated','custom'));
    "#,
    // v28: chat in the learning loop, preference extraction (Stage 3, board card 7F). An EXPLICIT
    // preference the user states in a chat ("I always want X as Y") becomes a typed preference record,
    // gated through Teach for confirmation like any other — so it needs (a) a new `source` value, and
    // (b) a per-session cursor so extraction, like indexing and summarising, only ever looks at the
    // turns past what it has already read.
    //   * Relax `preferences.source` to admit 'chat' (the chat-stated origin, distinct from the
    //     user-typed 'user' and the PM-'inferred' still deferred to Stage 5). SQLite can't ALTER a
    //     column CHECK in place, so we reuse the v17/v22/v23 `writable_schema` text-patch: it edits the
    //     stored CREATE TABLE text only, moves no data, and touches nothing else. The value list
    //     `'user','inferred'` appears exactly once (this CHECK) and only on `preferences`; the schema
    //     cookie bump in `run` reparses the relaxed constraint on this connection. (A later same-run
    //     ALTER on this patched table needs `writable_schema=RESET` first — see v17's gotcha note.)
    //   * `prefs_covers_up_to_turn_id` — the extraction cursor on `chat_sessions`, mirroring
    //     `summary_covers_up_to_turn_id`. Additive, NULL until the first extraction pass advances it.
    r#"
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''user'',''inferred''', '''user'',''inferred'',''chat''')
     WHERE type = 'table' AND name = 'preferences';
    PRAGMA writable_schema = OFF;
    ALTER TABLE chat_sessions ADD COLUMN prefs_covers_up_to_turn_id INTEGER;
    "#,
    // v29: Drive parent-folder tag + normalized source account (Stage-3 Drive folder text-bias, plus
    // the Part-B source_account follow-up). Three additive, nullable columns on `documents` — no data
    // moved, no CHECK relaxed, so plain `ADD COLUMN` suffices:
    //   * `source_parent_folder_id` / `source_parent_folder_name` — the Drive folder a synced file was
    //     found in, snapshotted at ingest time. The name is fed as PLAIN TEXT into the sorting-review
    //     profile preamble (the same seam that already carries the Learning-You preferences) to BIAS —
    //     never pre-assign — the model's project proposal; the LLM proposal stays the review checkpoint.
    //     Never reaches the chunker/embedder. NULL for every non-Drive source and for rows ingested
    //     before this migration (no backfill — a later Drive refresh re-populates them on re-ingest).
    //   * `source_account` — the owning account promoted out of `source_id`'s inline
    //     `gdrive:<email>:<fileId>` encoding into a first-class, filterable column. Derived at insert
    //     time from `source_id` via `drive::account_of`, so it self-heals on a Rebuild; NULL where the
    //     id carries no account (vault, shared-drive, OneDrive, chat). `source_id` is left byte-for-byte
    //     unchanged — this is a derived convenience column alongside it, not a replacement. Existing
    //     rows stay NULL until a dedicated backfill pass (out of scope here).
    r#"
    ALTER TABLE documents ADD COLUMN source_parent_folder_id TEXT;
    ALTER TABLE documents ADD COLUMN source_parent_folder_name TEXT;
    ALTER TABLE documents ADD COLUMN source_account TEXT;
    "#,
    // v30: spreadsheet ingestion (board card: Spreadsheet Processing). `.xlsx/.csv` become a
    // dedicated ingest path that BYPASSES MarkItDown; a spreadsheet lands as a `documents` row with
    // `source_type='spreadsheet'` (so the existing split/embed/FTS/vector/retrieval/Map/citation/
    // rebuild/deletion machinery works unchanged) PLUS a row in the NEW `spreadsheets` satellite table.
    //
    // Two additive parts (rule #3 — no data moved, no column dropped):
    //   * Relax the `documents.source_type` CHECK to admit 'spreadsheet'. SQLite can't ALTER a column
    //     CHECK in place, so we reuse the v22/v23 `writable_schema` text-patch (it edits the stored
    //     CREATE TABLE text only; `run` then bumps the schema cookie so this connection reparses the new
    //     constraint). The value list `'vault','index_only','photo','chat'` appears exactly once — in
    //     this CHECK — and only on `documents`. (A later same-run ALTER on this patched table needs
    //     `writable_schema=RESET` first — see v17's gotcha note + AGENTS.md rule 3.)
    //   * `spreadsheets` (NEW) is the thin satellite holding the spreadsheet-specific truth a document
    //     doesn't have: `sheet_count`/`total_rows` and `chunked_rows` (rows actually indexed after the
    //     sidecar's per-sheet row cap — `chunked_rows < total_rows` records a truncation). These
    //     round-trip via the vault frontmatter, so a Rebuild's `DELETE FROM documents` teardown (which
    //     cascades this row away) reconstructs it from the `.md` without re-parsing the original file.
    //     `structured_data_summary` is RESERVED for later column-type/aggregate enrichment — always NULL
    //     on insert, no writer this card — exactly mirroring `photos.visual_description`'s current state,
    //     so that future card ships with zero schema change.
    r#"
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''vault'',''index_only'',''photo'',''chat''', '''vault'',''index_only'',''photo'',''chat'',''spreadsheet''')
     WHERE type = 'table' AND name = 'documents';
    PRAGMA writable_schema = OFF;

    CREATE TABLE spreadsheets (
        id                      INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id             INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        sheet_count             INTEGER,
        total_rows              INTEGER,
        chunked_rows            INTEGER,
        structured_data_summary TEXT,
        created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_spreadsheets_document ON spreadsheets(document_id);
    "#,
    // v31: the Project Activity Log (board card: Project Activity Log / heat emit hook). An
    // append-only, name-keyed, EMIT-ONLY engagement record: every meaningful engagement with a project
    // — a message in its scoped chat, a document filed INTO it, a milestone edit — appends one
    // `project_activity` row. NOTHING reads this yet; a future Stage-4 heat scorer maps `kind` → weight
    // at READ time, which is why rows are OBSERVATIONS with NO weight/score column (so the log stays
    // decision-free if scoring later changes).
    //
    // Keyed on `projects(name)` — the identity every project surface already uses (`last_touched`,
    // `project_milestones.project_name`, `conversations.project`, calendar title-matching); `entity_id`
    // is the minority convention (nullable, NULL until a doc resolves it). ON DELETE CASCADE mirrors
    // `project_milestones` (v20) so dropping a project cleans up its log; NO ON UPDATE — `projects.name`
    // is never renamed (rename lives on `entities.canonical_name` + a `documents.project` cache rewrite).
    // The emit helper upserts a bare `projects` row first, so a never-triaged (entity_id NULL) project
    // still logs — every project has a name.
    //
    // Retention is baked in (avoids the `usage_log` unbounded trap): raw rows are kept for a recent
    // window (~30d) then compacted by the rollup job into per-(project,day,kind) counts in
    // `project_activity_daily` (raw rows pruned; the tiny daily rollups kept long-term). `occurred_at` is
    // unix SECONDS (integer, matching the retrieval age convention) so day-bucketing is a plain integer
    // divide (`occurred_at / 86400`, UTC). Additive only (rule #3) — older stores start with two empty
    // tables. `source_ref` is a free-form back-pointer (doc / conversation / milestone id), NOT an FK, so
    // a later-deleted target leaves the historical observation intact.
    r#"
    CREATE TABLE project_activity (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        project     TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE,
        kind        TEXT NOT NULL CHECK (kind IN ('chat','ingest','milestone')),
        occurred_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER)),  -- unix seconds UTC
        source_ref  INTEGER                                                            -- related row id (doc/convo/milestone); NULL = none, NOT an FK
    );
    CREATE INDEX idx_project_activity_project_time ON project_activity(project, occurred_at);

    CREATE TABLE project_activity_daily (
        project TEXT    NOT NULL REFERENCES projects(name) ON DELETE CASCADE,
        day     INTEGER NOT NULL,                                                       -- unix-day = occurred_at / 86400 (UTC)
        kind    TEXT    NOT NULL CHECK (kind IN ('chat','ingest','milestone')),
        count   INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (project, day, kind)
    );
    "#,
    // v32: the structured flag layer (board card 9). Proactive flags become first-class records
    // EVALUATED BEFORE the briefing/chat model writes, then rendered into prose — replacing the
    // free-associating daily briefing with a stable decision layer under it. The generated sentence
    // is volatile; the flag underneath is stable, so identity and resolution attach to the FLAG,
    // never to the rendered text — which is what makes daily regeneration idempotent.
    //
    // ANCHORING — no new migration needed. A flag hangs off a STABLE identity that already exists:
    // `anchor_kind='calendar'` → an iCal `UID` (`calendar_events.uid`, v18); `anchor_kind='milestone'`
    // → a milestone surrogate id (`project_milestones.id`, v20). Deadline-derived flags deliberately
    // anchor on the MILESTONE id, NOT the project (a project has many dated milestones — pitch,
    // presentation, internal — and each spawns its own flags; anchoring on project id and adding
    // milestones later would be a destructive re-key, which rule #3 forbids). Resolution keys on
    // `(anchor_kind, anchor, type)` (UNIQUE), so resolving "pitch prep" never touches
    // "presentation prep" or "happening-today" on the same anchor.
    //
    // No FK on `anchor` — like `project_milestones.event_uid`, it's an app-maintained SOFT link
    // resolved in code, not a DB relation: an anchor may point at a UID not currently in the mirror
    // (the mirror is rebuilt each sync) or a milestone id, and a GC pass (a later PR) prunes flags
    // whose anchored time has passed. Cascade-deleting on a transient calendar row would be wrong.
    //
    // STORAGE SEAM (the done-vs-preference split, kept physically separate from day one so it never
    // needs a re-key): THIS table is the per-instance flag-STATE home — transient, high-confidence,
    // scoped to the anchored instance, GC'd once it passes. Its `state`/`source`/`user_confirmed`/
    // `artifact_ptr` columns ARE that record. A CROSS-instance PREFERENCE ("stop nagging me two hours
    // out; I always prep the night before" — which tunes a flag TYPE's threshold or suppresses the
    // type for this user) is durable and lives in the `preferences` table (v13), NEVER here. The two
    // are never co-mingled.
    //
    // `source` reuses the spine-hardening vocabulary but with this layer's values — WHICH PATH CLOSED
    // the flag: 'detection' (found automatically) | 'assertion' (the user said so). NULL while the
    // flag is still active. On conflict assertion outranks detection (enforced in code, a later PR).
    // `confidence`/`user_confirmed` mirror v12/v13 (assertion → user_confirmed=1). Additive only
    // (rule #3) — nothing reads or writes this table yet; older stores start with one empty table.
    r#"
    CREATE TABLE flags (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        anchor_kind    TEXT NOT NULL CHECK (anchor_kind IN ('calendar','milestone')),  -- identity space of `anchor`
        anchor         TEXT NOT NULL,                                                   -- iCal UID | milestone id (as text)
        type           TEXT NOT NULL CHECK (type IN
                           ('prepare-ahead','deadline-approaching','happening-today','overdue')),
        threshold      TEXT,                                                            -- how far ahead it fires; NULL = type default
        state          TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','resolved')),
        source         TEXT CHECK (source IN ('detection','assertion') OR source IS NULL),  -- which path CLOSED it; NULL while active
        confidence     REAL    NOT NULL DEFAULT 1.0 CHECK (confidence >= 0.0 AND confidence <= 1.0),
        user_confirmed INTEGER NOT NULL DEFAULT 0   CHECK (user_confirmed IN (0,1)),
        artifact_ptr   TEXT,                                                            -- documents.source_id of the satisfying artifact
        artifact_url   TEXT,                                                            -- documents.external_ref (open URL); display-only, moves on rename
        created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        resolved_at    TEXT,
        UNIQUE (anchor_kind, anchor, type)                                             -- resolution keys on (anchor,type); one live flag per key
    );
    CREATE INDEX idx_flags_state  ON flags(state);
    CREATE INDEX idx_flags_anchor ON flags(anchor_kind, anchor);
    "#,
    // v33: per-flag instance timestamp (F-18) — the GC seam the v32 comment reserved. A calendar flag
    // hangs off an iCal UID, which a RECURRING series SHARES across every occurrence, so resolving
    // "prepare-ahead" once left a resolved tombstone that suppressed EVERY future occurrence forever.
    // This records WHICH occurrence a flag is about (its event start); detection ages out a resolved
    // calendar tombstone once it is proposing a STRICTLY LATER occurrence, so the next recurrence
    // re-fires while the just-resolved one stays quiet. Additive + nullable (rule #3); NULL (a milestone
    // flag — its anchor is already per-instance — or a row written before v33) is treated as "keep
    // suppressed", so nothing resolved before this migration is retroactively re-fired.
    r#"
    ALTER TABLE flags ADD COLUMN instance_at TEXT;   -- occurrence this flag is about (event start); NULL = milestone flag or pre-v33
    "#,
    // v34: per-calendar "quiet" flag — show a calendar on the Calendar tab but keep its EVENTS out of
    // everything the assistant surfaces (daily briefing, "due soon" flags/reminders, the chat agenda
    // preamble, the focus view's upcoming list, and the project name-match). Distinct from `selected`,
    // which is a SYNC gate that prunes an unticked calendar's events from the mirror entirely: a quiet
    // calendar still syncs and still renders, it is merely filtered out of `calendar::agenda_query`
    // (the single reader behind every assistant path). Explicit calendar-LINKED milestones are left
    // alone — those are deliberate project deadlines, not the calendar's event stream. Additive +
    // defaulted (rule #3); existing calendars default to not-quiet, so behaviour is unchanged.
    r#"
    ALTER TABLE calendars ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0;
    "#,
    // v35: which rebuild PASS last rebuilt this row's chunks (#371) — the checkpoint that makes an
    // interrupted Rebuild resumable instead of restarting. A pass mints one id (a uuid) and stamps every
    // document as it commits it, so a resume skips what the previous run already finished and the final
    // sweep can tell "this file is gone" from "this file is not done yet".
    //
    // Why a pass id and NOT the obvious keys. `content_hash` is WRONG: a Rebuild's dominant trigger is a
    // splitter/embedder change (`retrieval_rebuild_needed`), where every hash is IDENTICAL and every chunk
    // boundary must move — hashing would skip the whole vault and stamp it clean. A per-document copy of
    // the retrieval config is wrong for the opposite reason: on a manual "my index looks broken" Rebuild
    // nothing has changed, so every document would be skipped and the repair would do nothing. A pass id
    // means exactly "this run already did this document" — the only question resume needs answered.
    //
    // Additive + nullable (rule #3): every existing row reads as NULL = "no pass has claimed this" = stale,
    // so the first Rebuild after this migration does full work, exactly as today. Nothing else reads it.
    r#"
    ALTER TABLE documents ADD COLUMN rebuild_pass TEXT;   -- id of the rebuild pass that last built these chunks; NULL = pre-v35 or never rebuilt
    "#,
    // v36: relax the `usage_log.kind` CHECK. The v7 CHECK admits only 'chat'|'background', but four
    // background jobs write their own kinds by direct INSERT — 'chat_summary'/'chat_compress' (rolling
    // summary + Compress, chat_summary.rs), 'chat_title' (chat_title.rs), 'chat_prefs' (chat_prefs.rs).
    // Every one of those inserts is wrapped in best-effort `let _ = conn.execute(...)`, so SQLite's CHECK
    // silently REJECTED the row and the error was swallowed: that whole class of housekeeping spend never
    // reached `usage_log` and never showed up in the Usage & cost table. This admits the four kinds so the
    // rows land. SQLite can't ALTER a column CHECK in place, so we reuse the v17/v22/v23/v28 `writable_schema`
    // text-patch: it edits the stored CREATE TABLE text only, moves no data, and touches nothing else. The
    // value list `'chat','background'` appears exactly once — in this CHECK — and only on `usage_log`; the
    // schema cookie is then bumped (see `run`) so this connection reparses the relaxed constraint.
    // (This left THIS connection's cached usage_log schema stale — which is why v37 emits
    // `PRAGMA writable_schema=RESET` before ALTER-ing usage_log; see v37's note + AGENTS.md rule 3.)
    r#"
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''chat'',''background''', '''chat'',''background'',''chat_summary'',''chat_compress'',''chat_title'',''chat_prefs''')
     WHERE type = 'table' AND name = 'usage_log';
    PRAGMA writable_schema = OFF;
    "#,
    // v37 (#297 live local provider): tag each usage row with how it was served — provider (local vs
    // cloud), the serving leg's latency, and why cloud served instead of a preferred local endpoint —
    // so the Usage & cost table and the Local AI tab can tell local from cloud spend and show local
    // latency/throughput. These fields populate on EVERY usage row (dense), so they are COLUMNS on
    // usage_log, not a satellite table: a satellite would force a LEFT JOIN on every read for no benefit.
    //
    // The catch, and the reason for the leading `PRAGMA writable_schema=RESET` (AGENTS.md rule 3): v36
    // relaxed usage_log's CHECK via a `writable_schema` text-patch, which leaves THIS connection's
    // cached usage_log schema stale (the `run()` end-of-batch reparse has not happened yet). A plain
    // `ALTER usage_log ADD COLUMN` here would regenerate the table from that stale definition and fail
    // (`near "…": syntax error`, re-parsing usage_log's `created_at DEFAULT (strftime(…,'now'))`).
    // `writable_schema=RESET` reloads the schema in-memory FIRST, so the ALTERs see the current
    // definition and succeed — verified clean on the bundled SQLCipher (no page-1 write ⇒ no HMAC
    // corruption, unlike a mid-run schema-cookie bump) and pinned by the RESET regression test below.
    // The columns are nullable/additive: pre-v37 rows (and any best-effort write that fails) read them
    // as NULL, i.e. "provider unknown", exactly like any other additive column.
    r#"
    PRAGMA writable_schema = RESET;
    ALTER TABLE usage_log ADD COLUMN provider        TEXT;     -- 'local' | 'cloud'
    ALTER TABLE usage_log ADD COLUMN latency_ms      INTEGER;  -- wall-clock of the serving leg, ms
    ALTER TABLE usage_log ADD COLUMN fallback_reason TEXT;     -- why cloud served vs preferred local; NULL = none
    "#,
    // v38 (#480): Google Drive "Shared with me" support + resource-key persistence.
    //
    // "Shared with me" is Drive's THIRD collection — files/folders other users grant you directly —
    // distinct from My Drive and shared (Team) drives. Its items are indexed ACCOUNT-INDEPENDENTLY under
    // `gdrive:swm:<rootId>:<fileId>` (the user-picked root as the container, an exact structural mirror
    // of the shared-drive id `gdrive:sd:<driveId>:<fileId>`; `rootId == fileId` for a file root) and
    // de-duplicated across accounts exactly like shared drives: the first account to sync a picked root
    // OWNS it and reconciles it, others with the same root shared skip (the scope UI greys them out).
    //
    // `shared_with_me_access` is that access relation — one row per (root, account) recording who can
    // reach each shared root and which account owns its index. `account_id` FKs the registry with
    // ON DELETE CASCADE, so disconnecting an account drops its access rows (the connector then
    // soft-flags any root no remaining account can reach). It mirrors `shared_drive_access` (v19) with
    // `root_id` in the container role that `drive_id` plays there.
    //
    // Link-shared items may need their Drive `resourceKey` replayed in the `X-Goog-Drive-Resource-Keys`
    // header. That header is applied at SYNC time from the in-hand file metadata (see
    // `drive::resource_key_header`); persisting the key so an ON-DEMAND live-body re-fetch can replay it
    // for a resource-key-GATED item is a follow-up (direct shares — the common case — need no key). So
    // this migration adds only the access relation, no `documents` column yet.
    r#"
    CREATE TABLE shared_with_me_access (
        root_id    TEXT NOT NULL,   -- the picked shared root's Drive fileId (a folder or a single file)
        account_id TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        is_owner   INTEGER NOT NULL DEFAULT 0,   -- the one account whose sync indexes + reconciles this root
        name       TEXT,                          -- cached root display name (UI convenience)
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (root_id, account_id)
    );
    CREATE INDEX idx_swm_access_root    ON shared_with_me_access(root_id);
    CREATE INDEX idx_swm_access_account ON shared_with_me_access(account_id);
    "#,
    // v39: persist the Review tab's AI proposals as a regenerable cache. Until now a proposal
    // (project / tags / importance / reasoning) lived only in the webview's in-memory map, so on
    // app restart the queue looked entirely un-proposed and `propose_metadata` re-billed the model
    // for every item it had already classified. This table caches each streamed proposal keyed by
    // document; the Review tab hydrates from it on load and only asks the model for genuinely
    // un-proposed documents, and `commit_review` drops the row as a document leaves the queue.
    // Fully derived from the model call — additive, no backfill (rule #3): an existing store just
    // gains an empty table, and any document missing a row simply re-proposes exactly as before.
    // `ON DELETE CASCADE` mirrors `doc_layout` (v16), so deleting a document takes its cache with it.
    r#"
    CREATE TABLE document_proposals (
        document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        project     TEXT NOT NULL,           -- canonical project name the model proposed
        tags        TEXT NOT NULL,           -- JSON array, mirrors the streamed Proposal.tags
        importance  TEXT,                     -- 'high'|'medium'|'low' or NULL (unclear), like documents.importance
        reasoning   TEXT NOT NULL,
        model       TEXT,                     -- served model that produced it (UI/debug only); NULL on the fallback path
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    "#,
    // v40 (calendar event popup): richer per-event detail for the click-to-open event popover. The
    // v6/v18 mirror carried only the fields the agenda/month views paint (title, times, location,
    // link, uid); PM is the calendar aggregator, so the detail popup surfaces everything the providers
    // hold. These additive columns are populated per provider (Google transparency/attendees/organizer/
    // conference/recurrence, Graph showAs/attendees/onlineMeeting, ICS TRANSP/ATTENDEE/ORGANIZER/RRULE)
    // on the next sync — the F-49 event hash folds them in, so existing rows rewrite once. All
    // nullable/defaulted (rule #3): a pre-v40 row reads them as "unknown" like any other additive
    // column. `calendar_events` carries no writable_schema patch, so plain ALTERs suffice (no RESET).
    r#"
    ALTER TABLE calendar_events ADD COLUMN show_as            TEXT;    -- busy|free|tentative|oof|elsewhere
    ALTER TABLE calendar_events ADD COLUMN organizer          TEXT;    -- display name or email
    ALTER TABLE calendar_events ADD COLUMN attendees          TEXT;    -- JSON array of {name,email,response,...}
    ALTER TABLE calendar_events ADD COLUMN conference_url     TEXT;    -- Meet/Teams join link
    ALTER TABLE calendar_events ADD COLUMN recurring          INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE calendar_events ADD COLUMN recurrence_summary TEXT;    -- raw RRULE / human summary
    ALTER TABLE calendar_events ADD COLUMN status             TEXT;    -- confirmed|tentative
    ALTER TABLE calendar_events ADD COLUMN visibility         TEXT;    -- default|public|private|confidential
    ALTER TABLE calendar_events ADD COLUMN created            TEXT;
    ALTER TABLE calendar_events ADD COLUMN updated            TEXT;
    "#,
    // v41 (import AI memory): admit 'imported' as a preferences.source provenance value, so memory
    // pasted from another AI (ChatGPT/Gemini/Claude) and distilled into records is tagged distinctly
    // from user/inferred/chat and gets its own "Imported" chip in Teach. A writable_schema text-patch
    // relaxes the source CHECK (SQLite can't ALTER a column CHECK in place); the v28 relaxation already
    // appended 'chat', so the CURRENT stored list is 'user','inferred','chat'. No table is ALTERed after
    // this patch in the same batch, so no writable_schema=RESET is needed (see the v17 note); the
    // end-of-run schema-cookie bump makes this connection reparse the relaxed CHECK.
    r#"
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''user'',''inferred'',''chat''', '''user'',''inferred'',''chat'',''imported''')
     WHERE type = 'table' AND name = 'preferences';
    PRAGMA writable_schema = OFF;
    "#,
    // v42 (Stage-4 card 8): three additive columns beside the shipped milestones feature — a richer
    // progress `status`, and a generic `source_type`/`external_id` durable anchor for milestones that
    // originate OUTSIDE PM (a tracked spreadsheet row, a Notion DB row), mirroring the `event_uid`
    // UID-anchor pattern the calendar already uses.
    //
    // `status` does NOT replace `state` (met|unmet): `Milestone::is_met` — and therefore
    // `governing()` and every deadline flag — keeps reading `state`, so no shipped derivation moves.
    // The two are kept from ever contradicting each other by writing BOTH in one statement at each
    // setter (`milestones::set_status` / `set_state`), and by the backfill below stamping `done` on
    // rows already marked met. NULL `status` = the user has never set one (a pre-v42 row); the UI
    // renders it from `state` rather than showing a blank.
    //
    // The partial UNIQUE index is the card's "upsert-by-external_id, NEVER delete-and-recreate"
    // invariant made STRUCTURAL rather than merely documented: flags anchor on
    // `project_milestones.id`, so a sync that dropped and re-inserted its rows would mint new ids and
    // silently orphan every flag hanging off them. With the index in place, a delete-and-recreate
    // sync collides on its own second insert instead of corrupting the anchor space. It is partial
    // (`WHERE … IS NOT NULL`) so the many PM-native rows — which carry NULL for both columns — are
    // unconstrained; SQLite treats NULLs in a UNIQUE index as distinct anyway, but stating it keeps
    // the intent legible and the index small.
    r#"
    ALTER TABLE project_milestones ADD COLUMN status      TEXT
        CHECK (status IN ('not_started','in_progress','almost_done','done') OR status IS NULL);
    ALTER TABLE project_milestones ADD COLUMN source_type TEXT;  -- 'sheets' | 'notion' | …; NULL = PM-native
    ALTER TABLE project_milestones ADD COLUMN external_id TEXT;  -- the source's own stable row id

    CREATE UNIQUE INDEX idx_project_milestones_external
        ON project_milestones(source_type, external_id)
     WHERE source_type IS NOT NULL AND external_id IS NOT NULL;

    -- guard:allow — preserving backfill: fills the freshly-added, all-NULL status; overwrites nothing.
    UPDATE project_milestones SET status = 'done' WHERE state = 'met';
    "#,
    // v43 (Stage-4 card 9): stamp each logged correction with the version of the FILING PIPELINE that
    // produced the proposal being corrected (`review::FILING_PIPELINE_VERSION`).
    //
    // Why this column has to exist before it has a reader: per-source filing accuracy is measured by
    // counting corrections against filings, and that number is only meaningful WITHIN one pipeline
    // version. Every improvement to the filing AI silently invalidates the accumulated stats — the
    // proven case is #360, where the filing AI was near-blind on index-only connector documents, so
    // every correction logged before 2026-07-14 understates connector accuracy against a pipeline
    // that no longer exists. Nothing in the data says so, and nothing ever can: the rows are already
    // written and unlabelable. Stamping from here on is the only point at which the history stays
    // interpretable, which is why the column lands ahead of the consumer that will window on it.
    //
    // Deliberately NULLable with no backfill. A pre-v43 row genuinely does not know which pipeline
    // wrote it, and inventing a version for it would assert something false about exactly the rows
    // this column exists to distinguish. NULL reads as "unlabelable — predates the stamp".
    r#"
    ALTER TABLE corrections ADD COLUMN pipeline_version INTEGER;  -- NULL = logged before v43
    CREATE INDEX idx_corrections_pipeline ON corrections(pipeline_version, created_at);
    "#,
    // v44 (Stage-4 card 10): capture RETRIEVAL-relevance feedback — the signal a learned reranker
    // would one day train on, and which PM currently records nowhere.
    //
    // `corrections` is the wrong shape for this and always was: it logs FILING corrections (this
    // document belongs to that project), whereas a query-time cross-encoder needs to know whether a
    // CHUNK answered a QUERY. No table holds that today, so the reranker's gate can never open — not
    // for want of a model, but for want of a corpus. Capture has to start early and cheaply so the
    // corpus accrues during beta; nothing here trains anything.
    //
    // `messages.retrieved_chunk_ids` records what actually grounded each answer, because at the
    // moment the user reacts the frontend knows only which message it is — the chunk ids are long
    // gone. NULL = an ungrounded answer (nothing was retrieved), which is distinct from an empty
    // array and must stay distinguishable.
    //
    // `retrieval_feedback` snapshots the query and chunk ids rather than joining back to them, so a
    // row is self-contained training data. It still cascades from `messages`: deleting a
    // conversation must take its feedback with it — PM does not keep a shadow copy of what the user
    // asked after they've deleted the asking. `config_stamp` records the retrieval configuration in
    // force, for the same reason v43 stamps the filing pipeline: signal gathered under one chunking
    // and embedding regime is not comparable with signal gathered under another, and unlabelled
    // history cannot be separated later.
    r#"
    ALTER TABLE messages ADD COLUMN retrieved_chunk_ids TEXT;  -- JSON array; NULL = ungrounded answer

    CREATE TABLE retrieval_feedback (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id   INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        query        TEXT NOT NULL,              -- snapshot of the asking turn
        chunk_ids    TEXT NOT NULL,              -- JSON array: what grounded the answer
        signal       TEXT NOT NULL CHECK (signal IN ('up','down','citation_click')),
        document_id  INTEGER,                    -- citation_click: the source the user opened
        config_stamp TEXT,                       -- retrieval config in force, for windowing
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_retrieval_feedback_message ON retrieval_feedback(message_id);
    CREATE INDEX idx_retrieval_feedback_created ON retrieval_feedback(created_at);
    -- One rating per answer (a later thumb replaces the earlier one); citation clicks are deduped
    -- per document, so re-opening the same source doesn't inflate the corpus with copies.
    CREATE UNIQUE INDEX idx_retrieval_feedback_rating
        ON retrieval_feedback(message_id) WHERE signal IN ('up','down');
    CREATE UNIQUE INDEX idx_retrieval_feedback_click
        ON retrieval_feedback(message_id, document_id) WHERE signal = 'citation_click';
    "#,
    // v45 (Stage-4 card 11): work-vs-personal typing for calendar events.
    //
    // Required by the Work-context score and the person-context flags, neither of which can tell a
    // 3pm standup from a 3pm dentist appointment today. The interim proxy — "any event in progress"
    // — treats those identically, which is precisely the distinction the feature needs.
    //
    // Typing is declared PER CALENDAR, not inferred per event. Someone who connects a work account
    // and a personal one has already made the distinction; asking the model to re-derive it from
    // event titles would be slower, cost tokens, and be wrong in exactly the ambiguous cases that
    // matter. `calendars.kind` sits beside `selected`/`color`/`quiet` — the per-calendar preferences
    // that already exist — and events inherit it at read time.
    //
    // `calendar_events.kind_override` is the escape hatch for the event that doesn't match its
    // calendar (the dentist appointment on the work calendar). Nothing writes it yet; it exists now
    // because adding it later would mean a second calendar migration, and the whole point of this
    // card is to bank the column while a migration is already being written. Resolution is
    // `COALESCE(event.kind_override, calendar.kind)` — the event wins when it disagrees.
    //
    // Both NULL-by-default and NULLABLE: NULL means "not typed", which is honest and distinct from
    // either value. No backfill guesses a kind from a calendar's name.
    r#"
    ALTER TABLE calendars ADD COLUMN kind TEXT
        CHECK (kind IN ('work','personal') OR kind IS NULL);  -- NULL = untyped
    ALTER TABLE calendar_events ADD COLUMN kind_override TEXT
        CHECK (kind_override IN ('work','personal') OR kind_override IS NULL);
    "#,
    // v46 (Stage-4 card 15, #275): the tag registry, and with it many-to-many project membership.
    //
    // Until now a tag had no identity at all. `documents.tags` is a JSON blob, so there was no way
    // to list, count or rename a tag without scanning every document — and nothing consumed tags
    // for retrieval, search or scoring. Projects, meanwhile, were single-valued: `documents.project`
    // is one string, so a document that genuinely belonged to two initiatives had to pick one.
    //
    // Both problems are the same missing table. Bobby's framing is that **every project IS a tag**,
    // so M:N membership falls out of multi-tagging rather than needing its own parallel machinery,
    // and a single `@tag` grammar can later reach projects and labels alike (#276).
    //
    // `kind` keeps the two populations apart where they differ. A `project` tag mirrors a real
    // project and keeps the user's verbatim casing — `projects.name` is a primary key and
    // `entities.canonical_name` is the alias key, so lowercasing here would collide with both. A
    // `group` tag is the free-form label the tag editor already writes, and stays lowercase. Only
    // project-kind rows ever touch the entity/alias space; that separation is what preserved #275's
    // original "tags must not enter the project alias space" constraint.
    //
    // `norm` is the matching key, stored rather than expressed as COLLATE NOCASE. That follows
    // `preferences`, which learned the same lesson: SQLite's `lower()` is ASCII-only with no ICU,
    // so the normalisation has to be visible and applied identically on both sides rather than
    // hidden inside a collation the Rust side can't see.
    //
    // `documents.project` is KEPT and still means the HOME project — the one that owns filing
    // activity, the semantic Map's centroid pull, and the entity link. The join adds the OTHER
    // memberships; it does not replace the home. Nothing about the single-project path changes.
    //
    // The backfill makes the new table a faithful restatement of what the store already says, so
    // every membership-aware query is provably equivalent to its predecessor until a user actually
    // links a document somewhere. `INSERT OR IGNORE` throughout because two documents may carry the
    // same project under different casing (pre-entity vaults can), and the norm index would
    // otherwise abort the whole migration on a store that is merely untidy.
    r#"
    CREATE TABLE tags (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        kind       TEXT NOT NULL CHECK (kind IN ('project','group')),
        name       TEXT NOT NULL,   -- display form; project tags keep the user's casing
        norm       TEXT NOT NULL,   -- lower(trim(name)); the matching key
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    -- Per KIND, not global: a project called "Research" and a label called "research" are
    -- different things and must be able to coexist.
    CREATE UNIQUE INDEX idx_tags_kind_norm ON tags(kind, norm);

    CREATE TABLE document_tags (
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        tag_id      INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (document_id, tag_id)
    );
    CREATE INDEX idx_document_tags_tag ON document_tags(tag_id);

    -- Every project a document is filed under becomes a project tag...
    INSERT OR IGNORE INTO tags (kind, name, norm)
        SELECT 'project', project, lower(trim(project))
        FROM documents
        WHERE trim(COALESCE(project,'')) <> '';
    -- ...as does every project that exists only as a triage row (deadlines, milestones, a
    -- last_touched stamp) with no documents filed under it yet.
    INSERT OR IGNORE INTO tags (kind, name, norm)
        SELECT 'project', name, lower(trim(name))
        FROM projects
        WHERE trim(COALESCE(name,'')) <> '';

    -- ...and every document's home project becomes its first membership.
    INSERT OR IGNORE INTO document_tags (document_id, tag_id)
        SELECT d.id, t.id
        FROM documents d
        JOIN tags t ON t.kind = 'project' AND t.norm = lower(trim(d.project))
        WHERE trim(COALESCE(d.project,'')) <> '';
    "#,
    // v47 (Stage-4 card 16, #276): group tags join the registry, so a tag can finally be SCOPED BY.
    //
    // v46 created `tags` with both kinds and deliberately populated only `project`. Group tags — the
    // free-form labels the tag editor writes — stayed in the `documents.tags` JSON blob, because
    // nothing read them: no retrieval, no search, no filter, no score. Moving a population with no
    // consumer would have been churn.
    //
    // #276 is that consumer. `@tag` widens a chat's retrieval scope, which needs to answer "which
    // documents carry this tag" — a question the blob cannot answer without scanning every row, and
    // one that has to be a JOIN if it is to intersect with the chunk allow-set.
    //
    // `documents.tags` is KEPT as the truth (it is what the vault's `tags:` line round-trips, and
    // what a Rebuild restores from); the join is the queryable index over it, exactly as
    // `document_tags` already is for projects. `ingest::write_document_truth` writes both.
    //
    // `json_each` over a CASE-guarded value rather than a WHERE filter: SQLite expands the
    // table-valued function before the WHERE is applied, so a row holding malformed JSON — a
    // hand-edited store, a partial write — would abort the whole migration rather than be skipped.
    // Substituting an empty array for anything `json_valid` rejects makes the bad row a no-op.
    //
    // `je.type = 'text'` is the other half of that guard: a numeric element in a
    // hand-edited array would otherwise be coerced into a tag literally named `1`. And the display
    // name is TRIMMED — `intern` is find-first, so a legacy blob entry of " urgent" would mint a
    // row keeping the leading space that no later write would ever correct. A migration runs once.
    r#"
    INSERT OR IGNORE INTO tags (kind, name, norm)
        SELECT 'group', trim(je.value), lower(trim(je.value))
        FROM documents d,
             json_each(CASE WHEN json_valid(d.tags) THEN d.tags ELSE '[]' END) je
        WHERE je.type = 'text' AND trim(je.value) <> '';

    INSERT OR IGNORE INTO document_tags (document_id, tag_id)
        SELECT d.id, t.id
        FROM documents d,
             json_each(CASE WHEN json_valid(d.tags) THEN d.tags ELSE '[]' END) je
        JOIN tags t ON t.kind = 'group' AND t.norm = lower(trim(je.value))
        WHERE je.type = 'text' AND trim(je.value) <> '';
    "#,
    // v48 (Stage-4 card 16.iii, #580): a staging area for a whole-library re-tag pass.
    //
    // Deliberately NOT `document_proposals`, which is the Review queue's cache. That table is read
    // through `WHERE d.reviewed = 0` and committed by `commit_review`, which writes project +
    // importance + tags together and logs corrections. Re-tagging touches ALREADY-REVIEWED
    // documents and must change tags ONLY: routed through the review queue it would re-propose
    // filing the user has curated, land blanks in Unsorted, and write corrections the user never
    // made into the learning corpus. A separate table is the isolation.
    //
    // Regenerable and empty in the steady state: rows exist only between proposing a pass and
    // accepting or discarding it. `ON DELETE CASCADE` so a document deleted mid-review takes its
    // pending proposal with it rather than stranding a row pointing at nothing.
    r#"
    CREATE TABLE IF NOT EXISTS tag_proposals (
        document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        tags        TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    "#,
    // v49: make retrieval-feedback rows survive a Rebuild, and label them with the regime they were
    // actually produced under.
    //
    // Both halves of the capture were silently wrong about the one thing the corpus exists to record
    // — WHICH chunk answered WHICH query, under WHICH configuration:
    //
    //   * `chunk_ids` holds `chunks.id`, and a Rebuild deletes and re-creates every chunk row. Those
    //     integers are then reused by unrelated chunks, so a judgement doesn't merely go stale, it
    //     silently comes to name different text. `chunks.uid` is the stable identity (hashed from the
    //     document's content hash and the chunk's structural path), so it is what a training example
    //     must carry. Rebuild-invalidated ids stay in the column beside them — they are still an
    //     honest record of what was retrieved at the time, and dropping them would rewrite history.
    //   * `config_stamp` was resolved when the user CLICKED. A thumb given after a re-embed labelled
    //     the judgement with the new regime although it was formed under the old one, which is the
    //     exact confusion the stamp exists to prevent. It is now banked with the answer.
    //
    // Additive throughout: three nullable columns, no rewrite. Existing rows keep NULL, which reads
    // as "produced before this was recorded" — distinguishable from any real value.
    r#"
    ALTER TABLE messages ADD COLUMN retrieved_chunk_uids  TEXT;  -- JSON array, parallel to retrieved_chunk_ids
    ALTER TABLE messages ADD COLUMN retrieved_config_stamp TEXT; -- retrieval config at ANSWER time
    ALTER TABLE retrieval_feedback ADD COLUMN chunk_uids  TEXT;  -- JSON array: Rebuild-stable identities
    "#,
    // v50: index the review-queue predicate. `documents` carries indexes on entity_id, source_id and
    // source_type but nothing on `reviewed`, so answering `WHERE reviewed = 0` reads the table
    // end-to-end — every page decrypted, each row carrying a ~500-char `stored_summary` — to produce
    // one integer for the sidebar badge, on EVERY view change (App.tsx keys the refresh on `view`).
    // `review::unreviewed_titles` and the review queue itself read the same predicate.
    //
    // ONE column, ASC, no sort keys, and that is deliberate — do not "improve" it. Adding the
    // listing's sort keys (`reviewed, ingested_at DESC, id DESC`), or the partial index on
    // `WHERE reviewed = 0`, does remove `USE TEMP B-TREE FOR ORDER BY` and looks strictly better;
    // both were measured 2x SLOWER on `review_queue` at 50% unreviewed (114 ms vs 55 ms at 20k
    // documents), because the planner then walks the queue in index order with a rowid lookup per
    // row. A fresh import is exactly the 50%-unreviewed case — i.e. when the queue matters most. A
    // bare index on `ingested_at` is worse still: it captures `list_documents`, which reads the WHOLE
    // table, and doubles it. The sort stays a temp b-tree by choice.
    //
    // Single column also makes this COVERING for the badge count: `SEARCH documents USING COVERING
    // INDEX idx_documents_reviewed` — no table access at all.
    //
    // `IF NOT EXISTS` follows v48's `CREATE TABLE IF NOT EXISTS tag_proposals` precedent: the
    // db-ladder teardown tests rewind `user_version` to 9/10 WITHOUT dropping post-v9 schema and then
    // replay every rung. A bare `CREATE INDEX` would abort that replay. (`reviewed` is a pre-v9
    // column neither teardown drops, so the index blocks none of their `ALTER TABLE ... DROP COLUMN`
    // statements — SQLite refuses to drop an indexed column, which is why those teardowns already
    // drop `idx_documents_source_id` / `idx_documents_source_type` first.)
    r#"
    CREATE INDEX IF NOT EXISTS idx_documents_reviewed ON documents(reviewed);
    "#,
    // v51: remember which duplicate pairs the user has decided to keep.
    //
    // The duplicate report was stateless by construction: `scan_duplicates` recomputes everything
    // from `documents`/`chunks`/`chunk_vec` on every invocation and writes nothing back. The only
    // "resolved" state was a component-local Set, cleared at the top of every scan. So a pair the
    // user had looked at and deliberately kept came back on the next scan, and on the one after
    // that — which is exactly the "I think the same duplicate files were flagged again" report,
    // and it had nothing to do with the rebuild that happened in between.
    //
    // Ids are stored lower-first to match `duplicates::ordered`, so a pair is one row whichever way
    // round it is discovered. `documents.id` is `INTEGER PRIMARY KEY AUTOINCREMENT`, so a rowid is
    // never reused and a stale dismissal cannot silently re-attach to a different document; the
    // cascades then clear a dismissal when either side is deleted (foreign keys are ON for every
    // connection). `IF NOT EXISTS` for the same db-ladder teardown reason as v48/v50.
    r#"
    CREATE TABLE IF NOT EXISTS duplicate_dismissals (
      a_document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      b_document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      dismissed_at  TEXT NOT NULL,
      PRIMARY KEY (a_document_id, b_document_id)
    );
    "#,
    // v52: what the SOURCE knows about a document — author, last editor, creation time, size (#701).
    //
    // Four columns rather than reusing the two that look close enough. `created_at` is PM's own
    // ingest-side field (index-only registration sets it to `source_modified_at`, so it is not a
    // creation time at all), and `byte_size` is measured from the file PM ingested — for an
    // index-only pointer there is no such file. Overloading either would make the existing readers
    // mean two things depending on `source_type`, which is exactly the sort of ambiguity the
    // duplicate panel was asked to resolve, not add to.
    //
    // All four are NULLABLE with no default, and NULL is meaningful: **the provider did not say**.
    // The UI renders that as "Unknown" rather than blank or "you" — a decision made up front,
    // because a document's author reading as the person looking at it is worse than no answer. Only
    // Drive, OneDrive and the local folder can populate any of them; vault documents, chats, photos
    // and spreadsheets have no provider to ask, and stay NULL by design.
    //
    // `source_size_bytes` is INTEGER: Drive returns `size` as a decimal STRING (it can exceed 2^53,
    // so the API never sends it as a JSON number) and Graph as a number; both are parsed into i64 at
    // the connector, so the column has one type. A Google-native file (Doc/Sheet/Slide) has no
    // `size` at all — those stay NULL, which is honest: they occupy no Drive quota bytes.
    r#"
    ALTER TABLE documents ADD COLUMN source_author           TEXT;
    ALTER TABLE documents ADD COLUMN source_last_modified_by TEXT;
    ALTER TABLE documents ADD COLUMN source_created_at       TEXT;
    ALTER TABLE documents ADD COLUMN source_size_bytes       INTEGER;
    "#,
    // v53 — when PM last rewrote this row from its source (#708).
    //
    // `ingested_at` is first-sight only and nothing has ever bumped it; `last_activity` is seeded
    // from ingest and then only moved by chats; `connector_sources.last_synced_at` is per ACCOUNT,
    // so it says a Drive was checked, never that this document was. That left no way at all to
    // tell "nobody has edited this file since March" apart from "this connector stopped working in
    // March" — the two look identical in every surface PM has.
    //
    // Written only when a write actually happens: the refresh guard makes an unchanged item update
    // zero rows, so an idle fifteen-minute poll does not touch the page cache. That is deliberate,
    // and it is what the column means — "when PM last had something new to write down", not "when
    // PM last looked". A stable file therefore keeps an old stamp, honestly.
    r#"
    ALTER TABLE documents ADD COLUMN pm_refreshed_at TEXT;
    "#,
    // v54 — every PLACE a document's file lives, one row each (#710).
    //
    // Until now a document WAS its location: `documents.source_id` named exactly one place, so one
    // file reachable through two Drive accounts, or as both a shared-drive item and a shared-with-me
    // item, became two documents with two filings and two rows in every list. #703 fixed one such
    // overlap by refusing to enumerate the file twice, which works only for overlaps PM can see from
    // one account's listing — the general case (two accounts, one owner and one recipient) it cannot.
    //
    // The model Bobby chose over a primary-plus-record one, and his reasoning is the design: if a
    // "primary" vanishes while another location is still live and still being edited, a primary-only
    // model either goes stale or reaps a document the user still has. So: a document survives while
    // ANY of its locations does, and each location is reconciled by its own connector on its own
    // cursor, with its own change pointer.
    //
    // **`documents.source_id` stays, as a permanent identity ANCHOR that is never rewritten.** It has
    // to stay — `vault_path` (`idx://<source_id>`) and `content_hash` are both NOT NULL UNIQUE and
    // derived from it, and rule #3 forbids dropping a column. Making it immutable is what dissolves
    // the promotion problem the card anticipated: nothing reads the anchor to decide whether a body
    // is reachable any more (that is the rollup below), so a dead anchor costs nothing and no
    // document ever has to be re-hashed, re-pathed or re-embedded to hand the crown to a sibling.
    //
    // The anchor's own row is a location like any other — it is in here too, not a special case
    // outside it. `documents`' pointer columns (`source_state`, `external_ref`, `source_modified_at`,
    // `source_content_hash`) are a MIRROR of that anchor location plus the reachability rollup, kept
    // by one writer (`locations::sync_document`) so the two cannot drift; every existing reader of
    // those columns keeps working untouched, which is what makes this landable in one piece.
    //
    // Rows exist only for `source_type = 'index_only'` — a location is a place a CONNECTOR found a
    // file. A chat or a note carries a `source_id` too, but its "location" is a conversation or a
    // widget, and folding those into this table would make its meaning (and its SYNC-SET class)
    // mean two things at once. Promotion to a full local import deletes them, for the same reason.
    //
    // Identity claim (INVARIANTS I-07): "these are two locations of ONE file" is a FOURTH claim,
    // beside `documents.content_hash` (derived Markdown), `photos.file_hash` (original bytes) and
    // `source_content_hash` (whatever the provider reports). It is a claim about PROVENANCE — that
    // two source ids name the same underlying object — and it is never inferred from a hash match
    // alone. This migration makes no such claim: it gives every existing document exactly one
    // location, so the shape lands with behaviour unchanged and the folding arrives separately.
    r#"
    CREATE TABLE document_locations (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id   INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        source_id     TEXT NOT NULL UNIQUE,
        source_state  TEXT NOT NULL DEFAULT 'ok'
                      CHECK (source_state IN ('ok','source_missing','unreachable')),
        external_ref              TEXT,
        source_modified_at        TEXT,
        source_content_hash       TEXT,
        source_parent_folder_id   TEXT,
        source_parent_folder_name TEXT,
        first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_document_locations_document ON document_locations(document_id);

    INSERT INTO document_locations (
        document_id, source_id, source_state, external_ref, source_modified_at,
        source_content_hash, source_parent_folder_id, source_parent_folder_name, first_seen_at)
    SELECT id, source_id, source_state, external_ref, source_modified_at,
           source_content_hash, source_parent_folder_id, source_parent_folder_name, ingested_at
    FROM documents
    WHERE source_type = 'index_only' AND source_id IS NOT NULL;
    "#,
    // v55 — which FILE a location points at, as opposed to where it is (#711).
    //
    // v54 gave a document many locations but nothing that could recognise two of them as the same
    // file. A source id answers "where", and it answers it differently for every route the same
    // Drive file arrives by: `gdrive:<email>:<fileId>` to its owner, `gdrive:swm:<rootId>:<fileId>`
    // to whoever it was shared with, `gdrive:sd:<driveId>:<fileId>` inside a shared drive. Nothing
    // in PM extracted the fileId those three have in common, so three ids meant three documents.
    //
    // This column holds that common part, derived (`locations::provenance_key`) rather than
    // supplied: NULL wherever the provider offers no such key, which is every non-Drive id today.
    // OneDrive is NULL on purpose and not for want of effort — Graph item ids are unique per DRIVE,
    // not per tenant, so keying on a bare itemId would be unsound in the direction that matters: it
    // could merge two genuinely different files.
    //
    // Deliberately NOT unique, and deliberately not backfilled here. Not unique because two rows
    // sharing a key is the whole point — that IS a file in two places. Not backfilled because the
    // derivation has to cope with the legacy `gdrive:<email>:sd:<driveId>:<fileId>` twin shape as
    // well as the three live ones, and writing that as SQL string surgery would be a second,
    // divergent copy of a rule with one correct home. `locations::backfill_keys` fills existing
    // rows at the next vault open, from the same function every new row goes through.
    r#"
    ALTER TABLE document_locations ADD COLUMN provenance_key TEXT;
    CREATE INDEX idx_document_locations_provenance ON document_locations(provenance_key);
    "#,
    // v56: the folder TRAIL above a file, not just the folder it sits in (#736).
    //
    // `source_parent_folder_name` has been one hop since it shipped, which is enough to say "it was
    // in `documentation`" and not enough to say WHICH `documentation` — the question a person
    // actually asks, and the one Drive's own UI answers with `My Drive › Projects › PM ›
    // documentation`. PM had no second hop to give: the only ancestry lookup it owned projected
    // `fields=name`, so the chain dead-ended at the first parent by construction.
    //
    // A JSON array of folder NAMES, root-most first, of the folders ABOVE the file (never the file
    // itself). JSON rather than a delimited string because a folder name may legitimately contain
    // any separator worth choosing — `/`, `\`, `>`, `·` — so every delimiter is lossy on real data,
    // and a breadcrumb that silently splits one folder into two is worse than none.
    //
    // Three values, three meanings, and they are NOT interchangeable: NULL is "PM does not know",
    // `[]` is "it sits at the top of its corpus" (a real answer), and a non-empty array is the trail
    // PM could actually see. The distinction is what keeps the shared-with-me case honest — a walk
    // up from a shared file stops at the share boundary, because the folders above it are not yours
    // to look at, and the visible remainder is the truth rather than a truncation to apologise for.
    //
    // On BOTH tables for the same reason every other source fact is: `document_locations` is where a
    // place's own facts live (one file in two Drive accounts has two different trails, which is
    // exactly what makes a duplicate legible), and `documents` mirrors the anchor's copy so the
    // list query stays a single table read. `locations::sync_document` remains the only writer of
    // the mirror.
    //
    // Not backfilled. A trail costs a request per ancestor folder to discover, so a backfill would
    // mean a burst of Drive traffic at first open on behalf of a column nothing yet reads; instead
    // each item fills its own in as its connector next passes over it, memoised per pass so one
    // folder is fetched once however many files sit under it.
    r#"
    ALTER TABLE document_locations ADD COLUMN source_folder_path TEXT;
    ALTER TABLE documents          ADD COLUMN source_folder_path TEXT;
    "#,
    // v57: what editing a Google event needs to know, read from the same list calls the mirror
    // already makes (#884, C2). All of it in one migration, because each later one costs three
    // replay-test edits.
    //
    // calendar_events, per event: `etag` (Google's version stamp; never sent to the webview),
    // `event_type` (default | birthday | fromGmail | focusTime | outOfOffice | workingLocation, which
    // limit what can change), `organizer_self` (Google `organizer.self`: the organiser is the
    // calendar this copy is on), `locked` (Google refuses changes to its core fields),
    // `guests_can_modify`, `series_id` (the recurring event an occurrence belongs to) with
    // `original_start` (that occurrence's place in the series, its identity once moved), and
    // `color_id` / `event_label_id` (the event's own colour and label). `organizer_self` and
    // `guests_can_modify` default to the restrictive 0, so a row mirrored before v57 edits nothing
    // until the next sync rewrites it (the new fields change its F-49 hash); `locked`'s 0 means "not
    // locked", which opens nothing `organizer_self` hasn't already closed.
    //
    // calendars, per calendar, from `calendarList`: `access_role` (owner | writer |
    // writerWithoutPrivateAccess | reader | freeBusyReader), `time_zone`, `default_reminders` and
    // `conference_types` (JSON), `data_owner` (set only for secondary calendars). `event_labels`
    // (JSON) comes from `calendars.get` in a later layer, so a registry refresh never touches it.
    // Upstream-owned like `name`; none is a user choice.
    r#"
    ALTER TABLE calendar_events ADD COLUMN etag TEXT;
    ALTER TABLE calendar_events ADD COLUMN event_type TEXT;
    ALTER TABLE calendar_events ADD COLUMN organizer_self INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE calendar_events ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE calendar_events ADD COLUMN guests_can_modify INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE calendar_events ADD COLUMN series_id TEXT;
    ALTER TABLE calendar_events ADD COLUMN original_start TEXT;
    ALTER TABLE calendar_events ADD COLUMN color_id TEXT;
    ALTER TABLE calendar_events ADD COLUMN event_label_id TEXT;
    ALTER TABLE calendars ADD COLUMN access_role TEXT;
    ALTER TABLE calendars ADD COLUMN time_zone TEXT;
    ALTER TABLE calendars ADD COLUMN default_reminders TEXT;
    ALTER TABLE calendars ADD COLUMN conference_types TEXT;
    ALTER TABLE calendars ADD COLUMN data_owner TEXT;
    ALTER TABLE calendars ADD COLUMN event_labels TEXT;
    "#,
    // v58: archiving a project (#1018). `archived_at` is when the user archived it; NULL = active.
    // An archived project leaves Focus (into its Archive folder), the briefing, the flag layer and
    // the Chats sidebar, and its files hide from the Documents list unless asked for — all of that
    // read from this one column, so unarchiving (back to NULL) restores every surface exactly as it
    // was. Nothing about the project is deleted or rewritten. A timestamp rather than a flag so a
    // later "archived on …" needs no second migration. Additive, NULL for every existing row.
    r#"
    ALTER TABLE projects ADD COLUMN archived_at TEXT;
    "#,
    // v59: tasks and task stacks (PA-1, #1035). One global to-do list that every surface reads and
    // edits through `tasks.rs`: the project page, the pinboard Task list widget, the calendar's Runway
    // agenda and its overlay, and later the briefing and chat. Every link is optional and independent:
    // a project (by name, SET NULL so a task outlives its project, unlike milestones), a milestone (by
    // its stable id, SET NULL), and a calendar event by iCal UID (a soft link, no FK, because the
    // mirror is refilled by delete-and-reinsert). `deadline_from` says where the deadline comes from:
    // the task's own date, or a linked milestone's or event's date (falling back to its own when the
    // link can't resolve). A stack groups tasks (in sequence / in order / waiting on someone); deleting
    // it leaves its tasks unstacked. `ordinal` is one global order. Every CHECK set has one owner in
    // `tasks.rs` (I-12). Purely additive.
    r#"
    CREATE TABLE task_stacks (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        title      TEXT NOT NULL DEFAULT '',
        kind       TEXT NOT NULL DEFAULT 'sequential' CHECK (kind IN ('sequential','in_order','waiting_on')),
        note       TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE tasks (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        title         TEXT NOT NULL,
        why           TEXT,
        project_name  TEXT REFERENCES projects(name) ON DELETE SET NULL,
        milestone_id  INTEGER REFERENCES project_milestones(id) ON DELETE SET NULL,
        event_uid     TEXT,                    -- soft link (no FK) by iCal UID, like milestones
        do_start      TEXT,                    -- 'YYYY-MM-DD' (local day), the planned window
        do_end        TEXT,
        deadline      TEXT,                    -- 'YYYY-MM-DD'
        deadline_kind TEXT NOT NULL DEFAULT 'hard' CHECK (deadline_kind IN ('hard','soft')),
        deadline_from TEXT NOT NULL DEFAULT 'date' CHECK (deadline_from IN ('date','milestone','event')),
        status        TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
        completed_at  TEXT,
        lane          TEXT NOT NULL DEFAULT 'foreground' CHECK (lane IN ('foreground','background')),
        stack_id      INTEGER REFERENCES task_stacks(id) ON DELETE SET NULL,
        parked        INTEGER NOT NULL DEFAULT 0 CHECK (parked IN (0,1)),
        ordinal       INTEGER NOT NULL DEFAULT 0,
        source        TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','assistant')),
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_tasks_project ON tasks(project_name, ordinal);
    CREATE INDEX idx_tasks_stack   ON tasks(stack_id);
    CREATE INDEX idx_tasks_status  ON tasks(status);
    "#,
    // v60: mods (the Mods spec, §1.12). Every table both Mods PRs need lands here, so PR-2 adds no
    // migration, and only generic ones, because a core table can never be dropped later. Purely
    // additive. The Map's retired `doc_layout` drop and its existing-user marker are v61, the
    // entry after this one, so v60 stays exactly as the builds that already ran it left it.
    //
    // `mods` is the ledger: one row per installed mod, holding everything needed to rebuild the mod at
    // startup without believing the disk (the verified manifest verbatim, every file's sha256 and
    // size, the `.pmmod`'s own sha256), the publisher pin an update must match (§1.1), its state and
    // why, the AI cap and this month's settled spend, the notify day counter, and the manifest's
    // `projectRefs`, copied so a project rename can rewrite them while the mod's files are missing.
    // `consented_at` is NULL only for an auto-installed pilot whose first-open screen hasn't been
    // accepted yet (D17): its frame never starts until it is set. The id CHECK is a coarse superset of
    // the grammar (`ModId::parse` is the gate, I-27), there so no bug can put a path-shaped id in the
    // row the boot sweep turns into a folder name.
    //
    // Everything keyed to a mod cascades from `mods` (§1.3: uninstall is one DELETE), with one
    // deliberate exception: `mod_ledger`, the attribution of tasks and milestones a mod created. It
    // names the mod as plain text and cascades only from its target, so "made by X" outlives the mod
    // and a reinstall can edit its own gifts again; exactly one target per row, at most one row per
    // target. It also keeps who the maker was, because its `mods` row goes at uninstall: the
    // publisher pin (tier, author, source repo), whether it was signed, and its install id
    // (`mods.install_id`, minted by each fresh install and kept by an update or a repair). "Its own"
    // (`mods::policy::made_it`) is the same id and signedness, then, for a signed maker, the same
    // pin, which the signature vouched for, so a reinstall edits its gifts again; for an unsigned
    // one, whose pin is only what its own manifest claimed, the same install id, so a file that
    // copies a removed mod's id and pin starts with no claim on its gifts (§1.1: an unsigned file
    // with the same id is a fresh install).
    // `usage_log.mod_id` is plain text so it outlives the mod too: spend history stays, shown as
    // "removed mod". `mod_doc_data` also cascades from `documents`, so a document delete (or a
    // Rebuild) reaches mod storage while the mod is closed (§1.5).
    //
    // Money is REAL dollars, like `usage_log.cost_usd` and `model_pricing`. A NULL `ai_cap_usd` means
    // the user hasn't set one, and no mod gets a default spend (§1.6). `ai_reservations` holds only
    // in-flight worst-case costs; a call settles by deleting its row and adding the real cost to
    // `mods.ai_spent_usd` in one transaction, so the cap never reads the best-effort `usage_log`.
    //
    // CHECK sets have one owner each (I-12): `mods::store` holds the sets, `mods::ids::Tier` the
    // tiers; a pin test in this file reads them back out of this text. Free-text vocabularies
    // (`state_reason`, `mod_grants.permission`) stay unchecked here, because the dispatch table and
    // the ledger own them in Rust and a CHECK would turn each new value into a schema patch.
    //
    // `writable_schema=RESET` first: `usage_log` is a `writable_schema`-patched table (v36), and an
    // ALTER on it must see the current definition (AGENTS.md rule 3's gotcha; v37 does the same).
    r#"
    PRAGMA writable_schema = RESET;

    CREATE TABLE mods (
        id             TEXT PRIMARY KEY
                       CHECK (length(id) BETWEEN 3 AND 159 AND id NOT GLOB '*[^a-z0-9.-]*'),
        name           TEXT NOT NULL,
        version        TEXT NOT NULL,                 -- the mod's own semver
        tier           TEXT NOT NULL CHECK (tier IN ('first','second','third')),
        author         TEXT NOT NULL,
        source_repo    TEXT NOT NULL,
        source_commit  TEXT NOT NULL,
        signed         INTEGER NOT NULL CHECK (signed IN (0,1)),
        install_id     TEXT NOT NULL                  -- minted by a fresh install, kept by an update
                       CHECK (length(install_id) = 16 AND install_id NOT GLOB '*[^0-9a-f]*'),
        installed_from TEXT NOT NULL CHECK (installed_from IN ('catalogue','file','folder')),
        package_sha256 TEXT CHECK (package_sha256 IS NULL
                                   OR (length(package_sha256) = 64
                                       AND package_sha256 NOT GLOB '*[^0-9a-f]*')),
        manifest       TEXT NOT NULL,                 -- manifest.json as verified, verbatim
        files          TEXT NOT NULL,                 -- JSON [{path, sha256, size}] as verified
        project_refs   TEXT NOT NULL DEFAULT '[]',    -- JSON, the manifest's data.projectRefs
        state          TEXT NOT NULL DEFAULT 'installing'
                       CHECK (state IN ('active','paused','parked','installing')),
        state_reason   TEXT,
        consented_at   TEXT,
        ai_cap_usd     REAL CHECK (ai_cap_usd IS NULL OR ai_cap_usd >= 0),
        ai_month       TEXT,                          -- the month ai_spent_usd belongs to
        ai_spent_usd   REAL NOT NULL DEFAULT 0 CHECK (ai_spent_usd >= 0),
        notify_day     TEXT,                          -- the day notify_count belongs to
        notify_count   INTEGER NOT NULL DEFAULT 0 CHECK (notify_count >= 0),
        installed_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        -- Only a developer's unpacked test folder has no .pmmod to hash.
        CHECK (installed_from = 'folder' OR package_sha256 IS NOT NULL)
    );

    CREATE TABLE mod_grants (
        mod_id     TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
        permission TEXT NOT NULL,                     -- an id from the dispatch table
        decision   TEXT NOT NULL CHECK (decision IN ('granted','denied')),
        decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (mod_id, permission)
    );

    CREATE TABLE mod_kv (
        mod_id     TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
        key        TEXT NOT NULL,
        class      TEXT NOT NULL CHECK (class IN ('content','cache')),
        value      TEXT NOT NULL,
        revision   INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (mod_id, key)
    );

    CREATE TABLE mod_doc_data (
        mod_id      TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        key         TEXT NOT NULL,
        value       TEXT NOT NULL,
        updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (mod_id, document_id, key)
    );
    CREATE INDEX idx_mod_doc_data_document ON mod_doc_data(document_id);

    CREATE TABLE mod_ledger (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        mod_id       TEXT NOT NULL,                   -- plain text: no FK to mods, by design
        mod_name     TEXT NOT NULL,
        tier         TEXT NOT NULL CHECK (tier IN ('first','second','third')),
        author       TEXT NOT NULL,                   -- the maker, as its mods row had it
        source_repo  TEXT NOT NULL,
        signed       INTEGER NOT NULL CHECK (signed IN (0,1)),
        install_id   TEXT NOT NULL
                     CHECK (length(install_id) = 16 AND install_id NOT GLOB '*[^0-9a-f]*'),
        task_id      INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
        milestone_id INTEGER REFERENCES project_milestones(id) ON DELETE CASCADE,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        CHECK ((task_id IS NOT NULL) + (milestone_id IS NOT NULL) = 1)
    );
    CREATE UNIQUE INDEX idx_mod_ledger_task      ON mod_ledger(task_id)      WHERE task_id IS NOT NULL;
    CREATE UNIQUE INDEX idx_mod_ledger_milestone ON mod_ledger(milestone_id) WHERE milestone_id IS NOT NULL;
    CREATE INDEX idx_mod_ledger_mod ON mod_ledger(mod_id);

    CREATE TABLE mod_secrets (
        mod_id     TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,                     -- the manifest's secret slot
        host       TEXT NOT NULL,                     -- the one host it goes to
        header     TEXT NOT NULL,                     -- the one header it goes in
        value      TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (mod_id, name)
    );

    CREATE TABLE mod_overlay (
        mod_id     TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
        id         TEXT NOT NULL,                     -- the mod's own entry id
        date       TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        label      TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (mod_id, id)
    );
    CREATE INDEX idx_mod_overlay_date ON mod_overlay(date);

    CREATE TABLE mcp_clients (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        token_hash   TEXT NOT NULL UNIQUE,            -- the token itself is shown once, never stored
        scopes       TEXT NOT NULL DEFAULT '[]',      -- JSON array of permission ids
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        last_used_at TEXT
    );

    CREATE TABLE ai_reservations (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        mod_id       TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
        reserved_usd REAL NOT NULL CHECK (reserved_usd >= 0),
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_ai_reservations_mod ON ai_reservations(mod_id);

    ALTER TABLE usage_log ADD COLUMN mod_id TEXT;
    "#,
    // v61: the Map leaves core and becomes a mod (Mods PR B2. Mods spec section 5, D1, D11).
    //
    // Two statements. The marker is the existing-user rule (D11): a store that has any document was
    // a Map user (the Map showed every non-archived document, chat included), so it is owed the
    // Document Map mod. A fresh store, or one with no documents, is owed nothing. INSERT OR IGNORE
    // keeps a marker that is already there and writes nothing when there is no document. It never
    // reads doc_layout, so it does not depend on the drop below. Only a restore writes it again (backup::adopt_mods),
    // for a store that already holds the mod's row.
    // mods/autoinstall.rs acts only on it, clears it in the same transaction that installs the mod,
    // and hands the core Map's settings rows over then (the guard allows no DELETE on settings, so
    // those three rows go at runtime, verify-then-delete, not here). The Pinboard's markers are NOT
    // here: its own migration writes them.
    //
    // doc_layout was the core Map's derived cache (SYNC-SET). Nothing reads it once the Map is gone,
    // and nothing refills it: the Document Map keeps its own coordinates in its own storage. The drop
    // is the one exception RETIRED_DERIVED_CACHES allows, at this index only.
    r#"
    INSERT OR IGNORE INTO settings(key, value)
        SELECT 'mods_autoinstall_map', '1'
        WHERE EXISTS (SELECT 1 FROM documents);
    DROP TABLE IF EXISTS doc_layout;
    "#,
    // v62: the Pinboard's existing-user markers (Mods spec section 5, D11, plan decision 13).
    //
    // INSERT OR IGNORE only: no UPDATE, DELETE or DROP, no table, and settings['pinboard'] is never
    // written. mods_autoinstall_pinboard says "this store used the Pinboard": its board has at least one
    // widget, or it has a note: document that is not Chat's (note:chat-* are saved Chat answers). The
    // CASE wrapper is required: json_array_length raises "malformed JSON" on a value that is not JSON,
    // SQLite does not promise AND short-circuits, and a migration error stops the store opening.
    // typeof() keeps a BLOB from being read as JSONB. substr, not LIKE, because LIKE ignores case.
    // pinboard_move_pending says "a non-blank board exists": the copy into the mod's storage is owed.
    // mods/autoinstall.rs acts on the first, the Pinboard's handover on the second, and both clear
    // them in the install's own transaction.
    r#"
    INSERT OR IGNORE INTO settings(key, value)
        SELECT 'mods_autoinstall_pinboard', '1'
        WHERE COALESCE((SELECT CASE WHEN typeof(value) = 'text' AND json_valid(value)
                                    THEN json_array_length(value, '$.widgets') END
                        FROM settings WHERE key = 'pinboard'), 0) > 0
           OR EXISTS (SELECT 1 FROM documents
                      WHERE substr(source_id, 1, 5) = 'note:'
                        AND substr(source_id, 1, 10) <> 'note:chat-');
    INSERT OR IGNORE INTO settings(key, value)
        SELECT 'pinboard_move_pending', '1'
        WHERE EXISTS (SELECT 1 FROM settings
                      WHERE key = 'pinboard' AND trim(COALESCE(value, '')) <> '');
    "#,
    // v63: Contacts. PM's own address book (docs: contacts spec). People are NOT entities (entities are
    // name-keyed and rebuilt with new ids at every session open): a person is identified by people.id
    // within this store and by people.uid across stores. Nothing here references entities or documents.
    // Vocabulary sets (detail kinds, providers, source states, interaction kinds, prompt answers) are
    // owned by Rust consts in people/ (I-12) with no CHECK, so a new kind or provider needs no migration.
    // Purely additive.
    r#"
    CREATE TABLE people (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        uid           TEXT NOT NULL UNIQUE,          -- 32 random lowercase hex, minted once; the cross-store identity
        display_name  TEXT NOT NULL,                 -- what PM shows; composed from the parts unless typed
        given_name    TEXT,
        middle_name   TEXT,
        family_name   TEXT,
        name_prefix   TEXT,                          -- "Dr."
        name_suffix   TEXT,
        birthday      TEXT,                          -- 'YYYY-MM-DD', or '--MM-DD' when the year is unknown
        leap_day      TEXT,                          -- people::LEAP_DAYS, only for a 29 February birthday: 'feb28' |
                                                     -- 'mar1', NULL = not answered (E22; PM only)
        met_where     TEXT NOT NULL DEFAULT '',      -- where you met (PM only)
        met_on        TEXT,                          -- 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD'
        notes         TEXT NOT NULL DEFAULT '',      -- plain text
        starred       INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0,1)),
        sort_key      TEXT NOT NULL DEFAULT '',      -- folded, for the list order
        search_key    TEXT NOT NULL DEFAULT '',      -- folded haystack: names, nicknames, emails, phone digits, companies
        merged_uids   TEXT,                          -- JSON array of the uids folded into this person by merges
        trashed_at    TEXT,                          -- in Trash since; purged after 30 days
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_people_trashed ON people(trashed_at);

    CREATE TABLE person_details (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id   INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL,                   -- people::DETAIL_KINDS
        label       TEXT NOT NULL DEFAULT '',        -- free text: "work", "Instagram", "Discord", "Anniversary"
        value       TEXT NOT NULL,                   -- the address, number, URL or handle, organisation, name, date
        parts       TEXT,                            -- JSON for structured kinds (address, work, school)
        from_date   TEXT,                            -- 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD'
        to_date     TEXT,
        is_current  INTEGER NOT NULL DEFAULT 0 CHECK (is_current IN (0,1)),
        position    INTEGER NOT NULL DEFAULT 0,      -- order within a kind; 0 is the primary
        value_key   TEXT NOT NULL DEFAULT '',        -- folded / normalised, for matching
        src_key     TEXT,                            -- the value_key of the source item this row last agreed with, so an
                                                     -- edited value updates that item in place
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_person_details_person ON person_details(person_id, kind, position);
    CREATE INDEX idx_person_details_key ON person_details(kind, value_key);

    CREATE TABLE contact_labels (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        uid         TEXT NOT NULL UNIQUE,
        name        TEXT NOT NULL,
        name_key    TEXT NOT NULL UNIQUE,            -- folded; Google group names are unique per account
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE person_labels (
        person_id   INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        label_id    INTEGER NOT NULL REFERENCES contact_labels(id) ON DELETE CASCADE,
        PRIMARY KEY (person_id, label_id)
    );

    CREATE TABLE label_sources (                     -- which Google contact group a label is, per account (PR B)
        label_id    INTEGER NOT NULL REFERENCES contact_labels(id) ON DELETE CASCADE,
        provider    TEXT NOT NULL,                   -- people::PROVIDERS
        account     TEXT NOT NULL,                   -- lowercased account email
        external_id TEXT,                            -- contactGroups/<id>; NULL = "keep this label in PM only" for
                                                     -- this account
        etag        TEXT,
        PRIMARY KEY (label_id, provider, account)
    );
    CREATE UNIQUE INDEX idx_label_sources_ext ON label_sources(provider, account, external_id)
        WHERE external_id IS NOT NULL;

    CREATE TABLE person_sources (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id   INTEGER REFERENCES people(id) ON DELETE SET NULL,  -- NULL once the person is purged; only
                                                                       -- tombstones (ids only) survive that
        provider    TEXT NOT NULL,                   -- people::PROVIDERS: 'vcard', 'google'
        account     TEXT NOT NULL DEFAULT '',        -- lowercased account email; '' for a file
        external_id TEXT,                            -- Google resourceName or vCard UID; NULL while a create is pending
                                                     -- or for a file card with no (or a repeated) UID
        etag        TEXT,                            -- Google: the CONTACT source's etag
        snapshot    TEXT,                            -- the source's copy at the last agreement: the merge base; on a
                                                     -- tombstone only {"pm_uids":[...],"source_id":...} (ids)
        conflicts   TEXT,                            -- JSON array of open "same field changed" questions
        state       TEXT NOT NULL DEFAULT 'linked',  -- people::SOURCE_STATES
        dirty_at    TEXT,                            -- PM changed a source-mapped field since the last write
        synced_at   TEXT,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE UNIQUE INDEX idx_person_sources_ext ON person_sources(provider, account, external_id)
        WHERE external_id IS NOT NULL;
    CREATE INDEX idx_person_sources_person ON person_sources(person_id);

    CREATE TABLE interactions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        kind        TEXT NOT NULL,                   -- people::INTERACTION_KINDS: met | call | message | note
        on_date     TEXT NOT NULL,                   -- the user's civil date, 'YYYY-MM-DD'
        at          TEXT,                            -- an instant (ISO UTC) when known, e.g. the event's start
        note        TEXT NOT NULL DEFAULT '',
        event_uid   TEXT,                            -- soft link (I-04): iCal UID plus the occurrence start, no FK
        event_start TEXT,                            -- calendar_events.start for that occurrence, as stored
        event_title TEXT,                            -- copied: calendar rows are deleted and re-created by syncs
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_interactions_event ON interactions(event_uid, event_start);

    CREATE TABLE interaction_people (
        interaction_id INTEGER NOT NULL REFERENCES interactions(id) ON DELETE CASCADE,
        person_id      INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        PRIMARY KEY (interaction_id, person_id)
    );
    CREATE INDEX idx_interaction_people_person ON interaction_people(person_id);

    CREATE TABLE meet_prompt_answers (
        event_uid   TEXT NOT NULL,
        event_start TEXT NOT NULL,                   -- '' for an answer that covers the whole series
        answer      TEXT NOT NULL,                   -- people::PROMPT_ANSWERS: logged | skipped | series_skipped
        answered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (event_uid, event_start)
    );

    CREATE TABLE person_projects (
        person_id    INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        project_name TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE,
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (person_id, project_name)
    );

    CREATE TABLE person_distinct_pairs (             -- "not the same person": duplicate suggestions never re-offered
        low_uid     TEXT NOT NULL,                   -- the two people.uid values, ordered low < high
        high_uid    TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (low_uid, high_uid)
    );
    "#,
    // v64: the Usage detail (#1140, PR 4a): which company answered each row, what the cache and the
    // thinking did, whether the reply was refused or cut off, and why a cost is missing or partial.
    //
    // Before this a row said only 'cloud' or 'local', so a direct row and an OpenRouter row with the
    // same model id could not be told apart, and the Usage tab printed every total as if it were exact.
    // All six columns are nullable and additive, like v37 and v60: an older row reads NULL, which the
    // page shows as "Before PM recorded this" and never guesses from a model id. No UPDATE, so no
    // backfill and no `guard:allow`.
    //
    // `served_provider` is 'openrouter' | 'openai' | 'gemini' | 'anthropic'; NULL is a local row or a
    // row from before v64. `outcome` is 'refused' | 'truncated' | NULL (an ordinary reply).
    // `cost_note` holds a fixed slug (never vendor text) saying why `cost_usd` is NULL or partial.
    // The index is here so the daily limit (a later change) can sum one provider's day without a
    // migration of its own.
    //
    // `usage_log` is the table v36 patched through `writable_schema`, so this opens with the same RESET
    // as v37 and v60 (AGENTS.md rule 3). It is also the first index created on that table since v7.
    r#"
    PRAGMA writable_schema = RESET;
    ALTER TABLE usage_log ADD COLUMN served_provider    TEXT;     -- which company answered; NULL = local or pre-v64
    ALTER TABLE usage_log ADD COLUMN cached_tokens      INTEGER;  -- NULL = not reported
    ALTER TABLE usage_log ADD COLUMN cache_write_tokens INTEGER;  -- NULL = not reported
    ALTER TABLE usage_log ADD COLUMN thinking_tokens    INTEGER;  -- already inside completion_tokens; NULL = not reported
    ALTER TABLE usage_log ADD COLUMN outcome            TEXT;     -- 'refused' | 'truncated' | NULL
    ALTER TABLE usage_log ADD COLUMN cost_note          TEXT;     -- why cost_usd is NULL or partial: a fixed slug
    CREATE INDEX idx_usage_log_provider_created ON usage_log(served_provider, created_at);
    "#,
    // v65: each mirrored event's own start and end time zones (the travel check, flights: docs
    // travel-check spec 4.1). Google gives an event a zone per end (`start.timeZone`, `end.timeZone`);
    // the mirror dropped both and kept only the UTC instant, so a flight Gmail made, which departs in
    // one zone and lands in another, couldn't say where it lands.
    //
    // Derived, like the rest of the mirror: Google rows fill them at parse, and only with a name
    // `chrono_tz` knows (anything else is NULL); Outlook and iCal rows stay NULL. Nullable and
    // additive: an older row reads NULL until the next full sync rewrites it (the sync compares each
    // stored row with the fetched event field by field, and NULL against a zone counts as changed).
    // No UPDATE, so no backfill and no `guard:allow`. No index: the flight read goes through
    // `idx_calendar_events_start` over a few days of rows.
    r#"
    ALTER TABLE calendar_events ADD COLUMN start_zone TEXT;  -- Google's start.timeZone, IANA; NULL = none or not Google
    ALTER TABLE calendar_events ADD COLUMN end_zone   TEXT;  -- Google's end.timeZone, IANA; NULL = none or not Google
    "#,
    // v66: PM's local copy of each iCloud calendar's event files (Apple calendars, read-only).
    // iCloud answers "what changed" (RFC 6578 sync-collection) but the mirror needs a whole listing,
    // so the changes are applied to this copy and the mirror is written from all of it. It also lets
    // later months be expanded with no download.
    //
    // Both are derived: a calendar with no state row is listed again from nothing. `data` is the
    // object's text packed as history's fields are (`calendar_history::pack`); NULL for an object PM
    // could not read, or one over 1 MiB (`skipped`). Unticking a calendar keeps its row, so the
    // cascade alone is not enough: `calendar::forget_history` deletes these too. New tables only, so
    // no store's data is touched.
    r#"
    CREATE TABLE icloud_calendar_objects (
        calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
        href        TEXT NOT NULL,            -- the object's path on the account's host
        etag        TEXT NOT NULL,            -- '' = never read, asked for again next time
        uid         TEXT,
        data        BLOB,
        skipped     INTEGER NOT NULL DEFAULT 0,  -- the latest version wasn't usable; asked for again weekly
        PRIMARY KEY (calendar_id, href)
    );
    CREATE TABLE icloud_calendar_state (
        calendar_id TEXT PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
        sync_token  TEXT,                     -- where the next change list starts; NULL = list everything
        objects     INTEGER NOT NULL,         -- rows the copy held, so a token is never trusted without them
        complete    INTEGER NOT NULL,         -- whether absence from the copy means deleted
        full_at     TEXT,                     -- the last weekly full listing that finished
        unread      TEXT                      -- the files Apple lists and doesn't give, as JSON (dav::unread)
    );
    "#,
    // v67: where an address or a "where they are now" entry is on the map. The online address search
    // that filled it was taken out again (#1306), so nothing writes a new one; the stored ones stay.
    // PM's own, never sent: JSON `{"lat","lon","precision","country_code","source","at"}` (precision
    // building|street|postcode|city|region|country, six decimals, source "photon", `at` the day it was
    // picked), or NULL for no pin. A column of its own, not a key of `parts`: nothing that builds a
    // card, a vCard or a Google or iCloud request selects it, so it can't ride out to them. Rust drops it
    // whenever the text or the parts change but for the flat alone (`people::place`). Nullable and
    // additive: every row from before reads NULL. No UPDATE, no index (few rows have one, and the World
    // Map, when it comes, reads them all at once).
    r#"
    ALTER TABLE person_details ADD COLUMN place TEXT;
    "#,
    // v68: labels under labels (`people::labels`). A label's `name` stays its whole path ("Friends/Hiking"), so
    // the sync, which knows a label by its name, reads it as before; `parent_id` is the label it sits under,
    // NULL for one at the top. Nothing is filled in here: a label with a "/" from before is an ordinary one
    // until the user puts it under another. SET NULL is only a net under the code that moves a deleted
    // label's sublabels up: they keep their whole names and are ordinary labels. `inherit`: people added in
    // PM to a label under this one get this one too. Additive: both columns are PM's own, never sent.
    r#"
    ALTER TABLE contact_labels ADD COLUMN parent_id INTEGER REFERENCES contact_labels(id) ON DELETE SET NULL;
    ALTER TABLE contact_labels ADD COLUMN inherit INTEGER NOT NULL DEFAULT 1 CHECK (inherit IN (0,1));
    CREATE INDEX idx_contact_labels_parent ON contact_labels(parent_id);
    "#,
    // v69: nothing changes in the store. The number alone is the point: a build from before the document
    // editor refuses this store from here on, as it refuses any newer one (I-28; builds before 3.173.0
    // have no such check and open it all the same).
    //
    // An edited document keeps its vault file's name, which older builds take to say what is in it. One
    // that is given the original file again writes the original text over the person's edits, fails to add
    // a row (the name is taken), and then deletes the file it thinks it made. Only this build and later
    // look for a free name first (`ingest::free_import_name`, I-43). A shared vault or a downgrade is all
    // it takes to meet one.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // test finds it by the words "document-editor barrier".
    "-- document-editor barrier: no schema change",
    // v70: which project a calendar event belongs to (`event_projects`, where the rules are). Off the
    // mirror on purpose: a `calendar_events` row goes when its calendar is unticked or its account is
    // unlinked, and the link has to be there when the event comes back.
    //
    // Keyed by the event's iCal UID, never the row id or the calendar (I-04), so one meeting seen through
    // two accounts is one link. `event_start` is '' for the whole event or series, else one occurrence's
    // slot in it (`flags::occurrence_of`). A NULL project is an answer too: the user said it belongs to
    // none, and PM stops guessing. One project per event, by the index and not the primary key, so
    // allowing several later needs no rebuild of the table. The FK has no ON UPDATE: a rename re-keys the
    // rows (`projects::rename_project_satellites`). A new table only, so no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // tests find it by the table's name.
    r#"
    CREATE TABLE event_projects (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        event_uid    TEXT NOT NULL,             -- soft link (I-04): the iCal UID, no FK
        event_start  TEXT NOT NULL DEFAULT '',  -- '' = the whole event or series; else one occurrence's slot
        project_name TEXT REFERENCES projects(name) ON DELETE CASCADE,  -- NULL = the user said "no project"
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE UNIQUE INDEX idx_event_projects_event ON event_projects(event_uid, event_start);
    CREATE INDEX idx_event_projects_project ON event_projects(project_name);
    "#,
    // v71: a preference can end on a day (`preferences.ends_on`, `YYYY-MM-DD`, NULL = it doesn't).
    // Some things stop being true on a known day. PM stops using one after it and never deletes it
    // (`preferences::relevant_preferences`). One nullable column, so every row from before is undated.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // test finds it by the column's name.
    r#"
    ALTER TABLE preferences ADD COLUMN ends_on TEXT;
    "#,
    // v72: `usage_log.kind` admits 'web_decide', the question PM asks before an answer where it may
    // search the web by itself (`web_decide.rs`). Without it the row is refused and the spend never
    // shows, as v36 found. The same text patch as v36.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // test finds it by the kind's name.
    r#"
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''chat_prefs''', '''chat_prefs'',''web_decide''')
     WHERE type = 'table' AND name = 'usage_log';
    PRAGMA writable_schema = OFF;
    "#,
    // v73: a document can be marked as replaced by another (#1452, `versions.rs`). `version_key` is the
    // newer one's own key, made when the first document names it; `replaced_by` is the key an older one
    // names. NULL on every row from before. Both are truth, kept in the vault file's header or the
    // index-only manifest. The indexes hold marked documents only.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // test finds it by the column's name.
    r#"
    ALTER TABLE documents ADD COLUMN version_key TEXT;
    ALTER TABLE documents ADD COLUMN replaced_by TEXT;
    CREATE INDEX idx_documents_version_key ON documents(version_key) WHERE version_key IS NOT NULL;
    CREATE INDEX idx_documents_replaced_by ON documents(replaced_by) WHERE replaced_by IS NOT NULL;
    "#,
    // v74: when a milestone's progress last changed (#1439), so that PM can say one has been in progress
    // for a long time. `updated_at` can't tell: it moves with any edit. Rows from before stay NULL and
    // are never said to be stuck until their next change: PM doesn't invent a date.
    // `in_progress_quiet_until` is the day a "Not now" on that reminder ends (`YYYY-MM-DD`). And
    // `flags.type` admits 'long-in-progress', by the text patch v36 and v72 use; RESET first, because an
    // earlier step in the same run may have left the schema stale (AGENTS.md, rule 3).
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // test finds it by the column's name.
    r#"
    PRAGMA writable_schema = RESET;
    ALTER TABLE project_milestones ADD COLUMN status_changed_at TEXT;
    ALTER TABLE project_milestones ADD COLUMN in_progress_quiet_until TEXT;
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''overdue''', '''overdue'',''long-in-progress''')
     WHERE type = 'table' AND name = 'flags';
    PRAGMA writable_schema = OFF;
    "#,
    // v75: what a document looked like before its text last changed (#1441, `document_shapes.rs`): its
    // headings and how much stood under each, as JSON, never the text. `until` is the instant it stopped
    // being true. Kept for two months and gone with its document. No row is made here: PM doesn't know
    // what a document looked like before it started to keep this.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // test finds it by the table's name.
    r#"
    CREATE TABLE document_shapes (
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        until       TEXT NOT NULL,
        shape       TEXT NOT NULL,
        PRIMARY KEY (document_id, until)
    ) WITHOUT ROWID;
    "#,
    // v76: what the assistant wants changed, what it changed, and what was undone (#1445). One row of
    // `assistant_changes` lives through all of it, so the log is the table and nothing leaves it by age.
    // `change` is what to do, `before` and `after` how its thing was and became, all JSON, read and
    // written only by `assistant/changes.rs`, which owns the CHECK set (I-12). `target_id`,
    // `conversation_id` and `message_id` have no FK: the log outlives the task, the milestone and the chat,
    // and undoing a delete needs the id. `came_from` has no CHECK, so another kind of place needs no step
    // here. Purely additive.
    r#"
    CREATE TABLE assistant_batches (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        came_from  TEXT NOT NULL,
        conversation_id INTEGER,
        message_id INTEGER,
        said       TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE assistant_changes (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_id   INTEGER NOT NULL REFERENCES assistant_batches(id) ON DELETE CASCADE,
        state      TEXT NOT NULL DEFAULT 'proposed'
                   CHECK (state IN ('proposed','applied','undone','rejected')),
        change     TEXT NOT NULL,
        target_id  INTEGER,
        about      TEXT NOT NULL DEFAULT '',
        before     TEXT,
        after      TEXT,
        reason     TEXT NOT NULL DEFAULT '',
        based_on   TEXT NOT NULL DEFAULT '[]',
        decided_at TEXT,
        undone_at  TEXT
    );
    CREATE INDEX idx_assistant_changes_batch ON assistant_changes(batch_id);
    CREATE INDEX idx_assistant_changes_state ON assistant_changes(state, decided_at);
    "#,
    // v77: what was asked in the Focus box and what the assistant answered (#1446). A table of its own and
    // not a conversation: nothing that titles, sums up, learns from or indexes conversations may find it.
    // `open` is 0 once the person has folded an answer away, so that the next line doesn't go on from it.
    // `extra` is JSON for what an answer offers besides its words, and is empty so far.
    // Owner: `assistant/focus.rs`, which keeps the newest 50. Purely additive.
    r#"
    CREATE TABLE assistant_exchanges (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        asked_at TEXT NOT NULL,
        question TEXT NOT NULL,
        answer   TEXT NOT NULL,
        model    TEXT,
        local    INTEGER NOT NULL DEFAULT 0,
        open     INTEGER NOT NULL DEFAULT 1,
        extra    TEXT
    );
    "#,
    // v78: mail (`mail/store.rs`, INVARIANTS.md I-47): the folders of each mail account and PM's copy of
    // what is in them. An account is a `connector_sources` row (`service = 'mail'`), and both tables go
    // with it. Who, what and when is kept for every message; the text only for the newest
    // (`mail::KEEP_TEXT_DAYS`), so `body` NULL means "not here", and '' means there is none. All of it is
    // read again from the server, but for `opened_at`: PM can't tell the server a mail was read here.
    // Two new tables only, so no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // tests find it by the table's name.
    r#"
    CREATE TABLE mail_folders (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id    TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        path         TEXT NOT NULL,              -- its name as the server writes it
        name         TEXT NOT NULL,              -- the same to read
        role         TEXT NOT NULL,              -- mail::store::Role
        uid_validity INTEGER,                    -- which life of the folder the uids belong to
        seen_status  TEXT,                       -- the folder's numbers when PM last had all of it
        UNIQUE (source_id, path)
    );
    CREATE TABLE mail_messages (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        folder_id    INTEGER NOT NULL REFERENCES mail_folders(id) ON DELETE CASCADE,
        uid          INTEGER NOT NULL,           -- the server's number for it in this folder
        message_id   TEXT,                       -- the mail's own id, the same in every folder
        list_id      TEXT,                       -- the mailing list it came through
        from_name    TEXT NOT NULL,
        from_address TEXT NOT NULL,
        recipients   TEXT NOT NULL,              -- JSON {"to": [], "cc": []}
        subject      TEXT NOT NULL,
        received_at  TEXT NOT NULL,              -- when the server got it, UTC
        seen         INTEGER NOT NULL,           -- the server's three marks
        flagged      INTEGER NOT NULL,
        answered     INTEGER NOT NULL,
        opened_at    TEXT,                       -- opened in PM, which the server doesn't know
        text_part    TEXT,                       -- JSON mail::shape::TextPart, NULL = it has no text
        files        TEXT NOT NULL,              -- JSON [mail::shape::MailFile]
        body         TEXT,
        links        TEXT,                       -- JSON [mail::text::Link]
        snippet      TEXT,
        UNIQUE (folder_id, uid)
    );
    CREATE INDEX idx_mail_messages_received ON mail_messages(folder_id, received_at DESC, id DESC);
    CREATE INDEX idx_mail_messages_message_id ON mail_messages(message_id) WHERE message_id IS NOT NULL;
    "#,
    // v79: Gmail (`mail/store/gmail.rs`, I-47). Gmail keeps a mail once and puts labels on it, so its mail
    // stands in one folder of its account (`mail_folders.role = 'all'`) and `mail_labels` says which others
    // it is in. `remote_id` is Gmail's own id of a mail; iCloud's has none, and is found by its number.
    // An empty table and an empty column: no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // tests find it by the table's name.
    r#"
    ALTER TABLE mail_messages ADD COLUMN remote_id TEXT;
    CREATE UNIQUE INDEX idx_mail_messages_remote ON mail_messages(folder_id, remote_id) WHERE remote_id IS NOT NULL;
    CREATE TABLE mail_labels (
        message_id INTEGER NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
        folder_id  INTEGER NOT NULL REFERENCES mail_folders(id) ON DELETE CASCADE,
        PRIMARY KEY (message_id, folder_id)
    ) WITHOUT ROWID;
    CREATE INDEX idx_mail_labels_folder ON mail_labels(folder_id);
    "#,
    // v80: what the person filed where (`mail/filed.rs`): one row for each mail a press moved. It is what PM
    // learns from, how a press is taken back, and what keeps a sync that began before a move from bringing
    // the mail back. It goes with its folder, and so with its account. The indexes find the earlier mail of
    // a sender or a list, and the two on the mail hold all that is read of it, so a large
    // mailbox stays quick. One new table, no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own test
    // finds it by the table's name.
    r#"
    CREATE TABLE mail_filings (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        press          INTEGER NOT NULL,         -- what one press moved is taken back together
        folder_id      INTEGER NOT NULL REFERENCES mail_folders(id) ON DELETE CASCADE,
        uid            INTEGER,                  -- its number there, NULL = the server didn't say
        from_folder_id INTEGER REFERENCES mail_folders(id) ON DELETE SET NULL,
        from_uid       INTEGER,                  -- the number it had where it was
        message_id     TEXT,
        sender         TEXT NOT NULL,            -- mail_messages.from_address
        list_id        TEXT,
        subject_key    TEXT NOT NULL,            -- mail::learn::subject_key
        marked_seen    INTEGER NOT NULL,         -- filing marked it read at the server
        undone         INTEGER NOT NULL DEFAULT 0,
        filed_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_mail_filings_press ON mail_filings(press);
    CREATE INDEX idx_mail_filings_folder ON mail_filings(folder_id);
    CREATE INDEX idx_mail_filings_from ON mail_filings(from_folder_id, from_uid);
    CREATE INDEX idx_mail_filings_sender ON mail_filings(sender, filed_at DESC);
    CREATE INDEX idx_mail_filings_list ON mail_filings(list_id, filed_at DESC) WHERE list_id IS NOT NULL;
    CREATE INDEX idx_mail_messages_sender ON mail_messages(from_address, received_at DESC, folder_id, subject);
    CREATE INDEX idx_mail_messages_list ON mail_messages(list_id, received_at DESC, folder_id, subject)
        WHERE list_id IS NOT NULL;
    "#,
    // v81: filing in Gmail (`mail/filed.rs`), where a press puts a label on a mail that stays where it is.
    // `remote_id` finds the mail again to take the press back, and `had_it` says that it wore that label
    // before, so taking it back leaves the label on. Two new columns, no backfill: every row there is is
    // iCloud's.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`.
    r#"
    ALTER TABLE mail_filings ADD COLUMN remote_id TEXT;
    ALTER TABLE mail_filings ADD COLUMN had_it INTEGER NOT NULL DEFAULT 0;
    "#,
    // v82: the lines a mod puts on Focus (#1309), which PM draws without running the mod
    // (`mods::focus`). The mod sends them all at once (`focus.panel.set`), so `updated_at` is the same on
    // every row of one mod. One new table only, so no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // tests find it by the table's name.
    r#"
    CREATE TABLE mod_focus_lines (
        mod_id     TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
        id         TEXT NOT NULL,                -- the mod's own, one use each
        text       TEXT NOT NULL,
        detail     TEXT,                         -- the small words beside it
        url        TEXT,                         -- opened by PM, never handed to the page
        updated_at TEXT NOT NULL,
        PRIMARY KEY (mod_id, id)
    );
    "#,
    // v83: the documents and folders the person asked PM to watch, and the entries of them it keeps
    // (#1513, `assistant::watch`, the only code that touches these). Keeping them is what the person said yes
    // to; they go when the watching stops. The names of what is watched (`key`) outlive the row a document has
    // in PM, so nothing here refers to `documents`. Three new tables, so no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own test
    // finds it by the table's name.
    r#"
    CREATE TABLE watches (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        kind       TEXT NOT NULL CHECK (kind IN ('document', 'folder')),
        key        TEXT NOT NULL,                -- source::key_of, or the folder's id at its source
        name       TEXT NOT NULL,
        began_at   TEXT,                         -- a folder: when what it held was noted, NULL = not yet
        created_at TEXT NOT NULL,
        UNIQUE (kind, key)
    );
    CREATE TABLE watched_documents (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        watch_id   INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
        key        TEXT NOT NULL UNIQUE,         -- source::key_of
        name       TEXT NOT NULL,
        came_later INTEGER NOT NULL DEFAULT 0,   -- it came into a folder that was watched already
        layout     TEXT,                         -- how its entries were told apart at the last read
        pointer    TEXT,                         -- what PM knew of its text then, NULL = never read
        read_at    TEXT,
        tried_at   TEXT,
        error      TEXT                          -- why the last try failed
    );
    CREATE INDEX idx_watched_documents_watch ON watched_documents(watch_id);
    CREATE TABLE watched_entries (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES watched_documents(id) ON DELETE CASCADE,
        key         TEXT NOT NULL,               -- the same for the same entry (entries::compare)
        place       INTEGER NOT NULL,            -- in the document, from the top
        title       TEXT NOT NULL,
        day         TEXT,
        link        TEXT,
        kind        TEXT NOT NULL,
        says        TEXT NOT NULL,
        why         TEXT NOT NULL,
        checks      TEXT NOT NULL,               -- its "Check:" line
        source      TEXT NOT NULL,
        found_at    TEXT,                        -- when it was new, NULL = there from the beginning
        UNIQUE (document_id, key)
    );
    CREATE INDEX idx_watched_entries_found ON watched_entries(found_at DESC) WHERE found_at IS NOT NULL;
    "#,
    // v84: which lines were on top of Focus, and which the person sent away (#1514, `focus_shown`, the only
    // code that touches this). By a hash, so it says of no line what it said. One new table, so no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own test
    // finds it by the table's name.
    r#"
    CREATE TABLE focus_shown (
        key      TEXT PRIMARY KEY,               -- focus_shown::key_of
        shown_on TEXT,                           -- the last day it was PM's line of the day
        again_on TEXT,                           -- "Later": the day it may be back, NULL = not sent away
        never    INTEGER NOT NULL DEFAULT 0      -- "Don't show again"
    );
    "#,
    // v85: the person a relation is (#1406, `people/links.rs`, the only code that decides it). `value` stays
    // the name, so whatever reads relations reads them as before. A name typed before this is linked to
    // nobody and nothing guesses who it was, so no backfill. Deleting the person for good empties the link.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own test
    // finds it by the column's name.
    r#"
    ALTER TABLE person_details ADD COLUMN linked_person INTEGER REFERENCES people(id) ON DELETE SET NULL;
    CREATE INDEX idx_person_details_linked ON person_details(linked_person) WHERE linked_person IS NOT NULL;
    "#,
    // v86: `usage_log.kind` admits 'speech', what turning speech into words cost where a company does it
    // (`speech/cloud.rs`, #1268). The same text patch as v36 and v72.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own
    // test finds it by the kind's name.
    r#"
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, '''web_decide''', '''web_decide'',''speech''')
     WHERE type = 'table' AND name = 'usage_log';
    PRAGMA writable_schema = OFF;
    "#,
    // v87: what the user keeps beside a calendar event, in PM alone (`event_kept.rs`): who is coming, which
    // invites nobody, and how long before it PM reminds. Keyed as `event_projects` (v70) is, by the event's
    // iCal UID and `''` or one occurrence's slot, and off the mirror for the same reason. `coming` 0 and no
    // `days_before` are answers too: not this once, though the whole series says so. New tables only, so no
    // backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own test
    // finds it by the first table's name.
    r#"
    CREATE TABLE event_people (
        event_uid   TEXT NOT NULL,             -- soft link (I-04): the iCal UID, no FK
        event_start TEXT NOT NULL DEFAULT '',  -- '' = the whole event or series; else one occurrence's slot
        person_id   INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        coming      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (event_uid, event_start, person_id)
    );
    CREATE INDEX idx_event_people_person ON event_people(person_id);
    CREATE TABLE event_reminders (
        event_uid   TEXT NOT NULL,
        event_start TEXT NOT NULL DEFAULT '',
        days_before INTEGER,                   -- NULL = no reminder for this one
        seen_day    TEXT,                      -- the day of the last one "Got it" was said of
        PRIMARY KEY (event_uid, event_start)
    );
    "#,
    // v88: the mails the person is writing (`mail/outbox.rs`, the only code that touches them, I-47). A row
    // is a draft, on its way, or one that nobody knows of whether it went; one that went out is deleted, as
    // the mailbox has it. It goes with its account, and is in no backup, so that an old copy of PM's data
    // can't send a mail again. One new table, no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own test
    // finds it by the table's name.
    r#"
    CREATE TABLE mail_drafts (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id  TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL,             -- mail::outbox::Kind
        about      INTEGER REFERENCES mail_messages(id) ON DELETE SET NULL,
        from_name  TEXT NOT NULL,
        people     TEXT NOT NULL,             -- JSON mail::outbox::People
        subject    TEXT NOT NULL,
        text       TEXT NOT NULL,
        quote      TEXT,                      -- JSON mail::letter::Quote, NULL = nothing is quoted
        origin     TEXT NOT NULL,             -- JSON: what an answer needs of the mail it answers
        state      TEXT NOT NULL DEFAULT 'draft', -- mail::outbox::State
        said       TEXT,                      -- why it didn't go out, in PM's own words
        message_id TEXT,                      -- the id it went out with, or may have
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    "#,
    // v89: which project each new entry of a watched document belongs to, and which one a name in the work log
    // is (`assistant::entry_filing`, the only code that touches these). `watched_entries` is written again at
    // each read, under the same ids, so nothing refers to it: `entry_filing::tidy` drops what is left over. A
    // watch from before this sorts nothing until the person says so, so no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own test
    // finds it by the table's name.
    r#"
    ALTER TABLE watches ADD COLUMN sorting TEXT NOT NULL DEFAULT 'off';  -- entry_filing::Sorting
    CREATE TABLE entry_filings (
        entry_id  INTEGER PRIMARY KEY,           -- watched_entries.id
        project   TEXT,                          -- its name, NULL = none
        reason    TEXT NOT NULL,                 -- the model's, in a few words
        state     TEXT NOT NULL CHECK (state IN ('waiting', 'filed', 'left')),
        by_person INTEGER NOT NULL DEFAULT 0,    -- the person filed it, or said yes
        at        TEXT NOT NULL
    );
    CREATE INDEX idx_entry_filings_project ON entry_filings(project, state);
    CREATE TABLE work_names (
        name    TEXT PRIMARY KEY,                -- in small letters
        project TEXT                             -- NULL = the person said it is none of them
    );
    "#,
    // v90: the files that go with a mail being written (`mail/outbox.rs`, as v88's table). Whole copies, so
    // that what goes out is what the person saw there; each goes with its draft, so with the mail once that
    // went out. In no backup. One new table, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE mail_draft_files (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        draft_id INTEGER NOT NULL REFERENCES mail_drafts(id) ON DELETE CASCADE,
        name     TEXT NOT NULL,
        size     INTEGER NOT NULL,
        own      INTEGER NOT NULL,  -- 1 = the person added it, 0 = it came with the mail that is handed on
        sum      TEXT NOT NULL,     -- SHA-256 of `bytes`
        bytes    BLOB NOT NULL
    );
    "#,
    // v91: which mails belong to one conversation (`mail/store/threads.rs`), and the conversations the person
    // said nobody waits in (`mail/store/waiting.rs`, I-47). `thread` is NULL for mail from before this: the
    // next look at the mailbox asks for it. One new column, one index, one new table, no backfill.
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE mail_messages ADD COLUMN thread TEXT;
    CREATE INDEX idx_mail_messages_thread ON mail_messages(thread) WHERE thread <> '';
    CREATE TABLE mail_not_waiting (
        source_id TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        thread    TEXT NOT NULL,
        up_to     TEXT NOT NULL,  -- when the last mail they saw there came: a newer one counts again
        PRIMARY KEY (source_id, thread)
    ) WITHOUT ROWID;
    "#,
    // v92: the person's own tags on mail (`mail/store/tags.rs`, I-47). A mail is named by its own id and not by
    // its row, which is a new one once it moves or is read again. Two new tables and an index, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE mail_tags (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE
    );
    CREATE TABLE mail_tagged (
        source_id TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        mail      TEXT NOT NULL,  -- tags::KEY
        tag_id    INTEGER NOT NULL REFERENCES mail_tags(id) ON DELETE CASCADE,
        PRIMARY KEY (source_id, mail, tag_id)
    ) WITHOUT ROWID;
    CREATE INDEX idx_mail_tagged_tag ON mail_tagged(tag_id);
    "#,
    // v93: the rules a person made for their mail (`mail/store/rules.rs`, I-47), and what each did already, so
    // that a mail they put back stays there. `mail_filings.by_rule` keeps PM from learning from a rule as
    // from the person's own press; every filing from before was one. Two new tables and a column, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE mail_rules (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        said      TEXT NOT NULL,              -- what the person typed, '' = they filled it in by hand
        looks_for TEXT NOT NULL,              -- JSON rules::When
        folder_id INTEGER REFERENCES mail_folders(id) ON DELETE SET NULL,
        moves     INTEGER NOT NULL,           -- 1 with no folder_id: its folder is gone
        reads     INTEGER NOT NULL,           -- marks the mail read
        tag_id    INTEGER REFERENCES mail_tags(id) ON DELETE SET NULL,
        tags      INTEGER NOT NULL,           -- as `moves`
        is_on     INTEGER NOT NULL DEFAULT 1,
        since     TEXT NOT NULL,              -- it is for mail that came after this
        caught    INTEGER NOT NULL DEFAULT 0,
        last_at   TEXT,
        trouble   TEXT                        -- why it couldn't do its work, in PM's own words
    );
    CREATE TABLE mail_ruled (
        rule_id INTEGER NOT NULL REFERENCES mail_rules(id) ON DELETE CASCADE,
        mail    TEXT NOT NULL,                -- tags::KEY
        at      TEXT NOT NULL,
        PRIMARY KEY (rule_id, mail)
    ) WITHOUT ROWID;
    ALTER TABLE mail_filings ADD COLUMN by_rule INTEGER NOT NULL DEFAULT 0;
    "#,
    // v94: rules that run in Gmail or Outlook itself (`mail/provider_rules.rs`, I-47). Every rule from before
    // runs in PM, which is what the first column's default says. Two new columns, no backfill.
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE mail_rules ADD COLUMN at_provider INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE mail_rules ADD COLUMN there TEXT;  -- the provider's id for it, NULL = off, or it runs in PM
    "#,
    // v95: tidying up a large inbox (`mail/store/tidy.rs`, I-47): the piles the person said yes to, the mails
    // of each that are still to go, and the piles they left alone. A mail that goes from PM's copy goes from
    // its pile. Three new tables and an index, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE mail_tidying (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        who       TEXT NOT NULL,              -- piles::Pile::who
        name      TEXT NOT NULL,              -- what the pile was called
        folder_id INTEGER NOT NULL REFERENCES mail_folders(id) ON DELETE CASCADE,
        press     INTEGER NOT NULL,           -- mail_filings.press of all of it
        state     TEXT NOT NULL,              -- tidy::State
        mails     INTEGER NOT NULL,           -- how many it was for
        tries     INTEGER NOT NULL DEFAULT 0, -- how often in a row it couldn't go on
        trouble   TEXT,                       -- why, in PM's own words
        at        TEXT NOT NULL               -- when it began, or was done
    );
    CREATE TABLE mail_tidying_mails (
        move INTEGER NOT NULL REFERENCES mail_tidying(id) ON DELETE CASCADE,
        mail INTEGER NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
        PRIMARY KEY (move, mail)
    ) WITHOUT ROWID;
    CREATE INDEX idx_mail_tidying_mails_mail ON mail_tidying_mails(mail);
    CREATE TABLE mail_tidy_left (
        source_id TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        who       TEXT NOT NULL,
        PRIMARY KEY (source_id, who)
    ) WITHOUT ROWID;
    "#,
    // v96: PM's own record (`own_record/store.rs`, I-50): its runs, what failed or was slow in them, and what
    // the days came to that are too old to keep one by one. Three new tables and two indexes, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE record_runs (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        install  TEXT NOT NULL,                 -- own_record::install: a store can be shared
        token    TEXT NOT NULL UNIQUE,
        began    INTEGER NOT NULL,              -- unix seconds, as every time here
        version  TEXT NOT NULL,
        system   TEXT NOT NULL,
        ready_ms INTEGER,                       -- until the window had its page
        ended    INTEGER,
        ending   TEXT NOT NULL DEFAULT 'open'   -- 'open', 'closed', 'cut'
    );
    CREATE TABLE record_events (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        run      INTEGER NOT NULL REFERENCES record_runs(id) ON DELETE CASCADE,
        kind     TEXT NOT NULL,                 -- own_record::Kind
        what     TEXT NOT NULL,                 -- fixed: a command, or a text as the code has it
        place    TEXT NOT NULL,                 -- where in PM's code
        screen   TEXT NOT NULL,
        words    TEXT NOT NULL,                 -- the error as it was said: can hold names
        first_at INTEGER NOT NULL,
        last_at  INTEGER NOT NULL,
        times    INTEGER NOT NULL,
        total_ms INTEGER NOT NULL,
        worst_ms INTEGER NOT NULL
    );
    CREATE INDEX idx_record_events_run ON record_events(run, kind, what);
    CREATE INDEX idx_record_events_last ON record_events(last_at);
    CREATE TABLE record_days (
        install  TEXT NOT NULL,
        day      INTEGER NOT NULL,              -- days since 1970, UTC
        kind     TEXT NOT NULL,
        what     TEXT NOT NULL,
        place    TEXT NOT NULL,
        times    INTEGER NOT NULL,
        total_ms INTEGER NOT NULL,
        worst_ms INTEGER NOT NULL,
        PRIMARY KEY (install, day, kind, what, place)
    ) WITHOUT ROWID;
    "#,
    // v97: the assistant's log (`own_record/asked.rs`, I-50): a line typed to it, and what came of it step by
    // step. Two new tables and two indexes, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE record_asked (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        install  TEXT NOT NULL,                 -- own_record::install: a store can be shared
        at       INTEGER NOT NULL,              -- unix seconds
        version  TEXT NOT NULL,
        line     TEXT NOT NULL                  -- the person's words
    );
    CREATE INDEX idx_record_asked_at ON record_asked(install, at);
    CREATE TABLE record_asked_steps (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        asked    INTEGER NOT NULL REFERENCES record_asked(id) ON DELETE CASCADE,
        at       INTEGER NOT NULL,
        what     TEXT NOT NULL,                 -- asked::Step
        said     TEXT NOT NULL
    );
    CREATE INDEX idx_record_asked_steps ON record_asked_steps(asked);
    "#,
    // v98: health (`health/store.rs`, I-51): where figures came from, one figure a day and source, and
    // sleeps and workouts. Three new tables and two indexes, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE health_sources (
        id       TEXT PRIMARY KEY,              -- 'google:<address>', 'health_connect', 'strava', ...
        kind     TEXT NOT NULL,                 -- store::SourceKind
        read_at  INTEGER                        -- unix seconds, when PM last took something from it
    ) WITHOUT ROWID;
    CREATE TABLE health_days (
        source   TEXT NOT NULL REFERENCES health_sources(id) ON DELETE CASCADE,
        figure   TEXT NOT NULL,                 -- health::Figure, which also says the unit
        day      TEXT NOT NULL,                 -- YYYY-MM-DD, the person's own date
        value    REAL NOT NULL,
        PRIMARY KEY (source, figure, day)
    ) WITHOUT ROWID;
    CREATE INDEX idx_health_days_day ON health_days(day);
    CREATE TABLE health_records (
        id       INTEGER PRIMARY KEY,
        source   TEXT NOT NULL REFERENCES health_sources(id) ON DELETE CASCADE,
        ref      TEXT NOT NULL,                 -- the source's own id for it
        kind     TEXT NOT NULL,                 -- health::Kind
        day      TEXT NOT NULL,                 -- the person's own date it counts for
        starts   INTEGER NOT NULL,              -- unix seconds
        ends     INTEGER NOT NULL,
        offset   INTEGER NOT NULL,              -- minutes ahead of UTC
        app      TEXT,                          -- which app wrote it, where a source collects from several
        changed  INTEGER,                       -- unix seconds, by the source's clock
        what     TEXT NOT NULL,                 -- JSON: health::What
        UNIQUE (source, ref)
    );
    CREATE INDEX idx_health_records_day ON health_records(kind, day);
    "#,
    // v99: the copies of cloud files kept on this computer (`file_copies`, I-53): which file on disk is a
    // document's copy, the key it opens with, and what became of one PM couldn't keep. One new table and an
    // index, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE file_copies (
        document_id    INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        account_id     TEXT NOT NULL REFERENCES connector_sources(id) ON DELETE CASCADE,
        file           TEXT UNIQUE,                 -- its name in the copies' folder; NULL = none yet
        key            BLOB,                        -- the file's own key
        version        TEXT,                        -- the source's word for what was copied
        seen           TEXT,                        -- what the sync had last seen there by then
        ext            TEXT,
        mime           TEXT,                        -- the source's
        exported       INTEGER NOT NULL DEFAULT 0,  -- 1 = the provider made the file from a document of its own
        packed         INTEGER NOT NULL DEFAULT 0,
        size           INTEGER NOT NULL DEFAULT 0,  -- of the file
        stored         INTEGER NOT NULL DEFAULT 0,  -- on this computer
        kept_at        TEXT,
        gone_at        TEXT,                        -- since when the source doesn't have the file
        missed_version TEXT,                        -- the version PM couldn't keep, why, and when it tried
        missed_why     TEXT,
        missed_at      TEXT
    );
    CREATE INDEX idx_file_copies_account ON file_copies(account_id);
    "#,
    // v100: an id for every device and a time for each change (`marks/mod.rs`, I-54): tasks, stacks, projects
    // and milestones get theirs here, as old as their last change. The Pinboard's cards get theirs when the
    // store is opened (`marks::start`). Two new tables, filled from rows that stay as they are.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE sync_ids (
        kind     TEXT NOT NULL,                 -- marks::Kind::name, or 'card'
        key      TEXT NOT NULL,                 -- its key in PM's own table, on this device only
        uid      TEXT NOT NULL,                 -- its id on every device
        there    INTEGER NOT NULL DEFAULT 1 CHECK (there IN (0,1)),
        PRIMARY KEY (kind, key),
        UNIQUE (kind, uid)
    ) WITHOUT ROWID;
    CREATE TABLE sync_marks (
        kind     TEXT NOT NULL,
        uid      TEXT NOT NULL,
        field    TEXT NOT NULL,                 -- a column or a card's property; '' is the thing itself
        at       TEXT NOT NULL,                 -- when it last changed, UTC
        turn     INTEGER NOT NULL,              -- counts up with every change in this store
        PRIMARY KEY (kind, uid, field)
    ) WITHOUT ROWID;
    CREATE INDEX idx_sync_marks_turn ON sync_marks(turn);
    INSERT INTO sync_ids(kind, key, uid) SELECT 'project', name, lower(hex(randomblob(16))) FROM projects;
    INSERT INTO sync_ids(kind, key, uid)
        SELECT 'milestone', CAST(id AS TEXT), lower(hex(randomblob(16))) FROM project_milestones;
    INSERT INTO sync_ids(kind, key, uid)
        SELECT 'stack', CAST(id AS TEXT), lower(hex(randomblob(16))) FROM task_stacks;
    INSERT INTO sync_ids(kind, key, uid)
        SELECT 'task', CAST(id AS TEXT), lower(hex(randomblob(16))) FROM tasks;
    INSERT INTO sync_marks(kind, uid, field, at, turn)
        SELECT i.kind, i.uid, '', x.updated_at, 1
          FROM sync_ids i JOIN projects x ON i.kind = 'project' AND x.name = i.key;
    INSERT INTO sync_marks(kind, uid, field, at, turn)
        SELECT i.kind, i.uid, '', x.updated_at, 1
          FROM sync_ids i JOIN project_milestones x ON i.kind = 'milestone' AND x.id = CAST(i.key AS INTEGER);
    INSERT INTO sync_marks(kind, uid, field, at, turn)
        SELECT i.kind, i.uid, '', x.updated_at, 1
          FROM sync_ids i JOIN task_stacks x ON i.kind = 'stack' AND x.id = CAST(i.key AS INTEGER);
    INSERT INTO sync_marks(kind, uid, field, at, turn)
        SELECT i.kind, i.uid, '', x.updated_at, 1
          FROM sync_ids i JOIN tasks x ON i.kind = 'task' AND x.id = CAST(i.key AS INTEGER);
    "#,
    // v101: what PM keeps of a connected file (`kept_text.rs`, I-10). The words of its passages, in an index
    // that holds no text, one row a leaf on its `chunks.id`; and a row for each document that was indexed
    // whole. Two new tables, no backfill: a document without a row is read again in the background.
    //
    // To renumber: as v88.
    r#"
    CREATE VIRTUAL TABLE chunk_words USING fts5(content, content='', contentless_delete=1);
    CREATE TABLE document_texts (
        document_id  INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        kept         TEXT NOT NULL,                 -- kept_text::Keep
        text         BLOB,                          -- zstd, only when the whole text is kept
        of_version   TEXT,                          -- documents.source_content_hash when it was read
        sheet_rows   INTEGER NOT NULL,              -- a Google Sheet's rows were read
        formatted    INTEGER NOT NULL               -- a Google Doc was read with its headings and tables
    );
    "#,
    // v102: edits of connected documents that aren't where the documents live yet, and the versions PM keeps
    // of them (`connected_edit::kept`, I-55); and beside a Google Doc's copy, the document as the editor
    // needs it. Two new tables, an index and a column, no backfill.
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE file_copies ADD COLUMN beside INTEGER NOT NULL DEFAULT 0;  -- how much of the end of it that is

    CREATE TABLE document_edits (
        id          TEXT PRIMARY KEY,               -- random
        document_id INTEGER UNIQUE REFERENCES documents(id) ON DELETE SET NULL,
        title       TEXT NOT NULL,                  -- for when the document is gone
        kind        TEXT NOT NULL,
        mark        TEXT NOT NULL,                  -- names what it was made on
        base_form   TEXT NOT NULL,
        base        BLOB NOT NULL,                  -- what it was made on, packed
        base_at     TEXT NOT NULL,                  -- when that was read
        change      BLOB NOT NULL,                  -- as the editor sent it, packed
        typed_at    TEXT NOT NULL,
        ahead       INTEGER,                        -- how far the source's clock was ahead then, in ms
        rev         INTEGER NOT NULL,               -- goes up with each save
        state       TEXT NOT NULL,
        why         TEXT,
        clashes     TEXT,                           -- what the person is asked
        chosen      TEXT,                           -- and what they said
        tried_at    TEXT
    );
    CREATE TABLE document_versions (
        id          TEXT PRIMARY KEY,               -- random
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        came_from   TEXT NOT NULL,                  -- the mark of the version it was made from
        kind        TEXT NOT NULL,
        what        TEXT NOT NULL,                  -- lost in a clash, or from before a save
        side        TEXT NOT NULL,                  -- whose it is: made here, or there
        made_at     TEXT NOT NULL,
        clashes     TEXT NOT NULL,                  -- where both changed the same, and whose stands
        form        TEXT NOT NULL,                  -- a file, or a page of the editor's
        body        BLOB,                           -- packed; or
        file        TEXT UNIQUE,                    -- a file beside the copies, with its key
        key         BLOB,
        packed      INTEGER NOT NULL,
        size        INTEGER NOT NULL
    );
    CREATE INDEX idx_document_versions_document ON document_versions(document_id);
    "#,
    // v103: the health export files the person had PM keep (`health::kept`, I-51): which file beside the
    // copies of cloud files is which, and the key it opens with. One new table, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE health_files (
        file     TEXT PRIMARY KEY,              -- its random name in copies/
        name     TEXT NOT NULL,                 -- what the person's file was called
        kinds    TEXT NOT NULL,                 -- store::SourceKind, with commas between them
        kept_at  INTEGER NOT NULL,              -- unix seconds
        mark     TEXT NOT NULL UNIQUE,          -- names what is in it, so that one file is kept once
        key      BLOB NOT NULL,
        packed   INTEGER NOT NULL,
        size     INTEGER NOT NULL               -- of the person's file
    ) WITHOUT ROWID;
    "#,
    // v104: from when until when a mod's line stands on Focus (`mods::focus`), so that one about a meeting goes with
    // it although the mod doesn't run. Two columns, no backfill: without them a line stands until the mod takes it
    // away, as before.
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE mod_focus_lines ADD COLUMN shows_from TEXT;
    ALTER TABLE mod_focus_lines ADD COLUMN shows_until TEXT;
    "#,
    // v105: another device of the person's that this one tells of its changes (`linked/mod.rs`, I-56): which
    // ones, how far each has been told and has told us, what lost when both had changed the same, and ids that
    // turned out to be one thing. `via` is the device a mark came from. Five new tables and a column, no
    // backfill.
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE sync_marks ADD COLUMN via TEXT;     -- link_kinds.device; NULL is a change made here

    CREATE TABLE sync_aliases (
        kind     TEXT NOT NULL,
        uid      TEXT NOT NULL,                     -- no longer used
        means    TEXT NOT NULL,                     -- the uid of the same thing
        PRIMARY KEY (kind, uid)
    ) WITHOUT ROWID;
    CREATE TABLE sync_clashes (
        id       TEXT PRIMARY KEY,                  -- the same on every device that saw it
        kind     TEXT NOT NULL,
        uid      TEXT NOT NULL,
        field    TEXT NOT NULL,
        kept     TEXT,                              -- JSON
        lost     TEXT,                              -- JSON
        lost_by  TEXT NOT NULL,                     -- the name of the device it was typed on
        at       TEXT NOT NULL                      -- when it was typed
    );
    CREATE TABLE link_me (
        one      INTEGER PRIMARY KEY CHECK (one = 1),
        device   TEXT NOT NULL                      -- random, this store's name among the person's devices
    );
    CREATE TABLE link_peers (
        link      TEXT PRIMARY KEY,                 -- pm_link::LinkId
        peer      TEXT NOT NULL,                    -- JSON: how to find it and know it again, no secret
        name      TEXT NOT NULL,
        device    TEXT,                             -- its link_me, once it has said so
        paired_at TEXT NOT NULL,
        met_at    TEXT
    );
    CREATE TABLE link_kinds (
        device   TEXT NOT NULL,
        kind     TEXT NOT NULL,
        takes    TEXT NOT NULL,                     -- JSON: the fields it knows
        sent     INTEGER NOT NULL DEFAULT 0,        -- the last turn of ours it has
        had      INTEGER NOT NULL DEFAULT 0,        -- the last turn of its that we have
        PRIMARY KEY (device, kind)
    ) WITHOUT ROWID;
    CREATE TABLE link_asks (                        -- what the device has to send whole
        device   TEXT NOT NULL,
        kind     TEXT NOT NULL,
        uid      TEXT NOT NULL,
        than     TEXT NOT NULL,                     -- when it was deleted here, or empty
        PRIMARY KEY (device, kind, uid)
    ) WITHOUT ROWID;
    "#,
    // v106: what became of each filing suggestion (`filing_answers.rs`), with what the suggestion itself has to
    // carry for that until it is answered; the model behind a correction; and behind the assistant's own
    // suggestions, which a person may rewrite before the yes (`assistant::changes`). One new table, three
    // indexes, and columns that are NULL, or 0, for everything from before: nobody can say it now.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE filing_answers (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id        INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        place              TEXT NOT NULL,            -- the account, drive or watched folder, or the kind of document
        folder             TEXT,                     -- documents.source_parent_folder_id at that time
        model              TEXT NOT NULL,
        pipeline_version   INTEGER NOT NULL,         -- that made the suggestion, not that took the answer
        known_project      INTEGER NOT NULL,         -- these three: filing_answers::Signs
        folder_filed       INTEGER NOT NULL,
        folder_same        INTEGER NOT NULL,
        sure               INTEGER NOT NULL,         -- Signs::sure at that time
        project_changed    INTEGER NOT NULL,         -- all three 0 = taken as it was
        tags_changed       INTEGER NOT NULL,
        importance_changed INTEGER NOT NULL,
        press              INTEGER NOT NULL,         -- the same for all files approved at once
        press_files        INTEGER NOT NULL,
        answered_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX idx_filing_answers_document ON filing_answers(document_id);
    CREATE INDEX idx_filing_answers_place ON filing_answers(place, folder, answered_at);
    CREATE INDEX idx_filing_answers_press ON filing_answers(press);
    ALTER TABLE document_proposals ADD COLUMN pipeline_version INTEGER;
    ALTER TABLE document_proposals ADD COLUMN known_project INTEGER;
    ALTER TABLE document_proposals ADD COLUMN folder_filed INTEGER;
    ALTER TABLE document_proposals ADD COLUMN folder_same INTEGER;
    ALTER TABLE corrections ADD COLUMN model TEXT;
    ALTER TABLE assistant_batches ADD COLUMN model TEXT;
    ALTER TABLE assistant_changes ADD COLUMN revised INTEGER NOT NULL DEFAULT 0;  -- rewritten before the yes
    "#,
    // v107: who wrote a document (`written_by.rs`, #1712): 'user', 'ai', 'other', or NULL for not known. Truth,
    // kept in the vault file's header too. Of the documents from before, only the notes of saved chat answers
    // say it, by their id (`WrittenBy::of_source` is the same rule).
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE documents ADD COLUMN written_by TEXT;
    -- guard:allow — preserving backfill: fills the freshly-added, all-NULL written_by; overwrites nothing.
    UPDATE documents SET written_by = 'ai'
     WHERE source_id GLOB 'note:chat-[0-9]*' AND substr(source_id, 11) NOT GLOB '*[^0-9]*';
    "#,
    // v108: the pictures in PM's own documents (`pictures.rs`, I-15), which are files in the vault under these
    // names: when each came, and since when no document has it. One new table, no backfill: a file without
    // a row is given one. An older PM must not open the store: it would leave the folder behind when the
    // vault's key changes.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE pictures (
        name          TEXT PRIMARY KEY,
        added_at      TEXT NOT NULL,
        unused_since  TEXT
    ) WITHOUT ROWID;
    "#,
    // v109: who a task is for, or about (`task_people.rs`, #1506). Beside the task and not a column of it, so
    // that nothing that hands out a task hands out a person (I-40). One new table, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE task_people (
        task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        person_id  INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (task_id, person_id)
    ) WITHOUT ROWID;
    CREATE INDEX idx_task_people_person ON task_people(person_id);
    "#,
    // v110: finds the mail with somebody by their addresses (`mail/store/with.rs`, I-47). It holds all that is
    // read for it, so that a large mailbox isn't read from end to end, texts and all, for each person that is
    // opened. One index, nothing else.
    //
    // To renumber: as v88, but its own test finds it by the index's name.
    r#"
    CREATE INDEX idx_mail_messages_with
        ON mail_messages(received_at, from_address, recipients, folder_id, thread, message_id);
    "#,
    // v111: how often the user wants to be in touch with somebody (#1689, `people/in_touch.rs`, the only code
    // that reads or writes them). NULL for everybody until the user says so, so no backfill.
    //
    // To renumber: this heading and the count pin in `connector_sources_lands_with_defaults`. Its own test
    // finds it by the column's name.
    r#"
    ALTER TABLE people ADD COLUMN touch_every TEXT;    -- in_touch::Every, an ISO 8601 period: 'P6W'
    ALTER TABLE people ADD COLUMN touch_since TEXT;    -- the day that was chosen
    ALTER TABLE people ADD COLUMN touch_snoozed TEXT;  -- "Later": not before this day, NULL = not put off
    "#,
    // v112: what a mod lets the assistant know of its things, and the changes the person said yes to that the mod
    // has yet to make (`mods::things`), with how far such a change has come in the assistant's own record
    // (`assistant::changes`). One new table, and a column that is NULL for every change PM makes itself.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE mod_things (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,  -- assistant_changes.target_id, so never given out twice
        mod_id      TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
        thing       TEXT NOT NULL,                      -- the mod's own id for it
        title       TEXT NOT NULL,
        day         TEXT,                               -- YYYY-MM-DD, NULL for a thing without one
        is_next     INTEGER NOT NULL DEFAULT 0,         -- 1 = day is when it comes up next, not a day of its own
        fixed       INTEGER NOT NULL DEFAULT 0,         -- 1 = nobody but the mod moves its day
        paused      INTEGER,                            -- NULL = it can't be paused
        want_day    TEXT,                               -- what the mod is asked to make of it, NULL = nothing
        want_paused INTEGER,
        UNIQUE (mod_id, thing)
    );
    ALTER TABLE assistant_changes ADD COLUMN carried TEXT;  -- NULL = PM made it; waits, made, moved, gone
    "#,
    // v113: the documents of PM's own that stay in step with a file in the cloud (`connected_edit::linked`,
    // I-63), as both were when they last said the same. By the file's id and not the document's number,
    // which a Rebuild can give anew. One new table, no backfill. An older PM must not open the store: it
    // would let such a document be changed and say nothing of it to the file.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE document_links (
        source_id     TEXT PRIMARY KEY,         -- the file, as `documents.source_id` names it
        kind          TEXT NOT NULL,
        mark          TEXT NOT NULL,            -- names that version of it
        page          BLOB NOT NULL,            -- its paragraphs, packed
        base_at       TEXT NOT NULL,            -- when it was read
        body          BLOB NOT NULL,            -- PM's text then, packed
        content_hash  TEXT NOT NULL,            -- what the document's was with it
        pictures      TEXT NOT NULL,            -- which picture there is which in the vault
        seen          TEXT,                     -- what the provider called the version looked at last
        looked_at     TEXT,
        why           TEXT,                     -- why PM can't reach it
        made_at       TEXT NOT NULL
    );
    "#,
    // v114: lists kept somewhere else whose rows are milestones here (`tracked/`, where the rules are). Two new
    // tables and nothing else: a milestone has had its `source_type` and `external_id` since v42. The second is
    // there because a sheet has no id for a row, so PM has to know what each one was to find it again.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE tracked_sources (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        source_type TEXT NOT NULL CHECK (source_type IN ('sheets', 'notion')),
        source_id   TEXT NOT NULL,                  -- assistant::source::key_of, or the data source's id
        part        TEXT NOT NULL DEFAULT '',       -- the sheet's tab
        name        TEXT NOT NULL,
        project     TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE,
        mapping     TEXT NOT NULL,                  -- JSON: tracked::columns::Mapping
        columns     TEXT NOT NULL DEFAULT '[]',     -- JSON: their names at the last reading
        sync_mode   TEXT NOT NULL DEFAULT 'read_only' CHECK (sync_mode IN ('read_only', 'two_way')),
        version     TEXT,                           -- the source's word for what was read last
        read_at     TEXT,
        tried_at    TEXT,
        error       TEXT,
        created_at  TEXT NOT NULL,
        UNIQUE (source_type, source_id, part)
    );
    CREATE INDEX idx_tracked_sources_project ON tracked_sources(project);
    CREATE TABLE tracked_rows (
        source_id   INTEGER NOT NULL REFERENCES tracked_sources(id) ON DELETE CASCADE,
        external_id TEXT NOT NULL,                  -- the milestone's
        place       INTEGER NOT NULL,
        marks       TEXT NOT NULL,                  -- a mark per cell (tracked::same_row::mark)
        title       TEXT NOT NULL,                  -- this and the next three: what the row said
        status      TEXT,
        due         TEXT,
        project     TEXT,
        made        INTEGER NOT NULL,               -- it has had a milestone
        gone_at     TEXT,                           -- it isn't in the list any more
        PRIMARY KEY (source_id, external_id)
    ) WITHOUT ROWID;
    "#,
    // v115: how to join an event's meeting by phone (`calendar::DialIn`, #1493), as JSON. Derived like the
    // rest of the row: NULL until the next sync reads the event again, and for a meeting without a number.
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE calendar_events ADD COLUMN dial_in TEXT;
    "#,
    // v116: whose a Google birthday is (`calendar::SpecialDate`, #1722), as JSON: what kind of day, and the
    // contact it was taken from. Derived like the rest of the row: NULL until the next sync reads the event
    // again, and for every other event. The index finds the few there are among years of events.
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE calendar_events ADD COLUMN special_date TEXT;
    CREATE INDEX idx_calendar_events_special ON calendar_events(calendar_id, uid)
        WHERE special_date IS NOT NULL;
    "#,
    // v117: who made a document's text out of its file (`readers.rs`, #1703). One column; empty for every
    // document there is, which means not known.
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE documents ADD COLUMN read_by TEXT;
    "#,
    // v118: photos and scans in connected accounts and watched folders that were looked at and have no text
    // (`file_reading.rs`, #1704), so that they aren't fetched and looked at every time. Only hashes, which
    // stay when an account goes. One new table, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE looks_without_text (
        look TEXT PRIMARY KEY                       -- of the file's address, its version and who looked
    ) WITHOUT ROWID;
    "#,
    // v119: the links the person saved (`saved_links/`, #1691): which document has which link, so that the
    // same one isn't kept twice. What the link says is in the document, and nothing of it here.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE saved_links (
        id         TEXT PRIMARY KEY,      -- random, so that it can mean the same on another device
        url        TEXT NOT NULL UNIQUE,  -- as `saved_links::link` writes it: one address for one thing
        came_from  TEXT NOT NULL,         -- 'paste', 'share' or 'browser'
        document   TEXT NOT NULL,         -- documents.source_id; the document may be gone
        saved_at   INTEGER NOT NULL       -- unix seconds
    );
    "#,
    // v120: moods from the export of an app that logs them (`health/moods.rs`, I-51, #1729), and which of five
    // steps the person said each of their moods is. They go with their source. Two new tables and an index, no
    // backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE mood_entries (
        id          TEXT PRIMARY KEY,           -- random, so that it can mean the same on another device
        source      TEXT NOT NULL REFERENCES health_sources(id) ON DELETE CASCADE,
        day         TEXT NOT NULL,              -- YYYY-MM-DD, when it was felt, by the person's clock
        time        TEXT,                       -- HH:MM; NULL = the app gives only a day
        name        TEXT NOT NULL,              -- the person's word for the mood
        step        INTEGER NOT NULL,           -- 1 the lowest to 5 the best
        activities  TEXT NOT NULL,              -- JSON, a list of names
        title       TEXT,
        note        TEXT,
        added_at    INTEGER NOT NULL            -- unix seconds, when PM first had it: not when it was felt
    );
    CREATE INDEX idx_mood_entries_day ON mood_entries(source, day);
    CREATE TABLE mood_names (
        source      TEXT NOT NULL REFERENCES health_sources(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        step        INTEGER NOT NULL,
        PRIMARY KEY (source, name)
    ) WITHOUT ROWID;
    "#,
    // v121: moods entered in PM itself (`health/diary.rs`, I-51): what a day can be given, and the words for the
    // five steps. The entries are rows of v120's `mood_entries` with the source `pm`; their `activities` are ids
    // of this table, and their `name` is empty, because the word is the step's. PM's own groups and activities are
    // in the code, and have a row only for what the person changed. Three new tables, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE mood_groups (
        id          TEXT PRIMARY KEY,           -- random, or PM's own: the same on every device
        name        TEXT,                       -- NULL = PM's own, in PM's language
        ordinal     INTEGER NOT NULL,
        hidden      INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID;
    CREATE TABLE mood_activities (
        id          TEXT PRIMARY KEY,           -- as above, and what an entry holds
        group_id    TEXT NOT NULL,              -- of `mood_groups`, or one of PM's own that has no row
        name        TEXT,                       -- NULL = PM's own, in PM's language
        ordinal     INTEGER NOT NULL,
        hidden      INTEGER NOT NULL DEFAULT 0, -- no longer offered; the days that have it still say it
        was         TEXT                        -- its word in the files of the app it came from
    ) WITHOUT ROWID;
    CREATE TABLE mood_words (
        step        INTEGER PRIMARY KEY,        -- 1 the lowest to 5 the best
        name        TEXT NOT NULL
    );
    "#,
    // v122: the person's own places (`your_places.rs`, #1707, I-60): home, work and what else they gave a name.
    // Truth, and nowhere else. One new table, no backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE own_places (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        kind       TEXT NOT NULL CHECK (kind IN ('home', 'work', 'other')),
        lat        REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
        lon        REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
        exact      TEXT NOT NULL CHECK (exact IN ('spot', 'postcode', 'town')),
        source     TEXT NOT NULL,                    -- 'you', or the id of the mod that offered it
        confirmed  INTEGER NOT NULL,                 -- 0 = PM noticed it, and the person hasn't said yes yet
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    "#,
    // v123: two people who were merged, as they were before, so that they can be taken apart for 30 days
    // (#1725, `people/apart.rs`, the only code that reads or writes it). It goes with whoever stayed.
    //
    // To renumber: as v106. Its own test finds it by the table's name.
    r#"
    CREATE TABLE person_merges (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        survivor_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        merged_at   TEXT NOT NULL,                   -- an instant, ISO UTC
        step        TEXT NOT NULL                    -- JSON people::merge::UndoStep: both, before and after
    );
    CREATE INDEX idx_person_merges_survivor ON person_merges(survivor_id);
    "#,
    // v124: the photos of contacts (#1725, `people/photos.rs`, the only code that reads or writes them), each a
    // small copy PM made. A row without a picture says that PM looked and there was none. No backfill.
    //
    // To renumber: as v106. Its own test finds it by the table's name.
    r#"
    CREATE TABLE person_photos (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id   INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        provider    TEXT NOT NULL,              -- as in person_sources, like the next two
        account     TEXT NOT NULL DEFAULT '',
        external_id TEXT NOT NULL,
        version     TEXT,                       -- the contact's, when PM looked; another one is a reason to look
        mark        TEXT,                       -- names the picture there, so that the same is fetched once
        changed_at  TEXT NOT NULL,              -- when the picture last became another one, ISO UTC
        -- Last, and the larger one after the smaller: reading what stands behind a picture reads the picture.
        small       BLOB,                       -- JPEG, at most photos::SMALL each way
        picture     BLOB,                       -- the same, at most photos::LARGE
        UNIQUE (person_id, provider, account, external_id)
    );
    "#,
    // v125: the formatting of a person's notes (#1725, `people/note_blocks.rs`), beside the plain words in
    // `notes`, which everything else goes on reading. NULL is a note without any, so no backfill.
    //
    // To renumber: as v106. Its own test finds it by the column's name.
    r#"
    ALTER TABLE people ADD COLUMN note_blocks TEXT;    -- JSON [people::note_blocks::NoteBlock]
    "#,
    // v126: a preference grows into a memory (`preferences.rs`, #1714, I-61): what sort of thing it is, whom of
    // the contacts it is about, the first day it holds, the record whose place it took, and the line in a chat
    // it was said in. Everything from before is a preference that says none of this, and stays word for word.
    //   * The links go NULL with what they point to: a memory outlives its chat, and the contact.
    //   * `source` loses its default. A writer that doesn't say where a memory comes from is refused, and no
    //     longer taken for the person. A text-patch, as v28: nothing but the stored CREATE TABLE changes.
    //   * It has an id for every device from here on, as v100's four (I-54).
    //
    // A later step that ALTERs `preferences` in the same run needs `writable_schema = RESET` first (v17's note).
    //
    // To renumber: as v88.
    r#"
    ALTER TABLE preferences ADD COLUMN kind TEXT NOT NULL DEFAULT 'preference'
        CHECK (kind IN ('preference','fact','decision','plan'));
    ALTER TABLE preferences ADD COLUMN person_id INTEGER REFERENCES people(id) ON DELETE SET NULL;
    ALTER TABLE preferences ADD COLUMN starts_on TEXT;     -- YYYY-MM-DD; NULL = since it was said
    ALTER TABLE preferences ADD COLUMN replaces INTEGER REFERENCES preferences(id) ON DELETE SET NULL;
    ALTER TABLE preferences ADD COLUMN conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL;
    ALTER TABLE preferences ADD COLUMN message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL;
    CREATE INDEX idx_preferences_person       ON preferences(person_id);
    CREATE INDEX idx_preferences_replaces     ON preferences(replaces);
    CREATE INDEX idx_preferences_conversation ON preferences(conversation_id);
    CREATE INDEX idx_preferences_message      ON preferences(message_id);
    INSERT INTO sync_ids(kind, key, uid)
        SELECT 'memory', CAST(id AS TEXT), lower(hex(randomblob(16))) FROM preferences;
    INSERT INTO sync_marks(kind, uid, field, at, turn)
        SELECT i.kind, i.uid, '', x.updated_at, (SELECT COALESCE(MAX(turn), 0) + 1 FROM sync_marks)
          FROM sync_ids i JOIN preferences x ON i.kind = 'memory' AND x.id = CAST(i.key AS INTEGER);
    PRAGMA writable_schema = ON;
    UPDATE sqlite_master
       SET sql = replace(sql, 'NOT NULL DEFAULT ''user''  CHECK (source', 'NOT NULL CHECK (source')
     WHERE type = 'table' AND name = 'preferences';
    PRAGMA writable_schema = OFF;
    "#,
    // v127: whether the person has seen what PM saved without asking (`changes::unseen`, #1715). Truth.
    r#"
    ALTER TABLE assistant_changes ADD COLUMN unseen INTEGER NOT NULL DEFAULT 0;
    "#,
    // v128: what was typed in the document editor and not saved (`document_drafts.rs`). One new table, no
    // backfill.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE document_drafts (
        id          TEXT PRIMARY KEY,               -- random, the editor's
        document_id INTEGER UNIQUE REFERENCES documents(id) ON DELETE SET NULL,  -- NULL: of its own
        vault_path  TEXT,                           -- finds the document again when a Rebuild renumbers them
        title       TEXT NOT NULL,                  -- as its box has it
        renamed     INTEGER NOT NULL,               -- and that is another than the document's
        project     TEXT,                           -- NULL: where the document is filed
        form        TEXT NOT NULL,                  -- document_drafts::Form
        mark        TEXT,                           -- the version of the document it was typed on
        body        BLOB NOT NULL,                  -- zstd
        typed_at    TEXT NOT NULL
    );
    "#,
    // v129: calendar changes made without a connection (#1723, INVARIANTS.md I-62), at most one for each
    // event: what the person did (`commands::calendar_edit::waiting::kept::What`), with the copy it was
    // made on, and the row PM showed before it. It may be the only copy of what somebody wrote, so nothing
    // takes a row along: an account that is disconnected leaves it. And the saves of the last ten minutes
    // (the recent writes of the write core), so that a restart doesn't put an older version back on screen.
    //
    // To renumber: as v88.
    r#"
    CREATE TABLE calendar_waiting (
        id          TEXT PRIMARY KEY,
        rev         INTEGER NOT NULL,           -- up with every change to it
        event_id    TEXT NOT NULL UNIQUE,       -- the calendar row it is about; a new event's, before it is sent
        calendar_id TEXT NOT NULL,
        what        TEXT NOT NULL,              -- kept::What, as JSON
        before      TEXT,                       -- the row as the service last had it, as JSON
        made_at     TEXT NOT NULL,
        agreed_at   TEXT NOT NULL,              -- when the person last said to send it
        state       TEXT NOT NULL,              -- waiting | asks
        asks        TEXT NOT NULL,              -- kept::Asks, as JSON
        tried_at    TEXT
    );
    CREATE TABLE calendar_just_saved (
        calendar_id TEXT NOT NULL,
        row_id      TEXT NOT NULL,
        what        TEXT NOT NULL,              -- reconcile::Entry, as JSON
        saved_at    INTEGER NOT NULL,           -- unix seconds
        PRIMARY KEY (calendar_id, row_id)
    ) WITHOUT ROWID;
    "#,
];

/// The newest store this build can open, which is also what it makes of any store it opens.
pub(crate) const fn newest_store() -> usize {
    MIGRATIONS.len()
}

/// Whether a store at `stored` is one this build can open: at or below the migrations it knows.
///
/// A higher version was written by a newer PM, whose later migrations this build has never seen
/// and may not survive (the v61 `doc_layout` drop and the Pinboard move are the first such breaks),
/// so it must be refused rather than opened as if current. A negative one is a version no PM writes, and
/// untouched is the only safe answer for a schema this build can't name either. Pure, so the gate
/// is pinned without a store.
fn opens_here(stored: i64, known: usize) -> bool {
    usize::try_from(stored).is_ok_and(|v| v <= known)
}

/// The refusal for a store a newer PM wrote (INVARIANTS.md I-28). A typed fault, so every recovery
/// surface can tell it apart from a wrong key or a damaged file and offer nothing destructive: the
/// store is healthy, it just needs the newer build.
fn newer_store_fault() -> crate::error::Error {
    crate::error::Error::Vault(crate::error::VaultFault {
        code: crate::error::VaultFaultCode::NewerStore,
        op: "open the vault's database".into(),
        path: None,
        message: super::NEWER_STORE_MSG.into(),
    })
}

pub fn run(conn: &Connection) -> Result<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    // Before anything writes: a refused store is left exactly as it was found.
    if !opens_here(current, MIGRATIONS.len()) {
        return Err(newer_store_fault());
    }
    let mut version = current as usize;
    while version < MIGRATIONS.len() {
        // Each step is atomic: the DDL and its `user_version` bump commit together,
        // so a mid-batch failure rolls the whole step back rather than leaving
        // half-applied schema that bricks the next startup. (Migrations stay
        // additive — rule #3 — so a rollback only loses the failed step's changes.)
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(MIGRATIONS[version])?;
        tx.pragma_update(None, "user_version", (version + 1) as i64)?;
        tx.commit()?;
        version += 1;
    }
    // A `writable_schema` text-patch (v17's importance-CHECK relaxation and its siblings) edits the
    // stored schema without bumping the schema cookie, so this connection would keep compiling the OLD
    // constraint into prepared statements. If any migration ran, bump the cookie once to force a
    // reparse so the relaxed CHECK takes effect immediately (harmless when no writable_schema edit was
    // involved). NOTE: a migration that must ALTER a just-writable_schema-patched table in the same run
    // can't wait for this end-of-run bump — it emits `PRAGMA writable_schema=RESET;` at its own top to
    // reload the stale schema first (v37 does exactly this, to ADD COLUMNs to the v36-patched usage_log).
    // Mid-loop reparsing HERE is wrong: a schema-cookie bump disturbs the still-settling schema on a
    // teardown-then-remigrate path (the db-ladder tests) — RESET does not (no page-1 write) — so this
    // stays a single end-of-run bump.
    if version as i64 != current {
        let cookie: i64 = conn.query_row("PRAGMA schema_version", [], |r| r.get(0))?;
        conn.execute_batch(&format!(
            "PRAGMA writable_schema=ON; PRAGMA schema_version={}; PRAGMA writable_schema=OFF;",
            cookie + 1
        ))?;
    }
    Ok(())
}

/// Test-only: apply exactly the first `n` migrations (versions 1..=n) from the real `MIGRATIONS`,
/// so a test can start from the genuine historical schema rather than a teardown of the current one.
#[cfg(test)]
pub(super) fn apply_through(conn: &Connection, n: usize) -> Result<()> {
    for (i, sql) in MIGRATIONS.iter().take(n).enumerate() {
        conn.execute_batch(sql)?;
        conn.pragma_update(None, "user_version", (i + 1) as i64)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    /// Every existing index-only document comes out of the v54 upgrade with EXACTLY ONE location —
    /// and everything else comes out with none.
    ///
    /// This is the property the whole PR rests on. Every connector's known set now reads
    /// `document_locations` and nothing else, so a document the backfill misses is invisible to its
    /// connector: the next sync sees a file it has no record of, ingests it again, and the user's
    /// library quietly doubles on upgrade. Replays the real ladder — drop back to v53, seed the
    /// shapes an installed store actually holds, then run v54 for real.
    #[test]
    fn the_upgrade_gives_every_indexed_document_exactly_one_location() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        crate::marks::stop(&conn);
        conn.execute_batch(
            "ALTER TABLE project_milestones DROP COLUMN status_changed_at;
             ALTER TABLE project_milestones DROP COLUMN in_progress_quiet_until;
             DROP INDEX idx_documents_version_key;
             DROP INDEX idx_documents_replaced_by;
             ALTER TABLE documents DROP COLUMN version_key;
             DROP TABLE looks_without_text;
             ALTER TABLE documents DROP COLUMN read_by;
             ALTER TABLE documents DROP COLUMN replaced_by;
             ALTER TABLE documents DROP COLUMN written_by;
             ALTER TABLE preferences DROP COLUMN ends_on;
             DROP INDEX idx_preferences_person;
             DROP INDEX idx_preferences_replaces;
             DROP INDEX idx_preferences_conversation;
             DROP INDEX idx_preferences_message;
             ALTER TABLE preferences DROP COLUMN kind;
             ALTER TABLE preferences DROP COLUMN person_id;
             ALTER TABLE preferences DROP COLUMN starts_on;
             ALTER TABLE preferences DROP COLUMN replaces;
             ALTER TABLE preferences DROP COLUMN conversation_id;
             ALTER TABLE preferences DROP COLUMN message_id;
             DROP TABLE event_projects;
             DROP TABLE mail_tidying_mails;
             DROP TABLE mail_tidying;
             DROP TABLE mail_tidy_left;
             DROP TABLE document_links;
             DROP TABLE document_drafts;
             DROP TABLE calendar_waiting;
             DROP TABLE calendar_just_saved;
             DROP TABLE document_edits;
             DROP TABLE document_versions;
             DROP TABLE link_asks;
             DROP TABLE link_kinds;
             DROP TABLE link_peers;
             DROP TABLE link_me;
             DROP TABLE sync_clashes;
             DROP TABLE sync_aliases;
             DROP INDEX idx_mail_messages_with;
             ALTER TABLE people DROP COLUMN note_blocks;
             DROP TABLE person_photos;
             DROP TABLE person_merges;
             DROP TABLE task_people;
             DROP TABLE health_files;
             DROP TABLE tracked_rows;
             DROP TABLE tracked_sources;
             DROP TABLE filing_answers;
             DROP TABLE saved_links;
             DROP TABLE own_places;
             ALTER TABLE corrections DROP COLUMN model;
             ALTER TABLE document_proposals DROP COLUMN pipeline_version;
             ALTER TABLE document_proposals DROP COLUMN known_project;
             ALTER TABLE document_proposals DROP COLUMN folder_filed;
             ALTER TABLE document_proposals DROP COLUMN folder_same;
             DROP TABLE sync_marks;
             DROP TABLE sync_ids;
             DROP TABLE file_copies;
             DROP TABLE mood_entries;
             DROP TABLE mood_names;
             DROP TABLE mood_groups;
             DROP TABLE mood_activities;
             DROP TABLE mood_words;
             DROP TABLE health_records;
             DROP TABLE health_days;
             DROP TABLE health_sources;
             DROP TABLE record_asked_steps;
             DROP TABLE record_asked;
             DROP TABLE record_events;
             DROP TABLE record_runs;
             DROP TABLE record_days;
             DROP TABLE mail_ruled;
             DROP TABLE mail_rules;
             ALTER TABLE mail_filings DROP COLUMN by_rule;
             DROP TABLE mail_tagged;
             DROP TABLE mail_tags;
             DROP TABLE mail_not_waiting;
             DROP INDEX idx_mail_messages_thread;
             ALTER TABLE mail_messages DROP COLUMN thread;
             DROP TABLE mail_draft_files;
             DROP TABLE mail_drafts;
             DROP TABLE event_people;
             DROP TABLE event_reminders;
             DROP TABLE person_distinct_pairs;
             DROP TABLE person_projects;
             DROP TABLE meet_prompt_answers;
             DROP TABLE interaction_people;
             DROP TABLE interactions;
             DROP TABLE person_sources;
             DROP TABLE label_sources;
             DROP TABLE person_labels;
             DROP TABLE contact_labels;
             DROP TABLE person_details;
             DROP TABLE people;
             DROP TABLE mod_ledger;
             DROP TABLE mod_grants;
             DROP TABLE mod_kv;
             DROP TABLE mod_doc_data;
             DROP TABLE mod_secrets;
             DROP TABLE mod_overlay;
             DROP TABLE mod_focus_lines;
             DROP TABLE mod_things;
             DROP TABLE focus_shown;
             DROP TABLE entry_filings;
             DROP TABLE work_names;
             DROP TABLE watched_entries;
             DROP TABLE watched_documents;
             DROP TABLE watches;
             DROP TABLE ai_reservations;
             DROP TABLE mods;
             DROP TABLE mcp_clients;
             DROP INDEX idx_usage_log_provider_created;
             ALTER TABLE usage_log DROP COLUMN served_provider;
             ALTER TABLE usage_log DROP COLUMN cached_tokens;
             ALTER TABLE usage_log DROP COLUMN cache_write_tokens;
             ALTER TABLE usage_log DROP COLUMN thinking_tokens;
             ALTER TABLE usage_log DROP COLUMN outcome;
             ALTER TABLE usage_log DROP COLUMN cost_note;
             ALTER TABLE usage_log DROP COLUMN mod_id;
             DROP TABLE tasks;
             DROP TABLE task_stacks;
             DROP TABLE document_locations;
             DROP TABLE document_shapes;
             DROP TABLE mail_filings;
             DROP TABLE mail_labels;
             DROP TABLE mail_messages;
             DROP TABLE chunk_words;
             DROP TABLE document_texts;
             DROP TABLE pictures;
             DROP TABLE mail_folders;
             DROP TABLE assistant_exchanges;
             DROP TABLE assistant_changes;
             DROP TABLE assistant_batches;
             ALTER TABLE documents DROP COLUMN source_folder_path;
             ALTER TABLE calendar_events DROP COLUMN etag;
             ALTER TABLE calendar_events DROP COLUMN event_type;
             ALTER TABLE calendar_events DROP COLUMN organizer_self;
             ALTER TABLE calendar_events DROP COLUMN locked;
             ALTER TABLE calendar_events DROP COLUMN guests_can_modify;
             ALTER TABLE calendar_events DROP COLUMN series_id;
             ALTER TABLE calendar_events DROP COLUMN original_start;
             ALTER TABLE calendar_events DROP COLUMN color_id;
             ALTER TABLE calendar_events DROP COLUMN event_label_id;
             ALTER TABLE calendar_events DROP COLUMN start_zone;
             ALTER TABLE calendar_events DROP COLUMN end_zone;
             ALTER TABLE calendar_events DROP COLUMN dial_in;
             DROP INDEX idx_calendar_events_special;
             ALTER TABLE calendar_events DROP COLUMN special_date;
             ALTER TABLE calendars DROP COLUMN access_role;
             ALTER TABLE calendars DROP COLUMN time_zone;
             ALTER TABLE calendars DROP COLUMN default_reminders;
             ALTER TABLE calendars DROP COLUMN conference_types;
             ALTER TABLE calendars DROP COLUMN data_owner;
             ALTER TABLE calendars DROP COLUMN event_labels;
             ALTER TABLE projects DROP COLUMN archived_at;
             DROP TABLE icloud_calendar_objects;
             DROP TABLE icloud_calendar_state;
             PRAGMA user_version = 53;
             INSERT INTO documents(vault_path, title, content_hash, project, source_type,
                 source_id, source_state, external_ref, source_content_hash)
             VALUES ('idx://gdrive:a@x.com:f1','A','h1','Unsorted','index_only',
                     'gdrive:a@x.com:f1','ok','/Reports/q3.docx','sh1'),
                    ('idx://local:k1:f2','B','h2','Unsorted','index_only',
                     'local:k1:f2','source_missing','/home/b.md','sh2'),
                    -- a vault import, a chat, and a PROMOTED Drive file: none of these is a place a
                    -- connector found a file, and a location row for any of them would put it back
                    -- into a known set it has no business being in.
                    ('c.md','C','h3','Unsorted','vault',NULL,'ok',NULL,NULL),
                    ('d.md','D','h4','Unsorted','chat','chat:7','ok',NULL,NULL),
                    ('e.md','E','h5','Unsorted','spreadsheet','gdrive:a@x.com:f9','ok',NULL,NULL);",
        )
        .unwrap();
        super::run(&conn).unwrap();

        let rows: Vec<(String, String, Option<String>, Option<String>)> = {
            let mut stmt = conn
                .prepare(
                    "SELECT source_id, source_state, external_ref, source_content_hash \
                     FROM document_locations ORDER BY source_id",
                )
                .unwrap();
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .unwrap()
                .collect::<std::result::Result<_, _>>()
                .unwrap()
        };
        assert_eq!(
            rows,
            vec![
                (
                    "gdrive:a@x.com:f1".to_string(),
                    "ok".to_string(),
                    Some("/Reports/q3.docx".to_string()),
                    Some("sh1".to_string())
                ),
                (
                    "local:k1:f2".to_string(),
                    // The state travels too: a file already flagged gone must not come back as
                    // healthy and be re-offered as a live pointer.
                    "source_missing".to_string(),
                    Some("/home/b.md".to_string()),
                    Some("sh2".to_string())
                ),
            ],
            "one location per index-only document, and none for anything else"
        );

        // Idempotent by construction — the ladder never re-runs a step, but a document that somehow
        // gained two anchor rows would break the UNIQUE the reconcile keys on.
        let dupes: i64 = conn
            .query_row(
                "SELECT count(*) FROM (SELECT source_id FROM document_locations \
                 GROUP BY source_id HAVING count(*) > 1)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(dupes, 0);

        // The replay ran v61 too, over a store holding documents: the marker is there.
        assert_eq!(marker(&conn).as_deref(), Some("1"));
        // And v62: these documents carry no `note:` source id and the store holds no board.
        assert_eq!(pinboard_markers(&conn), (None, None));
    }

    /// A store with the people schema, foreign keys ON as every real connection has them, and a
    /// project to link people to. Plain SQL only, so this test does not depend on the people module.
    fn people_store() -> (tempfile::TempDir, rusqlite::Connection) {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let fk: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1, "the cascades below only fire with foreign keys on");
        (dir, conn)
    }

    /// v63 creates all eleven address-book tables on a fresh store.
    #[test]
    fn v63_creates_the_eleven_people_tables() {
        let (_d, conn) = people_store();
        for table in [
            "people",
            "person_details",
            "contact_labels",
            "person_labels",
            "label_sources",
            "person_sources",
            "interactions",
            "interaction_people",
            "meet_prompt_answers",
            "person_projects",
            "person_distinct_pairs",
        ] {
            assert!(has_table(&conn, table), "{table} exists after v63");
        }
    }

    /// Deleting a person takes their details, labels, timeline entries and project links with them,
    /// but only unlinks a source row (so a purge can leave a tombstone); deleting a project unlinks
    /// its people and keeps them.
    #[test]
    fn the_people_foreign_keys_cascade_where_they_should() {
        let (_d, conn) = people_store();
        conn.execute_batch(
            "INSERT INTO projects(name) VALUES ('Atlas');
             INSERT INTO people(uid, display_name) VALUES ('00000000000000000000000000000001', 'Eve Example');
             INSERT INTO people(uid, display_name) VALUES ('00000000000000000000000000000002', 'Finn Example');
             INSERT INTO person_details(person_id, kind, value) VALUES (1, 'email', 'eve@example.com');
             INSERT INTO contact_labels(uid, name, name_key) VALUES ('00000000000000000000000000000010', 'Friends', 'friends');
             INSERT INTO person_labels(person_id, label_id) VALUES (1, 1);
             INSERT INTO interactions(kind, on_date) VALUES ('met', '2026-01-02');
             INSERT INTO interaction_people(interaction_id, person_id) VALUES (1, 1);
             INSERT INTO person_projects(person_id, project_name) VALUES (1, 'Atlas');
             INSERT INTO person_projects(person_id, project_name) VALUES (2, 'Atlas');
             INSERT INTO person_sources(person_id, provider, external_id) VALUES (1, 'vcard', 'x1');",
        )
        .unwrap();

        conn.execute("DELETE FROM people WHERE id = 1", []).unwrap();

        for (what, sql) in [
            ("details", "SELECT COUNT(*) FROM person_details"),
            ("person labels", "SELECT COUNT(*) FROM person_labels"),
            (
                "interaction links",
                "SELECT COUNT(*) FROM interaction_people",
            ),
        ] {
            assert_eq!(count(&conn, sql), 0, "{what} go with the person");
        }
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM person_projects WHERE person_id = 1"
            ),
            0,
            "project links go with the person"
        );
        assert_eq!(
            count(&conn, "SELECT COUNT(*) FROM contact_labels"),
            1,
            "the label itself stays"
        );
        assert_eq!(
            count(&conn, "SELECT COUNT(*) FROM interactions"),
            1,
            "the timeline entry itself stays"
        );
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM person_sources WHERE person_id IS NULL AND external_id = 'x1'"
            ),
            1,
            "the source row survives with no person"
        );

        conn.execute("DELETE FROM projects WHERE name = 'Atlas'", [])
            .unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_projects"), 0);
        assert_eq!(
            count(&conn, "SELECT COUNT(*) FROM people"),
            1,
            "deleting a project keeps its people"
        );
    }

    /// A source row's (provider, account, external_id) is unique only once it has an id: any number
    /// of pending creates and ID-less file cards may coexist, but a repeat of a real id is refused.
    #[test]
    fn the_partial_unique_indexes_allow_many_null_ids_and_refuse_a_repeat() {
        let (_d, conn) = people_store();
        conn.execute_batch(
            "INSERT INTO people(uid, display_name) VALUES ('00000000000000000000000000000001', 'Gus Example');
             INSERT INTO contact_labels(uid, name, name_key) VALUES ('00000000000000000000000000000010', 'Work', 'work');",
        )
        .unwrap();

        for _ in 0..2 {
            conn.execute(
                "INSERT INTO person_sources(person_id, provider, account) VALUES (1, 'google', 'a@example.com')",
                [],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id) \
             VALUES (1, 'google', 'a@example.com', 'people/c1')",
            [],
        )
        .unwrap();
        assert!(
            conn.execute(
                "INSERT INTO person_sources(person_id, provider, account, external_id) \
                 VALUES (1, 'google', 'a@example.com', 'people/c1')",
                [],
            )
            .is_err(),
            "the same Google id twice on one account is refused"
        );
        conn.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id) \
             VALUES (1, 'google', 'b@example.com', 'people/c1')",
            [],
        )
        .unwrap();

        // Labels: the key is (label, provider, account), the id index covers real ids only.
        conn.execute(
            "INSERT INTO contact_labels(uid, name, name_key) VALUES ('00000000000000000000000000000011', 'Club', 'club')",
            [],
        )
        .unwrap();
        for label in [1, 2] {
            conn.execute(
                "INSERT INTO label_sources(label_id, provider, account) VALUES (?1, 'google', 'a@example.com')",
                [label],
            )
            .unwrap();
        }
        conn.execute(
            "UPDATE label_sources SET external_id = 'contactGroups/g1' WHERE label_id = 1",
            [],
        )
        .unwrap();
        assert!(
            conn.execute(
                "UPDATE label_sources SET external_id = 'contactGroups/g1' WHERE label_id = 2",
                [],
            )
            .is_err(),
            "two labels cannot be the same Google group"
        );
    }

    /// A freshly-opened store reaches the latest `user_version` and carries the v14 connector
    /// registry with its documented defaults — the table 4A's Drive connector writes account state to.
    #[test]
    fn connector_sources_lands_with_defaults() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            version,
            super::MIGRATIONS.len() as i64,
            "every migration applied"
        );
        assert_eq!(
            version, 129,
            "migration count pin (connector registry is v14; usage cost_usd is v15; \
             semantic-map doc_layout is v16; importance 'archive' level is v17; \
             multi-provider calendar foundation is v18; shared-drive access relation is v19; \
             project milestones is v20; project active-date + manual priority is v21; \
             photo ingestion table is v22; chat ingestion foundation is v23; \
             chat per-chunk provenance + timestamp is v24; rolling chat summary is v25; \
             last-turn prompt size for the context meter is v26; chat title provenance is v27; \
             chat preference source + extraction cursor is v28; \
             Drive parent-folder tag + normalized source_account is v29; \
             spreadsheet ingestion table is v30; project activity log is v31; \
             structured flag layer is v32; per-flag instance timestamp (F-18) is v33; \
             per-calendar quiet flag is v34; rebuild pass stamp (#371) is v35; \
             usage_log kind CHECK relaxed for chat housekeeping is v36; \
             usage_log provider/latency/fallback columns (via writable_schema=RESET) is v37; \
             Drive shared-with-me access relation is v38; \
             Review AI-proposal cache is v39; \
             calendar event popup detail columns is v40; \
             preferences.source admits 'imported' is v41; \
             project_milestones status + source_type/external_id is v42; \
             corrections filing-pipeline version stamp is v43; \
             retrieval-relevance feedback capture is v44; \
             calendar work/personal typing is v45; \
             tag registry + M:N project membership is v46; \
             group tags join the registry is v47; \
             whole-library re-tag staging is v48; \
             Rebuild-stable retrieval-feedback identities + answer-time config stamp is v49; \
             documents.reviewed index for the review queue is v50; duplicate-pair dismissals is v51; \n             source-provided author/editor/created/size is v52; \n             per-document PM refresh stamp is v53; \n             every place a document's file lives is v54; \n             which file a location points at is v55; \
             the folder trail above a file is v56; \
             what editing a Google event needs to know is v57; \
             archiving a project is v58; \
             tasks and task_stacks are v59; \
             the mods tables and usage_log.mod_id are v60; \
             the Map's doc_layout drop and its auto-install marker are v61; \
             the Pinboard's existing-user markers are v62; \
             the people address book is v63; \
             the usage detail columns and their index are v64; \
             each mirrored event's own start and end zones are v65; \
             PM's copy of iCloud calendars' event files is v66; \
             an address's pin on the map is v67; labels under labels is v68; \
             the document editor's barrier to older builds is v69; \
             which project a calendar event belongs to is v70; \
             the day a preference ends on is v71; usage_log's web_decide kind is v72; \
             a document marked as replaced by another is v73; \
             when a milestone's progress last changed is v74; \
             what a document looked like before is v75; \
             what the assistant suggested and changed is v76; \
             what was asked in the Focus box is v77; mail is v78; Gmail is v79; \
             which mail was filed where is v80, the lines a mod puts on Focus are v82, \
             what the person watches is v83, which lines Focus showed is v84, \
             who a relation is is v85, usage_log's speech kind is v86, \
             who is coming to an event is v87, mails being written are v88, \
             where new entries of a watched document go is v89, the files of a mail being written are v90, \
             which mails are one conversation is v91, the person's tags on mail are v92, \
             their rules for it are v93, those that run at the provider v94, and tidying an inbox v95, PM's own record v96, what is asked of the assistant v97, health v98, the copies of cloud files v99, what another device has to be told of v100, what is kept of connected files v101, edits that wait and versions v102, the health export files PM keeps v103, how long a mod's line stands on Focus v104, the person's linked devices v105, what became of filing suggestions v106, who wrote a document v107, the pictures in documents v108, who a task is for v109, finding the mail with somebody v110, how often to be in touch with somebody v111, the things of a mod the assistant may move v112, the documents that stay in step with a file v113, lists whose rows are milestones v114, a meeting's phone number v115, whose a Google birthday is v116, which reader made a text v117, the photos without text v118, the links a person saved v119, moods v120, moods entered in PM v121, the person's own places v122, people who were merged v123, the photos of contacts v124, the formatting of somebody's notes v125, and what a memory says beside its words v126, what was saved and not seen yet v127, calendar changes that wait v129)"
        );

        // A minimal insert takes the additive defaults (index_only mode, ok state, NULL cursor).
        conn.execute(
            "INSERT INTO connector_sources(id, provider, service, label) \
             VALUES ('gdrive:a@b.com', 'google', 'drive', 'a@b.com')",
            [],
        )
        .unwrap();
        let (mode, state, cursor): (String, String, Option<String>) = conn
            .query_row(
                "SELECT mode, state, cursor FROM connector_sources WHERE id = 'gdrive:a@b.com'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(mode, "index_only");
        assert_eq!(state, "ok");
        assert_eq!(cursor, None);
    }

    /// Derived indexes a Rebuild can reconstruct from `documents` — safe to clear wholesale.
    const REBUILD_CLEARABLE: &[&str] = &["chunk_vec", "chunks_fts", "chunks"];
    /// Schema-catalog / ephemeral-state tables an UPDATE may touch without a sentinel.
    const UPDATE_METADATA: &[&str] = &["sqlite_master", "sqlite_schema"];
    /// Derived caches a migration may drop: (table, zero-based `MIGRATIONS` index of the ONE entry
    /// that does). A cache nothing reads and nothing refills any more is dead weight, and unlike
    /// user data it holds nothing a Rebuild or a recompute cannot make again. The pairing is the
    /// point: the drop is allowed at that index and nowhere else, so a second drop of the same
    /// table in a later entry, or a drop of any other table, is still refused.
    const RETIRED_DERIVED_CACHES: &[(&str, usize)] = &[("doc_layout", 60)];

    /// Whether `toks` (a lower-cased statement, split on whitespace) is exactly the one drop
    /// [`RETIRED_DERIVED_CACHES`] allows at `index`: `drop table [if exists] <name>`, nothing else.
    /// Strict on purpose: no schema prefix, no quoting, no `CASCADE`, no comma list, so the match
    /// is the table's bare name and cannot be a longer statement that merely starts with it.
    fn retired_drop(toks: &[&str], index: usize) -> bool {
        let name = match toks {
            ["drop", "table", "if", "exists", n] | ["drop", "table", n] => *n,
            _ => return false,
        };
        RETIRED_DERIVED_CACHES.contains(&(name, index))
    }

    /// One SQL statement out of a migration, with whether a `guard:allow` sentinel preceded it.
    #[derive(Debug)]
    struct Stmt {
        /// Whitespace-normalised, comments stripped. Original case, for the failure message.
        text: String,
        armed: bool,
    }

    /// Split a migration into statements on `;`, dropping `--` comments and remembering whether a
    /// `guard:allow` sentinel preceded each one.
    ///
    /// The guard used to scan LINES, which left two holes an author could fall into without ever
    /// meaning to: a statement that wraps onto a second line was only ever inspected by its first
    /// line, and two statements sharing one line meant only the first was inspected at all — so
    /// `CREATE TABLE …; DELETE FROM documents;` on one line read as a harmless CREATE.
    ///
    /// Quote-aware, because a `;` inside a string literal does not end a statement. It does NOT
    /// understand trigger bodies (`BEGIN … END;` holds its own semicolons), which is why
    /// [`rule3_violation`] rejects `CREATE TRIGGER` outright rather than mis-parsing one.
    fn statements(migration: &str) -> Vec<Stmt> {
        let mut out: Vec<Stmt> = Vec::new();
        let mut buf = String::new();
        let mut armed_next = false;
        let mut in_string = false;
        let mut chars = migration.chars().peekable();

        // A comment-only chunk must NOT clear a pending sentinel — that is how a sentinel written
        // on its own line above a statement reaches the statement it is meant to bless.
        fn flush(out: &mut Vec<Stmt>, buf: &mut String, armed: &mut bool) {
            let text = buf.split_whitespace().collect::<Vec<_>>().join(" ");
            buf.clear();
            if text.is_empty() {
                return;
            }
            out.push(Stmt {
                text,
                armed: *armed,
            });
            *armed = false;
        }

        while let Some(ch) = chars.next() {
            if in_string {
                buf.push(ch);
                if ch == '\'' {
                    // `''` is an escaped quote inside a literal, not the end of one.
                    if chars.peek() == Some(&'\'') {
                        buf.push(chars.next().unwrap());
                    } else {
                        in_string = false;
                    }
                }
                continue;
            }
            match ch {
                '\'' => {
                    in_string = true;
                    buf.push(ch);
                }
                '-' if chars.peek() == Some(&'-') => {
                    let mut comment = String::new();
                    for c in chars.by_ref() {
                        if c == '\n' {
                            break;
                        }
                        comment.push(c);
                    }
                    if comment.contains("guard:allow") {
                        armed_next = true;
                    }
                    buf.push(' '); // a comment separates tokens; it never joins them
                }
                ';' => flush(&mut out, &mut buf, &mut armed_next),
                _ => buf.push(ch),
            }
        }
        flush(&mut out, &mut buf, &mut armed_next);
        out
    }

    /// The bare table name out of the token that follows a verb.
    ///
    /// `REPLACE INTO chunk_vec(rowid)` tokenises the table as `chunk_vec(rowid)` — there is no
    /// space before the paren — so a raw token comparison silently fails to match the allow-list
    /// and reports a clearable index as a rule-#3 breach. Schema prefixes and quoted identifiers
    /// are stripped for the same reason: the guard must key on the table, not on how it is spelt.
    fn table_name(token: &str) -> &str {
        let token = token.split('(').next().unwrap_or(token);
        let token = token.rsplit('.').next().unwrap_or(token);
        token.trim_matches(|c| c == '"' || c == '`' || c == '[' || c == ']')
    }

    /// The rule-#3 verdict for one statement: `Some(reason)` when it must not ship.
    ///
    /// Rule #3 is "migrations are additive — never drop or rewrite user data", and this is its only
    /// automated enforcement. Four verbs can breach it, and the exceptions are narrow and principled:
    ///
    ///   * `DELETE FROM` / `REPLACE INTO` / `INSERT OR REPLACE INTO` — all three remove existing
    ///     rows (REPLACE is a delete-then-insert, which is why it belongs here and not with INSERT).
    ///     Allowed only against a rebuild-clearable derived index. **A sentinel never excuses one**:
    ///     user rows are re-keyed with UPDATE, never deleted.
    ///   * `DROP TABLE` and `ALTER … DROP` — table or column loss, never allowed. The one exception
    ///     is a retired derived cache, dropped bare by the one migration that
    ///     [`RETIRED_DERIVED_CACHES`] names for it.
    ///   * `ALTER … RENAME` — the rows survive, but every reader keyed on the old identifier breaks,
    ///     and an identifier rename is a one-way door for anyone already on the old schema.
    ///   * `UPDATE` — allowed against the schema catalogue, against `connector_sources SET cursor`
    ///     (ephemeral sync state, not user data), or with an explicit `guard:allow` sentinel
    ///     covering a *preserving* re-key or a freshly-added-column backfill.
    ///
    /// `ON DELETE CASCADE` inside a `CREATE TABLE` is not a DELETE statement and never trips this:
    /// the verb has to LEAD the statement.
    ///
    /// `index` is the zero-based position in `MIGRATIONS` of the entry the statement came from.
    fn rule3_violation(stmt: &Stmt, index: usize) -> Option<String> {
        let lower = stmt.text.to_ascii_lowercase();
        let toks: Vec<&str> = lower.split_whitespace().collect();
        let first = *toks.first().unwrap_or(&"");

        if lower.starts_with("drop table") {
            if retired_drop(&toks, index) {
                return None;
            }
            return Some("`DROP TABLE` destroys user data".into());
        }
        if first == "alter" && lower.contains(" drop ") {
            return Some("`ALTER TABLE … DROP` loses a column".into());
        }
        if first == "alter" && lower.contains(" rename") {
            return Some(
                "`ALTER TABLE … RENAME` changes an identifier every reader is keyed on".into(),
            );
        }
        if lower.starts_with("create trigger") {
            return Some(
                "`CREATE TRIGGER` bodies hold their own semicolons, which this guard's statement \
                 splitter does not parse — teach it before adding one"
                    .into(),
            );
        }

        // The three row-removing shapes, and where each names its table.
        let removal = if lower.starts_with("delete from") {
            Some(("DELETE FROM", toks.get(2)))
        } else if lower.starts_with("replace into") {
            Some(("REPLACE INTO", toks.get(2)))
        } else if first == "insert" && toks.get(1) == Some(&"or") && toks.get(2) == Some(&"replace")
        {
            Some(("INSERT OR REPLACE INTO", toks.get(4)))
        } else {
            None
        };
        if let Some((verb, table)) = removal {
            let table = table_name(table.copied().unwrap_or(""));
            if !REBUILD_CLEARABLE.contains(&table) {
                return Some(format!(
                    "`{verb} {table}` removes existing rows. Only {REBUILD_CLEARABLE:?} are \
                     rebuild-clearable; re-key with UPDATE, never DELETE or REPLACE"
                ));
            }
            return None;
        }

        if first == "update" {
            // Skip an optional `OR IGNORE` / `OR ROLLBACK` conflict clause to find the table.
            let table = if toks.get(1) == Some(&"or") {
                toks.get(3)
            } else {
                toks.get(1)
            };
            let table = table_name(table.copied().unwrap_or(""));
            let allowed = UPDATE_METADATA.contains(&table)
                || (table == "connector_sources" && lower.contains("set cursor"))
                || stmt.armed;
            if !allowed {
                return Some(format!(
                    "`UPDATE {table}` writes a persistent table with no `guard:allow` sentinel. If \
                     it is a rule-#3 preserving re-key/backfill, mark it; otherwise it may clobber \
                     user data"
                ));
            }
        }
        None
    }

    /// Rule #3 enforcement over the shipped migration list.
    #[test]
    fn migrations_never_destroy_user_data() {
        let mut inspected = 0usize;
        for (i, migration) in super::MIGRATIONS.iter().enumerate() {
            for stmt in statements(migration) {
                inspected += 1;
                if let Some(why) = rule3_violation(&stmt, i) {
                    panic!("MIGRATIONS[{i}]: {why} (rule #3): {}", stmt.text);
                }
            }
        }
        // A guard that inspected nothing reports the same green as one that inspected everything.
        assert!(
            inspected > 100,
            "only {inspected} statements parsed out of {} migrations — the splitter has stopped \
             matching, not the migrations gone quiet",
            super::MIGRATIONS.len()
        );
    }

    // ---- The guard's own tests ----------------------------------------------------------------
    //
    // Feeding synthetic migrations through the same two functions the real check uses, so each
    // shape is proven to be caught rather than assumed to be.

    /// The single verdict for a one-migration source string, or `None` if it is clean. It is judged
    /// as no entry in particular (`usize::MAX`), so no retired-cache exception applies to it.
    fn verdict(sql: &str) -> Option<String> {
        verdict_at(sql, usize::MAX)
    }

    /// The same, as the `MIGRATIONS` entry at `index`.
    fn verdict_at(sql: &str, index: usize) -> Option<String> {
        statements(sql)
            .iter()
            .find_map(|stmt| rule3_violation(stmt, index))
    }

    #[test]
    fn guard_catches_row_removing_statements() {
        assert!(verdict("DELETE FROM documents;")
            .unwrap()
            .contains("DELETE"));
        assert!(verdict("REPLACE INTO documents(id) VALUES(1);")
            .unwrap()
            .contains("REPLACE INTO documents"));
        assert!(
            verdict("INSERT OR REPLACE INTO projects(name) SELECT name FROM old;")
                .unwrap()
                .contains("INSERT OR REPLACE INTO projects")
        );
        // …and the derived indexes a Rebuild reconstructs stay allowed. The column list here is
        // deliberate: `chunk_vec(rowid)` tokenises as one word, and reading it as the table name
        // is what made the first draft of this guard reject a clearable index.
        assert!(verdict("DELETE FROM chunks_fts;").is_none());
        assert!(verdict("REPLACE INTO chunk_vec(rowid) VALUES(1);").is_none());
        assert!(verdict("DELETE FROM main.chunks;").is_none());
        // A sentinel does NOT excuse a removal, unlike an UPDATE.
        assert!(verdict("-- guard:allow\nDELETE FROM documents;").is_some());
    }

    #[test]
    fn guard_catches_schema_loss_and_renames() {
        assert!(verdict("DROP TABLE documents;").is_some());
        assert!(verdict("DROP TABLE IF EXISTS documents;").is_some());
        assert!(verdict("ALTER TABLE documents DROP COLUMN project;").is_some());
        assert!(verdict("ALTER TABLE documents RENAME TO docs;").is_some());
        assert!(verdict("ALTER TABLE documents RENAME COLUMN project TO home;").is_some());
        // The additive shape this rule exists to permit.
        assert!(verdict("ALTER TABLE documents ADD COLUMN home TEXT;").is_none());
    }

    /// The one drop the guard lets through is the retired cache's bare drop, at its own entry.
    #[test]
    fn guard_allows_a_retired_cache_drop_only_at_its_own_index() {
        for sql in [
            "DROP TABLE doc_layout;",
            "DROP TABLE IF EXISTS doc_layout;",
            "drop table if exists doc_layout",
        ] {
            assert!(verdict_at(sql, 60).is_none(), "{sql} at 60");
            for wrong in [59, 61, 0, usize::MAX] {
                assert!(verdict_at(sql, wrong).is_some(), "{sql} at {wrong}");
            }
        }
        // `verdict` is no entry in particular, so every existing guard test keeps its meaning.
        assert!(verdict("DROP TABLE IF EXISTS doc_layout;").is_some());
    }

    /// Anything but the exact bare drop is refused even at the allowed index.
    #[test]
    fn guard_refuses_every_other_drop_even_at_the_allowed_index() {
        for sql in [
            "DROP TABLE documents;",
            "DROP TABLE IF EXISTS documents;",
            "DROP TABLE doc_layout, documents;",
            "DROP TABLE documents, doc_layout;",
            "DROP TABLE main.doc_layout;",
            "DROP TABLE \"doc_layout\";",
            "DROP TABLE doc_layout CASCADE;",
            "DROP TABLE IF EXISTS main.doc_layout;",
            "DROP TABLE doc_layout_2;",
        ] {
            assert!(
                verdict_at(sql, 60).is_some(),
                "{sql} must stay refused at 60"
            );
        }
        // A bad second statement on the same line is still inspected.
        let sql = "DROP TABLE IF EXISTS doc_layout; DROP TABLE documents;";
        assert_eq!(statements(sql).len(), 2);
        assert!(verdict_at(sql, 60).unwrap().contains("DROP TABLE"));
        // The exception covers DROP only: a column drop on the same table is still refused.
        assert!(verdict_at("ALTER TABLE doc_layout DROP COLUMN x;", 60).is_some());
    }

    /// Each retired entry is consistent with the real list: the named entry holds the drop, the
    /// table was created before it, and no later entry names it.
    #[test]
    fn every_retired_cache_is_created_early_dropped_once_and_never_named_again() {
        for &(table, index) in RETIRED_DERIVED_CACHES {
            let drops = |m: &str| {
                statements(m).iter().any(|s| {
                    let lower = s.text.to_ascii_lowercase();
                    let toks: Vec<&str> = lower.split_whitespace().collect();
                    retired_drop(&toks, index) && toks.last() == Some(&table)
                })
            };
            assert!(
                drops(super::MIGRATIONS[index]),
                "MIGRATIONS[{index}] must drop {table}"
            );
            let create = format!("create table {table}");
            let created = super::MIGRATIONS[..index]
                .iter()
                .position(|m| m.to_ascii_lowercase().contains(&create));
            assert!(
                created.is_some(),
                "{table} must be created below index {index}"
            );
            for (later, m) in super::MIGRATIONS.iter().enumerate().skip(index + 1) {
                assert!(
                    !m.to_ascii_lowercase().contains(table),
                    "MIGRATIONS[{later}] names the retired {table}"
                );
            }
        }
    }

    #[test]
    fn guard_inspects_every_statement_on_a_shared_line() {
        // The line-anchored scan this replaced saw only the leading CREATE here and passed.
        let sql = "CREATE TABLE t(id INTEGER); DELETE FROM documents;";
        assert_eq!(statements(sql).len(), 2);
        assert!(verdict(sql).unwrap().contains("DELETE FROM documents"));
    }

    #[test]
    fn guard_reads_a_statement_that_wraps_onto_later_lines() {
        // Only the first line used to be inspected, so the table name on line 2 was never read.
        let sql = "UPDATE\n    documents\n    SET project = 'Unsorted';";
        assert!(verdict(sql).unwrap().contains("UPDATE documents"));
    }

    #[test]
    fn guard_ignores_a_semicolon_inside_a_string_literal() {
        let sql = "INSERT INTO settings(k, v) VALUES('sep', 'a;b'); DELETE FROM documents;";
        let stmts = statements(sql);
        assert_eq!(stmts.len(), 2, "the quoted `;` must not split a statement");
        assert!(verdict(sql).unwrap().contains("DELETE FROM documents"));
    }

    #[test]
    fn guard_sentinel_covers_exactly_one_following_statement() {
        // Blesses the backfill…
        assert!(verdict(
            "-- guard:allow preserving backfill\nUPDATE documents SET home = project;"
        )
        .is_none());
        // …and is spent by it, so a second UPDATE behind it is not covered.
        assert!(verdict(
            "-- guard:allow preserving backfill\nUPDATE documents SET home = project;\n\
             UPDATE documents SET project = NULL;"
        )
        .is_some());
        // An unblessed UPDATE against a persistent table is caught.
        assert!(verdict("UPDATE projects SET name = 'x';").is_some());
        // The two standing exceptions need no sentinel.
        assert!(verdict("UPDATE sqlite_master SET sql = '';").is_none());
        assert!(verdict("UPDATE connector_sources SET cursor = NULL;").is_none());
    }

    #[test]
    fn guard_does_not_trip_on_a_cascade_clause() {
        // The false positive the line anchoring was introduced for; statement anchoring keeps it.
        let sql = "CREATE TABLE calendars(\n  id TEXT PRIMARY KEY,\n  source_id TEXT REFERENCES \
                   connector_sources(id) ON DELETE CASCADE\n);";
        assert!(verdict(sql).is_none());
    }

    /// v18 lands the multi-provider calendar foundation: the `calendars` registry (cascading from a
    /// `connector_sources` account row), the two new `calendar_events` columns (`uid` + the
    /// write-nobody-yet `entity_id` correspondence slot), and their indexes — the clean
    /// account → calendar → event spine Google/Outlook/Apple all flow into.
    #[test]
    fn calendar_foundation_lands_with_registry_and_event_columns() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        // The pragma the cascade below relies on (db::open should set it; assert so a regression here
        // surfaces as a clear failure rather than a silently-orphaned calendar row).
        let fk_on: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            fk_on, 1,
            "foreign_keys must be ON for the source→calendar cascade"
        );

        // An account source + one of its calendars + a mirrored event with the new columns all insert.
        conn.execute(
            "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('gcal:a@b.com', 'google', 'calendar', 'a@b.com', 'a@b.com')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO calendars(id, source_id, provider, remote_id, name, is_primary) \
             VALUES ('gcal:a@b.com:a@b.com', 'gcal:a@b.com', 'google', 'a@b.com', 'a@b.com', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO calendar_events(id, calendar_id, summary, start, uid) \
             VALUES ('gcal:a@b.com:a@b.com:evt1', 'gcal:a@b.com:a@b.com', 'Standup', \
                     '2026-06-27T09:00:00Z', 'ABC-UID@google.com')",
            [],
        )
        .unwrap();
        // `selected` defaults to 1, `entity_id` to NULL (nobody writes it this stage).
        let (selected, uid, entity_id): (i64, Option<String>, Option<i64>) = conn
            .query_row(
                "SELECT c.selected, e.uid, e.entity_id FROM calendars c \
                 JOIN calendar_events e ON e.calendar_id = c.id WHERE c.id = 'gcal:a@b.com:a@b.com'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(selected, 1);
        assert_eq!(uid.as_deref(), Some("ABC-UID@google.com"));
        assert_eq!(entity_id, None);

        // Dropping the account cascades its calendars (source_id REFERENCES … ON DELETE CASCADE).
        conn.execute(
            "DELETE FROM connector_sources WHERE id = 'gcal:a@b.com'",
            [],
        )
        .unwrap();
        let calendars: i64 = conn
            .query_row("SELECT count(*) FROM calendars", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            calendars, 0,
            "calendars cascade when their source is deleted"
        );
    }

    /// v20 lands the project-milestones table (board card 7): a many-to-one milestone model keyed
    /// on `projects(name)` with a STABLE id, a `state` CHECK, an ON DELETE CASCADE from the project,
    /// and the one-time backfill of an existing `projects.deadline` into a single `label='deadline'`
    /// milestone. The legacy `deadline` column is KEPT (additive — rule #3).
    #[test]
    fn project_milestones_land_with_check_cascade_and_backfill() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        // A milestone inserts with the documented defaults (label 'deadline', sort_order 0, NULL state).
        conn.execute(
            "INSERT INTO projects(name, deadline) VALUES ('Atlas', '2026-07-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO project_milestones(project_name, label, due_date) \
             VALUES ('Atlas', 'pitch', '2026-08-15')",
            [],
        )
        .unwrap();

        // The `state` CHECK rejects anything outside met|unmet|NULL.
        let bad = conn.execute(
            "INSERT INTO project_milestones(project_name, label, state) VALUES ('Atlas', 'x', 'done')",
            [],
        );
        assert!(bad.is_err(), "state CHECK rejects 'done'");

        // Deleting the project cascades its milestones (project_name REFERENCES … ON DELETE CASCADE).
        conn.execute("DELETE FROM projects WHERE name = 'Atlas'", [])
            .unwrap();
        let remaining: i64 = conn
            .query_row(
                "SELECT count(*) FROM project_milestones WHERE project_name = 'Atlas'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            remaining, 0,
            "milestones cascade when their project is deleted"
        );
    }

    /// v20's backfill carries each pre-existing `projects.deadline` into exactly ONE
    /// `label='deadline'` milestone, and produces none for a project with no deadline. The backfill
    /// runs as part of migration v20, so it can only be observed on a store that crossed v19→v20 with
    /// the legacy rows already present — which a fresh `db::open` cannot reproduce. Instead we assert
    /// the backfill SQL itself is idempotent-shaped against the live schema: seeding then re-running
    /// the same SELECT yields one row per dated project.
    #[test]
    fn project_milestones_backfill_one_row_per_dated_project() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        conn.execute(
            "INSERT INTO projects(name, deadline) VALUES ('Dated', '2026-07-01'), ('Blank', NULL), ('Empty', '  ')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO project_milestones (project_name, label, due_date, sort_order) \
             SELECT name, 'deadline', deadline, 0 FROM projects \
             WHERE deadline IS NOT NULL AND trim(deadline) <> ''",
            [],
        )
        .unwrap();

        let dated: i64 = conn
            .query_row(
                "SELECT count(*) FROM project_milestones WHERE project_name = 'Dated' AND label = 'deadline' AND due_date = '2026-07-01'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            dated, 1,
            "a dated project backfills exactly one 'deadline' milestone"
        );
        let undated: i64 = conn
            .query_row(
                "SELECT count(*) FROM project_milestones WHERE project_name IN ('Blank','Empty')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            undated, 0,
            "a project with NULL/blank deadline backfills nothing"
        );
    }

    /// v32 lands the structured flag layer (board card 9): first-class flag records with the
    /// documented defaults (state 'active', confidence 1.0, user_confirmed 0), the `anchor_kind` /
    /// `type` / `state` / `source` CHECKs, and the `(anchor_kind, anchor, type)` UNIQUE key that
    /// resolution keys on. There is deliberately NO foreign key on `anchor` (it soft-links a
    /// milestone id or an iCal UID, resolved in code), so a flag survives even when its anchored
    /// calendar row isn't in the mirror. Additive only — nothing reads or writes it yet.
    #[test]
    fn flags_land_with_defaults_checks_and_unique_key() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        // A flag inserts with just its anchor + type; the additive defaults fill the rest.
        conn.execute(
            "INSERT INTO flags(anchor_kind, anchor, type) \
             VALUES ('milestone', '42', 'deadline-approaching')",
            [],
        )
        .unwrap();
        let (state, confidence, user_confirmed, source): (String, f64, i64, Option<String>) = conn
            .query_row(
                "SELECT state, confidence, user_confirmed, source FROM flags WHERE anchor = '42'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(state, "active", "new flags default to active");
        assert_eq!(confidence, 1.0, "confidence defaults to 1.0");
        assert_eq!(user_confirmed, 0, "user_confirmed defaults to 0");
        assert!(source.is_none(), "source is NULL while the flag is active");

        // The CHECKs reject values outside each enum.
        assert!(
            conn.execute(
                "INSERT INTO flags(anchor_kind, anchor, type) VALUES ('project', '1', 'overdue')",
                [],
            )
            .is_err(),
            "anchor_kind CHECK rejects 'project'"
        );
        assert!(
            conn.execute(
                "INSERT INTO flags(anchor_kind, anchor, type) VALUES ('milestone', '1', 'reminder')",
                [],
            )
            .is_err(),
            "type CHECK rejects an unknown flag type"
        );
        assert!(
            conn.execute(
                "INSERT INTO flags(anchor_kind, anchor, type, source) \
                 VALUES ('milestone', '1', 'overdue', 'user')",
                [],
            )
            .is_err(),
            "source CHECK rejects 'user' (only detection|assertion|NULL)"
        );

        // A different (anchor, type) on the same anchor coexists; the SAME (anchor_kind, anchor,
        // type) triple is rejected — resolving one type never collides with another.
        conn.execute(
            "INSERT INTO flags(anchor_kind, anchor, type) VALUES ('milestone', '42', 'overdue')",
            [],
        )
        .unwrap();
        assert!(
            conn.execute(
                "INSERT INTO flags(anchor_kind, anchor, type) \
                 VALUES ('milestone', '42', 'deadline-approaching')",
                [],
            )
            .is_err(),
            "UNIQUE(anchor_kind, anchor, type) forbids a duplicate live flag"
        );
    }

    /// v22 lands photo ingestion (board card #135): it relaxes the `documents.source_type` CHECK to
    /// admit 'photo' (proving the writable_schema patch + cookie reparse took effect on this
    /// connection), and adds the `photos` satellite table with its own provenance CHECK, a UNIQUE
    /// file_hash, and an ON DELETE CASCADE from the owning document.
    #[test]
    fn photos_table_lands_with_check_cascade_and_relaxed_source_type() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        // The relaxed CHECK admits a 'photo' document (the satellite's owner).
        conn.execute(
            "INSERT INTO documents(vault_path, content_hash, source_type) \
             VALUES ('vault/p.md', 'abc123', 'photo')",
            [],
        )
        .expect("source_type='photo' is now allowed");
        let doc_id: i64 = conn
            .query_row(
                "SELECT id FROM documents WHERE content_hash = 'abc123'",
                [],
                |r| r.get(0),
            )
            .unwrap();

        // A photos row inserts with the documented defaults (dragged_file, not saved to vault).
        conn.execute(
            "INSERT INTO photos(document_id, file_hash) VALUES (?1, 'abc123')",
            rusqlite::params![doc_id],
        )
        .unwrap();
        let (st, saved): (String, i64) = conn
            .query_row(
                "SELECT source_type, saved_to_vault FROM photos WHERE document_id = ?1",
                rusqlite::params![doc_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((st.as_str(), saved), ("dragged_file", 0), "photo defaults");

        // The provenance CHECK rejects anything outside the four capture sources.
        let bad = conn.execute(
            "INSERT INTO photos(document_id, file_hash, source_type) VALUES (?1, 'x', 'webcam')",
            rusqlite::params![doc_id],
        );
        assert!(bad.is_err(), "source_type CHECK rejects 'webcam'");

        // file_hash is UNIQUE — re-dropping the same image is a no-op, not a duplicate.
        let dup = conn.execute(
            "INSERT INTO photos(document_id, file_hash) VALUES (?1, 'abc123')",
            rusqlite::params![doc_id],
        );
        assert!(dup.is_err(), "UNIQUE file_hash rejects a duplicate");

        // Deleting the document cascades its photo (document_id REFERENCES … ON DELETE CASCADE).
        conn.execute(
            "DELETE FROM documents WHERE id = ?1",
            rusqlite::params![doc_id],
        )
        .unwrap();
        let remaining: i64 = conn
            .query_row(
                "SELECT count(*) FROM photos WHERE document_id = ?1",
                rusqlite::params![doc_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            remaining, 0,
            "photos cascade when their document is deleted"
        );
    }

    /// v23 lands the chat ingestion foundation (board card 7A): it relaxes the `documents.source_type`
    /// CHECK to admit 'chat' (proving the writable_schema patch + cookie reparse took effect on this
    /// connection), and adds the `chat_sessions` satellite with its `scope` CHECK, the two NULL-by-default
    /// cursors, an ON DELETE CASCADE from the owning conversation, and an ON DELETE SET NULL link to the
    /// documents row card B will create.
    #[test]
    fn chat_sessions_land_with_scope_check_and_cascade() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        // The relaxed CHECK admits a 'chat' document (the source row card B will create).
        conn.execute(
            "INSERT INTO documents(vault_path, content_hash, source_type) \
             VALUES ('vault/chat.md', 'chat-hash', 'chat')",
            [],
        )
        .expect("source_type='chat' is now allowed");
        let doc_id: i64 = conn
            .query_row(
                "SELECT id FROM documents WHERE content_hash = 'chat-hash'",
                [],
                |r| r.get(0),
            )
            .unwrap();

        // A conversation + its session row insert with the documented defaults (NULL cursors / document).
        conn.execute("INSERT INTO conversations DEFAULT VALUES", [])
            .unwrap();
        let conv_id: i64 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chat_sessions(conversation_id, scope) VALUES (?1, 'general')",
            rusqlite::params![conv_id],
        )
        .unwrap();
        let (doc, indexed, summ): (Option<i64>, Option<i64>, Option<i64>) = conn
            .query_row(
                "SELECT document_id, last_indexed_turn_id, summary_covers_up_to_turn_id \
                 FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            (doc, indexed, summ),
            (None, None, None),
            "session cursors/link default NULL"
        );

        // The scope CHECK rejects anything outside general|project.
        let bad = conn.execute(
            "INSERT INTO chat_sessions(conversation_id, scope) VALUES (?1, 'team')",
            rusqlite::params![conv_id],
        );
        assert!(bad.is_err(), "scope CHECK rejects 'team'");

        // Linking the document then deleting it leaves the session row but NULLs the link (SET NULL).
        conn.execute(
            "UPDATE chat_sessions SET document_id = ?1 WHERE conversation_id = ?2",
            rusqlite::params![doc_id, conv_id],
        )
        .unwrap();
        conn.execute(
            "DELETE FROM documents WHERE id = ?1",
            rusqlite::params![doc_id],
        )
        .unwrap();
        let after: (i64, Option<i64>) = conn
            .query_row(
                "SELECT count(*), max(document_id) FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            after,
            (1, None),
            "deleting the document NULLs the link, keeps the session"
        );

        // Deleting the conversation cascades its session row (conversation_id REFERENCES … ON DELETE CASCADE).
        conn.execute(
            "DELETE FROM conversations WHERE id = ?1",
            rusqlite::params![conv_id],
        )
        .unwrap();
        let remaining: i64 = conn
            .query_row(
                "SELECT count(*) FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            remaining, 0,
            "session rows cascade when their conversation is deleted"
        );
    }

    /// v24 adds the two additive, nullable chat-chunk columns (board card 7B): `chat_turn_id` (the
    /// turn-pair source pointer) and `chunk_at` (per-chunk recency timestamp). Existing rows keep NULL;
    /// a chat chunk round-trips both.
    #[test]
    fn chat_chunk_columns_land_nullable() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        conn.execute(
            "INSERT INTO documents(vault_path, content_hash) VALUES ('vault/d.md', 'd-hash')",
            [],
        )
        .unwrap();
        let doc_id: i64 = conn.last_insert_rowid();

        // A plain (non-chat) chunk leaves both new columns NULL — existing inserts are unaffected.
        conn.execute(
            "INSERT INTO chunks(document_id, ordinal, content, char_count) VALUES (?1, 0, 'body', 4)",
            rusqlite::params![doc_id],
        )
        .unwrap();
        let (turn, at): (Option<i64>, Option<String>) = conn
            .query_row(
                "SELECT chat_turn_id, chunk_at FROM chunks WHERE document_id = ?1 AND ordinal = 0",
                rusqlite::params![doc_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((turn, at), (None, None), "new columns default NULL");

        // A chat chunk round-trips its turn pointer + per-chunk timestamp.
        conn.execute(
            "INSERT INTO chunks(document_id, ordinal, content, char_count, chat_turn_id, chunk_at) \
             VALUES (?1, 1, 'You: hi', 7, 42, '2026-06-28T10:00:00.000Z')",
            rusqlite::params![doc_id],
        )
        .unwrap();
        let (turn, at): (Option<i64>, Option<String>) = conn
            .query_row(
                "SELECT chat_turn_id, chunk_at FROM chunks WHERE document_id = ?1 AND ordinal = 1",
                rusqlite::params![doc_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(turn, Some(42));
        assert_eq!(at.as_deref(), Some("2026-06-28T10:00:00.000Z"));
    }

    /// v25 adds the rolling-summary store: `chat_sessions.summary` lands nullable (a session born before
    /// card C has no summary, and assembles the same as before) and round-trips text once card C writes one.
    #[test]
    fn source_metadata_columns_land_nullable_and_hold_a_big_size() {
        // v52 (#701). NULL is the meaningful default — "the provider did not say", which the UI
        // renders as "Unknown" — so a row inserted without them must come back NULL rather than
        // taking some empty-string default that would render as a blank cell.
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash) VALUES ('v/a.md','A','h1')",
            [],
        )
        .unwrap();
        let row: (Option<String>, Option<String>, Option<String>, Option<i64>) = conn
            .query_row(
                "SELECT source_author, source_last_modified_by, source_created_at, \
                 source_size_bytes FROM documents WHERE content_hash = 'h1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(row, (None, None, None, None), "all four default NULL");

        // INTEGER, not TEXT: Drive sends `size` as a decimal string precisely because a file can
        // exceed 2^53 bytes, and the connector parses it to i64 so the column has one type. A value
        // past that boundary has to survive the round trip intact.
        let big: i64 = 9_007_199_254_740_995; // 2^53 + 3
        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash, source_author, \
                 source_size_bytes) VALUES ('v/b.md','B','h2','Jane Okafor',?1)",
            rusqlite::params![big],
        )
        .unwrap();
        let (author, size): (Option<String>, Option<i64>) = conn
            .query_row(
                "SELECT source_author, source_size_bytes FROM documents WHERE content_hash = 'h2'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(author.as_deref(), Some("Jane Okafor"));
        assert_eq!(size, Some(big), "a size past 2^53 round-trips exactly");
    }

    #[test]
    fn chat_summary_column_lands_nullable() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        conn.execute("INSERT INTO conversations DEFAULT VALUES", [])
            .unwrap();
        let conv: i64 = conn.last_insert_rowid();

        // A session row born without a summary keeps it NULL (the cursor is the only summary state card A left).
        conn.execute(
            "INSERT INTO chat_sessions(conversation_id, scope) VALUES (?1, 'general')",
            rusqlite::params![conv],
        )
        .unwrap();
        let summary: Option<String> = conn
            .query_row(
                "SELECT summary FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(summary, None, "summary defaults NULL");

        // Card C writes a summary + advances the cursor together; both round-trip.
        conn.execute(
            "UPDATE chat_sessions SET summary = ?2, summary_covers_up_to_turn_id = 7 \
             WHERE conversation_id = ?1",
            rusqlite::params![conv, "- Decided to ship Friday."],
        )
        .unwrap();
        let (summary, cursor): (Option<String>, Option<i64>) = conn
            .query_row(
                "SELECT summary, summary_covers_up_to_turn_id FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(summary.as_deref(), Some("- Decided to ship Friday."));
        assert_eq!(cursor, Some(7));
    }

    /// v26 adds the context-meter numerator: `chat_sessions.last_prompt_tokens` lands nullable (a session
    /// with no reply yet has no measured prompt size ⇒ the meter shows "unknown") and round-trips the exact
    /// `prompt_tokens` card D records from each OpenRouter reply.
    #[test]
    fn last_prompt_tokens_column_lands_nullable() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        conn.execute("INSERT INTO conversations DEFAULT VALUES", [])
            .unwrap();
        let conv: i64 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chat_sessions(conversation_id, scope) VALUES (?1, 'general')",
            rusqlite::params![conv],
        )
        .unwrap();
        let measured: Option<i64> = conn
            .query_row(
                "SELECT last_prompt_tokens FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(measured, None, "no reply yet ⇒ NULL (meter is 'unknown')");

        // The post-reply write records OpenRouter's measured prompt size; it round-trips.
        conn.execute(
            "UPDATE chat_sessions SET last_prompt_tokens = 12345 WHERE conversation_id = ?1",
            rusqlite::params![conv],
        )
        .unwrap();
        let measured: Option<i64> = conn
            .query_row(
                "SELECT last_prompt_tokens FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(measured, Some(12345));
    }

    /// v27 lands chat title provenance (board card 7E): `chat_sessions.title_state` defaults to 'pending'
    /// (the placeholder a fresh session carries), the CHECK rejects anything outside the three states, and a
    /// user rename to 'custom' round-trips — the value the background title pass keys on to never overwrite.
    #[test]
    fn title_state_column_lands_pending_with_check() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        conn.execute("INSERT INTO conversations DEFAULT VALUES", [])
            .unwrap();
        let conv: i64 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chat_sessions(conversation_id, scope) VALUES (?1, 'general')",
            rusqlite::params![conv],
        )
        .unwrap();
        let state: String = conn
            .query_row(
                "SELECT title_state FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(state, "pending", "a fresh session is still the placeholder");

        // The CHECK rejects an out-of-set value.
        let bad = conn.execute(
            "UPDATE chat_sessions SET title_state = 'whatever' WHERE conversation_id = ?1",
            rusqlite::params![conv],
        );
        assert!(bad.is_err(), "title_state CHECK rejects an unknown value");

        // A user rename to 'custom' round-trips.
        conn.execute(
            "UPDATE chat_sessions SET title_state = 'custom' WHERE conversation_id = ?1",
            rusqlite::params![conv],
        )
        .unwrap();
        let state: String = conn
            .query_row(
                "SELECT title_state FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(state, "custom");
    }

    /// v17 relaxed the `documents.importance` CHECK: 'archive' is now a valid level (and the
    /// writable_schema patch took effect on this connection — the reparse in `run` worked), while
    /// `high|medium|low|NULL` and a genuinely bad value still behave as before.
    #[test]
    fn importance_archive_level_allowed() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        let insert = |path: &str, imp: Option<&str>| {
            conn.execute(
                "INSERT INTO documents(vault_path, content_hash, importance) VALUES (?1, ?2, ?3)",
                rusqlite::params![path, path, imp],
            )
        };
        // The four valid levels plus untriaged NULL all insert.
        for (i, imp) in [
            Some("high"),
            Some("medium"),
            Some("low"),
            Some("archive"),
            None,
        ]
        .iter()
        .enumerate()
        {
            insert(&format!("v{i}"), *imp).unwrap_or_else(|e| panic!("{imp:?} should insert: {e}"));
        }
        // An out-of-set value is still rejected by the relaxed CHECK.
        assert!(
            insert("bad", Some("urgent")).is_err(),
            "an unknown importance must still violate the CHECK"
        );
    }

    /// v28 (board card 7F) relaxes the `preferences.source` CHECK to admit 'chat' (proving the
    /// writable_schema patch + cookie reparse took effect on this connection) and adds the additive,
    /// nullable `chat_sessions.prefs_covers_up_to_turn_id` extraction cursor.
    #[test]
    fn preferences_admit_chat_source_and_extraction_cursor_lands() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        // All three sources now insert; an unknown one is still rejected.
        for src in ["user", "inferred", "chat"] {
            conn.execute(
                "INSERT INTO preferences(scope, value, source) VALUES ('global', ?1, ?2)",
                rusqlite::params![format!("v-{src}"), src],
            )
            .unwrap_or_else(|e| panic!("source='{src}' should insert: {e}"));
        }
        // ('imported' is admitted from v41 onward — see the v41 test below; use a genuinely-unknown
        // value here to prove the relaxed CHECK still rejects out-of-set sources.)
        assert!(
            conn.execute(
                "INSERT INTO preferences(scope, value, source) VALUES ('global', 'x', 'bogus')",
                [],
            )
            .is_err(),
            "an unknown source must still violate the relaxed CHECK"
        );

        // The extraction cursor is present and NULL by default on a fresh session row.
        conn.execute("INSERT INTO conversations DEFAULT VALUES", [])
            .unwrap();
        let conv_id: i64 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chat_sessions(conversation_id, scope) VALUES (?1, 'general')",
            rusqlite::params![conv_id],
        )
        .unwrap();
        let cursor: Option<i64> = conn
            .query_row(
                "SELECT prefs_covers_up_to_turn_id FROM chat_sessions WHERE conversation_id = ?1",
                rusqlite::params![conv_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cursor, None, "extraction cursor defaults NULL");
    }

    /// v41 relaxes the `preferences.source` CHECK to admit 'imported' (memory brought in from another
    /// AI), proving the writable_schema patch + cookie reparse took effect on this connection, while an
    /// out-of-set source is still rejected.
    #[test]
    fn preferences_admit_imported_source() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        conn.execute(
            "INSERT INTO preferences(scope, value, source) VALUES ('global', 'v-imported', 'imported')",
            [],
        )
        .expect("source='imported' should insert after v41");
        assert!(
            conn.execute(
                "INSERT INTO preferences(scope, value, source) VALUES ('global', 'x', 'bogus')",
                [],
            )
            .is_err(),
            "an unknown source must still violate the relaxed CHECK"
        );
    }

    /// v36 relaxes the `usage_log.kind` CHECK to admit the four background housekeeping kinds
    /// (proving the writable_schema patch + cookie reparse took effect on this connection). Before
    /// this migration those direct inserts were silently rejected by the v7 CHECK and swallowed by
    /// their best-effort `let _ =`, so summary/compress/title/prefs spend never reached `usage_log`.
    #[test]
    fn usage_log_admits_chat_housekeeping_kinds() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        // The two original kinds and the four housekeeping kinds all insert now.
        for kind in [
            "chat",
            "background",
            "chat_summary",
            "chat_compress",
            "chat_title",
            "chat_prefs",
            // v72's.
            "web_decide",
            // v86's.
            "speech",
        ] {
            conn.execute(
                "INSERT INTO usage_log(model, kind) VALUES ('m', ?1)",
                rusqlite::params![kind],
            )
            .unwrap_or_else(|e| panic!("kind='{kind}' should insert: {e}"));
        }
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM usage_log", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 8, "all eight kinds persisted");

        // An unknown kind must still violate the relaxed CHECK — the constraint is narrowed, not dropped.
        assert!(
            conn.execute(
                "INSERT INTO usage_log(model, kind) VALUES ('m', 'nonsense')",
                [],
            )
            .is_err(),
            "an unknown kind must still violate the relaxed CHECK"
        );
    }

    /// v37 adds provider / latency_ms / fallback_reason COLUMNS to usage_log (via a leading
    /// `writable_schema=RESET`, since v36 patched the table). A tagged row round-trips; a row that left
    /// them unset reads NULL ("provider unknown"). This also proves the in-migration RESET landed —
    /// `connector_sources_lands_with_defaults` would fail at open() otherwise.
    #[test]
    fn usage_log_carries_provider_columns_after_v37() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        // A locally-served row carries the provider columns directly on usage_log.
        conn.execute(
            "INSERT INTO usage_log(id, model, kind, prompt_tokens, completion_tokens, provider, latency_ms, fallback_reason) \
             VALUES (1, 'local-model', 'chat', 10, 20, 'local', 1234, NULL)",
            [],
        )
        .expect("the v37 columns accept a provider-tagged row");
        // An older-style write that sets none of the new columns reads them as NULL.
        conn.execute(
            "INSERT INTO usage_log(id, model, kind) VALUES (2, 'gpt', 'background')",
            [],
        )
        .unwrap();

        let (provider, latency): (Option<String>, Option<i64>) = conn
            .query_row(
                "SELECT provider, latency_ms FROM usage_log WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(provider.as_deref(), Some("local"));
        assert_eq!(latency, Some(1234));

        let untagged: Option<String> = conn
            .query_row("SELECT provider FROM usage_log WHERE id = 2", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(untagged, None, "an untagged row reads provider-unknown");
    }

    /// Pins the writable_schema→ALTER gotcha that shaped v37 (AGENTS.md rule 3): a table whose CHECK
    /// was relaxed by a v36-style `writable_schema` text-patch, and whose DDL carries a
    /// `DEFAULT (strftime(…))`, CANNOT take a later same-connection `ALTER … ADD COLUMN` (the stored-DDL
    /// re-parse faults) — but `PRAGMA writable_schema=RESET` first makes it succeed cleanly, with the
    /// relaxed CHECK live and the encrypted store intact across a reopen (no page-1 HMAC damage, unlike
    /// a mid-run schema-cookie bump). v37's migration now RELIES on this mechanism, so if a future
    /// toolchain breaks it, v37 (and thus a fresh `open()`) breaks with it — hence a dedicated pin.
    #[test]
    fn writable_schema_patch_then_alter_needs_a_reset() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");

        // usage_log's exact shape — the strftime DEFAULT's internal commas are the re-parse trigger —
        // with v36's exact CHECK-relax, leaving THIS connection's cached schema stale (no reparse).
        fn make_patched(conn: &rusqlite::Connection, name: &str) {
            conn.execute_batch(&format!(
                "CREATE TABLE {name} (
                    id                INTEGER PRIMARY KEY AUTOINCREMENT,
                    model             TEXT NOT NULL,
                    kind              TEXT NOT NULL CHECK (kind IN ('chat','background')),
                    prompt_tokens     INTEGER,
                    completion_tokens INTEGER,
                    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                );"
            ))
            .unwrap();
            // v36's EXACT replacement (four chat-housekeeping kinds): the precise text that shipped and
            // faulted the original column-based v37. The exact patched text matters — a shorter
            // replacement does not always trip the re-parse — so this reproduces the real condition.
            conn.execute_batch(&format!(
                "PRAGMA writable_schema = ON;\n\
                 UPDATE sqlite_master SET sql = replace(sql, '''chat'',''background''', \
                   '''chat'',''background'',''chat_summary'',''chat_compress'',''chat_title'',''chat_prefs''') \
                   WHERE type='table' AND name='{name}';\n\
                 PRAGMA writable_schema = OFF;"
            ))
            .unwrap();
        }

        let conn = crate::db::open(&path, DB_KEY).unwrap();

        // Without a remedy, the same-connection ALTER faults on the stored-DDL re-parse — the trap
        // v37 hit (verified on the bundled SQLCipher; if a future toolchain stops faulting here, that
        // is a real behaviour change worth a look, not a test to silence).
        make_patched(&conn, "gotcha_control");
        assert!(
            conn.execute_batch("ALTER TABLE gotcha_control ADD COLUMN provider TEXT;")
                .is_err(),
            "a writable_schema-patched table with a DEFAULT expr faults a later ALTER — the gotcha"
        );

        // `writable_schema=RESET` reloads the schema in-memory, so the ALTER then succeeds.
        make_patched(&conn, "gotcha_reset");
        conn.execute_batch("PRAGMA writable_schema = RESET;")
            .unwrap();
        conn.execute_batch("ALTER TABLE gotcha_reset ADD COLUMN provider TEXT;")
            .expect("writable_schema=RESET clears the stale cache so the ALTER succeeds");
        // The relaxed CHECK is genuinely in effect and the new column is usable.
        conn.execute(
            "INSERT INTO gotcha_reset(model, kind, provider) VALUES ('m','chat_title','local')",
            [],
        )
        .expect("the relaxed CHECK admits the new value after RESET");
        // The encrypted store is undamaged (RESET does no page-1 write, unlike a schema-cookie bump).
        conn.query_row("SELECT count(*) FROM usage_log", [], |r| r.get::<_, i64>(0))
            .unwrap();
        drop(conn);
        crate::db::open(&path, DB_KEY)
            .expect("the encrypted store reopens cleanly after a RESET+ALTER");
    }

    // --- T-05: the full migration ladder over real user data ----------------
    // The tests above build old schemas by tearing the CURRENT one back down (only a
    // couple of the 33 versions) — an imperfect teardown silently tests the wrong
    // shape, and nothing carries realistic data end-to-end. This builds an AUTHENTIC
    // v2 store from the real migration SQL, fills it with the precious,
    // non-rebuildable kind of data (a chat + an indexed document), then drives every
    // remaining rung to latest and asserts the data survived unchanged.

    fn user_version(conn: &rusqlite::Connection) -> i64 {
        conn.query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap()
    }

    /// The Map's existing-user marker (v61), or `None` when it is not there.
    fn marker(conn: &rusqlite::Connection) -> Option<String> {
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'mods_autoinstall_map'",
            [],
            |r| r.get(0),
        )
        .ok()
    }

    /// The Pinboard's two existing-user markers (v62): (auto-install, pending). Read through
    /// CAST so a marker a test seeds as a BLOB still reads back.
    fn pinboard_markers(conn: &rusqlite::Connection) -> (Option<String>, Option<String>) {
        let get = |key: &str| -> Option<String> {
            conn.query_row(
                "SELECT CAST(value AS TEXT) FROM settings WHERE key = ?1",
                [key],
                |r| r.get(0),
            )
            .ok()
        };
        (
            get("mods_autoinstall_pinboard"),
            get("pinboard_move_pending"),
        )
    }

    fn has_table(conn: &rusqlite::Connection, name: &str) -> bool {
        conn.query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [name],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
            > 0
    }

    /// Apply exactly the first `n` migrations (versions 1..=n) from the real
    /// `MIGRATIONS` array — the genuine historical schema, not a teardown of the
    /// current one.
    fn apply_through(conn: &rusqlite::Connection, n: usize) {
        super::apply_through(conn, n).unwrap();
    }

    #[test]
    fn full_ladder_from_v2_preserves_user_data() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        // Open UNMIGRATED, then apply only v1 + v2 → an authentic v2-shaped store.
        let conn = crate::db::open_keyed(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        apply_through(&conn, 2);
        assert_eq!(user_version(&conn), 2, "fixture starts at an authentic v2");

        // v2-era user data: a chat conversation + its turns (the non-rebuildable kind),
        // an indexed document + chunk, and the settings pinned at v2.
        conn.execute_batch(
            "INSERT INTO conversations(id, title) VALUES (1, 'Taxes 2025');
             INSERT INTO messages(conversation_id, role, content)
                 VALUES (1, 'user', 'when did I file?');
             INSERT INTO messages(conversation_id, role, content)
                 VALUES (1, 'assistant', 'You filed on 2025-01-15.');
             INSERT INTO documents(vault_path, title, content_hash)
                 VALUES ('vault/notes.md', 'Notes', 'hash-abc');
             INSERT INTO chunks(document_id, ordinal, content, char_count)
                 VALUES ((SELECT id FROM documents WHERE content_hash = 'hash-abc'),
                         0, 'hello world', 11);",
        )
        .unwrap();

        // Drive the FULL remaining ladder (v3 → latest) over that real data.
        super::run(&conn).unwrap();
        assert_eq!(
            user_version(&conn),
            super::MIGRATIONS.len() as i64,
            "reached the latest version"
        );

        // Every row survived every rung, values intact.
        let title: String = conn
            .query_row("SELECT title FROM conversations WHERE id = 1", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(title, "Taxes 2025");
        let turns: i64 = conn
            .query_row(
                "SELECT count(*) FROM messages WHERE conversation_id = 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(turns, 2, "both chat turns survived");
        let answer: String = conn
            .query_row(
                "SELECT content FROM messages WHERE conversation_id = 1 AND role = 'assistant'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(answer, "You filed on 2025-01-15.");
        let (doc_title, chunk): (String, String) = conn
            .query_row(
                "SELECT d.title, c.content FROM documents d JOIN chunks c ON c.document_id = d.id \
                 WHERE d.content_hash = 'hash-abc'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(doc_title, "Notes");
        assert_eq!(chunk, "hello world");

        // v4's additive `project` column reached the pre-existing v2 row with its default.
        let project: String = conn
            .query_row(
                "SELECT project FROM documents WHERE content_hash = 'hash-abc'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            project, "Unsorted",
            "v4 default applied to the pre-existing row"
        );

        // The embedding identity pinned at v2 survived.
        let model: String = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'embedding_model'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(model, "BAAI/bge-small-en-v1.5");

        // v61: this v2 store holds a document, so it comes out owed the Document Map mod, and the
        // Map's old cache table is gone (the ladder re-creates it at v16 and v61 drops it again).
        assert_eq!(
            marker(&conn).as_deref(),
            Some("1"),
            "a store with a document is marked"
        );
        assert!(!has_table(&conn, "doc_layout"));
        // v62 reads the same document and finds no `note:` id and no board: no Pinboard marker.
        assert_eq!(pinboard_markers(&conn), (None, None));
    }

    /// The sibling over a v2 store with NO documents: the same ladder ends without the marker.
    #[test]
    fn full_ladder_from_v2_with_no_documents_ends_without_the_marker() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_keyed(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        apply_through(&conn, 2);
        conn.execute_batch(
            "INSERT INTO conversations(id, title) VALUES (1, 'Taxes 2025');
             INSERT INTO messages(conversation_id, role, content)
                 VALUES (1, 'user', 'when did I file?');",
        )
        .unwrap();
        super::run(&conn).unwrap();
        assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        assert_eq!(marker(&conn), None, "no document, no marker");
        assert!(!has_table(&conn, "doc_layout"));
        assert_eq!(pinboard_markers(&conn), (None, None));
    }

    /// v47 moves the free-form labels into the registry so `@tag` can scope by one. Same contract
    /// as v46: restate what the store already says, and survive a store that is merely untidy.
    #[test]
    fn v47_backfills_group_tags_from_the_json_blob() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_keyed(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        apply_through(&conn, 46);

        for (vp, hash, project, tags) in [
            ("a.md", "ha", "Sales", r#"["tax", "2026"]"#),
            ("b.md", "hb", "Sales", r#"["Tax"]"#),
            // The untidy cases a real store can hold: whitespace, a non-string element, and a
            // blob that is not valid JSON at all.
            ("c.md", "hc", "Ops", r#"[" urgent ", 7, ""]"#),
            ("d.md", "hd", "Ops", "not json at all"),
        ] {
            conn.execute(
                "INSERT INTO documents(vault_path, content_hash, project, tags) \
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![vp, hash, project, tags],
            )
            .unwrap();
        }

        super::run(&conn).unwrap();
        assert_eq!(
            user_version(&conn),
            super::MIGRATIONS.len() as i64,
            "run resumes from the stored version and climbs to the top"
        );

        // "tax" and "Tax" are one label; the numeric and empty entries minted nothing.
        let names: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT name FROM tags WHERE kind = 'group' ORDER BY norm")
                .unwrap();
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .collect::<std::result::Result<Vec<_>, _>>()
                .unwrap();
            rows
        };
        assert_eq!(names, ["2026", "tax", "urgent"]);

        // The display name is trimmed — `intern` is find-first, so a stored " urgent " would
        // otherwise be the spelling every picker showed forever.
        assert!(names.iter().any(|n| n == "urgent"));

        // Both documents carrying the label (however cased) are bound to the one tag.
        let tax: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM document_tags dt JOIN tags t ON t.id = dt.tag_id \
                 WHERE t.kind = 'group' AND t.norm = 'tax'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tax, 2);

        // The malformed row was skipped, not fatal — the migration completed, which is the point.
        let ops: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM document_tags dt JOIN documents d ON d.id = dt.document_id \
                 JOIN tags t ON t.id = dt.tag_id WHERE d.vault_path = 'd.md' AND t.kind = 'group'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(ops, 0);
    }

    /// v46's backfill must restate what the store already says, so every membership-aware query is
    /// equivalent to its predecessor on an existing vault. A user who upgrades and opens Focus must
    /// see the same projects with the same file counts — the migration is not the moment to
    /// discover a project has gone missing.
    #[test]
    fn v46_backfills_a_project_tag_and_a_membership_for_every_existing_document() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_keyed(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        apply_through(&conn, 45);

        // Two documents in one project, one in another, and — the untidy case a real pre-entity
        // vault can hold — a third spelling that differs only by case. Plus a project that exists
        // as triage only, with no documents at all.
        for (vp, hash, project) in [
            ("a.md", "ha", "Atlas, Inc."),
            ("b.md", "hb", "Atlas, Inc."),
            ("c.md", "hc", "atlas, inc."),
            ("d.md", "hd", "Research"),
        ] {
            conn.execute(
                "INSERT INTO documents(vault_path, content_hash, project) VALUES (?1, ?2, ?3)",
                rusqlite::params![vp, hash, project],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO projects(name, deadline) VALUES ('Dormant', '2026-12-01')",
            [],
        )
        .unwrap();

        // `run` resumes from the stored `user_version`, so this applies v46 and nothing else — the
        // upgrade an existing store actually experiences.
        super::run(&conn).unwrap();
        assert_eq!(
            user_version(&conn),
            super::MIGRATIONS.len() as i64,
            "run resumes from the stored version and climbs to the top"
        );

        // One tag per project, case-folded — the differently-cased spelling did NOT mint a second.
        let tags: i64 = conn
            .query_row(
                "SELECT count(*) FROM tags WHERE kind = 'project'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tags, 3, "Atlas (either spelling), Research, and Dormant");

        // Every document is bound to exactly one project.
        let bindings: i64 = conn
            .query_row("SELECT count(*) FROM document_tags", [], |r| r.get(0))
            .unwrap();
        assert_eq!(bindings, 4, "one home membership per document");

        let atlas: i64 = conn
            .query_row(
                "SELECT count(*) FROM document_tags dt JOIN tags t ON t.id = dt.tag_id                  WHERE t.norm = 'atlas, inc.'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            atlas, 3,
            "a case variant is the SAME project, so its documents join the same tag"
        );

        // A project with a deadline and no files is still offerable in a picker.
        let dormant: i64 = conn
            .query_row(
                "SELECT count(*) FROM tags WHERE kind = 'project' AND norm = 'dormant'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(dormant, 1);
    }

    // --- v60: the mod tables ---------------------------------------------------------------------

    /// The newer-store gate's arithmetic (I-28): at or below the known migrations opens; anything
    /// above, or a negative version no PM writes, is refused.
    #[test]
    fn only_a_store_at_or_below_this_builds_version_opens() {
        assert!(super::opens_here(0, 60), "a fresh file migrates from zero");
        assert!(super::opens_here(59, 60), "an older store migrates up");
        assert!(super::opens_here(60, 60), "a current store opens as it is");
        assert!(!super::opens_here(61, 60), "a newer PM's store is refused");
        assert!(!super::opens_here(i64::MAX, 60));
        assert!(!super::opens_here(-1, 60), "a negative version is no PM's");
        assert!(!super::opens_here(i64::MIN, 60));
    }

    /// The string inside `CHECK (<column> IN (…))` in v60, as its values.
    /// The set a v60 CHECK on `column` allows. A column checked in more than one table (`tier`, on
    /// `mods` and `mod_ledger`) must allow the same set everywhere.
    fn v60_check_set(column: &str) -> Vec<String> {
        let sql = super::MIGRATIONS[59];
        let open = format!("CHECK ({column} IN (");
        let sets: Vec<Vec<String>> = sql
            .match_indices(&open)
            .map(|(at, _)| {
                let start = at + open.len();
                let end = start + sql[start..].find(')').unwrap();
                sql[start..end]
                    .split(',')
                    .map(|v| v.trim().trim_matches('\'').to_string())
                    .collect()
            })
            .collect();
        let first = sets
            .first()
            .unwrap_or_else(|| panic!("v60 has no CHECK on {column}"))
            .clone();
        assert!(
            sets.iter().all(|s| *s == first),
            "v60's CHECKs on {column} disagree: {sets:?}"
        );
        first
    }

    /// I-12: each v60 CHECK set is exactly the set its one owner in Rust holds.
    #[test]
    fn v60_check_sets_match_their_owners() {
        use crate::mods::{ids::Tier, store};
        let owned = |set: &[&str]| set.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(v60_check_set("state"), owned(&store::STATES));
        assert_eq!(
            v60_check_set("installed_from"),
            owned(&store::INSTALLED_FROM)
        );
        assert_eq!(v60_check_set("decision"), owned(&store::DECISIONS));
        assert_eq!(v60_check_set("class"), owned(&store::KV_CLASSES));
        let tiers = [Tier::First, Tier::Second, Tier::Third].map(Tier::as_str);
        assert_eq!(v60_check_set("tier"), owned(&tiers));
        assert_eq!(
            super::MIGRATIONS[59].matches("CHECK (tier IN (").count(),
            2,
            "the pin on mods and on mod_ledger"
        );
        for tier in v60_check_set("tier") {
            assert!(Tier::parse(&tier).is_some(), "{tier} parses as a Tier");
        }
    }

    const SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";
    const INSTALL: &str = "0123456789abcdef";

    fn v60_store() -> (tempfile::TempDir, rusqlite::Connection) {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        (dir, conn)
    }

    fn insert_mod(conn: &rusqlite::Connection, id: &str) -> rusqlite::Result<usize> {
        conn.execute(
            "INSERT INTO mods(id, name, version, tier, author, source_repo, source_commit, signed, \
                              install_id, installed_from, package_sha256, manifest, files) \
             VALUES (?1, 'A mod', '1.0.0', 'first', 'Atlas', 'itsAtlas-org/pm-mods', ?2, 1, ?3, \
                     'catalogue', ?4, '{}', '[]')",
            rusqlite::params![id, COMMIT, INSTALL, SHA],
        )
    }

    fn count(conn: &rusqlite::Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    /// Every connection `db::open` hands out enforces foreign keys, which every cascade below (and
    /// uninstall-as-one-DELETE, spec §1.3) depends on.
    #[test]
    fn v60_connections_enforce_foreign_keys() {
        let (_d, conn) = v60_store();
        assert_eq!(count(&conn, "PRAGMA foreign_keys"), 1);
        let orphan = conn.execute(
            "INSERT INTO mod_grants(mod_id, permission, decision) VALUES ('no.such', 'storage', 'granted')",
            [],
        );
        assert!(orphan.is_err(), "a grant for a mod with no row is refused");
    }

    /// Uninstall is one DELETE of the `mods` row: everything keyed to the mod goes with it, while
    /// the gift attribution and the spend history stay (spec §1.3).
    #[test]
    fn deleting_a_mod_takes_its_data_and_leaves_its_gifts_and_spend() {
        let (_d, conn) = v60_store();
        insert_mod(&conn, "atlas.pinboard").unwrap();
        conn.execute_batch(
            "INSERT INTO documents(vault_path, title, content_hash) VALUES ('n.md', 'N', 'h');
             INSERT INTO projects(name) VALUES ('Atlas');
             INSERT INTO project_milestones(project_name, label, due_date) VALUES ('Atlas', 'pitch', '2026-12-01');
             INSERT INTO tasks(title) VALUES ('call Sam');
             INSERT INTO mod_grants(mod_id, permission, decision) VALUES ('atlas.pinboard', 'storage', 'granted');
             INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.pinboard', 'board', 'content', '{}');
             INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.pinboard', 'layout', 'cache', '[]');
             INSERT INTO mod_doc_data(mod_id, document_id, key, value)
                 VALUES ('atlas.pinboard', (SELECT id FROM documents), 'status', 'x');
             INSERT INTO mod_secrets(mod_id, name, host, header, value)
                 VALUES ('atlas.pinboard', 'token', 'api.example.com', 'Authorization', 's');
             INSERT INTO mod_overlay(mod_id, id, date, label) VALUES ('atlas.pinboard', 'w1:i1', '2026-12-01', 'ship');
             INSERT INTO mod_focus_lines(mod_id, id, text, updated_at)
                 VALUES ('atlas.pinboard', 'l1', 'ship it', '2026-12-01T09:00:00Z');
             INSERT INTO mod_things(mod_id, thing, title) VALUES ('atlas.pinboard', 't1', 'ship it');
             INSERT INTO ai_reservations(mod_id, reserved_usd) VALUES ('atlas.pinboard', 0.02);
             INSERT INTO mod_ledger(mod_id, mod_name, tier, author, source_repo, signed, install_id, task_id) VALUES ('atlas.pinboard', 'Pinboard', 'first', 'Atlas', 'r', 1, '0123456789abcdef', (SELECT id FROM tasks));
             INSERT INTO mod_ledger(mod_id, mod_name, tier, author, source_repo, signed, install_id, milestone_id)
                 VALUES ('atlas.pinboard', 'Pinboard', 'first', 'Atlas', 'r', 1, '0123456789abcdef', (SELECT id FROM project_milestones));
             INSERT INTO usage_log(model, kind, mod_id) VALUES ('m', 'background', 'atlas.pinboard');",
        )
        .unwrap();

        conn.execute("DELETE FROM mods WHERE id = 'atlas.pinboard'", [])
            .unwrap();
        for table in [
            "mod_grants",
            "mod_kv",
            "mod_doc_data",
            "mod_secrets",
            "mod_overlay",
            "mod_focus_lines",
            "mod_things",
            "ai_reservations",
        ] {
            assert_eq!(
                count(&conn, &format!("SELECT count(*) FROM {table}")),
                0,
                "{table} cascades from mods"
            );
        }
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM mod_ledger WHERE mod_id = 'atlas.pinboard'"
            ),
            2,
            "\"made by\" outlives the mod"
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM usage_log WHERE mod_id = 'atlas.pinboard'"
            ),
            1,
            "spend history stays, as \"removed mod\""
        );
        // The gifts themselves were never the mod's to take.
        assert_eq!(count(&conn, "SELECT count(*) FROM tasks"), 1);
        assert_eq!(count(&conn, "SELECT count(*) FROM project_milestones"), 1);
    }

    /// The other direction: each piece of mod data keyed to a core row goes when that row does.
    #[test]
    fn mod_rows_keyed_to_core_rows_cascade_from_them() {
        let (_d, conn) = v60_store();
        insert_mod(&conn, "atlas.map").unwrap();
        conn.execute_batch(
            "INSERT INTO documents(vault_path, title, content_hash) VALUES ('a.md', 'A', 'ha');
             INSERT INTO mod_doc_data(mod_id, document_id, key, value)
                 VALUES ('atlas.map', (SELECT id FROM documents), 'xy', '[0,0]');
             INSERT INTO projects(name) VALUES ('Atlas');
             INSERT INTO project_milestones(project_name, label, due_date) VALUES ('Atlas', 'pitch', '2026-12-01');
             INSERT INTO tasks(title) VALUES ('one'), ('two');
             INSERT INTO mod_ledger(mod_id, mod_name, tier, author, source_repo, signed, install_id, task_id) SELECT 'atlas.map', 'Map', 'first', 'Atlas', 'r', 1, '0123456789abcdef', id FROM tasks;
             INSERT INTO mod_ledger(mod_id, mod_name, tier, author, source_repo, signed, install_id, milestone_id)
                 SELECT 'atlas.map', 'Map', 'first', 'Atlas', 'r', 1, '0123456789abcdef', id FROM project_milestones;",
        )
        .unwrap();

        // A document delete (or a Rebuild) reaches mod storage while the mod is closed (§1.5).
        conn.execute("DELETE FROM documents", []).unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM mod_doc_data"), 0);

        // A gift's attribution goes with the gift, and only with it.
        conn.execute("DELETE FROM tasks WHERE title = 'one'", [])
            .unwrap();
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM mod_ledger WHERE task_id IS NOT NULL"
            ),
            1
        );
        // A project delete cascades to its milestones, and so to their attribution.
        conn.execute("DELETE FROM projects WHERE name = 'Atlas'", [])
            .unwrap();
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM mod_ledger WHERE milestone_id IS NOT NULL"
            ),
            0
        );
        assert_eq!(
            count(&conn, "SELECT count(*) FROM mods"),
            1,
            "the mod is untouched"
        );
    }

    /// Each CHECK and key v60 declares refuses what it exists to refuse, and admits the valid shape
    /// beside it, so none of them is vacuous.
    #[test]
    fn v60_refuses_rows_its_constraints_exist_to_refuse() {
        let (_d, conn) = v60_store();
        // Ids: the coarse superset of the grammar keeps path-shaped and uppercase ids out.
        for bad in [
            "Atlas.map",
            "atlas/map",
            "a.b/../c",
            "atlas.map ",
            "x",
            "atlas.mäp",
        ] {
            assert!(insert_mod(&conn, bad).is_err(), "id {bad:?} refused");
        }
        insert_mod(&conn, "atlas.map").unwrap();
        assert!(insert_mod(&conn, "atlas.map").is_err(), "one row per mod");

        let refused = |sql: &str| {
            assert!(conn.execute(sql, []).is_err(), "refused: {sql}");
        };
        let admitted = |sql: &str| {
            conn.execute(sql, [])
                .unwrap_or_else(|e| panic!("admitted: {sql}: {e}"));
        };

        // mods' own columns.
        refused("UPDATE mods SET state = 'deleted'");
        refused("UPDATE mods SET tier = 'fourth'");
        refused("UPDATE mods SET installed_from = 'web'");
        refused("UPDATE mods SET signed = 2");
        refused("UPDATE mods SET package_sha256 = upper(package_sha256)");
        refused("UPDATE mods SET package_sha256 = substr(package_sha256, 2)");
        refused("UPDATE mods SET package_sha256 = NULL");
        refused("UPDATE mods SET install_id = NULL");
        refused("UPDATE mods SET install_id = upper(install_id)");
        refused("UPDATE mods SET install_id = substr(install_id, 2)");
        refused("UPDATE mods SET install_id = '../0123456789abc'");
        refused(
            "INSERT INTO mods(id, name, version, tier, author, source_repo, source_commit, signed, \
                              installed_from, package_sha256, manifest, files) \
             VALUES ('atlas.other', 'A mod', '1.0.0', 'first', 'Atlas', 'r', 'c', 1, 'catalogue', \
                     '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', '{}', '[]')",
        );
        refused("UPDATE mods SET ai_cap_usd = -1");
        refused("UPDATE mods SET ai_spent_usd = -0.01");
        refused("UPDATE mods SET notify_count = -1");
        admitted("UPDATE mods SET installed_from = 'folder', package_sha256 = NULL");
        admitted(
            "UPDATE mods SET state = 'parked', state_reason = 'files_missing', ai_cap_usd = 1",
        );
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM mods WHERE consented_at IS NULL"
            ),
            1,
            "nothing consents on a mod's behalf"
        );

        refused("INSERT INTO mod_grants(mod_id, permission, decision) VALUES ('atlas.map', 'ai', 'maybe')");
        admitted("INSERT INTO mod_grants(mod_id, permission, decision) VALUES ('atlas.map', 'ai', 'denied')");
        refused("INSERT INTO mod_grants(mod_id, permission, decision) VALUES ('atlas.map', 'ai', 'granted')");

        refused("INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.map', 'k', 'secret', 'v')");
        refused("INSERT INTO mod_kv(mod_id, key, class, value, revision) VALUES ('atlas.map', 'k', 'cache', 'v', 0)");
        refused("INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.map', 'k', 'cache', NULL)");
        admitted(
            "INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.map', 'k', 'cache', 'v')",
        );
        assert_eq!(
            count(&conn, "SELECT revision FROM mod_kv"),
            1,
            "a new row starts at revision 1"
        );

        refused("INSERT INTO mod_overlay(mod_id, id, date, label) VALUES ('atlas.map', 'e', '1-12-2026', 'x')");
        refused("INSERT INTO mod_overlay(mod_id, id, date, label) VALUES ('atlas.map', 'e', '2026-12-01T10:00', 'x')");
        admitted("INSERT INTO mod_overlay(mod_id, id, date, label) VALUES ('atlas.map', 'e', '2026-12-01', 'x')");

        refused("INSERT INTO ai_reservations(mod_id, reserved_usd) VALUES ('atlas.map', -0.5)");

        // A gift names exactly one target, and a target has at most one maker.
        conn.execute_batch(
            "INSERT INTO projects(name) VALUES ('Atlas');
             INSERT INTO project_milestones(project_name, label, due_date) VALUES ('Atlas', 'pitch', '2026-12-01');
             INSERT INTO tasks(title) VALUES ('t');",
        )
        .unwrap();
        // Every column but the target, as a valid row has them; `gift(maker, target)` names both.
        let gift = |maker: &str, target: &str| {
            format!(
                "INSERT INTO mod_ledger(mod_id, mod_name, tier, author, source_repo, signed, \
                                        install_id, {target}) \
                 VALUES ({maker})"
            )
        };
        let atlas_map = "'atlas.map', 'Map', 'first', 'Atlas', 'r', 1, '0123456789abcdef'";
        let task = "(SELECT id FROM tasks)";
        refused(&format!(
            "INSERT INTO mod_ledger(mod_id, mod_name, tier, author, source_repo, signed, install_id) \
             VALUES ({atlas_map})"
        ));
        refused(&gift(
            &format!("{atlas_map}, {task}, (SELECT id FROM project_milestones)"),
            "task_id, milestone_id",
        ));
        refused(&gift(&format!("{atlas_map}, 99999"), "task_id"));
        // The maker is part of every row: a gift without its pin couldn't tell a reinstall from
        // another publisher's mod under the same id, and an unsigned maker's gift without its
        // signedness and install id couldn't tell its own install from a file copying its pin.
        refused(&format!(
            "INSERT INTO mod_ledger(mod_id, mod_name, task_id) VALUES ('atlas.map', 'Map', {task})"
        ));
        for maker in [
            "'atlas.map', 'Map', 'fourth', 'Atlas', 'r', 1, '0123456789abcdef'",
            "'atlas.map', 'Map', 'first', NULL, 'r', 1, '0123456789abcdef'",
            "'atlas.map', 'Map', 'first', 'Atlas', NULL, 1, '0123456789abcdef'",
            "'atlas.map', 'Map', 'first', 'Atlas', 'r', NULL, '0123456789abcdef'",
            "'atlas.map', 'Map', 'first', 'Atlas', 'r', 2, '0123456789abcdef'",
            "'atlas.map', 'Map', 'first', 'Atlas', 'r', 1, NULL",
            "'atlas.map', 'Map', 'first', 'Atlas', 'r', 1, '0123456789ABCDEF'",
            "'atlas.map', 'Map', 'first', 'Atlas', 'r', 1, '0123456789abcde'",
            "'atlas.map', 'Map', 'first', 'Atlas', 'r', 1, '../../0123456789'",
        ] {
            refused(&gift(&format!("{maker}, {task}"), "task_id"));
        }
        admitted(&gift(&format!("{atlas_map}, {task}"), "task_id"));
        refused(&gift(
            &format!(
                "'other.mod', 'Other', 'third', 'Someone', 'x', 0, 'fedcba9876543210', {task}"
            ),
            "task_id",
        ));
        // No FK to mods: a gift from a mod that is no longer installed is still attributable.
        admitted(&gift(
            "'gone.mod', 'Gone', 'third', 'Ramit', 'ramit/gone', 0, 'fedcba9876543210', \
             (SELECT id FROM project_milestones)",
            "milestone_id",
        ));

        admitted("INSERT INTO mcp_clients(name, token_hash) VALUES ('Desk', 'h1')");
        refused("INSERT INTO mcp_clients(name, token_hash) VALUES ('Again', 'h1')");
    }

    // --- v61: the Map leaves core ----------------------------------------------------------------

    /// A real v60 store holding a document and the cache table v16 made, ready for v61.
    fn v60_store_with_a_document() -> (tempfile::TempDir, rusqlite::Connection) {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_keyed(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        apply_through(&conn, 60);
        assert_eq!(user_version(&conn), 60);
        assert!(
            has_table(&conn, "doc_layout"),
            "v60 still has the Map's cache"
        );
        conn.execute_batch(
            "INSERT INTO documents(vault_path, title, content_hash)
                 VALUES ('a.md', 'A', 'ha');
             INSERT INTO doc_layout(document_id, method, x, y)
                 VALUES ((SELECT id FROM documents), 'pca', 0.1, 0.2);",
        )
        .unwrap();
        (dir, conn)
    }

    #[test]
    fn v61_marks_a_store_with_documents_and_drops_the_map_cache() {
        let (_d, conn) = v60_store_with_a_document();
        assert_eq!(marker(&conn), None, "v60 writes no marker");
        super::run(&conn).unwrap();
        assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        assert_eq!(marker(&conn).as_deref(), Some("1"));
        assert!(
            !has_table(&conn, "doc_layout"),
            "the cache table is dropped"
        );
        // The user's document is untouched.
        assert_eq!(count(&conn, "SELECT count(*) FROM documents"), 1);
    }

    #[test]
    fn v61_leaves_a_store_with_no_documents_unmarked() {
        let (_d, conn) = v60_store_with_a_document();
        conn.execute_batch("DELETE FROM documents;").unwrap();
        super::run(&conn).unwrap();
        assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        assert_eq!(marker(&conn), None, "no document, so owed nothing");
        assert!(
            !has_table(&conn, "doc_layout"),
            "the drop does not depend on documents"
        );
    }

    #[test]
    fn v61_keeps_a_marker_that_is_already_there() {
        let (_d, conn) = v60_store_with_a_document();
        conn.execute(
            "INSERT INTO settings(key, value) VALUES ('mods_autoinstall_map', 'kept')",
            [],
        )
        .unwrap();
        super::run(&conn).unwrap();
        assert_eq!(marker(&conn).as_deref(), Some("kept"), "INSERT OR IGNORE");
    }

    /// v61 runs once: a second run changes nothing, and a cleared marker is not written again.
    #[test]
    fn v61_does_not_run_twice() {
        let (_d, conn) = v60_store_with_a_document();
        super::run(&conn).unwrap();
        conn.execute(
            "DELETE FROM settings WHERE key = 'mods_autoinstall_map'",
            [],
        )
        .unwrap();
        super::run(&conn).unwrap();
        assert_eq!(
            marker(&conn),
            None,
            "the install cleared it; a reopen must not re-mark"
        );
    }

    /// A fresh store (v16 to the top in one pass) has neither the table nor the marker.
    #[test]
    fn a_fresh_store_has_no_map_cache_and_no_marker() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        assert!(!has_table(&conn, "doc_layout"));
        assert_eq!(marker(&conn), None);
        // v62 writes neither Pinboard marker for a store that never used it.
        assert_eq!(pinboard_markers(&conn), (None, None));
    }

    // --- v62: the Pinboard's existing-user markers ------------------------------------------------

    /// What a case seeds as the Pinboard's board row (`settings['pinboard']`).
    enum Board {
        Absent,
        Text(&'static str),
        Blob(&'static [u8]),
    }

    /// A real v61 store, ready for v62.
    fn v61_store() -> (tempfile::TempDir, rusqlite::Connection) {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_keyed(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        apply_through(&conn, 61);
        assert_eq!(user_version(&conn), 61);
        (dir, conn)
    }

    fn seed_board(conn: &rusqlite::Connection, board: &Board) {
        match board {
            Board::Absent => {}
            Board::Text(t) => {
                conn.execute(
                    "INSERT INTO settings(key, value) VALUES ('pinboard', ?1)",
                    [t],
                )
                .unwrap();
            }
            Board::Blob(b) => {
                conn.execute(
                    "INSERT INTO settings(key, value) VALUES ('pinboard', ?1)",
                    [b],
                )
                .unwrap();
            }
        }
    }

    /// Insert one document per entry; the id is the `source_id` (None is a NULL one). Each gets a
    /// distinct vault_path and content_hash, which the table makes UNIQUE.
    fn seed_documents(conn: &rusqlite::Connection, source_ids: &[Option<&str>]) {
        for (i, sid) in source_ids.iter().enumerate() {
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash, source_id) \
                 VALUES (?1, 'd', ?2, ?3)",
                rusqlite::params![format!("d{i}.md"), format!("h{i}"), sid],
            )
            .unwrap();
        }
    }

    /// The board row as the store holds it: its rowid and its bytes, whatever the type.
    fn board_row(conn: &rusqlite::Connection) -> Option<(i64, Vec<u8>)> {
        conn.query_row(
            "SELECT rowid, CAST(value AS BLOB) FROM settings WHERE key = 'pinboard'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()
    }

    /// Run v62's SQL over a seeded store inside a transaction, read the two markers, and roll
    /// back, so one store serves every case. The board row must come out with the same rowid and
    /// bytes it went in with: v62 never writes it. The run result is unwrapped on purpose: a
    /// "malformed JSON" error is what the bare spec form raises, and it must fail the case.
    fn v62_markers(
        conn: &rusqlite::Connection,
        board: &Board,
        docs: &[Option<&str>],
        preseed: bool,
    ) -> (Option<String>, Option<String>) {
        conn.execute_batch("BEGIN").unwrap();
        seed_board(conn, board);
        seed_documents(conn, docs);
        if preseed {
            conn.execute_batch(
                "INSERT INTO settings(key, value) VALUES ('mods_autoinstall_pinboard', 'kept');
                 INSERT INTO settings(key, value) VALUES ('pinboard_move_pending', 'kept');",
            )
            .unwrap();
        }
        let before = board_row(conn);
        conn.execute_batch(super::MIGRATIONS[61]).unwrap();
        let after = board_row(conn);
        let markers = pinboard_markers(conn);
        conn.execute_batch("ROLLBACK").unwrap();
        assert_eq!(before, after, "v62 never touches the board row");
        markers
    }

    fn yes(b: bool) -> Option<String> {
        b.then(|| "1".to_string())
    }

    /// One row of the case table: name, board, documents' source ids, owed the mod, owed a copy.
    type Case = (
        &'static str,
        Board,
        &'static [Option<&'static str>],
        bool,
        bool,
    );

    /// The case table the PR description quotes (plan section 5, 17 cases and the extras): which
    /// stores are owed the mod (autoinstall) and which are owed a board copy (pending). It runs
    /// on the bundled SQLCipher build, the only engine PM ships.
    #[test]
    fn v62_marks_exactly_the_stores_that_used_the_pinboard() {
        let (_d, conn) = v61_store();
        const NOTE_ID: &[Option<&str>] = &[Some("note:abc")];
        let widget = r#"{"version":1,"widgets":[{"id":"w1","type":"note"}]}"#;
        let v9_board = r#"{"version":9,"widgets":[{"id":"a"},{"id":"b"}],"folders":[]}"#;
        // (case, board, documents, owed the mod, owed a copy)
        let cases: Vec<Case> = vec![
            ("1 no row", Board::Absent, &[], false, false),
            ("2 empty string", Board::Text(""), &[], false, false),
            ("3 whitespace", Board::Text("  \n"), &[], false, true),
            ("4 garbage", Board::Text("- a note"), &[], false, true),
            ("5 json null", Board::Text("null"), &[], false, true),
            ("6 json array", Board::Text("[1,2]"), &[], false, true),
            (
                "7 no widgets key",
                Board::Text(r#"{"a":1}"#),
                &[],
                false,
                true,
            ),
            (
                "8 widgets not a list",
                Board::Text(r#"{"widgets":5}"#),
                &[],
                false,
                true,
            ),
            (
                "9 empty widget list",
                Board::Text(r#"{"widgets":[]}"#),
                &[],
                false,
                true,
            ),
            ("10 one widget", Board::Text(widget), &[], true, true),
            ("11 v9 board", Board::Text(v9_board), &[], true, true),
            (
                "12 empty board, note",
                Board::Text(r#"{"widgets":[]}"#),
                NOTE_ID,
                true,
                true,
            ),
            (
                "13 only a chat note",
                Board::Absent,
                &[Some("note:chat-12")],
                false,
                false,
            ),
            (
                "14 upper-case NOTE:",
                Board::Absent,
                &[Some("NOTE:abc")],
                false,
                false,
            ),
            (
                "15 no board, a note",
                Board::Absent,
                &[Some("note:x")],
                true,
                false,
            ),
            (
                "16 blob value",
                Board::Blob(b"{\"widgets\":[1]}"),
                &[],
                false,
                true,
            ),
            // Extras beyond the plan's 17.
            (
                "e1 widgets an object",
                Board::Text(r#"{"widgets":{}}"#),
                &[],
                false,
                true,
            ),
            (
                "e2 not valid json",
                Board::Text("{widgets:[1]}"),
                &[],
                false,
                true,
            ),
            (
                "e3 widgets and a chat note",
                Board::Text(widget),
                &[Some("note:chat-1")],
                true,
                true,
            ),
            (
                "e4 bare note:",
                Board::Absent,
                &[Some("note:")],
                true,
                false,
            ),
            (
                "e5 bare note:chat-",
                Board::Absent,
                &[Some("note:chat-")],
                false,
                false,
            ),
            ("e6 NULL source_id", Board::Absent, &[None], false, false),
            ("e7 zero-length blob", Board::Blob(b""), &[], false, false),
            (
                "e8 a chat note and an ordinary one",
                Board::Absent,
                &[Some("note:chat-1"), Some("note:b")],
                true,
                false,
            ),
        ];
        for (name, board, docs, auto, pending) in cases {
            let got = v62_markers(&conn, &board, docs, false);
            assert_eq!(got, (yes(auto), yes(pending)), "case {name}");
        }
        // Nothing leaked out of the rolled-back cases.
        assert_eq!(pinboard_markers(&conn), (None, None));
        assert_eq!(count(&conn, "SELECT count(*) FROM documents"), 0);
    }

    /// Case 17: markers already there (the install cleared them, or a restore set them) keep
    /// their value, and running the statements again changes nothing.
    #[test]
    fn v62_keeps_markers_that_are_already_there() {
        let (_d, conn) = v61_store();
        let board = Board::Text(r#"{"widgets":[{"id":"w"}]}"#);
        let got = v62_markers(&conn, &board, &[Some("note:x")], true);
        assert_eq!(got, (Some("kept".into()), Some("kept".into())));

        // A second run over a store that already has them is the same.
        conn.execute_batch("BEGIN").unwrap();
        seed_board(&conn, &board);
        conn.execute_batch(super::MIGRATIONS[61]).unwrap();
        let first = pinboard_markers(&conn);
        assert_eq!(first, (yes(true), yes(true)));
        conn.execute_batch(super::MIGRATIONS[61]).unwrap();
        assert_eq!(pinboard_markers(&conn), first);
        conn.execute_batch("ROLLBACK").unwrap();
    }

    /// The tripwire: the spec's bare form (no CASE wrapper) raises on a board that is not JSON,
    /// which would stop the store opening on every launch. This is why the SQL carries the
    /// wrapper; if a future SQLite stops raising here, the wrapper is merely belt and braces.
    #[test]
    fn the_bare_widget_count_raises_on_a_board_that_is_not_json() {
        let (_d, conn) = v61_store();
        conn.execute(
            "INSERT INTO settings(key, value) VALUES ('pinboard', '- a note')",
            [],
        )
        .unwrap();
        let err = conn
            .query_row(
                "SELECT json_array_length(value, '$.widgets') FROM settings WHERE key = 'pinboard'",
                [],
                |r| r.get::<_, Option<i64>>(0),
            )
            .unwrap_err();
        assert!(err.to_string().contains("malformed JSON"), "got: {err}");
    }

    /// The whole ladder from v61 over a store with a real board: it opens at the top, both
    /// markers are written, and the board's bytes are exactly what they were.
    #[test]
    fn v62_through_run_marks_a_real_board_and_leaves_its_bytes() {
        let (_d, conn) = v61_store();
        let board = r#"{"version":9,"widgets":[{"id":"w1","type":"note","text":"café \n"}]}"#;
        seed_board(&conn, &Board::Text(board));
        let before = board_row(&conn);
        super::run(&conn).unwrap();
        assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        assert!(super::MIGRATIONS.len() >= 62);
        assert_eq!(pinboard_markers(&conn), (yes(true), yes(true)));
        assert_eq!(board_row(&conn), before, "the board row is untouched");
    }

    /// A board that is not JSON must not stop the store opening: `run` is `Ok`, the board is
    /// owed a copy (the handover decides what to do with it) and is not a reason to install.
    #[test]
    fn v62_through_run_opens_a_store_whose_board_is_garbage() {
        let (_d, conn) = v61_store();
        seed_board(&conn, &Board::Text("- a note"));
        let before = board_row(&conn);
        super::run(&conn).expect("a garbage board must not fail the migration");
        assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        assert_eq!(pinboard_markers(&conn), (None, yes(true)));
        assert_eq!(board_row(&conn), before);
    }

    /// A store that never used the Pinboard comes out of v62 with neither marker (it installs the
    /// mod from the Mods tab if it wants it).
    #[test]
    fn v62_leaves_a_store_that_never_used_the_pinboard_alone() {
        let (_d, conn) = v61_store();
        super::run(&conn).unwrap();
        assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        assert_eq!(pinboard_markers(&conn), (None, None));
        assert_eq!(board_row(&conn), None, "v62 does not invent a board row");
    }

    // --- v64: the usage detail columns ------------------------------------------------------------

    /// The six values a v64 row can carry, read back in column order.
    type DetailRow = (
        Option<String>,
        Option<i64>,
        Option<i64>,
        Option<i64>,
        Option<String>,
        Option<String>,
    );

    fn detail_of(conn: &rusqlite::Connection, model: &str) -> DetailRow {
        conn.query_row(
            "SELECT served_provider, cached_tokens, cache_write_tokens, thinking_tokens, outcome, \
                    cost_note FROM usage_log WHERE model = ?1",
            [model],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .unwrap()
    }

    /// After v64 `usage_log` carries the served provider, the cache and thinking counts, the outcome
    /// and the cost note; a row that sets none of them (every row from before v64) reads NULL, and the
    /// index on (served_provider, created_at) exists. The same table still admits the kinds v36 relaxed
    /// it for, so the RESET at the top of v64 left the earlier patch alone.
    #[test]
    fn usage_log_carries_provider_columns_after_v64() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();

        conn.execute(
            "INSERT INTO usage_log(model, kind, served_provider, cached_tokens, cache_write_tokens, \
                                   thinking_tokens, outcome, cost_note) \
             VALUES ('anthropic/m', 'chat_summary', 'anthropic', 40, 8, 70, 'truncated', 'partial_usage')",
            [],
        )
        .expect("the v64 columns accept a fully tagged row, on the v36-relaxed table");
        conn.execute(
            "INSERT INTO usage_log(model, kind) VALUES ('old/m', 'background')",
            [],
        )
        .unwrap();

        assert_eq!(
            detail_of(&conn, "anthropic/m"),
            (
                Some("anthropic".into()),
                Some(40),
                Some(8),
                Some(70),
                Some("truncated".into()),
                Some("partial_usage".into())
            )
        );
        assert_eq!(
            detail_of(&conn, "old/m"),
            (None, None, None, None, None, None),
            "a row that sets none of them reads NULL"
        );
        let plan: String = conn
            .query_row(
                "EXPLAIN QUERY PLAN SELECT SUM(cost_usd) FROM usage_log \
                 WHERE served_provider = 'openai' AND created_at >= '2026-11-27T00:00:00.000Z'",
                [],
                |r| r.get(3),
            )
            .unwrap();
        assert!(
            plan.contains("idx_usage_log_provider_created"),
            "a day's sum for one provider reads the index: {plan}"
        );
    }

    /// The index is the first one created on the v36-patched `usage_log` since v7, so it is proved on
    /// the real ladder: a store at v62 (patched table, rows already in it) climbs to the top with the
    /// rows intact and NULL in the new columns, the index exists, and the file REOPENS and takes a
    /// tagged row (a stale schema parse after the patch would fault here, not at the migration).
    #[test]
    fn v64_climbs_a_v36_patched_store_and_it_reopens() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, 62);
            assert_eq!(user_version(&conn), 62);
            conn.execute(
                "INSERT INTO usage_log(model, kind, prompt_tokens, completion_tokens, cost_usd, provider) \
                 VALUES ('vendor/old', 'chat_title', 11, 3, 0.02, 'cloud')",
                [],
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
            assert_eq!(
                detail_of(&conn, "vendor/old"),
                (None, None, None, None, None, None)
            );
            let (tokens, cost): (i64, f64) = conn
                .query_row(
                    "SELECT prompt_tokens, cost_usd FROM usage_log WHERE model = 'vendor/old'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!((tokens, cost), (11, 0.02), "the old row is untouched");
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        let index: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master \
                 WHERE type = 'index' AND name = 'idx_usage_log_provider_created'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(index, 1);
        conn.execute(
            "INSERT INTO usage_log(model, kind, served_provider) VALUES ('openai/m', 'chat', 'openai')",
            [],
        )
        .unwrap();
    }

    /// The store a user on 3.202.0 actually has is AT v63 (Contacts' people tables), not v62: it takes
    /// only v64, the old usage row reads NULL in every new column, the index exists after a reopen,
    /// and the people tables and the person already in them come through untouched.
    #[test]
    fn v64_climbs_a_v63_store_leaving_the_people_tables_alone() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, 63);
            assert_eq!(user_version(&conn), 63);
            conn.execute(
                "INSERT INTO usage_log(model, kind, prompt_tokens, completion_tokens, cost_usd, provider) \
                 VALUES ('vendor/old', 'chat_title', 11, 3, 0.02, 'cloud')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO people(uid, display_name) VALUES ('aa11', 'Sam Example')",
                [],
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
            assert_eq!(
                detail_of(&conn, "vendor/old"),
                (None, None, None, None, None, None)
            );
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        let index: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master \
                 WHERE type = 'index' AND name = 'idx_usage_log_provider_created'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(index, 1);
        assert!(has_table(&conn, "people") && has_table(&conn, "interaction_people"));
        let name: String = conn
            .query_row(
                "SELECT display_name FROM people WHERE uid = 'aa11'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(name, "Sam Example", "Contacts' data is untouched");
    }

    /// v64 only ADDs columns and an index: the SQL holds no UPDATE, DELETE, DROP or RENAME, so no
    /// `guard:allow` is needed and an old row can only read NULL.
    #[test]
    fn v64_is_additive_only() {
        let sql = super::MIGRATIONS[63].to_uppercase();
        for forbidden in ["UPDATE ", "DELETE ", "DROP ", "RENAME ", "GUARD:ALLOW"] {
            assert!(!sql.contains(forbidden), "v64 must not contain {forbidden}");
        }
        assert_eq!(sql.matches("ADD COLUMN").count(), 6);
        assert_eq!(sql.matches("CREATE INDEX").count(), 1);
    }

    /// The store a user on 3.215.0 has is at v64: it takes only v65, an event mirrored before it reads
    /// NULL in both zone columns (the next full sync fills them), every other column of that row is
    /// untouched, and the file reopens and takes a row with both zones.
    #[test]
    fn v65_climbs_a_v64_store_and_old_events_read_no_zone() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, 64);
            assert_eq!(user_version(&conn), 64);
            conn.execute(
                "INSERT INTO calendar_events(id, calendar_id, summary, start, end, all_day, event_type) \
                 VALUES ('c:e1', 'c', 'Flight to Paris', '2026-11-20T09:00:00Z', \
                         '2026-11-20T10:20:00Z', 0, 'fromGmail')",
                [],
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
            let row: (String, String, Option<String>, Option<String>) = conn
                .query_row(
                    "SELECT summary, event_type, start_zone, end_zone FROM calendar_events \
                     WHERE id = 'c:e1'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .unwrap();
            assert_eq!(
                row,
                ("Flight to Paris".into(), "fromGmail".into(), None, None),
                "the old row is untouched and has no zones yet"
            );
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        conn.execute(
            "INSERT INTO calendar_events(id, calendar_id, summary, start, all_day, start_zone, end_zone) \
             VALUES ('c:e2', 'c', 'Flight home', '2026-11-27T18:00:00Z', 0, \
                     'Europe/Paris', 'Europe/London')",
            [],
        )
        .expect("the reopened store takes a row with both zones");
    }

    /// v65 only ADDs the two zone columns: no UPDATE, DELETE, DROP or RENAME, no index, so no
    /// `guard:allow` is needed and an old row can only read NULL.
    #[test]
    fn v65_is_additive_only() {
        let sql = super::MIGRATIONS[64].to_uppercase();
        for forbidden in ["UPDATE ", "DELETE ", "DROP ", "RENAME ", "GUARD:ALLOW"] {
            assert!(!sql.contains(forbidden), "v65 must not contain {forbidden}");
        }
        assert_eq!(sql.matches("ADD COLUMN").count(), 2);
        assert_eq!(sql.matches("ALTER TABLE CALENDAR_EVENTS").count(), 2);
        assert!(!sql.contains("CREATE "));
    }

    /// The store a user before Apple calendars has is at v65: it takes only v66, keeps its calendars
    /// and events, and the new tables hold rows that go when their calendar's row goes.
    #[test]
    fn v66_climbs_a_v65_store_and_the_icloud_copy_cascades_with_its_calendar() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, 65);
            assert!(!has_table(&conn, "icloud_calendar_objects"));
            conn.execute_batch(
                "INSERT INTO connector_sources(id, provider, service, label, account_email) \
                     VALUES ('s', 'icloud', 'calendar', 'a', 'ramit@example.org'); \
                 INSERT INTO calendars(id, source_id, provider, name) VALUES ('c', 's', 'icloud', 'Home'); \
                 INSERT INTO calendar_events(id, calendar_id, summary, start, all_day) \
                     VALUES ('c:e1', 'c', 'Dentist', '2026-11-20T09:00:00Z', 0);",
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        let events: i64 = conn
            .query_row("SELECT COUNT(*) FROM calendar_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(events, 1, "what was mirrored is untouched");
        conn.execute_batch(
            "INSERT INTO icloud_calendar_objects(calendar_id, href, etag) VALUES ('c', '/a.ics', 'e'); \
             INSERT INTO icloud_calendar_state(calendar_id, objects, complete) VALUES ('c', 1, 1); \
             DELETE FROM calendars WHERE id = 'c';",
        )
        .unwrap();
        let left: i64 = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM icloud_calendar_objects) + \
                        (SELECT COUNT(*) FROM icloud_calendar_state)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(left, 0);
    }

    /// v66 only creates its two tables: nothing existing is changed.
    #[test]
    fn v66_is_additive_only() {
        let sql = super::MIGRATIONS[65].to_uppercase();
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "v66 must not contain {forbidden}");
        }
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
    }

    /// The store a user before the address search has is at v66: it takes only v67, an address saved
    /// before it reads no pin, every other column of that row is untouched, and the file reopens and takes a pin.
    #[test]
    fn v67_climbs_a_v66_store_and_old_addresses_read_no_pin() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        let pin = r#"{"lat":51.503488,"lon":-0.127697,"precision":"building","country_code":"GB","source":"photon","at":"2026-12-18"}"#;
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, 66);
            assert_eq!(user_version(&conn), 66);
            conn.execute(
                "INSERT INTO people(uid, display_name) VALUES ('u1', 'Ada Example')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO person_details(person_id, kind, label, value, parts) \
                 VALUES (1, 'address', 'Home', '1 Example Road\nLeeds', '{\"street\":\"1 Example Road\"}')",
                [],
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
            let row: (String, String, Option<String>, Option<String>) = conn
                .query_row(
                    "SELECT label, value, parts, place FROM person_details WHERE person_id = 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .unwrap();
            assert_eq!(
                row,
                (
                    "Home".into(),
                    "1 Example Road\nLeeds".into(),
                    Some("{\"street\":\"1 Example Road\"}".into()),
                    None
                ),
                "the old row is untouched and has no pin yet"
            );
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        conn.execute(
            "UPDATE person_details SET place = ?1 WHERE person_id = 1",
            [pin],
        )
        .expect("the reopened store takes a pin");
        let kept: String = conn
            .query_row(
                "SELECT place FROM person_details WHERE person_id = 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, pin);
    }

    /// A store this build has opened is one a build from before the document editor refuses, and that is
    /// all the step does: the schema and what is in it are the same on both sides of it.
    #[test]
    fn the_document_editors_step_only_shuts_older_builds_out() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let before = super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("document-editor barrier"))
            .expect("the step is there");
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_keyed(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        apply_through(&conn, before);
        conn.execute(
            "INSERT INTO documents(vault_path, title, content_hash) VALUES ('a.md', 'A', 'h')",
            [],
        )
        .unwrap();
        let everything = || -> Vec<(String, Option<String>)> {
            let mut stmt = conn
                .prepare("SELECT name, sql FROM sqlite_master ORDER BY type, name")
                .unwrap();
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
            rows.map(|r| r.unwrap()).collect()
        };
        let was = everything();
        conn.execute_batch(super::MIGRATIONS[before]).unwrap();
        conn.pragma_update(None, "user_version", (before + 1) as i64)
            .unwrap();
        assert_eq!(everything(), was);
        assert!(!super::opens_here(user_version(&conn), before));
        assert!(super::opens_here(user_version(&conn), before + 1));
        super::run(&conn).expect("and this build opens it");
    }

    /// v67 only ADDs the one column: no UPDATE, DELETE, DROP or RENAME, no index, so no
    /// `guard:allow` is needed and an old row can only read NULL.
    #[test]
    fn v67_is_additive_only() {
        let sql = super::MIGRATIONS[66].to_uppercase();
        for forbidden in ["UPDATE ", "DELETE ", "DROP ", "RENAME ", "GUARD:ALLOW"] {
            assert!(!sql.contains(forbidden), "v67 must not contain {forbidden}");
        }
        assert_eq!(sql.matches("ADD COLUMN").count(), 1);
        assert_eq!(sql.matches("ALTER TABLE PERSON_DETAILS").count(), 1);
        assert!(!sql.contains("CREATE "));
    }

    /// The store a user before sublabels has is at v67: it takes only v68. A label with a "/" in its name is
    /// still an ordinary one, beside the label it reads as being under; who carries what, and what each label
    /// is at Google, are untouched; and the reopened file takes a sublabel, which outlives its parent's row.
    #[test]
    fn v68_climbs_a_v67_store_and_makes_no_sublabel_of_a_slash() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, 67);
            assert_eq!(user_version(&conn), 67);
            conn.execute_batch(
                "INSERT INTO people(uid, display_name) VALUES ('u1', 'Ada Example'); \
                 INSERT INTO contact_labels(uid, name, name_key) VALUES \
                     ('l1', 'Friends', 'friends'), ('l2', 'Friends/Hiking', 'friends/hiking'); \
                 INSERT INTO person_labels(person_id, label_id) VALUES (1, 2); \
                 INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
                     VALUES (2, 'google', 'ramit@example.org', 'contactGroups/a', 'e1');",
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        type Row = (String, String, Option<i64>, i64);
        let rows: Vec<Row> = conn
            .prepare("SELECT name, name_key, parent_id, inherit FROM contact_labels ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let row = |name: &str| (name.to_string(), name.to_lowercase(), None, 1);
        assert_eq!(rows, [row("Friends"), row("Friends/Hiking")]);
        let carried: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM person_labels pl JOIN label_sources s USING (label_id) \
                  WHERE pl.person_id = 1 AND s.external_id = 'contactGroups/a' AND s.etag = 'e1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(carried, 1, "who carries it, and what it is at Google");
        conn.execute_batch(
            "UPDATE contact_labels SET parent_id = 1 WHERE id = 2; \
             DELETE FROM contact_labels WHERE id = 1;",
        )
        .expect("the reopened store takes a sublabel");
        let left: (String, Option<i64>) = conn
            .query_row("SELECT name, parent_id FROM contact_labels", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(left, ("Friends/Hiking".into(), None));
        assert!(conn
            .execute("UPDATE contact_labels SET inherit = 2", [])
            .is_err());
        assert!(conn
            .execute("UPDATE contact_labels SET parent_id = 99", [])
            .is_err());
    }

    /// v68 only ADDs its two columns and an index: no UPDATE, DELETE of rows, DROP or RENAME, so every label
    /// from before is at the top and no `guard:allow` is needed.
    #[test]
    fn v68_is_additive_only() {
        let sql = super::MIGRATIONS[67].to_uppercase();
        for forbidden in ["UPDATE ", "DELETE FROM", "DROP ", "RENAME ", "GUARD:ALLOW"] {
            assert!(!sql.contains(forbidden), "v68 must not contain {forbidden}");
        }
        assert_eq!(sql.matches("ADD COLUMN").count(), 2);
        assert_eq!(sql.matches("ALTER TABLE CONTACT_LABELS").count(), 2);
        assert_eq!(sql.matches("CREATE INDEX").count(), 1);
        assert!(!sql.contains("CREATE TABLE"));
    }

    /// A store from before end dates takes the one step: its preferences come out undated, word for
    /// word as they were, and still reach a prompt.
    #[test]
    fn preferences_gain_an_end_date_and_old_ones_have_none() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let step = super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("ADD COLUMN ends_on"))
            .expect("the step is there");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, step);
            conn.execute_batch(
                "INSERT INTO preferences(scope, value) VALUES ('global', 'strong tea');",
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        let (value, ends_on): (String, Option<String>) = conn
            .query_row("SELECT value, ends_on FROM preferences", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!((value.as_str(), ends_on), ("strong tea", None));
        let got = crate::preferences::relevant_preferences(
            &conn,
            crate::preferences::PrefContext::global(),
        )
        .unwrap();
        assert_eq!(got.len(), 1);

        let sql = super::MIGRATIONS[step].to_uppercase();
        for forbidden in ["UPDATE ", "DELETE FROM", "DROP ", "RENAME ", "GUARD:ALLOW"] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// A store from before v74 takes the one step: a milestone already in progress comes out with no date,
    /// so nothing is said of it, and the flags kept from before are as they were. The reopened store
    /// takes the new kind of flag and still refuses one that isn't a kind.
    #[test]
    fn a_milestones_progress_gains_a_date_and_old_ones_have_none() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let step = super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("ADD COLUMN status_changed_at"))
            .expect("the step is there");
        // From the step before, and from v42 (where `status` came), so that the steps between leave the
        // schema stale in the same run.
        for from in [step, 42] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("pm.sqlite");
            {
                let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
                apply_through(&conn, from);
                conn.execute_batch(
                    "INSERT INTO projects(name) VALUES ('Atlas'); \
                     INSERT INTO project_milestones(id, project_name, label, status, updated_at) \
                         VALUES (1, 'Atlas', 'pitch', 'in_progress', '2020-01-01T00:00:00Z'); \
                     INSERT INTO flags(anchor_kind, anchor, type) VALUES ('milestone', '1', 'overdue');",
                )
                .unwrap();
                super::run(&conn).unwrap();
                assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
            }
            let conn = crate::db::open(&path, DB_KEY).unwrap();
            let dates: (Option<String>, Option<String>) = conn
                .query_row(
                    "SELECT status_changed_at, in_progress_quiet_until FROM project_milestones",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!(dates, (None, None));
            let all = crate::milestones::list_all(&conn, "2026-12-29").unwrap();
            assert_eq!(all[0].in_progress_days, None);
            assert_eq!(count(&conn, "SELECT COUNT(*) FROM flags"), 1);
            let flag = |kind: &str| {
                conn.execute(
                    "INSERT INTO flags(anchor_kind, anchor, type) VALUES ('milestone', '1', ?1)",
                    [kind],
                )
            };
            flag("long-in-progress").expect("the new kind");
            assert!(flag("nonsense").is_err());
        }

        // Nothing of the person's is written: the one UPDATE is of the schema's own text.
        let sql = super::MIGRATIONS[step].to_uppercase();
        for forbidden in ["DELETE FROM", "DROP ", "RENAME ", "GUARD:ALLOW"] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("UPDATE ").count(), 1);
    }

    /// A store from before versions takes the one step: its documents are as they were and none of them
    /// is an old version (#1452).
    #[test]
    fn documents_gain_their_version_links_and_old_ones_have_none() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let step = super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("ADD COLUMN version_key"))
            .expect("the step is there");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, step);
            conn.execute_batch(
                "INSERT INTO documents(id, vault_path, title, content_hash) \
                 VALUES (1, 'lease.md', 'Lease', 'h1');",
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        let doc = crate::ingest::load_document(&conn, 1).unwrap();
        assert_eq!(doc.title, "Lease");
        assert!(doc.newer_version.is_none());

        let sql = super::MIGRATIONS[step].to_uppercase();
        for forbidden in ["UPDATE ", "DELETE FROM", "DROP ", "RENAME ", "GUARD:ALLOW"] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// A store from before shapes takes the one step: its documents are as they were, and nothing is said of
    /// how they looked before.
    #[test]
    fn document_shapes_climbs_an_older_store_empty() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let step = super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("CREATE TABLE document_shapes"))
            .expect("the step is there");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, step);
            assert!(!has_table(&conn, "document_shapes"));
            conn.execute_batch(
                "INSERT INTO documents(id, vault_path, title, content_hash) \
                 VALUES (1, 'lease.md', 'Lease', 'h1');",
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM documents"), 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM document_shapes"), 0);

        let sql = super::MIGRATIONS[step].to_uppercase();
        for forbidden in ["UPDATE ", "DELETE FROM", "DROP ", "RENAME ", "GUARD:ALLOW"] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// Where the step that makes `event_projects` sits, found by the table's name so a renumbering
    /// moves nothing here.
    fn event_projects_step() -> usize {
        super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("CREATE TABLE event_projects"))
            .expect("the step is there")
    }

    /// The store a user before event links has takes the one step: their projects and mirrored events are
    /// untouched and nothing is linked by it. In the reopened file one event has one answer per slot, a
    /// "no project" stands on its own, a project that isn't there is refused, and a link goes with its project.
    #[test]
    fn event_projects_climbs_an_older_store_empty_and_its_links_go_with_their_project() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, event_projects_step());
            assert!(!has_table(&conn, "event_projects"));
            conn.execute_batch(
                "INSERT INTO projects(name) VALUES ('Atlas'); \
                 INSERT INTO connector_sources(id, provider, service, label, account_email) \
                     VALUES ('s', 'google', 'calendar', 'a', 'ramit@example.org'); \
                 INSERT INTO calendars(id, source_id, provider, name) VALUES ('c', 's', 'google', 'Home'); \
                 INSERT INTO calendar_events(id, calendar_id, summary, start, all_day, uid) \
                     VALUES ('c:e1', 'c', 'Atlas sync', '2026-11-20T09:00:00Z', 0, 'e1@example.org');",
            )
            .unwrap();
            super::run(&conn).unwrap();
            assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        for (table, rows) in [
            ("projects", 1),
            ("calendar_events", 1),
            ("event_projects", 0),
        ] {
            let sql = format!("SELECT COUNT(*) FROM {table}");
            assert_eq!(count(&conn, &sql), rows, "{table} after the step");
        }

        conn.execute_batch(
            "INSERT INTO event_projects(event_uid, project_name) VALUES ('e1@example.org', 'Atlas'); \
             INSERT INTO event_projects(event_uid, event_start, project_name) \
                 VALUES ('e1@example.org', '2026-11-20T09:00:00Z', 'Atlas'); \
             INSERT INTO event_projects(event_uid) VALUES ('e2@example.org');",
        )
        .expect("the whole event, one occurrence of it, and another that belongs to none");
        assert!(
            conn.execute(
                "INSERT INTO event_projects(event_uid, project_name) VALUES ('e1@example.org', NULL)",
                [],
            )
            .is_err(),
            "one answer per event and slot"
        );
        assert!(
            conn.execute(
                "INSERT INTO event_projects(event_uid, project_name) VALUES ('e3@example.org', 'Nowhere')",
                [],
            )
            .is_err(),
            "a project that isn't there"
        );
        conn.execute("DELETE FROM projects WHERE name = 'Atlas'", [])
            .unwrap();
        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM event_projects WHERE event_uid = 'e1@example.org'"
            ),
            0,
            "its links go with it, none left behind as a \"no project\""
        );
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM event_projects"), 1);
    }

    /// The step for what was filed only adds a table and indexes, over a store that has mail already.
    #[test]
    fn the_filing_step_only_adds_and_keeps_the_mail() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let step = super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("CREATE TABLE mail_filings"))
            .expect("the step is there");
        let sql = super::MIGRATIONS[step].to_uppercase();
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, step);
            conn.execute_batch(
                "INSERT INTO connector_sources(id, provider, service, label, account_email) \
                     VALUES ('m', 'icloud', 'mail', 'a', 'mia@example.org'); \
                 INSERT INTO mail_folders(id, source_id, path, name, role) \
                     VALUES (1, 'm', 'INBOX', 'Inbox', 'inbox'); \
                 INSERT INTO mail_messages(folder_id, uid, from_name, from_address, recipients, subject, \
                     received_at, seen, flagged, answered, files) \
                     VALUES (1, 5, 'Tom', 'tom@example.org', '{}', 'Hi', '2026-12-29T09:00:00Z', 0, 0, 0, '[]');",
            )
            .unwrap();
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM mail_messages"), 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM mail_filings"), 0);
    }

    /// Mail's step only creates its two tables and their indexes, on a store from before it too, and what is
    /// in them goes with the account.
    #[test]
    fn the_mail_step_only_adds_and_a_mailbox_goes_with_its_account() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let step = super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("CREATE TABLE mail_messages"))
            .expect("the step is there");
        let sql = super::MIGRATIONS[step].to_uppercase();
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, step);
            conn.execute_batch(
                "INSERT INTO connector_sources(id, provider, service, label, account_email) \
                     VALUES ('m', 'icloud', 'mail', 'a', 'mia@example.org');",
            )
            .unwrap();
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        assert_eq!(user_version(&conn), super::MIGRATIONS.len() as i64);
        conn.execute_batch(
            "INSERT INTO mail_folders(id, source_id, path, name, role) \
                 VALUES (1, 'm', 'INBOX', 'Inbox', 'inbox'); \
             INSERT INTO mail_messages(folder_id, uid, from_name, from_address, recipients, subject, \
                 received_at, seen, flagged, answered, files) \
                 VALUES (1, 5, 'Tom', 'tom@example.org', '{}', 'Hi', '2026-12-29T09:00:00Z', 0, 0, 0, '[]');",
        )
        .unwrap();
        conn.execute("DELETE FROM connector_sources WHERE id = 'm'", [])
            .unwrap();
        for table in ["mail_folders", "mail_messages"] {
            assert_eq!(count(&conn, &format!("SELECT COUNT(*) FROM {table}")), 0);
        }
    }

    /// The mods' lines for Focus: one new table, and nothing else is touched.
    #[test]
    fn the_focus_lines_step_only_creates_its_table() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE mod_focus_lines"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE ").count(), 1);
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// How long a line stands: two columns that may be empty, and nothing else is touched.
    #[test]
    fn the_focus_times_step_only_adds_columns() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("ADD COLUMN shows_from"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(
            sql.matches("ALTER TABLE MOD_FOCUS_LINES ADD COLUMN")
                .count(),
            2
        );
        assert_eq!(sql.matches(';').count(), 2);
        assert!(!sql.contains("NOT NULL") && !sql.contains("DEFAULT"));
    }

    /// What is watched: three new tables with their indexes, and nothing else is touched.
    #[test]
    fn the_watch_step_only_creates_its_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE watches"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 3);
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// Where entries are filed: two new tables and one column that says "off".
    #[test]
    fn the_entry_filing_step_only_adds() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE entry_filings"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
        assert_eq!(sql.matches("ALTER TABLE").count(), 1);
        assert!(sql.contains("ADD COLUMN SORTING TEXT NOT NULL DEFAULT 'OFF'"));
        for forbidden in ["UPDATE ", "DELETE ", "DROP ", "RENAME ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// What Focus showed is one new table.
    #[test]
    fn the_focus_shown_step_only_creates_its_table() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE focus_shown"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches(" TABLE ").count(), 1);
        for forbidden in ["UPDATE ", "ALTER ", "DELETE ", "DROP ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// Who a relation is: one column with nothing in it, and its index.
    #[test]
    fn the_linked_relation_step_only_adds_its_column() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("ADD COLUMN linked_person"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("ADD COLUMN").count(), 1);
        assert_eq!(sql.matches("CREATE ").count(), 1);
        for forbidden in [
            "UPDATE ",
            "DELETE FROM",
            "DROP ",
            "INSERT ",
            "NOT NULL DEFAULT",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// The photos of contacts: one new table.
    #[test]
    fn the_photos_step_only_creates_its_table() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE person_photos"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE ").count(), 1);
        for forbidden in ["UPDATE ", "INSERT ", "DROP ", "ALTER "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// Merged people: one new table and its index.
    #[test]
    fn the_merged_people_step_only_creates_its_table() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE person_merges"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE ").count(), 2);
        for forbidden in ["UPDATE ", "INSERT ", "DROP ", "ALTER "] {
            assert!(!sql.contains(forbidden), "{forbidden}");
        }
    }

    /// Three new columns, empty for everybody there is.
    #[test]
    fn the_keep_in_touch_step_only_adds_its_columns() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("ADD COLUMN touch_every"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("ALTER TABLE PEOPLE ADD COLUMN").count(), 3);
        assert_eq!(sql.matches(';').count(), 3);
        assert!(!sql.contains("NOT NULL") && !sql.contains("DEFAULT"));
    }

    /// One new column, empty for everybody there is.
    #[test]
    fn the_note_blocks_step_only_adds_its_column() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("ADD COLUMN note_blocks"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("ALTER TABLE PEOPLE ADD COLUMN").count(), 1);
        assert_eq!(sql.matches(';').count(), 1);
        assert!(!sql.contains("NOT NULL") && !sql.contains("DEFAULT"));
    }

    /// What is kept beside an event: two new tables and an index, and nothing else is touched.
    #[test]
    fn the_event_people_step_only_creates_its_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE event_people"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
        assert_eq!(sql.matches("CREATE ").count(), 3);
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// Who a task is for: one new table that goes with the task and with the person, and nothing else is
    /// touched.
    #[test]
    fn the_task_people_step_only_creates_its_table() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE task_people"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 1);
        assert_eq!(sql.matches("CREATE ").count(), 2);
        assert_eq!(sql.matches("ON DELETE CASCADE").count(), 2);
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// Finding the mail with somebody: one new index, and nothing of the mail is touched.
    #[test]
    fn the_mail_with_step_only_creates_its_index() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("idx_mail_messages_with"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE ").count(), 1);
        assert_eq!(sql.matches("CREATE INDEX").count(), 1);
        assert_eq!(sql.matches(';').count(), 1);
    }

    /// The mails being written and their files: two new tables that go with their account, and nothing else
    /// is touched.
    #[test]
    fn the_mail_drafts_steps_only_create_their_tables() {
        for (table, goes_with) in [
            ("mail_drafts", "CONNECTOR_SOURCES(ID) ON DELETE CASCADE"),
            ("mail_draft_files", "MAIL_DRAFTS(ID) ON DELETE CASCADE"),
        ] {
            let sql = super::MIGRATIONS
                .iter()
                .find(|sql| sql.contains(&format!("CREATE TABLE {table} (")))
                .expect("the step is there")
                .to_uppercase();
            assert_eq!(sql.matches("CREATE ").count(), 1);
            assert!(sql.contains(goes_with));
            for forbidden in [
                "UPDATE ",
                "ALTER ",
                "DELETE FROM",
                "DROP ",
                "RENAME ",
                "INSERT ",
                "GUARD:ALLOW",
            ] {
                assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
            }
        }
    }

    /// Conversations: a column more on the mail, empty for what is there, and a table that goes with the account.
    #[test]
    fn the_conversations_step_only_adds_and_asks_about_the_mail_there_is() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let step = super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("CREATE TABLE mail_not_waiting"))
            .expect("the step is there");
        let sql = super::MIGRATIONS[step].to_uppercase();
        assert_eq!(sql.matches("ALTER TABLE").count(), 1);
        assert!(sql.contains("ALTER TABLE MAIL_MESSAGES ADD COLUMN THREAD TEXT;"));
        for forbidden in [
            "UPDATE ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pm.sqlite");
        {
            let conn = crate::db::open_keyed(&path, DB_KEY).unwrap();
            apply_through(&conn, step);
            conn.execute_batch(
                "INSERT INTO connector_sources(id, provider, service, label, account_email) \
                     VALUES ('m', 'icloud', 'mail', 'a', 'mia@example.org'); \
                 INSERT INTO mail_folders(id, source_id, path, name, role) \
                     VALUES (1, 'm', 'INBOX', 'Inbox', 'inbox'); \
                 INSERT INTO mail_messages(folder_id, uid, from_name, from_address, recipients, subject, \
                     received_at, seen, flagged, answered, files) \
                     VALUES (1, 5, 'Tom', 'tom@example.org', '{}', 'Hi', '2026-12-29T09:00:00Z', 0, 0, 0, '[]');",
            )
            .unwrap();
        }
        let conn = crate::db::open(&path, DB_KEY).unwrap();
        let unasked = "SELECT COUNT(*) FROM mail_messages WHERE thread IS NULL";
        assert_eq!(count(&conn, unasked), 1);
        conn.execute_batch(
            "INSERT INTO mail_not_waiting VALUES ('m', 'a', '2026-12-29T09:00:00Z'); \
             DELETE FROM connector_sources WHERE id = 'm';",
        )
        .unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM mail_not_waiting"), 0);
    }

    /// Tags on mail: two new tables, and nothing that exists is touched.
    #[test]
    fn the_mail_rules_step_only_adds() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE mail_rules"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
        assert_eq!(sql.matches("ALTER TABLE").count(), 1);
        assert!(sql.contains("ALTER TABLE MAIL_FILINGS ADD COLUMN BY_RULE"));
        for forbidden in [
            "UPDATE ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// Rules at a provider: two new columns, and every rule from before runs in PM.
    #[test]
    fn the_provider_rules_step_only_adds_columns() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("ADD COLUMN at_provider"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("ALTER TABLE MAIL_RULES ADD COLUMN").count(), 2);
        assert_eq!(sql.matches(';').count(), 2);
        assert!(sql.contains("AT_PROVIDER INTEGER NOT NULL DEFAULT 0"));
    }

    #[test]
    fn the_moods_step_only_creates_its_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE mood_entries"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
        for forbidden in ["UPDATE ", "ALTER ", "DROP ", "RENAME ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    #[test]
    fn the_diary_step_only_creates_its_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE mood_groups"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 3);
        for forbidden in ["UPDATE ", "ALTER ", "DROP ", "RENAME ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    #[test]
    fn the_health_step_only_creates_its_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE health_sources"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 3);
        assert_eq!(sql.matches("CREATE INDEX").count(), 2);
        for forbidden in ["UPDATE ", "ALTER ", "DROP ", "RENAME ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// Ids and times for what is there, and nothing of it is changed.
    #[test]
    fn the_marks_step_only_adds_and_fills_its_own_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE sync_ids"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
        assert_eq!(sql.matches("CREATE INDEX").count(), 1);
        assert_eq!(
            sql.matches("INSERT INTO ").count(),
            sql.matches("INSERT INTO SYNC_").count()
        );
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE ",
            "DROP ",
            "RENAME ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    #[test]
    fn the_tidying_step_only_creates_its_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE mail_tidying "))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 3);
        assert_eq!(sql.matches("CREATE INDEX").count(), 1);
        for forbidden in ["UPDATE ", "ALTER ", "DROP ", "RENAME ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    #[test]
    fn the_mail_tags_step_only_creates_its_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE mail_tags"))
            .expect("the step is there")
            .to_uppercase();
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
        assert_eq!(sql.matches("CREATE INDEX").count(), 1);
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
    }

    /// The step only creates its table and its two indexes: nothing existing is changed.
    #[test]
    fn the_event_projects_step_is_additive_only() {
        let sql = super::MIGRATIONS[event_projects_step()].to_uppercase();
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("CREATE TABLE").count(), 1);
        assert_eq!(sql.matches("CREATE INDEX").count(), 1);
        assert_eq!(sql.matches("CREATE UNIQUE INDEX").count(), 1);
    }

    #[test]
    fn the_read_by_step_only_adds_its_column() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("ADD COLUMN read_by"))
            .expect("the step that adds read_by");
        assert_eq!(sql.matches(';').count(), 1, "one statement: {sql}");
    }

    fn file_copies_step() -> usize {
        super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("CREATE TABLE file_copies"))
            .expect("the step that makes file_copies")
    }

    #[test]
    fn the_file_copies_step_is_additive_only() {
        let sql = super::MIGRATIONS[file_copies_step()].to_uppercase();
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("CREATE TABLE").count(), 1);
        assert_eq!(sql.matches("CREATE INDEX").count(), 1);
    }

    #[test]
    fn the_step_for_calendar_changes_that_wait_only_creates_its_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE calendar_waiting"))
            .expect("the step is there")
            .to_uppercase();
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
    }

    #[test]
    fn the_document_drafts_step_only_adds_a_table() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE document_drafts"))
            .expect("the step is there")
            .to_uppercase();
        for forbidden in ["UPDATE ", "DELETE FROM", "DROP ", "ALTER ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("CREATE TABLE").count(), 1);
    }

    /// What is there reads "not known": nobody can say now which model made an older suggestion.
    #[test]
    fn the_filing_answers_step_only_adds() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE filing_answers"))
            .expect("the step is there")
            .to_uppercase();
        for forbidden in [
            "UPDATE ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("CREATE TABLE").count(), 1);
        assert_eq!(sql.matches("CREATE INDEX").count(), 3);
        assert_eq!(
            sql.matches("ALTER TABLE").count(),
            sql.matches("ADD COLUMN").count()
        );
    }

    /// Preferences from before come out word for word, the kept and the waiting ones, as preferences that are
    /// about nobody and hold since they were said, each with an id for every device. A source is now always said.
    #[test]
    fn preferences_become_memories_and_stay_as_they_were() {
        const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let step = super::MIGRATIONS
            .iter()
            .position(|sql| sql.contains("ADD COLUMN starts_on"))
            .expect("the step is there");
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open_keyed(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        apply_through(&conn, step);
        conn.execute_batch(
            "INSERT INTO preferences(scope, condition, value, source, confidence, user_confirmed, ends_on) VALUES \
               ('global', NULL, 'strong tea', 'user', 1.0, 1, NULL), \
               ('context', 'at work', 'short', 'chat', 1.0, 1, '9999-01-01'), \
               ('global', NULL, 'a guess', 'inferred', 0.6, 0, NULL);",
        )
        .unwrap();
        let all = || -> Vec<String> {
            let sql = "SELECT json_array(id, scope, entity_id, condition, value, source, confidence, user_confirmed, \
                                         created_at, updated_at, ends_on) FROM preferences ORDER BY id";
            let mut stmt = conn.prepare(sql).unwrap();
            let rows = stmt.query_map([], |r| r.get(0)).unwrap();
            rows.collect::<std::result::Result<_, _>>().unwrap()
        };
        let before = all();
        super::run(&conn).unwrap();
        assert_eq!(all(), before);
        let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(
            count(
                "SELECT COUNT(*) FROM preferences WHERE kind = 'preference' AND person_id IS NULL \
                    AND starts_on IS NULL AND replaces IS NULL AND conversation_id IS NULL AND message_id IS NULL"
            ),
            3
        );
        assert_eq!(
            count(
                "SELECT COUNT(DISTINCT i.uid) FROM sync_ids i JOIN sync_marks m ON m.uid = i.uid \
                  WHERE i.kind = 'memory' AND i.there AND m.field = ''"
            ),
            3
        );
        for refused in [
            "INSERT INTO preferences(scope, value) VALUES ('global', 'x')",
            "INSERT INTO preferences(scope, value, source) VALUES ('global', 'x', 'mail')",
            "INSERT INTO preferences(scope, value, source, kind) VALUES ('global', 'x', 'user', 'rumour')",
        ] {
            assert!(conn.execute_batch(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn the_step_for_the_things_of_mods_only_adds() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE mod_things"))
            .expect("the step is there")
            .to_uppercase();
        for forbidden in ["UPDATE ", "DELETE FROM", "DROP ", "RENAME ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("CREATE TABLE").count(), 1);
        assert_eq!(sql.matches("ALTER TABLE").count(), 1);
    }

    #[test]
    fn the_tracked_lists_step_only_adds_two_tables() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE tracked_sources"))
            .expect("the step is there")
            .to_uppercase();
        for forbidden in [
            "UPDATE ",
            "ALTER ",
            "DELETE FROM",
            "DROP ",
            "RENAME ",
            "INSERT ",
            "GUARD:ALLOW",
        ] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
        assert_eq!(sql.matches("CREATE INDEX").count(), 1);
    }

    #[test]
    fn the_own_places_step_only_adds_a_table() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE own_places"))
            .expect("the step is there")
            .to_uppercase();
        for forbidden in ["UPDATE ", "DELETE FROM", "DROP ", "ALTER ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("CREATE ").count(), 1);
    }

    #[test]
    fn the_document_edits_step_adds_two_tables_and_a_column() {
        let sql = super::MIGRATIONS
            .iter()
            .find(|sql| sql.contains("CREATE TABLE document_edits"))
            .expect("the step is there")
            .to_uppercase();
        for forbidden in ["UPDATE ", "DELETE FROM", "DROP ", "RENAME ", "INSERT "] {
            assert!(!sql.contains(forbidden), "it must not contain {forbidden}");
        }
        assert_eq!(sql.matches("ALTER TABLE").count(), 1);
        assert_eq!(sql.matches("CREATE TABLE").count(), 2);
    }
}
