// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Days, counted in UTC so that no clock change can move one. "Today" is the only thing that comes from the
// computer's own calendar.

import type { Day } from "./types";

const DAY_MS = 86_400_000;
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

/** The first and the last day of the month or the year that a day is in. */
export function wholeOf(day: Day, of: "month" | "year"): { from: Day; to: Day } {
  const [year, month] = [day.slice(0, 4), day.slice(5, 7)];
  if (of === "year") return { from: `${year}-01-01`, to: `${year}-12-31` };
  // Day 0 of the month after it.
  const last = written(Date.UTC(Number(year), Number(month), 0));
  return { from: `${year}-${month}-01`, to: last };
}

/** How many days from `a` to `b`. */
export const daysBetween = (a: Day, b: Day): number =>
  Math.round(((timeOf(b) ?? 0) - (timeOf(a) ?? 0)) / DAY_MS);

export const earlier = (a: Day, b: Day): Day => (a < b ? a : b);
export const later = (a: Day, b: Day): Day => (a > b ? a : b);

/** A time as the page keeps it, `09:40`, from what a person types ("9:40", "0940", "9.40 pm"), "" for
 *  nothing, or null when it is no time. */
export function readTime(text: string): string | null {
  const typed = text.trim().toLowerCase();
  if (typed === "") return "";
  const m = /^(\d{1,2})(?:[:.h ]?(\d{2}))?\s*([ap])?\.?(?:m\.?)?$/.exec(typed);
  if (!m || (m[2] === undefined && m[3] === undefined)) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (m[3] !== undefined) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (m[3] === "p" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export const isTime = (value: unknown): value is string =>
  typeof value === "string" && /^(?:|(?:[01]\d|2[0-3]):[0-5]\d)$/.test(value);
