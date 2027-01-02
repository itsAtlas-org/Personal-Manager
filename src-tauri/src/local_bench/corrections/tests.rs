// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::super::fixture::{computer, figure, measured, DEVICE};
use super::super::{Arch, Changed, Now, Runner, Thinking};
use super::*;
use crate::fit::SpeedBasis;
use crate::hardware::Hardware;

const GEMMA_12B: &str = "unsloth/gemma-4-12b-it-GGUF";
const GEMMA_3_4B: &str = "ggml-org/gemma-3-4b-it-GGUF";
const GEMMA_MOE: &str = "unsloth/gemma-4-26B-A4B-it-GGUF";
const QWEN_9B: &str = "unsloth/Qwen3.5-9B-GGUF";
const QWEN_7B: &str = "bartowski/Qwen2.5-7B-Instruct-GGUF";
const QWEN_27B: &str = "unsloth/Qwen3.6-27B-GGUF";
const LLAMA_1B: &str = "bartowski/Llama-3.2-1B-Instruct-GGUF";

fn machine(vram: Option<f64>, bandwidth: Option<f64>, unified_memory: bool) -> Hardware {
    computer(&FitHardware {
        available_ram_gb: 32.0,
        vram_gb: vram,
        gpu_bandwidth_gbps: bandwidth,
        unified_memory,
        speed: SpeedCorrection::NONE,
    })
}

/// The laptop the estimates were fitted on.
fn laptop() -> Hardware {
    machine(Some(7.96), Some(384.0), false)
}

fn here(hw: &Hardware) -> Here<'_> {
    Here {
        device: Some(DEVICE),
        hw,
    }
}

fn est(hw: &Hardware, repo: &str, quant: &str) -> f64 {
    figure(hw, &Corrections::NONE, repo, quant)
}

/// Three equal runs at `k` times PM's own estimate.
fn at(hw: &Hardware, repo: &str, quant: &str, k: f64) -> Session {
    measured(hw, repo, quant, &[est(hw, repo, quant) * k; 3])
}

fn standings(kept: &[Session], hw: &Hardware) -> Vec<Standing> {
    read(kept, &here(hw))
        .sessions
        .iter()
        .map(|s| s.standing)
        .collect()
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

// --- the factor --------------------------------------------------------------------------------

#[test]
fn a_measured_build_shows_what_was_measured_whatever_pm_estimates_today() {
    let then = laptop();
    let session = measured(&then, GEMMA_12B, "Q3_K_M", &[30.8, 31.6, 32.4]);
    // A refit, a new tensor table and a corrected bandwidth all do one thing: they move the estimate.
    // The kept one is nonsense in every fixture, so dividing by it would show here too.
    for bandwidth in [300.0, 384.0, 500.0] {
        let hw = Hardware {
            gpu_bandwidth_gbps: Some(bandwidth),
            ..then.clone()
        };
        let c = corrections(std::slice::from_ref(&session), &here(&hw));
        let shown = figure(&hw, &c, GEMMA_12B, "Q3_K_M");
        assert!(close(shown, 31.6), "{bandwidth}: {shown}");
    }
}

#[test]
fn a_factor_is_worked_out_from_unrounded_numbers() {
    let hw = laptop();
    let session = measured(&hw, GEMMA_12B, "Q3_K_M", &[31.6; 3]);
    let read = read(&[session], &here(&hw));
    let k = read.sessions[0].applied.as_ref().unwrap().k;
    assert!(close(k, 31.6 / est(&hw, GEMMA_12B, "Q3_K_M")), "{k}");
    assert!((k - 32.0 / 32.4).abs() > 1e-3, "neither number was rounded");
}

#[test]
fn with_nothing_measured_the_machine_is_left_as_it_is() {
    let hw = laptop();
    let base = crate::local_ai::scanned(&hw);
    let c = corrections(&[], &here(&hw));
    assert!(c.is_none());
    assert_eq!(c.hw_for(&base, GEMMA_12B).speed, SpeedCorrection::NONE);
    // Nor by a measurement that doesn't count.
    let mut varied = at(&hw, GEMMA_12B, "Q3_K_M", 1.2);
    varied.varied = true;
    let c = corrections(&[varied], &here(&hw));
    assert!(c.is_none());
    assert_eq!(c.hw_for(&base, GEMMA_12B).speed, SpeedCorrection::NONE);
}

// --- which measurements count ------------------------------------------------------------------

#[test]
fn a_measurement_from_another_computer_never_corrects_whatever_its_card() {
    let hw = laptop();
    let session = at(&hw, GEMMA_12B, "Q3_K_M", 1.2);
    let kept = std::slice::from_ref(&session);
    assert_eq!(standings(kept, &hw), [Standing::Corrects]);

    let elsewhere = |device: Option<&str>| {
        let here = Here { device, hw: &hw };
        let read = read(kept, &here);
        (read.sessions[0].standing, read.corrections.is_none())
    };
    assert_eq!(elsewhere(Some("another")), (Standing::OtherComputer, true));
    // PM couldn't read whose computer this is.
    assert_eq!(elsewhere(None), (Standing::OtherComputer, true));
    // Or couldn't when it was taken, and two unknowns are not the same computer.
    let nobodys = Session {
        device: None,
        ..session.clone()
    };
    assert_eq!(
        standings(std::slice::from_ref(&nobodys), &hw),
        [Standing::OtherComputer]
    );
    let here = Here {
        device: None,
        hw: &hw,
    };
    assert!(corrections(&[nobodys], &here).is_none());
}

#[test]
fn another_card_stops_a_measurement_counting_and_a_new_driver_or_server_does_not() {
    let hw = laptop();
    let mut session = at(&hw, GEMMA_12B, "Q3_K_M", 1.2);
    session.gpu_driver = Some("620.85.02".to_string());
    let kept = [session];
    let renamed = Hardware {
        gpu_name: Some("Another Card".to_string()),
        ..hw.clone()
    };
    let larger = Hardware {
        vram_gb: Some(12.0),
        ..hw.clone()
    };
    for other in [renamed, larger] {
        assert_eq!(standings(&kept, &other), [Standing::OtherCard]);
        assert!(corrections(&kept, &here(&other)).is_none());
    }

    // The versions are read for the words only. `corrections` isn't even told them.
    let row = |driver: Option<&str>, server: Option<&str>| {
        let now = Now {
            zone: chrono_tz::Tz::UTC,
            gpu_driver: driver.map(str::to_string),
            server_version: server.map(str::to_string),
        };
        super::super::rows(&kept, &here(&hw), &now).remove(0)
    };
    for (driver, server, changed) in [
        (Some("620.85.02"), Some("0.33.0"), None),
        (Some("630.10"), Some("0.33.0"), Some(Changed::Driver)),
        (Some("620.85.02"), Some("0.34.1"), Some(Changed::Server)),
        // Not knowing is not a change: a server that is off, a driver PM can't ask.
        (None, None, None),
        // Nor is another kind of server, whose version is no Ollama's.
        (None, Some("b4521"), None),
    ] {
        let row = row(driver, server);
        assert_eq!(row.changed_since, changed, "{driver:?} {server:?}");
        assert_eq!(row.standing, Standing::Corrects, "{driver:?} {server:?}");
        assert_eq!(row.factor, Some(1.2), "{driver:?} {server:?}");
    }
}

#[test]
fn a_changed_driver_is_said_of_the_newest_measurement_of_a_build_only() {
    let hw = laptop();
    let mut old = at(&hw, GEMMA_12B, "Q3_K_M", 1.0);
    old.gpu_driver = Some("610".to_string());
    let mut new = at(&hw, GEMMA_12B, "Q3_K_M", 1.01);
    new.gpu_driver = Some("620".to_string());
    let now = Now {
        zone: chrono_tz::Tz::UTC,
        gpu_driver: Some("620".to_string()),
        server_version: None,
    };
    // The new one left the figure alone, so it is still the old one's. But it was measured again.
    let rows = super::super::rows(&[old, new], &here(&hw), &now);
    let said: Vec<_> = rows.iter().map(|r| (r.standing, r.changed_since)).collect();
    assert_eq!(said, [(Standing::Agrees, None), (Standing::Corrects, None)]);
}

#[test]
fn where_it_ran_decides_whether_it_counts() {
    let hw = laptop();
    let stands = |residency: Residency| {
        let session = Session {
            residency,
            ..at(&hw, GEMMA_12B, "Q3_K_M", 1.0)
        };
        standings(&[session], &hw)[0]
    };
    assert_eq!(stands(Residency::Resident), Standing::Corrects);
    assert_eq!(stands(Residency::Spilled), Standing::Spilled);
    assert_eq!(stands(Residency::CardUnused), Standing::CardUnused);
    assert_eq!(stands(Residency::Unknown), Standing::PlaceUnknown);

    let mac = machine(Some(18.0), None, true);
    let processor = Session {
        residency: Residency::GraphicsUnused,
        ..at(&mac, GEMMA_12B, "Q3_K_M", 0.3)
    };
    assert_eq!(standings(&[processor], &mac), [Standing::GraphicsUnused]);

    // A server can use graphics whose memory PM couldn't read. PM has no figure there to correct.
    for unread in [machine(None, None, false), machine(None, None, true)] {
        let session = Session {
            residency: Residency::Resident,
            ..at(&unread, GEMMA_12B, "Q3_K_M", 1.0)
        };
        assert_eq!(standings(&[session], &unread), [Standing::NoEstimate]);
    }
}

#[test]
fn a_run_off_the_mains_or_varied_or_miscounted_does_not_count() {
    let hw = laptop();
    let good = at(&hw, GEMMA_12B, "Q3_K_M", 1.0);
    for worst in [PowerSource::Unknown, PowerSource::Battery] {
        let mut session = good.clone();
        session.power.worst = worst;
        assert_eq!(standings(&[session], &hw), [Standing::NotOnMains]);
    }
    let varied = measured(&hw, GEMMA_12B, "Q3_K_M", &[28.0, 32.0, 32.5]);
    assert_eq!(standings(&[varied], &hw), [Standing::Varied]);

    // 300 counted and 200 seen: the other hundred came before the clock started, or never came.
    let mut hidden = good.clone();
    hidden.runs[1].pieces = Some(200);
    assert_eq!(standings(&[hidden], &hw), [Standing::Miscounted]);
    // A piece may hold two tokens now and then, and an older record has no count of them.
    let mut few = good.clone();
    few.runs[1].pieces = Some(290);
    few.runs[2].pieces = None;
    assert_eq!(standings(&[few], &hw), [Standing::Corrects]);
}

#[test]
fn a_run_that_thought_or_was_cut_or_has_no_version_counts() {
    let hw = laptop();
    let mut session = at(&hw, GEMMA_12B, "Q3_K_M", 1.0);
    session.thinking = Thinking::On;
    session.runs[0].cut = true;
    session.runs[0].tokens = 150;
    session.runs[0].pieces = Some(150);
    session.runner = Runner::Unknown;
    session.runner_version = None;
    assert_eq!(standings(&[session], &hw), [Standing::Corrects]);
}

#[test]
fn only_a_build_pm_is_sure_of_counts() {
    let hw = laptop();
    let good = at(&hw, GEMMA_12B, "Q3_K_M", 1.0);
    let with = |change: &dyn Fn(&mut Session)| {
        let mut session = good.clone();
        change(&mut session);
        standings(&[session], &hw)[0]
    };
    for (why, change) in [
        (
            "no match",
            &(|s: &mut Session| s.matched_repo = None) as &dyn Fn(&mut Session),
        ),
        ("an entry that has gone", &|s| {
            s.matched_repo = Some("someone/gone-GGUF".to_string())
        }),
        ("no quant", &|s| s.quant = None),
        ("a quant the entry doesn't list", &|s| {
            s.quant = Some("Q4_0".to_string())
        }),
        ("a quant from a file's name", &|s| {
            s.quant_source = Some(QuantSource::FileName)
        }),
    ] {
        assert_eq!(with(change), Standing::BuildUnknown, "{why}");
    }
}

#[test]
fn a_file_of_another_size_is_not_the_catalogues_build() {
    let hw = laptop();
    let stands = |repo: &str, quant: &str, gb: Option<f64>| {
        let session = Session {
            file_gb: gb,
            ..at(&hw, repo, quant, 1.0)
        };
        standings(&[session], &hw)[0]
    };
    // gemma 4 12b Q3_K_M is 5.30 GB, and 5.46 with the projector Ollama pulls beside it.
    for gb in [5.30, 5.46, 5.15, 5.6] {
        let stood = stands(GEMMA_12B, "Q3_K_M", Some(gb));
        assert_eq!(stood, Standing::Corrects, "{gb}");
    }
    // A pruned or merged fine-tune with the same name in its own.
    for gb in [Some(4.4), Some(6.2), Some(0.0), None] {
        let stood = stands(GEMMA_12B, "Q3_K_M", gb);
        assert_eq!(stood, Standing::SizeDiffers, "{gb:?}");
    }
    // Without a projector there is only the one size.
    assert_eq!(stands(QWEN_7B, "Q4_K_M", Some(4.36)), Standing::Corrects);
    assert_eq!(stands(QWEN_7B, "Q4_K_M", Some(5.0)), Standing::SizeDiffers);
}

/// What [`SIZE_TOLERANCE`] claims for itself, of the committed catalogue.
#[test]
fn the_size_tolerance_tells_every_two_neighbouring_builds_apart() {
    let mut smallest = (f64::INFINITY, String::new());
    for entry in &local_catalog::catalog().entries {
        let mut sizes: Vec<f64> = entry.quants.iter().map(|q| q.file_gb).collect();
        sizes.sort_by(f64::total_cmp);
        for pair in sizes.windows(2) {
            let step = (pair[1] - pair[0]) / pair[1];
            if step < smallest.0 {
                smallest = (step, entry.repo.clone());
            }
        }
        // Rounded to a hundredth, which is at most half of one out.
        assert!(0.005 / sizes[0] < SIZE_TOLERANCE, "{}", entry.repo);
    }
    // A small file, whose size in the catalogue is rounded the most.
    // The smallest files, whose sizes a hundredth says least exactly.
    assert_eq!(smallest.1, "unsloth/Qwen3.5-0.8B-GGUF");
    assert!((smallest.0 - 0.083).abs() < 0.0005, "{smallest:?}");
    assert!(SIZE_TOLERANCE < smallest.0 / 2.0);
}

#[test]
fn a_measurement_far_from_the_estimate_is_shown_and_not_used() {
    let published = laptop();
    let typical = machine(Some(6.0), None, false);
    let mac = machine(Some(18.0), None, true);
    let no_card = machine(None, None, false);
    for (label, hw, k, stands) in [
        ("published", &published, 0.55, Standing::Corrects),
        ("published", &published, 1.95, Standing::Corrects),
        ("published", &published, 0.45, Standing::FarOff),
        ("published", &published, 2.6, Standing::FarOff),
        // An RTX 3050 laptop, which PM's table doesn't have.
        ("typical", &typical, 0.48, Standing::Corrects),
        ("typical", &typical, 2.4, Standing::Corrects),
        ("typical", &typical, 0.25, Standing::FarOff),
        // A first M1, against a figure PM never shows.
        ("shared", &mac, 0.22, Standing::Corrects),
        ("shared", &mac, 0.1, Standing::FarOff),
        ("shared", &mac, 2.1, Standing::FarOff),
        ("system", &no_card, 2.0, Standing::Corrects),
        ("system", &no_card, 0.4, Standing::FarOff),
        ("system", &no_card, 2.6, Standing::FarOff),
    ] {
        let kept = [at(hw, LLAMA_1B, "Q4_K_M", k)];
        assert_eq!(standings(&kept, hw), [stands], "{label} {k}");
        let c = corrections(&kept, &here(hw));
        assert_eq!(c.is_none(), stands == Standing::FarOff, "{label} {k}");
    }
}

// --- noise -------------------------------------------------------------------------------------

/// Three runs of gemma 4 12b, in factors of PM's estimate.
fn runs(hw: &Hardware, ks: [f64; 3]) -> Session {
    let est = est(hw, GEMMA_12B, "Q3_K_M");
    measured(hw, GEMMA_12B, "Q3_K_M", &ks.map(|k| k * est))
}

fn k_of(kept: &[Session], hw: &Hardware) -> f64 {
    figure(hw, &corrections(kept, &here(hw)), GEMMA_12B, "Q3_K_M") / est(hw, GEMMA_12B, "Q3_K_M")
}

#[test]
fn a_small_difference_moves_nothing_and_a_large_one_does() {
    // The worked example: 0.97 from runs 4.1% apart, so 5% decides.
    let hw = laptop();
    let first = runs(&hw, [0.95, 0.97, 0.99]);
    assert!(close(k_of(std::slice::from_ref(&first), &hw), 0.97));

    // Pooled with these it is 1.00, 3.1% away: nothing moves, and the newest says it agrees.
    let near = [first.clone(), runs(&hw, [1.01, 1.02, 1.03])];
    assert!(close(k_of(&near, &hw), 0.97));
    assert_eq!(
        standings(&near, &hw),
        [Standing::Corrects, Standing::Agrees]
    );

    // And with these 0.905, 6.7% away, so that is the factor from here on.
    let far = [first, runs(&hw, [0.84, 0.85, 0.86])];
    assert!(close(k_of(&far, &hw), 0.905), "{}", k_of(&far, &hw));
    assert_eq!(standings(&far, &hw), [Standing::Corrects; 2]);
}

#[test]
fn runs_that_were_far_apart_themselves_take_more_to_move() {
    // 0.97 again, but 9% apart: a pool 6.7% away is no news to them.
    let hw = laptop();
    let kept = [
        runs(&hw, [0.925, 0.97, 1.012]),
        runs(&hw, [0.84, 0.85, 0.86]),
    ];
    assert!(close(k_of(&kept, &hw), 0.97), "{}", k_of(&kept, &hw));
}

#[test]
fn changed_conditions_start_a_new_pool() {
    let hw = laptop();
    let mut before = runs(&hw, [0.95, 0.97, 0.99]);
    before.gpu_driver = Some("610".to_string());
    let mut after = runs(&hw, [0.84, 0.85, 0.86]);
    for (why, change) in [
        (
            "driver",
            &(|s: &mut Session| s.gpu_driver = Some("620".to_string())) as &dyn Fn(&mut Session),
        ),
        ("server", &|s| s.runner_version = Some("0.34.0".to_string())),
        ("context", &|s| s.served_context = Some(8_192)),
    ] {
        let mut changed = after.clone();
        change(&mut changed);
        let kept = [before.clone(), changed];
        // Its own 0.85, not the 0.905 the two come to together.
        assert!(close(k_of(&kept, &hw), 0.85), "{why}");
        assert_eq!(
            standings(&kept, &hw),
            [Standing::Replaced, Standing::Corrects],
            "{why}"
        );
    }
    // A driver PM couldn't read isn't a changed one.
    after.gpu_driver = None;
    assert!(close(k_of(&[before, after], &hw), 0.905));
}

#[test]
fn a_pool_is_the_last_three_measurements() {
    let hw = laptop();
    let kept = [
        runs(&hw, [1.0; 3]),
        runs(&hw, [1.0; 3]),
        runs(&hw, [1.12; 3]),
        runs(&hw, [1.12; 3]),
    ];
    // Six of the first nine runs say 1.0. All twelve would say 1.06, and the last nine say 1.12.
    assert!(close(k_of(&kept[..3], &hw), 1.0));
    assert!(close(k_of(&kept, &hw), 1.12), "{}", k_of(&kept, &hw));
    let [first, .., last] = standings(&kept, &hw)[..] else {
        unreachable!()
    };
    assert_eq!((first, last), (Standing::Replaced, Standing::Corrects));
}

/// Measured again and again, through the row they are kept in: ordinary differences between runs never
/// take the figure across the chat floor and back.
#[test]
fn noise_moves_nothing_however_often_a_build_is_measured() {
    let hw = laptop();
    let est = est(&hw, GEMMA_12B, "Q3_K_M");
    let mut stored = None;
    for (nth, tps) in [30.0, 29.0, 29.2, 30.6, 29.8, 28.9, 30.4, 30.1]
        .iter()
        .enumerate()
    {
        let runs = [tps - 0.2, *tps, tps + 0.2];
        let mut session = measured(&hw, GEMMA_12B, "Q3_K_M", &runs);
        session.measured_at = format!("2026-12-25T{:02}:00:00Z", 10 + nth);
        stored = super::super::append(stored.as_deref(), &session);
        let kept = super::super::kept(stored.as_deref());
        assert!(close(k_of(&kept, &hw) * est, 30.0), "after {tps}");
    }
}

/// The page's type names every standing, and no other.
#[test]
fn the_page_knows_every_standing_it_is_sent() {
    let types = include_str!("../../../../src/lib/types.ts");
    let start = types.find("export type LocalSpeedStanding =").unwrap();
    let union: Vec<&str> = types[start..]
        .split(';')
        .next()
        .unwrap()
        .split('"')
        .skip(1)
        .step_by(2)
        .collect();
    let all = [
        Standing::Corrects,
        Standing::Agrees,
        Standing::Replaced,
        Standing::OtherComputer,
        Standing::OtherCard,
        Standing::Spilled,
        Standing::CardUnused,
        Standing::GraphicsUnused,
        Standing::PlaceUnknown,
        Standing::NotOnMains,
        Standing::Varied,
        Standing::Miscounted,
        Standing::BuildUnknown,
        Standing::SizeDiffers,
        Standing::NoEstimate,
        Standing::FarOff,
    ];
    let words: Vec<String> = all
        .iter()
        .map(|s| {
            serde_json::to_value(s)
                .unwrap()
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect();
    assert_eq!(union, words);
}

// --- three tiers -------------------------------------------------------------------------------

#[test]
fn each_measured_build_shows_its_own_and_the_rest_of_the_model_their_median() {
    let hw = machine(Some(12.0), Some(360.0), false);
    let kept = [
        at(&hw, GEMMA_12B, "Q3_K_M", 1.00),
        at(&hw, GEMMA_12B, "Q4_K_M", 0.92),
    ];
    let c = corrections(&kept, &here(&hw));
    let k = |repo: &str, quant: &str| figure(&hw, &c, repo, quant) / est(&hw, repo, quant);
    assert!(close(k(GEMMA_12B, "Q3_K_M"), 1.00));
    assert!(close(k(GEMMA_12B, "Q4_K_M"), 0.92));
    assert!(close(k(GEMMA_12B, "Q5_K_M"), 0.96));
    // One model, so every other gets its factor too.
    assert!(close(k(QWEN_9B, "Q4_K_M"), 0.96));
    // The two builds as the page prints them: 30.4 and 29.1, where one factor for both would have
    // called the second 30.
    let shown = |quant: &str| (figure(&hw, &c, GEMMA_12B, quant) * 10.0).round() / 10.0;
    assert_eq!((shown("Q3_K_M"), shown("Q4_K_M")), (30.4, 29.1));
    let one_for_both = est(&hw, GEMMA_12B, "Q4_K_M") * 0.96;
    assert!(better_fit::quick_enough_for_chat(one_for_both));
}

#[test]
fn a_model_that_was_not_measured_gets_the_median_of_those_that_were() {
    let hw = laptop();
    let kept = [
        at(&hw, GEMMA_3_4B, "Q4_K_M", 0.8),
        at(&hw, LLAMA_1B, "Q8_0", 1.1),
        at(&hw, QWEN_7B, "Q4_K_M", 1.0),
    ];
    let c = corrections(&kept, &here(&hw));
    let base = crate::local_ai::scanned(&hw);
    let other = c.hw_for(&base, GEMMA_12B).speed;
    assert!(close(other.card.unwrap(), 1.0), "{other:?}");
    assert!(!other.own);
    assert_eq!(other.builds, SpeedCorrection::NONE.builds);
    assert_eq!((other.shared, other.system), (None, None));
    let own = c.hw_for(&base, GEMMA_3_4B).speed;
    assert!(own.own && close(own.card.unwrap(), 0.8), "{own:?}");
}

#[test]
fn a_mixture_of_experts_corrects_its_own_model_and_no_other() {
    // Its factor is as much about the halving PM gives every one of them as about the card.
    let hw = machine(Some(16.0), Some(717.0), false);
    let moe = at(&hw, GEMMA_MOE, "Q3_K_M", 1.6);
    assert_eq!(moe.arch, Some(Arch::Moe));
    let alone = corrections(std::slice::from_ref(&moe), &here(&hw));
    for entry in &local_catalog::catalog().entries {
        if entry.repo == GEMMA_MOE {
            continue;
        }
        for q in &entry.quants {
            assert_eq!(
                figure(&hw, &alone, &entry.repo, &q.quant),
                est(&hw, &entry.repo, &q.quant),
                "{} {}",
                entry.repo,
                q.quant
            );
        }
    }
    let q27 = figure(&hw, &alone, QWEN_27B, "Q3_K_M");
    assert_eq!((q27 * 10.0).round() / 10.0, 27.8);
    let own = figure(&hw, &alone, GEMMA_MOE, "Q3_K_M") / est(&hw, GEMMA_MOE, "Q3_K_M");
    assert!(close(own, 1.6));

    // Beside a dense one it still has no say, and the dense one speaks for the other mixtures: they
    // run on the same card.
    let both = [moe, at(&hw, GEMMA_12B, "Q4_K_M", 0.8)];
    let c = corrections(&both, &here(&hw));
    let k = |repo: &str, quant: &str| figure(&hw, &c, repo, quant) / est(&hw, repo, quant);
    assert!(close(k(QWEN_9B, "Q4_K_M"), 0.8));
    assert!(close(k("unsloth/Qwen3.6-35B-A3B-GGUF", "Q3_K_M"), 0.8));
    assert!(close(k(GEMMA_MOE, "Q3_K_M"), 1.6));
}

// --- where a factor applies --------------------------------------------------------------------

#[test]
fn a_machine_corrects_the_one_figure_its_models_run_at() {
    for (hw, basis) in [
        (laptop(), SpeedBasis::GpuPublished),
        (machine(Some(16.0), None, false), SpeedBasis::GpuTypical),
        (machine(Some(18.0), None, true), SpeedBasis::Shared),
        (machine(None, None, false), SpeedBasis::System),
    ] {
        let c = corrections(&[at(&hw, LLAMA_1B, "Q4_K_M", 1.5)], &here(&hw));
        let base = crate::local_ai::scanned(&hw);
        let entry = local_catalog::catalog()
            .entries
            .iter()
            .find(|e| e.repo == QWEN_7B)
            .unwrap();
        let spec = crate::fit::ModelSpec {
            target_context: 8_192,
            ..local_catalog::entry_to_spec(entry)
        };
        let spec = crate::fit::ModelSpec {
            candidates: spec
                .candidates
                .iter()
                .copied()
                .filter(|q| q.quant == Quant::Q4_K_M)
                .collect(),
            ..spec
        };
        let before = crate::fit::fit(&spec, &base);
        let after = crate::fit::fit(&spec, &c.hw_for(&base, QWEN_7B));
        assert_eq!(before.speed_basis, Some(basis));
        assert_eq!(after.speed_basis, Some(basis), "it still runs there");
        assert_eq!(before.speed_correction, None);
        let applied = after.speed_correction.expect("corrected");
        assert!(close(applied.factor, 1.5) && !applied.own, "{applied:?}");
        let ratio = after.est_tokens_per_sec.unwrap() / before.est_tokens_per_sec.unwrap();
        assert!((ratio - 1.5).abs() < 0.02, "{basis:?}: {ratio}");
    }
}
