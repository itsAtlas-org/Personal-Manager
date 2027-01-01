// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Travel leaves for World Map: the ways that were flown, and where the person was, as exactly as they
// chose to keep it. World Map draws it when they turn that on there. Only what has begun is in it, as in
// "Where you've been".

import type { Seen } from "../exports/seen";
import { spotAt } from "../exports/nights";
import { airport } from "../places/airports";
import { townSpot } from "../places/towns";
import type { Position } from "../places/world";
import { dayOf, visits } from "./trip";
import { placeSpot } from "./mapped";
import type { Day, LineEnds, Trip } from "./types";
import { LAYER_LIMITS, type MapLayer } from "../../../../src/kit/mapData";

/** The most of it in one call: PM takes 1 MiB, with what the call is wrapped in. */
const BYTES_MOST = 900_000;
/** The most one spot can count for. */
const COUNT_MOST = 1_000_000;

interface Counted {
  place: string;
  name: string;
  /** Where the place is, for its name. */
  middle: Position;
  at: Position;
  year: number;
  count: number;
}

const yearOf = (day: Day): number => Number(day.slice(0, 4));

/** The layer, without the spots that say the least when there are too many. */
export function mapLayer(
  trips: readonly Trip[],
  seen: Seen,
  today: Day,
  lines: LineEnds = "airports",
  most = BYTES_MOST,
): MapLayer {
  const spots = new Map<string, Counted>();
  const count = (spot: Omit<Counted, "count">, times: number) => {
    const key = `${spot.year} ${spot.place} ${spot.at.join(",")}`;
    const have = spots.get(key);
    if (have) have.count = Math.min(COUNT_MOST, have.count + times);
    else spots.set(key, { ...spot, count: Math.min(COUNT_MOST, times) });
  };
  /** The towns of each year that a photo or Timeline knows. */
  const known = new Set<string>();
  for (const [day, list] of seen) {
    if (day > today) continue;
    const year = yearOf(day);
    for (const spot of list) {
      const at = spotAt(spot);
      if (at === null || spot.count < 1) continue;
      const place = `${spot.country}:${spot.town}`;
      known.add(`${year} ${place}`);
      count({ place, name: spot.town, middle: townSpot(spot) ?? at, at, year }, spot.count);
    }
  }

  const ways = new Map<string, { from: string; to: string; year: number; count: number }>();
  for (const trip of trips) {
    // World Map goes by the year.
    if (trip.from === "") continue;
    for (const { town, country, day } of visits(trip)) {
      const [year, place] = [yearOf(day), `${country}:${town}`];
      const at = townSpot({ town, country });
      if (day > today || at === null || known.has(`${year} ${place}`)) continue;
      count({ place, name: town, middle: at, at, year }, 1);
    }
    for (const journey of trip.journeys) {
      const { by, from, to } = journey;
      const day = dayOf(trip, journey);
      if (by !== "flight" || day > today) continue;
      const ends = [airport(from.airport), airport(to.airport)].map((a) => a?.code);
      const [a, b] = ends.sort();
      if (a === undefined || b === undefined || a === b) continue;
      const key = `${day.slice(0, 4)} ${a} ${b}`;
      const have = ways.get(key);
      if (have) have.count += 1;
      else ways.set(key, { from: a, to: b, year: yearOf(day), count: 1 });
    }
  }

  const places: MapLayer["places"][number][] = [];
  const numbers = new Map<string, number>();
  /** The number of a place, or null when the layer has no room for one more. */
  const numberOf = (key: string, name: string, at: Position): number | null => {
    const have = numbers.get(key);
    if (have !== undefined) return have;
    if (places.length === LAYER_LIMITS.places) return null;
    numbers.set(key, places.length);
    places.push({ name, at });
    return places.length - 1;
  };
  const routes = [...ways.values()]
    .sort((a, b) => b.year - a.year || b.count - a.count)
    .slice(0, LAYER_LIMITS.routes)
    .flatMap(({ from, to, year, count }) => {
      const [a, b] = [from, to].map((code) => {
        const known = airport(code);
        if (known === null) return null;
        const at = lines === "towns" ? placeSpot(known) : null;
        // The town's own place, where its spots are too.
        if (at !== null) return numberOf(`${known.country}:${known.town}`, known.town, at);
        return numberOf(code, `${known.town} (${code})`, known.at);
      });
      return a === null || b === null ? [] : [{ from: a, to: b, year, count }];
    });
  let kept = [...spots.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, LAYER_LIMITS.spots)
    .flatMap(({ place, name, middle, at, year, count }): MapLayer["spots"][number][] => {
      const n = numberOf(place, name, middle);
      return n === null ? [] : [[at[0], at[1], n, year, count]];
    });
  const bytes = () =>
    new TextEncoder().encode(JSON.stringify({ places, routes, spots: kept })).length;
  while (kept.length > 0 && bytes() > most) kept = kept.slice(0, Math.floor(kept.length * 0.8));
  return { places, routes, spots: kept };
}
