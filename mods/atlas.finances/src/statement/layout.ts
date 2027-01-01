// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a person says once about a bank's file: which column is what. The columns' names are how the next file
// from there is known again. PM guesses from those names to fill the form in, and the person confirms it.

import { AMOUNT_MOST, isCurrency } from "../../../../src/kit/lib/money";
import { tidyLine } from "../money/line";
import {
  currencyIn,
  looksLikeDate,
  looksLikeMoney,
  orderOf,
  pointOf,
  readCurrency,
  readDate,
  readMoney,
  type Order,
} from "./cells";
import type { Row } from "./csv";
import { TEXT_MOST, type Payment } from "./payments";
import { say } from "../../../../src/kit/lib/words";

/** Columns are counted from 0. */
export interface Layout {
  /** What the file is known again by. */
  mark: string;
  date: number;
  /** Null until it is known: a date there could be read two ways. */
  order: Order | null;
  text: number;
  amount:
    | { kind: "one"; column: number; /** An amount with a minus is money out. */ minusOut: boolean }
    | { kind: "two"; out: number; in: number };
  fee: number | null;
  /** The fee is in the amount already, so it isn't taken off once more. */
  feeInside: boolean;
  /** The column that names each payment's currency, or null when `currency` holds for all. */
  currencies: number | null;
  currency: string;
  /** The account the last of these files was for. */
  account: string;
}

export const COLUMNS_MOST = 60;
export const ACCOUNT_MOST = 40;
const MARK_MOST = 1_500;
/** How far down the names of the columns may be. */
export const ABOVE_MOST = 40;

/** What a file with these names is known by. One without names is known by how many columns it has. */
export const markOf = (names: Row | null, width: number): string =>
  names === null
    ? say("no names, {width}", { width })
    : names.cells
        .map((c) => c.toLowerCase())
        .join("\u001f")
        .slice(0, MARK_MOST);

/** The row with the columns' names, or null when the file has none. A layout that is known already is found
 *  by its names; any other by a row of words with a payment right under it. */
export function findNames(rows: readonly Row[], known: readonly Layout[]): Row | null {
  const top = rows.slice(0, ABOVE_MOST);
  const marks = new Set(known.map((l) => l.mark));
  const again = top.find((row) => marks.has(markOf(row, 0)));
  if (again) return again;
  const isPayment = (row: Row | undefined) =>
    row !== undefined && row.cells.some(looksLikeDate) && row.cells.some(looksLikeMoney);
  const first = top.findIndex(isPayment);
  const above = top[first - 1];
  if (!above) return null;
  const said = above.cells.filter((c) => c !== "");
  return said.length >= 3 && !said.some((c) => looksLikeDate(c) || looksLikeMoney(c))
    ? above
    : null;
}

/** The rows under the names. */
export const under = (rows: readonly Row[], names: Row | null): Row[] =>
  names === null ? [...rows] : rows.filter((row) => row.line > names.line);

const cellsOf = (rows: readonly Row[], column: number): string[] =>
  rows.map((row) => row.cells[column] ?? "").filter((c) => c !== "");

const NAMED = {
  // The day it was booked is the day every later export says too. One still on its way has none.
  date: [
    /complet|booked|booking|posted|posting|buchung/i,
    /date|datum|fecha|\bdata\b|\bdag\b|\btag\b/i,
  ],
  text: [
    /descri|details|payee|merchant|narrative|libell|omschrijving|verwendung|descrizione|concepto/i,
    /name|counterpart|reference|memo|text|particulars/i,
  ],
  amount: [
    /^(?!.*(?:balance|saldo|solde|fee)).*(?:amount|betrag|montant|importe|importo|bedrag|valor|value)/i,
  ],
  out: [/paid out|money out|debit|withdraw|spent|\bsoll\b|\bout\b|charges|d[ée]bit|cargo/i],
  in: [/paid in|money in|credit|deposit|received|\bhaben\b|\bin\b|cr[ée]dit|abono/i],
  fee: [/\bfees?\b|geb[üu]hr|\bfrais\b|commission/i],
  currency: [/currency|\bccy\b|w[äa]hrung|devise|moneda|valuta/i],
} as const;

/** A layout to start the form with. A column that nothing points to is the first that could be it. */
export function guess(rows: readonly Row[], names: Row | null, home: string): Layout {
  const body = under(rows, names).slice(0, 200);
  const width = Math.min(COLUMNS_MOST, Math.max(0, ...body.map((r) => r.cells.length)));
  const columns = Array.from({ length: width }, (_, i) => i);
  /** The share of a column's cells that are of a kind. */
  const share = (column: number, is: (cell: string) => boolean): number => {
    const cells = cellsOf(body, column);
    return cells.length === 0 ? 0 : cells.filter(is).length / cells.length;
  };
  const called = (what: keyof typeof NAMED, fits: (column: number) => boolean): number | null => {
    for (const name of NAMED[what]) {
      const found = columns.find((c) => name.test(names?.cells[c] ?? "") && fits(c));
      if (found !== undefined) return found;
    }
    return null;
  };
  const dated = (c: number) => share(c, looksLikeDate) > 0.5;
  const paid = (c: number) => share(c, looksLikeMoney) > 0.5;
  const words = (c: number) => !dated(c) && !paid(c);

  const date = called("date", dated) ?? columns.find(dated) ?? 0;
  const out = called("out", paid);
  const into = called("in", (c) => paid(c) && c !== out);
  const one = called("amount", paid);
  const two = out !== null && into !== null && one === null;
  const column = one ?? out ?? columns.find(paid) ?? 0;
  const longest = columns
    .filter((c) => c !== date && words(c))
    .map((c) => ({ c, size: cellsOf(body, c).join("").length }))
    .sort((a, b) => b.size - a.size)[0];
  const currencies = called(
    "currency",
    (c) => share(c, (cell) => readCurrency(cell) !== null) > 0.7,
  );
  const order = orderOf(cellsOf(body, date));
  return {
    mark: markOf(names, width),
    date,
    order: order === "any" ? "dmy" : order,
    text: called("text", words) ?? longest?.c ?? 0,
    amount: two
      ? { kind: "two", out, in: into }
      : { kind: "one", column, minusOut: cellsOf(body, column).some((c) => /-|\(/.test(c)) },
    fee: called("fee", (c) => paid(c) && c !== column),
    feeInside: false,
    currencies,
    currency: currencyIn(cellsOf(body, column)) ?? home,
    account: "",
  };
}

/** Whether a layout's order still fits this file: known now, or null when the person has to say. */
export function settle(layout: Layout, rows: readonly Row[], names: Row | null): Layout {
  const order = orderOf(cellsOf(under(rows, names), layout.date));
  if (order === null || order === "any") return layout;
  return { ...layout, order };
}

/** Whether the file has dates that could be read two ways, so that `order` is a question to ask. */
export const asksOrder = (layout: Layout, rows: readonly Row[], names: Row | null): boolean =>
  orderOf(cellsOf(under(rows, names), layout.date)) === null;

export interface Statement {
  payments: Payment[];
  /** Lines that hold no payment, and why. */
  left: { line: number; why: string }[];
}

/** The payments in a file. Minus is money out, with the fee in it. */
export function readStatement(rows: readonly Row[], names: Row | null, layout: Layout): Statement {
  const { amount, order } = layout;
  const body = under(rows, names);
  const found: Statement = { payments: [], left: [] };
  if (order === null) return found;
  const point = pointOf(
    (amount.kind === "one" ? [amount.column] : [amount.out, amount.in]).flatMap((c) =>
      cellsOf(body, c),
    ),
  );
  const feePoint = layout.fee === null ? null : (pointOf(cellsOf(body, layout.fee)) ?? point);
  for (const { line, cells } of body) {
    const leave = (why: string) => void found.left.push({ line, why });
    const at = (column: number) => cells[column] ?? "";
    const day = readDate(at(layout.date), order);
    if (day === null) {
      leave(say("no date"));
      continue;
    }
    const currency =
      layout.currencies === null ? layout.currency : readCurrency(at(layout.currencies));
    if (currency === null) {
      leave(say("no currency"));
      continue;
    }
    const read = (column: number) => readMoney(at(column), currency, point);
    let net: number | null | undefined;
    if (amount.kind === "one") {
      const value = read(amount.column);
      net = typeof value === "number" && !amount.minusOut ? -value : value;
    } else {
      const [out, into] = [read(amount.out), read(amount.in)];
      if (out === null || into === null) net = null;
      else if (out !== undefined || into !== undefined) {
        net = Math.abs(into ?? 0) - Math.abs(out ?? 0);
      }
    }
    const fee = layout.fee === null ? 0 : readMoney(at(layout.fee), currency, feePoint);
    if (net === undefined || net === null || fee === null) {
      leave(say("no amount"));
      continue;
    }
    if (!layout.feeInside) net -= Math.abs(fee ?? 0);
    if (net === 0) leave(say("nothing paid"));
    else if (Math.abs(net) > AMOUNT_MOST) leave(say("no amount"));
    else {
      found.payments.push({
        day,
        amount: net,
        currency,
        text: tidyLine(at(layout.text), TEXT_MOST),
        account: layout.account,
      });
    }
  }
  return found;
}

// ---- kept ----

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isColumn = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v < COLUMNS_MOST;

/** A layout out of PM's storage, or null when it isn't one. */
export function readLayout(raw: unknown): Layout | null {
  if (!isFields(raw) || !isFields(raw.amount)) return null;
  const { mark, date, order, text, amount, fee, feeInside, currencies, currency, account } = raw;
  if (typeof mark !== "string" || mark === "" || mark.length > MARK_MOST) return null;
  if (!isColumn(date) || !isColumn(text) || (order !== "dmy" && order !== "mdy")) return null;
  if ((fee !== null && !isColumn(fee)) || typeof feeInside !== "boolean") return null;
  if ((currencies !== null && !isColumn(currencies)) || !isCurrency(currency)) return null;
  if (typeof account !== "string" || account === "" || account.length > 2 * ACCOUNT_MOST)
    return null;
  let how: Layout["amount"];
  if (amount.kind === "one" && isColumn(amount.column) && typeof amount.minusOut === "boolean") {
    how = { kind: "one", column: amount.column, minusOut: amount.minusOut };
  } else if (amount.kind === "two" && isColumn(amount.out) && isColumn(amount.in)) {
    how = { kind: "two", out: amount.out, in: amount.in };
  } else return null;
  return { mark, date, order, text, amount: how, fee, feeInside, currencies, currency, account };
}
