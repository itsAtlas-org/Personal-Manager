// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Structured preferences: the typed model that replaced the Learning-You blob.

use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager, State};

use super::{resolve_zone, ASSISTANT_CHANGED};
use crate::assistant::changes::{self, From, Now, Origin};
use crate::assistant::memories;
use crate::error::{Error, Result};
use crate::ingest;
use crate::llm_gateway::{self, Role};
use crate::{clock, db, entities, preferences, AppState};

// --- structured preferences (§4.5 — the typed model that replaces the Learning-You blob) ---

/// One-time migration of the legacy free-text "Learning You" blob into structured preference
/// records, so accumulated profile content isn't lost. Idempotent: guarded by the
/// `preferences_migrated_at` flag and a no-op once it's set or the blob is empty. Background work —
/// runs on the background key and never holds the DB lock across the model call (rule #4),
/// best-effort. The legacy blob is kept ARCHIVED (never deleted). What was found waits for the
/// user's yes in the Teach tab.
async fn migrate_preferences_once(app: AppHandle) -> Result<()> {
    let blob = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        if db::get_setting(&conn, preferences::MIGRATED_FLAG_KEY)?.is_some() {
            return Ok(()); // already migrated
        }
        let blob = db::get_setting(&conn, preferences::LEGACY_PROFILE_KEY)?.unwrap_or_default();
        if blob.trim().is_empty() {
            // Nothing to migrate — stamp the flag so we don't re-read an empty blob each launch.
            // Every fresh vault takes this branch on first boot; re-locking the state here (the old
            // `iso_now(&state)`) self-deadlocked the non-reentrant DB mutex and froze the whole app.
            let now = ingest::iso_now(&conn)?;
            db::set_setting(&conn, preferences::MIGRATED_FLAG_KEY, &now)?;
            return Ok(());
        }
        blob
    };

    // No provider yet → leave the blob untouched and unstamped; a later trigger retries.
    let Some(plan) = llm_gateway::resolve_plan(&app, Role::Background)? else {
        return Ok(());
    };

    // A one-shot migration of the legacy blob: nothing else has written records yet, so there is
    // nothing to tell the distiller not to restate. No shape, because the flag below is stamped over
    // whatever list comes back (see `distill_blob`).
    let drafts = preferences::distill_blob(&app, &plan, &blob, &[], None).await?;

    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let now = ingest::iso_now(&conn)?;
    suggest(
        &conn,
        From::Profile,
        &drafts,
        plan.primary_model_id(),
        |tx| db::set_setting(tx, preferences::MIGRATED_FLAG_KEY, &now),
    )?;
    drop(conn);
    let _ = app.emit(ASSISTANT_CHANGED, ());
    Ok(())
}

/// Fire-and-forget the one-time preferences migration: background, idempotent, best-effort. Called
/// at startup and after a review commit (both guaranteed-unlocked moments).
pub fn spawn_preferences_migration(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let migrated = migrate_preferences_once(app.clone());
        if let Err(e) = app.state::<AppState>().in_one_vault(migrated).await {
            eprintln!("preferences: one-time blob migration skipped ({e})");
        }
    });
}

/// Every structured preference record, for the Teach tab.
#[tauri::command]
pub fn list_preferences(state: State<'_, AppState>) -> Result<Vec<preferences::Preference>> {
    let conn = state.conn()?;
    preferences::list_preferences(&conn)
}

/// What the form in Teach says of a memory beside its words, when it holds until and where it applies.
#[derive(serde::Deserialize)]
pub struct More {
    kind: String,
    person_id: Option<i64>,
    starts_on: Option<String>,
}

impl More {
    fn say_of(&self, tx: &Connection, id: i64) -> Result<()> {
        preferences::describe(
            tx,
            id,
            &self.kind,
            self.person_id,
            self.starts_on.as_deref(),
        )
    }
}

/// Add a preference the user has explicitly stated (the structured form, or a confirmed
/// natural-language parse): stored as user-stated + confirmed. `entity_id` is required for a
/// project-scoped record.
#[tauri::command]
pub fn add_preference(
    state: State<'_, AppState>,
    scope: String,
    entity_id: Option<i64>,
    condition: Option<String>,
    value: String,
    ends_on: Option<String>,
    more: More,
) -> Result<i64> {
    let conn = state.conn()?;
    let tx = conn.unchecked_transaction()?;
    let id = preferences::add_preference(
        &tx,
        &scope,
        entity_id,
        condition.as_deref(),
        &value,
        preferences::SOURCE_USER,
        1.0,
        true,
    )?;
    preferences::set_ends_on(&tx, id, ends_on.as_deref())?;
    more.say_of(&tx, id)?;
    tx.commit()?;
    Ok(id)
}

/// Edit a preference's scope / target / condition / value / end day (also marks it user-confirmed).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn update_preference(
    state: State<'_, AppState>,
    id: i64,
    scope: String,
    entity_id: Option<i64>,
    condition: Option<String>,
    value: String,
    ends_on: Option<String>,
    more: More,
) -> Result<()> {
    let conn = state.conn()?;
    let tx = conn.unchecked_transaction()?;
    preferences::update_preference(
        &tx,
        id,
        &scope,
        entity_id,
        condition.as_deref(),
        &value,
        ends_on.as_deref(),
    )?;
    more.say_of(&tx, id)?;
    tx.commit()?;
    Ok(())
}

/// Delete what PM remembers as `id` for good: the log of the assistant's changes lets go of it too. The line it was
/// said in isn't read again, so PM doesn't learn it from there a second time.
#[tauri::command]
pub fn delete_preference(state: State<'_, AppState>, id: i64) -> Result<()> {
    let conn = state.conn()?;
    let tx = conn.unchecked_transaction()?;
    memories::delete(&tx, id)?;
    tx.commit()?;
    Ok(())
}

/// How many things PM remembers, or asks about, from what was said in this chat: for the question before it is
/// deleted.
#[tauri::command]
pub fn memories_from_chat(state: State<'_, AppState>, conversation_id: i64) -> Result<usize> {
    let conn = state.conn()?;
    memories::from_chat(&conn, conversation_id)
}

/// Parse a free-text sentence into a draft preference (the "in your own words" path). One
/// background model call, then resolve any named project to its entity (read-only — no entity is
/// created for an unconfirmed parse; a name that doesn't resolve falls back to a global preference).
/// The frontend prefills the structured form with the result for the user to confirm before storing.
#[tauri::command]
pub async fn parse_preference_statement(
    app: AppHandle,
    text: String,
) -> Result<preferences::DraftPreference> {
    let (projects, today) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        // The person's own day, for "until Friday".
        let today = clock::today_in_at(resolve_zone(&conn), chrono::Utc::now());
        (entities::canonical_project_names(&conn)?, today)
    };
    let Some(plan) = llm_gateway::resolve_plan(&app, Role::Background)? else {
        return Err(Error::Other(llm_gateway::no_provider_message_for(
            &app,
            Role::Background,
        )));
    };

    let mut draft = preferences::parse_statement(&app, &plan, &text, &projects, today).await?;

    if draft.scope == preferences::SCOPE_PROJECT {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let resolved = draft
            .project_name
            .as_deref()
            .and_then(|n| entities::resolve_project(&conn, n, false).ok().flatten());
        match resolved {
            Some(id) => {
                draft.entity_id = Some(id);
                draft.project_name = Some(entities::canonical_name(&conn, id)?);
            }
            None => {
                // Named a project that doesn't exist yet — keep it as a global preference rather
                // than silently inventing an entity the user hasn't confirmed.
                draft.scope = preferences::SCOPE_GLOBAL.to_string();
                draft.entity_id = None;
                draft.project_name = None;
            }
        }
    }
    Ok(draft)
}

/// Import a memory/preferences export pasted from another AI (ChatGPT / Gemini / Claude): distil it
/// into structured drafts and ask about each in Teach -> Preferences; none is kept before the user's
/// yes. The pasted text is untrusted DATA (the distil prompt hardens this). Returns how many NEW ones
/// wait. Distillation yields global/context records only, so there is no project to resolve — this is
/// general "how I like things", not PM-project-specific.
///
/// Re-importing the same export must stage nothing, and that takes two guards, because a second run
/// is a fresh model call that words the same facts differently. The prompt is TOLD what is already on
/// record so it can skip it; then every draft that survives is checked by `memories::new_ones`,
/// which compares meaning-bearing tokens rather than characters. The prompt hint catches the heavy
/// rewrites; the pure guard is the backstop, since the model's cooperation is never assumed.
#[tauri::command]
pub async fn import_ai_memory(app: AppHandle, text: String) -> Result<usize> {
    let import = import_memory(app.clone(), text);
    app.state::<AppState>().in_one_vault(import).await
}

async fn import_memory(app: AppHandle, text: String) -> Result<usize> {
    // Bound the paste so a huge export can't balloon the model call.
    const MAX_IMPORT_CHARS: usize = 20_000;
    let text: String = text.trim().chars().take(MAX_IMPORT_CHARS).collect();
    if text.is_empty() {
        return Err(Error::Other("paste your exported memory first".into()));
    }
    let Some(plan) = llm_gateway::resolve_plan(&app, Role::Background)? else {
        return Err(Error::Other(llm_gateway::no_provider_message_for(
            &app,
            Role::Background,
        )));
    };
    // Read the known values and DROP the connection before awaiting — never hold the DB lock across
    // an .await (the model call is a network round-trip).
    let known = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        memories::known_values(&conn)?
    };
    let shape = preferences::distill_shape();
    let drafts = preferences::distill_blob(&app, &plan, &text, &known, Some(&shape)).await?;

    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let new = memories::new_ones(&conn, drafts)?;
    let imported = suggest(&conn, From::Import, &new, plan.primary_model_id(), |_| {
        Ok(())
    })?;
    drop(conn);
    let _ = app.emit(ASSISTANT_CHANGED, ());
    Ok(imported)
}

/// Ask about what a model found in a text from before PM, or from another AI.
fn suggest(
    conn: &Connection,
    from: From,
    found: &[preferences::DraftPreference],
    model: &str,
    also: impl FnOnce(&Connection) -> Result<()>,
) -> Result<usize> {
    let zone = resolve_zone(conn);
    let now = Now {
        today: clock::today_sql_in(zone),
        zone,
    };
    let drafts = memories::drafts(conn, found)?;
    changes::suggest(conn, Origin::of(from), drafts, &now, Some(model), also)
}
