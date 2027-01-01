// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the subscriptions put on PM's Calendar. PM draws the dates from the last set it was sent, whether
// or not this page is open, so the set reaches two years ahead.

import { moneyText } from "../../../../src/kit/lib/money";
import { tidyLine } from "./line";
import { addDays, addMonths, chargesBetween } from "./recur";
import type { Day, Subscription } from "./types";
import { say } from "../../../../src/kit/lib/words";

export interface Entry {
  id: string;
  date: Day;
  label: string;
}

/** What PM takes in one set, and in one label (`limits.rs`; calendar.test.ts compares them). */
export const ENTRIES_MOST = 2000;
export const LABEL_MOST = 140;

const MONTHS_AHEAD = 24;

/** The dates, soonest first. They begin with this month, so the days of it that are past still show
 *  what was charged; when there are too many, the furthest away are left out. On one day the last day to
 *  cancel comes first: PM draws a day's first few, and that is the one to act on. */
export function calendarEntries(subs: readonly Subscription[], today: Day): Entry[] {
  const first = `${today.slice(0, 8)}01`;
  const last = addMonths(today, MONTHS_AHEAD);
  const found: (Entry & { rank: number })[] = [];
  for (const sub of subs) {
    if (sub.stopped !== null) continue;
    const { id, name, amount, currency, cancelDays } = sub;
    for (const date of chargesBetween(sub, first, last)) {
      const label = say("{name}: {text}", { name, text: moneyText(amount, currency) });
      found.push({ id: `${id}:${date}`, date, label, rank: 1 });
    }
    if (cancelDays === null) continue;
    for (const charge of chargesBetween(sub, addDays(first, cancelDays), last)) {
      const date = addDays(charge, -cancelDays);
      const label = say("Last day to cancel {name}", { name });
      found.push({ id: `${id}:cancel:${date}`, date, label, rank: 0 });
    }
  }
  found.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.rank - b.rank));
  return found.slice(0, ENTRIES_MOST).map(({ id, date, label }) => ({
    id,
    date,
    // A currency's own spaces and marks are not all ones PM takes.
    label: tidyLine(label, LABEL_MOST),
  }));
}
