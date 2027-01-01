// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What trips cost, added up: each currency by itself, and in one of them where the person said what the others are
// worth. Travel looks up no rate.

import { decimalsOf } from "../../../../src/kit/lib/money";
import { say } from "../../../../src/kit/lib/words";
import type { CostDraft, CostFor, Rates } from "./types";

const CATEGORIES: Readonly<Record<CostFor, string>> = {
  accommodation: say("Accommodation"),
  transport: say("Transport"),
  fees: say("Fees"),
  food: say("Food"),
  other: say("Other"),
};

export const categories = Object.keys(CATEGORIES) as readonly CostFor[];
export const isCategory = (value: unknown): value is CostFor =>
  (categories as readonly unknown[]).includes(value);
export const categoryText = (category: CostFor): string => CATEGORIES[category];

/** An amount in its currency's smallest unit. */
export interface Sum {
  currency: string;
  amount: number;
}

/** One line for each currency, the one with the most costs first. */
export function sums(costs: readonly CostDraft[]): Sum[] {
  const found = new Map<string, { amount: number; lines: number }>();
  for (const { currency, amount } of costs) {
    const have = found.get(currency) ?? { amount: 0, lines: 0 };
    found.set(currency, { amount: have.amount + amount, lines: have.lines + 1 });
  }
  return [...found]
    .sort(([a, x], [b, y]) => y.lines - x.lines || (a < b ? -1 : 1))
    .map(([currency, { amount }]) => ({ currency, amount }));
}

/** The same in the person's one currency. What has no rate stays as it was paid, after it. `converted` says
 *  whether a rate was used, since the sum is then only as right as the rate. */
export function inOne(
  of: readonly Sum[],
  rates: Rates | null,
): { sums: Sum[]; converted: boolean } {
  if (rates === null) return { sums: [...of], converted: false };
  const { into, worth } = rates;
  const whole = 10 ** decimalsOf(into);
  let amount = 0;
  let converted = false;
  let some = false;
  const rest: Sum[] = [];
  for (const sum of of) {
    const rate = worth[sum.currency] as number | undefined;
    if (sum.currency === into) amount += sum.amount;
    else if (rate === undefined) {
      rest.push(sum);
      continue;
    } else {
      amount += (sum.amount / 10 ** decimalsOf(sum.currency)) * rate * whole;
      converted = true;
    }
    some = true;
  }
  return {
    sums: [...(some ? [{ currency: into, amount: Math.round(amount) }] : []), ...rest],
    converted,
  };
}

/** What each category comes to, without the ones nothing was paid for. */
export const byCategory = (
  costs: readonly CostDraft[],
): { category: CostFor; costs: readonly CostDraft[] }[] =>
  categories
    .map((category) => ({ category, costs: costs.filter((c) => c.category === category) }))
    .filter(({ costs: some }) => some.length > 0);

/** What was spent in one currency, by the person's rates where they gave them. `rest` is what couldn't be counted
 *  in it, each currency by itself. */
export function spentIn(
  currency: string,
  costs: readonly CostDraft[],
  rates: Rates | null,
): { amount: number; converted: boolean; rest: Sum[] } {
  // What one of a currency is worth in the one that everything is shown in.
  const worth = (of: string): number | undefined =>
    of === rates?.into ? 1 : (rates?.worth[of] as number | undefined);
  let [amount, converted] = [0, false];
  const rest: Sum[] = [];
  for (const sum of sums(costs)) {
    const [from, into] = [worth(sum.currency), worth(currency)];
    if (sum.currency === currency) amount += sum.amount;
    else if (from === undefined || into === undefined) rest.push(sum);
    else {
      const whole = (sum.amount / 10 ** decimalsOf(sum.currency)) * (from / into);
      amount += Math.round(whole * 10 ** decimalsOf(currency));
      converted = true;
    }
  }
  return { amount, converted, rest };
}

/** The currency that bars are drawn in: the person's own, or the one most of the costs were paid in. */
export const mainCurrency = (costs: readonly CostDraft[], rates: Rates | null): string | null =>
  costs.length === 0 ? null : (rates?.into ?? sums(costs)[0].currency);
