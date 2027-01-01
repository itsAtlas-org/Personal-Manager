// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Focus's Upcoming shows beside the calendars' events: the open tasks, the milestones and the
// dates mods add, by the Calendar tab's own rules (`taskOverlayEvents`, `milestoneOverlayEvents`,
// `modOverlayEvents`), so a day never says one thing there and another here. A source switched off in
// the Calendar's list is off here too.

import { useEffect, useMemo, useState } from "react";
import {
  addDays,
  dayKey,
  eventDaySpan,
  MILESTONE_CALENDAR_ID,
  TASK_CALENDAR_ID,
} from "./calendar-layout";
import { layBirthdays, useBirthdays } from "./birthdays";
import { modOverlayEvents, useCalendarOverlays } from "./calendarOverlays";
import { readHidden } from "./calendarPrefs";
import { milestoneOverlayEvents, taskOverlayEvents } from "./runway";
import type {
  AgendaEvent,
  Birthdays,
  CalendarEvent,
  CalendarOverlay,
  Milestone,
  Task,
} from "./types";
import { useTodayTasks } from "./useTodayTasks";

/** How far ahead the list goes: the days the agenda's events are read for (`AGENDA_DAYS` in
 *  calendar.rs), so a task far off doesn't stand where nearer events were simply not read. */
export const UPCOMING_DAYS = 21;

/** The overlays, and what a click on one needs to find where it lives. */
export interface UpcomingOverlays {
  events: CalendarEvent[];
  tasks: Task[];
  milestones: Milestone[];
  mods: CalendarOverlay[];
  /** Laid over the events themselves, as it also leaves some of those out (`upcomingOf`). */
  birthdays?: Birthdays;
  hidden?: ReadonlySet<string>;
  /** This computer's day, turning over at midnight. */
  today: Date;
}

/** `opensMods`: a click can open a mod's tab here. */
export function useUpcomingOverlays(opensMods: boolean): UpcomingOverlays {
  const { data, today } = useTodayTasks();
  const mods = useCalendarOverlays();
  const birthdays = useBirthdays();
  const [hidden, setHidden] = useState(readHidden);
  useEffect(() => {
    const read = () => setHidden(readHidden());
    window.addEventListener("pm:settings-changed", read);
    return () => window.removeEventListener("pm:settings-changed", read);
  }, []);
  return useMemo(() => {
    const tasks = data?.tasks ?? [];
    const milestones = data?.milestones ?? [];
    return {
      events: [
        ...(hidden.has(MILESTONE_CALENDAR_ID) ? [] : milestoneOverlayEvents(milestones)),
        ...(hidden.has(TASK_CALENDAR_ID) || !data
          ? []
          : taskOverlayEvents(tasks, data.archived, today)),
        ...modOverlayEvents(mods, opensMods, hidden),
      ],
      tasks,
      milestones,
      mods,
      birthdays,
      hidden,
      today,
    };
  }, [data, mods, birthdays, hidden, today, opensMods]);
}

/** How many of the list's rows are today's and tomorrow's: what Focus shows at Day. */
export function rowsUntilTomorrow(
  rows: readonly (AgendaEvent | CalendarEvent)[],
  today: Date,
): number {
  const tomorrow = dayKey(addDays(today, 1));
  const later = rows.findIndex((r) => {
    const span = eventDaySpan(r);
    return span !== null && dayKey(span.startDay) > tomorrow;
  });
  return later < 0 ? rows.length : later;
}

/** The list: the agenda's events in their own order, each day's followed by what is laid over that day.
 *  From today on, `UPCOMING_DAYS` ahead; a milestone already met is not upcoming. */
export function upcomingRows(
  events: readonly AgendaEvent[],
  overlays: readonly CalendarEvent[],
  today: Date,
): (AgendaEvent | CalendarEvent)[] {
  const from = dayKey(today);
  const until = dayKey(addDays(today, UPCOMING_DAYS));
  const rest = overlays
    .filter((o) => !o.done && o.start >= from && o.start <= until)
    // Stable, so a day keeps its milestones, tasks and mods' dates in that order.
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const out: (AgendaEvent | CalendarEvent)[] = [];
  let next = 0;
  for (const e of events) {
    const span = eventDaySpan(e);
    // One that began on an earlier day stands under today, as it always has.
    const day = span ? dayKey(span.startDay) : from;
    while (next < rest.length && rest[next].start < day) out.push(rest[next++]);
    out.push(e);
  }
  return [...out, ...rest.slice(next)];
}

const NOTHING_HIDDEN: ReadonlySet<string> = new Set();

/** `events` with the birthdays of the days from `from` up to and without `to` laid over them: those a
 *  calendar has twice or on another day than the person left out, PM's own beside them. */
export function withBirthdays<T extends CalendarEvent>(
  events: readonly T[],
  overlays: UpcomingOverlays,
  from: Date,
  to: Date,
): { events: T[]; drawn: CalendarEvent[] } {
  const { birthdays, hidden = NOTHING_HIDDEN } = overlays;
  return birthdays
    ? layBirthdays([...events], birthdays, hidden, from, to)
    : { events: [...events], drawn: [] };
}

/** The whole list: `upcomingRows` with the birthdays in it. */
export function upcomingOf(
  events: readonly AgendaEvent[],
  overlays: UpcomingOverlays,
): (AgendaEvent | CalendarEvent)[] {
  const { today } = overlays;
  const laid = withBirthdays(events, overlays, today, addDays(today, UPCOMING_DAYS + 1));
  return upcomingRows(laid.events, [...laid.drawn, ...overlays.events], today);
}
