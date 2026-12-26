// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { isMapBounds } from "../../../../src/kit/mapData";
import { FIRST_VIEW, clipBounds, readView, roundView, squaresIn } from "./view";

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

describe("the part in view, as PM takes it", () => {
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
