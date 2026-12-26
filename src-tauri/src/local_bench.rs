// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How fast a local model answers on this computer (#1305), the pure half: the protocol's numbers,
//! the arithmetic, the record that is kept, and the text that can be copied out. No network, no
//! database and no clock of its own, so all of it is tested here. The stream that is timed is
//! `openai_compat::bench_stream`.
//!
//! **What is timed, and why.** Three chat-sized answers, each after a rest. The card PM's estimates
//! were fitted on has two speeds: from idle it holds a fixed clock for about twenty seconds, then
//! runs 1.19-1.38x faster (`fit::GPU_BYTE_COST` has both). A chat reply is over before the change, so
//! three replies that each start from idle measure what a chat gets, on any machine, without PM
//! having to read a clock or a power draw.
//!
//! **A measurement corrects PM's figures on this computer**, and through them can change what PM picks
//! or suggests ([`corrections()`]). It switches nothing and downloads nothing. It is worked out from the
//! record on every read, which is why the record holds more than the page shows.
//!
//! **The record is a one-way door.** Sessions written today are read by whatever PM comes next, so a
//! field may be added (as an `Option`) and never renamed or given another meaning.
//!
//! **What leaves the computer** is only what someone copies out by hand, and [`copy_text`] is built
//! from a list of allowed fields. The served id is not one of them: PM's own llama-server commands
//! make it the full path of a file, which has the user's name in it.

use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::better_fit::{self, PickBasis};
use crate::fit::{self, Architecture, FitHardware, ModelSpec, Quant, QuantCandidate};
use crate::hardware::Hardware;
use crate::local_ai::served_quant;
use crate::local_catalog::{self, CatalogEntry};
use crate::local_disk;
use crate::made_by::is_invisible;
use crate::openai_compat::{
    ollama_version, BenchSample, OllamaTag, PsAnswer, ResidentModel, TokenSource, WindowInfo,
    WindowSource,
};
use crate::power::PowerSource;

mod corrections;
#[cfg(test)]
pub(crate) mod fixture;

pub use corrections::{corrections, Corrections, Standing};

// --- the protocol ------------------------------------------------------------------------------

/// The rest before each timed run, so it starts from idle. Checked against the two speeds on the
/// laptop the estimates were fitted on (08-10-2026): 45 s is enough for its card to fall back.
pub const REST: Duration = Duration::from_secs(45);

/// How many replies are timed. The result is their median.
pub const RUNS: u8 = 3;

/// The length of the reply that loads the model, which is not timed. A timed one is as long as the
/// answer the chat floor is made of ([`better_fit::CHAT_REPLY_TOKENS`]).
pub const WARMUP_TOKENS: u32 = 16;

/// The longest one reply is generated for before PM hangs up and times what it has. A slow computer
/// would otherwise hold the one lane PM's own work goes through for many minutes.
pub const MAX_RUN_GEN: Duration = Duration::from_secs(60);

/// How long one timed run may take in all: the wait for its first token, then [`MAX_RUN_GEN`].
pub const RUN_TIMEOUT: Duration = Duration::from_secs(200);

/// How long a measurement waits for PM's other work to finish before it gives up.
pub const MEASURE_WAIT_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// What the model is asked. Fixed, and the one the estimates were fitted on (07-10-2026), so every
/// result is about the same work and none of it is the user's.
pub const PROMPT: &str =
    "Write a detailed, 600-word plain-English explanation of how a refrigerator \
     keeps food cold, covering the compressor, condenser, expansion valve and evaporator.";

/// A shorter reply than this has no speed: too much of it is the first token's own jitter.
const MIN_TIMED_TOKENS: u32 = 100;

/// Nor has a reply over quicker than this. A server that hands the whole answer over in one piece
/// takes no time at all, and would otherwise read as infinitely fast.
const MIN_TIMED_GEN: Duration = Duration::from_secs(1);

/// How far apart the runs may be, as a share of their median, before the result is `varied`.
const MAX_SPREAD: f64 = 0.10;

/// The share of a model that has to be on the graphics card for a run to be called resident. A load
/// wholly on the card reports the two sizes equal to the byte.
///
/// Stricter than the 5% the tab allows before it says a model spills (`local_ai::spills_gpu`), and on
/// purpose. That one words a sentence. This one decides whether a number may stand for the card's
/// speed, and 4% of a model in system memory costs about a fifth of it.
const RESIDENT_SHARE: f64 = 0.99;

/// The settings row every finished measurement is kept in: `{"v": 1, "sessions": [..]}`, oldest first.
pub const SPEED_MEASUREMENTS_KEY: &str = "local_llm_speed_measurements";

/// The domain of the per-computer credential a session carries (`mods::tab::device::credential`). Its
/// own, so a value read out of this row works in no other.
pub const DEVICE_DOMAIN: &str = "pm-speed-measure-v1";

/// The shape of the row this PM writes, and the only one it reads.
const RECORD_VERSION: u64 = 1;

/// Sessions kept in all. There is no limit of its own for one build: what its figure rests on can be
/// its first session ([`corrections`]), and with that one gone the figure would move by the noise of
/// whichever comes next.
const MAX_SESSIONS: usize = 32;

// --- the record --------------------------------------------------------------------------------

/// Where the model was while it was timed, from `/api/ps`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Residency {
    /// On the graphics card (or, on shared memory, given to the graphics), all but a sliver.
    Resident,
    /// Partly on the card, the rest in system memory.
    Spilled,
    /// None of it on this computer's separate graphics card: the server isn't using it.
    CardUnused,
    /// None of it given to the graphics of a computer whose memory is shared.
    GraphicsUnused,
    /// In system memory, on a computer with no graphics card PM can see.
    System,
    /// The server didn't say, or said something else after the last run.
    Unknown,
}

/// What `runner` can be. PM has no way to ask a server what it is, so anything but an Ollama that has
/// answered as one twice is unknown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Runner {
    Ollama,
    Unknown,
}

/// Where a build's quant was read. Only [`Self::OllamaTag`] is good enough to estimate from: a file's
/// name says whatever the person who named it wrote.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuantSource {
    /// Ollama's `/api/tags`: its own reading of the file, or the tag the file was pulled by.
    OllamaTag,
    /// The name the server gives the model.
    FileName,
}

/// The catalogue's word on how the model is built, as far as its speed goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Arch {
    Dense,
    Moe,
}

/// How PM knows the context the model was loaded with. Only the two proven sources are recorded.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextSource {
    LoadedModel,
    Slots,
}

/// Whether the model thought while it was timed, which is not whether PM asked it not to: a model that
/// never thinks may still refuse the switch.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Thinking {
    Off,
    On,
}

/// One timed reply.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(Debug))]
pub struct Run {
    pub tps: f64,
    pub tokens: u32,
    pub token_source: TokenSource,
    /// [`BenchSample::pieces`]: how much of the count arrived inside the time.
    #[serde(default)]
    pub pieces: Option<u32>,
    pub secs: f64,
    /// Stopped at [`MAX_RUN_GEN`], so it is shorter than the others may be.
    pub cut: bool,
}

/// What the computer was running on: before the load, after the last run, and the worst in between.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PowerTrace {
    pub start: PowerSource,
    pub end: PowerSource,
    pub worst: PowerSource,
}

/// One finished measurement, as it is kept. Speeds and sizes are as they were read; they are rounded
/// on the way out.
///
/// It has no `Debug` outside the tests, so a session, and the model id in it, can't be logged by
/// accident.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(Debug))]
pub struct Session {
    /// RFC 3339, UTC.
    pub measured_at: String,
    pub pm_version: String,
    pub os: String,
    /// Which computer this was, as [`DEVICE_DOMAIN`]'s credential: settings travel in a backup and in
    /// a shared vault, and two laptops can hold the same card.
    #[serde(default)]
    pub device: Option<String>,

    #[serde(default)]
    pub gpu_name: Option<String>,
    #[serde(default)]
    pub vram_gb: Option<f64>,
    #[serde(default)]
    pub gpu_driver: Option<String>,
    pub unified_memory: bool,
    #[serde(default)]
    pub gpu_bandwidth_gbps: Option<f64>,
    /// With `total_ram_gb`, the only clue to a Mac's memory speed: PM names the graphics of every one
    /// of them the same.
    #[serde(default)]
    pub cpu_brand: Option<String>,
    pub total_ram_gb: f64,

    /// `host:port`, never the address as it was typed: that can carry a password. Never copied out.
    #[serde(default)]
    pub endpoint: Option<String>,
    pub runner: Runner,
    /// What the server said, bounded.
    #[serde(default)]
    pub runner_version: Option<String>,

    /// The id as the server gives it. Never copied out, and shown only through [`shown_id`].
    pub model_id: String,
    #[serde(default)]
    pub matched_repo: Option<String>,
    #[serde(default)]
    pub quant: Option<String>,
    #[serde(default)]
    pub quant_source: Option<QuantSource>,
    /// The file's own size. Names are matched loosely, so this is how a later reader can tell a
    /// fine-tune from the catalogue's file.
    #[serde(default)]
    pub file_gb: Option<f64>,
    #[serde(default)]
    pub arch: Option<Arch>,

    #[serde(default)]
    pub served_context: Option<u32>,
    #[serde(default)]
    pub context_source: Option<ContextSource>,
    pub residency: Residency,
    #[serde(default)]
    pub size_gb: Option<f64>,
    #[serde(default)]
    pub size_vram_gb: Option<f64>,
    pub thinking: Thinking,

    pub runs: Vec<Run>,
    pub median_tps: f64,
    /// The runs' range as a share of their median.
    pub spread: f64,
    pub varied: bool,

    /// PM's own estimate for this build where it ran, uncorrected. `None` when PM can't tell which
    /// build it is or where it was.
    #[serde(default)]
    pub estimate_tps: Option<f64>,
    pub catalog_version: u32,
    pub power: PowerTrace,
}

impl Session {
    /// The catalogue's entry for it, while the catalogue still lists it.
    fn entry(&self) -> Option<&'static CatalogEntry> {
        let repo = self.matched_repo.as_deref()?;
        local_catalog::catalog()
            .entries
            .iter()
            .find(|e| e.repo == repo)
    }

    /// Its quant, only when it is one PM knows: a label read from a name is anybody's text.
    fn quant_label(&self) -> Option<String> {
        self.quant
            .as_deref()
            .and_then(Quant::from_label)
            .map(quant_label)
    }

    /// Whether it was taken on this computer. `false` when PM can't tell.
    fn is_from(&self, here: &Here) -> bool {
        self.device.is_some() && self.device.as_deref() == here.device
    }

    /// When it was taken, or `None` when that can't be read.
    fn taken(&self) -> Option<DateTime<Utc>> {
        DateTime::parse_from_rfc3339(&self.measured_at)
            .ok()
            .map(|at| at.with_timezone(&Utc))
    }

    /// Whether it ran on memory the processor and the graphics share.
    fn is_shared(&self) -> bool {
        self.unified_memory
    }

    /// Whether PM knew which build it was. An estimate is only made for a known one, so it answers by
    /// itself except where PM couldn't see the model at all and made none.
    fn build_known(&self) -> bool {
        self.estimate_tps.is_some()
            || (self.residency == Residency::Unknown
                && self.matched_repo.is_some()
                && self.quant.is_some()
                && self.quant_source == Some(QuantSource::OllamaTag))
    }
}

/// Everything one measurement learned, as the job that ran it hands it over.
pub struct Facts<'a> {
    pub measured_at: DateTime<Utc>,
    /// This computer's credential in [`DEVICE_DOMAIN`]. `None` when it couldn't be read, and the
    /// session then belongs to no computer PM can name.
    pub device: Option<String>,
    pub hw: &'a Hardware,
    /// `hw` as the speed estimate reads it.
    pub fit_hw: &'a FitHardware,
    pub gpu_driver: Option<String>,
    pub base_url: &'a str,
    /// `openai_compat::server_version`'s answer.
    pub version: Option<String>,
    /// The id the server lists the model under.
    pub model: &'a str,
    /// Its row in Ollama's `/api/tags`, when there is one.
    pub tag: Option<&'a OllamaTag>,
    /// `/api/ps` after the warm-up.
    pub loaded: &'a PsAnswer,
    /// `/api/ps` again, after the last run.
    pub loaded_after: &'a PsAnswer,
    /// The context the server proved it loaded the model with.
    pub window: Option<WindowInfo>,
    /// The timed replies, in order, without the warm-up.
    pub samples: &'a [BenchSample],
    /// Every reading of the power supply, in order.
    pub power: &'a [PowerSource],
}

/// The record of a finished measurement, or `None` when a reply was too short to time.
pub fn session(facts: &Facts) -> Option<Session> {
    let runs: Vec<Run> = facts.samples.iter().map(timed).collect::<Option<_>>()?;
    let summary = summarise(&runs.iter().map(|r| r.tps).collect::<Vec<_>>())?;

    let basis = better_fit::basis_for(facts.fit_hw);
    let row = resident_row(facts.loaded, facts.model);
    let residency = settled(
        residency_of(row, basis),
        residency_of(resident_row(facts.loaded_after, facts.model), basis),
    );
    let sized = row.filter(|r| r.size_gb > 0.0);

    let build = Build::of(facts.model, facts.tag);
    let (served_context, context_source) = match facts.window {
        Some(WindowInfo {
            tokens,
            source: WindowSource::LoadedModel,
        }) => (Some(tokens), Some(ContextSource::LoadedModel)),
        Some(WindowInfo {
            tokens,
            source: WindowSource::Slots,
        }) => (Some(tokens), Some(ContextSource::Slots)),
        // A trained capacity or PM's own floor is not the context this ran at.
        _ => (None, None),
    };
    let version = facts
        .version
        .as_deref()
        .map(|v| clean(v, MAX_PRINTED))
        .filter(|v| !v.is_empty());
    let is_ollama = version.as_deref().and_then(ollama_version).is_some()
        && matches!(facts.loaded, PsAnswer::Resident(_));

    Some(Session {
        measured_at: facts.measured_at.to_rfc3339_opts(SecondsFormat::Secs, true),
        pm_version: env!("CARGO_PKG_VERSION").to_string(),
        os: facts.hw.platform.clone(),
        device: facts.device.clone(),
        gpu_name: facts.hw.gpu_name.clone(),
        vram_gb: facts.hw.vram_gb,
        gpu_driver: facts.gpu_driver.clone(),
        unified_memory: facts.hw.unified_memory,
        gpu_bandwidth_gbps: facts.hw.gpu_bandwidth_gbps,
        cpu_brand: facts.hw.cpu_brand.clone(),
        total_ram_gb: facts.hw.total_ram_gb,
        endpoint: host_and_port(facts.base_url),
        runner: if is_ollama {
            Runner::Ollama
        } else {
            Runner::Unknown
        },
        runner_version: version,
        model_id: facts.model.to_string(),
        matched_repo: build.entry.map(|e| e.repo.clone()),
        quant: build.quant.map(|(quant, _)| quant_label(quant)),
        quant_source: build.quant.map(|(_, source)| source),
        file_gb: build.file_gb,
        arch: build.arch(),
        served_context,
        context_source,
        residency,
        size_gb: sized.map(|r| r.size_gb),
        size_vram_gb: sized.map(|r| r.size_vram_gb),
        thinking: if facts.samples.iter().any(|s| s.thought) {
            Thinking::On
        } else {
            Thinking::Off
        },
        runs,
        median_tps: summary.median,
        spread: summary.spread,
        varied: summary.varied,
        estimate_tps: estimate(&build, residency, facts.fit_hw),
        catalog_version: local_catalog::catalog().catalog_version,
        power: power_trace(facts.power),
    })
}

// --- the arithmetic ----------------------------------------------------------------------------

/// Tokens a second between the first token and the last, or `None` for a reply too short to say. The
/// first token is where the clock starts, so it is not one of those the time was spent on.
fn speed(tokens: u32, gen_time: Duration) -> Option<f64> {
    (tokens >= MIN_TIMED_TOKENS && gen_time >= MIN_TIMED_GEN)
        .then(|| f64::from(tokens - 1) / gen_time.as_secs_f64())
}

/// Whether a reply was long enough to have a speed. With one that wasn't there is no [`session`], so
/// the job needn't take the rest.
pub fn can_time(sample: &BenchSample) -> bool {
    timed(sample).is_some()
}

fn timed(sample: &BenchSample) -> Option<Run> {
    Some(Run {
        tps: speed(sample.tokens, sample.gen_time)?,
        tokens: sample.tokens,
        token_source: sample.token_source,
        pieces: sample.pieces,
        secs: sample.gen_time.as_secs_f64(),
        cut: sample.cut,
    })
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Summary {
    median: f64,
    spread: f64,
    varied: bool,
}

fn summarise(speeds: &[f64]) -> Option<Summary> {
    let mut sorted = speeds.to_vec();
    sorted.sort_by(f64::total_cmp);
    let (min, max) = (*sorted.first()?, *sorted.last()?);
    let middle = sorted.len() / 2;
    let median = if sorted.len() % 2 == 1 {
        sorted[middle]
    } else {
        (sorted[middle - 1] + sorted[middle]) / 2.0
    };
    let spread = (max - min) / median;
    Some(Summary {
        median,
        spread,
        varied: spread > MAX_SPREAD,
    })
}

/// The server's own row for the model, when it lists one.
fn resident_row<'a>(answer: &'a PsAnswer, model: &str) -> Option<&'a ResidentModel> {
    match answer {
        PsAnswer::Resident(models) => models.iter().find(|m| m.model.eq_ignore_ascii_case(model)),
        PsAnswer::NoRoute | PsAnswer::Unknown => None,
    }
}

/// Where one `/api/ps` row puts the model. Nothing is guessed: without a row, or with one that has no
/// size in it, PM doesn't know.
fn residency_of(row: Option<&ResidentModel>, basis: PickBasis) -> Residency {
    let Some(row) = row.filter(|r| r.size_gb > 0.0) else {
        return Residency::Unknown;
    };
    if row.size_vram_gb >= RESIDENT_SHARE * row.size_gb {
        Residency::Resident
    } else if row.size_vram_gb > 0.0 {
        Residency::Spilled
    } else {
        match basis {
            PickBasis::Gpu => Residency::CardUnused,
            PickBasis::Shared => Residency::GraphicsUnused,
            PickBasis::System => Residency::System,
        }
    }
}

/// A model that moved while it was being timed was in two places, and the runs are about neither.
fn settled(before: Residency, after: Residency) -> Residency {
    if before == after {
        before
    } else {
        Residency::Unknown
    }
}

/// Which file was timed, as far as PM can tell.
struct Build {
    entry: Option<&'static CatalogEntry>,
    quant: Option<(Quant, QuantSource)>,
    file_gb: Option<f64>,
}

impl Build {
    fn of(model: &str, tag: Option<&OllamaTag>) -> Self {
        Build {
            entry: local_catalog::match_served(model, tag.and_then(|t| t.parameter_size_b)),
            quant: tag
                .and_then(served_quant)
                .map(|q| (q, QuantSource::OllamaTag))
                .or_else(|| quant_in_name(model).map(|q| (q, QuantSource::FileName))),
            file_gb: tag
                .filter(|t| t.size_bytes > 0)
                .map(|t| t.size_bytes as f64 / 1_073_741_824.0),
        }
    }

    fn arch(&self) -> Option<Arch> {
        match local_catalog::entry_to_spec(self.entry?).arch {
            Architecture::Dense => Some(Arch::Dense),
            Architecture::Moe => Some(Arch::Moe),
            Architecture::Ssm => None,
        }
    }

    /// The build as the speed estimate takes it. A catalogue entry, a quant the server itself named
    /// and the catalogue's own decode bytes for that quant, or nothing: with any of them missing the
    /// estimate would be about some other file.
    fn to_estimate(&self) -> Option<(ModelSpec, QuantCandidate)> {
        let entry = self.entry?;
        let Some((quant, QuantSource::OllamaTag)) = self.quant else {
            return None;
        };
        let candidate = QuantCandidate {
            quant,
            weight_gb: self.file_gb.unwrap_or_default(),
            decode: Some(local_catalog::decode_for(entry, quant)?),
        };
        let spec = local_catalog::entry_to_spec(entry);
        (spec.arch != Architecture::Ssm).then_some((spec, candidate))
    }
}

/// PM's own figure for the build where it ran, as `fit` works it out: from the card's bandwidth when
/// any of it was on the card, else from system memory. None for a model on a card whose memory PM
/// couldn't read: the tab makes no estimate for that card either, and a made-up one would be kept.
fn estimate(build: &Build, residency: Residency, hw: &FitHardware) -> Option<f64> {
    let (spec, candidate) = build.to_estimate()?;
    match residency {
        Residency::Resident | Residency::Spilled if hw.vram_gb.is_none() && !hw.unified_memory => {
            None
        }
        Residency::Resident | Residency::Spilled => fit::gpu_tokens_per_sec(&spec, &candidate, hw),
        Residency::CardUnused | Residency::GraphicsUnused | Residency::System => {
            Some(fit::system_tokens_per_sec(&spec, &candidate))
        }
        Residency::Unknown => None,
    }
    .filter(|tps| *tps > 0.0)
}

/// The quant a served name spells out: after a colon or an `@`, or at the end of a file's name.
fn quant_in_name(id: &str) -> Option<Quant> {
    let name = last_part(id);
    let name = match name.len().checked_sub(GGUF.len()) {
        Some(at) if ends_in_gguf(name) => &name[..at],
        _ => name,
    };
    name.rsplit([':', '@'])
        .next()
        .and_then(Quant::from_label)
        .or_else(|| local_disk::quant_from_name(name).and_then(|label| Quant::from_label(&label)))
}

/// A quant as everyone writes it, which is what its variant is called.
fn quant_label(quant: Quant) -> String {
    format!("{quant:?}")
}

fn power_trace(readings: &[PowerSource]) -> PowerTrace {
    // Not knowing is worse than the mains and better than a battery.
    let rank = |source: &PowerSource| match source {
        PowerSource::Ac => 0,
        PowerSource::Unknown => 1,
        PowerSource::Battery => 2,
    };
    PowerTrace {
        start: readings.first().copied().unwrap_or_default(),
        end: readings.last().copied().unwrap_or_default(),
        worst: readings
            .iter()
            .copied()
            .max_by_key(rank)
            .unwrap_or_default(),
    }
}

/// `host:port` of an address, and nothing else of it: one can be typed with a name and a password in
/// front of the host.
fn host_and_port(base_url: &str) -> Option<String> {
    let url = reqwest::Url::parse(base_url).ok()?;
    Some(format!(
        "{}:{}",
        url.host_str()?,
        url.port_or_known_default()?
    ))
}

/// How far two readings of one card's memory may differ. Its size is a fact, but it is read by more
/// than one tool, and a number doesn't always come back from JSON exactly as it went in.
const SAME_VRAM_GB: f64 = 0.1;

fn same_card(a: (&Option<String>, Option<f64>), b: (&Option<String>, Option<f64>)) -> bool {
    let same_memory = match (a.1, b.1) {
        (Some(a), Some(b)) => (a - b).abs() <= SAME_VRAM_GB,
        (None, None) => true,
        _ => false,
    };
    a.0 == b.0 && same_memory
}

// --- keeping it --------------------------------------------------------------------------------

/// The stored row as JSON, or `None` when it isn't one this PM may write over: not JSON, not the shape
/// PM writes, or a later PM's.
fn read_row(stored: Option<&str>) -> Option<Value> {
    let Some(text) = stored.filter(|s| !s.trim().is_empty()) else {
        return Some(serde_json::json!({ "v": RECORD_VERSION, "sessions": [] }));
    };
    let row: Value = serde_json::from_str(text).ok()?;
    let ours = row.get("v").and_then(Value::as_u64) == Some(RECORD_VERSION)
        && row.get("sessions").is_some_and(Value::is_array);
    ours.then_some(row)
}

/// Whether [`append`] would add to this row, for the job to know before it takes minutes.
pub fn may_write(stored: Option<&str>) -> bool {
    read_row(stored).is_some()
}

/// The row with `session` added at the end, or `None` when PM must leave the row alone, and the
/// measurement is then not kept.
///
/// Sessions are moved about as JSON and never as [`Session`]s, so one this PM can't read (a newer one
/// has a word for something new) is carried over as it stands. It takes up a place like any other: the
/// oldest go first when there are too many, whoever wrote them.
pub fn append(stored: Option<&str>, session: &Session) -> Option<String> {
    let mut row = read_row(stored)?;
    let sessions = row.get_mut("sessions")?.as_array_mut()?;
    sessions.push(serde_json::to_value(session).ok()?);
    let too_many = sessions.len().saturating_sub(MAX_SESSIONS);
    sessions.drain(..too_many);
    Some(row.to_string())
}

fn read_session(kept: &Value) -> Option<Session> {
    Session::deserialize(kept).ok()
}

// --- reading it back ---------------------------------------------------------------------------

/// Every kept session this PM can read, oldest first.
pub fn kept(stored: Option<&str>) -> Vec<Session> {
    read_row(stored)
        .as_ref()
        .and_then(|row| row.get("sessions"))
        .and_then(Value::as_array)
        .map(|sessions| sessions.iter().filter_map(read_session).collect())
        .unwrap_or_default()
}

/// Whether anything was measured after `then`.
pub fn any_since(kept: &[Session], then: DateTime<Utc>) -> bool {
    kept.iter().any(|s| s.taken().is_some_and(|at| at > then))
}

/// The time to put on something the person does now, so that it is after everything kept here: a clock
/// that was some hours ahead during a measurement and has been put right would otherwise date it before
/// one. A session from further ahead than a day is left out, or it would hold for as long.
pub fn now_after(kept: &[Session], now: DateTime<Utc>) -> DateTime<Utc> {
    kept.iter()
        .filter_map(Session::taken)
        .filter(|at| *at <= now + chrono::Duration::days(1))
        .fold(now, DateTime::max)
}

/// What had been measured by `then`. A session whose time can't be read was there all along.
pub fn until(kept: &[Session], then: DateTime<Utc>) -> Vec<Session> {
    kept.iter()
        .filter(|s| s.taken().is_none_or(|at| at <= then))
        .cloned()
        .collect()
}

/// This computer as it is now, which is what a kept session is read against. All of it: the driver and
/// the server's version are for the words only, and stay out of what PM's figures are corrected with.
pub struct Here<'a> {
    /// The same credential a session is stored with, or `None` when it couldn't be read.
    pub device: Option<&'a str>,
    pub hw: &'a Hardware,
}

/// What else the page's words need.
pub struct Now {
    /// The zone PM keeps days in, for the date in the copied text.
    pub zone: Tz,
    /// `None` when PM can't ask, or didn't.
    pub gpu_driver: Option<String>,
    /// `openai_compat::server_version`'s answer, and `None` when the server gave none.
    pub server_version: Option<String>,
}

/// What a computer has another version of than when a measurement was taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Changed {
    Driver,
    Server,
}

/// One kept measurement as the page shows it. Every number is already rounded, and everything that
/// takes a decision is decided here.
#[derive(Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(Debug))]
pub struct SpeedRow {
    pub measured_at: String,
    /// The catalogue's name and the quant, or the served id for a model PM doesn't list.
    pub name: String,
    /// It was taken on this computer. `false` when PM can't tell.
    pub this_computer: bool,
    /// The graphics card in it then is the one in this computer now.
    pub same_card: bool,
    pub gpu_name: Option<String>,
    pub tps: f64,
    pub runs: Vec<f64>,
    /// `None` when PM made no estimate.
    pub estimate_tps: Option<f64>,
    /// It ran on memory the processor and the graphics share, where PM shows no speed that wasn't
    /// measured.
    pub shared_memory: bool,
    pub spread_pct: u32,
    pub varied: bool,
    pub residency: Residency,
    /// How much of a spilled model ran from system memory, in whole percent.
    pub off_card_pct: Option<u32>,
    /// Whether that is quick enough for chat, said only of the card that is in this computer now.
    pub quick_enough: Option<bool>,
    pub thinking: bool,
    /// PM couldn't tell what the computer was running on, at one reading or more.
    pub power_unknown: bool,
    /// PM knows which build this is, so an estimate that is missing is missing for another reason.
    pub build_known: bool,
    /// What it does to PM's figures now.
    pub standing: Standing,
    /// What PM's figure for its build is corrected to, and that over PM's own estimate. `None` when it
    /// doesn't count.
    pub applied_tps: Option<f64>,
    pub factor: Option<f64>,
    /// The catalogue's entry it was matched to.
    pub repo: Option<String>,
    /// A mixture of experts, whose measurement corrects its own model only.
    pub moe: bool,
    /// Only for the newest measurement of a build that counts, and only when both versions are known.
    pub changed_since: Option<Changed>,
    /// What Copy results puts on the clipboard.
    pub copy_text: String,
}

/// The kept measurements ([`kept`]) as the page shows them, newest first. What each does to PM's
/// figures is read from the very working-out that corrects them.
pub fn rows(kept: &[Session], here: &Here, now: &Now) -> Vec<SpeedRow> {
    kept.iter()
        .zip(corrections::read(kept, here).sessions)
        .rev()
        .map(|(session, reading)| speed_row(session, &reading, here, now))
        .collect()
}

/// What is known to have changed since a measurement. Not knowing one of the two versions is no
/// change: a server that is off has none.
fn changed_since(session: &Session, now: &Now) -> Option<Changed> {
    let differs = |then: &Option<String>, now: &Option<String>| {
        then.is_some() && now.is_some() && then != now
    };
    let server = now
        .server_version
        .as_deref()
        .map(|v| clean(v, MAX_PRINTED))
        .filter(|v| ollama_version(v).is_some());
    if differs(&session.gpu_driver, &now.gpu_driver) {
        Some(Changed::Driver)
    } else if session.runner == Runner::Ollama && differs(&session.runner_version, &server) {
        Some(Changed::Server)
    } else {
        None
    }
}

fn speed_row(
    session: &Session,
    reading: &corrections::Reading,
    here: &Here,
    now: &Now,
) -> SpeedRow {
    let this_computer = session.is_from(here);
    let applied = reading.applied.as_ref();
    let same_card = same_card(
        (&session.gpu_name, session.vram_gb),
        (&here.hw.gpu_name, here.hw.vram_gb),
    );
    let speaks_for_the_card = session.residency == Residency::Resident
        && session.vram_gb.is_some()
        && !session.is_shared()
        && this_computer
        && same_card;
    SpeedRow {
        measured_at: session.measured_at.clone(),
        name: shown_name(session),
        this_computer,
        same_card,
        gpu_name: session.gpu_name.as_deref().map(|n| clean(n, MAX_PRINTED)),
        tps: one_decimal(session.median_tps),
        runs: session.runs.iter().map(|r| one_decimal(r.tps)).collect(),
        estimate_tps: session.estimate_tps.map(one_decimal),
        shared_memory: session.is_shared(),
        spread_pct: percent(session.spread),
        varied: session.varied,
        residency: session.residency,
        off_card_pct: off_card_pct(session),
        quick_enough: speaks_for_the_card
            .then(|| better_fit::quick_enough_for_chat(session.median_tps)),
        thinking: session.thinking == Thinking::On,
        power_unknown: session.power.worst == PowerSource::Unknown,
        build_known: session.build_known(),
        standing: reading.standing,
        applied_tps: applied.map(|a| one_decimal(a.tps)),
        factor: applied.map(|a| (a.k * 100.0).round() / 100.0),
        repo: session.entry().map(|e| e.repo.clone()),
        moe: session.arch == Some(Arch::Moe),
        changed_since: (reading.newest)
            .then(|| changed_since(session, now))
            .flatten(),
        copy_text: copy_text(session, now.zone),
    }
}

fn off_card_pct(session: &Session) -> Option<u32> {
    if session.residency != Residency::Spilled {
        return None;
    }
    let size = session.size_gb.filter(|s| *s > 0.0)?;
    // Some of it was on the card and some was not, so never "0%" and never "100%".
    Some(percent(1.0 - session.size_vram_gb? / size).clamp(1, 99))
}

// --- the words ---------------------------------------------------------------------------------

/// The longest a name or a version from outside PM is printed.
const MAX_PRINTED: usize = 80;

/// The longest a served id is shown. Longer than [`MAX_PRINTED`], because the quant is at its end.
const MAX_SHOWN_ID: usize = 160;

const GGUF: &str = ".gguf";

/// The name of a kept measurement's model, for the page.
fn shown_name(session: &Session) -> String {
    name(session.entry(), session.quant_label(), &session.model_id)
}

/// The same name for a model that is about to be measured, from the id it is served under and its row
/// in Ollama's list.
pub fn name_of(model: &str, tag: Option<&OllamaTag>) -> String {
    let build = Build::of(model, tag);
    let quant = build.quant.map(|(quant, _)| quant_label(quant));
    name(build.entry, quant, model)
}

/// The catalogue's name, or for a model it doesn't list the served id, since without it nobody could
/// tell which model it was.
fn name(entry: Option<&CatalogEntry>, quant: Option<String>, id: &str) -> String {
    match (entry, quant) {
        (Some(entry), Some(quant)) => format!("{} {quant}", entry.display_name),
        (Some(entry), None) => entry.display_name.clone(),
        (None, _) => shown_id(id),
    }
}

/// A served id fit for the screen: cut to the file's name when it is a path. This is the one place the
/// page says more than [`copy_text`] does.
fn shown_id(id: &str) -> String {
    let id = id.trim();
    let shown = if is_path(id) { last_part(id) } else { id };
    let shown = clean(shown, MAX_SHOWN_ID);
    if shown.is_empty() {
        "unnamed model".to_string()
    } else {
        shown
    }
}

fn is_path(id: &str) -> bool {
    // `C:\` or `C:/`, and not `q:latest`: a model may have a name of one letter.
    let on_a_drive = matches!(
        id.as_bytes(),
        [letter, b':', b'\\' | b'/', ..] if letter.is_ascii_alphabetic()
    );
    id.starts_with(['/', '~']) || id.contains('\\') || on_a_drive || ends_in_gguf(id)
}

fn ends_in_gguf(name: &str) -> bool {
    name.len()
        .checked_sub(GGUF.len())
        .and_then(|at| name.get(at..))
        .is_some_and(|end| end.eq_ignore_ascii_case(GGUF))
}

fn last_part(id: &str) -> &str {
    id.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(id)
}

/// Text from outside PM, on one line and no longer than `max` characters, with nothing in it that
/// can't be seen.
fn clean(raw: &str, max: usize) -> String {
    let kept: String = raw
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| !c.is_control() && !is_invisible(*c))
        .take(max)
        .collect();
    kept.trim().to_string()
}

/// A measurement as plain text to paste somewhere.
///
/// **Built from a list of what may go in**, never by taking things out: the versions, the hardware,
/// the catalogue's own name, repo and quant for a model it lists, and the numbers. Never the served
/// id, the server's address or the computer's credential, and a model PM doesn't list is only called
/// that. Every string that came from outside PM goes through [`clean`].
fn copy_text(session: &Session, zone: Tz) -> String {
    let printed = |text: &Option<String>| {
        text.as_deref()
            .map(|t| clean(t, MAX_PRINTED))
            .filter(|t| !t.is_empty())
    };
    let unknown = || "unknown".to_string();

    let date = DateTime::parse_from_rfc3339(&session.measured_at).map_or_else(
        |_| "date unknown".to_string(),
        |at| at.with_timezone(&zone).format("%d-%m-%Y").to_string(),
    );
    let mut graphics = vec![
        printed(&session.gpu_name).unwrap_or_else(unknown),
        session
            .vram_gb
            .map_or("memory unknown".to_string(), |gb| format!("{gb:.1} GB")),
        printed(&session.gpu_driver)
            .map_or("driver unknown".to_string(), |v| format!("driver {v}")),
        session
            .gpu_bandwidth_gbps
            .map_or("bandwidth unknown".to_string(), |b| {
                format!("{} GB/s published", one_decimal(b))
            }),
    ];
    if session.is_shared() {
        graphics.push("shared memory".to_string());
    }

    let quant = session
        .quant_label()
        .unwrap_or_else(|| "quant unknown".to_string());
    let arch = match session.arch {
        Some(Arch::Dense) => "dense",
        Some(Arch::Moe) => "mixture of experts",
        None => "architecture unknown",
    };
    let model = match session.entry() {
        Some(entry) => format!("{} {quant} ({}), {arch}", entry.display_name, entry.repo),
        None => format!("unlisted model, {quant}"),
    };
    let server = match (session.runner, printed(&session.runner_version)) {
        (Runner::Ollama, Some(version)) => format!("Ollama {version}"),
        (Runner::Ollama, None) => "Ollama, version unknown".to_string(),
        // What some other server calls its version could be anything.
        (Runner::Unknown, _) => unknown(),
    };
    let context = match (session.served_context, session.context_source) {
        (Some(tokens), Some(source)) => format!("{tokens} ({})", wire(&source)),
        _ => unknown(),
    };
    let residency = match (session.residency, off_card_pct(session)) {
        (Residency::Unknown, _) => "residency unknown".to_string(),
        (spilled, Some(pct)) => format!("{} (about {pct}% off the card)", wire(&spilled)),
        (class, None) => wire(&class),
    };
    let runs: Vec<String> = session
        .runs
        .iter()
        .map(|r| format!("{:.1}", r.tps))
        .collect();
    let estimate = match session.estimate_tps {
        Some(tps) if session.is_shared() => {
            format!("{tps:.1} (never shown beside a model on shared memory)")
        }
        Some(tps) => format!("{tps:.1}"),
        None => unknown(),
    };

    let mut lines = vec![
        format!(
            "PM speed measurement, {date} (PM {}, {})",
            clean(&session.pm_version, MAX_PRINTED),
            clean(&session.os, MAX_PRINTED)
        ),
        format!("Graphics: {}", graphics.join(", ")),
        format!(
            "Processor: {}, {:.1} GB memory",
            printed(&session.cpu_brand).unwrap_or_else(unknown),
            session.total_ram_gb
        ),
        format!("Server: {server}"),
        format!("Model: {model}"),
        format!(
            "Context {context}, {residency}, thinking {}",
            wire(&session.thinking)
        ),
        format!(
            "Runs: {} tok/s; median {:.1}; spread {}%",
            runs.join(", "),
            session.median_tps,
            percent(session.spread)
        ),
        format!("PM's estimate: {estimate}"),
    ];
    // Only the on-card figure is halved, so only beside one of those.
    let on_card = matches!(session.residency, Residency::Resident | Residency::Spilled);
    if session.arch == Some(Arch::Moe) && session.estimate_tps.is_some() && on_card {
        lines.push(
            "Mixture of experts: PM halves its estimate for these and has timed none.".to_string(),
        );
    }
    lines.push(format!(
        "Power: {} to {} (worst {})",
        wire(&session.power.start),
        wire(&session.power.end),
        wire(&session.power.worst)
    ));
    lines.join("\n")
}

/// The word a value is stored as, which is the word it is copied out as.
fn wire<T: Serialize>(value: &T) -> String {
    match serde_json::to_value(value) {
        Ok(Value::String(word)) => word,
        _ => "unknown".to_string(),
    }
}

fn one_decimal(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

fn percent(share: f64) -> u32 {
    (share * 100.0).round() as u32
}

#[cfg(test)]
mod tests;
