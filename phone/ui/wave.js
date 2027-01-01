// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The bars that move while somebody speaks. They are painted once per picture of the screen on one canvas,
// however often Android says how loud it is, and nothing on the page has to be laid out for them.

import { S } from "./store.js";

const SHAPE = [14, 26, 44, 30, 58, 72, 40, 64, 86, 52, 34, 70, 48, 26, 60, 38, 20, 30, 14];
const [WIDE, GAP, HIGH] = [7, 6, 108];
export const WAVE = { w: SHAPE.length * (WIDE + GAP) - GAP, h: HIGH };

let loud = 0;
/** How loud it is now, from 0 to 1. */
export const heardLevel = (x) => {
  loud = Math.max(0, Math.min(1, x));
};

/** Paint into `canvas` for as long as it is on the page. */
export function wave(canvas, ink, round) {
  const c = canvas.getContext("2d");
  const fine = devicePixelRatio || 1;
  canvas.width = WAVE.w * fine;
  canvas.height = WAVE.h * fine;
  c.scale(fine, fine);
  c.fillStyle = ink;
  const calm = S.on.saver || matchMedia("(prefers-reduced-motion: reduce)").matches;
  // What was heard lately, one place for each step outwards from the middle.
  const past = Array(10).fill(0);
  let [soft, step, last] = [0, 0, 0];
  loud = 0;
  const paint = (now) => {
    if (!canvas.isConnected) return;
    requestAnimationFrame(paint);
    const by = Math.min(50, now - last || 16);
    last = now;
    // Up at once, down slowly, as a voice is seen on any meter.
    soft += (loud - soft) * (1 - Math.exp(-by / (loud > soft ? 45 : 160)));
    step += by;
    if (step > 55) {
      step %= 55;
      past.unshift(soft);
      past.pop();
    }
    past[0] = soft;
    c.clearRect(0, 0, WAVE.w, WAVE.h);
    c.beginPath();
    SHAPE.forEach((high, i) => {
      const k = Math.abs(9 - i);
      // Between two steps it slides on, so that nothing jumps.
      const was = past[Math.min(9, k + 1)];
      const level = k ? was + (past[k] - was) * (step / 55) : past[0];
      const breath = calm ? 0 : 0.03 * Math.sin(now / 420 + i * 0.7);
      const h = Math.max(WIDE, high * (0.24 + breath + level));
      c.roundRect(i * (WIDE + GAP), (WAVE.h - h) / 2, WIDE, h, round ? WIDE / 2 : 0);
    });
    c.fill();
  };
  requestAnimationFrame(paint);
}
