// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { PEOPLE, person, to, typed } from "./testing";
import { YOU, buildGraph, countLabels, findPeople, labelWords, tiesOf } from "./graph";

const ALL = { you: true, names: true };
const ids = (graph: ReturnType<typeof buildGraph>) => graph.dots.map((d) => d.id);

describe("who is on the map", () => {
  it("is everybody with a line, and each typed name on its own", () => {
    const graph = buildGraph(PEOPLE, ALL);
    expect(ids(graph)).toEqual([YOU, "ada", "bea", "cy", "dee", "dee:0", "dee:1"]);
    expect(graph.dots.map((d) => d.ties)).toEqual([1, 2, 2, 1, 2, 1, 1]);
    expect(graph.byId.get("dee:0")).toMatchObject({ name: "Theo", kind: "name", labels: [] });
  });

  it("is one line for two people, with what each record says", () => {
    const graph = buildGraph(PEOPLE, ALL);
    const line = graph.lines.find((l) => l.a === "ada" && l.b === "bea");
    expect(line?.words).toEqual([
      { of: "bea", by: "ada", word: "Sister" },
      { of: "ada", by: "bea", word: "Sister" },
    ]);
    expect(graph.lines).toHaveLength(5);
  });

  it("leaves out you, or the typed names, and whoever is then alone", () => {
    expect(ids(buildGraph(PEOPLE, { you: false, names: true }))).not.toContain(YOU);
    expect(ids(buildGraph(PEOPLE, { you: true, names: false }))).toEqual([YOU, "ada", "bea", "cy"]);
  });

  it("puts your own record in your place", () => {
    const people = [...PEOPLE, person("me", "Me", { me: true, relations: [to("Mum", "dee")] })];
    const graph = buildGraph(people, ALL);
    expect(graph.byId.get("me")?.kind).toBe("you");
    expect(ids(graph)).not.toContain(YOU);
    expect([...(graph.near.get("me") ?? [])].sort()).toEqual(["ada", "dee"]);
    expect(ids(buildGraph(people, { ...ALL, you: false }))).not.toContain("me");
  });

  it("draws no line to somebody PM didn't tell of, to nobody, or to oneself", () => {
    const odd = person("ada", "Ada", {
      relations: [to("x", "gone"), to("x", "ada"), typed("x", " ")],
    });
    expect(buildGraph([odd], ALL)).toMatchObject({ dots: [], lines: [] });
  });
});

it("counts the labels on the map, and gives each a colour that no switch changes", () => {
  const people = [...PEOPLE, person("eve", "Eve", { labels: ["Zoo", "Family"] })];
  const labels = countLabels(people, buildGraph(people, ALL), 2);
  expect(labels).toEqual([
    { label: "Family", count: 2, slot: 0 },
    { label: "Friends/Choir", count: 1, slot: 1 },
  ]);
  const two = [person("a", "A", { toYou: ["friend"], labels: ["Zoo"] }), ...people];
  expect(countLabels(two, buildGraph(two, ALL), 2).map((l) => l.slot)).toEqual([0, 1, undefined]);
  expect(labelWords("Friends/Choir")).toBe("Friends / Choir");
});

it("a card says what the other is, or whose they are when only the other's record has it", () => {
  const graph = buildGraph(PEOPLE, ALL);
  const card = (id: string) =>
    tiesOf(id, graph).map((t) => [t.other.id, t.words.join(), t.wordsOf.join()]);
  expect(card("ada")).toEqual([
    [YOU, "", "Close friend"],
    ["bea", "Sister", ""],
  ]);
  expect(card("cy")).toEqual([["bea", "", "Boss"]]);
  expect(card("dee").map(([, word]) => word)).toEqual(["Son", ""]);
});

it("finds a name by any of its words, whatever its accents", () => {
  const graph = buildGraph(
    [person("z", "Zo\u00eb Example", { toYou: ["friend"] }), ...PEOPLE],
    ALL,
  );
  expect(findPeople("  ", graph)).toBeNull();
  expect([...(findPeople("exam zoe", graph) ?? [])]).toEqual(["z"]);
  expect(findPeople("nobody", graph)?.size).toBe(0);
});
