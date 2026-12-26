// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;
use chrono::TimeZone;
use chrono_tz::Europe::London;

const GEMMA_4: &str = "unsloth/gemma-4-12b-it-GGUF";
const GEMMA_4_TAG: &str = "hf.co/unsloth/gemma-4-12b-it-GGUF:Q3_K_M";
/// `ollama pull` of that tag, in bytes.
const GEMMA_4_BYTES: u64 = 5_690_831_667;

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-6
}

/// The laptop the estimates were fitted on.
fn laptop() -> Hardware {
    Hardware {
        platform: "linux".to_string(),
        total_ram_gb: 31.1,
        available_ram_gb: 20.0,
        cpu_brand: Some("Some Processor 9".to_string()),
        gpu_name: Some("NVIDIA GeForce RTX 5060 Laptop GPU".to_string()),
        gpu_vendor: Some("NVIDIA".to_string()),
        vram_gb: Some(7.96),
        gpu_bandwidth_gbps: Some(384.0),
        ..Hardware::default()
    }
}

/// A computer whose graphics use a slice of its own memory.
fn shared() -> Hardware {
    Hardware {
        platform: "macos".to_string(),
        gpu_name: Some("Apple Silicon GPU".to_string()),
        gpu_vendor: Some("Apple".to_string()),
        vram_gb: Some(18.0),
        gpu_bandwidth_gbps: None,
        unified_memory: true,
        ..laptop()
    }
}

fn no_card() -> Hardware {
    Hardware {
        gpu_name: None,
        gpu_vendor: None,
        vram_gb: None,
        gpu_bandwidth_gbps: None,
        ..laptop()
    }
}

fn for_fit(hw: &Hardware) -> FitHardware {
    FitHardware {
        available_ram_gb: hw.available_ram_gb,
        vram_gb: hw.vram_gb,
        gpu_bandwidth_gbps: hw.gpu_bandwidth_gbps,
        unified_memory: hw.unified_memory,
        speed: fit::SpeedCorrection::NONE,
    }
}

fn loaded(model: &str, size_gb: f64, size_vram_gb: f64) -> PsAnswer {
    PsAnswer::Resident(vec![
        // Another model beside it, which must never be taken for it.
        ResidentModel {
            model: "someone-elses:latest".to_string(),
            size_gb: 2.0,
            size_vram_gb: 0.5,
            context_length: None,
        },
        ResidentModel {
            model: model.to_string(),
            size_gb,
            size_vram_gb,
            context_length: Some(32_768),
        },
    ])
}

fn tag(name: &str, params_b: f64, bytes: u64) -> OllamaTag {
    OllamaTag {
        name: name.to_string(),
        size_bytes: bytes,
        // What Ollama 0.33.0 says of this very file. The quant comes from the tag.
        quant: None,
        parameter_size_b: Some(params_b),
        remote: false,
    }
}

/// A reply timed at `tps`: 301 tokens, so 300 of them after the first.
fn reply(tps: f64) -> BenchSample {
    BenchSample {
        tokens: 301,
        token_source: TokenSource::Usage,
        pieces: Some(290),
        gen_time: Duration::from_secs_f64(300.0 / tps),
        thought: false,
        cut: false,
    }
}

/// Nothing asked about the driver or the server.
fn in_london() -> Now {
    Now {
        zone: London,
        gpu_driver: None,
        server_version: None,
    }
}

/// A finished measurement, before it is one: gemma 4 12b Q3_K_M wholly on the laptop's card.
struct Scene {
    hw: Hardware,
    model: String,
    tag: Option<OllamaTag>,
    loaded: PsAnswer,
    loaded_after: PsAnswer,
    version: Option<String>,
    window: Option<WindowInfo>,
    samples: Vec<BenchSample>,
    power: Vec<PowerSource>,
    base_url: String,
    device: Option<String>,
}

impl Scene {
    fn new() -> Self {
        Scene {
            hw: laptop(),
            model: GEMMA_4_TAG.to_string(),
            tag: Some(tag(GEMMA_4_TAG, 11.91, GEMMA_4_BYTES)),
            loaded: loaded(GEMMA_4_TAG, 7.0, 7.0),
            loaded_after: loaded(GEMMA_4_TAG, 7.0, 7.0),
            version: Some("0.33.0".to_string()),
            window: Some(WindowInfo {
                tokens: 32_768,
                source: WindowSource::LoadedModel,
            }),
            samples: vec![reply(32.1), reply(32.6), reply(32.3)],
            power: vec![PowerSource::Ac; 5],
            base_url: "http://127.0.0.1:11434".to_string(),
            device: Some("this-computer".to_string()),
        }
    }

    /// The same measurement with the model somewhere else.
    fn placed(mut self, hw: Hardware, size_gb: f64, size_vram_gb: f64) -> Self {
        self.hw = hw;
        self.loaded = loaded(&self.model, size_gb, size_vram_gb);
        self.loaded_after = self.loaded.clone();
        self
    }

    /// The same measurement of a model from a server that has none of Ollama's own routes.
    fn served_as(mut self, id: &str) -> Self {
        self.model = id.to_string();
        self.tag = None;
        self.loaded = PsAnswer::NoRoute;
        self.loaded_after = PsAnswer::NoRoute;
        self.version = None;
        self.window = None;
        self
    }

    fn try_session(&self) -> Option<Session> {
        session(&Facts {
            measured_at: Utc.with_ymd_and_hms(2026, 12, 25, 16, 30, 0).unwrap(),
            device: self.device.clone(),
            hw: &self.hw,
            fit_hw: &for_fit(&self.hw),
            gpu_driver: Some("620.85.02".to_string()),
            base_url: &self.base_url,
            version: self.version.clone(),
            model: &self.model,
            tag: self.tag.as_ref(),
            loaded: &self.loaded,
            loaded_after: &self.loaded_after,
            window: self.window,
            samples: &self.samples,
            power: &self.power,
        })
    }

    fn session(&self) -> Session {
        self.try_session().expect("a finished measurement")
    }

    /// The session as the page would be told of it on `hw`.
    fn row_on(&self, hw: &Hardware, device: Option<&str>) -> SpeedRow {
        rows(&[self.session()], &Here { device, hw }, &in_london()).remove(0)
    }

    /// The session as the page would be told of it on the computer that took it.
    fn row(&self) -> SpeedRow {
        self.row_on(&self.hw, self.device.as_deref())
    }
}

// --- the protocol ------------------------------------------------------------------------------

#[test]
fn the_protocol_is_three_chat_sized_replies_from_idle() {
    use crate::local_slot::tunables;
    assert_eq!(RUNS, 3);
    // Longer than the twenty seconds after which the fitted card changes speed.
    assert!(REST >= Duration::from_secs(40));
    // A timed reply is long enough to time, and the warm-up is not a timed reply.
    const { assert!(better_fit::CHAT_REPLY_TOKENS >= MIN_TIMED_TOKENS) };
    const { assert!(WARMUP_TOKENS < MIN_TIMED_TOKENS) };
    // A run may use its whole wait for the first token and still generate for the whole limit.
    assert!(RUN_TIMEOUT > tunables::TIME_TO_FIRST_TOKEN_TIMEOUT + MAX_RUN_GEN);
    // A measurement never waits longer for its turn than it can take when it gets it.
    assert!(MEASURE_WAIT_TIMEOUT <= (REST + RUN_TIMEOUT) * u32::from(RUNS));
    assert_eq!(
        PROMPT,
        "Write a detailed, 600-word plain-English explanation of how a refrigerator keeps food \
         cold, covering the compressor, condenser, expansion valve and evaporator."
    );
}

// --- the arithmetic ----------------------------------------------------------------------------

#[test]
fn a_speed_is_the_tokens_after_the_first_over_the_time_between_them() {
    // The clock starts at the first token, so 301 tokens over ten seconds are 300 in ten seconds.
    assert_eq!(speed(301, Duration::from_secs(10)), Some(30.0));
    // Shorter than a hundred tokens, or over in less than a second, is no speed at all.
    assert_eq!(speed(99, Duration::from_secs(10)), None);
    assert_eq!(speed(100, Duration::from_secs(10)), Some(9.9));
    assert_eq!(speed(300, Duration::from_millis(999)), None);
    assert_eq!(speed(300, Duration::ZERO), None);
    assert_eq!(speed(0, Duration::from_secs(10)), None);
}

#[test]
fn the_result_is_the_median_and_over_a_tenth_apart_is_varied() {
    // The dev laptop's own four runs of one model, 07-10-2026.
    let fair = summarise(&[30.8, 33.7, 31.4, 33.2]).unwrap();
    assert!(close(fair.median, 32.3), "{fair:?}");
    assert_eq!((fair.spread * 100.0).round(), 9.0);
    assert!(!fair.varied);

    let apart = summarise(&[25.0, 28.0, 26.0]).unwrap();
    assert_eq!(apart.median, 26.0);
    assert_eq!((apart.spread * 100.0).round(), 12.0);
    assert!(apart.varied);

    assert_eq!(summarise(&[]), None);
}

#[test]
fn one_reply_too_short_to_time_leaves_no_result() {
    let mut scene = Scene::new();
    assert!(scene.samples.iter().all(can_time));
    scene.samples[1].tokens = 40;
    // The job asks after each reply, and must hear the same.
    assert!(!can_time(&scene.samples[1]));
    assert!(scene.try_session().is_none());
    let mut scene = Scene::new();
    scene.samples[2].gen_time = Duration::from_millis(400);
    assert!(!can_time(&scene.samples[2]));
    assert!(scene.try_session().is_none());
    let mut scene = Scene::new();
    scene.samples.clear();
    assert!(scene.try_session().is_none());
}

#[test]
fn a_run_keeps_what_it_was_worked_out_from() {
    let mut scene = Scene::new();
    scene.samples = vec![BenchSample {
        tokens: 201,
        token_source: TokenSource::Chunks,
        pieces: Some(201),
        gen_time: Duration::from_secs(50),
        thought: true,
        cut: true,
    }];
    let session = scene.session();
    assert_eq!(
        session.runs,
        [Run {
            tps: 4.0,
            tokens: 201,
            token_source: TokenSource::Chunks,
            pieces: Some(201),
            secs: 50.0,
            cut: true,
        }]
    );
    // It thought, so that is what is said of it, whatever PM asked for.
    assert_eq!(session.thinking, Thinking::On);
    assert_eq!(Scene::new().session().thinking, Thinking::Off);
}

// --- where the model was -----------------------------------------------------------------------

#[test]
fn a_run_is_resident_only_when_all_but_a_sliver_is_on_the_card() {
    let on = |hw: Hardware, size: f64, vram: f64| {
        Scene::new().placed(hw, size, vram).session().residency
    };
    assert_eq!(on(laptop(), 7.0, 7.0), Residency::Resident);
    assert_eq!(on(laptop(), 10.0, 9.9), Residency::Resident);

    // 97% on the card is a spill here, though the tab's own check calls it no spill: its slack is for
    // the words, and 3% of a model in system memory is a slower model.
    assert_eq!(on(laptop(), 10.0, 9.7), Residency::Spilled);
    let ps = loaded(GEMMA_4_TAG, 10.0, 9.7);
    let row = resident_row(&ps, GEMMA_4_TAG);
    assert!(!crate::local_ai::spills_gpu(&for_fit(&laptop()), row, None));

    // None of it on the graphics means three different things on three computers.
    assert_eq!(on(laptop(), 7.0, 0.0), Residency::CardUnused);
    assert_eq!(on(shared(), 7.0, 0.0), Residency::GraphicsUnused);
    assert_eq!(on(no_card(), 7.0, 0.0), Residency::System);
    let unread = Hardware {
        vram_gb: None,
        ..shared()
    };
    assert_eq!(on(unread, 7.0, 0.0), Residency::GraphicsUnused);
    // On shared memory the same share decides, of what the server says the graphics were given.
    assert_eq!(on(shared(), 7.0, 7.0), Residency::Resident);
    assert_eq!(on(shared(), 7.0, 5.0), Residency::Spilled);
}

#[test]
fn a_server_that_does_not_say_leaves_it_unknown() {
    let with = |answer: PsAnswer| {
        let mut scene = Scene::new();
        scene.loaded = answer.clone();
        scene.loaded_after = answer;
        scene.session()
    };
    for (answer, why) in [
        (PsAnswer::NoRoute, "no such route"),
        (PsAnswer::Unknown, "no answer"),
        (PsAnswer::Resident(Vec::new()), "nothing loaded"),
        (loaded("another:latest", 7.0, 7.0), "another model"),
        (loaded(GEMMA_4_TAG, 0.0, 0.0), "a row with no size"),
    ] {
        let session = with(answer);
        assert_eq!(session.residency, Residency::Unknown, "{why}");
        assert_eq!(session.estimate_tps, None, "{why}");
        assert_eq!(session.size_gb, None, "{why}");
    }
    // Ollama echoes the id as it was pulled, which may differ in case.
    let shouted = with(loaded(&GEMMA_4_TAG.to_uppercase(), 7.0, 7.0));
    assert_eq!(shouted.residency, Residency::Resident);
}

#[test]
fn a_model_that_moved_while_it_was_timed_is_unknown() {
    let mut scene = Scene::new();
    scene.loaded_after = loaded(GEMMA_4_TAG, 7.0, 5.0);
    assert_eq!(scene.session().residency, Residency::Unknown);
    let mut scene = Scene::new();
    scene.loaded_after = PsAnswer::Unknown;
    assert_eq!(scene.session().residency, Residency::Unknown);
    // Still a spill, if not the same one to the byte.
    let mut scene = Scene::new().placed(laptop(), 10.0, 6.0);
    scene.loaded_after = loaded(GEMMA_4_TAG, 10.0, 6.1);
    assert_eq!(scene.session().residency, Residency::Spilled);
}

// --- PM's own estimate -------------------------------------------------------------------------

#[test]
fn the_estimate_is_the_one_for_where_the_model_ran() {
    let estimate = |hw: Hardware, size: f64, vram: f64| {
        Scene::new()
            .placed(hw, size, vram)
            .session()
            .estimate_tps
            .map(one_decimal)
    };
    // On the card, whole or in part: the figure `fit` is pinned at. Off it: system memory's.
    assert_eq!(estimate(laptop(), 7.0, 7.0), Some(32.4));
    assert_eq!(estimate(laptop(), 7.0, 5.0), Some(32.4));
    assert_eq!(estimate(laptop(), 7.0, 0.0), Some(7.0));
    assert_eq!(estimate(no_card(), 7.0, 0.0), Some(7.0));
    assert_eq!(estimate(shared(), 7.0, 0.0), Some(7.0));
    // Kept raw: the record is what a later PM corrects from.
    let raw = Scene::new().session().estimate_tps.unwrap();
    assert_ne!(raw, one_decimal(raw));
}

/// A server can use a card whose memory PM couldn't read. The tab makes no estimate for that card,
/// so none is made up here to sit beside the figure, and to be kept.
#[test]
fn a_card_pm_reads_no_memory_of_has_no_estimate() {
    for vram in [7.0, 5.0] {
        let session = Scene::new().placed(no_card(), 7.0, vram).session();
        assert_eq!(session.estimate_tps, None, "{vram}");
    }
    let on_shared = Hardware {
        unified_memory: true,
        ..no_card()
    };
    let session = Scene::new().placed(on_shared, 7.0, 7.0).session();
    assert!(session.estimate_tps.is_some());
}

#[test]
fn a_build_pm_cannot_name_has_no_estimate() {
    // The quant is in the name, and a name is anybody's text: LM Studio, llama-server.
    let lm_studio = Scene::new()
        .served_as("gemma-4-12b-it-Q3_K_M")
        .placed(laptop(), 7.0, 7.0);
    let session = lm_studio.session();
    assert_eq!(session.matched_repo.as_deref(), Some(GEMMA_4));
    assert_eq!(session.quant.as_deref(), Some("Q3_K_M"));
    assert_eq!(session.quant_source, Some(QuantSource::FileName));
    assert_eq!(session.residency, Residency::Resident);
    assert_eq!(session.estimate_tps, None);
    assert!(!lm_studio.row().build_known);

    // In Ollama, but not in the catalogue.
    let mut unlisted = Scene::new();
    unlisted.model = "my-own-tune:Q4_K_M".to_string();
    unlisted.tag = Some(tag("my-own-tune:Q4_K_M", 13.0, 8_000_000_000));
    let unlisted = unlisted.placed(laptop(), 7.0, 7.0);
    let session = unlisted.session();
    assert_eq!(session.matched_repo, None);
    assert_eq!(session.arch, None);
    assert_eq!(session.quant_source, Some(QuantSource::OllamaTag));
    assert_eq!(session.estimate_tps, None);
    assert!(!unlisted.row().build_known);

    // In the catalogue, but not at that quant, so there are no bytes to work it out from.
    let mut odd = Scene::new();
    odd.model = "hf.co/unsloth/gemma-4-12b-it-GGUF:Q2_K".to_string();
    odd.tag = Some(tag(&odd.model, 11.91, 4_000_000_000));
    let odd = odd.placed(laptop(), 7.0, 7.0);
    assert_eq!(odd.session().quant.as_deref(), Some("Q2_K"));
    assert_eq!(odd.session().estimate_tps, None);
    assert!(!odd.row().build_known);

    // Known, and still no estimate, because PM couldn't see where it was.
    let mut unseen = Scene::new();
    unseen.loaded = PsAnswer::Unknown;
    assert_eq!(unseen.session().estimate_tps, None);
    assert!(unseen.row().build_known);
}

#[test]
fn a_quant_is_read_from_a_name_only_when_it_is_one_pm_knows() {
    for (id, quant) in [
        ("/models/gemma-3-4b-it-Q4_K_M.gguf", Some(Quant::Q4_K_M)),
        ("C:\\m\\gemma-3-4b-it.Q8_0.GGUF", Some(Quant::Q8_0)),
        ("ggml-org/gemma-3-4b-it-GGUF:Q4_K_M", Some(Quant::Q4_K_M)),
        ("qwen2.5-7b-instruct@q5_k_m", Some(Quant::Q5_K_M)),
        ("qwen2.5-7b-instruct", None),
        ("llama3.2:latest", None),
        ("thing-alice.gguf", None),
        (".gguf", None),
        ("", None),
    ] {
        assert_eq!(quant_in_name(id), quant, "{id}");
    }
    // Every quant is stored under a label that reads back as itself.
    for quant in [Quant::F16, Quant::Q8_0, Quant::Q3_K_M, Quant::IQ4_NL] {
        assert_eq!(Quant::from_label(&quant_label(quant)), Some(quant));
    }
}

// --- the verdict -------------------------------------------------------------------------------

#[test]
fn quick_enough_is_said_of_the_number_the_page_prints() {
    let at = |tps: f64| {
        let mut scene = Scene::new();
        scene.samples = vec![reply(tps); 3];
        scene.row()
    };
    // Both print as 30, which is the floor.
    assert_eq!(at(29.5).quick_enough, Some(true));
    assert_eq!(at(29.46).quick_enough, Some(true));
    assert_eq!(at(29.46).tps, 29.5);
    assert_eq!(at(29.4).quick_enough, Some(false));
}

#[test]
fn a_verdict_is_only_about_the_card_in_this_computer_now() {
    assert_eq!(Scene::new().row().quick_enough, Some(true));

    let silent = |row: SpeedRow, why: &str| assert_eq!(row.quick_enough, None, "{why}");
    silent(Scene::new().placed(laptop(), 7.0, 5.0).row(), "spilled");
    silent(Scene::new().placed(laptop(), 7.0, 0.0).row(), "card unused");
    silent(Scene::new().placed(no_card(), 7.0, 0.0).row(), "no card");
    silent(
        Scene::new().placed(shared(), 7.0, 7.0).row(),
        "shared memory",
    );
    let mut unseen = Scene::new();
    unseen.loaded = PsAnswer::NoRoute;
    silent(unseen.row(), "unknown");

    // The same computer with another card in it, and another computer with the same card.
    let other_card = Hardware {
        gpu_name: Some("NVIDIA GeForce RTX 5070".to_string()),
        ..laptop()
    };
    let row = Scene::new().row_on(&other_card, Some("this-computer"));
    assert!(row.this_computer && !row.same_card);
    silent(row, "another card");
    let more_memory = Hardware {
        vram_gb: Some(16.0),
        ..laptop()
    };
    let row = Scene::new().row_on(&more_memory, Some("this-computer"));
    assert!(!row.same_card, "one name, two sizes");
    let row = Scene::new().row_on(&laptop(), Some("another-computer"));
    assert!(row.same_card && !row.this_computer);
    silent(row, "another computer");

    // PM couldn't read which computer this is, now or then: no claim either way.
    assert!(!Scene::new().row_on(&laptop(), None).this_computer);
    let mut nameless = Scene::new();
    nameless.device = None;
    assert!(!nameless.row().this_computer);
}

// --- what the page is told ---------------------------------------------------------------------

#[test]
fn a_row_says_what_was_measured() {
    let scene = Scene::new();
    let row = scene.row();
    assert_eq!(row.measured_at, "2026-12-25T16:30:00Z");
    assert_eq!(row.name, "gemma 4 12b it Q3_K_M");
    // The page called it that while it ran, too.
    assert_eq!(name_of(&scene.model, scene.tag.as_ref()), row.name);
    assert_eq!(row.tps, 32.3);
    // In the order they were run.
    assert_eq!(row.runs, [32.1, 32.6, 32.3]);
    assert_eq!(row.estimate_tps, Some(32.4));
    assert_eq!(row.spread_pct, 2);
    assert_eq!(row.off_card_pct, None);
    assert!(row.this_computer && row.same_card && row.build_known);
    assert!(!row.varied && !row.thinking && !row.power_unknown && !row.shared_memory);

    let spilled = Scene::new().placed(laptop(), 10.0, 7.5).row();
    assert_eq!(spilled.off_card_pct, Some(25));
    let barely = Scene::new().placed(laptop(), 10.0, 9.89).row();
    assert_eq!(barely.off_card_pct, Some(1));
}

/// PM works a figure out for shared memory and shows it beside no model, only beside a measurement of
/// one, and the page is told which it is.
#[test]
fn shared_memory_has_an_estimate_beside_a_measurement_and_says_what_it_is() {
    let scene = Scene::new().placed(shared(), 7.0, 7.0);
    let row = scene.row();
    assert_eq!(
        row.estimate_tps,
        scene.session().estimate_tps.map(one_decimal)
    );
    assert!(row.estimate_tps.is_some());
    assert!(row.shared_memory && row.build_known);
    assert!(
        row.copy_text
            .contains("(never shown beside a model on shared memory)"),
        "{}",
        row.copy_text
    );
}

#[test]
fn the_power_kept_is_the_first_the_last_and_the_worst() {
    use PowerSource::{Ac, Battery, Unknown};
    for (readings, start, end, worst) in [
        (vec![Ac, Ac, Ac], Ac, Ac, Ac),
        (vec![Ac, Unknown, Ac], Ac, Ac, Unknown),
        (vec![Unknown, Battery, Ac], Unknown, Ac, Battery),
        (vec![], Unknown, Unknown, Unknown),
    ] {
        assert_eq!(
            power_trace(&readings),
            PowerTrace { start, end, worst },
            "{readings:?}"
        );
    }
    let mut scene = Scene::new();
    scene.power[2] = Unknown;
    assert!(scene.row().power_unknown);
}

#[test]
fn a_server_is_an_ollama_only_when_it_answers_as_one_twice() {
    let with = |version: Option<&str>, loaded: PsAnswer| {
        let mut scene = Scene::new();
        scene.version = version.map(str::to_string);
        scene.loaded = loaded;
        let session = scene.session();
        (session.runner, session.runner_version)
    };
    let list = || loaded(GEMMA_4_TAG, 7.0, 7.0);
    assert_eq!(
        with(Some("0.33.0"), list()),
        (Runner::Ollama, Some("0.33.0".to_string()))
    );
    assert_eq!(with(None, list()), (Runner::Unknown, None));
    assert_eq!(with(Some("0.33.0"), PsAnswer::NoRoute).0, Runner::Unknown);
    assert_eq!(with(Some("0.33.0"), PsAnswer::Unknown).0, Runner::Unknown);
    assert_eq!(with(Some("v2.26.0"), list()).0, Runner::Unknown);
    // The version is the server's own text, so it is cut to size before it is kept.
    let long = format!("0.33.0-{}", "x".repeat(5000));
    let (_, kept) = with(Some(&long), list());
    assert_eq!(kept.unwrap().chars().count(), MAX_PRINTED);
}

#[test]
fn only_a_context_the_server_proved_is_kept() {
    let with = |source: WindowSource| {
        let mut scene = Scene::new();
        scene.window = Some(WindowInfo {
            tokens: 8192,
            source,
        });
        let session = scene.session();
        (session.served_context, session.context_source)
    };
    assert_eq!(
        with(WindowSource::Slots),
        (Some(8192), Some(ContextSource::Slots))
    );
    assert_eq!(
        with(WindowSource::LoadedModel),
        (Some(8192), Some(ContextSource::LoadedModel))
    );
    // The trained capacity and PM's own floor are not what the model was loaded with.
    assert_eq!(with(WindowSource::ModelsMeta), (None, None));
    assert_eq!(with(WindowSource::Default), (None, None));
}

// --- what may leave the computer ---------------------------------------------------------------

#[test]
fn the_copied_text_reads_as_it_was_agreed() {
    let expected = format!(
        "PM speed measurement, 25-12-2026 (PM {}, linux)\n\
         Graphics: NVIDIA GeForce RTX 5060 Laptop GPU, 8.0 GB, driver 620.85.02, 384 GB/s published\n\
         Processor: Some Processor 9, 31.1 GB memory\n\
         Server: Ollama 0.33.0\n\
         Model: gemma 4 12b it Q3_K_M (unsloth/gemma-4-12b-it-GGUF), dense\n\
         Context 32768 (loaded_model), resident, thinking off\n\
         Runs: 32.1, 32.6, 32.3 tok/s; median 32.3; spread 2%\n\
         PM's estimate: 32.4\n\
         Power: ac to ac (worst ac)",
        env!("CARGO_PKG_VERSION")
    );
    assert_eq!(Scene::new().row().copy_text, expected);
}

#[test]
fn what_pm_does_not_know_is_copied_as_unknown() {
    let mut scene = Scene::new().served_as("something-of-mine");
    scene.hw = no_card();
    scene.hw.cpu_brand = None;
    let mut session = scene.session();
    session.gpu_driver = None;
    let text = copy_text(&session, London);
    for line in [
        "Graphics: unknown, memory unknown, driver unknown, bandwidth unknown",
        "Processor: unknown, 31.1 GB memory",
        "Server: unknown",
        "Model: unlisted model, quant unknown",
        "Context unknown, residency unknown, thinking off",
        "PM's estimate: unknown",
    ] {
        assert!(text.lines().any(|l| l == line), "{line}\n---\n{text}");
    }
}

#[test]
fn the_copied_date_is_the_day_it_was_where_the_person_is() {
    let mut session = Scene::new().session();
    session.measured_at = "2026-12-31T23:30:00Z".to_string();
    assert!(copy_text(&session, London).contains("31-12-2026"));
    assert!(copy_text(&session, chrono_tz::Asia::Shanghai).contains("01-01-2027"));
    session.measured_at = "yesterday".to_string();
    assert!(copy_text(&session, London).contains("date unknown"));
}

#[test]
fn a_mixture_of_experts_is_flagged_in_the_copied_text() {
    let mut scene = Scene::new();
    scene.model = "hf.co/unsloth/Qwen3.6-35B-A3B-GGUF:Q4_K_M".to_string();
    scene.tag = Some(tag(&scene.model, 34.66, 22_000_000_000));
    let scene = scene.placed(laptop(), 22.0, 7.0);
    let session = scene.session();
    assert_eq!(session.arch, Some(Arch::Moe));
    let text = copy_text(&session, London);
    assert!(
        text.contains("Mixture of experts: PM halves its estimate for these and has timed none."),
        "{text}"
    );
    assert!(text.contains("spilled (about 68% off the card)"), "{text}");
    assert!(!Scene::new().row().copy_text.contains("Mixture"));
}

/// Only the on-card figure is halved, so only beside that one is it said.
#[test]
fn the_halving_is_said_only_of_an_estimate_that_was_halved() {
    let mut scene = Scene::new();
    scene.model = "hf.co/unsloth/Qwen3.6-35B-A3B-GGUF:Q4_K_M".to_string();
    scene.tag = Some(tag(&scene.model, 34.66, 22_000_000_000));
    let session = scene.placed(no_card(), 22.0, 0.0).session();
    assert_eq!(session.arch, Some(Arch::Moe));
    assert_eq!(session.residency, Residency::System);
    assert!(session.estimate_tps.is_some());
    let text = copy_text(&session, London);
    assert!(!text.contains("Mixture"), "{text}");
}

/// The ids a server gives a model can be a path with the person's name in it, and PM's own
/// llama-server commands make them one. The screen shows the file; the clipboard, only what the
/// catalogue calls it.
#[test]
fn a_path_or_a_persons_name_in_an_id_is_never_copied() {
    for (id, on_screen, copied) in [
        (
            "/home/alice/models/q.gguf",
            "q.gguf",
            "unlisted model, quant unknown",
        ),
        (
            "C:\\Users\\Alice\\models\\q.gguf",
            "q.gguf",
            "unlisted model, quant unknown",
        ),
        (
            "D:/Alice/models/q.gguf",
            "q.gguf",
            "unlisted model, quant unknown",
        ),
        (
            "~/alice/gemma-3-4b-it-Q4_K_M.gguf",
            "gemma 3 4b it Q4_K_M",
            "gemma 3 4b it Q4_K_M (ggml-org/gemma-3-4b-it-GGUF), dense",
        ),
        (
            "alice/models/Tale-13B-Q5_K_M.gguf",
            "Tale-13B-Q5_K_M.gguf",
            "unlisted model, Q5_K_M",
        ),
        // Not a path. Its owner's name is part of what the model is called, so the screen shows it.
        (
            "hf.co/alice/Tale-13B:Q4_K_M",
            "hf.co/alice/Tale-13B:Q4_K_M",
            "unlisted model, Q4_K_M",
        ),
        (
            "hf.co/alice/gemma-3-4b-it-tuned:Q4_K_M",
            "gemma 3 4b it Q4_K_M",
            "gemma 3 4b it Q4_K_M (ggml-org/gemma-3-4b-it-GGUF), dense",
        ),
    ] {
        let row = Scene::new().served_as(id).row();
        assert_eq!(row.name, on_screen, "{id}");
        assert_eq!(name_of(id, None), on_screen, "{id}, while it runs");
        assert!(
            row.copy_text
                .lines()
                .any(|l| l == format!("Model: {copied}")),
            "{id}\n{}",
            row.copy_text
        );
        assert!(
            !row.copy_text.to_lowercase().contains("alice"),
            "{id}\n{}",
            row.copy_text
        );
    }
    // A name of one letter is not a drive.
    assert_eq!(shown_id("q:latest"), "q:latest");
    assert_eq!(shown_id("/"), "unnamed model");
}

/// Every field that could name a person, a computer or a place holds a sentinel, and so does every
/// text field that has no such rule. None of the first kind may be copied; the second kind is what
/// shows the test would see one.
#[test]
fn no_private_field_of_a_session_is_copied() {
    let mut session = Scene::new().session();
    session.device = Some("SECRET-DEVICE".to_string());
    session.endpoint = Some("SECRET-HOST:11434".to_string());
    session.model_id = "SECRET-MODEL".to_string();
    session.gpu_name = Some("PUBLIC-CARD".to_string());
    let text = copy_text(&session, London);
    assert!(!text.contains("SECRET"), "{text}");
    assert!(text.contains("PUBLIC-CARD"));

    // The same for a model the catalogue doesn't list, whose id is the only name there is, and for a
    // row somebody else wrote into a shared vault: a repo that isn't in the catalogue and a quant
    // that isn't one are not printed because a field says so.
    session.matched_repo = Some("SECRET-REPO".to_string());
    session.quant = Some("SECRET-QUANT".to_string());
    session.runner = Runner::Unknown;
    session.runner_version = Some("SECRET-SERVER".to_string());
    let text = copy_text(&session, London);
    assert!(!text.contains("SECRET"), "{text}");
    assert!(text.contains("Model: unlisted model, quant unknown"));
}

#[test]
fn text_from_outside_pm_is_one_short_line() {
    let mut session = Scene::new().session();
    session.gpu_name = Some(format!("Card\r\nServer: \u{202e}{}", "x".repeat(500)));
    let text = copy_text(&session, London);
    assert_eq!(text.lines().count(), 9);
    let graphics = text.lines().nth(1).unwrap();
    assert!(graphics.starts_with("Graphics: Card"), "{graphics}");
    assert!(!graphics.contains('\u{202e}'));
    assert!(graphics.chars().count() < 160, "{graphics}");
}

// --- the record --------------------------------------------------------------------------------

#[test]
fn the_address_is_kept_without_the_password_in_it() {
    let at = |url: &str| {
        let mut scene = Scene::new();
        scene.base_url = url.to_string();
        scene.session().endpoint
    };
    assert_eq!(
        at("http://127.0.0.1:11434").as_deref(),
        Some("127.0.0.1:11434")
    );
    assert_eq!(
        at("https://alice:hunter2@localhost/some/path").as_deref(),
        Some("localhost:443")
    );
    assert_eq!(at("http://[::1]:8080").as_deref(), Some("[::1]:8080"));
}

/// The one-way door. A kept session is read by every PM after this one, so its field names and words
/// are pinned here exactly. A field may be added, never renamed, dropped or given another meaning.
#[test]
fn the_stored_shape_is_frozen() {
    let mut scene = Scene::new();
    // Speeds that come out as whole numbers.
    scene.samples = vec![reply(32.0), reply(30.0), reply(40.0)];
    scene.samples[2].cut = true;
    let mut session = scene.session();
    session.pm_version = "3.244.0-alpha".to_string();
    session.estimate_tps = Some(32.5);
    session.file_gb = Some(5.25);
    let expected = serde_json::json!({
        "measured_at": "2026-12-25T16:30:00Z",
        "pm_version": "3.244.0-alpha",
        "os": "linux",
        "device": "this-computer",
        "gpu_name": "NVIDIA GeForce RTX 5060 Laptop GPU",
        "vram_gb": 7.96,
        "gpu_driver": "620.85.02",
        "unified_memory": false,
        "gpu_bandwidth_gbps": 384.0,
        "cpu_brand": "Some Processor 9",
        "total_ram_gb": 31.1,
        "endpoint": "127.0.0.1:11434",
        "runner": "ollama",
        "runner_version": "0.33.0",
        "model_id": GEMMA_4_TAG,
        "matched_repo": GEMMA_4,
        "quant": "Q3_K_M",
        "quant_source": "ollama_tag",
        "file_gb": 5.25,
        "arch": "dense",
        "served_context": 32768,
        "context_source": "loaded_model",
        "residency": "resident",
        "size_gb": 7.0,
        "size_vram_gb": 7.0,
        "thinking": "off",
        "runs": [
            {"tps": 32.0, "tokens": 301, "token_source": "usage", "pieces": 290, "secs": 9.375, "cut": false},
            {"tps": 30.0, "tokens": 301, "token_source": "usage", "pieces": 290, "secs": 10.0, "cut": false},
            {"tps": 40.0, "tokens": 301, "token_source": "usage", "pieces": 290, "secs": 7.5, "cut": true}
        ],
        "median_tps": 32.0,
        "spread": 0.3125,
        "varied": true,
        "estimate_tps": 32.5,
        "catalog_version": local_catalog::catalog().catalog_version,
        "power": {"start": "ac", "end": "ac", "worst": "ac"}
    });
    assert_eq!(serde_json::to_value(&session).unwrap(), expected);
    assert_eq!(read_session(&expected), Some(session));

    // Every word a field can hold.
    assert_eq!(
        [
            wire(&Residency::Resident),
            wire(&Residency::Spilled),
            wire(&Residency::CardUnused),
            wire(&Residency::GraphicsUnused),
            wire(&Residency::System),
            wire(&Residency::Unknown),
        ],
        [
            "resident",
            "spilled",
            "card_unused",
            "graphics_unused",
            "system",
            "unknown"
        ]
    );
    assert_eq!(
        [
            wire(&Runner::Unknown),
            wire(&QuantSource::FileName),
            wire(&Arch::Moe),
            wire(&ContextSource::Slots),
            wire(&Thinking::On),
            wire(&TokenSource::Chunks),
            wire(&PowerSource::Unknown),
            wire(&PowerSource::Battery),
        ],
        [
            "unknown",
            "file_name",
            "moe",
            "slots",
            "on",
            "chunks",
            "unknown",
            "battery"
        ]
    );
}

/// A field PM had nothing to say about may be null or not there at all, and reads the same.
#[test]
fn a_session_with_every_optional_field_missing_still_reads() {
    let bare = serde_json::json!({
        "measured_at": "2026-12-25T16:30:00Z",
        "pm_version": "3.244.0-alpha",
        "os": "linux",
        "unified_memory": false,
        "total_ram_gb": 16.0,
        "runner": "unknown",
        "model_id": "m",
        "residency": "unknown",
        "thinking": "off",
        "runs": [],
        "median_tps": 5.0,
        "spread": 0.0,
        "varied": false,
        "catalog_version": 6,
        "power": {"start": "unknown", "end": "unknown", "worst": "unknown"},
        "a_field_from_a_later_pm": 1
    });
    let read = read_session(&bare).expect("only the optional fields are missing");
    let written = serde_json::to_value(&read).unwrap();
    // Not known is written as null, which reads back as it was.
    assert_eq!(written["gpu_name"], Value::Null);
    assert_eq!(written["estimate_tps"], Value::Null);
    assert_eq!(read_session(&written), Some(read));
}

fn sessions_of(stored: &str) -> Vec<Value> {
    let row: Value = serde_json::from_str(stored).unwrap();
    assert_eq!(row["v"], 1);
    row["sessions"].as_array().unwrap().clone()
}

/// A session of `model` that says when it was taken, so the order can be told.
fn dated(model: &str, minute: u32) -> Session {
    let mut session = Scene::new().session();
    session.model_id = model.to_string();
    session.measured_at = format!("2026-12-25T17:{minute:02}:00Z");
    session
}

fn dates(stored: &str) -> Vec<String> {
    sessions_of(stored)
        .iter()
        .map(|s| s["measured_at"].as_str().unwrap()[14..16].to_string())
        .collect()
}

#[test]
fn the_thirty_third_session_drops_the_oldest_of_all() {
    let mut stored = None;
    for minute in 0..33 {
        stored = append(stored.as_deref(), &dated(&format!("m{minute}"), minute));
        assert!(stored.is_some());
    }
    let kept = dates(&stored.unwrap());
    assert_eq!(kept.len(), MAX_SESSIONS);
    assert_eq!(kept.first().unwrap(), "01");
    assert_eq!(kept.last().unwrap(), "32");
}

/// A later PM may write a word this one doesn't have. This one shows what it can and gives the rest
/// back as it found it.
#[test]
fn a_session_this_pm_cannot_read_survives_the_next_write() {
    let mut later = serde_json::to_value(dated("a", 1)).unwrap();
    later["residency"] = serde_json::json!("split_across_two_cards");
    let stored = serde_json::json!({
        "v": 1,
        "sessions": [later.clone(), "not even an object"],
        "something_else": {"kept": true}
    })
    .to_string();

    let written = append(Some(&stored), &dated("a", 2)).unwrap();
    let kept = sessions_of(&written);
    assert_eq!(kept.len(), 3);
    assert_eq!(kept[0], later);
    assert_eq!(kept[1], "not even an object");
    let row: Value = serde_json::from_str(&written).unwrap();
    assert_eq!(row["something_else"]["kept"], true);

    let hw = laptop();
    let here = Here {
        device: Some("this-computer"),
        hw: &hw,
    };
    let shown = rows(&super::kept(Some(&written)), &here, &in_london());
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].measured_at, "2026-12-25T17:02:00Z");
}

#[test]
fn a_row_this_pm_did_not_write_is_never_written_over() {
    for stored in [
        r#"{"v": 2, "sessions": []}"#,
        r#"{"v": 2, "builds": {}}"#,
        r#"{"sessions": []}"#,
        r#"{"v": 1}"#,
        r#"{"v": 1, "sessions": {}}"#,
        "[]",
        "not json",
    ] {
        assert!(!may_write(Some(stored)), "{stored}");
        assert_eq!(append(Some(stored), &dated("a", 1)), None, "{stored}");
        assert!(kept(Some(stored)).is_empty(), "{stored}");
    }
    // Nothing kept yet, however that is spelled.
    for empty in [None, Some(""), Some("  ")] {
        assert!(may_write(empty));
        assert_eq!(
            sessions_of(&append(empty, &dated("a", 1)).unwrap()).len(),
            1
        );
        assert!(kept(empty).is_empty());
    }
}

#[test]
fn the_page_gets_the_newest_first() {
    let mut stored = append(None, &dated("a", 1)).unwrap();
    stored = append(Some(&stored), &dated("b", 2)).unwrap();
    let hw = laptop();
    let shown = rows(
        &kept(Some(&stored)),
        &Here {
            device: Some("this-computer"),
            hw: &hw,
        },
        &in_london(),
    );
    let order: Vec<&str> = shown.iter().map(|r| &r.measured_at[14..16]).collect();
    assert_eq!(order, ["02", "01"]);
}

/// The notice asks what had been measured when it was dismissed.
#[test]
fn what_was_measured_by_a_moment_leaves_out_what_came_after_it() {
    let sessions = [dated("a", 1), dated("b", 2), dated("c", 3)];
    let then = sessions[1].taken().unwrap();
    assert!(any_since(&sessions, then));
    assert!(!any_since(&sessions[..2], then));
    let by_then: Vec<String> = until(&sessions, then)
        .into_iter()
        .map(|s| s.model_id)
        .collect();
    assert_eq!(by_then, ["a", "b"]);
    // One with no readable time is never news, so it can't bring a dismissed notice back.
    let timeless = Session {
        measured_at: "yesterday".to_string(),
        ..dated("d", 4)
    };
    assert!(!any_since(std::slice::from_ref(&timeless), then));
    assert_eq!(until(&[timeless], then).len(), 1);
}

/// The row is found by its key and a session by its credential's domain, so neither may ever move.
#[test]
fn the_key_and_the_domain_are_what_they_were() {
    assert_eq!(SPEED_MEASUREMENTS_KEY, "local_llm_speed_measurements");
    assert_eq!(DEVICE_DOMAIN, "pm-speed-measure-v1");
}
