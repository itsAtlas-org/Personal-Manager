// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Keeps people who have nothing to do with each other from lying across each other's lines. The forces of
// `layout.ts` pull single dots, and can't carry a whole group over a line once it is on the wrong side, which
// is what a new relation between two groups brings about. So here a group moves as one, away from the middle,
// until it is clear of the larger ones.

import type { Graph } from "./graph";
import type { Point } from "./layout";

type Segment = readonly [Point, Point];

/** How near two groups' lines and dots may come: a dot and the name under it. */
export const ROOM = 34;
const STEP = 24;
/** Far enough for any map; a group that is still not clear stays where it got to. */
const MOST_STEPS = 200;

const distance = (p: Point, [a, b]: Segment): number => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const t = length && Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
};
const side = (a: Point, b: Point, p: Point): number =>
  Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));

/** Whether two lines cross, or come nearer to each other than there is room for. */
export function tooNear(one: Segment, two: Segment): boolean {
  const [a, b] = one;
  const [c, d] = two;
  if (
    Math.min(a.x, b.x) - ROOM > Math.max(c.x, d.x) ||
    Math.min(c.x, d.x) - ROOM > Math.max(a.x, b.x)
  )
    return false;
  if (
    Math.min(a.y, b.y) - ROOM > Math.max(c.y, d.y) ||
    Math.min(c.y, d.y) - ROOM > Math.max(a.y, b.y)
  )
    return false;
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
  return Math.min(distance(a, two), distance(b, two), distance(c, one), distance(d, one)) < ROOM;
}

/** The people who are joined, however far round, group by group: the largest first. */
export function groupsOf(graph: Graph): string[][] {
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const { id } of graph.dots) {
    if (seen.has(id)) continue;
    seen.add(id);
    const group = [id];
    for (const at of group)
      for (const next of graph.near.get(at) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          group.push(next);
        }
    groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length);
}

/** Moves the groups clear of each other, one at each step, so that the caller can give the page a turn. */
export function* moveApart(graph: Graph, places: Map<string, Point>): Generator<void> {
  const lines = new Map<string, Segment[]>();
  for (const { a, b } of graph.lines) {
    const [from, to] = [places.get(a), places.get(b)];
    if (!from || !to) continue;
    const some = lines.get(a);
    if (some) some.push([from, to]);
    else lines.set(a, [[from, to]]);
  }
  const placed: Segment[] = [];
  for (const [n, group] of groupsOf(graph).entries()) {
    const dots = group.map((id) => places.get(id)).filter((at) => at !== undefined);
    // The lines hold the same points as the dots do, so moving a dot moves its lines.
    const mine: Segment[] = group.flatMap((id) => lines.get(id) ?? []);
    if (mine.length === 0) mine.push(...dots.map((at): Segment => [at, at]));
    const x = dots.reduce((sum, at) => sum + at.x, 0) / dots.length;
    const y = dots.reduce((sum, at) => sum + at.y, 0) / dots.length;
    const far = Math.hypot(x, y);
    // One that stands right in the middle has no way out of its own: each such group gets another.
    const [dx, dy] = far > 1 ? [x / far, y / far] : [Math.cos(n * 2.4), Math.sin(n * 2.4)];
    for (let step = 0; step < MOST_STEPS; step += 1) {
      if (!mine.some((line) => placed.some((other) => tooNear(line, other)))) break;
      for (const at of dots) {
        at.x += dx * STEP;
        at.y += dy * STEP;
      }
    }
    placed.push(...mine);
    yield;
  }
}
