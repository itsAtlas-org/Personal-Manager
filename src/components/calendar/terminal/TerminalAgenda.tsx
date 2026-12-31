// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The table of text's stand-in for Week / Day / Agenda: a mono `cal` agenda, never a pixel grid.
// Each day is a `dow DD-MM` header rule (with a `❮ today` marker in accent-text on today) followed by
// `time ● title` rows, where `●` is the calendar's source colour (or the colour the event was given in
// Google, when it has one). Bounded modes (Week/Day) list every
// day in the window and print a `·` for empty ones; the open-ended Agenda groups from the anchor day
// forward and omits empty days. Green (the accent) appears only on today — sources use the palette.
//
// Week and Day scroll on without end, like the grid's Month: the days are written a window at a time
// (seven for Week, one for Day), each filling the pane but for the top of the next, and more are written
// as either end comes near. The window at the top is the one the header names.

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CalendarEvent } from "../../../lib/types";
import { drawnSource, drawnTitle } from "../../../lib/ownEvents";
import { formatClock, formatDateLocal } from "../../../lib/format";
import {
  addDays,
  compareEventsForDay,
  dayDiff,
  dayKey,
  eventDaySpan,
  isEventPast,
  PAST_EVENT_CLASS,
  startOfDay,
  weekdayShort,
} from "../../../lib/calendar-layout";
import { groupEventsEachDay } from "../../../lib/agendaDays";
import { isDeclined } from "../../../lib/calendarEdit/rsvp";
import { useDepth } from "../../../theme";
import { eventColour } from "../../../theme/eventPalette";
import { cn } from "../../ui";
import { say } from "../../../kit/lib/words";

interface RowProps {
  colorOf: (calendarId: string) => string;
  /** The ticking "now" (device-local) so a past event greys back. Defaults to the render clock. */
  now?: Date;
  /** Open an event's detail popup, anchored at the row's on-screen rect. */
  onEventClick?: (ev: CalendarEvent, anchor: DOMRect) => void;
}

interface DayRow {
  day: Date;
  items: CalendarEvent[];
}

/** The row's time cell for `ev` on `day`: `all-day`, the local `HH:MM` on its start day, or for a
 *  timed event whose run started earlier, a continuation arrow, with the time it ends on its last
 *  day (`→ 02:00`). */
function rowTime(ev: CalendarEvent, day: Date): string {
  if (ev.all_day) return say("all-day");
  const start = new Date(ev.start);
  if (Number.isNaN(start.getTime())) return "";
  if (dayKey(startOfDay(start)) === dayKey(day)) return formatClock(start);
  const end = ev.end ? new Date(ev.end) : null;
  const lastDay = eventDaySpan(ev)?.endDay;
  return end && !Number.isNaN(end.getTime()) && lastDay && dayKey(lastDay) === dayKey(day)
    ? `→ ${formatClock(end)}`
    : "→";
}

/** The Agenda's List as text: from `fromDay` on, leaving out the days with nothing. */
export function TerminalAgenda({
  events,
  fromDay,
  until,
  emptyText,
  ...row
}: RowProps & {
  /** Already filtered to visible (non-hidden) calendars. */
  events: CalendarEvent[];
  fromDay: Date;
  /** Where an event of many days stops being listed again on each day (exclusive). */
  until?: Date;
  /** What an empty list says, when a filter is why it is empty (Show done unticked, All-day).
   *  Defaults to "No events in view." */
  emptyText?: string;
}) {
  // The shared grouping, which puts an event of several days on each of them.
  const rows = useMemo(() => groupEventsEachDay(events, fromDay, until), [events, fromDay, until]);
  if (!rows.some((r) => r.items.length > 0)) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 font-mono">
        <p className="text-sm text-ink4">{emptyText ?? say("No events in view.")}</p>
      </div>
    );
  }
  return (
    <div className="flex-1 overflow-y-auto px-4 py-2 font-mono" data-key-scroll="">
      <DayRows rows={rows} {...row} />
    </div>
  );
}

/** Windows written either side of the one the view opens on, and how many more at a time. */
const WINDOWS = 3;

/** Week and Day as text. */
export function TerminalDays({
  cursor,
  days,
  events,
  onFocusDate,
  ...row
}: RowProps & {
  /** The first day of the window to show. */
  cursor: Date;
  /** How many days a window has. */
  days: number;
  /** Already filtered to visible (non-hidden) calendars. */
  events: CalendarEvent[];
  /** Tells the header the first day of the window scrolled to. */
  onFocusDate: (d: Date) => void;
}) {
  const start = startOfDay(cursor);
  const [anchor, setAnchor] = useState(start);
  const [range, setRange] = useState({ from: -WINDOWS, to: WINDOWS });
  const scroller = useRef<HTMLDivElement>(null);
  /** The day the header names: the one last reported, or last asked for from outside. */
  const focusKey = useRef<string | null>(null);
  /** A window and where its top stood, to stand it there again once more are written above it. */
  const hold = useRef<{ index: number; top: number } | null>(null);

  const page = useCallback(
    (index: number) =>
      scroller.current?.querySelector<HTMLElement>(`[data-window="${index}"]`) ?? null,
    [],
  );

  // Go where the header was sent (its arrows, Today, a search hit), but not where this view sent it.
  const key = dayKey(start);
  const sized = useRef(days);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (focusKey.current === key && sized.current === days) return;
    const at = dayDiff(anchor, start) / days;
    const there = Number.isInteger(at) ? page(at) : null;
    if (there && sized.current === days) {
      focusKey.current = key;
      el.scrollTop = there.offsetTop;
      return;
    }
    // Written afresh around it; the next pass finds its window.
    sized.current = days;
    focusKey.current = null;
    setAnchor(start);
    setRange({ from: -WINDOWS, to: WINDOWS });
    if (dayKey(anchor) === key) {
      focusKey.current = key;
      el.scrollTop = page(0)?.offsetTop ?? 0;
    }
    // `start` is `key`'s day.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, days, anchor, page]);

  useLayoutEffect(() => {
    const kept = hold.current;
    hold.current = null;
    const el = scroller.current;
    const now = kept && page(kept.index);
    if (el && now) el.scrollTop += now.offsetTop - kept.top;
  }, [range, page]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el || el.clientHeight === 0) return;
    const { scrollTop: top, clientHeight: h } = el;
    const pages = [...el.querySelectorAll<HTMLElement>("[data-window]")];
    // The one a third of the way down has the reader's eye.
    const at = pages.filter((p) => p.offsetTop <= top + h / 3).pop();
    if (at) {
      const day = addDays(anchor, Number(at.dataset.window) * days);
      if (dayKey(day) !== focusKey.current) {
        focusKey.current = dayKey(day);
        onFocusDate(day);
      }
    }
    if (hold.current) return;
    if (top < h) {
      hold.current = { index: range.from, top: page(range.from)?.offsetTop ?? 0 };
      setRange((r) => ({ ...r, from: r.from - WINDOWS }));
    } else if (el.scrollHeight - top - h < h) {
      setRange((r) => ({ ...r, to: r.to + WINDOWS }));
    }
  };

  // Each event on every day its span covers, so one over several days shows on each.
  const byDay = useMemo(() => {
    const first = addDays(anchor, range.from * days);
    const length = (range.to - range.from + 1) * days;
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      const span = eventDaySpan(ev);
      if (!span) continue;
      const from = Math.max(0, dayDiff(first, span.startDay));
      const to = Math.min(length - 1, dayDiff(first, span.endDay));
      for (let i = from; i <= to; i++) {
        const k = dayKey(addDays(first, i));
        const list = map.get(k);
        if (list) list.push(ev);
        else map.set(k, [ev]);
      }
    }
    for (const list of map.values()) list.sort(compareEventsForDay);
    return map;
  }, [events, anchor, range, days]);

  return (
    <div
      ref={scroller}
      onScroll={onScroll}
      // Its place is kept by hand (`hold`), which not every engine does by itself.
      className="relative min-h-0 flex-1 overflow-y-auto px-4 font-mono pm-no-scrollbar"
      style={{ overflowAnchor: "none" }}
      data-key-scroll=""
    >
      {Array.from({ length: range.to - range.from + 1 }, (_, i) => {
        const index = range.from + i;
        const rows = Array.from({ length: days }, (_, d) => {
          const day = addDays(anchor, index * days + d);
          return { day, items: byDay.get(dayKey(day)) ?? [] };
        });
        return (
          <div
            key={index}
            data-window={index}
            // All but the next window's first heading, so it is seen that there is more.
            className="min-h-[calc(100%-2.25rem)] border-t border-rule"
          >
            <DayRows rows={rows} {...row} />
          </div>
        );
      })}
    </div>
  );
}

function DayRows({ rows, colorOf, now, onEventClick }: RowProps & { rows: DayRow[] }) {
  const { showPower } = useDepth();
  const nowDate = now ?? new Date();
  const todayKey = dayKey(startOfDay(nowDate));

  return (
    <>
      {rows.map((row) => {
        const isToday = dayKey(row.day) === todayKey;
        return (
          <section key={dayKey(row.day)} className="border-t border-rule py-2 first:border-t-0">
            <div className="mb-1 flex items-baseline gap-2 text-xs">
              <span className={cn(isToday ? "text-accent-text" : "text-ink2")}>
                {weekdayShort(row.day)} {formatDateLocal(row.day)}
              </span>
              {isToday && <span className="text-accent-text">{say("❮ today")}</span>}
            </div>
            {row.items.length === 0 ? (
              <div className="pl-2 text-sm text-faint">·</div>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {row.items.map((ev) => {
                  const clickable = !!onEventClick && !ev.inert;
                  const declined = isDeclined(ev);
                  return (
                    <li
                      key={ev.id}
                      data-piece-of={ev.id}
                      className={cn(
                        "flex items-baseline gap-2 text-sm",
                        clickable && "cursor-pointer rounded-[var(--radius-sm)] hover:bg-surface",
                        isEventPast(ev, nowDate) && PAST_EVENT_CLASS,
                      )}
                      role={clickable ? "button" : undefined}
                      tabIndex={clickable ? 0 : undefined}
                      onClick={
                        clickable
                          ? (e) => onEventClick?.(ev, e.currentTarget.getBoundingClientRect())
                          : undefined
                      }
                      onKeyDown={
                        clickable
                          ? (e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                onEventClick?.(ev, e.currentTarget.getBoundingClientRect());
                              }
                            }
                          : undefined
                      }
                    >
                      <span className="w-16 shrink-0 text-ink4">{rowTime(ev, row.day)}</span>
                      {/* The event's own colour from Google when it has one, as Google's schedule
                          view dots it; else its calendar's. */}
                      <span
                        aria-hidden
                        style={{
                          color: eventColour(ev.color_id)?.hex ?? colorOf(drawnSource(ev)),
                        }}
                      >
                        ●
                      </span>
                      {/* Free-height row: wrap rather than clip. Same reasoning as AgendaView —
                          and in the text table this component also serves Day and Week. */}
                      <div className="min-w-0 flex-1">
                        {/* Struck through when the user declined it, as Google draws it; the
                            words say so to a screen reader. */}
                        <span className={cn("break-words text-ink", declined && "line-through")}>
                          {drawnTitle(ev)}
                        </span>
                        {declined && <span className="sr-only">{say(", declined")}</span>}
                        {showPower && ev.location && (
                          <div className="break-words text-ink4">{ev.location}</div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}
