// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { CalendarEvent, EventAt } from "./types";
import { dayKey } from "./calendar-layout";
import {
  backTo,
  movedTo,
  movedToThere,
  newAt,
  onThisClock,
  placeOf,
  zoneLost,
} from "./calendarAsk";

const at = (
  day: string | null,
  start: string | null = null,
  end: string | null = null,
): EventAt => ({
  day,
  start,
  end,
  zone: null,
  zone_unread: false,
});
// Local times, so the test says the same in every zone.
const event = (start: string, end: string | null, all_day = false) =>
  ({ id: "e1", start, end, all_day }) as CalendarEvent;
const dentist = event("2026-12-31T15:30:00", "2026-12-31T16:15:00");
const timed = (day: string, min: number, endDay: string, endMin: number) => ({
  kind: "timed",
  start: { day, min },
  end: { day: endDay, min: endMin },
});

describe("where a line in the Focus box moves an event", () => {
  it("keeps what the line doesn't say: the time, the length, the day", () => {
    expect(movedTo(dentist, at("2027-01-01"))).toEqual(timed("2027-01-01", 930, "2027-01-01", 975));
    expect(movedTo(dentist, at("2027-01-01", "10:00"))).toEqual(
      timed("2027-01-01", 600, "2027-01-01", 645),
    );
    expect(movedTo(dentist, at(null, "09:00", "11:00"))).toEqual(
      timed("2026-12-31", 540, "2026-12-31", 660),
    );
  });

  it("runs into the next day where the times say so", () => {
    expect(movedTo(dentist, at(null, "23:30"))).toEqual(
      timed("2026-12-31", 1410, "2027-01-01", 15),
    );
    expect(movedTo(dentist, at(null, "22:00", "01:00"))).toEqual(
      timed("2026-12-31", 1320, "2027-01-01", 60),
    );
  });

  it("moves an all-day event by its days, and gives it hours where the line has a time", () => {
    const trip = event("2026-12-30", "2027-01-01", true);
    expect(movedTo(trip, at("2027-01-04"))).toEqual({
      kind: "all_day",
      first: "2027-01-04",
      last: "2027-01-05",
    });
    expect(movedTo(trip, at("2027-01-04", "10:00"))).toEqual(
      timed("2027-01-04", 600, "2027-01-04", 660),
    );
  });

  it("is nothing where the event is there already, or has no end", () => {
    expect(movedTo(dentist, at("2026-12-31", "15:30"))).toBeNull();
    expect(movedTo(event("2026-12-31T15:30:00", null), at("2027-01-01"))).toBeNull();
  });
});

describe("where a new event goes", () => {
  it("is the whole day without a time, and the calendar's own length without an end", () => {
    expect(newAt(at("2027-01-01"), "2026-12-30", 30)).toEqual({
      kind: "all_day",
      first: "2027-01-01",
      last: "2027-01-01",
    });
    expect(newAt(at(null, "12:30"), "2026-12-30", 30)).toEqual(
      timed("2026-12-30", 750, "2026-12-30", 780),
    );
  });
});

describe("where an undo puts an event back", () => {
  it("is the time it had, whole, and nothing where it has that already", () => {
    const was = { start: "2026-12-30", end: "2026-12-31", all_day: true };
    expect(backTo(dentist, was)).toEqual({
      kind: "all_day",
      first: "2026-12-30",
      last: "2026-12-30",
    });
    const { start, end, all_day } = dentist;
    expect(backTo(dentist, { start, end, all_day })).toBeNull();
  });
});

describe("a time in the zone the line names", () => {
  const argentina = "America/Argentina/Buenos_Aires";
  const there = (at: EventAt, zone = argentina): EventAt => ({ ...at, zone });
  /** An instant as this computer's clock has it, whichever zone the test runs in. */
  const point = (iso: string) => {
    const d = new Date(iso);
    return { day: dayKey(d), min: d.getHours() * 60 + d.getMinutes() };
  };

  it("makes a new event at the times as typed, and says when that is here", () => {
    const asked = there(at("2027-01-06", "14:30", "15:00"));
    const to = newAt(asked, "2026-12-30", 60);
    expect(to).toEqual(timed("2027-01-06", 870, "2027-01-06", 900));
    expect(onThisClock(to, asked)).toEqual({
      kind: "timed",
      start: point("2027-01-06T17:30:00Z"),
      end: point("2027-01-06T18:00:00Z"),
    });
  });

  it("moves an event to that moment, and keeps its length and the day it has there", () => {
    expect(movedTo(dentist, there(at("2027-01-06", "10:00", "10:20")))).toEqual({
      kind: "timed",
      start: point("2027-01-06T13:00:00Z"),
      end: point("2027-01-06T13:20:00Z"),
    });
    const late = event("2026-12-31T23:30:00Z", "2027-01-01T00:15:00Z");
    // In Tokyo it is on 1 January.
    const tokyo = there(at(null, "09:00"), "Asia/Tokyo");
    expect(movedTo(late, tokyo)).toEqual({
      kind: "timed",
      start: point("2027-01-01T00:00:00Z"),
      end: point("2027-01-01T00:45:00Z"),
    });
    expect(movedToThere(late, tokyo)).toEqual(timed("2027-01-01", 540, "2027-01-01", 585));
    expect(movedToThere(late, at(null, "09:00"))).toBeNull();
  });

  it("takes the hour after for one the clocks there skip", () => {
    const asked = there(at("2027-03-14", "02:30", "04:00"), "America/New_York");
    const to = onThisClock(newAt(asked, "2026-12-30", 60), asked);
    expect(to).toEqual({
      kind: "timed",
      start: point("2027-03-14T07:30:00Z"),
      end: point("2027-03-14T08:00:00Z"),
    });
  });

  it("leaves a day alone, and says so of a zone this window doesn't know", () => {
    const day = there(at("2027-01-06"));
    const to = newAt(day, "2026-12-30", 60);
    expect(onThisClock(to, day)).toEqual(to);
    const odd = there(at("2027-01-06", "10:00"), "Sea/Atlantis");
    expect(zoneLost(odd)).toBe(true);
    const same = newAt(odd, "2026-12-30", 60);
    expect(onThisClock(same, odd)).toEqual(same);
    expect(zoneLost(there(at("2027-01-06", "10:00")))).toBe(false);
  });

  it("names the place", () => {
    expect(placeOf(argentina)).toBe("Buenos Aires");
    // The names of these have the sign the other way round.
    expect(placeOf("Etc/GMT-2")).toBe("UTC+2");
    expect(placeOf("Etc/GMT+3")).toBe("UTC-3");
  });
});
