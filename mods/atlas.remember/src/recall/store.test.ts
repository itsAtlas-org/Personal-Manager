// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The store over the real bridge to a stand-in for PM: what is kept where, what PM's Focus gets, and that nothing is
// lost when somebody else wrote first.

import { afterEach, beforeEach, expect, it } from "vitest";
import { connectPm } from "../lib/pm";
import { memoryPm, refuse, type Answers, type MemoryPm } from "../testing";
import { createStore, type RememberStore } from "./store";
import { answered } from "./timing";
import { at, date, deck, NOW, point, storedAs } from "./testing";
import { waysOf, type Deck } from "./types";
import type { Thing } from "./things";

let pm: MemoryPm;
let store: RememberStore;
let now: number;
beforeEach(() => void (now = NOW));
afterEach(() => connectPm(null));

const MEETING = {
  uid: "m1@example.com",
  title: "Garden meeting",
  start: new Date(at(4, 10)).toISOString(),
  end: new Date(at(4, 11)).toISOString(),
  allDay: false,
  location: null,
  recurring: false,
};
const ADA = {
  key: "c1",
  name: "Ada Quist",
  facts: [{ kind: "work", label: "", value: "Fennel Bikes", title: "Product lead", on: null }],
};

async function start(seed: Record<string, unknown> = {}, answers: Answers = {}) {
  pm = await memoryPm({
    seed,
    answers: {
      "calendar.agenda": { events: [MEETING] },
      "focus.panel.set": (args: { items: unknown[] }) => ({ count: args.items.length }),
      "assistant.things.set": { orders: [] },
      "ui.pickPeople": { opened: true },
      "ui.pickDocumentText": { opened: true },
      ...answers,
    },
  });
  let n = 0;
  store = createStore({ now: () => now, newId: () => `id${(n += 1)}` });
  await store.start();
  await pm.quiet();
}
const kept = (key: string) => pm.storage.get(key)?.value as { items: Record<string, unknown>[] };
const lastFocus = () => pm.of("focus.panel.set").slice(-1)[0]?.args;
const onFocus = () => (lastFocus() as { items: { text: string }[] }).items.map((l) => l.text);
const seeded = (...decks: Deck[]) => storedAs(decks);

const forMeeting = { start: MEETING.start, allDay: false };
const link = { uid: MEETING.uid, start: MEETING.start };

it("keeps people apart from the rest, under the key PM's assistant doesn't read", async () => {
  await start();
  const id = store.addDeck({ title: "Garden", when: forMeeting, link, keep: false })!;
  store.pickPeople(id);
  store.addPoints(id, [{ front: "Budget", back: "12,000" }]);
  await pm.quiet();
  expect(pm.of("ui.pickPeople")[0].args).toEqual({ event: link });

  // PM sends one press in several parts.
  store.heard("people.picked", { people: [ADA], last: false });
  expect(store.get().decks[0].items).toHaveLength(1);
  store.heard("people.picked", {
    people: [{ ...ADA, key: null, name: "Bo Guest", facts: [] }],
    last: true,
  });
  await pm.quiet();
  expect(store.get().decks[0].items.map((item) => item.kind)).toEqual([
    "person",
    "person",
    "point",
  ]);
  expect(JSON.stringify([kept("sets"), kept("cards-1")])).not.toMatch(/Ada|Bo Guest|Fennel/);
  expect(kept("private-people").items.map(({ name, deck }) => [name, deck])).toEqual([
    ["Ada Quist", id],
    ["Bo Guest", id],
  ]);

  // Everything is there again the next time.
  const before = store.get().decks;
  store = createStore({ now: () => now, newId: () => "x" });
  connectPm(pm.host);
  await store.start();
  expect(store.get().decks).toEqual(before);

  store.removeDeck(id);
  await pm.quiet();
  expect([kept("sets").items, kept("private-people").items]).toEqual([[], []]);
});

it("takes what PM knows now of somebody who is picked again, and keeps what was learnt", async () => {
  await start();
  const id = store.addDeck({ title: "People", when: null, link: null, keep: false })!;
  store.pickPeople(id);
  store.heard("people.picked", { people: [ADA], last: true });
  const [{ id: ada }] = store.get().decks[0].items;
  store.editNote(ada, "Keeps bees");
  store.answer(ada, "who", "knew");
  const facts = [{ ...ADA.facts[0], value: "Otter Press" }];
  store.heard("people.picked", { people: [{ ...ADA, facts }], last: true });
  const [again, ...others] = store.get().decks[0].items;
  expect(others).toEqual([]);
  expect(again).toMatchObject({ id: ada, note: "Keeps bees", facts });
  expect(again.asks.who?.step).toBe(1);
});

it("stores each answer, and tells Focus only when its lines are other ones", async () => {
  await start(seeded(deck("a", [point("p1", "One", "1"), point("p2", "Two", "2")])));
  expect(onFocus()).toEqual(["One", "Two"]);
  store.answer("p1", "back", "knew");
  await pm.quiet();
  expect(onFocus()).toEqual(["Two", "One"]);
  const sent = pm.of("focus.panel.set").length;
  store.editDeck("a", { keep: true });
  await pm.quiet();
  expect(pm.of("focus.panel.set")).toHaveLength(sent);
  store.later("p2", "back");
  await pm.quiet();
  expect(lastFocus()).toMatchObject({
    items: [{ id: "p1:back" }, { id: "p2:back", from: new Date(at(3)).toISOString() }],
  });
});

it("makes an answer again on top of what another window wrote first", async () => {
  await start(seeded(deck("a", [point("p1", "One", "1")])));
  // It answered another question, and made a set.
  const other = point("p2", "Two", "2");
  other.asks.back = answered(other.asks.back!, "knew", NOW);
  const theirs = seeded(deck("a", [point("p1", "One", "1"), other]), deck("b"));
  for (const [key, value] of Object.entries(theirs)) pm.storage.set(key, { value, revision: 7 });
  store.answer("p1", "back", "knew");
  store.editDeck("a", { title: "Mine" });
  await pm.quiet();
  await pm.quiet();
  const asks = () => (pm.storage.get("private-recall-1")?.value as { asks: object }).asks;
  expect(Object.keys(asks()).sort()).toEqual(["p1", "p2"]);
  expect(kept("sets").items.map(({ id, title }) => [id, title])).toEqual([
    ["a", "Mine"],
    ["b", "Set b"],
  ]);
  expect(store.get().decks.map(({ id }) => id)).toEqual(["a", "b"]);
  expect(store.get().decks[0].items[0].asks.back?.step).toBe(1);
  expect(store.get().notice).toBe(null);
});

it("stops and brings back one thing by its id", async () => {
  await start(seeded(deck("a", [point("p1", "One", "1"), point("p2", "Two", "2")])));
  store.stop("p2", true);
  await pm.quiet();
  expect(onFocus()).toEqual(["One"]);
  store.stop("p2", false);
  store.stop("gone", true);
  await pm.quiet();
  expect(onFocus()).toEqual(["One", "Two"]);
});

it("follows an event that moved, for the set and for a day, but never guesses in a series", async () => {
  const then = { start: new Date(at(3, 10)).toISOString(), allDay: false };
  const old = { uid: MEETING.uid, start: then.start };
  const day = date("d1", "Garden meeting", "2027-03-03", { link: old });
  await start(seeded(deck("a", [day], { when: then, link: old })));
  expect(store.get().decks[0]).toMatchObject({
    when: forMeeting,
    link,
    items: [{ on: "2027-03-04", link }],
  });
  await pm.quiet();
  expect(kept("sets").items[0].when).toEqual(forMeeting);

  await start(seeded(deck("a", [], { when: then, link: old })), {
    "calendar.agenda": { events: [{ ...MEETING, recurring: true }] },
  });
  expect(store.get().decks[0].when).toEqual(then);
});

it("works without the calendar, and says why it isn't there", async () => {
  await start({}, { "calendar.agenda": refuse("MOD-2001", "You turned that off.") });
  expect(store.get()).toMatchObject({
    coming: null,
    comingWhy: "You turned that off.",
    notice: null,
  });
  expect(store.addDeck({ title: "Test", when: null, link: null, keep: false })).toBe("id1");
});

it("leaves alone what it can't read", async () => {
  await start({ "private-people": { v: 9 } });
  expect(store.get().locked).toBe(true);
  expect(store.addDeck({ title: "Test", when: null, link: null, keep: false })).toBe(null);
  await pm.quiet();
  expect(pm.methods()).not.toContain("storage.set");
  expect(pm.methods()).not.toContain("focus.panel.set");
});

it("hands over a document for the set that asked, and nothing that nobody asked for", async () => {
  await start(seeded(deck("a")));
  const paper = { key: "k", title: "Notes", text: "# One", cut: false };
  store.heard("document.text", paper);
  expect(store.get().paper).toBe(null);
  store.pickDocument("a");
  store.heard("document.text", paper);
  expect(store.get().paper).toEqual({ deck: "a", title: "Notes", text: "# One", cut: false });
  store.heard("document.text", { title: 4 });
  expect(store.get().notice).toMatch(/couldn't read/);
});

it("puts a day away until the next time", async () => {
  await start(seeded(deck("a", [date("d1", "Fair", "2027-03-06", { yearly: true })])));
  store.saw("d1", "2027-03-06");
  await pm.quiet();
  const items = (lastFocus() as { items: { id: string; from?: string }[] }).items;
  expect(items.find(({ id }) => id === "day:d1")?.from).toBe(
    new Date(2028, 1, 28, 7).toISOString(),
  );
});

const told = () => {
  const args = pm.of("assistant.things.set").slice(-1)[0]?.args as { things: Thing[] };
  return args.things;
};

it("makes what the person said yes to in PM, lists again so that PM knows, and asks no more", async () => {
  let orders: unknown[] = [];
  const points = [point("p1", "One", "1"), point("p2", "Two", "2")];
  await start(seeded(deck("a", points)), {
    "assistant.things.set": () => ({ orders }),
  });
  expect(told().map(({ id, next }) => [id, next])).toEqual([
    ["set:a", "2027-03-02"],
    ["p1", "2027-03-02"],
    ["p2", "2027-03-02"],
  ]);
  const before = pm.of("assistant.things.set").length;

  orders = [
    { id: "p1", next: "2027-03-09" },
    { id: "p2", paused: true },
  ];
  store.heard("assistant.asked", {});
  await pm.quiet();
  const items = store.get().decks[0].items;
  expect(items[0].asks.back?.moved).toBe(at(9));
  expect(items[1].stopped).toBe(true);
  expect(told().find(({ id }) => id === "p1")?.next).toBe("2027-03-09");
  expect(told().find(({ id }) => id === "p2")?.paused).toBe(true);
  expect(JSON.stringify(pm.storage.get("private-recall-1"))).toContain(String(at(9) / 1000));
  // PM's answer is the same once more here, and it is made already: one list to tell, and no end of them.
  expect(pm.of("assistant.things.set")).toHaveLength(before + 2);
});

it("moves a whole set, with the people in it, and takes that back", async () => {
  let orders: unknown[] = [];
  await start({}, { "assistant.things.set": () => ({ orders }) });
  const id = store.addDeck({ title: "Garden", when: null, link: null, keep: false })!;
  store.pickPeople(id);
  store.heard("people.picked", { people: [ADA], last: true });
  store.addPoints(id, [{ front: "One", back: "1" }]);
  const [ada, one] = store.get().decks[0].items;
  // Ada waits already, and the point comes up tomorrow.
  store.answer(one.id, "back", "knew");
  store.later(one.id, "back");
  await pm.quiet();
  const dues = () =>
    store.get().decks[0].items.map((item) => waysOf(item.asks).map(([, { moved }]) => moved));
  const first = dues();

  orders = [{ id: `set:${id}`, next: "2027-03-09" }];
  store.heard("assistant.asked", {});
  await pm.quiet();
  expect(dues()).toEqual([[at(9), at(9)], [at(9)]]);
  expect(JSON.stringify(told())).not.toMatch(/Ada/);
  expect(told().some((thing) => thing.id === ada.id)).toBe(false);

  orders = [{ id: `set:${id}`, next: "2027-03-02" }];
  store.heard("assistant.asked", {});
  await pm.quiet();
  expect(told()[0].next).toBe("2027-03-02");
  expect(dues()[0]).toEqual(first[0]);
  // What is kept is what is shown.
  const shown = store.get().decks;
  store = createStore({ now: () => now, newId: () => "x" });
  connectPm(pm.host);
  orders = [];
  await store.start();
  expect(store.get().decks).toEqual(shown);
});

it("says nothing is done while it can't be stored", async () => {
  const refused = { ...seeded(deck("a", [point("p1", "One", "1")])) };
  await start(refused, {
    "storage.set": refuse("MOD-3002", "That is too much."),
    "assistant.things.set": () => ({ orders: [{ id: "p1", next: "2027-03-09" }] }),
  });
  expect(store.get().notice).toBe("That is too much.");
  expect(told().find(({ id }) => id === "p1")?.next).toBe("2027-03-02");
});
