// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Dates to remember: when one comes round next, and from when on it is brought up.

import { dateToIso, isoToDate, toIso, todayIso } from "../../../../src/kit/lib/dateField";
import type { Day, Deck, Item } from "./types";

/** So many days before, a date is brought up. */
export const AHEAD_DAYS = 7;

const MONTH_AND_DAY = /^(?:\d{4}|-)-(\d{2})-(\d{2})$/;

/** The day in that year; 29 February is the 28th where there is none. */
function inYear(year: number, month: number, day: number): Day {
  const leaps = new Date(year, 1, 29).getMonth() === 1;
  return toIso(year, month, month === 2 && day === 29 && !leaps ? 28 : day);
}

/** The next time it is that day, today included. Null when it has been, or when no day is known. */
export function nextTime(on: string, yearly: boolean, today: Day): Day | null {
  const [, month, day] = MONTH_AND_DAY.exec(on) ?? [];
  if (month === undefined) return null;
  if (!yearly && !on.startsWith("-")) return on >= today ? on : null;
  const year = Number(today.slice(0, 4));
  const next = inYear(year, Number(month), Number(day));
  return next >= today ? next : inYear(year + 1, Number(month), Number(day));
}

/** What a person's birthday is known as, when it was picked with them. */
export const birthdayOf = (item: Item): string | null =>
  item.kind === "person"
    ? (item.facts.find((fact) => fact.kind === "birthday" && fact.on !== null)?.on ?? null)
    : null;

/** The day something comes round next, for what has a day. */
export function dayOf(item: Item, today: Day): Day | null {
  if (item.kind === "date") return nextTime(item.on, item.yearly, today);
  const born = birthdayOf(item);
  return born === null ? null : nextTime(born, true, today);
}

export const daysBetween = (from: Day, to: Day): number => {
  const [a, b] = [isoToDate(from), isoToDate(to)];
  return a === null || b === null ? NaN : Math.round((b.getTime() - a.getTime()) / 86_400_000);
};

export interface Reminder {
  deck: Deck;
  item: Item;
  day: Day;
  /** From when Focus shows it. */
  from: Day;
}

/** So many days on, or back. */
const shifted = (day: Day, days: number): Day => {
  const at = isoToDate(day);
  return at === null
    ? day
    : dateToIso(new Date(at.getFullYear(), at.getMonth(), at.getDate() + days));
};

/** The days to come, soonest first. One that was put away ahead comes up again on the day itself, and one that was put
 *  away on its day is there with its next time, or not at all. */
export function reminders(decks: readonly Deck[], now: number): Reminder[] {
  const today = todayIso(new Date(now));
  return decks
    .flatMap((deck) =>
      deck.items.flatMap((item): Reminder[] => {
        if (item.stopped || (item.kind !== "person" && item.kind !== "date")) return [];
        const first = dayOf(item, today);
        const day = first !== null && item.seen === first ? dayOf(item, shifted(first, 1)) : first;
        if (day === null) return [];
        const ahead = shifted(day, -AHEAD_DAYS);
        return [{ deck, item, day, from: (item.seen ?? "") >= ahead ? day : ahead }];
      }),
    )
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}
