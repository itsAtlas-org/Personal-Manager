// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import { dotOver, dotSize, gathered } from "./paint";

it("gathers hotspots that are one light from afar, and keeps them apart close by", () => {
  const hot = [
    { at: [13.38, 52.5] as [number, number], times: 2 },
    { at: [13.39, 52.51] as [number, number], times: 3 },
    { at: [-9.14, 38.71] as [number, number], times: 1 },
  ];
  expect(gathered(hot, 1000).map(({ times }) => times)).toEqual([5, 1]);
  expect(gathered(hot, 1_000_000)).toHaveLength(3);
  // Worked out once for each doubling.
  expect(gathered(hot, 900)).toBe(gathered(hot, 1000));
});

it("grows a town's dot over its airport from afar, and lets go of it close by", () => {
  // About 25 km.
  const dot = { ports: [0.0006] };
  expect(dotOver(dot, 1000)).toBe(dotSize(1000));
  expect(dotOver(dot, 10_000)).toBeCloseTo(7.5);
  expect(dotOver(dot, 40_000)).toBe(dotSize(40_000));
});
