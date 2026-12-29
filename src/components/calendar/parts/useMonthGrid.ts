// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pure month-grid computation shared by MonthView and the text
// MonthTable — a Monday-first 6×7 grid with single-day events bucketed as chips and multi-day events
// packed into stacked bands. Extracted so the two can't drift (a band-lane or overflow fix
// lands once). Multi-day bands are packed ONCE across the whole grid, so a run keeps the same lane
// row across week boundaries (while a new event is drafted, the weeks its ghost touches are packed
// with the ghost on top). A band whose lane is past a week's cap takes one that is free in that week;
// with none, it is counted per covered day so the view can surface a "+N more" instead of silently
// dropping it.

import { useMemo } from "react";
import type { CalendarEvent } from "../../../lib/types";
import {
  addDays,
  clampSpanToRange,
  compareEventsForDay,
  dayDiff,
  dayKey,
  DRAFT_EVENT_ID,
  eventDaySpan,
  isDraftEvent,
  isMultiDay,
  packBands,
  parseLocal,
  startOfDay,
  weekdayShort,
  type BandInput,
} from "../../../lib/calendar-layout";
import { localFormat } from "../../../lib/format";

/** How many band lanes a month cell shows before extra bands fold into the "+N more" count. */
export const MONTH_MAX_BAND_LANES = 3;

export interface MonthDayCell {
  date: Date;
  inMonth: boolean;
  isToday: boolean;
  /** Single-day events on this day, all-day first. */
  chips: CalendarEvent[];
  /** Multi-day bands that cover this day but were dropped past the lane cap (surface in overflow). */
  hiddenBands: number;
}

export interface MonthBandBar {
  ev: CalendarEvent;
  /** Column indices within the week (0..6). */
  startIdx: number;
  endIdx: number;
  lane: number;
  continuesLeft: boolean;
  continuesRight: boolean;
}

export interface MonthWeekRow {
  cells: MonthDayCell[];
  bands: MonthBandBar[];
  /** Lanes to reserve height for in this week (max shown lane + 1). */
  laneCount: number;
}

export interface MonthGrid {
  weeks: MonthWeekRow[];
  weekdayLabels: string[];
}

/** Monday of the week `cursor` falls in (the grid/stream anchor). */
export function weekStartMonday(cursor: Date): Date {
  const d = startOfDay(cursor);
  const lead = (d.getDay() + 6) % 7; // Monday-first offset
  return addDays(d, -lead);
}

/** Build `rows` consecutive Monday-first week rows from `gridStart`, bucketing single-day events as
 *  chips and packing multi-day events into stable lanes across the whole range. `focus` (a year+month)
 *  marks cells inside that month as `inMonth` for the single-month grid; the continuous stream omits it
 *  (every day is in-month). Shared by the single-month grid and the scrolling week stream so the
 *  chip/band logic can't drift.
 *
 *  `only` (the stream's drawn slice, rows `from` up to `to`) builds just those rows. Lanes are still
 *  packed over the whole range, so a band keeps its lane however much of the range is drawn, and what
 *  is returned is the full build's rows `from..to`, in order: row `from + i` is `result[i]`. The
 *  stream's `events` change with every keystroke of a quick create's draft, so a build over a
 *  decade's rows each time would be wasted on the rows nobody sees.
 *
 *  `maxLanes` is how many lanes of bands a row has room for (`monthRoom`). A band packed past them
 *  takes the lowest of them that is free on its days in that week; with none free, it is counted in
 *  the `hiddenBands` of every day it covers. */
export function buildWeekRows(
  gridStart: Date,
  rows: number,
  events: CalendarEvent[],
  focus?: { year: number; month: number },
  only?: { from: number; to: number },
  maxLanes: number = MONTH_MAX_BAND_LANES,
): MonthWeekRow[] {
  const rowAt = weekRowBuilder(gridStart, rows, events, focus, maxLanes);
  const from = Math.max(0, only?.from ?? 0);
  const to = Math.min(rows, only?.to ?? rows);
  return Array.from({ length: Math.max(0, to - from) }, (_, i) => rowAt(from + i));
}

/** {@link buildWeekRows} a row at a time: the lanes are packed once, and a row asked for again is the
 *  very object it was, so a stream that has scrolled a few weeks draws only the weeks that are new. */
export function weekRowBuilder(
  gridStart: Date,
  rows: number,
  events: CalendarEvent[],
  focus?: { year: number; month: number },
  maxLanes: number = MONTH_MAX_BAND_LANES,
): (row: number) => MonthWeekRow {
  const lastIdx = rows * 7 - 1;
  const todayKey = dayKey(startOfDay(new Date()));

  // Single-day events → chips bucketed by local start day.
  const chipsByDay = new Map<string, CalendarEvent[]>();
  const bandEvents: CalendarEvent[] = [];
  for (const ev of events) {
    if (isMultiDay(ev)) {
      bandEvents.push(ev);
      continue;
    }
    const start = parseLocal(ev.start, ev.all_day);
    if (!start) continue;
    const key = dayKey(startOfDay(start));
    const list = chipsByDay.get(key);
    if (list) list.push(ev);
    else chipsByDay.set(key, [ev]);
  }
  for (const list of chipsByDay.values()) list.sort(compareEventsForDay);

  // Pack every multi-day band ONCE across the whole visible grid so each event keeps a stable lane
  // across weeks (per-week packing let a run jump rows at the week boundary).
  const bandInputs: BandInput[] = [];
  // `cutLeft` / `cutRight`: the event runs on past the grid's first or last day. The clamp knows; the
  // row flags below must too, or a bar on the grid's first row reads as the event's own start (and a
  // timed one shows its start time there, a day out).
  const bandMeta = new Map<
    string,
    { ev: CalendarEvent; gStart: number; gEnd: number; cutLeft: boolean; cutRight: boolean }
  >();
  for (const ev of bandEvents) {
    const span = eventDaySpan(ev);
    if (!span) continue;
    const clamped = clampSpanToRange(
      dayDiff(gridStart, span.startDay),
      dayDiff(gridStart, span.endDay),
      lastIdx,
    );
    if (!clamped) continue;
    bandInputs.push({ id: ev.id, startDay: clamped.startDay, endDay: clamped.endDay });
    bandMeta.set(ev.id, {
      ev,
      gStart: clamped.startDay,
      gEnd: clamped.endDay,
      cutLeft: clamped.continuesLeft,
      cutRight: clamped.continuesRight,
    });
  }
  // The new event's ghost takes the top lane, so it never folds into "+N more" as it's typed. That
  // packing is used only in the weeks the ghost's own days touch, and the packing without it in every
  // other: a band that reaches the ghost's days is kept out of the top lane for its whole run, so
  // weeks the ghost never touches would change as it moved. While the draft is open, a band may
  // change lane where it runs into or out of the ghost's weeks.
  const lanesOf = (first?: string) =>
    new Map(packBands(bandInputs, first).bands.map((b) => [b.id, b.lane]));
  const plainLanes = lanesOf();
  const ghost = bandMeta.get(DRAFT_EVENT_ID);
  const ghostLanes = ghost ? lanesOf(DRAFT_EVENT_ID) : plainLanes;

  const built = new Map<number, MonthWeekRow>();
  const build = (r: number): MonthWeekRow => {
    const weekStartIdx = r * 7;
    const weekEndIdx = weekStartIdx + 6;
    const weekStart = addDays(gridStart, weekStartIdx);
    const hiddenByCol = new Array(7).fill(0);
    const bars: MonthBandBar[] = [];
    // Bands whose lane this week has no room for.
    const over: MonthBandBar[] = [];
    const laneOf =
      ghost && ghost.gEnd >= weekStartIdx && ghost.gStart <= weekEndIdx ? ghostLanes : plainLanes;

    for (const [id, { ev, gStart, gEnd, cutLeft, cutRight }] of bandMeta) {
      if (gEnd < weekStartIdx || gStart > weekEndIdx) continue; // band doesn't touch this week
      const lane = laneOf.get(id) ?? 0;
      const localStart = Math.max(gStart, weekStartIdx) - weekStartIdx;
      const localEnd = Math.min(gEnd, weekEndIdx) - weekStartIdx;
      (lane < maxLanes ? bars : over).push({
        ev,
        startIdx: localStart,
        endIdx: localEnd,
        lane,
        continuesLeft: gStart < weekStartIdx || cutLeft,
        continuesRight: gEnd > weekEndIdx || cutRight,
      });
    }
    for (const bar of over.sort((a, b) => a.lane - b.lane || a.startIdx - b.startIdx)) {
      let lane = 0;
      const taken = (l: number) =>
        bars.some((o) => o.lane === l && o.startIdx <= bar.endIdx && o.endIdx >= bar.startIdx);
      while (lane < maxLanes && taken(lane)) lane++;
      if (lane < maxLanes) bars.push({ ...bar, lane });
      else for (let c = bar.startIdx; c <= bar.endIdx; c++) hiddenByCol[c]++;
    }
    const laneCount = bars.reduce((n, b) => Math.max(n, b.lane + 1), 0);

    const cells: MonthDayCell[] = Array.from({ length: 7 }, (_, i) => {
      const date = addDays(weekStart, i);
      return {
        date,
        inMonth: focus
          ? date.getMonth() === focus.month && date.getFullYear() === focus.year
          : true,
        isToday: dayKey(date) === todayKey,
        chips: chipsByDay.get(dayKey(date)) ?? [],
        hiddenBands: hiddenByCol[i],
      };
    });
    return { cells, bands: bars, laneCount };
  };
  return (r) => {
    let row = built.get(r);
    if (!row) built.set(r, (row = build(r)));
    return row;
  };
}

/** The chips a day draws when it has room for `max`, the rest counted as "+N more": the first `max`,
 *  except that the new event's ghost is always among them. On a busy day it takes the last place
 *  shown, so it never vanishes as it's typed, and the count stays the same. */
export function chipsShown(chips: CalendarEvent[], max: number): CalendarEvent[] {
  const shown = chips.slice(0, max);
  const ghost = chips.find(isDraftEvent);
  if (!ghost || max < 1 || shown.includes(ghost)) return shown;
  return [...shown.slice(0, max - 1), ghost];
}

/** Everything on `day`, for the list "+N more" opens, in Month's own order: what runs over several
 *  days first (by where it starts, the longer first, the new event's ghost on top, as `packBands`
 *  lays the bands), then the day's own, all-day before timed. Pure. */
export function dayList(events: readonly CalendarEvent[], day: Date): CalendarEvent[] {
  const at = startOfDay(day).getTime();
  const bands: { ev: CalendarEvent; from: number; to: number }[] = [];
  const chips: CalendarEvent[] = [];
  for (const ev of events) {
    const span = eventDaySpan(ev);
    if (!span) continue;
    const from = span.startDay.getTime();
    const to = span.endDay.getTime();
    if (from > at || to < at) continue;
    if (to > from) bands.push({ ev, from, to });
    else chips.push(ev);
  }
  bands.sort(
    (a, b) =>
      Number(isDraftEvent(b.ev)) - Number(isDraftEvent(a.ev)) || a.from - b.from || b.to - a.to,
  );
  return [...bands.map((b) => b.ev), ...chips.sort(compareEventsForDay)];
}

/** "Friday 25 December", in the reader's own words for it. */
export const longDay = localFormat({ weekday: "long", day: "numeric", month: "long" });

/** Monday-first weekday labels ("Mon"…"Sun"), for the grid/stream header. */
export function weekdayLabels(): string[] {
  const monday = weekStartMonday(new Date());
  return Array.from({ length: 7 }, (_, i) => weekdayShort(addDays(monday, i)));
}

/** How many week rows `cursor`'s month takes, Monday-first. */
export function weeksInMonth(cursor: Date): number {
  const lead = (new Date(cursor.getFullYear(), cursor.getMonth(), 1).getDay() + 6) % 7;
  const daysInMonth = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate();
  return Math.ceil((lead + daysInMonth) / 7);
}

function buildMonthGrid(cursor: Date, events: CalendarEvent[], maxLanes: number): MonthGrid {
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const gridStart = weekStartMonday(new Date(year, month, 1));
  const rows = weeksInMonth(cursor);
  const weeks = buildWeekRows(gridStart, rows, events, { year, month }, undefined, maxLanes);
  return { weeks, weekdayLabels: weekdayLabels() };
}

/** Memoised {@link buildMonthGrid} for a component. */
export function useMonthGrid(
  cursor: Date,
  events: CalendarEvent[],
  maxLanes: number = MONTH_MAX_BAND_LANES,
): MonthGrid {
  return useMemo(() => buildMonthGrid(cursor, events, maxLanes), [cursor, events, maxLanes]);
}
