// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the map in Travel shows of a year, or of all of them: where the person was, how often, and the ways they flew.

import type { Seen } from "../exports/seen";
import { spotAt } from "../exports/suggest";
import { airport, airportsNamed, fold, townsOfAirports } from "../places/airports";
import { townSpot } from "../places/towns";
import type { Position } from "../places/world";
import { isIn } from "./been";
import { earlier } from "./days";
import { dayOf, inOrder, visits } from "./trip";
import type { Day, Place, Trip, Wish } from "./types";

/** The airports of a town by its own name, and then by the other names it goes by. */
const airportsFor = (words: string) => [
  ...airportsNamed(words).filter(({ town }) => fold(town) === words),
  ...townsOfAirports(words),
];

/** Where a town is: by the list of towns, or else by its airport. Null for a place Travel doesn't know. */
export const placeSpot = (place: Place): Position | null =>
  townSpot(place) ??
  airportsFor(fold(place.town)).find((one) => one.country === place.country)?.at ??
  null;

export interface Town extends Place {
  at: Position;
  /** Days of a trip or of the person's photos that were there. */
  times: number;
}
export interface Way {
  from: Position;
  to: Position;
  times: number;
}
/** Where somebody was, for the hotspots: as exactly as they chose to keep it. */
export interface Hot {
  at: Position;
  times: number;
}
export interface Mapped {
  /** The ones with the most first. */
  towns: readonly Town[];
  ways: readonly Way[];
  hot: readonly Hot[];
}

const keyOf = ({ country, town }: Place): string => `${country}:${town}`;

export function mapped(
  trips: readonly Trip[],
  seen: Seen,
  year: number | null,
  today: Day,
): Mapped {
  const first = year === null ? "" : `${year}-01-01`;
  const last = earlier(year === null ? "9999-12-31" : `${year}-12-31`, today);
  const towns = new Map<string, Town>();
  const visited = (place: Place, at: Position, times: number) => {
    const have = towns.get(keyOf(place));
    if (have) have.times += times;
    else towns.set(keyOf(place), { town: place.town, country: place.country, at, times });
  };
  const hot = new Map<string, Hot>();
  const warm = (at: Position, times: number) => {
    const key = at.join(",");
    const have = hot.get(key);
    if (have) have.times += times;
    else hot.set(key, { at, times });
  };
  /** The towns that the photos know: a trip adds no second spot to those. */
  const known = new Set<string>();
  for (const [day, spots] of seen) {
    if (day < first || day > last) continue;
    for (const spot of spots) {
      const at = spotAt(spot);
      if (at === null || spot.count < 1) continue;
      known.add(keyOf(spot));
      warm(at, spot.count);
      visited(spot, townSpot(spot) ?? at, 1);
    }
  }
  const ways = new Map<string, Way>();
  for (const trip of trips) {
    if (!isIn(trip, year, today)) continue;
    for (const visit of visits(trip)) {
      if (visit.day > last || visit.until < first) continue;
      const at = placeSpot(visit);
      if (at === null) continue;
      visited(visit, at, 1);
      if (!known.has(keyOf(visit))) warm(at, 1);
    }
    for (const journey of trip.journeys) {
      const day = dayOf(trip, journey);
      if (journey.by !== "flight" || day < first || day > last) continue;
      const [from, to] = [airport(journey.from.airport), airport(journey.to.airport)];
      if (from === null || to === null || from === to) continue;
      const key = [from.code, to.code].sort().join("-");
      const have = ways.get(key);
      if (have) have.times += 1;
      else ways.set(key, { from: from.at, to: to.at, times: 1 });
    }
  }
  const most = (a: { times: number }, b: { times: number }) => b.times - a.times;
  return {
    towns: [...towns.values()].sort(most),
    ways: [...ways.values()],
    hot: [...hot.values()].sort(most),
  };
}

/** One trip on a map of its own, whether it has begun or not: its places in order, and each way between two. */
export function route(trip: Trip): { towns: Town[]; ways: Way[]; countries: string[] } {
  const towns: Town[] = [];
  const countries = new Set<string>();
  for (const visit of visits(trip)) {
    countries.add(visit.country);
    const at = placeSpot(visit);
    if (at === null || towns.some((one) => keyOf(one) === keyOf(visit))) continue;
    towns.push({ town: visit.town, country: visit.country, at, times: 1 });
  }
  const ways = inOrder(trip.journeys).flatMap(({ from, to }): Way[] => {
    const ends = [from, to].map((end) => airport(end.airport)?.at ?? placeSpot(end));
    return ends[0] && ends[1] ? [{ from: ends[0], to: ends[1], times: 1 }] : [];
  });
  return { towns, ways, countries: [...countries] };
}

/** The trips that went to a country, or to one town of it, the newest first. */
export const tripsTo = (
  trips: readonly Trip[],
  { country, town }: { country: string; town: string | null },
): Trip[] =>
  trips
    .filter((trip) =>
      visits(trip).some((v) => v.country === country && (town === null || v.town === town)),
    )
    .sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : 0));

/** The wishes, each with where it is and whether the person has been there. */
export const wishesOn = (
  wishes: readonly Wish[],
  been: { countries: readonly string[]; towns: readonly Place[] },
  home: string | null,
): { wish: Wish; done: boolean }[] =>
  wishes.map((wish) => ({
    wish,
    done:
      wish.town === ""
        ? wish.country === home || been.countries.includes(wish.country)
        : been.towns.some((t) => t.country === wish.country && fold(t.town) === fold(wish.town)),
  }));
