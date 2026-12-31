// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the map sits in its pane, and how a wheel, a key, a button or a drag moves it. Pure.

import type { Places, Point } from "./layout";

/** The map's point (0, 0) is drawn at `x`, `y`, and everything `k` times as large. */
export interface View {
  k: number;
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

const MIN_K = 0.05;
const MAX_K = 4;
/** A few people in a large pane aren't blown up to fill it. */
const MAX_FIT = 1.4;
/** For the names, which stand beyond the outermost dots. */
const MARGIN = 56;

/** The whole of `places` in the pane, in the middle of it. */
export function fit(places: Places, { width, height }: Size): View {
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { x, y } of places.values()) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (left > right) return { k: 1, x: width / 2, y: height / 2 };
  const room = (pane: number) => Math.max(pane - 2 * MARGIN, pane / 2);
  const k = Math.max(
    MIN_K,
    Math.min(
      MAX_FIT,
      room(width) / Math.max(1, right - left),
      room(height) / Math.max(1, bottom - top),
    ),
  );
  return { k, x: width / 2 - ((left + right) / 2) * k, y: height / 2 - ((top + bottom) / 2) * k };
}

/** Closer or further away, with what is at (`px`, `py`) staying there. */
export function zoomAt(view: View, factor: number, px: number, py: number): View {
  const k = Math.min(MAX_K, Math.max(MIN_K, view.k * factor));
  return { k, x: px - ((px - view.x) / view.k) * k, y: py - ((py - view.y) / view.k) * k };
}

export const moveBy = (view: View, dx: number, dy: number): View => ({
  ...view,
  x: view.x + dx,
  y: view.y + dy,
});

/** The same zoom, with `at` in the middle, unless it is well inside the pane already. */
export function bringIn(view: View, at: Point, { width, height }: Size): View {
  const [x, y] = [at.x * view.k + view.x, at.y * view.k + view.y];
  const inside = (v: number, most: number) => v >= MARGIN && v <= most - MARGIN;
  if (inside(x, width) && inside(y, height)) return view;
  return { ...view, x: width / 2 - at.x * view.k, y: height / 2 - at.y * view.k };
}

/** A wheel turn as a factor: a turn back undoes a turn. */
export const wheelFactor = (deltaY: number): number => Math.exp(-deltaY * 0.0015);

/** The zoom in steps of about a fifth, so that sizes and names are worked out again only now and then. */
export const steppedZoom = (k: number): number => 2 ** (Math.round(Math.log2(k) * 4) / 4);

/** A dot's radius on the map at that zoom: closer, dots grow more slowly than the map does, and far away they
 *  stay large enough to be seen. */
export const drawnRadius = (r: number, k: number): number =>
  k > 1 ? r / Math.sqrt(k) : Math.max(r, 3.5 / k);
