// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM's assistant is told of, and that a yes is made here exactly as it was asked for.

import { expect, it } from "vitest";
import { dateToIso } from "../../../../src/kit/lib/dateField";
import { at, date, deck, NOW, person, point } from "./testing";
import { carryOut, THINGS_MOST, thingsOf, type Order } from "./things";
import { startOf } from "./timing";
import type { Deck, Item } from "./types";

const TEST = { start: new Date(at(12, 14)).toISOString(), allDay: false };
const link = { uid: "m1@example.com", start: TEST.start };
const due = (item: Item, time: number): Item => ({
  ...item,
  asks: Object.fromEntries(
    Object.entries(item.asks).map(([kind, ask]) => [kind, { ...ask, due: time }]),
  ),
});
const listed = (decks: Deck[], id: string) => thingsOf(decks, NOW).find((t) => t.id === id);
/** What PM sees after it. */
const after = (decks: Deck[], ...orders: Order[]) => carryOut(orders, NOW)(decks);

it("lists the sets, what is in them and its day, and never a person", () => {
  const decks = [
    deck("a", [person("ada"), due(point("p1", "Capital of Peru", "Lima"), at(5))]),
    deck("b", [date("d1", "Passport runs out", "2027-06-01")], { when: TEST }),
    deck("c", [date("d2", "Founding day", "2001-05-04", { yearly: true })], { when: TEST, link }),
  ];
  expect(thingsOf(decks, NOW)).toEqual([
    { id: "set:a", title: "Set a", next: "2027-03-02" },
    { id: "set:b", title: "Set b", on: "2027-03-12" },
    { id: "set:c", title: "Set c", on: "2027-03-12", fixed: true },
    { id: "p1", title: "Capital of Peru", next: "2027-03-05", paused: false },
    { id: "d2", title: "Founding day", on: "2027-05-04", fixed: true, paused: false },
    { id: "d1", title: "Passport runs out", on: "2027-06-01", paused: false },
  ]);
  expect(JSON.stringify(thingsOf(decks, NOW))).not.toMatch(/Ada|Fennel/);
});

it("leaves out what is over, and keeps to what PM takes", () => {
  const over = deck("a", [point("p1", "One", "1")], {
    when: { start: "2027-02-01", allDay: true },
  });
  const passed = deck("b", [date("d1", "Was", "2027-02-01")]);
  expect(thingsOf([over, passed], NOW)).toEqual([
    { id: "set:b", title: "Set b", next: "2027-03-02" },
  ]);
  const many = [1, 2].map((n) =>
    deck(
      `m${n}`,
      Array.from({ length: 300 }, (_, i) => point(`${n}-${i}`, `\u202e${"word ".repeat(80)}`, "x")),
    ),
  );
  const things = thingsOf(many, NOW);
  expect(things).toHaveLength(THINGS_MOST);
  expect(things.every(({ title }) => title.length <= 200 && !title.includes("\u202e"))).toBe(true);
});

it("moves a question to the day, and back", () => {
  const decks = [deck("a", [due(point("p1", "One", "1"), at(5)), point("p2", "Two", "2")])];
  const moved = after(decks, { id: "p1", next: "2027-03-20" });
  expect(listed(moved, "p1")?.next).toBe("2027-03-20");
  expect(listed(moved, "p2")?.next).toBe("2027-03-02");
  // Twice is once.
  expect(after(moved, { id: "p1", next: "2027-03-20" })).toEqual(moved);
  expect(after(moved, { id: "p1", next: "2027-03-05" })).toEqual(decks);
});

it("moves all of a set that has no day: later, sooner, and back as it was", () => {
  const decks = [
    deck("a", [
      due(point("p1", "One", "1"), at(3)),
      due(point("p2", "Two", "2"), at(5)),
      due(point("p3", "Three", "3"), at(20)),
      due(point("p4", "Four", "4", { stopped: true }), at(1)),
      person("ada", { asks: {} }),
    ]),
  ];
  const nexts = (all: Deck[]) => ["p1", "p2", "p3"].map((id) => listed(all, id)?.next?.slice(8));
  // Somebody in it waits since today.
  expect(listed(decks, "set:a")?.next).toBe("2027-03-02");
  const later = after(decks, { id: "set:a", next: "2027-03-10" });
  expect(listed(later, "set:a")?.next).toBe("2027-03-10");
  expect(nexts(later)).toEqual(["10", "10", "20"]);
  expect(after(later, { id: "set:a", next: "2027-03-02" })).toEqual(decks);

  const nobody = [deck("a", decks[0].items.slice(0, 3))];
  const sooner = after(nobody, { id: "set:a", next: "2027-03-02" });
  expect(nexts(sooner)).toEqual(["02", "05", "20"]);
  expect(after(sooner, { id: "set:a", next: "2027-03-03" })).toEqual(nobody);
});

it("moves the day of a set and keeps its time, but not the calendar's", () => {
  const plain = deck("a", [], { when: TEST });
  const [moved] = after([plain], { id: "set:a", on: "2027-03-30" });
  const start = new Date(startOf(moved.when!));
  expect([dateToIso(start), start.getHours()]).toEqual(["2027-03-30", 14]);
  const [allDay] = after([{ ...plain, when: { start: "2027-03-12", allDay: true } }], {
    id: "set:a",
    on: "2027-03-30",
  });
  expect(allDay.when).toEqual({ start: "2027-03-30", allDay: true });
  const linked = deck("a", [], { when: TEST, link });
  expect(after([linked], { id: "set:a", on: "2027-03-30" })).toEqual([linked]);
});

it("moves a day, pauses and goes on, and does nothing with what isn't there or isn't its own", () => {
  const decks = [
    deck("a", [
      date("d1", "Passport runs out", "2027-06-01", { seen: "2027-06-01" }),
      date("d2", "Founding day", "2001-05-04", { yearly: true }),
      point("p1", "One", "1"),
      person("ada"),
    ]),
  ];
  expect(after(decks, { id: "d1", on: "2027-07-01" })[0].items[0]).toMatchObject({
    on: "2027-07-01",
    seen: null,
  });
  const paused = after(decks, { id: "p1", next: "2027-03-20", paused: true });
  expect(listed(paused, "p1")).toMatchObject({ next: "2027-03-20", paused: true });
  expect(listed(after(paused, { id: "p1", paused: false }), "p1")?.paused).toBe(false);
  const nothing: Order[] = [
    { id: "gone", next: "2027-03-20", paused: true },
    { id: "set:gone", next: "2027-03-20" },
    { id: "d2", on: "2027-07-01" },
    { id: "p1", on: "2027-07-01" },
    { id: "ada", next: "2027-07-01" },
  ];
  expect(after(decks, ...nothing)).toEqual(decks);
});
