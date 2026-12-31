// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import { PEOPLE, person, to } from "./testing";
import { buildGraph } from "./graph";
import type { Places } from "./layout";
import { readable, widthOf, wordsOn } from "./room";

const pair = buildGraph(
  [
    person("a", "Ada", { relations: [to("Mum", "b")] }),
    person("b", "Bea", { relations: [to("Daughter", "a")] }),
  ],
  { you: true, names: true },
);
const PLACES: Places = new Map([
  ["a", { x: 0, y: 0 }],
  ["b", { x: 200, y: 0 }],
]);

it("a word stands nearer the one it describes, and a word both have is said once", () => {
  const [line] = pair.lines;
  const at = Object.fromEntries(wordsOn(line, PLACES).map(({ word, x }) => [word, x]));
  expect(at.Mum).toBeGreaterThan(100);
  expect(at.Daughter).toBeLessThan(100);
  const same = { ...line, words: line.words.map((w) => ({ ...w, word: "Cousin" })) };
  expect(wordsOn(same, PLACES).map(({ word, x }) => [word, x])).toEqual([["Cousin", 100]]);
  expect(wordsOn(line, new Map())).toEqual([]);
});

it("names give way where there is no room, the best known last", () => {
  const graph = buildGraph(PEOPLE, { you: true, names: true });
  const close = new Map(graph.dots.map((d, n) => [d.id, { x: n * 30, y: 0 }]));
  const nameOf = (id: string) => graph.byId.get(id)?.name || "You";
  const near = readable(graph, close, 0.2, nameOf).names;
  expect(near.has("you")).toBe(true);
  expect(near.size).toBeLessThan(graph.dots.length);
  expect(readable(graph, close, 6, nameOf).names.size).toBe(graph.dots.length);
});

it("those that aren't dimmed are all named, and a word moves along its line to keep clear of a name", () => {
  const near: Places = new Map([
    ["a", { x: 0, y: 0 }],
    ["b", { x: 0, y: 90 }],
  ]);
  const names = (id: string) => (id === "a" ? "A name that is rather long" : "Bea");
  const { names: named, words } = readable(pair, near, 1, names, {
    dots: new Set(["a", "b"]),
    lines: pair.lines,
  });
  expect(named.size).toBe(2);
  const daughter = words.find(({ word }) => word === "Daughter");
  const plain = wordsOn(pair.lines[0], near).find(({ word }) => word === "Daughter");
  expect(daughter?.y).toBeGreaterThan(plain?.y ?? 1e9);
  expect(readable(pair, near, 1, names, { dots: new Set(["a"]), lines: [] })).toEqual({
    names: new Set(["a"]),
    words: [],
  });
});

it("a Chinese letter takes more room than a Latin one", () => {
  expect(widthOf("\u59d0\u59d0", 10)).toBe(20);
  expect(widthOf("ab", 10)).toBeCloseTo(11);
});
