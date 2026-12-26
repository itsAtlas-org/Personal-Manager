// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Terminal system's Month grid: the same geometry as the shared MonthView (Monday-first weeks,
// calendar-layout.packBands multi-day overlay, single-day chips, depth-gated dots/counts) rendered in
// the mono/flat CLI treatment. Everything is JetBrains Mono, corners drop to --radius-sm squares, and
// chips lose their fill for a flat source-coloured left tick. Green (the accent) is reserved for
// today's number chip only — every source colour comes from the categorical palette, never the accent.
// A day's "+N more" is a button that lists everything on it, as the shared MonthView's is, and a day
// shows only what its row has room for (`parts/monthRoom`). Rows too low for one lane and that button
// stop shrinking, and the weeks scroll.

import { useEffect, useLayoutEffect, useRef, useState, type UIEvent } from "react";
import type { CalendarEvent } from "../../../lib/types";
import {
  dayDiff,
  dayKey,
  isDraftEvent,
  isEventPast,
  PAST_EVENT_CLASS,
} from "../../../lib/calendar-layout";
import { isDeclined } from "../../../lib/calendarEdit/rsvp";
import { formatClockIso } from "../../../lib/format";
import { useDepth } from "../../../theme";
import { eventColour, eventFill, eventHover, inkOn } from "../../../theme/eventPalette";
import { cn } from "../../ui";
import { moreWords, useDayList } from "../parts/useDayList";
import { chipsShown, useMonthGrid, weeksInMonth } from "../parts/useMonthGrid";
import {
  chipsThatFit,
  dotsThatFit,
  lanesThatFit,
  leastRowH,
  monthHeights,
  rootRem,
} from "../parts/monthRoom";

interface Props {
  /** A date within the month to render. */
  cursor: Date;
  /** Already filtered to visible (non-hidden) calendars. */
  events: CalendarEvent[];
  colorOf: (calendarId: string) => string;
  /** The ticking "now" (device-local) so past chips/bands grey back. Defaults to the render clock. */
  now?: Date;
  /** Open an event's detail popup, anchored at the chip/band's on-screen rect. */
  onEventClick?: (ev: CalendarEvent, anchor: DOMRect) => void;
  /** Open a day in the Day view, from the date on its "+N more" list. */
  onSelectDay?: (d: Date) => void;
}

export function TerminalMonthTable({
  cursor,
  events,
  colorOf,
  now,
  onEventClick,
  onSelectDay,
}: Props) {
  const { minimal, showMeta, showPower } = useDepth();
  const maxChips = showPower ? 4 : 3;
  const nowDate = now ?? new Date();

  // The weeks' own height, and the root font size it was measured at (Text size). A change of Text
  // size resizes them too: the weekday header above is in rem.
  const weeksRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ paneH: 0, paneW: 0, rem: 16 });
  useLayoutEffect(() => {
    const el = weeksRef.current;
    if (!el) return;
    const measure = (paneH: number, paneW: number) => {
      if (paneH > 0) setSize({ paneH, paneW, rem: rootRem() });
    };
    measure(el.clientHeight, el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      measure(box?.height ?? 0, box?.width || 0);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { paneH, paneW, rem } = size;
  const heights = monthHeights(rem);
  // Each week's height: an equal share of the pane, or the least a row may be. 0 until measured.
  const rowH = paneH > 0 ? Math.max(leastRowH(rem), Math.floor(paneH / weeksInMonth(cursor))) : 0;

  const { weeks, weekdayLabels } = useMonthGrid(
    cursor,
    events,
    rowH > 0 ? lanesThatFit(rowH, rem) : undefined,
  );
  const { openDay, close, moreButton, panel } = useDayList(events);
  // Another month's table has other days: the list goes with the one it was on.
  const month = cursor.getFullYear() * 12 + cursor.getMonth();
  useEffect(() => close(), [month, close]);

  // The room a scrollbar takes from the weeks, which the weekday header above them leaves too.
  const [scrollbarW, setScrollbarW] = useState(0);
  useLayoutEffect(() => {
    const el = weeksRef.current;
    if (el) setScrollbarW(el.offsetWidth - el.clientWidth);
  }, [paneH, rowH, weeks.length]);
  // Another month starts at its top, or far enough down for today's week to be in view. Once per
  // month, when the rows are first measured: a resize leaves the user's scroll alone.
  const scrolledMonthRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = weeksRef.current;
    if (!el || rowH === 0 || scrolledMonthRef.current === month) return;
    scrolledMonthRef.current = month;
    const today = weeks.findIndex((w) => w.cells.some((c) => c.isToday && c.inMonth));
    el.scrollTop = Math.max(0, (today + 1) * rowH - el.clientHeight);
  }, [month, rowH, weeks]);
  // A day's list goes once its week is scrolled out of sight, as in MonthView.
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    if (!openDay || rowH === 0) return;
    const at = Math.floor(dayDiff(weeks[0].cells[0].date, openDay) / 7) * rowH;
    const { scrollTop, clientHeight } = e.currentTarget;
    if (at + rowH <= scrollTop || at >= scrollTop + clientHeight) close();
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col font-mono">
      {/* Weekday header — mono, lowercased for the CLI feel. */}
      <div
        className="grid grid-cols-7 border-b border-rule"
        style={{ paddingRight: scrollbarW || undefined }}
      >
        {weekdayLabels.map((w, i) => (
          <div
            key={i}
            className="px-2 py-1 text-center text-[0.625rem] lowercase tracking-wide text-ink3"
          >
            {w}
          </div>
        ))}
      </div>

      {/* Week rows */}
      <div
        ref={weeksRef}
        onScroll={onScroll}
        // No scrollbar, as in Month's other look: where it floats, it lay over "+N more" on a Sunday.
        className="flex min-h-0 flex-1 flex-col overflow-y-auto pm-no-scrollbar"
      >
        {weeks.map((week, wi) => (
          <div
            key={wi}
            className="relative grid min-h-0 flex-1 grid-cols-7 border-b border-rule last:border-b-0"
            style={{ minHeight: rowH > 0 ? `${leastRowH(rem)}px` : undefined }}
          >
            {week.cells.map((cell) => {
              const fit =
                rowH > 0
                  ? chipsThatFit({
                      rowPx: rowH,
                      rem,
                      lanes: week.laneCount,
                      count: cell.chips.length,
                      max: maxChips,
                      othersHidden: cell.hiddenBands > 0,
                      chipPad: 0, // a row here has no `py-px`
                    })
                  : maxChips;
              // The new event's ghost is drawn even where no chip fits, and the count then goes up
              // beside the day number, as in MonthView.
              const drafting = cell.chips.some(isDraftEvent);
              const chips = chipsShown(cell.chips, drafting ? Math.max(1, fit) : fit);
              const hiddenCount = cell.chips.length - chips.length + cell.hiddenBands;
              const countUp = !minimal && drafting && fit === 0 && hiddenCount > 0;
              // At Minimal depth, the whole dots the day is wide enough for.
              const dotRoom = dotsThatFit({
                cellPx: paneW / 7,
                rem,
                count: cell.chips.length,
                othersHidden: cell.hiddenBands,
              });
              const dots = chipsShown(cell.chips, drafting ? Math.max(1, dotRoom) : dotRoom);
              const dotsHidden = cell.chips.length - dots.length + cell.hiddenBands;
              return (
                <div
                  key={dayKey(cell.date)}
                  className={cn(
                    "@container flex min-h-0 flex-col overflow-hidden border-l border-rule px-1 py-1 first:border-l-0",
                    !cell.inMonth && "bg-panel",
                  )}
                  data-month-cell=""
                >
                  <div
                    className="flex shrink-0 items-start justify-between"
                    style={{ height: `${heights.num}px` }}
                  >
                    <span
                      className={cn(
                        "flex h-5 w-5 items-center justify-center text-xs",
                        cell.isToday &&
                          "rounded-[var(--radius-sm)] bg-accent font-medium text-accent-ink",
                        !cell.isToday && (cell.inMonth ? "text-ink2" : "text-ink4"),
                      )}
                    >
                      {cell.date.getDate()}
                    </span>
                    {countUp
                      ? moreButton(cell.date, hiddenCount, `+${hiddenCount}`, "text-[0.625rem]")
                      : showPower &&
                        cell.chips.length > 0 && (
                          <span className="text-[0.625rem] text-ink4">{cell.chips.length}</span>
                        )}
                  </div>

                  {/* Reserve room so chips clear the band overlay. */}
                  <div
                    className="shrink-0"
                    style={{ height: `${week.laneCount * heights.band}px` }}
                  />

                  {minimal ? (
                    // One line, so "+N" is never wrapped out of a low row.
                    <div className="flex shrink-0 items-center gap-0.5">
                      <span className="flex min-w-0 items-center gap-0.5 overflow-hidden">
                        {dots.map((ev) => (
                          <span
                            key={ev.id}
                            aria-hidden
                            className="inline-block h-2 w-2 shrink-0 rounded-[var(--radius-sm)]"
                            style={{
                              backgroundColor:
                                eventColour(ev.color_id)?.hex ?? colorOf(ev.calendar_id),
                            }}
                          />
                        ))}
                      </span>
                      {dotsHidden > 0 &&
                        moreButton(cell.date, dotsHidden, `+${dotsHidden}`, "text-[0.5625rem]")}
                    </div>
                  ) : (
                    <div className="flex min-h-0 flex-col gap-0.5 overflow-hidden">
                      {chips.map((ev) => {
                        const clickable = !!onEventClick && !ev.inert;
                        const own = eventColour(ev.color_id);
                        // Struck through when the user declined it, as Google draws it.
                        const declined = isDeclined(ev);
                        return (
                          <div
                            key={ev.id}
                            className={cn(
                              "flex shrink-0 items-center gap-1 overflow-hidden border-l-2 pl-1 text-[0.6875rem] leading-tight",
                              clickable && `cursor-pointer ${eventHover(own)}`,
                              isEventPast(ev, nowDate) && PAST_EVENT_CLASS,
                            )}
                            style={{
                              borderLeftColor: colorOf(ev.calendar_id),
                              // Only an event given its own colour in Google gets a fill (solid, in
                              // its own text colour); the rest stay the flat Terminal row.
                              background: eventFill(own, colorOf(ev.calendar_id), null),
                            }}
                            title={ev.summary}
                            data-piece-of={ev.id}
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
                            {showMeta && !ev.all_day && formatClockIso(ev.start) && (
                              <span
                                className="shrink-0 text-[0.5625rem] text-ink4"
                                style={inkOn(own)}
                              >
                                {formatClockIso(ev.start)}
                              </span>
                            )}
                            <span
                              className={cn("truncate text-ink", declined && "line-through")}
                              style={inkOn(own)}
                            >
                              {ev.summary}
                              {declined && <span className="sr-only">, declined</span>}
                            </span>
                          </div>
                        );
                      })}
                      {hiddenCount > 0 &&
                        !countUp &&
                        moreButton(
                          cell.date,
                          hiddenCount,
                          moreWords(hiddenCount),
                          "self-start pl-1 text-[0.625rem]",
                        )}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Multi-day band overlay for this week row, aligned to the in-cell reserved spacer. A flat
                source-coloured left tick (no fill) with the mono title — the width conveys the span. */}
            <div
              className="pointer-events-none absolute inset-x-0"
              style={{ top: `${heights.num + heights.pad}px` }}
            >
              {week.bands.map((b) => {
                const color = colorOf(b.ev.calendar_id);
                // An event given its own colour in Google fills with that, solid; the tick stays its
                // calendar's.
                const own = eventColour(b.ev.color_id);
                const leftPct = (b.startIdx / 7) * 100;
                const widthPct = ((b.endIdx - b.startIdx + 1) / 7) * 100;
                const declined = isDeclined(b.ev);
                return (
                  <div
                    key={b.ev.id}
                    className={cn(
                      "absolute overflow-hidden px-1.5 text-[0.6875rem] leading-[0.875rem]",
                      onEventClick && `pointer-events-auto cursor-pointer ${eventHover(own)}`,
                      isEventPast(b.ev, nowDate) && PAST_EVENT_CLASS,
                    )}
                    style={{
                      top: `${b.lane * heights.band}px`,
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                      height: `${heights.band - 2}px`,
                      background: eventFill(own, color, 14),
                      borderLeft: b.continuesLeft ? undefined : `3px solid ${color}`,
                      borderTopLeftRadius: b.continuesLeft ? 0 : "var(--radius-sm)",
                      borderBottomLeftRadius: b.continuesLeft ? 0 : "var(--radius-sm)",
                      borderTopRightRadius: b.continuesRight ? 0 : "var(--radius-sm)",
                      borderBottomRightRadius: b.continuesRight ? 0 : "var(--radius-sm)",
                    }}
                    title={b.ev.summary}
                    data-piece-of={b.ev.id}
                    role={onEventClick ? "button" : undefined}
                    tabIndex={onEventClick ? 0 : undefined}
                    onClick={
                      onEventClick
                        ? (e) => onEventClick(b.ev, e.currentTarget.getBoundingClientRect())
                        : undefined
                    }
                    onKeyDown={
                      onEventClick
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              onEventClick(b.ev, e.currentTarget.getBoundingClientRect());
                            }
                          }
                        : undefined
                    }
                  >
                    <span className="truncate text-ink" style={inkOn(own)}>
                      {b.continuesLeft ? "‹ " : ""}
                      {/* A timed event across days says when it starts (not all-day). --ink2: small
                          text on the tint needs it for 4.5:1. */}
                      {!b.ev.all_day && !b.continuesLeft && (
                        <span className="text-ink2" style={inkOn(own)}>
                          {formatClockIso(b.ev.start)}{" "}
                        </span>
                      )}
                      <span className={declined ? "line-through" : undefined}>{b.ev.summary}</span>
                      {declined && <span className="sr-only">, declined</span>}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {panel({ colorOf, now: nowDate, onEventClick, onSelectDay })}
    </div>
  );
}
