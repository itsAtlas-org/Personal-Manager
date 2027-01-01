// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The trips that the nights somebody spent away from home add up to. Nobody typed them, so they are only offered:
// the person ticks the ones that are right, and can split and join them first (`trips/cut.ts`).

import { airport } from "../places/airports";
import { largestBy, reachOf, townSpot } from "../places/towns";
import { distance } from "../places/world";
import { addDays, daysBetween, earlier, later } from "../trips/days";
import { PARTS_MOST } from "../trips/stored";
import { isExact } from "../trips/trip";
import type { Day, End, FoundTrip, JourneyDraft, Place, StayDraft, Trip } from "../trips/types";
import { farFrom, homesOn, isPlaced, type Home } from "./homes";
import { flightOf, legsOf } from "./legs";
import type { Found } from "./moments";
import {
  isNear,
  isSame,
  nightsOf,
  spotAt,
  TOGETHER_KM,
  type Night,
  type Nights,
  type Spotted,
} from "./nights";
import type { Seen, Spot } from "./seen";

/** Further than this from home is away, where only the days are known and not the nights. */
const AWAY_KM = 60;

/** Whether a place of a day is far enough from every home to have gone there. */
export function isAway(spot: Spot, homes: readonly Home[]): boolean {
  const at = spotAt(spot);
  return at !== null && farFrom(homes, { town: spot.town, country: spot.country, at }) > AWAY_KM;
}

// ---- the nights away ----------------------------------------------------------------------------------

/** Null for a night that says nothing by itself: on the way. */
function wasAway({ at, how, then }: Night, homes: readonly Home[]): boolean | null {
  if (at === null) return null;
  // A night that is known counts in the next town as well. One that is only likely might have been at home.
  if (how === "sure") return farFrom(homes, at) > TOGETHER_KM;
  if (how === "silent") return false;
  return [at, then ?? at].every((spot) => farFrom(homes, spot) > AWAY_KM);
}

interface Away {
  day: Day;
  at: Spotted | null;
}

function awayOf(nights: Nights, homes: readonly Home[]): Away[][] {
  const found: Away[][] = [];
  let open: Away[] = [];
  /** Nights on the way that nothing came before. */
  let waiting: Away[] = [];
  let last = "";
  const close = () => {
    if (open.length > 0) found.push(open);
    [open, waiting] = [[], []];
  };
  for (const [day, night] of nights) {
    if (last !== "" && daysBetween(last, day) > 1) close();
    last = day;
    const away = wasAway(night, homesOn(homes, day));
    if (away === false) close();
    else if (away === null) (open.length > 0 ? open : waiting).push({ day, at: null });
    else {
      open.push(...waiting, { day, at: night.at });
      waiting = [];
    }
  }
  close();
  return found;
}

// ---- its places ---------------------------------------------------------------------------------------

interface Run {
  at: Spotted;
  nights: Day[];
}

/** An airport this near to a town is why somebody slept there. */
const AIRPORT_KM = 25;
/** And this near to where they were before or after, it is part of that. */
const BESIDE_KM = 80;

/** One night by the airport, before or after a flight from it, belongs to the place beside it. */
function withoutAirports(runs: readonly Run[], journeys: readonly JourneyDraft[]): Run[] {
  const left: Run[] = [];
  for (const [n, run] of runs.entries()) {
    const day = run.nights[0];
    const flew =
      run.nights.length === 1 &&
      journeys.some((j) =>
        [j.from, j.to].some((end) => {
          const at = airport(end.airport)?.at;
          const isThen = j.day === day || j.day === addDays(day, 1);
          return at !== undefined && isThen && distance(at, run.at.at) <= AIRPORT_KM;
        }),
      );
    const beside = (other: Run | undefined): other is Run =>
      other !== undefined &&
      other.nights.length > 1 &&
      distance(other.at.at, run.at.at) <= BESIDE_KM;
    const before = left[left.length - 1] as Run | undefined;
    const after = runs[n + 1] as Run | undefined;
    if (flew && beside(before)) before.nights.push(day);
    else if (flew && beside(after)) after.nights.unshift(day);
    else left.push(run);
  }
  return left;
}

/** How near a larger town is for a stay beside it to go by its name: when they were there, and when not. */
const SEEN_KM = 25;
const UNSEEN_KM = 12;

/** What a stay is called: the town they slept in, or the main one beside it. */
function nameOf({ at, nights }: Run, seen: Seen): Place {
  const own = { town: at.town, country: at.country };
  const middle = townSpot(own) ?? at.at;
  const size = Math.max(1, reachOf(own));
  const days = new Map<string, { place: Place; days: number }>();
  for (let day = nights[0]; day <= addDays(nights[nights.length - 1], 1); day = addDays(day, 1)) {
    for (const { town, country } of seen.get(day) ?? []) {
      const key = `${country}:${town}`;
      const have = days.get(key);
      if (have) have.days += 1;
      else days.set(key, { place: { town, country }, days: 1 });
    }
  }
  const here = days.get(`${own.country}:${own.town}`)?.days ?? 0;
  let best: { place: Place; size: number } | null = null;
  for (const { place, days: there } of days.values()) {
    const spot = townSpot(place);
    if (spot === null || isSame(place, own) || distance(spot, middle) > SEEN_KM) continue;
    const reach = reachOf(place);
    // A much larger one they were in at all, or one about as large that they were in more.
    const isMain = reach >= size * 1.5 || (there > here && reach >= size * 0.6);
    if (isMain && reach > (best?.size ?? 0)) best = { place, size: reach };
  }
  if (best !== null) return best.place;
  const large = largestBy(middle, UNSEEN_KM);
  return large !== null && large.reach >= size * 3
    ? { town: large.town, country: large.country }
    : own;
}

function staysOf(
  away: readonly Away[],
  journeys: readonly JourneyDraft[],
  seen: Seen,
  to: Day,
): StayDraft[] {
  const runs: Run[] = [];
  for (const { day, at } of away) {
    if (at === null) continue;
    const run = runs[runs.length - 1] as Run | undefined;
    if (run && isNear(run.at, at)) run.nights.push(day);
    else runs.push({ at, nights: [day] });
  }
  const stays: StayDraft[] = [];
  const kept = withoutAirports(runs, journeys);
  for (const [n, run] of kept.entries()) {
    const place = nameOf(run, seen);
    const until = n === kept.length - 1 ? to : addDays(run.nights[run.nights.length - 1], 1);
    const before = stays[stays.length - 1] as StayDraft | undefined;
    // Two neighbours of one town are one stay there.
    if (before && isSame(before, place)) before.to = until;
    else stays.push({ ...place, from: run.nights[0], to: until, where: "", reference: "" });
  }
  return stays.slice(0, PARTS_MOST);
}

// ---- its journeys -------------------------------------------------------------------------------------

const spotOf = (end: End): Spotted | null => {
  const at = airport(end.airport)?.at ?? townSpot(end);
  return at === null ? null : { town: end.town, country: end.country, at };
};
/** An airport is rarely in the town it is for. */
const AIRPORT_HOME_KM = 100;

const isHome = (end: End, homes: readonly Home[]): boolean => {
  const at = spotOf(end);
  return (
    at !== null && farFrom(homes, at) <= (end.airport === null ? TOGETHER_KM : AIRPORT_HOME_KM)
  );
};

/** Which trip a journey is part of. The way out can be on the evening before the first night that is known, and
 *  the way back on the day after the last. On a day that two trips share, it is the one that it comes home from, or
 *  sets out on. */
function tripFor(
  { day, from, to }: JourneyDraft,
  spans: readonly { from: Day; to: Day }[],
  homes: readonly Home[],
): number {
  const near = spans.flatMap((span, n) =>
    addDays(span.from, -1) <= day && day <= addDays(span.to, 1) ? [n] : [],
  );
  if (near.length <= 1) return near[0] ?? -1;
  const inside = near.find((n) => spans[n].from < day && day < spans[n].to);
  if (inside !== undefined) return inside;
  const [now, comes, goes] = [homesOn(homes, day), near[0], near[near.length - 1]];
  if (isHome(to, now)) return comes;
  if (isHome(from, now)) return goes;
  return near.find((n) => spans[n].from <= day && day <= spans[n].to) ?? comes;
}

// ---- all of it ----------------------------------------------------------------------------------------

export interface Suggestions {
  /** The newest first. */
  trips: readonly FoundTrip[];
  /** Journeys in none of them: of a trip that is written down without them, or there and back in a day. */
  flights: readonly JourneyDraft[];
  legs: readonly JourneyDraft[];
}

const byTime = (a: JourneyDraft, b: JourneyDraft): number =>
  a.day + a.time < b.day + b.time ? -1 : 1;

/** The trips there may have been, without the days of one that is written down already, and the journeys. */
export function suggest(
  seen: Seen,
  found: Pick<Found, "flights"> & Partial<Found>,
  trips: readonly Trip[],
  lived: readonly Home[],
): Suggestions {
  const homes = lived.filter(isPlaced);
  const nights = nightsOf(seen, found.moments, found.nights);
  const away = homes.length === 0 ? [] : awayOf(nights, homes);
  const spans = away.map((run) => ({ from: run[0].day, to: addDays(run[run.length - 1].day, 1) }));

  const all = [
    ...found.flights.flatMap((f) => flightOf(f) ?? []),
    ...legsOf(found.moves ?? []),
  ].sort(byTime);
  const parts = spans.map((): JourneyDraft[] => []);
  for (const journey of all) {
    const n = tripFor(journey, spans, homes);
    if (n >= 0 && parts[n].length < PARTS_MOST) parts[n].push(journey);
  }

  const taken = (from: Day, to: Day): boolean =>
    trips.some((t) => isExact(t) && t.from < to && t.to > from);
  const offered = away
    .map((run, n): FoundTrip => {
      const journeys = parts[n];
      const from = journeys.reduce((day, j) => earlier(day, j.day), spans[n].from);
      const to = journeys.reduce((day, j) => later(day, j.day), spans[n].to);
      return { from, to, stays: staysOf(run, journeys, seen, to), journeys };
    })
    .filter(({ from, to }) => !taken(from, to))
    .reverse();

  const known = new Set(trips.flatMap((t) => t.journeys.map((j) => `${j.by} ${j.day}`)));
  const used = new Set(offered.flatMap((t) => t.journeys));
  const rest = all.filter((j) => !used.has(j) && !known.has(`${j.by} ${j.day}`)).reverse();
  return {
    trips: offered,
    flights: rest.filter((j) => j.by === "flight"),
    legs: rest.filter((j) => j.by !== "flight"),
  };
}
