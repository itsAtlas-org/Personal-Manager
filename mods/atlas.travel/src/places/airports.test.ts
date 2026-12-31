// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Looking airports up: by their letters, by town, and by the other names people have for them.

import { expect, it } from "vitest";
import { airport, findAirports, findTowns } from "./airports";
import { AIRPORTS } from "./airports.data";
import { isCountry } from "./world";

const codes = (typed: string) => findAirports(typed, 6).map((a) => a.code);

it("every line of the list is an airport, each code once, in a country the map knows", () => {
  const lines = AIRPORTS.split("\n");
  expect(lines.length).toBeGreaterThan(5000);
  const seen = new Set<string>();
  for (const line of lines) {
    const [code] = line.split("|");
    const one = airport(code);
    expect(one, line).not.toBeNull();
    if (one === null) continue;
    expect(isCountry(one.country), line).toBe(true);
    expect(Math.abs(one.at[0]) <= 180 && Math.abs(one.at[1]) <= 90, line).toBe(true);
    seen.add(code);
  }
  expect(seen.size).toBe(lines.length);
});

it("finds one by its three letters, before anything else", () => {
  expect(codes("lhr")[0]).toBe("LHR");
  expect(airport("LHR")).toMatchObject({ town: "London", country: "GB" });
  expect(airport("???")).toBeNull();
  expect(airport(null)).toBeNull();
});

it("finds a town's airports, the large ones first, with or without its accents", () => {
  expect(codes("London").slice(0, 2)).toEqual(["LGW", "LHR"]);
  expect(codes("London")).toEqual(expect.arrayContaining(["LCY", "LTN", "STN"]));
  expect(codes("sao paulo")).toContain("GRU");
  expect(codes("Tokyo")).toEqual(expect.arrayContaining(["HND", "NRT"]));
});

it("offers nothing for one letter, or for what no airport is called", () => {
  expect(codes("l")).toEqual([]);
  expect(codes("Nowhere at all")).toEqual([]);
});

it("finds towns, each once", () => {
  expect(findTowns("lond", 6)).toContainEqual({ town: "London", country: "GB" });
  const found = findTowns("lond", 6).map((t) => `${t.town}:${t.country}`);
  expect(new Set(found).size).toBe(found.length);
});

it("gives the town an airport is for, not the village its runway is in", () => {
  const town = (code: string) => airport(code)?.town;
  expect(["ATH", "MXP", "KRK", "BRU", "STN", "CPH"].map(town)).toEqual([
    "Athens",
    "Milan",
    "Kraków",
    "Brussels",
    "London",
    "Copenhagen",
  ]);
});
