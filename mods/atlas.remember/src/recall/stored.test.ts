// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is stored reads back as it was, and a value with one odd thing in it is left alone as a whole.

import { describe, expect, it } from "vitest";
import { answered } from "./timing";
import {
  readIndex,
  readKept,
  readLearnt,
  readPeople,
  readSettings,
  writeIndex,
  writeKept,
  writeLearnt,
  writePeople,
  writeSettings,
  type Kept,
  type Placed,
} from "./stored";
import { date, fact, gap, hidden, HOUR, NOW, person, point, steps } from "./testing";
import type { Item } from "./types";

const learnt = point("p1", "Mitosis", "One cell\nbecomes two", { both: true, hook: "Two" });
learnt.asks.back = { ...answered(learnt.asks.back!, "knew", NOW), moved: NOW + HOUR, missed: 3 };
const items = (
  [
    learnt,
    date("d1", "Anna's day", "--02-29", { yearly: true, seen: "2027-02-28" }),
    gap("g1", "Plants give off [[oxygen | a gas]]"),
    steps("s1", "Mitosis", ["Prophase", "Metaphase"]),
    hidden("h1", ["Nucleus", ""]),
    point("p2", "", "Oak", { frontPicture: "pic1" }),
  ] as Item[]
).map((item) => ({ ...item, deck: "a" }) as Kept);
const decks = [
  {
    id: "a",
    title: "Biology",
    when: { start: "2027-03-04", allDay: true },
    link: { uid: "u@example.com", start: "2027-03-04" },
    keep: false,
    perDay: 5,
  },
  { id: "b", title: "Other", when: null, link: null, keep: true, perDay: 20 },
];
const people = [
  {
    ...person("q1", { note: "Keeps bees", facts: [fact("birthday", "", { on: "--05-14" })] }),
    deck: "a",
  },
] as Placed[];

/** As PM keeps it. */
const kept = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

it("reads back what it wrote", () => {
  const index = { parts: 2, decks, old: [] };
  expect(readIndex(kept(writeIndex(index)))).toEqual({ kind: "ok", value: index });
  const bare = items.map((item) => ({ ...item, asks: {} }));
  expect(readKept(kept(writeKept(items)))).toEqual({ kind: "ok", value: bare });
  const all = items.map(({ id, asks }) => ({ id, asks }));
  expect(readLearnt(kept(writeLearnt(all)))).toEqual({ kind: "ok", value: all });
  expect(readPeople(kept(writePeople(people)))).toEqual({ kind: "ok", value: people });
  expect(readIndex(null)).toEqual({ kind: "none" });
  const settings = { choices: true };
  expect(readSettings(kept(writeSettings(settings)))).toEqual({ kind: "ok", value: settings });
  expect(readSettings(null)).toEqual({ kind: "none" });
  expect(readSettings({ v: 1, choices: "yes" })).toEqual({ kind: "unreadable" });
});

it("keeps what was learnt small", () => {
  const all = [{ id: "p1", asks: learnt.asks }];
  expect(JSON.stringify(writeLearnt(all)).length).toBeLessThan(180);
});

it("reads the sets of Remember 1.2 and before, which held everything", () => {
  const iso = (at: number) => new Date(at).toISOString();
  const trace = { stability: 2.5, difficulty: 5, last: iso(NOW) };
  const ask = { step: 1, due: iso(NOW + HOUR), moved: null, trace };
  const base = { id: "p1", by: "person", stopped: false, asks: { back: ask } };
  const old = { ...decks[1], items: [{ kind: "point", ...base, front: "One", back: "1" }] };
  const { perDay: _, ...before } = old;
  void _;
  const read = readIndex({ v: 1, items: [before] });
  expect(read).toMatchObject({
    kind: "ok",
    value: {
      parts: 0,
      decks: [{ id: "b", perDay: 20 }],
      old: [{ id: "p1", deck: "b", both: false, hook: "", frontPicture: null }],
    },
  });
  expect(read.kind === "ok" && read.value.old[0].asks.back).toEqual({
    step: 1,
    due: NOW + HOUR,
    moved: null,
    missed: 0,
    trace: { stability: 2.5, difficulty: 5, last: NOW, first: NOW },
  });
});

describe("one odd thing makes it unreadable", () => {
  type Fields = Record<string, unknown>;
  type Raw = { v: number; items: Fields[] };
  const spoilt = <T>(
    value: unknown,
    spoil: (raw: T) => void,
    read: (raw: unknown) => { kind: string },
  ) => {
    const raw = kept(value) as T;
    spoil(raw);
    return read(raw).kind;
  };

  it.each<[string, (raw: Raw) => void]>([
    ["a later version", (raw) => (raw.v = 3)],
    ["no list", (raw) => ((raw.items as unknown) = {})],
    ["an id twice", (raw) => (raw.items[1].id = "a")],
    ["no title", (raw) => (raw.items[0].title = " ")],
    ["a time that is none", (raw) => (raw.items[0].when = { start: "soon", allDay: false })],
    ["half a part", (raw) => ((raw as unknown as Fields).parts = 1.5)],
    ["no new ones a day", (raw) => (raw.items[0].perDay = 0)],
  ])("of the sets: %s", (_, spoil) => {
    expect(spoilt(writeIndex({ parts: 1, decks, old: [] }), spoil, readIndex)).toBe("unreadable");
  });

  it.each<[string, (raw: Raw) => void]>([
    ["a day that is none", (raw) => (raw.items[1].on = "--02-30")],
    ["a writer it doesn't know", (raw) => (raw.items[0].by = "somebody")],
    ["somebody among the cards", (raw) => (raw.items[0].kind = "person")],
    ["a sentence without a gap", (raw) => (raw.items[2].text = "Plants")],
    ["a box outside its picture", (raw) => ((raw.items[4].boxes as Fields[])[0].x = 2)],
    ["a card with nothing on it", (raw) => (raw.items[5].frontPicture = null)],
  ])("of the cards: %s", (_, spoil) => {
    expect(spoilt(writeKept(items), spoil, readKept)).toBe("unreadable");
  });

  it.each<[string, (raw: { asks: Record<string, Fields> }) => void]>([
    ["a way to ask it doesn't know", (raw) => (raw.asks.p1 = { sing: [0, 0, null, 0] })],
    ["a time that is none", (raw) => (raw.asks.p1 = { back: [0, "soon", null, 0] })],
    ["half of what FSRS needs", (raw) => (raw.asks.p1 = { back: [0, 0, null, 0, 2] })],
  ])("of what was learnt: %s", (_, spoil) => {
    expect(spoilt(writeLearnt(items), spoil, readLearnt)).toBe("unreadable");
  });
});
