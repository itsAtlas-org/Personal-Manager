// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import { setWords } from "../../../../src/kit/lib/words";
import { COUNTRIES_WITH_REGIONS, regionOf, regionsOf } from "./regions";
import { townSpot } from "./towns";

const of = (town: string, country: string) => {
  const at = townSpot({ town, country });
  if (at === null) throw new Error(`no town ${town}`);
  return regionOf({ town, country }, at)?.name ?? null;
};

afterEach(() => setWords("en", {}));

describe("the regions of a country", () => {
  it("are as many as people count", () => {
    const counts = Object.fromEntries(COUNTRIES_WITH_REGIONS.map((c) => [c, regionsOf(c).length]));
    expect(counts).toMatchObject({ US: 51, CA: 13, AU: 8, DE: 16, ES: 19, JP: 47, GB: 4, CH: 26 });
  });

  it("all have a name and a shape", () => {
    for (const country of COUNTRIES_WITH_REGIONS) {
      for (const { name, rings, box } of regionsOf(country)) {
        expect(name).not.toBe("");
        expect(rings.length).toBeGreaterThan(0);
        expect(box[2]).toBeGreaterThan(box[0]);
      }
    }
  });

  it("are found by where a town is, on a coast too", () => {
    expect(of("San Francisco", "US")).toBe("California");
    expect(of("New York City", "US")).toBe("New York");
    expect(of("Honolulu", "US")).toBe("Hawaii");
    expect(of("Edinburgh", "GB")).toBe("Scotland");
    expect(of("Barcelona", "ES")).toBe("Catalonia");
    expect(of("Nice", "FR")).toBe("Provence-Alpes-Côte d'Azur");
    expect(of("Venice", "IT")).toBe("Veneto");
    expect(of("Kyoto", "JP")).toBe("Kyoto");
  });

  it("know nothing of a country without them, or of the sea", () => {
    expect(regionsOf("PT")).toEqual([]);
    expect(regionOf({ town: "Nowhere", country: "US" }, [-40, 30])).toBeNull();
  });
});
