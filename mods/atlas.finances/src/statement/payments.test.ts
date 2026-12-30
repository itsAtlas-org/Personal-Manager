// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What came in from statements, and what it suggests. Every payment is invented.

import { describe, expect, it } from "vitest";
import { addDays, addMonths } from "../money/recur";
import { sub } from "../testing";
import {
  accountOf,
  fitting,
  merge,
  months,
  PAYMENTS_MOST,
  readPayments,
  writePayments,
  type Payment,
} from "./payments";
import { suggest } from "./suggest";

const pay = (
  day: string,
  amount: number,
  text = "Example Shop",
  change: Partial<Payment> = {},
) => ({
  day,
  amount,
  currency: "GBP",
  text,
  account: "Main",
  ...change,
});

describe("files that overlap", () => {
  const first = [pay("2026-11-01", -300), pay("2026-11-02", -300), pay("2026-11-02", -300)];

  it("no payment is counted twice, and two that look alike are two", () => {
    expect(merge([], first)).toMatchObject({ fresh: 3, here: 0 });
    const { payments } = merge([], first);
    expect(merge(payments, first)).toMatchObject({ fresh: 0, here: 3 });
    // The next file begins in the middle, and that day has a third one by now.
    const next = [...first.slice(1), pay("2026-11-02", -300), pay("2026-11-03", -100)];
    const both = merge(payments, next);
    expect(both).toMatchObject({ fresh: 2, here: 2 });
    expect(both.payments).toHaveLength(5);
    expect(both.payments[0].day).toBe("2026-11-03");
  });

  it("the case of the words is no difference; the account, the amount and the currency are", () => {
    const here = [pay("2026-11-01", -300)];
    const fresh = (p: Payment) => merge(here, [p]).fresh;
    expect(fresh(pay("2026-11-01", -300, "EXAMPLE SHOP"))).toBe(0);
    expect(fresh(pay("2026-11-01", 300))).toBe(1);
    expect(fresh(pay("2026-11-01", -300, "Example Shop", { currency: "EUR" }))).toBe(1);
    expect(fresh(pay("2026-11-01", -300, "Example Shop", { account: "Card" }))).toBe(1);
  });

  it("a file that is here already under another account is noticed", () => {
    expect(accountOf(first, first)).toBe("Main");
    expect(accountOf(first, [pay("2026-12-01", -300)])).toBeNull();
    expect(accountOf([], first)).toBeNull();
  });
});

describe("what is kept", () => {
  it("comes back as it was, and anything else is unreadable", () => {
    const all = [
      pay("2026-11-02", -300),
      pay("2026-11-01", 5, "", { currency: "JPY", account: "Card" }),
    ];
    const raw = JSON.parse(JSON.stringify(writePayments(all)));
    expect(readPayments(raw)).toEqual({ kind: "ok", value: all });
    expect(readPayments(null)).toEqual({ kind: "none" });
    for (const change of [{ v: 2 }, { rows: [["2026-11-02", 1.5, 0, 0, ""]] }, { accounts: [] }]) {
      expect(readPayments({ ...raw, ...change })).toEqual({ kind: "unreadable" });
    }
  });

  it("is the newest PM has room for", () => {
    const many = Array.from({ length: PAYMENTS_MOST + 5 }, (_, i) =>
      pay(addDays("2026-11-30", -Math.floor(i / 8)), -i, "x"),
    );
    expect(fitting(many)).toHaveLength(PAYMENTS_MOST);
    const long = many.map((p) => ({ ...p, text: "\u6771".repeat(80) }));
    const kept = fitting(long);
    expect(kept.length).toBeLessThan(PAYMENTS_MOST);
    expect(new TextEncoder().encode(JSON.stringify(writePayments(kept))).length).toBeLessThan(
      900_001,
    );
    expect(kept[0]).toEqual(long[0]);
  });

  it("is summed by month, each currency by itself", () => {
    const found = months([
      pay("2026-11-02", -300),
      pay("2026-10-31", 1000),
      pay("2026-11-01", -50, "", { currency: "EUR" }),
      pay("2026-11-01", 20),
    ]);
    expect(found.map((m) => [m.month, m.sums])).toEqual([
      [
        "2026-11",
        [
          { currency: "GBP", out: 300, in: 20 },
          { currency: "EUR", out: 50, in: 0 },
        ],
      ],
      ["2026-10", [{ currency: "GBP", out: 0, in: 1000 }]],
    ]);
  });
});

describe("what looks like a subscription", () => {
  const run = (text: string, amount: number, days: string[]) =>
    days.map((d) => pay(d, amount, text));
  const monthly = (text: string, amount: number, from = "2026-09-15", n = 3) =>
    run(
      text,
      amount,
      Array.from({ length: n }, (_, i) => addMonths(from, i)),
    );
  const names = (payments: Payment[], subs = [] as Parameters<typeof suggest>[1]) =>
    suggest(payments, subs, []).map((f) => [f.draft.name, f.draft.every, f.draft.unit]);

  it("the same payee at an even pace", () => {
    const found = suggest(monthly("CARD PAYMENT TO EXAMPLE MUSIC 8841 REF 12AB", -1099), [], []);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ times: 3, last: "2026-11-15" });
    expect(found[0].draft).toEqual({
      name: "Example Music",
      amount: 1099,
      currency: "GBP",
      every: 1,
      unit: "month",
      from: "2026-11-15",
      cancelDays: null,
      note: "",
    });
  });

  it("each pace, with weekends and short months moving the days", () => {
    const every = (days: number, n: number, end = "2026-11-28") =>
      Array.from({ length: n }, (_, i) => addDays(end, -days * i));
    expect(names(run("Paper", -200, every(7, 4)))).toEqual([["Paper", 1, "week"]]);
    expect(names(run("Paper", -200, every(28, 5)))).toEqual([["Paper", 4, "week"]]);
    expect(names(run("Water", -200, every(91, 3)))).toEqual([["Water", 3, "month"]]);
    expect(names(run("Domain", -200, every(365, 2)))).toEqual([["Domain", 1, "year"]]);
    const moved = ["2026-08-31", "2026-09-30", "2026-11-02", "2026-11-30"];
    expect(names(run("Gym", -200, moved))).toEqual([["Gym", 1, "month"]]);
  });

  it("is counted from the day of the month it mostly has", () => {
    const days = ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"];
    expect(suggest(run("Gym", -200, days), [], [])[0].draft.from).toBe("2027-03-31");
  });

  it("not a shop, not money in, not twice in two months, and not one that has stopped", () => {
    const shop = ["2026-11-01", "2026-11-04", "2026-11-05", "2026-11-19", "2026-11-20"];
    expect(names(run("Example Shop", -500, shop))).toEqual([]);
    expect(names(monthly("Example Employer", 150000))).toEqual([]);
    expect(names(monthly("Example Film", -799, "2026-10-01", 2))).toEqual([]);
    const over = monthly("Example Film", -799, "2026-01-05");
    expect(names([...over, pay("2026-11-30", -500)])).toEqual([]);
    // Another account's newer statement says nothing about this one.
    expect(names([...over, pay("2026-11-30", -500, "x", { account: "Card" })])).toHaveLength(1);
  });

  it("not the sums that happen to be alike in a shop somebody often goes to", () => {
    const often = Array.from({ length: 40 }, (_, i) =>
      pay(addDays("2026-08-20", 2 * i), -(500 + 37 * (i % 9)), "Corner Shop"),
    );
    const large = ["2026-09-04", "2026-10-05", "2026-11-04"].map((d, i) =>
      pay(d, -4000 - 150 * i, "Corner Shop"),
    );
    expect(names([...often, ...large])).toEqual([]);
    expect(names(large)).toHaveLength(1);
  });

  it("a price that went up is one, and two of the same payee are two", () => {
    const up = [...monthly("Example Film", -799), pay("2026-12-15", -899, "Example Film")];
    expect(suggest(up, [], [])).toMatchObject([{ draft: { amount: 899 }, times: 4 }]);
    const both = [
      ...monthly("Example Store", -299),
      ...monthly("Example Store", -1099, "2026-09-03"),
    ];
    const found = suggest(both, [], []);
    expect(found.map((f) => f.draft.amount)).toEqual([1099, 299]);
    expect(new Set(found.map((f) => f.key)).size).toBe(2);
    // One of them is there already: the other is still suggested.
    const one = sub({ name: "Example Store", amount: 299 });
    expect(suggest(both, [one], []).map((f) => f.draft.amount)).toEqual([1099]);
    expect(suggest(both, [one], [found[0].key])).toEqual([]);
  });

  it("not one that is there already, by its name or by what it costs and when", () => {
    const music = monthly("EXAMPLE MUSIC LTD", -1099);
    expect(names(music, [sub({ amount: 500 })])).toEqual([]);
    expect(names(music, [sub({ name: "Songs", from: "2026-01-14" })])).toEqual([]);
    expect(names(music, [sub({ name: "Songs", from: "2026-01-02" })])).toHaveLength(1);
    expect(names(music, [sub({ stopped: "2026-10-01" })])).toEqual([]);
  });
});
