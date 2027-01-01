// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { around, fitted, flat, moved, onScreen, under, worldView, zoomed } from "./flat";

const SIZE = { width: 1000, height: 600 };

describe("the flat map", () => {
  it("has the world 1 wide, with the equator in its middle", () => {
    expect(flat([0, 0])).toEqual([0.5, 0.5]);
    expect(flat([-180, 0])[0]).toBe(0);
    expect(flat([0, 60])[1]).toBeLessThan(0.5);
  });

  it("starts with the whole world and goes no further out", () => {
    const world = worldView(SIZE);
    expect(world.scale).toBe(1000);
    expect(zoomed(world, SIZE, 0.5, [500, 300])).toEqual(world);
  });

  it("keeps what is under the pointer there when it goes closer", () => {
    const world = worldView(SIZE);
    const spot = under(world, SIZE, [700, 250]);
    const closer = zoomed(world, SIZE, 3, [700, 250]);
    expect(closer.scale).toBe(3000);
    const [left, top] = onScreen(closer, SIZE, spot);
    expect(left).toBeCloseTo(700, 6);
    expect(top).toBeCloseTo(250, 6);
  });

  it("goes on at its sides, but not over its top", () => {
    const close = zoomed(worldView(SIZE), SIZE, 4, [500, 300]);
    const east = moved(close, SIZE, -2500, 0);
    expect(east.x).toBeCloseTo(close.x + 2500 / 4000 - 1, 6);
    const top = moved(close, SIZE, 0, 100_000);
    expect(under(top, SIZE, [500, 0])[1]).toBeCloseTo(flat([0, 81])[1], 6);
  });

  it("fits places into the window, the short way round", () => {
    const [tokyo, sanFrancisco] = [flat([139.7, 35.7]), flat([-122.4, 37.8])];
    const box = around([tokyo, sanFrancisco]);
    expect(box?.[0]).toBeCloseTo(tokyo[0], 6);
    expect(box?.[2]).toBeCloseTo(sanFrancisco[0] + 1, 6);
    const view = fitted([tokyo, sanFrancisco], SIZE, 50);
    for (const spot of [tokyo, sanFrancisco]) {
      const [left] = onScreen(view, SIZE, spot);
      expect(left).toBeGreaterThanOrEqual(49);
      expect(left).toBeLessThanOrEqual(951);
    }
  });

  it("is the whole world when there is nothing to fit", () => {
    expect(fitted([], SIZE, 50)).toEqual(worldView(SIZE));
  });
});

it("shows a life all over the world with the seam in the Pacific, and a trip over it whole", () => {
  const all = [
    [-122, 47],
    [0, 51],
    [139, 35],
  ].map(([x, y]) => flat([x, y]));
  expect(fitted(all, SIZE, 40).x).toBeCloseTo(0.52, 1);
  const pacific = [
    [172, -41],
    [-149, -17],
  ].map(([x, y]) => flat([x, y]));
  const [left, , right] = around(pacific) ?? [0, 0, 0, 0];
  expect(right - left).toBeLessThan(0.2);
});
