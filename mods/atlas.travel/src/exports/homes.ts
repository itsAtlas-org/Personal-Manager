// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where somebody lived, and when, worked out from where they spent their nights. There can be several homes at once:
// a room in one town for the week and a family in another. It is only ever a proposal. The person puts it right
// before any trip is shown, and what they say is kept.

import { townSpot } from "../places/towns";
import { distance, isCountry } from "../places/world";
import { addDays, daysBetween, isDay } from "../trips/days";
import { NAME_MOST, type Read } from "../trips/stored";
import type { Day, Place } from "../trips/types";
import { isNear, nightsOf, spotAt, type Night, type Nights, type Spotted } from "./nights";
import type { Seen } from "./seen";

/** A town somebody lived in. */
export interface Home extends Place {
  /** The first day, or "" for as far back as anything is known. */
  from: Day | "";
  /** The last, or "" for until now. */
  to: Day | "";
}

/** A proposal says what it goes by. */
export interface ProposedHome extends Home {
  /** About how many. */
  nights: number;
}

/** What a night says about where home is. A gap of weeks is as good as a few nights. */
const WEIGHT: Readonly<Record<Night["how"], number>> = {
  ...{ sure: 1, likely: 0.5, between: 0, silent: 1 / 7 },
};

/** In the year around a month, this many nights in so many of its months are a home. A holiday has fewer months. */
const NIGHTS_LEAST = 30;
const MONTHS_LEAST = 4;
const MONTHS_FEWEST = 3;
/** So many nights are one too, however few months they are in. */
const NIGHTS_ENOUGH = 75;
/** The months of that year before and after the one. */
const [BEFORE, AFTER] = [5, 6];
/** A home that begins this soon after the first night that is known was probably one before. */
const EDGE_DAYS = 62;
/** Without enough nights, the town somebody was in in so many months of a year will do. */
const SEEN_LEAST = 3;
/** A year needs so many days at a home that is known for it to have one. */
const LIVED_LEAST = 90;

export const HOMES_MOST = 50;

const monthOf = (day: Day): number => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;

interface Cluster {
  /** The town that most of its nights were in. */
  middle: Spotted;
  nights: { day: Day; weight: number }[];
  weight: number;
}

/** The nights by where they were, with the towns around one taken as part of it. */
function clustersOf(nights: Nights): Cluster[] {
  const towns = new Map<string, Cluster>();
  for (const [day, { at, how }] of nights) {
    const weight = WEIGHT[how];
    if (at === null || weight === 0) continue;
    const key = `${at.country}:${at.town}`;
    let town = towns.get(key);
    if (!town) {
      // The town's own middle, so that one night at its edge doesn't move it.
      const middle = { ...at, at: townSpot(at) ?? at.at };
      towns.set(key, (town = { middle, nights: [], weight: 0 }));
    }
    town.nights.push({ day, weight });
    town.weight += weight;
  }
  const clusters: Cluster[] = [];
  for (const town of [...towns.values()].sort((a, b) => b.weight - a.weight)) {
    const around = clusters.find((c) => isNear(c.middle, town.middle));
    if (around) {
      around.nights.push(...town.nights);
      around.weight += town.weight;
    } else clusters.push(town);
  }
  for (const { nights } of clusters) nights.sort((a, b) => (a.day < b.day ? -1 : 1));
  return clusters;
}

/** The times in which the nights of one place are those of a home. */
function spansOf(
  { nights }: Cluster,
  known: { first: number; last: number },
): { from: Day; to: Day; nights: number }[] {
  const months = new Map<number, number>();
  for (const { day, weight } of nights) {
    const month = monthOf(day);
    months.set(month, (months.get(month) ?? 0) + weight);
  }
  const isHome = (month: number): boolean => {
    let [sum, count] = [0, 0];
    // Where the files begin or end in the middle of that year, less of it is as good.
    const [a, b] = [Math.max(month - BEFORE, known.first), Math.min(month + AFTER, known.last)];
    const share = (b - a + 1) / (BEFORE + AFTER + 1);
    for (let m = month - BEFORE; m <= month + AFTER; m += 1) {
      const here = months.get(m) ?? 0;
      sum += here;
      if (here > 0) count += 1;
    }
    const wanted = Math.max(MONTHS_FEWEST, Math.round(MONTHS_LEAST * share));
    return sum >= NIGHTS_ENOUGH || (sum >= NIGHTS_LEAST * share && count >= wanted);
  };
  const homely = new Map<number, boolean>();
  const spans: { from: Day; to: Day; nights: number }[] = [];
  let last = NaN;
  for (const { day, weight } of nights) {
    const month = monthOf(day);
    let good = homely.get(month);
    if (good === undefined) homely.set(month, (good = isHome(month)));
    if (!good) continue;
    const open = spans[spans.length - 1] as (typeof spans)[number] | undefined;
    // Every month in between has to be one as well.
    let goesOn = open !== undefined;
    for (let m = last + 1; goesOn && m < month; m += 1) goesOn = isHome(m);
    if (open !== undefined && goesOn) {
      open.to = addDays(day, 1);
      open.nights += weight;
    } else spans.push({ from: day, to: addDays(day, 1), nights: weight });
    last = month;
  }
  return spans;
}

/** For the years nobody can say that of: the town they were in or by in the most months of it and of the years
 *  beside it, so that a long holiday isn't home. In their own country, if they were there at all. */
function seenMost(seen: Seen, years: ReadonlySet<number>, country: string | null): ProposedHome[] {
  const towns = new Map<string, { at: Spotted; months: Set<number> }>();
  for (const [day, spots] of seen) {
    for (const spot of spots) {
      const key = `${spot.country}:${spot.town}`;
      let town = towns.get(key);
      if (!town) {
        const at = townSpot(spot) ?? spotAt(spot);
        if (at === null) continue;
        const { town: name, country: of } = spot;
        towns.set(key, (town = { at: { town: name, country: of, at }, months: new Set() }));
      }
      town.months.add(monthOf(day));
    }
  }
  const found: ProposedHome[] = [];
  for (const year of [...years].sort((a, b) => a - b)) {
    const near = [...towns.values()].flatMap(({ at, months }) => {
      const these = [...months].filter((m) => m >= (year - 1) * 12 && m < (year + 2) * 12);
      return these.length === 0 ? [] : [{ at, months: these }];
    });
    const own = near.filter((t) => t.at.country === country);
    const all = (own.length > 0 ? own : near)
      .sort((a, b) => b.months.length - a.months.length)
      .slice(0, 40);
    let best: { at: Spotted; months: number; alone: number } | null = null;
    for (const { at, months } of all) {
      const around = new Set(all.flatMap((t) => (isNear(at, t.at) ? t.months : [])));
      if (around.size < SEEN_LEAST) continue;
      const alone = months.length;
      if (
        best === null ||
        around.size > best.months ||
        (around.size === best.months && alone > best.alone)
      ) {
        best = { at, months: around.size, alone };
      }
    }
    if (best === null) continue;
    const { town, country: of } = best.at;
    const before = found[found.length - 1] as ProposedHome | undefined;
    if (before !== undefined && before.town === town && before.to === `${year - 1}-12-31`) {
      before.to = `${year}-12-31`;
    } else {
      found.push({ town, country: of, from: `${year}-01-01`, to: `${year}-12-31`, nights: 0 });
    }
  }
  return found;
}

/** Where they lived by their nights, the first home first. */
export function proposeHomes(
  nights: Nights,
  seen: Seen,
  country: string | null = null,
): ProposedHome[] {
  const days = [...seen.keys(), ...nights.keys()];
  if (days.length === 0) return [];
  const first = days.reduce((a, b) => (a < b ? a : b));
  const last = days.reduce((a, b) => (a > b ? a : b));
  const known = { first: monthOf(first), last: monthOf(last) };
  const found = clustersOf(nights).flatMap((cluster): ProposedHome[] =>
    spansOf(cluster, known).map((span) => ({
      town: cluster.middle.town,
      country: cluster.middle.country,
      ...span,
    })),
  );
  const years = new Set(days.map((day) => Number(day.slice(0, 4))));
  for (const year of [...years]) {
    const [begins, ends] = [`${year}-01-01`, `${year}-12-31`];
    const lived = found.reduce((n, { from, to }) => {
      const [a, b] = [from > begins ? from : begins, to < ends ? to : ends];
      return Math.max(n, a < b ? daysBetween(a, b) : 0);
    }, 0);
    // The first and the last year may be short ones.
    const [a, b] = [first > begins ? first : begins, last < ends ? last : ends];
    if (lived >= Math.min(LIVED_LEAST, daysBetween(a, b) / 2)) years.delete(year);
  }
  return [...found, ...seenMost(seen, years, country)]
    .map((home): ProposedHome => ({
      ...home,
      nights: Math.round(home.nights),
      from: home.from !== "" && daysBetween(first, home.from) <= EDGE_DAYS ? "" : home.from,
      to: home.to !== "" && daysBetween(home.to, last) <= EDGE_DAYS ? "" : home.to,
    }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : b.nights - a.nights))
    .slice(0, HOMES_MOST);
}

/** The homes there were on a day. Between two, and before the first, it is the ones beside it: somebody on a trip
 *  around the world in between still set out from one and came back to another. */
export function homesOn(homes: readonly Home[], day: Day): readonly Home[] {
  const now = homes.filter(
    ({ from, to }) => (from === "" || from <= day) && (to === "" || day <= to),
  );
  if (now.length > 0) return now;
  const before = homes.filter(({ to }) => to !== "" && to < day);
  const after = homes.filter(({ from }) => from !== "" && from > day);
  const left = before.reduce((a, { to }) => (to > a ? to : a), "");
  const next = after.reduce((a, { from }) => (a === "" || from < a ? from : a), "");
  return [...before.filter(({ to }) => to === left), ...after.filter(({ from }) => from === next)];
}

/** How far somewhere is from the nearest of them, in kilometres: 0 in the town itself. */
export function farFrom(homes: readonly Home[], spot: Spotted): number {
  let least = Infinity;
  for (const home of homes) {
    if (home.town === spot.town && home.country === spot.country) return 0;
    const at = townSpot(home);
    if (at !== null) least = Math.min(least, distance(at, spot.at));
  }
  return least;
}

/** Whether Travel knows where that town is. Without it, nothing is near it or far from it. */
export const isPlaced = (home: Place): boolean => townSpot(home) !== null;

/** What was worked out from days alone, once for as long as they stay the same. */
const byDays = new WeakMap<Seen, { country: string | null; homes: readonly Home[] }>();

/** Where they lived: as they said, or else by the days that are kept. */
export function livedIn(
  said: readonly Home[] | null,
  seen: Seen,
  country: string | null,
): readonly Home[] {
  if (said !== null) return said;
  const have = byDays.get(seen);
  if (have?.country === country) return have.homes;
  const homes = proposeHomes(nightsOf(seen), seen, country);
  byDays.set(seen, { country, homes });
  return homes;
}

// ---- kept --------------------------------------------------------------------------------------------

/** `private-`, so that PM's assistant never sees it. */
export const HOMES_KEY = "private-homes";

export function readHome(raw: unknown): Home | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { town, country, from, to } = raw as Record<string, unknown>;
  if (typeof town !== "string" || town.trim() === "" || town.length > NAME_MOST) return null;
  if (!isCountry(country)) return null;
  const isEnd = (day: unknown): day is Day | "" => day === "" || isDay(day);
  if (!isEnd(from) || !isEnd(to) || (from !== "" && to !== "" && to < from)) return null;
  return { town, country, from, to };
}

/** Null for a person who hasn't said. */
export function readHomes(raw: unknown): Read<readonly Home[] | null> {
  if (raw === null) return { kind: "none" };
  if (typeof raw !== "object" || !("v" in raw) || raw.v !== 1 || !("homes" in raw)) {
    return { kind: "unreadable" };
  }
  // They deleted the days, and this with them.
  if (raw.homes === null) return { kind: "none" };
  if (!Array.isArray(raw.homes) || raw.homes.length > HOMES_MOST) return { kind: "unreadable" };
  const homes = (raw.homes as unknown[]).map(readHome);
  return homes.some((home) => home === null)
    ? { kind: "unreadable" }
    : { kind: "ok", value: homes as Home[] };
}

export const writeHomes = (homes: readonly Home[] | null): unknown => ({
  v: 1,
  homes,
});
