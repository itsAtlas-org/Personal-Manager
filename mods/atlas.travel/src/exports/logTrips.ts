// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The trips that a list of flights adds up to. A flight log knows no trips, only one flight after the other.

import { airport } from "../places/airports";
import { distance } from "../places/world";
import { daysBetween } from "../trips/days";
import { PARTS_MOST } from "../trips/stored";
import { AWAY_MOST, tripOf } from "../trips/trip";
import type { End, FoundTrip, JourneyDraft, Place, Trip } from "../trips/types";
import type { Suggestions } from "./suggest";

const samePlace = (a: Place, b: Place): boolean => a.country === b.country && a.town === b.town;
/** Airports nearer to each other than this serve the same people: somebody who left from London Heathrow is home
 *  at London Luton. */
const NEAR_KM = 80;

function isNear(a: End, b: End): boolean {
  const [one, other] = [airport(a.airport), airport(b.airport)];
  if (samePlace(a, b)) return true;
  return one !== null && other !== null && distance(one.at, other.at) <= NEAR_KM;
}

const bare = (number: string): string => number.replace(/[\s-]+/gu, "").toUpperCase();

/** The same flight: on one day, and with the same number or between the same towns. */
const isSame = (a: JourneyDraft, b: JourneyDraft): boolean =>
  a.by === b.by &&
  a.day === b.day &&
  ((bare(a.number) !== "" && bare(a.number) === bare(b.number)) ||
    (samePlace(a.from, b.from) && samePlace(a.to, b.to)));

/** Whether a flight goes on with the trip: from where that got to, home from somewhere else, or on the same or
 *  the next day. A trip that came home is over. */
function goesOn(trip: readonly JourneyDraft[], next: JourneyDraft): boolean {
  const [first, last] = [trip[0], trip[trip.length - 1]];
  const days = daysBetween(last.day, next.day);
  if (trip.length >= PARTS_MOST || days > AWAY_MOST || isNear(last.to, first.from)) return false;
  return isNear(last.to, next.from) || isNear(next.to, first.from) || days <= 1;
}

/** The trips there were, and the flights that belong to a trip that is written down already. A flight Travel has
 *  isn't offered again. */
export function tripsOfLog(
  log: readonly JourneyDraft[],
  trips: readonly Trip[],
): Omit<Suggestions, "legs"> & { known: number } {
  const byDay = new Map<string, JourneyDraft[]>();
  for (const journey of trips.flatMap((t) => t.journeys)) {
    byDay.set(journey.day, [...(byDay.get(journey.day) ?? []), journey]);
  }
  const fresh: JourneyDraft[] = [];
  for (const flight of log) {
    const that = byDay.get(flight.day) ?? [];
    if (that.some((have) => isSame(have, flight))) continue;
    byDay.set(flight.day, [...that, flight]);
    fresh.push(flight);
  }
  // Both logs put the newest first. Those of one day without a time are turned round with them.
  const oldestFirst = fresh[0]?.day > fresh[fresh.length - 1]?.day ? [...fresh].reverse() : fresh;
  const inOrder = oldestFirst
    .map((flight, n) => ({ flight, n }))
    .sort((a, b) => {
      if (a.flight.day !== b.flight.day) return a.flight.day < b.flight.day ? -1 : 1;
      const [one, other] = [a.flight.time, b.flight.time];
      return one === "" || other === "" || one === other ? a.n - b.n : one < other ? -1 : 1;
    })
    .map(({ flight }) => flight);

  const found: JourneyDraft[][] = [];
  const flights: JourneyDraft[] = [];
  for (const flight of inOrder) {
    if (tripOf(trips, flight) !== null) {
      flights.push(flight);
      continue;
    }
    const open = found[found.length - 1] as JourneyDraft[] | undefined;
    if (open !== undefined && goesOn(open, flight)) open.push(flight);
    else found.push([flight]);
  }
  return {
    trips: found
      .map((journeys): FoundTrip => ({
        from: journeys[0].day,
        to: journeys[journeys.length - 1].day,
        stays: [],
        journeys,
      }))
      .reverse(),
    flights: flights.reverse(),
    known: log.length - fresh.length,
  };
}
