// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { drawnSource, drawnTitle, markOwnEvents, modMarks } from "./ownEvents";
import type { CalendarEvent, CalendarOverlay } from "./types";

const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "e1",
  calendar_id: "gcal:me:bills",
  summary: "Film box renews",
  description: null,
  location: null,
  start: "2026-12-15",
  end: "2026-12-16",
  all_day: true,
  html_link: null,
  uid: "film@google.com",
  recurring: true,
  ...over,
});
const finances: CalendarOverlay = {
  source: "mod:atlas.finances",
  label: "Finances",
  tab: "Finances",
  entries: [
    { id: "a1:2026-12-15", date: "2026-12-15", label: "Film box: £9.99", twin: "gcal:me:bills" },
    { id: "a1:cancel:2026-12-14", date: "2026-12-14", label: "Last day to cancel Film box" },
  ],
  events: [{ uid: "film@google.com", key: "a1", title: "Film box" }],
};
const none = new Set<string>();
const drawn = (events: CalendarEvent[], hidden: ReadonlySet<string> = none) =>
  markOwnEvents(events, modMarks([finances], hidden));

describe("an event of the person's own that a mod has in its list", () => {
  it("is drawn with the mod's words for the day, its name and its colour", () => {
    const [one] = drawn([ev()]);
    expect(drawnTitle(one)).toBe("Film box: £9.99 · Finances");
    expect(drawnSource(one)).toBe("mod:atlas.finances");
    // A timed one too, by the day it starts on here.
    expect(drawnTitle(drawn([ev({ start: "2026-12-15T09:00:00", all_day: false })])[0])).toBe(
      "Film box: £9.99 · Finances",
    );
  });

  it("keeps its own title on a day the mod says nothing of, the day before a charge among them", () => {
    for (const start of ["2026-11-15", "2026-12-14"]) {
      const [one] = drawn([ev({ start })]);
      expect(drawnTitle(one)).toBe("Film box renews · Finances");
      expect(drawnSource(one)).toBe("mod:atlas.finances");
    }
    expect(drawnTitle(drawn([ev({ start: "2026-11-15", summary: " " })])[0])).toBe(
      "Film box · Finances",
    );
  });

  it("stays the person's event: its title and its calendar are what they were", () => {
    const [one] = drawn([ev()]);
    expect(one).toMatchObject({ summary: "Film box renews", calendar_id: "gcal:me:bills" });
  });

  it("is left as it is while the mod is hidden, and so is every other event", () => {
    const own = ev();
    expect(drawn([own], new Set(["mod:atlas.finances"]))[0]).toBe(own);
    for (const other of [
      ev({ uid: "gym@google.com" }),
      ev({ uid: null }),
      ev({ recurring: false }),
    ]) {
      const [one] = drawn([other]);
      expect(one).toBe(other);
      expect(drawnTitle(one)).toBe("Film box renews");
      expect(drawnSource(one)).toBe("gcal:me:bills");
    }
  });
});
