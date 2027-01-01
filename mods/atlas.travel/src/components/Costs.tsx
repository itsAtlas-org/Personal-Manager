// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What trips cost, in sums: of one trip, or of a year.

import { Button, Collapsible } from "../../../../src/kit";
import { moneyText } from "../../../../src/kit/lib/money";
import { formatNumber } from "../../../../src/kit/lib/format";
import { byCategory, categoryText, inOne, mainCurrency, spentIn, sums } from "../trips/costs";
import { daysBetween } from "../trips/days";
import { isExact } from "../trips/trip";
import type { Budget, Cost, CostDraft, Rates, Trip } from "../trips/types";
import { Bar } from "./Bar";
import { Line } from "./Line";
import { say, sayCount, sayList } from "../../../../src/kit/lib/words";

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
  const main = mainCurrency(costs, rates);
  const inMain = (some: readonly CostDraft[]) =>
    main === null ? 0 : spentIn(main, some, rates).amount;
  // Bars of sums in several currencies would compare what can't be compared.
  const bars = main !== null && spentIn(main, costs, rates).rest.length === 0;
  const rows = byCategory(costs);
  const most = Math.max(1, ...rows.map(({ costs: some }) => inMain(some)));
  return (
    <dl className="space-y-1.5 text-sm">
      {rows.map(({ category, costs: some }) => (
        <div key={category}>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="min-w-0 text-ink">{categoryText(category)}</dt>
            <dd className="text-right font-num text-ink3">{costText(some, rates)}</dd>
          </div>
          {bars && rows.length > 1 && <Bar share={inMain(some) / most} className="mt-0.5 h-1" />}
        </div>
      ))}
    </dl>
  );
}

/** The sum of one trip with its budget, what it was for, and every line of it. */
export function TripCosts({
  trip,
  name,
  rates,
  onEdit,
  onRates,
}: {
  trip: Trip;
  name: string;
  rates: Rates | null;
  onEdit: (cost: Cost) => void;
  onRates: () => void;
}) {
  const { costs, budget } = trip;
  const sum = inOne(sums(costs), rates);
  const only = sum.sums.length === 1 ? sum.sums[0] : null;
  const days = isExact(trip) && trip.from !== "" ? daysBetween(trip.from, trip.to) + 1 : 0;
  return (
    <div className="space-y-3">
      {costs.length > 0 && (
        <div>
          <p className="font-num text-2xl font-semibold text-ink">{costText(costs, rates)}</p>
          {only !== null && days > 1 && (
            <p className="text-xs text-ink3">
              {say("{amount} a day", {
                amount: moneyText(Math.round(only.amount / days), only.currency),
              })}
            </p>
          )}
        </div>
      )}
      {budget !== null && <Spent costs={costs} budget={budget} rates={rates} />}
      {costs.length > 0 && <CategoryLines costs={costs} rates={rates} />}
      {costs.length > 0 && (
        <Collapsible
          defaultOpen={costs.length <= 5}
          title={sayCount(costs.length, "{n} cost", "{n} costs", {
            n: formatNumber(costs.length),
          })}
        >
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
        </Collapsible>
      )}
      {(rates !== null || sums(costs).length > 1) && (
        <Button size="sm" variant="tertiary" onClick={onRates}>
          {rates === null ? say("Show in one currency") : say("Change the rates")}
        </Button>
      )}
    </div>
  );
}

/** How much of the budget is gone. */
function Spent({
  costs,
  budget,
  rates,
}: {
  costs: readonly CostDraft[];
  budget: Budget;
  rates: Rates | null;
}) {
  const { amount, rest } = spentIn(budget.currency, costs, rates);
  const left = budget.amount - amount;
  const money = (of: number) => moneyText(of, budget.currency);
  return (
    <div className="space-y-1 text-xs text-ink3">
      <Bar share={amount / budget.amount} over={left < 0} label={say("Spent of the budget")} />
      <p className="font-num">
        {left < 0
          ? say("{over} over the budget of {budget}", {
              over: money(-left),
              budget: money(budget.amount),
            })
          : say("{left} left of {budget}", { left: money(left), budget: money(budget.amount) })}
      </p>
      {rest.length > 0 && (
        <p>
          {say("Not counted in it: {sums}, which has no rate.", {
            sums: sayList(rest.map((one) => moneyText(one.amount, one.currency))),
          })}
        </p>
      )}
    </div>
  );
}
