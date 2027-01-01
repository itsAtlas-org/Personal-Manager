// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The shapes of the countries, and of their regions, as rings on a flat map, unpacked from the data that comes with
// the mod.

import type { Position } from "../places/world";
import { flat, type Spot } from "./flat";

/** A ring's points one after the other: x, y, x, y. It closes by itself. */
export type Ring = Float64Array;

export interface Shape {
  code: string;
  rings: readonly Ring[];
  /** Left, top, right and bottom. */
  box: readonly [number, number, number, number];
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VALUES: ReadonlyMap<string, number> = new Map([...LETTERS].map((letter, n) => [letter, n]));

/** Whole numbers, each in letters of five bits, the lowest first, with the sign in the last bit. */
function numbers(text: string): number[] {
  const found: number[] = [];
  let value = 0;
  let shift = 0;
  for (const letter of text) {
    const bits = VALUES.get(letter) ?? 0;
    value |= (bits & 31) << shift;
    shift += 5;
    if (bits & 32) continue;
    found.push(value & 1 ? ~(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return found;
}

/** Steps in a degree. */
const STEPS = 200;

const linesOf = (text: string): Spot[][] =>
  text.split(" ").map((line) => {
    const steps = numbers(line);
    const points: Spot[] = [];
    let [east, north] = [0, 0];
    for (let n = 0; n < steps.length; n += 2) {
      east += steps[n];
      north += steps[n + 1];
      points.push(flat([east / STEPS, north / STEPS]));
    }
    return points;
  });

function ringOf(lines: readonly Spot[][], text: string): Ring {
  const points: number[] = [];
  for (const n of numbers(text)) {
    const line = n < 0 ? [...lines[~n]].reverse() : lines[n];
    // A line begins where the one before it ended.
    for (const [x, y] of points.length === 0 ? line : line.slice(1)) points.push(x, y);
  }
  return Float64Array.from(points);
}

function shapeOf(code: string, rings: readonly Ring[]): Shape {
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    for (let n = 0; n < ring.length; n += 2) {
      box[0] = Math.min(box[0], ring[n]);
      box[1] = Math.min(box[1], ring[n + 1]);
      box[2] = Math.max(box[2], ring[n]);
      box[3] = Math.max(box[3], ring[n + 1]);
    }
  }
  return { code, rings, box };
}

/** Shapes from their lines, and from which of those each has. */
export function shapesOf(lines: string, of: readonly { code: string; rings: string }[]): Shape[] {
  const all = linesOf(lines);
  return of.map(({ code, rings }) =>
    shapeOf(
      code,
      rings.split(",").map((ring) => ringOf(all, ring)),
    ),
  );
}

/** Whether a spot of the flat map is in a shape. */
export function isInside({ rings, box }: Shape, [x, y]: Spot): boolean {
  if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) return false;
  let inside = false;
  for (const ring of rings) {
    for (let n = 0, m = ring.length - 2; n < ring.length; m = n, n += 2) {
      const [x1, y1, x2, y2] = [ring[n], ring[n + 1], ring[m], ring[m + 1]];
      if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) inside = !inside;
    }
  }
  return inside;
}

/** How far a spot is from the nearest corner of a shape, on the flat map. */
function farFrom({ rings }: Shape, [x, y]: Spot): number {
  let least = Infinity;
  for (const ring of rings) {
    for (let n = 0; n < ring.length; n += 2) {
      least = Math.min(least, Math.hypot(ring[n] - x, ring[n + 1] - y));
    }
  }
  return least;
}

/** On a coast that was simplified, a town can lie just outside: this much of the map's width is near, some 40 km. */
const NEAR = 0.0015;

/** The shape that a place is in, or else the nearest one, or null for none that is near. */
export function shapeAt<S extends Shape>(shapes: readonly S[], at: Position): S | null {
  const spot = flat(at);
  const inside = shapes.find((shape) => isInside(shape, spot));
  if (inside) return inside;
  let [best, least]: [S | null, number] = [null, NEAR];
  for (const shape of shapes) {
    const [left, top, right, bottom] = shape.box;
    if (spot[0] < left - NEAR || spot[0] > right + NEAR) continue;
    if (spot[1] < top - NEAR || spot[1] > bottom + NEAR) continue;
    const far = farFrom(shape, spot);
    if (far < least) [best, least] = [shape, far];
  }
  return best;
}
