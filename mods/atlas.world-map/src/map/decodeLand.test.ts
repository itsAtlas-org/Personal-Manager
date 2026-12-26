// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { decodeLand, shores, type Position } from "./decodeLand";
import { LAND } from "./land";

const land = decodeLand(LAND);

/** Whether the ring goes round the point: how many times a line from it to the east meets the ring. */
const goesRound = (ring: Position[], [x, y]: Position): boolean => {
  let inside = false;
  for (let i = 1; i < ring.length; i += 1) {
    const [x1, y1] = ring[i - 1];
    const [x2, y2] = ring[i];
    if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) inside = !inside;
  }
  return inside;
};
const isLand = (point: Position): boolean =>
  land.some(
    ([shore, ...water]) => goesRound(shore, point) && !water.some((r) => goesRound(r, point)),
  );

describe("the outline of the world", () => {
  it("reads steps back into closed rings", () => {
    expect(decodeLand([["100,200 50,0 0,-25"]])).toEqual([
      [
        [
          [1, 2],
          [1.5, 2],
          [1.5, 1.75],
          [1, 2],
        ],
      ],
    ]);
  });

  it("holds Natural Earth's 127 pieces of land, all of them on the globe", () => {
    expect(land).toHaveLength(127);
    const points = land.flat(2);
    expect(points.length).toBeGreaterThan(5000);
    expect(points.every(([x, y]) => Math.abs(x) <= 180 && Math.abs(y) <= 90)).toBe(true);
    expect(land.flat().every((ring) => ring.length >= 4)).toBe(true);
  });

  it.each<[string, Position]>([
    ["London", [-0.13, 51.5]],
    ["Delhi", [77.2, 28.6]],
    ["Brasília", [-47.9, -15.8]],
    ["Alice Springs", [133.9, -23.7]],
    ["the South Pole's edge", [0, -89]],
    ["Hokkaido", [142.9, 43.4]],
  ])("has land at %s", (_, point) => {
    expect(isLand(point)).toBe(true);
  });

  it.each<[string, Position]>([
    ["the middle of the Atlantic", [-40, 30]],
    ["the middle of the Pacific", [-150, 0]],
    ["the Mediterranean", [18, 35]],
    ["the Caspian Sea", [51, 41]],
    ["the North Pole", [0, 89.9]],
  ])("has water in %s", (_, point) => {
    expect(isLand(point)).toBe(false);
  });
});

describe("the shores", () => {
  it("leave out the steps along the edge of the map, where a shape is cut and no shore is", () => {
    const cut: Position[] = [
      [170, 60],
      [180, 62],
      [180, 68],
      [170, 66],
      [170, 60],
    ];
    expect(shores([[cut]])).toEqual([cut.slice(0, 2), cut.slice(2)]);
    const south: Position[] = [
      [-180, -80],
      [0, -70],
      [180, -80],
      [180, -90],
      [-180, -90],
      [-180, -80],
    ];
    expect(shores([[south]])).toEqual([south.slice(0, 3)]);
  });

  it("draw no line down the 180 degree line or along the South Pole in the real outline", () => {
    const lines = shores(land);
    const steps = lines.flatMap((line) => line.slice(1).map((to, i) => [line[i], to]));
    expect(steps.length).toBeGreaterThan(4900);
    expect(steps.filter(([[a], [b]]) => a === b && Math.abs(a) === 180)).toEqual([]);
    expect(steps.filter(([[, a], [, b]]) => a === -90 && b === -90)).toEqual([]);
  });
});
