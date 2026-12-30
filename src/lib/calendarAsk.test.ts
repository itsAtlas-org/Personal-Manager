// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { CalendarEvent, EventAt } from "./types";
import { backTo, movedTo, newAt } from "./calendarAsk";

const at = (
  day: string | null,
  start: string | null = null,
  end: string | null = null,
): EventAt => ({
  day,
  start,
  end,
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
