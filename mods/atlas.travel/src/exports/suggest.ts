// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The trips that the days somebody was somewhere add up to. Nobody typed them, so they are only offered:
// the person ticks the ones that are right.

import { nearestAirport } from "../places/airports";
import { townAt, townSpot } from "../places/towns";
import { distance, type Position } from "../places/world";
import { addDays, daysBetween, earlier, later } from "../trips/days";
import { PARTS_MOST } from "../trips/stored";
import { isExact } from "../trips/trip";
import type { Day, End, FoundTrip, JourneyDraft, Place, StayDraft, Trip } from "../trips/types";
import type { Flown } from "./moments";
import type { Seen, Spot } from "./seen";

/** Further than this from home is away. */
const AWAY_KM = 60;
/** Two towns nearer to each other than this are one stay. */
const TOGETHER_KM = 20;
/** Days without a photo in the middle of a trip. More of them and it was two trips. */
const SILENT_MOST = 6;

const keyOf = ({ country, town }: Place): string => `${country}:${town}`;

/** Where a kept spot is: its own place, or its town's. */
export const spotAt = (spot: Spot): Position | null => spot.at ?? townSpot(spot);

/** Whether it is far enough from home to have gone there. */
export function isAway(spot: Spot, home: Position): boolean {
  const at = spotAt(spot);
  return at !== null && distance(at, home) > AWAY_KM;
}

export interface Home {
  at: Position;
  country: string;
}

/** How many towns are tried as home. */
const TRIED = 40;

/** Where somebody lived in each year: the town they were in or by in the most months, so that a long holiday
 *  isn't home. It looks at the years beside it as well, which helps a year with few photos. */
export function homes(seen: Seen, country: string | null): (day: Day) => Home | null {
  const years = new Map<
    number,
    Map<string, { at: Position; country: string; months: Set<string> }>
  >();
  for (const [day, spots] of seen) {
    const year = Number(day.slice(0, 4));
    for (const y of [year - 1, year, year + 1]) {
      let towns = years.get(y);
      if (!towns) years.set(y, (towns = new Map()));
      for (const spot of spots) {
        const key = keyOf(spot);
        let town = towns.get(key);
        if (!town) {
          const at = townSpot(spot);
          if (at === null) continue;
          towns.set(key, (town = { at, country: spot.country, months: new Set() }));
        }
        town.months.add(day.slice(0, 7));
      }
    }
  }
  const found = new Map<number, Home | null>();
  const homeIn = (year: number): Home | null => {
    const towns = [...(years.get(year)?.values() ?? [])];
    const own = towns.filter((t) => t.country === country);
    const tried = (own.length > 0 ? own : towns)
      .sort((a, b) => b.months.size - a.months.size)
      .slice(0, TRIED);
    let best: { home: Home; months: number; alone: number } | null = null;
    for (const { at, country, months } of tried) {
      const around = new Set<string>();
      for (const t of tried) {
        if (distance(at, t.at) <= AWAY_KM) for (const month of t.months) around.add(month);
      }
      if (
        best === null ||
        around.size > best.months ||
        (around.size === best.months && months.size > best.alone)
      ) {
        best = { home: { at, country }, months: around.size, alone: months.size };
      }
    }
    return best?.home ?? null;
  };
  return (day) => {
    const year = Number(day.slice(0, 4));
    if (!found.has(year)) found.set(year, homeIn(year));
    return found.get(year) ?? null;
  };
}

interface Out {
  day: Day;
  /** The town most of that day was in. */
  spot: Spot;
  at: Position;
}

/** The places one after the other, with the towns beside one taken as part of it. */
function staysOf(days: readonly Out[], to: Day): StayDraft[] {
  const runs: { at: Position; days: Out[] }[] = [];
  for (const out of days) {
    const run = runs[runs.length - 1] as (typeof runs)[number] | undefined;
    if (run && distance(run.at, out.at) <= TOGETHER_KM) run.days.push(out);
    else runs.push({ at: out.at, days: [out] });
  }
  return runs.slice(0, PARTS_MOST).map((run, n) => {
    // Called by the town that most of its days were in.
    const counts = new Map<string, { place: Place; days: number; count: number }>();
    for (const { spot } of run.days) {
      const key = keyOf(spot);
      const have = counts.get(key) ?? { place: spot, days: 0, count: 0 };
      have.days += 1;
      have.count += spot.count;
      counts.set(key, have);
    }
    const [most] = [...counts.values()].sort((a, b) => b.days - a.days || b.count - a.count);
    const next = runs[n + 1] as (typeof runs)[number] | undefined;
    return {
      town: most.place.town,
      country: most.place.country,
      from: run.days[0].day,
      to: next ? next.days[0].day : to,
      where: "",
      reference: "",
    };
  });
}

function endAt(at: Position): End | null {
  const airport = nearestAirport(at);
  if (airport !== null) return airport;
  const town = townAt(at);
  return town === null ? null : { airport: null, town: town.town, country: town.country };
}

function journeyOf(flight: Flown): JourneyDraft | null {
  const [from, to] = [endAt(flight.from), endAt(flight.to)];
  if (from === null || to === null) return null;
  if (from.airport !== null && from.airport === to.airport) return null;
  const { day, time } = flight;
  return { by: "flight", day, time, from, to, number: "", reference: "" };
}

export interface Suggestions {
  /** The newest first. */
  trips: readonly FoundTrip[];
  /** Flights in none of them: of a trip that is written down without them, or there and back in a day. */
  flights: readonly JourneyDraft[];
}

/** The trips there may have been, without the days of one that is written down already, and the flights. */
export function suggest(
  seen: Seen,
  flights: readonly Flown[],
  trips: readonly Trip[],
  country: string | null,
): Suggestions {
  const home = homes(seen, country);
  const found: { days: Out[]; from: Day; to: Day }[] = [];
  let open: (typeof found)[number] | null = null;
  for (const day of [...seen.keys()].sort()) {
    const base = home(day);
    if (base === null) continue;
    const placed = (seen.get(day) ?? []).flatMap((spot) => {
      const at = spotAt(spot);
      return at === null ? [] : [{ spot, at }];
    });
    const away = placed.filter(({ at }) => distance(at, base.at) > AWAY_KM);
    if (away.length === 0) {
      open = null;
      continue;
    }
    // Together, several exact spots of one town outweigh one spot of another.
    const counts = new Map<string, number>();
    for (const { spot } of away) {
      counts.set(keyOf(spot), (counts.get(keyOf(spot)) ?? 0) + spot.count);
    }
    const count = (spot: Spot): number => counts.get(keyOf(spot)) ?? 0;
    const [main] = [...away].sort((a, b) => count(b.spot) - count(a.spot));
    const out = { day, ...main };
    if (open === null || daysBetween(open.to, day) > SILENT_MOST + 1) {
      open = { days: [], from: day, to: day };
      found.push(open);
    }
    open.days.push(out);
    open.to = day;
  }

  const flown = flights.flatMap((flight) => journeyOf(flight) ?? []);
  const taken = (from: Day, to: Day): boolean =>
    trips.some((t) => isExact(t) && t.from <= to && t.to >= from);
  const suggested = found.map(({ days, from, to }) => {
    // The way out can be on the evening before the first photo, and the way back on the day after the last.
    const journeys = flown
      .filter(({ day }) => day >= addDays(from, -1) && day <= addDays(to, 1))
      .sort((a, b) => (a.day + a.time < b.day + b.time ? -1 : 1))
      .slice(0, PARTS_MOST);
    const first = journeys.reduce((day, j) => earlier(day, j.day), from);
    const last = journeys.reduce((day, j) => later(day, j.day), to);
    return { from: first, to: last, stays: staysOf(days, last), journeys };
  });
  const offered = suggested.filter(({ from, to }) => from < to && !taken(from, to)).reverse();
  const known = new Set(
    trips.flatMap((t) => t.journeys.filter((j) => j.by === "flight").map((j) => j.day)),
  );
  const used = new Set(offered.flatMap((t) => t.journeys));
  return {
    trips: offered,
    flights: flown
      .filter((j) => !used.has(j) && !known.has(j.day))
      .sort((a, b) => (a.day + a.time < b.day + b.time ? 1 : -1)),
  };
}
