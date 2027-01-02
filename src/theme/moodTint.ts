// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The wash behind a day of the calendar for how it felt: one hue, the one the Health mod draws moods in, and
// stronger the better the day was. So the lowest day is the palest, never a red one, and it reads by its
// strength alone, without telling two colours apart. Words on it are --ink or --ink2 (moodTint.test.ts).

import { lchHex } from "./oklab";

export const MOOD_HUE = lchHex([0.62, 0.17, 340]);
const PALEST = 9;
const STRONGEST = 32;

/** How strong the wash is, in per cent, for a day's average from 1 to 5. */
export function moodStrength(average: number): number {
  const at = Math.min(1, Math.max(0, (average - 1) / 4));
  return Math.round(PALEST + at * (STRONGEST - PALEST));
}

export const moodTint = (average: number): string =>
  `color-mix(in oklab, ${MOOD_HUE} ${moodStrength(average)}%, transparent)`;
