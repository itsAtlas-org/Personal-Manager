// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How much of a Month day fits in its row, shared by the two Months (`MonthView` and the text table's
// `TerminalMonthTable`). Everything in a row is drawn in rem, so it grows with Text size: the heights
// are worked out from the root font size, in px, rounded up (and the room there is rounded down), so
// nothing is ever cut.

import { MONTH_MAX_BAND_LANES } from "./useMonthGrid";

/** A row is never lower than this, however small the text. */
const FLOOR_H = 56;

/** The root font size in px, which every rem is measured against. */
export function rootRem(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

// (A hair off before rounding, so float noise doesn't add a pixel.)
const up = (px: number) => Math.ceil(px - 1e-6);

/** The heights of a row's parts, in px. */
export function monthHeights(rem: number) {
  return {
    /** The row's rule under it. */
    border: 1,
    /** A cell's padding, above and below (`py-1`). */
    pad: up(0.25 * rem),
    /** The day number's line. */
    num: up(1.375 * rem),
    /** A band lane. */
    band: up(rem),
    /** A chip's line (its text's size × `leading-tight`), before any padding. */
    chipLine: up(0.6875 * rem * 1.25),
    /** Between chips (`gap-0.5`). */
    gap: up(0.125 * rem),
    /** "+N more" (its `leading-[0.875rem]`), and the dots' line at Glance, which holds it. */
    more: up(0.875 * rem),
  };
}

/** A row's height less what every day in it spends before the bands. */
function inside(rowPx: number, rem: number) {
  const h = monthHeights(rem);
  return Math.floor(rowPx) - h.border - 2 * h.pad - h.num;
}

/** The lowest a row may be: one band lane and the "+N more" line under the day number. */
export function leastRowH(rem: number): number {
  const h = monthHeights(rem);
  return Math.max(FLOOR_H, h.border + 2 * h.pad + h.num + h.band + h.more);
}

/** How many lanes of bands a row has room for, keeping a "+N more" line free below them. */
export function lanesThatFit(rowPx: number, rem: number): number {
  const h = monthHeights(rem);
  const fit = Math.floor((inside(rowPx, rem) - h.more) / h.band);
  return Math.max(1, Math.min(MONTH_MAX_BAND_LANES, fit));
}

/** How many dots a day draws at Glance, however wide it is. */
export const MAX_DOTS = 5;

/** How many of a day's `count` dots fit whole on their one line in a cell `cellPx` wide, leaving room
 *  for "+N" when anything is left out (`othersHidden`: the day's bands with no lane). 0 for a cell
 *  not measured yet means `MAX_DOTS`. */
export function dotsThatFit({
  cellPx,
  rem,
  count,
  othersHidden,
}: {
  cellPx: number;
  rem: number;
  count: number;
  othersHidden: number;
}): number {
  const most = Math.min(count, MAX_DOTS);
  if (cellPx <= 0) return MAX_DOTS;
  // Less the cell's rule and its `px-1`.
  const room = Math.floor(cellPx - 1 - 0.5 * rem);
  const dot = 0.5 * rem;
  const gap = 0.125 * rem;
  for (let n = most; n > 0; n--) {
    const left = count - n + othersHidden;
    // "+N" is in the mono at 0.5625rem, whose characters are 0.6 of that wide.
    const label = left > 0 ? gap + `+${left}`.length * 0.6 * 0.5625 * rem : 0;
    if (n * dot + (n - 1) * gap + label <= room) return n;
  }
  return 0;
}

/** How many of a day's `count` chips to draw under `lanes` of bands: all of them when they fit and
 *  the day hides nothing else, so it needs no "+N more"; otherwise as many as fit above that line.
 *  `chipPad` is what a chip adds to its line (`py-px`). */
export function chipsThatFit({
  rowPx,
  rem,
  lanes,
  count,
  max = Infinity,
  othersHidden,
  chipPad = 2,
}: {
  rowPx: number;
  rem: number;
  lanes: number;
  count: number;
  /** A cap below what fits; left out, a day draws all it has room for. */
  max?: number;
  othersHidden: boolean;
  chipPad?: number;
}): number {
  const h = monthHeights(rem);
  const room = inside(rowPx, rem) - lanes * h.band;
  const chip = h.chipLine + chipPad;
  if (!othersHidden && count <= max && count * chip + (count - 1) * h.gap <= room) return count;
  const above = Math.floor((room - h.more) / (chip + h.gap));
  return Math.max(0, Math.min(count, max, above));
}
