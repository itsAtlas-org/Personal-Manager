// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The list Month's "+N more" opens, as Google Calendar's: a small panel over the day with its date
// (which opens it in Day) and everything on it, each row the event's chip. A NON-MODAL dialog, as
// the event's details are (`CalendarEventPopover`): focus goes in and comes back on Escape and
// Close, a press outside closes it, and there is no trap. An event's details, its right-click menu
// and any dialog open OVER it and it stays behind, so Escape closes one after the other. Month
// closes it when its day is scrolled out of sight or the month is changed. It is a portal on the
// body, so the animated calendar body can't re-place it, and `data-popover-panel` keeps ← and →
// and a drag off the grid under it, as for any other popover.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CalendarEvent } from "../../../lib/types";
import { drawnSource, drawnTitle } from "../../../lib/ownEvents";
import { draftNote, eventDaySpan, isEventPast } from "../../../lib/calendar-layout";
import { isDeclined } from "../../../lib/calendarEdit/rsvp";
import { formatClockIso } from "../../../lib/format";
import { isAnyDialogOpen } from "../../../lib/useDialogLayer";
import { eventColour } from "../../../theme/eventPalette";
import { IconButton } from "../../ui";
import { EventChip } from "./EventChip";
import { longDay } from "./useMonthGrid";
import { say } from "../../../kit/lib/words";

const MARGIN = 8;
/** The narrowest it gets, and how much wider and taller than its day's cell it is. */
const MIN_W = 224;
const OVERHANG = 16;

interface Props {
  day: Date;
  /** The day's cell, which the panel is placed over. */
  cell: HTMLElement;
  /** Everything on the day, in order (`dayList`). Never empty: Month closes the panel then. */
  events: CalendarEvent[];
  colorOf: (calendarId: string) => string;
  now: Date;
  /** Moves being asked about or saved. */
  pendingIds?: ReadonlySet<string>;
  onEventClick?: (ev: CalendarEvent, anchor: DOMRect) => void;
  /** Open the day in the Day view. Without it the date is plain words. */
  onSelectDay?: (d: Date) => void;
  onClose: () => void;
  /** Escape and Close: close, and give focus back to where the list was opened from. */
  onDismiss: () => void;
}

export function DayListPanel({
  day,
  cell,
  events,
  colorOf,
  now,
  pendingIds,
  onEventClick,
  onSelectDay,
  onClose,
  onDismiss,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    width: number;
    minHeight: number;
  } | null>(null);

  // Over the day's cell, a little larger, and inside the window. The width is set before the height
  // is read, since a narrower panel is a taller one.
  const place = useCallback(() => {
    const el = panelRef.current;
    if (!el) return;
    const r = cell.getBoundingClientRect();
    const width = Math.min(Math.max(r.width + OVERHANG, MIN_W), window.innerWidth - MARGIN * 2);
    const minHeight = Math.min(r.height + OVERHANG, window.innerHeight - MARGIN * 2);
    el.style.width = `${width}px`;
    el.style.minHeight = `${minHeight}px`;
    const clamp = (at: number, size: number, room: number) =>
      Math.max(MARGIN, Math.min(at, room - size - MARGIN));
    const left = clamp(r.left + r.width / 2 - width / 2, width, window.innerWidth);
    const top = clamp(r.top - OVERHANG / 2, el.offsetHeight, window.innerHeight);
    setPos((p) =>
      p && p.left === left && p.top === top && p.width === width && p.minHeight === minHeight
        ? p
        : { left, top, width, minHeight },
    );
  }, [cell]);
  useLayoutEffect(() => place(), [place, events]);
  // It follows its cell: the month scrolling under it, and the window or either box changing size.
  useEffect(() => {
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => place());
    if (panelRef.current) watch?.observe(panelRef.current);
    watch?.observe(cell);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      watch?.disconnect();
    };
  }, [place, cell]);

  // Focus goes in once it is placed (a hidden element can't take it), and back in when the row that
  // had it goes away under it.
  const placed = pos !== null;
  useEffect(() => {
    if (placed && document.activeElement === document.body) panelRef.current?.focus();
  }, [events, placed]);
  useEffect(() => {
    if (placed) panelRef.current?.focus();
  }, [placed]);

  // Escape and a press outside. Both leave alone what is open over the list (the event's details, a
  // menu, a popover or a dialog), which closes first. Escape is read on the way down (capture),
  // before whatever is over the list has closed itself.
  useEffect(() => {
    const above = "[data-event-details], [data-popover-panel]:not([data-day-list])";
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || isAnyDialogOpen() || document.querySelector(above)) return;
      e.preventDefault();
      onDismiss();
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (panelRef.current?.contains(t) || isAnyDialogOpen()) return;
      if (!t.closest?.(above)) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown);
    };
  }, [onClose, onDismiss]);

  const name = longDay(day);
  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={name}
      tabIndex={-1}
      data-popover-panel=""
      data-day-list=""
      data-help="calendar-day-list"
      className="pm-paper pm-cal-pop fixed z-40 flex max-h-[calc(100vh-16px)] flex-col overflow-hidden rounded-[var(--radius)] border border-border2 bg-panel shadow-2xl focus:outline-none"
      style={pos ?? { left: 0, top: 0, visibility: "hidden" }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-2 py-1.5">
        <h2 className="min-w-0 font-head text-sm font-medium text-ink">
          {onSelectDay ? (
            <button
              type="button"
              aria-label={say("Open {name} in Day", { name })}
              title={say("Open {name} in Day", { name })}
              onClick={() => {
                onClose();
                onSelectDay(day);
              }}
              className="text-left hover:underline"
            >
              {name}
            </button>
          ) : (
            name
          )}
        </h2>
        <IconButton label={say("Close")} onClick={onDismiss} className="shrink-0">
          ×
        </IconButton>
      </div>
      <ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto p-2">
        {events.map((ev) => {
          // A timed event that began on an earlier day says no time, as its band doesn't.
          const startsToday = eventDaySpan(ev)?.startDay.toDateString() === day.toDateString();
          return (
            <li key={ev.id} className="shrink-0">
              <EventChip
                summary={drawnTitle(ev)}
                color={colorOf(drawnSource(ev))}
                own={eventColour(ev.color_id)}
                timeLabel={ev.all_day || !startsToday ? "" : formatClockIso(ev.start)}
                showTime
                wrap
                isPast={isEventPast(ev, now)}
                ghost={draftNote(ev)}
                declined={isDeclined(ev)}
                pending={pendingIds?.has(ev.id)}
                pieceOf={ev.id}
                onClick={onEventClick && !ev.inert ? (rect) => onEventClick(ev, rect) : undefined}
              />
            </li>
          );
        })}
      </ul>
    </div>,
    document.body,
  );
}
