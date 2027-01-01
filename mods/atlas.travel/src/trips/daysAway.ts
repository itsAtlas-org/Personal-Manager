// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Travel leaves for Health: the person's trips, and in which town they were on each day away from home. Health puts
// their steps and sleep beside it when they turn that on there, and Travel is told nothing of those. Towns and days
// only, whatever exact spots are kept, and no day at home.

import { homesOn, isPlaced, type Home } from "../exports/homes";
import type { Seen } from "../exports/seen";
import { isAway } from "../exports/suggest";
import { addDays, daysBetween } from "./days";
import { tidyLine } from "./line";
import { isExact, tripName, visits } from "./trip";
import type { Day, Place, Trip } from "./types";
import { TRIP_LIMITS, type TownDays, type TripsLeft } from "../../../../src/kit/tripData";

/** The most of it in one call: PM takes 1 MiB, with what the call is wrapped in. */
const BYTES_MOST = 900_000;
/** Of a trip that is longer, such as one with a mistyped year, the towns of the days after this aren't worked out. */
const TRIP_DAYS_MOST = 1000;

const byDay = (a: { from: Day; to: Day }, b: { from: Day; to: Day }): number =>
  a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0;

/** The town of each day of a trip, by its own places. Between two journeys it is where the first one ended. */
function planned(trip: Trip): Map<Day, Place> {
  const days = new Map<Day, Place>();
  const there = visits(trip);
  const long = Math.min(daysBetween(trip.from, trip.to), TRIP_DAYS_MOST - 1);
  for (let n = 0; n <= long; n += 1) {
    const day = addDays(trip.from, n);
    const at = there.reduce<Place | null>(
      (last, { town, country, day: from, until }) =>
        from <= day && (trip.stays.length === 0 || day <= until) ? { town, country } : last,
      null,
    );
    if (at !== null) days.set(day, at);
  }
  return days;
}

export function daysAway(
  trips: readonly Trip[],
  seen: Seen,
  homes: readonly Home[],
  today: Day,
  most = BYTES_MOST,
): TripsLeft {
  // What only a month or a year is known of says nothing about a day.
  const exact = trips.filter((trip) => isExact(trip) && trip.from !== "" && trip.to !== "");
  const days = new Map<Day, Place>();
  const inTrip = new Set<Day>();
  for (const trip of [...exact].sort(byDay)) {
    const towns = planned(trip);
    const long = Math.min(daysBetween(trip.from, trip.to), TRIP_DAYS_MOST - 1);
    for (let n = 0; n <= long; n += 1) inTrip.add(addDays(trip.from, n));
    for (const [day, at] of towns) if (!days.has(day)) days.set(day, at);
  }
  // Photos and Timeline know better than the plan. Without a home that Travel can place, anywhere might be it.
  const placed = homes.filter(isPlaced);
  for (const [day, spots] of seen) {
    if (day > today || spots.length === 0) continue;
    const lived = homesOn(placed, day);
    const away = spots.filter((spot) => lived.length > 0 && isAway(spot, lived));
    // Of the day they set out, the town they came to. Of any other, the one they were in the most.
    const at = inTrip.has(day) ? (lived.length > 0 ? away[0] : spots[0]) : away[0];
    if (at === undefined || (!inTrip.has(day) && at !== spots[0])) continue;
    days.set(day, { town: at.town, country: at.country });
  }

  const name = (text: string): string => tidyLine(text, TRIP_LIMITS.nameChars);
  let towns: TownDays[] = [];
  for (const [day, { town, country }] of [...days].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const last = towns[towns.length - 1] as TownDays | undefined;
    if (last?.town === name(town) && last.country === country && addDays(last.to, 1) === day)
      last.to = day;
    else towns.push({ town: name(town), country, from: day, to: day });
  }
  // The newest, where there are too many.
  towns = towns.slice(-TRIP_LIMITS.towns);
  const named = exact
    .map((trip) => ({ name: name(tripName(trip)), from: trip.from, to: trip.to }))
    .sort(byDay)
    .slice(-TRIP_LIMITS.trips);
  const bytes = () => new TextEncoder().encode(JSON.stringify({ trips: named, towns })).length;
  while (towns.length > 0 && bytes() > most) towns = towns.slice(Math.ceil(towns.length * 0.2));
  return { trips: named, towns };
}
