// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A speed figure is PM's estimate on every basis that has one, and no number at all on shared
// memory, until a measurement on this computer corrects it; then the backend marks the figure, and
// only a marked one says so. What these pin is that the words never claim more: "about" wherever there is a
// figure, never "up to" or a "ceiling" (the estimate is no longer a best case), no "~" (the trust is
// said in words), no digits where there is no figure, and the mixture-of-experts caveat only where
// PM halves a figure — on a graphics card.

import { describe, expect, it } from "vitest";

import { CHANGELOG } from "../../lib/changelog";
import type { LocalChatSpeed, LocalSpeedBasis, LocalSpeedMeasurement } from "../../lib/types";
import { howPmPicks } from "./pickWords";
import {
  replySecs,
  SPEED_LIST_NOTE,
  SPEED_LIST_NOTE_MEASURED,
  speedListNote,
  speedLong,
  speedShort,
} from "./speedWords";

const BASES: Array<LocalSpeedBasis | null> = [
  "gpu_published",
  "gpu_typical",
  "shared",
  "system",
  null,
];
const NUMERIC: LocalSpeedBasis[] = ["gpu_published", "gpu_typical", "system"];
const fit = (speed_basis: LocalSpeedBasis | null, est_tokens_per_sec: number | null = 71.4) => ({
  speed_basis,
  est_tokens_per_sec,
});
/** The same figure once a measurement corrected it: of this very model (`own`), or of another. */
const corrected = (speed_basis: LocalSpeedBasis | null, own = false) => ({
  ...fit(speed_basis),
  speed_correction: { factor: 1.2, own },
});
const HW = { gpu_bandwidth_gbps: 384 };
const SPEED: LocalChatSpeed = { floor_tps: 30, reply_tokens: 300, reply_secs: 10 };

/** Every string this file can make, on every basis, with and without the MoE caveat. */
function everything(): string[] {
  const out = [SPEED_LIST_NOTE, SPEED_LIST_NOTE_MEASURED];
  for (const basis of BASES)
    for (const moe of [false, true])
      for (const f of [fit(basis), corrected(basis), corrected(basis, true)])
        out.push(speedShort(f) ?? "", speedLong(f, HW, { moe }) ?? "");
  return out.filter(Boolean);
}

const measurement = (over: Partial<LocalSpeedMeasurement> = {}): LocalSpeedMeasurement => ({
  measured_at: "2025-03-04T12:00:00Z",
  name: "gemma 4 12b it Q3_K_M",
  this_computer: true,
  same_card: true,
  gpu_name: null,
  tps: 32.3,
  runs: [32.3],
  estimate_tps: 32.4,
  shared_memory: false,
  spread_pct: 2,
  varied: false,
  residency: "resident",
  off_card_pct: null,
  quick_enough: null,
  thinking: false,
  power_unknown: false,
  build_known: true,
  standing: "corrects",
  applied_tps: 32.3,
  factor: 1,
  repo: "gemma",
  moe: false,
  changed_since: null,
  copy_text: "",
  ...over,
});

describe("a figure corrected by a measurement", () => {
  const BASED: LocalSpeedBasis[] = [...NUMERIC, "shared"];

  it("is a number on every basis, shared memory included", () => {
    for (const basis of BASED) {
      expect(speedShort(corrected(basis)), basis).toBe("about 71 tok/s");
      expect(speedShort(corrected(basis, true)), basis).toBe("about 71 tok/s");
    }
    expect(speedShort({ ...corrected("shared"), est_tokens_per_sec: null })).toBe(
      "speed not estimated",
    );
    expect(speedShort(corrected(null))).toBeNull();
    expect(speedLong(corrected(null), HW)).toBeNull();
  });

  it("names the measurement on the model that was measured", () => {
    for (const basis of BASED) {
      const say = (...rows: LocalSpeedMeasurement[]) =>
        speedLong(corrected(basis, true), HW, { measured: { repo: "gemma", rows } });
      expect(say(measurement()), basis).toBe(
        "Corrected by your measurement of gemma 4 12b it Q3_K_M on 04-03-2025.",
      );
      // Several stand behind it, the newest first; one that isn't used, or of another model, doesn't.
      expect(
        say(
          measurement({ standing: "varied", measured_at: "2025-05-05T12:00:00Z" }),
          measurement({ repo: "qwen", measured_at: "2025-04-04T12:00:00Z" }),
          measurement(),
          measurement({ measured_at: "2025-02-02T12:00:00Z" }),
        ),
        basis,
      ).toBe(
        "Corrected by your measurements of this model on this computer, the last on 04-03-2025.",
      );
    }
  });

  it("stays an estimate for a model that wasn't", () => {
    for (const basis of BASED)
      expect(speedLong(corrected(basis), HW), basis).toBe(
        "PM's estimate for this model, corrected by your measurements on this computer.",
      );
  });

  it("drops the mixture-of-experts caveat only for the model that was measured", () => {
    for (const basis of BASED) {
      const onCard = basis === "gpu_published" || basis === "gpu_typical";
      const other = speedLong(corrected(basis), HW, { moe: true }) ?? "";
      expect(/mixture of experts/.test(other), basis).toBe(onCard);
      const own = speedLong(corrected(basis, true), HW, { moe: true });
      expect(own, basis).not.toMatch(/mixture of experts/);
    }
  });

  it("changes the list's note only when a figure in the list carries one", () => {
    const single = { kind: "single" as const };
    const full = { verdict: "tight", quant: null, context: null, kv: "f16", est_memory_gb: null };
    const as = (f: ReturnType<typeof fit>) => ({ ...full, notes: [], ...f }) as const;
    const plain = { fit: as(fit("system")), gpu: single };
    const list = (...models: unknown[]) =>
      speedListNote(models as Parameters<typeof speedListNote>[0]);
    expect(list()).toBe(SPEED_LIST_NOTE);
    expect(list(plain)).toBe(SPEED_LIST_NOTE);
    expect(list(plain, { fit: as(corrected("gpu_published")), gpu: single })).toBe(
      SPEED_LIST_NOTE_MEASURED,
    );
    // A card that shows two configs shows two figures.
    const split = { kind: "split", fit: as(corrected("gpu_published")) };
    expect(list({ ...plain, gpu: split })).toBe(SPEED_LIST_NOTE_MEASURED);
  });
});

describe("speedShort", () => {
  it("says 'about' on every basis with a figure", () => {
    for (const basis of NUMERIC) expect(speedShort(fit(basis))).toBe("about 71 tok/s");
    expect(speedShort(fit("system", 22.2))).toBe("about 22 tok/s");
  });

  it("prints the whole number the chat floor is compared on", () => {
    // fit.rs `shown_tps`: the one-decimal figure, rounded — so 29.5 is "30", which clears a 30
    // floor, and 29.4 is "29", which doesn't.
    expect(speedShort(fit("gpu_published", 29.5))).toBe("about 30 tok/s");
    expect(speedShort(fit("gpu_published", 29.4))).toBe("about 29 tok/s");
  });

  it("puts no number on shared memory", () => {
    expect(speedShort(fit("shared"))).toBe("speed not estimated");
    expect(speedShort(fit("shared"))).not.toMatch(/\d/);
  });

  it("shows nothing when there is no figure", () => {
    expect(speedShort(fit(null))).toBeNull();
    expect(speedShort(fit("gpu_published", null))).toBeNull();
  });
});

describe("speedLong", () => {
  it("names the card's published speed, how close PM's tests came, and the power budget they ran on", () => {
    // The re-fit of 07-10-2026: ten builds of eight models, every figure within about a quarter (-10.9% to +23.0%)
    // and all but gemma 3 4b within 12%, on a card capped to a reduced power budget for most replies
    // — at full power it ran 1.19-1.38x faster, so the sentence says a card at full power is often
    // faster, and by how much on that one.
    const text = speedLong(fit("gpu_published"), HW);
    expect(text).toBe(
      "PM's estimate, not a measurement on this computer: your graphics card's published memory speed (384 GB/s), scaled by how fast ten builds of eight models really ran on one laptop graphics card PM tested — there, it came within about a quarter of each, and within about 12% of all but one. That laptop runs its card on a reduced power budget for most replies, so on a desktop card, or a laptop that keeps its card at full power, replies may well come faster than this: at full power, that laptop's own card was about 1.2 to 1.4 times as fast.",
    );
    // No bandwidth figure, no bracket.
    expect(speedLong(fit("gpu_published"), { gpu_bandwidth_gbps: null })).not.toMatch(/GB\/s/);
  });

  it("adds the mixture-of-experts caveat on both graphics-card bases, and nowhere else", () => {
    const MOE =
      / This model is a mixture of experts, which PM hasn't timed: going by one published report, PM halves its figure again, so take it with a pinch of salt\.$/;
    for (const basis of BASES) {
      const withMoe = speedLong(fit(basis), HW, { moe: true }) ?? "";
      if (basis === "gpu_published" || basis === "gpu_typical") expect(withMoe).toMatch(MOE);
      else expect(withMoe).not.toMatch(/mixture of experts/);
      expect(speedLong(fit(basis), HW) ?? "").not.toMatch(/mixture of experts/);
    }
  });

  it("says a typical speed is a guess either way", () => {
    expect(speedLong(fit("gpu_typical"), HW)).toBe(
      "PM doesn't recognise your graphics card, so this assumes a typical memory speed (400 GB/s), scaled by how fast ten builds of eight models really ran on one laptop graphics card PM tested. Your card's memory speed could be half that, or double.",
    );
    expect(speedLong(fit("system"), HW)).toMatch(/rough guide in either direction/);
  });

  it("names the scaling on an unrecognised card itself, since it is never shown beside the published one", () => {
    // A machine has one basis, so the pick card shows this sentence alone: "scaled the same way"
    // pointed at a sentence the reader never sees.
    for (const moe of [false, true]) {
      const text = speedLong(fit("gpu_typical"), HW, { moe }) ?? "";
      expect(text).not.toMatch(/the same way/);
      expect(text).toContain(
        "scaled by how fast ten builds of eight models really ran on one laptop graphics card PM tested",
      );
    }
  });

  it("puts no number on shared memory", () => {
    expect(speedLong(fit("shared"), HW)).not.toMatch(/\d/);
    expect(speedLong(fit("shared"), HW, { moe: true })).not.toMatch(/\d/);
  });

  it("says nothing when there is no figure", () => {
    expect(speedLong(fit(null), HW)).toBeNull();
  });
});

describe("the speed copy, everywhere", () => {
  it("never calls a figure a ceiling, says 'up to', or writes a tilde", () => {
    const strings = everything();
    expect(strings.length).toBeGreaterThan(8);
    for (const s of strings) {
      expect(s).not.toMatch(/up to/i);
      expect(s).not.toMatch(/\bceilings?\b/i);
      expect(s).not.toContain("~");
    }
  });

  it("never repeats what the run of 02-10-2026 claimed", () => {
    // Eight models, 20%, and a card held back by its power settings at the time: the 07-10-2026
    // re-fit replaced all three, on every basis and in the list's own line.
    for (const s of everything())
      expect(s).not.toMatch(/how fast eight models really ran|within 20%|held back/);
  });

  it("says the list's figures are estimates, not measurements on this computer", () => {
    expect(SPEED_LIST_NOTE).toMatch(
      /^Speeds are PM's estimates, not measurements on this computer:/,
    );
  });

  it("never says a card's figure comes from its published speed without allowing for a typical one", () => {
    // On a card PM doesn't recognise the figure rests on a typical 400 GB/s (`gpu_typical`), and copy
    // that can't see the basis is read on that machine too. Only `gpu_published`'s own sentence may
    // name the published speed alone: it is shown only where there is one.
    const release = CHANGELOG.find((e) => e.version === "3.138.0-alpha");
    const unscoped = [
      SPEED_LIST_NOTE,
      SPEED_LIST_NOTE_MEASURED,
      howPmPicks(SPEED),
      speedLong(fit("gpu_typical"), HW) ?? "",
      ...(release?.highlights ?? []),
    ];
    const claims = unscoped.flatMap(
      (s) => s.match(/[^.]*\bpublished\b[^.]*memory speed[^.]*\./g) ?? [],
    );
    // The note, the explainer and the What's New each name it: the test is not passing for want of a
    // sentence to check.
    expect(claims.length).toBeGreaterThanOrEqual(3);
    for (const c of claims) expect(c).toMatch(/\btypical\b/);
  });

  it("rests the mixture-of-experts halving on the one report it has, everywhere it is said", () => {
    // fit.rs `MOE_GPU_FACTOR` comes from a single published report (Qwen3.6 35B A3B on an RTX 4090),
    // and these sentences exist to say how far to trust the figure: "reports" claims more evidence
    // than PM has. The All models guide entry is pinned in LocalAiSettings.test.tsx.
    const release = CHANGELOG.find((e) => e.version === "3.138.0-alpha");
    const said = [
      speedLong(fit("gpu_published"), HW, { moe: true }) ?? "",
      ...(release?.highlights ?? []).filter((h) => /mixture-of-experts/.test(h)),
    ];
    expect(said).toHaveLength(2);
    for (const s of said) {
      expect(s).toMatch(/\bone published report\b/);
      expect(s).not.toMatch(/\breports\b/);
    }
  });
});

describe("replySecs", () => {
  it("says how long an answer of a few paragraphs takes, singular and plural", () => {
    expect(replySecs(42.7, SPEED)).toBe("7 seconds");
    expect(replySecs(71, SPEED)).toBe("4 seconds");
    expect(replySecs(300, SPEED)).toBe("1 second");
    // Never under one second, however fast.
    expect(replySecs(2000, SPEED)).toBe("1 second");
  });
});
