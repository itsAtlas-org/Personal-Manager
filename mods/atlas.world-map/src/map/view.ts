// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the map is: the last view as it is stored, the part of the world in it, and which squares of map
// data cover that part.

import type { PlacePosition } from "../../../../src/kit/mapData";
import { DEEPEST_ZOOM, TOWN_ZOOM, type Bounds, type MapStatus, type TileId } from "../lib/pm";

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

/** How far north or south a place stands on the map: just inside its edge, for one that is past it. */
export const onMap = (lat: number): number => Math.min(85, Math.max(-85, lat));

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

/** How much of a view is kept once people were shown: which town the map was at, and never whose door. A tenth
 *  of a degree is about 11 km. */
export const townView = ({ lng, lat, zoom }: View): View => ({
  lng: round(wrap(lng), 1),
  lat: round(lat, 1),
  zoom: Math.min(round(zoom, 0), TOWN_ZOOM),
  bearing: 0,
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

/** Whether a place is inside `bounds`. An area across the 180 degree line has its west side east of its east
 *  side. */
export const isInside = ([w, s, e, n]: Bounds, lng: number, lat: number): boolean =>
  (w <= e ? lng >= w && lng <= e : lng >= w || lng <= e) && lat >= s && lat <= n;

/** Close enough to see a place in its country, while the map is only an outline. */
const OUTLINE_ZOOM = 4;
/** How close the map goes to a place that is pinned so exactly, where it may. */
const WISHED_ZOOM = { building: 16, street: 15, postcode: 13, town: 11 };

/** How close the map goes to a place by itself. Never closer than a town, so that nobody can tell from what is
 *  fetched whose door it went to; unless an area that is all on this computer covers the place, because then
 *  nothing is fetched. */
export function zoomToward(
  { lon, lat, precision }: PlacePosition,
  status: MapStatus | null,
  hasPieces: boolean | null,
): number {
  const hasSource = status?.streaming || status?.areas.some(({ state }) => state !== "missing");
  // Without either there may still be what PM kept while it streamed.
  if (!status || (!hasSource && !hasPieces)) return OUTLINE_ZOOM;
  const here = status.areas
    .filter(({ state, bounds }) => state === "ready" && isInside(bounds, lon, lat))
    // Closer than the deepest data, the same data is drawn larger.
    .map(({ maxZoom }) => (maxZoom < DEEPEST_ZOOM ? maxZoom : CLOSEST_ZOOM));
  return Math.min(WISHED_ZOOM[precision], Math.max(TOWN_ZOOM, ...here));
}

/** The same for a place the person saved: down to its street, or its part of the town when it is only about there.
 *  It says nothing of where anybody lives, so there only PM itself holds the map back. */
export const zoomToSaved = (
  { lon, lat, isExact }: { lon: number; lat: number; isExact: boolean },
  status: MapStatus | null,
  hasPieces: boolean | null,
): number => {
  const precision = isExact ? "street" : "postcode";
  return status?.streaming && status.streamMaxZoom > TOWN_ZOOM
    ? WISHED_ZOOM[precision]
    : zoomToward({ lon, lat, precision }, status, hasPieces);
};

/** Which columns and rows of squares, `count` each way, a part of the world lies in: the first and the last. The
 *  columns go on past the world's own edge on both sides. */
function spanOf([w, s, e, n]: Bounds, count: number) {
  const column = (lng: number) => ((lng + 180) / 360) * count;
  const row = (lat: number) => {
    const rad = (Math.min(EDGE, Math.max(-EDGE, lat)) * Math.PI) / 180;
    return ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * count;
  };
  const last = count - 1;
  const left = Math.floor(column(w));
  return {
    left,
    right: Math.max(left, Math.ceil(column(e)) - 1),
    top: Math.min(last, Math.max(0, Math.floor(row(n)))),
    bottom: Math.min(last, Math.max(0, Math.ceil(row(s)) - 1)),
  };
}

/** The part of the world in view, made as large as a town where it is smaller: the whole of each square that PM
 *  would stream of it while people are shown. So it says which town is meant, and not which house. Rounded to
 *  the inside: PM takes every square that is touched, and the ones next to these aren't meant. */
export function townBounds(bounds: Bounds): Bounds {
  const count = 2 ** TOWN_ZOOM;
  const { left, right, top, bottom } = spanOf(bounds, count);
  const lngAt = (column: number) => (column / count) * 360 - 180;
  const latAt = (row: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / count))) * 180) / Math.PI;
  const up = (n: number) => Math.ceil(n * 1e5) / 1e5;
  const down = (n: number) => Math.floor(n * 1e5) / 1e5;
  return [up(lngAt(left)), up(latAt(bottom + 1)), down(lngAt(right + 1)), down(latAt(top))];
}

/** The squares of map data that cover `bounds` at `zoom`, each once. */
export function squaresIn(bounds: Bounds, zoom: number): TileId[] {
  const z = Math.min(Math.max(Math.floor(zoom), 0), DEEPEST_ZOOM);
  const count = 2 ** z;
  const { left, right, top, bottom } = spanOf(bounds, count);
  const squares: TileId[] = [];
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= Math.min(right, left + count - 1); x += 1) {
      squares.push({ z, x: ((x % count) + count) % count, y });
    }
  }
  return squares;
}
