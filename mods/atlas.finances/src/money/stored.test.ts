// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { sub } from "../testing";
import { NAME_MOST, readSubscriptions, writeSubscriptions } from "./stored";
import { totals } from "./totals";

describe("what is stored", () => {
  it("comes back as it was", () => {
    const items = [
      sub(),
      sub({ id: "b2", cancelDays: 14, note: "The family plan", stopped: "2026-05-01" }),
    ];
    const raw = JSON.parse(JSON.stringify(writeSubscriptions(items)));
    expect(readSubscriptions(raw)).toEqual({ kind: "ok", value: items });
    expect(readSubscriptions(null)).toEqual({ kind: "none" });
  });

  it("is left alone when any of it can't be read", () => {
    const good = sub();
    const bad: unknown[] = [
      { ...good, amount: -1 },
      { ...good, amount: 9.5 },
      { ...good, currency: "gbp" },
      { ...good, every: 0 },
      { ...good, unit: "day" },
      { ...good, from: "2026-02-30" },
      { ...good, cancelDays: "3" },
      { ...good, name: " " },
      { ...good, id: "A B" },
      { ...good, stopped: "yesterday" },
      null,
    ];
    for (const item of bad) {
      expect(readSubscriptions({ v: 1, items: [good, item] }).kind, JSON.stringify(item)).toBe(
        "unreadable",
      );
    }
    for (const outside of [{ v: 2, items: [] }, { v: 1 }, [], "x"]) {
      expect(readSubscriptions(outside).kind).toBe("unreadable");
    }
    expect(readSubscriptions({ v: 1, items: [good, good] }).kind).toBe("unreadable");
  });

  it("has its words tidied and cut", () => {
    const got = readSubscriptions({ v: 1, items: [sub({ name: `${"x".repeat(100)}\n` })] });
    expect(got.kind === "ok" && got.value[0].name).toBe("x".repeat(NAME_MOST));
  });
});

describe("the totals", () => {
  it("bring every rhythm to a month and a year, and never add two currencies", () => {
    expect(
      totals([
        sub({ amount: 1000 }),
        sub({ amount: 12000, every: 1, unit: "year" }),
        sub({ amount: 3000, every: 3 }),
        sub({ amount: 500, currency: "EUR" }),
        sub({ amount: 99999, stopped: "2026-01-01" }),
      ]),
    ).toEqual([
      { currency: "GBP", month: 3000, year: 36000 },
      { currency: "EUR", month: 500, year: 6000 },
    ]);
  });
});
