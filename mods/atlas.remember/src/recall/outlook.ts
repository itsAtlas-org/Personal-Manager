// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the next days bring, for the first page: how many questions come on each, which sets have their last look, and
// about how long it all takes.

import { dateToIso } from "../../../../src/kit/lib/dateField";
import type { Timed } from "./cards";
import { isOver, lastLook } from "./timing";
import type { Day, Deck } from "./types";

export const DAYS = 14;
/** A question, its answer and a press take about so long. */
const SECONDS = 20;

export interface Ahead {
  day: Day;
  count: number;
  /** Sets that are looked at once more on this day, before they are needed. */
  last: string[];
}

/** Each day from today on. What waits already counts for today. A question is counted once, on the day it comes next:
 *  what comes after that depends on the answer. */
export function outlook(times: readonly Timed[], decks: readonly Deck[], now: number): Ahead[] {
  const today = new Date(now);
  const days = Array.from({ length: DAYS }, (_, plus): Ahead => {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + plus);
    return { day: dateToIso(day), count: 0, last: [] };
  });
  const on = new Map(days.map((ahead) => [ahead.day, ahead]));
  const dayOf = (at: number): Ahead | undefined => on.get(dateToIso(new Date(Math.max(at, now))));
  for (const { due } of times) {
    const ahead = dayOf(due);
    if (ahead !== undefined) ahead.count += 1;
  }
  for (const deck of decks) {
    if (deck.when === null || deck.items.length === 0 || isOver(deck, now)) continue;
    const look = lastLook(deck.when);
    if (look >= now) dayOf(look)?.last.push(deck.title);
  }
  return days;
}

export const minutesFor = (questions: number): number =>
  Math.max(1, Math.round((questions * SECONDS) / 60));

/** How many fit into so many minutes. */
export const inMinutes = (minutes: number): number => Math.floor((minutes * 60) / SECONDS);
