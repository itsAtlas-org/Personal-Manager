// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What trips cost, in sums: of one trip, or of a year.

import { Button, Collapsible } from "../../../../src/kit";
import { moneyText } from "../../../../src/kit/lib/money";
import { byCategory, categoryText, inOne, sums } from "../trips/costs";
import type { Cost, CostDraft, Rates } from "../trips/types";
import { Line } from "./Line";
import { say, sayList } from "../../../../src/kit/lib/words";

/** "about €1,240.50 and ¥3,000": in the person's own currency as far as they gave rates. */
export function costText(costs: readonly CostDraft[], rates: Rates | null): string {
  const { sums: all, converted } = inOne(sums(costs), rates);
  const text = sayList(all.map(({ amount, currency }) => moneyText(amount, currency)));
  return converted ? say("about {hours}", { hours: text }) : text;
}

/** One line for each thing that something was paid for. */
export function CategoryLines({
  costs,
  rates,
}: {
  costs: readonly CostDraft[];
  rates: Rates | null;
}) {
  return (
    <dl className="text-sm">
      {byCategory(costs).map(({ category, costs: some }) => (
        <div key={category} className="flex items-baseline justify-between gap-4 py-0.5">
          <dt className="min-w-0 text-ink">{categoryText(category)}</dt>
          <dd className="text-right font-num text-ink3">{costText(some, rates)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The costs of one trip: the sum, and all of them once it is unfolded. */
export function TripCosts({
  name,
  costs,
  rates,
  onEdit,
  onRates,
}: {
  name: string;
  costs: readonly Cost[];
  rates: Rates | null;
  onEdit: (cost: Cost) => void;
  onRates: () => void;
}) {
  if (costs.length === 0) return null;
  return (
    <Collapsible defaultOpen={false} title={say("Costs: {sum}", { sum: costText(costs, rates) })}>
      <ul aria-label={say("Costs of {name}", { name })} className="space-y-2 pt-2">
        {costs.map((cost) => {
          const { id, category, amount, currency, what } = cost;
          const paid = moneyText(amount, currency);
          return (
            <Line
              key={id}
              title={what === "" ? categoryText(category) : what}
              about={what === "" ? paid : `${paid} · ${categoryText(category)}`}
              onEdit={() => onEdit(cost)}
            />
          );
        })}
      </ul>
      {(rates !== null || sums(costs).length > 1) && (
        <Button size="sm" variant="tertiary" className="mt-2" onClick={onRates}>
          {rates === null ? say("Show in one currency") : say("Change the rates")}
        </Button>
      )}
    </Collapsible>
  );
}
