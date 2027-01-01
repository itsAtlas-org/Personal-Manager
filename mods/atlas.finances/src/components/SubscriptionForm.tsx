// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The form for one subscription, new or already there.

import { useId, useState, type FormEvent } from "react";
import { Button, DateField, Dialog, Input, Select } from "../../../../src/kit";
import { amountText, currencies, currencyText, readAmount } from "../../../../src/kit/lib/money";
import { nextCharge } from "../money/recur";
import { CANCEL_MOST, NAME_MOST, NOTE_MOST } from "../money/stored";
import type { Day, Subscription, SubscriptionDraft, Waiting } from "../money/types";
import { Field } from "./Field";
import { RHYTHMS, rhythmKey, rhythmText, type Rhythm } from "./words";
import { say } from "../../../../src/kit/lib/words";

const WRONG = {
  name: say("Give it a name."),
  amount: say("Type an amount, such as 9.99."),
  rhythm: say("Choose how often."),
  from: say("Type a date, such as 14-02-2027."),
  cancel: say("Type a number of days from 0 to {cancelmost}, or leave it empty.", {
    cancelmost: CANCEL_MOST,
  }),
} as const;
type Fault = keyof typeof WRONG;

export function SubscriptionForm({
  sub,
  waiting,
  start,
  today,
  currency: startCurrency,
  onSave,
  onClose,
}: {
  /** The one being changed, or null for a new one. */
  sub: Subscription | null;
  /** What a new one starts from: an event that was brought in from a calendar. */
  waiting?: Waiting;
  /** What a new one starts from: payments that look like one. */
  start?: SubscriptionDraft;
  today: Day;
  /** The currency a new one starts with. */
  currency: string;
  onSave: (draft: SubscriptionDraft) => void;
  onClose: () => void;
}) {
  const begun = sub ?? start ?? null;
  const [shown] = useState(() => (begun ? nextCharge(begun, today) : (waiting?.next ?? "")));
  const [name, setName] = useState(begun?.name ?? waiting?.name ?? "");
  const [currency, setCurrency] = useState(begun?.currency ?? startCurrency);
  const [amount, setAmount] = useState(begun ? amountText(begun.amount, begun.currency) : "");
  // Null: PM couldn't tell how often the event repeats, and a guess would go by unseen.
  const [rhythm, setRhythm] = useState<Rhythm | null>(
    begun
      ? { every: begun.every, unit: begun.unit }
      : waiting
        ? waiting.repeat
        : { every: 1, unit: "month" },
  );
  const [from, setFrom] = useState<Day>(shown);
  const [dateRefused, setDateRefused] = useState(false);
  const [cancel, setCancel] = useState(sub?.cancelDays?.toString() ?? "");
  const [note, setNote] = useState(sub?.note ?? "");
  const [tried, setTried] = useState(false);
  const formId = useId();

  const kept = readAmount(amount, currency);
  const days = cancel.trim();
  const faults: Record<Fault, boolean> = {
    name: name.trim() === "",
    amount: kept === null,
    rhythm: rhythm === null,
    from: from === "" || dateRefused,
    cancel: days !== "" && !(/^\d{1,3}$/.test(days) && Number(days) <= CANCEL_MOST),
  };
  const saying = (fault: Fault): string | null => (tried && faults[fault] ? WRONG[fault] : null);

  const save = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (kept === null || rhythm === null || Object.values(faults).some(Boolean)) return;
    // The date shown for one that is already there is its next charge. Left alone, the day it is counted
    // from stays too: one from the 31st that shows 28-02 is still the 31st's.
    const same =
      begun !== null &&
      from === shown &&
      rhythm.every === begun.every &&
      rhythm.unit === begun.unit;
    onSave({
      name,
      amount: kept,
      currency,
      ...rhythm,
      from: same ? begun.from : from,
      cancelDays: days === "" ? null : Number(days),
      note,
    });
  };

  const offered =
    rhythm === null || RHYTHMS.some((r) => rhythmKey(r) === rhythmKey(rhythm))
      ? RHYTHMS
      : [rhythm, ...RHYTHMS];
  const { common, others } = currencies(currency);
  const option = (code: string) => (
    <option key={code} value={code}>
      {currencyText(code)}
    </option>
  );

  return (
    <Dialog
      open
      onClose={onClose}
      title={
        sub === null
          ? say("Add a subscription")
          : sub.stopped
            ? say("Start {name} again", { name: sub.name })
            : say("Edit {name}", { name: sub.name })
      }
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" type="submit" form={formId}>
            {sub === null ? say("Add") : sub.stopped ? say("Start again") : say("Save")}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={save} className="mt-4 space-y-4">
        <Field label={say("Name")} fault={saying("name")}>
          {(field) => (
            <Input
              {...field}
              value={name}
              maxLength={NAME_MOST}
              autoComplete="off"
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={say("Amount")} fault={saying("amount")}>
            {(field) => (
              <Input
                {...field}
                className="font-num"
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
          </Field>
          <Field label={say("Currency")}>
            {(field) => (
              <Select
                {...field}
                className="w-full"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {common.map(option)}
                {others.length > 0 && (
                  <optgroup label={say("Others")}>{others.map(option)}</optgroup>
                )}
              </Select>
            )}
          </Field>
          <Field label={say("How often")} fault={saying("rhythm")}>
            {(field) => (
              <Select
                {...field}
                className="w-full"
                value={rhythm === null ? "" : rhythmKey(rhythm)}
                onChange={(e) => {
                  const next = offered.find((r) => rhythmKey(r) === e.target.value);
                  if (next) setRhythm(next);
                }}
              >
                {rhythm === null && (
                  <option value="" disabled>
                    {say("Choose")}
                  </option>
                )}
                {offered.map((r) => (
                  <option key={rhythmKey(r)} value={rhythmKey(r)}>
                    {rhythmText(r)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={say("Next charge")} fault={saying("from")}>
            {({ id, "aria-describedby": describedBy }) => (
              <DateField
                id={id}
                ariaLabel={say("Next charge")}
                value={from}
                clearable={false}
                refused={dateRefused || (tried && faults.from)}
                describedBy={describedBy}
                onCommit={setFrom}
                onReject={() => setDateRefused(true)}
                onAccept={() => setDateRefused(false)}
                className="w-full px-3 py-2 text-sm"
              />
            )}
          </Field>
        </div>
        <Field
          label={say("Days ahead you have to cancel (optional)")}
          about={say("30 means the last day to cancel is 30 days before a charge.")}
          fault={saying("cancel")}
        >
          {(field) => (
            <Input
              {...field}
              className="font-num"
              inputMode="numeric"
              autoComplete="off"
              value={cancel}
              onChange={(e) => setCancel(e.target.value)}
            />
          )}
        </Field>
        <Field label={say("Note (optional)")}>
          {(field) => (
            <Input
              {...field}
              value={note}
              maxLength={NOTE_MOST}
              autoComplete="off"
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
