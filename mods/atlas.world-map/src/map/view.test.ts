// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { isMapBounds, type PlacePosition } from "../../../../src/kit/mapData";
import type { Bounds, MapStatus } from "../lib/pm";
import { area, status } from "../testing";
import {
  FIRST_VIEW,
  clipBounds,
  isInside,
  readView,
  roundView,
  squaresIn,
  townBounds,
  townView,
  zoomToward,
} from "./view";

describe("the stored view", () => {
  it("is read back as it was written", () => {
    const view = roundView({
      lng: 329.123456789,
      lat: -35.9999999,
      zoom: 12.3456,
      bearing: -14.96,
    });
    expect(view).toEqual({ lng: -30.87654, lat: -36, zoom: 12.35, bearing: -15 });
    expect(readView(view)).toEqual(view);
    expect(readView(JSON.parse(JSON.stringify(FIRST_VIEW)))).toEqual(FIRST_VIEW);
    expect(Object.is(roundView({ ...FIRST_VIEW, bearing: -0.01 }).bearing, 0)).toBe(true);
  });

  it.each([
    null,
    "12",
    [],
    {},
    { ...FIRST_VIEW, lng: 181 },
    { ...FIRST_VIEW, lat: "25" },
    { ...FIRST_VIEW, zoom: -1 },
    { ...FIRST_VIEW, zoom: 40 },
    { ...FIRST_VIEW, bearing: null },
    { ...FIRST_VIEW, lat: Number.NaN },
  ])("is nothing when it isn't one: %j", (raw) => {
    expect(readView(raw)).toBeNull();
  });
});

describe("the view that is stored once people were shown", () => {
  it("says which town the map was at, and never whose door", () => {
    const door = { lng: -30.01234, lat: 35.04321, zoom: 16.4, bearing: 31 };
    const kept = townView(door);
    expect(kept).toEqual({ lng: -30, lat: 35, zoom: 10, bearing: 0 });
    // Whoever lives within some kilometres of there leaves the same behind.
    expect(townView({ ...door, lng: -29.96, lat: 34.96, zoom: 12 })).toEqual(kept);
    expect(townView({ ...door, zoom: 3.4 }).zoom).toBe(3);
  });

  it("is one that can be read back, at the edge of the world too", () => {
    for (const lng of [179.99, -179.99, 180, 539.97]) {
      const kept = townView({ lng, lat: 85.05, zoom: 18, bearing: -180 });
      expect(readView(kept), String(lng)).toEqual(kept);
    }
  });
});

describe("how close the map goes to a place by itself", () => {
  const DOOR = { lon: -30, lat: 35, precision: "building" } as const;
  const toward = (at: PlacePosition, from: MapStatus | null, hasPieces: boolean | null = null) =>
    zoomToward(at, from, hasPieces);
  const streaming = (...areas: ReturnType<typeof area>[]) => status({ streaming: true, areas });

  it("is a town and no closer, whatever PM streams", () => {
    expect(toward(DOOR, streaming())).toBe(10);
    expect(toward({ ...DOOR, precision: "town" }, streaming())).toBe(10);
    // An area that isn't all here, that is somewhere else, or that lies just beside it, doesn't cover it.
    expect(toward(DOOR, streaming(area({ state: "partial" })))).toBe(10);
    expect(toward(DOOR, streaming(area({ state: "downloading" })))).toBe(10);
    expect(toward(DOOR, streaming(area({ state: "missing" })))).toBe(10);
    expect(toward(DOOR, streaming(area({ bounds: [-29.9, 34, -28, 36] })))).toBe(10);
  });

  it("is as close as the pin is exact where an area that is all here covers it", () => {
    const there = streaming(area());
    const zooms = (["building", "street", "postcode", "town"] as const).map((precision) =>
      toward({ ...DOOR, precision }, there),
    );
    expect(zooms).toEqual([16, 15, 13, 11]);
    // But no closer than that area has anything to show.
    expect(toward(DOOR, streaming(area({ maxZoom: 12 })))).toBe(12);
    expect(toward(DOOR, streaming(area({ maxZoom: 6 })))).toBe(10);
    expect(toward(DOOR, streaming(area({ maxZoom: 12 }), area({ id: "b" })))).toBe(16);
  });

  it("is a country while there is only the outline to see", () => {
    expect(toward(DOOR, null)).toBe(4);
    expect(toward(DOOR, status())).toBe(4);
    expect(toward(DOOR, status({ areas: [area({ state: "missing" })] }))).toBe(4);
    // One that comes in is drawn as it does: that is more to see, and not yet all of it.
    expect(toward(DOOR, status({ areas: [area({ state: "downloading" })] }))).toBe(10);
    expect(toward(DOOR, status({ areas: [area()] }))).toBe(16);
    // What PM kept while it streamed is drawn without either.
    expect(toward(DOOR, status(), false)).toBe(4);
    expect(toward(DOOR, status(), true)).toBe(10);
  });

  it("knows an area across the 180 degree line", () => {
    const across = area({ bounds: [170, 30, -170, 40] }).bounds;
    expect([175, -175, 180, 0, 165].map((lng) => isInside(across, lng, 35))).toEqual([
      ...[true, true, true],
      ...[false, false],
    ]);
    expect(isInside(across, 175, 41)).toBe(false);
  });
});

describe("the part in view, as PM takes it", () => {
  it("is a whole town for a street in it: the squares PM would stream of it, and no others", () => {
    const [w, s, e, n] = townBounds([-30.02, 34.99, -29.98, 35.01]);
    // One square, about 32 km each way this far north.
    expect([w, e]).toEqual([-30.23437, -29.88282]);
    expect([s, n].map((lat) => lat.toFixed(3))).toEqual(["34.886", "35.174"]);
    // Which house in it was looked at makes no difference.
    expect(townBounds([-30.001, 34.9999, -29.99, 35.0001])).toEqual([w, s, e, n]);
    const sorted = (bounds: Bounds, zoom: number) =>
      squaresIn(bounds, zoom)
        .map(({ x, y }) => `${x}/${y}`)
        .sort();
    for (let i = 0; i < 400; i += 1) {
      // Views up to half a degree wide, spread over the whole map, the 180 degree line included.
      const [lng, lat] = [((i * 137.51) % 360) - 180.2, ((i * 61.37) % 160) - 80];
      const view: Bounds = [lng, lat, lng + 0.01 + (i % 50) / 100, lat + 0.01 + (i % 30) / 100];
      const [west, south, east, north] = clipBounds(townBounds(view));
      const taken: Bounds = [west, south, east < west ? east + 360 : east, north];
      const towns = sorted(view, 10);
      expect(sorted(taken, 10), String(view)).toEqual(towns);
      // As PM counts them, closer in too: sixteen each way of each.
      expect(sorted(taken, 14), String(view)).toHaveLength(towns.length * 256);
    }
  });

  it("is a whole town also at the world's edges and all round it", () => {
    for (const bounds of [
      [-30, 35, 10, 60],
      [179.9, -10, 180.3, -9.9],
      [-200, -85.2, 200, 85.2],
    ] satisfies Bounds[]) {
      const [w, s, e, n] = townBounds(bounds);
      const near = 0.00001;
      expect([w - near <= bounds[0], e + near >= bounds[2]]).toEqual([true, true]);
      expect(s - near).toBeLessThanOrEqual(Math.max(bounds[1], -85.05));
      expect(n + near).toBeGreaterThanOrEqual(Math.min(bounds[3], 85.05));
      // PM takes it.
      expect(isMapBounds(clipBounds([w, s, e, n]))).toBe(true);
    }
  });

  it("is as it is inside one world", () => {
    expect(clipBounds([-30.123456, 34.9, -29.9, 35.1])).toEqual([-30.12346, 34.9, -29.9, 35.1]);
  });

  it("is brought back from another turn of the world", () => {
    expect(clipBounds([329, 34, 331, 36])).toEqual([-31, 34, -29, 36]);
    expect(clipBounds([-391, 34, -389, 36])).toEqual([-31, 34, -29, 36]);
  });

  it("has its west side east of its east side across the 180 degree line", () => {
    expect(clipBounds([170, 0, 188, 10])).toEqual([170, 0, -172, 10]);
    expect(clipBounds([172, 0, 200, 10])).toEqual([172, 0, -160, 10]);
    expect(clipBounds([-190, 0, -170, 10])).toEqual([170, 0, -170, 10]);
  });

  it("ends at that line where it only reaches it", () => {
    expect(clipBounds([170, 0, 180, 10])).toEqual([170, 0, 180, 10]);
    expect(clipBounds([180, 0, 190, 10])).toEqual([-180, 0, -170, 10]);
    expect(clipBounds([-180.000001, 0, -170, 10])).toEqual([-180, 0, -170, 10]);
  });

  it("is the whole world at most", () => {
    expect(clipBounds([-300, -89, 260, 89])).toEqual([-180, -85.05113, 180, 85.05113]);
    expect(clipBounds([-180, -89, 180, 89])).toEqual([-180, -85.05113, 180, 85.05113]);
    expect(clipBounds([10, 0, 369.9999999, 9])).toEqual([-180, 0, 180, 9]);
  });

  it("is always one that PM takes", () => {
    for (let w = -400; w < 400; w += 7.5) {
      for (const width of [0.001, 5, 20, 170, 359, 359.999999, 360, 500]) {
        const bounds = clipBounds([w, -90, w + width, 90]);
        expect(isMapBounds(bounds), JSON.stringify(bounds)).toBe(true);
      }
    }
  });
});

describe("the squares in view", () => {
  const names = (...args: Parameters<typeof squaresIn>) =>
    squaresIn(...args).map(({ z, x, y }) => `${z}/${x}/${y}`);

  it("are the ones that cover it", () => {
    expect(names([-180, -85, 180, 85], 0.9)).toEqual(["0/0/0"]);
    expect(names([-180, -85, 180, 85], 1)).toEqual(["1/0/0", "1/1/0", "1/0/1", "1/1/1"]);
    expect(names([-10, 10, 10, 20], 2.5)).toEqual(["2/1/1", "2/2/1"]);
  });

  it("go no deeper than the data, and round the world only once", () => {
    expect(names([-30, 35, -29.999, 35.001], 17)).toEqual(["14/6826/6489"]);
    expect(names([-300, 10, 300, 20], 1)).toEqual(["1/1/0", "1/0/0"]);
    expect(names([170, 10, 190, 20], 3)).toEqual(["3/7/3", "3/0/3"]);
  });
});
