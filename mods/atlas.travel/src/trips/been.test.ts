// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Counting where somebody has been.

import { describe, expect, it } from "vitest";
import { at, flight, stay, trip } from "../testing";
import { NOWHERE, seenFrom } from "../exports/seen";
import { been, years } from "./been";

const TODAY = "2026-12-20";
const lisbon = trip({
  stays: [stay()],
  journeys: [flight(), flight({ id: "f2", day: "2026-03-10", from: at("LIS"), to: at("LHR") })],
});
const newYear = trip({
  id: "t2",
  from: "2025-12-29",
  to: "2026-01-03",
  stays: [stay({ town: "Kyoto", country: "JP", from: "2025-12-29", to: "2026-01-03" })],
});

it("trips without exact days have countries and flights but no nights, and without any only in all years", () => {
  const undated = { stays: [stay({ from: "", to: "" })], journeys: [flight({ day: "" })] };
  const year = trip({ ...undated, known: "year", from: "2009-01-01", to: "2009-12-31" });
  expect(years([year], NOWHERE, TODAY)).toEqual([2009]);
  const found = been([year], NOWHERE, 2009, "GB", TODAY);
  expect(found).toMatchObject({ countries: ["PT"], nights: 0, flights: 1 });
  const none = trip({ ...undated, known: "none", from: "", to: "" });
  expect(years([none], NOWHERE, TODAY)).toEqual([]);
  expect(been([none], NOWHERE, 2009, "GB", TODAY).countries).toEqual([]);
  expect(been([none], NOWHERE, null, "GB", TODAY)).toMatchObject({
    ...{ countries: ["PT"], nights: 0, flights: 1 },
  });
});

describe("a year", () => {
  it("has its countries, towns, nights and flights", () => {
    const found = been([lisbon], NOWHERE, 2026, "GB", TODAY);
    expect(found.countries).toEqual(["PT"]);
    expect(found.towns).toEqual([{ town: "Lisbon", country: "PT" }]);
    expect(found.nights).toBe(7);
    expect(found.flights).toBe(2);
    expect(found.flown).toBeGreaterThan(3100);
    expect(found.flown).toBeLessThan(3150);
    // There and back is one line on the map.
    expect(found.ways).toHaveLength(1);
  });

  it("shares a trip over New Year with the next, and each night is in one of them", () => {
    expect(years([lisbon, newYear], NOWHERE, TODAY)).toEqual([2026, 2025]);
    expect(been([newYear], NOWHERE, 2025, "GB", TODAY)).toMatchObject({
      countries: ["JP"],
      nights: 3,
    });
    expect(been([newYear], NOWHERE, 2026, "GB", TODAY)).toMatchObject({
      countries: ["JP"],
      nights: 2,
    });
    expect(been([lisbon, newYear], NOWHERE, null, "GB", TODAY)).toMatchObject({
      countries: ["JP", "PT"],
      nights: 12,
    });
  });

  it("counts a town at home, but not the country", () => {
    const north = trip({ stays: [stay({ town: "York", country: "GB" })] });
    expect(been([north], NOWHERE, 2026, "GB", TODAY)).toMatchObject({
      countries: [],
      towns: [{ town: "York", country: "GB" }],
    });
    expect(been([north], NOWHERE, 2026, null, TODAY).countries).toEqual(["GB"]);
  });

  it("counts a night once, though two trips have it", () => {
    expect(been([lisbon, { ...lisbon, id: "again" }], NOWHERE, 2026, "GB", TODAY).nights).toBe(7);
  });
});

it("what hasn't happened yet doesn't count", () => {
  const booked = trip({ from: "2026-12-24", to: "2026-12-28", stays: [stay()] });
  expect(years([booked], NOWHERE, TODAY)).toEqual([]);
  expect(been([booked], NOWHERE, 2026, "GB", TODAY)).toMatchObject({ countries: [], nights: 0 });

  const going = trip({
    from: "2026-12-18",
    to: "2026-12-28",
    stays: [
      stay({ from: "2026-12-18", to: "2026-12-22" }),
      stay({ id: "s2", town: "Madrid", country: "ES", from: "2026-12-22", to: "2026-12-28" }),
    ],
    journeys: [flight({ day: "2026-12-18" }), flight({ id: "f2", day: "2026-12-28" })],
  });
  expect(been([going], NOWHERE, 2026, "GB", TODAY)).toMatchObject({
    countries: ["PT"],
    nights: 2,
    flights: 1,
  });
});

it("a flight from an airport the mod doesn't know counts, without a distance", () => {
  const from = { airport: null, town: "Old Field", country: "GB" };
  const t = trip({ journeys: [flight({ from })] });
  expect(been([t], NOWHERE, 2026, "GB", TODAY)).toMatchObject({ flights: 1, flown: 0, ways: [] });
});

describe("the flights of a year", () => {
  const flights = trip({
    journeys: [
      flight({ number: "XY 304" }),
      flight({ id: "f2", number: "BA117", from: at("LIS"), to: at("LHR") }),
      flight({ id: "f3", number: "BA 118", to: at("JFK") }),
      flight({
        id: "f4",
        from: at("LGW"),
        to: { airport: null, town: "Old Field", country: "GB" },
      }),
      flight({ id: "f5", by: "train", number: "AP 123" }),
    ],
  });
  const found = been([flights], NOWHERE, 2026, "GB", TODAY);

  it("have their airports, the busiest first", () => {
    expect(found.airports.map(({ what, flights: n }) => [what.airport, n])).toEqual([
      ["LHR", 3],
      ["LIS", 2],
      ["JFK", 1],
      ["LGW", 1],
    ]);
  });

  it("have their airlines, and say how many have none", () => {
    expect(found.airlines).toEqual([
      { what: "British Airways", flights: 2 },
      { what: "flynas", flights: 1 },
    ]);
    expect(found.unnamed).toBe(1);
  });

  it("take about as long as the timetable says", () => {
    // Twice London and Lisbon, and once London and New York.
    expect(found.hours).toBeGreaterThan(11);
    expect(found.hours).toBeLessThan(12.5);
    expect(been([trip({ journeys: [flight()] })], NOWHERE, 2026, "GB", TODAY).hours).toBeCloseTo(
      2.3,
      1,
    );
  });

  it("aren't counted in another year", () => {
    const none = { airports: [], airlines: [], unnamed: 0, hours: 0 };
    expect(been([flights], NOWHERE, 2025, "GB", TODAY)).toMatchObject(none);
  });
});

it("days that were brought in count, but home and the towns by it don't", () => {
  const moments = [
    ...Array.from({ length: 12 }, (_, i) => ({
      day: `2026-${String(i + 1).padStart(2, "0")}-01`,
      at: [-0.12, 51.5] as [number, number],
      key: `home${i}`,
    })),
    { day: "2025-06-03", at: [2.35, 48.86] as [number, number], key: "a" },
    { day: "2026-06-03", at: [-9.14, 38.71] as [number, number], key: "b" },
  ];
  const seen = seenFrom(moments, false);
  expect(years([], seen, TODAY)).toEqual([2026, 2025]);
  expect(been([], seen, 2026, "GB", TODAY)).toMatchObject({
    countries: ["PT"],
    towns: [{ town: "Lisbon", country: "PT" }],
    nights: 0,
  });
  expect(been([], seen, null, "GB", TODAY).countries).toEqual(["FR", "PT"]);
});
