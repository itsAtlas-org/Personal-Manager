// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Two trips that came out as one, and one that came out as two. Travel says where a trip may be two, and never
// does it by itself.

import { daysBetween, earlier, later } from "./days";
import type { Day, FoundTrip, JourneyDraft, StayDraft } from "./types";

/** What splitting and joining looks at: of a trip that was found, or of one that is written down. */
export interface Parts<S extends StayDraft = StayDraft, J extends JourneyDraft = JourneyDraft> {
  from: Day;
  to: Day;
  stays: readonly S[];
  journeys: readonly J[];
}

/** A stay of so many nights is something by itself. */
const LONG_NIGHTS = 21;

/** Why a new trip may begin at a place: a flight leads to a country they weren't in yet, or they stayed long. */
export type Reason = "country" | "long";

/** Why one may begin at each of its places: nothing for most of them, and never anything for the first. */
export function reasons({ stays, journeys }: Parts): (Reason | null)[] {
  const been = new Set<string>();
  return stays.map((stay, n) => {
    const before = stays[n - 1] as StayDraft | undefined;
    const isNew = !been.has(stay.country);
    been.add(stay.country);
    if (before === undefined) return null;
    const flew = journeys.some(
      ({ by, day, to }) =>
        by === "flight" && to.country === stay.country && before.to <= day && day <= stay.from,
    );
    if (isNew && flew) return "country";
    return daysBetween(stay.from, stay.to) >= LONG_NIGHTS ? "long" : null;
  });
}

/** The trip up to the place, and the one that begins there, with the way there. */
export function splitAt<S extends StayDraft, J extends JourneyDraft>(
  { from, to, stays, journeys }: Parts<S, J>,
  n: number,
): [Parts<S, J>, Parts<S, J>] {
  const [before, after] = [stays.slice(0, n), stays.slice(n)];
  const left = before[before.length - 1].to;
  const isLater = ({ day, to: end }: J): boolean =>
    day > left || (day === left && (end.country === after[0].country || day === after[0].from));
  const [first, second] = [journeys.filter((j) => !isLater(j)), journeys.filter(isLater)];
  const ends = first.reduce<Day>((day, j) => later(day, j.day), left);
  const begins = second.reduce<Day>((day, j) => earlier(day, j.day), after[0].from);
  return [
    { from, to: ends, stays: before, journeys: first },
    { from: begins, to, stays: after, journeys: second },
  ];
}

/** Further apart than this, in days, nobody takes two trips for one. */
const APART_MOST = 31;

/** Whether two trips, the earlier one first, are near enough in time to be offered as one. */
export const mayJoin = (a: { to: Day }, b: { from: Day }): boolean =>
  daysBetween(a.to, b.from) <= APART_MOST;

/** Both as one, whichever was first. */
export function joined<S extends StayDraft, J extends JourneyDraft>(
  one: Parts<S, J>,
  other: Parts<S, J>,
): Parts<S, J> {
  const [a, b] = one.from <= other.from ? [one, other] : [other, one];
  return {
    from: a.from,
    to: later(a.to, b.to),
    stays: [...a.stays, ...b.stays],
    journeys: [...a.journeys, ...b.journeys],
  };
}

/** The trips of a list, the newest first, with one of them split at each of these places. */
export function withSplit(
  trips: readonly FoundTrip[],
  trip: FoundTrip,
  places: readonly number[],
): { trips: readonly FoundTrip[]; made: readonly FoundTrip[] } {
  const made: FoundTrip[] = [];
  let left = trip;
  // From the last one on, so that the places before it keep their numbers.
  for (const n of [...places].sort((a, b) => b - a)) {
    const [before, after] = splitAt(left, n);
    made.push(after);
    left = before;
  }
  made.push(left);
  return { trips: trips.flatMap((one) => (one === trip ? made : [one])), made };
}

/** The same list with a trip and the one before it in time as one. */
export function withJoin(
  trips: readonly FoundTrip[],
  trip: FoundTrip,
): { trips: readonly FoundTrip[]; made: FoundTrip } | null {
  const n = trips.indexOf(trip);
  const before = trips[n + 1] as FoundTrip | undefined;
  if (n < 0 || before === undefined) return null;
  const made = joined(before, trip);
  return { trips: [...trips.slice(0, n), made, ...trips.slice(n + 2)], made };
}
