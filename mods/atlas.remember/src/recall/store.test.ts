// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The store over the real bridge to a stand-in for PM: what is kept where, what PM's Focus gets, and that nothing is
// lost when somebody else wrote first.

import { afterEach, beforeEach, expect, it } from "vitest";
import { connectPm } from "../lib/pm";
import { memoryPm, refuse, type Answers, type MemoryPm } from "../testing";
import { createStore, type RememberStore } from "./store";
import { writeDecks, type Shelved } from "./stored";
import { at, date, deck, NOW, point } from "./testing";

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
const seeded = (...decks: unknown[]) => ({ sets: writeDecks(decks as Shelved[]) });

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
  expect(JSON.stringify(kept("sets"))).not.toMatch(/Ada|Bo Guest|Fennel/);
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
  pm.storage.set("sets", {
    value: writeDecks([deck("a", [point("p1", "One", "1")]), deck("b")] as Shelved[]),
    revision: 7,
  });
  store.answer("p1", "back", "knew");
  await pm.quiet();
  expect(kept("sets").items.map(({ id }) => id)).toEqual(["a", "b"]);
  expect(store.get().decks[0].items[0].asks.back?.step).toBe(1);
  expect(store.get().notice).toBe(null);
});

it("moves, stops and brings back one thing by its id, for whoever asks", async () => {
  await start(seeded(deck("a", [point("p1", "One", "1"), point("p2", "Two", "2")])));
  store.move("p1", at(9));
  store.stop("p2", true);
  await pm.quiet();
  expect(onFocus()).toEqual(["One"]);
  store.stop("p2", false);
  store.move("gone", at(9));
  await pm.quiet();
  expect(onFocus()).toEqual(["Two", "One"]);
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
