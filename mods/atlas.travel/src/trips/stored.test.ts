// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What storage holds is read whole or not at all.

import { describe, expect, it } from "vitest";
import { flight, stay, trip } from "../testing";
import { readSettings, readTrips, writeSettings, writeTrips } from "./stored";

const pass = { key: "0f".repeat(16), title: "Boarding pass" };
const full = {
  ...trip({ name: "Spring", note: "Bring a hat", stays: [stay()], journeys: [flight()] }),
  papers: [pass],
};
const again = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

it("reads back what it wrote", () => {
  expect(readTrips(again(writeTrips([full])))).toEqual({ kind: "ok", value: [full] });
  expect(readTrips(null)).toEqual({ kind: "none" });
  expect(readSettings(again(writeSettings({ home: "GB" })))).toEqual({
    kind: "ok",
    value: { home: "GB" },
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

describe("leaves alone", () => {
  const wrong: [string, unknown][] = [
    ["another version", { v: 2, items: [] }],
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
