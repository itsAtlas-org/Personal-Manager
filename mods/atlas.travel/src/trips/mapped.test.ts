// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the map shows of the trips and the photos, and where a wish has come true.

import { describe, expect, it } from "vitest";
import type { Seen } from "../exports/seen";
import { at, flight, stay, trip } from "../testing";
import { mapped, placeSpot, route, tripsTo, wishesOn } from "./mapped";

const TODAY = "2026-12-20";
const seen: Seen = new Map([
  ["2026-06-01", [{ town: "Berlin", country: "DE", count: 4, at: [13.4, 52.52] }]],
  ["2026-06-02", [{ town: "Berlin", country: "DE", count: 2, at: [13.4, 52.52] }]],
  ["2027-06-02", [{ town: "Rome", country: "IT", count: 2, at: null }]],
]);
const past = trip({
  stays: [stay()],
  journeys: [flight(), flight({ id: "f2", day: "2026-03-10", from: at("LIS"), to: at("LHR") })],
});

describe("the map's marks", () => {
  it("are the towns, each way once whichever way it was flown, and the hotspots", () => {
    const { towns, ways, hot } = mapped([past], seen, null, TODAY);
    expect(towns.map(({ town, times }) => [town, times])).toEqual([
      ["Berlin", 2],
      ["Lisbon", 1],
    ]);
    expect(ways.map(({ times }) => times)).toEqual([2]);
    expect(hot[0]).toEqual({ at: [13.4, 52.52], times: 6 });
  });

  it("are only of the year, and of nothing that is still to come", () => {
    const next = trip({ id: "t2", from: "2027-01-02", to: "2027-01-09", journeys: [flight()] });
    expect(mapped([past, next], seen, 2025, TODAY)).toEqual({ towns: [], ways: [], hot: [] });
    expect(mapped([next], new Map(), null, TODAY).ways).toEqual([]);
  });

  it("finds a town by its airport when the list of towns calls it something else", () => {
    expect(placeSpot({ town: "New York", country: "US" })?.[1]).toBeCloseTo(40.64, 1);
    expect(placeSpot({ town: "Little Example", country: "FR" })).toBeNull();
  });
});

it("draws a trip's way in the order of its journeys, also before it begins", () => {
  const { towns, ways, countries } = route(past);
  expect(towns.map(({ town }) => town)).toEqual(["Lisbon"]);
  expect(ways).toHaveLength(2);
  expect(countries).toEqual(["PT"]);
});

it("finds the trips to a country or a town, the newest first", () => {
  const older = trip({
    ...{ id: "t2", from: "2024-03-03", to: "2024-03-05" },
    stays: [stay({ town: "Porto", from: "2024-03-03", to: "2024-03-05" })],
  });
  const ids = (country: string, town: string | null) =>
    tripsTo([older, past], { country, town }).map(({ id }) => id);
  expect(ids("PT", null)).toEqual(["t1", "t2"]);
  expect(ids("PT", "Porto")).toEqual(["t2"]);
  expect(ids("FR", null)).toEqual([]);
});

it("ticks the wishes that came true", () => {
  const wish = (town: string, country: string) => ({ id: town + country, town, country, note: "" });
  const all = [wish("", "PT"), wish("lisbon", "PT"), wish("Porto", "PT"), wish("", "GB")];
  const been = { countries: ["PT"], towns: [{ town: "Lisbon", country: "PT" }] };
  expect(wishesOn(all, been, "GB").map(({ done }) => done)).toEqual([true, true, false, true]);
});
