// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, expect, it } from "vitest";
import { connectPm } from "../lib/pm";
import { cost, flight, memoryPm, stay, trip, type MemoryPm } from "../testing";
import { groups, ideasFor, type Idea } from "./ideas";

let pm: MemoryPm;
beforeEach(async () => {
  pm = await memoryPm();
});
afterEach(() => connectPm(null));

const asking = { online: false, onProgress: () => {}, signal: new AbortController().signal };
const answer = (given: object) =>
  pm.answer("ai.complete", { text: JSON.stringify(given), truncated: false });
const short = (idea: Idea) => [
  idea.is,
  idea.trip.id,
  idea.is === "name" ? idea.name : idea.is === "split" ? idea.before.town : idea.next.id,
];

const two = trip({
  ...{ id: "a", from: "2026-03-01", to: "2026-03-20" },
  stays: [
    stay({ id: "s1", from: "2026-03-01", to: "2026-03-08" }),
    stay({ id: "s2", town: "Oslo", country: "NO", from: "2026-03-08", to: "2026-03-20" }),
  ],
});
const b = trip({ id: "b", from: "2026-04-01", to: "2026-04-03", stays: [stay({ town: "Porto" })] });
const c = trip({ id: "c", from: "2026-04-04", to: "2026-04-09", name: "Easter" });
const d = trip({ id: "d", from: "2026-09-04", to: "2026-09-09", stays: [stay()] });

it("are about trips that are there and can be changed so, one for each", async () => {
  answer({
    names: [
      { trip: 1, name: "For one that is split" },
      { trip: 3, name: "It has a name" },
      { trip: 4, name: "Autumn in\nLisbon" },
      { trip: 9, name: "Nobody" },
    ],
    splits: [
      { trip: 1, before: 2, why: "Another country." },
      { trip: 1, before: 1 },
      { trip: 2, before: 2 },
    ],
    joins: [
      { trip: 3, with: 2, why: "A day apart." },
      { trip: 3, with: 4 },
      { trip: 2, with: 4 },
      { trip: 2, with: 2 },
    ],
  });
  const { ideas, missed } = await ideasFor([d, c, b, two], asking);
  expect(ideas.map(short)).toEqual([
    ["split", "a", "Oslo"],
    ["join", "b", "c"],
    ["name", "d", "Autumn in Lisbon"],
  ]);
  expect(missed).toEqual([]);
});

it("send where and when, and nothing else a trip holds", async () => {
  answer({ names: [] });
  const full = trip({
    ...{ note: "secret note", details: [{ name: "Ship", value: "secret ship" }], kind: "city" },
    stays: [stay({ where: "secret hotel", reference: "SECRET1" })],
    journeys: [flight({ reference: "SECRET2", number: "XY 1" })],
    costs: [cost({ what: "secret cost" })],
    diary: [{ day: "2026-03-04", text: "secret diary" }],
  });
  await ideasFor([full], asking);
  const sent = JSON.stringify(pm.of("ai.complete")[0].args);
  expect(sent).toContain("Lisbon, Portugal 2026-03-03 to 2026-03-10");
  expect(sent).toContain('"only":"this-computer"');
  expect(sent).not.toMatch(/secret|XY 1/i);
});

it("see every two trips in a row together, and say which weren't looked at", async () => {
  const many = Array.from({ length: 20 }, (_, n) =>
    trip({ id: `t${n}`, from: `2026-01-${String(n + 1).padStart(2, "0")}` }),
  );
  const parts = groups(many);
  for (const [n, one] of many.slice(1).entries()) {
    expect(parts.some((part) => part.includes(one) && part.includes(many[n]))).toBe(true);
  }
  let asked = 0;
  pm.answer("ai.complete", () => ({ text: (asked += 1) === 1 ? '{"names": []}' : "no" }));
  const { missed, why } = await ideasFor(many, asking);
  expect(missed).toHaveLength(12);
  expect(why).toMatch(/couldn't be read/);
});
