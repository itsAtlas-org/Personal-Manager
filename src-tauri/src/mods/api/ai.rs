// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `ai.complete` (Mods spec §1.6, plan X5): a mod asks PM's AI model to answer, and pays for it from
//! its own monthly cap. Experimental (D13): outside the API freeze, listed so in the Developer tab.
//!
//! **The flow**, each step refusing with a fixed PM sentence under a `MOD-####` code (D-25):
//! 1. The arguments are parsed strictly (`{messages:[{role,content}], maxTokens}`, unknown fields
//!    refused), sized, and `maxTokens` is clamped, never refused for being large.
//! 2. The route is PM's own Background route ([`ModelEdge::resolve`]); none is `MOD-5004`. It is
//!    one company's, never a ladder. A cloud arm on the person's own key ([`own_key_arm`]) is
//!    outside zero data retention, so it carries a mod's text only after they said yes to that mod
//!    and that company on this computer ([`own_key`]).
//!    A call with `only: "this-computer"` takes the route's local arm alone: a cloud arm is dropped
//!    before anything else looks at it ([`here_alone`]). The arm must be at an address of this
//!    machine, and its model one that runs there and isn't handed on to Ollama's cloud
//!    ([`ModelEdge::handed_on`]). Without one it is `MOD-5004` too.
//! 3. What only the network can say: the local arm's address class (a PUBLIC "local" endpoint is a
//!    paid hosted service PM cannot price, so it fails closed) and fresh prices, both bounded and
//!    both before any money is held. A lookup that fails or runs long leaves the route unpriced,
//!    which refuses; nothing here can make a call cheaper.
//! 4. ONE blocking step under the DB guard: `recheck` (the grant and the mod, as of now), the
//!    person's answer about their own key, the worst case price over EVERY model the route may fall
//!    through to, the cap check and the booking ([`money::reserve`]), so N parallel calls cannot
//!    each see the same headroom. The guard is never held across an await (I-14). With no yes, a
//!    route that has a local arm runs on that alone; any other is refused. If that local run fails
//!    and nobody has answered yet, the call asks (`MOD-2002`): the key is what could answer it. A
//!    failure the key would not have been handed asks nothing: a job `Error::NoFallback` keeps off
//!    the cloud, a company at today's limit ([`ModelEdge::limit_reached`]), or a call the mod's
//!    monthly limit has no room for on that key ([`key_could_take`]).
//! 5. The model call, under [`limits::CALL_TIMEOUT`], bounded by `maxTokens` on every leg. A local
//!    run can take minutes, so before it hands the job to a cloud arm the call asks again whether
//!    it still may, its monthly limit included ([`may_still_send`]).
//! 6. The settle: what the call cost replaces the booking, and the usage row is written with the
//!    mod's id, whether or not the mod still exists. Then `still_current`, and only then the reply.
//!
//! **A booking never leaks.** It is handed to a [`Booking`] guard the moment it is made. Every
//! normal end settles it through the guard's slot, and a call dropped mid-flight (a future cancelled
//! at an await) settles it from the guard's `Drop` the way a failed call is settled (below). A call
//! dropped while the booking step itself is still running (a blocking task outlives its future)
//! is released by that step, which sees the guard's flag ([`Slot::put`]). Only
//! a process kill leaves a row, which counts until the month ends (plan decision 4): the cap errs
//! high, never low. The one other way a row can stay is a store taken or swapped under the call:
//! a booking belongs to the store (epoch) it was made in, so a settle in any other store is refused
//! and the row counts to month's end the same way. The settle takes its connection before the
//! reservation leaves the slot, so a shut store loses nothing PM still holds.
//!
//! **A failure costs the booking only if a request may have left** (a timeout or a model error on a
//! priced route): a request that left may have been billed and PM cannot always tell, so it settles
//! as spent. A request that provably never reached the provider (Local AI switched off, no
//! connection, a deadline hit while still queued behind a chat) costs nothing and its booking is
//! released (plan D-19), so being offline cannot drain a cap. [`WireMark`] is how the model call
//! says which; with no word, it counts as spent. A request on the person's own key that the
//! provider turned away with a status it doesn't bill ([`Billing::Rejected`]) is released too.
//!
//! **What the mod gets back** is `{text, truncated, model?}` and nothing else. Provider text never
//! reaches a mod (`openrouter.rs` embeds provider detail in its errors): every failure is one of
//! [`ModError`]'s fixed sentences, and the model's name is told only when it is one of the route's
//! own listed models. PM adds nothing to the mod's prompt and trusts nothing from it: the messages
//! go to the model exactly as written, and the answer is handed to the mod and to nothing else in PM,
//! so a mod's text never becomes part of a prompt PM builds for itself.
//!
//! **An answer can wait for its mod.** A mod's page ends when the person goes to another tab, and its
//! calls with it. A call that names a `keep` goes on ([`ModRuntime::keep_answer`]): PM holds that one
//! answer in memory until the mod asks for it (`ai.kept`), asks for another, is paused, updated or
//! removed, or PM locks or closes. Every check above still runs; only "is the frame still there" is
//! not asked.
//!
//! [`ModRuntime::keep_answer`]: crate::mods::runtime::ModRuntime::keep_answer

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};

use super::handlers::{parse, within};
use super::limits;
use super::{blocking, grants, recheck, still_current, Authorised, Code, Host, ModError, Reply};
use crate::error::Billing;
use crate::llm_gateway::{
    CallMeta, CloudArm, CloudProvider, LlmOutcome, LocalArm, Provider, RoutePlan,
};
use crate::local_slot::EndpointClass;
use crate::mods::ai as money;
use crate::mods::ids::ModId;
use crate::mods::own_key::{self, Terms};
use crate::mods::runtime::{CallTicket, KeptAnswer};
use crate::openrouter::{ChatMessage, Completion};
use crate::wire_mark::WireMark;

/// The longest PM waits for what only the network can say before a call is booked: a local
/// endpoint's address class, and a price refresh. Past it the answer is "don't know", which prices
/// as unknown and refuses.
const PREP_TIMEOUT: Duration = Duration::from_secs(15);

/// What PM counts for each message beyond its text, in bytes: a chat template wraps every message in
/// a few tokens. Bytes bound the prompt's tokens from above (a token is at least one byte, no
/// tokenizer needed), and this keeps that true for the wrapping. Over-reserving fails safe.
const MESSAGE_OVERHEAD_BYTES: u64 = 16;
/// The same, once per call, for the template's own start and end.
const CALL_OVERHEAD_BYTES: u64 = 32;
/// And once more on the person's own key: Anthropic's adapter adds a short opening turn to a
/// conversation that starts with the assistant's.
const OWN_KEY_EXTRA_BYTES: u64 = 128;

/// The longest answer text PM hands a mod, in bytes. `maxTokens` bounds the model, but a server
/// that ignores it must not be able to send a mod (or PM's reply cap) more: the text is cut here,
/// at a character boundary, and `truncated` says so. Sixteen bytes a token is past any real one.
const MAX_REPLY_BYTES: usize = limits::MAX_AI_OUTPUT_TOKENS as usize * 16;

/// The roles a mod may write. PM adds none: an `assistant` message is the mod's own few-shot text,
/// and `system` is the mod's own instruction, both its to write.
const ROLES: [&str; 3] = ["system", "user", "assistant"];

// --- the seam -----------------------------------------------------------------------------------

/// What a call needs from the model side of PM, so the handler's rules (the cap's concurrency
/// guarantee above all) are proven with no model. The app is the real one ([`AppHandle`]'s
/// `llm_gateway` route); a test scripts its own (`test_support::FakeModel`).
///
/// [`AppHandle`]: tauri::AppHandle
pub trait ModelEdge: Send + Sync {
    /// The route a mod's call would run on now (the Background role, like PM's own background
    /// jobs): the store and the keychain are read, so this is called from a blocking task. `None`
    /// when nothing can answer.
    fn resolve(&self) -> crate::error::Result<Option<RoutePlan>>;

    /// The Background role's whole cloud model list, in the person's order, whether or not
    /// auto-switch is on (so a plan with auto-switch off carries only the first of it). It is what
    /// the money prompt names: the call may use more of it later (the person turns auto-switch on,
    /// or moves a model up), and the prompt has to stay true then. A blocking store read.
    fn listed_models(&self) -> crate::error::Result<Vec<String>>;

    /// The class of the address a local endpoint resolves to now, or `None` when it cannot be told
    /// (counted as public by the caller). A DNS lookup: the caller bounds the wait.
    fn local_class(&self, base_url: &str) -> impl Future<Output = Option<EndpointClass>> + Send;

    /// Whether the local server hands this arm's model on, to Ollama's cloud or to another computer, instead of
    /// running it. It asks the server: the caller bounds the wait, and counts no answer as yes.
    fn handed_on(&self, arm: &LocalArm) -> impl Future<Output = bool> + Send;

    /// Make sure the cached prices are fresh, for a route with a cloud arm. A user with no OpenRouter
    /// key contacts nothing. Best effort: the caller prices from whatever the cache holds.
    fn refresh_prices(&self) -> impl Future<Output = ()> + Send;

    /// This computer's id, which the yes to a mod using the person's own key is kept under. `None`
    /// when it can't be read, and then nothing of a mod's runs on that key. A small file read.
    fn device(&self) -> Option<String>;

    /// Whether PM may not use this arm's key where the person is (a free Gemini key in a region
    /// where PM only uses paid ones).
    fn paused(&self, arm: &CloudArm) -> bool;

    /// Whether the person's daily limit has stopped `provider` for today. A store read.
    fn limit_reached(&self, provider: CloudProvider) -> bool;

    /// Run the call on `plan`, every leg bounded by `max_tokens`. No cache prefix, nothing added
    /// to `messages`. `wire` is told when a paid request is about to be written, and when one
    /// failed before it connected, so the caller can give the booking back for a call that never
    /// left. Only a request that can be BILLED is announced (OpenRouter's and each own-key
    /// provider's: a local endpoint is on the person's own side and costs nothing), and a new paid
    /// arm must announce itself too, or a call that fails on it would be given back as free.
    /// `still_allowed` is asked when a plan's local arm is about to hand the job to its cloud arm:
    /// on `false` nothing is sent and the call fails.
    fn complete(
        &self,
        plan: &RoutePlan,
        messages: &[ChatMessage],
        max_tokens: u32,
        wire: &WireMark,
        still_allowed: &(dyn Fn() -> bool + Sync),
    ) -> impl Future<Output = crate::error::Result<LlmOutcome>> + Send;
}

impl ModelEdge for tauri::AppHandle {
    fn resolve(&self) -> crate::error::Result<Option<RoutePlan>> {
        crate::llm_gateway::resolve(self, crate::llm_gateway::Role::Background)
    }

    fn listed_models(&self) -> crate::error::Result<Vec<String>> {
        crate::llm_gateway::background_model_list(self)
    }

    fn local_class(&self, base_url: &str) -> impl Future<Output = Option<EndpointClass>> + Send {
        crate::local_ai::endpoint_class(base_url)
    }

    async fn handed_on(&self, arm: &LocalArm) -> bool {
        let token = arm.token.as_ref().map(|t| t.expose());
        crate::openai_compat::is_handed_on(&arm.base_url, token, &arm.model).await
    }

    async fn refresh_prices(&self) {
        // Its own key gate stops a local-only user; a failure leaves the cache as it was.
        let _ = crate::commands::ensure_pricing_fresh(self).await;
    }

    fn device(&self) -> Option<String> {
        crate::location::commands::this_device(self).ok()
    }

    fn paused(&self, arm: &CloudArm) -> bool {
        crate::direct_providers::arm_paused(arm)
    }

    fn limit_reached(&self, provider: CloudProvider) -> bool {
        crate::llm_gateway::limit_paused(self, provider)
    }

    async fn complete(
        &self,
        plan: &RoutePlan,
        messages: &[ChatMessage],
        max_tokens: u32,
        wire: &WireMark,
        still_allowed: &(dyn Fn() -> bool + Sync),
    ) -> crate::error::Result<LlmOutcome> {
        wire.scope(crate::llm_gateway::complete_capped(
            self,
            plan,
            messages,
            false,
            Some(max_tokens),
            // A mod reads its own replies: PM doesn't know what one should look like.
            None,
            still_allowed,
        ))
        .await
    }
}

/// The plan's cloud arm, if it has one.
fn cloud_arm(plan: &RoutePlan) -> Option<&CloudArm> {
    match plan {
        RoutePlan::Cloud(arm) | RoutePlan::CloudForPower { cloud: arm, .. } => Some(arm),
        RoutePlan::LocalOnly(_) => None,
        RoutePlan::LocalThenCloud { cloud, .. } => Some(cloud),
    }
}

/// The plan's cloud arm when it is on the person's own key: the one a mod needs their yes for. An
/// OpenRouter arm pins zero data retention on every request (`openrouter::chat_body`, held by its
/// tests) and a local arm stays on the person's own endpoint; a direct provider's is outside that by
/// design. The match is exhaustive on purpose: adding a provider fails to compile here until someone
/// decides which it is (I-13). A new PAID arm must also announce its requests on the call's
/// [`WireMark`] (`wire_mark::send`), or a call that fails on it would be given back as free.
pub(super) fn own_key_arm(plan: &RoutePlan) -> Option<&CloudArm> {
    let arm = cloud_arm(plan)?;
    match arm.provider {
        CloudProvider::OpenRouter => None,
        CloudProvider::Anthropic
        | CloudProvider::Gemini
        | CloudProvider::OpenAi
        | CloudProvider::ElevenLabs => Some(arm),
    }
}

/// `plan` without an own-key arm PM may not use where the person is: the local arm stands alone, and
/// with none there is no model. Nobody is asked about a company that could not answer.
fn without_a_paused_key(model: &impl ModelEdge, plan: RoutePlan) -> Option<RoutePlan> {
    if !own_key_arm(&plan).is_some_and(|arm| model.paused(arm)) {
        return Some(plan);
    }
    match plan {
        RoutePlan::LocalThenCloud { local, .. } => Some(RoutePlan::LocalOnly(local)),
        _ => None,
    }
}

/// `plan`'s local arm by itself, for a call that may not leave this computer. On battery the person
/// may have sent the work to the cloud instead, and then there is none: a mod can't undo that.
fn here_alone(plan: RoutePlan) -> Option<RoutePlan> {
    match plan {
        RoutePlan::LocalOnly(local) | RoutePlan::LocalThenCloud { local, .. } => {
            Some(RoutePlan::LocalOnly(local))
        }
        RoutePlan::Cloud(_) | RoutePlan::CloudForPower { .. } => None,
    }
}

// --- the arguments ------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    messages: Vec<Message>,
    #[serde(rename = "maxTokens")]
    max_tokens: u32,
    /// The mod's own name for the answer, when it is to wait for the mod.
    #[serde(default)]
    keep: Option<String>,
    /// Who may answer, when not whoever the person chose.
    #[serde(default)]
    only: Option<Only>,
}

/// The one thing a mod may ask for about who answers: less than the person allowed, never more.
#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
enum Only {
    /// A model at an address of this machine. Not one on the person's network, and no cloud.
    #[serde(rename = "this-computer")]
    ThisComputer,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KeptArgs {
    keep: String,
}

/// The name a mod gives an answer that waits for it: short, plain, its own.
fn check_keep(keep: &str) -> Result<(), ModError> {
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-');
    if keep.is_empty() || keep.len() > limits::MAX_AI_KEEP_NAME || !keep.chars().all(plain) {
        return Err(ModError::bad_args(format!(
            "keep is 1 to {} letters, digits, dots, dashes or underscores.",
            limits::MAX_AI_KEEP_NAME
        )));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Message {
    role: String,
    content: String,
}

/// The arguments as the call runs them.
struct Request {
    messages: Vec<ChatMessage>,
    /// `maxTokens`, clamped to [`limits::MAX_AI_OUTPUT_TOKENS`].
    max_tokens: u32,
    /// The bound on the prompt's tokens the price is booked on.
    prompt_bytes: u64,
    keep: Option<String>,
    only: Option<Only>,
}

impl Request {
    fn parse(args: &Value) -> Result<Self, ModError> {
        let Args {
            messages,
            max_tokens,
            keep,
            only,
        } = parse(args)?;
        if let Some(keep) = &keep {
            check_keep(keep)?;
        }
        if messages.is_empty() || messages.len() > limits::MAX_AI_MESSAGES {
            return Err(ModError::bad_args(format!(
                "Send between 1 and {} messages.",
                limits::MAX_AI_MESSAGES
            )));
        }
        if messages.iter().any(|m| !ROLES.contains(&m.role.as_str())) {
            // The role is the mod's own text, but a refusal quotes none of it.
            return Err(ModError::bad_args(
                "A message's role must be system, user or assistant.",
            ));
        }
        let text_bytes: usize = messages.iter().map(|m| m.content.len()).sum();
        if text_bytes > limits::MAX_AI_PROMPT_BYTES {
            return Err(ModError::bad_args(format!(
                "The messages are past {} KiB.",
                limits::MAX_AI_PROMPT_BYTES >> 10
            )));
        }
        if messages.iter().all(|m| m.content.trim().is_empty()) {
            return Err(ModError::bad_args("Send some text to answer."));
        }
        if max_tokens == 0 {
            return Err(ModError::bad_args("maxTokens must be at least 1."));
        }
        let prompt_bytes = CALL_OVERHEAD_BYTES
            + messages
                .iter()
                .map(|m| (m.role.len() + m.content.len()) as u64 + MESSAGE_OVERHEAD_BYTES)
                .sum::<u64>();
        Ok(Self {
            messages: messages
                .into_iter()
                .map(|m| ChatMessage {
                    role: m.role,
                    content: m.content,
                })
                .collect(),
            max_tokens: max_tokens.min(limits::MAX_AI_OUTPUT_TOKENS),
            prompt_bytes,
            keep,
            only,
        })
    }
}

// --- the booking guard --------------------------------------------------------------------------

/// Where a call's booking waits to be settled, shared by the [`Booking`] guard and the blocking
/// steps. A blocking task cannot be cancelled: it outlives a dropped call future, so a guard that
/// is dropped while `reserve` is still running can look at the slot before `reserve` has filled
/// it. The `abandoned` flag closes that: the guard sets it first, and `reserve` reads it after it
/// fills the slot, so one of the two always sees the other (see [`Slot::put`]).
#[derive(Default)]
pub(super) struct Slot {
    held: Mutex<Option<money::Reservation>>,
    abandoned: AtomicBool,
}

impl Slot {
    fn held(&self) -> MutexGuard<'_, Option<money::Reservation>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A slot that already holds a booking (a test's).
    #[cfg(test)]
    pub(super) fn with(reservation: money::Reservation) -> Self {
        let slot = Self::default();
        *slot.held() = Some(reservation);
        slot
    }

    #[cfg(test)]
    pub(super) fn is_empty(&self) -> bool {
        self.held().is_none()
    }

    fn take(&self) -> Option<money::Reservation> {
        self.held().take()
    }

    /// The guard is gone: nobody will settle what lands here after this, so whoever puts a booking
    /// in must see it ([`Slot::put`]).
    fn abandon(&self) {
        self.abandoned.store(true, Ordering::SeqCst);
    }

    /// Stores a booking and says whether the guard had already been dropped. The flag is read after
    /// the booking is in the slot, and the guard sets it before it looks: if the guard looked first
    /// (and found nothing) the flag was already set, so `true` here means "release it yourself";
    /// if the booking was in first the guard's own look finds and settles it.
    fn put(&self, reservation: money::Reservation) -> bool {
        *self.held() = Some(reservation);
        self.abandoned.load(Ordering::SeqCst)
    }
}

/// Holds a call's booking until it is settled. The booking lives in a slot the blocking steps share
/// (so one that never ran leaves it here, and one that did has taken it): whoever takes it settles
/// it, once. A call dropped while a booking is still here settles it as a failed call, by what its
/// [`WireMark`] says ([`settle_failed_in`]); one dropped before `reserve` has booked leaves
/// `reserve` to release it ([`Slot::put`]).
struct Booking<H: Host> {
    host: H,
    slot: Arc<Slot>,
    /// What the model call's requests did, read at the end of a failed or dropped call.
    wire: WireMark,
}

impl<H: Host> Booking<H> {
    fn new(host: &H) -> Self {
        Self {
            host: host.clone(),
            slot: Arc::new(Slot::default()),
            wire: WireMark::new(),
        }
    }
}

impl<H: Host> Drop for Booking<H> {
    fn drop(&mut self) {
        // A short synchronous write: a drop cannot await. The guard is taken here and nowhere an
        // await is pending, so the non-reentrant DB mutex is never taken twice by one thread.
        // A closed or locked store: the booking stays in the slot, and its row counts until the
        // month ends. The flag goes up BEFORE the slot is looked at, never after.
        self.slot.abandon();
        settle_failed_in(
            &self.host,
            &self.slot,
            self.wire.may_have_reached_the_wire(),
        );
    }
}

/// A call that ended with no answer: if a request may have left, the whole booking counts as spent
/// ([`money::settle_unknown`]); if none did, it is deleted ([`money::release`]). The connection is
/// taken BEFORE the reservation leaves the slot, so a store that is shut right now leaves it there
/// for the guard's `Drop` instead of losing it.
pub(super) fn settle_failed_in<H: Host>(host: &H, slot: &Slot, reached_wire: bool) {
    // An empty slot is the normal end of every call (it was settled or never booked): that must
    // not touch the store at all, or each finished call would block an async worker on the DB
    // mutex behind whatever job holds it. A booking that lands after this look (a `reserve` still
    // running when the guard was dropped) is released by `reserve` itself, which sees the flag the
    // guard raised before looking ([`Slot::put`]).
    if slot.held().is_none() {
        return;
    }
    let store = host.store();
    let Ok(mut conn) = store.conn() else {
        return;
    };
    let Some(reservation) = slot.take() else {
        return;
    };
    let epoch = store.store_epoch();
    let done = if reached_wire {
        money::settle_unknown(&mut conn, epoch, reservation).map(|_| ())
    } else {
        money::release(&mut conn, epoch, reservation)
    };
    if let Err(e) = done {
        eprintln!("mods: ai.complete could not settle a failed call: {e}");
    }
}

// --- the handler --------------------------------------------------------------------------------

/// `ai.complete({messages, maxTokens, keep?, only?})` → `{text, truncated, model?}`.
pub(super) async fn complete<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    run(host, auth, args, limits::CALL_TIMEOUT).await
}

/// `ai.kept({keep})` → null when PM holds nothing under that name, `{running: true}` while the model
/// still answers, and then what `ai.complete` gave (its refusal, if it was one). Asks no model.
pub(super) fn kept<H: Host>(host: &H, auth: &Authorised, args: &Value) -> Result<Reply, ModError> {
    let KeptArgs { keep } = parse(args)?;
    check_keep(&keep)?;
    still_current(host, auth)?;
    let value = match host.runtime().kept_answer(&auth.ticket, &keep) {
        None => Value::Null,
        Some(KeptAnswer::Running) => json!({"running": true}),
        Some(KeptAnswer::Done(answer)) => answer?,
    };
    Ok(Reply::value(value))
}

/// The place of an answer that waits for its mod. A call dropped before it ends leaves none behind.
struct KeptPlace<'a, H: Host> {
    host: &'a H,
    ticket: CallTicket,
}

impl<H: Host> Drop for KeptPlace<'_, H> {
    fn drop(&mut self) {
        if self.host.runtime().kept_is_running(&self.ticket) {
            self.host.runtime().answer_kept(&self.ticket, None);
        }
    }
}

/// [`complete`] with the model call's deadline given (a test's short one).
pub(super) async fn run<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
    limit: Duration,
) -> Result<Reply, ModError> {
    let request = Request::parse(args)?;
    let Some(keep) = &request.keep else {
        return answer(host, auth, request, limit).await;
    };
    let ticket = host
        .runtime()
        .keep_answer(&auth.ticket, keep)
        .map_err(|_| ModError::session_ended())?;
    let place = KeptPlace { host, ticket };
    let auth = Authorised {
        ticket: place.ticket.clone(),
        row: auth.row,
    };
    let answered = answer(host, &auth, request, limit).await;
    let outcome = match &answered {
        Ok(Reply::Value { value }) => Some(Ok(value.clone())),
        // PM's page asks the person and calls again: there is nothing to come back for.
        Err(e) if e.code != Code::NeedsPrompt => Some(Err(e.clone())),
        _ => None,
    };
    host.runtime().answer_kept(&place.ticket, outcome);
    answered
}

/// Steps 2 to 6.
async fn answer<H: Host>(
    host: &H,
    auth: &Authorised,
    request: Request,
    limit: Duration,
) -> Result<Reply, ModError> {
    // 2. The route.
    let plan = {
        let host = host.clone();
        blocking(move || host.model().resolve().map_err(ModError::internal)).await?
    };
    still_current(host, auth)?;
    let here = request.only == Some(Only::ThisComputer);
    let plan = if here {
        plan.and_then(here_alone)
            .ok_or_else(ModError::no_model_here)?
    } else {
        plan.and_then(|p| without_a_paused_key(host.model(), p))
            .ok_or_else(ModError::no_model)?
    };

    // 3. What only the network can say, before any money is held.
    let class = match local_url(&plan) {
        Some(url) => tokio::time::timeout(PREP_TIMEOUT, host.model().local_class(url))
            .await
            .ok()
            .flatten(),
        None => None,
    };
    // The address it resolves to, never its name: "localhost" can be anybody's.
    if here && class != Some(EndpointClass::Loopback) {
        return Err(ModError::no_model_here());
    }
    // An Ollama on this computer lists its cloud's models beside its own, at the same address.
    if here {
        let handed_on = match &plan {
            RoutePlan::LocalOnly(arm) => {
                tokio::time::timeout(PREP_TIMEOUT, host.model().handed_on(arm))
                    .await
                    .unwrap_or(true)
            }
            _ => true,
        };
        if handed_on {
            return Err(ModError::no_model_here());
        }
    }
    // OpenRouter's price list: a call on the person's own key is priced from PM's bundled one.
    if has_cloud_arm(&plan) && own_key_arm(&plan).is_none() {
        let _ = tokio::time::timeout(PREP_TIMEOUT, host.model().refresh_prices()).await;
    }
    still_current(host, auth)?;

    // 4. The person's answer, the price, the cap and the booking, in one step. What comes back is
    // the plan the person allows, and the only one that runs.
    let booking = Booking::new(host);
    let (plan, ask_if_it_fails) = {
        let (host, auth, slot) = (host.clone(), auth.clone(), Arc::clone(&booking.slot));
        let (prompt_bytes, max_tokens) = (request.prompt_bytes, request.max_tokens);
        blocking(move || reserve(&host, &auth, plan, class, prompt_bytes, max_tokens, &slot))
            .await?
    };
    let plan = Arc::new(plan);
    let own_key = own_key_arm(&plan).is_some();
    // Asked only between a local arm and the cloud arm behind it.
    let still_allowed = || may_still_send(host, auth, &plan, &booking.slot);
    // Set when the person's own provider turned the request away without billing it.
    let turned_away = AtomicBool::new(false);

    // 5. The model call, its requests recorded on the booking's mark.
    let answered = within(limit, async {
        host.model()
            .complete(
                &plan,
                &request.messages,
                request.max_tokens,
                &booking.wire,
                &still_allowed,
            )
            .await
            .map_err(|e| {
                // What a provider said can echo the prompt, so none of it is logged or sent on.
                eprintln!("mods: an ai.complete model call failed");
                if own_key
                    && e.provider_failure()
                        .is_some_and(|f| f.billing == Billing::Rejected)
                {
                    turned_away.store(true, Ordering::SeqCst);
                }
                // The person's daily limit paused the provider before anything was sent: say so in
                // the money code's fixed words, never the limit's own sentence (it names today's
                // spend). The booking comes back through the wire mark like any call that never left.
                let paused = e
                    .provider_failure()
                    .is_some_and(|f| f.class == crate::error::FailureClass::LimitReached);
                if paused {
                    ModError::ai_provider_paused()
                } else if !matches!(e, crate::error::Error::NoFallback(_))
                    && ask_if_it_fails.as_ref().is_some_and(|arm| {
                        // Read again: another call's question may have been answered meanwhile.
                        !host.model().limit_reached(arm.provider)
                            && own_key_answer(host, auth, arm) == Some(None)
                    })
                {
                    // Only the local model ran, and nobody has said yet whether the key behind
                    // it may: ask now, when it is needed.
                    needs_ai_prompt()
                } else {
                    ModError::model_call_failed()
                }
            })
    })
    .await;

    // 6. Settle, whatever happened, then ask whether the mod is still there to hear it.
    let outcome = match answered {
        Ok(outcome) => outcome,
        Err(e) => {
            settle_failed(host, &booking, turned_away.load(Ordering::SeqCst)).await;
            return Err(e);
        }
    };
    // The served model is the provider's word: it prices and is told only when it is one of the
    // route's own models (a name PM did not list prices as unknown, which books the whole hold).
    let LlmOutcome {
        mut completion,
        meta,
    } = outcome;
    completion.model = completion
        .model
        .take()
        .filter(|m| answering_models(&plan, meta.provider).contains(m));
    let text = std::mem::take(&mut completion.text);
    let (truncated, model) = (completion.truncated, completion.model.clone());
    settle(host, &booking.slot, &plan, completion, meta).await;
    still_current(host, auth)?;
    // A vault switched under the call: its session belongs to the store it began in, so the answer
    // is not delivered (nothing of the new store was read, and the old store was settled above).
    if host.store().store_epoch() != auth.ticket.store_epoch {
        return Err(ModError::session_ended());
    }
    Ok(reply(text, truncated, model))
}

/// The models of the arm that answered. On a local-then-cloud route [`RoutePlan::models`] is the
/// local model alone, and a cloud answer must never be logged under its name.
fn answering_models(plan: &RoutePlan, answered: Provider) -> &[String] {
    match cloud_arm(plan) {
        Some(arm) if answered == Provider::Cloud => &arm.models,
        _ => plan.models(),
    }
}

// --- what the money prompt is told ----------------------------------------------------------------

/// The shape of the route a mod's call would take now, in the words' own terms.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PromptRoute {
    /// Nothing can answer (Local AI off, no model picked, a key PM may not use here).
    None,
    /// A model on this machine or the person's own network.
    Local,
    /// The cloud, through the person's OpenRouter key.
    Cloud,
    /// A local model first, falling back to the cloud inside the call.
    LocalThenCloud,
    /// On battery, the request goes to the cloud instead of the local model.
    CloudForPower,
}

/// What `mod_ai_prompt_info` tells the page about the route, for the money prompt: PM's own facts
/// about the person's own settings, nothing the mod supplied.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptInfo {
    pub route: PromptRoute,
    /// The route has a cloud arm, so a call can cost money and the prompt asks for a monthly limit.
    pub paid: bool,
    /// PM cannot price the route (a public "local" endpoint, or no arm it can name): every call is
    /// refused with "price unknown" (MOD-5005), so a limit would change nothing.
    pub unpriced: bool,
    /// The Background role's cloud models: the person's whole list in their order, not only the
    /// one a call would send first (with auto-switch off that is just the first of them), so the
    /// prompt stays true when the list is used differently later. Empty when the route has no
    /// cloud arm. Plain text the person chose, never anything the mod supplied.
    pub cloud_models: Vec<String>,
    /// The Background role's local model, when Local AI is on and the role uses it. On battery it
    /// is the model the policy set aside, so the prompt can still name it.
    pub local_model: Option<String>,
    /// The limit the prompt starts from.
    pub suggested_cap_usd: f64,
    /// The route's cloud arm is on the person's own key: the prompt names the company and asks.
    pub own_key: Option<OwnKeyInfo>,
    /// The mod's monthly limit, when it has one: the prompt never writes over it.
    pub cap_usd: Option<f64>,
}

/// The own key a mod's request would go to, as the prompt needs it. The page holds the company's
/// names and what it keeps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnKeyInfo {
    pub provider: CloudProvider,
    pub terms: Terms,
    /// A free Gemini key on a free model: PM counts an answer as costing nothing.
    pub counts_nothing: bool,
    /// The mod may already use AI, so a no keeps it off this key and changes nothing else.
    pub ai_allowed: bool,
}

/// [`PromptInfo`] from the resolved route, the class of its local arm's address (the same rule the
/// call itself prices by, so the prompt can never call a route free that the call would charge
/// for) and the Background role's whole model list (`listed`, [`ModelEdge::listed_models`]). Pure.
pub(crate) fn describe(
    plan: Option<&RoutePlan>,
    local_class: Option<EndpointClass>,
    listed: &[String],
) -> PromptInfo {
    let suggested_cap_usd = money::SUGGESTED_CAP_USD;
    let Some(plan) = plan else {
        return PromptInfo {
            route: PromptRoute::None,
            paid: false,
            unpriced: false,
            cloud_models: Vec::new(),
            local_model: None,
            suggested_cap_usd,
            own_key: None,
            cap_usd: None,
        };
    };
    let cost = money::RouteCost::of(plan, local_class);
    let route = match plan {
        RoutePlan::Cloud(_) => PromptRoute::Cloud,
        RoutePlan::LocalOnly(_) => PromptRoute::Local,
        RoutePlan::LocalThenCloud { .. } => PromptRoute::LocalThenCloud,
        RoutePlan::CloudForPower { .. } => PromptRoute::CloudForPower,
    };
    let named = |m: &String| !m.trim().is_empty();
    let (cloud_models, local_model) = match plan {
        RoutePlan::Cloud(cloud) => (cloud.models.clone(), None),
        RoutePlan::LocalOnly(local) => (Vec::new(), Some(local.model.clone())),
        RoutePlan::LocalThenCloud { local, cloud } => {
            (cloud.models.clone(), Some(local.model.clone()))
        }
        RoutePlan::CloudForPower {
            cloud,
            displaced_local_model,
        } => (cloud.models.clone(), Some(displaced_local_model.clone())),
    };
    // The whole list, then any model the route has that the list read missed (the setting moved
    // between the two reads): never fewer names than the call will really use. On the person's own
    // key the arm's model is the whole of it: that list is OpenRouter's, which nothing here reaches.
    let cloud_models = if cloud_models.is_empty() || own_key_arm(plan).is_some() {
        cloud_models
    } else {
        let mut all: Vec<String> = listed.to_vec();
        for m in cloud_models {
            if !all.contains(&m) {
                all.push(m);
            }
        }
        all
    };
    PromptInfo {
        route,
        paid: cost.is_cloud(),
        unpriced: cost == money::RouteCost::Unpriced,
        cloud_models: cloud_models.into_iter().filter(named).collect(),
        local_model: local_model.filter(named),
        suggested_cap_usd,
        own_key: None,
        cap_usd: None,
    }
}

/// What the prompt for `ai` needs: resolve the route as a call would (a blocking read of the store
/// and the keychain), look up the local arm's address class off the DB lock under a deadline, and
/// describe it, with the mod's own key question and limit read from the store. Reads only; contacts
/// nothing but the local endpoint's name.
pub(crate) async fn prompt_info<H: Host>(host: &H, id: &ModId) -> Result<PromptInfo, ModError> {
    let plan = {
        let host = host.clone();
        blocking(move || host.model().resolve().map_err(ModError::internal)).await?
    };
    let plan = plan.and_then(|p| without_a_paused_key(host.model(), p));
    let class = match plan.as_ref().and_then(local_url) {
        Some(url) => tokio::time::timeout(PREP_TIMEOUT, host.model().local_class(url))
            .await
            .ok()
            .flatten(),
        None => None,
    };
    // A list that can't be read falls back to the route's own names (never a failure: the route
    // already says what will answer).
    let listed = if plan
        .as_ref()
        .is_some_and(|p| has_cloud_arm(p) && own_key_arm(p).is_none())
    {
        let host = host.clone();
        blocking(move || Ok(host.model().listed_models().unwrap_or_default())).await?
    } else {
        Vec::new()
    };
    let mut info = describe(plan.as_ref(), class, &listed);
    let (host, id) = (host.clone(), id.clone());
    blocking(move || {
        let conn = host.store().conn().map_err(|_| ModError::locked())?;
        let facts = grants::read_mod(&conn, &id)
            .map_err(ModError::internal)?
            .ok_or_else(ModError::session_ended)?;
        info.cap_usd = conn
            .query_row(
                "SELECT ai_cap_usd FROM mods WHERE id = ?1",
                [id.as_str()],
                |r| r.get(0),
            )
            .map_err(ModError::internal)?;
        info.own_key = plan.as_ref().and_then(own_key_arm).map(|arm| OwnKeyInfo {
            provider: arm.provider,
            terms: own_key::terms(&conn, arm),
            counts_nothing: own_key::counts_nothing(arm),
            ai_allowed: grants::check(&conn, &facts, "ai", host.engine_sealed()).is_ok(),
        });
        Ok(info)
    })
    .await
}

/// The local arm's endpoint, if the plan has one.
fn local_url(plan: &RoutePlan) -> Option<&str> {
    match plan {
        RoutePlan::LocalOnly(local) | RoutePlan::LocalThenCloud { local, .. } => {
            Some(&local.base_url)
        }
        RoutePlan::Cloud(_) | RoutePlan::CloudForPower { .. } => None,
    }
}

/// Whether the plan can spend: it has a cloud arm.
fn has_cloud_arm(plan: &RoutePlan) -> bool {
    !matches!(plan, RoutePlan::LocalOnly(_))
}

/// What the person's answer about their own key leaves of a mod's route.
struct Allowed {
    plan: RoutePlan,
    /// Nothing may run.
    refused: Option<ModError>,
    /// A key left out only because nobody has answered yet: a failure of what does run may ask
    /// about it ([`key_could_take`]).
    ask_if_it_fails: Option<CloudArm>,
}

/// The plan a mod may run, by the person's answer about their own key. With no yes, a route with a
/// local arm runs on that alone (no request leaves, nothing is booked); any other keeps its plan and
/// comes back with the refusal. On battery there is no local arm to fall back to: the policy that
/// moved the request says nothing tries the local model on it.
fn allowed_plan(
    conn: &rusqlite::Connection,
    mod_id: &str,
    plan: RoutePlan,
    device: Option<&str>,
) -> Allowed {
    let as_it_is = |plan| Allowed {
        plan,
        refused: None,
        ask_if_it_fails: None,
    };
    let Some(arm) = own_key_arm(&plan) else {
        return as_it_is(plan);
    };
    let answer = device.and_then(|device| {
        let terms = own_key::terms(conn, arm);
        own_key::answer(conn, mod_id, arm.provider, device, terms)
    });
    if answer == Some(true) {
        return as_it_is(plan);
    }
    match plan {
        RoutePlan::LocalThenCloud { local, cloud } => Allowed {
            plan: RoutePlan::LocalOnly(local),
            refused: None,
            // A no is never asked again.
            ask_if_it_fails: (answer.is_none() && device.is_some()).then_some(cloud),
        },
        plan => {
            let refused = match (answer, device) {
                (Some(_), _) => ModError::own_key_declined(),
                (None, Some(_)) => needs_ai_prompt(),
                (None, None) => ModError::internal("this computer's id can't be read"),
            };
            Allowed {
                plan,
                refused: Some(refused),
                ask_if_it_fails: None,
            }
        }
    }
}

/// What the person has said, as of now, about this mod using `arm`'s key: `Some(None)` is
/// unanswered. `None` when the call may not go on at all, or that can't be read: the session ended,
/// the mod or its `ai` grant is gone, or this computer's id or the store can't be read. Takes the
/// guard itself and drops it, so no caller may hold one.
fn own_key_answer<H: Host>(host: &H, auth: &Authorised, arm: &CloudArm) -> Option<Option<bool>> {
    // A file read, before the store's guard.
    let device = host.model().device()?;
    let store = host.store();
    let conn = store.conn().ok()?;
    let facts = recheck(host, &conn, auth).ok()?;
    let terms = own_key::terms(&conn, arm);
    Some(own_key::answer(
        &conn,
        facts.id.as_str(),
        arm.provider,
        &device,
        terms,
    ))
}

/// Whether a call booked behind a local model may still be sent to the plan's cloud arm, whose it
/// is: the mod, its `ai` grant and its monthly limit are read again, and the booking is made anew
/// ([`money::rebook`]). The person's own key also needs their yes still and must not be paused.
/// Turning the company off or removing its key forgets the yes, so the answer covers both.
fn may_still_send<H: Host>(host: &H, auth: &Authorised, plan: &RoutePlan, slot: &Slot) -> bool {
    if let Some(arm) = own_key_arm(plan) {
        if host.model().paused(arm) || own_key_answer(host, auth, arm) != Some(Some(true)) {
            return false;
        }
    }
    let store = host.store();
    // The store's guard before the slot: a settle takes the slot while it holds that guard.
    let Ok(mut conn) = store.conn() else {
        return false;
    };
    if recheck(host, &conn, auth).is_err() {
        return false;
    }
    let month = money::current_month(&conn, chrono::Utc::now());
    let mut held = slot.held();
    let Some(booking) = held.as_ref() else {
        return false;
    };
    match money::rebook(&mut conn, store.store_epoch(), &month, booking) {
        Ok(anew) => {
            *held = Some(anew);
            true
        }
        Err(_) => false,
    }
}

/// Whether the key behind a local model could be handed this call, so that there is something to
/// ask about: PM has a price for its model, and the most the call could cost there fits what is left
/// of the mod's monthly limit. A mod with no limit yet fits, since the question is what sets one.
fn key_could_take(
    conn: &rusqlite::Connection,
    mod_id: &str,
    month: &str,
    arm: &CloudArm,
    prompt_bytes: u64,
    max_tokens: u32,
) -> bool {
    let bytes = prompt_bytes + OWN_KEY_EXTRA_BYTES;
    let cost = money::RouteCost::Cloud(arm.models.clone());
    let Ok(usd) = money::worst_case_usd(&cost, bytes, max_tokens, |m| {
        money::direct_price(arm.provider, m, bytes)
    }) else {
        return false;
    };
    let Ok(ledgers) = money::read_ledgers(conn, month) else {
        return false;
    };
    ledgers.get(mod_id).is_some_and(|(cap, used)| {
        money::gate(true, *cap, used.used_usd, 0.0, usd) != money::Gate::CapReached
    })
}

/// MOD-2002 for `ai`: the page asks.
fn needs_ai_prompt() -> ModError {
    ModError::new(Code::NeedsPrompt, "This needs your permission first (ai).").with_permission("ai")
}

/// Step 4, in a blocking task: under one DB guard, recheck, ask what the person allows, price, check
/// the cap and book. The booking goes into `slot` before anything else can fail, and is released (it
/// never reached the wire) if the call stopped being current. Answers the plan to run, and the
/// arm a failure of that plan asks about, if any ([`Allowed::ask_if_it_fails`]).
fn reserve<H: Host>(
    host: &H,
    auth: &Authorised,
    plan: RoutePlan,
    class: Option<EndpointClass>,
    prompt_bytes: u64,
    max_tokens: u32,
    slot: &Slot,
) -> Result<(RoutePlan, Option<CloudArm>), ModError> {
    // A file read, before the store's guard.
    let device = own_key_arm(&plan).and_then(|_| host.model().device());
    let store = host.store();
    let mut conn = store.conn().map_err(|_| ModError::locked())?;
    let facts = recheck(host, &conn, auth)?;
    // Read under this guard: the epoch of the store the booking is made in.
    let epoch = store.store_epoch();
    let Allowed {
        plan,
        refused,
        ask_if_it_fails,
    } = allowed_plan(&conn, facts.id.as_str(), plan, device.as_deref());
    let cost = money::RouteCost::of(&plan, class);
    let own = own_key_arm(&plan).map(|arm| arm.provider);
    let bytes = prompt_bytes + own.map_or(0, |_| OWN_KEY_EXTRA_BYTES);
    let usd = money::worst_case_usd(&cost, bytes, max_tokens, |m| match own {
        Some(provider) => money::direct_price(provider, m, bytes),
        None => money::model_price(&conn, m),
    })
    .map_err(|_| ModError::price_unknown())?;
    // After the price (no question about a model PM won't run), before the limit.
    if let Some(refused) = refused {
        return Err(refused);
    }
    let month = money::current_month(&conn, chrono::Utc::now());
    let reservation = money::reserve(
        &mut conn,
        epoch,
        facts.id.as_str(),
        &month,
        usd,
        cost.is_cloud(),
    )
    .map_err(reserve_refusal)?;
    #[cfg(test)]
    host.at(super::Point::Booking);
    let abandoned = slot.put(reservation);
    #[cfg(test)]
    host.at(super::Point::Booked);
    // A call dropped while this step ran has nobody left to settle the booking: it is released
    // here, under the guard already held, as a call that stopped being current is.
    let current = if abandoned {
        Err(ModError::session_ended())
    } else {
        still_current(host, auth)
    };
    if let Err(stopped) = current {
        if let Some(reservation) = slot.take() {
            if let Err(e) = money::release(&mut conn, epoch, reservation) {
                eprintln!("mods: ai.complete could not release a booking: {e}");
            }
        }
        return Err(stopped);
    }
    let ask_if_it_fails = ask_if_it_fails.filter(|arm| {
        let id = facts.id.as_str();
        key_could_take(&conn, id, &month, arm, prompt_bytes, max_tokens)
    });
    Ok((plan, ask_if_it_fails))
}

/// A refused booking as the mod is told it.
fn reserve_refusal(e: money::ReserveError) -> ModError {
    match e {
        // Uninstalled since the call began: its session is over.
        money::ReserveError::ModGone => ModError::session_ended(),
        // A priced route with no cap yet: the page asks (state-based, so a mod moved from a local
        // route to a cloud one asks at that moment, however it was granted before).
        money::ReserveError::NeedsCap => needs_ai_prompt(),
        money::ReserveError::CapReached => ModError::ai_cap_reached(),
        money::ReserveError::BadAmount => {
            ModError::internal("a worst-case price that was not a number")
        }
        money::ReserveError::Db(e) => ModError::internal(e),
    }
}

/// A finished call: its cost replaces the booking and its usage row is written (one step under the
/// one DB guard). Taken from the slot inside the step, so a guard that settled it first leaves
/// nothing to do. A failure leaves the booking, which counts: the cap errs high.
async fn settle<H: Host>(
    host: &H,
    slot: &Arc<Slot>,
    plan: &Arc<RoutePlan>,
    completion: Completion,
    meta: CallMeta,
) {
    // A settle must not be skipped because the future was dropped at this await: the work is a
    // blocking task that runs to its end, and the guard's drop is the backstop if it never starts.
    let (host, slot, plan) = (host.clone(), Arc::clone(slot), Arc::clone(plan));
    let _ = blocking(move || {
        // The connection first: a store that is shut now leaves the reservation in the slot for
        // the guard's `Drop` rather than losing it.
        let store = host.store();
        let mut conn = store.conn().map_err(|_| ModError::locked())?;
        let Some(reservation) = slot.take() else {
            return Ok(());
        };
        let epoch = store.store_epoch();
        let served = completion.model.as_deref().unwrap_or_else(|| {
            answering_models(&plan, meta.provider)
                .first()
                .map_or_else(|| plan.primary_model_id(), String::as_str)
        });
        if let Err(e) = money::settle_and_log(
            &mut conn,
            epoch,
            reservation,
            &completion,
            &meta,
            Some(served),
        ) {
            eprintln!("mods: ai.complete could not settle a call: {e}");
        }
        Ok(())
    })
    .await;
}

/// A call that ended with no answer (a model error or the deadline): see [`settle_failed_in`]. What
/// the call's requests did is read here, once the model future is gone, and the work itself runs
/// as a blocking task that is not skipped if this future is dropped at the await.
async fn settle_failed<H: Host>(host: &H, booking: &Booking<H>, turned_away: bool) {
    let (host, slot) = (host.clone(), Arc::clone(&booking.slot));
    let reached_wire = !turned_away && booking.wire.may_have_reached_the_wire();
    let _ = blocking(move || {
        settle_failed_in(&host, &slot, reached_wire);
        Ok(())
    })
    .await;
}

/// The reply: the text (cut to [`MAX_REPLY_BYTES`]), whether the answer was cut short, and the model
/// when it is one the route listed. Nothing else of the call.
fn reply(text: String, truncated: bool, model: Option<String>) -> Reply {
    let (text, cut) = cut_text(text);
    let mut value = json!({"text": text, "truncated": truncated || cut});
    if let Some(model) = model {
        value["model"] = Value::String(model);
    }
    Reply::value(value)
}

/// `text` cut to [`MAX_REPLY_BYTES`] at a character boundary, and whether it was cut.
fn cut_text(mut text: String) -> (String, bool) {
    if text.len() <= MAX_REPLY_BYTES {
        return (text, false);
    }
    let mut end = MAX_REPLY_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    (text, true)
}
