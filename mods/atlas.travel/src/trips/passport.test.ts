// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { Seen } from "../exports/seen";
import { flight, stay, trip } from "../testing";
import { been } from "./been";
import { challenges, inRegions, stamps } from "./passport";

const TODAY = "2026-12-20";
const to = (id: string, town: string, country: string, from: string, until = from) =>
  trip({ id, from, to: until, stays: [stay({ town, country, from, to: until })] });

describe("the stamps", () => {
  it("are one for each country, with the first time and the number of trips", () => {
    const flown = trip({ id: "t3", stays: [stay()], journeys: [flight()] });
    const all = [
      to("t1", "Porto", "PT", "2026-09-01"),
      to("t2", "Oslo", "NO", "2024-05-01"),
      flown,
    ];
    expect(stamps(all, new Map(), "GB", TODAY)).toEqual([
      { country: "NO", town: "Oslo", day: "2024-05-01", known: "day", by: null, trips: 1 },
      { country: "PT", town: "Lisbon", day: "2026-03-03", known: "day", by: "flight", trips: 2 },
    ]);
  });

  it("aren't for home or for what is still to come, and an unknown day comes last", () => {
    const undated = trip({
      ...{ id: "t4", known: "none", from: "", to: "" },
      stays: [stay({ town: "Bergen", country: "NO", from: "", to: "" })],
    });
    const all = [
      undated,
      to("t1", "York", "GB", "2026-01-01"),
      to("t2", "Rome", "IT", "2027-01-01"),
      to("t3", "Porto", "PT", "2026-09-01"),
    ];
    const found = stamps(all, new Map(), "GB", TODAY);
    expect(found.map(({ country, known }) => [country, known])).toEqual([
      ["PT", "day"],
      ["NO", "none"],
    ]);
  });

  it("know an earlier day from the photos", () => {
    const seen: Seen = new Map([
      ["2019-07-01", [{ town: "Faro", country: "PT", count: 3, at: null }]],
    ]);
    expect(stamps([to("t1", "Porto", "PT", "2026-09-01")], seen, null, TODAY)).toMatchObject([
      { country: "PT", town: "Faro", day: "2019-07-01", trips: 1 },
    ]);
  });
});

describe("the challenges", () => {
  const all = [
    to("t1", "Brussels", "BE", "2026-09-01", "2026-09-09"),
    to("t2", "Luxembourg", "LU", "2026-10-01", "2026-10-03"),
  ];
  const of = (home: string | null) => challenges(been(all, new Map(), null, home, TODAY), home);

  it("go on to the next mark once one is passed", () => {
    const nights = of(null).marks.find(({ id }) => id === "nights");
    expect(nights).toMatchObject({ have: 10, goal: 30, passed: 1 });
  });

  it("count the home country in a group, and put the nearest to whole first", () => {
    const [first] = of("NL").sets;
    expect(first).toMatchObject({ id: "benelux", have: 3, goal: 3, passed: 1, missing: [] });
    expect(of(null).sets[0]).toMatchObject({ id: "benelux", have: 2, missing: ["NL"] });
  });
});

it("says which regions of a country somebody has been to", () => {
  const towns = [
    { town: "Kyoto", country: "JP" },
    { town: "Seattle", country: "US" },
    { town: "New York", country: "US" },
    { town: "Lisbon", country: "PT" },
  ];
  expect(inRegions(towns).map(({ country, been }) => [country, been.map((r) => r.name)])).toEqual([
    ["US", ["Washington", "New York"]],
    ["JP", ["Kyoto"]],
  ]);
});
