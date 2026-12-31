// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where somebody was, day by day, as Travel keeps it: the town, and the exact spot only when they asked for
// that. One value of PM's storage for each year. The keys begin with `private-`, so PM's assistant, which may
// use a model in the cloud, never sees them.

import { townAt } from "../places/towns";
import { isCountry, type Position } from "../places/world";
import { isDay } from "../trips/days";
import { NAME_MOST, type Read } from "../trips/stored";
import type { Day, Place } from "../trips/types";
import type { Moment } from "./moments";

export interface Spot extends Place {
  /** How many photos or visits it stands for. */
  count: number;
  /** The exact spot, or null when only the town was kept. */
  at: Position | null;
}

export type Seen = ReadonlyMap<Day, readonly Spot[]>;

export const NOWHERE: Seen = new Map();

/** Of exact spots in one day, the ones that say the most. A year of such days still fits one value. */
const SPOTS_MOST = 50;
/** About 11 metres. */
const EXACT = 10_000;

const same = (a: Spot, b: Spot): boolean =>
  a.country === b.country &&
  a.town === b.town &&
  (a.at === null || b.at === null ? a.at === b.at : a.at[0] === b.at[0] && a.at[1] === b.at[1]);

const keyOf = ({ country, town, at }: Spot): string => `${country}:${town}:${at?.join(",") ?? ""}`;

/** One day's spots, the most seen first. A town without its spot goes when a spot of it is known, and no town
 *  goes only because another one has many spots. */
function tidy(spots: readonly Spot[]): Spot[] {
  const townOf = ({ country, town }: Spot): string => `${country}:${town}`;
  const most = (a: Spot, b: Spot): number => b.count - a.count || (keyOf(a) < keyOf(b) ? -1 : 1);
  const exact = new Set(spots.filter((s) => s.at !== null).map(townOf));
  const sorted = spots.filter((s) => s.at !== null || !exact.has(townOf(s))).sort(most);
  const towns = new Set<string>();
  const [first, more]: [Spot[], Spot[]] = [[], []];
  for (const spot of sorted) {
    (towns.has(townOf(spot)) ? more : first).push(spot);
    towns.add(townOf(spot));
  }
  return [...first, ...more].slice(0, SPOTS_MOST).sort(most);
}

/** Days and towns from moments, with the exact spots if they are wanted. */
export function seenFrom(moments: readonly Moment[], exact: boolean): Seen {
  const names = new Map<string, Place | null>();
  const days = new Map<Day, Map<string, Spot>>();
  for (const { day, at } of moments) {
    const near = `${at[0].toFixed(2)},${at[1].toFixed(2)}`;
    let place = names.get(near);
    if (place === undefined) {
      const town = townAt(at);
      place = town === null ? null : { town: town.town, country: town.country };
      names.set(near, place);
    }
    if (place === null) continue;
    const spot: Spot = {
      ...place,
      count: 1,
      at: exact ? [Math.round(at[0] * EXACT) / EXACT, Math.round(at[1] * EXACT) / EXACT] : null,
    };
    let spots = days.get(day);
    if (!spots) days.set(day, (spots = new Map()));
    const key = keyOf(spot);
    const have = spots.get(key);
    if (have) have.count += 1;
    else spots.set(key, spot);
  }
  return new Map([...days].map(([day, spots]) => [day, tidy([...spots.values()])]));
}

/** What is kept with what was read just now. A place that is in both counts as often as in the larger, so the
 *  same export twice changes nothing. */
export function merged(kept: Seen, fresh: Seen): Seen {
  const all = new Map(kept);
  for (const [day, spots] of fresh) {
    const have = [...(all.get(day) ?? [])];
    for (const spot of spots) {
      const n = have.findIndex((s) => same(s, spot));
      if (n < 0) have.push(spot);
      else have[n] = { ...spot, count: Math.max(spot.count, have[n].count) };
    }
    all.set(day, tidy(have));
  }
  return all;
}

/** Only the towns of it. */
export const townsOnly = (seen: Seen): Seen =>
  new Map(
    [...seen].map(([day, spots]) => {
      const towns = new Map<string, Spot>();
      for (const { town, country, count } of spots) {
        const key = `${country}:${town}`;
        const have = towns.get(key);
        towns.set(key, { town, country, count: count + (have?.count ?? 0), at: null });
      }
      return [day, tidy([...towns.values()])];
    }),
  );

/** The days of each year. */
export function byYear(seen: Seen): Map<number, Seen> {
  const years = new Map<number, Map<Day, readonly Spot[]>>();
  for (const [day, spots] of seen) {
    const year = Number(day.slice(0, 4));
    let days = years.get(year);
    if (!days) years.set(year, (days = new Map()));
    days.set(day, spots);
  }
  return years;
}

// ---- kept --------------------------------------------------------------------------------------------

/** Which years there are. */
export const YEARS_KEY = "private-seen";
export const seenKey = (year: number): string => `private-seen-${year}`;

/** Each day as `[town, country, count]`, with `north, east` after them for an exact spot. */
export const writeSeen = (seen: Seen): unknown => ({
  v: 1,
  days: Object.fromEntries(
    [...seen]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([day, spots]) => [
        day,
        spots.map(({ town, country, count, at }) =>
          at === null ? [town, country, count] : [town, country, count, at[1], at[0]],
        ),
      ]),
  ),
});

function readSpot(raw: unknown): Spot | null {
  if (!Array.isArray(raw) || (raw.length !== 3 && raw.length !== 5)) return null;
  const [town, country, count, north, east] = raw as unknown[];
  if (typeof town !== "string" || town === "" || town.length > NAME_MOST) return null;
  if (!isCountry(country) || typeof count !== "number" || !Number.isSafeInteger(count)) return null;
  if (raw.length === 3) return { town, country, count, at: null };
  if (typeof north !== "number" || typeof east !== "number") return null;
  if (!(Math.abs(north) <= 90) || !(Math.abs(east) <= 180)) return null;
  return { town, country, count, at: [east, north] };
}

export function readSeen(raw: unknown): Read<Seen> {
  if (raw === null) return { kind: "none" };
  if (typeof raw !== "object" || !("v" in raw) || raw.v !== 1 || !("days" in raw)) {
    return { kind: "unreadable" };
  }
  if (typeof raw.days !== "object" || raw.days === null) return { kind: "unreadable" };
  const days = new Map<Day, readonly Spot[]>();
  for (const [day, list] of Object.entries(raw.days as Record<string, unknown>)) {
    if (!isDay(day) || !Array.isArray(list)) return { kind: "unreadable" };
    const spots = (list as unknown[]).map(readSpot);
    if (spots.some((s) => s === null)) return { kind: "unreadable" };
    days.set(day, spots as Spot[]);
  }
  return { kind: "ok", value: days };
}

export const writeYears = (years: readonly number[]): unknown => ({ v: 1, years });

export function readYears(raw: unknown): Read<readonly number[]> {
  if (raw === null) return { kind: "none" };
  if (typeof raw !== "object" || !("v" in raw) || raw.v !== 1 || !("years" in raw)) {
    return { kind: "unreadable" };
  }
  const years = raw.years;
  if (!Array.isArray(years) || years.length > 400) return { kind: "unreadable" };
  const good = (years as unknown[]).filter(
    (y): y is number => Number.isInteger(y) && (y as number) >= 1900 && (y as number) <= 2200,
  );
  return good.length === years.length ? { kind: "ok", value: good } : { kind: "unreadable" };
}
