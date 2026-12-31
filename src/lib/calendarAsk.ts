// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a line in the Focus box asks of the calendar (#1447), on its way to the Calendar tab, which does it as if
// the event had been dragged there or typed in its own editor. Taking it back later, from the list of what the
// assistant changed, goes the same way. Pure: the box shows the same time that the Calendar then uses.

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
import { dayKey } from "./calendar-layout";
import { resolveWallTime, wallInstant, wallTimeOf } from "./wallTime";
import { cityOf } from "./zoneLabel";
import type { CalendarEvent, EventAt, SeenTimes } from "./types";

/** What the box asks the Calendar tab for, after the person's yes. `said` is the line, for the list. */
export type CalendarAsk = { kind: "add"; title: string; at: EventAt; said: string } | EventAsk;

/** What is asked for an event that is there, `event` as it was shown: the yes was for that time. */
export type EventAsk =
  | { kind: "move"; event: CalendarEvent; at: EventAt; said: string }
  /** Undo of a move, and of a new event, by its row `log` in the list. */
  | { kind: "back"; event: CalendarEvent; to: SeenTimes; log: number }
  | { kind: "remove"; event: CalendarEvent; log: number };

/** Why the Calendar makes a change that the person didn't start there: what the list is told. */
export type ForTheList = { said: string } | { undoes: number };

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

const clock = (min: number) =>
  [Math.floor(min / 60), min % 60].map((n) => String(n).padStart(2, "0")).join(":");

/** The zone the line's times are in, where it names one this window knows. */
export function zoneOf(at: EventAt): string | null {
  const known =
    at.zone !== null && resolveWallTime("2026-01-01", "12:00", at.zone).kind !== "invalid";
  return known ? at.zone : null;
}

/** The line names a zone, and its times are taken as this computer's all the same: the box says so. */
export const zoneLost = (at: EventAt): boolean =>
  at.zone_unread || (at.zone !== null && zoneOf(at) === null);

/** A zone's place, for a sentence: "Buenos Aires", "UTC+2" (whose name has the sign the other way round). */
export function placeOf(zone: string): string {
  const offset = /^Etc\/GMT([+-])(\d+)$/.exec(zone);
  return offset ? `UTC${offset[1] === "+" ? "-" : "+"}${offset[2]}` : cityOf(zone);
}

/** A time on `zone`'s clock as this computer's has it. One the clocks there skip is the hour after. */
function here(p: WallPoint, zone: string): WallPoint {
  const instant =
    wallInstant(p.day, clock(p.min), zone) ??
    wallInstant(p.day, clock(Math.min(p.min + 60, DAY_MIN - 1)), zone);
  if (!instant) return p;
  return { day: dayKey(instant), min: instant.getHours() * 60 + instant.getMinutes() };
}

/** The day it is in `zone` at a time on this computer's clock. */
function dayThere(p: WallPoint, zone: string): string {
  const [y, m, d] = p.day.split("-").map(Number);
  return wallTimeOf(new Date(y, m - 1, d, 0, p.min), zone).date;
}

/** `t`, on the clock the line's times are on, as this computer's has it. */
export function onThisClock(t: Timing, at: EventAt): Timing {
  const zone = at.start === null ? null : zoneOf(at);
  return zone === null || t.kind === "all_day"
    ? t
    : { kind: "timed", start: here(t.start, zone), end: here(t.end, zone) };
}

/** Where an event at `from` goes, on the clock of the line's zone: what the line doesn't say stays. */
function movedThere(from: Timing, at: EventAt): Timing {
  const zone = at.start === null ? null : zoneOf(at);
  if (from.kind === "all_day") {
    const day = at.day ?? from.first;
    return at.start !== null
      ? timed({ day, min: minutes(at.start) }, at.end, DEFAULT_LENGTH_MIN)
      : { kind: "all_day", first: day, last: shiftDay(day, daysBetween(from.first, from.last)) };
  }
  const length = wallDiff(from.start, from.end);
  const min = at.start === null ? from.start.min : minutes(at.start);
  const stays = zone === null ? from.start.day : dayThere(from.start, zone);
  return timed({ day: at.day ?? stays, min }, at.end, length);
}

/** Where `ev` goes, on this computer's clock. Null where it can't be moved or is there already. */
export function movedTo(ev: CalendarEvent, at: EventAt): Timing | null {
  const from = timingOf(ev);
  if (!from) return null;
  const to = onThisClock(movedThere(from, at), at);
  return isNoop(from, to) ? null : to;
}

/** The same on the clock of the zone the line names, or null where it names none. */
export function movedToThere(ev: CalendarEvent, at: EventAt): Timing | null {
  const from = timingOf(ev);
  return from && at.start !== null && zoneOf(at) !== null ? movedThere(from, at) : null;
}

/** Where an undo puts `ev`. Null as for `movedTo`. */
export function backTo(ev: CalendarEvent, to: SeenTimes): Timing | null {
  const from = timingOf(ev);
  const was = timingOf({ ...ev, ...to });
  return !from || !was || isNoop(from, was) ? null : was;
}

/** Where a new event goes: the whole day where the line has no time. On the clock of the line's zone, in which
 *  the event is made (`onThisClock` says when that is here). */
export function newAt(at: EventAt, today: string, length: number): Timing {
  const day = at.day ?? today;
  return at.start === null
    ? { kind: "all_day", first: day, last: day }
    : timed({ day, min: minutes(at.start) }, at.end, length);
}
