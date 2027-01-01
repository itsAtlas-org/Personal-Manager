// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which town a spot on the globe is in, or by. The list comes with the mod, so no spot is sent anywhere to
// be named.

import type { Place } from "../trips/types";
import { fold, townsOfAirports } from "./airports";
import { TOWNS } from "./towns.data";
import { distance, isCountry, type Position } from "./world";

export interface KnownTown extends Place {
  at: Position;
  /** How far from its middle it is still that town, in kilometres. */
  reach: number;
}

/** The furthest a spot is still called by a town: at sea it is by none. */
const FURTHEST_KM = 80;
/** Squares of the globe that are looked in together, in degrees. */
const SQUARE = 1;

let squares: ReadonlyMap<number, readonly KnownTown[]> | null = null;

const square = (x: number, y: number): number => (y + 90) * 1000 + ((x + 540) % 360);

function known(): ReadonlyMap<number, readonly KnownTown[]> {
  if (squares !== null) return squares;
  const found = new Map<number, KnownTown[]>();
  for (const line of TOWNS.split("\n")) {
    const country = line.slice(0, 2);
    if (!isCountry(country)) continue;
    let north = 0;
    for (const entry of line.slice(3).split(";")) {
      const [town, step, east, size] = entry.split(",");
      north += Number(step);
      const at: Position = [Number(east) / 100, north / 100];
      const people = 2 ** (parseInt(size, 36) / 2);
      const here = square(Math.floor(at[0] / SQUARE), Math.floor(at[1] / SQUARE));
      const list = found.get(here);
      const one = { town, country, at, reach: Math.max(1.5, 0.25 * Math.sqrt(people)) };
      if (list) list.push(one);
      else found.set(here, [one]);
    }
  }
  squares = found;
  return found;
}

let spots: ReadonlyMap<string, KnownTown> | null = null;

/** A town on the list. Of two with one name in a country, the larger. */
function onList({ country, town }: Place): KnownTown | null {
  if (spots === null) {
    const found = new Map<string, KnownTown>();
    for (const list of known().values()) {
      for (const one of list) {
        const key = `${one.country}:${one.town}`;
        if ((found.get(key)?.reach ?? 0) < one.reach) found.set(key, one);
      }
    }
    spots = found;
  }
  return spots.get(`${country}:${town}`) ?? null;
}

/** Where it is. */
export const townSpot = (place: Place): Position | null => onList(place)?.at ?? null;

/** How large it is, in the kilometres that it reaches: 0 for one that isn't on the list. */
export const reachOf = (place: Place): number => onList(place)?.reach ?? 0;

/** The largest towns of a country. */
export const largestTowns = (country: string, most: number): Place[] =>
  [...known().values()]
    .flat()
    .filter((t) => t.country === country)
    .sort((a, b) => b.reach - a.reach)
    .slice(0, most)
    .map(({ town }) => ({ town, country }));

let byName: ReadonlyMap<string, readonly KnownTown[]> | null = null;

/** The towns that are called so, in whichever country, the largest first. `words` are folded. A town's name in
 *  its own language ("Roma") is known only where its airport has it. */
export function townsNamed(words: string): readonly Place[] {
  if (byName === null) {
    const found = new Map<string, KnownTown[]>();
    for (const town of [...known().values()].flat()) {
      const name = fold(town.town);
      const list = found.get(name);
      if (list) list.push(town);
      else found.set(name, [town]);
    }
    for (const list of found.values()) list.sort((a, b) => b.reach - a.reach);
    byName = found;
  }
  return byName.get(words) ?? townsOfAirports(words);
}

let folded: readonly { name: string; town: KnownTown }[] | null = null;

/** The towns that begin with these words, the ones that are called so in whole first, and then the larger ones. */
export function townsFrom(words: string, most: number): Place[] {
  if (words.length < 2) return [];
  folded ??= [...known().values()].flat().map((town) => ({ name: fold(town.town), town }));
  return folded
    .filter(({ name }) => name.startsWith(words))
    .sort(
      (a, b) => Number(b.name === words) - Number(a.name === words) || b.town.reach - a.town.reach,
    )
    .slice(0, most)
    .map(({ town: { town, country } }) => ({ town, country }));
}

/** The town of a spot: the largest one it lies in, or else the nearest. */
export function townAt(at: Position): KnownTown | null {
  const all = known();
  const [x, y] = [Math.floor(at[0] / SQUARE), Math.floor(at[1] / SQUARE)];
  // A degree of longitude is short near the poles, so more of them are within reach.
  const wide = Math.min(20, Math.ceil(1 / Math.max(0.05, Math.cos((at[1] * Math.PI) / 180))));
  let inside: KnownTown | null = null;
  let nearest: KnownTown | null = null;
  let least = FURTHEST_KM;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -wide; dx <= wide; dx += 1) {
      for (const town of all.get(square(x + dx, y + dy)) ?? []) {
        const far = distance(at, town.at);
        if (far <= town.reach && (inside === null || town.reach > inside.reach)) inside = town;
        if (far - town.reach < least) {
          least = far - town.reach;
          nearest = town;
        }
      }
    }
  }
  return inside ?? nearest;
}

/** The largest town whose middle is this near to a spot. */
export function largestBy(at: Position, km: number): KnownTown | null {
  const all = known();
  const [x, y] = [Math.floor(at[0] / SQUARE), Math.floor(at[1] / SQUARE)];
  let largest: KnownTown | null = null;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      for (const town of all.get(square(x + dx, y + dy)) ?? []) {
        if (town.reach > (largest?.reach ?? 0) && distance(at, town.at) <= km) largest = town;
      }
    }
  }
  return largest;
}
