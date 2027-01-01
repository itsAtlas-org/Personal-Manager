// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { eventColour, eventFill, eventHover, inkOn, ownColour, PICKER_ORDER } from "./eventPalette";
import { contrastRatio, lchHex, oklabLCH, oklchLuminance } from "./oklab";
import { fillLum, labOf, lumOfLab, lumOfSrgb, srgbOf } from "./paint";
import { ACCENTS, CONTRASTS, MODES, SYSTEMS } from "./profiles";
import { themeVars } from "./tokens";
import { serviceColor, sourcePalette } from "./sourcePalette";

const OWN = Array.from({ length: 11 }, (_, i) => eventColour(String(i + 1))!);

describe("Google's event colours", () => {
  it("names ids 1-11 as Google's picker does", () => {
    expect(OWN.map((c) => c.name)).toEqual([
      "Lavender",
      "Sage",
      "Grape",
      "Flamingo",
      "Banana",
      "Tangerine",
      "Peacock",
      "Graphite",
      "Blueberry",
      "Basil",
      "Tomato",
    ]);
  });

  it("has eleven distinct six-digit colours", () => {
    const hexes = OWN.map((c) => c.hex);
    expect(new Set(hexes).size).toBe(11);
    for (const h of hexes) expect(h).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("lists all eleven once for the picker, in the order Google's menu does (C13, INFERRED)", () => {
    expect(PICKER_ORDER.map((id) => eventColour(id)?.name)).toEqual([
      "Tomato",
      "Flamingo",
      "Tangerine",
      "Banana",
      "Sage",
      "Basil",
      "Peacock",
      "Blueberry",
      "Lavender",
      "Grape",
      "Graphite",
    ]);
    expect(new Set(PICKER_ORDER).size).toBe(11);
  });

  it("gives no colour for none, or an id it doesn't know", () => {
    for (const id of [null, undefined, "", "0", "12", "constructor", "toString"]) {
      expect(eventColour(id)).toBeNull();
    }
  });
});

describe("a label's colour (#1493)", () => {
  const label = (color: string, name: string | null = null) => ({ label: { name, color } });

  it("goes before the event's own, which it falls back to", () => {
    expect(ownColour({ color_id: "5", ...label("#112233", "Planting") })).toMatchObject({
      name: "Planting",
      hex: "#112233",
      ink: "#ffffff",
    });
    expect(ownColour({ color_id: "5" })).toBe(eventColour("5"));
    expect(ownColour({ color_id: null, label: null })).toBeNull();
  });

  it("takes #rrggbb and nothing else", () => {
    for (const bad of ["red", "#123", "#1234567", "url(x)", "#11223g", "#112233;x", ""]) {
      expect(ownColour({ color_id: "5", ...label(bad) }), bad).toBe(eventColour("5"));
    }
    expect(ownColour(label("#ABCDEF"))?.hex).toBe("#abcdef");
  });

  it("goes by Google's name for its colour when it has none of its own", () => {
    expect(ownColour(label("#039be5"))?.name).toBe("Peacock");
    expect(ownColour(label("#112233"))?.name).toBe("A colour without a name");
  });

  it("is the same object each time, so a card isn't drawn again for it", () => {
    expect(ownColour(label("#112233", "a"))).toBe(ownColour(label("#112233", "a")));
  });

  // Anybody's colour: a grid over all of sRGB, at rest and under the pointer.
  it("has text that reads at 4.5:1 or better on any colour", () => {
    const steps = Array.from({ length: 18 }, (_, i) => i * 15);
    let worst = 21;
    const byte = (n: number) => n.toString(16).padStart(2, "0");
    const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    for (const r of steps)
      for (const g of steps)
        for (const b of steps) {
          const own = ownColour(label(`#${byte(r)}${byte(g)}${byte(b)}`))!;
          for (const f of [1, Number(eventHover(own).split("-")[1]) / 100]) {
            const lum = (hex: string) => lumOfSrgb(channels(hex).map((c) => Math.min(1, c * f)));
            worst = Math.min(worst, contrastRatio(lum(own.ink), lum(own.hex)));
          }
        }
    expect(worst).toBeGreaterThanOrEqual(4.5);
  });
});

describe("eventFill and inkOn", () => {
  it("fill an event solid with its own colour, whatever the surface's calendar tint", () => {
    const lavender = eventColour("1");
    expect(eventFill(lavender, "#5b8cff", 18, "var(--surface)")).toBe("#7986cb");
    expect(eventFill(lavender, "#5b8cff", null)).toBe("#7986cb");
    expect(inkOn(lavender)).toEqual({ color: "#1f1f1f" });
    expect(inkOn(eventColour("11"))).toEqual({ color: "#ffffff" });
  });

  it("fall back to the calendar's tint and the token text, or to no fill where there's none", () => {
    expect(eventFill(null, "#5b8cff", 16)).toBe("color-mix(in oklab, #5b8cff 16%, transparent)");
    expect(eventFill(null, "#5b8cff", 18, "var(--surface)")).toBe(
      "color-mix(in oklab, #5b8cff 18%, var(--surface))",
    );
    expect(eventFill(null, "#5b8cff", null)).toBeUndefined();
    expect(inkOn(null)).toBeUndefined();
  });
});

const hexLum = (hex: string): number => {
  const { L, C, H } = oklabLCH(hex);
  return oklchLuminance(L, C, H);
};

describe("text on an event's own colour", () => {
  // Title, time and place are all drawn in the colour's ink, at 9-11px: the 4.5:1 floor. The fill is
  // solid, so this holds in every look and mode alike. And each ink is the better of dark and white.
  it("reads at 4.5:1 or better, on every colour", () => {
    for (const own of OWN) {
      const ratio = contrastRatio(hexLum(own.ink), hexLum(own.hex));
      expect(ratio, own.name).toBeGreaterThanOrEqual(4.5);
      const other = own.ink === "#ffffff" ? "#1f1f1f" : "#ffffff";
      expect(ratio, own.name).toBeGreaterThan(contrastRatio(hexLum(other), hexLum(own.hex)));
    }
  });

  // `brightness(f)` scales every gamma-encoded channel of the element, text included, and clamps at
  // the top: brightening Basil under white text took it to 4.27:1. Each colour's hover keeps 4.5:1.
  it("still reads while the event is hovered", () => {
    const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const hovered = (hex: string, f: number) => channels(hex).map((c) => Math.min(1, c * f));
    expect(eventHover(null)).toBe("hover:brightness-110");
    for (const own of OWN) {
      const f = eventHover(own) === "hover:brightness-90" ? 0.9 : 1.1;
      const ratio = contrastRatio(lumOfSrgb(hovered(own.ink, f)), lumOfSrgb(hovered(own.hex, f)));
      expect(ratio, own.name).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("text on the tint of a colour some service gave a calendar", () => {
  // Any colour at all can come: a grid over lightness and hue, the strongest of each, with the greys.
  const given = [0, 0.2, 0.39, 0.5, 0.65, 0.79, 0.87, 1].flatMap((L) => [
    lchHex([L, 0, 0]),
    ...Array.from({ length: 12 }, (_, i) => lchHex([L, 0.3, i * 30])),
  ]);
  it("reads at 4.5:1 or better in every look, mode and contrast", () => {
    for (const system of SYSTEMS)
      for (const mode of MODES)
        for (const contrast of CONTRASTS)
          for (const accent of ACCENTS[system]) {
            const v = themeVars(system, mode, accent, false, contrast);
            const ink = lumOfLab(labOf(v["--ink2"]));
            const mix = (a: number[], share: number, b: number[]) =>
              a.map((x, i) => x * share + b[i] * (1 - share));
            for (const hex of given) {
              const shown = serviceColor(hex, system)!;
              const tints = [
                fillLum(labOf(shown), 0.18, labOf(v["--surface"]), true),
                ...[v["--bg"], v["--panel"]].map((g) =>
                  fillLum(labOf(shown), 0.22, labOf(g), false),
                ),
              ];
              if (system === "sky")
                for (const sky of ["--sky0", "--sky1", "--sky2"] as const)
                  tints.push(
                    lumOfSrgb(mix([...srgbOf(labOf(shown))], 0.22, [...srgbOf(labOf(v[sky]))])),
                  );
              const worst = Math.min(...tints.map((y) => contrastRatio(ink, y)));
              expect(
                worst,
                `${hex} as ${shown}, ${system}/${mode}/${contrast}/${accent}`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
  });
});

describe("text on a calendar's tint", () => {
  // An event without its own colour sits on its calendar's tint, and its time is small mono text. It
  // was --ink4, which fell to 3.5:1 on some tints (and --ink3 no better); --ink2 clears 4.5:1 on all
  // of them: every calendar hue (the colour-blind set too), every look, mode, contrast and accent.
  const SITES: { name: string; pct: number; opaque: boolean; unders: `--${string}`[] }[] = [
    { name: "a Day/Week card", pct: 18, opaque: true, unders: ["--surface"] },
    { name: "a Month chip", pct: 16, opaque: false, unders: ["--bg", "--panel"] },
    { name: "a Month bar", pct: 20, opaque: false, unders: ["--bg", "--panel"] },
    { name: "an all-day bar", pct: 22, opaque: false, unders: ["--bg", "--panel"] },
    { name: "a Terminal bar", pct: 14, opaque: false, unders: ["--bg", "--panel"] },
  ];
  for (const site of SITES) {
    it(`keeps the time readable on ${site.name}`, () => {
      for (const system of SYSTEMS) {
        for (const mode of MODES) {
          for (const contrast of CONTRASTS) {
            for (const accent of ACCENTS[system]) {
              for (const colorblind of [false, true]) {
                const v = themeVars(system, mode, accent, colorblind, contrast);
                for (const hue of sourcePalette(system, accent, colorblind)) {
                  for (const under of site.unders) {
                    const y = fillLum(labOf(hue), site.pct / 100, labOf(v[under]), site.opaque);
                    const ratio = contrastRatio(lumOfLab(labOf(v["--ink2"])), y);
                    expect(
                      ratio,
                      `${hue} on ${under}, ${system}/${mode}/${contrast}/${accent}`,
                    ).toBeGreaterThanOrEqual(4.5);
                  }
                }
              }
            }
          }
        }
      }
    });
  }
});
