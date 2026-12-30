// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the subscriptions come to. Currencies are never added together.

import { chargesAYear } from "./recur";
import type { Subscription } from "./types";

export interface Total {
  currency: string;
  /** In the currency's smallest unit. */
  month: number;
  year: number;
}

/** One total for each currency, the one with the most subscriptions first. */
export function totals(subs: readonly Subscription[]): Total[] {
  const found = new Map<string, { year: number; count: number }>();
  for (const sub of subs) {
    if (sub.stopped !== null) continue;
    const at = found.get(sub.currency) ?? { year: 0, count: 0 };
    at.year += sub.amount * chargesAYear(sub);
    at.count += 1;
    found.set(sub.currency, at);
  }
  return [...found]
    .sort(([a, x], [b, y]) => y.count - x.count || (a < b ? -1 : 1))
    .map(([currency, { year }]) => ({
      currency,
      month: Math.round(year / 12),
      year: Math.round(year),
    }));
}
