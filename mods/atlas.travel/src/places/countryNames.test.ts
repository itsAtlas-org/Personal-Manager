// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A country's name where a town or an airport is asked for.

import { afterEach, expect, it } from "vitest";
import { BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";
import { countryNamed, offeredAirports, offeredTowns, onlyAirport } from "./countryNames";

afterEach(() => setRegionLocale(BRITISH));

const codes = (typed: string) => offeredAirports(typed, 6).map((a) => a.code);

it("offers a country's own airports for its name, the ones of its large towns first", () => {
  const found = offeredAirports("China", 6);
  expect(found.map((a) => a.country)).toEqual(Array(6).fill("CN"));
  expect(found.map((a) => a.town)).toEqual(expect.arrayContaining(["Shanghai", "Beijing"]));
  // The one in Sri Lanka is there for who types it in whole.
  expect(codes("China Bay")).toEqual(["TRR"]);
});

it("the airport of a town with the country's name still comes first", () => {
  expect(codes("Singapore")[0]).toBe("SIN");
  expect(codes("lhr")[0]).toBe("LHR");
  expect(codes("London").slice(0, 2)).toEqual(["LGW", "LHR"]);
});

it("offers a country's large towns", () => {
  const found = offeredTowns("china", 6);
  expect(found[0]).toEqual({ town: "Shanghai", country: "CN" });
  expect(new Set(found.map((t) => t.country))).toEqual(new Set(["CN"]));
  expect(offeredTowns("lond", 6)).toContainEqual({ town: "London", country: "GB" });
  // A town without an airport of its own.
  expect(offeredTowns("kyo", 6)).toContainEqual({ town: "Kyoto", country: "JP" });
});

it("knows a country by its name in English, in the person's language, and by others", () => {
  expect(["china", "usa", "turkey", "deutschland"].map(countryNamed)).toEqual([
    ...["CN", "US", "TR", "DE"],
  ]);
  expect(countryNamed("atlantis")).toBeNull();
});

it("says a country's airport only where it has one", () => {
  expect(onlyAirport("MT")?.code).toBe("MLA");
  expect(onlyAirport("CN")).toBeNull();
});
