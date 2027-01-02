// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The person's trips beside their figures: which days and nights they were away, and how those were beside the ones at
// home. Travel says when and in which town (src/kit/tripData.ts); it is put together here and kept nowhere. Pure, and
// like usual.ts it says more or less and never why, or which is better.

import type { HealthAnswer, HealthFigure } from "../../../../src/kit/healthData";
import type { TownDays, TripDays, TripsOfMod } from "../../../../src/kit/tripData";
import { addDays, type Step, type Stretch } from "./days";
import { bedSeries, seriesOf, sleepSeries } from "./figures";
import { average, USUAL_LEAST, usualOn, type DayValue, type Usual } from "./usual";

export interface Away {
  /** By their first day. */
  trips: readonly TripDays[];
  towns: readonly TownDays[];
  /** All the days of both, each stretch as long as it goes on. Its `to` is the last day, in it. */
  stretches: readonly Stretch[];
}

/** So many days away say something beside so many at home. */
export const AWAY_LEAST = 3;
export const HOME_LEAST = USUAL_LEAST;
/** A trip is put beside this many days before it. */
const BEFORE_DAYS = 30;

const byDay = (a: Stretch, b: Stretch): number =>
  a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0;

/** What the person's mods left, as one. */
export function awayOf(left: readonly TripsOfMod[]): Away {
  const trips = left.flatMap((one) => one.trips).sort(byDay);
  const towns = left.flatMap((one) => one.towns).sort(byDay);
  const stretches: Stretch[] = [];
  for (const { from, to } of [...trips, ...towns].sort(byDay)) {
    const last = stretches[stretches.length - 1] as Stretch | undefined;
    if (last && from <= addDays(last.to, 1)) last.to = to > last.to ? to : last.to;
    else stretches.push({ from, to });
  }
  return { trips, towns, stretches };
}

const has = (day: string) => (of: Stretch) => of.from <= day && day <= of.to;

/** A day they were on a trip, or somewhere away from home. */
export const isDayAway = ({ stretches }: Away, day: string): boolean => stretches.some(has(day));
/** The night that ended on `day`: they were away the evening before, too. */
export const isNightAway = ({ stretches }: Away, day: string): boolean =>
  stretches.some((of) => of.from < day && day <= of.to);

export interface Whereabouts {
  town: string | null;
  /** The trip, and the how manyth day of it. */
  trip: (TripDays & { day: number; days: number }) | null;
}

const daysFrom = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Where they were on a day, or null for at home and for not known. Of two trips at once it is the one that began
 *  last: a few days somewhere within a longer one. */
export function whereOn(away: Away, day: string): Whereabouts | null {
  const town = away.towns.find(has(day))?.town ?? null;
  const trip = away.trips.reduce<TripDays | null>((last, t) => (has(day)(t) ? t : last), null);
  if (town === null && trip === null) return null;
  return {
    town,
    trip: trip && {
      ...trip,
      day: daysFrom(trip.from, day) + 1,
      days: daysFrom(trip.from, trip.to) + 1,
    },
  };
}

/** Of a chart's days, where they were. The days of one trip, or of one town without a trip, have one `away`. */
export function withPlaces(
  steps: readonly Step[],
  away: Away | null,
  named: (day: string, place: string) => string,
): Step[] {
  return steps.map((step) => {
    const where = away && whereOn(away, step.from);
    const place = where && (where.town ?? where.trip?.name);
    if (!where || !place) return step;
    return { ...step, name: named(step.name, place), away: where.trip?.name ?? place };
  });
}

/** What is usual for the person (usual.ts) goes by their days at home, as long as there are enough of those: two weeks
 *  of walking all day would make it nobody's. */
export function usualAtHome(
  all: readonly DayValue[],
  day: string,
  away: Away | null,
  isAway: (away: Away, day: string) => boolean = isDayAway,
): Usual | null {
  if (away === null) return usualOn(all, day);
  return (
    usualOn(
      all.filter((one) => !isAway(away, one.day)),
      day,
    ) ?? usualOn(all, day)
  );
}

/** How many of the days from `from` to the one before `to` they were away. */
export function daysAwayIn(away: Away, { from, to }: Stretch): number {
  let n = 0;
  for (let day = from; day < to; day = addDays(day, 1)) if (isDayAway(away, day)) n += 1;
  return n;
}

// ---- away and at home -----------------------------------------------------------------------------------

/** What is put side by side, in the order of the page. "bed" and "up" are minutes from midnight. */
export const COMPARED = [
  ...(["steps", "distance", "active_minutes"] as const),
  ...(["sleep", "bed", "up"] as const),
  ...(["resting_heart_rate", "heart_rate_variability"] as const),
] as const satisfies readonly (HealthFigure | "sleep" | "bed" | "up")[];
export type Compared = (typeof COMPARED)[number];

const NIGHTS: readonly Compared[] = ["sleep", "bed", "up"];

/** One figure on average of the days at home and of those away. */
export interface Beside {
  key: Compared;
  home: number;
  away: number;
  /** How many days each is made of. */
  days: { home: number; away: number };
}

function seriesFor(answer: HealthAnswer, key: Compared, today: string): DayValue[] {
  if (key === "sleep") return sleepSeries(answer);
  if (key === "bed") return bedSeries(answer).from;
  if (key === "up") return bedSeries(answer).to;
  return seriesOf(answer, key, today);
}

const within = (all: readonly DayValue[], { from, to }: Stretch): DayValue[] =>
  all.filter(({ day }) => day >= from && day < to);

/** The days away in `out` beside those at home in `home`, of each figure there is enough of. */
export function besideHome(
  answer: HealthAnswer,
  away: Away,
  out: Stretch,
  home: Stretch,
  today: string,
): Beside[] {
  return COMPARED.flatMap((key): Beside[] => {
    const isAway = NIGHTS.includes(key) ? isNightAway : isDayAway;
    const all = seriesFor(answer, key, today);
    const gone = within(all, out).filter(({ day }) => isAway(away, day));
    const there = within(all, home).filter(({ day }) => !isAway(away, day));
    if (gone.length < AWAY_LEAST || there.length < HOME_LEAST) return [];
    const mean = (of: readonly DayValue[]) => average(of.map(({ value }) => value));
    const days = { home: there.length, away: gone.length };
    return [{ key, home: mean(there), away: mean(gone), days }];
  });
}

/** The days before a trip, which it is put beside. */
export const beforeTrip = ({ from }: Pick<TripDays, "from">): Stretch => ({
  from: addDays(from, -BEFORE_DAYS),
  to: from,
});

/** One trip in short. */
export interface TripShort extends TripDays {
  days: number;
  /** The towns of its days, each once. */
  towns: string[];
  /** A day's average, and a night's in minutes; null for none. */
  steps: number | null;
  asleep: number | null;
}

/** The trips that some of the days are in, the newest first, as far as they have been and PM knows something of them.
 *  The averages are of the whole trip, where the answer reaches that far. */
export function tripsIn(
  answer: HealthAnswer,
  away: Away,
  { from, to }: Stretch,
  today: string,
): TripShort[] {
  const all = away.trips.filter((t) => t.from < to && t.to >= from && t.from <= today);
  return all.reverse().flatMap((trip): TripShort[] => {
    const days = { from: trip.from, to: addDays(trip.to, 1) };
    const nights = { from: addDays(trip.from, 1), to: days.to };
    const mean = (of: readonly DayValue[]) =>
      of.length === 0 ? null : average(of.map(({ value }) => value));
    const steps = mean(within(seriesOf(answer, "steps", today), days));
    const asleep = mean(within(sleepSeries(answer), nights));
    if (steps === null && asleep === null) return [];
    const towns = away.towns.filter((t) => t.from <= trip.to && t.to >= trip.from);
    return [
      {
        ...trip,
        days: daysFrom(trip.from, trip.to) + 1,
        towns: [...new Set(towns.map(({ town }) => town))],
        steps,
        asleep,
      },
    ];
  });
}
