// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where somebody has been, counted: for one year, or for all of them. Only what has begun counts, so a trip
// that is booked isn't a country they have seen.

import { airport } from "../places/airports";
import { distance, type Position } from "../places/world";
import { addDays, earlier, later } from "./days";
import { visits } from "./trip";
import type { Day, Place, Trip } from "./types";

export interface Flight {
  from: Position;
  to: Position;
}

export interface Been {
  /** Without the person's own. The one they saw first is first. */
  countries: readonly string[];
  towns: readonly Place[];
  nights: number;
  flights: number;
  /** Kilometres, of the flights between airports the mod knows. */
  flown: number;
  /** Each way that was flown, once. */
  ways: readonly Flight[];
}

/** The years with a trip in them that has begun, the newest first. */
export function years(trips: readonly Trip[], today: Day): number[] {
  const found = new Set<number>();
  for (const { from, to } of trips) {
    if (from > today) continue;
    const last = Number(earlier(to, today).slice(0, 4));
    for (let year = Number(from.slice(0, 4)); year <= last; year += 1) found.add(year);
  }
  return [...found].sort((a, b) => b - a);
}

/** Whether any of a trip that has begun is in the year. */
export const isIn = ({ from, to }: Trip, year: number | null, today: Day): boolean =>
  from <= today && (year === null || (from <= `${year}-12-31` && to >= `${year}-01-01`));

export function been(
  trips: readonly Trip[],
  year: number | null,
  home: string | null,
  today: Day,
): Been {
  const first = year === null ? "0000-01-01" : `${year}-01-01`;
  const last = earlier(year === null ? "9999-12-31" : `${year}-12-31`, today);
  const within = (day: Day): boolean => first <= day && day <= last;

  const countries = new Set<string>();
  const towns = new Map<string, Place>();
  const away = new Set<Day>();
  const ways = new Map<string, Flight>();
  let flights = 0;
  let flown = 0;

  const begun = trips
    .filter((t) => isIn(t, year, today))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  for (const trip of begun) {
    // A stay over New Year is in both years.
    const until = new Map(trip.stays.map((s) => [`${s.country}:${s.town}:${s.from}`, s.to]));
    for (const { town, country, day } of visits(trip)) {
      const end = until.get(`${country}:${town}:${day}`) ?? day;
      if (day > last || end < first) continue;
      if (country !== home) countries.add(country);
      towns.set(`${country}:${town}`, { town, country });
    }
    // A night is the one that begins on its day, and two trips can't both have it.
    const end = earlier(trip.to, later(last, first));
    for (let day = later(trip.from, first); day < trip.to && day <= end; day = addDays(day, 1)) {
      if (day < today) away.add(day);
    }
    for (const journey of trip.journeys) {
      if (journey.by !== "flight" || !within(journey.day)) continue;
      flights += 1;
      const from = airport(journey.from.airport);
      const to = airport(journey.to.airport);
      if (from === null || to === null) continue;
      flown += distance(from.at, to.at);
      ways.set([from.code, to.code].sort().join("-"), { from: from.at, to: to.at });
    }
  }
  return {
    countries: [...countries],
    towns: [...towns.values()],
    nights: away.size,
    flights,
    flown,
    ways: [...ways.values()],
  };
}
