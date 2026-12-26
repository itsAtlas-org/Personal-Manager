// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The colour-blind axis's categorical-palette swap (PR: colour-blind-safe palettes).
// sourcePalette/sourceColors return their normal, System/accent-derived hues by default and the
// Okabe–Ito CVD set when the axis is on. The semantic status swap is covered in tokens.test.ts.

import { describe, expect, it } from "vitest";
import { ACCENTS, SYSTEMS, type System } from "./profiles";
import {
  milestoneColor,
  modColors,
  pinboardColor,
  sourceColors,
  sourcePalette,
  sourceShapeIndex,
  taskColor,
} from "./sourcePalette";

describe("colour-blind categorical palettes", () => {
  it("sourcePalette swaps to the CVD set independent of System/accent", () => {
    const normal = sourcePalette("slate", "#5b8cff");
    const cvd = sourcePalette("slate", "#5b8cff", true);
    expect(cvd).not.toEqual(normal);
    expect(cvd[0]).toBe("#56b4e9");
    // System/accent no longer influence the set under the axis
    expect(sourcePalette("terminal", "#9ece6a", true)).toEqual(cvd);
  });

  it("sourceColors assigns distinct CVD hues, stable across a re-sort", () => {
    const map = sourceColors(["b", "a", "c"], "slate", "mono", true);
    expect(new Set(map.values()).size).toBe(3);
    // assignment walks the sorted unique ids, so 'a' takes slot 0
    expect(map.get("a")).toBe("#56b4e9");
    expect(sourceColors(["c", "a", "b"], "slate", "mono", true)).toEqual(map);
  });

  it("sourceShapeIndex tracks the same sorted slots as sourceColors", () => {
    const shapes = sourceShapeIndex(["b", "a", "c"]);
    expect(shapes.get("a")).toBe(0);
    expect(shapes.get("b")).toBe(1);
    expect(shapes.get("c")).toBe(2);
    // pure function of the id SET — a re-sort of the same ids yields the same slots (so a source's
    // shape tracks its colour, which uses the same assignment)
    expect(sourceShapeIndex(["c", "a", "b"])).toEqual(shapes);
    // an unknown id (e.g. an overlay pseudo-calendar) has no slot → the dot stays a plain circle
    expect(shapes.get("milestones")).toBeUndefined();
  });
});

// The colours of the mods that put dates on the Calendar (#1274).
describe("modColors", () => {
  const axes = SYSTEMS.flatMap((system) =>
    [...ACCENTS[system], "#123456"].flatMap((accent) =>
      [false, true].map((cvd) => ({ system, accent, cvd })),
    ),
  );
  const own = (system: System) => [
    milestoneColor(system),
    pinboardColor(system),
    taskColor(system),
  ];
  const ids = ["mod:acme.a", "mod:acme.b", "mod:acme.c"];

  it("gives three mods three colours in every System, accent and colour-blind choice, none near PM's own or the accent", () => {
    for (const { system, accent, cvd } of axes) {
      const where = `${system} ${accent} ${cvd}`;
      const got = [...modColors(ids, [], system, accent, cvd).values()];
      expect(new Set(got).size, where).toBe(3);
      for (const hue of got) {
        expect(sourcePalette(system, accent, cvd), where).toContain(hue);
        expect(own(system), where).not.toContain(hue);
      }
    }
    // Not only another hex: slate's Pinboard rust and the colour-blind vermilion are one colour to look at.
    const many = Array.from({ length: 40 }, (_, i) => `mod:acme.m${i}`);
    expect([...modColors(many, [], "slate", "mono", true).values()]).not.toContain("#d55e00");
  });

  it("takes a hue no synced calendar has while there is one, and the same whatever order they come in", () => {
    const synced = (...at: string[]) => at.map((id) => ({ id, selected: true }));
    for (const { system, accent, cvd } of axes) {
      const where = `${system} ${accent} ${cvd}`;
      const calendars = synced("gcal:a", "gcal:b");
      const theirs = [...sourceColors(["gcal:a", "gcal:b"], system, accent, cvd).values()];
      for (let i = 0; i < 12; i++) {
        const id = `mod:acme.m${i}`;
        const hue = modColors([id], calendars, system, accent, cvd).get(id);
        expect(theirs, where).not.toContain(hue);
        expect(modColors([id], [...calendars].reverse(), system, accent, cvd).get(id)).toBe(hue);
      }
    }
    // One that isn't synced draws nothing, so it keeps nobody from its hue.
    const id = "mod:acme.habits";
    const free = modColors([id], [], "slate", "mono").get(id);
    const all = synced("a", "b", "c", "d", "e", "f", "g");
    const off = all.map((c) => ({ ...c, selected: false }));
    expect(modColors([id], off, "slate", "mono").get(id)).toBe(free);
    // With every hue taken it is the mod's own place again, and two mods still differ.
    expect(modColors([id], all, "slate", "mono").get(id)).toBe(free);
    expect(new Set(modColors(ids, all, "slate", "mono").values()).size).toBe(3);
  });

  it("is the same at every start whatever order the mods come in, and past the palette still a colour", () => {
    // Pinned: a changed hash would recolour everybody's mods.
    expect(modColors(["mod:acme.habits"], [], "slate", "mono").get("mod:acme.habits")).toBe(
      "#9b8cf0",
    );
    const many = Array.from({ length: 20 }, (_, i) => `mod:acme.m${i}`);
    expect(modColors([...many].reverse(), [], "slate", "mono")).toEqual(
      modColors(many, [], "slate", "mono"),
    );
    expect([...modColors(many, [], "terminal", "#9ece6a").values()].every(Boolean)).toBe(true);
    expect(modColors([], [], "slate", "mono").size).toBe(0);
  });
});
