// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What came in from bank statements: month by month, and the payments that look like a subscription.

import { useState } from "react";
import { Button, ConfirmDialog } from "../../../../src/kit";
import { formatDateOnly, formatNumber } from "../../../../src/kit/lib/format";
import { moneyText } from "../../../../src/kit/lib/money";
import { accounts, months, type Payment } from "../statement/payments";
import type { Found } from "../statement/suggest";
import { Group } from "./Group";
import { monthText, rhythmText } from "./words";
import { say, sayCount } from "../../../../src/kit/lib/words";

const MONTHS_SHOWN = 6;

export function FoundInStatements({
  found,
  onAdd,
  onEdit,
  onLeaveOut,
}: {
  found: readonly Found[];
  onAdd: (found: Found) => void;
  onEdit: (found: Found) => void;
  onLeaveOut: (found: Found) => void;
}) {
  if (found.length === 0) return null;
  return (
    <Group title={say("These look like subscriptions")} help="finances-found">
      {found.map((one) => {
        const { draft, times, last } = one;
        return (
          <li
            key={one.key}
            className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 py-3"
          >
            <div className="min-w-0 flex-1 basis-56 space-y-0.5 text-xs text-ink3">
              <h3 className="break-words font-head text-base font-semibold text-ink">
                {draft.name}
              </h3>
              <p>
                <span className="font-num">{moneyText(draft.amount, draft.currency)}</span>
                {` · ${rhythmText(draft)}`}
              </p>
              <p>
                {say("Paid {times} times, last on {last}", { times, last: formatDateOnly(last) })}
              </p>
            </div>
            <div className="flex shrink-0 gap-1">
              <Button
                size="sm"
                variant="primary"
                aria-label={say("Add {name}", { name: draft.name })}
                onClick={() => onAdd(one)}
              >
                {say("Add")}
              </Button>
              <Button
                size="sm"
                aria-label={say("Change {name} first", { name: draft.name })}
                onClick={() => onEdit(one)}
              >
                {say("Change first")}
              </Button>
              <Button
                size="sm"
                variant="tertiary"
                aria-label={say("{name} isn't a subscription", { name: draft.name })}
                onClick={() => onLeaveOut(one)}
              >
                {say("Not one")}
              </Button>
            </div>
          </li>
        );
      })}
    </Group>
  );
}

export function StatementMonths({
  payments,
  onForget,
}: {
  payments: readonly Payment[];
  onForget: (account: string) => void;
}) {
  const [all, setAll] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  if (payments.length === 0) return null;
  const found = months(payments);
  return (
    <div className="space-y-4">
      <Group title={say("From your statements")} help="finances-statements">
        {(all ? found : found.slice(0, MONTHS_SHOWN)).map(({ month, sums, payments: paid }) => (
          <li key={month} className="py-3">
            <details>
              <summary className="cursor-pointer text-sm text-ink2">
                <span className="font-head font-semibold text-ink">{monthText(month)}</span>
                {sums.map(({ currency, out, in: into }) => (
                  <span key={currency} className="font-num">
                    {" "}
                    {say("· Out {out}, in {into}", {
                      out: moneyText(out, currency),
                      into: moneyText(into, currency),
                    })}
                  </span>
                ))}
              </summary>
              <ul className="mt-2 space-y-1 text-xs text-ink3">
                {paid.map((p, i) => (
                  <li key={i} className="flex justify-between gap-4">
                    <span className="min-w-0 break-words">
                      <span className="font-num">{formatDateOnly(p.day)}</span>
                      {` ${p.text || say("No words")}`}
                    </span>
                    <span className="shrink-0 font-num text-ink2">
                      {moneyText(p.amount, p.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </Group>
      {!all && found.length > MONTHS_SHOWN && (
        <Button size="sm" onClick={() => setAll(true)}>
          {say("Show all {n} months", { n: found.length })}
        </Button>
      )}
      <ul aria-label={say("Accounts")} className="space-y-1 text-xs text-ink3">
        {accounts(payments).map((account) => {
          const days = payments.filter((p) => p.account === account).map((p) => p.day);
          return (
            <li key={account} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words">
                {say("{account}: {n}, {formatDateOnly} to {formatDateOnly2}", {
                  account,
                  n: sayCount(days.length, "{n} payment", "{n} payments", {
                    n: formatNumber(days.length),
                  }),
                  formatDateOnly: formatDateOnly(days[days.length - 1]),
                  formatDateOnly2: formatDateOnly(days[0]),
                })}
              </span>
              <Button
                size="sm"
                variant="tertiary"
                aria-label={say("Delete the payments of {account}", { account })}
                onClick={() => setDeleting(account)}
              >
                {say("Delete")}
              </Button>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={deleting !== null}
        title={say("Delete the payments of {x}?", { x: deleting ?? "" })}
        confirmLabel={say("Delete")}
        danger
        initialFocus="cancel"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting !== null) onForget(deleting);
          setDeleting(null);
        }}
      >
        {say("Your subscriptions stay. To have the payments back, add the statements again.")}
      </ConfirmDialog>
    </div>
  );
}
