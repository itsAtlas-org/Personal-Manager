// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Agenda list's days: an event of several days is on each of them, as in Google Calendar's
// Schedule, where it says which day of how many it is. Pure.

import type { CalendarEvent } from "./types";
import {
  addDays,
  compareEventsForDay,
  dayDiff,
  dayKey,
  eventDaySpan,
  startOfDay,
  type DayGroup,
} from "./calendar-layout";
import { say } from "../kit/lib/words";

/** `events` by day from `fromDay` on, days with nothing left out, each event on every day it touches
 *  before `until` (exclusive): an event with years to run would otherwise make a list of years. One
 *  that starts on or after `until` is still on its first day. */
export function groupEventsEachDay(
  events: readonly CalendarEvent[],
  fromDay: Date,
  until?: Date,
): DayGroup[] {
  const from = startOfDay(fromDay);
  const byDay = new Map<string, DayGroup>();
  for (const ev of events) {
    const span = eventDaySpan(ev);
    if (!span) continue;
    const first = span.startDay < from ? from : span.startDay;
    for (
      let day = first;
      day <= span.endDay && (day === first || !until || day < until);
      day = addDays(day, 1)
    ) {
      const key = dayKey(day);
      const group = byDay.get(key);
      if (group) group.items.push(ev);
      else byDay.set(key, { day, items: [ev] });
    }
  }
  const ordered = [...byDay.values()].sort((a, b) => a.day.getTime() - b.day.getTime());
  for (const g of ordered) g.items.sort(compareEventsForDay);
  return ordered;
}

/** Which day of an event of several days `day` is ("Day 2/5"), or null for an event of one day. */
export function dayOfRun(ev: CalendarEvent, day: Date): string | null {
  const span = eventDaySpan(ev);
  if (!span) return null;
  const days = dayDiff(span.startDay, span.endDay) + 1;
  return days > 1 ? say("Day {x}/{days}", { x: dayDiff(span.startDay, day) + 1, days }) : null;
}
