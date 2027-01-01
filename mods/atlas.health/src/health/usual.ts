// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is usual for the person, and what changed: one figure along their days, compared with their own days and with
// nobody else's. It says inside, above or below, and never which of them is good.
//
// PM's page on the phone uses this very file, so that both say the same. So it imports nothing, knows no words, and
// takes a figure as plain days and values, in any order.

/** One day's value. `day` is `2026-03-01`, the person's own date. */
export interface DayValue {
  day: string;
  value: number;
}

/** How many days before a day its usual is taken from, and how many of them need a value. */
export const USUAL_DAYS = 30;
export const USUAL_LEAST = 7;
/** What changed: these days beside the ones before them, and how many of each need a value. */
export const LATELY_DAYS = 28;
export const LATELY_LEAST = 14;
export const EARLIER_DAYS = 84;
export const EARLIER_LEAST = 28;

const DAY = 86_400_000;
const moved = (day: string, by: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY).toISOString().slice(0, 10);

/** The values from `from` on and before `to`. */
const between = (all: readonly DayValue[], from: string, to: string): number[] =>
  all.filter(({ day }) => day >= from && day < to).map(({ value }) => value);

export const average = (all: readonly number[]): number =>
  all.reduce((sum, value) => sum + value, 0) / all.length;

/** The value with the share `at` of the others under it, between two of them where none is. */
function part(sorted: readonly number[], at: number): number {
  const place = at * (sorted.length - 1);
  const under = Math.floor(place);
  const over = Math.min(under + 1, sorted.length - 1);
  return sorted[under] + (sorted[over] - sorted[under]) * (place - under);
}

export interface Usual {
  /** The middle 80 per cent of the days lie from here to there. */
  from: number;
  to: number;
  average: number;
  /** How many days it is made of. */
  days: number;
}

/** What is usual on `day`: of the thirty days before it, not of itself. Null while there are too few. */
export function usualOn(all: readonly DayValue[], day: string): Usual | null {
  const before = between(all, moved(day, -USUAL_DAYS), day).sort((a, b) => a - b);
  if (before.length < USUAL_LEAST) return null;
  return {
    from: part(before, 0.1),
    to: part(before, 0.9),
    average: average(before),
    days: before.length,
  };
}

export type Place = "below" | "inside" | "above";

/** Where a value lies. What differs by less than half of `step`, the last digit that is shown, is no difference the
 *  person could see. */
export function placeOf(value: number, { from, to }: Usual, step = 1): Place {
  const round = (n: number) => Math.round(n / step);
  if (round(value) < round(from)) return "below";
  return round(value) > round(to) ? "above" : "inside";
}

export interface Change {
  /** A day's average lately, and in the time before. */
  lately: number;
  earlier: number;
  /** Whether that is more than the days differ from each other anyway: at least half of how far they lie apart. */
  changed: boolean;
}

/** What changed: the 28 days up to `last` beside the 84 before them. Null when there is too little of either. */
export function changeOf(all: readonly DayValue[], last: string, step = 1): Change | null {
  const end = moved(last, 1);
  const middle = moved(end, -LATELY_DAYS);
  const now = between(all, middle, end);
  const then = between(all, moved(middle, -EARLIER_DAYS), middle);
  if (now.length < LATELY_LEAST || then.length < EARLIER_LEAST) return null;
  const [lately, earlier] = [average(now), average(then)];
  const apart = Math.sqrt(average(then.map((value) => (value - earlier) ** 2)));
  return { lately, earlier, changed: Math.abs(lately - earlier) >= Math.max(apart / 2, step) };
}

/** The day to open with: today when there is anything of it, else the newest day there is something of. */
export function dayToShow(days: readonly string[], today: string): string {
  const newest = days.reduce((a, b) => (b > a && b <= today ? b : a), "");
  return newest === "" ? today : newest;
}

/** How many days a page needs before the one it shows, for all of the above. */
export const DAYS_NEEDED = LATELY_DAYS + EARLIER_DAYS;
