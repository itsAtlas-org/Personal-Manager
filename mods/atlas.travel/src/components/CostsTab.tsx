// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the trips cost: year by year, by what it was for, and the trips that cost the most.

import { useState } from "react";
import { Button, Select } from "../../../../src/kit";
import { formatNumber } from "../../../../src/kit/lib/format";
import { moneyText } from "../../../../src/kit/lib/money";
import { say, sayList } from "../../../../src/kit/lib/words";
import { inOne, mainCurrency, spentIn, sums } from "../trips/costs";
import { tripName } from "../trips/trip";
import type { CostDraft, Rates, Trip } from "../trips/types";
import { Bar } from "./Bar";
import { CategoryLines, costText } from "./Costs";
import { Section } from "./Section";
import { countText, whenText } from "./words";

const ALL = "all";
/** How many trips show before the person asks for the rest. */
const FIRST = 8;

/** The year a trip is paid for in: the one it began in, or "" when nobody knows. */
const yearOf = (trip: Trip): string => trip.from.slice(0, 4);

export function CostsTab({
  trips,
  rates,
  onTrip,
  onRates,
}: {
  trips: readonly Trip[];
  rates: Rates | null;
  onTrip: (id: string) => void;
  onRates: () => void;
}) {
  const [asked, setAsked] = useState(ALL);
  const [everyTrip, setEveryTrip] = useState(false);
  const paid = trips.filter((trip) => trip.costs.length > 0);
  const years = [...new Set(paid.map(yearOf))].sort().reverse();
  const year = years.includes(asked) ? asked : ALL;
  const all = paid.flatMap((trip) => trip.costs);
  const main = mainCurrency(all, rates);
  if (main === null) {
    return (
      <Section title={say("What the trips cost")} help="travel-costs">
        <p className="max-w-prose py-4 text-sm text-ink3">
          {say("No costs yet. Open a trip and choose Add a cost, and the sums are here.")}
        </p>
      </Section>
    );
  }
  const inMain = (costs: readonly CostDraft[]) => spentIn(main, costs, rates).amount;
  const chosen = paid.filter((trip) => year === ALL || yearOf(trip) === year);
  const costs = chosen.flatMap((trip) => trip.costs);
  const byYear = years.map((one) => {
    const some = paid.filter((trip) => yearOf(trip) === one).flatMap((trip) => trip.costs);
    return { year: one, costs: some, amount: inMain(some) };
  });
  const byTrip = chosen
    .map((trip) => ({ trip, amount: inMain(trip.costs) }))
    .sort((a, b) => b.amount - a.amount);
  const mostOfYear = Math.max(1, ...byYear.map(({ amount }) => amount));
  const mostOfTrip = Math.max(1, ...byTrip.map(({ amount }) => amount));
  const rest = spentIn(main, costs, rates).rest;
  const one = inOne(sums(costs), rates).sums;
  return (
    <div className="space-y-10">
      <Section
        title={
          year === ALL || year === ""
            ? say("What the trips cost")
            : say("What the trips that began in {year} cost", { year })
        }
        help="travel-costs"
        beside={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="tertiary" onClick={onRates}>
              {rates === null ? say("Show in one currency") : say("Change the rates")}
            </Button>
            <Select
              compact
              aria-label={say("Year")}
              value={year}
              onChange={(e) => setAsked(e.target.value)}
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y === "" ? say("No date") : y}
                </option>
              ))}
              <option value={ALL}>{say("All years")}</option>
            </Select>
          </div>
        }
      >
        <div className="grid gap-x-12 gap-y-6 pt-4 md:grid-cols-2">
          <div className="space-y-3">
            <div>
              <p className="font-num text-3xl font-semibold text-ink">{costText(costs, rates)}</p>
              <p className="font-num text-xs text-ink3">
                {one.length === 1 && chosen.length > 1
                  ? say("{trips}, {amount} a trip", {
                      trips: countText(chosen.length, "trip"),
                      amount: moneyText(Math.round(one[0].amount / chosen.length), one[0].currency),
                    })
                  : countText(chosen.length, "trip")}
              </p>
            </div>
            {rest.length > 0 && (
              <p className="text-xs text-ink3">
                {say("The bars show {currency} alone. Not in them: {sums}.", {
                  currency: main,
                  sums: sayList(rest.map((sum) => moneyText(sum.amount, sum.currency))),
                })}
              </p>
            )}
          </div>
          <CategoryLines costs={costs} rates={rates} />
        </div>
      </Section>
      {byYear.length > 1 && (
        <Section title={say("Year by year")}>
          <ul aria-label={say("Year by year")} className="space-y-2 pt-4">
            {byYear.map(({ year: y, costs: some, amount }) => (
              <li key={y}>
                <button
                  type="button"
                  aria-pressed={y === year}
                  className="grid w-full grid-cols-[4rem_minmax(0,1fr)_7rem] sm:grid-cols-[4rem_minmax(0,1fr)_10rem] items-center gap-3 rounded-[var(--radius-sm)] px-1 py-1 text-left text-sm transition hover:bg-surface aria-pressed:bg-accent-soft"
                  onClick={() => setAsked(y === year ? ALL : y)}
                >
                  <span className="font-num text-ink">{y === "" ? say("No date") : y}</span>
                  <Bar share={amount / mostOfYear} className="h-2.5" />
                  <span className="text-right font-num text-ink2">{costText(some, rates)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title={say("Trip by trip")}>
        <ul aria-label={say("Trip by trip")} className="space-y-2 pt-4">
          {(everyTrip ? byTrip : byTrip.slice(0, FIRST)).map(({ trip, amount }) => (
            <li key={trip.id}>
              <button
                type="button"
                className="grid w-full grid-cols-[minmax(0,1fr)_7rem] items-center gap-x-3 gap-y-1 rounded-[var(--radius-sm)] px-1 py-1 text-left text-sm transition hover:bg-surface sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_10rem]"
                onClick={() => onTrip(trip.id)}
              >
                <span className="min-w-0">
                  <span className="block truncate text-ink">{tripName(trip)}</span>
                  <span className="block truncate font-num text-xs text-ink3">
                    {whenText(trip)}
                  </span>
                </span>
                <Bar
                  share={amount / mostOfTrip}
                  className="order-last col-span-2 h-2 sm:order-none sm:col-span-1 sm:h-2.5"
                />
                <span className="text-right font-num text-ink2">{costText(trip.costs, rates)}</span>
              </button>
            </li>
          ))}
        </ul>
        {byTrip.length > FIRST && (
          <Button
            size="sm"
            variant="tertiary"
            aria-expanded={everyTrip}
            onClick={() => setEveryTrip(!everyTrip)}
          >
            {everyTrip
              ? say("Show fewer")
              : say("Show all {n}", { n: formatNumber(byTrip.length) })}
          </Button>
        )}
      </Section>
    </div>
  );
}
