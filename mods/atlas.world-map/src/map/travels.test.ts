// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { SharedLayer } from "../lib/pm";
import { travels } from "../testing";
import { drawTravels, greatCircle, yearsOf, type Shown } from "./travels";

const ALL: Shown = { showRoutes: true, showSpots: true, year: null };

describe("the shortest way over the globe", () => {
  it("begins and ends where it should, and bends towards the pole in between", () => {
    const way = greatCircle([-0.5, 51.5], [-122.4, 37.6]);
    expect(way[0]).toEqual([-0.5, 51.5]);
    expect(way[way.length - 1].map((n) => Math.round(n * 1000) / 1000)).toEqual([-122.4, 37.6]);
    expect(Math.max(...way.map(([, lat]) => lat))).toBeGreaterThan(60);
    expect(way.length).toBeGreaterThan(30);
  });

  it("runs on past the 180 degree line, and never jumps across the map", () => {
    for (const [a, b] of [
      [
        [140, 35],
        [-122, 37],
      ],
      [
        [-122, 37],
        [140, 35],
      ],
      [
        [179.9, -17],
        [-179.9, -16],
      ],
    ]) {
      const way = greatCircle(a, b);
      const jumps = way.slice(1).map(([lon], i) => Math.abs(lon - way[i][0]));
      expect(Math.max(...jumps)).toBeLessThan(20);
      expect((((way[way.length - 1][0] - b[0]) % 360) + 360) % 360).toBeCloseTo(0, 6);
    }
  });

  it("is a number everywhere, also to the place right opposite and to the same one", () => {
    for (const [a, b] of [
      [
        [0, 0],
        [180, 0],
      ],
      [
        [10, 90],
        [10, -90],
      ],
      [
        [5, 5],
        [5, 5],
      ],
    ]) {
      expect(greatCircle(a, b).flat().every(Number.isFinite)).toBe(true);
    }
  });
});

describe("what is drawn", () => {
  it("has one line for there and back, and one spot for all years", () => {
    const { routes, spots, names } = drawTravels([travels()], ALL);
    expect(routes.features.map(({ properties }) => properties)).toEqual([{ count: 3 }]);
    expect(spots.features.map(({ geometry }) => geometry.coordinates)).toEqual([
      [10.1, 50.1],
      [10.2, 50.2],
    ]);
    expect(names.features.map(({ properties }) => properties)).toEqual([
      { name: "Fernwick", count: 101, end: 0 },
      { name: "Larkhaven (LKH)", count: 3, end: 1 },
      // As good as in Fernwick, which has its name already.
      { name: "", count: 3, end: 1 },
    ]);
  });

  it("names every airport from close by, where it stands apart from its town", () => {
    const names = (step: number) =>
      drawTravels([travels()], ALL, step).names.features.map(({ properties }) => properties?.name);
    expect(names(7)).toContain("");
    expect(names(8)).not.toContain("");
    expect(names(8)).toHaveLength(3);
  });

  it("is of one year when that was chosen, and only of what is shown", () => {
    const of = (over: Partial<Shown>) => {
      const { routes, spots, names } = drawTravels([travels()], { ...ALL, ...over });
      return [routes, spots, names].map(({ features }) => features.length);
    };
    expect(of({ year: 2025 })).toEqual([1, 1, 3]);
    expect(of({ year: 2024 })).toEqual([0, 1, 1]);
    expect(of({ year: 1999 })).toEqual([0, 0, 0]);
    expect(of({ showSpots: false })).toEqual([1, 0, 2]);
    expect(of({ showRoutes: false })).toEqual([0, 2, 1]);
  });

  it("is warmer the more often they were there, and home doesn't put out all else", () => {
    const at = (count: number) =>
      drawTravels([travels({ spots: [[1, 1, 2, 2026, count]] })], ALL).spots.features[0].properties
        ?.warmth as number;
    expect(at(1)).toBeGreaterThanOrEqual(0.2);
    expect(at(100)).toBeGreaterThan(at(10));
    expect(at(1_000_000)).toBe(1);
  });

  it("is warm as one where the map can't tell the spots apart, and has dots alone close up", () => {
    const at = (step: number) => {
      const { warmth, spots } = drawTravels([travels()], ALL, step);
      return [warmth.features.length, spots.features.length];
    };
    expect([0, 4, 9, 10, 14].map(at)).toEqual([
      [1, 2],
      [1, 2],
      [2, 2],
      [0, 2],
      [0, 2],
    ]);
    const [one] = drawTravels([travels()], ALL, 0).warmth.features;
    // In the middle of them, by how often each was.
    expect(one.geometry.coordinates[0]).toBeCloseTo((10.1 * 100 + 10.2) / 101, 6);
  });

  it("twenty thousand spots are ready at once at each distance", () => {
    const spots = Array.from({ length: 20_000 }, (_, i): SharedLayer["spots"][number] => [
      ((i * 7919) % 36_000) / 100 - 180,
      ((i * 104_729) % 16_000) / 100 - 80,
      ...([2, 2026, 1 + (i % 50)] as const),
    ]);
    const start = performance.now();
    drawTravels([travels({ spots })], ALL, 6);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("puts what several mods left together", () => {
    const two = [travels(), travels({ mod: "atlas.other" })];
    expect(drawTravels(two, ALL).routes.features[0].properties).toEqual({ count: 6 });
  });
});

it("the years are of what is shown, the newest first", () => {
  expect(yearsOf([travels()], ALL)).toEqual([2026, 2025, 2024]);
  expect(yearsOf([travels()], { showRoutes: true, showSpots: false })).toEqual([2026, 2025]);
  expect(yearsOf([], ALL)).toEqual([]);
});
