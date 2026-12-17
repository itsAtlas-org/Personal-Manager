// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How far a sideways swipe moves the day grids (Settings > General). Pinned: the one-day default
// nobody's swipe changes from, what a stored value from a newer or broken build falls back to, and
// "All the days on screen" following whichever grid is swiped. Also the calendar a new event starts
// on (#884, C10), kept beside the hidden set in the encrypted store, and the Agenda's layout, the
// Runway's "Before today" fold and its named windows (PA-2), the last of them in that store too.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { getPref, setPref } from "./ipc";
import {
  calendarFiltersAreDefault,
  readAgendaHideDone,
  readAgendaMode,
  readEventKinds,
  readHidden,
  readLastCreate,
  readRunwayFolded,
  readRunwayPastOpen,
  readRunwayShowEvents,
  readRunwayWindows,
  readSwipeDays,
  resetCalendarFilters,
  gutterWidth,
  gutterZones,
  localColWidth,
  readZones,
  rosterCount,
  swipeDays,
  writeZones,
  ZONES_KEY,
  zoneColWidth,
  toggleHiddenId,
  writeAgendaHideDone,
  writeAgendaMode,
  writeEventKinds,
  writeHidden,
  writeLastCreate,
  writeRunwayFolded,
  writeRunwayPastOpen,
  writeRunwayShowEvents,
  writeRunwayWindows,
  writeSwipeDays,
} from "./calendarPrefs";
import { __resetStoredPrefs, hydrateStoredPrefs } from "./storedPrefs";
import type { Calendar } from "./types";

vi.mock("./ipc", () => ({
  getPref: vi.fn(async () => null),
  setPref: vi.fn(async () => undefined),
}));

beforeEach(() => {
  localStorage.clear();
  __resetStoredPrefs();
  vi.mocked(getPref).mockReset();
  vi.mocked(setPref).mockReset();
  vi.mocked(getPref).mockImplementation(async () => null);
  vi.mocked(setPref).mockImplementation(async () => undefined);
});

describe("how far a swipe moves", () => {
  it("moves one day until Settings says otherwise", () => {
    expect(readSwipeDays()).toBe(1);
    expect(swipeDays(7)).toBe(1);
  });

  it("remembers a number of days, and all the days on screen", () => {
    writeSwipeDays(3);
    expect(readSwipeDays()).toBe(3);
    expect(swipeDays(7)).toBe(3);
    writeSwipeDays("view");
    expect(readSwipeDays()).toBe("view");
  });

  it("moves a whole page for 'all the days on screen', whatever the grid shows", () => {
    expect(swipeDays(7, "view")).toBe(7); // Week
    expect(swipeDays(3, "view")).toBe(3); // a 3-day Day view, or Upcoming's 3 days
    expect(swipeDays(1, "view")).toBe(1);
    // Never a swipe that moves nothing, even from a caller with no days on screen.
    expect(swipeDays(0, "view")).toBe(1);
  });

  it("falls back to one day for a value it doesn't know", () => {
    for (const bad of ["0", "8", "2.5", "-1", "week", ""]) {
      localStorage.setItem("pm.calendar.swipeDays", bad);
      expect(readSwipeDays()).toBe(1);
    }
  });
});

describe("the calendar a new event starts on", () => {
  it("last create round-trips beside hidden in calendar_ui", async () => {
    vi.mocked(getPref).mockImplementation(async (key: string) =>
      key === "calendar_ui" ? JSON.stringify({ hidden: ["gcal:me@x.com:work"] }) : null,
    );
    await hydrateStoredPrefs();
    expect(readLastCreate()).toBeNull();

    writeLastCreate("gcal:me@x.com:me@x.com");
    expect(readLastCreate()).toBe("gcal:me@x.com:me@x.com");
    // The hidden set is still there, in the same row: one blob, merged, never replaced.
    expect([...readHidden()]).toEqual(["gcal:me@x.com:work"]);
    expect(setPref).toHaveBeenLastCalledWith(
      "calendar_ui",
      JSON.stringify({ hidden: ["gcal:me@x.com:work"], last_create: "gcal:me@x.com:me@x.com" }),
    );

    // And the other way round: hiding a calendar keeps the last create.
    writeHidden(new Set(["gcal:me@x.com:work", "gcal:me@x.com:home"]));
    expect(readLastCreate()).toBe("gcal:me@x.com:me@x.com");
  });

  it("reads nothing it can't use as none", async () => {
    for (const bad of [42, "", null, ["gcal:me@x.com:me@x.com"]]) {
      __resetStoredPrefs();
      vi.mocked(getPref).mockImplementation(async (key: string) =>
        key === "calendar_ui" ? JSON.stringify({ last_create: bad }) : null,
      );
      await hydrateStoredPrefs();
      expect(readLastCreate()).toBeNull();
    }
  });
});

describe("the Agenda's layout and the Runway (PA-2)", () => {
  it("opens on the Runway, and remembers the list once chosen", () => {
    expect(readAgendaMode()).toBe("runway");
    writeAgendaMode("list");
    expect(localStorage.getItem("pm.calendar.agendaMode")).toBe("list");
    expect(readAgendaMode()).toBe("list");
    writeAgendaMode("runway");
    expect(readAgendaMode()).toBe("runway");
    // Anything it doesn't know is the Runway.
    localStorage.setItem("pm.calendar.agendaMode", "board");
    expect(readAgendaMode()).toBe("runway");
  });

  it("keeps Before today folded until it's opened", () => {
    expect(readRunwayPastOpen()).toBe(false);
    writeRunwayPastOpen(true);
    expect(readRunwayPastOpen()).toBe(true);
    writeRunwayPastOpen(false);
    expect(readRunwayPastOpen()).toBe(false);
  });

  it("remembers the folded columns on this device, in the order they were folded", () => {
    expect([...readRunwayFolded()]).toEqual([]);
    writeRunwayFolded(["today", "window:w1"]);
    expect(localStorage.getItem("pm.calendar.runwayFolded")).toBe('["today","window:w1"]');
    expect([...readRunwayFolded()]).toEqual(["today", "window:w1"]);
    // An empty set is a stored empty list, not a missing key's "nothing", and reads the same.
    writeRunwayFolded([]);
    expect([...readRunwayFolded()]).toEqual([]);
  });

  it("reads junk, non-strings and repeats in the folded key as what they are", () => {
    for (const raw of ["not json", "{}", '"today"', "42", "null", ""]) {
      localStorage.setItem("pm.calendar.runwayFolded", raw);
      expect([...readRunwayFolded()]).toEqual([]);
    }
    localStorage.setItem(
      "pm.calendar.runwayFolded",
      JSON.stringify(["today", 7, null, "", "later", "today", { k: 1 }]),
    );
    // A repeat counts once, at the place it was last folded.
    expect([...readRunwayFolded()]).toEqual(["later", "today"]);
  });

  it("keeps only the newest 64 folded columns, on write and on read", () => {
    const keys = Array.from({ length: 70 }, (_, i) => `window:w${i}`);
    writeRunwayFolded(keys);
    const stored = JSON.parse(localStorage.getItem("pm.calendar.runwayFolded")!) as string[];
    expect(stored).toHaveLength(64);
    expect(stored[0]).toBe("window:w6");
    expect(stored[63]).toBe("window:w69");
    localStorage.setItem("pm.calendar.runwayFolded", JSON.stringify(keys));
    expect([...readRunwayFolded()]).toEqual(keys.slice(-64));
  });

  it("windows round-trip in calendar_ui beside hidden and last create", async () => {
    vi.mocked(getPref).mockImplementation(async (key: string) =>
      key === "calendar_ui"
        ? JSON.stringify({ hidden: ["gcal:me@x.com:work"], last_create: "gcal:me@x.com:me@x.com" })
        : null,
    );
    await hydrateStoredPrefs();
    expect(readRunwayWindows()).toEqual([]);

    const trip = { id: "w1", label: "Lisbon trip", start: "2026-11-10", end: "2026-11-14" };
    writeRunwayWindows([trip]);
    expect(readRunwayWindows()).toEqual([trip]);
    // One blob, merged: the hidden set and the last create are still there.
    expect([...readHidden()]).toEqual(["gcal:me@x.com:work"]);
    expect(readLastCreate()).toBe("gcal:me@x.com:me@x.com");
    expect(setPref).toHaveBeenLastCalledWith(
      "calendar_ui",
      JSON.stringify({
        hidden: ["gcal:me@x.com:work"],
        last_create: "gcal:me@x.com:me@x.com",
        runway_windows: [trip],
      }),
    );
    // Never in localStorage: a window's name is the user's own words.
    expect(Object.keys(localStorage).some((k) => k.includes("runway_windows"))).toBe(false);
  });

  it("drops a stored window that isn't a whole one", async () => {
    const good = { id: "w1", label: "Sprint", start: "2026-11-02", end: "2026-11-06" };
    vi.mocked(getPref).mockImplementation(async (key: string) =>
      key === "calendar_ui"
        ? JSON.stringify({
            runway_windows: [
              good,
              { ...good }, // the same id again
              { id: "w2", label: "", start: "2026-11-02", end: "2026-11-06" },
              { id: "w3", label: "Backwards", start: "2026-11-06", end: "2026-11-02" },
              { id: "w4", label: "Not a day", start: "soon", end: "2026-11-06" },
              { label: "No id", start: "2026-11-02", end: "2026-11-06" },
              "w5",
              null,
            ],
          })
        : null,
    );
    await hydrateStoredPrefs();
    expect(readRunwayWindows()).toEqual([good]);
  });

  it("reads no windows from a blob that has none to give", async () => {
    vi.mocked(getPref).mockImplementation(async (key: string) =>
      key === "calendar_ui" ? JSON.stringify({ runway_windows: "w1" }) : null,
    );
    await hydrateStoredPrefs();
    expect(readRunwayWindows()).toEqual([]);
  });
});

describe("what the Calendar's Options hide: done items, timed events, the Runway's events", () => {
  it("shows everything until the user chooses otherwise, and remembers the choice", () => {
    expect(readAgendaHideDone()).toBe(false);
    expect(readEventKinds()).toBe("all");
    writeAgendaHideDone(true);
    writeEventKinds("all-day");
    expect(localStorage.getItem("pm.calendar.agendaHideDone")).toBe("true");
    expect(localStorage.getItem("pm.calendar.eventKinds")).toBe("all-day");
    expect(readAgendaHideDone()).toBe(true);
    expect(readEventKinds()).toBe("all-day");
    writeAgendaHideDone(false);
    writeEventKinds("all");
    expect(readAgendaHideDone()).toBe(false);
    expect(readEventKinds()).toBe("all");
  });

  it("reads anything it doesn't know as showing everything", () => {
    localStorage.setItem("pm.calendar.agendaHideDone", "yes");
    localStorage.setItem("pm.calendar.eventKinds", "timed-only");
    expect(readAgendaHideDone()).toBe(false);
    expect(readEventKinds()).toBe("all");
  });

  it("Reset shows all three again and tells the open Calendar", () => {
    writeAgendaHideDone(true);
    writeEventKinds("all-day");
    writeRunwayShowEvents(false);
    expect(calendarFiltersAreDefault()).toBe(false);
    const told = vi.fn();
    window.addEventListener("pm:settings-changed", told);
    resetCalendarFilters();
    window.removeEventListener("pm:settings-changed", told);
    expect(readAgendaHideDone()).toBe(false);
    expect(readEventKinds()).toBe("all");
    expect(readRunwayShowEvents()).toBe(true);
    expect(calendarFiltersAreDefault()).toBe(true);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("any one of them alone is not the default", () => {
    writeAgendaHideDone(true);
    expect(calendarFiltersAreDefault()).toBe(false);
    writeAgendaHideDone(false);
    writeEventKinds("all-day");
    expect(calendarFiltersAreDefault()).toBe(false);
    writeEventKinds("all");
    expect(calendarFiltersAreDefault()).toBe(true);
    writeRunwayShowEvents(false);
    expect(calendarFiltersAreDefault()).toBe(false);
  });
});

describe("the calendar list's two helpers, shared by the sidebar and the pop-out's popover", () => {
  const cal = (id: string, selected: boolean) => ({ id, selected }) as Calendar;

  it("toggleHiddenId hides a shown calendar and shows a hidden one, as a new set", () => {
    const none = new Set<string>();
    const one = toggleHiddenId(none, "a");
    expect([...one]).toEqual(["a"]);
    // The set passed in is left alone, so a state setter sees a change.
    expect(one).not.toBe(none);
    expect(none.size).toBe(0);
    const back = toggleHiddenId(one, "a");
    expect(back.size).toBe(0);
    expect([...one]).toEqual(["a"]);
    expect([...toggleHiddenId(one, "b")].sort()).toEqual(["a", "b"]);
  });

  it("rosterCount counts the calendars that sync, and of those the ones not hidden", () => {
    const calendars = [cal("a", true), cal("b", true), cal("c", false), cal("d", true)];
    expect(rosterCount(calendars, new Set())).toEqual({ shown: 3, total: 3 });
    // A hidden selected calendar leaves the shown count; hiding an unselected one (it is never
    // listed) or an overlay changes nothing.
    expect(rosterCount(calendars, new Set(["b", "c", "pm:tasks"]))).toEqual({ shown: 2, total: 3 });
    expect(rosterCount([], new Set())).toEqual({ shown: 0, total: 0 });
  });
});

describe("the hour gutter's width", () => {
  it("is one rem string: the local column plus one column per extra zone", () => {
    // 60 px + 52 px per extra zone at the default text size.
    expect(gutterWidth(0)).toBe("3.75rem");
    expect(gutterWidth(1)).toBe("7rem");
    expect(gutterWidth(2)).toBe("10.25rem");
    expect(localColWidth).toBe("3.75rem");
    expect(zoneColWidth).toBe("3.25rem");
  });
});

describe("the extra timezones", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips through storage, capped, and skips ids the runtime rejects", () => {
    writeZones(["Asia/Kolkata", "America/New_York", "Europe/Paris"]);
    expect(readZones()).toEqual(["Asia/Kolkata", "America/New_York"]);
    localStorage.setItem(ZONES_KEY, JSON.stringify(["Nope/Zone", "Asia/Kolkata", "Asia/Kolkata"]));
    expect(readZones()).toEqual(["Asia/Kolkata"]);
  });

  it("the gutter drops an extra zone that is now this computer's own (#1172 D5)", () => {
    // In Paris with Paris as an extra zone: the local column already shows it, so no twin.
    expect(gutterZones(["Europe/Paris", "Asia/Tokyo"], "Europe/Paris")).toEqual(["Asia/Tokyo"]);
    expect(gutterZones(["Europe/Paris"], "Europe/Paris")).toEqual([]);
    // Nothing to drop: the same list back, so the grid's memo doesn't redraw.
    const zones = ["Europe/Paris", "Asia/Tokyo"];
    expect(gutterZones(zones, "Europe/London")).toBe(zones);
    expect(gutterZones(zones, null)).toBe(zones);
  });

  it("the gutter drops another name for this computer's zone (review n5)", () => {
    // Linux and the webview can name one place differently: still a twin of the local column.
    expect(gutterZones(["Asia/Calcutta", "Asia/Tokyo"], "Asia/Kolkata")).toEqual(["Asia/Tokyo"]);
    expect(gutterZones(["Europe/Kiev"], "Europe/Kyiv")).toEqual([]);
    expect(gutterZones(["Etc/UTC"], "UTC")).toEqual([]);
  });

  it("the gutter keeps a neighbour on the same time: only the same place is dropped (verify V1)", () => {
    // Berlin keeps Paris's clocks all year, but its city is often why it was added.
    const neighbour = ["Europe/Berlin"];
    expect(gutterZones(neighbour, "Europe/Paris")).toBe(neighbour);
    const zones = ["Europe/Berlin", "Europe/Rome", "Europe/London"];
    expect(gutterZones(zones, "Europe/Paris")).toBe(zones);
  });
});
