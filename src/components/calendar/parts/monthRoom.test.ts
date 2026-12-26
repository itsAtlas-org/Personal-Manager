// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  chipsThatFit,
  dotsThatFit,
  lanesThatFit,
  leastRowH,
  MAX_DOTS,
  monthHeights,
} from "./monthRoom";
import { MONTH_MAX_BAND_LANES } from "./useMonthGrid";

// The root font size at each Text size (Small, Default, Large, Extra large).
const REMS = [14.4, 16, 18.4, 20.8];

/** What a day draws, in the browser's unrounded px: its parts as their classes make them. */
function drawn(rem: number, lanes: number, chips: number, more: boolean, chipPad = 2) {
  const items = chips + (more ? 1 : 0);
  return (
    1 + // the row's rule
    0.5 * rem + // py-1
    Math.ceil(1.375 * rem - 1e-6) + // the number line, set in px
    lanes * monthHeights(rem).band +
    chips * (0.6875 * rem * 1.25 + chipPad) +
    Math.max(0, items - 1) * 0.125 * rem +
    (more ? 0.875 * rem : 0)
  );
}

describe("monthRoom", () => {
  it("is the old fixed heights at the default text size", () => {
    expect(monthHeights(16)).toMatchObject({ pad: 4, num: 22, band: 16 });
  });

  it("never says more fits than does, and shows everything that does", () => {
    for (const rem of REMS) {
      for (let row = leastRowH(rem); row <= 260; row++) {
        const most = lanesThatFit(row, rem);
        expect(drawn(rem, most, 0, true)).toBeLessThanOrEqual(row);
        for (let lanes = 0; lanes <= most; lanes++) {
          for (let count = 0; count <= 6; count++) {
            for (const [max, othersHidden, chipPad] of [
              [3, false, 2],
              [4, false, 2],
              [3, true, 2],
              [4, false, 0],
            ] as const) {
              const fit = chipsThatFit({
                rowPx: row,
                rem,
                lanes,
                count,
                max,
                othersHidden,
                chipPad,
              });
              const more = othersHidden || fit < count;
              expect(fit).toBeLessThanOrEqual(Math.min(count, max));
              expect(drawn(rem, lanes, fit, more, chipPad)).toBeLessThanOrEqual(row);
              // One more wouldn't have fitted (by more than the rounding).
              if (fit < Math.min(count, max)) {
                const next = drawn(rem, lanes, fit + 1, othersHidden || fit + 1 < count, chipPad);
                expect(next + 2 * (fit + 2)).toBeGreaterThan(row);
              }
            }
          }
        }
      }
    }
  });

  it("draws all of a day's chips without keeping room for a line it doesn't need", () => {
    // 31 px go on the rule, padding and number; three chips and two gaps are 52.
    const day = { rem: 16, lanes: 0, count: 3, max: 3, othersHidden: false };
    expect(chipsThatFit({ ...day, rowPx: 83 })).toBe(3);
    expect(chipsThatFit({ ...day, rowPx: 82 })).toBe(2);
    expect(chipsThatFit({ ...day, rowPx: 83, othersHidden: true })).toBe(2);
  });

  it("draws whole dots only, with room for +N when any are left out", () => {
    for (const rem of REMS) {
      for (let cellPx = 20; cellPx <= 200; cellPx++) {
        for (let count = 0; count <= 12; count++) {
          for (const othersHidden of [0, 2]) {
            const n = dotsThatFit({ cellPx, rem, count, othersHidden });
            const left = count - n + othersHidden;
            const label = left > 0 ? `+${left}`.length * 0.3375 * rem + 0.125 * rem : 0;
            const width = n * 0.5 * rem + Math.max(0, n - 1) * 0.125 * rem + label;
            if (n > 0) expect(width).toBeLessThanOrEqual(cellPx - 1 - 0.5 * rem);
          }
        }
      }
    }
    const day = { rem: 16, count: 5, othersHidden: 0 };
    // Five dots and four gaps are 48 px, in a cell of 57.
    expect(dotsThatFit({ ...day, cellPx: 57 })).toBe(5);
    expect(dotsThatFit({ ...day, cellPx: 56 })).toBe(3);
    expect(dotsThatFit({ ...day, cellPx: 0 })).toBe(MAX_DOTS);
  });

  it("draws no chip where only the line fits, and the least row holds a lane and the line", () => {
    for (const rem of REMS) {
      const row = leastRowH(rem);
      expect(row).toBeGreaterThanOrEqual(56);
      expect(lanesThatFit(row, rem)).toBe(1);
      expect(
        chipsThatFit({ rowPx: row, rem, lanes: 1, count: 5, max: 3, othersHidden: false }),
      ).toBe(0);
      expect(drawn(rem, 1, 0, true)).toBeLessThanOrEqual(row);
    }
    expect(leastRowH(8)).toBe(56);
    expect(lanesThatFit(1000, 16)).toBe(MONTH_MAX_BAND_LANES);
  });
});
