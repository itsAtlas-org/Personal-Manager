// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import type { RelatedPerson } from "../../../../src/kit/relationData";
import { groupsOf, moveApart, tooNear } from "./apart";
import { buildGraph, type Graph } from "./graph";
import { layOut, type Places, type Point } from "./layout";
import { person, to } from "./testing";

const graphOf = (people: RelatedPerson[]) => buildGraph(people, { you: true, names: true });

/** How many pairs of lines from different groups lie across each other. */
function clashes(graph: Graph, places: Places): number {
  const group = new Map(groupsOf(graph).flatMap((ids, n) => ids.map((id) => [id, n] as const)));
  const at = (id: string) => places.get(id) as Point;
  let count = 0;
  graph.lines.forEach((one, n) => {
    for (const two of graph.lines.slice(n + 1))
      if (group.get(one.a) !== group.get(two.a))
        count += tooNear([at(one.a), at(one.b)], [at(two.a), at(two.b)]) ? 1 : 0;
  });
  return count;
}

const PAIRS = graphOf([
  person("a", "Ada", { relations: [to("sister", "b")] }),
  person("b", "Bea", { relations: [to("boss", "c")] }),
  person("c", "Cy"),
  person("d", "Dee", { relations: [to("son", "e")] }),
  person("e", "Eve"),
]);

const apart = (places: Map<string, Point>) => Array.from(moveApart(PAIRS, places));

it("finds who belongs together, the largest group first", () => {
  expect(groupsOf(PAIRS).map((ids) => [...ids].sort())).toEqual([
    ["a", "b", "c"],
    ["d", "e"],
  ]);
});

it("moves a small group off the lines of a larger one, and as one", () => {
  const places = new Map<string, Point>([
    ["a", { x: -100, y: 0 }],
    ["b", { x: 0, y: 0 }],
    ["c", { x: 100, y: 0 }],
    ["d", { x: 40, y: -50 }],
    ["e", { x: 40, y: 60 }],
  ]);
  expect(clashes(PAIRS, places)).toBe(1);
  apart(places);
  expect(clashes(PAIRS, places)).toBe(0);
  expect([places.get("a"), places.get("c")]).toEqual([
    { x: -100, y: 0 },
    { x: 100, y: 0 },
  ]);
  const [d, e] = [places.get("d") as Point, places.get("e") as Point];
  expect(e.x - d.x).toBeCloseTo(0);
  expect(e.y - d.y).toBeCloseTo(110);
});

it("gets a group out that stands right in the middle, and leaves clear ones alone", () => {
  const places = new Map<string, Point>([
    ["a", { x: -100, y: 0 }],
    ["b", { x: 0, y: 0 }],
    ["c", { x: 100, y: 0 }],
    ["d", { x: 0, y: -50 }],
    ["e", { x: 0, y: 50 }],
  ]);
  apart(places);
  expect(clashes(PAIRS, places)).toBe(0);
  const now = structuredClone(places);
  apart(places);
  expect(places).toEqual(now);
});

it("a new relation between two groups leaves the other groups clear of it", () => {
  const people = Array.from({ length: 24 }, (_, n) =>
    person(`p${n}`, `Person ${n}`, n % 3 ? { relations: [to("friend", `p${n - (n % 3)}`)] } : {}),
  );
  const settle = (graph: Graph, before: Places) => {
    let places: Places = before;
    layOut(
      graph,
      before,
      (done) => (places = done),
      () => 0,
    );
    return places;
  };
  const first = graphOf(people);
  const before = settle(first, new Map());
  expect(clashes(first, before)).toBe(0);
  for (const other of ["p9", "p12", "p15", "p21"]) {
    const joined = graphOf(
      people.map((one) =>
        one.person === "p0" ? { ...one, relations: [to("cousin", other)] } : one,
      ),
    );
    expect(clashes(joined, settle(joined, before)), other).toBe(0);
  }
});
