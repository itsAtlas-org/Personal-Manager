// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Finished measurements for the tests here and in `local_ai`.

use super::*;

pub(crate) const DEVICE: &str = "this-computer";

/// A computer with this much on its card, or none, as the scan would describe it.
pub(crate) fn computer(hw: &FitHardware) -> Hardware {
    Hardware {
        platform: "linux".to_string(),
        total_ram_gb: 64.0,
        available_ram_gb: hw.available_ram_gb,
        gpu_name: hw.vram_gb.map(|_| "Some Card".to_string()),
        vram_gb: hw.vram_gb,
        gpu_bandwidth_gbps: hw.gpu_bandwidth_gbps,
        unified_memory: hw.unified_memory,
        ..Hardware::default()
    }
}

/// The catalogue's own file of `repo` at `quant`, timed at `runs` on that computer where PM would run
/// it: wholly on its graphics, or in system memory without any. Everything about it counts.
///
/// The estimate kept in it is nonsense, because nothing may ever divide by that one.
pub(crate) fn measured(hw: &Hardware, repo: &str, quant: &str, runs: &[f64]) -> Session {
    let entry = local_catalog::catalog()
        .entries
        .iter()
        .find(|e| e.repo == repo)
        .unwrap_or_else(|| panic!("{repo} is in the catalogue"));
    let file = entry
        .quants
        .iter()
        .find(|q| q.quant == quant)
        .unwrap_or_else(|| panic!("{repo} has a {quant}"));
    let summary = summarise(runs).expect("some runs");
    let on_graphics = hw.vram_gb.is_some() || hw.unified_memory;
    let moe = local_catalog::entry_to_spec(entry).arch == Architecture::Moe;
    Session {
        measured_at: "2026-12-25T10:00:00Z".to_string(),
        pm_version: "3.247.0-alpha".to_string(),
        os: hw.platform.clone(),
        device: Some(DEVICE.to_string()),
        gpu_name: hw.gpu_name.clone(),
        vram_gb: hw.vram_gb,
        gpu_driver: None,
        unified_memory: hw.unified_memory,
        gpu_bandwidth_gbps: hw.gpu_bandwidth_gbps,
        cpu_brand: None,
        total_ram_gb: hw.total_ram_gb,
        endpoint: Some("127.0.0.1:11434".to_string()),
        runner: Runner::Ollama,
        runner_version: Some("0.33.0".to_string()),
        model_id: format!("hf.co/{repo}:{quant}"),
        matched_repo: Some(repo.to_string()),
        quant: Some(quant.to_string()),
        quant_source: Some(QuantSource::OllamaTag),
        file_gb: Some(file.file_gb + entry.projector_gb.unwrap_or(0.0)),
        arch: Some(if moe { Arch::Moe } else { Arch::Dense }),
        served_context: Some(32_768),
        context_source: Some(ContextSource::LoadedModel),
        residency: if on_graphics {
            Residency::Resident
        } else {
            Residency::System
        },
        size_gb: Some(7.0),
        size_vram_gb: Some(if on_graphics { 7.0 } else { 0.0 }),
        thinking: Thinking::Off,
        runs: runs
            .iter()
            .map(|tps| Run {
                tps: *tps,
                tokens: 300,
                token_source: TokenSource::Usage,
                pieces: Some(300),
                secs: 299.0 / tps,
                cut: false,
            })
            .collect(),
        median_tps: summary.median,
        spread: summary.spread,
        varied: summary.varied,
        estimate_tps: Some(1.0),
        catalog_version: 1,
        power: PowerTrace {
            start: PowerSource::Ac,
            end: PowerSource::Ac,
            worst: PowerSource::Ac,
        },
    }
}

/// PM's estimate of a listed build on this computer with `corrections`, unrounded: on its graphics, or
/// from system memory without any.
pub(crate) fn figure(hw: &Hardware, corrections: &Corrections, repo: &str, quant: &str) -> f64 {
    let entry = local_catalog::catalog()
        .entries
        .iter()
        .find(|e| e.repo == repo)
        .unwrap_or_else(|| panic!("{repo} is in the catalogue"));
    let spec = local_catalog::entry_to_spec(entry);
    let quant = Quant::from_label(quant).expect("a quant PM knows");
    let build = spec
        .candidates
        .iter()
        .find(|c| c.quant == quant)
        .expect("a listed build");
    let hw = corrections.hw_for(&crate::local_ai::scanned(hw), repo);
    if hw.vram_gb.is_some() {
        fit::gpu_tokens_per_sec(&spec, build, &hw).expect("an estimate")
    } else {
        fit::system_tokens_per_sec(&spec, build)
    }
}
