// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map is a picture, so no stylesheet guards its colours: this reads every theme PM has, at both
// contrast levels, and holds the map to what a person must be able to tell apart in it.

import { describe, expect, it } from "vitest";
import { contrastRatio, oklabLCH, oklchLuminance } from "../../../../src/kit/design/oklab";
import { ACCENTS, CONTRASTS, MODES, SYSTEMS } from "../../../../src/kit/design/profiles";
import { themeVars } from "../../../../src/kit/design/tokens";
import { css, mix, palette, parseColor, type Lab } from "./colors";
import { streetPalette } from "./streetColors";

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

  it("a way that was flown stands out, and so does a spot, the more the warmer it is", () => {
    for (const ground of [c.land, c.sea]) {
      expect(contrast(c.route, ground)).toBeGreaterThanOrEqual(3);
      expect(contrast(c.saved, ground)).toBeGreaterThanOrEqual(3);
      expect(contrast(c.own, ground)).toBeGreaterThanOrEqual(3);
    }
    const [low, middle, high] = c.heat.map((warm) => contrast(warm, c.land));
    expect(high).toBeGreaterThanOrEqual(3);
    expect(high).toBeGreaterThan(middle);
    expect(middle).toBeGreaterThan(low);
    expect(low).toBeGreaterThan(1.2);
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

describe.each(THEMES)("the street map in $system, $mode, $accent, $contrast", (theme) => {
  const vars = themeVars(theme.system, theme.mode, theme.accent, false, theme.contrast);
  const { colors: c, streets } = streetPalette(vars);
  const rgb = (color: string) => css(parseColor(color) as Lab);
  const { kinds, wood, park, farm, wetland, rock, work, shops, school, hospital } = streets;
  const { cemetery, sport, parking } = streets;
  const surfaces = [
    ...[c.land, c.green, c.sand, c.ice, c.town, wood, park, farm, wetland, rock, work, shops],
    ...[school, hospital, cemetery, sport, parking],
  ].map(rgb);
  const grounds = [...surfaces, rgb(c.sea)];
  const lowest = (color: string, on: string[]) =>
    Math.min(...on.map((ground) => contrast(color, ground)));

  it("every name can be read on every ground, a place's name on all but water", () => {
    for (const name of [c.label, c.quietLabel, c.seaLabel]) {
      expect(lowest(name, grounds)).toBeGreaterThanOrEqual(4.5);
    }
    for (const name of Object.values(kinds)) {
      expect(lowest(name, surfaces)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("borders, areas and pins stand out from every ground", () => {
    for (const color of [c.border, c.area, c.pin, c.now]) {
      expect(lowest(color, grounds)).toBeGreaterThanOrEqual(3);
    }
    for (const pin of [c.pin, c.now]) expect(contrast(pin, c.pinEdge)).toBeGreaterThanOrEqual(3);
    expect(contrast(c.label, c.pinEdge)).toBeGreaterThanOrEqual(4.5);
  });

  it("follows the light or the dark of the theme", () => {
    const L = (color: string) => (parseColor(color) as Lab).L;
    expect(L(c.land) > 0.5).toBe(theme.mode === "light");
    expect(Math.abs(L(c.land) - L(c.sea))).toBeGreaterThan(0.05);
    // A road is told from the land by itself or by its edge.
    for (const [road, edge] of [
      [c.street, streets.streetEdge],
      [streets.tertiary, streets.roadEdge],
      [streets.secondary, streets.roadEdge],
      [streets.primary, streets.mainRoadEdge],
      [streets.trunk, streets.mainRoadEdge],
      [streets.motorway, streets.mainRoadEdge],
    ]) {
      const most = Math.max(...[road, edge].map((color) => Math.abs(L(color) - L(c.land))));
      expect(most).toBeGreaterThan(0.08);
    }
  });
});

it("draws in PM's own first colours when PM gave none, or one that can't be read", () => {
  const plain = palette({});
  expect(plain.land).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
  expect(palette({ "--bg": "none", "--ink": "" })).toEqual(plain);
});
