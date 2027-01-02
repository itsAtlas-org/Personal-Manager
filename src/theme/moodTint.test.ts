// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { MOOD_HUE, moodStrength, moodTint } from "./moodTint";
import { contrastRatio, oklabLCH } from "./oklab";
import { fillLum, labOf, lumOfLab, lumOfSrgb, srgbOf } from "./paint";
import { ACCENTS, CONTRASTS, MODES, SYSTEMS } from "./profiles";
import { themeVars } from "./tokens";

describe("the wash behind a day for its mood", () => {
  it("is stronger the better the day was, and the lowest day still has one", () => {
    const steps = [1, 2, 3, 4, 5].map(moodStrength);
    for (let i = 1; i < steps.length; i += 1) expect(steps[i]).toBeGreaterThan(steps[i - 1] + 3);
    expect(steps[0]).toBeGreaterThan(5);
    expect(moodTint(5)).toBe(`color-mix(in oklab, ${MOOD_HUE} ${steps[4]}%, transparent)`);
  });

  it("isn't red", () => {
    const { H } = oklabLCH(MOOD_HUE);
    expect(H).toBeGreaterThan(320);
    expect(H).toBeLessThan(350);
  });

  // Month writes the day's number in --ink2 and the month's name in --ink on it; Year the number in --ink, on
  // the disc of a day with an event (14% of the ink) at the darkest.
  it("keeps the day's number readable in every look", () => {
    for (const system of SYSTEMS)
      for (const mode of MODES)
        for (const contrast of CONTRASTS)
          for (const accent of ACCENTS[system]) {
            const v = themeVars(system, mode, accent, false, contrast);
            const at = `${system}/${mode}/${contrast}/${accent}`;
            const ink = lumOfLab(labOf(v["--ink"]));
            for (const under of ["--bg", "--panel"] as const) {
              const strength = moodStrength(5) / 100;
              const wash = fillLum(labOf(MOOD_HUE), strength, labOf(v[under]), false);
              expect(contrastRatio(lumOfLab(labOf(v["--ink2"])), wash), at).toBeGreaterThan(4.5);
              const [hue, ground, dark] = [MOOD_HUE, v[under], v["--ink"]].map((c) =>
                srgbOf(labOf(c)),
              );
              const disc = lumOfSrgb(
                [0, 1, 2].map(
                  (i) => (hue[i] * strength + ground[i] * (1 - strength)) * 0.86 + dark[i] * 0.14,
                ),
              );
              expect(contrastRatio(ink, disc), at).toBeGreaterThan(4.5);
            }
          }
  });
});
