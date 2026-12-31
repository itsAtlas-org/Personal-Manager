// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, expect, it } from "vitest";
import errorRs from "../../../../src-tauri/src/mods/api/error.rs?raw";
import { CODE, PmError, connectPm, openContact, readEverybody, type Everybody } from "../lib/pm";
import { memoryPm, refuse } from "../testing";
import { PEOPLE, person } from "./testing";
import { createMapStore, readSettings } from "./store";

afterEach(() => connectPm(null));

it("knows PM's codes by their numbers", () => {
  expect(errorRs).toContain(`Self::NotGranted => "${CODE.permissionOff}"`);
  expect(errorRs).toContain(`Self::RateLimited => "${CODE.tooFast}"`);
});

it("reads every page, each person once, and waits when PM says it is too fast", async () => {
  let asked = 0;
  const pages: Record<string, unknown> = {
    first: { people: PEOPLE.slice(0, 2), next: "x", others: 3 },
    x: { people: PEOPLE.slice(1), next: null, others: 3 },
  };
  const pm = await memoryPm({
    answers: {
      "people.relations": ({ cursor = "first" }: { cursor?: string }) => {
        asked += 1;
        return asked === 2 ? refuse(CODE.tooFast) : pages[cursor];
      },
    },
  });
  const waits: number[] = [];
  const all = readEverybody(async (ms) => void waits.push(ms));
  await pm.quiet();
  expect(await all).toEqual({ people: PEOPLE, others: 3 });
  expect(waits).toEqual([1000]);
  expect(pm.of("people.relations").map((c) => c.args)).toEqual([
    {},
    { cursor: "x" },
    { cursor: "x" },
  ]);
});

it("ends on a list that leads back to itself and on an answer it can't read", async () => {
  const pm = await memoryPm({
    answers: { "people.relations": { people: [], next: "x", others: 0 }, "ui.openContact": {} },
  });
  const both = Promise.allSettled([readEverybody(), openContact("ada")]);
  await pm.quiet();
  for (const end of await both) expect(end).toMatchObject({ status: "rejected" });
  expect(pm.of("people.relations")).toHaveLength(2);
});

it("a change while PM answers is one more question, not a second at once", async () => {
  const answers: ((all: Everybody) => void)[] = [];
  const store = createMapStore(() => new Promise((done) => answers.push(done)));
  const all = store.refresh();
  void store.refresh();
  void store.refresh();
  expect(answers).toHaveLength(1);
  answers[0]({ people: [], others: 1 });
  await expect.poll(() => answers.length).toBe(2);
  answers[1]({ people: [person("a", "Ada")], others: 0 });
  await all;
  expect(answers).toHaveLength(2);
  expect(store.get().people).toHaveLength(1);
});

it("keeps the last map when PM fails once, and nobody once it isn't allowed", async () => {
  const outcomes: (() => Promise<Everybody>)[] = [
    async () => ({ people: PEOPLE, others: 2 }),
    () => Promise.reject(new PmError("PM is busy.")),
    () => Promise.reject(new PmError("No.", CODE.permissionOff)),
  ];
  const store = createMapStore(() => (outcomes.shift() as () => Promise<Everybody>)());
  await store.refresh();
  await store.refresh();
  expect(store.get()).toMatchObject({ people: PEOPLE, problem: { text: "PM is busy." } });
  await store.refresh();
  expect(store.get()).toMatchObject({ people: null, others: 0, problem: { permission: true } });
});

it("reads the switches from anything", () => {
  const first = { you: true, names: true, as: "map" };
  expect([null, 3, "x", { you: 1, as: "globe" }].map(readSettings)).toEqual(Array(4).fill(first));
  expect(readSettings({ you: false, names: false, as: "list", more: 1 })).toEqual({
    you: false,
    names: false,
    as: "list",
  });
});
