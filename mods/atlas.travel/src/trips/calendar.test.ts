// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The dates on PM's Calendar, and PM's own limits for them.

import { afterAll, beforeAll, expect, it } from "vitest";
import limitsRs from "../../../../src-tauri/src/mods/api/limits.rs?raw";
import { BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";
import { at, flight, stay, trip } from "../testing";
import { calendarEntries, ENTRIES_MOST, LABEL_MOST } from "./calendar";

beforeAll(() => setRegionLocale(BRITISH));
afterAll(() => setRegionLocale(null));

const TODAY = "2026-12-20";
const said = (t: Parameters<typeof trip>[0]) =>
  calendarEntries([trip(t)], TODAY).map((e) => `${e.date} ${e.label}`);

it("the limits are PM's own", () => {
  const limit = (name: string) =>
    Number(new RegExp(`${name}: usize = (\\d+);`).exec(limitsRs)?.[1]);
  expect(limit("OVERLAY_MAX_ENTRIES")).toBe(ENTRIES_MOST);
  expect(limit("OVERLAY_LABEL_MAX_CHARS")).toBe(LABEL_MOST);
});

it("has each journey, and the first and last day where no journey says it", () => {
  const journeys = [flight({ number: "XY 123", time: "09:40" })];
  expect(said({ stays: [stay()], journeys })).toEqual([
    "2026-03-03 Flight to Lisbon: XY 123, 09:40",
    "2026-03-10 Lisbon: last day",
  ]);
  expect(said({ name: "Spring", stays: [stay()] })).toEqual([
    "2026-03-03 Spring: first day",
    "2026-03-10 Spring: last day",
  ]);
  expect(said({ name: "Day out", to: "2026-03-03" })).toEqual(["2026-03-03 Day out"]);
});

it("keeps the order of one day's journeys, and leaves out what is long past", () => {
  const journeys = [
    flight({ id: "b", time: "12:00", from: at("AMS") }),
    flight({ id: "a", time: "08:00", to: at("AMS") }),
  ];
  expect(said({ to: "2026-03-03", journeys }).map((e) => e.slice(11, 24))).toEqual([
    "Flight to Ams",
    "Flight to Lis",
  ]);
  expect(said({ from: "2020-01-01", to: "2020-01-05" })).toEqual([]);
});

it("never sends more, longer or twice the same than PM takes", () => {
  const many = Array.from({ length: 1000 }, (_, n) =>
    trip({ id: `t${n}`, name: "Long ".repeat(16), journeys: [flight({ day: "2026-03-05" })] }),
  );
  const entries = calendarEntries(many, TODAY);
  expect(entries).toHaveLength(ENTRIES_MOST);
  expect(new Set(entries.map((e) => e.id)).size).toBe(ENTRIES_MOST);
  expect(entries.every((e) => Array.from(e.label).length <= LABEL_MOST)).toBe(true);
});
