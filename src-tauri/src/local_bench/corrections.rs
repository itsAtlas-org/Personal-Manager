// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the kept measurements do to PM's speed figures on this computer (#1305). Pure: the sessions
//! and this computer's hardware in, factors out.
//!
//! A factor `k` is a measured speed over PM's own estimate for the same build in the same place, and
//! it is worked out again on every read, from today's constants and today's catalogue. The estimate
//! kept in a session is for showing only: dividing by it after a refit would correct twice.
//!
//! **Three tiers.** A measured build uses its own `k`, so it shows what was measured. Its model's
//! other builds use the median of that model's builds. Every other model uses the median over the
//! measured dense models: a mixture of experts' `k` says as much about the halving PM gives those
//! untimed (`fit::MOE_GPU_FACTOR`) as about the card, so it corrects its own model and no other.
//!
//! **A new measurement moves a figure only when it says something new** ([`replay`]): runs of one
//! model on one card differ by several percent, and a pick on the edge of the chat floor would
//! otherwise flip back and forth.
//!
//! **What makes a measurement stop counting** is another computer or another card. A new driver or
//! server version only changes what is said of it, and is no input here: a server that can't be
//! reached has no version, and the pick must not depend on whether it is running.

use std::ops::RangeInclusive;

use super::{
    estimate, same_card, summarise, Build, Here, QuantSource, Residency, Session, MAX_SPREAD,
};
use crate::better_fit::{self, PickBasis};
use crate::fit::{Architecture, FitHardware, Quant, SpeedCorrection};
use crate::local_catalog::{self, CatalogEntry};
use crate::power::PowerSource;

/// How many of a build's latest sessions are pooled.
const POOL: usize = 3;

/// How far a build's pooled median has to move before it replaces the one in use, unless the runs
/// behind that one were further apart themselves.
const MIN_SHIFT: f64 = 0.05;

/// How far the measured file's size may be from the catalogue's file of that quant. Names are matched
/// loosely, so a fine-tune can carry a catalogue name; one of another size reads another number of
/// bytes for each token and its speed says nothing about the listed build.
///
/// Under half of 8.7%, the smallest step between two neighbouring builds in the catalogue (gemma 4
/// 26B A4B, Q5_K_M to Q6_K), so no size is right for two of them; and well over the catalogue's own
/// rounding to 0.01 GB, which is 1.2% of its smallest file. (With a projector in it, one build's file can
/// be as large as the next one's without. The quant is never read from the size, so that is no harm.)
pub(super) const SIZE_TOLERANCE: f64 = 0.04;

/// What a kept measurement does to PM's figures now, or the first reason it does nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Standing {
    /// Its runs are behind the figure in use for its build.
    Corrects,
    /// It counts, and is too close to the figure in use to move it.
    Agrees,
    /// Newer measurements of the same build have taken its place.
    Replaced,
    OtherComputer,
    OtherCard,
    Spilled,
    CardUnused,
    GraphicsUnused,
    /// The server didn't say where the model was.
    PlaceUnknown,
    /// Not on the mains at every reading, or PM couldn't tell.
    NotOnMains,
    Varied,
    /// The server counted clearly more tokens than it sent, so the time isn't theirs.
    Miscounted,
    /// No build in the catalogue PM can be sure it is.
    BuildUnknown,
    /// The file isn't the size of the catalogue's.
    SizeDiffers,
    /// PM couldn't read how much memory the graphics have, so it has no figure to correct.
    NoEstimate,
    /// Outside [`band`].
    FarOff,
}

/// A session that counts, and what it is about.
struct Counted<'a> {
    /// Its place in the list it was read from.
    at: usize,
    session: &'a Session,
    entry: &'static CatalogEntry,
    quant: Quant,
    basis: PickBasis,
    /// PM's uncorrected estimate, today.
    est: f64,
    moe: bool,
}

/// The factors for one measured model.
#[derive(Clone, Debug, PartialEq)]
struct Model {
    repo: String,
    moe: bool,
    /// The median over its measured builds, for the builds that weren't.
    k: f64,
    builds: [Option<f64>; Quant::COUNT],
}

/// What the measurements change on this computer. Made by [`corrections`] and nowhere else, and read
/// through [`Self::hw_for`].
#[derive(Clone, Debug, PartialEq)]
pub struct Corrections {
    basis: PickBasis,
    models: Vec<Model>,
    /// For every model that wasn't measured: the median over the measured dense ones.
    others: Option<f64>,
}

impl Corrections {
    /// No measurement at all.
    pub const NONE: Corrections = Corrections {
        basis: PickBasis::Gpu,
        models: Vec::new(),
        others: None,
    };

    pub fn is_none(&self) -> bool {
        self.models.is_empty()
    }

    /// The machine as the model of `repo` is to be sized on it. Every place that sizes a model asks
    /// for its own: the factor is the model's, not the machine's.
    pub fn hw_for(&self, base: &FitHardware, repo: &str) -> FitHardware {
        let own = self.models.iter().find(|m| m.repo == repo);
        let Some(k) = own.map(|m| m.k).or(self.others) else {
            return *base;
        };
        let mut speed = SpeedCorrection {
            builds: own.map_or(SpeedCorrection::NONE.builds, |m| m.builds),
            own: own.is_some(),
            ..SpeedCorrection::NONE
        };
        match self.basis {
            PickBasis::Gpu => speed.card = Some(k),
            PickBasis::Shared => speed.shared = Some(k),
            PickBasis::System => speed.system = Some(k),
        }
        FitHardware { speed, ..*base }
    }
}

/// The corrections `kept` (oldest first) makes on this computer.
pub fn corrections(kept: &[Session], here: &Here) -> Corrections {
    read(kept, here).corrections
}

/// What one build is corrected to.
pub(super) struct Applied {
    /// The measured speed in use, raw.
    pub tps: f64,
    /// `tps` over PM's own estimate.
    pub k: f64,
}

/// One session's part in it.
pub(super) struct Reading {
    pub standing: Standing,
    /// What its build is corrected to. `None` when the session doesn't count.
    pub applied: Option<Applied>,
    /// The newest session that counts for its build, so the one a changed driver or server is said of.
    pub newest: bool,
}

pub(super) struct Read {
    pub corrections: Corrections,
    /// One for each session, in the order they were given.
    pub sessions: Vec<Reading>,
}

pub(super) fn read(kept: &[Session], here: &Here) -> Read {
    let hw = crate::local_ai::scanned(here.hw);
    let mut sessions = Vec::with_capacity(kept.len());
    // Every build's sessions, builds in the order they were first measured.
    let mut builds: Vec<Vec<Counted>> = Vec::new();
    for (at, session) in kept.iter().enumerate() {
        let standing = match weigh(at, session, here, &hw) {
            Ok(counted) => {
                let same = |b: &&mut Vec<Counted>| {
                    b[0].entry.repo == counted.entry.repo && b[0].quant == counted.quant
                };
                match builds.iter_mut().find(same) {
                    Some(build) => build.push(counted),
                    None => builds.push(vec![counted]),
                }
                Standing::Replaced
            }
            Err(why) => why,
        };
        sessions.push(Reading {
            standing,
            applied: None,
            newest: false,
        });
    }

    let mut models: Vec<Model> = Vec::new();
    let mut basis = Corrections::NONE.basis;
    for build in &builds {
        let first = &build[0];
        basis = first.basis;
        let Some(in_use) = replay(build) else {
            continue;
        };
        let k = in_use.tps / first.est;
        for (nth, counted) in build.iter().enumerate() {
            let reading = &mut sessions[counted.at];
            reading.standing = if in_use.behind.contains(&nth) {
                Standing::Corrects
            } else if in_use.behind.end() < &nth {
                Standing::Agrees
            } else {
                Standing::Replaced
            };
            reading.applied = Some(Applied { tps: in_use.tps, k });
            reading.newest = nth + 1 == build.len();
        }
        let at = models
            .iter()
            .position(|m| m.repo == first.entry.repo)
            .unwrap_or_else(|| {
                models.push(Model {
                    repo: first.entry.repo.clone(),
                    moe: first.moe,
                    k,
                    builds: SpeedCorrection::NONE.builds,
                });
                models.len() - 1
            });
        models[at].builds[first.quant as usize] = Some(k);
    }
    for model in &mut models {
        let ks: Vec<f64> = model.builds.iter().copied().flatten().collect();
        model.k = median(&ks).unwrap_or(model.k);
    }
    let dense: Vec<f64> = models.iter().filter(|m| !m.moe).map(|m| m.k).collect();
    Read {
        corrections: Corrections {
            basis,
            others: median(&dense),
            models,
        },
        sessions,
    }
}

/// Whether a session counts, or the first reason it doesn't.
///
/// Three things a session records are no reason. **It thought:** a second of thinking makes the same
/// kind of tokens as a second of answering, from the same bytes, so the speed is the model's either
/// way. **A run was cut at a minute:** speed is tokens over time, and a run stopped early has fewer
/// of both. **The server's version is unknown:** it answered `/api/ps` and `/api/tags`, which is all
/// that is needed to know what ran and where, and one unanswered request for a version takes nothing
/// from that.
fn weigh<'a>(
    at: usize,
    session: &'a Session,
    here: &Here,
    hw: &FitHardware,
) -> Result<Counted<'a>, Standing> {
    if !session.is_from(here) {
        return Err(Standing::OtherComputer);
    }
    if !same_card(
        (&session.gpu_name, session.vram_gb),
        (&here.hw.gpu_name, here.hw.vram_gb),
    ) {
        return Err(Standing::OtherCard);
    }
    // From where the server had it, never from where PM would size it: a fit is sized high by design
    // and can say system memory of a model that sat wholly on the card.
    let basis = match (session.residency, better_fit::basis_for(hw)) {
        (Residency::Resident, PickBasis::Gpu) => PickBasis::Gpu,
        (Residency::Resident, PickBasis::Shared) if hw.vram_gb.is_some() => PickBasis::Shared,
        (Residency::Resident, _) => return Err(Standing::NoEstimate),
        (Residency::System, PickBasis::System) => PickBasis::System,
        (Residency::Spilled, _) => return Err(Standing::Spilled),
        (Residency::CardUnused, _) | (Residency::System, PickBasis::Gpu) => {
            return Err(Standing::CardUnused)
        }
        (Residency::GraphicsUnused, _) | (Residency::System, PickBasis::Shared) => {
            return Err(Standing::GraphicsUnused)
        }
        (Residency::Unknown, _) => return Err(Standing::PlaceUnknown),
    };
    if session.power.worst != PowerSource::Ac {
        return Err(Standing::NotOnMains);
    }
    if session.varied {
        return Err(Standing::Varied);
    }
    // A server that thinks and keeps it to itself counts tokens PM never saw arrive, and the time PM
    // has is only that of the ones it did. A tenth, as between runs: some pieces hold two tokens.
    let miscounted = session.runs.iter().any(|r| {
        r.pieces
            .is_some_and(|p| f64::from(r.tokens) > f64::from(p) * (1.0 + MAX_SPREAD))
    });
    if miscounted {
        return Err(Standing::Miscounted);
    }

    let (Some(entry), Some(quant), Some(QuantSource::OllamaTag)) = (
        session.entry(),
        session.quant.as_deref().and_then(Quant::from_label),
        session.quant_source,
    ) else {
        return Err(Standing::BuildUnknown);
    };
    let build = Build {
        entry: Some(entry),
        quant: Some((quant, QuantSource::OllamaTag)),
        file_gb: session.file_gb,
    };
    let Some((spec, _)) = build.to_estimate() else {
        return Err(Standing::BuildUnknown);
    };
    if !is_the_listed_file(entry, quant, session.file_gb) {
        return Err(Standing::SizeDiffers);
    }
    let Some(est) = estimate(&build, session.residency, hw) else {
        return Err(Standing::NoEstimate);
    };
    if !band(basis, hw).contains(&(session.median_tps / est)) {
        return Err(Standing::FarOff);
    }
    Ok(Counted {
        at,
        session,
        entry,
        quant,
        basis,
        est,
        moe: spec.arch == Architecture::Moe,
    })
}

/// Whether a file of this size is the catalogue's file of that quant, near enough. Ollama's size is
/// the whole of what it pulled, so for a model that can see it may have the projector in it.
fn is_the_listed_file(entry: &CatalogEntry, quant: Quant, file_gb: Option<f64>) -> bool {
    let Some(size) = file_gb else {
        return false;
    };
    let Some(listed) = local_catalog::entry_to_spec(entry)
        .candidates
        .iter()
        .find(|c| c.quant == quant)
        .map(|c| c.weight_gb)
    else {
        return false;
    };
    [listed, listed + entry.projector_gb.unwrap_or(0.0)]
        .iter()
        .any(|gb| (size / gb - 1.0).abs() <= SIZE_TOLERANCE)
}

/// How far from PM's estimate a measurement may be and still correct it. Outside, something other
/// than the memory's speed is likelier to be the reason.
fn band(basis: PickBasis, hw: &FitHardware) -> RangeInclusive<f64> {
    match basis {
        // A published speed, the fit's own -11% to +23%, and a card at full power 1.19-1.38x faster:
        // together about 0.7 to 1.7.
        PickBasis::Gpu if hw.gpu_bandwidth_gbps.is_some() => 0.5..=2.0,
        // The 400 GB/s for a card PM doesn't know is a placeholder: a laptop card at 168 GB/s is 0.42.
        PickBasis::Gpu => 0.3..=2.5,
        // The same 400 for shared memory: published llama.cpp figures put a first M1 at about 0.22 and
        // an Ultra at about 1.4.
        PickBasis::Shared => 0.15..=2.0,
        // 40 GB/s, against 0.7 for two channels of DDR4-2400 up to 2.0 for DDR5-6400.
        PickBasis::System => 0.5..=2.5,
    }
}

/// The median in use for one build, and the sessions behind it.
struct InUse {
    tps: f64,
    spread: f64,
    behind: RangeInclusive<usize>,
}

/// One build's sessions in the order they were taken, and what they come to.
///
/// Sessions taken in the same conditions are one pool, the last three of them, and a changed driver,
/// server version or context starts a new one. The pool's median replaces the one in use only when it
/// is further from it than [`MIN_SHIFT`], or than the runs behind that one were from each other. A
/// first measurement always applies: it is closer than the estimate, which is off by up to 23% on
/// the very card it was fitted on.
fn replay(sessions: &[Counted]) -> Option<InUse> {
    let mut in_use: Option<InUse> = None;
    let mut start = 0;
    for (nth, counted) in sessions.iter().enumerate() {
        if nth > 0 && conditions_changed(sessions[nth - 1].session, counted.session) {
            start = nth;
        }
        start = start.max((nth + 1).saturating_sub(POOL));
        let runs: Vec<f64> = sessions[start..=nth]
            .iter()
            .flat_map(|c| c.session.runs.iter().map(|r| r.tps))
            .collect();
        let Some(pool) = summarise(&runs) else {
            continue;
        };
        let moves = in_use
            .as_ref()
            .is_none_or(|now| (pool.median / now.tps - 1.0).abs() > now.spread.max(MIN_SHIFT));
        if moves {
            in_use = Some(InUse {
                tps: pool.median,
                spread: pool.spread,
                behind: start..=nth,
            });
        }
    }
    in_use
}

/// Whether something that can change a speed is known to have changed between two sessions. Not
/// knowing one of the two is not a change.
fn conditions_changed(before: &Session, after: &Session) -> bool {
    fn changed<T: PartialEq>(before: &Option<T>, after: &Option<T>) -> bool {
        before.is_some() && after.is_some() && before != after
    }
    changed(&before.gpu_driver, &after.gpu_driver)
        || changed(&before.runner_version, &after.runner_version)
        || changed(&before.served_context, &after.served_context)
}

fn median(values: &[f64]) -> Option<f64> {
    summarise(values).map(|s| s.median)
}

#[cfg(test)]
mod tests;
