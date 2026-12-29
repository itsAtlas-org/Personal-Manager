// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { isDaytime, nextTransition, sunTimes } from "./solar";

// Published sunrise and sunset for 29 December 2026, in UTC, at places far apart in longitude.
const PLACES = [
  { name: "London", at: [51.51, -0.13], rise: "2026-12-29T08:06Z", set: "2026-12-29T15:59Z" },
  {
    name: "Los Angeles",
    at: [34.05, -118.24],
    rise: "2026-12-29T14:57Z",
    set: "2026-12-30T00:52Z",
  },
  { name: "Tokyo", at: [35.68, 139.69], rise: "2026-12-28T21:50Z", set: "2026-12-29T07:36Z" },
  { name: "Sydney", at: [-33.87, 151.21], rise: "2026-12-28T18:47Z", set: "2026-12-29T09:09Z" },
] as const;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("sunrise and sunset", () => {
  for (const { name, at, rise, set } of PLACES) {
    const [sunrise, sunset] = [Date.parse(rise), Date.parse(set)];

    it(`are within a few minutes of the published times in ${name}, all day long`, () => {
      // From an hour before sunrise to an hour after sunset it is one day there, across noon UTC too.
      for (let t = sunrise - HOUR; t <= sunset + HOUR; t += HOUR) {
        const times = sunTimes(new Date(t), at[0], at[1]);
        expect(Math.abs(times.sunrise!.getTime() - sunrise)).toBeLessThan(5 * MINUTE);
        expect(Math.abs(times.sunset!.getTime() - sunset)).toBeLessThan(5 * MINUTE);
      }
    });

    it(`make it day between them and night outside them in ${name}`, () => {
      const day = (t: number) => isDaytime(new Date(t), at[0], at[1]);
      for (let t = sunrise + 10 * MINUTE; t < sunset - 10 * MINUTE; t += HOUR / 2)
        expect(day(t), new Date(t).toISOString()).toBe(true);
      for (let t = sunset + 10 * MINUTE; t < sunrise + 24 * HOUR - 10 * MINUTE; t += HOUR / 2)
        expect(day(t), new Date(t).toISOString()).toBe(false);
    });

    it(`give the next change in ${name}`, () => {
      const next = (t: number) => nextTransition(new Date(t), at[0], at[1])!.getTime();
      expect(Math.abs(next(sunrise + HOUR) - sunset)).toBeLessThan(5 * MINUTE);
      expect(Math.abs(next(sunset + HOUR) - (sunrise + 24 * HOUR))).toBeLessThan(5 * MINUTE);
      expect(Math.abs(next(sunrise - HOUR) - sunrise)).toBeLessThan(5 * MINUTE);
    });
  }

  it("say so where the sun does not rise or set", () => {
    expect(sunTimes(new Date("2026-06-21T12:00Z"), 80, 0).alwaysUp).toBe(true);
    expect(sunTimes(new Date("2026-12-21T12:00Z"), 80, 0).alwaysDown).toBe(true);
  });
});
