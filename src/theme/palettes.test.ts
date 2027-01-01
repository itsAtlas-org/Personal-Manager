// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The colour-blind axis's categorical-palette swap (PR: colour-blind-safe palettes).
// sourcePalette/sourceColors return their normal, System/scheme-derived hues by default and the
// Okabe–Ito CVD set when the axis is on. The semantic status swap is covered in tokens.test.ts.

import { describe, expect, it } from "vitest";
import { oklabLCH } from "./oklab";
import { ACCENTS, SYSTEMS, type System } from "./profiles";
import {
  birthdayColor,
  milestoneColor,
  calendarColors,
  modColors,
  pinboardColor,
  serviceColor,
  sourceColors,
  sourcePalette,
  sourceShapeIndex,
  taskColor,
} from "./sourcePalette";

describe("colour-blind categorical palettes", () => {
  it("sourcePalette swaps to the CVD set independent of System/accent", () => {
    const normal = sourcePalette("daybook", "ink");
    const cvd = sourcePalette("daybook", "ink", true);
    expect(cvd).not.toEqual(normal);
    expect(cvd[0]).toBe("#56b4e9");
    // System/accent no longer influence the set under the axis
    expect(sourcePalette("strip", "tower", true)).toEqual(cvd);
  });

  it("sourceColors assigns distinct CVD hues, stable across a re-sort", () => {
    const map = sourceColors(["b", "a", "c"], "daybook", "ink", true);
    expect(new Set(map.values()).size).toBe(3);
    // assignment walks the sorted unique ids, so 'a' takes slot 0
    expect(map.get("a")).toBe("#56b4e9");
    expect(sourceColors(["c", "a", "b"], "daybook", "ink", true)).toEqual(map);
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

// PM's milestones, Pinboard, tasks and birthdays lie on the same grid as the calendars.
describe("the colour-blind set with PM's own four", () => {
  type Rgb = readonly [number, number, number];
  // Machado, Oliveira and Fernandes (2009), at full strength, on linear light.
  const EYES: Record<string, readonly Rgb[]> = {
    any: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    "red-blind": [
      [0.152286, 1.052583, -0.204868],
      [0.114503, 0.786281, 0.099216],
      [-0.003882, -0.048116, 1.051998],
    ],
    "green-blind": [
      [0.367322, 0.860646, -0.227968],
      [0.280085, 0.672501, 0.047413],
      [-0.01182, 0.04294, 0.968881],
    ],
  };
  const light = (hex: string): Rgb => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return [r, g, b];
  };
  const seen = (hex: string, eye: readonly Rgb[]): Rgb => {
    const from = light(hex);
    const [r, g, b] = eye.map((row) =>
      Math.max(
        0,
        row.reduce((sum, share, i) => sum + share * from[i], 0),
      ),
    );
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };

  it("keeps all ten apart for every one of those eyes", () => {
    const all = [
      ...sourcePalette("daybook", "ink", true),
      milestoneColor("daybook", true),
      pinboardColor("daybook", true),
      taskColor("daybook", true),
      birthdayColor("daybook", true),
    ];
    for (const [who, eye] of Object.entries(EYES))
      all.forEach((a, i) =>
        all.slice(i + 1).forEach((b) => {
          const [p, q] = [seen(a, eye), seen(b, eye)];
          const apart = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
          expect(apart, `${a} and ${b}, ${who}`).toBeGreaterThan(0.07);
        }),
      );
  });
});

// Each calendar in the colour its service gives it.
describe("calendarColors", () => {
  const calendars = [
    { id: "gcal:a", color: "#039BE5" },
    { id: "ics:b", color: null },
    { id: "outlook:c", color: "lightGreen" },
  ];

  it("is the service's own colour in every look, and PM's hue for a calendar without one", () => {
    for (const system of SYSTEMS) {
      const got = calendarColors(calendars, system, "ink");
      const ours = sourceColors(["gcal:a", "ics:b", "outlook:c"], system, "ink");
      expect(got.get("gcal:a")).toBe("#039be5");
      expect(got.get("ics:b")).toBe(ours.get("ics:b"));
      // A word from before PM kept the shade: the next sync brings that.
      expect(got.get("outlook:c")).toBe(ours.get("outlook:c"));
    }
  });

  it("is PM's own set with the colour-blind palette on", () => {
    const ids = calendars.map((c) => c.id);
    expect(calendarColors(calendars, "daybook", "ink", true)).toEqual(
      sourceColors(ids, "daybook", "ink", true),
    );
  });

  it("keeps a colour near black or white in sight, and leaves every other as it is", () => {
    const light = (hex: string) => oklabLCH(hex).L;
    expect(light(serviceColor("#000000", "daybook")!)).toBeCloseTo(0.4, 1);
    expect(light(serviceColor("#ffffff", "daybook")!)).toBeCloseTo(0.88, 1);
    expect(serviceColor("#f6bf26", "daybook")).toBe("#f6bf26");
    expect(serviceColor("#616161", "daybook")).toBe("#616161");
    for (const odd of [null, undefined, "", "red", "#fff", "#12345g", "url(x)"])
      expect(serviceColor(odd, "daybook"), String(odd)).toBeNull();
  });
});

// The colours of the mods that put dates on the Calendar (#1274).
describe("modColors", () => {
  const axes = SYSTEMS.flatMap((system) =>
    [...ACCENTS[system], "no-such-scheme"].flatMap((accent) =>
      [false, true].map((cvd) => ({ system, accent, cvd })),
    ),
  );
  const own = (system: System, cvd: boolean) => [
    milestoneColor(system, cvd),
    pinboardColor(system, cvd),
    taskColor(system, cvd),
    birthdayColor(system, cvd),
  ];
  const ids = ["mod:acme.a", "mod:acme.b", "mod:acme.c"];

  it("gives three mods three colours in every System, accent and colour-blind choice, none near PM's own or the accent", () => {
    for (const { system, accent, cvd } of axes) {
      const where = `${system} ${accent} ${cvd}`;
      const got = [...modColors(ids, [], system, accent, cvd).values()];
      expect(new Set(got).size, where).toBe(3);
      for (const hue of got) {
        expect(sourcePalette(system, accent, cvd), where).toContain(hue);
        expect(own(system, cvd), where).not.toContain(hue);
      }
    }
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
    const free = modColors([id], [], "daybook", "ink").get(id);
    const all = synced("a", "b", "c", "d", "e", "f", "g");
    const off = all.map((c) => ({ ...c, selected: false }));
    expect(modColors([id], off, "daybook", "ink").get(id)).toBe(free);
    // With every hue taken it is the mod's own place again, and two mods still differ.
    expect(modColors([id], all, "daybook", "ink").get(id)).toBe(free);
    expect(new Set(modColors(ids, all, "daybook", "ink").values()).size).toBe(3);
  });

  it("keeps away from the colour a service gave a calendar, not only from PM's hues", () => {
    const id = "mod:acme.habits";
    const free = modColors([id], [], "daybook", "ink").get(id)!;
    const near = { id: "gcal:a", color: free, selected: true };
    expect(modColors([id], [near], "daybook", "ink").get(id)).not.toBe(free);
  });

  it("is the same at every start whatever order the mods come in, and past the palette still a colour", () => {
    // Pinned: a changed hash would recolour everybody's mods.
    expect(modColors(["mod:acme.habits"], [], "daybook", "ink").get("mod:acme.habits")).toBe(
      "#c38c46",
    );
    const many = Array.from({ length: 20 }, (_, i) => `mod:acme.m${i}`);
    expect(modColors([...many].reverse(), [], "daybook", "ink")).toEqual(
      modColors(many, [], "daybook", "ink"),
    );
    expect([...modColors(many, [], "strip", "tower").values()].every(Boolean)).toBe(true);
    expect(modColors([], [], "daybook", "ink").size).toBe(0);
  });
});
