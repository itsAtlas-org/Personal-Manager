// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What storage holds is read whole or not at all.

import { describe, expect, it } from "vitest";
import { cost, flight, stay, trip } from "../testing";
import { readSettings, readTrips, writeSettings, writeTrips } from "./stored";

const pass = { key: "0f".repeat(16), title: "Boarding pass" };
const full = {
  ...trip({ name: "Spring", note: "Bring a hat\n\nand a coat", kind: "ski", people: 4 }),
  ...{ stays: [stay()], journeys: [flight()], costs: [cost()] },
  details: [{ name: "Resort", value: "Example Peak" }],
  papers: [pass],
};
const again = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

it("reads back what it wrote", () => {
  expect(readTrips(again(writeTrips([full])))).toEqual({ kind: "ok", value: [full] });
  expect(readTrips(null)).toEqual({ kind: "none" });
  expect(readSettings(again(writeSettings({ home: "GB", rates: null })))).toEqual({
    kind: "ok",
    value: { home: "GB", rates: null },
  });
  expect(readSettings(null)).toEqual({ kind: "none" });
});

it("reads a trip from before trips had documents", () => {
  const old = again({ ...full, papers: undefined });
  expect(readTrips({ v: 1, items: [old] })).toEqual({
    kind: "ok",
    value: [{ ...full, papers: [] }],
  });
});

it("opens what was kept before 1.10.0 as it was", () => {
  const { known, kind, people, details, costs, ...old } = trip({ note: "Bring a hat" });
  expect(readTrips({ v: 1, items: [old] })).toEqual({
    kind: "ok",
    value: [{ ...old, known, kind, people, details, costs }],
  });
  expect(readSettings({ v: 1, home: null })).toEqual({
    kind: "ok",
    value: { home: null, rates: null },
  });
});

it("keeps whole months and years where nobody knows the days", () => {
  const long = trip({ known: "month", from: "2024-02-10", to: "2024-02-11" });
  const read = readTrips({ v: 2, items: [long, { ...long, id: "t2", known: "year" }] });
  expect(read).toMatchObject({
    value: [
      { from: "2024-02-01", to: "2024-02-29" },
      { from: "2024-01-01", to: "2024-12-31" },
    ],
  });
});

describe("leaves alone", () => {
  const wrong: [string, unknown][] = [
    ["another version", { v: 3, items: [] }],
    ["days where there are none", { v: 2, items: [{ ...full, known: "none" }] }],
    ["no days where there are some", { v: 2, items: [{ ...full, from: "", to: "" }] }],
    ["a cost in no currency", { v: 2, items: [{ ...full, costs: [cost({ currency: "euro" })] }] }],
    ["half a cent", { v: 2, items: [{ ...full, costs: [cost({ amount: 0.5 })] }] }],
    ["nobody at all", { v: 2, items: [{ ...full, people: 0 }] }],
    ["no list", { v: 1 }],
    ["a trip that ends before it begins", { v: 1, items: [{ ...full, to: "2026-03-01" }] }],
    ["two trips with one id", { v: 1, items: [full, full] }],
    ["a country that isn't one", { v: 1, items: [{ ...full, stays: [stay({ country: "QQ" })] }] }],
    ["a time that isn't one", { v: 1, items: [{ ...full, journeys: [flight({ time: "9:40" })] }] }],
    [
      "a way to travel it doesn't know",
      { v: 1, items: [{ ...full, journeys: [{ ...flight(), by: "sledge" }] }] },
    ],
    ["a document without a key", { v: 1, items: [{ ...full, papers: [{ title: "Pass" }] }] }],
    ["one document twice", { v: 1, items: [{ ...full, papers: [pass, pass] }] }],
    ["a trip without its places", { v: 1, items: [{ ...full, stays: undefined }] }],
  ];
  it.each(wrong)("%s", (_, value) => {
    expect(readTrips(value)).toEqual({ kind: "unreadable" });
  });
  it("a home that isn't a country", () => {
    expect(readSettings({ v: 1, home: "QQ" })).toEqual({ kind: "unreadable" });
  });
});
