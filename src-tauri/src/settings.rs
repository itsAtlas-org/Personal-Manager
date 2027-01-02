// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Settings-tab command surface: the user preferences the Settings UI reads and writes (the two
//! model roles + their auto-switch, retrieval knobs, search language, indexing speed, time zone, help
//! mode, and the soft app-lock), plus the model-list resolution those role settings feed. Split out of
//! `commands.rs` so new settings tabs land here rather than growing the monolith. Every command's wire
//! name is its bare `fn` identifier, unchanged by this move — the frontend contract is untouched.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::identity::What;
use crate::llm_gateway::{CloudProvider, Role};
use crate::location::opt_in;
use crate::{applock, autolock, db, identity, AppState};

/// Fallback model when the user hasn't chosen one, for BOTH roles. Swappable in
/// Settings and stored as a plain string (spec §6 — never locked into a model).
///
/// Whatever this names MUST have a zero-data-retention endpoint: `chat_body` pins
/// `zdr: true` + `data_collection: "deny"` on every request, so a model with no
/// compliant endpoint fails closed and the default would brick chat out of the box.
/// It is checked at runtime: `openrouter::list_models` filters the picker against
/// `/api/v1/endpoints/zdr`, so a non-compliant id can't be chosen from the list — but
/// this const bypasses the picker, so verify it against that endpoint when changing it.
/// Ling-2.6-flash qualifies via Novita (training/retention both off) and costs
/// ~$0.01/$0.03 per Mtok against Sonnet 4.6's $3/$15, which the background role
/// (titles, summaries, sorting proposals) spends on unattended.
pub(crate) const DEFAULT_MODEL: &str = "inclusionai/ling-2.6-flash";

/// Settings keys for the two model roles. Each holds a JSON array of model ids
/// (ordered, first = primary); the `*_AUTO_SWITCH` keys hold "true"/"false".
pub(crate) const CHAT_MODELS_KEY: &str = "chat_models";
pub(crate) const BACKGROUND_MODELS_KEY: &str = "background_models";
pub(crate) const CHAT_AUTO_SWITCH_KEY: &str = "chat_auto_switch";
pub(crate) const BACKGROUND_AUTO_SWITCH_KEY: &str = "background_auto_switch";

/// The user's IANA time-zone name (e.g. "America/New_York"), supplied by the
/// frontend via `Intl.DateTimeFormat().resolvedOptions().timeZone`. Empty/unset →
/// the backend reasons in UTC (see `resolve_zone`).
pub(crate) const TIME_ZONE_KEY: &str = "time_zone";

/// Whether `time_zone` follows this computer (`"auto"`) or stays the zone the person chose
/// (`"manual"`). Before 3.214.0 the mode was never stored and Settings guessed it by comparing the
/// saved zone with the computer's, so after a trip the saved zone went stale and Settings called it
/// Manual (#1172). Absent means an install from before then, which the main window treats as Auto
/// and records as such at its first reconcile (decided 2026-11-28). The reconcile decides in the
/// frontend (`src/lib/timeZoneMode.ts`), because only the webview knows the zone the calendar grid
/// is drawn in, and writes through [`follow_time_zone`], which never overwrites Manual.
pub(crate) const TIME_ZONE_MODE_KEY: &str = "time_zone_mode";

/// Whether the optional biometric app-lock is on ("true"/"false", default off). A soft
/// UI gate only — it never gates the DB key (see `applock`). Lives in `settings`
/// (security preference → backend), not localStorage.
const APP_LOCK_ENABLED_KEY: &str = "app_lock_enabled";

/// First-run onboarding has been completed / dismissed. Set once (the wizard's finish or its "Set up
/// AI later" link) and read by the keyless-onboarding gate (#295). Absent → `false`; no migration
/// (settings is key/value). Existing keyed users never set it — they pass the gate on the cloud key.
pub(crate) const ONBOARDING_DONE_KEY: &str = "onboarding_done";

/// A first set-up that was begun and not finished, as [`SetupLeft`] in JSON. Absent before the first
/// question is answered, and once setup is finished.
const SETUP_LEFT_KEY: &str = "setup_left";

/// Where a first set-up was left, with the answers it has not written anywhere else. The page reads it to go
/// on there (`SetupFlow.tsx`); what is typed as a secret is never in it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SetupLeft {
    pub level: String,
    pub step: String,
    /// Where PM's AI may run, as ticked.
    pub places: SetupPlaces,
    /// What the models' lists were last set up for, so that they are not put in order a second time.
    pub placed: String,
    /// Whether setup switched Local AI on by itself.
    pub local_ai_here: bool,
    /// Folders chosen and not added yet.
    pub folders: Vec<String>,
    /// How files are kept is written, and PM may read: the search language can't be asked again.
    pub vault_written: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SetupPlaces {
    pub cloud: bool,
    pub local: bool,
    pub later: bool,
}

// The duplicate check used to be gated by a `duplicate_check_enabled` setting, read here. It is
// gone (#711): the check lives in the Documents toolbar beside Rebuild, where it is one faint button
// next to the thing it acts on, and a preference governing whether a button appears was a control
// with no home of its own — "one control, one home". Any stored row is simply never read again;
// deleting it would be a migration to no purpose.

/// Whether a background job chat pushes off the local model may go to the next cloud model in the
/// Background list instead of waiting (#787, `llm_gateway::run_local_complete`). Off until the
/// person says so on THIS computer (`device`, its raw id): the yes is recorded per computer
/// (`location::opt_in`), so neither a restore nor a shared vault brings it switched on. Read at the
/// moment a job is pushed aside, never when it starts.
pub(crate) fn background_cloud_when_pushed_aside(conn: &Connection, device: &str) -> Result<bool> {
    opt_in::BACKGROUND_CLOUD.is_on(conn, device)
}

#[derive(Serialize)]
pub struct Settings {
    /// Ordered preferred models for chat (user-facing) and background work
    /// (sorting proposals + Learning You). First = primary; the rest are
    /// auto-switch fallbacks when the matching toggle is on.
    pub chat_models: Vec<String>,
    pub background_models: Vec<String>,
    pub chat_auto_switch: bool,
    pub background_auto_switch: bool,
    /// The person lets a background job chat pushes off the local model use their cloud model (see
    /// [`background_cloud_when_pushed_aside`]).
    pub background_cloud_when_pushed_aside: bool,
    /// When on, the UI shows an explanation panel for whatever section the user
    /// hovers — a learn-the-app affordance (Step 4b). Defaults off.
    pub help_mode: bool,
    /// The user's IANA time zone (e.g. "Europe/London"), or "" when not yet set —
    /// the focus-view day boundaries and the briefing/agenda "now" reason in it.
    pub time_zone: String,
    /// Whether query-time reranking is on (a cross-encoder re-scores search hits for sharper
    /// relevance). Default on; stateless, so toggling it never triggers a Rebuild.
    pub reranking: bool,
    /// Indexing speed: "fast" (default, max throughput) or "gentle" (paced so a low-end machine
    /// stays usable while indexing runs in the background).
    pub indexing_speed: String,
    /// Retrieval depth `k` — how many fused candidates reach the reranker (card 7H). The lever the
    /// in-chat Retrieval-explain panel tunes; default [`retrieval::DEFAULT_TOP_K`], stateless.
    pub retrieval_k: usize,
    /// The EFFECTIVE confidence-gate threshold — the minimum top rerank score for PM to trust its
    /// grounding — or `None` when a dev has disabled the gate. ON by default (card #402); the value and
    /// on/off are tuned by the Developer-mode control. See [`db::retrieval_confidence_threshold`].
    pub retrieval_confidence_threshold: Option<f32>,
    /// What the gate goes by until somebody sets another number ([`db::default_confidence_threshold`]).
    pub default_confidence_threshold: f32,
    /// The cloud provider that EFFECTIVELY answers each role, after the read-time demotion of a
    /// direct provider that isn't opted in: "openrouter" or a direct provider's token. The composer
    /// chip, the sidebar footer, the context meter's switch button and the Reset diff read these, so
    /// none of them names an OpenRouter model for a role that your own key is answering.
    pub chat_provider: String,
    pub background_provider: String,
    /// The EFFECTIVE cloud primary of each role: the direct role's one model, else the first model
    /// of the OpenRouter list (`None` if that list is empty). `chat_models[0]` is only the cloud
    /// primary while the role is on OpenRouter.
    pub chat_cloud_model: Option<String>,
    pub background_cloud_model: Option<String>,
    /// On whose terms each role's route is, when its provider has tiers (Gemini): `paid`, `free` (an
    /// unknown or unchecked key reads as free) or `blocked` (a free key where PM only uses paid ones,
    /// so the role is paused). `None` for OpenRouter and OpenAI. The sidebar footer, the context meter
    /// and the upgrade prompt read these, so none of them needs the provider hook.
    pub chat_route_terms: Option<crate::direct_providers::RouteTerms>,
    pub background_route_terms: Option<crate::direct_providers::RouteTerms>,
    /// Each role's ordered list of models, with every row's status (`commands/routes.rs`). The list
    /// is the one truth for which models answer, in what order and with what effort; `chat_models`,
    /// `chat_provider`, `chat_cloud_model` and `chat_route_terms` above are DERIVED from it (the
    /// head cloud row, the OpenRouter rows) so every reader that has not moved to the list keeps
    /// working. `derived` is true until the person's first edit.
    pub chat_route: crate::commands::RouteView,
    pub background_route: crate::commands::RouteView,
}

impl Settings {
    /// The canonical out-of-the-box defaults — the single source the reset-to-default flow (#445)
    /// restores to. Deliberately mirrors what [`get_settings`] falls back to on a fresh vault: an
    /// unset role resolves to `DEFAULT_MODEL`, auto-switch and help off, reranking on, "fast"
    /// indexing, and the default retrieval depth / confidence gate. Keeping the values here (not
    /// hardcoded again in the frontend) is what keeps "reset" honest as those defaults evolve.
    pub fn defaults() -> Self {
        let weak_below = crate::registry::weak_below(&crate::registry::active_reranker());
        Settings {
            chat_models: vec![DEFAULT_MODEL.to_string()],
            background_models: vec![DEFAULT_MODEL.to_string()],
            chat_auto_switch: false,
            background_auto_switch: false,
            background_cloud_when_pushed_aside: false,
            help_mode: false,
            time_zone: String::new(),
            reranking: true,
            indexing_speed: "fast".to_string(),
            retrieval_k: crate::retrieval::DEFAULT_TOP_K,
            retrieval_confidence_threshold: Some(weak_below),
            default_confidence_threshold: weak_below,
            // Both roles start on OpenRouter, so the cloud primary is the default OpenRouter model.
            chat_provider: CloudProvider::OpenRouter.as_str().to_string(),
            background_provider: CloudProvider::OpenRouter.as_str().to_string(),
            chat_cloud_model: Some(DEFAULT_MODEL.to_string()),
            background_cloud_model: Some(DEFAULT_MODEL.to_string()),
            // OpenRouter has no tiers.
            chat_route_terms: None,
            background_route_terms: None,
            // What a fresh install derives: one OpenRouter row, not yet edited.
            chat_route: crate::commands::default_route_view(),
            background_route: crate::commands::default_route_view(),
        }
    }
}

/// A role's effective provider and its cloud primary, read on the caller's guard (both take a
/// `&Connection`, so this is safe under it). Direct: the role's one model. OpenRouter: the first of
/// its list.
fn role_cloud_primary(
    conn: &Connection,
    role: Role,
    openrouter_models: &[String],
) -> Result<(String, Option<String>)> {
    // A role with a list of its own: its first cloud row, whatever the older rows say.
    if let Some(list) = crate::route::stored_entries(conn, role)? {
        let head = list.iter().find_map(|e| match e {
            crate::route::Entry::Cloud {
                provider, model, ..
            } => Some((provider.as_str().to_string(), Some(model.clone()))),
            crate::route::Entry::Local => None,
        });
        return Ok(head.unwrap_or_else(|| (CloudProvider::OpenRouter.as_str().to_string(), None)));
    }
    let provider = crate::llm_gateway::role_cloud_provider(conn, role)?;
    let model = if provider.is_direct() {
        crate::direct_providers::models_for(conn, provider, role)?
            .into_iter()
            .next()
    } else {
        openrouter_models.first().cloned()
    };
    Ok((provider.as_str().to_string(), model))
}

/// The OpenRouter model ids a role's list holds, in order, when the role has a list of its own.
/// What the older `chat_models` field says for such a role: the list is the truth, this is its
/// OpenRouter part.
fn list_openrouter_ids(conn: &Connection, role: Role) -> Result<Option<Vec<String>>> {
    Ok(crate::route::stored_entries(conn, role)?.map(|list| {
        list.into_iter()
            .filter_map(|e| match e {
                crate::route::Entry::Cloud {
                    provider: CloudProvider::OpenRouter,
                    model,
                    ..
                } => Some(model),
                _ => None,
            })
            .collect()
    }))
}

#[tauri::command]
pub fn get_settings(app: tauri::AppHandle) -> Result<Settings> {
    use tauri::Manager;
    let state = app.state::<AppState>();
    // The two roles' providers are peeked under a short guard so the keys (keychain) and the region
    // (the OS zone) can be read BEFORE the main guard. `tier_context` reads neither unless a role is on
    // a provider with tiers, so a person on OpenRouter or OpenAI pays nothing for Gemini here.
    let providers = {
        let conn = state.conn()?;
        crate::llm_gateway::RoleProviders::read(&conn)?
    };
    let (fps, region) =
        crate::direct_providers::tier_context([providers.chat, providers.background]);
    // An edited list's rows are judged from the keychain and the limit's own read, so they come
    // BEFORE the main guard below (the mutex is not re-entrant). A list nobody edited is built with
    // no such read (`route_view_for_settings`): this runs on every settings read.
    let chat_route = crate::commands::route_view_for_settings(&app, Role::Chat)?;
    let background_route = crate::commands::route_view_for_settings(&app, Role::Background)?;
    // This computer's id (a file), read before the guard. Unreadable reads as no yes given here.
    let device = crate::location::commands::this_device(&app).ok();
    let conn = state.conn()?;
    let chat_list = list_openrouter_ids(&conn, Role::Chat)?;
    let background_list = list_openrouter_ids(&conn, Role::Background)?;
    let chat_models = match &chat_list {
        Some(ids) => ids.clone(),
        None => models_for(&conn, CHAT_MODELS_KEY)?,
    };
    let background_models = match &background_list {
        Some(ids) => ids.clone(),
        None => models_for(&conn, BACKGROUND_MODELS_KEY)?,
    };
    let (chat_provider, chat_cloud_model) = role_cloud_primary(&conn, Role::Chat, &chat_models)?;
    let (background_provider, background_cloud_model) =
        role_cloud_primary(&conn, Role::Background, &background_models)?;
    let chat_route_terms = crate::direct_providers::route_terms_of(
        &conn,
        crate::llm_gateway::role_cloud_provider(&conn, Role::Chat)?,
        &region,
        &fps,
    )?;
    let background_route_terms = crate::direct_providers::route_terms_of(
        &conn,
        crate::llm_gateway::role_cloud_provider(&conn, Role::Background)?,
        &region,
        &fps,
    )?;
    Ok(Settings {
        chat_models,
        background_models,
        chat_provider,
        background_provider,
        chat_cloud_model,
        background_cloud_model,
        chat_route_terms,
        background_route_terms,
        // A role with a list tries every OpenRouter row it holds, which is what "on" meant.
        chat_auto_switch: match &chat_list {
            Some(ids) => ids.len() > 1,
            None => db::get_bool(&conn, CHAT_AUTO_SWITCH_KEY, false)?,
        },
        background_auto_switch: match &background_list {
            Some(ids) => ids.len() > 1,
            None => db::get_bool(&conn, BACKGROUND_AUTO_SWITCH_KEY, false)?,
        },
        chat_route,
        background_route,
        background_cloud_when_pushed_aside: device
            .map(|device| background_cloud_when_pushed_aside(&conn, &device))
            .transpose()?
            .unwrap_or(false),
        help_mode: db::get_bool(&conn, "help_mode", false)?,
        time_zone: db::get_setting(&conn, TIME_ZONE_KEY)?.unwrap_or_default(),
        reranking: db::reranking_enabled(&conn)?,
        indexing_speed: db::get_setting(&conn, db::INDEXING_SPEED_KEY)?
            .unwrap_or_else(|| "fast".into()),
        retrieval_k: db::retrieval_k(&conn),
        retrieval_confidence_threshold: db::retrieval_confidence_threshold(&conn),
        default_confidence_threshold: db::default_confidence_threshold(&conn),
    })
}

/// The out-of-the-box default for every setting — the values the reset-to-default flow (#445)
/// restores to, and what the frontend diffs the live settings against to decide when to offer a
/// per-control "Reset". Pure (no state): the defaults are constants, not stored rows.
#[tauri::command]
pub fn settings_defaults() -> Result<Settings> {
    Ok(Settings::defaults())
}

/// Set the confidence-gate threshold (card #402): `Some(n)` turns the gate ON at `n`, `None` turns it
/// OFF. Below the threshold, PM is told the sources are weak and hedges instead of fabricating. ON by
/// default when unset. Stateless — lands on the next query, no Rebuild. Calibrated in Developer mode.
#[tauri::command]
pub fn set_retrieval_confidence_threshold(
    state: State<'_, AppState>,
    threshold: Option<f64>,
) -> Result<()> {
    let conn = state.conn()?;
    db::set_retrieval_confidence_threshold(&conn, threshold.map(|t| t as f32))
}

/// Set the indexing-speed preference. "gentle" paces indexing (Drive sync + file import) so a low-end
/// machine stays usable while it works in the background; "fast" runs at full throughput. Anything
/// else is treated as "fast".
#[tauri::command]
pub fn set_indexing_speed(state: State<'_, AppState>, speed: String) -> Result<()> {
    let value = if speed == "gentle" { "gentle" } else { "fast" };
    let conn = state.conn()?;
    db::set_setting(&conn, db::INDEXING_SPEED_KEY, value)
}

/// The context meter's "use a larger model": the one OpenRouter model goes where chat's first
/// OpenRouter row stands, and no other row moves (`edit::promote_openrouter`). Answers the same
/// "saved models the first edit left out" count as the list edits.
#[tauri::command]
pub fn use_larger_chat_model(state: State<'_, AppState>, model: String) -> Result<usize> {
    let conn = state.conn()?;
    crate::route::edit::promote_openrouter(&conn, Role::Chat, &model).map(|e| e.unused_saved)
}

/// Toggle the UI help/explain mode (Step 4b). Stored in `settings` so it persists.
#[tauri::command]
pub fn set_help_mode(state: State<'_, AppState>, enabled: bool) -> Result<()> {
    let conn = state.conn()?;
    db::set_bool(&conn, "help_mode", enabled)
}

/// Whether PM overwrites what it deletes from the store ([`db::apply_wipe_on_delete`]).
#[tauri::command]
pub fn get_wipe_on_delete(state: State<'_, AppState>) -> Result<bool> {
    let conn = state.conn()?;
    db::get_bool(&conn, db::WIPE_ON_DELETE_KEY, true)
}

/// Turn wiping of deleted data on or off.
#[tauri::command]
pub fn set_wipe_on_delete(state: State<'_, AppState>, enabled: bool) -> Result<()> {
    save_wipe_on_delete(&*state.conn()?, enabled)
}

/// Save the choice and apply it to the open connection, so it holds from the next delete. Turned on,
/// the next turn also sweeps the keyword index for what was deleted while it was off.
pub(crate) fn save_wipe_on_delete(conn: &Connection, enabled: bool) -> Result<()> {
    db::set_bool(conn, db::WIPE_ON_DELETE_KEY, enabled)?;
    if enabled {
        db::sweep_again(conn)?;
    }
    db::apply_wipe_on_delete(conn, enabled)
}

/// Whether background work chat pushes off the local model may use the cloud (#787), for this
/// computer. A job already waiting reads it at its next push.
#[tauri::command]
pub fn set_background_cloud_when_pushed_aside(app: tauri::AppHandle, enabled: bool) -> Result<()> {
    use tauri::Manager;
    let device = crate::location::commands::this_device(&app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    opt_in::BACKGROUND_CLOUD.switch(&conn, &device, enabled)?;
    Ok(())
}

/// Turn query-time reranking on or off (a cross-encoder re-scores search hits). Stateless — never
/// triggers a Rebuild — so this just flips the setting; the effect lands on the next query.
#[tauri::command]
pub fn set_reranking(state: State<'_, AppState>, enabled: bool) -> Result<()> {
    let conn = state.conn()?;
    db::set_reranking(&conn, enabled)
}

/// Set the retrieval depth `k` — the candidate pool that reaches the reranker (card 7H). The user
/// commits this from the in-chat Retrieval-explain panel ("Use this depth for retrieval"). Clamped
/// in `db::set_retrieval_k`; stateless, so the effect lands on the next chat turn's retrieval.
#[tauri::command]
pub fn set_retrieval_k(state: State<'_, AppState>, k: usize) -> Result<()> {
    let conn = state.conn()?;
    db::set_retrieval_k(&conn, k)
}

/// Whether the user has an AI provider available, for the keyless-onboarding gate (#295). ANY one of
/// the three makes PM "ready" and dismisses the first-run wizard: a cloud key, a configured local
/// endpoint, or an explicit "set up AI later". Existing keyed users satisfy `has_cloud_key`, so the
/// new gate is a strict superset of the old key-only one — no migration, no backfill.
#[derive(Serialize)]
pub struct AiProviderStatus {
    /// Whether CHAT has a cloud key (its provider's, which is OpenRouter's unless the person chose
    /// their own). The first-run gate keeps asking this.
    pub has_cloud_key: bool,
    /// Whether BACKGROUND has one. Separate since a restore can leave Chat on OpenRouter (keyed) and
    /// Background on your own provider (no key here): background work must gate on its own role or
    /// the gate passes and every job fails.
    pub background_has_cloud_key: bool,
    /// Whether CHAT has a model on this computer, for the first-run gate.
    pub local_configured: bool,
    /// Whether BACKGROUND has one: either role can have a local model without the other.
    pub background_local_configured: bool,
    pub onboarding_done: bool,
    /// A first set-up that was left on the way. The first-run gate stays closed while there is one.
    pub setup_left: Option<SetupLeft>,
}

#[tauri::command]
pub fn ai_provider_status(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<AiProviderStatus> {
    // Keychain read first (safe even when the store is locked), then the store-backed reads.
    // The Chat role's key is the one this has always reported (the primary key).
    // Both reads take their own short lock to learn the role's provider, so they come BEFORE the guard
    // below is taken (the mutex is not reentrant).
    let has_cloud_key = crate::llm_gateway::try_role_has_cloud(&app, Role::Chat)?;
    let background_has_cloud_key = crate::llm_gateway::try_role_has_cloud(&app, Role::Background)?;
    let conn = state.conn()?;
    let local_configured = crate::llm_gateway::local_configured(&conn, Role::Chat)?;
    let background_local_configured =
        crate::llm_gateway::local_configured(&conn, Role::Background)?;
    let onboarding_done = db::get_bool(&conn, ONBOARDING_DONE_KEY, false)?;
    let setup_left = setup_left(&conn)?;
    Ok(AiProviderStatus {
        has_cloud_key,
        background_has_cloud_key,
        local_configured,
        background_local_configured,
        onboarding_done,
        setup_left,
    })
}

/// The first set-up that was left on the way. One that can't be read counts as none: PM then opens by what
/// it has, as it did before this was kept.
fn setup_left(conn: &Connection) -> Result<Option<SetupLeft>> {
    Ok(db::get_setting(conn, SETUP_LEFT_KEY)?.and_then(|kept| serde_json::from_str(&kept).ok()))
}

fn keep_setup_left(conn: &Connection, left: Option<&SetupLeft>) -> Result<()> {
    match left {
        Some(left) => {
            let kept = serde_json::to_string(left).map_err(|e| Error::Other(e.to_string()))?;
            db::set_setting(conn, SETUP_LEFT_KEY, &kept)
        }
        None => db::delete_setting(conn, SETUP_LEFT_KEY),
    }
}

/// Keep where the first set-up is, or forget it at the end (`None`).
#[tauri::command]
pub fn set_setup_left(state: State<'_, AppState>, left: Option<SetupLeft>) -> Result<()> {
    let conn = state.conn()?;
    keep_setup_left(&conn, left.as_ref())
}

/// Whether the connectors may begin to read: the first set-up was finished or skipped, or Chat has a model to
/// ask. Not before a set-up that is on its way has asked how files are kept, since the search language is
/// chosen while PM holds none; the page's own rule (`aiGate.ts`) waits for its end. `false` while no store is
/// open.
pub fn is_set_up(app: &tauri::AppHandle) -> bool {
    let chosen = || -> Result<Option<bool>> {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        if before_the_vault(&conn)? {
            return Ok(Some(false));
        }
        let chosen = db::get_bool(&conn, ONBOARDING_DONE_KEY, false)?
            || crate::llm_gateway::local_configured(&conn, Role::Chat)?;
        Ok(chosen.then_some(true))
    };
    // The key last and with no guard held: it is in the keychain.
    match chosen() {
        Ok(known) => known.unwrap_or_else(|| {
            crate::llm_gateway::try_role_has_cloud(app, Role::Chat).unwrap_or(false)
        }),
        Err(_) => false,
    }
}

/// Whether a first set-up is on its way and has not written yet how files are kept.
fn before_the_vault(conn: &Connection) -> Result<bool> {
    Ok(setup_left(conn)?.is_some_and(|left| !left.vault_written))
}

/// Mark first-run onboarding complete — the wizard's finish, or its "Set up AI later" link. Idempotent
/// (writes `true`); read back by [`ai_provider_status`].
#[tauri::command]
pub fn set_onboarding_done(state: State<'_, AppState>) -> Result<()> {
    let conn = state.conn()?;
    db::set_bool(&conn, ONBOARDING_DONE_KEY, true)
}

/// One language/embedder choice offered at vault creation.
#[derive(Serialize)]
pub struct LanguageOption {
    pub id: String,
    pub label: String,
    pub multilingual: bool,
}

/// The vault's search-language choices: the selectable embedders, the current selection, and
/// whether the vault already has documents. `has_documents` is true when switching the language
/// means a re-index (the frontend confirms + launches the guided Re-index) rather than a free
/// choice on an empty vault.
#[derive(Serialize)]
pub struct LanguageOptions {
    pub options: Vec<LanguageOption>,
    pub selected: String,
    pub has_documents: bool,
}

/// The search-language options + current selection — for the onboarding picker and the Settings
/// language switcher.
#[tauri::command]
pub fn language_options(state: State<'_, AppState>) -> Result<LanguageOptions> {
    let conn = state.conn()?;
    let selected = db::selected_embedder(&conn)?.id.to_string();
    let has_documents: bool =
        conn.query_row("SELECT EXISTS(SELECT 1 FROM documents)", [], |r| r.get(0))?;
    let options = crate::registry::selectable_embedders()
        .into_iter()
        .map(|m| LanguageOption {
            id: m.id.to_string(),
            label: m.label.to_string(),
            multilingual: m.multilingual,
        })
        .collect();
    Ok(LanguageOptions {
        options,
        selected,
        has_documents,
    })
}

/// Choose the vault's embedder (its "search language"). Validates the id against the selectable
/// embedders so an arbitrary/incompatible model can't be stored, then:
///
/// - **Empty vault** (onboarding, or nothing ingested yet): record the selection and resize the
///   empty `chunk_vec` to the chosen embedder's width straight away, so the very first ingest
///   already matches (a 1024-d multilingual choice would otherwise trip `ingest::run`'s width
///   guard against the migration's 384-d table).
/// - **Populated vault**: record the selection only. The retrieval stamp now mismatches (embedder
///   id + dimension changed), so the vault surfaces its one-time Rebuild prompt and the frontend
///   launches the guided Re-index — which downloads the model if needed, resizes the vector
///   column, and re-embeds from the Markdown source of truth. We never resize a populated table
///   here: that would drop live vectors with no rebuild.
#[tauri::command]
pub fn set_vault_embedder(state: State<'_, AppState>, embedder_id: String) -> Result<()> {
    if !crate::registry::selectable_embedders()
        .iter()
        .any(|m| m.id == embedder_id)
    {
        return Err(Error::Other(format!(
            "'{embedder_id}' is not a selectable embedder"
        )));
    }
    let embedder = crate::registry::embedder_or_default(&embedder_id);
    let conn = state.conn()?;
    let has_docs: bool =
        conn.query_row("SELECT EXISTS(SELECT 1 FROM documents)", [], |r| r.get(0))?;
    db::set_selected_embedder(&conn, &embedder_id)?;
    if !has_docs {
        // Empty vault: safe to resize the (empty) vector column to the chosen width now.
        db::ensure_vec_dim(&conn, embedder.dimension)?;
    }
    Ok(())
}

/// Persist the IANA zone the frontend resolved via `Intl`. Validated against the
/// chrono-tz database so a garbage string can't be stored; an empty value clears it
/// (the backend falls back to UTC). This is correctness state, not appearance, so it
/// lives in the backend `settings` table where the SQL/date logic reads it.
#[tauri::command]
pub fn set_time_zone(state: State<'_, AppState>, zone: String) -> Result<()> {
    use std::str::FromStr;
    let zone = zone.trim();
    if !zone.is_empty() && chrono_tz::Tz::from_str(zone).is_err() {
        return Err(Error::Other(format!("unrecognised time zone: {zone}")));
    }
    let conn = state.conn()?;
    db::set_setting(&conn, TIME_ZONE_KEY, zone)?;
    // "Today" is a different span in the new zone: a provider paused by its daily limit is judged
    // again from the new zone's midnight (documented as harmless: the day just restarts).
    crate::daily_limit::forget_all();
    Ok(())
}

/// The stored time zone and whether it follows the computer, for the main window's reconcile, the
/// notices and Settings. Its own command rather than a read of [`get_settings`]: the reconcile asks
/// every minute and on every focus, and `get_settings` can read the keychain for an edited model
/// list. Two key reads under one short guard.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct TimeZoneSetting {
    /// The stored IANA zone, or "" when none was ever stored (the backend then reasons in UTC).
    pub zone: String,
    /// `"auto"` or `"manual"`; `None` when no mode was ever stored (an install from before 3.214.0,
    /// read as Auto) or the row holds anything else.
    pub mode: Option<String>,
}

/// A mode as stored: the two values, and nothing else.
fn time_zone_mode_of(raw: &str) -> Option<&'static str> {
    match raw.trim() {
        "auto" => Some("auto"),
        "manual" => Some("manual"),
        _ => None,
    }
}

fn read_time_zone_setting(conn: &Connection) -> Result<TimeZoneSetting> {
    Ok(TimeZoneSetting {
        zone: db::get_setting(conn, TIME_ZONE_KEY)?
            .map(|z| z.trim().to_string())
            .unwrap_or_default(),
        mode: db::get_setting(conn, TIME_ZONE_MODE_KEY)?
            .as_deref()
            .and_then(time_zone_mode_of)
            .map(str::to_string),
    })
}

fn store_time_zone_mode(conn: &Connection, mode: &str) -> Result<()> {
    let Some(mode) = time_zone_mode_of(mode) else {
        return Err(Error::Other(format!("unknown time zone mode: {mode}")));
    };
    db::set_setting(conn, TIME_ZONE_MODE_KEY, mode)
}

/// Async, like the two below, so the reads every focus and minute in three windows never wait on the
/// database lock on Tauri's main thread.
#[tauri::command]
pub async fn get_time_zone_setting(state: State<'_, AppState>) -> Result<TimeZoneSetting> {
    let conn = state.conn()?;
    read_time_zone_setting(&conn)
}

/// Store Auto or Manual, from Settings. The zone itself is written by [`set_time_zone`]: Auto's zone
/// comes from the webview, which never stores a guessed "UTC" (plan rule R6), so this command writes
/// no zone.
#[tauri::command]
pub async fn set_time_zone_mode(state: State<'_, AppState>, mode: String) -> Result<()> {
    let conn = state.conn()?;
    store_time_zone_mode(&conn, &mode)
}

/// What [`follow_time_zone`] did, as the webview reads it: `{"outcome": "followed", "previous":
/// {...}}`, `{"outcome": "unchanged", "previous": {...}}`, `{"outcome": "manual"}` or `{"outcome":
/// "refused"}` (`FollowOutcome` in types.ts). A zone it can't use is an outcome, not an error, so the
/// webview never tells a refusal from a store that isn't open by an error's words; an `Err` is only
/// ever the second kind, worth asking again.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "lowercase")]
pub enum FollowOutcome {
    /// `device` is the stored zone now; `previous` is the setting before, so the webview can say once
    /// which zone an upgrade replaced.
    Followed { previous: TimeZoneSetting },
    /// The stored zone already was `device`, so no zone was written (Auto may have been recorded);
    /// `previous` is the setting before.
    Unchanged { previous: TimeZoneSetting },
    /// The mode is Manual: nothing was written.
    Manual,
    /// Empty, or a zone chrono-tz doesn't know: nothing was written.
    Refused,
}

/// The main window's reconcile on Auto: follow this computer's zone, `device`, as the webview names
/// it. See [`follow_zone`]. Its name is not `set_*`, so a write made in the background never flashes
/// Settings' "Saved" (`settingsSaved.isSettingWrite`).
#[tauri::command]
pub async fn follow_time_zone(state: State<'_, AppState>, device: String) -> Result<FollowOutcome> {
    let conn = state.conn()?;
    follow_zone(&conn, &device)
}

/// [`follow_time_zone`]'s rule, under the one guard the caller holds, so Manual can never be
/// overwritten by a reconcile that read the mode before Settings changed it (#1172). On Manual nothing
/// is written. Otherwise an empty zone, or one chrono-tz doesn't know, is refused before anything is
/// written: following never stores a guess (plan rule R6). Otherwise `device` is stored when it
/// differs and Auto is recorded when no mode was (an install from before 3.214.0), together.
fn follow_zone(conn: &Connection, device: &str) -> Result<FollowOutcome> {
    use std::str::FromStr;
    let before = read_time_zone_setting(conn)?;
    if before.mode.as_deref() == Some("manual") {
        return Ok(FollowOutcome::Manual);
    }
    let device = device.trim();
    if device.is_empty() || chrono_tz::Tz::from_str(device).is_err() {
        return Ok(FollowOutcome::Refused);
    }
    let moved = before.zone != device;
    // The mode and the zone land together or not at all.
    let tx = conn.unchecked_transaction()?;
    if before.mode.is_none() {
        db::set_setting(&tx, TIME_ZONE_MODE_KEY, "auto")?;
    }
    if moved {
        db::set_setting(&tx, TIME_ZONE_KEY, device)?;
    }
    tx.commit()?;
    if moved {
        // As `set_time_zone`: "today" is a different span in the new zone.
        crate::daily_limit::forget_all();
        Ok(FollowOutcome::Followed { previous: before })
    } else {
        Ok(FollowOutcome::Unchanged { previous: before })
    }
}

/// This computer's IANA zone as the operating system reports it, or `None` when it can't be read or
/// named. The webview's own zone can lag behind a change (an older WebKitGTK keeps the zone it
/// started with), so the frontend compares the two and, when they keep different clocks, asks for a
/// restart. Called at launch, then on the minute tick, focus and visibility, about once a minute,
/// and a read is cheap (a symlink on Linux, one system call elsewhere). Async so it never runs on the
/// main thread.
#[tauri::command]
pub async fn os_time_zone() -> Option<String> {
    // On Unix the C library and ICU (so the webview too) take `TZ` over the system zone, so a PM
    // started with `TZ=…` is in that zone, whatever /etc/localtime says.
    let env = if cfg!(unix) {
        std::env::var("TZ").ok()
    } else {
        None
    };
    os_zone_from(
        env.as_deref(),
        iana_time_zone::get_timezone().ok().as_deref(),
    )
}

/// [`os_time_zone`]'s rule, pure. A non-empty `TZ` wins: an IANA name in it (a leading `:` allowed) is
/// the zone, and anything else (a POSIX rule, a file path) is a zone PM can't name, so `None` rather
/// than the system zone the process isn't using. Otherwise the system zone. Either way Linux's
/// `posix/` or `right/` link prefix is stripped. Only a zone chrono-tz knows is returned.
pub(crate) fn os_zone_from(tz_env: Option<&str>, system: Option<&str>) -> Option<String> {
    use std::str::FromStr;
    let known = |z: &str| {
        let z = crate::region::normalise(z);
        chrono_tz::Tz::from_str(&z).is_ok().then_some(z)
    };
    if let Some(env) = tz_env.map(str::trim).filter(|e| !e.is_empty()) {
        return known(env.strip_prefix(':').unwrap_or(env));
    }
    known(system?)
}

#[cfg(test)]
mod time_zone_tests {
    use super::*;

    fn temp_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let conn = db::open(&dir.path().join("t.sqlite"), key).unwrap();
        (dir, conn)
    }

    #[test]
    fn the_mode_round_trips_and_an_install_that_never_stored_one_reads_none() {
        let (_dir, conn) = temp_db();
        // A fresh store, and every store from before 3.214.0: no zone, no mode.
        assert_eq!(
            read_time_zone_setting(&conn).unwrap(),
            TimeZoneSetting {
                zone: String::new(),
                mode: None
            }
        );
        db::set_setting(&conn, TIME_ZONE_KEY, "Asia/Shanghai").unwrap();
        let s = read_time_zone_setting(&conn).unwrap();
        assert_eq!((s.zone.as_str(), s.mode), ("Asia/Shanghai", None));

        store_time_zone_mode(&conn, "manual").unwrap();
        assert_eq!(
            read_time_zone_setting(&conn).unwrap().mode.as_deref(),
            Some("manual")
        );
        store_time_zone_mode(&conn, "auto").unwrap();
        assert_eq!(
            read_time_zone_setting(&conn).unwrap().mode.as_deref(),
            Some("auto")
        );
        // Setting the mode never touches the zone.
        assert_eq!(read_time_zone_setting(&conn).unwrap().zone, "Asia/Shanghai");
    }

    #[test]
    fn only_the_two_modes_are_stored_and_anything_else_reads_as_none() {
        let (_dir, conn) = temp_db();
        store_time_zone_mode(&conn, "manual").unwrap();
        assert!(store_time_zone_mode(&conn, "Manual!").is_err());
        assert!(store_time_zone_mode(&conn, "").is_err());
        // The refused write left the stored mode alone.
        assert_eq!(
            read_time_zone_setting(&conn).unwrap().mode.as_deref(),
            Some("manual")
        );
        // A row some other build wrote reads as no mode, so the frontend treats it as Auto.
        db::set_setting(&conn, TIME_ZONE_MODE_KEY, "follow").unwrap();
        assert_eq!(read_time_zone_setting(&conn).unwrap().mode, None);
    }

    #[test]
    fn following_never_overwrites_manual() {
        let (_dir, conn) = temp_db();
        db::set_setting(&conn, TIME_ZONE_KEY, "Europe/London").unwrap();
        store_time_zone_mode(&conn, "manual").unwrap();
        // A reconcile that read Auto before Settings switched to Manual still writes nothing, and a
        // zone it couldn't use is no different on Manual.
        assert_eq!(
            follow_zone(&conn, "Europe/Paris").unwrap(),
            FollowOutcome::Manual
        );
        assert_eq!(
            follow_zone(&conn, "Mars/Olympus_Mons").unwrap(),
            FollowOutcome::Manual
        );
        assert_eq!(
            read_time_zone_setting(&conn).unwrap(),
            TimeZoneSetting {
                zone: "Europe/London".into(),
                mode: Some("manual".into())
            }
        );
    }

    #[test]
    fn following_on_auto_writes_the_zone_and_hands_back_what_it_was() {
        let (_dir, conn) = temp_db();
        db::set_setting(&conn, TIME_ZONE_KEY, "Europe/London").unwrap();
        store_time_zone_mode(&conn, "auto").unwrap();
        assert_eq!(
            follow_zone(&conn, " Europe/Paris ").unwrap(),
            FollowOutcome::Followed {
                previous: TimeZoneSetting {
                    zone: "Europe/London".into(),
                    mode: Some("auto".into())
                }
            }
        );
        assert_eq!(
            read_time_zone_setting(&conn).unwrap(),
            TimeZoneSetting {
                zone: "Europe/Paris".into(),
                mode: Some("auto".into())
            }
        );
        // Already there: nothing changes, and the same setting comes back.
        assert_eq!(
            follow_zone(&conn, "Europe/Paris").unwrap(),
            FollowOutcome::Unchanged {
                previous: TimeZoneSetting {
                    zone: "Europe/Paris".into(),
                    mode: Some("auto".into())
                }
            }
        );
    }

    #[test]
    fn following_records_auto_on_an_install_that_never_stored_a_mode() {
        let (_dir, conn) = temp_db();
        db::set_setting(&conn, TIME_ZONE_KEY, "Asia/Shanghai").unwrap();
        // The old zone and the missing mode, so the webview can say once what the zone was.
        assert_eq!(
            follow_zone(&conn, "Europe/Paris").unwrap(),
            FollowOutcome::Followed {
                previous: TimeZoneSetting {
                    zone: "Asia/Shanghai".into(),
                    mode: None
                }
            }
        );
        assert_eq!(
            read_time_zone_setting(&conn).unwrap(),
            TimeZoneSetting {
                zone: "Europe/Paris".into(),
                mode: Some("auto".into())
            }
        );
        // A fresh store: the zone and Auto, with no zone before it.
        let (_dir2, fresh) = temp_db();
        assert_eq!(
            follow_zone(&fresh, "Europe/Paris").unwrap(),
            FollowOutcome::Followed {
                previous: TimeZoneSetting {
                    zone: String::new(),
                    mode: None
                }
            }
        );
        assert_eq!(
            read_time_zone_setting(&fresh).unwrap().mode.as_deref(),
            Some("auto")
        );
        // An upgrade already in the computer's zone: no zone written, but Auto recorded.
        let (_dir3, same) = temp_db();
        db::set_setting(&same, TIME_ZONE_KEY, "Europe/Paris").unwrap();
        assert_eq!(
            follow_zone(&same, "Europe/Paris").unwrap(),
            FollowOutcome::Unchanged {
                previous: TimeZoneSetting {
                    zone: "Europe/Paris".into(),
                    mode: None
                }
            }
        );
        assert_eq!(
            read_time_zone_setting(&same).unwrap().mode.as_deref(),
            Some("auto")
        );
    }

    #[test]
    fn following_refuses_an_unknown_or_empty_zone_and_writes_nothing() {
        let (_dir, conn) = temp_db();
        db::set_setting(&conn, TIME_ZONE_KEY, "Europe/London").unwrap();
        for zone in ["Mars/Olympus_Mons", "", "  "] {
            // An outcome, not an error: an error means the store couldn't be asked (verify V2).
            assert_eq!(
                follow_zone(&conn, zone).unwrap(),
                FollowOutcome::Refused,
                "{zone:?}"
            );
        }
        // Not even Auto recorded: the store is as it was.
        assert_eq!(
            read_time_zone_setting(&conn).unwrap(),
            TimeZoneSetting {
                zone: "Europe/London".into(),
                mode: None
            }
        );
    }

    #[test]
    fn the_outcome_goes_to_the_webview_tagged_with_what_happened() {
        let previous = || TimeZoneSetting {
            zone: "Asia/Shanghai".into(),
            mode: None,
        };
        let json = |o: FollowOutcome| serde_json::to_value(o).unwrap();
        assert_eq!(
            json(FollowOutcome::Followed {
                previous: previous()
            }),
            serde_json::json!({
                "outcome": "followed",
                "previous": { "zone": "Asia/Shanghai", "mode": null }
            })
        );
        assert_eq!(
            json(FollowOutcome::Unchanged {
                previous: previous()
            }),
            serde_json::json!({
                "outcome": "unchanged",
                "previous": { "zone": "Asia/Shanghai", "mode": null }
            })
        );
        assert_eq!(
            json(FollowOutcome::Manual),
            serde_json::json!({ "outcome": "manual" })
        );
        assert_eq!(
            json(FollowOutcome::Refused),
            serde_json::json!({ "outcome": "refused" })
        );
    }

    #[test]
    fn the_setting_goes_to_the_webview_as_zone_and_mode() {
        let v = serde_json::to_value(TimeZoneSetting {
            zone: "Europe/Paris".into(),
            mode: None,
        })
        .unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "zone": "Europe/Paris", "mode": null })
        );
    }

    #[test]
    fn the_os_zone_is_the_system_zone_with_linux_prefixes_stripped() {
        assert_eq!(
            os_zone_from(None, Some("Europe/Paris")).as_deref(),
            Some("Europe/Paris")
        );
        assert_eq!(
            os_zone_from(None, Some("  posix/Europe/London ")).as_deref(),
            Some("Europe/London")
        );
        assert_eq!(
            os_zone_from(None, Some("right/Asia/Tokyo")).as_deref(),
            Some("Asia/Tokyo")
        );
        assert_eq!(os_zone_from(None, Some("UTC")).as_deref(), Some("UTC"));
        // Nothing readable, or nothing chrono-tz can name: no zone, never a guessed UTC.
        assert_eq!(os_zone_from(None, None), None);
        assert_eq!(os_zone_from(None, Some("")), None);
        assert_eq!(os_zone_from(None, Some("Mars/Olympus_Mons")), None);
    }

    #[test]
    fn a_tz_variable_wins_and_one_pm_cannot_name_gives_no_zone() {
        assert_eq!(
            os_zone_from(Some("America/New_York"), Some("Europe/Paris")).as_deref(),
            Some("America/New_York")
        );
        assert_eq!(
            os_zone_from(Some(":Asia/Kolkata"), Some("Europe/Paris")).as_deref(),
            Some("Asia/Kolkata")
        );
        // Linux's link prefixes are stripped from TZ as from the system zone.
        assert_eq!(
            os_zone_from(Some(":posix/Europe/Paris"), Some("Europe/London")).as_deref(),
            Some("Europe/Paris")
        );
        assert_eq!(
            os_zone_from(Some("right/Asia/Tokyo"), None).as_deref(),
            Some("Asia/Tokyo")
        );
        // A file path or a rule the process follows that isn't a zone name: PM can't say what the
        // webview is in, so it says nothing rather than the system zone.
        assert_eq!(
            os_zone_from(
                Some("/usr/share/zoneinfo/Europe/Rome"),
                Some("Europe/Paris")
            ),
            None
        );
        assert_eq!(
            os_zone_from(Some("CET-1CEST,M3.5.0,M10.5.0/3"), Some("Europe/Paris")),
            None
        );
        // An empty TZ is the same as none.
        assert_eq!(
            os_zone_from(Some("  "), Some("Europe/Paris")).as_deref(),
            Some("Europe/Paris")
        );
    }
}

/// The webview-owned UI preference blobs — the ONLY `settings` keys the webview may read or write.
/// Holding the list here (rather than letting the webview touch any key) keeps schema-critical and
/// sensitive rows out of reach: the webview must never rewrite e.g. `embedding_dim` (silently
/// corrupting the index) NOR read e.g. the archived `learning_profile`, cursors, or model lists
/// (I-04 — the read side was previously ungated). Read and write share one allowlist because the
/// readable set is exactly the webview's own blobs.
/// The keys the webview may read and write through [`get_pref`]/[`set_pref`].
///
/// `milestone_ui`, `calendar_ui` and `backup_ui` join the presentation blobs because their contents
/// are USER CONTENT, not chrome — the sort map is keyed by project name, the hidden-calendar set and
/// the last calendar an event was created in are calendar ids (frequently the account's email
/// address) and the backup dismissals are keyed by cloud account. Those lived in the webview's `localStorage`, which is plaintext on disk,
/// absent from a `.pmbackup`, and not covered by the store's key. They each get their OWN key rather
/// than joining `project_ui`: `useSidebarSplit` rewrites that blob whole on every divider drag, so a
/// co-tenant would be silently deleted.
///
/// `contacts_ui` is the fourth for the same reason: it holds the Google and iCloud accounts the last
/// new person was sent to, email addresses (the add-to-Google and add-to-iCloud ticks hold none and
/// stay in `localStorage`).
///
/// `mail_ui` is the fifth: which entries of the Mail tab's list are hidden, by mail address and folder
/// name, and whether the separate inboxes are folded away.
///
/// `region_format` is the "Region format" setting, one word: it goes with the data folder as the look does.
///
/// `dev_mode` is no longer one of them: developer mode is per device and decides whether unsigned
/// mods may install and run, so the page can't write it (`mods::devmode`, the `dev_mode_state` and
/// `dev_mode_switch` commands). The old row stays in the store, never read by anything.
///
/// `pinboard` is no longer one of them either: the Pinboard lives in its mod (its board is the mod's
/// own storage), the one page that wrote the row is gone, and the row `settings['pinboard']` is a
/// frozen legacy snapshot that only Rust reads (the Calendar and a project rename or delete, until
/// the move is recorded; backups). A webview that could write it could rewrite the only pre-mod
/// copy of a person's board. Nothing deletes the row.
const WEBVIEW_PREFS: &[&str] = &[
    "appearance",
    "project_ui",
    "milestone_ui",
    "calendar_ui",
    "backup_ui",
    "contacts_ui",
    "mail_ui",
    "region_format",
];

/// Read a UI preference blob the webview previously stored (theme axes, sidebar and calendar
/// layout). These live in the encrypted `settings` table — not the webview's
/// `localStorage` — so they travel with the data folder when it's backed up or
/// moved to another machine. Returns `None` when nothing is stored yet. Gated on
/// [`WEBVIEW_PREFS`] (I-04) so a compromised webview can't read arbitrary settings rows.
#[tauri::command]
pub fn get_pref(state: State<'_, AppState>, key: String) -> Result<Option<String>> {
    if !WEBVIEW_PREFS.contains(&key.as_str()) {
        return Err(Error::Other(format!("preference '{key}' is not readable")));
    }
    let conn = state.conn()?;
    db::get_setting(&conn, &key)
}

/// Persist a UI preference blob (see [`get_pref`]). Restricted to [`WEBVIEW_PREFS`]
/// so the webview can only touch presentation state, never schema-critical keys.
#[tauri::command]
pub fn set_pref(state: State<'_, AppState>, key: String, value: String) -> Result<()> {
    if !WEBVIEW_PREFS.contains(&key.as_str()) {
        return Err(Error::Other(format!("preference '{key}' is not writable")));
    }
    let conn = state.conn()?;
    db::set_setting(&conn, &key, &value)
}

/// The optional biometric app-lock's state for Settings + the launch gate. `available`
/// reflects whether the OS can actually verify (Windows Hello enrolled, polkit on Linux) — the
/// toggle is disabled when it's false so the lock can't be switched on where it could
/// never open. `locked` is the launch gate: enabled and not yet verified this session.
#[derive(Serialize)]
pub struct AppLockStatus {
    pub enabled: bool,
    pub available: bool,
    /// Why it isn't available, where PM can say (Linux).
    pub why_not: Option<applock::WhyNot>,
    /// Turning it on is refused until the person has verified once in this session (`unlock_app`).
    pub prove_first: bool,
    pub locked: bool,
    /// When PM locks itself while it runs.
    pub rules: autolock::Rules,
}

/// Read the app-lock preference, whether the OS can verify, and whether the UI should be
/// gated right now. The gate is computed backend-side (`applock::should_lock`) from the
/// stored preference + this process's verified flag so it can't be flipped from the webview.
/// Off the main thread: the OS probe can take a moment.
#[tauri::command(async)]
pub fn app_lock_status(state: State<'_, AppState>) -> Result<AppLockStatus> {
    let (enabled, rules) = {
        let conn = state.conn()?;
        (
            db::get_bool(&conn, APP_LOCK_ENABLED_KEY, false)?,
            autolock::Rules::read(&conn)?,
        )
    };
    let verified = state
        .app_unlocked
        .load(std::sync::atomic::Ordering::Relaxed);
    let available = applock::available();
    Ok(AppLockStatus {
        enabled,
        available,
        why_not: if available { None } else { applock::why_not() },
        prove_first: applock::PROVE_FIRST && !verified,
        locked: applock::should_lock(enabled, available, verified),
        rules,
    })
}

/// Whether PM is locked now, for the mod dispatcher, which asks on every call and event, and for what opens
/// a window of PM's (`popout::open`, `open_anywhere`): the same decision as [`app_lock_status`]'s `locked`, with the OS probe remembered once it has said yes
/// (`applock::available_remembered`), so it isn't a thread and a WinRT round trip per call and a
/// probe that later fails can't read as unlocked. Never asks the OS while the lock is off. Errors
/// while the store is closed.
pub fn app_locked_for_mods(state: &AppState) -> Result<bool> {
    let enabled = {
        let conn = state.conn()?;
        db::get_bool(&conn, APP_LOCK_ENABLED_KEY, false)?
    };
    let verified = state
        .app_unlocked
        .load(std::sync::atomic::Ordering::Relaxed);
    Ok(enabled && applock::should_lock(enabled, applock::available_remembered(), verified))
}

/// Whether the app lock is switched on, working here or not.
pub(crate) fn app_lock_wanted(conn: &Connection) -> Result<bool> {
    db::get_bool(conn, APP_LOCK_ENABLED_KEY, false)
}

/// Whether the lock is on and works here, locked or not.
pub fn app_lock_on(state: &AppState) -> Result<bool> {
    let enabled = app_lock_wanted(&*state.conn()?)?;
    Ok(enabled && applock::available_remembered())
}

/// Whether PM is open and could lock itself (`autolock`).
pub fn app_lock_armed(state: &AppState) -> Result<bool> {
    let open = state
        .app_unlocked
        .load(std::sync::atomic::Ordering::Relaxed);
    Ok(open && app_lock_on(state)?)
}

/// What guards PM isn't changed while PM is locked.
pub fn refuse_while_locked(state: &AppState) -> Result<()> {
    if app_locked_for_mods(state)? {
        return Err(Error::Other("PM is locked.".into()));
    }
    Ok(())
}

/// Turn the soft app-lock on or off. Enabling is refused when the OS can't verify, so a
/// user can't strand themselves behind a gate that will never open (e.g. no Hello
/// enrolled). On Linux and a Mac the OS can't say that for sure, so
/// there the person has to have verified once first (`applock::PROVE_FIRST`).
///
/// Turning it on doesn't lock PM: whoever does it has PM open before them. From then on it can lock
/// itself (`autolock`). Refused while PM is locked, or "on" from a page would be a way to open it.
/// Turning it off needs the person (`identity`).
#[tauri::command]
pub async fn set_app_lock(app: tauri::AppHandle, enabled: bool) -> Result<()> {
    if !enabled {
        identity::confirm(&app, What::LoosenLock).await?;
    }
    // Off the main thread, as [`app_lock_status`].
    spawn_blocking_result("app lock", move || {
        turn_app_lock(&app.state::<AppState>(), enabled)
    })
    .await
}

fn turn_app_lock(state: &AppState, enabled: bool) -> Result<()> {
    refuse_while_locked(state)?;
    if enabled && !applock::available() {
        return Err(Error::Other(
            "this device can't perform a biometric/Windows Hello check, so the app-lock can't be enabled".into(),
        ));
    }
    if enabled
        && applock::PROVE_FIRST
        && !state
            .app_unlocked
            .load(std::sync::atomic::Ordering::Relaxed)
    {
        return Err(Error::Other(
            "Show that it's you first, so that PM knows the app lock will open for you.".into(),
        ));
    }
    {
        let conn = state.conn()?;
        db::set_bool(&conn, APP_LOCK_ENABLED_KEY, enabled)?;
    }
    if enabled {
        state
            .app_unlocked
            .store(true, std::sync::atomic::Ordering::Relaxed);
    }
    state.autolock.look_again();
    Ok(())
}

/// What the system takes besides the password to open PM, for Settings to say (Linux; `None` elsewhere).
#[tauri::command(async)]
pub fn app_lock_methods() -> Option<applock::Methods> {
    applock::methods()
}

/// Have the system know PM's question, where nobody installed it with PM: an AppImage or a development
/// build on Linux (`applock::WhyNot::NeedsSetup`). The system asks for an administrator's password.
/// `false` when that was refused.
#[tauri::command(async)]
pub fn set_up_app_lock() -> Result<bool> {
    applock::set_up()
}

fn current_model(conn: &Connection) -> Result<String> {
    Ok(db::get_setting(conn, "default_model")?.unwrap_or_else(|| DEFAULT_MODEL.to_string()))
}

/// The ordered model list stored for a role, parsed from its JSON setting. Falls
/// back to the single legacy `default_model` (or `DEFAULT_MODEL`) when unset or
/// empty, so existing installs keep working. Never returns an empty list.
pub(crate) fn models_for(conn: &Connection, key: &str) -> Result<Vec<String>> {
    if let Some(raw) = db::get_setting(conn, key)? {
        if let Ok(list) = serde_json::from_str::<Vec<String>>(&raw) {
            let list: Vec<String> = list
                .into_iter()
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty())
                .collect();
            if !list.is_empty() {
                return Ok(list);
            }
        }
    }
    Ok(vec![current_model(conn)?])
}

/// The effective list to send for a role: the full ordered list when auto-switch
/// is on (so OpenRouter can fall through to the next model on a rate-limit/quota
/// error), otherwise just the primary. Never empty.
pub(crate) fn effective_models(
    conn: &Connection,
    models_key: &str,
    auto_key: &str,
) -> Result<Vec<String>> {
    let models = models_for(conn, models_key)?;
    let auto = db::get_bool(conn, auto_key, false)?;
    if auto {
        Ok(models)
    } else {
        Ok(vec![models
            .into_iter()
            .next()
            .unwrap_or_else(|| DEFAULT_MODEL.to_string())])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A throwaway encrypted store, mirroring `commands`'s test fixture.
    fn temp_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.sqlite");
        let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let conn = db::open(&path, key).unwrap();
        (dir, conn)
    }

    #[test]
    fn a_first_set_up_that_was_left_is_kept_until_it_is_finished() {
        let (_dir, conn) = temp_db();
        assert_eq!(setup_left(&conn).unwrap(), None);
        assert!(!before_the_vault(&conn).unwrap());
        let mut left = SetupLeft {
            level: "detailed".into(),
            step: "models".into(),
            places: SetupPlaces {
                cloud: true,
                local: false,
                later: false,
            },
            placed: String::new(),
            local_ai_here: false,
            folders: vec!["/home/sam/Notes".into()],
            vault_written: false,
        };
        keep_setup_left(&conn, Some(&left)).unwrap();
        assert_eq!(setup_left(&conn).unwrap().as_ref(), Some(&left));
        // A key alone doesn't let the connectors read: the search language is still to be asked.
        assert!(before_the_vault(&conn).unwrap());
        left.vault_written = true;
        keep_setup_left(&conn, Some(&left)).unwrap();
        assert!(!before_the_vault(&conn).unwrap());
        keep_setup_left(&conn, None).unwrap();
        assert_eq!(setup_left(&conn).unwrap(), None);
        // What can't be read counts as none.
        db::set_setting(&conn, SETUP_LEFT_KEY, "{\"level\":1}").unwrap();
        assert_eq!(setup_left(&conn).unwrap(), None);
        assert!(!before_the_vault(&conn).unwrap());
    }

    #[test]
    fn the_wipe_switch_takes_effect_on_the_open_connection() {
        let (_dir, conn) = temp_db();
        for on in [false, true] {
            save_wipe_on_delete(&conn, on).unwrap();
            let pragma: i64 = conn
                .query_row("PRAGMA secure_delete", [], |r| r.get(0))
                .unwrap();
            assert_eq!(pragma, i64::from(on));
            assert_eq!(
                db::get_bool(&conn, db::WIPE_ON_DELETE_KEY, !on).unwrap(),
                on
            );
        }
    }

    #[test]
    fn defaults_match_a_fresh_empty_vault() {
        // The reset-to-default target (#445) must equal what a brand-new vault reports, or "reset"
        // wouldn't restore the out-of-the-box state. Read a fresh empty store exactly as get_settings
        // does and assert Settings::defaults() agrees — so a fallback can't drift out from under it.
        let (_dir, conn) = temp_db();
        let d = Settings::defaults();
        assert_eq!(d.chat_models, models_for(&conn, CHAT_MODELS_KEY).unwrap());
        assert_eq!(
            d.background_models,
            models_for(&conn, BACKGROUND_MODELS_KEY).unwrap()
        );
        assert_eq!(
            d.chat_auto_switch,
            db::get_bool(&conn, CHAT_AUTO_SWITCH_KEY, false).unwrap()
        );
        assert_eq!(
            d.background_auto_switch,
            db::get_bool(&conn, BACKGROUND_AUTO_SWITCH_KEY, false).unwrap()
        );
        assert_eq!(
            d.help_mode,
            db::get_bool(&conn, "help_mode", false).unwrap()
        );
        assert_eq!(
            d.time_zone,
            db::get_setting(&conn, TIME_ZONE_KEY)
                .unwrap()
                .unwrap_or_default()
        );
        assert_eq!(d.reranking, db::reranking_enabled(&conn).unwrap());
        // Nothing leaves for the cloud on a chat's account until the person says so (#787).
        assert!(!d.background_cloud_when_pushed_aside);
        assert!(!background_cloud_when_pushed_aside(&conn, "a-device").unwrap());
        assert_eq!(
            d.indexing_speed,
            db::get_setting(&conn, db::INDEXING_SPEED_KEY)
                .unwrap()
                .unwrap_or_else(|| "fast".into())
        );
        assert_eq!(d.retrieval_k, db::retrieval_k(&conn));
        assert_eq!(
            d.retrieval_confidence_threshold,
            db::retrieval_confidence_threshold(&conn)
        );
        assert_eq!(
            d.default_confidence_threshold,
            db::default_confidence_threshold(&conn)
        );
        // The two roles' effective provider and cloud primary, read as get_settings reads them.
        let chat_models = models_for(&conn, CHAT_MODELS_KEY).unwrap();
        let background_models = models_for(&conn, BACKGROUND_MODELS_KEY).unwrap();
        let (cp, cm) = role_cloud_primary(&conn, Role::Chat, &chat_models).unwrap();
        let (bp, bm) = role_cloud_primary(&conn, Role::Background, &background_models).unwrap();
        assert_eq!(
            (d.chat_provider.clone(), d.chat_cloud_model.clone()),
            (cp, cm)
        );
        assert_eq!(
            (
                d.background_provider.clone(),
                d.background_cloud_model.clone()
            ),
            (bp, bm)
        );
        assert_eq!(d.chat_provider, "openrouter");
        // OpenRouter has no tiers, so a fresh vault reports no route terms for either role.
        let uk = crate::region::region_of_on(Some("Europe/London"), false);
        for role in [Role::Chat, Role::Background] {
            let p = crate::llm_gateway::role_cloud_provider(&conn, role).unwrap();
            assert_eq!(
                crate::direct_providers::route_terms(&conn, p, &uk, None).unwrap(),
                None
            );
        }
        assert!(d.chat_route_terms.is_none() && d.background_route_terms.is_none());
        let v = serde_json::to_value(&d).unwrap();
        assert!(v["chat_route_terms"].is_null() && v["background_route_terms"].is_null());
    }

    /// A role on Gemini reports its terms (paid, free, or blocked where only paid keys are used) and
    /// a role on OpenAI reports none: the sidebar footer and the meter read these two fields.
    #[test]
    fn a_gemini_role_reports_its_terms_from_the_verdict_and_the_region() {
        use crate::direct_providers::{
            key_fp, route_terms, store_key_check, KeyCheck, KeyOutcome, KeyTier, RouteTerms,
        };
        let _g = crate::direct_providers::INBOX_TEST_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        crate::direct_providers::forget_all_seen();
        let (_dir, conn) = temp_db();
        db::set_setting(&conn, "direct_gemini_enabled", "true").unwrap();
        db::set_setting(&conn, "chat_cloud_provider", "gemini").unwrap();
        let provider = crate::llm_gateway::role_cloud_provider(&conn, Role::Chat).unwrap();
        assert_eq!(provider, CloudProvider::Gemini);
        let fp = key_fp("key-a-aaaaaaaaaaaaaaaaaaaaaaaa");
        let paid = KeyCheck {
            tier: Some(KeyTier::Paid),
            ..KeyCheck::of(KeyOutcome::Ok)
        };
        store_key_check(&conn, provider, &paid, &fp).unwrap();
        let uk = crate::region::region_of_on(Some("Europe/London"), false);
        let ny = crate::region::region_of_on(Some("America/New_York"), false);
        assert_eq!(
            route_terms(&conn, provider, &uk, Some(&fp)).unwrap(),
            Some(RouteTerms::Paid)
        );
        let free = KeyCheck {
            tier: Some(KeyTier::Free),
            ..KeyCheck::of(KeyOutcome::Ok)
        };
        store_key_check(&conn, provider, &free, &fp).unwrap();
        assert_eq!(
            route_terms(&conn, provider, &ny, Some(&fp)).unwrap(),
            Some(RouteTerms::Free)
        );
        assert_eq!(
            route_terms(&conn, provider, &uk, Some(&fp)).unwrap(),
            Some(RouteTerms::Blocked)
        );
        crate::direct_providers::forget_all_seen();
    }

    /// With a role on your own key, `get_settings` names THAT model as the cloud primary, not
    /// `chat_models[0]` (OpenRouter's list, which isn't the one answering). A stored-but-not-opted-in
    /// provider is reported as OpenRouter, with OpenRouter's primary.
    #[test]
    fn a_direct_role_reports_its_own_cloud_primary_and_a_demoted_one_reports_openrouters() {
        let (_dir, conn) = temp_db();
        let or_models = models_for(&conn, CHAT_MODELS_KEY).unwrap();
        db::set_setting(&conn, "chat_cloud_provider", "openai").unwrap();
        // Stored, not opted in: demoted.
        let (p, m) = role_cloud_primary(&conn, Role::Chat, &or_models).unwrap();
        assert_eq!(p, "openrouter");
        assert_eq!(m.as_deref(), or_models.first().map(String::as_str));
        // Opted in: the direct role's one model.
        db::set_setting(&conn, "direct_openai_enabled", "true").unwrap();
        let (p, m) = role_cloud_primary(&conn, Role::Chat, &or_models).unwrap();
        assert_eq!(
            (p.as_str(), m.as_deref()),
            ("openai", Some("openai/gpt-6.2-sol"))
        );
        // An empty OpenRouter list has no cloud primary.
        let (_, none) = role_cloud_primary(&conn, Role::Background, &[]).unwrap();
        assert_eq!(none, None);
    }

    #[test]
    fn webview_prefs_allowlist_excludes_sensitive_settings() {
        // I-04: get_pref/set_pref gate on this list, so a compromised webview can read or write ONLY
        // its own UI blobs. Lock it: the eight UI keys are in, and schema-critical / sensitive rows
        // are out — a future edit that accidentally adds one trips this test. Five of them carry
        // user content (project names, calendar ids, backup account ids) that used to sit in the
        // webview's plaintext localStorage, so dropping one of them silently sends it back there.
        for ui in [
            "appearance",
            "project_ui",
            "milestone_ui",
            "calendar_ui",
            "backup_ui",
            "contacts_ui",
            "mail_ui",
            "region_format",
        ] {
            assert!(WEBVIEW_PREFS.contains(&ui), "{ui} should be webview-owned");
        }
        // Developer mode gates unsigned mods: a page that could write it could switch it on (the
        // old `dev_mode` row and the per-device record, `mods_dev_devices`, are Rust's alone). The
        // Pinboard's legacy board is the only pre-mod copy of a person's board: since the Pinboard
        // became a mod no webview may read or write it (a set of `pinboard` is refused).
        for sensitive in [
            "pinboard",
            "embedding_dim",
            "embedding_model",
            "learning_profile",
            "last_backup_at",
            "backup_gdrive_account",
            "dev_mode",
            "mods_dev_devices",
            // The travel check's location opt-in: the backend refuses to read the location unless
            // this device's credential is listed, so a page that could write the row could switch
            // reads on for itself, and the row's credentials are Rust's alone (spec 4.2).
            "travel_location",
            // A direct provider's opt-in carries the not-zero-data-retention warning, and a role's
            // provider and its battery consent route data: a page that could write one could skip
            // the warning or the question. Rust's commands alone write them.
            "direct_openai_enabled",
            "direct_openai_key_check",
            "direct_openai_shares_data",
            "direct_gemini_enabled",
            "direct_gemini_key_check",
            "direct_gemini_chat_models",
            "direct_gemini_background_models",
            // Anthropic's six (no `_shares_data`: it has no tick-box).
            "direct_anthropic_enabled",
            "direct_anthropic_key_check",
            "direct_anthropic_chat_models",
            "direct_anthropic_background_models",
            "direct_anthropic_chat_effort",
            "direct_anthropic_background_effort",
            "chat_cloud_provider",
            "background_cloud_provider",
            "local_llm_power_cloud_consent_direct",
            // The daily spend limits: a safety brake on money. A page that could write one could lift
            // the brake (or set one that never lifts); `set_daily_limit` alone writes them.
            "daily_limit_openrouter_usd",
            "daily_limit_openai_usd",
            "daily_limit_gemini_usd",
            "daily_limit_anthropic_usd",
            "daily_limit_elevenlabs_usd",
        ] {
            assert!(
                !WEBVIEW_PREFS.contains(&sensitive),
                "{sensitive} must never be readable/writable from the webview"
            );
        }
        // The key the location opt-in really uses, not only the name listed above.
        assert!(
            !WEBVIEW_PREFS.contains(&crate::location::opt_in::SETTING),
            "the location opt-in is Rust's alone"
        );
        // Whether a job's text may go to the cloud when chat interrupts it: asked per computer.
        let key = opt_in::BACKGROUND_CLOUD.setting();
        assert!(!WEBVIEW_PREFS.contains(&key), "{key} is Rust's alone");
        // Whether PM may search without Web pressed: asked per computer too.
        let key = opt_in::WEB_SEARCH_AUTO.setting();
        assert!(!WEBVIEW_PREFS.contains(&key), "{key} is Rust's alone");
        // Whether the assistant runs here, and whether it may read contacts: the same.
        for kind in [opt_in::ASSISTANT, opt_in::ASSISTANT_WITHOUT_CONTACTS] {
            let key = kind.setting();
            assert!(!WEBVIEW_PREFS.contains(&key), "{key} is Rust's alone");
        }
        // The keys the limit really uses, not only the names listed above.
        for p in [
            CloudProvider::OpenRouter,
            CloudProvider::OpenAi,
            CloudProvider::Gemini,
            CloudProvider::Anthropic,
            CloudProvider::ElevenLabs,
        ] {
            let key = crate::daily_limit::limit_key(p);
            assert!(!WEBVIEW_PREFS.contains(&key), "{key} is Rust's alone");
        }
        // A role's ordered model list decides which company a reply goes to: a page that could write
        // it would choose that without the gates every list command applies.
        for role in [
            crate::llm_gateway::Role::Chat,
            crate::llm_gateway::Role::Background,
        ] {
            let key = crate::route::route_key(role);
            assert!(!WEBVIEW_PREFS.contains(&key), "{key} is Rust's alone");
        }
    }

    #[test]
    fn the_model_list_control_caps_count_and_id_length_and_dedups() {
        let (_dir, conn) = temp_db();
        // The older control now edits the role's LIST (the first edit stores it); auto-switch on so
        // the whole saved list is in use.
        db::set_bool(&conn, CHAT_AUTO_SWITCH_KEY, true).unwrap();
        let mut models: Vec<String> = (0..100).map(|i| format!("vendor/model-{i}")).collect();
        models.push("vendor/model-0".into()); // duplicate of the first
        models.push("x".repeat(500)); // an absurdly long id
        crate::route::edit::set_openrouter_models(&conn, Role::Chat, &models).unwrap();

        let stored = list_openrouter_ids(&conn, Role::Chat).unwrap().unwrap();
        assert!(stored.len() <= 50, "model count is capped");
        assert!(
            stored.iter().all(|m| m.chars().count() <= 200),
            "over-long id dropped"
        );
        assert_eq!(
            stored.iter().filter(|m| *m == "vendor/model-0").count(),
            1,
            "de-duped"
        );
    }
}
