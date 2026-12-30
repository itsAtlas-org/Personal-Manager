// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which days a subscription is charged. Days are counted in UTC, so that no clock change can move one,
// and "today" is the only thing here that comes from the computer's own calendar.

import type { Day, Subscription, SubscriptionDraft, Unit } from "./types";

type Rule = Pick<SubscriptionDraft, "from" | "every" | "unit">;

const DAY_MS = 86_400_000;

/** The longest gap a rule may have, in its own unit. */
export const EVERY_MOST = 99;

const WRITTEN = /^(\d{4})-(\d{2})-(\d{2})$/;

const written = (time: number): Day => new Date(time).toISOString().slice(0, 10);

/** Midnight UTC of a day, or null when it is no real day or outside the years PM's Calendar draws. */
function timeOf(day: Day): number | null {
  const m = WRITTEN.exec(day);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || y > 2200) return null;
  const time = Date.UTC(y, mo - 1, d);
  return written(time) === day ? time : null;
}

export const isDay = (value: unknown): value is Day =>
  typeof value === "string" && timeOf(value) !== null;

/** `day` moved by a number of days. */
export const addDays = (day: Day, days: number): Day => written((timeOf(day) ?? 0) + days * DAY_MS);

/** How many days from `a` to `b`. */
export const daysBetween = (a: Day, b: Day): number =>
  Math.round(((timeOf(b) ?? 0) - (timeOf(a) ?? 0)) / DAY_MS);

/** `day` moved by a number of months. The last day of a month that is too short stands in. */
export function addMonths(day: Day, months: number): Day {
  const at = new Date(timeOf(day) ?? 0);
  const [y, m, d] = [at.getUTCFullYear(), at.getUTCMonth() + months, at.getUTCDate()];
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return written(Date.UTC(y, m, Math.min(d, last)));
}

/** The charge `n` after the first one. */
function charge({ from, every, unit }: Rule, n: number): Day {
  if (unit === "week") return addDays(from, n * every * 7);
  return addMonths(from, n * every * (unit === "year" ? 12 : 1));
}

/** The number of the first charge on or after `day`. */
function firstFrom(rule: Rule, day: Day): number {
  const days = daysBetween(rule.from, day);
  if (days <= 0) return 0;
  // Never too far: a step is at most this long, so this many of them can't have passed `day`.
  const longest = rule.every * { week: 7, month: 31, year: 366 }[rule.unit];
  let n = Math.floor(days / longest);
  while (charge(rule, n) < day) n += 1;
  return n;
}

/** The next charge, today's included. */
export const nextCharge = (rule: Rule, today: Day): Day => charge(rule, firstFrom(rule, today));

/** Every charge from `first` to `last`, both included. */
export function chargesBetween(rule: Rule, first: Day, last: Day): Day[] {
  const days: Day[] = [];
  for (let n = firstFrom(rule, first); ; n += 1) {
    const day = charge(rule, n);
    if (day > last) return days;
    days.push(day);
  }
}

/** The last day to cancel before the next charge that can still be stopped, or null for one that has no
 *  such day. */
export function nextCancelBy(sub: Subscription, today: Day): Day | null {
  if (sub.cancelDays === null) return null;
  return addDays(nextCharge(sub, addDays(today, sub.cancelDays)), -sub.cancelDays);
}

/** How many times a year it is charged, a leap year's share of a day included. */
export const chargesAYear = ({ every, unit }: { every: number; unit: Unit }): number =>
  ({ week: 365.2425 / 7, month: 12, year: 1 })[unit] / every;
