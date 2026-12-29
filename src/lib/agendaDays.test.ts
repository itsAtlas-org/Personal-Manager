// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { dayOfRun, groupEventsEachDay } from "./agendaDays";
import { dayKey } from "./calendar-layout";
import type { CalendarEvent } from "./types";

// Timed values without a zone read as local time; an all-day end is the day after the last.
const ev = (id: string, start: string, end: string | null, all_day = false) =>
  ({ id, calendar_id: "c", summary: id, start, end, all_day }) as CalendarEvent;
const list = (events: CalendarEvent[], from: Date, until?: Date) =>
  groupEventsEachDay(events, from, until).map((g) => [dayKey(g.day), ...g.items.map((e) => e.id)]);

describe("groupEventsEachDay", () => {
  const trip = ev("trip", "2030-05-06", "2030-05-09", true);
  const night = ev("night", "2030-05-07T22:00:00", "2030-05-08T02:00:00");
  const call = ev("call", "2030-05-08T09:00:00", "2030-05-08T10:00:00");

  it("puts an event on each of its days, and leaves out the empty ones", () => {
    const later = ev("later", "2030-05-20T09:00:00", "2030-05-20T10:00:00");
    expect(list([later, call, night, trip], new Date(2030, 4, 1))).toEqual([
      ["2030-05-06", "trip"],
      ["2030-05-07", "trip", "night"],
      ["2030-05-08", "trip", "night", "call"],
      ["2030-05-20", "later"],
    ]);
  });

  it("starts an event under way at the first day shown, and drops one that is over", () => {
    expect(list([trip, night], new Date(2030, 4, 8))).toEqual([["2030-05-08", "trip", "night"]]);
    expect(list([trip], new Date(2030, 4, 9))).toEqual([]);
  });

  it("stops a long event at `until`, but keeps the first day of one past it", () => {
    const years = ev("years", "2030-05-06", "2040-05-06", true);
    const until = new Date(2030, 4, 8);
    expect(list([years], new Date(2030, 4, 1), until)).toEqual([
      ["2030-05-06", "years"],
      ["2030-05-07", "years"],
    ]);
    expect(
      list([ev("far", "2030-06-01", "2030-06-04", true)], new Date(2030, 4, 1), until),
    ).toEqual([["2030-06-01", "far"]]);
  });
});

describe("dayOfRun", () => {
  it("counts from the event's own first day, and says nothing for an event of one day", () => {
    const trip = ev("trip", "2030-05-06", "2030-05-09", true);
    expect(dayOfRun(trip, new Date(2030, 4, 6))).toBe("Day 1/3");
    expect(dayOfRun(trip, new Date(2030, 4, 8))).toBe("Day 3/3");
    expect(dayOfRun(ev("one", "2030-05-06", "2030-05-07", true), new Date(2030, 4, 6))).toBeNull();
  });
});
