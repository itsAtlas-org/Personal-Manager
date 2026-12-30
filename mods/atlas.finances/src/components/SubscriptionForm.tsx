// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The form for one subscription, new or already there.

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Button, DateField, Dialog, Input, Select } from "../../../../src/kit";
import { amountText, currencies, currencyText, readAmount } from "../money/amount";
import { nextCharge } from "../money/recur";
import { CANCEL_MOST, NAME_MOST, NOTE_MOST } from "../money/stored";
import type { Day, Subscription, SubscriptionDraft, Waiting } from "../money/types";
import { RHYTHMS, rhythmKey, rhythmText, type Rhythm } from "./words";

const WRONG = {
  name: "Give it a name.",
  amount: "Type an amount, such as 9.99.",
  rhythm: "Choose how often.",
  from: "Type a date, such as 14-02-2027.",
  cancel: `Type a number of days from 0 to ${CANCEL_MOST}, or leave it empty.`,
} as const;
type Fault = keyof typeof WRONG;

export function SubscriptionForm({
  sub,
  waiting,
  today,
  currency: startCurrency,
  onSave,
  onClose,
}: {
  /** The one being changed, or null for a new one. */
  sub: Subscription | null;
  /** What a new one starts from: an event that was brought in from a calendar. */
  waiting?: Waiting;
  today: Day;
  /** The currency a new one starts with. */
  currency: string;
  onSave: (draft: SubscriptionDraft) => void;
  onClose: () => void;
}) {
  const [shown] = useState(() => (sub ? nextCharge(sub, today) : (waiting?.next ?? "")));
  const [name, setName] = useState(sub?.name ?? waiting?.name ?? "");
  const [currency, setCurrency] = useState(sub?.currency ?? startCurrency);
  const [amount, setAmount] = useState(sub ? amountText(sub.amount, sub.currency) : "");
  // Null: PM couldn't tell how often the event repeats, and a guess would go by unseen.
  const [rhythm, setRhythm] = useState<Rhythm | null>(
    sub
      ? { every: sub.every, unit: sub.unit }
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
  const say = (fault: Fault): string | null => (tried && faults[fault] ? WRONG[fault] : null);

  const save = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (kept === null || rhythm === null || Object.values(faults).some(Boolean)) return;
    // The date shown for one that is already there is its next charge. Left alone, the day it is counted
    // from stays too: one from the 31st that shows 28-02 is still the 31st's.
    const same =
      sub !== null && from === shown && rhythm.every === sub.every && rhythm.unit === sub.unit;
    onSave({
      name,
      amount: kept,
      currency,
      ...rhythm,
      from: same ? sub.from : from,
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
          ? "Add a subscription"
          : sub.stopped
            ? `Start ${sub.name} again`
            : `Edit ${sub.name}`
      }
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId}>
            {sub === null ? "Add" : sub.stopped ? "Start again" : "Save"}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={save} className="mt-4 space-y-4">
        <Field label="Name" fault={say("name")}>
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
          <Field label="Amount" fault={say("amount")}>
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
          <Field label="Currency">
            {(field) => (
              <Select
                {...field}
                className="w-full"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {common.map(option)}
                {others.length > 0 && <optgroup label="Others">{others.map(option)}</optgroup>}
              </Select>
            )}
          </Field>
          <Field label="How often" fault={say("rhythm")}>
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
                    Choose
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
          <Field label="Next charge" fault={say("from")}>
            {({ id, "aria-describedby": describedBy }) => (
              <DateField
                id={id}
                ariaLabel="Next charge"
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
          label="Days ahead you have to cancel (optional)"
          about="30 means the last day to cancel is 30 days before a charge."
          fault={say("cancel")}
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
        <Field label="Note (optional)">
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

/** A control under its label, with one line about it or what is wrong with it. */
function Field({
  label,
  about,
  fault = null,
  children,
}: {
  label: string;
  about?: string;
  fault?: string | null;
  children: (field: {
    id: string;
    "aria-describedby": string | undefined;
    "aria-invalid": boolean | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const line = fault ?? about;
  return (
    <div className="space-y-1">
      <label id={`${id}-label`} htmlFor={id} className="block text-xs font-medium text-ink2">
        {label}
      </label>
      {children({
        id,
        "aria-describedby": line === undefined ? undefined : `${id}-line`,
        "aria-invalid": fault === null ? undefined : true,
      })}
      {line !== undefined && (
        <p
          id={`${id}-line`}
          className={fault === null ? "text-xs text-ink3" : "text-xs text-st-due"}
        >
          {line}
        </p>
      )}
    </div>
  );
}
