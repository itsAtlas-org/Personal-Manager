// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sets in PM's storage: in parts that stay small, written only where something changed, and never at the cost of what
// another window wrote.

import { afterEach, expect, it } from "vitest";
import { connectPm } from "../lib/pm";
import { memoryPm, refuse, type MemoryPm } from "../testing";
import { PART } from "./keep";
import { createStore, type RememberStore } from "./store";
import { gap, deck, NOW, point, storedAs } from "./testing";
import type { Deck } from "./types";

afterEach(() => connectPm(null));

const ANSWERS = {
  "calendar.agenda": { events: [] },
  "focus.panel.set": { count: 0 },
  "assistant.things.set": { orders: [] },
};
async function open(seed: Record<string, unknown>): Promise<[MemoryPm, RememberStore]> {
  const pm = await memoryPm({ seed, answers: ANSWERS });
  let n = 0;
  const store = createStore({ now: () => NOW, newId: () => `new${(n += 1)}` });
  await store.start();
  await store.idle();
  return [pm, store];
}
/** The same storage, opened by another page. */
async function again(pm: MemoryPm): Promise<readonly Deck[]> {
  connectPm(null);
  const seed = Object.fromEntries(Array.from(pm.storage, ([key, { value }]) => [key, value]));
  const [, store] = await open(seed);
  return store.get().decks;
}
const keysSet = (pm: MemoryPm): string[] =>
  pm.of("storage.set").map(({ args }) => (args as { key: string }).key);

const card = (n: number) => ({
  draft: {
    kind: "point" as const,
    front: `Question ${n}`,
    back: `Answer ${n}`,
    both: false,
    hook: "",
    place: "",
    frontPicture: null,
    backPicture: null,
  },
  stopped: false,
  asks: {},
});

it("spreads a big deck over parts, and reads it back as it was", async () => {
  const [pm, store] = await open({});
  const many = PART.items * 2 + 5;
  const taken = store.bring([
    { title: "Big", cards: Array.from({ length: many }, (_, n) => card(n)) },
  ]);
  expect(taken).toBe(many);
  await store.idle();
  expect([...pm.storage.keys()].sort()).toEqual(
    // Nothing was learnt yet, so there is nothing of that to keep.
    ["cards-1", "cards-2", "cards-3", "sets"],
  );
  const decks = await again(pm);
  expect(decks).toEqual(store.get().decks);
  expect(decks[0].items.map((item) => item.kind === "point" && item.front)).toEqual(
    Array.from({ length: many }, (_, n) => `Question ${n}`),
  );
});

it("writes with an answer only what was learnt, in the one part it is in", async () => {
  const cards = [point("p1", "a", "b"), gap("g1", "[[x]] and [[y]]")];
  const [pm, store] = await open(storedAs([deck("d", cards)]));
  store.answer("g1", "gap-2", "knew");
  await store.idle();
  expect(keysSet(pm)).toEqual(["private-recall-1"]);
  expect(JSON.stringify(pm.storage.get("private-recall-1")?.value)).not.toContain("p1");
  expect(await again(pm)).toEqual(store.get().decks);
});

it("takes what was kept before there were parts, and keeps it in them from then on", async () => {
  const ask = { step: 1, due: new Date(NOW).toISOString(), moved: null, trace: null };
  const old = {
    v: 1,
    items: [
      {
        id: "d",
        title: "Biology",
        when: null,
        link: null,
        keep: false,
        items: [
          {
            id: "p1",
            kind: "point",
            by: "person",
            stopped: false,
            asks: { back: ask },
            front: "a",
            back: "b",
          },
        ],
      },
    ],
  };
  const [pm, store] = await open({ sets: old });
  expect(store.get()).toMatchObject({ locked: false, decks: [{ items: [{ front: "a" }] }] });
  expect(pm.storage.get("sets")?.value).toMatchObject({ v: 2, parts: 1 });
  expect(await again(pm)).toEqual(store.get().decks);
});

it("keeps what another window wrote meanwhile, in the same part and in a new one", async () => {
  const [pm, store] = await open(storedAs([deck("d", [point("p1", "a", "b")])]));
  const theirs = storedAs([
    deck("d", [point("p1", "a", "b"), point("p2", "theirs", "x")]),
    deck("e"),
  ]);
  const other = storedAs([deck("e", [point("p3", "further", "y")])]);
  pm.storage.set("cards-1", { value: theirs["cards-1"], revision: 2 });
  pm.storage.set("cards-2", { value: other["cards-1"], revision: 1 });
  pm.storage.set("sets", { value: { ...(theirs.sets as object), parts: 2 }, revision: 2 });
  store.addPoints("d", [{ front: "mine", back: "z" }]);
  store.editDeck("d", { title: "Renamed" });
  await store.idle();
  await pm.quiet();
  const fronts = (decks: readonly Deck[]) =>
    decks.map(({ title, items }) => [
      title,
      ...items.map((one) => one.kind === "point" && one.front),
    ]);
  const all = [
    ["Renamed", "a", "theirs", "mine"],
    ["Set e", "further"],
  ];
  expect(fronts(store.get().decks)).toEqual(all);
  expect(fronts(await again(pm))).toEqual(all);
});

it("locks everything when one part can't be read, and writes nothing", async () => {
  const seed = storedAs([deck("d", [point("p1", "a", "b")])]);
  const [pm, store] = await open({ ...seed, "private-recall-1": { v: 9 } });
  expect(store.get()).toMatchObject({ locked: true, decks: [] });
  store.addPoints(null, [{ front: "c", back: "d" }]);
  await store.idle();
  expect(pm.of("storage.set")).toEqual([]);
});

it("says so and shows what is kept when PM takes no more", async () => {
  const [pm, store] = await open(storedAs([deck("d", [point("p1", "a", "b")])]));
  pm.answer("storage.set", refuse("MOD-4002", "There is no room left for this mod."));
  store.addPoints("d", [{ front: "c", back: "d" }]);
  await store.idle();
  await pm.quiet();
  expect(store.get().notice).toBe("There is no room left for this mod.");
  expect(store.get().decks[0].items.map(({ id }) => id)).toEqual(["p1"]);
});

it("leaves out what couldn't be read again, and adds to a set of the same name", async () => {
  const [, store] = await open(storedAs([deck("d", [], { title: "Big" })]));
  const bad = { ...card(1), draft: { ...card(1).draft, front: "\u200b" } };
  expect(store.bring([{ title: "Big", cards: [card(1), bad] }])).toBe(1);
  expect(store.get().decks).toMatchObject([{ id: "d", items: [{ front: "Question 1" }] }]);
});
