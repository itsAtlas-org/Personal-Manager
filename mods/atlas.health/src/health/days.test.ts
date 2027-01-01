// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { clockOf, dayOf, movedBy, stepsOf, stretchOf, titleOf } from "./days";

describe("the days on the page", () => {
  it("a week begins on Monday, also over a new year, and a month and a year on their first day", () => {
    expect(stretchOf("week", "2027-01-01")).toEqual({ from: "2026-12-28", to: "2027-01-04" });
    expect(stretchOf("week", "2026-03-01")).toEqual({ from: "2026-02-23", to: "2026-03-02" });
    expect(stretchOf("week", "2026-03-02").from).toBe("2026-03-02");
    expect(stretchOf("month", "2028-02-29")).toEqual({ from: "2028-02-01", to: "2028-03-01" });
    expect(stretchOf("year", "2026-07-09")).toEqual({ from: "2026-01-01", to: "2027-01-01" });
  });

  it("goes back and on by one of them, and back again to where it was", () => {
    for (const span of ["week", "month", "year"] as const) {
      const here = stretchOf(span, "2026-03-31");
      expect(movedBy(span, here, -1).to).toBe(here.from);
      expect(movedBy(span, movedBy(span, here, 1), -1)).toEqual(here);
    }
  });

  it("has a step for each day, and for each month of a year", () => {
    const steps = (span: "week" | "month" | "year", day: string) =>
      stepsOf(span, stretchOf(span, day));
    expect(steps("week", "2026-03-05")).toHaveLength(7);
    // The month the clocks change in has as many days as any other March.
    expect(steps("month", "2026-03-05")).toHaveLength(31);
    expect(steps("month", "2026-03-05")[30]).toMatchObject({ from: "2026-03-31", short: "31" });
    const months = steps("year", "2026-03-05");
    expect(months).toHaveLength(12);
    expect(months[1]).toMatchObject({ from: "2026-02-01", to: "2026-03-01" });
    expect(titleOf("month", stretchOf("month", "2026-03-05"))).toBe("March 2026");
  });

  it("shows a moment on the clock the person had there", () => {
    const at = Date.parse("2026-03-04T22:45:00Z") / 1000;
    const there = clockOf(at, 330);
    expect([dayOf(there), there.getHours(), there.getMinutes()]).toEqual(["2026-03-05", 4, 15]);
  });
});
