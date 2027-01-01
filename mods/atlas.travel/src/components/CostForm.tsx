// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One thing that was paid for, and what other currencies are worth in the person's own.

import { useState } from "react";
import { Select } from "../../../../src/kit";
import {
  amountText,
  currencies,
  currencyText,
  homeCurrency,
  readAmount,
} from "../../../../src/kit/lib/money";
import { categories, categoryText, isCategory, mainCurrency, sums } from "../trips/costs";
import { WHAT_MOST } from "../trips/stored";
import type { Budget, Cost, CostDraft, CostFor, Rates, Trip } from "../trips/types";
import { Field } from "./Field";
import { FormDialog, TextField } from "./FormDialog";
import { say } from "../../../../src/kit/lib/words";

function CurrencyField({
  label,
  value,
  none,
  onChange,
}: {
  label: string;
  value: string;
  /** What choosing no currency means, where that can be. */
  none?: string;
  onChange: (currency: string) => void;
}) {
  const { common, others } = currencies(value === "" ? "EUR" : value);
  const option = (code: string) => (
    <option key={code} value={code}>
      {currencyText(code)}
    </option>
  );
  return (
    <Field label={label}>
      {(field) => (
        <Select
          {...field}
          className="w-full"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          {none !== undefined && <option value="">{none}</option>}
          {common.map(option)}
          <optgroup label={say("Other currencies")}>{others.map(option)}</optgroup>
        </Select>
      )}
    </Field>
  );
}

export function CostForm({
  cost,
  trip,
  rates,
  onSave,
  onDelete,
  onClose,
}: {
  /** The one being changed, or null for a new one. */
  cost: Cost | null;
  trip: Trip;
  rates: Rates | null;
  onSave: (draft: CostDraft) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  // A new one starts with what the last one was paid in.
  const last = trip.costs[trip.costs.length - 1] as Cost | undefined;
  const [category, setCategory] = useState<CostFor>(cost?.category ?? "accommodation");
  const [currency, setCurrency] = useState(
    (cost ?? last)?.currency ?? rates?.into ?? homeCurrency(navigator.languages),
  );
  const [amount, setAmount] = useState(cost ? amountText(cost.amount, cost.currency) : "");
  const [what, setWhat] = useState(cost?.what ?? "");
  const [tried, setTried] = useState(false);
  const read = readAmount(amount, currency);
  return (
    <FormDialog
      title={cost === null ? say("Add a cost") : say("Edit this cost")}
      action={cost === null ? say("Add") : say("Save")}
      onSubmit={() => {
        setTried(true);
        if (read !== null) onSave({ category, amount: read, currency, what });
      }}
      onDelete={onDelete}
      onClose={onClose}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          label={say("Amount")}
          value={amount}
          most={20}
          number
          fault={tried && read === null ? say("Type an amount, such as 129.50.") : null}
          onChange={setAmount}
        />
        <CurrencyField label={say("Paid in")} value={currency} onChange={setCurrency} />
      </div>
      <Field label={say("For")}>
        {(field) => (
          <Select
            {...field}
            className="w-full"
            value={category}
            onChange={(e) => {
              if (isCategory(e.target.value)) setCategory(e.target.value);
            }}
          >
            {categories.map((one) => (
              <option key={one} value={one}>
                {categoryText(one)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <TextField
        label={say("What it was (optional)")}
        value={what}
        most={WHAT_MOST}
        onChange={setWhat}
      />
    </FormDialog>
  );
}

/** A rate as it was typed, or null for nothing, or undefined when it is none. */
function rateIn(text: string): number | null | undefined {
  const typed = text.trim().replace(",", ".");
  if (typed === "") return null;
  const rate = /^\d+(?:\.\d+)?$/.test(typed) ? Number(typed) : 0;
  return rate > 0 && Number.isFinite(rate) ? rate : undefined;
}

export function RatesForm({
  trips,
  rates,
  onSave,
  onClose,
}: {
  trips: readonly Trip[];
  rates: Rates | null;
  onSave: (rates: Rates | null) => void;
  onClose: () => void;
}) {
  const [into, setInto] = useState(rates?.into ?? "");
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(Object.entries(rates?.worth ?? {}).map(([c, rate]) => [c, String(rate)])),
  );
  const [tried, setTried] = useState(false);
  const others = sums(trips.flatMap((trip) => trip.costs))
    .map(({ currency }) => currency)
    .filter((currency) => currency !== into);
  const choose = (next: string) => {
    // Rates are for one currency: with another, none of them is right.
    setTyped(next === rates?.into ? typed : {});
    setInto(next);
  };
  const save = () => {
    setTried(true);
    if (into === "") {
      onSave(null);
      return;
    }
    const read = Object.entries(typed).map(([c, text]) => [c, rateIn(text)] as const);
    if (read.some(([, rate]) => rate === undefined)) return;
    onSave({
      into,
      worth: Object.fromEntries(read.flatMap(([c, rate]) => (rate ? [[c, rate] as const] : []))),
    });
  };
  return (
    <FormDialog
      title={say("Costs in one currency")}
      action={say("Save")}
      onSubmit={save}
      onClose={onClose}
    >
      <p className="text-sm leading-relaxed text-ink3">
        {say(
          "Travel looks up no exchange rates. Give the ones you want it to use, such as what your bank took. A currency without a rate is counted by itself.",
        )}
      </p>
      <CurrencyField
        label={say("Show costs in")}
        value={into}
        none={say("Each in its own currency")}
        onChange={choose}
      />
      {into !== "" &&
        others.map((currency) => (
          <TextField
            key={currency}
            label={say("1 {currency} in {into} (optional)", { currency, into })}
            value={typed[currency] ?? ""}
            most={20}
            number
            fault={
              tried && rateIn(typed[currency] ?? "") === undefined
                ? say("Type a rate, such as 0.86.")
                : null
            }
            onChange={(text) => setTyped({ ...typed, [currency]: text })}
          />
        ))}
    </FormDialog>
  );
}

/** What a trip may cost. */
export function BudgetForm({
  budget,
  trip,
  rates,
  onSave,
  onDelete,
  onClose,
}: {
  budget: Budget | null;
  trip: Trip;
  rates: Rates | null;
  onSave: (budget: Budget) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [currency, setCurrency] = useState(
    budget?.currency ?? mainCurrency(trip.costs, rates) ?? homeCurrency(navigator.languages),
  );
  const [amount, setAmount] = useState(budget ? amountText(budget.amount, budget.currency) : "");
  const [tried, setTried] = useState(false);
  const read = readAmount(amount, currency);
  const good = read !== null && read > 0;
  return (
    <FormDialog
      title={say("Budget")}
      action={say("Save")}
      onClose={onClose}
      onDelete={onDelete}
      onSubmit={() => {
        setTried(true);
        if (good) onSave({ amount: read, currency });
      }}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          label={say("What the trip may cost")}
          value={amount}
          most={20}
          number
          fault={tried && !good ? say("Type an amount, such as 129.50.") : null}
          onChange={setAmount}
        />
        <CurrencyField label={say("Currency")} value={currency} onChange={setCurrency} />
      </div>
    </FormDialog>
  );
}
