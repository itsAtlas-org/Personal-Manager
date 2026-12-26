// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a measured speed does to PM's figures, its pick and its notice (#1305), against the committed
//! catalogue and through the functions the commands run.

use super::*;
use crate::local_bench::fixture::{computer, figure, measured, DEVICE};
use crate::local_bench::{corrections, Corrections, Here, Residency, Session};
use crate::local_catalog::RescanCadence;

const LLAMA_1B: &str = "bartowski/Llama-3.2-1B-Instruct-GGUF";
const LLAMA_8B: &str = "bartowski/Meta-Llama-3.1-8B-Instruct-GGUF";
const GEMMA_MOE: &str = "unsloth/gemma-4-26B-A4B-it-GGUF";
const URL: Option<&str> = Some("http://127.0.0.1:11434");

/// What these measurements change on `hw`.
fn from(hw: &fit::FitHardware, kept: &[Session]) -> Corrections {
    let hw = computer(hw);
    corrections(
        kept,
        &Here {
            device: Some(DEVICE),
            hw: &hw,
        },
    )
}

/// `repo` timed at exactly `tps`.
fn timed(hw: &fit::FitHardware, repo: &str, quant: &str, tps: f64) -> Session {
    measured(&computer(hw), repo, quant, &[tps; 3])
}

/// `repo` timed at `k` times PM's estimate.
fn at(hw: &fit::FitHardware, repo: &str, quant: &str, k: f64) -> Session {
    let est = figure(&computer(hw), &Corrections::NONE, repo, quant);
    timed(hw, repo, quant, est * k)
}

/// Every model at `k`, from a measurement of one too small to be anybody's pick here.
fn all_at(hw: &fit::FitHardware, k: f64) -> Corrections {
    let c = from(hw, &[at(hw, LLAMA_1B, "Q4_K_M", k)]);
    assert!(!c.is_none(), "{k} counts on {hw:?}");
    c
}

fn sized(hw: &fit::FitHardware, c: &Corrections) -> Sizing {
    super::super::size_for_machine(hw, c, Vec::new(), &[], None, &[])
}

fn pick_with(hw: &fit::FitHardware, c: &Corrections) -> Pick {
    sized(hw, c).pick
}

/// The repo, quant and speed of a catalogue pick, and the model it passed over with its speed.
fn told(p: &Pick) -> (&str, fit::Quant, f64, Option<(&str, f64)>) {
    match p {
        Pick::Catalogue {
            repo,
            fit,
            passed_over,
            ..
        } => (
            repo,
            fit.quant.unwrap(),
            fit.est_tokens_per_sec.unwrap(),
            passed_over
                .as_ref()
                .map(|po| (po.repo.as_str(), po.est_tokens_per_sec)),
        ),
        other => panic!("expected a catalogue pick, got {other:?}"),
    }
}

/// The notice for one model on both roles, as the command decides it.
fn notice(
    hw: &fit::FitHardware,
    model: &str,
    kept: &[Session],
    due: NoticeDue,
) -> Option<better_fit::Suggestion> {
    let computer = computer(hw);
    let here = Here {
        device: Some(DEVICE),
        hw: &computer,
    };
    decide_notice(kept, &here, due, |c| {
        let pick = pick_with(hw, c);
        super::super::better_fit_suggestion(
            hw,
            c,
            &notice_copy(&pick),
            Some(model.to_string()),
            Some(model.to_string()),
        )
    })
}

fn taken_at(session: Session, when: &str) -> Session {
    Session {
        measured_at: when.to_string(),
        ..session
    }
}

fn moment(when: &str) -> chrono::DateTime<chrono::Utc> {
    when.parse().unwrap()
}

// --- the pick ----------------------------------------------------------------------------------

#[test]
fn a_card_measured_faster_steps_the_pick_up() {
    let hw = rtx_4060_laptop(20.0);
    let (repo, quant, tps, passed) = {
        let p = pick_on(&hw);
        let t = told(&p);
        (t.0.to_string(), t.1, t.2, t.3.map(|po| po.1))
    };
    assert_eq!(
        (repo.as_str(), quant, tps),
        (QWEN35_9B, fit::Quant::Q3_K_M, 31.4)
    );
    assert_eq!(passed, Some(21.6));

    // Qwen3.5 9B measured at half as fast again: 47.2, and gemma 4 12b, which only spoke as an
    // estimate too slow for chat, is at 32.4. Its Q4_K_M is still too large for the card.
    let kept = [at(&hw, QWEN35_9B, "Q3_K_M", 1.5)];
    let c = from(&hw, &kept);
    let p = pick_with(&hw, &c);
    assert_eq!(told(&p), (GEMMA4_12B, fit::Quant::Q3_K_M, 32.4, None));
    assert!(!p.same_build(&pick_on(&hw)));

    let qwen = format!("hf.co/{QWEN35_9B}:Q3_K_M");
    let n = notice(&hw, &qwen, &kept, NoticeDue::Cadence).expect("a larger model fits now");
    assert_eq!(n.repo, GEMMA4_12B);
    assert!(n.changed_by_measurement);
    assert_eq!(notice(&hw, &qwen, &[], NoticeDue::Cadence), None);
}

#[test]
fn a_measurement_just_short_of_the_floor_changes_the_figure_and_not_the_pick() {
    let hw = rtx_4060_laptop(20.0);
    // 29.4 prints as 29.
    let short = pick_with(&hw, &all_at(&hw, 1.36));
    let (repo, .., passed) = told(&short);
    assert_eq!((repo, passed), (QWEN35_9B, Some((GEMMA4_12B, 29.4))));
    // 29.6 prints as 30.
    let over = pick_with(&hw, &all_at(&hw, 1.37));
    assert_eq!(told(&over), (GEMMA4_12B, fit::Quant::Q3_K_M, 29.6, None));
}

#[test]
fn a_card_measured_slower_steps_the_pick_down_and_the_notice_stays_silent() {
    let hw = laptop(20.0);
    let kept = [at(&hw, LLAMA_1B, "Q4_K_M", 0.8)];
    let p = pick_with(&hw, &from(&hw, &kept));
    assert_eq!(
        told(&p),
        (
            QWEN35_9B,
            fit::Quant::Q3_K_M,
            37.7,
            Some((GEMMA4_12B, 25.9))
        )
    );
    let Pick::Catalogue {
        fit, passed_over, ..
    } = &p
    else {
        unreachable!()
    };
    // Both figures say they were corrected, by another model's measurement.
    for applied in [
        fit.speed_correction,
        passed_over.as_ref().unwrap().speed_correction,
    ] {
        let applied = applied.expect("corrected");
        assert!((applied.factor - 0.8).abs() < 1e-9 && !applied.own);
    }
    // Someone running the model that was the pick isn't told to go to a smaller one.
    let gemma = format!("hf.co/{GEMMA4_12B}:Q3_K_M");
    for due in [
        NoticeDue::Cadence,
        NoticeDue::Measured(moment("2026-01-01T00:00:00Z")),
    ] {
        assert_eq!(notice(&hw, &gemma, &kept, due), None);
    }
}

#[test]
fn a_pick_measured_under_the_floor_gives_way_to_another_model() {
    let hw = card(16.0, Some(288.0), 32.0);
    let before = pick_on(&hw);
    let (repo, quant, tps, _) = told(&before);
    assert_eq!((repo, quant, tps), (QWEN35_9B, fit::Quant::Q5_K_M, 30.6));

    // At 24 none of its builds is quick enough, nor is any larger model. The next one down is, by the
    // factor that measurement gives the card.
    let c = from(&hw, &[timed(&hw, QWEN35_9B, "Q5_K_M", 24.0)]);
    let p = pick_with(&hw, &c);
    let (repo, quant, tps, _) = told(&p);
    assert_eq!((repo, quant, tps), (LLAMA_8B, fit::Quant::Q4_K_M, 30.5));
}

#[test]
fn a_faster_card_holds_no_more_than_it_did() {
    let hw = laptop(20.0);
    let p = pick_with(&hw, &all_at(&hw, 1.3));
    assert_eq!(told(&p), (GEMMA4_12B, fit::Quant::Q3_K_M, 42.1, None));
    assert!(
        p.same_build(&pick_on(&hw)),
        "so nothing is said to have changed"
    );
}

#[test]
fn a_build_measured_under_the_floor_is_never_the_pick() {
    // Two builds of the pick's own model, one on each side of the floor. One factor for both would
    // put the slower at 30 and pick what was measured at 29.
    let hw = card(12.0, Some(360.0), 24.0);
    let before = pick_on(&hw);
    let (repo, quant, tps, _) = told(&before);
    assert_eq!((repo, quant, tps), (GEMMA4_12B, fit::Quant::Q4_K_M, 31.6));
    let c = from(
        &hw,
        &[
            at(&hw, GEMMA4_12B, "Q3_K_M", 1.00),
            at(&hw, GEMMA4_12B, "Q4_K_M", 0.92),
        ],
    );
    let p = pick_with(&hw, &c);
    let (repo, quant, tps, _) = told(&p);
    assert_eq!((repo, quant, tps), (GEMMA4_12B, fit::Quant::Q3_K_M, 30.4));
    assert!(!p.same_build(&before), "another build is another pick");
}

#[test]
fn a_mixture_of_experts_moves_no_pick_but_its_own() {
    // Measured slow on a card where it isn't the pick: the pick stays, at its own figure.
    let hw = card(16.0, Some(288.0), 32.0);
    let c = from(&hw, &[at(&hw, GEMMA_MOE, "Q3_K_M", 0.6)]);
    assert!(!c.is_none());
    let p = pick_with(&hw, &c);
    let (repo, quant, tps, _) = told(&p);
    assert_eq!((repo, quant, tps), (QWEN35_9B, fit::Quant::Q5_K_M, 30.6));

    // A dense model measured slow lowers a mixture's figure too, since they run on the same card.
    let hw = card(16.0, Some(360.0), 32.0);
    let before = pick_on(&hw);
    let (repo, quant, tps, _) = told(&before);
    assert_eq!((repo, quant, tps), (GEMMA_MOE, fit::Quant::Q3_K_M, 33.4));
    let p = pick_with(&hw, &all_at(&hw, 0.8));
    let (repo, quant, tps, _) = told(&p);
    assert_eq!((repo, quant, tps), (QWEN35_9B, fit::Quant::Q5_K_M, 30.6));
}

#[test]
fn a_model_sized_off_the_card_is_corrected_from_where_the_server_had_it() {
    // At its trained context the laptop's own list runs gemma 4 12b from system memory. The server had
    // it wholly on the card, and against that estimate the measurement is ordinary; against the other
    // it would be nearly five times too fast.
    let hw = laptop(20.0);
    let id = format!("hf.co/{GEMMA4_12B}:Q3_K_M");
    let mut on_it = served(&id, 5_868_989_011, "Q3_K_M", 11.91);
    on_it.served_ctx = Some(262_144);
    let c = from(&hw, &[timed(&hw, GEMMA4_12B, "Q3_K_M", 32.3)]);
    let s = super::super::size_for_machine(&hw, &c, vec![on_it], &[], URL, &[]);
    let row = &s.installed[0];
    assert_eq!(row.fit.speed_basis, Some(fit::SpeedBasis::System));
    // Which is also why its own figure there is left alone.
    assert_eq!(row.fit.speed_correction, None);
    let k = figure(&computer(&hw), &c, GEMMA4_12B, "Q3_K_M") / 32.41;
    assert!((k - 1.0).abs() < 0.01, "{k}");
    assert_eq!(told(&pick_with(&hw, &c)).0, GEMMA4_12B);
}

#[test]
fn a_served_copy_and_a_file_on_disk_are_corrected_like_the_list() {
    let hw = card(12.0, Some(360.0), 24.0);
    let c = from(&hw, &[at(&hw, GEMMA4_12B, "Q4_K_M", 0.9)]);
    let id = format!("hf.co/{GEMMA4_12B}:Q4_K_M");
    let bytes = ((6.63 + 0.16) * 1_073_741_824.0_f64) as u64;
    let probe = || {
        let mut p = served(&id, bytes, "Q4_K_M", 11.91);
        p.served_ctx = Some(32_768);
        p
    };
    let s = super::super::size_for_machine(&hw, &c, vec![probe()], &[], URL, &[]);
    let row = &s.installed[0];
    // 31.6 by the estimate, so only the measurement puts it under the floor, and the row says so.
    assert_eq!(row.under_chat_floor_tps, Some(28.5));
    assert!(row.under_chat_floor_correction.is_some_and(|c| c.own));
    assert!(row.fit.speed_correction.is_some_and(|c| c.own));
    let plain = size_for_machine(&hw, vec![probe()], &[], URL, &[]);
    assert_eq!(plain.installed[0].under_chat_floor_tps, None);

    let file = on_disk_file("gemma-3-4b-it-Q4_K_M", DiskSource::Ollama, 2.32, "Q4_K_M");
    let s = super::super::size_for_machine(&hw, &c, Vec::new(), &[file], URL, &[]);
    let applied = s.on_disk[0].fit.speed_correction.expect("corrected");
    assert!((applied.factor - 0.9).abs() < 1e-9 && !applied.own);
}

// --- off the card ------------------------------------------------------------------------------

#[test]
fn off_the_card_a_measurement_changes_figures_and_never_the_pick() {
    let mac = fit::FitHardware {
        vram_gb: Some(24.0),
        unified_memory: true,
        ..no_gpu(20.0)
    };
    for (hw, basis) in [
        (mac, fit::SpeedBasis::Shared),
        (no_gpu(16.0), fit::SpeedBasis::System),
    ] {
        for k in [0.5, 2.0] {
            let c = all_at(&hw, k);
            let (before, after) = (sized(&hw, &Corrections::NONE), sized(&hw, &c));
            let (repo, quant, was, _) = told(&before.pick);
            let (now_repo, now_quant, now, _) = told(&after.pick);
            assert_eq!((repo, quant), (now_repo, now_quant), "{basis:?} {k}");
            assert!(
                (now / was - k).abs() < 0.02,
                "{basis:?} {k}: {was} to {now}"
            );
            assert!(after.pick.same_build(&before.pick));
            let Pick::Catalogue { fit, .. } = &after.pick else {
                unreachable!()
            };
            assert_eq!(fit.speed_basis, Some(basis));
            // The notice too, over the smallest model there is.
            let small = format!("hf.co/{LLAMA_1B}:Q4_K_M");
            let kept = [at(&hw, LLAMA_1B, "Q4_K_M", k)];
            let n = notice(&hw, &small, &kept, NoticeDue::Cadence).expect("the pick is larger");
            assert_eq!(n.repo, repo);
            assert!(!n.changed_by_measurement);
        }
    }
}

#[test]
fn a_factor_for_another_kind_of_memory_is_ignored() {
    let shared = fit::FitHardware {
        vram_gb: Some(24.0),
        unified_memory: true,
        ..no_gpu(20.0)
    };
    let with = |hw: fit::FitHardware, speed: fit::SpeedCorrection| fit::FitHardware { speed, ..hw };
    let none = fit::SpeedCorrection::NONE;
    let card_only = fit::SpeedCorrection {
        card: Some(2.0),
        ..none
    };
    let shared_only = fit::SpeedCorrection {
        shared: Some(2.0),
        ..none
    };
    // A build's own factor is a factor for the same place, and says nothing where there is none.
    let builds_only = fit::SpeedCorrection {
        builds: [Some(2.0); fit::Quant::COUNT],
        ..none
    };
    let spec = fit::ModelSpec {
        target_context: 8_192,
        ..local_catalog::entry_to_spec(entry(QWEN_7B))
    };
    for (hw, speed) in [
        (shared, card_only),
        (shared, builds_only),
        (card(16.0, Some(384.0), 32.0), shared_only),
        (card(16.0, Some(384.0), 32.0), builds_only),
        (no_gpu(16.0), card_only),
        (no_gpu(16.0), shared_only),
        (no_gpu(16.0), builds_only),
    ] {
        assert_eq!(
            fit::fit(&spec, &with(hw, speed)),
            fit::fit(&spec, &hw),
            "{hw:?}"
        );
    }
}

// --- the notice --------------------------------------------------------------------------------

/// Under measured factors as without them, the notice names the pick or nothing. No type holds a new
/// sizing site to asking for its model's own factor, so this does.
#[test]
fn the_notice_and_the_pick_agree_whatever_was_measured() {
    let mac = |vram: f64, free: f64| fit::FitHardware {
        vram_gb: Some(vram),
        unified_memory: true,
        ..no_gpu(free)
    };
    let machines = [
        ("laptop, 10 free", laptop(10.0)),
        ("laptop, 13.4 free", laptop(13.4)),
        ("laptop, 20 free", laptop(20.0)),
        ("laptop, 24 free", laptop(24.0)),
        ("RTX 4060 laptop", rtx_4060_laptop(20.0)),
        ("12 GB card, 24 free", card(12.0, Some(504.0), 24.0)),
        ("16 GB card, 32 free", card(16.0, Some(360.0), 32.0)),
        ("no GPU, 16 free", no_gpu(16.0)),
        ("Mac 16 GB, 11 free", mac(12.0, 11.0)),
        ("Mac 32 GB, 20 free", mac(24.0, 20.0)),
    ];
    let tags: Vec<String> = local_catalog::catalog()
        .entries
        .iter()
        .filter_map(|e| e.quants.iter().find_map(|q| q.ollama.clone()))
        .collect();
    let (mut named, mut moved) = (0usize, 0usize);
    for (label, hw) in machines {
        for k in [0.5, 0.8, 1.3, 2.0] {
            // The pick's own model at another factor than the rest, so a site that used the machine's
            // factor for every model, or none, would judge it differently.
            let own = pick_on(&hw);
            let (own, quant, ..) = told(&own);
            let kept = [
                at(&hw, LLAMA_1B, "Q4_K_M", k),
                at(&hw, own, &format!("{quant:?}"), 2.0 / (1.0 + k)),
            ];
            let c = from(&hw, &kept);
            let pick = pick_with(&hw, &c);
            let (repo, ..) = told(&pick);
            if hw.unified_memory || hw.vram_gb.is_none() {
                assert_eq!(repo, own, "{label} at {k}");
            } else if repo != own {
                moved += 1;
            }
            for tag in &tags {
                let suggested = super::super::better_fit_suggestion(
                    &hw,
                    &c,
                    &notice_copy(&pick),
                    Some(tag.clone()),
                    Some(tag.clone()),
                );
                if let Some(s) = suggested {
                    assert_eq!(s.repo, repo, "{label} at {k}: {tag}");
                    named += 1;
                }
            }
        }
    }
    assert!(
        named > 200,
        "the sweep must mostly name something ({named})"
    );
    assert!(moved > 5, "and the factors must move picks ({moved})");
}

#[test]
fn a_dismissed_notice_comes_back_only_for_another_model() {
    let hw = rtx_4060_laptop(20.0);
    let model = format!("hf.co/{LLAMA_1B}:Q4_K_M");
    let dismissed = moment("2026-12-25T12:00:00Z");
    let due = NoticeDue::Measured(dismissed);
    let said = |kept: &[Session]| notice(&hw, &model, kept, due).map(|n| n.repo);
    let earlier = |k: f64| taken_at(at(&hw, QWEN35_9B, "Q3_K_M", k), "2026-12-25T10:00:00Z");
    let later = |k: f64| taken_at(at(&hw, QWEN35_9B, "Q3_K_M", k), "2026-12-25T13:00:00Z");

    // Qwen3.5 9B was dismissed, and is still what a measurement near the estimate suggests.
    assert_eq!(said(&[later(1.0)]), None);
    // One that suggests gemma 4 12b instead brings it back, and says why.
    assert_eq!(said(&[later(1.5)]).as_deref(), Some(GEMMA4_12B));
    let n = notice(&hw, &model, &[later(1.5)], due).unwrap();
    assert!(n.changed_by_measurement);
    // Once that one has been dismissed too, measuring it again changes nothing.
    assert_eq!(said(&[earlier(1.5), later(1.5)]), None);
    // However often it is measured again: what was dismissed is still read from all there was then.
    let mut stored = local_bench::append(None, &earlier(1.5));
    for hour in 13..18 {
        let again = taken_at(
            at(&hw, QWEN35_9B, "Q3_K_M", 1.5),
            &format!("2026-12-25T{hour}:00:00Z"),
        );
        stored = local_bench::append(stored.as_deref(), &again);
        assert_eq!(said(&local_bench::kept(stored.as_deref())), None, "{hour}");
    }
    // By the cadence alone it is due whatever was dismissed.
    assert!(notice(&hw, &model, &[later(1.0)], NoticeDue::Cadence).is_some());
}

#[test]
fn a_measurement_makes_the_notice_due_except_on_manual() {
    let hw = laptop(20.0);
    let kept = [taken_at(
        at(&hw, GEMMA4_12B, "Q3_K_M", 1.0),
        "2026-12-25T13:00:00Z",
    )];
    let before = Some(moment("2026-12-25T12:00:00Z"));
    let after = Some(moment("2026-12-25T14:00:00Z"));
    let cadences = [
        RescanCadence::OnCatalogUpdate,
        RescanCadence::Weekly,
        RescanCadence::Monthly,
    ];
    for cadence in cadences {
        let due = |dismissed| notice_due(false, cadence, dismissed, &kept);
        assert_eq!(due(before), before.map(NoticeDue::Measured));
        assert_eq!(due(after), None);
        assert_eq!(due(None), None);
        assert_eq!(
            notice_due(true, cadence, after, &kept),
            Some(NoticeDue::Cadence)
        );
    }
    assert_eq!(
        notice_due(false, RescanCadence::Manual, before, &kept),
        None
    );
}

/// The clock was two hours ahead while PM measured, and was put right before the notice was dismissed.
#[test]
fn a_dismissal_is_later_than_a_measurement_from_a_clock_that_was_ahead() {
    let hw = laptop(20.0);
    let taken = |when: &str| taken_at(at(&hw, GEMMA4_12B, "Q3_K_M", 1.0), when);
    let now = moment("2026-12-25T12:00:00Z");
    let ahead = [taken("2026-12-25T10:00:00Z"), taken("2026-12-25T14:00:00Z")];
    let dismissed = local_bench::now_after(&ahead, now);
    let due = |kept: &[Session], at| notice_due(false, RescanCadence::Weekly, Some(at), kept);
    assert!(due(&ahead, now).is_some(), "the fault this is about");
    assert_eq!(due(&ahead, dismissed), None);
    assert_eq!(local_bench::now_after(&ahead[..1], now), now);
    // Years ahead is no reason to keep quiet for years.
    assert_eq!(
        local_bench::now_after(&[taken("2031-01-01T00:00:00Z")], now),
        now
    );
}

// --- what is read, and what is sent ------------------------------------------------------------

#[test]
fn a_measurement_that_does_not_count_changes_nothing_at_all() {
    // The pick's own build at 20 tok/s against an estimate of 32, which throws it out if it counts.
    let hw = laptop(20.0);
    let slow = timed(&hw, GEMMA4_12B, "Q3_K_M", 20.0);
    assert_ne!(
        told(&pick_with(&hw, &from(&hw, std::slice::from_ref(&slow)))).0,
        GEMMA4_12B
    );
    let elsewhere = Session {
        device: Some("another".to_string()),
        ..slow.clone()
    };
    let unseen = Session {
        residency: Residency::Unknown,
        ..slow
    };
    for kept in [[elsewhere], [unseen]] {
        let c = from(&hw, &kept);
        assert_eq!(c, Corrections::NONE);
        assert_eq!(pick_with(&hw, &c), pick_on(&hw));
    }
}

#[test]
fn with_nothing_measured_the_payload_has_no_word_of_it() {
    let id = format!("hf.co/{QWEN35_9B}:Q8_0");
    let bytes = ((8.87 + 0.86) * 1_073_741_824.0_f64) as u64;
    let hw = card(12.0, Some(360.0), 24.0);
    let text = |c: &Corrections| {
        let probe = served(&id, bytes, "Q8_0", 8.95);
        let s = super::super::size_for_machine(&hw, c, vec![probe], &[], URL, &[]);
        assert!(s.installed[0].under_chat_floor_tps.is_some());
        let n = super::super::better_fit_suggestion(
            &hw,
            c,
            &[],
            Some("gemma3:4b".to_string()),
            Some("gemma3:4b".to_string()),
        );
        assert!(n.is_some());
        serde_json::to_string(&(&s.curated, &s.installed, &s.pick, &n)).unwrap()
    };
    let plain = text(&Corrections::NONE);
    for word in ["correction", "measurement"] {
        assert!(!plain.contains(word), "{word}");
    }
    let corrected = text(&all_at(&hw, 0.99));
    assert!(corrected.contains("speed_correction"));
    assert!(corrected.contains("under_chat_floor_correction"));
}
