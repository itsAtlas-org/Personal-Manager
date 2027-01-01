// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which of PM's flights, trains and stays a mod has already. All of them are invented.

import { expect, it } from "vitest";

import type { BookingHad } from "../../lib/modsTypes";
import { linesHad, type Line } from "./bookingLines";

const DAY = "2026-07-01";
const line = (title: string, over: Partial<Line> = {}): Line => ({
  ...{ keys: ["calendar a"], id: "a", of: "calendar", kind: "flight", title, place: null },
  ...{ from: { day: DAY, time: null }, to: { day: DAY, time: null }, number: null, source: "Mine" },
  ...over,
});
const at = (time: string | null) => ({ from: { day: DAY, time } });
/** London to Shanghai, as Travel says it. */
const flown = (over: Partial<BookingHad> = {}): BookingHad => ({
  ...{ kind: "flight", from: DAY, to: DAY, time: null, number: null },
  start: ["London", "London Heathrow", "LHR"],
  end: ["Shanghai", "Shanghai Pudong", "PVG", "China"],
  ...over,
});
const has = (one: Line, had: BookingHad): boolean => linesHad([one], [had]).size === 1;

it.each([
  ["the number", "Flight away (XY 88)", {}, { number: "xy88" }, true],
  ["another number", "Flight to Shanghai (XY 88)", {}, { number: "XY 89" }, false],
  // Sold by another airline as well.
  [
    "another number at that time",
    "Flight to Shanghai (XY 88)",
    at("09:00"),
    { number: "ZZ 1", time: "09:00" },
    true,
  ],
  ["the time", "Flight away", at("09:00"), { time: "09:00" }, true],
  ["another time", "Flight to Shanghai", at("21:00"), { time: "09:00" }, false],
  ["the town", "Flight to Shanghai", {}, {}, true],
  [
    "the country, for a title that says no more",
    "Flight to China",
    { place: "London LHR" },
    {},
    true,
  ],
  ["the letters", "LHR-PVG", {}, {}, true],
  ["another town", "Flight to Beijing", { place: "London LHR" }, {}, false],
  ["the way on from there", "Flight from Shanghai to Osaka", {}, {}, false],
  ["another day", "Flight to Shanghai", {}, { from: "2026-07-02", to: "2026-07-02" }, false],
  ["another kind", "Train to Shanghai", { kind: "train" }, {}, false],
] as [string, string, Partial<Line>, Partial<BookingHad>, boolean][])(
  "a flight by %s",
  (_, title, over, had, expected) => {
    expect(has(line(title, over), flown(had))).toBe(expected);
  },
);

it("an airport's letters are no word of a title", () => {
  const had = flown({ start: [], end: ["AND"] });
  expect(has(line("Flight home and"), had)).toBe(false);
  expect(has(line("LHR to AND"), had)).toBe(true);
});

it("a stay by its nights, or by its town or hotel when they share a night", () => {
  const stay = (title: string, from: string, to: string, place: string | null = null) =>
    line(title, {
      kind: "stay",
      place,
      from: { day: from, time: null },
      to: { day: to, time: null },
    });
  const had = flown({
    kind: "stay",
    from: "2026-07-01",
    to: "2026-07-05",
    start: [],
    end: ["Leeds", "The Old Mill"],
  });
  expect(has(stay("Somewhere", "2026-07-01", "2026-07-05"), had)).toBe(true);
  expect(has(stay("Stay at the old mill", "2026-07-02", "2026-07-09"), had)).toBe(true);
  expect(has(stay("Hotel", "2026-07-02", "2026-07-03", "1 Mill Lane, Leeds"), had)).toBe(true);
  expect(has(stay("Hotel", "2026-07-02", "2026-07-03", "York"), had)).toBe(false);
  expect(has(stay("Hotel in Leeds", "2026-07-05", "2026-07-07"), had)).toBe(false);
});
