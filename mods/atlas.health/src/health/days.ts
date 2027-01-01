// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The calendar of the page: a day is `2026-03-01`, the person's own date, and a week, a month or a year is a first
// day and the day after its last. Pure, and it never asks what time it is.

import { formatDateOnly, localFormat, monthAndYear, pad2 } from "../../../../src/kit/lib/format";
import { say } from "../../../../src/kit/lib/words";

export type Span = "day" | "week" | "month" | "year";

export interface Stretch {
  from: string;
  to: string;
}

export const inside = (day: string, { from, to }: Stretch): boolean => day >= from && day < to;

/** The day as a local `Date`, for its names. */
export const dateOf = (day: string): Date => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const dayOf = (d: Date): string =>
  `${String(d.getFullYear()).padStart(4, "0")}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

const shifted = (day: string, years: number, months: number, days: number): string => {
  const d = dateOf(day);
  return dayOf(new Date(d.getFullYear() + years, d.getMonth() + months, d.getDate() + days));
};
export const addDays = (day: string, n: number): string => shifted(day, 0, 0, n);

/** The day itself, or the week (from Monday, as in PM's Calendar), month or year that it is in. */
export function stretchOf(span: Span, day: string): Stretch {
  if (span === "day") return { from: day, to: addDays(day, 1) };
  const d = dateOf(day);
  if (span === "week") {
    const from = addDays(day, -((d.getDay() + 6) % 7));
    return { from, to: addDays(from, 7) };
  }
  if (span === "month") {
    const from = `${day.slice(0, 7)}-01`;
    return { from, to: shifted(from, 0, 1, 0) };
  }
  const from = `${day.slice(0, 4)}-01-01`;
  return { from, to: shifted(from, 1, 0, 0) };
}

/** The one `by` after it, or before for less than 0. */
export function movedBy(span: Span, { from }: Stretch, by: number): Stretch {
  if (span === "day") return stretchOf(span, addDays(from, by));
  if (span === "week") return stretchOf(span, addDays(from, 7 * by));
  return stretchOf(span, span === "month" ? shifted(from, 0, by, 0) : shifted(from, by, 0, 0));
}

/** A moment on the clock the person had then, as a local `Date` that shows it. */
export function clockOf(at: number, offset: number): Date {
  const d = new Date((at + offset * 60) * 1000);
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
  );
}

const year = localFormat({ year: "numeric" });
const weekday = localFormat({ weekday: "short" });
const shortMonth = localFormat({ month: "short" });
const inFull = localFormat({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
const inWords = localFormat({ weekday: "short", day: "numeric", month: "short" });

/** What stands above the page for it. */
export function titleOf(span: Span, { from, to }: Stretch): string {
  if (span === "day") return inFull(dateOf(from));
  if (span === "year") return year(dateOf(from));
  if (span === "month") return monthAndYear(dateOf(from));
  return say("{from} to {to}", {
    from: formatDateOnly(from),
    to: formatDateOnly(addDays(to, -1)),
  });
}

/** "Sun". */
export const weekdayName = (day: string): string => weekday(dateOf(day));

/** "Sun 1 Mar", as the region writes it. The year stands above the page. */
export const dayName = (day: string): string => inWords(dateOf(day));

/** One place along a chart: a day, or in a year a month. */
export interface Step extends Stretch {
  /** Under the chart, where there is room for it. */
  short: string;
  /** In a sentence and in the table. */
  name: string;
  /** The trip it was on, or the town away from home (away.ts). */
  away?: string;
}

export function stepsOf(span: Span, { from, to }: Stretch): Step[] {
  const steps: Step[] = [];
  for (let at = from; at < to; at = steps[steps.length - 1].to) {
    const date = dateOf(at);
    if (span === "year") {
      const month = stretchOf("month", at);
      steps.push({ ...month, short: shortMonth(date), name: monthAndYear(date) });
    } else {
      const short = span === "week" ? weekday(date) : String(date.getDate());
      steps.push({ from: at, to: addDays(at, 1), short, name: dayName(at) });
    }
  }
  return steps;
}
