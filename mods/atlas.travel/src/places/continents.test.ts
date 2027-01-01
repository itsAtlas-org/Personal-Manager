// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The continents, and the share of the world.

import { expect, it } from "vitest";
import { byContinent, PLACED, shareOfWorld, WORLD } from "./continents";
import { countries } from "./world";

it("every country the map knows is on one continent, and 195 of them count", () => {
  const known = countries().map((c) => c.code);
  expect(known.filter((code) => !PLACED.has(code))).toEqual([]);
  const counted = [...PLACED].filter(([, place]) => place.counted).map(([code]) => code);
  expect(counted.filter((code) => !known.includes(code))).toEqual([]);
  expect(WORLD).toBe(195);
});

it("puts countries together by continent, the one with the most first", () => {
  expect(byContinent(["JP", "PT", "FO", "NO"])).toEqual([
    { continent: "europe", countries: ["PT", "FO", "NO"], counted: 2, of: 44 },
    { continent: "asia", countries: ["JP"], counted: 1, of: 48 },
  ]);
});

it("says the share in whole percent, and never nothing for something", () => {
  expect(shareOfWorld([])).toBe(0);
  expect(shareOfWorld(["GI"])).toBe(0);
  expect(shareOfWorld(["PT"])).toBe(1);
  expect(shareOfWorld([...PLACED.keys()])).toBe(100);
});
