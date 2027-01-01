// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The flat map that can be moved and zoomed: Mercator's, where a country has its own shape however far in one looks,
// and the sums of where it is looked at. The world is 1 wide, and goes on at its sides.

import type { Position } from "../places/world";

/** A spot on the flat map: to the right and down, where the world is 1 wide. */
export type Spot = readonly [number, number];

const RAD = Math.PI / 180;

/** As far north or south as it goes. */
const EDGE = 84;

export function flat([east, north]: Position): Spot {
  const held = Math.max(-EDGE, Math.min(EDGE, north));
  return [(east + 180) / 360, 0.5 - Math.asinh(Math.tan(held * RAD)) / (2 * Math.PI)];
}

/** What is shown: the spot in the middle, and how many pixels the whole world is wide. */
export interface View {
  x: number;
  y: number;
  scale: number;
}
export interface Size {
  width: number;
  height: number;
}

// The Antarctic and the last of the Arctic are left out as long as there is room without them.
const TOP = flat([0, 81])[1];
const BOTTOM = flat([0, -57])[1];

/** The closest: a pixel is about half a kilometre. */
const CLOSEST = 80_000;

/** The whole world, as wide as the window. */
export const worldView = ({ width, height }: Size): View =>
  held({ x: 0.5, y: (TOP + BOTTOM) / 2, scale: 0 }, { width, height });

/** The view within what there is to see. */
export function held({ x, y, scale }: View, { width, height }: Size): View {
  const zoomed = Math.min(CLOSEST, Math.max(scale, width, 1));
  const half = height / zoomed / 2;
  const middle = (TOP + BOTTOM) / 2;
  const kept = 2 * half >= BOTTOM - TOP ? middle : Math.min(BOTTOM - half, Math.max(TOP + half, y));
  return { x: x - Math.floor(x), y: kept, scale: zoomed };
}

/** Where a spot is in the window, on the world that is nearest to its middle. */
export function onScreen(view: View, { width, height }: Size, [x, y]: Spot): Spot {
  let across = x - view.x;
  across -= Math.round(across);
  return [width / 2 + across * view.scale, height / 2 + (y - view.y) * view.scale];
}

/** The spot under a point of the window. */
export function under(view: View, { width, height }: Size, [left, top]: Spot): Spot {
  const x = view.x + (left - width / 2) / view.scale;
  return [x - Math.floor(x), view.y + (top - height / 2) / view.scale];
}

export const moved = (view: View, size: Size, right: number, down: number): View =>
  held({ ...view, x: view.x - right / view.scale, y: view.y - down / view.scale }, size);

/** Closer by `times`, with what is under the point staying there. */
export function zoomed(view: View, size: Size, times: number, [left, top]: Spot): View {
  const scale = held({ ...view, scale: view.scale * times }, size).scale;
  const [dx, dy] = [left - size.width / 2, top - size.height / 2];
  return held(
    {
      x: view.x + dx / view.scale - dx / scale,
      y: view.y + dy / view.scale - dy / scale,
      scale,
    },
    size,
  );
}

/** Left, top, right and bottom of these spots. Right can be over 1, when the shorter way round goes over the edge of
 *  the map. Null for none. */
export function around(spots: readonly Spot[]): [number, number, number, number] | null {
  if (spots.length === 0) return null;
  const across = spots.map(([x]) => x).sort((a, b) => a - b);
  // The widest gap between two of them is what the view leaves out.
  let [left, widest] = [across[0], across[0] + 1 - across[across.length - 1]];
  for (let n = 1; n < across.length; n += 1) {
    const gap = across[n] - across[n - 1];
    if (gap > widest) [left, widest] = [across[n], gap];
  }
  // A map of most of the world is easier to read with its seam where every other map has it.
  if (widest < 0.5) [left, widest] = [across[0], across[0] + 1 - across[across.length - 1]];
  const down = spots.map(([, y]) => y);
  return [left, Math.min(...down), left + 1 - widest, Math.max(...down)];
}

/** All of these in the window, with room around them, and no closer than `most` times the world. */
export function fitted(spots: readonly Spot[], size: Size, room: number, most = 24): View {
  const box = around(spots);
  if (box === null) return worldView(size);
  const [left, top, right, bottom] = box;
  const [wide, high] = [Math.max(1, size.width - 2 * room), Math.max(1, size.height - 2 * room)];
  const scale = Math.min(
    wide / Math.max(right - left, 1e-6),
    high / Math.max(bottom - top, 1e-6),
    most * Math.max(size.width, 400),
  );
  return held({ x: (left + right) / 2, y: (top + bottom) / 2, scale }, size);
}
