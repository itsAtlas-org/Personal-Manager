// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Agenda view: synced events from the anchor day onward, grouped by local day, an event of several
// days on each of them ("Day 2/5"), as Google Calendar's Schedule has it. Each event reads
// its calendar's source colour as a left rule (the same move as the active nav item).

import { useMemo } from "react";
import type { CalendarEvent } from "../../../lib/types";
import { drawnSource, drawnTitle } from "../../../lib/ownEvents";
import { dayOfRun, groupEventsEachDay } from "../../../lib/agendaDays";
import { formatClockIso, formatDateLocal } from "../../../lib/format";
import {
  dayKey,
  eventDaySpan,
  DRAFT_EVENT_CLASS,
  draftNote,
  isEventPast,
  PAST_EVENT_CLASS,
  spokenName,
  startOfDay,
  weekdayShort,
} from "../../../lib/calendar-layout";
import { declinedName, isDeclined } from "../../../lib/calendarEdit/rsvp";
import { useDepth } from "../../../theme";
import { eventColour, eventFill, eventHover, inkOn } from "../../../theme/eventPalette";
import { cn } from "../../ui";
import { say, sayCommas } from "../../../kit/lib/words";

interface Props {
  /** Already filtered to visible (non-hidden) calendars. */
  events: CalendarEvent[];
  /** Show events on/after this day — including a multi-day event still running through it. */
  fromDay: Date;
  /** Where an event of many days stops being listed again on each day (exclusive). */
  until?: Date;
  colorOf: (calendarId: string) => string;
  /** The ticking "now" (device-local) so an earlier-today event greys back. Defaults to the render clock. */
  now?: Date;
  /** Open an event's detail popup, anchored at the row's on-screen rect. */
  onEventClick?: (ev: CalendarEvent, anchor: DOMRect) => void;
  /** What an empty list says, when a filter is why it is empty (Show done unticked, All-day). Defaults
   *  to "No events in view." */
  emptyText?: string;
}

/** An event's clock time for its row on `day`: the local start time, or "all-day". A timed event
 *  across days says when it ends on its last one ("→ 02:00", as the table of text does), and is
 *  all-day on those between. */
function eventTime(ev: CalendarEvent, day: Date): string {
  if (ev.all_day) return say("all-day");
  const span = eventDaySpan(ev);
  if (!span || dayKey(day) === dayKey(span.startDay)) return formatClockIso(ev.start);
  return ev.end && dayKey(day) === dayKey(span.endDay)
    ? `→ ${formatClockIso(ev.end)}`
    : say("all-day");
}

export function AgendaView({
  events,
  fromDay,
  until,
  colorOf,
  now,
  onEventClick,
  emptyText,
}: Props) {
  const { showMeta, showPower } = useDepth();
  const nowDate = now ?? new Date();

  const groups = useMemo(
    () => groupEventsEachDay(events, fromDay, until),
    [events, fromDay, until],
  );

  if (groups.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <p className="text-sm text-ink3">{emptyText ?? say("No events in view.")}</p>
      </div>
    );
  }

  const todayKey = dayKey(startOfDay(nowDate));

  return (
    <div className="flex-1 overflow-y-auto px-4 py-2" data-key-scroll="">
      {groups.map((g) => {
        const isToday = dayKey(g.day) === todayKey;
        return (
          <section
            key={dayKey(g.day)}
            className="pm-cal-agenda-day flex gap-4 border-t border-rule py-3 first:border-t-0"
            data-today={isToday ? "" : undefined}
          >
            <div className="w-16 shrink-0">
              <div
                className={cn(
                  "pm-cal-wd font-head text-xs",
                  isToday ? "text-accent-text" : "text-ink3",
                )}
              >
                {weekdayShort(g.day)}
              </div>
              <div className={cn("font-num text-sm", isToday ? "text-accent-text" : "text-ink2")}>
                {formatDateLocal(g.day)}
              </div>
              {isToday && showMeta && (
                <div className="font-num text-[0.625rem] text-accent-text">{say("today")}</div>
              )}
            </div>
            <ul className="flex flex-1 flex-col gap-1">
              {g.items.map((ev) => {
                const clickable = !!onEventClick && !ev.inert;
                const own = eventColour(ev.color_id);
                const ghost = draftNote(ev);
                const declined = isDeclined(ev);
                const time = eventTime(ev, g.day);
                const run = dayOfRun(ev, g.day);
                return (
                  <li
                    key={ev.id}
                    className={cn(
                      "pm-ev-row flex items-baseline gap-3 border-l-[3px] py-0.5 pl-2.5",
                      clickable && "cursor-pointer rounded-[var(--radius-sm)]",
                      // A filled row's inline background outranks hover:bg-surface, so its fill
                      // changes brightness instead.
                      clickable && (own ? eventHover(own) : "hover:bg-surface"),
                      ghost !== null
                        ? DRAFT_EVENT_CLASS
                        : isEventPast(ev, nowDate) && PAST_EVENT_CLASS,
                    )}
                    data-draft-event={ghost !== null ? "" : undefined}
                    // A row's name is its text; the ghost's says first that it's the new event, and
                    // a declined one's says so last.
                    aria-label={
                      ghost !== null || declined
                        ? declinedName(
                            spokenName(
                              ghost,
                              sayCommas(
                                [time, drawnTitle(ev), run, showPower && ev.location].filter(
                                  Boolean,
                                ),
                              ),
                            ),
                            declined,
                          )
                        : undefined
                    }
                    style={{
                      borderLeftColor: colorOf(drawnSource(ev)),
                      // An event given its own colour in Google is filled with it, solid, in its own
                      // text colour; the rule stays its calendar's.
                      background: eventFill(own, colorOf(drawnSource(ev)), null),
                    }}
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
                    <span className="w-14 shrink-0 font-num text-xs text-ink3" style={inkOn(own)}>
                      {time}
                    </span>
                    {/* Agenda rows have free height, so the name wraps instead of truncating — an
                        ellipsis swallowed most real meeting titles, and the title is what the row
                        is for. The time stays a one-line gutter; the location drops below. */}
                    <div className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "break-words font-head text-sm text-ink",
                          declined && "line-through",
                        )}
                        style={inkOn(own)}
                      >
                        {drawnTitle(ev)}
                      </span>
                      {run && (
                        <span className="font-num text-xs text-ink3" style={inkOn(own)}>
                          {" "}
                          ({run})
                        </span>
                      )}
                      {showPower && ev.location && (
                        <div className="break-words text-xs text-ink3" style={inkOn(own)}>
                          {ev.location}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
