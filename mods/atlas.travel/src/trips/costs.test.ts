// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Adding up what trips cost.

import { expect, it } from "vitest";
import { cost } from "../testing";
import { byCategory, inOne, sums } from "./costs";

const costs = [
  cost({ amount: 10000 }),
  cost({ amount: 2550, category: "food" }),
  cost({ amount: 5000, currency: "USD", category: "food" }),
  cost({ amount: 3000, currency: "JPY", category: "fees" }),
];

it("each currency has a sum of its own", () => {
  expect(sums(costs)).toEqual([
    { currency: "EUR", amount: 12550 },
    { currency: "JPY", amount: 3000 },
    { currency: "USD", amount: 5000 },
  ]);
  expect(byCategory(costs).map(({ category, costs: c }) => [category, c.length])).toEqual([
    ["accommodation", 1],
    ["fees", 1],
    ["food", 2],
  ]);
});

it("only what has a rate from the person goes into their currency", () => {
  expect(inOne(sums(costs), null)).toEqual({ sums: sums(costs), converted: false });
  // 50 dollars at 0.9, and 3,000 yen, which have no cents.
  expect(inOne(sums(costs), { into: "EUR", worth: { USD: 0.9 } })).toEqual({
    sums: [
      { currency: "EUR", amount: 17050 },
      { currency: "JPY", amount: 3000 },
    ],
    converted: true,
  });
  expect(
    inOne([{ currency: "JPY", amount: 3000 }], { into: "EUR", worth: { JPY: 0.006 } }),
  ).toEqual({ sums: [{ currency: "EUR", amount: 1800 }], converted: true });
  expect(inOne([{ currency: "EUR", amount: 5 }], { into: "EUR", worth: {} }).converted).toBe(false);
});
