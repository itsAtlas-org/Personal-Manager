// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The provider dispatch seam: the ONE place every chat/completion routes through, so a role's
//! provider choice (cloud vs a local endpoint) is decided once and can gain new inputs — the
//! power-aware policy (#432) — without touching a single call site.
//!
//! This PR is a **behaviour-frozen refactor**. With no local endpoint configured (the only possible
//! state until #297's live provider lands) every role resolves to the OpenRouter cloud arm with
//! EXACTLY the key + ordered model list it used before, and [`complete`]/[`stream_chat`] call the
//! unchanged `openrouter` functions with identical arguments. The seam is a dispatch enum behind the
//! same two verbs, not a rewrite of the call sites' semantics — proven mechanically by
//! `resolve_provider_with_an_empty_context_is_a_direct_preference_lookup` plus an untouched
//! `openrouter.rs`.
//!
//! **The On battery policy (#432)** is the first real input to the seam. [`resolve`] snapshots the
//! settled power latch (in memory, before any DB guard), and only while it says the battery is low
//! does it read the policy's threshold, scope and consent from the open store — fresh, on the same
//! connection as the routing preference. [`resolve_provider`] then turns a "Local, fall back to
//! cloud" role into [`ProviderChoice::CloudForPower`] when every condition holds, and the plan
//! carries no local arm at all: nothing tries local on a request the policy moved, and the spend is
//! logged against the cloud model with `fallback_reason = "power_policy"`, a deliberate policy and
//! never a failure. "Local only" never moves. A request decides its route once, at dispatch; the
//! long multi-batch jobs re-resolve between batches through [`refresh_plan`].

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

use crate::context_budget;
use crate::error::{Error, Result};
use crate::list_plan::{self, KeyRead, Mode, Seat};
use crate::local_slot::{
    loading_retry_backoff, preemption_retry_delay, tunables, CallOutcome, SlotOutcome,
};
use crate::openai_compat::{self, LocalFailKind, LocalFailure};
use crate::openrouter::{self, ChatMessage, Completion};
use crate::power::{Consent, DirectConsent, PowerScope, PowerSettings, PowerSnapshot, PowerState};
use crate::reply_shape::ReplyShape;
use crate::secret::Secret;
use crate::settings::{
    BACKGROUND_AUTO_SWITCH_KEY, BACKGROUND_MODELS_KEY, CHAT_AUTO_SWITCH_KEY, CHAT_MODELS_KEY,
};
use crate::{db, secrets, AppState};

pub use crate::list_plan::{Ladder, Plan, Rung};

/// Which of PM's AI roles a request belongs to. Chat is the interactive, user-facing model;
/// Background is every unattended `complete()` consumer (summaries, titles, filing, proposals);
/// Assistant is what Focus shows and what is typed there (#1440).
///
/// The assistant FOLLOWS Background until the person gives it a list of its own
/// ([`crate::route::serving_role`]). Everything that serves a request turns the one into the other
/// first, so a following assistant runs on Background's list, its local model, its key and its
/// battery answer, exactly as Focus did before the role existed. Past that point `Role::Assistant`
/// always means "its own list".
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Chat,
    Background,
    Assistant,
}

/// A role's provider preference. `Cloud` is the default for any role whose routing setting is unset
/// — which is EVERY role until #297's live provider introduces the local settings — so a
/// config-less install routes exactly as it does today.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderPref {
    Cloud,
    Local,
    LocalThenCloud,
}

/// The per-role routing preferences, read from settings, with the Local AI switch they answer to.
#[derive(Clone, Copy, Debug)]
pub struct RoutingPrefs {
    pub chat: ProviderPref,
    pub background: ProviderPref,
    /// Background's, while the assistant follows it.
    pub assistant: ProviderPref,
    /// The assistant has a list of its own.
    pub assistant_own: bool,
    /// The Local AI switch (D7, [`crate::local_ai_switch`]). Read with the preferences, on the same
    /// guard, because it decides what a local preference MEANS: while it is off, a role routed to a
    /// local model has nothing to answer it.
    pub local_ai_on: bool,
    /// The roles whose local model switching Local AI off emptied, with none picked since. Read on
    /// the same guard for the same reason: it decides what "Local, fall back to cloud" means for
    /// them once the switch is back on (see [`resolve_provider`]).
    pub emptied: Emptied,
    /// The roles whose STORED list has its first this-computer row BELOW a cloud row. While Local AI
    /// is off, or the role waits for a model, such a role is served by the cloud rows above that row
    /// (the walk stops at the Local row, [`crate::list_plan::plan`]), so nothing here calls it
    /// stopped, asks it for a model, or describes a power move the planner never makes (the policy
    /// moves a role only from a Local HEAD). Never set for a list nobody edited.
    pub local_behind: Emptied,
}

/// Per role: switching Local AI off deleted this role's chosen local model while the role was routed
/// to it, and no model has been picked for it since. D7 puts such a role in a "pick a model" state,
/// and that state has to outlast the switch coming back on: on, the role's routing is still local,
/// and "Local, fall back to cloud" with no model would otherwise quietly answer from the cloud.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Emptied {
    pub chat: bool,
    pub background: bool,
    pub assistant: bool,
}

impl RoutingPrefs {
    pub fn for_role(&self, role: Role) -> ProviderPref {
        match role {
            Role::Chat => self.chat,
            Role::Background => self.background,
            Role::Assistant => self.assistant,
        }
    }

    /// Whether switching Local AI off emptied this role's model, with none picked since.
    pub fn emptied(&self, role: Role) -> bool {
        match role {
            Role::Chat => self.emptied.chat,
            Role::Background => self.emptied.background,
            Role::Assistant => self.emptied.assistant,
        }
    }

    /// The preference the role is served by, which is its stored one except in the "pick a model"
    /// state: an emptied "Local, fall back to cloud" role answers as "Local only" until a model is
    /// picked, which with no model is nothing. What [`resolve_provider`] decides, for the status's
    /// readers ([`effective_route`] and [`power_blocked`] take a preference, not the prefs).
    pub fn served_pref(&self, role: Role) -> ProviderPref {
        match self.for_role(role) {
            // A role whose this-computer row sits below cloud rows is served by those rows while
            // the Local row cannot run.
            ProviderPref::LocalThenCloud if self.local_unreached_behind(role) => {
                ProviderPref::Cloud
            }
            ProviderPref::LocalThenCloud if self.emptied(role) => ProviderPref::Local,
            pref => pref,
        }
    }

    /// Whether the role's stored list has a this-computer row below its cloud rows.
    pub fn local_behind(&self, role: Role) -> bool {
        match role {
            Role::Chat => self.local_behind.chat,
            Role::Background => self.local_behind.background,
            Role::Assistant => self.local_behind.assistant,
        }
    }

    /// Whether this role's Local row sits below cloud rows AND cannot run now (Local AI off, or the
    /// role waits for its model): the walk stops there and the rows above serve the role.
    pub fn local_unreached_behind(&self, role: Role) -> bool {
        self.local_behind(role) && (!self.local_ai_on || self.emptied(role))
    }

    #[cfg(test)]
    pub(crate) fn uniform(pref: ProviderPref) -> Self {
        Self {
            chat: pref,
            background: pref,
            assistant: pref,
            assistant_own: false,
            local_ai_on: true,
            emptied: Emptied::default(),
            local_behind: Emptied::default(),
        }
    }
}

/// Runtime signals that influence routing at dispatch time — today, the On battery policy (#432).
/// It is threaded through EVERY dispatch path and built only inside [`resolve`] (and, through
/// [`Self::from_parts`], by `local_llm_status` from the same inputs, so the status can never
/// describe a route resolve would not take). Do NOT delete it or move its construction out to the
/// callers: this type is the ONE place routing reads runtime state, and building it inside
/// `resolve` is what keeps a new field from rippling out to every dispatch site (15 today).
///
/// `Default` is inert — no field moves anything — which is what keeps
/// `resolve_provider_with_an_empty_context_is_a_direct_preference_lookup` a mechanical proof.
#[derive(Clone, Copy, Debug, Default)]
pub struct RuntimeContext {
    /// The settled latch says BatteryLow AND the open store's threshold is the one it was computed
    /// on.
    pub battery_low: bool,
    pub scope: PowerScope,
    /// The roles the user has agreed may go to the cloud on battery (per role: see
    /// [`crate::power::Consent`]).
    pub consent: Consent,
    /// The same for the providers a person reaches with their own key, kept apart so a yes given
    /// for a zero-retention OpenRouter route never quietly covers a provider that isn't.
    pub direct_consent: DirectConsent,
    /// The provider each role is on now. A role's consent is the one given for THIS provider.
    pub providers: RoleProviders,
    /// "Keep using local until I quit PM" is on.
    pub keep_local: bool,
}

impl RuntimeContext {
    /// Pure. Inert unless the latch is BatteryLow, the store's threshold is not "never", and the
    /// latch was computed against THIS store's threshold — a vault switch or restore mid-tick reads
    /// as inert until the next tick re-latches against the new store.
    pub(crate) fn from_parts(
        snap: &PowerSnapshot,
        settings: &PowerSettings,
        keep_local: bool,
    ) -> Self {
        let agrees = snap.state == PowerState::BatteryLow
            && settings.threshold != 0
            && Some(settings.threshold) == snap.threshold;
        if !agrees {
            return Self::default();
        }
        Self {
            battery_low: true,
            scope: settings.scope,
            consent: settings.consent,
            direct_consent: settings.direct_consent,
            providers: settings.providers,
            keep_local,
        }
    }

    /// Whether the user has said yes to the cloud on battery for this role, for the provider the
    /// role is on NOW: OpenRouter's consent for an OpenRouter role, that provider's own for a direct
    /// one. "Chat said yes on OpenRouter, then moved to OpenAI" is therefore asked again, and the
    /// question names OpenAI.
    pub fn consent_for(&self, role: Role) -> bool {
        crate::power::consent_for(role, &self.providers, self.consent, &self.direct_consent)
    }

    /// The one builder [`resolve`] uses. While the latch is not BatteryLow — which is nearly always
    /// — it returns the inert context WITHOUT reading a single setting. Otherwise it reads the policy
    /// on the caller's guard: never cached, so consent from one store can never route another's.
    fn current(snap: &PowerSnapshot, keep_local: bool, conn: &Connection) -> Self {
        if snap.state != PowerState::BatteryLow {
            return Self::default();
        }
        Self::from_parts(snap, &PowerSettings::read(conn), keep_local)
    }

    /// Whether the policy moves this role to the cloud right now.
    pub fn moves(&self, role: Role) -> bool {
        self.battery_low && self.scope.covers(role) && self.consent_for(role) && !self.keep_local
    }
}

/// The effective provider routing for a request, after [`resolve_provider`] applies runtime policy
/// to the raw preference. With an inert context it mirrors the preference 1:1.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderChoice {
    Cloud,
    Local,
    LocalThenCloud,
    /// A "Local, fall back to cloud" role the On battery policy (#432) has moved to the cloud.
    CloudForPower,
    /// Local AI is switched off and this role is routed to a local model (D7): nothing answers it
    /// until a model is picked in AI & Models. Never the cloud.
    LocalAiOff,
}

/// Decide a role's effective provider from its preference and the current runtime context. **Pure**
/// — no I/O — so it is exhaustively unit-tested and the byte-identical invariant is mechanical, not
/// argued. `runtime` is read HERE and nowhere else, which is what keeps the power policy a change to
/// this one function rather than to the call sites.
///
/// The Local AI switch comes first. Bobby's rule for switching it off with a local model picked is
/// "just empty it and stop ai and tell them to pick a model", so both local preferences resolve to
/// [`ProviderChoice::LocalAiOff`] while it is off — "Local, fall back to cloud" included, which
/// with no local model would otherwise fall through to the cloud ([`hydrate_local_then_cloud`]) and
/// start billing someone who never chose that. A cloud-routed role is untouched.
///
/// The same fall-through waits for that role when the switch comes back on: the model it was
/// emptied of is still gone. So until a model is picked for it ([`RoutingPrefs::emptied`]), an
/// emptied "Local, fall back to cloud" role is served as "Local only", which with no model answers
/// nothing and says to pick one ([`no_provider_message_with`]).
pub fn resolve_provider(
    role: Role,
    prefs: &RoutingPrefs,
    runtime: &RuntimeContext,
) -> ProviderChoice {
    match prefs.for_role(role) {
        ProviderPref::Cloud => ProviderChoice::Cloud,
        // A stored list with its this-computer row BELOW cloud rows, while that row cannot run: the
        // rows above answer and the walk stops at the Local row, so the role is a cloud one.
        ProviderPref::LocalThenCloud if prefs.local_unreached_behind(role) => ProviderChoice::Cloud,
        ProviderPref::Local | ProviderPref::LocalThenCloud if !prefs.local_ai_on => {
            ProviderChoice::LocalAiOff
        }
        // "Local only" never moves: the Roles copy promises it uses the model you picked and fails
        // if that is unreachable, and a one-time consent must not quietly cover a role switched to
        // Local only afterwards (#432 decision 7).
        ProviderPref::Local => ProviderChoice::Local,
        ProviderPref::LocalThenCloud if prefs.emptied(role) => ProviderChoice::Local,
        // The policy moves a role only off a Local HEAD; a list that starts with a cloud row has
        // nothing to move (the planner never makes this move for it).
        ProviderPref::LocalThenCloud if runtime.moves(role) && !prefs.local_behind(role) => {
            ProviderChoice::CloudForPower
        }
        ProviderPref::LocalThenCloud => ProviderChoice::LocalThenCloud,
    }
}

/// Where a role's requests really go right now, once the preference has met the keys and the local
/// endpoint as they are — the status's answer to "what will actually happen?", so the Local AI tab
/// never has to infer it from the preference alone (which is how "no model chosen, so it uses the
/// cloud" came to be said of a role that had nothing to answer with).
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EffectiveRoute {
    /// The cloud model answers.
    Cloud,
    /// The local model answers, with no cloud behind it.
    LocalOnly,
    /// The local model answers, and the cloud model takes over on a hard failure.
    LocalThenCloud,
    /// A person's own list that puts the cloud ahead of this computer ([Claude, This computer]):
    /// the cloud row is asked first and this computer answers when it cannot. Never from
    /// [`effective_route`] itself (which knows only the older three routings); the Local AI view
    /// sets it from the list, so no surface says "local first" about a list that asks the cloud first.
    CloudThenLocal,
    /// A "Local, fall back to cloud" role the On battery policy has moved to the cloud.
    CloudForPower,
    /// Nothing can answer: no key for a cloud route, or no local model for a local one.
    Nothing,
    /// The secret store could not be read, so whether a cloud key exists is unknown.
    Unknown,
}

/// The route [`resolve`] would build for a role, without building it. Pure: mirrors
/// [`resolve_provider`] + [`hydrate_local_then_cloud`] + the empty-model rule in [`local_arm`],
/// pinned against them by `effective_route_is_the_plan_resolve_would_build`.
///
/// `local_ready` is an endpoint AND a model for the role; `moved_for_power` is the status's
/// `PowerRoute::Cloud`. "Local only" never reads a key, so an unreadable store cannot make it
/// `Unknown` — exactly as `resolve` never asks. With Local AI off, a local preference is `Nothing`
/// whatever else holds, as [`resolve_provider`] decides it. `pref` is the one the role is served by
/// ([`RoutingPrefs::served_pref`]), so a role the switch emptied reads as the "Local only" it is
/// served as until a model is picked.
pub fn effective_route(
    pref: ProviderPref,
    local_ai_on: bool,
    local_ready: bool,
    key: KeyPresence,
    moved_for_power: bool,
) -> EffectiveRoute {
    if !local_ai_on && pref != ProviderPref::Cloud {
        return EffectiveRoute::Nothing;
    }
    match pref {
        ProviderPref::Cloud => match key {
            KeyPresence::Present => EffectiveRoute::Cloud,
            KeyPresence::Absent => EffectiveRoute::Nothing,
            KeyPresence::Unreadable => EffectiveRoute::Unknown,
        },
        ProviderPref::Local if local_ready => EffectiveRoute::LocalOnly,
        ProviderPref::Local => EffectiveRoute::Nothing,
        ProviderPref::LocalThenCloud => match (local_ready, key) {
            // `resolve` hydrates the cloud arm on this route whether or not local is ready, and an
            // unreadable store errors there.
            (_, KeyPresence::Unreadable) => EffectiveRoute::Unknown,
            (true, KeyPresence::Present) if moved_for_power => EffectiveRoute::CloudForPower,
            (true, KeyPresence::Present) => EffectiveRoute::LocalThenCloud,
            (true, KeyPresence::Absent) => EffectiveRoute::LocalOnly,
            (false, KeyPresence::Present) => EffectiveRoute::Cloud,
            (false, KeyPresence::Absent) => EffectiveRoute::Nothing,
        },
    }
}

/// [`effective_route`] read for a person's own list: when this computer sits BELOW a cloud row
/// (`local_behind`) and would answer after it, the cloud is asked first, so the role reads
/// [`EffectiveRoute::CloudThenLocal`], not the "local first" the older routing words would say.
/// Every other reading is the older one, so a list nobody edited is described exactly as before.
pub fn effective_route_for_list(effective: EffectiveRoute, local_behind: bool) -> EffectiveRoute {
    match effective {
        EffectiveRoute::LocalThenCloud if local_behind => EffectiveRoute::CloudThenLocal,
        other => other,
    }
}

/// Whether a role's cloud key can be read, for the status's "could the policy move this?" answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyPresence {
    Present,
    Absent,
    /// The secret store could not be read. Never reported as "no key": it may well be there.
    Unreadable,
}

/// Why the On battery policy can NEVER move a role, as the section words it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerBlocked {
    CloudRouting,
    NoLocalModel,
    NoKey,
    KeyUnreadable,
    LocalOnly,
    /// The role's cloud provider is paused (a free Gemini key where PM only uses paid ones): moving
    /// the role to it would make chat fail every call, so the policy keeps it local.
    Paused,
    /// The role's cloud provider is paused by the person's daily limit: the send seam would refuse
    /// every call, so the policy keeps the role local (and the limit lifts at midnight, or when it is
    /// raised).
    LimitReached,
}

/// [`power_blocked_with_limit`] for a provider with no limit in play: the shape every test written
/// before the daily limit uses, so none of them has to say "not limited" fourteen times.
#[cfg(test)]
pub fn power_blocked(
    pref: ProviderPref,
    local_ready: bool,
    key: KeyPresence,
    paused: bool,
) -> Option<PowerBlocked> {
    power_blocked_with_limit(pref, local_ready, key, paused, false)
}

/// Why this role can never be moved by the policy, or `None` if it can. The order is the copy's
/// priority: a keyless "Local only" user gets the keyless copy, because adding a key is the step
/// that comes first for them. A paused provider comes last, the region's pause before the person's
/// own limit: a role that can't move for another reason keeps that reason.
pub fn power_blocked_with_limit(
    pref: ProviderPref,
    local_ready: bool,
    key: KeyPresence,
    paused: bool,
    limit_reached: bool,
) -> Option<PowerBlocked> {
    if pref == ProviderPref::Cloud {
        return Some(PowerBlocked::CloudRouting);
    }
    if !local_ready {
        return Some(PowerBlocked::NoLocalModel);
    }
    match key {
        KeyPresence::Absent => return Some(PowerBlocked::NoKey),
        KeyPresence::Unreadable => return Some(PowerBlocked::KeyUnreadable),
        KeyPresence::Present => {}
    }
    if pref == ProviderPref::Local {
        return Some(PowerBlocked::LocalOnly);
    }
    if paused {
        return Some(PowerBlocked::Paused);
    }
    if limit_reached {
        return Some(PowerBlocked::LimitReached);
    }
    None
}

/// Where the policy has a role right now, for the status. Computed from the same context
/// [`resolve_provider`] reads, so the two cannot disagree.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerRoute {
    /// The policy is not acting on this role.
    Unchanged,
    /// It would move, but the user has not been asked yet — so it stays local.
    NeedsConsent,
    /// It would move, but "Keep using local until I quit PM" is on.
    KeptLocal,
    /// It has moved to the cloud.
    Cloud,
}

pub fn power_route(role: Role, ctx: &RuntimeContext, blocked: Option<PowerBlocked>) -> PowerRoute {
    if blocked.is_some() || !ctx.battery_low || !ctx.scope.covers(role) {
        return PowerRoute::Unchanged;
    }
    if ctx.keep_local {
        return PowerRoute::KeptLocal;
    }
    // Per role: a yes about background work is not a yes about chat.
    if !ctx.consent_for(role) {
        return PowerRoute::NeedsConsent;
    }
    PowerRoute::Cloud
}

/// Settings keys for the cloud provider each role uses: "openrouter" or a direct provider's token
/// ("openai"). Absent or anything else is OpenRouter ([`CloudProvider::from_setting`]), so a
/// config-less install, and every install from before this setting, is untouched. Orthogonal to the
/// routing keys above: "cloud" there means "this role's cloud provider".
pub(crate) const CHAT_CLOUD_PROVIDER_KEY: &str = "chat_cloud_provider";
pub(crate) const BACKGROUND_CLOUD_PROVIDER_KEY: &str = "background_cloud_provider";

/// The role's cloud-provider setting key. The assistant has no older rows of its own: it reads
/// Background's, and nothing ever writes them for it.
pub(crate) fn cloud_provider_key(role: Role) -> &'static str {
    match role {
        Role::Chat => CHAT_CLOUD_PROVIDER_KEY,
        Role::Background | Role::Assistant => BACKGROUND_CLOUD_PROVIDER_KEY,
    }
}

/// The provider the OLD rows name for a role, through the allow-list, with no regard for whether it
/// may be used. Read only by a list nobody has edited (`route::derive`): once a role has a stored
/// list, that list is the one truth and these rows are never read for routing again.
/// DB read only.
pub(crate) fn legacy_stored_role_provider(conn: &Connection, role: Role) -> Result<CloudProvider> {
    Ok(CloudProvider::from_setting(
        db::get_setting(conn, cloud_provider_key(role))?.as_deref(),
    ))
}

/// [`legacy_stored_role_provider`], demoted to OpenRouter when it is a direct provider the person
/// has not opted into. The setters keep that true, so a demotion here is defence in depth for a
/// restored backup or a hand-edited row. DB read only.
pub(crate) fn legacy_role_cloud_provider(conn: &Connection, role: Role) -> Result<CloudProvider> {
    let stored = legacy_stored_role_provider(conn, role)?;
    if stored.is_direct() && !crate::direct_providers::opted_in(conn, stored)? {
        return Ok(CloudProvider::OpenRouter);
    }
    Ok(stored)
}

/// The role's provider as the Settings state command shows it as "stored", beside
/// [`role_cloud_provider`]'s "effective": the provider of the list's first cloud row, which is the
/// person's own list once they have one, else what the old rows say. DB read only.
pub(crate) fn stored_role_provider(conn: &Connection, role: Role) -> Result<CloudProvider> {
    match crate::route::stored_entries(conn, role)? {
        Some(entries) => Ok(head_cloud_provider(&entries)),
        None => legacy_stored_role_provider(conn, role),
    }
}

/// The provider that actually answers the role: the list's first cloud row, or for a list nobody
/// has edited its old provider row, demoted to OpenRouter when that is a direct provider that is not
/// turned on. A stored list is NOT demoted here: a row that cannot be used is skipped, and said, when
/// the request is planned, never answered from another company. DB read only.
pub(crate) fn role_cloud_provider(conn: &Connection, role: Role) -> Result<CloudProvider> {
    match crate::route::stored_entries(conn, role)? {
        Some(entries) => Ok(head_cloud_provider(&entries)),
        None => legacy_role_cloud_provider(conn, role),
    }
}

/// The provider of the first cloud row of a list; OpenRouter, the inert value, when it has none.
fn head_cloud_provider(entries: &[crate::route::Entry]) -> CloudProvider {
    entries
        .iter()
        .find_map(|e| match e {
            crate::route::Entry::Cloud { provider, .. } => Some(*provider),
            crate::route::Entry::Local => None,
        })
        .unwrap_or(CloudProvider::OpenRouter)
}

/// The provider of the role's first cloud row. A list nobody has edited is read as the older rows
/// say (the role's provider, even when its routing is local only), so a person who never edits a
/// list sees no change; a stored list with no cloud row at all reads as OpenRouter, the inert value.
/// DB read only.
pub(crate) fn first_cloud_provider(conn: &Connection, role: Role) -> Result<CloudProvider> {
    role_cloud_provider(conn, role)
}

/// The roles' effective providers, read once: the provider of each role's FIRST cloud row, which is
/// the row the On battery policy would move the role onto and so the one whose consent counts. A
/// list nobody has edited reads exactly as before (the role's own provider setting). What the power
/// policy and its status copy need; it stays `Copy`, one provider per role.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RoleProviders {
    pub chat: CloudProvider,
    pub background: CloudProvider,
    /// The assistant's own, or Background's while it follows that.
    pub assistant: CloudProvider,
}

impl Default for RoleProviders {
    fn default() -> Self {
        Self::OPENROUTER
    }
}

impl RoleProviders {
    /// Everything on OpenRouter: every install's state until it opts into a provider of its own.
    pub const OPENROUTER: Self = Self {
        chat: CloudProvider::OpenRouter,
        background: CloudProvider::OpenRouter,
        assistant: CloudProvider::OpenRouter,
    };

    pub(crate) fn read(conn: &Connection) -> Result<Self> {
        Ok(Self {
            chat: first_cloud_provider(conn, Role::Chat)?,
            background: first_cloud_provider(conn, Role::Background)?,
            assistant: first_cloud_provider(
                conn,
                crate::route::serving_role(conn, Role::Assistant)?,
            )?,
        })
    }

    pub fn for_role(&self, role: Role) -> CloudProvider {
        match role {
            Role::Chat => self.chat,
            Role::Background => self.background,
            Role::Assistant => self.assistant,
        }
    }
}

/// The one owner of the per-role key rule, shared by [`cloud_arm`] and the status. OpenRouter: chat
/// uses the primary key; background prefers the dedicated background key and falls back to the
/// primary, exactly as the call sites did before this seam. A direct provider has one key for both
/// roles (it has no separate background key), read through its row in the provider table.
///
/// Keychain only, no DB: so it is safe with or without the DB guard, which is not true of
/// [`role_cloud_provider`] (see [`background_ready`]).
fn key_for(provider: CloudProvider, role: Role) -> Result<Option<Secret>> {
    match provider {
        CloudProvider::OpenRouter => match role {
            Role::Chat => secrets::get_openrouter_key(),
            Role::Background | Role::Assistant => secrets::get_background_or_primary_key(),
        },
        direct => match crate::direct_providers::provider(direct) {
            Some(row) => (row.get_key)(),
            // A provider with no call yet has no key PM could read, which is "no key".
            None => Ok(None),
        },
    }
}

/// The key that turns speech into words at `provider`, which the person chose by name (I-48), or what is
/// missing. No role and no route: nothing else answers when this one can't.
pub(crate) fn speech_key(app: &AppHandle, provider: CloudProvider) -> Result<Secret> {
    let name = provider.display_name();
    if provider == CloudProvider::ElevenLabs {
        // It does nothing else, so choosing it under Voice is all the turning on there is.
        return secrets::get_elevenlabs_key()?.ok_or_else(|| {
            Error::Other(format!(
                "PM has no key for {name}. Add it in Settings, under Voice."
            ))
        });
    }
    let on = !provider.is_direct()
        || crate::direct_providers::opted_in(&*app.state::<AppState>().conn()?, provider)?;
    if !on {
        return Err(Error::Other(format!(
            "{name} is off. Turn it on in Settings, under AI & Models."
        )));
    }
    key_for(provider, Role::Chat)?.ok_or_else(|| {
        Error::Other(format!(
            "PM has no key for {name}. Add it in Settings, under AI & Models."
        ))
    })
}

/// Whether `candidate` is a key PM already holds for ANOTHER provider than `own`: an OpenRouter key
/// (primary or background) or any other direct provider's saved key. The key check for a direct
/// provider asks this BEFORE any request, so a key pasted into the wrong box is never sent to another
/// company; and the two OpenRouter key commands ask it with `own = OpenRouter`, so a saved OpenAI or
/// Anthropic key can't be sent to openrouter.ai as a Bearer token either. A comparison, so no prefix
/// guess is needed (re-saving the SAME provider's key is never refused: that provider is skipped);
/// an unreadable keychain says no (the key's own write would fail there too).
pub(crate) fn is_a_stored_key_of_another_provider(own: CloudProvider, candidate: &str) -> bool {
    // An unreadable keychain reads as "no key" (the `Err` arms drop out).
    let openrouter = [
        secrets::get_openrouter_key(),
        secrets::get_openrouter_background_key(),
    ]
    .into_iter()
    .map(|k| k.ok().flatten())
    .collect::<Vec<_>>();
    let direct = crate::direct_providers::PROVIDERS
        .iter()
        .map(|d| (d.provider, (d.get_key)().ok().flatten()))
        .chain([(
            CloudProvider::ElevenLabs,
            secrets::get_elevenlabs_key().ok().flatten(),
        )])
        .collect::<Vec<_>>();
    let stored = keys_of_others(own, &openrouter, &direct);
    let stored: Vec<&str> = stored.iter().map(|k| k.expose()).collect();
    is_one_of(candidate, &stored)
}

/// The stored keys that belong to someone other than `own`: the OpenRouter keys (unless `own` IS
/// OpenRouter, so re-saving the same key is fine) and every other direct provider's. PURE.
fn keys_of_others<'a>(
    own: CloudProvider,
    openrouter: &'a [Option<Secret>],
    direct: &'a [(CloudProvider, Option<Secret>)],
) -> Vec<&'a Secret> {
    let or_keys = openrouter
        .iter()
        .filter(|_| own != CloudProvider::OpenRouter)
        .flatten();
    let direct_keys = direct
        .iter()
        .filter(|(p, _)| *p != own)
        .filter_map(|(_, k)| k.as_ref());
    or_keys.chain(direct_keys).collect()
}

/// The comparison alone, pure so it has a test: trimmed, and an empty candidate matches nothing.
fn is_one_of(candidate: &str, stored: &[&str]) -> bool {
    let candidate = candidate.trim();
    !candidate.is_empty() && stored.iter().any(|s| s.trim() == candidate)
}

/// The cloud providers a role's list reaches, in the list's order, each once, that PM may use: a
/// direct provider only while it is turned on. A list nobody has edited whose routing is local only
/// still reads as the role's own provider, because readiness has always asked "can this role reach a
/// cloud provider" of the provider setting alone (the first-run gate must not change for a person
/// who never edits a list); a stored list with no cloud row reaches none. A SHORT lock that is gone
/// before this returns. `Err` when the store is closed or unreadable.
fn role_providers_now(app: &AppHandle, role: Role) -> Result<Vec<CloudProvider>> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    providers_in(&conn, crate::route::serving_role(&conn, role)?)
}

/// [`role_providers_now`] on a connection, so the rule is a plain test.
pub(crate) fn providers_in(conn: &Connection, role: Role) -> Result<Vec<CloudProvider>> {
    let route = crate::route::entries_for(conn, role)?;
    // A person's list is walked only down to a this-computer row that cannot run (Local AI off, or
    // waiting for a model): the rows after it are never tried, so they are not a way for the role to
    // answer, and a Local HEAD leaves the role nothing. A list nobody edited keeps reading every
    // cloud row it has, as readiness always did.
    let reach = if route.derived {
        route.entries.len()
    } else {
        let prefs = routing_prefs(conn)?;
        match route
            .entries
            .iter()
            .position(|e| matches!(e, crate::route::Entry::Local))
        {
            Some(i) if !prefs.local_ai_on || prefs.emptied(role) => i,
            _ => route.entries.len(),
        }
    };
    let mut out: Vec<CloudProvider> = Vec::new();
    for entry in &route.entries[..reach] {
        // A retired row still counts here: readiness is "has a key", the first-run gate must not
        // pop the setup wizard over a person who has keys and a list, and the send says why the
        // role stops (`list_plan::ALL_RETIRED_SENTENCE`).
        if let crate::route::Entry::Cloud { provider, .. } = entry {
            let on = !provider.is_direct() || crate::direct_providers::opted_in(conn, *provider)?;
            if on && !out.contains(provider) {
                out.push(*provider);
            }
        }
    }
    if out.is_empty() && route.derived {
        out.push(role_cloud_provider(conn, role)?);
    }
    Ok(out)
}

/// Whether this role has a cloud key — a read of the role's list, then the keychain's in-memory
/// cache. Ready means ANY cloud row of the list has its key (a restored list can name a provider
/// whose key is not on this device, and the rows after it still count). Pause and the daily limit are
/// not part of ready: they are the send's to refuse and to say, as they always were.
///
/// THE one place that answers "can this role reach a cloud provider": the first-run gate, the three
/// follow-up jobs' `ready` checks and the On battery policy all ask here instead of reading a key
/// themselves (a source scan pins it). It takes a short `state.conn()` lock itself, so it MUST NOT be
/// called with the DB guard held: the mutex is not reentrant, and that is a self-deadlock. A closed
/// store or a read error is `Unreadable`, never `Absent`: the role may well have a key.
pub(crate) fn key_presence(app: &AppHandle, role: Role) -> KeyPresence {
    let Ok(providers) = role_providers_now(app, role) else {
        return KeyPresence::Unreadable;
    };
    let mut unreadable = false;
    for provider in providers {
        match key_for(provider, role) {
            Ok(Some(_)) => return KeyPresence::Present,
            Ok(None) => {}
            Err(_) => unreadable = true,
        }
    }
    if unreadable {
        KeyPresence::Unreadable
    } else {
        KeyPresence::Absent
    }
}

/// Whether this role has a usable cloud key: a key is there. No key, and a keychain that can't be
/// read, both say no — the callers are gates that fail closed. Same lock rule as [`key_presence`].
pub(crate) fn role_has_cloud(app: &AppHandle, role: Role) -> bool {
    key_presence(app, role) == KeyPresence::Present
}

/// [`role_has_cloud`] for a caller that reports a keychain it can't read as an error instead of
/// folding it into "no" (the first-run status does, and always has). Same lock rule as
/// [`key_presence`]: call it BEFORE taking the guard.
pub(crate) fn try_role_has_cloud(app: &AppHandle, role: Role) -> Result<bool> {
    let mut failed = None;
    for provider in role_providers_now(app, role)? {
        match key_for(provider, role) {
            Ok(Some(_)) => return Ok(true),
            Ok(None) => {}
            Err(e) => failed = failed.or(Some(e)),
        }
    }
    failed.map_or(Ok(false), Err)
}

/// Whether the vault is open and the Background role has a model, a cloud key or one chosen on this
/// computer: the gate the three follow-up jobs (chat summary, preferences, title) share.
///
/// The `let` is the point. Written inline as `conn().is_ok() && role_has_cloud(..)`, the guard that
/// `conn()` returns is a temporary that lives to the end of the statement, so it would still be held
/// while `role_has_cloud` took the lock again to read the role's provider, and the non-reentrant
/// mutex would deadlock the app. A source scan pins the call sites.
pub(crate) fn background_ready(app: &AppHandle) -> bool {
    // `Err` is a closed store. The closure drops the guard before the key read below.
    let open = app
        .state::<AppState>()
        .conn()
        .map(|conn| local_configured(&conn, Role::Background));
    open.is_ok_and(|local| local.unwrap_or(false) || role_has_cloud(app, Role::Background))
}

/// Whether work PM starts by itself for `role` waits, because power is being saved and a model on this
/// computer would do it. One on another computer, or in the cloud, costs this one nothing. What the person
/// asks for never asks this. Not with the store's guard held: it resolves the plan.
pub(crate) fn own_work_waits(app: &AppHandle, role: Role) -> bool {
    use crate::power_saving::{on, Save};
    on(Save::Models)
        && resolve_plan(app, role)
            .ok()
            .flatten()
            .and_then(|plan| plan.sizing_arm().map(runs_here))
            .unwrap_or(false)
}

/// Whether a local arm's model runs on this computer, as far as its address and its name say.
fn runs_here(arm: &LocalArm) -> bool {
    !crate::commands::local_is_elsewhere_url(&arm.base_url)
        && !crate::openai_compat::names_a_cloud_model(&arm.model)
}

/// Which provider actually served a completion — recorded on every usage row so cost/latency
/// accounting can tell local from cloud, and so the chat honesty surface (#297 PR6) can render it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provider {
    Cloud,
    Local,
}

impl Provider {
    /// The stable token stored in `usage_log.provider`.
    pub fn as_str(self) -> &'static str {
        match self {
            Provider::Cloud => "cloud",
            Provider::Local => "local",
        }
    }
}

/// Why a request was served by cloud instead of the local endpoint the user preferred. A power-
/// policy switch is kept a categorically distinct variant so it can NEVER be represented as — or
/// collapsed into — a failure (Bobby, item 4). Every reason but `PowerPolicy` and `PushedAside`,
/// both the person's own choice, is failure-family.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FallbackReason {
    /// The local leg was attempted and failed for a concrete wire reason; we fell back to cloud.
    HardFailure(LocalFailKind),
    /// The local host is inside its dead-host cooldown after repeated failures, so the request was
    /// routed to cloud WITHOUT attempting local this turn. Failure-derived, but not a fresh failure.
    Cooldown,
    /// The configured endpoint's address now resolves to a public host over cleartext, so the
    /// call-time posture gate refused it and the request went to cloud instead. NOT a failure and
    /// NOT failure-derived: the local host may be perfectly healthy — what changed is where its
    /// name points. Kept distinct from [`FallbackReason::HardFailure`] precisely so it can never be
    /// read as evidence the host is dead.
    EndpointRefused,
    /// The On battery policy (#432) moved this request to the cloud: a DELIBERATE user policy,
    /// categorically NOT a failure. Its one producer is [`RoutePlan::CloudForPower`]. Kept a variant
    /// of its own so a policy switch can never be folded into a hard-failure value, and filtered out
    /// of the failure strip by [`CallMeta::failure_fallback`].
    PowerPolicy,
    /// Chat took the local model from a background job, and the person has said such a job may use
    /// their cloud model (#787). Their choice, not a failure.
    PushedAside,
    /// A row of the person's list failed without billing and the next one answered. Failure-family
    /// (it is shown in the strip) but kept apart from the local failures above and from
    /// [`FallbackReason::PowerPolicy`].
    ListWalk(crate::error::FailureClass),
    /// A row of the person's list was passed over without a request (no key, paused, remembered as
    /// down) and a later one answered. Kept apart from a failure: nothing was sent to it.
    ListSkip(crate::error::SkipReason),
}

impl FallbackReason {
    /// Why the local model did not answer, in the words the local strip uses (`fallbackCopy` in
    /// `FallbackStrip.tsx`, pinned beside it by a test on each side). Only the local reasons have
    /// their own; anything else reads as the strip's generic clause.
    pub fn local_why(&self) -> &'static str {
        match self {
            FallbackReason::Cooldown => "your local model was resting after repeated errors",
            FallbackReason::PushedAside => "your local model was busy with a chat",
            FallbackReason::EndpointRefused => {
                "your local endpoint's address now points somewhere PM won't send chats in the clear"
            }
            FallbackReason::HardFailure(kind) => match kind {
                LocalFailKind::Timeout => "your local model timed out",
                LocalFailKind::Refused => "your local model wasn't reachable",
                LocalFailKind::ModelLoading => "your local model was still loading",
                LocalFailKind::MalformedStream | LocalFailKind::DegenerateStream => {
                    "your local model's reply was unusable"
                }
                LocalFailKind::ReplyTooLarge => "your local model's reply was too large",
                LocalFailKind::UnfinishedThought => "your local model thought without answering",
                _ => "your local model couldn't answer",
            },
            _ => "your local model couldn't answer",
        }
    }

    /// A stable snake_case token for `usage_log.fallback_reason` and the honesty surface. The
    /// failure family is prefixed `hard_failure:`; a power-policy switch is never in that family.
    /// A list's own walk is `list_<class>` and its skip `list_skip_<reason>`.
    pub fn as_log_str(&self) -> String {
        match self {
            FallbackReason::ListWalk(class) => format!("list_{}", class.as_str()),
            FallbackReason::ListSkip(why) => format!("list_skip_{}", why.as_str()),
            FallbackReason::HardFailure(kind) => format!("hard_failure:{}", fail_kind_slug(kind)),
            FallbackReason::Cooldown => "cooldown".to_string(),
            FallbackReason::EndpointRefused => "endpoint_refused".to_string(),
            FallbackReason::PowerPolicy => "power_policy".to_string(),
            FallbackReason::PushedAside => "pushed_aside".to_string(),
        }
    }
}

/// A stable slug for a wire failure kind — the failure-family detail in `as_log_str`.
fn fail_kind_slug(kind: &LocalFailKind) -> &'static str {
    match kind {
        LocalFailKind::Refused => "refused",
        LocalFailKind::Timeout => "timeout",
        LocalFailKind::MalformedStream => "malformed_stream",
        LocalFailKind::UnrecognisedResponse => "unrecognised_response",
        LocalFailKind::DegenerateStream => "degenerate_stream",
        LocalFailKind::ModelLoading => "model_loading",
        LocalFailKind::ServerError(_) => "server_error",
        LocalFailKind::ClientError(_) => "client_error",
        LocalFailKind::ReplyTooLarge => "reply_too_large",
        LocalFailKind::PromptTooLarge => "prompt_too_large",
        LocalFailKind::UnfinishedThought => "unfinished_thought",
    }
}

/// The same for the log, with the server's status where it answered with one.
fn local_kind(kind: &LocalFailKind) -> String {
    match kind {
        LocalFailKind::ServerError(status) | LocalFailKind::ClientError(status) => {
            format!("{} {status}", fail_kind_slug(kind))
        }
        _ => fail_kind_slug(kind).to_string(),
    }
}

/// Normalized metadata about how a completion was actually served — parallel to the raw
/// [`Completion`] the model returned. Threaded to the usage logger (provider/latency/fallback
/// columns, #297 PR3 migration v37) and to the chat honesty surface (#297 PR6).
#[derive(Clone, Debug)]
pub struct CallMeta {
    pub provider: Provider,
    /// Wall-clock latency of the leg that actually served the reply, in milliseconds.
    pub latency_ms: u64,
    /// Set when the request was NOT served by the user's preferred local endpoint — why, and which
    /// local model was displaced. `None` on a plain success (cloud-preferred, or local succeeded).
    pub fallback: Option<FallbackReason>,
    pub displaced_local_model: Option<String>,
    /// WHICH company answered, when the answer was cloud: the arm's provider, set by the `cloud*`
    /// constructors from the arm that actually ran. `None` for a local answer. It is what
    /// `usage_log.served_provider` records, because a direct id and an OpenRouter id can look alike
    /// and the row could not be told apart by its model name.
    pub cloud_provider: Option<CloudProvider>,
}

impl CallMeta {
    fn cloud(latency: std::time::Duration, provider: CloudProvider) -> Self {
        Self {
            provider: Provider::Cloud,
            latency_ms: latency.as_millis() as u64,
            fallback: None,
            displaced_local_model: None,
            cloud_provider: Some(provider),
        }
    }

    fn local(latency: std::time::Duration) -> Self {
        Self {
            provider: Provider::Local,
            latency_ms: latency.as_millis() as u64,
            fallback: None,
            displaced_local_model: None,
            cloud_provider: None,
        }
    }

    fn cloud_fallback(
        latency: std::time::Duration,
        provider: CloudProvider,
        reason: FallbackReason,
        displaced_local_model: String,
    ) -> Self {
        Self {
            provider: Provider::Cloud,
            latency_ms: latency.as_millis() as u64,
            fallback: Some(reason),
            displaced_local_model: Some(displaced_local_model),
            cloud_provider: Some(provider),
        }
    }

    /// The fallback a UI may present as a failure-family notice. `None` for a power-policy route or
    /// a job the person let go to the cloud when chat pushed it aside: deliberate choices, which
    /// must never share the failure strip (#432).
    pub fn failure_fallback(&self) -> Option<&FallbackReason> {
        self.fallback
            .as_ref()
            .filter(|r| !matches!(r, FallbackReason::PowerPolicy | FallbackReason::PushedAside))
    }

    /// The On battery policy sent this request to the cloud.
    pub fn power_routed(&self) -> bool {
        matches!(self.fallback, Some(FallbackReason::PowerPolicy))
    }
}

/// A [`Completion`] plus the normalized [`CallMeta`] about how it was served. The gateway verbs
/// return this; a call site binds `let LlmOutcome { completion, meta } = …` so its existing use of
/// the completion fields is unchanged and only the accounting reads `meta`.
pub struct LlmOutcome {
    pub completion: Completion,
    pub meta: CallMeta,
}

/// A note to the chat UI about the thinking it is showing. Sent only for a send that asked to see the
/// thinking, like the thinking itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ThinkingNote {
    /// The local leg failed after thinking was shown, before any answer; the cloud answers instead.
    /// The UI drops the shown thinking now — it was the local model's, not the answering one's.
    FellBack,
    /// Thinking was asked for, but the prompt leaves the model no room to think in a proven window,
    /// so this turn was sent with thinking off. Sent with the local model's first answer token, so
    /// it only ever describes a reply the local model gave ([`LocalLeg::forward`]).
    NoRoom,
}

/// What a chat stream hands the command layer: a piece of the answer, a piece of the thinking (only
/// when the send asked for it), or a note about that thinking.
pub enum ChatDelta<'a> {
    Answer(&'a str),
    Thinking(&'a str),
    Note(ThinkingNote),
    /// A later row of the person's list answered: what became of every row, in order, for the
    /// notice. Sent once, after the answer's tokens and before the call returns.
    Walked(&'a [crate::error::Attempt]),
}

/// What a failed local chat leg does next.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum AfterLocalFailure {
    Surface,
    FallBack { drop_thinking: bool },
}

/// Thinking is not an answer: only an answer token rules the cloud out. Shown thinking is dropped
/// (a note to the UI) before the cloud answers, so a cloud reply never sits under local thinking.
pub(crate) fn after_local_failure(
    answered: bool,
    shown_thinking: bool,
    has_cloud: bool,
) -> AfterLocalFailure {
    if has_cloud && !answered {
        AfterLocalFailure::FallBack {
            drop_thinking: shown_thinking,
        }
    } else {
        AfterLocalFailure::Surface
    }
}

/// What the local chat leg has streamed so far, and the one note it may still owe the UI.
#[derive(Default)]
pub(crate) struct LocalLeg {
    /// An answer token has streamed, which rules the cloud out.
    answered: bool,
    /// Thinking has been shown, which a fallback must drop first.
    shown_thinking: bool,
    /// This turn goes with thinking off for want of room, and the UI hasn't been told yet.
    owes_no_room: bool,
}

impl LocalLeg {
    /// Forward one local stream delta. The [`ThinkingNote::NoRoom`] note waits for the first answer
    /// token, because the UI reads it as "Answered without thinking" about the local model's window
    /// — true only of a reply the local model gives. A leg that fails before answering falls back
    /// with the note never sent, so the cloud's reply (which shows no thinking anyway) isn't blamed
    /// on the local window. Pure, so the order is testable without a server.
    pub(crate) fn forward<F: FnMut(ChatDelta<'_>)>(
        &mut self,
        delta: openai_compat::StreamDelta<'_>,
        on_delta: &mut F,
    ) {
        match delta {
            openai_compat::StreamDelta::Answer(t) => {
                if std::mem::take(&mut self.owes_no_room) {
                    on_delta(ChatDelta::Note(ThinkingNote::NoRoom));
                }
                self.answered = true;
                on_delta(ChatDelta::Answer(t));
            }
            openai_compat::StreamDelta::Thinking(t) => {
                self.shown_thinking = true;
                on_delta(ChatDelta::Thinking(t));
            }
        }
    }
}

/// Whether a prompt that already passed the normal fit gate leaves no room to think. Only a
/// PROVEN window decides — PM never acts on its own conservative guess (same rule as the gate).
pub(crate) fn no_room_to_think(est: i64, proven_window: Option<i64>) -> bool {
    context_budget::thinking_prompt_ceiling(proven_window).is_some_and(|c| est > c)
}

/// Adapt a delta sink to the cloud client's `FnMut(&str)`: answers only, and an empty delta is not
/// a token (the rule #852 set for the local arm, now on both).
fn answers_only<'f, F: FnMut(ChatDelta<'_>)>(on_delta: &'f mut F) -> impl FnMut(&str) + 'f {
    move |t: &str| {
        if !t.is_empty() {
            on_delta(ChatDelta::Answer(t))
        }
    }
}

/// Nudge any listening UI (the Local AI tab, the chat sidebar's provider line) to refetch
/// `local_llm_status` because the local endpoint's health may have just changed — recovered to
/// reachable, or dropped into a dead-host cooldown. A payload-less ping: the frontend reads the
/// fresh snapshot itself, and `local_llm_status` debounces its actual probe
/// ([`local_slot::tunables::HEALTH_PROBE_DEBOUNCE`]) so a burst of pings can't hammer the user's
/// server. Fired only where health can transition (an Ok resets strikes; a failure may open a
/// cooldown); cooldown EXPIRY is time-based, so the frontend also refetches once at the deadline.
/// The On battery policy (#432) fires it too, but only on a SETTLED change — the watcher's latch
/// moving, a policy write, the "keep using local" override — never once per poll.
/// `pub(crate)` so the endpoint set/clear commands ([`local_ai`]) fire the same event through one
/// owner of the name string.
pub(crate) fn ping_status(app: &AppHandle) {
    let _ = app.emit("local-llm://status", ());
}

/// Which cloud provider a [`CloudArm`] talks to, and so whose key it carries and whose terms its
/// requests fall under. Every arm is OpenRouter today; the others are the providers a person's own
/// key will be able to reach, named now so the seams (the two dispatch functions below, and what a
/// mod may use) decide about them in one place each instead of by accident later.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloudProvider {
    OpenRouter,
    Anthropic,
    Gemini,
    OpenAi,
    /// Speech to words and nothing else (`elevenlabs_speech.rs`): no role, list or stored setting can name
    /// it, so it is never read back as one either.
    #[serde(skip_deserializing)]
    ElevenLabs,
}

impl CloudProvider {
    /// The stable token for the provider (a log line, and the stored setting value; the setting's
    /// parser, [`Self::from_setting`], is an allow-list so an unknown stored value can never become
    /// an arm). The serde form is the same word.
    pub fn as_str(self) -> &'static str {
        match self {
            CloudProvider::OpenRouter => "openrouter",
            CloudProvider::Anthropic => "anthropic",
            CloudProvider::Gemini => "gemini",
            CloudProvider::OpenAi => "openai",
            CloudProvider::ElevenLabs => "elevenlabs",
        }
    }

    /// Everything but OpenRouter is a provider the person's own key reaches: no zero-data-retention
    /// pin, opt-in, and served to a mod only after the person said yes to that mod (I-13).
    pub fn is_direct(self) -> bool {
        self != CloudProvider::OpenRouter
    }

    /// Parse a stored provider choice. An ALLOW-LIST of the providers whose call exists: "openai",
    /// "gemini" and "anthropic" are the direct providers today, and anything else (absent or junk) is
    /// OpenRouter, so a stored value can never name an arm that can't be built. Each provider PR adds
    /// its arm here.
    pub fn from_setting(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("openai") => CloudProvider::OpenAi,
            Some("gemini") => CloudProvider::Gemini,
            Some("anthropic") => CloudProvider::Anthropic,
            _ => CloudProvider::OpenRouter,
        }
    }

    /// The provider as a person names it.
    pub fn display_name(self) -> &'static str {
        match self {
            CloudProvider::OpenRouter => "OpenRouter",
            CloudProvider::Anthropic => "Anthropic",
            CloudProvider::Gemini => "Google Gemini",
            CloudProvider::OpenAi => "OpenAI",
            CloudProvider::ElevenLabs => "ElevenLabs",
        }
    }
}

/// The cloud arm's hydrated inputs: the provider, its API key and the ordered model list
/// (auto-switch fallback).
pub struct CloudArm {
    pub provider: CloudProvider,
    pub key: Secret,
    pub models: Vec<String>,
    /// The effort level for this role on this arm's primary model, already checked against that
    /// model's levels. `None` omits the field (the model's own default). OpenRouter arms are always
    /// `None`: its effort, if any, is the model's.
    pub effort: Option<String>,
    /// On whose terms the key was when this arm was built, and only when the verdict was about THIS
    /// key (see `cloud_arm`). `None` for OpenRouter and OpenAI, and for a Gemini key with no usable
    /// verdict, which reads as free. A held plan is also judged by what calls learned since: see
    /// `gemini_direct`.
    pub tier: Option<crate::direct_providers::KeyTier>,
    /// The role this arm was built for, set by the one real builder (`cloud_arm`). `None` for an arm
    /// made any other way. Only `anthropic_direct` reads it, to switch Haiku's thinking off for the
    /// BACKGROUND role alone: the effort can't stand in for it, because a chat role can store a level
    /// too.
    pub role: Option<Role>,
}

impl CloudArm {
    /// An arm with no effort, tier or role set, which is every arm but a direct one with a chosen
    /// level.
    pub fn new(provider: CloudProvider, key: Secret, models: Vec<String>) -> Self {
        Self {
            provider,
            key,
            models,
            effort: None,
            tier: None,
            role: None,
        }
    }
}

/// The local arm's hydrated inputs: the normalized base URL, the single model id chosen for the
/// role, and an optional bearer token (kept in the keychain, never handed to the webview).
pub struct LocalArm {
    pub base_url: String,
    pub model: String,
    pub token: Option<Secret>,
    /// The role this model was chosen for. A job a chat pushed off it asks, because the yes to use
    /// the cloud then was given for Background only.
    pub role: Role,
    /// Somebody is looking at the screen for this answer ([`Plan::while_somebody_waits`]), so a call that
    /// isn't streamed goes before background work, as a chat does.
    pub waited_for: bool,
}

/// The resolved route for a request — which provider to use, hydrated with what it needs. Cloud is
/// the only reachable arm on a config-less install; the local arms are built once #297 PR3's Local
/// AI settings are configured. `LocalThenCloud` carries BOTH arms so the executor can fall back
/// without re-resolving.
pub enum RoutePlan {
    Cloud(CloudArm),
    LocalOnly(LocalArm),
    LocalThenCloud {
        local: LocalArm,
        cloud: CloudArm,
    },
    /// The On battery policy moved this request to the cloud. Carries NO LocalArm on purpose:
    /// nothing may try local on a request the policy moved (no reverse fallback — "Keep using local"
    /// is the escape, decision 5), and spend must be attributed to the cloud model.
    CloudForPower {
        cloud: CloudArm,
        displaced_local_model: String,
    },
}

impl RoutePlan {
    /// The primary model id this route will try FIRST — used to attribute logged spend when the
    /// server did not report which model actually served the request. For the local arms this is the
    /// local model; a fallback records the actually-served (cloud) model via [`Completion::model`].
    pub fn primary_model_id(&self) -> &str {
        match self {
            RoutePlan::Cloud(arm) | RoutePlan::CloudForPower { cloud: arm, .. } => {
                arm.models.first().map(String::as_str).unwrap_or_default()
            }
            RoutePlan::LocalOnly(local) | RoutePlan::LocalThenCloud { local, .. } => &local.model,
        }
    }

    /// The ordered model list this route will use — for the cost logger, which prices per model. A
    /// local arm has exactly one model, borrowed as a one-element slice.
    pub fn models(&self) -> &[String] {
        match self {
            RoutePlan::Cloud(arm) | RoutePlan::CloudForPower { cloud: arm, .. } => &arm.models,
            RoutePlan::LocalOnly(local) | RoutePlan::LocalThenCloud { local, .. } => {
                std::slice::from_ref(&local.model)
            }
        }
    }

    /// The On battery policy chose this route.
    pub fn is_power_routed(&self) -> bool {
        matches!(self, RoutePlan::CloudForPower { .. })
    }

    /// Whether this plan exists only because Local AI was on when it was resolved: it has a local
    /// arm, or it is the cloud arm the On battery policy put in place of one. Such a plan must not
    /// run once the switch is off (D7), and the long background jobs hold their plan across batches
    /// ([`refresh_plan`] keeps it when a re-resolve finds nothing), so the executor asks this.
    pub fn needs_local_ai(&self) -> bool {
        !matches!(self, RoutePlan::Cloud(_))
    }
}

/// The executor's half of the Local AI switch (D7), asked where [`resolve`]'s half cannot reach: a
/// plan resolved before the switch went off, and every cloud fallback from a local arm, which would
/// otherwise turn "Local AI is off" into a silent bill. Reads the runtime copy of the switch, so it
/// holds while the store is shut too.
fn local_ai_gate(rt: &crate::local_slot::LocalRuntime) -> Result<()> {
    if rt.local_ai_on() {
        Ok(())
    } else {
        Err(local_ai_off())
    }
}

fn local_ai_off() -> Error {
    Error::NoFallback(crate::local_ai_switch::LOCAL_AI_OFF_MESSAGE.into())
}

/// Settings keys for the per-role routing preference. Absent → `Cloud`, which is what makes the seam
/// strictly additive: a config-less install never touches a local code path.
pub(crate) const CHAT_ROUTING_KEY: &str = "local_llm_chat_routing";
pub(crate) const BACKGROUND_ROUTING_KEY: &str = "local_llm_background_routing";

/// Settings keys for the local endpoint. The base URL is shared across roles (one server); the model
/// is chosen per role. The bearer token lives in the keychain, never in settings.
pub(crate) const LOCAL_BASE_URL_KEY: &str = "local_llm_base_url";
pub(crate) const LOCAL_CHAT_MODEL_KEY: &str = "local_llm_chat_model";
pub(crate) const LOCAL_BACKGROUND_MODEL_KEY: &str = "local_llm_background_model";
pub(crate) const LOCAL_ASSISTANT_MODEL_KEY: &str = "local_llm_assistant_model";

/// Settings keys for [`Emptied`], `"true"` or absent. Written by `local_ai_switch::write_off`;
/// deleted when a model is chosen for the role (`local_ai::set_local_llm_role_model`) or a list edit
/// leaves the role without this computer's row (`route::edit::save`), when the server is forgotten
/// while Local AI is on
/// (`clear_local_llm_endpoint`), and by the Local AI tab's reset.
pub(crate) const CHAT_MODEL_EMPTIED_KEY: &str = "local_llm_chat_model_emptied";
pub(crate) const BACKGROUND_MODEL_EMPTIED_KEY: &str = "local_llm_background_model_emptied";
pub(crate) const ASSISTANT_MODEL_EMPTIED_KEY: &str = "local_llm_assistant_model_emptied";

/// The local model key for a role, and its [`Emptied`] key.
pub(crate) fn local_model_keys(role: Role) -> (&'static str, &'static str) {
    match role {
        Role::Chat => (LOCAL_CHAT_MODEL_KEY, CHAT_MODEL_EMPTIED_KEY),
        Role::Background => (LOCAL_BACKGROUND_MODEL_KEY, BACKGROUND_MODEL_EMPTIED_KEY),
        Role::Assistant => (LOCAL_ASSISTANT_MODEL_KEY, ASSISTANT_MODEL_EMPTIED_KEY),
    }
}

/// Parse a stored routing preference. Absent (every install today), `"cloud"`, or an unrecognised
/// value all resolve to `Cloud` — the strictly-additive default.
fn parse_pref(raw: Option<String>) -> ProviderPref {
    match raw.as_deref() {
        Some("local") => ProviderPref::Local,
        Some("local-then-cloud") => ProviderPref::LocalThenCloud,
        _ => ProviderPref::Cloud,
    }
}

/// The routing the OLD rows say, with the Local AI switch and the emptied records. Read by a list
/// nobody has edited (`route::derive`) and by [`routing_prefs`] for such a role, never for a role
/// that has a stored list.
pub(crate) fn legacy_routing_prefs(conn: &rusqlite::Connection) -> Result<RoutingPrefs> {
    let background = parse_pref(crate::db::get_setting(conn, BACKGROUND_ROUTING_KEY)?);
    let background_emptied = crate::db::get_bool(conn, BACKGROUND_MODEL_EMPTIED_KEY, false)?;
    Ok(RoutingPrefs {
        chat: parse_pref(crate::db::get_setting(conn, CHAT_ROUTING_KEY)?),
        background,
        assistant: background,
        assistant_own: false,
        local_ai_on: crate::local_ai_switch::read(conn)?,
        emptied: Emptied {
            chat: crate::db::get_bool(conn, CHAT_MODEL_EMPTIED_KEY, false)?,
            background: background_emptied,
            assistant: background_emptied,
        },
        local_behind: Emptied::default(),
    })
}

/// Whether a list has its first this-computer row below at least one cloud row.
pub(crate) fn local_is_behind(entries: &[crate::route::Entry]) -> bool {
    entries
        .iter()
        .position(|e| matches!(e, crate::route::Entry::Local))
        .is_some_and(|i| i > 0)
}

/// What a person's own list says about where a role runs, in the words the old routing used: no
/// this-computer row is `Cloud`, this computer alone is `Local`, this computer beside any cloud row
/// is `LocalThenCloud`. (Where the row sits is the planner's to read; the Local AI tab and the
/// switch only ask "does this role use a local model, and is anything else behind it".)
pub(crate) fn pref_of_list(entries: &[crate::route::Entry]) -> ProviderPref {
    let local = entries
        .iter()
        .any(|e| matches!(e, crate::route::Entry::Local));
    let cloud = entries
        .iter()
        .any(|e| matches!(e, crate::route::Entry::Cloud { .. }));
    match (local, cloud) {
        (false, _) => ProviderPref::Cloud,
        (true, false) => ProviderPref::Local,
        (true, true) => ProviderPref::LocalThenCloud,
    }
}

/// The routing every reader sees: a role with a stored list reads its routing FROM the list (so the
/// Local AI tab, the switch and the status never describe a routing the person did not write), and a
/// role without one reads the old rows exactly as before.
pub(crate) fn routing_prefs(conn: &rusqlite::Connection) -> Result<RoutingPrefs> {
    let mut prefs = legacy_routing_prefs(conn)?;
    if let Some(list) = crate::route::stored_entries(conn, Role::Chat)? {
        prefs.chat = pref_of_list(&list);
        prefs.local_behind.chat = local_is_behind(&list);
    }
    if let Some(list) = crate::route::stored_entries(conn, Role::Background)? {
        prefs.background = pref_of_list(&list);
        prefs.local_behind.background = local_is_behind(&list);
    }
    if let Some(list) = crate::route::stored_entries(conn, Role::Assistant)? {
        prefs.assistant = pref_of_list(&list);
        prefs.assistant_own = true;
        prefs.emptied.assistant = crate::db::get_bool(conn, ASSISTANT_MODEL_EMPTIED_KEY, false)?;
        prefs.local_behind.assistant = local_is_behind(&list);
    } else {
        prefs.assistant = prefs.background;
        prefs.local_behind.assistant = prefs.local_behind.background;
    }
    Ok(prefs)
}

/// The routing words a role's Local AI view shows (`cloud`, `local`, `local-then-cloud`), from the
/// list when the role has one, else the old row. The one place the Local AI code reads it.
pub(crate) fn routing_word(conn: &rusqlite::Connection, role: Role) -> Result<&'static str> {
    Ok(match routing_prefs(conn)?.for_role(role) {
        ProviderPref::Cloud => "cloud",
        ProviderPref::Local => "local",
        ProviderPref::LocalThenCloud => "local-then-cloud",
    })
}

/// Resolve the route for a role: decide the provider (pure), then hydrate the chosen arm(s). Returns
/// `None` when no provider is usable (no key AND no local endpoint), so each caller keeps its own
/// no-provider behaviour (a background job skips; an interactive command returns
/// [`no_provider_message`]). Takes only `role`; the [`RuntimeContext`] is built HERE, never by the
/// caller, so a new input never re-plumbs a single dispatch site.
///
/// Every DB read below takes the lock briefly and drops it — the mutex is non-reentrant, so nothing
/// holds a lock across `resolve`'s return or across the caller's later work. The power latch is read
/// BEFORE the DB guard is taken, so no lock is ever acquired while another is held.
pub fn resolve(app: &AppHandle, role: Role) -> Result<Option<RoutePlan>> {
    // A mod is handed one of the four old shapes, never a ladder: the return type says so (I-13).
    Ok(match resolve_in(app, role, Mode::Mod)? {
        Some(Plan::Route(plan)) => Some(plan),
        Some(Plan::Ladder(_)) | None => None,
    })
}

/// The plan for a person's own request: their list as it stands, walked rung by rung when it is
/// more than one of the old shapes. EVERY caller that is not a mod asks here, never [`resolve`]
/// (a scan pins it), so a mod can never be handed a ladder and a person never a mod's cut of their
/// list. Same locking as [`resolve`].
pub fn resolve_plan(app: &AppHandle, role: Role) -> Result<Option<Plan>> {
    resolve_in(app, role, Mode::Person)
}

/// What the store says about a role's request, read under ONE short guard.
struct Read {
    /// The role that serves it: the one asked for, or Background for an assistant that follows it.
    role: Role,
    prefs: RoutingPrefs,
    ctx: RuntimeContext,
    route: crate::route::RoleRoute,
    /// Each direct provider that has a row: whether it is turned on, and what its arm needs from the
    /// store.
    direct: Vec<(CloudProvider, bool, crate::direct_providers::ArmInputs)>,
}

fn resolve_in(app: &AppHandle, asked: Role, mode: Mode) -> Result<Option<Plan>> {
    let state = app.state::<AppState>();
    // In-memory and read BEFORE the DB guard, so no lock is ever taken while another is held.
    let snap = state.local_ai.power_snapshot(Instant::now());
    let keep_local = state.local_ai.keep_local();

    let Read {
        role,
        prefs,
        ctx,
        route,
        direct,
    } = {
        let conn = state.conn()?;
        let role = crate::route::serving_role(&conn, asked)?;
        // Write what earlier calls learned about a key's tier BEFORE the consent is read: a paid key
        // that a call just found free drops its On battery yes here, so this very plan can't still
        // send under that yes. Cheap when nothing is pending (no key read, no DB write).
        crate::direct_providers::apply_seen(&conn)?;
        let prefs = routing_prefs(&conn)?;
        let ctx = RuntimeContext::current(&snap, keep_local, &conn);
        let route = crate::route::entries_for(&conn, role)?;
        let mut direct = Vec::new();
        for entry in &route.entries {
            if let crate::route::Entry::Cloud { provider, .. } = entry {
                if provider.is_direct() && !direct.iter().any(|(p, _, _)| p == provider) {
                    direct.push((
                        *provider,
                        crate::direct_providers::opted_in(&conn, *provider)?,
                        crate::direct_providers::arm_inputs(&conn, *provider, role)?,
                    ));
                }
            }
        }
        Read {
            role,
            prefs,
            ctx,
            route,
            direct,
        }
    };

    // The guard is gone: the keychain, the local arm's own short reads and the limit's read (which
    // takes the guard itself) may all run now.
    let has_local = route
        .entries
        .iter()
        .any(|e| matches!(e, crate::route::Entry::Local));
    // With Local AI off the role stops at the planner and no local arm (nor its token) is read.
    let local = if has_local && prefs.local_ai_on {
        local_arm(app, role)?
    } else {
        None
    };
    let mut seat = |p: CloudProvider| -> Seat {
        let (opted_in, inputs) = match direct.iter().find(|(d, _, _)| *d == p) {
            Some((_, on, inputs)) => (*on, Some(inputs)),
            None => (!p.is_direct(), None),
        };
        // A provider that is turned off is never asked for its key.
        if !opted_in {
            return Seat {
                opted_in,
                key: KeyRead::None,
                tier: None,
            };
        }
        let key = match key_for(p, role) {
            Ok(Some(k)) => KeyRead::Key(k),
            Ok(None) => KeyRead::None,
            Err(e) => KeyRead::Unreadable(e.to_string()),
        };
        // A stored verdict counts only when it was stored beside THIS key: a verdict carried in a
        // backup or a shared vault says nothing about a key typed on this device.
        let tier = match (&key, inputs) {
            (KeyRead::Key(k), Some(i)) => {
                crate::direct_providers::tier_for_key(i.tier, i.key_fp.as_deref(), k.expose())
            }
            _ => None,
        };
        Seat {
            opted_in,
            key,
            tier,
        }
    };
    // The policy never moves a role onto a paused provider (a free Gemini key where only paid ones
    // are used): the status says it stays local, and the send seam would refuse it. Nor onto one the
    // person's daily limit has paused: the send seam would refuse it, so the role would fail every
    // call on battery instead of staying on the local model. No guard is held here (the block above
    // has closed), which the limit's read needs.
    let power_ok = |arm: &CloudArm| {
        !crate::direct_providers::arm_paused(arm)
            && !crate::daily_limit::is_paused(app, arm.provider)
    };
    list_plan::plan(
        list_plan::Inputs {
            role,
            asked,
            route: &route,
            prefs: &prefs,
            ctx: &ctx,
            local,
        },
        mode,
        &mut seat,
        &power_ok,
    )
}

/// The "Local, fall back to cloud" ladder, with the power policy's one substitution. Pure. The
/// policy only ever replaces a both-arms pair, so it adds no failure mode and can never route a
/// request to nothing: without a key or without a local model, the plan is exactly the one the
/// preference alone gives.
///
/// Since the list became the route this is no longer what [`resolve_in`] builds with: the planner
/// ([`list_plan::plan`]) does, and is held to this function's answers by the golden plan test, which
/// keeps it as the oracle for every configuration that existed before lists.
#[cfg(test)]
pub(crate) fn hydrate_local_then_cloud(
    power: bool,
    local: Option<LocalArm>,
    cloud: Option<CloudArm>,
) -> Option<RoutePlan> {
    match (local, cloud) {
        // The On battery policy moved it: the cloud arm alone, naming the local model it displaced.
        (Some(local), Some(cloud)) if power => Some(RoutePlan::CloudForPower {
            displaced_local_model: local.model,
            cloud,
        }),
        // Both configured: the real local-then-cloud route (the executor falls back in-arm).
        (Some(local), Some(cloud)) => Some(RoutePlan::LocalThenCloud { local, cloud }),
        // Local configured, no cloud key: honour the local preference with no fallback available.
        (Some(local), None) => Some(RoutePlan::LocalOnly(local)),
        // Local not configured: fall through to cloud, exactly as before local existed.
        (None, Some(cloud)) => Some(RoutePlan::Cloud(cloud)),
        (None, None) => None,
    }
}

/// Re-resolve between batches of a long background job, so a filing run that started on mains
/// follows the user onto battery (and back) at the next batch boundary rather than at the end of a
/// big import. Keeps the running plan on `Ok(None)` or `Err` (logged), so a started run is never
/// stranded by a vault that locked mid-run.
///
/// Deliberately NOT re-checked: the in-call retry loops in `run_local_complete` (the preemption and
/// model-loading budgets). That request has already started on its arm and may already have caused a
/// load; moving it mid-call would pay for the load and then not use it.
pub fn refresh_plan(app: &AppHandle, role: Role, plan: &mut Plan) {
    match resolve_plan(app, role) {
        Ok(Some(fresh)) => *plan = fresh,
        Ok(None) => {}
        Err(e) => {
            eprintln!(
                "llm_gateway: kept the running route — re-resolving between batches failed ({e})"
            )
        }
    }
}

/// Appended to a failed reply that the On battery policy sent to the cloud. The person most likely
/// to meet it is offline on battery, and the override is the one thing that gets them an answer.
pub(crate) const POWER_ROUTED_FAILED_HINT: &str = "you're on battery, so PM sent this to the cloud. To use your local model instead, press \"Move back now\" in Settings → AI & Models → On battery.";

pub(crate) fn power_route_error(e: Error, hint: &str) -> Error {
    Error::Other(format!("{e} — {hint}"))
}

/// [`POWER_ROUTED_FAILED_HINT`] as it is true of `moved`, the model the policy set aside: one that
/// runs in Ollama's cloud is not called local.
fn power_routed_hint(moved: &str) -> String {
    if openai_compat::names_a_cloud_model(moved) {
        return POWER_ROUTED_FAILED_HINT
            .replace("your local model", crate::offers::YOUR_CLOUD_MODEL);
    }
    POWER_ROUTED_FAILED_HINT.to_string()
}

/// The hint a failure of `plan` carries: `None` unless the On battery policy moved it.
pub(crate) fn power_hint(plan: &Plan) -> Option<String> {
    match plan {
        Plan::Route(RoutePlan::CloudForPower {
            displaced_local_model,
            ..
        }) => Some(power_routed_hint(displaced_local_model)),
        _ => None,
    }
}

/// The OpenRouter rows of the plan a mod's call runs on, which is what the mod's money prompt names
/// (see `mods::api::ai::ModelEdge::listed_models`). A list nobody has edited keeps what it always
/// was: the Background role's whole saved list in the person's order, with auto-switch ignored, so
/// the prompt stays true when the person turns auto-switch on later. A list the person wrote is its
/// own source: the first run of OpenRouter rows when the list's first cloud row is OpenRouter, and
/// nothing when it is a direct provider's (the prompt then names that one row's model, from the
/// plan itself).
pub(crate) fn background_model_list(app: &AppHandle) -> Result<Vec<String>> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let route = crate::route::entries_for(&conn, Role::Background)?;
    if route.derived {
        return crate::settings::models_for(&conn, BACKGROUND_MODELS_KEY);
    }
    Ok(list_plan::mod_openrouter_models(&route.entries))
}

/// Whether the person's daily limit has paused a provider right now, for the not-working card (it
/// never offers a provider that is paused) and for a mod's call (behind a local model, it never
/// asks about a key that is). The limit's read takes the guard itself, so this is called with none held, like the
/// readiness reads; it lives here because the gateway is the one
/// place allowed to ask (a scan pins that).
pub(crate) fn limit_paused(app: &AppHandle, p: CloudProvider) -> bool {
    crate::daily_limit::is_paused(app, p)
}

/// OpenRouter's first model for a role, when its key is here: what the not-working card can offer as
/// "OpenRouter". `None` with no key, an unreadable keychain or an empty list. Takes the guard once,
/// after the keychain read.
pub(crate) fn openrouter_offer_model(app: &AppHandle, role: Role) -> Option<String> {
    let key = key_for(CloudProvider::OpenRouter, role).ok().flatten()?;
    drop(key);
    let state = app.state::<AppState>();
    let conn = state.conn().ok()?;
    first_offerable_openrouter(&conn, role)
}

/// The first of a role's OpenRouter models PM would send. A stored list can hold a row naming
/// Anthropic's Mythos, which is never offered. DB read only.
fn first_offerable_openrouter(conn: &Connection, role: Role) -> Option<String> {
    role_openrouter_ids(conn, role)
        .ok()?
        .into_iter()
        .find(|id| !crate::direct_models::names_anthropic_mythos(id))
}

/// The OpenRouter models a role has: the OpenRouter rows of its list when it has one of its own
/// (none at all is possible, and then there is nothing to offer), else the saved model list it has
/// always had. DB read only.
pub(crate) fn role_openrouter_ids(conn: &Connection, role: Role) -> Result<Vec<String>> {
    match crate::route::stored_entries(conn, role)? {
        Some(list) => Ok(list
            .into_iter()
            .filter_map(|e| match e {
                crate::route::Entry::Cloud {
                    provider: CloudProvider::OpenRouter,
                    model,
                    ..
                } => Some(model),
                _ => None,
            })
            .collect()),
        None => {
            let (models_key, _) = openrouter_keys(role);
            crate::settings::models_for(conn, models_key)
        }
    }
}

/// The settings keys of OpenRouter's model list and auto-switch for a role.
pub(crate) fn openrouter_keys(role: Role) -> (&'static str, &'static str) {
    match role {
        Role::Chat => (CHAT_MODELS_KEY, CHAT_AUTO_SWITCH_KEY),
        Role::Background | Role::Assistant => (BACKGROUND_MODELS_KEY, BACKGROUND_AUTO_SWITCH_KEY),
    }
}

/// The local model the not-working card can offer for a role, and whether it really runs on this
/// computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LocalOffer {
    pub model: String,
    /// False when the Local AI server is another machine (a LAN or public address): the reply then
    /// leaves this computer, and the card must not say it stays here.
    pub on_this_computer: bool,
}

/// The offer for a role from the three settings it reads. PURE. A loopback server is this computer;
/// anything else is a server the person set up elsewhere, and says so.
pub(crate) fn local_offer_from(
    switch_on: bool,
    base: Option<&str>,
    model: Option<&str>,
) -> Option<LocalOffer> {
    let base = base?.trim();
    let model = model?.trim();
    (switch_on && !base.is_empty() && !model.is_empty()).then(|| LocalOffer {
        model: model.to_string(),
        on_this_computer: crate::openai_compat::host_is_loopback_literal(base),
    })
}

/// The model for a role when Local AI is on and a server and a model are chosen: what the
/// not-working card can offer as "this computer" (or, for a server on another machine, as that
/// server). Settings only (no keychain read).
pub(crate) fn local_offer_model(app: &AppHandle, role: Role) -> Option<LocalOffer> {
    let state = app.state::<AppState>();
    let conn = state.conn().ok()?;
    let on = crate::local_ai_switch::read(&conn).ok()?;
    let (model_key, _) = local_model_keys(role);
    let base = db::get_setting(&conn, LOCAL_BASE_URL_KEY).ok().flatten();
    let model = db::get_setting(&conn, model_key).ok().flatten();
    local_offer_from(on, base.as_deref(), model.as_deref())
}

/// The ONE-ENTRY plan for a reply the person chose to send to a specific model (a click on the
/// not-working card): a single attempt on exactly that entry, no walk, no fallback, for this turn
/// only. The entry comes from the webview, so NOTHING about it is trusted: a direct provider passes
/// the same entry gate the list's write gate uses (opted in, a readable key, not paused where the person
/// is, which is what refuses a free Gemini key in the UK) and the model must be a catalogue row (so
/// Mythos is never reachable); OpenRouter's model must be one the person already lists; the local
/// model must be the one chosen for the role with Local AI on. A mod never comes through here: this
/// is only called by the chat send, and no mod path can name it.
pub(crate) fn plan_for_entry(
    app: &AppHandle,
    role: Role,
    entry: &crate::offers::EntryRef,
) -> Result<RoutePlan> {
    use crate::offers::Target;
    match entry.target()? {
        Target::Local => {
            let chosen = local_offer_model(app, role).map(|l| l.model);
            if chosen.as_deref() != Some(entry.model.as_str()) {
                return Err(Error::Other("That model isn't set up any more.".into()));
            }
            local_arm(app, role)?
                .map(RoutePlan::LocalOnly)
                .ok_or_else(|| Error::Other("That model isn't set up any more.".into()))
        }
        Target::Cloud(CloudProvider::OpenRouter) => {
            let Some(key) = key_for(CloudProvider::OpenRouter, role)? else {
                return Err(Error::Other(missing_key_message(CloudProvider::OpenRouter)));
            };
            let listed = {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                role_openrouter_ids(&conn, role)?
            };
            if !listed.contains(&entry.model) {
                return Err(Error::Other(
                    "PM only sends a reply to an OpenRouter model you have saved.".into(),
                ));
            }
            Ok(RoutePlan::Cloud(CloudArm::new(
                CloudProvider::OpenRouter,
                key,
                vec![entry.model.clone()],
            )))
        }
        Target::Cloud(p) => {
            let d = crate::direct_providers::provider(p)
                .ok_or_else(|| Error::Other("PM doesn't know that provider.".into()))?;
            // The world is read first (keychain, then the store), then the pure rule decides.
            let world = crate::commands::direct_keys::read_entry_world(app, d)?;
            let Some(key) = key_for(p, role)? else {
                return Err(Error::Other(missing_key_message(p)));
            };
            let inputs = {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                crate::direct_providers::apply_seen(&conn)?;
                crate::direct_providers::arm_inputs(&conn, p, role)?
            };
            direct_entry_plan(d, role, &world, &entry.model, key, inputs)
        }
    }
}

/// The one-entry plan for a direct provider, from what the world says. PURE. The entry gate is asked
/// FIRST (opted in, a readable key, not paused where the person is), so a free Gemini key in the UK
/// is refused here exactly as the list's write gate refuses it; the model must then be a catalogue row for
/// that provider (so a made-up id and Mythos, which is not in the catalogue, are refused); the arm
/// carries that ONE model, the role's stored effort only if this model offers it, and the key's
/// tier only when it was stored beside this key.
pub(crate) fn direct_entry_plan(
    d: &crate::direct_providers::DirectProvider,
    role: Role,
    world: &crate::commands::direct_keys::EntryWorld,
    model_id: &str,
    key: Secret,
    inputs: crate::direct_providers::ArmInputs,
) -> Result<RoutePlan> {
    crate::commands::direct_keys::gate_entry(
        d,
        role,
        world.opted_in,
        world.key,
        world.blocked.as_ref(),
    )?;
    let model = crate::direct_models::models(d.provider)
        .iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| Error::Other(format!("PM doesn't list {model_id} for {}.", d.name)))?;
    let tier =
        crate::direct_providers::tier_for_key(inputs.tier, inputs.key_fp.as_deref(), key.expose());
    Ok(RoutePlan::Cloud(CloudArm {
        provider: d.provider,
        key,
        models: vec![model.id.clone()],
        // The role's stored level, only if THIS model offers it; else the model's own default.
        effort: inputs.effort.filter(|l| model.offers(l)),
        tier,
        role: Some(role),
    }))
}

/// Hydrate the local arm for a role: the shared base URL + the role's model + the optional bearer
/// token, or `None` when the endpoint isn't fully configured (no URL, or no model for the role).
fn local_arm(app: &AppHandle, role: Role) -> Result<Option<LocalArm>> {
    let state = app.state::<AppState>();
    let (base_url, model) = {
        let conn = state.conn()?;
        let base_url = db::get_setting(&conn, LOCAL_BASE_URL_KEY)?;
        let model = db::get_setting(&conn, local_model_keys(role).0)?;
        (base_url, model)
    };
    let (Some(base_url), Some(model)) = (base_url, model) else {
        return Ok(None);
    };
    if base_url.trim().is_empty() || model.trim().is_empty() {
        return Ok(None);
    }
    let token = secrets::get_local_llm_endpoint_token()?;
    Ok(Some(LocalArm {
        base_url,
        model,
        token,
        role,
        waited_for: false,
    }))
}

/// Whether a local endpoint is usable for a role from settings alone — a base URL and the role's own
/// model, both present and non-blank. This is the settings half of [`local_arm`] minus the keychain
/// token read, factored out as a pure `&Connection` predicate so a gate can ask it: the first-run
/// wizard (#295) asks for Chat, background work (Review's suggestions) for Background, and one
/// role's model says nothing about the other's. The routing preference is deliberately ignored:
/// leniency errs toward the honest `no_provider_message()` guard rather than re-showing a local-only
/// user the onboarding wizard.
///
/// Local AI switched off is never ready: switching off deletes the chat model anyway, and a store
/// that somehow still holds one while off has nothing that would answer with it.
pub(crate) fn local_configured(conn: &Connection, role: Role) -> Result<bool> {
    if !crate::local_ai_switch::read(conn)? {
        return Ok(false);
    }
    let base_url = db::get_setting(conn, LOCAL_BASE_URL_KEY)?;
    let model = db::get_setting(conn, local_model_keys(role).0)?;
    Ok(match (base_url, model) {
        (Some(b), Some(m)) => !b.trim().is_empty() && !m.trim().is_empty(),
        _ => false,
    })
}

// ---- one short question of PM's own -------------------------------------------------------------

/// The most a model on this computer may write in answer to [`ask_once`]: one line. Not for a cloud
/// model, whose thinking counts towards a bound.
const SHORT_ANSWER_TOKENS: u32 = 64;

/// One short question of PM's own about the message being answered (`web_decide`): ONE request, to the
/// model the reply would be asked first, within `deadline` (longer for a model on this computer that
/// still has to be loaded, `ask_local`). `None` when there is no answer, for whatever
/// reason.
///
/// Not [`complete`], which walks on to the next model and remembers what failed. A question PM asked for
/// itself must not rest the server, or pass over a row of the person's list, for the reply that
/// follows, so nothing here records how it went. Nor does it wait behind background work: it is part of
/// a chat turn. The daily limit is asked as for any cloud request.
pub(crate) async fn ask_once(
    plan: &Plan,
    rt: &crate::local_slot::LocalRuntime,
    messages: &[ChatMessage],
    deadline: Duration,
) -> Option<LlmOutcome> {
    // Each arm keeps its own time: one around the lot would cut a cold load short.
    let first = first_asked(plan, rt, messages).await?;
    first
        .ask(rt, messages, deadline, SHORT_ANSWER_TOKENS)
        .await
        .ok()
}

/// The model of a plan that is asked first as things stand.
pub(crate) enum FirstAsked<'a> {
    Local(&'a LocalArm),
    Cloud(&'a CloudArm),
}

/// Which model a request with these messages would go to first. `None` when there is none to ask now.
pub(crate) async fn first_asked<'a>(
    plan: &'a Plan,
    rt: &crate::local_slot::LocalRuntime,
    messages: &[ChatMessage],
) -> Option<FirstAsked<'a>> {
    let resting = !rt.available();
    match plan {
        Plan::Route(RoutePlan::Cloud(arm) | RoutePlan::CloudForPower { cloud: arm, .. }) => {
            Some(FirstAsked::Cloud(arm))
        }
        Plan::Route(RoutePlan::LocalThenCloud { cloud, .. }) if resting => {
            Some(FirstAsked::Cloud(cloud))
        }
        Plan::Route(RoutePlan::LocalOnly(_)) if resting => None,
        Plan::Route(RoutePlan::LocalOnly(local) | RoutePlan::LocalThenCloud { local, .. }) => {
            Some(FirstAsked::Local(local))
        }
        Plan::Ladder(ladder) => {
            let checks = Checks {
                health: crate::entry_health::global(),
                estimate: prompt_estimate(messages),
                windows: &[],
                paused: &paused_now,
                limit: &limit_now,
            };
            match &ladder.rungs[first_rung_reached(checks, &ladder.rungs, resting).await?] {
                Rung::Local(local) => Some(FirstAsked::Local(local)),
                Rung::Cloud(arm) => Some(FirstAsked::Cloud(arm)),
                Rung::Unusable { .. } => None,
            }
        }
    }
}

impl FirstAsked<'_> {
    pub(crate) fn model(&self) -> &str {
        match self {
            Self::Local(local) => &local.model,
            Self::Cloud(arm) => arm.models.first().map(String::as_str).unwrap_or_default(),
        }
    }

    /// Who reads what it is sent, as a sentence names them. `None` when that stays on this computer.
    pub(crate) fn sent_to(&self) -> Option<&'static str> {
        match self {
            Self::Cloud(arm) => Some(arm.provider.display_name()),
            Self::Local(local) => {
                let here = openai_compat::host_is_loopback_literal(&local.base_url);
                (!here || openai_compat::names_a_cloud_model(&local.model))
                    .then(|| crate::offers::local_place(here, Some(&local.model)))
            }
        }
    }

    /// Whether giving the request up costs nothing and frees a model for the next one: a company may charge
    /// for one it has begun, and its bill is only known at the end.
    pub(crate) fn can_be_given_up(&self) -> bool {
        matches!(self, Self::Local(_))
    }

    /// Why the daily limit holds a request back, before anybody is told who reads it.
    pub(crate) fn held_back(&self) -> Option<Error> {
        match self {
            Self::Local(_) => None,
            Self::Cloud(arm) => limit_now(arm.provider),
        }
    }

    /// ONE request, as [`ask_once`] says. A model on this computer writes `most` tokens at most.
    pub(crate) async fn ask(
        &self,
        rt: &crate::local_slot::LocalRuntime,
        messages: &[ChatMessage],
        deadline: Duration,
        most: u32,
    ) -> Result<LlmOutcome> {
        match self {
            Self::Local(local) => ask_local(rt, local, messages, deadline, most).await,
            Self::Cloud(arm) => ask_cloud(arm, messages, deadline).await,
        }
    }
}

/// A cloud arm with as little thinking as its model allows, as the small background jobs have where a
/// level says so (`anthropic_direct` switches Haiku's off only for that role). OpenRouter's arms have no
/// level.
fn for_a_small_question(arm: &CloudArm) -> CloudArm {
    let lowest = arm
        .provider
        .is_direct()
        .then(|| arm.models.first())
        .flatten()
        .and_then(|id| crate::direct_models::find(id))
        .and_then(|m| ["none", "minimal", "low"].into_iter().find(|l| m.offers(l)));
    CloudArm {
        provider: arm.provider,
        key: arm.key.clone(),
        models: arm.models.clone(),
        effort: lowest.map(str::to_string).or_else(|| arm.effort.clone()),
        tier: arm.tier,
        role: Some(Role::Background),
    }
}

fn out_of_time(_: tokio::time::error::Elapsed) -> Error {
    Error::Other("It took too long to answer.".into())
}

async fn ask_cloud(
    arm: &CloudArm,
    messages: &[ChatMessage],
    deadline: Duration,
) -> Result<LlmOutcome> {
    let arm = for_a_small_question(arm);
    let start = Instant::now();
    let call = cloud_complete_via(&arm, messages, false, None);
    let mut completion = tokio::time::timeout(deadline, call)
        .await
        .map_err(out_of_time)??;
    served_on(&mut completion, arm.models.first());
    Ok(LlmOutcome {
        completion,
        meta: CallMeta::cloud(start.elapsed(), arm.provider),
    })
}

/// The local arm of [`ask_once`]: the same gates as any call to this server, never thinking
/// (`openai_compat::complete_within`), and no health outcome either way.
///
/// A server that says the model is NOT loaded gets the time a reply's first words get on top of
/// `deadline`: a request dropped during the load makes Ollama give the load up, and the reply needs
/// that load anyway. A server that says it is loaded, or can't say, gets `deadline`.
async fn ask_local(
    rt: &crate::local_slot::LocalRuntime,
    local: &LocalArm,
    messages: &[ChatMessage],
    deadline: Duration,
    most: u32,
) -> Result<LlmOutcome> {
    let begun = Instant::now();
    local_ai_gate(rt)?;
    let refused = tokio::time::timeout(
        deadline,
        crate::local_ai::endpoint_refused_now(&local.base_url),
    );
    if refused.await.map_err(out_of_time)? {
        return Err(Error::Other(crate::local_ai::CALL_TIME_REFUSAL.into()));
    }
    let failed = |failure: &LocalFailure| local_failure_to_error(failure, &local.model);
    if let Some(failure) = prompt_fit_failure(rt, local, messages) {
        return Err(failed(&failure));
    }
    let token = local.token.as_ref().map(Secret::expose);
    let resident = openai_compat::model_is_resident(&local.base_url, &local.model, token).await;
    let allowed = if resident == Some(false) {
        deadline + tunables::TIME_TO_FIRST_TOKEN_TIMEOUT
    } else {
        deadline
    };
    let left = allowed.saturating_sub(begun.elapsed());
    let start = Instant::now();
    rt.mark_pm_loaded(&local.base_url, &local.model);
    let call = openai_compat::complete_within_bounded(
        &local.base_url,
        &local.model,
        token,
        messages,
        left,
        most,
    );
    let mut completion = tokio::select! {
        // The wait for the slot counts too.
        answered = tokio::time::timeout(left, rt.slot.run_foreground(call)) => {
            answered.map_err(out_of_time)?.map_err(|failure| failed(&failure))?
        }
        _ = rt.wait_local_ai_off() => return Err(local_ai_off()),
    };
    served_on(&mut completion, Some(&local.model));
    Ok(LlmOutcome {
        completion,
        meta: CallMeta::local(start.elapsed()),
    })
}

/// Whether this computer has a server and a model chosen for the role, with Local AI on. A short
/// guard of its own, so it is called with none held.
fn local_chat_ready(app: &AppHandle, role: Role) -> bool {
    local_offer_model(app, role).is_some()
}

/// Run a non-streaming completion through the resolved route, returning the completion plus how it
/// was served. Background consumers (summaries, titles, proposals) call this.
///
/// `shape` is the JSON the prompt asks for, or `None` where it asks for prose. Only the local arm is
/// handed it, and only a recent Ollama is sent it (`openai_compat::post_chat`): a cloud request is the
/// same with or without one. So the prompt still has to ask, and the parser still can't trust the reply.
pub async fn complete(
    app: &AppHandle,
    plan: &Plan,
    messages: &[ChatMessage],
    cache_prefix: bool,
    shape: Option<&ReplyShape>,
) -> Result<LlmOutcome> {
    match plan {
        Plan::Route(plan) => {
            complete_capped(app, plan, messages, cache_prefix, None, shape, &|| true).await
        }
        Plan::Ladder(ladder) => {
            // A list with a local row exists only because Local AI was on when it was resolved.
            if plan.needs_local_ai() {
                local_ai_gate(&app.state::<AppState>().local_ai)?;
            }
            complete_ladder(app, ladder, messages, cache_prefix, None, shape).await
        }
    }
}

/// [`complete`] with the answer's length bounded (`max_tokens`) on every leg the route can take,
/// the local arm and each cloud fallback alike, when `Some`. `None` is `complete` exactly (no
/// request body changes: the other callers' bodies are held byte for byte by tests in
/// `openrouter.rs` and `openai_compat.rs`); only a mod's `ai.complete` bounds an answer, because
/// the worst-case price PM books for it is a bound only if the answer is. `shape` goes to the local
/// arm and to nothing else. `still_allowed` is asked when a local arm is about to hand the job to
/// its cloud arm ([`Around::still_allowed`]).
pub async fn complete_capped(
    app: &AppHandle,
    plan: &RoutePlan,
    messages: &[ChatMessage],
    cache_prefix: bool,
    max_tokens: Option<u32>,
    shape: Option<&ReplyShape>,
    still_allowed: StillAllowed<'_>,
) -> Result<LlmOutcome> {
    if plan.needs_local_ai() {
        local_ai_gate(&app.state::<AppState>().local_ai)?;
    }
    match plan {
        RoutePlan::Cloud(arm) => {
            let start = Instant::now();
            let completion = cloud_complete_via(arm, messages, cache_prefix, max_tokens).await?;
            Ok(LlmOutcome {
                completion,
                meta: CallMeta::cloud(start.elapsed(), arm.provider),
            })
        }
        RoutePlan::LocalOnly(local) => {
            let tail = CloudTail::None;
            run_local_complete(app, local, messages, tail, max_tokens, shape, &|| true).await
        }
        RoutePlan::LocalThenCloud { local, cloud } => {
            let tail = CloudTail::One(cloud);
            run_local_complete(app, local, messages, tail, max_tokens, shape, still_allowed).await
        }
        // Straight to the cloud arm with the caller's own `cache_prefix`, NOT through `cloud_complete`,
        // which hard-codes `false`: the review and retag batches ask for the cached prefix and a
        // power route must not quietly cost them it.
        RoutePlan::CloudForPower {
            cloud,
            displaced_local_model,
        } => {
            let start = Instant::now();
            let completion = cloud_complete_via(cloud, messages, cache_prefix, max_tokens).await?;
            Ok(LlmOutcome {
                completion,
                meta: CallMeta::cloud_fallback(
                    start.elapsed(),
                    cloud.provider,
                    FallbackReason::PowerPolicy,
                    displaced_local_model.clone(),
                ),
            })
        }
    }
}

/// The local arm of [`complete`]: consume the single-inference slot (preemptible by chat), classify
/// the outcome for the circuit breaker, and — for `LocalThenCloud` — fall back to cloud on any hard
/// failure. Background consumption is atomic (nothing is shown mid-stream), so a cloud retry after a
/// failed local leg is always safe.
///
/// "Background waits and retries" (#297): rather than deferring a whole idle-gated scheduler cycle,
/// this retries IN-PROCESS — bounded by a TOTAL-ELAPSED budget, not an attempt count — for the two
/// transient cases only: a chat PREEMPTION (the GPU was briefly busy; not a fault) and a host that
/// ANSWERED "model loading" (alive, warming up). The two get different budgets: a warming model is
/// worth waiting out for the whole cold-load window ([`tunables::LOADING_RETRY_BUDGET`]), a busy GPU
/// is not ([`tunables::PREEMPTION_RETRY_BUDGET`] is short — defer to the idle scheduler, the right
/// backstop for "chat is using the GPU"). Every OTHER failure is a strike: NOT retried here (that
/// would be the hot loop against a reloading server the research warns against) — it falls back to
/// cloud, or surfaces. Past the budget the job returns to its scheduler for a next-tick retry with its
/// cursor unadvanced, so a user mid-conversation never traps it spinning.
///
/// A preemption goes to the cloud instead only if the person has turned that on (#787), and the
/// switch is read at that moment, never when the job started.
async fn run_local_complete(
    app: &AppHandle,
    local: &LocalArm,
    messages: &[ChatMessage],
    tail: CloudTail<'_>,
    max_tokens: Option<u32>,
    shape: Option<&ReplyShape>,
    still_allowed: StillAllowed<'_>,
) -> Result<LlmOutcome> {
    let state = app.state::<AppState>();
    let rt = &state.local_ai;
    let token = local.token.as_ref().map(Secret::expose);
    let around = Around {
        // No guard is held here, and the device's id (a file) is read before the store is locked.
        // A file or a store that can't be read (a vault locked mid-job) means no.
        cloud_when_pushed: &|| {
            crate::location::commands::this_device(app)
                .and_then(|device| {
                    let conn = state.conn()?;
                    crate::settings::background_cloud_when_pushed_aside(&conn, &device)
                })
                .unwrap_or(false)
        },
        changed: &|| ping_status(app),
        probe_window: &|| ensure_local_window_cached(app, local),
        still_allowed,
    };
    local_leg(
        &around,
        rt,
        local,
        messages,
        tail,
        || {
            openai_compat::complete(
                &local.base_url,
                &local.model,
                token,
                messages,
                max_tokens,
                shape,
            )
        },
        // Without the shape: no cloud request has one.
        |reason| {
            tail_complete(
                app,
                rt,
                tail,
                messages,
                reason,
                local.model.clone(),
                max_tokens,
            )
        },
    )
    .await
}

/// What the background's local leg asks of the running app, so the leg itself runs in a test with no
/// app behind it.
struct Around<'a> {
    /// Whether the person, on this computer, lets a job chat pushed aside use their cloud model, as
    /// stored now.
    cloud_when_pushed: &'a (dyn Fn() -> bool + Sync),
    /// The server's health may have changed.
    changed: &'a (dyn Fn() + Sync),
    /// The cached context window may be due another look.
    probe_window: &'a (dyn Fn() + Sync),
    /// Whether the job may still go to what follows the local model. Asked as it is handed over,
    /// since the local run may have taken minutes.
    still_allowed: StillAllowed<'a>,
}

/// [`Around::still_allowed`], as a caller hands it in. Only a mod's call ever says no.
type StillAllowed<'a> = &'a (dyn Fn() -> bool + Sync);

/// The error of a job a chat got in the way of, which stays with the local model. It is marked as one
/// no cloud model would have been handed, unless the person lets such a job go to theirs: asked even
/// with no cloud row behind, because a mod's key is left out of its plan until they say yes to it.
fn kept_local(around: &Around<'_>, message: String) -> Error {
    if (around.cloud_when_pushed)() {
        Error::Other(message)
    } else {
        Error::NoFallback(message)
    }
}

/// Run a call that isn't streamed when it may: at once, pushing background work aside, where somebody waits
/// for it, and behind chat otherwise.
async fn in_its_turn<F: std::future::Future>(
    slot: &crate::local_slot::LocalSlot,
    local: &LocalArm,
    attempt: F,
) -> SlotOutcome<F::Output> {
    if local.waited_for {
        return SlotOutcome::Ran(slot.run_foreground(attempt).await);
    }
    slot.run_background(crate::local_slot::Lane::Background, attempt)
        .await
}

/// [`run_local_complete`] with its wire in the caller's hands: `request` makes one call to the local
/// server, `to_cloud` hands the job to what follows in the list.
async fn local_leg<R, C>(
    around: &Around<'_>,
    rt: &crate::local_slot::LocalRuntime,
    local: &LocalArm,
    messages: &[ChatMessage],
    tail: CloudTail<'_>,
    request: impl Fn() -> R,
    to_cloud: impl Fn(FallbackReason) -> C,
) -> Result<LlmOutcome>
where
    R: std::future::Future<Output = openai_compat::LocalResult<Completion>>,
    C: std::future::Future<Output = Result<LlmOutcome>>,
{
    // The yes was given for background work, so it doesn't speak for an assistant with a list of its
    // own (one that follows Background is Background here).
    let may_push = || local.role != Role::Assistant && (around.cloud_when_pushed)();
    let around = &Around {
        cloud_when_pushed: &may_push,
        ..*around
    };
    // Every way out of this leg to another model goes through here.
    let hand_over = to_cloud;
    let to_cloud = |reason| {
        let next = (around.still_allowed)().then(|| hand_over(reason));
        async move {
            match next {
                Some(next) => next.await,
                None => Err(Error::Other(
                    "The cloud model may no longer be used.".into(),
                )),
            }
        }
    };
    // Cooldown gate: skip the local attempt entirely while the host rests after repeated failures.
    if !rt.background_available() {
        return if tail.exists() {
            to_cloud(FallbackReason::Cooldown).await
        } else {
            Err(Error::Other(cooldown_message(
                rt.background_cooldown_remaining(),
                &local.model,
            )))
        };
    }

    // Call-time posture gate: the stored base URL is as often a hostname as an IP, and its address
    // is only ever classified when it is SAVED. Asked ONCE here, deliberately OUTSIDE the retry
    // loop below — a warming host can iterate a dozen-plus times and must not re-resolve each pass.
    // A refusal is never recorded against the circuit breaker (see `endpoint_refused_now`).
    if crate::local_ai::endpoint_refused_now(&local.base_url).await {
        return if tail.exists() {
            to_cloud(FallbackReason::EndpointRefused).await
        } else {
            Err(Error::Other(crate::local_ai::CALL_TIME_REFUSAL.into()))
        };
    }

    // Fit gate. A background prompt is built from a batch size PM chose, so an overflow here is
    // PM's doing and PM is the one that can avoid it — but only once it knows the window, which is
    // why `run_local_complete` is also where the batchers get their ceiling from.
    if let Some(failure) = prompt_fit_failure(rt, local, messages) {
        rt.record_background_failure(&failure.kind);
        // A refused call never reaches the wire, so nothing downstream would ever re-check the
        // evidence this refusal stands on — re-probe it here (no-op unless it has aged out). This
        // is what lets "raise the context length and restart the server" actually work without
        // also restarting PM.
        (around.probe_window)();
        // Cloud windows are orders of magnitude larger, so the prompt that did not fit locally all
        // but certainly fits there.
        return if tail.exists() {
            to_cloud(FallbackReason::HardFailure(failure.kind)).await
        } else {
            Err(local_failure_to_error(&failure, &local.model))
        };
    }

    // tokio's clock, so a test can run the budgets out without waiting for them.
    let loop_start = tokio::time::Instant::now();
    let mut loading_recheck: u32 = 0;
    // Chat has taken the model from this job at least once.
    let mut pushed = false;
    loop {
        // Switching Local AI off stops background work (D7: "stop ai"). Asked here, before the
        // marker below, so a retry after the switch went off never reaches the wire and never
        // claims a load it didn't cause; then raced against the call itself.
        local_ai_gate(rt)?;
        let start = Instant::now();
        // Mark BEFORE the wire, not on success: a cold load that then times out has still left the
        // model resident, and a marker written only on success would leave PM unable to free the
        // memory its own failed call reserved.
        rt.mark_pm_loaded(&local.base_url, &local.model);
        let attempt = request();
        // The switch going off mid-call drops the slot future, which aborts the request exactly as
        // a chat preemption does; the load it may have caused stays marked, like a preempted one,
        // for the switch's release pass to hand back.
        let ran = tokio::select! {
            ran = in_its_turn(&rt.slot, local, attempt) => ran,
            _ = rt.wait_local_ai_off() => {
                return Err(local_ai_off());
            }
        };
        match ran {
            SlotOutcome::Ran(Ok(completion)) => {
                // A reply nothing can use is not a clean success. `Ok` clears the strike streak,
                // the cooldown AND the ejection count, so a server that truncates every reply (an
                // over-tight `num_predict`, a model that will not stop) — or returns a BLANK one
                // every time (a broken chat template is a real Ollama failure mode) — looked
                // perfectly healthy no matter how many times it had been ejected. The gate is the
                // primitive's own definition (`usable_text`), not just `truncated`, so both kinds
                // of useless 200 score `Alive`: it answered. That clears the streak, so this can
                // never cause a cooldown on its own, and it leaves the escalation record of a host
                // that keeps not delivering.
                rt.record_background(if completion.usable_text().is_none() {
                    CallOutcome::Alive
                } else {
                    CallOutcome::Ok
                });
                // It answered, so it is on the card — whatever the last `/api/ps` said. Written
                // BEFORE the ping, because the ping is what makes the sidebar re-read: without
                // this the footer could report "not loaded" seconds after the model replied, and
                // stay wrong until the next debounced probe half a minute later.
                rt.cache_resident(&local.base_url, &local.model, true);
                (around.changed)();
                (around.probe_window)();
                return Ok(LlmOutcome {
                    completion,
                    meta: CallMeta::local(start.elapsed()),
                });
            }
            SlotOutcome::Preempted => {
                // A chat turn took the single GPU slot — not the host's fault (never a strike). Wait a
                // short jittered beat and retry: the retry mostly BLOCKS on the slot's lane until chat
                // yields (it does not hit the server), so it is cheap. Bounded by a short total-elapsed
                // budget — a persistently-busy GPU hands back to the idle scheduler rather than spinning.
                rt.record(CallOutcome::Neutral);
                pushed = true;
                let busy = if openai_compat::names_a_cloud_model(&local.model) {
                    "your model in Ollama's cloud was busy with a chat request; it will retry shortly"
                } else {
                    "the local model was busy with a chat request; it will retry shortly"
                };
                // Asked here, at the moment of the fallback: turning it off stops a job already
                // waiting, and turning it on lets one go.
                if tail.can_take_a_pushed_job() && (around.cloud_when_pushed)() {
                    return match tail {
                        // A row further down the list: the walk it belongs to moves on.
                        CloudTail::Walk { .. } => Err(Error::Other(busy.into())),
                        _ => to_cloud(FallbackReason::PushedAside).await,
                    };
                }
                if loop_start.elapsed() < tunables::PREEMPTION_RETRY_BUDGET {
                    tokio::time::sleep(preemption_retry_delay()).await;
                    continue;
                }
                tail.stop_the_walk();
                return Err(kept_local(around, busy.into()));
            }
            SlotOutcome::Ran(Err(failure)) => {
                // Running out of time, or still loading, after chat has had the model may well be
                // chat's doing, so such a job stays off the cloud unless the person has said
                // otherwise.
                let held = pushed
                    && matches!(
                        failure.kind,
                        LocalFailKind::Timeout | LocalFailKind::ModelLoading
                    )
                    && !(tail.can_take_a_pushed_job() && (around.cloud_when_pushed)());
                // A held timeout is not counted either: enough of them would rest the model for
                // background work, and a rest sends the next job to the cloud without asking.
                if !(held && failure.kind == LocalFailKind::Timeout) {
                    rt.record_background_failure(&failure.kind);
                }
                (around.changed)();
                // A host that ANSWERED "model loading" is alive and warming up — recheck with a capped
                // full-jitter backoff across the whole cold-load window, so the model completes locally
                // (honouring a local-then-cloud user's local preference, sparing needless cloud spend)
                // instead of being abandoned after a few seconds. Every other failure is a strike and is
                // NOT retried here — no hot loop against a reloading server.
                if matches!(failure.kind, LocalFailKind::ModelLoading)
                    && loop_start.elapsed() < tunables::LOADING_RETRY_BUDGET
                {
                    loading_recheck += 1;
                    tokio::time::sleep(loading_retry_backoff(loading_recheck)).await;
                    continue;
                }
                // Reported as what it is: the server did not deliver.
                if held {
                    tail.stop_the_walk();
                    let said = local_failure_to_error(&failure, &local.model);
                    return Err(kept_local(around, said.to_string()));
                }
                return if tail.exists() {
                    to_cloud(FallbackReason::HardFailure(failure.kind)).await
                } else {
                    Err(local_failure_to_error(&failure, &local.model))
                };
            }
        }
    }
}

/// A cloud completion tagged as a FALLBACK (records the reason + the local model it displaced).
///
/// Every fallback from a local arm comes through here, so this is where the Local AI switch is
/// asked once more: a local call that failed because the switch went off under it (its model
/// handed back, its server forgotten) must surface, never be quietly retried on a paid model.
async fn cloud_complete(
    rt: &crate::local_slot::LocalRuntime,
    cloud: &CloudArm,
    messages: &[ChatMessage],
    reason: FallbackReason,
    displaced: String,
    max_tokens: Option<u32>,
) -> Result<LlmOutcome> {
    local_ai_gate(rt)?;
    let start = Instant::now();
    let completion = cloud_complete_via(cloud, messages, false, max_tokens).await?;
    Ok(LlmOutcome {
        completion,
        meta: CallMeta::cloud_fallback(start.elapsed(), cloud.provider, reason, displaced),
    })
}

/// The one place a cloud completion picks its provider: every cloud leg of [`complete_capped`] comes
/// through here, so a provider cannot be reached by some legs and not others, and the bound
/// (`max_tokens`) is handed to the provider's call or to nothing. Each provider's call announces its
/// own paid request on the call's wire mark (`wire_mark::send`); a provider without one yet must not
/// be added here until it does.
///
/// The person's daily limit is asked FIRST (see [`crate::daily_limit`]): a provider paused by it is
/// refused here, before a body is built, so a request that never left costs nothing and a mod's
/// booking is given back. A paused request is not moved to another company's key by this function or
/// anything above it.
async fn cloud_complete_via(
    arm: &CloudArm,
    messages: &[ChatMessage],
    cache_prefix: bool,
    max_tokens: Option<u32>,
) -> Result<Completion> {
    attempt(arm, async {
        crate::daily_limit::gate(arm.provider)?;
        match arm.provider {
            CloudProvider::OpenRouter => {
                openrouter::complete(
                    arm.key.expose(),
                    &arm.models,
                    messages,
                    cache_prefix,
                    max_tokens,
                )
                .await
            }
            CloudProvider::OpenAi => {
                crate::openai_direct::complete(arm, messages, cache_prefix, max_tokens).await
            }
            CloudProvider::Gemini => {
                crate::gemini_direct::complete(arm, messages, cache_prefix, max_tokens).await
            }
            CloudProvider::Anthropic => {
                crate::anthropic_direct::complete(arm, messages, cache_prefix, max_tokens).await
            }
            CloudProvider::ElevenLabs => Err(answers_no_chat(arm.provider)),
        }
    })
    .await
}

/// For a company that only turns speech into words. Nothing can put one in a [`CloudArm`]: no setting and no
/// list reads as it ([`CloudProvider::from_setting`]).
fn answers_no_chat(provider: CloudProvider) -> Error {
    Error::refused_before_send(
        provider,
        crate::error::FailureClass::Other,
        format!("{} doesn't answer chats.", provider.display_name()),
    )
}

/// Run ONE cloud attempt under its own wire mark and say, on a failure, what it proved. This is the
/// only place `Billing::NeverLeft` is decided from the wire: the mark here is fresh for the attempt
/// (and still counts on a mod's outer mark, [`crate::wire_mark::WireMark::nested`]), so "did this
/// attempt send anything?" is about this attempt alone. `Rejected` comes from the HTTP-error sites in
/// the adapters, and everything else stays `MaybeBilled`.
///
/// A plain function: as an `async fn` it would hold the request twice (`future_size_tests`).
fn attempt<'a, T: 'a>(
    arm: &'a CloudArm,
    call: impl std::future::Future<Output = Result<T>> + 'a,
) -> impl std::future::Future<Output = Result<T>> + 'a {
    // With auto-switch on there are several models and the error doesn't say which one failed: naming
    // the first would put the wrong model in the headline, so none is named.
    let model = match arm.models.as_slice() {
        [only] => Some(only.as_str()),
        _ => None,
    };
    attempt_on(arm.provider, model, call)
}

/// [`attempt`] for what is no request to a model of a list. Asks no daily limit.
pub(crate) async fn attempt_on<T>(
    provider: CloudProvider,
    model: Option<&str>,
    call: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    let mark = crate::wire_mark::WireMark::nested();
    let out = mark.scope(call).await;
    out.map_err(|e| stamp_attempt(e, provider, model, mark.may_have_reached_the_wire()))
}

/// ONE request that turns speech into words (`speech/cloud.rs`). There are no messages and no list of
/// models in it, so it is no arm: the person chose the company for their voice, and it goes to no other. It
/// asks the same daily limit first, and a failure says what it proved in the same way.
pub(crate) async fn speech_call<T>(
    provider: CloudProvider,
    model: &str,
    call: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    attempt_on(provider, Some(model), async {
        crate::daily_limit::gate(provider)?;
        call.await
    })
    .await
}

/// What a failed cloud attempt is, given whether anything of it may have reached the provider. PURE.
/// A typed failure keeps its class and any proof it already carries (`NeverLeft` from PM's own
/// refusal, `Rejected` from a response status), and still at the safe default it becomes `NeverLeft`
/// only when the mark says nothing left. A transport or plain error is wrapped so every cloud
/// failure is typed: after a send it is `MaybeBilled` (a body cut off while it was being read reads
/// "stopped partway"; a transport failure before any body is `Other`), before one it is `NeverLeft`.
/// Only transport and plain errors are wrapped; a locked vault or a database error is not a
/// provider's failure and passes through untouched. The sentence is the error's own, unchanged.
pub(crate) fn stamp_attempt(
    e: Error,
    provider: CloudProvider,
    model: Option<&str>,
    reached_the_wire: bool,
) -> Error {
    use crate::error::{Billing, FailureClass};
    let mut f = match e {
        Error::Provider(f) => *f,
        Error::Http(_) | Error::Other(_) => {
            // "Stopped partway" is said only for a failure while the response body was being read: a
            // timeout or a reset before the first byte came back began no reply at all, and the
            // card would be lying. That one stays `Other` (and `MaybeBilled`, so the card says PM
            // can't tell whether it was charged).
            let class = match &e {
                Error::Http(h) if reached_the_wire && (h.is_body() || h.is_decode()) => {
                    FailureClass::StoppedPartway
                }
                _ => FailureClass::Other,
            };
            crate::error::ProviderFailure {
                class,
                billing: Billing::MaybeBilled,
                provider,
                model: None,
                message: e.to_string(),
            }
        }
        other => return other,
    };
    if f.billing == Billing::MaybeBilled && !reached_the_wire {
        f.billing = Billing::NeverLeft;
    }
    if f.model.is_none() {
        f.model = model.map(str::to_string);
    }
    Error::Provider(Box::new(f))
}

/// Stream a chat completion through the resolved route, forwarding each answer delta to `on_delta`,
/// and return the completion plus how it was served. The interactive chat path.
///
/// `show_thinking` is the chat Thinking button, read by the frontend at send time. Only a local arm
/// reads it: there it also forwards the model's thinking and the [`ThinkingNote`]s about it. The
/// cloud arms ignore it and forward answers only. Background work goes through [`complete`], which
/// has no such argument, so it can never think.
pub async fn stream_chat<F>(
    app: &AppHandle,
    plan: &Plan,
    messages: &[ChatMessage],
    cache_through: Option<usize>,
    show_thinking: bool,
    on_delta: F,
) -> Result<LlmOutcome>
where
    F: FnMut(ChatDelta<'_>),
{
    match plan {
        Plan::Route(plan) => {
            stream_route(app, plan, messages, cache_through, show_thinking, on_delta).await
        }
        Plan::Ladder(ladder) => {
            if plan.needs_local_ai() {
                local_ai_gate(&app.state::<AppState>().local_ai)?;
            }
            stream_ladder(
                app,
                ladder,
                messages,
                cache_through,
                show_thinking,
                on_delta,
            )
            .await
        }
    }
}

/// [`stream_chat`] for one of the four old shapes.
async fn stream_route<F>(
    app: &AppHandle,
    plan: &RoutePlan,
    messages: &[ChatMessage],
    cache_through: Option<usize>,
    show_thinking: bool,
    mut on_delta: F,
) -> Result<LlmOutcome>
where
    F: FnMut(ChatDelta<'_>),
{
    if plan.needs_local_ai() {
        local_ai_gate(&app.state::<AppState>().local_ai)?;
    }
    match plan {
        RoutePlan::Cloud(arm) => {
            let start = Instant::now();
            let completion =
                cloud_stream_via(arm, messages, cache_through, answers_only(&mut on_delta)).await?;
            Ok(LlmOutcome {
                completion,
                meta: CallMeta::cloud(start.elapsed(), arm.provider),
            })
        }
        RoutePlan::LocalOnly(local) => {
            run_local_stream(
                app,
                local,
                messages,
                cache_through,
                CloudTail::None,
                show_thinking,
                on_delta,
            )
            .await
        }
        RoutePlan::LocalThenCloud { local, cloud } => {
            run_local_stream(
                app,
                local,
                messages,
                cache_through,
                CloudTail::One(cloud),
                show_thinking,
                on_delta,
            )
            .await
        }
        RoutePlan::CloudForPower {
            cloud,
            displaced_local_model,
        } => {
            let start = Instant::now();
            let completion =
                cloud_stream_via(cloud, messages, cache_through, answers_only(&mut on_delta))
                    .await?;
            Ok(LlmOutcome {
                completion,
                meta: CallMeta::cloud_fallback(
                    start.elapsed(),
                    cloud.provider,
                    FallbackReason::PowerPolicy,
                    displaced_local_model.clone(),
                ),
            })
        }
    }
}

/// The local arm of [`stream_chat`]: chat is FOREGROUND, so it preempts any in-flight background
/// local call and is never itself preempted. Falls back to cloud only before the first ANSWER token.
/// Thinking is not an answer, and if it was shown a `FellBack` note drops it first. Once an answer
/// has streamed, a mid-stream failure is surfaced as an error, never silently reissued.
async fn run_local_stream<F>(
    app: &AppHandle,
    local: &LocalArm,
    messages: &[ChatMessage],
    cache_through: Option<usize>,
    tail: CloudTail<'_>,
    show_thinking: bool,
    mut on_delta: F,
) -> Result<LlmOutcome>
where
    F: FnMut(ChatDelta<'_>),
{
    let state = app.state::<AppState>();
    let rt = &state.local_ai;

    if !rt.available() {
        return if tail.exists() {
            tail_stream(
                app,
                rt,
                tail,
                messages,
                cache_through,
                on_delta,
                FallbackReason::Cooldown,
                local.model.clone(),
            )
            .await
        } else {
            Err(Error::Other(cooldown_message(
                rt.health().cooldown_remaining(Instant::now()),
                &local.model,
            )))
        };
    }

    // The same call-time posture gate as `run_local_complete`, before a single chat token can leave
    // the machine. Nothing has been streamed yet, so falling back to cloud here is always clean.
    if crate::local_ai::endpoint_refused_now(&local.base_url).await {
        return if tail.exists() {
            tail_stream(
                app,
                rt,
                tail,
                messages,
                cache_through,
                on_delta,
                FallbackReason::EndpointRefused,
                local.model.clone(),
            )
            .await
        } else {
            Err(Error::Other(crate::local_ai::CALL_TIME_REFUSAL.into()))
        };
    }

    // The same fit gate as the background path, and for a sharper reason: chat's system message
    // carries the persona AND the grounding instruction whose SECURITY paragraph is what stops
    // retrieved document text being read as instructions. A front cut removes that paragraph and
    // leaves the untrusted Sources block behind it, which is the one shape this repo does not
    // tolerate (`AGENTS.md`: ingested content is DATA, never instructions). Nothing has streamed
    // yet, so the fallback is clean; local-only surfaces it. The refusal message itself must name
    // Compress: the estimate here is pessimistic on purpose, so a refusal can fire well before the
    // context meter's measured 80% alert would have surfaced the Compress affordance — and once
    // refusals start, the measured numerator stops growing, so that alert may never come.
    if let Some(mut failure) = prompt_fit_failure(rt, local, messages) {
        rt.record(CallOutcome::for_failure(&failure.kind));
        // The evidence just mattered — make sure it is still true (no-op unless it has aged out).
        ensure_local_window_cached(app, local);
        failure
            .detail
            .push_str(" — or use Compress to shrink this conversation");
        return if tail.exists() {
            tail_stream(
                app,
                rt,
                tail,
                messages,
                cache_through,
                on_delta,
                FallbackReason::HardFailure(failure.kind),
                local.model.clone(),
            )
            .await
        } else {
            Err(local_failure_to_error(&failure, &local.model))
        };
    }

    let token = local.token.as_ref().map(Secret::expose);

    // Asked to think, but this prompt leaves no room for it in the window the server proved. On a
    // Switchable Ollama the turn goes with thinking off and the UI says so (once the local model
    // answers: `LocalLeg::forward`): an overflow mid-thought would context-shift the system prompt
    // (and its SECURITY paragraph) away, or end in a reply with no answer. Elsewhere PM can't
    // switch thinking off, so the turn goes as it is (residual).
    let mut leg = LocalLeg::default();
    if show_thinking {
        let (window, proven) = sizing_window(rt, local);
        let est =
            context_budget::est_messages_tokens_upper(messages.iter().map(|m| m.content.as_str()));
        leg.owes_no_room = no_room_to_think(est, proven.then_some(window))
            && openai_compat::takes_thinking_off(&local.base_url, &local.model, token).await;
    }
    let want_thinking = show_thinking && !leg.owes_no_room;

    let start = Instant::now();
    let local_result = {
        let leg = &mut leg;
        let on_delta = &mut on_delta;
        // Same rule as the background arm: marked before the request, so a load PM caused but never
        // got an answer from is still PM's to release.
        rt.mark_pm_loaded(&local.base_url, &local.model);
        let attempt = openai_compat::stream_chat(
            &local.base_url,
            &local.model,
            token,
            messages,
            want_thinking,
            |delta| leg.forward(delta, on_delta),
        );
        // Switching Local AI off stops a chat reply too (D7: "stop ai"), whether it is still
        // waiting for the slot or already streaming. The turn ends with the switch's message and
        // is not kept, as with any reply that fails mid-stream; never a cloud retry, because the
        // switch said no more local work, not "try the cloud instead".
        tokio::select! {
            out = rt.slot.run_foreground(attempt) => out,
            _ = rt.wait_local_ai_off() => {
                return Err(Error::Other(crate::local_ai_switch::LOCAL_AI_OFF_MESSAGE.into()));
            }
        }
    };
    match local_result {
        Ok(completion) => {
            // Same rule as the background arm: answered is not the same as delivered — a
            // truncated OR blank reply keeps the host's escalation record.
            rt.record(if completion.usable_text().is_none() {
                CallOutcome::Alive
            } else {
                CallOutcome::Ok
            });
            // Same rule as the background arm: a reply is proof of residency, and the ping below
            // is what makes the sidebar re-read.
            rt.cache_resident(&local.base_url, &local.model, true);
            ping_status(app);
            ensure_local_window_cached(app, local);
            Ok(LlmOutcome {
                completion,
                meta: CallMeta::local(start.elapsed()),
            })
        }
        Err(failure) => {
            rt.record(CallOutcome::for_failure(&failure.kind));
            ping_status(app);
            match after_local_failure(leg.answered, leg.shown_thinking, tail.exists()) {
                // No answer shown yet — a fallback to cloud is safe, once any shown thinking is gone.
                AfterLocalFailure::FallBack { drop_thinking } => {
                    // Asked before the note too: a fallback the switch refuses must not first tell
                    // the chat it is falling back.
                    local_ai_gate(rt)?;
                    if drop_thinking {
                        on_delta(ChatDelta::Note(ThinkingNote::FellBack));
                    }
                    tail_stream(
                        app,
                        rt,
                        tail,
                        messages,
                        cache_through,
                        on_delta,
                        FallbackReason::HardFailure(failure.kind),
                        local.model.clone(),
                    )
                    .await
                }
                // Local-only, or the local leg already streamed an answer: surface the failure.
                AfterLocalFailure::Surface => Err(local_failure_to_error(&failure, &local.model)),
            }
        }
    }
}

/// A cloud stream tagged as a FALLBACK (records the reason + the local model it displaced). Answers
/// only: the cloud arm shows no thinking. Asks the Local AI switch first, as [`cloud_complete`]
/// does and for its reason.
async fn cloud_stream<F>(
    rt: &crate::local_slot::LocalRuntime,
    cloud: &CloudArm,
    messages: &[ChatMessage],
    cache_through: Option<usize>,
    mut on_delta: F,
    reason: FallbackReason,
    displaced: String,
) -> Result<LlmOutcome>
where
    F: FnMut(ChatDelta<'_>),
{
    local_ai_gate(rt)?;
    let start = Instant::now();
    let completion =
        cloud_stream_via(cloud, messages, cache_through, answers_only(&mut on_delta)).await?;
    Ok(LlmOutcome {
        completion,
        meta: CallMeta::cloud_fallback(start.elapsed(), cloud.provider, reason, displaced),
    })
}

/// The streaming twin of [`cloud_complete_via`]: every cloud leg of [`stream_chat`] picks its
/// provider here. The chat stream names no bound on the answer, so nothing here does either. It asks
/// the person's daily limit first, exactly as [`cloud_complete_via`] does.
async fn cloud_stream_via<F>(
    arm: &CloudArm,
    messages: &[ChatMessage],
    cache_through: Option<usize>,
    on_token: F,
) -> Result<Completion>
where
    F: FnMut(&str),
{
    attempt(arm, async {
        crate::daily_limit::gate(arm.provider)?;
        match arm.provider {
            CloudProvider::OpenRouter => {
                openrouter::stream_chat(
                    arm.key.expose(),
                    &arm.models,
                    messages,
                    cache_through,
                    on_token,
                )
                .await
            }
            CloudProvider::OpenAi => {
                crate::openai_direct::stream_chat(arm, messages, cache_through, on_token).await
            }
            CloudProvider::Gemini => {
                crate::gemini_direct::stream_chat(arm, messages, cache_through, on_token).await
            }
            CloudProvider::Anthropic => {
                crate::anthropic_direct::stream_chat(arm, messages, cache_through, on_token).await
            }
            CloudProvider::ElevenLabs => Err(answers_no_chat(arm.provider)),
        }
    })
    .await
}

// ---- THE LADDER: running a person's list ----------------------------------------------------------
//
// THREAT MODEL. These guards catch MISTAKES by PM and real provider replies; they are not a lock
// against a hostile local user and do not defend against a vendor lying about usage. What must never
// happen here: a request billed twice (a walk after a failure that may have billed), a reply sent to
// a row the person did not put in their list, a daily limit turning into a switch of meter, and
// Local AI off becoming a cloud bill. The loop that decides is [`ladder::walk`]; this section only
// supplies what it asks (the skips, the limit, the one request) and tags the answer.

/// What a Local head falls back to when it cannot answer: nothing, one cloud arm (today's
/// local-then-cloud), or the rest of the person's list.
#[derive(Clone, Copy)]
pub(crate) enum CloudTail<'a> {
    None,
    One(&'a CloudArm),
    /// The rest of the list, and whether the Local head that fell is a server on ANOTHER machine
    /// (so the notes name it "your Local AI server", not "this computer").
    Ladder(&'a [Rung], bool),
    /// A Local row further down the list. The walk it is a rung of holds the rows `after` it, so this
    /// call hands to none of them itself; `stay` is raised when chat pushed the job aside and it is to
    /// wait for the local model, which stops that walk.
    Walk {
        after: &'a [Rung],
        stay: &'a AtomicBool,
    },
}

impl CloudTail<'_> {
    /// Whether there is anything to fall back TO. Rows PM could not even build do not count: a
    /// local failure then surfaces as itself, as it does for a local-only role.
    fn exists(self) -> bool {
        match self {
            CloudTail::None | CloudTail::Walk { .. } => false,
            CloudTail::One(_) => true,
            CloudTail::Ladder(rungs, _) => rungs.iter().any(|r| matches!(r, Rung::Cloud(_))),
        }
    }

    /// A job chat pushed aside is waiting for the local model: the walk it is a row of, when there
    /// is one, goes no further.
    fn stop_the_walk(self) {
        if let CloudTail::Walk { stay, .. } = self {
            stay.store(true, Ordering::SeqCst);
        }
    }

    /// Whether a cloud row could take a job chat has pushed aside, right now: there is one that
    /// isn't paused where the person is, and their daily limit hasn't stopped it. A job with nowhere
    /// to go keeps waiting for the local model, which costs nothing.
    fn can_take_a_pushed_job(self) -> bool {
        let arm = match self {
            CloudTail::None => None,
            CloudTail::One(arm) => Some(arm).filter(|a| !paused_now(a)),
            CloudTail::Ladder(rungs, _) | CloudTail::Walk { after: rungs, .. } => {
                rungs.iter().find_map(|r| match r {
                    Rung::Cloud(a) if !paused_now(a) => Some(a),
                    _ => None,
                })
            }
        };
        arm.is_some_and(|a| limit_now(a.provider).is_none())
    }
}

/// Whether a Local row's server is another machine, by the same loopback test the 4c card makes
/// ([`local_offer_from`]), so the strip, the log and the chip say the same thing about it.
fn local_is_elsewhere(local: &LocalArm) -> bool {
    !crate::openai_compat::host_is_loopback_literal(&local.base_url)
}

/// What a failed cloud call is to the walk. PURE: `answered` is "an answer token already reached the
/// UI", and then NOTHING follows whatever the adapter proved (R3). The only place that rule is
/// applied to a cloud rung, so a test (and a scan of both streaming attempts) can pin it.
fn rung_failure(e: Error, answered: bool, retry_after: Option<Duration>) -> RungFailure {
    let f = RungFailure::of(e).with_retry_after(retry_after);
    if answered {
        f.after_an_answer()
    } else {
        f
    }
}

/// ONE cloud call as a walk's rung: it runs under a mark of its own (so a rate limit's
/// `Retry-After`, seen deep inside the adapter, reaches the failure) and a failure becomes a
/// [`RungFailure`] through [`rung_failure`]. `answered` is read AFTER the call, when it failed.
async fn rung_call<T>(
    call: impl std::future::Future<Output = Result<T>>,
    answered: impl FnOnce() -> bool,
) -> std::result::Result<T, RungFailure> {
    let holder = crate::wire_mark::WireMark::nested();
    let out = holder.scope(call).await;
    out.map_err(|e| rung_failure(e, answered(), holder.retry_after()))
}

/// A rung's failure with what the walk reads from it. Billing and class come from the typed error a
/// cloud attempt ends in; a local rung's are decided in [`RungFailure::local`].
pub(crate) struct RungFailure {
    error: Error,
    billing: crate::error::Billing,
    class: crate::error::FailureClass,
    /// How long a rate-limited reply asked to wait, for the entry-health memory. `None` for every
    /// other failure and for a reply that named no wait.
    retry_after: Option<Duration>,
}

impl RungFailure {
    fn of(error: Error) -> Self {
        use crate::ladder::Failed;
        let (billing, class) = (error.billing(), error.class());
        Self {
            error,
            billing,
            class,
            retry_after: None,
        }
    }

    /// An answer token already reached the UI, so whatever the adapter proved, nothing follows.
    fn after_an_answer(mut self) -> Self {
        self.billing = crate::error::Billing::MaybeBilled;
        self
    }

    /// A local row's failure. It costs nothing, so it walks on, UNLESS an answer token reached the UI
    /// or Local AI went off under it: then it STOPS (the switch said no more local work, never "try
    /// the cloud instead"). `MaybeBilled` is how the walk is told to stop.
    fn local(error: Error, answered: bool, local_ai_on: bool) -> Self {
        let walks = !answered && local_ai_on;
        Self {
            error,
            billing: if walks {
                crate::error::Billing::NeverLeft
            } else {
                crate::error::Billing::MaybeBilled
            },
            class: crate::error::FailureClass::Other,
            retry_after: None,
        }
    }

    /// A row the plan marked unusable reached an attempt, which the walk's skip check prevents.
    fn never_tried() -> Self {
        Self {
            error: Error::Other("PM tried a row of your list it had already passed over.".into()),
            billing: crate::error::Billing::MaybeBilled,
            class: crate::error::FailureClass::Other,
            retry_after: None,
        }
    }

    /// The wait the failed reply asked for.
    fn with_retry_after(mut self, wait: Option<Duration>) -> Self {
        self.retry_after = wait;
        self
    }

    fn walks(&self) -> bool {
        self.billing != crate::error::Billing::MaybeBilled
    }
}

impl crate::ladder::Failed for RungFailure {
    fn billing(&self) -> crate::error::Billing {
        self.billing
    }
    fn class(&self) -> crate::error::FailureClass {
        self.class
    }
}

/// How a walk began when a Local head already failed: why the reply moved and which local model it
/// left, and what to say about that row.
#[derive(Default)]
struct Start {
    seed: Vec<crate::error::Attempt>,
    lead: Option<(FallbackReason, String)>,
}

impl Start {
    fn after_local(reason: FallbackReason, displaced: String, local_elsewhere: bool) -> Self {
        Self {
            seed: vec![crate::error::Attempt {
                entry: crate::error::AttemptEntry {
                    provider: None,
                    model: Some(displaced.clone()),
                    local_elsewhere,
                },
                // The local strip's own words for why the local model did not answer, not a
                // company's class line ("it failed").
                outcome: crate::error::AttemptOutcome::LocalFailed(reason.local_why()),
            }],
            lead: Some((reason, displaced)),
        }
    }
}

/// What a walk asks of the world, so a test can answer without a network or a store.
struct Checks<'a> {
    health: &'a crate::entry_health::Health,
    /// The prompt's size (an upper estimate), for the window check.
    estimate: i64,
    /// Each rung's window in tokens, by rung; `None` is "not known", which never skips.
    windows: &'a [Option<i64>],
    /// Whether a region pause refuses this arm (a free Gemini key where only paid ones are used).
    paused: &'a (dyn Fn(&CloudArm) -> bool + Sync),
    /// The person's daily limit: the typed refusal when this provider is paused by it.
    limit: &'a (dyn Fn(CloudProvider) -> Option<Error> + Sync),
}

/// A prompt over a window by more than a tenth is not sent: the estimate is pessimistic on purpose,
/// and a request that can only fail should not be paid for (6.10).
fn too_long(estimate: i64, window: Option<i64>) -> bool {
    window.is_some_and(|w| w > 0 && estimate * 10 > w * 11)
}

/// The window of a cloud row. A direct model's is the catalogue's `max_input`; an OpenRouter run's
/// is the largest of its models, and only when EVERY model's is known (OpenRouter falls through the
/// run itself, so one unknown model may take it).
fn arm_window(arm: &CloudArm, openrouter: &dyn Fn(&str) -> Option<i64>) -> Option<i64> {
    if arm.provider.is_direct() {
        return arm
            .models
            .first()
            .and_then(|m| crate::direct_models::find(m))
            .map(|m| i64::from(m.max_input));
    }
    let known: Option<Vec<i64>> = arm.models.iter().map(|m| openrouter(m)).collect();
    known?.into_iter().max()
}

/// Each rung's window, read once for the request under one short guard (none is held by a caller,
/// and nothing awaits here). A store that will not open means no window is known, so nothing skips.
fn rung_windows(app: &AppHandle, rungs: &[Rung]) -> Vec<Option<i64>> {
    let state = app.state::<AppState>();
    let guard = state.conn().ok();
    let conn: Option<&Connection> = guard.as_deref();
    let openrouter = |model: &str| -> Option<i64> {
        conn?
            .query_row(
                "SELECT context_length FROM model_pricing WHERE model = ?1 \
                 ORDER BY fetched_at DESC LIMIT 1",
                [model],
                |r| r.get::<_, Option<i64>>(0),
            )
            .ok()
            .flatten()
            .filter(|w| *w > 0)
    };
    rungs
        .iter()
        .map(|r| match r {
            Rung::Cloud(arm) => arm_window(arm, &openrouter),
            _ => None,
        })
        .collect()
}

fn prompt_estimate(messages: &[ChatMessage]) -> i64 {
    context_budget::est_messages_tokens_upper(messages.iter().map(|m| m.content.as_str()))
}

/// What remembered failures say to skip, by rung. A row that is not skipped for another reason is
/// "usable"; when every usable row is remembered as down the memory is ignored (a stale mark can
/// never wedge a role). A Local row that can answer counts as a usable row that is never down, so
/// the memory then applies to the cloud rows, which is the point of having a free row to fall to.
fn remembered(
    health: &crate::entry_health::Health,
    rungs: &[Rung],
    apart: &[Option<crate::error::SkipReason>],
    limit: &(dyn Fn(CloudProvider) -> Option<Error> + Sync),
) -> Vec<Option<crate::entry_health::Down>> {
    let mut out = vec![None; rungs.len()];
    let rows: Vec<(usize, CloudProvider, &str)> = rungs
        .iter()
        .enumerate()
        .filter_map(|(i, r)| match r {
            Rung::Cloud(arm) if apart[i].is_none() && limit(arm.provider).is_none() => Some((
                i,
                arm.provider,
                arm.models.first().map(String::as_str).unwrap_or_default(),
            )),
            _ => None,
        })
        .collect();
    if rungs.iter().any(|r| matches!(r, Rung::Local(_))) {
        for (i, p, m) in &rows {
            out[*i] = health.is_down(*p, m);
        }
    } else {
        let asked: Vec<(CloudProvider, &str)> = rows.iter().map(|(_, p, m)| (*p, *m)).collect();
        for ((i, _, _), down) in rows.iter().zip(health.unless_all_down(&asked)) {
            out[*i] = down;
        }
    }
    out
}

/// The reason an answered request is tagged with when nothing led the walk: the first row that did
/// not answer, said as a skip or a failure.
fn first_note(attempts: &[crate::error::Attempt]) -> Option<FallbackReason> {
    use crate::error::AttemptOutcome;
    attempts.iter().find_map(|a| match a.outcome {
        AttemptOutcome::Skipped(r) => Some(FallbackReason::ListSkip(r)),
        AttemptOutcome::Failed(c) => Some(FallbackReason::ListWalk(c)),
        // Only a Local head's seed, which leads the walk itself and is never a list's own note.
        AttemptOutcome::LocalFailed(_) | AttemptOutcome::Answered => None,
    })
}

/// Walk a person's rungs for ONE request. `attempt(index, rung)` makes the single request for a rung
/// (the real ones are [`attempt_complete`] and [`attempt_stream`]); everything else is policy:
/// - a row is passed over, and said, when it is unusable, paused where the person is, too long for
///   its window or remembered as down ([`Checks`]);
/// - the daily limit is asked before a paid row, and is a brake ([`ladder::walk`], R3b);
/// - after a request that failed WITHOUT billing, a class the memory keeps is remembered, and a
///   success forgets any mark on its row;
/// - the answer is tagged with how it came about, and a list that ran out is one [`Error::Exhausted`].
async fn walk_ladder<'r, A, Fut>(
    checks: Checks<'_>,
    rungs: &'r [Rung],
    start: Start,
    mut attempt: A,
) -> (Result<LlmOutcome>, Vec<crate::error::Attempt>)
where
    A: FnMut(usize, &'r Rung) -> Fut,
    Fut: std::future::Future<Output = std::result::Result<LlmOutcome, RungFailure>>,
{
    use crate::error::SkipReason;
    use crate::ladder::End;
    let Checks {
        health,
        estimate,
        windows,
        paused,
        limit,
    } = checks;
    let apart: Vec<Option<SkipReason>> = rungs
        .iter()
        .enumerate()
        .map(|(i, r)| match r {
            Rung::Unusable { why, .. } => Some(*why),
            Rung::Local(_) => None,
            Rung::Cloud(arm) => {
                if paused(arm) {
                    Some(SkipReason::Paused)
                } else if too_long(estimate, windows.get(i).copied().flatten()) {
                    Some(SkipReason::TooLong)
                } else {
                    None
                }
            }
        })
        .collect();
    let downs = remembered(health, rungs, &apart, limit);
    let items: Vec<(usize, &'r Rung)> = rungs.iter().enumerate().collect();
    let walked = crate::ladder::walk(
        &items,
        |it| it.1.kind(),
        |it| it.1.label(),
        |it| apart[it.0].or_else(|| downs[it.0].as_ref().map(|d| SkipReason::Down(d.class))),
        |it| match it.1 {
            Rung::Cloud(arm) => limit(arm.provider).map(RungFailure::of),
            _ => None,
        },
        |it| {
            let (i, rung) = *it;
            // On the heap. A Local row's request holds a walk of the rows after it (`tail_stream`,
            // `tail_complete`), and the block below holds the request twice (captured, then
            // awaited), so an unboxed request put a doubled walk inside a doubled walk: the chat and
            // mod-call futures grew past what a debug build's thread stack holds
            // (`future_size_tests`).
            let fut = Box::pin(attempt(i, rung));
            async move {
                let result = fut.await;
                if let Rung::Cloud(arm) = rung {
                    let model = arm.models.first().map(String::as_str).unwrap_or_default();
                    match &result {
                        Ok(_) => health.succeeded(arm.provider, model),
                        // Only a failure that proved it billed nothing is remembered: a class the
                        // memory does not keep is ignored by `mark` itself.
                        Err(f) if f.walks() => {
                            health.mark(arm.provider, model, f.class, f.retry_after)
                        }
                        Err(_) => {}
                    }
                }
                result
            }
        },
    )
    .await;

    let seed_len = start.seed.len();
    let mut attempts = start.seed;
    attempts.extend(walked.attempts);
    // The chat stream tells the person every row's part; the tag below is only the first note.
    let notes = attempts.clone();
    let out = match walked.end {
        End::Answered { value, .. } => {
            let mut out = value;
            if let Some((reason, displaced)) = start.lead {
                // A Local head that failed is why the reply moved. If a LATER row also failed or
                // was passed over before the answer, the reply is tagged by that row's own note
                // (so the chat tells every row, and the Usage line counts this reply: a quiet bad
                // middle row must not hide behind the local reason). The displaced model is kept.
                out.meta.fallback = Some(first_note(&attempts[seed_len..]).unwrap_or(reason));
                out.meta.displaced_local_model = Some(displaced);
            } else if let Some(reason) = first_note(&attempts) {
                out.meta.fallback = Some(reason);
            }
            Ok(out)
        }
        End::Stopped(f) => Err(f.error),
        End::Exhausted(last) => {
            let last = last
                .map(|f| f.error)
                .unwrap_or_else(|| Error::Other(crate::error::exhausted_sentence(&attempts)));
            Err(Error::Exhausted {
                attempts,
                last: Box::new(last),
            })
        }
    };
    (out, notes)
}

/// The model that answered, for a completion whose server did not say: the row's own, never the
/// plan's first.
fn served_on(completion: &mut Completion, model: Option<&String>) {
    if completion.model.is_none() {
        completion.model = model.cloned();
    }
}

/// ONE cloud request on a rung, non-streaming. It goes through [`cloud_complete_via`], which asks the
/// daily limit first and runs under its own wire mark. A Local row is not attempted here: the walk a
/// Local head falls into never holds one (a list has at most one), and keeping Local out of this
/// function is what stops the local executor and the walk from calling each other forever.
async fn attempt_complete_cloud(
    rung: &Rung,
    messages: &[ChatMessage],
    cache_prefix: bool,
    max_tokens: Option<u32>,
) -> std::result::Result<LlmOutcome, RungFailure> {
    match rung {
        Rung::Cloud(arm) => {
            let start = Instant::now();
            let mut completion = rung_call(
                cloud_complete_via(arm, messages, cache_prefix, max_tokens),
                || false,
            )
            .await?;
            served_on(&mut completion, arm.models.first());
            Ok(LlmOutcome {
                completion,
                meta: CallMeta::cloud(start.elapsed(), arm.provider),
            })
        }
        Rung::Local(_) | Rung::Unusable { .. } => Err(RungFailure::never_tried()),
    }
}

/// ONE request on a rung of a list walked from its first row: a cloud row as above, a Local row
/// once on its own (all its gates and retries intact, no cloud behind it). `after` is the rows below
/// it, which decide what a job chat pushed aside does. `max_tokens` reaches every rung, `shape` the
/// Local one.
async fn attempt_complete(
    app: &AppHandle,
    rung: &Rung,
    after: &[Rung],
    messages: &[ChatMessage],
    cache_prefix: bool,
    max_tokens: Option<u32>,
    shape: Option<&ReplyShape>,
) -> std::result::Result<LlmOutcome, RungFailure> {
    match rung {
        Rung::Local(local) => {
            let state = app.state::<AppState>();
            let stay = AtomicBool::new(false);
            let tail = CloudTail::Walk { after, stay: &stay };
            let ran =
                run_local_complete(app, local, messages, tail, max_tokens, shape, &|| true).await;
            ran.map_err(|e| local_row_failure(e, &stay, state.local_ai.local_ai_on()))
        }
        other => attempt_complete_cloud(other, messages, cache_prefix, max_tokens).await,
    }
}

/// What a Local row below the head's failure is to the walk. A job chat pushed aside that is to
/// wait (`stay`) stops the list, as Local AI going off does.
fn local_row_failure(error: Error, stay: &AtomicBool, local_ai_on: bool) -> RungFailure {
    RungFailure::local(error, false, local_ai_on && !stay.load(Ordering::SeqCst))
}

/// Tell the Settings page the rows' health may have changed, after a walk that failed or that a
/// later row answered (the only walks that can have marked a row). A plain first-row answer says
/// nothing: a Review run of 200 documents would otherwise emit 200 events for nothing.
fn announce_walk(app: &AppHandle, out: &Result<LlmOutcome>) {
    let changed = match out {
        Err(_) => true,
        Ok(o) => o.meta.fallback.is_some(),
    };
    if changed {
        route_changed(app);
    }
}

/// The event the Settings page re-reads the lists' status on: a list was edited, or a row's health
/// changed.
pub(crate) fn route_changed(app: &AppHandle) {
    let _ = app.emit("route://changed", ());
}

/// Whether a provider's key is there, for the status of a list row. Keychain only, no DB, so it
/// may be asked with or without the guard.
pub(crate) fn provider_key_state(provider: CloudProvider, role: Role) -> KeyPresence {
    match key_for(provider, role) {
        Ok(Some(_)) => KeyPresence::Present,
        Ok(None) => KeyPresence::Absent,
        Err(_) => KeyPresence::Unreadable,
    }
}

fn limit_now(p: CloudProvider) -> Option<Error> {
    crate::daily_limit::gate(p).err()
}

fn paused_now(arm: &CloudArm) -> bool {
    crate::direct_providers::arm_paused(arm)
}

/// Whether PM would refuse this plan itself, with no model asked: every row is paused by the person's
/// daily limit, resting after failures (the local one), or passed over for a reason known before the
/// prompt is. Asked before a web search, which is paid for whatever becomes of the reply. Takes the guard
/// (the limit's read), so it is called with none held.
pub(crate) async fn no_model_would_be_asked(
    plan: &Plan,
    rt: &crate::local_slot::LocalRuntime,
) -> bool {
    let resting = !rt.available();
    let refused = |arm: &CloudArm| paused_now(arm) || limit_now(arm.provider).is_some();
    match plan {
        Plan::Route(RoutePlan::Cloud(arm) | RoutePlan::CloudForPower { cloud: arm, .. }) => {
            refused(arm)
        }
        Plan::Route(RoutePlan::LocalOnly(_)) => resting,
        Plan::Route(RoutePlan::LocalThenCloud { cloud, .. }) => resting && refused(cloud),
        Plan::Ladder(ladder) => {
            let checks = Checks {
                health: crate::entry_health::global(),
                // The prompt isn't there yet, so no row is too small for it.
                estimate: 0,
                windows: &[],
                paused: &paused_now,
                limit: &limit_now,
            };
            no_rung_is_reached(checks, &ladder.rungs, resting).await
        }
    }
}

/// The walk itself says it, so there is one set of rules: it is run with an attempt that sends nothing
/// and stops it, and whether it got that far is the answer. A local row that is `resting` fails at once
/// and the walk goes on, as in the send.
async fn no_rung_is_reached(checks: Checks<'_>, rungs: &[Rung], resting: bool) -> bool {
    first_rung_reached(checks, rungs, resting).await.is_none()
}

/// The row a send would ask first, found as [`no_rung_is_reached`] says.
async fn first_rung_reached(checks: Checks<'_>, rungs: &[Rung], resting: bool) -> Option<usize> {
    let mut reached = None;
    let _ = walk_ladder(checks, rungs, Start::default(), |i, rung| {
        std::future::ready(Err(if resting && matches!(rung, Rung::Local(_)) {
            RungFailure::local(Error::Other(String::new()), false, true)
        } else {
            reached = Some(i);
            RungFailure::never_tried()
        }))
    })
    .await;
    reached
}

/// The real walk, non-streaming, over whichever attempt the caller supplies.
async fn walk_complete<'r, A, Fut>(
    app: &AppHandle,
    rungs: &'r [Rung],
    messages: &[ChatMessage],
    start: Start,
    attempt: A,
) -> Result<LlmOutcome>
where
    A: FnMut(usize, &'r Rung) -> Fut,
    Fut: std::future::Future<Output = std::result::Result<LlmOutcome, RungFailure>>,
{
    let windows = rung_windows(app, rungs);
    // A non-streaming call has no one watching to tell; the tag on the answer is all it keeps.
    let (out, _) = walk_ladder(
        Checks {
            health: crate::entry_health::global(),
            estimate: prompt_estimate(messages),
            windows: &windows,
            paused: &paused_now,
            limit: &limit_now,
        },
        rungs,
        start,
        attempt,
    )
    .await;
    announce_walk(app, &out);
    out
}

/// A Local head's fallback to the rest of its list (or to its one cloud arm), non-streaming.
async fn tail_complete(
    app: &AppHandle,
    rt: &crate::local_slot::LocalRuntime,
    tail: CloudTail<'_>,
    messages: &[ChatMessage],
    reason: FallbackReason,
    displaced: String,
    max_tokens: Option<u32>,
) -> Result<LlmOutcome> {
    match tail {
        CloudTail::One(cloud) => {
            cloud_complete(rt, cloud, messages, reason, displaced, max_tokens).await
        }
        CloudTail::Ladder(rungs, elsewhere) => {
            // Every fallback from a local arm asks the switch once more (see `cloud_complete`).
            local_ai_gate(rt)?;
            // The rows after a Local head hold no Local row, so the walk here is cloud only.
            walk_complete(
                app,
                rungs,
                messages,
                Start::after_local(reason, displaced, elsewhere),
                |_, rung| attempt_complete_cloud(rung, messages, false, max_tokens),
            )
            .await
        }
        CloudTail::None | CloudTail::Walk { .. } => {
            Err(Error::Other("There is nothing to fall back to.".into()))
        }
    }
}

/// [`complete`] for a person's list. A Local head keeps every gate and retry of the local arm and
/// falls to the rest of the list where it fell to one cloud arm; any other list is walked from its
/// first rung, and a Local row that is not the head is tried once, on its own, when the rows before
/// it walked or were passed over. `max_tokens` reaches every rung, `shape` a Local one only.
pub(crate) async fn complete_ladder(
    app: &AppHandle,
    ladder: &Ladder,
    messages: &[ChatMessage],
    cache_prefix: bool,
    max_tokens: Option<u32>,
    shape: Option<&ReplyShape>,
) -> Result<LlmOutcome> {
    if let Some(Rung::Local(local)) = ladder.rungs.first() {
        return run_local_complete(
            app,
            local,
            messages,
            CloudTail::Ladder(&ladder.rungs[1..], local_is_elsewhere(local)),
            max_tokens,
            shape,
            &|| true,
        )
        .await;
    }
    walk_complete(app, &ladder.rungs, messages, Start::default(), |i, rung| {
        let after = &ladder.rungs[i + 1..];
        attempt_complete(app, rung, after, messages, cache_prefix, max_tokens, shape)
    })
    .await
}

/// Where a stream's deltas go, shared by every rung of one request. The lock is held only while one
/// delta is handed over, never across an await, so the future stays `Send`. It also remembers
/// whether an ANSWER reached the UI: after that no row may be tried (R3).
struct Sink<F> {
    forward: std::sync::Mutex<F>,
    answered: std::sync::atomic::AtomicBool,
}

impl<F: FnMut(ChatDelta<'_>)> Sink<F> {
    fn new(forward: F) -> Self {
        Self {
            forward: std::sync::Mutex::new(forward),
            answered: std::sync::atomic::AtomicBool::new(false),
        }
    }

    fn send(&self, delta: ChatDelta<'_>) {
        if matches!(delta, ChatDelta::Answer(_)) {
            self.answered
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }
        let mut f = self.forward.lock().unwrap_or_else(|p| p.into_inner());
        (*f)(delta);
    }

    /// A cloud token. An empty delta is not a token (the rule the local arm has).
    fn answer(&self, t: &str) {
        if !t.is_empty() {
            self.send(ChatDelta::Answer(t));
        }
    }

    fn answered(&self) -> bool {
        self.answered.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// What became of each row of the list, once a later row has answered. Not an answer token, so
    /// it never counts as one.
    fn walked(&self, attempts: &[crate::error::Attempt]) {
        self.send(ChatDelta::Walked(attempts));
    }
}

/// ONE cloud request on a rung, streaming. A walk happens only BEFORE the stream started: a failure
/// after an answer token reached the UI stops, whatever the adapter proved (R3). Local rows are
/// attempted by [`attempt_stream`], not here, for the reason [`attempt_complete_cloud`] gives.
async fn attempt_stream_cloud<F>(
    rung: &Rung,
    messages: &[ChatMessage],
    cache_through: Option<usize>,
    sink: &Sink<F>,
) -> std::result::Result<LlmOutcome, RungFailure>
where
    F: FnMut(ChatDelta<'_>),
{
    match rung {
        Rung::Cloud(arm) => {
            let start = Instant::now();
            let mut completion = rung_call(
                cloud_stream_via(arm, messages, cache_through, |t: &str| sink.answer(t)),
                || sink.answered(),
            )
            .await?;
            served_on(&mut completion, arm.models.first());
            Ok(LlmOutcome {
                completion,
                meta: CallMeta::cloud(start.elapsed(), arm.provider),
            })
        }
        Rung::Local(_) | Rung::Unusable { .. } => Err(RungFailure::never_tried()),
    }
}

/// ONE request on a rung of a list walked from its first row. A Local row that failed after showing
/// thinking and before any answer drops that thinking when a cloud row follows.
async fn attempt_stream<F>(
    app: &AppHandle,
    rung: &Rung,
    messages: &[ChatMessage],
    cache_through: Option<usize>,
    show_thinking: bool,
    sink: &Sink<F>,
    cloud_follows: bool,
) -> std::result::Result<LlmOutcome, RungFailure>
where
    F: FnMut(ChatDelta<'_>),
{
    match rung {
        Rung::Local(local) => {
            let state = app.state::<AppState>();
            let thought = std::sync::atomic::AtomicBool::new(false);
            let ran = run_local_stream(
                app,
                local,
                messages,
                cache_through,
                CloudTail::None,
                show_thinking,
                |d: ChatDelta<'_>| {
                    if matches!(d, ChatDelta::Thinking(_)) {
                        thought.store(true, std::sync::atomic::Ordering::SeqCst);
                    }
                    sink.send(d)
                },
            )
            .await;
            ran.map_err(|e| {
                let f = RungFailure::local(e, sink.answered(), state.local_ai.local_ai_on());
                if f.walks() && cloud_follows && thought.load(std::sync::atomic::Ordering::SeqCst) {
                    sink.send(ChatDelta::Note(ThinkingNote::FellBack));
                }
                f
            })
        }
        other => attempt_stream_cloud(other, messages, cache_through, sink).await,
    }
}

/// The real walk, streaming, over whichever attempt the caller supplies. `tell` is handed every
/// row's part when a LATER row of the list answered (never for a plain first-row answer, never for a
/// failure: the failure's own card says what became of each row), so the chat can say who answered
/// and why not the rows above it.
async fn walk_stream<'r, A, Fut>(
    app: &AppHandle,
    rungs: &'r [Rung],
    messages: &[ChatMessage],
    start: Start,
    attempt: A,
    tell: impl FnOnce(&[crate::error::Attempt]),
) -> Result<LlmOutcome>
where
    A: FnMut(usize, &'r Rung) -> Fut,
    Fut: std::future::Future<Output = std::result::Result<LlmOutcome, RungFailure>>,
{
    let windows = rung_windows(app, rungs);
    let (out, notes) = walk_ladder(
        Checks {
            health: crate::entry_health::global(),
            estimate: prompt_estimate(messages),
            windows: &windows,
            paused: &paused_now,
            limit: &limit_now,
        },
        rungs,
        start,
        attempt,
    )
    .await;
    announce_walk(app, &out);
    match &out {
        // An answer tagged by a list's note is said row by row. A Local head that fell straight to
        // the list's FIRST cloud row keeps the plain local strip (its reason leads); one whose tail
        // also failed or passed over a row is tagged by that row's note, so it is told here too.
        Ok(o) => {
            if matches!(
                o.meta.fallback,
                Some(FallbackReason::ListWalk(_) | FallbackReason::ListSkip(_))
            ) {
                tell(&notes);
            }
        }
        // A walk that STOPPED after asking other rows says so, so the card can tell the truth about
        // what was asked before it ("Nothing was sent anywhere else" is false after a walk) and
        // never offer those rows again. A list that ran out carries its own attempts.
        Err(Error::Exhausted { .. }) => {}
        Err(_) if notes.len() > 1 => tell(&notes),
        Err(_) => {}
    }
    out
}

/// A Local head's fallback to the rest of its list (or to its one cloud arm), streaming.
#[allow(clippy::too_many_arguments)]
async fn tail_stream<F>(
    app: &AppHandle,
    rt: &crate::local_slot::LocalRuntime,
    tail: CloudTail<'_>,
    messages: &[ChatMessage],
    cache_through: Option<usize>,
    on_delta: F,
    reason: FallbackReason,
    displaced: String,
) -> Result<LlmOutcome>
where
    F: FnMut(ChatDelta<'_>),
{
    match tail {
        CloudTail::One(cloud) => {
            cloud_stream(
                rt,
                cloud,
                messages,
                cache_through,
                on_delta,
                reason,
                displaced,
            )
            .await
        }
        CloudTail::Ladder(rungs, elsewhere) => {
            local_ai_gate(rt)?;
            let sink = Sink::new(on_delta);
            let sink = &sink;
            // The rows after a Local head hold no Local row, so the walk here is cloud only.
            walk_stream(
                app,
                rungs,
                messages,
                Start::after_local(reason, displaced, elsewhere),
                |_, rung| attempt_stream_cloud(rung, messages, cache_through, sink),
                |notes| sink.walked(notes),
            )
            .await
        }
        CloudTail::None | CloudTail::Walk { .. } => {
            Err(Error::Other("There is nothing to fall back to.".into()))
        }
    }
}

/// [`stream_chat`] for a person's list. Same shape as [`complete_ladder`]; a walk happens only
/// before a token has reached the UI.
pub(crate) async fn stream_ladder<F>(
    app: &AppHandle,
    ladder: &Ladder,
    messages: &[ChatMessage],
    cache_through: Option<usize>,
    show_thinking: bool,
    on_delta: F,
) -> Result<LlmOutcome>
where
    F: FnMut(ChatDelta<'_>),
{
    if let Some(Rung::Local(local)) = ladder.rungs.first() {
        return run_local_stream(
            app,
            local,
            messages,
            cache_through,
            CloudTail::Ladder(&ladder.rungs[1..], local_is_elsewhere(local)),
            show_thinking,
            on_delta,
        )
        .await;
    }
    let sink = Sink::new(on_delta);
    let sink = &sink;
    let rungs = &ladder.rungs;
    walk_stream(
        app,
        rungs,
        messages,
        Start::default(),
        |i, rung| {
            let cloud_follows = rungs[i + 1..].iter().any(|r| matches!(r, Rung::Cloud(_)));
            attempt_stream(
                app,
                rung,
                messages,
                cache_through,
                show_thinking,
                sink,
                cloud_follows,
            )
        },
        |notes| sink.walked(notes),
    )
    .await
}

/// The message shown when NO provider is configured — provider-aware (a deliberate copy change from
/// the old "No OpenRouter API key set", #297 PR3, changelog-noted). Neutral between the cloud and
/// local paths so the keyless-onboarding direction (#295 PR7) reads right.
pub fn no_provider_message() -> String {
    "No AI provider is set up yet. Add an OpenRouter key, your own OpenAI, Anthropic or Google Gemini key, or set up a local model in Settings > AI."
        .to_string()
}

/// The message for a role [`resolve`] found nothing for. A role routed to a local model while Local
/// AI is off has a provider set up, just switched off, so it is told what to do about that (D7:
/// "tell them to pick a model") instead of being told none exists. So is a local role the switch
/// emptied, once it is back on: the server is there, the model isn't. Pure, so the rule is tested.
pub(crate) fn no_provider_message_with(prefs: &RoutingPrefs, role: Role) -> String {
    if resolve_provider(role, prefs, &RuntimeContext::default()) == ProviderChoice::LocalAiOff {
        crate::local_ai_switch::LOCAL_AI_OFF_MESSAGE.to_string()
    } else if prefs.emptied(role) && prefs.for_role(role) != ProviderPref::Cloud {
        crate::local_ai_switch::PICK_A_MODEL_MESSAGE.to_string()
    } else {
        no_provider_message()
    }
}

/// Whether a role with nothing to answer says why row by row: the person's own list, or one nobody
/// edited whose direct provider's default model has retired, where "no provider is set up" would be
/// untrue of a saved key.
fn explains_by_row(route: &crate::route::RoleRoute) -> bool {
    !route.derived || route.entries.iter().any(crate::route::is_retired)
}

/// [`no_provider_message_with`] for the open store. Takes the DB guard for one read and lets it go,
/// so a caller must not be holding it (the mutex is not reentrant). A store that cannot be read
/// gets the general message.
pub fn no_provider_message_for(app: &AppHandle, asked: Role) -> String {
    let (role, prefs, provider, route, on) = {
        let state = app.state::<AppState>();
        let read = state.conn().map(|conn| {
            let role = crate::route::serving_role(&conn, asked).unwrap_or(asked);
            let route = crate::route::entries_for(&conn, role).ok();
            // Which direct providers are turned on, read with the list under the one guard.
            let on: Vec<CloudProvider> = crate::direct_providers::PROVIDERS
                .iter()
                .filter(|d| crate::direct_providers::opted_in(&conn, d.provider).unwrap_or(false))
                .map(|d| d.provider)
                .collect();
            (
                role,
                routing_prefs(&conn).ok(),
                role_cloud_provider(&conn, role).ok(),
                route,
                on,
            )
        });
        read.unwrap_or((asked, None, None, None, Vec::new()))
    };
    let Some(prefs) = prefs else {
        return no_provider_message();
    };
    // A list the person wrote says which of ITS rows can't answer and why, in one line. A list nobody
    // has edited keeps the sentences below, unless it shows a retired model ([`explains_by_row`]).
    if let Some(route) = route.filter(explains_by_row) {
        let local_off_with_row = route
            .entries
            .iter()
            .any(|e| matches!(e, crate::route::Entry::Local))
            && !prefs.local_ai_on;
        let rows: Vec<list_plan::RowStatus> = route
            .entries
            .iter()
            .map(|e| match e {
                crate::route::Entry::Local => list_plan::RowStatus {
                    entry: crate::error::AttemptEntry {
                        provider: None,
                        model: None,
                        local_elsewhere: false,
                    },
                    unusable: (prefs.emptied(role) || !local_chat_ready(app, role))
                        .then_some(crate::error::SkipReason::NoLocalModel),
                },
                crate::route::Entry::Cloud {
                    provider, model, ..
                } => list_plan::RowStatus {
                    entry: crate::error::AttemptEntry {
                        provider: Some(*provider),
                        model: Some(model.clone()),
                        local_elsewhere: false,
                    },
                    unusable: cloud_row_unusable(
                        crate::route::is_retired(e),
                        provider.is_direct() && !on.contains(provider),
                        || {
                            key_for(*provider, role)
                                .map(|k| k.is_some())
                                .map_err(|_| ())
                        },
                    ),
                },
            })
            .collect();
        return list_plan::explain(&rows, local_off_with_row);
    }
    // A role on your own key whose key isn't here: the state a restore onto a new machine leaves
    // (settings travel in a backup, keychain secrets don't). Say what is missing, not "no provider".
    if let Some(provider) = provider.filter(|p| p.is_direct()) {
        if prefs.for_role(role) == ProviderPref::Cloud
            && matches!(key_for(provider, role), Ok(None))
        {
            return missing_key_message(provider);
        }
    }
    no_provider_message_with(&prefs, role)
}

/// Why a cloud row of a person's list cannot answer, in the order a person would fix it: a model
/// that is no longer offered first (nothing to switch on or key), then a provider that is not turned
/// on, then its key. `key` is asked only when nothing earlier decided, so a retired row never reads
/// the keychain. `Err` is a key PM could not read. Pure, so the sentence a role stops with is
/// tested without a keychain.
pub(crate) fn cloud_row_unusable(
    retired: bool,
    provider_not_on: bool,
    key: impl FnOnce() -> std::result::Result<bool, ()>,
) -> Option<crate::error::SkipReason> {
    use crate::error::SkipReason;
    if retired {
        Some(SkipReason::Retired)
    } else if provider_not_on {
        Some(SkipReason::NotOnForYou)
    } else {
        match key() {
            Ok(true) => None,
            Ok(false) => Some(SkipReason::NoKey),
            Err(()) => Some(SkipReason::KeyUnreadable),
        }
    }
}

/// What a role on a direct provider says when that provider's key isn't on this device.
pub(crate) fn missing_key_message(provider: CloudProvider) -> String {
    format!(
        "Your {name} key is missing on this device. Add it in Settings > AI & Models, or move this role back to OpenRouter.",
        name = provider.display_name()
    )
}

/// The window PM should SIZE a prompt against, and whether that number is proven.
///
/// The cache [`ensure_local_window_cached`] fills is empty until a call has already succeeded — both
/// proven rungs of the ladder (`/slots`, `/api/ps`) only answer while a model is RESIDENT, so there
/// is nothing to ask before the first call. That left the first background call of every process
/// unguarded, which is the worst one to leave unguarded: on a fresh store it is the 400-title
/// vocabulary call.
///
/// So an unknown window is treated as [`openai_compat::DEFAULT_CONTEXT`] — the same honest floor the
/// ladder itself falls to — and flagged as unproven. Never probes; safe on the hot path.
///
/// An UNPROVEN cached number is clamped to that same floor rather than trusted upward. The unproven
/// rung is `ModelsMeta` — llama-server's `n_ctx_train`, LM Studio's `max_context_length` — the
/// model's TRAINED capacity, a property of the weights and not of this load. Sizing batches to it
/// repeats the exact mistake that killed the Catalog rung (#792/#795): llama-server at its default
/// `--ctx-size 4096` reports a 32768 `n_ctx_train`, and one cached probe would have every later
/// batch built eight times too large, silently head-cut on a `--context-shift` server. A trained
/// capacity BELOW the floor is kept — the load cannot exceed the weights, so smaller is evidence.
fn sizing_window(rt: &crate::local_slot::LocalRuntime, local: &LocalArm) -> (i64, bool) {
    let floor = i64::from(openai_compat::DEFAULT_CONTEXT);
    match rt.cached_window(&local.base_url, &local.model) {
        Some(w) if w.source.is_proven() => (i64::from(w.tokens), true),
        Some(w) => (i64::from(w.tokens).min(floor), false),
        None => (floor, false),
    }
}

/// The prompt-token ceiling a BATCHER should size to. Always a number for a local route — sizing
/// against the conservative floor costs one under-filled batch on a big server and then corrects
/// itself, where sizing against nothing costs a silently decapitated prompt.
fn local_prompt_ceiling(rt: &crate::local_slot::LocalRuntime, local: &LocalArm) -> Option<i64> {
    context_budget::prompt_ceiling(Some(sizing_window(rt, local).0))
}

/// The prompt-token ceiling a REFUSAL may be raised against — `None` unless the window is proven.
///
/// The asymmetry is deliberate and it is the whole design. Sizing down on a guess is cheap and
/// self-correcting; refusing on a guess would block a job that would have fitted, and PM's guess is
/// a deliberately pessimistic floor. So PM shrinks on suspicion and refuses only on evidence.
fn local_refusal_ceiling(rt: &crate::local_slot::LocalRuntime, local: &LocalArm) -> Option<i64> {
    let (window, proven) = sizing_window(rt, local);
    proven
        .then(|| context_budget::prompt_ceiling(Some(window)))
        .flatten()
}

/// The prompt-token ceiling a caller should size its BATCH to, for an already-resolved route.
///
/// `None` means "send what you would have sent" — the cloud route, whose windows are orders of
/// magnitude larger than anything built here. A local route always gets a number: an unknown window
/// sizes to the conservative floor rather than to nothing (see [`sizing_window`]).
///
/// `LocalThenCloud` sizes to the LOCAL window even though cloud could take more — the local leg is
/// tried first, and a batch built for a 200k cloud window would be refused on every single call and
/// fall through, which is the opposite of what that preference asks for.
///
/// This is the seam that lets the batchers stop building prompts the gateway would only refuse.
/// [`prompt_fit_failure`] is the backstop for everything they cannot size — an unbounded project
/// list, one enormous document — and for the window changing under a running app.
pub fn prompt_ceiling_for(app: &AppHandle, plan: &Plan) -> Option<i64> {
    let local = plan.sizing_arm()?;
    let state = app.state::<AppState>();
    local_prompt_ceiling(&state.local_ai, local)
}

/// The local arm a batch should be sized against, or `None` for a cloud route — including one the
/// On battery policy chose, which is sized like any other cloud route.
pub(crate) fn sizing_arm(plan: &RoutePlan) -> Option<&LocalArm> {
    match plan {
        RoutePlan::Cloud(_) | RoutePlan::CloudForPower { .. } => None,
        RoutePlan::LocalOnly(local) | RoutePlan::LocalThenCloud { local, .. } => Some(local),
    }
}

/// Refuse a prompt that cannot fit the window the server is actually serving, rather than letting it
/// be silently decapitated.
///
/// Returns the failure to raise, or `None` when the prompt fits — or when the window is not PROVEN,
/// because PM must never refuse a job on the strength of its own conservative guess. The
/// detail names both numbers and the setting that changes them, because that pair IS the fix and it
/// is otherwise invisible: the server accepts the oversized prompt, drops the front of it, and
/// answers 200 with a `prompt_tokens` measured after the cut.
fn prompt_fit_failure(
    rt: &crate::local_slot::LocalRuntime,
    local: &LocalArm,
    messages: &[ChatMessage],
) -> Option<LocalFailure> {
    let ceiling = local_refusal_ceiling(rt, local)?;
    // The window itself, for the message — not reconstructed from the ceiling, whose reserve now
    // scales with the window size.
    let (window, _) = sizing_window(rt, local);
    let est =
        context_budget::est_messages_tokens_upper(messages.iter().map(|m| m.content.as_str()));
    (est > ceiling).then(|| LocalFailure {
        kind: LocalFailKind::PromptTooLarge,
        // "up to": the estimate is deliberately pessimistic (25-100% over truth, by content class),
        // so stating it as the prompt's size would contradict the server's own counters.
        detail: format!(
            "this one needs up to about {est} tokens and the server is serving {window}; \
             raise the context length (Ollama: OLLAMA_CONTEXT_LENGTH, llama-server: --ctx-size, \
             LM Studio: the model's context length)"
        ),
    })
}

/// After a successful local call the model is loaded, so the server can be asked what it really
/// loaded — `/slots` on llama-server, `/api/ps` on Ollama. Probe and cache it in the background, so
/// the context meter can show it on its next poll without ever blocking a reply on the network.
///
/// A no-op while the cached window is younger than `WINDOW_REPROBE_INTERVAL`; older entries are
/// re-probed rather than trusted forever. Write-once was blind in both directions: the user follows
/// PM's own refusal message (raise the context length, restart the server) and PM keeps refusing
/// against the dead server's window; or the server comes back SMALLER and a stale proven ceiling
/// lets oversized prompts through to be silently head-cut. The refusal paths call this too — a
/// refused call is precisely the moment the cached evidence is worth re-checking, and the refusal
/// itself never reaches the wire, so nothing else would. A re-probe that finds no resident model
/// deliberately DOWNGRADES a proven entry to the unproven floor: the evidence expired with the
/// load it described, and an unproven entry sizes conservatively and never refuses.
///
/// Timing matters here: both proven rungs only answer while a model is RESIDENT, which is why this
/// runs after calls rather than at configure time.
fn ensure_local_window_cached(app: &AppHandle, local: &LocalArm) {
    let state = app.state::<AppState>();
    if !state
        .local_ai
        .window_probe_due(&local.base_url, &local.model)
    {
        return;
    }
    let app = app.clone();
    let base_url = local.base_url.clone();
    let model = local.model.clone();
    let token = local.token.as_ref().map(|s| s.expose().to_string());
    tauri::async_runtime::spawn(async move {
        // This task fires its own token-bearing request OUTSIDE both gateway gates, so it carries
        // the call-time posture check itself. Silent on refusal: the meter simply keeps the
        // conservative default, which is exactly what an unreachable `/slots` already does.
        if crate::local_ai::endpoint_refused_now(&base_url).await {
            return;
        }
        let info = openai_compat::probe_window(&base_url, &model, token.as_deref()).await;
        app.state::<AppState>()
            .local_ai
            .cache_window(&base_url, &model, info);
    });
}

/// The message when a local-only endpoint (no cloud fallback) is inside its dead-host cooldown.
fn cooldown_message(wait: Duration, model: &str) -> String {
    let server = if openai_compat::names_a_cloud_model(model) {
        format!("the server for {}", crate::offers::YOUR_CLOUD_MODEL)
    } else {
        "the local model endpoint".to_string()
    };
    let secs = wait.as_secs();
    if secs > 0 {
        format!(
            "{server} is resting after repeated failures — it will retry automatically in about {secs}s"
        )
    } else {
        format!("{server} is temporarily unavailable — it will retry automatically")
    }
}

/// Convert a wire failure into a friendly user-facing error for the local-only path (no fallback).
///
/// Shared with the Local AI tab's test button so a failure gets ONE wording wherever it is met — the
/// same sentence in a settings panel and in a chat error is what lets someone match the two.
///
/// `model` is the one that was asked: one that runs in Ollama's cloud is not called local, by its tag.
///
/// The log gets the kind alone: the server's own words may repeat the prompt.
pub(crate) fn local_failure_to_error(failure: &LocalFailure, model: &str) -> Error {
    eprintln!(
        "llm_gateway: a request to the local server failed: {}",
        local_kind(&failure.kind)
    );
    let cloud = openai_compat::names_a_cloud_model(model);
    let who = if cloud {
        crate::offers::YOUR_CLOUD_MODEL
    } else {
        "the local model"
    };
    let server = if cloud {
        format!("the server for {who}")
    } else {
        "the local model server".to_string()
    };
    let base = match failure.kind {
        LocalFailKind::Refused => {
            let endpoint = if cloud {
                &server
            } else {
                "the local model endpoint"
            };
            format!("couldn't reach {endpoint} — is the server running?")
        }
        LocalFailKind::Timeout => format!("{who} didn't respond in time"),
        LocalFailKind::ModelLoading => format!("{who} is still loading — try again in a moment"),
        LocalFailKind::ClientError(_) => {
            "the local endpoint rejected the request — check the model id in Settings → AI & Models"
                .to_string()
        }
        LocalFailKind::ServerError(_) => format!("{server} returned an error"),
        LocalFailKind::MalformedStream if cloud => {
            format!("the stream from {who} ended unexpectedly")
        }
        LocalFailKind::MalformedStream => "the local model stream ended unexpectedly".to_string(),
        LocalFailKind::UnrecognisedResponse => {
            "the local endpoint answered, but not in a shape PM recognises".to_string()
        }
        LocalFailKind::DegenerateStream => {
            format!("{who} got stuck repeating itself and was stopped")
        }
        LocalFailKind::ReplyTooLarge if cloud => format!("the reply from {who} was too large"),
        LocalFailKind::ReplyTooLarge => "the local model reply was too large".to_string(),
        LocalFailKind::PromptTooLarge => {
            "this job needs more context than your local server is serving, so PM didn't send it"
                .to_string()
        }
        LocalFailKind::UnfinishedThought => format!("{who} thought but never answered"),
    };
    // For a server that ANSWERED (a bad request / a 5xx), surface its own words — it's the user's own
    // local server, so echoing its message is safe and the fastest way to diagnose a bad model id.
    let detail = failure.detail.trim();
    let msg = match failure.kind {
        // The body is the whole diagnosis for an unrecognised answer, so it rides along like a
        // server's own error text does — it is the user's own machine either way.
        LocalFailKind::ClientError(_)
        | LocalFailKind::ServerError(_)
        | LocalFailKind::UnrecognisedResponse
        // The two numbers and the setting that changes them ARE the fix here, so the detail is the
        // whole point of the message rather than a diagnostic appended to it.
        | LocalFailKind::PromptTooLarge
        // Which bound stopped the thought, and the one thing to change: the detail is the diagnosis
        // and the hint.
        | LocalFailKind::UnfinishedThought
            if !detail.is_empty() =>
        {
            format!("{base} ({})", crate::error::truncate_detail(detail))
        }
        _ => base,
    };
    Error::Other(msg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_slot::LocalRuntime;
    use crate::openai_compat::{WindowInfo, WindowSource};

    /// The ~19 callers PM has go through `complete` and `stream_chat`, and neither bounds an
    /// answer: `complete` is `complete_capped` with `None` and no other value, and the streaming
    /// path never names a bound. Only a mod's `ai.complete` calls `complete_capped` with `Some`
    /// (their request bodies are held byte for byte in `openrouter.rs` and `openai_compat.rs`).
    #[test]
    fn the_existing_callers_ask_for_no_bound() {
        let src = include_str!("llm_gateway.rs");
        let live = src.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let plain = live
            .split("pub async fn complete(")
            .nth(1)
            .and_then(|rest| rest.split("pub async fn complete_capped(").next())
            .expect("complete is followed by complete_capped");
        assert!(
            plain.contains(
                "complete_capped(app, plan, messages, cache_prefix, None, shape, &|| true)"
            ),
            "{plain}"
        );
        // A person's list is no different: `complete` hands its ladder no bound either.
        assert!(
            plain.contains("complete_ladder(app, ladder, messages, cache_prefix, None, shape)"),
            "{plain}"
        );
        // The stream, whichever shape it runs, names no bound anywhere: not in `stream_chat`, and
        // not in any function of the list's streaming side.
        let body_of = |sig: &str| -> &str {
            let rest = live.split(sig).nth(1).unwrap_or_else(|| panic!("{sig}"));
            rest.split("\n}\n").next().unwrap()
        };
        for sig in [
            "pub async fn stream_chat<F>(",
            "async fn stream_route<F>(",
            "async fn attempt_stream_cloud<F>(",
            "async fn attempt_stream<F>(",
            "async fn walk_stream<'r, A, Fut>(",
            "async fn tail_stream<F>(",
            "pub(crate) async fn stream_ladder<F>(",
        ] {
            assert!(
                !body_of(sig).contains("max_tokens"),
                "the chat stream is unbounded: {sig}"
            );
        }
    }

    /// A bounded call is bounded on EVERY leg the route can take: each request `complete_capped`
    /// can make (the cloud arm, the power route, the local arm, and each of the four cloud
    /// fallbacks) is handed the bound, never a literal. A leg left out would be one a mod's call
    /// could spend on past the worst case PM booked.
    #[test]
    fn every_leg_of_a_bounded_call_is_handed_the_bound() {
        let src = include_str!("llm_gateway.rs");
        let live = src.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let region = live
            .split("pub async fn complete_capped(")
            .nth(1)
            .and_then(|rest| rest.split("pub async fn stream_chat<F>(").next())
            .expect("complete_capped comes before stream_chat");
        // The call sites: the text from each to its `.await`.
        let sites = |needle: &str| -> Vec<&str> {
            region
                .match_indices(needle)
                // A definition is not a call.
                .filter(|(at, _)| !region[..*at].ends_with("fn "))
                .map(|(at, _)| region[at..].split(".await").next().unwrap())
                .collect()
        };
        // The three cloud legs ask `cloud_complete_via` (the cloud arm, the power route, and the
        // fallback helper), and its one OpenRouter call is the only `openrouter::complete(`: each
        // must name the bound, so a leg or the dispatch dropping it still fails here.
        for (needle, count) in [
            ("cloud_complete_via(", 3),
            ("openrouter::complete(", 1),
            ("openai_direct::complete(", 1),
            ("gemini_direct::complete(", 1),
            ("anthropic_direct::complete(", 1),
            ("openai_compat::complete(", 1),
            // Every way a Local head hands over (cooldown, refused endpoint, fit gate, hard
            // failure, pushed aside) goes through one closure, which hands the bound to whatever
            // follows, one arm or the rest of the list.
            ("tail_complete(\n", 1),
            ("run_local_complete(app", 2),
        ] {
            let found = sites(needle);
            assert_eq!(found.len(), count, "{needle}");
            for site in found {
                assert!(site.contains("max_tokens"), "{needle}: {site}");
            }
        }

        // The list's own legs, in the ladder section: every request a rung can make, and every way
        // into one, carries the bound too. A rung left out would be one a bounded call could spend
        // on past the worst case PM booked.
        let ladder_region = live
            .split("// ---- THE LADDER: running a person's list")
            .nth(1)
            .and_then(|rest| rest.split("/// Where a stream's deltas go").next())
            .expect("the ladder's complete side comes before its stream side");
        let ladder_sites = |needle: &str| -> Vec<&str> {
            ladder_region
                .match_indices(needle)
                .filter(|(at, _)| !ladder_region[..*at].ends_with("fn "))
                .map(|(at, _)| ladder_region[at..].split(".await").next().unwrap())
                .collect()
        };
        for (needle, count) in [
            ("cloud_complete_via(", 1),
            ("cloud_complete(rt", 1),
            ("run_local_complete(", 2),
            ("attempt_complete_cloud(", 2),
            ("attempt_complete(app", 1),
        ] {
            let found = ladder_sites(needle);
            assert_eq!(found.len(), count, "{needle}");
            for site in found {
                assert!(site.contains("max_tokens"), "{needle}: {site}");
            }
        }
    }

    /// A reply's shape is for the local arm (#787). Every way into it carries the shape, and nothing
    /// that leads to a cloud request can: the cloud functions have no place for one, so a cloud
    /// request is byte for byte the same with a shape as without (each provider's body is held by its
    /// own tests).
    #[test]
    fn a_shape_reaches_every_local_leg_and_no_cloud_one() {
        let src = include_str!("llm_gateway.rs");
        let live = src.split("#[cfg(test)]\nmod tests {").next().unwrap();
        // Calls, from the name to the `.await`, and the definition, from the name to its body.
        let sites = |needle: &str| -> Vec<&str> {
            live.match_indices(needle)
                .map(|(at, _)| {
                    let end = if live[..at].ends_with("fn ") {
                        "{\n"
                    } else {
                        ".await"
                    };
                    live[at..].split(end).next().unwrap()
                })
                .collect()
        };
        for (needle, count) in [
            ("run_local_complete(app", 3),
            ("run_local_complete(\n", 2),
            ("openai_compat::complete(", 1),
            ("attempt_complete(app", 1),
            ("complete_ladder(app", 1),
        ] {
            let found = sites(needle);
            assert_eq!(found.len(), count, "{needle}");
            for site in found {
                assert!(site.contains("shape"), "{needle}: {site}");
            }
        }
        for needle in [
            "cloud_complete(",
            "cloud_complete_via(",
            "tail_complete(",
            "attempt_complete_cloud(",
            "openrouter::complete(",
            "openai_direct::complete(",
            "gemini_direct::complete(",
            "anthropic_direct::complete(",
        ] {
            let found = sites(needle);
            assert!(!found.is_empty(), "{needle}");
            for site in found {
                assert!(!site.contains("shape"), "{needle}: {site}");
            }
        }
        for (file, cloud) in [
            ("openrouter.rs", include_str!("openrouter.rs")),
            ("cloud_openai.rs", include_str!("cloud_openai.rs")),
            ("openai_direct.rs", include_str!("openai_direct.rs")),
            ("gemini_direct.rs", include_str!("gemini_direct.rs")),
            ("anthropic_direct.rs", include_str!("anthropic_direct.rs")),
        ] {
            assert!(!cloud.contains("ReplyShape"), "{file}");
        }
    }

    /// The streaming cloud legs (the cloud arm, the power route and the fallback helper) all pick
    /// their provider in `cloud_stream_via`, and nothing else in the file calls the OpenRouter stream:
    /// a leg that went round it would be one a new provider never reached.
    #[test]
    fn every_streaming_cloud_leg_goes_through_the_provider_dispatch() {
        let src = include_str!("llm_gateway.rs");
        let live = src.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let sites = |needle: &str| {
            live.match_indices(needle)
                .filter(|(at, _)| !live[..*at].ends_with("fn "))
                .count()
        };
        // The cloud arm, the power route, the local fallback helper and a list's rung.
        assert_eq!(sites("cloud_stream_via("), 4);
        assert_eq!(sites("openrouter::stream_chat("), 1);
        assert_eq!(sites("openrouter::complete("), 1);
        // Your own OpenAI key is reached by the same two dispatch functions and nowhere else.
        assert_eq!(sites("openai_direct::stream_chat("), 1);
        assert_eq!(sites("openai_direct::complete("), 1);
        // And so is your own Gemini key.
        assert_eq!(sites("gemini_direct::stream_chat("), 1);
        assert_eq!(sites("gemini_direct::complete("), 1);
        // And your own Anthropic key.
        assert_eq!(sites("anthropic_direct::stream_chat("), 1);
        assert_eq!(sites("anthropic_direct::complete("), 1);
    }

    /// Every provider has a call now, so the dispatch matches are exhaustive (a new provider fails to
    /// compile until it has an arm) and there is no "not built yet" stop left. What stops a stale
    /// setting before any request leaves is the catalogue refusal each direct module holds; for
    /// Anthropic that is checked here through BOTH dispatch functions, with a model it doesn't list
    /// and with Mythos, and nothing is sent either way.
    #[tokio::test]
    async fn an_anthropic_arm_naming_a_model_it_does_not_list_is_refused_before_the_network() {
        for model in ["not/a-model", "anthropic/claude-mythos-5-2"] {
            let arm = CloudArm {
                provider: CloudProvider::Anthropic,
                ..cloud(&[model])
            };
            let e = cloud_complete_via(&arm, &msgs(1), false, Some(10))
                .await
                .err()
                .expect("refused");
            assert!(e.to_string().contains("Anthropic"), "{e}");
            let e = cloud_stream_via(&arm, &msgs(1), None, |_| {})
                .await
                .err()
                .expect("refused");
            assert!(e.to_string().contains("Anthropic"), "{e}");
        }
        assert_eq!(CloudProvider::OpenRouter.as_str(), "openrouter");
    }

    /// A provider the person's daily limit has paused is refused by BOTH cloud dispatch functions
    /// before anything is built or sent, for each of the four providers: the error is the typed one
    /// with `NeverLeft`, the sentence says it is paused, the limit was asked once per function, and
    /// the call's wire mark shows nothing left (so a mod's booking is given back). Nothing reaches the
    /// network: a function that skipped the check would fall through to a real request or to the
    /// catalogue's refusal, neither of which is this error.
    #[tokio::test]
    async fn a_limit_paused_provider_is_refused_by_both_cloud_functions_before_anything_is_sent() {
        use crate::error::{Billing, FailureClass};
        for provider in [
            CloudProvider::OpenRouter,
            CloudProvider::OpenAi,
            CloudProvider::Gemini,
            CloudProvider::Anthropic,
        ] {
            let asked = std::rc::Rc::new(std::cell::Cell::new(0u32));
            let counter = std::rc::Rc::clone(&asked);
            let _gate = crate::daily_limit::test_gate(move |p| {
                counter.set(counter.get() + 1);
                Err(crate::daily_limit::test_refusal(p))
            });
            let arm = CloudArm {
                provider,
                ..cloud(&["some/model"])
            };
            let mark = crate::wire_mark::WireMark::new();
            let (complete, stream) = mark
                .scope(async {
                    (
                        cloud_complete_via(&arm, &msgs(1), false, Some(10))
                            .await
                            .err(),
                        cloud_stream_via(&arm, &msgs(1), None, |_| {}).await.err(),
                    )
                })
                .await;
            for e in [complete, stream] {
                let e = e.expect("refused");
                let f = e.provider_failure().expect("the typed error");
                assert_eq!(f.class, FailureClass::LimitReached, "{provider:?}");
                assert_eq!(f.billing, Billing::NeverLeft, "{provider:?}");
                assert_eq!(f.provider, provider);
                assert!(e.to_string().contains("is paused"), "{e}");
            }
            assert_eq!(asked.get(), 2, "{provider:?}: once per function");
            assert!(
                !mark.may_have_reached_the_wire(),
                "{provider:?}: a refusal before send leaves the mark at never left"
            );
        }
    }

    // ---- typed failures: what one attempt proves about its billing -------------------------------

    fn transport_error() -> Error {
        // A real `reqwest::Error` (a builder error), told as the transport failure it stands for.
        Error::Http(
            reqwest::Client::new()
                .get("not a url")
                .build()
                .expect_err("a bad url"),
        )
    }

    fn typed(billing: crate::error::Billing) -> Error {
        Error::Provider(Box::new(crate::error::ProviderFailure {
            class: crate::error::FailureClass::Busy,
            billing,
            provider: CloudProvider::Anthropic,
            model: None,
            message: "Anthropic is having trouble right now. Try again shortly.".into(),
        }))
    }

    /// The stamp: a typed failure at the safe default becomes `NeverLeft` only when the attempt's own
    /// mark says nothing left; a proof it already carries (`Rejected` from a response status,
    /// `NeverLeft` from PM's own refusal) is never changed either way.
    #[test]
    fn an_attempt_is_stamped_never_left_only_when_its_own_mark_says_so() {
        use crate::error::Billing::{MaybeBilled, NeverLeft, Rejected};
        let stamp = |e: Error, reached: bool| {
            stamp_attempt(e, CloudProvider::Anthropic, Some("m"), reached)
                .provider_failure()
                .unwrap()
                .clone()
        };
        assert_eq!(stamp(typed(MaybeBilled), false).billing, NeverLeft);
        assert_eq!(stamp(typed(MaybeBilled), true).billing, MaybeBilled);
        assert_eq!(stamp(typed(Rejected), true).billing, Rejected);
        assert_eq!(stamp(typed(Rejected), false).billing, Rejected);
        assert_eq!(stamp(typed(NeverLeft), true).billing, NeverLeft);
        // The model is filled in once, never overwritten.
        assert_eq!(stamp(typed(MaybeBilled), true).model.as_deref(), Some("m"));
        let mut with_model = typed(MaybeBilled);
        if let Error::Provider(f) = &mut with_model {
            f.model = Some("other".into());
        }
        assert_eq!(stamp(with_model, true).model.as_deref(), Some("other"));
    }

    /// A plain or transport error is wrapped so every cloud failure is typed, with its sentence
    /// unchanged: before a send it is `NeverLeft`, after one it may have billed, and only a body cut off
    /// while it was being read reads "stopped partway". Errors that are not a provider's (a locked
    /// vault, a database error) are left exactly as they were.
    #[test]
    fn plain_and_transport_errors_are_wrapped_and_other_errors_are_left_alone() {
        use crate::error::{Billing, FailureClass};
        let plain = |reached| {
            stamp_attempt(
                Error::Other("PM no longer lists x for Anthropic.".into()),
                CloudProvider::Anthropic,
                None,
                reached,
            )
        };
        let f = plain(false);
        assert_eq!(f.to_string(), "PM no longer lists x for Anthropic.");
        let f = f.provider_failure().unwrap().clone();
        assert_eq!(
            (f.class, f.billing),
            (FailureClass::Other, Billing::NeverLeft)
        );
        let f = plain(true).provider_failure().unwrap().clone();
        assert_eq!(
            (f.class, f.billing),
            (FailureClass::Other, Billing::MaybeBilled)
        );

        let sentence = transport_error().to_string();
        let sent = stamp_attempt(transport_error(), CloudProvider::Gemini, None, true);
        assert_eq!(sent.to_string(), sentence);
        let f = sent.provider_failure().unwrap();
        // A transport failure with no body read (a timeout or a reset before the first byte) began no
        // reply, so it must not read "stopped partway".
        assert_eq!(
            (f.class, f.billing, f.provider),
            (
                FailureClass::Other,
                Billing::MaybeBilled,
                CloudProvider::Gemini
            )
        );
        let not_sent = stamp_attempt(transport_error(), CloudProvider::Gemini, None, false);
        let f = not_sent.provider_failure().unwrap();
        assert_eq!(
            (f.class, f.billing),
            (FailureClass::Other, Billing::NeverLeft)
        );

        let io = stamp_attempt(
            Error::Io(std::io::Error::other("disk")),
            CloudProvider::Gemini,
            None,
            true,
        );
        assert!(matches!(io, Error::Io(_)), "not a provider's failure");
    }

    /// A body cut off while it was being read IS a reply that stopped partway; a hang-up before any
    /// response is not. Both come from a real socket, so the classification is made on real
    /// `reqwest` errors, not on a stand-in.
    #[tokio::test]
    async fn only_a_body_cut_off_midway_reads_as_stopped_partway() {
        use crate::error::{Billing, FailureClass};
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let client = reqwest::Client::new();

        // Headers and a few bytes of a body that promised 100, then the line goes dead.
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let peer = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            // Read the whole request first: closing a socket with unread bytes sends a reset, which
            // can reach the client before it has parsed the headers and fail the send instead of
            // the body.
            let mut seen = Vec::new();
            let mut buf = [0u8; 1024];
            while !seen.windows(4).any(|w| w == b"\r\n\r\n") {
                match s.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => seen.extend_from_slice(&buf[..n]),
                }
            }
            let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npartial");
        });
        let resp = client
            .get(format!("http://127.0.0.1:{port}/"))
            .send()
            .await
            .expect("the headers arrive");
        let cut = Error::from(resp.bytes().await.expect_err("the body is cut"));
        peer.join().unwrap();
        let f = stamp_attempt(cut, CloudProvider::Anthropic, None, true);
        let f = f.provider_failure().unwrap();
        assert_eq!(
            (f.class, f.billing),
            (FailureClass::StoppedPartway, Billing::MaybeBilled)
        );

        // Accepted, then dropped before any response: nothing of a reply was ever read.
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let peer = std::thread::spawn(move || drop(l.accept()));
        let hung_up = Error::from(
            client
                .get(format!("http://127.0.0.1:{port}/"))
                .send()
                .await
                .expect_err("hung up on"),
        );
        peer.join().unwrap();
        let f = stamp_attempt(hung_up, CloudProvider::Anthropic, None, true);
        let f = f.provider_failure().unwrap();
        assert_eq!(
            (f.class, f.billing),
            (FailureClass::Other, Billing::MaybeBilled)
        );
    }

    /// The real thing: `attempt` runs the call under its own fresh mark. A connect that is refused
    /// proves nothing left (`NeverLeft`); a connection that was made, then hung up on, may have
    /// carried the request (`MaybeBilled`), and a mod's outer mark sees both requests.
    #[tokio::test]
    async fn an_attempt_reads_its_own_mark_and_the_outer_mark_still_sees_every_send() {
        use crate::error::Billing;
        use std::net::TcpListener;
        let arm = cloud(&["some/model"]);
        let client = reqwest::Client::new();
        let outer = crate::wire_mark::WireMark::new();
        let (first, second) = outer
            .scope(async {
                let l = TcpListener::bind("127.0.0.1:0").unwrap();
                let closed = l.local_addr().unwrap().port();
                drop(l);
                let first = attempt(&arm, async {
                    crate::wire_mark::send(client.post(format!("http://127.0.0.1:{closed}/")))
                        .await
                        .map_err(Error::from)
                })
                .await
                .expect_err("refused");

                let l = TcpListener::bind("127.0.0.1:0").unwrap();
                let port = l.local_addr().unwrap().port();
                let peer = std::thread::spawn(move || drop(l.accept()));
                let second = attempt(&arm, async {
                    crate::wire_mark::send(client.post(format!("http://127.0.0.1:{port}/")))
                        .await
                        .map_err(Error::from)
                })
                .await
                .expect_err("hung up on");
                peer.join().unwrap();
                (first, second)
            })
            .await;
        assert_eq!(
            first.provider_failure().unwrap().billing,
            Billing::NeverLeft
        );
        assert_eq!(
            second.provider_failure().unwrap().billing,
            Billing::MaybeBilled
        );
        assert_eq!(
            first.provider_failure().unwrap().model.as_deref(),
            Some("some/model")
        );
        assert!(
            outer.may_have_reached_the_wire(),
            "the mod's mark sees the second attempt's send"
        );
    }

    /// A refusal PM makes before any network (here the catalogue's: a model it no longer lists)
    /// comes back typed and `NeverLeft` from every direct dispatch, through both functions, with the
    /// sentence unchanged.
    #[tokio::test]
    async fn a_refusal_before_the_network_is_typed_and_never_left_for_each_direct_provider() {
        use crate::error::Billing;
        let _gate = crate::daily_limit::test_gate(|_| Ok(()));
        for provider in [
            CloudProvider::OpenAi,
            CloudProvider::Gemini,
            CloudProvider::Anthropic,
        ] {
            let arm = CloudArm {
                provider,
                ..cloud(&["some/unlisted-model"])
            };
            for e in [
                cloud_complete_via(&arm, &msgs(1), false, Some(10))
                    .await
                    .err(),
                cloud_stream_via(&arm, &msgs(1), None, |_| {}).await.err(),
            ] {
                let e = e.expect("refused");
                let f = e.provider_failure().expect("typed");
                assert_eq!(f.billing, Billing::NeverLeft, "{provider:?}");
                assert_eq!(f.provider, provider);
                assert_eq!(f.model.as_deref(), Some("some/unlisted-model"));
                // Gemini's send seam speaks first (a key that reads as free where the host's time
                // zone is the UK is paused before the catalogue is asked), and either refusal is
                // PM's own and unsent. The catalogue sentence is checked where it is the one.
                if provider != CloudProvider::Gemini {
                    assert!(e.to_string().contains("some/unlisted-model"), "{e}");
                }
            }
        }
    }

    /// The local offer says where the reply goes: a loopback server is this computer, anything else
    /// is a server elsewhere, and a missing piece is no offer at all.
    #[test]
    fn the_local_offer_knows_whether_it_is_on_this_computer() {
        let offer = |on, base, model| local_offer_from(on, base, model);
        let here = offer(true, Some("http://127.0.0.1:11434/v1"), Some("llama3")).unwrap();
        assert_eq!(
            (here.model.as_str(), here.on_this_computer),
            ("llama3", true)
        );
        assert!(
            offer(true, Some("http://localhost:11434"), Some("m"))
                .unwrap()
                .on_this_computer
        );
        for remote in [
            "http://192.168.1.20:11434/v1",
            "https://ollama.example.org/v1",
            "http://localhost.example.org:11434",
        ] {
            let o = offer(true, Some(remote), Some("llama3")).unwrap();
            assert!(!o.on_this_computer, "{remote}");
        }
        assert!(offer(false, Some("http://127.0.0.1:11434"), Some("m")).is_none());
        assert!(offer(true, None, Some("m")).is_none());
        assert!(offer(true, Some("  "), Some("m")).is_none());
        assert!(offer(true, Some("http://127.0.0.1:11434"), Some(" ")).is_none());
    }

    // ---- the one-entry plan a click on the card builds -------------------------------------------

    fn world(
        opted_in: bool,
        key: KeyPresence,
        blocked: Option<crate::region::RegionRefusal>,
    ) -> crate::commands::direct_keys::EntryWorld {
        crate::commands::direct_keys::EntryWorld {
            opted_in,
            key,
            blocked,
            tier: None,
        }
    }

    fn arm_inputs(effort: Option<&str>) -> crate::direct_providers::ArmInputs {
        crate::direct_providers::ArmInputs {
            models: vec!["ignored".into()],
            effort: effort.map(str::to_string),
            tier: None,
            key_fp: None,
        }
    }

    fn direct(p: CloudProvider) -> &'static crate::direct_providers::DirectProvider {
        crate::direct_providers::provider(p).unwrap()
    }

    /// A click builds exactly ONE entry: a single `Cloud` arm with that one model, never a ladder,
    /// and the role's effort only if that model offers it.
    #[test]
    fn a_click_builds_a_one_entry_plan() {
        let d = direct(CloudProvider::Anthropic);
        let plan = direct_entry_plan(
            d,
            Role::Chat,
            &world(true, KeyPresence::Present, None),
            "anthropic/claude-haiku-5-5",
            Secret::from("k".to_string()),
            arm_inputs(Some("not-a-level")),
        )
        .unwrap_or_else(|e| panic!("{e}"));
        let RoutePlan::Cloud(arm) = plan else {
            panic!("a single cloud arm");
        };
        assert_eq!(arm.models, vec!["anthropic/claude-haiku-5-5".to_string()]);
        assert_eq!(arm.provider, CloudProvider::Anthropic);
        assert_eq!(
            arm.effort, None,
            "an effort this model does not offer is dropped"
        );
        assert_eq!(arm.role, Some(Role::Chat));
        // A plan that is not power-routed.
        assert!(!RoutePlan::Cloud(arm).is_power_routed());
    }

    /// The re-send is gated like a list write: a free Gemini key in the UK, a provider that is
    /// off, a missing key and an unreadable keychain are each refused BEFORE a plan exists.
    #[test]
    fn a_forced_entry_is_refused_by_the_same_gate_as_a_list_write() {
        use crate::region::region_of_on;
        let d = direct(CloudProvider::Gemini);
        let uk = region_of_on(Some("Europe/London"), false);
        let blocked = crate::direct_providers::refuses(
            CloudProvider::Gemini,
            Some(crate::direct_providers::KeyTier::Free),
            &uk,
        );
        assert!(blocked.is_some());
        let go = |w: crate::commands::direct_keys::EntryWorld| {
            direct_entry_plan(
                d,
                Role::Chat,
                &w,
                "gemini/gemini-3.8-flash",
                Secret::from("k".to_string()),
                arm_inputs(None),
            )
            .err()
            .map(|e| e.to_string())
        };
        let said = go(world(true, KeyPresence::Present, blocked)).expect("refused");
        assert!(said.starts_with("Gemini is paused"), "{said}");
        assert!(go(world(false, KeyPresence::Present, None))
            .unwrap()
            .contains("Turn on"));
        assert!(go(world(true, KeyPresence::Absent, None))
            .unwrap()
            .contains("Add your"));
        assert!(go(world(true, KeyPresence::Unreadable, None))
            .unwrap()
            .contains("can't read"));
        // And a clean world builds.
        assert!(go(world(true, KeyPresence::Present, None)).is_none());
    }

    /// An id the webview makes up, a model of another provider and Mythos are all refused: the model
    /// must be a catalogue row of THAT provider.
    #[test]
    fn a_forced_entry_must_be_a_catalogue_row_of_its_provider() {
        let d = direct(CloudProvider::Anthropic);
        for id in [
            "anthropic/claude-mythos-5-2",
            "gemini/gemini-3.8-flash",
            "anthropic/nope",
            "",
        ] {
            let e = direct_entry_plan(
                d,
                Role::Chat,
                &world(true, KeyPresence::Present, None),
                id,
                Secret::from("k".to_string()),
                arm_inputs(None),
            )
            .err()
            .unwrap_or_else(|| panic!("{id:?} must be refused"));
            assert!(e.to_string().contains("doesn't list"), "{id}: {e}");
        }
    }

    /// A mod can never come through the override: the plan builder is named only by the chat send,
    /// and nothing under `mods/` names it or the argument. (A mod's call is built from `resolve`, and
    /// a direct arm runs for it only on the person's yes, `mods::own_key`.)
    #[test]
    fn no_mod_path_can_name_the_route_override() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        for file in files {
            let rel = file
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let text = std::fs::read_to_string(&file).unwrap();
            let mentions = text.contains(concat!("plan_for_", "entry("))
                || text.contains(concat!("route_", "override"));
            let allowed = matches!(
                rel.as_str(),
                "llm_gateway.rs"
                    | "commands/conversations.rs"
                    | "offers.rs"
                    // Developer mode: the day's plan on a second model, for the person's own eyes.
                    | "commands/assistant_report.rs"
            );
            assert!(
                !mentions || allowed,
                "{rel} names the route override: only the chat send and the plans' comparison may"
            );
            assert!(
                !(rel.starts_with("mods/") && mentions),
                "{rel}: a mod can never name the override"
            );
        }
    }

    /// The tests above exercise the pure `direct_entry_plan`; this pins that the command-facing
    /// `plan_for_entry` really goes through it for every direct provider (and so through the entry
    /// gate), so dropping that call, or building an arm inline, fails here.
    #[test]
    fn plan_for_entry_builds_every_direct_arm_through_the_gated_plan() {
        let live = include_str!("llm_gateway.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        let body = live
            .split("pub(crate) fn plan_for_entry(")
            .nth(1)
            .and_then(|r| {
                r.split("\n/// The one-entry plan for a direct provider")
                    .next()
            })
            .expect("plan_for_entry");
        let (_, direct) = body
            .split_once("Target::Cloud(p) =>")
            .expect("the direct-provider arm");
        assert!(
            direct.contains("read_entry_world("),
            "the world is read first"
        );
        assert!(
            direct.contains("direct_entry_plan("),
            "the gated plan builds the arm"
        );
        assert!(
            !direct.contains("CloudArm::new("),
            "no arm may be built here without the gate"
        );
    }

    /// The check is the FIRST thing both dispatch functions do: before the provider match builds a
    /// request and before anything is awaited. A scan, because the behaviour test above cannot tell
    /// "first" from "somewhere before the send".
    #[test]
    fn both_cloud_dispatch_functions_ask_the_daily_limit_before_anything_else() {
        let live = include_str!("llm_gateway.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        for sig in [
            "async fn cloud_complete_via(",
            "async fn cloud_stream_via<F>(",
        ] {
            let body = live.split(sig).nth(1).unwrap_or_else(|| panic!("{sig}"));
            let head = body.split("match arm.provider").next().unwrap();
            let ask = head
                .find("crate::daily_limit::gate(arm.provider)?;")
                .unwrap_or_else(|| panic!("{sig} never asks the daily limit"));
            assert!(
                !head[..ask].contains(&format!(".{}", "await")),
                "{sig} awaits before it asks the limit"
            );
        }
    }

    /// The limit's read takes the database guard itself, so (like `key_presence`) it must never be
    /// called with the guard held: the dispatch functions and `resolve` are its only callers, `resolve`
    /// asks only after the block that took its guard has closed, and the one caller that already holds
    /// a connection (the On battery status) hands it the connection, never the guard.
    #[test]
    fn the_limits_own_read_is_never_called_with_the_guard_held() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        let needles = [
            concat!("daily_limit::", "gate("),
            concat!("daily_limit::", "is_paused("),
        ];
        for file in files {
            let rel = file
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if rel == "llm_gateway.rs" || rel == "daily_limit.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for needle in needles {
                assert!(
                    !text.contains(needle),
                    "{rel} calls {needle}: it takes the guard itself, so only the gateway may ask"
                );
            }
        }
        let live = include_str!("llm_gateway.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        let at = live.find("fn resolve_in(app: &AppHandle").unwrap();
        let body = &live[at..live[at..].find("\n}\n").unwrap() + at];
        let closed = body
            .find("// The guard is gone:")
            .expect("the guard block has closed by the time the arms are built");
        let asked = body
            .find(needles[1])
            .expect("resolve asks the limit before it lets the policy move a role");
        assert!(closed < asked, "resolve asks the limit with its guard held");
    }

    /// The On battery reasons, in the order the copy needs them: a role that cannot move for another
    /// reason keeps that reason, the region's pause wins over the person's own limit, and a role whose
    /// provider the limit has paused is never one the policy moves.
    #[test]
    fn a_limit_reached_provider_is_one_the_policy_never_moves_a_role_onto() {
        use KeyPresence::*;
        let blocked = |pref, ready, key, paused, limited| {
            power_blocked_with_limit(pref, ready, key, paused, limited)
        };
        let both = ProviderPref::LocalThenCloud;
        assert_eq!(
            blocked(both, true, Present, false, true),
            Some(PowerBlocked::LimitReached)
        );
        assert_eq!(blocked(both, true, Present, false, false), None);
        // The region's pause, then the other reasons, all come before the limit.
        assert_eq!(
            blocked(both, true, Present, true, true),
            Some(PowerBlocked::Paused)
        );
        assert_eq!(
            blocked(both, true, Absent, false, true),
            Some(PowerBlocked::NoKey)
        );
        assert_eq!(
            blocked(both, false, Present, false, true),
            Some(PowerBlocked::NoLocalModel)
        );
        assert_eq!(
            blocked(ProviderPref::Cloud, true, Present, false, true),
            Some(PowerBlocked::CloudRouting)
        );
        assert_eq!(
            serde_json::to_value(PowerBlocked::LimitReached).unwrap(),
            "limit_reached"
        );
        // And a role the policy cannot move is not routed to the cloud, however low the battery.
        let ctx = RuntimeContext {
            battery_low: true,
            scope: PowerScope::BOTH,
            consent: Consent::BOTH,
            keep_local: false,
            ..RuntimeContext::default()
        };
        assert_eq!(
            power_route(Role::Chat, &ctx, blocked(both, true, Present, false, true)),
            PowerRoute::Unchanged
        );
    }

    /// Whether the app can reach a cloud provider is asked in one place. No module outside the
    /// gateway and the secret store reads an OpenRouter key to find out: a second reader would be a
    /// second place to forget a provider (a person with only their own Anthropic key would get the
    /// first-run wizard forever). The exceptions read a key for another reason: the key fields in
    /// Settings (`commands/keys.rs`) and the price fetch, which is OpenRouter's by #1069
    /// (`commands/spend.rs`, held by its own scan). Names built from parts so this can't match itself.
    /// The getter list below must grow with every direct-key getter the secret store gains, or the
    /// scan quietly stops pinning "one readiness place".
    #[test]
    fn nothing_outside_the_gateway_reads_an_openrouter_key_for_readiness() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        assert!(files.len() > 50, "the walk found the source tree");
        let allowed = [
            "llm_gateway.rs",
            "secrets.rs",
            "secrets/wincred.rs",
            "commands/keys.rs",
            "commands/spend.rs",
        ];
        let getters = [
            concat!("get_open", "router_key("),
            concat!("get_open", "router_background_key("),
            concat!("get_background_or_", "primary_key("),
            // A direct provider's key is read by the gateway too; `direct_providers.rs` names the
            // getter only as a function pointer in its table (no call), and `openai_direct.rs` is
            // handed the key by the arm and never reads one.
            concat!("get_open", "ai_key("),
            // Gemini's too; `gemini_direct.rs` gets the key from the arm and is NOT on the allow-list.
            concat!("get_gem", "ini_key("),
            // And Anthropic's, on the same terms: `anthropic_direct.rs` is handed the key by the arm.
            concat!("get_anthr", "opic_key("),
        ];
        for file in files {
            let rel = file
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if allowed.contains(&rel.as_str()) {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for getter in getters {
                assert!(
                    !text.contains(getter),
                    "{rel} reads a key with {getter}: ask llm_gateway::role_has_cloud instead"
                );
            }
        }
    }

    #[test]
    fn a_pasted_openrouter_key_is_recognised_without_a_prefix_guess() {
        let stored = ["or-key-primary-0123456789", "or-key-background-0123456789"];
        assert!(is_one_of("or-key-primary-0123456789", &stored));
        assert!(is_one_of("  or-key-background-0123456789\n", &stored));
        assert!(!is_one_of("another-key-0123456789abcd", &stored));
        assert!(!is_one_of("", &stored));
        assert!(!is_one_of("   ", &[""]));
    }

    /// The wrong-box guard compares a pasted key with every key held for SOMEONE ELSE: the OpenRouter
    /// keys and every other direct provider's. The provider's own key is skipped, so saving the same
    /// key again is fine, and an OpenRouter box skips OpenRouter's own two keys the same way.
    #[test]
    fn a_pasted_key_is_compared_with_every_other_providers_keys_and_never_its_own() {
        let key = |s: &str| Some(Secret::from(s.to_string()));
        let openrouter = [key("or-primary-0123456789"), None];
        let direct = [
            (CloudProvider::OpenAi, key("openai-fake-0123456789")),
            (CloudProvider::Gemini, None),
            (CloudProvider::Anthropic, key("anthropic-fake-0123456789")),
        ];
        let others = |own| -> Vec<String> {
            keys_of_others(own, &openrouter, &direct)
                .iter()
                .map(|k| k.expose().to_string())
                .collect()
        };
        // An Anthropic box sees OpenRouter's and OpenAI's keys, not its own.
        assert_eq!(
            others(CloudProvider::Anthropic),
            ["or-primary-0123456789", "openai-fake-0123456789"]
        );
        // An OpenAI box sees OpenRouter's and Anthropic's.
        assert_eq!(
            others(CloudProvider::OpenAi),
            ["or-primary-0123456789", "anthropic-fake-0123456789"]
        );
        // An OpenRouter box sees every direct key and none of OpenRouter's own.
        assert_eq!(
            others(CloudProvider::OpenRouter),
            ["openai-fake-0123456789", "anthropic-fake-0123456789"]
        );
        // A blank candidate matches nothing, and an absent key matches nothing.
        let held = others(CloudProvider::Anthropic);
        let held: Vec<&str> = held.iter().map(String::as_str).collect();
        assert!(is_one_of("openai-fake-0123456789", &held));
        assert!(!is_one_of("anthropic-fake-0123456789", &held));
        assert!(!is_one_of("", &held));
    }

    /// `role_has_cloud(` and `key_presence(` take a short `state.conn()` lock themselves to read the
    /// role's provider, so they must never be called with the DB guard held (the mutex is not
    /// reentrant: a self-deadlock). They are named in exactly three places: this file,
    /// `settings.rs` (`ai_provider_status`, BEFORE it takes its own guard) and `local_ai.rs` (after
    /// its guard block has closed). The three follow-up jobs go through `background_ready`, whose
    /// `let open = ...` ends the temporary guard before the call.
    #[test]
    fn the_readiness_reads_are_never_called_with_the_guard_held() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        let needles = [concat!("role_has_", "cloud("), concat!("key_pres", "ence(")];
        for file in files {
            let rel = file
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if ["llm_gateway.rs", "settings.rs", "local_ai.rs"].contains(&rel.as_str()) {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for needle in needles {
                assert!(
                    !text.contains(needle),
                    "{rel} calls {needle}: ask background_ready, or call it where no guard is held"
                );
            }
        }

        // settings.rs asks BEFORE it takes its own guard.
        let settings = include_str!("settings.rs");
        let body = settings
            .split("pub fn ai_provider_status(")
            .nth(1)
            .and_then(|r| r.split("pub fn set_onboarding_done").next())
            .expect("ai_provider_status");
        let asked = body
            .find(concat!("try_role_has_", "cloud("))
            .expect("it asks");
        let locked = body.find("state.conn()").expect("it locks");
        assert!(
            asked < locked,
            "ai_provider_status must ask before it takes the guard"
        );

        // local_ai.rs asks only after the status's guard block has closed.
        let local = include_str!("local_ai.rs");
        let status = local
            .split("pub async fn local_llm_status(")
            .nth(1)
            .and_then(|r| r.split("let (in_cooldown, cooldown_remaining_s)").next())
            .expect("local_llm_status");
        let block_end = status
            .find("    };\n    // The keys are in-memory reads")
            .expect("the guard block closes");
        for (at, _) in status.match_indices(needles[1]) {
            assert!(at > block_end, "key_presence called inside the guard block");
        }
    }

    /// The gate's `let` is what ends the temporary guard. Written inline as
    /// `conn().is_ok() && role_has_cloud(..)` the guard would still be held while the role's
    /// provider is read, and the app would deadlock.
    #[test]
    fn background_ready_ends_its_guard_before_it_asks() {
        let live = include_str!("llm_gateway.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        let body = live
            .split("pub(crate) fn background_ready(")
            .nth(1)
            .and_then(|r| r.split("\n}\n").next())
            .expect("background_ready");
        let open = body.find("let open =").expect("a let ends the temporary");
        let asks = body.find(concat!("role_has_", "cloud(")).expect("it asks");
        assert!(open < asks);
        assert!(!body.contains("conn().is_ok() &&"), "{body}");
        // A model on this computer is a model too, so it asks for Background's.
        assert!(
            body.contains("local_configured(&conn, Role::Background)"),
            "{body}"
        );
        // The three jobs use it and nothing else.
        for file in [
            include_str!("chat_summary.rs"),
            include_str!("chat_prefs.rs"),
            include_str!("chat_title.rs"),
        ] {
            assert!(file.contains("crate::llm_gateway::background_ready(app)"));
        }
    }

    /// The setting's parser is an allow-list: only a provider whose call exists is ever an arm.
    #[test]
    fn a_stored_provider_is_an_arm_only_if_it_is_on_the_allow_list() {
        assert_eq!(
            CloudProvider::from_setting(Some("openai")),
            CloudProvider::OpenAi
        );
        assert_eq!(
            CloudProvider::from_setting(Some(" openai ")),
            CloudProvider::OpenAi
        );
        for raw in [
            None,
            Some(""),
            Some("openrouter"),
            Some("Anthropic"),
            Some("OPENAI"),
            Some("Gemini"),
            Some("mythos"),
            Some("x"),
        ] {
            assert_eq!(
                CloudProvider::from_setting(raw),
                CloudProvider::OpenRouter,
                "{raw:?}"
            );
        }
        // Anthropic is an arm now, on the same allow-list rule (exact words, trimmed).
        for raw in ["anthropic", " anthropic "] {
            assert_eq!(
                CloudProvider::from_setting(Some(raw)),
                CloudProvider::Anthropic,
                "{raw:?}"
            );
        }
        assert_eq!(CloudProvider::Anthropic.display_name(), "Anthropic");
        // Gemini is an arm now, on the same allow-list rule (exact words, trimmed).
        assert_eq!(
            CloudProvider::from_setting(Some("gemini")),
            CloudProvider::Gemini
        );
        assert_eq!(
            CloudProvider::from_setting(Some(" gemini ")),
            CloudProvider::Gemini
        );
        assert!(CloudProvider::OpenAi.is_direct() && !CloudProvider::OpenRouter.is_direct());
        assert_eq!(
            serde_json::to_value(CloudProvider::OpenAi).unwrap(),
            "openai"
        );
        assert_eq!(
            serde_json::to_value(CloudProvider::OpenRouter).unwrap(),
            "openrouter"
        );
        assert_eq!(CloudProvider::OpenAi.display_name(), "OpenAI");
    }

    /// A list nobody edited keeps its own sentences, except when its direct default has retired.
    #[test]
    fn a_list_nobody_edited_explains_itself_only_when_its_model_has_retired() {
        // A provider whose default has no announced shutdown, so the first half holds on any day.
        let provider = CloudProvider::Anthropic;
        let id = crate::direct_models::default_for(provider, Role::Background)
            .unwrap()
            .id
            .clone();
        let list = |derived| crate::route::RoleRoute {
            entries: vec![crate::route::Entry::Cloud {
                provider,
                model: id.clone(),
                effort: None,
            }],
            derived,
        };
        assert!(explains_by_row(&list(false)));
        assert!(!explains_by_row(&list(true)));
        let _retired = crate::direct_models::RetiredForTest::ids(&[id.as_str()]);
        assert!(explains_by_row(&list(true)));
    }

    /// A list whose every row is a model that is no longer offered stops the role with the ONE
    /// sentence that points to the list, and a retired row is judged before the keychain is asked
    /// (the seam `no_provider_message_for` maps each row through).
    #[test]
    fn a_list_of_only_retired_rows_stops_the_role_with_the_sentence_that_points_to_the_list() {
        use crate::error::{AttemptEntry, SkipReason};
        let must_not_read =
            || -> std::result::Result<bool, ()> { panic!("a retired row reads no key") };
        assert_eq!(
            cloud_row_unusable(true, true, must_not_read),
            Some(SkipReason::Retired)
        );
        assert_eq!(
            cloud_row_unusable(false, true, must_not_read),
            Some(SkipReason::NotOnForYou)
        );
        assert_eq!(cloud_row_unusable(false, false, || Ok(true)), None);
        assert_eq!(
            cloud_row_unusable(false, false, || Ok(false)),
            Some(SkipReason::NoKey)
        );
        assert_eq!(
            cloud_row_unusable(false, false, || Err(())),
            Some(SkipReason::KeyUnreadable)
        );
        let rows: Vec<list_plan::RowStatus> = ["a", "b"]
            .iter()
            .map(|m| list_plan::RowStatus {
                entry: AttemptEntry {
                    provider: Some(CloudProvider::Anthropic),
                    model: Some((*m).to_string()),
                    local_elsewhere: false,
                },
                unusable: cloud_row_unusable(true, false, must_not_read),
            })
            .collect();
        assert_eq!(
            list_plan::explain(&rows, false),
            list_plan::ALL_RETIRED_SENTENCE
        );
    }

    /// The missing-key sentence (the state a restore onto a new machine leaves) names the provider
    /// and both ways out.
    #[test]
    fn the_missing_key_message_names_the_provider_and_the_way_out() {
        let m = missing_key_message(CloudProvider::OpenAi);
        assert!(
            m.contains("Your OpenAI key is missing on this device"),
            "{m}"
        );
        assert!(
            m.contains("Settings > AI & Models") && m.contains("OpenRouter"),
            "{m}"
        );
        // The sentence names every provider a person can reach with their own key, so a new row
        // can't be forgotten in it.
        let none = no_provider_message();
        for d in crate::direct_providers::PROVIDERS {
            let short = d.name.trim_start_matches("Google ");
            assert!(none.contains(short), "{short}: {none}");
        }
        assert!(none.contains("OpenRouter"), "{none}");
    }

    fn arm() -> LocalArm {
        LocalArm {
            role: Role::Chat,
            base_url: "http://127.0.0.1:11434".into(),
            model: "qwen2.5:7b-instruct-q4_K_M".into(),
            token: None,
            waited_for: false,
        }
    }

    fn msgs(chars: usize) -> Vec<ChatMessage> {
        vec![
            ChatMessage {
                role: "system".into(),
                content: "You file documents. Reply with ONLY JSON.".into(),
            },
            ChatMessage {
                role: "user".into(),
                content: "x".repeat(chars),
            },
        ]
    }

    #[test]
    fn an_unknown_window_sizes_batches_but_never_refuses_a_job() {
        // Nothing cached — the state on the FIRST local call of every process, because both proven
        // rungs of the ladder need a resident model. The two ceilings must disagree here: batchers
        // get the conservative floor so they stop building oversized prompts from turn one, and the
        // refusal gate gets nothing, because refusing a job on PM's own guess would block work that
        // would have fitted.
        let rt = LocalRuntime::default();
        let local = arm();
        assert_eq!(
            local_prompt_ceiling(&rt, &local),
            Some(i64::from(openai_compat::DEFAULT_CONTEXT) - context_budget::REPLY_RESERVE_TOKENS),
            "batchers size against the floor when the window is unknown"
        );
        assert_eq!(
            local_refusal_ceiling(&rt, &local),
            None,
            "a guess must never refuse"
        );
        assert!(
            prompt_fit_failure(&rt, &local, &msgs(500_000)).is_none(),
            "not even an absurd prompt is refused on an unproven window"
        );
    }

    #[test]
    fn an_assumed_window_still_never_refuses() {
        // The ladder itself can CACHE the default — `/api/ps` answers "nothing resident" and
        // `pick_window` falls to its floor. That is a cached guess, not a measurement, and it must
        // behave exactly like no cache at all for refusal purposes.
        let rt = LocalRuntime::default();
        let local = arm();
        rt.cache_window(
            &local.base_url,
            &local.model,
            WindowInfo {
                tokens: openai_compat::DEFAULT_CONTEXT,
                source: WindowSource::Default,
            },
        );
        assert!(local_prompt_ceiling(&rt, &local).is_some());
        assert_eq!(local_refusal_ceiling(&rt, &local), None);
        assert!(prompt_fit_failure(&rt, &local, &msgs(500_000)).is_none());
    }

    #[test]
    fn a_proven_window_refuses_an_oversized_prompt_and_says_both_numbers() {
        let rt = LocalRuntime::default();
        let local = arm();
        // What Bobby's server actually reported: 4096, from Ollama's /api/ps.
        rt.cache_window(
            &local.base_url,
            &local.model,
            WindowInfo {
                tokens: 4096,
                source: WindowSource::LoadedModel,
            },
        );

        // A filing batch's ~10k characters of document text — the size `review::BATCH_SIZE` is
        // documented to produce — against a 4096-token server.
        let failure = prompt_fit_failure(&rt, &local, &msgs(10_000))
            .expect("10k characters cannot fit a 4096-token window");
        assert_eq!(failure.kind, LocalFailKind::PromptTooLarge);
        assert!(
            failure.detail.contains("4096"),
            "the served window is half the diagnosis: {}",
            failure.detail
        );
        assert!(
            failure.detail.contains("OLLAMA_CONTEXT_LENGTH"),
            "and the setting that changes it is the other half: {}",
            failure.detail
        );

        // The same prompt is fine on a server serving 32768 — the number the runner guides tell
        // people to set.
        rt.cache_window(
            &local.base_url,
            &local.model,
            WindowInfo {
                tokens: 32_768,
                source: WindowSource::LoadedModel,
            },
        );
        assert!(prompt_fit_failure(&rt, &local, &msgs(10_000)).is_none());
    }

    #[test]
    fn an_unproven_models_meta_window_never_sizes_upward() {
        // `ModelsMeta` is the model's TRAINED capacity (`n_ctx_train` / `max_context_length`) — a
        // property of the weights, not of this load. llama-server at its default `--ctx-size 4096`
        // reports a 32768 n_ctx_train; trusting it for sizing would rebuild the exact #792 defect
        // the Catalog rung was deleted for, one probe after the first successful call.
        let rt = LocalRuntime::default();
        let local = arm();
        rt.cache_window(
            &local.base_url,
            &local.model,
            WindowInfo {
                tokens: 32_768,
                source: WindowSource::ModelsMeta,
            },
        );
        assert_eq!(
            local_prompt_ceiling(&rt, &local),
            Some(i64::from(openai_compat::DEFAULT_CONTEXT) - context_budget::REPLY_RESERVE_TOKENS),
            "an unproven claim above the floor is clamped to the floor"
        );
        assert_eq!(local_refusal_ceiling(&rt, &local), None);
        assert!(prompt_fit_failure(&rt, &local, &msgs(500_000)).is_none());

        // BELOW the floor the claim is kept: the load cannot exceed the weights, so a small trained
        // capacity is real evidence — for sizing, never for refusal.
        rt.cache_window(
            &local.base_url,
            &local.model,
            WindowInfo {
                tokens: 2048,
                source: WindowSource::ModelsMeta,
            },
        );
        assert_eq!(local_prompt_ceiling(&rt, &local), Some(2048 - 512));
        assert_eq!(local_refusal_ceiling(&rt, &local), None);
    }

    #[test]
    fn a_proven_tiny_window_still_sizes_and_still_refuses() {
        // A PROVEN window at or below the reply reserve used to yield ceiling `None`, which every
        // consumer read as "no ceiling — send everything": the smallest servers, the ones a
        // head-cut hurts most, got the largest unguarded prompts. Now the reserve scales down and
        // both the sizing and the refusal stay armed.
        let rt = LocalRuntime::default();
        let local = arm();
        rt.cache_window(
            &local.base_url,
            &local.model,
            WindowInfo {
                tokens: 1024,
                source: WindowSource::LoadedModel,
            },
        );
        assert_eq!(
            local_prompt_ceiling(&rt, &local),
            Some(768),
            "a measured 1024-token window keeps three quarters for the prompt"
        );
        assert_eq!(local_refusal_ceiling(&rt, &local), Some(768));
        let failure = prompt_fit_failure(&rt, &local, &msgs(10_000))
            .expect("10k characters cannot fit a 1024-token window");
        assert_eq!(failure.kind, LocalFailKind::PromptTooLarge);
        assert!(
            failure.detail.contains("1024"),
            "the message names the real window, not one reconstructed from the ceiling: {}",
            failure.detail
        );
    }

    #[test]
    fn a_refused_prompt_reads_as_pm_s_doing_not_the_server_s() {
        let failure = LocalFailure {
            kind: LocalFailKind::PromptTooLarge,
            detail: "this one needs about 4000 tokens and the server is serving 4096".into(),
        };
        let err = local_failure_to_error(&failure, "llama3.2");
        let msg = err.to_string();
        assert!(
            msg.contains("PM didn't send it"),
            "the user must not read this as their server failing: {msg}"
        );
        assert!(msg.contains("4096"), "the numbers ride along: {msg}");
        assert_eq!(
            fail_kind_slug(&LocalFailKind::PromptTooLarge),
            "prompt_too_large"
        );
    }

    /// No sentence a failure of such a model ends in calls it local.
    #[test]
    fn no_failure_of_a_model_in_ollamas_cloud_calls_it_local() {
        for kind in [
            LocalFailKind::Refused,
            LocalFailKind::Timeout,
            LocalFailKind::ModelLoading,
            LocalFailKind::ServerError(500),
            LocalFailKind::MalformedStream,
            LocalFailKind::DegenerateStream,
            LocalFailKind::ReplyTooLarge,
            LocalFailKind::UnfinishedThought,
        ] {
            let failure = LocalFailure {
                kind,
                detail: String::new(),
            };
            let said = local_failure_to_error(&failure, "gpt-oss:120b-cloud").to_string();
            assert!(said.contains("your model in Ollama's cloud"), "{said}");
            assert!(!said.contains("local model"), "{said}");
        }
        let resting = cooldown_message(Duration::from_secs(9), "gpt-oss:120b-cloud");
        assert!(
            resting.starts_with("the server for your model in Ollama's cloud is resting"),
            "{resting}"
        );
        assert!(cooldown_message(Duration::ZERO, "llama3.2")
            .starts_with("the local model endpoint is temporarily unavailable"));
    }

    /// Thinking is not an answer: the two rows where no answer streamed and a cloud is configured
    /// fall back, and the shown thinking is dropped exactly when there was some. Nothing else does.
    #[test]
    fn only_an_answer_rules_out_the_cloud_and_shown_thinking_is_dropped_first() {
        use AfterLocalFailure::{FallBack, Surface};
        // (answered, shown_thinking, has_cloud) → what happens next.
        for (answered, shown_thinking, has_cloud, next) in [
            (false, false, false, Surface),
            (false, true, false, Surface),
            (true, false, false, Surface),
            (true, true, false, Surface),
            (
                false,
                false,
                true,
                FallBack {
                    drop_thinking: false,
                },
            ),
            // A failure mid-thought still falls back, and the thinking goes first.
            (
                false,
                true,
                true,
                FallBack {
                    drop_thinking: true,
                },
            ),
            // An answer has started: the reply is never silently reissued.
            (true, false, true, Surface),
            (true, true, true, Surface),
        ] {
            assert_eq!(
                after_local_failure(answered, shown_thinking, has_cloud),
                next,
                "answered={answered} shown_thinking={shown_thinking} has_cloud={has_cloud}"
            );
        }
    }

    #[test]
    fn only_a_proven_window_can_leave_no_room_to_think() {
        // PM never acts on its own conservative guess.
        assert!(!no_room_to_think(1_000_000, None));
        // 4096 proven: the thinking ceiling is 2048.
        assert!(!no_room_to_think(2000, Some(4096)));
        assert!(
            !no_room_to_think(2048, Some(4096)),
            "at the ceiling still fits"
        );
        assert!(no_room_to_think(2049, Some(4096)));
        // 32768 proven: 29696.
        assert!(!no_room_to_think(29_696, Some(32768)));
        assert!(no_room_to_think(29_697, Some(32768)));
    }

    #[test]
    fn a_thought_with_no_answer_reads_as_one_and_carries_its_hint() {
        assert_eq!(
            fail_kind_slug(&LocalFailKind::UnfinishedThought),
            "unfinished_thought"
        );
        let detail = openai_compat::ThoughtStop::TooLong.detail(true);
        let failure = LocalFailure {
            kind: LocalFailKind::UnfinishedThought,
            detail: detail.clone(),
        };
        let msg = local_failure_to_error(&failure, "llama3.2").to_string();
        assert_eq!(
            msg,
            format!("the local model thought but never answered ({detail})")
        );
        assert_eq!(
            msg,
            "the local model thought but never answered (it thought for 5 minutes without \
             starting its answer, so PM stopped it — turn off Thinking for a straight answer)"
        );
        // And the slug the FallbackStrip maps is the one a fell-back turn's `Fallback.reason` carries.
        assert_eq!(
            FallbackReason::HardFailure(LocalFailKind::UnfinishedThought).as_log_str(),
            "hard_failure:unfinished_thought"
        );
    }

    #[test]
    fn the_cloud_arm_hears_answers_only_and_never_an_empty_one() {
        let mut seen: Vec<String> = Vec::new();
        {
            let mut sink = |d: ChatDelta<'_>| match d {
                ChatDelta::Answer(t) => seen.push(format!("answer:{t}")),
                ChatDelta::Thinking(t) => seen.push(format!("thinking:{t}")),
                ChatDelta::Note(n) => seen.push(format!("note:{n:?}")),
                ChatDelta::Walked(_) => seen.push("walked".into()),
            };
            let mut on_token = answers_only(&mut sink);
            on_token("");
            on_token("Hi");
            on_token("");
            on_token(" there");
        }
        assert_eq!(seen, ["answer:Hi", "answer: there"]);
    }

    /// "Answered without thinking" is about the local model's window, so it goes out with the local
    /// model's answer and never ahead of a leg that fails first — the cloud's fallback reply would
    /// otherwise sit under it, beside the FallbackStrip that gives the real reason.
    #[test]
    fn the_no_room_note_waits_for_the_local_models_answer() {
        use openai_compat::StreamDelta;
        let run = |owes_no_room: bool, deltas: &[StreamDelta<'_>]| {
            let mut seen: Vec<String> = Vec::new();
            let mut sink = |d: ChatDelta<'_>| match d {
                ChatDelta::Answer(t) => seen.push(format!("answer:{t}")),
                ChatDelta::Thinking(t) => seen.push(format!("thinking:{t}")),
                ChatDelta::Note(n) => seen.push(format!("note:{n:?}")),
                ChatDelta::Walked(_) => seen.push("walked".into()),
            };
            let mut leg = LocalLeg {
                owes_no_room,
                ..LocalLeg::default()
            };
            for &d in deltas {
                leg.forward(d, &mut sink);
            }
            (seen, leg.answered, leg.shown_thinking)
        };

        // The local model answers: the note comes first, once, then the answer as it streams.
        let (seen, answered, _) = run(
            true,
            &[StreamDelta::Answer("Hi"), StreamDelta::Answer(" there")],
        );
        assert_eq!(seen, ["note:NoRoom", "answer:Hi", "answer: there"]);
        assert!(answered);

        // The leg fails before answering: nothing was said, and it falls back with no thinking to
        // drop — so the cloud's reply sits under no note at all.
        let (seen, answered, shown_thinking) = run(true, &[]);
        assert!(seen.is_empty(), "{seen:?}");
        assert_eq!(
            after_local_failure(answered, shown_thinking, true),
            AfterLocalFailure::FallBack {
                drop_thinking: false
            }
        );

        // No note owed: answers and thinking pass straight through, and the leg keeps count.
        let (seen, answered, shown_thinking) = run(
            false,
            &[StreamDelta::Thinking("Hmm."), StreamDelta::Answer("Hi")],
        );
        assert_eq!(seen, ["thinking:Hmm.", "answer:Hi"]);
        assert!(answered && shown_thinking);
    }

    #[test]
    fn an_unreadable_answer_is_not_reported_as_a_broken_stream() {
        // `probe()` and the non-streaming completion path both used `MalformedStream`, so a user
        // whose endpoint answered 200 with an unexpected body was told "the local model stream
        // ended unexpectedly" about a call with no stream in it — and the one diagnosable part,
        // the body, was dropped on the floor.
        let failure = LocalFailure {
            kind: LocalFailKind::UnrecognisedResponse,
            detail: "the endpoint answered but did not look like an OpenAI /v1/models list".into(),
        };
        let err = local_failure_to_error(&failure, "llama3.2");
        let msg = err.to_string();
        assert!(
            msg.contains("not in a shape PM recognises"),
            "should not claim a stream broke: {msg}"
        );
        assert!(!msg.contains("stream ended"), "{msg}");
        assert!(
            msg.contains("/v1/models list"),
            "the body is the whole diagnosis and must survive: {msg}"
        );
    }

    /// The byte-identical invariant made mechanical: with an EMPTY runtime context, the resolver's
    /// output must equal the raw preference for every (role, preference) pair — the power policy
    /// acts only through a populated context, so on mains routing is exactly a direct preference
    /// lookup. The same reasoning as making the IPC boundary enforced rather than merely documented
    /// (#432 items 1-3).
    #[test]
    fn resolve_provider_with_an_empty_context_is_a_direct_preference_lookup() {
        let ctx = RuntimeContext::default();
        for role in [Role::Chat, Role::Background] {
            for (pref, expected) in [
                (ProviderPref::Cloud, ProviderChoice::Cloud),
                (ProviderPref::Local, ProviderChoice::Local),
                (ProviderPref::LocalThenCloud, ProviderChoice::LocalThenCloud),
            ] {
                let prefs = RoutingPrefs::uniform(pref);
                assert_eq!(
                    resolve_provider(role, &prefs, &ctx),
                    expected,
                    "role {role:?} pref {pref:?} must route to {expected:?} with an empty context"
                );
            }
        }
    }

    /// A call-time endpoint refusal must not feed the dead-host circuit breaker. The host may be
    /// perfectly healthy — what changed is where its NAME points — so striking it would hand a
    /// rebound endpoint an escalating cooldown on top of the refusal, and would keep punishing it
    /// after DNS settled back. Both local arms therefore return from the refusal branch before any
    /// `rt.record`, and `local_ai::endpoint_refused_now` takes only a `&str` so it physically cannot
    /// reach the breaker.
    ///
    /// The second half is what makes the first non-vacuous: the same runtime, given the nearest
    /// wire failure (`Refused` — an endpoint that did not answer), DOES move. So "health unchanged"
    /// is a fact about the refusal path, not about an inert runtime.
    #[test]
    fn an_endpoint_refusal_records_no_circuit_breaker_strike() {
        let rt = crate::local_slot::LocalRuntime::default();
        let quiet = format!("{:?}", rt.health());
        assert!(rt.available(), "a fresh runtime is available");

        rt.record(CallOutcome::for_failure(&LocalFailKind::Refused));
        assert_ne!(
            format!("{:?}", rt.health()),
            quiet,
            "a wire failure IS a strike — so an unchanged health after a refusal is meaningful"
        );
    }

    /// The refusal reason is its own slug, never folded into the `hard_failure:` family, so nothing
    /// downstream (the usage log, the honesty strip) can read a policy refusal as a dead host.
    #[test]
    fn an_endpoint_refusal_logs_outside_the_hard_failure_family() {
        let slug = FallbackReason::EndpointRefused.as_log_str();
        assert_eq!(slug, "endpoint_refused");
        assert!(!slug.starts_with("hard_failure:"));
        assert_ne!(slug, FallbackReason::Cooldown.as_log_str());
    }

    /// The role dimension is independent of the pref dimension: `for_role` reads the right field.
    #[test]
    fn routing_prefs_reads_the_right_field_per_role() {
        let prefs = RoutingPrefs {
            chat: ProviderPref::Local,
            background: ProviderPref::Cloud,
            assistant: ProviderPref::Cloud,
            assistant_own: false,
            local_ai_on: true,
            emptied: Emptied {
                chat: false,
                background: true,
                assistant: true,
            },
            local_behind: Emptied::default(),
        };
        assert_eq!(prefs.for_role(Role::Chat), ProviderPref::Local);
        assert_eq!(prefs.for_role(Role::Background), ProviderPref::Cloud);
        assert!(!prefs.emptied(Role::Chat));
        assert!(prefs.emptied(Role::Background));
    }

    /// D7's "pick a model" state outlasts the switch: back on, a "Local, fall back to cloud" role
    /// whose model switching off emptied still has no model, and the cloud must not quietly take it
    /// over (the fall-through in `hydrate_local_then_cloud`). It is served as "Local only" until a
    /// model is picked: nothing answers, the status says so, and the message says to pick one. With
    /// a cloud key present and the battery moving roles, which are the cases a silent fallback
    /// would bill.
    #[test]
    fn back_on_a_role_the_switch_emptied_waits_for_a_model_and_never_takes_the_cloud() {
        use KeyPresence::*;
        let moved = RuntimeContext {
            battery_low: true,
            scope: PowerScope::BOTH,
            consent: Consent::BOTH,
            keep_local: false,
            ..RuntimeContext::default()
        };
        let compose =
            |role, prefs: &RoutingPrefs, ctx: &RuntimeContext, local: Option<LocalArm>| {
                match resolve_provider(role, prefs, ctx) {
                    ProviderChoice::Cloud => Some(RoutePlan::Cloud(cloud(&["a"]))),
                    ProviderChoice::Local => local.map(RoutePlan::LocalOnly),
                    c @ (ProviderChoice::LocalThenCloud | ProviderChoice::CloudForPower) => {
                        hydrate_local_then_cloud(
                            c == ProviderChoice::CloudForPower,
                            local,
                            Some(cloud(&["a"])),
                        )
                    }
                    ProviderChoice::LocalAiOff => None,
                }
            };
        for role in [Role::Chat, Role::Background] {
            let emptied = RoutingPrefs {
                emptied: Emptied {
                    chat: true,
                    background: true,
                    assistant: true,
                },
                ..RoutingPrefs::uniform(ProviderPref::LocalThenCloud)
            };
            for ctx in [RuntimeContext::default(), moved] {
                assert_eq!(
                    resolve_provider(role, &emptied, &ctx),
                    ProviderChoice::Local
                );
                assert!(
                    compose(role, &emptied, &ctx, None).is_none(),
                    "{role:?}: no model, so nothing answers, never the cloud"
                );
            }
            assert_eq!(emptied.served_pref(role), ProviderPref::Local);
            for key in [Present, Absent, Unreadable] {
                assert_eq!(
                    effective_route(emptied.served_pref(role), true, false, key, false),
                    EffectiveRoute::Nothing,
                    "the status says nothing answers {role:?}, without asking after the key"
                );
            }
            assert_eq!(
                no_provider_message_with(&emptied, role),
                crate::local_ai_switch::PICK_A_MODEL_MESSAGE
            );
            // "Local only" emptied is told the same; it never had a cloud arm to fall to.
            let local_only = RoutingPrefs {
                emptied: emptied.emptied,
                ..RoutingPrefs::uniform(ProviderPref::Local)
            };
            assert_eq!(
                no_provider_message_with(&local_only, role),
                crate::local_ai_switch::PICK_A_MODEL_MESSAGE
            );

            // A model picked clears the state, and the route is the real one again.
            let picked = RoutingPrefs::uniform(ProviderPref::LocalThenCloud);
            assert!(matches!(
                compose(role, &picked, &RuntimeContext::default(), Some(arm())),
                Some(RoutePlan::LocalThenCloud { .. })
            ));
            // Never emptied (a role routed this way before it had a model, as on main): the cloud
            // answers, which the Roles section says beside the choice.
            assert!(matches!(
                compose(role, &picked, &RuntimeContext::default(), None),
                Some(RoutePlan::Cloud(_))
            ));
            assert_eq!(
                no_provider_message_with(&picked, role),
                no_provider_message()
            );
            // A cloud role is not the switch's, emptied flag or not.
            let cloud_role = RoutingPrefs {
                emptied: emptied.emptied,
                ..RoutingPrefs::uniform(ProviderPref::Cloud)
            };
            assert_eq!(cloud_role.served_pref(role), ProviderPref::Cloud);
            assert_eq!(
                no_provider_message_with(&cloud_role, role),
                no_provider_message()
            );
        }
    }

    /// D7, Bobby's rule for switching Local AI off with a local model picked: "just empty it and
    /// stop ai and tell them to pick a model". Off, every role routed to a local model resolves to
    /// nothing — whatever the keys, the endpoint, the battery or the consent say — and never to the
    /// cloud; a cloud-routed role is untouched. Checked through the whole of `resolve`'s composition
    /// (the pure decision, then the hydration a real arm pair would get), with a local model
    /// selected AND a cloud key present, which is the case a silent fallback would bill.
    #[test]
    fn local_ai_off_with_a_local_model_selected_resolves_every_local_role_to_nothing() {
        use KeyPresence::*;
        let moved = RuntimeContext {
            battery_low: true,
            scope: PowerScope::BOTH,
            consent: Consent::BOTH,
            keep_local: false,
            ..RuntimeContext::default()
        };
        for role in [Role::Chat, Role::Background] {
            for pref in [ProviderPref::Local, ProviderPref::LocalThenCloud] {
                for ctx in [RuntimeContext::default(), moved] {
                    let prefs = RoutingPrefs {
                        local_ai_on: false,
                        ..RoutingPrefs::uniform(pref)
                    };
                    let choice = resolve_provider(role, &prefs, &ctx);
                    assert_eq!(choice, ProviderChoice::LocalAiOff, "{role:?} {pref:?}");
                    // What `resolve` builds for that choice: no arm at all, so no key is even read.
                    let plan: Option<RoutePlan> = match choice {
                        ProviderChoice::LocalAiOff => None,
                        other => panic!("{other:?} would hydrate an arm"),
                    };
                    assert!(plan.is_none());
                    for local_ready in [true, false] {
                        for key in [Present, Absent, Unreadable] {
                            assert_eq!(
                                effective_route(pref, false, local_ready, key, false),
                                EffectiveRoute::Nothing,
                                "the status must say nothing answers {role:?} {pref:?}"
                            );
                        }
                    }
                    assert_eq!(
                        no_provider_message_with(&prefs, role),
                        crate::local_ai_switch::LOCAL_AI_OFF_MESSAGE,
                        "and tell them to pick a model"
                    );
                }
            }
            // A cloud-routed role is not Local AI's to stop.
            let cloud = RoutingPrefs {
                local_ai_on: false,
                ..RoutingPrefs::uniform(ProviderPref::Cloud)
            };
            assert_eq!(
                resolve_provider(role, &cloud, &moved),
                ProviderChoice::Cloud
            );
            assert_eq!(
                effective_route(ProviderPref::Cloud, false, true, Present, false),
                EffectiveRoute::Cloud
            );
            assert_eq!(
                no_provider_message_with(&cloud, role),
                no_provider_message(),
                "a cloud role without a key is told to add one, not that Local AI is off"
            );
        }
    }

    /// The executor's half: every plan that exists only because Local AI was on is refused once it
    /// is off — the two local arms and the battery's stand-in for one — and a plain cloud plan never.
    #[test]
    fn only_a_plain_cloud_plan_runs_with_local_ai_off() {
        assert!(!RoutePlan::Cloud(cloud(&["a"])).needs_local_ai());
        assert!(RoutePlan::LocalOnly(arm()).needs_local_ai());
        assert!(RoutePlan::LocalThenCloud {
            local: arm(),
            cloud: cloud(&["a"]),
        }
        .needs_local_ai());
        assert!(RoutePlan::CloudForPower {
            cloud: cloud(&["a"]),
            displaced_local_model: "m".into(),
        }
        .needs_local_ai());

        let rt = crate::local_slot::LocalRuntime::default();
        assert!(local_ai_gate(&rt).is_err(), "a fresh runtime is off");
        rt.set_local_ai_on(true);
        assert!(local_ai_gate(&rt).is_ok());
        rt.set_local_ai_on(false);
        let refused = local_ai_gate(&rt).unwrap_err().to_string();
        assert!(
            refused.contains(crate::local_ai_switch::LOCAL_AI_OFF_MESSAGE),
            "{refused}"
        );
    }

    fn mem_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)",
            [],
        )
        .unwrap();
        conn
    }

    #[test]
    fn local_configured_requires_a_nonblank_base_url_and_the_roles_own_model() {
        for (role, other) in [
            (Role::Chat, Role::Background),
            (Role::Background, Role::Chat),
        ] {
            let conn = mem_conn();
            let key = local_model_keys(role).0;
            assert!(!local_configured(&conn, role).unwrap()); // nothing set
            db::set_setting(&conn, LOCAL_BASE_URL_KEY, "http://localhost:11434").unwrap();
            assert!(!local_configured(&conn, role).unwrap()); // base URL only
            db::set_setting(&conn, key, "   ").unwrap();
            assert!(!local_configured(&conn, role).unwrap()); // model present but blank
            db::set_setting(&conn, key, "llama3").unwrap();
            assert!(local_configured(&conn, role).unwrap()); // both present and non-blank
            assert!(!local_configured(&conn, other).unwrap()); // and it is this role's only

            // Local AI switched off is never ready, whatever is stored.
            db::set_bool(&conn, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, false).unwrap();
            assert!(!local_configured(&conn, role).unwrap());
        }
    }

    /// The command takes an `AppHandle`, which a test can't build, so its wiring is read instead.
    #[test]
    fn the_provider_status_asks_each_role_for_its_own_local_model() {
        let status = include_str!("settings.rs");
        assert!(status.contains("local_configured(&conn, Role::Chat)?"));
        assert!(status.contains("local_configured(&conn, Role::Background)?"));
    }

    #[test]
    fn parse_pref_defaults_absent_and_unknown_to_cloud() {
        assert_eq!(parse_pref(None), ProviderPref::Cloud);
        assert_eq!(parse_pref(Some("cloud".into())), ProviderPref::Cloud);
        assert_eq!(parse_pref(Some("nonsense".into())), ProviderPref::Cloud);
        assert_eq!(parse_pref(Some("local".into())), ProviderPref::Local);
        assert_eq!(
            parse_pref(Some("local-then-cloud".into())),
            ProviderPref::LocalThenCloud
        );
    }

    /// PM's own short question takes as little thinking as the model allows, whatever the chat's
    /// level, and as a background call (which is what switches Haiku's off). OpenRouter has no level.
    #[test]
    fn a_small_question_thinks_as_little_as_the_model_allows() {
        for (provider, model, level) in [
            (
                CloudProvider::Anthropic,
                "anthropic/claude-haiku-5-5",
                "low",
            ),
            (CloudProvider::OpenAi, "openai/gpt-6-luna", "none"),
            (
                CloudProvider::Gemini,
                "gemini/gemini-3.1-flash-lite",
                "minimal",
            ),
        ] {
            let mut arm = CloudArm::new(provider, Secret::from("k"), vec![model.into()]);
            arm.effort = Some("max".into());
            arm.role = Some(Role::Chat);
            let asked = for_a_small_question(&arm);
            assert_eq!(asked.effort.as_deref(), Some(level), "{model}");
            assert_eq!(asked.role, Some(Role::Background));
            assert_eq!(asked.models, arm.models);
        }
        let routed = CloudArm::new(
            CloudProvider::OpenRouter,
            Secret::from("k"),
            vec!["anthropic/claude-haiku-5-5".into()],
        );
        assert_eq!(for_a_small_question(&routed).effort, None);
    }

    #[test]
    fn primary_model_id_is_the_first_model() {
        let plan = RoutePlan::Cloud(CloudArm::new(
            CloudProvider::OpenRouter,
            Secret::from("k".to_string()),
            vec!["a/b".into(), "c/d".into()],
        ));
        assert_eq!(plan.primary_model_id(), "a/b");

        let empty = RoutePlan::Cloud(CloudArm::new(
            CloudProvider::OpenRouter,
            Secret::from("k".to_string()),
            vec![],
        ));
        assert_eq!(empty.primary_model_id(), "");
    }

    // ---- the On battery policy (#432) ----

    use crate::power::PowerReading;

    fn snap(state: PowerState, threshold: Option<u8>) -> PowerSnapshot {
        PowerSnapshot {
            reading: PowerReading::default(),
            state,
            threshold,
            moves_in: None,
            hold: None,
        }
    }

    fn yes(consent: bool) -> Consent {
        if consent {
            Consent::BOTH
        } else {
            Consent::NONE
        }
    }

    fn settings(threshold: u8, scope: PowerScope, consent: bool) -> PowerSettings {
        PowerSettings {
            threshold,
            scope,
            consent: yes(consent),
            ..PowerSettings::OFF
        }
    }

    fn low(scope: PowerScope, consent: bool, keep_local: bool) -> RuntimeContext {
        RuntimeContext {
            battery_low: true,
            scope,
            consent: yes(consent),
            keep_local,
            ..RuntimeContext::default()
        }
    }

    fn is_inert(ctx: &RuntimeContext) -> bool {
        !ctx.battery_low
            && ctx.scope == PowerScope::BOTH
            && ctx.consent == Consent::NONE
            && ctx.direct_consent == DirectConsent::NONE
            && ctx.providers == RoleProviders::OPENROUTER
            && !ctx.keep_local
    }

    fn cloud(models: &[&str]) -> CloudArm {
        CloudArm::new(
            CloudProvider::OpenRouter,
            Secret::from("k".to_string()),
            models.iter().map(|m| m.to_string()).collect(),
        )
    }

    #[test]
    fn r2_the_context_is_inert_unless_the_latch_and_the_store_agree() {
        let on = settings(60, PowerScope::CHAT, true);
        assert!(is_inert(&RuntimeContext::from_parts(
            &snap(PowerState::Battery, Some(60)),
            &on,
            true
        )));
        assert!(is_inert(&RuntimeContext::from_parts(
            &snap(PowerState::BatteryLow, Some(60)),
            &settings(0, PowerScope::CHAT, true),
            true
        )));
        // A vault switched mid-tick: the latch was computed on another store's threshold.
        assert!(is_inert(&RuntimeContext::from_parts(
            &snap(PowerState::BatteryLow, Some(60)),
            &settings(40, PowerScope::CHAT, true),
            true
        )));
        // A stale latch already reads as Mains.
        assert!(is_inert(&RuntimeContext::from_parts(
            &snap(PowerState::Mains, Some(60)),
            &on,
            false
        )));
        let ctx = RuntimeContext::from_parts(&snap(PowerState::BatteryLow, Some(60)), &on, true);
        assert!(ctx.battery_low);
        assert_eq!(ctx.scope, PowerScope::CHAT);
        assert_eq!(ctx.consent, Consent::BOTH);
        assert!(ctx.keep_local);
    }

    /// Settings whose Chat is on OpenAI, with the given yes on each row.
    fn chat_on_openai(openrouter_yes: Consent, openai_yes: Consent) -> PowerSettings {
        PowerSettings {
            threshold: 60,
            wait: crate::power::DEFAULT_WAIT,
            scope: PowerScope::BOTH,
            consent: openrouter_yes,
            direct_consent: openai_yes.as_scope().map_or(DirectConsent::NONE, |scope| {
                DirectConsent::NONE.with(CloudProvider::OpenAi, scope)
            }),
            providers: RoleProviders {
                chat: CloudProvider::OpenAi,
                background: CloudProvider::OpenRouter,
                assistant: CloudProvider::OpenRouter,
            },
        }
    }

    /// A yes given while a role was on OpenRouter does NOT cover the role after it moves to a
    /// provider with no zero data retention: the route is `NeedsConsent` again. The webview's wire
    /// is unchanged; only which stored row answers moves.
    #[test]
    fn consent_given_on_openrouter_does_not_cover_the_role_on_openai() {
        let snap = snap(PowerState::BatteryLow, Some(60));
        let prefs = RoutingPrefs::uniform(ProviderPref::LocalThenCloud);
        // OpenRouter's yes only (both roles). Chat is on OpenAI: not covered; Background still is.
        let ctx =
            RuntimeContext::from_parts(&snap, &chat_on_openai(Consent::BOTH, Consent::NONE), false);
        assert!(!ctx.consent_for(Role::Chat));
        assert!(ctx.consent_for(Role::Background));
        assert_eq!(
            power_route(Role::Chat, &ctx, None),
            PowerRoute::NeedsConsent
        );
        assert_eq!(power_route(Role::Background, &ctx, None), PowerRoute::Cloud);
        assert_ne!(
            resolve_provider(Role::Chat, &prefs, &ctx),
            ProviderChoice::CloudForPower,
            "the policy must not move a role to a provider nobody agreed to"
        );
        assert_eq!(
            resolve_provider(Role::Background, &prefs, &ctx),
            ProviderChoice::CloudForPower
        );
    }

    /// A yes recorded for OpenAI covers the role that is on OpenAI, and only that role.
    #[test]
    fn consent_recorded_for_openai_covers_that_role_only() {
        let snap = snap(PowerState::BatteryLow, Some(60));
        let only_chat = PowerSettings {
            direct_consent: DirectConsent::NONE.with(CloudProvider::OpenAi, PowerScope::CHAT),
            ..chat_on_openai(Consent::NONE, Consent::NONE)
        };
        let ctx = RuntimeContext::from_parts(&snap, &only_chat, false);
        assert!(ctx.consent_for(Role::Chat));
        assert!(
            !ctx.consent_for(Role::Background),
            "Background is on OpenRouter, which has no yes"
        );
        assert!(ctx.moves(Role::Chat));
        assert!(!ctx.moves(Role::Background));
        // And the status says the same thing the gateway does.
        assert_eq!(
            only_chat.effective_consent(),
            Consent {
                chat: true,
                background: false,
                assistant: false,
            }
        );
    }

    /// A direct arm is only ever built on a route that reaches the cloud. With Local AI off or a
    /// "Local only" role, `resolve_provider` never returns a cloud choice, whatever provider the role
    /// is on and however much consent is stored, so `resolve` never reaches `cloud_arm`.
    #[test]
    fn a_direct_role_behind_local_ai_off_or_local_only_never_builds_a_cloud_arm() {
        let snap = snap(PowerState::BatteryLow, Some(60));
        let ctx =
            RuntimeContext::from_parts(&snap, &chat_on_openai(Consent::BOTH, Consent::BOTH), false);
        let mut off = RoutingPrefs::uniform(ProviderPref::LocalThenCloud);
        off.local_ai_on = false;
        assert_eq!(
            resolve_provider(Role::Chat, &off, &ctx),
            ProviderChoice::LocalAiOff
        );
        off.chat = ProviderPref::Local;
        assert_eq!(
            resolve_provider(Role::Chat, &off, &ctx),
            ProviderChoice::LocalAiOff
        );
        let local = RoutingPrefs::uniform(ProviderPref::Local);
        assert_eq!(
            resolve_provider(Role::Chat, &local, &ctx),
            ProviderChoice::Local
        );
        // And `resolve_in` reads the local arm, and so builds anything at all for a list with a Local
        // row, only while Local AI is on; the planner then stops such a role BEFORE it asks for a
        // single key (`a_local_row_with_local_ai_off_stops_the_role_and_no_cloud_row_is_tried`).
        let live = include_str!("llm_gateway.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        let resolve = live
            .split("fn resolve_in(app: &AppHandle")
            .nth(1)
            .and_then(|r| r.split("\n}\n").next())
            .expect("resolve_in");
        assert!(resolve.contains("has_local && prefs.local_ai_on"));
        assert!(resolve.contains("list_plan::plan("));
    }

    #[test]
    fn r3_on_a_low_battery_only_local_then_cloud_moves() {
        let ctx = low(PowerScope::BOTH, true, false);
        for role in [Role::Chat, Role::Background] {
            for (pref, expected) in [
                (ProviderPref::Cloud, ProviderChoice::Cloud),
                (ProviderPref::Local, ProviderChoice::Local),
                (ProviderPref::LocalThenCloud, ProviderChoice::CloudForPower),
            ] {
                assert_eq!(
                    resolve_provider(role, &RoutingPrefs::uniform(pref), &ctx),
                    expected,
                    "{role:?} {pref:?}"
                );
            }
        }
    }

    #[test]
    fn r4_r5_the_scope_picks_the_role() {
        let prefs = RoutingPrefs::uniform(ProviderPref::LocalThenCloud);
        let chat = low(PowerScope::CHAT, true, false);
        assert_eq!(
            resolve_provider(Role::Chat, &prefs, &chat),
            ProviderChoice::CloudForPower
        );
        assert_eq!(
            resolve_provider(Role::Background, &prefs, &chat),
            ProviderChoice::LocalThenCloud
        );
        let background = low(PowerScope::BACKGROUND, true, false);
        assert_eq!(
            resolve_provider(Role::Background, &prefs, &background),
            ProviderChoice::CloudForPower
        );
        assert_eq!(
            resolve_provider(Role::Chat, &prefs, &background),
            ProviderChoice::LocalThenCloud
        );
    }

    #[test]
    fn a_yes_about_one_role_never_moves_the_other() {
        // Asked while only background could move, the user said yes to background work. Chat
        // becoming movable later (a key added, its routing changed, the scope widened) must be asked
        // about, not carried in on the earlier answer.
        let prefs = RoutingPrefs::uniform(ProviderPref::LocalThenCloud);
        let ctx = RuntimeContext {
            battery_low: true,
            scope: PowerScope::BOTH,
            consent: Consent::NONE.with(PowerScope::BACKGROUND),
            keep_local: false,
            ..RuntimeContext::default()
        };
        assert_eq!(
            resolve_provider(Role::Background, &prefs, &ctx),
            ProviderChoice::CloudForPower
        );
        assert_eq!(
            resolve_provider(Role::Chat, &prefs, &ctx),
            ProviderChoice::LocalThenCloud
        );
        assert_eq!(
            power_route(Role::Chat, &ctx, None),
            PowerRoute::NeedsConsent
        );
        assert_eq!(power_route(Role::Background, &ctx, None), PowerRoute::Cloud);
    }

    /// A stored list whose this-computer row sits BELOW a cloud row reads as the cloud role it is
    /// while that row cannot run (Local AI off, or waiting for a model): not stopped, not asking for
    /// a model, served as cloud. And the policy never moves it, on or off, because the planner moves
    /// only a Local HEAD. A Local head keeps every old answer.
    #[test]
    fn a_local_row_below_a_cloud_row_is_a_cloud_role_while_it_cannot_run() {
        let moving = RuntimeContext {
            battery_low: true,
            scope: PowerScope::BOTH,
            consent: Consent::NONE
                .with(PowerScope::CHAT)
                .with(PowerScope::BACKGROUND),
            keep_local: false,
            ..RuntimeContext::default()
        };
        let mut behind = RoutingPrefs::uniform(ProviderPref::LocalThenCloud);
        behind.local_behind = Emptied {
            chat: true,
            background: true,
            assistant: true,
        };
        let inert = RuntimeContext::default();
        for role in [Role::Chat, Role::Background] {
            // Off: the rows above answer.
            behind.local_ai_on = false;
            assert_eq!(
                resolve_provider(role, &behind, &inert),
                ProviderChoice::Cloud
            );
            assert_eq!(behind.served_pref(role), ProviderPref::Cloud);
            // Waiting for a model (on, emptied): the same.
            behind.local_ai_on = true;
            behind.emptied = Emptied {
                chat: true,
                background: true,
                assistant: true,
            };
            assert_eq!(
                resolve_provider(role, &behind, &inert),
                ProviderChoice::Cloud
            );
            assert_eq!(behind.served_pref(role), ProviderPref::Cloud);
            behind.emptied = Emptied::default();
            // On and ready: still the old local-then-cloud reading, but never moved by the policy.
            assert_eq!(
                resolve_provider(role, &behind, &inert),
                ProviderChoice::LocalThenCloud
            );
            assert_eq!(
                resolve_provider(role, &behind, &moving),
                ProviderChoice::LocalThenCloud,
                "{role:?}: the policy moves only a Local head"
            );
            // A Local HEAD (nothing behind) keeps every old answer.
            let mut head = RoutingPrefs::uniform(ProviderPref::LocalThenCloud);
            assert_eq!(
                resolve_provider(role, &head, &moving),
                ProviderChoice::CloudForPower
            );
            head.local_ai_on = false;
            assert_eq!(
                resolve_provider(role, &head, &inert),
                ProviderChoice::LocalAiOff
            );
        }
    }

    #[test]
    fn r6_r7_no_consent_or_the_override_keeps_it_local() {
        let prefs = RoutingPrefs::uniform(ProviderPref::LocalThenCloud);
        for ctx in [
            low(PowerScope::BOTH, false, false),
            low(PowerScope::BOTH, true, true),
        ] {
            for role in [Role::Chat, Role::Background] {
                assert_eq!(
                    resolve_provider(role, &prefs, &ctx),
                    ProviderChoice::LocalThenCloud
                );
            }
        }
    }

    #[test]
    fn r8_power_blocked_reports_in_the_copys_order() {
        use KeyPresence::*;
        for local_ready in [true, false] {
            for key in [Present, Absent, Unreadable] {
                assert_eq!(
                    power_blocked(ProviderPref::Cloud, local_ready, key, false),
                    Some(PowerBlocked::CloudRouting)
                );
            }
        }
        assert_eq!(
            power_blocked(ProviderPref::LocalThenCloud, false, Present, false),
            Some(PowerBlocked::NoLocalModel)
        );
        assert_eq!(
            power_blocked(ProviderPref::LocalThenCloud, true, Absent, false),
            Some(PowerBlocked::NoKey)
        );
        assert_eq!(
            power_blocked(ProviderPref::LocalThenCloud, true, Unreadable, false),
            Some(PowerBlocked::KeyUnreadable)
        );
        assert_eq!(
            power_blocked(ProviderPref::Local, true, Present, false),
            Some(PowerBlocked::LocalOnly)
        );
        assert_eq!(
            power_blocked(ProviderPref::Local, true, Absent, false),
            Some(PowerBlocked::NoKey),
            "a keyless Local only user gets the keyless copy"
        );
        assert_eq!(
            power_blocked(ProviderPref::LocalThenCloud, true, Present, false),
            None
        );
    }

    /// A role whose cloud provider is paused is never one the policy can move (it would fail every
    /// call), but a role that can't move for another reason keeps that reason.
    #[test]
    fn a_paused_provider_blocks_the_policy_after_every_other_reason() {
        use KeyPresence::*;
        assert_eq!(
            power_blocked(ProviderPref::LocalThenCloud, true, Present, true),
            Some(PowerBlocked::Paused)
        );
        assert_eq!(
            power_blocked(ProviderPref::Cloud, true, Present, true),
            Some(PowerBlocked::CloudRouting)
        );
        assert_eq!(
            power_blocked(ProviderPref::LocalThenCloud, false, Present, true),
            Some(PowerBlocked::NoLocalModel)
        );
        assert_eq!(
            power_blocked(ProviderPref::LocalThenCloud, true, Absent, true),
            Some(PowerBlocked::NoKey)
        );
        assert_eq!(
            power_blocked(ProviderPref::Local, true, Present, true),
            Some(PowerBlocked::LocalOnly)
        );
    }

    #[test]
    fn r9_power_route_rows() {
        let r = Role::Chat;
        assert_eq!(
            power_route(
                r,
                &low(PowerScope::BOTH, true, false),
                Some(PowerBlocked::NoKey)
            ),
            PowerRoute::Unchanged
        );
        assert_eq!(
            power_route(r, &RuntimeContext::default(), None),
            PowerRoute::Unchanged
        );
        assert_eq!(
            power_route(r, &low(PowerScope::BACKGROUND, true, false), None),
            PowerRoute::Unchanged
        );
        assert_eq!(
            power_route(r, &low(PowerScope::BOTH, false, true), None),
            PowerRoute::KeptLocal
        );
        assert_eq!(
            power_route(r, &low(PowerScope::BOTH, false, false), None),
            PowerRoute::NeedsConsent
        );
        assert_eq!(
            power_route(r, &low(PowerScope::BOTH, true, false), None),
            PowerRoute::Cloud
        );
    }

    /// The status and routing must never disagree: across every combination, the status says
    /// "cloud" exactly when `resolve_provider` would move the role AND `resolve` would find both arms
    /// to hydrate.
    #[test]
    fn r10_the_status_says_cloud_exactly_when_routing_moves_the_role() {
        use KeyPresence::*;
        for role in [Role::Chat, Role::Background] {
            for pref in [
                ProviderPref::Cloud,
                ProviderPref::Local,
                ProviderPref::LocalThenCloud,
            ] {
                for local_ready in [true, false] {
                    for key in [Present, Absent, Unreadable] {
                        for battery_low in [true, false] {
                            for scope in
                                [PowerScope::CHAT, PowerScope::BACKGROUND, PowerScope::BOTH]
                            {
                                for consent in [
                                    Consent::BOTH,
                                    Consent::NONE,
                                    Consent::NONE.with(PowerScope::CHAT),
                                    Consent::NONE.with(PowerScope::BACKGROUND),
                                ] {
                                    for keep_local in [true, false] {
                                        let ctx = RuntimeContext {
                                            battery_low,
                                            scope,
                                            consent,
                                            keep_local,
                                            ..RuntimeContext::default()
                                        };
                                        let status = power_route(
                                            role,
                                            &ctx,
                                            power_blocked(pref, local_ready, key, false),
                                        ) == PowerRoute::Cloud;
                                        let routed = resolve_provider(
                                            role,
                                            &RoutingPrefs::uniform(pref),
                                            &ctx,
                                        ) == ProviderChoice::CloudForPower
                                            && local_ready
                                            && key == Present;
                                        assert_eq!(
                                            status, routed,
                                            "{role:?} {pref:?} ready={local_ready} {key:?} {ctx:?}"
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// The On battery policy never moves a role onto a provider the send seam would refuse: the
    /// status says such a role stays local, so `resolve` must ask the same question of the cloud arm
    /// it hydrated before it lets the policy substitute it.
    #[test]
    fn resolve_never_lets_the_policy_move_a_role_onto_a_paused_arm() {
        let live = include_str!("llm_gateway.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        let at = live.find("fn resolve_in(app: &AppHandle").unwrap();
        let body = &live[at..live[at..].find("\n}\n").unwrap() + at];
        assert!(
            body.contains("let power_ok = |arm: &CloudArm|")
                && body.contains("!crate::direct_providers::arm_paused(arm)"),
            "resolve must drop the power substitution for a paused cloud arm"
        );
        // And for one the person's daily limit has paused: the send seam refuses it too.
        assert!(
            body.contains("!crate::daily_limit::is_paused(app, arm.provider)"),
            "resolve must drop the power substitution for a limit-paused cloud arm"
        );
        // The planner asks it before it lets the policy substitute (a golden test pins the effect).
        let plan = include_str!("list_plan.rs");
        assert!(plan.contains("Rung::Cloud(a) if power_ok(a)"));
    }

    /// A free note a call left in memory must reach the stored row (and forget a paid-time On battery
    /// yes) before `resolve` reads the consent, or one more plan would send under the stale yes.
    #[test]
    fn resolve_writes_learned_tiers_before_it_reads_the_consent() {
        let live = include_str!("llm_gateway.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        let at = live.find("fn resolve_in(app: &AppHandle").unwrap();
        let body = &live[at..live[at..].find("\n}\n").unwrap() + at];
        let seen = body
            .find("crate::direct_providers::apply_seen(&conn)")
            .expect("resolve must write learned tiers");
        let consent = body.find("RuntimeContext::current(").unwrap();
        assert!(
            seen < consent,
            "apply_seen must run before the consent is read"
        );
    }

    /// A direct arm carries the role it was built for. Anthropic's request body reads it: Haiku's
    /// thinking is switched off only for Background at Low. If the planner ever dropped it, Haiku's
    /// background calls would silently keep thinking on and bill more, with nothing looking broken.
    /// The text is searched with its comments stripped, so a remark can't stand in for the field.
    /// (The arm is built in `list_plan::plan` now; the golden plan test also compares the role.)
    #[test]
    fn the_direct_arm_is_built_with_its_role() {
        let live = include_str!("list_plan.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        let sig = "pub(crate) fn plan(";
        let at = live.find(sig).expect("the planner");
        let body = &live[at..];
        let code: String = body
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        let literal = code
            .split("CloudArm {")
            .nth(1)
            .expect("the direct arm's struct literal");
        let literal = &literal[..literal.find('}').unwrap()];
        assert!(
            literal.contains(concat!("role: Some(", "role)")),
            "cloud_arm's direct arm must carry role: Some(role)"
        );
    }

    #[test]
    fn effective_route_is_the_plan_resolve_would_build() {
        // The status's route sentence must be the route, not a reading of the preference. So every
        // row of `effective_route` is checked against what `resolve` actually composes — the pure
        // `resolve_provider`, then the arm hydration with dummy arms standing in for a configured
        // endpoint and a stored key.
        use KeyPresence::*;
        let moved_ctx = RuntimeContext {
            battery_low: true,
            scope: PowerScope::BOTH,
            consent: Consent::BOTH,
            keep_local: false,
            ..RuntimeContext::default()
        };
        for role in [Role::Chat, Role::Background] {
            for pref in [
                ProviderPref::Cloud,
                ProviderPref::Local,
                ProviderPref::LocalThenCloud,
            ] {
                // `emptied`: a role switching Local AI off emptied, whose status reads it by the
                // preference it is served by.
                for (on, emptied) in [(true, false), (true, true), (false, false), (false, true)] {
                    for local_ready in [true, false] {
                        for key in [Present, Absent] {
                            for moved in [true, false] {
                                let ctx = if moved {
                                    moved_ctx
                                } else {
                                    RuntimeContext::default()
                                };
                                assert_eq!(ctx.moves(role), moved);
                                let local = local_ready.then(arm);
                                let cloud_arm = (key == Present).then(|| cloud(&["a"]));
                                let prefs = RoutingPrefs {
                                    local_ai_on: on,
                                    emptied: Emptied {
                                        chat: emptied,
                                        background: emptied,
                                        assistant: emptied,
                                    },
                                    ..RoutingPrefs::uniform(pref)
                                };
                                let choice = resolve_provider(role, &prefs, &ctx);
                                let plan = match choice {
                                    ProviderChoice::Cloud => cloud_arm.map(RoutePlan::Cloud),
                                    ProviderChoice::Local => local.map(RoutePlan::LocalOnly),
                                    ProviderChoice::LocalThenCloud
                                    | ProviderChoice::CloudForPower => hydrate_local_then_cloud(
                                        choice == ProviderChoice::CloudForPower,
                                        local,
                                        cloud_arm,
                                    ),
                                    ProviderChoice::LocalAiOff => None,
                                };
                                let built = match plan {
                                    None => EffectiveRoute::Nothing,
                                    Some(RoutePlan::Cloud(_)) => EffectiveRoute::Cloud,
                                    Some(RoutePlan::LocalOnly(_)) => EffectiveRoute::LocalOnly,
                                    Some(RoutePlan::LocalThenCloud { .. }) => {
                                        EffectiveRoute::LocalThenCloud
                                    }
                                    Some(RoutePlan::CloudForPower { .. }) => {
                                        EffectiveRoute::CloudForPower
                                    }
                                };
                                assert_eq!(
                                    effective_route(
                                        prefs.served_pref(role),
                                        on,
                                        local_ready,
                                        key,
                                        moved
                                    ),
                                    built,
                                    "{role:?} {pref:?} on={on} emptied={emptied} \
                                     ready={local_ready} {key:?} moved={moved}"
                                );
                            }
                        }
                    }
                }
            }
        }

        // An unreadable store: `resolve` errors hydrating the cloud arm, so the status cannot say
        // where the role goes — except "Local only", which never reads a key, and any local role
        // while Local AI is off, which reads nothing at all.
        for local_ready in [true, false] {
            for moved in [true, false] {
                assert_eq!(
                    effective_route(ProviderPref::Cloud, true, local_ready, Unreadable, moved),
                    EffectiveRoute::Unknown
                );
                assert_eq!(
                    effective_route(
                        ProviderPref::LocalThenCloud,
                        true,
                        local_ready,
                        Unreadable,
                        moved
                    ),
                    EffectiveRoute::Unknown
                );
                assert_eq!(
                    effective_route(ProviderPref::Local, true, local_ready, Unreadable, moved),
                    if local_ready {
                        EffectiveRoute::LocalOnly
                    } else {
                        EffectiveRoute::Nothing
                    }
                );
                assert_eq!(
                    effective_route(ProviderPref::Cloud, false, local_ready, Unreadable, moved),
                    EffectiveRoute::Unknown
                );
                for pref in [ProviderPref::Local, ProviderPref::LocalThenCloud] {
                    assert_eq!(
                        effective_route(pref, false, local_ready, Unreadable, moved),
                        EffectiveRoute::Nothing
                    );
                }
            }
        }
    }

    #[test]
    fn r11_hydration_substitutes_only_a_both_arms_pair() {
        match hydrate_local_then_cloud(
            true,
            Some(LocalArm {
                role: Role::Chat,
                model: "gemma".into(),
                ..arm()
            }),
            Some(cloud(&["a", "b"])),
        ) {
            Some(RoutePlan::CloudForPower {
                cloud,
                displaced_local_model,
            }) => {
                assert_eq!(cloud.models, vec!["a".to_string(), "b".to_string()]);
                assert_eq!(displaced_local_model, "gemma");
            }
            _ => panic!("a power route with both arms is CloudForPower"),
        }
        assert!(matches!(
            hydrate_local_then_cloud(false, Some(arm()), Some(cloud(&["a"]))),
            Some(RoutePlan::LocalThenCloud { .. })
        ));
        assert!(matches!(
            hydrate_local_then_cloud(true, Some(arm()), None),
            Some(RoutePlan::LocalOnly(_))
        ));
        assert!(matches!(
            hydrate_local_then_cloud(true, None, Some(cloud(&["a"]))),
            Some(RoutePlan::Cloud(_))
        ));
        assert!(hydrate_local_then_cloud(true, None, None).is_none());
    }

    #[test]
    fn r12_a_power_plan_is_a_cloud_plan_for_attribution_and_sizing() {
        let plan = RoutePlan::CloudForPower {
            cloud: cloud(&["a", "b"]),
            displaced_local_model: "gemma".into(),
        };
        assert_eq!(plan.primary_model_id(), "a");
        assert_eq!(plan.models(), ["a".to_string(), "b".to_string()]);
        assert!(plan.is_power_routed());
        assert!(sizing_arm(&plan).is_none(), "sized like any cloud route");
        assert!(!RoutePlan::LocalThenCloud {
            local: arm(),
            cloud: cloud(&["a"])
        }
        .is_power_routed());
        assert!(sizing_arm(&RoutePlan::LocalOnly(arm())).is_some());
    }

    #[test]
    fn r13_a_power_route_is_never_a_failure() {
        let meta = CallMeta::cloud_fallback(
            std::time::Duration::from_millis(5),
            CloudProvider::OpenRouter,
            FallbackReason::PowerPolicy,
            "gemma".into(),
        );
        assert!(meta.failure_fallback().is_none());
        assert!(meta.power_routed());
        let slug = meta.fallback.as_ref().unwrap().as_log_str();
        assert_eq!(slug, "power_policy");
        assert!(!slug.starts_with("hard_failure:"));

        let failed = CallMeta::cloud_fallback(
            std::time::Duration::from_millis(5),
            CloudProvider::OpenRouter,
            FallbackReason::HardFailure(LocalFailKind::Timeout),
            "gemma".into(),
        );
        assert!(failed.failure_fallback().is_some());
        assert!(!failed.power_routed());
    }

    /// The wire spelling the TypeScript mirror (`types.ts`) is written against.
    #[test]
    fn the_power_enums_serialize_as_the_frontend_mirrors_them() {
        let json = |v: serde_json::Value| v.as_str().unwrap().to_string();
        for (route, wire) in [
            (PowerRoute::Unchanged, "unchanged"),
            (PowerRoute::NeedsConsent, "needs_consent"),
            (PowerRoute::KeptLocal, "kept_local"),
            (PowerRoute::Cloud, "cloud"),
        ] {
            assert_eq!(json(serde_json::to_value(route).unwrap()), wire);
        }
        for (blocked, wire) in [
            (PowerBlocked::CloudRouting, "cloud_routing"),
            (PowerBlocked::NoLocalModel, "no_local_model"),
            (PowerBlocked::NoKey, "no_key"),
            (PowerBlocked::KeyUnreadable, "key_unreadable"),
            (PowerBlocked::LocalOnly, "local_only"),
            (PowerBlocked::Paused, "paused"),
            (PowerBlocked::LimitReached, "limit_reached"),
        ] {
            assert_eq!(json(serde_json::to_value(blocked).unwrap()), wire);
        }
        for (route, wire) in [
            (EffectiveRoute::Cloud, "cloud"),
            (EffectiveRoute::LocalOnly, "local_only"),
            (EffectiveRoute::LocalThenCloud, "local_then_cloud"),
            (EffectiveRoute::CloudThenLocal, "cloud_then_local"),
            (EffectiveRoute::CloudForPower, "cloud_for_power"),
            (EffectiveRoute::Nothing, "nothing"),
            (EffectiveRoute::Unknown, "unknown"),
        ] {
            assert_eq!(json(serde_json::to_value(route).unwrap()), wire);
        }
        for (key, wire) in [
            (KeyPresence::Present, "present"),
            (KeyPresence::Absent, "absent"),
            (KeyPresence::Unreadable, "unreadable"),
        ] {
            assert_eq!(json(serde_json::to_value(key).unwrap()), wire);
        }
    }

    #[test]
    fn r14_a_failed_power_route_names_the_override() {
        let hint = power_routed_hint("llama3.2");
        let msg = power_route_error(Error::Other("x".into()), &hint).to_string();
        assert!(msg.contains('x'));
        assert!(msg.contains(POWER_ROUTED_FAILED_HINT));
        assert!(msg.contains("Move back now"));
    }

    /// A model in Ollama's cloud is not called local.
    #[test]
    fn the_power_hint_never_calls_a_model_in_ollamas_cloud_local() {
        let moved = power_routed_hint("gpt-oss:120b-cloud");
        assert!(
            moved.contains("To use your model in Ollama's cloud instead"),
            "{moved}"
        );
        let other = power_routed_hint("llama3.2");
        assert!(other.contains("To use your local model instead"), "{other}");
    }

    /// A list's own walk and skip are failure-family notices of their own: kept apart from a local
    /// failure and from the power policy (which is never a failure), with their own log tokens.
    #[test]
    fn a_lists_walk_and_skip_are_kept_apart_from_the_power_policy() {
        use crate::error::{FailureClass, SkipReason};
        assert_eq!(
            FallbackReason::ListWalk(FailureClass::NoCredit).as_log_str(),
            "list_no_credit"
        );
        assert_eq!(
            FallbackReason::ListWalk(FailureClass::Busy).as_log_str(),
            "list_busy"
        );
        assert_eq!(
            FallbackReason::ListSkip(SkipReason::Paused).as_log_str(),
            "list_skip_paused"
        );
        assert_eq!(
            FallbackReason::ListSkip(SkipReason::NoKey).as_log_str(),
            "list_skip_no_key"
        );
        assert_eq!(
            FallbackReason::ListSkip(SkipReason::Down(FailureClass::KeyBad)).as_log_str(),
            "list_skip_down"
        );
        let meta = |reason| CallMeta {
            fallback: Some(reason),
            ..CallMeta::cloud(std::time::Duration::ZERO, CloudProvider::Gemini)
        };
        // Both are shown in the strip (failure family) and neither is a power route.
        for reason in [
            FallbackReason::ListWalk(FailureClass::Busy),
            FallbackReason::ListSkip(SkipReason::NoKey),
        ] {
            let m = meta(reason);
            assert!(m.failure_fallback().is_some());
            assert!(!m.power_routed());
        }
        let power = meta(FallbackReason::PowerPolicy);
        assert!(power.failure_fallback().is_none());
        assert!(power.power_routed());
    }

    /// EVERY caller that is not a mod asks for the person's own plan ([`resolve_plan`]); [`resolve`]
    /// is the mod-facing one and its return type cannot hold a ladder. A second user of `resolve`
    /// would hand a person a mod's cut of their list.
    #[test]
    fn only_a_mod_asks_for_the_mod_facing_plan() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        let needle = concat!("llm_gateway", "::resolve(");
        let import_one = concat!("llm_gateway", "::resolve;");
        let import_as = concat!("llm_gateway", "::resolve as");
        let import_group = concat!("llm_gateway", "::{");
        let mut users = Vec::new();
        for file in files {
            let rel = file
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            // Files that are only tests may name it in their own scans.
            if rel.ends_with("_tests.rs") || rel.ends_with("test_support.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            // Only live code counts: cut at the test MODULE (not at the first `#[cfg(test)]`, which
            // can sit on an early test-only item and hide everything after it).
            let live = text.split("#[cfg(test)]\nmod ").next().unwrap();
            // Called by its path, or imported (alone, renamed, or inside a braced group), which would
            // dodge the path needle: `use crate::llm_gateway::{resolve, ..}; resolve(&app, role)`.
            let groups = live.match_indices(import_group).any(|(at, _)| {
                live[at..]
                    .split('}')
                    .next()
                    .unwrap_or_default()
                    .split(|c: char| !(c.is_alphanumeric() || c == '_'))
                    .any(|tok| tok == "resolve")
            });
            if live.contains(needle)
                || live.contains(import_one)
                || live.contains(import_as)
                || groups
            {
                users.push(rel);
            }
        }
        assert_eq!(
            users,
            ["mods/api/ai.rs"],
            "who asks for the mod-facing plan"
        );
        // And it cannot return a ladder: the type says so.
        let live = include_str!("llm_gateway.rs")
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap();
        assert!(live
            .contains("pub fn resolve(app: &AppHandle, role: Role) -> Result<Option<RoutePlan>>"));
        assert!(live
            .contains("pub fn resolve_plan(app: &AppHandle, role: Role) -> Result<Option<Plan>>"));
    }

    fn temp_conn() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let pass = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let conn = db::open(&dir.path().join("t.sqlite"), pass).unwrap();
        (dir, conn)
    }

    fn write_list(conn: &Connection, role: Role, entries: &[crate::route::Entry]) {
        db::set_setting(
            conn,
            crate::route::route_key(role),
            &crate::route::to_json(entries).unwrap(),
        )
        .unwrap();
    }

    /// A stored list can hold a row naming Anthropic's Mythos, which the not-working card must never
    /// offer as "OpenRouter": it offers the next one, or nothing.
    #[test]
    fn the_openrouter_way_out_is_never_a_mythos_model() {
        let (_d, conn) = temp_conn();
        let mythos = or_entry("anthropic/claude-mythos-5-2");
        write_list(&conn, Role::Chat, &[mythos.clone(), or_entry("v/a")]);
        assert_eq!(
            first_offerable_openrouter(&conn, Role::Chat),
            Some("v/a".into())
        );
        write_list(&conn, Role::Chat, &[mythos]);
        assert_eq!(first_offerable_openrouter(&conn, Role::Chat), None);
    }

    fn claude_entry() -> crate::route::Entry {
        let m = crate::direct_models::default_for(CloudProvider::Anthropic, Role::Chat).unwrap();
        crate::route::Entry::Cloud {
            provider: CloudProvider::Anthropic,
            model: m.id.clone(),
            effort: None,
        }
    }

    fn or_entry(m: &str) -> crate::route::Entry {
        crate::route::Entry::Cloud {
            provider: CloudProvider::OpenRouter,
            model: m.into(),
            effort: None,
        }
    }

    /// Ready means ANY cloud row of the list can be reached: every provider the list names that is
    /// turned on, in its order, each once. A provider that is off does not count (its key is never
    /// asked about), a list with no cloud row reaches none, and a list nobody has edited reads as the
    /// role's own provider whatever its routing, exactly as before lists.
    #[test]
    fn readiness_reads_every_cloud_row_of_the_list() {
        let (_d, conn) = temp_conn();
        // Nothing stored: the role's provider (OpenRouter), and the first row's provider is the same.
        assert_eq!(
            providers_in(&conn, Role::Chat).unwrap(),
            [CloudProvider::OpenRouter]
        );
        assert_eq!(
            first_cloud_provider(&conn, Role::Chat).unwrap(),
            CloudProvider::OpenRouter
        );
        // A list nobody edited whose routing is local only still reads as the provider setting.
        db::set_setting(&conn, CHAT_ROUTING_KEY, "local").unwrap();
        db::set_setting(&conn, CHAT_CLOUD_PROVIDER_KEY, "anthropic").unwrap();
        crate::direct_providers::set_opt_in(&conn, CloudProvider::Anthropic, true).unwrap();
        assert_eq!(
            providers_in(&conn, Role::Chat).unwrap(),
            [CloudProvider::Anthropic]
        );
        assert_eq!(
            first_cloud_provider(&conn, Role::Chat).unwrap(),
            CloudProvider::Anthropic
        );
        // A stored list is its own truth: Claude then OpenRouter, in that order, each once.
        write_list(
            &conn,
            Role::Chat,
            &[claude_entry(), or_entry("v/a"), or_entry("v/b")],
        );
        assert_eq!(
            providers_in(&conn, Role::Chat).unwrap(),
            [CloudProvider::Anthropic, CloudProvider::OpenRouter]
        );
        assert_eq!(
            first_cloud_provider(&conn, Role::Chat).unwrap(),
            CloudProvider::Anthropic
        );
        // Turn the provider off: the list still names it, but it does not count as ready.
        crate::direct_providers::set_opt_in(&conn, CloudProvider::Anthropic, false).unwrap();
        // (turning it off retires its rows from nothing here: the stored list is read as written)
        write_list(&conn, Role::Chat, &[claude_entry(), or_entry("v/a")]);
        assert_eq!(
            providers_in(&conn, Role::Chat).unwrap(),
            [CloudProvider::OpenRouter]
        );
        // A list with no cloud row at all reaches none, and its first-row provider is the inert one.
        write_list(&conn, Role::Chat, &[crate::route::Entry::Local]);
        assert!(providers_in(&conn, Role::Chat).unwrap().is_empty());
        assert_eq!(
            first_cloud_provider(&conn, Role::Chat).unwrap(),
            CloudProvider::OpenRouter
        );
        // The other role is untouched.
        assert_eq!(
            providers_in(&conn, Role::Background).unwrap(),
            [CloudProvider::OpenRouter]
        );
    }

    /// A role is usable while Local AI is off when a row ABOVE the first this-computer row is: the
    /// walk stops at that row, so the cloud rows after it are no way for the role to answer, and a
    /// Local head leaves it nothing. On, every cloud row counts as before. A list nobody edited keeps
    /// reading every cloud row.
    #[test]
    fn readiness_counts_only_the_rows_above_a_local_row_while_local_ai_is_off() {
        use crate::route::Entry;
        let (_d, conn) = temp_conn();
        let set_on = |on: bool| {
            db::set_bool(&conn, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, on).unwrap()
        };
        crate::direct_providers::set_opt_in(&conn, CloudProvider::Anthropic, true).unwrap();
        write_list(
            &conn,
            Role::Chat,
            &[claude_entry(), Entry::Local, or_entry("v/a")],
        );
        set_on(false);
        assert_eq!(
            providers_in(&conn, Role::Chat).unwrap(),
            [CloudProvider::Anthropic],
            "the row after the Local row is never tried, so it is not readiness"
        );
        write_list(
            &conn,
            Role::Chat,
            &[Entry::Local, claude_entry(), or_entry("v/a")],
        );
        assert!(
            providers_in(&conn, Role::Chat).unwrap().is_empty(),
            "a Local head stops the role: nothing behind it is ready"
        );
        set_on(true);
        assert_eq!(
            providers_in(&conn, Role::Chat).unwrap(),
            [CloudProvider::Anthropic, CloudProvider::OpenRouter],
            "with Local AI on every cloud row of the list counts"
        );
        // Waiting for a model (emptied) is the same stop as off.
        db::set_bool(&conn, CHAT_MODEL_EMPTIED_KEY, true).unwrap();
        assert!(providers_in(&conn, Role::Chat).unwrap().is_empty());
        // A list nobody edited: readiness reads the provider setting, whatever Local AI says.
        let (_d2, fresh) = temp_conn();
        db::set_bool(&fresh, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, false).unwrap();
        db::set_setting(&fresh, CHAT_ROUTING_KEY, "local-then-cloud").unwrap();
        assert_eq!(
            providers_in(&fresh, Role::Chat).unwrap(),
            [CloudProvider::OpenRouter]
        );
    }

    /// The battery policy's consent follows the FIRST cloud row of a list, per role.
    #[test]
    fn the_roles_provider_for_consent_is_its_first_cloud_row() {
        let (_d, conn) = temp_conn();
        crate::direct_providers::set_opt_in(&conn, CloudProvider::Anthropic, true).unwrap();
        write_list(
            &conn,
            Role::Chat,
            &[crate::route::Entry::Local, claude_entry(), or_entry("v/a")],
        );
        let p = RoleProviders::read(&conn).unwrap();
        assert_eq!(p.chat, CloudProvider::Anthropic);
        assert_eq!(p.background, CloudProvider::OpenRouter);
        assert_eq!(
            p.for_role(Role::Chat),
            first_cloud_provider(&conn, Role::Chat).unwrap()
        );
    }
}

#[cfg(test)]
mod ladder_tests;

#[cfg(test)]
mod pushed_aside_tests;
