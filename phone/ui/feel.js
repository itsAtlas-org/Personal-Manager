// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Counts the pictures the page draws while a finger moves something, and how many came late. A number to
// put beside what the hand feels, not instead of it: a list that Android scrolls on its own can be smooth
// while the page behind it is late.

import { keep, kept } from "./kit.js";

const seen = kept("feel", {});
let where = null;
let until = 0;
let before = 0;
let gaps = [];

function frame(now) {
  if (before) gaps.push(now - before);
  before = now;
  if (now < until) requestAnimationFrame(frame);
  else finish();
}

function finish() {
  before = 0;
  if (gaps.length > 20) {
    const sorted = [...gaps].sort((a, b) => a - b);
    // The screen's own pace, from the quick half of the gaps.
    const pace = sorted[Math.floor(sorted.length / 4)];
    const at = (seen[where] ??= { frames: 0, late: 0, longest: 0, hz: 0 });
    at.frames += gaps.length;
    at.late += gaps.filter((g) => g > pace * 1.5).length;
    at.longest = Math.max(at.longest, Math.round(sorted.at(-1)));
    at.hz = Math.round(1000 / pace);
    keep("feel", seen);
  }
  gaps = [];
  where = null;
}

/** Something is moving in `place`. Call it at every move or scroll. */
export function moving(place) {
  const now = performance.now();
  until = now + 150;
  if (where === place) return;
  if (where) finish();
  where = place;
  requestAnimationFrame(frame);
}

export const feel = () => seen;
export function forgetFeel() {
  for (const k of Object.keys(seen)) delete seen[k];
  keep("feel", seen);
}
