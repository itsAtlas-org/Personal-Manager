// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where somebody has been, counted: for one year, or for all of them. Only what has begun counts, so a trip
// that is booked isn't a country they have seen.

import { airlineOf } from "../places/airlines";
import { airport, endOf } from "../places/airports";
import { distance, type Position } from "../places/world";
import { addDays, earlier, later } from "./days";
import { homesOn, livedIn, type Home } from "../exports/homes";
import { isAway } from "../exports/suggest";
import type { Seen } from "../exports/seen";
import { dayOf, hasBegun, isExact, visits } from "./trip";
import type { Day, End, Place, Trip } from "./types";

export interface Flight {
  from: Position;
  to: Position;
}

/** Something flights share, and how many of them do. */
export interface Counted<T> {
  what: T;
  flights: number;
}

export interface Been {
  /** Without the person's own. The one they saw first is first. */
  countries: readonly string[];
  towns: readonly Place[];
  nights: number;
  flights: number;
  /** Kilometres, of the flights between airports the mod knows. */
  flown: number;
  /** In the air on those flights, as an estimate. */
  hours: number;
  /** The airports flown from or to, the one with the most flights first. */
  airports: readonly Counted<End>[];
  /** The airlines by the flights' numbers, the one with the most flights first. */
  airlines: readonly Counted<string>[];
  /** The flights without an airline in their number. */
  unnamed: number;
  /** Each way that was flown, once. */
  ways: readonly Flight[];
}

// Climbing, landing and the way round take about half an hour more than the distance at cruising speed does.
const EXTRA_HOURS = 0.5;
const KM_AN_HOUR = 850;

/** The one with the most first, and the one that was met first before another with as many. */
const most = <T>(counts: ReadonlyMap<unknown, Counted<T>>): Counted<T>[] =>
  [...counts.values()].sort((a, b) => b.flights - a.flights);

function count<T>(counts: Map<string, Counted<T>>, key: string, what: T) {
  const have = counts.get(key);
  if (have) have.flights += 1;
  else counts.set(key, { what, flights: 1 });
}

/** The years with a trip in them that has begun, or with days that were brought in, the newest first. */
export function years(trips: readonly Trip[], seen: Seen, today: Day): number[] {
  const found = new Set<number>();
  for (const day of seen.keys()) if (day <= today) found.add(Number(day.slice(0, 4)));
  for (const { from, to } of trips) {
    if (from === "" || from > today) continue;
    const last = Number(earlier(to, today).slice(0, 4));
    for (let year = Number(from.slice(0, 4)); year <= last; year += 1) found.add(year);
  }
  return [...found].sort((a, b) => b - a);
}

/** Whether any of a trip that has begun is in the year. One without any days is in none, only in all of them. */
export const isIn = (trip: Trip, year: number | null, today: Day): boolean =>
  hasBegun(trip, today) &&
  (year === null ||
    (trip.from !== "" && trip.from <= `${year}-12-31` && trip.to >= `${year}-01-01`));

export function been(
  trips: readonly Trip[],
  seen: Seen,
  year: number | null,
  home: string | null,
  today: Day,
  /** Where they said they lived, or null while they haven't. */
  homes: readonly Home[] | null = null,
): Been {
  const first = year === null ? "" : `${year}-01-01`;
  const last = earlier(year === null ? "9999-12-31" : `${year}-12-31`, today);
  const within = (day: Day | ""): boolean => first <= day && day <= last;

  /** Each with the first day there. One that nobody knows the day of comes after the others. */
  const countries = new Map<string, Day>();
  const visited = (country: string, on: Day | "") => {
    if (country === home) return;
    const day = on === "" ? "9999-12-31" : on;
    const have = countries.get(country);
    if (have === undefined || day < have) countries.set(country, day);
  };
  const towns = new Map<string, Place>();
  const away = new Set<Day>();
  const ways = new Map<string, Flight>();
  let flights = 0;
  let flown = 0;
  let hours = 0;
  let unnamed = 0;
  const airports = new Map<string, Counted<End>>();
  const airlines = new Map<string, Counted<string>>();

  const begun = trips
    .filter((t) => isIn(t, year, today))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  for (const trip of begun) {
    for (const { town, country, day, until } of visits(trip)) {
      // A stay over New Year is in both years.
      if (day > last || until < first) continue;
      visited(country, day);
      towns.set(`${country}:${town}`, { town, country });
    }
    // A night is the one that begins on its day, and two trips can't both have it. Of a month or a year, nobody
    // knows how many there were.
    const end = isExact(trip) ? earlier(trip.to, later(last, first)) : "";
    for (let day = later(trip.from, first); day < trip.to && day <= end; day = addDays(day, 1)) {
      if (day < today) away.add(day);
    }
    for (const journey of trip.journeys) {
      if (journey.by !== "flight" || !within(dayOf(trip, journey))) continue;
      flights += 1;
      const airline = airlineOf(journey.number);
      if (airline === null) unnamed += 1;
      else count(airlines, airline, airline);
      const from = airport(journey.from.airport);
      const to = airport(journey.to.airport);
      for (const one of from === to ? [from] : [from, to]) {
        if (one !== null) count(airports, one.code, endOf(one));
      }
      if (from === null || to === null) continue;
      const far = distance(from.at, to.at);
      flown += far;
      hours += EXTRA_HOURS + far / KM_AN_HOUR;
      ways.set([from.code, to.code].sort().join("-"), { from: from.at, to: to.at });
    }
  }
  const lived = livedIn(homes, seen, home);
  for (const [day, spots] of seen) {
    if (!within(day)) continue;
    const now = homesOn(lived, day);
    for (const spot of spots) {
      visited(spot.country, day);
      if (now.length === 0 || !isAway(spot, now)) continue;
      const { town, country } = spot;
      const key = `${country}:${town}`;
      if (!towns.has(key)) towns.set(key, { town, country });
    }
  }
  return {
    countries: [...countries].sort(([, a], [, b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([c]) => c),
    towns: [...towns.values()],
    nights: away.size,
    flights,
    flown,
    hours,
    airports: most(airports),
    airlines: most(airlines),
    unnamed,
    ways: [...ways.values()],
  };
}
