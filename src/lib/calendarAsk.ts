// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a line in the Focus box asks of the calendar (#1447), on its way to the Calendar tab, which does it as if
// the event had been dragged there or typed in its own editor. Pure: the box shows the same time that the
// Calendar then uses.

import {
  addWall,
  daysBetween,
  DEFAULT_LENGTH_MIN,
  isNoop,
  shiftDay,
  timingOf,
  wallDiff,
  type TimedTiming,
  type Timing,
  type WallPoint,
} from "./calendarDrag";
import type { CalendarEvent, EventAt } from "./types";

/** What the box asks the Calendar tab for, after the person's yes. */
export type CalendarAsk =
  | { kind: "add"; title: string; at: EventAt }
  /** `event` as the box showed it: the yes was for a move from that time. */
  | { kind: "move"; event: CalendarEvent; at: EventAt };

const DAY_MIN = 24 * 60;

const minutes = (clock: string): number => {
  const [h, m] = clock.split(":").map(Number);
  return h * 60 + m;
};

/** From `start` until the clock says `end`, on the next day if that is earlier, or else for `length`. */
function timed(start: WallPoint, end: string | null, length: number): TimedTiming {
  const until = end === null ? length : minutes(end) - start.min;
  return { kind: "timed", start, end: addWall(start, until > 0 ? until : until + DAY_MIN) };
}

/** Where `ev` goes: what the line doesn't say stays. Null where it can't be moved or is there already. */
export function movedTo(ev: CalendarEvent, at: EventAt): Timing | null {
  const from = timingOf(ev);
  if (!from) return null;
  let to: Timing;
  if (from.kind === "all_day") {
    const day = at.day ?? from.first;
    to =
      at.start !== null
        ? timed({ day, min: minutes(at.start) }, at.end, DEFAULT_LENGTH_MIN)
        : { kind: "all_day", first: day, last: shiftDay(day, daysBetween(from.first, from.last)) };
  } else {
    const length = wallDiff(from.start, from.end);
    const min = at.start === null ? from.start.min : minutes(at.start);
    to = timed({ day: at.day ?? from.start.day, min }, at.end, length);
  }
  return isNoop(from, to) ? null : to;
}

/** Where a new event goes: the whole day where the line has no time. */
export function newAt(at: EventAt, today: string, length: number): Timing {
  const day = at.day ?? today;
  return at.start === null
    ? { kind: "all_day", first: day, last: day }
    : timed({ day, min: minutes(at.start) }, at.end, length);
}
