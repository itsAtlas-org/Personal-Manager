// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { sub } from "../testing";
import {
  addMonths,
  chargesAYear,
  chargesBetween,
  daysBetween,
  isDay,
  nextCancelBy,
  nextCharge,
} from "./recur";

describe("a day", () => {
  it("is a real one, within the years PM's Calendar draws", () => {
    expect(["2026-02-28", "2028-02-29", "1900-01-01", "2200-12-31"].every(isDay)).toBe(true);
    for (const bad of ["2026-02-29", "2026-2-1", "1899-12-31", "2201-01-01", "", null, 5]) {
      expect(isDay(bad), String(bad)).toBe(false);
    }
  });

  it("moved by months stays in the month it lands in", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
  });
});

describe("the charges", () => {
  it("are counted from the first, so a short month doesn't move the ones after it", () => {
    const rule = { from: "2026-01-31", every: 1, unit: "month" } as const;
    expect(chargesBetween(rule, "2026-01-01", "2026-05-31")).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
    ]);
  });

  it("of a 29 February come back to it", () => {
    const rule = { from: "2024-02-29", every: 1, unit: "year" } as const;
    expect(chargesBetween(rule, "2027-01-01", "2028-12-31")).toEqual(["2027-02-28", "2028-02-29"]);
  });

  it("of every four weeks keep their weekday over a clock change", () => {
    const rule = { from: "2026-03-02", every: 4, unit: "week" } as const;
    expect(chargesBetween(rule, "2026-03-02", "2026-05-01")).toEqual([
      "2026-03-02",
      "2026-03-30",
      "2026-04-27",
    ]);
  });

  it("never begin before the first", () => {
    const rule = { from: "2026-06-10", every: 1, unit: "week" } as const;
    expect(nextCharge(rule, "2026-01-01")).toBe("2026-06-10");
    expect(chargesBetween(rule, "2026-01-01", "2026-06-09")).toEqual([]);
  });

  it("the next one is today's, on the day", () => {
    const rule = { from: "2020-01-15", every: 1, unit: "month" } as const;
    expect(nextCharge(rule, "2026-12-15")).toBe("2026-12-15");
    expect(nextCharge(rule, "2026-12-16")).toBe("2027-01-15");
  });

  it("the next one is right for every rule, however long ago the first was", () => {
    for (const unit of ["week", "month", "year"] as const) {
      for (const every of [1, 2, 3, 6, 99]) {
        const rule = { from: "1950-12-31", every, unit };
        const next = nextCharge(rule, "2026-07-04");
        const [first] = chargesBetween(rule, "2026-07-04", "2200-12-31");
        const before = chargesBetween(rule, "1950-12-31", next);
        expect(next, `${every} ${unit}`).toBe(first);
        // Counted one by one from the start: the one before the last is already past.
        expect(before[before.length - 2] < "2026-07-04").toBe(true);
      }
    }
  });
});

describe("the last day to cancel", () => {
  it("is so many days before the next charge that can still be stopped", () => {
    const yearly = sub({ every: 1, unit: "year", from: "2026-03-01", cancelDays: 30 });
    expect(nextCancelBy(yearly, "2027-01-30")).toBe("2027-01-30");
    // The day after, this charge can't be stopped any more: the next one is a year on.
    expect(nextCancelBy(yearly, "2027-01-31")).toBe("2028-01-31");
    expect(daysBetween("2028-01-31", "2028-03-01")).toBe(30);
  });

  it("isn't there when nobody said how many days", () => {
    expect(nextCancelBy(sub(), "2026-05-01")).toBeNull();
  });
});

it("a year has 12 months, and a little over 52 weeks", () => {
  expect(chargesAYear({ every: 1, unit: "month" })).toBe(12);
  expect(chargesAYear({ every: 2, unit: "year" })).toBe(0.5);
  expect(chargesAYear({ every: 1, unit: "week" })).toBeCloseTo(52.18, 2);
});
