// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading back what PM's storage holds. It can be from another version of this mod, or from a backup
// that was changed, so nothing in it is trusted: a value whose outside is wrong, or an item that isn't a
// subscription, makes the whole of it "unreadable", and the store then leaves it alone. Dropping only
// the bad item would lose it at the next save.

import { AMOUNT_MOST, isCurrency } from "../../../../src/kit/lib/money";
import { tidyLine } from "./line";
import { EVERY_MOST, isDay } from "./recur";
import type { Subscription, SubscriptionDraft } from "./types";

export type Read<T> = { kind: "none" } | { kind: "ok"; value: T } | { kind: "unreadable" };

export const NAME_MOST = 80;
export const NOTE_MOST = 300;
/** The furthest ahead a subscription may have to be cancelled, in days. */
export const CANCEL_MOST = 365;
/** The most a person can add. Far more than anyone has, and few enough for the Calendar's 2,000 dates
 *  to reach well ahead. */
export const SUBSCRIPTIONS_MOST = 300;

type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isWhole = (v: unknown, least: number, most: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= least && v <= most;

/** A draft with its words tidied, or null when it isn't one to keep. */
export function readDraft(raw: unknown): SubscriptionDraft | null {
  if (!isFields(raw)) return null;
  const { name, amount, currency, every, unit, from, cancelDays, note } = raw;
  if (typeof name !== "string" || typeof note !== "string") return null;
  if (!isWhole(amount, 0, AMOUNT_MOST) || !isCurrency(currency)) return null;
  if (!isWhole(every, 1, EVERY_MOST)) return null;
  if (unit !== "week" && unit !== "month" && unit !== "year") return null;
  if (!isDay(from) || (cancelDays !== null && !isWhole(cancelDays, 0, CANCEL_MOST))) return null;
  const line = tidyLine(name, NAME_MOST);
  if (line === "") return null;
  return {
    name: line,
    amount,
    currency,
    every,
    unit,
    from,
    cancelDays,
    note: tidyLine(note, NOTE_MOST),
  };
}

function readOne(raw: unknown): Subscription | null {
  const draft = readDraft(raw);
  if (!draft || !isFields(raw)) return null;
  const { id, stopped } = raw;
  if (typeof id !== "string" || !/^[a-z0-9-]{1,64}$/.test(id)) return null;
  if (stopped !== null && !isDay(stopped)) return null;
  // Finances 1.0 had no `source`.
  const source = raw.source ?? null;
  if (source !== null && (typeof source !== "string" || source === "")) return null;
  return { id, ...draft, stopped, source };
}

export function readSubscriptions(raw: unknown): Read<readonly Subscription[]> {
  if (raw === null) return { kind: "none" };
  if (!isFields(raw) || raw.v !== 1 || !Array.isArray(raw.items)) return { kind: "unreadable" };
  const items = raw.items.map(readOne);
  const ids = new Set(items.map((s) => s?.id));
  if (items.includes(null) || ids.size !== items.length) return { kind: "unreadable" };
  return { kind: "ok", value: items as Subscription[] };
}

export const writeSubscriptions = (items: readonly Subscription[]): unknown => ({ v: 1, items });
