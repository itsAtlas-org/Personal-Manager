// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { readLayer } from "../../../../src/kit/mapData";
import type { Seen, Spot } from "../exports/seen";
import { flight, stay, trip } from "../testing";
import { mapLayer } from "./mapLayer";

const TODAY = "2026-12-31";
const seen = (days: Record<string, Spot[]>): Seen => new Map(Object.entries(days));
const porto = (over: Partial<Spot> = {}): Spot => ({
  ...{ town: "Porto", country: "PT", count: 3, at: null },
  ...over,
});
const none: Seen = new Map();

describe("the ways that were flown", () => {
  it("are one for there and back in a year, and have both airports' names", () => {
    const there = flight();
    const back = flight({ id: "f2", day: "2026-03-08", from: there.to, to: there.from });
    const before = flight({ id: "f3", day: "2025-03-08" });
    const layer = mapLayer([trip({ stays: [], journeys: [there, back, before] })], none, TODAY);
    expect(layer.routes.map(({ year, count }) => [year, count])).toEqual([
      [2026, 2],
      [2025, 1],
    ]);
    expect(layer.places.slice(0, 2).map(({ name }) => name)).toEqual([
      "London (LHR)",
      "Lisbon (LIS)",
    ]);
    expect(readLayer(layer)).toEqual(layer);
  });

  it("end at the towns when the person wants that, where the towns' own spots are", () => {
    const trips = [trip({ stays: [stay()], journeys: [flight()] })];
    const { places, routes, spots } = mapLayer(trips, none, TODAY, "towns");
    expect(places.map(({ name }) => name)).toEqual(["London", "Lisbon"]);
    expect(spots.map(([, , place]) => place)).toEqual([routes[0].to]);
  });

  it("aren't there before their day, by train, or from an airport the mod doesn't know", () => {
    const journeys = [
      flight({ day: "2027-03-03" }),
      flight({ id: "f2", by: "train" }),
      flight({ id: "f3", from: { airport: null, town: "Nowhere", country: "GB" } }),
    ];
    expect(mapLayer([trip({ stays: [], journeys })], none, TODAY).routes).toEqual([]);
  });
});

describe("where the person was", () => {
  it("is at the exact spot where that was kept, and at the town where only that was", () => {
    const layer = mapLayer(
      [],
      seen({
        "2026-05-01": [porto(), porto({ at: [-8.6109, 41.1496], count: 5 })],
        "2026-05-02": [porto({ at: [-8.6109, 41.1496], count: 2 })],
        "2025-05-02": [porto()],
      }),
      TODAY,
    );
    expect(layer.places).toHaveLength(1);
    expect(layer.places[0].name).toBe("Porto");
    const [lon, lat] = layer.places[0].at;
    expect(layer.spots).toEqual([
      [-8.6109, 41.1496, 0, 2026, 7],
      [lon, lat, 0, 2026, 3],
      [lon, lat, 0, 2025, 3],
    ]);
  });

  it("has the places of a trip too, unless the photos of that year know them", () => {
    const trips = [trip({ stays: [stay()], journeys: [] })];
    const names = (days: Seen) =>
      mapLayer(trips, days, TODAY).spots.map(([, , , , count]) => count);
    expect(names(none)).toEqual([1]);
    expect(names(seen({ "2026-03-04": [{ ...porto(), town: "Lisbon", count: 9 }] }))).toEqual([9]);
    expect(names(seen({ "2025-03-04": [{ ...porto(), town: "Lisbon", count: 9 }] }))).toEqual([
      9, 1,
    ]);
    expect(mapLayer(trips, none, "2026-01-01").spots).toEqual([]);
  });

  it("leaves out what says the least when there is too much for one call", () => {
    const many = Array.from({ length: 300 }, (_, i) =>
      porto({ at: [-8 - i / 1000, 41], count: i + 1 }),
    );
    const layer = mapLayer([], seen({ "2026-05-01": many }), TODAY, "airports", 2000);
    expect(JSON.stringify(layer).length).toBeLessThanOrEqual(2000);
    expect(layer.spots[0][4]).toBe(300);
    expect(layer.spots.length).toBeGreaterThan(20);
    expect(readLayer(layer)).toEqual(layer);
  });
});
