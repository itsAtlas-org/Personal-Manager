// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import { gathered } from "./paint";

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
