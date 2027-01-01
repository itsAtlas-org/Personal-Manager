// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is stored reads back as it was, and a value with one odd thing in it is left alone as a whole.

import { describe, expect, it } from "vitest";
import { answered } from "./timing";
import {
  readDecks,
  readPeople,
  readSettings,
  writeDecks,
  writePeople,
  writeSettings,
  type Placed,
  type Shelved,
} from "./stored";
import { date, deck, fact, HOUR, NOW, person, point } from "./testing";

const learnt = point("p1", "Mitosis", "One cell\nbecomes two");
learnt.asks.back = { ...answered(learnt.asks.back!, "knew", NOW), moved: NOW + HOUR };
const sets = [
  deck("a", [learnt, date("d1", "Anna's day", "--02-29", { yearly: true, seen: "2027-02-28" })], {
    when: { start: "2027-03-04", allDay: true },
    link: { uid: "u@example.com", start: "2027-03-04" },
  }),
  deck("b"),
] as Shelved[];
const people = [
  {
    ...person("q1", { note: "Keeps bees", facts: [fact("birthday", "", { on: "--05-14" })] }),
    deck: "a",
  },
] as Placed[];

/** As PM keeps it. */
const kept = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

it("reads back what it wrote", () => {
  expect(readDecks(kept(writeDecks(sets)))).toEqual({ kind: "ok", value: sets });
  expect(readPeople(kept(writePeople(people)))).toEqual({ kind: "ok", value: people });
  expect(readDecks(null)).toEqual({ kind: "none" });
  const settings = { choices: true };
  expect(readSettings(kept(writeSettings(settings)))).toEqual({ kind: "ok", value: settings });
  expect(readSettings(null)).toEqual({ kind: "none" });
  expect(readSettings({ v: 1, choices: "yes" })).toEqual({ kind: "unreadable" });
});

it("stores times as words, which PM's assistant can read", () => {
  expect(JSON.stringify(writeDecks(sets))).toContain(
    `"due":"${new Date(NOW + 4 * HOUR).toISOString()}"`,
  );
});

describe("one odd thing makes it unreadable", () => {
  type Raw = { v: number; items: Record<string, unknown>[] };
  const spoilt = (spoil: (raw: Raw) => void) => {
    const raw = kept(writeDecks(sets)) as Raw;
    spoil(raw);
    return readDecks(raw).kind;
  };
  const item = (raw: Raw, n: number) => (raw.items[0].items as Record<string, unknown>[])[n];

  it.each<[string, (raw: Raw) => void]>([
    ["a later version", (raw) => (raw.v = 2)],
    ["no list", (raw) => ((raw.items as unknown) = {})],
    ["an id twice", (raw) => (raw.items[1].id = "a")],
    ["no title", (raw) => (raw.items[0].title = " ")],
    ["a time that is none", (raw) => (raw.items[0].when = { start: "soon", allDay: false })],
    ["a day that is none", (raw) => (item(raw, 1).on = "--02-30")],
    ["a writer it doesn't know", (raw) => (item(raw, 0).by = "somebody")],
    ["a way to ask it doesn't know", (raw) => (item(raw, 0).asks = { sing: {} })],
    ["somebody among the sets", (raw) => (item(raw, 0).kind = "person")],
  ])("%s", (_, spoil) => {
    expect(spoilt(spoil)).toBe("unreadable");
  });
});
