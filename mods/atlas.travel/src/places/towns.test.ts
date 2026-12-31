// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Naming a spot by the town it is in.

import { expect, it } from "vitest";
import { townAt } from "./towns";

const named = (north: number, east: number): string | null => {
  const town = townAt([east, north]);
  return town === null ? null : `${town.town}, ${town.country}`;
};

it("names the town a spot is in, and a large one before its boroughs", () => {
  expect(named(51.5, -0.12)).toBe("London, GB");
  expect(named(51.54, -0.14)).toBe("London, GB");
  expect(named(38.71, -9.14)).toBe("Lisbon, PT");
  expect(named(35.01, 135.77)).toBe("Kyoto, JP");
});

it("names the nearest one from outside any", () => {
  expect(named(38.8, -9.42)).not.toBeNull();
});

it("looks across the line where the map ends", () => {
  expect(named(-16.8, -179.98)?.endsWith("FJ")).toBe(true);
});

it("names nothing far out at sea", () => {
  expect(named(30, -40)).toBeNull();
  expect(named(89.9, 0)).toBeNull();
});
