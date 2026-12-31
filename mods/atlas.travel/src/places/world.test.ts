// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The countries, the drawing of them, and the ways over the globe.

import { afterEach, expect, it } from "vitest";
import { AMERICAN, BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";
import {
  countries,
  countryName,
  countryShapes,
  distance,
  drawn,
  hasShape,
  HEIGHT,
  isCountry,
  likelyHome,
  middleOf,
  wayPath,
  WIDTH,
  type Position,
} from "./world";

afterEach(() => setRegionLocale(null));

const LONDON: Position = [-0.46, 51.47];
const NEW_YORK: Position = [-73.78, 40.64];
const TOKYO: Position = [139.79, 35.55];
const LOS_ANGELES: Position = [-118.41, 33.94];

it("every country has a name and a middle, the small ones too", () => {
  setRegionLocale(BRITISH);
  expect(countries().length).toBeGreaterThan(240);
  expect(countryName("PT")).toBe("Portugal");
  for (const { code, name } of countries()) {
    expect(name, code).not.toBe(code);
    expect(middleOf(code), code).not.toBeNull();
  }
  expect(isCountry("SG")).toBe(true);
  expect(hasShape("SG")).toBe(false);
  expect(isCountry("QQ")).toBe(false);
});

it("every shape is drawn inside the picture", () => {
  for (const { country, path } of countryShapes()) {
    expect(isCountry(country), country).toBe(true);
    for (const point of path.split(/[MLZ]+/).filter(Boolean)) {
      const [x, y] = point.split(" ").map(Number);
      expect(x >= 0 && x <= WIDTH && y >= 0 && y <= HEIGHT, `${country} ${point}`).toBe(true);
    }
  }
});

it("draws west on the left and north at the top", () => {
  expect(drawn([0, 0])[0]).toBeCloseTo(WIDTH / 2);
  expect(drawn(NEW_YORK)[0]).toBeLessThan(drawn(LONDON)[0]);
  expect(drawn(LONDON)[1]).toBeLessThan(drawn(NEW_YORK)[1]);
});

it("measures the shortest way", () => {
  expect(distance(LONDON, NEW_YORK)).toBeGreaterThan(5530);
  expect(distance(LONDON, NEW_YORK)).toBeLessThan(5550);
  expect(distance(LONDON, LONDON)).toBe(0);
});

it("cuts a way over the Pacific in two, and draws none between a place and itself", () => {
  expect(wayPath(LONDON, NEW_YORK).match(/M/g)).toHaveLength(1);
  expect(wayPath(TOKYO, LOS_ANGELES).match(/M/g)).toHaveLength(2);
  expect(wayPath(LONDON, LONDON)).toBe("");
});

it("guesses where somebody lives from their languages, and only from a country in them", () => {
  expect(likelyHome(["en-GB", "en-US"])).toBe("GB");
  expect(likelyHome(["en", "zh-Hant-TW"])).toBe("TW");
  expect(likelyHome(["en"])).toBeNull();
  setRegionLocale(AMERICAN);
  expect(likelyHome(["de-DE"])).toBe("DE");
});
