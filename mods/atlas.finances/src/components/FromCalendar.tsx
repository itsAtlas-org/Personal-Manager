// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One event that was brought in from a calendar. What it costs is mostly all that is missing, so that is
// typed right here; the form has the rest.

import { useId, useState, type FormEvent } from "react";
import { Button, Input, Select } from "../../../../src/kit";
import { currencies, currencyText, readAmount } from "../../../../src/kit/lib/money";
import type { Day, SubscriptionDraft, Waiting } from "../money/types";
import { dayText, rhythmText } from "./words";
import { say } from "../../../../src/kit/lib/words";

export function FromCalendar({
  waiting,
  today,
  currency: startCurrency,
  onAdd,
  onEdit,
  onLeaveOut,
}: {
  waiting: Waiting;
  today: Day;
  currency: string;
  onAdd: (draft: SubscriptionDraft) => void;
  onEdit: () => void;
  onLeaveOut: () => void;
}) {
  const { name, next, repeat } = waiting;
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(startCurrency);
  const [tried, setTried] = useState(false);
  const faultId = useId();
  const kept = readAmount(amount, currency);
  const wrong = tried && kept === null;
  const { common, others } = currencies(currency);
  const option = (code: string) => (
    <option key={code} value={code}>
      {currencyText(code)}
    </option>
  );

  const add = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (kept === null || repeat === null) return;
    onAdd({ name, amount: kept, currency, ...repeat, from: next, cancelDays: null, note: "" });
  };

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-56 space-y-0.5 text-xs text-ink3">
        <h3 className="break-words font-head text-base font-semibold text-ink">{name}</h3>
        <p>
          {repeat === null ? (
            say("PM can't tell how often · {next}", { next: dayText(next, today) })
          ) : (
            <>
              {rhythmText(repeat)}
              {" · "}
              {dayText(next, today)}
            </>
          )}
        </p>
        {wrong && (
          <p id={faultId} className="text-st-due">
            {say("Type an amount, such as 9.99.")}
          </p>
        )}
      </div>
      <form noValidate onSubmit={add} className="flex flex-wrap items-center gap-1">
        {repeat !== null && (
          <>
            <Input
              aria-label={say("What {name} costs", { name })}
              aria-invalid={wrong || undefined}
              aria-describedby={wrong ? faultId : undefined}
              className="max-w-24 font-num"
              inputMode="decimal"
              autoComplete="off"
              placeholder={say("Amount")}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <Select
              aria-label={say("The currency of {name}", { name })}
              className="max-w-32"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              {common.map(option)}
              {others.length > 0 && <optgroup label={say("Others")}>{others.map(option)}</optgroup>}
            </Select>
            <Button
              size="sm"
              variant="primary"
              type="submit"
              aria-label={say("Add {name}", { name })}
            >
              {say("Add")}
            </Button>
          </>
        )}
        <Button
          size="sm"
          type="button"
          aria-label={say("Fill in more of {name}", { name })}
          onClick={onEdit}
        >
          {repeat === null ? say("Fill in") : say("More")}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="tertiary"
          aria-label={say("Leave out {name}", { name })}
          onClick={onLeaveOut}
        >
          {say("Leave out")}
        </Button>
      </form>
    </li>
  );
}
