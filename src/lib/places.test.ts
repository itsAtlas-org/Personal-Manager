// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { insertFlatLine, OSM_CREDIT, oneLine, pinLine, SEARCH_CREDIT } from "./places";

describe("pinLine", () => {
  it("says what the pin is exact to, and No pin without one", () => {
    expect(pinLine(null)).toBe("No pin");
    expect(pinLine(undefined)).toBe("No pin");
    expect(pinLine({ precision: "building" })).toBe("Pinned to the building");
    expect(pinLine({ precision: "street" })).toBe("Pinned to the street");
    expect(pinLine({ precision: "postcode" })).toBe("Pinned to the postcode area");
    expect(pinLine({ precision: "city" })).toBe("Pinned to the town");
    expect(pinLine({ precision: "region" })).toBe("Pinned to the region");
    expect(pinLine({ precision: "country" })).toBe("Pinned to the country");
  });
});

describe("insertFlatLine", () => {
  it("puts the flat on its own line after the first", () => {
    expect(insertFlatLine("1 Example Road\nLeeds\nLS1 1AA", "Flat 4")).toBe(
      "1 Example Road\nFlat 4\nLeeds\nLS1 1AA",
    );
    expect(insertFlatLine("1 Example Road", " Flat 4 ")).toBe("1 Example Road\nFlat 4");
  });

  it("changes nothing for a blank flat", () => {
    expect(insertFlatLine("1 Example Road\nLeeds", "")).toBe("1 Example Road\nLeeds");
    expect(insertFlatLine("1 Example Road\nLeeds", "   ")).toBe("1 Example Road\nLeeds");
  });
});

describe("oneLine", () => {
  it("joins an address's lines with commas and drops the blank ones", () => {
    expect(oneLine("Lisbon\n\n Portugal \n")).toBe("Lisbon, Portugal");
    expect(oneLine("Lisbon")).toBe("Lisbon");
  });
});

describe("the credits", () => {
  it("name OpenStreetMap, and the footer names Photon", () => {
    expect(OSM_CREDIT).toBe("© OpenStreetMap contributors");
    expect(SEARCH_CREDIT).toBe("Search by Photon · © OpenStreetMap contributors");
  });
});
