// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whose flight a number is.

import { expect, it } from "vitest";
import { airlineOf, airlines } from "./airlines";

it("every line of the list is a code and a name, each code once and in order", () => {
  const codes = [...airlines().keys()];
  expect(codes.length).toBeGreaterThan(290);
  expect(codes).toEqual([...new Set(codes)].sort());
  for (const [code, name] of airlines()) {
    expect(code).toMatch(/^([A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])$/);
    expect(name).toBe(name.trim());
    expect(name.length, code).toBeGreaterThan(2);
    // The number is read back as this airline's, whatever digit it begins with.
    expect(airlineOf(`${code}8322`)).toBe(name);
  }
});

it("reads a number however it is written", () => {
  for (const number of ["BA117", "BA 117", "ba-0117", " BA117A ", "BA117/AA100", "BA117, AA100"]) {
    expect(airlineOf(number), number).toBe("British Airways");
  }
  expect(airlineOf("U28322")).toBe("easyJet");
  expect(airlineOf("EZY8322")).toBe("easyJet");
  expect(airlineOf("9W 12")).toBe("Jet Airways");
});

it("gives the letters of an airline it doesn't know, and nothing for no letters", () => {
  expect(airlineOf("QQ 12")).toBe("QQ");
  for (const number of ["", "117", "BA", "Flight 12", "BA 117 to Lisbon", "12345"]) {
    expect(airlineOf(number), number).toBeNull();
  }
});
