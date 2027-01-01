// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One statement file on its way in: which column is what, the first time a bank's file comes, and what that
// makes of it, every time, before anything is kept.

import { useId, useMemo, useState, type FormEvent } from "react";
import { Button, Callout, Dialog, Input, Select } from "../../../../src/kit";
import { formatDateOnly, formatNumber } from "../../../../src/kit/lib/format";
import { currencies, currencyText, moneyText } from "../../../../src/kit/lib/money";
import {
  ABOVE_MOST,
  ACCOUNT_MOST,
  asksOrder,
  COLUMNS_MOST,
  findNames,
  guess,
  readStatement,
  settle,
  under,
  type Layout,
} from "../statement/layout";
import { accountOf, accounts, merge, months } from "../statement/payments";
import type { Statements } from "../statement/store";
import { Field } from "./Field";
import type { StatementFile } from "./StatementButton";
import { say, sayCommas, sayCount } from "../../../../src/kit/lib/words";

const NEW = "\u001fnew";
const SHOWN = 5;

export function StatementForm({
  file: { name, rows },
  statements,
  currency: home,
  onSave,
  onClose,
}: {
  file: StatementFile;
  statements: Statements;
  /** The currency to start with where the file names none. */
  currency: string;
  onSave: (layout: Layout, payments: ReturnType<typeof readStatement>["payments"]) => void;
  onClose: () => void;
}) {
  const { layouts, payments: kept } = statements;
  const [names, setNames] = useState(() => findNames(rows, layouts));
  const begin = (from: typeof names) => {
    const guessed = guess(rows, from, home);
    const known = layouts.find((l) => l.mark === guessed.mark);
    return { layout: known ? settle(known, rows, from) : guessed, known: known !== undefined };
  };
  const [first] = useState(() => begin(names));
  const [layout, setLayout] = useState(first.layout);
  /** The columns are shown to be matched. */
  const [matching, setMatching] = useState(!first.known);
  const change = (patch: Partial<Layout>) => setLayout((l) => ({ ...l, ...patch }));

  const read = useMemo(() => readStatement(rows, names, layout), [rows, names, layout]);
  const there = accounts(kept);
  const same = useMemo(() => accountOf(kept, read.payments), [kept, read.payments]);
  /** What the person chose; until then, the account that fits best. */
  const [chosen, setChosen] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const fits = same ?? (there.includes(layout.account) ? layout.account : null);
  const picked = chosen ?? fits ?? (there.length === 0 ? NEW : "");
  const account = (picked === NEW ? typed : picked).trim();
  const [tried, setTried] = useState(false);
  const formId = useId();

  const mine = useMemo(
    () => read.payments.map((p) => ({ ...p, account })),
    [read.payments, account],
  );
  const { fresh, here } = useMemo(() => merge(kept, mine), [kept, mine]);

  const save = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (account === "" || layout.order === null || fresh === 0) return;
    onSave({ ...layout, account }, mine);
  };

  const body = under(rows, names);
  const width = Math.min(COLUMNS_MOST, Math.max(0, ...body.map((r) => r.cells.length)));
  const example = (column: number) =>
    body.find((r) => r.cells[column])?.cells[column] ?? say("empty");
  const columns = Array.from({ length: width }, (_, i) => (
    <option key={i} value={i}>
      {`${names?.cells[i] || say("Column {x}", { x: i + 1 })}: ${example(i).slice(0, 30)}`}
    </option>
  ));
  const column = (label: string, value: number, set: (column: number) => void, about?: string) => (
    <Field label={label} about={about}>
      {(field) => (
        <Select
          {...field}
          className="w-full"
          value={value}
          onChange={(e) => set(Number(e.target.value))}
        >
          {columns}
        </Select>
      )}
    </Field>
  );
  const { amount } = layout;
  const { common, others } = currencies(layout.currency);
  const code = (c: string) => (
    <option key={c} value={c}>
      {currencyText(c)}
    </option>
  );
  const ordered = asksOrder(layout, rows, names);

  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Add a bank statement")}
      subtitle={name}
      widthClassName="max-w-2xl"
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={fresh === 0}>
            {fresh === 0
              ? say("Nothing new to add")
              : say("Add {fresh}", {
                  fresh: sayCount(fresh, "{n} payment", "{n} payments", { n: formatNumber(fresh) }),
                })}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={save} className="mt-4 space-y-5">
        {matching ? (
          <fieldset className="space-y-4">
            <legend className="mb-2 text-sm text-ink2">
              {say(
                "Say once which column is what. The next file like this one is read the same way.",
              )}
            </legend>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={say("The columns' names")}>
                {(field) => (
                  <Select
                    {...field}
                    className="w-full"
                    value={names?.line ?? ""}
                    onChange={(e) => {
                      const row = rows.find((r) => String(r.line) === e.target.value) ?? null;
                      setNames(row);
                      setLayout(begin(row).layout);
                    }}
                  >
                    <option value="">{say("The file has none")}</option>
                    {rows.slice(0, ABOVE_MOST).map((row) => (
                      <option key={row.line} value={row.line}>
                        {say("Line {line}: {slice}", {
                          line: row.line,
                          slice: sayCommas(row.cells.filter(Boolean)).slice(0, 40),
                        })}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {column(say("What it was for"), layout.text, (text) => change({ text }))}
              {column(say("Date"), layout.date, (date) =>
                setLayout((l) => settle({ ...l, date }, rows, names)),
              )}
              {ordered && (
                <Field
                  label={say("How the date is written")}
                  fault={
                    tried && layout.order === null
                      ? say("Choose one: they could be read both ways.")
                      : null
                  }
                >
                  {(field) => (
                    <Select
                      {...field}
                      className="w-full"
                      value={layout.order ?? ""}
                      onChange={(e) => change({ order: e.target.value as "dmy" | "mdy" })}
                    >
                      <option value="" disabled>
                        {say("Choose")}
                      </option>
                      <option value="dmy">{say("Day first, then the month")}</option>
                      <option value="mdy">{say("Month first, then the day")}</option>
                    </Select>
                  )}
                </Field>
              )}
              <Field label={say("The amounts are in")}>
                {(field) => (
                  <Select
                    {...field}
                    className="w-full"
                    value={amount.kind}
                    onChange={(e) => {
                      const at = amount.kind === "one" ? amount.column : amount.out;
                      change({
                        amount:
                          e.target.value === "one"
                            ? { kind: "one", column: at, minusOut: true }
                            : { kind: "two", out: at, in: Math.min(at + 1, width - 1) },
                      });
                    }}
                  >
                    <option value="one">{say("One column")}</option>
                    <option value="two">{say("Two columns, out and in")}</option>
                  </Select>
                )}
              </Field>
              {amount.kind === "one" ? (
                <>
                  {column(say("Amount"), amount.column, (at) =>
                    change({ amount: { ...amount, column: at } }),
                  )}
                  <Field label={say("An amount with a minus is")}>
                    {(field) => (
                      <Select
                        {...field}
                        className="w-full"
                        value={amount.minusOut ? "out" : "in"}
                        onChange={(e) =>
                          change({ amount: { ...amount, minusOut: e.target.value === "out" } })
                        }
                      >
                        <option value="out">{say("Money out")}</option>
                        <option value="in">{say("Money in, as on some card statements")}</option>
                      </Select>
                    )}
                  </Field>
                </>
              ) : (
                <>
                  {column(say("Money out"), amount.out, (out) =>
                    change({ amount: { ...amount, out } }),
                  )}
                  {column(say("Money in"), amount.in, (at) =>
                    change({ amount: { ...amount, in: at } }),
                  )}
                </>
              )}
              <Field label={say("Currency")}>
                {(field) => (
                  <Select
                    {...field}
                    className="w-full"
                    value={layout.currencies ?? layout.currency}
                    onChange={(e) =>
                      change(
                        /^\d+$/.test(e.target.value)
                          ? { currencies: Number(e.target.value) }
                          : { currencies: null, currency: e.target.value },
                      )
                    }
                  >
                    <optgroup label={say("All in")}>{common.map(code)}</optgroup>
                    <optgroup label={say("It says so in")}>{columns}</optgroup>
                    {others.length > 0 && (
                      <optgroup label={say("All in another")}>{others.map(code)}</optgroup>
                    )}
                  </Select>
                )}
              </Field>
              <Field label={say("Fee")}>
                {(field) => (
                  <Select
                    {...field}
                    className="w-full"
                    value={layout.fee ?? ""}
                    onChange={(e) =>
                      change({ fee: e.target.value === "" ? null : Number(e.target.value) })
                    }
                  >
                    <option value="">{say("No column for it")}</option>
                    {columns}
                  </Select>
                )}
              </Field>
              {layout.fee !== null && (
                <Field label={say("The fee is")}>
                  {(field) => (
                    <Select
                      {...field}
                      className="w-full"
                      value={layout.feeInside ? "in" : "on"}
                      onChange={(e) => change({ feeInside: e.target.value === "in" })}
                    >
                      <option value="on">{say("On top of the amount")}</option>
                      <option value="in">{say("In the amount already")}</option>
                    </Select>
                  )}
                </Field>
              )}
            </div>
          </fieldset>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink2">
            <p>{say("Read the way you set it up for the last file like this one.")}</p>
            <Button size="sm" type="button" onClick={() => setMatching(true)}>
              {say("Change the columns")}
            </Button>
          </div>
        )}

        <Found read={read} waits={layout.order === null} />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {there.length > 0 && (
            <Field
              label={say("Which account is it?")}
              fault={tried && picked === "" ? say("Choose an account.") : null}
            >
              {(field) => (
                <Select
                  {...field}
                  className="w-full"
                  value={picked}
                  onChange={(e) => setChosen(e.target.value)}
                >
                  <option value="" disabled>
                    {say("Choose")}
                  </option>
                  {there.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                  <option value={NEW}>{say("Another account")}</option>
                </Select>
              )}
            </Field>
          )}
          {picked === NEW && (
            <Field
              label={say("Name of the account")}
              about={say("Your own name for it, such as Everyday or Joint.")}
              fault={tried && account === "" ? say("Give the account a name.") : null}
            >
              {(field) => (
                <Input
                  {...field}
                  autoComplete="off"
                  maxLength={ACCOUNT_MOST}
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                />
              )}
            </Field>
          )}
        </div>
        {same !== null && account !== "" && account !== same ? (
          <Callout tone="warning">
            {say(
              "Payments in this file are here already, under {same}. Under another name they are counted twice.",
              { same },
            )}
          </Callout>
        ) : (
          here > 0 && (
            <p className="text-sm text-ink2">
              {sayCount(
                here,
                "{here} is here already and won't be counted again.",
                "{here} are here already and won't be counted again.",
                { here: sayCount(here, "{n} payment", "{n} payments", { n: formatNumber(here) }) },
              )}
            </p>
          )
        )}
      </form>
    </Dialog>
  );
}

/** What the file comes to, read this way: a wrong column shows here before anything is kept. */
function Found({ read, waits }: { read: ReturnType<typeof readStatement>; waits: boolean }) {
  const { payments, left } = read;
  if (waits)
    return (
      <p className="text-sm text-ink2">{say("Say how the date is written to see the payments.")}</p>
    );
  if (payments.length === 0) {
    return (
      <Callout tone="warning">
        {say("No payment could be read this way. Check the columns above.")}
      </Callout>
    );
  }
  const days = payments.map((p) => p.day).sort();
  const sums = new Map<string, { out: number; in: number }>();
  for (const { sums: of } of months(payments)) {
    for (const { currency, out, in: into } of of) {
      const sum = sums.get(currency) ?? { out: 0, in: 0 };
      sums.set(currency, { out: sum.out + out, in: sum.in + into });
    }
  }
  return (
    <section aria-label={say("What is in the file")} className="space-y-2 text-sm text-ink2">
      <p>
        {say("{n}, from {formatDateOnly} to {formatDateOnly2}.", {
          n: sayCount(payments.length, "{n} payment", "{n} payments", {
            n: formatNumber(payments.length),
          }),
          formatDateOnly: formatDateOnly(days[0]),
          formatDateOnly2: formatDateOnly(days[days.length - 1]),
        })}
        {[...sums].map(([currency, sum]) => (
          <span key={currency} className="font-num">
            {" "}
            {say("Out {out}, in {in}.", {
              out: moneyText(sum.out, currency),
              in: moneyText(sum.in, currency),
            })}
          </span>
        ))}
      </p>
      <div className="pm-scrollbars overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-ink3">
            <tr>
              <th className="py-1 pr-3 font-medium">{say("Date")}</th>
              <th className="py-1 pr-3 font-medium">{say("What it was for")}</th>
              <th className="py-1 pr-3 text-right font-medium">{say("Out")}</th>
              <th className="py-1 text-right font-medium">{say("In")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {payments.slice(0, SHOWN).map((p, i) => (
              <tr key={i}>
                <td className="whitespace-nowrap py-1 pr-3 font-num">{formatDateOnly(p.day)}</td>
                <td className="max-w-64 truncate py-1 pr-3" title={p.text}>
                  {p.text || say("No words")}
                </td>
                <td className="whitespace-nowrap py-1 pr-3 text-right font-num">
                  {p.amount < 0 && moneyText(-p.amount, p.currency)}
                </td>
                <td className="whitespace-nowrap py-1 text-right font-num">
                  {p.amount > 0 && moneyText(p.amount, p.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {left.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-ink3">
            {say("{n} left out", {
              n: sayCount(left.length, "{n} line", "{n} lines", { n: formatNumber(left.length) }),
            })}
          </summary>
          <p className="mt-1 text-xs text-ink3">
            {left.length > 20 ? (
              say("{join}, and more.", {
                join: left
                  .slice(0, 20)
                  .map(({ line, why }) => say("Line {line}: {why}", { line, why }))
                  .join(". "),
              })
            ) : (
              <>
                {left
                  .slice(0, 20)
                  .map(({ line, why }) => say("Line {line}: {why}", { line, why }))
                  .join(". ")}
                {"."}
              </>
            )}
          </p>
        </details>
      )}
    </section>
  );
}
