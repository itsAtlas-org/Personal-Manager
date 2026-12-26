// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the map is: the last view as it is stored, the part of the world in it, and which squares of map
// data cover that part.

import { DEEPEST_ZOOM, type Bounds, type TileId } from "../lib/pm";

/** Where the middle of the map is, how close, and how far it is turned (degrees, 0 is north up). */
export interface View {
  lng: number;
  lat: number;
  zoom: number;
  bearing: number;
}

/** The first view: the whole world. */
export const FIRST_VIEW: View = { lng: 10, lat: 25, zoom: 1, bearing: 0 };

/** The closest the map goes. Past `DEEPEST_ZOOM` the same data is drawn larger. */
export const CLOSEST_ZOOM = 18;

/** As far north and south as a flat map of this kind reaches. */
const EDGE = 85.051129;

const round = (n: number, digits: number): number => {
  const by = 10 ** digits;
  // `+ 0` so that a rounded -0 is stored as 0.
  return Math.round(n * by) / by + 0;
};

/** Degrees east, brought back to -180 up to 180. */
const wrap = (lng: number): number => ((((lng + 180) % 360) + 360) % 360) - 180;

/** The view as it is stored: about a metre, a hundredth of a zoom step, a tenth of a degree. */
export const roundView = ({ lng, lat, zoom, bearing }: View): View => ({
  lng: round(wrap(lng), 5),
  lat: round(lat, 5),
  zoom: round(zoom, 2),
  bearing: round(bearing, 1),
});

/** A stored view, or null when it isn't one. */
export function readView(raw: unknown): View | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { lng, lat, zoom, bearing } = raw as Record<string, unknown>;
  const within = (v: unknown, max: number, min = -max): v is number =>
    typeof v === "number" && v >= min && v <= max;
  if (!within(lng, 180) || !within(lat, 90) || !within(bearing, 180)) return null;
  if (!within(zoom, CLOSEST_ZOOM, 0)) return null;
  return { lng, lat, zoom, bearing };
}

/** The part of the world in view as PM takes it: inside the world's edges, with a west side that is east
 *  of its east side where it lies across the line where 180 degrees east meets 180 west. */
export function clipBounds([w, s, e, n]: Bounds): Bounds {
  const south = round(Math.max(s, -EDGE), 5);
  const north = round(Math.min(n, EDGE), 5);
  const west = round(wrap(w), 5);
  const east = round(wrap(e), 5);
  // Once round or more, or so close to it that both sides are the same line.
  if (e - w >= 360 || west === east) return [-180, south, 180, north];
  // That line is the world's own edge for an area that only reaches it, from either side.
  return [west === 180 ? -180 : west, south, east === -180 ? 180 : east, north];
}

/** The squares of map data that cover `bounds` at `zoom`, each once. */
export function squaresIn([w, s, e, n]: Bounds, zoom: number): TileId[] {
  const z = Math.min(Math.max(Math.floor(zoom), 0), DEEPEST_ZOOM);
  const count = 2 ** z;
  const column = (lng: number) => ((lng + 180) / 360) * count;
  const row = (lat: number) => {
    const rad = (Math.min(EDGE, Math.max(-EDGE, lat)) * Math.PI) / 180;
    return ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * count;
  };
  const last = count - 1;
  const top = Math.min(last, Math.max(0, Math.floor(row(n))));
  const bottom = Math.min(last, Math.max(0, Math.ceil(row(s)) - 1));
  const left = Math.floor(column(w));
  const right = Math.min(left + last, Math.ceil(column(e)) - 1);
  const squares: TileId[] = [];
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= Math.max(left, right); x += 1) {
      squares.push({ z, x: ((x % count) + count) % count, y });
    }
  }
  return squares;
}
