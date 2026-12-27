// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map is a picture, so no stylesheet guards its colours: this reads every theme PM has, at both
// contrast levels, and holds the map to what a person must be able to tell apart in it.

import { describe, expect, it } from "vitest";
import { contrastRatio, oklabLCH, oklchLuminance } from "../../../../src/kit/design/oklab";
import { ACCENTS, CONTRASTS, MODES, SYSTEMS } from "../../../../src/kit/design/profiles";
import { themeVars } from "../../../../src/kit/design/tokens";
import { css, mix, palette, parseColor, type Lab } from "./colors";

describe("a colour as PM writes it", () => {
  it.each([
    ["#fff", "rgb(255, 255, 255)"],
    ["#16161d", "rgb(22, 22, 29)"],
    ["rgba(255,255,255,0.1)", "rgb(255, 255, 255)"],
    ["rgb(12 200 7 / 50%)", "rgb(12, 200, 7)"],
    ["oklch(0 0 0)", "rgb(0, 0, 0)"],
    ["oklch(100% 0 0)", "rgb(255, 255, 255)"],
    // The values CSS Color 4 gives for these.
    ["oklch(0.62796 0.25768 29.234)", "rgb(255, 0, 0)"],
    ["oklch(0.86644 0.29483 142.5 / 0.4)", "rgb(0, 255, 0)"],
  ])("%s is drawn as %s", (text, drawn) => {
    expect(css(parseColor(text) as Lab)).toBe(drawn);
  });

  it.each(["", "red", "var(--bg)", "#12", "oklch(from red l c h)", "url(x)", "rgb(1, 2)"])(
    "%j is no colour",
    (text) => {
      expect(parseColor(text)).toBeNull();
    },
  );

  it("mixes by equal steps", () => {
    const [black, white] = ["#000", "#fff"].map((text) => parseColor(text) as Lab);
    expect(mix(black, white, 0.5).L).toBeCloseTo(0.5, 3);
    expect(css(mix(black, white, 0))).toBe("rgb(0, 0, 0)");
    expect(css(mix(black, white, 1))).toBe("rgb(255, 255, 255)");
  });
});

const THEMES = SYSTEMS.flatMap((system) =>
  MODES.flatMap((mode) =>
    ACCENTS[system].flatMap((accent) =>
      CONTRASTS.map((contrast) => ({ system, mode, accent, contrast })),
    ),
  ),
);

/** The contrast between two drawn colours, measured by the kit's own means. */
const contrast = (one: string, other: string): number => {
  const light = (rgb: string) => {
    const hex = (rgb.match(/\d+/g) ?? []).map((n) => Number(n).toString(16).padStart(2, "0"));
    const { L, C, H } = oklabLCH(hex.join(""));
    return oklchLuminance(L, C, H);
  };
  return contrastRatio(light(one), light(other));
};

describe.each(THEMES)("in $system, $mode, $accent, contrast $contrast", (theme) => {
  const c = palette(themeVars(theme.system, theme.mode, theme.accent, false, theme.contrast));

  it("every name can be read, on land and on water", () => {
    for (const name of [c.label, c.quietLabel, c.seaLabel]) {
      expect(contrast(name, c.land)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(name, c.sea)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("borders and the edges of downloaded areas stand out", () => {
    for (const line of [c.border, c.area]) {
      expect(contrast(line, c.land)).toBeGreaterThanOrEqual(3);
      expect(contrast(line, c.sea)).toBeGreaterThanOrEqual(3);
    }
  });

  it("pins stand out from land and sea, by themselves and by their edge", () => {
    for (const pin of [c.pin, c.now]) {
      expect(contrast(pin, c.pinEdge)).toBeGreaterThanOrEqual(3);
      expect(contrast(pin, c.land)).toBeGreaterThanOrEqual(3);
      expect(contrast(pin, c.sea)).toBeGreaterThanOrEqual(3);
    }
    // The number on a group.
    expect(contrast(c.label, c.pinEdge)).toBeGreaterThanOrEqual(4.5);
  });

  it("land and sea are told apart, and roads from the land", () => {
    const L = (rgb: string) => (parseColor(rgb) as Lab).L;
    expect(Math.abs(L(c.land) - L(c.sea))).toBeGreaterThan(0.05);
    for (const road of [c.street, c.road, c.mainRoad]) {
      expect(Math.abs(L(road) - L(c.land))).toBeGreaterThan(0.08);
    }
  });
});

it("draws in PM's own first colours when PM gave none, or one that can't be read", () => {
  const plain = palette({});
  expect(plain.land).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
  expect(palette({ "--bg": "none", "--ink": "" })).toEqual(plain);
});
