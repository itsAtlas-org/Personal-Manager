// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where each dot stands: a force layout (d3-force, as the Document Map's "by project"), worked out a little at
// a time so that a large address book never holds the page up. The same people give the same map: the dots
// begin in a fixed spiral, and one that was there before begins where it stood, so a small change to the
// address book is a small change to the map.

import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationNodeDatum,
} from "d3-force";
import { moveApart } from "./apart";
import type { Graph } from "./graph";

export interface Point {
  x: number;
  y: number;
}
export type Places = ReadonlyMap<string, Point>;

/** A dot's radius: larger the more people somebody is joined to. */
export const radiusOf = (ties: number): number => 7 + Math.min(8, Math.sqrt(ties) * 1.6);

const TICKS = 320;
/** How long one go may take before the page gets a turn. */
const SLICE_MS = 12;

interface Node extends SimulationNodeDatum {
  id: string;
  r: number;
}

function simulationOf(graph: Graph, before: Places) {
  const nodes: Node[] = graph.dots.map(({ id, ties }) => ({
    id,
    r: radiusOf(ties),
    ...before.get(id),
  }));
  // Somebody new begins beside whom they know, and not in the middle of everybody.
  if (before.size > 0) {
    nodes.forEach((node, n) => {
      if (node.x !== undefined) return;
      const known = [...(graph.near.get(node.id) ?? [])].map((id) => before.get(id)).find(Boolean);
      if (known) {
        node.x = known.x + 20 * Math.cos(n);
        node.y = known.y + 20 * Math.sin(n);
      }
    });
  }
  const links = graph.lines.map(({ a, b, you }) => ({ source: a, target: b, you }));
  const sim = forceSimulation(nodes)
    .force(
      "link",
      forceLink<Node, (typeof links)[number] & { index?: number }>(links as never)
        .id((node) => node.id)
        // Room for a name under each end and a word between.
        .distance((link) => ((link as { you?: boolean }).you ? 130 : 90)),
    )
    .force("charge", forceManyBody().strength(-320).distanceMax(500))
    // Wider than the dot, for the name that stands under it.
    .force(
      "collide",
      forceCollide<Node>().radius((node) => node.r + 14),
    )
    .force("x", forceX(0).strength(0.08))
    .force("y", forceY(0).strength(0.11))
    .stop();
  if (before.size > 0) sim.alpha(0.3);
  return { sim, nodes };
}

/** Works out the places and hands them to `done`. What it returns calls it off. */
export function layOut(
  graph: Graph,
  before: Places,
  done: (places: Places) => void,
  now: () => number = () => performance.now(),
  later: (go: () => void) => void = (go) => void setTimeout(go, 0),
): () => void {
  const { sim, nodes } = simulationOf(graph, before);
  let left = TICKS;
  let off = false;
  let places: Map<string, Point> | null = null;
  let apart: Generator<void> | null = null;
  const go = () => {
    if (off) return;
    const until = now() + SLICE_MS;
    while (left > 0) {
      sim.tick();
      left -= 1;
      if (now() >= until) break;
    }
    if (left > 0) return later(go);
    places ??= new Map(nodes.map(({ id, x = 0, y = 0 }) => [id, { x, y }]));
    apart ??= moveApart(graph, places);
    while (!apart.next().done) if (now() >= until) return later(go);
    done(places);
  };
  go();
  return () => {
    off = true;
  };
}
