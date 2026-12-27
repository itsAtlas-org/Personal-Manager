// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which pins stand on the map at each distance. Places too close together to tell apart share one pin, a
// group: so a household is one at any distance, and a town full of people one from far away. A group at one
// step is made of whole groups of the step closer, so that going closer only ever takes groups apart.

import type { Spot } from "../lib/people";
import { CLOSEST_ZOOM, onMap } from "./view";

export interface Pin {
  /** The number of the first place in it. */
  n: number;
  /** The numbers of all of them. */
  members: readonly number[];
  shape: "address" | "now" | "group";
  lng: number;
  lat: number;
}

/** How near, in pixels, two pins may come at PM's usual text size. */
export const CLOSE_PX = 40;
/** The width of the whole world at zoom 0, in pixels. */
const WORLD_PX = 512;

/** A pin, by its place on the flat map: 0 to 1 from west to east and from north to south. */
interface Flat {
  x: number;
  y: number;
  members: readonly number[];
}

const flat = (lng: number, lat: number): { x: number; y: number } => {
  const rad = (onMap(lat) * Math.PI) / 180;
  return { x: (lng + 180) / 360, y: (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 };
};
const lngOf = (x: number): number => x * 360 - 180;
const latOf = (y: number): number => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

/** Join what is within `reach` of each other, first come first served. The world is round: its east side (1) is
 *  as near to its west side (0) as any other place is to the one beside it. */
function join(pins: readonly Flat[], reach: number): Flat[] {
  const cell = (n: number) => Math.floor(n / reach);
  const cells = new Map<string, number[]>();
  pins.forEach(({ x, y }, i) => {
    const key = `${cell(x)} ${cell(y)}`;
    const here = cells.get(key);
    if (here) here.push(i);
    else cells.set(key, [i]);
  });
  const isTaken = new Uint8Array(pins.length);
  const out: Flat[] = [];
  pins.forEach((pin, i) => {
    if (isTaken[i]) return;
    const near: Flat[] = [];
    // Seen from the side it is on, and near an edge also as if it stood past the other one.
    const rounds = pin.x < reach ? [0, 1] : pin.x > 1 - reach ? [0, -1] : [0];
    for (const round of rounds) {
      const x = pin.x + round;
      for (let cx = cell(x) - 1; cx <= cell(x) + 1; cx += 1) {
        for (let cy = cell(pin.y) - 1; cy <= cell(pin.y) + 1; cy += 1) {
          for (const j of cells.get(`${cx} ${cy}`) ?? []) {
            if (isTaken[j] || Math.hypot(pins[j].x - x, pins[j].y - pin.y) > reach) continue;
            isTaken[j] = 1;
            near.push({ ...pins[j], x: pins[j].x - round });
          }
        }
      }
    }
    const members = near.flatMap((one) => one.members);
    const mean = (of: (one: Flat) => number) =>
      near.reduce((sum, one) => sum + of(one) * one.members.length, 0) / members.length;
    const x = mean((one) => one.x);
    out.push({ x: x < 0 ? x + 1 : x > 1 ? x - 1 : x, y: mean((one) => one.y), members });
  });
  return out;
}

/** The pins of `spots`, worked out step by step from the closest view, as far as they are asked for. */
export class Pins {
  private readonly spots = new Map<number, Spot>();
  private readonly steps: Flat[][] = [];
  private readonly closePx: number;

  constructor(spots: readonly Spot[], textScale = 1) {
    this.closePx = CLOSE_PX * textScale;
    const all: Flat[] = [];
    for (const spot of spots) {
      if (!spot.position) continue;
      this.spots.set(spot.n, spot);
      all.push({ ...flat(spot.position.lon, spot.position.lat), members: [spot.n] });
    }
    this.steps[CLOSEST_ZOOM] = join(all, this.reach(CLOSEST_ZOOM));
  }

  private reach(step: number): number {
    return this.closePx / (WORLD_PX * 2 ** step);
  }

  /** The pins for a map that is `step` whole steps in. */
  at(step: number): Pin[] {
    const to = Math.min(CLOSEST_ZOOM, Math.max(0, Math.floor(step)));
    let from = to;
    while (!this.steps[from]) from += 1;
    for (; from > to; from -= 1) {
      this.steps[from - 1] = join(this.steps[from], this.reach(from - 1));
    }
    return this.steps[to].map(({ x, y, members }): Pin => {
      const [n] = members;
      if (members.length > 1) {
        return { n, members, shape: "group", lng: lngOf(x), lat: latOf(y) };
      }
      const { kind, position } = this.spots.get(n) as Spot;
      const { lon, lat } = position as NonNullable<Spot["position"]>;
      return { n, members, shape: kind, lng: lon, lat: onMap(lat) };
    });
  }

  /** The pin that a place is in, on a map that is `step` whole steps in. */
  of(n: number, step: number): Pin | undefined {
    return this.at(step).find(({ members }) => members.includes(n));
  }

  /** The first step after `step` at which these places, now in one pin, are no longer all in it; `most` when they
   *  still are by then. */
  apart(members: readonly number[], step: number, most: number): number {
    for (let next = step + 1; next < most; next += 1) {
      if ((this.of(members[0], next)?.members.length ?? 0) < members.length) return next;
    }
    return most;
  }
}
