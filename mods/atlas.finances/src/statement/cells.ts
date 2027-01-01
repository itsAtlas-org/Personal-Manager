// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading the cells of a statement: days in either order, and amounts as banks write them. What could be
// read two ways is never guessed: the caller asks.

import { AMOUNT_MOST, decimalsOf, isCurrency } from "../../../../src/kit/lib/money";
import { isDay } from "../money/recur";
import type { Day } from "../money/types";

/** Which comes first in a date such as 03/04/2026. */
export type Order = "dmy" | "mdy";

const MONTHS: ReadonlyMap<string, number> = (() => {
  const found = new Map<string, number>();
  for (const language of ["en", "de", "fr", "es", "it", "nl", "pt", "pl", "sv", "da", "nb"]) {
    for (const month of ["long", "short"] as const) {
      const format = new Intl.DateTimeFormat(language, { day: "numeric", month, timeZone: "UTC" });
      for (let m = 0; m < 12; m += 1) {
        const part = format.formatToParts(Date.UTC(2026, m, 9)).find((p) => p.type === "month");
        const name = part?.value.toLowerCase().replace(/\.$/, "") ?? "";
        // A name two languages use for different months is no help.
        if (/^\p{L}+$/u.test(name)) found.set(name, (found.get(name) ?? m) === m ? m : -1);
      }
    }
  }
  return found;
})();

const two = (n: number): string => String(n).padStart(2, "0");
const dayOf = (y: number, m: number, d: number): Day | null => {
  const day = `${y < 100 ? 2000 + y : y}-${two(m)}-${two(d)}`;
  return isDay(day) ? day : null;
};

const plainDate = (text: string): string =>
  text
    .trim()
    .replace(/[T\s,]+\d{1,2}[:.]\d{2}(?:[:.]\d{2})?.*$/, "")
    .trim();

const NUMBERS = /^(\d{1,2})\s?[-/. ]\s?(\d{1,2})\s?[-/. ]\s?(\d{4}|\d{2})$/;

/** The day a cell says, or null. `order` matters only to dates like 03/04/2026. */
export function readDate(cell: string, order: Order): Day | null {
  const text = plainDate(cell);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text) ?? /^(\d{4})(\d\d)(\d\d)$/.exec(text);
  if (m) return dayOf(Number(m[1]), Number(m[2]), Number(m[3]));
  m = NUMBERS.exec(text);
  if (m) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return order === "dmy" ? dayOf(y, b, a) : dayOf(y, a, b);
  }
  const words = text.toLowerCase().match(/\p{L}+|\d+/gu) ?? [];
  const month = words.map((w) => MONTHS.get(w) ?? -1).find((n) => n >= 0);
  const numbers = words.filter((w) => /^\d+$/.test(w)).map(Number);
  if (month === undefined || numbers.length !== 2 || words.length > 5) return null;
  const [d, y] = numbers[0] > 31 ? [numbers[1], numbers[0]] : numbers;
  return dayOf(y, month + 1, d);
}

export const looksLikeDate = (cell: string): boolean =>
  readDate(cell, "dmy") !== null || readDate(cell, "mdy") !== null;

/** The order a column's dates are in. `any`: none of them could be read two ways, so it doesn't matter.
 *  Null: they don't say, and the person has to. */
export function orderOf(cells: readonly string[]): Order | "any" | null {
  let [dmy, mdy, open] = [0, 0, 0];
  for (const cell of cells) {
    if (!NUMBERS.test(plainDate(cell))) continue;
    const [day, month] = [readDate(cell, "dmy"), readDate(cell, "mdy")];
    if (day !== null && month === null) dmy += 1;
    else if (month !== null && day === null) mdy += 1;
    else if (day !== month) open += 1;
  }
  if (dmy > 0 !== mdy > 0) return dmy > 0 ? "dmy" : "mdy";
  return dmy === 0 && open === 0 ? "any" : null;
}

/** The mark before the decimals. */
export type Point = "." | ",";

const bare = (cell: string): string =>
  cell.replace(/[\s'’\u00a0\u202f]/g, "").replace(/[\u2212\u2013\u2014]/g, "-");

/** Which mark a column's amounts have before their decimals, or null when none of them shows it: every
 *  mark there then parts thousands. */
export function pointOf(cells: readonly string[]): Point | null {
  const votes = { ".": 0, ",": 0 };
  for (const cell of cells) {
    const digits = bare(cell).replace(/[^\d.,]/g, "");
    const at = Math.max(digits.lastIndexOf("."), digits.lastIndexOf(","));
    if (at <= 0) continue;
    const mark = digits[at] as Point;
    const other = mark === "." ? "," : ".";
    if (digits.includes(other)) votes[mark] += 1;
    else if (digits.indexOf(mark) !== at) votes[other] += 1;
    else if (digits.length - at !== 4) votes[mark] += 1;
  }
  if (votes["."] === votes[","]) return null;
  return votes["."] > votes[","] ? "." : ",";
}

/** A cell's amount with its sign, in the currency's smallest unit. Undefined for an empty cell, null for one
 *  that is no amount. */
export function readMoney(
  cell: string,
  currency: string,
  point: Point | null,
): number | null | undefined {
  let text = bare(cell);
  if (text === "" || text === "-") return undefined;
  const around = /^\((.+)\)$/.exec(text);
  if (around) text = around[1];
  const debit = /D(?:R|B)?$/i.test(text);
  const minus = /^\D*-/.test(text) || text.endsWith("-") || around !== null || debit;
  // What is left over is a currency, a sign and nothing else.
  text = text.replace(/^[-+]*(?:\p{Sc}|[A-Z]{1,3}\p{Sc}?)?[-+]*(?=\d)/u, "");
  text = text.replace(/(?<=\d)[-+]?(?:\p{Sc}|\p{L}{1,3})?[-+]?$/u, "");
  if (!/^\d[\d.,]*$/.test(text)) return null;
  const parts = point === null ? [text] : text.split(point);
  if (parts.length > 2) return null;
  // What parts the thousands stands before three digits, or before two of them in Indian sums.
  if (/[.,]/.test(parts[0]) && !/^\d{1,3}(?:[.,]\d{2,3})*[.,]\d{3}$/.test(parts[0])) return null;
  const whole = parts[0].replace(/[.,]/g, "");
  const fraction = parts[1] ?? "";
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction)) return null;
  const amount = Math.round(Number(`${whole}.${fraction || 0}`) * 10 ** decimalsOf(currency));
  if (amount > AMOUNT_MOST) return null;
  return minus && amount !== 0 ? -amount : amount;
}

export const looksLikeMoney = (cell: string): boolean =>
  !looksLikeDate(cell) && typeof readMoney(cell, "EUR", pointOf([cell])) === "number";

const SIGNS: Readonly<Record<string, string>> = {
  "£": "GBP",
  "€": "EUR",
  $: "USD",
  US$: "USD",
  "¥": "JPY",
  "₹": "INR",
  "₩": "KRW",
  "₺": "TRY",
  zł: "PLN",
};

/** The currency a cell names, or null. */
export function readCurrency(cell: string): string | null {
  const text = cell.trim();
  if (SIGNS[text]) return SIGNS[text];
  const code = text.toUpperCase();
  return isCurrency(code) ? code : null;
}

/** The currency whose sign stands in a column of amounts, where all of them agree. */
export function currencyIn(cells: readonly string[]): string | null {
  const found = new Set<string>();
  for (const cell of cells) {
    const mark = /\p{Sc}|\b[A-Z]{3}\b/u.exec(cell)?.[0];
    const code = mark === undefined ? null : readCurrency(mark);
    if (code !== null) found.add(code);
  }
  return found.size === 1 ? [...found][0] : null;
}
