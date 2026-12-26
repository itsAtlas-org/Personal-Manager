// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Measure speed" (#1305): the job that times a model on this computer. The protocol, the arithmetic
//! and the record are [`crate::local_bench`]'s, the claim and the latch [`crate::local_slot`]'s, the
//! timed reply `openai_compat::bench_stream`'s. What is here is the order things happen in, and
//! everything that may end it.
//!
//! What it must never do, and how it is kept from it:
//!
//! - **Reach the cloud.** It asks the configured server and nothing else: it builds no route and has
//!   no other one to fall back on. A server on another computer is refused, and so is a model that
//!   Ollama would hand on to its own cloud, or that PM can't tell from one ([`refusal`]).
//! - **Count as spending.** It writes no usage row, not even a free one, and asks no daily limit.
//! - **Touch a breaker.** However it ends, all it records is `Neutral`: a measurement is no evidence
//!   that a server is well or unwell.
//! - **Keep chat waiting.** It holds the lane with a background call's manners, so a chat takes the
//!   model from it at once, mid-reply or mid-rest, and the measurement is over.
//! - **Keep a result nobody wants any more.** Cancel, a changed server, Reset, "Release now", the
//!   Local AI switch and a vault that is closed or replaced each stop it
//!   ([`crate::local_slot::MeasureControl`]), and the result is written only under the store's guard,
//!   once that latch has closed.
//!
//! `the_job_names_nothing_that_could_reach_the_cloud_or_spend` reads this file for the first two.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::error::{Error, Result};
use crate::hardware::{self, Hardware};
use crate::llm_gateway::{self, Role, LOCAL_CHAT_MODEL_KEY};
use crate::local_ai::{self, Endpoint};
use crate::local_bench::{
    self, Facts, Session, DEVICE_DOMAIN, MAX_RUN_GEN, MEASURE_WAIT_TIMEOUT, PROMPT, REST, RUNS,
    RUN_TIMEOUT, SPEED_MEASUREMENTS_KEY, WARMUP_TOKENS,
};
use crate::local_slot::{
    tunables, Busy, CallOutcome, Lane, LocalRuntime, LocalSlot, MeasureControl, MeasureGuard,
    SlotOutcome, StopReason,
};
use crate::openai_compat::{
    self, BenchSample, LocalFailKind, LocalFailure, LocalResult, OllamaTag, PsAnswer, WindowInfo,
};
use crate::power::PowerSource;
use crate::{better_fit, db, epoch_ms, local_catalog, AppState};

// --- what the page is told ---------------------------------------------------------------------

/// What a running measurement is doing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// For PM's other work on the model.
    Waiting,
    Loading,
    /// The rest before run [`MeasureSnapshot::run`].
    Resting,
    Running,
}

/// How a measurement ended. Only [`Self::Done`] has a result, and that is in the store.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Ending {
    Done,
    /// A chat took the model.
    Chat,
    /// The computer went onto its battery.
    Unplugged,
    Cancelled,
    ServerChanged,
    SwitchedOff,
    Released,
    /// PM's other work didn't finish within [`MEASURE_WAIT_TIMEOUT`].
    WaitTimeout,
    ServerFailed,
    TooShort,
    /// Measured, or about to be, and there is nowhere to keep it.
    NotSaved,
}

impl From<StopReason> for Ending {
    fn from(reason: StopReason) -> Self {
        match reason {
            StopReason::Cancelled => Ending::Cancelled,
            StopReason::ServerChanged => Ending::ServerChanged,
            StopReason::SwitchedOff => Ending::SwitchedOff,
            StopReason::Released => Ending::Released,
            StopReason::VaultClosed => Ending::NotSaved,
        }
    }
}

/// The running (or last-finished) measurement, for the Local AI tab. Owned by the backend as the
/// test's and the download's are: the tab router unmounts the view, and this takes minutes.
#[derive(Clone, Serialize)]
#[cfg_attr(test, derive(Debug))]
pub struct MeasureSnapshot {
    /// The model, as the page names it.
    pub name: String,
    pub running: bool,
    pub phase: Phase,
    /// The run it is on, or resting before; 0 until the first.
    pub run: u8,
    pub runs: u8,
    /// Chat's own model was loaded and isn't the one being measured, so the server may drop it to make
    /// room.
    pub chat_may_reload: bool,
    /// In Unix milliseconds, so a view that mounts part way doesn't start its clock at nought.
    pub started_at_ms: i64,
    /// `None` while it runs.
    pub ending: Option<Ending>,
    /// Why the server couldn't run the model at all, in PM's words. Only for a failed first load.
    pub detail: Option<String>,
}

impl MeasureSnapshot {
    pub fn starting(name: &str) -> Self {
        MeasureSnapshot {
            name: name.to_string(),
            running: true,
            phase: Phase::Waiting,
            run: 0,
            runs: RUNS,
            chat_may_reload: false,
            started_at_ms: epoch_ms(),
            ending: None,
            detail: None,
        }
    }
}

// --- the refusals ------------------------------------------------------------------------------

/// The facts a measurement is refused on. Whether Local AI is on is asked before any of them, by the
/// gate every command here has (`local_ai_switch::require_on`).
#[derive(Clone, Copy)]
struct Asked<'a> {
    server: Server<'a>,
    model: &'a str,
    listing: Listing<'a>,
    downloading: bool,
    busy: Option<Busy>,
    power: PowerSource,
}

#[derive(Clone, Copy)]
enum Server<'a> {
    Unset,
    /// Its address has come to mean a public one, over plain http.
    Refused,
    At(&'a str),
}

/// What the server says of the model that was picked.
#[derive(Clone, Copy)]
enum Listing<'a> {
    NotAsked,
    /// The server has no list of its files: LM Studio, llama-server.
    NoList,
    Row(&'a OllamaTag),
    /// An Ollama that doesn't list it, or wouldn't show its list. Where it runs can't be told.
    Missing,
}

const NO_SERVER: &str = "Connect a model server first.";
const ELSEWHERE: &str =
    "Your model server is on another computer, so its speed says nothing about this one.";
const EMBEDDER: &str = "This model can't answer chats, so it has no chat speed.";
const CLOUD_MODEL: &str = "This model runs in Ollama's cloud, not on this computer, so there is \
                           nothing here to measure.";
const NOT_LISTED: &str = "Your server didn't list this model, so PM can't tell whether it \
                          would run on this computer. Try again in a moment.";
const DOWNLOADING: &str = "A model is downloading. Measure when it has finished.";
const TESTING: &str = "A model test is running. Measure when it has finished.";
/// Said to a second measurement, and to a model test.
pub(crate) const MEASURING: &str =
    "A speed measurement is running. Wait for it, or cancel it first.";
const ON_BATTERY: &str = "This computer is on battery, which can slow it down. Plug in to measure.";

/// Why there is nothing to start, or `None`. Pure, and in the order the person can do something about
/// it. The page greys its button out with the same words where it can know the reason first.
fn refusal(asked: &Asked) -> Option<&'static str> {
    let base_url = match asked.server {
        Server::Unset => return Some(NO_SERVER),
        Server::Refused => return Some(local_ai::CALL_TIME_REFUSAL),
        Server::At(base_url) => base_url,
    };
    if crate::commands::local_is_elsewhere_url(base_url) {
        return Some(ELSEWHERE);
    }
    if local_catalog::is_embedding_or_reranker(asked.model) {
        return Some(EMBEDDER);
    }
    if openai_compat::names_a_cloud_model(asked.model) {
        return Some(CLOUD_MODEL);
    }
    match asked.listing {
        Listing::Row(tag) if tag.remote => return Some(CLOUD_MODEL),
        Listing::Missing => return Some(NOT_LISTED),
        Listing::Row(_) | Listing::NoList | Listing::NotAsked => {}
    }
    if asked.downloading {
        return Some(DOWNLOADING);
    }
    match asked.busy {
        Some(Busy::Testing) => return Some(TESTING),
        Some(Busy::Measuring) => return Some(MEASURING),
        None => {}
    }
    (asked.power == PowerSource::Battery).then_some(ON_BATTERY)
}

// --- the job -----------------------------------------------------------------------------------

/// One measurement to take.
struct Job {
    base_url: String,
    model: String,
    /// Its row in Ollama's own list, when the server has one.
    tag: Option<OllamaTag>,
    /// The local model chat answers with, if it does.
    chat_model: Option<String>,
}

/// What is known before the first run and doesn't change.
struct Known {
    /// This computer's credential in [`DEVICE_DOMAIN`].
    device: String,
    hw: Hardware,
    gpu_driver: Option<String>,
    version: Option<String>,
}

/// What the runs found.
struct Found {
    loaded: PsAnswer,
    loaded_after: PsAnswer,
    window: Option<WindowInfo>,
    samples: Vec<BenchSample>,
    power: Vec<PowerSource>,
}

/// How it ended, with the server's reason when the model never loaded.
struct End {
    ending: Ending,
    detail: Option<String>,
}

impl From<Ending> for End {
    fn from(ending: Ending) -> Self {
        End {
            ending,
            detail: None,
        }
    }
}

/// Everything the job asks of the world, so all of it is tested on a clock that is paused, with no
/// app and no server.
trait Outside {
    /// `None` when a result couldn't be kept, which is better known now than in five minutes: this
    /// computer can't be told apart, or the row it goes in is a later PM's.
    async fn known(&self) -> Option<Known>;
    /// `/api/ps`.
    async fn loaded(&self) -> PsAnswer;
    /// The context the server proves it loaded the model with.
    async fn window(&self) -> Option<WindowInfo>;
    /// One reply of at most this many tokens, timed.
    async fn reply(&self, max_tokens: u32) -> LocalResult<BenchSample>;
    async fn power(&self) -> PowerSource;
    /// `write`, under the store's guard. `None` when there is no store to have: the vault is locked,
    /// or another one has been opened since.
    fn with_store(&self, write: impl FnOnce(&Connection) -> Ending) -> Option<Ending>;
}

/// Take one measurement, from the wait for PM's other work to the row in the store.
async fn run<O: Outside>(rt: &LocalRuntime, guard: &MeasureGuard, job: &Job, out: &O) -> End {
    let claimed = AtomicBool::new(false);
    let end = match measure(rt, guard, job, out, &claimed).await {
        Ok((known, found)) => keep(rt, guard, job, &known, &found, out).into(),
        Err(end) => end,
    };
    // However it went, and whatever the server did: nobody learns anything about its health from this.
    rt.record(CallOutcome::Neutral);
    if claimed.load(Ordering::SeqCst) && end.ending != Ending::Done {
        settle_ownership(rt, job, out).await;
    }
    end
}

/// Everything up to the last run. An `Err` is how it ended, with nothing to keep.
async fn measure<O: Outside>(
    rt: &LocalRuntime,
    guard: &MeasureGuard,
    job: &Job,
    out: &O,
    claimed: &AtomicBool,
) -> std::result::Result<(Known, Found), End> {
    let control = guard.control();
    let known = until_stopped(rt, control, out.known())
        .await?
        .ok_or(Ending::NotSaved)?;
    until_stopped(
        rt,
        control,
        tokio::time::timeout(MEASURE_WAIT_TIMEOUT, until_quiet(&rt.slot)),
    )
    .await?
    .map_err(|_elapsed| Ending::WaitTimeout)?;
    // One claim on the lane for all of it: with a gap between the runs, PM's own work would take the
    // model in the rests, and the next run wouldn't start from idle. The lane is given up only by
    // this future being dropped, which hangs up on the server too.
    let in_the_lane = rt
        .slot
        .run_background(Lane::Housekeeping, runs(rt, guard, job, out, claimed));
    match until_stopped(rt, control, in_the_lane).await? {
        SlotOutcome::Preempted => Err(Ending::Chat.into()),
        SlotOutcome::Ran(found) => found.map(|found| (known, found)),
    }
}

/// `work`, unless something stops the measurement first. `work` is then dropped where it stands.
async fn until_stopped<T>(
    rt: &LocalRuntime,
    control: &MeasureControl,
    work: impl std::future::Future<Output = T>,
) -> std::result::Result<T, Ending> {
    tokio::select! {
        biased;
        reason = control.stopped() => Err(reason.into()),
        () = rt.wait_local_ai_off() => Err(Ending::SwitchedOff),
        done = work => Ok(done),
    }
}

/// Wait until PM has nothing on the model and nothing on its way there. No wait at all after a launch,
/// when nothing has run yet.
async fn until_quiet(slot: &LocalSlot) {
    while slot.in_flight() > 0 || slot.holds() > 0 {
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

/// The warm-up and the timed runs, with the lane held.
async fn runs<O: Outside>(
    rt: &LocalRuntime,
    guard: &MeasureGuard,
    job: &Job,
    out: &O,
    claimed: &AtomicBool,
) -> std::result::Result<Found, End> {
    guard.update(|snap| snap.phase = Phase::Loading);
    // Read again although the button was refused on it: the wait before this can be five minutes.
    let mut power = vec![plugged_in(out).await?];

    let before = out.loaded().await;
    if unlisted_on_an_ollama(job, &before) {
        return Err(Ending::ServerFailed.into());
    }
    if note_loaded(rt, job, &before) == Some(false) {
        // Before the wire, and only on the server's own word that it wasn't there: the rule of the
        // model test, for its reasons (`local_ai::test_local_llm`).
        rt.mark_pm_loaded(&job.base_url, &job.model);
        claimed.store(true, Ordering::SeqCst);
    }
    if let (PsAnswer::Resident(models), Some(chat)) = (&before, &job.chat_model) {
        let chat_was_loaded =
            !chat.eq_ignore_ascii_case(&job.model) && openai_compat::model_in(models, chat);
        guard.update(|snap| snap.chat_may_reload = chat_was_loaded);
    }

    let warm_up = within(tunables::LOCAL_TEST_TOTAL_TIMEOUT, out.reply(WARMUP_TOKENS)).await;
    if let Err(failure) = warm_up {
        return Err(End {
            ending: Ending::ServerFailed,
            detail: Some(llm_gateway::local_failure_to_error(&failure, &job.model).to_string()),
        });
    }
    let loaded = out.loaded().await;
    note_loaded(rt, job, &loaded);
    if loaded == PsAnswer::NoRoute {
        // Only now that it has answered: the latch is for the rest of the session, and a proxy whose
        // server is away says the same of every address.
        rt.mark_no_unload_route(&job.base_url);
    }
    // Asked again: an Ollama that was too busy for the first question may answer this one, and then
    // the warm-up is all it has been sent.
    if unlisted_on_an_ollama(job, &loaded) {
        return Err(Ending::ServerFailed.into());
    }
    let window = out.window().await;

    let mut samples = Vec::new();
    for run in 1..=RUNS {
        guard.update(|snap| {
            snap.phase = Phase::Resting;
            snap.run = run;
        });
        tokio::time::sleep(REST).await;
        power.push(plugged_in(out).await?);
        guard.update(|snap| snap.phase = Phase::Running);
        let sample = within(RUN_TIMEOUT, out.reply(better_fit::CHAT_REPLY_TOKENS))
            .await
            .map_err(|_failure| Ending::ServerFailed)?;
        // One is enough to leave no result, and the model has better things to do than two more.
        if !local_bench::can_time(&sample) {
            return Err(Ending::TooShort.into());
        }
        samples.push(sample);
    }
    power.push(plugged_in(out).await?);
    Ok(Found {
        loaded,
        loaded_after: out.loaded().await,
        window,
        samples,
        power,
    })
}

/// Only an Ollama says what it has loaded, and this one has not listed the model. It was too busy to
/// when the button was pressed, and PM can't tell the model from one of its cloud's.
fn unlisted_on_an_ollama(job: &Job, answer: &PsAnswer) -> bool {
    job.tag.is_none() && matches!(answer, PsAnswer::Resident(_))
}

/// Whether the server says it has the model loaded, or `None` when it didn't say. Kept for the tab's
/// own line about it, which is older than this answer.
fn note_loaded(rt: &LocalRuntime, job: &Job, answer: &PsAnswer) -> Option<bool> {
    let PsAnswer::Resident(models) = answer else {
        return None;
    };
    let here = openai_compat::model_in(models, &job.model);
    rt.cache_resident(&job.base_url, &job.model, here);
    Some(here)
}

/// What the computer is running on, unless that is its battery, which ends the measurement. Not
/// knowing doesn't: the record says so instead.
async fn plugged_in<O: Outside>(out: &O) -> std::result::Result<PowerSource, Ending> {
    match out.power().await {
        PowerSource::Battery => Err(Ending::Unplugged),
        source => Ok(source),
    }
}

/// A reply with a limit on all of it: `bench_stream` puts none on its send, which a cold load can hold
/// back.
async fn within(
    limit: Duration,
    reply: impl std::future::Future<Output = LocalResult<BenchSample>>,
) -> LocalResult<BenchSample> {
    tokio::time::timeout(limit, reply)
        .await
        .unwrap_or_else(|_elapsed| {
            Err(LocalFailure {
                kind: LocalFailKind::Timeout,
                detail: "it took too long".to_string(),
            })
        })
}

/// Settle a claim made before the wire against what really happened, as the model test does. A run
/// that was stopped may never have loaded the model, and then the next to load it may be the person
/// themselves, whose model PM must not unload. When PM can't ask, the claim stands: a model PM can
/// still free does less harm than one it frees that isn't its own. It stands too while another call
/// is in the slot, a chat that took the model among them: the mark may be that call's by now.
async fn settle_ownership<O: Outside>(rt: &LocalRuntime, job: &Job, out: &O) {
    // Asked after the server's answer, so that a call which came while PM waited for it counts.
    if note_loaded(rt, job, &out.loaded().await) == Some(false) && rt.slot.in_flight() == 0 {
        rt.clear_pm_loaded(&job.base_url, &job.model);
    }
}

/// Make the record and write it, or say why there is none.
fn keep<O: Outside>(
    rt: &LocalRuntime,
    guard: &MeasureGuard,
    job: &Job,
    known: &Known,
    found: &Found,
    out: &O,
) -> Ending {
    let session = local_bench::session(&Facts {
        measured_at: chrono::Utc::now(),
        device: Some(known.device.clone()),
        hw: &known.hw,
        fit_hw: &local_ai::fit_hardware(&known.hw),
        gpu_driver: known.gpu_driver.clone(),
        base_url: &job.base_url,
        version: known.version.clone(),
        model: &job.model,
        tag: job.tag.as_ref(),
        loaded: &found.loaded,
        loaded_after: &found.loaded_after,
        window: found.window,
        samples: &found.samples,
        power: &found.power,
    });
    let Some(session) = session else {
        return Ending::TooShort;
    };
    out.with_store(|conn| store(conn, rt, guard.control(), &session))
        .unwrap_or(Ending::NotSaved)
}

/// Write one finished measurement. With the store's guard held, and only then the latch asked: a stop
/// that wins leaves nothing here, and one that comes too late belongs to somebody who is about to wait
/// for this guard, and finds the row written (a Reset then deletes it with the rest).
fn store(
    conn: &Connection,
    rt: &LocalRuntime,
    control: &MeasureControl,
    session: &Session,
) -> Ending {
    if !rt.local_ai_on() {
        return Ending::SwitchedOff;
    }
    if let Err(reason) = control.close() {
        return reason.into();
    }
    let kept = db::get_setting(conn, SPEED_MEASUREMENTS_KEY)
        .ok()
        .and_then(|stored| local_bench::append(stored.as_deref(), session))
        .is_some_and(|row| db::set_setting(conn, SPEED_MEASUREMENTS_KEY, &row).is_ok());
    if kept {
        Ending::Done
    } else {
        Ending::NotSaved
    }
}

// --- the app's side of it ----------------------------------------------------------------------

/// The configured server and this computer.
struct Here {
    app: AppHandle,
    base_url: String,
    model: String,
    token: Option<crate::secret::Secret>,
}

impl Here {
    fn token(&self) -> Option<&str> {
        self.token.as_ref().map(|t| t.expose())
    }
}

/// How long the graphics driver's own tool may take to say its version. It can have to wake the card.
const DRIVER_TIMEOUT: Duration = Duration::from_secs(10);

impl Outside for Here {
    async fn known(&self) -> Option<Known> {
        let device = this_computer(&self.app).await?;
        let state = self.app.state::<AppState>();
        {
            let conn = state.conn().ok()?;
            let stored = db::get_setting(&conn, SPEED_MEASUREMENTS_KEY).ok()?;
            if !local_bench::may_write(stored.as_deref()) {
                return None;
            }
        }
        let hw = match state.local_ai.cached_hardware() {
            Some(hw) => hw,
            None => local_ai::scan_hardware(&self.app).await.ok()?,
        };
        let (gpu_driver, version) = tokio::join!(
            read_gpu_driver(&hw),
            openai_compat::server_version(&self.base_url, self.token())
        );
        // So that the result is read against the driver it was taken with, and not an earlier answer.
        state.local_ai.cache_gpu_driver(gpu_driver.clone());
        Some(Known {
            device,
            hw,
            gpu_driver,
            version,
        })
    }

    async fn loaded(&self) -> PsAnswer {
        openai_compat::ollama_ps(&self.base_url, self.token()).await
    }

    async fn window(&self) -> Option<WindowInfo> {
        openai_compat::probe_live(&self.base_url, self.token())
            .await
            .window_for(&self.model)
    }

    async fn reply(&self, max_tokens: u32) -> LocalResult<BenchSample> {
        openai_compat::bench_stream(
            &self.base_url,
            &self.model,
            self.token(),
            PROMPT,
            max_tokens,
            MAX_RUN_GEN,
        )
        .await
    }

    async fn power(&self) -> PowerSource {
        power_now(&self.app.state::<AppState>().local_ai).await
    }

    fn with_store(&self, write: impl FnOnce(&Connection) -> Ending) -> Option<Ending> {
        let state = self.app.state::<AppState>();
        let conn = state.conn().ok()?;
        Some(write(&conn))
    }
}

/// The version of the graphics driver, for the only make PM can ask.
async fn read_gpu_driver(hw: &Hardware) -> Option<String> {
    // Another make's card may sit beside an NVIDIA one, whose driver is none of its own.
    if hw.gpu_vendor.as_deref() != Some("NVIDIA") {
        return None;
    }
    let read = tokio::task::spawn_blocking(hardware::gpu_driver);
    tokio::time::timeout(DRIVER_TIMEOUT, read)
        .await
        .ok()?
        .ok()?
}

/// The same, asked once after each scan of the hardware.
pub(crate) async fn gpu_driver(rt: &LocalRuntime, hw: &Hardware) -> Option<String> {
    if let Some(known) = rt.cached_gpu_driver() {
        return known;
    }
    let driver = read_gpu_driver(hw).await;
    rt.cache_gpu_driver(driver.clone());
    driver
}

/// This computer's credential in [`DEVICE_DOMAIN`], or `None` when its id can't be read.
pub(crate) async fn this_computer(app: &AppHandle) -> Option<String> {
    let app = app.clone();
    let device = tokio::task::spawn_blocking(move || crate::location::commands::this_device(&app))
        .await
        .ok()?
        .ok()?;
    Some(crate::mods::tab::device::credential(DEVICE_DOMAIN, &device))
}

/// What the computer is running on, read now. While the watcher's own read is under way it is the
/// watcher's last one. The reading itself, never what PM has settled on from it (`PowerSnapshot::state`):
/// that lags by a minute, and calls a reading it can't make the mains.
async fn power_now(rt: &LocalRuntime) -> PowerSource {
    match local_ai::read_power_now(rt).await {
        Some(reading) => reading.source,
        None => rt.power_snapshot(std::time::Instant::now()).reading.source,
    }
}

/// Start measuring `model`, or say why not. It answers as soon as the measurement has begun: how it
/// goes is [`active_local_measure`]'s, and a result is in the recommendations once that says `done`.
#[tauri::command]
pub async fn measure_local_speed(app: AppHandle, model: String) -> Result<()> {
    crate::local_ai_switch::require_on(&app)?;
    let refuse = |why: &str| Err(Error::Other(why.into()));
    let state = app.state::<AppState>();
    let local = &state.local_ai;
    let vault = state.store_epoch();
    // Claimed before the server's address is read. Whoever saves another address from here on finds a
    // measurement to stop, and one saved before is the one that is read. Any return below lets go of it.
    let claim = local.begin_measure(&local_bench::name_of(&model, None));
    let endpoint = local_ai::configured_endpoint(&app).await?;
    let facts = Asked {
        server: match &endpoint {
            Endpoint::Unconfigured => Server::Unset,
            Endpoint::Refused => Server::Refused,
            Endpoint::Ready(base_url, _) => Server::At(base_url),
        },
        model: &model,
        listing: Listing::NotAsked,
        downloading: local.active_pull().is_some_and(|p| p.running),
        busy: claim.as_ref().err().copied(),
        power: PowerSource::Unknown,
    };
    // Twice: what PM knows by itself first, so a server that will be refused anyway is asked nothing.
    if let Some(why) = refusal(&facts) {
        return refuse(why);
    }
    let (Endpoint::Ready(base_url, token), Ok(guard)) = (&endpoint, claim) else {
        return refuse(NO_SERVER);
    };
    let token_text = token.as_ref().map(|t| t.expose());
    let tags = openai_compat::ollama_tags(base_url, token_text).await;
    let tag = tags
        .iter()
        .flatten()
        .find(|t| t.name.eq_ignore_ascii_case(&model));
    let listing = match (tag, &tags) {
        (Some(tag), _) => Listing::Row(tag),
        (None, Some(_)) => Listing::Missing,
        // No list: another server altogether, or an Ollama that didn't answer in time.
        (None, None) => match openai_compat::server_version(base_url, token_text).await {
            Some(v) if openai_compat::ollama_version(&v).is_some() => Listing::Missing,
            _ => Listing::NoList,
        },
    };
    let facts = Asked {
        listing,
        power: power_now(local).await,
        ..facts
    };
    if let Some(why) = refusal(&facts) {
        return refuse(why);
    }

    let chat_model = {
        let conn = state.conn()?;
        local_ai::role_local_model(
            Some(llm_gateway::routing_word(&conn, Role::Chat)?),
            db::get_setting(&conn, LOCAL_CHAT_MODEL_KEY)?.as_deref(),
        )
    };
    let job = Job {
        base_url: base_url.clone(),
        model: model.clone(),
        tag: tag.cloned(),
        chat_model,
    };
    let here = Here {
        app: app.clone(),
        base_url: job.base_url.clone(),
        model: job.model.clone(),
        token: token.clone(),
    };
    guard.update(|snap| snap.name = local_bench::name_of(&model, tag));
    let guard = guard.started();
    tauri::async_runtime::spawn(async move {
        let state = here.app.state::<AppState>();
        // The result belongs to the vault that is open now. If another one is by the end, the store is
        // refused, and the measurement isn't kept (I-43).
        let end = state
            .in_one_vault(async {
                // And if another one has been opened since its server was read, there is nothing to
                // begin: a task isn't part of the work that spawned it.
                if state.check_same_vault(vault).is_err() {
                    return Ending::ServerChanged.into();
                }
                run(&state.local_ai, &guard, &job, &here).await
            })
            .await;
        guard.finish(end.ending, end.detail);
        // What is loaded, and whose it is, may have changed.
        llm_gateway::ping_status(&here.app);
    });
    Ok(())
}

/// The running (or last-finished) measurement.
#[tauri::command]
pub fn active_local_measure(state: State<'_, AppState>) -> Option<MeasureSnapshot> {
    state.local_ai.active_measure()
}

/// Stop the running measurement. Returns whether there was one to stop.
#[tauri::command]
pub fn cancel_local_measure(state: State<'_, AppState>) -> bool {
    state.local_ai.stop_measure(StopReason::Cancelled)
}

#[cfg(test)]
mod tests;
