// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Travel's own file: written, read back, and what is said about one that somebody else wrote.

import { describe, expect, it } from "vitest";
import { asDraft, at, cost, flight, stay, trip } from "../testing";
import type { TripInFile } from "../trips/types";
import { FORMAT, isOwnFile, notThere, readOwn, writeOwn } from "./ownFile";

const MOST = 1_000_000;
const parse = (text: string) => JSON.parse(text) as Record<string, unknown>;
const read = (...trips: unknown[]) => readOwn({ format: FORMAT, version: 1, trips });
const only = (raw: unknown): TripInFile => {
  const file = read(raw);
  expect(file?.faults).toEqual([]);
  return file?.trips[0] as TripInFile;
};
const why = (raw: unknown): readonly string[] => read(raw)?.faults[0]?.why ?? [];
/** Without the ids of what is in it, which are given anew, and without its picture, which isn't in the file. */
const bare = ({ cover, ...t }: TripInFile & { cover?: string }) => ({
  ...(void cover, t),
  stays: t.stays.map(asDraft),
  journeys: t.journeys.map(asDraft),
  costs: t.costs.map(asDraft),
  todos: t.todos.map(asDraft),
});

const full = trip({
  ...{ name: "Fjords", kind: "cruise", people: 2, note: "Rain.\n\nMore rain." },
  details: [{ name: "Ship", value: "Example Star" }],
  stays: [stay({ where: "Example Inn", reference: "R1" })],
  journeys: [flight({ number: "XY 1", time: "09:40", reference: "R2" })],
  costs: [cost(), cost({ id: "c2", amount: 3000, currency: "JPY", what: "" })],
  papers: [{ key: "0f".repeat(16), title: "Ticket" }],
  budget: { amount: 50000, currency: "EUR" },
  diary: [{ day: "2026-03-04", text: "Rain.\n\nMore rain." }],
  todos: [
    { id: "d1", text: "Plug adapter", done: true },
    { id: "d2", text: "Book the tram", done: false },
  ],
  cover: "c9",
});

describe("a file of Travel's own", () => {
  it("has everything a trip holds", () => {
    const month = trip({
      ...{ id: "t2", known: "month", from: "2009-05-01", to: "2009-06-30" },
      stays: [stay({ from: "", to: "" })],
      journeys: [flight({ day: "" })],
    });
    const none = trip({ id: "t3", known: "none", from: "", to: "", name: "Long ago" });
    const [text, ...more] = writeOwn([full, month, none], MOST);
    expect(more).toEqual([]);
    expect(isOwnFile(parse(text))).toBe(true);
    const file = readOwn(parse(text));
    expect(file?.faults).toEqual([]);
    expect(file?.trips.map(bare)).toEqual([full, month, none].map(bare));
    expect(text).toContain('"amount": 129.5');
    expect(text).toContain('"from": "2009-05"');
  });

  it("is several when one would be too large for a call", () => {
    const trips = Array.from({ length: 5 }, (_, n) => ({ ...full, id: `t${n}` }));
    const files = writeOwn(trips, 3000);
    expect(files.length).toBeGreaterThan(1);
    const ids = files.flatMap((text) => readOwn(parse(text))?.trips.map((t) => t.id) ?? []);
    expect(ids).toEqual(trips.map((t) => t.id));
  });

  it("of a newer Travel, or without a list, isn't read", () => {
    expect(readOwn({ format: FORMAT, version: 2, trips: [] })).toBeNull();
    expect(readOwn({ format: FORMAT, version: 1 })).toBeNull();
    expect(isOwnFile({ version: 1, trips: [] })).toBe(false);
  });
});

describe("a file somebody wrote", () => {
  it("can say a country by its name and an airport by its letters", () => {
    const found = only({
      from: "2019-05-03",
      to: "2019-05-10",
      places: [{ town: "Bergen", country: "Norway" }],
      journeys: [{ by: "flight", day: "2019-05-03", from: "lhr", to: { airport: "BGO" } }],
      costs: [{ amount: 99.99, currency: "eur" }],
    });
    expect(found.stays[0]).toMatchObject({ country: "NO", from: "2019-05-03", to: "2019-05-10" });
    expect(found.journeys[0]).toMatchObject({ from: at("LHR"), to: at("BGO") });
    expect(found.costs[0]).toMatchObject({ category: "other", amount: 9999, currency: "EUR" });
    expect(found.id).toBeNull();
  });

  it.each([
    [{ from: "2009" }, { known: "year", from: "2009-01-01", to: "2009-12-31" }],
    [{ from: 2009 }, { known: "year", from: "2009-01-01", to: "2009-12-31" }],
    [
      { from: "2009-12", to: "2010-01" },
      { known: "month", from: "2009-12-01", to: "2010-01-31" },
    ],
    [
      { from: "2009-05-14", to: "2009-06" },
      { known: "month", from: "2009-05-01" },
    ],
    [{ from: "2009-05-14" }, { known: "day", from: "2009-05-14", to: "2009-05-14" }],
    [{}, { known: "none", from: "", to: "" }],
  ])("knows when %j was", (when, expected) => {
    expect(only({ name: "Example", ...when })).toMatchObject(expected);
  });

  it("says a wrong day once, when it is the first and the last", () => {
    expect(why({ from: "2011-13" })).toEqual(["“from” can't be “2011-13”."]);
  });

  it.each([
    [{ hotell: "Inn" }, "Travel doesn't know “hotell”."],
    [{ from: "3 May 2019" }, "“from” can't be “3 May 2019”."],
    [{ from: "2019-05-03", to: "2019-05-01" }, "“to” can't be “2019-05-01”."],
    [{ to: "2019" }, "“from” is missing."],
    [{ people: "two" }, "“people” can't be “two”."],
    [{ name: "x".repeat(81) }, "“name” is longer than 80, which is as much as Travel keeps there."],
    [{ places: [{ town: "Bergen" }] }, "“places 1, country” is missing."],
    [
      { places: [{ town: "Bergen", country: "Nowhere" }] },
      "“places 1, country” can't be “Nowhere”.",
    ],
    [{ costs: [{ amount: 1.005, currency: "EUR" }] }, "“costs 1, amount” can't be “1.005”."],
    [{ costs: [{ amount: "12", currency: "EUR" }] }, "“costs 1, amount” can't be “12”."],
    [{ costs: [{ amount: 5 }] }, "“costs 1, currency” is missing."],
    [
      { from: "2019-05-03", journeys: [{ by: "flight", from: "LHR", to: "BGO" }] },
      "“journeys 1, day” is missing.",
    ],
    [
      { journeys: [{ by: "sledge", from: "LHR", to: "BGO" }] },
      "“journeys 1, by” can't be “sledge”.",
    ],
    [{ journeys: [{ by: "flight", from: "LHR", to: "Q" }] }, "“journeys 1, to” can't be “Q”."],
    [{ details: [{ name: "Ship", worth: 1 }] }, "Travel doesn't know “details 1, worth”."],
  ])("leaves out a trip with %j, and says why", (raw, expected) => {
    expect(why(raw)).toContain(expected);
    expect(read({ name: "Fine" }, raw)).toMatchObject({
      trips: [{ name: "Fine" }],
      faults: [{ number: 2 }],
    });
  });
});

describe("a trip that is there already", () => {
  const { id, ...rest } = full;
  const same = { ...rest, id: null };
  const undated = { ...same, known: "none", from: "", to: "" } as const;

  it("is known by its id, or by its days with its name or its places", () => {
    expect(notThere([{ ...same, id, name: "Else", from: "2020-01-01" }], [full]).there).toBe(1);
    expect(notThere([{ ...same, name: "Else" }], [full]).there).toBe(1);
    expect(notThere([{ ...same, stays: [], journeys: [] }], [full]).there).toBe(1);
    expect(notThere([{ ...same, to: "2026-03-11" }], [full]).there).toBe(0);
    expect(notThere([{ ...same, name: "Else", stays: [], journeys: [] }], [full]).there).toBe(0);
  });

  it("needs both where the days aren't known, and stands for one alone", () => {
    const have = [{ ...undated, id: "x" }];
    expect(notThere([{ ...undated, name: "Else" }], have).there).toBe(0);
    expect(notThere([undated, undated], have)).toMatchObject({ there: 1, fresh: [undated] });
    expect(notThere([undated, undated], [])).toMatchObject({ there: 0 });
  });
});
