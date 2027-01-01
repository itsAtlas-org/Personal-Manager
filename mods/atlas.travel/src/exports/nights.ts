// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where somebody spent each night, as well as an export says it. Timeline knows. Photos only hint at it: the last
// one of an evening and the first one of the next morning at one place are a night there, and a gap between two
// days at one place is probably more of the same.

import { townAt, townSpot } from "../places/towns";
import { distance, type Position } from "../places/world";
import { addDays, daysBetween } from "../trips/days";
import type { Day, Place } from "../trips/types";
import type { Moment, Slept } from "./moments";
import type { Seen, Spot } from "./seen";

/** Two towns nearer to each other than this are one place to stay in. */
export const TOGETHER_KM = 20;
/** Days without a sign of anything in the middle of a stay. After more of them nobody knows. */
const SILENT_MOST = 6;
/** In a longer gap between two days at one place they may have been anywhere, but they probably live there. */
const LONG_MOST = 60;
/** Somebody took a photo after the one time, and the next morning one at the same place before the other. */
const EVENING = "18:00";
const MORNING = "12:00";

/** Somewhere on the globe, with the town it is in or by. */
export interface Spotted extends Place {
  at: Position;
}

export interface Night {
  /** Where, or null for on the way. Of a night between two places, the one they came from. */
  at: Spotted | null;
  /** - `sure`: Timeline says it, or photos of that evening and the next morning do.
   *  - `likely`: the days before and after it were both there.
   *  - `between`: they woke up somewhere else, and nobody knows in which of the two they slept.
   *  - `silent`: a long time without a sign of anything, and then they were there again. */
  how: "sure" | "likely" | "between" | "silent";
  /** Where they were the next day, when it is `between`. */
  then?: Spotted;
}

export type Nights = ReadonlyMap<Day, Night>;

export const isSame = (a: Place, b: Place): boolean => a.town === b.town && a.country === b.country;

/** Whether somebody who slept at one of them and then at the other stayed where they were. */
export const isNear = (a: Spotted, b: Spotted): boolean =>
  isSame(a, b) || distance(a.at, b.at) <= TOGETHER_KM;

const names = new Map<string, Place | null>();

/** A spot with its town, or null in the middle of nowhere. */
export function spotted(at: Position): Spotted | null {
  const near = `${at[0].toFixed(2)},${at[1].toFixed(2)}`;
  let place = names.get(near);
  if (place === undefined) {
    const town = townAt(at);
    place = town === null ? null : { town: town.town, country: town.country };
    names.set(near, place);
  }
  return place === null ? null : { ...place, at };
}

/** Where a kept spot is: its own place, or its town's. */
export const spotAt = (spot: Spot): Position | null => spot.at ?? townSpot(spot);

/** The first and the last that is known of one day. */
interface Ends {
  first: Spotted;
  last: Spotted;
  /** `HH:MM`, or "" for a day that is known without its times. */
  begins: string;
  ends: string;
}

/** The town most of a day was in, where only the towns are known. */
function mainOf(spots: readonly Spot[]): Spotted | null {
  // Together, several exact spots of one town outweigh one spot of another.
  const counts = new Map<string, { spot: Spotted; count: number }>();
  for (const spot of spots) {
    const at = spotAt(spot);
    if (at === null) continue;
    const key = `${spot.country}:${spot.town}`;
    const have = counts.get(key);
    if (have) have.count += spot.count;
    else {
      const { town, country, count } = spot;
      counts.set(key, { spot: { town, country, at }, count });
    }
  }
  return (
    [...counts.values()].reduce<{ spot: Spotted; count: number } | null>(
      (best, one) => (best === null || one.count > best.count ? one : best),
      null,
    )?.spot ?? null
  );
}

function endsOf(seen: Seen, moments: readonly Moment[]): Map<Day, Ends> {
  const timed = new Map<Day, { first: Moment; last: Moment }>();
  for (const moment of moments) {
    const { day, time } = moment;
    if (time === undefined) continue;
    const have = timed.get(day);
    if (!have) timed.set(day, { first: moment, last: moment });
    else if (time < (have.first.time ?? "")) have.first = moment;
    else if (time >= (have.last.time ?? "")) have.last = moment;
  }
  const days = new Map<Day, Ends>();
  for (const [day, spots] of seen) {
    const known = timed.get(day);
    const [first, last] = [known && spotted(known.first.at), known && spotted(known.last.at)];
    if (known && first && last) {
      days.set(day, { first, last, begins: known.first.time ?? "", ends: known.last.time ?? "" });
      continue;
    }
    const main = mainOf(spots);
    if (main !== null) days.set(day, { first: main, last: main, begins: "", ends: "" });
  }
  return days;
}

/** Every night that anything is known of. `seen` holds all the days, `moments` and `slept` what the files that were
 *  read just now know better. */
export function nightsOf(
  seen: Seen,
  moments: readonly Moment[] = [],
  slept: readonly Slept[] = [],
): Nights {
  const nights = new Map<Day, Night>();
  for (const { day, at } of slept) {
    const place = at === null ? null : spotted(at);
    if (at === null || place !== null) nights.set(day, { at: place, how: "sure" });
  }
  const days = [...endsOf(seen, moments)].sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [n, [day, { last, ends }]] of days.entries()) {
    const next = days[n + 1] as (typeof days)[number] | undefined;
    if (next === undefined) break;
    const [then, { first, begins }] = next;
    const gap = daysBetween(day, then);
    if (gap > LONG_MOST) continue;
    const stayed = isNear(last, first);
    if (!stayed && gap > SILENT_MOST + 1) continue;
    const isSeen = ends >= EVENING && begins !== "" && begins <= MORNING;
    const how = !stayed
      ? "between"
      : gap > SILENT_MOST + 1
        ? "silent"
        : gap === 1 && isSeen
          ? "sure"
          : "likely";
    for (let night = day; night < then; night = addDays(night, 1)) {
      if (nights.has(night)) continue;
      nights.set(night, stayed ? { at: last, how } : { at: last, how, then: first });
    }
  }
  return new Map([...nights].sort(([a], [b]) => (a < b ? -1 : 1)));
}
