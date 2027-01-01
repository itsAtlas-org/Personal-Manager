// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The payments that came in from statements. The same payment can be in two files that overlap, and two real
// payments can look alike, so each file is counted: what it has more of than there is already is new.

import { AMOUNT_MOST, isCurrency } from "../../../../src/kit/lib/money";
import { isDay } from "../money/recur";
import type { Read } from "../money/stored";
import type { Day } from "../money/types";

export interface Payment {
  day: Day;
  /** In the currency's smallest unit. Minus is money out. */
  amount: number;
  currency: string;
  /** What the statement says it was for. */
  text: string;
  account: string;
}

export const TEXT_MOST = 80;
export const PAYMENTS_MOST = 8_000;
/** PM takes a value of 1 MiB; this leaves room for the rest of the call. */
const BYTES_MOST = 900_000;

const keyOf = (p: Payment): string =>
  [p.account, p.day, p.amount, p.currency, p.text.normalize("NFKC").toUpperCase()].join("\u001f");

export interface Merged {
  payments: Payment[];
  /** How many of the file's payments are new, and how many were here already. */
  fresh: number;
  here: number;
}

const newestFirst = (payments: Payment[]): Payment[] =>
  payments.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));

/** `kept` with what a file adds to it. */
export function merge(kept: readonly Payment[], file: readonly Payment[]): Merged {
  const left = new Map<string, number>();
  for (const p of kept) left.set(keyOf(p), (left.get(keyOf(p)) ?? 0) + 1);
  const fresh = file.filter((p) => {
    const key = keyOf(p);
    const n = left.get(key) ?? 0;
    if (n > 0) left.set(key, n - 1);
    return n === 0;
  });
  return {
    payments: newestFirst([...kept, ...fresh]),
    fresh: fresh.length,
    here: file.length - fresh.length,
  };
}

/** The account this file's payments are in already, most of them, or null: somebody who is about to add them
 *  under another name would count them twice. */
export function accountOf(kept: readonly Payment[], file: readonly Payment[]): string | null {
  let best: { account: string; here: number } = { account: "", here: 0 };
  for (const account of accounts(kept)) {
    const { here } = merge(
      kept,
      file.map((p) => ({ ...p, account })),
    );
    if (here > best.here) best = { account, here };
  }
  return best.here >= 3 || (best.here > 0 && best.here * 2 >= file.length) ? best.account : null;
}

export const accounts = (payments: readonly Payment[]): string[] =>
  [...new Set(payments.map((p) => p.account))].sort((a, b) => a.localeCompare(b));

export interface MonthSum {
  /** `YYYY-MM`. */
  month: string;
  sums: { currency: string; out: number; in: number }[];
  payments: Payment[];
}

/** What went out and came in, month by month, the newest first. Currencies are never added together. */
export function months(payments: readonly Payment[]): MonthSum[] {
  const found = new Map<string, MonthSum>();
  for (const p of payments) {
    const month = p.day.slice(0, 7);
    const one = found.get(month) ?? { month, sums: [], payments: [] };
    found.set(month, one);
    one.payments.push(p);
    let sum = one.sums.find((s) => s.currency === p.currency);
    if (!sum) one.sums.push((sum = { currency: p.currency, out: 0, in: 0 }));
    if (p.amount < 0) sum.out -= p.amount;
    else sum.in += p.amount;
  }
  for (const one of found.values()) one.sums.sort((a, b) => b.out - a.out);
  return [...found.values()].sort((a, b) => (a.month < b.month ? 1 : -1));
}

// ---- kept ----

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const areStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string");

/** One short row a payment: thousands of them have to fit. */
export function writePayments(payments: readonly Payment[]): unknown {
  const names = accounts(payments);
  const codes = [...new Set(payments.map((p) => p.currency))];
  const rows = payments.map((p) => [
    p.day,
    p.amount,
    codes.indexOf(p.currency),
    names.indexOf(p.account),
    p.text,
  ]);
  return { v: 1, accounts: names, currencies: codes, rows };
}

export function readPayments(raw: unknown): Read<readonly Payment[]> {
  if (raw === null) return { kind: "none" };
  const bad = { kind: "unreadable" } as const;
  if (!isFields(raw) || raw.v !== 1 || !Array.isArray(raw.rows)) return bad;
  const { accounts: names, currencies: codes } = raw;
  if (!areStrings(names) || !areStrings(codes) || !codes.every(isCurrency)) return bad;
  const value: Payment[] = [];
  for (const row of raw.rows as unknown[]) {
    if (!Array.isArray(row)) return bad;
    const [day, amount, code, name, text] = row as unknown[];
    const currency = codes[code as number];
    const account = names[name as number];
    if (!isDay(day) || typeof amount !== "number" || !Number.isSafeInteger(amount)) return bad;
    if (Math.abs(amount) > AMOUNT_MOST || typeof text !== "string") return bad;
    if (currency === undefined || account === undefined) return bad;
    value.push({ day, amount, currency, text, account });
  }
  return { kind: "ok", value };
}

/** As many of the newest as PM can keep. */
export function fitting(payments: readonly Payment[]): readonly Payment[] {
  let kept = payments.slice(0, PAYMENTS_MOST);
  const size = () => new TextEncoder().encode(JSON.stringify(writePayments(kept))).length;
  for (let bytes = size(); bytes > BYTES_MOST; bytes = size()) {
    kept = kept.slice(0, Math.floor(((kept.length * BYTES_MOST) / bytes) * 0.98));
  }
  return kept;
}
