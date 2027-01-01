// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the person was and flew, as the map draws it: a line for each way, the shortest one over the globe,
// and warmth where they were, the more the more often. Close up the warmth gives way to a dot for each spot.
// What is close together at a distance is warm as one, by the logarithm of all of it: added up as it comes, a
// home with thousands of photos and a holiday with fifty would be the same full red. It comes from another of their mods, by way of PM (`map.layers`).
//
// Names reach the drawing only as the text of a label, as all names do (style.ts).

import type { Feature, FeatureCollection, LineString, Point, Position } from "geojson";
import type { LayerSpecification } from "maplibre-gl";
import type { LayerPlace } from "../../../../src/kit/mapData";
import type { SharedLayer } from "../lib/pm";
import type { Palette } from "./colors";
import { BOLD, get } from "./parts";
import { onMap } from "./view";

export interface Shown {
  showRoutes: boolean;
  showSpots: boolean;
  /** Only this year, or all of them. */
  year: number | null;
}

export interface Travels {
  routes: FeatureCollection<LineString>;
  spots: FeatureCollection<Point>;
  /** The spots joined into as many as the map can tell apart at this distance. None from where the dots are. */
  warmth: FeatureCollection<Point>;
  /** The places at the ends of the lines and round the spots, for their names. */
  names: FeatureCollection<Point>;
}

/** The years there is anything of what is shown in, the newest first. */
export function yearsOf(
  travels: readonly SharedLayer[],
  { showRoutes, showSpots }: Pick<Shown, "showRoutes" | "showSpots">,
): number[] {
  const years = new Set<number>();
  for (const { routes, spots } of travels) {
    if (showRoutes) for (const { year } of routes) years.add(year);
    if (showSpots) for (const [, , , year] of spots) years.add(year);
  }
  return [...years].sort((a, b) => b - a);
}

const RAD = Math.PI / 180;
/** A corner at least this often, in degrees of the way: the line looks round at any distance. */
const STEP = 2;

/** The shortest way over the globe from one place to another. It runs on past the 180 degree line, as the
 *  areas do, and isn't cut there. */
export function greatCircle([lon1, lat1]: Position, [lon2, lat2]: Position): Position[] {
  const vector = (lon: number, lat: number) => [
    Math.cos(lat * RAD) * Math.cos(lon * RAD),
    Math.cos(lat * RAD) * Math.sin(lon * RAD),
    Math.sin(lat * RAD),
  ];
  const [a, b] = [vector(lon1, lat1), vector(lon2, lat2)];
  const apart = Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  const parts = Math.max(1, Math.ceil(apart / RAD / STEP));
  const way: Position[] = [[lon1, onMap(lat1)]];
  let before = lon1;
  for (let i = 1; i <= parts; i += 1) {
    const t = i / parts;
    let [lon, lat] = [lon2, lat2];
    // Between a place and the one right opposite any way is as short: then it is the straight line's.
    if (i < parts && Math.sin(apart) > 1e-6) {
      const [p, q] = [Math.sin((1 - t) * apart), Math.sin(t * apart)];
      const [x, y, z] = a.map((n, k) => (p * n + q * b[k]) / Math.sin(apart));
      lon = Math.atan2(y, x) / RAD;
      lat = Math.atan2(z, Math.hypot(x, y)) / RAD;
    } else if (i < parts) {
      lon = lon1 + (lon2 - lon1) * t;
      lat = lat1 + (lat2 - lat1) * t;
    }
    lon += 360 * Math.round((before - lon) / 360);
    way.push([lon, onMap(lat)]);
    before = lon;
  }
  return way;
}

/** How near two spots are joined, in pixels, and how wide the world is at step 0. */
const JOINED_PX = 12;
const WORLD_PX = 512;

/** From here on the dots come in, and at the second the warmth is gone. */
const DOTS_FROM = 8;
const WARM_TO = 10;

/** How warm something is, 0 to 1: ten times as many photos is one step warmer. */
const warmthOf = (count: number): number => Math.min(1, 0.2 + Math.log10(count) * 0.2);

interface Counted {
  at: Position;
  count: number;
}

/** The spots, joined by the squares of a net over the flat map, each at the middle of what is in it. */
function joined(spots: readonly Counted[], step: number): Counted[] {
  const across = (WORLD_PX * 2 ** step) / JOINED_PX;
  const net = new Map<string, Counted>();
  for (const { at, count } of spots) {
    const [lon, lat] = [at[0], onMap(at[1])];
    const y = Math.asinh(Math.tan(lat * RAD)) / (2 * Math.PI);
    const key = `${Math.floor((lon / 360) * across)} ${Math.floor(y * across)}`;
    const have = net.get(key);
    if (!have) {
      net.set(key, { at: [lon, lat], count });
      continue;
    }
    const all = have.count + count;
    const mean = (a: number, b: number) => (a * have.count + b * count) / all;
    have.at = [mean(have.at[0], lon), mean(have.at[1], lat)];
    have.count = all;
  }
  return [...net.values()];
}

interface Named extends Counted {
  name: string;
}

const NEAR_DEGREES = 0.7;
/** From this close an airport is well apart from its town, and has a name of its own. */
const APART_FROM = 8;

/** The ends of the lines, without the name of one that is as good as in a town that is named already: "Lisbon
 *  (LIS)" beside "Lisbon". From close by that is only the town itself. */
function withoutTwins(
  towns: ReadonlyMap<string, Named>,
  ends: ReadonlyMap<string, Named>,
  step: number,
): Named[] {
  if (step >= APART_FROM) {
    return [...ends].map(([key, end]) => (towns.has(key) ? { ...end, name: "" } : end));
  }
  const cell = (n: number) => Math.floor(n / NEAR_DEGREES);
  const has = new Set([...towns.values()].map(({ at }) => `${cell(at[0])} ${cell(at[1])}`));
  const isNear = ([lon, lat]: Position) =>
    [-1, 0, 1].some((x) => [-1, 0, 1].some((y) => has.has(`${cell(lon) + x} ${cell(lat) + y}`)));
  return [...ends.values()].map((end) => (isNear(end.at) ? { ...end, name: "" } : end));
}

const collection = <G extends LineString | Point>(
  features: Feature<G>[],
): FeatureCollection<G> => ({
  type: "FeatureCollection",
  features,
});
const point = (at: Position, properties: Record<string, string | number>): Feature<Point> => ({
  type: "Feature",
  properties,
  geometry: { type: "Point", coordinates: [at[0], onMap(at[1])] },
});

/** What is to be drawn on a map `step` whole steps in, each way and each spot once. */
export function drawTravels(
  travels: readonly SharedLayer[],
  { showRoutes, showSpots, year }: Shown,
  step = 0,
): Travels {
  const isIn = (one: number) => year === null || one === year;
  const ways = new Map<string, { from: Position; to: Position; count: number }>();
  const spots = new Map<string, Counted>();
  const towns = new Map<string, Named>();
  const ends = new Map<string, Named>();
  const add = (to: Map<string, Named>, { name, at }: LayerPlace, count: number) => {
    const key = `${at.join(",")} ${name}`;
    const have = to.get(key);
    if (have) have.count += count;
    else to.set(key, { name, at: [...at], count });
  };
  for (const { places, routes, spots: seen } of travels) {
    for (const { from, to, year, count } of showRoutes ? routes : []) {
      if (!isIn(year)) continue;
      add(ends, places[from], count);
      add(ends, places[to], count);
      const [a, b] = [places[from], places[to]].map(({ at }) => [...at]);
      // There and back is one line.
      const key = [a.join(","), b.join(",")].sort().join(" ");
      const have = ways.get(key);
      if (have) have.count += count;
      else ways.set(key, { from: a, to: b, count });
    }
    for (const [lon, lat, place, year, count] of showSpots ? seen : []) {
      if (!isIn(year)) continue;
      add(towns, places[place], count);
      const key = `${lon},${lat}`;
      const have = spots.get(key);
      if (have) have.count += count;
      else spots.set(key, { at: [lon, lat], count });
    }
  }
  return {
    routes: collection(
      [...ways.values()].map(({ from, to, count }) => ({
        type: "Feature",
        properties: { count },
        geometry: { type: "LineString", coordinates: greatCircle(from, to) },
      })),
    ),
    spots: collection(
      [...spots.values()].map(({ at, count }) => point(at, { warmth: warmthOf(count) })),
    ),
    warmth: collection(
      (step < WARM_TO ? joined([...spots.values()], step) : []).map(({ at, count }) =>
        point(at, { warmth: warmthOf(count) }),
      ),
    ),
    names: collection([
      ...[...towns.values()].map(({ name, at, count }) => point(at, { name, count, end: 0 })),
      ...withoutTwins(towns, ends, step).map(({ name, at, count }) =>
        point(at, { name, count, end: 1 }),
      ),
    ]),
  };
}

/** The warmth, the dots and the lines, under the map's own names. */
export function travelLayers(c: Palette): LayerSpecification[] {
  const [low, middle, high] = c.heat;
  return [
    {
      id: "travel-heat",
      type: "heatmap",
      source: "travel-warmth",
      maxzoom: WARM_TO,
      paint: {
        "heatmap-weight": get("warmth"),
        "heatmap-intensity": 1.5,
        "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 0, 14, 4, 22, WARM_TO, 32],
        "heatmap-color": [
          "interpolate",
          ["linear"],
          ["heatmap-density"],
          0,
          // The same colour, seen through: from a black one the edge would be a dark ring.
          low.replace("rgb(", "rgba(").replace(")", ", 0)"),
          0.08,
          low,
          0.35,
          middle,
          0.9,
          high,
        ],
        "heatmap-opacity": ["interpolate", ["linear"], ["zoom"], DOTS_FROM, 0.8, WARM_TO, 0],
      },
    },
    {
      id: "travel-dots",
      type: "circle",
      source: "travel-spots",
      minzoom: DOTS_FROM,
      paint: {
        "circle-radius": ["+", 3, ["*", 6, get("warmth")]],
        "circle-color": high,
        "circle-stroke-color": c.pinEdge,
        "circle-stroke-width": 1.5,
        "circle-opacity": ["interpolate", ["linear"], ["zoom"], DOTS_FROM, 0, WARM_TO, 0.85],
        "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], DOTS_FROM, 0, WARM_TO, 1],
      },
    },
    {
      id: "travel-routes",
      type: "line",
      source: "travel-routes",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": c.route,
        "line-width": ["interpolate", ["linear"], get("count"), 1, 1.5, 12, 4.5],
        "line-opacity": 0.85,
      },
    },
    {
      id: "travel-ends",
      type: "circle",
      source: "travel-names",
      filter: ["==", get("end"), 1],
      paint: {
        "circle-radius": 3,
        "circle-color": c.route,
        "circle-stroke-color": c.pinEdge,
        "circle-stroke-width": 1,
      },
    },
  ];
}

/** Their names, over the map's own: of two names in one spot this one is drawn. */
export const travelNames = (c: Palette, textScale: number): LayerSpecification => ({
  id: "travel-names",
  type: "symbol",
  source: "travel-names",
  layout: {
    "text-field": get("name"),
    "text-font": BOLD,
    "text-size": 11.5 * textScale,
    "text-max-width": 9,
    "text-padding": 6,
    "text-variable-anchor": ["top", "bottom", "left", "right"],
    "text-radial-offset": 0.5,
    // The place they were at most often first.
    "symbol-sort-key": ["-", 0, get("count")],
  },
  paint: {
    "text-color": c.label,
    "text-halo-color": c.land,
    "text-halo-width": 1.4,
  },
});
